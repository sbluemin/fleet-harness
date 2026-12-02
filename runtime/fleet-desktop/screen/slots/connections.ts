import type {
  BridgeConnectionRecord,
  BridgeSocketOpenFailure,
  DesktopBridgeClient,
} from "../bridge-client.js";
import type {
  ApiContractInfo,
  ConnectionSlot,
  ConnectionStatus,
  OpenedSocket,
  ServerConnection,
  ServerEventStream,
  ServerManagement,
  SocketLike,
  SocketOpenError,
} from "./contract.js";
import { createSlotValue, type MutableSlotValue } from "./slot-value.js";

export const RELAY_REQUEST_ID_HEADER = "X-Fleet-Relay-Request-Id";
const SOCKET_ACK_THRESHOLD_BYTES = 32 * 1024;
const SSE_INITIAL_RECONNECT_MS = 300;
const SSE_MAX_RECONNECT_MS = 5_000;

export class DesktopSocketOpenError extends Error implements SocketOpenError {
  readonly kind: "refused" | "unreachable" | "unavailable";
  readonly code: string | null;

  constructor(kind: "refused" | "unreachable" | "unavailable", code: string | null, message?: string) {
    super(message ?? (code ? `socket_open_${kind}:${code}` : `socket_open_${kind}`));
    this.name = "SocketOpenError";
    this.kind = kind;
    this.code = code;
  }
}

export interface EventStreamTransportHandlers {
  onState(state: "connecting" | "open" | "closed"): void;
  onEvent(event: string, data: string): void;
  getConnectionStatus(): ConnectionStatus;
  subscribeConnectionStatus?(listener: () => void): () => void;
}

/**
 * Pluggable transport backing `ServerConnection.events(path)`.
 * Default uses same-origin `/s/<connectionId><path>` streaming fetch + explicit
 * `connections.cancelRelay` (spike confirmed no 6-connection cap on `fleet-desktop://app`).
 */
export interface EventStreamTransport {
  open(connectionId: string, path: string, handlers: EventStreamTransportHandlers): { close(): void };
}

export interface SocketByteTransportHandlers {
  onMessage(data: string | ArrayBuffer, byteLength: number): void;
  onClose(code: number, reason: string, hadError?: boolean): void;
}

export interface SocketByteTransportHandle {
  readonly grant: Readonly<Record<string, string | number>>;
  send(data: string | Uint8Array): void;
  ack(bytes: number): void;
  close(code?: number, reason?: string): void;
  dispose(): void;
}

/**
 * Pluggable byte transport backing `ServerConnection.socket(kind, fields)`.
 * Decouples the `SocketLike` early-frame buffering wrapper from whether main carries
 * bytes via IPC actions/topics or a per-socket MessagePort.
 */
export interface SocketByteTransport {
  open(
    connectionId: string,
    kind: "terminal" | "chat",
    fields: Readonly<Record<string, string>>,
    handlers: SocketByteTransportHandlers,
  ): Promise<{ readonly ok: true; readonly handle: SocketByteTransportHandle } | BridgeSocketOpenFailure>;
}

export interface ConnectionSlotOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly eventStreamTransport?: EventStreamTransport;
  readonly socketByteTransport?: SocketByteTransport;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly targetWindow?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

function assertContractPath(path: string): void {
  if (typeof path !== "string" || !path.startsWith("/api/v1/")) {
    throw new RangeError(`Expected contract path starting with "/api/v1/", got: ${String(path)}`);
  }
}

