/**
 * Shared remote stream target session and multiplexed WebSocket receiver client.
 *
 * Leaf module under `runtime/fleet-screen/foundation/remote-stream/`:
 * imports ONLY `@fleet-console/protocol/foundation/remote-stream/{contract,wire,fallback}`
 * and sibling `./decoder.js`. Zero imports from `fleet-screen/core`, `features`, `slots`,
 * or `connection` so detached `browser-window.html` stays strictly isolated.
 *
 * Both transports share the exact same `RemoteStreamTargetSession` state machine and renderer:
 * - WS viewers (Desktop Computer Use, Web, Mobile): `createRemoteStreamClient` multiplexes targets
 *   over one authenticated `RemoteStreamSocketLike` opened by the host's closed-enum `socket("remote-stream")`.
 * - Desktop D1 browser viewer (docked + detached): `createRemoteStreamTargetSession` driven by
 *   `createRemoteStreamPacketSplitter` over `/chrome-frames/...` + enumerated `chrome.remoteStreamControl`.
 */

import {
  REMOTE_STREAM_PROTOCOL_VERSION,
  remoteStreamTargetKey,
  sameRemoteStreamTarget,
  type RemoteStreamCapabilities,
  type RemoteStreamErrorMessage,
  type RemoteStreamKeyframeReason,
  type RemoteStreamMediaMode,
  type RemoteStreamPacket,
  type RemoteStreamQuality,
  type RemoteStreamTargetRef,
  type RemoteStreamViewerControlMessage,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  createRemoteStreamSessionState,
  transitionRemoteStreamSession,
  type RemoteStreamSessionAction,
  type RemoteStreamSessionEvent,
  type RemoteStreamSessionPhase,
  type RemoteStreamSessionState,
} from "@fleet-console/protocol/foundation/remote-stream/fallback";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";

import {
  createRemoteStreamRenderer,
  detectRemoteStreamCapabilities,
  type RemoteStreamFrameMetrics,
  type RemoteStreamRenderer,
  type RemoteStreamRendererDeps,
} from "./decoder.js";

/**
 * Structurally compatible subset of `@fleet-console/screen/slots`'s `SocketLike`.
 * Defined locally in this leaf module so detached bundles never pull in `slots/` or `connection/`.
 */
export interface RemoteStreamSocketLike {
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onmessage: ((event: { readonly data: string | ArrayBuffer }) => void) | null;
  onclose: ((event: { readonly code: number; readonly reason: string }) => void) | null;
  onerror: (() => void) | null;
  readonly readyState: 0 | 1 | 2 | 3;
}

export interface RemoteStreamTargetSnapshot {
  readonly phase: RemoteStreamSessionPhase;
  readonly target: RemoteStreamTargetRef | null;
  readonly mode: RemoteStreamMediaMode;
  readonly quality: RemoteStreamQuality;
  readonly hasFrame: boolean;
  readonly lastFrame: RemoteStreamFrameMetrics | null;
  readonly fallbackReason: RemoteStreamSessionState["fallbackReason"];
  readonly endReason: RemoteStreamSessionState["endReason"];
}

export interface RemoteStreamTargetSessionOptions {
  readonly capabilities: RemoteStreamCapabilities;
  readonly quality?: RemoteStreamQuality;
  readonly sendControl?: (message: RemoteStreamViewerControlMessage) => void;
  readonly rendererDeps?: RemoteStreamRendererDeps;
}

export interface RemoteStreamTargetSession {
  readonly getSnapshot: () => RemoteStreamTargetSnapshot;
  readonly subscribe: (listener: (snapshot: RemoteStreamTargetSnapshot) => void) => () => void;
  attachCanvas(canvas: HTMLCanvasElement | null): void;
  updateCapabilities(capabilities: RemoteStreamCapabilities): void;
  subscribeTarget(target: RemoteStreamTargetRef, quality?: RemoteStreamQuality): void;
  unsubscribeTarget(): void;
  setQuality(quality: RemoteStreamQuality): void;
  requestKeyframe(reason: RemoteStreamKeyframeReason): void;
  handlePacket(packet: RemoteStreamPacket): void;
  handleTransportDisconnected(): void;
  handleTransportConnected(): void;
  revoke(reason?: "unauthorized" | "target-closed"): void;
  dispose(): void;
}

