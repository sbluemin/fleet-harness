import { EVENTS_WS_PATH } from "@fleet-console/protocol/foundation/events/contract";
import { machinePath } from "@fleet-console/protocol/remote/machines";
import { REMOTE_STREAM_VIEWER_WS_PATH } from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  createSocketOpenError,
  createTransportError,
  openTicketedSocket,
  type ClosedFlag,
  type ConnectionTransport,
  type JoinCause,
  type JoinOutcome,
  type RawSocket,
} from "@fleet-console/screen/connection";
import type { OpenedSocket, ServerAddResult, ServerManagement, SocketKind } from "@fleet-console/screen/slots";
import { type MobileBridgeWindow, readEventDetail } from "./bridge.js";

export { createSocketOpenError, createTransportError };

const GATEWAY_ERROR_HEADER = "X-Fleet-Gateway-Error";
const AGENT_WS_PATH = "/api/v1/agent/ws";
const PAIRING_NEEDED_GW_ERRORS = new Set(["pin_mismatch", "unpaired"]);
const PAIRING_NEEDED_JOIN_REASONS = new Set(["unauthorized", "host_mismatch", "pin_mismatch"]);

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { name?: unknown }).name === "AbortError";
}

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function isContractApiPath(path: string): boolean {
  return typeof path === "string" && path.startsWith("/api/v1/");
}

function relayPrefixFor(serverId: string): string {
  return `/s/${encodeURIComponent(serverId)}`;
}

/**
 * Two low-level mobile socket primitives passed into the shared
 * `openTicketedSocket(deps, kind, fields)` helper from `@fleet-console/screen/connection`.
 *
 * Mobile deliberately does NOT duplicate contract §7.2 ticket paths or refusal tables here.
 */
export interface MobileSocketPrimitives {
  /**
   * Send a ticket POST request through this server's relay prefix.
   * Translates gateway-level failures (`pin_mismatch`/`unpaired` -> `unreachable` with code `"unauthorized"`,
   * `busy` -> `unreachable` with code `"busy"`, other gateway/network failures -> `unreachable` with code `null`),
   * while returning server HTTP responses (including 401/403) untouched for the shared ticket helper.
   */
  requestTicket(path: string, body: unknown, signal?: AbortSignal): Promise<Response>;
  /** Build the app-origin `wss://<host>/s/<id><wsPath>` URL for this server. */
  webSocketUrl(wsPath: string): string;
  /** Open a raw WebSocket against `wss://<host>/s/<id><wsPath>`. */
  openWebSocket(wsPath: string): RawSocket;
}

export interface MobileServerTransport extends ConnectionTransport {
  readonly serverId: string;
  /** Mobile always supplies `join` (there is no home server). */
  readonly join: (cause: JoinCause) => Promise<JoinOutcome>;
  readonly socketPrimitives: MobileSocketPrimitives;
  /** Sync local mirror of the native closed flag (never sends a request back to native). */
  syncClosedFromNative(closed: boolean): void;
}

export interface CreateMobileServerTransportOptions {
  readonly serverId: string;
  readonly initiallyClosed: boolean;
  readonly fetch?: typeof globalThis.fetch;
  readonly locationHost?: () => string;
  readonly createWebSocket?: (url: string) => RawSocket;
  /** Optional test override for `ConnectionTransport.openSocket`; defaults to shared `openTicketedSocket`. */
  readonly openSocket?: (
    primitives: MobileSocketPrimitives,
    kind: SocketKind,
    fields: Readonly<Record<string, string>>,
  ) => Promise<OpenedSocket>;
}

/**
 * Mobile `ConnectionTransport` lower layer for a single server id (mobile-internal-spec v1.1 §5.1).
 *
 * Does NOT implement connection state transitions, automatic reconnect, or 401 retry loops —
 * those live exclusively in `@fleet-console/screen/connection`'s shared `createConnection`.
 */
