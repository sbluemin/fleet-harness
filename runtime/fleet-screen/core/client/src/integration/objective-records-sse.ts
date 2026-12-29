import type { ServerEventStream } from "../../../../slots/index.js";
import { OBJECTIVE_CLUSTER_CHANGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { refreshCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { getServerStorePresence } from "../runtime/server-presence.js";
import { getActiveServer } from "../runtime/server-bucket.js";
import { getServerBootState, isServerBootAuthorized } from "../runtime/server-boot.js";
import { isConnectionStoppedError, type ServerStore } from "../runtime/server-store.js";
import { holdWatchedServer, isServerWatched, releaseWatchedServer } from "../runtime/server-watch.js";
import { fetchObserverStatus, fetchObjectiveRecords } from "./api.js";
import { markBootSnapshotsHydrated } from "./boot-schedule.js";
import { reconcileDesktopTitleBarOverlay } from "./desktop-shell.js";
import {
  applyServerObserverStatus,
  applyServerObjectiveRemoved,
  applyServerObjectiveUpdate,
  getServerConsoleState,
  hydrateServerObjectiveRecords,
  setServerConnectionState,
} from "./store.js";
import type { ObjectiveRecord } from "./types.js";

/**
 * 통합 실시간 이벤트 WebSocket 소비자(`core:sse`, 서버별 `ServerStore.retain` 분리).
 *
 * - 각 서버가 자신의 `ServerSseController`를 `ServerStore.retain("core:sse", ...)`에 보관한다.
 * - 스트림은 `store.events()`로 열어 연결당 단일 `"events"` WebSocket을 공유하며, 활성 서버 전환 시 닫지 않고
 *   백그라운드에서 유지하고 오직 `ServerStore.dispose()`(목록 이탈·언마운트)나
 *   명시적 `disconnectObjectiveRecordsSse()`에서만 닫는다.
 * - 프레임 배달과 재연결 스냅숏·상태 기록은 전역 묶음(`getActiveServer()`)을 거치지 않고
 *   항상 `store` 버킷(`getBucket(store)`)에 명시적으로 기록하며, 활성 화면 구독자 알림만 `store.ts`의
 *   `emitBucket`과 전역 리스너 계층에서 분리 처리한다.
 */

export const CONSOLE_SSE_RETAIN_KEY = "core:sse";

/** `wake`·짧은 끊김에서 연결 표시(끊김 띠·상태 점·레일 베일)가 번쩍이지 않도록 기다리는 유예(ms, canary `FRESHNESS_GRACE_MS` 기준). */
export const STREAM_RECONNECT_GRACE_MS = 1_500;

type ChannelListener = (payload: unknown) => void;
type ReconnectListener = () => void;
type LiveChannelListener = (payload: unknown, store: ServerStore) => void;
type LiveReconnectListener = (store: ServerStore) => void;

const globalChannelListeners = new Map<string, Set<ChannelListener>>();
const globalReconnectListeners = new Set<ReconnectListener>();
/** 화면의 서버와 지켜보는 서버 모두에서 받는 구독자. 어느 서버의 사건인지 함께 받아 그 서버 버킷에만 쓴다. */
const liveChannelListeners = new Map<string, Set<LiveChannelListener>>();
const liveReconnectListeners = new Set<LiveReconnectListener>();
const liveControllers = new Set<ServerSseController>();
/** 정지·미개봉 서버로 전환한 뒤, 그 서버가 처음 open에 닿을 때 전역 재연결 알림을 1회 울리기 위한 보류 집합. */
const pendingActivationGlobalRefresh = new WeakSet<ServerStore>();

/** 전환 직후 첫 페인트를 막지 않도록 전역 재연결 알림을 다음 페인트 뒤로 미루는 단일 예약 상태. */
let switchGlobalNotifyGeneration = 0;
let pendingSwitchGlobalNotifyStore: ServerStore | null = null;
let pendingSwitchGlobalNotifyRaf: number | null = null;
let pendingSwitchGlobalNotifyTimer: ReturnType<typeof setTimeout> | null = null;

interface ServerSseController {
  readonly store: ServerStore;
  activeStream: ServerEventStream | null;
  unsubscribeStreamState: (() => void) | null;
  unsubscribeConnectionStatus: (() => void) | null;
  streamListenerCleanups: Array<() => void>;
  attachedChannels: Set<string>;
  readonly serverChannelListeners: Map<string, Set<ChannelListener>>;
  readonly serverReconnectListeners: Set<ReconnectListener>;
  readonly serverActiveOpenListeners: Set<ReconnectListener>;
  connectionGeneration: number;
  statusRefreshInFlight: Promise<void> | null;
  statusRefreshPending: boolean;
  hasOpenedOnce: boolean;
  needsReconnectNotify: boolean;
  needsSnapshotRefreshOnActivate: boolean;
  pendingDropTimer: ReturnType<typeof setTimeout> | null;
  pendingDropState: "connecting" | "offline" | null;
  connect(options?: { readonly snapshotsAlreadyRefreshed?: boolean; readonly reuseExisting?: boolean }): void;
  reconnectNow(): void;
  refreshObserverStatus(): void;
  attachChannel(channel: string): void;
  flushPendingActivationRefresh(options?: { readonly deferGlobal?: boolean }): boolean;
  disconnect(): void;
  dispose(): void;
}

function isHaltedConnectionStatus(status: string): boolean {
  return status === "closed" || status === "unauthorized" || status === "incompatible";
}

function createServerSseController(store: ServerStore): ServerSseController {
  // 활성 여부 확인은 미분리 전역 채널·재연결 알림과 비활성 서버 선제 HTTP 조회 억제에만 쓰며,
  // 코어 스토어 프레임 배달과 응답 기록은 전역 묶음을 거치지 않고 항상 `store` 버킷으로 직행한다.
  const isActive = (): boolean => getActiveServer() === store;
  const readConsoleState = () => getServerConsoleState(store);
  const setConnState = (next: "connecting" | "live" | "offline"): void => {
    setServerConnectionState(store, next);
  };

  const controller: ServerSseController = {
    store,
    activeStream: null,
    unsubscribeStreamState: null,
    unsubscribeConnectionStatus: null,
    streamListenerCleanups: [],
    attachedChannels: new Set(),
    serverChannelListeners: new Map(),
    serverReconnectListeners: new Set(),
    serverActiveOpenListeners: new Set(),
    connectionGeneration: 0,
    statusRefreshInFlight: null,
    statusRefreshPending: false,
    hasOpenedOnce: false,
    needsReconnectNotify: false,
    needsSnapshotRefreshOnActivate: false,
    pendingDropTimer: null,
    pendingDropState: null,

    attachChannel(channel: string): void {
      const stream = controller.activeStream;
      if (!stream || controller.attachedChannels.has(channel)) return;
      controller.attachedChannels.add(channel);
      const off = stream.on(channel, (rawData) => {
        if (controller.activeStream !== stream) return;
        let payload: unknown = null;
        try {
          payload = JSON.parse(rawData);
        } catch {
          return;
        }
        for (const listener of controller.serverChannelListeners.get(channel) ?? []) {
          try {
            listener(payload);
          } catch (error) {
            console.error(`Console server channel listener failed: ${channel}`, error);
          }
        }
        if (isActive()) {
          for (const listener of globalChannelListeners.get(channel) ?? []) {
            try {
              listener(payload);
            } catch (error) {
              console.error(`Console channel listener failed: ${channel}`, error);
            }
          }
        }
        if (isActive() || isServerWatched(store)) {
          for (const listener of liveChannelListeners.get(channel) ?? []) {
            try {
              listener(payload, store);
            } catch (error) {
              console.error(`Console live channel listener failed: ${channel}`, error);
            }
          }
        }
      });
      controller.streamListenerCleanups.push(off);
    },

    connect(options?: { readonly snapshotsAlreadyRefreshed?: boolean; readonly reuseExisting?: boolean }): void {
      if (options?.reuseExisting === true) {
        if (controller.activeStream !== null) return;
        if (!isServerBootAuthorized(store)) return;
      }

      let skipFirstReconnectSnapshot = options?.snapshotsAlreadyRefreshed === true;

      closeActiveStream(controller);
      const generation = ++controller.connectionGeneration;
      const stream = store.events();
      controller.activeStream = stream;
      controller.streamListenerCleanups.push(getServerStorePresence(store).attach(stream));
      liveControllers.add(controller);
      const isCurrent = () => generation === controller.connectionGeneration && controller.activeStream === stream;

      controller.attachedChannels = new Set();
      for (const channel of controller.serverChannelListeners.keys()) controller.attachChannel(channel);
      for (const channel of globalChannelListeners.keys()) controller.attachChannel(channel);
      for (const channel of liveChannelListeners.keys()) controller.attachChannel(channel);

      const listen = (event: string, handler: (data: string) => void): void => {
        controller.streamListenerCleanups.push(stream.on(event, (data) => {
          if (!isCurrent()) return;
          handler(data);
        }));
      };

      listen("heartbeat", () => undefined);

      listen("objective:changed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly objectiveRecord?: unknown };
          if (isRecord(data.objectiveRecord)) {
            applyServerObjectiveUpdate(store, data.objectiveRecord as unknown as ObjectiveRecord);
          }
        } catch { /* ignore malformed SSE event */ }
      });

      listen("objective:removed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly objectiveId?: unknown };
          if (typeof data.objectiveId === "string") {
            applyServerObjectiveRemoved(store, data.objectiveId);
          }
        } catch { /* ignore malformed SSE event */ }
      });

      listen(OBJECTIVE_CLUSTER_CHANGED_EVENT, (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly removedIds?: unknown; readonly objectiveRecords?: unknown };
          if (Array.isArray(data.removedIds)) {
            for (const id of data.removedIds) {
              if (typeof id === "string") applyServerObjectiveRemoved(store, id);
            }
          }
          if (Array.isArray(data.objectiveRecords)) {
            for (const objectiveRecord of data.objectiveRecords) {
              if (isRecord(objectiveRecord)) {
                applyServerObjectiveUpdate(store, objectiveRecord as unknown as ObjectiveRecord);
              }
            }
          }
        } catch { /* ignore malformed SSE event */ }
      });

      for (const event of ["registered", "forgotten", "restored", "updated"] as const) {
        listen(`theater:${event}`, () => {
          if (isActive()) void refreshCommodoreList().catch(() => {});
        });
      }

      listen("update:available", () => {
        if (isActive() || getServerBootState(store).settingsBooted) controller.refreshObserverStatus();
      });

      const scheduleDropState = (target: "connecting" | "offline"): void => {
        if (!controller.hasOpenedOnce || readConsoleState().connection !== "live") {
          clearPendingDropTimer(controller);
          setConnState(target);
          return;
        }
        controller.pendingDropState = target;
        if (controller.pendingDropTimer !== null) return;
        controller.pendingDropTimer = setTimeout(() => {
          controller.pendingDropTimer = null;
          const nextState = controller.pendingDropState;
          controller.pendingDropState = null;
          if (!isCurrent() || nextState === null) return;
          setConnState(nextState);
        }, STREAM_RECONNECT_GRACE_MS);
      };

      const handleStreamState = (): void => {
        if (!isCurrent()) return;
        const streamState = stream.state.get();
        if (streamState === "open") {
          clearPendingDropTimer(controller);
          setConnState("live");
          let notifiedGlobal = false;
          let flushedActivation = false;
          if (controller.needsReconnectNotify) {
            controller.needsReconnectNotify = false;
            const skipSnapshot = skipFirstReconnectSnapshot;
            skipFirstReconnectSnapshot = false;
            if (isActive()) {
              controller.needsSnapshotRefreshOnActivate = false;
              pendingActivationGlobalRefresh.delete(store);
              // 활성 재연결이 먼저 울렸으면 같은 서버로 예약된 지연 전환 알림을 취소해 중복 호출을 막는다.
              if (pendingSwitchGlobalNotifyStore === store) cancelPendingSwitchGlobalReconnect();
              if (!skipSnapshot) refreshSnapshotsAfterReconnect(controller, generation);
              notifyReconnected(controller, true);
              notifiedGlobal = true;
            } else {
              // 비활성 서버가 백그라운드에서 재연결되면 무거운 전체 스냅숏은 활성 승격 시점으로 미루고
              // 서버별 리스너(주의 표시 등)만 먼저 깨운다.
              if (!skipSnapshot) controller.needsSnapshotRefreshOnActivate = true;
              notifyReconnected(controller, false);
              if (isServerWatched(store)) catchUpWatchedServer(store);
            }
          }
          // 정지·연결 중 서버로 전환한 뒤 처음 open에 닿으면 지연 스냅숏·보관함·전역 알림을 한 길로 합친다.
          const hadPendingActivation = isActive() && store.connection.status.get() === "open"
            ? pendingActivationGlobalRefresh.delete(store)
            : false;
          if (!notifiedGlobal && isActive() && store.connection.status.get() === "open"
            && (hadPendingActivation || controller.needsSnapshotRefreshOnActivate)) {
            flushedActivation = controller.flushPendingActivationRefresh({ deferGlobal: false });
            if (!flushedActivation && hadPendingActivation) {
              if (pendingSwitchGlobalNotifyStore === store) cancelPendingSwitchGlobalReconnect();
              notifyGlobalReconnected();
            }
          }
          if (isActive() && !flushedActivation) {
            controller.refreshObserverStatus();
            notifyServerActiveOpen(controller);
          }
          controller.hasOpenedOnce = true;
          return;
        }
        if (streamState === "connecting") {
          if (controller.hasOpenedOnce) controller.needsReconnectNotify = true;
          if (isHaltedConnectionStatus(store.connection.status.get())) return;
          scheduleDropState("connecting");
          return;
        }
        if (controller.hasOpenedOnce) controller.needsReconnectNotify = true;
        scheduleDropState("offline");
      };

      controller.unsubscribeStreamState = stream.state.subscribe(handleStreamState);
      controller.unsubscribeConnectionStatus = store.subscribeStatus((next) => {
        if (!isCurrent()) return;
        if (isHaltedConnectionStatus(next)) {
          clearPendingDropTimer(controller);
          if (controller.hasOpenedOnce) controller.needsReconnectNotify = true;
          setConnState("offline");
          return;
        }
        if (next === "reconnecting") {
          if (controller.hasOpenedOnce) controller.needsReconnectNotify = true;
          scheduleDropState("offline");
          return;
        }
        if (next === "connecting") {
          scheduleDropState("connecting");
          return;
        }
        if (next === "open" && stream.state.get() === "open"
          && (controller.needsReconnectNotify || controller.needsSnapshotRefreshOnActivate || pendingActivationGlobalRefresh.has(store))) {
          handleStreamState();
        }
      });
      handleStreamState();
      const initialStatus = store.connection.status.get();
      if (isHaltedConnectionStatus(initialStatus)) {
        clearPendingDropTimer(controller);
        setConnState("offline");
      }
    },

    reconnectNow(): void {
      const status = store.connection.status.get();
      if (isHaltedConnectionStatus(status)) return;

      controller.needsReconnectNotify = true;
      closeActiveStream(controller);
      const attemptGeneration = ++controller.connectionGeneration;
      setConnState("connecting");
      void fetchObjectiveRecords(null, undefined, store)
        .then((objectiveRecords) => {
          if (attemptGeneration !== controller.connectionGeneration) return;
          hydrateServerObjectiveRecords(store, objectiveRecords);
        })
        .catch((error: unknown) => {
          if (isConnectionStoppedError(error)) return;
        })
        .finally(() => {
          if (attemptGeneration === controller.connectionGeneration) {
            controller.connect({ snapshotsAlreadyRefreshed: true });
          }
        });
    },

    refreshObserverStatus(): void {
      const status = store.connection.status.get();
      if (isHaltedConnectionStatus(status)) return;
      if (!isActive() && !getServerBootState(store).settingsBooted) return;
      if (controller.statusRefreshInFlight) {
        controller.statusRefreshPending = true;
        return;
      }
      const generation = controller.connectionGeneration;
      const serverId = store.connection.contract.get()?.server.id;
      controller.statusRefreshInFlight = fetchObserverStatus(null, undefined, store)
        .then((observerStatus) => {
          if (generation !== controller.connectionGeneration || serverId !== store.connection.contract.get()?.server.id) return;
          applyServerObserverStatus(store, observerStatus);
        })
        .catch(() => undefined)
        .finally(() => {
          controller.statusRefreshInFlight = null;
          if (!controller.statusRefreshPending) return;
          controller.statusRefreshPending = false;
          controller.refreshObserverStatus();
        });
    },

    flushPendingActivationRefresh(options?: { readonly deferGlobal?: boolean }): boolean {
      if (!controller.needsSnapshotRefreshOnActivate) return false;
      const streamPending = controller.activeStream !== null && controller.activeStream.state.get() !== "open";
      if (store.connection.status.get() !== "open" || streamPending) return false;
      controller.needsSnapshotRefreshOnActivate = false;
      pendingActivationGlobalRefresh.delete(store);
      refreshSnapshotsAfterReconnect(controller, controller.connectionGeneration);
      controller.refreshObserverStatus();
      // 비활성 중 백그라운드 재연결은 handleStreamState가 isActive() 가드로 활성 열림 리스너를 건너뛰므로 복귀 시 맞춘다.
      notifyServerActiveOpen(controller);
      // 서버별 리스너는 백그라운드 재연결 때 이미 실행됐으므로 전역 리스너만 1회 울린다.
      if (options?.deferGlobal === true) {
        scheduleSwitchGlobalReconnected(store);
      } else {
        if (pendingSwitchGlobalNotifyStore === store) cancelPendingSwitchGlobalReconnect();
        notifyGlobalReconnected();
      }
      return true;
    },

    disconnect(): void {
      controller.connectionGeneration += 1;
      closeActiveStream(controller);
      controller.hasOpenedOnce = false;
      controller.needsReconnectNotify = false;
      controller.needsSnapshotRefreshOnActivate = false;
      pendingActivationGlobalRefresh.delete(store);
      if (pendingSwitchGlobalNotifyStore === store) cancelPendingSwitchGlobalReconnect();
      controller.statusRefreshInFlight = null;
      controller.statusRefreshPending = false;
    },

    dispose(): void {
      controller.disconnect();
      controller.serverChannelListeners.clear();
      controller.serverReconnectListeners.clear();
      controller.serverActiveOpenListeners.clear();
      liveControllers.delete(controller);
    },
  };

  return controller;
}

