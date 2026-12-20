import { z } from "zod";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import type {
  AdmiralDelegation,
  AdmiralDelegationEvidence,
  AdmiralDelegationStatus,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { routineScheduleSchema } from "../../commodore/host/schemas/types.js";
import { nextRoutineAt } from "../../commodore/shared/routines.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "./ports.js";
import {
  ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION,
  ADMIRAL_TRACE_DELEGATION_DESCRIPTION,
  admiralSearchConversationInputSchema,
  admiralTraceDelegationInputSchema,
  extractBoundedCommodoreReplies,
  filterRelevantOpenAsks,
  partitionDelegationEvidence,
  resolveDelegationObjective,
  searchAdmiralConversation,
  traceAdmiralDelegation,
} from "./memory-search.js";
import type { AdmiralStore } from "./store.js";

function okResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: (value && typeof value === "object" && !Array.isArray(value) ? value : { value }) as Record<string, unknown>,
    isError: false,
  };
}

function errorResult(error: string, extra: Record<string, unknown> = {}) {
  return {
    ...okResult({ error, ...extra }),
    isError: true,
  };
}

function makeTool<S extends z.ZodTypeAny>(
  name: string,
  description: string,
  schema: S,
  run: (input: z.output<S>) => Promise<ReturnType<typeof okResult>> | ReturnType<typeof okResult>,
): ConsoleMcpTool {
  const rawSchema = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  const { $schema: _drop, ...inputSchema } = rawSchema;
  return {
    name,
    description,
    inputSchema,
    async execute(args: unknown) {
      const parsed = schema.safeParse(args ?? {});
      if (!parsed.success) {
        return errorResult("invalid_arguments", {
          issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
        });
      }
      try {
        return await run(parsed.data);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "admiral_tool_failed");
      }
    },
  };
}

