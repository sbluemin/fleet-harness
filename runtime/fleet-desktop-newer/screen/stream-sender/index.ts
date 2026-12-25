/**
 * Managed Desktop remote stream sender scheduler (`screen/stream-sender/index.ts`).
 *
 * Single sender codebase & scheduler for both:
 * - Computer Use borrowed multi-window `MediaStream` tracks (`port.syncComputerTargets`)
 * - Watched Fleet Browser presentation pixels (`webContents.beginFrameSubscription` -> BGRA `VideoFrame` stream)
 *
 * Security & lifecycle invariants:
 * - Zero Node or Electron imports (R4 renderer boundary).
 * - Zero server origins, hosts, ports, lock tokens, or cookies ever enter this module.
 * - Borrowed Computer Use tracks are NEVER stopped here; only our reader is cancelled and frames closed.
 * - Browser raw BGRA frames are converted into `VideoFrame`s fed to the shared `TargetStreamEncoder`,
 *   closed deterministically, and acknowledged (`ackFrame`) only after valid consumption.
 * - Each target owns an independent `VideoEncoder`, `lastFrame`, `streamEpoch`, and `seq`.
 */

import {
  type RemoteStreamCapabilities,
  type RemoteStreamVideoCodec,
} from "@fleet-console/protocol/foundation/remote-stream/contract";

import type {
  BridgeComputerStreamTargetMeta,
  BridgeStreamSenderAckFrameInput,
  BridgeStreamSenderCommand,
  BridgeStreamSenderRawFrame,
  BridgeStreamSenderSendPacketInput,
  BridgeStreamSenderSyncComputerTargetsInput,
  BridgeStreamSenderTargetEvent,
} from "../../bridge/stream-sender.js";
import {
  createTargetStreamEncoder,
  selectVideoEncoderConfig,
  type TargetEncoderEnv,
  type TargetStreamEncoder,
  type VideoEncoderConstructorLike,
  type VideoFrameLike,
} from "./target-encoder.js";
import { buildFrameLanePath, subscribeNativeTrackFrames } from "../slots/capture-preview.js";

export type {
  TargetEncoderEnv,
  TargetViewportMeta,
  VideoEncoderConstructorLike,
  VideoEncoderLike,
  VideoFrameLike,
  EncodedVideoChunkLike,
  EncodedVideoChunkMetadataLike,
  TrackProcessorConstructorLike,
  TrackProcessorLike,
} from "./target-encoder.js";

export interface ManagedComputerStreamTarget {
  readonly targetId: string;
  readonly stream: MediaStream | null;
  readonly offscreen: boolean;
  readonly minimized?: boolean;
}

export interface ManagedRemoteStreamSender {
  syncComputerTargets(
    connectionId: string,
    targets: readonly ManagedComputerStreamTarget[],
  ): void;
}

export interface DesktopStreamSenderBridge {
  readonly streamSender: {
    reportCapabilities(input: { readonly capabilities: RemoteStreamCapabilities }): Promise<{ readonly ok: true }>;
    syncComputerTargets(input: BridgeStreamSenderSyncComputerTargetsInput): Promise<{ readonly ok: true }>;
    sendPacket(input: BridgeStreamSenderSendPacketInput): Promise<{ readonly ok: boolean }>;
    reportTargetEvent(input: BridgeStreamSenderTargetEvent): Promise<{ readonly ok: true }>;
    ackFrame(input: BridgeStreamSenderAckFrameInput): Promise<{ readonly ok: true }>;
  };
  readonly on: {
    streamSenderCommand(listener: (command: BridgeStreamSenderCommand) => void): () => void;
    streamSenderFrame(listener: (frame: BridgeStreamSenderRawFrame) => void): () => void;
  };
}

export interface RawVideoFrameInitLike {
  readonly format: "BGRA";
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly timestamp: number;
  readonly colorSpace?: VideoColorSpaceInit;
}

const SRGB_VIDEO_FRAME_COLOR_SPACE: VideoColorSpaceInit = {
  primaries: "bt709",
  transfer: "iec61966-2-1",
  matrix: "rgb",
  fullRange: true,
};

export interface RawVideoFrameConstructorLike {
  new (data: AllowSharedBufferSource, init: RawVideoFrameInitLike): VideoFrameLike;
}

