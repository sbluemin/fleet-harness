import type { ManagedBrowserConnection } from "./browser-connection.js";

export type HomeShellPublishOutcome = "accepted" | "unauthorized" | "rejected" | "failed";

export interface HomeShellPublishResult {
  readonly outcome: HomeShellPublishOutcome;
  /** 게시 시점에 증명된 집 Console 락 토큰(로그에 남기지 않는다). 비관리·미증명이면 null. */
  readonly token: string | null;
}

export interface HomeInstanceChangedEvent {
  readonly origin: string;
  /** 새 집 Console이 이전과 다른 출처(포트)로 올라왔는지 여부. */
  readonly originChanged: boolean;
}

export interface HomeShellRepublisherDeps {
  /** `PUT /api/v1/desktop/shell`을 호출해 관리 셸 증명을 게시한다(멱등). */
  readonly publishShellHome: (
    origin: string,
    provenConnection?: ManagedBrowserConnection | null,
  ) => Promise<HomeShellPublishResult>;
  /**
   * 집 Console이 실제로 새 프로세스(부재 뒤 복귀, 새 출처, 또는 새 락 토큰)로 바뀌었을 때만 호출한다.
   * 메인은 `localConsoleOrigin`, 연결 명부(`notifyHomeRecovered`), 감독 업데이트 구독을 갱신한다.
   */
  readonly onHomeInstanceChanged: (event: HomeInstanceChangedEvent) => void | Promise<void>;
  /**
   * 중계 단절·재개 때 15초 주기를 기다리지 않고 감독자(`syncManagedBrowsers`)를 즉시 재조회한다.
   */
  readonly reconcileManagedHome: () => void | Promise<void>;
  readonly debounceReconcileMs?: number;
  /** 게시가 `accepted`가 아닐 때 같은 인스턴스 재시도 백오프 초기 간격(기본 30초, 최대 5분). */
  readonly failureBackoffBaseMs?: number;
  readonly failureBackoffMaxMs?: number;
  readonly now?: () => number;
  readonly setTimeout?: typeof globalThis.setTimeout;
  readonly clearTimeout?: typeof globalThis.clearTimeout;
  readonly log?: (message: string) => void;
}

export interface HomeShellRepublisher {
  /** 기동(`handoffOrigin`) 또는 명시적 수명 동작이 집 출처를 등록할 때 호출한다. */
  noteActiveOrigin(origin: string): Promise<HomeShellPublishOutcome>;
  /**
   * 1차 신호: 감독자(`supervisor.managedBrowserLookup()`)가 판정한 증명된 집 Console 인스턴스.
   * 집이 내려갔거나 타 소유가 되면 `null`을 넘긴다.
   */
  observeManagedHome(home: Pick<ManagedBrowserConnection, "origin" | "token"> | null): Promise<void>;
  /**
   * 2차 신호(단절): 메인이 중계하는 집 서버 요청·이벤트 스트림이 상류 측 원인으로 끊겼다.
   */
  onHomeRelayDisconnected(origin: string): void;
  /**
   * 2차 신호(재개): 메인이 중계하는 집 서버의 `text/event-stream`이 2xx로 열렸다.
   */
  onHomeEventStreamOpened(origin: string): Promise<void>;
  /**
   * 1차 신호(WSL): 감독자(`wslConsoles.managedBrowserLookup()`)가 판정한 증명된 관리 WSL Console 목록.
   * 일시 미검증(`unverified`) 키는 `keepKeys`로 보존하고, 목록과 `keepKeys` 모두에서 사라진 슬롯만 정리한다.
   */
  observeManagedWsl(
    connections: readonly ManagedBrowserConnection[],
    options?: { readonly keepKeys?: ReadonlySet<string> },
  ): Promise<void>;
  /**
   * 2차 신호(WSL 단절): 메인이 중계하는 관리 WSL 요청·이벤트 스트림이 상류 측 원인으로 끊겼다.
   */
  onManagedWslRelayDisconnected(key: string, origin: string): void;
  /**
   * 2차 신호(WSL 재개): 메인이 중계하는 관리 WSL의 `text/event-stream`이 2xx로 열렸다.
   */
  onManagedWslEventStreamOpened(key: string, origin: string): Promise<void>;
  dispose(): void;
}

const DEFAULT_DEBOUNCE_RECONCILE_MS = 250;
const DEFAULT_FAILURE_BACKOFF_BASE_MS = 30_000;
const DEFAULT_FAILURE_BACKOFF_MAX_MS = 5 * 60_000;

