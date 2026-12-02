// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PopupLayerProvider,
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";

import {
  createMemoryDesktopBridge,
  type BridgePopupHitTestResult,
  type BridgePopupRect,
} from "../bridge-client.js";
import {
  collectPopupInputRegions,
  createChildWindowPopupBackend,
  createPopupLayerSlot,
  mergeOverlappingRects,
  POPUP_LAYER_DOC_CLASS,
  POPUP_LAYER_ROOT_ID,
} from "./popups.js";

function flushMicrotasks(ms = 10): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createPopupIframeFixture(): {
  readonly iframe: HTMLIFrameElement;
  readonly popupWin: Window & typeof globalThis;
  readonly popupDoc: Document;
  readonly cleanup: () => void;
} {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const popupWin = iframe.contentWindow! as Window & typeof globalThis;
  const popupDoc = iframe.contentDocument!;
  popupDoc.open();
  popupDoc.write(`<!doctype html>
<html lang="en" class="${POPUP_LAYER_DOC_CLASS}" data-theme="dark" data-view-mode="desktop">
  <head>
    <meta charset="UTF-8" />
    <meta name="fleet-popup-mirror-anchor" content="before" />
    <link rel="stylesheet" href="/popup.css" />
    <title>Fleet Popup Layer</title>
  </head>
  <body class="fleet-popup-body">
    <div id="${POPUP_LAYER_ROOT_ID}" class="fleet-popup-root" data-popup-layer-mode="child-window"></div>
  </body>
</html>`);
  popupDoc.close();
  return {
    iframe,
    popupWin,
    popupDoc,
    cleanup: () => {
      iframe.remove();
    },
  };
}