function clearPendingDropTimer(controller: ServerSseController): void {
  if (controller.pendingDropTimer !== null) {
    clearTimeout(controller.pendingDropTimer);
    controller.pendingDropTimer = null;
  }
  controller.pendingDropState = null;
}

function closeActiveStream(controller: ServerSseController): void {
  clearPendingDropTimer(controller);
  controller.unsubscribeStreamState?.();
  controller.unsubscribeStreamState = null;
  controller.unsubscribeConnectionStatus?.();
  controller.unsubscribeConnectionStatus = null;
  for (const off of controller.streamListenerCleanups) {
    try { off(); } catch { /* ignore */ }
  }
  controller.streamListenerCleanups = [];
  controller.attachedChannels = new Set();
  if (controller.activeStream) {
    const closing = controller.activeStream;
    controller.activeStream = null;
    try { closing.close(); } catch { /* ignore */ }
  }
}

function refreshSnapshotsAfterReconnect(controller: ServerSseController, generation: number): void {
  const originStore = controller.store;
  void fetchObjectiveRecords(null, undefined, originStore)
    .then((objectiveRecords) => {
      if (generation !== controller.connectionGeneration) return;
      markBootSnapshotsHydrated(originStore);
      hydrateServerObjectiveRecords(originStore, objectiveRecords);
    })
    .catch((error: unknown) => {
      if (isConnectionStoppedError(error)) return;
    });
}

