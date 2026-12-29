import { useMemo, useSyncExternalStore } from "react";
import { focusObjective, getState } from "../../../core/client/src/integration/store.js";
import { setMobileDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { getViewModeSnapshot } from "../../../core/client/src/integration/view-mode-store.js";
import { useObjectiveArchive } from "../../../core/client/src/integration/objective-archive.js";
import { useOtherServer } from "../../../core/client/src/runtime/other-server.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreBoardClient, CommodoreBoardObjective, CommodoreBoardSnapshot } from "../../objectives/shared/commodore-board-client.js";

let board: CommodoreBoardClient | null = null;
const EMPTY: CommodoreBoardSnapshot = { loaded: false, objectives: [] };
const NO_OBJECTIVES: readonly CommodoreBoardObjective[] = [];
const listeners = new Set<() => void>();
const finishedListeners = new Set<() => void>();
const announce = () => { for (const listener of listeners) listener(); };
const announceFinished = () => { for (const listener of finishedListeners) listener(); };
export function installCommodoreBoard(next: CommodoreBoardClient | null): () => void {
  board = next;
  const off = next?.subscribe(announce);
  const offFinished = next?.subscribeFinished(announceFinished);
  announce(); announceFinished();
  return () => { off?.(); offFinished?.(); if (board === next) { board = null; announce(); announceFinished(); } };
}
export const serverReached = () => board?.serverReached();
export const readTheater = (commodoreId: string | null, server?: ServerStore) => commodoreId ? board?.read(commodoreId, server) ?? EMPTY : EMPTY;
export const subscribeObjective = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useObjectiveTheater(commodoreId: string | null) {
  const server = useOptionalActiveServerStore() ?? undefined;
  return useSyncExternalStore(subscribeObjective, () => readTheater(commodoreId, server), () => readTheater(commodoreId, server));
}
/** 미완료 보관 목표도 들어 있는 서버별 보관함. 아직 확인할 수 없는 목록과 확인된 빈 목록을 구분한다. */
export function useArchivedObjectiveTitles(): (commodoreId: string) => ReadonlyMap<string, string> | null {
  const { snapshot, revision, error } = useObjectiveArchive();
  // 보관함은 화면의 서버 것만 읽는다. 다른 머신의 보관 목표는 없다고 단정하지 않는다.
  const other = useOtherServer() !== null;
  return useMemo(() => {
    if (other || !snapshot || !Array.isArray(snapshot.entries) || snapshot.revision !== revision || error) return () => null;
    const owners = new Map<string, Map<string, string>>();
    for (const { objectiveRecord: record, location } of snapshot.entries) {
      if (location !== "archived" || record.parentObjectiveId) continue;
      const titles = owners.get(record.commodoreId) ?? new Map<string, string>();
      titles.set(record.id, record.title);
      owners.set(record.commodoreId, titles);
    }
    const empty = new Map<string, string>();
    return (commodoreId: string) => owners.get(commodoreId) ?? empty;
  }, [other, snapshot, revision, error]);
}
export const finishedObjectives = (commodoreId: string, server?: ServerStore) => board?.finished(commodoreId, server) ?? NO_OBJECTIVES;
export const finishedObjectivesLoaded = (commodoreId: string, server?: ServerStore) => board?.finishedLoaded(commodoreId, server) ?? false;
export const loadFinishedObjectives = (commodoreId: string, server?: ServerStore) => board?.loadFinished(commodoreId, server);
export const subscribeFinishedObjectivesStore = (listener: () => void) => { finishedListeners.add(listener); return () => { finishedListeners.delete(listener); }; };
export const findFinishedObjective = (id: string, server?: ServerStore) => board?.findFinished(id, server) ?? null;
export const goToObjective = (id: string, theaterId: string, done?: boolean) => board?.openObjective(id, theaterId, done);
export const openObjectiveFromCluster = (theaterId?: string, objectiveId?: string) => board?.openObjectiveFromCluster(theaterId, objectiveId);
export const openObjectiveOnPhone = (objectiveId: string, theaterId?: string) => board?.openObjectiveOnPhone(objectiveId, theaterId);
export const renderObjectiveAvatar = (commodoreId: string, objectiveId: string, size: number) => board?.renderObjectiveAvatar(commodoreId, objectiveId, size) ?? null;
export const renderHandedFollowup = (objectiveId: string, options: Parameters<CommodoreBoardClient["renderHandedFollowup"]>[1]) => board?.renderHandedFollowup(objectiveId, options) ?? null;
export const renderInboxDetail = (objectiveId: string, kind: Parameters<CommodoreBoardClient["renderInboxDetail"]>[1], options: Parameters<CommodoreBoardClient["renderInboxDetail"]>[2]) => board?.renderInboxDetail(objectiveId, kind, options) ?? null;
export const renderInboxQuick = (objectiveId: string, kind: Parameters<CommodoreBoardClient["renderInboxQuick"]>[1], options: Parameters<CommodoreBoardClient["renderInboxQuick"]>[2]) => board?.renderInboxQuick(objectiveId, kind, options) ?? null;
export const extendObjective = (objectiveId: string, language: "en" | "ko", context: string): Promise<void> => (board ? board.extend(objectiveId, language, context) : Promise.reject(new Error("objectives_unavailable")));
export const isRunningObjective = (objective: CommodoreBoardObjective) => objective.running;
export const isCommodoreWaiting = (objective: CommodoreBoardObjective) => objective.waiting;

/** 목표 자체의 장소를 표시 문맥으로 쓰되, 소유 UUID를 Theater 자리로 넘기지 않는다. */
export function openOwnedObjectiveOnPhone(commodoreId: string, objectiveId: string): void {
  const objective = board?.read(commodoreId).objectives.find((row) => row.id === objectiveId) ?? board?.findFinished(objectiveId);
  board?.openObjectiveOnPhone(objectiveId, objective?.theaterId);
}

export function openCommanderOnPhone(commodoreId: string, objectiveId: string): void {
  if (!getState().objectiveRecords.some((record) => record.id === objectiveId && record.commodoreId === commodoreId)) {
    openOwnedObjectiveOnPhone(commodoreId, objectiveId);
    return;
  }
  setMobileDestination({ kind: "home" });
  focusObjective(objectiveId);
}

/** 폰의 기존 착지 예약은 유지하고, 데스크톱 출처 링크는 목표 대화로 간다. */
export const revealObjective = (input: { readonly objectiveId: string }) => {
  if (getViewModeSnapshot().effective === "mobile") board?.revealObjective(input);
  else board?.openObjectiveFromCluster(undefined, input.objectiveId);
};
