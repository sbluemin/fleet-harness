import {
  ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION,
  ADMIRAL_TRACE_DELEGATION_DESCRIPTION,
  admiralSearchConversationInputSchema,
  admiralTraceDelegationInputSchema,
  isClearedDelegation,
  searchAdmiralConversation,
  traceAdmiralDelegation,
} from "./memory-search.js";
import { randomUUID } from "node:crypto";
import {
  isTaskVisibleByDefault,
  MAX_ADMIRAL_DELEGATIONS,
  type AdmiralDelegation,
  type AdmiralTask,
  type AdmiralTaskMetadata,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { z } from "zod";
import { decisionAnswersSchema } from "../../commodore/host/schemas/questions.js";
import { linkedIds, objectiveSummary, type DelegationMonitor } from "./delegations.js";
import type { AgentWorkspace } from "../../execution/host/agent/console-resident.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { routineScheduleSchema } from "../../commodore/host/schemas/types.js";
import { nextRoutineAt } from "../../commodore/shared/routines.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "./ports.js";
import type { AdmiralPersistedState, AdmiralStore } from "./store.js";
import {
  MAX_ADMIRAL_TASK_DESCRIPTION,
  MAX_ADMIRAL_TASK_EMOJI,
  MAX_ADMIRAL_TASK_TITLE,
  searchAdmiralTasks,
} from "./tasks.js";
import { detailPage, listPage, preview, type AdmiralPages } from "./tool-pages.js";

const ERROR_CODE = /^[a-z][a-z0-9_]{1,63}$/;

function safeErrorCode(error: unknown, fallback: string): string {
  if (error instanceof Error && ERROR_CODE.test(error.message)) return error.message;
  return fallback;
}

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
        return errorResult(safeErrorCode(error, "admiral_tool_failed"));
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
  readonly onTasksChanged: () => void;
  readonly onTranscriptDelegation: (delegation: AdmiralDelegation, summary: string) => number;
  readonly onRoutinesChanged?: () => void;
  readonly now?: () => number;
}

const keyword = z.string().trim().min(1).max(200).optional();
const idSchema = z.string().min(1).max(128);
const taskTitleSchema = z.string().trim().min(1).max(MAX_ADMIRAL_TASK_TITLE);
const taskDescriptionSchema = z.string().trim().min(1).max(MAX_ADMIRAL_TASK_DESCRIPTION);
const taskEmojiSchema = z.string().trim().min(1).max(MAX_ADMIRAL_TASK_EMOJI);

const taskMetadataSchema = z.object({
  title: taskTitleSchema,
  description: taskDescriptionSchema,
  emoji: taskEmojiSchema,
}).strict();

// Flat single-object schema (no nested anyOf) so Claude, OpenAI, and Antigravity
// expose every property cleanly while Zod superRefine enforces exact XOR semantics.
const taskInputSchema = z.object({
  id: idSchema.optional(),
  title: taskTitleSchema.optional(),
  description: taskDescriptionSchema.optional(),
  emoji: taskEmojiSchema.optional(),
}).strict().superRefine((value, ctx) => {
  const hasId = value.id !== undefined;
  const hasTitle = value.title !== undefined;
  const hasDescription = value.description !== undefined;
  const hasEmoji = value.emoji !== undefined;
  if (hasId && (hasTitle || hasDescription || hasEmoji)) {
    ctx.addIssue({ code: "custom", path: ["id"], message: "Pass either {id} alone or {title, description, emoji}." });
    return;
  }
  if (!hasId && (!hasTitle || !hasDescription || !hasEmoji)) {
    ctx.addIssue({ code: "custom", message: "Pass either {id} or {title, description, emoji}." });
  }
});

const evidenceSchema = z.object({
  kind: z.enum(["objective", "commodore_reply", "note"]),
  label: z.string().trim().min(1).max(200),
  commodoreId: idSchema.optional(),
  objectiveId: idSchema.optional(),
  detail: z.string().max(400).optional(),
}).strict();

const offset = z.number().int().min(0).max(1_000_000).optional();

function toTaskInput(value: z.output<typeof taskInputSchema>): AdmiralTaskMetadata | { readonly id: string } {
  return value.id !== undefined
    ? { id: value.id }
    : { title: value.title!, description: value.description!, emoji: value.emoji! };
}

