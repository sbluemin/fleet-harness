import { useCallback, useMemo, useSyncExternalStore } from "react";

import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { objectiveRecordOrderFromNodes } from "../../../../core/client/src/integration/store.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../execution/client/objective-marks.js";
import { useClusterIndex, type ClusterLayout } from "../objective-clusters.js";
import { buildTheaterEntries, sideBarRowItems, type SideBarEntry, type SideBarRowItem } from "../../../workbench/client/sidebar/side-bar-cluster-row.js";
import { isActiveSidebarRow, isNotStartedRow, sortCommanderRows } from "./commander-sort.js";

export { isActiveSidebarRow, isNotStartedRow };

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
  const machine = useMachine();
  const readIdleArrivals = useCallback(() => getIdleArrivalIds(machine), [machine]);
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, readIdleArrivals, readIdleArrivals);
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
      idleArrivalIds,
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
