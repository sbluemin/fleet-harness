/**
 * Shared binary WebSocket remote streaming contract for Fleet Browser and Computer Use.
 *
 * Pure, runtime-agnostic definitions (Node, browser, Desktop, Mobile) — no Web APIs,
 * no server implementation, and no product permission logic.
 *
 * Endpoint roles and target key domains:
 * - Viewer WS (`REMOTE_STREAM_VIEWER_WS_PATH`, ticketed via `REMOTE_STREAM_VIEWER_TICKET_PATH`):
 *   role is `"viewer"`.
 *   - `channel === "browser"`: `targetId` is `tabId` (never `viewId`; host adapter maps and hides `viewId`).
 *   - `channel === "computer-use"`: `targetId` is the multi-window capture target id.
 * - Publisher WS (`REMOTE_STREAM_PUBLISHER_WS_PATH`, loopback managed Desktop):
 *   role is `"publisher"`.
 *   - `channel === "browser"`: `targetId` is `viewId` (mapped to viewer `tabId` by the host adapter).
 *   - `channel === "computer-use"`: `targetId` is the multi-window capture target id.
 *
 * Endpoint role and wire fields are never authorization proofs; core adapters must enforce
 * browser view/control permissions, single-use tickets, monitoring/detached limits, and
 * computer-use `sending` / ownership boundaries from the real connection context.
 */

export const REMOTE_STREAM_PROTOCOL_VERSION = 1 as const;

/** HTTP endpoint issuing a short-lived single-use upgrade ticket for `REMOTE_STREAM_VIEWER_WS_PATH`. */
export const REMOTE_STREAM_VIEWER_TICKET_PATH = "/api/v1/remote-stream/ticket";
/** Fixed WebSocket upgrade path for remote stream viewers (Desktop, Web, Mobile). */
export const REMOTE_STREAM_VIEWER_WS_PATH = "/api/v1/remote-stream/ws";
/** Fixed loopback WebSocket upgrade path for the managed Desktop publisher. */
export const REMOTE_STREAM_PUBLISHER_WS_PATH = "/api/v1/desktop/remote-stream/ws";

export const REMOTE_STREAM_ENDPOINT_ROLES = ["viewer", "publisher"] as const;
export type RemoteStreamEndpointRole = (typeof REMOTE_STREAM_ENDPOINT_ROLES)[number];

export const REMOTE_STREAM_CHANNELS = ["browser", "computer-use"] as const;
export type RemoteStreamChannel = (typeof REMOTE_STREAM_CHANNELS)[number];

export const REMOTE_STREAM_VIDEO_CODECS = ["h264", "vp9"] as const;
export type RemoteStreamVideoCodec = (typeof REMOTE_STREAM_VIDEO_CODECS)[number];

export const REMOTE_STREAM_MEDIA_MODES = ["h264", "vp9", "jpeg"] as const;
export type RemoteStreamMediaMode = (typeof REMOTE_STREAM_MEDIA_MODES)[number];

export const REMOTE_STREAM_QUALITIES = ["low", "balanced", "high"] as const;
export type RemoteStreamQuality = (typeof REMOTE_STREAM_QUALITIES)[number];

export const REMOTE_STREAM_CHUNK_TYPES = ["key", "delta"] as const;
export type RemoteStreamChunkType = (typeof REMOTE_STREAM_CHUNK_TYPES)[number];

export const REMOTE_STREAM_AVC_FORMATS = ["annexb", "avc"] as const;
export type RemoteStreamAvcFormat = (typeof REMOTE_STREAM_AVC_FORMATS)[number];

export const REMOTE_STREAM_KEYFRAME_REASONS = [
  "subscribe",
  "resubscribe",
  "decoder-recovery",
  "packet-loss",
  "backpressure",
  "quality-change",
] as const;
export type RemoteStreamKeyframeReason = (typeof REMOTE_STREAM_KEYFRAME_REASONS)[number];

export const REMOTE_STREAM_FALLBACK_REASONS = [
  "webcodecs-unsupported",
  "codec-unsupported",
  "encoder-init-failed",
  "encoder-error",
  "decoder-init-failed",
  "decoder-error",
  "capture-unavailable",
  "offscreen-capture",
  "viewer-fallback",
] as const;
export type RemoteStreamFallbackReason = (typeof REMOTE_STREAM_FALLBACK_REASONS)[number];