function notifyGlobalReconnected(onlyListeners?: ReadonlySet<ReconnectListener | LiveReconnectListener>): void {
  reconcileDesktopTitleBarOverlay();
  for (const listener of [...globalReconnectListeners]) {
    if (onlyListeners && !onlyListeners.has(listener)) continue;
    try {
      listener();
    } catch (error) {
      console.error("Console reconnect listener failed", error);
    }
  }
  const active = getActiveServer();
  if (active) notifyLiveReconnected(active, onlyListeners);
}

function notifyLiveReconnected(store: ServerStore, onlyListeners?: ReadonlySet<ReconnectListener | LiveReconnectListener>): void {
  for (const listener of [...liveReconnectListeners]) {
    if (onlyListeners && !onlyListeners.has(listener)) continue;
    try {
      listener(store);
    } catch (error) {
      console.error("Console live reconnect listener failed", error);
    }
  }
}

/** 받지 않는 동안 놓친 것을 다시 읽는다. 화면의 서버는 전환·재연결 길이 이미 읽는다. */
function catchUpWatchedServer(store: ServerStore): void {
  if (getActiveServer() === store || !isServerBootAuthorized(store)) return;
  void fetchObjectiveRecords(null, undefined, store)
    .then((objectiveRecords) => { if (isServerWatched(store)) hydrateServerObjectiveRecords(store, objectiveRecords); })
    .catch(() => undefined);
  notifyLiveReconnected(store);
}

