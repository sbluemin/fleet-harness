import type {
  ConnectionStatus,
  OpenedSocket,
  ServerConnection,
  ServerEventStream,
  SlotValue,
  SocketLike,
  SocketOpenError,
} from "@fleet-console/screen/slots";

type ApiContractInfo = NonNullable<ReturnType<ServerConnection["contract"]["get"]>>;

/** 계약 5절 API 계약 버전 상수(`runtime/fleet-protocol/api/contract.ts`와 동일). */
export const WEB_API_CONTRACT_MAJOR = 1;
export const WEB_API_CONTRACT_PATH = "/api/v1/contract";
const JOIN_PATH = "/api/v1/join";
const STATUS_PATH = "/api/v1/status";
const TERMINAL_TICKET_PATH = "/api/v1/standalone-cli/ticket";
const CHAT_TICKET_PATH = "/api/v1/agent/ticket";
const TERMINAL_WS_PATH = "/api/v1/terminal/ws";
const CLOSED_STORAGE_KEY = "fleet-web.connection.closed";

const DEFAULT_RECONNECT_BASE_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 15_000;

export interface MutableSlotValue<T> extends SlotValue<T> {
  set(next: T): void;
}

export function createSlotValue<T>(initial: T): MutableSlotValue<T> {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: T): void {
      if (Object.is(current, next)) return;
      current = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export class WebConnectionClosedError extends Error {
  readonly connectionId: string;

  constructor(connectionId: string) {
    super(`Connection "${connectionId}" is closed`);
    this.name = "WebConnectionClosedError";
    this.connectionId = connectionId;
  }
}

export function createSocketOpenError(
  kind: SocketOpenError["kind"],
  code: string | null,
  message?: string,
): SocketOpenError {
  const err = new Error(message ?? `Socket open failed (${kind}${code ? `: ${code}` : ""})`) as Error & {
    kind: SocketOpenError["kind"];
    code: string | null;
  };
  err.name = "SocketOpenError";
  err.kind = kind;
  err.code = code;
  return err;
}

/** 브라우저 `EventSource`의 최소 표면(단위 시험 주입용). */
export interface EventSourceLike {
  onopen: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  addEventListener(type: string, listener: (event: { readonly data?: unknown }) => void): void;
  removeEventListener?(type: string, listener: (event: { readonly data?: unknown }) => void): void;
  close(): void;
  readonly readyState: number;
}

/** 브라우저 `WebSocket`의 최소 표면(단위 시험 주입용). */
export interface BrowserWebSocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export interface ClosedFlagStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface WebConnectionLocation {
  readonly protocol: string;
  readonly host: string;
  readonly hostname: string;
}

export interface CreateWebConnectionOptions {
  readonly id?: string;
  readonly kind?: "home" | "remote";
  readonly initialLabel?: string;
  readonly mark?: { readonly letters: string; readonly tone: "crimson" | "amber" | "moss" | "teal" | "cerulean" | "indigo" | "plum" | "rose" } | null;
  readonly requiredMinor?: number;
  readonly isLoopback?: boolean;
  readonly location?: WebConnectionLocation;
  readonly fetch?: typeof globalThis.fetch;
  readonly createEventSource?: (url: string) => EventSourceLike;
  readonly createWebSocket?: (url: string) => BrowserWebSocketLike;
  readonly closedStorage?: ClosedFlagStore | null;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly autoStart?: boolean;
}

export interface WebServerConnection extends ServerConnection {
  /** 초기 계약 조회를 시작한다(`autoStart: false`로 만든 시험에서 명시 호출). */
  start(): Promise<void>;
  /** 열린 스트림·소켓·재연결 타이머를 모두 정리한다. */
  dispose(): void;
}

type ContractProbeOutcome = "reopen-transport" | "wait-reconnect" | "stop";
type JoinOutcome = "ok" | "unauthorized" | "reconnecting";

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1"
    || lower === "localhost"
    || lower === "::1"
    || lower === "[::1]"
    || lower.startsWith("127.");
}

