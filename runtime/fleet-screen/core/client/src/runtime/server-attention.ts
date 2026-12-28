import { useEffect, useSyncExternalStore } from "react";
import { APPROVAL_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import { CONSOLE_ROSTER_PATH, isConsoleRosterSummary, type ConsoleRosterSummary } from "@fleet-console/protocol/desktop/console-section";
import { ADMIRAL_API_PATHS, ADMIRAL_CHANNEL } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { drainResponse } from "../../../../connection/response-body.js";
import { createListenerSet } from "../integration/listener-set.js";
import { ensureServerSseConnected, subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import { isServerBootAuthorized } from "./server-boot.js";
import { getActiveServer } from "./server-bucket.js";
import { isConnectionStoppedError, type ServerStore } from "./server-store.js";

/**
 * 서버별 주의 표시·경량 명부 스토어(`core:attention`, `design.md` 5.2·5.3절).
 *
 * 예산 규칙:
 * - 미개봉·정지 서버(`closed`·`unauthorized`·`incompatible`·`connecting`)에서는 요청·SSE 열기 0건.
 * - `open` 서버에서만 `core:sse` 1스트림(`RequestGate.scheduleEventOpen` 경유) + `GET /api/v1/console-roster` 1건
 *   (`RequestGate.scheduleRequest` 뒤 부류, single-flight, SSE 이벤트 시 앞쪽 즉시 1회 + 500ms 뒤쪽 쓰로틀, 숨김 탭 보류).
 * - 구버전 서버(`404`)는 `rosterStatus = "unsupported"`로 고정해 재시도하지 않고 SSE 승인·읽지 않음만 유지한다.
 */

export const SERVER_ATTENTION_RETAIN_KEY = "core:attention";
const ROSTER_DEBOUNCE_MS = 500;
const OBJECTIVE_USE_STATE_CHANNEL = "objective-use:state";
const COMMODORE_CHANNEL = "commodore";

export interface ServerAttentionSnapshot {
  /** 승인 대기 요청 수 (`APPROVAL_CHANNEL` 스냅숏 기준) */
  readonly pendingApprovals: number;
  /** 컴퓨터/브라우저 허용 대기 수 (`objective-use:state` 기준) */
  readonly pendingUseRequests: number;
  /** 사람 입력·결정을 기다리는 사령관·지휘관 수 (`console-roster` `run === "waiting"`) */
  readonly awaitingInput: number;
  /** 그 서버의 제독이 사람의 답·승인을 기다린다. 보고 있지 않은 함대에서만 읽는다. */
  readonly admiralWaiting: boolean;
  /** 비활성 동안 새로 도착해 아직 보지 않은 사령관 응답·목표 갱신 수 */
  readonly unread: number;
  /** 현재 작업 중인 사령관·지휘관 수 (`run === "working"`) */
  readonly working: number;
  /** 사이드바 비활성 섹션에 그대로 그릴 경량 명부 */
  readonly roster: ConsoleRosterSummary | null;
  readonly rosterStatus: "idle" | "ok" | "unsupported" | "unavailable";
}

const IDLE_ATTENTION_SNAPSHOT: ServerAttentionSnapshot = {
  pendingApprovals: 0,
  pendingUseRequests: 0,
  awaitingInput: 0,
  admiralWaiting: false,
  unread: 0,
  working: 0,
  roster: null,
  rosterStatus: "idle",
};

interface ServerAttentionController {
  readonly store: ServerStore;
  snapshot: ServerAttentionSnapshot;
  readonly listeners: ReturnType<typeof createListenerSet>;
  readonly unreadKeys: Set<string>;
  started: boolean;
  refCount: number;
  rosterInFlight: Promise<void> | null;
  rosterPendingAfterFlight: boolean;
  rosterDebounceTimer: ReturnType<typeof setTimeout> | null;
  lastRosterTriggerAt: number;
  deferredUntilVisible: boolean;
  cleanups: Array<() => void>;
  start(isActive?: () => boolean): () => void;
  markRead(key?: string): void;
  refreshRoster(): void;
  refreshAdmiral(): void;
  dispose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countRosterRuns(roster: ConsoleRosterSummary): { readonly awaitingInput: number; readonly working: number } {
  let awaitingInput = 0;
  let working = 0;
  for (const commodore of roster.commodores) {
    if (commodore.run === "waiting") awaitingInput += 1;
    else if (commodore.run === "working") working += 1;
    for (const commander of commodore.commanders ?? []) {
      if (commander.run === "waiting") awaitingInput += 1;
      else if (commander.run === "working") working += 1;
    }
  }
  return { awaitingInput, working };
}

function snapshotsEqual(a: ServerAttentionSnapshot, b: ServerAttentionSnapshot): boolean {
  return a.pendingApprovals === b.pendingApprovals
    && a.pendingUseRequests === b.pendingUseRequests
    && a.awaitingInput === b.awaitingInput
    && a.admiralWaiting === b.admiralWaiting
    && a.unread === b.unread
    && a.working === b.working
    && a.roster === b.roster
    && a.rosterStatus === b.rosterStatus;
}

function createServerAttentionController(store: ServerStore): ServerAttentionController {
  let activeCheck: () => boolean = () => getActiveServer() === store;

  const publish = (patch: Partial<ServerAttentionSnapshot>): void => {
    const next: ServerAttentionSnapshot = { ...controller.snapshot, ...patch };
    if (snapshotsEqual(controller.snapshot, next)) return;
    controller.snapshot = next;
    controller.listeners.emit();
  };

  const publishAdmiral = (star: unknown): void => {
    if (isRecord(star) && typeof star.attentionCount === "number") publish({ admiralWaiting: star.attentionCount > 0 });
  };

  const clearDebounce = (): void => {
    if (controller.rosterDebounceTimer !== null) {
      clearTimeout(controller.rosterDebounceTimer);
      controller.rosterDebounceTimer = null;
    }
  };

  const scheduleRosterRefresh = (): void => {
    if (controller.snapshot.rosterStatus === "unsupported") return;
    if (!isServerBootAuthorized(store)) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      controller.deferredUntilVisible = true;
      return;
    }
    const elapsed = Date.now() - controller.lastRosterTriggerAt;
    if (controller.rosterInFlight === null && controller.rosterDebounceTimer === null && elapsed >= ROSTER_DEBOUNCE_MS) {
      controller.refreshRoster();
      return;
    }
    if (controller.rosterDebounceTimer !== null) return;
    const waitMs = Math.max(0, ROSTER_DEBOUNCE_MS - elapsed);
    controller.rosterDebounceTimer = setTimeout(() => {
      controller.rosterDebounceTimer = null;
      controller.refreshRoster();
    }, waitMs);
  };

  const attachLiveTransport = (): void => {
    if (controller.started || !isServerBootAuthorized(store)) return;
    controller.started = true;
    ensureServerSseConnected(store);

    const offApproval = subscribeServerConsoleChannel(store, APPROVAL_CHANNEL, (payload) => {
      if (!isRecord(payload) || !Array.isArray(payload.requests)) return;
      publish({ pendingApprovals: payload.requests.length });
    });

    const offUse = subscribeServerConsoleChannel(store, OBJECTIVE_USE_STATE_CHANNEL, (payload) => {
      if (!isRecord(payload) || !Array.isArray(payload.requests)) return;
      publish({ pendingUseRequests: payload.requests.length });
    });

    const offAdmiral = subscribeServerConsoleChannel(store, ADMIRAL_CHANNEL, (payload) => {
      if (isRecord(payload)) publishAdmiral(payload.star ?? (isRecord(payload.state) ? payload.state.star : null));
    });

    const offCommodore = subscribeServerConsoleChannel(store, COMMODORE_CHANNEL, (payload) => {
      if (!isRecord(payload)) return;
      const op = payload.op;
      if (op === "state" || op === "run" || op === "removed") {
        scheduleRosterRefresh();
      }
      if (op === "removed" && typeof payload.commodoreId === "string") {
        if (controller.unreadKeys.delete(`commodore:${payload.commodoreId}`)) {
          publish({ unread: controller.unreadKeys.size });
        }
        return;
      }
      if (op === "transcript" && !activeCheck()) {
        const entry = isRecord(payload.entry) ? payload.entry : null;
        if (entry?.from === "commodore" && typeof payload.commodoreId === "string") {
          controller.unreadKeys.add(`commodore:${payload.commodoreId}`);
          publish({ unread: controller.unreadKeys.size });
        }
      }
    });

    const offObjectiveChanged = subscribeServerConsoleChannel(store, "objective:changed", (payload) => {
      scheduleRosterRefresh();
      if (!activeCheck() && isRecord(payload) && isRecord(payload.objectiveRecord) && typeof payload.objectiveRecord.id === "string") {
        controller.unreadKeys.add(`objective:${payload.objectiveRecord.id}`);
        publish({ unread: controller.unreadKeys.size });
      }
    });

    const offObjectiveRemoved = subscribeServerConsoleChannel(store, "objective:removed", (payload) => {
      scheduleRosterRefresh();
      if (isRecord(payload) && typeof payload.objectiveId === "string") {
        if (controller.unreadKeys.delete(`objective:${payload.objectiveId}`)) {
          publish({ unread: controller.unreadKeys.size });
        }
      }
    });

    const offReconnect = subscribeServerConsoleReconnect(store, () => {
      if (controller.snapshot.rosterStatus !== "unsupported") controller.refreshRoster();
    });

    const onVisibility = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "visible" && controller.deferredUntilVisible) {
        controller.deferredUntilVisible = false;
        controller.refreshRoster();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    controller.cleanups.push(
      offApproval,
      offUse,
      offAdmiral,
      offCommodore,
      offObjectiveChanged,
      offObjectiveRemoved,
      offReconnect,
      () => {
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibility);
        }
      },
    );

    controller.refreshRoster();
  };

  const offStatus = store.subscribeStatus((next) => {
    if (next === "open" || next === "reconnecting") {
      if (controller.refCount > 0) {
        if (!controller.started) attachLiveTransport();
        else if (next === "open" && controller.snapshot.rosterStatus !== "unsupported") controller.refreshRoster();
      }
      return;
    }
    // 멈춤 상태(closed·unauthorized·incompatible): 디바운스 타이머 정리, 스트림은 connection-lifetime.md대로 유지.
    clearDebounce();
    controller.deferredUntilVisible = false;
  });

  const controller: ServerAttentionController = {
    store,
    snapshot: IDLE_ATTENTION_SNAPSHOT,
    listeners: createListenerSet(),
    unreadKeys: new Set(),
    started: false,
    refCount: 0,
    rosterInFlight: null,
    rosterPendingAfterFlight: false,
    rosterDebounceTimer: null,
    lastRosterTriggerAt: 0,
    deferredUntilVisible: false,
    cleanups: [offStatus],

    start(isActive?: () => boolean): () => void {
      if (isActive) activeCheck = isActive;
      controller.refCount += 1;
      attachLiveTransport();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        controller.refCount = Math.max(0, controller.refCount - 1);
      };
    },

    markRead(key?: string): void {
      if (key === undefined) {
        if (controller.unreadKeys.size === 0) return;
        controller.unreadKeys.clear();
        publish({ unread: 0 });
        return;
      }
      if (!controller.unreadKeys.delete(key)) return;
      publish({ unread: controller.unreadKeys.size });
    },

    refreshRoster(): void {
      if (controller.snapshot.rosterStatus === "unsupported") return;
      if (!isServerBootAuthorized(store)) return;
      clearDebounce();
      if (controller.rosterInFlight) {
        controller.rosterPendingAfterFlight = true;
        return;
      }
      controller.lastRosterTriggerAt = Date.now();
      const flight = store.request(CONSOLE_ROSTER_PATH)
        .then(async (response) => {
          if (response.status === 404) {
            publish({ roster: null, rosterStatus: "unsupported", awaitingInput: 0, working: 0 });
            return;
          }
          if (!response.ok) {
            publish({ rosterStatus: "unavailable" });
            return;
          }
          const body: unknown = await response.json();
          if (!isConsoleRosterSummary(body)) {
            publish({ rosterStatus: "unavailable" });
            return;
          }
          const counts = countRosterRuns(body);
          publish({
            roster: body,
            rosterStatus: "ok",
            awaitingInput: counts.awaitingInput,
            working: counts.working,
          });
        })
        .catch((error: unknown) => {
          if (isConnectionStoppedError(error)) return;
          publish({ rosterStatus: "unavailable" });
        })
        .finally(() => {
          controller.rosterInFlight = null;
          if (controller.rosterPendingAfterFlight) {
            controller.rosterPendingAfterFlight = false;
            controller.refreshRoster();
          }
        });
      controller.rosterInFlight = flight;
    },

    refreshAdmiral(): void {
      if (store.connection.status.get() !== "open") return;
      void store.request(ADMIRAL_API_PATHS.state, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
        .then(async (response) => {
          if (!response.ok) { drainResponse(response); return; }
          const body: unknown = await response.json();
          if (isRecord(body)) publishAdmiral(body.star);
        })
        .catch(() => undefined);
    },

    dispose(): void {
      clearDebounce();
      controller.lastRosterTriggerAt = 0;
      for (const cleanup of controller.cleanups) {
        try { cleanup(); } catch { /* ignore */ }
      }
      controller.cleanups = [];
      controller.started = false;
      controller.refCount = 0;
      controller.unreadKeys.clear();
      controller.listeners.clear();
    },
  };

  return controller;
}

