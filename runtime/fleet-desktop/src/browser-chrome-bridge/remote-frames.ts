import { randomBytes } from "node:crypto";
import {
  DESKTOP_BROWSER_FRAME_MAX_BYTES,
  REMOTE_FRAME_STREAM_CONTENT_TYPE,
  encodeRemoteBrowserFrame,
  type RemoteBrowserStreamFrameMeta,
} from "@fleet-console/protocol/desktop";

import { CONNECTION_ID_PATTERN } from "../../bridge/index.js";
import type { ChromeRemoteFrameTicket, ChromeSurfaceRef } from "../../bridge/chrome.js";
import { DESKTOP_APP_ORIGIN, isDesktopAppOrigin } from "../app-scheme.js";
import { surfaceRefKey } from "./surface-resolver.js";

/**
 * Main-process remote browser frame hub serving `RemoteFrameStage` over the Desktop app scheme
 * (`fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>&ticket=<ticket>`).
 *
 * Caller authorization:
 * - Electron's `protocol.handle` does not report which `webContents` sent the fetch, and the main
 *   screen document and detached browser window share the same session and `fleet-desktop://app`
 *   origin. To bind every frame stream to an authorized document:
 *   1. The document calls bridge action `chrome.openRemoteFrames({ surface, tabId })`, which runs
 *      through the bridge dispatcher's frame/origin/role checks and `authorizeChromeSurfaceCall`.
 *   2. Main issues a single-use, unguessable, short-lived ticket bound to `(windowId, surface, tabId)`.
 *   3. `handleRequest(request, authorize)` requires BOTH a valid matching ticket (consumed atomically
 *      on first use) AND a mandatory `authorize` callback confirming `windowId` still owns `surface`.
 */

export const CHROME_FRAME_STREAM_PREFIX = "/chrome-frames/";
export const CHROME_FRAME_TAB_HEADER = "X-Fleet-Frame-Tab-Id";

const DEFAULT_TICKET_TTL_MS = 5_000;
const MAX_PENDING_TICKETS = 256;
const DEFAULT_MAX_CACHED_TABS = 4;
const DEFAULT_MAX_CACHED_BYTES = 8 * 1024 * 1024;
const SAFE_SEGMENT_RE = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,128}$/u;
const TICKET_RE = /^[A-Za-z0-9_-]{16,128}$/u;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;

export interface ParsedChromeFrameStreamPath {
  readonly surface: ChromeSurfaceRef;
  readonly tabId: string;
  /** Validated ticket query parameter, or `null` if missing/malformed. */
  readonly ticket: string | null;
}

export interface RemoteFrameInput extends RemoteBrowserStreamFrameMeta {
  readonly jpeg: Uint8Array;
}

export interface RemoteFrameStreamAuthContext {
  readonly surface: ChromeSurfaceRef;
  readonly tabId: string;
  /** Verified windowId bound to the consumed one-time ticket. */
  readonly windowId: string;
}

export type RemoteFrameStreamAuthResult =
  | { readonly ok: true; readonly windowId: string }
  | { readonly ok: false; readonly status: 403 | 404 };

export type RemoteFrameStreamAuthorizer = (
  context: RemoteFrameStreamAuthContext,
) => RemoteFrameStreamAuthResult;

export interface IssueRemoteFrameTicketInput {
  readonly surface: ChromeSurfaceRef;
  readonly tabId: string;
  readonly windowId: string;
}

export interface RemoteFrameHubStats {
  readonly activeStreams: number;
  readonly cachedTabs: number;
  readonly cachedBytes: number;
  readonly pendingTickets: number;
  readonly deliveredFrames: number;
  readonly droppedFrames: number;
}

export interface RemoteFrameHubDeps {
  readonly maxFrameBytes?: number;
  readonly maxCachedTabs?: number;
  readonly maxCachedBytes?: number;
  readonly ticketTtlMs?: number;
  readonly now?: () => number;
  readonly generateTicket?: () => string;
}

