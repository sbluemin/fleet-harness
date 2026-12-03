// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  PopupLayerProvider,
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";

import { createMemoryDesktopBridge } from "../bridge-client.js";
import {
  createChildWindowPopupBackend,
  createPopupLayerSlot,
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

  it("falls back to same-document backend when window.open returns null", () => {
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

describe("Popup layer view-pool slot attachment", () => {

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
