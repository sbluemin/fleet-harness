// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakePageSlot,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../../../core/client/src/runtime/fake-slots.js";
import { BROWSER_COLUMN_WIDTH_KEY, type KeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { BrowserColumn, BrowserColumnHost } from "./browser-column.js";
import {
  BROWSER_COLUMN_DIVIDER_PX,
  CONSOLE_MIN_WIDTH_PX,
} from "./browser-pane-width.js";
import {
  createBrowserPageSurface,
  resolveBrowserSurfaceMode,
  triggerBrowserSurfaceAction,
  usePageAttachmentReceiver,
  usePageShortcutsSync,
} from "./browser-page-slot.js";
import {
  closeBrowserSurface,
  focusBrowserWindow,
  resetBrowserSurfaceStateForTests,
  selectBrowserSpaceForCommodore,
  toggleBrowserPane,
  useBrowserSurface,
} from "./browser-surface.js";
import { toggleBrowserViewerShell, useBrowserViewerShell } from "./browser-viewer-shell.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
  resetBrowserSurfaceStateForTests();
});

function installReducedMotionMock(matches: boolean): () => void {
  const prev = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? matches : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = prev;
  };
}

function createMemoryStore(initial: Record<string, string> = {}): KeyValueStore & { readonly values: Map<string, string> } {
  const values = new Map<string, string>(Object.entries(initial));
  return {
    values,
    get(key: string) {
      return values.get(key) ?? null;
    },
    set(key: string, value: string | null) {
      if (value === null) values.delete(key);
      else values.set(key, value);
    },
  };
}

function mount(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root!.render(element));
  return container;
}

