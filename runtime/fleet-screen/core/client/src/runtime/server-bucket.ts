import { useSyncExternalStore } from "react";
import { useOptionalActiveServerStore, useOptionalScreenRuntime } from "./screen-context.js";
import { NoActiveConnectionError, type ServerStore, type ServerStoreRegistry } from "./server-store.js";

/**
 * 정식 활성 서버 접근자·서버별 버킷 헬퍼(`core/client/src/runtime/server-bucket.ts`).
 *
 * 과도기 창구(`runtime/transitional/`) 없이 `mountScreen`이 소유한 `ServerStoreRegistry`를
 * 단일 원천으로 삼는다.
 *
 * 설계 원칙:
 * 1. **쓰기·비동기 응답·SSE·소켓**: 반드시 시작 시점의 명시적 `ServerStore`를 고정해
 *    `bucket.forServer(targetStore)`로 기록한다(서버 간 섞임 0건).
 * 2. **읽기(화면 투영)**: React 컴포넌트/훅은 `bucket.useActive()`(`ScreenRuntimeContext`)를,
 *    비-React 명령 핸들러는 모듈 그림자 변수(`let activeServer = null`) 없이 `bucket.current()`
 *    또는 `getActiveServer()` / `deps.servers.active()`를 직접 읽는다.
 * 3. **지연 로드(lazy-import) 안전성**: `subscribeActive(listener)`는 기본값 `{ immediate: true }`로
 *    등록 즉시 현재 활성 서버를 1회(`reason: "initial"`) 동기 통지해, 첫 `mountScreen` 이후
 *    동적 `import()`된 모듈이 `null`을 쥔 채 남는 회귀를 원천 차단한다.
 */

export type ActiveServerChangeReason = "initial" | "switch" | "reopened";

export type ActiveServerListener = (
  store: ServerStore | null,
  reason: ActiveServerChangeReason,
  previous: ServerStore | null,
) => void;

export interface SubscribeActiveServerOptions {
  /**
   * 등록 즉시 현재 활성 서버를 `"initial"` 사유로 1회 동기 통지할지 여부.
   * 기본값 `true` — 지연 import 모듈이 다음 전환 전까지 `null`에 머무는 회귀를 막는다.
   */
  readonly immediate?: boolean;
}

export interface ActiveServerAccess {
  /** 모듈 그림자 변수 없이 현재 활성 서버를 직접 읽는다. 전환 초기화 구간에서는 `null`. */
  active(): ServerStore | null;
  /** 연결 id로 특정 서버 스토어를 조회한다. */
  get(connectionId: string): ServerStore | null;
  /** 현재 부착된 모든 서버 스토어 목록(`connections.all` 순서). */
  all(): readonly ServerStore[];
  /**
   * 활성 서버 변화 구독.
   * 기본값 `immediate: true`: 등록 직후 `(현재 활성 서버, "initial")`을 1회 동기 호출한다.
   */
  subscribeActive(
    listener: ActiveServerListener,
    options?: SubscribeActiveServerOptions,
  ): () => void;
}

export interface ActiveServerController extends ActiveServerAccess {
  /** 전환 초기화(미분리 스토어 reset) 구간 동안 활성 서버 조회를 임시 `null`로 가린다. `next`는 옮겨 갈 서버다. */
  suspendForSwitch(next?: ServerStore | null): void;
  /** 전환 초기화 구간에 옮겨 갈 서버. 그 밖에는 `null`. */
  switchTarget(): ServerStore | null;
  /** 이 서버를 화면의 서버로 고른다. */
  select(connectionId: string): void;
  /**
   * 초기화 완료 뒤 새 활성 서버를 확정한다.
   * `deferNotify: true`면 코어 버킷 알림을 마친 뒤 `notifySwitch()`로 구독자를 깨운다.
   */
  commitSwitch(next: ServerStore | null, options?: { readonly deferNotify?: boolean }): void;
  /** `commitSwitch(next, { deferNotify: true })` 이후 구독자에게 `"switch"`를 알린다. */
  notifySwitch(): void;
  /** 머신이 늘거나 줄 때 부른다. */
  subscribeAll(listener: () => void): () => void;
  /** 마운트 해제 시 상태 구독과 리스너를 정리한다. */
  dispose(): void;
}

