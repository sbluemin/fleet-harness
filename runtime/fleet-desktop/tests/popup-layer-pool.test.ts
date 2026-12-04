import { describe, expect, it, vi } from "vitest";
import type { HandlerDetails, Rectangle, WebContentsView, WindowOpenHandlerResponse } from "electron";

import {
  BRIDGE_CALL_CHANNEL,
  POPUPS_BRIDGE_ACTIONS,
  POPUP_LAYER_SLOT_IDS,
  buildPopupSlotUrl,
  createBridgeActionRegistry,
} from "../bridge/index.js";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import {
  createElectronPopupSlotView,
  createPopupLayerPool,
  createPopupLayerPoolRegistry,
  sanitizePopupSlotWebPreferences,
  type PopupHostWindowLike,
  type PopupOpenerWebContentsLike,
  type PopupSlotViewLike,
  type PopupSlotWebContentsLike,
} from "../src/popup-layer-pool.js";
import {
  createScreenBridgeDispatcher,
  type BridgeIpcMainInvokeEvent,
  type BridgeIpcMainLike,
  type BridgeSenderFrame,
  type BridgeWebContents,
} from "../src/screen-bridge.js";
import { createDesktopViewStack } from "../src/shell-window.js";
import { applyOwnScreenWindowPolicy } from "../src/window-policy.js";

class FakeEventEmitter {
  private readonly listeners = new Map<string, Array<(...args: any[]) => void>>();

  on(event: string, listener: (...args: any[]) => void): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }

  once(event: string, listener: (...args: any[]) => void): this {
    const wrapper = (...args: any[]) => {
      this.removeListener(event, wrapper);
      listener(...args);
    };
    return this.on(event, wrapper);
  }

  removeListener(event: string, listener: (...args: any[]) => void): this {
    const list = this.listeners.get(event);
    if (!list) return this;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
    return this;
  }

  emit(event: string, ...args: any[]): void {
    const list = [...(this.listeners.get(event) ?? [])];
    for (const listener of list) listener(...args);
  }
}

class FakeSlotWebContents extends FakeEventEmitter implements PopupSlotWebContentsLike {
  readonly opener: unknown;
  destroyed = false;
  closeCalls = 0;
  zoomFactor = 1;
  currentUrl = "";
  windowOpenHandler: ((details: HandlerDetails) => WindowOpenHandlerResponse) | null = null;
  readonly mainFrame: BridgeSenderFrame;

  constructor(url: string, opener: unknown) {
    super();
    this.opener = opener;
    this.mainFrame = { url, origin: DESKTOP_APP_ORIGIN, send: vi.fn() };
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  getURL(): string {
    return this.currentUrl;
  }

  setWindowOpenHandler(handler: (details: HandlerDetails) => WindowOpenHandlerResponse): void {
    this.windowOpenHandler = handler;
  }

  setZoomFactor(factor: number): void {
    this.zoomFactor = factor;
  }

  close(): void {
    this.closeCalls += 1;
    if (!this.destroyed) {
      this.destroyed = true;
      this.emit("destroyed");
    }
  }
}

class FakeOpenerWebContents extends FakeEventEmitter implements PopupOpenerWebContentsLike {
  mainFrame: { url: string } | null;
  destroyed = false;
  zoomFactor = 1;
  windowOpenHandler: ((details: HandlerDetails) => WindowOpenHandlerResponse) | null = null;
  readonly session = {
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
  };

