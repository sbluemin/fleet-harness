/**
 * Desktop transport implementation for the shared `createConnection` seam
 * (`@fleet-console/screen/connection`).
 *
 * Responsibilities on the Desktop side:
 * - Same-origin `/s/<connectionId><path>` HTTP/SSE relay with explicit `connections.cancelRelay`
 * - Distinguishing real server HTTP answers (including 401) from main-process relay refusals
 *   via `X-Fleet-Relay-Error` (stripped by main on all upstream server responses)
 * - Single-shot `TransportEventStream` over streaming `fetch` (never reconnects by itself)
 * - Bridge-relayed `openSocket` with pre-resolve + pre-attach FIFO buffering and credit acks
 * - Synchronous `ClosedFlag` mirrored from bootstrap; only `set(true)` is sent to main
 *   (main clears `closed` atomically when a `"reopen"` join succeeds)
 * - Forwarding OS `resume` / `online` wake events to `ManagedConnection.wake`
 *
 * Contains zero credentials, origins, hosts, ports, fingerprints, Node built-ins, or Electron imports.
 */

import type {
  ClosedFlag,
  ConnectionTransport,
  JoinCause,
  JoinOutcome,
  ManagedConnection,
  TransportError,
  TransportEventStream,
} from "@fleet-console/screen/connection";
import type {
  BridgeConnectionRecord,
  BridgeSocketOpenFailure,
  DesktopBridgeClient,
} from "../bridge-client.js";
import type { OpenedSocket, SocketLike, SocketOpenError } from "./contract.js";

export const RELAY_REQUEST_ID_HEADER = "X-Fleet-Relay-Request-Id";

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
 * Pluggable byte transport backing `ConnectionTransport.openSocket(kind, fields)`.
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

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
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
 * Reserved response header attached ONLY by Desktop main's `protocol.handle` when the relay
 * itself refuses or fails before receiving an HTTP response from the upstream server.
 *
 * Security invariant: main MUST strip any `X-Fleet-Relay-Error` header arriving from an
 * upstream server before returning the response to `fleet-desktop://app`.
 */
export const RELAY_ERROR_HEADER = "X-Fleet-Relay-Error";

export type RelayErrorReason =
  | "unreachable"
  | "pairing-needed"
  | "closed"
  | "unapproved"
  | "unknown-connection";

const SOCKET_ACK_THRESHOLD_BYTES = 32 * 1024;

export class DesktopTransportError extends Error implements TransportError {
  readonly transport: "unreachable" | "pairing-needed";
  readonly relayReason: RelayErrorReason | null;

  constructor(
    transport: "unreachable" | "pairing-needed",
    relayReason: RelayErrorReason | null = null,
    message?: string,
  ) {
    super(message ?? (relayReason ? `desktop_transport_${transport}:${relayReason}` : `desktop_transport_${transport}`));
    this.name = "TransportError";
    this.transport = transport;
    this.relayReason = relayReason;
  }
}

export interface DesktopConnectionTransportOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly socketByteTransport?: SocketByteTransport;
  readonly targetWindow?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

export interface DesktopConnectionTransportHandle {
  readonly transport: ConnectionTransport;
  readonly dispose: () => void;
}

function assertContractPath(path: string): void {
  if (typeof path !== "string" || !path.startsWith("/api/v1/")) {
    throw new RangeError(`Expected contract path starting with "/api/v1/", got: ${String(path)}`);
  }
}

function relayPath(connectionId: string, path: string): string {
  return `/s/${encodeURIComponent(connectionId)}${path}`;
}