function delegationSummary(item: AdmiralDelegation) {
  const { id, taskId, status, commodoreId, commodoreAlias, attentionReason, recoveredBy } = item;
  return {
    delegationId: id, taskId, status, commodoreId, commodoreAlias, recoveredBy,
    request: preview(item.request, 100),
    summary: item.summary !== item.latestReply ? preview(item.summary, 220) : undefined,
    latestReply: preview(item.latestReply, 220),
    updatedAt: item.updatedAt,
    attentionReason,
    ...(item.openAsks?.length ? { askCount: item.openAsks.length } : {}),
    ...(item.objectives?.length ? { objectiveCount: item.objectives.length, objective: item.objectives[0] } : {}),
  };
}

function taskDelegationPreview(item: AdmiralDelegation) {
  return {
    delegationId: item.id,
    commodoreAlias: item.commodoreAlias,
    status: item.status,
    ...(item.recoveredBy ? { recoveredBy: item.recoveredBy } : {}),
    ...(item.attentionReason ? { attentionReason: preview(item.attentionReason, 80) } : {}),
    ...(item.openAsks?.length ? { askCount: item.openAsks.length } : {}),
    ...(item.objectives?.length ? { objectiveCount: item.objectives.length } : {}),
    ...(item.latestReply ? { latestReply: preview(item.latestReply, 100) } : {}),
  };
}

function taskListRow(task: AdmiralTask, delegationsById: ReadonlyMap<string, AdmiralDelegation>) {
  const members = task.delegationIds.flatMap((id) => {
    const item = delegationsById.get(id);
    return item ? [item] : [];
  });
  // Cap per-task delegation previews so a large task never overflows listPage's 8KB budget.
  const prioritized = [...members].sort((a, b) =>
    Number(b.needsAttention) - Number(a.needsAttention) || b.updatedAt - a.updatedAt,
  );
  return {
    taskId: task.id,
    emoji: task.emoji,
    title: task.title,
    description: preview(task.description, 100),
    status: task.status,
    ...(task.archivedAt !== undefined ? { archivedAt: task.archivedAt } : {}),
    delegationCount: task.delegationIds.length,
    updatedAt: task.updatedAt,
    ...(task.completedAt !== undefined ? { completedAt: task.completedAt } : {}),
    delegations: prioritized.slice(0, 5).map(taskDelegationPreview),
  };
}

function delegationDetail(
  snapshot: ReturnType<DelegationMonitor["refresh"]>,
  cachedReplies: ReturnType<DelegationMonitor["refresh"]>["replies"] | undefined,
  omitTaskId = false,
) {
  const { objectives, openAsks: _asks, taskId, ...rest } = snapshot.delegation;
  const base = omitTaskId ? rest : { taskId, ...rest };
  const delegation = objectives?.every((item) => snapshot.objectives.some((o) => o.objectiveId === item.objectiveId))
    ? base : { ...base, objectives };
  return {
    delegation,
    commodorePhase: snapshot.commodorePhase,
    openAsks: snapshot.openAsks,
    objectives: snapshot.objectives,
    replies: cachedReplies ?? snapshot.replies,
  };
}

function isClearedTask(
  task: AdmiralTask,
  delegationsById: ReadonlyMap<string, AdmiralDelegation>,
  state: AdmiralPersistedState,
): boolean {
  if (state.clearedThrough <= 0) return false;
  if (task.sourceMessageSeqs.some((seq) => seq > state.clearedThrough)) return false;
  const members = task.delegationIds.flatMap((id) => {
    const item = delegationsById.get(id);
    return item ? [item] : [];
  });
  if (members.some((item) => !isClearedDelegation(item, state))) return false;
  if (members.length > 0 || task.sourceMessageSeqs.length > 0) return true;
  return state.clearedAt === undefined || task.createdAt <= state.clearedAt;
}