export const REMOTE_STREAM_END_REASONS = [
  "target-closed",
  "sending-disabled",
  "unauthorized",
  "publisher-disconnected",
  "superseded",
] as const;
export type RemoteStreamEndReason = (typeof REMOTE_STREAM_END_REASONS)[number];

export const REMOTE_STREAM_TARGET_STATUSES = [
  "starting",
  "live",
  "fallback",
  "paused",
  "ended",
] as const;
export type RemoteStreamTargetStatus = (typeof REMOTE_STREAM_TARGET_STATUSES)[number];

export const REMOTE_STREAM_ERROR_CODES = [
  "invalid_packet",
  "unsupported_version",
  "target_unavailable",
  "unauthorized",
  "busy",
  "rate_limited",
] as const;
export type RemoteStreamErrorCode = (typeof REMOTE_STREAM_ERROR_CODES)[number];

export const REMOTE_STREAM_ENVELOPE_HEADER_BYTES = 16;
export const REMOTE_STREAM_MAX_HEADER_BYTES = 8 * 1024;
export const REMOTE_STREAM_MAX_DECODER_DESCRIPTION_BYTES = 64 * 1024;
export const REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const REMOTE_STREAM_MAX_PACKET_BYTES =
  REMOTE_STREAM_ENVELOPE_HEADER_BYTES
  + REMOTE_STREAM_MAX_HEADER_BYTES
  + REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES;

export const REMOTE_STREAM_TARGET_ID_MAX_LENGTH = 128;
export const REMOTE_STREAM_MAX_SUBSCRIPTIONS = 16;
export const REMOTE_STREAM_MAX_DIMENSION = 16_384;
export const REMOTE_STREAM_MAX_CODEC_STRING_LENGTH = 64;
export const REMOTE_STREAM_MAX_ERROR_DETAIL_LENGTH = 512;
export const REMOTE_STREAM_MAX_VIEWER_COUNT = 1024;

export interface RemoteStreamQualityProfile {
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly maxFps: number;
  readonly targetBitrateBps: number;
  /** Output JPEG quality (1..100) for fallback frames. */
  readonly jpegQuality: number;
  /** Minimum interval between fallback JPEG frames in milliseconds. */
  readonly jpegIntervalMs: number;
}

export const REMOTE_STREAM_QUALITY_PROFILES: Readonly<Record<RemoteStreamQuality, RemoteStreamQualityProfile>> = {
  low: {
    maxWidth: 960,
    maxHeight: 1200,
    maxFps: 15,
    targetBitrateBps: 900_000,
    jpegQuality: 50,
    jpegIntervalMs: 100,
  },
  balanced: {
    maxWidth: 1280,
    maxHeight: 1600,
    maxFps: 30,
    targetBitrateBps: 2_500_000,
    jpegQuality: 72,
    jpegIntervalMs: 50,
  },
  high: {
    maxWidth: 1920,
    maxHeight: 2400,
    maxFps: 30,
    targetBitrateBps: 5_000_000,
    jpegQuality: 85,
    jpegIntervalMs: 33,
  },
};

export interface RemoteStreamTargetRef {
  readonly channel: RemoteStreamChannel;
  /**
   * Channel target key:
   * - `browser` viewer side: `tabId`; publisher side: `viewId` (translated by core adapter, never exposed to viewers).
   * - `computer-use` both sides: multi-window capture `targetId`.
   */
  readonly targetId: string;
}

export interface RemoteStreamCapabilities {
  /** Supported WebCodecs codecs in preference order; empty array means JPEG fallback only. */
  readonly codecs: readonly RemoteStreamVideoCodec[];
  readonly jpeg: boolean;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
}

export interface RemoteStreamHelloMessage {
  readonly type: "hello";
  readonly version: typeof REMOTE_STREAM_PROTOCOL_VERSION;
  readonly capabilities: RemoteStreamCapabilities;
}

export interface RemoteStreamHelloAckMessage {
  readonly type: "hello-ack";
  readonly version: typeof REMOTE_STREAM_PROTOCOL_VERSION;
  readonly capabilities: RemoteStreamCapabilities;
}

