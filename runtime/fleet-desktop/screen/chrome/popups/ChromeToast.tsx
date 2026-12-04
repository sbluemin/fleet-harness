/**
 * Chrome notice / info toast rendered on `@fleet-console/ui/popup-layer` in `passive` (`show()`) mode.
 *
 * - Non-action toasts set `interactive={false}` and `pointer-events: none` so clicks pass straight through.
 * - Toasts with an action button set `interactive={true}` and `pointer-events: auto` on the toast box
 *   (while the outer portal wrapper stays `pointer-events: none`), allowing `@fleet-console/ui/popup-layer`
 *   to elevate `show()` -> `hold()` when keyboard Tab enters the toast and release back to `show()` on exit.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type TransitionEvent,
} from "react";

import type { ChromeBridgeClient, ChromeInfoNotice, ChromeSnapshot } from "../../../bridge/chrome.js";
import { POPUP_LAYER_SLOT_DEFAULT_Z, type BridgePopupRect } from "../../../bridge/popups.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";
import { computeToastSlotRect, useChromePopupPool } from "./pool-context.js";

const TOAST_COLLAPSE_FALLBACK_MS = 180;

export interface ChromeToastProps {
  readonly state: ChromeSnapshot;
  readonly actions: ChromeBridgeClient;
  readonly noticeText: string | null;
  readonly info: ChromeInfoNotice | null;
  readonly pageRect: ViewportRect | null;
  /** True while the CSS fade/slide collapse transition is running before unmounting the `toast` view. */
  readonly closing?: boolean;
  readonly onCollapseComplete?: () => void;
  readonly onDismissLocal?: () => void;
}

export function ChromeToast({
  state,
  actions,
  noticeText,
  info,
  pageRect,
  closing = false,
  onCollapseComplete,
  onDismissLocal,
}: ChromeToastProps): ReactElement | null {
  const toastRef = useRef<HTMLDivElement | null>(null);
  const poolCtx = useChromePopupPool();
  const pool = poolCtx?.pool ?? null;
  const hostRect = poolCtx?.hostRect ?? null;
  const collapseDoneRef = useRef(false);
  const lastSlotRectRef = useRef<BridgePopupRect | null>(null);

  const isError = noticeText !== null;
  const text = noticeText ?? info?.text ?? null;
  const action = !isError ? info?.action : undefined;
  const hasAction = action !== undefined;

  // Pre-expand `toast` slot synchronously before paint, then tighten to measured pill + full shadow pad.
  // Publish `hitRect` (`null` for non-action/closing toasts, exact pill rect for action toasts) so main
  // forwards clicks in the transparent shadow margin directly to the underlying view.
  // While `closing` is true, keep the slot expanded until unmount so collapse animation never clips,
  // while immediately dropping `hitRect` to `null` so clicks pass through during fade-out.
  useLayoutEffect(() => {
    if (!pool) return;
    if (!text) {
      lastSlotRectRef.current = null;
      pool.setSlotRect("toast", null);
      return;
    }
    if (closing) {
      if (lastSlotRectRef.current) {
        pool.setSlotRect("toast", lastSlotRectRef.current, {
          zIndex: POPUP_LAYER_SLOT_DEFAULT_Z.toast,
          inputMode: "passive",
          hitRect: null,
        });
      }
      return;
    }

    const pushToastRect = (measured: ViewportRect | null): void => {
      const nextRect = computeToastSlotRect({
        measuredToastRect: measured,
        pageRect,
        hostRect,
      });
      lastSlotRectRef.current = nextRect;
      const hitRect =
        hasAction && measured && measured.width > 0 && measured.height > 0
          ? { x: measured.x, y: measured.y, width: measured.width, height: measured.height }
          : null;
      pool.setSlotRect("toast", nextRect, {
        zIndex: POPUP_LAYER_SLOT_DEFAULT_Z.toast,
        inputMode: "passive",
        hitRect,
      });
    };

    const measureAndPush = (): void => {
      const el = toastRef.current;
      if (!el) {
        pushToastRect(null);
        return;
      }
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        const offset = pool.mode === "view-pool" ? pool.getSlotOffset("toast") : { x: 0, y: 0 };
        pushToastRect({
          x: box.left + offset.x,
          y: box.top + offset.y,
          width: box.width,
          height: box.height,
        });
      } else {
        pushToastRect(null);
      }
    };

    // Pre-expand immediately before measuring so first paint never clips.
    pushToastRect(null);
    measureAndPush();

    const el = toastRef.current;
    const win = el?.ownerDocument.defaultView;
    const ResizeCtor = win?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (!el || !ResizeCtor) return;
    const observer = new ResizeCtor(measureAndPush);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [pool, hostRect, text, hasAction, closing, pageRect]);

  // Park `toast` slot ONLY on unmount (after collapse transition completes).
  // Depend strictly on the stable `pool` instance so geometry updates never park the slot.
  useEffect(() => {
    if (!pool) return;
    return () => {
      pool.setSlotRect("toast", null);
    };
  }, [pool]);

  // Wait for CSS collapse transition before unmounting & shrinking the `toast` view.
  useEffect(() => {
    if (!closing) {
      collapseDoneRef.current = false;
      return;
    }
    if (!onCollapseComplete) return;
    collapseDoneRef.current = false;
    const win = poolCtx?.hostDocument?.defaultView ?? toastRef.current?.ownerDocument.defaultView;
    const reducedMotion = win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    const delayMs = reducedMotion ? 0 : TOAST_COLLAPSE_FALLBACK_MS;
    const timer = setTimeout(() => {
      if (collapseDoneRef.current) return;
      collapseDoneRef.current = true;
      onCollapseComplete();
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [closing, onCollapseComplete, poolCtx]);

  if (!text) return null;

  const hasRect = pageRect !== null && pageRect.width > 0;
  const centerX = hasRect ? pageRect.x + pageRect.width / 2 : undefined;
  const topPx = (pageRect ? pageRect.y : 52) + 6;
  const maxWidth = hasRect ? Math.max(160, pageRect.width - 24) : undefined;

  const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>): void => {
    if (!closing || !onCollapseComplete || collapseDoneRef.current) return;
    if (event.target !== toastRef.current) return;
    collapseDoneRef.current = true;
    onCollapseComplete();
  };

  return (
    <ChromePopupPortal
      name="toast"
      tier="toast"
      slot="toast"
      mode="passive"
      interactive={hasAction && !closing}
      lang={state.lang}
      surfaceRef={toastRef}
      dismissOnOutsidePointer={false}
      dismissOnEscape={false}
      onPassiveEscape={onDismissLocal}
    >
      <div
        ref={toastRef}
        className={`fc-toast${isError ? " is-error" : ""}${hasAction ? " has-action" : ""}${closing ? " is-closing" : ""}`}
        role={isError ? "alert" : "status"}
        style={{
          position: "fixed",
          left: centerX !== undefined ? `${centerX}px` : "50%",
          top: `${topPx}px`,
          maxWidth: maxWidth !== undefined ? `${maxWidth}px` : "calc(100% - 24px)",
          pointerEvents: hasAction && !closing ? "auto" : "none",
        }}
        onTransitionEnd={handleTransitionEnd}
      >
        <span>{text}</span>
        {action && (
          <button
            className="fc-toast-action"
            type="button"
            onClick={() => {
              void actions.setDefaultProfile({
                surface: state.surface,
                profile: action.defaultProfile,
              });
              onDismissLocal?.();
            }}
          >
            {action.label}
          </button>
        )}
      </div>
    </ChromePopupPortal>
  );
}
