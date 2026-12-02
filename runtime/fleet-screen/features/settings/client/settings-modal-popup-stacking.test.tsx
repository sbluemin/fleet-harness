// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { PopupLayerProvider, PopupPortal } from "@fleet-console/ui/popup-layer";
import type { PopupLayerSlot } from "../../../slots/index.js";
import { createFakeSlotValue } from "../../../core/client/src/runtime/fake-slots.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SETTINGS_MODAL_CSS = readFileSync(resolve(import.meta.dirname, "settings-modal.css"), "utf8");

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
let styleEl: HTMLStyleElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  popupHost?.remove();
  styleEl?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  styleEl = null;
});

describe("settings modal Select popup stacking inside PopupLayerProvider", () => {
  it("layers a PopupPortal-nested .fc-select__popup above .settings-modal-scrim", () => {
    styleEl = document.createElement("style");
    styleEl.textContent = `:root { --z-select-popover: 40; --z-overlay: 100; }\n.fc-select__popup { z-index: var(--z-select-popover); }\n${SETTINGS_MODAL_CSS}`;
    document.head.append(styleEl);

    popupHost = document.createElement("div");
    popupHost.setAttribute("data-popup-root", "true");
    document.body.append(popupHost);

    const slot: PopupLayerSlot = {
      root: createFakeSlotValue<HTMLElement | null>(popupHost),
      hold: () => () => undefined,
      show: () => () => undefined,
    };
    mountNode = document.createElement("div");
    document.body.append(mountNode);
    root = createRoot(mountNode);

    act(() => {
      root!.render(
        <PopupLayerProvider slot={slot}>
          <div className="settings-modal-scrim">
            <div className="settings-modal">
              <PopupPortal open mode="modal">
                <ul className="fc-select__popup" role="listbox" />
              </PopupPortal>
            </div>
          </div>
        </PopupLayerProvider>,
      );
    });

    const scrim = document.querySelector<HTMLElement>(".settings-modal-scrim");
    const popup = document.querySelector<HTMLElement>(".fc-select__popup");
    expect(scrim).not.toBeNull();
    expect(popup).not.toBeNull();
    // PopupPortal wraps the listbox inside popups.root > [data-popup-mode="modal"], so it is not a direct child of body.
    expect(popup!.parentElement).not.toBe(document.body);
    expect(popupHost.contains(popup!)).toBe(true);

    // The descendant rule in settings-modal.css raises .fc-select__popup to var(--z-overlay) above .settings-modal-scrim (z 90).
    expect(SETTINGS_MODAL_CSS).toMatch(/body:has\(\.settings-modal-scrim\)\s+\.fc-select__popup\s*\{\s*z-index:\s*var\(--z-overlay\);/);
    expect(SETTINGS_MODAL_CSS).not.toMatch(/body:has\(\.settings-modal-scrim\)\s*>\s*\.fc-select__popup/);
    expect(Number(getComputedStyle(scrim!).zIndex)).toBe(90);
    // Verify the selector resolves in the live DOM when the engine supports :has().
    let matchedViaDom = false;
    try {
      matchedViaDom = popup!.matches("body:has(.settings-modal-scrim) .fc-select__popup");
    } catch {
      matchedViaDom = false;
    }
    if (matchedViaDom) {
      expect(getComputedStyle(popup!).zIndex).toMatch(/var\(--z-overlay\)|100/);
    }
  });
});
