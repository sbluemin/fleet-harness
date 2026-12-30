// 보관함의 클라이언트 상태(`core:archive`, 서버별 `ServerStore.retain` 분리) — 사이드바의 「보관함 N」,
// 설정에서 읽는 보관 목록.
//
// 보관된 Objective은 일반 Objective 목록에 없다(Core가 별도 저장소에 둔다). 그래서 이 모듈은 일반 스토어에
// 보관 노드를 섞지 않고 서버마다 자기 스냅숏만 든다. 수와 revision은 SSE(objectiveRecord:archive-changed)가
// 알려 주고, 목록 본문은 시트가 열려 있을 때만 다시 읽는다.

import { useMemo, useSyncExternalStore } from "react";
import { getServerConsoleState, requestObjectiveKeyboardFocus, setActiveObjective } from "./store.js";
import { closeConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";

import { OBJECTIVE_ARCHIVE_CHANGED_EVENT, OBJECTIVE_CLUSTER_CHANGED_EVENT, type ObjectiveArchiveSnapshot } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { fetchObjectiveArchive } from "../../../../features/execution/client/objective-records.js";
import { getFleetMachines, subscribeFleet } from "../runtime/fleet.js";
import { useMachine } from "../runtime/machine-scope.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import { createServerBucket } from "../runtime/server-bucket.js";
import { isConnectionStoppedError, type ServerStore } from "../runtime/server-store.js";
import { memoize } from "./fleet-machines.js";
import { createListenerSet } from "./listener-set.js";
import { subscribeServerConsoleOpen, subscribeServerConsoleChannel } from "./objective-records-sse.js";

export const OBJECTIVE_ARCHIVE_RETAIN_KEY = "core:archive";

export interface ArchiveState {
  readonly total: number;
  readonly revision: number;
  /** 마지막으로 읽은 목록. 시트를 한 번도 열지 않았으면 null. */
  readonly snapshot: ObjectiveArchiveSnapshot | null;
  readonly loading: boolean;
  readonly error: boolean;
}

interface ArchiveBucket {
  readonly server: ServerStore | null;
  state: ArchiveState;
  inflight: Promise<void> | null;
  refetchAfterInflight: boolean;
  viewers: number;
  installed: boolean;
  cleanup: (() => void) | null;
}

const INITIAL_ARCHIVE_STATE: ArchiveState = {
  total: 0,
  revision: -1,
  snapshot: null,
  loading: false,
  error: false,
};

const listeners = createListenerSet();

function createArchiveBucket(server: ServerStore | null): ArchiveBucket {
  return {
    server,
    state: INITIAL_ARCHIVE_STATE,
    inflight: null,
    refetchAfterInflight: false,
    viewers: 0,
    installed: false,
    cleanup: null,
  };
}

const buckets = createServerBucket<ArchiveBucket>({
  key: OBJECTIVE_ARCHIVE_RETAIN_KEY,
  create: (store) => createArchiveBucket(store),
  dispose: (bucket) => {
    bucket.cleanup?.();
    bucket.cleanup = null;
    bucket.installed = false;
    bucket.inflight = null;
    bucket.refetchAfterInflight = false;
    bucket.state = INITIAL_ARCHIVE_STATE;
  },
});

function setBucketState(bucket: ArchiveBucket, next: Partial<ArchiveState>): void {
  bucket.state = { ...bucket.state, ...next };
  listeners.emit();
}

/** 함대의 어느 머신이든 보관함이 바뀌면 부른다. */
export const subscribeObjectiveArchive = listeners.subscribe;

export function getObjectiveArchiveState(server: ServerStore | null): ArchiveState {
  return buckets.of(server).state;
}

/** 가장 가까운 `MachineScope`의 보관함. */
export function useObjectiveArchive(): ArchiveState {
  const machine = useMachine();
  const read = () => getObjectiveArchiveState(machine);
  return useSyncExternalStore(subscribeObjectiveArchive, read, read);
}

export interface MachineArchive {
  readonly server: ServerStore | null;
  readonly archive: ArchiveState;
}

/** 연결 없는 단독 시험에서는 머신 없는 보관함 하나를 읽는다. */
const archivedServers = (): readonly (ServerStore | null)[] => { const machines = getFleetMachines(); return machines.length > 0 ? machines : [null]; };

/** 함대의 모든 머신의 보관함. 대표가 맨 앞이다. */
export function useFleetArchives(): readonly MachineArchive[] {
  const read = useMemo(() => {
    const build = memoize(() => archivedServers().map((server): MachineArchive => ({ server, archive: getObjectiveArchiveState(server) })));
    return () => build(archivedServers().flatMap((server) => [server, getObjectiveArchiveState(server)]));
  }, []);
  return useSyncExternalStore(subscribeFleetArchives, read, read);
}

function subscribeFleetArchives(listener: () => void): () => void {
  const offs = [subscribeObjectiveArchive(listener), subscribeFleet(listener)];
  return () => { for (const off of offs) off(); };
}

function refreshBucket(bucket: ArchiveBucket): Promise<void> {
  if (bucket.server && !isServerBootAuthorized(bucket.server)) {
    return Promise.resolve();
  }
  if (bucket.inflight) {
    bucket.refetchAfterInflight = true;
    return bucket.inflight;
  }
  setBucketState(bucket, { loading: true });
  bucket.inflight = (async () => {
    do {
      bucket.refetchAfterInflight = false;
      try {
        const snapshot = await fetchObjectiveArchive(undefined, undefined, bucket.server);
        setBucketState(bucket, { snapshot, total: snapshot.total, revision: snapshot.revision, loading: false, error: false });
      } catch (error: unknown) {
        if (isConnectionStoppedError(error)) {
          setBucketState(bucket, { loading: false });
        } else {
          setBucketState(bucket, { loading: false, error: true });
        }
      }
    } while (bucket.refetchAfterInflight);
  })().finally(() => {
    bucket.inflight = null;
    if (bucket.refetchAfterInflight) {
      bucket.refetchAfterInflight = false;
      return refreshBucket(bucket);
    }
  });
  return bucket.inflight;
}

/** 보관 목록을 다시 읽는다. 겹친 요청은 하나로 모으고, 그 사이 바뀐 것이 있으면 한 번 더 읽는다. */
export function refreshObjectiveArchive(server: ServerStore | null): Promise<void> {
  return refreshBucket(buckets.of(server));
}

/** 설정의 보관함이 보이는 동안 해당 서버의 묶음 변경도 즉시 다시 읽는다. */
export function observeArchiveSection(server: ServerStore | null): () => void {
  const bucket = buckets.of(server);
  bucket.viewers += 1;
  void refreshBucket(bucket);
  return () => { bucket.viewers -= 1; };
}

/** 명시적 열기는 그 Theater의 대화를 가운데에 세운다. 일반 focusObjective의 자동 Resume 제스처를 만들지 않는다. */
export function openRestoredObjective(id: string, server: ServerStore | null): boolean {
  const node = getServerConsoleState(server).objectiveRecords.find((objectiveRecord) => objectiveRecord.id === id);
  if (!node) return false;
  closeConversationSurface();
  setActiveObjective(node.id, { server });
  requestObjectiveKeyboardFocus(node.id);
  return true;
}

function readArchiveChanged(payload: unknown): { readonly revision: number; readonly total: number } | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.revision !== "number" || typeof record.total !== "number") return null;
  return { revision: record.revision, total: record.total };
}