export interface RemoteStreamSubscribeMessage extends RemoteStreamTargetRef {
  readonly type: "subscribe";
  readonly quality?: RemoteStreamQuality;
  readonly resumeEpoch?: number;
  readonly resumeSeq?: number;
}

export interface RemoteStreamSubscribedMessage extends RemoteStreamTargetRef {
  readonly type: "subscribed";
  readonly streamEpoch: number;
  readonly mode: RemoteStreamMediaMode;
  readonly quality: RemoteStreamQuality;
}

export interface RemoteStreamUnsubscribeMessage extends RemoteStreamTargetRef {
  readonly type: "unsubscribe";
}

export interface RemoteStreamSetQualityMessage extends RemoteStreamTargetRef {
  readonly type: "set-quality";
  readonly quality: RemoteStreamQuality;
}

export interface RemoteStreamRequestKeyframeMessage extends RemoteStreamTargetRef {
  readonly type: "request-keyframe";
  readonly reason: RemoteStreamKeyframeReason;
}

export interface RemoteStreamFallbackRequestMessage extends RemoteStreamTargetRef {
  readonly type: "fallback-request";
  readonly mode: "jpeg";
  readonly reason: RemoteStreamFallbackReason;
  readonly codec?: RemoteStreamVideoCodec;
}

export interface RemoteStreamStateNoticeMessage extends RemoteStreamTargetRef {
  readonly type: "stream-state";
  readonly streamEpoch: number;
  readonly mode: RemoteStreamMediaMode;
  readonly status: RemoteStreamTargetStatus;
  readonly reason?: RemoteStreamFallbackReason | RemoteStreamEndReason;
}

export interface RemoteStreamTargetDemandMessage extends RemoteStreamTargetRef {
  readonly type: "target-demand";
  readonly viewerCount: number;
  /** Single negotiated encoding mode for this target (`"h264" | "vp9" | "jpeg"`); never dual-encoded. */
  readonly mode: RemoteStreamMediaMode;
  readonly quality: RemoteStreamQuality;
  readonly keyframeRequestSeq: number;
  readonly fallbackReason?: RemoteStreamFallbackReason;
}

export interface RemoteStreamErrorMessage {
  readonly type: "error";
  readonly code: RemoteStreamErrorCode;
  readonly channel?: RemoteStreamChannel;
  readonly targetId?: string;
  readonly detail?: string;
}

export type RemoteStreamViewerControlMessage =
  | RemoteStreamHelloMessage
  | RemoteStreamSubscribeMessage
  | RemoteStreamUnsubscribeMessage
  | RemoteStreamSetQualityMessage
  | RemoteStreamRequestKeyframeMessage
  | RemoteStreamFallbackRequestMessage;

export type RemoteStreamPublisherControlMessage =
  | RemoteStreamHelloMessage
  | RemoteStreamStateNoticeMessage;

export type RemoteStreamHubToViewerMessage =
  | RemoteStreamHelloAckMessage
  | RemoteStreamSubscribedMessage
  | RemoteStreamStateNoticeMessage
  | RemoteStreamErrorMessage;

export type RemoteStreamHubToPublisherMessage =
  | RemoteStreamHelloAckMessage
  | RemoteStreamTargetDemandMessage
  | RemoteStreamRequestKeyframeMessage
  | RemoteStreamErrorMessage;

export type RemoteStreamControlMessage =
  | RemoteStreamViewerControlMessage
  | RemoteStreamPublisherControlMessage
  | RemoteStreamHubToViewerMessage
  | RemoteStreamHubToPublisherMessage;

/** Optional viewport CSS size preserved for exact remote browser pointer coordinate mapping. */
export interface RemoteStreamViewportMeta {
  readonly cssWidth?: number;
  readonly cssHeight?: number;
}

export interface RemoteStreamDecoderConfigHeader extends RemoteStreamTargetRef, RemoteStreamViewportMeta {
  readonly streamEpoch: number;
  readonly codec: RemoteStreamVideoCodec;
  /** RFC 6381 WebCodecs codec string (for example `avc1.42001f` or `vp09.00.10.08`). */
  readonly codecString: string;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly displayAspectWidth?: number;
  readonly displayAspectHeight?: number;
  readonly avcFormat?: RemoteStreamAvcFormat;
  readonly hardwareAccelerated?: boolean;
}

