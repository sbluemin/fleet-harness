import { useCallback, useSyncExternalStore } from "react";

import {
  UPDATE_FAILED_CONSOLE_RETURN_MS,
  parseConsoleUpdateFailureReason,
  parseConsoleUpdateOldConsoleEnding,
} from "@fleet-console/protocol/lifecycle/update";
import { parseConsoleLifecycleWait, type ConsoleLifecycleWait } from "@fleet-console/protocol/lifecycle/wait";

import { ApiError, ConsoleUpdateApplyFailure } from "../../../core/client/src/integration/api.js";
import { hasConsoleVersionDrifted } from "../../../core/client/src/integration/console-version.js";
import { subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import type {
  ConsoleUpdateApplyAcceptedResponse,
  ConsoleUpdateApplyFailureProgress,
  ConsoleUpdateProgress,
} from "../../../core/client/src/integration/types.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { NoActiveConnectionError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

/**
 * 업데이트는 이 화면이 잠시 서버를 잃는 일이다. 그동안 사실을 들고 있을 수 있는 것은
 * 서버가 아니라 이 탭과, 돌아온 서버가 디스크에서 읽어 오는 기록 둘뿐이다.
 *
 * 그래서 이 store는 두 축으로 판정한다.
 * - **watching**: 이 탭이 방금 업데이트를 눌렀다(또는 진행 중인 것을 발견했다). 서버가
 *   닿지 않아도 커튼은 내려가지 않는다 — 닿지 않는 것이 곧 진행 중이라는 뜻이기 때문이다.
 * - **progress**: 서버가 답할 수 있을 때 읽어 온 사실. 종착(completed/failed)만이 커튼을 걷는다.
 *
 * 각 서버의 상태는 `ServerStore.retain("updates", ...)` 안에 독립적으로 보관되며,
 * 영속 확인 기록(`seen`)은 `server.storage`, 탭 지켜보기(`watching`·`stage`)는 `server.sessionStorage`를 쓴다.
 */

/**
 * 화면이 **직접 겪은** 단계. 워커의 국면은 서버가 살아 있을 때만 읽히고, 서버가 사라지는
 * 동안에는 마지막으로 읽은 국면이 낡은 채 남는다. 그래서 단계는 국면이 아니라 이 탭이
 * 관측한 사실로 정한다 — 적용 직후(stopping), 처음 닿지 않음(installing), 끊긴 뒤 다시
 * 닿음(reconnecting). 한 번 도달한 단계로 되돌아가지 않는다.
 */
export type UpdateCurtainStage = "stopping" | "installing" | "reconnecting";

/** 커튼이 약속하는 단계, 순서 그대로. */
export const UPDATE_CURTAIN_STAGES: readonly UpdateCurtainStage[] = ["stopping", "installing", "reconnecting"];

export interface UpdateProgressSnapshot {
  /** 커튼을 내릴지 여부. 이 탭이 업데이트를 지켜보는 중이면 true. */
  readonly watching: boolean;
  /**
   * 수락 전에 사람이 기다리는 대기. sessionStorage에 쓰지 않는다. 요청은 이 문서의 것이고,
   * 새로고침은 서버 progress의 wait에서 같은 값을 다시 읽는다.
   */
  readonly preparing: ConsoleLifecycleWait | null;
  readonly progress: ConsoleUpdateProgress | null;
  /** 실패로 끝났고 아직 사용자가 확인하지 않은 실행. 실패 알림이 이것을 읽는다. 성공은 남기지 않는다. */
  readonly outcome: "failed" | null;
  /** 셸이 수행하기로 한 요청. 이 창은 곧 재시작된다. */
  readonly delegated: boolean;
  readonly targetVersion: string | null;
  readonly stage: UpdateCurtainStage;
  /**
   * The Console has stayed silent for UPDATE_FAILED_CONSOLE_RETURN_MS since it stopped answering (a stopping Console closes
   * its listeners first). An update that failed before its install has brought a Console back by then; one that is still
   * installing has not either. The screen says both and keeps watching: only a Console that answers again says which.
   */
  readonly silentPastReturn: boolean;
}

export type ConsoleUpdateRequestResult = "accepted" | "rejected" | "busy";

export interface ServerUpdateStore {
  getSnapshot(): UpdateProgressSnapshot;
  subscribe(listener: () => void): () => void;
  beginUpdateWatch(targetVersion: string | null): void;
  requestConsoleUpdate(
    targetVersion: string,
    options?: { readonly acknowledgeHostRestart?: boolean },
  ): Promise<ConsoleUpdateRequestResult>;
  reportUpdateApplyFailure(progress: ConsoleUpdateApplyFailureProgress): void;
  markUpdateDelegated(targetVersion: string | null): void;
  dismissUpdateWatch(): void;
  acknowledgeUpdateOutcome(): void;
  hydrateUpdateProgress(): void;
  dispose(): void;
}

type Listener = () => void;

const UPDATES_RETAIN_KEY = "updates";
const WATCH_KEY = "fleet-console.update.watching";
/** 도달한 단계. 버전이 바뀌어 문서를 다시 받아도 새 문서가 같은 단계에서 이어 가게 한다. */
const STAGE_KEY = "fleet-console.update.stage";
const SEEN_KEY = "fleet-console.update.seen";
const POLL_INTERVAL_MS = 1_500;
/**
 * 한 번의 진행 조회가 기다리는 한도. 멈춘(SIGSTOP 등) 서버는 연결을 받고도 답하지 않아 요청이 끝나지 않는다 —
 * 그러면 다음 폴링도, 위의 지켜보기 한도도 영영 오지 않는다. 답 없는 조회는 닿지 않은 것으로 다룬다.
 */
const POLL_REQUEST_TIMEOUT_MS = 5_000;
/**
 * 위임에는 진행 기록이 없다 — 워커가 없고, 수행자인 셸은 곧 이 창을 통째로 재시작한다.
 * 폴링은 서버가 아직 닿는지만 확인한다. 그런데 듣는 셸이 없으면 아무 일도 일어나지 않으므로,
 * 그때 커튼이 영원히 남지 않도록 이만큼만 기다린다.
 */
const DELEGATED_TIMEOUT_MS = 60 * 1000;

const IDLE_SNAPSHOT: UpdateProgressSnapshot = {
  watching: false,
  preparing: null,
  progress: null,
  outcome: null,
  delegated: false,
  targetVersion: null,
  stage: "stopping",
  silentPastReturn: false,
};

/** 서버 버전 드리프트 시 문서 리로드 여부. `slots.updates === null`(일반 웹 탭)일 때만 허용한다. */
export function shouldReloadOnServerVersionDrift(hasAppUpdateSlot: boolean): boolean {
  return !hasAppUpdateSlot;
}

function assertUpdateApplyAccepted(value: unknown, status: number): ConsoleUpdateApplyAcceptedResponse {
  const payload = value as Partial<ConsoleUpdateApplyAcceptedResponse>;
  if (!payload || (payload.status !== "accepted" && payload.status !== "delegated")) {
    throw new ApiError(status, "Invalid update response");
  }
  return { status: payload.status };
}

function assertUpdateProgress(value: unknown, status: number): ConsoleUpdateProgress {
  const payload = value as Partial<ConsoleUpdateProgress>;
  const state = payload?.state;
  if (state !== "idle" && state !== "running" && state !== "completed" && state !== "failed") {
    throw new ApiError(status, "Invalid update progress response");
  }
  const oldConsoleOutcome = parseConsoleUpdateOldConsoleEnding(payload.oldConsoleOutcome);
  const reason = parseConsoleUpdateFailureReason(payload.reason);
  const wait = parseConsoleLifecycleWait(payload.wait);
  return {
    state,
    ...(typeof payload.phase === "string" ? { phase: payload.phase } : {}),
    ...(typeof payload.startedAt === "string" ? { startedAt: payload.startedAt } : {}),
    ...(typeof payload.targetVersion === "string" ? { targetVersion: payload.targetVersion } : {}),
    ...(typeof payload.fromVersion === "string" ? { fromVersion: payload.fromVersion } : {}),
    ...(payload.endpointChanged === true ? { endpointChanged: true } : {}),
    ...(typeof payload.error === "string" ? { error: payload.error } : {}),
    ...(oldConsoleOutcome ? { oldConsoleOutcome } : {}),
    ...(reason ? { reason } : {}),
    ...(typeof payload.description === "string" ? { description: payload.description } : {}),
    ...(payload.failureStage === "preflight" || payload.failureStage === "handoff" ? { failureStage: payload.failureStage } : {}),
    ...(wait ? { wait } : {}),
  };
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = await response.clone().json() as { error?: unknown; message?: unknown };
    if (typeof body.message === "string" && body.message.trim().length > 0) return body.message;
    if (typeof body.error === "string" && body.error.trim().length > 0) return body.error;
  } catch {
    // fallback to status text
  }
  return response.statusText || `HTTP ${response.status}`;
}

