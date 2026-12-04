import type { ServerEventStream } from "../../../../slots/index.js";
import { OBJECTIVE_CLUSTER_CHANGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { refreshCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { getActiveServer } from "../runtime/server-bucket.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import { isConnectionStoppedError, type ServerStore } from "../runtime/server-store.js";
import { fetchGroups, fetchObserverStatus, fetchObjectiveRecords } from "./api.js";
import { markBootSnapshotsHydrated } from "./boot-schedule.js";
import { applyDesktopShellSnapshot, reconcileDesktopTitleBarOverlay } from "./desktop-shell.js";
import { applyDesktopShellUpdateSnapshot } from "./desktop-shell-update.js";
import {
  applyServerGroupRemoved,
  applyServerGroupUpdate,
  applyServerObserverStatus,
  applyServerObjectiveRemoved,
  applyServerObjectiveUpdate,
  getServerConsoleState,
  hydrateServerGroups,
  hydrateServerObjectiveRecords,
  setServerConnectionState,
} from "./store.js";
import type { ObjectiveRecord } from "./types.js";

/**
 * `/api/v1/objectives/events` 스트림 소비자(`core:sse`, 서버별 `ServerStore.retain` 분리).
 *
 * - 각 서버가 자신의 `ServerSseController`를 `ServerStore.retain("core:sse", ...)`에 보관한다.
 * - 스트림은 `store.events("/api/v1/objectives/events")`로 직접 열어, 활성 서버 전환 시 닫지 않고
 *   백그라운드에서 유지하며(연결당 1스트림 예산), 오직 `ServerStore.dispose()`(목록 이탈·언마운트)나
 *   명시적 `disconnectObjectiveRecordsSse()`에서만 닫는다.
 * - SSE 프레임 배달과 재연결 스냅숏·상태 기록은 전역 묶음(`getActiveServer()`)을 거치지 않고
 *   항상 `store` 버킷(`getBucket(store)`)에 명시적으로 기록하며, 활성 화면 구독자 알림만 `store.ts`의
 *   `emitBucket`과 전역 리스너 계층에서 분리 처리한다.
 */

export const CONSOLE_SSE_RETAIN_KEY = "core:sse";

/** `wake`·짧은 끊김에서 연결 표시(끊김 띠·상태 점·레일 베일)가 번쩍이지 않도록 기다리는 유예(ms, canary `FRESHNESS_GRACE_MS` 기준). */
export const STREAM_RECONNECT_GRACE_MS = 1_500;

type ChannelListener = (payload: unknown) => void;
type ReconnectListener = () => void;

const globalChannelListeners = new Map<string, Set<ChannelListener>>();
const globalReconnectListeners = new Set<ReconnectListener>();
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
      const stream = store.events("/api/v1/objectives/events");
      controller.activeStream = stream;
      liveControllers.add(controller);
      const isCurrent = () => generation === controller.connectionGeneration && controller.activeStream === stream;

      controller.attachedChannels = new Set();
      for (const channel of controller.serverChannelListeners.keys()) controller.attachChannel(channel);
      for (const channel of globalChannelListeners.keys()) controller.attachChannel(channel);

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

      listen("group:changed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly group?: unknown };
          const group = data.group as Record<string, unknown> | undefined;
          if (isRecord(group) && typeof group.id === "string" && typeof group.name === "string" && typeof group.color === "string" && typeof group.commodoreId === "string" && typeof group.theaterId === "string" && typeof group.order === "number") {
            applyServerGroupUpdate(store, {
              id: group.id,
              commodoreId: group.commodoreId,
              name: group.name,
              color: group.color,
              theaterId: group.theaterId,
              order: group.order,
              createdAt: typeof group.createdAt === "number" ? group.createdAt : Date.now(),
            });
          }
        } catch { /* ignore malformed SSE event */ }
      });

      listen("group:removed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly groupId?: unknown };
          if (typeof data.groupId === "string") {
            applyServerGroupRemoved(store, data.groupId);
          }
        } catch { /* ignore malformed SSE event */ }
      });

      for (const event of ["registered", "forgotten", "restored", "updated"] as const) {
        listen(`theater:${event}`, () => {
          if (isActive()) void refreshCommodoreList().catch(() => {});
        });
      }

      listen("update:available", () => {
        if (isActive()) controller.refreshObserverStatus();
      });

      listen("desktop:shell", (raw) => {
        if (!isActive()) return;
        try { applyDesktopShellSnapshot(JSON.parse(raw)); } catch { /* ignore */ }
      });

      listen("desktop:shell-update", (raw) => {
        if (!isActive()) return;
        try { applyDesktopShellUpdateSnapshot(JSON.parse(raw)); } catch { /* ignore */ }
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
      void Promise.all([fetchObjectiveRecords(null, undefined, store), fetchGroups(null, undefined, store).catch(() => null)])
        .then(([objectiveRecords, groups]) => {
          if (attemptGeneration !== controller.connectionGeneration) return;
          if (groups) hydrateServerGroups(store, groups);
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
      if (!isActive()) return;
      if (controller.statusRefreshInFlight) {
        controller.statusRefreshPending = true;
        return;
      }
      const generation = controller.connectionGeneration;
      controller.statusRefreshInFlight = fetchObserverStatus(null, undefined, store)
        .then((observerStatus) => {
          if (generation !== controller.connectionGeneration) return;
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
  void Promise.all([fetchObjectiveRecords(null, undefined, originStore), fetchGroups(null, undefined, originStore).catch(() => null)])
    .then(([objectiveRecords, groups]) => {
      if (generation !== controller.connectionGeneration) return;
      markBootSnapshotsHydrated(originStore);
      if (groups) hydrateServerGroups(originStore, groups);
      hydrateServerObjectiveRecords(originStore, objectiveRecords);
    })
    .catch((error: unknown) => {
      if (isConnectionStoppedError(error)) return;
    });
}

function notifyGlobalReconnected(onlyListeners?: ReadonlySet<ReconnectListener>): void {
  reconcileDesktopTitleBarOverlay();
  for (const listener of [...globalReconnectListeners]) {
    if (onlyListeners && !onlyListeners.has(listener)) continue;
    try {
      listener();
    } catch (error) {
      console.error("Console reconnect listener failed", error);
    }
  }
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
  const listenersAtSwitch = new Set(globalReconnectListeners);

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
 * 특정 서버의 `/api/v1/objectives/events` 스트림이 열려 있음을 보장한다(중복 열기 없음).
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
}

export function connectObjectiveRecordsSse(options?: { readonly snapshotsAlreadyRefreshed?: boolean; readonly reuseExisting?: boolean }): void {
  const store = getActiveServer();
  if (!store) return;
  getOrCreateController(store).connect(options);
}

/** 재연결·깨우기는 연결 구현이 소유하므로 화면 측 전역 wake 리스너는 더 설치하지 않는다. */
export function installObjectiveRecordsSseWake(): void {
  // no-op (계약 6.1: 재연결은 ServerConnection 소유)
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
