import type { OpenedSocket, ScreenSlots, ServerEventStream, SocketLike } from "../../../../../slots/index.js";
import type { ScreenStorage } from "../screen-storage.js";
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

let activeStore: ServerStore | null = null;
let activeSlots: ScreenSlots | null = null;
let activeStorage: ScreenStorage | null = null;
let currentGeneration = 0;
let generationAbort = new AbortController();
const generationStreams = new Set<ServerEventStream>();
const generationSockets = new Set<SocketLike>();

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
    abortFrom(generationSignal);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  if (callerSignal.aborted) {
    abortFrom(callerSignal);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  const onGen = () => abortFrom(generationSignal);
  const onCaller = () => abortFrom(callerSignal);
  generationSignal.addEventListener("abort", onGen, { once: true });
  callerSignal.addEventListener("abort", onCaller, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      generationSignal.removeEventListener("abort", onGen);
      callerSignal.removeEventListener("abort", onCaller);
    },
  };
}

/**
 * `mountScreen`이 현재 보이는 서버 연결을 바꿀 때마다 부른다.
 * 세대 번호를 올려 직전 연결의 미완료 요청·스트림·소켓을 끊어 옛 응답이 새 서버 상태에 섞이지 않게 한다.
 */
export function bindTransitionalServer(store: ServerStore | null): () => void {
  const prevId = activeStore?.id ?? null;
  currentGeneration += 1;
  const boundGeneration = currentGeneration;
  closeGenerationTransports(prevId);
  activeStore = store;
  return () => {
    if (currentGeneration !== boundGeneration) return;
    currentGeneration += 1;
    closeGenerationTransports(activeStore?.id ?? null);
    activeStore = null;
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
    return response;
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
    on: (event, listener) => stream.on(event, listener),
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
