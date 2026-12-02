import {
  createConnection,
  type ManagedConnection,
} from "@fleet-console/screen/connection";
import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import type {
  BackNavigation,
  ConnectionSlot,
  DevicePreferences,
  FontSlot,
  ScreenSlots,
  ServerConnection,
  ShellSlot,
  SystemBars,
} from "@fleet-console/screen/slots";

import {
  createSlotValue,
  createWebTransport,
  type CreateWebConnectionOptions,
} from "../../web-connection.js";
import {
  createInDocumentPopupLayer,
  openSafeExternalUrl,
  type WebFontsWindow,
  type WebSlotsHandle,
} from "../../web-slots.js";
import {
  installWebConnectionWake,
  type InstallWebConnectionWakeOptions,
} from "../../web-wake.js";
import {
  classifyMobileLegacyVersion,
  MOBILE_LEGACY_MIN_SUPPORTED_VERSION,
  mountMobileLegacyUpdateBanner,
  type MobileLegacyUpdateBannerHandle,
  type MobileLegacyVersionStatus,
} from "./update-banner.js";

const APPEARANCE_GLOBAL = "__fleetMobileAppearance";
const APPEARANCE_EVENT = "fleet-mobile-appearance";
const APPEARANCE_HANDLER = "fleetAppearance";
const PAINT_SIGNAL_GLOBAL = "__fleetMobilePaintSignal";
const PAINTED_GLOBAL = "__fleetMobilePainted";
const PAINTED_EVENT = "fleet-mobile-painted";
const BACK_GLOBAL = "__fleetMobileBack";

const DEFAULT_PAINT_FALLBACK_MS = 100;
const CONSOLE_LABEL_MAX = 64;
const CONSOLE_MONOGRAM_MAX = 3;
const APP_VERSION_MAX = 64;

const IDENTITY_TONES = new Set([
  "crimson",
  "amber",
  "moss",
  "teal",
  "cerulean",
  "indigo",
  "plum",
  "rose",
] as const);

const SHELL_INSET_PROPERTIES = [
  "--fleet-shell-inset-top",
  "--fleet-shell-inset-right",
  "--fleet-shell-inset-bottom",
  "--fleet-shell-inset-left",
] as const;

type MobileColorMode = "system" | "dark" | "light";
type MobileFontScale = "small" | "default" | "large";
type MobileScheme = "dark" | "light";
type MobileIdentityTone = "crimson" | "amber" | "moss" | "teal" | "cerulean" | "indigo" | "plum" | "rose";

interface MobileInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface ParsedConsoleIdentity {
  readonly label: string;
  readonly monogram: string | null;
  readonly tone: MobileIdentityTone | null;
  // 계약 v0.11: console.address는 의도적으로 읽지도 보관하지도 않는다.
}

interface ParsedNativeAppearance {
  readonly colorMode: MobileColorMode;
  readonly systemScheme: MobileScheme;
  readonly fontScale: MobileFontScale;
  readonly console: ParsedConsoleIdentity | null;
  readonly appVersion: string | null;
  readonly chromeScrim: boolean;
  readonly edge: boolean;
  readonly insets: MobileInsets | null;
}

export interface NativeMessageTarget {
  postMessage(body: string): void;
}

