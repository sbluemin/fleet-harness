import { fetchGroups, fetchObjectiveRecords } from "./api.js";
import { getServerBootSnapshotsSlot, setServerBootSnapshotsSlot } from "../runtime/server-boot.js";
import { getActiveServer } from "../runtime/server-bucket.js";
import type { ServerStore } from "../runtime/server-store.js";

/**
 * 부팅 스냅숏 약속(Objective 목록·그룹).
 * 연결당 동시 요청 예산은 연결 구현과 `ServerStore`가 관리하며,
 * 스냅숏 약속은 `core:boot` 슬롯에 서버별로 보관한다.
 */

export interface BootSnapshots {
  readonly objectiveRecords: ReturnType<typeof fetchObjectiveRecords>;
  readonly groups: Promise<Awaited<ReturnType<typeof fetchGroups>> | null>;
  /** 최초 부팅 스냅숏 1회 수화 여부 — 복귀 전환 때 t=0 스냅숏이 최신 SSE 상태를 덮지 않게 막는다. */
  objectiveRecordsHydrated: boolean;
  groupsHydrated: boolean;
}

let unboundSnapshots: BootSnapshots | null = null;

export function bootLanePending(): boolean {
  return false;
}

export function openBootLane(): void {
  // no-op: 요청 예산은 연결 구현과 ServerStore가 관리한다.
}

export function afterBootLane(): Promise<void> {
  return Promise.resolve();
}

/** 서버 전환·언마운트·`incompatible` 재부팅 시 캐시된 부팅 스냅숏 약속을 비운다. */
export function resetBootSnapshots(targetStore?: ServerStore | null): void {
  const store = targetStore === undefined ? getActiveServer() : targetStore;
  if (store) {
    setServerBootSnapshotsSlot<BootSnapshots>(store, null);
    return;
  }
  unboundSnapshots = null;
}

/** 재연결 스냅숏처럼 더 최신의 전체 수화가 끝난 경우, 아직 대기 중인 t=0 부팅 스냅숏 적용을 막는다. */
export function markBootSnapshotsHydrated(targetStore?: ServerStore | null): void {
  const store = targetStore === undefined ? getActiveServer() : targetStore;
  const existing = store ? getServerBootSnapshotsSlot<BootSnapshots>(store) : unboundSnapshots;
  if (!existing) return;
  existing.objectiveRecordsHydrated = true;
  existing.groupsHydrated = true;
}

/** 부팅 시 서버당 한 번. Objective 목록과 그룹을 해당 `ServerStore`로 직접 시작하고, 수화는 호출하는 쪽이 그 서버 버킷에 기록한다. */
export function startBootSnapshots(targetStore?: ServerStore | null): BootSnapshots {
  const store = targetStore === undefined ? getActiveServer() : targetStore;
  if (store) {
    const existing = getServerBootSnapshotsSlot<BootSnapshots>(store);
    if (existing) return existing;
    const objectiveRecords = fetchObjectiveRecords(null, undefined, store);
    const created: BootSnapshots = {
      objectiveRecords,
      groups: fetchGroups(null, undefined, store).catch(() => null),
      objectiveRecordsHydrated: false,
      groupsHydrated: false,
    };
    setServerBootSnapshotsSlot(store, created);
    // 첫 부팅 조회가 실패하면 실패한 약속을 영구 보관하지 않고 비워 다음 복귀·재시도에서 다시 읽게 한다.
    void objectiveRecords.catch(() => {
      if (getServerBootSnapshotsSlot<BootSnapshots>(store) === created) {
        setServerBootSnapshotsSlot<BootSnapshots>(store, null);
      }
    });
    return created;
  }
  if (unboundSnapshots) return unboundSnapshots;
  const objectiveRecords = fetchObjectiveRecords(null);
  const created: BootSnapshots = {
    objectiveRecords,
    groups: fetchGroups(null).catch(() => null),
    objectiveRecordsHydrated: false,
    groupsHydrated: false,
  };
  unboundSnapshots = created;
  void objectiveRecords.catch(() => {
    if (unboundSnapshots === created) unboundSnapshots = null;
  });
  return created;
}
