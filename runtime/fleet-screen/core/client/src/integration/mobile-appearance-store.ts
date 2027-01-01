import { useSyncExternalStore } from "react";
import type { ScreenSlots, ServerConnection } from "../../../../slots/index.js";
import type { MobileScheme } from "../../../../features/settings/shared/mobile-scheme.js";
import type { ScreenStorage } from "../runtime/screen-storage.js";
import { resolveServerMark } from "../runtime/server-store.js";
import { getScreenStorage, hasScreenStorage } from "../runtime/screen-runtime.js";
import { createListenerSet } from "./listener-set.js";

/*
 * 모바일 겉모습(색상 모드·글자 배율·인셋·시스템 바) — 자리(`shell.preferences`·`shell.insets`·
 * `shell.systemBars`·`shell.appVersion`)와 `ScreenStorage.device`로 구동하는 어댑터다.
 */

export type MobileColorMode = "system" | "dark" | "light";
export type MobileFontScale = "small" | "default" | "large";
export type MobileInsets = {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
};

export type MobileIdentityTone = "crimson" | "amber" | "moss" | "teal" | "cerulean" | "indigo" | "plum" | "rose";

export type MobileConsoleIdentity = {
  readonly label: string;
  readonly monogram: string | null;
  readonly tone: MobileIdentityTone | null;
  readonly address: string | null;
};

export type MobileAppearanceSnapshot = {
  readonly colorMode: MobileColorMode;
  readonly fontScale: MobileFontScale;
  readonly scheme: MobileScheme;
  readonly nativeOwned: boolean;
  readonly console: MobileConsoleIdentity | null;
  readonly appVersion: string | null;
  readonly chromeScrim: boolean;
  readonly edge: boolean;
  readonly gestureNavigation: boolean;
  readonly insets: MobileInsets | null;
};

export type MobileChromeTop = "bg" | "bg-deep" | "scrim";
export type MobileChromeBottom = "bg" | "bg-deep" | "surface" | "scrim";

const COLOR_MODE_KEY = "fleet-console.mobile-color-mode";
const FONT_SCALE_KEY = "fleet-console.mobile-font-scale";
const SHELL_INSET_PROPERTIES = [
  "--fleet-shell-inset-top",
  "--fleet-shell-inset-right",
  "--fleet-shell-inset-bottom",
  "--fleet-shell-inset-left",
] as const;

const listeners = createListenerSet();
let boundSlots: ScreenSlots | null = null;
let boundConnection: ServerConnection | null = null;
let boundStorage: ScreenStorage | null = null;
let installed = false;
let lastChrome = "";
let lastEdge = "";
let unsubSlotCleanups: Array<() => void> = [];

function isColorMode(value: unknown): value is MobileColorMode {
  return value === "system" || value === "dark" || value === "light";
}

function isFontScale(value: unknown): value is MobileFontScale {
  return value === "small" || value === "default" || value === "large";
}

function browserSystemScheme(): MobileScheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function resolveScheme(colorMode: MobileColorMode, system: MobileScheme): MobileScheme {
  return colorMode === "system" ? system : colorMode;
}

function storageDevice() {
  return (boundStorage ?? getScreenStorage()).device;
}

function readStored<T>(key: string, guard: (value: unknown) => value is T, fallback: T): T {
  const value = storageDevice().get(key);
  return guard(value) ? value : fallback;
}

function buildConsoleIdentity(conn: ServerConnection | null): MobileConsoleIdentity | null {
  if (!conn) return null;
  const label = conn.label.get().trim();
  if (!label) return null;
  const mark = resolveServerMark(conn);
  return {
    label,
    monogram: mark.letters,
    tone: mark.tone,
    address: conn.detail.get(),
  };
}

function hasNonZeroInsets(insets: MobileInsets): boolean {
  return insets.top > 0 || insets.right > 0 || insets.bottom > 0 || insets.left > 0;
}

