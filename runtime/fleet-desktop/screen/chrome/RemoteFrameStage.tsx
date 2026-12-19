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
  useMemo,
  useRef,
  useState,
  type CompositionEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from "react";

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
  toRemoteKeyEvent,
  toRemoteMouseEvent,
  toViewportPoint,
  type CssSize,
  type RemoteInputSender,
} from "./remote-input.js";
import type { RemoteFramePacket, RemoteFrameSource } from "./types.js";

const FIT_DEBOUNCE_MS = 60;
const FIT_LEASE_MS = 5_000;
const FIT_EPSILON_PX = 4;

export interface RemoteFrameStageProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly remoteFrames?: RemoteFrameSource | null;
}

export function RemoteFrameStage({
  state,
  t,
  actions,
  remoteFrames,
}: RemoteFrameStageProps): ReactElement {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imeRef = useRef<HTMLTextAreaElement | null>(null);
  const senderRef = useRef<{ readonly tabId: string; readonly sender: RemoteInputSender } | null>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const lastFitRef = useRef<{ readonly width: number; readonly height: number } | null>(null);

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
  const cssSize: CssSize | null =
    validPacket?.meta && validPacket.meta.cssWidth > 0 && validPacket.meta.cssHeight > 0
      ? { width: validPacket.meta.cssWidth, height: validPacket.meta.cssHeight }
      : null;

  const inputAllowed = viewOnly?.control === true && connected && frameVisible && activeTabId !== null && !agentLocked;
  const fitAllowed = inputAllowed && (state.chrome?.viewport.preset ?? "responsive") === "responsive";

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

    const measure = (): { readonly width: number; readonly height: number } | null => {
      const width = Math.round(stageEl.clientWidth);
      const height = Math.round(stageEl.clientHeight);
      if (!(width >= 1 && height >= 1)) return null;
      return { width, height };
    };

    const sendFit = (size: { readonly width: number; readonly height: number }): void => {
      lastFitRef.current = size;
      void actions
        .setViewport({ surface: state.surface, preset: "responsive", width: size.width, height: size.height })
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
  }, [fitAllowed, state.surface, state.spaceId, state.chrome?.viewport.preset, actions]);

  const getSurfaceEl = (): HTMLElement | null => (streamSession !== null ? canvasRef.current : imageRef.current);

  const toViewport = (clientX: number, clientY: number): { readonly x: number; readonly y: number } | null => {
    const surface = getSurfaceEl();
    if (!surface) return null;
    const box = surface.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0)) return null;
    if (cssSize === null) {
      return {
        x: Math.min(Math.max(clientX - box.left, 0), box.width),
        y: Math.min(Math.max(clientY - box.top, 0), box.height),
      };
    }
    return toViewportPoint(
      clientX,
      clientY,
      { x: box.left, y: box.top, width: box.width, height: box.height },
      cssSize,
      REMOTE_FRAME_ALIGN,
    );
  };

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
      const box = surface.getBoundingClientRect();
      if (!(box.width > 0 && box.height > 0)) return;
      const point =
        cssSize === null
          ? {
            x: Math.min(Math.max(event.clientX - box.left, 0), box.width),
            y: Math.min(Math.max(event.clientY - box.top, 0), box.height),
          }
          : toViewportPoint(
            event.clientX,
            event.clientY,
            { x: box.left, y: box.top, width: box.width, height: box.height },
            cssSize,
            REMOTE_FRAME_ALIGN,
          );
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
    return () => surface.removeEventListener("wheel", onWheel);
  }, [inputAllowed, cssSize, streamSession]);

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
    senderRef.current?.sender.pushKey(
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
      activeSender.pushIme({ kind: "ime", type: "commit", text: event.data ?? "" });
    } else if (event.type === "compositionupdate") {
      activeSender.pushIme({ kind: "ime", type: "composition", text: event.data ?? "" });
    }
  };

  return (
    <div
      ref={stageRef}
      className="fc-remote-stage"
      onKeyDown={(event) => handleKey(event, "keyDown")}
      onKeyUp={(event) => handleKey(event, "keyUp")}
    >
      {streamSession !== null && connected && activeTabId !== null ? (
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
      ) : frameVisible && validPacket && typeof validPacket.src === "string" ? (
        <img
          ref={imageRef}
          className="fc-frame"
          src={validPacket.src}
          alt={activeTab ? activeTab.title || t("viewOnly") : ""}
          draggable={false}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onContextMenu={(event) => {
            if (inputAllowed) event.preventDefault();
          }}
        />
      ) : null}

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
