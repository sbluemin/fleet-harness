// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeMermaidSource } from "@fleet-console/markdown/core";
import { installDiagramHydrator, releaseDiagramHydrator } from "@fleet-console/markdown/mermaid";

vi.mock("mermaid", () => ({
  default: {
    initialize: () => undefined,
    render: async () => ({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100"/></svg>',
    }),
  },
}));
import {
  CONSOLE_AREA_VW_PROPERTY,
  bindConsoleAreaElement,
  bindConsoleAreaPopupRoot,
  getConsoleAreaRect,
  getConsoleAreaWidth,
  getFixedOrigin,
  subscribeConsoleAreaResize,
} from "@fleet-console/ui/console-area";
import {
  PopupPortal,
  usePopupDismiss,
  usePopupLayerId,
  usePopupViewportFit,
} from "@fleet-console/ui/popup-layer";
import { ConfirmDialog, useSelect } from "@fleet-console/ui/react";
import { ConsoleHelpMenu } from "../core/client/src/chrome/components/command-band-system-cluster.js";
import { CommissioningOverlay } from "../core/client/src/chrome/components/commissioning-overlay.js";
import { DirectoryBrowserModal } from "../core/client/src/chrome/components/directory-browser-modal.js";
import { KeyboardShortcutsDialog } from "../core/client/src/chrome/components/keyboard-shortcuts-dialog.js";
import { ObjectiveSearch } from "../core/client/src/chrome/components/objective-search.js";
import { closeTopBackLayer } from "../core/client/src/chrome/mobile/mobile-back.js";
import { MobileChoicePopup } from "../core/client/src/chrome/mobile/mobile-choice-popup.js";
import { closeMobileChoice, openMobileChoice } from "../core/client/src/chrome/mobile/mobile-choice-store.js";
import { markOpenedWithoutKeyboard } from "../core/client/src/chrome/mobile/mobile-input-modality.js";
import { MobileMenu } from "../core/client/src/chrome/mobile/mobile-menu.js";
import { MobileSheet } from "../core/client/src/chrome/mobile/mobile-sheet.js";
import { MobileSheetHost } from "../core/client/src/chrome/mobile/mobile-sheet-host.js";
import { closeMobileSheets, getMobileSheetStack, pushMobileSheet } from "../core/client/src/chrome/mobile/mobile-store.js";
import { ToolbarTipLayer } from "../core/client/src/chrome/toolbar/toolbar-tip.js";
import { useConsoleState } from "../core/client/src/hooks/use-store.js";
import { dismissPopupsForStopOverlay } from "../core/client/src/integration/modal-open-marker.js";
import { ScreenPopupLayerProvider } from "../core/client/src/integration/screen-popup-layer.js";
import {
  closeObjectiveSearch,
  closeOnboarding,
  getState as getConsoleState,
  openObjectiveSearch,
  openOnboarding,
} from "../core/client/src/integration/store.js";
import { bindViewModeLayoutPolicy } from "../core/client/src/integration/view-mode-store.js";
import {
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { createLayoutPolicyStore } from "../core/client/src/runtime/layout-policy.js";
import { ScreenRuntimeProvider } from "../core/client/src/runtime/screen-context.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { bindActiveServerController, createActiveServerController } from "../core/client/src/runtime/server-bucket.js";
import { createServerStoreRegistry } from "../core/client/src/runtime/server-store.js";
import { MobileCoordinateSheet } from "../features/execution/client/agent/chat/mobile-coordinate-sheet.js";
import { AddHostDialog } from "../features/remote-access/client/add-host-dialog.js";
import { PairDeviceDialog } from "../features/remote-access/client/pair-device-dialog.js";
import { failGlobalSettingsLoad } from "../features/settings/client/global-settings-store.js";
import { WhatsNewModal } from "../features/updates/client/whatsnew-modal.js";
import { MobileContextRail } from "../features/workspace/client/conversation/context-rail/mobile.js";
import { registerContextRailProvider } from "../features/workspace/client/conversation/context-rail/registry.js";
import {
  getSideBarState,
  setSideBarWidth,
  subscribeSideBarState,
} from "../features/workspace/client/sidebar/objective-records-side-bar-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MockResizeObserverInstance {
  readonly callback: ResizeObserverCallback;
  readonly observed: Array<{ readonly target: Element; readonly options?: ResizeObserverOptions | undefined }>;
  disconnected: boolean;
}

function installMockResizeObserver() {
  const instances: MockResizeObserverInstance[] = [];
  class MockResizeObserver {
    readonly callback: ResizeObserverCallback;
    readonly observed: Array<{ readonly target: Element; readonly options?: ResizeObserverOptions | undefined }> = [];
    disconnected = false;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      instances.push(this);
    }
    observe(target: Element, options?: ResizeObserverOptions): void {
      this.observed.push({ target, options });
    }
    unobserve(): void {}
    disconnect(): void {
      this.disconnected = true;
    }
  }
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
  return {
    instances,
    trigger(target: Element, borderWidth: number, borderHeight: number, contentWidth = borderWidth) {
      const entry = {
        target,
        borderBoxSize: [{ inlineSize: borderWidth, blockSize: borderHeight }],
        contentBoxSize: [{ inlineSize: contentWidth, blockSize: borderHeight }],
        contentRect: {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: contentWidth,
          bottom: borderHeight,
          width: contentWidth,
          height: borderHeight,
          toJSON: () => ({}),
        },
        devicePixelContentBoxSize: [],
      } as unknown as ResizeObserverEntry;
      for (const inst of instances) {
        if (!inst.disconnected) {
          inst.callback([entry], inst as unknown as ResizeObserver);
        }
      }
    },
  };
}

