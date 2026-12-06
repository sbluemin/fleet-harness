/**
 * Shared pure fallback and resubscribe state machines for remote streaming.
 *
 * Used identically by Fleet Browser and Computer Use across Desktop, Web, and Mobile
 * receivers and the managed Desktop publisher so WebCodecs -> JPEG fallback, target
 * switching, and reconnect recovery never diverge between features.
 *
 * Pure deterministic transitions only — no timers, WebSocket, WebCodecs, or DOM APIs.
 *
 * Key invariants:
 * - Single encoding per target (no dual encoding).
 * - Once a target falls back to JPEG during an active demand, it stays in JPEG until that
 *   demand ends (viewerCount drops to 0) rather than oscillating back to video.
 * - Slow-viewer backpressure / packet loss recovers individually via config/key without
 *   triggering target-wide JPEG fallback.
 * - Stale streamEpoch / seq frames and mismatched target frames are dropped.
 */

import {
  sameRemoteStreamTarget,
  type RemoteStreamCapabilities,
  type RemoteStreamDecoderConfigHeader,
  type RemoteStreamEndReason,
  type RemoteStreamFallbackReason,
  type RemoteStreamFallbackRequestMessage,
  type RemoteStreamJpegFrameHeader,
  type RemoteStreamKeyframeReason,
  type RemoteStreamMediaMode,
  type RemoteStreamQuality,
  type RemoteStreamRequestKeyframeMessage,
  type RemoteStreamSetQualityMessage,
  type RemoteStreamStateNoticeMessage,
  type RemoteStreamSubscribeMessage,
  type RemoteStreamSubscribedMessage,
  type RemoteStreamTargetDemandMessage,
  type RemoteStreamTargetRef,
  type RemoteStreamUnsubscribeMessage,
  type RemoteStreamVideoChunkHeader,
  type RemoteStreamVideoCodec,
} from "./contract.js";

// ---------- Receiver / Viewer Session State Machine ----------

export type RemoteStreamSessionPhase =
  | "idle"
  | "subscribing"
  | "awaiting-config"
  | "awaiting-keyframe"
  | "streaming-video"
  | "streaming-jpeg"
  | "reconnecting"
  | "ended";

export interface RemoteStreamSessionState {
  readonly phase: RemoteStreamSessionPhase;
  readonly capabilities: RemoteStreamCapabilities;
  readonly target: RemoteStreamTargetRef | null;
  readonly quality: RemoteStreamQuality;
  readonly activeMode: RemoteStreamMediaMode;
  readonly streamEpoch: number | null;
  readonly lastSeq: number;
  readonly decoderConfigured: boolean;
  readonly paused: boolean;
  readonly forceJpegForTarget: boolean;
  readonly fallbackReason: RemoteStreamFallbackReason | null;
  readonly endReason: RemoteStreamEndReason | null;
}

export type RemoteStreamSessionEvent =
  | { readonly type: "subscribe"; readonly target: RemoteStreamTargetRef; readonly quality?: RemoteStreamQuality }
  | { readonly type: "unsubscribe" }
  | { readonly type: "set-quality"; readonly quality: RemoteStreamQuality }
  | { readonly type: "subscribed"; readonly message: RemoteStreamSubscribedMessage }
  | { readonly type: "stream-state"; readonly message: RemoteStreamStateNoticeMessage }
  | { readonly type: "decoder-config"; readonly header: RemoteStreamDecoderConfigHeader; readonly description: Uint8Array }
  | { readonly type: "video-chunk"; readonly header: RemoteStreamVideoChunkHeader; readonly data: Uint8Array }
  | { readonly type: "jpeg"; readonly header: RemoteStreamJpegFrameHeader; readonly data: Uint8Array }
  | {
    readonly type: "local-fallback";
    readonly reason: RemoteStreamFallbackReason;
    readonly codec?: RemoteStreamVideoCodec;
  }
  | { readonly type: "transport-disconnected" }
  | { readonly type: "transport-connected" };