function isServerStreamAuthorized(store: ServerStore): boolean {
  const status = store.connection.status.get();
  return status === "open" || status === "reconnecting";
}

function invokeListenerSafe(
  listener: ActiveServerListener,
  store: ServerStore | null,
  reason: ActiveServerChangeReason,
  previous: ServerStore | null,
): void {
  try {
    listener(store, reason, previous);
  } catch (error) {
    console.error("[fleet-screen] active server listener failed", error);
  }
}

/**
 * 단일 `mountScreen`의 `ServerStoreRegistry`에 묶인 정식 활성 서버 제어기를 만든다.
 */
export function createActiveServerController(registry: ServerStoreRegistry): ActiveServerController {
  let suspendedForSwitch = false;
  let switchTarget: ServerStore | null = null;
  let committedActive: ServerStore | null = registry.getActive();
  let lastNotifiedActive: ServerStore | null = committedActive;
  let statusUnsub: (() => void) | null = null;
  let disposed = false;
  const listeners = new Set<ActiveServerListener>();

  const emit = (
    store: ServerStore | null,
    reason: ActiveServerChangeReason,
    previous: ServerStore | null,
  ): void => {
    lastNotifiedActive = store;
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      invokeListenerSafe(listener, store, reason, previous);
    }
  };

  const watchStatus = (store: ServerStore | null): void => {
    if (statusUnsub !== null) {
      statusUnsub();
      statusUnsub = null;
    }
    if (disposed || store === null) return;
    let wasAuthorized = isServerStreamAuthorized(store);
    statusUnsub = store.connection.status.subscribe(() => {
      if (disposed || suspendedForSwitch || committedActive !== store) return;
      const nowAuthorized = isServerStreamAuthorized(store);
      if (!wasAuthorized && nowAuthorized) {
        wasAuthorized = true;
        emit(store, "reopened", store);
        return;
      }
      wasAuthorized = nowAuthorized;
    });
  };

  watchStatus(committedActive);

  const readActive = (): ServerStore | null => {
    if (disposed || suspendedForSwitch) return null;
    return committedActive;
  };

  return {
    active: readActive,
    get: (connectionId) => (disposed ? null : registry.get(connectionId)),
    all: () => (disposed ? [] : registry.all.get()),
    subscribeAll: (listener) => registry.all.subscribe(listener),
    subscribeActive(listener, options) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      if (options?.immediate !== false) {
        invokeListenerSafe(listener, readActive(), "initial", null);
      }
      return () => {
        listeners.delete(listener);
      };
    },
    suspendForSwitch(next = null) {
      if (disposed) return;
      suspendedForSwitch = true;
      switchTarget = next;
      watchStatus(null);
    },
    commitSwitch(next, options) {
      if (disposed) return;
      suspendedForSwitch = false;
      switchTarget = null;
      committedActive = next;
      watchStatus(next);
      if (options?.deferNotify !== true) {
        emit(next, "switch", lastNotifiedActive);
      }
    },
    switchTarget: () => switchTarget,
    select(connectionId) {
      if (!disposed) registry.select(connectionId);
    },
    notifySwitch() {
      if (disposed || suspendedForSwitch) return;
      emit(committedActive, "switch", lastNotifiedActive);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      suspendedForSwitch = true;
      committedActive = null;
      lastNotifiedActive = null;
      watchStatus(null);
      listeners.clear();
    },
  };
}

let boundController: ActiveServerController | null = null;
let boundControllerForwardUnsub: (() => void) | null = null;
let boundServersUnsub: (() => void) | null = null;
const serversListeners = new Set<() => void>();

