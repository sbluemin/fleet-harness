import type { OpenedSocket, ScreenSlots, ServerEventStream, SocketLike } from "../../../../../slots/index.js";
import type { ScreenStorage } from "../screen-storage.js";
import {
  notifyTransitionalTestFallbackServer,
  syncTransitionalTestFallbackServer,
} from "../server-bucket.js";
import { ConnectionSwitchedError, type ServerStore } from "../server-store.js";

/**
 * 과도기 연결 창구 (임시 — 임무 "표식·옛 경로 삭제"에서 임포트 0건 확인 후 폴더 삭제).
 *
 * 아직 명시적 Context(`useServerStore`)·스토어 인스턴스로 전환하지 않은 기능 코드가
 * 전역 `fetch`·`EventSource`·`WebSocket` 대신 "지금 보이는 연결"을 타게 하는 얇은 창구다.
 * 새 코드와 전환 완료 코드는 이 모듈을 임포트하지 않는다.
 */

export class NoActiveConnectionError extends Error {
  constructor() {
    super("No active server connection is bound");
    this.name = "NoActiveConnectionError";
  }
}

export function isNoActiveConnectionError(error: unknown): error is NoActiveConnectionError {
  return error instanceof NoActiveConnectionError;
}

export class TransitionalStorageNotBoundError extends Error {
  constructor() {
    super("ScreenStorage accessed before mountScreen bound shell.storage");
    this.name = "TransitionalStorageNotBoundError";
  }
}

export function isTransitionalStorageNotBoundError(error: unknown): error is TransitionalStorageNotBoundError {
  return error instanceof TransitionalStorageNotBoundError;
}

export type TransitionalServerChangeReason = "switch" | "reopened";
export type TransitionalServerListener = (store: ServerStore | null, reason: TransitionalServerChangeReason) => void;

let activeStore: ServerStore | null = null;
let activeSlots: ScreenSlots | null = null;
let activeStorage: ScreenStorage | null = null;
let currentGeneration = 0;
let generationAbort = new AbortController();
let activeStatusUnsub: (() => void) | null = null;
const generationStreams = new Set<ServerEventStream>();
const generationSockets = new Set<SocketLike>();
const activeServerListeners = new Set<TransitionalServerListener>();

/**
 * 과도기 창구에 묶인 활성 서버가 바뀌거나(`"switch"`), 멈춰 있던 활성 서버가 다시 열릴 때(`"reopened"`) 알린다.
 * 기능 설치(`install`)에서 한 번만 시작되는 길게 사는 SSE·소켓(`agent/events`, `api.subscribe` 등)이
 * 서버 전환(A→B→A) 뒤 새 활성 서버로 스트림을 다시 열기 위한 과도기 구독 창구다.
 */
export function subscribeTransitionalServer(listener: TransitionalServerListener): () => void {
  activeServerListeners.add(listener);
  return () => {
    activeServerListeners.delete(listener);
  };
}

export function notifyTransitionalServerListeners(reason: TransitionalServerChangeReason = "switch"): void {
  const current = activeStore;
  for (const listener of [...activeServerListeners]) {
    try {
      listener(current, reason);
    } catch (error) {
      console.error("[fleet-screen] transitional server listener failed", error);
    }
  }
  notifyTransitionalTestFallbackServer(reason);
}

function isStreamAuthorized(store: ServerStore): boolean {
  const status = store.connection.status.get();
  return status === "open" || status === "reconnecting";
}

function attachActiveStatusWatcher(store: ServerStore | null): void {
  if (activeStatusUnsub) {
    activeStatusUnsub();
    activeStatusUnsub = null;
  }
  if (!store) return;
  let wasAuthorized = isStreamAuthorized(store);
  activeStatusUnsub = store.connection.status.subscribe(() => {
    if (activeStore !== store) return;
    const nowAuthorized = isStreamAuthorized(store);
    if (!wasAuthorized && nowAuthorized) {
      wasAuthorized = true;
      notifyTransitionalServerListeners("reopened");
      return;
    }
    wasAuthorized = nowAuthorized;
  });
}

function closeGenerationTransports(previousId: string | null): void {
  if (!generationAbort.signal.aborted) {
    generationAbort.abort(previousId !== null ? new ConnectionSwitchedError(previousId) : new NoActiveConnectionError());
  }
  generationAbort = new AbortController();
  for (const stream of [...generationStreams]) {
    generationStreams.delete(stream);
    try { stream.close(); } catch { /* ignore */ }
  }
  for (const sock of [...generationSockets]) {
    generationSockets.delete(sock);
    try { sock.close(); } catch { /* ignore */ }
  }
}

