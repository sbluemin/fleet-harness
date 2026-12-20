import {
  ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION,
  ADMIRAL_TRACE_DELEGATION_DESCRIPTION,
  admiralSearchConversationInputSchema,
  admiralTraceDelegationInputSchema,
  isClearedDelegation,
  isClearedTask,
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
import type { AdmiralCommodorePort, AdmiralForwardImage, AdmiralObjectivesPort } from "./ports.js";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES, MAX_COMMODORE_MESSAGE_IMAGES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import type { AdmiralStore, ScopeExclusion } from "./store.js";
import {
  type AdmiralDelegationTaskInput,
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
    "{} lists Fleet MCP servers and skills. Read SKILL.md by skill index.",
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
const excludeFailedIds = z.array(idSchema).min(1).max(20).optional();
const taskTitleSchema = z.string().trim().min(1).max(MAX_ADMIRAL_TASK_TITLE);
const taskDescriptionSchema = z.string().trim().min(1).max(MAX_ADMIRAL_TASK_DESCRIPTION);
const taskEmojiSchema = z.string().trim().min(1).max(MAX_ADMIRAL_TASK_EMOJI);

const taskMetadataSchema = z.object({
  title: taskTitleSchema,
  description: taskDescriptionSchema,
  emoji: taskEmojiSchema,
}).strict();

// Keep the model schema flat. Scope changes can travel with a follow-up.
const taskInputSchema = taskMetadataSchema.partial().extend({ id: idSchema.optional() })
  .refine((value) => value.id || (value.title && value.description && value.emoji),
    { message: "New tasks require title, description and emoji. Extend with id." });

const offset = z.number().int().min(0).max(1_000_000).optional();

function delegationSummary(item: AdmiralDelegation) {
  const { id, taskId, status, targetKind, taskforceId, taskforceName, commodoreId, commodoreAlias, attentionReason, recoveredBy } = item;
  return {
    delegationId: id,
    taskId,
    status,
    ...(targetKind === "taskforce" && taskforceId
      ? { targetKind, taskforceId, taskforceName: taskforceName ?? commodoreAlias }
      : { commodoreId, commodoreAlias }),
    recoveredBy,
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
    ...(item.targetKind === "taskforce" && item.taskforceId
      ? { targetKind: "taskforce" as const, taskforceId: item.taskforceId, taskforceName: item.taskforceName ?? item.commodoreAlias }
      : { commodoreAlias: item.commodoreAlias }),
    status: item.status,
    ...(item.recoveredBy ? { recoveredBy: item.recoveredBy } : {}),
    ...(item.excludedAt !== undefined ? { excludedByMessageSeq: item.excludedByMessageSeq } : {}),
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

export function createAdmiralTools(deps: AdmiralToolDeps): readonly ConsoleMcpTool[] {
  const now = deps.now ?? Date.now;
  const refreshDelegationFromLive = deps.monitor.refresh;
  const activeContext = () => {
    const state = deps.store.readState();
    const allDelegations = deps.store.listDelegations();
    const delegationsById = new Map(allDelegations.map((item) => [item.id, item]));
    return { state, allDelegations, delegationsById };
  };

  const scopeChange = (taskId: string | undefined, ids: readonly string[] | undefined): ScopeExclusion | undefined => {
    if (!ids) return undefined;
    const messageSeq = deps.currentSourceMessageSeq();
    if (!taskId || !deps.inHumanTurn() || !messageSeq) throw new Error("invalid_scope_change");
    const state = deps.store.readState();
    for (const id of ids) {
      const row = deps.store.getDelegation(id);
      if (!row || row.taskId !== taskId || row.status !== "failed" || row.excludedAt !== undefined || row.recoveredBy
        || row.openAsks?.length || row.sourceMessageSeq === messageSeq || isClearedDelegation(row, state)) {
        throw new Error("invalid_scope_change");
      }
    }
    return { failedIds: ids, messageSeq };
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
    "{} lists Commodores and TaskForces. Keyword searches both. Details by commodoreId or taskforceId.",
    z.object({ query: keyword, commodoreId: idSchema.optional(), taskforceId: idSchema.optional(), offset }).strict(),
    ({ query, commodoreId, taskforceId, offset = 0 }) => {
      if (commodoreId && taskforceId) return errorResult("invalid_arguments");
      const needle = query?.toLowerCase();
      const role = (description?: string) => {
        const at = needle && description ? description.toLowerCase().indexOf(needle) : -1;
        if (at <= 0 || !description || !needle) return preview(description, 64);
        const chars = Array.from(description.slice(0, at));
        const prefix = chars.length > 32 ? "…" + chars.slice(-32).join("") : chars.join("");
        return prefix + preview(description.slice(at), needle.length + 48);
      };
      const allTaskforces = deps.commodores.listTaskforces?.() ?? [];
      const tfRows = allTaskforces.filter((row) => {
        if (taskforceId) return row.taskforceId === taskforceId;
        if (commodoreId) return false;
        return !needle || [row.name, row.topic, ...row.members.map((m) => m.label)]
          .some((value) => value.toLowerCase().includes(needle));
      });
      const tfDetail = (id: string) => {
        const live = deps.commodores.readTaskforce?.(id, { stateOnly: true });
        if (!live) return errorResult("unknown_taskforce");
        const { state } = activeContext();
        const delegations = deps.store.listDelegations().filter((d) => d.targetKind === "taskforce" && d.taskforceId === id && !isClearedDelegation(d, state));
        return okResult(detailPage({
          taskforceId: live.taskforceId,
          name: live.name,
          topic: live.topic,
          members: live.members.filter((m) => m.inRoom).map((m) => ({
            commodoreId: m.commodoreId,
            label: m.label,
            phase: m.phase,
            acceptsMessage: m.acceptsMessage,
          })),
          judging: live.judging,
          chain: live.chain,
          lastSeq: live.lastSeq,
          activeDelegations: delegations.filter((d) => d.status !== "completed" && d.status !== "cancelled" && !d.recoveredBy && d.excludedAt === undefined).map(delegationSummary),
          openAsks: delegations.flatMap((d) => (d.openAsks ?? []).map((ask) => ({ ...ask, delegationId: d.id }))),
        }, offset));
      };
      if (taskforceId) return tfDetail(taskforceId);

      const rows = deps.commodores.listCommodores().filter((row) => {
        if (commodoreId) return row.commodoreId === commodoreId;
        return !needle || [row.label, row.alias, row.description, ...row.theaters.map((t) => t.label)]
          .some((value) => value?.toLowerCase().includes(needle));
      });
      const match = rows[0];
      if (commodoreId && !match) return errorResult("unknown_commodore");
      if (!commodoreId && needle && rows.length === 0 && tfRows.length === 1) {
        return tfDetail(tfRows[0]!.taskforceId);
      }
      if (match && (commodoreId || (needle && rows.length === 1 && tfRows.length === 0))) {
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
          activeDelegations: delegations.filter((d) => d.status !== "completed" && d.status !== "cancelled" && !d.recoveredBy && d.excludedAt === undefined).map(delegationSummary),
          openAsks: delegations.flatMap((d) => (d.openAsks ?? []).map((ask) => ({ ...ask, delegationId: d.id }))),
          description,
        }, offset));
      }
      const taskforceSummaries = offset === 0 && tfRows.length > 0
        ? {
            taskforces: tfRows.slice(0, 20).map((tf) => ({
              taskforceId: tf.taskforceId,
              name: tf.name,
              topic: preview(tf.topic, 80),
              members: tf.members.map((m) => ({ commodoreId: m.commodoreId, label: m.label })),
              chainPaused: tf.chainPaused,
              judgingCount: tf.judging.length,
              lastSeq: tf.lastSeq,
            })),
          }
        : {};
      return okResult(listPage("commodores", rows, offset, (row) => ({
        commodoreId: row.commodoreId, label: row.label, phase: row.phase, acceptsMessage: row.acceptsMessage,
        role: role(row.description),
      }), taskforceSummaries));
    },
  );

  const delegationItemSchema = z.object({
    commodoreId: idSchema.optional(),
    taskforceId: idSchema.optional(),
    mentions: z.array(idSchema).max(32).optional(),
    retryOf: idSchema.optional(),
    request: z.string().trim().min(1).max(4000),
    theaterId: idSchema.optional(),
    objectiveIds: z.array(idSchema).max(20).optional(),
    attachmentIds: z.array(idSchema).max(MAX_COMMODORE_MESSAGE_IMAGES).optional(),
  }).strict();

  const delegate = makeTool(
    "admiral_delegate",
    "Batch one task to Commodores or TaskForces. New {title,description,emoji} or {id} with optional revisions. attachmentIds forwards the person's images; don't describe them instead.",
    z.object({
      task: taskInputSchema,
      excludeFailedIds,
      delegations: z.array(delegationItemSchema).min(1).max(20),
    }).strict(),
    (input) => {
      if (deps.stopping()) return errorResult("admiral_stopping");
      const { state, allDelegations, delegationsById } = activeContext();
      const retained = allDelegations.filter((item) =>
        (item.status !== "completed" && item.status !== "cancelled" && !item.recoveredBy && item.excludedAt === undefined) || deps.store.tracking(item.id).pending);
      if (retained.length + input.delegations.length > MAX_ADMIRAL_DELEGATIONS) return errorResult("delegation_limit");

      const taskInput: AdmiralDelegationTaskInput = input.task.id ? { ...input.task, id: input.task.id } : taskMetadataSchema.parse(input.task);
      const exclusion = scopeChange(input.task.id, input.excludeFailedIds);
      const taskCheck = deps.store.validateTaskInput(taskInput);
      if (!taskCheck.ok) return errorResult(taskCheck.error);
      let reopening = false;
      if ("id" in taskInput) {
        const existingTask = deps.store.getTask(taskInput.id);
        if (!existingTask || isClearedTask(existingTask, delegationsById, state)) return errorResult("unknown_task");
        reopening = !isTaskVisibleByDefault(existingTask, now());
      }

      const commodores = deps.commodores.listCommodores();
      const taskforces = deps.commodores.listTaskforces?.() ?? [];
      const seenRetries = new Set<string>();
      // 사람이 이 기록에 직접 보낸 이미지만 싣는다 — 사람 턴에서만, 모두 확인한 뒤에야 첫 dispatch를 한다.
      const imageCache = new Map<string, AdmiralForwardImage>();
      const forwardImages = (index: number, ids: readonly string[] = []):
        { readonly images: readonly AdmiralForwardImage[] } | { readonly error: ReturnType<typeof errorResult> } => {
        if (!ids.length) return { images: [] };
        if (!deps.inHumanTurn()) return { error: errorResult("attachment_requires_person_turn", { index }) };
        if (new Set(ids).size !== ids.length) return { error: errorResult("duplicate_attachment", { index }) };
        const images: AdmiralForwardImage[] = [];
        for (const id of ids) {
          const image = imageCache.get(id) ?? deps.store.personImages([id])?.[0];
          if (!image) return { error: errorResult("attachment_not_available", { index, attachmentId: id }) };
          imageCache.set(id, image);
          images.push(image);
        }
        if (images.reduce((sum, image) => sum + image.bytes.byteLength, 0) > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) {
          return { error: errorResult("attachment_budget_exceeded", { index }) };
        }
        return { images };
      };
      type PreparedItem =
        | {
            readonly kind: "commodore";
            readonly commodoreId: string;
            readonly retryOf?: string;
            readonly request: string;
            readonly images: readonly AdmiralForwardImage[];
            readonly theater: (typeof commodores)[number]["theaters"][number] | undefined;
            readonly objectives: ReturnType<typeof selectedObjectives>;
            readonly objective: ReturnType<typeof selectedObjectives>[number] | undefined;
          }
        | {
            readonly kind: "taskforce";
            readonly taskforceId: string;
            readonly mentions: readonly string[];
            readonly retryOf?: string;
            readonly request: string;
            readonly images: readonly AdmiralForwardImage[];
            readonly objectives: ReturnType<typeof selectedObjectives>;
            readonly objective: ReturnType<typeof selectedObjectives>[number] | undefined;
          };
      const prepared: PreparedItem[] = [];

      for (let index = 0; index < input.delegations.length; index++) {
        const item = input.delegations[index]!;
        if (Boolean(item.commodoreId) === Boolean(item.taskforceId)) {
          return errorResult("invalid_arguments", { index });
        }
        if (item.taskforceId) {
          if (item.theaterId) return errorResult("invalid_arguments", { index, taskforceId: item.taskforceId });
          const targetTf = taskforces.find((row) => row.taskforceId === item.taskforceId);
          if (!targetTf) return errorResult("unknown_taskforce", { index, taskforceId: item.taskforceId });
          if (!targetTf.members.length) return errorResult("taskforce_empty", { index, taskforceId: item.taskforceId });
          const mentions = [...new Set(item.mentions ?? [])];
          if (mentions.some((id) => !targetTf.members.some((m) => m.commodoreId === id))) {
            return errorResult("invalid_arguments", { index, taskforceId: item.taskforceId });
          }
          const memberIds = new Set(targetTf.members.map((m) => m.commodoreId));
          const allObjectives = deps.objectives.listObjectives();
          const objectives = [...new Set(item.objectiveIds ?? [])].map((id) => {
            const row = allObjectives.find((candidate) => candidate.objectiveId === id && memberIds.has(candidate.commodoreId));
            if (!row) throw new Error("unknown_objective");
            return objectiveSummary(row);
          });
          if (item.retryOf) {
            if (seenRetries.has(item.retryOf)) return errorResult("invalid_retry", { index, taskforceId: item.taskforceId });
            seenRetries.add(item.retryOf);
            const previous = deps.store.getDelegation(item.retryOf);
            const sameTask = "id" in taskInput && previous !== null && taskInput.id === previous.taskId;
            if (!deps.inHumanTurn() || !previous || isClearedDelegation(previous, state) || !sameTask
              || previous.targetKind !== "taskforce" || previous.taskforceId !== item.taskforceId || previous.status !== "failed"
              || previous.recoveredBy || previous.excludedAt !== undefined || input.excludeFailedIds?.includes(previous.id)
              || linkedIds(previous).some((id) => !objectives.some((row) => row.objectiveId === id))) {
              return errorResult("invalid_retry", { index, taskforceId: item.taskforceId });
            }
          }
          const tfImages = forwardImages(index, item.attachmentIds);
          if ("error" in tfImages) return tfImages.error;
          prepared.push({
            kind: "taskforce",
            taskforceId: item.taskforceId,
            mentions,
            ...(item.retryOf ? { retryOf: item.retryOf } : {}),
            request: item.request,
            images: tfImages.images,
            objectives,
            objective: objectives[0],
          });
          continue;
        }
        const commodoreId = item.commodoreId!;
        if (item.mentions?.length) return errorResult("invalid_arguments", { index, commodoreId });
        const target = commodores.find((row) => row.commodoreId === commodoreId);
        if (!target) return errorResult("unknown_commodore", { index, commodoreId });
        const theater = item.theaterId
          ? target.theaters.find((row) => row.theaterId === item.theaterId)
          : target.theaters[0];
        if (item.theaterId && !theater) return errorResult("unknown_theater", { index, commodoreId });
        const objectives = selectedObjectives(commodoreId, item.objectiveIds ?? []);
        if (item.retryOf) {
          if (seenRetries.has(item.retryOf)) return errorResult("invalid_retry", { index, commodoreId });
          seenRetries.add(item.retryOf);
          const previous = deps.store.getDelegation(item.retryOf);
          const sameTask = "id" in taskInput && previous !== null && taskInput.id === previous.taskId;
          if (!deps.inHumanTurn() || !previous || isClearedDelegation(previous, state) || !sameTask || previous.commodoreId !== commodoreId || previous.status !== "failed"
            || previous.recoveredBy || previous.excludedAt !== undefined || input.excludeFailedIds?.includes(previous.id) || linkedIds(previous).some((id) => !objectives.some((row) => row.objectiveId === id))) {
            return errorResult("invalid_retry", { index, commodoreId });
          }
        }
        const images = forwardImages(index, item.attachmentIds);
        if ("error" in images) return images.error;
        prepared.push({ kind: "commodore", commodoreId, ...(item.retryOf ? { retryOf: item.retryOf } : {}), request: item.request, images: images.images, theater, objectives, objective: objectives[0] });
      }

      let resolvedTask: AdmiralDelegationTaskInput = taskInput;
      let resolvedTaskId: string | undefined = "id" in taskInput ? taskInput.id : undefined;
      const delegated: {
        readonly index: number;
        readonly delegationId: string;
        readonly commodoreId?: string;
        readonly taskforceId?: string;
        readonly status: AdmiralDelegation["status"];
        readonly postDispatchError?: string;
      }[] = [];

      for (let index = 0; index < prepared.length; index++) {
        const item = prepared[index]!;
        let dispatchedSeq: number | undefined;
        try {
          const id = randomUUID();
          const request = item.objectives.length
            ? item.request + "\nLinked Objectives: " + item.objectives.map((row) => row.objectiveId).join(", ")
            : item.request;
          let delegation: AdmiralDelegation;
          if (item.kind === "taskforce") {
            if (!deps.commodores.dispatchToTaskforce) throw new Error("taskforce_unavailable");
            const dispatched = deps.commodores.dispatchToTaskforce(item.taskforceId, request, id, item.mentions, item.images);
            dispatchedSeq = dispatched.seq;
            delegation = deps.store.createDelegation({
              task: resolvedTask,
              ...(index === 0 && exclusion ? { exclusion } : {}),
              sourceMessageSeq: deps.currentSourceMessageSeq(),
              sourceTurnId: deps.currentTurnId(),
              id,
              targetKind: "taskforce",
              taskforceId: dispatched.taskforceId,
              taskforceName: dispatched.taskforceName,
              taskforceMessageSeq: dispatched.seq,
              ...(item.mentions.length ? { taskforceMentions: item.mentions } : {}),
              taskforceMemberIds: dispatched.memberIds,
              objectives: item.objectives,
              ...(item.retryOf ? { retryOf: item.retryOf } : {}),
              commodoreId: `taskforce:${dispatched.taskforceId}`,
              commodoreAlias: dispatched.taskforceName,
              ...(item.objective ? { objectiveId: item.objective.objectiveId, objectiveTitle: item.objective.title } : {}),
              request: item.request,
              status: "queued",
            });
          } else {
            const dispatched = deps.commodores.dispatchToCommodore(item.commodoreId, request, id, item.images);
            dispatchedSeq = dispatched.seq;
            delegation = deps.store.createDelegation({
              task: resolvedTask,
              ...(index === 0 && exclusion ? { exclusion } : {}),
              sourceMessageSeq: deps.currentSourceMessageSeq(),
              sourceTurnId: deps.currentTurnId(),
              id,
              objectives: item.objectives,
              ...(item.retryOf ? { retryOf: item.retryOf } : {}),
              commodoreId: dispatched.commodoreId,
              commodoreAlias: dispatched.commodoreAlias,
              ...(item.theater ? { theaterId: item.theater.theaterId, theaterLabel: item.theater.label } : {}),
              ...(item.objective ? { objectiveId: item.objective.objectiveId, objectiveTitle: item.objective.title } : {}),
              request: item.request,
              status: "queued",
              commodoreMessageSeq: dispatched.seq,
            });
          }
          resolvedTaskId = delegation.taskId;
          resolvedTask = { id: delegation.taskId };

          let postDispatchError: string | undefined;
          try {
            const transcriptSeq = deps.onTranscriptDelegation(delegation, item.request.slice(0, 200));
            deps.store.updateDelegation(delegation.id, { transcriptSeq });
            deps.onDelegationChanged(delegation, {
              kind: "delegation_created",
              title: `Delegated to ${delegation.commodoreAlias}`,
              detail: item.request.slice(0, 200),
            });
            if (index === 0 && (reopening || exclusion)) deps.onTasksChanged();
            deps.monitor.refresh(deps.store.getDelegation(delegation.id)!, true);
          } catch (sideEffectError) {
            postDispatchError = safeErrorCode(sideEffectError, "post_dispatch_failed");
          }

          delegated.push({
            index,
            delegationId: delegation.id,
            ...(item.kind === "taskforce" ? { taskforceId: item.taskforceId } : { commodoreId: delegation.commodoreId }),
            status: delegation.status,
            ...(postDispatchError ? { postDispatchError } : {}),
          });
        } catch (error) {
          const code = safeErrorCode(error, dispatchedSeq !== undefined ? "post_dispatch_failed" : "dispatch_failed");
          const notDispatched = prepared.slice(index + 1).map((rest, restIdx) => ({
            index: index + 1 + restIdx,
            ...(rest.kind === "taskforce" ? { taskforceId: rest.taskforceId } : { commodoreId: rest.commodoreId }),
          }));
          const failed = {
            index,
            ...(item.kind === "taskforce" ? { taskforceId: item.taskforceId } : { commodoreId: item.commodoreId }),
            error: code,
            ...(dispatchedSeq !== undefined ? { dispatched: true as const, ...(item.kind === "taskforce" ? { taskforceMessageSeq: dispatchedSeq } : { commodoreMessageSeq: dispatchedSeq }) } : {}),
          };
          if (delegated.length > 0 || dispatchedSeq !== undefined) {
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
    "{} active and recent (24h). query or includeArchived covers history. ID for details and asks.",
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
    "Merge into taskId. Split delegationIds with title, description and emoji. Archive settled only.",
    z.object({
      action: z.enum(["update", "merge", "split", "archive", "restore"]),
      taskId: idSchema.optional(),
      title: taskTitleSchema.optional(),
      description: taskDescriptionSchema.optional(),
      emoji: taskEmojiSchema.optional(),
      excludeFailedIds,
      sourceTaskIds: z.array(idSchema).min(1).max(20).optional(),
      delegationIds: z.array(idSchema).min(1).max(50).optional(),
      delegationId: idSchema.optional(),
      summary: z.string().max(1000).optional(),
      objectiveIds: z.array(idSchema).max(20).optional(),
      note: z.string().trim().min(1).max(400).optional(),
    }).strict(),
    (input) => {
      const { state, delegationsById } = activeContext();
      if (input.excludeFailedIds && (input.action !== "update" || input.delegationId)) return errorResult("invalid_scope_change");
      const exclusion = scopeChange(input.taskId, input.excludeFailedIds);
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
        const nextTask = taskMetadataSchema.safeParse(metadataPatch);
        if (!input.taskId || !input.delegationIds?.length || !nextTask.success) return errorResult("invalid_arguments");
        if (!visibleTask(input.taskId)) return errorResult("unknown_task");
        if (input.delegationIds.some((id) => {
          const item = deps.store.getDelegation(id);
          return !item || isClearedDelegation(item, state);
        })) return errorResult("unknown_delegation");
        const { source, created } = deps.store.splitTask(input.taskId, input.delegationIds, nextTask.data);
        deps.onTasksChanged();
        return okResult({
          sourceTaskId: source.id,
          sourceCount: source.delegationIds.length,
          createdTaskId: created.id,
          createdCount: created.delegationIds.length,
        });
      }

      // action === "update"
      const hasTaskUpdate = Boolean(input.taskId && (hasMetadataPatch || exclusion));
      const hasDelegationUpdate = Boolean(
        input.delegationId && (input.summary !== undefined || input.objectiveIds?.length || input.note),
      );
      if (!hasTaskUpdate && !hasDelegationUpdate) return errorResult("invalid_arguments");

      if (hasTaskUpdate && !visibleTask(input.taskId!)) return errorResult("unknown_task");

      let preparedDelegation: {
        readonly current: AdmiralDelegation;
        readonly objectives: ReturnType<typeof selectedObjectives>;
      } | null = null;
      if (hasDelegationUpdate) {
        const current = deps.store.getDelegation(input.delegationId!);
        if (!current || isClearedDelegation(current, state)) return errorResult("unknown_delegation");
        if (input.taskId && current.taskId !== input.taskId) return errorResult("task_mismatch");
        if (current.recoveredBy || current.excludedAt !== undefined) return errorResult("delegation_closed");
        if ((current.status === "completed" || current.status === "cancelled") && input.objectiveIds?.length) {
          return errorResult("delegation_closed");
        }
        const objectives = current.targetKind === "taskforce"
          ? [...new Set([...linkedIds(current), ...(input.objectiveIds ?? [])])].map((id) => {
              const row = deps.objectives.listObjectives().find((candidate) => candidate.objectiveId === id);
              if (!row) throw new Error("unknown_objective");
              return objectiveSummary(row);
            })
          : selectedObjectives(current.commodoreId, [...linkedIds(current), ...(input.objectiveIds ?? [])]);
        preparedDelegation = { current, objectives };
      }

      let updatedTask: AdmiralTask | undefined;
      if (hasTaskUpdate) {
        updatedTask = deps.store.updateTask(input.taskId!, metadataPatch, exclusion);
      }

      let updatedDelegation: AdmiralDelegation | undefined;
      if (preparedDelegation) {
        const { current, objectives } = preparedDelegation;
        if (objectives.length !== linkedIds(current).length) {
          deps.store.updateDelegation(current.id, {
            objectives,
            objectiveId: objectives[0]?.objectiveId,
            objectiveTitle: objectives[0]?.title,
          });
        }
        const live = deps.monitor.refresh(deps.store.getDelegation(current.id)!).delegation;
        const updated = deps.store.updateDelegation(current.id, {
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.note ? { evidence: [
            ...(live.evidence ?? []).filter((entry) => entry.kind !== "note"),
            { kind: "note", label: input.note },
          ] } : {}),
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

  const taskforceTool = makeTool(
    "admiral_taskforce",
    "Read (omit taskforceId to list) or post in a TaskForce room.",
    z.object({
      action: z.enum(["read", "post"]),
      taskforceId: idSchema.optional(),
      text: z.string().trim().min(1).max(4000).optional(),
      mentions: z.array(idSchema).max(32).optional(),
      replyTo: z.number().int().positive().optional(),
      delegationId: idSchema.optional(),
      afterSeq: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset,
    }).strict(),
    (input) => {
      if (input.action === "read") {
        if (!input.taskforceId) {
          const rooms = deps.commodores.listTaskforces?.() ?? [];
          return okResult(listPage("taskforces", rooms, input.offset ?? 0, (tf) => ({
            taskforceId: tf.taskforceId,
            name: tf.name,
            topic: preview(tf.topic, 80),
            members: tf.members.map((m) => ({ commodoreId: m.commodoreId, label: m.label })),
            chainPaused: tf.chainPaused,
            judgingCount: tf.judging.length,
            lastSeq: tf.lastSeq,
          })));
        }
        const key = JSON.stringify(["tf", input.taskforceId, input.afterSeq, input.limit]);
        const page = deps.pages.conversations.get(key);
        const off = input.offset ?? 0;
        if (off && page?.next !== off) return errorResult("restart_from_first_page");
        const read = deps.commodores.readTaskforce?.(input.taskforceId, off ? { stateOnly: true } : {
          ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        });
        if (!read) return errorResult("unknown_taskforce");
        const detail = off && page ? page.detail : {
          taskforceId: read.taskforceId,
          name: read.name,
          topic: read.topic,
          members: read.members.filter((m) => m.inRoom).map((m) => ({
            commodoreId: m.commodoreId,
            label: m.label,
            phase: m.phase,
          })),
          judging: read.judging,
          chain: read.chain,
          lastSeq: read.lastSeq,
          openAsks: read.members.flatMap((m) => m.openAsks.filter((ask) => ask.taskforceId === read.taskforceId)),
          entries: [...read.entries].sort((a, b) => b.seq - a.seq).map((entry) => ({
            seq: entry.seq,
            at: entry.at,
            speaker: entry.speaker.kind === "commodore"
              ? `${entry.speaker.alias} (${entry.speaker.commodoreId})`
              : entry.speaker.kind === "system"
                ? `system:${entry.speaker.code}`
                : entry.speaker.kind,
            text: entry.text,
            ...(entry.mentions.length ? { mentions: entry.mentions } : {}),
            ...(entry.replyTo !== undefined ? { replyTo: entry.replyTo } : {}),
            ...(entry.actions?.length ? { actions: entry.actions } : {}),
          })),
        };
        const result = detailPage(detail, off);
        if ("nextOffset" in result && typeof result.nextOffset === "number") {
          deps.pages.conversations.set(key, { detail, next: result.nextOffset });
        } else {
          deps.pages.conversations.delete(key);
        }
        return okResult(result);
      }

      // action === "post"
      if (deps.stopping()) return errorResult("admiral_stopping");
      if (!input.taskforceId || !input.text) return errorResult("invalid_arguments");
      if (!deps.commodores.postToTaskforce) return errorResult("taskforce_unavailable");
      const { state } = activeContext();
      if (input.delegationId) {
        const linked = deps.store.getDelegation(input.delegationId);
        if (!linked || isClearedDelegation(linked, state) || linked.targetKind !== "taskforce" || linked.taskforceId !== input.taskforceId) {
          return errorResult("unknown_delegation");
        }
      }
      const posted = deps.commodores.postToTaskforce(input.taskforceId, input.text, {
        ...(input.mentions?.length ? { mentions: input.mentions } : {}),
        ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
        ...(input.delegationId ? { delegationId: input.delegationId } : {}),
      });
      for (const item of deps.store.listDelegations()) {
        if (item.targetKind === "taskforce" && item.taskforceId === input.taskforceId
          && item.status !== "completed" && item.status !== "cancelled" && !item.recoveredBy && item.excludedAt === undefined) {
          deps.monitor.refresh(item, true);
        }
      }
      return okResult(posted);
    },
  );

  const answerCommodoreAsk = makeTool(
    "admiral_answer_commodore_ask",
    "Forward the person's explicit answer to an open ask.",
    z.object({
      commodoreId: idSchema.optional(),
      askId: idSchema,
      delegationId: idSchema.optional(),
      answers: decisionAnswersSchema.shape.answers,
    }).strict(),
    (input) => {
      if (deps.stopping() || !deps.inHumanTurn()) return errorResult("human_answer_required");
      const { state } = activeContext();
      const item = deps.store.listDelegations().find((row) => !isClearedDelegation(row, state)
        && (!input.delegationId || row.id === input.delegationId)
        && row.openAsks?.some((ask) => ask.id === input.askId && (
          !input.commodoreId
          || row.commodoreId === input.commodoreId
          || ask.commodoreId === input.commodoreId
          || row.taskforceId === input.commodoreId
        )));
      if (item) {
        return okResult(deps.monitor.answer({ delegationId: item.id, askId: input.askId, answers: input.answers }));
      }
      // 위임 없이 제독이 참여한 태스크포스 방에서 발생한 질문도 명시적 답변이면 전달한다.
      const roomMatch = deps.commodores.listCommodores().find((c) =>
        (!input.commodoreId || c.commodoreId === input.commodoreId)
        && c.openAsks.some((ask) => ask.id === input.askId && Boolean(ask.taskforceId)),
      );
      if (roomMatch) {
        const ask = roomMatch.openAsks.find((a) => a.id === input.askId && Boolean(a.taskforceId))!;
        const tf = ask.taskforceId ? deps.commodores.readTaskforce?.(ask.taskforceId, { limit: 100 }) : null;
        if (tf?.entries.some((entry) => entry.speaker.kind === "admiral")) {
          return okResult(deps.commodores.answerCommodoreAsk(roomMatch.commodoreId, ask.id, input.answers));
        }
      }
      return errorResult("unknown_ask");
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
    taskforceTool,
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