async function requestApplyOnServer(
  server: ServerStore,
  options: { readonly acknowledgeHostRestart?: boolean } = {},
): Promise<ConsoleUpdateApplyAcceptedResponse> {
  const body = options.acknowledgeHostRestart === true ? JSON.stringify({ acknowledgeHostRestart: true }) : undefined;
  const response = await server.request("/api/v1/updates/apply", {
    method: "POST",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body }),
  });
  if (response.status === 503) {
    const payload: unknown = await response.clone().json().catch(() => null);
    const failure = payload as { error?: unknown; progress?: Partial<ConsoleUpdateApplyFailureProgress> } | null;
    const progress = failure?.progress;
    if (
      failure?.error === "update_worker_unavailable"
      && progress?.state === "failed"
      && progress.phase === "failed"
      && typeof progress.startedAt === "string"
      && progress.startedAt.length > 0
      && typeof progress.fromVersion === "string"
      && typeof progress.targetVersion === "string"
      && typeof progress.reason === "string"
      && typeof progress.description === "string"
      && (progress.failureStage === "preflight" || progress.failureStage === "handoff")
    ) {
      throw new ConsoleUpdateApplyFailure(response.status, {
        state: "failed",
        phase: "failed",
        startedAt: progress.startedAt,
        fromVersion: progress.fromVersion,
        targetVersion: progress.targetVersion,
        reason: parseConsoleUpdateFailureReason(progress.reason) ?? "unknown",
        failureStage: progress.failureStage,
        description: progress.description,
      });
    }
  }
  if (!response.ok) {
    throw new ApiError(response.status, await readErrorMessage(response));
  }
  return assertUpdateApplyAccepted(await response.json(), response.status);
}

