import {
  ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION,
  ADMIRAL_TRACE_DELEGATION_DESCRIPTION,
  admiralSearchConversationInputSchema,
  admiralTraceDelegationInputSchema,
  isClearedDelegation,
  isClearedTask,
  delegationWindow,
  searchAdmiralConversation,
  traceAdmiralDelegation,
  tracedDelegations,
} from "./memory-search.js";
import {
  compareTasksNewestFirst,
  DELEGATION_FIELD_LIMITS,
  delegationHeadline,
  isTaskVisibleByDefault,
  type AdmiralDelegation,
  type AdmiralMachineRef,
  type AdmiralPlan,
  type AdmiralTask,
  type AdmiralTaskMetadata,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { z } from "zod";
import { decisionAnswersSchema } from "../../commodore/host/schemas/questions.js";
import { createCrew } from "./crew.js";
import { machineMark } from "./fleet/mark.js";
import { linkedIds, objectiveSummary, type DelegationMonitor } from "./delegations.js";
import type { AgentWorkspace } from "../../execution/host/agent/console-resident.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { routineScheduleSchema } from "../../commodore/host/schemas/types.js";
import { nextRoutineAt } from "../../execution/host/agent/resident-routines.js";
import type { AdmiralCommodorePort, AdmiralFleetPort, AdmiralObjectivesPort } from "./ports.js";
import { MAX_COMMODORE_MESSAGE_IMAGES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import { safeErrorCode, waitingShip, type DelegateResult, type Operations } from "./operations.js";
import { PLAN_LIMITS, type AdmiralPlanChange, type AdmiralPlanRevision } from "./plan.js";
import { AdmiralRefusal } from "./refusal.js";
import type { AdmiralStore } from "./store.js";
import {
  delegationNeedsAttention,
  isDelegationActive,
  isDelegationHistory,
  isTaskUnresolved,
  MAX_ADMIRAL_TASK_DESCRIPTION,
  MAX_ADMIRAL_TASK_EMOJI,
  MAX_ADMIRAL_TASK_TITLE,
  searchAdmiralTasks,
} from "./tasks.js";
import { planRoster, planView } from "./turn-notes.js";
import { detailPage, listPage, preview, type AdmiralPages } from "./tool-pages.js";

export function okResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: (value && typeof value === "object" && !Array.isArray(value) ? value : { value }) as Record<string, unknown>,
    isError: false,
  };
}

export function errorResult(error: string, extra: Record<string, unknown> = {}) {
  return {
    ...okResult({ error, ...extra }),
    isError: true,
  };
}

const ID_LENGTH = 128;
const MAX_OFFSET = 1_000_000;

/**
 * 모델에게 보일 입력 모양. 검사는 서버의 원래 스키마가 하므로, 고르는 데 쓰지 않는 한도는 싣지 않는다.
 * 모르는 이름도 막지 않는다. 앞단의 MCP 관문이 먼저 돌려보내면 맞는 이름을 알려 줄 자리가 없다.
 */
function modelSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(modelSchema);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, limit]) => !(key === "minLength" || (key === "additionalProperties" && limit === false) || (key === "maxLength" && limit === ID_LENGTH)
      || (key === "maximum" && (limit === Number.MAX_SAFE_INTEGER || limit === MAX_OFFSET))))
    .map(([key, child]) => [key, modelSchema(child)]));
}

/** 틀린 인자에 한 번에 돌려주는 모양. 스키마를 읽지 않고 부르는 모델도 다음 호출에서 맞힌다. */
function shapeOf(schema: unknown): string {
  const { properties, items, enum: values } = (schema ?? {}) as { properties?: Record<string, unknown>; items?: unknown; enum?: readonly string[] };
  if (items) return `[${shapeOf(items)}]`;
  if (properties) return `{${Object.entries(properties).map(([key, child]) => { const inner = shapeOf(child); return inner ? `${key}:${inner}` : key; }).join(", ")}}`;
  return values ? values.join("|") : "";
}

const SHAPE_ERRORS = new Set(["invalid_arguments", "missing_operation_id", "invalid_scope_change"]);

/** 저장과 API는 `taskId`를 그대로 쓴다. 모델이 읽고 쓰는 자리에서만 작전이라 부른다. */
const operationCode = (code: string) => code.replace(/(^|_)task(?=_|$)/g, "$1operation");
const operationKeys = ({ taskId, ...rest }: Readonly<Record<string, unknown>>) => ({ ...(taskId !== undefined ? { operationId: taskId } : {}), ...rest });

/** 인자에서 점 경로의 문자열 길이를 읽는다. 초과 칸을 현재 길이·상한과 함께 돌려준다. */
function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let current = root;
  for (const key of path) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

function formatIssue(args: unknown, issue: z.core.$ZodIssue): Record<string, unknown> {
  const path = issue.path.join(".");
  if (issue.code === "too_big" && issue.origin === "string") {
    const raw = valueAt(args, issue.path);
    const length = typeof raw === "string" ? raw.trim().length : undefined;
    return { path, ...(length !== undefined ? { length } : {}), limit: issue.maximum };
  }
  return { path, message: issue.message };
}

