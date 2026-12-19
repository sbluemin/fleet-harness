/**
 * Remote frame stage for view-only and remote-control surfaces (Contract 6.4, lane design §6.1 item 3).
 *
 * - Receives frames from an injected `RemoteFrameSource` (same-origin relay or future stream).
 * - Maps pointer/wheel events through `toViewportPoint` (`object-position: top center`).
 * - Captures keyboard & IME composition strictly while the stage/hidden textarea holds focus
 *   so keys never leak out of Fleet Console chat or the address bar.
 * - Excludes registered Console global shortcuts (`viewOnly.shortcuts`) from remote forwarding.
 * - Maintains the 5-second responsive viewport fit lease while remote control is active.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from "react";

import { PRESENCE_TIMINGS } from "@fleet-console/protocol/foundation/presence/contract";
import { RemoteStreamCanvas } from "@fleet-console/screen/remote-stream";
import type { ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import { GlobeGlyph } from "./icons.js";
import type { ChromeTranslator } from "./messages.js";
import { deriveEmptyStageModel, isAgentLocked, isSafeFrameSrc } from "./model.js";
import { SpaceAvatar } from "./SpaceAvatar.js";
import {
  createRemoteInputSender,
  isComposingKey,
  matchesConsoleShortcut,
  REMOTE_FRAME_ALIGN,
  resolveInputCssSize,
  toRemoteKeyEvent,
  toRemoteMouseEvent,
  toViewportPoint,
  type CssSize,
  type RemoteInputSender,
} from "./remote-input.js";
import {
  bindRemoteFramePresence,
  computeRemoteViewportRect,
  evaluateRemotePresenceCanShowAt,
  type BrowserPresenceSurfaceLayer,
  type RemoteFramePresenceBinding,
} from "./remote-presence.js";
import type { RemoteFramePacket, RemoteFrameSource } from "./types.js";

const FIT_DEBOUNCE_MS = 60;
const FIT_LEASE_MS = 5_000;
const FIT_EPSILON_PX = 4;
const BARE_MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

interface ViewportAnchorLayout {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface RemoteFrameStageProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly remoteFrames?: RemoteFrameSource | null;
  readonly presenceLayer?: BrowserPresenceSurfaceLayer | null;
}

export function RemoteFrameStage({
  state,
  t,
  actions,
  remoteFrames,
  presenceLayer,
}: RemoteFrameStageProps): ReactElement {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportAnchorRef = useRef<HTMLDivElement | null>(null);
  const imeRef = useRef<HTMLTextAreaElement | null>(null);
  const senderRef = useRef<{ readonly tabId: string; readonly sender: RemoteInputSender } | null>(null);
  const bindingRef = useRef<RemoteFramePresenceBinding | null>(null);
  const editingActiveRef = useRef(false);
  const editingIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const lastFitRef = useRef<{ readonly width: number; readonly height: number } | null>(null);
  const [viewportLayout, setViewportLayout] = useState<ViewportAnchorLayout | null>(null);
  const [imageLoadTick, setImageLoadTick] = useState(0);

  const streamSession = remoteFrames?.getSession?.() ?? null;
  const [packet, setPacket] = useState<RemoteFramePacket | null>(() => remoteFrames?.getCurrent?.() ?? null);

  useEffect(() => {
    if (!remoteFrames) return;
    setPacket(remoteFrames.getCurrent?.() ?? null);
    return remoteFrames.subscribe((next) => {
      setPacket(next);
    });
  }, [remoteFrames]);

  const activeTabId = state.chrome?.activeTabId ?? null;
  const activeTab = useMemo(
    () => (state.chrome && activeTabId ? (state.chrome.tabs.find((tab) => tab.id === activeTabId) ?? null) : null),
    [state.chrome, activeTabId],
  );
  const viewOnly = state.viewOnly;
  const connected = viewOnly?.status === "connected";
  const agentLocked = isAgentLocked(state);

  const validPacket =
    remoteFrames != null
    && packet !== null
    && connected
    && activeTabId !== null
    && packet.tabId === activeTabId
    && (streamSession !== null || (typeof packet.src === "string" && isSafeFrameSrc(packet.src)))
      ? packet
      : null;

  const frameVisible = validPacket !== null;
  const cssWidth = validPacket?.meta && validPacket.meta.cssWidth > 0 ? validPacket.meta.cssWidth : null;
  const cssHeight = validPacket?.meta && validPacket.meta.cssHeight > 0 ? validPacket.meta.cssHeight : null;
  const cssSize: CssSize | null =
    cssWidth !== null && cssHeight !== null ? { width: cssWidth, height: cssHeight } : null;
  const activeTabPageEpoch = typeof activeTab?.pageEpoch === "number" ? activeTab.pageEpoch : null;

  const presenceStateRef = useRef({
    connected,
    frameVisible,
    activeTabId,
    packetTabId: validPacket?.tabId ?? null,
    activeTab,
    viewOnly,
    spaces: state.chrome?.spaces ?? [],
    spaceId: state.spaceId,
    cssSize,
  });
  presenceStateRef.current = {
    connected,
    frameVisible,
    activeTabId,
    packetTabId: validPacket?.tabId ?? null,
    activeTab,
    viewOnly,
    spaces: state.chrome?.spaces ?? [],
    spaceId: state.spaceId,
    cssSize,
  };

  const presenceGateKey = useMemo(() => {
    const mask = activeTab?.presenceMask;
    const regionsKey = mask
      ? mask.regions.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join(";")
      : "";
    const spacesAttentionKey = (state.chrome?.spaces ?? [])
      .map((space) => (space.attention ? `${space.id}:${space.attention.kind ?? ""}:${space.attention.reason}` : ""))
      .filter(Boolean)
      .join("|");
    return [
      connected ? "1" : "0",
      frameVisible ? "1" : "0",
      activeTabId ?? "",
      validPacket?.tabId ?? "",
      activeTabPageEpoch ?? "",
      activeTab?.loading ? "1" : "0",
      activeTab?.dialog ? "1" : "0",
      viewOnly?.passwordPrompt?.id ?? "",
      viewOnly?.selectPopup?.id ?? "",
      viewOnly?.fileChooser?.id ?? "",
      viewOnly?.permissionPrompts?.length ?? 0,
      spacesAttentionKey,
      mask ? `${mask.pageEpoch}:${mask.state}:${regionsKey}` : "",
    ].join("\0");
  }, [connected, frameVisible, activeTabId, validPacket?.tabId, activeTabPageEpoch, activeTab, viewOnly, state.chrome?.spaces]);

  const presenceGateSignalRef = useRef<{ key: string; flip: boolean }>({ key: presenceGateKey, flip: false });
  if (presenceGateSignalRef.current.key !== presenceGateKey) {
    presenceGateSignalRef.current = { key: presenceGateKey, flip: !presenceGateSignalRef.current.flip };
  }
  const presenceGateSignalHidden = presenceGateSignalRef.current.flip;

  const clearEditingTimer = (): void => {
    if (editingIdleTimerRef.current !== null) {
      clearTimeout(editingIdleTimerRef.current);
      editingIdleTimerRef.current = null;
    }
  };

  const markEditing = (): void => {
    const binding = bindingRef.current;
    if (!binding) return;
    editingActiveRef.current = true;
    binding.activate("editing");
    clearEditingTimer();
    editingIdleTimerRef.current = setTimeout(() => {
      editingIdleTimerRef.current = null;
      if (!editingActiveRef.current) return;
      editingActiveRef.current = false;
      binding.setMode("viewing");
    }, PRESENCE_TIMINGS.editingIdleResetMs);
  };

  const finishEditing = (): void => {
    clearEditingTimer();
    if (!editingActiveRef.current) return;
    editingActiveRef.current = false;
    bindingRef.current?.setMode("viewing");
  };

  const inputAllowed = viewOnly?.control === true && connected && frameVisible && activeTabId !== null && !agentLocked;
  const effectiveViewport = activeTab?.viewport ?? state.chrome?.viewport ?? null;
  const fitAllowed = inputAllowed && (effectiveViewport?.preset ?? "responsive") === "responsive";
  const remoteActualScale =
    effectiveViewport !== null
    && effectiveViewport.preset !== "responsive"
    && effectiveViewport.displayScale === "actual"
    && effectiveViewport.width > 0
    && effectiveViewport.height > 0;
  const actualFrameStyle = remoteActualScale
    ? { width: `${Math.round(effectiveViewport.width)}px`, height: `${Math.round(effectiveViewport.height)}px` }
    : undefined;

  const shortcutSet = useMemo(() => new Set(viewOnly?.shortcuts ?? []), [viewOnly?.shortcuts]);

  const emptyModel = useMemo(
    () => deriveEmptyStageModel(state, t, frameVisible),
    [state, t, frameVisible],
  );

  const surfaceConnectionId = state.surface.connectionId;
  const surfaceId = state.surface.surfaceId;

  // Drop active sender whenever tab changes, surface/space changes, unmount occurs, or input stops being allowed.
  useEffect(() => {
    if (!inputAllowed || activeTabId === null) {
      senderRef.current = null;
      return;
    }
    let disposed = false;
    let pendingRaf: number | null = null;
    let pendingTimeout: ReturnType<typeof setTimeout> | null = null;
    let resolvePending: (() => void) | null = null;
    const surface = { connectionId: surfaceConnectionId, surfaceId };
    const spaceId = state.spaceId;
    const sender = createRemoteInputSender({
      tabId: activeTabId,
      spaceId,
      startSeq: Date.now() % 1_000_000,
      transport: {
        send: (batch) => {
          const events = [...batch.events];
          return new Promise<void>((resolve) => {
            const fire = (): void => {
              pendingRaf = null;
              pendingTimeout = null;
              resolvePending = null;
              if (!disposed) {
                void actionsRef.current
                  .sendRemoteInput({
                    surface,
                    tabId: batch.tabId,
                    seq: batch.seq ?? 1,
                    events,
                  })
                  .catch(() => undefined);
              }
              resolve();
            };
            const movesOnly = events.every((event) => event.kind === "mouse" && event.type === "move");
            if (movesOnly && typeof requestAnimationFrame === "function") {
              resolvePending = resolve;
              pendingRaf = requestAnimationFrame(fire);
            } else if (movesOnly) {
              resolvePending = resolve;
              pendingTimeout = setTimeout(fire, 16);
            } else {
              fire();
            }
          });
        },
      },
    });
    senderRef.current = { tabId: activeTabId, sender };
    return () => {
      disposed = true;
      if (pendingRaf !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(pendingRaf);
      if (pendingTimeout !== null) clearTimeout(pendingTimeout);
      const settle = resolvePending;
      pendingRaf = null;
      pendingTimeout = null;
      resolvePending = null;
      settle?.();
      if (senderRef.current?.sender === sender) senderRef.current = null;
    };
  }, [inputAllowed, activeTabId, surfaceConnectionId, surfaceId, state.spaceId]);

  // Maintain responsive remote viewport fit lease (60ms debounce, 5s renewal).
  useEffect(() => {
    lastFitRef.current = null;
    if (!fitAllowed) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    let fitTimer: ReturnType<typeof setTimeout> | null = null;
    let leaseTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    const surface = { connectionId: surfaceConnectionId, surfaceId };

    const measure = (): { readonly width: number; readonly height: number } | null => {
      const width = Math.round(stageEl.clientWidth);
      const height = Math.round(stageEl.clientHeight);
      if (!(width >= 1 && height >= 1)) return null;
      return { width, height };
    };

    const sendFit = (size: { readonly width: number; readonly height: number }): void => {
      lastFitRef.current = size;
      void actionsRef.current
        .setViewport({ surface, preset: "responsive", width: size.width, height: size.height })
        .catch(() => undefined);
    };

    const scheduleFit = (): void => {
      if (fitTimer !== null) clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        fitTimer = null;
        if (disposed) return;
        const size = measure();
        if (!size) return;
        const prev = lastFitRef.current;
        if (prev && Math.abs(prev.width - size.width) < FIT_EPSILON_PX && Math.abs(prev.height - size.height) < FIT_EPSILON_PX) {
          return;
        }
        sendFit(size);
      }, FIT_DEBOUNCE_MS);
    };

    const renewLease = (): void => {
      if (leaseTimer !== null) clearTimeout(leaseTimer);
      leaseTimer = setTimeout(() => {
        leaseTimer = null;
        if (disposed) return;
        const size = measure();
        if (size) sendFit(size);
        renewLease();
      }, FIT_LEASE_MS);
    };

    scheduleFit();
    renewLease();

    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleFit) : null;
    observer?.observe(stageEl);

    return () => {
      disposed = true;
      observer?.disconnect();
      if (fitTimer !== null) clearTimeout(fitTimer);
      if (leaseTimer !== null) clearTimeout(leaseTimer);
    };
  }, [fitAllowed, surfaceConnectionId, surfaceId, state.spaceId, state.chrome?.viewport.preset]);

  const getSurfaceEl = (): HTMLElement | null => (streamSession !== null ? canvasRef.current : imageRef.current);

  /**
   * Resolve the painted frame's intrinsic aspect size for `object-fit: contain` layout.
   * Prefers actual canvas/image pixels (so H.264 resolution changes never lag behind stale
   * `cssWidth`/`cssHeight` headers) and falls back to `cssSize` when intrinsic size is 0 (jsdom).
   */
  const resolveRenderedFrameSize = (fallbackCssSize: CssSize | null): CssSize | null => {
    if (streamSession !== null) {
      const canvas = canvasRef.current;
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        return { width: canvas.width, height: canvas.height };
      }
      const last = streamSession.getSnapshot().lastFrame;
      if (last && last.width > 0 && last.height > 0) {
        return { width: last.width, height: last.height };
      }
    } else {
      const img = imageRef.current;
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        return { width: img.naturalWidth, height: img.naturalHeight };
      }
    }
    return fallbackCssSize;
  };

  // Keep `.fc-presence-viewport` aligned to the exact drawn content rect (excluding letterbox margins).
  useLayoutEffect(() => {
    const stageEl = stageRef.current;
    const frameSize = resolveRenderedFrameSize(cssSize);
    if (!stageEl || !frameVisible || frameSize === null) {
      setViewportLayout((prev) => (prev === null ? prev : null));
      return;
    }
    const updateLayout = (): void => {
      const liveFrameSize = resolveRenderedFrameSize(presenceStateRef.current.cssSize);
      if (!liveFrameSize) {
        setViewportLayout((prev) => (prev === null ? prev : null));
        return;
      }
      const stageRect = stageEl.getBoundingClientRect();
      const surfaceRect = (streamSession !== null ? canvasRef.current : imageRef.current)?.getBoundingClientRect() ?? null;
      const width =
        stageRect.width > 0
          ? stageRect.width
          : stageEl.clientWidth > 0
            ? stageEl.clientWidth
            : (surfaceRect?.width ?? 0);
      const height =
        stageRect.height > 0
          ? stageRect.height
          : stageEl.clientHeight > 0
            ? stageEl.clientHeight
            : (surfaceRect?.height ?? 0);
      const rect = computeRemoteViewportRect({ x: 0, y: 0, width, height }, liveFrameSize);
      const next: ViewportAnchorLayout | null = rect
        ? { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
        : null;
      setViewportLayout((prev) => {
        if (prev === null && next === null) return prev;
        if (
          prev !== null
          && next !== null
          && prev.left === next.left
          && prev.top === next.top
          && prev.width === next.width
          && prev.height === next.height
        ) {
          return prev;
        }
        return next;
      });
    };

    updateLayout();
    const unsubSession = streamSession ? streamSession.subscribe(updateLayout) : null;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(updateLayout) : null;
    observer?.observe(stageEl);
    return () => {
      unsubSession?.();
      observer?.disconnect();
    };
  }, [frameVisible, cssWidth, cssHeight, streamSession, packet, imageLoadTick]);

  // Register remote browser tab target and viewport anchor on the shared presence surface layer.
  // Never activates on mount, frame updates, scroll/wheel, pointermove, or focus; teardown calls
  // only `off()` + `panel.dispose()` and never disposes `presenceLayer`.
  useEffect(() => {
    const stageEl = stageRef.current;
    const viewportEl = viewportAnchorRef.current;
    if (!presenceLayer || !stageEl || !viewportEl || activeTabId === null || activeTabPageEpoch === null) {
      return;
    }
    const binding = bindRemoteFramePresence({
      layer: presenceLayer,
      tabId: activeTabId,
      pageEpoch: activeTabPageEpoch,
      stageElement: stageEl,
      viewportElement: viewportEl,
      clipContainers: [stageEl],
      canShowAt: (clientX, clientY, anchorEl) => {
        const live = presenceStateRef.current;
        const drawnSize = resolveRenderedFrameSize(live.cssSize);
        const surfaceBox = (streamSession !== null ? canvasRef.current : imageRef.current)?.getBoundingClientRect() ?? null;
        const stageBox = stageRef.current?.getBoundingClientRect() ?? null;
        let viewportRect = null;
        if (surfaceBox && surfaceBox.width > 0 && surfaceBox.height > 0) {
          viewportRect = computeRemoteViewportRect(
            { x: surfaceBox.left, y: surfaceBox.top, width: surfaceBox.width, height: surfaceBox.height },
            drawnSize,
          );
        } else if (stageBox && stageBox.width > 0 && stageBox.height > 0) {
          viewportRect = computeRemoteViewportRect(
            { x: stageBox.left, y: stageBox.top, width: stageBox.width, height: stageBox.height },
            drawnSize,
          );
        } else {
          const anchorBox = anchorEl.getBoundingClientRect();
          if (anchorBox.width > 0 && anchorBox.height > 0) {
            viewportRect = { x: anchorBox.left, y: anchorBox.top, width: anchorBox.width, height: anchorBox.height };
          }
        }
        return evaluateRemotePresenceCanShowAt({
          connected: live.connected,
          frameVisible: live.frameVisible,
          activeTabId: live.activeTabId,
          packetTabId: live.packetTabId,
          activeTab: live.activeTab,
          viewOnly: live.viewOnly,
          spaces: live.spaces,
          spaceId: live.spaceId,
          cssSize: drawnSize,
          viewportRect,
          clientX,
          clientY,
        });
      },
      matchesHitElement: (hit, anchorEl) => {
        const surface = streamSession !== null ? canvasRef.current : imageRef.current;
        return hit === anchorEl || anchorEl.contains(hit) || (surface !== null && hit === surface);
      },
    });
    if (!binding) return;
    bindingRef.current = binding;
    return () => {
      clearEditingTimer();
      editingActiveRef.current = false;
      binding.dispose();
      if (bindingRef.current === binding) bindingRef.current = null;
    };
  }, [presenceLayer, activeTabId, activeTabPageEpoch, streamSession]);

  const resolveLiveCssSize = (): CssSize | null => {
    if (streamSession !== null) {
      const last = streamSession.getSnapshot().lastFrame;
      if (last && last.cssWidth !== null && last.cssHeight !== null && last.cssWidth > 0 && last.cssHeight > 0) {
        return { width: last.cssWidth, height: last.cssHeight };
      }
    }
    return cssSize;
  };

  const toViewport = (clientX: number, clientY: number): { readonly x: number; readonly y: number } | null => {
    const surface = getSurfaceEl();
    if (!surface) return null;
    const box = surface.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0)) return null;
    const liveCss = resolveLiveCssSize();
    const drawnSize = resolveRenderedFrameSize(liveCss);
    const activeViewport = activeTab?.viewport ?? state.chrome?.viewport ?? null;
    const activeViewportSize =
      activeViewport && activeViewport.width > 0 && activeViewport.height > 0
        ? { width: activeViewport.width, height: activeViewport.height }
        : null;
    const fitBoxSize = fitAllowed ? { width: Math.round(box.width), height: Math.round(box.height) } : null;
    const targetCss = resolveInputCssSize(liveCss, drawnSize, [
      fitAllowed ? lastFitRef.current : null,
      activeViewportSize,
      fitBoxSize,
    ]);
    if (targetCss === null) {
      return {
        x: Math.min(Math.max(clientX - box.left, 0), box.width),
        y: Math.min(Math.max(clientY - box.top, 0), box.height),
      };
    }
    return toViewportPoint(
      clientX,
      clientY,
      { x: box.left, y: box.top, width: box.width, height: box.height },
      targetCss,
      REMOTE_FRAME_ALIGN,
      drawnSize,
    );
  };
  const toViewportRef = useRef(toViewport);
  toViewportRef.current = toViewport;

  const focusIme = (): void => {
    if (!inputAllowed) return;
    const target = imeRef.current;
    if (!target) return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      target.focus();
    }
  };

  // Attach native non-passive wheel listener to prevent outer scroll while scrolling the remote page.
  useEffect(() => {
    const surface: HTMLElement | null = streamSession !== null ? canvasRef.current : imageRef.current;
    if (!surface || !inputAllowed) return;
    const onWheel = (event: WheelEvent): void => {
      const point = toViewportRef.current(event.clientX, event.clientY);
      if (!point) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      event.preventDefault();
      senderRef.current?.sender.pushMouse(
        toRemoteMouseEvent("wheel", point, {
          alt: event.altKey,
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          shift: event.shiftKey,
          deltaX: event.deltaX * unit,
          deltaY: event.deltaY * unit,
        }),
      );
    };
    surface.addEventListener("wheel", onWheel, { passive: false });
    const viewportEl = viewportAnchorRef.current;
    viewportEl?.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      surface.removeEventListener("wheel", onWheel);
      viewportEl?.removeEventListener("wheel", onWheel);
    };
  }, [inputAllowed, streamSession]);

  const handleMouseDown = (event: MouseEvent<HTMLElement>): void => {
    if (!inputAllowed) return;
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    const point = toViewport(event.clientX, event.clientY);
    if (!point) return;
    focusIme();
    event.preventDefault();
    senderRef.current?.sender.pushMouse(
      toRemoteMouseEvent("down", point, {
        alt: event.altKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        shift: event.shiftKey,
        button: event.button as 0 | 1 | 2,
        clickCount: 1,
      }),
    );
  };

  const handleMouseMove = (event: MouseEvent<HTMLElement>): void => {
    if (!inputAllowed) return;
    const point = toViewport(event.clientX, event.clientY);
    if (!point) return;
    senderRef.current?.sender.pushMouse(
      toRemoteMouseEvent("move", point, {
        alt: event.altKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        shift: event.shiftKey,
      }),
    );
  };

  const handleMouseUp = (event: MouseEvent<HTMLElement>): void => {
    if (!inputAllowed) return;
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    const point = toViewport(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    senderRef.current?.sender.pushMouse(
      toRemoteMouseEvent("up", point, {
        alt: event.altKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        shift: event.shiftKey,
        button: event.button as 0 | 1 | 2,
        clickCount: 1,
      }),
    );
  };

  const handleKey = (event: KeyboardEvent<HTMLElement>, type: "keyDown" | "keyUp"): void => {
    if (!inputAllowed) return;
    if (isComposingKey({ keyCode: event.keyCode, isComposing: event.nativeEvent.isComposing, key: event.key })) {
      return;
    }
    if (
      type === "keyDown"
      && matchesConsoleShortcut(
        { meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, code: event.code },
        shortcutSet,
        state.platform,
      )
    ) {
      return;
    }
    event.preventDefault();
    const activeSender = senderRef.current?.sender;
    if (!activeSender) return;
    if (type === "keyDown" && !BARE_MODIFIER_KEYS.has(event.key)) {
      markEditing();
    }
    activeSender.pushKey(
      toRemoteKeyEvent(
        {
          key: event.key,
          code: event.code,
          keyCode: event.keyCode,
          isComposing: event.nativeEvent.isComposing,
          repeat: event.repeat,
          alt: event.altKey,
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          shift: event.shiftKey,
        },
        type,
      ),
    );
  };

  const handleComposition = (event: CompositionEvent<HTMLTextAreaElement>): void => {
    if (!inputAllowed) return;
    const activeSender = senderRef.current?.sender;
    if (!activeSender) return;
    if (event.type === "compositionend") {
      markEditing();
      activeSender.pushIme({ kind: "ime", type: "commit", text: event.data ?? "" });
    } else if (event.type === "compositionupdate") {
      markEditing();
      activeSender.pushIme({ kind: "ime", type: "composition", text: event.data ?? "" });
    }
  };

  return (
    <div
      ref={stageRef}
      className={`fc-remote-stage${remoteActualScale ? " is-actual-scale" : ""}`}
      data-fc-display-scale={remoteActualScale ? "actual" : "fit"}
      onKeyDown={(event) => handleKey(event, "keyDown")}
      onKeyUp={(event) => handleKey(event, "keyUp")}
    >
      {streamSession !== null && connected && activeTabId !== null ? (
        <div className={remoteActualScale ? "fc-frame-actual-wrap" : undefined} style={actualFrameStyle}>
          <RemoteStreamCanvas
            canvasRef={canvasRef}
            session={streamSession}
            className="fc-frame"
            ariaLabel={activeTab ? activeTab.title || t("viewOnly") : ""}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onContextMenu={(event) => {
              if (inputAllowed) event.preventDefault();
            }}
          />
        </div>
      ) : frameVisible && validPacket && typeof validPacket.src === "string" ? (
        <img
          ref={imageRef}
          className="fc-frame"
          style={actualFrameStyle}
          src={validPacket.src}
          alt={activeTab ? activeTab.title || t("viewOnly") : ""}
          draggable={false}
          onLoad={() => setImageLoadTick((n) => n + 1)}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onContextMenu={(event) => {
            if (inputAllowed) event.preventDefault();
          }}
        />
      ) : null}

      <div
        ref={viewportAnchorRef}
        className="fc-presence-viewport"
        data-fc-presence-viewport="true"
        style={
          viewportLayout
            ? {
                left: `${viewportLayout.left}px`,
                top: `${viewportLayout.top}px`,
                width: `${viewportLayout.width}px`,
                height: `${viewportLayout.height}px`,
                pointerEvents: "auto",
              }
            : { pointerEvents: "none" }
        }
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onContextMenu={(event) => {
          if (inputAllowed) event.preventDefault();
        }}
      />

      <span
        hidden={presenceGateSignalHidden}
        aria-hidden="true"
        style={{ display: "none" }}
      />

      <textarea
        ref={imeRef}
        className="fc-remote-ime"
        aria-hidden="true"
        tabIndex={-1}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        onCompositionUpdate={handleComposition}
        onCompositionEnd={handleComposition}
        onInput={(event) => {
          const el = event.currentTarget;
          if (!event.nativeEvent.isComposing && el.value !== "") el.value = "";
        }}
        onFocus={() => {
          if (inputAllowed) senderRef.current?.sender.pushFocus(true);
        }}
        onBlur={() => {
          finishEditing();
          if (inputAllowed) senderRef.current?.sender.pushFocus(false);
        }}
      />

      {emptyModel.visible && (
        <div className="fc-empty">
          <span className={`fc-empty-glyph${emptyModel.commodoreAvatar ? " is-avatar" : ""}`}>
            {emptyModel.commodoreAvatar ? (
              <SpaceAvatar avatar={emptyModel.commodoreAvatar} size={36} />
            ) : (
              <GlobeGlyph size={28} />
            )}
          </span>
          <p className="fc-empty-title">{emptyModel.title}</p>
        </div>
      )}
    </div>
  );
}
