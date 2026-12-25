/**
 * Per-target WebCodecs + JPEG fallback media encoder for managed Desktop streaming.
 *
 * Shared single implementation for BOTH:
 * - Fleet Browser raw BGRA `VideoFrame` streams (`webContents.beginFrameSubscription` -> `ReadableStream<VideoFrameLike>`)
 * - Computer Use multi-window `MediaStream` tracks (`MediaStreamTrackProcessor`)
 * Each target owns its own independent `VideoEncoder`, cloned `lastFrame` reference,
 * `streamEpoch`, and `seq` counter so targets never mix.
 *
 * Track ownership invariant:
 * - Borrowed tracks (`ownsStream: false`, Computer Use local preview tracks) are NEVER stopped;
 *   we only cancel our `MediaStreamTrackProcessor` reader and close our `VideoFrame` instances.
 * - Raw frame streams (`frameStream`) have no `MediaStreamTrack`; every `VideoFrame` is closed
 *   deterministically after encode/stop and consumed frames invoke `onFrameConsumed` for Main backpressure.
 */

import {
  REMOTE_STREAM_QUALITY_PROFILES,
  type RemoteStreamChannel,
  type RemoteStreamDecoderConfigHeader,
  type RemoteStreamMediaMode,
  type RemoteStreamQuality,
  type RemoteStreamVideoCodec,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import { encodeRemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/wire";

export interface TargetViewportMeta {
  readonly cssWidth?: number;
  readonly cssHeight?: number;
}

export interface VideoFrameLike {
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly displayWidth?: number;
  readonly displayHeight?: number;
  readonly timestamp: number;
  readonly duration?: number | null;
  clone(): VideoFrameLike;
  close(): void;
}

export interface EncodedVideoChunkLike {
  readonly type: "key" | "delta";
  readonly timestamp: number;
  readonly duration?: number | null;
  readonly byteLength: number;
  copyTo(destination: AllowSharedBufferSource): void;
}

export interface EncodedVideoChunkMetadataLike {
  readonly decoderConfig?: {
    readonly codec?: string;
    readonly codedWidth?: number;
    readonly codedHeight?: number;
    readonly displayAspectWidth?: number;
    readonly displayAspectHeight?: number;
    readonly description?: AllowSharedBufferSource;
  };
}

export interface VideoEncoderLike {
  readonly state: string;
  readonly encodeQueueSize: number;
  configure(config: VideoEncoderConfig): void;
  encode(frame: VideoFrameLike, options?: { readonly keyFrame?: boolean }): void;
  flush?(): Promise<void>;
  close(): void;
}

export interface VideoEncoderConstructorLike {
  new (init: {
    readonly output: (chunk: EncodedVideoChunkLike, metadata?: EncodedVideoChunkMetadataLike) => void;
    readonly error: (error: unknown) => void;
  }): VideoEncoderLike;
  isConfigSupported?(config: VideoEncoderConfig): Promise<{ readonly supported?: boolean; readonly config?: VideoEncoderConfig }>;
}

export interface TrackProcessorLike {
  readonly readable: ReadableStream<VideoFrameLike>;
}

export interface TrackProcessorConstructorLike {
  new (init: { readonly track: MediaStreamTrack }): TrackProcessorLike;
}

export interface TargetEncoderCallbacks {
  readonly sendPacket: (packet: Uint8Array) => void;
  readonly onKeyframeEmitted: (streamEpoch: number) => void;
  readonly onEncoderFailed: (
    streamEpoch: number,
    codec: RemoteStreamVideoCodec,
    reason: "encoder-init-failed" | "encoder-error",
  ) => void;
  readonly onCaptureUnavailable: (streamEpoch: number, reason: "capture-unavailable" | "offscreen-capture") => void;
}

export interface TargetEncoderEnv {
  readonly VideoEncoder?: VideoEncoderConstructorLike;
  readonly MediaStreamTrackProcessor?: TrackProcessorConstructorLike;
  readonly encodeJpegFrame?: (
    frame: VideoFrameLike,
    width: number,
    height: number,
    jpegQuality: number,
  ) => Promise<Uint8Array | null>;
  readonly now?: () => number;
  readonly setTimeout?: (cb: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
  /** Maximum wait for first GPU frame on a newly started self-opened browser tab track. */
  readonly initialFrameTimeoutMs?: number;
}

export interface TargetEncoderStartBase {
  readonly channel: RemoteStreamChannel;
  readonly targetId: string;
  readonly streamEpoch: number;
  readonly mode: RemoteStreamMediaMode;
  readonly quality: RemoteStreamQuality;
  readonly viewport?: TargetViewportMeta;
  /** Arm the initial usable-frame safety timeout (e.g. 2s browser tab fallback). */
  readonly expectInitialFrameTimeout?: boolean;
}

export type TargetEncoderStartOptions =
  | (TargetEncoderStartBase & {
      readonly track: MediaStreamTrack;
      readonly frameStream?: undefined;
      /** True only for self-opened streams; false for borrowed Computer Use tracks. */
      readonly ownsStream: boolean;
      readonly ownedStream?: MediaStream | null;
      readonly preScaled?: boolean;
      readonly skipInputFpsThrottle?: boolean;
      readonly onFrameConsumed?: (frame: VideoFrameLike) => void;
    })
  | (TargetEncoderStartBase & {
      readonly track?: undefined;
      /** Pre-paced `ReadableStream<VideoFrameLike>` (e.g. Browser raw BGRA presentation frames). */
      readonly frameStream: ReadableStream<VideoFrameLike>;
      readonly ownsStream?: false;
      readonly ownedStream?: null;
      /** True when Main already scaled frames within the quality pixel cap (avoids double-scaling). */
      readonly preScaled?: boolean;
      /** True when Main already paced input FPS (avoids double-throttling / 30→15fps aliasing). */
      readonly skipInputFpsThrottle?: boolean;
      /** Invoked after each incoming frame has been validly consumed (for Main credit/ack). */
      readonly onFrameConsumed?: (frame: VideoFrameLike) => void;
    });

const MAX_ENCODE_QUEUE_SIZE = 2;
const DEFAULT_INITIAL_FRAME_TIMEOUT_MS = 2_000;

export const CODEC_CANDIDATES: Readonly<Record<RemoteStreamVideoCodec, readonly string[]>> = {
  h264: ["avc1.42e01f", "avc1.42001f", "avc1.4d0028"],
  vp9: ["vp09.00.10.08", "vp09.00.20.08"],
};

function makeEvenDimension(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : Math.max(2, rounded - 1);
}

/**
 * Fit within the quality profile's width and height without stretching or upscaling.
 */
export function computeEncodedDimensions(
  sourceWidth: number,
  sourceHeight: number,
  quality: RemoteStreamQuality,
): { readonly width: number; readonly height: number } {
  const profile = REMOTE_STREAM_QUALITY_PROFILES[quality];
  const srcW = Math.max(2, Math.round(sourceWidth));
  const srcH = Math.max(2, Math.round(sourceHeight));
  const scale = Math.min(1, profile.maxWidth / srcW, profile.maxHeight / srcH);
  return {
    width: makeEvenDimension(srcW * scale),
    height: makeEvenDimension(srcH * scale),
  };
}

function toUint8Array(source: AllowSharedBufferSource | undefined): Uint8Array {
  if (!source) return new Uint8Array(0);
  if (source instanceof Uint8Array) {
    const copy = new Uint8Array(source.byteLength);
    copy.set(source);
    return copy;
  }
  if (ArrayBuffer.isView(source)) {
    const view = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy;
  }
  return new Uint8Array(source.slice(0));
}

export async function defaultEncodeJpegFrame(
  frame: VideoFrameLike,
  width: number,
  height: number,
  jpegQuality: number,
): Promise<Uint8Array | null> {
  if (typeof OffscreenCanvas === "undefined") return null;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(frame as unknown as CanvasImageSource, 0, 0, width, height);
  const blob = await canvas.convertToBlob({
    type: "image/jpeg",
    quality: Math.min(1, Math.max(0.05, jpegQuality / 100)),
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.byteLength < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return null;
  }
  return bytes;
}

export interface ResolvedVideoEncoderConfig {
  readonly config: VideoEncoderConfig;
  readonly codecString: string;
  readonly hardwareAccelerated: boolean;
  readonly avcFormat?: "annexb" | "avc";
}

export async function selectVideoEncoderConfig(
  VideoEncoderCtor: VideoEncoderConstructorLike,
  codec: RemoteStreamVideoCodec,
  width: number,
  height: number,
  quality: RemoteStreamQuality,
): Promise<ResolvedVideoEncoderConfig | null> {
  const profile = REMOTE_STREAM_QUALITY_PROFILES[quality];
  const candidates = CODEC_CANDIDATES[codec];
  const accelerations: readonly HardwareAcceleration[] = ["prefer-hardware", "no-preference"];

  for (const hardwareAcceleration of accelerations) {
    for (const codecString of candidates) {
      const config: VideoEncoderConfig = {
        codec: codecString,
        width,
        height,
        bitrate: profile.targetBitrateBps,
        framerate: profile.maxFps,
        latencyMode: "realtime",
        bitrateMode: "variable",
        hardwareAcceleration,
        ...(codec === "h264" ? { avc: { format: "annexb" as const } } : {}),
      };
      if (typeof VideoEncoderCtor.isConfigSupported !== "function") {
        return {
          config,
          codecString,
          hardwareAccelerated: hardwareAcceleration === "prefer-hardware",
          ...(codec === "h264" ? { avcFormat: "annexb" as const } : {}),
        };
      }
      try {
        const support = await VideoEncoderCtor.isConfigSupported(config);
        if (support?.supported) {
          return {
            config: support.config ?? config,
            codecString,
            hardwareAccelerated: hardwareAcceleration === "prefer-hardware",
            ...(codec === "h264" ? { avcFormat: "annexb" as const } : {}),
          };
        }
      } catch {
        // Try next candidate.
      }
    }
  }
  return null;
}

export interface TargetStreamEncoder {
  readonly channel: RemoteStreamChannel;
  readonly targetId: string;
  readonly streamEpoch: number;
  readonly mode: RemoteStreamMediaMode;
  readonly track: MediaStreamTrack | null;
  reconfigureQuality(quality: RemoteStreamQuality): void;
  updateViewport(viewport: TargetViewportMeta): void;
  requestKeyframe(): void;
  stop(): void;
}

export function createTargetStreamEncoder(
  start: TargetEncoderStartOptions,
  callbacks: TargetEncoderCallbacks,
  env: TargetEncoderEnv = {},
): TargetStreamEncoder {
  const now = env.now ?? (() => Date.now());
  const schedule = env.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const cancelTimer = env.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const encodeJpeg = env.encodeJpegFrame ?? defaultEncodeJpegFrame;
  const initialFrameTimeoutMs = env.initialFrameTimeoutMs ?? DEFAULT_INITIAL_FRAME_TIMEOUT_MS;
  const VideoEncoderCtor = env.VideoEncoder
    ?? (typeof globalThis.VideoEncoder === "function"
      ? (globalThis.VideoEncoder as unknown as VideoEncoderConstructorLike)
      : undefined);
  const TrackProcessorCtor = env.MediaStreamTrackProcessor
    ?? (typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === "function"
      ? ((globalThis as unknown as { MediaStreamTrackProcessor: TrackProcessorConstructorLike }).MediaStreamTrackProcessor)
      : undefined);

  let stopped = false;
  let quality: RemoteStreamQuality = start.quality;
  let viewport: TargetViewportMeta = start.viewport ? { ...start.viewport } : {};
  let seq = 0;
  let pendingKeyframe = start.mode !== "jpeg";
  let sendConfigBeforeNextKey = false;
  let lastFrameAtMs = 0;
  let lastFrame: VideoFrameLike | null = null;
  let sawUsableOutput = false;
  let initialFrameTimer: unknown = null;

  // VideoEncoder state (per target, independent)
  let encoder: VideoEncoderLike | null = null;
  let configuredWidth = 0;
  let configuredHeight = 0;
  let configuredQuality: RemoteStreamQuality | null = null;
  let configuredCodecString: string | null = null;
  let configuredHardware = false;
  let configuredAvcFormat: "annexb" | "avc" | undefined;
  let configuring: Promise<boolean> | null = null;
  let lastDecoderConfig: { readonly header: RemoteStreamDecoderConfigHeader; readonly description: Uint8Array } | null = null;
  let lastTimestampUs = -1;

  // JPEG fallback encoding guard (single in-flight convertToBlob)
  let jpegEncoding = false;
  let jpegDirty = false;
  let lastSentJpeg: Uint8Array | null = null;

  // MediaStreamTrackProcessor reader
  let reader: ReadableStreamDefaultReader<VideoFrameLike> | null = null;

  const clearInitialTimer = (): void => {
    if (initialFrameTimer !== null) {
      cancelTimer(initialFrameTimer);
      initialFrameTimer = null;
    }
  };

  const replaceLastFrame = (frame: VideoFrameLike): void => {
    let cloned: VideoFrameLike | null = null;
    try {
      cloned = frame.clone();
    } catch {
      cloned = null;
    }
    if (lastFrame !== null) {
      try {
        lastFrame.close();
      } catch {
        // Ignore already-closed frame.
      }
    }
    lastFrame = cloned;
  };

  const closeLastFrame = (): void => {
    if (lastFrame !== null) {
      try {
        lastFrame.close();
      } catch {
        // Ignore already-closed frame.
      }
      lastFrame = null;
    }
  };

  const closeEncoder = (): void => {
    const active = encoder;
    encoder = null;
    configuredWidth = 0;
    configuredHeight = 0;
    configuredQuality = null;
    if (active) {
      try {
        if (active.state !== "closed") active.close();
      } catch {
        // Ignore close errors.
      }
    }
  };

  const currentViewportFields = (): TargetViewportMeta =>
    viewport.cssWidth !== undefined && viewport.cssHeight !== undefined
      ? { cssWidth: viewport.cssWidth, cssHeight: viewport.cssHeight }
      : {};

  const emitDecoderConfig = (
    header: RemoteStreamDecoderConfigHeader,
    description: Uint8Array,
  ): void => {
    if (stopped) return;
    lastDecoderConfig = { header, description };
    const encoded = encodeRemoteStreamPacket({
      kind: "decoder-config",
      header,
      description,
    });
    callbacks.sendPacket(encoded);
  };

  const emitVideoChunk = (chunk: EncodedVideoChunkLike, metadata?: EncodedVideoChunkMetadataLike): void => {
    if (stopped || start.mode === "jpeg") return;
    const codec = start.mode;

    if (metadata?.decoderConfig) {
      const cfg = metadata.decoderConfig;
      const codedWidth = Math.max(2, Math.round(cfg.codedWidth ?? configuredWidth));
      const codedHeight = Math.max(2, Math.round(cfg.codedHeight ?? configuredHeight));
      const codecString = typeof cfg.codec === "string" && cfg.codec.length > 0
        ? cfg.codec
        : (configuredCodecString ?? CODEC_CANDIDATES[codec][0]!);
      const description = toUint8Array(cfg.description);
      const header: RemoteStreamDecoderConfigHeader = {
        channel: start.channel,
        targetId: start.targetId,
        streamEpoch: start.streamEpoch,
        codec,
        codecString,
        codedWidth,
        codedHeight,
        ...currentViewportFields(),
        ...(cfg.displayAspectWidth && cfg.displayAspectHeight
          ? { displayAspectWidth: Math.round(cfg.displayAspectWidth), displayAspectHeight: Math.round(cfg.displayAspectHeight) }
          : {}),
        ...(configuredAvcFormat ? { avcFormat: configuredAvcFormat } : {}),
        hardwareAccelerated: configuredHardware,
      };
      emitDecoderConfig(header, description);
      sendConfigBeforeNextKey = false;
    } else if (chunk.type === "key" && (sendConfigBeforeNextKey || lastDecoderConfig === null)) {
      if (lastDecoderConfig !== null) {
        emitDecoderConfig(
          { ...lastDecoderConfig.header, ...currentViewportFields() },
          lastDecoderConfig.description,
        );
      } else if (configuredWidth >= 2 && configuredHeight >= 2) {
        emitDecoderConfig(
          {
            channel: start.channel,
            targetId: start.targetId,
            streamEpoch: start.streamEpoch,
            codec,
            codecString: configuredCodecString ?? CODEC_CANDIDATES[codec][0]!,
            codedWidth: configuredWidth,
            codedHeight: configuredHeight,
            ...currentViewportFields(),
            ...(configuredAvcFormat ? { avcFormat: configuredAvcFormat } : {}),
            hardwareAccelerated: configuredHardware,
          },
          new Uint8Array(0),
        );
      }
      sendConfigBeforeNextKey = false;
    }

    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    if (data.byteLength === 0) return;

    const width = Math.max(2, configuredWidth || lastDecoderConfig?.header.codedWidth || 2);
    const height = Math.max(2, configuredHeight || lastDecoderConfig?.header.codedHeight || 2);
    const rawTs = Number.isFinite(chunk.timestamp) && chunk.timestamp >= 0 ? Math.round(chunk.timestamp) : 0;
    const timestampUs = rawTs > lastTimestampUs ? rawTs : lastTimestampUs + 1;
    lastTimestampUs = timestampUs;

    const packet = encodeRemoteStreamPacket({
      kind: "video-chunk",
      header: {
        channel: start.channel,
        targetId: start.targetId,
        streamEpoch: start.streamEpoch,
        seq: ++seq,
        codec,
        chunkType: chunk.type,
        timestampUs,
        ...(typeof chunk.duration === "number" && Number.isFinite(chunk.duration) && chunk.duration >= 0
          ? { durationUs: Math.round(chunk.duration) }
          : {}),
        capturedAtMs: now(),
        width,
        height,
        ...currentViewportFields(),
      },
      data,
    });
    callbacks.sendPacket(packet);
    if (chunk.type === "key") {
      if (lastDecoderConfig !== null) {
        sawUsableOutput = true;
        clearInitialTimer();
      }
      callbacks.onKeyframeEmitted(start.streamEpoch);
    }
  };

  const failEncoder = (reason: "encoder-init-failed" | "encoder-error"): void => {
    if (stopped || start.mode === "jpeg") return;
    const codec = start.mode;
    stop();
    callbacks.onEncoderFailed(start.streamEpoch, codec, reason);
  };

  const ensureVideoEncoder = async (width: number, height: number): Promise<boolean> => {
    if (stopped || start.mode === "jpeg") return false;
    const codec = start.mode;
    if (
      encoder !== null
      && encoder.state === "configured"
      && configuredWidth === width
      && configuredHeight === height
      && configuredQuality === quality
    ) {
      return true;
    }
    if (configuring) {
      return configuring;
    }
    if (!VideoEncoderCtor) {
      failEncoder("encoder-init-failed");
      return false;
    }

    const work = (async (): Promise<boolean> => {
      const selected = await selectVideoEncoderConfig(VideoEncoderCtor, codec, width, height, quality);
      if (stopped) return false;
      if (!selected) {
        failEncoder("encoder-init-failed");
        return false;
      }
      closeEncoder();
      let created: VideoEncoderLike | null = null;
      try {
        created = new VideoEncoderCtor({
          output: (chunk, metadata) => emitVideoChunk(chunk, metadata),
          error: () => failEncoder("encoder-error"),
        });
        created.configure(selected.config);
        if (stopped) {
          try {
            if (created.state !== "closed") created.close();
          } catch {
            // Ignore close errors during teardown.
          }
          return false;
        }
        encoder = created;
        configuredWidth = width;
        configuredHeight = height;
        configuredQuality = quality;
        configuredCodecString = selected.codecString;
        configuredHardware = selected.hardwareAccelerated;
        configuredAvcFormat = selected.avcFormat;
        pendingKeyframe = true;
        sendConfigBeforeNextKey = true;
        return true;
      } catch {
        if (created !== null && created !== encoder) {
          try {
            if (created.state !== "closed") created.close();
          } catch {
            // Ignore close errors after configure failure.
          }
        }
        failEncoder("encoder-init-failed");
        return false;
      }
    })();

    configuring = work;
    try {
      return await work;
    } finally {
      if (configuring === work) configuring = null;
    }
  };

  const encodeVideoFrameNow = async (frame: VideoFrameLike, forceKey: boolean): Promise<void> => {
    try {
      if (stopped || start.mode === "jpeg") return;
      const srcW = frame.displayWidth ?? frame.codedWidth;
      const srcH = frame.displayHeight ?? frame.codedHeight;
      if (!(srcW >= 2 && srcH >= 2)) return;
      const dims = start.preScaled
        ? { width: makeEvenDimension(srcW), height: makeEvenDimension(srcH) }
        : computeEncodedDimensions(srcW, srcH, quality);
      const ready = await ensureVideoEncoder(dims.width, dims.height);
      if (!ready || stopped || !encoder || encoder.state !== "configured") return;
      const wantKey = forceKey || pendingKeyframe;
      if (!wantKey && encoder.encodeQueueSize >= MAX_ENCODE_QUEUE_SIZE) {
        return;
      }
      pendingKeyframe = false;
      try {
        encoder.encode(frame, { keyFrame: wantKey });
      } catch {
        failEncoder("encoder-error");
      }
    } finally {
      try {
        frame.close();
      } catch {
        // Ignore already-closed frame.
      }
    }
  };

  const encodeJpegFromCachedFrame = async (forceSend = false): Promise<void> => {
    if (stopped || start.mode !== "jpeg" || jpegEncoding || !lastFrame) return;
    jpegEncoding = true;
    jpegDirty = false;
    let workingFrame: VideoFrameLike | null = null;
    try {
      workingFrame = lastFrame.clone();
      const srcW = workingFrame.displayWidth ?? workingFrame.codedWidth;
      const srcH = workingFrame.displayHeight ?? workingFrame.codedHeight;
      if (!(srcW >= 2 && srcH >= 2)) return;
      const dims = computeEncodedDimensions(srcW, srcH, quality);
      const profile = REMOTE_STREAM_QUALITY_PROFILES[quality];
      const jpeg = await encodeJpeg(workingFrame, dims.width, dims.height, profile.jpegQuality);
      if (stopped || !jpeg) return;
      if (
        !forceSend
        && lastSentJpeg !== null
        && lastSentJpeg.byteLength === jpeg.byteLength
        && lastSentJpeg.every((byte, idx) => byte === jpeg[idx])
      ) {
        lastFrameAtMs = now();
        return;
      }
      lastSentJpeg = jpeg;
      lastFrameAtMs = now();
      const packet = encodeRemoteStreamPacket({
        kind: "jpeg",
        header: {
          channel: start.channel,
          targetId: start.targetId,
          streamEpoch: start.streamEpoch,
          seq: ++seq,
          capturedAtMs: lastFrameAtMs,
          width: dims.width,
          height: dims.height,
          ...currentViewportFields(),
        },
        data: jpeg,
      });
      callbacks.sendPacket(packet);
      sawUsableOutput = true;
      clearInitialTimer();
    } catch {
      // Transient JPEG frame error; next frame retries.
    } finally {
      if (workingFrame) {
        try {
          workingFrame.close();
        } catch {
          // Ignore.
        }
      }
      jpegEncoding = false;
      if (!stopped && jpegDirty && lastFrame) {
        const profile = REMOTE_STREAM_QUALITY_PROFILES[quality];
        if (now() - lastFrameAtMs >= profile.jpegIntervalMs) {
          void encodeJpegFromCachedFrame();
        }
      }
    }
  };

  const handleIncomingFrame = async (frame: VideoFrameLike): Promise<void> => {
    if (stopped) {
      try { frame.close(); } catch { /* ignore */ }
      return;
    }
    replaceLastFrame(frame);

    if (start.mode === "jpeg") {
      try { frame.close(); } catch { /* ignore */ }
      const profile = REMOTE_STREAM_QUALITY_PROFILES[quality];
      if (jpegEncoding || (lastFrameAtMs > 0 && now() - lastFrameAtMs < profile.jpegIntervalMs)) {
        jpegDirty = true;
        return;
      }
      await encodeJpegFromCachedFrame();
      return;
    }

    const currentMs = now();
    if (!start.skipInputFpsThrottle) {
      const profile = REMOTE_STREAM_QUALITY_PROFILES[quality];
      const minIntervalMs = Math.max(1, Math.floor(1000 / profile.maxFps));
      if (!pendingKeyframe && lastFrameAtMs > 0 && currentMs - lastFrameAtMs < minIntervalMs) {
        try { frame.close(); } catch { /* ignore */ }
        return;
      }
    }
    lastFrameAtMs = currentMs;
    await encodeVideoFrameNow(frame, false);
  };

  const onTrackEnded = (): void => {
    if (stopped) return;
    stop();
    callbacks.onCaptureUnavailable(start.streamEpoch, "capture-unavailable");
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearInitialTimer();
    if (start.track) {
      try {
        start.track.removeEventListener?.("ended", onTrackEnded);
      } catch {
        // Ignore.
      }
    }
    const activeReader = reader;
    reader = null;
    if (activeReader) {
      void activeReader.cancel().catch(() => undefined);
    }
    closeEncoder();
    closeLastFrame();
    if (start.ownsStream && start.track) {
      const tracks = start.ownedStream ? start.ownedStream.getTracks() : [start.track];
      for (const track of tracks) {
        try {
          track.stop();
        } catch {
          // Ignore already-stopped track.
        }
      }
    }
  };

  const startReading = (): void => {
    const shouldArmInitialTimer = (start.expectInitialFrameTimeout === true || start.ownsStream === true)
      && initialFrameTimeoutMs > 0;
    if (shouldArmInitialTimer) {
      initialFrameTimer = schedule(() => {
        initialFrameTimer = null;
        if (!stopped && !sawUsableOutput) {
          stop();
          callbacks.onCaptureUnavailable(start.streamEpoch, "capture-unavailable");
        }
      }, initialFrameTimeoutMs);
    }

    let readable: ReadableStream<VideoFrameLike>;
    if (start.frameStream) {
      readable = start.frameStream;
    } else {
      if (start.track.readyState === "ended") {
        onTrackEnded();
        return;
      }
      if (!TrackProcessorCtor) {
        stop();
        callbacks.onCaptureUnavailable(start.streamEpoch, "capture-unavailable");
        return;
      }
      start.track.addEventListener?.("ended", onTrackEnded, { once: true });
      let processor: TrackProcessorLike;
      try {
        processor = new TrackProcessorCtor({ track: start.track });
      } catch {
        stop();
        callbacks.onCaptureUnavailable(start.streamEpoch, "capture-unavailable");
        return;
      }
      readable = processor.readable;
    }

    const activeReader = readable.getReader();
    reader = activeReader;
    void (async () => {
      try {
        while (!stopped) {
          const next = await activeReader.read();
          if (next.done || stopped) {
            if (next.value) {
              try { next.value.close(); } catch { /* ignore */ }
            }
            break;
          }
          const incoming = next.value;
          try {
            await handleIncomingFrame(incoming);
          } finally {
            if (!stopped) {
              try {
                start.onFrameConsumed?.(incoming);
              } catch {
                // Ignore consumer notification errors.
              }
            }
          }
        }
      } catch {
        if (!stopped) {
          stop();
          callbacks.onCaptureUnavailable(start.streamEpoch, "capture-unavailable");
        }
      } finally {
        try {
          activeReader.releaseLock();
        } catch {
          // Ignore.
        }
      }
    })();
  };

  startReading();

  return {
    channel: start.channel,
    targetId: start.targetId,
    streamEpoch: start.streamEpoch,
    mode: start.mode,
    track: start.track ?? null,

    reconfigureQuality(nextQuality: RemoteStreamQuality): void {
      if (stopped || nextQuality === quality) return;
      quality = nextQuality;
      lastSentJpeg = null;
      if (start.mode === "jpeg") {
        if (lastFrame) void encodeJpegFromCachedFrame(true);
        return;
      }
      pendingKeyframe = true;
      sendConfigBeforeNextKey = true;
      if (lastFrame) {
        try {
          const clone = lastFrame.clone();
          void encodeVideoFrameNow(clone, true);
        } catch {
          // Next incoming frame will encode as keyframe.
        }
      }
    },

    updateViewport(nextViewport: TargetViewportMeta): void {
      if (stopped) return;
      viewport = { ...nextViewport };
    },

    requestKeyframe(): void {
      if (stopped) return;
      if (start.mode === "jpeg") {
        lastSentJpeg = null;
        if (lastFrame) void encodeJpegFromCachedFrame(true);
        return;
      }
      pendingKeyframe = true;
      sendConfigBeforeNextKey = true;
      // Static-screen guarantee: never assume the MediaStreamTrack will emit a new frame.
      if (lastFrame !== null) {
        try {
          const clone = lastFrame.clone();
          void encodeVideoFrameNow(clone, true);
        } catch {
          // Fall back to next incoming frame if clone failed.
        }
      }
    },

    stop,
  };
}
