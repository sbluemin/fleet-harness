/**
 * Native ScreenCaptureKit live-preview adapter (`screen/slots/capture-preview.ts`).
 *
 * Bridges `shell.capturePreviewFrame` (`/ __frame/<id>` BGRA8888) and `shell.capturePreviewEnded`
 * into a standard `MediaStream` via `<canvas>.captureStream(30)` so WKWebView needs neither
 * `getDisplayMedia` nor a system screen picker.
 *
 * Also attaches a `WeakMap<MediaStreamTrack, NativeTrackFrameSource>` so `screen/stream-sender`
 * can read raw BGRA frames directly without main-thread `MediaStreamTrackProcessor` (W4).
 */

import type { BridgeCapturePreviewEndedEvent, BridgeCapturePreviewFrameEvent } from "../../bridge/shell.js";
import type { DesktopBridgeClient } from "../bridge-client.js";

export interface NativeBgraFrame {
  readonly bgra: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly timestampUs: number;
}

interface NativeTrackFrameSource {
  subscribe(
    onFrame: (frame: NativeBgraFrame) => void,
    onEnded: () => void,
  ): () => void;
}

const nativeTrackSources = new WeakMap<MediaStreamTrack, NativeTrackFrameSource>();

export function subscribeNativeTrackFrames(
  track: MediaStreamTrack | null | undefined,
  onFrame: (frame: NativeBgraFrame) => void,
  onEnded: () => void,
): (() => void) | null {
  if (!track) return null;
  const source = nativeTrackSources.get(track);
  if (!source) return null;
  return source.subscribe(onFrame, onEnded);
}

const MAX_PREVIEW_LONG_EDGE = 1920;
const MAX_PREVIEW_PIXELS = 1920 * 1080;
const SAFE_FRAME_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;

export function buildFrameLanePath(frameId: string): string | null {
  if (!SAFE_FRAME_ID_PATTERN.test(frameId)) return null;
  return `/__frame/${encodeURIComponent(frameId)}`;
}

const SRGB_VIDEO_FRAME_COLOR_SPACE = {
  primaries: "bt709",
  transfer: "iec61966-2-1",
  matrix: "rgb",
  fullRange: true,
} as const;

function drawBgraToCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  bgra: Uint8Array,
  width: number,
  height: number,
  timestampUs: number,
): void {
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  // Prefer zero-copy GPU blit via WebCodecs VideoFrame when available.
  const VideoFrameCtor = (globalThis as {
    VideoFrame?: new (
      data: AllowSharedBufferSource,
      init: {
        format: "BGRA";
        codedWidth: number;
        codedHeight: number;
        timestamp: number;
        colorSpace?: VideoColorSpaceInit;
      },
    ) => CanvasImageSource & { close(): void };
  }).VideoFrame;
  if (typeof VideoFrameCtor === "function") {
    let vf: (CanvasImageSource & { close(): void }) | null = null;
    try {
      vf = new VideoFrameCtor(bgra, {
        format: "BGRA",
        codedWidth: width,
        codedHeight: height,
        timestamp: timestampUs,
        colorSpace: SRGB_VIDEO_FRAME_COLOR_SPACE,
      });
      ctx.drawImage(vf, 0, 0, width, height);
      vf.close();
      return;
    } catch {
      if (vf) {
        try {
          vf.close();
        } catch {
          // Ignore already-closed frame.
        }
      }
    }
  }

  // Fallback: fast 32-bit BGRA -> RGBA byte swap into ImageData.
  const rgba = new Uint8ClampedArray(bgra.byteLength);
  if (bgra.byteOffset % 4 === 0 && bgra.byteLength % 4 === 0) {
    const src32 = new Uint32Array(bgra.buffer, bgra.byteOffset, bgra.byteLength / 4);
    const dst32 = new Uint32Array(rgba.buffer);
    for (let i = 0; i < src32.length; i += 1) {
      const p = src32[i]!;
      dst32[i] = (p & 0xff00ff00) | ((p & 0x00ff0000) >>> 16) | ((p & 0x000000ff) << 16);
    }
  } else {
    for (let i = 0; i < bgra.byteLength; i += 4) {
      rgba[i] = bgra[i + 2]!;
      rgba[i + 1] = bgra[i + 1]!;
      rgba[i + 2] = bgra[i]!;
      rgba[i + 3] = bgra[i + 3]!;
    }
  }
  const imageData = new ImageData(rgba, width, height);
  ctx.putImageData(imageData, 0, 0);
}

export interface NativeCapturePreviewHandle {
  readonly stream: MediaStream;
  dispose(): void;
}

