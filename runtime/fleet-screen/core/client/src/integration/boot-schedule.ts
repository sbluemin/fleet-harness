import { fetchGroups, fetchObjectiveRecords } from "./api.js";

/**
 * 부팅 스냅숏 약속(Objective 목록·그룹).
 * 전역 `window.fetch` 가로채기는 삭제했다(계약 6절). 연결당 동시 요청 예산은
 * 연결 구현과 `ServerStore`가 관리한다.
 */

export interface BootSnapshots {
  readonly objectiveRecords: ReturnType<typeof fetchObjectiveRecords>;
  readonly groups: Promise<Awaited<ReturnType<typeof fetchGroups>> | null>;
}

let snapshots: BootSnapshots | null = null;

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

/** 서버 전환·언마운트 시 캐시된 부팅 스냅숏 약속을 비운다. */
export function resetBootSnapshots(): void {
  snapshots = null;
}

/** 부팅 시 한 번. Objective 목록과 그룹을 연결 객체로 시작하고, 수화는 호출하는 쪽이 한다. */
export function startBootSnapshots(): BootSnapshots {
  if (snapshots) return snapshots;
  snapshots = {
    objectiveRecords: fetchObjectiveRecords(null),
    groups: fetchGroups(null).catch(() => null),
  };
  return snapshots;
}
