/**
 * Transparent pointer/wheel forwarding overlay mounted strictly over the visible phone frame
 * when a managed 1:1 fixed viewport is panned (`panX > 0 || panY > 0`).
 *
 * Chromium's `Emulation.setDeviceMetricsOverride({ viewport: { x, y, width, height, scale: 1 } })`
 * shifts compositor painting cleanly without bleeding outside the native `WebContentsView` bounds,
 * but does not add `(panX, panY)` to native OS mouse hit-testing. This overlay adds `(panDipX, panDipY)`
 * and forwards exact CSS coordinates to main (`chrome.sendViewportPanInput`), leaving the address bar,
 * tab rail, and pan scrollbars completely uncovered.
 */

import { useEffect, useRef, type CSSProperties, type MouseEvent, type ReactElement } from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import type { BridgePopupRect } from "../../../bridge/popups.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import { useChromePopupPool } from "./pool-context.js";

export interface ViewportPanInputOverlayProps {
  readonly state: ChromeSnapshot;
  readonly actions: ChromeBridgeClient;
  /** Visible emulated viewport rect in host-document CSS px (strictly inside `pageRect`). */
  readonly frameRect: BridgePopupRect;
  /** Logical emulated CSS viewport dimensions (e.g. 375×812). */
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  /** Current pan offset in host-document CSS px. */
  readonly panX: number;
  readonly panY: number;
}

function cdpModifiers(event: {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}): number {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

export function ViewportPanInputOverlay({
  state,
  actions,
  frameRect,
  viewportWidth,
  viewportHeight,
  panX,
  panY,
}: ViewportPanInputOverlayProps): ReactElement {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const poolCtx = useChromePopupPool();
  const zoom = Number.isFinite(state.zoom) && state.zoom > 0 ? state.zoom : 1;
  const panDipX = Math.max(0, Math.round(panX * zoom));
  const panDipY = Math.max(0, Math.round(panY * zoom));

  const latestRef = useRef({ actions, surface: state.surface, zoom, panDipX, panDipY, viewportWidth, viewportHeight });
  latestRef.current = { actions, surface: state.surface, zoom, panDipX, panDipY, viewportWidth, viewportHeight };

  const toCssPoint = (clientX: number, clientY: number): { readonly x: number; readonly y: number } | null => {
    const el = overlayRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const { zoom: z, panDipX: ox, panDipY: oy, viewportWidth: vw, viewportHeight: vh } = latestRef.current;
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const x = Math.max(0, Math.min(Math.max(1, vw) - 1, Math.round(localX * z + ox)));
    const y = Math.max(0, Math.min(Math.max(1, vh) - 1, Math.round(localY * z + oy)));
    return { x, y };
  };

  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent): void => {
      const pt = toCssPoint(event.clientX, event.clientY);
      if (!pt) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      event.preventDefault();
      void Promise.resolve(
        latestRef.current.actions.sendViewportPanInput({
          surface: latestRef.current.surface,
          type: "wheel",
          x: pt.x,
          y: pt.y,
          deltaX: Math.round(event.deltaX * unit),
          deltaY: Math.round(event.deltaY * unit),
          modifiers: cdpModifiers(event),
        }),
      ).catch(() => undefined);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  const dispatchMouse = (
    type: "down" | "up" | "move",
    event: MouseEvent<HTMLDivElement>,
  ): void => {
    if (type !== "move" && event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    const pt = toCssPoint(event.clientX, event.clientY);
    if (!pt) return;
    if (type === "down" || type === "up") event.preventDefault();
    void Promise.resolve(
      actions.sendViewportPanInput({
        surface: state.surface,
        type,
        x: pt.x,
        y: pt.y,
        ...(type !== "move" ? { button: event.button as 0 | 1 | 2, clickCount: Math.max(1, Math.min(3, event.detail || 1)) } : {}),
        buttons: event.buttons & 31,
        modifiers: cdpModifiers(event),
      }),
    ).catch(() => undefined);
  };

  const style: CSSProperties = poolCtx
    ? {
        position: "fixed",
        inset: 0,
        pointerEvents: "auto",
        background: "transparent",
      }
    : {
        position: "fixed",
        left: `${frameRect.x}px`,
        top: `${frameRect.y}px`,
        width: `${frameRect.width}px`,
        height: `${frameRect.height}px`,
        pointerEvents: "auto",
        background: "transparent",
      };

  return (
    <ChromePopupPortal
      name="viewport-pan-input"
      tier="popover"
      slot="primary"
      primaryScope="viewport-pan"
      primaryCustomRect={frameRect}
      mode="passive"
      backdrop="none"
      lang={state.lang}
      surfaceRef={overlayRef}
      autoFocus={false}
      trapTab={false}
      restoreFocus={false}
      dismissOnOutsidePointer={false}
      dismissOnEscape={false}
    >
      <div
        ref={overlayRef}
        data-fc-viewport-pan-overlay="true"
        style={style}
        onMouseDown={(event) => dispatchMouse("down", event)}
        onMouseUp={(event) => dispatchMouse("up", event)}
        onMouseMove={(event) => {
          if (event.buttons !== 0) dispatchMouse("move", event);
        }}
        onContextMenu={(event) => event.preventDefault()}
      />
    </ChromePopupPortal>
  );
}