function toSnapshot(
  state: RemoteStreamSessionState,
  lastFrame: RemoteStreamFrameMetrics | null,
): RemoteStreamTargetSnapshot {
  return {
    phase: state.phase,
    target: state.target,
    mode: state.activeMode,
    quality: state.quality,
    hasFrame: lastFrame !== null,
    lastFrame,
    fallbackReason: state.fallbackReason,
    endReason: state.endReason,
  };
}

/**
 * Create a single-target receiver session wired directly to the shared protocol
 * `transitionRemoteStreamSession` state machine and `RemoteStreamRenderer`.
 */
export function createRemoteStreamTargetSession(
  options: RemoteStreamTargetSessionOptions,
): RemoteStreamTargetSession {
  let state = createRemoteStreamSessionState(options.capabilities, options.quality ?? "balanced");
  let lastFrame: RemoteStreamFrameMetrics | null = null;
  let snapshot = toSnapshot(state, lastFrame);
  let disposed = false;
  const listeners = new Set<(next: RemoteStreamTargetSnapshot) => void>();

  const emitSnapshot = (): void => {
    const next = toSnapshot(state, lastFrame);
    snapshot = next;
    for (const listener of [...listeners]) {
      listener(next);
    }
  };

  const renderer: RemoteStreamRenderer = createRemoteStreamRenderer(
    {
      onFrame(metrics) {
        if (disposed) return;
        if (state.phase === "idle" || state.phase === "ended" || state.target === null || state.paused) {
          return;
        }
        lastFrame = metrics;
        emitSnapshot();
      },
      onLocalFallback(reason, codec) {
        if (disposed || state.paused) return;
        applyEvent({
          type: "local-fallback",
          reason,
          ...(codec !== undefined ? { codec } : {}),
        });
      },
      onVideoSurfaceAttached() {
        if (disposed || !state.target || state.paused || !state.decoderConfigured) return;
        options.sendControl?.({ type: "request-keyframe", ...state.target, reason: "decoder-recovery" });
      },
      onBackpressure() {
        if (disposed || state.target === null || state.paused) return;
        if (state.phase !== "streaming-video" && state.phase !== "awaiting-keyframe") return;
        const target = state.target;
        // Re-enter awaiting-keyframe locally (decoder remains configured for next keyframe)
        // and ask the hub for an individual recovery keyframe without JPEG fallback.
        state = {
          ...state,
          phase: "awaiting-keyframe",
        };
        options.sendControl?.({
          type: "request-keyframe",
          channel: target.channel,
          targetId: target.targetId,
          reason: "backpressure",
        });
        emitSnapshot();
      },
    },
    options.rendererDeps,
  );

  const runAction = (action: RemoteStreamSessionAction): void => {
    switch (action.type) {
      case "send-control":
        options.sendControl?.(action.message);
        break;
      case "configure-decoder":
        renderer.configureDecoder(action.header, action.description);
        break;
      case "decode-video-chunk":
        renderer.decodeVideoChunk(action.header, action.data);
        break;
      case "render-jpeg":
        renderer.renderJpeg(action.header, action.data);
        break;
      case "reset-decoder":
        renderer.resetDecoder();
        break;
      case "clear-surface":
        lastFrame = null;
        renderer.clearSurface();
        break;
    }
  };

  const applyEvent = (event: RemoteStreamSessionEvent): void => {
    if (disposed) return;
    const prevState = state;
    const prevLastFrame = lastFrame;
    const transition = transitionRemoteStreamSession(state, event);
    state = transition.state;
    for (const action of transition.actions) {
      runAction(action);
    }
    if (state !== prevState || lastFrame !== prevLastFrame) {
      emitSnapshot();
    }
  };

  return {
    getSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    attachCanvas(canvas) {
      if (disposed) return;
      renderer.attachCanvas(canvas);
    },

    updateCapabilities(nextCapabilities) {
      if (disposed) return;
      const webcodecsUnsupported = nextCapabilities.codecs.length === 0;
      const nextForceJpeg = state.forceJpegForTarget || webcodecsUnsupported;
      const nextActiveMode = nextForceJpeg
        ? "jpeg"
        : (state.activeMode !== "jpeg" && nextCapabilities.codecs.includes(state.activeMode)
          ? state.activeMode
          : nextCapabilities.codecs[0]!);
      state = {
        ...state,
        capabilities: nextCapabilities,
        activeMode: nextActiveMode,
        forceJpegForTarget: nextForceJpeg,
        fallbackReason: nextForceJpeg ? (state.fallbackReason ?? "webcodecs-unsupported") : state.fallbackReason,
      };
      emitSnapshot();
    },

    subscribeTarget(target, quality) {
      if (disposed) return;
      if (
        sameRemoteStreamTarget(state.target, target)
        && state.phase !== "idle"
        && state.phase !== "ended"
      ) {
        if (quality !== undefined && quality !== state.quality) {
          applyEvent({ type: "set-quality", quality });
        }
        return;
      }
      applyEvent({
        type: "subscribe",
        target,
        ...(quality !== undefined ? { quality } : {}),
      });
    },

    unsubscribeTarget() {
      if (disposed) return;
      applyEvent({ type: "unsubscribe" });
    },

    setQuality(quality) {
      if (disposed) return;
      applyEvent({ type: "set-quality", quality });
    },

    requestKeyframe(reason) {
      if (disposed || state.target === null) return;
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "reconnecting") return;
      options.sendControl?.({
        type: "request-keyframe",
        channel: state.target.channel,
        targetId: state.target.targetId,
        reason,
      });
    },

    handlePacket(packet) {
      if (disposed) return;
      switch (packet.kind) {
        case "control": {
          const msg = packet.message;
          if (msg.type === "subscribed") {
            applyEvent({ type: "subscribed", message: msg });
          } else if (msg.type === "stream-state") {
            applyEvent({ type: "stream-state", message: msg });
          } else if (msg.type === "error") {
            if (
              state.target !== null
              && msg.channel === state.target.channel
              && msg.targetId === state.target.targetId
              && (msg.code === "unauthorized" || msg.code === "target_unavailable")
            ) {
              applyEvent({
                type: "stream-state",
                message: {
                  type: "stream-state",
                  channel: state.target.channel,
                  targetId: state.target.targetId,
                  streamEpoch: state.streamEpoch ?? 0,
                  mode: state.activeMode,
                  status: "ended",
                  reason: msg.code === "unauthorized" ? "unauthorized" : "target-closed",
                },
              });
            }
          }
          break;
        }
        case "decoder-config":
          applyEvent({
            type: "decoder-config",
            header: packet.header,
            description: packet.description,
          });
          break;
        case "video-chunk":
          applyEvent({
            type: "video-chunk",
            header: packet.header,
            data: packet.data,
          });
          break;
        case "jpeg":
          applyEvent({
            type: "jpeg",
            header: packet.header,
            data: packet.data,
          });
          break;
      }
    },

    handleTransportDisconnected() {
      if (disposed) return;
      applyEvent({ type: "transport-disconnected" });
    },

    handleTransportConnected() {
      if (disposed) return;
      applyEvent({ type: "transport-connected" });
    },

    revoke(reason = "unauthorized") {
      if (disposed) return;
      renderer.resetDecoder();
      lastFrame = null;
      renderer.clearSurface();
      if (state.target !== null) {
        state = {
          ...state,
          phase: "ended",
          decoderConfigured: false,
          endReason: reason,
        };
      } else {
        state = {
          ...state,
          phase: "idle",
          decoderConfigured: false,
          endReason: null,
        };
      }
      emitSnapshot();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.dispose();
      lastFrame = null;
      listeners.clear();
    },
  };
}

