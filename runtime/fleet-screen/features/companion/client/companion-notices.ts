import {
  ADMIRAL_CHANNEL,
  delegationHeadline,
  type AdmiralApproval,
  type AdmiralDelegation,
  type AdmiralTask,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { COMMODORE_CHANNEL, type CommodoreAsk, type CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import {
  OBJECTIVE_CHANNEL,
  PERSON_HOLD_TARGETS,
  type Objective,
  type ObjectiveEvent,
} from "@fleet-console/protocol/features/objectives/shared/types";
import { APPROVAL_CHANNEL, type ApprovalRequestView, type ApprovalSnapshot } from "@fleet-console/protocol/foundation/approval/contract";

import { admiralWorkKinds, type CompanionWorkKind } from "./companion-work.js";
import type { CompanionNotice, CompanionNoticeKind } from "../shared/companion-types.js";

/**
 * 서버 한 대에서 사람을 기다리는 일을 제독의 소식으로 모은다.
 *
 * - 승인: 컴퓨터 사용, 사령관 설명 변경, 제독이 맡기려는 일.
 * - 질문: 제독이 맡긴 일과 사람이 직접 시킨 일. 두 곳에 함께 있는 질문은 하나로 센다.
 * - 검토: 사람에게 넘어온 목표. 실패한 위임도 여기에 넣되 오류로 구분한다.
 *
 * 이벤트가 전체 값을 싣고 오므로 조회는 붙은 직후 한 번만 하고, 조회 중 먼저 온 이벤트를 덮지 않는다.
 */

const HYDRATE_CONCURRENCY = 4;

/** 문구를 붙이기 전의 소식. 서버 이름과 말은 화면이 붙인다. */
export type RawCompanionNotice = Omit<CompanionNotice, "connectionId" | "server" | "title"> & {
  readonly subject: "computer" | "description" | "launch" | "ask" | "review" | "failure";
  /** 대상과 사유. 비면 종류만 보여 준다. */
  readonly detail: string;
};

export interface CompanionNoticeCollector {
  /** 이 서버의 제독이 켜졌을 때 사령관과 목표를 읽는다. 이미 읽었으면 하지 않는다. */
  hydrate(): Promise<void>;
  /** 연결이 끊겨 놓친 것이 있을 수 있다. 다음 `hydrate`에서 다시 읽는다. */
  invalidate(): void;
  isHydrated(): boolean;
  /** 조회가 끝나면 그사이 온 이벤트를 응답 위에 다시 얹는다. 응답 없이 끝내면 임시 목록만 놓는다. */
  beginAdmiralState(): (state?: unknown) => void;
  /** 소식을 바꿨으면 true. */
  handleEvent(name: string, data: unknown): boolean;
  read(): readonly RawCompanionNotice[];
  /** 진행 중인 작전에 딸린 일의 종류. */
  readWork(): readonly CompanionWorkKind[];
}

/** 막 끝난 위임. `live`가 아니면 보지 못한 사이에 끝난 것을 다시 읽고 알았다. */
export type FinishedDelegationListener = (delegation: AdmiralDelegation, taskTitle: string, live: boolean) => void;

const isFinished = (item: AdmiralDelegation): boolean => item.status === "completed" || item.status === "failed";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const oneLine = (value: unknown): string => typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
const join = (...parts: readonly string[]): string => parts.filter(Boolean).join(" · ");

const KIND_ORDER: Record<CompanionNoticeKind, number> = { approval: 0, ask: 1, review: 2 };

/** 곧 끝나는 승인 → 승인 → 질문 → 검토. 같은 종류는 오래 기다린 것부터. */
export function compareCompanionNotices(
  a: Pick<CompanionNotice, "kind" | "expiresAt" | "at">,
  b: Pick<CompanionNotice, "kind" | "expiresAt" | "at">,
): number {
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.at - b.at;
}

export function createCompanionNoticeCollector(
  request: (path: string, body: unknown) => Promise<unknown>,
  onFinished?: FinishedDelegationListener,
  onTaskCompleted?: (task: AdmiralTask, delegationId: string) => void,
): CompanionNoticeCollector {
  let approvals: readonly ApprovalRequestView[] = [];
  let launches: readonly AdmiralApproval[] = [];
  let delegations = new Map<string, AdmiralDelegation>();
  let tasks = new Map<string, AdmiralTask>();
  /** 처음 읽은 상태에서 이미 끝나 있던 일은 알리지 않는다. */
  let hasBaseline = false;
  /** 알린 위임과 그 결과. 늦게 온 응답이 상태를 되돌렸다 다시 얹어도 한 번만 알린다. */
  const announced = new Map<string, string>();
  const names = new Map<string, string>();
  const asks = new Map<string, readonly CommodoreAsk[]>();
  const objectives = new Map<string, Objective>();
  let hydration: Promise<void> | null = null;
  let hydrated = false;
  let generation = 0;
  /** 조회하는 동안 이벤트로 먼저 바뀐 사령관 질문과 목표. */
  let touched = new Set<string>();
  let admiralEvents: Record<string, unknown>[] | null = null;

  const setAsks = (commodoreId: string, value: unknown): void => {
    const open = Array.isArray(value) ? (value as readonly CommodoreAsk[]).filter((ask) => isRecord(ask) && !ask.settled) : [];
    if (open.length > 0) asks.set(commodoreId, open);
    else asks.delete(commodoreId);
  };

  const setObjective = (objective: Objective): void => {
    if (objective.removed || objective.archived) objectives.delete(objective.id);
    else objectives.set(objective.id, objective);
  };

  const hydrateNow = async (): Promise<void> => {
    const current = ++generation;
    touched = new Set();
    const list = await request("/api/v1/commodore/list", {});
    if (current !== generation || !isRecord(list) || !Array.isArray(list.commodores)) return;
    const rows = list.commodores.filter((row): row is Record<string, unknown> => isRecord(row) && typeof row.commodoreId === "string");
    const ids = rows.map((row) => row.commodoreId as string);
    names.clear();
    for (const row of rows) names.set(row.commodoreId as string, oneLine(row.alias) || oneLine(row.label));
    for (const id of [...asks.keys()]) if (!names.has(id)) asks.delete(id);
    for (const [id, objective] of [...objectives]) if (!names.has(objective.commodoreId)) objectives.delete(id);

    let complete = true;
    let statesHandled = false;
    let boardsHandled = false;
    if (ids.length > 1) {
      const [statesBatch, boardsBatch] = await Promise.all([
        request("/api/v1/commodore/states", { commodoreIds: ids }),
        request("/api/v1/objectives/states", { commodoreIds: ids }),
      ]);
      if (current !== generation) return;
      if (isRecord(statesBatch) && isRecord(statesBatch.views)) {
        statesHandled = true;
        for (const commodoreId of ids) {
          const view = statesBatch.views[commodoreId];
          if (isRecord(view) && isRecord(view.state) && !touched.has(commodoreId)) setAsks(commodoreId, view.state.asks);
        }
      }
      if (isRecord(boardsBatch) && isRecord(boardsBatch.boards)) {
        boardsHandled = true;
        for (const commodoreId of ids) {
          const list = boardsBatch.boards[commodoreId];
          if (!Array.isArray(list)) continue;
          for (const [id, objective] of [...objectives]) {
            if (objective.commodoreId === commodoreId && !touched.has(id)) objectives.delete(id);
          }
          for (const objective of list as readonly Objective[]) {
            if (isRecord(objective) && typeof objective.id === "string" && !touched.has(objective.id)) setObjective(objective);
          }
        }
      }
    }
    if (!statesHandled || !boardsHandled) {
      const queue = [...ids];
      const worker = async (): Promise<void> => {
        for (let commodoreId = queue.shift(); commodoreId !== undefined; commodoreId = queue.shift()) {
          const [view, board] = await Promise.all([
            statesHandled ? null : request("/api/v1/commodore/state", { commodoreId }),
            boardsHandled ? null : request("/api/v1/objectives/state", { commodoreId }),
          ]);
          if (current !== generation) return;
          if ((!statesHandled && !isRecord(view)) || (!boardsHandled && !isRecord(board))) complete = false;
          if (!statesHandled && isRecord(view) && isRecord(view.state) && !touched.has(commodoreId)) setAsks(commodoreId, view.state.asks);
          if (!boardsHandled && isRecord(board) && Array.isArray(board.objectives)) {
            for (const [id, objective] of [...objectives]) {
              if (objective.commodoreId === commodoreId && !touched.has(id)) objectives.delete(id);
            }
            for (const objective of board.objectives as readonly Objective[]) {
              if (isRecord(objective) && typeof objective.id === "string" && !touched.has(objective.id)) setObjective(objective);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: HYDRATE_CONCURRENCY }, worker));
    }
    if (current === generation) hydrated = complete;
  };

  const setTasks = (rows: unknown, live: boolean, items: ReadonlyMap<string, AdmiralDelegation>): void => {
    if (!Array.isArray(rows)) return;
    const previous = tasks;
    tasks = new Map((rows as readonly AdmiralTask[]).map((task) => [task.id, task]));
    if (!live || !hasBaseline || !onTaskCompleted) return;
    // 위임이 끝나도 다음 진이 남을 수 있다. 작전이 실제로 완료된 순간에만 알린다.
    const completed: AdmiralTask[] = [];
    for (const task of tasks.values()) {
      const before = previous.get(task.id);
      if (before && before.status !== "completed" && task.status === "completed") completed.push(task);
    }
    // 한 번에 온 목록은 만든 순서다. 먼저 끝난 작전부터 그 작전의 마지막 회신으로 연결한다.
    completed.sort((a, b) => (a.completedAt ?? a.updatedAt) - (b.completedAt ?? b.updatedAt));
    for (const task of completed) {
      let last: AdmiralDelegation | undefined;
      for (const id of task.delegationIds ?? []) {
        const item = items.get(id);
        if (item?.status !== "completed" || item.excludedAt !== undefined) continue;
        if (!last || (item.completedAt ?? item.updatedAt) > (last.completedAt ?? last.updatedAt)) last = item;
      }
      // 작전 목록이 위임 갱신보다 앞서도 소속 위임의 id로 같은 작전을 열 수 있다.
      const target = last?.id ?? task.delegationIds?.findLast((id) => {
        const item = items.get(id);
        return item?.excludedAt === undefined && item?.status !== "failed" && item?.status !== "cancelled";
      });
      if (target) onTaskCompleted(task, target);
    }
  };

  const noteFinished = (item: AdmiralDelegation, live: boolean): void => {
    const outcome = `${item.status}:${item.completedAt ?? ""}`;
    if (!isFinished(item)) {
      // 새 소식이 다시 일하는 중이라고 하면 다음에 끝날 때 또 알린다. 다시 읽은 응답은 늦은 것일 수 있다.
      if (live) announced.delete(item.id);
      return;
    }
    if (announced.get(item.id) === outcome) return;
    const before = delegations.get(item.id);
    announced.set(item.id, outcome);
    if (!hasBaseline || item.excludedAt !== undefined || (before && before.status === item.status)) return;
    onFinished?.(item, oneLine(tasks.get(item.taskId)?.title), live);
  };

  const applyState = (state: unknown, live: boolean): void => {
    if (!isRecord(state)) return;
    const next = Array.isArray(state.delegations) ? state.delegations as readonly AdmiralDelegation[] : [];
    const byId = new Map(next.map((item) => [item.id, item]));
    setTasks(state.tasks, live, byId);
    for (const item of next) noteFinished(item, live);
    hasBaseline = true;
    delegations = byId;
    launches = Array.isArray(state.approvals) ? state.approvals as readonly AdmiralApproval[] : [];
  };

  const applyAdmiralEvent = (event: Record<string, unknown>, live: boolean): boolean => {
    if (event.op === "state") applyState(event.state, live);
    else if (event.op === "delegation" && isRecord(event.delegation) && typeof event.delegation.id === "string") {
      const delegation = event.delegation as unknown as AdmiralDelegation;
      noteFinished(delegation, live);
      delegations.set(delegation.id, delegation);
    } else if (event.op === "tasks" && Array.isArray(event.tasks)) {
      setTasks(event.tasks, live, delegations);
      const kept = new Set(event.tasks.flatMap((task: { delegationIds?: readonly string[] }) => task?.delegationIds ?? []));
      for (const id of [...delegations.keys()]) if (!kept.has(id)) delegations.delete(id);
    } else if (event.op === "approvals" && Array.isArray(event.approvals)) launches = event.approvals as readonly AdmiralApproval[];
    else return false;
    return true;
  };

  const nameOf = (commodoreId: unknown): string => typeof commodoreId === "string" ? names.get(commodoreId) ?? "" : "";
  const titleOf = (objectiveId: unknown): string =>
    typeof objectiveId === "string" ? oneLine(objectives.get(objectiveId)?.title) : "";

  return {
    hydrate() {
      if (hydrated) return Promise.resolve();
      hydration ??= hydrateNow().catch(() => undefined).finally(() => { hydration = null; });
      return hydration;
    },

    invalidate() {
      generation += 1;
      hydrated = false;
      hydration = null;
    },

    isHydrated: () => hydrated,

    beginAdmiralState() {
      const events: Record<string, unknown>[] = [];
      admiralEvents = events;
      return (state) => {
        // 먼저 시작한 조회가 뒤늦게 끝나도 다음 조회의 목록을 건드리지 않는다.
        if (admiralEvents !== events) return;
        admiralEvents = null;
        if (state === undefined) return;
        applyState(state, false);
        for (const event of events) applyAdmiralEvent(event, false);
      };
    },

    handleEvent(name, data) {
      if (!isRecord(data)) return false;
      if (name === APPROVAL_CHANNEL) {
        const { requests } = data as Partial<ApprovalSnapshot>;
        approvals = Array.isArray(requests) ? requests.filter((item) => item?.status === "pending" && typeof item.id === "string") : [];
        return true;
      }
      if (name === ADMIRAL_CHANNEL) {
        admiralEvents?.push(data);
        return applyAdmiralEvent(data, true);
      }
      if (name === COMMODORE_CHANNEL) {
        const event = data as unknown as CommodoreEvent;
        if (event.op === "removing" || event.op === "removed") {
          touched.add(event.commodoreId);
          names.delete(event.commodoreId);
          asks.delete(event.commodoreId);
          for (const [id, objective] of [...objectives]) if (objective.commodoreId === event.commodoreId) objectives.delete(id);
          return true;
        }
        if (event.op !== "state" || !isRecord(event.state)) return false;
        names.set(event.commodoreId, oneLine(event.state.alias) || names.get(event.commodoreId) || "");
        if (event.change === "asks" || event.change === "clear" || event.change === "created") {
          touched.add(event.commodoreId);
          setAsks(event.commodoreId, event.state.asks);
        }
        return true;
      }
      if (name === OBJECTIVE_CHANNEL) {
        const event = data as unknown as ObjectiveEvent;
        touched.add(event.objectiveId);
        if (event.op === "remove") objectives.delete(event.objectiveId);
        else if (event.objective) setObjective(event.objective);
        else return false;
        return true;
      }
      if (name === "objective:archived" || name === "objective:purged") {
        const id = data.objectiveId ?? data.id;
        return typeof id === "string" && objectives.delete(id);
      }
      return false;
    },

    readWork: () => admiralWorkKinds(tasks.values(), delegations, objectives),

    read() {
      const out: RawCompanionNotice[] = [];
      for (const item of approvals) {
        const payload = isRecord(item.payload) ? item.payload : {};
        const computer = item.type === "computer.use";
        if (computer && item.expiresAt === undefined) continue;
        out.push({
          kind: "approval",
          subject: computer ? "computer" : "description",
          id: item.id,
          at: item.createdAt,
          ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}),
          executionMode: computer && typeof payload.objectiveId === "string" ? objectives.get(payload.objectiveId)?.executionMode : undefined,
          detail: computer ? titleOf(payload.objectiveId) : nameOf(payload.targetId),
        });
      }
      for (const item of launches) {
        out.push({
          kind: "approval", subject: "launch", id: item.id, at: item.at,
          detail: join(oneLine(item.title), [...new Set(item.items.map((target) => oneLine(target.alias)))].filter(Boolean).join(", ")),
        });
      }
      const seen = new Set<string>();
      const pushAsk = (id: string, ask: { readonly id: string; readonly reason: string; readonly questions?: readonly { readonly text: string }[] }, name: string, at: number): void => {
        if (seen.has(ask.id)) return;
        seen.add(ask.id);
        out.push({ kind: "ask", subject: "ask", id, at, detail: join(name, oneLine(ask.questions?.[0]?.text) || oneLine(ask.reason)) });
      };
      for (const item of delegations.values()) {
        // 범위에서 뺀 위임의 질문은 제독이 아니라 그 사령관의 질문으로 센다.
        if (item.excludedAt !== undefined) continue;
        for (const ask of item.openAsks ?? []) {
          pushAsk(`${item.id}:${ask.id}`, ask, oneLine(ask.commodoreAlias) || oneLine(item.commodoreAlias), item.updatedAt);
        }
        if (item.status === "failed" && item.needsAttention) {
          out.push({
            kind: "review", subject: "failure", tone: "error", id: item.id, at: item.updatedAt,
            executionMode: item.objectiveTitle ? item.objectiveExecutionMode : undefined,
            detail: join(oneLine(item.taskforceName) || oneLine(item.commodoreAlias), oneLine(item.objectiveTitle) || oneLine(delegationHeadline(item.request, item.fields))),
          });
        }
      }
      for (const [commodoreId, open] of asks) {
        for (const ask of open) pushAsk(`${commodoreId}:${ask.id}`, ask, nameOf(commodoreId), ask.at);
      }
      for (const objective of objectives.values()) {
        const hold = PERSON_HOLD_TARGETS.map((target) => livePersonHold(objective, target)).find(Boolean);
        if (!hold) continue;
        out.push({ kind: "review", executionMode: objective.executionMode, subject: "review", id: objective.id, at: hold.at, detail: join(nameOf(objective.commodoreId), oneLine(objective.title)) });
      }
      return out;
    },
  };
}