describe("ChildWindowPopupBackend (two-document stylesheet & root mirroring)", () => {
  afterEach(() => {
    document.head.innerHTML = "";
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-view-mode");
    document.documentElement.removeAttribute("data-modal-open");
    document.documentElement.removeAttribute("dir");
    document.documentElement.lang = "en";
    document.documentElement.style.fontSize = "";
    document.documentElement.style.removeProperty("--font-scale");
  });

  it("mirrors initial <link>/<style>, dynamically added/mutated/removed <style>, adoptedStyleSheets, and :root attributes before popup.css", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: { popupLayer: { mode: "child-window", layerUrl: "/popup.html" } },
    });
    const fixture = createPopupIframeFixture();

    const initLink = document.createElement("link");
    initLink.rel = "stylesheet";
    initLink.href = "/assets/theme.css";
    document.head.appendChild(initLink);

    const initStyle = document.createElement("style");
    initStyle.textContent = ".initial-rule { color: red; }";
    document.head.appendChild(initStyle);

    document.documentElement.dataset.theme = "dark";
    document.documentElement.lang = "en";
    document.documentElement.dir = "ltr";
    document.documentElement.classList.add("density-compact");
    document.documentElement.style.fontSize = "15px";
    document.documentElement.style.setProperty("--font-scale", "1.15");

    // Simulate adoptedStyleSheets on screenDoc (jsdom does not define it by default).
    const fakeAdoptedSheet = { cssRules: [{ cssText: ".adopted-rule { opacity: 0.9; }" }] } as unknown as CSSStyleSheet;
    Object.defineProperty(document, "adoptedStyleSheets", {
      configurable: true,
      writable: true,
      value: [fakeAdoptedSheet],
    });

    const backend = createChildWindowPopupBackend(fake.bridge, {
      screenDocument: document,
      openWindow: () => fixture.popupWin,
    });

    try {
      const popupRoot = backend.root.get();
      expect(popupRoot).not.toBeNull();
      expect(popupRoot!.ownerDocument).toBe(fixture.popupDoc);
      expect(popupRoot!.ownerDocument).not.toBe(document);

      // 1) Initial <link> and <style> mirrored BEFORE popup.css link so transparency/pointer-events stay last.
      const headChildren = Array.from(fixture.popupDoc.head.children);
      const popupCssIndex = headChildren.findIndex(
        (el) => el.tagName === "LINK" && el.getAttribute("href") === "/popup.css",
      );
      const mirroredLinks = headChildren.filter((el) => el.getAttribute("data-fleet-mirrored-style") === "true");
      expect(mirroredLinks.length).toBe(2);
      for (const node of mirroredLinks) {
        expect(headChildren.indexOf(node)).toBeLessThan(popupCssIndex);
      }
      expect(
        fixture.popupDoc.head.querySelectorAll("style[data-fleet-mirrored-adopted='true']")[0]?.textContent,
      ).toContain(".adopted-rule");

      // 2) Dynamically added <style> mirrors into popupDoc; text mutation updates it; removal removes mirror.
      const dynStyle = document.createElement("style");
      dynStyle.textContent = ".dyn-added { display: flex; }";
      document.head.appendChild(dynStyle);
      await flushMicrotasks();
      const getMirroredStyleTexts = () =>
        Array.from(fixture.popupDoc.head.querySelectorAll("style[data-fleet-mirrored-style='true']")).map(
          (el) => el.textContent,
        );
      expect(getMirroredStyleTexts()).toContain(".dyn-added { display: flex; }");

      dynStyle.textContent = ".dyn-added { display: grid; }";
      await flushMicrotasks();
      expect(getMirroredStyleTexts()).toContain(".dyn-added { display: grid; }");

      dynStyle.remove();
      await flushMicrotasks();
      expect(getMirroredStyleTexts()).not.toContain(".dyn-added { display: grid; }");

      // 3) :root theme, lang, dir, class, fontSize, custom properties mirror live (data-modal-open stays screen-only).
      expect(fixture.popupDoc.documentElement.dataset.theme).toBe("dark");
      expect(fixture.popupDoc.documentElement.lang).toBe("en");
      expect(fixture.popupDoc.documentElement.dir).toBe("ltr");
      expect(fixture.popupDoc.documentElement.classList.contains(POPUP_LAYER_DOC_CLASS)).toBe(true);
      expect(fixture.popupDoc.documentElement.classList.contains("density-compact")).toBe(true);
      expect(fixture.popupDoc.documentElement.style.fontSize).toBe("15px");
      expect(fixture.popupDoc.documentElement.style.getPropertyValue("--font-scale")).toBe("1.15");

      document.documentElement.dataset.theme = "light";
      document.documentElement.lang = "ko";
      document.documentElement.dir = "rtl";
      document.documentElement.setAttribute("data-modal-open", "");
      document.documentElement.style.fontSize = "17px";
      await flushMicrotasks();

      expect(fixture.popupDoc.documentElement.dataset.theme).toBe("light");
      expect(fixture.popupDoc.documentElement.lang).toBe("ko");
      expect(fixture.popupDoc.documentElement.dir).toBe("rtl");
      expect(fixture.popupDoc.documentElement.style.fontSize).toBe("17px");
      expect(fixture.popupDoc.documentElement.classList.contains(POPUP_LAYER_DOC_CLASS)).toBe(true);
      expect(fixture.popupDoc.documentElement.hasAttribute("data-modal-open")).toBe(false);
    } finally {
      backend.dispose();
      fixture.cleanup();
      delete (document as unknown as { adoptedStyleSheets?: unknown }).adoptedStyleSheets;
    }
  });

  it("falls back to same-document backend when window.open returns null, and forwards dynamic pointer pass-through on show()", () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: { popupLayer: { mode: "child-window", layerUrl: "/popup.html" } },
    });
    const fallbackBackend = createChildWindowPopupBackend(fake.bridge, {
      screenDocument: document,
      openWindow: () => null,
    });
    try {
      const el = fallbackBackend.root.get();
      expect(el).not.toBeNull();
      expect(el!.ownerDocument).toBe(document);
      expect(el!.getAttribute("data-popup-layer-mode")).toBe("same-document");
    } finally {
      fallbackBackend.dispose();
    }

    // Dynamic elementFromPoint pass-through while showCount > 0 && holdCount === 0.
    const passThroughCalls: boolean[] = [];
    fake.bridge.popups.setPointerPassThrough = async ({ ignore }) => {
      passThroughCalls.push(ignore);
      return { ok: true };
    };
    const fixture = createPopupIframeFixture();
    const backend = createChildWindowPopupBackend(fake.bridge, {
      screenDocument: document,
      openWindow: () => fixture.popupWin,
    });
    try {
      const popupRoot = backend.root.get()!;
      const btn = fixture.popupDoc.createElement("button");
      btn.style.pointerEvents = "auto";
      popupRoot.appendChild(btn);

      backend.syncCounts(0, 1);
      fixture.popupDoc.elementFromPoint = vi.fn((x: number) => (x < 50 ? btn : popupRoot));

      fixture.popupDoc.dispatchEvent(new fixture.popupWin.MouseEvent("mousemove", { clientX: 20, clientY: 20 }));
      fixture.popupDoc.dispatchEvent(new fixture.popupWin.MouseEvent("mousemove", { clientX: 200, clientY: 20 }));
      expect(passThroughCalls).toEqual([false, true]);
    } finally {
      backend.dispose();
      fixture.cleanup();
    }
  });
});

