// 보관함의 클라이언트 상태(`core:archive`, 서버별 `ServerStore.retain` 분리) — 사이드바의 「보관함 N」,
// 설정에서 읽는 보관 목록.
//
// 보관된 Objective은 일반 Objective 목록에 없다(Core가 별도 저장소에 둔다). 그래서 이 모듈은 일반 스토어에
// 보관 노드를 섞지 않고 서버마다 자기 스냅숏만 든다. 수와 revision은 SSE(objectiveRecord:archive-changed)가
// 알려 주고, 목록 본문은 시트가 열려 있을 때만 다시 읽는다.

import { useSyncExternalStore } from "react";
import { getState, requestObjectiveKeyboardFocus, setActiveObjective } from "./store.js";
import { closeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { closeConversationSurface } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";

import { OBJECTIVE_ARCHIVE_CHANGED_EVENT, OBJECTIVE_CLUSTER_CHANGED_EVENT, type ObjectiveArchiveSnapshot } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { fetchObjectiveArchive } from "../../../../features/execution/client/objective-records.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import { createServerBucket } from "../runtime/server-bucket.js";
import { isConnectionStoppedError, type ServerStore } from "../runtime/server-store.js";
import { createListenerSet } from "./listener-set.js";
import { subscribeServerConsoleActiveOpen, subscribeServerConsoleChannel } from "./objective-records-sse.js";

export const OBJECTIVE_ARCHIVE_RETAIN_KEY = "core:archive";

interface ArchiveState {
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

function getBucket(targetStore?: ServerStore | null): ArchiveBucket {
  return buckets.current(targetStore);
}

function setBucketState(bucket: ArchiveBucket, next: Partial<ArchiveState>): void {
  bucket.state = { ...bucket.state, ...next };
  if (bucket.server === buckets.activeServer()) listeners.emit();
}

export const subscribeObjectiveArchive = listeners.subscribe;

export function getObjectiveArchiveState(targetStore?: ServerStore | null): ArchiveState {
  return getBucket(targetStore).state;
}

export function useObjectiveArchive(): ArchiveState {
  return useSyncExternalStore(subscribeObjectiveArchive, () => getObjectiveArchiveState(), () => getObjectiveArchiveState());
}

/** 활성 서버 전환 시 열려 있던 보관함 시트를 정리하고 구독자가 새 서버의 보관함 상태를 읽게 알린다. */
export function notifyObjectiveArchiveActiveServerChanged(): void {
  listeners.emit();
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
  const runFetch = (): Promise<ObjectiveArchiveSnapshot> => {
    if (!bucket.server) {
      return fetchObjectiveArchive();
    }
    return bucket.server.request("/api/v1/objectives/records/archive").then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json() as ObjectiveArchiveSnapshot;
    });
  };
  bucket.inflight = (async () => {
    do {
      bucket.refetchAfterInflight = false;
      try {
        const snapshot = await runFetch();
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
export function refreshObjectiveArchive(targetStore?: ServerStore | null): Promise<void> {
  return refreshBucket(getBucket(targetStore));
}

/** 설정의 보관함이 보이는 동안 해당 서버의 묶음 변경도 즉시 다시 읽는다. */
export function observeArchiveSection(server: ServerStore | null): () => void {
  const bucket = getBucket(server);
  bucket.viewers += 1;
  void refreshBucket(bucket);
  return () => { bucket.viewers -= 1; };
}

/** 명시적 열기는 그 Theater의 대화를 가운데에 세운다. 일반 focusObjective의 자동 Resume 제스처를 만들지 않는다. */
export function openRestoredObjective(id: string): boolean {
  const node = getState().objectiveRecords.find((objectiveRecord) => objectiveRecord.id === id);
  if (!node) return false;
  closeCommandBoard();
  closeConversationSurface();
  setActiveObjective(node.id);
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
  const bucket = getBucket(store);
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
  const offActiveOpen = subscribeServerConsoleActiveOpen(store, () => {
    void refreshBucket(bucket);
  });
  bucket.cleanup = () => {
    offChanged();
    offCluster();
    offActiveOpen();
  };
  void refreshBucket(bucket);
}

/**
 * 앱이 한 번 부른다. 활성 `ServerStore`가 묶여 있으면 서버별 설치(`ensureServerObjectiveArchiveInstalled`)를
 * 위임해 전환 너머 보관함 스냅숏을 유지하고, 미바인딩 테스트에서는 전달받은 채널 구독자에 직접 붙는다.
 */
export function installObjectiveArchive(subscribeConsoleChannel: (channel: string, listener: (payload: unknown) => void) => () => void): () => void {
  const store = buckets.activeServer();
  if (store) {
    ensureServerObjectiveArchiveInstalled(store);
    return () => undefined;
  }
  const bucket = buckets.unbound;
  const onChanged = (payload: unknown) => {
    const changed = readArchiveChanged(payload);
    if (!changed) return;
    if (changed.revision === bucket.state.revision && changed.total === bucket.state.total) return;
    setBucketState(bucket, { total: changed.total, revision: changed.revision });
    if (bucket.viewers > 0 || bucket.state.snapshot !== null) void refreshBucket(bucket);
  };
  const offChanged = subscribeConsoleChannel(OBJECTIVE_ARCHIVE_CHANGED_EVENT, onChanged);
  const offCluster = subscribeConsoleChannel(OBJECTIVE_CLUSTER_CHANGED_EVENT, () => {
    if (bucket.viewers > 0) void refreshBucket(bucket);
  });
  void refreshBucket(bucket);
  return () => { offChanged(); offCluster(); };
}