function computeSnapshot(): MobileAppearanceSnapshot {
  const slots = boundSlots;
  const prefs = slots?.shell.preferences ?? null;
  const systemBars = slots?.shell.systemBars ?? null;
  const gestureNavigation = slots?.shell.gestureNavigation?.get() === true;
  const rawInsets = slots?.shell.insets.get() ?? null;
  const insets = rawInsets && (systemBars !== null || hasNonZeroInsets(rawInsets)) ? rawInsets : null;

  if (prefs) {
    const colorMode = prefs.colorMode.get();
    const fontScale = prefs.textSize.get();
    const system = prefs.systemScheme.get();
    return {
      colorMode,
      fontScale,
      scheme: resolveScheme(colorMode, system),
      nativeOwned: true,
      console: buildConsoleIdentity(boundConnection),
      appVersion: slots?.shell.appVersion ?? null,
      chromeScrim: systemBars !== null,
      edge: systemBars !== null,
      gestureNavigation,
      insets,
    };
  }

  const colorMode = readStored(COLOR_MODE_KEY, isColorMode, "system");
  const fontScale = readStored(FONT_SCALE_KEY, isFontScale, "default");
  return {
    colorMode,
    fontScale,
    scheme: resolveScheme(colorMode, browserSystemScheme()),
    nativeOwned: false,
    console: buildConsoleIdentity(boundConnection),
    appVersion: slots?.shell.appVersion ?? null,
    chromeScrim: systemBars !== null,
    edge: systemBars !== null,
    gestureNavigation,
    insets,
  };
}

const DEFAULT_MOBILE_APPEARANCE_SNAPSHOT: MobileAppearanceSnapshot = {
  colorMode: "system",
  fontScale: "default",
  scheme: "dark",
  nativeOwned: false,
  console: null,
  appVersion: null,
  chromeScrim: false,
  edge: false,
  gestureNavigation: false,
  insets: null,
};

let snapshot: MobileAppearanceSnapshot = DEFAULT_MOBILE_APPEARANCE_SNAPSHOT;

function applyToDocument(next: MobileAppearanceSnapshot): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-mobile-scheme", next.scheme);
  root.setAttribute("data-mobile-font-scale", next.fontScale);
  root.toggleAttribute("data-mobile-gesture-nav", next.gestureNavigation);
  if (next.insets) {
    const { top, right, bottom, left } = next.insets;
    root.style.setProperty("--fleet-shell-inset-top", `${top}px`);
    root.style.setProperty("--fleet-shell-inset-right", `${right}px`);
    root.style.setProperty("--fleet-shell-inset-bottom", `${bottom}px`);
    root.style.setProperty("--fleet-shell-inset-left", `${left}px`);
  } else {
    for (const property of SHELL_INSET_PROPERTIES) root.style.removeProperty(property);
  }
}

function setSnapshot(next: MobileAppearanceSnapshot): void {
  const same = next.colorMode === snapshot.colorMode
    && next.fontScale === snapshot.fontScale
    && next.scheme === snapshot.scheme
    && next.nativeOwned === snapshot.nativeOwned
    && next.console?.label === snapshot.console?.label
    && next.console?.monogram === snapshot.console?.monogram
    && next.console?.tone === snapshot.console?.tone
    && next.console?.address === snapshot.console?.address
    && next.appVersion === snapshot.appVersion
    && next.chromeScrim === snapshot.chromeScrim
    && next.edge === snapshot.edge
    && next.gestureNavigation === snapshot.gestureNavigation
    && next.insets?.top === snapshot.insets?.top
    && next.insets?.right === snapshot.insets?.right
    && next.insets?.bottom === snapshot.insets?.bottom
    && next.insets?.left === snapshot.insets?.left;
  applyToDocument(next);
  if (same) return;
  snapshot = next;
  listeners.emit();
}

function syncFromSources(): void {
  setSnapshot(computeSnapshot());
}

