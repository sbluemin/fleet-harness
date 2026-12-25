import type { PopupLayerSlot, SlotValue } from "./contract.js";
import { createSlotValue } from "./slot-value.js";

export interface ScreenPopupPlacementInput {
  readonly preferredSize: { readonly width: number; readonly height: number };
  readonly anchorRect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  readonly consoleAreaRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly marginPx?: number;
}

export type ScreenPopupPlacement = "inline" | "popup-layer";

/**
 * Open-time placement check: returns `"inline"` when a screen popup fits inside the Console area
 * and `"popup-layer"` when it overflows and should escalate onto `PopupLayerSlot`.
 */
export function decideScreenPopupLayerPlacement(input: ScreenPopupPlacementInput): ScreenPopupPlacement {
  const { preferredSize, anchorRect, consoleAreaRect } = input;
  const margin = input.marginPx ?? 16;
  if (
    !Number.isFinite(consoleAreaRect.width)
    || !Number.isFinite(consoleAreaRect.height)
    || consoleAreaRect.width <= 0
    || consoleAreaRect.height <= 0
  ) {
    return "inline";
  }
  if (
    preferredSize.width + margin * 2 > consoleAreaRect.width
    || preferredSize.height + margin * 2 > consoleAreaRect.height
  ) {
    return "popup-layer";
  }
  if (anchorRect) {
    const areaLeft = consoleAreaRect.x + margin;
    const areaRight = consoleAreaRect.x + consoleAreaRect.width - margin;
    const areaTop = consoleAreaRect.y + margin;
    const areaBottom = consoleAreaRect.y + consoleAreaRect.height - margin;

    const fitsRight = anchorRect.x >= areaLeft && anchorRect.x + preferredSize.width <= areaRight;
    const fitsLeft = anchorRect.x + anchorRect.width <= areaRight
      && anchorRect.x + anchorRect.width - preferredSize.width >= areaLeft;
    const fitsBelow = anchorRect.y + anchorRect.height + preferredSize.height <= areaBottom;
    const fitsAbove = anchorRect.y - preferredSize.height >= areaTop;

    if ((!fitsRight && !fitsLeft) || (!fitsBelow && !fitsAbove)) {
      return "popup-layer";
    }
  }
  return "inline";
}

export interface PopupLayerBackend {
  readonly root: SlotValue<HTMLElement | null>;
  syncCounts(holdCount: number, showCount: number): void;
  dispose(): void;
}

export const POPUP_LAYER_ROOT_ID = "fleet-popup-root";

export function createSameDocumentPopupBackend(
  doc: Document = document,
): PopupLayerBackend {
  const container = doc.createElement("div");
  container.id = "fleet-desktop-popup-layer";
  container.setAttribute("data-popup-layer-mode", "same-document");
  container.setAttribute("data-hold-count", "0");
  container.setAttribute("data-show-count", "0");
  container.className = "fleet-popup-layer";
  doc.body.appendChild(container);

  const root = createSlotValue<HTMLElement | null>(container);

  return {
    root,
    syncCounts(holdCount, showCount) {
      container.setAttribute("data-hold-count", String(holdCount));
      container.setAttribute("data-show-count", String(showCount));
      container.classList.toggle("is-holding", holdCount > 0);
      container.classList.toggle("is-showing", holdCount === 0 && showCount > 0);
    },
    dispose() {
      root.set(null);
      container.remove();
    },
  };
}

export interface PopupLayerSlotOptions {
  readonly backend?: PopupLayerBackend;
  readonly document?: Document;
}

export function createPopupLayerSlot(
  options: PopupLayerSlotOptions = {},
): {
  readonly slot: PopupLayerSlot;
  readonly getCounts: () => { readonly holdCount: number; readonly showCount: number };
  readonly dispose: () => void;
} {
  const backend = options.backend ?? createSameDocumentPopupBackend(options.document);

  let holdCount = 0;
  let showCount = 0;
  let slotDisposed = false;

  const notify = (): void => {
    if (slotDisposed) return;
    backend.syncCounts(holdCount, showCount);
  };

  const slot: PopupLayerSlot = {
    root: backend.root,
    hold() {
      holdCount += 1;
      notify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holdCount = Math.max(0, holdCount - 1);
        notify();
      };
    },
    show() {
      showCount += 1;
      notify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        showCount = Math.max(0, showCount - 1);
        notify();
      };
    },
  };

  return {
    slot,
    getCounts: () => ({ holdCount, showCount }),
    dispose() {
      slotDisposed = true;
      holdCount = 0;
      showCount = 0;
      backend.dispose();
    },
  };
}
