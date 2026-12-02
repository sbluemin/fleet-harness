import {
  DESKTOP_BROWSER_FRAME_MAX_BYTES,
  REMOTE_FRAME_STREAM_CONTENT_TYPE,
  encodeRemoteBrowserFrame,
  type RemoteBrowserStreamFrameMeta,
} from "@fleet-console/protocol/desktop";

import { CONNECTION_ID_PATTERN } from "../../bridge/index.js";
import type { ChromeSurfaceRef } from "../../bridge/chrome.js";
import { DESKTOP_APP_ORIGIN, isDesktopAppOrigin } from "../app-scheme.js";
import { surfaceRefKey } from "./surface-resolver.js";

/**
 * Main-process remote browser frame hub serving `RemoteFrameStage` over the Desktop app scheme
 * (`fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>`).
 *
 * Transport choice (app-scheme binary `ReadableStream` vs bridge IPC push):
 * - Reuses `application/x-fleet-browser-stream` (`FBF1`) binary framing without Base64 or V8
 *   structured-clone IPC overhead on `fleet-desktop:event`, preventing head-of-line blocking of
 *   `chrome.snapshot` and terminal `socketMessage` at 30fps `high` (~9 MB/s).
 * - Uses native `ReadableStream` `pull()` backpressure with a 1-frame latest-only slot (`O(1)`
 *   memory), dropping superseded frames automatically without per-frame IPC ACK round-trips.
 * - Keeps upstream HTTP/1.1 connections inside `browser-viewer-stream.ts` (separate shell session,
 *   legacy 404/405 long-poll fallback, `unwatch` POST, outside the 6-slot `/s/` relay pool).
 * - Mitigates the Windows `protocol.handle` `request.signal` non-abort behavior by replacing any
 *   existing stream controller for the same `(windowId, surface)` on new open and closing controllers
 *   immediately on `clearSurface`, `closeWindow`, or `dispose`.
 */

export const CHROME_FRAME_STREAM_PREFIX = "/chrome-frames/";
export const CHROME_FRAME_TAB_HEADER = "X-Fleet-Frame-Tab-Id";

const SAFE_SEGMENT_RE = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,128}$/u;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;

export interface ParsedChromeFrameStreamPath {
  readonly surface: ChromeSurfaceRef;
  readonly tabId: string;
}

export interface RemoteFrameInput extends RemoteBrowserStreamFrameMeta {
  readonly jpeg: Uint8Array;
}

export type RemoteFrameStreamAuthResult =
  | { readonly ok: true; readonly windowId: string }
  | { readonly ok: false; readonly status: 403 | 404 };

export type RemoteFrameStreamAuthorizer = (
  target: ParsedChromeFrameStreamPath,
) => RemoteFrameStreamAuthResult;

export interface RemoteFrameHubStats {
  readonly activeStreams: number;
  readonly cachedTabs: number;
  readonly deliveredFrames: number;
  readonly droppedFrames: number;
}

export interface RemoteFrameHubDeps {
  readonly maxFrameBytes?: number;
}

export interface RemoteFrameHub {
  /**
   * Ingest one decoded JPEG frame from `browser-viewer-stream.ts` for `(surface, tabId)`.
   * Enforces JPEG magic, byte budget, and monotonic `seq`. Returns `true` if accepted.
   */
  pushFrame(surface: ChromeSurfaceRef, tabId: string, frame: RemoteFrameInput): boolean;
  /**
   * Serve `GET fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>`
   * as an `application/x-fleet-browser-stream` `ReadableStream` response.
   * Plugs directly into `src/app-scheme.ts`'s `protocol.handle`.
   */
  handleRequest(request: Request, authorize?: RemoteFrameStreamAuthorizer): Response;
  /** Drop cached frame & close streams targeting one tab on a surface. */
  clearTab(surface: ChromeSurfaceRef, tabId: string): void;
  /** Drop all cached frames & close all streams for a surface (e.g. detach, close, unwatch). */
  clearSurface(surface: ChromeSurfaceRef): void;
  /** Close all active frame streams belonging to a closed/reloaded window. */
  closeWindow(windowId: string): void;
  /** Close every active stream and release all cached JPEG buffers. */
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
 * Parse and validate `fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>`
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

