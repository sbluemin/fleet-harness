/**
 * React context bridging `BrowserChrome` overlays with the 4-slot `E-chrome-split` (`view-pool`)
 * `ChromePopupPool` (`primary`, `guard`, `toast`, `rail`).
 *
 * - Keeps Chrome's `primary` hold strictly bounded to the browser pane (`below-strip` or
 *   `full-pane`), NEVER overlapping Console chat and NEVER triggering Screen's full-window
 *   `slots.popups.hold()` escalation.
 * - Provides per-slot `PopupLayerSlot` adapters so `@fleet-console/ui/popup-layer`'s
 *   `<PopupPortal>`, `usePopupDismiss`, and `usePopupFocus` work natively inside each slot doc.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  POPUP_LAYER_SLOT_DEFAULT_Z,
  POPUP_LAYER_SLOT_IDS,
  type BridgePopupRect,
  type PopupLayerSlotId,
} from "../../../bridge/popups.js";
import type { ChromePopupPool } from "../../slots/popups.js";
import type { PopupLayerSlot } from "../types.js";
import type { ViewportRect } from "./geometry.js";

export type ChromePrimaryHoldScope = "below-strip" | "full-pane" | "viewport-pan" | "passive-rect";

const RAIL_EXPANDED_WIDTH_PX = 237;
// `.fc-toast` uses `box-shadow: 0 12px 28px oklch(0% 0 0 / 40%)` (blur sigma=14px -> 3*sigma=42px tail).
// Pad the slot bounds by the full 3*sigma reach so the shadow fades to white cleanly without square clipping,
// while clamping inside `pageRect` so the toast slot never overlaps the address bar or vertical rail.
export const TOAST_SHADOW_PAD_X = 42;
export const TOAST_SHADOW_PAD_TOP = 30;
export const TOAST_SHADOW_PAD_BOTTOM = 54;
const TOAST_PREEXPAND_MAX_WIDTH_PX = 460 + TOAST_SHADOW_PAD_X * 2;
const TOAST_PREEXPAND_HEIGHT_PX = 104;
const GUARD_PILL_DEFAULT_WIDTH_PX = 420;
const GUARD_PILL_DEFAULT_HEIGHT_PX = 48;
const GUARD_PILL_PAD_X = 24;
const GUARD_PILL_PAD_TOP = 24;
const GUARD_PILL_PAD_BOTTOM = 18;

// The native guard slot intercepts hits even in the transparent padding around the pill.
export function guardPillInset(height = GUARD_PILL_DEFAULT_HEIGHT_PX): number {
  return Math.ceil(height) + GUARD_PILL_PAD_TOP + GUARD_PILL_PAD_BOTTOM;
}

function clampRectInside(
  candidate: BridgePopupRect,
  container: ViewportRect,
): BridgePopupRect | null {
  if (container.width <= 0 || container.height <= 0) return null;
  const minX = Math.max(0, Math.round(container.x));
  const minY = Math.max(0, Math.round(container.y));
  const maxX = Math.max(minX, Math.round(container.x + container.width));
  const maxY = Math.max(minY, Math.round(container.y + container.height));

  const x1 = Math.max(minX, Math.min(maxX, Math.round(candidate.x)));
  const y1 = Math.max(minY, Math.min(maxY, Math.round(candidate.y)));
  const x2 = Math.max(minX, Math.min(maxX, Math.round(candidate.x + candidate.width)));
  const y2 = Math.max(minY, Math.min(maxY, Math.round(candidate.y + candidate.height)));
  const width = x2 - x1;
  const height = y2 - y1;
  if (width < 1 || height < 1) return null;
  return { x: x1, y: y1, width, height };
}

/**
 * Compute Chrome's `primary` hold slot rect strictly inside the browser pane (`hostRect`).
 * - `"below-strip"`: browser pane strictly below the address bar (`stripRect`), keeping both
 *   Console and the chrome strip uncovered for 1-click access.
 * - `"full-pane"`: full browser pane (used by `tabs-menu` when right-clicking tabs in the strip),
 *   still strictly inside `hostRect` with zero overlap against Console.
 */