describe("@fleet-console/ui/popup-layer over two-document ChildWindowPopupBackend", () => {
  it("supports focus trapping, focus restoration, outside-click dismiss, and show()->hold() keyboard elevation across two documents", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const fake = createMemoryDesktopBridge({
      bootstrap: { popupLayer: { mode: "child-window", layerUrl: "/popup.html" } },
    });
    const fixture = createPopupIframeFixture();
    const popups = createPopupLayerSlot(fake.bridge, {
      childWindowOptions: {
        screenDocument: document,
        openWindow: () => fixture.popupWin,
      },
    });

    const screenRoot = document.createElement("div");
    document.body.appendChild(screenRoot);
    const reactRoot = createRoot(screenRoot);

    function InnerHarness() {
      const [modalOpen, setModalOpen] = useState(false);
      const [toastOpen, setToastOpen] = useState(false);
      const openerRef = useRef<HTMLButtonElement | null>(null);
      const modalRef = useRef<HTMLDivElement | null>(null);
      const modalLayerId = usePopupLayerId();

      usePopupDismiss({
        open: modalOpen,
        layerId: modalLayerId,
        surfaceRef: modalRef,
        onDismiss: () => setModalOpen(false),
      });
      usePopupFocus({
        open: modalOpen,
        layerId: modalLayerId,
        containerRef: modalRef,
        returnFocusRef: openerRef,
        autoFocus: true,
        trapTab: true,
        restoreFocus: true,
      });

      return (
        <>
          <button ref={openerRef} type="button" data-testid="open-modal" onClick={() => setModalOpen(true)}>
            Open Modal
          </button>
          <button type="button" data-testid="open-toast" onClick={() => setToastOpen(true)}>
            Open Toast
          </button>

          <PopupPortal open={modalOpen} mode="modal" blocking layerId={modalLayerId}>
            <div ref={modalRef} data-testid="modal-card">
              <button type="button" data-testid="modal-first">First</button>
              <button type="button" data-testid="modal-last">Last</button>
            </div>
          </PopupPortal>

          <PopupPortal open={toastOpen} mode="passive" interactive>
            <div data-testid="toast-card">
              <button type="button" data-testid="toast-undo" onClick={() => setToastOpen(false)}>Undo</button>
            </div>
          </PopupPortal>
        </>
      );
    }

    function TestHarness() {
      return (
        <PopupLayerProvider slot={popups.slot} screenRoot={screenRoot}>
          <InnerHarness />
        </PopupLayerProvider>
      );
    }

    try {
      await act(async () => {
        reactRoot.render(<TestHarness />);
      });

      const openerBtn = screenRoot.querySelector("[data-testid='open-modal']") as HTMLButtonElement;
      openerBtn.focus();
      expect(document.activeElement).toBe(openerBtn);

      // 1) Open modal -> portals into popupDoc, sets holdCount=1, auto-focuses modal-first inside popupDoc.
      await act(async () => {
        openerBtn.click();
      });
      expect(popups.getCounts()).toEqual({ holdCount: 1, showCount: 0 });
      const firstBtn = fixture.popupDoc.querySelector("[data-testid='modal-first']") as HTMLButtonElement | null;
      const lastBtn = fixture.popupDoc.querySelector("[data-testid='modal-last']") as HTMLButtonElement | null;
      expect(firstBtn).not.toBeNull();
      expect(firstBtn!.ownerDocument).toBe(fixture.popupDoc);
      expect(fixture.popupDoc.activeElement).toBe(firstBtn);

      // Focus trap: Shift+Tab on first wraps to last; Tab on last wraps to first.
      await act(async () => {
        firstBtn!.dispatchEvent(new fixture.popupWin.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
      });
      expect(fixture.popupDoc.activeElement).toBe(lastBtn);

      await act(async () => {
        lastBtn!.dispatchEvent(new fixture.popupWin.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
      });
      expect(fixture.popupDoc.activeElement).toBe(firstBtn);

      // 2) Outside click in popupDoc dismisses modal, drops holdCount to 0, restores focus to screenDoc opener.
      await act(async () => {
        fixture.popupDoc.body.dispatchEvent(new fixture.popupWin.Event("pointerdown", { bubbles: true, cancelable: true }));
      });
      expect(popups.getCounts()).toEqual({ holdCount: 0, showCount: 0 });
      expect(fixture.popupDoc.querySelector("[data-testid='modal-card']")).toBeNull();
      expect(document.activeElement).toBe(openerBtn);

      // 3) Interactive passive toast -> showCount=1, holdCount=0; focusing Tab bridge elevates to holdCount=1;
      //    Escape exits elevation back to holdCount=0, showCount=1 and returns focus to screenDoc.
      const toastOpenBtn = screenRoot.querySelector("[data-testid='open-toast']") as HTMLButtonElement;
      await act(async () => {
        toastOpenBtn.click();
      });
      expect(popups.getCounts()).toEqual({ holdCount: 0, showCount: 1 });
      const bridgeEl = screenRoot.querySelector("[data-popup-passive-bridge]") as HTMLElement | null;
      expect(bridgeEl).not.toBeNull();

      await act(async () => {
        openerBtn.focus();
        bridgeEl!.focus();
      });
      expect(popups.getCounts()).toEqual({ holdCount: 1, showCount: 1 });
      const undoBtn = fixture.popupDoc.querySelector("[data-testid='toast-undo']") as HTMLButtonElement;
      expect(fixture.popupDoc.activeElement).toBe(undoBtn);

      await act(async () => {
        undoBtn.dispatchEvent(new fixture.popupWin.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(popups.getCounts()).toEqual({ holdCount: 0, showCount: 1 });
      expect(document.activeElement).toBe(openerBtn);
    } finally {
      await act(async () => {
        reactRoot.unmount();
      });
      popups.dispose();
      screenRoot.remove();
      fixture.cleanup();
    }
  });

  it("closes only the topmost nested popup on Escape in two documents regardless of whether focus is in screenDoc or popupDoc", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const fake = createMemoryDesktopBridge({
      bootstrap: { popupLayer: { mode: "child-window", layerUrl: "/popup.html" } },
    });
    const fixture = createPopupIframeFixture();
    const popups = createPopupLayerSlot(fake.bridge, {
      childWindowOptions: {
        screenDocument: document,
        openWindow: () => fixture.popupWin,
      },
    });

    const screenRoot = document.createElement("div");
    document.body.appendChild(screenRoot);
    const reactRoot = createRoot(screenRoot);

    function NestedDropdown({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
      const layerId = usePopupLayerId();
      const ref = useRef<HTMLDivElement | null>(null);
      usePopupDismiss({
        open,
        layerId,
        surfaceRef: ref,
        onDismiss: () => onClose(),
      });
      return (
        <PopupPortal open={open} mode="modal" layerId={layerId}>
          <div ref={ref} data-testid="inner-dropdown">
            <button type="button" data-testid="dropdown-item">Option A</button>
          </div>
        </PopupPortal>
      );
    }

    function NestedTooltip({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
      const layerId = usePopupLayerId();
      const ref = useRef<HTMLDivElement | null>(null);
      usePopupDismiss({
        open,
        layerId,
        surfaceRef: ref,
        dismissOnOutsidePointer: false,
        dismissOnEscape: true,
        onDismiss: () => onClose(),
      });
      return (
        <PopupPortal open={open} mode="passive" layerId={layerId}>
          <div ref={ref} data-testid="inner-tooltip">Helpful tooltip</div>
        </PopupPortal>
      );
    }

    function NestedInner() {
      const [modalOpen, setModalOpen] = useState(false);
      const [dropdownOpen, setDropdownOpen] = useState(false);
      const [popoverOpen, setPopoverOpen] = useState(false);
      const [tooltipOpen, setTooltipOpen] = useState(false);

      const modalLayerId = usePopupLayerId();
      const modalRef = useRef<HTMLDivElement | null>(null);
      usePopupDismiss({
        open: modalOpen,
        layerId: modalLayerId,
        surfaceRef: modalRef,
        onDismiss: () => setModalOpen(false),
      });

      const popoverLayerId = usePopupLayerId();
      const popoverRef = useRef<HTMLDivElement | null>(null);
      usePopupDismiss({
        open: popoverOpen,
        layerId: popoverLayerId,
        surfaceRef: popoverRef,
        onDismiss: () => setPopoverOpen(false),
      });

      return (
        <>
          <button type="button" data-testid="screen-focus-target">Screen Target</button>
          <button type="button" data-testid="open-modal" onClick={() => setModalOpen(true)}>Open Modal</button>
          <button type="button" data-testid="open-popover" onClick={() => setPopoverOpen(true)}>Open Popover</button>

          <PopupPortal open={modalOpen} mode="modal" blocking layerId={modalLayerId}>
            <div ref={modalRef} data-testid="outer-modal">
              <button type="button" data-testid="open-dropdown" onClick={() => setDropdownOpen(true)}>
                Open Dropdown
              </button>
              <NestedDropdown open={dropdownOpen} onClose={() => setDropdownOpen(false)} />
            </div>
          </PopupPortal>

          <PopupPortal open={popoverOpen} mode="modal" layerId={popoverLayerId}>
            <div ref={popoverRef} data-testid="outer-popover">
              <button type="button" data-testid="open-tooltip" onClick={() => setTooltipOpen(true)}>
                Open Tooltip
              </button>
              <NestedTooltip open={tooltipOpen} onClose={() => setTooltipOpen(false)} />
            </div>
          </PopupPortal>
        </>
      );
    }

    function NestedHarness() {
      return (
        <PopupLayerProvider slot={popups.slot} screenRoot={screenRoot}>
          <NestedInner />
        </PopupLayerProvider>
      );
    }

    try {
      await act(async () => {
        reactRoot.render(<NestedHarness />);
      });

      const screenTarget = screenRoot.querySelector("[data-testid='screen-focus-target']") as HTMLButtonElement;

      // Case A: Modal -> nested Dropdown, tested with focus in popupDoc AND focus in screenDoc.
      for (const focusSide of ["popup", "screen"] as const) {
        await act(async () => {
          (screenRoot.querySelector("[data-testid='open-modal']") as HTMLButtonElement).click();
        });
        await act(async () => {
          (fixture.popupDoc.querySelector("[data-testid='open-dropdown']") as HTMLButtonElement).click();
        });
        expect(fixture.popupDoc.querySelector("[data-testid='outer-modal']")).not.toBeNull();
        expect(fixture.popupDoc.querySelector("[data-testid='inner-dropdown']")).not.toBeNull();

        if (focusSide === "popup") {
          const item = fixture.popupDoc.querySelector("[data-testid='dropdown-item']") as HTMLButtonElement;
          item.focus();
          await act(async () => {
            item.dispatchEvent(new fixture.popupWin.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          });
        } else {
          screenTarget.focus();
          await act(async () => {
            screenTarget.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          });
        }

        // First Escape closes ONLY the topmost inner dropdown; outer modal MUST stay open.
        expect(fixture.popupDoc.querySelector("[data-testid='inner-dropdown']"), `modal+dropdown (${focusSide}) inner`).toBeNull();
        expect(fixture.popupDoc.querySelector("[data-testid='outer-modal']"), `modal+dropdown (${focusSide}) outer`).not.toBeNull();

        // Second Escape closes the outer modal.
        await act(async () => {
          const target = focusSide === "popup" ? fixture.popupDoc.body : screenTarget;
          const Ctor = focusSide === "popup" ? fixture.popupWin.KeyboardEvent : KeyboardEvent;
          target.dispatchEvent(new Ctor("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        });
        expect(fixture.popupDoc.querySelector("[data-testid='outer-modal']"), `modal+dropdown (${focusSide}) 2nd Esc`).toBeNull();
      }

      // Case B: Popover -> nested Tooltip (passive), tested with focus in popupDoc AND focus in screenDoc.
      for (const focusSide of ["popup", "screen"] as const) {
        await act(async () => {
          (screenRoot.querySelector("[data-testid='open-popover']") as HTMLButtonElement).click();
        });
        await act(async () => {
          (fixture.popupDoc.querySelector("[data-testid='open-tooltip']") as HTMLButtonElement).click();
        });
        expect(fixture.popupDoc.querySelector("[data-testid='outer-popover']")).not.toBeNull();
        expect(fixture.popupDoc.querySelector("[data-testid='inner-tooltip']")).not.toBeNull();

        if (focusSide === "popup") {
          const btn = fixture.popupDoc.querySelector("[data-testid='open-tooltip']") as HTMLButtonElement;
          btn.focus();
          await act(async () => {
            btn.dispatchEvent(new fixture.popupWin.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          });
        } else {
          screenTarget.focus();
          await act(async () => {
            screenTarget.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          });
        }

        // First Escape closes ONLY the topmost inner tooltip; outer popover MUST stay open.
        expect(fixture.popupDoc.querySelector("[data-testid='inner-tooltip']"), `popover+tooltip (${focusSide}) inner`).toBeNull();
        expect(fixture.popupDoc.querySelector("[data-testid='outer-popover']"), `popover+tooltip (${focusSide}) outer`).not.toBeNull();

        // Second Escape closes the outer popover.
        await act(async () => {
          const target = focusSide === "popup" ? fixture.popupDoc.body : screenTarget;
          const Ctor = focusSide === "popup" ? fixture.popupWin.KeyboardEvent : KeyboardEvent;
          target.dispatchEvent(new Ctor("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        });
        expect(fixture.popupDoc.querySelector("[data-testid='outer-popover']"), `popover+tooltip (${focusSide}) 2nd Esc`).toBeNull();
      }
    } finally {
      await act(async () => {
        reactRoot.unmount();
      });
      popups.dispose();
      screenRoot.remove();
      fixture.cleanup();
    }
  });
});

function setMockRect(el: Element, rect: { x: number; y: number; width: number; height: number }): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: rect.x,
      y: rect.y,
      left: rect.x,
      top: rect.y,
      width: rect.width,
      height: rect.height,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
      toJSON: () => rect,
    }),
  });
}

function createManualRafController() {
  let nextId = 1;
  const pending = new Map<number, FrameRequestCallback>();
  return {
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      pending.delete(id);
    },
    pendingCount(): number {
      return pending.size;
    },
    flushFrame(timestamp = 16): number {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, cb] of entries) cb(timestamp);
      return entries.length;
    },
  };
}

describe("Popup layer multi-mode hit-test materials (regions, point-query, mousemove)", () => {
  it("merges overlapping rects, filters non-interactive/hidden nodes, and benchmarks 60-element collection cost", () => {
    // 1) Pure rect merging: transitive overlap, collinear touch, disjoint, and L-shaped non-overlapping touch.
    const merged = mergeOverlappingRects([
      { x: 100.2, y: 100.4, width: 100, height: 50 }, // overlaps next
      { x: 180, y: 120, width: 80, height: 60 },      // overlaps prev and next (transitive chain!)
      { x: 250, y: 160, width: 50, height: 40 },      // joins transitive union -> [100, 100, 200x100]
      { x: 500, y: 20, width: 120, height: 40 },      // collinear vertical touch with next
      { x: 500, y: 60, width: 120, height: 30 },      // exact collinear union -> [500, 20, 120x70]
      { x: 700, y: 300, width: 150, height: 120 },    // L-shape parent menu
      { x: 850, y: 340, width: 120, height: 60 },     // L-shape submenu touching right edge (must stay separate!)
    ]);
    expect(merged).toEqual([
      { x: 500, y: 20, width: 120, height: 70 },
      { x: 100, y: 100, width: 200, height: 100 },
      { x: 700, y: 300, width: 150, height: 120 },
      { x: 850, y: 340, width: 120, height: 60 },
    ]);

    // 2) DOM collection with 60 elements across 3 popup cards + hidden/passthrough nodes + SVGs.
    const fixture = createPopupIframeFixture();
    try {
      const root = fixture.popupDoc.createElement("div");
      root.id = POPUP_LAYER_ROOT_ID;
      root.style.pointerEvents = "none";
      fixture.popupDoc.body.appendChild(root);

      // Wrapper with pointer-events: none (must be ignored) containing an interactive toast card.
      const wrapper = fixture.popupDoc.createElement("div");
      wrapper.style.pointerEvents = "none";
      setMockRect(wrapper, { x: 0, y: 0, width: 1280, height: 800 });
      root.appendChild(wrapper);

      // Display: none subtree (must be pruned completely).
      const hiddenCard = fixture.popupDoc.createElement("div");
      hiddenCard.style.display = "none";
      hiddenCard.style.pointerEvents = "auto";
      setMockRect(hiddenCard, { x: 10, y: 10, width: 200, height: 80 });
      const hiddenBtn = fixture.popupDoc.createElement("button");
      hiddenBtn.style.pointerEvents = "auto";
      setMockRect(hiddenBtn, { x: 20, y: 20, width: 60, height: 30 });
      hiddenCard.appendChild(hiddenBtn);
      wrapper.appendChild(hiddenCard);

      // Visibility: hidden node (excluded) with visibility: visible child (included).
      const visHidden = fixture.popupDoc.createElement("div");
      visHidden.style.pointerEvents = "auto";
      visHidden.style.visibility = "hidden";
      setMockRect(visHidden, { x: 10, y: 500, width: 300, height: 100 });
      const visChild = fixture.popupDoc.createElement("button");
      visChild.style.pointerEvents = "auto";
      visChild.style.visibility = "visible";
      setMockRect(visChild, { x: 20, y: 510, width: 80, height: 30 });
      visHidden.appendChild(visChild);
      wrapper.appendChild(visHidden);

      // 3 interactive popup surfaces inside jsdom's 1024x768 viewport containing ~60 nested elements.
      const cards = [
        { x: 680, y: 680, width: 320, height: 64 }, // toast (right=1000 <= 1024)
        { x: 260, y: 700, width: 360, height: 48 }, // control guard pill (right=620 < 680)
        { x: 240, y: 56, width: 420, height: 220 }, // suggestions list
      ];
      let totalElements = 4; // wrapper + hiddenCard + hiddenBtn + visHidden + visChild counted below
      for (const spec of cards) {
        const card = fixture.popupDoc.createElement("div");
        card.style.pointerEvents = "auto";
        setMockRect(card, spec);
        wrapper.appendChild(card);
        totalElements += 1;

        for (let i = 0; i < 12; i += 1) {
          const row = fixture.popupDoc.createElement("button");
          row.style.pointerEvents = "auto";
          setMockRect(row, {
            x: spec.x + 8,
            y: spec.y + 4 + Math.min(i * 12, spec.height - 16),
            width: spec.width - 16,
            height: 12,
          });
          const label = fixture.popupDoc.createElement("span");
          setMockRect(label, { x: spec.x + 24, y: spec.y + 4, width: 80, height: 12 });
          row.appendChild(label);

          if (i < 4) {
            const svg = fixture.popupDoc.createElementNS("http://www.w3.org/2000/svg", "svg");
            setMockRect(svg, { x: spec.x + 10, y: spec.y + 6, width: 12, height: 12 });
            const path = fixture.popupDoc.createElementNS("http://www.w3.org/2000/svg", "path");
            setMockRect(path, { x: spec.x + 10, y: spec.y + 6, width: 12, height: 12 });
            svg.appendChild(path);
            row.appendChild(svg);
            totalElements += 2;
          }
          card.appendChild(row);
          totalElements += 2;
        }
      }
      expect(totalElements).toBeGreaterThanOrEqual(60);

      // Warm-up + measure 50 iterations to record per-call collection cost on 60+ elements.
      const firstResult = collectPopupInputRegions(fixture.popupDoc, root);
      expect(firstResult).toEqual([
        { x: 240, y: 56, width: 420, height: 220 },
        { x: 20, y: 510, width: 80, height: 30 },
        { x: 680, y: 680, width: 320, height: 64 },
        { x: 260, y: 700, width: 360, height: 48 },
      ]);

      const iterations = 50;
      const samplesMs: number[] = [];
      for (let i = 0; i < iterations; i += 1) {
        const t0 = performance.now();
        collectPopupInputRegions(fixture.popupDoc, root);
        samplesMs.push(performance.now() - t0);
      }
      const avgMs = samplesMs.reduce((a, b) => a + b, 0) / samplesMs.length;
      const maxMs = Math.max(...samplesMs);
      console.info(
        `[popup-regions-bench] elements=${totalElements} iterations=${iterations} avgMs=${avgMs.toFixed(3)} maxMs=${maxMs.toFixed(3)}`,
      );
      expect(avgMs).toBeLessThan(50);
    } finally {
      fixture.cleanup();
    }
  });

  it("tracks popup open, frame-by-frame CSS move/grow, overlap merging, close, stop on show=0, and rest on hold>0 in regions mode", () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        popupLayer: {
          mode: "child-window",
          layerUrl: "/popup.html",
          hitTestModes: ["regions"],
        },
      },
    });
    const sentRegions: Array<readonly BridgePopupRect[]> = [];
    fake.bridge.popups.setInputRegions = async ({ regions }) => {
      sentRegions.push(regions);
      return { ok: true };
    };

    const rafCtrl = createManualRafController();
    const fixture = createPopupIframeFixture();
    const backend = createChildWindowPopupBackend(fake.bridge, {
      screenDocument: document,
      openWindow: () => fixture.popupWin,
      requestAnimationFrame: rafCtrl.requestAnimationFrame,
      cancelAnimationFrame: rafCtrl.cancelAnimationFrame,
    });

    try {
      const popupRoot = backend.root.get()!;
      // Idle (hold=0, show=0): zero rAF scheduled, zero IPC sent.
      expect(rafCtrl.pendingCount()).toBe(0);
      expect(sentRegions).toEqual([]);

      // 1) Popup opens while show=1, hold=0 -> emits initial rect immediately and schedules rAF.
      const toast = fixture.popupDoc.createElement("div");
      toast.style.pointerEvents = "auto";
      setMockRect(toast, { x: 600, y: 600, width: 300, height: 60 });
      popupRoot.appendChild(toast);

      backend.syncCounts(0, 1);
      expect(sentRegions).toEqual([[{ x: 600, y: 600, width: 300, height: 60 }]]);
      expect(rafCtrl.pendingCount()).toBe(1);

      // Unchanged next frame -> must NOT emit duplicate IPC.
      rafCtrl.flushFrame(16);
      expect(sentRegions).toHaveLength(1);
      expect(rafCtrl.pendingCount()).toBe(1);

      // 2) Popup moves & grows over 2 frames with zero DOM mutations (simulates CSS transition/transform).
      setMockRect(toast, { x: 580, y: 580, width: 320, height: 70 });
      rafCtrl.flushFrame(32);
      expect(sentRegions).toHaveLength(2);
      expect(sentRegions[1]).toEqual([{ x: 580, y: 580, width: 320, height: 70 }]);

      // 3) Second overlapping popup appears -> emits single merged union rect.
      const badge = fixture.popupDoc.createElement("div");
      badge.style.pointerEvents = "auto";
      setMockRect(badge, { x: 560, y: 570, width: 40, height: 30 });
      popupRoot.appendChild(badge);
      rafCtrl.flushFrame(48);
      expect(sentRegions).toHaveLength(3);
      expect(sentRegions[2]).toEqual([{ x: 560, y: 570, width: 340, height: 80 }]);

      // 4) Second popup moves away -> emits 2 separate rects.
      setMockRect(badge, { x: 100, y: 570, width: 120, height: 40 });
      rafCtrl.flushFrame(64);
      expect(sentRegions).toHaveLength(4);
      expect(sentRegions[3]).toEqual([
        { x: 100, y: 570, width: 120, height: 40 },
        { x: 580, y: 580, width: 320, height: 70 },
      ]);

      // 5) Hold rises (show=1, hold=1) -> rAF loop MUST stop immediately and rest while held!
      backend.syncCounts(1, 1);
      expect(rafCtrl.pendingCount()).toBe(0);
      setMockRect(toast, { x: 500, y: 500, width: 200, height: 50 });
      expect(rafCtrl.flushFrame(80)).toBe(0);
      expect(sentRegions).toHaveLength(4);

      // 6) Hold drops back to 0 while show=1 (hold -> show) -> rAF resumes and emits fresh rects!
      backend.syncCounts(0, 1);
      expect(rafCtrl.pendingCount()).toBe(1);
      expect(sentRegions).toHaveLength(5);
      expect(sentRegions[4]).toEqual([
        { x: 500, y: 500, width: 200, height: 50 },
        { x: 100, y: 570, width: 120, height: 40 },
      ]);

      // 7) Both popups removed from DOM while show=1 -> next frame emits empty [].
      toast.remove();
      badge.remove();
      rafCtrl.flushFrame(96);
      expect(sentRegions).toHaveLength(6);
      expect(sentRegions[5]).toEqual([]);

      // 8) Re-add one popup, then show drops to 0 -> rAF stops immediately AND clears main with [].
      popupRoot.appendChild(toast);
      rafCtrl.flushFrame(112);
      expect(sentRegions).toHaveLength(7);
      expect(sentRegions[6]).toEqual([{ x: 500, y: 500, width: 200, height: 50 }]);

      backend.syncCounts(0, 0);
      expect(rafCtrl.pendingCount()).toBe(0);
      expect(sentRegions).toHaveLength(8);
      expect(sentRegions[7]).toEqual([]);
    } finally {
      backend.dispose();
      fixture.cleanup();
    }
  });

  it("answers point-query hits, switches active strategies via popups.hitTestConfigChanged, and rests all three when hold>0", () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        popupLayer: {
          mode: "child-window",
          layerUrl: "/popup.html",
          hitTestModes: ["point-query"],
        },
      },
    });
    const queryResults: BridgePopupHitTestResult[] = [];
    const passThroughCalls: boolean[] = [];
    const regionUpdates: Array<readonly BridgePopupRect[]> = [];
    fake.bridge.popups.hitTestResult = async (res) => {
      queryResults.push(res);
      return { ok: true };
    };
    fake.bridge.popups.setPointerPassThrough = async ({ ignore }) => {
      passThroughCalls.push(ignore);
      return { ok: true };
    };
    fake.bridge.popups.setInputRegions = async ({ regions }) => {
      regionUpdates.push(regions);
      return { ok: true };
    };

    const rafCtrl = createManualRafController();
    const fixture = createPopupIframeFixture();
    const backend = createChildWindowPopupBackend(fake.bridge, {
      screenDocument: document,
      openWindow: () => fixture.popupWin,
      requestAnimationFrame: rafCtrl.requestAnimationFrame,
      cancelAnimationFrame: rafCtrl.cancelAnimationFrame,
    });

    try {
      const popupRoot = backend.root.get()!;
      const pill = fixture.popupDoc.createElement("button");
      pill.style.pointerEvents = "auto";
      setMockRect(pill, { x: 400, y: 600, width: 160, height: 40 });
      popupRoot.appendChild(pill);
      fixture.popupDoc.elementFromPoint = vi.fn((x: number, y: number) =>
        x >= 400 && x < 560 && y >= 600 && y < 640 ? pill : popupRoot,
      );

      // Show=0: point-query rests (ignores stray queries).
      fake.emitPopupHitTestQuery({ seq: 1, x: 420, y: 610 });
      expect(queryResults).toEqual([]);

      // Show=1, hold=0 in "point-query" mode ONLY -> responds to queries; mousemove and regions stay off.
      backend.syncCounts(0, 1);
      expect(rafCtrl.pendingCount()).toBe(0);
      expect(regionUpdates).toEqual([]);

      fixture.popupDoc.dispatchEvent(new fixture.popupWin.MouseEvent("mousemove", { clientX: 420, clientY: 610 }));
      expect(passThroughCalls).toEqual([]);

      fake.emitPopupHitTestQuery({ seq: 2, x: 420, y: 610 });
      fake.emitPopupHitTestQuery({ seq: 3, x: 10, y: 10 });
      // onlyOnChange suppresses repeated false, then emits when flipping back to true.
      fake.emitPopupHitTestQuery({ seq: 4, x: 12, y: 12, onlyOnChange: true });
      fake.emitPopupHitTestQuery({ seq: 5, x: 450, y: 620, onlyOnChange: true });
      expect(queryResults).toEqual([
        { seq: 2, hit: true },
        { seq: 3, hit: false },
        { seq: 5, hit: true },
      ]);

      // Runtime switch via topic: enable all three, verify each runs while show=1 && hold=0.
      fake.emitPopupHitTestConfig(["regions", "point-query", "mousemove"]);
      expect(rafCtrl.pendingCount()).toBe(1);
      expect(regionUpdates).toEqual([[{ x: 400, y: 600, width: 160, height: 40 }]]);
      fixture.popupDoc.dispatchEvent(new fixture.popupWin.MouseEvent("mousemove", { clientX: 420, clientY: 610 }));
      expect(passThroughCalls).toEqual([false]);

      // Hold rises to 1 -> ALL THREE must rest immediately!
      backend.syncCounts(1, 1);
      expect(rafCtrl.pendingCount()).toBe(0);
      fake.emitPopupHitTestQuery({ seq: 6, x: 420, y: 610 });
      fixture.popupDoc.dispatchEvent(new fixture.popupWin.MouseEvent("mousemove", { clientX: 10, clientY: 10 }));
      expect(queryResults).toHaveLength(3);
      expect(passThroughCalls).toEqual([false]);

      // Runtime switch to [] disables all three even when hold returns to 0.
      fake.emitPopupHitTestConfig([]);
      backend.syncCounts(0, 1);
      expect(rafCtrl.pendingCount()).toBe(0);
      fake.emitPopupHitTestQuery({ seq: 7, x: 420, y: 610 });
      fixture.popupDoc.dispatchEvent(new fixture.popupWin.MouseEvent("mousemove", { clientX: 420, clientY: 610 }));
      expect(queryResults).toHaveLength(3);
      expect(passThroughCalls).toEqual([false]);
    } finally {
      backend.dispose();
      fixture.cleanup();
    }
  });

  it("waits past the transient about:blank document returned by window.open before attaching popup-layer slots", async () => {
    const fake = createMemoryDesktopBridge();
    const viewPoolBridge = {
      ...fake.bridge,
      bootstrap: {
        ...fake.bridge.bootstrap,
        popupLayer: { mode: "view-pool" as const, slots: ["primary", "guard", "toast", "rail"] as const },
      },
    };
    const blankIframes: HTMLIFrameElement[] = [];
    const committedFixtures: ReturnType<typeof createPopupIframeFixture>[] = [];
    const slotHolders = new Map<string, { document: Document; closed: boolean; close: () => void }>();

    const popups = createPopupLayerSlot(viewPoolBridge, {
      viewPoolOptions: {
        screenDocument: document,
        readyTimeoutMs: 500,
        openWindow: (url) => {
          const slot = new URL(url).searchParams.get("slot") ?? "primary";
          const blankIframe = document.createElement("iframe");
          document.body.appendChild(blankIframe);
          blankIframes.push(blankIframe);
          const blankDoc = blankIframe.contentDocument!;
          const holder = {
            document: blankDoc,
            closed: false,
            close: () => {
              holder.closed = true;
            },
          };
          slotHolders.set(slot, holder);
          return holder as unknown as Window;
        },
      },
    });

    try {
      // Synchronously after window.open, the transient about:blank document has no #fleet-popup-root
      // and must NOT be attached (otherwise Chromium's popup.html navigation orphans the portal root).
      expect(popups.slot.root.get()).toBeNull();

      // Simulate Chromium committing popup.html?slot=<id> for each pre-opened slot.
      for (const [slot, holder] of slotHolders.entries()) {
        const committed = createPopupIframeFixture();
        committedFixtures.push(committed);
        holder.document = committed.popupDoc;
        expect(slot.length).toBeGreaterThan(0);
      }

      await flushMicrotasks(40);

      const attachedRoot = popups.slot.root.get();
      expect(attachedRoot).not.toBeNull();
      expect(attachedRoot?.id).toBe(POPUP_LAYER_ROOT_ID);
      expect(attachedRoot?.getAttribute("data-popup-layer-mode")).toBe("view-pool");
      expect(attachedRoot?.getAttribute("data-popup-slot")).toBe("primary");
      expect(attachedRoot?.ownerDocument).toBe(slotHolders.get("primary")?.document);
    } finally {
      popups.dispose();
      for (const f of committedFixtures) f.cleanup();
      for (const iframe of blankIframes) iframe.remove();
    }
  });
});