// ---------- Multiplexed WebSocket Remote Stream Client ----------

const RECONNECT_BASE_MS = 250;
const RECONNECT_MAX_MS = 4_000;

export interface RemoteStreamClientOptions {
  /** Opens a single authenticated viewer WebSocket (closed-enum `socket("remote-stream", ...)`). */
  readonly openSocket: () => Promise<RemoteStreamSocketLike>;
  /** Optional capability override (defaults to `detectRemoteStreamCapabilities()`). */
  readonly capabilities?: RemoteStreamCapabilities;
  readonly defaultQuality?: RemoteStreamQuality;
  readonly rendererDeps?: RemoteStreamRendererDeps;
  readonly setTimeout?: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

export interface RemoteStreamClient {
  acquireTarget(target: RemoteStreamTargetRef, quality?: RemoteStreamQuality): RemoteStreamTargetSession;
  releaseTarget(target: RemoteStreamTargetRef): void;
  dispose(): void;
}

function isFatalSocketOpenError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const rec = error as { kind?: unknown };
  return rec.kind === "refused" || rec.kind === "unavailable";
}

/**
 * Multiplexed binary WebSocket receiver shared across Desktop, Web, and Mobile.
 * Opens one WS lazily when the first target is acquired, routes incoming binary `FRS1`
 * frames strictly by `(channel, targetId)`, handles reconnect + resubscribe, and closes
 * the WS cleanly once the last target is released.
 */