export function computeChromePrimaryHoldRect(
  scope: ChromePrimaryHoldScope,
  rects: {
    readonly hostRect: ViewportRect | null;
    readonly stripRect: ViewportRect | null;
    readonly pageRect: ViewportRect | null;
  },
): BridgePopupRect | null {
  const host = rects.hostRect ?? rects.pageRect;
  if (!host || host.width <= 0 || host.height <= 0) return null;

  if (scope === "full-pane") {
    return clampRectInside(
      { x: host.x, y: host.y, width: host.width, height: host.height },
      host,
    );
  }

  const stripBottom =
    rects.stripRect && rects.stripRect.height > 0
      ? Math.max(host.y, rects.stripRect.y + rects.stripRect.height)
      : host.y;
  const height = Math.max(0, host.y + host.height - stripBottom);
  if (height <= 0) {
    return clampRectInside(
      { x: host.x, y: host.y, width: host.width, height: host.height },
      host,
    );
  }
  return clampRectInside(
    { x: host.x, y: stripBottom, width: host.width, height },
    host,
  );
}

/** Compute the expanded 237px vertical tab rail flyout rect strictly inside the browser pane. */
export function computeRailFlyoutRect(rects: {
  readonly railRect: ViewportRect | null;
  readonly hostRect: ViewportRect | null;
  readonly stripRect: ViewportRect | null;
}): BridgePopupRect | null {
  const host = rects.hostRect;
  if (!host || host.width <= 0 || host.height <= 0) return null;
  const x = rects.railRect ? Math.max(host.x, rects.railRect.x) : host.x;
  const y = rects.railRect
    ? Math.max(host.y, rects.railRect.y)
    : rects.stripRect && rects.stripRect.height > 0
      ? Math.max(host.y, rects.stripRect.y + rects.stripRect.height)
      : host.y;
  const availWidth = Math.max(0, host.x + host.width - x);
  const availHeight = Math.max(0, host.y + host.height - y);
  const width = Math.min(RAIL_EXPANDED_WIDTH_PX, availWidth);
  const height =
    rects.railRect && rects.railRect.height > 0
      ? Math.min(rects.railRect.height, availHeight)
      : availHeight;
  return clampRectInside({ x, y, width, height }, host);
}

/** Compute the Chrome toast slot rect (pre-expanded band before first measure, measured pill + full shadow reach after). */
export function computeToastSlotRect(rects: {
  readonly measuredToastRect: ViewportRect | null;
  readonly pageRect: ViewportRect | null;
  readonly hostRect: ViewportRect | null;
}): BridgePopupRect | null {
  const container =
    rects.pageRect && rects.pageRect.width > 0 && rects.pageRect.height > 0
      ? rects.pageRect
      : rects.hostRect;
  if (!container || container.width <= 0 || container.height <= 0) return null;

  if (rects.measuredToastRect && rects.measuredToastRect.width > 0 && rects.measuredToastRect.height > 0) {
    return clampRectInside(
      {
        x: rects.measuredToastRect.x - TOAST_SHADOW_PAD_X,
        y: rects.measuredToastRect.y - TOAST_SHADOW_PAD_TOP,
        width: rects.measuredToastRect.width + TOAST_SHADOW_PAD_X * 2,
        height: rects.measuredToastRect.height + TOAST_SHADOW_PAD_TOP + TOAST_SHADOW_PAD_BOTTOM,
      },
      container,
    );
  }

  const width = Math.min(container.width, TOAST_PREEXPAND_MAX_WIDTH_PX);
  const x = container.x + (container.width - width) / 2;
  const y = container.y;
  const height = Math.min(container.height, TOAST_PREEXPAND_HEIGHT_PX);
  return clampRectInside({ x, y, width, height }, container);
}