export interface RemoteStreamVideoChunkHeader extends RemoteStreamTargetRef, RemoteStreamViewportMeta {
  readonly streamEpoch: number;
  readonly seq: number;
  readonly codec: RemoteStreamVideoCodec;
  readonly chunkType: RemoteStreamChunkType;
  /** Media timestamp in microseconds (WebCodecs `EncodedVideoChunk.timestamp`). */
  readonly timestampUs: number;
  readonly durationUs?: number;
  /** Publisher wall-clock capture timestamp in ms for end-to-end latency telemetry. */
  readonly capturedAtMs: number;
  readonly width: number;
  readonly height: number;
}

export interface RemoteStreamJpegFrameHeader extends RemoteStreamTargetRef, RemoteStreamViewportMeta {
  readonly streamEpoch: number;
  readonly seq: number;
  /** Publisher wall-clock capture timestamp in ms for latency and staleness tracking. */
  readonly capturedAtMs: number;
  readonly width: number;
  readonly height: number;
}

export type RemoteStreamPacket =
  | { readonly kind: "control"; readonly message: RemoteStreamControlMessage }
  | { readonly kind: "decoder-config"; readonly header: RemoteStreamDecoderConfigHeader; readonly description: Uint8Array }
  | { readonly kind: "video-chunk"; readonly header: RemoteStreamVideoChunkHeader; readonly data: Uint8Array }
  | { readonly kind: "jpeg"; readonly header: RemoteStreamJpegFrameHeader; readonly data: Uint8Array };

export interface RemoteStreamViewerDemand {
  readonly capabilities: RemoteStreamCapabilities;
  readonly quality?: RemoteStreamQuality;
  /** Set only for WebCodecs decode/init failure, never for per-viewer slow-consumer backpressure. */
  readonly fallbackToJpeg?: boolean;
  readonly fallbackReason?: RemoteStreamFallbackReason;
}

export interface RemoteStreamNegotiatedTarget {
  readonly mode: RemoteStreamMediaMode;
  readonly fallbackReason?: RemoteStreamFallbackReason;
}

const SAFE_TARGET_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const SAFE_CODEC_STRING = /^[A-Za-z0-9._-]{1,64}$/u;
const QUALITY_RANK: Readonly<Record<RemoteStreamQuality, number>> = {
  low: 0,
  balanced: 1,
  high: 2,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isDimension(value: unknown): value is number {
  return isPositiveSafeInt(value) && value <= REMOTE_STREAM_MAX_DIMENSION;
}

function isOptionalDimensionPair(width: unknown, height: unknown): boolean {
  if (width === undefined && height === undefined) return true;
  return isDimension(width) && isDimension(height);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

export function isRemoteStreamEndpointRole(value: unknown): value is RemoteStreamEndpointRole {
  return value === "viewer" || value === "publisher";
}

export function isRemoteStreamChannel(value: unknown): value is RemoteStreamChannel {
  return value === "browser" || value === "computer-use";
}

export function isRemoteStreamTargetId(value: unknown): value is string {
  return typeof value === "string" && value.length <= REMOTE_STREAM_TARGET_ID_MAX_LENGTH && SAFE_TARGET_ID.test(value);
}

export function isRemoteStreamVideoCodec(value: unknown): value is RemoteStreamVideoCodec {
  return value === "h264" || value === "vp9";
}

export function isRemoteStreamMediaMode(value: unknown): value is RemoteStreamMediaMode {
  return value === "h264" || value === "vp9" || value === "jpeg";
}

export function isRemoteStreamQuality(value: unknown): value is RemoteStreamQuality {
  return value === "low" || value === "balanced" || value === "high";
}

export function isRemoteStreamChunkType(value: unknown): value is RemoteStreamChunkType {
  return value === "key" || value === "delta";
}

export function isRemoteStreamAvcFormat(value: unknown): value is RemoteStreamAvcFormat {
  return value === "annexb" || value === "avc";
}

export function isRemoteStreamKeyframeReason(value: unknown): value is RemoteStreamKeyframeReason {
  return value === "subscribe"
    || value === "resubscribe"
    || value === "decoder-recovery"
    || value === "packet-loss"
    || value === "backpressure"
    || value === "quality-change";
}

export function isRemoteStreamFallbackReason(value: unknown): value is RemoteStreamFallbackReason {
  return value === "webcodecs-unsupported"
    || value === "codec-unsupported"
    || value === "encoder-init-failed"
    || value === "encoder-error"
    || value === "decoder-init-failed"
    || value === "decoder-error"
    || value === "capture-unavailable"
    || value === "offscreen-capture"
    || value === "viewer-fallback";
}

export function isRemoteStreamEndReason(value: unknown): value is RemoteStreamEndReason {
  return value === "target-closed"
    || value === "sending-disabled"
    || value === "unauthorized"
    || value === "publisher-disconnected"
    || value === "superseded";
}

export function isRemoteStreamTargetStatus(value: unknown): value is RemoteStreamTargetStatus {
  return value === "starting"
    || value === "live"
    || value === "fallback"
    || value === "paused"
    || value === "ended";
}

export function isRemoteStreamErrorCode(value: unknown): value is RemoteStreamErrorCode {
  return value === "invalid_packet"
    || value === "unsupported_version"
    || value === "target_unavailable"
    || value === "unauthorized"
    || value === "busy"
    || value === "rate_limited";
}

export function isRemoteStreamCapabilities(value: unknown): value is RemoteStreamCapabilities {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, CAPABILITIES_KEYS)) return false;
  if (!Array.isArray(value.codecs) || value.codecs.length > REMOTE_STREAM_VIDEO_CODECS.length) return false;
  const seen = new Set<string>();
  for (const codec of value.codecs) {
    if (!isRemoteStreamVideoCodec(codec) || seen.has(codec)) return false;
    seen.add(codec);
  }
  if (typeof value.jpeg !== "boolean") return false;
  if (!isOptionalDimensionPair(value.maxWidth, value.maxHeight)) return false;
  return true;
}

