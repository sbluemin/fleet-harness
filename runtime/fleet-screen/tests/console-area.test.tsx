// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  usePopupViewportFit,
} from "@fleet-console/ui/popup-layer";
import { useSelect } from "@fleet-console/ui/react";
import { createFakeScreenSlots } from "../core/client/src/runtime/fake-slots.js";
import { createLayoutPolicyStore } from "../core/client/src/runtime/layout-policy.js";
import { ScreenRuntimeProvider } from "../core/client/src/runtime/screen-context.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStoreRegistry } from "../core/client/src/runtime/server-store.js";
import { ScreenPopupLayerProvider } from "../core/client/src/integration/screen-popup-layer.js";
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

    // TitleBar leading cutout drives compactWidth without desktopShell/desktopPlatform markers
    expect(getSideBarState().compactWidth).toBe(72);
    document.documentElement.dataset.titlebarLeading = "true";
    document.documentElement.style.setProperty("--titlebar-leading-width", "92px");
    await Promise.resolve();
    expect(getSideBarState().compactWidth).toBe(92);
  });
});
