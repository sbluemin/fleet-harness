import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import type {
  BackNavigation,
  DevicePreferences,
  FontSlot,
  PopupLayerSlot,
  ShellSlot,
  SystemBars,
} from "@fleet-console/screen/slots";
import {
  type BottomSurfaceToken,
  type ColorMode,
  type MobileBridgeWindow,
  type NativeAppearanceOutMessage,
  type SafeAreaInsets,
  type TextSize,
  type TopSurfaceToken,
  normalizeAppearanceSnapshot,
  normalizeStorageSnapshot,
  postAppearanceMessage,
  readEventDetail,
} from "./bridge.js";
import { createMobileDeviceStorage, type MobileDeviceStorage } from "./device-storage.js";
import { createSlotValue, readonlySlotValue } from "./slot-value.js";

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const LOCALE_TAG_RE = /^[A-Za-z0-9-]{1,35}$/;
const VALID_COLOR_MODES = new Set<ColorMode>(["system", "dark", "light"]);
const VALID_TEXT_SIZES = new Set<TextSize>(["small", "default", "large"]);
const VALID_TOP_SURFACES = new Set<TopSurfaceToken>(["bg", "bg-deep", "scrim"]);
const VALID_BOTTOM_SURFACES = new Set<BottomSurfaceToken>(["bg", "bg-deep", "surface", "scrim"]);
const DEFAULT_SCRIM_COLOR = "#00000080";

interface ResolvedColors {
  background: string;
  foreground: string;
  bg: string;
  bgDeep: string;
  surface: string;
  scrim: string;
}

const FALLBACK_COLORS: Record<"dark" | "light", ResolvedColors> = {
  dark: {
    background: "#141414",
    foreground: "#f2f2f2",
    bg: "#141414",
    bgDeep: "#0f0f0f",
    surface: "#1c1c1c",
    scrim: DEFAULT_SCRIM_COLOR,
  },
  light: {
    background: "#ffffff",
    foreground: "#111111",
    bg: "#ffffff",
    bgDeep: "#f4f4f5",
    surface: "#f8f8f9",
    scrim: DEFAULT_SCRIM_COLOR,
  },
};

function sameInsets(a: SafeAreaInsets, b: SafeAreaInsets): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
}

function isValidHexColor(value: string): boolean {
  return HEX_COLOR_RE.test(value);
}

export interface CreateMobileShellSlotsOptions {
  readonly win?: MobileBridgeWindow;
  readonly doc?: Document | null;
  readonly popupRoot?: HTMLElement | null;
  readonly bundledFonts?: readonly string[];
  readonly postMessage?: (message: NativeAppearanceOutMessage) => void;
  readonly warn?: (message: string) => void;
}

export interface MobileShellSlotsBundle {
  readonly shell: ShellSlot;
  readonly popups: PopupLayerSlot;
  readonly fonts: FontSlot;
  readonly pages: null;
  readonly updates: null;
  readonly storage: MobileDeviceStorage;
  /** Inspect active popup hold count (tests / diagnostics). */
  getPopupHoldCount(): number;
  /** Inspect active popup show count (tests / diagnostics). */
  getPopupShowCount(): number;
  dispose(): void;
}

/**
 * Mobile shell, popup layer, and font slots (mobile-internal-spec v1.1 §0, §4.1–§4.2; contract §6.2–§6.6).
 *
 * Shared TypeScript across Android WebView and iOS WKWebView.
 */