const CAPABILITIES_KEYS = new Set(["codecs", "jpeg", "maxWidth", "maxHeight"]);
const HELLO_KEYS = new Set(["type", "version", "capabilities"]);
const SUBSCRIBE_KEYS = new Set(["type", "channel", "targetId", "quality", "resumeEpoch", "resumeSeq"]);
const SUBSCRIBED_KEYS = new Set(["type", "channel", "targetId", "streamEpoch", "mode", "quality"]);
const UNSUBSCRIBE_KEYS = new Set(["type", "channel", "targetId"]);
const SET_QUALITY_KEYS = new Set(["type", "channel", "targetId", "quality"]);
const REQUEST_KEYFRAME_KEYS = new Set(["type", "channel", "targetId", "reason"]);
const FALLBACK_REQUEST_KEYS = new Set(["type", "channel", "targetId", "mode", "reason", "codec"]);
const STREAM_STATE_KEYS = new Set(["type", "channel", "targetId", "streamEpoch", "mode", "status", "reason"]);
const TARGET_DEMAND_KEYS = new Set([
  "type",
  "channel",
  "targetId",
  "viewerCount",
  "mode",
  "quality",
  "keyframeRequestSeq",
  "fallbackReason",
]);
const ERROR_KEYS = new Set(["type", "code", "channel", "targetId", "detail"]);
const DECODER_CONFIG_KEYS = new Set([
  "channel",
  "targetId",
  "streamEpoch",
  "codec",
  "codecString",
  "codedWidth",
  "codedHeight",
  "cssWidth",
  "cssHeight",
  "displayAspectWidth",
  "displayAspectHeight",
  "avcFormat",
  "hardwareAccelerated",
]);
const VIDEO_CHUNK_KEYS = new Set([
  "channel",
  "targetId",
  "streamEpoch",
  "seq",
  "codec",
  "chunkType",
  "timestampUs",
  "durationUs",
  "capturedAtMs",
  "width",
  "height",
  "cssWidth",
  "cssHeight",
]);
const JPEG_FRAME_KEYS = new Set([
  "channel",
  "targetId",
  "streamEpoch",
  "seq",
  "capturedAtMs",
  "width",
  "height",
  "cssWidth",
  "cssHeight",
]);

