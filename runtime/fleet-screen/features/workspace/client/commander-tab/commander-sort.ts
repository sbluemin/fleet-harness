import type { SideBarRowItem } from "../sidebar/side-bar-cluster-row.js";

/** 시작 전 행 — fresh 글리프이고 사람에게 넘긴 항목이 없는 목표. */
export function isNotStartedRow(row: { readonly glyph?: string; readonly personTurnAt?: number } | undefined): boolean {
  return row?.glyph === "fresh" && row.personTurnAt === undefined;
}

/** 목표 카드만 진행 중 → 시작 전 → 완료로 나눈다. 열린 행끼리는 기존 고정 정렬을 보존한다. */
export function groupObjectiveCardRows(sorted: readonly SideBarRowItem[]) {
  const active: SideBarRowItem[] = [];
  const fresh: SideBarRowItem[] = [];
  const completed: SideBarRowItem[] = [];
  for (const item of sorted) {
    if (item.row.glyph === "done") completed.push(item);
    else if (isNotStartedRow(item.row)) fresh.push(item);
    else active.push(item);
  }
  const completedAt = (item: SideBarRowItem) => item.row.doneAt ?? activityOf(item) ?? 0;
  completed.sort((a, b) => completedAt(b) - completedAt(a));
  return { open: active.concat(fresh), active, fresh, completed };
}

function entriesOf(item: SideBarRowItem) {
  return item.anchor ? [item.anchor, ...item.fold] : item.fold;
}

export function activityOf(item: SideBarRowItem): number | undefined {
  const times = entriesOf(item).map((entry) => entry.objectiveRecord.ts.updatedAt);
  if (item.row.activityAt !== undefined) times.push(item.row.activityAt);
  return times.length ? Math.max(...times) : undefined;
}

function waitsForPerson(item: SideBarRowItem): boolean {
  return item.row.personTurnAt !== undefined || entriesOf(item).some((entry) => (entry.mark ?? entry.status) === "awaiting");
}

function progressOf(item: SideBarRowItem): number | undefined {
  return item.row.progress && item.row.progress.total > 0 ? item.row.progress.done / item.row.progress.total : undefined;
}

/**
 * 지휘관 목록 고정 정렬 정책 — 사람의 답을 기다리는 줄을 맨 위에 두고,
 * 각 묶음 안에서는 진행률 내림차순(진행률이 없는 줄은 뒤)으로 세운다. 같으면 최근 활동 순이다.
 */
export function sortCommanderRows(items: readonly SideBarRowItem[]): SideBarRowItem[] {
  return [...items].sort((left, right) => {
    const waiting = Number(waitsForPerson(right)) - Number(waitsForPerson(left));
    if (waiting !== 0) return waiting;
    const a = progressOf(left);
    const b = progressOf(right);
    if (a !== undefined && b !== undefined) {
      if (b !== a) return b - a;
    } else if (a !== undefined || b !== undefined) {
      return a === undefined ? 1 : -1;
    }
    return (activityOf(right) ?? 0) - (activityOf(left) ?? 0);
  });
}
