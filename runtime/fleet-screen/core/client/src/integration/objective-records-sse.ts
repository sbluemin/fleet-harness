import type { ServerEventStream } from "../../../../slots/index.js";
import { OBJECTIVE_CLUSTER_CHANGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { refreshCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { getServerStorePresence } from "../runtime/server-presence.js";
import { getFleetLead, isFleetMachine } from "../runtime/fleet.js";
import { getServerBootState, isServerBootAuthorized } from "../runtime/server-boot.js";
import { isConnectionStoppedError, type ServerStore } from "../runtime/server-store.js";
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
 * - 지금 보는 함대의 머신은 어느 대화를 열었든 모두 실시간으로 받는다. 받는 쪽은 사건과 함께 온 서버에만 기록한다.
 * - 스트림은 연결당 하나를 공유하며 `ServerStore.dispose()`(목록 이탈·언마운트)에서만 닫힌다.
 */

export const CONSOLE_SSE_RETAIN_KEY = "core:sse";

/** `wake`·짧은 끊김에서 연결 표시(끊김 띠·상태 점·레일 베일)가 번쩍이지 않도록 기다리는 유예(ms, canary `FRESHNESS_GRACE_MS` 기준). */
export const STREAM_RECONNECT_GRACE_MS = 1_500;

type ChannelListener = (payload: unknown) => void;
type ReconnectListener = () => void;
type LiveChannelListener = (payload: unknown, store: ServerStore) => void;
type LiveReconnectListener = (store: ServerStore) => void;

/** 함대의 모든 머신에서 받는 구독자. 어느 서버의 사건인지 함께 받아 그 서버 버킷에만 쓴다. */
const liveChannelListeners = new Map<string, Set<LiveChannelListener>>();
const liveReconnectListeners = new Set<LiveReconnectListener>();
const liveControllers = new Set<ServerSseController>();

interface ServerSseController {
  readonly store: ServerStore;
  activeStream: ServerEventStream | null;
  unsubscribeStreamState: (() => void) | null;
  unsubscribeConnectionStatus: (() => void) | null;
  streamListenerCleanups: Array<() => void>;
  attachedChannels: Set<string>;
  readonly serverChannelListeners: Map<string, Set<ChannelListener>>;
  readonly serverReconnectListeners: Set<ReconnectListener>;
  readonly serverOpenListeners: Set<ReconnectListener>;
  connectionGeneration: number;
  statusRefreshInFlight: Promise<void> | null;
  statusRefreshPending: boolean;
  hasOpenedOnce: boolean;
  needsReconnectNotify: boolean;
  pendingDropTimer: ReturnType<typeof setTimeout> | null;
  pendingDropState: "connecting" | "offline" | null;
  connect(options?: { readonly snapshotsAlreadyRefreshed?: boolean; readonly reuseExisting?: boolean }): void;
  reconnectNow(): void;
  refreshObserverStatus(): void;
  attachChannel(channel: string): void;
  disconnect(): void;
  dispose(): void;
}

function isHaltedConnectionStatus(status: string): boolean {
  return status === "closed" || status === "unauthorized" || status === "incompatible";
}

function createServerSseController(store: ServerStore): ServerSseController {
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
    serverOpenListeners: new Set(),
    connectionGeneration: 0,
    statusRefreshInFlight: null,
    statusRefreshPending: false,
    hasOpenedOnce: false,
    needsReconnectNotify: false,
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
        if (isFleetMachine(store)) {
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
          if (isFleetMachine(store)) void refreshCommodoreList(store).catch(() => {});
        });
      }

      listen("update:available", () => {
        controller.refreshObserverStatus();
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
          if (controller.needsReconnectNotify) {
            controller.needsReconnectNotify = false;
            const skipSnapshot = skipFirstReconnectSnapshot;
            skipFirstReconnectSnapshot = false;
            if (isFleetMachine(store) && !skipSnapshot) refreshSnapshotsAfterReconnect(controller, generation);
            notifyReconnected(controller);
          }
          controller.refreshObserverStatus();
          notifyServerOpen(controller);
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
        if (next === "open" && stream.state.get() === "open" && controller.needsReconnectNotify) {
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
      if (!isFleetMachine(store) && !getServerBootState(store).settingsBooted) return;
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

    disconnect(): void {
      controller.connectionGeneration += 1;
      closeActiveStream(controller);
      controller.hasOpenedOnce = false;
      controller.needsReconnectNotify = false;
      controller.statusRefreshInFlight = null;
      controller.statusRefreshPending = false;
    },

    dispose(): void {
      controller.disconnect();
      controller.serverChannelListeners.clear();
      controller.serverReconnectListeners.clear();
      controller.serverOpenListeners.clear();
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

function notifyReconnected(controller: ServerSseController): void {
  for (const listener of [...controller.serverReconnectListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("Console server reconnect listener failed", error);
    }
  }
  if (!isFleetMachine(controller.store)) return;
  if (controller.store === getFleetLead()) reconcileDesktopTitleBarOverlay();
  notifyLiveReconnected(controller.store);
}

function notifyLiveReconnected(store: ServerStore): void {
  for (const listener of [...liveReconnectListeners]) {
    try {
      listener(store);
    } catch (error) {
      console.error("Console live reconnect listener failed", error);
    }
  }
}

/** 다른 함대를 보는 동안 놓친 것을 다시 읽는다. */
export function catchUpServer(store: ServerStore): void {
  if (!isServerBootAuthorized(store)) return;
  const controller = getOrCreateController(store);
  refreshSnapshotsAfterReconnect(controller, controller.connectionGeneration);
  controller.refreshObserverStatus();
  notifyServerOpen(controller);
  notifyLiveReconnected(store);
}

function notifyServerOpen(controller: ServerSseController): void {
  for (const listener of [...controller.serverOpenListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("Console server open listener failed", error);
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

/** 함대의 모든 머신에서 이 채널을 받는다. 받는 쪽은 넘겨받은 서버에만 기록한다. */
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

/** 함대의 머신마다 그 서버의 데이터를 다시 읽을 때를 알린다. */
export function subscribeLiveConsoleReconnect(listener: LiveReconnectListener): () => void {
  liveReconnectListeners.add(listener);
  return () => {
    liveReconnectListeners.delete(listener);
  };
}

/** 그 서버의 채널만 구독한다. 다른 함대의 서버도 된다. */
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

export function subscribeServerConsoleReconnect(store: ServerStore, listener: ReconnectListener): () => void {
  const controller = getOrCreateController(store);
  controller.serverReconnectListeners.add(listener);
  return () => {
    controller.serverReconnectListeners.delete(listener);
  };
}

/** 그 서버의 스트림이 열리거나, 다른 함대에서 돌아와 놓친 것을 다시 읽을 때 부른다. */
export function subscribeServerConsoleOpen(store: ServerStore, listener: ReconnectListener): () => void {
  const controller = getOrCreateController(store);
  controller.serverOpenListeners.add(listener);
  return () => {
    controller.serverOpenListeners.delete(listener);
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

/** 테스트 전용 — 모듈 전역 구독과 열린 스트림을 비운다. */
export function resetConsoleChannelsForTest(): void {
  for (const controller of [...liveControllers]) controller.disconnect();
  liveChannelListeners.clear();
  liveReconnectListeners.clear();
}

export function reconnectServerNow(store: ServerStore): void {
  getOrCreateController(store).reconnectNow();
}

export function refreshObserverStatus(store: ServerStore | null): void {
  if (store) getOrCreateController(store).refreshObserverStatus();
}

// ── MIGRATION: 묶음 이관이 끝나면 지운다. 새로 부르지 않는다. ──────────────────
export const subscribeConsoleChannel = (channel: string, listener: ChannelListener): (() => void) =>
  subscribeLiveConsoleChannel(channel, (payload, store) => { if (store === getFleetLead()) listener(payload); });
export const subscribeConsoleReconnect = (listener: ReconnectListener): (() => void) =>
  subscribeLiveConsoleReconnect((store) => { if (store === getFleetLead()) listener(); });
export const watchServer = (_store: ServerStore): (() => void) => () => undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
