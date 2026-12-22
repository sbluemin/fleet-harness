import { randomUUID } from "node:crypto";
import {
  isTaskVisibleByDefault,
  MAX_ADMIRAL_DELEGATIONS,
  type AdmiralCommodoreObjectiveSummary,
  type AdmiralDelegation,
  type AdmiralPlanShip,
  type AdmiralRecallResult,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import { imageByteLength } from "../../execution/host/agent/resident-attachments.js";
import type { ApprovalLedger, HeldApproval } from "./approvals.js";
import { linkedIds, objectiveSummary, type DelegationMonitor } from "./delegations.js";
import { isClearedDelegation, isClearedTask } from "./memory-search.js";
import type { PlanLedger } from "./plan.js";
import type { AdmiralCommodorePort, AdmiralForwardImage, AdmiralObjectivesPort } from "./ports.js";
import { AdmiralRefusal } from "./refusal.js";
import type { AdmiralStore, CreateAdmiralDelegationInput, DeliveredTo, ScopeExclusion } from "./store.js";
import { isDelegationHistory, isExistingTaskRef, normalizeTaskMetadata, type AdmiralDelegationTaskInput } from "./tasks.js";

/** 지금 도는 제독 턴. 도는 턴이 없으면 `kind`가 null이다. */
export interface AdmiralTurn {
  readonly kind: "person" | "routine" | "answer" | "report" | null;
  readonly turnId?: string | undefined;
  /** 이 턴이 읽은 마지막 사람 메시지. */
  readonly messageSeq?: number | undefined;
  /** 입안 무대의 턴이면 그 입안. */
  readonly planId?: string | undefined;
}

export interface DelegationDraft {
  readonly commodoreId?: string | undefined;
  readonly taskforceId?: string | undefined;
  readonly mentions?: readonly string[] | undefined;
  readonly retryOf?: string | undefined;
  /** `retryOf`만 있고 이것이 없으면 저장된 대상과 원문을 그대로 다시 맡긴다. */
  readonly request?: string | undefined;
  readonly theaterId?: string | undefined;
  readonly objectiveIds?: readonly string[] | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
}

export type DelegateInput =
  | { readonly approvalId: string; /** 사람이 거절했다. 보내지 않고 치운다. */ readonly drop?: boolean | undefined }
  | {
      /** 모두 그대로 다시 맡기는 건이면 생략할 수 있다. */
      readonly task?: AdmiralDelegationTaskInput | undefined;
      readonly excludeIds?: readonly string[] | undefined;
      readonly delegations: readonly DelegationDraft[];
    };

export type DelegateResult =
  | { readonly taskId: string; readonly delegations: readonly { readonly delegationId: string; readonly commodoreId?: string; readonly taskforceId?: string; readonly status: AdmiralDelegation["status"]; readonly error?: string; readonly postDispatchError?: string }[] }
  | { readonly approvalId: string; readonly status: "awaiting_approval" | "dropped" };

export interface OperationsDeps {
  readonly store: AdmiralStore;
  readonly plans: PlanLedger;
  readonly approvals: ApprovalLedger;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly monitor: DelegationMonitor;
  readonly turn: () => AdmiralTurn;
  readonly stopping: () => boolean;
  /** 제독이 켜져 있고 조립이 끝났다. */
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

type Target =
  | { readonly kind: "commodore"; readonly commodoreId: string; readonly alias: string; readonly theater?: { readonly theaterId: string; readonly label: string } | undefined }
  | { readonly kind: "taskforce"; readonly taskforceId: string; readonly alias: string; readonly memberIds: readonly string[]; readonly mentions: readonly string[] };

interface PreparedDelegation {
  readonly target: Target;
  readonly retryOf?: string | undefined;
  readonly request: string;
  readonly attachmentIds: readonly string[];
  readonly images: readonly AdmiralForwardImage[];
  readonly objectives: readonly AdmiralCommodoreObjectiveSummary[];
}

const targetIds = (target: Target) => target.kind === "taskforce" ? { taskforceId: target.taskforceId } : { commodoreId: target.commodoreId };

/** 배 한 척의 위임 글. 사령관이 혼자 읽고 시작할 수 있을 만큼만 담는다. */
function shipRequest(ship: AdmiralPlanShip, operation: { readonly title: string; readonly aim: string; readonly due?: string | undefined }, language: "en" | "ko"): string {
  const ko = language === "ko";
  return [
    ship.goal,
    ...ship.items.map((item) => `- ${item}`),
    ...(ship.fallback ? [`${ko ? "막히면" : "If blocked"}: ${ship.fallback}`] : []),
    `${ko ? "작전" : "Operation"}: ${[operation.title, operation.aim !== operation.title ? operation.aim : ""].filter(Boolean).join(" — ")}`,
    ...(operation.due ? [`${ko ? "기한" : "Due"}: ${operation.due}`] : []),
  ].join("\n");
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
      return { kind: "taskforce", taskforceId: room.taskforceId, alias: room.name, memberIds, mentions };
    }
    if (draft.mentions?.length) throw new AdmiralRefusal("invalid_arguments");
    const row = commodores.listCommodores().find((candidate) => candidate.commodoreId === draft.commodoreId);
    if (!row) throw new AdmiralRefusal("unknown_commodore");
    const theater = draft.theaterId ? row.theaters.find((candidate) => candidate.theaterId === draft.theaterId) : row.theaters[0];
    if (draft.theaterId && !theater) throw new AdmiralRefusal("unknown_theater");
    return { kind: "commodore", commodoreId: row.commodoreId, alias: row.label, theater };
  };

  interface Bundle {
    readonly task: AdmiralDelegationTaskInput;
    readonly excludeIds?: readonly string[] | undefined;
    readonly delegations: readonly (DelegationDraft & { readonly request: string })[];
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
        return { target, retryOf: draft.retryOf, request: draft.request, attachmentIds, images: forwardImages(attachmentIds), objectives };
      } catch (error) {
        if (!(error instanceof AdmiralRefusal)) throw error;
        const { commodoreId, taskforceId } = draft;
        throw new AdmiralRefusal(error.message, { index, ...(commodoreId ? { commodoreId } : {}), ...(taskforceId ? { taskforceId } : {}), ...error.details });
      }
    });
    return { items, exclusion, taskId, reopening: !!existing && !isTaskVisibleByDefault(existing, deps.now()) };
  };

  const send = (item: Pick<PreparedDelegation, "target" | "request" | "images" | "objectives">, id: string): DeliveredTo => {
    const request = item.objectives.length
      ? item.request + "\nLinked Objectives: " + item.objectives.map((row) => row.objectiveId).join(", ")
      : item.request;
    if (item.target.kind === "taskforce") {
      if (!commodores.dispatchToTaskforce) throw new AdmiralRefusal("taskforce_unavailable");
      const sent = commodores.dispatchToTaskforce(item.target.taskforceId, request, id, item.target.mentions, item.images);
      return { taskforceName: sent.taskforceName, taskforceMemberIds: sent.memberIds, taskforceMessageSeq: sent.seq };
    }
    const sent = commodores.dispatchToCommodore(item.target.commodoreId, request, id, item.images);
    return { commodoreAlias: sent.commodoreAlias, commodoreMessageSeq: sent.seq };
  };

  const rowOf = (item: Omit<PreparedDelegation, "images">, id: string, source: { readonly messageSeq?: number | undefined; readonly turnId?: string | undefined }): Omit<CreateAdmiralDelegationInput, "task"> & { readonly id: string } => {
    const { target, objectives } = item;
    const messageSeq = store.personMessage(source.messageSeq)?.seq;
    return {
      id, request: item.request, status: "queued", objectives, attachmentIds: item.attachmentIds,
      ...(messageSeq !== undefined ? { sourceMessageSeq: messageSeq } : {}),
      ...(source.turnId ? { sourceTurnId: source.turnId } : {}),
      ...(item.retryOf ? { retryOf: item.retryOf } : {}),
      ...(objectives[0] ? { objectiveId: objectives[0].objectiveId, objectiveTitle: objectives[0].title } : {}),
      ...(target.kind === "taskforce"
        ? { targetKind: "taskforce" as const, taskforceId: target.taskforceId, taskforceName: target.alias, taskforceMemberIds: target.memberIds,
            ...(target.mentions.length ? { taskforceMentions: target.mentions } : {}), commodoreId: `taskforce:${target.taskforceId}`, commodoreAlias: target.alias }
        : { commodoreId: target.commodoreId, commodoreAlias: target.alias,
            ...(target.theater ? { theaterId: target.theater.theaterId, theaterLabel: target.theater.label } : {}) }),
    };
  };

  const announce = (delegation: AdmiralDelegation, turnId?: string) => {
    const summary = delegation.request.slice(0, 200);
    store.updateDelegation(delegation.id, { transcriptSeq: deps.onTranscriptDelegation(delegation, summary, turnId) });
    deps.onDelegationChanged(delegation, { kind: "delegation_created", title: `Delegated to ${delegation.commodoreAlias}`, detail: summary });
    monitor.refresh(store.getDelegation(delegation.id)!, true);
  };

  /** 사령관 쪽에 남은 위임을 거둔다. 기록에 올라간 적이 없으면 거둘 것도 없다. */
  const withdraw = (item: AdmiralDelegation): "queued" | "running" | "none" => {
    if (item.targetKind === "taskforce" || item.commodoreMessageSeq === undefined) return "none";
    try { return commodores.recallDelegation?.(item.commodoreId, item.id, item.commodoreMessageSeq) ?? "none"; }
    catch (error) { deps.recordFailure?.("admiral_recall_failed", error); return "none"; }
  };

  /** 위임이 받는 쪽 기록에 올라갔다. 다시 맡긴 건이면 앞선 위임을 닫고, 사령관이 예약해 둔 재시도도 거둔다. */
  const delivered = (delegation: AdmiralDelegation, turnId?: string) => {
    const replaced = store.replaceRetried(delegation.id);
    for (const item of replaced) withdraw(item);
    announce(delegation, turnId);
    if (replaced.length) deps.onTasksChanged();
  };

  /** 원장에 적어 둔 위임을 보낸다. 한 건이 실패해도 나머지는 나가고, 실패한 것은 원장에 이유와 함께 남는다. */
  const deliver = (rows: readonly AdmiralDelegation[], turnId?: string) => rows.map((row) => {
    let error: string | undefined;
    try {
      const target: Target = row.targetKind === "taskforce"
        ? { kind: "taskforce", taskforceId: row.taskforceId!, alias: row.commodoreAlias, memberIds: row.taskforceMemberIds ?? [], mentions: row.taskforceMentions ?? [] }
        : { kind: "commodore", commodoreId: row.commodoreId, alias: row.commodoreAlias };
      const sent = send({ target, request: row.request, objectives: row.objectives ?? [], images: forwardImages(store.tracking(row.id).attachmentIds ?? []) }, row.id);
      const confirmed = store.confirmDelivery(row.id, sent);
      if (confirmed) delivered(confirmed, turnId);
    } catch (cause) {
      // 이미 받는 쪽 기록에 올라간 뒤의 오류는 전달 실패가 아니다.
      if (store.tracking(row.id).delivery !== "pending") deps.recordFailure?.("admiral_post_dispatch_failed", cause);
      else {
        error = safeErrorCode(cause, "dispatch_failed");
        const failed = monitor.undelivered(row.id, error);
        if (failed) deps.onTranscriptDelegation(failed, failed.request.slice(0, 200), turnId);
      }
    }
    const { status, commodoreId, taskforceId } = store.getDelegation(row.id) ?? row;
    return { delegationId: row.id, ...(taskforceId ? { taskforceId } : { commodoreId }), status, ...(error ? { error } : {}) };
  });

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
        sent = send(item, id);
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

  /** 저장된 대상과 원문으로 채운다. 원문이나 이미지를 온전히 되살릴 수 없으면 바뀐 위임을 조용히 보내지 않고 거절한다. */
  const verbatim = (draft: DelegationDraft, index: number): DelegationDraft & { readonly request: string } => {
    if (draft.request !== undefined) return { ...draft, request: draft.request };
    const previous = draft.retryOf ? store.getDelegation(draft.retryOf) : null;
    const { retryOf, request: _request, ...rest } = draft;
    // 무엇이 빠졌는지 이름으로 알린다. 그러지 않으면 스키마를 읽지 않는 모델이 항목 이름을 하나씩 찍어 본다.
    if (!retryOf) throw new AdmiralRefusal("request_required", { index });
    if (!previous || Object.values(rest).some((value) => value !== undefined)) throw new AdmiralRefusal("invalid_retry", { index });
    if (previous.request.length === 2_000 && previous.request.endsWith("…")) throw new AdmiralRefusal("original_incomplete", { index });
    const { attachmentIds } = store.tracking(previous.id);
    return {
      retryOf, request: previous.request, ...(attachmentIds?.length ? { attachmentIds } : {}),
      ...(previous.targetKind === "taskforce"
        ? { taskforceId: previous.taskforceId, ...(previous.taskforceMentions ? { mentions: previous.taskforceMentions } : {}) }
        : { commodoreId: previous.commodoreId, ...(previous.theaterId ? { theaterId: previous.theaterId } : {}) }),
    };
  };

  /** 실패하거나 취소된 뒤에 온 사람 말로 그대로 다시 맡기는 건이면 이미 받은 승인을 그대로 쓴다. */
  const alreadyApproved = (draft: DelegationDraft, turn: AdmiralTurn): boolean => {
    if (draft.request !== undefined || turn.kind !== "person") return false;
    const previous = store.getDelegation(draft.retryOf!);
    const message = store.personMessage(turn.messageSeq);
    if (!previous || !message || (previous.status !== "failed" && previous.status !== "cancelled")) return false;
    const { stoppedSeq } = store.tracking(previous.id);
    return stoppedSeq !== undefined ? message.seq > stoppedSeq : message.at > previous.updatedAt;
  };

  const hold = (bundle: Bundle, turn: AdmiralTurn): DelegateResult => {
    const { items, taskId } = prepare(bundle, turn.messageSeq, turn.kind === "person");
    const task = taskId ? store.getTask(taskId)! : normalizeTaskMetadata(bundle.task as Parameters<typeof normalizeTaskMetadata>[0])!;
    const id = `ap_${randomUUID()}`;
    approvals.add({
      id, at: deps.now(), afterSeq: store.transcriptSeq(),
      ...(turn.kind === "person" && turn.messageSeq !== undefined ? { messageSeq: turn.messageSeq } : {}),
      ...(turn.turnId ? { turnId: turn.turnId } : {}),
      ...structuredClone({ task: bundle.task, delegations: bundle.delegations }) as Pick<HeldApproval, "task" | "delegations">,
      ...(bundle.excludeIds ? { excludeIds: [...bundle.excludeIds] } : {}),
      delegationIds: items.map(() => randomUUID()),
      shown: { title: task.title, description: task.description, emoji: task.emoji, aliases: items.map((item) => item.target.alias) },
    });
    return { approvalId: id, status: "awaiting_approval" };
  };

  /** 저장한 내용 그대로 한 번만 보낸다. 대상이 사라졌으면 아무것도 보내지 않고 요청을 남긴다. */
  const approve = (approvalId: string, turnId?: string): DelegateResult => {
    const held = approvals.get(approvalId);
    const { items, exclusion } = prepare(held, held.messageSeq, true);
    const rows = store.claimDelegations({
      target: { task: held.task }, exclusion,
      rows: items.map((item, index) => rowOf(item, held.delegationIds[index]!, held)),
    });
    approvals.remove(approvalId);
    const delegations = deliver(rows, turnId);
    deps.onTasksChanged();
    return { taskId: rows[0]!.taskId, delegations };
  };

  /** 거절한 요청을 치운다. 카드와 말이 같은 길을 지난다. */
  const decline = (approvalId: string): void => approvals.remove(approvals.get(approvalId).id);

  const shipDraft = (ship: AdmiralPlanShip, request: string): DelegationDraft & { readonly request: string } =>
    ({ commodoreId: ship.commodoreId, taskforceId: ship.taskforceId, theaterId: ship.theaterId, request });

  /** 한 진을 위임 줄로 옮긴다. 대상이 사라진 배도 줄로 남겨 전달 실패로 보이게 한다. */
  const shipRows = (ships: readonly AdmiralPlanShip[], operation: { readonly title: string; readonly aim: string; readonly due?: string | undefined }, source: { readonly messageSeq?: number | undefined; readonly turnId: string }) => {
    const { language } = store.readState();
    return ships.map((ship) => {
      const draft = shipDraft(ship, shipRequest(ship, operation, language));
      let target: Target;
      try { target = resolveTarget(draft); }
      catch {
        target = ship.taskforceId ? { kind: "taskforce", taskforceId: ship.taskforceId, alias: "TaskForce", memberIds: [], mentions: [] }
          : { kind: "commodore", commodoreId: ship.commodoreId!, alias: "Commodore" };
      }
      return rowOf({ target, request: draft.request, attachmentIds: [], objectives: [] }, randomUUID(), source);
    });
  };

  /** 다음 진 하나를 보낸다. 원장에서 그 진을 빼는 일과 위임 줄을 만드는 일이 한 번의 쓰기다. */
  const sendWave = (taskId: string, passing: readonly string[]) => {
    const waves = store.waves(taskId);
    const task = store.getTask(taskId);
    if (!waves || !task) return;
    const next = Math.min(...waves.upcoming.map((ship) => ship.wave));
    const rows = store.claimDelegations({
      target: { wave: { taskId, upcoming: waves.upcoming.filter((ship) => ship.wave !== next), passed: [...new Set([...waves.passed, ...passing])] } },
      rows: shipRows(waves.upcoming.filter((ship) => ship.wave === next), { title: task.title, aim: task.description, due: waves.due },
        { messageSeq: task.sourceMessageSeqs.at(-1), turnId: taskId }),
    });
    deliver(rows);
    deps.onTasksChanged();
  };

  /** 앞 진이 모두 끝난 작전의 다음 진을 보낸다. 원장만 보고 정하므로 언제 몇 번을 불러도 된다. */
  const settleWaves = () => {
    if (!deps.active()) return;
    for (const { id, upcoming } of store.listTasks()) {
      if (!upcoming || store.waves(id)?.state !== "ready") continue;
      try { sendWave(id, []); }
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
      if ("approvalId" in input) {
        const held = approvals.get(input.approvalId);
        // 승인이든 거절이든 뜻은 제독이 판단하고, 서버는 승인 요청보다 뒤에 온 사람 말인지만 확인한다.
        if (turn.kind !== "person" || !turn.messageSeq || turn.messageSeq <= held.afterSeq) throw new AdmiralRefusal("person_reply_required");
        if (!input.drop) return approve(held.id, turn.turnId);
        decline(held.id);
        return { approvalId: held.id, status: "dropped" };
      }
      const delegations = input.delegations.map(verbatim);
      const task = input.task ?? (() => {
        const id = store.getDelegation(delegations[0]?.retryOf ?? "")?.taskId;
        if (!id || input.delegations.some((draft) => draft.request !== undefined)) throw new AdmiralRefusal("invalid_task");
        return { id };
      })();
      const bundle: Bundle = { task, delegations, ...(input.excludeIds ? { excludeIds: input.excludeIds } : {}) };
      const direct = store.readState().command === "full" || turn.kind === "routine"
        || (!input.excludeIds && input.delegations.every((draft) => alreadyApproved(draft, turn)));
      return direct ? sendNow(bundle, turn) : hold(bundle, turn);
    },
    settleApproval(approvalId: string, approved: boolean): void {
      if (approved) approve(approvalId);
      else decline(approvalId);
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
      const first = plan.ships.filter((ship) => ship.wave === 1);
      if (!first.length) throw new AdmiralRefusal("plan_empty");
      const messageSeqs = plans.messageSeqs().filter((seq) => store.personMessage(seq));
      const title = plan.name || plan.aim || first[0]!.goal;
      const aim = plan.aim || title;
      const rows = store.claimDelegations({
        target: { launch: {
          id: taskId, title, description: aim, emoji: LAUNCH_EMOJI, due: plan.due, sourceMessageSeqs: messageSeqs,
          upcoming: plan.ships.filter((ship) => ship.wave !== 1),
        } },
        rows: shipRows(first, { title, aim, due: plan.due }, { messageSeq: messageSeqs.at(-1), turnId: taskId }),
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
      if (waves?.state !== "held") throw new AdmiralRefusal("operation_not_held");
      sendWave(taskId, waves.blocked.map((item) => item.id));
    },
    recall(taskId: string): AdmiralRecallResult {
      const before = new Map(store.listDelegations().map((item) => [item.id, store.tracking(item.id).delivery]));
      const recalled = store.recallTask(taskId);
      let cancelled = 0;
      let stopped = 0;
      const posted = new Set<string>();
      const objectives = new Map<string, AdmiralCommodoreObjectiveSummary>();
      for (const item of recalled) {
        for (const row of item.objectives ?? []) if (row.status === "open" && !row.archived) objectives.set(row.objectiveId, row);
        if (before.get(item.id)) continue;
        if (item.targetKind === "taskforce") { posted.add(item.taskforceName ?? item.commodoreAlias); continue; }
        const outcome = withdraw(item);
        if (outcome === "queued") cancelled += 1;
        else if (outcome === "running") stopped += 1;
      }
      deps.onTasksChanged();
      return { cancelled, stopped, posted: [...posted], objectives: [...objectives.values()] };
    },
    /**
     * 지난 실행이 적어 두기만 한 것을 잇는다. 받는 쪽 기록에 위임 번호가 있으면 이미 나간 것이고, 없으면 지금 보낸다.
     */
    resume(): void {
      for (const held of approvals.all()) if (held.delegationIds.some((id) => store.getDelegation(id))) approvals.remove(held.id);
      const plan = plans.read();
      if (plan && store.getTask(launchedTaskId(plan.id))) plans.close(plan.id);
      const pending = store.listDelegations().filter((item) => store.tracking(item.id).delivery === "pending");
      for (const item of pending) {
        const { taskforceId, taskforceName, taskforceMemberIds, commodoreId, commodoreAlias } = item;
        const seq = commodores.deliveredSeq?.(taskforceId ? { taskforceId } : { commodoreId }, item.id) ?? null;
        if (seq === null) { deliver([item]); continue; }
        const confirmed = store.confirmDelivery(item.id, taskforceId
          ? { taskforceName: taskforceName ?? commodoreAlias, taskforceMemberIds: taskforceMemberIds ?? [], taskforceMessageSeq: seq }
          : { commodoreAlias, commodoreMessageSeq: seq });
        if (confirmed) delivered(confirmed);
      }
      settleWaves();
    },
  };
}

export type Operations = ReturnType<typeof createOperations>;
