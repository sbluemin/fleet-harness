/**
 * Detached Fleet Browser window (`fleet-desktop://app/browser-window.html`) bridge contract,
 * narrowed `DETACHED_WINDOW_CHROME_ACTIONS` adapter, and mount lifecycle.
 *
 * Mounts ONLY `mountBrowserChrome` in `mode: "window"` — never mounts or imports
 * `@fleet-console/screen` runtime code (consumes only `@fleet-console/screen/theme.css`).
 * Narrowed bridge surface:
 * - Chrome actions strictly restricted to `DETACHED_WINDOW_CHROME_ACTIONS` (`chrome.detach` blocked)
 * - Page-area bounds reporting (`pages.setBounds`)
 * - Window commands (`window.minimize`, `window.toggleMaximize`, `window.close`)
 * - Popup layer state/slots for detached window menus/dialogs/guard/toasts
 */

import {
  CHROME_BRIDGE_ACTIONS,
  DETACHED_WINDOW_CHROME_ACTIONS,
  type ChromeBridgeActionKey,
  type ChromeBridgeClient,
  type ChromeLang,
  type ChromeSnapshot,
  type ChromeSurfaceRef,
} from "../bridge/chrome.js";
import {
  createBridgeRejectionError,
  createBridgeUnavailableError,
  createMemoryChromeBridgeClient,
  type BridgePageBounds,
  type BridgePlatform,
  type BridgePopupCompleteToastMouseInput,
  type BridgePopupSetSlotsInput,
  type BridgeTitleBarCutouts,
  type BridgeUnsubscribe,
  type PopupLayerSlotId,
} from "./bridge-client.js";
import {
  mountBrowserChrome as defaultMountBrowserChrome,
  type BrowserChromeHandle,
  type MountBrowserChromeDeps,
  type RemoteFrameSource,
} from "./chrome/index.js";
import {
  createAppSchemeRemoteFrameSource,
  resolveChromeRemoteStreamControl,
} from "./chrome/remote-frame-source.js";
import {
  createPopupLayerSlot,
  type ChildWindowPopupBackendOptions,
  type PopupLayerBackend,
} from "./slots/popups.js";
import { createSlotValue } from "./slots/slot-value.js";

/** Subset of `ChromeBridgeActionKey` whose spec has `detachedAllowed: true`. */
export type DetachedChromeActionKey = {
  [K in ChromeBridgeActionKey]: (typeof CHROME_BRIDGE_ACTIONS)[K]["detachedAllowed"] extends true ? K : never;
}[ChromeBridgeActionKey];

/** Narrowed chrome bridge client exposed only to `fleet-desktop://app/browser-window.html`. */
export type DetachedChromeBridgeClient = Pick<ChromeBridgeClient, DetachedChromeActionKey>;

export interface DetachedBrowserWindowBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "browser-window";
  readonly platform: BridgePlatform;
  /** The single Fleet Browser surface bound to this detached window. */
  readonly surface: ChromeSurfaceRef;
  /** BCP 47 locale tag ("en" | "ko" etc.). */
  readonly locale: string;
  /** Authoritative theme scheme pushed from the main screen's `shell.setAppearance`. */
  readonly theme: "dark" | "light";
  /**
   * Theme-only subset of storage keys (`fleet-console.theme-hint`, `fleet-console.last-dark-theme`,
   * `fleet-console.mobile-color-mode`, `fleet-console.mobile-font-scale`) so `theme-boot.js`
   * runs unchanged without exposing unrelated screen storage keys.
   */
  readonly storage: {
    readonly entries: Readonly<Record<string, string>>;
  };
  /** Native title-bar button cutouts for this detached window (CSS px, zoom already applied). */
  readonly titleBar: {
    readonly cutouts: BridgeTitleBarCutouts;
  };
  /** Accessibility font scale (default 1). */
  readonly fonts: {
    readonly scale: number;
  };
  /** Optional initial chrome snapshot; synthesized in `mode: "window"` when omitted. */
  readonly initialSnapshot?: ChromeSnapshot;
  /** Popup layer configuration for menus/dialogs/toasts/control-guard in this detached window. */
  readonly popupLayer: {
    readonly mode: "same-document" | "view-pool" | "child-window";
    readonly layerUrl?: string;
    readonly slots?: readonly PopupLayerSlotId[];
  };
}

