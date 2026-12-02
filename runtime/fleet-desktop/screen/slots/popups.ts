import type { DesktopBridgeClient } from "../bridge-client.js";
import type { PopupLayerSlot, SlotValue } from "./contract.js";
import { createSlotValue } from "./slot-value.js";

/**
 * Swappable backend for the Desktop popup layer.
 * Starts with an in-document container while the popup-layer harness settles the
 * cross-OS child-window implementation (`lane-design.md` §6.1), so swapping to a
 * separate `fleet-desktop://app/popup-layer.html` document keeps `PopupLayerSlot` untouched.
 */
export interface PopupLayerBackend {
  readonly root: SlotValue<HTMLElement | null>;
  syncCounts(holdCount: number, showCount: number): void;
  dispose(): void;
}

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
}

export function createPopupLayerSlot(
  bridge: DesktopBridgeClient,
  options: PopupLayerSlotOptions = {},
): {
  readonly slot: PopupLayerSlot;
  readonly getCounts: () => { readonly holdCount: number; readonly showCount: number };
  readonly dispose: () => void;
} {
  const backend = options.backend ?? createSameDocumentPopupBackend();
  let holdCount = 0;
  let showCount = 0;

  const notify = (): void => {
    backend.syncCounts(holdCount, showCount);
    void bridge.popups.setState({ holdCount, showCount });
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
      holdCount = 0;
      showCount = 0;
      backend.dispose();
    },
  };
}
