/**
 * Chrome overlay portal built directly on `@fleet-console/ui/popup-layer`.
 *
 * Delegates all cross-document portal mounting, `hold()` / `show()` slot lifetime,
 * LIFO Escape / outside-click dismissal, focus trapping & restoration, `<html data-modal-open>`,
 * and keyboard `show() <-> hold()` elevation to `@fleet-console/ui/popup-layer` so chrome overlays
 * behave identically to every other Fleet Screen popup.
 */

import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";

import {
  PopupLayerProvider,
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
  type PopupDismissReason,
  type PopupLayerMode,
} from "@fleet-console/ui/popup-layer";

import type { BridgePopupRect, PopupLayerSlotId } from "../../../bridge/popups.js";
import { CHROME_POPUP_Z, type ChromePopupLayerTier } from "./layers.js";
import { useChromePopupPool, type ChromePrimaryHoldScope } from "./pool-context.js";

export type { PopupDismissReason, PopupLayerMode };

export interface ChromePopupPortalProps {
  readonly open?: boolean;
  readonly name: string;
  readonly tier: ChromePopupLayerTier;
  /** Target slot in the 4-slot `view-pool` backend (defaults to `"primary"`). */
  readonly slot?: PopupLayerSlotId;
  /** For `slot="primary"`, whether Chrome hold covers below the strip (`below-strip`), full browser pane (`full-pane`), or a custom rect (`viewport-pan`). */
  readonly primaryScope?: ChromePrimaryHoldScope;
  /** Custom viewport-relative CSS rect when `primaryScope === "viewport-pan"`. */
  readonly primaryCustomRect?: BridgePopupRect | null;
  /** `"modal"` acquires `hold()`; `"passive"` acquires `show()`. */
  readonly mode: PopupLayerMode;
  /** Blocking modal dialogs (`aria-modal="true"`) set `<html data-modal-open>`. */
  readonly blocking?: boolean;
  /**
   * For `mode="passive"`: true when keyboard Tab should elevate `show()` -> `hold()`
   * (interactive toasts and control guard pill). False for non-Tab passive overlays
   * (suggestions listbox, rail hover flyout).
   */
  readonly interactive?: boolean;
  /** Backdrop mode for `mode="modal"`. Defaults to `"transparent"` for modal, `"none"` for passive. */
  readonly backdrop?: "none" | "transparent" | "scrim";
  readonly lang?: string;
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly anchorRefs?: readonly RefObject<HTMLElement | null>[];
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly autoFocus?: boolean;
  readonly trapTab?: boolean;
  readonly restoreFocus?: boolean | (() => boolean);
  readonly dismissOnOutsidePointer?: boolean;
  readonly dismissOnEscape?: boolean;
  readonly dismissEnabled?: boolean;
  readonly outsidePolicy?: "topmost" | "cascade";
  readonly onDismiss?: (reason: PopupDismissReason) => void;
  readonly onPassiveEscape?: () => void;
  readonly children: ReactNode;
}

interface ChromePopupInnerProps {
  readonly open: boolean;
  readonly layerId: string;
  readonly name: string;
  readonly tier: ChromePopupLayerTier;
  readonly mode: PopupLayerMode;
  readonly backdrop: "none" | "transparent" | "scrim";
  readonly lang?: string;
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly anchorRefs?: readonly RefObject<HTMLElement | null>[];
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly autoFocus: boolean;
  readonly trapTab: boolean;
  readonly restoreFocus: boolean | (() => boolean);
  readonly dismissOnOutsidePointer: boolean;
  readonly dismissOnEscape: boolean;
  readonly dismissEnabled: boolean;
  readonly outsidePolicy: "topmost" | "cascade";
  readonly onDismiss?: (reason: PopupDismissReason) => void;
  readonly children: ReactNode;
}

const NOOP_DISMISS = (): void => undefined;