export interface RemoteFrameHub {
  /**
   * Issue a single-use, unguessable, short-lived channel key bound to `(windowId, surface, tabId)`.
   * Must only be called after bridge frame + surface authorization (`chrome.openRemoteFrames`).
   */
  issueTicket(input: IssueRemoteFrameTicketInput): ChromeRemoteFrameTicket;
  /**
   * Ingest one decoded JPEG frame from `browser-viewer-stream.ts` for `(surface, tabId)`.
   * Enforces JPEG magic, byte budget, and monotonic `seq`. Returns `true` if accepted.
   */
  pushFrame(surface: ChromeSurfaceRef, tabId: string, frame: RemoteFrameInput): boolean;
  /**
   * Serve `GET fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>&ticket=<ticket>`
   * as an `application/x-fleet-browser-stream` `ReadableStream` response.
   *
   * `authorize` is REQUIRED — there is no unauthenticated fallback path.
   */
  handleRequest(request: Request, authorize: RemoteFrameStreamAuthorizer): Response;
  /** Drop cached frame, revoke pending tickets, and close streams targeting one tab on a surface. */
  clearTab(surface: ChromeSurfaceRef, tabId: string): void;
  /** Drop all cached frames, revoke pending tickets, and close all streams for a surface. */
  clearSurface(surface: ChromeSurfaceRef): void;
  /** Revoke pending tickets and close all active frame streams belonging to a closed/reloaded window. */
  closeWindow(windowId: string): void;
  /** Close every active stream, revoke all tickets, and release all cached JPEG buffers. */
  dispose(): void;
  stats(): RemoteFrameHubStats;
}

function decodeStrictSegment(raw: string): string | null {
  if (!raw || raw.includes("\\") || CONTROL_CHAR_RE.test(raw)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (
    !decoded
    || decoded === "."
    || decoded === ".."
    || decoded.includes("/")
    || decoded.includes("\\")
    || CONTROL_CHAR_RE.test(decoded)
  ) {
    return null;
  }
  return decoded;
}

/**
 * Parse and validate `fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>&ticket=<ticket>`
 * before WHATWG URL normalization can collapse path traversal segments.
 */
export function parseChromeFrameStreamUrl(rawUrl: string): ParsedChromeFrameStreamPath | null {
  if (!isDesktopAppOrigin(rawUrl)) return null;
  const originPrefix = `${DESKTOP_APP_ORIGIN}${CHROME_FRAME_STREAM_PREFIX}`;
  if (rawUrl.slice(0, originPrefix.length).toLowerCase() !== originPrefix) return null;

  const tail = rawUrl.slice(originPrefix.length);
  const hashIdx = tail.indexOf("#");
  const withoutHash = hashIdx >= 0 ? tail.slice(0, hashIdx) : tail;
  const queryIdx = withoutHash.indexOf("?");
  if (queryIdx < 0) return null;

  const pathPart = withoutHash.slice(0, queryIdx);
  const queryPart = withoutHash.slice(queryIdx + 1);
  const segments = pathPart.split("/");
  if (segments.length !== 2) return null;

  const connectionId = decodeStrictSegment(segments[0] ?? "");
  const surfaceId = decodeStrictSegment(segments[1] ?? "");
  if (!connectionId || !CONNECTION_ID_PATTERN.test(connectionId)) return null;
  if (!surfaceId || !SAFE_SEGMENT_RE.test(surfaceId)) return null;

  const params = new URLSearchParams(queryPart);
  const tabId = params.get("tabId");
  if (!tabId || !SAFE_SEGMENT_RE.test(tabId)) return null;

  const rawTicket = params.get("ticket");
  const ticket = rawTicket !== null && TICKET_RE.test(rawTicket) ? rawTicket : null;

  return {
    surface: { connectionId, surfaceId },
    tabId,
    ticket,
  };
}

function emptyErrorResponse(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    },
  });
}

function tabCacheKey(surfaceKey: string, tabId: string): string {
  return `${surfaceKey}\0${tabId}`;
}

interface PendingStreamTicket {
  readonly surfaceKey: string;
  readonly tabId: string;
  readonly windowId: string;
  readonly expiresAt: number;
}

