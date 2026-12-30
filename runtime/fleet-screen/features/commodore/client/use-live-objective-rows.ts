import { useMemo, useSyncExternalStore } from "react";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry-context.js";
import { memoize } from "../../../core/client/src/integration/fleet-machines.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../execution/client/objective-marks.js";
import { commanderObjectiveId, indexClusters } from "../../objectives/client/objective-clusters.js";
import type { SideBarEntry, SideBarRowItem } from "../../workbench/client/sidebar/side-bar-cluster-row.js";

export interface LiveObjectiveRows {
  /** 목표별 지휘관 행. */
  readonly rows: ReadonlyMap<string, SideBarRowItem>;
  /** 기록이 있는 목표의 지금 상태. */
  readonly activityById: ReadonlyMap<string, SideBarEntry["status"]>;
}

/** 태스크포스 활동 패널에 표시할 지휘관 행을 목표별로 찾는다. 성원이 사는 머신을 모두 읽는다. */
export function useLiveObjectiveRows(servers: readonly (ServerStore | null)[]): LiveObjectiveRows {
  const { objectiveRecordClusters: clusters } = useFeatureRegistry();
  const { subscribe, read } = useMemo(() => {
    const join = memoize((): LiveObjectiveRows => {
      const rows = new Map<string, SideBarRowItem>();
      const activityById = new Map<string, SideBarEntry["status"]>();
      for (const server of servers) {
        const state = getServerConsoleState(server);
        const idleArrivalIds = getIdleArrivalIds(server);
        const entryById = new Map<string, SideBarEntry>();
        for (const objectiveRecord of state.objectiveRecords) {
          const activity = resolveObjectiveActivity(objectiveRecord, state.objectiveRecordRuntime);
          activityById.set(objectiveRecord.id, activity);
          entryById.set(objectiveRecord.id, {
            objectiveRecord,
            active: false,
            notificationCount: state.objectiveRecordNotifications[objectiveRecord.id] ? 1 : 0,
            status: activity,
            mark: resolveObjectiveMarkVisual({ activity, objectiveId: objectiveRecord.id, idleArrivalIds }),
          });
        }
        for (const layout of indexClusters(clusters.get(server)).rows) {
          const row = layout.cluster.row;
          if (!row || row.commodore) continue;
          const objectiveId = commanderObjectiveId(layout.cluster);
          if (!objectiveId || rows.has(objectiveId)) continue;
          const fold = row.fold.flatMap((id) => entryById.get(id) ?? []);
          const anchor = (layout.cluster.root !== undefined ? entryById.get(layout.cluster.root) : undefined) ?? fold[0] ?? null;
          rows.set(objectiveId, { layout, row, anchor, fold });
        }
      }
      return { rows, activityById };
    });
    return {
      subscribe: (listener: () => void) => {
        const offs = [clusters.subscribe(listener), subscribeIdleArrival(listener), ...servers.map((server) => subscribeServerConsoleState(server, listener))];
        return () => { for (const off of offs) off(); };
      },
      read: () => join(servers.flatMap((server) => {
        const state = getServerConsoleState(server);
        return [state.objectiveRecords, state.objectiveRecordRuntime, state.objectiveRecordNotifications, clusters.get(server), getIdleArrivalIds(server)];
      })),
    };
  }, [clusters, servers]);
  return useSyncExternalStore(subscribe, read, read);
}