function forwardServers(controller: ActiveServerController | null): void {
  boundServersUnsub?.();
  boundServersUnsub = controller?.subscribeAll(() => { for (const listener of [...serversListeners]) listener(); }) ?? null;
}

/** 이 화면에 붙은 머신이 늘거나 줄 때 부른다. */
export function subscribeServers(listener: () => void): () => void {
  serversListeners.add(listener);
  return () => { serversListeners.delete(listener); };
}
let testFallbackServer: ServerStore | null = null;
let testFallbackGeneration = 0;
let testFallbackStatusUnsub: (() => void) | null = null;
let lastModuleNotifiedServer: ServerStore | null = null;
const moduleListeners = new Set<ActiveServerListener>();

function emitModuleListeners(
  store: ServerStore | null,
  reason: ActiveServerChangeReason,
  explicitPrevious?: ServerStore | null,
): void {
  const previous = explicitPrevious !== undefined ? explicitPrevious : lastModuleNotifiedServer;
  lastModuleNotifiedServer = store;
  for (const listener of [...moduleListeners]) {
    if (!moduleListeners.has(listener)) continue;
    invokeListenerSafe(listener, store, reason, previous);
  }
}

function watchTestFallbackStatus(store: ServerStore | null): void {
  if (testFallbackStatusUnsub !== null) {
    testFallbackStatusUnsub();
    testFallbackStatusUnsub = null;
  }
  if (store === null) return;
  let wasAuthorized = isServerStreamAuthorized(store);
  testFallbackStatusUnsub = store.connection.status.subscribe(() => {
    if (boundController !== null || testFallbackServer !== store) return;
    const nowAuthorized = isServerStreamAuthorized(store);
    if (!wasAuthorized && nowAuthorized) {
      wasAuthorized = true;
      emitModuleListeners(store, "reopened", store);
      return;
    }
    wasAuthorized = nowAuthorized;
  });
}

/**
 * `mountScreen`이 자신의 `ActiveServerController`를 연결한다.
 * 연결 즉시 사전 등록된 모듈 구독자에게 현재 활성 서버를 알리고, 이후 전환·재열림을 전달한다.
 */
export function bindActiveServerController(controller: ActiveServerController | null): () => void {
  const previous = boundController;
  if (boundControllerForwardUnsub !== null) {
    boundControllerForwardUnsub();
    boundControllerForwardUnsub = null;
  }
  boundController = controller;
  forwardServers(controller);
  if (controller !== null) {
    // 등록 직후 initial은 중복 발화를 피하고, 연결 직후 현재 활성 서버를 모듈 구독자에게 1회 알린다.
    boundControllerForwardUnsub = controller.subscribeActive(
      (store, reason, prev) => {
        if (boundController !== controller) return;
        emitModuleListeners(store, reason, prev);
      },
      { immediate: false },
    );
    emitModuleListeners(controller.active(), "switch");
  } else {
    emitModuleListeners(testFallbackServer, "switch");
  }
  return () => {
    if (boundController !== controller) return;
    if (boundControllerForwardUnsub !== null) {
      boundControllerForwardUnsub();
      boundControllerForwardUnsub = null;
    }
    boundController = previous;
    forwardServers(previous);
    if (previous !== null) {
      boundControllerForwardUnsub = previous.subscribeActive(
        (store, reason, prev) => {
          if (boundController !== previous) return;
          emitModuleListeners(store, reason, prev);
        },
        { immediate: false },
      );
      emitModuleListeners(previous.active(), "switch");
    } else {
      emitModuleListeners(testFallbackServer, "switch");
    }
  };
}

/**
 * `mountScreen` 밖 단독 단위 시험에서 `ServerStore`를 연결하기 위한 정식 시험 헬퍼.
 * (과도기 `bindTransitionalServer` 없이도 `createServerBucket`과 `getActiveServer`를 시험할 수 있다.)
 * 세대 번호로 정리 호출을 보호해 A→B 연속 전환 후 `unbind()`가 직전 서버 A를 되살리지 않고 `null`로 정리한다.
 */
