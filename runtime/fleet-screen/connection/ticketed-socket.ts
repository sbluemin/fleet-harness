// Shared ticket-then-socket helper for runtimes whose document opens sockets directly (web and Mobile).
// Desktop does not use this module: its tickets and socket URLs never leave the main process.
// Implements docs/arch-transition-contract.md section 7.2 and section 6.1 pre-handler buffering.
import { EVENTS_TICKET_PATH } from "@fleet-console/protocol/foundation/events/contract";
import { REMOTE_STREAM_VIEWER_TICKET_PATH } from "@fleet-console/protocol/foundation/remote-stream/contract";
import type { OpenedSocket, SocketKind, SocketLike, SocketOpenError } from "../slots/index.js";
import { createSocketOpenError } from "./create-connection.js";

const CHAT_TICKET_PATH = "/api/v1/agent/ticket";

/** Minimal browser `WebSocket` surface used by `openTicketedSocket`. */
export interface RawSocket {
  binaryType: string;
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

/** Runtime-supplied ticket HTTP call and socket constructor for `openTicketedSocket`. */
export interface TicketedSocketDeps {
  /** Send the ticket POST to a contract path with its JSON body and return the server's answer as-is. */
  requestTicket(path: string, body: Readonly<Record<string, string>>): Promise<Response>;
  /**
   * Open a socket using the issued ticket; URL assembly belongs to the runtime.
   * May return a connecting `RawSocket` synchronously (so upgrade and pre-handler buffering are wired
   * immediately on `onopen`) or resolve with an already-opened `RawSocket`. Rejects on upgrade failure.
   */
  openWithTicket(ticket: string): RawSocket | Promise<RawSocket>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSocketOpenError(error: unknown): error is SocketOpenError {
  return isRecord(error)
    && (error.kind === "refused" || error.kind === "unreachable" || error.kind === "unavailable")
    && (typeof error.code === "string" || error.code === null);
}

async function readClonedJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.clone().json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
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
 * Wraps an open `RawSocket` so frames and a close arriving before the screen assigns `onmessage` and
 * `onclose` are kept and delivered in order once handlers are attached (section 6.1).
 */
export function bufferRawSocket(raw: RawSocket): SocketLike {
  let onmessageHandler: SocketLike["onmessage"] = null;
  let oncloseHandler: SocketLike["onclose"] = null;
  let onerrorHandler: SocketLike["onerror"] = null;

  const pendingMessages: Array<{ readonly data: string | ArrayBuffer }> = [];
  let pendingClose: { readonly code: number; readonly reason: string } | null = null;
  let pendingError = false;
  let closeDelivered = false;
  let closeFallbackScheduled = false;
  let closedLocally = false;

  const detachRaw = (): void => {
    raw.onopen = null;
    raw.onmessage = null;
    raw.onerror = null;
    raw.onclose = null;
  };

  const deliverPendingCloseIfReady = (): void => {
    if (closeDelivered || pendingClose === null || oncloseHandler === null) return;
    if (pendingMessages.length > 0) {
      // Yield a microtask when `onclose` is set before `onmessage` so buffered frames drain first.
      if (!closeFallbackScheduled) {
        closeFallbackScheduled = true;
        queueMicrotask(() => {
          closeFallbackScheduled = false;
          if (!closeDelivered && pendingClose !== null && oncloseHandler !== null && onmessageHandler === null) {
            const event = pendingClose;
            pendingClose = null;
            pendingMessages.length = 0;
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

  raw.onmessage = (event) => {
    if (closedLocally && onmessageHandler === null) return;
    const data = normalizeSocketData(event.data);
    if (data === null) return;
    if (onmessageHandler !== null) {
      onmessageHandler({ data });
    } else {
      pendingMessages.push({ data });
    }
  };

  raw.onerror = () => {
    if (onerrorHandler !== null) {
      onerrorHandler();
    } else if (!closedLocally) {
      pendingError = true;
    }
  };

  raw.onclose = (event) => {
    detachRaw();
    const code = typeof event.code === "number" ? event.code : 1006;
    const reason = typeof event.reason === "string" ? event.reason : "";
    if (closeDelivered) {
      pendingMessages.length = 0;
      return;
    }
    if (closedLocally && oncloseHandler === null) {
      pendingMessages.length = 0;
      pendingClose = null;
      pendingError = false;
      closeDelivered = true;
      onmessageHandler = null;
      onerrorHandler = null;
      return;
    }
    if (oncloseHandler !== null && pendingMessages.length === 0) {
      closeDelivered = true;
      oncloseHandler({ code, reason });
    } else {
      pendingClose = { code, reason };
      deliverPendingCloseIfReady();
    }
  };

  return {
    send(data) {
      raw.send(data);
    },
    close(code?: number, reason?: string) {
      closedLocally = true;
      if (onmessageHandler === null) {
        pendingMessages.length = 0;
      }
      if (onmessageHandler === null && oncloseHandler === null) {
        pendingClose = null;
        pendingError = false;
        closeDelivered = true;
        onerrorHandler = null;
        detachRaw();
      }
      raw.close(code, reason);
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
      return raw.readyState as 0 | 1 | 2 | 3;
    },
  };
}

function awaitOpenAndBuffer(raw: RawSocket): Promise<SocketLike> {
  raw.binaryType = "arraybuffer";
  if (raw.readyState === 1) {
    raw.onopen = null;
    return Promise.resolve(bufferRawSocket(raw));
  }
  if (raw.readyState >= 2) {
    return Promise.reject(createSocketOpenError("unreachable", null));
  }
  return new Promise<SocketLike>((resolve, reject) => {
    let settled = false;

    raw.onopen = () => {
      if (settled) return;
      settled = true;
      raw.onopen = null;
      // Install buffering synchronously inside `onopen` before resolving so early frames are never lost.
      resolve(bufferRawSocket(raw));
    };

    const failUpgrade = (): void => {
      if (settled) return;
      settled = true;
      raw.onopen = null;
      raw.onerror = null;
      raw.onclose = null;
      reject(createSocketOpenError("unreachable", null));
    };

    raw.onerror = failUpgrade;
    raw.onclose = failUpgrade;
  });
}

/**
 * Request a single-use ticket, open the socket, strip `ticket`/`ttlMs` from `grant`, and buffer
 * pre-handler frames and close events (contract section 7.2).
 *
 * A 401 on the ticket request rejects with `SocketOpenError { kind: "unreachable", code: "unauthorized" }`
 * so `createConnection` performs its contract check and single rejoin+retry.
 */
export async function openTicketedSocket(
  deps: TicketedSocketDeps,
  kind: SocketKind,
  fields: Readonly<Record<string, string>>,
): Promise<OpenedSocket> {
  const ticketPath = kind === "remote-stream"
    ? REMOTE_STREAM_VIEWER_TICKET_PATH
    : kind === "events"
      ? EVENTS_TICKET_PATH
      : CHAT_TICKET_PATH;
  const body: Readonly<Record<string, string>> = kind === "chat"
    ? { ...fields, channel: "chat" }
    : kind === "events"
      ? {}
      : { ...fields };

  let response: Response;
  try {
    response = await deps.requestTicket(ticketPath, body);
  } catch (error) {
    throw isSocketOpenError(error) ? error : createSocketOpenError("unreachable", null);
  }

  if (!response.ok) {
    const errorPayload = await readClonedJson(response);
    const errorCode = typeof errorPayload?.error === "string" && errorPayload.error.length > 0
      ? errorPayload.error
      : `http_${response.status}`;
    // Ticket 401 signals `createConnection` to check contract and attempt one rejoin (section 7.2).
    if (response.status === 401) {
      throw createSocketOpenError("unreachable", "unauthorized");
    }
    if (response.status === 503 || response.status === 429) {
      throw createSocketOpenError("unreachable", errorCode);
    }
    throw createSocketOpenError("refused", errorCode);
  }

  const payload = await readClonedJson(response);
  if (payload === null || typeof payload.ticket !== "string" || payload.ticket.length === 0) {
    throw createSocketOpenError("unreachable", "invalid_ticket");
  }

  const grant: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === "ticket" || key === "ttlMs") continue;
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
      grant[key] = value;
    }
  }

  let raw: RawSocket;
  try {
    raw = await deps.openWithTicket(payload.ticket);
  } catch (error) {
    throw isSocketOpenError(error) ? error : createSocketOpenError("unreachable", null);
  }

  const socket = await awaitOpenAndBuffer(raw);
  return { socket, grant };
}