describe("BrowserColumn and PageSlot contract (section 6.4)", () => {
  const surface = createBrowserPageSurface("srv-home");

  it("renders nothing and keeps non-native mode when pages slot is null", () => {
    const node = mount(createElement(BrowserColumn, { pages: null, surface, open: true }));
    expect(node.querySelector(".browser-column-split")).toBeNull();
    expect(resolveBrowserSurfaceMode(null, "home", null)).toBe("viewer");
    expect(
      triggerBrowserSurfaceAction(null, surface, { openColumn: vi.fn(), closeColumn: vi.fn() }),
    ).toBe("unavailable");
  });

  it("answers host show/hide requests with attach/detach and collapses when presentation detaches", () => {
    cleanups.push(installReducedMotionMock(true));
    const pages = createFakePageSlot();
    const storage = createMemoryStore();
    const openChanges: boolean[] = [];

    const node = mount(
      createElement(BrowserColumn, {
        pages,
        surface,
        widthStorage: storage,
        containerWidth: 1400,
        onOpenChange: (next) => openChanges.push(next),
      }),
    );

    expect(node.querySelector(".browser-column-host")).toBeNull();
    expect(pages.attached.size).toBe(0);

    // Runtime asks to show -> column opens and calls pages.attach(surface, host).
    act(() => { pages.emitHostRequest({ surface, action: "show" }); });
    const host = node.querySelector<HTMLElement>(".browser-column-host");
    expect(host).not.toBeNull();
    expect(host?.style.width).toBe("560px");
    expect(pages.attached.get("srv-home:global")?.host).toBe(host);

    // Keyboard resize persists clamped width to fleet-console.browser.columnWidth.
    const divider = node.querySelector<HTMLElement>(".browser-column-divider")!;
    act(() => {
      divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true }));
    });
    expect(storage.values.get(BROWSER_COLUMN_WIDTH_KEY)).toBe("624");

    // Temporary expansion must not replace the preference, even when detaching while expanded.
    act(() => { divider.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(host?.style.width).toBe(`${1400 - CONSOLE_MIN_WIDTH_PX - BROWSER_COLUMN_DIVIDER_PX}px`);
    expect(storage.values.get(BROWSER_COLUMN_WIDTH_KEY)).toBe("624");
    act(() => { divider.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(host?.style.width).toBe("624px");
    act(() => { divider.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });

    // Runtime detaches surface into floating window -> column collapses and detaches.
    act(() => { pages.setPresentation(surface, "detached"); });
    expect(node.querySelector(".browser-column-host")).toBeNull();
    expect(pages.attached.size).toBe(0);

    // Clicking globe while detached focuses the floating window.
    expect(
      triggerBrowserSurfaceAction(pages, surface, { openColumn: vi.fn(), closeColumn: vi.fn() }),
    ).toBe("focused");
    expect(pages.focusedWindows).toEqual([surface]);

    // Closing detached window sends none -> show; host re-attaches with persisted width.
    act(() => {
      pages.setPresentation(surface, "none");
      pages.emitHostRequest({ surface, action: "show" });
    });
    expect(node.querySelector<HTMLElement>(".browser-column-host")?.style.width).toBe("624px");
    expect(pages.attached.size).toBe(1);

    // Hide request collapses and detaches.
    act(() => { pages.emitHostRequest({ surface, action: "hide" }); });
    expect(node.querySelector(".browser-column-host")).toBeNull();
    expect(pages.attached.size).toBe(0);
    expect(openChanges).toEqual([true, false, true, false]);
  });

  it("forwards shortcuts and delivers runtime attachments as PNG Files", () => {
    const pages = createFakePageSlot();
    const received: Array<{ readonly file: File; readonly kind: "screenshot" | "annotation" }> = [];

    function Harness({ chords }: { readonly chords: readonly string[] }) {
      usePageShortcutsSync(pages, chords);
      usePageAttachmentReceiver(pages, surface, (file, kind) => {
        received.push({ file, kind });
        return true;
      });
      return null;
    }

    mount(createElement(Harness, { chords: ["Mod+K", "Mod+B", "Mod+K"] }));
    expect(pages.forwardedShortcuts).toEqual([["Mod+B", "Mod+K"]]);

    const accepted = pages.emitAttachment({
      surface,
      kind: "annotation",
      image: new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
    });
    expect(accepted).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]!.kind).toBe("annotation");
    expect(received[0]!.file.type).toBe("image/png");

    // Different surface is ignored (returns false).
    const rejected = pages.emitAttachment({
      surface: createBrowserPageSurface("srv-other"),
      kind: "screenshot",
      image: new Blob([new Uint8Array([1, 2])], { type: "image/png" }),
    });
    expect(rejected).toBe(false);
    expect(received).toHaveLength(1);

    // Unmount clears forwarded shortcuts.
    act(() => root?.unmount());
    root = null;
    expect(pages.forwardedShortcuts.at(-1)).toEqual([]);
  });

  it("shrinks the browser column first when the window narrows so Console never drops below 600px", () => {
    const pages = createFakePageSlot();
    const storage = createMemoryStore({ [BROWSER_COLUMN_WIDTH_KEY]: "560" });

    const renderWidth = (containerWidth: number) => {
      if (!container) {
        container = document.createElement("div");
        document.body.append(container);
        root = createRoot(container);
      }
      act(() => {
        root!.render(
          createElement(BrowserColumn, {
            pages,
            surface,
            open: true,
            widthStorage: storage,
            containerWidth,
          }),
        );
      });
      const host = container.querySelector<HTMLElement>(".browser-column-host")!;
      return Number.parseInt(host.style.width, 10);
    };

    // Wide window: desired 560px fits alongside >= 600px Console.
    expect(renderWidth(1400)).toBe(560);

    // Narrowing below 560 + 600 + 4 = 1164 shrinks the browser column first, keeping Console at 600px.
    for (const totalWidth of [1000, 900, 700]) {
      const columnWidth = renderWidth(totalWidth);
      const remainingConsoleWidth = totalWidth - columnWidth - BROWSER_COLUMN_DIVIDER_PX;
      expect(remainingConsoleWidth).toBeGreaterThanOrEqual(CONSOLE_MIN_WIDTH_PX);
      expect(columnWidth).toBe(totalWidth - CONSOLE_MIN_WIDTH_PX - BROWSER_COLUMN_DIVIDER_PX);
    }

    // Widening back restores the persisted 560px preference without having overwritten storage.
    expect(renderWidth(1400)).toBe(560);
    expect(storage.values.get(BROWSER_COLUMN_WIDTH_KEY)).toBe("560");
  });

  it("mounts BrowserColumnHost with zero listeners when pages is null, and wires toggle/viewer-shell/selectSpace when pages exists", () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const conn = createFakeServerConnection({ id: "srv-home", kind: "home", status: "open" });
    const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
    cleanups.push(() => server.dispose());
    cleanups.push(bindActiveServerForTest(server));

    // 1. Web/Mobile (`pages === null`): renders nothing, attaches no listeners, viewer shell is false.
    const webFake = createFakeScreenSlots({ withPages: false });
    const unbindWebSlots = bindScreenSlotsForTest(webFake.slots);
    cleanups.push(unbindWebSlots);

    let observedSurface: ReturnType<typeof useBrowserSurface> = null;
    let observedViewerShell = true;
    function Probe() {
      observedSurface = useBrowserSurface();
      observedViewerShell = useBrowserViewerShell();
      return createElement(BrowserColumnHost);
    }

    const webNode = mount(createElement(Probe));
    expect(webNode.querySelector(".browser-column-split")).toBeNull();
    expect(observedSurface).toBeNull();
    expect(observedViewerShell).toBe(false);
    act(() => {
      toggleBrowserPane();
      toggleBrowserViewerShell();
    });
    expect(webNode.querySelector(".browser-column-split")).toBeNull();

    // Unmount web probe & switch to Desktop (`pages !== null`).
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    unbindWebSlots();

    const desktopFake = createFakeScreenSlots({ withPages: true });
    cleanups.push(bindScreenSlotsForTest(desktopFake.slots));
    const node = mount(createElement(Probe));
    expect(observedViewerShell).toBe(true);
    expect(observedSurface).toBeNull();
    expect(node.querySelector(".browser-column-host")).toBeNull();

    // Opening via toggleBrowserViewerShell (compatibility delegation) mounts host & attaches PageSlot.
    act(() => { toggleBrowserViewerShell(); });
    const host = node.querySelector<HTMLElement>(".browser-column-host");
    expect(host).not.toBeNull();
    expect(desktopFake.pages!.attached.get("srv-home:global")?.host).toBe(host);
    expect(observedSurface).toEqual({ id: "global", browserId: "global", mode: "pane" });

    // Commodore space selection delegates through PageSlot.selectSpace with active server's connectionId.
    const commodoreId = "11111111-2222-3333-4444-555555555555";
    selectBrowserSpaceForCommodore(commodoreId);
    expect(desktopFake.pages!.selectedSpaces).toEqual([
      { surface: createBrowserPageSurface("srv-home"), spaceId: `commodore:${commodoreId}` },
    ]);

    // Detaching collapses host, exposes mode="window", and toggle/focus calls pages.focusWindow.
    act(() => { desktopFake.pages!.setPresentation(createBrowserPageSurface("srv-home"), "detached"); });
    expect(node.querySelector(".browser-column-host")).toBeNull();
    expect(observedSurface).toEqual({ id: "global", browserId: "global", mode: "window" });
    expect(focusBrowserWindow()).toBe(true);
    act(() => { toggleBrowserPane(); });
    expect(desktopFake.pages!.focusedWindows).toEqual([
      createBrowserPageSurface("srv-home"),
      createBrowserPageSurface("srv-home"),
    ]);
    expect(desktopFake.pages!.closedWindows).toEqual([]);
  });

  it("closes a detached window via PageSlot.closeWindow and folds an attached pane without calling closeWindow", () => {
    cleanups.push(installReducedMotionMock(true));
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const conn = createFakeServerConnection({ id: "srv-home", kind: "home", status: "open" });
    const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
    cleanups.push(() => server.dispose());
    cleanups.push(bindActiveServerForTest(server));

    const desktopFake = createFakeScreenSlots({ withPages: true });
    cleanups.push(bindScreenSlotsForTest(desktopFake.slots));
    const activeSurface = createBrowserPageSurface("srv-home");

    let observedSurface: ReturnType<typeof useBrowserSurface> = null;
    function Probe() {
      observedSurface = useBrowserSurface();
      return createElement(BrowserColumnHost);
    }

    const node = mount(createElement(Probe));

    // Attached pane: closeBrowserSurface folds the column and never calls closeWindow.
    act(() => { toggleBrowserPane(); });
    expect(node.querySelector(".browser-column-host")).not.toBeNull();
    expect(desktopFake.pages!.presentation(activeSurface).get()).toBe("attached");
    expect(observedSurface).toEqual({ id: "global", browserId: "global", mode: "pane" });

    act(() => { closeBrowserSurface(); });
    expect(node.querySelector(".browser-column-host")).toBeNull();
    expect(desktopFake.pages!.presentation(activeSurface).get()).toBe("none");
    expect(desktopFake.pages!.closedWindows).toEqual([]);
    expect(observedSurface).toBeNull();

    // Detached window: closeBrowserSurface calls closeWindow once and presentation becomes none.
    act(() => { desktopFake.pages!.setPresentation(activeSurface, "detached"); });
    expect(observedSurface).toEqual({ id: "global", browserId: "global", mode: "window" });

    act(() => { closeBrowserSurface(); });
    expect(desktopFake.pages!.closedWindows).toEqual([activeSurface]);
    expect(desktopFake.pages!.presentation(activeSurface).get()).toBe("none");
    expect(observedSurface).toBeNull();
  });

  it("animates open/close/reversal with the critically-damped spring, notifies settled conversation stages, and detaches only after close settles", () => {
    cleanups.push(installReducedMotionMock(false));
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const conn = createFakeServerConnection({ id: "srv-home", kind: "home", status: "open" });
    const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
    cleanups.push(() => server.dispose());
    cleanups.push(bindActiveServerForTest(server));

    const desktopFake = createFakeScreenSlots({ withPages: true });
    cleanups.push(bindScreenSlotsForTest(desktopFake.slots));

    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    let nextRaf = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRaf++;
      rafQueue.set(id, cb);
      return id;
    }) as typeof globalThis.requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafQueue.delete(id);
    }) as typeof globalThis.cancelAnimationFrame;
    cleanups.push(() => {
      nowSpy.mockRestore();
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    });

    const stepFrame = (deltaMs: number) => {
      nowMs += deltaMs;
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      act(() => {
        for (const [, cb] of entries) cb(nowMs);
      });
    };

    const settledEvents: number[] = [];
    const frame = document.createElement("div");
    frame.className = "console-layout-frame";
    Object.defineProperty(frame, "clientWidth", { value: 1280, configurable: true });
    const stage = document.createElement("div");
    stage.className = "conversation-stage";
    stage.addEventListener("fleet:browser-panel-settled", () => settledEvents.push(nowMs));
    const objSplit = document.createElement("div");
    objSplit.className = "commodore-objective-panel-split";
    const objTrack = document.createElement("div");
    objTrack.className = "commodore-objective-panel-split-track";
    objTrack.style.width = "348px";
    objSplit.appendChild(objTrack);
    stage.appendChild(objSplit);
    frame.appendChild(stage);
    document.body.appendChild(frame);
    cleanups.push(() => frame.remove());

    const hostMount = document.createElement("div");
    frame.appendChild(hostMount);
    root = createRoot(hostMount);
    act(() => { root!.render(createElement(BrowserColumnHost)); });

    // Open starts at 0px, animates smoothly to intermediate width, collapses docked objective panel in lockstep, and settles with settled event.
    act(() => { toggleBrowserPane(); });
    const splitEl = frame.querySelector<HTMLElement>(".browser-column-split")!;
    expect(splitEl).not.toBeNull();
    expect(splitEl.classList.contains("is-animating")).toBe(true);
    expect(splitEl.style.width).toBe("0px");
    expect(document.documentElement.dataset.browserPanelMotion).toBe("true");
    expect(desktopFake.pages!.attached.size).toBe(1);

    stepFrame(80);
    const midOpenWidth = Number.parseFloat(splitEl.style.width);
    expect(midOpenWidth).toBeGreaterThan(100);
    expect(midOpenWidth).toBeLessThan(564);
    const midObjWidth = Number.parseFloat(objSplit.style.width);
    expect(midObjWidth).toBeGreaterThan(0);
    expect(midObjWidth).toBeLessThan(348);

    stepFrame(700);
    expect(splitEl.classList.contains("is-animating")).toBe(false);
    expect(splitEl.style.width).toBe("");
    expect(objSplit.style.width).toBe("0px");
    expect(document.documentElement.dataset.browserPanelMotion).toBeUndefined();
    expect(settledEvents).toHaveLength(1);

    // Closing keeps host attached through mid-motion frames and supports mid-close reversal without detach.
    act(() => { closeBrowserSurface(); });
    expect(splitEl.dataset.closing).toBe("true");
    expect(desktopFake.pages!.attached.size).toBe(1);

    stepFrame(80);
    const midCloseWidth = Number.parseFloat(splitEl.style.width);
    expect(midCloseWidth).toBeGreaterThan(0);
    expect(midCloseWidth).toBeLessThan(564);

    // Reversing back open mid-close preserves attachment and smoothly climbs back to settled open.
    act(() => { toggleBrowserPane(); });
    expect(splitEl.dataset.closing).toBeUndefined();
    expect(desktopFake.pages!.attached.size).toBe(1);
    stepFrame(700);
    expect(splitEl.classList.contains("is-animating")).toBe(false);
    expect(settledEvents).toHaveLength(2);

    // Full close from drawer-collapsed state remounts objective panel at 0px reveal, animates smoothly, and cleans up.
    objSplit.remove();
    act(() => { closeBrowserSurface(); });
    const revealedObjSplit = document.createElement("div");
    revealedObjSplit.className = "commodore-objective-panel-split is-animating";
    revealedObjSplit.setAttribute("data-browser-motion-reveal", "true");
    const revealedObjTrack = document.createElement("div");
    revealedObjTrack.className = "commodore-objective-panel-split-track";
    revealedObjTrack.style.width = "348px";
    revealedObjSplit.appendChild(revealedObjTrack);
    stage.appendChild(revealedObjSplit);
    stepFrame(80);
    expect(frame.querySelector(".browser-column-host")).not.toBeNull();
    const midRevealObjWidth = Number.parseFloat(revealedObjSplit.style.width);
    expect(midRevealObjWidth).toBeGreaterThan(0);
    expect(midRevealObjWidth).toBeLessThan(348);
    stepFrame(700);
    expect(frame.querySelector(".browser-column-host")).toBeNull();
    expect(revealedObjSplit.getAttribute("data-browser-motion-reveal")).toBeNull();
    expect(revealedObjSplit.style.width).toBe("");
    expect(desktopFake.pages!.attached.size).toBe(0);
    expect(settledEvents).toHaveLength(3);
  });

  it("keeps an already-compact sidebar steady and smoothly resizes a docked objective panel (408->348px) during C-open", () => {
    cleanups.push(installReducedMotionMock(false));
    const desktopFake = createFakeScreenSlots({ withPages: true });

    let nowMs = 2000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    let nextRaf = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRaf++;
      rafQueue.set(id, cb);
      return id;
    }) as typeof globalThis.requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafQueue.delete(id);
    }) as typeof globalThis.cancelAnimationFrame;
    cleanups.push(() => {
      nowSpy.mockRestore();
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    });

    const stepFrame = (deltaMs: number) => {
      nowMs += deltaMs;
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      act(() => {
        for (const [, cb] of entries) cb(nowMs);
      });
    };

    const frame = document.createElement("div");
    frame.className = "console-layout-frame";
    Object.defineProperty(frame, "clientWidth", { value: 1280, configurable: true });
    const consoleBody = document.createElement("div");
    consoleBody.className = "console-body is-conversation";
    const sideBarEl = document.createElement("aside");
    sideBarEl.className = "objective-records-side-bar is-compact";
    vi.spyOn(sideBarEl, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 72, bottom: 800, width: 72, height: 800, toJSON: () => ({}),
    });
    consoleBody.appendChild(sideBarEl);
    const stage = document.createElement("div");
    stage.className = "conversation-stage";
    const objSplit = document.createElement("div");
    objSplit.className = "commodore-objective-panel-split";
    const objTrack = document.createElement("div");
    objTrack.className = "commodore-objective-panel-split-track";
    objTrack.style.width = "408px";
    const objColumn = document.createElement("div");
    objColumn.className = "commodore-objective-panel-column";
    objColumn.style.width = "380px";
    objTrack.appendChild(objColumn);
    objSplit.appendChild(objTrack);
    stage.appendChild(objSplit);
    consoleBody.appendChild(stage);
    frame.appendChild(consoleBody);
    document.body.appendChild(frame);
    cleanups.push(() => frame.remove());

    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());
    testStorage.storage.device.set(BROWSER_COLUMN_WIDTH_KEY, "340");
    const storage = testStorage.storage.device;
    const hostMount = document.createElement("div");
    frame.appendChild(hostMount);
    root = createRoot(hostMount);
    const surface = { connectionId: "home", surfaceId: "default" };
    act(() => {
      root!.render(createElement(BrowserColumn, {
        pages: desktopFake.slots.pages,
        surface,
        open: false,
        widthStorage: storage,
      }));
    });

    act(() => {
      root!.render(createElement(BrowserColumn, {
        pages: desktopFake.slots.pages,
        surface,
        open: true,
        widthStorage: storage,
      }));
    });

    // Already-compact sidebar must NOT be hijacked back to 280px at p=0.
    expect(consoleBody.dataset.objectivePanelSidebarMotion).toBeUndefined();
    expect(consoleBody.style.getPropertyValue("--objective-panel-sidebar-width")).toBe("");
    // Docked objective panel starts at 408px and smoothly interpolates toward 348px.
    expect(objSplit.style.width).toBe("408px");

    stepFrame(80);
    const midObjWidth = Number.parseFloat(objSplit.style.width);
    expect(midObjWidth).toBeLessThan(408);
    expect(midObjWidth).toBeGreaterThan(348);
    expect(Number.parseFloat(objTrack.style.width)).toBeCloseTo(midObjWidth, 1);
    expect(Number.parseFloat(objColumn.style.width)).toBeCloseTo(midObjWidth - 28, 1);

    stepFrame(700);
    expect(objSplit.style.width).toBe("");
    expect(objTrack.style.width).toBe("348px");
    expect(objColumn.style.width).toBe("320px");
  });
});
