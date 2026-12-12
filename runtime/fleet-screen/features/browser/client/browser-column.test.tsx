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
  resetBrowserSurfaceStateForTests();
});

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
});