/**
 * 특정 서버에 보관함 SSE 구독과 최초 1회 조회를 설치한다(서버당 idempotent).
 * 미개봉·정지 서버(`!isServerBootAuthorized`)에서는 아무것도 하지 않는다.
 */
export function ensureServerObjectiveArchiveInstalled(store: ServerStore): void {
  if (!isServerBootAuthorized(store)) return;
  const bucket = buckets.of(store);
  if (bucket.installed) return;
  bucket.installed = true;
  const onChanged = (payload: unknown) => {
    const changed = readArchiveChanged(payload);
    if (!changed) return;
    if (changed.revision === bucket.state.revision && changed.total === bucket.state.total) return;
    setBucketState(bucket, { total: changed.total, revision: changed.revision });
    if (bucket.viewers > 0 || bucket.state.snapshot !== null) void refreshBucket(bucket);
  };
  const offChanged = subscribeServerConsoleChannel(store, OBJECTIVE_ARCHIVE_CHANGED_EVENT, onChanged);
  const offCluster = subscribeServerConsoleChannel(store, OBJECTIVE_CLUSTER_CHANGED_EVENT, () => {
    if (bucket.viewers > 0) void refreshBucket(bucket);
  });
  const offOpen = subscribeServerConsoleOpen(store, () => {
    void refreshBucket(bucket);
  });
  bucket.cleanup = () => {
    offChanged();
    offCluster();
    offOpen();
  };
  void refreshBucket(bucket);
}