  constructor(url = `${DESKTOP_APP_ORIGIN}/index.html`) {
    super();
    this.mainFrame = { url };
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  getZoomFactor(): number {
    return this.zoomFactor;
  }

  setWindowOpenHandler(handler: (details: HandlerDetails) => WindowOpenHandlerResponse): void {
    this.windowOpenHandler = handler;
  }
}

interface FakeSlotView {
  readonly id: string;
  readonly webContents: FakeSlotWebContents;
  readonly boundsHistory: Rectangle[];
  bounds: Rectangle | null;
  visible: boolean;
  backgroundColor: string | null;
  readonly sanitizedPrefs: ReturnType<typeof sanitizePopupSlotWebPreferences>;
  getBounds(): Rectangle;
  getVisible(): boolean;
}

function makeDetails(
  url: string,
  extra: Partial<HandlerDetails & { readonly frame?: unknown }> = {},
): HandlerDetails & { readonly frame?: unknown } {
  return {
    url,
    frameName: "",
    features: "",
    disposition: "new-window",
    referrer: { url: "", policy: "no-referrer" },
    ...extra,
  };
}

function createFakeStack() {
  const children: unknown[] = [];
  const base = {
    contentView: {
      addChildView(view: unknown, index?: number) {
        const existing = children.indexOf(view);
        if (existing >= 0) children.splice(existing, 1);
        if (index === undefined || index >= children.length) {
          children.push(view);
        } else {
          children.splice(index, 0, view);
        }
      },
      removeChildView(view: unknown) {
        const existing = children.indexOf(view);
        if (existing >= 0) children.splice(existing, 1);
      },
    },
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
  };
  const consoleWebContents = {
    isDestroyed: () => false,
    focus: vi.fn(),
    sendInputEvent: vi.fn(),
  };
  let consoleBounds: Rectangle = { x: 0, y: 0, width: 1200, height: 800 };
  const consoleView = {
    id: "consoleView",
    webContents: consoleWebContents,
    setBounds: vi.fn((rect: Rectangle) => {
      consoleBounds = { ...rect };
    }),
    getBounds: () => ({ ...consoleBounds }),
    getVisible: () => true,
  } as unknown as WebContentsView;
  const stack = createDesktopViewStack(base as never, consoleView);
  return { stack, children, consoleView, consoleWebContents };
}

function createPoolFixture(options: {
  readonly windowId?: string;
  readonly contentBounds?: { width: number; height: number };
  readonly openerUrl?: string;
} = {}) {
  let contentBounds: Rectangle = {
    x: 0,
    y: 0,
    width: options.contentBounds?.width ?? 1200,
    height: options.contentBounds?.height ?? 800,
  };
  const opener = new FakeOpenerWebContents(options.openerUrl ?? `${DESKTOP_APP_ORIGIN}/index.html`);
  const hostWindow = new FakeEventEmitter() as FakeEventEmitter & PopupHostWindowLike;
  hostWindow.isDestroyed = () => false;
  hostWindow.getContentBounds = () => contentBounds;

  const { stack, children, consoleView, consoleWebContents } = createFakeStack();
  const createdViews: FakeSlotView[] = [];

  const pool = createPopupLayerPool<FakeSlotView>({
    windowId: options.windowId ?? "main-1",
    openerContents: opener,
    hostWindow,
    getContentBounds: () => contentBounds,
    getZoomFactor: () => opener.zoomFactor,
    createSlotView: (slotId, createOptions, sanitized) => {
      const wc = createOptions.webContents as FakeSlotWebContents;
      const view: FakeSlotView = {
        id: `slot:${slotId}#${createdViews.length + 1}`,
        webContents: wc,
        boundsHistory: [],
        bounds: null,
        visible: false,
        backgroundColor: null,
        sanitizedPrefs: sanitized,
        getBounds() {
          return this.bounds ? { ...this.bounds } : { x: 0, y: 0, width: 0, height: 0 };
        },
        getVisible() {
          return this.visible;
        },
      };
      createdViews.push(view);
      const handle: PopupSlotViewLike<FakeSlotView> = {
        view,
        webContents: wc,
        setBounds(rect) {
          view.bounds = { ...rect };
          view.boundsHistory.push({ ...rect });
        },
        setVisible(visible) {
          view.visible = visible;
        },
        setBackgroundColor(color) {
          view.backgroundColor = color;
        },
      };
      return handle;
    },
    setPopupPool: (next) => {
      stack.setPopupPool(
        next as { readonly parked: readonly WebContentsView[]; readonly active: readonly WebContentsView[] } | null,
      );
    },
    resolvePointerTargetBelow: (sourceView, point) =>
      stack.resolvePointerTargetBelow(sourceView as unknown as WebContentsView, point),
  });

  applyOwnScreenWindowPolicy(opener as never, {
    allowPopupWindowOpen: (details) => pool.handleWindowOpen(details),
  });

  const openSlot = (
    url: string,
    opts: {
      readonly openerFrame?: unknown;
      readonly omitOpener?: boolean;
      readonly detailsFrame?: unknown;
      readonly incomingWebPreferences?: Record<string, unknown>;
    } = {},
  ) => {
    const response = opener.windowOpenHandler!(makeDetails(url, opts.detailsFrame !== undefined ? { frame: opts.detailsFrame } : {}));
    if (response.action !== "allow" || !response.createWindow) {
      return { response, guest: null };
    }
    const guestOpener = opts.omitOpener
      ? undefined
      : opts.openerFrame !== undefined
        ? opts.openerFrame
        : opener.mainFrame;
    const guest = new FakeSlotWebContents(url, guestOpener);
    response.createWindow({
      webContents: guest as never,
      webPreferences: (opts.incomingWebPreferences ?? { preload: "/leaked/preload.cjs", nodeIntegration: true }) as never,
    } as never);
    return { response, guest };
  };

  return {
    pool,
    opener,
    hostWindow,
    stack,
    children,
    consoleView,
    consoleWebContents,
    createdViews,
    openSlot,
    setContentBounds(next: { width: number; height: number }) {
      contentBounds = { x: 0, y: 0, width: next.width, height: next.height };
    },
  };
}

describe("PopupLayerPool (window.open createWindow 4-slot pool)", () => {
  it("allows only exact fleet-desktop://app/popup.html?slot=<fixed-4> from mainFrame and denies every other window.open", async () => {
    const fx = createPoolFixture();

    // Disallowed paths, schemes, extra query params, hashes, unknown slots -> all denied
    const deniedUrls = [
      `${DESKTOP_APP_ORIGIN}/popup.html`,
      `${DESKTOP_APP_ORIGIN}/index.html`,
      `${DESKTOP_APP_ORIGIN}/other.html?slot=primary`,
      `${DESKTOP_APP_ORIGIN}/popup.html/extra?slot=primary`,
      `${DESKTOP_APP_ORIGIN}/popup.html?slot=unknown`,
      `${DESKTOP_APP_ORIGIN}/popup.html?slot=primary&extra=1`,
      `${DESKTOP_APP_ORIGIN}/popup.html?slot=primary&slot=guard`,
      `${DESKTOP_APP_ORIGIN}/popup.html?slot=primary#hash`,
      "https://evil.example/popup.html?slot=primary",
      "http://127.0.0.1:4310/popup.html?slot=primary",
      "file:///popup.html?slot=primary",
      "about:blank",
      "javascript:void(0)",
    ];
    for (const url of deniedUrls) {
      expect(fx.openSlot(url).response).toEqual({ action: "deny" });
    }
    expect(fx.createdViews).toHaveLength(0);
    expect(fx.pool.slotCount()).toBe(0);

    // Non-main-frame details.frame rejected immediately before createWindow
    const subframe = { url: `${DESKTOP_APP_ORIGIN}/sub.html` };
    expect(fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "primary"), { detailsFrame: subframe }).response).toEqual({
      action: "deny",
    });
    expect(fx.createdViews).toHaveLength(0);

    // Electron 43.1.0 path: subframe opener in options.webContents.opener rejected inside createWindow and closed
    const subResult = fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "primary"), { openerFrame: subframe });
    await Promise.resolve();
    expect(fx.createdViews).toHaveLength(0);
    expect(fx.pool.slotCount()).toBe(0);
    expect(subResult.guest?.closeCalls).toBe(1);

