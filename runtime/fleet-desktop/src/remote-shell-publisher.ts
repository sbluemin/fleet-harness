import {
  DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY,
  DESKTOP_BROWSER_SURFACE_CAPABILITY,
  DESKTOP_BROWSER_VIEWER_CAPABILITY,
  DESKTOP_SCREEN_PERMISSION_REPORT_AGENT,
} from "@fleet-console/protocol/desktop";

import { DESKTOP_APP_ORIGIN, type DesktopRelayHandler } from "./app-scheme.js";
import { shellPublishHeaders } from "./browser-connection.js";
import type { ConnectionRegistry, RegisteredConnection } from "./connection-registry.js";
import { RELAY_ERROR_HEADER, executePinnedHttpRequest } from "./connection-relay.js";

/** Console 계약의 데스크톱 셸 게시 경로. */
export const DESKTOP_SHELL_PATH = "/api/v1/desktop/shell";

/**
 * 이 Desktop 셸이 원격·로컬 Console에 게시하는 능력 목록.
 * 원격 Console은 `browser-remote-control`이 세션 handle별 게시에 실려 있어야 `remoteControl: true`를 연다.
 */
export const DESKTOP_SHELL_CAPABILITIES: readonly string[] = [
  "local-fonts",
  DESKTOP_BROWSER_SURFACE_CAPABILITY,
  DESKTOP_BROWSER_VIEWER_CAPABILITY,
  DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY,
];

export type RemoteShellPublishOutcome =
  | "accepted"
  | "unauthorized"
  | "forbidden"
  | "rejected"
  | "failed"
  | "stopped"
  | "deferred";

export type RemoteShellPublishReason =
  | "add"
  | "open"
  | "session-lost"
  | "reopen"
  | "home-origin"
  | "retry";

export interface RemoteShellForgetSnapshot {
  readonly origin: string;
  readonly fingerprint: string;
  readonly closed: boolean;
  readonly cookieHeader: string | null;
}

export interface RemoteShellPublisherDeps {
  readonly registry: Pick<ConnectionRegistry, "get" | "subscribe">;
  readonly relayHandler: DesktopRelayHandler;
  readonly getHomeOrigin: () => string | null;
  readonly appVersion: string;
  readonly capabilities?: readonly string[];
  /**
   * `forget` 시 열려 있는 원격 세션에 `{ homeOrigin: null }`을 비차단으로 보내는 전송기
   * (기본값 `executePinnedHttpRequest`).
   */
  readonly sendClearRequest?: typeof executePinnedHttpRequest;
  /** `sendClearRequest`에 실을 Electron UA(기본값 `FleetDesktop Electron/<ver>`). */
  readonly userAgent?: string;
  readonly publishTimeoutMs?: number;
  readonly clearTimeoutMs?: number;
  readonly failureBackoffBaseMs?: number;
  readonly failureBackoffMaxMs?: number;
  readonly now?: () => number;
  readonly setTimeout?: typeof globalThis.setTimeout;
  readonly clearTimeout?: typeof globalThis.clearTimeout;
  readonly log?: (message: string) => void;
}

export interface RemoteShellPublisher {
  /**
   * 원격 연결의 `add`(페어링·재페어링) 또는 `join`("open"·"session-lost"·"reopen") 성공 직후
   * 중계 경로로 `PUT /api/v1/desktop/shell`을 게시한다.
   */
  onJoined(connectionId: string, reason: "add" | "open" | "session-lost" | "reopen"): Promise<RemoteShellPublishOutcome>;
  /** 집 Console 출처가 처음 확정되거나 바뀔 때 대기·활성 원격 연결에 셸 능력을 다시 게시한다. */
  onHomeOriginChanged(homeOrigin: string): void;
  /** 연결이 닫히거나 중단될 때 진행 중 게시와 재시도 타이머를 즉시 멈춘다. */
  stopConnection(connectionId: string): void;
  /**
   * 연결을 잊기 직전 호출한다. 게시·재시도를 즉시 멈추고, 이미 게시한 비닫힘 연결이면
   * `{ homeOrigin: null }` 정리 요청을 비차단·최선 노력으로 보낸다(잊기를 막거나 늦추지 않는다).
   */
  clearOnForget(connectionId: string, snapshot: RemoteShellForgetSnapshot | null): void;
  /** 테스트·종료 정리용: 해당 연결의 직렬 큐가 비워질 때까지 기다린다. */
  whenIdle(connectionId?: string): Promise<void>;
  dispose(): void;
}

