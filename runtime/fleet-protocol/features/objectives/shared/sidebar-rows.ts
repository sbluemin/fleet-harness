/**
 * 사이드바에 서는 지휘관 줄의 판단. 화면이 가진 보드에서 그리는 줄과 다른 머신에 명부로 보내는 줄이 이 하나를 쓴다.
 * 줄 메모와 정체는 `board-state.ts` 가 같은 방식으로 나눠 준다.
 */
export type SidebarRowGlyph = "fresh" | "review" | "done";

/** 「시작 전」은 실제 시작 전 목표에 붙는다. 완료와 검토 대기가 먼저다. */
export function sidebarRowGlyph(input: { readonly done: boolean; readonly awaitingReview: boolean; readonly started: boolean }): SidebarRowGlyph | undefined {
  return input.done ? "done" : input.awaitingReview ? "review" : input.started ? undefined : "fresh";
}

/** 진행 중 목록에 남는 줄. 완료는 빠지고, 시작 전은 사람의 차례일 때만 선다. */
export function isSidebarRowListed(glyph: SidebarRowGlyph | undefined, personTurn: boolean): boolean {
  return glyph !== "done" && (glyph !== "fresh" || personTurn);
}

export interface SidebarRowRank {
  /** 사람의 답을 기다리는 줄 — 넘긴 항목이나 세션의 입력 대기. */
  readonly waiting: boolean;
  readonly done: number;
  readonly total: number;
  readonly activityAt: number;
}

/** 답할 줄이 맨 위, 그다음 진행률 내림차순(진행률이 없으면 뒤), 같으면 최근 활동 순이다. */
export function compareSidebarRows(left: SidebarRowRank, right: SidebarRowRank): number {
  const waiting = Number(right.waiting) - Number(left.waiting);
  if (waiting !== 0) return waiting;
  const a = left.total > 0 ? left.done / left.total : undefined;
  const b = right.total > 0 ? right.done / right.total : undefined;
  if (a !== undefined && b !== undefined) {
    if (b !== a) return b - a;
  } else if (a !== undefined || b !== undefined) return a === undefined ? 1 : -1;
  return right.activityAt - left.activityAt;
}