/**
 * 보고 있지 않은 서버도 화면의 서버처럼 받는다. 이어져 있지 않으면 요청하지 않고, 이어지는 순간 처음부터 읽는다.
 * 돌려받은 함수를 부르면 놓는다. 스트림은 사이드바의 명부가 쓰므로 닫지 않는다.
 */
export function watchServer(store: ServerStore): () => void {
  let everOpen = false;
  const start = (): void => {
    if (everOpen || !isServerBootAuthorized(store)) return;
    everOpen = true;
    ensureServerSseConnected(store);
    catchUpWatchedServer(store);
  };
  // 이미 다른 곳에서 지켜보고 있으면 최신이다.
  if (!holdWatchedServer(store)) everOpen = isServerBootAuthorized(store);
  start();
  const offStatus = store.subscribeStatus(start);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    offStatus();
    releaseWatchedServer(store);
  };
}

/** 대기 중인 전환 뒤 전역 재연결 알림을 즉시 취소한다(연속 전환·언마운트·테스트 정리). */
export function cancelPendingSwitchGlobalReconnect(): void {
  switchGlobalNotifyGeneration += 1;
  pendingSwitchGlobalNotifyStore = null;
  if (pendingSwitchGlobalNotifyRaf !== null) {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(pendingSwitchGlobalNotifyRaf);
    pendingSwitchGlobalNotifyRaf = null;
  }
  if (pendingSwitchGlobalNotifyTimer !== null) {
    clearTimeout(pendingSwitchGlobalNotifyTimer);
    pendingSwitchGlobalNotifyTimer = null;
  }
}

