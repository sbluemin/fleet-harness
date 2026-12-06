/**
 * Managed Desktop remote stream sender scheduler (`screen/stream-sender/index.ts`).
 *
 * Single sender codebase & scheduler for both:
 * - Computer Use borrowed multi-window `MediaStream` tracks (`port.syncComputerTargets`)
 * - Watched Fleet Browser GPU tab capture tracks (`chromeMediaSource: "tab"` via short-lived `mediaSourceId`)
 *
 * Security & lifecycle invariants:
 * - Zero Node or Electron imports (R4 renderer boundary).
 * - Zero server origins, hosts, ports, lock tokens, or cookies ever enter this module.
 * - Borrowed Computer Use tracks are NEVER stopped here; only our reader is cancelled and frames closed.
 * - Self-opened Browser tab capture tracks are ALWAYS stopped on stop, revoke, replacement, or dispose.
 * - Each target owns an independent `VideoEncoder`, `lastFrame`, `streamEpoch`, and `seq`.
 */

import {
  type RemoteStreamCapabilities,
  type RemoteStreamVideoCodec,
} from "@fleet-console/protocol/foundation/remote-stream/contract";

import type {
  BridgeComputerStreamTargetMeta,
  BridgeStreamSenderCommand,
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
} from "./target-encoder.js";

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
    clearTabCapture(input: { readonly streamKey: string; readonly streamEpoch?: number }): Promise<{ readonly ok: true }>;
  };
  readonly on: {
    streamSenderCommand(listener: (command: BridgeStreamSenderCommand) => void): () => void;
  };
}

export interface DesktopStreamSenderOptions extends TargetEncoderEnv {
  readonly getTabMediaStream?: (mediaSourceId: string) => Promise<MediaStream>;
  readonly probeCapabilities?: () => Promise<RemoteStreamCapabilities>;
  /** Maximum wait for `getUserMedia` to settle when opening a watched browser tab GPU track. */
  readonly tabCaptureAcquireTimeoutMs?: number;
}