function getOrCreateAttention(store: ServerStore): ServerAttentionController {
  return store.retain<ServerAttentionController>(
    SERVER_ATTENTION_RETAIN_KEY,
    () => createServerAttentionController(store),
    (controller) => controller.dispose(),
  );
}

export function getServerAttentionSnapshot(store: ServerStore): ServerAttentionSnapshot {
  return getOrCreateAttention(store).snapshot;
}

export function subscribeServerAttention(store: ServerStore, listener: () => void): () => void {
  return getOrCreateAttention(store).listeners.subscribe(listener);
}

export function startServerAttention(store: ServerStore, options?: { readonly isActive?: () => boolean }): () => void {
  return getOrCreateAttention(store).start(options?.isActive);
}

export function markServerAttentionRead(store: ServerStore, key?: string): void {
  getOrCreateAttention(store).markRead(key);
}

export function refreshServerAttentionRoster(store: ServerStore): void {
  getOrCreateAttention(store).refreshRoster();
}

/** 보고 있지 않은 함대의 제독이 사람을 기다리는지 한 번 읽는다. 그 뒤의 변화는 실시간 사건으로 온다. */
export function refreshServerAdmiralAttention(store: ServerStore): void {
  getOrCreateAttention(store).refreshAdmiral();
}

export function useServerAttention(store: ServerStore | null): ServerAttentionSnapshot {
  useEffect(() => {
    if (!store) return undefined;
    return startServerAttention(store);
  }, [store]);

  return useSyncExternalStore(
    (listener) => (store ? subscribeServerAttention(store, listener) : () => undefined),
    () => (store ? getServerAttentionSnapshot(store) : IDLE_ATTENTION_SNAPSHOT),
    () => IDLE_ATTENTION_SNAPSHOT,
  );
}