/**
 * Compute the `guard` slot rect:
 * - `holder === "agent"` on the current tab (`targetScope !== "other-tab"`): exact `pageRect`
 *   (blocks page clicks while leaving Console & strip clickable).
 * - `holder === "user"` or `holder === "agent"` with `targetScope === "other-tab"`: tight pill
 *   box around `.fc-guard-pill` + shadow margin, leaving the rest of the page clickable.
 */
export function computeGuardSlotRect(rects: {
  readonly holder: "agent" | "user";
  readonly targetScope?: "current-tab" | "other-tab";
  readonly measuredPillRect: ViewportRect | null;
  readonly pageRect: ViewportRect | null;
  readonly hostRect: ViewportRect | null;
}): BridgePopupRect | null {
  const page = rects.pageRect && rects.pageRect.width > 0 ? rects.pageRect : rects.hostRect;
  const host = rects.hostRect ?? page;
  if (!page || !host || page.width <= 0 || page.height <= 0) return null;

  if (rects.holder === "agent" && rects.targetScope !== "other-tab") {
    return clampRectInside(
      { x: page.x, y: page.y, width: page.width, height: page.height },
      host,
    );
  }

  if (rects.measuredPillRect && rects.measuredPillRect.width > 0 && rects.measuredPillRect.height > 0) {
    return clampRectInside(
      {
        x: rects.measuredPillRect.x - GUARD_PILL_PAD_X,
        y: rects.measuredPillRect.y - GUARD_PILL_PAD_TOP,
        width: rects.measuredPillRect.width + GUARD_PILL_PAD_X * 2,
        height: rects.measuredPillRect.height + GUARD_PILL_PAD_TOP + GUARD_PILL_PAD_BOTTOM,
      },
      page,
    );
  }

  const pillWidth = Math.min(page.width, GUARD_PILL_DEFAULT_WIDTH_PX + GUARD_PILL_PAD_X * 2);
  const pillHeight = Math.min(page.height, guardPillInset());
  const x = page.x + (page.width - pillWidth) / 2;
  const y = page.y + page.height - pillHeight;
  return clampRectInside({ x, y, width: pillWidth, height: pillHeight }, page);
}

export interface ChromePopupPoolContextValue {
  readonly pool: ChromePopupPool;
  readonly hostDocument: Document | null;
  readonly screenRoot: HTMLElement | null;
  readonly hostRect: ViewportRect | null;
  readonly stripRect: ViewportRect | null;
  readonly pageRect: ViewportRect | null;
  readonly railRect: ViewportRect | null;
  getSlotPopupLayer(slot: PopupLayerSlotId): PopupLayerSlot;
  registerPrimaryHold(id: string, scope: ChromePrimaryHoldScope, customRect?: BridgePopupRect | null): () => void;
}

const ChromePopupPoolContext = createContext<ChromePopupPoolContextValue | null>(null);

export function useChromePopupPool(): ChromePopupPoolContextValue | null {
  return useContext(ChromePopupPoolContext);
}

export interface ChromePopupPoolProviderProps {
  readonly pool: ChromePopupPool | null;
  readonly hostDocument: Document | null;
  readonly screenRoot: HTMLElement | null;
  readonly hostRect: ViewportRect | null;
  readonly stripRect: ViewportRect | null;
  readonly pageRect: ViewportRect | null;
  readonly railRect: ViewportRect | null;
  readonly children: ReactNode;
}