/** `AbortSignal.timeout`(iOS 16.4 미만)이 없는 WebView에서도 동일하게 시간 제한 중단 신호를 만든다. */
function createTimeoutSignal(timeoutMs: number): { readonly signal: AbortSignal; readonly dispose: () => void } {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(timeoutMs), dispose: () => undefined };
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timer = null;
    if (!controller.signal.aborted) {
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
    }
  }, timeoutMs);
  return {
    signal: controller.signal,
    dispose: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

async function fetchProgressOnServer(server: ServerStore, signal?: AbortSignal): Promise<ConsoleUpdateProgress> {
  const response = await server.request("/api/v1/updates/progress", { cache: "no-store", ...(signal ? { signal } : {}) });
  if (!response.ok) {
    throw new ApiError(response.status, await readErrorMessage(response));
  }
  return assertUpdateProgress(await response.json(), response.status);
}

function createServerUpdateStore(server: ServerStore): ServerUpdateStore {
  const listeners = new Set<Listener>();
  let store: UpdateProgressSnapshot = IDLE_SNAPSHOT;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let delegatedTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 이 탭이 Console의 침묵을 처음 본 시각. 정지하는 Console은 listener부터 닫으므로 이 시각이 곧 계약의 정지 진입이다 —
   * 그 뒤의 설치는 옛 Console이 끝난 다음에야 시작하므로, 설치 중에 progress를 읽을 수 있는 Console은 없다.
   */
  let silentSince: number | null = null;
  /** 지켜보기가 끝날 때마다 바뀐다. 끝난 지켜보기의 조회가 늦게 돌아와도 폴링을 되살리지 않는다. */
  let watchGeneration = 0;
  /**
   * 이 문서는 끊김을 겪은 뒤 다시 받은 문서다. 여기서 보이는 버전 차이는 낡은 번들이 아니라
   * 서버가 이 실행의 목표와 다른 버전을 말한다는 뜻이므로, 다시 불러와도 해결되지 않는다.
   */
  let reloadedAfterDisconnect = false;
  let disposed = false;

  const setStore = (next: UpdateProgressSnapshot): void => {
    if (disposed) return;
    store = next;
    for (const listener of listeners) listener();
  };

  const readSessionValue = (key: string): string | null => {
    try {
      return server.sessionStorage.get(key);
    } catch {
      return null;
    }
  };

  const writeSessionValue = (key: string, value: string): void => {
    try {
      server.sessionStorage.set(key, value);
    } catch {
      // 저장이 막힌 환경에서도 이 탭이 살아 있는 동안의 커튼은 메모리가 들고 있다.
    }
  };

  const removeSessionValue = (key: string): void => {
    try {
      server.sessionStorage.set(key, null);
    } catch {
      // 위와 같다.
    }
  };

  const readLocalValue = (key: string): string | null => {
    try {
      return server.storage.get(key);
    } catch {
      return null;
    }
  };

  const writeLocalValue = (key: string, value: string): void => {
    try {
      server.storage.set(key, value);
    } catch {
      // 확인 기록이 남지 않으면 다음 방문에 한 번 더 알릴 뿐, 손실은 없다.
    }
  };

  const rememberSeen = (progress: ConsoleUpdateProgress | null): void => {
    const startedAt = progress?.startedAt;
    if (startedAt) writeLocalValue(SEEN_KEY, startedAt);
  };

  const stopWatching = (): void => {
    watchGeneration += 1;
    silentSince = null;
    // 재접속 뒤 드리프트 reload를 막는 표시는 이 실행에만 속한다. 같은 탭의 다음 업데이트는
    // 다시 옛 번들로 시작하므로 reload가 필요하다.
    reloadedAfterDisconnect = false;
    removeSessionValue(WATCH_KEY);
    removeSessionValue(STAGE_KEY);
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (delegatedTimer !== null) {
      clearTimeout(delegatedTimer);
      delegatedTimer = null;
    }
  };

  const concludeUpdate = (progress: ConsoleUpdateProgress & { readonly state: "completed" | "failed" }): void => {
    stopWatching();
    if (progress.state === "completed") {
      rememberSeen(progress);
      setStore(IDLE_SNAPSHOT);
      return;
    }
    setStore({
      ...IDLE_SNAPSHOT,
      progress,
      outcome: "failed",
      targetVersion: progress.targetVersion ?? store.targetVersion,
    });
  };

  /** 단계는 앞으로만 간다. 위임은 창째 재시작되므로 새 문서에 넘길 것이 없다. */
  const reachStage = (stage: UpdateCurtainStage): void => {
    if (UPDATE_CURTAIN_STAGES.indexOf(stage) <= UPDATE_CURTAIN_STAGES.indexOf(store.stage)) return;
    if (!store.delegated) writeSessionValue(STAGE_KEY, stage);
    setStore({ ...store, stage });
  };

  const schedulePoll = (delayMs: number): void => {
    if (disposed) return;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollOnce();
    }, delayMs);
  };

  const followingPreflight = (): boolean => store.preparing === "update-preflight" && !store.watching;

  const beginUpdateWatch = (targetVersion: string | null): void => {
    if (disposed) return;
    writeSessionValue(WATCH_KEY, String(Date.now()));
    writeSessionValue(STAGE_KEY, "stopping");
    setStore({
      ...store,
      preparing: null,
      watching: true,
      outcome: null,
      delegated: false,
      targetVersion,
      stage: "stopping",
      silentPastReturn: false,
    });
    schedulePoll(0);
  };

  const reportUpdateApplyFailure = (progress: ConsoleUpdateApplyFailureProgress): void => {
    if (disposed) return;
    stopWatching();
    setStore({ ...IDLE_SNAPSHOT, progress, outcome: "failed", targetVersion: progress.targetVersion });
  };

  const markUpdateDelegated = (targetVersion: string | null): void => {
    if (disposed) return;
    setStore({
      ...store,
      preparing: null,
      watching: true,
      delegated: true,
      outcome: null,
      targetVersion,
      stage: "stopping",
      silentPastReturn: false,
    });
    schedulePoll(POLL_INTERVAL_MS);
    if (delegatedTimer !== null) clearTimeout(delegatedTimer);
    delegatedTimer = setTimeout(() => {
      delegatedTimer = null;
      // 재시작이 오지 않았다. 성공했다고도 실패했다고도 말할 수 없으므로 아무것도 지어내지
      // 않고 화면만 돌려준다 — 업데이트 표식은 그대로 남아 다시 시도할 수 있다.
      stopWatching();
      setStore({ ...store, preparing: null, watching: false, delegated: false });
    }, DELEGATED_TIMEOUT_MS);
  };

  const adoptRunningProgress = (progress: ConsoleUpdateProgress): void => {
    if (progress.wait === "update-preflight") {
      if (delegatedTimer !== null) {
        clearTimeout(delegatedTimer);
        delegatedTimer = null;
      }
      removeSessionValue(WATCH_KEY);
      removeSessionValue(STAGE_KEY);
      silentSince = null;
      setStore({
        ...store,
        preparing: "update-preflight",
        watching: false,
        delegated: false,
        outcome: null,
        progress,
        targetVersion: progress.targetVersion ?? store.targetVersion,
        silentPastReturn: false,
      });
      schedulePoll(POLL_INTERVAL_MS);
      return;
    }
    if (store.watching) {
      setStore({ ...store, preparing: null, progress, targetVersion: progress.targetVersion ?? store.targetVersion });
      schedulePoll(POLL_INTERVAL_MS);
      return;
    }
    writeSessionValue(WATCH_KEY, String(Date.now()));
    writeSessionValue(STAGE_KEY, "stopping");
    setStore({
      ...store,
      preparing: null,
      watching: true,
      outcome: null,
      delegated: false,
      progress,
      targetVersion: progress.targetVersion ?? null,
      stage: "stopping",
      silentPastReturn: false,
    });
    schedulePoll(POLL_INTERVAL_MS);
  };

  const concludePreparing = (progress: ConsoleUpdateProgress): void => {
    if (progress.state === "running") {
      adoptRunningProgress(progress);
      return;
    }
    if (progress.state === "completed" || progress.state === "failed") {
      concludeUpdate({ ...progress, state: progress.state });
      return;
    }
    stopWatching();
    setStore(IDLE_SNAPSHOT);
  };

  const noteSilence = (): void => {
    const now = Date.now();
    if (silentSince === null) silentSince = now;
    const pastReturn = !store.delegated && now - silentSince >= UPDATE_FAILED_CONSOLE_RETURN_MS;
    if (pastReturn !== store.silentPastReturn) setStore({ ...store, silentPastReturn: pastReturn });
  };

  const pollOnce = async (): Promise<void> => {
    if (disposed) return;
    const generation = watchGeneration;
    let progress: ConsoleUpdateProgress | null = null;
    const pollSignal = createTimeoutSignal(POLL_REQUEST_TIMEOUT_MS);
    try {
      progress = await fetchProgressOnServer(server, pollSignal.signal);
    } catch {
      if (disposed || generation !== watchGeneration) return;
      if (followingPreflight()) {
        // 닿지 않는 것은 Console이 응답을 멈춘 것이다. preflight 다음은 정지이므로 커튼이 이제 사실이다.
        beginUpdateWatch(store.targetVersion);
        return;
      }
      if (!store.watching) return;
      // 닿지 않는 것 자체가 진행 중이라는 신호다 — 커튼을 유지한 채 계속 두드린다.
      reachStage("installing");
      noteSilence();
      schedulePoll(POLL_INTERVAL_MS);
      return;
    } finally {
      pollSignal.dispose();
    }
    if (disposed || generation !== watchGeneration) return;
    if (followingPreflight()) {
      concludePreparing(progress);
      return;
    }
    if (!store.watching) return;
    silentSince = null;
    if (store.silentPastReturn) setStore({ ...store, silentPastReturn: false });
    if (store.stage === "installing") reachStage("reconnecting");
    // 위임의 폴링은 닿는지만 본다. 결과를 말할 워커 기록이 없고, 이 창은 셸이 재시작한다.
    if (store.delegated) {
      schedulePoll(POLL_INTERVAL_MS);
      return;
    }
    if (progress.state === "running") {
      adoptRunningProgress(progress);
      return;
    }
    const hasAppUpdateSlot = getScreenSlots()?.updates != null;
    if (
      progress.state === "completed"
      && !reloadedAfterDisconnect
      && shouldReloadOnServerVersionDrift(hasAppUpdateSlot)
      && server === getActiveServer()
      && hasConsoleVersionDrifted(progress.targetVersion ?? null)
    ) {
      // 콘솔은 새 버전으로 돌아왔지만 이 문서는 웹 탭이 들고 있는 옛 번들이다(`slots.updates === null`).
      // 커튼을 내린 채 새 문서를 받는다 — 지켜보기와 도달한 단계는 남겨 두어, 돌아온 문서가 재연결 단계에서 결과를 읽어 알린다.
      if (pollTimer !== null) clearTimeout(pollTimer);
      pollTimer = null;
      location.reload();
      return;
    }
    if (progress.state === "completed" || progress.state === "failed") {
      concludeUpdate({ ...progress, state: progress.state });
      return;
    }
    // idle: 서버는 어떤 업데이트도 기억하지 못한다. 지켜볼 것이 없다.
    stopWatching();
    setStore(IDLE_SNAPSHOT);
  };

  const hydrateUpdateProgress = (): void => {
    if (disposed) return;
    const resumed = readSessionValue(WATCH_KEY);
    if (resumed !== null) {
      // 이 문서를 받았다는 것은 서버가 닿는다는 뜻이다. 앞선 문서가 끊김을 겪었다면 지금이
      // 곧 재연결이다 — 버전이 바뀌어 다시 받은 문서가 이 경우다.
      const resumedStage = readSessionValue(STAGE_KEY);
      const disconnected = resumedStage !== null && resumedStage !== "stopping";
      reloadedAfterDisconnect = disconnected;
      if (disconnected) writeSessionValue(STAGE_KEY, "reconnecting");
      setStore({ ...store, watching: true, stage: disconnected ? "reconnecting" : "stopping" });
      schedulePoll(0);
      return;
    }
    const generation = watchGeneration;
    void (async () => {
      let progress: ConsoleUpdateProgress | null = null;
      try {
        progress = await fetchProgressOnServer(server);
      } catch {
        return;
      }
      if (disposed || generation !== watchGeneration || progress.state === "idle") return;
      // 이 탭은 업데이트를 시작시키지 않았지만, 서버는 지금 갈아 끼워지는 중이다. 정상 화면을
      // 내주면 곧 사라질 콘솔을 멀쩡한 것처럼 보여주게 된다 — 지금 붙어서 함께 지켜본다.
      if (progress.state === "running") {
        adoptRunningProgress(progress);
        return;
      }
      if (progress.startedAt && readLocalValue(SEEN_KEY) === progress.startedAt) return;
      if (progress.state === "completed") {
        rememberSeen(progress);
        return;
      }
      setStore({
        ...store,
        watching: false,
        progress,
        outcome: "failed",
        delegated: false,
        targetVersion: progress.targetVersion ?? null,
      });
    })();
  };

  // 최초 부팅 훅은 서버당 1회만 돌므로, 비활성 중 시작된 업데이트는 재연결·전환 단일 신호로 다시 확인한다.
  const unsubscribeReconnect = subscribeConsoleReconnect(() => {
    if (disposed || server !== getActiveServer()) return;
    if (server.connection.status.get() !== "open") return;
    if (store.watching || store.preparing !== null) return;
    hydrateUpdateProgress();
  });

  return {
    getSnapshot: () => store,
    subscribe(listener: Listener): () => void {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    beginUpdateWatch,
    async requestConsoleUpdate(
      targetVersion: string,
      options: { readonly acknowledgeHostRestart?: boolean } = {},
    ): Promise<ConsoleUpdateRequestResult> {
      if (disposed || store.preparing !== null || store.watching) return "busy";
      setStore({ ...store, preparing: "update-preflight", outcome: null });
      try {
        const result = await requestApplyOnServer(
          server,
          options.acknowledgeHostRestart === true ? { acknowledgeHostRestart: true } : {},
        );
        if (disposed) return "accepted";
        if (result.status === "delegated") markUpdateDelegated(targetVersion);
        else beginUpdateWatch(targetVersion);
        return "accepted";
      } catch (error) {
        if (disposed) throw error;
        if (error instanceof ConsoleUpdateApplyFailure) {
          reportUpdateApplyFailure(error.progress);
          return "rejected";
        }
        setStore({ ...store, preparing: null });
        throw error;
      }
    },
    reportUpdateApplyFailure,
    markUpdateDelegated,
    dismissUpdateWatch(): void {
      if (disposed) return;
      stopWatching();
      setStore(IDLE_SNAPSHOT);
    },
    acknowledgeUpdateOutcome(): void {
      if (disposed) return;
      rememberSeen(store.progress);
      stopWatching();
      setStore(IDLE_SNAPSHOT);
    },
    hydrateUpdateProgress,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      watchGeneration += 1;
      silentSince = null;
      unsubscribeReconnect();
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (delegatedTimer !== null) {
        clearTimeout(delegatedTimer);
        delegatedTimer = null;
      }
      listeners.clear();
    },
  };
}

