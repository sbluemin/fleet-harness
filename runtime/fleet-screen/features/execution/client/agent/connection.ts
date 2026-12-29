import { sessionRuntime } from "@fleet-console/protocol/features/objectives/shared/records/activity";
export { sessionRuntime, sessionActivity } from "@fleet-console/protocol/features/objectives/shared/records/activity";
import type { ClientNotificationsCapability } from "../../shared/notification-ports.js";
import type { ClientObjectiveRuntimeCapability, ClientObjectiveRecordsCapability, ObjectiveActivity, ObjectiveRuntimeState } from "../../shared/client-contract.js";

import { isServerBootAuthorized } from "../../../../core/client/src/runtime/server-boot.js";
import { createServerBucket, getActiveServer, subscribeActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { isConnectionStoppedError, isConnectionSwitchedError, isNoActiveConnectionError, type ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { isServerLive } from "../../../../core/client/src/runtime/server-watch.js";
import { subscribeLiveConsoleChannel, subscribeLiveConsoleReconnect } from "../../../../core/client/src/integration/objective-records-sse.js";
import { setObjectiveRuntime, setObjectiveRuntimeHydration } from "../../../../core/client/src/integration/store.js";
import { INITIAL_RECONNECT_DELAY_MS, nextReconnectDelay } from "../reconnect-delay.js";
import { currentTerminalLocale, getT } from "./i18n/index.js";
import { fetchAgentState, fetchSessions } from "./api.js";
import { interpretAgentSessionFrame } from "./sse.js";
import { applySessionUpdate, hydrateAgentClis, hydrateSessions, setAgentState } from "./store.js";

type AgentEventStream = ReturnType<ServerStore["events"]>;

export interface AgentConnectionOptions {
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
  readonly notifications: ClientNotificationsCapability;
  readonly runtime: ClientObjectiveRuntimeCapability;
  readonly refreshObjectiveRecords: () => void;
}

// 서버·세션별 직전 보고 activity. idle/awaiting 전이를 감지해 중복 없이 notification을 보내고,
// 서버 전환 시 다른 서버의 동일 id와 섞이지 않게 ServerStore.retain 단위로 격리한다.
export const AGENT_CONNECTION_RETAIN_KEY = "execution:agent-connection";

const lastActivityBucket = createServerBucket<Map<string, ObjectiveActivity | "dormant">>({
  key: AGENT_CONNECTION_RETAIN_KEY,
  create: () => new Map(),
  dispose: (map) => { map.clear(); },
});
// 채팅이 인수한 Objective의 축도 이제 서버 세션 스냅샷이 진다(chatActive/chatWorking). 그래서
// "채팅 뷰가 열려 있는 동안만 터미널 스냅샷을 막는" 클라이언트 인수 표시는 더 필요하지 않다 —
// 축의 주인이 열려 있다 닫히는 패널이면 패널을 닫는 순간 축이 폴백으로 되돌아 다시 휴면이 된다.

export function startAgentConnection(options: AgentConnectionOptions): () => void {
  setAgentState({ connection: "connecting" });

  let disposed = false;
  let boundStore: ServerStore | null = null;
  let unsubscribeBoundStatus: (() => void) | null = null;
  let activeStream: AgentEventStream | null = null;
  let streamCleanup: (() => void) | null = null;
  let wasOpen = false;
  let syncAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let activeSyncAbort: AbortController | null = null;
  let reconnectDelay = INITIAL_RECONNECT_DELAY_MS;

  const cancelSync = (): void => {
    syncAttempt += 1;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    activeSyncAbort?.abort();
    activeSyncAbort = null;
  };

  const closeCurrentStream = (): void => {
    cancelSync();
    wasOpen = false;
    reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
    const cleanup = streamCleanup;
    streamCleanup = null;
    activeStream = null;
    cleanup?.();
  };

  const unbindStore = (): void => {
    closeCurrentStream();
    const offStatus = unsubscribeBoundStatus;
    unsubscribeBoundStatus = null;
    boundStore = null;
    offStatus?.();
  };

  const handleEvent = (targetStore: ServerStore, stream: AgentEventStream, event: "session:updated" | "session:attention", rawData: string): void => {
    if (disposed || activeStream !== stream || boundStore !== targetStore) return;
    const interpreted = interpretAgentSessionFrame({ event, data: rawData });
    if (!interpreted) return;
    if (interpreted.kind === "session") {
      applySessionUpdate(interpreted.session, targetStore);
      applyRuntime(options, interpreted.session.sessionId, sessionRuntime(interpreted.session), targetStore);
      return;
    }
    applySessionUpdate(interpreted.session, targetStore);
    // idle_prompt(정상 유휴)는 새 hook matcher에서 제외되지만, 업그레이드 전환기의 in-flight 세션이나
    // 아직 재렌더되지 않은 hooks.json이 옛 matcher로 idle_prompt를 보낼 수 있다. 그 호환성을 위해
    // idle_prompt는 client에서도 명시적으로 드롭한다(awaiting 전이 안 함). 나머지(permission_prompt·
    // elicitation_dialog, 그리고 reason 없는 AskUserQuestion=PreToolUse)는 입력 대기이므로 awaiting로 전이한다.
    if (interpreted.reason !== "idle_prompt") {
      // attention 도 같은 권위 경로를 지난다 — 직행 필자가 남으면 채팅 런타임을 덮어쓴다.
      applyRuntime(options, interpreted.session.sessionId, sessionRuntime({ ...interpreted.session, attentionPending: true }), targetStore);
    }
  };

  const triggerResync = (targetStore: ServerStore, stream: AgentEventStream): void => {
    if (disposed || activeStream !== stream || boundStore !== targetStore || stream.state.get() !== "open") return;
    cancelSync();
    const attempt = syncAttempt;
    const controller = new AbortController();
    activeSyncAbort = controller;
    void resyncSnapshots(controller.signal, options, targetStore).then(() => {
      if (disposed || attempt !== syncAttempt || activeStream !== stream || boundStore !== targetStore || stream.state.get() !== "open") return;
      activeSyncAbort = null;
      reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
      setAgentState({ connection: "live", connectionError: null }, targetStore);
      // 스냅샷이 권위로 자리잡은 뒤에야 축을 신뢰할 수 있다고 말한다.
      options.runtime.setHydration("ready");
    }).catch((error: unknown) => {
      if (disposed || controller.signal.aborted || attempt !== syncAttempt || activeStream !== stream || boundStore !== targetStore) return;
      activeSyncAbort = null;
      if (isConnectionSwitchedError(error) || isNoActiveConnectionError(error)) {
        return;
      }
      if (isConnectionStoppedError(error)) {
        setAgentState({ connection: "connecting", connectionError: null }, targetStore);
        options.runtime.setHydration("degraded");
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      setAgentState({ connection: "connecting", connectionError: message }, targetStore);
      // 스트림이 끊긴 동안의 상태는 모르는 상태다 — 유휴로 접지 않고 모른다고 말한다.
      options.runtime.setHydration("degraded", message);
      if (stream.state.get() !== "open") return;
      const delay = reconnectDelay;
      reconnectDelay = nextReconnectDelay(reconnectDelay);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        triggerResync(targetStore, stream);
      }, delay);
    });
  };

  const openStreamForBoundStore = (): void => {
    if (disposed || activeStream !== null || boundStore === null) return;
    const targetStore = boundStore;
    if (getActiveServer() !== targetStore || !isServerBootAuthorized(targetStore)) return;
    let stream: AgentEventStream;
    try {
      stream = targetStore.events();
    } catch {
      return;
    }
    if (stream.state.get() === "closed") {
      try { stream.close(); } catch { /* ignore */ }
      return;
    }
    activeStream = stream;
    wasOpen = false;
    reconnectDelay = INITIAL_RECONNECT_DELAY_MS;

    const offUpdated = stream.on("session:updated", (data) => handleEvent(targetStore, stream, "session:updated", data));
    const offAttention = stream.on("session:attention", (data) => handleEvent(targetStore, stream, "session:attention", data));

    let closedLocally = false;
    let unsubscribeState: () => void = () => undefined;
    const detachAndClose = (closeStream: boolean): void => {
      if (closedLocally) return;
      closedLocally = true;
      unsubscribeState();
      offUpdated();
      offAttention();
      if (closeStream) {
        try { stream.close(); } catch { /* ignore */ }
      }
    };
    streamCleanup = () => detachAndClose(true);

    // SSE 재연결·백오프는 ServerConnection.events가 소유한다. 여기서는 스트림 상태 전이에 맞춰 스냅숏만 재동기화한다.
    const handleStreamState = (): void => {
      if (disposed || activeStream !== stream) return;
      const state = stream.state.get();
      if (state === "open") {
        wasOpen = true;
        reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
        triggerResync(targetStore, stream);
        return;
      }
      cancelSync();
      if (state === "closed") {
        activeStream = null;
        streamCleanup = null;
        detachAndClose(false);
      }
      setAgentState({ connection: "connecting", connectionError: null }, targetStore);
      if (wasOpen) {
        options.runtime.setHydration("degraded");
      }
    };

    unsubscribeState = stream.state.subscribe(handleStreamState);
    handleStreamState();
  };

  const syncToServer = (nextStore: ServerStore | null): void => {
    if (disposed) return;
    if (nextStore !== boundStore) {
      unbindStore();
      boundStore = nextStore;
      if (nextStore !== null) {
        unsubscribeBoundStatus = nextStore.connection.status.subscribe(() => {
          if (boundStore === nextStore) syncToServer(nextStore);
        });
      }
    }
    if (boundStore === null) {
      setAgentState({ connection: "connecting", connectionError: null }, null);
      return;
    }
    if (!isServerBootAuthorized(boundStore)) {
      if (activeStream !== null) {
        closeCurrentStream();
      }
      setAgentState({ connection: "connecting", connectionError: null }, boundStore);
      return;
    }
    if (activeStream === null) {
      openStreamForBoundStore();
    }
  };

  // 지켜보는 머신(더 월드)의 세션도 받아 적는다. 화면의 서버는 위의 스트림이 맡으므로 여기서는 건너뛴다.
  const mirror = (event: "session:updated" | "session:attention") => subscribeLiveConsoleChannel(event, (payload, store) => {
    if (disposed || store === getActiveServer()) return;
    const interpreted = interpretAgentSessionFrame({ event, data: JSON.stringify(payload) });
    if (!interpreted) return;
    applySessionUpdate(interpreted.session, store);
    if (interpreted.kind === "session") applyRuntime(options, interpreted.session.sessionId, sessionRuntime(interpreted.session), store);
    else if (interpreted.reason !== "idle_prompt") applyRuntime(options, interpreted.session.sessionId, sessionRuntime({ ...interpreted.session, attentionPending: true }), store);
  });
  const offMirrors = [
    mirror("session:updated"),
    mirror("session:attention"),
    subscribeLiveConsoleReconnect((store) => {
      if (disposed || store === getActiveServer()) return;
      void resyncSnapshots(new AbortController().signal, options, store)
        .then(() => { if (store !== getActiveServer()) setObjectiveRuntimeHydration("ready", undefined, store); })
        .catch(() => undefined);
    }),
  ];

  // 정식 활성 서버 변화("initial" | "switch" | "reopened")를 직접 구독해 초기 연결과
  // A→B→A 전환·재개방 뒤에도 이전 스트림을 닫고 새 활성 서버의 통합 이벤트 스트림을 구독해 스냅숏을 맞춘다.
  const unsubscribeActiveServer = subscribeActiveServer((store) => {
    syncToServer(store);
  });

  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribeActiveServer();
    for (const off of offMirrors) off();
    unbindStore();
  };
}