function defaultLocation(): WebConnectionLocation {
  if (typeof window !== "undefined" && window.location) {
    return {
      protocol: window.location.protocol,
      host: window.location.host,
      hostname: window.location.hostname,
    };
  }
  return { protocol: "http:", host: "127.0.0.1", hostname: "127.0.0.1" };
}

function defaultClosedStorage(loopback: boolean): ClosedFlagStore | null {
  if (loopback || typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function normalizeContractPath(path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error(`Invalid contract path: ${path}`);
  }
  return path;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseApiContractInfo(value: unknown): ApiContractInfo | null {
  if (!isRecord(value)) return null;
  if (!isRecord(value.contract) || !isRecord(value.server) || !Array.isArray(value.capabilities)) return null;
  const { major, minor } = value.contract;
  const { id, version } = value.server;
  if (typeof major !== "number" || !Number.isInteger(major) || typeof minor !== "number" || !Number.isInteger(minor)) {
    return null;
  }
  if (typeof id !== "string" || typeof version !== "string") return null;
  if (!value.capabilities.every((item) => typeof item === "string")) return null;
  return {
    contract: { major, minor },
    server: { id, version },
    capabilities: [...value.capabilities],
  };
}

function isContractCompatible(info: ApiContractInfo, requiredMinor: number): boolean {
  return info.contract.major === WEB_API_CONTRACT_MAJOR && info.contract.minor >= requiredMinor;
}

function parseRetryAfterMs(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/u.test(trimmed)) {
    return Math.max(0, Number.parseInt(trimmed, 10) * 1_000);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - Date.now());
  }
  return null;
}

async function readClonedJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.clone().json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readAccessLevel(body: Record<string, unknown> | null): "full" | "monitoring" | null {
  if (!body) return null;
  if (body.access === "full" || body.access === "monitoring") return body.access;
  return null;
}

/**
 * 401 응답에 `reason`이 실렸는지 판별한다(`reclaimed`, 1.0 이전 서버의 `superseded` 등).
 * 계약 7.1절상 자동 재합류 대상은 사유가 없는 401뿐이며, 사유가 붙은 401은 `closed`로 멈춘다.
 */
function hasSessionEndReason(body: Record<string, unknown> | null): boolean {
  return typeof body?.reason === "string" && body.reason.trim().length > 0;
}

function normalizeSocketData(data: unknown): string | ArrayBuffer | null {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return copy.buffer;
  }
  return null;
}

/**
 * `socket()`이 풀린 뒤 화면이 `onmessage`·`onclose`를 꽂기 전에 도착한 프레임과 닫힘을
 * 순서대로 쌓았다가 핸들러가 꽂힐 때 전달하는 `SocketLike` 래퍼(계약 6.1·7.2, v0.24).
 */