export function isRemoteStreamControlMessage(value: unknown): value is RemoteStreamControlMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "hello":
    case "hello-ack":
      return hasOnlyKeys(value, HELLO_KEYS)
        && value.version === REMOTE_STREAM_PROTOCOL_VERSION
        && isRemoteStreamCapabilities(value.capabilities);
    case "subscribe":
      return hasOnlyKeys(value, SUBSCRIBE_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId)
        && (value.quality === undefined || isRemoteStreamQuality(value.quality))
        && (value.resumeEpoch === undefined || isNonNegativeSafeInt(value.resumeEpoch))
        && (value.resumeSeq === undefined || (value.resumeEpoch !== undefined && isNonNegativeSafeInt(value.resumeSeq)));
    case "subscribed":
      return hasOnlyKeys(value, SUBSCRIBED_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId)
        && isNonNegativeSafeInt(value.streamEpoch)
        && isRemoteStreamMediaMode(value.mode)
        && isRemoteStreamQuality(value.quality);
    case "unsubscribe":
      return hasOnlyKeys(value, UNSUBSCRIBE_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId);
    case "set-quality":
      return hasOnlyKeys(value, SET_QUALITY_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId)
        && isRemoteStreamQuality(value.quality);
    case "request-keyframe":
      return hasOnlyKeys(value, REQUEST_KEYFRAME_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId)
        && isRemoteStreamKeyframeReason(value.reason);
    case "fallback-request":
      return hasOnlyKeys(value, FALLBACK_REQUEST_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId)
        && value.mode === "jpeg"
        && isRemoteStreamFallbackReason(value.reason)
        && (value.codec === undefined || isRemoteStreamVideoCodec(value.codec));
    case "stream-state":
      return hasOnlyKeys(value, STREAM_STATE_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId)
        && isNonNegativeSafeInt(value.streamEpoch)
        && isRemoteStreamMediaMode(value.mode)
        && isRemoteStreamTargetStatus(value.status)
        && (value.reason === undefined
          || (value.status === "ended"
            ? isRemoteStreamEndReason(value.reason)
            : value.status === "fallback"
              ? isRemoteStreamFallbackReason(value.reason)
              : false));
    case "target-demand":
      return hasOnlyKeys(value, TARGET_DEMAND_KEYS)
        && isRemoteStreamChannel(value.channel)
        && isRemoteStreamTargetId(value.targetId)
        && isNonNegativeSafeInt(value.viewerCount)
        && value.viewerCount <= REMOTE_STREAM_MAX_VIEWER_COUNT
        && isRemoteStreamMediaMode(value.mode)
        && isRemoteStreamQuality(value.quality)
        && isNonNegativeSafeInt(value.keyframeRequestSeq)
        && (value.fallbackReason === undefined
          || (value.mode === "jpeg" && isRemoteStreamFallbackReason(value.fallbackReason)));
    case "error":
      return hasOnlyKeys(value, ERROR_KEYS)
        && isRemoteStreamErrorCode(value.code)
        && (value.channel === undefined || isRemoteStreamChannel(value.channel))
        && (value.targetId === undefined || (value.channel !== undefined && isRemoteStreamTargetId(value.targetId)))
        && (value.detail === undefined
          || (typeof value.detail === "string" && value.detail.length <= REMOTE_STREAM_MAX_ERROR_DETAIL_LENGTH));
    default:
      return false;
  }
}

export function isRemoteStreamDecoderConfigHeader(value: unknown): value is RemoteStreamDecoderConfigHeader {
  if (!isRecord(value) || !hasOnlyKeys(value, DECODER_CONFIG_KEYS)) return false;
  return isRemoteStreamChannel(value.channel)
    && isRemoteStreamTargetId(value.targetId)
    && isNonNegativeSafeInt(value.streamEpoch)
    && isRemoteStreamVideoCodec(value.codec)
    && typeof value.codecString === "string"
    && value.codecString.length <= REMOTE_STREAM_MAX_CODEC_STRING_LENGTH
    && SAFE_CODEC_STRING.test(value.codecString)
    && isDimension(value.codedWidth)
    && isDimension(value.codedHeight)
    && isOptionalDimensionPair(value.cssWidth, value.cssHeight)
    && isOptionalDimensionPair(value.displayAspectWidth, value.displayAspectHeight)
    && (value.avcFormat === undefined || isRemoteStreamAvcFormat(value.avcFormat))
    && (value.hardwareAccelerated === undefined || typeof value.hardwareAccelerated === "boolean");
}

