import { randomUUID } from "node:crypto";
import {
  buildShipDelegationFields,
  DELEGATION_FIELD_KEYS,
  DELEGATION_FIELD_LIMITS,
  delegationHeadline,
  formatDelegationBrief,
  isTaskVisibleByDefault,
  MAX_ADMIRAL_DELEGATIONS,
  type AdmiralCommodoreObjectiveSummary,
  type AdmiralDelegation,
  type AdmiralDelegationFields,
  type AdmiralMachineRef,
  type AdmiralPlanShip,
  type AdmiralRecallResult,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import { imageByteLength } from "../../execution/host/agent/resident-attachments.js";
import type { ApprovalLedger, ApprovalReply, HeldApproval } from "./approvals.js";
import type { Crew } from "./crew.js";
import { FleetLinkLost } from "./fleet/home.js";
import { machineDisconnected, machineLabel } from "./fleet/mark.js";
import { linkedIds, objectiveSummary, type DelegationMonitor } from "./delegations.js";
import { isClearedDelegation, isClearedTask } from "./memory-search.js";
import type { PlanLedger } from "./plan.js";
import type { AdmiralCommodorePort, AdmiralForwardImage, AdmiralObjectivesPort, MaybePromise } from "./ports.js";
import { AdmiralRefusal } from "./refusal.js";
import type { LaunchedShip } from "./plan-schema.js";
import type { AdmiralStore, CreateAdmiralDelegationInput, DeliveredTo, ScopeExclusion } from "./store.js";
import { isDelegationActive, isDelegationHistory, isExistingTaskRef, isTaskUnresolved, MAX_ADMIRAL_DELEGATION_REQUEST, normalizeTaskMetadata, type AdmiralDelegationTaskInput } from "./tasks.js";
import { deckRecall } from "./turn-notes.js";
import { waveResults } from "./wave-results.js";

/** 지금 도는 제독 턴. 도는 턴이 없으면 `kind`가 null이다. */
export interface AdmiralTurn {
  readonly reply?: ApprovalReply | undefined;
  readonly kind: "person" | "routine" | "answer" | "report" | null;
  readonly turnId?: string | undefined;
  /** 이 턴이 읽은 마지막 사람 메시지. */
  readonly messageSeq?: number | undefined;
  /** 갑판의 턴이면 그 입안. */
  readonly planId?: string | undefined;
}

export interface DelegationDraft {
  readonly commodoreId?: string | undefined;
  readonly taskforceId?: string | undefined;
  readonly mentions?: readonly string[] | undefined;
  readonly retryOf?: string | undefined;
  readonly goal?: string | undefined;
  readonly context?: string | undefined;
  readonly personWords?: string | undefined;
  readonly constraints?: string | undefined;
  readonly followUp?: string | undefined;
  readonly theaterId?: string | undefined;
  readonly objectiveIds?: readonly string[] | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
  /** 기다리는 배. 이것만 있으면 개시할 때 승인한 그대로 지금 떠난다. */
  readonly shipId?: string | undefined;
  /** 그 사령관을 기다리는 배와 다른 일이다. 배는 그대로 기다린다. */
  readonly separate?: true | undefined;
}

interface ResolvedDraft {
  readonly commodoreId?: string | undefined;
  readonly taskforceId?: string | undefined;
  readonly mentions?: readonly string[] | undefined;
  readonly retryOf?: string | undefined;
  readonly request: string;
  readonly fields?: AdmiralDelegationFields | undefined;
  readonly theaterId?: string | undefined;
  readonly objectiveIds?: readonly string[] | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
  readonly shipId?: string | undefined;
}

interface DraftViolation {
  readonly index: number;
  readonly field: string;
  readonly length?: number;
  readonly limit?: number;
  readonly issue?: "headline_too_long";
}

const hasBriefFields = (draft: DelegationDraft): boolean =>
  DELEGATION_FIELD_KEYS.some((key) => draft[key] !== undefined);
const hasFollowUp = (draft: DelegationDraft): boolean => draft.followUp !== undefined;

/** 모델이 읽는 배 한 척. */
export interface WaitingShip {
  readonly shipId: string;
  readonly commodoreId?: string | undefined;
  readonly taskforceId?: string | undefined;
  readonly goal: string;
  readonly wave: number;
}
export const waitingShip = ({ id, commodoreId, taskforceId, goal, wave }: AdmiralPlanShip): WaitingShip =>
  ({ shipId: id, ...(taskforceId ? { taskforceId } : { commodoreId }), goal, wave });

export type DelegateInput =
  | { readonly approvalId: string; /** 사람이 거절했다. 보내지 않고 치운다. */ readonly drop?: boolean | undefined }
  | {
      /** 모두 그대로 다시 맡기는 건이면 생략할 수 있다. */
      readonly task?: AdmiralDelegationTaskInput | undefined;
      readonly excludeIds?: readonly string[] | undefined;
      readonly delegations: readonly DelegationDraft[];
    };

export type DelegateResult =
  | { readonly taskId: string; readonly delegations: readonly { readonly delegationId: string; readonly commodoreId?: string; readonly taskforceId?: string; readonly status: AdmiralDelegation["status"]; readonly error?: string; readonly postDispatchError?: string; readonly machine?: string; readonly next?: string }[]; readonly ships?: readonly WaitingShip[] }
  /** `ships`는 이 위임이 대신하는 배. 승인하면 기다리던 진에서 빠진다. */
  | { readonly approvalId: string; readonly status: "awaiting_approval" | "dropped"; readonly ships?: readonly WaitingShip[] };

export interface OperationsDeps {
  readonly store: AdmiralStore;
  readonly plans: PlanLedger;
  readonly approvals: ApprovalLedger;
  readonly crew: Crew;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly monitor: DelegationMonitor;
  readonly turn: () => AdmiralTurn;
  readonly stopping: () => boolean;
  /** 조립이 끝났고 종료되지 않았다. */
  readonly active: () => boolean;
  readonly onTranscriptDelegation: (delegation: AdmiralDelegation, summary: string, turnId?: string) => number;
  readonly onDelegationChanged: (delegation: AdmiralDelegation, activity: { readonly kind: "delegation_created"; readonly title: string; readonly detail?: string }) => void;
  readonly onTasksChanged: () => void;
  /** 입안이 끝났다. 그 입안의 턴과 사령관에게 묻던 질문을 거둔다. */
  readonly onPlanClosed: (planId: string) => void;
  readonly recordFailure?: ((kind: string, error: unknown) => void) | undefined;
  readonly now: () => number;
}

const LAUNCH_EMOJI = "⚓";
const ERROR_CODE = /^[a-z][a-z0-9_]{1,63}$/;
export const launchedTaskId = (planId: string): string => `task_${planId}`;

export function safeErrorCode(error: unknown, fallback: string): string {
  return error instanceof Error && ERROR_CODE.test(error.message) ? error.message : fallback;
}

/** 다른 머신의 사령관이 받았다고 답할 때까지 도구가 기다리는 시간. 그 뒤에는 원장이 이어받는다. */
const ARRIVAL_WAIT_MS = 10_000;

type Target = { readonly machine?: AdmiralMachineRef | undefined } & (
  | { readonly kind: "commodore"; readonly commodoreId: string; readonly alias: string; readonly theater?: { readonly theaterId: string; readonly label: string } | undefined }
  | { readonly kind: "taskforce"; readonly taskforceId: string; readonly alias: string; readonly memberIds: readonly string[]; readonly mentions: readonly string[] });

interface PreparedDelegation {
  readonly target: Target;
  readonly retryOf?: string | undefined;
  readonly request: string;
  readonly fields?: AdmiralDelegationFields | undefined;
  readonly attachmentIds: readonly string[];
  readonly images: readonly AdmiralForwardImage[];
  readonly objectives: readonly AdmiralCommodoreObjectiveSummary[];
  readonly shipId?: string | undefined;
}

/** 기다리는 배와 겹칠 때 고를 두 길. 스키마를 읽지 않는 모델도 그대로 옮겨 쓸 수 있는 모양으로 준다. */
const shipChoices = (operationId: string, shipId: string) => ({
  ifThatWork: { operation: { id: operationId }, delegations: [{ shipId }] },
  ifOtherWork: "the same call with separate:true on that item",
});

/** 받는 쪽이 같은가. 글은 모델이 매번 바꿔 쓰므로 견주지 않는다. */
const sameTarget = (a: Pick<DelegationDraft, "commodoreId" | "taskforceId">, b: Pick<DelegationDraft, "commodoreId" | "taskforceId">): boolean =>
  a.taskforceId || b.taskforceId ? a.taskforceId === b.taskforceId : !!a.commodoreId && a.commodoreId === b.commodoreId;

const targetIds = (target: Target) => target.kind === "taskforce" ? { taskforceId: target.taskforceId } : { commodoreId: target.commodoreId };

/** 배 한 척의 위임 칸과 위임 글. 대화와 같은 조립 함수를 쓴다. */
function shipOrder(
  ship: LaunchedShip,
  operation: { readonly title: string; readonly aim: string; readonly due?: string | undefined; readonly win?: string | undefined },
  language: "en" | "ko",
): { readonly fields: AdmiralDelegationFields; readonly request: string } {
  const built = buildShipDelegationFields(ship, operation, language);
  const fields = ship.deck ? { ...built, context: `${built.context}\n${ship.deck}` } : built;
  return { fields, request: formatDelegationBrief(fields, language) };
}

function checkFieldLimits(
  draft: Pick<DelegationDraft, "goal" | "context" | "personWords" | "constraints" | "followUp">,
  index: number,
  violations: DraftViolation[],
): void {
  if (draft.goal !== undefined) {
    const goal = draft.goal.trim();
    const firstLine = goal.split(/\r?\n/u, 1)[0]?.trim() ?? "";
    if (firstLine.length > DELEGATION_FIELD_LIMITS.goalHeadline) {
      violations.push({ index, field: "goal", issue: "headline_too_long", length: firstLine.length, limit: DELEGATION_FIELD_LIMITS.goalHeadline });
    }
    if (goal.length > DELEGATION_FIELD_LIMITS.goal) violations.push({ index, field: "goal", length: goal.length, limit: DELEGATION_FIELD_LIMITS.goal });
  }
  for (const key of ["context", "personWords", "constraints", "followUp"] as const) {
    const raw = draft[key];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    const limit = DELEGATION_FIELD_LIMITS[key];
    if (trimmed.length > limit) violations.push({ index, field: key, length: trimmed.length, limit });
  }
}

/**
 * 위임이 나가는 유일한 길 — 바로 보내기, 승인, 개시와 다음 진, 거둬들이기.
 * 승인·개시·다음 진은 원장에 먼저 적고 나서 보낸다. 적은 것은 다시 적을 수 없어 겹친 호출과 재시작에도 한 번만 나간다.
 */
export function createOperations(deps: OperationsDeps) {
  const { store, plans, approvals, commodores, monitor } = deps;

  // 완료·취소·이력이 아닌 위임은 상태와 열린 질문에 관계없이 범위에서 뺄 수 있다. 실행은 취소하지 않는다.
  const scopeChange = (taskId: string | undefined, ids: readonly string[] | undefined, messageSeq: number | undefined): ScopeExclusion | undefined => {
    if (!ids) return undefined;
    if (!taskId) throw new AdmiralRefusal("invalid_scope_change");
    const state = store.readState();
    for (const id of ids) {
      const row = store.getDelegation(id);
      if (!row || isClearedDelegation(row, state)) throw new AdmiralRefusal("unknown_delegation");
      if (row.taskId !== taskId) throw new AdmiralRefusal("task_mismatch");
      if (isDelegationHistory(row) || row.status === "completed" || row.status === "cancelled") throw new AdmiralRefusal("invalid_scope_change");
    }
    const seq = store.personMessage(messageSeq)?.seq;
    return { ids, ...(seq !== undefined ? { messageSeq: seq } : {}) };
  };

  const selectedObjectives = (target: Target, ids: readonly string[]) => {
    if (!ids.length) return [];
    const rows = target.kind === "taskforce" ? deps.objectives.listObjectives() : deps.objectives.listObjectives(target.commodoreId);
    const owned = (commodoreId: string) => target.kind === "taskforce" ? target.memberIds.includes(commodoreId) : commodoreId === target.commodoreId;
    // 이어받은 목표가 사라졌다면 범위를 조용히 줄이지 않고 거부한다.
    return [...new Set(ids)].map((id) => {
      const row = rows.find((candidate) => candidate.objectiveId === id && owned(candidate.commodoreId));
      if (!row) throw new AdmiralRefusal("unknown_objective");
      return objectiveSummary(row);
    });
  };

  const forwardImages = (ids: readonly string[]): readonly AdmiralForwardImage[] => {
    if (new Set(ids).size !== ids.length) throw new AdmiralRefusal("duplicate_attachment");
    const images = ids.map((id) => {
      const image = store.personImages([id])?.[0];
      if (!image) throw new AdmiralRefusal("attachment_not_available", { attachmentId: id });
      return image;
    });
    if (imageByteLength(images) > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) throw new AdmiralRefusal("attachment_budget_exceeded");
    return images;
  };

  const resolveTarget = (draft: DelegationDraft): Target => {
    if (Boolean(draft.commodoreId) === Boolean(draft.taskforceId)) throw new AdmiralRefusal("invalid_arguments");
    if (draft.taskforceId) {
      if (draft.theaterId) throw new AdmiralRefusal("invalid_arguments");
      const room = (commodores.listTaskforces?.() ?? []).find((row) => row.taskforceId === draft.taskforceId);
      if (!room) throw new AdmiralRefusal("unknown_taskforce");
      if (!room.members.length) throw new AdmiralRefusal("taskforce_empty");
      const memberIds = room.members.map((member) => member.commodoreId);
      const mentions = [...new Set(draft.mentions ?? [])];
      if (mentions.some((id) => !memberIds.includes(id))) throw new AdmiralRefusal("invalid_arguments");
      return { kind: "taskforce", taskforceId: room.taskforceId, alias: room.name, memberIds, mentions, machine: room.machine };
    }
    if (draft.mentions?.length) throw new AdmiralRefusal("invalid_arguments");
    const row = commodores.listCommodores().find((candidate) => candidate.commodoreId === draft.commodoreId);
    if (!row) throw new AdmiralRefusal("unknown_commodore");
    const theater = draft.theaterId ? row.theaters.find((candidate) => candidate.theaterId === draft.theaterId) : row.theaters[0];
    if (draft.theaterId && !theater) throw new AdmiralRefusal("unknown_theater");
    return { kind: "commodore", commodoreId: row.commodoreId, alias: row.label, theater, machine: row.machine };
  };

  interface Bundle {
    readonly task: AdmiralDelegationTaskInput;
    readonly excludeIds?: readonly string[] | undefined;
    readonly delegations: readonly ResolvedDraft[];
  }

  /** 보내기 전에 대상·범위·이미지·되맡기기를 모두 확인한다. 하나라도 틀리면 아무것도 보내지 않는다. */
  const prepare = (bundle: Bundle, messageSeq: number | undefined, personImages: boolean) => {
    const state = store.readState();
    const all = store.listDelegations();
    const retained = all.filter((item) =>
      (item.status !== "completed" && item.status !== "cancelled" && !isDelegationHistory(item)) || store.tracking(item.id).pending);
    if (retained.length + bundle.delegations.length > MAX_ADMIRAL_DELEGATIONS) throw new AdmiralRefusal("delegation_limit");
    const { task } = bundle;
    const taskId = isExistingTaskRef(task) ? task.id : undefined;
    const exclusion = scopeChange(taskId, bundle.excludeIds, messageSeq);
    const checked = store.validateTaskInput(task);
    if (!checked.ok) throw new AdmiralRefusal(checked.error);
    const existing = taskId ? store.getTask(taskId) : null;
    if (taskId && (!existing || isClearedTask(existing, new Map(all.map((item) => [item.id, item])), state))) throw new AdmiralRefusal("unknown_task");

    const seenRetries = new Set<string>();
    const items = bundle.delegations.map((draft, index): PreparedDelegation => {
      try {
        const target = resolveTarget(draft);
        if (target.machine && !commodores.fleet?.isLive(target.machine.id)) throw machineDisconnected(target.machine);
        // 재시도는 같은 태스크·같은 대상의 완료되지 않은 위임만 잇는다. 기존 목표 링크는 모두 이어받는다.
        const previous = draft.retryOf ? store.getDelegation(draft.retryOf) : undefined;
        if (draft.retryOf) {
          const sameTarget = previous && (target.kind === "taskforce"
            ? previous.targetKind === "taskforce" && previous.taskforceId === target.taskforceId
            : previous.targetKind !== "taskforce" && previous.commodoreId === target.commodoreId);
          if (!previous || !sameTarget || seenRetries.has(previous.id) || isClearedDelegation(previous, state) || previous.taskId !== taskId
            || previous.status === "completed" || isDelegationHistory(previous) || bundle.excludeIds?.includes(previous.id)) throw new AdmiralRefusal("invalid_retry");
          // 이미 나간 재시도가 있으면 같은 일이 겹친다. 다시 맡기려면 그 재시도를 짚어야 한다.
          const retry = all.find((row) => row.retryOf === previous.id && !store.tracking(row.id).delivery);
          if (retry) throw new AdmiralRefusal("already_retried", { retriedBy: retry.id });
          seenRetries.add(previous.id);
        }
        const objectives = selectedObjectives(target, [...(draft.objectiveIds ?? []), ...(previous ? linkedIds(previous) : [])]);
        const attachmentIds = draft.attachmentIds ?? [];
        // 사람이 이 기록에 직접 보낸 이미지만 싣는다.
        if (attachmentIds.length && !personImages) throw new AdmiralRefusal("attachment_requires_person_turn");
        return { target, retryOf: draft.retryOf, request: draft.request, ...(draft.fields ? { fields: draft.fields } : {}), attachmentIds, images: forwardImages(attachmentIds), objectives, shipId: draft.shipId };
      } catch (error) {
        if (!(error instanceof AdmiralRefusal)) throw error;
        const { commodoreId, taskforceId } = draft;
        throw new AdmiralRefusal(error.message, { index, ...(commodoreId ? { commodoreId } : {}), ...(taskforceId ? { taskforceId } : {}), ...error.details });
      }
    });
    return { items, exclusion, taskId, reopening: !!existing && !isTaskVisibleByDefault(existing, deps.now()) };
  };

  /** `source`는 앞 진의 보고를 찾을 위임. 다시 맡기는 건이면 원장에 있는 앞선 위임이다. */
  const send = (item: Pick<PreparedDelegation, "target" | "request" | "images" | "objectives">, id: string, source = id): MaybePromise<DeliveredTo> => {
    const reports = waveResults(store.earlierWaves(source), { commodores, objectives: monitor.details }, store.readState().language);
    const request = item.request
      + (item.objectives.length ? "\nLinked Objectives: " + item.objectives.map((row) => row.objectiveId).join(", ") : "")
      + (reports ? "\n\n" + reports : "");
    if (item.target.kind === "taskforce") {
      if (!commodores.dispatchToTaskforce) throw new AdmiralRefusal("taskforce_unavailable");
      const { alias } = item.target;
      const received = (sent: Awaited<ReturnType<NonNullable<AdmiralCommodorePort["dispatchToTaskforce"]>>>, name = sent.taskforceName): DeliveredTo =>
        ({ taskforceName: name, taskforceMemberIds: sent.memberIds, taskforceMessageSeq: sent.seq });
      const sent = commodores.dispatchToTaskforce(item.target.taskforceId, request, id, item.target.mentions, item.images);
      return sent instanceof Promise ? sent.then((result) => received(result, alias)) : received(sent);
    }
    const { alias } = item.target;
    const sent = commodores.dispatchToCommodore(item.target.commodoreId, request, id, item.images);
    // 다른 머신은 같은 이름이 또 있는지 모른다. 이름은 명단의 것을 쓴다.
    return sent instanceof Promise ? sent.then(({ seq }) => ({ commodoreAlias: alias, commodoreMessageSeq: seq })) : { commodoreAlias: sent.commodoreAlias, commodoreMessageSeq: sent.seq };
  };

  const rowOf = (item: Omit<PreparedDelegation, "images">, id: string, source: { readonly messageSeq?: number | undefined; readonly turnId?: string | undefined }): Omit<CreateAdmiralDelegationInput, "task"> & { readonly id: string } => {
    const { target, objectives } = item;
    const messageSeq = store.personMessage(source.messageSeq)?.seq;
    return {
      id, request: item.request, ...(item.fields ? { fields: item.fields } : {}), status: "queued", objectives, attachmentIds: item.attachmentIds,
      ...(messageSeq !== undefined ? { sourceMessageSeq: messageSeq } : {}),
      ...(source.turnId ? { sourceTurnId: source.turnId } : {}),
      ...(item.retryOf ? { retryOf: item.retryOf } : {}),
      ...(objectives[0] ? { objectiveId: objectives[0].objectiveId, objectiveTitle: objectives[0].title } : {}),
      ...(target.machine ? { machine: target.machine } : {}),
      ...(target.kind === "taskforce"
        ? { targetKind: "taskforce" as const, taskforceId: target.taskforceId, taskforceName: target.alias, taskforceMemberIds: target.memberIds,
            ...(target.mentions.length ? { taskforceMentions: target.mentions } : {}), commodoreId: `taskforce:${target.taskforceId}`, commodoreAlias: target.alias }
        : { commodoreId: target.commodoreId, commodoreAlias: target.alias,
            ...(target.theater ? { theaterId: target.theater.theaterId, theaterLabel: target.theater.label } : {}) }),
    };
  };

  const announce = (delegation: AdmiralDelegation, turnId?: string) => {
    const summary = delegationHeadline(delegation.request, delegation.fields).slice(0, 200);
    store.updateDelegation(delegation.id, { transcriptSeq: deps.onTranscriptDelegation(delegation, summary, turnId) });
    deps.onDelegationChanged(delegation, { kind: "delegation_created", title: `Delegated to ${delegation.commodoreAlias}`, detail: summary });
    monitor.refresh(store.getDelegation(delegation.id)!, true);
  };

  /** 사령관 쪽에 남은 위임을 거둔다. 기록에 올라간 적이 없으면 거둘 것도 없다. */
  const withdraw = (item: AdmiralDelegation): MaybePromise<"queued" | "running" | "none" | "waiting"> => {
    if (item.targetKind === "taskforce") return "none";
    if (item.machine) return withdrawFar(item);
    if (item.commodoreMessageSeq === undefined) return "none";
    try { return commodores.recallDelegation?.(item.commodoreId, item.id, item.commodoreMessageSeq) ?? "none"; }
    catch (error) { deps.recordFailure?.("admiral_recall_failed", error); return "none"; }
  };

  /** 다른 머신에서 거둔다. 닿지 못했으면 원장에 적어 두고 다시 이어질 때 거둔다. */
  const withdrawFar = async (item: AdmiralDelegation): Promise<"queued" | "running" | "none" | "waiting"> => {
    store.markWithdraw(item.id, true);
    try {
      const outcome = await commodores.recallDelegation?.(item.commodoreId, item.id, item.commodoreMessageSeq) ?? "none";
      store.markWithdraw(item.id, false);
      return outcome;
    } catch (error) {
      if (error instanceof AdmiralRefusal && error.message === "machine_disconnected") return "waiting";
      deps.recordFailure?.("admiral_recall_failed", error);
      store.markWithdraw(item.id, false);
      return "none";
    }
  };

  /** 위임이 받는 쪽 기록에 올라갔다. 다시 맡긴 건이면 앞선 위임을 닫고, 사령관이 예약해 둔 재시도도 거둔다. */
  const delivered = (delegation: AdmiralDelegation, turnId?: string) => {
    const replaced = store.replaceRetried(delegation.id);
    for (const item of replaced) void withdraw(item);
    announce(delegation, turnId);
    if (replaced.length) deps.onTasksChanged();
  };

  /** 다른 머신으로 가는 중인 위임과, 닿지 못했으면 그 까닭. */
  const travelling = new Map<string, Promise<string | undefined>>();
  /**
   * 다른 머신에 보낸다. 답을 받기 전에 끊기면 `pending`인 채로 두고 다시 이어질 때 같은 번호로 다시 보낸다.
   * 받는 쪽이 번호로 가리므로 두 번 닿아도 한 번만 맡는다.
   */
  const sendFar = (row: AdmiralDelegation, dispatch: () => MaybePromise<DeliveredTo>, turnId?: string): void => {
    if (travelling.has(row.id)) return;
    travelling.set(row.id, (async () => {
      let sent: DeliveredTo;
      try { sent = await dispatch(); }
      catch (cause) {
        const error = safeErrorCode(cause, "dispatch_failed");
        if (cause instanceof FleetLinkLost || store.tracking(row.id).delivery !== "pending") return error;
        const failed = monitor.undelivered(row.id, error);
        if (failed) deps.onTranscriptDelegation(failed, delegationHeadline(failed.request, failed.fields).slice(0, 200), turnId);
        return error;
      }
      const item = store.getDelegation(row.id);
      if (!item) return undefined;
      // 가는 사이에 거뒀다.
      if (store.tracking(row.id).delivery !== "pending") { if (item.status === "cancelled") await withdraw(item); return undefined; }
      const confirmed = store.confirmDelivery(row.id, sent);
      try { if (confirmed) delivered(confirmed, turnId); }
      catch (error) { deps.recordFailure?.("admiral_post_dispatch_failed", error); }
      return undefined;
    })().finally(() => travelling.delete(row.id)));
  };

  /** 원장에 적어 둔 위임을 보낸다. 한 건이 실패해도 나머지는 나가고, 실패한 것은 원장에 이유와 함께 남는다. */
  const deliver = (rows: readonly AdmiralDelegation[], turnId?: string) => rows.map((row) => {
    let error: string | undefined;
    try {
      const target: Target = row.targetKind === "taskforce"
        ? { kind: "taskforce", taskforceId: row.taskforceId!, alias: row.commodoreAlias, memberIds: row.taskforceMemberIds ?? [], mentions: row.taskforceMentions ?? [] }
        : { kind: "commodore", commodoreId: row.commodoreId, alias: row.commodoreAlias };
      const dispatch = () => send({ target, request: row.request, objectives: row.objectives ?? [], images: forwardImages(store.tracking(row.id).attachmentIds ?? []) }, row.id);
      if (row.machine) sendFar(row, dispatch, turnId);
      else {
        const confirmed = store.confirmDelivery(row.id, dispatch() as DeliveredTo);
        if (confirmed) delivered(confirmed, turnId);
      }
    } catch (cause) {
      // 이미 받는 쪽 기록에 올라간 뒤의 오류는 전달 실패가 아니다.
      if (store.tracking(row.id).delivery !== "pending") deps.recordFailure?.("admiral_post_dispatch_failed", cause);
      else {
        error = safeErrorCode(cause, "dispatch_failed");
        const failed = monitor.undelivered(row.id, error);
        if (failed) deps.onTranscriptDelegation(failed, delegationHeadline(failed.request, failed.fields).slice(0, 200), turnId);
      }
    }
    const { status, commodoreId, taskforceId } = store.getDelegation(row.id) ?? row;
    return { delegationId: row.id, ...(taskforceId ? { taskforceId } : { commodoreId }), status, ...(error ? { error } : {}) };
  });

  /** 실으려던 배가 이미 떠났거나 거둬져 더는 승인할 수 없는 요청을 치운다. */
  const clearSpent = (taskId: string) => {
    const waiting = new Set(store.waves(taskId)?.upcoming.map((ship) => ship.id));
    for (const { id, task, delegations } of approvals.all()) {
      if ("id" in task && task.id === taskId && delegations.every(({ shipId }) => shipId && !waiting.has(shipId))) approvals.remove(id);
    }
  };

  /** 원장에 먼저 적고 보낸다. 배가 실렸으면 같은 쓰기에서 기다리는 진에서 빠진다. */
  const claim = (bundle: Bundle, ids: readonly string[], source: { readonly messageSeq?: number | undefined; readonly turnId?: string | undefined }, personImages: boolean, turnId?: string, claimed?: () => void): DelegateResult => {
    const { items, exclusion, taskId } = prepare(bundle, source.messageSeq, personImages);
    const rows = store.claimDelegations({
      target: { task: bundle.task }, exclusion,
      // 배끼리는 서로 다른 일이다. 같은 묶음 번호를 주어 뒤에 끝난 배가 앞 배를 대신한 것으로 보지 않게 한다.
      rows: items.map((item, index) => ({ ...rowOf(item, ids[index]!, item.shipId ? { ...source, turnId: taskId } : source), shipId: item.shipId })),
    });
    claimed?.();
    if (taskId) clearSpent(taskId);
    return { taskId: rows[0]!.taskId, delegations: deliver(rows, turnId) };
  };

  /** 바로 보내기. 한 건이 실패하면 그 자리에서 멈추고 어디까지 나갔는지 알린다. */
  const sendNow = (bundle: Bundle, turn: AdmiralTurn): DelegateResult => {
    const { items, exclusion, taskId, reopening } = prepare(bundle, turn.messageSeq, turn.kind === "person");
    let task = bundle.task;
    let resolvedTaskId = taskId;
    const delegated: { delegationId: string; commodoreId?: string; taskforceId?: string; status: AdmiralDelegation["status"]; postDispatchError?: string }[] = [];
    for (const [index, item] of items.entries()) {
      let sent: DeliveredTo | undefined;
      try {
        const id = randomUUID();
        sent = send(item, id, item.retryOf) as DeliveredTo;
        const delegation = store.createDelegation({ task, ...(index === 0 && exclusion ? { exclusion } : {}), ...rowOf(item, id, turn), ...sent });
        resolvedTaskId = delegation.taskId;
        task = { id: delegation.taskId };
        let postDispatchError: string | undefined;
        try {
          delivered(delegation, turn.turnId);
          if (index === 0 && (reopening || exclusion)) deps.onTasksChanged();
        } catch (error) { postDispatchError = safeErrorCode(error, "post_dispatch_failed"); }
        delegated.push({ delegationId: id, ...targetIds(item.target), status: delegation.status, ...(postDispatchError ? { postDispatchError } : {}) });
      } catch (error) {
        const code = safeErrorCode(error, sent ? "post_dispatch_failed" : "dispatch_failed");
        const notDispatched = items.slice(index + 1).map((rest, at) => ({ index: index + 1 + at, ...targetIds(rest.target) }));
        const failed = {
          index, ...targetIds(item.target), error: code,
          ...(sent ? { dispatched: true as const, ...("taskforceName" in sent ? { taskforceMessageSeq: sent.taskforceMessageSeq } : { commodoreMessageSeq: sent.commodoreMessageSeq }) } : {}),
        };
        if (!delegated.length && !sent) throw new AdmiralRefusal(code, { failed, notDispatched });
        throw new AdmiralRefusal("partial_dispatch_failure", { ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}), delegated, failed, notDispatched });
      }
    }
    return { taskId: resolvedTaskId!, delegations: delegated };
  };

  /** 이 요청이 들어갈 작전. 배 번호만 부르면 그 배를 기다리는 작전이고, 모두 다시 맡기는 건이면 원래 작전이다. */
  const taskOf = (input: Extract<DelegateInput, { readonly delegations: unknown }>): AdmiralDelegationTaskInput => {
    if (input.task) return input.task;
    const [first] = input.delegations;
    if (first?.shipId) {
      const owners = store.listTasks().filter((task) => task.archivedAt === undefined && task.upcoming?.some((ship) => ship.id === first.shipId));
      if (owners.length === 1) return { id: owners[0]!.id };
      throw new AdmiralRefusal(owners.length ? "ambiguous_task" : "ship_not_waiting", { operations: owners.map(({ id, title, upcoming }) => ({ operationId: id, title, waiting: upcoming!.map(waitingShip) })) });
    }
    const id = store.getDelegation(first?.retryOf ?? "")?.taskId;
    if (!id || input.delegations.some((draft) => !draft.retryOf || store.getDelegation(draft.retryOf)?.taskId !== id)) {
      throw new AdmiralRefusal("invalid_task");
    }
    return { id };
  };

  /**
   * 이 위임이 싣고 떠나는 배. 배 번호를 대지 않아도, 그 작전에서 자기 배가 기다리는 사령관에게 맡기면 그 배의 일로 본다.
   * 다른 작전에서 기다리는 배와 겹치면 어느 쪽인지 제독이 밝히게 한다.
   */
  const boarding = (drafts: readonly DelegationDraft[], taskId: string | undefined, kind: AdmiralTurn["kind"]): readonly (AdmiralPlanShip | undefined)[] => {
    const waiting = (taskId && store.waves(taskId)?.upcoming) || [];
    const taken = new Set(drafts.flatMap((draft) => draft.shipId ?? []));
    const loose = (draft: DelegationDraft) => !draft.shipId && !draft.separate && !draft.retryOf && !hasFollowUp(draft);
    return drafts.map((draft, index) => {
      if (draft.shipId) {
        const ship = waiting.find((row) => row.id === draft.shipId);
        if (!ship) throw new AdmiralRefusal("ship_not_waiting", { index, waiting: waiting.map(waitingShip) });
        return ship;
      }
      if (!loose(draft)) return undefined;
      const mine = waiting.filter((ship) => sameTarget(ship, draft));
      const wave = Math.min(...mine.map((ship) => ship.wave));
      const free = mine.filter((ship) => ship.wave === wave && !taken.has(ship.id));
      if (free.length > drafts.slice(index).filter((other) => loose(other) && sameTarget(other, draft)).length) {
        throw new AdmiralRefusal("which_ship", { index, waiting: free.map(waitingShip), ...shipChoices(taskId!, free[0]!.id) });
      }
      if (free.length) { taken.add(free[0]!.id); return free[0]; }
      if (mine.length || kind === "routine") return undefined;
      const elsewhere = store.listTasks().flatMap((task) => task.id === taskId || task.archivedAt !== undefined ? []
        : (task.upcoming ?? []).filter((ship) => sameTarget(ship, draft)).map((ship) => ({ operationId: task.id, title: task.title, ...waitingShip(ship) })));
      if (elsewhere.length) throw new AdmiralRefusal("ship_waiting", { index, waiting: elsewhere, ...shipChoices(elsewhere[0]!.operationId, elsewhere[0]!.shipId) });
      return undefined;
    });
  };

  /** 배에 실은 위임을 채운다. 일부 칸만 함께 오면 그 칸만 바꾸고 나머지는 배의 값을 쓴다. */
  const loaded = (
    draft: DelegationDraft,
    ship: LaunchedShip,
    taskId: string,
    turn: AdmiralTurn,
    index: number,
    violations: DraftViolation[],
  ): { readonly draft: ResolvedDraft; readonly approved: boolean } => {
    const { separate: _separate, retryOf: _retryOf, goal, context, personWords, constraints, followUp, ...rest } = draft;
    if (followUp !== undefined) {
      throw new AdmiralRefusal("follow_up_not_allowed", { index });
    }
    const target = rest.commodoreId || rest.taskforceId ? rest : { ...rest, commodoreId: ship.commodoreId, taskforceId: ship.taskforceId };
    const stays = sameTarget(target, ship);
    const theaterId = rest.theaterId ?? (stays ? ship.theaterId : undefined);
    const task = store.getTask(taskId)!;
    const waves = store.waves(taskId);
    // 갑판에서 나눈 말은 말한 사령관에게만 뜻이 있다.
    const base = shipOrder(stays ? ship : { ...ship, deck: "" }, { title: task.title, aim: task.description, due: waves?.due, win: waves?.win }, store.readState().language);
    const edited = hasBriefFields(draft);
    let fields = base.fields;
    let request = base.request;
    if (edited) {
      checkFieldLimits(draft, index, violations);
      const nextGoal = goal !== undefined ? goal.trim() : base.fields.goal;
      const nextContext = context !== undefined ? context.trim() : base.fields.context;
      if (!nextGoal || !nextContext) {
        const missing = [
          ...(!nextGoal ? ["goal"] : []),
          ...(!nextContext ? ["context"] : []),
        ];
        throw new AdmiralRefusal("delegation_fields_required", { index, missing });
      }
      const nextPersonWords = personWords !== undefined ? personWords.trim() || undefined : base.fields.personWords;
      const nextConstraints = constraints !== undefined ? constraints.trim() || undefined : base.fields.constraints;
      fields = {
        goal: nextGoal,
        context: nextContext,
        ...(nextPersonWords ? { personWords: nextPersonWords } : {}),
        ...(nextConstraints ? { constraints: nextConstraints } : {}),
      };
      request = formatDelegationBrief(fields, store.readState().language);
    }
    const planned = !edited && stays && theaterId === ship.theaterId && !rest.mentions?.length && !rest.objectiveIds?.length && !rest.attachmentIds?.length;
    return {
      draft: { ...target, theaterId, shipId: ship.id, request, fields },
      approved: planned && turn.kind === "person",
    };
  };

  /** 진행 중인 작전에서 이미 위임이 나간(제외·취소 아님) 같은 상대에게 덧붙이는 말인지 확인한다. */
  const canFollowUp = (draft: Pick<DelegationDraft, "commodoreId" | "taskforceId">, taskId: string | undefined): boolean => {
    if (!taskId) return false;
    const task = store.getTask(taskId);
    if (!task || !isTaskUnresolved(task)) return false;
    return store.listDelegations().some((item) =>
      item.taskId === taskId
      && item.excludedAt === undefined
      && item.status !== "cancelled"
      && sameTarget(item, draft),
    );
  };

  const buildBriefFields = (
    draft: DelegationDraft,
    index: number,
    violations: DraftViolation[],
  ): { readonly fields: AdmiralDelegationFields; readonly request: string } => {
    checkFieldLimits(draft, index, violations);
    const goal = draft.goal?.trim() ?? "";
    const context = draft.context?.trim() ?? "";
    const missing = [
      ...(!goal ? ["goal"] : []),
      ...(!context ? ["context"] : []),
    ];
    if (missing.length) throw new AdmiralRefusal("delegation_fields_required", { index, missing });
    const personWords = draft.personWords?.trim() || undefined;
    const constraints = draft.constraints?.trim() || undefined;
    const fields: AdmiralDelegationFields = {
      goal,
      context,
      ...(personWords ? { personWords } : {}),
      ...(constraints ? { constraints } : {}),
    };
    return { fields, request: formatDelegationBrief(fields, store.readState().language) };
  };

  /** 저장된 대상과 원문, 위임 칸, 또는 덧붙이는 한두 줄로 위임 항목을 완성한다. */
  const resolveOrder = (
    draft: DelegationDraft,
    taskId: string | undefined,
    index: number,
    violations: DraftViolation[],
  ): ResolvedDraft => {
    const { goal: _g, context: _c, personWords: _p, constraints: _k, followUp, separate: _sep, ...rest } = draft;
    const brief = hasBriefFields(draft);
    const extra = hasFollowUp(draft);
    if (brief && extra) throw new AdmiralRefusal("invalid_arguments", { index, reason: "followUp cannot be combined with goal/context/personWords/constraints" });

    if (draft.retryOf) {
      const previous = store.getDelegation(draft.retryOf);
      const { retryOf, ...other } = rest;
      if (!brief && !extra) {
        if (!previous || Object.values(other).some((value) => value !== undefined)) throw new AdmiralRefusal("invalid_retry", { index });
        if (previous.request.length === 2_000 && previous.request.endsWith("…")) throw new AdmiralRefusal("original_incomplete", { index });
        const { attachmentIds } = store.tracking(previous.id);
        return {
          retryOf,
          request: previous.request,
          ...(previous.fields ? { fields: previous.fields } : {}),
          ...(attachmentIds?.length ? { attachmentIds } : {}),
          ...(previous.targetKind === "taskforce"
            ? { taskforceId: previous.taskforceId, ...(previous.taskforceMentions ? { mentions: previous.taskforceMentions } : {}) }
            : { commodoreId: previous.commodoreId, ...(previous.theaterId ? { theaterId: previous.theaterId } : {}) }),
        };
      }
      const inheritedTarget = rest.commodoreId || rest.taskforceId || !previous
        ? rest
        : {
            ...rest,
            ...(previous.targetKind === "taskforce"
              ? { taskforceId: previous.taskforceId, ...(previous.taskforceMentions && !rest.mentions ? { mentions: previous.taskforceMentions } : {}) }
              : { commodoreId: previous.commodoreId, ...(previous.theaterId && !rest.theaterId ? { theaterId: previous.theaterId } : {}) }),
          };
      if (extra) {
        if (!previous) throw new AdmiralRefusal("invalid_retry", { index });
        if (previous.request.length === 2_000 && previous.request.endsWith("…")) throw new AdmiralRefusal("original_incomplete", { index });
        checkFieldLimits(draft, index, violations);
        const note = followUp!.trim();
        if (!note) throw new AdmiralRefusal("invalid_arguments", { index });
        const combined = `${previous.request}\n\n${note}`;
        if (combined.length > MAX_ADMIRAL_DELEGATION_REQUEST) {
          violations.push({ index, field: "followUp", length: combined.length, limit: MAX_ADMIRAL_DELEGATION_REQUEST });
        }
        const { attachmentIds } = store.tracking(previous.id);
        return {
          ...inheritedTarget,
          ...(!inheritedTarget.attachmentIds && attachmentIds?.length ? { attachmentIds } : {}),
          request: combined,
        };
      }
      const { fields, request } = buildBriefFields(draft, index, violations);
      return { ...inheritedTarget, request, fields };
    }

    if (extra) {
      checkFieldLimits(draft, index, violations);
      const note = followUp!.trim();
      if (!note) throw new AdmiralRefusal("invalid_arguments", { index });
      if (!canFollowUp(draft, taskId)) throw new AdmiralRefusal("follow_up_not_allowed", { index });
      return { ...rest, request: note };
    }

    const { fields, request } = buildBriefFields(draft, index, violations);
    return { ...rest, request, fields };
  };

  /** 실패하거나 취소되거나 막힌 채 멈춘 뒤에 온 사람 말로 그대로 다시 맡기는 건이면 이미 받은 승인을 그대로 쓴다. */
  const alreadyApproved = (draft: DelegationDraft, turn: AdmiralTurn): boolean => {
    if (hasBriefFields(draft) || hasFollowUp(draft) || !draft.retryOf || turn.kind !== "person") return false;
    const previous = store.getDelegation(draft.retryOf);
    const message = store.personMessage(turn.messageSeq);
    if (!previous || !message || !(previous.status === "failed" || previous.status === "cancelled" || store.safeToResend(previous.id))) return false;
    const { stoppedSeq } = store.tracking(previous.id);
    return stoppedSeq !== undefined ? message.seq > stoppedSeq : message.at > previous.updatedAt;
  };

  /**
   * 사람이 이미 맡긴 일의 방향을 바꾸는 말이면 다시 승인받지 않는다. 뜻은 제독이 판단하고, 서버는 사람 말로 시작한 턴에서
   * 같은 작전의 끝나지 않은 같은 상대에게 가는지만 확인한다. 그 상대에게 갈 요청이 승인을 기다리면 두 번 나가지 않게 함께 묻는다.
   */
  const steered = (draft: DelegationDraft, taskId: string | undefined, turn: AdmiralTurn): AdmiralDelegation | undefined => {
    if (turn.kind !== "person" || !taskId || draft.retryOf) return undefined;
    if (approvals.all().some(({ task, delegations }) => "id" in task && task.id === taskId && delegations.some((row) => sameTarget(row, draft)))) return undefined;
    // 방에 나중에 들어온 사령관은 처음에 맡긴 상대가 아니다.
    const room = draft.taskforceId ? commodores.listTaskforces?.().find((row) => row.taskforceId === draft.taskforceId) : undefined;
    const recipients = draft.mentions?.length ? draft.mentions : room?.members.map((member) => member.commodoreId) ?? [];
    return store.listDelegations().findLast((item) => {
      const approved = item.taskforceMentions?.length ? item.taskforceMentions : item.taskforceMemberIds ?? [];
      return item.taskId === taskId && isDelegationActive(item) && sameTarget(item, draft)
        && (!draft.theaterId || draft.theaterId === item.theaterId)
        && (!draft.taskforceId || recipients.every((id) => approved.includes(id)));
    });
  };

  const hold = (bundle: Bundle, turn: AdmiralTurn): DelegateResult => {
    const { items, taskId } = prepare(bundle, turn.messageSeq, turn.kind === "person");
    const task = taskId ? store.getTask(taskId)! : normalizeTaskMetadata(bundle.task as Parameters<typeof normalizeTaskMetadata>[0])!;
    const id = `ap_${randomUUID()}`;
    // 요청 뒤에 온 사람 말로 새로 청하면 앞 요청을 고쳐 쓰는 것일 수 있다. 받는 이나 작전까지 바꿀 수 있으므로 견주지 않는다.
    // 별개의 일이었으면 턴이 끝날 때 돌아온다. 한 말에서 나온 요청끼리는 서로 다른 일이라 함께 보인다.
    const { messageSeq } = turn;
    const replacing = turn.kind === "person" && messageSeq !== undefined
      ? approvals.all().filter((old) => old.afterSeq < messageSeq && !approvals.pending(old.id)).map((old) => old.id) : [];
    approvals.add({
      id, at: deps.now(), afterSeq: store.transcriptSeq(),
      ...(turn.kind === "person" && turn.messageSeq !== undefined ? { messageSeq: turn.messageSeq } : {}),
      ...(turn.turnId ? { turnId: turn.turnId } : {}),
      ...structuredClone({ task: bundle.task, delegations: bundle.delegations }) as Pick<HeldApproval, "task" | "delegations">,
      ...(bundle.excludeIds ? { excludeIds: [...bundle.excludeIds] } : {}),
      delegationIds: items.map(() => randomUUID()),
      shown: { title: task.title, description: task.description, emoji: task.emoji, aliases: items.map((item) => item.target.alias) },
    }, replacing);
    return { approvalId: id, status: "awaiting_approval" };
  };

  /** 저장한 내용 그대로 한 번만 보낸다. 대상이 사라졌으면 아무것도 보내지 않고 요청을 남긴다. */
  const approve = (approvalId: string, turnId?: string): DelegateResult => {
    const held = approvals.ready(approvalId);
    const sent = claim(held, held.delegationIds, held, true, turnId, () => approvals.remove(approvalId));
    deps.onTasksChanged();
    return sent;
  };

  /** 거절한 요청을 치운다. 카드와 말이 같은 길을 지난다. 그 배를 기다리던 진은 편성대로 이어진다. */
  const decline = (approvalId: string): void => {
    approvals.remove(approvals.get(approvalId).id);
    settleWaves();
  };

  /** 한 진을 위임 줄로 옮긴다. 대상이 사라진 배도 줄로 남겨 전달 실패로 보이게 한다. */
  const shipRows = (ships: readonly AdmiralPlanShip[], operation: { readonly title: string; readonly aim: string; readonly due?: string | undefined; readonly win?: string | undefined }, source: { readonly messageSeq?: number | undefined; readonly turnId: string }) => {
    const { language } = store.readState();
    return ships.map((ship) => {
      let target: Target;
      try { target = resolveTarget({ commodoreId: ship.commodoreId, taskforceId: ship.taskforceId, theaterId: ship.theaterId }); }
      catch {
        target = ship.taskforceId ? { kind: "taskforce", taskforceId: ship.taskforceId, alias: "TaskForce", memberIds: [], mentions: [] }
          : { kind: "commodore", commodoreId: ship.commodoreId!, alias: "Commodore" };
      }
      const { fields, request } = shipOrder(ship, operation, language);
      return { ...rowOf({ target, request, fields, attachmentIds: [], objectives: [] }, randomUUID(), source), shipId: ship.id };
    });
  };

  /** 다음 진 하나를 편성 그대로 보낸다. 저절로, 단추로, 말로 보내는 것이 모두 이 길이다. */
  const sendWave = (taskId: string, turn?: AdmiralTurn): DelegateResult => {
    const waves = store.waves(taskId);
    const task = store.getTask(taskId);
    if (!waves || !task) throw new AdmiralRefusal("no_waiting_wave");
    const rows = store.claimDelegations({
      target: { wave: taskId },
      rows: shipRows(waves.next, { title: task.title, aim: task.description, due: waves.due, win: waves.win },
        { messageSeq: turn?.messageSeq ?? task.sourceMessageSeqs.at(-1), turnId: taskId }),
    });
    clearSpent(taskId);
    const delegations = deliver(rows, turn?.turnId);
    deps.onTasksChanged();
    return { taskId, delegations, ships: waves.next.map(waitingShip) };
  };

  /** 사람이 이 진의 배를 고쳐 보내려는 참이면 옛 편성으로 먼저 떠나지 않는다. 승인하거나 거절하면 이어진다. */
  const beingRevised = (taskId: string): boolean => {
    const next = new Set(store.waves(taskId)?.next.map((ship) => ship.id));
    return approvals.all().some(({ task, delegations }) => "id" in task && task.id === taskId && delegations.some(({ shipId }) => shipId && next.has(shipId)));
  };

  /** 앞 진이 모두 끝난 작전의 다음 진을 보낸다. 원장만 보고 정하므로 언제 몇 번을 불러도 된다. */
  const settleWaves = () => {
    if (!deps.active()) return;
    for (const { id, upcoming } of store.listTasks()) {
      if (!upcoming || store.waves(id)?.state !== "ready" || beingRevised(id)) continue;
      try { sendWave(id); }
      catch (error) { deps.recordFailure?.("admiral_wave_failed", error); }
    }
  };

  return {
    scopeChange,
    settleWaves,
    delegate(input: DelegateInput): DelegateResult {
      if (deps.stopping()) throw new AdmiralRefusal("admiral_stopping");
      const turn = deps.turn();
      // 입안 중인 작전은 사람의 개시로만 떠난다.
      if (turn.planId) throw new AdmiralRefusal("plan_turn");
      // 카드로 시작한 턴은 그 답 하나만 처리한다. 다른 카드나 새 위임으로 바꿀 수 없다.
      if (turn.reply && (!("approvalId" in input) || turn.reply.approvalId !== input.approvalId
        || turn.reply.drop !== !!input.drop || approvals.pending(input.approvalId) !== turn.reply)) throw new AdmiralRefusal("approval_mismatch");
      if ("approvalId" in input) {
        const held = approvals.get(input.approvalId);
        if (turn.kind !== "person" || !turn.messageSeq || turn.messageSeq <= held.afterSeq) throw new AdmiralRefusal("person_reply_required");
        if (!turn.reply && !approvals.canAnswerInChat(held.id, turn.messageSeq)) throw new AdmiralRefusal("approval_superseded");
        if (!input.drop) return approve(held.id, turn.turnId);
        decline(held.id);
        return { approvalId: held.id, status: "dropped" };
      }
      const task = taskOf(input);
      const taskId = isExistingTaskRef(task) ? task.id : undefined;
      // 이름으로 부른 상대는 여기서 번호가 된다. 뒤의 견주기와 승인, 원장은 번호만 본다.
      const drafts = input.delegations.map((draft, index) => {
        try { return { ...deps.crew.target(draft), ...(draft.mentions ? { mentions: draft.mentions.map(deps.crew.commodore) } : {}) }; }
        catch (error) { throw error instanceof AdmiralRefusal ? new AdmiralRefusal(error.message, { index, ...error.details }) : error; }
      });
      const aboard = boarding(drafts, taskId, turn.kind);
      const violations: DraftViolation[] = [];
      const items = drafts.map((draft, index) => {
        const ship = aboard[index];
        if (ship) return loaded(draft, ship, taskId!, turn, index, violations);
        const current = steered(draft, taskId, turn);
        // 시어터를 말하지 않았으면 하던 곳에서 잇는다. 비워 두면 그 사령관의 첫 시어터로 바뀐다.
        const nextDraft = current?.theaterId && !draft.theaterId ? { ...draft, theaterId: current.theaterId } : draft;
        return { draft: resolveOrder(nextDraft, taskId, index, violations), approved: !!current || alreadyApproved(draft, turn) };
      });
      if (violations.length) throw new AdmiralRefusal("delegation_text_too_long", { violations });
      const bundle: Bundle = { task, delegations: items.map((item) => item.draft), ...(input.excludeIds ? { excludeIds: input.excludeIds } : {}) };
      const ships = aboard.flatMap((ship) => ship ? [waitingShip(ship)] : []);
      const direct = store.readState().command === "full" || turn.kind === "routine"
        // 배를 그대로 보내거나 하던 일에 이으면서 "그건 됐어"라고 한 일을 함께 빼는 것은 새 위임이 아니다.
        || (items.every((item) => item.approved) && (!input.excludeIds || !drafts.some((draft) => draft.retryOf)));
      if (!direct) return { ...hold(bundle, turn), ...(ships.length ? { ships } : {}) };
      // 다른 머신에는 원장에 먼저 적은 것만 보낸다. 가는 길에 끊겨도 겹치거나 사라지지 않는다.
      const far = (draft: ResolvedDraft) => draft.taskforceId
        ? commodores.listTaskforces?.().some((row) => row.taskforceId === draft.taskforceId && row.machine)
        : commodores.listCommodores().some((row) => row.commodoreId === draft.commodoreId && row.machine);
      if (!ships.length && !(commodores.fleet?.machines().length && bundle.delegations.some(far))) return sendNow(bundle, turn);
      const sent = claim(bundle, items.map(() => randomUUID()), turn, turn.kind === "person", turn.turnId);
      deps.onTasksChanged();
      return { ...sent, ...(ships.length ? { ships } : {}) };
    },
    /** 다른 머신이 받았는지까지 담은 결과. 이 콘솔에만 맡겼으면 기다리지 않는다. */
    async arrived(result: DelegateResult): Promise<DelegateResult> {
      if (!("delegations" in result)) return result;
      const errors = new Map<string, string>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(result.delegations.map(async ({ delegationId }) => { const error = await travelling.get(delegationId); if (error) errors.set(delegationId, error); })),
        new Promise((resolve) => { timer = setTimeout(resolve, ARRIVAL_WAIT_MS); timer.unref?.(); }),
      ]);
      clearTimeout(timer);
      return { ...result, delegations: result.delegations.map((row) => {
        const { status = row.status } = store.getDelegation(row.delegationId) ?? {};
        const error = errors.get(row.delegationId) ?? row.error;
        const { machine } = store.getDelegation(row.delegationId) ?? {};
        // 닿았는지 모르는 채 기다리는 위임을 새로 보내면 일이 겹친다.
        const unconfirmed = error === "machine_disconnected" && machine && store.tracking(row.delegationId).delivery === "pending"
          ? { machine: machineLabel(machine), next: "Report the disconnect now. Delivery unconfirmed. Fleet retries on reconnect. Do not resend." } : {};
        return { ...row, status, ...(error ? { error } : {}), ...unconfirmed };
      }) };
    },
    /** 사람 말로 다음 진을 보낸다. 앞 진이 아직 답을 기다리거나 일하는 중이어도 되고, 그 위임은 그대로 이어진다. */
    sendNextWave(taskId: string): DelegateResult {
      if (!store.getTask(taskId)) throw new AdmiralRefusal("unknown_task");
      return sendWave(taskId, deps.turn());
    },
    /** 이미 사라진 대상 등은 기존 API에서 바로 알린다. 실제 전송 때도 다시 확인한다. */
    checkApproval(approvalId: string, approve: boolean): HeldApproval {
      const held = approvals.ready(approvalId);
      if (approve) prepare(held, held.messageSeq, true);
      return held;
    },
    /** 사람의 개시. 그 순간의 편성으로 1진을 보내고, 두 번 눌러도 한 번만 떠난다. */
    launch({ planId, rev }: { readonly planId: string; readonly rev: number }): { readonly taskId: string } {
      const taskId = launchedTaskId(planId);
      const plan = plans.read();
      if (plan?.id !== planId) {
        if (store.getTask(taskId)) return { taskId };
        throw new AdmiralRefusal("unknown_plan");
      }
      if (plan.rev !== rev) throw new AdmiralRefusal("plan_changed", { rev: plan.rev });
      if (!plan.ships.some((ship) => ship.wave === 1)) throw new AdmiralRefusal("plan_empty");
      const open = plan.ships.find((ship) => ship.goalOpen);
      if (open) throw new AdmiralRefusal("plan_goal_open", { shipId: open.id });
      const { language } = store.readState();
      const told = new Set<string>();
      const ships = plan.ships.map((ship): LaunchedShip => {
        const { commodoreId } = ship;
        if (!commodoreId || told.has(commodoreId) || commodores.recallsDeck?.(commodoreId, planId)) return ship;
        const deck = deckRecall(plan, commodoreId, language);
        // 일이 여럿이어도 한 번만 싣는다. 편성은 떠나는 순서와 다를 수 있어 가장 먼저 떠나는 배를 고른다.
        if (!deck || plan.ships.some((other) => other.commodoreId === commodoreId && other.wave < ship.wave)) return ship;
        told.add(commodoreId);
        return { ...ship, deck };
      });
      const first = ships.filter((ship) => ship.wave === 1);
      const messageSeqs = plans.messageSeqs().filter((seq) => store.personMessage(seq));
      const title = plan.name || plan.aim || first[0]!.goal;
      const aim = plan.aim || title;
      const rows = store.claimDelegations({
        target: { launch: {
          id: taskId, title, description: aim, emoji: LAUNCH_EMOJI, due: plan.due, win: plan.win, sourceMessageSeqs: messageSeqs,
          ships,
        } },
        rows: shipRows(first, { title, aim, due: plan.due, win: plan.win }, { messageSeq: messageSeqs.at(-1), turnId: taskId }),
      });
      plans.close(planId);
      deps.onPlanClosed(planId);
      deliver(rows);
      deps.onTasksChanged();
      return { taskId };
    },
    /** 막힌 다음 진을 사람이 보낸다. */
    advance(taskId: string): void {
      if (!store.getTask(taskId)) throw new AdmiralRefusal("unknown_task");
      const waves = store.waves(taskId);
      if (waves?.state !== "held" || beingRevised(taskId)) throw new AdmiralRefusal("operation_not_held");
      sendWave(taskId);
    },
    recall(taskId: string): MaybePromise<AdmiralRecallResult> {
      const before = new Map(store.listDelegations().map((item) => [item.id, store.tracking(item.id).delivery]));
      const recalled = store.recallTask(taskId);
      let cancelled = 0;
      let stopped = 0;
      const posted = new Set<string>();
      const disconnected = new Set<string>();
      const far: Promise<void>[] = [];
      const objectives = new Map<string, AdmiralCommodoreObjectiveSummary>();
      for (const item of recalled) {
        for (const row of item.objectives ?? []) if (row.status === "open" && !row.archived) objectives.set(row.objectiveId, row);
        // 다른 머신으로 가던 것은 이미 닿았을 수 있다.
        if (before.get(item.id) && !(item.machine && before.get(item.id) === "pending")) continue;
        if (item.targetKind === "taskforce") { posted.add(item.taskforceName ?? item.commodoreAlias); continue; }
        const count = (outcome: Awaited<ReturnType<typeof withdraw>>) => {
          if (outcome === "queued") cancelled += 1;
          else if (outcome === "running") stopped += 1;
          else if (outcome === "waiting") disconnected.add(machineLabel(item.machine!));
        };
        const outcome = withdraw(item);
        if (outcome instanceof Promise) far.push(outcome.then(count));
        else count(outcome);
      }
      clearSpent(taskId);
      deps.onTasksChanged();
      const result = (): AdmiralRecallResult => ({ cancelled, stopped, posted: [...posted], objectives: [...objectives.values()], ...(disconnected.size ? { disconnected: [...disconnected] } : {}) });
      return far.length ? Promise.all(far).then(result) : result();
    },
    /**
     * 지난 실행이 적어 두기만 한 것을 잇는다. 받는 쪽 기록에 위임 번호가 있으면 이미 나간 것이고, 없으면 지금 보낸다.
     */
    resume(pauseUndelivered = false): void {
      for (const held of approvals.all()) if (held.delegationIds.some((id) => store.getDelegation(id))) approvals.remove(held.id);
      const plan = plans.read();
      if (plan && store.getTask(launchedTaskId(plan.id))) plans.close(plan.id);
      const pending = store.listDelegations().filter((item) => store.tracking(item.id).delivery === "pending");
      for (const item of pending) {
        // 다른 머신의 것은 이어질 때 `rejoin`이 잇는다.
        if (item.machine) continue;
        const { taskforceId, taskforceName, taskforceMemberIds, commodoreId, commodoreAlias } = item;
        const seq = commodores.deliveredSeq?.(taskforceId ? { taskforceId } : { commodoreId }, item.id) ?? null;
        if (seq === null) {
          if (pauseUndelivered) monitor.undelivered(item.id, "admiral_delivery_paused");
          else deliver([item]);
          continue;
        }
        const confirmed = store.confirmDelivery(item.id, taskforceId
          ? { taskforceName: taskforceName ?? commodoreAlias, taskforceMemberIds: taskforceMemberIds ?? [], taskforceMessageSeq: seq }
          : { commodoreAlias, commodoreMessageSeq: seq });
        if (confirmed) delivered(confirmed);
      }
      settleWaves();
    },
    /** 함대에서 뺀 머신으로 가던 위임은 더 갈 곳이 없다. */
    abandonLost(): void {
      const known = new Set(commodores.fleet?.machines().map((machine) => machine.id));
      for (const item of store.listDelegations()) {
        if (!item.machine || known.has(item.machine.id)) continue;
        if (store.tracking(item.id).delivery === "pending" && !travelling.has(item.id)) monitor.undelivered(item.id, "commodore_unavailable");
      }
    },
    /** 머신이 다시 이어졌다. 닿았는지 몰랐던 위임을 같은 번호로 다시 보내고, 알리지 못한 회수를 알린다. */
    rejoin(machineId: string): void {
      for (const item of store.listDelegations()) {
        if (item.machine?.id !== machineId) continue;
        const { delivery, withdraw: waiting } = store.tracking(item.id);
        if (delivery === "pending") deliver([item]);
        else if (waiting) void withdraw(item);
      }
    },
  };
}

export type Operations = ReturnType<typeof createOperations>;