const DEFAULT_TAB_CAPTURE_ACQUIRE_TIMEOUT_MS = 2_000;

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
  const trackProcessorAvailable = hasTrackProcessor
    ?? (typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === "function");
  const jpeg = typeof OffscreenCanvas !== "undefined";

  if (!ctor || !trackProcessorAvailable) {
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

function defaultGetTabMediaStream(mediaSourceId: string): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    return Promise.reject(new Error("get_user_media_unavailable"));
  }
  const constraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: mediaSourceId,
      },
    },
  } as unknown as MediaStreamConstraints;
  return navigator.mediaDevices.getUserMedia(constraints);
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

  const getTabMediaStream = options.getTabMediaStream ?? defaultGetTabMediaStream;
  const scheduleTimer = options.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const cancelTimer = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const tabCaptureAcquireTimeoutMs = options.tabCaptureAcquireTimeoutMs ?? DEFAULT_TAB_CAPTURE_ACQUIRE_TIMEOUT_MS;
  const probeCapabilities = options.probeCapabilities
    ?? (() => probeWebCodecsEncoderCapabilities(
      options.VideoEncoder,
      options.MediaStreamTrackProcessor !== undefined ? true : undefined,
    ));

  let disposed = false;
  const slots = new Map<string, ActiveSlotRecord>();
  const startGenerations = new Map<string, number>();
  const pendingTabAcquireTimers = new Map<string, { readonly generation: number; readonly handle: unknown }>();
  const computerTargetsByConn = new Map<string, Map<string, TrackedComputerEntry>>();
  const lastMetaJsonByConn = new Map<string, string>();

  const stopOwnedStream = (stream: MediaStream | null): void => {
    if (!stream || typeof stream.getTracks !== "function") return;
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  };

  const clearPendingAcquireTimer = (streamKey: string, onlyGeneration?: number): void => {
    const pending = pendingTabAcquireTimers.get(streamKey);
    if (!pending) return;
    if (onlyGeneration !== undefined && pending.generation !== onlyGeneration) return;
    pendingTabAcquireTimers.delete(streamKey);
    cancelTimer(pending.handle);
  };

  const bumpGeneration = (streamKey: string): number => {
    const next = (startGenerations.get(streamKey) ?? 0) + 1;
    startGenerations.set(streamKey, next);
    return next;
  };

  const stopSlot = (streamKey: string): void => {
    bumpGeneration(streamKey);
    clearPendingAcquireTimer(streamKey);
    const active = slots.get(streamKey);
    if (!active) return;
    slots.delete(streamKey);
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
    const generation = bumpGeneration(command.streamKey);
    const mode = command.op === "start-video" ? command.codec : "jpeg";
    const viewport = command.cssWidth !== undefined && command.cssHeight !== undefined
      ? { cssWidth: command.cssWidth, cssHeight: command.cssHeight }
      : undefined;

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

    if (command.channel === "computer-use") {
      const tracked = computerTargetsByConn.get(command.connectionId)?.get(command.targetId);
      const track = tracked?.track ?? null;
      if (!tracked || tracked.offscreen || tracked.minimized || !track || track.readyState === "ended") {
        callbacks.onCaptureUnavailable(
          command.streamEpoch,
          tracked?.offscreen ? "offscreen-capture" : "capture-unavailable",
        );
        return;
      }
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
      slots.set(command.streamKey, {
        streamKey: command.streamKey,
        connectionId: command.connectionId,
        channel: "computer-use",
        targetId: command.targetId,
        encoder,
      });
      return;
    }

    // Browser watched tab GPU capture (self-opened, MUST stop tracks on stop/revoke/dispose).
    const mediaSourceId = command.mediaSourceId;
    if (!mediaSourceId) {
      callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
      return;
    }

    const isCurrentGeneration = (): boolean =>
      !disposed && startGenerations.get(command.streamKey) === generation;

    let settled = false;
    if (tabCaptureAcquireTimeoutMs > 0) {
      const handle = scheduleTimer(() => {
        clearPendingAcquireTimer(command.streamKey, generation);
        if (settled || !isCurrentGeneration()) return;
        settled = true;
        void bridge.streamSender
          .clearTabCapture({ streamKey: command.streamKey, streamEpoch: command.streamEpoch })
          .catch(() => undefined);
        callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
      }, tabCaptureAcquireTimeoutMs);
      pendingTabAcquireTimers.set(command.streamKey, { generation, handle });
    }

    void getTabMediaStream(mediaSourceId).then(
      (stream) => {
        clearPendingAcquireTimer(command.streamKey, generation);
        if (settled || !isCurrentGeneration()) {
          // Late resolution after timeout, stop, replacement, or dispose: stop self-opened tracks
          // immediately and never emit stale events or clear a newer generation's reservation.
          stopOwnedStream(stream);
          return;
        }
        settled = true;
        void bridge.streamSender
          .clearTabCapture({ streamKey: command.streamKey, streamEpoch: command.streamEpoch })
          .catch(() => undefined);

        const track = liveVideoTrackOf(stream);
        if (!stream || !track) {
          stopOwnedStream(stream);
          callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
          return;
        }

        const encoder = createTargetStreamEncoder(
          {
            channel: "browser",
            targetId: command.targetId,
            streamEpoch: command.streamEpoch,
            mode,
            quality: command.quality,
            track,
            ownsStream: true,
            ownedStream: stream,
            ...(viewport ? { viewport } : {}),
          },
          callbacks,
          options,
        );
        slots.set(command.streamKey, {
          streamKey: command.streamKey,
          connectionId: command.connectionId,
          channel: "browser",
          targetId: command.targetId,
          encoder,
        });
      },
      () => {
        clearPendingAcquireTimer(command.streamKey, generation);
        if (settled || !isCurrentGeneration()) {
          return;
        }
        settled = true;
        void bridge.streamSender
          .clearTabCapture({ streamKey: command.streamKey, streamEpoch: command.streamEpoch })
          .catch(() => undefined);
        callbacks.onCaptureUnavailable(command.streamEpoch, "capture-unavailable");
      },
    );
  };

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
      for (const streamKey of [...pendingTabAcquireTimers.keys()]) {
        clearPendingAcquireTimer(streamKey);
      }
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
      startGenerations.clear();
    },
  };

  activeSenderByBridge.set(bridge, handle);
  return handle;
}