/** `mountScreen`이 자리 묶음·대표의 연결·저장소 창구를 연결한다. 반환값으로 구독을 정리한다. */
export function bindMobileAppearanceSlots(
  slots: ScreenSlots | null,
  connection: ServerConnection | null = null,
  storage: ScreenStorage | null = null,
): () => void {
  for (const off of unsubSlotCleanups) off();
  unsubSlotCleanups = [];
  boundSlots = slots;
  boundConnection = connection;
  boundStorage = storage;
  lastChrome = "";
  lastEdge = "";

  if (slots) {
    unsubSlotCleanups.push(slots.shell.insets.subscribe(syncFromSources));
    if (slots.shell.gestureNavigation) {
      unsubSlotCleanups.push(slots.shell.gestureNavigation.subscribe(syncFromSources));
    }
    const prefs = slots.shell.preferences;
    if (prefs) {
      unsubSlotCleanups.push(
        prefs.colorMode.subscribe(syncFromSources),
        prefs.textSize.subscribe(syncFromSources),
        prefs.systemScheme.subscribe(syncFromSources),
      );
    } else {
      const dev = (storage ?? getScreenStorage()).device;
      unsubSlotCleanups.push(
        dev.subscribe(COLOR_MODE_KEY, syncFromSources),
        dev.subscribe(FONT_SCALE_KEY, syncFromSources),
      );
    }
  }
  if (connection) {
    unsubSlotCleanups.push(
      connection.label.subscribe(syncFromSources),
      connection.detail.subscribe(syncFromSources),
      connection.mark.subscribe(syncFromSources),
    );
  }

  syncFromSources();
  return () => {
    for (const off of unsubSlotCleanups) off();
    unsubSlotCleanups = [];
    if (boundSlots === slots) boundSlots = null;
    if (boundConnection === connection) boundConnection = null;
    if (boundStorage === storage) boundStorage = null;
  };
}

/** 앱 시작에 한 번 — 브라우저 미디어 쿼리 변경을 구독하고 루트 속성을 맞춘다. */
export function installMobileAppearance(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  if (boundStorage !== null || boundSlots?.shell.preferences || hasScreenStorage()) {
    syncFromSources();
  } else {
    applyToDocument(snapshot);
  }
  if (typeof window.matchMedia === "function") {
    const query = window.matchMedia("(prefers-color-scheme: light)");
    query.addEventListener("change", () => {
      if (boundSlots?.shell.preferences || snapshot.colorMode !== "system") return;
      if (boundStorage !== null || hasScreenStorage()) syncFromSources();
    });
  }
}

export function getMobileAppearanceSnapshot(): MobileAppearanceSnapshot {
  return snapshot;
}

export function useMobileAppearance(): MobileAppearanceSnapshot {
  return useSyncExternalStore(listeners.subscribe, getMobileAppearanceSnapshot, getMobileAppearanceSnapshot);
}

function commit(colorMode: MobileColorMode, fontScale: MobileFontScale): void {
  const prefs = boundSlots?.shell.preferences ?? null;
  if (prefs) {
    if (colorMode !== prefs.colorMode.get()) prefs.setColorMode(colorMode);
    if (fontScale !== prefs.textSize.get()) prefs.setTextSize(fontScale);
    syncFromSources();
    return;
  }
  storageDevice().set(COLOR_MODE_KEY, colorMode);
  storageDevice().set(FONT_SCALE_KEY, fontScale);
  syncFromSources();
}

export function setMobileColorMode(colorMode: MobileColorMode): void {
  if (!isColorMode(colorMode) || colorMode === snapshot.colorMode) return;
  commit(colorMode, snapshot.fontScale);
}

export function setMobileFontScale(fontScale: MobileFontScale): void {
  if (!isFontScale(fontScale) || fontScale === snapshot.fontScale) return;
  commit(snapshot.colorMode, fontScale);
}

export function reportMobileChrome(requestedTop: MobileChromeTop, requestedBottom: MobileChromeBottom): void {
  const systemBars = boundSlots?.shell.systemBars ?? null;
  if (!systemBars) return;
  const key = `${requestedTop}|${requestedBottom}`;
  if (key === lastChrome) return;
  lastChrome = key;
  systemBars.setSurfaces({ top: requestedTop, bottom: requestedBottom });
}

export function forgetReportedMobileChrome(): void {
  lastChrome = "";
}

export function reportMobileEdge(): void {
  const systemBars = boundSlots?.shell.systemBars ?? null;
  if (!systemBars || lastEdge !== "") return;
  lastEdge = "on";
  systemBars.setEdgeToEdge(true);
}

export function forgetReportedMobileEdge(): void {
  lastEdge = "";
}