function ChromePopupInner({
  open,
  layerId,
  name,
  tier,
  mode,
  backdrop,
  lang,
  surfaceRef,
  anchorRefs,
  initialFocusRef,
  returnFocusRef,
  autoFocus,
  trapTab,
  restoreFocus,
  dismissOnOutsidePointer,
  dismissOnEscape,
  dismissEnabled,
  outsidePolicy,
  onDismiss,
  children,
}: ChromePopupInnerProps): ReactElement {
  const registerDismiss = open && (mode === "modal" || dismissOnEscape || dismissOnOutsidePointer);

  usePopupDismiss({
    open: registerDismiss,
    layerId,
    surfaceRef,
    anchorRefs,
    onDismiss: onDismiss ?? NOOP_DISMISS,
    dismissOnOutsidePointer: Boolean(onDismiss) && dismissOnOutsidePointer,
    dismissOnEscape: Boolean(onDismiss) && dismissOnEscape,
    outsidePolicy,
    enabled: dismissEnabled,
  });

  usePopupFocus({
    open: open && mode === "modal",
    layerId,
    containerRef: surfaceRef,
    initialFocusRef,
    returnFocusRef,
    autoFocus,
    trapTab,
    restoreFocus,
  });

  const blockOutside = mode === "modal" && backdrop !== "none";
  const layerStyle: CSSProperties = {
    zIndex: CHROME_POPUP_Z[tier],
    pointerEvents: blockOutside ? "auto" : "none",
  };

  return (
    <div
      className={`fc-popup-layer-item${mode === "modal" ? " is-hold" : " is-show"}${backdrop === "scrim" ? " is-scrim" : ""}`}
      lang={lang}
      data-fc-popup={name}
      data-fc-popup-mode={mode === "modal" ? "hold" : "show"}
      style={layerStyle}
    >
      {children}
    </div>
  );
}

export function ChromePopupPortal({
  open = true,
  name,
  tier,
  slot = "primary",
  primaryScope = "below-strip",
  primaryCustomRect = null,
  mode,
  blocking = false,
  interactive = false,
  backdrop = mode === "modal" ? "transparent" : "none",
  lang,
  surfaceRef,
  anchorRefs,
  initialFocusRef,
  returnFocusRef,
  autoFocus = mode === "modal",
  trapTab = mode === "modal",
  restoreFocus = true,
  dismissOnOutsidePointer = mode === "modal",
  dismissOnEscape = mode === "modal",
  dismissEnabled = true,
  outsidePolicy = "topmost",
  onDismiss,
  onPassiveEscape,
  children,
}: ChromePopupPortalProps): ReactElement | null {
  const layerId = usePopupLayerId();
  const fallbackSurfaceRef = useRef<HTMLElement | null>(null);
  const resolvedSurfaceRef = surfaceRef ?? fallbackSurfaceRef;
  const poolCtx = useChromePopupPool();
  const registerPrimaryHold = poolCtx?.registerPrimaryHold ?? null;

  // Pre-expand Chrome's pane-bounded `primary` slot synchronously before paint while open.
  // Depend on the stable `registerPrimaryHold` callback (not `poolCtx`) so pane resizes never flash null.
  const customX = primaryCustomRect?.x ?? null;
  const customY = primaryCustomRect?.y ?? null;
  const customW = primaryCustomRect?.width ?? null;
  const customH = primaryCustomRect?.height ?? null;
  useLayoutEffect(() => {
    if (!registerPrimaryHold || !open || slot !== "primary") return;
    const rect =
      customX !== null && customY !== null && customW !== null && customH !== null
        ? { x: customX, y: customY, width: customW, height: customH }
        : null;
    return registerPrimaryHold(layerId, primaryScope, rect);
  }, [registerPrimaryHold, open, slot, layerId, primaryScope, customX, customY, customW, customH]);

  const portal = (
    <PopupPortal
      open={open}
      mode={mode}
      blocking={blocking}
      interactive={interactive}
      onPassiveEscape={onPassiveEscape}
      layerId={layerId}
    >
      <ChromePopupInner
        open={open}
        layerId={layerId}
        name={name}
        tier={tier}
        mode={mode}
        backdrop={backdrop}
        lang={lang}
        surfaceRef={resolvedSurfaceRef}
        anchorRefs={anchorRefs}
        initialFocusRef={initialFocusRef}
        returnFocusRef={returnFocusRef}
        autoFocus={autoFocus}
        trapTab={trapTab}
        restoreFocus={restoreFocus}
        dismissOnOutsidePointer={dismissOnOutsidePointer}
        dismissOnEscape={dismissOnEscape}
        dismissEnabled={dismissEnabled}
        outsidePolicy={outsidePolicy}
        onDismiss={onDismiss}
      >
        {children}
      </ChromePopupInner>
    </PopupPortal>
  );

  if (poolCtx) {
    return (
      <PopupLayerProvider slot={poolCtx.getSlotPopupLayer(slot)} screenRoot={poolCtx.screenRoot}>
        {portal}
      </PopupLayerProvider>
    );
  }

  return portal;
}