export interface DesktopStreamSenderOptions extends TargetEncoderEnv {
  readonly VideoFrame?: RawVideoFrameConstructorLike;
  readonly probeCapabilities?: () => Promise<RemoteStreamCapabilities>;
  readonly fetchFrame?: typeof fetch;
}

const MAX_RAW_FRAME_LONG_EDGE = 1920;
const MAX_RAW_FRAME_PIXELS = 1920 * 1080;
const MAX_RAW_FRAME_BYTES = MAX_RAW_FRAME_PIXELS * 4;
const FRAME_URL_PREFIX = "/__frame/";
const APP_ORIGIN_FRAME_PREFIX = "fleet-desktop://app/__frame/";

function resolveSafeFrameUrl(payload: BridgeStreamSenderRawFrame): string | null {
  if (typeof payload.frameUrl === "string" && payload.frameUrl.length > 0) {
    if (payload.frameUrl.startsWith(FRAME_URL_PREFIX)) {
      const id = payload.frameUrl.slice(FRAME_URL_PREFIX.length);
      return buildFrameLanePath(id);
    }
    if (payload.frameUrl.startsWith(APP_ORIGIN_FRAME_PREFIX)) {
      const id = payload.frameUrl.slice(APP_ORIGIN_FRAME_PREFIX.length);
      return buildFrameLanePath(id);
    }
    return null;
  }
  if (typeof payload.frameId === "string" && payload.frameId.length > 0) {
    return buildFrameLanePath(payload.frameId);
  }
  return null;
}

export interface DesktopStreamSenderHandle {
  /** Inject directly into `ManagedConsoleControls.remoteStreamSender`. */
  readonly port: ManagedRemoteStreamSender;
  dispose(): void;
}

const activeSenderByBridge = new WeakMap<object, DesktopStreamSenderHandle>();

export async function probeWebCodecsEncoderCapabilities(
  VideoEncoderCtor?: VideoEncoderConstructorLike,
  hasTrackProcessor?: boolean,
): Promise<RemoteStreamCapabilities> {
  const ctor = VideoEncoderCtor
    ?? (typeof globalThis.VideoEncoder === "function"
      ? (globalThis.VideoEncoder as unknown as VideoEncoderConstructorLike)
      : undefined);
  // WKWebView lacks MediaStreamTrackProcessor on the main thread (W4) but supports VideoEncoder
  // and VideoFrame directly via `/__frame/<id>` raw BGRA frames and native capture taps.
  const canFeedFrames = hasTrackProcessor
    ?? (typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === "function"
      || typeof globalThis.VideoFrame === "function");
  const jpeg = typeof OffscreenCanvas !== "undefined";

  if (!ctor || !canFeedFrames) {
    return { codecs: [], jpeg };
  }

  const codecs: RemoteStreamVideoCodec[] = [];
  for (const codec of ["h264", "vp9"] as const) {
    const supported = await selectVideoEncoderConfig(ctor, codec, 1280, 720, "balanced");
    if (supported !== null) {
      codecs.push(codec);
    }
  }
  return { codecs, jpeg };
}

interface TrackedComputerEntry {
  readonly targetId: string;
  readonly track: MediaStreamTrack | null;
  readonly offscreen: boolean;
  readonly minimized: boolean;
  readonly cleanupListener: (() => void) | null;
}

interface ActiveSlotRecord {
  readonly streamKey: string;
  readonly connectionId: string;
  readonly channel: "browser" | "computer-use";
  readonly targetId: string;
  readonly encoder: TargetStreamEncoder;
  readonly enqueueFrame: ((frame: VideoFrameLike) => void) | null;
  readonly closeFrameStream: (() => void) | null;
  detachNativeTap: (() => void) | null;
  readonly onCaptureUnavailable: (streamEpoch: number, reason: "capture-unavailable" | "offscreen-capture") => void;
}

function liveVideoTrackOf(stream: MediaStream | null): MediaStreamTrack | null {
  if (!stream || typeof stream.getVideoTracks !== "function") return null;
  const track = stream.getVideoTracks()[0] ?? null;
  if (!track || track.readyState === "ended") return null;
  return track;
}