export interface DetachedBrowserWindowBridgeClient {
  readonly bootstrap: DetachedBrowserWindowBootstrapData;
  readonly chrome: DetachedChromeBridgeClient;
  readonly pages: {
    setBounds(input: {
      readonly connectionId: string;
      readonly surfaceId: string;
      readonly bounds: BridgePageBounds;
    }): Promise<{ readonly ok: true }>;
  };
  readonly window: {
    minimize(): Promise<{ readonly ok: true }>;
    toggleMaximize(): Promise<{ readonly ok: true }>;
    close(): Promise<{ readonly ok: true }>;
  };
  readonly popups: {
    setState(input: { readonly holdCount: number; readonly showCount: number }): Promise<{ readonly ok: true }>;
    setSlots(input: BridgePopupSetSlotsInput): Promise<{ readonly ok: true }>;
    completeToastMouse(input: BridgePopupCompleteToastMouseInput): Promise<{ readonly ok: true }>;
  };
  readonly on: {
    chromeSnapshot(listener: (snapshot: ChromeSnapshot) => void): BridgeUnsubscribe;
    themeChanged(listener: (payload: { readonly theme: "dark" | "light" }) => void): BridgeUnsubscribe;
    titleBarCutoutsChanged(listener: (payload: BridgeTitleBarCutouts) => void): BridgeUnsubscribe;
    localeChanged(listener: (payload: { readonly locale: string }) => void): BridgeUnsubscribe;
    fontsScaleChanged(listener: (payload: { readonly scale: number }) => void): BridgeUnsubscribe;
  };
}

function resolveChromeLang(locale: string): ChromeLang {
  return locale.toLowerCase().startsWith("ko") ? "ko" : "en";
}

function sameSurface(a: ChromeSurfaceRef, b: ChromeSurfaceRef): boolean {
  return a.connectionId === b.connectionId && a.surfaceId === b.surfaceId;
}