export interface MobileLegacyWindow extends WebFontsWindow {
  readonly webkit?: {
    readonly messageHandlers?: Readonly<Record<string, NativeMessageTarget | undefined>>;
  };
  readonly fleetAppearance?: NativeMessageTarget;
  __fleetMobileAppearance?: unknown;
  __fleetMobilePaintSignal?: boolean;
  __fleetMobilePainted?: boolean;
  __fleetMobileBack?: () => boolean;
  readonly requestAnimationFrame?: (callback: (time: number) => void) => number;
  readonly cancelAnimationFrame?: (handle: number) => void;
  addEventListener?(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
  dispatchEvent?(event: Event): boolean;
}

export interface CreateMobileLegacySlotsOptions {
  /** 진입점에서 읽어 넘긴 User-Agent(정적 업데이트 배너 판별용). */
  readonly userAgent?: string;
  readonly connection?: CreateWebConnectionOptions;
  readonly document?: Document | null;
  readonly window?: MobileLegacyWindow | null;
  readonly popupContainer?: HTMLElement | null;
  readonly minSupportedVersion?: string;
  readonly initialLocale?: string;
  readonly paintFallbackMs?: number;
  readonly wake?: Omit<InstallWebConnectionWakeOptions, "window" | "document">;
}

export interface MobileLegacySlotsHandle extends WebSlotsHandle {
  readonly updateBanner: MobileLegacyUpdateBannerHandle;
  getVersionStatus(): MobileLegacyVersionStatus;
}

const ZERO_INSETS: MobileInsets = { top: 0, right: 0, bottom: 0, left: 0 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isColorMode(value: unknown): value is MobileColorMode {
  return value === "system" || value === "dark" || value === "light";
}

function isFontScale(value: unknown): value is MobileFontScale {
  return value === "small" || value === "default" || value === "large";
}

function isScheme(value: unknown): value is MobileScheme {
  return value === "dark" || value === "light";
}

function isIdentityTone(value: unknown): value is MobileIdentityTone {
  return typeof value === "string" && IDENTITY_TONES.has(value as MobileIdentityTone);
}

function parseInsets(value: unknown): MobileInsets | null {
  if (!isRecord(value)) return null;
  const { top, right, bottom, left } = value;
  if (
    typeof top !== "number" || !Number.isFinite(top) || top < 0
    || typeof right !== "number" || !Number.isFinite(right) || right < 0
    || typeof bottom !== "number" || !Number.isFinite(bottom) || bottom < 0
    || typeof left !== "number" || !Number.isFinite(left) || left < 0
  ) {
    return null;
  }
  return { top, right, bottom, left };
}

function parseConsoleIdentity(value: unknown): ParsedConsoleIdentity | null {
  if (!isRecord(value)) return null;
  const label = typeof value.label === "string" ? value.label.trim() : "";
  if (label.length === 0 || [...label].length > CONSOLE_LABEL_MAX) return null;
  const rawMonogram = typeof value.monogram === "string" ? value.monogram.trim() : "";
  const monogram = rawMonogram.length > 0 && [...rawMonogram].length <= CONSOLE_MONOGRAM_MAX
    ? rawMonogram
    : null;
  const tone = isIdentityTone(value.tone) ? value.tone : null;
  return { label, monogram, tone };
}

function parseAppVersion(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const version = typeof value.version === "string" ? value.version.trim() : "";
  return version.length > 0 && version.length <= APP_VERSION_MAX ? version : null;
}

function parseNativeAppearance(value: unknown): ParsedNativeAppearance | null {
  if (!isRecord(value)) return null;
  if (
    value.v !== 1
    || !isColorMode(value.colorMode)
    || !isScheme(value.systemScheme)
    || !isFontScale(value.fontScale)
  ) {
    return null;
  }
  const chrome = isRecord(value.chrome) ? value.chrome : null;
  return {
    colorMode: value.colorMode,
    systemScheme: value.systemScheme,
    fontScale: value.fontScale,
    console: parseConsoleIdentity(value.console),
    appVersion: parseAppVersion(value.app),
    chromeScrim: chrome?.scrim === true,
    edge: chrome?.edge === true,
    insets: parseInsets(value.insets),
  };
}

function readNativeAppearance(win: MobileLegacyWindow | null): ParsedNativeAppearance | null {
  if (win === null) return null;
  return parseNativeAppearance((win as unknown as Record<string, unknown>)[APPEARANCE_GLOBAL]);
}

function resolveNativeTarget(win: MobileLegacyWindow | null): NativeMessageTarget | null {
  if (win === null) return null;
  const ios = win.webkit?.messageHandlers?.[APPEARANCE_HANDLER];
  if (ios && typeof ios.postMessage === "function") return ios;
  const android = win.fleetAppearance;
  if (android && typeof android.postMessage === "function") return android;
  return null;
}

function postNativeMessage(
  win: MobileLegacyWindow | null,
  body: Readonly<Record<string, string | number | boolean>>,
): boolean {
  const target = resolveNativeTarget(win);
  if (target === null) return false;
  try {
    target.postMessage(JSON.stringify(body));
    return true;
  } catch {
    return false;
  }
}

function extractMark(
  identity: ParsedConsoleIdentity | null,
): { readonly letters: string; readonly tone: MobileIdentityTone } | null {
  if (identity === null || identity.monogram === null || identity.tone === null) return null;
  return { letters: identity.monogram, tone: identity.tone };
}

function resolveScheme(colorMode: MobileColorMode, systemScheme: MobileScheme): MobileScheme {
  return colorMode === "system" ? systemScheme : colorMode;
}

function sameInsets(left: MobileInsets, right: MobileInsets): boolean {
  return left.top === right.top
    && left.right === right.right
    && left.bottom === right.bottom
    && left.left === right.left;
}

/**
 * 옛 모바일 앱(`mobile-v0.2.0`~`v0.10.0`)용 여섯 자리 호환 구현(`ScreenSlots`, 계약 6·9절 v0.28).
 *
 * - `__fleetMobileAppearance`가 있으면 `preferences`·`systemBars`·`insets`·`label`·`mark`에 연결한다(단 `console.address`는 버려 `detail`을 항상 `null`로 유지).
 * - `__fleetMobileAppearance`가 없는 초기 세대(`v0.3.3` 이하)는 `preferences: null`, `systemBars: null`로 안전 폴백한다.
 * - `shell.back`은 LIFO 스택을 `window.__fleetMobileBack`에 연결한다.
 * - `shell.signalReady`는 `__fleetMobilePaintSignal = true` → `__fleetMobilePainted = true` + `fleet-mobile-painted` 이벤트를 1회 발송한다.
 * - 하한(`0.9.0`)보다 앞선 세대(`below-floor`, `pre-0.4.0`)에는 TestFlight·Firebase 업데이트 안내 정적 배너를 직접 표시한다.
 */
export function createMobileLegacySlots(
  options: CreateMobileLegacySlotsOptions = {},
): MobileLegacySlotsHandle {
  const doc = options.document !== undefined
    ? options.document
    : (typeof document !== "undefined" ? document : null);
  const win = options.window !== undefined
    ? options.window
    : (typeof window !== "undefined" ? (window as unknown as MobileLegacyWindow) : null);
  const userAgent = options.userAgent ?? "";
  const minSupportedVersion = options.minSupportedVersion ?? MOBILE_LEGACY_MIN_SUPPORTED_VERSION;
  const paintFallbackMs = options.paintFallbackMs ?? DEFAULT_PAINT_FALLBACK_MS;

  let disposed = false;
  let native = readNativeAppearance(win);

  // --- 공용 연결(`createConnection` + `createWebTransport`) ---
  // `id: "remote"`, `kind: "remote"`, `detail: null` 고정(console.address 미보관); `label`/`mark`는 네이티브 우선.
  const label = createSlotValue<string>(native?.console?.label ?? options.connection?.initialLabel ?? "Fleet Console");
  const detail = createSlotValue<string | null>(null);
  const mark = createSlotValue<{ readonly letters: string; readonly tone: MobileIdentityTone } | null>(
    extractMark(native?.console ?? null) ?? options.connection?.mark ?? null,
  );

  const transport = createWebTransport({
    ...options.connection,
    isLoopback: false,
    onStatusName(name) {
      if (!native?.console?.label) {
        label.set(name);
      }
      options.connection?.onStatusName?.(name);
    },
  });

  const reconnect = options.connection?.reconnectBaseMs !== undefined || options.connection?.reconnectMaxMs !== undefined
    ? {
      ...(options.connection.reconnectBaseMs !== undefined ? { baseMs: options.connection.reconnectBaseMs } : {}),
      ...(options.connection.reconnectMaxMs !== undefined ? { maxMs: options.connection.reconnectMaxMs } : {}),
    }
    : undefined;

  const connection: ManagedConnection = createConnection(transport, {
    id: options.connection?.id ?? "remote",
    kind: options.connection?.kind ?? "remote",
    label,
    detail,
    mark,
    ...(options.connection?.requiredMinor !== undefined ? { requiredMinor: options.connection.requiredMinor } : {}),
    ...(reconnect !== undefined ? { reconnect } : {}),
    ...(options.connection?.timers !== undefined ? { timers: options.connection.timers } : {}),
  });

  const disposeWake = installWebConnectionWake(connection, {
    window: win,
    document: doc,
    ...options.wake,
  });

  const connections: ConnectionSlot = {
    all: createSlotValue<readonly ServerConnection[]>([connection]),
    home: null,
    manage: null,
    preferred: null,
  };

  // --- 인셋·외형·시스템바 상태 ---
  const insets = createSlotValue<MobileInsets>(native?.insets ?? ZERO_INSETS);
  const colorMode = createSlotValue<MobileColorMode>(native?.colorMode ?? "system");
  const textSize = createSlotValue<MobileFontScale>(native?.fontScale ?? "default");
  const systemScheme = createSlotValue<MobileScheme>(native?.systemScheme ?? "dark");

  let wroteInsetProperties = false;
  let lastChromeKey = "";
  let lastRequestedSurfaces: {
    readonly top: "bg" | "bg-deep" | "scrim";
    readonly bottom: "bg" | "bg-deep" | "surface" | "scrim";
  } | null = null;
  let edgeRequested = false;
  let edgeSent = false;

  function applyDocumentAppearance(nextNative: ParsedNativeAppearance | null): void {
    if (!doc?.documentElement) return;
    const root = doc.documentElement;
    if (nextNative !== null) {
      root.setAttribute("data-mobile-scheme", resolveScheme(colorMode.get(), systemScheme.get()));
      root.setAttribute("data-mobile-font-scale", textSize.get());
      if (nextNative.insets !== null) {
        const { top, right, bottom, left } = nextNative.insets;
        root.style?.setProperty("--fleet-shell-inset-top", `${top}px`);
        root.style?.setProperty("--fleet-shell-inset-right", `${right}px`);
        root.style?.setProperty("--fleet-shell-inset-bottom", `${bottom}px`);
        root.style?.setProperty("--fleet-shell-inset-left", `${left}px`);
        wroteInsetProperties = true;
      } else if (wroteInsetProperties) {
        for (const prop of SHELL_INSET_PROPERTIES) root.style?.removeProperty(prop);
        wroteInsetProperties = false;
      }
    }
  }

  applyDocumentAppearance(native);

  function sendEdgeIfNeeded(): void {
    if (disposed || !edgeRequested || native === null || !native.edge || edgeSent) return;
    edgeSent = true;
    postNativeMessage(win, { v: 1, type: "edge", on: true });
  }

  function sendChromeSurfaces(surfaces: {
    readonly top: "bg" | "bg-deep" | "scrim";
    readonly bottom: "bg" | "bg-deep" | "surface" | "scrim";
  }): void {
    if (disposed || native === null) return;
    const top = surfaces.top === "scrim" && !native.chromeScrim ? "bg-deep" : surfaces.top;
    const bottom = surfaces.bottom === "scrim" && !native.chromeScrim ? "bg-deep" : surfaces.bottom;
    const key = `${top}|${bottom}`;
    if (key === lastChromeKey) return;
    lastChromeKey = key;
    postNativeMessage(win, { v: 1, type: "chrome", top, bottom });
  }

  function resyncAfterCommitOrVisible(): void {
    lastChromeKey = "";
    edgeSent = false;
    sendEdgeIfNeeded();
    if (lastRequestedSurfaces !== null) {
      sendChromeSurfaces(lastRequestedSurfaces);
    }
  }

  // --- 정적 업데이트 배너 (계약 v0.27 §9) ---
  let versionStatus = classifyMobileLegacyVersion({
    userAgent,
    appVersion: native?.appVersion ?? null,
    minSupportedVersion,
  });

  const updateBanner = mountMobileLegacyUpdateBanner({
    document: doc,
    status: versionStatus,
    appVersion: native?.appVersion ?? null,
    locale: options.initialLocale,
  });

  function syncFromNativeGlobal(): void {
    if (disposed) return;
    const next = readNativeAppearance(win);
    if (next !== null) {
      native = next;
      colorMode.set(next.colorMode);
      textSize.set(next.fontScale);
      systemScheme.set(next.systemScheme);
      const nextInsets = next.insets ?? ZERO_INSETS;
      if (!sameInsets(insets.get(), nextInsets)) {
        insets.set(nextInsets);
      }
      if (next.console?.label) {
        label.set(next.console.label);
      }
      const nextMark = extractMark(next.console);
      const prevMark = mark.get();
      if (prevMark?.letters !== nextMark?.letters || prevMark?.tone !== nextMark?.tone) {
        mark.set(nextMark);
      }
      applyDocumentAppearance(next);
      versionStatus = classifyMobileLegacyVersion({
        userAgent,
        appVersion: next.appVersion,
        minSupportedVersion,
      });
      updateBanner.update(versionStatus, next.appVersion);
    }
    resyncAfterCommitOrVisible();
  }

  const onAppearanceEvent = (): void => {
    syncFromNativeGlobal();
  };

  const onVisibilityChange = (): void => {
    if (disposed || doc?.visibilityState !== "visible") return;
    resyncAfterCommitOrVisible();
  };

  win?.addEventListener?.(APPEARANCE_EVENT, onAppearanceEvent);
  doc?.addEventListener?.("visibilitychange", onVisibilityChange);

  const hasAppearanceBridge = native !== null || resolveNativeTarget(win) !== null;

  // --- DevicePreferences (`__fleetMobileAppearance` 또는 네이티브 브리지가 있을 때만 non-null) ---
  const preferences: DevicePreferences | null = hasAppearanceBridge
    ? {
      colorMode,
      setColorMode(nextMode: MobileColorMode): void {
        if (disposed || !isColorMode(nextMode) || nextMode === colorMode.get()) return;
        colorMode.set(nextMode);
        applyDocumentAppearance(native);
        postNativeMessage(win, { v: 1, type: "set", colorMode: nextMode, fontScale: textSize.get() });
      },
      textSize,
      setTextSize(nextSize: MobileFontScale): void {
        if (disposed || !isFontScale(nextSize) || nextSize === textSize.get()) return;
        textSize.set(nextSize);
        applyDocumentAppearance(native);
        postNativeMessage(win, { v: 1, type: "set", colorMode: colorMode.get(), fontScale: nextSize });
      },
      systemScheme,
    }
    : null;

  // --- SystemBars (`__fleetMobileAppearance` 또는 네이티브 브리지가 있을 때만 non-null) ---
  const systemBars: SystemBars | null = hasAppearanceBridge
    ? {
      setSurfaces(surfaces: {
        readonly top: "bg" | "bg-deep" | "scrim";
        readonly bottom: "bg" | "bg-deep" | "surface" | "scrim";
      }): void {
        if (disposed) return;
        lastRequestedSurfaces = { top: surfaces.top, bottom: surfaces.bottom };
        sendChromeSurfaces(lastRequestedSurfaces);
      },
      setEdgeToEdge(enabled: boolean): void {
        if (disposed) return;
        edgeRequested = enabled;
        if (enabled) {
          sendEdgeIfNeeded();
        }
      },
    }
    : null;

  // --- 단계적 전환 페인트 신호 (`__fleetMobilePaintSignal` → `__fleetMobilePainted` + `fleet-mobile-painted`) ---
  if (win !== null) {
    (win as unknown as Record<string, unknown>)[PAINT_SIGNAL_GLOBAL] = true;
  }

  let paintSignaled = false;
  let paintFired = false;
  let paintRaf: number | null = null;
  let paintTimer: ReturnType<typeof setTimeout> | null = null;

  function firePaintedOnce(): void {
    if (disposed || paintFired) return;
    paintFired = true;
    if (paintTimer !== null) {
      clearTimeout(paintTimer);
      paintTimer = null;
    }
    if (win !== null) {
      (win as unknown as Record<string, unknown>)[PAINTED_GLOBAL] = true;
      win.dispatchEvent?.(new Event(PAINTED_EVENT));
    }
  }

  function signalReady(): void {
    if (disposed || paintSignaled) return;
    paintSignaled = true;
    const raf = win?.requestAnimationFrame
      ?? (typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null);
    if (raf !== null) {
      paintRaf = raf(() => {
        paintRaf = null;
        firePaintedOnce();
      });
    }
    paintTimer = setTimeout(() => {
      paintTimer = null;
      firePaintedOnce();
    }, paintFallbackMs);
  }

  // --- 하드웨어 뒤로가기 LIFO 스택(`window.__fleetMobileBack`) ---
  const backStack: Array<{ readonly id: number; readonly handler: () => boolean }> = [];
  let nextBackId = 1;

  const backDispatcher = (): boolean => {
    for (let index = backStack.length - 1; index >= 0; index -= 1) {
      const entry = backStack[index];
      if (entry && entry.handler()) return true;
    }
    return false;
  };

  if (win !== null) {
    (win as unknown as Record<string, unknown>)[BACK_GLOBAL] = backDispatcher;
  }

  const back: BackNavigation = {
    register(handler: () => boolean): () => void {
      if (disposed) return () => undefined;
      const id = nextBackId++;
      backStack.push({ id, handler });
      return () => {
        const index = backStack.findIndex((entry) => entry.id === id);
        if (index >= 0) backStack.splice(index, 1);
      };
    },
  };

  // --- ShellSlot ---
  const shell: ShellSlot = {
    get appVersion(): string | null {
      return native?.appVersion ?? null;
    },
    layout: "compact",
    routeBase: "/console",
    signalReady,
    setLocale(locale: string): void {
      if (doc?.documentElement && locale.trim().length > 0) {
        doc.documentElement.lang = locale.trim();
      }
      updateBanner.setLocale(locale);
    },
    insets,
    setAppearance: () => undefined,
    systemBars,
    preferences,
    storage: null,
    openExternal(url: string): void {
      openSafeExternalUrl(win, url);
    },
    window: null,
    back,
    managed: null,
  };

  // --- PopupLayerSlot (웹과 동일, data-covers-native-view 미부여) ---
  const popupLayer = createInDocumentPopupLayer(doc, options.popupContainer);

  // --- FontSlot ---
  const fonts: FontSlot = {
    deviceFonts: createSlotValue<"granted" | "prompt" | "denied" | "unavailable">("unavailable"),
    bundled: SCREEN_BUNDLED_FONTS,
    scale: createSlotValue(1),
    listDeviceFonts: () => Promise.resolve(null),
  };

  const slots: ScreenSlots = {
    connections,
    shell,
    popups: popupLayer.slot,
    pages: null,
    fonts,
    updates: null,
  };

  return {
    slots,
    connection,
    getPopupCounts: popupLayer.getCounts,
    updateBanner,
    getVersionStatus: () => versionStatus,
    dispose(): void {
      if (disposed) return;
      disposed = true;

      if (paintTimer !== null) {
        clearTimeout(paintTimer);
        paintTimer = null;
      }
      if (paintRaf !== null) {
        const cancelRaf = win?.cancelAnimationFrame
          ?? (typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame.bind(globalThis) : null);
        cancelRaf?.(paintRaf);
        paintRaf = null;
      }

      win?.removeEventListener?.(APPEARANCE_EVENT, onAppearanceEvent);
      doc?.removeEventListener?.("visibilitychange", onVisibilityChange);

      backStack.length = 0;
      if (win !== null && (win as unknown as Record<string, unknown>)[BACK_GLOBAL] === backDispatcher) {
        delete (win as unknown as Record<string, unknown>)[BACK_GLOBAL];
      }

      if (wroteInsetProperties && doc?.documentElement?.style) {
        for (const prop of SHELL_INSET_PROPERTIES) {
          doc.documentElement.style.removeProperty(prop);
        }
        wroteInsetProperties = false;
      }

      disposeWake();
      updateBanner.dispose();
      popupLayer.dispose();
      connection.dispose();
    },
  };
}

export {
  classifyMobileLegacyVersion,
  compareSemver,
  formatMobileLegacyBannerCopy,
  MOBILE_LEGACY_MIN_SUPPORTED_VERSION,
  mountMobileLegacyUpdateBanner,
  shouldShowMobileLegacyUpdateBanner,
  type MobileLegacyBannerCopy,
  type MobileLegacyUpdateBannerHandle,
  type MobileLegacyVersionStatus,
} from "./update-banner.js";