export interface NativeCapturePreviewOptions {
  readonly fetchImpl?: typeof fetch;
  readonly documentObj?: Document;
}

export function createNativeCapturePreview(
  bridge: DesktopBridgeClient,
  captureId: string,
  options: NativeCapturePreviewOptions = {},
): NativeCapturePreviewHandle | null {
  const doc = options.documentObj ?? (typeof document !== "undefined" ? document : undefined);
  if (!doc) return null;

  const canvas = doc.createElement("canvas");
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext("2d");
  if (!ctx || typeof canvas.captureStream !== "function") {
    return null;
  }

  const stream = canvas.captureStream(30);
  const track = stream.getVideoTracks()[0];
  if (!track) return null;

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const subscribers = new Set<{
    readonly onFrame: (frame: NativeBgraFrame) => void;
    readonly onEnded: () => void;
  }>();

  let disposed = false;
  let inFlight = false;
  let queuedEvent: BridgeCapturePreviewFrameEvent | null = null;
  let lastFrame: NativeBgraFrame | null = null;

  const originalStop = track.stop.bind(track);

  const cleanup = (notifyBackend: boolean): void => {
    if (disposed) return;
    disposed = true;
    queuedEvent = null;
    lastFrame = null;
    unsubFrame();
    unsubEnded();
    for (const sub of [...subscribers]) {
      try {
        sub.onEnded();
      } catch {
        // Isolate subscriber errors.
      }
    }
    subscribers.clear();
    try {
      originalStop();
    } catch {
      // Ignore already-stopped track.
    }
    if (notifyBackend) {
      void bridge.shell.managedClearCapture({ captureId }).catch(() => undefined);
    }
  };

  track.stop = () => {
    cleanup(true);
  };

  nativeTrackSources.set(track, {
    subscribe(onFrame, onEnded) {
      if (disposed) {
        onEnded();
        return () => undefined;
      }
      const sub = { onFrame, onEnded };
      subscribers.add(sub);
      if (lastFrame !== null) {
        try {
          onFrame(lastFrame);
        } catch {
          // Isolate subscriber errors.
        }
      }
      return () => {
        subscribers.delete(sub);
      };
    },
  });

  const pumpEvent = async (event: BridgeCapturePreviewFrameEvent): Promise<void> => {
    if (disposed) return;
    if (
      !Number.isSafeInteger(event.width)
      || !Number.isSafeInteger(event.height)
      || event.width < 2
      || event.height < 2
      || event.width > MAX_PREVIEW_LONG_EDGE
      || event.height > MAX_PREVIEW_LONG_EDGE
      || event.width * event.height > MAX_PREVIEW_PIXELS
    ) {
      return;
    }
    const url = buildFrameLanePath(event.frameId);
    if (!url) return;

    inFlight = true;
    try {
      const resp = await fetchImpl(url, { cache: "no-store" });
      if (disposed || !resp.ok) return;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (disposed || bytes.byteLength !== event.width * event.height * 4) return;

      drawBgraToCanvas(canvas, ctx, bytes, event.width, event.height, event.timestampUs);
      const frame: NativeBgraFrame = {
        bgra: bytes,
        width: event.width,
        height: event.height,
        timestampUs: event.timestampUs,
      };
      lastFrame = frame;
      for (const sub of [...subscribers]) {
        try {
          sub.onFrame(frame);
        } catch {
          // Isolate subscriber errors.
        }
      }
    } catch {
      // Ignore transient frame fetch errors; next frame will recover.
    } finally {
      inFlight = false;
      const next = queuedEvent;
      queuedEvent = null;
      if (!disposed && next !== null) {
        void pumpEvent(next);
      }
    }
  };

  const unsubFrame = bridge.on.capturePreviewFrame((event: BridgeCapturePreviewFrameEvent) => {
    if (disposed || event.captureId !== captureId) return;
    if (inFlight) {
      queuedEvent = event;
      return;
    }
    void pumpEvent(event);
  });

  const unsubEnded = bridge.on.capturePreviewEnded((event: BridgeCapturePreviewEndedEvent) => {
    if (disposed || event.captureId !== captureId) return;
    cleanup(false);
    // Notify standard MediaStreamTrack 'ended' listeners because stopping a track programmatically
    // does not always dispatch an 'ended' event in WebKit.
    try {
      track.dispatchEvent(new Event("ended"));
    } catch {
      // Ignore if dispatchEvent is unavailable.
    }
  });

  return {
    stream,
    dispose() {
      cleanup(true);
    },
  };
}