export function createMobileServerTransport(
  options: CreateMobileServerTransportOptions,
): MobileServerTransport {
  const { serverId } = options;
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  const encodedId = encodeURIComponent(serverId);
  const relayPrefix = relayPrefixFor(serverId);
  const resolveHost =
    options.locationHost ??
    (() => (typeof location !== "undefined" ? location.host : ""));
  const createWebSocketFn =
    options.createWebSocket ?? ((url: string) => new globalThis.WebSocket(url) as unknown as RawSocket);

  let localClosed = Boolean(options.initiallyClosed);

  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    if (!isContractApiPath(path)) {
      throw createTransportError("unreachable", "Invalid contract API path");
    }
    if (init?.signal?.aborted) {
      throw init.signal.reason ?? createAbortError();
    }

    let response: Response;
    try {
      response = await fetchFn(`${relayPrefix}${path}`, init);
    } catch (err) {
      // Contract / transport.ts: caller-initiated aborts reject with the abort error as-is.
      if (init?.signal?.aborted || isAbortError(err)) {
        throw err;
      }
      throw createTransportError("unreachable", "Relay request failed to reach gateway");
    }

    const gwError = response.headers.get(GATEWAY_ERROR_HEADER);
    if (gwError) {
      if (PAIRING_NEEDED_GW_ERRORS.has(gwError)) {
        throw createTransportError("pairing-needed", `Gateway refused relay (${gwError})`);
      }
      throw createTransportError("unreachable", `Gateway relay error (${gwError})`);
    }

    // Any server answer (including 401/403/404/5xx) resolves untouched as a Response.
    return response;
  };

  /**
   * Routes strictly by `cause` alone (spec §5.1 / Contract v0.35):
   * - `"reopen"` -> `POST /app/v1/servers/<id>/reopen`
   * - `"open"` | `"session-lost"` -> `POST /app/v1/servers/<id>/attach`
   * Never alters the route based on local `closed` state.
   */
  const join = async (cause: JoinCause): Promise<JoinOutcome> => {
    const endpoint =
      cause === "reopen"
        ? `/app/v1/servers/${encodedId}/reopen`
        : `/app/v1/servers/${encodedId}/attach`;

    let response: Response;
    try {
      response = await fetchFn(endpoint, { method: "POST" });
    } catch {
      return { kind: "unreachable", retryAfterMs: null };
    }

    const gwError = response.headers.get(GATEWAY_ERROR_HEADER);
    if (gwError) {
      if (PAIRING_NEEDED_GW_ERRORS.has(gwError)) {
        return { kind: "pairing-needed" };
      }
      return { kind: "unreachable", retryAfterMs: null };
    }

    if (response.status !== 200) {
      return { kind: "unreachable", retryAfterMs: null };
    }

    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      return { kind: "unreachable", retryAfterMs: null };
    }

    const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    if (!body) {
      return { kind: "unreachable", retryAfterMs: null };
    }

    if (body.ok === true) {
      // Spec §5.1 (Commodore rule): 204/bodyless join carries `access: null`; NEVER default null to "full".
      const access =
        body.access === "full" || body.access === "monitoring" ? body.access : null;
      if (cause === "reopen") {
        localClosed = false;
      }
      return { kind: "joined", access };
    }

    const serverReason =
      typeof body.serverReason === "string" && body.serverReason.trim().length > 0
        ? body.serverReason.trim()
        : null;
    const reason = typeof body.reason === "string" ? body.reason : "";

    if (serverReason !== null) {
      return { kind: "ended", reason: serverReason };
    }
    if (reason === "closed") {
      return { kind: "ended", reason: "closed" };
    }
    if (PAIRING_NEEDED_JOIN_REASONS.has(reason)) {
      return { kind: "pairing-needed" };
    }

    const retryAfterMs =
      typeof body.retryAfterSeconds === "number" &&
      Number.isFinite(body.retryAfterSeconds) &&
      body.retryAfterSeconds >= 0
        ? Math.round(body.retryAfterSeconds * 1000)
        : null;
    return { kind: "unreachable", retryAfterMs };
  };

  const mediaUrl = (path: string): string => {
    const normalized = path.startsWith("/") ? path : `/${path}`;
    return `${relayPrefix}${normalized}`;
  };

  const closedFlag: ClosedFlag = {
    get(): boolean {
      return localClosed;
    },
    set(closed: boolean): void {
      localClosed = Boolean(closed);
      if (closed) {
        // Spec §4.3 / §5.1: only `set(true)` notifies native (`POST /app/v1/servers/<id>/close`).
        // `set(false)` is advisory only — native lifts `closed` solely on a successful `reopen` join.
        try {
          void Promise.resolve(
            fetchFn(`/app/v1/servers/${encodedId}/close`, { method: "POST" }),
          ).catch(() => undefined);
        } catch {
          // Best-effort persistence notification.
        }
      }
    },
  };

  const socketPrimitives: MobileSocketPrimitives = {
    async requestTicket(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
      if (!isContractApiPath(path)) {
        throw createSocketOpenError("unreachable", null, "Invalid ticket path");
      }
      let response: Response;
      try {
        response = await fetchFn(`${relayPrefix}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body ?? {}),
          ...(signal ? { signal } : {}),
        });
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) {
          throw err;
        }
        throw createSocketOpenError("unreachable", null, "Ticket request failed");
      }

      const gwError = response.headers.get(GATEWAY_ERROR_HEADER);
      if (gwError) {
        // transport.ts: pin_mismatch / unpaired ticket refusals report unreachable with code "unauthorized"
        // so the shared connection follows up with one contract request and transitions to unauthorized.
        if (PAIRING_NEEDED_GW_ERRORS.has(gwError)) {
          throw createSocketOpenError("unreachable", "unauthorized", `Gateway refused ticket (${gwError})`);
        }
        if (gwError === "busy") {
          throw createSocketOpenError("unreachable", "busy", "Gateway relay limit reached");
        }
        throw createSocketOpenError("unreachable", null, `Gateway ticket error (${gwError})`);
      }

      return response;
    },

    webSocketUrl(wsPath: string): string {
      const host = resolveHost();
      if (!host) {
        throw createSocketOpenError("unreachable", null, "Missing app origin host for WebSocket");
      }
      const normalized = wsPath.startsWith("/") ? wsPath : `/${wsPath}`;
      return `wss://${host}${relayPrefix}${normalized}`;
    },

    openWebSocket(wsPath: string): RawSocket {
      return createWebSocketFn(socketPrimitives.webSocketUrl(wsPath));
    },
  };

  const openSocket: ConnectionTransport["openSocket"] = (kind, fields, machine) => {
    if (options.openSocket) {
      return options.openSocket(socketPrimitives, kind, fields);
    }
    const wsPath = kind === "remote-stream"
      ? REMOTE_STREAM_VIEWER_WS_PATH
      : kind === "events"
        ? EVENTS_WS_PATH
        : AGENT_WS_PATH;
    const at = (path: string): string => machine === undefined ? path : machinePath(machine, path);
    return openTicketedSocket(
      {
        requestTicket: (ticketPath, body) => socketPrimitives.requestTicket(at(ticketPath), body),
        openWithTicket: (ticket) =>
          socketPrimitives.openWebSocket(`${at(wsPath)}?ticket=${encodeURIComponent(ticket)}`),
      },
      kind,
      fields,
    );
  };

  return {
    serverId,
    request,
    join,
    openSocket,
    mediaUrl,
    closedFlag,
    socketPrimitives,
    syncClosedFromNative(closed: boolean): void {
      localClosed = Boolean(closed);
    },
  };
}

const RETRY_AFTER_ADD_REASONS = new Set<string>(["too_many_attempts", "busy"]);

/**
 * Convert native `retryAfterSeconds` to contract `retryAfterMs` only for rate-limit / busy
 * server-add failures (`too_many_attempts`, `busy`; contract v0.45 §6 `ServerAddResult`).
 */
export function extractAddRetryAfterMs(reason: string, retryAfterSeconds: unknown): number | undefined {
  if (!RETRY_AFTER_ADD_REASONS.has(reason)) return undefined;
  if (typeof retryAfterSeconds !== "number" || !Number.isFinite(retryAfterSeconds) || retryAfterSeconds < 0) {
    return undefined;
  }
  return Math.round(retryAfterSeconds * 1_000);
}

export interface CreateMobileServerManagementOptions {
  readonly win?: MobileBridgeWindow;
  readonly fetch?: typeof globalThis.fetch;
  readonly onServerAdded?: (id: string) => void;
  readonly onServerForgotten?: (id: string) => void;
  /** External server-add subscription (`fleet-mobile-link-result` → `ServerAddResult`, contract v0.45). */
  readonly onExternalAdd?: ((listener: (result: ServerAddResult) => void) => () => void) | null;
}

export interface MobileServerManagementBundle {
  readonly manage: ServerManagement;
  dispose(): void;
}

interface PendingScanEntry {
  readonly settle: (value: string | null) => void;
  polling: boolean;
  dirty: boolean;
}

/**
 * Control-path client implementing `ServerManagement` over `/app/v1/` (mobile-internal-spec v1.1 §4.3).
 */
export function createMobileServerManagement(
  options: CreateMobileServerManagementOptions = {},
): MobileServerManagementBundle {
  const win = options.win ?? (typeof window !== "undefined" ? (window as unknown as MobileBridgeWindow) : undefined);
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  const pendingScans = new Map<string, PendingScanEntry>();
  let disposed = false;

  const tryFetchScanResult = async (requestId: string): Promise<void> => {
    const entry = pendingScans.get(requestId);
    if (!entry) return;
    if (entry.polling) {
      entry.dirty = true;
      return;
    }
    entry.polling = true;
    try {
      while (!disposed && pendingScans.get(requestId) === entry) {
        entry.dirty = false;
        let res: Response;
        try {
          res = await fetchFn(`/app/v1/scan/${encodeURIComponent(requestId)}`, { method: "GET" });
        } catch {
          if (pendingScans.delete(requestId)) entry.settle(null);
          return;
        }
        if (res.status === 204) {
          // Still pending; if another `fleet-mobile-call` arrived while GET was in flight, check once more.
          if (entry.dirty) continue;
          return;
        }
        if (pendingScans.get(requestId) !== entry) return;
        pendingScans.delete(requestId);
        if (res.status !== 200) {
          entry.settle(null);
          return;
        }
        const raw: unknown = await res.json().catch(() => null);
        const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
        const link = typeof obj?.accessLink === "string" && obj.accessLink.length > 0 ? obj.accessLink : null;
        entry.settle(link);
        return;
      }
    } finally {
      entry.polling = false;
    }
  };

  const onMobileCall = (event: Event): void => {
    const detail = readEventDetail(event);
    if (!detail || typeof detail !== "object") return;
    const requestId = (detail as Record<string, unknown>).request;
    if (typeof requestId !== "string" || !pendingScans.has(requestId)) return;
    void tryFetchScanResult(requestId);
  };

  win?.addEventListener("fleet-mobile-call", onMobileCall);

  const manage: ServerManagement = {
    async add(accessLink: string): Promise<ServerAddResult> {
      let res: Response;
      try {
        res = await fetchFn("/app/v1/servers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accessLink }),
        });
      } catch {
        return { ok: false, reason: "unreachable" };
      }

      const raw: unknown = await res.json().catch(() => null);
      const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      if (res.status === 200 && body?.ok === true && typeof body.id === "string" && body.id.length > 0) {
        options.onServerAdded?.(body.id);
        return { ok: true, id: body.id };
      }
      const reason =
        typeof body?.reason === "string" && body.reason.length > 0
          ? body.reason
          : "unreachable";
      const retryAfterMs = extractAddRetryAfterMs(reason, body?.retryAfterSeconds);
      return retryAfterMs !== undefined ? { ok: false, reason, retryAfterMs } : { ok: false, reason };
    },

    onExternalAdd: options.onExternalAdd ?? null,

    async forget(id: string): Promise<void> {
      const res = await fetchFn(`/app/v1/servers/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok && res.status !== 204) {
        throw new Error(`Failed to forget server (${res.status})`);
      }
      options.onServerForgotten?.(id);
    },

    async rename(id: string, label: string): Promise<void> {
      const res = await fetchFn(`/app/v1/servers/${encodeURIComponent(id)}/label`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
      });
      if (!res.ok && res.status !== 204) {
        throw new Error(`Failed to rename server (${res.status})`);
      }
    },

    async scanAccessLink(image?: File): Promise<string | null> {
      if (disposed) return null;
      if (image) {
        const { default: decode } = await import("jsqr");
        const bitmap = await createImageBitmap(image);
        try {
          const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(bitmap.width * scale);
          canvas.height = Math.round(bitmap.height * scale);
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("QR image unavailable");
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const result = decode(pixels.data, pixels.width, pixels.height);
          if (!result) throw new Error("Unreadable QR");
          return disposed ? null : result.data;
        } finally {
          bitmap.close();
        }
      }
      let res: Response;
      try {
        res = await fetchFn("/app/v1/scan", { method: "POST" });
      } catch {
        return null;
      }
      if (res.status !== 202 && res.status !== 200) {
        return null;
      }
      const raw: unknown = await res.json().catch(() => null);
      const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      const requestId = typeof obj?.request === "string" && obj.request.length > 0 ? obj.request : null;
      if (!requestId) return null;

      return await new Promise<string | null>((resolve) => {
        if (disposed) {
          resolve(null);
          return;
        }
        pendingScans.set(requestId, { settle: resolve, polling: false, dirty: false });
        // Poll once immediately in case `fleet-mobile-call` arrived before `pendingScans.set` ran.
        void tryFetchScanResult(requestId);
      });
    },
  };

  return {
    manage,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      win?.removeEventListener("fleet-mobile-call", onMobileCall);
      for (const entry of pendingScans.values()) {
        entry.settle(null);
      }
      pendingScans.clear();
    },
  };
}