/**
 * `--own-screen` 모드에서 셸이 시키지 않은 집 Console 재기동(앱 내 업데이트 적용, 자체 복구,
 * 외부에서 Console만 종료 후 재기동) 뒤에도 `PUT /api/v1/desktop/shell` 관리 셸 증명을
 * 메인이 스스로 다시 게시하도록 조율한다.
 *
 * 집 서버는 `connections.join`을 쓰지 않으므로 메인 프로세스가 직접 관측하는 두 신호를 결합한다:
 * 1. 감독자(`managedBrowserLookup`)가 새 `(origin, token)` 인스턴스를 본 때.
 * 2. 메인 중계(`connection-relay`)에서 집 서버 이벤트 스트림·요청이 끊겼다가 다시 열린 때.
 *
 * - 단일 요청의 일시 실패 뒤 같은 `(origin, token)` 프로세스가 여전히 살아 있으면
 *   실제 재기동(`onHomeInstanceChanged` / `self-recovery`)으로 취급하지 않는다.
 * - 게시가 `accepted`가 아니면 같은 인스턴스에 대해 지수 백오프로 재시도 간격을 벌리고,
 *   같은 `(origin, outcome)` 실패 로그는 한 번만 남긴다.
 */
export function createHomeShellRepublisher(deps: HomeShellRepublisherDeps): HomeShellRepublisher {
  const debounceReconcileMs = deps.debounceReconcileMs ?? DEFAULT_DEBOUNCE_RECONCILE_MS;
  const failureBackoffBaseMs = deps.failureBackoffBaseMs ?? DEFAULT_FAILURE_BACKOFF_BASE_MS;
  const failureBackoffMaxMs = deps.failureBackoffMaxMs ?? DEFAULT_FAILURE_BACKOFF_MAX_MS;
  const now = deps.now ?? (() => Date.now());
  const setTimeoutFn = deps.setTimeout ?? globalThis.setTimeout;
  const clearTimeoutFn = deps.clearTimeout ?? globalThis.clearTimeout;

  let activeOrigin: string | null = null;
  let lastPublishedOrigin: string | null = null;
  let lastPublishedToken: string | null = null;
  let sawHomeAbsent = false;
  let relayDisconnected = false;

  // 같은 인스턴스의 비-accepted 게시 반복(15초 주기 PUT·로그 폭주)을 막는 백오프·로그 중복 제거 상태.
  let failedOrigin: string | null = null;
  let failedToken: string | null = null;
  let lastFailureOutcome: Exclude<HomeShellPublishOutcome, "accepted"> | null = null;
  let consecutiveFailures = 0;
  let nextRetryAtMs = 0;

  let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  let reconcileInFlight = false;
  let disposed = false;
  let workChain: Promise<void> = Promise.resolve();

  interface WslPublishSlot {
    connection: ManagedBrowserConnection | null;
    origin: string;
    lastPublishedOrigin: string | null;
    lastPublishedToken: string | null;
    lastPublishedHomeOrigin: string | null;
    relayDisconnected: boolean;
    failedOrigin: string | null;
    failedToken: string | null;
    lastFailureOutcome: Exclude<HomeShellPublishOutcome, "accepted"> | null;
    consecutiveFailures: number;
    nextRetryAtMs: number;
  }
  const wslSlots = new Map<string, WslPublishSlot>();

  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = workChain.then(task, task);
    workChain = run.then(() => undefined, () => undefined);
    return run;
  };

  const resetFailureBackoff = (): void => {
    failedOrigin = null;
    failedToken = null;
    lastFailureOutcome = null;
    consecutiveFailures = 0;
    nextRetryAtMs = 0;
  };

  const resetWslFailureBackoff = (slot: WslPublishSlot): void => {
    slot.failedOrigin = null;
    slot.failedToken = null;
    slot.lastFailureOutcome = null;
    slot.consecutiveFailures = 0;
    slot.nextRetryAtMs = 0;
  };

  const isInFailureBackoffFor = (origin: string, token: string | null): boolean => {
    if (consecutiveFailures === 0 || failedOrigin !== origin) return false;
    if (token !== null && failedToken !== null && failedToken !== token) return false;
    return now() < nextRetryAtMs;
  };

  const isWslInFailureBackoff = (slot: WslPublishSlot, origin: string, token: string | null): boolean => {
    if (slot.consecutiveFailures === 0 || slot.failedOrigin !== origin) return false;
    if (token !== null && slot.failedToken !== null && slot.failedToken !== token) return false;
    return now() < slot.nextRetryAtMs;
  };

  const getOrCreateWslSlot = (key: string, origin: string): WslPublishSlot => {
    const existing = wslSlots.get(key);
    if (existing) return existing;
    const created: WslPublishSlot = {
      connection: null,
      origin,
      lastPublishedOrigin: null,
      lastPublishedToken: null,
      lastPublishedHomeOrigin: null,
      relayDisconnected: false,
      failedOrigin: null,
      failedToken: null,
      lastFailureOutcome: null,
      consecutiveFailures: 0,
      nextRetryAtMs: 0,
    };
    wslSlots.set(key, created);
    return created;
  };

  const scheduleReconcile = (): void => {
    if (disposed || reconcileTimer !== null) return;
    reconcileTimer = setTimeoutFn(() => {
      reconcileTimer = null;
      if (disposed || reconcileInFlight) return;
      reconcileInFlight = true;
      void Promise.resolve()
        .then(() => deps.reconcileManagedHome())
        .catch(() => undefined)
        .finally(() => {
          reconcileInFlight = false;
        });
    }, debounceReconcileMs);
    (reconcileTimer as { unref?: () => void }).unref?.();
  };

  const runPublish = async (
    origin: string,
    reason: string,
    observedToken: string | null = null,
  ): Promise<HomeShellPublishResult> => {
    if (disposed) return { outcome: "rejected", token: null };
    const result = await deps.publishShellHome(origin);
    if (disposed) return result;
    if (result.outcome === "accepted") {
      const sameOrigin = lastPublishedOrigin === origin;
      lastPublishedOrigin = origin;
      lastPublishedToken = result.token ?? (sameOrigin ? lastPublishedToken : null);
      resetFailureBackoff();
      if (activeOrigin === origin) {
        relayDisconnected = false;
      }
      deps.log?.(`own-screen shell home published reason=${reason} proven=${result.token !== null}`);
    } else {
      const tokenForFailure = result.token ?? observedToken;
      const sameFailure = failedOrigin === origin && lastFailureOutcome === result.outcome;
      consecutiveFailures = failedOrigin === origin && (failedToken === tokenForFailure || tokenForFailure === null)
        ? consecutiveFailures + 1
        : 1;
      const backoffMs = Math.min(
        failureBackoffBaseMs * 2 ** Math.min(consecutiveFailures - 1, 8),
        failureBackoffMaxMs,
      );
      failedOrigin = origin;
      failedToken = tokenForFailure;
      lastFailureOutcome = result.outcome;
      nextRetryAtMs = now() + backoffMs;
      if (!sameFailure) {
        deps.log?.(
          `own-screen shell home publish did not succeed reason=${reason} outcome=${result.outcome} retryAfterMs=${backoffMs}`,
        );
      }
    }
    return result;
  };

  const runWslPublish = async (
    key: string,
    slot: WslPublishSlot,
    origin: string,
    reason: string,
    provenConnection: ManagedBrowserConnection | null,
  ): Promise<HomeShellPublishResult> => {
    if (disposed || activeOrigin === null) return { outcome: "rejected", token: null };
    const homeOriginAtPublish = activeOrigin;
    const result = await deps.publishShellHome(origin, provenConnection);
    if (disposed || wslSlots.get(key) !== slot) return result;
    if (result.outcome === "accepted") {
      const sameOrigin = slot.lastPublishedOrigin === origin;
      slot.lastPublishedOrigin = origin;
      slot.lastPublishedToken = result.token ?? (sameOrigin ? slot.lastPublishedToken : null);
      slot.lastPublishedHomeOrigin = homeOriginAtPublish;
      resetWslFailureBackoff(slot);
      if (slot.origin === origin) {
        slot.relayDisconnected = false;
      }
      deps.log?.(`own-screen shell wsl published reason=${reason} proven=${result.token !== null}`);
    } else {
      const tokenForFailure = result.token ?? provenConnection?.token ?? null;
      const sameFailure = slot.failedOrigin === origin && slot.lastFailureOutcome === result.outcome;
      slot.consecutiveFailures =
        slot.failedOrigin === origin && (slot.failedToken === tokenForFailure || tokenForFailure === null)
          ? slot.consecutiveFailures + 1
          : 1;
      const backoffMs = Math.min(
        failureBackoffBaseMs * 2 ** Math.min(slot.consecutiveFailures - 1, 8),
        failureBackoffMaxMs,
      );
      slot.failedOrigin = origin;
      slot.failedToken = tokenForFailure;
      slot.lastFailureOutcome = result.outcome;
      slot.nextRetryAtMs = now() + backoffMs;
      if (!sameFailure) {
        deps.log?.(
          `own-screen shell wsl publish did not succeed reason=${reason} outcome=${result.outcome} retryAfterMs=${backoffMs}`,
        );
      }
    }
    return result;
  };

  const flushTrackedWslForActiveOrigin = async (
    reason: string,
    options?: { readonly resetUnacceptedBackoff?: boolean },
  ): Promise<void> => {
    if (disposed || activeOrigin === null) return;
    for (const [key, slot] of [...wslSlots]) {
      if (disposed || wslSlots.get(key) !== slot) continue;
      const currentHomeOrigin = activeOrigin;
      if (currentHomeOrigin === null) return;
      const alreadyCurrent =
        !slot.relayDisconnected
        && slot.lastPublishedOrigin === slot.origin
        && slot.lastPublishedHomeOrigin === currentHomeOrigin;
      if (alreadyCurrent) continue;
      if (options?.resetUnacceptedBackoff || slot.lastPublishedHomeOrigin !== currentHomeOrigin) {
        resetWslFailureBackoff(slot);
      } else if (isWslInFailureBackoff(slot, slot.origin, slot.connection?.token ?? null)) {
        continue;
      }
      const provenConnection = slot.relayDisconnected ? null : slot.connection;
      await runWslPublish(key, slot, slot.origin, reason, provenConnection);
    }
  };

  return {
    noteActiveOrigin(origin) {
      return enqueue(async () => {
        if (disposed) return "rejected";
        if (activeOrigin !== origin) {
          resetFailureBackoff();
        }
        activeOrigin = origin;
        sawHomeAbsent = false;
        const result = await runPublish(origin, "active-origin");
        await flushTrackedWslForActiveOrigin("home-origin-active", { resetUnacceptedBackoff: true });
        return result.outcome;
      });
    },

    observeManagedHome(home) {
      return enqueue(async () => {
        if (disposed) return;
        if (home === null) {
          sawHomeAbsent = true;
          lastPublishedOrigin = null;
          lastPublishedToken = null;
          resetFailureBackoff();
          return;
        }
        const homeOriginChanged = activeOrigin !== home.origin;
        const samePublishedInstance =
          !sawHomeAbsent &&
          lastPublishedOrigin === home.origin &&
          lastPublishedToken !== null &&
          lastPublishedToken === home.token;
        if (samePublishedInstance) {
          activeOrigin = home.origin;
          // 같은 (origin, token) 프로세스가 그대로 살아 있으면 일시 중계 실패 표시만 내리고
          // 실제 재기동(self-recovery) 알림이나 중복 PUT을 내지 않는다.
          if (relayDisconnected) {
            relayDisconnected = false;
          }
          if (homeOriginChanged) {
            await flushTrackedWslForActiveOrigin("home-origin-changed");
          }
          return;
        }

        const previousOrigin = activeOrigin;
        const originChanged = previousOrigin !== null && previousOrigin !== home.origin;
        const processRestarted =
          sawHomeAbsent ||
          originChanged ||
          (lastPublishedOrigin !== null && lastPublishedOrigin !== home.origin) ||
          (lastPublishedToken !== null && lastPublishedToken !== home.token);

        if (processRestarted) {
          resetFailureBackoff();
        } else if (isInFailureBackoffFor(home.origin, home.token)) {
          activeOrigin = home.origin;
          if (homeOriginChanged) {
            await flushTrackedWslForActiveOrigin("home-origin-changed");
          }
          return;
        }

        const wasRelayDisconnected = relayDisconnected;
        activeOrigin = home.origin;
        sawHomeAbsent = false;
        if (processRestarted) {
          await deps.onHomeInstanceChanged({ origin: home.origin, originChanged });
        }
        const reason = processRestarted
          ? "managed-home-restarted"
          : wasRelayDisconnected
            ? "relay-recovered"
            : "managed-home-proven";
        await runPublish(home.origin, reason, home.token);
        if (homeOriginChanged) {
          await flushTrackedWslForActiveOrigin("home-origin-changed");
        }
      });
    },

    onHomeRelayDisconnected(origin) {
      if (disposed) return;
      if (activeOrigin !== null && origin !== activeOrigin) return;
      relayDisconnected = true;
      scheduleReconcile();
    },

    onHomeEventStreamOpened(origin) {
      return enqueue(async () => {
        if (disposed) return;
        if (activeOrigin !== null && origin !== activeOrigin) return;
        const needsPublish = relayDisconnected || lastPublishedOrigin !== origin;
        if (!needsPublish) return;
        if (!relayDisconnected && isInFailureBackoffFor(origin, null)) return;
        const previousPublishedOrigin = lastPublishedOrigin;
        const previousPublishedToken = lastPublishedToken;
        activeOrigin = origin;
        const result = await runPublish(origin, "relay-event-stream-reopened");
        if (
          !disposed &&
          result.outcome === "accepted" &&
          previousPublishedOrigin === origin &&
          previousPublishedToken !== null &&
          result.token !== null &&
          result.token !== previousPublishedToken
        ) {
          await deps.onHomeInstanceChanged({ origin, originChanged: false });
        }
        // 같은 포트로 새 콘솔이 떴더라도 browserHost·computerUseHost가 새 락 토큰을 바로 잡도록 재조회를 예약한다.
        scheduleReconcile();
      });
    },

    observeManagedWsl(connections, options) {
      return enqueue(async () => {
        if (disposed) return;
        const seenKeys = new Set(connections.map((connection) => connection.key));
        for (const key of [...wslSlots.keys()]) {
          if (!seenKeys.has(key) && !options?.keepKeys?.has(key)) {
            wslSlots.delete(key);
          }
        }
        for (const connection of connections) {
          if (disposed) return;
          const slot = getOrCreateWslSlot(connection.key, connection.origin);
          const originChanged = slot.origin !== connection.origin;
          slot.connection = connection;
          slot.origin = connection.origin;

          const samePublishedInstance =
            slot.lastPublishedOrigin === connection.origin
            && slot.lastPublishedToken !== null
            && slot.lastPublishedToken === connection.token
            && activeOrigin !== null
            && slot.lastPublishedHomeOrigin === activeOrigin;
          if (samePublishedInstance) {
            if (slot.relayDisconnected) {
              slot.relayDisconnected = false;
            }
            continue;
          }
          // 집 출처가 아직 확정되지 않았다면 실패 백오프를 태우지 않고 보류한다(noteActiveOrigin·observeManagedHome 이 이어서 게시).
          if (activeOrigin === null) continue;

          const instanceOrHomeChanged =
            originChanged
            || (slot.lastPublishedOrigin !== null && slot.lastPublishedOrigin !== connection.origin)
            || (slot.lastPublishedToken !== null && slot.lastPublishedToken !== connection.token)
            || (slot.lastPublishedHomeOrigin !== null && slot.lastPublishedHomeOrigin !== activeOrigin);

          if (instanceOrHomeChanged) {
            resetWslFailureBackoff(slot);
          } else if (isWslInFailureBackoff(slot, connection.origin, connection.token)) {
            continue;
          }

          const reason = instanceOrHomeChanged
            ? "managed-wsl-restarted"
            : slot.relayDisconnected
              ? "wsl-relay-recovered"
              : "managed-wsl-proven";
          await runWslPublish(connection.key, slot, connection.origin, reason, connection);
        }
      });
    },

    onManagedWslRelayDisconnected(key, origin) {
      if (disposed) return;
      const existing = wslSlots.get(key);
      if (existing && existing.origin !== origin) return;
      const slot = existing ?? getOrCreateWslSlot(key, origin);
      slot.relayDisconnected = true;
      scheduleReconcile();
    },

    onManagedWslEventStreamOpened(key, origin) {
      return enqueue(async () => {
        if (disposed) return;
        const slot = getOrCreateWslSlot(key, origin);
        if (slot.origin !== origin) {
          slot.origin = origin;
          slot.connection = null;
        }
        const needsPublish =
          slot.relayDisconnected
          || slot.lastPublishedOrigin !== origin
          || (activeOrigin !== null && slot.lastPublishedHomeOrigin !== activeOrigin);
        if (!needsPublish) return;
        if (activeOrigin === null) {
          scheduleReconcile();
          return;
        }
        if (!slot.relayDisconnected && isWslInFailureBackoff(slot, origin, null)) return;
        // 상류 단절 뒤 재연결은 같은 포트 재기동(새 락 토큰)일 수 있으므로 캐시된 이전 증명 대신 최신 조회로 게시한다.
        await runWslPublish(key, slot, origin, "wsl-relay-event-stream-reopened", null);
        scheduleReconcile();
      });
    },

    dispose() {
      disposed = true;
      wslSlots.clear();
      if (reconcileTimer !== null) {
        clearTimeoutFn(reconcileTimer);
        reconcileTimer = null;
      }
    },
  };
}