export function ChromePopupPoolProvider({
  pool,
  hostDocument,
  screenRoot,
  hostRect,
  stripRect,
  pageRect,
  railRect,
  children,
}: ChromePopupPoolProviderProps): ReactElement {
  const primaryHoldersRef = useRef<Map<string, { readonly scope: ChromePrimaryHoldScope; readonly customRect?: BridgePopupRect | null }>>(new Map());
  const latestRectsRef = useRef({ hostRect, stripRect, pageRect });
  latestRectsRef.current = { hostRect, stripRect, pageRect };

  const syncPrimaryHoldRect = useCallback(() => {
    if (!pool) return;
    if (primaryHoldersRef.current.size === 0) {
      pool.setSlotRect("primary", null);
      return;
    }
    let scope: ChromePrimaryHoldScope = "viewport-pan";
    let customRect: BridgePopupRect | null = null;
    for (const candidate of primaryHoldersRef.current.values()) {
      if (candidate.scope === "full-pane") {
        scope = "full-pane";
        break;
      }
      if (candidate.scope === "below-strip") {
        scope = "below-strip";
      } else if (candidate.scope === "passive-rect" && scope !== "below-strip") {
        scope = "passive-rect";
        if (candidate.customRect) customRect = candidate.customRect;
      } else if (scope === "viewport-pan" && candidate.customRect) {
        customRect = candidate.customRect;
      }
    }
    if (scope === "viewport-pan") {
      const container = latestRectsRef.current.pageRect ?? latestRectsRef.current.hostRect;
      const clamped = customRect && container ? clampRectInside(customRect, container) : null;
      pool.setSlotRect("primary", clamped, {
        zIndex: POPUP_LAYER_SLOT_DEFAULT_Z.primary,
        inputMode: "passive",
      });
      return;
    }
    if (scope === "passive-rect") {
      const belowStrip = computeChromePrimaryHoldRect("below-strip", latestRectsRef.current);
      const clamped = customRect && belowStrip ? clampRectInside(customRect, belowStrip) : null;
      pool.setSlotRect("primary", clamped, {
        zIndex: POPUP_LAYER_SLOT_DEFAULT_Z.primary,
        inputMode: "passive",
      });
      return;
    }
    const nextRect = computeChromePrimaryHoldRect(scope, latestRectsRef.current);
    pool.setSlotRect("primary", nextRect, {
      zIndex: POPUP_LAYER_SLOT_DEFAULT_Z.primary,
      inputMode: "hold",
    });
  }, [pool]);

  // Re-sync Chrome's primary hold rect whenever pane/strip/page geometry shifts.
  useLayoutEffect(() => {
    syncPrimaryHoldRect();
  }, [syncPrimaryHoldRect, hostRect, stripRect, pageRect]);

  // Clear all Chrome-owned slot rects on unmount so detached/closed browser chrome leaves no stale views.
  useEffect(() => {
    if (!pool) return;
    return () => {
      primaryHoldersRef.current.clear();
      for (const slotId of POPUP_LAYER_SLOT_IDS) {
        pool.setSlotRect(slotId, null);
      }
    };
  }, [pool]);

  const slotAdapters = useMemo(() => {
    if (!pool) return null;
    const map = new Map<PopupLayerSlotId, PopupLayerSlot>();
    for (const slotId of POPUP_LAYER_SLOT_IDS) {
      const target = pool.getSlot(slotId);
      // Chrome slots coordinate rect geometry via `popups.setSlots` and NEVER escalate Screen's
      // full-window `slots.popups.hold()`.
      map.set(slotId, {
        root: target.root,
        hold: () => () => undefined,
        show: () => () => undefined,
      });
    }
    return map;
  }, [pool]);

  const registerPrimaryHold = useCallback(
    (id: string, scope: ChromePrimaryHoldScope, customRect?: BridgePopupRect | null) => {
      primaryHoldersRef.current.set(id, { scope, customRect });
      syncPrimaryHoldRect();
      return () => {
        if (primaryHoldersRef.current.delete(id)) {
          syncPrimaryHoldRect();
        }
      };
    },
    [syncPrimaryHoldRect],
  );

  const value = useMemo<ChromePopupPoolContextValue | null>(() => {
    if (!pool || !slotAdapters) return null;
    return {
      pool,
      hostDocument,
      screenRoot,
      hostRect,
      stripRect,
      pageRect,
      railRect,
      getSlotPopupLayer: (slotId) => slotAdapters.get(slotId)!,
      registerPrimaryHold,
    };
  }, [pool, slotAdapters, hostDocument, screenRoot, hostRect, stripRect, pageRect, railRect, registerPrimaryHold]);

  return (
    <ChromePopupPoolContext.Provider value={value}>
      {children}
    </ChromePopupPoolContext.Provider>
  );
}