export function makeTool<S extends z.ZodTypeAny>(
  name: string,
  description: string,
  schema: S,
  run: (input: z.output<S>) => Promise<ReturnType<typeof okResult>> | ReturnType<typeof okResult>,
  /** 행동마다 필요한 인자가 다른 도구가 스키마 모양 대신 돌려줄 쓰임. */
  usage?: string,
): ConsoleMcpTool {
  const rawSchema = modelSchema(z.toJSONSchema(schema, { target: "draft-7" })) as Record<string, unknown>;
  const { $schema: _drop, ...inputSchema } = rawSchema;
  const expected = usage ?? shapeOf(inputSchema);
  return {
    name,
    description,
    inputSchema,
    async execute(args: unknown) {
      const parsed = schema.safeParse(args ?? {});
      if (!parsed.success) {
        return errorResult("invalid_arguments", {
          issues: parsed.error.issues.map((issue) => formatIssue(args, issue)), expected,
        });
      }
      try {
        const result = await run(parsed.data);
        const { error, ...rest } = result.structuredContent;
        return result.isError && typeof error === "string" && SHAPE_ERRORS.has(error) ? errorResult(error, { ...rest, expected }) : result;
      } catch (error) {
        const code = operationCode(safeErrorCode(error, "admiral_tool_failed"));
        const details = error instanceof AdmiralRefusal ? operationKeys(error.details) : {};
        return errorResult(code, SHAPE_ERRORS.has(code) ? { ...details, expected } : details);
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

/** 입안 도구가 부르는 자리. 갑판의 턴이 아니면 `revise`는 `plan_read_only`로 거절한다. */
export interface AdmiralPlanAccess {
  readonly read: () => AdmiralPlan | null;
  /** 한 번의 호출은 전부 되거나 전부 안 된다. 바뀐 입안 전체를 돌려준다. */
  readonly revise: (input: AdmiralPlanRevision) => AdmiralPlan;
  /** 입안 자체를 없앤다. 사람의 말에 답하는 턴이면 무대 밖에서도 된다. */
  readonly cancel: () => void;
  /** 지금 도는 턴이 갑판의 턴인가. */
  readonly staged: () => boolean;
}

export interface AdmiralToolDeps {
  readonly store: AdmiralStore;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly stopping: () => boolean;
  readonly currentSourceMessageSeq: () => number | undefined;
  readonly monitor: DelegationMonitor;
  readonly operations: Pick<Operations, "arrived" | "delegate" | "scopeChange" | "sendNextWave" | "recall">;
  readonly plan: AdmiralPlanAccess;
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
  readonly onRoutinesChanged?: () => void;
  readonly now?: () => number;
}

const keyword = z.string().trim().min(1).max(200).optional();
const idSchema = z.string().min(1).max(ID_LENGTH);
const excludeIds = z.array(idSchema).min(1).max(20).optional();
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
    { message: "New operations require title, description and emoji. Extend with id." });

const MAX_PLAN_EDITS = 40;
const singleLine = (value: string) => !/[\r\n]/u.test(value);
const goalHeadlineOk = (value: string) =>
  (value.trim().split(/\r?\n/u, 1)[0]?.trim().length ?? 0) <= DELEGATION_FIELD_LIMITS.goalHeadline;
const planEditSchema = z.object({
  op: z.enum(["add", "set", "drop", "hold", "recall", "undo"]),
  shipId: idSchema.optional(),
  commodoreId: idSchema.optional(),
  taskforceId: idSchema.optional(),
  theaterId: idSchema.optional(),
  goal: z.string().trim().max(DELEGATION_FIELD_LIMITS.goalHeadline).refine(singleLine, { message: "must be a single line" }).optional(),
  why: z.string().trim().max(240).optional(),
  items: z.array(z.string()).optional(),
  personWords: z.string().trim().max(DELEGATION_FIELD_LIMITS.personWords).optional(),
  constraints: z.string().trim().max(DELEGATION_FIELD_LIMITS.constraints).optional(),
  wave: z.number().int().min(1).optional(),
  fallback: z.string().trim().max(DELEGATION_FIELD_LIMITS.constraints).optional(),
}).strict();

/** 승인을 기다릴 때만 싣는다. 카드가 없는 화면에서는 제독의 글이 전부다. */
const APPROVAL_NEXT = "Not sent. Say in text who gets what, then ask the person to approve.";
const SHIP_REPLACED = " Once approved it sails in place of the waiting ships listed; they will not sail again.";

const MANAGE_ACTIONS = ["recall", "advance", "update", "merge", "split", "archive", "restore"] as const;
/** 거둬들이라는 말을 모델이 옮겨 적은 다른 이름. */
const RECALL_WORDS = new Set(["cancel", "stop"]);
const MANAGE_USAGE = [
  '{action:"recall", operationId} stops all its work and later waves',
  '{action:"advance", operationId} sends its next wave now',
  '{action:"update", operationId, title, description, emoji, excludeIds:[]}',
  '{action:"update", delegationId, summary, objectiveIds:[], note}',
  '{action:"merge", operationId, sourceOperationIds:[]}',
  '{action:"split", operationId, delegationIds:[], title, description, emoji}',
  '{action:"archive"|"restore", operationId} hides or shows it; work keeps running',
].join("; ");
/** 거둔 결과를 읽는 법. 있는 것만 싣는다. 0이나 빈 목록을 보여 주면 모델이 그것까지 읊는다. */
const RECALL_MEANING = {
  posted: "TaskForce rooms where the message stays", objectives: "still open on their own boards",
  disconnected: "machines where the recall is retried on reconnect",
} as const;

const offset = z.number().int().min(0).max(MAX_OFFSET).optional();

function delegationSummary(item: AdmiralDelegation, fleet: AdmiralFleetPort | undefined) {
  const { id, taskId, status, targetKind, taskforceId, taskforceName, commodoreId, commodoreAlias, attentionReason, recoveredBy } = item;
  return {
    delegationId: id,
    operationId: taskId,
    status,
    ...(targetKind === "taskforce" && taskforceId
      ? { targetKind, taskforceId, taskforceName: taskforceName ?? commodoreAlias }
      : { commodoreId, commodoreAlias }),
    ...(item.machine ? machineMark(fleet, item.machine) : {}),
    recoveredBy,
    request: preview(delegationHeadline(item.request, item.fields), 100),
    summary: item.summary !== item.latestReply ? preview(item.summary, 220) : undefined,
    latestReply: preview(item.latestReply, 220),
    updatedAt: item.updatedAt,
    attentionReason,
    ...(item.openAsks?.length ? { askCount: item.openAsks.length } : {}),
    ...(item.objectives?.length ? { objectiveCount: item.objectives.length, objective: item.objectives[0] } : {}),
  };
}

function taskDelegationPreview(item: AdmiralDelegation, fleet: AdmiralFleetPort | undefined) {
  return {
    delegationId: item.id,
    ...(item.targetKind === "taskforce" && item.taskforceId
      ? { targetKind: "taskforce" as const, taskforceId: item.taskforceId, taskforceName: item.taskforceName ?? item.commodoreAlias }
      : { commodoreAlias: item.commodoreAlias }),
    ...(item.machine ? machineMark(fleet, item.machine) : {}),
    status: item.status,
    ...(item.recoveredBy ? { recoveredBy: item.recoveredBy } : {}),
    ...(item.excludedAt !== undefined ? { excludedByMessageSeq: item.excludedByMessageSeq } : {}),
    ...(item.attentionReason ? { attentionReason: preview(item.attentionReason, 80) } : {}),
    ...(item.openAsks?.length ? { askCount: item.openAsks.length } : {}),
    ...(item.objectives?.length ? { objectiveCount: item.objectives.length } : {}),
    ...(item.latestReply ? { latestReply: preview(item.latestReply, 100) } : {}),
  };
}

function taskListRow(task: AdmiralTask, delegationsById: ReadonlyMap<string, AdmiralDelegation>, fleet: AdmiralFleetPort | undefined) {
  const members = task.delegationIds.flatMap((id) => {
    const item = delegationsById.get(id);
    return item ? [item] : [];
  });
  // Cap per-task delegation previews so a large task never overflows listPage's 8KB budget.
  const prioritized = [...members].sort((a, b) =>
    Number(b.needsAttention) - Number(a.needsAttention) || b.updatedAt - a.updatedAt,
  );
  return {
    operationId: task.id,
    emoji: task.emoji,
    title: task.title,
    description: preview(task.description, 100),
    status: task.status,
    ...(task.archivedAt !== undefined ? { archivedAt: task.archivedAt } : {}),
    delegationCount: task.delegationIds.length,
    updatedAt: task.updatedAt,
    ...(task.completedAt !== undefined ? { completedAt: task.completedAt } : {}),
    ...(task.hold ? { hold: task.hold.reason } : {}),
    ...(task.upcoming ? { upcoming: task.upcoming.map(waitingShip) } : {}),
    delegations: prioritized.slice(0, 5).map((item) => taskDelegationPreview(item, fleet)),
  };
}

function delegationDetail(
  snapshot: ReturnType<DelegationMonitor["refresh"]>,
  cachedReplies: ReturnType<DelegationMonitor["refresh"]>["replies"] | undefined,
  fleet: AdmiralFleetPort | undefined,
  omitTaskId = false,
) {
  const { objectives, openAsks: _asks, taskId, machine, ...own } = snapshot.delegation;
  const rest = machine ? { ...own, ...machineMark(fleet, machine) } : own;
  const base = omitTaskId ? rest : { operationId: taskId, ...rest };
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
  const crew = createCrew(deps.commodores);
  const markOf = (row: { readonly machine?: AdmiralMachineRef }) => machineMark(deps.commodores.fleet, row.machine);
  /** 이 콘솔에 없는 기록이면 받아 온 뒤 읽는다. 이 콘솔의 것이면 기다리지 않는다. */
  const load = async (method: "readCommodore" | "readTaskforce", id: string, options?: object) => { await deps.commodores.fleet?.load(method, id, options); };
  const farRoom = (id: string) => (deps.commodores.listTaskforces?.() ?? []).some((row) => row.taskforceId === id && row.machine);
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
    "{} lists Commodores and TaskForces. Keyword searches both. Details by commodoreId or taskforceId.",
    z.object({ query: keyword, commodoreId: idSchema.optional(), taskforceId: idSchema.optional(), offset }).strict(),
    async ({ query, offset = 0, ...given }) => {
      if (given.commodoreId && given.taskforceId) return errorResult("invalid_arguments");
      const { commodoreId, taskforceId } = crew.target(given);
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
        return !needle || [row.name, row.topic, markOf(row).machine ?? "", ...row.members.map((m) => m.label)]
          .some((value) => value.toLowerCase().includes(needle));
      });
      const tfDetail = async (id: string) => {
        if (farRoom(id)) await load("readTaskforce", id);
        const live = deps.commodores.readTaskforce?.(id, { stateOnly: true });
        if (!live) return errorResult("unknown_taskforce");
        const { state } = activeContext();
        const delegations = deps.store.listDelegations().filter((d) => d.targetKind === "taskforce" && d.taskforceId === id && !isClearedDelegation(d, state));
        return okResult(detailPage({
          taskforceId: live.taskforceId,
          name: live.name,
          topic: live.topic,
          ...markOf(allTaskforces.find((row) => row.taskforceId === id) ?? {}),
          members: live.members.filter((m) => m.inRoom).map((m) => ({
            commodoreId: m.commodoreId,
            label: m.label,
            phase: m.phase,
            acceptsMessage: m.acceptsMessage,
          })),
          judging: live.judging,
          chain: live.chain,
          lastSeq: live.lastSeq,
          activeDelegations: delegations.filter((d) => d.status !== "completed" && d.status !== "cancelled" && !d.recoveredBy && d.excludedAt === undefined).map((d) => delegationSummary(d, deps.commodores.fleet)),
          openAsks: delegations.flatMap((d) => (d.openAsks ?? []).map((ask) => ({ ...ask, delegationId: d.id }))),
        }, offset));
      };
      if (taskforceId) return tfDetail(taskforceId);

      const rows = deps.commodores.listCommodores().filter((row) => {
        if (commodoreId) return row.commodoreId === commodoreId;
        return !needle || [row.label, row.alias, row.description, markOf(row).machine, ...row.theaters.map((t) => t.label)]
          .some((value) => value?.toLowerCase().includes(needle));
      });
      const match = rows[0];
      if (!commodoreId && needle && rows.length === 0 && tfRows.length === 1) {
        return tfDetail(tfRows[0]!.taskforceId);
      }
      if (match && (commodoreId || (needle && rows.length === 1 && tfRows.length === 0))) {
        const { state } = activeContext();
        const { openAsks: _privateAsks, description, theaters, machine: _machine, plainLabel: _plain, ...own } = match;
        const profile = { ...own, ...markOf(match) };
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
          activeDelegations: delegations.filter((d) => d.status !== "completed" && d.status !== "cancelled" && !d.recoveredBy && d.excludedAt === undefined).map((d) => delegationSummary(d, deps.commodores.fleet)),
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
              ...markOf(tf),
            })),
          }
        : {};
      return okResult(listPage("commodores", rows, offset, (row) => ({
        commodoreId: row.commodoreId, label: row.label, phase: row.phase, acceptsMessage: row.acceptsMessage,
        role: role(row.description), ...markOf(row),
      }), taskforceSummaries));
    },
  );

  const delegationItemSchema = z.object({
    commodoreId: idSchema.optional(),
    taskforceId: idSchema.optional(),
    mentions: z.array(idSchema).max(32).optional(),
    retryOf: idSchema.optional(),
    goal: z.string().trim().min(1).max(DELEGATION_FIELD_LIMITS.goal).refine(goalHeadlineOk, { message: "first line must be <=80 chars" }).optional().describe("Required (new): 1-line outcome (<=80) + work list"),
    context: z.string().trim().min(1).max(DELEGATION_FIELD_LIMITS.context).optional().describe("Required (new): why & decided; no verbatim chat"),
    personWords: z.string().trim().max(DELEGATION_FIELD_LIMITS.personWords).optional().describe("Exact quote of person's final deciding words; omit only if none (routine)"),
    constraints: z.string().trim().max(DELEGATION_FIELD_LIMITS.constraints).optional().describe("Rules, deadline, fallback & verify-done"),
    followUp: z.string().trim().min(1).max(DELEGATION_FIELD_LIMITS.followUp).optional().describe("1-2 line addition to existing target in open op; omit brief fields"),
    theaterId: idSchema.optional(),
    objectiveIds: z.array(idSchema).max(20).optional(),
    attachmentIds: z.array(idSchema).max(MAX_COMMODORE_MESSAGE_IMAGES).optional(),
    shipId: idSchema.optional(),
    separate: z.literal(true).optional(),
  }).strict();

  const delegate = makeTool(
    "admiral_delegate",
    "Delegate under operation {title,description,emoji} or {id}. New: goal, context, exact personWords (omit only if none), constraints?. Open operation + existing target: followUp only (immediate if active). retryOf resends. shipId sends a waiting ship with optional edits. Use separate for other work with the same recipient. Approval: {approvalId,drop?}.",
    z.object({
      operation: taskInputSchema.optional(),
      excludeIds,
      delegations: z.array(delegationItemSchema).min(1).max(20).optional(),
      approvalId: idSchema.optional(),
      drop: z.literal(true).optional(),
    }).strict(),
    async ({ operation, excludeIds, delegations, approvalId, drop }) => {
      // 저장한 내용 그대로 보내거나 버리므로, 승인 번호에 새 내용을 섞을 수 없다.
      if (approvalId ? operation || excludeIds || delegations : !delegations || drop) return errorResult("invalid_arguments");
      let result: DelegateResult;
      try {
        result = deps.operations.delegate(approvalId ? { approvalId, drop } : {
          // 모두 그대로 다시 맡기는 건이면 원래 작전을 잇는다. 아니면 `invalid_operation`으로 거절된다.
          task: operation && (operation.id ? { ...operation, id: operation.id } : taskMetadataSchema.parse(operation)),
          excludeIds,
          delegations: delegations!,
        });
        if (deps.commodores.fleet?.machines().length) result = await deps.operations.arrived(result);
      } catch (error) {
        if (!(error instanceof AdmiralRefusal)) throw error;
        const ko = deps.store.readState().language === "ko";
        if (error.message === "approval_mismatch") return errorResult(ko ? "선택한 요청과 답만 처리할 수 있어요." : "Use only the selected request and decision.");
        if (error.message === "approval_superseded") return errorResult(ko ? "더 최근에 받은 답을 기다려 주세요." : "Leave this to the newer reply.");
        if (approvalId && ["unknown_commodore", "unknown_taskforce"].includes(error.message)) {
          return errorResult(ko ? "대상이 사라져 아무것도 보내지 않았어요." : "The recipient is no longer available. Nothing was sent.");
        }
        throw error;
      }
      if ("taskId" in result) return okResult(operationKeys({ ...result }));
      return okResult(result.status === "awaiting_approval" ? { ...result, next: APPROVAL_NEXT + (result.ships ? SHIP_REPLACED : "") } : result);
    },
    "new: {operation:{title,description,emoji}, delegations:[{commodoreId|taskforceId, goal(<=500, 1st line <=80), context(<=300), personWords(<=300, exact final deciding words; omit only if none), constraints?(<=400), theaterId?, objectiveIds?, attachmentIds?, separate?:true}]} | follow-up (existing target in open op): {operation:{id}, delegations:[{commodoreId|taskforceId, followUp(<=300)}]} (omit goal/context/personWords/constraints) | retry: {operation?:{id}, delegations:[{retryOf, followUp? | goal+context}]} | waiting ship: {operation?:{id}, delegations:[{shipId, ...overrides?}]} | approval: {approvalId, drop?:true}",
  );

  const planTool = makeTool(
    "admiral_plan",
    "Operation on stage. {} reads. cancel:true alone discards it. Atomic edits; question + options ask the person; options[].edits preview choices. Goal(goal+items)<=500, Context<=300, Constraints<=400.",
    z.object({
      name: z.string().trim().max(MAX_ADMIRAL_TASK_TITLE).optional(),
      aim: z.string().trim().max(MAX_ADMIRAL_TASK_DESCRIPTION).optional(),
      due: z.string().trim().max(80).optional(),
      win: z.string().trim().max(240).optional(),
      edits: z.array(planEditSchema).min(1).max(MAX_PLAN_EDITS).optional(),
      question: z.string().trim().max(PLAN_LIMITS.question).optional(),
      // 같은 모양을 두 번 싣지 않는다. 실제 검사는 아래에서 한다.
      options: z.array(z.object({ label: z.string(), detail: z.string().optional(), edits: z.array(z.looseObject({})).max(MAX_PLAN_EDITS).optional() }).strict()).max(4).optional(),
      cancel: z.literal(true).optional(),
    }).strict(),
    ({ options, edits, question, cancel, ...text }) => {
      if (cancel) {
        if (options || edits || question || Object.keys(text).length) return errorResult("cancel_must_be_alone");
        deps.plan.cancel();
        return okResult({ cancelled: true });
      }
      if (question && !options?.length) return errorResult("question_needs_options");
      if (!options && !edits && !Object.keys(text).length) {
        const plan = deps.plan.read();
        return okResult({ plan: plan && planView(plan) });
      }
      const choices: NonNullable<AdmiralPlanRevision["options"]>[number][] = [];
      for (const [option, { edits: raw, ...choice }] of (options ?? []).entries()) {
        const parsed = z.array(planEditSchema).optional().safeParse(raw);
        if (!parsed.success) return errorResult("invalid_arguments", { option, issues: parsed.error.issues.map((issue) => formatIssue(raw, issue)) });
        choices.push({ ...choice, ...(parsed.data ? { edits: parsed.data as AdmiralPlanChange[] } : {}) });
      }
      // 빈 목표나 이유, 없는 배는 원장이 몇 번째 편집인지와 함께 거절한다.
      return okResult(planRoster(deps.plan.revise({ ...text, ...(edits ? { edits: edits as AdmiralPlanChange[] } : {}), ...(options ? { options: choices, ...(question ? { question } : {}) } : {}) })));
    },
  );

  const taskPendingToken = (delegationIds: readonly string[]) =>
    delegationIds.map((id) => `${id}:${deps.store.tracking(id).pending ?? ""}`).join("|");

  const tasks = makeTool(
    "admiral_operations",
    "{} active and recent (24h). query or includeArchived covers history. ID for details and asks.",
    z.object({
      operationId: idSchema.optional(),
      delegationId: idSchema.optional(),
      query: keyword,
      includeArchived: z.boolean().optional(),
      offset,
    }).strict(),
    (input) => {
      if (input.operationId && input.delegationId) return errorResult("invalid_arguments");

      const { state, allDelegations, delegationsById } = activeContext();

      if (!input.operationId && !input.delegationId) {
        const visibleDelegations = allDelegations.filter((item) => !isClearedDelegation(item, state));
        const visibleDelegationsById = new Map(visibleDelegations.map((item) => [item.id, item]));
        const visibleTasks = deps.store.listTasks().filter((task) => !isClearedTask(task, delegationsById, state));
        const matched = input.query
          ? searchAdmiralTasks(visibleTasks, visibleDelegations, input.query)
          : input.includeArchived
            ? visibleTasks
            : visibleTasks.filter((task) => isTaskVisibleByDefault(task, now()));
        // Page in stable creation order so updatedAt shifts never skip or duplicate rows.
        const list = [...matched].sort(compareTasksNewestFirst);
        return okResult(listPage("operations", list, input.offset ?? 0, (task) => taskListRow(task, visibleDelegationsById, deps.commodores.fleet)));
      }

      if (input.operationId) {
        const id = input.operationId;
        const initial = deps.store.getTask(id);
        if (!initial || isClearedTask(initial, delegationsById, state)) return errorResult("unknown_operation");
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
            return [delegationDetail(snapshot, deps.pages.replies.get(delegationId), deps.commodores.fleet, true)];
          });
          const freshTask = deps.store.getTask(id) ?? initial;
          const { upcoming } = freshTask;
          detail = {
            operation: { ...freshTask, ...(upcoming ? { upcoming: upcoming.map(({ id: shipId, ...ship }) => ({ shipId, ...ship })) } : {}) },
            delegations: memberDetails,
          };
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
        detail = delegationDetail(snapshot, deps.pages.replies.get(id), deps.commodores.fleet);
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
    "admiral_manage_operation",
    "Recall (stop) or advance (send the next wave now) on the person's request. Merge into operationId. Split delegationIds only on explicit request with title, description and emoji.",
    z.object({
      // 앞단의 MCP 관문이 빈 호출이나 다른 이름을 먼저 돌려보내면 쓰임을 알려 줄 수 없다. 이름은 아래에서 가린다.
      action: z.string().optional().describe(MANAGE_ACTIONS.join("|")),
      operationId: idSchema.optional(),
      title: taskTitleSchema.optional(),
      description: taskDescriptionSchema.optional(),
      emoji: taskEmojiSchema.optional(),
      excludeIds,
      sourceOperationIds: z.array(idSchema).min(1).max(20).optional(),
      delegationIds: z.array(idSchema).min(1).max(50).optional(),
      delegationId: idSchema.optional(),
      summary: z.string().max(1000).optional(),
      objectiveIds: z.array(idSchema).max(20).optional(),
      note: z.string().trim().min(1).max(400).optional(),
    }).strict(),
    async ({ action: named, ...input }) => {
      const action = MANAGE_ACTIONS.find((name) => name === (named && RECALL_WORDS.has(named) ? "recall" : named));
      if (!action) return errorResult("invalid_arguments");
      const { state, allDelegations, delegationsById } = activeContext();
      if (input.excludeIds && (action !== "update" || input.delegationId)) return errorResult("invalid_scope_change");
      const exclusion = deps.operations.scopeChange(input.operationId, input.excludeIds, deps.inHumanTurn() ? deps.currentSourceMessageSeq() : undefined);
      const visibleTask = (taskId: string) => {
        const task = deps.store.getTask(taskId);
        return task && !isClearedTask(task, delegationsById, state) ? task : null;
      };
      /** 작전 번호가 없으면 하나뿐일 때만 그 작전이다. 여럿이거나 틀린 번호면 고를 작전을 함께 돌려준다. */
      const chosen = (fits: (task: AdmiralTask) => boolean, none: string): AdmiralTask => {
        const given = input.operationId ? visibleTask(input.operationId) : null;
        if (given) return given;
        const rows = deps.store.listTasks().filter((task) => fits(task) && visibleTask(task.id));
        if (!input.operationId && rows.length === 1) return rows[0]!;
        throw new AdmiralRefusal(input.operationId ? "unknown_operation" : rows.length ? "which_operation" : none, rows.length ? {
          operations: rows.slice(0, 10).map(({ id, title, status, delegationIds, upcoming }) => ({
            operationId: id, title, status,
            to: [...new Set(delegationIds.flatMap((item) => delegationsById.get(item)?.commodoreAlias ?? []))],
            ...(upcoming ? { upcoming: upcoming.map(waitingShip) } : {}),
          })),
          next: "Unless the person's words settle it, ask them which one. Then call again with its operationId.",
        } : {});
      };

      if (action === "recall" || action === "advance") {
        // 멈추거나 순서를 앞당기는 일은 사람이 말했을 때만 한다. 갑판의 `recall`은 배를 다시 부르는 말이다.
        if (deps.plan.staged()) return errorResult("plan_turn");
        if (!deps.inHumanTurn()) return errorResult("person_request_required");
        if (action === "advance") {
          const task = chosen((row) => row.archivedAt === undefined && !!row.upcoming, "no_waiting_wave");
          return okResult(operationKeys({ ...await deps.operations.arrived(deps.operations.sendNextWave(task.id)) }));
        }
        const unfinished = (task: AdmiralTask) => allDelegations.filter((item) => item.taskId === task.id && !isDelegationHistory(item) && item.status !== "completed" && item.status !== "cancelled");
        const task = chosen((row) => (row.archivedAt === undefined && isTaskUnresolved(row)) || unfinished(row).some(isDelegationActive), "nothing_to_recall");
        const recalled = unfinished(task).map((item) => item.commodoreAlias);
        if (!recalled.length && !task.upcoming) return errorResult("nothing_to_recall", { operationId: task.id, title: task.title, status: task.status });
        const outcome = await deps.operations.recall(task.id);
        const left = Object.entries({ ...outcome, objectives: outcome.objectives.map(({ objectiveId, title }) => ({ objectiveId, title })) })
          .filter(([, value]) => typeof value === "number" ? value > 0 : value.length > 0);
        return okResult({
          operationId: task.id, title: task.title, status: deps.store.getTask(task.id)?.status, recalled: [...new Set(recalled)], ...Object.fromEntries(left),
          next: ["Report only the listed recall outcomes.", ...left.flatMap(([key]) =>
            key === "posted" || key === "objectives" || key === "disconnected" ? [`${key} = ${RECALL_MEANING[key]}.`] : [])].join(" "),
        });
      }

      const metadataPatch: Partial<AdmiralTaskMetadata> = {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.emoji !== undefined ? { emoji: input.emoji } : {}),
      };
      const hasMetadataPatch = Object.keys(metadataPatch).length > 0;

      if (action === "archive" || action === "restore") {
        if (!input.operationId) return errorResult("missing_operation_id");
        if (!visibleTask(input.operationId)) return errorResult("unknown_operation");
        const task = deps.store.archiveTask(input.operationId, action === "archive");
        deps.onTasksChanged();
        return okResult({
          operationId: task.id,
          status: task.status,
          ...(task.archivedAt !== undefined ? { archivedAt: task.archivedAt } : {}),
        });
      }

      if (action === "merge") {
        if (!input.operationId || !input.sourceOperationIds?.length) return errorResult("invalid_arguments");
        if (!visibleTask(input.operationId) || input.sourceOperationIds.some((id) => !visibleTask(id))) {
          return errorResult("unknown_operation");
        }
        const task = deps.store.mergeTasks(input.operationId, input.sourceOperationIds, hasMetadataPatch ? metadataPatch : undefined);
        deps.onTasksChanged();
        return okResult({
          operationId: task.id,
          status: task.status,
          delegationCount: task.delegationIds.length,
        });
      }

      if (action === "split") {
        const nextTask = taskMetadataSchema.safeParse(metadataPatch);
        if (!input.operationId || !input.delegationIds?.length || !nextTask.success) return errorResult("invalid_arguments");
        if (!visibleTask(input.operationId)) return errorResult("unknown_operation");
        if (input.delegationIds.some((id) => {
          const item = deps.store.getDelegation(id);
          return !item || isClearedDelegation(item, state);
        })) return errorResult("unknown_delegation");
        const { source, created } = deps.store.splitTask(input.operationId, input.delegationIds, nextTask.data);
        deps.onTasksChanged();
        return okResult({
          sourceOperationId: source.id,
          sourceCount: source.delegationIds.length,
          createdOperationId: created.id,
          createdCount: created.delegationIds.length,
        });
      }

      // action === "update"
      const hasTaskUpdate = Boolean(input.operationId && (hasMetadataPatch || exclusion));
      const hasDelegationUpdate = Boolean(
        input.delegationId && (input.summary !== undefined || input.objectiveIds?.length || input.note),
      );
      if (!hasTaskUpdate && !hasDelegationUpdate) return errorResult("invalid_arguments");

      if (hasTaskUpdate && !visibleTask(input.operationId!)) return errorResult("unknown_operation");

      let preparedDelegation: {
        readonly current: AdmiralDelegation;
        readonly objectives: ReturnType<typeof selectedObjectives>;
      } | null = null;
      if (hasDelegationUpdate) {
        const current = deps.store.getDelegation(input.delegationId!);
        if (!current || isClearedDelegation(current, state)) return errorResult("unknown_delegation");
        if (input.operationId && current.taskId !== input.operationId) return errorResult("operation_mismatch");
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
        updatedTask = deps.store.updateTask(input.operationId!, metadataPatch, exclusion);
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
          : delegationNeedsAttention(updated)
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
        ...(updatedTask ? { operationId: updatedTask.id, status: updatedTask.status } : {}),
        ...(updatedDelegation ? { delegationId: updatedDelegation.id, delegationStatus: updatedDelegation.status } : {}),
      });
    },
    MANAGE_USAGE,
  );

  const readCommodore = makeTool(
    "admiral_read_commodore",
    "Recent conversation (newest first) and open asks, only on explicit request.",
    z.object({
      commodoreId: idSchema, offset,
      afterSeq: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }).strict(),
    async ({ commodoreId: given, offset = 0, ...options }) => {
      const commodoreId = crew.commodore(given);
      if (!offset) await load("readCommodore", commodoreId, options);
      const key = JSON.stringify([commodoreId, options.afterSeq, options.limit]);
      const page = deps.pages.conversations.get(key);
      if (offset && page?.next !== offset) return errorResult("restart_from_first_page");
      const read = deps.commodores.readCommodore(commodoreId, offset ? { stateOnly: true } : options);
      if (!read) return errorResult("unknown_commodore");
      const { alias, phase, step, acceptsMessage, entries, openAsks } = read;
      const detail = offset && page ? page.detail : {
        commodoreId, alias, phase, step, acceptsMessage, ...markOf(deps.commodores.listCommodores().find((row) => row.commodoreId === commodoreId) ?? {}),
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
    async ({ taskforceId: room, mentions: called, ...rest }) => {
      const input = { ...rest, taskforceId: room && crew.taskforce(room), mentions: called?.map(crew.commodore) };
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
            ...markOf(tf),
          })));
        }
        const key = JSON.stringify(["tf", input.taskforceId, input.afterSeq, input.limit]);
        const page = deps.pages.conversations.get(key);
        const off = input.offset ?? 0;
        if (off && page?.next !== off) return errorResult("restart_from_first_page");
        if (!off && farRoom(input.taskforceId)) await load("readTaskforce", input.taskforceId);
        const read = deps.commodores.readTaskforce?.(input.taskforceId, off ? { stateOnly: true } : {
          ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        });
        if (!read) return errorResult("unknown_taskforce");
        const detail = off && page ? page.detail : {
          taskforceId: read.taskforceId,
          name: read.name,
          topic: read.topic,
          ...markOf((deps.commodores.listTaskforces?.() ?? []).find((row) => row.taskforceId === read.taskforceId) ?? {}),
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
      if (deps.plan.staged()) return errorResult("plan_turn");
      if (!input.taskforceId || !input.text) return errorResult("invalid_arguments");
      if (!deps.commodores.postToTaskforce) return errorResult("taskforce_unavailable");
      const { state } = activeContext();
      if (input.delegationId) {
        const linked = deps.store.getDelegation(input.delegationId);
        if (!linked || isClearedDelegation(linked, state) || linked.targetKind !== "taskforce" || linked.taskforceId !== input.taskforceId) {
          return errorResult("unknown_delegation");
        }
      }
      const posted = await deps.commodores.postToTaskforce(input.taskforceId, input.text, {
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
    async ({ commodoreId: given, ...rest }) => {
      if (deps.stopping() || !deps.inHumanTurn()) return errorResult("human_answer_required");
      const { state } = activeContext();
      // 방의 질문은 방 번호로도 온다. 그 밖에는 다른 자리와 같이 이름도 받는다.
      const from = given && (deps.commodores.listTaskforces?.() ?? []).some((row) => row.taskforceId === given) ? given : given && crew.commodore(given);
      const input = { ...rest, commodoreId: from };
      const item = deps.store.listDelegations().find((row) => !isClearedDelegation(row, state)
        && (!input.delegationId || row.id === input.delegationId)
        && row.openAsks?.some((ask) => ask.id === input.askId && (
          !input.commodoreId
          || row.commodoreId === input.commodoreId
          || ask.commodoreId === input.commodoreId
          || row.taskforceId === input.commodoreId
        )));
      if (item) {
        return okResult(await deps.monitor.answer({ delegationId: item.id, askId: input.askId, answers: input.answers }));
      }
      // 위임 없이 제독이 참여한 태스크포스 방에서 발생한 질문도 명시적 답변이면 전달한다.
      const roomMatch = deps.commodores.listCommodores().find((c) =>
        (!input.commodoreId || c.commodoreId === input.commodoreId)
        && c.openAsks.some((ask) => ask.id === input.askId && Boolean(ask.taskforceId)),
      );
      if (roomMatch) {
        const ask = roomMatch.openAsks.find((a) => a.id === input.askId && Boolean(a.taskforceId))!;
        if (ask.taskforceId && farRoom(ask.taskforceId)) await load("readTaskforce", ask.taskforceId);
        const tf = ask.taskforceId ? deps.commodores.readTaskforce?.(ask.taskforceId, { limit: 100 }) : null;
        if (tf?.entries.some((entry) => entry.speaker.kind === "admiral")) {
          return okResult(await deps.commodores.answerCommodoreAsk(roomMatch.commodoreId, ask.id, input.answers));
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
      if (deps.plan.staged()) return errorResult("plan_turn");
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
      if (deps.plan.staged()) return errorResult("plan_turn");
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
    async ({ offset = 0, ...input }) => {
      // 끊긴 머신의 기록은 원장에 옮겨 둔 만큼만 보인다.
      await Promise.all(tracedDelegations(input, memoryDeps).filter((item) => item.machine).map((item) => (item.targetKind === "taskforce"
        ? load("readTaskforce", item.taskforceId!) : load("readCommodore", item.commodoreId, delegationWindow(item))).catch(() => undefined)));
      return okResult(detailPage(traceAdmiralDelegation(input, memoryDeps), offset));
    },
  );

  return [
    listCommodores,
    delegate,
    planTool,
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
