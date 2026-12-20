import {
  ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION,
  ADMIRAL_TRACE_DELEGATION_DESCRIPTION,
  admiralSearchConversationInputSchema,
  admiralTraceDelegationInputSchema,
  searchAdmiralConversation,
  traceAdmiralDelegation,
} from "./memory-search.js";
import { randomUUID } from "node:crypto";
import { MAX_ADMIRAL_DELEGATIONS } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { z } from "zod";
import { decisionAnswersSchema } from "../../commodore/host/schemas/questions.js";
import { linkedIds, objectiveSummary, type DelegationMonitor } from "./delegations.js";
import type { AgentWorkspace } from "../../execution/host/agent/console-resident.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import type {
  AdmiralDelegation,
  AdmiralDelegationStatus,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { routineScheduleSchema } from "../../commodore/host/schemas/types.js";
import { nextRoutineAt } from "../../commodore/shared/routines.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "./ports.js";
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

/** 한 세션의 실제 주입 결과만 보여 준다. 모델이 파일 경로를 지정할 수 없다. */
export function createAdmiralPluginTool() {
  type OnInjection = NonNullable<AgentWorkspace["onPluginInjection"]>;
  let current: Parameters<OnInjection> | undefined;
  const onPluginInjection: OnInjection = (...args) => { current = args; };
  const tool = makeTool(
    "admiral_plugin",
    "Call with {} to list this session's Fleet plugin MCP servers and skills. Pass a skill index to read its SKILL.md, then offset=nextOffset if returned.",
    z.object({ skill: z.number().int().nonnegative().optional(), offset: z.number().int().nonnegative().optional() }).strict(),
    async ({ skill, offset }) => {
      if (!current) return errorResult("plugins_unavailable");
      const [{ skills, mcpServers }, readSkill] = current;
      if (skill === undefined) return okResult({ skills: skills.map((entry, index) => ({ ...entry, index })), mcpServers });
      const page = await readSkill(skill, offset ?? 0);
      return page ? okResult({ ...skills[skill], ...page }) : errorResult("skill_unavailable");
    },
  );
  return { tool, onPluginInjection };
}

export interface AdmiralToolDeps {
  readonly store: AdmiralStore;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly stopping: () => boolean;
  readonly currentTurnId: () => string | undefined;
  readonly currentSourceMessageSeq: () => number | undefined;
  readonly monitor: DelegationMonitor;
  readonly inHumanTurn: () => boolean;
  readonly reporting: () => boolean;
  readonly onChecked: (id: string) => void;
  readonly onDelegationChanged: (delegation: AdmiralDelegation, activity: {
    readonly kind: "delegation_created" | "delegation_updated" | "delegation_completed" | "delegation_attention" | "commodore_reply";
    readonly title: string;
    readonly detail?: string;
  }) => void;
  readonly onTranscriptDelegation: (delegation: AdmiralDelegation, summary: string) => number;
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