export type RemoteStreamSessionAction =
  | {
    readonly type: "send-control";
    readonly message:
      | RemoteStreamSubscribeMessage
      | RemoteStreamUnsubscribeMessage
      | RemoteStreamSetQualityMessage
      | RemoteStreamRequestKeyframeMessage
      | RemoteStreamFallbackRequestMessage;
  }
  | { readonly type: "configure-decoder"; readonly header: RemoteStreamDecoderConfigHeader; readonly description: Uint8Array }
  | { readonly type: "decode-video-chunk"; readonly header: RemoteStreamVideoChunkHeader; readonly data: Uint8Array }
  | { readonly type: "render-jpeg"; readonly header: RemoteStreamJpegFrameHeader; readonly data: Uint8Array }
  | { readonly type: "reset-decoder" }
  | { readonly type: "clear-surface" };

export interface RemoteStreamSessionTransition {
  readonly state: RemoteStreamSessionState;
  readonly actions: readonly RemoteStreamSessionAction[];
}

export function createRemoteStreamSessionState(
  capabilities: RemoteStreamCapabilities,
  quality: RemoteStreamQuality = "balanced",
): RemoteStreamSessionState {
  const webcodecsUnsupported = capabilities.codecs.length === 0;
  return {
    phase: "idle",
    capabilities,
    target: null,
    quality,
    activeMode: webcodecsUnsupported ? "jpeg" : capabilities.codecs[0]!,
    streamEpoch: null,
    lastSeq: 0,
    decoderConfigured: false,
    paused: false,
    forceJpegForTarget: webcodecsUnsupported,
    fallbackReason: webcodecsUnsupported ? "webcodecs-unsupported" : null,
    endReason: null,
  };
}

function isLocalWebCodecsUnavailable(capabilities: RemoteStreamCapabilities): boolean {
  return capabilities.codecs.length === 0;
}

