import { fetchGroups, fetchObjectiveRecords } from "./api.js";
import { getServerBootSnapshotsSlot, setServerBootSnapshotsSlot } from "../runtime/server-boot.js";
import type { ServerStore } from "../runtime/server-store.js";
import { getTransitionalServer } from "../runtime/transitional/index.js";

/**
 * 부팅 스냅숏 약속(Objective 목록·그룹).
 * 전역 `window.fetch` 가로채기는 삭제했다(계약 6절). 연결당 동시 요청 예산은
 * 연결 구현과 `ServerStore`가 관리하며, 스냅숏 약속은 `core:boot` 슬롯에 서버별로 보관한다.
 */

export interface BootSnapshots {
  readonly objectiveRecords: ReturnType<typeof fetchObjectiveRecords>;
  readonly groups: Promise<Awaited<ReturnType<typeof fetchGroups>> | null>;
}

let unboundSnapshots: BootSnapshots | null = null;

export function armBootLane(): void {
  // no-op: 전역 fetch 게이트 제거
}

export function bootLanePending(): boolean {
  return false;
}

export function openBootLane(): void {
  // no-op: 전역 fetch 게이트 제거
}

export function afterBootLane(): Promise<void> {
  return Promise.resolve();
}

export function installBootFetchGate(): void {
  // no-op: 전역 window.fetch 가로채기 제거
}

/** 서버 전환·언마운트·`incompatible` 재부팅 시 캐시된 부팅 스냅숏 약속을 비운다. */
export function resetBootSnapshots(targetStore?: ServerStore | null): void {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (store) {
    setServerBootSnapshotsSlot<BootSnapshots>(store, null);
    return;
  }
  unboundSnapshots = null;
}

/** 부팅 시 서버당 한 번. Objective 목록과 그룹을 해당 `ServerStore`로 직접 시작하고, 수화는 호출하는 쪽이 그 서버 버킷에 기록한다. */
export function startBootSnapshots(targetStore?: ServerStore | null): BootSnapshots {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (store) {
    const existing = getServerBootSnapshotsSlot<BootSnapshots>(store);
    if (existing) return existing;
    const created: BootSnapshots = {
      objectiveRecords: fetchObjectiveRecords(null, undefined, store),
      groups: fetchGroups(null, undefined, store).catch(() => null),
    };
    setServerBootSnapshotsSlot(store, created);
    return created;
  }
  if (unboundSnapshots) return unboundSnapshots;
  unboundSnapshots = {
    objectiveRecords: fetchObjectiveRecords(null),
    groups: fetchGroups(null).catch(() => null),
  };
  return unboundSnapshots;
}