  return {
    surface: { connectionId, surfaceId },
    tabId,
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
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}

function tabCacheKey(surfaceKey: string, tabId: string): string {
  return `${surfaceKey}\0${tabId}`;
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
  const cachedByTab = new Map<string, CachedLatestFrame>();
  const subscribers = new Set<ActiveFrameSubscriber>();
  /** At most one open stream per (windowId, surfaceKey) — replacing old streams prevents Windows leaks. */
  const activeBySlot = new Map<string, ActiveFrameSubscriber>();

  let nextSubscriberId = 0;
  let deliveredFrames = 0;
  let droppedFrames = 0;

  const closeSubscriber = (sub: ActiveFrameSubscriber): void => {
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
          at: Number.isFinite(frame.at) ? frame.at : Date.now(),
          width: frame.width,
          height: frame.height,
          cssWidth: frame.cssWidth,
          cssHeight: frame.cssHeight,
        },
        frame.jpeg,
      );

      cachedByTab.set(tKey, { surfaceKey: sKey, tabId, seq: frame.seq, encoded });
      for (const sub of [...subscribers]) {
        if (sub.surfaceKey === sKey && sub.tabId === tabId) {
          enqueueToSubscriber(sub, encoded);
        }
      }
      return true;
    },

    handleRequest(request, authorize) {
      if (request.method.toUpperCase() !== "GET") {
        return emptyErrorResponse(405, "Method Not Allowed");
      }
      const parsed = parseChromeFrameStreamUrl(request.url);
      if (!parsed) {
        return emptyErrorResponse(400, "Bad Request");
      }

      let windowId = "default";
      if (authorize) {
        const verdict = authorize(parsed);
        if (!verdict.ok) {
          return emptyErrorResponse(verdict.status, verdict.status === 403 ? "Forbidden" : "Not Found");
        }
        windowId = verdict.windowId;
      }

      const sKey = surfaceRefKey(parsed.surface);
      const streamSlotKey = `${windowId}\0${sKey}`;
      const existing = activeBySlot.get(streamSlotKey);
      if (existing) {
        closeSubscriber(existing);
      }

      const cached = cachedByTab.get(tabCacheKey(sKey, parsed.tabId));
      const sub: ActiveFrameSubscriber = {
        id: ++nextSubscriberId,
        windowId,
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
          "Content-Security-Policy": "default-src 'none'",
          [CHROME_FRAME_TAB_HEADER]: parsed.tabId,
        },
      });
    },

    clearTab(surface, tabId) {
      const sKey = surfaceRefKey(surface);
      cachedByTab.delete(tabCacheKey(sKey, tabId));
      for (const sub of [...subscribers]) {
        if (sub.surfaceKey === sKey && sub.tabId === tabId) {
          closeSubscriber(sub);
        }
      }
    },

    clearSurface(surface) {
      const sKey = surfaceRefKey(surface);
      for (const [key, entry] of [...cachedByTab]) {
        if (entry.surfaceKey === sKey) cachedByTab.delete(key);
      }
      for (const sub of [...subscribers]) {
        if (sub.surfaceKey === sKey) {
          closeSubscriber(sub);
        }
      }
    },

    closeWindow(windowId) {
      for (const sub of [...subscribers]) {
        if (sub.windowId === windowId) {
          closeSubscriber(sub);
        }
      }
    },

    dispose() {
      for (const sub of [...subscribers]) {
        closeSubscriber(sub);
      }
      cachedByTab.clear();
    },

    stats() {
      return {
        activeStreams: subscribers.size,
        cachedTabs: cachedByTab.size,
        deliveredFrames,
        droppedFrames,
      };
    },
  };
}
