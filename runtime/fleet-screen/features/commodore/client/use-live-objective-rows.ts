import { useMemo, useSyncExternalStore } from "react";
import type { ConsoleState } from "../../../core/client/src/integration/types.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../execution/client/objective-marks.js";
import { commanderObjectiveId, useClusterIndex } from "../../objectives/client/objective-clusters.js";
import type { SideBarEntry, SideBarRowItem } from "../../workbench/client/sidebar/side-bar-cluster-row.js";

/** 제독과 태스크포스 활동 패널에 표시할 지휘관 행을 목표별로 찾는다. */
export function useLiveObjectiveRows(consoleState: ConsoleState) {
  const clusterIndex = useClusterIndex();
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, getIdleArrivalIds, getIdleArrivalIds);
  return useMemo(() => {
    const entryById = new Map<string, SideBarEntry>();
    for (const objectiveRecord of consoleState.objectiveRecords) {
      const activity = resolveObjectiveActivity(objectiveRecord, consoleState.objectiveRecordRuntime);
      entryById.set(objectiveRecord.id, {
        objectiveRecord,
        active: false,
        notificationCount: consoleState.objectiveRecordNotifications[objectiveRecord.id] ? 1 : 0,
        status: activity,
        mark: resolveObjectiveMarkVisual({ activity, objectiveId: objectiveRecord.id, idleArrivalIds }),
      });
    }
    const map = new Map<string, SideBarRowItem>();
    for (const layout of clusterIndex.rows) {
      const row = layout.cluster.row;
      if (!row || row.commodore) continue;
      const objectiveId = commanderObjectiveId(layout.cluster);
      if (!objectiveId || map.has(objectiveId)) continue;
      const fold = row.fold.flatMap((id) => {
        const entry = entryById.get(id);
        return entry ? [entry] : [];
      });
      const anchor = (layout.cluster.root !== undefined ? entryById.get(layout.cluster.root) : undefined) ?? fold[0] ?? null;
      map.set(objectiveId, { layout, row, anchor, fold });
    }
    return map;
  }, [
    clusterIndex,
    consoleState.objectiveRecords,
    consoleState.objectiveRecordNotifications,
    consoleState.objectiveRecordRuntime,
    idleArrivalIds,
  ]);
}