// 수명주기와 활동은 다른 축이다. dormant는 "PTY가 죽었다"는 수명주기 사실인데, 예전에는 그것이
// 활동 해석의 첫 분기를 차지해 아래 모든 신호를 삼켰다 — Chat Mode가 PTY를 접고 SDK로 같은 세션을
// 이어 돌리는 동안 사이드바가 휴면이라고 말한 원인이다. 이제 실행 표면의 유무를 먼저 묻는다:
// 채팅이 인수한 세션은 PTY가 없어도 live이며, 그 활동은 SDK 턴 경계가 말한다.
//
// 아래 활동 축의 권위 규칙은 종전과 같다. modelActivity(=CLI가 OSC 타이틀로 방송하는 작업 여부)가 running/idle의 권위이고,
// attentionPending(=입력 대기 hook)은 OSC가 유휴와 구분하지 못하는 대기 상태를 담당하므로 그보다 앞선다.
// backgroundPending(=턴 종료·서브에이전트 종료 hook이 실어 오는 살아 있는 백그라운드 작업 목록)은 부모 턴보다 오래 남은 작업을 표시해 false idle을 막지만
// 절대 running으로 주장하지 않는다. turnState는 경쟁 소스가 아니라 OSC 타이틀을 인식하지 못했을 때의 폴백이다 —
// 두 optional 필드가 모두 부재할 때만 도달한다. 미인식 타이틀은 무의견으로 남아야 하며, 그래야 타이틀 어휘가 드리프트해도
// 거짓 idle 대신 hook 기반 동작으로 퇴보한다.
// 같은 해석을 Console MCP도 소비하므로 SDK의 순수 투영을 공유한다.

