/**
 * Pure WebCodecs VideoDecoder + JPEG (`createImageBitmap`) canvas renderer for remote streaming.
 *
 * Leaf module under `runtime/fleet-screen/foundation/remote-stream/`:
 * imports ONLY `@fleet-console/protocol/foundation/remote-stream/contract`.
 *
 * Key guarantees:
 * - Strict `renderGeneration` fence: any async `VideoDecoder` output or `createImageBitmap`
 *   completion after a generation bump (target switch, permission revocation, target end,
 *   decoder reset, canvas detach, or dispose) closes its GPU resource without painting.
 * - Single `<canvas>` surface for both WebCodecs video and JPEG fallback.
 * - Per-viewer backpressure protection: drops stale pending frames and requests a fresh
 *   keyframe individually without triggering target-wide JPEG fallback.
 */

import type {
  RemoteStreamCapabilities,
  RemoteStreamDecoderConfigHeader,
  RemoteStreamFallbackReason,
  RemoteStreamJpegFrameHeader,
  RemoteStreamMediaMode,
  RemoteStreamVideoChunkHeader,
  RemoteStreamVideoCodec,
} from "@fleet-console/protocol/foundation/remote-stream/contract";

export interface WebCodecsVideoFrameLike {
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly displayWidth?: number;
  readonly displayHeight?: number;
  readonly timestamp: number;
  close(): void;
}

export interface WebCodecsEncodedVideoChunkLike {
  readonly type: "key" | "delta";
  readonly timestamp: number;
  readonly duration?: number | null;
  readonly data: BufferSource;
}

export interface WebCodecsVideoDecoderConfigLike {
  readonly codec: string;
  readonly codedWidth?: number;
  readonly codedHeight?: number;
  readonly displayAspectWidth?: number;
  readonly displayAspectHeight?: number;
  readonly description?: BufferSource;
  readonly hardwareAcceleration?: "no-preference" | "prefer-hardware" | "prefer-software";
  readonly optimizeForLatency?: boolean;
}

export interface WebCodecsVideoDecoderLike {
  readonly state: "unconfigured" | "configured" | "closed";
  readonly decodeQueueSize: number;
  configure(config: WebCodecsVideoDecoderConfigLike): void;
  decode(chunk: unknown): void;
  reset(): void;
  close(): void;
}

export interface WebCodecsVideoDecoderCtorLike {
  new (init: {
    readonly output: (frame: WebCodecsVideoFrameLike) => void;
    readonly error: (error: unknown) => void;
  }): WebCodecsVideoDecoderLike;
  isConfigSupported(config: WebCodecsVideoDecoderConfigLike): Promise<{ readonly supported?: boolean }>;
}

export interface WebCodecsEncodedVideoChunkCtorLike {
  new (init: WebCodecsEncodedVideoChunkLike): unknown;
}

export interface ImageBitmapLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface RemoteStreamFrameMetrics {
  readonly width: number;
  readonly height: number;
  readonly cssWidth: number | null;
  readonly cssHeight: number | null;
  readonly capturedAtMs: number;
  readonly renderedAtMs: number;
  readonly seq: number;
  readonly streamEpoch: number;
  readonly mode: RemoteStreamMediaMode;
}

export interface RemoteStreamRendererDeps {
  readonly VideoDecoderCtor?: WebCodecsVideoDecoderCtorLike | null;
  readonly EncodedVideoChunkCtor?: WebCodecsEncodedVideoChunkCtorLike | null;
  readonly createImageBitmap?: ((blob: Blob) => Promise<ImageBitmapLike>) | null;
  readonly now?: () => number;
  readonly maxDecodeQueueSize?: number;
}

export interface RemoteStreamRendererCallbacks {
  readonly onFrame?: (metrics: RemoteStreamFrameMetrics) => void;
  readonly onLocalFallback?: (reason: RemoteStreamFallbackReason, codec?: RemoteStreamVideoCodec) => void;
  readonly onBackpressure?: () => void;
  readonly onVideoSurfaceAttached?: () => void;
}

