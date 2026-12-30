import { sessionRuntime } from "@fleet-console/protocol/features/objectives/shared/records/activity";
export { sessionRuntime, sessionActivity } from "@fleet-console/protocol/features/objectives/shared/records/activity";
import type { ObjectiveActivity, ObjectiveRuntimeState } from "../../shared/client-contract.js";

import { onEveryMachine } from "../../../../core/client/src/runtime/fleet.js";
import { isServerBootAuthorized } from "../../../../core/client/src/runtime/server-boot.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import { isConnectionStoppedError, isNoActiveConnectionError, type ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { raiseObjectiveNotification, setObjectiveRuntime, setObjectiveRuntimeHydration } from "../../../../core/client/src/integration/store.js";
import { INITIAL_RECONNECT_DELAY_MS, nextReconnectDelay } from "../reconnect-delay.js";
import { currentTerminalLocale, getT } from "./i18n/index.js";
import { fetchAgentState, fetchSessions } from "./api.js";
import { interpretAgentSessionFrame } from "./sse.js";
import { applySessionUpdate, hydrateAgentClis, hydrateSessions, setAgentState } from "./store.js";

type AgentEventStream = ReturnType<ServerStore["events"]>;

// 서버·세션별 직전 보고 activity. idle/awaiting 전이를 감지해 중복 없이 notification을 보낸다.
export const AGENT_CONNECTION_RETAIN_KEY = "execution:agent-connection";

const lastActivityBucket = createServerBucket<Map<string, ObjectiveActivity | "dormant">>({
  key: AGENT_CONNECTION_RETAIN_KEY,
  create: () => new Map(),
  dispose: (map) => { map.clear(); },
});
// 채팅이 인수한 Objective의 축도 이제 서버 세션 스냅샷이 진다(chatActive/chatWorking). 그래서
// "채팅 뷰가 열려 있는 동안만 터미널 스냅샷을 막는" 클라이언트 인수 표시는 더 필요하지 않다 —
// 축의 주인이 열려 있다 닫히는 패널이면 패널을 닫는 순간 축이 폴백으로 되돌아 다시 휴면이 된다.

/** 함대의 머신마다 세션 상태를 받아 그 머신에 적는다. */
export function startAgentConnection(): () => void {
  return onEveryMachine(followAgentSessions);
}

