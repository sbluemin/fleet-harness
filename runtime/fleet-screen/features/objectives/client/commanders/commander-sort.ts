import { compareSidebarRows, isSidebarRowListed, type SidebarRowGlyph, type SidebarRowRank } from "@fleet-console/protocol/features/objectives/shared/sidebar-rows";
import type { SideBarRowItem } from "../../../workbench/client/sidebar/side-bar-cluster-row.js";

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

function rankOf(item: SideBarRowItem): SidebarRowRank {
  const { done = 0, total = 0 } = item.row.progress ?? {};
  return { waiting: waitsForPerson(item), done, total, activityAt: activityOf(item) ?? 0 };
}

/** 지휘관 목록 고정 정렬 정책 — 다른 머신에 보내는 명부와 같은 비교(`compareSidebarRows`)를 쓴다. */
export function sortCommanderRows(items: readonly SideBarRowItem[]): SideBarRowItem[] {
  return items.map((item) => ({ item, rank: rankOf(item) })).sort((left, right) => compareSidebarRows(left.rank, right.rank)).map(({ item }) => item);
}

/** 좌측 사이드바에 남길 진행 중 행 — 시작 전(사람 차례 제외)과 완료는 뺀다. */
export function isActiveSidebarRow(row: { readonly glyph?: SidebarRowGlyph; readonly personTurnAt?: number } | undefined): boolean {
  return isSidebarRowListed(row?.glyph, row?.personTurnAt !== undefined);
}