export interface RemoteStreamRenderer {
  attachCanvas(canvas: HTMLCanvasElement | null): void;
  configureDecoder(header: RemoteStreamDecoderConfigHeader, description: Uint8Array): void;
  decodeVideoChunk(header: RemoteStreamVideoChunkHeader, data: Uint8Array): void;
  renderJpeg(header: RemoteStreamJpegFrameHeader, data: Uint8Array): void;
  resetDecoder(): void;
  clearSurface(): void;
  invalidateGeneration(): void;
  dispose(): void;
}

const DEFAULT_MAX_DECODE_QUEUE_SIZE = 4;
const MAX_PENDING_CHUNKS_DURING_CONFIGURE = 16;
const MAX_TRACKED_TIMESTAMPS = 64;

const PROBE_CONFIGS: Readonly<Record<RemoteStreamVideoCodec, readonly WebCodecsVideoDecoderConfigLike[]>> = {
  h264: [
    { codec: "avc1.42001f", codedWidth: 1280, codedHeight: 720, hardwareAcceleration: "prefer-hardware", optimizeForLatency: true },
    { codec: "avc1.42001f", codedWidth: 1280, codedHeight: 720, hardwareAcceleration: "no-preference", optimizeForLatency: true },
  ],
  vp9: [
    { codec: "vp09.00.10.08", codedWidth: 1280, codedHeight: 720, hardwareAcceleration: "prefer-hardware", optimizeForLatency: true },
    { codec: "vp09.00.10.08", codedWidth: 1280, codedHeight: 720, hardwareAcceleration: "no-preference", optimizeForLatency: true },
  ],
};

function resolveVideoDecoderCtor(override?: WebCodecsVideoDecoderCtorLike | null): WebCodecsVideoDecoderCtorLike | null {
  if (override !== undefined) return override;
  const ctor = (globalThis as { VideoDecoder?: unknown }).VideoDecoder;
  if (typeof ctor === "function" && typeof (ctor as { isConfigSupported?: unknown }).isConfigSupported === "function") {
    return ctor as WebCodecsVideoDecoderCtorLike;
  }
  return null;
}

function resolveEncodedVideoChunkCtor(
  override?: WebCodecsEncodedVideoChunkCtorLike | null,
): WebCodecsEncodedVideoChunkCtorLike | null {
  if (override !== undefined) return override;
  const ctor = (globalThis as { EncodedVideoChunk?: unknown }).EncodedVideoChunk;
  return typeof ctor === "function" ? (ctor as WebCodecsEncodedVideoChunkCtorLike) : null;
}

