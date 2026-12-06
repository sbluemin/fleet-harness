import { REMOTE_STREAM_VIEWER_WS_PATH } from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  ConnectionHaltedError,
  createConnection,
  createTransportError,
  openTicketedSocket,
  type ClosedFlag,
  type ConnectionTransport,
  type CreateConnectionOptions,
  type JoinCause,
  type JoinOutcome,
  type ManagedConnection,
  type RawSocket,
  type TransportEventStream,
} from "@fleet-console/screen/connection";
import type { OpenedSocket, SlotValue, SocketKind } from "@fleet-console/screen/slots";

const JOIN_PATH = "/api/v1/join";
const STATUS_PATH = "/api/v1/status";
const AGENT_WS_PATH = "/api/v1/agent/ws";
const CLOSED_STORAGE_KEY = "fleet-web.connection.closed";

export { ConnectionHaltedError, ConnectionHaltedError as WebConnectionClosedError };
export type WebServerConnection = ManagedConnection;
export type BrowserWebSocketLike = RawSocket;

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

/** Minimal browser `EventSource` surface for test injection. */
export interface EventSourceLike {
  onopen: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  addEventListener(type: string, listener: (event: { readonly data?: unknown }) => void): void;
  removeEventListener?(type: string, listener: (event: { readonly data?: unknown }) => void): void;
  close(): void;
  readonly readyState: number;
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

export interface CreateWebTransportOptions {
  readonly isLoopback?: boolean;
  readonly location?: WebConnectionLocation;
  readonly fetch?: typeof globalThis.fetch;
  readonly createEventSource?: (url: string) => EventSourceLike;
  readonly createWebSocket?: (url: string) => BrowserWebSocketLike;
  readonly closedStorage?: ClosedFlagStore | null;
  /** Called when a same-origin `GET /api/v1/status` response returns a non-empty `name`. */
  readonly onStatusName?: (name: string) => void;
}

export interface CreateWebConnectionOptions extends CreateWebTransportOptions {
  readonly id?: string;
  readonly kind?: "home" | "remote";
  readonly initialLabel?: string;
  readonly mark?: { readonly letters: string; readonly tone: "crimson" | "amber" | "moss" | "teal" | "cerulean" | "indigo" | "plum" | "rose" } | null;
  readonly requiredMinor?: number;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly timers?: CreateConnectionOptions["timers"];
}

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertContractPath(path: string): string {
  if (!path.startsWith("/api/v1/")) {
    throw new Error(`Invalid contract path: ${path}`);
  }
  const pathname = path.split(/[?#]/u, 1)[0] ?? "";
  if (pathname.includes("\\") || pathname.split("/").includes("..")) {
    throw new Error(`Invalid contract path: ${path}`);
  }
  return path;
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

/**
 * Wraps a browser `EventSource` into a non-reconnecting `TransportEventStream`.
 * On error it closes the `EventSource` immediately so reconnection stays exclusively in `createConnection`.
 */
function createWebEventStream(source: EventSourceLike): TransportEventStream {
  const listenersByEvent = new Map<string, Set<(data: string) => void>>();
  const attachedTypes = new Set<string>();
  let onopenHandler: (() => void) | null = null;
  let onerrorHandler: (() => void) | null = null;
  let opened = false;
  let openPending = false;
  let errored = false;
  let errorPending = false;
  let closed = false;

  const closeSource = (): void => {
    try {
      source.close();
    } catch {
      // Ignore EventSource teardown errors.
    }
  };

  source.onopen = () => {
    if (closed || opened) return;
    opened = true;
    if (onopenHandler !== null) onopenHandler();
    else openPending = true;
  };

  source.onerror = () => {
    if (closed || errored) return;
    errored = true;
    // Close immediately so the browser never auto-reconnects behind the shared connection state machine.
    closeSource();
    if (onerrorHandler !== null) onerrorHandler();
    else errorPending = true;
  };

  return {
    get onopen() {
      return onopenHandler;
    },
    set onopen(handler) {
      onopenHandler = handler;
      if (handler !== null && openPending && !closed) {
        openPending = false;
        handler();
      }
    },
    get onerror() {
      return onerrorHandler;
    },
    set onerror(handler) {
      onerrorHandler = handler;
      if (handler !== null && errorPending && !closed) {
        errorPending = false;
        handler();
      }
    },
    on(event: string, listener: (data: string) => void): () => void {
      if (closed) return () => undefined;
      let set = listenersByEvent.get(event);
      if (!set) {
        set = new Set();
        listenersByEvent.set(event, set);
      }
      set.add(listener);
      if (!attachedTypes.has(event)) {
        attachedTypes.add(event);
        source.addEventListener(event, (rawEvent) => {
          if (closed) return;
          const data = typeof rawEvent.data === "string" ? rawEvent.data : "";
          const active = listenersByEvent.get(event);
          if (!active) return;
          for (const cb of [...active]) {
            cb(data);
          }
        });
      }
      return () => {
        set?.delete(listener);
      };
    },
    close(): void {
      if (closed) return;
      closed = true;
      openPending = false;
      errorPending = false;
      onopenHandler = null;
      onerrorHandler = null;
      source.onopen = null;
      source.onerror = null;
      listenersByEvent.clear();
      closeSource();
    },
  };
}

function createWebClosedFlag(store: ClosedFlagStore | null): ClosedFlag {
  return {
    get(): boolean {
      if (store === null) return false;
      try {
        return store.getItem(CLOSED_STORAGE_KEY) === "1";
      } catch {
        return false;
      }
    },
    set(closed: boolean): void {
      if (store === null) return;
      try {
        if (closed) store.setItem(CLOSED_STORAGE_KEY, "1");
        else store.removeItem(CLOSED_STORAGE_KEY);
      } catch {
        // Ignore storage quota or privacy-mode failures.
      }
    },
  };
}

/**
 * Browser same-origin `ConnectionTransport` adapter (contract sections 7, 7.1 and 7.2).
 * Loopback sets `join: null` (home server); remote sends cookie-authenticated `POST /api/v1/join`.
 */
export function createWebTransport(options: CreateWebTransportOptions = {}): ConnectionTransport {
  const loc = options.location ?? defaultLocation();
  const isLoopback = options.isLoopback ?? isLoopbackHostname(loc.hostname);
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const createEventSourceImpl = options.createEventSource
    ?? ((url: string) => new globalThis.EventSource(url) as unknown as EventSourceLike);
  const createWebSocketImpl = options.createWebSocket
    ?? ((url: string) => new globalThis.WebSocket(url) as unknown as BrowserWebSocketLike);
  const closedStorage = options.closedStorage !== undefined ? options.closedStorage : defaultClosedStorage(isLoopback);

  async function request(path: string, init?: RequestInit): Promise<Response> {
    const normalized = assertContractPath(path);
    let response: Response;
    try {
      response = await fetchImpl(normalized, init);
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      throw createTransportError("unreachable", error instanceof Error ? error.message : "Network error");
    }
    if (
      options.onStatusName
      && response.ok
      && (normalized === STATUS_PATH || normalized.startsWith(`${STATUS_PATH}?`))
    ) {
      const body = await readClonedJson(response);
      if (typeof body?.name === "string" && body.name.trim().length > 0) {
        options.onStatusName(body.name.trim());
      }
    }
    return response;
  }

  const join: ((cause: JoinCause) => Promise<JoinOutcome>) | null = isLoopback
    ? null
    : async (_cause: JoinCause): Promise<JoinOutcome> => {
      let response: Response;
      try {
        response = await fetchImpl(JOIN_PATH, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
      } catch {
        return { kind: "unreachable", retryAfterMs: null };
      }

      if (response.ok) {
        const body = await readClonedJson(response);
        const access = body?.access === "full" || body?.access === "monitoring" ? body.access : null;
        return { kind: "joined", access };
      }
      if (response.status === 401) {
        const body = await readClonedJson(response);
        if (typeof body?.reason === "string" && body.reason.trim().length > 0) {
          return { kind: "ended", reason: body.reason.trim() };
        }
        return { kind: "pairing-needed" };
      }
      if (response.status === 403) {
        return { kind: "pairing-needed" };
      }
      if (response.status === 429 || response.status === 503) {
        return { kind: "unreachable", retryAfterMs: parseRetryAfterMs(response) };
      }
      return { kind: "unreachable", retryAfterMs: null };
    };

  function openEvents(path: string): TransportEventStream {
    const normalized = assertContractPath(path);
    return createWebEventStream(createEventSourceImpl(normalized));
  }

  function openSocket(
    kind: SocketKind,
    fields: Readonly<Record<string, string>>,
  ): Promise<OpenedSocket> {
    const wsProtocol = loc.protocol === "https:" ? "wss:" : "ws:";
    const wsPath = kind === "remote-stream" ? REMOTE_STREAM_VIEWER_WS_PATH : AGENT_WS_PATH;
    return openTicketedSocket(
      {
        requestTicket: (ticketPath, body) =>
          fetchImpl(ticketPath, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
        openWithTicket: (ticket) =>
          createWebSocketImpl(`${wsProtocol}//${loc.host}${wsPath}?ticket=${encodeURIComponent(ticket)}`),
      },
      kind,
      fields,
    );
  }

  function mediaUrl(path: string): string {
    // Same-origin relative contract path only; never carries another console's origin, host or port.
    return assertContractPath(path);
  }

  return {
    request,
    join,
    openEvents,
    openSocket,
    mediaUrl,
    closedFlag: createWebClosedFlag(closedStorage),
  };
}

/**
 * Browser tab `ManagedConnection`: wraps `createWebTransport` in the shared `@fleet-console/screen/connection` state machine.
 */
export function createWebConnection(options: CreateWebConnectionOptions = {}): ManagedConnection {
  const label = createSlotValue<string>(options.initialLabel ?? "Fleet Console");
  const detail = createSlotValue<string | null>(null);
  const mark = createSlotValue<NonNullable<CreateWebConnectionOptions["mark"]> | null>(options.mark ?? null);

  const transport = createWebTransport({
    ...options,
    onStatusName(name) {
      label.set(name);
      options.onStatusName?.(name);
    },
  });

  const reconnect = options.reconnectBaseMs !== undefined || options.reconnectMaxMs !== undefined
    ? {
      ...(options.reconnectBaseMs !== undefined ? { baseMs: options.reconnectBaseMs } : {}),
      ...(options.reconnectMaxMs !== undefined ? { maxMs: options.reconnectMaxMs } : {}),
    }
    : undefined;

  return createConnection(transport, {
    id: options.id ?? "home",
    kind: options.kind ?? "home",
    label,
    detail,
    mark,
    ...(options.requiredMinor !== undefined ? { requiredMinor: options.requiredMinor } : {}),
    ...(reconnect !== undefined ? { reconnect } : {}),
    ...(options.timers !== undefined ? { timers: options.timers } : {}),
  });
}