const DEFAULT_PUBLISH_TIMEOUT_MS = 5_000;
const DEFAULT_CLEAR_TIMEOUT_MS = 2_000;
const DEFAULT_FAILURE_BACKOFF_BASE_MS = 30_000;
const DEFAULT_FAILURE_BACKOFF_MAX_MS = 5 * 60_000;

const TERMINAL_RELAY_ERRORS = new Set([
  "closed",
  "unknown-connection",
  "unapproved",
  "pairing-needed",
]);

interface ConnectionPublishState {
  joined: boolean;
  hasAttemptedPublish: boolean;
  pendingHomeOrigin: boolean;
  /** join/재join/페어링마다 1씩 오르는 세션 세대. 중계 Set-Cookie 갱신으로 400 재시도가 끊기지 않게 분리한다. */
  joinEpoch: number;
  publishedJoinEpoch: number | null;
  publishedHomeOrigin: string | null;
  attemptedHomeOrigin: string | null;
  failedJoinEpoch: number | null;
  lastFailureOutcome: "unauthorized" | "forbidden" | "rejected" | "failed" | null;
  consecutiveFailures: number;
  nextRetryAtMs: number;
  inFlightJoinEpoch: number | null;
  inFlightAbort: AbortController | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  workChain: Promise<void>;
}

type PutStepResult =
  | { readonly kind: "accepted" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "bad-request" }
  | { readonly kind: "rejected" }
  | { readonly kind: "failed" }
  | { readonly kind: "stopped" };

async function drainResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore body drain errors
  }
}

function isEligibleRemote(connection: RegisteredConnection | null): connection is RegisteredConnection & {
  readonly origin: string;
  readonly fingerprint: string;
} {
  return Boolean(
    connection
    && connection.requiresJoin
    && connection.approved
    && !connection.closed
    && connection.origin
    && connection.fingerprint,
  );
}

/**
 * 원격 연결(`requiresJoin === true`)의 join/재join/세션 복구 뒤 중계 경로로
 * `PUT /api/v1/desktop/shell`을 게시해 원격 Console이 세션 handle별로
 * `browser-remote-control` 능력을 인식하게 한다.
 *
 * 불변식:
 * - 중계(`relayHandler`)와 `shellPublishHeaders(origin, null)`을 쓰므로 원격에 락 토큰·소유자 헤더를 절대 싣지 않는다.
 * - 상류 `Origin`은 원격 리스너 출처, `User-Agent`는 Electron UA, `Cookie`는 해당 연결의 쿠키 항아리를 쓴다.
 * - 400(구 Console)이면 `capabilities`를 빼고 재시도하며, 그래도 400이면 `homeOrigin`만 보낸다.
 * - 401·403(monitoring_read_only 등)은 해당 joinEpoch에서 끝으로 다루며 재시도 루프를 돌리지 않는다. 일시 실패는 지수 백오프 + 같은 결과 1회 로그 규칙을 따른다.
 * - 연결이 닫히거나 잊히면 즉시 게시와 타이머를 멈춘다. 로그에는 보낸 값·원문 오류·쿠키를 절대 남기지 않는다.
 */