export function transitionRemoteStreamSession(
  state: RemoteStreamSessionState,
  event: RemoteStreamSessionEvent,
): RemoteStreamSessionTransition {
  const actions: RemoteStreamSessionAction[] = [];

  switch (event.type) {
    case "subscribe": {
      const nextQuality = event.quality ?? state.quality;
      const switchingTarget = state.target !== null && !sameRemoteStreamTarget(state.target, event.target);
      if (switchingTarget && state.phase !== "idle" && state.phase !== "ended") {
        actions.push({
          type: "send-control",
          message: {
            type: "unsubscribe",
            channel: state.target!.channel,
            targetId: state.target!.targetId,
          },
        });
      }
      if (state.decoderConfigured) {
        actions.push({ type: "reset-decoder" });
      }
      if (switchingTarget || state.phase === "ended") {
        actions.push({ type: "clear-surface" });
      }

      const webcodecsUnsupported = isLocalWebCodecsUnavailable(state.capabilities);
      const freshTargetSession = switchingTarget || state.phase === "ended";
      const nextForceJpeg = freshTargetSession ? webcodecsUnsupported : (state.forceJpegForTarget || webcodecsUnsupported);
      const nextFallbackReason = freshTargetSession
        ? (webcodecsUnsupported ? "webcodecs-unsupported" : null)
        : (nextForceJpeg ? (state.fallbackReason ?? "webcodecs-unsupported") : null);

      actions.push({
        type: "send-control",
        message: {
          type: "subscribe",
          channel: event.target.channel,
          targetId: event.target.targetId,
          quality: nextQuality,
        },
      });
      if (nextForceJpeg && !webcodecsUnsupported) {
        actions.push({
          type: "send-control",
          message: {
            type: "fallback-request",
            channel: event.target.channel,
            targetId: event.target.targetId,
            mode: "jpeg",
            reason: nextFallbackReason ?? "viewer-fallback",
          },
        });
      }

      return {
        state: {
          phase: "subscribing",
          capabilities: state.capabilities,
          target: event.target,
          quality: nextQuality,
          activeMode: nextForceJpeg ? "jpeg" : state.capabilities.codecs[0]!,
          streamEpoch: null,
          lastSeq: 0,
          decoderConfigured: false,
          paused: false,
          forceJpegForTarget: nextForceJpeg,
          fallbackReason: nextFallbackReason,
          endReason: null,
        },
        actions,
      };
    }

    case "unsubscribe": {
      if (state.target !== null && state.phase !== "idle" && state.phase !== "ended") {
        actions.push({
          type: "send-control",
          message: {
            type: "unsubscribe",
            channel: state.target.channel,
            targetId: state.target.targetId,
          },
        });
      }
      if (state.decoderConfigured) {
        actions.push({ type: "reset-decoder" });
      }
      if (state.target !== null) {
        actions.push({ type: "clear-surface" });
      }
      const webcodecsUnsupported = isLocalWebCodecsUnavailable(state.capabilities);
      return {
        state: {
          phase: "idle",
          capabilities: state.capabilities,
          target: null,
          quality: state.quality,
          activeMode: webcodecsUnsupported ? "jpeg" : state.capabilities.codecs[0]!,
          streamEpoch: null,
          lastSeq: 0,
          decoderConfigured: false,
          paused: false,
          forceJpegForTarget: webcodecsUnsupported,
          fallbackReason: webcodecsUnsupported ? "webcodecs-unsupported" : null,
          endReason: null,
        },
        actions,
      };
    }

    case "set-quality": {
      if (event.quality === state.quality) return { state, actions };
      if (state.target !== null && state.phase !== "idle" && state.phase !== "ended" && state.phase !== "reconnecting") {
        actions.push({
          type: "send-control",
          message: {
            type: "set-quality",
            channel: state.target.channel,
            targetId: state.target.targetId,
            quality: event.quality,
          },
        });
      }
      return {
        state: { ...state, quality: event.quality },
        actions,
      };
    }

    case "subscribed": {
      const msg = event.message;
      if (!sameRemoteStreamTarget(state.target, msg)) return { state, actions };
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "reconnecting") {
        return { state, actions };
      }
      if (state.streamEpoch !== null && msg.streamEpoch < state.streamEpoch) {
        return { state, actions };
      }
      if (state.streamEpoch === msg.streamEpoch && state.phase !== "subscribing") {
        return { state: { ...state, quality: msg.quality }, actions };
      }
      const needJpeg = state.forceJpegForTarget || msg.mode === "jpeg" || !state.capabilities.codecs.includes(msg.mode);
      if (needJpeg && msg.mode !== "jpeg") {
        const reason: RemoteStreamFallbackReason = isLocalWebCodecsUnavailable(state.capabilities)
          ? "webcodecs-unsupported"
          : (state.fallbackReason ?? "codec-unsupported");
        if (state.decoderConfigured) {
          actions.push({ type: "reset-decoder" });
        }
        actions.push({
          type: "send-control",
          message: {
            type: "fallback-request",
            channel: msg.channel,
            targetId: msg.targetId,
            mode: "jpeg",
            reason,
            codec: msg.mode,
          },
        });
        return {
          state: {
            ...state,
            phase: "streaming-jpeg",
            activeMode: "jpeg",
            quality: msg.quality,
            streamEpoch: msg.streamEpoch,
            lastSeq: 0,
            decoderConfigured: false,
            paused: false,
            forceJpegForTarget: true,
            fallbackReason: reason,
          },
          actions,
        };
      }
      if (state.decoderConfigured) {
        actions.push({ type: "reset-decoder" });
      }
      return {
        state: {
          ...state,
          phase: needJpeg ? "streaming-jpeg" : "awaiting-config",
          activeMode: needJpeg ? "jpeg" : msg.mode,
          quality: msg.quality,
          streamEpoch: msg.streamEpoch,
          lastSeq: 0,
          decoderConfigured: false,
          paused: false,
        },
        actions,
      };
    }

    case "stream-state": {
      const msg = event.message;
      if (!sameRemoteStreamTarget(state.target, msg)) return { state, actions };
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "reconnecting") {
        return { state, actions };
      }
      if (state.streamEpoch !== null && msg.streamEpoch < state.streamEpoch) {
        return { state, actions };
      }
      const sameEpoch = state.streamEpoch === msg.streamEpoch;
      if (msg.status === "ended") {
        if (state.decoderConfigured) {
          actions.push({ type: "reset-decoder" });
        }
        actions.push({ type: "clear-surface" });
        return {
          state: {
            ...state,
            phase: "ended",
            streamEpoch: msg.streamEpoch,
            lastSeq: 0,
            decoderConfigured: false,
            paused: false,
            endReason: (msg.reason as RemoteStreamEndReason | undefined) ?? "target-closed",
          },
          actions,
        };
      }
      if (msg.status === "paused") {
        if (state.paused && sameEpoch) {
          return { state, actions };
        }
        if (state.decoderConfigured) {
          actions.push({ type: "reset-decoder" });
        }
        if (!state.paused) {
          actions.push({ type: "clear-surface" });
        }
        const needJpeg = state.forceJpegForTarget || msg.mode === "jpeg" || !state.capabilities.codecs.includes(msg.mode);
        return {
          state: {
            ...state,
            phase: needJpeg ? "streaming-jpeg" : "awaiting-config",
            activeMode: needJpeg ? "jpeg" : msg.mode,
            streamEpoch: msg.streamEpoch,
            lastSeq: sameEpoch ? state.lastSeq : 0,
            decoderConfigured: false,
            paused: true,
          },
          actions,
        };
      }
      if (msg.status === "fallback" || msg.mode === "jpeg") {
        if (state.decoderConfigured) {
          actions.push({ type: "reset-decoder" });
        }
        return {
          state: {
            ...state,
            phase: "streaming-jpeg",
            activeMode: "jpeg",
            streamEpoch: msg.streamEpoch,
            lastSeq: sameEpoch ? state.lastSeq : 0,
            decoderConfigured: false,
            paused: false,
            fallbackReason: (msg.reason as RemoteStreamFallbackReason | undefined) ?? state.fallbackReason ?? "viewer-fallback",
          },
          actions,
        };
      }
      if (state.forceJpegForTarget || !state.capabilities.codecs.includes(msg.mode)) {
        if (state.paused) {
          return {
            state: {
              ...state,
              phase: "streaming-jpeg",
              activeMode: "jpeg",
              streamEpoch: msg.streamEpoch,
              lastSeq: sameEpoch ? state.lastSeq : 0,
              decoderConfigured: false,
              paused: false,
            },
            actions,
          };
        }
        return { state, actions };
      }
      const epochChanged = state.streamEpoch === null || msg.streamEpoch > state.streamEpoch;
      if (epochChanged || state.paused) {
        if (state.decoderConfigured) {
          actions.push({ type: "reset-decoder" });
        }
        return {
          state: {
            ...state,
            phase: "awaiting-config",
            activeMode: msg.mode,
            streamEpoch: msg.streamEpoch,
            lastSeq: sameEpoch ? state.lastSeq : 0,
            decoderConfigured: false,
            paused: false,
            fallbackReason: null,
          },
          actions,
        };
      }
      return { state, actions };
    }

    case "decoder-config": {
      const { header, description } = event;
      if (!sameRemoteStreamTarget(state.target, header)) return { state, actions };
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "reconnecting" || state.paused) {
        return { state, actions };
      }
      if (state.streamEpoch !== null && header.streamEpoch < state.streamEpoch) {
        return { state, actions };
      }
      if (state.forceJpegForTarget || !state.capabilities.codecs.includes(header.codec)) {
        const reason: RemoteStreamFallbackReason = isLocalWebCodecsUnavailable(state.capabilities)
          ? "webcodecs-unsupported"
          : (state.fallbackReason ?? "codec-unsupported");
        if (state.decoderConfigured) {
          actions.push({ type: "reset-decoder" });
        }
        if (!state.forceJpegForTarget) {
          actions.push({
            type: "send-control",
            message: {
              type: "fallback-request",
              channel: header.channel,
              targetId: header.targetId,
              mode: "jpeg",
              reason,
              codec: header.codec,
            },
          });
        }
        return {
          state: {
            ...state,
            phase: "streaming-jpeg",
            activeMode: "jpeg",
            decoderConfigured: false,
            forceJpegForTarget: true,
            fallbackReason: reason,
          },
          actions,
        };
      }

      if (state.decoderConfigured) {
        actions.push({ type: "reset-decoder" });
      }
      actions.push({ type: "configure-decoder", header, description });
      const sameEpoch = state.streamEpoch === header.streamEpoch;
      return {
        state: {
          ...state,
          phase: "awaiting-keyframe",
          activeMode: header.codec,
          streamEpoch: header.streamEpoch,
          lastSeq: sameEpoch ? state.lastSeq : 0,
          decoderConfigured: true,
          fallbackReason: null,
        },
        actions,
      };
    }

    case "video-chunk": {
      const { header, data } = event;
      if (!sameRemoteStreamTarget(state.target, header)) return { state, actions };
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "reconnecting" || state.paused) {
        return { state, actions };
      }
      if (state.forceJpegForTarget) {
        return { state, actions };
      }
      if (state.streamEpoch !== null && header.streamEpoch < state.streamEpoch) {
        return { state, actions };
      }
      const sameEpoch = state.streamEpoch === header.streamEpoch;
      if (sameEpoch && header.seq <= state.lastSeq) {
        return { state, actions };
      }
      if (!state.decoderConfigured || state.streamEpoch === null || header.streamEpoch > state.streamEpoch) {
        if (state.decoderConfigured) {
          actions.push({ type: "reset-decoder" });
        }
        actions.push({
          type: "send-control",
          message: {
            type: "request-keyframe",
            channel: header.channel,
            targetId: header.targetId,
            reason: "decoder-recovery",
          },
        });
        return {
          state: {
            ...state,
            phase: "awaiting-config",
            streamEpoch: header.streamEpoch,
            lastSeq: sameEpoch ? state.lastSeq : 0,
            decoderConfigured: false,
          },
          actions,
        };
      }

      if (state.phase === "awaiting-keyframe") {
        if (header.chunkType !== "key") {
          return { state, actions };
        }
        actions.push({ type: "decode-video-chunk", header, data });
        return {
          state: {
            ...state,
            phase: "streaming-video",
            activeMode: header.codec,
            lastSeq: header.seq,
          },
          actions,
        };
      }

      if (state.phase === "streaming-video") {
        if (header.chunkType === "delta" && state.lastSeq > 0 && header.seq > state.lastSeq + 1) {
          // Slow viewer / dropped delta recovers individually with a fresh keyframe — never triggers JPEG fallback.
          actions.push({
            type: "send-control",
            message: {
              type: "request-keyframe",
              channel: header.channel,
              targetId: header.targetId,
              reason: "packet-loss",
            },
          });
          return {
            state: {
              ...state,
              phase: "awaiting-keyframe",
            },
            actions,
          };
        }
        actions.push({ type: "decode-video-chunk", header, data });
        return {
          state: {
            ...state,
            lastSeq: header.seq,
          },
          actions,
        };
      }

      return { state, actions };
    }

    case "jpeg": {
      const { header, data } = event;
      if (!sameRemoteStreamTarget(state.target, header)) return { state, actions };
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "reconnecting" || state.paused) {
        return { state, actions };
      }
      if (state.streamEpoch !== null && header.streamEpoch < state.streamEpoch) {
        return { state, actions };
      }
      const sameEpoch = state.streamEpoch === header.streamEpoch;
      if (sameEpoch && header.seq <= state.lastSeq) {
        return { state, actions };
      }
      if (state.decoderConfigured) {
        actions.push({ type: "reset-decoder" });
      }
      actions.push({ type: "render-jpeg", header, data });
      return {
        state: {
          ...state,
          phase: "streaming-jpeg",
          activeMode: "jpeg",
          streamEpoch: header.streamEpoch,
          lastSeq: header.seq,
          decoderConfigured: false,
        },
        actions,
      };
    }

    case "local-fallback": {
      const isActiveSubscription =
        state.target !== null
        && !state.paused
        && state.phase !== "idle"
        && state.phase !== "ended"
        && state.phase !== "reconnecting";
      if (!isActiveSubscription) {
        return { state, actions };
      }
      if (state.decoderConfigured) {
        actions.push({ type: "reset-decoder" });
      }
      const shouldNotifyHub = !state.forceJpegForTarget || state.fallbackReason !== event.reason;
      if (shouldNotifyHub) {
        actions.push({
          type: "send-control",
          message: {
            type: "fallback-request",
            channel: state.target!.channel,
            targetId: state.target!.targetId,
            mode: "jpeg",
            reason: event.reason,
            ...(event.codec !== undefined ? { codec: event.codec } : {}),
          },
        });
      }
      return {
        state: {
          ...state,
          phase: "streaming-jpeg",
          activeMode: "jpeg",
          decoderConfigured: false,
          forceJpegForTarget: true,
          fallbackReason: event.reason,
        },
        actions,
      };
    }

    case "transport-disconnected": {
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "reconnecting") {
        return { state, actions };
      }
      if (state.decoderConfigured) {
        actions.push({ type: "reset-decoder" });
      }
      return {
        state: {
          ...state,
          phase: "reconnecting",
          streamEpoch: null,
          lastSeq: 0,
          decoderConfigured: false,
          paused: false,
        },
        actions,
      };
    }

    case "transport-connected": {
      if (state.phase !== "reconnecting" || state.target === null) {
        return { state, actions };
      }
      actions.push({
        type: "send-control",
        message: {
          type: "subscribe",
          channel: state.target.channel,
          targetId: state.target.targetId,
          quality: state.quality,
        },
      });
      const webcodecsUnsupported = isLocalWebCodecsUnavailable(state.capabilities);
      if (state.forceJpegForTarget && !webcodecsUnsupported) {
        actions.push({
          type: "send-control",
          message: {
            type: "fallback-request",
            channel: state.target.channel,
            targetId: state.target.targetId,
            mode: "jpeg",
            reason: state.fallbackReason ?? "viewer-fallback",
          },
        });
      }
      return {
        state: {
          ...state,
          phase: "subscribing",
          streamEpoch: null,
          lastSeq: 0,
          decoderConfigured: false,
          paused: false,
        },
        actions,
      };
    }
  }
}