/** 서버별 업데이트 진행 상태를 `ServerStore.retain("updates", ...)`에서 꺼내거나 생성한다. */
export function getServerUpdateStore(server: ServerStore): ServerUpdateStore {
  return server.retain(UPDATES_RETAIN_KEY, () => createServerUpdateStore(server), (instance) => instance.dispose());
}

function resolveUpdateStore(server?: ServerStore | null): ServerUpdateStore | null {
  const target = server !== undefined ? server : getActiveServer();
  return target === null ? null : getServerUpdateStore(target);
}

const NOOP_UNSUBSCRIBE = () => undefined;

export function useUpdateProgress(server?: ServerStore | null): UpdateProgressSnapshot {
  const contextServer = useOptionalActiveServerStore();
  const active = resolveUpdateStore(server !== undefined ? server : (contextServer ?? undefined));
  const subscribe = useCallback(
    (listener: Listener) => (active === null ? NOOP_UNSUBSCRIBE : active.subscribe(listener)),
    [active],
  );
  const getSnapshot = useCallback(
    () => (active === null ? IDLE_SNAPSHOT : active.getSnapshot()),
    [active],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 이 탭이 업데이트를 시작시켰다. 서버가 사라지는 것은 이제 고장이 아니라 진행이다. */
export function beginUpdateWatch(targetVersion: string | null): void {
  resolveUpdateStore()?.beginUpdateWatch(targetVersion);
}

/**
 * 버전 행과 업데이트 말풍선이 같이 타는 수락 요청. 대기 중인 상태는 서버별 store가 들고,
 * 화면은 그 상태를 읽기만 한다. 이미 준비 중이거나 커튼을 지켜보는 중이면 아무 일도 하지 않는다.
 */
export async function requestConsoleUpdate(
  targetVersion: string,
  options: { readonly acknowledgeHostRestart?: boolean } = {},
): Promise<ConsoleUpdateRequestResult> {
  const target = resolveUpdateStore();
  if (target === null) throw new NoActiveConnectionError();
  return target.requestConsoleUpdate(targetVersion, options);
}

/** 아직 살아 있는 host가 거절한 이번 실행의 결론. 사유와 설명은 DTO 그대로 표시한다. */
export function reportUpdateApplyFailure(progress: ConsoleUpdateApplyFailureProgress): void {
  resolveUpdateStore()?.reportUpdateApplyFailure(progress);
}

/** 이 설치 레이아웃은 셸이 갈아 끼운다. 창은 곧 재시작되므로 서버가 닿는지만 지켜본다. */
export function markUpdateDelegated(targetVersion: string | null): void {
  resolveUpdateStore()?.markUpdateDelegated(targetVersion);
}

/**
 * 사람이 기다림을 거둔다. 결과를 지어내지 않는다 — 진행 기록은 서버에 남아 있으므로, Console이 돌아오면 다음 부팅이
 * 그 결과를 알린다.
 */
export function dismissUpdateWatch(): void {
  resolveUpdateStore()?.dismissUpdateWatch();
}

export function acknowledgeUpdateOutcome(): void {
  resolveUpdateStore()?.acknowledgeUpdateOutcome();
}

/**
 * 부팅 시 한 번. 두 가지를 회수한다 — 새로고침으로 잃은 커튼과, 재기동을 겪고 돌아온
 * 콘솔이 아직 말하지 않은 결과.
 */
export function hydrateUpdateProgress(): void {
  resolveUpdateStore()?.hydrateUpdateProgress();
}