export function isRemoteStreamVideoChunkHeader(value: unknown): value is RemoteStreamVideoChunkHeader {
  if (!isRecord(value) || !hasOnlyKeys(value, VIDEO_CHUNK_KEYS)) return false;
  return isRemoteStreamChannel(value.channel)
    && isRemoteStreamTargetId(value.targetId)
    && isNonNegativeSafeInt(value.streamEpoch)
    && isPositiveSafeInt(value.seq)
    && isRemoteStreamVideoCodec(value.codec)
    && isRemoteStreamChunkType(value.chunkType)
    && isNonNegativeSafeInt(value.timestampUs)
    && (value.durationUs === undefined || isNonNegativeSafeInt(value.durationUs))
    && isNonNegativeSafeInt(value.capturedAtMs)
    && isDimension(value.width)
    && isDimension(value.height)
    && isOptionalDimensionPair(value.cssWidth, value.cssHeight);
}

export function isRemoteStreamJpegFrameHeader(value: unknown): value is RemoteStreamJpegFrameHeader {
  if (!isRecord(value) || !hasOnlyKeys(value, JPEG_FRAME_KEYS)) return false;
  return isRemoteStreamChannel(value.channel)
    && isRemoteStreamTargetId(value.targetId)
    && isNonNegativeSafeInt(value.streamEpoch)
    && isPositiveSafeInt(value.seq)
    && isNonNegativeSafeInt(value.capturedAtMs)
    && isDimension(value.width)
    && isDimension(value.height)
    && isOptionalDimensionPair(value.cssWidth, value.cssHeight);
}

/** Stable map key combining channel and targetId without ambiguity across features. */
export function remoteStreamTargetKey(ref: RemoteStreamTargetRef): string {
  return `${ref.channel}:${ref.targetId}`;
}

export function sameRemoteStreamTarget(a: RemoteStreamTargetRef | null, b: RemoteStreamTargetRef | null): boolean {
  return a !== null && b !== null && a.channel === b.channel && a.targetId === b.targetId;
}

/**
 * Negotiate a single encoding mode for one target (no dual encoding).
 * - Picks the first publisher codec supported by every authorized active viewer.
 * - Falls back to `"jpeg"` for this target only when no common codec exists or an authorized
 *   viewer reports decode/init failure.
 * - Never auto-promotes back from `"jpeg"` while the same active demand continues (`previous.active`).
 */
export function negotiateRemoteStreamTarget(
  publisher: RemoteStreamCapabilities,
  viewers: readonly RemoteStreamViewerDemand[],
  previous?: {
    readonly active: boolean;
    readonly mode: RemoteStreamMediaMode;
    readonly fallbackReason?: RemoteStreamFallbackReason;
  },
): RemoteStreamNegotiatedTarget {
  if (viewers.length === 0) {
    return { mode: "jpeg" };
  }
  if (previous?.active === true && previous.mode === "jpeg") {
    return {
      mode: "jpeg",
      fallbackReason: previous.fallbackReason ?? "viewer-fallback",
    };
  }
  if (publisher.codecs.length === 0) {
    return { mode: "jpeg", fallbackReason: "webcodecs-unsupported" };
  }
  for (const viewer of viewers) {
    if (viewer.fallbackToJpeg === true) {
      return { mode: "jpeg", fallbackReason: viewer.fallbackReason ?? "viewer-fallback" };
    }
  }
  for (const viewer of viewers) {
    if (viewer.capabilities.codecs.length === 0) {
      return { mode: "jpeg", fallbackReason: "webcodecs-unsupported" };
    }
  }
  for (const codec of publisher.codecs) {
    if (viewers.every((viewer) => viewer.capabilities.codecs.includes(codec))) {
      return { mode: codec };
    }
  }
  return { mode: "jpeg", fallbackReason: "codec-unsupported" };
}

/** Pick the highest quality profile requested across active viewers of a target. */
export function pickRemoteStreamQuality(
  qualities: readonly (RemoteStreamQuality | null | undefined)[],
  fallback: RemoteStreamQuality = "balanced",
): RemoteStreamQuality {
  let best: RemoteStreamQuality | null = null;
  for (const candidate of qualities) {
    if (candidate === null || candidate === undefined) continue;
    if (best === null || QUALITY_RANK[candidate] > QUALITY_RANK[best]) {
      best = candidate;
    }
  }
  return best ?? fallback;
}