/**
 * 전환 커밋과 같은 틱에서 다수 재조회 요청이 첫 페인트를 늦추지 않도록,
 * 다음 애니메이션 프레임이 칠해진 뒤(`rAF → setTimeout 0`) 전역 재연결 알림을 1회 울린다.
 */
function scheduleSwitchGlobalReconnected(targetStore: ServerStore): void {
  cancelPendingSwitchGlobalReconnect();
  const generation = switchGlobalNotifyGeneration;
  pendingSwitchGlobalNotifyStore = targetStore;
  // 전환 시점에 이미 등록돼 있던 구독자만 깨운다.
  // 첫 방문 전환의 렌더·부팅 훅 도중 새로 구독하며 초기 읽기를 끝낸 서버별 스토어를 페인트 뒤 다시 부르지 않기 위함이다.
  const listenersAtSwitch = new Set<ReconnectListener | LiveReconnectListener>([...globalReconnectListeners, ...liveReconnectListeners]);

  const fire = (): void => {
    pendingSwitchGlobalNotifyRaf = null;
    pendingSwitchGlobalNotifyTimer = null;
    if (generation !== switchGlobalNotifyGeneration || pendingSwitchGlobalNotifyStore !== targetStore) return;
    pendingSwitchGlobalNotifyStore = null;
    if (getActiveServer() !== targetStore) return;
    const controller = targetStore.getRetained<ServerSseController>(CONSOLE_SSE_RETAIN_KEY);
    const streamPending = controller?.activeStream !== null && controller?.activeStream !== undefined
      && controller.activeStream.state.get() !== "open";
    if (targetStore.connection.status.get() !== "open" || streamPending) {
      // 페인트 대기 중 잠시 연결이 내려갔으면 다음 open 복귀 때 1회 울리도록 보류로 넘긴다.
      pendingActivationGlobalRefresh.add(targetStore);
      return;
    }
    notifyGlobalReconnected(listenersAtSwitch);
  };

  // 숨김 탭·비DOM 환경에서는 rAF가 실행되지 않으므로 매크로태스크로 바로 넘긴다.
  const canUseRaf = typeof requestAnimationFrame === "function"
    && (typeof document === "undefined" || document.visibilityState !== "hidden");
  if (canUseRaf) {
    let rafCompleted = false;
    const rafId = requestAnimationFrame(() => {
      rafCompleted = true;
      pendingSwitchGlobalNotifyRaf = null;
      if (generation !== switchGlobalNotifyGeneration) return;
      pendingSwitchGlobalNotifyTimer = setTimeout(fire, 0);
    });
    if (!rafCompleted && generation === switchGlobalNotifyGeneration) {
      pendingSwitchGlobalNotifyRaf = rafId;
    }
    return;
  }
  pendingSwitchGlobalNotifyTimer = setTimeout(fire, 0);
}

