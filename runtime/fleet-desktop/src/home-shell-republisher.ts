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
  readonly publishShellHome: (origin: string) => Promise<HomeShellPublishResult>;
  /**
   * 집 Console이 새 프로세스(새 출처 또는 새 락 토큰)로 돌아왔을 때 메인 상태를 갱신한다.
   * 메인은 `localConsoleOrigin`, 연결 명부(`notifyHomeRecovered`), 감독 업데이트 구독을 갱신한다.
   */
  readonly onHomeInstanceChanged: (event: HomeInstanceChangedEvent) => void | Promise<void>;
  /**
   * 중계 단절·재개 때 15초 주기를 기다리지 않고 감독자(`syncManagedBrowsers`)를 즉시 재조회한다.
   */
  readonly reconcileManagedHome: () => void | Promise<void>;
  readonly debounceReconcileMs?: number;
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
  dispose(): void;
}

const DEFAULT_DEBOUNCE_RECONCILE_MS = 250;

/**
 * `--own-screen` 모드에서 셸이 시키지 않은 집 Console 재기동(앱 내 업데이트 적용, 자체 복구,
 * 외부에서 Console만 종료 후 재기동) 뒤에도 `PUT /api/v1/desktop/shell` 관리 셸 증명을
 * 메인이 스스로 다시 게시하도록 조율한다.
 *
 * 집 서버는 `connections.join`을 쓰지 않으므로 메인 프로세스가 직접 관측하는 두 신호를 결합한다:
 * 1. 감독자(`managedBrowserLookup`)가 새 `(origin, token)` 인스턴스를 본 때.
 * 2. 메인 중계(`connection-relay`)에서 집 서버 이벤트 스트림·요청이 끊겼다가 다시 열린 때.
 */
export function createHomeShellRepublisher(deps: HomeShellRepublisherDeps): HomeShellRepublisher {
  const debounceReconcileMs = deps.debounceReconcileMs ?? DEFAULT_DEBOUNCE_RECONCILE_MS;
  const setTimeoutFn = deps.setTimeout ?? globalThis.setTimeout;
  const clearTimeoutFn = deps.clearTimeout ?? globalThis.clearTimeout;

  let activeOrigin: string | null = null;
  let lastPublishedOrigin: string | null = null;
  let lastPublishedToken: string | null = null;
  let sawHomeAbsent = false;
  let relayDisconnected = false;
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  let reconcileInFlight = false;
  let disposed = false;
  let workChain: Promise<void> = Promise.resolve();

  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = workChain.then(task, task);
    workChain = run.then(() => undefined, () => undefined);
    return run;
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

  const runPublish = async (origin: string, reason: string): Promise<HomeShellPublishOutcome> => {
    if (disposed) return "rejected";
    const result = await deps.publishShellHome(origin);
    if (disposed) return result.outcome;
    if (result.outcome === "accepted") {
      lastPublishedOrigin = origin;
      lastPublishedToken = result.token;
      if (activeOrigin === origin) {
        relayDisconnected = false;
      }
      deps.log?.(`own-screen shell home published reason=${reason} proven=${result.token !== null}`);
    } else {
      deps.log?.(`own-screen shell home publish skipped/failed reason=${reason} outcome=${result.outcome}`);
    }
    return result.outcome;
  };

  return {
    noteActiveOrigin(origin) {
      return enqueue(async () => {
        if (disposed) return "rejected";
        activeOrigin = origin;
        sawHomeAbsent = false;
        return runPublish(origin, "active-origin");
      });
    },

    observeManagedHome(home) {
      return enqueue(async () => {
        if (disposed) return;
        if (home === null) {
          sawHomeAbsent = true;
          lastPublishedOrigin = null;
          lastPublishedToken = null;
          return;
        }
        const samePublishedInstance =
          !sawHomeAbsent &&
          lastPublishedOrigin === home.origin &&
          lastPublishedToken !== null &&
          lastPublishedToken === home.token;
        if (samePublishedInstance && !relayDisconnected) {
          activeOrigin = home.origin;
          return;
        }
        const previousOrigin = activeOrigin;
        const originChanged = previousOrigin !== null && previousOrigin !== home.origin;
        const instanceChanged =
          sawHomeAbsent ||
          relayDisconnected ||
          originChanged ||
          (lastPublishedOrigin !== null && lastPublishedOrigin !== home.origin) ||
          (lastPublishedToken !== null && lastPublishedToken !== home.token);
        activeOrigin = home.origin;
        sawHomeAbsent = false;
        if (instanceChanged) {
          await deps.onHomeInstanceChanged({ origin: home.origin, originChanged });
        }
        await runPublish(home.origin, instanceChanged ? "managed-home-changed" : "managed-home-proven");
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
        activeOrigin = origin;
        await runPublish(origin, "relay-event-stream-opened");
        // 같은 포트로 새 콘솔이 떴더라도 browserHost·computerUseHost가 새 락 토큰을 바로 잡도록 재조회를 예약한다.
        scheduleReconcile();
      });
    },

    dispose() {
      disposed = true;
      if (reconcileTimer !== null) {
        clearTimeoutFn(reconcileTimer);
        reconcileTimer = null;
      }
    },
  };
}
