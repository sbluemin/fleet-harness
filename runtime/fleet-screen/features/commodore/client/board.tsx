import { useMemo, useSyncExternalStore } from "react";
import { focusObjective, machineOfObjective } from "../../../core/client/src/integration/store.js";
import { setMobileDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { getViewModeSnapshot } from "../../../core/client/src/integration/view-mode-store.js";
import { useObjectiveArchive } from "../../../core/client/src/integration/objective-archive.js";
import { getFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreBoardClient, CommodoreBoardObjective, CommodoreBoardSnapshot } from "../../objectives/shared/commodore-board-client.js";
import { readCommodoreList, serverOfCommodore } from "./commodore-list.js";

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
export const serverReached = (server: ServerStore | null) => board?.serverReached(server);
export const readTheater = (commodoreId: string | null, server: ServerStore | null) => commodoreId ? board?.read(commodoreId, server) ?? EMPTY : EMPTY;
export const subscribeObjective = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useObjectiveTheater(commodoreId: string | null) {
  const server = useMachine();
  return useSyncExternalStore(subscribeObjective, () => readTheater(commodoreId, server), () => readTheater(commodoreId, server));
}
/** 미완료 보관 목표도 들어 있는 그 머신의 보관함. 아직 확인할 수 없는 목록과 확인된 빈 목록을 구분한다. */
export function useArchivedObjectiveTitles(): (commodoreId: string) => ReadonlyMap<string, string> | null {
  const { snapshot, revision, error } = useObjectiveArchive();
  const server = useMachine();
  return useMemo(() => {
    if (!snapshot || !Array.isArray(snapshot.entries) || snapshot.revision !== revision || error) return () => null;
    const owners = new Map<string, Map<string, string>>();
    for (const { objectiveRecord: record, location } of snapshot.entries) {
      if (location !== "archived" || record.parentObjectiveId) continue;
      const titles = owners.get(record.commodoreId) ?? new Map<string, string>();
      titles.set(record.id, record.title);
      owners.set(record.commodoreId, titles);
    }
    const empty = new Map<string, string>();
    // 다른 머신에 사는 사령관의 보관 목표는 없다고 단정하지 않는다.
    return (commodoreId: string) => owners.get(commodoreId) ?? (readCommodoreList(server).some((row) => row.commodoreId === commodoreId) ? empty : null);
  }, [server, snapshot, revision, error]);
}
export const finishedObjectives = (commodoreId: string, server: ServerStore | null = serverOfCommodore(commodoreId)) => board?.finished(commodoreId, server) ?? NO_OBJECTIVES;
export const finishedObjectivesLoaded = (commodoreId: string, server: ServerStore | null = serverOfCommodore(commodoreId)) => board?.finishedLoaded(commodoreId, server) ?? false;
export const loadFinishedObjectives = (commodoreId: string, server: ServerStore | null = serverOfCommodore(commodoreId)) => board?.loadFinished(commodoreId, server);
export const subscribeFinishedObjectivesStore = (listener: () => void) => { finishedListeners.add(listener); return () => { finishedListeners.delete(listener); }; };
/** `server`를 생략하면 함대의 모든 머신에서 찾는다. */
export function findFinishedObjective(id: string, server?: ServerStore | null): CommodoreBoardObjective | null {
  for (const machine of server === undefined ? getFleetMachines() : [server]) {
    const found = board?.findFinished(id, machine);
    if (found) return found;
  }
  return null;
}
export const goToObjective = (id: string, theaterId: string, server: ServerStore | null) => board?.openObjective(id, theaterId, server);
export const openObjectiveFromCluster = (theaterId: string | undefined, objectiveId: string | undefined, server: ServerStore | null) => board?.openObjectiveFromCluster(theaterId, objectiveId, server);
export const openObjectiveOnPhone = (objectiveId: string, theaterId: string | undefined, server: ServerStore | null) => board?.openObjectiveOnPhone(objectiveId, theaterId, server);
export const renderObjectiveAvatar = (commodoreId: string, objectiveId: string, size: number) => board?.renderObjectiveAvatar(commodoreId, objectiveId, size) ?? null;
export const renderHandedFollowup = (objectiveId: string, options: Parameters<CommodoreBoardClient["renderHandedFollowup"]>[1]) => board?.renderHandedFollowup(objectiveId, options) ?? null;
export const renderInboxDetail = (objectiveId: string, kind: Parameters<CommodoreBoardClient["renderInboxDetail"]>[1], options: Parameters<CommodoreBoardClient["renderInboxDetail"]>[2]) => board?.renderInboxDetail(objectiveId, kind, options) ?? null;
export const renderInboxQuick = (objectiveId: string, kind: Parameters<CommodoreBoardClient["renderInboxQuick"]>[1], options: Parameters<CommodoreBoardClient["renderInboxQuick"]>[2]) => board?.renderInboxQuick(objectiveId, kind, options) ?? null;
export const extendObjective = (objectiveId: string, language: "en" | "ko", context: string, server: ServerStore | null): Promise<void> => (board ? board.extend(objectiveId, language, context, server) : Promise.reject(new Error("objectives_unavailable")));
export const isRunningObjective = (objective: CommodoreBoardObjective) => objective.running;
export const isCommodoreWaiting = (objective: CommodoreBoardObjective) => objective.waiting;

/** 목표 자체의 장소를 표시 문맥으로 쓰되, 소유 UUID를 Theater 자리로 넘기지 않는다. */
export function openOwnedObjectiveOnPhone(commodoreId: string, objectiveId: string, server: ServerStore | null = serverOfCommodore(commodoreId)): void {
  const objective = readTheater(commodoreId, server).objectives.find((row) => row.id === objectiveId) ?? findFinishedObjective(objectiveId, server);
  board?.openObjectiveOnPhone(objectiveId, objective?.theaterId, server);
}

export function openCommanderOnPhone(commodoreId: string, objectiveId: string): void {
  const server = machineOfObjective(objectiveId);
  if (!server) {
    openOwnedObjectiveOnPhone(commodoreId, objectiveId);
    return;
  }
  setMobileDestination({ kind: "home" });
  focusObjective(objectiveId, { server });
}

/** 폰의 기존 착지 예약은 유지하고, 데스크톱 출처 링크는 목표 대화로 간다. */
export const revealObjective = (input: { readonly objectiveId: string }, server: ServerStore | null) => {
  if (getViewModeSnapshot().effective === "mobile") board?.revealObjective(input, server);
  else board?.openObjectiveFromCluster(undefined, input.objectiveId, server);
};