// ---------- Publisher Target State Machine ----------

export interface RemoteStreamPublisherState extends RemoteStreamTargetRef {
  readonly capabilities: RemoteStreamCapabilities;
  readonly status: "idle" | "live" | "fallback" | "ended";
  readonly mode: RemoteStreamMediaMode;
  readonly quality: RemoteStreamQuality;
  readonly streamEpoch: number;
  readonly viewerCount: number;
  readonly demandMode: RemoteStreamMediaMode;
  readonly demandFallbackReason: RemoteStreamFallbackReason | null;
  readonly captureAvailable: boolean;
  readonly captureUnavailableReason: "capture-unavailable" | "offscreen-capture" | null;
  readonly encoderFailedCodecs: readonly RemoteStreamVideoCodec[];
  /** Locks JPEG fallback for the remainder of the current active demand (prevents repeated auto-promotion). */
  readonly fallbackLockedForDemand: boolean;
  readonly fallbackReason: RemoteStreamFallbackReason | null;
  readonly lastKeyframeRequestSeq: number;
  readonly pendingKeyframe: boolean;
}

export type RemoteStreamPublisherEvent =
  | { readonly type: "demand"; readonly message: RemoteStreamTargetDemandMessage }
  | { readonly type: "request-keyframe"; readonly reason: RemoteStreamKeyframeReason }
  | { readonly type: "capture-unavailable"; readonly reason: "capture-unavailable" | "offscreen-capture" }
  | { readonly type: "capture-available" }
  | {
    readonly type: "encoder-failed";
    readonly codec: RemoteStreamVideoCodec;
    readonly reason: "encoder-init-failed" | "encoder-error";
  }
  | { readonly type: "keyframe-emitted" }
  | { readonly type: "target-ended"; readonly reason: RemoteStreamEndReason };

