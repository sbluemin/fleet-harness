import {
  REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
  REMOTE_STREAM_MAX_SUBSCRIPTIONS,
  REMOTE_STREAM_PROTOCOL_VERSION,
  negotiateRemoteStreamTarget,
  pickRemoteStreamQuality,
  remoteStreamTargetKey,
  type RemoteStreamCapabilities,
  type RemoteStreamChannel,
  type RemoteStreamControlMessage,
  type RemoteStreamDecoderConfigHeader,
  type RemoteStreamEndReason,
  type RemoteStreamErrorCode,
  type RemoteStreamFallbackReason,
  type RemoteStreamJpegFrameHeader,
  type RemoteStreamKeyframeReason,
  type RemoteStreamMediaMode,
  type RemoteStreamPacket,
  type RemoteStreamQuality,
  type RemoteStreamTargetDemandMessage,
  type RemoteStreamVideoChunkHeader,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";
import {
  REMOTE_STREAM_SOCKET_OPEN,
  type RemoteStreamChannelAdapter,
  type RemoteStreamPublisherContext,
  type RemoteStreamSocket,
  type RemoteStreamSocketData,
  type RemoteStreamViewerContext,
} from "./types.js";

export const DEFAULT_DELTA_BACKPRESSURE_BYTES = 256 * 1024;
export const DEFAULT_KEYFRAME_BACKPRESSURE_BYTES = 1024 * 1024;
export const DEFAULT_JPEG_BACKPRESSURE_BYTES = 256 * 1024;
export const DEFAULT_KEYFRAME_THROTTLE_MS = 400;

const DEFAULT_HUB_CAPABILITIES: RemoteStreamCapabilities = {
  codecs: ["h264", "vp9"],
  jpeg: true,
};

const DEFAULT_VIEWER_CAPABILITIES: RemoteStreamCapabilities = {
  codecs: [],
  jpeg: true,
};

interface CachedPacket<H> {
  readonly header: H;
  readonly bytes: Uint8Array;
}

interface PublisherConn {
  readonly socket: RemoteStreamSocket;
  readonly context: RemoteStreamPublisherContext;
  capabilities: RemoteStreamCapabilities;
  helloReceived: boolean;
  closed: boolean;
}

interface ViewerConn {
  readonly socket: RemoteStreamSocket;
  readonly context: RemoteStreamViewerContext;
  capabilities: RemoteStreamCapabilities;
  helloReceived: boolean;
  closed: boolean;
  /** Map from `${channel}:${viewerTargetId}` -> slot key `${channel}:${publisherTargetId}`. */
  readonly subscriptions: Map<string, string>;
}

interface ViewerSubscription {
  readonly viewer: ViewerConn;
  readonly viewerTargetId: string;
  quality: RemoteStreamQuality;
  fallbackToJpeg: boolean;
  fallbackReason?: RemoteStreamFallbackReason;
  awaitingKeyframe: boolean;
  lastSentConfig: CachedPacket<RemoteStreamDecoderConfigHeader> | null;
  lastSentEpoch: number | null;
  lastSentSeq: number;
}

interface TargetSlot {
  readonly key: string;
  readonly channel: RemoteStreamChannel;
  readonly publisherTargetId: string;
  readonly viewerTargetId: string;
  readonly viewers: Map<string, ViewerSubscription>;
  active: boolean;
  streamEpoch: number;
  negotiatedMode: RemoteStreamMediaMode;
  quality: RemoteStreamQuality;
  fallbackReason?: RemoteStreamFallbackReason;
  keyframeRequestSeq: number;
  lastKeyframeRequestAtMs: number;
  cachedConfig: CachedPacket<RemoteStreamDecoderConfigHeader> | null;
  cachedKeyframe: CachedPacket<RemoteStreamVideoChunkHeader> | null;
  latestVideoSeq: number;
  cachedJpeg: CachedPacket<RemoteStreamJpegFrameHeader> | null;
  latestJpegSeq: number;
  lastDemandSignature: string | null;
}

export interface RemoteStreamHubOptions {
  readonly now?: () => number;
  readonly deltaBackpressureBytes?: number;
  readonly keyframeBackpressureBytes?: number;
  readonly jpegBackpressureBytes?: number;
  readonly keyframeThrottleMs?: number;
  readonly onFailure?: (kind: string, error: unknown) => void;
}

/**
 * Single shared binary WebSocket streaming hub in `fleet-core/foundation`.
 *
 * Owns channel-agnostic subscription multiplexing, single-encoding target negotiation,
 * per-viewer backpressure drops with individual keyframe recovery, and in-memory latest
 * frame caching. Product permissions, target ownership, and `tabId <-> viewId` mapping
 * are injected explicitly per channel via `RemoteStreamChannelAdapter`.
 */
export class RemoteStreamHub {
  readonly #now: () => number;
  readonly #deltaBackpressureBytes: number;
  readonly #keyframeBackpressureBytes: number;
  readonly #jpegBackpressureBytes: number;
  readonly #keyframeThrottleMs: number;
  readonly #onFailure: (kind: string, error: unknown) => void;

  readonly #adapters = new Map<RemoteStreamChannel, RemoteStreamChannelAdapter>();
  readonly #publishersByChannel = new Map<RemoteStreamChannel, PublisherConn>();
  readonly #viewers = new Map<string, ViewerConn>();
  /** Keyed by `${channel}:${publisherTargetId}`. */
  readonly #slots = new Map<string, TargetSlot>();
  readonly #lastChannelSessionCount = new Map<RemoteStreamChannel, number>();

  constructor(options: RemoteStreamHubOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#deltaBackpressureBytes = options.deltaBackpressureBytes ?? DEFAULT_DELTA_BACKPRESSURE_BYTES;
    this.#keyframeBackpressureBytes = options.keyframeBackpressureBytes ?? DEFAULT_KEYFRAME_BACKPRESSURE_BYTES;
    this.#jpegBackpressureBytes = options.jpegBackpressureBytes ?? DEFAULT_JPEG_BACKPRESSURE_BYTES;
    this.#keyframeThrottleMs = options.keyframeThrottleMs ?? DEFAULT_KEYFRAME_THROTTLE_MS;
    this.#onFailure = options.onFailure ?? (() => undefined);
  }

  registerAdapter(adapter: RemoteStreamChannelAdapter): void {
    this.#adapters.set(adapter.channel, adapter);
  }

  attachPublisher(socket: RemoteStreamSocket, context: RemoteStreamPublisherContext): () => void {
    const conn: PublisherConn = {
      socket,
      context,
      capabilities: DEFAULT_HUB_CAPABILITIES,
      helloReceived: false,
      closed: false,
    };

    const replaced = new Set<PublisherConn>();
    const supersededChannels = new Set<RemoteStreamChannel>();
    for (const channel of context.authorizedChannels) {
      const previous = this.#publishersByChannel.get(channel);
      if (previous && previous !== conn) {
        replaced.add(previous);
        supersededChannels.add(channel);
        this.#publishersByChannel.delete(channel);
      }
    }

    // Close a superseded publisher immediately so no late frames from it can be processed.
    for (const previous of replaced) {
      const stillOwned = [...this.#publishersByChannel.values()].includes(previous);
      if (!stillOwned && !previous.closed) {
        previous.closed = true;
        this.#closeQuietly(previous.socket, 1000, "superseded");
      }
    }

    // Purge stale generations, cached frames/configs, viewer subscriptions, and demands on superseded channels
    // before installing the replacement publisher so it starts from a clean epoch 0 -> 1.
    for (const channel of supersededChannels) {
      this.endChannel(channel, "superseded");
    }

    for (const channel of context.authorizedChannels) {
      this.#publishersByChannel.set(channel, conn);
    }

    socket.on("message", (data, isBinary) => {
      if (conn.closed) return;
      this.#handlePublisherMessage(conn, data, isBinary);
    });
    const onTransportLoss = () => this.#detachPublisher(conn, "transport-loss");
    socket.on("error", onTransportLoss);
    socket.once("close", onTransportLoss);

    // Push current active target demands for channels that had waiting viewers before any publisher connected.
    for (const slot of this.#slots.values()) {
      if (context.authorizedChannels.has(slot.channel) && !supersededChannels.has(slot.channel) && slot.viewers.size > 0) {
        this.#reconcileSlotDemand(slot, { forceDemand: true, requestKeyframe: slot.negotiatedMode !== "jpeg" });
      }
    }

    return () => this.#detachPublisher(conn);
  }

  attachViewer(socket: RemoteStreamSocket, context: RemoteStreamViewerContext): () => void {
    const conn: ViewerConn = {
      socket,
      context,
      capabilities: DEFAULT_VIEWER_CAPABILITIES,
      helloReceived: false,
      closed: false,
      subscriptions: new Map(),
    };
    this.#viewers.set(context.viewerId, conn);

    socket.on("message", (data, isBinary) => {
      if (conn.closed) return;
      this.#handleViewerMessage(conn, data, isBinary);
    });
    socket.on("error", () => {
      this.#detachViewer(conn);
    });
    socket.once("close", () => {
      this.#detachViewer(conn);
    });

    return () => this.#detachViewer(conn);
  }

  /**
   * Immediately end one target (tab closed, window disappeared, ownership revoked):
   * drops all cached frames/config, notifies subscribed viewers, clears subscriptions,
   * and tells the publisher `viewerCount: 0`.
   */
  endTarget(channel: RemoteStreamChannel, publisherTargetId: string, reason: RemoteStreamEndReason): void {
    const slotKey = remoteStreamTargetKey({ channel, targetId: publisherTargetId });
    const slot = this.#slots.get(slotKey);
    if (!slot) return;
    this.#terminateSlot(slot, reason);
  }

  /** Immediately end every active target on a channel (e.g. `sending=false` or host disconnect). */
  endChannel(channel: RemoteStreamChannel, reason: RemoteStreamEndReason): void {
    const matching = [...this.#slots.values()].filter((slot) => slot.channel === channel);
    for (const slot of matching) {
      this.#terminateSlot(slot, reason);
    }
  }

  /**
   * Keep only active publisher targets in `activePublisherTargetIds` on `channel`;
   * any removed target is ended independently without affecting remaining windows/tabs.
   */
  reconcileChannelTargets(
    channel: RemoteStreamChannel,
    activePublisherTargetIds: ReadonlySet<string>,
    reason: RemoteStreamEndReason = "target-closed",
  ): void {
    const stale = [...this.#slots.values()].filter(
      (slot) => slot.channel === channel && !activePublisherTargetIds.has(slot.publisherTargetId),
    );
    for (const slot of stale) {
      this.#terminateSlot(slot, reason);
    }
  }

  /** Revoke every viewer socket and subscription belonging to an ended remote session. */
  forgetSession(sessionHandle: string): void {
    const matching = [...this.#viewers.values()].filter(
      (viewer) => viewer.context.sessionHandle === sessionHandle,
    );
    for (const viewer of matching) {
      for (const slotKey of [...viewer.subscriptions.values()]) {
        const slot = this.#slots.get(slotKey);
        const sub = slot?.viewers.get(viewer.context.viewerId);
        if (slot && sub) {
          this.#sendControl(viewer.socket, {
            type: "stream-state",
            channel: slot.channel,
            targetId: sub.viewerTargetId,
            streamEpoch: slot.streamEpoch,
            mode: slot.negotiatedMode,
            status: "ended",
            reason: "unauthorized",
          });
        }
      }
      this.#detachViewer(viewer, 1008, "session_ended");
    }
  }

  /** Distinct active remote/local viewer sessions currently subscribed to `channel`. */
  distinctSessions(channel: RemoteStreamChannel): number {
    return this.#activeSessionKeys(channel).size;
  }

  /** Current subscriber count for one `(channel, publisherTargetId)` slot. */
  targetViewerCount(channel: RemoteStreamChannel, publisherTargetId: string): number {
    return this.#slots.get(remoteStreamTargetKey({ channel, targetId: publisherTargetId }))?.viewers.size ?? 0;
  }

  /** Diagnostic/test inspection of whether any media cache exists for a target. */
  hasCachedMedia(channel: RemoteStreamChannel, publisherTargetId: string): boolean {
    const slot = this.#slots.get(remoteStreamTargetKey({ channel, targetId: publisherTargetId }));
    if (!slot) return false;
    return slot.cachedConfig !== null || slot.cachedKeyframe !== null || slot.cachedJpeg !== null;
  }

  /**
   * Immediately revoke and close every open publisher socket (for example when manager lock/owner
   * proof is cleared or rotated) and purge all active epochs, caches, viewer subscriptions, and demands.
   */
  revokePublishers(reason: RemoteStreamEndReason = "publisher-disconnected"): void {
    const publishers = new Set(this.#publishersByChannel.values());
    for (const pub of publishers) {
      this.#detachPublisher(pub, "revoke", reason);
    }
  }

  dispose(): void {
    for (const slot of [...this.#slots.values()]) {
      this.#terminateSlot(slot, "publisher-disconnected");
    }
    for (const viewer of [...this.#viewers.values()]) {
      this.#detachViewer(viewer, 1001, "server_closing");
    }
    const publishers = new Set(this.#publishersByChannel.values());
    this.#publishersByChannel.clear();
    for (const pub of publishers) {
      if (!pub.closed) {
        pub.closed = true;
        this.#closeQuietly(pub.socket, 1001, "server_closing");
      }
    }
  }

  // ---------- Publisher Handling ----------

  #handlePublisherMessage(conn: PublisherConn, data: RemoteStreamSocketData, isBinary: boolean): void {
    if (!this.#ensurePublisherLive(conn)) return;
    if (!isBinary) {
      this.#sendError(conn.socket, "invalid_packet", undefined, undefined, "binary_frame_required");
      return;
    }
    const raw = toUint8Array(data);
    const decoded = decodeRemoteStreamPacket(raw, {
      maxMediaPayloadBytes: REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
    });
    if (!decoded.ok) {
      this.#sendError(
        conn.socket,
        decoded.error === "unsupported_version" ? "unsupported_version" : "invalid_packet",
        undefined,
        undefined,
        decoded.error,
      );
      return;
    }

    const packet = decoded.packet;
    if (packet.kind === "control") {
      this.#handlePublisherControl(conn, packet.message);
      return;
    }

    this.#handlePublisherMedia(conn, packet, raw);
  }

  #handlePublisherControl(conn: PublisherConn, message: RemoteStreamControlMessage): void {
    switch (message.type) {
      case "hello": {
        conn.capabilities = message.capabilities;
        conn.helloReceived = true;
        this.#sendControl(conn.socket, {
          type: "hello-ack",
          version: REMOTE_STREAM_PROTOCOL_VERSION,
          capabilities: DEFAULT_HUB_CAPABILITIES,
        });
        for (const slot of this.#slots.values()) {
          if (conn.context.authorizedChannels.has(slot.channel) && slot.viewers.size > 0) {
            this.#reconcileSlotDemand(slot, { forceDemand: true, requestKeyframe: slot.negotiatedMode !== "jpeg" });
          }
        }
        return;
      }

      case "stream-state": {
        if (!conn.context.authorizedChannels.has(message.channel)) {
          this.#sendError(conn.socket, "unauthorized", message.channel, message.targetId, "channel_not_authorized");
          return;
        }
        const slotKey = remoteStreamTargetKey({ channel: message.channel, targetId: message.targetId });
        const slot = this.#slots.get(slotKey);
        if (message.status === "ended") {
          if (!slot) return;
          if (message.streamEpoch < slot.streamEpoch) return;
          slot.streamEpoch = message.streamEpoch;
          this.#terminateSlot(slot, (message.reason as RemoteStreamEndReason | undefined) ?? "target-closed");
          return;
        }

        const adapter = this.#adapters.get(message.channel);
        if (!adapter) {
          this.#sendError(conn.socket, "target_unavailable", message.channel, message.targetId, "channel_unavailable");
          return;
        }
        const auth = adapter.authorizePublisher(conn.context, message.targetId);
        if (!auth.ok) {
          this.#sendError(conn.socket, auth.code, message.channel, message.targetId, auth.detail);
          return;
        }
        if (!slot || slot.viewers.size === 0) return;
        if (slot.viewerTargetId !== auth.viewerTargetId) {
          this.#terminateSlot(slot, "target-closed");
          return;
        }
        if (message.streamEpoch < slot.streamEpoch) return;
        if (message.streamEpoch > slot.streamEpoch) {
          this.#advanceSlotEpoch(slot, message.streamEpoch);
        }

        if (message.status === "fallback" || message.mode === "jpeg") {
          const reason = (message.reason as RemoteStreamFallbackReason | undefined) ?? slot.fallbackReason ?? "encoder-error";
          slot.negotiatedMode = "jpeg";
          slot.fallbackReason = reason;
          slot.cachedConfig = null;
          slot.cachedKeyframe = null;
          slot.latestVideoSeq = 0;
          this.#broadcastStreamState(slot, {
            type: "stream-state",
            channel: slot.channel,
            targetId: slot.viewerTargetId,
            streamEpoch: slot.streamEpoch,
            mode: "jpeg",
            status: "fallback",
            reason,
          });
          this.#reconcileSlotDemand(slot);
          return;
        }

        this.#broadcastStreamState(slot, {
          type: "stream-state",
          channel: slot.channel,
          targetId: slot.viewerTargetId,
          streamEpoch: slot.streamEpoch,
          mode: message.mode,
          status: message.status,
          ...(message.reason !== undefined ? { reason: message.reason } : {}),
        });
        return;
      }

      default:
        this.#sendError(conn.socket, "unauthorized", undefined, undefined, "publisher_message_not_allowed");
    }
  }

  #handlePublisherMedia(
    conn: PublisherConn,
    packet: Exclude<RemoteStreamPacket, { readonly kind: "control" }>,
    rawBytes: Uint8Array,
  ): void {
    const { channel, targetId: publisherTargetId, streamEpoch } = packet.header;
    if (!conn.context.authorizedChannels.has(channel)) {
      this.#sendError(conn.socket, "unauthorized", channel, publisherTargetId, "channel_not_authorized");
      return;
    }
    const adapter = this.#adapters.get(channel);
    if (!adapter) {
      this.#sendError(conn.socket, "target_unavailable", channel, publisherTargetId, "channel_unavailable");
      return;
    }
    const auth = adapter.authorizePublisher(conn.context, publisherTargetId);
    if (!auth.ok) {
      // Never cache or forward frames when target is stale, sending is off, or publisher lacks proof.
      return;
    }

    const slotKey = remoteStreamTargetKey({ channel, targetId: publisherTargetId });
    const slot = this.#slots.get(slotKey);
    if (!slot || slot.viewers.size === 0) {
      // Privacy boundary: never cache frames when nobody is watching.
      return;
    }
    if (slot.viewerTargetId !== auth.viewerTargetId) {
      this.#terminateSlot(slot, "target-closed");
      return;
    }
    if (streamEpoch < slot.streamEpoch) {
      return;
    }
    if (streamEpoch > slot.streamEpoch) {
      this.#advanceSlotEpoch(slot, streamEpoch);
    }

    const viewerTargetId = auth.viewerTargetId;
    const needsRewrite = viewerTargetId !== publisherTargetId;

    if (packet.kind === "decoder-config") {
      if (slot.negotiatedMode === "jpeg") return;
      const viewerHeader: RemoteStreamDecoderConfigHeader = needsRewrite
        ? { ...packet.header, targetId: viewerTargetId }
        : packet.header;
      const viewerBytes = needsRewrite
        ? encodeRemoteStreamPacket({ kind: "decoder-config", header: viewerHeader, description: packet.description })
        : rawBytes;
      const cached: CachedPacket<RemoteStreamDecoderConfigHeader> = { header: viewerHeader, bytes: viewerBytes };
      slot.cachedConfig = cached;

      for (const sub of [...slot.viewers.values()]) {
        if (!this.#ensureViewerLive(sub.viewer)) continue;
        if (sub.viewerTargetId !== viewerTargetId) continue;
        if (sub.viewer.socket.bufferedAmount > this.#keyframeBackpressureBytes) {
          // Slow viewer skips immediate config send; it will receive cachedConfig right before its next keyframe.
          sub.lastSentConfig = null;
          continue;
        }
        this.#sendBinary(sub.viewer.socket, viewerBytes);
        sub.lastSentConfig = cached;
      }
      return;
    }

    if (packet.kind === "video-chunk") {
      if (slot.negotiatedMode === "jpeg") return;
      if (packet.header.seq <= slot.latestVideoSeq) return;
      slot.latestVideoSeq = packet.header.seq;

      const viewerHeader: RemoteStreamVideoChunkHeader = needsRewrite
        ? { ...packet.header, targetId: viewerTargetId }
        : packet.header;
      const viewerBytes = needsRewrite
        ? encodeRemoteStreamPacket({ kind: "video-chunk", header: viewerHeader, data: packet.data })
        : rawBytes;

      if (packet.header.chunkType === "key") {
        slot.cachedKeyframe = { header: viewerHeader, bytes: viewerBytes };
        for (const sub of [...slot.viewers.values()]) {
          if (!this.#ensureViewerLive(sub.viewer)) continue;
          if (sub.viewerTargetId !== viewerTargetId) continue;
          if (sub.viewer.socket.bufferedAmount > this.#keyframeBackpressureBytes) {
            // Slow viewer stays awaitingKeyframe individually; never affects fast viewers or triggers JPEG fallback.
            sub.awaitingKeyframe = true;
            this.#requestKeyframeThrottled(slot, "backpressure");
            continue;
          }
          if (slot.cachedConfig !== null && sub.lastSentConfig !== slot.cachedConfig) {
            this.#sendBinary(sub.viewer.socket, slot.cachedConfig.bytes);
            sub.lastSentConfig = slot.cachedConfig;
          }
          this.#sendBinary(sub.viewer.socket, viewerBytes);
          sub.awaitingKeyframe = false;
          sub.lastSentEpoch = viewerHeader.streamEpoch;
          sub.lastSentSeq = viewerHeader.seq;
        }
        return;
      }

      // Delta chunk: deliver ONLY to viewers with an unbroken contiguous sequence from their last keyframe.
      for (const sub of [...slot.viewers.values()]) {
        if (!this.#ensureViewerLive(sub.viewer)) continue;
        if (sub.viewerTargetId !== viewerTargetId) continue;
        if (sub.awaitingKeyframe) continue;
        if (sub.lastSentEpoch !== viewerHeader.streamEpoch || viewerHeader.seq !== sub.lastSentSeq + 1) {
          sub.awaitingKeyframe = true;
          this.#requestKeyframeThrottled(slot, "packet-loss");
          continue;
        }
        if (sub.viewer.socket.bufferedAmount > this.#deltaBackpressureBytes) {
          sub.awaitingKeyframe = true;
          this.#requestKeyframeThrottled(slot, "backpressure");
          continue;
        }
        this.#sendBinary(sub.viewer.socket, viewerBytes);
        sub.lastSentSeq = viewerHeader.seq;
      }
      return;
    }

    // JPEG frame (latest-only per target, slow viewer drops individually).
    if (packet.header.seq <= slot.latestJpegSeq) return;
    slot.latestJpegSeq = packet.header.seq;
    const viewerHeader: RemoteStreamJpegFrameHeader = needsRewrite
      ? { ...packet.header, targetId: viewerTargetId }
      : packet.header;
    const viewerBytes = needsRewrite
      ? encodeRemoteStreamPacket({ kind: "jpeg", header: viewerHeader, data: packet.data })
      : rawBytes;
    slot.cachedJpeg = { header: viewerHeader, bytes: viewerBytes };

    for (const sub of [...slot.viewers.values()]) {
      if (!this.#ensureViewerLive(sub.viewer)) continue;
      if (sub.viewerTargetId !== viewerTargetId) continue;
      if (sub.viewer.socket.bufferedAmount > this.#jpegBackpressureBytes) {
        continue;
      }
      this.#sendBinary(sub.viewer.socket, viewerBytes);
      sub.lastSentEpoch = viewerHeader.streamEpoch;
      sub.lastSentSeq = viewerHeader.seq;
    }
  }

  #ensurePublisherLive(conn: PublisherConn): boolean {
    if (conn.closed) return false;
    if (conn.context.isLive && !conn.context.isLive()) {
      this.#detachPublisher(conn, "revoke");
      return false;
    }
    return true;
  }

  #detachPublisher(
    conn: PublisherConn,
    cause: "transport-loss" | "revoke" | "detach" = "detach",
    endReason: RemoteStreamEndReason = "publisher-disconnected",
  ): void {
    if (conn.closed) return;
    conn.closed = true;
    const ownedChannels: RemoteStreamChannel[] = [];
    for (const [channel, current] of this.#publishersByChannel) {
      if (current === conn) {
        this.#publishersByChannel.delete(channel);
        ownedChannels.push(channel);
      }
    }
    if (cause === "revoke") this.#closeQuietly(conn.socket, 1008, "publisher_revoked");
    else this.#closeQuietly(conn.socket);
    // A socket loss is not a terminal target removal. Clear its pictures and let only
    // affected clients reopen through the ordinary ticket and target authorization path.
    if (cause === "transport-loss" && conn.context.isLive?.() !== false) {
      const affected = new Set<ViewerConn>();
      for (const slot of this.#slots.values()) {
        if (!ownedChannels.includes(slot.channel)) continue;
        this.#broadcastStreamState(slot, {
          type: "stream-state", channel: slot.channel, targetId: slot.viewerTargetId,
          streamEpoch: slot.streamEpoch, mode: slot.negotiatedMode, status: "paused",
        });
        for (const sub of slot.viewers.values()) affected.add(sub.viewer);
      }
      for (const viewer of affected) this.#detachViewer(viewer, 1012, "publisher_reconnecting");
    }
    for (const channel of ownedChannels) {
      this.endChannel(channel, endReason);
    }
  }

  // ---------- Viewer Handling ----------

  #handleViewerMessage(conn: ViewerConn, data: RemoteStreamSocketData, isBinary: boolean): void {
    if (!this.#ensureViewerLive(conn)) return;
    conn.context.touch();

    if (!isBinary) {
      this.#sendError(conn.socket, "invalid_packet", undefined, undefined, "binary_frame_required");
      return;
    }
    const decoded = decodeRemoteStreamPacket(toUint8Array(data), {
      maxMediaPayloadBytes: REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
    });
    if (!decoded.ok) {
      this.#sendError(
        conn.socket,
        decoded.error === "unsupported_version" ? "unsupported_version" : "invalid_packet",
        undefined,
        undefined,
        decoded.error,
      );
      return;
    }

    const packet = decoded.packet;
    if (packet.kind !== "control") {
      this.#sendError(conn.socket, "unauthorized", packet.header.channel, packet.header.targetId, "viewer_cannot_publish");
      return;
    }

    this.#handleViewerControl(conn, packet.message);
  }

  #handleViewerControl(conn: ViewerConn, message: RemoteStreamControlMessage): void {
    switch (message.type) {
      case "hello": {
        conn.capabilities = message.capabilities;
        conn.helloReceived = true;
        this.#sendControl(conn.socket, {
          type: "hello-ack",
          version: REMOTE_STREAM_PROTOCOL_VERSION,
          capabilities: DEFAULT_HUB_CAPABILITIES,
        });
        for (const slotKey of conn.subscriptions.values()) {
          const slot = this.#slots.get(slotKey);
          if (slot) this.#reconcileSlotDemand(slot);
        }
        return;
      }

      case "subscribe": {
        const adapter = this.#adapters.get(message.channel);
        if (!adapter) {
          this.#sendError(conn.socket, "target_unavailable", message.channel, message.targetId, "channel_unavailable");
          return;
        }
        const viewerSubKey = remoteStreamTargetKey({ channel: message.channel, targetId: message.targetId });
        const alreadySubscribed = conn.subscriptions.has(viewerSubKey);
        if (!alreadySubscribed && conn.subscriptions.size >= REMOTE_STREAM_MAX_SUBSCRIPTIONS) {
          this.#sendError(conn.socket, "busy", message.channel, message.targetId, "subscription_limit");
          return;
        }

        const activeSessions = this.#activeSessionKeys(message.channel);
        const sessionKey = this.#sessionKeyOf(conn.context);
        const auth = adapter.authorizeViewer(conn.context, message.targetId, {
          existingSessionActive: activeSessions.has(sessionKey),
          activeSessionCount: activeSessions.size,
        });
        if (!auth.ok) {
          this.#sendError(conn.socket, auth.code, message.channel, message.targetId, auth.detail);
          return;
        }

        const publisherTargetId = auth.publisherTargetId;
        const slotKey = remoteStreamTargetKey({ channel: message.channel, targetId: publisherTargetId });

        // If viewerTargetId previously mapped to a different publisherTargetId, remove stale binding first.
        const previousSlotKey = conn.subscriptions.get(viewerSubKey);
        if (previousSlotKey && previousSlotKey !== slotKey) {
          this.#removeViewerFromSlot(conn, viewerSubKey, previousSlotKey);
        }

        let slot = this.#slots.get(slotKey);
        if (slot && slot.viewerTargetId !== message.targetId) {
          this.#terminateSlot(slot, "target-closed");
          slot = undefined;
        }
        if (!slot) {
          slot = {
            key: slotKey,
            channel: message.channel,
            publisherTargetId,
            viewerTargetId: message.targetId,
            viewers: new Map(),
            active: false,
            streamEpoch: 0,
            negotiatedMode: "jpeg",
            quality: message.quality ?? "balanced",
            keyframeRequestSeq: 0,
            lastKeyframeRequestAtMs: 0,
            cachedConfig: null,
            cachedKeyframe: null,
            latestVideoSeq: 0,
            cachedJpeg: null,
            latestJpegSeq: 0,
            lastDemandSignature: null,
          };
          this.#slots.set(slotKey, slot);
        }

        const existingSub = slot.viewers.get(conn.context.viewerId);
        const quality: RemoteStreamQuality = message.quality ?? existingSub?.quality ?? "balanced";
        const sub: ViewerSubscription = {
          viewer: conn,
          viewerTargetId: message.targetId,
          quality,
          fallbackToJpeg: existingSub?.fallbackToJpeg ?? false,
          fallbackReason: existingSub?.fallbackReason,
          awaitingKeyframe: true,
          lastSentConfig: null,
          lastSentEpoch: null,
          lastSentSeq: 0,
        };
        slot.viewers.set(conn.context.viewerId, sub);
        conn.subscriptions.set(viewerSubKey, slotKey);
        this.#notifyChannelSessionCount(message.channel);

        const canServeIntactCachedKeyframe =
          slot.cachedKeyframe !== null
          && slot.latestVideoSeq === slot.cachedKeyframe.header.seq
          && slot.negotiatedMode !== "jpeg";

        const needsFreshKeyframe = !canServeIntactCachedKeyframe;
        const keyframeReason: RemoteStreamKeyframeReason =
          message.resumeEpoch !== undefined ? "resubscribe" : "subscribe";
        this.#reconcileSlotDemand(slot, {
          requestKeyframe: needsFreshKeyframe,
          keyframeReason,
          bypassKeyframeThrottle: true,
          excludeViewerFromFallbackBroadcast: conn.context.viewerId,
        });

        this.#sendControl(conn.socket, {
          type: "subscribed",
          channel: message.channel,
          targetId: message.targetId,
          streamEpoch: slot.streamEpoch,
          mode: slot.negotiatedMode,
          quality: slot.quality,
        });

        if (slot.negotiatedMode === "jpeg") {
          if (slot.fallbackReason !== undefined) {
            this.#sendControl(conn.socket, {
              type: "stream-state",
              channel: message.channel,
              targetId: message.targetId,
              streamEpoch: slot.streamEpoch,
              mode: "jpeg",
              status: "fallback",
              reason: slot.fallbackReason,
            });
          }
          if (
            slot.cachedJpeg !== null
            && !(
              message.resumeEpoch === slot.streamEpoch
              && message.resumeSeq !== undefined
              && slot.cachedJpeg.header.seq <= message.resumeSeq
            )
            && conn.socket.bufferedAmount <= this.#jpegBackpressureBytes
          ) {
            this.#sendBinary(conn.socket, slot.cachedJpeg.bytes);
            sub.lastSentEpoch = slot.cachedJpeg.header.streamEpoch;
            sub.lastSentSeq = slot.cachedJpeg.header.seq;
          }
          return;
        }

        // Video mode bootstrap: send cached decoder-config immediately if available.
        // Only send cachedKeyframe when NO intermediate deltas have been emitted since it
        // (e.g. static screen); otherwise keep awaitingKeyframe=true and wait for the fresh keyframe
        // so a cached past keyframe is never followed by a delta with missing intermediates.
        if (slot.cachedConfig !== null && conn.socket.bufferedAmount <= this.#keyframeBackpressureBytes) {
          this.#sendBinary(conn.socket, slot.cachedConfig.bytes);
          sub.lastSentConfig = slot.cachedConfig;
        }
        if (
          slot.cachedKeyframe !== null
          && slot.latestVideoSeq === slot.cachedKeyframe.header.seq
          && conn.socket.bufferedAmount <= this.#keyframeBackpressureBytes
        ) {
          this.#sendBinary(conn.socket, slot.cachedKeyframe.bytes);
          sub.awaitingKeyframe = false;
          sub.lastSentEpoch = slot.cachedKeyframe.header.streamEpoch;
          sub.lastSentSeq = slot.cachedKeyframe.header.seq;
        }
        return;
      }

      case "unsubscribe": {
        const viewerSubKey = remoteStreamTargetKey({ channel: message.channel, targetId: message.targetId });
        const slotKey = conn.subscriptions.get(viewerSubKey);
        if (!slotKey) return;
        this.#removeViewerFromSlot(conn, viewerSubKey, slotKey);
        return;
      }

      case "set-quality": {
        const slot = this.#authorizeActiveViewerSubscription(conn, message.channel, message.targetId);
        if (!slot) return;
        const sub = slot.viewers.get(conn.context.viewerId);
        if (!sub) return;
        if (sub.quality === message.quality) return;
        sub.quality = message.quality;
        this.#reconcileSlotDemand(slot, { requestKeyframe: false, keyframeReason: "quality-change" });
        return;
      }

      case "request-keyframe": {
        const slot = this.#authorizeActiveViewerSubscription(conn, message.channel, message.targetId);
        if (!slot) return;
        const sub = slot.viewers.get(conn.context.viewerId);
        if (!sub) return;
        sub.awaitingKeyframe = true;
        if (slot.negotiatedMode !== "jpeg") {
          this.#requestKeyframeThrottled(slot, message.reason);
        }
        return;
      }

      case "fallback-request": {
        const slot = this.#authorizeActiveViewerSubscription(conn, message.channel, message.targetId);
        if (!slot) return;
        const sub = slot.viewers.get(conn.context.viewerId);
        if (!sub) return;
        sub.fallbackToJpeg = true;
        sub.fallbackReason = message.reason;
        this.#reconcileSlotDemand(slot);
        return;
      }

      default:
        this.#sendError(conn.socket, "unauthorized", undefined, undefined, "viewer_message_not_allowed");
    }
  }

  #authorizeActiveViewerSubscription(
    conn: ViewerConn,
    channel: RemoteStreamChannel,
    viewerTargetId: string,
  ): TargetSlot | null {
    const adapter = this.#adapters.get(channel);
    if (!adapter) {
      this.#sendError(conn.socket, "target_unavailable", channel, viewerTargetId, "channel_unavailable");
      return null;
    }
    const viewerSubKey = remoteStreamTargetKey({ channel, targetId: viewerTargetId });
    const slotKey = conn.subscriptions.get(viewerSubKey);
    const activeSessions = this.#activeSessionKeys(channel);
    const auth = adapter.authorizeViewer(conn.context, viewerTargetId, {
      existingSessionActive: activeSessions.has(this.#sessionKeyOf(conn.context)),
      activeSessionCount: activeSessions.size,
    });
    if (!auth.ok) {
      if (slotKey) this.#removeViewerFromSlot(conn, viewerSubKey, slotKey);
      this.#sendError(conn.socket, auth.code, channel, viewerTargetId, auth.detail);
      return null;
    }
    if (!slotKey) {
      this.#sendError(conn.socket, "target_unavailable", channel, viewerTargetId, "not_subscribed");
      return null;
    }
    const slot = this.#slots.get(slotKey);
    if (!slot || slot.publisherTargetId !== auth.publisherTargetId) {
      this.#removeViewerFromSlot(conn, viewerSubKey, slotKey);
      this.#sendError(conn.socket, "target_unavailable", channel, viewerTargetId, "target_changed");
      return null;
    }
    return slot;
  }

  #removeViewerFromSlot(conn: ViewerConn, viewerSubKey: string, slotKey: string): void {
    conn.subscriptions.delete(viewerSubKey);
    const slot = this.#slots.get(slotKey);
    if (!slot) return;
    slot.viewers.delete(conn.context.viewerId);
    this.#notifyChannelSessionCount(slot.channel);
    if (slot.viewers.size === 0) {
      this.#clearSlotWhenEmpty(slot);
      return;
    }
    this.#reconcileSlotDemand(slot);
  }

  #detachViewer(conn: ViewerConn, closeCode?: number, closeReason?: string): void {
    if (conn.closed) return;
    conn.closed = true;
    this.#viewers.delete(conn.context.viewerId);
    const entries = [...conn.subscriptions.entries()];
    conn.subscriptions.clear();
    const touchedChannels = new Set<RemoteStreamChannel>();
    for (const [, slotKey] of entries) {
      const slot = this.#slots.get(slotKey);
      if (!slot) continue;
      touchedChannels.add(slot.channel);
      slot.viewers.delete(conn.context.viewerId);
      if (slot.viewers.size === 0) {
        this.#clearSlotWhenEmpty(slot);
      } else {
        this.#reconcileSlotDemand(slot);
      }
    }
    for (const channel of touchedChannels) {
      this.#notifyChannelSessionCount(channel);
    }
    this.#closeQuietly(conn.socket, closeCode, closeReason);
  }

  #ensureViewerLive(conn: ViewerConn): boolean {
    if (conn.closed) return false;
    if (conn.context.isLive()) return true;
    this.#detachViewer(conn, 1008, "session_ended");
    return false;
  }

  // ---------- Target Demand & Lifecycle ----------

  #reconcileSlotDemand(
    slot: TargetSlot,
    options: {
      readonly forceDemand?: boolean;
      readonly requestKeyframe?: boolean;
      readonly keyframeReason?: RemoteStreamKeyframeReason;
      readonly bypassKeyframeThrottle?: boolean;
      readonly excludeViewerFromFallbackBroadcast?: string;
    } = {},
  ): void {
    if (slot.viewers.size === 0) {
      this.#clearSlotWhenEmpty(slot);
      return;
    }

    const publisher = this.#publishersByChannel.get(slot.channel);
    const publisherCaps = publisher?.capabilities ?? DEFAULT_HUB_CAPABILITIES;
    const viewerDemands = [...slot.viewers.values()].map((sub) => ({
      capabilities: sub.viewer.capabilities,
      quality: sub.quality,
      ...(sub.fallbackToJpeg ? { fallbackToJpeg: true as const } : {}),
      ...(sub.fallbackReason ? { fallbackReason: sub.fallbackReason } : {}),
    }));

    const prevMode = slot.negotiatedMode;
    const wasActive = slot.active;
    const negotiated = negotiateRemoteStreamTarget(
      publisherCaps,
      viewerDemands,
      wasActive
        ? {
          active: true,
          mode: slot.negotiatedMode,
          ...(slot.fallbackReason ? { fallbackReason: slot.fallbackReason } : {}),
        }
        : undefined,
    );
    const nextQuality = pickRemoteStreamQuality(
      [...slot.viewers.values()].map((sub) => sub.quality),
      "balanced",
    );

    slot.active = true;
    slot.negotiatedMode = negotiated.mode;
    slot.fallbackReason = negotiated.mode === "jpeg" ? negotiated.fallbackReason : undefined;
    slot.quality = nextQuality;

    const modeChanged = wasActive && prevMode !== negotiated.mode;
    if (modeChanged) {
      slot.cachedConfig = null;
      slot.cachedKeyframe = null;
      slot.latestVideoSeq = 0;
      for (const sub of slot.viewers.values()) {
        sub.awaitingKeyframe = true;
        sub.lastSentConfig = null;
        sub.lastSentEpoch = null;
        sub.lastSentSeq = 0;
      }
      if (negotiated.mode === "jpeg") {
        this.#broadcastStreamState(
          slot,
          {
            type: "stream-state",
            channel: slot.channel,
            targetId: slot.viewerTargetId,
            streamEpoch: slot.streamEpoch,
            mode: "jpeg",
            status: "fallback",
            reason: slot.fallbackReason ?? "viewer-fallback",
          },
          options.excludeViewerFromFallbackBroadcast,
        );
      }
    }

    if (options.requestKeyframe && slot.negotiatedMode !== "jpeg") {
      const now = this.#now();
      if (
        options.bypassKeyframeThrottle === true
        || now - slot.lastKeyframeRequestAtMs >= this.#keyframeThrottleMs
      ) {
        slot.keyframeRequestSeq += 1;
        slot.lastKeyframeRequestAtMs = now;
      }
    }

    const demand: RemoteStreamTargetDemandMessage = {
      type: "target-demand",
      channel: slot.channel,
      targetId: slot.publisherTargetId,
      viewerCount: slot.viewers.size,
      mode: slot.negotiatedMode,
      quality: slot.quality,
      keyframeRequestSeq: slot.keyframeRequestSeq,
      ...(slot.negotiatedMode === "jpeg" && slot.fallbackReason ? { fallbackReason: slot.fallbackReason } : {}),
    };

    let remoteViewerCount = 0;
    for (const sub of slot.viewers.values()) {
      if (sub.viewer.context.audience === "remote") remoteViewerCount += 1;
    }

    const signature = `${JSON.stringify(demand)}|r:${remoteViewerCount}`;
    const changed = signature !== slot.lastDemandSignature;
    if (changed || options.forceDemand) {
      slot.lastDemandSignature = signature;
      if (publisher && !publisher.closed) {
        this.#sendControl(publisher.socket, demand);
      }
      const adapter = this.#adapters.get(slot.channel);
      if (adapter?.onTargetDemandChanged) {
        try {
          adapter.onTargetDemandChanged(slot.publisherTargetId, {
            viewerCount: demand.viewerCount,
            remoteViewerCount,
            mode: demand.mode,
            quality: demand.quality,
          });
        } catch (error) {
          this.#onFailure("remote_stream_demand_callback_failed", error);
        }
      }
    }
  }

  #requestKeyframeThrottled(slot: TargetSlot, reason: RemoteStreamKeyframeReason): void {
    if (slot.negotiatedMode === "jpeg" || slot.viewers.size === 0) return;
    const now = this.#now();
    if (now - slot.lastKeyframeRequestAtMs < this.#keyframeThrottleMs) return;
    slot.lastKeyframeRequestAtMs = now;
    slot.keyframeRequestSeq += 1;
    const publisher = this.#publishersByChannel.get(slot.channel);
    if (publisher && !publisher.closed) {
      this.#sendControl(publisher.socket, {
        type: "request-keyframe",
        channel: slot.channel,
        targetId: slot.publisherTargetId,
        reason,
      });
    }
  }

  #advanceSlotEpoch(slot: TargetSlot, nextEpoch: number): void {
    slot.streamEpoch = nextEpoch;
    slot.cachedConfig = null;
    slot.cachedKeyframe = null;
    slot.cachedJpeg = null;
    slot.latestVideoSeq = 0;
    slot.latestJpegSeq = 0;
    for (const sub of slot.viewers.values()) {
      sub.awaitingKeyframe = true;
      sub.lastSentConfig = null;
      sub.lastSentEpoch = null;
      sub.lastSentSeq = 0;
    }
  }

  #clearSlotWhenEmpty(slot: TargetSlot): void {
    slot.cachedConfig = null;
    slot.cachedKeyframe = null;
    slot.cachedJpeg = null;
    slot.latestVideoSeq = 0;
    slot.latestJpegSeq = 0;
    slot.active = false;
    slot.fallbackReason = undefined;
    this.#slots.delete(slot.key);

    const publisher = this.#publishersByChannel.get(slot.channel);
    if (publisher && !publisher.closed) {
      this.#sendControl(publisher.socket, {
        type: "target-demand",
        channel: slot.channel,
        targetId: slot.publisherTargetId,
        viewerCount: 0,
        mode: "jpeg",
        quality: "balanced",
        keyframeRequestSeq: slot.keyframeRequestSeq,
      });
    }
    const adapter = this.#adapters.get(slot.channel);
    if (adapter?.onTargetDemandChanged) {
      try {
        adapter.onTargetDemandChanged(slot.publisherTargetId, {
          viewerCount: 0,
          remoteViewerCount: 0,
          mode: "jpeg",
          quality: "balanced",
        });
      } catch (error) {
        this.#onFailure("remote_stream_demand_callback_failed", error);
      }
    }
  }

  #terminateSlot(slot: TargetSlot, reason: RemoteStreamEndReason): void {
    const subscribers = [...slot.viewers.values()];
    slot.viewers.clear();
    slot.cachedConfig = null;
    slot.cachedKeyframe = null;
    slot.cachedJpeg = null;
    slot.latestVideoSeq = 0;
    slot.latestJpegSeq = 0;
    slot.active = false;
    slot.fallbackReason = undefined;
    this.#slots.delete(slot.key);

    for (const sub of subscribers) {
      const viewerSubKey = remoteStreamTargetKey({ channel: slot.channel, targetId: sub.viewerTargetId });
      if (sub.viewer.subscriptions.get(viewerSubKey) === slot.key) {
        sub.viewer.subscriptions.delete(viewerSubKey);
      }
      if (!sub.viewer.closed) {
        this.#sendControl(sub.viewer.socket, {
          type: "stream-state",
          channel: slot.channel,
          targetId: sub.viewerTargetId,
          streamEpoch: slot.streamEpoch,
          mode: slot.negotiatedMode,
          status: "ended",
          reason,
        });
      }
    }

    this.#notifyChannelSessionCount(slot.channel);

    const publisher = this.#publishersByChannel.get(slot.channel);
    if (publisher && !publisher.closed) {
      this.#sendControl(publisher.socket, {
        type: "target-demand",
        channel: slot.channel,
        targetId: slot.publisherTargetId,
        viewerCount: 0,
        mode: "jpeg",
        quality: "balanced",
        keyframeRequestSeq: slot.keyframeRequestSeq,
      });
    }
    const adapter = this.#adapters.get(slot.channel);
    if (adapter?.onTargetDemandChanged) {
      try {
        adapter.onTargetDemandChanged(slot.publisherTargetId, {
          viewerCount: 0,
          remoteViewerCount: 0,
          mode: "jpeg",
          quality: "balanced",
        });
      } catch (error) {
        this.#onFailure("remote_stream_demand_callback_failed", error);
      }
    }
  }

  #broadcastStreamState(
    slot: TargetSlot,
    message: Extract<RemoteStreamControlMessage, { readonly type: "stream-state" }>,
    excludeViewerId?: string,
  ): void {
    const encoded = encodeRemoteStreamPacket({ kind: "control", message });
    for (const sub of [...slot.viewers.values()]) {
      if (excludeViewerId !== undefined && sub.viewer.context.viewerId === excludeViewerId) continue;
      if (!this.#ensureViewerLive(sub.viewer)) continue;
      this.#sendBinary(sub.viewer.socket, encoded);
    }
  }

  #sessionKeyOf(context: RemoteStreamViewerContext): string {
    return context.sessionHandle !== null ? `session:${context.sessionHandle}` : `viewer:${context.viewerId}`;
  }

  #activeSessionKeys(channel: RemoteStreamChannel): Set<string> {
    const keys = new Set<string>();
    for (const slot of this.#slots.values()) {
      if (slot.channel !== channel) continue;
      for (const sub of slot.viewers.values()) {
        if (!sub.viewer.closed) keys.add(this.#sessionKeyOf(sub.viewer.context));
      }
    }
    return keys;
  }

  #notifyChannelSessionCount(channel: RemoteStreamChannel): void {
    const count = this.#activeSessionKeys(channel).size;
    if (this.#lastChannelSessionCount.get(channel) === count) return;
    this.#lastChannelSessionCount.set(channel, count);
    const adapter = this.#adapters.get(channel);
    if (adapter?.onChannelViewersChanged) {
      try {
        adapter.onChannelViewersChanged(count);
      } catch (error) {
        this.#onFailure("remote_stream_viewers_callback_failed", error);
      }
    }
  }

  // ---------- Wire Helpers ----------

  #sendControl(socket: RemoteStreamSocket, message: RemoteStreamControlMessage): void {
    const encoded = encodeRemoteStreamPacket({ kind: "control", message });
    this.#sendBinary(socket, encoded);
  }

  #sendError(
    socket: RemoteStreamSocket,
    code: RemoteStreamErrorCode,
    channel?: RemoteStreamChannel,
    targetId?: string,
    detail?: string,
  ): void {
    this.#sendControl(socket, {
      type: "error",
      code,
      ...(channel !== undefined ? { channel } : {}),
      ...(targetId !== undefined ? { targetId } : {}),
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  #sendBinary(socket: RemoteStreamSocket, bytes: Uint8Array): void {
    if (socket.readyState !== REMOTE_STREAM_SOCKET_OPEN) return;
    try {
      socket.send(bytes, { binary: true });
    } catch {
      // Closed/broken socket is cleaned up on close/error events.
    }
  }

  #closeQuietly(socket: RemoteStreamSocket, code?: number, reason?: string): void {
    try {
      if (socket.readyState === REMOTE_STREAM_SOCKET_OPEN) {
        socket.close(code, reason);
      }
    } catch {
      // Already closed.
    }
  }
}

function toUint8Array(data: RemoteStreamSocketData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return Buffer.concat(data);
}