  const refreshDelegationFromLive = deps.monitor.refresh;
  const selectedObjectives = (commodoreId: string, ids: readonly string[]) => {
    const owned = deps.objectives.listObjectives(commodoreId);
    return [...new Set(ids)].map((id) => {
      const row = owned.find((candidate) => candidate.objectiveId === id && candidate.commodoreId === commodoreId);
      if (!row) throw new Error("unknown_objective");
      return objectiveSummary(row);
    });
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
          .filter((item) => item.commodoreId === commodore.commodoreId && (item.status === "queued" || item.status === "working" || item.status === "waiting_input" || (item.status === "failed" && !item.recoveredBy)))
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
          openAsks: delegations.filter((item) => item.commodoreId === commodore.commodoreId)
            .flatMap((item) => item.openAsks ?? []),
          activeDelegations,
          objectives: objectives.map(objectiveSummary),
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
      retryOf: z.string().min(1).max(128).optional().describe("Only for an explicit retry of a failed task, its previous delegation ID. Omit for independent tasks."),
      request: z.string().trim().min(1).max(4000).describe("Clear instruction or question to deliver to the Commodore."),
      theaterId: z.string().min(1).max(128).optional().describe("Optional Theater ID hint for this delegation."),
      objectiveId: z.string().min(1).max(128).optional().describe("Optional existing Objective ID related to this delegation."),
      objectiveIds: z.array(z.string().min(1).max(128)).max(20).optional().describe("All existing Objectives explicitly requested for this task. Omit for unrelated work."),
      summary: z.string().trim().max(400).optional().describe("Short one-line summary of the delegated task."),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const retained = deps.store.listDelegations().filter((item) =>
        (item.status !== "completed" && item.status !== "cancelled" && !item.recoveredBy) || deps.store.tracking(item.id).pending);
      if (retained.length >= MAX_ADMIRAL_DELEGATIONS) return errorResult("delegation_limit");
      const target = deps.commodores.listCommodores().find((item) => item.commodoreId === input.commodoreId);
      if (!target) return errorResult("unknown_commodore");
      const theater = input.theaterId
        ? target.theaters.find((row) => row.theaterId === input.theaterId)
        : target.theaters[0];
      if (input.theaterId && !theater) return errorResult("unknown_theater");
      const objectives = selectedObjectives(input.commodoreId, [
        ...(input.objectiveId ? [input.objectiveId] : []), ...(input.objectiveIds ?? []),
      ]);
      if (input.retryOf) {
        const previous = deps.store.getDelegation(input.retryOf);
        if (!deps.inHumanTurn() || !previous || previous.commodoreId !== input.commodoreId || previous.status !== "failed"
          || previous.recoveredBy || linkedIds(previous).some((id) => !objectives.some((row) => row.objectiveId === id))) {
          return errorResult("invalid_retry");
        }
      }
      const objective = objectives[0];
      const id = randomUUID();
      const request = objectives.length
        ? input.request + "\nLinked Objectives: " + objectives.map((row) => row.objectiveId).join(", ")
        : input.request;
      const dispatched = deps.commodores.dispatchToCommodore(input.commodoreId, request, id);
      const delegation = deps.store.createDelegation({
        sourceMessageSeq: deps.currentSourceMessageSeq(),
        sourceTurnId: deps.currentTurnId(),
        id, objectives, ...(input.retryOf ? { retryOf: input.retryOf } : {}),
        commodoreId: dispatched.commodoreId,
        commodoreAlias: dispatched.commodoreAlias,
        ...(theater ? { theaterId: theater.theaterId, theaterLabel: theater.label } : {}),
        ...(objective ? { objectiveId: objective.objectiveId, objectiveTitle: objective.title, objectiveLinkSource: "explicit" } : {}),
        request: input.request,
        status: "queued",
        ...(input.summary ? { summary: input.summary } : {}),
        commodoreMessageSeq: dispatched.seq,
      });
      const transcriptSeq = deps.onTranscriptDelegation(delegation, input.summary ?? input.request.slice(0, 200));
      deps.store.updateDelegation(delegation.id, { transcriptSeq });
      deps.onDelegationChanged(delegation, {
        kind: "delegation_created",
        title: `Delegated to ${delegation.commodoreAlias}`,
        detail: input.summary ?? input.request.slice(0, 200),
      });
      deps.monitor.refresh(deps.store.getDelegation(delegation.id)!, true);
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
        for (const row of list) deps.onChecked(row.delegation.id);
        return okResult({ delegations: list });
      }
      const initial = deps.store.getDelegation(input.delegationId);
      if (!initial) return errorResult("unknown_delegation");

