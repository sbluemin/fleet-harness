import { useMemo, useSyncExternalStore } from "react";

import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { objectiveRecordOrderFromNodes } from "../../../../core/client/src/integration/store.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../execution/client/objective-marks.js";
import { commanderObjectiveId, indexClusters, useClusterIndex, type ClusterLayout } from "../objective-clusters.js";
import type { ObjectiveCluster } from "../../../objectives/shared/objective-clusters.js";
import { buildTheaterEntries, sideBarRowItems, type SideBarEntry, type SideBarRowItem } from "../sidebar/side-bar-cluster-row.js";
import { isNotStartedRow, sortCommanderRows } from "./commander-sort.js";

export { isNotStartedRow };

/** 좌측 사이드바(로컬·원격)에 남길 진행 중 행 — 시작 전(사람 차례 제외)과 완료는 뺀다. */
export function isActiveSidebarRow(row: { readonly glyph?: string; readonly personTurnAt?: number } | undefined): boolean {
  return !isNotStartedRow(row) && row?.glyph !== "done";
}

/**
 * objectiveId 가 지휘관인 사령관 — 시작 전·완료 포함. 사령관 묶음이 아니거나 지휘관이 아니면 null 이다.
 * 목표 대화의 우측 사이드바가 이 사령관의 사이드바(활동)를 싣는다.
 */
export function commanderOwnerOf(clusters: readonly ObjectiveCluster[], objectiveId: string): string | null {
  for (const layout of indexClusters(clusters).rows) {
    if (commanderObjectiveId(layout.cluster) === objectiveId) return layout.cluster.commodoreId ?? null;
  }
  return null;
}

function sameEntry(a: SideBarEntry | null, b: SideBarEntry | null): boolean {
  return a === b || (a !== null && b !== null && a.objectiveRecord === b.objectiveRecord
    && a.active === b.active && a.notificationCount === b.notificationCount && a.status === b.status && a.mark === b.mark);
}

/**
 * 지휘관 명단 — 시작 전·진행·검토·완료를 구역으로 나누지 않고
 * 고정 정렬(답할 항목 우선 → 진행률 내림차순 → 최근 활동순) 하나의 목록으로 돌려준다.
 */
export function useCommanderRows(commodoreId: string, selectedId: string | null) {
  const state = useConsoleState();
  const clusterIndex = useClusterIndex();
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, getIdleArrivalIds, getIdleArrivalIds);
  // 같은 배치도 목록마다 선택·알림이 다를 수 있으므로 행은 목록 안에서만 공유한다.
  const previous = useMemo(() => new WeakMap<ClusterLayout, SideBarRowItem>(), []);
  const items = useMemo(() => {
    const records = state.objectiveRecords.filter((objectiveRecord) => objectiveRecord.commodoreId === commodoreId);
    const entries = buildTheaterEntries({
      theaterId: commodoreId,
      objectiveRecords: records,
      objectiveRecordOrder: objectiveRecordOrderFromNodes(records),
      activeObjectiveId: selectedId,
      objectiveRecordNotifications: state.objectiveRecordNotifications,
      objectiveRecordRuntime: state.objectiveRecordRuntime,
    });
    return sideBarRowItems(entries, clusterIndex, new Set(records.map((objectiveRecord) => objectiveRecord.id)), commodoreId).map((item) => {
      const last = previous.get(item.layout);
      if (last && sameEntry(last.anchor, item.anchor) && last.fold.length === item.fold.length
        && item.fold.every((entry, i) => sameEntry(last.fold[i]!, entry))) return last;
      previous.set(item.layout, item);
      return item;
    });
  }, [previous, clusterIndex, commodoreId, idleArrivalIds, selectedId, state.objectiveRecordNotifications, state.objectiveRecordRuntime, state.objectiveRecords]);
  const sorted = useMemo(() => sortCommanderRows(items), [items]);
  return { sorted };
}