function resolveCreateImageBitmap(
  override?: ((blob: Blob) => Promise<ImageBitmapLike>) | null,
): ((blob: Blob) => Promise<ImageBitmapLike>) | null {
  if (override !== undefined) return override;
  const fn = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
  return typeof fn === "function" ? (fn as (blob: Blob) => Promise<ImageBitmapLike>) : null;
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

let cachedCapabilitiesPromise: Promise<RemoteStreamCapabilities> | null = null;

/**
 * Probe local WebCodecs decode support (`h264`, `vp9`) in preference order.
 * Returns `{ codecs: [], jpeg: true }` whenever WebCodecs is unavailable or unsupported.
 */
export async function detectRemoteStreamCapabilities(
  deps?: Pick<RemoteStreamRendererDeps, "VideoDecoderCtor" | "EncodedVideoChunkCtor">,
): Promise<RemoteStreamCapabilities> {
  const custom = deps !== undefined && (deps.VideoDecoderCtor !== undefined || deps.EncodedVideoChunkCtor !== undefined);
  if (!custom && cachedCapabilitiesPromise !== null) {
    return cachedCapabilitiesPromise;
  }

  const probe = async (): Promise<RemoteStreamCapabilities> => {
    const VideoDecoderCtor = resolveVideoDecoderCtor(deps?.VideoDecoderCtor);
    const EncodedVideoChunkCtor = resolveEncodedVideoChunkCtor(deps?.EncodedVideoChunkCtor);
    if (!VideoDecoderCtor || !EncodedVideoChunkCtor) {
      return { codecs: [], jpeg: true };
    }
    const supported: RemoteStreamVideoCodec[] = [];
    for (const codec of ["h264", "vp9"] as const) {
      let ok = false;
      for (const config of PROBE_CONFIGS[codec]) {
        try {
          const result = await VideoDecoderCtor.isConfigSupported(config);
          if (result?.supported === true) {
            ok = true;
            break;
          }
        } catch {
          /* Try next preference or fall through. */
        }
      }
      if (ok) supported.push(codec);
    }
    return { codecs: supported, jpeg: true };
  };

  if (custom) return probe();
  cachedCapabilitiesPromise = probe();
  return cachedCapabilitiesPromise;
}

/** Reset cached capability probe (intended for deterministic tests). */
export function resetCachedRemoteStreamCapabilitiesForTest(): void {
  cachedCapabilitiesPromise = null;
}

function buildDecoderConfigCandidates(
  header: RemoteStreamDecoderConfigHeader,
  description: Uint8Array,
): readonly WebCodecsVideoDecoderConfigLike[] {
  const includeDescription = description.byteLength > 0 && header.avcFormat !== "annexb";
  const base: WebCodecsVideoDecoderConfigLike = {
    codec: header.codecString,
    codedWidth: header.codedWidth,
    codedHeight: header.codedHeight,
    ...(header.displayAspectWidth !== undefined ? { displayAspectWidth: header.displayAspectWidth } : {}),
    ...(header.displayAspectHeight !== undefined ? { displayAspectHeight: header.displayAspectHeight } : {}),
    ...(includeDescription ? { description: copyBytes(description) } : {}),
    optimizeForLatency: true,
  };
  if (header.hardwareAccelerated === false) {
    return [{ ...base, hardwareAcceleration: "no-preference" }];
  }
  return [
    { ...base, hardwareAcceleration: "prefer-hardware" },
    { ...base, hardwareAcceleration: "no-preference" },
  ];
}

function safeCloseFrame(frame: WebCodecsVideoFrameLike): void {
  try {
    frame.close();
  } catch {
    /* Already closed. */
  }
}

function safeCloseBitmap(bitmap: ImageBitmapLike): void {
  try {
    bitmap.close();
  } catch {
    /* Already closed. */
  }
}

export function createRemoteStreamRenderer(
  callbacks: RemoteStreamRendererCallbacks = {},
  deps: RemoteStreamRendererDeps = {},
): RemoteStreamRenderer {
  const VideoDecoderCtor = resolveVideoDecoderCtor(deps.VideoDecoderCtor);
  const EncodedVideoChunkCtor = resolveEncodedVideoChunkCtor(deps.EncodedVideoChunkCtor);
  const createImageBitmapImpl = resolveCreateImageBitmap(deps.createImageBitmap);
  const now = deps.now ?? (() => Date.now());
  const maxDecodeQueueSize = Math.max(1, deps.maxDecodeQueueSize ?? DEFAULT_MAX_DECODE_QUEUE_SIZE);

  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let disposed = false;

  /**
   * Invalidate codec callbacks on stream resets, not on remount of the same stream's canvas.
   * Surface bindings have their own fence for pictures already in flight.
   */
  let renderGeneration = 0;
  let surfaceGeneration = 0;

  let decoder: WebCodecsVideoDecoderLike | null = null;
  let decoderReady = false;
  let configuring = false;
  let activeConfigHeader: RemoteStreamDecoderConfigHeader | null = null;
  let activeDecoderConfig: WebCodecsVideoDecoderConfigLike | null = null;
  const pendingChunks: Array<{ readonly header: RemoteStreamVideoChunkHeader; readonly data: Uint8Array; readonly surface: number }> = [];
  const headerByTimestamp = new Map<number, RemoteStreamVideoChunkHeader>();

  let jpegInFlight = false;
  let pendingJpeg: { readonly header: RemoteStreamJpegFrameHeader; readonly data: Uint8Array; readonly gen: number } | null = null;
  let lastPaintedEpoch = -1;
  let lastPaintedSeq = 0;

  const closeDecoder = (): void => {
    configuring = false;
    decoderReady = false;
    pendingChunks.length = 0;
    headerByTimestamp.clear();
    activeConfigHeader = null;
    activeDecoderConfig = null;
    if (decoder !== null) {
      const stale = decoder;
      decoder = null;
      try {
        if (stale.state !== "closed") {
          stale.close();
        }
      } catch {
        /* Ignore already-closed decoder errors. */
      }
    }
  };

  const bumpGeneration = (): number => {
    renderGeneration += 1;
    pendingJpeg = null;
    return renderGeneration;
  };

  const paintDrawable = (
    drawable: CanvasImageSource,
    width: number,
    height: number,
  ): boolean => {
    if (!canvas || !ctx) return false;
    if (!(width > 0 && height > 0)) return false;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.drawImage(drawable, 0, 0, width, height);
    return true;
  };

  const resolveCssDimensions = (
    header: { readonly cssWidth?: number; readonly cssHeight?: number },
    fallbackConfig?: RemoteStreamDecoderConfigHeader | null,
  ): { readonly cssWidth: number | null; readonly cssHeight: number | null } => {
    if (header.cssWidth !== undefined && header.cssHeight !== undefined) {
      return { cssWidth: header.cssWidth, cssHeight: header.cssHeight };
    }
    if (fallbackConfig?.cssWidth !== undefined && fallbackConfig.cssHeight !== undefined) {
      return { cssWidth: fallbackConfig.cssWidth, cssHeight: fallbackConfig.cssHeight };
    }
    return { cssWidth: null, cssHeight: null };
  };

  const handleVideoFrameOutput = (gen: number, frame: WebCodecsVideoFrameLike): void => {
    try {
      if (disposed || gen !== renderGeneration || canvas === null || ctx === null) {
        return;
      }
      const meta = headerByTimestamp.get(frame.timestamp);
      if (!meta) return; // No picture from an earlier surface may paint on the replacement.
      headerByTimestamp.delete(frame.timestamp);
      const activeEpoch = activeConfigHeader?.streamEpoch ?? meta.streamEpoch;
      if (meta.streamEpoch < activeEpoch) {
        return;
      }
      const width = frame.displayWidth && frame.displayWidth > 0
        ? frame.displayWidth
        : frame.codedWidth > 0
          ? frame.codedWidth
          : meta.width;
      const height = frame.displayHeight && frame.displayHeight > 0
        ? frame.displayHeight
        : frame.codedHeight > 0
          ? frame.codedHeight
          : meta.height;

      if (!paintDrawable(frame as unknown as CanvasImageSource, width, height)) {
        return;
      }

      const seq = meta.seq;
      const streamEpoch = meta.streamEpoch;
      lastPaintedEpoch = streamEpoch;
      lastPaintedSeq = seq;
      const css = resolveCssDimensions(meta, activeConfigHeader);
      callbacks.onFrame?.({
        width,
        height,
        cssWidth: css.cssWidth,
        cssHeight: css.cssHeight,
        capturedAtMs: meta.capturedAtMs,
        renderedAtMs: now(),
        seq,
        streamEpoch,
        mode: meta.codec,
      });
    } finally {
      safeCloseFrame(frame);
    }
  };

  const failVideoDecoder = (gen: number, reason: RemoteStreamFallbackReason, codec?: RemoteStreamVideoCodec): void => {
    if (disposed || gen !== renderGeneration) return;
    closeDecoder();
    bumpGeneration();
    callbacks.onLocalFallback?.(reason, codec);
  };

  const submitChunkToDecoder = (
    gen: number,
    header: RemoteStreamVideoChunkHeader,
    data: Uint8Array,
    surface: number,
  ): void => {
    if (disposed || gen !== renderGeneration || decoder === null || !decoderReady || !EncodedVideoChunkCtor) {
      return;
    }
    if (decoder.state !== "configured") {
      failVideoDecoder(gen, "decoder-error", header.codec);
      return;
    }
    if (decoder.decodeQueueSize > maxDecodeQueueSize && header.chunkType === "delta") {
      // Slow viewer individual recovery: flush stalled queue, reconfigure with the active
      // decoder config so the next keyframe decodes immediately, and request a fresh keyframe
      // without triggering target-wide JPEG fallback.
      try {
        decoder.reset();
        if (activeDecoderConfig !== null) {
          decoder.configure(activeDecoderConfig);
        } else {
          decoderReady = false;
        }
      } catch {
        failVideoDecoder(gen, "decoder-error", header.codec);
        return;
      }
      headerByTimestamp.clear();
      callbacks.onBackpressure?.();
      return;
    }

    if (canvas && surface === surfaceGeneration) headerByTimestamp.set(header.timestampUs, header);
    if (headerByTimestamp.size > MAX_TRACKED_TIMESTAMPS) {
      const oldestKey = headerByTimestamp.keys().next().value;
      if (oldestKey !== undefined) headerByTimestamp.delete(oldestKey);
    }

    try {
      const chunk = new EncodedVideoChunkCtor({
        type: header.chunkType,
        timestamp: header.timestampUs,
        ...(header.durationUs !== undefined ? { duration: header.durationUs } : {}),
        data: copyBytes(data),
      });
      decoder.decode(chunk);
    } catch {
      failVideoDecoder(gen, "decoder-error", header.codec);
    }
  };

  const pumpPendingJpeg = (): void => {
    if (disposed || jpegInFlight || pendingJpeg === null) return;
    const item = pendingJpeg;
    pendingJpeg = null;
    if (item.gen !== renderGeneration || canvas === null || ctx === null) return;
    if (!createImageBitmapImpl) return;

    const surface = surfaceGeneration;
    jpegInFlight = true;
    const blob = new Blob([copyBytes(item.data)], { type: "image/jpeg" });
    void createImageBitmapImpl(blob).then(
      (bitmap) => {
        jpegInFlight = false;
        try {
          if (disposed || surface !== surfaceGeneration || item.gen !== renderGeneration || canvas === null || ctx === null) {
            return;
          }
          if (item.header.streamEpoch === lastPaintedEpoch && item.header.seq <= lastPaintedSeq) {
            return;
          }
          const width = bitmap.width > 0 ? bitmap.width : item.header.width;
          const height = bitmap.height > 0 ? bitmap.height : item.header.height;
          if (!paintDrawable(bitmap as unknown as CanvasImageSource, width, height)) {
            return;
          }
          lastPaintedEpoch = item.header.streamEpoch;
          lastPaintedSeq = item.header.seq;
          const css = resolveCssDimensions(item.header);
          callbacks.onFrame?.({
            width,
            height,
            cssWidth: css.cssWidth,
            cssHeight: css.cssHeight,
            capturedAtMs: item.header.capturedAtMs,
            renderedAtMs: now(),
            seq: item.header.seq,
            streamEpoch: item.header.streamEpoch,
            mode: "jpeg",
          });
        } finally {
          safeCloseBitmap(bitmap);
          pumpPendingJpeg();
        }
      },
      () => {
        jpegInFlight = false;
        pumpPendingJpeg();
      },
    );
  };

  return {
    attachCanvas(nextCanvas) {
      if (disposed || nextCanvas === canvas) return;
      surfaceGeneration += 1;
      headerByTimestamp.clear();
      pendingJpeg = null;
      canvas = nextCanvas;
      ctx = nextCanvas ? nextCanvas.getContext("2d") : null;
      lastPaintedEpoch = -1;
      lastPaintedSeq = 0;
      if (ctx && activeConfigHeader) callbacks.onVideoSurfaceAttached?.();
    },

    configureDecoder(header, description) {
      if (disposed) return;
      closeDecoder();
      const gen = bumpGeneration();
      activeConfigHeader = header;
      if (!VideoDecoderCtor || !EncodedVideoChunkCtor) {
        callbacks.onLocalFallback?.("webcodecs-unsupported", header.codec);
        return;
      }

      configuring = true;
      const candidates = buildDecoderConfigCandidates(header, description);
      void (async () => {
        let chosen: WebCodecsVideoDecoderConfigLike | null = null;
        for (const candidate of candidates) {
          if (disposed || gen !== renderGeneration) return;
          try {
            const support = await VideoDecoderCtor.isConfigSupported(candidate);
            if (disposed || gen !== renderGeneration) return;
            if (support?.supported === true) {
              chosen = candidate;
              break;
            }
          } catch {
            /* Try next candidate. */
          }
        }
        if (disposed || gen !== renderGeneration) return;
        if (chosen === null) {
          failVideoDecoder(gen, "codec-unsupported", header.codec);
          return;
        }

        let instance: WebCodecsVideoDecoderLike | null = null;
        try {
          instance = new VideoDecoderCtor({
            output: (frame) => handleVideoFrameOutput(gen, frame),
            error: () => failVideoDecoder(gen, "decoder-error", header.codec),
          });
          instance.configure(chosen);
          if (disposed || gen !== renderGeneration) {
            try {
              if (instance.state !== "closed") instance.close();
            } catch {
              /* Ignore. */
            }
            return;
          }
          decoder = instance;
          activeDecoderConfig = chosen;
          configuring = false;
          decoderReady = true;

          const queued = pendingChunks.splice(0, pendingChunks.length);
          for (const item of queued) {
            if (disposed || gen !== renderGeneration || !decoderReady) break;
            submitChunkToDecoder(gen, item.header, item.data, item.surface);
          }
        } catch {
          if (instance !== null && instance !== decoder) {
            try {
              if (instance.state !== "closed") instance.close();
            } catch {
              /* Ignore. */
            }
          }
          failVideoDecoder(gen, "decoder-init-failed", header.codec);
        }
      })();
    },

    decodeVideoChunk(header, data) {
      if (disposed) return;
      const gen = renderGeneration;
      if (configuring) {
        if (pendingChunks.length >= MAX_PENDING_CHUNKS_DURING_CONFIGURE) {
          if (header.chunkType === "key") {
            pendingChunks.length = 0;
          } else {
            return;
          }
        }
        pendingChunks.push({ header, data: copyBytes(data), surface: surfaceGeneration });
        return;
      }
      if (!decoderReady || decoder === null) {
        return;
      }
      submitChunkToDecoder(gen, header, data, surfaceGeneration);
    },

    renderJpeg(header, data) {
      if (disposed || canvas === null || ctx === null) return;
      // Keep only the latest JPEG pending so slow viewers never pile up bitmap decodes.
      pendingJpeg = { header, data: copyBytes(data), gen: renderGeneration };
      pumpPendingJpeg();
    },

    resetDecoder() {
      closeDecoder();
      bumpGeneration();
    },

    clearSurface() {
      bumpGeneration();
      lastPaintedEpoch = -1;
      lastPaintedSeq = 0;
      if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    },

    invalidateGeneration() {
      bumpGeneration();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      closeDecoder();
      bumpGeneration();
      canvas = null;
      ctx = null;
    },
  };
}
