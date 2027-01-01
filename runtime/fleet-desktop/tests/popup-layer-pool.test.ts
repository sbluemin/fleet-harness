import { describe, expect, it, vi } from "vitest";
import type { HandlerDetails, Rectangle, WebContentsView, WindowOpenHandlerResponse } from "electron";

import {
  BRIDGE_CALL_CHANNEL,
  POPUPS_BRIDGE_ACTIONS,
  POPUP_LAYER_SLOT_IDS,
  buildPopupSlotUrl,
  createBridgeActionRegistry,
} from "../bridge/index.js";
import { DESKTOP_APP_ORIGIN, DESKTOP_COMPANION_QUICK_URL } from "../src/app-scheme.js";
import { createCompanionQuickSlot } from "../src/companion-quick-slot.js";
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
  focused = false;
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

  isFocused(): boolean {
    return this.focused;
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
  readonly focus = vi.fn();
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
        "popups.completeToastMouse": () => ({ ok: true }),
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
    const slotView = (slot: string) => fx.createdViews.find((v) => v.id.startsWith(`slot:${slot}#`))!;
    const toastView = slotView("toast");
    const guardView = slotView("guard");
    const primaryView = slotView("primary");
    const primarySendInput = vi.fn();
    (primaryView.webContents as unknown as { sendInputEvent?: unknown }).sendInputEvent = primarySendInput;

    const pageWebContents = { isDestroyed: () => false, focus: vi.fn(), sendInputEvent: vi.fn() };
    const pageBounds: Rectangle = { x: 654, y: 52, width: 546, height: 748 };
    const pageView = {
      id: "pageView",
      webContents: pageWebContents,
      getBounds: () => ({ ...pageBounds }),
      getVisible: () => true,
    } as unknown as WebContentsView;
    fx.stack.presentBrowser(pageView);

    const toastRect = { x: 726, y: 52, width: 402, height: 86 };
    const pillRect = { x: 768, y: 58, width: 318, height: 26 };
    const emitMouse = (
      view: FakeSlotView,
      mouse: { type: string; button?: string; clickCount?: number; x: number; y: number },
    ) => {
      const event = { preventDefault: vi.fn() };
      view.webContents.emit("before-mouse-event", event, mouse);
      return event;
    };

    const plainMods = { shift: false, control: false, alt: false, meta: false };
    const emitAndComplete = (
      view: FakeSlotView,
      mouse: { type: "mouseDown" | "mouseUp" | "contextMenu"; button?: string; clickCount?: number; x: number; y: number },
      modifiers = plainMods,
    ) => {
      const event = emitMouse(view, mouse);
      fx.pool.completeToastMouse({ type: mouse.type, modifiers });
      return event;
    };

    // 1) Non-action toast (`hitRect: null`): forwards translated DIPs with exact per-event modifiers (Cmd/Ctrl/Shift) to pageView;
    //    cannot fabricate clicks without a pending native event, and never coerces unknown buttons to left.
    fx.pool.applySlots({
      slots: [{ slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: null }],
    });
    // Fabricated completeToastMouse without prior native before-mouse-event is ignored.
    fx.pool.completeToastMouse({ type: "mouseDown", modifiers: { ...plainMods, meta: true } });
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    const downEvt = emitAndComplete(
      toastView,
      { type: "mouseDown", button: "left", clickCount: 1, x: 201, y: 34 },
      { ...plainMods, meta: true },
    );
    expect(downEvt.preventDefault).not.toHaveBeenCalled();
    expect(pageWebContents.focus).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).toHaveBeenCalledWith({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 273,
      y: 34,
      modifiers: ["meta"],
    });
    const upEvt = emitAndComplete(
      toastView,
      { type: "mouseUp", button: "left", clickCount: 1, x: 201, y: 34 },
      { ...plainMods, meta: true },
    );
    expect(upEvt.preventDefault).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).toHaveBeenLastCalledWith({
      type: "mouseUp",
      button: "left",
      clickCount: 1,
      x: 273,
      y: 34,
      modifiers: ["meta"],
    });

    pageWebContents.sendInputEvent.mockClear();
    expect(emitAndComplete(toastView, { type: "mouseDown", button: "back", clickCount: 1, x: 201, y: 34 }).preventDefault).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    // 2) Action toast (`hitRect` = pill): inside-pill stays native; +2px outside forwards with Shift; parking pageView mid-press drops mouseUp.
    pageWebContents.focus.mockClear();
    pageWebContents.sendInputEvent.mockClear();
    fx.pool.applySlots({
      slots: [{ slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: pillRect }],
    });
    expect(emitAndComplete(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 174, y: 18 }).preventDefault).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    expect(
      emitAndComplete(
        toastView,
        { type: "mouseDown", button: "left", clickCount: 1, x: 174, y: 34 },
        { ...plainMods, shift: true },
      ).preventDefault,
    ).not.toHaveBeenCalled();
    expect(pageWebContents.focus).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).toHaveBeenCalledWith({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 246,
      y: 34,
      modifiers: ["shift"],
    });

    pageWebContents.sendInputEvent.mockClear();
    fx.stack.parkBrowser(pageView);
    emitAndComplete(toastView, { type: "mouseUp", button: "left", clickCount: 1, x: 174, y: 34 });
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();
    expect(fx.consoleWebContents.sendInputEvent).not.toHaveBeenCalled();

    // Target swap while DOM modifier completion is in flight (A parked -> B presented, or primary modal opens):
    // late completeToastMouse MUST drop the stale mouseDown rather than delivering it to the new view.
    fx.stack.presentBrowser(pageView);
    const pageBWebContents = { isDestroyed: () => false, focus: vi.fn(), sendInputEvent: vi.fn() };
    const pageViewB = {
      id: "pageViewB",
      webContents: pageBWebContents,
      getBounds: () => ({ ...pageBounds }),
      getVisible: () => true,
    } as unknown as WebContentsView;
    pageWebContents.sendInputEvent.mockClear();
    emitMouse(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 174, y: 34 });
    fx.stack.parkBrowser(pageView);
    fx.stack.presentBrowser(pageViewB);
    fx.pool.completeToastMouse({ type: "mouseDown", modifiers: { ...plainMods, meta: true } });
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();
    expect(pageBWebContents.focus).not.toHaveBeenCalled();
    expect(pageBWebContents.sendInputEvent).not.toHaveBeenCalled();
    fx.stack.removeBrowser(pageViewB);

    fx.stack.presentBrowser(pageView);
    primarySendInput.mockClear();
    emitMouse(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 174, y: 34 });
    fx.pool.applySlots({
      slots: [
        { slot: "primary", rect: pageBounds, zIndex: 10, inputMode: "hold" },
        { slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: pillRect },
      ],
    });
    fx.pool.completeToastMouse({ type: "mouseDown", modifiers: plainMods });
    expect(primarySendInput).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();
    fx.pool.applySlots({
      slots: [{ slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: pillRect }],
    });

    // Closing/parking toast clears any queued pending native mouse event so late modifier reports cannot fire.
    fx.stack.presentBrowser(pageView);
    emitMouse(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 174, y: 34 });
    fx.pool.applySlots({ slots: [{ slot: "toast", rect: null, zIndex: 30, inputMode: "passive" }] });
    fx.pool.completeToastMouse({ type: "mouseDown", modifiers: { ...plainMods, control: true } });
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    // 3) Zoom 1.25 scales both slot bounds and hitRect consistently.
    fx.pool.applySlots({
      slots: [{ slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: pillRect }],
    });
    pageWebContents.sendInputEvent.mockClear();
    fx.opener.zoomFactor = 1.25;
    fx.pool.syncZoom(1.25);
    emitAndComplete(
      toastView,
      { type: "mouseDown", button: "left", clickCount: 1, x: 92, y: 42 },
      { ...plainMods, control: true },
    );
    expect(pageWebContents.sendInputEvent).toHaveBeenCalledWith({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      x: 346,
      y: 55,
      modifiers: ["control"],
    });

    // 4) Safety gates: guard blocks pass-through & ignores hitRect; primary modal catches pass-through; veil blocks all.
    fx.opener.zoomFactor = 1;
    fx.pool.syncZoom(1);
    pageWebContents.sendInputEvent.mockClear();
    fx.pool.applySlots({
      slots: [
        { slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: null },
        { slot: "guard", rect: pageBounds, zIndex: 50, inputMode: "passive", hitRect: null },
      ],
    });
    emitAndComplete(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 100, y: 34 });
    expect(emitMouse(guardView, { type: "mouseDown", button: "left", clickCount: 1, x: 100, y: 100 }).preventDefault).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    fx.pool.applySlots({
      slots: [
        { slot: "primary", rect: pageBounds, zIndex: 10, inputMode: "hold" },
        { slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: null },
      ],
    });
    emitAndComplete(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 100, y: 34 });
    expect(primarySendInput).toHaveBeenCalledOnce();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();

    primarySendInput.mockClear();
    const veilView = { id: "veilView" } as unknown as WebContentsView;
    fx.stack.presentVeil(veilView);
    emitAndComplete(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 100, y: 34 });
    expect(primarySendInput).not.toHaveBeenCalled();
    expect(pageWebContents.sendInputEvent).not.toHaveBeenCalled();
    fx.stack.removeVeil(veilView);

    // 5) Remote/view-only mode (no presented pageView): falls back to consoleView.
    fx.pool.applySlots({
      slots: [{ slot: "toast", rect: toastRect, zIndex: 30, inputMode: "passive", hitRect: null }],
    });
    fx.stack.removeBrowser(pageView);
    fx.consoleWebContents.focus.mockClear();
    fx.consoleWebContents.sendInputEvent.mockClear();
    emitAndComplete(toastView, { type: "mouseDown", button: "left", clickCount: 1, x: 10, y: 40 });
    expect(fx.consoleWebContents.focus).toHaveBeenCalledOnce();
    expect(fx.consoleWebContents.sendInputEvent).toHaveBeenCalledWith({ type: "mouseDown", button: "left", clickCount: 1, x: 736, y: 92 });

    fx.pool.dispose();
  });

  it("reclaims focus to openerContents when a parked or closing slot holds or receives focus", () => {
    const fx = createPoolFixture();
    const railUrl = buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "rail");
    const primaryUrl = buildPopupSlotUrl(DESKTOP_APP_ORIGIN, "primary");

    // 1) Focused newly-opened warm-parked slot reclaims focus once during reconcile.
    const railGuest = new FakeSlotWebContents(railUrl, fx.opener.mainFrame);
    railGuest.focused = true;
    const railResp = fx.pool.handleWindowOpen(makeDetails(railUrl, { frame: fx.opener.mainFrame }));
    expect(railResp?.action).toBe("allow");
    if (railResp?.action === "allow") {
      railResp.createWindow?.({ webContents: railGuest } as never);
    }
    expect(fx.opener.focus).toHaveBeenCalledTimes(1);

    // 2) Asynchronous focus event on a parked slot reclaims focus immediately.
    fx.opener.focus.mockClear();
    railGuest.emit("focus");
    expect(fx.opener.focus).toHaveBeenCalledTimes(1);

    // 3) Active slot does not lose focus while presented; closing it via applySlots reclaims focus.
    const primaryGuest = new FakeSlotWebContents(primaryUrl, fx.opener.mainFrame);
    const primaryResp = fx.pool.handleWindowOpen(makeDetails(primaryUrl, { frame: fx.opener.mainFrame }));
    if (primaryResp?.action === "allow") {
      primaryResp.createWindow?.({ webContents: primaryGuest } as never);
    }
    railGuest.focused = false;
    fx.pool.applySlots({
      slots: [{ slot: "primary", rect: { x: 100, y: 100, width: 300, height: 200 }, zIndex: 10, inputMode: "hold" }],
    });
    primaryGuest.focused = true;
    fx.opener.focus.mockClear();
    primaryGuest.emit("focus");
    expect(fx.opener.focus).not.toHaveBeenCalled();

    fx.pool.applySlots({ slots: [] });
    expect(fx.opener.focus).toHaveBeenCalledTimes(1);

    // 4) Closing a held primary slot via applyState({ holdCount: 0 }) reclaims focus.
    fx.pool.applyState({ showCount: 1, holdCount: 1 });
    primaryGuest.focused = true;
    fx.opener.focus.mockClear();
    fx.pool.applyState({ showCount: 0, holdCount: 0 });
    expect(fx.opener.focus).toHaveBeenCalledTimes(1);

    // 5) resetSlots reclaims focus when tearing down a focused slot, while dispose does not.
    fx.pool.applySlots({
      slots: [{ slot: "rail", rect: { x: 10, y: 10, width: 200, height: 100 }, zIndex: 5, inputMode: "hold" }],
    });
    railGuest.focused = true;
    primaryGuest.focused = false;
    fx.opener.focus.mockClear();
    fx.pool.resetSlots();
    expect(fx.opener.focus).toHaveBeenCalledTimes(1);

    const afterResetGuest = new FakeSlotWebContents(railUrl, fx.opener.mainFrame);
    const afterResp = fx.pool.handleWindowOpen(makeDetails(railUrl, { frame: fx.opener.mainFrame }));
    if (afterResp?.action === "allow") {
      afterResp.createWindow?.({ webContents: afterResetGuest } as never);
    }
    afterResetGuest.focused = true;
    fx.opener.focus.mockClear();
    fx.pool.dispose();
    expect(fx.opener.focus).not.toHaveBeenCalled();
  });

  it("createCompanionQuickSlot enforces single-URL popup-slot security fence and panel attach/detach lifecycle", () => {
    const opener = new FakeOpenerWebContents();
    const attachedViews: unknown[] = [];
    const panelEmitter = new FakeEventEmitter();
    const panel = {
      isDestroyed: () => false,
      getContentBounds: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      contentView: {
        addChildView: vi.fn((view: unknown) => { attachedViews.push(view); }),
        removeChildView: vi.fn((view: unknown) => {
          const idx = attachedViews.indexOf(view);
          if (idx >= 0) attachedViews.splice(idx, 1);
        }),
      },
      on: panelEmitter.on.bind(panelEmitter),
      removeListener: panelEmitter.removeListener.bind(panelEmitter),
    };
    const createdViews: Array<{ view: object; webContents: FakeSlotWebContents; bounds: Rectangle | null }> = [];
    const quickSlot = createCompanionQuickSlot({
      openerContents: opener,
      panel: panel as never,
      getZoomFactor: () => 1.25,
      createView: (options, sanitized) => {
        expect(sanitized.nodeIntegration).toBe(false);
        expect(sanitized.contextIsolation).toBe(true);
        expect(sanitized.sandbox).toBe(true);
        expect("preload" in sanitized).toBe(false);
        const wc = options.webContents as FakeSlotWebContents;
        const entry = { view: { kind: "quick-slot-view" }, webContents: wc, bounds: null as Rectangle | null };
        createdViews.push(entry);
        return {
          view: entry.view as never,
          webContents: wc,
          setBounds: (rect) => { entry.bounds = rect; },
          setVisible: vi.fn(),
        };
      },
    });

    // Ignores non-quick URLs and denies subframes.
    expect(quickSlot.handleWindowOpen(makeDetails(`${DESKTOP_APP_ORIGIN}/popup.html?slot=primary`, { frame: opener.mainFrame }))).toBeNull();
    expect(quickSlot.handleWindowOpen(makeDetails(DESKTOP_COMPANION_QUICK_URL, { frame: { url: "https://evil.example" } }))).toEqual({ action: "deny" });

    // Allows exactly one main-frame quick slot and enforces navigation/redirect/webview/nested-open blocks.
    const guest = new FakeSlotWebContents(DESKTOP_COMPANION_QUICK_URL, opener.mainFrame);
    const resp = quickSlot.handleWindowOpen(makeDetails(DESKTOP_COMPANION_QUICK_URL, { frame: opener.mainFrame }));
    expect(resp?.action).toBe("allow");
    if (resp?.action === "allow") {
      resp.createWindow?.({ webContents: guest, webPreferences: { preload: "/evil.js", nodeIntegration: true } } as never);
    }
    expect(attachedViews).toHaveLength(1);
    expect(createdViews[0]!.bounds).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    expect(guest.zoomFactor).toBe(1.25);
    expect(guest.windowOpenHandler?.(makeDetails("https://evil.example"))).toEqual({ action: "deny" });

    const navEvent = { preventDefault: vi.fn() };
    guest.emit("will-navigate", navEvent, "https://evil.example");
    expect(navEvent.preventDefault).toHaveBeenCalledTimes(1);
    const redirEvent = { preventDefault: vi.fn() };
    guest.emit("will-redirect", redirEvent);
    expect(redirEvent.preventDefault).toHaveBeenCalledTimes(1);
    const webviewEvent = { preventDefault: vi.fn() };
    guest.emit("will-attach-webview", webviewEvent);
    expect(webviewEvent.preventDefault).toHaveBeenCalledTimes(1);

    // Denies duplicate open while live.
    expect(quickSlot.handleWindowOpen(makeDetails(DESKTOP_COMPANION_QUICK_URL, { frame: opener.mainFrame }))).toEqual({ action: "deny" });

    // Detaches from panel when panel hosts main console document, reattaches when returning to console window.
    quickSlot.setHostedInPanel(false);
    expect(attachedViews).toHaveLength(0);
    quickSlot.setHostedInPanel(true);
    expect(attachedViews).toHaveLength(1);

    quickSlot.dispose();
    expect(attachedViews).toHaveLength(0);
    expect(guest.closeCalls).toBe(1);
  });
});
