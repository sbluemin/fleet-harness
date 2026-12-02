import type { ServerEventStream } from "../../../../slots/index.js";
import { OBJECTIVE_CLUSTER_CHANGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { refreshCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import type { SessionEndedReason } from "../../../../features/remote-access/client/control-session.js";
import { getTransitionalServer, serverEvents } from "../runtime/transitional/index.js";
import { isConnectionStoppedError } from "../runtime/server-store.js";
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
  getState,
  hydrateGroups,
  hydrateObjectiveRecords,
  setConnectionState,
} from "./store.js";
import type { ControlHolder, ObjectiveRecord } from "./types.js";

/**
 * `/api/v1/objectives/events` 스트림 소비자.
 *
 * 재연결·백오프·멈춤 상태 너머 스트림 유지·세션 재개는 연결 구현(`ServerConnection.events`)이 소유한다
 * (계약 6.1·7.1, `connection-lifetime.md`).
 * 화면은 연결당 스트림 상한(2) 안에서 스트림을 열고, 서버 전환·언마운트·세션 종료 시 `close()`로 예산을 회수한다.
 * `wake` 등으로 스트림이 잠깐 내려갔다가 `STREAM_RECONNECT_GRACE_MS` 안에 다시 열리면 연결 표시를 흔들지 않는다.
 */

/** `wake`·짧은 끊김에서 연결 표시(끊김 띠·상태 점·레일 베일)가 번쩍이지 않도록 기다리는 유예(ms, canary `FRESHNESS_GRACE_MS` 기준). */
export const STREAM_RECONNECT_GRACE_MS = 1_500;

let activeStream: ServerEventStream | null = null;
let unsubscribeStreamState: (() => void) | null = null;
let unsubscribeConnectionStatus: (() => void) | null = null;
let streamListenerCleanups: Array<() => void> = [];
let connectionGeneration = 0;
let statusRefreshInFlight: Promise<void> | null = null;
let statusRefreshPending = false;
let hasOpenedOnce = false;
let needsReconnectNotify = false;
let pendingDropTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDropState: "connecting" | "offline" | null = null;

function clearPendingDropTimer(): void {
  if (pendingDropTimer !== null) {
    clearTimeout(pendingDropTimer);
    pendingDropTimer = null;
  }
  pendingDropState = null;
}

const channelListeners = new Map<string, Set<(payload: unknown) => void>>();
let attachedChannels = new Set<string>();

export function subscribeConsoleChannel(channel: string, listener: (payload: unknown) => void): () => void {
  let listeners = channelListeners.get(channel);
  if (!listeners) {
    listeners = new Set();
    channelListeners.set(channel, listeners);
  }
  listeners.add(listener);
  if (activeStream) attachChannel(activeStream, channel);
  return () => {
    listeners.delete(listener);
  };
}

function attachChannel(stream: ServerEventStream, channel: string): void {
  if (attachedChannels.has(channel)) return;
  attachedChannels.add(channel);
  const off = stream.on(channel, (rawData) => {
    if (activeStream !== stream) return;
    let payload: unknown = null;
    try {
      payload = JSON.parse(rawData);
    } catch {
      return;
    }
    for (const listener of channelListeners.get(channel) ?? []) {
      try {
        listener(payload);
      } catch (error) {
        console.error(`Console channel listener failed: ${channel}`, error);
      }
    }
  });
  streamListenerCleanups.push(off);
}

const reconnectListeners = new Set<() => void>();

export function subscribeConsoleReconnect(listener: () => void): () => void {
  reconnectListeners.add(listener);
  return () => {
    reconnectListeners.delete(listener);
  };
}

function notifyReconnected(): void {
  reconcileDesktopTitleBarOverlay();
  for (const listener of reconnectListeners) {
    try {
      listener();
    } catch (error) {
      console.error("Console reconnect listener failed", error);
    }
  }
}

function closeActiveStream(): void {
  clearPendingDropTimer();
  unsubscribeStreamState?.();
  unsubscribeStreamState = null;
  unsubscribeConnectionStatus?.();
  unsubscribeConnectionStatus = null;
  for (const off of streamListenerCleanups) {
    try { off(); } catch { /* ignore */ }
  }
  streamListenerCleanups = [];
  attachedChannels = new Set();
  if (activeStream) {
    const closing = activeStream;
    activeStream = null;
    try { closing.close(); } catch { /* ignore */ }
  }
}

/** 서버 전환·언마운트 시 열린 스트림과 구독을 즉시 정리해 연결 예산을 회수한다. */
export function disconnectObjectiveRecordsSse(): void {
  connectionGeneration += 1;
  closeActiveStream();
  hasOpenedOnce = false;
  needsReconnectNotify = false;
  statusRefreshInFlight = null;
  statusRefreshPending = false;
}

/** 테스트 전용 — 모듈 전역 구독과 스트림을 비운다. */
export function resetConsoleChannelsForTest(): void {
  disconnectObjectiveRecordsSse();
  channelListeners.clear();
  reconnectListeners.clear();
}

function refreshSnapshotsAfterReconnect(generation: number): void {
  void Promise.all([fetchObjectiveRecords(null), fetchGroups(null).catch(() => null)])
    .then(([objectiveRecords, groups]) => {
      if (generation !== connectionGeneration) return;
      if (groups) hydrateGroups(groups);
      hydrateObjectiveRecords(objectiveRecords);
    })
    .catch((error: unknown) => {
      if (isConnectionStoppedError(error)) return;
    });
}

export function connectObjectiveRecordsSse(options?: { readonly snapshotsAlreadyRefreshed?: boolean }): void {
  if (getState().controlReclaimed !== null) return;
  const store = getTransitionalServer();
  if (!store) return;

  let skipFirstReconnectSnapshot = options?.snapshotsAlreadyRefreshed === true;

  closeActiveStream();
  const generation = ++connectionGeneration;
  const stream = serverEvents("/api/v1/objectives/events");
  activeStream = stream;
  const isCurrent = () => generation === connectionGeneration && activeStream === stream;

  attachedChannels = new Set();
  for (const channel of channelListeners.keys()) attachChannel(stream, channel);

  const listen = (event: string, handler: (data: string) => void): void => {
    streamListenerCleanups.push(stream.on(event, (data) => {
      if (!isCurrent()) return;
      handler(data);
    }));
  };

  listen("heartbeat", () => undefined);

  listen("objective:changed", (raw) => {
    try {
      const data = JSON.parse(raw) as { readonly objectiveRecord?: unknown };
      if (isRecord(data.objectiveRecord)) applyObjectiveUpdate(data.objectiveRecord as unknown as ObjectiveRecord);
    } catch { /* ignore malformed SSE event */ }
  });

  listen("objective:removed", (raw) => {
    try {
      const data = JSON.parse(raw) as { readonly objectiveId?: unknown };
      if (typeof data.objectiveId === "string") applyObjectiveRemoved(data.objectiveId);
    } catch { /* ignore malformed SSE event */ }
  });

  listen(OBJECTIVE_CLUSTER_CHANGED_EVENT, (raw) => {
    try {
      const data = JSON.parse(raw) as { readonly removedIds?: unknown; readonly objectiveRecords?: unknown };
      if (Array.isArray(data.removedIds)) {
        for (const id of data.removedIds) {
          if (typeof id === "string") applyObjectiveRemoved(id);
        }
      }
      if (Array.isArray(data.objectiveRecords)) {
        for (const objectiveRecord of data.objectiveRecords) {
          if (isRecord(objectiveRecord)) applyObjectiveUpdate(objectiveRecord as unknown as ObjectiveRecord);
        }
      }
    } catch { /* ignore malformed SSE event */ }
  });

  listen("group:changed", (raw) => {
    try {
      const data = JSON.parse(raw) as { readonly group?: unknown };
      const group = data.group as Record<string, unknown> | undefined;
      if (isRecord(group) && typeof group.id === "string" && typeof group.name === "string" && typeof group.color === "string" && typeof group.commodoreId === "string" && typeof group.theaterId === "string" && typeof group.order === "number") {
        applyGroupUpdate({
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
      if (typeof data.groupId === "string") applyGroupRemoved(data.groupId);
    } catch { /* ignore malformed SSE event */ }
  });

  for (const event of ["registered", "forgotten", "restored", "updated"] as const) {
    listen(`theater:${event}`, () => {
      void refreshCommodoreList().catch(() => {});
    });
  }

  listen("update:available", () => {
    refreshObserverStatus();
  });

  listen("desktop:shell", (raw) => {
    try { applyDesktopShellSnapshot(JSON.parse(raw)); } catch { /* ignore */ }
  });

  listen("desktop:shell-update", (raw) => {
    try { applyDesktopShellUpdateSnapshot(JSON.parse(raw)); } catch { /* ignore */ }
  });

  // 얇은 경로 조정 #2: 제어권 이벤트 처리는 임무 "원격 접속 화면 교체"까지 유지한다.
  listen("control:changed", (raw) => {
    try {
      const data = JSON.parse(raw) as { readonly holder?: unknown };
      if (isControlHolderSnapshot(data)) applyControlHolder(data.holder);
    } catch { /* ignore malformed SSE event */ }
  });

  listen("control:reclaimed", (raw) => {
    try {
      const data = JSON.parse(raw) as { readonly reason?: unknown };
      if (!isSessionEnded(data)) return;
      endSession(data.reason);
    } catch { /* ignore malformed SSE event */ }
  });

  const scheduleDropState = (target: "connecting" | "offline"): void => {
    if (!hasOpenedOnce || getState().connection !== "live") {
      clearPendingDropTimer();
      setConnectionState(target);
      return;
    }
    pendingDropState = target;
    if (pendingDropTimer !== null) return;
    pendingDropTimer = setTimeout(() => {
      pendingDropTimer = null;
      const nextState = pendingDropState;
      pendingDropState = null;
      if (!isCurrent() || nextState === null) return;
      setConnectionState(nextState);
    }, STREAM_RECONNECT_GRACE_MS);
  };

  const handleStreamState = (): void => {
    if (!isCurrent()) return;
    const streamState = stream.state.get();
    if (streamState === "open") {
      clearPendingDropTimer();
      setConnectionState("live");
      refreshObserverStatus();
      void refreshObjectiveArchive();
      if (needsReconnectNotify) {
        needsReconnectNotify = false;
        const skipSnapshot = skipFirstReconnectSnapshot;
        skipFirstReconnectSnapshot = false;
        if (!skipSnapshot) refreshSnapshotsAfterReconnect(generation);
        notifyReconnected();
      }
      hasOpenedOnce = true;
      return;
    }
    if (streamState === "connecting") {
      if (hasOpenedOnce) needsReconnectNotify = true;
      // 연결이 멈춘 동안(closed·unauthorized·incompatible) 스트림은 살아남아 "connecting"에 머문다(connection-lifetime.md).
      // 그 표시는 연결 상태가 정한 "offline"이 맞다. 알림 순서와 무관하게 여기서 덮어쓰지 않는다.
      if (isHaltedConnectionStatus(store.connection.status.get())) return;
      scheduleDropState("connecting");
      return;
    }
    // streamState === "closed"
    if (hasOpenedOnce) needsReconnectNotify = true;
    scheduleDropState("offline");
  };

  unsubscribeStreamState = stream.state.subscribe(handleStreamState);
  unsubscribeConnectionStatus = store.subscribeStatus((next) => {
    if (!isCurrent()) return;
    if (next === "closed" || next === "unauthorized" || next === "incompatible") {
      // 스트림은 멈춤 상태를 넘어 살아남으므로 닫지 않는다(connection-lifetime.md).
      clearPendingDropTimer();
      if (hasOpenedOnce) needsReconnectNotify = true;
      setConnectionState("offline");
      return;
    }
    if (next === "reconnecting") {
      if (hasOpenedOnce) needsReconnectNotify = true;
      scheduleDropState("offline");
      return;
    }
    if (next === "connecting") {
      scheduleDropState("connecting");
    }
  });
  handleStreamState();
  const initialStatus = store.connection.status.get();
  if (initialStatus === "closed" || initialStatus === "unauthorized" || initialStatus === "incompatible") {
    clearPendingDropTimer();
    setConnectionState("offline");
  }
}

function isHaltedConnectionStatus(status: string): boolean {
  return status === "closed" || status === "unauthorized" || status === "incompatible";
}

/** 재연결·깨우기는 연결 구현이 소유하므로 화면 측 전역 wake 리스너는 더 설치하지 않는다. */
export function installObjectiveRecordsSseWake(): void {
  // no-op (계약 6.1: 재연결은 ServerConnection 소유)
}

function endSession(reason: SessionEndedReason): void {
  closeActiveStream();
  connectionGeneration += 1;
  setConnectionState("offline");
  applyControlReclaimed(reason);
}

/**
 * 수동 재연결 버튼(얇은 경로). `closed` 상태는 사용자가 직접 `reopen()`을 눌러야 벗어나며,
 * `open`/`reconnecting`에서는 스냅숏을 다시 읽고 스트림을 새로 연다.
 */
export function reconnectObjectiveRecordsSseNow(): void {
  if (getState().controlReclaimed !== null) return;
  const store = getTransitionalServer();
  if (!store) return;
  const status = store.connection.status.get();
  if (status === "closed" || status === "unauthorized" || status === "incompatible") return;

  needsReconnectNotify = true;
  closeActiveStream();
  const attemptGeneration = ++connectionGeneration;
  setConnectionState("connecting");
  void Promise.all([fetchObjectiveRecords(null), fetchGroups(null).catch(() => null)])
    .then(([objectiveRecords, groups]) => {
      if (attemptGeneration !== connectionGeneration) return;
      if (groups) hydrateGroups(groups);
      hydrateObjectiveRecords(objectiveRecords);
    })
    .catch((error: unknown) => {
      if (isConnectionStoppedError(error)) return;
    })
    .finally(() => {
      if (attemptGeneration === connectionGeneration) connectObjectiveRecordsSse({ snapshotsAlreadyRefreshed: true });
    });
}

export function refreshObserverStatus(): void {
  if (getState().controlReclaimed !== null) return;
  const store = getTransitionalServer();
  if (!store) return;
  const status = store.connection.status.get();
  if (status === "closed" || status === "unauthorized" || status === "incompatible") return;
  if (statusRefreshInFlight) {
    statusRefreshPending = true;
    return;
  }
  const generation = connectionGeneration;
  statusRefreshInFlight = fetchObserverStatus(null)
    .then((observerStatus) => {
      if (generation === connectionGeneration) applyObserverStatus(observerStatus);
    })
    .catch(() => undefined)
    .finally(() => {
      statusRefreshInFlight = null;
      if (!statusRefreshPending) return;
      statusRefreshPending = false;
      refreshObserverStatus();
    });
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
  return isRecord(value) && Object.keys(value).length === 1 && (value.reason === "reclaimed" || value.reason === "superseded");
}