export function createRemoteShellPublisher(deps: RemoteShellPublisherDeps): RemoteShellPublisher {
  const capabilities = deps.capabilities ?? DESKTOP_SHELL_CAPABILITIES;
  const sendClearRequest = deps.sendClearRequest ?? executePinnedHttpRequest;
  const publishTimeoutMs = deps.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT_MS;
  const clearTimeoutMs = deps.clearTimeoutMs ?? DEFAULT_CLEAR_TIMEOUT_MS;
  const failureBackoffBaseMs = deps.failureBackoffBaseMs ?? DEFAULT_FAILURE_BACKOFF_BASE_MS;
  const failureBackoffMaxMs = deps.failureBackoffMaxMs ?? DEFAULT_FAILURE_BACKOFF_MAX_MS;
  const now = deps.now ?? (() => Date.now());
  const setTimeoutFn = deps.setTimeout ?? globalThis.setTimeout;
  const clearTimeoutFn = deps.clearTimeout ?? globalThis.clearTimeout;

  const rawUserAgent = typeof deps.userAgent === "string" && deps.userAgent.trim().length > 0 && !/[\r\n]/u.test(deps.userAgent)
    ? deps.userAgent.trim()
    : typeof process.versions.electron === "string" && process.versions.electron.length > 0
      ? `FleetDesktop Electron/${process.versions.electron}`
      : null;
  const resolvedUserAgent = rawUserAgent !== null && rawUserAgent !== DESKTOP_SCREEN_PERMISSION_REPORT_AGENT
    ? rawUserAgent
    : null;

  const states = new Map<string, ConnectionPublishState>();
  const pendingClears = new Set<AbortController>();
  let disposed = false;

  const getOrCreateState = (connectionId: string): ConnectionPublishState => {
    let state = states.get(connectionId);
    if (!state) {
      state = {
        joined: false,
        hasAttemptedPublish: false,
        pendingHomeOrigin: false,
        joinEpoch: 0,
        publishedJoinEpoch: null,
        publishedHomeOrigin: null,
        attemptedHomeOrigin: null,
        failedJoinEpoch: null,
        lastFailureOutcome: null,
        consecutiveFailures: 0,
        nextRetryAtMs: 0,
        inFlightJoinEpoch: null,
        inFlightAbort: null,
        retryTimer: null,
        workChain: Promise.resolve(),
      };
      states.set(connectionId, state);
    }
    return state;
  };

  const clearRetryTimer = (state: ConnectionPublishState): void => {
    if (state.retryTimer !== null) {
      clearTimeoutFn(state.retryTimer);
      state.retryTimer = null;
    }
  };

  const resetFailureBackoff = (state: ConnectionPublishState): void => {
    state.failedJoinEpoch = null;
    state.lastFailureOutcome = null;
    state.consecutiveFailures = 0;
    state.nextRetryAtMs = 0;
  };

  const abortInFlight = (state: ConnectionPublishState): void => {
    const controller = state.inFlightAbort;
    state.inFlightAbort = null;
    state.inFlightJoinEpoch = null;
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }
  };

  const stopConnection = (connectionId: string): void => {
    const state = states.get(connectionId);
    if (!state) return;
    clearRetryTimer(state);
    abortInFlight(state);
    state.joined = false;
    state.pendingHomeOrigin = false;
    state.hasAttemptedPublish = false;
    states.delete(connectionId);
  };

  const enqueueForConnection = <T,>(
    state: ConnectionPublishState,
    task: () => Promise<T>,
  ): Promise<T> => {
    const run = state.workChain.then(task, task);
    state.workChain = run.then(() => undefined, () => undefined);
    return run;
  };

  const putViaRelay = async (
    connectionId: string,
    state: ConnectionPublishState,
    targetEpoch: number,
    body: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<PutStepResult> => {
    if (disposed || signal.aborted || states.get(connectionId) !== state || state.joinEpoch !== targetEpoch) {
      return { kind: "stopped" };
    }
    const latest = deps.registry.get(connectionId);
    if (!isEligibleRemote(latest)) {
      return { kind: "stopped" };
    }
    const syntheticUrl = `${DESKTOP_APP_ORIGIN}/s/${encodeURIComponent(connectionId)}${DESKTOP_SHELL_PATH}`;
    // 원격에는 관리 증명(락 토큰·소유자 헤더)을 절대 싣지 않는다(`shellPublishHeaders(origin, null)`).
    const headers = shellPublishHeaders(latest.origin, null);
    const request = new Request(syntheticUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    let response: Response;
    try {
      response = await deps.relayHandler(request, {
        connectionId,
        contractPath: DESKTOP_SHELL_PATH,
        search: "",
      });
    } catch {
      if (disposed || signal.aborted) return { kind: "stopped" };
      return { kind: "failed" };
    }
    await drainResponseBody(response);
    if (disposed || signal.aborted) return { kind: "stopped" };
    if (response.ok) return { kind: "accepted" };
    if (response.status === 401) return { kind: "unauthorized" };
    if (response.status === 403) return { kind: "forbidden" };
    if (response.status === 400) return { kind: "bad-request" };
    if (response.status === 502) {
      const relayError = response.headers.get(RELAY_ERROR_HEADER)?.trim().toLowerCase() ?? "";
      if (TERMINAL_RELAY_ERRORS.has(relayError)) {
        return { kind: "stopped" };
      }
      return { kind: "failed" };
    }
    return { kind: "rejected" };
  };

  const executePublish = async (
    connectionId: string,
    state: ConnectionPublishState,
    targetEpoch: number,
    reason: RemoteShellPublishReason,
  ): Promise<RemoteShellPublishOutcome> => {
    if (disposed || states.get(connectionId) !== state || !state.joined) {
      return "stopped";
    }
    const current = deps.registry.get(connectionId);
    if (!isEligibleRemote(current)) {
      stopConnection(connectionId);
      return "stopped";
    }
    if (state.joinEpoch !== targetEpoch) {
      // 더 새 세션으로 이미 재join됐으므로 옛 세대 시도는 조용히 접는다.
      return "stopped";
    }
    const homeOrigin = deps.getHomeOrigin();
    if (!homeOrigin) {
      state.pendingHomeOrigin = true;
      return "deferred";
    }
    state.pendingHomeOrigin = false;
    state.attemptedHomeOrigin = homeOrigin;
    state.hasAttemptedPublish = true;

    const attemptAbort = new AbortController();
    state.inFlightAbort = attemptAbort;
    state.inFlightJoinEpoch = targetEpoch;
    let timedOut = false;
    const timeoutHandle = publishTimeoutMs > 0
      ? setTimeoutFn(() => {
        timedOut = true;
        attemptAbort.abort();
      }, publishTimeoutMs)
      : null;
    (timeoutHandle as { unref?: () => void } | null)?.unref?.();

    let result: PutStepResult;
    try {
      const capable = await putViaRelay(
        connectionId,
        state,
        targetEpoch,
        {
          homeOrigin,
          version: deps.appVersion,
          capabilities: [...capabilities],
        },
        attemptAbort.signal,
      );
      if (capable.kind === "bad-request") {
        // 옛 Console은 capabilities 키를 400으로 거절한다 — capabilities를 빼고 버전만 다시 보낸다.
        const versioned = await putViaRelay(
          connectionId,
          state,
          targetEpoch,
          {
            homeOrigin,
            version: deps.appVersion,
          },
          attemptAbort.signal,
        );
        if (versioned.kind === "bad-request") {
          const homeOnly = await putViaRelay(
            connectionId,
            state,
            targetEpoch,
            { homeOrigin },
            attemptAbort.signal,
          );
          result = homeOnly.kind === "bad-request" ? { kind: "rejected" } : homeOnly;
        } else {
          result = versioned;
        }
      } else {
        result = capable;
      }
    } finally {
      if (timeoutHandle !== null) clearTimeoutFn(timeoutHandle);
      if (state.inFlightAbort === attemptAbort) {
        state.inFlightAbort = null;
        state.inFlightJoinEpoch = null;
      }
    }

    if (timedOut) {
      result = { kind: "failed" };
    }

    if (disposed || states.get(connectionId) !== state || !state.joined) {
      return "stopped";
    }
    const after = deps.registry.get(connectionId);
    if (!isEligibleRemote(after)) {
      stopConnection(connectionId);
      return "stopped";
    }
    if (state.joinEpoch !== targetEpoch) {
      return "stopped";
    }

    if (result.kind === "accepted") {
      state.publishedJoinEpoch = targetEpoch;
      state.publishedHomeOrigin = homeOrigin;
      resetFailureBackoff(state);
      deps.log?.(`remote-shell published id=${connectionId} reason=${reason}`);
      return "accepted";
    }

    if (result.kind === "stopped") {
      stopConnection(connectionId);
      return "stopped";
    }

    if (result.kind === "unauthorized" || result.kind === "forbidden") {
      // 401(세션 만료·재기동 직후)과 403(monitoring_read_only 등 쓰기 불가 세션)은 이 joinEpoch에서 끝으로 다룬다.
      // 같은 세대에서는 재시도 루프를 돌리지 않고 한 번만 남기며, 다음 join/재join(새 세대)에서만 다시 시도한다.
      const terminalOutcome = result.kind;
      const sameOutcome = state.failedJoinEpoch === targetEpoch && state.lastFailureOutcome === terminalOutcome;
      state.failedJoinEpoch = targetEpoch;
      state.lastFailureOutcome = terminalOutcome;
      if (terminalOutcome === "forbidden" && state.publishedJoinEpoch === null) {
        state.hasAttemptedPublish = false;
      }
      if (!sameOutcome) {
        deps.log?.(`remote-shell publish skipped id=${connectionId} reason=${reason} outcome=${terminalOutcome}`);
      }
      return terminalOutcome;
    }

    const outcome: "rejected" | "failed" = result.kind === "rejected" ? "rejected" : "failed";
    const sameFailure = state.failedJoinEpoch === targetEpoch && state.lastFailureOutcome === outcome;
    state.consecutiveFailures = state.failedJoinEpoch === targetEpoch
      ? state.consecutiveFailures + 1
      : 1;
    const backoffMs = Math.min(
      failureBackoffBaseMs * 2 ** Math.min(state.consecutiveFailures - 1, 8),
      failureBackoffMaxMs,
    );
    state.failedJoinEpoch = targetEpoch;
    state.lastFailureOutcome = outcome;
    state.nextRetryAtMs = now() + backoffMs;
    if (!sameFailure) {
      deps.log?.(`remote-shell publish did not succeed id=${connectionId} reason=${reason} outcome=${outcome} retryAfterMs=${backoffMs}`);
    }

    clearRetryTimer(state);
    state.retryTimer = setTimeoutFn(() => {
      state.retryTimer = null;
      if (disposed || states.get(connectionId) !== state || !state.joined) return;
      const retryConn = deps.registry.get(connectionId);
      if (!isEligibleRemote(retryConn)) {
        stopConnection(connectionId);
        return;
      }
      if (state.joinEpoch !== targetEpoch) return;
      void enqueueForConnection(state, () => executePublish(connectionId, state, targetEpoch, "retry"));
    }, backoffMs);
    (state.retryTimer as { unref?: () => void }).unref?.();
    return outcome;
  };

  // 중계가 401(reason)로 연결을 직접 닫거나 명부에서 제거될 때도 게시·타이머를 즉시 멈춘다.
  const unsubscribeRegistry = deps.registry.subscribe(() => {
    if (disposed) return;
    for (const connectionId of [...states.keys()]) {
      const conn = deps.registry.get(connectionId);
      if (!isEligibleRemote(conn)) {
        stopConnection(connectionId);
      }
    }
  });

  return {
    onJoined(connectionId, reason) {
      if (disposed) return Promise.resolve("stopped");
      const conn = deps.registry.get(connectionId);
      if (!isEligibleRemote(conn)) {
        stopConnection(connectionId);
        return Promise.resolve("stopped");
      }
      const state = getOrCreateState(connectionId);
      state.joined = true;
      state.joinEpoch += 1;
      const targetEpoch = state.joinEpoch;
      clearRetryTimer(state);
      resetFailureBackoff(state);
      // 이전 세션 handle용 게시가 아직 걸려 있으면 끊고 새 세션 handle 게시로 바로 넘어간다.
      if (state.inFlightAbort && state.inFlightJoinEpoch !== targetEpoch) {
        abortInFlight(state);
      }
      return enqueueForConnection(state, () => executePublish(connectionId, state, targetEpoch, reason));
    },

    onHomeOriginChanged(homeOrigin) {
      if (disposed || !homeOrigin) return;
      for (const [connectionId, state] of [...states.entries()]) {
        if (!state.joined) continue;
        const conn = deps.registry.get(connectionId);
        if (!isEligibleRemote(conn)) {
          stopConnection(connectionId);
          continue;
        }
        const targetEpoch = state.joinEpoch;
        if (state.publishedJoinEpoch === targetEpoch && state.publishedHomeOrigin === homeOrigin) {
          continue;
        }
        if (
          state.failedJoinEpoch === targetEpoch
          && (state.lastFailureOutcome === "unauthorized" || state.lastFailureOutcome === "forbidden")
        ) {
          continue;
        }
        if (
          !state.pendingHomeOrigin
          && state.consecutiveFailures > 0
          && state.failedJoinEpoch === targetEpoch
          && state.attemptedHomeOrigin === homeOrigin
          && now() < state.nextRetryAtMs
        ) {
          continue;
        }
        clearRetryTimer(state);
        void enqueueForConnection(state, () => executePublish(connectionId, state, targetEpoch, "home-origin"));
      }
    },

    stopConnection,

    clearOnForget(connectionId, snapshot) {
      const previous = states.get(connectionId);
      const shouldSendClear = Boolean(
        !disposed
        && previous?.hasAttemptedPublish
        && snapshot
        && !snapshot.closed
        && snapshot.origin
        && snapshot.fingerprint
        && snapshot.cookieHeader,
      );
      stopConnection(connectionId);
      if (!shouldSendClear || !snapshot || !snapshot.cookieHeader) {
        return;
      }

      const clearAbort = new AbortController();
      pendingClears.add(clearAbort);
      const headers: Record<string, string> = {
        ...shellPublishHeaders(snapshot.origin, null),
        "Sec-Fetch-Site": "same-origin",
        Cookie: snapshot.cookieHeader,
      };
      if (resolvedUserAgent !== null) {
        headers["User-Agent"] = resolvedUserAgent;
      }

      void sendClearRequest({
        origin: snapshot.origin,
        expectedFingerprint: snapshot.fingerprint,
        method: "PUT",
        pathWithSearch: DESKTOP_SHELL_PATH,
        headers,
        body: JSON.stringify({ homeOrigin: null }),
        signal: clearAbort.signal,
        agent: false,
        timeoutMs: clearTimeoutMs,
      })
        .then((res) => {
          res.stream.resume();
        })
        .catch(() => {
          // 잊기 직전 최선 노력 정리 — 실패해도 잊기 동작을 막거나 원문 오류·쿠키를 남기지 않는다.
        })
        .finally(() => {
          pendingClears.delete(clearAbort);
        });
    },

    async whenIdle(connectionId) {
      if (connectionId !== undefined) {
        const state = states.get(connectionId);
        if (state) await state.workChain;
        return;
      }
      for (const state of [...states.values()]) {
        await state.workChain;
      }
    },

    dispose() {
      disposed = true;
      unsubscribeRegistry();
      for (const connectionId of [...states.keys()]) {
        stopConnection(connectionId);
      }
      for (const controller of [...pendingClears]) {
        if (!controller.signal.aborted) controller.abort();
      }
      pendingClears.clear();
    },
  };
}
