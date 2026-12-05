import { useMemo, useSyncExternalStore } from "react";

import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { objectiveRecordOrderFromNodes } from "../../../../core/client/src/integration/store.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../execution/client/objective-marks.js";
import { commanderObjectiveId, indexClusters, useClusterIndex } from "../objective-clusters.js";
import type { ObjectiveCluster } from "../../../objectives/shared/objective-clusters.js";
import { buildTheaterEntries, sideBarRowItems } from "../sidebar/side-bar-cluster-row.js";
import { sortCommanderRows } from "./commander-sort.js";

/** 시작 전 행 — fresh 글리프이고 사람에게 넘긴 항목이 없는 목표. */
export function isNotStartedRow(row: { readonly glyph?: string; readonly personTurnAt?: number } | undefined): boolean {
  return row?.glyph === "fresh" && row.personTurnAt === undefined;
}

/** 좌측 사이드바(로컬·원격)에 남길 진행 중 행 — 시작 전(사람 차례 제외)과 완료는 뺀다. */
export function isActiveSidebarRow(row: { readonly glyph?: string; readonly personTurnAt?: number } | undefined): boolean {
  return !isNotStartedRow(row) && row?.glyph !== "done";
}

/**
 * 가운데 objectiveId가 이 사령관의 지휘관인가 — 시작 전(avatarObjectiveId)·완료 포함.
 * 작업 탭의 행 펼치기와 레일 유지가 함께 읽는 판정이다. 묶음 선언이 없는 Objective 은 지휘관이 아니다.
 */
export function isCommanderObjective(clusters: readonly ObjectiveCluster[], commodoreId: string, objectiveId: string): boolean {
  for (const layout of indexClusters(clusters).rows) {
    if (commanderObjectiveId(layout.cluster) !== objectiveId) continue;
    if (layout.cluster.commodoreId === undefined || layout.cluster.commodoreId === commodoreId) return true;
  }
  return false;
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

/**
 * 데스크톱과 폰의 지휘관 명단 — 시작 전·진행·검토·완료를 구역으로 나누지 않고
 * 고정 정렬(답할 항목 우선 → 진행률 내림차순 → 최근 활동순) 하나의 목록으로 돌려준다.
 */
export function useCommanderRows(commodoreId: string, selectedId: string | null) {
  const state = useConsoleState();
  const clusterIndex = useClusterIndex();
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, getIdleArrivalIds, getIdleArrivalIds);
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
    return sideBarRowItems(entries, clusterIndex, new Set(records.map((objectiveRecord) => objectiveRecord.id)), commodoreId);
  }, [clusterIndex, commodoreId, idleArrivalIds, selectedId, state.objectiveRecordNotifications, state.objectiveRecordRuntime, state.objectiveRecords]);
  const sorted = useMemo(() => sortCommanderRows(items), [items]);
  return { sorted };
}