function notifyReconnected(controller: ServerSseController, includeGlobal: boolean): void {
  for (const listener of [...controller.serverReconnectListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("Console server reconnect listener failed", error);
    }
  }
  if (!includeGlobal) return;
  notifyGlobalReconnected();
}

function notifyServerActiveOpen(controller: ServerSseController): void {
  for (const listener of [...controller.serverActiveOpenListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("Console server active-open listener failed", error);
    }
  }
}

function getOrCreateController(store: ServerStore): ServerSseController {
  return store.retain<ServerSseController>(
    CONSOLE_SSE_RETAIN_KEY,
    () => createServerSseController(store),
    (controller) => controller.dispose(),
  );
}

/** 활성 서버 기준 전역 채널 구독(미분리 기능·테스트 호환). 비활성 서버 이벤트는 배달하지 않는다. */
export function subscribeConsoleChannel(channel: string, listener: ChannelListener): () => void {
  let listeners = globalChannelListeners.get(channel);
  if (!listeners) {
    listeners = new Set();
    globalChannelListeners.set(channel, listeners);
  }
  listeners.add(listener);
  for (const controller of liveControllers) controller.attachChannel(channel);
  return () => {
    listeners.delete(listener);
  };
}

/** 화면의 서버와 지켜보는 서버(`watchServer`)의 채널을 함께 받는다. 받는 쪽은 넘겨받은 서버에만 기록한다. */
export function subscribeLiveConsoleChannel(channel: string, listener: LiveChannelListener): () => void {
  let listeners = liveChannelListeners.get(channel);
  if (!listeners) {
    listeners = new Set();
    liveChannelListeners.set(channel, listeners);
  }
  listeners.add(listener);
  for (const controller of liveControllers) controller.attachChannel(channel);
  return () => {
    listeners.delete(listener);
  };
}