// status를 반영하고, idle/awaiting로 전이될 때만 notification을 보낸다.
// 같은 상태 반복은 알리지 않는다. idle 종료 알림은 실제 턴 완료(running/awaiting/background -> idle)에서만 보내며,
// dormant -> idle(세션 재개)이나 초기 관측(undefined -> idle)은 턴 완료가 아니므로 제외한다.
export function applyRuntime(
  options: AgentConnectionOptions,
  sessionId: string,
  state: ObjectiveRuntimeState,
  targetStore?: ServerStore | null,
): void {
  const activity: ObjectiveActivity | "dormant" = state.lifecycle === "dormant" ? "dormant" : state.activity;
  const activityMap = lastActivityBucket.current(targetStore);
  const previous = activityMap.get(sessionId);
  activityMap.set(sessionId, activity);
  // 보고 있지 않은 머신은 상태만 받아 적는다. 알림은 화면의 서버의 것이다.
  if (targetStore && targetStore !== getActiveServer()) { setObjectiveRuntime(sessionId, state, targetStore); return; }
  options.runtime.set(sessionId, state);
  if (previous === activity) return;
  const t = getT(currentTerminalLocale());
  if (activity === "awaiting") {
    options.notifications.emit({ kind: "agent.attention", objectiveId: sessionId, message: t("terminal.notifications.agentInputWaitingBody") });
  } else if (activity === "idle" && (previous === "running" || previous === "awaiting" || previous === "background")) {
    options.notifications.emit({ kind: "agent.ended", objectiveId: sessionId, message: t("terminal.notifications.agentTurnEndedBody") });
  }
}

export function clearSessionActivity(sessionId: string, targetStore?: ServerStore | null): void {
  lastActivityBucket.current(targetStore).delete(sessionId);
}

async function resyncSnapshots(signal: AbortSignal, options: AgentConnectionOptions, targetStore: ServerStore): Promise<void> {
  const [agentClis, sessions] = await Promise.all([
    fetchAgentState(signal, targetStore),
    fetchSessions(signal, targetStore),
  ]);
  if (!isServerLive(targetStore)) return;
  hydrateAgentClis(agentClis, targetStore);
  hydrateSessions(sessions, targetStore);
  const liveIds = new Set(sessions.map((session) => session.sessionId));
  const activityMap = lastActivityBucket.current(targetStore);
  for (const existingId of [...activityMap.keys()]) {
    if (!liveIds.has(existingId)) activityMap.delete(existingId);
  }
  for (const session of sessions) applyRuntime(options, session.sessionId, sessionRuntime(session), targetStore);
}
