import type { ServerEventStream } from "../../../../slots/index.js";
import { OBJECTIVE_CLUSTER_CHANGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { refreshCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import type { SessionEndedReason } from "../../../../features/remote-access/client/control-session.js";
import { getTransitionalServer } from "../runtime/transitional/index.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import { isConnectionStoppedError, type ServerStore } from "../runtime/server-store.js";
import { fetchGroups, fetchObserverStatus, fetchObjectiveRecords } from "./api.js";
import { applyDesktopShellSnapshot, reconcileDesktopTitleBarOverlay } from "./desktop-shell.js";
import { applyDesktopShellUpdateSnapshot } from "./desktop-shell-update.js";
import { refreshObjectiveArchive } from "./objective-archive.js";
import {
  applyControlHolder,
  applyControlReclaimed,
  applyGroupRemoved,
  applyGroupUpdate,
  applyObserverStatus,
  applyObjectiveRemoved,
  applyObjectiveUpdate,
  applyServerControlHolder,
  applyServerControlReclaimed,
  applyServerGroupRemoved,
  applyServerGroupUpdate,
  applyServerObjectiveRemoved,
  applyServerObjectiveUpdate,
  getServerConsoleState,
  getState,
  hydrateGroups,
  hydrateObjectiveRecords,
  setConnectionState,
  setServerConnectionState,
} from "./store.js";
import type { ControlHolder, ObjectiveRecord } from "./types.js";

/**
 * `/api/v1/objectives/events` 스트림 소비자(`core:sse`, 서버별 `ServerStore.retain` 분리).
 *
 * - 각 서버가 자신의 `ServerSseController`를 `ServerStore.retain("core:sse", ...)`에 보관한다.
 * - 스트림은 `store.events("/api/v1/objectives/events")`로 직접 열어, 활성 서버 전환 시 닫지 않고
 *   백그라운드에서 유지하며(연결당 1스트림 예산), 오직 `ServerStore.dispose()`(목록 이탈·언마운트)나
 *   `control:reclaimed`·명시적 `disconnectObjectiveRecordsSse()`에서만 닫는다.
 * - 비활성 서버에서 도착한 SSE 프레임은 그 서버의 `core:console-state`와 서버별 채널 구독자에게만
 *   배달하고 전역(미분리) 구독자에게는 흘리지 않아 교차 서버 오염을 막는다.
 */

export const CONSOLE_SSE_RETAIN_KEY = "core:sse";

/** `wake`·짧은 끊김에서 연결 표시(끊김 띠·상태 점·레일 베일)가 번쩍이지 않도록 기다리는 유예(ms, canary `FRESHNESS_GRACE_MS` 기준). */
export const STREAM_RECONNECT_GRACE_MS = 1_500;

type ChannelListener = (payload: unknown) => void;
type ReconnectListener = () => void;

const globalChannelListeners = new Map<string, Set<ChannelListener>>();
const globalReconnectListeners = new Set<ReconnectListener>();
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
  flushPendingActivationRefresh(): void;
  disconnect(): void;
  dispose(): void;
}

function isHaltedConnectionStatus(status: string): boolean {
  return status === "closed" || status === "unauthorized" || status === "incompatible";
}

function createServerSseController(store: ServerStore): ServerSseController {
  const isActive = (): boolean => getTransitionalServer() === store;
  const readConsoleState = () => (isActive() ? getState() : getServerConsoleState(store));
  const setConnState = (next: "connecting" | "live" | "offline"): void => {
    if (isActive()) setConnectionState(next);
    else setServerConnectionState(store, next);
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
      if (readConsoleState().controlReclaimed !== null) return;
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
            const rec = data.objectiveRecord as unknown as ObjectiveRecord;
            if (isActive()) applyObjectiveUpdate(rec);
            else applyServerObjectiveUpdate(store, rec);
          }
        } catch { /* ignore malformed SSE event */ }
      });

      listen("objective:removed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly objectiveId?: unknown };
          if (typeof data.objectiveId === "string") {
            if (isActive()) applyObjectiveRemoved(data.objectiveId);
            else applyServerObjectiveRemoved(store, data.objectiveId);
          }
        } catch { /* ignore malformed SSE event */ }
      });

      listen(OBJECTIVE_CLUSTER_CHANGED_EVENT, (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly removedIds?: unknown; readonly objectiveRecords?: unknown };
          if (Array.isArray(data.removedIds)) {
            for (const id of data.removedIds) {
              if (typeof id === "string") {
                if (isActive()) applyObjectiveRemoved(id);
                else applyServerObjectiveRemoved(store, id);
              }
            }
          }
          if (Array.isArray(data.objectiveRecords)) {
            for (const objectiveRecord of data.objectiveRecords) {
              if (isRecord(objectiveRecord)) {
                const rec = objectiveRecord as unknown as ObjectiveRecord;
                if (isActive()) applyObjectiveUpdate(rec);
                else applyServerObjectiveUpdate(store, rec);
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
            const parsed = {
              id: group.id,
              commodoreId: group.commodoreId,
              name: group.name,
              color: group.color,
              theaterId: group.theaterId,
              order: group.order,
              createdAt: typeof group.createdAt === "number" ? group.createdAt : Date.now(),
            };
            if (isActive()) applyGroupUpdate(parsed);
            else applyServerGroupUpdate(store, parsed);
          }
        } catch { /* ignore malformed SSE event */ }
      });

      listen("group:removed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly groupId?: unknown };
          if (typeof data.groupId === "string") {
            if (isActive()) applyGroupRemoved(data.groupId);
            else applyServerGroupRemoved(store, data.groupId);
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

      // 얇은 경로 조정 #2: 제어권 이벤트 처리는 임무 "원격 접속 화면 교체"까지 유지한다.
      listen("control:changed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly holder?: unknown };
          if (isControlHolderSnapshot(data)) {
            if (isActive()) applyControlHolder(data.holder);
            else applyServerControlHolder(store, data.holder);
          }
        } catch { /* ignore malformed SSE event */ }
      });

      listen("control:reclaimed", (raw) => {
        try {
          const data = JSON.parse(raw) as { readonly reason?: unknown };
          if (!isSessionEnded(data)) return;
          endSessionInController(controller, data.reason, isActive);
        } catch { /* ignore malformed SSE event */ }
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
          if (isActive()) {
            controller.refreshObserverStatus();
            void refreshObjectiveArchive();
          }
          if (controller.needsReconnectNotify) {
            controller.needsReconnectNotify = false;
            const skipSnapshot = skipFirstReconnectSnapshot;
            skipFirstReconnectSnapshot = false;
            if (isActive()) {
              if (!skipSnapshot) refreshSnapshotsAfterReconnect(controller, generation);
              notifyReconnected(controller, true);
            } else {
              // 비활성 서버가 백그라운드에서 재연결되면 무거운 전체 스냅숏은 활성 승격 시점으로 미루고
              // 서버별 리스너(주의 표시 등)만 먼저 깨운다.
              if (!skipSnapshot) controller.needsSnapshotRefreshOnActivate = true;
              notifyReconnected(controller, false);
            }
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
      if (readConsoleState().controlReclaimed !== null) return;
      const status = store.connection.status.get();
      if (isHaltedConnectionStatus(status)) return;

      controller.needsReconnectNotify = true;
      closeActiveStream(controller);
      const attemptGeneration = ++controller.connectionGeneration;
      setConnState("connecting");
      void Promise.all([fetchObjectiveRecords(null), fetchGroups(null).catch(() => null)])
        .then(([objectiveRecords, groups]) => {
          if (attemptGeneration !== controller.connectionGeneration) return;
          if (groups) hydrateGroups(groups);
          hydrateObjectiveRecords(objectiveRecords);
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
      if (readConsoleState().controlReclaimed !== null) return;
      const status = store.connection.status.get();
      if (isHaltedConnectionStatus(status)) return;
      if (!isActive()) return;
      if (controller.statusRefreshInFlight) {
        controller.statusRefreshPending = true;
        return;
      }
      const generation = controller.connectionGeneration;
      controller.statusRefreshInFlight = fetchObserverStatus(null)
        .then((observerStatus) => {
          if (generation === controller.connectionGeneration && isActive()) {
            applyObserverStatus(observerStatus);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          controller.statusRefreshInFlight = null;
          if (!controller.statusRefreshPending) return;
          controller.statusRefreshPending = false;
          controller.refreshObserverStatus();
        });
    },

    flushPendingActivationRefresh(): void {
      if (!controller.needsSnapshotRefreshOnActivate) return;
      if (!isServerBootAuthorized(store) || readConsoleState().controlReclaimed !== null) return;
      controller.needsSnapshotRefreshOnActivate = false;
      refreshSnapshotsAfterReconnect(controller, controller.connectionGeneration);
      controller.refreshObserverStatus();
      notifyReconnected(controller, true);
    },

    disconnect(): void {
      controller.connectionGeneration += 1;
      closeActiveStream(controller);
      controller.hasOpenedOnce = false;
      controller.needsReconnectNotify = false;
      controller.needsSnapshotRefreshOnActivate = false;
      controller.statusRefreshInFlight = null;
      controller.statusRefreshPending = false;
    },

    dispose(): void {
      controller.disconnect();
      controller.serverChannelListeners.clear();
      controller.serverReconnectListeners.clear();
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

function endSessionInController(controller: ServerSseController, reason: SessionEndedReason, isActive: () => boolean): void {
  closeActiveStream(controller);
  controller.connectionGeneration += 1;
  if (isActive()) {
    setConnectionState("offline");
    applyControlReclaimed(reason);
  } else {
    setServerConnectionState(controller.store, "offline");
    applyServerControlReclaimed(controller.store, reason);
  }
}

function refreshSnapshotsAfterReconnect(controller: ServerSseController, generation: number): void {
  void Promise.all([fetchObjectiveRecords(null), fetchGroups(null).catch(() => null)])
    .then(([objectiveRecords, groups]) => {
      if (generation !== controller.connectionGeneration) return;
      if (groups) hydrateGroups(groups);
      hydrateObjectiveRecords(objectiveRecords);
    })
    .catch((error: unknown) => {
      if (isConnectionStoppedError(error)) return;
    });
}

function notifyReconnected(controller: ServerSseController, includeGlobal: boolean): void {
  if (includeGlobal) reconcileDesktopTitleBarOverlay();
  for (const listener of [...controller.serverReconnectListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("Console server reconnect listener failed", error);
    }
  }
  if (!includeGlobal) return;
  for (const listener of [...globalReconnectListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("Console reconnect listener failed", error);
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
 * 특정 서버의 `/api/v1/objectives/events` 스트림이 열려 있음을 보장한다(중복 열기 없음).
 * 미개봉·정지 서버(`!isServerBootAuthorized`)에서는 0건 실행한다.
 */
export function ensureServerSseConnected(store: ServerStore): void {
  if (!isServerBootAuthorized(store)) return;
  getOrCreateController(store).connect({ reuseExisting: true });
}

/** 활성 서버 전환 직후 백그라운드에서 재연결을 겪은 서버의 지연 스냅숏 갱신을 반영한다. */
export function notifySseActiveServerChanged(store: ServerStore | null): void {
  if (!store) return;
  const existing = store.getRetained<ServerSseController>(CONSOLE_SSE_RETAIN_KEY);
  existing?.flushPendingActivationRefresh();
}

/** 명시적 연결 해제(언마운트·테스트). 활성 서버 전환에서는 부르지 않고 `ServerStore.dispose()`가 정리한다. */
export function disconnectObjectiveRecordsSse(targetStore?: ServerStore | null): void {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return;
  store.getRetained<ServerSseController>(CONSOLE_SSE_RETAIN_KEY)?.disconnect();
}

/** 테스트 전용 — 모듈 전역 구독과 열린 스트림을 비운다. */
export function resetConsoleChannelsForTest(): void {
  for (const controller of [...liveControllers]) controller.disconnect();
  globalChannelListeners.clear();
  globalReconnectListeners.clear();
}

export function connectObjectiveRecordsSse(options?: { readonly snapshotsAlreadyRefreshed?: boolean; readonly reuseExisting?: boolean }): void {
  const store = getTransitionalServer();
  if (!store) return;
  getOrCreateController(store).connect(options);
}

/** 재연결·깨우기는 연결 구현이 소유하므로 화면 측 전역 wake 리스너는 더 설치하지 않는다. */
export function installObjectiveRecordsSseWake(): void {
  // no-op (계약 6.1: 재연결은 ServerConnection 소유)
}

export function reconnectObjectiveRecordsSseNow(): void {
  const store = getTransitionalServer();
  if (!store) return;
  getOrCreateController(store).reconnectNow();
}

export function refreshObserverStatus(): void {
  const store = getTransitionalServer();
  if (!store) return;
  getOrCreateController(store).refreshObserverStatus();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isControlHolderSnapshot(value: unknown): value is { readonly holder: ControlHolder | null } {
  if (!isRecord(value) || Object.keys(value).length !== 1 || !("holder" in value)) return false;
  if (value.holder === null) return true;
  if (!isRecord(value.holder) || Object.keys(value.holder).length !== 3) return false;
  return typeof value.holder.handle === "string"
    && (value.holder.device === null || typeof value.holder.device === "string")
    && typeof value.holder.openedAt === "number"
    && Number.isFinite(value.holder.openedAt);
}

function isSessionEnded(value: unknown): value is { readonly reason: SessionEndedReason } {
  return isRecord(value) && (value.reason === "reclaimed" || value.reason === "superseded");
}
