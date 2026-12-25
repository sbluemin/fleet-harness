import type { CommodoreReportObjective, CommodoreReportObjectiveState } from "./contracts/types.js";

/** 진행·개입 계열 수행 동작 — 2단 절제 문법에서 `--aurora-ink` 채널을 사용한다. */
export const COMMODORE_ACTIVE_REPORT_OBJECTIVE_STATES: ReadonlySet<CommodoreReportObjectiveState> = new Set([
  "planning",
  "started",
  "steer",
  "extend",
  "followup_retry",
]);

export function isActiveReportObjectiveState(state: CommodoreReportObjectiveState | undefined): boolean {
  return state !== undefined && COMMODORE_ACTIVE_REPORT_OBJECTIVE_STATES.has(state);
}

const DIRECT_ACTION_STATES: Readonly<Record<string, CommodoreReportObjectiveState>> = {
  add: "added",
  plan: "planning",
  commence: "started",
  steer: "steer",
  stop: "stop",
  compact: "compact",
  extend: "extend",
  hand_off: "hand_off",
  criteria_approve: "criteria_approve",
  criteria_reject: "criteria_reject",
  // 기록의 동작 낱말은 옛 버전도 읽는 것만 쓴다. 자세한 말은 도구 행이 전한다.
  return: "steer",
  criteria_edit: "edit",
  complete: "complete",
  reopen: "reopen",
  hand_to_person: "hand_to_person",
  followup_retry: "followup_retry",
  followup_abandon: "followup_abandon",
  followup_discard: "followup_discard",
  consult_answer: "consult_answer",
  decision_update: "decision_update",
  edit: "edit",
  edit_title: "edit",
  edit_brief: "edit",
  edit_due: "edit",
  archive: "archive",
  restore: "restore",
  merge: "merge",
};

/** 보드 쓰기 `action` 낱말을 응답 관련목표 1줄 동작 상태로 정규화한다. `remove`·미지원 액션은 `undefined`. */
export function reportObjectiveStateForAction(action: string | undefined): CommodoreReportObjectiveState | undefined {
  if (!action) return undefined;
  return Object.hasOwn(DIRECT_ACTION_STATES, action) ? DIRECT_ACTION_STATES[action] : undefined;
}

/**
 * 한 목표에 같은 턴 안에서 여러 동작이 일어난 경우 최종 대표 동작 1건을 결정한다.
 * - 단순 언급(`undefined`)은 기존 동작을 덮지 않는다.
 * - `archive`는 최종 보관 상태로 갱신한다.
 * - `added`는 이미 기록된 동작 뒤에 와도 기존 동작을 유지한다.
 * - `edit`은 이미 기록된 다른 동작 뒤에 오면 제목만 갱신하고 기존 동작을 유지한다(`edit` 단독·선행 뒤 후행 실질 동작은 후행 동작으로 덮어씀).
 * - 그 밖의 실질 동작은 시간순으로 최신 동작으로 갱신한다.
 */
export function mergeReportObjectiveState(
  prev: CommodoreReportObjectiveState | undefined,
  next: CommodoreReportObjectiveState | undefined,
): CommodoreReportObjectiveState | undefined {
  if (!next) return prev;
  if (!prev) return next;
  if (next === "archive") return "archive";
  if (next === "added") return prev;
  if (next === "edit") return prev;
  return next;
}

/** 응답 관련목표 목록에 목표를 추가하거나 같은 id의 제목·대표 동작을 갱신한다. */
export function upsertReportObjective<T extends CommodoreReportObjective>(
  list: T[],
  incoming: { readonly id: string; readonly title?: string; readonly state?: CommodoreReportObjectiveState },
  options: {
    readonly max?: number;
    readonly create: (base: CommodoreReportObjective) => T;
    readonly merge?: (prev: T, base: CommodoreReportObjective) => T;
  },
): void {
  const existingIndex = list.findIndex((existing) => existing.id === incoming.id);
  const trimmedTitle = incoming.title?.trim().slice(0, 200) || "";
  const resolvedTitle = trimmedTitle || (existingIndex >= 0 ? list[existingIndex]!.title : "");
  if (!resolvedTitle) return;
  if (existingIndex >= 0) {
    const prev = list[existingIndex]!;
    const mergedState = mergeReportObjectiveState(prev.state, incoming.state);
    const base: CommodoreReportObjective = mergedState
      ? { id: prev.id, title: resolvedTitle, state: mergedState }
      : { id: prev.id, title: resolvedTitle };
    list[existingIndex] = options.merge ? options.merge(prev, base) : options.create(base);
    return;
  }
  if (options.max !== undefined && list.length >= options.max) return;
  const base: CommodoreReportObjective = incoming.state
    ? { id: incoming.id, title: resolvedTitle, state: incoming.state }
    : { id: incoming.id, title: resolvedTitle };
  list.push(options.create(base));
}

/** 삭제(`remove`)·병합 흡수된 목표를 목록에서 제거한다. */
export function removeReportObjective<T extends { readonly id: string }>(list: T[], id: string): void {
  const index = list.findIndex((existing) => existing.id === id);
  if (index >= 0) list.splice(index, 1);
}
