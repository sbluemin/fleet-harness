/**
 * Chrome notice / info toast rendered on `@fleet-console/ui/popup-layer` in `passive` (`show()`) mode.
 *
 * - Non-action toasts set `interactive={false}` and `pointer-events: none` so clicks pass straight through.
 * - Toasts with an action button set `interactive={true}` and `pointer-events: auto` on the toast box
 *   (while the outer portal wrapper stays `pointer-events: none`), allowing `@fleet-console/ui/popup-layer`
 *   to elevate `show()` -> `hold()` when keyboard Tab enters the toast and release back to `show()` on exit.
 */

import { useRef, type ReactElement } from "react";

import type { ChromeBridgeClient, ChromeInfoNotice, ChromeSnapshot } from "../../../bridge/chrome.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";

export interface ChromeToastProps {
  readonly state: ChromeSnapshot;
  readonly actions: ChromeBridgeClient;
  readonly noticeText: string | null;
  readonly info: ChromeInfoNotice | null;
  readonly pageRect: ViewportRect | null;
  readonly onDismissLocal?: () => void;
}

export function ChromeToast({
  state,
  actions,
  noticeText,
  info,
  pageRect,
  onDismissLocal,
}: ChromeToastProps): ReactElement | null {
  const toastRef = useRef<HTMLDivElement | null>(null);

  const isError = noticeText !== null;
  const text = noticeText ?? info?.text ?? null;
  if (!text) return null;

  const action = !isError ? info?.action : undefined;
  const hasAction = action !== undefined;

  const hasRect = pageRect !== null && pageRect.width > 0;
  const centerX = hasRect ? pageRect.x + pageRect.width / 2 : undefined;
  const topPx = (pageRect ? pageRect.y : 52) + 6;
  const maxWidth = hasRect ? Math.max(160, pageRect.width - 24) : undefined;

  return (
    <ChromePopupPortal
      name="toast"
      tier="toast"
      mode="passive"
      interactive={hasAction}
      lang={state.lang}
      surfaceRef={toastRef}
      dismissOnOutsidePointer={false}
      dismissOnEscape={false}
      onPassiveEscape={onDismissLocal}
    >
      <div
        ref={toastRef}
        className={`fc-toast${isError ? " is-error" : ""}${hasAction ? " has-action" : ""}`}
        role={isError ? "alert" : "status"}
        style={{
          position: "fixed",
          left: centerX !== undefined ? `${centerX}px` : "50%",
          top: `${topPx}px`,
          maxWidth: maxWidth !== undefined ? `${maxWidth}px` : "calc(100% - 24px)",
          pointerEvents: hasAction ? "auto" : "none",
        }}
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
