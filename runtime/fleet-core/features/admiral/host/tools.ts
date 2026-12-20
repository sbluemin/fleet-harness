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
import { detailPage, listPage, preview, type AdmiralPages } from "./tool-pages.js";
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
  readonly pages: AdmiralPages;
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

const keyword = z.string().trim().min(1).max(200).optional();
const idSchema = z.string().min(1).max(128);
const evidenceSchema = z.object({
  kind: z.enum(["objective", "commodore_reply", "note"]),
  label: z.string().trim().min(1).max(200),
  commodoreId: idSchema.optional(),
  objectiveId: idSchema.optional(),
  detail: z.string().max(400).optional(),
}).strict();

const offset = z.number().int().min(0).max(1_000_000).optional();

function delegationSummary(item: AdmiralDelegation) {
  const { id, status, commodoreId, commodoreAlias, attentionReason, recoveredBy } = item;
  return {
    delegationId: id, status, commodoreId, commodoreAlias, recoveredBy,
    request: preview(item.request, 100),
    summary: item.summary !== item.latestReply ? preview(item.summary, 220) : undefined,
    latestReply: preview(item.latestReply, 220),
    updatedAt: item.updatedAt,
    attentionReason,
    ...(item.openAsks?.length ? { askCount: item.openAsks.length } : {}),
    ...(item.objectives?.length ? { objectiveCount: item.objectives.length, objective: item.objectives[0] } : {}),
  };
}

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
    "Roster. Search full roles, names or Theaters by one keyword. One match includes projects and goals. Pass commodoreId for full details.",
    z.object({ query: keyword, commodoreId: idSchema.optional(), offset }).strict(),
    ({ query, commodoreId, offset = 0 }) => {
      const needle = query?.toLowerCase();
      const role = (description?: string) => {
        const at = needle && description ? description.toLowerCase().indexOf(needle) : -1;
        if (at <= 0 || !description || !needle) return preview(description, 64);
        const chars = Array.from(description.slice(0, at));
        const prefix = chars.length > 32 ? "…" + chars.slice(-32).join("") : chars.join("");
        return prefix + preview(description.slice(at), needle.length + 48);
      };
      const rows = deps.commodores.listCommodores().filter((row) => {
        if (commodoreId) return row.commodoreId === commodoreId;
        return !needle || [row.label, row.alias, row.description, ...row.theaters.map((t) => t.label)]
          .some((value) => value?.toLowerCase().includes(needle));
      });
      const match = rows[0];
      if (commodoreId && !match) return errorResult("unknown_commodore");
      if (match && (commodoreId || (needle && rows.length === 1))) {
        const { openAsks: _privateAsks, description, theaters, ...profile } = match;
        const owned = deps.objectives.listObjectives(match.commodoreId).filter((o) => o.commodoreId === match.commodoreId);
        const delegations = deps.store.listDelegations().filter((d) => d.commodoreId === match.commodoreId);
        if (!commodoreId) {
          return okResult(detailPage({
            ...profile, role: role(description), theaters, objectives: owned.map(objectiveSummary),
            openAskCount: delegations.reduce((n, d) => n + (d.openAsks?.length ?? 0), 0),
          }, offset));
        }
        // Only expose the ledger's questions here. Reading a conversation is a separate request.
        return okResult(detailPage({
          ...profile, theaters,
          objectives: owned,
          activeDelegations: delegations.filter((d) => d.status !== "completed" && d.status !== "cancelled" && !d.recoveredBy).map(delegationSummary),
          openAsks: delegations.flatMap((d) => (d.openAsks ?? []).map((ask) => ({ ...ask, delegationId: d.id }))),
          description,
        }, offset));
      }
      return okResult(listPage("commodores", rows, offset, (row) => ({
        commodoreId: row.commodoreId, label: row.label, phase: row.phase, acceptsMessage: row.acceptsMessage,
        role: role(row.description),
      })));
    },
  );

  const delegate = makeTool(
    "admiral_delegate",
    "Send work to a roster UUID. retryOf only for an explicit retry of a failed delegation.",
    z.object({
      commodoreId: idSchema,
      retryOf: idSchema.optional(),
      request: z.string().trim().min(1).max(4000),
      theaterId: idSchema.optional(),
      objectiveId: idSchema.optional(),
      objectiveIds: z.array(idSchema).max(20).optional(),
      summary: z.string().trim().max(400).optional(),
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
    "Verified work status and replies. Optional query by request keyword or name. Use delegationId only for missing details, evidence or asks.",
    z.object({
      delegationId: idSchema.optional(), query: keyword, offset,
      waitForReply: z.boolean().optional(),
      timeoutMs: z.number().int().min(500).max(90_000).optional(),
    }).strict(),
    async (input) => {
      if (!input.delegationId) {
        // A refresh can reorder the ledger by updatedAt. Page in creation order.
        const needle = input.query?.toLowerCase();
        const list = deps.store.listDelegations()
          .filter((d) => !needle || d.request.toLowerCase().includes(needle) || d.commodoreAlias.toLowerCase().includes(needle))
          .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
        return okResult(listPage("delegations", list, input.offset ?? 0, (item) => {
          const { delegation, replies } = refreshDelegationFromLive(item);
          // Once settled, the monitor returns only the persisted summary.
          if (replies.length && delegation.status === "completed") deps.pages.replies.set(item.id, replies);
          return delegationSummary(delegation);
        }));
      }
      const id = input.delegationId;
      const initial = deps.store.getDelegation(id);
      if (!initial) return errorResult("unknown_delegation");

      const page = deps.pages.delegations.get(id);
      // A refresh can settle the task. Subsequent refreshes no longer carry
      // its replies, so finish this turn's verified snapshot consecutively.
      if (input.offset && (!page || page.next !== input.offset || page.token !== deps.store.tracking(id).pending)) {
        return errorResult("restart_from_first_page");
      }
      let detail: object;
      if (input.offset && page) {
        detail = page.detail;
      } else {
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
        const { objectives, openAsks: _asks, ...rest } = snapshot.delegation;
        const delegation = objectives?.every((item) => snapshot.objectives.some((o) => o.objectiveId === item.objectiveId))
          ? rest : { ...rest, objectives };
        detail = {
          delegation, commodorePhase: snapshot.commodorePhase, openAsks: snapshot.openAsks,
          objectives: snapshot.objectives, replies: deps.pages.replies.get(id) ?? snapshot.replies,
        };
      }
      if (deps.stopping() || deps.reporting()) return errorResult("admiral_read_only");
      const result = detailPage(detail, input.offset ?? 0);
      if ("nextOffset" in result && typeof result.nextOffset === "number") {
        deps.pages.delegations.set(id, { detail, next: result.nextOffset, token: deps.store.tracking(id).pending });
      } else {
        deps.pages.delegations.delete(id);
        deps.onChecked(id);
      }
      return okResult(result);
    },
  );

  const readCommodore = makeTool(
    "admiral_read_commodore",
    "Recent conversation (newest first) and open asks, only on explicit request.",
    z.object({
      commodoreId: idSchema, offset,
      afterSeq: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }).strict(),
    ({ commodoreId, offset = 0, ...options }) => {
      const key = JSON.stringify([commodoreId, options.afterSeq, options.limit]);
      const page = deps.pages.conversations.get(key);
      if (offset && page?.next !== offset) return errorResult("restart_from_first_page");
      const read = deps.commodores.readCommodore(commodoreId, offset ? { stateOnly: true } : options);
      if (!read) return errorResult("unknown_commodore");
      const { alias, phase, step, acceptsMessage, entries, openAsks } = read;
      const detail = offset && page ? page.detail : {
        commodoreId, alias, phase, step, acceptsMessage,
        openAsks, entries: [...entries].sort((a, b) => b.seq - a.seq),
      };
      const result = detailPage(detail, offset);
      if ("nextOffset" in result && typeof result.nextOffset === "number") {
        deps.pages.conversations.set(key, { detail, next: result.nextOffset });
      } else {
        deps.pages.conversations.delete(key);
      }
      return okResult(result);
    },
  );

  const updateDelegation = makeTool(
    "admiral_update_delegation",
    "Add explicit links, notes or summary. Status is verified. Cancel only on explicit instruction.",
    z.object({
      delegationId: idSchema,
      status: z.enum(DELEGATION_STATUSES).optional(),
      summary: z.string().max(1000).optional(),
      needsAttention: z.boolean().optional(),
      attentionReason: z.string().max(240).nullable().optional(),
      objectiveId: idSchema.optional(),
      objectiveTitle: z.string().max(200).optional(),
      objectiveIds: z.array(idSchema).max(20).optional(),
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
      if (input.status && input.status !== live.status && (input.status !== "cancelled" || live.status === "completed")) return errorResult("status_conflict", { delegation: delegationSummary(live) });
      if (input.needsAttention !== undefined && input.needsAttention !== live.needsAttention) return errorResult("attention_conflict", { delegation: delegationSummary(live) });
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
      return okResult({ delegation: delegationSummary(updated) });
    },
  );

  const answerCommodoreAsk = makeTool(
    "admiral_answer_commodore_ask",
    "Forward the person's explicit answer to an open ask.",
    z.object({
      commodoreId: idSchema,
      askId: idSchema,
      delegationId: idSchema.optional(),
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
    "Schedules in local time. Pass routineId for full task.",
    z.object({ routineId: idSchema.optional(), offset }).strict(),
    ({ routineId, offset = 0 }) => {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const routines = deps.store.listRoutines().map((routine) => ({
        ...routine,
        nextRunAt: nextRoutineAt(routine, now()),
      }));
      if (routineId) {
        const routine = routines.find((item) => item.id === routineId);
        return routine ? okResult(detailPage({ timeZone, routine }, offset)) : errorResult("unknown_routine");
      }
      return okResult({ timeZone, ...listPage("routines", routines, offset, (item) => ({
        ...item, task: preview(item.task, 64),
      })) });
    },
  );

  const upsertRoutine = makeTool(
    "admiral_upsert_routine",
    "Upsert by ID or name. Daily local HH:mm (Sun=0), interval minutes or once epoch ms. Respect person pauses.",
    z.object({
      routineId: idSchema.optional(),
      name: z.string().trim().min(1).max(60),
      task: z.string().trim().min(1).max(1000),
      schedule: routineScheduleSchema,
      enabled: z.boolean().optional(),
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
      });
    },
  );

  const removeRoutine = makeTool(
    "admiral_remove_routine",
    "Delete a routine.",
    z.object({
      routineId: idSchema,
      reason: z.string().trim().min(1).max(200).optional(),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const removed = deps.store.removeRoutine(input.routineId);
      deps.onRoutinesChanged?.();
      return okResult({
        removedId: removed.id,
      });
    },
  );

  const memoryDeps = { store: deps.store, commodores: deps.commodores, objectives: deps.objectives };
  const searchConversation = makeTool(
    "admiral_search_conversation",
    ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION,
    admiralSearchConversationInputSchema.extend({ offset }),
    ({ offset = 0, ...input }) => okResult(detailPage(searchAdmiralConversation(input, memoryDeps), offset)),
  );
  const traceDelegation = makeTool(
    "admiral_trace_delegation",
    ADMIRAL_TRACE_DELEGATION_DESCRIPTION,
    admiralTraceDelegationInputSchema.extend({ offset }),
    ({ offset = 0, ...input }) => okResult(detailPage(traceAdmiralDelegation(input, memoryDeps), offset)),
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