export function createAdmiralTools(deps: AdmiralToolDeps): readonly ConsoleMcpTool[] {
  const now = deps.now ?? Date.now;
  const refreshDelegationFromLive = deps.monitor.refresh;
  const activeContext = () => {
    const state = deps.store.readState();
    const allDelegations = deps.store.listDelegations();
    const delegationsById = new Map(allDelegations.map((item) => [item.id, item]));
    return { state, allDelegations, delegationsById };
  };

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
        const { state } = activeContext();
        const { openAsks: _privateAsks, description, theaters, ...profile } = match;
        const owned = deps.objectives.listObjectives(match.commodoreId).filter((o) => o.commodoreId === match.commodoreId);
        const delegations = deps.store.listDelegations().filter((d) => d.commodoreId === match.commodoreId && !isClearedDelegation(d, state));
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

  const delegationItemSchema = z.object({
    commodoreId: idSchema,
    retryOf: idSchema.optional(),
    request: z.string().trim().min(1).max(4000),
    theaterId: idSchema.optional(),
    objectiveId: idSchema.optional(),
    objectiveIds: z.array(idSchema).max(20).optional(),
    summary: z.string().trim().max(400).optional(),
  }).strict();

  const delegate = makeTool(
    "admiral_delegate",
    "Delegate work under one task: {title,description,emoji} (AI summary + 1 emoji) or {id}. Batch parallel Commodores in delegations[]. retryOf requires the failed delegation's task id.",
    z.object({
      task: taskInputSchema,
      delegations: z.array(delegationItemSchema).min(1).max(20),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const { state, allDelegations, delegationsById } = activeContext();
      const retained = allDelegations.filter((item) =>
        (item.status !== "completed" && item.status !== "cancelled" && !item.recoveredBy) || deps.store.tracking(item.id).pending);
      if (retained.length + input.delegations.length > MAX_ADMIRAL_DELEGATIONS) return errorResult("delegation_limit");

      const taskInput = toTaskInput(input.task);
      const taskCheck = deps.store.validateTaskInput(taskInput);
      if (!taskCheck.ok) return errorResult(taskCheck.error);
      if ("id" in taskInput) {
        const existingTask = deps.store.getTask(taskInput.id);
        if (!existingTask || isClearedTask(existingTask, delegationsById, state)) return errorResult("unknown_task");
      }

      const commodores = deps.commodores.listCommodores();
      const seenRetries = new Set<string>();
      const prepared: {
        readonly commodoreId: string;
        readonly retryOf?: string;
        readonly request: string;
        readonly summary?: string;
        readonly theater: (typeof commodores)[number]["theaters"][number] | undefined;
        readonly objectives: ReturnType<typeof selectedObjectives>;
        readonly objective: ReturnType<typeof selectedObjectives>[number] | undefined;
      }[] = [];

      for (let index = 0; index < input.delegations.length; index++) {
        const item = input.delegations[index]!;
        const target = commodores.find((row) => row.commodoreId === item.commodoreId);
        if (!target) return errorResult("unknown_commodore", { index, commodoreId: item.commodoreId });
        const theater = item.theaterId
          ? target.theaters.find((row) => row.theaterId === item.theaterId)
          : target.theaters[0];
        if (item.theaterId && !theater) return errorResult("unknown_theater", { index, commodoreId: item.commodoreId });
        const objectives = selectedObjectives(item.commodoreId, [
          ...(item.objectiveId ? [item.objectiveId] : []),
          ...(item.objectiveIds ?? []),
        ]);
        if (item.retryOf) {
          if (seenRetries.has(item.retryOf)) return errorResult("invalid_retry", { index, commodoreId: item.commodoreId });
          seenRetries.add(item.retryOf);
          const previous = deps.store.getDelegation(item.retryOf);
          const sameTask = "id" in taskInput && previous !== null && taskInput.id === previous.taskId;
          if (!deps.inHumanTurn() || !previous || isClearedDelegation(previous, state) || !sameTask || previous.commodoreId !== item.commodoreId || previous.status !== "failed"
            || previous.recoveredBy || linkedIds(previous).some((id) => !objectives.some((row) => row.objectiveId === id))) {
            return errorResult("invalid_retry", { index, commodoreId: item.commodoreId });
          }
        }
        prepared.push({ ...item, theater, objectives, objective: objectives[0] });
      }

      let resolvedTask: AdmiralTaskMetadata | { readonly id: string } = taskInput;
      let resolvedTaskId: string | undefined = "id" in taskInput ? taskInput.id : undefined;
      const delegated: {
        readonly index: number;
        readonly delegationId: string;
        readonly commodoreId: string;
        readonly status: AdmiralDelegation["status"];
        readonly postDispatchError?: string;
      }[] = [];

      for (let index = 0; index < prepared.length; index++) {
        const item = prepared[index]!;
        let dispatched: ReturnType<AdmiralCommodorePort["dispatchToCommodore"]> | null = null;
        try {
          const id = randomUUID();
          const request = item.objectives.length
            ? item.request + "\nLinked Objectives: " + item.objectives.map((row) => row.objectiveId).join(", ")
            : item.request;
          dispatched = deps.commodores.dispatchToCommodore(item.commodoreId, request, id);
          const delegation = deps.store.createDelegation({
            task: resolvedTask,
            sourceMessageSeq: deps.currentSourceMessageSeq(),
            sourceTurnId: deps.currentTurnId(),
            id,
            objectives: item.objectives,
            ...(item.retryOf ? { retryOf: item.retryOf } : {}),
            commodoreId: dispatched.commodoreId,
            commodoreAlias: dispatched.commodoreAlias,
            ...(item.theater ? { theaterId: item.theater.theaterId, theaterLabel: item.theater.label } : {}),
            ...(item.objective ? { objectiveId: item.objective.objectiveId, objectiveTitle: item.objective.title, objectiveLinkSource: "explicit" } : {}),
            request: item.request,
            status: "queued",
            ...(item.summary ? { summary: item.summary } : {}),
            commodoreMessageSeq: dispatched.seq,
          });
          resolvedTaskId = delegation.taskId;
          resolvedTask = { id: delegation.taskId };

          let postDispatchError: string | undefined;
          try {
            const transcriptSeq = deps.onTranscriptDelegation(delegation, item.summary ?? item.request.slice(0, 200));
            deps.store.updateDelegation(delegation.id, { transcriptSeq });
            deps.onDelegationChanged(delegation, {
              kind: "delegation_created",
              title: `Delegated to ${delegation.commodoreAlias}`,
              detail: item.summary ?? item.request.slice(0, 200),
            });
            deps.monitor.refresh(deps.store.getDelegation(delegation.id)!, true);
          } catch (sideEffectError) {
            postDispatchError = safeErrorCode(sideEffectError, "post_dispatch_failed");
          }

          delegated.push({
            index,
            delegationId: delegation.id,
            commodoreId: delegation.commodoreId,
            status: delegation.status,
            ...(postDispatchError ? { postDispatchError } : {}),
          });
        } catch (error) {
          const code = safeErrorCode(error, dispatched ? "post_dispatch_failed" : "dispatch_failed");
          const notDispatched = prepared.slice(index + 1).map((rest, restIdx) => ({
            index: index + 1 + restIdx,
            commodoreId: rest.commodoreId,
          }));
          const failed = {
            index,
            commodoreId: item.commodoreId,
            error: code,
            ...(dispatched ? { dispatched: true as const, commodoreMessageSeq: dispatched.seq } : {}),
          };
          if (delegated.length > 0 || dispatched) {
            return errorResult("partial_dispatch_failure", {
              ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}),
              delegated,
              failed,
              notDispatched,
            });
          }
          return errorResult(code, { failed, notDispatched });
        }
      }

      return okResult({
        taskId: resolvedTaskId,
        delegations: delegated.map(({ index: _index, ...entry }) => entry),
      });
    },
  );

  const taskPendingToken = (delegationIds: readonly string[]) =>
    delegationIds.map((id) => `${id}:${deps.store.tracking(id).pending ?? ""}`).join("|");

  const tasks = makeTool(
    "admiral_tasks",
    "Tasks and delegations. {} lists active and recent (24h) tasks. query or includeArchived=true searches archived/older tasks. Pass taskId or delegationId only for full details or asks.",
    z.object({
      taskId: idSchema.optional(),
      delegationId: idSchema.optional(),
      query: keyword,
      includeArchived: z.boolean().optional(),
      offset,
    }).strict(),
    (input) => {
      if (input.taskId && input.delegationId) return errorResult("invalid_arguments");

      const { state, allDelegations, delegationsById } = activeContext();

      if (!input.taskId && !input.delegationId) {
        const visibleDelegations = allDelegations.filter((item) => !isClearedDelegation(item, state));
        const visibleDelegationsById = new Map(visibleDelegations.map((item) => [item.id, item]));
        const visibleTasks = deps.store.listTasks().filter((task) => !isClearedTask(task, delegationsById, state));
        const matched = input.query
          ? searchAdmiralTasks(visibleTasks, visibleDelegations, input.query)
          : input.includeArchived
            ? visibleTasks
            : visibleTasks.filter((task) => isTaskVisibleByDefault(task, now()));
        // Page in stable creation order so updatedAt shifts never skip or duplicate rows.
        const list = [...matched].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
        return okResult(listPage("tasks", list, input.offset ?? 0, (task) => taskListRow(task, visibleDelegationsById)));
      }

      if (input.taskId) {
        const id = input.taskId;
        const initial = deps.store.getTask(id);
        if (!initial || isClearedTask(initial, delegationsById, state)) return errorResult("unknown_task");
        const page = deps.pages.tasks.get(id);
        if (input.offset && (!page || page.next !== input.offset || page.token !== taskPendingToken(initial.delegationIds))) {
          return errorResult("restart_from_first_page");
        }
        let detail: object;
        if (input.offset && page) {
          detail = page.detail;
        } else {
          const memberDetails = initial.delegationIds.flatMap((delegationId) => {
            const current = deps.store.getDelegation(delegationId);
            if (!current || isClearedDelegation(current, state)) return [];
            const snapshot = refreshDelegationFromLive(current);
            if (snapshot.replies.length && snapshot.delegation.status === "completed") {
              deps.pages.replies.set(delegationId, snapshot.replies);
            }
            return [delegationDetail(snapshot, deps.pages.replies.get(delegationId), true)];
          });
          const freshTask = deps.store.getTask(id) ?? initial;
          detail = { task: freshTask, delegations: memberDetails };
        }
        if (deps.stopping() || deps.reporting()) return errorResult("admiral_read_only");
        const result = detailPage(detail, input.offset ?? 0);
        const latest = deps.store.getTask(id) ?? initial;
        if ("nextOffset" in result && typeof result.nextOffset === "number") {
          deps.pages.tasks.set(id, { detail, next: result.nextOffset, token: taskPendingToken(latest.delegationIds) });
        } else {
          deps.pages.tasks.delete(id);
          for (const delegationId of latest.delegationIds) deps.onChecked(delegationId);
        }
        return okResult(result);
      }

      const id = input.delegationId!;
      const initial = deps.store.getDelegation(id);
      if (!initial || isClearedDelegation(initial, state)) return errorResult("unknown_delegation");
      const page = deps.pages.delegations.get(id);
      if (input.offset && (!page || page.next !== input.offset || page.token !== deps.store.tracking(id).pending)) {
        return errorResult("restart_from_first_page");
      }
      let detail: object;
      if (input.offset && page) {
        detail = page.detail;
      } else {
        const snapshot = refreshDelegationFromLive(initial);
        if (snapshot.replies.length && snapshot.delegation.status === "completed") {
          deps.pages.replies.set(id, snapshot.replies);
        }
        detail = delegationDetail(snapshot, deps.pages.replies.get(id));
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

  const manageTask = makeTool(
    "admiral_manage_task",
    "Manage tasks (update, merge, split, archive settled only, restore) or explicit delegation links/notes/summary.",
    z.object({
      action: z.enum(["update", "merge", "split", "archive", "restore"]),
      taskId: idSchema.optional(),
      title: taskTitleSchema.optional(),
      description: taskDescriptionSchema.optional(),
      emoji: taskEmojiSchema.optional(),
      sourceTaskIds: z.array(idSchema).min(1).max(20).optional(),
      delegationIds: z.array(idSchema).min(1).max(50).optional(),
      newTask: taskMetadataSchema.optional(),
      delegationId: idSchema.optional(),
      summary: z.string().max(1000).optional(),
      objectiveId: idSchema.optional(),
      objectiveIds: z.array(idSchema).max(20).optional(),
      evidence: z.array(evidenceSchema).max(20).optional(),
    }).strict(),
    (input) => {
      const { state, delegationsById } = activeContext();
      const visibleTask = (taskId: string) => {
        const task = deps.store.getTask(taskId);
        return task && !isClearedTask(task, delegationsById, state) ? task : null;
      };
      const metadataPatch: Partial<AdmiralTaskMetadata> = {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.emoji !== undefined ? { emoji: input.emoji } : {}),
      };
      const hasMetadataPatch = Object.keys(metadataPatch).length > 0;

      if (input.action === "archive" || input.action === "restore") {
        if (!input.taskId) return errorResult("missing_task_id");
        if (!visibleTask(input.taskId)) return errorResult("unknown_task");
        const task = deps.store.archiveTask(input.taskId, input.action === "archive");
        deps.onTasksChanged();
        return okResult({
          taskId: task.id,
          status: task.status,
          ...(task.archivedAt !== undefined ? { archivedAt: task.archivedAt } : {}),
        });
      }

      if (input.action === "merge") {
        if (!input.taskId || !input.sourceTaskIds?.length) return errorResult("invalid_arguments");
        if (!visibleTask(input.taskId) || input.sourceTaskIds.some((id) => !visibleTask(id))) {
          return errorResult("unknown_task");
        }
        const task = deps.store.mergeTasks(input.taskId, input.sourceTaskIds, hasMetadataPatch ? metadataPatch : undefined);
        deps.onTasksChanged();
        return okResult({
          taskId: task.id,
          status: task.status,
          delegationCount: task.delegationIds.length,
        });
      }

      if (input.action === "split") {
        if (!input.taskId || !input.delegationIds?.length || !input.newTask) return errorResult("invalid_arguments");
        if (!visibleTask(input.taskId)) return errorResult("unknown_task");
        if (input.delegationIds.some((id) => {
          const item = deps.store.getDelegation(id);
          return !item || isClearedDelegation(item, state);
        })) return errorResult("unknown_delegation");
        const { source, created } = deps.store.splitTask(input.taskId, input.delegationIds, input.newTask);
        deps.onTasksChanged();
        return okResult({
          sourceTaskId: source.id,
          sourceCount: source.delegationIds.length,
          createdTaskId: created.id,
          createdCount: created.delegationIds.length,
        });
      }

      // action === "update"
      const hasTaskUpdate = Boolean(input.taskId && hasMetadataPatch);
      const hasDelegationUpdate = Boolean(
        input.delegationId && (input.summary !== undefined || input.objectiveId || input.objectiveIds?.length || input.evidence),
      );
      if (!hasTaskUpdate && !hasDelegationUpdate) return errorResult("invalid_arguments");

      if (hasTaskUpdate && !visibleTask(input.taskId!)) return errorResult("unknown_task");

      let preparedDelegation: {
        readonly current: AdmiralDelegation;
        readonly ids: string[];
        readonly objectives: ReturnType<typeof selectedObjectives>;
      } | null = null;
      if (hasDelegationUpdate) {
        const current = deps.store.getDelegation(input.delegationId!);
        if (!current || isClearedDelegation(current, state)) return errorResult("unknown_delegation");
        if (current.recoveredBy) return errorResult("delegation_closed");
        if ((current.status === "completed" || current.status === "cancelled") && (input.objectiveId || input.objectiveIds?.length)) {
          return errorResult("delegation_closed");
        }
        const ids = [...linkedIds(current), ...(input.objectiveId ? [input.objectiveId] : []), ...(input.objectiveIds ?? [])];
        const objectives = selectedObjectives(current.commodoreId, ids);
        if (input.evidence?.some((entry) => (entry.commodoreId && entry.commodoreId !== current.commodoreId)
          || (entry.objectiveId && !ids.includes(entry.objectiveId)))) {
          return errorResult("invalid_evidence_link");
        }
        preparedDelegation = { current, ids, objectives };
      }

      let updatedTask: AdmiralTask | undefined;
      if (hasTaskUpdate) {
        updatedTask = deps.store.updateTask(input.taskId!, metadataPatch);
      }

      let updatedDelegation: AdmiralDelegation | undefined;
      if (preparedDelegation) {
        const { current, objectives } = preparedDelegation;
        if (objectives.length !== linkedIds(current).length) {
          deps.store.updateDelegation(current.id, {
            objectives,
            objectiveId: objectives[0]?.objectiveId,
            objectiveTitle: objectives[0]?.title,
            objectiveLinkSource: "explicit",
          });
        }
        const live = deps.monitor.refresh(deps.store.getDelegation(current.id)!).delegation;
        const updated = deps.store.updateDelegation(current.id, {
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.evidence ? { evidence: [...(live.evidence ?? []).filter((entry) => entry.kind !== "note"), ...input.evidence.filter((entry) => entry.kind === "note")] } : {}),
        });
        if (!updated) return errorResult("unknown_delegation");
        updatedDelegation = updated;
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
      }

      if (!updatedDelegation) deps.onTasksChanged();
      return okResult({
        ...(updatedTask ? { taskId: updatedTask.id, status: updatedTask.status } : {}),
        ...(updatedDelegation ? { delegationId: updatedDelegation.id, delegationStatus: updatedDelegation.status } : {}),
      });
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
      const { state } = activeContext();
      const item = deps.store.listDelegations().find((row) => !isClearedDelegation(row, state) && row.commodoreId === input.commodoreId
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
      return okResult(listPage("routines", routines, offset, (item) => ({
        ...item, task: preview(item.task, 64),
      }), { timeZone }));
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
    tasks,
    manageTask,
    readCommodore,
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