    // Fail-closed: missing (undefined) guest.opener is ALSO rejected and closed without creating a view
    const missingOpenerResult = fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "primary"), { omitOpener: true });
    await Promise.resolve();
    expect(fx.createdViews).toHaveLength(0);
    expect(fx.pool.slotCount()).toBe(0);
    expect(missingOpenerResult.guest?.closeCalls).toBe(1);

    // Non-app opener mainFrame rejected
    fx.opener.mainFrame = { url: "https://evil.example/" };
    expect(fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "primary")).response).toEqual({ action: "deny" });
    fx.opener.mainFrame = { url: `${DESKTOP_APP_ORIGIN}/index.html` };

    // Valid 4 fixed slots open cleanly and reuse opener's webContents
    for (const slot of POPUP_LAYER_SLOT_IDS) {
      const opened = fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, slot));
      expect(opened.response.action).toBe("allow");
      expect(opened.guest?.closeCalls).toBe(0);
    }
    expect(fx.createdViews).toHaveLength(4);
    expect(fx.pool.slotCount()).toBe(4);

    // Duplicate open of an already-live slot is denied and never creates a second view
    expect(fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "primary")).response).toEqual({ action: "deny" });
    expect(fx.createdViews).toHaveLength(4);
    expect(fx.pool.slotCount()).toBe(4);

    fx.pool.dispose();
  });

  it("enforces hardened webPreferences (no preload, no nodeIntegration, sandbox + contextIsolation), locks navigation/redirects/nested popups, and keeps slots unregistered from screen-bridge", async () => {
    const fx = createPoolFixture();

    // Main NEVER constructs a chrome WebContentsView without options.webContents from window.open
    expect(() =>
      createElectronPopupSlotView(
        vi.fn() as never,
        {} as never,
        sanitizePopupSlotWebPreferences(),
      ),
    ).toThrow("popup_layer_opener_webcontents_required");

    const primarySlotUrl = buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "primary");
    const openPrimary = fx.openSlot(primarySlotUrl, {
      incomingWebPreferences: {
        preload: "/attacker/preload.cjs",
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false,
        webSecurity: false,
        webviewTag: true,
      },
    });
    expect(openPrimary.response.action).toBe("allow");
    const overridePrefs =
      openPrimary.response.action === "allow"
        ? openPrimary.response.overrideBrowserWindowOptions?.webPreferences
        : undefined;
    expect(overridePrefs).toBeDefined();
    expect("preload" in (overridePrefs ?? {})).toBe(false);
    expect(overridePrefs?.nodeIntegration).toBe(false);
    expect(overridePrefs?.contextIsolation).toBe(true);
    expect(overridePrefs?.sandbox).toBe(true);
    expect(overridePrefs?.webSecurity).toBe(true);
    expect(overridePrefs?.webviewTag).toBe(false);

    const primaryView = fx.createdViews[0]!;
    expect("preload" in primaryView.sanitizedPrefs).toBe(false);
    expect(primaryView.sanitizedPrefs.preload).toBeUndefined();
    expect(primaryView.sanitizedPrefs.nodeIntegration).toBe(false);
    expect(primaryView.sanitizedPrefs.nodeIntegrationInWorker).toBe(false);
    expect(primaryView.sanitizedPrefs.nodeIntegrationInSubFrames).toBe(false);
    expect(primaryView.sanitizedPrefs.contextIsolation).toBe(true);
    expect(primaryView.sanitizedPrefs.sandbox).toBe(true);
    expect(primaryView.sanitizedPrefs.webSecurity).toBe(true);
    expect(primaryView.sanitizedPrefs.webviewTag).toBe(false);
    expect(primaryView.sanitizedPrefs.backgroundThrottling).toBe(false);

    // Initial Chromium load from blank to the exact slot URL emits both will-frame-navigate and will-navigate;
    // both are allowed once for that initial load, and every subsequent or non-slot navigation is blocked.
    const initialFrameNavEv = { preventDefault: vi.fn(), url: primarySlotUrl, isMainFrame: true };
    primaryView.webContents.emit("will-frame-navigate", initialFrameNavEv);
    expect(initialFrameNavEv.preventDefault).not.toHaveBeenCalled();

    const initialNavEv = { preventDefault: vi.fn() };
    primaryView.webContents.emit("will-navigate", initialNavEv, primarySlotUrl);
    expect(initialNavEv.preventDefault).not.toHaveBeenCalled();
    primaryView.webContents.currentUrl = primarySlotUrl;
    primaryView.webContents.emit("did-finish-load");

    const secondNavSameUrlEv = { preventDefault: vi.fn() };
    primaryView.webContents.emit("will-navigate", secondNavSameUrlEv, primarySlotUrl);
    expect(secondNavSameUrlEv.preventDefault).toHaveBeenCalledOnce();

    const navEv = { preventDefault: vi.fn() };
    primaryView.webContents.emit("will-navigate", navEv, `${DESKTOP_APP_ORIGIN}/index.html`);
    expect(navEv.preventDefault).toHaveBeenCalledOnce();

    const frameNavRelayEv = { preventDefault: vi.fn(), url: `${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil`, isMainFrame: true };
    primaryView.webContents.emit("will-frame-navigate", frameNavRelayEv);
    expect(frameNavRelayEv.preventDefault).toHaveBeenCalledOnce();

    const frameNavSubEv = { preventDefault: vi.fn(), url: primarySlotUrl, isMainFrame: false };
    primaryView.webContents.emit("will-frame-navigate", frameNavSubEv);
    expect(frameNavSubEv.preventDefault).toHaveBeenCalledOnce();

    const redirectEv = { preventDefault: vi.fn() };
    primaryView.webContents.emit("will-redirect", redirectEv, "https://evil.example/");
    expect(redirectEv.preventDefault).toHaveBeenCalledOnce();

    const webviewEv = { preventDefault: vi.fn() };
    primaryView.webContents.emit("will-attach-webview", webviewEv);
    expect(webviewEv.preventDefault).toHaveBeenCalledOnce();

    expect(primaryView.webContents.windowOpenHandler!(makeDetails(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "guard")))).toEqual({
      action: "deny",
    });
    expect(primaryView.webContents.windowOpenHandler!(makeDetails("https://example.com"))).toEqual({
      action: "deny",
    });

    // Slot webContents is NEVER registered with screen-bridge -> IPC rejected as unauthorized_frame
    let callListener: ((e: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>) | null = null;
    const ipcMain: BridgeIpcMainLike = {
      on: vi.fn(),
      removeListener: vi.fn(),
      handle(channel, listener) {
        if (channel === BRIDGE_CALL_CHANNEL) callListener = listener;
      },
      removeHandler: vi.fn(),
    };
    const dispatcher = createScreenBridgeDispatcher({
      ipcMain,
      actions: createBridgeActionRegistry([POPUPS_BRIDGE_ACTIONS]),
      handlers: {
        "popups.setSlots": () => ({ ok: true }),
        "popups.setState": () => ({ ok: true }),
      },
      allowedTopics: new Set(),
      getBootstrap: () => ({}),
    });
    const mainDocContents: BridgeWebContents = {
      mainFrame: { url: `${DESKTOP_APP_ORIGIN}/index.html`, origin: DESKTOP_APP_ORIGIN, send: vi.fn() },
      isDestroyed: () => false,
    };
    dispatcher.attach(mainDocContents, { role: "main", windowId: "main-1" });

    await expect(
      callListener!(
        { sender: primaryView.webContents as unknown as BridgeWebContents, senderFrame: primaryView.webContents.mainFrame },
        "popups.setSlots",
        { slots: [] },
      ),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");

    dispatcher.dispose();
    fx.pool.dispose();
  });

  it("applies received rects directly to setBounds with zero chrome coordinate math, clamps to window bounds, keeps guard strictly topmost, and supports pre-expand/post-collapse & screen hold escalation", () => {
    const fx = createPoolFixture({ contentBounds: { width: 1200, height: 800 } });
    for (const slot of POPUP_LAYER_SLOT_IDS) {
      fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, slot));
    }
    const bySlot = new Map(fx.createdViews.map((v, i) => [POPUP_LAYER_SLOT_IDS[i]!, v]));

    // Present a native page view above consoleView so we can verify exact z-order
    const pageView = { id: "pageView" } as unknown as WebContentsView;
    fx.stack.presentBrowser(pageView);

    // Initially all 4 slots are parked behind consoleView with visible=true (warm compositor)
    const consoleIdxInit = fx.children.indexOf(fx.consoleView);
    for (const slot of POPUP_LAYER_SLOT_IDS) {
      const view = bySlot.get(slot)!;
      expect(view.visible).toBe(true);
      expect(fx.children.indexOf(view)).toBeLessThan(consoleIdxInit);
    }

    // Apply exact rects at zoom 1.0 (even with adversarial zIndex: primary=999, guard=1)
    fx.pool.applySlots({
      slots: [
        { slot: "primary", rect: { x: 640, y: 52, width: 560, height: 748 }, zIndex: 999, inputMode: "hold" },
        { slot: "rail", rect: { x: 640, y: 52, width: 237, height: 748 }, zIndex: 20, inputMode: "passive" },
        { slot: "toast", rect: { x: 800, y: 58, width: 260, height: 40 }, zIndex: 30, inputMode: "passive" },
        { slot: "guard", rect: { x: 760, y: 720, width: 320, height: 64 }, zIndex: 1, inputMode: "passive" },
      ],
    });

    // Exact 1:1 pass-through — zero added/subtracted chrome margins, strip height, or rail offsets
    expect(bySlot.get("primary")!.bounds).toEqual({ x: 640, y: 52, width: 560, height: 748 });
    expect(bySlot.get("rail")!.bounds).toEqual({ x: 640, y: 52, width: 237, height: 748 });
    expect(bySlot.get("toast")!.bounds).toEqual({ x: 800, y: 58, width: 260, height: 40 });
    expect(bySlot.get("guard")!.bounds).toEqual({ x: 760, y: 720, width: 320, height: 64 });

    // Z-order: consoleView < pageView < rail (20) < toast (30) < primary (999) < passwordReveal < guard (ALWAYS TOP)
    const revealView = { id: "passwordReveal" } as unknown as FakeSlotView;
    fx.pool.setPasswordRevealView(revealView);
    const pageIdx = fx.children.indexOf(pageView);
    const railIdx = fx.children.indexOf(bySlot.get("rail")!);
    const toastIdx = fx.children.indexOf(bySlot.get("toast")!);
    const primaryIdx = fx.children.indexOf(bySlot.get("primary")!);
    const revealIdx = fx.children.indexOf(revealView);
    const guardIdx = fx.children.indexOf(bySlot.get("guard")!);
    expect(pageIdx).toBeGreaterThan(fx.children.indexOf(fx.consoleView));
    expect(railIdx).toBeGreaterThan(pageIdx);
    expect(toastIdx).toBeGreaterThan(railIdx);
    expect(primaryIdx).toBeGreaterThan(toastIdx);
    expect(revealIdx).toBeGreaterThan(primaryIdx);
    expect(guardIdx).toBeGreaterThan(revealIdx);

    // Zoom 1.25 scales exact CSS rect by 1.25 and clamps strictly to 1200x800 content bounds
    fx.pool.setPasswordRevealView(null);
    fx.opener.zoomFactor = 1.25;
    fx.pool.syncZoom(1.25);
    expect(bySlot.get("primary")!.bounds).toEqual({ x: 800, y: 65, width: 400, height: 735 });
    expect(bySlot.get("toast")!.bounds).toEqual({ x: 1000, y: 73, width: 200, height: 50 });
    expect(bySlot.get("guard")!.webContents.zoomFactor).toBe(1.25);

    // Pre-expand -> post-collapse: rail keeps exact expanded bounds until rect: null parks it
    fx.opener.zoomFactor = 1;
    fx.pool.syncZoom(1);
    fx.pool.applySlots({
      slots: [
        { slot: "rail", rect: { x: 640, y: 52, width: 237, height: 748 }, zIndex: 20, inputMode: "passive" },
      ],
    });
    expect(bySlot.get("rail")!.bounds).toEqual({ x: 640, y: 52, width: 237, height: 748 });
    expect(fx.children.indexOf(bySlot.get("rail")!)).toBeGreaterThan(fx.children.indexOf(pageView));

    fx.pool.applySlots({
      slots: [{ slot: "rail", rect: null, zIndex: 20, inputMode: "passive" }],
    });
    expect(bySlot.get("rail")!.visible).toBe(true);
    expect(fx.children.indexOf(bySlot.get("rail")!)).toBeLessThan(fx.children.indexOf(fx.consoleView));

    // Screen popup escalation (PopupLayerSlot.hold()): raises primary to full window bounds over pageView
    fx.pool.applyState({ holdCount: 1, showCount: 0 });
    expect(bySlot.get("primary")!.bounds).toEqual({ x: 0, y: 0, width: 1200, height: 800 });
    expect(fx.children.indexOf(bySlot.get("primary")!)).toBeGreaterThan(fx.children.indexOf(pageView));

    // Releasing screen hold parks primary again when no Chrome primary rect is active
    fx.pool.applyState({ holdCount: 0, showCount: 0 });
    expect(fx.children.indexOf(bySlot.get("primary")!)).toBeLessThan(fx.children.indexOf(fx.consoleView));

    fx.pool.dispose();
  });

  it("isolates pools strictly per windowId (detached window cannot move main window slots) and cleans up all slot views on reload or window close", () => {
    const mainFx = createPoolFixture({ windowId: "main-1", contentBounds: { width: 1200, height: 800 } });
    const detachedFx = createPoolFixture({
      windowId: "detached-1",
      contentBounds: { width: 900, height: 700 },
      openerUrl: `${DESKTOP_APP_ORIGIN}/browser-window.html`,
    });

    for (const slot of POPUP_LAYER_SLOT_IDS) {
      mainFx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, slot));
      detachedFx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, slot));
    }

    const registry = createPopupLayerPoolRegistry<FakeSlotView>();
    registry.register("main-1", mainFx.pool);
    registry.register("detached-1", detachedFx.pool);

    // Detached window calls setSlots / setState -> ONLY detached-1 changes; main-1 stays parked
    expect(
      registry.applySlotsForWindow("detached-1", {
        slots: [{ slot: "primary", rect: { x: 0, y: 52, width: 900, height: 648 }, zIndex: 10, inputMode: "hold" }],
      }),
    ).toBe(true);
    expect(detachedFx.pool.snapshot().find((s) => s.slot === "primary")?.active).toBe(true);
    expect(mainFx.pool.snapshot().find((s) => s.slot === "primary")?.active).toBe(false);

    expect(registry.applyStateForWindow("detached-1", { holdCount: 1, showCount: 0 })).toBe(true);
    expect(mainFx.pool.snapshot().find((s) => s.slot === "primary")?.active).toBe(false);
    expect(registry.applySlotsForWindow("unknown-window", { slots: [] })).toBe(false);

    // Reloading main screen tears down old 4 views cleanly so re-opening yields 4 views (never 8)
    const firstGenViews = [...mainFx.createdViews];
    // In-place or subframe navigation must NOT reset the pool
    mainFx.opener.emit("did-start-navigation", {}, `${DESKTOP_APP_ORIGIN}/objectives`, true, true);
    mainFx.opener.emit("did-start-navigation", {}, `${DESKTOP_APP_ORIGIN}/sub.html`, false, false);
    expect(mainFx.pool.slotCount()).toBe(4);
    expect(firstGenViews.every((v) => v.webContents.closeCalls === 0)).toBe(true);

    // Full main-frame reload closes all 4 old slot webContents
    mainFx.opener.emit("did-start-navigation", {}, `${DESKTOP_APP_ORIGIN}/index.html`, false, true);
    expect(mainFx.pool.slotCount()).toBe(0);
    expect(firstGenViews.every((v) => v.webContents.closeCalls === 1)).toBe(true);

    // Reloaded document pre-opens 4 fresh slots cleanly
    for (const slot of POPUP_LAYER_SLOT_IDS) {
      expect(mainFx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, slot)).response.action).toBe("allow");
    }
    expect(mainFx.pool.slotCount()).toBe(4);

    // Closing detached window destroys all 4 detached slot views and removes them from stack
    const detachedViews = [...detachedFx.createdViews];
    detachedFx.hostWindow.emit("closed");
    expect(detachedFx.pool.slotCount()).toBe(0);
    expect(detachedViews.every((v) => v.webContents.closeCalls === 1 && v.webContents.isDestroyed())).toBe(true);
    expect(detachedFx.children).toEqual([detachedFx.consoleView]);

    registry.disposeAll();
    expect(mainFx.pool.slotCount()).toBe(0);
  });

  it("forwards native mouse events outside toast hitRect to the view below in translated DIPs while enforcing toast+passive scope and guard/modal/veil/target-switch safety", () => {
    const fx = createPoolFixture({ contentBounds: { width: 1200, height: 800 } });
    for (const slot of POPUP_LAYER_SLOT_IDS) {
      fx.openSlot(buildPopupSlotUrl(DESKTOP_APP_ORIGIN, slot));
    }
    const toastView = fx.createdViews.find((v) => v.id.startsWith("slot:toast#"))!;
    const guardView = fx.createdViews.find((v) => v.id.startsWith("slot:guard#"))!;
    const primaryView = fx.createdViews.find((v) => v.id.startsWith("slot:primary#"))!;
    const primarySendInput = vi.fn();
    (primaryView.webContents as unknown as { sendInputEvent?: unknown }).sendInputEvent = primarySendInput;

    const pageWebContents = {
      isDestroyed: () => false,
      focus: vi.fn(),
      sendInputEvent: vi.fn(),
    };
    const pageBounds: Rectangle = { x: 654, y: 52, width: 546, height: 748 };
    const pageView = {
      id: "pageView",
      webContents: pageWebContents,
      getBounds: () => ({ ...pageBounds }),
      getVisible: () => true,
    } as unknown as WebContentsView;
    fx.stack.presentBrowser(pageView);

    // 1) Non-action toast (`hitRect: null`): shadow-expanded slot passes clicks to pageView; unknown buttons are NOT coerced to left.
    fx.pool.applySlots({
      slots: [
        {
          slot: "toast",
          rect: { x: 726, y: 52, width: 402, height: 86 },
          zIndex: 30,
          inputMode: "passive",
          hitRect: null,
        },
      ],
    });

    // Click +2px below pill (window DIP 927, 86 -> toast-local 201, 34 -> page-local 273, 34)
    const downEvent = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", downEvent, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 201,
      y: 34,
    });
    expect(downEvent.preventDefault).toHaveBeenCalledOnce();
    expect(pageWebContents.focus).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).toHaveBeenCalledWith({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 273,
      y: 34,
    });

    const upEvent = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", upEvent, {
      type: "mouseUp",
      button: "left",
      clickCount: 1,
      x: 201,
      y: 34,
    });
    expect(upEvent.preventDefault).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).toHaveBeenLastCalledWith({
      type: "mouseUp",
      button: "left",
      clickCount: 1,
      x: 273,
      y: 34,
    });

    // Unknown button ("back", "none", etc.) must NOT be coerced into a synthetic left click.
    pageWebContents.sendInputEvent.mockClear();
    const backBtnEvent = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", backBtnEvent, {
      type: "mouseDown",
      button: "back",
      clickCount: 1,
      x: 201,
      y: 34,
    });
    expect(backBtnEvent.preventDefault).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    // 2) Action toast (`hitRect` = pill box): click inside pill stays in toast; click +2px outside pill forwards to pageView.
    pageWebContents.focus.mockClear();
    pageWebContents.sendInputEvent.mockClear();
    fx.pool.applySlots({
      slots: [
        {
          slot: "toast",
          rect: { x: 726, y: 52, width: 402, height: 86 },
          zIndex: 30,
          inputMode: "passive",
          hitRect: { x: 768, y: 58, width: 318, height: 26 },
        },
      ],
    });

    const pillDown = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", pillDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 174,
      y: 18,
    });
    expect(pillDown.preventDefault).not.toHaveBeenCalled();
    expect(pageWebContents.focus).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    const shadowDown = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", shadowDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 174,
      y: 34,
    });
    expect(shadowDown.preventDefault).toHaveBeenCalledOnce();
    expect(pageWebContents.focus).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).toHaveBeenCalledWith({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 246,
      y: 34,
    });

    // If pageView is parked/replaced mid-press, mouseUp does NOT leak into the old parked view.
    pageWebContents.sendInputEvent.mockClear();
    fx.stack.parkBrowser(pageView);
    const leakedUp = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", leakedUp, {
      type: "mouseUp",
      button: "left",
      clickCount: 1,
      x: 174,
      y: 34,
    });
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();
    expect(fx.consoleWebContents.sendInputEvent).not.toHaveBeenCalled();

    // 3) Zoom 1.25 scales both slot bounds and hitRect consistently.
    fx.stack.presentBrowser(pageView);
    pageWebContents.focus.mockClear();
    pageWebContents.sendInputEvent.mockClear();
    fx.opener.zoomFactor = 1.25;
    fx.pool.syncZoom(1.25);
    const zoomDown = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", zoomDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 92,
      y: 42,
    });
    expect(zoomDown.preventDefault).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).toHaveBeenCalledWith({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 346,
      y: 55,
    });

    // 4) Safety gates: guard covering the point, veil presented, primary modal below/above, and non-toast slots.
    fx.opener.zoomFactor = 1;
    fx.pool.syncZoom(1);
    pageWebContents.sendInputEvent.mockClear();

    // Active guard above toast blocks pass-through even if toast receives a mouse event.
    fx.pool.applySlots({
      slots: [
        { slot: "toast", rect: { x: 726, y: 52, width: 402, height: 86 }, zIndex: 30, inputMode: "passive", hitRect: null },
        { slot: "guard", rect: { x: 654, y: 52, width: 546, height: 748 }, zIndex: 50, inputMode: "passive", hitRect: null },
      ],
    });
    const guardedDown = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", guardedDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 100,
      y: 34,
    });
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();
    // Guard itself never installs pass-through even if hitRect was supplied directly in main.
    const guardSelfDown = { preventDefault: vi.fn() };
    guardView.webContents.emit("before-mouse-event", guardSelfDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 100,
      y: 100,
    });
    expect(guardSelfDown.preventDefault).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    // Active primary modal below toast intercepts pass-through instead of punching through to pageView.
    fx.pool.applySlots({
      slots: [
        { slot: "primary", rect: { x: 654, y: 52, width: 546, height: 748 }, zIndex: 10, inputMode: "hold" },
        { slot: "toast", rect: { x: 726, y: 52, width: 402, height: 86 }, zIndex: 30, inputMode: "passive", hitRect: null },
      ],
    });
    const overModalDown = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", overModalDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 100,
      y: 34,
    });
    expect(primarySendInput).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    // Active veil blocks all pass-through.
    primarySendInput.mockClear();
    const veilView = { id: "veilView" } as unknown as WebContentsView;
    fx.stack.presentVeil(veilView);
    const overVeilDown = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", overVeilDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 100,
      y: 34,
    });
    expect(primarySendInput).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();
    fx.stack.removeVeil(veilView);

    // 5) Remote/view-only mode (no presented pageView): forwards straight to consoleView.
    fx.pool.applySlots({
      slots: [
        { slot: "toast", rect: { x: 726, y: 52, width: 402, height: 86 }, zIndex: 30, inputMode: "passive", hitRect: null },
      ],
    });
    fx.stack.removeBrowser(pageView);
    fx.consoleWebContents.focus.mockClear();
    fx.consoleWebContents.sendInputEvent.mockClear();
    const remoteDown = { preventDefault: vi.fn() };
    toastView.webContents.emit("before-mouse-event", remoteDown, {
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 10,
      y: 40,
    });
    expect(remoteDown.preventDefault).toHaveBeenCalledOnce();
    expect(fx.consoleWebContents.focus).toHaveBeenCalledOnce();
    expect(fx.consoleWebContents.sendInputEvent).toHaveBeenCalledWith({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 736,
      y: 92,
    });

    fx.pool.dispose();
  });
});