export function bindActiveServerForTest(
  store: ServerStore | null,
  options?: { readonly deferNotify?: boolean },
): () => void {
  testFallbackGeneration += 1;
  const boundGeneration = testFallbackGeneration;
  testFallbackServer = store;
  watchTestFallbackStatus(store);
  if (boundController === null && !options?.deferNotify) {
    emitModuleListeners(store, "switch");
  }
  return () => {
    if (testFallbackGeneration !== boundGeneration) return;
    testFallbackGeneration += 1;
    testFallbackServer = null;
    watchTestFallbackStatus(null);
    if (boundController === null) {
      emitModuleListeners(null, "switch");
    }
  };
}

/**
 * `bindActiveServerForTest(..., { deferNotify: true })`로 `mountScreen` 전환 순서를 재현하는
 * 단독 시험이 스토어 초기화 뒤에 정식 활성 서버 구독자를 깨울 때 부른다.
 */
export function notifyActiveServerSwitchForTest(
  reason: ActiveServerChangeReason = "switch",
): void {
  if (boundController === null) {
    emitModuleListeners(testFallbackServer, reason);
  }
}

/** 모듈 그림자 변수 없이 현재 활성 서버를 직접 읽는다. */
export function getActiveServer(): ServerStore | null {
  return boundController !== null ? boundController.active() : testFallbackServer;
}

/** 활성 서버를 바꾸느라 스토어를 비우는 동안 옮겨 갈 서버. 그 밖에는 `null`. */
export function getSwitchTargetServer(): ServerStore | null {
  return boundController?.switchTarget() ?? null;
}

/** 화면의 서버를 바꾼다. */
export function selectActiveServer(store: ServerStore): void {
  boundController?.select(store.id);
}

/**
 * 시작 시점의 명시적 서버(`targetStore`) 또는 현재 활성 서버로 계약 경로 HTTP 요청을 보낸다.
 * 전환 초기화 구간(`suspendForSwitch`) 등 활성 서버가 없으면 `NoActiveConnectionError`로 즉시 차단한다.
 * 요청 시작 시 대상 서버를 고정하므로 전환 시 세대 중단 없이 시작 서버로 완료된다.
 */
export function requestServer(
  path: string,
  init?: RequestInit,
  targetStore?: ServerStore | null,
): Promise<Response> {
  const store = targetStore ?? getActiveServer();
  if (!store) return Promise.reject(new NoActiveConnectionError());
  return store.request(path, init);
}

/**
 * 정식 활성 서버 변화 구독.
 * 기본값 `{ immediate: true }`: 등록 즉시 현재 활성 서버를 `(store, "initial")`로 1회 동기 통지한다.
 */
export function subscribeActiveServer(
  listener: ActiveServerListener,
  options?: SubscribeActiveServerOptions,
): () => void {
  moduleListeners.add(listener);
  if (options?.immediate !== false) {
    invokeListenerSafe(listener, getActiveServer(), "initial", null);
  }
  return () => {
    moduleListeners.delete(listener);
  };
}

const DEFAULT_ACTIVE_SERVER_ACCESS: ActiveServerAccess = {
  active: getActiveServer,
  get: (connectionId) => {
    if (boundController !== null) return boundController.get(connectionId);
    return testFallbackServer !== null && testFallbackServer.id === connectionId ? testFallbackServer : null;
  },
  all: () => {
    if (boundController !== null) return boundController.all();
    return testFallbackServer !== null ? [testFallbackServer] : [];
  },
  subscribeActive: subscribeActiveServer,
};

/** `ConsoleClientCapabilities.servers` 기본값(현재 `mountScreen` 제어기 또는 테스트 폴백에 위임). */
export function getBoundActiveServerAccess(): ActiveServerAccess {
  return DEFAULT_ACTIVE_SERVER_ACCESS;
}