      let snapshot = refreshDelegationFromLive(initial);
      if (input.waitForReply && !snapshot.delegation.latestReply && !snapshot.delegation.needsAttention && snapshot.delegation.status !== "completed" && !deps.stopping()) {
        const deadline = Date.now() + (input.timeoutMs ?? 30_000);
        while (Date.now() < deadline && !deps.stopping()) {
          await sleep(500);
          const current = deps.store.getDelegation(input.delegationId);
          if (!current) break;
          snapshot = refreshDelegationFromLive(current);
          if (snapshot.delegation.latestReply || snapshot.openAsks.length || snapshot.delegation.needsAttention || snapshot.delegation.status === "completed") break;
          if (snapshot.commodorePhase === "error" || snapshot.commodorePhase === "off") break;
        }
      }
      deps.onChecked(input.delegationId);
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
    "Add explicitly related Objectives, evidence notes or a summary. Status follows verified outcomes and linked Objectives, and cannot be overridden. Cancel only on explicit instruction.",
    z.object({
      delegationId: z.string().min(1).max(128),
      status: z.enum(DELEGATION_STATUSES).optional(),
      summary: z.string().max(1000).optional(),
      needsAttention: z.boolean().optional(),
      attentionReason: z.string().max(240).nullable().optional(),
      objectiveId: z.string().min(1).max(128).optional(),
      objectiveTitle: z.string().max(200).optional(),
      objectiveIds: z.array(z.string().min(1).max(128)).max(20).optional(),
      evidence: z.array(evidenceSchema).max(20).optional(),
    }).strict(),
    (input) => {
      const current = deps.store.getDelegation(input.delegationId);
      if (!current) return errorResult("unknown_delegation");
      if (current.recoveredBy) return errorResult("delegation_closed");
      if ((current.status === "completed" || current.status === "cancelled") && (input.objectiveId || input.objectiveIds?.length)) {
        return errorResult("delegation_closed");
      }
      const ids = [...linkedIds(current), ...(input.objectiveId ? [input.objectiveId] : []), ...(input.objectiveIds ?? [])];
      const objectives = selectedObjectives(current.commodoreId, ids);
      if (input.evidence?.some((entry) => (entry.commodoreId && entry.commodoreId !== current.commodoreId)
        || (entry.objectiveId && !ids.includes(entry.objectiveId)))) return errorResult("invalid_evidence_link");
      if (objectives.length !== linkedIds(current).length) {
        deps.store.updateDelegation(current.id, { objectives, objectiveId: objectives[0]?.objectiveId, objectiveTitle: objectives[0]?.title, objectiveLinkSource: "explicit" });
      }
      const live = deps.monitor.refresh(deps.store.getDelegation(current.id)!).delegation;
      if (input.status && input.status !== live.status && (input.status !== "cancelled" || live.status === "completed")) return errorResult("status_conflict", { delegation: live });
      if (input.needsAttention !== undefined && input.needsAttention !== live.needsAttention) return errorResult("attention_conflict", { delegation: live });
      const updated = deps.store.updateDelegation(input.delegationId, {
        ...(input.status === "cancelled" ? { status: input.status, needsAttention: false, openAsks: [], tracking: {} } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(live.needsAttention && input.attentionReason ? { attentionReason: input.attentionReason } : {}),
        ...(input.evidence ? { evidence: [...(live.evidence ?? []).filter((entry) => entry.kind !== "note"), ...input.evidence.filter((entry) => entry.kind === "note")] } : {}),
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
      delegationId: z.string().min(1).max(128).optional(),
      answers: decisionAnswersSchema.shape.answers,
    }).strict(),
    (input) => {
      if (deps.stopping() || !deps.inHumanTurn()) return errorResult("human_answer_required");
      const item = deps.store.listDelegations().find((row) => row.commodoreId === input.commodoreId
        && (!input.delegationId || row.id === input.delegationId) && row.openAsks?.some((ask) => ask.id === input.askId));
      if (!item) return errorResult("unknown_ask");
      return okResult(deps.monitor.answer({ delegationId: item.id, askId: input.askId, answers: input.answers }));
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
  ].map((tool) => ({
    ...tool,
    execute: (args, context) => deps.reporting() || deps.stopping()
      ? Promise.resolve(errorResult("admiral_read_only"))
      : tool.execute(args, context),
  }));
}
