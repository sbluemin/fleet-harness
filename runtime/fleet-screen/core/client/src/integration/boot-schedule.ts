import { fetchObjectiveRecords } from "./api.js";
import { getServerBootSnapshotsSlot, setServerBootSnapshotsSlot } from "../runtime/server-boot.js";
import type { ServerStore } from "../runtime/server-store.js";

/** 부팅 때 서버당 한 번 읽는 Objective 목록. 약속은 `core:boot` 슬롯에 서버별로 보관한다. */
export interface BootSnapshots {
  readonly objectiveRecords: ReturnType<typeof fetchObjectiveRecords>;
  /** 최초 1회 수화 여부. t=0 스냅숏이 그 뒤의 실시간 상태를 덮지 않게 막는다. */
  objectiveRecordsHydrated: boolean;
}

/** 재연결 스냅숏처럼 더 최신의 전체 수화가 끝났으면, 아직 기다리는 t=0 스냅숏은 적용하지 않는다. */
export function markBootSnapshotsHydrated(store: ServerStore): void {
  const existing = getServerBootSnapshotsSlot<BootSnapshots>(store);
  if (existing) existing.objectiveRecordsHydrated = true;
}

export function startBootSnapshots(store: ServerStore): BootSnapshots {
  const existing = getServerBootSnapshotsSlot<BootSnapshots>(store);
  if (existing) return existing;
  const objectiveRecords = fetchObjectiveRecords(null, undefined, store);
  const created: BootSnapshots = { objectiveRecords, objectiveRecordsHydrated: false };
  setServerBootSnapshotsSlot(store, created);
  // 실패한 약속은 비워 다음 연결에서 다시 읽게 한다.
  void objectiveRecords.catch(() => {
    if (getServerBootSnapshotsSlot<BootSnapshots>(store) === created) setServerBootSnapshotsSlot<BootSnapshots>(store, null);
  });
  return created;
}