function boundsEqual(a: BridgePageBounds | null, b: BridgePageBounds | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function measureElementBounds(element: HTMLElement): BridgePageBounds {
  const rect = element.getBoundingClientRect();
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

/**
 * Adapts a narrowed `DetachedChromeBridgeClient` into the `ChromeBridgeClient` interface
 * expected by `mountBrowserChrome`, enforcing `DETACHED_WINDOW_CHROME_ACTIONS` at runtime so
 * disallowed actions (such as `chrome.detach`) reject cleanly without invoking main.
 */
export function createDetachedChromeActionsAdapter(
  detachedClient: DetachedChromeBridgeClient,
): ChromeBridgeClient {
  const adapted: Record<string, (args: unknown) => Promise<unknown>> = {};
  for (const key of Object.keys(CHROME_BRIDGE_ACTIONS) as ChromeBridgeActionKey[]) {
    const spec = CHROME_BRIDGE_ACTIONS[key];
    if (DETACHED_WINDOW_CHROME_ACTIONS.has(spec.name)) {
      const fn = (detachedClient as Record<string, ((args: unknown) => Promise<unknown>) | undefined>)[key];
      adapted[key] = fn
        ? (args: unknown) => fn(args)
        : async () => {
          throw createBridgeRejectionError("unknown_action");
        };
    } else {
      adapted[key] = async () => {
        throw createBridgeRejectionError("unauthorized_frame");
      };
    }
  }
  return adapted as unknown as ChromeBridgeClient;
}

/**
 * Builds the initial `mode: "window"` `ChromeSnapshot` from detached window bootstrap data.
 */
export function createInitialDetachedChromeSnapshot(
  bootstrap: DetachedBrowserWindowBootstrapData,
): ChromeSnapshot {
  const leading = bootstrap.titleBar.cutouts.leading?.width ?? 0;
  const trailing = bootstrap.titleBar.cutouts.trailing?.width ?? 0;
  if (bootstrap.initialSnapshot) {
    return {
      ...bootstrap.initialSnapshot,
      surface: { ...bootstrap.surface },
      mode: "window",
      lang: resolveChromeLang(bootstrap.locale),
      platform: bootstrap.platform,
      leading: bootstrap.initialSnapshot.leading ?? leading,
      trailing: bootstrap.initialSnapshot.trailing ?? trailing,
    };
  }
  return {
    surface: { ...bootstrap.surface },
    lang: resolveChromeLang(bootstrap.locale),
    platform: bootstrap.platform,
    mode: "window",
    chrome: null,
    spaceId: "default",
    pinned: false,
    orientation: "vertical",
    autoExpand: true,
    leading,
    trailing,
    zoom: 1,
    busy: false,
    notice: null,
    info: null,
    suggest: null,
    captureAvailable: false,
    importUnavailable: false,
    draft: null,
    control: null,
    passwordPrompt: null,
    passwordPicker: null,
    viewOnly: null,
  };
}

export type MountDetachedBrowserChromeFn = (host: HTMLElement, deps: MountBrowserChromeDeps) => BrowserChromeHandle;

export interface MountDetachedBrowserWindowOptions {
  readonly mountBrowserChrome?: MountDetachedBrowserChromeFn;
  readonly popupBackend?: PopupLayerBackend;
  readonly childWindowPopupOptions?: ChildWindowPopupBackendOptions;
  readonly remoteFrames?: RemoteFrameSource | null;
  readonly requestAnimationFrame?: typeof globalThis.requestAnimationFrame;
  readonly cancelAnimationFrame?: typeof globalThis.cancelAnimationFrame;
}

export interface DetachedBrowserWindowHandle {
  readonly actions: ChromeBridgeClient;
  readonly windowCommands: DetachedBrowserWindowBridgeClient["window"];
  readonly unmount: () => void;
}

function applyRootFontScale(doc: Document, scale: number): void {
  const root = doc.documentElement;
  if (!root || !Number.isFinite(scale) || scale <= 0) return;
  if (scale === 1) {
    root.style.removeProperty("font-size");
  } else {
    root.style.fontSize = `${Math.round(scale * 1000) / 10}%`;
  }
}

/**
 * Mounts Fleet Browser React chrome in `mode: "window"` inside a detached browser window document,
 * wiring narrowed `DETACHED_WINDOW_CHROME_ACTIONS`, page-area bounds observation (`pages.setBounds`),
 * theme/locale/cutouts/font-scale updates, and the detached window's own popup layer.
 */
export function mountDetachedBrowserWindow(
  host: HTMLElement,
  bridge: DetachedBrowserWindowBridgeClient,
  options: MountDetachedBrowserWindowOptions = {},
): DetachedBrowserWindowHandle {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const mountChrome = options.mountBrowserChrome ?? defaultMountBrowserChrome;

  const raf = options.requestAnimationFrame
    ?? (win && typeof win.requestAnimationFrame === "function"
      ? win.requestAnimationFrame.bind(win)
      : typeof globalThis.requestAnimationFrame === "function"
        ? globalThis.requestAnimationFrame.bind(globalThis)
        : (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16) as unknown as number);
  const cancelRaf = options.cancelAnimationFrame
    ?? (win && typeof win.cancelAnimationFrame === "function"
      ? win.cancelAnimationFrame.bind(win)
      : typeof globalThis.cancelAnimationFrame === "function"
        ? globalThis.cancelAnimationFrame.bind(globalThis)
        : (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>));

  // Ensure document root attributes match `@fleet-console/screen/theme.css` contract.
  doc.documentElement?.setAttribute("data-view-mode", "desktop");
  doc.documentElement?.setAttribute("data-theme", bridge.bootstrap.theme);
  if (bridge.bootstrap.locale) {
    doc.documentElement?.setAttribute("lang", bridge.bootstrap.locale);
  }
  applyRootFontScale(doc, bridge.bootstrap.fonts.scale);

  const surface = bridge.bootstrap.surface;
  const snapshotSlot = createSlotValue<ChromeSnapshot>(createInitialDetachedChromeSnapshot(bridge.bootstrap));

  const unsubSnapshot = bridge.on.chromeSnapshot((next) => {
    if (!sameSurface(next.surface, surface)) return;
    snapshotSlot.set({ ...next, mode: "window" });
  });
  const unsubTheme = bridge.on.themeChanged(({ theme }) => {
    if (theme === "dark" || theme === "light") {
      doc.documentElement?.setAttribute("data-theme", theme);
    }
  });
  const unsubCutouts = bridge.on.titleBarCutoutsChanged((cutouts) => {
    const prev = snapshotSlot.get();
    const leading = cutouts.leading?.width ?? 0;
    const trailing = cutouts.trailing?.width ?? 0;
    if (prev.leading === leading && prev.trailing === trailing) return;
    snapshotSlot.set({ ...prev, leading, trailing });
  });
  const unsubLocale = bridge.on.localeChanged(({ locale }) => {
    if (!locale) return;
    doc.documentElement?.setAttribute("lang", locale);
    const nextLang = resolveChromeLang(locale);
    const prev = snapshotSlot.get();
    if (prev.lang !== nextLang) {
      snapshotSlot.set({ ...prev, lang: nextLang });
    }
  });
  const unsubFontScale = bridge.on.fontsScaleChanged(({ scale }) => {
    applyRootFontScale(doc, scale);
  });

  const popupsHandle = createPopupLayerSlot(bridge, {
    ...(options.popupBackend ? { backend: options.popupBackend } : {}),
    ...(options.childWindowPopupOptions ? { childWindowOptions: options.childWindowPopupOptions } : {}),
  });

  const actions = createDetachedChromeActionsAdapter(bridge.chrome);

  let unmounted = false;
  let currentPageArea: HTMLElement | null = null;
  let lastSentBounds: BridgePageBounds | null = null;
  let pendingRafId: number | null = null;

  const emitBoundsIfChanged = (target: HTMLElement): void => {
    if (unmounted) return;
    const next = measureElementBounds(target);
    if (boundsEqual(lastSentBounds, next)) return;
    lastSentBounds = next;
    void bridge.pages.setBounds({
      connectionId: surface.connectionId,
      surfaceId: surface.surfaceId,
      bounds: next,
    });
  };

  const stopBoundsLoop = (): void => {
    if (pendingRafId !== null) {
      cancelRaf(pendingRafId);
      pendingRafId = null;
    }
  };

  const scheduleBoundsFrame = (): void => {
    if (unmounted || !currentPageArea || doc.hidden || pendingRafId !== null) return;
    let inRafCall = true;
    let ranSync = false;
    const id = raf(() => {
      ranSync = true;
      pendingRafId = null;
      if (unmounted || !currentPageArea || doc.hidden) return;
      emitBoundsIfChanged(currentPageArea);
      if (inRafCall || unmounted || !currentPageArea || doc.hidden) return;
      scheduleBoundsFrame();
    });
    inRafCall = false;
    if (!ranSync) {
      pendingRafId = id;
    }
  };

  const onVisibilityChange = (): void => {
    if (unmounted) return;
    if (doc.hidden) {
      stopBoundsLoop();
      return;
    }
    if (currentPageArea) {
      emitBoundsIfChanged(currentPageArea);
      scheduleBoundsFrame();
    }
  };
  doc.addEventListener("visibilitychange", onVisibilityChange);

  const resizeObserver = typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(() => {
      if (currentPageArea) emitBoundsIfChanged(currentPageArea);
    })
    : null;
  resizeObserver?.observe(host);

  const onWindowResize = (): void => {
    if (currentPageArea) emitBoundsIfChanged(currentPageArea);
  };
  win?.addEventListener("resize", onWindowResize);

  const onPageAreaElement = (element: HTMLElement | null): void => {
    if (unmounted) return;
    if (currentPageArea && currentPageArea !== element) {
      resizeObserver?.unobserve(currentPageArea);
    }
    currentPageArea = element;
    if (element) {
      resizeObserver?.observe(element);
      emitBoundsIfChanged(element);
      scheduleBoundsFrame();
    } else {
      stopBoundsLoop();
    }
  };

  const remoteStreamControl = resolveChromeRemoteStreamControl(actions);
  const ownedRemoteFrames =
    options.remoteFrames === undefined
      ? createAppSchemeRemoteFrameSource({
          surface,
          openRemoteFrames: (input) => actions.openRemoteFrames(input),
          ...(remoteStreamControl ? { remoteStreamControl } : {}),
        })
      : null;
  const syncOwnedRemoteTab = (snapshot: ChromeSnapshot | null): void => {
    if (!ownedRemoteFrames) return;
    const nextTabId =
      snapshot?.viewOnly?.status === "connected" && snapshot.chrome?.activeTabId
        ? snapshot.chrome.activeTabId
        : null;
    ownedRemoteFrames.setActiveTab(nextTabId);
  };
  syncOwnedRemoteTab(snapshotSlot.get());
  const unsubOwnedRemoteFrames = ownedRemoteFrames
    ? snapshotSlot.subscribe(() => syncOwnedRemoteTab(snapshotSlot.get()))
    : null;
  const remoteFrames = options.remoteFrames !== undefined ? options.remoteFrames : ownedRemoteFrames;

  const chromeHandle = mountChrome(host, {
    getSnapshot: () => snapshotSlot.get(),
    subscribe: (listener) => snapshotSlot.subscribe(listener),
    actions,
    popups: popupsHandle.slot,
    chromePool: popupsHandle.chromePool,
    onPageAreaElement,
    remoteFrames,
  });

  return {
    actions,
    windowCommands: bridge.window,
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      currentPageArea = null;
      stopBoundsLoop();
      resizeObserver?.disconnect();
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      win?.removeEventListener("resize", onWindowResize);
      unsubSnapshot();
      unsubTheme();
      unsubCutouts();
      unsubLocale();
      unsubFontScale();
      unsubOwnedRemoteFrames?.();
      chromeHandle.unmount();
      ownedRemoteFrames?.dispose();
      popupsHandle.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Preload resolver & in-memory fake for tests / standalone dev preview
// ---------------------------------------------------------------------------

export interface MemoryDetachedBrowserWindowCall {
  readonly action: string;
  readonly args: unknown;
}

export interface MemoryDetachedBrowserWindowController {
  readonly bridge: DetachedBrowserWindowBridgeClient;
  readonly calls: readonly MemoryDetachedBrowserWindowCall[];
  emitChromeSnapshot(snapshot: ChromeSnapshot): void;
  emitTheme(theme: "dark" | "light"): void;
  emitCutouts(cutouts: BridgeTitleBarCutouts): void;
  emitLocale(locale: string): void;
  emitFontsScale(scale: number): void;
}

function createEmitter<T>() {
  const listeners = new Set<(payload: T) => void>();
  return {
    subscribe(listener: (payload: T) => void): BridgeUnsubscribe {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(payload: T): void {
      for (const listener of [...listeners]) listener(payload);
    },
  };
}

export function createMemoryDetachedBrowserWindowBridge(
  bootstrapOverride: Partial<DetachedBrowserWindowBootstrapData> = {},
): MemoryDetachedBrowserWindowController {
  const base: DetachedBrowserWindowBootstrapData = {
    schemaVersion: 1,
    document: "browser-window",
    platform: "darwin",
    surface: { connectionId: "home", surfaceId: "default" },
    locale: "en",
    theme: "dark",
    storage: { entries: { "fleet-console.theme-hint": "dark" } },
    titleBar: {
      cutouts: {
        bandHeight: 52,
        leading: { width: 76, height: 28 },
        trailing: null,
      },
    },
    fonts: { scale: 1 },
    popupLayer: { mode: "same-document" },
  };
  const bootstrap: DetachedBrowserWindowBootstrapData = {
    ...base,
    ...bootstrapOverride,
    surface: { ...base.surface, ...bootstrapOverride.surface },
    storage: { entries: { ...base.storage.entries, ...bootstrapOverride.storage?.entries } },
    titleBar: { cutouts: { ...base.titleBar.cutouts, ...bootstrapOverride.titleBar?.cutouts } },
    fonts: { ...base.fonts, ...bootstrapOverride.fonts },
    popupLayer: { ...base.popupLayer, ...bootstrapOverride.popupLayer },
  };

  const calls: MemoryDetachedBrowserWindowCall[] = [];
  const record = (action: string, args: unknown): void => {
    calls.push({ action, args });
  };

  const fullChrome = createMemoryChromeBridgeClient(record);
  const detachedChrome: Record<string, unknown> = {};
  for (const key of Object.keys(CHROME_BRIDGE_ACTIONS) as ChromeBridgeActionKey[]) {
    if (DETACHED_WINDOW_CHROME_ACTIONS.has(CHROME_BRIDGE_ACTIONS[key].name)) {
      detachedChrome[key] = fullChrome[key];
    }
  }

  const chromeSnapshot = createEmitter<ChromeSnapshot>();
  const themeChanged = createEmitter<{ readonly theme: "dark" | "light" }>();
  const titleBarCutoutsChanged = createEmitter<BridgeTitleBarCutouts>();
  const localeChanged = createEmitter<{ readonly locale: string }>();
  const fontsScaleChanged = createEmitter<{ readonly scale: number }>();

  const bridge: DetachedBrowserWindowBridgeClient = {
    bootstrap,
    chrome: detachedChrome as unknown as DetachedChromeBridgeClient,
    pages: {
      async setBounds(input) {
        record("pages.setBounds", input);
        return { ok: true };
      },
    },
    window: {
      async minimize() {
        record("shell.windowMinimize", {});
        return { ok: true };
      },
      async toggleMaximize() {
        record("shell.windowToggleMaximize", {});
        return { ok: true };
      },
      async close() {
        record("shell.windowClose", {});
        return { ok: true };
      },
    },
    popups: {
      async setState(input) {
        record("popups.setState", input);
        return { ok: true };
      },
      async setSlots(input) {
        record("popups.setSlots", input);
        return { ok: true };
      },
      async completeToastMouse(input) {
        record("popups.completeToastMouse", input);
        return { ok: true };
      },
    },
    on: {
      chromeSnapshot: chromeSnapshot.subscribe,
      themeChanged: themeChanged.subscribe,
      titleBarCutoutsChanged: titleBarCutoutsChanged.subscribe,
      localeChanged: localeChanged.subscribe,
      fontsScaleChanged: fontsScaleChanged.subscribe,
    },
  };

  return {
    bridge,
    calls,
    emitChromeSnapshot(snapshot) {
      chromeSnapshot.emit(snapshot);
    },
    emitTheme(theme) {
      themeChanged.emit({ theme });
    },
    emitCutouts(cutouts) {
      titleBarCutoutsChanged.emit(cutouts);
    },
    emitLocale(locale) {
      localeChanged.emit({ locale });
    },
    emitFontsScale(scale) {
      fontsScaleChanged.emit({ scale });
    },
  };
}

export const DETACHED_PRELOAD_CHROME_METHODS: readonly DetachedChromeActionKey[] = Object.freeze(
  (Object.keys(CHROME_BRIDGE_ACTIONS) as ChromeBridgeActionKey[]).filter((key) =>
    DETACHED_WINDOW_CHROME_ACTIONS.has(CHROME_BRIDGE_ACTIONS[key].name),
  ) as DetachedChromeActionKey[],
);

export const DETACHED_PRELOAD_METHODS = Object.freeze({
  chrome: DETACHED_PRELOAD_CHROME_METHODS,
  pages: Object.freeze(["setBounds"] as const),
  window: Object.freeze(["minimize", "toggleMaximize", "close"] as const),
  popups: Object.freeze(["setState", "setSlots", "completeToastMouse"] as const),
} as const);

export const DETACHED_PRELOAD_ON_TOPICS: readonly (keyof DetachedBrowserWindowBridgeClient["on"])[] = Object.freeze([
  "chromeSnapshot",
  "themeChanged",
  "titleBarCutoutsChanged",
  "localeChanged",
  "fontsScaleChanged",
]);

const DETACHED_NOOP_UNSUBSCRIBE: BridgeUnsubscribe = () => {};
const detachedNoopSubscribe = (): BridgeUnsubscribe => DETACHED_NOOP_UNSUBSCRIBE;

export interface ResolvedDetachedBrowserWindowBridge {
  readonly mode: "preload" | "memory-fake";
  readonly bridge: DetachedBrowserWindowBridgeClient;
  readonly missingMethods: readonly string[];
  readonly missingTopics: readonly string[];
}

export function isDetachedBrowserWindowBridge(value: unknown): value is DetachedBrowserWindowBridgeClient {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  const bootstrap = candidate.bootstrap as Record<string, unknown> | undefined;
  return Boolean(
    bootstrap
    && bootstrap.document === "browser-window"
    && candidate.chrome
    && candidate.pages
    && candidate.window
    && candidate.popups
    && candidate.on,
  );
}

/**
 * Resolves `window.fleetDesktop` for `browser-window.html`.
 *
 * Strict separation invariant:
 * - Returns `"memory-fake"` ONLY when `window.fleetDesktop` is completely absent (`undefined` / `null`).
 * - Whenever `window.fleetDesktop` is present, ZERO fake methods or topics are ever mixed in:
 *   missing methods reject with `bridge_unavailable:<domain>.<method>` and missing topics become
 *   silent no-ops.
 */
export function resolveDetachedBrowserWindowBridge(
  targetWindow: { readonly fleetDesktop?: unknown } | undefined = typeof window !== "undefined" ? window : undefined,
): ResolvedDetachedBrowserWindowBridge {
  const raw = targetWindow?.fleetDesktop as Record<string, unknown> | undefined | null;
  if (raw === undefined || raw === null) {
    return {
      mode: "memory-fake",
      bridge: createMemoryDetachedBrowserWindowBridge().bridge,
      missingMethods: [],
      missingTopics: [],
    };
  }
  const bootstrap =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw.bootstrap as Record<string, unknown> | undefined)
      : undefined;
  if (!bootstrap || typeof bootstrap !== "object" || Array.isArray(bootstrap) || bootstrap.document !== "browser-window") {
    throw createBridgeUnavailableError("bootstrap");
  }

  const missingMethods: string[] = [];
  const missingTopics: string[] = [];
  const getRawObj = (key: string): Record<string, unknown> | null =>
    raw[key] && typeof raw[key] === "object" ? (raw[key] as Record<string, unknown>) : null;

  const adaptDomain = (
    domain: keyof typeof DETACHED_PRELOAD_METHODS,
    methods: readonly string[],
  ): Record<string, unknown> => {
    const src = getRawObj(domain);
    const adapted: Record<string, unknown> = {};
    for (const method of methods) {
      if (src && typeof src[method] === "function") {
        adapted[method] = (src[method] as (...a: unknown[]) => unknown).bind(src);
      } else {
        const qualified = `${domain}.${method}`;
        missingMethods.push(qualified);
        adapted[method] = async () => {
          throw createBridgeUnavailableError(qualified);
        };
      }
    }
    return adapted;
  };

  const rawOn = getRawObj("on");
  const adaptedOn: Record<string, unknown> = {};
  for (const topic of DETACHED_PRELOAD_ON_TOPICS) {
    if (rawOn && typeof rawOn[topic] === "function") {
      adaptedOn[topic] = (rawOn[topic] as (...a: unknown[]) => unknown).bind(rawOn);
    } else {
      missingTopics.push(topic);
      adaptedOn[topic] = detachedNoopSubscribe;
    }
  }

  return {
    mode: "preload",
    bridge: {
      bootstrap: bootstrap as unknown as DetachedBrowserWindowBootstrapData,
      chrome: adaptDomain("chrome", DETACHED_PRELOAD_METHODS.chrome) as unknown as DetachedChromeBridgeClient,
      pages: adaptDomain("pages", DETACHED_PRELOAD_METHODS.pages) as unknown as DetachedBrowserWindowBridgeClient["pages"],
      window: adaptDomain("window", DETACHED_PRELOAD_METHODS.window) as unknown as DetachedBrowserWindowBridgeClient["window"],
      popups: adaptDomain("popups", DETACHED_PRELOAD_METHODS.popups) as unknown as DetachedBrowserWindowBridgeClient["popups"],
      on: adaptedOn as unknown as DetachedBrowserWindowBridgeClient["on"],
    },
    missingMethods,
    missingTopics,
  };
}