let transportRelaySeq = 0;
function nextRelayId(prefix: string): string {
  transportRelaySeq += 1;
  const randomPart = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${transportRelaySeq}-${randomPart}`;
}

function parseRelayErrorHeader(response: Response): RelayErrorReason | null {
  const raw = response.headers.get(RELAY_ERROR_HEADER);
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (
    trimmed === "unreachable"
    || trimmed === "pairing-needed"
    || trimmed === "closed"
    || trimmed === "unapproved"
    || trimmed === "unknown-connection"
  ) {
    return trimmed;
  }
  return "unreachable";
}

function toUint8Array(data: string | ArrayBufferLike | ArrayBufferView): string | Uint8Array {
  if (typeof data === "string") return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data);
}

/**
 * Wraps a `SocketByteTransportHandle` in `SocketLike` with Contract v0.24 pre-attach FIFO
 * frame/close buffering, microtask `onclose`-only fallback, and credit-based `socketAck`.
 */
function createBufferedSocketForTransport(): {
  readonly socket: SocketLike;
  bindHandle(handle: SocketByteTransportHandle): void;
  pushMessage(data: string | ArrayBuffer, byteLength: number): void;
  pushClose(code: number, reason: string, hadError?: boolean): void;
} {
  let handle: SocketByteTransportHandle | null = null;
  let readyState: 0 | 1 | 2 | 3 = 1;
  let onmessageHandler: SocketLike["onmessage"] = null;
  let oncloseHandler: SocketLike["onclose"] = null;
  let onerrorHandler: SocketLike["onerror"] = null;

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

  const drainClose = (): void => {
    if (!pendingClose) return;
    if (pendingClose.hadError && onerrorHandler && !errorDelivered) {
      errorDelivered = true;
      onerrorHandler();
    }
    if (pendingMessages.length > 0) {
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

  const drainMessages = (): void => {
    if (!onmessageHandler || pendingMessages.length === 0) return;
    while (pendingMessages.length > 0 && onmessageHandler) {
      const next = pendingMessages.shift()!;
      onmessageHandler({ data: next.data });
      unackedDeliveredBytes += next.byteLength;
    }
    flushAck(true);
    drainClose();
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
      drainClose();
    },
  };
}

/**
 * Creates a Desktop `ConnectionTransport` for one registered server connection.
 * Ready to inject directly into `@fleet-console/screen/connection`'s `createConnection(transport, options)`.
 */
export function createDesktopConnectionTransport(
  bridge: DesktopBridgeClient,
  record: Pick<BridgeConnectionRecord, "id" | "kind" | "closed" | "requiresJoin"> & {
    readonly status?: BridgeConnectionRecord["status"];
  },
  options: DesktopConnectionTransportOptions = {},
): DesktopConnectionTransportHandle {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const socketTransport = options.socketByteTransport ?? createBridgeSocketByteTransport(bridge);

  const activeRequestCancels = new Set<() => void>();
  const activeStreamCloses = new Set<() => void>();
  const activeSocketCloses = new Set<() => void>();

  // Synchronous local mirror of main's persisted `closed` flag.
  // Per Commodore decision: main persists `set(true)`, and clears `closed` itself only when a
  // `"reopen"` join succeeds (main ignores renderer `set(false)` calls).
  let closedState = record.closed ?? (record.status === "closed");

  const closedFlag: ClosedFlag = {
    get(): boolean {
      return closedState;
    },
    set(nextClosed: boolean): void {
      if (closedState === nextClosed) return;
      closedState = nextClosed;
      if (nextClosed && bridge.connections.setClosed) {
        void bridge.connections.setClosed({ id: record.id, closed: true }).catch(() => {});
      }
    },
  };

  const requiresJoin = record.requiresJoin ?? (record.kind !== "home");
  // The cause goes to main unchanged: main sends only a "reopen" join to the server while it holds `closed`.
  const join: ((cause: JoinCause) => Promise<JoinOutcome>) | null = requiresJoin
    ? async (cause: JoinCause): Promise<JoinOutcome> => {
      if (!bridge.connections.join) {
        return { kind: "unreachable", retryAfterMs: null };
      }
      try {
        return await bridge.connections.join({ id: record.id, cause });
      } catch {
        return { kind: "unreachable", retryAfterMs: null };
      }
    }
    : null;

  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    assertContractPath(path);
    const signal = init?.signal;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }

    const relayId = nextRelayId("req");
    const internalController = new AbortController();
    let relayCanceled = false;
    const cancelAndAbort = (): void => {
      if (!relayCanceled) {
        relayCanceled = true;
        void bridge.connections.cancelRelay({ relayId }).catch(() => {});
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
    activeRequestCancels.add(cancelAndAbort);

    let response: Response;
    try {
      response = await fetchImpl(relayPath(record.id, path), {
        ...init,
        headers,
        signal: internalController.signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw signal.reason ?? err;
      }
      if (internalController.signal.aborted) {
        throw internalController.signal.reason ?? err;
      }
      throw new DesktopTransportError("unreachable", "unreachable");
    } finally {
      signal?.removeEventListener("abort", cancelAndAbort);
      activeRequestCancels.delete(cancelAndAbort);
    }

    // Distinguish main-process relay refusal from a real upstream HTTP response.
    const relayErr = parseRelayErrorHeader(response);
    if (relayErr !== null) {
      if (relayErr === "pairing-needed") {
        throw new DesktopTransportError("pairing-needed", relayErr);
      }
      throw new DesktopTransportError("unreachable", relayErr);
    }
    if (response.type === "error") {
      throw new DesktopTransportError("unreachable", "unreachable");
    }

    // Server answered (200, 401, 403, 404, 429, 503, ...): hand Response verbatim to createConnection.
    return response;
  };

  /**
   * Single-shot streaming fetch SSE transport: never reconnects by itself.
   * Buffers early `onopen` / `onerror` until assigned; cancels upstream relay on every exit path.
   */
  const openEvents = (path: string): TransportEventStream => {
    assertContractPath(path);

    let closed = false;
    let opened = false;
    let openDelivered = false;
    let errored = false;
    let errorDelivered = false;

    let onopenHandler: (() => void) | null = null;
    let onerrorHandler: (() => void) | null = null;
    const listenersByEvent = new Map<string, Set<(data: string) => void>>();

    const relayId = nextRelayId("sse");
    const controller = new AbortController();
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let relayCanceled = false;

    const cancelRelayOnce = (): void => {
      if (relayCanceled) return;
      relayCanceled = true;
      void bridge.connections.cancelRelay({ relayId }).catch(() => {});
    };

    const emitOpen = (): void => {
      if (closed || opened) return;
      opened = true;
      if (onopenHandler && !openDelivered) {
        openDelivered = true;
        onopenHandler();
      }
    };

    const emitError = (): void => {
      if (closed || errored) return;
      errored = true;
      if (onerrorHandler && !errorDelivered) {
        errorDelivered = true;
        onerrorHandler();
      }
    };

    const close = (): void => {
      if (closed) return;
      closed = true;
      activeStreamCloses.delete(close);
      listenersByEvent.clear();
      onopenHandler = null;
      onerrorHandler = null;
      cancelRelayOnce();
      const readerToCancel = activeReader;
      activeReader = null;
      if (readerToCancel) {
        void readerToCancel.cancel().catch(() => {});
      }
      if (!controller.signal.aborted) {
        controller.abort();
      }
    };

    activeStreamCloses.add(close);

    void (async () => {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        const response = await fetchImpl(relayPath(record.id, path), {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            [RELAY_REQUEST_ID_HEADER]: relayId,
          },
          signal: controller.signal,
        });

        if (closed) {
          cancelRelayOnce();
          return;
        }

        const relayErr = parseRelayErrorHeader(response);
        if (relayErr !== null || !response.ok || !response.body) {
          cancelRelayOnce();
          emitError();
          return;
        }

        emitOpen();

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
          if (closed) return;
          const set = listenersByEvent.get(name);
          if (!set) return;
          for (const listener of [...set]) {
            if (closed) break;
            listener(payload);
          }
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
        // Stream ended unexpectedly (EOF) without caller calling close(): report error once, never self-reconnect.
        if (!closed) {
          emitError();
        }
      } catch {
        if (!closed) {
          emitError();
        }
      } finally {
        if (activeReader === reader) activeReader = null;
        if (reader) {
          try { await reader.cancel(); } catch { /* ignore */ }
        }
        cancelRelayOnce();
      }
    })();

    return {
      get onopen() {
        return onopenHandler;
      },
      set onopen(fn) {
        onopenHandler = fn;
        if (fn && !closed && opened && !openDelivered) {
          openDelivered = true;
          fn();
        }
      },
      get onerror() {
        return onerrorHandler;
      },
      set onerror(fn) {
        onerrorHandler = fn;
        if (fn && !closed && errored && !errorDelivered) {
          errorDelivered = true;
          fn();
        }
      },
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
  };

  const openSocket = async (
    kind: "terminal" | "chat",
    fields: Readonly<Record<string, string>>,
  ): Promise<OpenedSocket> => {
    const buffered = createBufferedSocketForTransport();
    const opened = await socketTransport.open(record.id, kind, fields, {
      onMessage(data, byteLength) {
        buffered.pushMessage(data, byteLength);
      },
      onClose(code, reason, hadError) {
        activeSocketCloses.delete(closeSocket);
        buffered.pushClose(code, reason, hadError);
      },
    });

    if (!opened.ok) {
      throw new DesktopSocketOpenError(opened.kind, opened.code, opened.message);
    }

    const closeSocket = (): void => {
      activeSocketCloses.delete(closeSocket);
      buffered.socket.close(1001, "transport_disposed");
      opened.handle.dispose();
    };
    activeSocketCloses.add(closeSocket);
    buffered.bindHandle(opened.handle);

    return {
      socket: buffered.socket,
      grant: opened.handle.grant,
    };
  };

  const mediaUrl = (path: string): string => {
    assertContractPath(path);
    return relayPath(record.id, path);
  };

  const cancelAllActive = (): void => {
    for (const cancelReq of [...activeRequestCancels]) cancelReq();
    activeRequestCancels.clear();
    for (const closeStream of [...activeStreamCloses]) closeStream();
    activeStreamCloses.clear();
    for (const closeSock of [...activeSocketCloses]) closeSock();
    activeSocketCloses.clear();
  };

  const win = options.targetWindow !== undefined
    ? options.targetWindow
    : typeof window !== "undefined" ? window : null;
  const onPageHide = (): void => {
    cancelAllActive();
  };
  win?.addEventListener("pagehide", onPageHide);

  return {
    transport: {
      request,
      join,
      openEvents,
      openSocket,
      mediaUrl,
      closedFlag,
    },
    dispose() {
      win?.removeEventListener("pagehide", onPageHide);
      cancelAllActive();
    },
  };
}

/**
 * Connects Desktop wake signals (main `connections.wake` push from `powerMonitor` / managed server
 * recovery + browser `window` `"online"` event) to `ManagedConnection.wake(reason)`.
 */
export function bindDesktopWakeEvents(
  bridge: DesktopBridgeClient,
  getConnections: () => Iterable<ManagedConnection>,
  targetWindow: Pick<Window, "addEventListener" | "removeEventListener"> | null =
    typeof window !== "undefined" ? window : null,
): () => void {
  const unsubBridge = bridge.on.connectionsWake?.((ev) => {
    for (const conn of getConnections()) {
      if (ev.id !== undefined && conn.id !== ev.id) continue;
      conn.wake(ev.reason);
    }
  }) ?? (() => {});

  const onWindowOnline = (): void => {
    for (const conn of getConnections()) {
      conn.wake("online");
    }
  };
  targetWindow?.addEventListener("online", onWindowOnline);

  return () => {
    unsubBridge();
    targetWindow?.removeEventListener("online", onWindowOnline);
  };
}