let relayCounter = 0;
function nextRelayId(prefix: string): string {
  relayCounter += 1;
  const randomPart = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${relayCounter}-${randomPart}`;
}

function relayPath(connectionId: string, path: string): string {
  return `/s/${encodeURIComponent(connectionId)}${path}`;
}

function isTerminalStatus(status: ConnectionStatus): boolean {
  return status === "closed" || status === "unauthorized" || status === "incompatible";
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function toUint8Array(data: string | ArrayBufferLike | ArrayBufferView): string | Uint8Array {
  if (typeof data === "string") return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data);
}

function contractEquals(a: ApiContractInfo | null, b: ApiContractInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.contract.major !== b.contract.major || a.contract.minor !== b.contract.minor) return false;
  if (a.server.id !== b.server.id || a.server.version !== b.server.version) return false;
  if (a.capabilities.length !== b.capabilities.length) return false;
  for (let i = 0; i < a.capabilities.length; i += 1) {
    if (a.capabilities[i] !== b.capabilities[i]) return false;
  }
  return true;
}

/**
 * Default SSE transport over same-origin `/s/<connectionId><path>` streaming fetch.
 * Every termination path (explicit `close()`, non-2xx, read error, EOF before reconnect,
 * or terminal connection status) invokes `bridge.connections.cancelRelay({ relayId })`
 * so main never leaks an upstream server socket.
 */
export function createFetchEventStreamTransport(
  bridge: DesktopBridgeClient,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
  options: { readonly reconnectBaseMs?: number; readonly reconnectMaxMs?: number } = {},
): EventStreamTransport {
  const baseMs = options.reconnectBaseMs ?? SSE_INITIAL_RECONNECT_MS;
  const maxMs = options.reconnectMaxMs ?? SSE_MAX_RECONNECT_MS;

  return {
    open(connectionId, path, handlers) {
      let closed = false;
      let attempt = 0;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let activeAbort: AbortController | null = null;
      let activeCancelRelay: (() => void) | null = null;
      let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

      const cancelActiveAttempt = (): void => {
        const cancelFn = activeCancelRelay;
        activeCancelRelay = null;
        if (cancelFn) cancelFn();
        const readerToCancel = activeReader;
        activeReader = null;
        if (readerToCancel) {
          void readerToCancel.cancel().catch(() => {
            // Best-effort unblock of pending reader.read().
          });
        }
        const controller = activeAbort;
        activeAbort = null;
        if (controller && !controller.signal.aborted) {
          controller.abort();
        }
      };

      const scheduleReconnect = (): void => {
        if (closed) return;
        const connStatus = handlers.getConnectionStatus();
        if (isTerminalStatus(connStatus)) {
          closed = true;
          handlers.onState("closed");
          return;
        }
        handlers.onState("connecting");
        if (connStatus === "reconnecting") {
          // Parity with fleet-web: while main is reconnecting, wait for status -> "open"
          // instead of hammering /s/<id> with futile SSE retries.
          return;
        }
        const delay = Math.min(maxMs, baseMs * Math.pow(2, Math.min(attempt, 6)));
        attempt += 1;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          if (!closed) void connect();
        }, delay);
      };

      const connect = async (): Promise<void> => {
        if (closed) return;
        const connStatus = handlers.getConnectionStatus();
        if (isTerminalStatus(connStatus)) {
          closed = true;
          handlers.onState("closed");
          return;
        }
        if (connStatus === "reconnecting") {
          handlers.onState("connecting");
          return;
        }

        const relayId = nextRelayId("sse");
        const controller = new AbortController();
        let relayCanceled = false;
        const cancelRelayOnce = (): void => {
          if (relayCanceled) return;
          relayCanceled = true;
          void bridge.connections.cancelRelay({ relayId }).catch(() => {
            // Best-effort cleanup when shutting down.
          });
        };

        activeAbort = controller;
        activeCancelRelay = cancelRelayOnce;
        handlers.onState("connecting");

        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        try {
          const response = await fetchImpl(relayPath(connectionId, path), {
            method: "GET",
            headers: {
              Accept: "text/event-stream",
              [RELAY_REQUEST_ID_HEADER]: relayId,
            },
            signal: controller.signal,
          });

          if (closed || controller.signal.aborted) {
            cancelRelayOnce();
            return;
          }

          if (!response.ok || !response.body) {
            cancelRelayOnce();
            if (isTerminalStatus(handlers.getConnectionStatus())) {
              closed = true;
              handlers.onState("closed");
              return;
            }
            scheduleReconnect();
            return;
          }

          attempt = 0;
          handlers.onState("open");

          reader = response.body.getReader();
          activeReader = reader;
          const decoder = new TextDecoder();
          let buffer = "";
          let eventName = "message";
          let dataLines: string[] = [];

          const flushFrame = (): void => {
            if (dataLines.length === 0) {
              eventName = "message";
              return;
            }
            const payload = dataLines.join("\n");
            const name = eventName || "message";
            eventName = "message";
            dataLines = [];
            if (!closed) handlers.onEvent(name, payload);
          };

          for (;;) {
            const { value, done } = await reader.read();
            if (closed || controller.signal.aborted) break;
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/u);
            buffer = lines.pop() ?? "";
            for (const line of lines) {
              if (line.length === 0) {
                flushFrame();
              } else if (line.startsWith(":")) {
                // SSE comment / keep-alive.
              } else {
                const colon = line.indexOf(":");
                const field = colon === -1 ? line : line.slice(0, colon);
                const rawVal = colon === -1 ? "" : line.slice(colon + 1);
                const val = rawVal.startsWith(" ") ? rawVal.slice(1) : rawVal;
                if (field === "event") eventName = val;
                else if (field === "data") dataLines.push(val);
              }
            }
          }
          if (!closed && buffer.length === 0) {
            flushFrame();
          }
        } catch {
          // Network rejection (including Response.error() for closed connections) or abort.
        } finally {
          if (activeReader === reader) activeReader = null;
          if (reader) {
            try { await reader.cancel(); } catch { /* ignore */ }
          }
          cancelRelayOnce();
          if (activeAbort === controller) activeAbort = null;
          if (activeCancelRelay === cancelRelayOnce) activeCancelRelay = null;
        }

        if (!closed) {
          scheduleReconnect();
        }
      };

      const unsubStatus = handlers.subscribeConnectionStatus?.(() => {
        if (closed) return;
        const nextStatus = handlers.getConnectionStatus();
        if (isTerminalStatus(nextStatus)) {
          closed = true;
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          cancelActiveAttempt();
          handlers.onState("closed");
          return;
        }
        if (nextStatus === "open" && activeAbort === null) {
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          attempt = 0;
          void connect();
        }
      }) ?? null;

      void connect();

      return {
        close(): void {
          if (closed) return;
          closed = true;
          unsubStatus?.();
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          cancelActiveAttempt();
          handlers.onState("closed");
        },
      };
    },
  };
}

/**
 * Default socket byte transport over the fixed IPC bridge actions/topics.
 * Main can swap this for a per-socket MessagePort transport without changing `SocketLike`.
 */
export function createBridgeSocketByteTransport(bridge: DesktopBridgeClient): SocketByteTransport {
  return {
    async open(connectionId, kind, fields, handlers) {
      // Subscribe before `socketOpen` resolves so frames or close arriving on IPC
      // before `socketOpen`'s Promise resolves cannot be dropped.
      let socketId: string | null = null;
      let disposed = false;
      const preIdBuffer: Array<
        | { readonly socketId: string; readonly kind: "msg"; readonly data: string | ArrayBuffer; readonly byteLength: number }
        | { readonly socketId: string; readonly kind: "close"; readonly code: number; readonly reason: string; readonly hadError?: boolean }
      > = [];

      const unsubMsg = bridge.on.socketMessage((ev) => {
        if (disposed) return;
        const normalized: string | ArrayBuffer = typeof ev.data === "string" ? ev.data : toExactArrayBuffer(ev.data);
        if (socketId === null) {
          preIdBuffer.push({ socketId: ev.socketId, kind: "msg", data: normalized, byteLength: ev.byteLength });
          return;
        }
        if (ev.socketId !== socketId) return;
        handlers.onMessage(normalized, ev.byteLength);
      });
      const unsubClose = bridge.on.socketClosed((ev) => {
        if (disposed) return;
        if (socketId === null) {
          preIdBuffer.push({
            socketId: ev.socketId,
            kind: "close",
            code: ev.code,
            reason: ev.reason,
            ...(ev.hadError ? { hadError: ev.hadError } : {}),
          });
          return;
        }
        if (ev.socketId !== socketId) return;
        handlers.onClose(ev.code, ev.reason, ev.hadError);
      });

      const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        preIdBuffer.length = 0;
        unsubMsg();
        unsubClose();
      };

      let result;
      try {
        result = await bridge.connections.socketOpen({ id: connectionId, kind, fields });
      } catch (err) {
        dispose();
        throw err;
      }

      if (!result.ok) {
        dispose();
        return result;
      }

      socketId = result.socketId;
      const queued = preIdBuffer.splice(0, preIdBuffer.length);
      for (const item of queued) {
        if (item.socketId !== socketId) continue;
        if (item.kind === "msg") handlers.onMessage(item.data, item.byteLength);
        else handlers.onClose(item.code, item.reason, item.hadError);
      }

      const idForCalls = result.socketId;
      return {
        ok: true,
        handle: {
          grant: result.grant,
          send(data) {
            if (disposed) return;
            void bridge.connections.socketSend({ socketId: idForCalls, data }).catch(() => {
              // Main reports failure via socketClosed.
            });
          },
          ack(bytes) {
            if (disposed || bytes <= 0) return;
            void bridge.connections.socketAck({ socketId: idForCalls, bytes }).catch(() => {
              // Best effort.
            });
          },
          close(code, reason) {
            void bridge.connections.socketClose({
              socketId: idForCalls,
              ...(code !== undefined ? { code } : {}),
              ...(reason !== undefined ? { reason } : {}),
            }).catch(() => {
              // Best effort.
            });
          },
          dispose,
        },
      };
    },
  };
}

/**
 * Wraps a `SocketByteTransportHandle` in Contract v0.24's `SocketLike`:
 * - Buffers frames and close events arriving before `onmessage` / `onclose` are assigned,
 *   preserving exact arrival order (all frames delivered before close).
 * - Holds back credit `ack()` while frames sit unconsumed in the early buffer, providing
 *   natural backpressure toward main until the screen attaches `onmessage`.
 */
function createBufferedSocketLike(): {
  readonly socket: SocketLike;
  bindHandle(handle: SocketByteTransportHandle): void;
  pushMessage(data: string | ArrayBuffer, byteLength: number): void;
  pushClose(code: number, reason: string, hadError?: boolean): void;
} {
  let handle: SocketByteTransportHandle | null = null;
  let readyState: 0 | 1 | 2 | 3 = 1;
  let onmessageHandler: ((event: { readonly data: string | ArrayBuffer }) => void) | null = null;
  let oncloseHandler: ((event: { readonly code: number; readonly reason: string }) => void) | null = null;
  let onerrorHandler: (() => void) | null = null;

  const pendingMessages: Array<{ readonly data: string | ArrayBuffer; readonly byteLength: number }> = [];
  let pendingClose: { readonly code: number; readonly reason: string; readonly hadError?: boolean } | null = null;
  let closeDelivered = false;
  let closeFallbackScheduled = false;
  let errorDelivered = false;
  let unackedDeliveredBytes = 0;

  const flushAck = (force: boolean): void => {
    if (!handle || unackedDeliveredBytes <= 0) return;
    if (force || unackedDeliveredBytes >= SOCKET_ACK_THRESHOLD_BYTES) {
      const toAck = unackedDeliveredBytes;
      unackedDeliveredBytes = 0;
      handle.ack(toAck);
    }
  };

  const drainMessages = (): void => {
    if (!onmessageHandler || pendingMessages.length === 0) return;
    while (pendingMessages.length > 0 && onmessageHandler) {
      const next = pendingMessages.shift()!;
      onmessageHandler({ data: next.data });
      unackedDeliveredBytes += next.byteLength;
    }
    flushAck(true);
    // If close was queued behind early messages, deliver it once messages drained.
    drainClose();
  };

  const drainClose = (): void => {
    if (!pendingClose) return;
    if (pendingClose.hadError && onerrorHandler && !errorDelivered) {
      errorDelivered = true;
      onerrorHandler();
    }
    if (pendingMessages.length > 0) {
      // Parity with fleet-web: yield one microtask so callers assigning `onclose` before `onmessage`
      // still receive buffered frames first, while callers that never attach `onmessage` still get `onclose`.
      if (oncloseHandler && !closeDelivered && !closeFallbackScheduled) {
        closeFallbackScheduled = true;
        queueMicrotask(() => {
          closeFallbackScheduled = false;
          if (!closeDelivered && pendingClose && oncloseHandler && !onmessageHandler) {
            closeDelivered = true;
            const ev = pendingClose;
            handle?.dispose();
            oncloseHandler({ code: ev.code, reason: ev.reason });
          }
        });
      }
      return;
    }
    if (oncloseHandler && !closeDelivered) {
      closeDelivered = true;
      const ev = pendingClose;
      handle?.dispose();
      oncloseHandler({ code: ev.code, reason: ev.reason });
    }
  };

  const socket: SocketLike = {
    get readyState() {
      return readyState;
    },
    get onmessage() {
      return onmessageHandler;
    },
    set onmessage(fn) {
      onmessageHandler = fn;
      if (fn) drainMessages();
    },
    get onclose() {
      return oncloseHandler;
    },
    set onclose(fn) {
      oncloseHandler = fn;
      if (fn) drainClose();
    },
    get onerror() {
      return onerrorHandler;
    },
    set onerror(fn) {
      onerrorHandler = fn;
      if (fn && pendingClose?.hadError && !errorDelivered) {
        errorDelivered = true;
        fn();
      }
    },
    send(data) {
      if (readyState !== 1 || !handle) return;
      handle.send(toUint8Array(data));
    },
    close(code, reason) {
      if (readyState === 2 || readyState === 3) return;
      readyState = 2;
      handle?.close(code, reason);
    },
  };

  return {
    socket,
    bindHandle(next) {
      handle = next;
    },
    pushMessage(data, byteLength) {
      if (onmessageHandler) {
        onmessageHandler({ data });
        unackedDeliveredBytes += byteLength;
        flushAck(false);
      } else {
        pendingMessages.push({ data, byteLength });
      }
    },
    pushClose(code, reason, hadError) {
      if (pendingClose) return;
      readyState = 3;
      pendingClose = { code, reason, ...(hadError ? { hadError } : {}) };
      if (hadError && onerrorHandler && !errorDelivered) {
        errorDelivered = true;
        onerrorHandler();
      }
      if (pendingMessages.length === 0 && oncloseHandler && !closeDelivered) {
        closeDelivered = true;
        handle?.dispose();
        oncloseHandler({ code, reason });
      }
    },
  };
}

interface ManagedConnection {
  readonly connection: ServerConnection;
  update(record: BridgeConnectionRecord): void;
  dispose(): void;
}

export function createConnectionSlot(
  bridge: DesktopBridgeClient,
  options: ConnectionSlotOptions = {},
): { readonly slot: ConnectionSlot; readonly dispose: () => void } {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const eventTransport = options.eventStreamTransport
    ?? createFetchEventStreamTransport(bridge, fetchImpl, {
      ...(options.reconnectBaseMs !== undefined ? { reconnectBaseMs: options.reconnectBaseMs } : {}),
      ...(options.reconnectMaxMs !== undefined ? { reconnectMaxMs: options.reconnectMaxMs } : {}),
    });
  const socketTransport = options.socketByteTransport ?? createBridgeSocketByteTransport(bridge);

  const byId = new Map<string, ManagedConnection>();
  const activeRequestCancels = new Set<() => void>();
  let homeId: string | null = bridge.bootstrap.connections.homeId;
  const preferredId: string | null = bridge.bootstrap.connections.preferredId;

  const createManagedConnection = (initial: BridgeConnectionRecord): ManagedConnection => {
    const label = createSlotValue<string>(initial.label);
    const detail = createSlotValue<string | null>(null);
    const mark = createSlotValue<null>(null);
    const status = createSlotValue<ConnectionStatus>(initial.status);
    const contract = createSlotValue<ApiContractInfo | null>(initial.contract, contractEquals);
    const access = createSlotValue<"full" | "monitoring" | null>(initial.access);

    const activeStreams = new Set<() => void>();
    const activeSockets = new Set<() => void>();
    const activeRequests = new Set<() => void>();

    const closeAllTransports = (): void => {
      for (const cancelReq of [...activeRequests]) cancelReq();
      activeRequests.clear();
      for (const closeStream of [...activeStreams]) closeStream();
      activeStreams.clear();
      for (const closeSock of [...activeSockets]) closeSock();
      activeSockets.clear();
    };

    const connection: ServerConnection = {
      id: initial.id,
      kind: initial.kind,
      label,
      detail,
      mark,
      status,
      contract,
      access,
      async request(path, init) {
        assertContractPath(path);
        const signal = init?.signal;
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
        }

        const relayId = nextRelayId("req");
        const internalController = new AbortController();
        let canceled = false;
        const cancelAndAbort = (): void => {
          if (!canceled) {
            canceled = true;
            void bridge.connections.cancelRelay({ relayId }).catch(() => {
              // Best effort.
            });
          }
          if (!internalController.signal.aborted) {
            internalController.abort(
              signal?.aborted ? signal.reason : new DOMException("The operation was aborted.", "AbortError"),
            );
          }
        };

        const headers = new Headers(init?.headers);
        headers.set(RELAY_REQUEST_ID_HEADER, relayId);

        signal?.addEventListener("abort", cancelAndAbort, { once: true });
        activeRequests.add(cancelAndAbort);
        activeRequestCancels.add(cancelAndAbort);

        try {
          return await fetchImpl(relayPath(initial.id, path), {
            ...init,
            headers,
            signal: internalController.signal,
          });
        } finally {
          signal?.removeEventListener("abort", cancelAndAbort);
          activeRequests.delete(cancelAndAbort);
          activeRequestCancels.delete(cancelAndAbort);
        }
      },
      events(path): ServerEventStream {
        assertContractPath(path);
        const state = createSlotValue<"connecting" | "open" | "closed">("connecting");
        const listenersByEvent = new Map<string, Set<(data: string) => void>>();
        let closed = false;

        const transportHandle = eventTransport.open(initial.id, path, {
          onState(next) {
            if (!closed || next === "closed") {
              state.set(next);
            }
          },
          onEvent(event, data) {
            if (closed) return;
            const listeners = listenersByEvent.get(event);
            if (!listeners) return;
            for (const fn of [...listeners]) fn(data);
          },
          getConnectionStatus() {
            return status.get();
          },
          subscribeConnectionStatus(listener) {
            return status.subscribe(listener);
          },
        });

        const close = (): void => {
          if (closed) return;
          closed = true;
          activeStreams.delete(close);
          listenersByEvent.clear();
          transportHandle.close();
          state.set("closed");
        };

        activeStreams.add(close);

        return {
          state,
          on(event, listener) {
            if (closed) return () => {};
            let set = listenersByEvent.get(event);
            if (!set) {
              set = new Set();
              listenersByEvent.set(event, set);
            }
            set.add(listener);
            let active = true;
            return () => {
              if (!active) return;
              active = false;
              set?.delete(listener);
              if (set && set.size === 0) {
                listenersByEvent.delete(event);
              }
            };
          },
          close,
        };
      },
      async socket(kind, fields): Promise<OpenedSocket> {
        const buffered = createBufferedSocketLike();
        const opened = await socketTransport.open(initial.id, kind, fields, {
          onMessage(data, byteLength) {
            buffered.pushMessage(data, byteLength);
          },
          onClose(code, reason, hadError) {
            activeSockets.delete(closeSocket);
            buffered.pushClose(code, reason, hadError);
          },
        });

        if (!opened.ok) {
          throw new DesktopSocketOpenError(opened.kind, opened.code, opened.message);
        }

        const closeSocket = (): void => {
          activeSockets.delete(closeSocket);
          buffered.socket.close(1001, "connection_disposed");
          opened.handle.dispose();
        };
        activeSockets.add(closeSocket);
        buffered.bindHandle(opened.handle);

        return {
          socket: buffered.socket,
          grant: opened.handle.grant,
        };
      },
      mediaUrl(path) {
        assertContractPath(path);
        return relayPath(initial.id, path);
      },
      reopen() {
        if (status.get() !== "closed") return;
        void bridge.connections.reopen({ id: initial.id });
      },
    };

    return {
      connection,
      update(record) {
        label.set(record.label);
        status.set(record.status);
        contract.set(record.contract);
        access.set(record.access);
        if (isTerminalStatus(record.status)) {
          // Stop any active SSE streams when the connection enters closed/unauthorized/incompatible
          // so upstream sockets are explicitly released in main.
          for (const closeStream of [...activeStreams]) closeStream();
          activeStreams.clear();
        }
      },
      dispose() {
        closeAllTransports();
      },
    };
  };

  const syncRecords = (records: readonly BridgeConnectionRecord[], nextHomeId: string | null): readonly ServerConnection[] => {
    homeId = nextHomeId;
    const seen = new Set<string>();
    const nextList: ServerConnection[] = [];
    for (const record of records) {
      seen.add(record.id);
      let managed = byId.get(record.id);
      if (!managed) {
        managed = createManagedConnection(record);
        byId.set(record.id, managed);
      } else {
        managed.update(record);
      }
      nextList.push(managed.connection);
    }
    for (const [id, managed] of [...byId.entries()]) {
      if (!seen.has(id)) {
        managed.dispose();
        byId.delete(id);
      }
    }
    return nextList;
  };

  const initialList = syncRecords(bridge.bootstrap.connections.all, bridge.bootstrap.connections.homeId);
  const all = createSlotValue<readonly ServerConnection[]>(initialList, (a, b) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  });

  const unsubConnections = bridge.on.connectionsChanged((payload) => {
    all.set(syncRecords(payload.all, payload.homeId));
  });

  const manage: ServerManagement = {
    async add(accessLink) {
      return bridge.connections.add({ accessLink });
    },
    async forget(id) {
      await bridge.connections.forget({ id });
    },
    async rename(id, label) {
      await bridge.connections.rename({ id, label });
    },
    scanAccessLink: null,
  };

  const cancelAllActive = (): void => {
    for (const cancel of [...activeRequestCancels]) cancel();
    activeRequestCancels.clear();
    for (const managed of [...byId.values()]) managed.dispose();
  };

  const win = options.targetWindow !== undefined
    ? options.targetWindow
    : typeof window !== "undefined" ? window : null;
  const onPageHide = (): void => {
    cancelAllActive();
  };
  win?.addEventListener("pagehide", onPageHide);

  const slot: ConnectionSlot = {
    all,
    get home() {
      return homeId ? (byId.get(homeId)?.connection ?? null) : null;
    },
    manage,
    preferred: preferredId,
  };

  return {
    slot,
    dispose() {
      unsubConnections();
      win?.removeEventListener("pagehide", onPageHide);
      cancelAllActive();
      byId.clear();
    },
  };
}