interface ActiveFrameSubscriber {
  readonly id: number;
  readonly windowId: string;
  readonly surfaceKey: string;
  readonly tabId: string;
  readonly streamSlotKey: string;
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  demand: boolean;
  pending: Uint8Array | null;
  closed: boolean;
}

interface CachedLatestFrame {
  readonly surfaceKey: string;
  readonly tabId: string;
  readonly seq: number;
  readonly encoded: Uint8Array;
}

export function createRemoteFrameHub(deps: RemoteFrameHubDeps = {}): RemoteFrameHub {
  const maxFrameBytes = deps.maxFrameBytes ?? DESKTOP_BROWSER_FRAME_MAX_BYTES;
  const maxCachedTabs = Math.max(0, Math.floor(deps.maxCachedTabs ?? DEFAULT_MAX_CACHED_TABS));
  const maxCachedBytes = Math.max(0, Math.floor(deps.maxCachedBytes ?? DEFAULT_MAX_CACHED_BYTES));
  const ticketTtlMs = Math.max(100, deps.ticketTtlMs ?? DEFAULT_TICKET_TTL_MS);
  const now = deps.now ?? (() => Date.now());
  const generateTicket = deps.generateTicket ?? (() => randomBytes(24).toString("base64url"));

  const tickets = new Map<string, PendingStreamTicket>();
  const cachedByTab = new Map<string, CachedLatestFrame>();
  const subscribers = new Set<ActiveFrameSubscriber>();
  /** At most one open stream per (windowId, surfaceKey) — replacing old streams prevents Windows leaks. */
  const activeBySlot = new Map<string, ActiveFrameSubscriber>();

  let nextSubscriberId = 0;
  let cachedBytes = 0;
  let deliveredFrames = 0;
  let droppedFrames = 0;

  const hasLiveConsumersForTab = (surfaceKey: string, tabId: string): boolean => {
    for (const sub of subscribers) {
      if (!sub.closed && sub.surfaceKey === surfaceKey && sub.tabId === tabId) return true;
    }
    return false;
  };

  const hasPendingTicketForTab = (surfaceKey: string, tabId: string): boolean => {
    const current = now();
    for (const entry of tickets.values()) {
      if (current <= entry.expiresAt && entry.surfaceKey === surfaceKey && entry.tabId === tabId) return true;
    }
    return false;
  };

  const deleteCachedTab = (tKey: string): void => {
    const existing = cachedByTab.get(tKey);
    if (!existing) return;
    cachedByTab.delete(tKey);
    cachedBytes = Math.max(0, cachedBytes - existing.encoded.byteLength);
  };

  const evictCacheToBudget = (protectedKey?: string): void => {
    // Pass 1: evict oldest unwatched tabs first. Pass 2: evict oldest remaining tabs if still over cap.
    for (let pass = 0; pass < 2; pass += 1) {
      if (cachedByTab.size <= maxCachedTabs && cachedBytes <= maxCachedBytes) return;
      for (const [key, entry] of [...cachedByTab]) {
        if (cachedByTab.size <= maxCachedTabs && cachedBytes <= maxCachedBytes) return;
        if (key === protectedKey) continue;
        if (pass === 0 && hasLiveConsumersForTab(entry.surfaceKey, entry.tabId)) continue;
        deleteCachedTab(key);
      }
    }
  };

  const putCachedTab = (tKey: string, next: CachedLatestFrame): void => {
    deleteCachedTab(tKey);
    if (maxCachedTabs === 0 || next.encoded.byteLength > maxCachedBytes) {
      evictCacheToBudget();
      return;
    }
    cachedByTab.set(tKey, next);
    cachedBytes += next.encoded.byteLength;
    evictCacheToBudget(tKey);
  };

  const sweepExpiredTickets = (): void => {
    const current = now();
    for (const [token, entry] of [...tickets]) {
      if (current > entry.expiresAt) tickets.delete(token);
    }
  };

  const closeSubscriber = (sub: ActiveFrameSubscriber, preserveCacheForTabKey?: string): void => {
    if (sub.closed) return;
    sub.closed = true;
    sub.pending = null;
    sub.demand = false;
    subscribers.delete(sub);
    if (activeBySlot.get(sub.streamSlotKey) === sub) {
      activeBySlot.delete(sub.streamSlotKey);
    }
    const ctrl = sub.controller;
    sub.controller = null;
    if (ctrl) {
      try {
        ctrl.close();
      } catch {
        /* Stream already closed or cancelled by consumer. */
      }
    }
    const tKey = tabCacheKey(sub.surfaceKey, sub.tabId);
    if (
      tKey !== preserveCacheForTabKey
      && !hasLiveConsumersForTab(sub.surfaceKey, sub.tabId)
      && !hasPendingTicketForTab(sub.surfaceKey, sub.tabId)
    ) {
      deleteCachedTab(tKey);
    }
  };

  const flushSubscriber = (sub: ActiveFrameSubscriber): void => {
    if (sub.closed || !sub.demand || sub.pending === null || !sub.controller) return;
    const chunk = sub.pending;
    sub.pending = null;
    sub.demand = false;
    try {
      sub.controller.enqueue(chunk);
      deliveredFrames += 1;
    } catch {
      closeSubscriber(sub);
    }
  };

  const enqueueToSubscriber = (sub: ActiveFrameSubscriber, encoded: Uint8Array): void => {
    if (sub.closed) return;
    if (sub.pending !== null) {
      droppedFrames += 1;
    }
    sub.pending = encoded;
    if (sub.demand) {
      flushSubscriber(sub);
    }
  };

  return {
    issueTicket(input) {
      if (!SAFE_SEGMENT_RE.test(input.tabId) || !input.windowId) {
        throw new Error("remote_frame_ticket_invalid_input");
      }
      sweepExpiredTickets();
      while (tickets.size >= MAX_PENDING_TICKETS) {
        const oldest = tickets.keys().next().value;
        if (oldest === undefined) break;
        tickets.delete(oldest);
      }
      const ticket = generateTicket();
      if (!TICKET_RE.test(ticket)) {
        throw new Error("remote_frame_ticket_generator_invalid");
      }
      tickets.set(ticket, {
        surfaceKey: surfaceRefKey(input.surface),
        tabId: input.tabId,
        windowId: input.windowId,
        expiresAt: now() + ticketTtlMs,
      });
      return { ticket, expiresInMs: ticketTtlMs };
    },

    pushFrame(surface, tabId, frame) {
      if (!SAFE_SEGMENT_RE.test(tabId)) return false;
      if (!Number.isFinite(frame.seq) || frame.seq <= 0) return false;
      if (
        frame.jpeg.byteLength < 2
        || frame.jpeg.byteLength > maxFrameBytes
        || frame.jpeg[0] !== 0xff
        || frame.jpeg[1] !== 0xd8
      ) {
        return false;
      }

      const sKey = surfaceRefKey(surface);
      const tKey = tabCacheKey(sKey, tabId);
      const prev = cachedByTab.get(tKey);
      if (prev && frame.seq <= prev.seq) {
        return false;
      }

      const encoded = encodeRemoteBrowserFrame(
        {
          seq: frame.seq,
          at: Number.isFinite(frame.at) ? frame.at : now(),
          width: frame.width,
          height: frame.height,
          cssWidth: frame.cssWidth,
          cssHeight: frame.cssHeight,
        },
        frame.jpeg,
      );

      putCachedTab(tKey, { surfaceKey: sKey, tabId, seq: frame.seq, encoded });
      for (const sub of [...subscribers]) {
        if (sub.surfaceKey === sKey && sub.tabId === tabId) {
          enqueueToSubscriber(sub, encoded);
        }
      }
      return true;
    },

    handleRequest(request, authorize) {
      if (typeof authorize !== "function") {
        return emptyErrorResponse(403, "Forbidden");
      }
      if (request.method.toUpperCase() !== "GET") {
        return emptyErrorResponse(405, "Method Not Allowed");
      }
      const parsed = parseChromeFrameStreamUrl(request.url);
      if (!parsed) {
        return emptyErrorResponse(400, "Bad Request");
      }
      if (parsed.ticket === null) {
        return emptyErrorResponse(403, "Forbidden");
      }

      sweepExpiredTickets();
      const entry = tickets.get(parsed.ticket);
      if (!entry) {
        return emptyErrorResponse(403, "Forbidden");
      }
      // Single-use: consume immediately before checking bindings or opening the stream.
      tickets.delete(parsed.ticket);

      const sKey = surfaceRefKey(parsed.surface);
      if (now() > entry.expiresAt || entry.surfaceKey !== sKey || entry.tabId !== parsed.tabId) {
        return emptyErrorResponse(403, "Forbidden");
      }

      const verdict = authorize({
        surface: parsed.surface,
        tabId: parsed.tabId,
        windowId: entry.windowId,
      });
      if (!verdict.ok) {
        return emptyErrorResponse(verdict.status, verdict.status === 403 ? "Forbidden" : "Not Found");
      }
      if (verdict.windowId !== entry.windowId) {
        return emptyErrorResponse(403, "Forbidden");
      }

      const tKey = tabCacheKey(sKey, parsed.tabId);
      const streamSlotKey = `${entry.windowId}\0${sKey}`;
      const existing = activeBySlot.get(streamSlotKey);
      if (existing) {
        closeSubscriber(existing, tKey);
      }

      const cached = cachedByTab.get(tKey);
      if (cached) {
        // Refresh LRU recency on active stream attachment.
        cachedByTab.delete(tKey);
        cachedByTab.set(tKey, cached);
      }
      const sub: ActiveFrameSubscriber = {
        id: ++nextSubscriberId,
        windowId: entry.windowId,
        surfaceKey: sKey,
        tabId: parsed.tabId,
        streamSlotKey,
        controller: null,
        demand: false,
        pending: cached ? cached.encoded : null,
        closed: false,
      };
      subscribers.add(sub);
      activeBySlot.set(streamSlotKey, sub);

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sub.controller = controller;
        },
        pull() {
          if (sub.closed) return;
          sub.demand = true;
          flushSubscriber(sub);
        },
        cancel() {
          closeSubscriber(sub);
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": REMOTE_FRAME_STREAM_CONTENT_TYPE,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": "sandbox; default-src 'none'",
          [CHROME_FRAME_TAB_HEADER]: parsed.tabId,
        },
      });
    },

    clearTab(surface, tabId) {
      const sKey = surfaceRefKey(surface);
      deleteCachedTab(tabCacheKey(sKey, tabId));
      for (const [token, entry] of [...tickets]) {
        if (entry.surfaceKey === sKey && entry.tabId === tabId) tickets.delete(token);
      }
      for (const sub of [...subscribers]) {
        if (sub.surfaceKey === sKey && sub.tabId === tabId) {
          closeSubscriber(sub);
        }
      }
    },

    clearSurface(surface) {
      const sKey = surfaceRefKey(surface);
      for (const [key, entry] of [...cachedByTab]) {
        if (entry.surfaceKey === sKey) deleteCachedTab(key);
      }
      for (const [token, entry] of [...tickets]) {
        if (entry.surfaceKey === sKey) tickets.delete(token);
      }
      for (const sub of [...subscribers]) {
        if (sub.surfaceKey === sKey) {
          closeSubscriber(sub);
        }
      }
    },

    closeWindow(windowId) {
      for (const [token, entry] of [...tickets]) {
        if (entry.windowId === windowId) tickets.delete(token);
      }
      for (const sub of [...subscribers]) {
        if (sub.windowId === windowId) {
          closeSubscriber(sub);
        }
      }
    },

    dispose() {
      tickets.clear();
      for (const sub of [...subscribers]) {
        closeSubscriber(sub);
      }
      cachedByTab.clear();
      cachedBytes = 0;
    },

    stats() {
      sweepExpiredTickets();
      return {
        activeStreams: subscribers.size,
        cachedTabs: cachedByTab.size,
        cachedBytes,
        pendingTickets: tickets.size,
        deliveredFrames,
        droppedFrames,
      };
    },
  };
}