function mergeSignal(generationSignal: AbortSignal, callerSignal?: AbortSignal | null): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  if (!callerSignal) return { signal: generationSignal, cleanup: () => undefined };
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([generationSignal, callerSignal]), cleanup: () => undefined };
  }
  const controller = new AbortController();
  const abortFrom = (src: AbortSignal) => {
    if (!controller.signal.aborted) controller.abort(src.reason);
  };
  if (generationSignal.aborted) {
    forwardSignal(generationSignal, controller);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  if (callerSignal.aborted) {
    forwardSignal(callerSignal, controller);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  const detach = () => {
    generationSignal.removeEventListener("abort", onGen);
    callerSignal.removeEventListener("abort", onCaller);
  };
  const onGen = () => {
    detach();
    abortFrom(generationSignal);
  };
  const onCaller = () => {
    detach();
    abortFrom(callerSignal);
  };
  generationSignal.addEventListener("abort", onGen, { once: true });
  callerSignal.addEventListener("abort", onCaller, { once: true });
  return {
    signal: controller.signal,
    // 응답 헤더가 돌아오면 세대·호출자 신호의 리스너를 즉시 해제해 긴 세션 누수를 막는다.
    // 헤더 뒤 늦은 본문 읽기의 세대 격리는 `guardResponseGeneration`이 전담한다.
    cleanup: detach,
  };
}

function forwardSignal(source: AbortSignal, controller: AbortController): void {
  if (!controller.signal.aborted) controller.abort(source.reason);
}

/**
 * `serverRequest`가 돌려준 `Response`의 본문 읽기(`json`/`text`/`arrayBuffer`/`blob`/`bytes`/`formData`/`clone`/`body`)를
 * 현재 세대에 묶는다. `AbortSignal.any`가 없는 WebView(iOS 17.4 미만)나 이미 버퍼된 IPC `Response`에서도
 * 서버 전환 뒤에 늦게 끝난 본문 읽기가 `(다)` 기능 스토어를 다시 채우지 못하게 `ConnectionSwitchedError`로 막는다.
 */
function guardResponseGeneration(
  response: Response,
  generation: number,
  connectionId: string,
): Response {
  const assertCurrent = (): void => {
    if (generation !== currentGeneration) throw new ConnectionSwitchedError(connectionId);
  };
  return new Proxy(response, {
    get(target, prop) {
      if (
        prop === "json"
        || prop === "text"
        || prop === "arrayBuffer"
        || prop === "blob"
        || prop === "bytes"
        || prop === "formData"
      ) {
        return async (...args: unknown[]) => {
          assertCurrent();
          const fn = Reflect.get(target, prop, target) as (...a: unknown[]) => Promise<unknown>;
          try {
            const value = await fn.apply(target, args);
            assertCurrent();
            return value;
          } catch (error) {
            assertCurrent();
            throw error;
          }
        };
      }
      if (prop === "clone") {
        return () => {
          assertCurrent();
          return guardResponseGeneration(target.clone(), generation, connectionId);
        };
      }
      if (prop === "body") {
        assertCurrent();
        return Reflect.get(target, prop, target);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * `mountScreen`이 현재 보이는 서버 연결을 바꿀 때마다 부른다.
 * 세대 번호를 올려 직전 연결의 미완료 요청·스트림·소켓을 끊어 옛 응답이 새 서버 상태에 섞이지 않게 한다.
 * `deferNotify: true`면 호출자(`mountScreen`)가 스토어 초기화·라우터 전환을 마친 뒤
 * `notifyTransitionalServerListeners("switch")`를 직접 부른다.
 */
export function bindTransitionalServer(
  store: ServerStore | null,
  options?: { readonly deferNotify?: boolean },
): () => void {
  const prevId = activeStore?.id ?? null;
  currentGeneration += 1;
  const boundGeneration = currentGeneration;
  closeGenerationTransports(prevId);
  activeStore = store;
  attachActiveStatusWatcher(store);
  syncTransitionalTestFallbackServer(store);
  if (options?.deferNotify !== true) {
    notifyTransitionalServerListeners("switch");
  }
  return () => {
    if (currentGeneration !== boundGeneration) return;
    currentGeneration += 1;
    closeGenerationTransports(activeStore?.id ?? null);
    activeStore = null;
    attachActiveStatusWatcher(null);
    syncTransitionalTestFallbackServer(null);
    notifyTransitionalServerListeners("switch");
  };
}

export function getTransitionalServer(): ServerStore | null {
  return activeStore;
}

export function getTransitionalGeneration(): number {
  return currentGeneration;
}

/**
 * 계약 경로(`"/api/v1/..."`)로 HTTP 요청을 보낸다.
 * - 연결이 `closed`면 서버에 닿지 않고 `ConnectionClosedError`로 거부한다.
 * - 응답 전에 서버가 바뀌면 이전 세대 요청을 취소하고 `ConnectionSwitchedError`로 거부한다.
 * - `403 monitoring_read_only`는 `ServerStore.request`가 중앙 처리한다.
 */
export async function serverRequest(path: string, init?: RequestInit): Promise<Response> {
  const store = activeStore;
  if (!store) throw new NoActiveConnectionError();
  const generation = currentGeneration;
  const { signal, cleanup } = mergeSignal(generationAbort.signal, init?.signal);
  try {
    const response = await store.request(path, init ? { ...init, signal } : { signal });
    if (generation !== currentGeneration) {
      throw new ConnectionSwitchedError(store.id);
    }
    return guardResponseGeneration(response, generation, store.id);
  } catch (error) {
    if (generation !== currentGeneration) {
      throw new ConnectionSwitchedError(store.id);
    }
    throw error;
  } finally {
    cleanup();
  }
}

/**
 * 계약 경로(`"/api/v1/..."`)로 SSE 스트림을 연다.
 * 서버가 바뀌거나 연결이 정지하면 자동으로 닫힌다.
 */
export function serverEvents(path: string): ServerEventStream {
  const store = activeStore;
  if (!store) throw new NoActiveConnectionError();
  const generation = currentGeneration;
  const stream = store.events(path);
  let unsubscribeState: (() => void) | null = null;
  const release = (): void => {
    generationStreams.delete(tracked);
    if (unsubscribeState) {
      const unsub = unsubscribeState;
      unsubscribeState = null;
      unsub();
    }
  };
  const tracked: ServerEventStream = {
    on: (event, listener) => stream.on(event, (data) => {
      if (generation !== currentGeneration) return;
      listener(data);
    }),
    state: stream.state,
    close() {
      release();
      stream.close();
    },
  };
  if (stream.state.get() !== "closed") {
    generationStreams.add(tracked);
    unsubscribeState = stream.state.subscribe(() => {
      if (stream.state.get() === "closed") release();
    });
  }
  return tracked;
}

/**
 * 터미널·채팅 소켓을 연다(`ServerConnection.socket`과 동일한 `Promise<OpenedSocket>` 반환).
 * - 연결이 `closed`/`unauthorized`/`incompatible`이면 `SocketOpenError(kind: "unavailable")`로 거부한다.
 * - 서버가 바뀌면 이전 세대 소켓을 닫고 미완료 열기는 `ConnectionSwitchedError`로 거부한다.
 * - `opened.socket`을 감싸지 않고 그대로 돌려주어 `onmessage`·`onclose` 꽂기 전 프레임 적재(계약 v0.24)를 보존한다.
 */
export async function serverSocket(
  kind: "terminal" | "chat",
  fields: Readonly<Record<string, string>>,
): Promise<OpenedSocket> {
  const store = activeStore;
  if (!store) throw new NoActiveConnectionError();
  const generation = currentGeneration;
  const opened = await store.socket(kind, fields);
  if (generation !== currentGeneration) {
    try { opened.socket.close(); } catch { /* ignore */ }
    throw new ConnectionSwitchedError(store.id);
  }
  for (const existing of generationSockets) {
    if (existing.readyState === 3) generationSockets.delete(existing);
  }
  generationSockets.add(opened.socket);
  return opened;
}

/** `<img>`·다운로드용 직접 열기 주소를 만든다. */
export function serverMediaUrl(path: string): string {
  const store = activeStore;
  if (!store) throw new NoActiveConnectionError();
  return store.mediaUrl(path);
}

/** `mountScreen`이 현재 화면의 자리 묶음을 과도기 어댑터에 연결한다(임무 #22에서 삭제). */
export function bindTransitionalSlots(slots: ScreenSlots | null): () => void {
  activeSlots = slots;
  return () => {
    if (activeSlots === slots) activeSlots = null;
  };
}

export function getTransitionalSlots(): ScreenSlots | null {
  return activeSlots;
}

/** `mountScreen`이 단일 `ScreenStorage`를 과도기 모듈 스토어에 연결한다(임무 #22에서 삭제). */
export function bindTransitionalStorage(storage: ScreenStorage | null): () => void {
  activeStorage = storage;
  return () => {
    if (activeStorage === storage) activeStorage = null;
  };
}

export function hasTransitionalStorage(): boolean {
  return activeStorage !== null;
}

/**
 * `mountScreen`이 묶은 `ScreenStorage`를 돌려준다.
 * 묶이기 전에 호출되면 조용히 `localStorage`로 떨어지지 않고 `TransitionalStorageNotBoundError`를 던진다.
 * `mountScreen` 없이 화면 모듈을 부르는 단위 시험은 `@fleet-console/screen/testing`의 `bindTestStorage()`로 명시적으로 묶는다.
 */
export function getTransitionalStorage(): ScreenStorage {
  if (!activeStorage) throw new TransitionalStorageNotBoundError();
  return activeStorage;
}