function createBufferedSocketWrapper(
  ws: BrowserWebSocketLike,
  onAbnormalClose: () => void,
  onDispose: () => void,
): {
  readonly socket: SocketLike;
  readonly forceClose: () => void;
} {
  let onmessageHandler: SocketLike["onmessage"] = null;
  let oncloseHandler: SocketLike["onclose"] = null;
  let onerrorHandler: SocketLike["onerror"] = null;

  const pendingMessages: Array<{ readonly data: string | ArrayBuffer }> = [];
  let pendingClose: { readonly code: number; readonly reason: string } | null = null;
  let pendingError = false;
  let closeDelivered = false;
  let closeFallbackScheduled = false;

  const deliverPendingCloseIfReady = (): void => {
    if (closeDelivered || pendingClose === null || oncloseHandler === null) return;
    if (pendingMessages.length > 0) {
      // `onclose`를 `onmessage`보다 먼저 꽂는 호출자에서도 쌓인 프레임이 먼저 나가도록 마이크로태스크로 한 틱 양보한다.
      if (!closeFallbackScheduled) {
        closeFallbackScheduled = true;
        queueMicrotask(() => {
          closeFallbackScheduled = false;
          if (!closeDelivered && pendingClose !== null && oncloseHandler !== null && onmessageHandler === null) {
            const event = pendingClose;
            pendingClose = null;
            closeDelivered = true;
            oncloseHandler(event);
          }
        });
      }
      return;
    }
    const event = pendingClose;
    pendingClose = null;
    closeDelivered = true;
    oncloseHandler(event);
  };

  const drainPendingMessages = (): void => {
    while (pendingMessages.length > 0 && onmessageHandler !== null) {
      const next = pendingMessages.shift();
      if (next) onmessageHandler(next);
    }
    deliverPendingCloseIfReady();
  };

  ws.onmessage = (event) => {
    const data = normalizeSocketData(event.data);
    if (data === null) return;
    if (onmessageHandler !== null) {
      onmessageHandler({ data });
    } else {
      pendingMessages.push({ data });
    }
  };

  ws.onerror = () => {
    if (onerrorHandler !== null) {
      onerrorHandler();
    } else {
      pendingError = true;
    }
  };

  ws.onclose = (event) => {
    onDispose();
    const code = typeof event.code === "number" ? event.code : 1006;
    const reason = typeof event.reason === "string" ? event.reason : "";
    if (code === 1006) {
      onAbnormalClose();
    }
    if (closeDelivered) return;
    if (oncloseHandler !== null && pendingMessages.length === 0) {
      closeDelivered = true;
      oncloseHandler({ code, reason });
    } else {
      pendingClose = { code, reason };
      deliverPendingCloseIfReady();
    }
  };

  const socket: SocketLike = {
    send(data) {
      ws.send(data);
    },
    close(code?: number, reason?: string) {
      ws.close(code, reason);
    },
    get onmessage() {
      return onmessageHandler;
    },
    set onmessage(handler) {
      onmessageHandler = handler;
      if (handler !== null) {
        drainPendingMessages();
      }
    },
    get onclose() {
      return oncloseHandler;
    },
    set onclose(handler) {
      oncloseHandler = handler;
      if (handler !== null) {
        deliverPendingCloseIfReady();
      }
    },
    get onerror() {
      return onerrorHandler;
    },
    set onerror(handler) {
      onerrorHandler = handler;
      if (handler !== null && pendingError) {
        pendingError = false;
        handler();
      }
    },
    get readyState() {
      return ws.readyState as 0 | 1 | 2 | 3;
    },
  };

  return {
    socket,
    forceClose() {
      if (ws.readyState === 0 || ws.readyState === 1) {
        try {
          ws.close(1000, "connection_closed");
        } catch {
          // ignore close errors during teardown
        }
      }
    },
  };
}

/**
 * 같은 출처 하나에 붙는 웹 `ServerConnection` 구현(계약 6.1·7·7.1·7.2, v0.24).
 */