function followAgentSessions(server: ServerStore): () => void {
  let disposed = false;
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

  const handleEvent = (stream: AgentEventStream, event: "session:updated" | "session:attention", rawData: string): void => {
    if (disposed || activeStream !== stream) return;
    const interpreted = interpretAgentSessionFrame({ event, data: rawData });
    if (!interpreted) return;
    applySessionUpdate(interpreted.session, server);
    if (interpreted.kind === "session") {
      applyRuntime(interpreted.session.sessionId, sessionRuntime(interpreted.session), server);
      return;
    }
    // idle_prompt(정상 유휴)는 새 hook matcher에서 제외되지만, 업그레이드 전환기의 in-flight 세션이나
    // 아직 재렌더되지 않은 hooks.json이 옛 matcher로 idle_prompt를 보낼 수 있다. 그 호환성을 위해
    // idle_prompt는 client에서도 명시적으로 드롭한다(awaiting 전이 안 함). 나머지(permission_prompt·
    // elicitation_dialog, 그리고 reason 없는 AskUserQuestion=PreToolUse)는 입력 대기이므로 awaiting로 전이한다.
    if (interpreted.reason !== "idle_prompt") {
      // attention 도 같은 권위 경로를 지난다 — 직행 필자가 남으면 채팅 런타임을 덮어쓴다.
      applyRuntime(interpreted.session.sessionId, sessionRuntime({ ...interpreted.session, attentionPending: true }), server);
    }
  };

  const triggerResync = (stream: AgentEventStream): void => {
    if (disposed || activeStream !== stream || stream.state.get() !== "open") return;
    cancelSync();
    const attempt = syncAttempt;
    const controller = new AbortController();
    activeSyncAbort = controller;
    void resyncSnapshots(controller.signal, server).then(() => {
      if (disposed || attempt !== syncAttempt || activeStream !== stream || stream.state.get() !== "open") return;
      activeSyncAbort = null;
      reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
      setAgentState({ connection: "live", connectionError: null }, server);
      // 스냅샷이 권위로 자리잡은 뒤에야 축을 신뢰할 수 있다고 말한다.
      setObjectiveRuntimeHydration("ready", undefined, server);
    }).catch((error: unknown) => {
      if (disposed || controller.signal.aborted || attempt !== syncAttempt || activeStream !== stream) return;
      activeSyncAbort = null;
      if (isNoActiveConnectionError(error)) return;
      if (isConnectionStoppedError(error)) {
        setAgentState({ connection: "connecting", connectionError: null }, server);
        setObjectiveRuntimeHydration("degraded", undefined, server);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      setAgentState({ connection: "connecting", connectionError: message }, server);
      // 스트림이 끊긴 동안의 상태는 모르는 상태다 — 유휴로 접지 않고 모른다고 말한다.
      setObjectiveRuntimeHydration("degraded", message, server);
      if (stream.state.get() !== "open") return;
      const delay = reconnectDelay;
      reconnectDelay = nextReconnectDelay(reconnectDelay);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        triggerResync(stream);
      }, delay);
    });
  };

  const openStream = (): void => {
    let stream: AgentEventStream;
    try {
      stream = server.events();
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

    const offUpdated = stream.on("session:updated", (data) => handleEvent(stream, "session:updated", data));
    const offAttention = stream.on("session:attention", (data) => handleEvent(stream, "session:attention", data));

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
        triggerResync(stream);
        return;
      }
      cancelSync();
      if (state === "closed") {
        activeStream = null;
        streamCleanup = null;
        detachAndClose(false);
      }
      setAgentState({ connection: "connecting", connectionError: null }, server);
      if (wasOpen) setObjectiveRuntimeHydration("degraded", undefined, server);
    };

    unsubscribeState = stream.state.subscribe(handleStreamState);
    handleStreamState();
  };

  const sync = (): void => {
    if (disposed) return;
    if (!isServerBootAuthorized(server)) {
      if (activeStream !== null) closeCurrentStream();
      setAgentState({ connection: "connecting", connectionError: null }, server);
      return;
    }
    if (activeStream === null) openStream();
  };

  // 첫 스냅샷이 도착하기 전까지는 런타임 축을 신뢰할 수 없다고 먼저 말한다.
  setObjectiveRuntimeHydration("pending", undefined, server);
  setAgentState({ connection: "connecting" }, server);
  const offStatus = server.connection.status.subscribe(sync);
  sync();
  return () => {
    disposed = true;
    offStatus();
    closeCurrentStream();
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
export function applyRuntime(sessionId: string, state: ObjectiveRuntimeState, server: ServerStore | null): void {
  const activity: ObjectiveActivity | "dormant" = state.lifecycle === "dormant" ? "dormant" : state.activity;
  const activityMap = lastActivityBucket.of(server);
  const previous = activityMap.get(sessionId);
  activityMap.set(sessionId, activity);
  setObjectiveRuntime(sessionId, state, server);
  if (previous === activity) return;
  const t = getT(currentTerminalLocale());
  if (activity === "awaiting") {
    raiseObjectiveNotification({ kind: "agent.attention", objectiveId: sessionId, message: t("terminal.notifications.agentInputWaitingBody") }, server);
  } else if (activity === "idle" && (previous === "running" || previous === "awaiting" || previous === "background")) {
    raiseObjectiveNotification({ kind: "agent.ended", objectiveId: sessionId, message: t("terminal.notifications.agentTurnEndedBody") }, server);
  }
}

export function clearSessionActivity(sessionId: string, server: ServerStore | null): void {
  lastActivityBucket.of(server).delete(sessionId);
}

async function resyncSnapshots(signal: AbortSignal, server: ServerStore): Promise<void> {
  const [agentClis, sessions] = await Promise.all([
    fetchAgentState(signal, server),
    fetchSessions(signal, server),
  ]);
  if (signal.aborted) return;
  hydrateAgentClis(agentClis, server);
  hydrateSessions(sessions, server);
  const liveIds = new Set(sessions.map((session) => session.sessionId));
  const activityMap = lastActivityBucket.of(server);
  for (const existingId of [...activityMap.keys()]) {
    if (!liveIds.has(existingId)) activityMap.delete(existingId);
  }
  for (const session of sessions) applyRuntime(session.sessionId, sessionRuntime(session), server);
}
