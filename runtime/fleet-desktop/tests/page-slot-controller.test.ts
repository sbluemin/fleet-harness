import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import type { HandlerDetails, Rectangle, WindowOpenHandlerResponse } from "electron";

import { CHROME_BRIDGE_ACTIONS, DETACHED_WINDOW_CHROME_ACTIONS } from "../bridge/chrome.js";
import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  POPUP_LAYER_SLOT_IDS,
  buildPopupSlotUrl,
  type BridgePageHostRequestEvent,
  type BridgePagePresentationEntry,
  type BridgePageViewport,
} from "../bridge/index.js";
import { createScreenPreloadApi, type PreloadIpcClient } from "../preload/api.js";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import type { PageHost } from "../src/browser-views.js";
import { createDesktopState } from "../src/desktop-state.js";
import { createDeviceStorage } from "../src/device-storage.js";
import { createChromeBridgeHandlers } from "../src/browser-chrome-bridge/handlers.js";
import { createOwnScreenController, type OwnScreenWindowLike } from "../src/own-screen-controller.js";
import {
  createPageSlotController,
  type DetachedBrowserWindowHandle,
  type DetachedWindowControlLike,
} from "../src/page-slot-controller.js";
import {
  createPopupLayerPool,
  createPopupLayerPoolRegistry,
  type PopupLayerPool,
  type PopupSlotWebContentsLike,
} from "../src/popup-layer-pool.js";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-page-slot-"));
  tempDirs.push(dir);
  return dir;
}

function makeStubPageHost(name: string): PageHost {
  return {
    isDestroyed: () => false,
    contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    park: vi.fn(),
    present: vi.fn(),
    remove: vi.fn(),
    scale: () => 1,
    reclaimFocus: vi.fn(),
    ...({ name } as object),
  };
}

function makeFakePool(windowId: string, contentBounds: { width: number; height: number }): {
  readonly pool: PopupLayerPool<{ readonly slot: string }>;
  readonly lastActiveBounds: Map<string, Rectangle | null>;
  openAllSlots(): void;
} {
  const openerMainFrame = { url: `${DESKTOP_APP_ORIGIN}/index.html` };
  const lastActiveBounds = new Map<string, Rectangle | null>();
  const pool = createPopupLayerPool<{ readonly slot: string }>({
    windowId,
    openerContents: {
      mainFrame: openerMainFrame,
      isDestroyed: () => false,
      getZoomFactor: () => 1,
    },
    getContentBounds: () => ({ x: 0, y: 0, width: contentBounds.width, height: contentBounds.height }),
    createSlotView: (slot, options) => ({
      view: { slot },
      webContents: options.webContents!,
      setBounds: (rect) => {
        lastActiveBounds.set(slot, { ...rect });
      },
      setVisible: vi.fn(),
      setBackgroundColor: vi.fn(),
    }),
    setPopupPool: vi.fn(),
  });

  const openAllSlots = () => {
    for (const slot of POPUP_LAYER_SLOT_IDS) {
      const response = pool.handleWindowOpen({
        url: buildPopupSlotUrl(DESKTOP_APP_ORIGIN, slot),
        frameName: "",
        features: "",
        disposition: "new-window",
        referrer: { url: "", policy: "no-referrer" },
      });
      if (response && response.action === "allow" && response.createWindow) {
        const guest: PopupSlotWebContentsLike = {
          opener: openerMainFrame,
          isDestroyed: () => false,
          getURL: () => "",
          on: vi.fn(),
          setWindowOpenHandler: (_h: (d: HandlerDetails) => WindowOpenHandlerResponse) => {},
          close: vi.fn(),
        };
        response.createWindow({ webContents: guest as never } as never);
      }
    }
  };

  return { pool, lastActiveBounds, openAllSlots };
}