export function createWebConnection(options: CreateWebConnectionOptions = {}): WebServerConnection {
  const id = options.id ?? "home";
  const kind = options.kind ?? "home";
  const requiredMinor = options.requiredMinor ?? 0;
  const loc = options.location ?? defaultLocation();
  const isLoopback = options.isLoopback ?? isLoopbackHostname(loc.hostname);
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const createEventSourceImpl = options.createEventSource
    ?? ((url: string) => new globalThis.EventSource(url) as unknown as EventSourceLike);
  const createWebSocketImpl = options.createWebSocket
    ?? ((url: string) => new globalThis.WebSocket(url) as unknown as BrowserWebSocketLike);
  const closedStorage = options.closedStorage !== undefined ? options.closedStorage : defaultClosedStorage(isLoopback);
  const reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;

  const initiallyClosed = !isLoopback && readClosedFlag(closedStorage);

  const label = createSlotValue<string>(options.initialLabel ?? "Fleet Console");
  const detail = createSlotValue<string | null>(null);
  const mark = createSlotValue<NonNullable<CreateWebConnectionOptions["mark"]> | null>(options.mark ?? null);
  const status = createSlotValue<ConnectionStatus>(initiallyClosed ? "closed" : "connecting");
  const contract = createSlotValue<ApiContractInfo | null>(null);
  const access = createSlotValue<"full" | "monitoring" | null>(isLoopback ? "full" : null);

  let disposed = false;
  let inFlightJoin: Promise<JoinOutcome> | null = null;
  let inFlightProbe: Promise<ContractProbeOutcome> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelayMs = reconnectBaseMs;
  let needsJoinOnReconnect = false;

  const activeStreams = new Set<{ readonly close: () => void }>();
  const activeSockets = new Set<{ readonly forceClose: () => void }>();

  function readClosedFlag(store: ClosedFlagStore | null): boolean {
    if (!store) return false;
    try {
      return store.getItem(CLOSED_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function writeClosedFlag(flag: boolean): void {
    if (!closedStorage) return;
    try {
      if (flag) closedStorage.setItem(CLOSED_STORAGE_KEY, "1");
      else closedStorage.removeItem(CLOSED_STORAGE_KEY);
    } catch {
      // ignore storage quota/privacy failures
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function haltAllTransports(): void {
    clearReconnectTimer();
    for (const stream of [...activeStreams]) {
      stream.close();
    }
    activeStreams.clear();
    for (const sock of [...activeSockets]) {
      sock.forceClose();
    }
    activeSockets.clear();
  }

  function transitionToClosed(): void {
    writeClosedFlag(true);
    status.set("closed");
    haltAllTransports();
  }

  function transitionToUnauthorized(): void {
    writeClosedFlag(false);
    status.set("unauthorized");
    haltAllTransports();
  }

  function transitionToIncompatible(): void {
    writeClosedFlag(false);
    status.set("incompatible");
    haltAllTransports();
  }

  function scheduleReconnect(delayOverrideMs: number | null, requireJoin: boolean): void {
    if (disposed) return;
    const current = status.get();
    if (current === "closed" || current === "unauthorized" || current === "incompatible") return;
    if (requireJoin) needsJoinOnReconnect = true;
    status.set("reconnecting");
    if (reconnectTimer !== null) return;
    const delay = delayOverrideMs !== null ? delayOverrideMs : reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectMaxMs, reconnectDelayMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (disposed || status.get() !== "reconnecting") return;
      void runRecoveryAttempt();
    }, delay);
  }

  async function runRecoveryAttempt(): Promise<void> {
    if (disposed || status.get() !== "reconnecting") return;
    if (needsJoinOnReconnect) {
      const joined = await performJoin();
      if (joined !== "ok") return;
      needsJoinOnReconnect = false;
    }
    await probeContract(false);
  }

  /**
   * 토큰 없는 `POST /api/v1/join` 단일 실행(동시 401은 하나의 요청으로 합친다 — 실패 예산 보호).
   */
  function performJoin(): Promise<JoinOutcome> {
    if (inFlightJoin !== null) return inFlightJoin;
    inFlightJoin = (async (): Promise<JoinOutcome> => {
      try {
        const response = await fetchImpl(JOIN_PATH, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (disposed) return "reconnecting";
        if (response.ok) {
          const body = await readClonedJson(response);
          const nextAccess = readAccessLevel(body);
          if (nextAccess !== null) access.set(nextAccess);
          writeClosedFlag(false);
          reconnectDelayMs = reconnectBaseMs;
          return "ok";
        }
        if (response.status === 401 || response.status === 403) {
          transitionToUnauthorized();
          return "unauthorized";
        }
        if (response.status === 429 || response.status === 503) {
          scheduleReconnect(parseRetryAfterMs(response), true);
          return "reconnecting";
        }
        scheduleReconnect(null, true);
        return "reconnecting";
      } catch {
        if (!disposed) scheduleReconnect(null, true);
        return "reconnecting";
      } finally {
        inFlightJoin = null;
      }
    })();
    return inFlightJoin;
  }

  /**
   * `GET /api/v1/contract` 1회 조회(초기 부팅, `reopen()` 직후, 전송 끊김 사유 확인).
   * 주기 폴링에는 쓰지 않는다(계약 7.1절).
   */
  async function probeContract(allowSilentJoin: boolean): Promise<ContractProbeOutcome> {
    if (disposed) return "stop";
    const current = status.get();
    if (current === "closed" || current === "unauthorized" || current === "incompatible") return "stop";
    try {
      const response = await fetchImpl(WEB_API_CONTRACT_PATH, { method: "GET" });
      if (disposed) return "stop";
      if (response.status === 200) {
        const info = parseApiContractInfo(await readClonedJson(response));
        if (info === null || !isContractCompatible(info, requiredMinor)) {
          contract.set(info);
          transitionToIncompatible();
          return "stop";
        }
        contract.set(info);
        writeClosedFlag(false);
        clearReconnectTimer();
        reconnectDelayMs = reconnectBaseMs;
        needsJoinOnReconnect = false;
        status.set("open");
        return "reopen-transport";
      }
      if (response.status === 404) {
        contract.set(null);
        transitionToIncompatible();
        return "stop";
      }
      if (response.status === 401) {
        const body = await readClonedJson(response);
        if (hasSessionEndReason(body)) {
          transitionToClosed();
          return "stop";
        }
        if (!allowSilentJoin) {
          scheduleReconnect(null, true);
          return "wait-reconnect";
        }
        const joined = await performJoin();
        if (joined === "ok") {
          return await probeContract(false);
        }
        return joined === "unauthorized" ? "stop" : "wait-reconnect";
      }
      if (response.status === 429 || response.status === 503) {
        scheduleReconnect(parseRetryAfterMs(response), false);
        return "wait-reconnect";
      }
      scheduleReconnect(null, false);
      return "wait-reconnect";
    } catch {
      if (!disposed) scheduleReconnect(null, false);
      return "wait-reconnect";
    }
  }

  function probeAfterTransportDrop(): Promise<ContractProbeOutcome> {
    if (inFlightProbe !== null) return inFlightProbe;
    inFlightProbe = probeContract(true).finally(() => {
      inFlightProbe = null;
    });
    return inFlightProbe;
  }

  async function inspectPassiveMetadata(path: string, response: Response): Promise<void> {
    if (response.status === 403 && access.get() === null) {
      const body = await readClonedJson(response);
      if (body?.error === "monitoring_read_only") {
        access.set("monitoring");
      }
      return;
    }
    if (response.ok && (path === STATUS_PATH || path.startsWith(`${STATUS_PATH}?`))) {
      const body = await readClonedJson(response);
      if (typeof body?.name === "string" && body.name.trim().length > 0) {
        label.set(body.name.trim());
      }
    }
  }

  /**
   * 401 1회 조용한 재합류와 상태 전이를 포함한 내부 HTTP 실행기.
   */
  async function requestWithRejoin(path: string, init?: RequestInit): Promise<Response> {
    const normalized = normalizeContractPath(path);
    if (status.get() === "closed") {
      throw new WebConnectionClosedError(id);
    }

    const first = await fetchImpl(normalized, init);
    if (first.status !== 401) {
      await inspectPassiveMetadata(normalized, first);
      return first;
    }

    const body = await readClonedJson(first);
    if (hasSessionEndReason(body)) {
      transitionToClosed();
      return first;
    }

    // 사유 없는 401: 페어링 쿠키로 1회 조용히 재합류하고 원래 요청을 이어 간다(계약 7.1절).
    // 상태가 이미 `"open"`이면 재합류가 성공하는 동안 `"open"`을 유지해 사람에게 보이지 않게 한다.
    const joined = await performJoin();
    if (joined !== "ok") {
      return first;
    }

    const replayed = await fetchImpl(normalized, init);
    if (replayed.status === 401) {
      const replayBody = await readClonedJson(replayed);
      if (hasSessionEndReason(replayBody)) {
        transitionToClosed();
      } else {
        scheduleReconnect(null, true);
      }
      return replayed;
    }

    await inspectPassiveMetadata(normalized, replayed);
    return replayed;
  }

  function createClosedEventStream(): ServerEventStream {
    const state = createSlotValue<"connecting" | "open" | "closed">("closed");
    return {
      state,
      on: () => () => undefined,
      close: () => undefined,
    };
  }

  function events(path: string): ServerEventStream {
    const normalized = normalizeContractPath(path);
    const current = status.get();
    if (disposed || current === "closed" || current === "unauthorized" || current === "incompatible") {
      return createClosedEventStream();
    }

    const streamState = createSlotValue<"connecting" | "open" | "closed">("connecting");
    const listenersByEvent = new Map<string, Set<(data: string) => void>>();
    let source: EventSourceLike | null = null;
    let attachedEvents = new Set<string>();
    let streamClosed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = reconnectBaseMs;
    let statusUnsubscribe: (() => void) | null = null;

    const clearRetry = (): void => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const closeSource = (): void => {
      if (source !== null) {
        const active = source;
        source = null;
        attachedEvents = new Set();
        try {
          active.close();
        } catch {
          // ignore EventSource close errors
        }
      }
    };

    const attachEventOnSource = (activeSource: EventSourceLike, eventName: string): void => {
      if (attachedEvents.has(eventName)) return;
      attachedEvents.add(eventName);
      activeSource.addEventListener(eventName, (event) => {
        if (streamClosed || source !== activeSource) return;
        const data = typeof event.data === "string" ? event.data : "";
        const set = listenersByEvent.get(eventName);
        if (!set) return;
        for (const listener of [...set]) {
          listener(data);
        }
      });
    };

    const openSource = (): void => {
      if (streamClosed || disposed) return;
      const connStatus = status.get();
      if (connStatus === "closed" || connStatus === "unauthorized" || connStatus === "incompatible") {
        closeStream();
        return;
      }
      if (connStatus === "reconnecting") {
        // 연결 복구 중에는 EventSource를 미리 열지 않고 `"open"` 복귀 시 status 구독에서 연다.
        streamState.set("connecting");
        return;
      }
      clearRetry();
      closeSource();
      streamState.set("connecting");

      const nextSource = createEventSourceImpl(normalized);
      source = nextSource;
      attachedEvents = new Set();
      for (const eventName of listenersByEvent.keys()) {
        attachEventOnSource(nextSource, eventName);
      }

      nextSource.onopen = () => {
        if (streamClosed || source !== nextSource) return;
        retryDelayMs = reconnectBaseMs;
        streamState.set("open");
      };

      nextSource.onerror = () => {
        if (streamClosed || source !== nextSource) return;
        // 서버당 동시 연결 예산(6)을 지키고 닫힌 연결을 두드리지 않도록 오류 즉시 EventSource를 닫는다.
        closeSource();
        streamState.set("connecting");
        void probeAfterTransportDrop().then((outcome) => {
          if (streamClosed || disposed) return;
          if (outcome === "stop") {
            closeStream();
            return;
          }
          if (outcome === "reopen-transport") {
            const delay = retryDelayMs;
            retryDelayMs = Math.min(reconnectMaxMs, retryDelayMs * 2);
            clearRetry();
            retryTimer = setTimeout(() => {
              retryTimer = null;
              openSource();
            }, delay);
          }
          // outcome === "wait-reconnect": 아래 status 구독이 `"open"` 복귀 시 재개한다.
        });
      };
    };

    const closeStream = (): void => {
      if (streamClosed) return;
      streamClosed = true;
      clearRetry();
      closeSource();
      statusUnsubscribe?.();
      statusUnsubscribe = null;
      listenersByEvent.clear();
      activeStreams.delete(handle);
      streamState.set("closed");
    };

    const handle = { close: closeStream };
    activeStreams.add(handle);

    statusUnsubscribe = status.subscribe(() => {
      if (streamClosed) return;
      const next = status.get();
      if (next === "closed" || next === "unauthorized" || next === "incompatible") {
        closeStream();
      } else if (next === "open" && source === null && retryTimer === null) {
        retryDelayMs = reconnectBaseMs;
        openSource();
      }
    });

    openSource();

    return {
      state: streamState,
      on(event: string, listener: (data: string) => void): () => void {
        if (streamClosed) return () => undefined;
        let set = listenersByEvent.get(event);
        if (!set) {
          set = new Set();
          listenersByEvent.set(event, set);
        }
        set.add(listener);
        if (source !== null) {
          attachEventOnSource(source, event);
        }
        return () => {
          set?.delete(listener);
        };
      },
      close: closeStream,
    };
  }

  async function socket(
    socketKind: "terminal" | "chat",
    fields: Readonly<Record<string, string>>,
  ): Promise<OpenedSocket> {
    const current = status.get();
    if (current === "closed" || current === "unauthorized" || current === "incompatible") {
      throw createSocketOpenError("unavailable", current);
    }

    const ticketPath = socketKind === "terminal" ? TERMINAL_TICKET_PATH : CHAT_TICKET_PATH;
    const body = socketKind === "chat" ? { ...fields, channel: "chat" } : { ...fields };

    let response: Response;
    try {
      response = await requestWithRejoin(ticketPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (error instanceof WebConnectionClosedError) {
        throw createSocketOpenError("unavailable", "closed");
      }
      throw createSocketOpenError("unreachable", null);
    }

    const afterStatus = status.get();
    if (afterStatus === "closed" || afterStatus === "unauthorized" || afterStatus === "incompatible") {
      throw createSocketOpenError("unavailable", afterStatus);
    }

    if (!response.ok) {
      const errorPayload = await readClonedJson(response);
      const errorCode = typeof errorPayload?.error === "string" && errorPayload.error.length > 0
        ? errorPayload.error
        : `http_${response.status}`;
      if (response.status === 503) {
        throw createSocketOpenError("unreachable", errorCode);
      }
      if (response.status === 401 || response.status === 429) {
        throw createSocketOpenError("unreachable", errorCode);
      }
      throw createSocketOpenError("refused", errorCode);
    }

    const payload = await readClonedJson(response);
    if (!payload || typeof payload.ticket !== "string" || payload.ticket.length === 0) {
      throw createSocketOpenError("unreachable", "invalid_ticket");
    }

    const grant: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (key === "ticket" || key === "ttlMs") continue;
      if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
        grant[key] = value;
      }
    }

    const wsProtocol = loc.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProtocol}//${loc.host}${TERMINAL_WS_PATH}?ticket=${encodeURIComponent(payload.ticket)}`;

    return await new Promise<OpenedSocket>((resolve, reject) => {
      let ws: BrowserWebSocketLike;
      try {
        ws = createWebSocketImpl(wsUrl);
      } catch {
        reject(createSocketOpenError("unreachable", null));
        return;
      }

      ws.binaryType = "arraybuffer";
      let settled = false;

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        const entry = createBufferedSocketWrapper(
          ws,
          () => {
            if (!disposed) void probeAfterTransportDrop();
          },
          () => {
            activeSockets.delete(entry);
          },
        );
        activeSockets.add(entry);
        resolve({ socket: entry.socket, grant });
      };

      const failUpgrade = (): void => {
        if (settled) return;
        settled = true;
        ws.onopen = null;
        ws.onerror = null;
        ws.onclose = null;
        reject(createSocketOpenError("unreachable", null));
      };

      ws.onerror = failUpgrade;
      ws.onclose = failUpgrade;
    });
  }

  function mediaUrl(path: string): string {
    return normalizeContractPath(path);
  }

  function reopen(): void {
    if (disposed || status.get() !== "closed") return;
    clearReconnectTimer();
    reconnectDelayMs = reconnectBaseMs;
    needsJoinOnReconnect = false;
    status.set("connecting");
    void (async () => {
      const joined = await performJoin();
      if (joined !== "ok" || disposed) return;
      await probeContract(false);
    })();
  }

  async function start(): Promise<void> {
    if (disposed || status.get() === "closed") return;
    await probeContract(true);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    haltAllTransports();
  }

  if (options.autoStart !== false && !initiallyClosed) {
    void start();
  }

  return {
    id,
    kind,
    label,
    detail,
    mark,
    status,
    contract,
    access,
    request: requestWithRejoin,
    events,
    socket,
    mediaUrl,
    reopen,
    start,
    dispose,
  };
}