export interface CreateServerBucketOptions<T> {
  /** `ServerStore.retain` 키(예: `"workbench:commander-expansion"`). */
  readonly key: string;
  /** 서버별 버킷 생성 함수. `server === null`이면 단독 시험용 `unbound` 버킷 생성. */
  readonly create: (server: ServerStore | null) => T;
  /** 서버 이탈·정리 시 호출될 선택적 정리 훅. */
  readonly dispose?: (bucket: T) => void;
}

export interface ServerBucketHandle<T> {
  readonly key: string;
  /** 쓰기·비동기 응답·SSE·소켓 전용: 반드시 시작 시점의 명시적 `ServerStore` 버킷을 반환한다. */
  forServer(server: ServerStore): T;
  /** 새로 만들지 않고 이미 보존된 버킷만 조회한다(`server === null`이면 `unbound`). */
  peek(server: ServerStore | null): T | undefined;
  /** 비-React 읽기·명령 핸들러 전용: `server` 생략 시 현재 활성 서버 버킷(없으면 `unbound`)을 직접 읽는다. */
  current(server?: ServerStore | null): T;
  /** 현재 대상 서버와 그 버킷을 한 번에 돌려준다(모듈 그림자 변수 없이 `server.storage` 기록 등에 사용). */
  resolve(server?: ServerStore | null): { readonly server: ServerStore | null; readonly bucket: T };
  /** React 컴포넌트·훅 전용: `ScreenRuntimeContext`의 `useOptionalActiveServerStore()`로 버킷을 반환한다. */
  useActive(): T;
  /** `ScreenRuntimeProvider`·`mountScreen` 밖 단독 시험용 폴백 버킷. */
  readonly unbound: T;
  /** 현재 활성 서버 직접 조회(모듈 그림자 변수 불필요). */
  activeServer(): ServerStore | null;
  /** 활성 서버 변화 구독(기본값 `immediate: true`). */
  subscribeActive(
    listener: ActiveServerListener,
    options?: SubscribeActiveServerOptions,
  ): () => void;
}

const NOOP_SUBSCRIBE = () => () => undefined;

function subscribeActiveServerChanges(onStoreChange: () => void): () => void {
  return subscribeActiveServer(() => {
    onStoreChange();
  }, { immediate: false });
}

/**
 * 기능 A·B·코어 스토어가 모듈 전역 그림자 변수나 `getTransitionalServer()` 없이
 * `ServerStore.retain` 버킷을 다루는 정식 팩토리.
 */
export function createServerBucket<T>(options: CreateServerBucketOptions<T>): ServerBucketHandle<T> {
  const { key, create, dispose } = options;
  const unbound = create(null);

  const forServer = (server: ServerStore): T => server.retain(key, () => create(server), dispose);

  const peek = (server: ServerStore | null): T | undefined => (
    server === null ? unbound : server.getRetained<T>(key)
  );

  const resolve = (server?: ServerStore | null): { readonly server: ServerStore | null; readonly bucket: T } => {
    const resolved = server !== undefined ? server : getActiveServer();
    return {
      server: resolved,
      bucket: resolved !== null ? forServer(resolved) : unbound,
    };
  };

  const current = (server?: ServerStore | null): T => resolve(server).bucket;

  const useActive = (): T => {
    const runtime = useOptionalScreenRuntime();
    const contextServer = useOptionalActiveServerStore();
    const fallbackServer = useSyncExternalStore(
      runtime !== null ? NOOP_SUBSCRIBE : subscribeActiveServerChanges,
      getActiveServer,
      getActiveServer,
    );
    const resolved = runtime !== null ? contextServer : fallbackServer;
    return resolved !== null ? forServer(resolved) : unbound;
  };

  return {
    key,
    forServer,
    peek,
    current,
    resolve,
    useActive,
    unbound,
    activeServer: getActiveServer,
    subscribeActive: subscribeActiveServer,
  };
}