export type RemoteStreamPublisherAction =
  | { readonly type: "start-video"; readonly codec: RemoteStreamVideoCodec; readonly quality: RemoteStreamQuality; readonly streamEpoch: number }
  | { readonly type: "start-jpeg"; readonly quality: RemoteStreamQuality; readonly streamEpoch: number; readonly reason: RemoteStreamFallbackReason }
  | { readonly type: "reconfigure-quality"; readonly mode: RemoteStreamMediaMode; readonly quality: RemoteStreamQuality; readonly streamEpoch: number }
  | { readonly type: "emit-keyframe"; readonly streamEpoch: number }
  | { readonly type: "stop-capture" }
  | { readonly type: "send-stream-state"; readonly message: RemoteStreamStateNoticeMessage };

export interface RemoteStreamPublisherTransition {
  readonly state: RemoteStreamPublisherState;
  readonly actions: readonly RemoteStreamPublisherAction[];
}

export function createRemoteStreamPublisherState(
  target: RemoteStreamTargetRef,
  capabilities: RemoteStreamCapabilities,
  quality: RemoteStreamQuality = "balanced",
): RemoteStreamPublisherState {
  const initialMode: RemoteStreamMediaMode = capabilities.codecs.length > 0 ? capabilities.codecs[0]! : "jpeg";
  return {
    channel: target.channel,
    targetId: target.targetId,
    capabilities,
    status: "idle",
    mode: initialMode,
    quality,
    streamEpoch: 0,
    viewerCount: 0,
    demandMode: initialMode,
    demandFallbackReason: null,
    captureAvailable: true,
    captureUnavailableReason: null,
    encoderFailedCodecs: [],
    fallbackLockedForDemand: false,
    fallbackReason: null,
    lastKeyframeRequestSeq: 0,
    pendingKeyframe: false,
  };
}