/** 그 서버의 데이터를 다시 읽을 때를 알린다. 화면의 서버에서는 `subscribeConsoleReconnect`와 같은 때다. */
export function subscribeLiveConsoleReconnect(listener: LiveReconnectListener): () => void {
  liveReconnectListeners.add(listener);
  return () => {
    liveReconnectListeners.delete(listener);
  };
}

/** 특정 서버의 SSE 채널을 구독한다(비활성 서버의 주의 표시·보관함 갱신 포함). */
export function subscribeServerConsoleChannel(store: ServerStore, channel: string, listener: ChannelListener): () => void {
  const controller = getOrCreateController(store);
  let listeners = controller.serverChannelListeners.get(channel);
  if (!listeners) {
    listeners = new Set();
    controller.serverChannelListeners.set(channel, listeners);
  }
  listeners.add(listener);
  controller.attachChannel(channel);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeConsoleReconnect(listener: ReconnectListener): () => void {
  globalReconnectListeners.add(listener);
  return () => {
    globalReconnectListeners.delete(listener);
  };
}

export function subscribeServerConsoleReconnect(store: ServerStore, listener: ReconnectListener): () => void {
  const controller = getOrCreateController(store);
  controller.serverReconnectListeners.add(listener);
  return () => {
    controller.serverReconnectListeners.delete(listener);
  };
}

/**
 * 특정 서버가 활성 상태에서 스트림 `open`에 닿거나(초기 연결·활성 재연결),
 * 비활성 중 백그라운드 재연결 뒤 다시 활성화되어 지연 스냅숏을 반영할 때 호출되는 서버별 리스너를 등록한다.
 */
export function subscribeServerConsoleActiveOpen(store: ServerStore, listener: ReconnectListener): () => void {
  const controller = getOrCreateController(store);
  controller.serverActiveOpenListeners.add(listener);
  return () => {
    controller.serverActiveOpenListeners.delete(listener);
  };
}

/**
 * 특정 서버의 통합 실시간 이벤트 스트림이 열려 있음을 보장한다(중복 열기 없음).
 * 미개봉·정지 서버(`!isServerBootAuthorized`)에서는 0건 실행한다.
 */
export function ensureServerSseConnected(store: ServerStore): void {
  if (!isServerBootAuthorized(store)) return;
  getOrCreateController(store).connect({ reuseExisting: true });
}

/**
 * 활성 서버 전환 커밋 직후 호출한다(반드시 `(다)` reset과 버킷 전환 알림 뒤).
 * - 먼저 이전 전환의 미발송 알림을 세대로 취소해 빠른 연속 전환에서 앞 알림이 새 서버에 울리지 않게 막는다.
 * - 백그라운드 재연결을 겪은 서버는 지연 스냅숏을 반영하고 전역 재연결 알림을 첫 페인트 뒤 1회 예약한다.
 * - 비활성 동안 스트림이 살아 있던 서버로 전환(`switched: true`)한 경우, 비활성 중 전역 채널로
 *   받지 못한 변경을 재연결과 같은 한 길(`notifyGlobalReconnected`)로 첫 페인트 뒤 1회 다시 읽게 알린다.
 * - 아직 `open`이 아닌 서버로 전환하면 요청을 보내지 않고, 이후 처음 `open`에 닿을 때 1회만 울린다.
 */
export function notifySseActiveServerChanged(
  store: ServerStore | null,
  options?: { readonly switched?: boolean },
): void {
  cancelPendingSwitchGlobalReconnect();
  if (!store) return;
  const existing = store.getRetained<ServerSseController>(CONSOLE_SSE_RETAIN_KEY);
  if (existing?.flushPendingActivationRefresh({ deferGlobal: true })) return;
  if (options?.switched !== true) return;
  const status = store.connection.status.get();
  const streamPending = existing?.activeStream !== null && existing?.activeStream !== undefined
    && existing.activeStream.state.get() !== "open";
  if (status !== "open" || streamPending) {
    if (!existing?.needsReconnectNotify) {
      pendingActivationGlobalRefresh.add(store);
    }
    return;
  }
  pendingActivationGlobalRefresh.delete(store);
  scheduleSwitchGlobalReconnected(store);
}

/** 명시적 연결 해제(언마운트·테스트). 활성 서버 전환에서는 부르지 않고 `ServerStore.dispose()`가 정리한다. */
export function disconnectObjectiveRecordsSse(targetStore?: ServerStore | null): void {
  const store = targetStore === undefined ? getActiveServer() : targetStore;
  if (!store) return;
  store.getRetained<ServerSseController>(CONSOLE_SSE_RETAIN_KEY)?.disconnect();
}

/** 테스트 전용 — 모듈 전역 구독과 열린 스트림을 비운다. */
export function resetConsoleChannelsForTest(): void {
  cancelPendingSwitchGlobalReconnect();
  for (const controller of [...liveControllers]) controller.disconnect();
  globalChannelListeners.clear();
  globalReconnectListeners.clear();
  liveChannelListeners.clear();
  liveReconnectListeners.clear();
}

export function connectObjectiveRecordsSse(options?: { readonly snapshotsAlreadyRefreshed?: boolean; readonly reuseExisting?: boolean }): void {
  const store = getActiveServer();
  if (!store) return;
  getOrCreateController(store).connect(options);
}

export function reconnectObjectiveRecordsSseNow(): void {
  const store = getActiveServer();
  if (!store) return;
  getOrCreateController(store).reconnectNow();
}

export function refreshObserverStatus(targetStore?: ServerStore | null): void {
  const store = targetStore === undefined ? getActiveServer() : targetStore;
  if (!store) return;
  getOrCreateController(store).refreshObserverStatus();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