describe("PageSlotController (own-screen page bounds pass-through & detached window isolation)", () => {
  it("applies pages.attach and pages.setBounds directly into BrowserSurfaceHost.target().page with zero chrome math", () => {
    const popupPools = createPopupLayerPoolRegistry<{ readonly slot: string }>();
    const mainPool = makeFakePool("main", { width: 1200, height: 800 });
    mainPool.openAllSlots();
    popupPools.register("main", mainPool.pool);

    let mainZoom = 1;
    let mainContent: Rectangle = { x: 0, y: 0, width: 1200, height: 800 };
    const mainPageHost = makeStubPageHost("main");

    const viewports: Array<BridgePageViewport | null> = [];
    const presentations: BridgePagePresentationEntry[] = [];
    const hostRequests: BridgePageHostRequestEvent[] = [];
    const refreshed: string[] = [];
    const selectedSpaces: Array<{ spaceId: string }> = [];
    const attachmentReplies: Array<{ requestId: string; accepted: boolean }> = [];

    const controller = createPageSlotController({
      popupPools,
      getMainWindow: () => ({
        windowId: "main",
        pageHost: mainPageHost,
        getContentBounds: () => mainContent,
        getZoomFactor: () => mainZoom,
        isDestroyed: () => false,
      }),
      events: {
        emitViewportChanged: (v) => viewports.push(v),
        emitPresentationChanged: (p) => presentations.push(p),
        emitHostRequest: (r) => hostRequests.push(r),
      },
      onSurfaceChanged: (s) => refreshed.push(`${s.connectionId}:${s.surfaceId}`),
      onSelectSpace: (_s, spaceId) => selectedSpaces.push({ spaceId }),
      onAttachmentResult: (r) => attachmentReplies.push(r),
    });

    const surface = { connectionId: "home", surfaceId: "default" };
    const surfaceHost = controller.createBrowserSurfaceHost(surface);
    const mainCaller = { sender: null, role: "main" as const, windowId: "main", surface: null };

    // Before attach -> target is null
    expect(surfaceHost.target()).toBeNull();
    expect(controller.getPresentation(surface)).toBe("none");

    // Attach passes exact CSS rect directly into target().page (zero strip/rail offsets added)
    expect(
      controller.attach({ ...surface, bounds: { x: 640, y: 52, width: 560, height: 748 } }, mainCaller),
    ).toEqual({ ok: true });
    expect(presentations).toEqual([{ ...surface, presentation: "attached" }]);
    expect(surfaceHost.target()).toEqual({
      host: mainPageHost,
      page: { x: 640, y: 52, width: 560, height: 748 },
    });
    expect(viewports.at(-1)).toEqual({ width: 560, height: 748 });

    // setBounds updates exact rect 1:1
    controller.setBounds({ ...surface, bounds: { x: 580, y: 92, width: 620, height: 708 } }, mainCaller);
    expect(surfaceHost.target()?.page).toEqual({ x: 580, y: 92, width: 620, height: 708 });
    expect(surfaceHost.lastPage()).toEqual({ width: 620, height: 708 });

    // Horizontal dock slide preserves settled page width without right-edge clamping or per-frame viewportChanged IPCs
    controller.setBounds({ ...surface, bounds: { x: 1000, y: 92, width: 620, height: 708 }, sliding: true }, mainCaller);
    expect(surfaceHost.target()?.page).toEqual({ x: 1000, y: 92, width: 620, height: 708 });
    const viewportsAfterSlideStart = viewports.length;
    controller.setBounds({ ...surface, bounds: { x: 820, y: 92, width: 620, height: 708 }, sliding: true }, mainCaller);
    expect(surfaceHost.target()?.page).toEqual({ x: 820, y: 92, width: 620, height: 708 });
    expect(viewports.length).toBe(viewportsAfterSlideStart);
    // Fully offscreen to the right during slide stays parked (target === null)
    controller.setBounds({ ...surface, bounds: { x: 1200, y: 92, width: 620, height: 708 }, sliding: true }, mainCaller);
    expect(surfaceHost.target()).toBeNull();
    // Settling without sliding restores exact non-sliding bounds
    controller.setBounds({ ...surface, bounds: { x: 580, y: 92, width: 620, height: 708 } }, mainCaller);
    expect(surfaceHost.target()?.page).toEqual({ x: 580, y: 92, width: 620, height: 708 });

    // Zoom 1.5 scales CSS rect and clamps strictly to window content bounds (1200x800)
    mainZoom = 1.5;
    controller.notifyMainWindowZoomChanged(1.5);
    expect(surfaceHost.target()?.page).toEqual({ x: 870, y: 138, width: 330, height: 662 });

    // selectSpace, setForwardedShortcuts, attachmentResult
    controller.selectSpace({ ...surface, spaceId: "research" }, mainCaller);
    expect(controller.getSpaceId(surface)).toBe("research");
    expect(selectedSpaces).toEqual([{ spaceId: "research" }]);

    controller.setForwardedShortcuts({ chords: ["Mod+K", "Mod+Shift+P"] }, mainCaller);
    expect(controller.getForwardedShortcuts()).toEqual(["Mod+K", "Mod+Shift+P"]);

    controller.attachmentResult({ requestId: "att-1", accepted: true }, mainCaller);
    expect(attachmentReplies).toEqual([{ requestId: "att-1", accepted: true }]);

    // Detach hides from main pane while preserving lastPage()
    controller.detach(surface, mainCaller);
    expect(controller.getPresentation(surface)).toBe("none");
    expect(surfaceHost.target()).toBeNull();
    expect(surfaceHost.lastPage()).toEqual({ width: 330, height: 662 });
    expect(refreshed.length).toBeGreaterThan(0);
    // surfaceHost.refresh() is called from browserHost.refresh() and must not re-enter onSurfaceChanged
    const refreshedBeforeHostRefresh = refreshed.length;
    surfaceHost.refresh();
    expect(refreshed.length).toBe(refreshedBeforeHostRefresh);
    expect(hostRequests).toEqual([]);

    controller.dispose();
  });

  it("isolates detached browser windows (own popup pool, surface-bound setBounds, window controls) and follows Contract §6.4 Rule 5 on OS close", () => {
    const popupPools = createPopupLayerPoolRegistry<{ readonly slot: string }>();
    const mainPool = makeFakePool("main", { width: 1200, height: 800 });
    mainPool.openAllSlots();
    popupPools.register("main", mainPool.pool);

    const eventsOrder: string[] = [];
    const mainPageHost = makeStubPageHost("main");
    const detachedCallbacks = new Map<string, { onClosed: () => void; detachBridge: ReturnType<typeof vi.fn>; closeDocument: ReturnType<typeof vi.fn>; win: DetachedWindowControlLike & { minimized: boolean; focused: boolean; destroyed: boolean } }>();

    const controller = createPageSlotController<{ readonly slot: string }>({
      popupPools,
      getMainWindow: () => ({
        windowId: "main",
        pageHost: mainPageHost,
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        getZoomFactor: () => 1,
        isDestroyed: () => false,
      }),
      events: {
        emitViewportChanged: () => {},
        emitPresentationChanged: (p) => eventsOrder.push(`presentation:${p.surfaceId}:${p.presentation}`),
        emitHostRequest: (r) => eventsOrder.push(`hostRequest:${r.surfaceId}:${r.action}`),
      },
      createDetachedWindow: ({ windowId, onClosed }) => {
        const fakePool = makeFakePool(windowId, { width: 900, height: 700 });
        fakePool.openAllSlots();
        const win = {
          minimized: false,
          focused: false,
          destroyed: false,
          isDestroyed: () => win.destroyed,
          isMinimized: () => win.minimized,
          isMaximized: () => false,
          isFullScreen: () => false,
          minimize: () => { win.minimized = true; },
          maximize: vi.fn(),
          unmaximize: vi.fn(),
          restore: () => { win.minimized = false; },
          show: vi.fn(),
          focus: () => { win.focused = true; },
          close: () => {
            win.destroyed = true;
            onClosed();
          },
        };
        const detachBridge = vi.fn();
        const closeDocument = vi.fn();
        detachedCallbacks.set(windowId, { onClosed, detachBridge, closeDocument, win });
        const handle: DetachedBrowserWindowHandle<{ readonly slot: string }> = {
          windowId,
          window: win,
          pageHost: makeStubPageHost(windowId),
          popupPool: fakePool.pool,
          getContentBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }),
          getZoomFactor: () => 1,
          detachBridge,
          closeDocument,
        };
        return handle;
      },
    });

    const surfaceA = { connectionId: "home", surfaceId: "s-a" };
    const surfaceB = { connectionId: "home", surfaceId: "s-b" };
    const opened = controller.openDetachedWindow(surfaceA);
    expect(opened).toEqual({ ok: true, windowId: "detached-1" });
    expect(controller.getPresentation(surfaceA)).toBe("detached");

    const detachedCallerA = { sender: null, role: "detached" as const, windowId: "detached-1", surface: surfaceA };
    const mainCaller = { sender: null, role: "main" as const, windowId: "main", surface: null };

    // Detached window sets its own surface bounds -> succeeds and targets detached PageHost
    controller.setBounds({ ...surfaceA, bounds: { x: 0, y: 52, width: 900, height: 648 } }, detachedCallerA);
    expect(controller.getTargetForSurface(surfaceA)?.page).toEqual({ x: 0, y: 52, width: 900, height: 648 });

    // Detached window attempting to set bounds of another surface -> rejected
    expect(() =>
      controller.setBounds({ ...surfaceB, bounds: { x: 0, y: 52, width: 900, height: 648 } }, detachedCallerA),
    ).toThrow("bridge_rejected:unauthorized_frame");

    // Detached window moving its own popup slots NEVER touches main window's popup pool
    controller.setPopupSlots(
      { slots: [{ slot: "primary", rect: { x: 0, y: 52, width: 900, height: 648 }, zIndex: 10, inputMode: "hold" }] },
      detachedCallerA,
    );
    expect(popupPools.get("detached-1")?.snapshot().find((s) => s.slot === "primary")?.active).toBe(true);
    expect(popupPools.get("main")?.snapshot().find((s) => s.slot === "primary")?.active).toBe(false);

    // pages.detach from main leaves the independent detached window open
    controller.detach(surfaceA, mainCaller);
    expect(controller.getPresentation(surfaceA)).toBe("detached");

    // focusWindow unminimizes and focuses detached window
    const rec = detachedCallbacks.get("detached-1")!;
    rec.win.minimize();
    expect(rec.win.minimized).toBe(true);
    controller.focusWindow(surfaceA, mainCaller);
    expect(rec.win.minimized).toBe(false);
    expect(rec.win.focused).toBe(true);

    // OS close cleans up detached pool + bridge and emits presentationChanged("none") BEFORE hostRequest("show")
    eventsOrder.length = 0;
    rec.win.close();
    expect(rec.detachBridge).toHaveBeenCalledOnce();
    expect(rec.closeDocument).toHaveBeenCalledOnce();
    expect(popupPools.get("detached-1")).toBeNull();
    expect(controller.getPresentation(surfaceA)).toBe("none");
    expect(eventsOrder).toEqual(["presentation:s-a:none", "hostRequest:s-a:show"]);

    // Contract v0.46 PageSlot.closeWindow:
    // 1. On a "none" surface -> strict no-op (no events)
    eventsOrder.length = 0;
    expect(controller.closeWindow(surfaceA, mainCaller)).toEqual({ ok: true });
    expect(eventsOrder).toEqual([]);

    // 2. On an "attached" surface -> strict no-op (does not detach or emit)
    controller.attach({ ...surfaceA, bounds: { x: 640, y: 52, width: 560, height: 748 } }, mainCaller);
    eventsOrder.length = 0;
    expect(controller.closeWindow(surfaceA, mainCaller)).toEqual({ ok: true });
    expect(controller.getPresentation(surfaceA)).toBe("attached");
    expect(eventsOrder).toEqual([]);

    // 3. On a "detached" surface -> closes detached window with exact OS-close outcome (presentationChanged("none") -> hostRequest("show"))
    const reopened = controller.openDetachedWindow(surfaceA);
    expect(reopened).toEqual({ ok: true, windowId: "detached-2" });
    const rec2 = detachedCallbacks.get("detached-2")!;
    eventsOrder.length = 0;
    expect(controller.closeWindow(surfaceA, mainCaller)).toEqual({ ok: true });
    expect(rec2.win.destroyed).toBe(true);
    expect(rec2.detachBridge).toHaveBeenCalledOnce();
    expect(rec2.closeDocument).toHaveBeenCalledOnce();
    expect(popupPools.get("detached-2")).toBeNull();
    expect(controller.getPresentation(surfaceA)).toBe("none");
    expect(eventsOrder).toEqual(["presentation:s-a:none", "hostRequest:s-a:show"]);

    // 4. Detached caller invoking pages.closeWindow is rejected
    expect(() => controller.closeWindow(surfaceA, detachedCallerA)).toThrow("bridge_rejected:unauthorized_frame");

    controller.dispose();
  });

  it("narrows detached preload API and detached bootstrap (theme-only storage, view-pool mode, zero secrets, detached window controls)", async () => {
    const dir = makeTempDir();
    const desktopState = createDesktopState(path.join(dir, "state.json"));
    const deviceStorage = createDeviceStorage(path.join(dir, "storage.json"));
    deviceStorage.applyEntries([
      { key: "fleet-console.theme-hint", value: "light" },
      { key: "fleet-console.last-dark-theme", value: "obsidian" },
      { key: "c:remote-1:draft-secret", value: "MUST_NOT_LEAK_TO_DETACHED" },
    ]);

    const mainClose = vi.fn();
    const detachedClose = vi.fn();
    const fakeMainWin: OwnScreenWindowLike = {
      base: {
        isDestroyed: () => false,
        isFullScreen: () => false,
        isMaximized: () => false,
        isFocused: () => true,
        minimize: vi.fn(),
        maximize: vi.fn(),
        unmaximize: vi.fn(),
        close: mainClose,
        setBackgroundColor: vi.fn(),
        on: vi.fn(),
        removeListener: vi.fn(),
      },
      consoleView: { setBackgroundColor: vi.fn() },
      consoleContents: { isDestroyed: () => false, getZoomFactor: () => 1 },
    };

    const popupPools = createPopupLayerPoolRegistry();
    const pageSlots = createPageSlotController({
      popupPools,
      getMainWindow: () => null,
      events: { emitViewportChanged: () => {}, emitPresentationChanged: () => {}, emitHostRequest: () => {} },
      createDetachedWindow: ({ windowId }) => ({
        windowId,
        window: {
          isDestroyed: () => false,
          isMinimized: () => false,
          isMaximized: () => false,
          isFullScreen: () => false,
          minimize: vi.fn(),
          maximize: vi.fn(),
          unmaximize: vi.fn(),
          restore: vi.fn(),
          show: vi.fn(),
          focus: vi.fn(),
          close: detachedClose,
        },
        pageHost: makeStubPageHost(windowId),
        popupPool: makeFakePool(windowId, { width: 800, height: 600 }).pool as never,
        getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
        getZoomFactor: () => 1,
        detachBridge: vi.fn(),
        closeDocument: vi.fn(),
      }),
    });
    const opened = pageSlots.openDetachedWindow({ connectionId: "home", surfaceId: "default" });

    const chromeBundle = createChromeBridgeHandlers({
      resolver: { find: () => null },
      pageEvents: { emitPresentationChanged: () => {}, emitHostRequest: () => {}, emitAttachment: () => {} },
      lang: () => "ko",
    });

    const own = createOwnScreenController({
      platform: "darwin",
      appVersion: "0.49.2",
      initialLocale: "ko",
      deviceStorage,
      desktopState,
      openExternal: async () => {},
      getWindow: () => fakeMainWin,
      pages: pageSlots,
      chrome: chromeBundle,
    });

    // Main bootstrap declares view-pool mode with the 4 fixed slots
    const mainBootstrap = own.getBootstrapData();
    expect(mainBootstrap.popupLayer).toEqual({
      mode: "view-pool",
      slots: [...POPUP_LAYER_SLOT_IDS],
    });

    // Detached bootstrap contains ONLY theme storage keys, never general screen storage
    const detachedCaller = {
      sender: null,
      role: "detached" as const,
      windowId: opened.windowId!,
      surface: { connectionId: "home", surfaceId: "default" },
    };
    const detachedBootstrap = own.getDetachedBootstrapData(detachedCaller);
    expect(detachedBootstrap.document).toBe("browser-window");
    expect(detachedBootstrap.popupLayer).toEqual({
      mode: "view-pool",
      slots: [...POPUP_LAYER_SLOT_IDS],
    });
    expect(detachedBootstrap.storage.entries).toEqual({
      "fleet-console.theme-hint": "light",
      "fleet-console.last-dark-theme": "obsidian",
    });
    expect(JSON.stringify(detachedBootstrap)).not.toContain("MUST_NOT_LEAK_TO_DETACHED");

    // shell.windowClose from detached caller closes ONLY the detached window, NEVER the main window
    await own.handlers["shell.windowClose"]({}, detachedCaller);
    expect(detachedClose).toHaveBeenCalledOnce();
    expect(mainClose).not.toHaveBeenCalled();

    // Detached preload API exposes ONLY narrowed detached domains (no connections, no shell, no pages.attach, no chrome.detach)
    const invokeSpy = vi.fn(async () => ({ ok: true }));
    const ipc: PreloadIpcClient = {
      sendSync: (ch) => (ch === BRIDGE_BOOTSTRAP_CHANNEL ? detachedBootstrap : null),
      invoke: invokeSpy,
      on: (ch) => { expect(ch).toBe(BRIDGE_EVENT_CHANNEL); },
    };
    const detachedApi = createScreenPreloadApi(ipc) as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(detachedApi).sort()).toEqual(["bootstrap", "chrome", "on", "pages", "popups", "window"]);
    expect("connections" in detachedApi).toBe(false);
    expect("shell" in detachedApi).toBe(false);
    expect(Object.keys(detachedApi.pages!)).toEqual(["setBounds"]);
    expect(Object.keys(detachedApi.popups!).sort()).toEqual(["completeToastMouse", "setSlots", "setState"]);
    expect(Object.keys(detachedApi.window!).sort()).toEqual(["close", "minimize", "toggleMaximize"]);
    expect("detach" in detachedApi.chrome!).toBe(false);
    for (const [key, spec] of Object.entries(CHROME_BRIDGE_ACTIONS)) {
      expect(key in detachedApi.chrome!).toBe(DETACHED_WINDOW_CHROME_ACTIONS.has(spec.name));
    }

    await (detachedApi.window!.close as () => Promise<unknown>)();
    expect(invokeSpy).toHaveBeenLastCalledWith(BRIDGE_CALL_CHANNEL, "shell.windowClose", {});

    pageSlots.dispose();
    own.dispose();
  });

  it("breaks browserHost.refresh -> surface.refresh -> onSurfaceChanged reentrancy with zero recursive calls", () => {
    const pools = createPopupLayerPoolRegistry<never>();
    let refreshCount = 0;
    let placesCount = 0;
    let surfaceChangedCount = 0;
    let host!: ReturnType<typeof controller.createBrowserSurfaceHost>;

    const simulateBrowserHostRefresh = (): void => {
      refreshCount += 1;
      if (refreshCount > 10) {
        throw new Error("infinite_refresh_reentrancy");
      }
      // Mirrors browser-views.ts:1357 `refresh() { deps.surface.refresh(); for (const entry of live.values()) place(entry); }`
      host.refresh();
      placesCount += 1;
    };

    const controller = createPageSlotController<never>({
      popupPools: pools,
      getMainWindow: () => ({
        windowId: "main",
        pageHost: makeStubPageHost("main"),
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        getZoomFactor: () => 1,
        isDestroyed: () => false,
      }),
      events: {
        emitViewportChanged: () => {},
        emitPresentationChanged: () => {},
        emitHostRequest: () => {},
        emitAttachment: () => {},
      },
      onSurfaceChanged: () => {
        surfaceChangedCount += 1;
        // Mirrors main.ts `onSurfaceChanged`: calls `browserHost.places()` only (never `browserHost.refresh()`).
        placesCount += 1;
      },
    });
    const surface = { connectionId: "home", surfaceId: "global" };
    host = controller.createBrowserSurfaceHost(surface);

    // 1) Calling browserHost.refresh() -> surface.refresh() MUST NOT re-enter onSurfaceChanged or browserHost.refresh().
    simulateBrowserHostRefresh();
    expect(refreshCount).toBe(1);
    expect(surfaceChangedCount).toBe(0);
    expect(placesCount).toBe(1);

    // 2) Surface mutations (`pages.attach` / `pages.setBounds`) notify onSurfaceChanged once each without invoking browserHost.refresh().
    const mainCaller = { sender: null, role: "main" as const, windowId: "main", surface: null };
    controller.attach({ ...surface, bounds: { x: 640, y: 52, width: 560, height: 748 } }, mainCaller);
    controller.setBounds({ ...surface, bounds: { x: 600, y: 52, width: 600, height: 748 } }, mainCaller);
    expect(surfaceChangedCount).toBe(2);
    expect(refreshCount).toBe(1);
    expect(placesCount).toBe(3);
    expect(host.target()?.page).toEqual({ x: 600, y: 52, width: 600, height: 748 });

    controller.dispose();
  });

  it("evicts all surfaces and closes detached windows for a torn-down connection on closeConnection (M15)", () => {
    const pools = createPopupLayerPoolRegistry<{ readonly slot: string }>();
    const closedDocs: string[] = [];
    const viewports: Array<{ width: number; height: number } | null> = [];
    const controller = createPageSlotController<{ readonly slot: string }>({
      popupPools: pools,
      getMainWindow: () => ({
        windowId: "main",
        pageHost: makeStubPageHost("main"),
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        getZoomFactor: () => 1,
        isDestroyed: () => false,
      }),
      createDetachedWindow: ({ windowId }) => ({
        windowId,
        window: {
          isDestroyed: () => false,
          isMinimized: () => false,
          isMaximized: () => false,
          isFullScreen: () => false,
          minimize: () => {},
          maximize: () => {},
          unmaximize: () => {},
          restore: () => {},
          show: () => {},
          focus: () => {},
          close: () => {},
        },
        pageHost: makeStubPageHost(windowId),
        popupPool: makeFakePool(windowId, { width: 800, height: 600 }).pool,
        getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
        getZoomFactor: () => 1,
        detachBridge: () => {},
        closeDocument: () => { closedDocs.push(windowId); },
      }),
      events: {
        emitViewportChanged: (v) => { viewports.push(v); },
        emitPresentationChanged: () => {},
        emitHostRequest: () => {},
        emitAttachment: () => {},
      },
    });

    const mainCaller = { sender: null, role: "main" as const, windowId: "main", surface: null };
    const surfA1 = { connectionId: "conn-a", surfaceId: "s1" };
    const surfA2 = { connectionId: "conn-a", surfaceId: "s2" };
    const surfB = { connectionId: "conn-b", surfaceId: "s1" };

    controller.attach({ ...surfA1, bounds: { x: 0, y: 0, width: 500, height: 500 } }, mainCaller);
    const detached = controller.openDetachedWindow(surfA2);
    expect(detached.ok).toBe(true);
    controller.createBrowserSurfaceHost(surfB);
    expect(controller.getPresentation(surfA1)).toBe("attached");
    expect(controller.getPresentation(surfA2)).toBe("detached");

    controller.closeConnection("conn-a");
    expect(controller.getPresentation(surfA1)).toBe("none");
    expect(controller.getPresentation(surfA2)).toBe("none");
    expect(controller.getLastPageForSurface(surfA1)).toBeNull();
    expect(closedDocs).toEqual([detached.windowId]);
    expect(viewports.at(-1)).toBeNull();
    expect(controller.getBootstrapPages().presentations).toEqual([]);

    controller.attach({ ...surfB, bounds: { x: 0, y: 0, width: 400, height: 400 } }, mainCaller);
    expect(controller.getPresentation(surfB)).toBe("attached");
    controller.dispose();
  });
});