function resolveDesiredPublisherMode(state: RemoteStreamPublisherState): {
  readonly mode: RemoteStreamMediaMode;
  readonly fallbackReason: RemoteStreamFallbackReason | null;
} {
  if (state.fallbackLockedForDemand) {
    return { mode: "jpeg", fallbackReason: state.fallbackReason ?? "viewer-fallback" };
  }
  if (!state.captureAvailable) {
    return { mode: "jpeg", fallbackReason: state.captureUnavailableReason ?? "capture-unavailable" };
  }
  if (state.capabilities.codecs.length === 0) {
    return { mode: "jpeg", fallbackReason: "webcodecs-unsupported" };
  }
  if (state.demandMode === "jpeg") {
    return { mode: "jpeg", fallbackReason: state.demandFallbackReason ?? "viewer-fallback" };
  }
  const codec = state.demandMode;
  if (!state.capabilities.codecs.includes(codec)) {
    return { mode: "jpeg", fallbackReason: "codec-unsupported" };
  }
  if (state.encoderFailedCodecs.includes(codec)) {
    return { mode: "jpeg", fallbackReason: state.fallbackReason ?? "encoder-error" };
  }
  return { mode: codec, fallbackReason: null };
}

function applyPublisherActiveMode(
  prev: RemoteStreamPublisherState,
  candidate: RemoteStreamPublisherState,
  keyframeRequested: boolean,
): RemoteStreamPublisherTransition {
  const actions: RemoteStreamPublisherAction[] = [];
  if (candidate.viewerCount <= 0) {
    if (prev.status === "live" || prev.status === "fallback") {
      actions.push({ type: "stop-capture" });
    }
    return {
      state: {
        ...candidate,
        status: "idle",
        viewerCount: 0,
        fallbackLockedForDemand: false,
        fallbackReason: null,
        pendingKeyframe: false,
      },
      actions,
    };
  }

  const desired = resolveDesiredPublisherMode(candidate);
  const desiredStatus = desired.mode === "jpeg" ? "fallback" : "live";
  const wasInactive = prev.status === "idle" || prev.status === "ended";
  const modeChanged = desired.mode !== prev.mode || desiredStatus !== prev.status;
  const qualityChanged = candidate.quality !== prev.quality;

  if (wasInactive || modeChanged) {
    const nextEpoch = candidate.streamEpoch + 1;
    if (desired.mode === "jpeg") {
      const reason = desired.fallbackReason ?? "viewer-fallback";
      actions.push({
        type: "start-jpeg",
        quality: candidate.quality,
        streamEpoch: nextEpoch,
        reason,
      });
      actions.push({
        type: "send-stream-state",
        message: {
          type: "stream-state",
          channel: candidate.channel,
          targetId: candidate.targetId,
          streamEpoch: nextEpoch,
          mode: "jpeg",
          status: "fallback",
          reason,
        },
      });
      return {
        state: {
          ...candidate,
          status: "fallback",
          mode: "jpeg",
          streamEpoch: nextEpoch,
          fallbackLockedForDemand: true,
          fallbackReason: reason,
          pendingKeyframe: false,
        },
        actions,
      };
    }

    actions.push({
      type: "start-video",
      codec: desired.mode,
      quality: candidate.quality,
      streamEpoch: nextEpoch,
    });
    actions.push({
      type: "send-stream-state",
      message: {
        type: "stream-state",
        channel: candidate.channel,
        targetId: candidate.targetId,
        streamEpoch: nextEpoch,
        mode: desired.mode,
        status: "live",
      },
    });
    return {
      state: {
        ...candidate,
        status: "live",
        mode: desired.mode,
        streamEpoch: nextEpoch,
        fallbackLockedForDemand: false,
        fallbackReason: null,
        pendingKeyframe: true,
      },
      actions,
    };
  }

  if (qualityChanged) {
    actions.push({
      type: "reconfigure-quality",
      mode: desired.mode,
      quality: candidate.quality,
      streamEpoch: candidate.streamEpoch,
    });
  }

  if (desired.mode !== "jpeg" && (keyframeRequested || qualityChanged)) {
    actions.push({
      type: "emit-keyframe",
      streamEpoch: candidate.streamEpoch,
    });
    return {
      state: {
        ...candidate,
        pendingKeyframe: true,
      },
      actions,
    };
  }

  return { state: candidate, actions };
}