export function createRemoteStreamClient(options: RemoteStreamClientOptions): RemoteStreamClient {
  const schedule = options.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const cancel = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const defaultQuality = options.defaultQuality ?? "balanced";

  const sessions = new Map<string, { readonly target: RemoteStreamTargetRef; readonly session: RemoteStreamTargetSession; readonly quality: RemoteStreamQuality }>();

  let capabilities: RemoteStreamCapabilities | null = options.capabilities ?? null;
  let capabilitiesPromise: Promise<RemoteStreamCapabilities> | null = null;
  let socket: RemoteStreamSocketLike | null = null;
  let connecting = false;
  let connectAttempt = 0;
  let reconnectTimer: unknown = null;
  let disposed = false;

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      cancel(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const sendPacket = (packet: RemoteStreamPacket): void => {
    if (disposed || socket === null || socket.readyState !== 1) return;
    try {
      const frame = encodeRemoteStreamPacket(packet);
      socket.send(frame);
    } catch {
      /* Socket closing or invalid control frame; reconnect will resync. */
    }
  };

  const sendControl = (message: RemoteStreamViewerControlMessage): void => {
    sendPacket({ kind: "control", message });
  };

  const closeSocketQuietly = (targetSocket: RemoteStreamSocketLike | null): void => {
    if (!targetSocket) return;
    targetSocket.onmessage = null;
    targetSocket.onclose = null;
    targetSocket.onerror = null;
    try {
      targetSocket.close();
    } catch {
      /* Ignore already-closed sockets. */
    }
  };

  const resolveCapabilities = (): Promise<RemoteStreamCapabilities> => {
    if (capabilities !== null) return Promise.resolve(capabilities);
    if (capabilitiesPromise === null) {
      capabilitiesPromise = detectRemoteStreamCapabilities(options.rendererDeps).then((detected) => {
        capabilities = detected;
        return detected;
      });
    }
    return capabilitiesPromise;
  };

  const handleIncomingFrame = (data: string | ArrayBuffer): void => {
    if (disposed || typeof data === "string") return;
    const decoded = decodeRemoteStreamPacket(data);
    if (!decoded.ok) return;
    const { packet } = decoded;

    if (packet.kind === "control") {
      const msg = packet.message;
      if (msg.type === "hello-ack") return;
      if (msg.type === "error") {
        handleErrorMessage(msg);
        return;
      }
      if ("channel" in msg && "targetId" in msg) {
        const key = remoteStreamTargetKey(msg);
        sessions.get(key)?.session.handlePacket(packet);
      }
      return;
    }

    const key = remoteStreamTargetKey(packet.header);
    sessions.get(key)?.session.handlePacket(packet);
  };

  const handleErrorMessage = (msg: RemoteStreamErrorMessage): void => {
    if (msg.channel !== undefined && msg.targetId !== undefined) {
      const key = remoteStreamTargetKey({ channel: msg.channel, targetId: msg.targetId });
      sessions.get(key)?.session.handlePacket({ kind: "control", message: msg });
      return;
    }
    if (msg.code === "unauthorized") {
      for (const entry of sessions.values()) {
        entry.session.revoke("unauthorized");
      }
    }
  };

  const scheduleReconnect = (): void => {
    if (disposed || sessions.size === 0 || reconnectTimer !== null || connecting || socket !== null) return;
    connectAttempt += 1;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(4, connectAttempt - 1));
    reconnectTimer = schedule(() => {
      reconnectTimer = null;
      ensureConnected();
    }, delay);
  };

  const ensureConnected = (): void => {
    if (disposed || sessions.size === 0 || socket !== null || connecting) return;
    clearReconnectTimer();
    connecting = true;

    void (async () => {
      const caps = await resolveCapabilities();
      if (disposed || sessions.size === 0) {
        connecting = false;
        return;
      }
      let opened: RemoteStreamSocketLike;
      try {
        opened = await options.openSocket();
      } catch (err) {
        connecting = false;
        if (disposed || sessions.size === 0) return;
        if (isFatalSocketOpenError(err)) {
          for (const entry of sessions.values()) {
            entry.session.revoke("unauthorized");
          }
          return;
        }
        scheduleReconnect();
        return;
      }

      connecting = false;
      if (disposed || sessions.size === 0) {
        closeSocketQuietly(opened);
        return;
      }

      socket = opened;
      connectAttempt = 0;

      opened.onmessage = (event) => {
        if (socket !== opened || disposed) return;
        handleIncomingFrame(event.data);
      };

      const onSocketDown = (): void => {
        if (socket !== opened) return;
        socket = null;
        closeSocketQuietly(opened);
        if (disposed) return;
        for (const entry of sessions.values()) {
          entry.session.handleTransportDisconnected();
        }
        scheduleReconnect();
      };

      opened.onclose = onSocketDown;
      opened.onerror = () => {
        /* Close handler follows; keep error handler attached to prevent uncaught events. */
      };

      sendControl({
        type: "hello",
        version: REMOTE_STREAM_PROTOCOL_VERSION,
        capabilities: caps,
      });

      for (const entry of sessions.values()) {
        entry.session.updateCapabilities(caps);
        const snap = entry.session.getSnapshot();
        if (snap.phase === "reconnecting") {
          entry.session.handleTransportConnected();
        } else if (snap.phase === "idle") {
          entry.session.subscribeTarget(entry.target, entry.quality);
        } else if (snap.phase === "subscribing") {
          // Target was acquired before the socket finished opening; send subscribe now.
          sendControl({
            type: "subscribe",
            channel: entry.target.channel,
            targetId: entry.target.targetId,
            quality: snap.quality,
          });
        }
      }
    })();
  };

  return {
    acquireTarget(target, quality = defaultQuality) {
      const key = remoteStreamTargetKey(target);
      const existing = sessions.get(key);
      if (existing) {
        if (quality !== existing.session.getSnapshot().quality) {
          existing.session.setQuality(quality);
        }
        ensureConnected();
        return existing.session;
      }

      // Use already-detected capabilities when available; otherwise start optimistically with
      // capabilities resolved once `resolveCapabilities()` completes before `hello`.
      const initialCaps = capabilities ?? (
        typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === "function"
          ? { codecs: ["h264", "vp9"] as const, jpeg: true }
          : { codecs: [] as const, jpeg: true }
      );
      const session = createRemoteStreamTargetSession({
        capabilities: initialCaps,
        quality,
        sendControl,
        ...(options.rendererDeps ? { rendererDeps: options.rendererDeps } : {}),
      });
      sessions.set(key, { target, session, quality });
      session.subscribeTarget(target, quality);
      ensureConnected();
      return session;
    },

    releaseTarget(target) {
      const key = remoteStreamTargetKey(target);
      const entry = sessions.get(key);
      if (!entry) return;
      sessions.delete(key);
      entry.session.unsubscribeTarget();
      entry.session.dispose();
      if (sessions.size === 0) {
        clearReconnectTimer();
        const active = socket;
        socket = null;
        closeSocketQuietly(active);
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearReconnectTimer();
      for (const entry of sessions.values()) {
        entry.session.unsubscribeTarget();
        entry.session.dispose();
      }
      sessions.clear();
      const active = socket;
      socket = null;
      closeSocketQuietly(active);
    },
  };
}