export function createMobileShellSlots(options: CreateMobileShellSlotsOptions = {}): MobileShellSlotsBundle {
  const win = options.win ?? (typeof window !== "undefined" ? (window as unknown as MobileBridgeWindow) : undefined);
  const doc = options.doc !== undefined ? options.doc : (typeof document !== "undefined" ? document : null);
  const send = (message: NativeAppearanceOutMessage): boolean => {
    if (!options.postMessage) return postAppearanceMessage(win, message);
    options.postMessage(message);
    return true;
  };

  const initialAppearance = normalizeAppearanceSnapshot(win?.__fleetMobileAppearance);
  const foldWindow = createSlotValue(initialAppearance.foldWindow);
  const gestureNavigation = createSlotValue<boolean>(initialAppearance.gestureNavigation);
  const insets = createSlotValue<SafeAreaInsets>(initialAppearance.insets);
  const colorMode = createSlotValue<ColorMode>(initialAppearance.colorMode);
  const textSize = createSlotValue<TextSize>(initialAppearance.fontScale);
  const systemScheme = createSlotValue<"dark" | "light">(initialAppearance.systemScheme);
  const fontScale = createSlotValue<number>(initialAppearance.systemFontScale);

  const storage = createMobileDeviceStorage({
    initialValues: normalizeStorageSnapshot(win?.__fleetMobileStorage),
    postMessage: send,
  });

  let readySignaled = false;
  const signalReady = (): void => {
    if (readySignaled) return;
    readySignaled = true;
    send({ v: 1, type: "ready" });
  };

  let lastSentLocale: string | null = null;
  const setLocale = (locale: string): void => {
    if (typeof locale !== "string") return;
    const trimmed = locale.trim();
    if (trimmed === lastSentLocale || !LOCALE_TAG_RE.test(trimmed)) return;
    if (send({ v: 1, type: "locale", locale: trimmed })) lastSentLocale = trimmed;
  };

  const warnFn = options.warn ?? ((message: string) => console.warn(message));
  let lastValidColors: Partial<ResolvedColors> = {};
  let lastSentColors: (ResolvedColors & { readonly scheme: "dark" | "light" }) | null = null;

  const setAppearance: ShellSlot["setAppearance"] = (appearance) => {
    const scheme = appearance.scheme === "light" ? "light" : appearance.scheme === "dark" ? "dark" : null;
    if (!scheme) return;

    const defaults = FALLBACK_COLORS[scheme];
    const invalidFields: string[] = [];

    const resolveField = (
      field: keyof ResolvedColors,
      raw: string | undefined,
      fallbackWhenOmitted?: string,
    ): string => {
      if (raw === undefined) {
        return fallbackWhenOmitted ?? lastValidColors[field] ?? defaults[field];
      }
      if (typeof raw === "string" && isValidHexColor(raw)) {
        lastValidColors[field] = raw;
        return raw;
      }
      invalidFields.push(field);
      return lastValidColors[field] ?? defaults[field];
    };

    const background = resolveField("background", appearance.background);
    const foreground = resolveField("foreground", appearance.foreground);
    // When `surfaces` is omitted (e.g., screen could not resolve scrim), keep the last valid
    // surface values if available, falling back to `background` / default scrim on first paint.
    const bg = resolveField("bg", appearance.surfaces?.bg, lastValidColors.bg ?? background);
    const bgDeep = resolveField("bgDeep", appearance.surfaces?.bgDeep, lastValidColors.bgDeep ?? background);
    const surface = resolveField("surface", appearance.surfaces?.surface, lastValidColors.surface ?? background);
    const scrim = resolveField(
      "scrim",
      appearance.surfaces?.scrim,
      lastValidColors.scrim ?? DEFAULT_SCRIM_COLOR,
    );

    if (appearance.surfaces?.bg === undefined) lastValidColors.bg = bg;
    if (appearance.surfaces?.bgDeep === undefined) lastValidColors.bgDeep = bgDeep;
    if (appearance.surfaces?.surface === undefined) lastValidColors.surface = surface;
    if (appearance.surfaces?.scrim === undefined) lastValidColors.scrim = scrim;

    if (invalidFields.length > 0) {
      warnFn(
        `[fleet-mobile] setAppearance kept last valid color for non-hex field(s): ${invalidFields.join(", ")}`,
      );
    }

    if (
      lastSentColors &&
      lastSentColors.scheme === scheme &&
      lastSentColors.background === background &&
      lastSentColors.foreground === foreground &&
      lastSentColors.bg === bg &&
      lastSentColors.bgDeep === bgDeep &&
      lastSentColors.surface === surface &&
      lastSentColors.scrim === scrim
    ) {
      return;
    }
    lastSentColors = { scheme, background, foreground, bg, bgDeep, surface, scrim };
    send({ v: 1, type: "colors", scheme, background, foreground, bg, bgDeep, surface, scrim });
  };

  const systemBars: SystemBars = {
    setSurfaces(surfaces) {
      if (!VALID_TOP_SURFACES.has(surfaces.top) || !VALID_BOTTOM_SURFACES.has(surfaces.bottom)) return;
      send({ v: 1, type: "chrome", top: surfaces.top, bottom: surfaces.bottom });
    },
    setEdgeToEdge(enabled) {
      send({ v: 1, type: "edge", on: Boolean(enabled) });
    },
  };

  const preferences: DevicePreferences = {
    colorMode: readonlySlotValue(colorMode),
    setColorMode(mode) {
      if (!VALID_COLOR_MODES.has(mode)) return;
      colorMode.set(mode);
      send({ v: 1, type: "set", colorMode: mode, fontScale: textSize.get() });
    },
    textSize: readonlySlotValue(textSize),
    setTextSize(size) {
      if (!VALID_TEXT_SIZES.has(size)) return;
      textSize.set(size);
      send({ v: 1, type: "set", colorMode: colorMode.get(), fontScale: size });
    },
    systemScheme: readonlySlotValue(systemScheme),
  };

  const openExternal = (url: string): void => {
    if (typeof url !== "string") return;
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      return;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
    send({ v: 1, type: "open", url: parsed.href });
  };

  // Hardware/gesture back navigation (LIFO) wired to `window.__fleetMobileBack()`.
  const backHandlers: Array<() => boolean> = [];
  const back: BackNavigation = {
    register(handler) {
      backHandlers.push(handler);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const idx = backHandlers.lastIndexOf(handler);
        if (idx >= 0) backHandlers.splice(idx, 1);
      };
    },
  };

  const invokeBack = (): boolean => {
    for (let i = backHandlers.length - 1; i >= 0; i -= 1) {
      const handler = backHandlers[i];
      if (!handler) continue;
      try {
        if (handler() === true) return true;
      } catch {
        // Ignore a throwing handler so lower handlers or native back still run.
      }
    }
    const history = win?.history;
    if (history && history.state?.idx > 0) {
      history.back();
      return true;
    }
    return false;
  };
  if (win) {
    win.__fleetMobileBack = invokeBack;
  }

  // Subscribe to native appearance updates (`insets`, `preferences`, `fonts.scale`).
  const onAppearanceEvent = (event: Event): void => {
    const raw = readEventDetail(event) ?? win?.__fleetMobileAppearance;
    const next = normalizeAppearanceSnapshot(raw);
    if (!sameInsets(insets.get(), next.insets)) {
      insets.set(next.insets);
    }
    const previous = foldWindow.get();
    if (previous?.width !== next.foldWindow?.width || previous?.height !== next.foldWindow?.height) {
      foldWindow.set(next.foldWindow);
    }
    if (gestureNavigation.get() !== next.gestureNavigation) {
      gestureNavigation.set(next.gestureNavigation);
    }
    colorMode.set(next.colorMode);
    textSize.set(next.fontScale);
    systemScheme.set(next.systemScheme);
    fontScale.set(next.systemFontScale);
  };
  win?.addEventListener("fleet-mobile-appearance", onAppearanceEvent);

  // Same-document popup layer (spec §0 / contract §6.3).
  let createdPopupElement: HTMLElement | null = null;
  let initialPopupRoot: HTMLElement | null = null;
  if (options.popupRoot !== undefined) {
    initialPopupRoot = options.popupRoot;
  } else if (doc?.body) {
    const el = doc.createElement("div");
    el.setAttribute("data-fleet-popup-root", "true");
    doc.body.appendChild(el);
    createdPopupElement = el;
    initialPopupRoot = el;
  }
  const popupRoot = createSlotValue<HTMLElement | null>(initialPopupRoot);
  let popupHoldCount = 0;
  let popupShowCount = 0;

  const popups: PopupLayerSlot = {
    root: readonlySlotValue(popupRoot),
    hold(): () => void {
      popupHoldCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        popupHoldCount = Math.max(0, popupHoldCount - 1);
      };
    },
    show(): () => void {
      // Mobile popups live in the same document, so non-capturing popups need no native window show.
      popupShowCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        popupShowCount = Math.max(0, popupShowCount - 1);
      };
    },
  };

  const fonts: FontSlot = {
    // Contract v0.40: mobile cannot list device fonts, so the value never changes.
    deviceFonts: readonlySlotValue(createSlotValue<"granted" | "prompt" | "denied" | "unavailable">("unavailable")),
    listDeviceFonts: async () => null,
    bundled: Object.freeze([...(options.bundledFonts ?? SCREEN_BUNDLED_FONTS)]),
    scale: readonlySlotValue(fontScale),
  };

  const shell: ShellSlot = {
    appVersion: initialAppearance.appVersion,
    screenSource: "bundled",
    mobile: true,
    layout: "compact",
    routeBase: "/console",
    signalReady,
    setLocale,
    insets: readonlySlotValue(insets),
    foldWindow: readonlySlotValue(foldWindow),
    gestureNavigation: readonlySlotValue(gestureNavigation),
    setAppearance,
    systemBars,
    preferences,
    storage,
    openLocalPath: null,
    openExternal,
    window: null,
    back,
    managed: null,
  };

  return {
    shell,
    popups,
    fonts,
    pages: null,
    updates: null,
    storage,
    getPopupHoldCount: () => popupHoldCount,
    getPopupShowCount: () => popupShowCount,
    dispose(): void {
      win?.removeEventListener("fleet-mobile-appearance", onAppearanceEvent);
      if (win && win.__fleetMobileBack === invokeBack) {
        delete win.__fleetMobileBack;
      }
      backHandlers.length = 0;
      if (createdPopupElement) {
        createdPopupElement.remove();
        createdPopupElement = null;
        popupRoot.set(null);
      }
    },
  };
}