export interface AdmiralToolDeps {
  readonly store: AdmiralStore;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly stopping: () => boolean;
  readonly currentTurnId: () => string | undefined;
  readonly currentSourceMessageSeq?: () => number | undefined;
  readonly onDelegationChanged: (delegation: AdmiralDelegation, activity: {
    readonly kind: "delegation_created" | "delegation_updated" | "delegation_completed" | "delegation_attention" | "commodore_reply";
    readonly title: string;
    readonly detail?: string;
  }) => void;
  readonly onTranscriptDelegation: (delegation: AdmiralDelegation, summary: string) => number | void;
  readonly onRoutinesChanged?: () => void;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const DELEGATION_STATUSES = ["queued", "working", "waiting_input", "completed", "failed", "cancelled"] as const satisfies readonly AdmiralDelegationStatus[];

const evidenceSchema = z.object({
  kind: z.enum(["objective", "commodore_reply", "note"]),
  label: z.string().trim().min(1).max(200),
  commodoreId: z.string().min(1).max(128).optional(),
  objectiveId: z.string().min(1).max(128).optional(),
  detail: z.string().max(400).optional(),
}).strict();

export function createAdmiralTools(deps: AdmiralToolDeps): readonly ConsoleMcpTool[] {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const refreshDelegationFromLive = (delegation: AdmiralDelegation): {
    readonly delegation: AdmiralDelegation;
    readonly commodorePhase: string;
    readonly openAsks: readonly unknown[];
    readonly replies: readonly { readonly seq: number; readonly at: number; readonly text: string }[];
    readonly objectives: readonly unknown[];
  } => {
    const read = delegation.commodoreMessageSeq !== undefined
      ? deps.commodores.readCommodore(delegation.commodoreId, {
          afterSeq: Math.max(0, delegation.commodoreMessageSeq - 1),
          limit: 100,
        })
      : deps.commodores.readCommodore(delegation.commodoreId, { limit: 1 });
    const objectives = deps.objectives.listObjectives(delegation.commodoreId);
    if (!read) {
      return { delegation, commodorePhase: "off", openAsks: [], replies: [], objectives };
    }
    const allDelegations = deps.store.listDelegations();
    const bounded = extractBoundedCommodoreReplies(read.entries, delegation, allDelegations);
    const replies = bounded.replies;
    const lastResult = bounded.lastResult;
    const latestReply = replies[replies.length - 1];
    const latestSeq = bounded.lastSeq;
    const verifiedObjectiveId = resolveDelegationObjective(delegation, objectives).objective?.objectiveId;
    const relevantOpenAsks = filterRelevantOpenAsks(read.openAsks, delegation, verifiedObjectiveId, allDelegations);

    let updated = delegation;
    const hasOpenAsk = relevantOpenAsks.length > 0;
    const patch: {
      latestReply?: string;
      lastCheckedSeq?: number;
      status?: AdmiralDelegationStatus;
      needsAttention?: boolean;
      attentionReason?: string;
    } = {};

    if (latestSeq > (delegation.lastCheckedSeq ?? 0)) patch.lastCheckedSeq = latestSeq;
    if (bounded.status === "confirmed" && latestReply && latestReply.text !== delegation.latestReply) {
      patch.latestReply = latestReply.text;
    }
    if (hasOpenAsk && delegation.status !== "completed" && delegation.status !== "cancelled") {
      patch.status = "waiting_input";
      patch.needsAttention = true;
      patch.attentionReason = relevantOpenAsks[0]?.reason ?? "commodore_ask_waiting";
    } else if (lastResult?.outcome === "error" && read.phase !== "turn" && delegation.status === "working") {
      patch.status = "failed";
      patch.needsAttention = true;
      patch.attentionReason = lastResult.error ?? "commodore_turn_failed";
    }

    if (Object.keys(patch).length > 0) {
      const next = deps.store.updateDelegation(delegation.id, patch);
      if (next) {
        updated = next;
        if (patch.status === "waiting_input" || patch.status === "failed") {
          deps.onDelegationChanged(next, {
            kind: "delegation_attention",
            title: `${next.commodoreAlias} needs attention`,
            detail: next.attentionReason,
          });
        } else if (patch.latestReply) {
          deps.onDelegationChanged(next, {
            kind: "commodore_reply",
            title: `${next.commodoreAlias} replied`,
            detail: patch.latestReply.slice(0, 200),
          });
        }
      }
    }
    return {
      delegation: updated,
      commodorePhase: read.phase,
      openAsks: relevantOpenAsks,
      replies,
      objectives: objectives.slice(0, 10),
    };
  };

  const listCommodores = makeTool(
    "admiral_list_commodores",
    "List all Commodores with their aliases, standing descriptions, Theaters, run phase, open questions, active delegations, and Objectives.",
    z.object({}).strict(),
    () => {
      const delegations = deps.store.listDelegations();
      const rows = deps.commodores.listCommodores().map((commodore) => {
        const objectives = deps.objectives.listObjectives(commodore.commodoreId).slice(0, 10);
        const activeDelegations = delegations
          .filter((item) => item.commodoreId === commodore.commodoreId && (item.status === "queued" || item.status === "working" || item.status === "waiting_input"))
          .map((item) => ({ id: item.id, status: item.status, request: item.request.slice(0, 160), needsAttention: item.needsAttention }));
        return {
          commodoreId: commodore.commodoreId,
          alias: commodore.alias,
          label: commodore.label,
          description: commodore.description,
          phase: commodore.phase,
          step: commodore.step,
          acceptsMessage: commodore.acceptsMessage,
          theaters: commodore.theaters,
          openAsks: commodore.openAsks,
          activeDelegations,
          objectives,
        };
      });
      return okResult({ commodores: rows });
    },
  );

  const delegate = makeTool(
    "admiral_delegate",
    "Delegate a real task or question to a specific Commodore. Delivers the request into the Commodore's live execution session and records it in the persistent delegation ledger.",
    z.object({
      commodoreId: z.string().min(1).max(128).describe("Target Commodore UUID from admiral_list_commodores."),
      request: z.string().trim().min(1).max(4000).describe("Clear instruction or question to deliver to the Commodore."),
      theaterId: z.string().min(1).max(128).optional().describe("Optional Theater ID hint for this delegation."),
      objectiveId: z.string().min(1).max(128).optional().describe("Optional existing Objective ID related to this delegation."),
      summary: z.string().trim().max(400).optional().describe("Short one-line summary of the delegated task."),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const target = deps.commodores.listCommodores().find((item) => item.commodoreId === input.commodoreId);
      if (!target) return errorResult("unknown_commodore");
      const theater = input.theaterId
        ? target.theaters.find((row) => row.theaterId === input.theaterId)
        : target.theaters[0];
      const objective = input.objectiveId
        ? deps.objectives.listObjectives(input.commodoreId).find((row) => row.objectiveId === input.objectiveId)
        : undefined;
      if (input.objectiveId && !objective) return errorResult("unknown_objective");

      const dispatched = deps.commodores.dispatchToCommodore(input.commodoreId, input.request);
      const sourceMessageSeq = deps.currentSourceMessageSeq?.();
      const sourceTurnId = deps.currentTurnId();
      const delegation = deps.store.createDelegation({
        commodoreId: dispatched.commodoreId,
        commodoreAlias: dispatched.commodoreAlias,
        ...(theater ? { theaterId: theater.theaterId, theaterLabel: theater.label } : {}),
        ...(objective ? { objectiveId: objective.objectiveId, objectiveTitle: objective.title, objectiveLinkSource: "explicit" as const } : {}),
        request: input.request,
        status: "working",
        ...(input.summary ? { summary: input.summary } : {}),
        ...(sourceMessageSeq !== undefined ? { sourceMessageSeq } : {}),
        ...(sourceTurnId ? { sourceTurnId } : {}),
        commodoreMessageSeq: dispatched.seq,
      });
      const transcriptSeq = deps.onTranscriptDelegation(delegation, input.summary ?? input.request.slice(0, 200));
      if (typeof transcriptSeq === "number") {
        deps.store.updateDelegation(delegation.id, { transcriptSeq });
      }
      deps.onDelegationChanged(delegation, {
        kind: "delegation_created",
        title: `Delegated to ${delegation.commodoreAlias}`,
        detail: input.summary ?? input.request.slice(0, 200),
      });
      return okResult({
        delegationId: delegation.id,
        commodoreId: delegation.commodoreId,
        commodoreAlias: delegation.commodoreAlias,
        commodoreMessageSeq: dispatched.seq,
        status: delegation.status,
      });
    },
  );

  const checkDelegation = makeTool(
    "admiral_check_delegation",
    "Check live progress, replies, open asks, and Objective updates for one delegation (or all delegations). Set waitForReply=true to wait briefly for the delegated Commodore's turn to produce a reply.",
    z.object({
      delegationId: z.string().min(1).max(128).optional().describe("Specific delegation ID to inspect; omit to list all."),
      waitForReply: z.boolean().optional().describe("When true for a specific delegationId, wait until the Commodore replies, asks a question, or finishes its turn."),
      timeoutMs: z.number().int().min(500).max(90_000).optional().describe("Max wait duration in ms when waitForReply is true (default 30000, max 90000)."),
    }).strict(),
    async (input) => {
      if (!input.delegationId) {
        const list = deps.store.listDelegations().slice(0, 30).map((item) => refreshDelegationFromLive(item));
        return okResult({ delegations: list });
      }
      const initial = deps.store.getDelegation(input.delegationId);
      if (!initial) return errorResult("unknown_delegation");

      let snapshot = refreshDelegationFromLive(initial);
      if (input.waitForReply && snapshot.replies.length === 0 && snapshot.openAsks.length === 0 && !deps.stopping()) {
        const deadline = Date.now() + (input.timeoutMs ?? 30_000);
        while (Date.now() < deadline && !deps.stopping()) {
          await sleep(500);
          const current = deps.store.getDelegation(input.delegationId);
          if (!current) break;
          snapshot = refreshDelegationFromLive(current);
          if (snapshot.replies.length > 0 || snapshot.openAsks.length > 0) break;
          if (snapshot.commodorePhase === "error" || snapshot.commodorePhase === "off") break;
        }
      }
      return okResult(snapshot);
    },
  );

  const readCommodore = makeTool(
    "admiral_read_commodore",
    "Read a Commodore's recent conversation replies, open asks, run status, and owned Objectives with results/criteria.",
    z.object({
      commodoreId: z.string().min(1).max(128).describe("Commodore UUID."),
      afterSeq: z.number().int().min(0).optional().describe("Only return transcript entries with seq > afterSeq."),
      limit: z.number().int().min(1).max(100).optional().describe("Max transcript entries to return (default 40)."),
    }).strict(),
    (input) => {
      const read = deps.commodores.readCommodore(input.commodoreId, {
        ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      if (!read) return errorResult("unknown_commodore");
      const objectives = deps.objectives.listObjectives(input.commodoreId).slice(0, 20);
      return okResult({ ...read, objectives });
    },
  );

  const updateDelegation = makeTool(
    "admiral_update_delegation",
    "Update a delegation's status, synthesized summary, attention flag, linked Objective, and evidence in the persistent ledger.",
    z.object({
      delegationId: z.string().min(1).max(128),
      status: z.enum(DELEGATION_STATUSES).optional(),
      summary: z.string().max(1000).optional(),
      needsAttention: z.boolean().optional(),
      attentionReason: z.string().max(240).nullable().optional(),
      objectiveId: z.string().min(1).max(128).optional(),
      objectiveTitle: z.string().max(200).optional(),
      evidence: z.array(evidenceSchema).max(20).optional(),
    }).strict(),
    (input) => {
      const existing = deps.store.getDelegation(input.delegationId);
      if (!existing) return errorResult("unknown_delegation");
      const commodoreObjectives = deps.objectives.listObjectives(existing.commodoreId);
      let verifiedObjectiveTitle = input.objectiveTitle;
      if (input.objectiveId !== undefined) {
        const owned = commodoreObjectives.find((row) => row.objectiveId === input.objectiveId);
        if (!owned) return errorResult("unknown_objective");
        verifiedObjectiveTitle = input.objectiveTitle ?? owned.title;
      }
      if (input.evidence !== undefined) {
        const effectiveObjectiveId = input.objectiveId !== undefined
          ? input.objectiveId
          : resolveDelegationObjective(existing, commodoreObjectives).objective?.objectiveId;
        const { unconfirmedCount } = partitionDelegationEvidence(
          input.evidence as readonly AdmiralDelegationEvidence[],
          existing.commodoreId,
          effectiveObjectiveId,
        );
        if (unconfirmedCount > 0) return errorResult("invalid_evidence_link");
      }
      const updated = deps.store.updateDelegation(input.delegationId, {
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.needsAttention !== undefined ? { needsAttention: input.needsAttention } : {}),
        ...(input.attentionReason !== undefined ? { attentionReason: input.attentionReason } : {}),
        ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId, objectiveLinkSource: "explicit" as const } : {}),
        ...(verifiedObjectiveTitle !== undefined ? { objectiveTitle: verifiedObjectiveTitle } : {}),
        ...(input.evidence !== undefined ? { evidence: input.evidence as readonly AdmiralDelegationEvidence[] } : {}),
      });
      if (!updated) return errorResult("unknown_delegation");
      const kind = updated.status === "completed"
        ? "delegation_completed"
        : updated.needsAttention || updated.status === "waiting_input" || updated.status === "failed"
          ? "delegation_attention"
          : "delegation_updated";
      deps.onDelegationChanged(updated, {
        kind,
        title: updated.status === "completed"
          ? `Completed: ${updated.commodoreAlias}`
          : updated.needsAttention
            ? `Attention: ${updated.commodoreAlias}`
            : `Updated: ${updated.commodoreAlias}`,
        detail: updated.summary ?? updated.attentionReason,
      });
      return okResult({ delegation: updated });
    },
  );

  const answerCommodoreAsk = makeTool(
    "admiral_answer_commodore_ask",
    "Forward the person's answer to an open question (ask) raised by a Commodore so the Commodore can continue.",
    z.object({
      commodoreId: z.string().min(1).max(128),
      askId: z.string().min(1).max(128),
      answers: z.array(z.object({
        questionId: z.string().min(1).max(128),
        selectedOptionIds: z.array(z.string().min(1).max(128)).max(20),
        text: z.string().max(1000).default(""),
      }).strict()).min(1).max(10),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const result = deps.commodores.answerCommodoreAsk(input.commodoreId, input.askId, input.answers);
      return okResult(result);
    },
  );

  const listRoutines = makeTool(
    "admiral_list_routines",
    "List Admiral's scheduled routines with enabled state, next scheduled run timestamp, and local timezone.",
    z.object({}).strict(),
    () => {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const routines = deps.store.listRoutines().map((routine) => ({
        ...routine,
        nextRunAt: nextRoutineAt(routine, now()),
      }));
      return okResult({ timeZone, routines });
    },
  );

  const upsertRoutine = makeTool(
    "admiral_upsert_routine",
    "Create or update an Admiral scheduled routine (daily local HH:mm with weekdays, every 30-1440 minutes, or once at epoch-ms). Person-paused routines cannot be re-enabled by Admiral.",
    z.object({
      routineId: z.string().min(1).max(128).optional().describe("Existing routine ID to update; omit to create (or update by matching name)."),
      name: z.string().trim().min(1).max(60).describe("Unique routine name (max 20 routines)."),
      task: z.string().trim().min(1).max(1000).describe("Instruction Admiral will execute when this routine wakes."),
      schedule: routineScheduleSchema.describe("Daily local HH:mm + days (0=Sun..6=Sat), every 30-1440 minutes, or once at epoch-ms."),
      enabled: z.boolean().optional().describe("Whether the routine is active (cannot override person-paused routines)."),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const routine = deps.store.upsertRoutine(
        {
          ...(input.routineId !== undefined ? { routineId: input.routineId } : {}),
          name: input.name,
          task: input.task,
          schedule: input.schedule,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        },
        "admiral",
      );
      deps.onRoutinesChanged?.();
      return okResult({
        routine: { ...routine, nextRunAt: nextRoutineAt(routine, now()) },
        routines: deps.store.listRoutines().map((item) => ({ ...item, nextRunAt: nextRoutineAt(item, now()) })),
      });
    },
  );

  const removeRoutine = makeTool(
    "admiral_remove_routine",
    "Remove an Admiral scheduled routine by ID.",
    z.object({
      routineId: z.string().min(1).max(128).describe("Routine ID to remove."),
      reason: z.string().trim().min(1).max(200).optional().describe("Optional reason the routine is no longer needed."),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const removed = deps.store.removeRoutine(input.routineId);
      deps.onRoutinesChanged?.();
      return okResult({
        removedId: removed.id,
        routines: deps.store.listRoutines().map((item) => ({ ...item, nextRunAt: nextRoutineAt(item, now()) })),
      });
    },
  );

  const memoryDeps = { store: deps.store, commodores: deps.commodores, objectives: deps.objectives };
  const searchConversation = makeTool(
    "admiral_search_conversation",
    ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION,
    admiralSearchConversationInputSchema,
    (input) => okResult(searchAdmiralConversation(input, memoryDeps)),
  );
  const traceDelegation = makeTool(
    "admiral_trace_delegation",
    ADMIRAL_TRACE_DELEGATION_DESCRIPTION,
    admiralTraceDelegationInputSchema,
    (input) => okResult(traceAdmiralDelegation(input, memoryDeps)),
  );

  return [
    listCommodores,
    delegate,
    checkDelegation,
    readCommodore,
    updateDelegation,
    answerCommodoreAsk,
    listRoutines,
    upsertRoutine,
    removeRoutine,
    searchConversation,
    traceDelegation,
  ];
}
