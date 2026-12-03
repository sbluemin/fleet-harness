/**
 * Shared scrim dialog sheet positioned over `PageArea` inside `@fleet-console/ui/popup-layer`.
 *
 * Acquires `hold()` + `blocking: true` (sets `<html data-modal-open>`), traps Tab focus inside
 * the card, dims only the browser page rect (leaving Console chat and the chrome strip clear),
 * and handles Escape dismissal when enabled.
 */

import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";

import type { PopupDismissReason } from "@fleet-console/ui/popup-layer";

import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";

export interface DialogSheetProps {
  readonly name: string;
  readonly lang?: string;
  readonly title: string;
  readonly body?: string | null;
  readonly headerAction?: ReactNode;
  readonly pageRect: ViewportRect | null;
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly dismissOnEscape?: boolean;
  readonly dismissEnabled?: boolean;
  readonly onDismiss?: (reason: PopupDismissReason) => void;
  readonly children?: ReactNode;
  readonly actions: ReactNode;
}

export function DialogSheet({
  name,
  lang,
  title,
  body,
  headerAction,
  pageRect,
  initialFocusRef,
  returnFocusRef,
  dismissOnEscape = true,
  dismissEnabled = true,
  onDismiss,
  children,
  actions,
}: DialogSheetProps): ReactElement {
  const cardRef = useRef<HTMLDivElement | null>(null);

  const hasRect = pageRect !== null && pageRect.width > 0 && pageRect.height > 0;
  const scrimStyle = hasRect
    ? {
        position: "fixed" as const,
        left: `${pageRect.x}px`,
        top: `${pageRect.y}px`,
        width: `${pageRect.width}px`,
        height: `${pageRect.height}px`,
        pointerEvents: "auto" as const,
      }
    : {
        position: "fixed" as const,
        inset: "0px",
        pointerEvents: "auto" as const,
      };

  return (
    <ChromePopupPortal
      name={name}
      tier="dialog"
      mode="modal"
      blocking
      backdrop="transparent"
      lang={lang}
      surfaceRef={cardRef}
      initialFocusRef={initialFocusRef}
      returnFocusRef={returnFocusRef}
      autoFocus
      trapTab
      dismissOnOutsidePointer={false}
      dismissOnEscape={dismissOnEscape}
      dismissEnabled={dismissEnabled}
      onDismiss={onDismiss}
    >
      <div className="fc-dialog-scrim" style={scrimStyle}>
        <div
          ref={cardRef}
          className="fc-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          tabIndex={-1}
        >
          <div className="fc-dialog-head">
            <div>
              <h3>{title}</h3>
              {body && <p>{body}</p>}
            </div>
            {headerAction}
          </div>
          {children}
          <div className="fc-dialog-actions">{actions}</div>
        </div>
      </div>
    </ChromePopupPortal>
  );
}