function serializeMeta(targets: readonly BridgeComputerStreamTargetMeta[]): string {
  return JSON.stringify(targets);
}

export function createDesktopStreamSender(
  bridge: DesktopStreamSenderBridge,
  options: DesktopStreamSenderOptions = {},
): DesktopStreamSenderHandle {
  const existing = activeSenderByBridge.get(bridge);
  if (existing) {
    existing.dispose();
  }

  const VideoFrameCtor = options.VideoFrame
    ?? (typeof globalThis.VideoFrame === "function"
      ? (globalThis.VideoFrame as unknown as RawVideoFrameConstructorLike)
      : undefined);
  const probeCapabilities = options.probeCapabilities
    ?? (() => probeWebCodecsEncoderCapabilities(
      options.VideoEncoder,
      options.MediaStreamTrackProcessor !== undefined ? true : undefined,
    ));

  const fetchFrameImpl = options.fetchFrame
    ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
  const hasTrackProcessor = options.MediaStreamTrackProcessor !== undefined
    || typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === "function";

  let disposed = false;
  const slots = new Map<string, ActiveSlotRecord>();
  const frameSeqByFrame = new WeakMap<VideoFrameLike, number>();
  const computerTargetsByConn = new Map<string, Map<string, TrackedComputerEntry>>();
  const lastMetaJsonByConn = new Map<string, string>();

  const stopSlot = (streamKey: string): void => {
    const active = slots.get(streamKey);
    if (!active) return;
    slots.delete(streamKey);
    active.detachNativeTap?.();
    active.detachNativeTap = null;
    active.closeFrameStream?.();
    active.encoder.stop();
  };

  const stopComputerSlot = (connectionId: string, targetId: string): void => {
    for (const [streamKey, record] of [...slots.entries()]) {
      if (record.channel === "computer-use" && record.connectionId === connectionId && record.targetId === targetId) {
        stopSlot(streamKey);
      }
    }
  };

  const pushMetaForConnection = (connectionId: string): void => {
    if (disposed) return;
    const map = computerTargetsByConn.get(connectionId);
    const meta: BridgeComputerStreamTargetMeta[] = map
      ? [...map.values()].map((entry) => ({
          targetId: entry.targetId,
          hasTrack: Boolean(entry.track && entry.track.readyState !== "ended"),
          offscreen: entry.offscreen,
          ...(entry.minimized ? { minimized: true } : {}),
        }))
      : [];
    if (meta.length === 0) {
      if (!lastMetaJsonByConn.has(connectionId)) return;
      lastMetaJsonByConn.delete(connectionId);
      void bridge.streamSender.syncComputerTargets({ connectionId, targets: meta }).catch(() => undefined);
      return;
    }
    const serialized = serializeMeta(meta);
    if (lastMetaJsonByConn.get(connectionId) === serialized) return;
    lastMetaJsonByConn.set(connectionId, serialized);
    void bridge.streamSender.syncComputerTargets({ connectionId, targets: meta }).catch(() => undefined);
  };

  const clearTrackedEntry = (entry: TrackedComputerEntry): void => {
    entry.cleanupListener?.();
  };

  const handleStartCommand = (
    command: Extract<BridgeStreamSenderCommand, { readonly op: "start-video" | "start-jpeg" }>,
  ): void => {
    if (disposed) return;
    stopSlot(command.streamKey);
    const mode = command.op === "start-video" ? command.codec : "jpeg";
    const viewport = command.cssWidth !== undefined && command.cssHeight !== undefined
      ? { cssWidth: command.cssWidth, cssHeight: command.cssHeight }
      : undefined;

    let terminated = false;
    const callbacks = {
      sendPacket: (packet: Uint8Array) => {
        if (disposed || slots.get(command.streamKey)?.encoder.streamEpoch !== command.streamEpoch) return;
        void bridge.streamSender.sendPacket({ streamKey: command.streamKey, packet }).catch(() => undefined);
      },
      onKeyframeEmitted: (streamEpoch: number) => {
        if (disposed) return;
        void bridge.streamSender.reportTargetEvent({
          streamKey: command.streamKey,
          streamEpoch,
          event: "keyframe-emitted",
        }).catch(() => undefined);
      },
      onEncoderFailed: (
        streamEpoch: number,
        codec: RemoteStreamVideoCodec,
        reason: "encoder-init-failed" | "encoder-error",
      ) => {
        terminated = true;
        if (slots.get(command.streamKey)?.encoder.streamEpoch === streamEpoch) {
          slots.delete(command.streamKey);
        }
        if (disposed) return;
        void bridge.streamSender.reportTargetEvent({
          streamKey: command.streamKey,
          streamEpoch,
          event: "encoder-failed",
          codec,
          reason,
        }).catch(() => undefined);
      },
      onCaptureUnavailable: (
        streamEpoch: number,
        reason: "capture-unavailable" | "offscreen-capture",
      ) => {
        terminated = true;
        if (slots.get(command.streamKey)?.encoder.streamEpoch === streamEpoch) {
          slots.delete(command.streamKey);
        }
        if (disposed) return;
        void bridge.streamSender.reportTargetEvent({
          streamKey: command.streamKey,
          streamEpoch,
          event: "capture-unavailable",
          reason,
        }).catch(() => undefined);
      },
    };

    const createRawFramePipeline = (): {
      readonly frameStream: ReadableStream<VideoFrameLike>;
      readonly enqueueFrame: (frame: VideoFrameLike) => void;
      readonly closeFrameStream: () => void;
    } => {
      const pendingFrames: VideoFrameLike[] = [];
      let frameController: ReadableStreamDefaultController<VideoFrameLike> | null = null;
      let pullWaiting = false;
      let streamClosed = false;

      const closePendingFrames = (): void => {
        while (pendingFrames.length > 0) {
          const queued = pendingFrames.shift()!;
          try {
            queued.close();
          } catch {
            // Ignore already-closed frame.
          }
        }
      };

      const frameStream = new ReadableStream<VideoFrameLike>(
        {
          start(controller) {
            frameController = controller;
          },
          pull(controller) {
            if (pendingFrames.length > 0) {
              pullWaiting = false;
              controller.enqueue(pendingFrames.shift()!);
            } else {
              pullWaiting = true;
            }
          },
          cancel() {
            streamClosed = true;
            pullWaiting = false;
            closePendingFrames();
          },
        },
        // Keep unconsumed VideoFrames in `pendingFrames` so cancel()/stopSlot() closes every one deterministically.
        { highWaterMark: 0 },
      );

      const enqueueFrame = (frame: VideoFrameLike): void => {
        if (streamClosed || !frameController) {
          try {
            frame.close();
          } catch {
            // Ignore already-closed frame.
          }
          return;
        }
        if (pullWaiting) {
          pullWaiting = false;
          try {
            frameController.enqueue(frame);
          } catch {
            try {
              frame.close();
            } catch {
              // Ignore already-closed frame.
            }
          }
        } else {
          pendingFrames.push(frame);
        }
      };

      const closeFrameStream = (): void => {
        streamClosed = true;
        pullWaiting = false;
        closePendingFrames();
        if (frameController) {
          try {
            frameController.close();
          } catch {
            // Ignore already-closed controller.
          }
        }
      };

      return { frameStream, enqueueFrame, closeFrameStream };
    };

    if (command.channel === "computer-use") {
      const tracked = computerTargetsByConn.get(command.connectionId)?.get(command.targetId);
      const track = tracked?.track ?? null;
      if (tracked && (tracked.offscreen || tracked.minimized)) {
        callbacks.onCaptureUnavailable(
          command.streamEpoch,
          tracked.offscreen ? "offscreen-capture" : "capture-unavailable",
        );
        return;
      }

      // If a borrowed track exists and MediaStreamTrackProcessor is available (and it is not backed
      // by our WKWebView native preview tap), keep the direct track processor path.
      const nativeTapProbe = track
        ? subscribeNativeTrackFrames(track, () => undefined, () => undefined)
        : null;
      const hasNativeTap = nativeTapProbe !== null;
      nativeTapProbe?.();

      if (track && track.readyState !== "ended" && hasTrackProcessor && !hasNativeTap) {
        const encoder = createTargetStreamEncoder(
          {
            channel: "computer-use",
            targetId: command.targetId,
            streamEpoch: command.streamEpoch,
            mode,
            quality: command.quality,
            track,
            ownsStream: false,
            ...(viewport ? { viewport } : {}),
          },
          callbacks,
          options,
        );
        if (terminated) return;
        slots.set(command.streamKey, {
          streamKey: command.streamKey,
          connectionId: command.connectionId,
          channel: "computer-use",
          targetId: command.targetId,
          encoder,
          enqueueFrame: null,
          closeFrameStream: null,
          detachNativeTap: null,
          onCaptureUnavailable: callbacks.onCaptureUnavailable,
        });
        return;
      }

      // WKWebView W4 & Rust publisher raw-frame path: receive BGRA frames either via
      // `streamSender.frame` (`/__frame/<id>`) or via our local preview's NativeFrameTap.
      if (!VideoFrameCtor) {
        callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
        return;
      }
      if (!tracked && hasTrackProcessor && !hasNativeTap) {
        // Preserve existing contract when MediaStreamTrackProcessor mode expects a synced local track.
        callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
        return;
      }

      const { frameStream, enqueueFrame, closeFrameStream } = createRawFramePipeline();
      const encoder = createTargetStreamEncoder(
        {
          channel: "computer-use",
          targetId: command.targetId,
          streamEpoch: command.streamEpoch,
          mode,
          quality: command.quality,
          frameStream,
          preScaled: false,
          skipInputFpsThrottle: false,
          onFrameConsumed: (consumedFrame) => {
            const frameSeq = frameSeqByFrame.get(consumedFrame);
            if (frameSeq === undefined || disposed) return;
            if (slots.get(command.streamKey)?.encoder.streamEpoch !== command.streamEpoch) return;
            void bridge.streamSender
              .ackFrame({
                streamKey: command.streamKey,
                streamEpoch: command.streamEpoch,
                frameSeq,
              })
              .catch(() => undefined);
          },
          ...(viewport ? { viewport } : {}),
        },
        callbacks,
        options,
      );
      if (terminated) {
        closeFrameStream();
        return;
      }

      let detachNativeTap: (() => void) | null = null;
      if (track && hasNativeTap) {
        detachNativeTap = subscribeNativeTrackFrames(
          track,
          (nativeFrame) => {
            if (disposed || slots.get(command.streamKey)?.encoder.streamEpoch !== command.streamEpoch) return;
            try {
              const vf = new VideoFrameCtor(nativeFrame.bgra, {
                format: "BGRA",
                codedWidth: nativeFrame.width,
                codedHeight: nativeFrame.height,
                timestamp: nativeFrame.timestampUs,
                colorSpace: SRGB_VIDEO_FRAME_COLOR_SPACE,
              });
              enqueueFrame(vf);
            } catch {
              // Ignore malformed native tap frame.
            }
          },
          () => {
            const active = slots.get(command.streamKey);
            if (!active || active.encoder.streamEpoch !== command.streamEpoch) return;
            if (active.detachNativeTap !== null) {
              stopSlot(command.streamKey);
              callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
            }
          },
        );
      }

      slots.set(command.streamKey, {
        streamKey: command.streamKey,
        connectionId: command.connectionId,
        channel: "computer-use",
        targetId: command.targetId,
        encoder,
        enqueueFrame,
        closeFrameStream,
        detachNativeTap,
        onCaptureUnavailable: callbacks.onCaptureUnavailable,
      });
      return;
    }

    // Raw BGRA presentation frames adapted into a `ReadableStream<VideoFrameLike>` for `TargetStreamEncoder`.
    if (!VideoFrameCtor) {
      callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
      return;
    }

    const { frameStream, enqueueFrame, closeFrameStream } = createRawFramePipeline();

    const encoder = createTargetStreamEncoder(
      {
        channel: "browser",
        targetId: command.targetId,
        streamEpoch: command.streamEpoch,
        mode,
        quality: command.quality,
        frameStream,
        preScaled: true,
        skipInputFpsThrottle: true,
        expectInitialFrameTimeout: true,
        onFrameConsumed: (consumedFrame) => {
          const frameSeq = frameSeqByFrame.get(consumedFrame);
          if (frameSeq === undefined || disposed) return;
          if (slots.get(command.streamKey)?.encoder.streamEpoch !== command.streamEpoch) return;
          void bridge.streamSender
            .ackFrame({
              streamKey: command.streamKey,
              streamEpoch: command.streamEpoch,
              frameSeq,
            })
            .catch(() => undefined);
        },
        ...(viewport ? { viewport } : {}),
      },
      callbacks,
      options,
    );
    if (terminated) {
      closeFrameStream();
      return;
    }
    slots.set(command.streamKey, {
      streamKey: command.streamKey,
      connectionId: command.connectionId,
      channel: "browser",
      targetId: command.targetId,
      encoder,
      enqueueFrame,
      closeFrameStream,
      detachNativeTap: null,
      onCaptureUnavailable: callbacks.onCaptureUnavailable,
    });
  };

  const deliverRawFrameBytes = (payload: BridgeStreamSenderRawFrame, bgra: Uint8Array): void => {
    if (disposed || !VideoFrameCtor) return;
    const slot = slots.get(payload.streamKey);
    if (
      !slot
      || slot.encoder.streamEpoch !== payload.streamEpoch
      || !slot.enqueueFrame
    ) {
      return;
    }
    // If Rust publisher is driving this slot via `streamSender.frame`, detach any local preview tap
    // so frames are never double-fed into the encoder.
    if (slot.detachNativeTap) {
      slot.detachNativeTap();
      slot.detachNativeTap = null;
    }
    if (
      payload.pixelFormat !== "BGRA"
      || !(bgra instanceof Uint8Array)
      || !Number.isSafeInteger(payload.width)
      || !Number.isSafeInteger(payload.height)
      || payload.width < 2
      || payload.height < 2
      || payload.width > MAX_RAW_FRAME_LONG_EDGE
      || payload.height > MAX_RAW_FRAME_LONG_EDGE
      || payload.width * payload.height > MAX_RAW_FRAME_PIXELS
      || bgra.byteLength > MAX_RAW_FRAME_BYTES
      || bgra.byteLength !== payload.width * payload.height * 4
    ) {
      return;
    }
    if (payload.cssWidth !== undefined && payload.cssHeight !== undefined) {
      slot.encoder.updateViewport({ cssWidth: payload.cssWidth, cssHeight: payload.cssHeight });
    }
    let frame: VideoFrameLike;
    try {
      frame = new VideoFrameCtor(bgra, {
        format: "BGRA",
        codedWidth: payload.width,
        codedHeight: payload.height,
        timestamp: payload.timestampUs,
        colorSpace: SRGB_VIDEO_FRAME_COLOR_SPACE,
      });
    } catch {
      stopSlot(payload.streamKey);
      slot.onCaptureUnavailable(payload.streamEpoch, "capture-unavailable");
      return;
    }
    frameSeqByFrame.set(frame, payload.frameSeq);
    slot.enqueueFrame(frame);
  };

  const handleIncomingRawFrame = (payload: BridgeStreamSenderRawFrame): void => {
    if (disposed || !VideoFrameCtor) return;
    const slot = slots.get(payload.streamKey);
    if (
      !slot
      || slot.encoder.streamEpoch !== payload.streamEpoch
      || !slot.enqueueFrame
    ) {
      return;
    }
    if (payload.bgra instanceof Uint8Array) {
      deliverRawFrameBytes(payload, payload.bgra);
      return;
    }
    const frameUrl = resolveSafeFrameUrl(payload);
    if (!frameUrl || !fetchFrameImpl) return;
    void fetchFrameImpl(frameUrl, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok || disposed) return;
        const bytes = new Uint8Array(await response.arrayBuffer());
        deliverRawFrameBytes(payload, bytes);
      })
      .catch(() => undefined);
  };

  const unsubscribeFrames = bridge.on.streamSenderFrame(handleIncomingRawFrame);

  const unsubscribeCommands = bridge.on.streamSenderCommand((command) => {
    if (disposed) return;
    switch (command.op) {
      case "start-video":
      case "start-jpeg":
        handleStartCommand(command);
        return;
      case "reconfigure-quality": {
        const active = slots.get(command.streamKey);
        if (active && active.encoder.streamEpoch === command.streamEpoch) {
          active.encoder.reconfigureQuality(command.quality);
        }
        return;
      }
      case "emit-keyframe": {
        const active = slots.get(command.streamKey);
        if (active && active.encoder.streamEpoch === command.streamEpoch) {
          active.encoder.requestKeyframe();
        }
        return;
      }
      case "update-viewport": {
        const active = slots.get(command.streamKey);
        if (active) {
          active.encoder.updateViewport({ cssWidth: command.cssWidth, cssHeight: command.cssHeight });
        }
        return;
      }
      case "stop":
        stopSlot(command.streamKey);
        return;
    }
  });

  // Report probed WebCodecs capabilities immediately to main.
  void probeCapabilities()
    .then((capabilities) => {
      if (disposed) return;
      return bridge.streamSender.reportCapabilities({ capabilities });
    })
    .catch(() => {
      if (disposed) return;
      void bridge.streamSender.reportCapabilities({
        capabilities: { codecs: [], jpeg: typeof OffscreenCanvas !== "undefined" },
      }).catch(() => undefined);
    });

  const port: ManagedRemoteStreamSender = {
    syncComputerTargets(connectionId: string, targets: readonly ManagedComputerStreamTarget[]): void {
      if (disposed) return;
      const previous = computerTargetsByConn.get(connectionId) ?? new Map<string, TrackedComputerEntry>();
      const next = new Map<string, TrackedComputerEntry>();
      const nextIds = new Set<string>();

      for (const item of targets) {
        if (!item.targetId || nextIds.has(item.targetId)) continue;
        nextIds.add(item.targetId);
        const track = item.offscreen || item.minimized === true ? null : liveVideoTrackOf(item.stream);
        const prev = previous.get(item.targetId);

        if (
          prev
          && prev.track === track
          && prev.offscreen === item.offscreen
          && prev.minimized === (item.minimized === true)
        ) {
          next.set(item.targetId, prev);
          continue;
        }

        if (prev) {
          clearTrackedEntry(prev);
          if (prev.track !== track || item.offscreen || item.minimized === true) {
            stopComputerSlot(connectionId, item.targetId);
          }
        }

        let cleanupListener: (() => void) | null = null;
        if (track) {
          const onEnded = (): void => {
            const current = computerTargetsByConn.get(connectionId)?.get(item.targetId);
            if (!current || current.track !== track) return;
            stopComputerSlot(connectionId, item.targetId);
            const updated: TrackedComputerEntry = {
              targetId: item.targetId,
              track: null,
              offscreen: current.offscreen,
              minimized: current.minimized,
              cleanupListener: null,
            };
            computerTargetsByConn.get(connectionId)?.set(item.targetId, updated);
            pushMetaForConnection(connectionId);
          };
          track.addEventListener?.("ended", onEnded, { once: true });
          cleanupListener = () => {
            try {
              track.removeEventListener?.("ended", onEnded);
            } catch {
              // Ignore.
            }
          };
        }

        next.set(item.targetId, {
          targetId: item.targetId,
          track,
          offscreen: item.offscreen,
          minimized: item.minimized === true,
          cleanupListener,
        });
      }

      for (const [removedId, prev] of previous.entries()) {
        if (!nextIds.has(removedId)) {
          clearTrackedEntry(prev);
          stopComputerSlot(connectionId, removedId);
        }
      }

      if (next.size === 0) {
        computerTargetsByConn.delete(connectionId);
      } else {
        computerTargetsByConn.set(connectionId, next);
      }
      pushMetaForConnection(connectionId);
    },
  };

  const handle: DesktopStreamSenderHandle = {
    port,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (activeSenderByBridge.get(bridge) === handle) {
        activeSenderByBridge.delete(bridge);
      }
      unsubscribeCommands();
      unsubscribeFrames();
      for (const streamKey of [...slots.keys()]) {
        stopSlot(streamKey);
      }
      for (const [connectionId, map] of [...computerTargetsByConn.entries()]) {
        for (const entry of map.values()) {
          clearTrackedEntry(entry);
        }
        map.clear();
        void bridge.streamSender.syncComputerTargets({ connectionId, targets: [] }).catch(() => undefined);
      }
      computerTargetsByConn.clear();
      lastMetaJsonByConn.clear();
    },
  };

  activeSenderByBridge.set(bridge, handle);
  return handle;
}
