import { randomBytes } from "node:crypto";
import {
  REMOTE_STREAM_ENVELOPE_HEADER_BYTES,
  REMOTE_STREAM_MAX_PACKET_BYTES,
  type RemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import { decodeRemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/wire";

import { CONNECTION_ID_PATTERN } from "../../bridge/index.js";
import {
  CHROME_REMOTE_STREAM_CONTENT_TYPE,
  type ChromeRemoteFrameTicket,
  type ChromeSurfaceRef,
} from "../../bridge/chrome.js";
import { DESKTOP_APP_ORIGIN, isDesktopAppOrigin } from "../app-scheme.js";
import { surfaceRefKey } from "./surface-resolver.js";

/**
 * Main-process remote browser stream hub serving `RemoteFrameStage` over the Desktop app scheme
 * (`fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>&ticket=<ticket>`).
 *
 * D1 pass-through adapter:
 * - Reuses the existing single-use ticket (`chrome.openRemoteFrames`) bound to `(windowId, surface, tabId)`.
 * - Delivers raw concatenated `FRS1` packets (`Content-Type: application/x-fleet-remote-stream`)
 *   with zero transcoding and zero extra wrapper framing (16-byte `FRS1` headerLength/payloadLength
 *   restores exact packet boundaries).
 * - Preserves initial `subscribed`, `stream-state`, `decoder-config`, and current GOP / latest JPEG
 *   per `(surface, tabId)` so nothing arriving between `capabilities` / `openRemoteFrames` and stream
 *   open is lost.
 * - Handles slow-viewer backpressure by dropping queued video deltas, waiting for the next keyframe,
 *   and invoking `onSubscriberBackpressure` (no separate fallback state machine).
 */

export const CHROME_FRAME_STREAM_PREFIX = "/chrome-frames/";
export const CHROME_FRAME_TAB_HEADER = "X-Fleet-Frame-Tab-Id";

const DEFAULT_TICKET_TTL_MS = 5_000;
const MAX_PENDING_TICKETS = 256;
const DEFAULT_MAX_CACHED_TABS = 4;
const DEFAULT_MAX_CACHED_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_SUBSCRIBER_QUEUE_PACKETS = 64;
const DEFAULT_MAX_SUBSCRIBER_QUEUE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_CACHED_GOP_PACKETS = 32;
const SAFE_SEGMENT_RE = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,128}$/u;
const TICKET_RE = /^[A-Za-z0-9_-]{16,128}$/u;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;

export interface ParsedChromeFrameStreamPath {
  readonly surface: ChromeSurfaceRef;
  readonly tabId: string;
  /** Validated ticket query parameter, or `null` if missing/malformed. */
  readonly ticket: string | null;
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
  readonly maxPacketBytes?: number;
  readonly maxCachedTabs?: number;
  readonly maxCachedBytes?: number;
  readonly maxSubscriberQueuePackets?: number;
  readonly maxSubscriberQueueBytes?: number;
  readonly ticketTtlMs?: number;
  readonly now?: () => number;
  readonly generateTicket?: () => string;
  /** Called when a slow subscriber drops video deltas and needs a fresh keyframe from upstream. */
  readonly onSubscriberBackpressure?: (surface: ChromeSurfaceRef, tabId: string) => void;
}

export interface RemoteFrameHub {
  /**
   * Issue a single-use, unguessable, short-lived channel key bound to `(windowId, surface, tabId)`.
   * Must only be called after bridge frame + surface authorization (`chrome.openRemoteFrames`).
   */
  issueTicket(input: IssueRemoteFrameTicketInput): ChromeRemoteFrameTicket;
  /**
   * Ingest one raw `FRS1` packet from the upstream common remote-stream WebSocket for `(surface, tabId)`.
   * Validates `FRS1` header and target binding (`channel: "browser"`, `targetId === tabId`).
   */
  pushPacket(surface: ChromeSurfaceRef, tabId: string, rawPacket: Uint8Array): boolean;
  /**
   * Serve `GET fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>&ticket=<ticket>`
   * as an `application/x-fleet-remote-stream` `ReadableStream` of concatenated `FRS1` packets.
   *
   * `authorize` is REQUIRED — there is no unauthenticated fallback path.
   */
  handleRequest(request: Request, authorize: RemoteFrameStreamAuthorizer): Response;
  /** Drop cached packets, revoke pending tickets, and close streams targeting one tab on a surface. */
  clearTab(surface: ChromeSurfaceRef, tabId: string): void;
  /** Drop all cached packets, revoke pending tickets, and close all streams for a surface. */
  clearSurface(surface: ChromeSurfaceRef): void;
  /** Revoke pending tickets and close all active streams belonging to a closed/reloaded window. */
  closeWindow(windowId: string): void;
  /** Close every active stream, revoke all tickets, and release all cached buffers. */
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

type RemoteStreamPacketKind = RemoteStreamPacket["kind"];

interface QueuedPacket {
  readonly bytes: Uint8Array;
  readonly kind: RemoteStreamPacketKind;
  readonly chunkType?: "key" | "delta";
}

interface ActiveFrameSubscriber {
  readonly id: number;
  readonly windowId: string;
  readonly surface: ChromeSurfaceRef;
  readonly surfaceKey: string;
  readonly tabId: string;
  readonly streamSlotKey: string;
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  demand: boolean;
  readonly queue: QueuedPacket[];
  queuedBytes: number;
  awaitingKeyframe: boolean;
  backpressureNotified: boolean;
  closed: boolean;
}

interface CachedTabStream {
  readonly surfaceKey: string;
  readonly tabId: string;
  subscribed: Uint8Array | null;
  streamState: Uint8Array | null;
  streamEpoch: number | null;
  decoderConfig: Uint8Array | null;
  gop: Uint8Array[];
  gopTruncated: boolean;
  latestJpeg: Uint8Array | null;
  totalBytes: number;
}

function measureCacheEntry(entry: CachedTabStream): number {
  let bytes = 0;
  if (entry.subscribed) bytes += entry.subscribed.byteLength;
  if (entry.streamState) bytes += entry.streamState.byteLength;
  if (entry.decoderConfig) bytes += entry.decoderConfig.byteLength;
  if (entry.latestJpeg) bytes += entry.latestJpeg.byteLength;
  for (const chunk of entry.gop) bytes += chunk.byteLength;
  return bytes;
}

function packetMatchesBrowserTab(packet: RemoteStreamPacket, tabId: string): boolean {
  if (packet.kind !== "control") {
    return packet.header.channel === "browser" && packet.header.targetId === tabId;
  }
  const msg = packet.message as unknown as Record<string, unknown>;
  if (typeof msg.channel === "string" && msg.channel !== "browser") {
    return false;
  }
  if (typeof msg.targetId === "string" && msg.targetId !== tabId) {
    return false;
  }
  return true;
}

export function createRemoteFrameHub(deps: RemoteFrameHubDeps = {}): RemoteFrameHub {
  const maxPacketBytes = deps.maxPacketBytes ?? REMOTE_STREAM_MAX_PACKET_BYTES;
  const maxCachedTabs = Math.max(0, Math.floor(deps.maxCachedTabs ?? DEFAULT_MAX_CACHED_TABS));
  const maxCachedBytes = Math.max(0, Math.floor(deps.maxCachedBytes ?? DEFAULT_MAX_CACHED_BYTES));
  const maxSubscriberQueuePackets = Math.max(
    4,
    Math.floor(deps.maxSubscriberQueuePackets ?? DEFAULT_MAX_SUBSCRIBER_QUEUE_PACKETS),
  );
  const maxSubscriberQueueBytes = Math.max(
    64 * 1024,
    Math.floor(deps.maxSubscriberQueueBytes ?? DEFAULT_MAX_SUBSCRIBER_QUEUE_BYTES),
  );
  const maxCachedGopPackets = Math.max(1, Math.min(DEFAULT_MAX_CACHED_GOP_PACKETS, maxSubscriberQueuePackets - 2));
  const ticketTtlMs = Math.max(100, deps.ticketTtlMs ?? DEFAULT_TICKET_TTL_MS);
  const now = deps.now ?? (() => Date.now());
  const generateTicket = deps.generateTicket ?? (() => randomBytes(24).toString("base64url"));

  const tickets = new Map<string, PendingStreamTicket>();
  const cachedByTab = new Map<string, CachedTabStream>();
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
    cachedBytes = Math.max(0, cachedBytes - existing.totalBytes);
  };

  const evictCacheToBudget = (protectedKey?: string): void => {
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

  const updateCachedTab = (
    tKey: string,
    surfaceKey: string,
    tabId: string,
    copy: Uint8Array,
    packet: RemoteStreamPacket,
  ): CachedTabStream | null => {
    if (maxCachedTabs === 0 || maxCachedBytes === 0) {
      evictCacheToBudget();
      return null;
    }
    let entry = cachedByTab.get(tKey);
    const prevBytes = entry?.totalBytes ?? 0;
    if (!entry) {
      entry = {
        surfaceKey,
        tabId,
        subscribed: null,
        streamState: null,
        streamEpoch: null,
        decoderConfig: null,
        gop: [],
        gopTruncated: false,
        latestJpeg: null,
        totalBytes: 0,
      };
    } else {
      // Refresh LRU position.
      cachedByTab.delete(tKey);
    }

    if (packet.kind === "control") {
      const msg = packet.message;
      if (msg.type === "subscribed") {
        if (entry.streamEpoch !== msg.streamEpoch) {
          entry.streamEpoch = msg.streamEpoch;
          entry.decoderConfig = null;
          entry.gop = [];
          entry.gopTruncated = false;
          entry.latestJpeg = null;
        }
        entry.subscribed = copy;
      } else if (msg.type === "stream-state") {
        if (entry.streamEpoch !== msg.streamEpoch) {
          entry.streamEpoch = msg.streamEpoch;
          entry.decoderConfig = null;
          entry.gop = [];
          entry.gopTruncated = false;
          entry.latestJpeg = null;
        }
        entry.streamState = copy;
      }
    } else if (packet.kind === "decoder-config") {
      if (entry.streamEpoch !== packet.header.streamEpoch) {
        entry.streamEpoch = packet.header.streamEpoch;
        entry.gop = [];
        entry.gopTruncated = false;
        entry.latestJpeg = null;
      }
      entry.decoderConfig = copy;
    } else if (packet.kind === "video-chunk") {
      if (entry.streamEpoch !== packet.header.streamEpoch) {
        entry.streamEpoch = packet.header.streamEpoch;
        entry.decoderConfig = null;
        entry.gop = [];
        entry.gopTruncated = false;
        entry.latestJpeg = null;
      }
      entry.latestJpeg = null;
      if (packet.header.chunkType === "key") {
        entry.gop = [copy];
        entry.gopTruncated = false;
      } else if (!entry.gopTruncated && entry.gop.length > 0) {
        const projected = measureCacheEntry(entry) + copy.byteLength;
        if (entry.gop.length < maxCachedGopPackets && projected <= maxCachedBytes) {
          entry.gop.push(copy);
        } else {
          // Never keep a partial GOP with missing intermediate deltas; clear so late joiners wait for the next keyframe.
          entry.gop = [];
          entry.gopTruncated = true;
        }
      }
    } else if (packet.kind === "jpeg") {
      if (entry.streamEpoch !== packet.header.streamEpoch) {
        entry.streamEpoch = packet.header.streamEpoch;
        entry.decoderConfig = null;
        entry.gop = [];
        entry.gopTruncated = false;
      }
      entry.gop = [];
      entry.gopTruncated = false;
      entry.latestJpeg = copy;
    }

    entry.totalBytes = measureCacheEntry(entry);
    if (entry.totalBytes > maxCachedBytes) {
      // Trim cached media first while keeping control/decoder-config state intact.
      if (entry.gop.length > 0) {
        entry.gop = [];
        entry.gopTruncated = true;
      }
      entry.latestJpeg = null;
      entry.totalBytes = measureCacheEntry(entry);
    }
    if (entry.totalBytes > maxCachedBytes) {
      cachedBytes = Math.max(0, cachedBytes - prevBytes);
      evictCacheToBudget();
      return null;
    }

    cachedByTab.set(tKey, entry);
    cachedBytes = Math.max(0, cachedBytes - prevBytes) + entry.totalBytes;
    evictCacheToBudget(tKey);
    return entry;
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
    sub.queue.length = 0;
    sub.queuedBytes = 0;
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
    if (sub.closed || !sub.demand || sub.queue.length === 0 || !sub.controller) return;
    const item = sub.queue.shift()!;
    sub.queuedBytes = Math.max(0, sub.queuedBytes - item.bytes.byteLength);
    sub.demand = false;
    try {
      sub.controller.enqueue(item.bytes);
      deliveredFrames += 1;
    } catch {
      closeSubscriber(sub);
    }
  };

  const pushToSubscriberQueue = (sub: ActiveFrameSubscriber, item: QueuedPacket): void => {
    sub.queue.push(item);
    sub.queuedBytes += item.bytes.byteLength;
    if (sub.demand) {
      flushSubscriber(sub);
    }
  };

  const dropQueuedVideoChunks = (sub: ActiveFrameSubscriber): number => {
    let removed = 0;
    for (let i = sub.queue.length - 1; i >= 0; i -= 1) {
      const entry = sub.queue[i]!;
      if (entry.kind === "video-chunk") {
        sub.queuedBytes = Math.max(0, sub.queuedBytes - entry.bytes.byteLength);
        sub.queue.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  };

  const enqueueToSubscriber = (
    sub: ActiveFrameSubscriber,
    copy: Uint8Array,
    packet: RemoteStreamPacket,
    cache: CachedTabStream | null,
  ): void => {
    if (sub.closed) return;

    if (packet.kind === "control") {
      if (packet.message.type === "stream-state" && packet.message.mode === "jpeg") {
        sub.awaitingKeyframe = false;
        sub.backpressureNotified = false;
      }
      pushToSubscriberQueue(sub, { bytes: copy, kind: "control" });
      return;
    }

    if (packet.kind === "decoder-config") {
      pushToSubscriberQueue(sub, { bytes: copy, kind: "decoder-config" });
      return;
    }

    if (packet.kind === "jpeg") {
      sub.awaitingKeyframe = false;
      sub.backpressureNotified = false;
      for (let i = sub.queue.length - 1; i >= 0; i -= 1) {
        const existing = sub.queue[i]!;
        if (existing.kind === "jpeg") {
          sub.queuedBytes = Math.max(0, sub.queuedBytes - existing.bytes.byteLength);
          sub.queue.splice(i, 1);
          droppedFrames += 1;
        }
      }
      pushToSubscriberQueue(sub, { bytes: copy, kind: "jpeg" });
      return;
    }

    // packet.kind === "video-chunk"
    const chunkType = packet.header.chunkType;
    if (sub.awaitingKeyframe) {
      if (chunkType !== "key") {
        droppedFrames += 1;
        return;
      }
      sub.awaitingKeyframe = false;
      sub.backpressureNotified = false;
      if (cache?.decoderConfig) {
        const last = sub.queue[sub.queue.length - 1];
        if (!last || last.kind !== "decoder-config") {
          pushToSubscriberQueue(sub, { bytes: cache.decoderConfig, kind: "decoder-config" });
        }
      }
      pushToSubscriberQueue(sub, { bytes: copy, kind: "video-chunk", chunkType: "key" });
      return;
    }

    const overBudget =
      sub.queue.length >= maxSubscriberQueuePackets
      || sub.queuedBytes + copy.byteLength > maxSubscriberQueueBytes;

    if (overBudget) {
      const removed = dropQueuedVideoChunks(sub);
      if (chunkType === "key") {
        droppedFrames += removed;
        if (cache?.decoderConfig) {
          const last = sub.queue[sub.queue.length - 1];
          if (!last || last.kind !== "decoder-config") {
            pushToSubscriberQueue(sub, { bytes: cache.decoderConfig, kind: "decoder-config" });
          }
        }
        pushToSubscriberQueue(sub, { bytes: copy, kind: "video-chunk", chunkType: "key" });
        return;
      }
      droppedFrames += removed + 1;
      sub.awaitingKeyframe = true;
      if (!sub.backpressureNotified) {
        sub.backpressureNotified = true;
        deps.onSubscriberBackpressure?.(sub.surface, sub.tabId);
      }
      return;
    }

    pushToSubscriberQueue(sub, { bytes: copy, kind: "video-chunk", chunkType });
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

    pushPacket(surface, tabId, rawPacket) {
      if (!SAFE_SEGMENT_RE.test(tabId)) return false;
      if (
        rawPacket.byteLength < REMOTE_STREAM_ENVELOPE_HEADER_BYTES
        || rawPacket.byteLength > maxPacketBytes
      ) {
        return false;
      }

      const decoded = decodeRemoteStreamPacket(rawPacket);
      if (!decoded.ok) {
        return false;
      }
      const { packet } = decoded;
      if (!packetMatchesBrowserTab(packet, tabId)) {
        return false;
      }

      const copy = new Uint8Array(rawPacket.byteLength);
      copy.set(rawPacket);

      const sKey = surfaceRefKey(surface);
      const tKey = tabCacheKey(sKey, tabId);
      const cache = updateCachedTab(tKey, sKey, tabId, copy, packet);

      for (const sub of [...subscribers]) {
        if (sub.surfaceKey === sKey && sub.tabId === tabId) {
          enqueueToSubscriber(sub, copy, packet, cache);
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

      const initialQueue: QueuedPacket[] = [];
      let initialBytes = 0;
      const cached = cachedByTab.get(tKey);
      if (cached) {
        // Refresh LRU recency on active stream attachment.
        cachedByTab.delete(tKey);
        cachedByTab.set(tKey, cached);
        const seed = (bytes: Uint8Array | null, kind: RemoteStreamPacketKind, chunkType?: "key" | "delta"): void => {
          if (!bytes) return;
          initialQueue.push(chunkType ? { bytes, kind, chunkType } : { bytes, kind });
          initialBytes += bytes.byteLength;
        };
        seed(cached.subscribed, "control");
        seed(cached.streamState, "control");
        seed(cached.decoderConfig, "decoder-config");
        if (cached.gop.length > 0) {
          for (let i = 0; i < cached.gop.length; i += 1) {
            seed(cached.gop[i]!, "video-chunk", i === 0 ? "key" : "delta");
          }
        } else {
          seed(cached.latestJpeg, "jpeg");
        }
      }

      const sub: ActiveFrameSubscriber = {
        id: ++nextSubscriberId,
        windowId: entry.windowId,
        surface: parsed.surface,
        surfaceKey: sKey,
        tabId: parsed.tabId,
        streamSlotKey,
        controller: null,
        demand: false,
        queue: initialQueue,
        queuedBytes: initialBytes,
        awaitingKeyframe: false,
        backpressureNotified: false,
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
          "Content-Type": CHROME_REMOTE_STREAM_CONTENT_TYPE,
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