describe("Console Area foundation (contract v0.42 6.3 rule 1)", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.unstubAllGlobals();
  });

  it("shares one border-box ResizeObserver, writes --console-vw immediately before paint, and ignores safe-area content padding", () => {
    const ro = installMockResizeObserver();
    const area = document.createElement("div");
    area.className = "console-area";
    document.body.appendChild(area);
    cleanups.push(() => area.remove());

    let currentWidth = 1440;
    let currentHeight = 900;
    vi.spyOn(area, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, currentWidth, currentHeight),
    );

    const listenerA = vi.fn();
    const listenerB = vi.fn();
    cleanups.push(subscribeConsoleAreaResize(listenerA));
    cleanups.push(subscribeConsoleAreaResize(listenerB));

    const unbind = bindConsoleAreaElement(area);
    cleanups.push(unbind);

    // 1) Synchronous measurement before first paint writes --console-vw = width / 100
    expect(area.style.getPropertyValue(CONSOLE_AREA_VW_PROPERTY)).toBe("14.4px");
    expect(getConsoleAreaWidth()).toBe(1440);
    expect(ro.instances).toHaveLength(1);
    expect(ro.instances[0]!.observed).toEqual([{ target: area, options: { box: "border-box" } }]);

    // 2) Simulated notched mobile landscape: borderBoxSize = 844, contentRect = 750 (94px safe-area padding)
    //    Must use border-box width (844 -> 8.44px), NOT content-box width (750 -> 7.5px)!
    currentWidth = 844;
    currentHeight = 390;
    ro.trigger(area, 844, 390, 750);

    expect(area.style.getPropertyValue(CONSOLE_AREA_VW_PROPERTY)).toBe("8.44px");
    expect(getConsoleAreaRect()).toEqual({ left: 0, top: 0, right: 844, bottom: 390, width: 844, height: 390 });
    expect(listenerA).toHaveBeenCalledWith({ left: 0, top: 0, right: 844, bottom: 390, width: 844, height: 390 });
    expect(listenerB).toHaveBeenCalledWith({ left: 0, top: 0, right: 844, bottom: 390, width: 844, height: 390 });

    // 3) Unbinding disconnects observer and removes inline --console-vw (falling back to :root 1vw)
    unbind();
    expect(ro.instances[0]!.disconnected).toBe(true);
    expect(area.style.getPropertyValue(CONSOLE_AREA_VW_PROPERTY)).toBe("");
  });

  it("gives the fixed-position origin: the area's top-left inside the area, the window outside it", () => {
    installMockResizeObserver();
    const area = document.createElement("div");
    area.className = "console-area";
    const inside = document.createElement("div");
    area.appendChild(inside);
    const outside = document.createElement("div");
    document.body.append(area, outside);
    cleanups.push(() => { area.remove(); outside.remove(); });
    vi.spyOn(area, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 38, 880, 862));

    // Before the area is bound every element is placed against the window.
    expect(getFixedOrigin(inside)).toEqual({ x: 0, y: 0 });

    cleanups.push(bindConsoleAreaElement(area));
    expect(getFixedOrigin(inside)).toEqual({ x: 0, y: 38 });
    expect(getFixedOrigin(area)).toEqual({ x: 0, y: 38 });
    expect(getFixedOrigin(outside)).toEqual({ x: 0, y: 0 });
    expect(getFixedOrigin(null)).toEqual({ x: 0, y: 0 });
  });

  it("clamps usePopupViewportFit, dismissOnResize, and Select inside console-area width and renders popups inside console-area-popup-root without triggering inert", () => {
    const ro = installMockResizeObserver();
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);

    const screenRoot = document.createElement("div");
    document.body.appendChild(screenRoot);
    cleanups.push(() => screenRoot.remove());

    const area = document.createElement("div");
    area.className = "console-area";
    const shell = document.createElement("div");
    shell.className = "console-shell";
    const popupRoot = document.createElement("div");
    popupRoot.className = "console-area-popup-root";
    area.append(shell, popupRoot);
    screenRoot.appendChild(area);

    let areaWidth = 800;
    vi.spyOn(area, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, areaWidth, 900));
    cleanups.push(bindConsoleAreaElement(area));
    cleanups.push(bindConsoleAreaPopupRoot(popupRoot));

    const dismissed = vi.fn();

    function TestHarness() {
      const surfaceRef = useRef<HTMLDivElement | null>(null);
      usePopupViewportFit(surfaceRef, true, 8);
      usePopupDismiss({ open: true, surfaceRef, onDismiss: dismissed, dismissOnResize: true });
      const select = useSelect({
        value: "a",
        onChange: () => undefined,
        options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }],
      });
      return (
        <>
          <PopupPortal mode="modal" blocking>
            <div ref={surfaceRef} data-testid="clamped-popup" role="dialog" aria-modal="true">
              <button type="button" data-testid="popup-close">Close</button>
            </div>
          </PopupPortal>
          <div {...select.rootProps}>
            <button {...select.triggerProps}>Alpha</button>
            <PopupPortal open={select.isOpen} mode="modal">
              <ul {...select.listboxProps} />
            </PopupPortal>
          </div>
        </>
      );
    }

    const fake = createFakeScreenSlots({ connections: [], popupRoot: document.body });
    const storage = createScreenStorage({ backend: fake.storage, coalesceMs: 0 });
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage });
    const layout = createLayoutPolicyStore(fake.slots.shell.layout);
    cleanups.push(() => {
      layout.dispose();
      servers.disposeAll();
      storage.dispose();
    });

    const reactRoot: Root = createRoot(shell);
    cleanups.push(() => { act(() => { reactRoot.unmount(); }); });

    act(() => {
      reactRoot.render(
        <ScreenRuntimeProvider value={{ slots: fake.slots, storage, servers, layout }}>
          <ScreenPopupLayerProvider screenRoot={screenRoot}>
            <TestHarness />
          </ScreenPopupLayerProvider>
        </ScreenRuntimeProvider>,
      );
    });

    // 1) Popup rendered inside .console-area > .console-area-popup-root (sibling of .console-shell!)
    //    and NEVER acquires hold()/show() on the separate overlay PopupLayerSlot (contract v0.42 6.3 rule 1).
    const clampedPopup = popupRoot.querySelector<HTMLDivElement>('[data-testid="clamped-popup"]')!;
    expect(clampedPopup).not.toBeNull();
    expect(area.contains(clampedPopup)).toBe(true);
    expect(shell.contains(clampedPopup)).toBe(false);
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(0);

    // 2) Setting .console-shell.inert = true (as modals do) does NOT trap the popup in inert!
    shell.inert = true;
    expect(clampedPopup.closest("[inert]")).toBeNull();
    shell.inert = false;

    // 3) Mock popup overflowing past console-area right edge (800px), well inside window.innerWidth (1440px).
    vi.spyOn(clampedPopup, "getBoundingClientRect").mockReturnValue(new DOMRect(700, 100, 200, 120));
    areaWidth = 760;
    act(() => { ro.trigger(area, 760, 900); });
    // Right edge 900 > 760 - 8 (752) -> shifted left by -148px!
    expect(clampedPopup.style.translate).toBe("-148px 0px");
    expect(dismissed).toHaveBeenCalledWith("resize", undefined);

    // 4) Select dropdown clamps inside console-area width (760px), not window.innerWidth (1440px).
    const selectTrigger = shell.querySelector<HTMLButtonElement>(".fc-select__trigger")!;
    vi.spyOn(selectTrigger, "getBoundingClientRect").mockReturnValue(new DOMRect(660, 100, 140, 32));
    act(() => { selectTrigger.click(); });
    const listbox = popupRoot.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(listbox).not.toBeNull();
    // 760 - 140 - 8 = 612px (clamped inside 760px console-area, not left: 660px!)
    expect(listbox.style.left).toBe("612px");
  });

  it("drives sidebar compact collapse, max width, and titlebar-leading compactWidth from Console Area width and TitleBar attributes", async () => {
    const ro = installMockResizeObserver();
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);

    const area = document.createElement("div");
    area.className = "console-area";
    document.body.appendChild(area);
    cleanups.push(() => area.remove());

    let areaWidth = 1100;
    vi.spyOn(area, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, areaWidth, 900));
    cleanups.push(bindConsoleAreaElement(area));

    const prevWidth = getSideBarState().width;
    cleanups.push(() => {
      delete document.documentElement.dataset.titlebarLeading;
      document.documentElement.style.removeProperty("--titlebar-leading-width");
      setSideBarWidth(prevWidth);
    });

    const listener = vi.fn();
    cleanups.push(subscribeSideBarState(listener));

    // Wide console-area (1100px): expanded, max width = 1100 - 480 = 620px (not 1440 - 480 = 960px)
    expect(getSideBarState().viewportCompact).toBe(false);
    expect(getSideBarState().compact).toBe(false);
    setSideBarWidth(900);
    expect(getSideBarState().width).toBe(620);

    // Opening browser column narrows console-area to 760px while window.innerWidth stays 1440px
    areaWidth = 760;
    ro.trigger(area, 760, 900);
    expect(getSideBarState().viewportCompact).toBe(true);
    expect(getSideBarState().compact).toBe(true);
    expect(listener).toHaveBeenCalled();

    // Closing browser column widens console-area back to 1100px -> expands again
    areaWidth = 1100;
    ro.trigger(area, 1100, 900);
    expect(getSideBarState().viewportCompact).toBe(false);
    expect(getSideBarState().compact).toBe(false);

    // TitleBar leading cutout drives compactWidth via slot CSS custom properties
    expect(getSideBarState().compactWidth).toBe(72);
    document.documentElement.dataset.titlebarLeading = "true";
    document.documentElement.style.setProperty("--titlebar-leading-width", "92px");
    await Promise.resolve();
    expect(getSideBarState().compactWidth).toBe(92);
  });

  const mountConsoleAreaHost = (renderBody: () => ReactNode) => {
    const screenRoot = document.createElement("div");
    document.body.appendChild(screenRoot);

    const area = document.createElement("div");
    area.className = "console-area";
    const shell = document.createElement("div");
    shell.className = "console-shell";
    const popupRoot = document.createElement("div");
    popupRoot.className = "console-area-popup-root";
    area.append(shell, popupRoot);
    screenRoot.appendChild(area);

    const unbindArea = bindConsoleAreaElement(area);
    const unbindPopupRoot = bindConsoleAreaPopupRoot(popupRoot);

    const conn = createFakeServerConnection({
      id: "srv-modal-popup",
      kind: "home",
      status: "open",
      onRequest: () => Response.json({ links: [], devices: [] }),
    });
    const fake = createFakeScreenSlots({ connections: [conn], home: conn, popupRoot: document.body });
    const storage = createScreenStorage({ backend: fake.storage, coalesceMs: 0 });
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage });
    const activeServerController = createActiveServerController(servers);
    const layout = createLayoutPolicyStore(fake.slots.shell.layout);
    const unbindSlots = bindScreenSlotsForTest(fake.slots);
    const unbindStorage = bindScreenStorageForTest(storage);
    const unbindActiveServer = bindActiveServerController(activeServerController);

    const reactRoot: Root = createRoot(shell);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      act(() => { reactRoot.unmount(); });
      unbindActiveServer();
      unbindStorage();
      unbindSlots();
      layout.dispose();
      activeServerController.dispose();
      servers.disposeAll();
      storage.dispose();
      unbindPopupRoot();
      unbindArea();
      screenRoot.remove();
    };
    cleanups.push(dispose);

    act(() => {
      reactRoot.render(
        <ScreenRuntimeProvider value={{ slots: fake.slots, storage, servers, layout }}>
          <ScreenPopupLayerProvider screenRoot={screenRoot}>
            {renderBody()}
          </ScreenPopupLayerProvider>
        </ScreenRuntimeProvider>,
      );
    });

    return { area, shell, popupRoot, fake, dispose };
  };

  it("renders KeyboardShortcutsDialog, DirectoryBrowserModal, AddHostDialog, and PairDeviceDialog inside console-area-popup-root with LIFO Escape, scrim dismiss, focus trap, and dismissAllLayers", async () => {
    const prevScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => undefined;
    cleanups.push(() => { Element.prototype.scrollIntoView = prevScrollIntoView; });

    const fireEscape = () => {
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
    };
    const fireTab = (shiftKey = false) => {
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }));
      });
    };
    const firePointerDown = (target: EventTarget) => {
      act(() => {
        target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      });
    };

    function OuterModal({ open, onClose, children }: { readonly open: boolean; readonly onClose: () => void; readonly children?: ReactNode }) {
      const layerId = usePopupLayerId();
      const surfaceRef = useRef<HTMLDivElement>(null);
      usePopupDismiss({ open, layerId, surfaceRef, outsidePolicy: "topmost", onDismiss: onClose });
      if (!open) return null;
      return (
        <PopupPortal open layerId={layerId} mode="modal" blocking>
          <div className="test-outer-scrim">
            <div ref={surfaceRef} className="test-outer-modal" role="dialog" aria-modal="true">
              {children}
            </div>
          </div>
        </PopupPortal>
      );
    }

    function ChildMenu({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
      const layerId = usePopupLayerId();
      const menuRef = useRef<HTMLDivElement>(null);
      usePopupDismiss({ open, layerId, surfaceRef: menuRef, outsidePolicy: "topmost", onDismiss: onClose });
      if (!open) return null;
      return (
        <PopupPortal open layerId={layerId} mode="modal">
          <div ref={menuRef} className="test-child-menu" role="menu">
            <button type="button" role="menuitem">Action</button>
          </div>
        </PopupPortal>
      );
    }

    // 1. KeyboardShortcutsDialog: inside console-area-popup-root, 1-Esc, stacked LIFO Esc, Tab trap, scrim, dismissAllLayers
    let openShortcuts!: (childOpen?: boolean) => void;
    function ShortcutsHarness() {
      const openerRef = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      const [childOpen, setChildOpen] = useState(false);
      openShortcuts = (withChild = false) => {
        openerRef.current?.focus();
        setOpen(true);
        setChildOpen(withChild);
      };
      return (
        <>
          <button ref={openerRef} type="button" data-testid="shortcuts-opener">Open Shortcuts</button>
          {open ? <KeyboardShortcutsDialog onClose={() => setOpen(false)} /> : null}
          <ChildMenu open={childOpen} onClose={() => setChildOpen(false)} />
        </>
      );
    }
    const shortcutsHost = mountConsoleAreaHost(() => <ShortcutsHarness />);
    act(() => { openShortcuts(false); });
    const shortcutsDialog = shortcutsHost.popupRoot.querySelector<HTMLElement>(".keyboard-shortcuts-dialog");
    expect(shortcutsDialog).not.toBeNull();
    expect(shortcutsHost.area.contains(shortcutsDialog!)).toBe(true);
    expect(shortcutsHost.shell.contains(shortcutsDialog!)).toBe(false);
    expect(shortcutsHost.fake.popups.getHoldCount()).toBe(0);
    // Tab traps focus inside KeyboardShortcutsDialog
    fireTab(false);
    expect(shortcutsDialog!.contains(document.activeElement)).toBe(true);
    // Open one -> Escape once closes & restores focus to opener
    fireEscape();
    expect(shortcutsHost.popupRoot.querySelector(".keyboard-shortcuts-dialog")).toBeNull();
    expect(document.activeElement).toBe(shortcutsHost.shell.querySelector('[data-testid="shortcuts-opener"]'));
    // Open two stacked -> Escape twice closes topmost first (LIFO)
    act(() => { openShortcuts(true); });
    expect(shortcutsHost.popupRoot.querySelector(".keyboard-shortcuts-dialog")).not.toBeNull();
    expect(shortcutsHost.popupRoot.querySelector(".test-child-menu")).not.toBeNull();
    fireEscape();
    expect(shortcutsHost.popupRoot.querySelector(".test-child-menu")).toBeNull();
    expect(shortcutsHost.popupRoot.querySelector(".keyboard-shortcuts-dialog")).not.toBeNull();
    fireEscape();
    expect(shortcutsHost.popupRoot.querySelector(".keyboard-shortcuts-dialog")).toBeNull();
    // Scrim click closes & dismissAllLayers closes
    act(() => { openShortcuts(false); });
    firePointerDown(shortcutsHost.popupRoot.querySelector(".keyboard-shortcuts-scrim")!);
    expect(shortcutsHost.popupRoot.querySelector(".keyboard-shortcuts-dialog")).toBeNull();
    act(() => { openShortcuts(false); });
    act(() => { dismissPopupsForStopOverlay(); });
    expect(shortcutsHost.popupRoot.querySelector(".keyboard-shortcuts-dialog")).toBeNull();
    shortcutsHost.dispose();

    // 2. DirectoryBrowserModal: inside console-area-popup-root, filter-first Esc, stacked LIFO Esc, Tab trap, scrim, dismissAllLayers
    let openDirBrowser!: (childOpen?: boolean) => void;
    const listFoldersMock = vi.fn(async () => ({
      path: "/Users/test",
      parentPath: "/Users",
      roots: ["/"],
      entries: [{ name: "alpha", path: "/Users/test/alpha", kind: "dir" as const, accessible: true }],
    }));
    function DirBrowserHarness() {
      const openerRef = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      const [childOpen, setChildOpen] = useState(false);
      openDirBrowser = (withChild = false) => {
        openerRef.current?.focus();
        setOpen(true);
        setChildOpen(withChild);
      };
      return (
        <>
          <button ref={openerRef} type="button" data-testid="dir-opener">Browse</button>
          <DirectoryBrowserModal
            open={open}
            onCancel={() => setOpen(false)}
            onConfirm={() => setOpen(false)}
            listFolders={listFoldersMock}
          />
          <ChildMenu open={childOpen} onClose={() => setChildOpen(false)} />
        </>
      );
    }
    const dirHost = mountConsoleAreaHost(() => <DirBrowserHarness />);
    await act(async () => {
      openDirBrowser(false);
      await Promise.resolve();
    });
    const dirCard = dirHost.popupRoot.querySelector<HTMLElement>(".directory-browser-card");
    expect(dirCard).not.toBeNull();
    expect(dirHost.area.contains(dirCard!)).toBe(true);
    expect(dirHost.shell.contains(dirCard!)).toBe(false);
    expect(dirHost.fake.popups.getHoldCount()).toBe(0);
    // Tab traps focus inside DirectoryBrowserModal
    fireTab(false);
    expect(dirCard!.contains(document.activeElement)).toBe(true);
    // Open one -> Escape once closes (empty filter)
    fireEscape();
    expect(dirHost.popupRoot.querySelector(".directory-browser-card")).toBeNull();
    expect(document.activeElement).toBe(dirHost.shell.querySelector('[data-testid="dir-opener"]'));
    // Stacked menu above DirectoryBrowserModal + non-empty filter: Esc #1 menu, Esc #2 filter, Esc #3 modal
    await act(async () => {
      openDirBrowser(true);
      await Promise.resolve();
    });
    const filterInput = dirHost.popupRoot.querySelector<HTMLInputElement>(".directory-browser-filter-input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filterInput, "alp");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    fireEscape();
    expect(dirHost.popupRoot.querySelector(".test-child-menu")).toBeNull();
    expect(dirHost.popupRoot.querySelector(".directory-browser-card")).not.toBeNull();
    expect(filterInput.value).toBe("alp");
    fireEscape();
    expect(filterInput.value).toBe("");
    expect(dirHost.popupRoot.querySelector(".directory-browser-card")).not.toBeNull();
    fireEscape();
    expect(dirHost.popupRoot.querySelector(".directory-browser-card")).toBeNull();
    // dismissAllLayers closes even when filter has text; scrim pointerdown closes
    await act(async () => {
      openDirBrowser(false);
      await Promise.resolve();
    });
    const filterInput2 = dirHost.popupRoot.querySelector<HTMLInputElement>(".directory-browser-filter-input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filterInput2, "stay");
      filterInput2.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => { dismissPopupsForStopOverlay(); });
    expect(dirHost.popupRoot.querySelector(".directory-browser-card")).toBeNull();
    await act(async () => {
      openDirBrowser(false);
      await Promise.resolve();
    });
    firePointerDown(dirHost.popupRoot.querySelector(".directory-browser-scrim")!);
    expect(dirHost.popupRoot.querySelector(".directory-browser-card")).toBeNull();
    dirHost.dispose();

    // 3. AddHostDialog: inside console-area-popup-root, 1-Esc + focus restore after inert unlock, stacked over outer Settings-like modal (LIFO Esc & scrim), Tab trap, dismissAllLayers
    let openAddHost!: (withOuter?: boolean) => void;
    function AddHostHarness() {
      const openerRef = useRef<HTMLButtonElement>(null);
      const [outerOpen, setOuterOpen] = useState(false);
      const [addOpen, setAddOpen] = useState(false);
      openAddHost = (withOuter = false) => {
        openerRef.current?.focus();
        setOuterOpen(withOuter);
        setAddOpen(true);
      };
      return (
        <>
          <button ref={openerRef} type="button" data-testid="add-host-opener">Add Console</button>
          {outerOpen ? (
            <OuterModal open={outerOpen} onClose={() => setOuterOpen(false)}>
              {addOpen ? <AddHostDialog openerRef={openerRef} onClose={() => setAddOpen(false)} /> : null}
            </OuterModal>
          ) : (
            addOpen ? <AddHostDialog openerRef={openerRef} onClose={() => setAddOpen(false)} /> : null
          )}
        </>
      );
    }
    const addHost = mountConsoleAreaHost(() => <AddHostHarness />);
    act(() => { openAddHost(false); });
    const addCard = addHost.popupRoot.querySelector<HTMLElement>(".add-host-card");
    expect(addCard).not.toBeNull();
    expect(addHost.area.contains(addCard!)).toBe(true);
    expect(addHost.shell.contains(addCard!)).toBe(false);
    expect(addHost.fake.popups.getHoldCount()).toBe(0);
    expect(addHost.shell.inert).toBe(true);
    // Tab traps inside AddHostDialog even if focus falls outside
    (document.body as HTMLElement).focus();
    fireTab(false);
    expect(addCard!.contains(document.activeElement)).toBe(true);
    // Open one -> Esc once closes, unlocks inert BEFORE restoring focus to opener
    fireEscape();
    expect(addHost.popupRoot.querySelector(".add-host-card")).toBeNull();
    expect(addHost.shell.inert).toBe(false);
    expect(document.activeElement).toBe(addHost.shell.querySelector('[data-testid="add-host-opener"]'));
    // Stacked (Settings modal -> AddHostDialog): Esc #1 closes only AddHostDialog, Esc #2 closes outer modal
    act(() => { openAddHost(true); });
    expect(addHost.popupRoot.querySelector(".test-outer-modal")).not.toBeNull();
    expect(addHost.popupRoot.querySelector(".add-host-card")).not.toBeNull();
    fireEscape();
    expect(addHost.popupRoot.querySelector(".add-host-card")).toBeNull();
    expect(addHost.popupRoot.querySelector(".test-outer-modal")).not.toBeNull();
    fireEscape();
    expect(addHost.popupRoot.querySelector(".test-outer-modal")).toBeNull();
    // Stacked scrim click closes only AddHostDialog, leaving outer modal open; dismissAllLayers closes both
    act(() => { openAddHost(true); });
    firePointerDown(addHost.popupRoot.querySelector(".add-host-scrim")!);
    expect(addHost.popupRoot.querySelector(".add-host-card")).toBeNull();
    expect(addHost.popupRoot.querySelector(".test-outer-modal")).not.toBeNull();
    act(() => { openAddHost(true); });
    act(() => { dismissPopupsForStopOverlay(); });
    expect(addHost.popupRoot.querySelector(".add-host-card")).toBeNull();
    expect(addHost.popupRoot.querySelector(".test-outer-modal")).toBeNull();
    addHost.dispose();

    // 4. PairDeviceDialog: inside console-area-popup-root, 1-Esc + focus restore, stacked over outer modal (LIFO Esc & scrim), Tab trap, dismissAllLayers
    let openPair!: (withOuter?: boolean) => void;
    const sampleLink = {
      id: "link-1",
      link: "https://example.invalid/join#token",
      fingerprint: "fp-test-1234",
      access: "full" as const,
      createdAt: Date.now(),
      expiresAt: Date.now() + 10 * 60_000,
    };
    function PairHarness() {
      const openerRef = useRef<HTMLButtonElement>(null);
      const [outerOpen, setOuterOpen] = useState(false);
      const [pairOpen, setPairOpen] = useState(false);
      openPair = (withOuter = false) => {
        openerRef.current?.focus();
        setOuterOpen(withOuter);
        setPairOpen(true);
      };
      return (
        <>
          <button ref={openerRef} type="button" data-testid="pair-opener">Pair Device</button>
          {outerOpen ? (
            <OuterModal open={outerOpen} onClose={() => setOuterOpen(false)}>
              {pairOpen ? <PairDeviceDialog link={sampleLink} openerRef={openerRef} onClose={() => setPairOpen(false)} /> : null}
            </OuterModal>
          ) : (
            pairOpen ? <PairDeviceDialog link={sampleLink} openerRef={openerRef} onClose={() => setPairOpen(false)} /> : null
          )}
        </>
      );
    }
    const pairHost = mountConsoleAreaHost(() => <PairHarness />);
    act(() => { openPair(false); });
    const pairCard = pairHost.popupRoot.querySelector<HTMLElement>(".pair-card");
    expect(pairCard).not.toBeNull();
    expect(pairHost.area.contains(pairCard!)).toBe(true);
    expect(pairHost.shell.contains(pairCard!)).toBe(false);
    expect(pairHost.fake.popups.getHoldCount()).toBe(0);
    fireTab(false);
    expect(pairCard!.contains(document.activeElement)).toBe(true);
    // Open one -> Esc once closes and restores focus to opener
    fireEscape();
    expect(pairHost.popupRoot.querySelector(".pair-card")).toBeNull();
    expect(pairHost.shell.inert).toBe(false);
    expect(document.activeElement).toBe(pairHost.shell.querySelector('[data-testid="pair-opener"]'));
    // Stacked (Settings modal -> PairDeviceDialog): Esc #1 closes PairDeviceDialog, Esc #2 closes outer modal
    act(() => { openPair(true); });
    fireEscape();
    expect(pairHost.popupRoot.querySelector(".pair-card")).toBeNull();
    expect(pairHost.popupRoot.querySelector(".test-outer-modal")).not.toBeNull();
    fireEscape();
    expect(pairHost.popupRoot.querySelector(".test-outer-modal")).toBeNull();
    // Scrim click closes only PairDeviceDialog; dismissAllLayers closes both
    act(() => { openPair(true); });
    firePointerDown(pairHost.popupRoot.querySelector(".pair-scrim")!);
    expect(pairHost.popupRoot.querySelector(".pair-card")).toBeNull();
    expect(pairHost.popupRoot.querySelector(".test-outer-modal")).not.toBeNull();
    act(() => { openPair(true); });
    act(() => { dismissPopupsForStopOverlay(); });
    expect(pairHost.popupRoot.querySelector(".pair-card")).toBeNull();
    expect(pairHost.popupRoot.querySelector(".test-outer-modal")).toBeNull();
    pairHost.dispose();
  });

  it("renders MobileSheet inside console-area-popup-root with 220ms Esc/scrim exit, immediate dismissAllLayers, LIFO stacking, mobile back, and outer-portal-free callers", () => {
    vi.useFakeTimers();
    cleanups.push(() => {
      closeMobileSheets();
      vi.useRealTimers();
    });
    const restoreViewMode = bindViewModeLayoutPolicy("compact");
    cleanups.push(restoreViewMode);

    const fireEscape = () => {
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
    };
    const firePointerDown = (target: EventTarget) => {
      act(() => {
        target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      });
    };

    function ChildMenu({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
      const layerId = usePopupLayerId();
      const menuRef = useRef<HTMLDivElement | null>(null);
      usePopupDismiss({ open, layerId, surfaceRef: menuRef, outsidePolicy: "topmost", onDismiss: onClose });
      if (!open) return null;
      return (
        <PopupPortal open layerId={layerId} mode="modal">
          <div ref={menuRef} className="test-sheet-child" role="menu">
            <button type="button">Choice</button>
          </div>
        </PopupPortal>
      );
    }

    // 1. MobileSheet core contract: portal into console-area-popup-root, 220ms Esc/scrim exit, immediate dismissAllLayers, dismissible/scrimDismissible, LIFO with child popup
    const onClose = vi.fn();
    let setSheetState!: (next: { open: boolean; dismissible?: boolean; scrimDismissible?: boolean; childOpen?: boolean }) => void;
    function SheetHarness() {
      const [cfg, setCfg] = useState<{ open: boolean; dismissible?: boolean; scrimDismissible?: boolean; childOpen?: boolean }>({ open: false });
      setSheetState = setCfg;
      return cfg.open ? (
        <MobileSheet
          title="Sample Sheet"
          dismissible={cfg.dismissible}
          scrimDismissible={cfg.scrimDismissible}
          onClose={() => {
            onClose();
            setCfg((prev) => ({ ...prev, open: false, childOpen: false }));
          }}
        >
          <button type="button">Action</button>
          <ChildMenu open={cfg.childOpen === true} onClose={() => setCfg((prev) => ({ ...prev, childOpen: false }))} />
        </MobileSheet>
      ) : null;
    }

    const sheetHost = mountConsoleAreaHost(() => <SheetHarness />);
    act(() => { setSheetState({ open: true }); });
    const sheetEl = sheetHost.popupRoot.querySelector<HTMLElement>(".mobile-sheet");
    expect(sheetEl).not.toBeNull();
    expect(sheetHost.area.contains(sheetEl!)).toBe(true);
    expect(sheetHost.shell.contains(sheetEl!)).toBe(false);
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
    expect(sheetHost.fake.popups.getHoldCount()).toBe(0);

    // Esc triggers 220ms exit animation before calling onClose (and second Esc during animation does not double-close)
    fireEscape();
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
    expect(onClose).toHaveBeenCalledTimes(0);
    fireEscape();
    act(() => { vi.advanceTimersByTime(219); });
    expect(onClose).toHaveBeenCalledTimes(0);
    act(() => { vi.advanceTimersByTime(1); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet")).toBeNull();

    // Scrim pointerdown triggers 220ms exit animation
    act(() => { setSheetState({ open: true }); });
    firePointerDown(sheetHost.popupRoot.querySelector(".mobile-sheet-scrim")!);
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(220); });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet")).toBeNull();

    // dismissAllLayers closes IMMEDIATELY (0ms) and cancels any pending 220ms exit timer, even when dismissible=false
    act(() => { setSheetState({ open: true, dismissible: false }); });
    fireEscape();
    firePointerDown(sheetHost.popupRoot.querySelector(".mobile-sheet-scrim")!);
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
    act(() => { dismissPopupsForStopOverlay(); });
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet")).toBeNull();
    // Cancelling a started 220ms animation via dismissAllLayers never fires a stale timer 220ms later
    act(() => { setSheetState({ open: true }); });
    fireEscape();
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
    act(() => { dismissPopupsForStopOverlay(); });
    expect(onClose).toHaveBeenCalledTimes(4);
    act(() => { vi.advanceTimersByTime(300); });
    expect(onClose).toHaveBeenCalledTimes(4);

    // scrimDismissible=false blocks scrim pointerdown while Escape still starts 220ms exit
    act(() => { setSheetState({ open: true, scrimDismissible: false }); });
    firePointerDown(sheetHost.popupRoot.querySelector(".mobile-sheet-scrim")!);
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();
    fireEscape();
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(220); });
    expect(onClose).toHaveBeenCalledTimes(5);

    // Stacked MobileSheet + child popup: Esc #1 closes only child, Esc #2 starts MobileSheet exit
    act(() => { setSheetState({ open: true, childOpen: true }); });
    expect(sheetHost.popupRoot.querySelector(".test-sheet-child")).not.toBeNull();
    fireEscape();
    expect(sheetHost.popupRoot.querySelector(".test-sheet-child")).toBeNull();
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();
    fireEscape();
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(220); });
    expect(sheetHost.popupRoot.querySelector(".mobile-sheet")).toBeNull();
    sheetHost.dispose();

    // 2. MobileSheetHost + mobile back (pushBackLayer & overlay history popstate) pops exactly ONE sheet per back press
    const baseState = getConsoleState();
    const hostApp = mountConsoleAreaHost(() => <MobileSheetHost state={baseState} />);
    act(() => {
      pushMobileSheet({ kind: "custom", render: (close) => <MobileSheet title="First Sheet" onClose={close}><p>One</p></MobileSheet> });
      pushMobileSheet({ kind: "custom", render: (close) => <MobileSheet title="Second Sheet" onClose={close}><p>Two</p></MobileSheet> });
      pushMobileSheet({ kind: "custom", render: (close) => <MobileSheet title="Third Sheet" onClose={close}><p>Three</p></MobileSheet> });
    });
    expect(getMobileSheetStack()).toHaveLength(3);
    expect(hostApp.popupRoot.querySelector(".mobile-sheet-title")?.textContent).toContain("Third Sheet");
    // Hardware/gesture back (`pushBackLayer`) pops only top sheet
    act(() => { expect(closeTopBackLayer()).toBe(true); });
    expect(getMobileSheetStack()).toHaveLength(2);
    expect(hostApp.popupRoot.querySelector(".mobile-sheet-title")?.textContent).toContain("Second Sheet");
    // Browser overlay-history back (`popstate` after overlay entry leaves top) pops only one sheet and re-arms history for remaining sheet
    expect((window.history.state as { fleetMobileOverlay?: number } | null)?.fleetMobileOverlay).toBeTypeOf("number");
    act(() => {
      window.history.replaceState({}, "");
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(getMobileSheetStack()).toHaveLength(1);
    expect(hostApp.popupRoot.querySelector(".mobile-sheet-title")?.textContent).toContain("First Sheet");
    expect((window.history.state as { fleetMobileOverlay?: number } | null)?.fleetMobileOverlay).toBeTypeOf("number");
    act(() => { expect(closeTopBackLayer()).toBe(true); });
    expect(getMobileSheetStack()).toHaveLength(0);
    expect(hostApp.popupRoot.querySelector(".mobile-sheet")).toBeNull();
    hostApp.dispose();

    // 3. WhatsNewModal (mobile), MobileCoordinateSheet, and MobileContextRail portal ONLY through MobileSheet -> console-area-popup-root
    const whatsNewState = {
      ...baseState,
      bootstrapped: true,
      whatsNewOpen: true,
      releaseNotes: [{
        version: "1.999.0",
        date: "2026-12-03",
        localizationFallback: false,
        sections: [{ heading: "Added" as const, items: [{ packageTags: ["console"], text: "Popup Layer contained in console area" }] }],
      }],
    };
    const whatsNewHost = mountConsoleAreaHost(() => <WhatsNewModal state={whatsNewState} />);
    expect(whatsNewHost.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
    expect(whatsNewHost.popupRoot.querySelector(".mobile-whatsnew-version")?.textContent).toBe("1.999.0");
    expect(whatsNewHost.shell.querySelector(".mobile-sheet")).toBeNull();
    whatsNewHost.dispose();

    let closeCoord!: () => void;
    let openCoord!: () => void;
    function CoordHarness() {
      const [open, setOpen] = useState(true);
      openCoord = () => setOpen(true);
      closeCoord = () => setOpen(false);
      return open ? (
        <div className="mobile-frame">
          <MobileCoordinateSheet
            groups={[]}
            target={null}
            current={null}
            occupied={null}
            working={false}
            failed={false}
            language="en"
            formatTokens={(n) => `${n}`}
            onApply={() => undefined}
            onCompact={() => undefined}
            onClose={() => setOpen(false)}
          />
        </div>
      ) : null;
    }
    const coordHost = mountConsoleAreaHost(() => <CoordHarness />);
    expect(coordHost.popupRoot.querySelector(".mobile-sheet.mls-sheet")).not.toBeNull();
    expect(coordHost.shell.querySelector(".mobile-sheet")).toBeNull();
    act(() => { dismissPopupsForStopOverlay(); });
    expect(coordHost.popupRoot.querySelector(".mobile-sheet.mls-sheet")).toBeNull();
    act(() => { openCoord(); });
    expect(coordHost.popupRoot.querySelector(".mobile-sheet.mls-sheet")).not.toBeNull();
    act(() => { closeCoord(); });
    coordHost.dispose();

    const unregisterProvider = registerContextRailProvider(({ children }) => (
      <>{children([{
        id: "sess-1",
        name: "Commander",
        role: "commander",
        focus: true,
        measure: { occupied: 1000, max: 10000, slices: [], memoryFiles: [], mcpTools: [], skills: [], stale: false },
      }])}</>
    ));
    cleanups.push(unregisterProvider);
    const railHost = mountConsoleAreaHost(() => (
      <div className="mobile-frame">
        <MobileContextRail scope={{ kind: "surface", surfaceId: "test-surface", params: {} }} />
      </div>
    ));
    const railChip = railHost.shell.querySelector<HTMLButtonElement>(".context-rail-hchip.is-mobile");
    expect(railChip).not.toBeNull();
    act(() => { railChip!.click(); });
    expect(railHost.popupRoot.querySelector(".mobile-sheet .context-rail-sheet")).not.toBeNull();
    expect(railHost.shell.querySelector(".mobile-sheet")).toBeNull();
    act(() => { dismissPopupsForStopOverlay(); });
    expect(railHost.popupRoot.querySelector(".mobile-sheet")).toBeNull();
    railHost.dispose();
  });

  it("migrates global overlays, mobile choice/menu, toolbar tip, mermaid lightbox, and HelpMenu registration with LIFO Escape and dismissAllLayers", async () => {
    vi.useFakeTimers();
    const prevScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => undefined;
    cleanups.push(() => {
      closeMobileChoice();
      closeOnboarding();
      closeObjectiveSearch();
      Element.prototype.scrollIntoView = prevScrollIntoView;
      vi.useRealTimers();
    });

    const fireEscape = () => {
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
    };
    const firePointerDown = (target: EventTarget) => {
      act(() => {
        target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      });
    };

    function NestedMenu({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
      const layerId = usePopupLayerId();
      const menuRef = useRef<HTMLDivElement>(null);
      usePopupDismiss({ open, layerId, surfaceRef: menuRef, outsidePolicy: "topmost", onDismiss: onClose });
      if (!open) return null;
      return (
        <PopupPortal open layerId={layerId} mode="modal">
          <div ref={menuRef} className="test-nested-menu" role="menu">
            <button type="button" role="menuitem">Item</button>
          </div>
        </PopupPortal>
      );
    }

    // 1. CommissioningOverlay: inside console-area-popup-root, 1-Esc + focus restore, stacked LIFO Esc, scrim, dismissAllLayers
    let toggleCommChild!: (open: boolean) => void;
    function CommissioningHarness() {
      const state = useConsoleState();
      const [childOpen, setChildOpen] = useState(false);
      toggleCommChild = setChildOpen;
      return (
        <MemoryRouter initialEntries={["/objectives"]}>
          <button type="button" data-testid="comm-opener">Start</button>
          <CommissioningOverlay state={state} />
          <NestedMenu open={childOpen} onClose={() => setChildOpen(false)} />
        </MemoryRouter>
      );
    }
    const commHost = mountConsoleAreaHost(() => <CommissioningHarness />);
    act(() => { failGlobalSettingsLoad(new Error("offline")); });
    const commOpener = commHost.shell.querySelector<HTMLButtonElement>('[data-testid="comm-opener"]')!;
    act(() => {
      commOpener.focus();
      openOnboarding();
    });
    expect(commHost.popupRoot.querySelector(".commissioning-card")).not.toBeNull();
    expect(commHost.shell.querySelector(".commissioning-card")).toBeNull();
    expect(commHost.fake.popups.getHoldCount()).toBe(0);
    fireEscape();
    expect(commHost.popupRoot.querySelector(".commissioning-card")).toBeNull();
    expect(document.activeElement).toBe(commOpener);
    // Stacked nested menu over CommissioningOverlay: Esc #1 closes menu, Esc #2 closes CommissioningOverlay
    act(() => {
      openOnboarding();
      toggleCommChild(true);
    });
    expect(commHost.popupRoot.querySelector(".test-nested-menu")).not.toBeNull();
    fireEscape();
    expect(commHost.popupRoot.querySelector(".test-nested-menu")).toBeNull();
    expect(commHost.popupRoot.querySelector(".commissioning-card")).not.toBeNull();
    fireEscape();
    expect(commHost.popupRoot.querySelector(".commissioning-card")).toBeNull();
    // Scrim & dismissAllLayers
    act(() => { openOnboarding(); });
    firePointerDown(commHost.popupRoot.querySelector(".commissioning-scrim")!);
    expect(commHost.popupRoot.querySelector(".commissioning-card")).toBeNull();
    act(() => { openOnboarding(); });
    act(() => { dismissPopupsForStopOverlay(); });
    expect(commHost.popupRoot.querySelector(".commissioning-card")).toBeNull();
    commHost.dispose();

    // 2. ObjectiveSearch: inside console-area-popup-root, 1-Esc + focus restore, stacked menu above palette (LIFO Esc), scrim, dismissAllLayers
    let toggleSearchChild!: (open: boolean) => void;
    function SearchHarness() {
      const state = useConsoleState();
      const [childOpen, setChildOpen] = useState(false);
      toggleSearchChild = setChildOpen;
      return (
        <MemoryRouter initialEntries={["/objectives"]}>
          <button type="button" data-testid="search-opener">Search</button>
          <ObjectiveSearch state={state} railPanels={[]} plugins={[]} theaterSections={[]} />
          <NestedMenu open={childOpen} onClose={() => setChildOpen(false)} />
        </MemoryRouter>
      );
    }
    const searchHost = mountConsoleAreaHost(() => <SearchHarness />);
    const searchOpener = searchHost.shell.querySelector<HTMLButtonElement>('[data-testid="search-opener"]')!;
    act(() => {
      searchOpener.focus();
      openObjectiveSearch();
    });
    expect(searchHost.popupRoot.querySelector(".objective-search-card")).not.toBeNull();
    expect(searchHost.shell.querySelector(".objective-search-card")).toBeNull();
    // Scrim settled marker waits for overlay fade-in completion (ignores child card animation) and clears synchronously on close.
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBeNull();
    act(() => {
      searchHost.popupRoot.querySelector(".objective-search-card")!.dispatchEvent(
        Object.assign(new Event("animationend", { bubbles: true }), { animationName: "fleet-pop" }),
      );
    });
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBeNull();
    act(() => {
      searchHost.popupRoot.querySelector(".objective-search-overlay")!.dispatchEvent(
        Object.assign(new Event("animationend", { bubbles: true }), { animationName: "whatsnew-fade-in" }),
      );
    });
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBe("true");
    fireEscape();
    expect(searchHost.popupRoot.querySelector(".objective-search-card")).toBeNull();
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBeNull();
    expect(document.activeElement).toBe(searchOpener);
    // Stacked menu above ObjectiveSearch: Esc #1 closes menu, Esc #2 closes ObjectiveSearch
    act(() => {
      openObjectiveSearch();
      toggleSearchChild(true);
    });
    expect(searchHost.popupRoot.querySelector(".test-nested-menu")).not.toBeNull();
    fireEscape();
    expect(searchHost.popupRoot.querySelector(".test-nested-menu")).toBeNull();
    expect(searchHost.popupRoot.querySelector(".objective-search-card")).not.toBeNull();
    fireEscape();
    expect(searchHost.popupRoot.querySelector(".objective-search-card")).toBeNull();
    // Scrim & dismissAllLayers
    act(() => { openObjectiveSearch(); });
    act(() => {
      searchHost.popupRoot.querySelector(".objective-search-overlay")!.dispatchEvent(
        Object.assign(new Event("animationend", { bubbles: true }), { animationName: "whatsnew-fade-in" }),
      );
    });
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBe("true");
    firePointerDown(searchHost.popupRoot.querySelector(".objective-search-overlay")!);
    expect(searchHost.popupRoot.querySelector(".objective-search-card")).toBeNull();
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBeNull();
    act(() => { openObjectiveSearch(); });
    act(() => {
      searchHost.popupRoot.querySelector(".objective-search-overlay")!.dispatchEvent(
        Object.assign(new Event("animationend", { bubbles: true }), { animationName: "whatsnew-fade-in" }),
      );
    });
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBe("true");
    act(() => { dismissPopupsForStopOverlay(); });
    expect(searchHost.popupRoot.querySelector(".objective-search-card")).toBeNull();
    expect(document.documentElement.getAttribute("data-objective-search-scrim-settled")).toBeNull();
    searchHost.dispose();

    // 3. MobileChoicePopup stacked over MobileSheet: Esc #1 closes only choice popup (150ms), Esc #2 closes sheet (220ms), dismissAllLayers closes both immediately
    let setSheetOpen!: (open: boolean) => void;
    function SheetAndChoiceHarness() {
      const [sheetOpen, _setSheetOpen] = useState(false);
      setSheetOpen = _setSheetOpen;
      return (
        <>
          {sheetOpen ? (
            <MobileSheet title="Settings Sheet" onClose={() => _setSheetOpen(false)}>
              <p>Sheet content</p>
            </MobileSheet>
          ) : null}
          <MobileChoicePopup />
        </>
      );
    }
    const choiceHost = mountConsoleAreaHost(() => <SheetAndChoiceHarness />);
    const openChoice = () => openMobileChoice({
      title: "Language",
      value: "en",
      options: [{ value: "en", label: "English" }, { value: "ko", label: "한국어" }],
      onSelect: () => undefined,
    });
    // Standalone 1-Esc (150ms)
    act(() => { openChoice(); });
    expect(choiceHost.popupRoot.querySelector(".mobile-choice")).not.toBeNull();
    expect(choiceHost.shell.querySelector(".mobile-choice")).toBeNull();
    fireEscape();
    expect(choiceHost.popupRoot.querySelector(".mobile-choice-scrim.is-leaving")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(150); });
    expect(choiceHost.popupRoot.querySelector(".mobile-choice")).toBeNull();
    // Stacked MobileSheet + MobileChoicePopup: Esc #1 closes choice, Esc #2 closes sheet
    act(() => { setSheetOpen(true); });
    act(() => { openChoice(); });
    expect(choiceHost.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
    expect(choiceHost.popupRoot.querySelector(".mobile-choice")).not.toBeNull();
    fireEscape();
    expect(choiceHost.popupRoot.querySelector(".mobile-choice-scrim.is-leaving")).not.toBeNull();
    expect(choiceHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();
    act(() => { vi.advanceTimersByTime(150); });
    expect(choiceHost.popupRoot.querySelector(".mobile-choice")).toBeNull();
    expect(choiceHost.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
    fireEscape();
    expect(choiceHost.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(220); });
    expect(choiceHost.popupRoot.querySelector(".mobile-sheet")).toBeNull();
    // dismissAllLayers closes both immediately (0ms)
    act(() => { setSheetOpen(true); });
    act(() => { openChoice(); });
    act(() => { dismissPopupsForStopOverlay(); });
    expect(choiceHost.popupRoot.querySelector(".mobile-choice")).toBeNull();
    expect(choiceHost.popupRoot.querySelector(".mobile-sheet")).toBeNull();
    choiceHost.dispose();

    // 4. MobileMenu: inside console-area-popup-root, 1-Esc (100ms), stacked LIFO Esc, immediate dismissAllLayers
    let setMenuState!: (next: { open: boolean; childOpen: boolean }) => void;
    function MobileMenuHarness() {
      const [st, setSt] = useState({ open: false, childOpen: false });
      setMenuState = setSt;
      return (
        <>
          {st.open ? (
            <MobileMenu
              label="Actions"
              items={[{ id: "one", label: "One", run: () => undefined }]}
              onClose={() => setSt((prev) => ({ ...prev, open: false }))}
            />
          ) : null}
          <NestedMenu open={st.childOpen} onClose={() => setSt((prev) => ({ ...prev, childOpen: false }))} />
        </>
      );
    }
    const mobileMenuHost = mountConsoleAreaHost(() => <MobileMenuHarness />);
    act(() => { setMenuState({ open: true, childOpen: false }); });
    expect(mobileMenuHost.popupRoot.querySelector(".mobile-menu")).not.toBeNull();
    expect(mobileMenuHost.shell.querySelector(".mobile-menu")).toBeNull();
    fireEscape();
    expect(mobileMenuHost.popupRoot.querySelector(".mobile-menu.is-leaving")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(100); });
    expect(mobileMenuHost.popupRoot.querySelector(".mobile-menu")).toBeNull();
    // Stacked child over MobileMenu: Esc #1 child, Esc #2 menu; dismissAllLayers immediate
    act(() => { setMenuState({ open: true, childOpen: true }); });
    fireEscape();
    expect(mobileMenuHost.popupRoot.querySelector(".test-nested-menu")).toBeNull();
    expect(mobileMenuHost.popupRoot.querySelector(".mobile-menu.is-leaving")).toBeNull();
    act(() => { dismissPopupsForStopOverlay(); });
    expect(mobileMenuHost.popupRoot.querySelector(".mobile-menu")).toBeNull();
    mobileMenuHost.dispose();

    // 5. ToolbarTipLayer: passive PopupPortal inside console-area-popup-root, 1-Esc, stacked over menu (LIFO Esc), dismissAllLayers
    let setTipBackdropOpen!: (open: boolean) => void;
    function TipHarness() {
      const barRef = useRef<HTMLDivElement>(null);
      const [backdropOpen, setBackdropOpen] = useState(false);
      setTipBackdropOpen = setBackdropOpen;
      return (
        <>
          <div ref={barRef}>
            <button type="button" className="command-band-button" data-tip="Inspect">I</button>
          </div>
          <NestedMenu open={backdropOpen} onClose={() => setBackdropOpen(false)} />
          <ToolbarTipLayer rootRef={barRef} />
        </>
      );
    }
    const tipHost = mountConsoleAreaHost(() => <TipHarness />);
    const tipBtn = tipHost.shell.querySelector<HTMLButtonElement>(".command-band-button")!;
    tipBtn.getClientRects = () => [new DOMRect(10, 10, 24, 24)] as unknown as DOMRectList;
    tipBtn.getBoundingClientRect = () => new DOMRect(10, 10, 24, 24);
    const hoverTipButton = () => {
      act(() => {
        const event = new Event("pointerover", { bubbles: true });
        Object.defineProperty(event, "pointerType", { value: "mouse" });
        tipBtn.dispatchEvent(event);
      });
      act(() => { vi.advanceTimersByTime(200); });
    };
    hoverTipButton();
    expect(tipHost.popupRoot.querySelector(".console-toolbar-tip")).not.toBeNull();
    expect(document.body.querySelector(":scope > .console-toolbar-tip")).toBeNull();
    expect(tipHost.fake.popups.getHoldCount()).toBe(0);
    fireEscape();
    expect(tipHost.popupRoot.querySelector(".console-toolbar-tip")).toBeNull();
    // Move pointer out to clear suppressed state, open underlying menu, then hover tooltip: Esc #1 closes tooltip, Esc #2 closes menu
    act(() => { tipBtn.dispatchEvent(new Event("pointerout", { bubbles: true })); });
    act(() => { setTipBackdropOpen(true); });
    hoverTipButton();
    expect(tipHost.popupRoot.querySelector(".console-toolbar-tip")).not.toBeNull();
    expect(tipHost.popupRoot.querySelector(".test-nested-menu")).not.toBeNull();
    fireEscape();
    expect(tipHost.popupRoot.querySelector(".console-toolbar-tip")).toBeNull();
    expect(tipHost.popupRoot.querySelector(".test-nested-menu")).not.toBeNull();
    fireEscape();
    expect(tipHost.popupRoot.querySelector(".test-nested-menu")).toBeNull();
    // dismissAllLayers hides tooltip
    act(() => { tipBtn.dispatchEvent(new Event("pointerout", { bubbles: true })); });
    hoverTipButton();
    expect(tipHost.popupRoot.querySelector(".console-toolbar-tip")).not.toBeNull();
    act(() => { dismissPopupsForStopOverlay(); });
    expect(tipHost.popupRoot.querySelector(".console-toolbar-tip")).toBeNull();
    tipHost.dispose();

    // 6. Mermaid diagram lightbox: mounts in console-area-popup-root (not document.body), 1-Esc, stacked LIFO Esc, dismissAllLayers
    let toggleLightboxChild!: (open: boolean) => void;
    const mermaidSource = encodeMermaidSource("graph TD; A-->B");
    function LightboxHarness() {
      const [childOpen, setChildOpen] = useState(false);
      toggleLightboxChild = setChildOpen;
      return (
        <>
          <div className="diagram-block" data-mermaid-source={mermaidSource} data-diagram-state="pending" />
          <NestedMenu open={childOpen} onClose={() => setChildOpen(false)} />
        </>
      );
    }
    const lbHost = mountConsoleAreaHost(() => <LightboxHarness />);
    installDiagramHydrator(lbHost.shell);
    cleanups.push(() => releaseDiagramHydrator(lbHost.shell));
    const diagramBlock = lbHost.shell.querySelector<HTMLElement>(".diagram-block")!;
    for (let i = 0; i < 20 && diagramBlock.dataset.diagramState !== "rendered"; i += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    expect(diagramBlock.dataset.diagramState).toBe("rendered");
    act(() => { diagramBlock.click(); });
    const lightboxEl = lbHost.popupRoot.querySelector<HTMLElement>(".diagram-lightbox");
    expect(lightboxEl).not.toBeNull();
    expect(document.body.querySelector(":scope > .diagram-lightbox")).toBeNull();
    // 1-Esc closes lightbox and restores focus to trigger
    fireEscape();
    expect(lbHost.popupRoot.querySelector(".diagram-lightbox")).toBeNull();
    expect(document.activeElement).toBe(diagramBlock);
    // Stacked child menu above lightbox: Esc #1 closes only child, Esc #2 closes lightbox
    act(() => { diagramBlock.click(); });
    act(() => { toggleLightboxChild(true); });
    expect(lbHost.popupRoot.querySelector(".diagram-lightbox")).not.toBeNull();
    expect(lbHost.popupRoot.querySelector(".test-nested-menu")).not.toBeNull();
    fireEscape();
    expect(lbHost.popupRoot.querySelector(".test-nested-menu")).toBeNull();
    expect(lbHost.popupRoot.querySelector(".diagram-lightbox")).not.toBeNull();
    fireEscape();
    expect(lbHost.popupRoot.querySelector(".diagram-lightbox")).toBeNull();
    // dismissAllLayers closes lightbox immediately
    act(() => { diagramBlock.click(); });
    expect(lbHost.popupRoot.querySelector(".diagram-lightbox")).not.toBeNull();
    act(() => { dismissPopupsForStopOverlay(); });
    expect(lbHost.popupRoot.querySelector(".diagram-lightbox")).toBeNull();
    releaseDiagramHydrator(lbHost.shell);
    lbHost.dispose();

    // 7. ConsoleHelpMenu (layer registration only): renders inline inside console-shell, 1-Esc + focus restore, stacked ObjectiveSearch above HelpMenu (LIFO Esc), dismissAllLayers
    function HelpHarness() {
      const state = useConsoleState();
      return (
        <MemoryRouter initialEntries={["/objectives"]}>
          <ConsoleHelpMenu />
          <ObjectiveSearch state={state} railPanels={[]} plugins={[]} theaterSections={[]} />
        </MemoryRouter>
      );
    }
    const helpHost = mountConsoleAreaHost(() => <HelpHarness />);
    const helpTrigger = helpHost.shell.querySelector<HTMLButtonElement>(".command-band-help")!;
    act(() => { helpTrigger.click(); });
    // Layer-registration-only: menu stays inline in console-shell (not moved into popupRoot)
    expect(helpHost.shell.querySelector(".command-band-system-menu")).not.toBeNull();
    expect(helpHost.popupRoot.querySelector(".command-band-system-menu")).toBeNull();
    fireEscape();
    expect(helpHost.shell.querySelector(".command-band-system-menu")).toBeNull();
    expect(document.activeElement).toBe(helpTrigger);
    // Stacked ObjectiveSearch above HelpMenu: Esc #1 closes ObjectiveSearch, Esc #2 closes HelpMenu
    act(() => { helpTrigger.click(); });
    act(() => { openObjectiveSearch(); });
    expect(helpHost.shell.querySelector(".command-band-system-menu")).not.toBeNull();
    expect(helpHost.popupRoot.querySelector(".objective-search-card")).not.toBeNull();
    fireEscape();
    expect(helpHost.popupRoot.querySelector(".objective-search-card")).toBeNull();
    expect(helpHost.shell.querySelector(".command-band-system-menu")).not.toBeNull();
    fireEscape();
    expect(helpHost.shell.querySelector(".command-band-system-menu")).toBeNull();
    // dismissAllLayers closes HelpMenu
    act(() => { helpTrigger.click(); });
    expect(helpHost.shell.querySelector(".command-band-system-menu")).not.toBeNull();
    act(() => { dismissPopupsForStopOverlay(); });
    expect(helpHost.shell.querySelector(".command-band-system-menu")).toBeNull();
    helpHost.dispose();
  });

  it("isolates .console-area-popup-root in its own stacking context (below update/stop overlays, above shell overlays) while keeping portaled popup surfaces clickable", async () => {
    const screenRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const readCss = (relPath: string): string =>
      readFileSync(path.join(screenRoot, relPath), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

    const extractRuleProps = (css: string, selector: string): Map<string, string> => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, "g");
      const props = new Map<string, string>();
      let match: RegExpExecArray | null;
      while ((match = re.exec(css)) !== null) {
        for (const decl of match[1]!.split(";")) {
          const colon = decl.indexOf(":");
          if (colon < 0) continue;
          const name = decl.slice(0, colon).trim();
          const value = decl.slice(colon + 1).trim();
          if (name && value) props.set(name, value);
        }
      }
      return props;
    };

    const collectCssTokens = (...sheets: readonly string[]): Map<string, string> => {
      const tokens = new Map<string, string>();
      for (const sheet of sheets) {
        for (const match of sheet.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/gi)) {
          tokens.set(match[1]!.trim(), match[2]!.trim());
        }
      }
      return tokens;
    };

    const resolveZIndex = (raw: string | undefined, tokens: ReadonlyMap<string, string>, label: string): number => {
      expect(raw, `${label} must declare z-index in CSS`).toBeDefined();
      const trimmed = raw!.trim();
      const varMatch = /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\s*\)$/i.exec(trimmed);
      if (varMatch) {
        const tokenValue = tokens.get(varMatch[1]!);
        if (tokenValue !== undefined) return resolveZIndex(tokenValue, tokens, `${label} (${varMatch[1]})`);
        if (varMatch[2] !== undefined) return resolveZIndex(varMatch[2], tokens, `${label} fallback`);
        throw new Error(`Unresolved CSS variable in ${label}: ${trimmed}`);
      }
      const parsed = Number(trimmed);
      expect(Number.isInteger(parsed), `${label} z-index must resolve to an integer, got: ${trimmed}`).toBe(true);
      return parsed;
    };

    const themeCss = readCss("core/client/src/styles/theme.css");
    const layoutCss = readCss("core/client/src/styles/layout.css");
    const mobileCss = readCss("core/client/src/styles/mobile.css");
    const componentsCss = readCss("core/client/src/styles/components.css");
    const resultWindowCss = readCss("features/objectives/client/result-window.css");
    const objectivesMobileCss = readCss("features/objectives/client/mobile.css");
    const dockCss = readCss("features/workspace/client/conversation/conversation-dock.css");
    const tokens = collectCssTokens(themeCss, layoutCss);

    const popupRootProps = extractRuleProps(layoutCss, ".console-area-popup-root");
    expect(popupRootProps.get("position")).toBe("absolute");
    expect(popupRootProps.get("pointer-events")).toBe("none");
    const popupRootZ = resolveZIndex(popupRootProps.get("z-index"), tokens, ".console-area-popup-root");

    // Layers that MUST remain strictly ABOVE .console-area-popup-root (update & stop curtains)
    const mobileUpdateZ = resolveZIndex(extractRuleProps(mobileCss, ".mobile-update-screen").get("z-index"), tokens, ".mobile-update-screen");
    const updateCurtainZ = resolveZIndex(extractRuleProps(layoutCss, ".update-curtain").get("z-index"), tokens, ".update-curtain");
    const stopOverlayZ = resolveZIndex(extractRuleProps(layoutCss, ".screen-stop-overlay").get("z-index"), tokens, ".screen-stop-overlay");
    expect(mobileUpdateZ).toBeGreaterThan(popupRootZ);
    expect(updateCurtainZ).toBeGreaterThan(popupRootZ);
    expect(stopOverlayZ).toBeGreaterThan(popupRootZ);

    // Shell layers that MUST remain strictly BELOW .console-area-popup-root so portaled popups/sheets are never covered
    const floatingWidgetZ = resolveZIndex(extractRuleProps(layoutCss, ".floating-widget-layer").get("z-index"), tokens, ".floating-widget-layer");
    const resultWindowZ = resolveZIndex(extractRuleProps(resultWindowCss, ".objectives-result-window").get("z-index"), tokens, ".objectives-result-window");
    const resultWindowMobileZ = resolveZIndex(extractRuleProps(resultWindowCss, ".objectives-result-window.is-mobile").get("z-index"), tokens, ".objectives-result-window.is-mobile");
    const objectivesMobileSheetZ = resolveZIndex(extractRuleProps(objectivesMobileCss, ".objectives-m-sheet-layer").get("z-index"), tokens, ".objectives-m-sheet-layer");
    const conversationDockMenuZ = resolveZIndex(extractRuleProps(dockCss, ".sidebar-emblem-menu").get("z-index"), tokens, ".sidebar-emblem-menu");
    const sideSubmenuZ = resolveZIndex(extractRuleProps(componentsCss, ".command-band-system-menu.is-side-submenu").get("z-index"), tokens, ".command-band-system-menu.is-side-submenu");
    expect(floatingWidgetZ).toBeLessThan(popupRootZ);
    expect(resultWindowZ).toBeLessThan(popupRootZ);
    expect(resultWindowMobileZ).toBeLessThan(popupRootZ);
    expect(objectivesMobileSheetZ).toBeLessThan(popupRootZ);
    expect(conversationDockMenuZ).toBeLessThan(popupRootZ);
    expect(sideSubmenuZ).toBeLessThan(popupRootZ);

    // Under a `pointer-events: none` .console-area-popup-root, portaled modal, interactive passive, and lightbox bodies remain clickable while passive tooltips stay pass-through
    const styleEl = document.createElement("style");
    styleEl.textContent = `.console-area-popup-root { position: ${popupRootProps.get("position")}; inset: 0; z-index: ${popupRootZ}; pointer-events: ${popupRootProps.get("pointer-events")}; }`;
    document.head.appendChild(styleEl);
    cleanups.push(() => styleEl.remove());

    const onModalClick = vi.fn();
    const onInteractivePassiveClick = vi.fn();
    const mermaidSource = encodeMermaidSource("graph TD; A-->B");
    const host = mountConsoleAreaHost(() => (
      <>
        <div className="diagram-block" data-mermaid-source={mermaidSource} data-diagram-state="pending" />
        <PopupPortal open mode="modal" blocking>
          <div className="test-modal-body">
            <button type="button" data-testid="modal-btn" onClick={onModalClick}>Confirm</button>
          </div>
        </PopupPortal>
        <PopupPortal open mode="passive" interactive>
          <div className="test-passive-interactive-body">
            <button type="button" data-testid="passive-btn" onClick={onInteractivePassiveClick}>Undo</button>
          </div>
        </PopupPortal>
        <PopupPortal open mode="passive">
          <span className="test-passive-tip" role="tooltip">Hint</span>
        </PopupPortal>
      </>
    ));

    expect(getComputedStyle(host.popupRoot).pointerEvents).toBe("none");

    const modalBtn = host.popupRoot.querySelector<HTMLButtonElement>('[data-testid="modal-btn"]')!;
    const passiveBtn = host.popupRoot.querySelector<HTMLButtonElement>('[data-testid="passive-btn"]')!;
    const passiveTip = host.popupRoot.querySelector<HTMLElement>(".test-passive-tip")!;
    expect(getComputedStyle(modalBtn).pointerEvents).toBe("auto");
    expect(getComputedStyle(passiveBtn).pointerEvents).toBe("auto");
    expect(getComputedStyle(passiveTip).pointerEvents).toBe("none");

    act(() => { modalBtn.click(); });
    act(() => { passiveBtn.click(); });
    expect(onModalClick).toHaveBeenCalledTimes(1);
    expect(onInteractivePassiveClick).toHaveBeenCalledTimes(1);

    // Imperative mermaid diagram lightbox also overrides pointer-events to auto under .console-area-popup-root
    installDiagramHydrator(host.shell);
    cleanups.push(() => releaseDiagramHydrator(host.shell));
    const diagramBlock = host.shell.querySelector<HTMLElement>(".diagram-block")!;
    for (let i = 0; i < 20 && diagramBlock.dataset.diagramState !== "rendered"; i += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    expect(diagramBlock.dataset.diagramState).toBe("rendered");
    act(() => { diagramBlock.click(); });
    const lightbox = host.popupRoot.querySelector<HTMLElement>(".diagram-lightbox")!;
    expect(lightbox).not.toBeNull();
    expect(getComputedStyle(lightbox).pointerEvents).toBe("auto");
    const lbClose = lightbox.querySelector<HTMLButtonElement>(".diagram-lightbox__close")!;
    expect(getComputedStyle(lbClose).pointerEvents).toBe("auto");
    act(() => { lbClose.click(); });
    expect(host.popupRoot.querySelector(".diagram-lightbox")).toBeNull();
    releaseDiagramHydrator(host.shell);
    host.dispose();
  });

  it("lifts nested PopupPortal Select popups and stacked MobileSheets above prior sheets via real CSS rules", () => {
    const screenRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const readCss = (relPath: string): string =>
      readFileSync(path.join(screenRoot, relPath), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

    const normalizeSelector = (selector: string): string =>
      selector.replace(/\s+/g, " ").trim();

    const extractRuleProps = (css: string, targetSelector: string): Map<string, string> => {
      const normalizedTarget = normalizeSelector(targetSelector);
      const props = new Map<string, string>();
      for (const block of css.split("}")) {
        const openIdx = block.lastIndexOf("{");
        if (openIdx < 0) continue;
        const selectors = block.slice(0, openIdx).split(",").map(normalizeSelector);
        if (!selectors.includes(normalizedTarget)) continue;
        for (const decl of block.slice(openIdx + 1).split(";")) {
          const colon = decl.indexOf(":");
          if (colon < 0) continue;
          const name = decl.slice(0, colon).trim();
          const value = decl.slice(colon + 1).trim();
          if (name && value) props.set(name, value);
        }
      }
      return props;
    };

    const resolveZIndex = (raw: string | undefined, tokens: ReadonlyMap<string, string>, label: string): number => {
      expect(raw, `${label} must declare z-index in CSS`).toBeDefined();
      const trimmed = raw!.trim();
      const varMatch = /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\s*\)$/i.exec(trimmed);
      if (varMatch) {
        const tokenValue = tokens.get(varMatch[1]!);
        if (tokenValue !== undefined) return resolveZIndex(tokenValue, tokens, `${label} (${varMatch[1]})`);
        if (varMatch[2] !== undefined) return resolveZIndex(varMatch[2], tokens, `${label} fallback`);
        throw new Error(`Unresolved CSS variable in ${label}: ${trimmed}`);
      }
      const calcMatch = /^calc\(\s*(.+?)\s*([+-])\s*(\d+)\s*\)$/i.exec(trimmed);
      if (calcMatch) {
        const left = resolveZIndex(calcMatch[1], tokens, `${label} calc lhs`);
        const delta = Number(calcMatch[3]);
        return calcMatch[2] === "+" ? left + delta : left - delta;
      }
      const parsed = Number(trimmed);
      expect(Number.isInteger(parsed), `${label} z-index must resolve to an integer, got: ${trimmed}`).toBe(true);
      return parsed;
    };

    const themeCss = readCss("core/client/src/styles/theme.css");
    const componentsCss = readCss("core/client/src/styles/components.css");
    const mobileCss = readCss("core/client/src/styles/mobile.css");

    const baseTokens = new Map<string, string>();
    for (const [key, value] of extractRuleProps(themeCss, ":root")) {
      if (key.startsWith("--")) baseTokens.set(key, value);
    }
    for (const [key, value] of extractRuleProps(componentsCss, ":root")) {
      if (key.startsWith("--")) baseTokens.set(key, value);
    }

    const nestedSlotProps = extractRuleProps(componentsCss, '.fc-popup-slot[data-popup-nested="true"]');
    expect(nestedSlotProps.get("--z-select-popover")).toBeDefined();
    const nestedTokens = new Map(baseTokens);
    for (const [key, value] of nestedSlotProps) {
      if (key.startsWith("--")) nestedTokens.set(key, value);
    }

    const selectPopupRaw = extractRuleProps(componentsCss, ".fc-select__popup").get("z-index");
    const baseSelectZ = resolveZIndex(selectPopupRaw, baseTokens, "base .fc-select__popup");
    const nestedSelectZ = resolveZIndex(selectPopupRaw, nestedTokens, "nested .fc-select__popup");
    const sheetScrimZ = resolveZIndex(extractRuleProps(mobileCss, ".mobile-sheet-scrim").get("z-index"), baseTokens, ".mobile-sheet-scrim");
    const sheetZ = resolveZIndex(extractRuleProps(mobileCss, ".mobile-sheet").get("z-index"), baseTokens, ".mobile-sheet");
    const stackedScrimSiblingZ = resolveZIndex(
      extractRuleProps(mobileCss, ".fc-popup-slot:has(> .mobile-sheet) ~ .fc-popup-slot > .mobile-sheet-scrim").get("z-index"),
      baseTokens,
      "stacked sibling .mobile-sheet-scrim",
    );
    const stackedSheetSiblingZ = resolveZIndex(
      extractRuleProps(mobileCss, ".fc-popup-slot:has(> .mobile-sheet) ~ .fc-popup-slot > .mobile-sheet").get("z-index"),
      baseTokens,
      "stacked sibling .mobile-sheet",
    );
    const stackedScrimNestedZ = resolveZIndex(
      extractRuleProps(mobileCss, '.fc-popup-slot[data-popup-nested="true"] > .mobile-sheet-scrim').get("z-index"),
      baseTokens,
      "nested .mobile-sheet-scrim",
    );
    const stackedSheetNestedZ = resolveZIndex(
      extractRuleProps(mobileCss, '.fc-popup-slot[data-popup-nested="true"] > .mobile-sheet').get("z-index"),
      baseTokens,
      "nested .mobile-sheet",
    );
    const choiceScrimZ = resolveZIndex(extractRuleProps(mobileCss, ".mobile-choice-scrim").get("z-index"), baseTokens, ".mobile-choice-scrim");
    const confirmScrimZ = resolveZIndex(extractRuleProps(componentsCss, ".fc-confirm-scrim").get("z-index"), baseTokens, ".fc-confirm-scrim");

    // Base Select sits below MobileSheet, while nested PopupPortal Select rises strictly above it and below ConfirmDialog.
    expect(baseSelectZ).toBeLessThan(sheetZ);
    expect(nestedSelectZ).toBeGreaterThan(sheetZ);
    expect(nestedSelectZ).toBeGreaterThan(stackedSheetSiblingZ);
    expect(nestedSelectZ).toBeLessThan(confirmScrimZ);

    // Stacked MobileSheet rises above the first sheet's panel (so its scrim is never buried behind sheet #1) while staying below MobileChoicePopup.
    expect(sheetScrimZ).toBeLessThan(sheetZ);
    expect(stackedScrimSiblingZ).toBeGreaterThan(sheetZ);
    expect(stackedSheetSiblingZ).toBeGreaterThan(stackedScrimSiblingZ);
    expect(stackedSheetSiblingZ).toBeLessThan(choiceScrimZ);
    expect(stackedScrimNestedZ).toBe(stackedScrimSiblingZ);
    expect(stackedSheetNestedZ).toBe(stackedSheetSiblingZ);

    // Live DOM check: PopupPortal marks nested slots with data-popup-nested="true" (without touching top-level slots) and matches the real CSS rules.
    const styleEl = document.createElement("style");
    styleEl.textContent = [
      `:root { --z-overlay: ${resolveZIndex(baseTokens.get("--z-overlay"), baseTokens, "--z-overlay")}; --z-select-popover: ${baseSelectZ}; }`,
      `.fc-popup-slot[data-popup-nested="true"] { --z-select-popover: ${nestedSelectZ}; }`,
      `.fc-select__popup { z-index: var(--z-select-popover); }`,
      `.mobile-sheet-scrim { z-index: ${sheetScrimZ}; }`,
      `.mobile-sheet { z-index: ${sheetZ}; }`,
      `.fc-popup-slot[data-popup-nested="true"] > .mobile-sheet-scrim { z-index: ${stackedScrimNestedZ}; }`,
      `.fc-popup-slot[data-popup-nested="true"] > .mobile-sheet { z-index: ${stackedSheetNestedZ}; }`,
    ].join("\n");
    document.head.appendChild(styleEl);
    cleanups.push(() => styleEl.remove());

    function NestedSelectInSheetHarness() {
      const select = useSelect({
        value: "a",
        options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }],
        onChange: () => undefined,
      });
      const [secondSheet, setSecondSheet] = useState(false);
      return (
        <>
          <PopupPortal open mode="modal">
            <ul className="fc-select__popup" data-testid="top-level-select" role="listbox" />
          </PopupPortal>
          <MobileSheet title="Primary Sheet" onClose={() => undefined} focusInputOnTouch={false}>
            <div ref={select.rootRef} className={select.rootProps.className}>
              <button {...select.triggerProps} data-testid="sheet-select-trigger">Pick</button>
              <PopupPortal open={select.isOpen} mode="modal">
                <ul {...select.listboxProps} data-testid="sheet-select-popup">
                  <li {...select.getOptionProps(0)}>Alpha</li>
                </ul>
              </PopupPortal>
            </div>
            <button type="button" data-testid="open-second-sheet" onClick={() => setSecondSheet(true)}>Open Second</button>
          </MobileSheet>
          {secondSheet ? (
            <MobileSheet title="Stacked Sheet" onClose={() => setSecondSheet(false)} focusInputOnTouch={false}>
              <p>Top sheet</p>
            </MobileSheet>
          ) : null}
        </>
      );
    }

    const host = mountConsoleAreaHost(() => <NestedSelectInSheetHarness />);
    const topSelect = host.popupRoot.querySelector<HTMLElement>('[data-testid="top-level-select"]')!;
    const primarySheet = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet")!;
    expect(topSelect.closest(".fc-popup-slot")?.hasAttribute("data-popup-nested")).toBe(false);
    expect(primarySheet.closest(".fc-popup-slot")?.hasAttribute("data-popup-nested")).toBe(false);
    expect(getComputedStyle(topSelect.closest(".fc-popup-slot")!).getPropertyValue("--z-select-popover").trim()).toBe(String(baseSelectZ));

    const selectTrigger = host.popupRoot.querySelector<HTMLButtonElement>('[data-testid="sheet-select-trigger"]')!;
    act(() => { selectTrigger.click(); });
    const nestedSelect = host.popupRoot.querySelector<HTMLElement>('[data-testid="sheet-select-popup"]')!;
    expect(nestedSelect).not.toBeNull();
    const nestedSlot = nestedSelect.closest<HTMLElement>(".fc-popup-slot")!;
    expect(nestedSlot.getAttribute("data-popup-nested")).toBe("true");
    expect(nestedSelect.matches('.fc-popup-slot[data-popup-nested="true"] .fc-select__popup')).toBe(true);
    expect(getComputedStyle(nestedSlot).getPropertyValue("--z-select-popover").trim()).toBe(String(nestedSelectZ));

    // Opening a second sibling MobileSheet (e.g. ProfileSheet -> WhatsNewModal) places its slot after the first sheet's slot.
    act(() => { host.popupRoot.querySelector<HTMLButtonElement>('[data-testid="open-second-sheet"]')!.click(); });
    const scrims = host.popupRoot.querySelectorAll<HTMLElement>(".mobile-sheet-scrim");
    const sheets = host.popupRoot.querySelectorAll<HTMLElement>(".mobile-sheet");
    expect(scrims).toHaveLength(2);
    expect(sheets).toHaveLength(2);
    expect(scrims[0]!.closest(".fc-popup-slot")!.compareDocumentPosition(scrims[1]!.closest(".fc-popup-slot")!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    let siblingHasSupported = false;
    try {
      siblingHasSupported = scrims[1]!.matches(".fc-popup-slot:has(> .mobile-sheet) ~ .fc-popup-slot > .mobile-sheet-scrim");
    } catch {
      siblingHasSupported = false;
    }
    if (siblingHasSupported) {
      expect(scrims[0]!.matches(".fc-popup-slot:has(> .mobile-sheet) ~ .fc-popup-slot > .mobile-sheet-scrim")).toBe(false);
      expect(sheets[1]!.matches(".fc-popup-slot:has(> .mobile-sheet) ~ .fc-popup-slot > .mobile-sheet")).toBe(true);
    }
    host.dispose();
  });

  it("traps Tab/Shift+Tab inside MobileSheet without moving focus on touch open, yields to stacked top layers, and restores opener focus", () => {
    vi.useFakeTimers();
    cleanups.push(() => {
      closeMobileChoice();
      closeMobileSheets();
      vi.useRealTimers();
    });

    const pressTab = (shiftKey = false): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      act(() => { document.dispatchEvent(event); });
      return event;
    };
    const pressEscape = () => {
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
    };

    function FocusTrapHarness() {
      const [sheetOpen, setSheetOpen] = useState(false);
      const [confirmOpen, setConfirmOpen] = useState(false);
      const [secondSheetOpen, setSecondSheetOpen] = useState(false);
      return (
        <>
          <button type="button" data-testid="bg-shell-btn">Background Shell</button>
          <button type="button" data-testid="sheet-opener" onClick={() => setSheetOpen(true)}>Open Sheet</button>
          {sheetOpen ? (
            <MobileSheet
              title="Settings Sheet"
              onClose={() => setSheetOpen(false)}
              focusInputOnTouch={false}
              footer={<button type="button" data-testid="sheet-footer-confirm">Done</button>}
            >
              <input type="text" data-testid="sheet-input" aria-label="Filter" />
              <button
                type="button"
                data-testid="sheet-open-choice"
                onClick={() => openMobileChoice({
                  title: "Theme",
                  value: "dark",
                  options: [{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }],
                  onSelect: () => undefined,
                })}
              >
                Choice
              </button>
              <button type="button" data-testid="sheet-open-confirm" onClick={() => setConfirmOpen(true)}>Confirm</button>
              <button type="button" data-testid="sheet-open-second" onClick={() => setSecondSheetOpen(true)}>Second</button>
              {confirmOpen ? (
                <ConfirmDialog
                  question="Delete item?"
                  cancelLabel="Cancel"
                  confirmLabel="Delete"
                  onCancel={() => setConfirmOpen(false)}
                  onConfirm={() => setConfirmOpen(false)}
                />
              ) : null}
            </MobileSheet>
          ) : null}
          {secondSheetOpen ? (
            <MobileSheet
              title="Second Sheet"
              onClose={() => setSecondSheetOpen(false)}
              focusInputOnTouch={false}
              footer={<button type="button" data-testid="second-sheet-done">Close Second</button>}
            >
              <button type="button" data-testid="second-sheet-action">Action</button>
            </MobileSheet>
          ) : null}
          <MobileChoicePopup />
        </>
      );
    }

    const host = mountConsoleAreaHost(() => <FocusTrapHarness />);
    const opener = host.shell.querySelector<HTMLButtonElement>('[data-testid="sheet-opener"]')!;
    opener.focus();
    expect(document.activeElement).toBe(opener);

    // 1. Touch open (openedByKeyboard() === false, focusInputOnTouch={false}): focus stays on opener (no virtual keyboard).
    markOpenedWithoutKeyboard();
    act(() => { opener.click(); });
    const sheet = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet")!;
    expect(sheet).not.toBeNull();
    expect(document.activeElement).toBe(opener);

    const closeBtn = sheet.querySelector<HTMLButtonElement>(".mobile-sheet-close")!;
    const sheetInput = sheet.querySelector<HTMLInputElement>('[data-testid="sheet-input"]')!;
    const footerConfirm = sheet.querySelector<HTMLButtonElement>('[data-testid="sheet-footer-confirm"]')!;

    // 2. Tab / Shift+Tab cycling inside MobileSheet without escaping to .console-shell or body.
    // External activeElement on Tab enters the sheet's first focusable.
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab on first focusable wraps to last focusable.
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(footerConfirm);

    // Tab on last focusable wraps back to first focusable.
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    // Tab on an interior focusable does not get hijacked so native Tab advances inside the sheet.
    sheetInput.focus();
    expect(pressTab(false).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(sheetInput);

    // 3a. Stacked MobileChoicePopup on top: lower MobileSheet yields and does NOT steal Tab.
    markOpenedWithoutKeyboard();
    act(() => { sheet.querySelector<HTMLButtonElement>('[data-testid="sheet-open-choice"]')!.click(); });
    const choiceRadios = host.popupRoot.querySelectorAll<HTMLButtonElement>('.mobile-choice button[role="radio"]');
    expect(choiceRadios).toHaveLength(2);
    choiceRadios[0]!.focus();
    expect(pressTab(false).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(choiceRadios[0]);
    pressEscape();
    act(() => { vi.advanceTimersByTime(150); });
    expect(host.popupRoot.querySelector(".mobile-choice")).toBeNull();

    // 3b. Stacked ConfirmDialog on top: ConfirmDialog traps Tab inside itself while MobileSheet yields.
    act(() => { sheet.querySelector<HTMLButtonElement>('[data-testid="sheet-open-confirm"]')!.click(); });
    const confirmCard = host.popupRoot.querySelector<HTMLElement>(".fc-confirm")!;
    expect(confirmCard).not.toBeNull();
    const confirmButtons = confirmCard.querySelectorAll<HTMLButtonElement>("button");
    expect(confirmButtons).toHaveLength(2);
    confirmButtons[1]!.focus();
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(confirmButtons[0]);
    expect(confirmCard.contains(document.activeElement)).toBe(true);
    pressEscape();
    expect(host.popupRoot.querySelector(".fc-confirm")).toBeNull();

    // 3c. Stacked concurrent MobileSheet #2 on top of MobileSheet #1: ONLY top sheet traps Tab.
    markOpenedWithoutKeyboard();
    act(() => { sheet.querySelector<HTMLButtonElement>('[data-testid="sheet-open-second"]')!.click(); });
    const allSheets = host.popupRoot.querySelectorAll<HTMLElement>(".mobile-sheet");
    expect(allSheets).toHaveLength(2);
    const topSheet = allSheets[1]!;
    const topClose = topSheet.querySelector<HTMLButtonElement>(".mobile-sheet-close")!;
    const topDone = topSheet.querySelector<HTMLButtonElement>('[data-testid="second-sheet-done"]')!;
    topDone.focus();
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(topClose);
    expect(topSheet.contains(document.activeElement)).toBe(true);
    expect(sheet.contains(document.activeElement)).toBe(false);
    pressEscape();
    act(() => { vi.advanceTimersByTime(220); });
    expect(host.popupRoot.querySelectorAll(".mobile-sheet")).toHaveLength(1);

    // 4. Closing the primary MobileSheet restores focus to the original opener.
    footerConfirm.focus();
    pressEscape();
    act(() => { vi.advanceTimersByTime(220); });
    expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
    expect(document.activeElement).toBe(opener);

    host.dispose();

    // 3d. MobileSheetHost stack: top pushed sheet traps Tab; after popping, underlying sheet traps Tab.
    const baseState = getConsoleState();
    const hostApp = mountConsoleAreaHost(() => <MobileSheetHost state={baseState} />);
    act(() => {
      pushMobileSheet({
        kind: "custom",
        render: (close) => (
          <MobileSheet title="Stack One" onClose={close} focusInputOnTouch={false} footer={<button type="button" data-testid="stack-one-end">End One</button>}>
            <button type="button" data-testid="stack-one-mid">Mid One</button>
          </MobileSheet>
        ),
      });
      pushMobileSheet({
        kind: "custom",
        render: (close) => (
          <MobileSheet title="Stack Two" onClose={close} focusInputOnTouch={false} footer={<button type="button" data-testid="stack-two-end">End Two</button>}>
            <button type="button" data-testid="stack-two-mid">Mid Two</button>
          </MobileSheet>
        ),
      });
    });
    const stackTwoClose = hostApp.popupRoot.querySelector<HTMLButtonElement>(".mobile-sheet-close")!;
    const stackTwoEnd = hostApp.popupRoot.querySelector<HTMLButtonElement>('[data-testid="stack-two-end"]')!;
    stackTwoEnd.focus();
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(stackTwoClose);

    pressEscape();
    act(() => { vi.advanceTimersByTime(220); });
    const stackOneClose = hostApp.popupRoot.querySelector<HTMLButtonElement>(".mobile-sheet-close")!;
    const stackOneEnd = hostApp.popupRoot.querySelector<HTMLButtonElement>('[data-testid="stack-one-end"]')!;
    stackOneEnd.focus();
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(stackOneClose);

    act(() => { closeMobileSheets(); });
    hostApp.dispose();
  });
});