export function transitionRemoteStreamPublisher(
  state: RemoteStreamPublisherState,
  event: RemoteStreamPublisherEvent,
): RemoteStreamPublisherTransition {
  if (state.status === "ended") {
    return { state, actions: [] };
  }

  switch (event.type) {
    case "demand": {
      const msg = event.message;
      if (!sameRemoteStreamTarget(state, msg)) return { state, actions: [] };
      const keyframeRequested = msg.keyframeRequestSeq > state.lastKeyframeRequestSeq;
      const candidate: RemoteStreamPublisherState = {
        ...state,
        viewerCount: msg.viewerCount,
        demandMode: msg.mode,
        demandFallbackReason: msg.fallbackReason ?? null,
        quality: msg.quality,
        lastKeyframeRequestSeq: Math.max(state.lastKeyframeRequestSeq, msg.keyframeRequestSeq),
      };
      return applyPublisherActiveMode(state, candidate, keyframeRequested);
    }

    case "request-keyframe": {
      if (state.status !== "live" || state.mode === "jpeg") {
        return { state, actions: [] };
      }
      return {
        state: { ...state, pendingKeyframe: true },
        actions: [{ type: "emit-keyframe", streamEpoch: state.streamEpoch }],
      };
    }

    case "capture-unavailable": {
      const candidate: RemoteStreamPublisherState = {
        ...state,
        captureAvailable: false,
        captureUnavailableReason: event.reason,
        fallbackReason: event.reason,
      };
      return applyPublisherActiveMode(state, candidate, false);
    }

    case "capture-available": {
      const candidate: RemoteStreamPublisherState = {
        ...state,
        captureAvailable: true,
        captureUnavailableReason: null,
      };
      // During the same active demand, `fallbackLockedForDemand` stays true to avoid oscillation.
      return applyPublisherActiveMode(state, candidate, false);
    }

    case "encoder-failed": {
      const failedCodecs = state.encoderFailedCodecs.includes(event.codec)
        ? state.encoderFailedCodecs
        : [...state.encoderFailedCodecs, event.codec];
      const candidate: RemoteStreamPublisherState = {
        ...state,
        encoderFailedCodecs: failedCodecs,
        fallbackReason: event.reason,
      };
      return applyPublisherActiveMode(state, candidate, false);
    }

    case "keyframe-emitted": {
      if (!state.pendingKeyframe) return { state, actions: [] };
      return {
        state: { ...state, pendingKeyframe: false },
        actions: [],
      };
    }

    case "target-ended": {
      const actions: RemoteStreamPublisherAction[] = [];
      if (state.status === "live" || state.status === "fallback") {
        actions.push({ type: "stop-capture" });
      }
      actions.push({
        type: "send-stream-state",
        message: {
          type: "stream-state",
          channel: state.channel,
          targetId: state.targetId,
          streamEpoch: state.streamEpoch,
          mode: state.mode,
          status: "ended",
          reason: event.reason,
        },
      });
      return {
        state: {
          ...state,
          status: "ended",
          viewerCount: 0,
          fallbackLockedForDemand: false,
          pendingKeyframe: false,
        },
        actions,
      };
    }
  }
}
