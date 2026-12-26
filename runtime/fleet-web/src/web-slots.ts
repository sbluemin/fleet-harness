import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import type {
  ConnectionSlot,
  FontSlot,
  PopupLayerSlot,
  ScreenSlots,
  ServerConnection,
  ShellSlot,
} from "@fleet-console/screen/slots";

import {
  createSlotValue,
  createWebConnection,
  type CreateWebConnectionOptions,
  type WebServerConnection,
} from "./web-connection.js";
import {
  installWebConnectionWake,
  type InstallWebConnectionWakeOptions,
  type WebWakeWindow,
} from "./web-wake.js";

export type DeviceFontsPermission = "granted" | "prompt" | "denied" | "unavailable";
export type RawLocalFontsPermission = "granted" | "prompt" | "denied" | "unknown";

export interface LocalFontsPermissionStatus {
  readonly state: string;
  addEventListener?(type: "change", listener: () => void): void;
  removeEventListener?(type: "change", listener: () => void): void;
}

export interface LocalFontsPermissionsProvider {
  readonly query?: (descriptor: { readonly name: string }) => Promise<LocalFontsPermissionStatus>;
}

export interface LocalFontEntry {
  readonly family?: unknown;
}

export interface WebFontsWindow extends WebWakeWindow {
  readonly queryLocalFonts?: () => Promise<readonly LocalFontEntry[]>;
  readonly open?: (url?: string | URL, target?: string, features?: string) => unknown;
  readonly location?: { readonly origin?: string };
}

export interface CreateWebSlotsOptions {
  readonly mobile?: boolean;
  readonly connection?: CreateWebConnectionOptions;
  readonly document?: Document | null;
  readonly window?: WebFontsWindow | null;
  readonly permissions?: LocalFontsPermissionsProvider | null;
  /** 이미 존재하는 포털 컨테이너를 주입할 때 사용(생략 시 `document.body` 끝에 전용 요소 생성). */
  readonly popupContainer?: HTMLElement | null;
  /** 테스트용 `online`/`visibilitychange` 깨우기 빈도 제한 설정. */
  readonly wake?: Omit<InstallWebConnectionWakeOptions, "window" | "document">;
}

export interface WebSlotsHandle {
  readonly slots: ScreenSlots;
  readonly connection: WebServerConnection;
  /** 테스트·진단용: 문서 안 팝업 층의 현재 `hold`·`show` 계수. */
  getPopupCounts(): { readonly hold: number; readonly show: number };
  dispose(): void;
}

export interface InDocumentPopupLayer {
  readonly slot: PopupLayerSlot;
  getCounts(): { readonly hold: number; readonly show: number };
  dispose(): void;
}

const MONOSPACE_PROBE_NARROW = "iiiiiiiiii";
const MONOSPACE_PROBE_WIDE = "WWWWWWWWWW";
const MONOSPACE_THRESHOLD_PX = 1;

function quoteFontFamily(family: string): string {
  return `"${family.replace(/["\\]/gu, "\\$&")}"`;
}

function measureMonospace(context: CanvasRenderingContext2D, family: string): boolean {
  context.font = `20px ${quoteFontFamily(family)}, serif`;
  const narrow = context.measureText(MONOSPACE_PROBE_NARROW).width;
  const wide = context.measureText(MONOSPACE_PROBE_WIDE).width;
  return Math.abs(narrow - wide) < MONOSPACE_THRESHOLD_PX;
}

export interface SafeExternalUrlOptions {
  /** 현재 앱 문서의 출처. 생략 시 `globalThis.location?.origin`을 사용한다. */
  readonly appOrigin?: string | null;
  /** 같은 앱 출처에서 추가로 차단할 런타임 제어 경로 접두(예: `"/<control>"`). */
  readonly blockedSameOriginPrefixes?: readonly string[];
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  try {
    const parsed = new URL(raw);
    return parsed.origin !== "null" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function decodeSegmentLower(segment: string): string | null {
  let current = segment;
  for (let pass = 0; pass < 3; pass += 1) {
    if (!/%[0-9a-f]{2}/iu.test(current)) break;
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      return null;
    }
  }
  return current.toLowerCase();
}

function isBlockedAppOriginPath(
  pathname: string,
  extraPrefixes: readonly string[] | undefined,
): boolean {
  const rawSegments = pathname.split("/").filter((part) => part.length > 0);
  if (rawSegments.length === 0) return false;
  const decodedSegments: string[] = [];
  for (const segment of rawSegments) {
    const decoded = decodeSegmentLower(segment);
    if (
      decoded === null
      || decoded === "."
      || decoded === ".."
      || decoded.includes("/")
      || decoded.includes("\\")
    ) {
      return true;
    }
    decodedSegments.push(decoded);
  }
  const first = decodedSegments[0]!;
  const second = decodedSegments[1] ?? "";
  // 계약 v0.49 §7 규칙 6 심층 방어: 앱 출처의 중계(`/s/…`), API(`/api/…`), 런타임 제어 경로(`/_…`, `/app/v1/…`)를 외부 열기에서 거부한다.
  if (first === "s" || first === "api" || first.startsWith("_")) {
    return true;
  }
  if (first === "app" && second === "v1") {
    return true;
  }
  if (extraPrefixes && extraPrefixes.length > 0) {
    const normalizedPath = `/${decodedSegments.join("/")}`;
    for (const prefix of extraPrefixes) {
      const clean = prefix.trim().toLowerCase().replace(/\/+$/u, "");
      if (clean.length === 0) continue;
      if (normalizedPath === clean || normalizedPath.startsWith(`${clean}/`)) {
        return true;
      }
    }
  }
  return false;
}

export function isSafeExternalUrl(url: string, options?: SafeExternalUrlOptions): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0 || /[\u0000-\u001f\u007f]/u.test(trimmed)) return false;
  let parsed: URL;
  try {
    // 기준 URL 없이 파싱해 `/s/…`·`//host` 같은 상대 경로를 구조적으로 거부한다.
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  const rawOrigin = options?.appOrigin !== undefined
    ? options.appOrigin
    : (typeof globalThis.location?.origin === "string" ? globalThis.location.origin : null);
  const appOrigin = normalizeOrigin(rawOrigin);
  if (appOrigin !== null && parsed.origin === appOrigin) {
    if (isBlockedAppOriginPath(parsed.pathname, options?.blockedSameOriginPrefixes)) {
      return false;
    }
  }
  return true;
}

export function openSafeExternalUrl(
  win: (Pick<WebFontsWindow, "open"> & { readonly location?: { readonly origin?: string } }) | null,
  url: string,
  options?: SafeExternalUrlOptions,
): void {
  const appOrigin = options?.appOrigin !== undefined ? options.appOrigin : win?.location?.origin;
  const checkOptions: SafeExternalUrlOptions = {
    ...(appOrigin !== undefined ? { appOrigin } : {}),
    ...(options?.blockedSameOriginPrefixes !== undefined
      ? { blockedSameOriginPrefixes: options.blockedSameOriginPrefixes }
      : {}),
  };
  if (!isSafeExternalUrl(url, checkOptions)) return;
  win?.open?.(url.trim(), "_blank", "noopener,noreferrer");
}

export interface LocalFontsPermissionWatcher {
  recheck(): Promise<RawLocalFontsPermission>;
  dispose(): void;
}

function normalizeRawLocalFontsPermission(state: unknown): RawLocalFontsPermission {
  if (state === "granted" || state === "prompt" || state === "denied") return state;
  return "unknown";
}

/**
 * Watches `navigator.permissions.query({ name: "local-fonts" })` via its `change` event plus
 * window `focus` and document `visibilitychange` (for browsers/shells that omit `change`).
 */
export function createLocalFontsPermissionWatcher(options: {
  readonly supported: boolean;
  readonly permissions: LocalFontsPermissionsProvider | null;
  readonly window: WebWakeWindow | null;
  readonly document: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> | null;
  readonly onChange: (permission: RawLocalFontsPermission) => void;
}): LocalFontsPermissionWatcher {
  if (!options.supported) {
    return {
      recheck: () => Promise.resolve("unknown"),
      dispose: () => undefined,
    };
  }

  let disposed = false;
  let trackedStatus: LocalFontsPermissionStatus | null = null;

  const onStatusChange = (): void => {
    if (disposed || trackedStatus === null) return;
    options.onChange(normalizeRawLocalFontsPermission(trackedStatus.state));
  };

  function bindStatus(next: LocalFontsPermissionStatus): void {
    if (trackedStatus === next) return;
    trackedStatus?.removeEventListener?.("change", onStatusChange);
    trackedStatus = next;
    trackedStatus.addEventListener?.("change", onStatusChange);
  }

  async function recheck(): Promise<RawLocalFontsPermission> {
    if (disposed) return "unknown";
    if (typeof options.permissions?.query !== "function") {
      options.onChange("unknown");
      return "unknown";
    }
    try {
      const next = await options.permissions.query({ name: "local-fonts" });
      if (disposed) return "unknown";
      bindStatus(next);
      const normalized = normalizeRawLocalFontsPermission(next.state);
      options.onChange(normalized);
      return normalized;
    } catch {
      if (!disposed) options.onChange("unknown");
      return "unknown";
    }
  }

  const onFocus = (): void => {
    void recheck();
  };
  const onVisibilityChange = (): void => {
    if (options.document?.visibilityState === "visible") {
      void recheck();
    }
  };

  options.window?.addEventListener?.("focus", onFocus);
  options.document?.addEventListener?.("visibilitychange", onVisibilityChange);
  void recheck();

  return {
    recheck,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      trackedStatus?.removeEventListener?.("change", onStatusChange);
      trackedStatus = null;
      options.window?.removeEventListener?.("focus", onFocus);
      options.document?.removeEventListener?.("visibilitychange", onVisibilityChange);
    },
  };
}

export async function queryWindowLocalFonts(
  win: Pick<WebFontsWindow, "queryLocalFonts"> | null,
  doc: Document | null,
): Promise<readonly { readonly family: string; readonly monospace: boolean }[] | null> {
  if (typeof win?.queryLocalFonts !== "function") return null;
  try {
    const entries = await win.queryLocalFonts();
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const canvas = doc?.createElement("canvas");
    const context = canvas?.getContext?.("2d") ?? null;
    const byFamily = new Map<string, boolean>();
    for (const entry of entries) {
      if (typeof entry?.family !== "string") continue;
      const family = entry.family.trim();
      if (family.length === 0 || byFamily.has(family)) continue;
      byFamily.set(family, context ? measureMonospace(context, family) : false);
    }
    return byFamily.size > 0
      ? Array.from(byFamily.entries(), ([family, monospace]) => ({ family, monospace }))
      : null;
  } catch {
    return null;
  }
}

/**
 * 웹과 두 옛 셸 호환 구현이 공유하는 동일 문서 팝업 층(계약 6.3·9절, v0.21).
 */
export function createInDocumentPopupLayer(
  doc: Document | null,
  injectedContainer?: HTMLElement | null,
): InDocumentPopupLayer {
  let ownedPopupContainer: HTMLElement | null = null;
  let popupElement: HTMLElement | null = injectedContainer ?? null;
  if (popupElement === null && doc !== null && doc.body) {
    ownedPopupContainer = doc.createElement("div");
    ownedPopupContainer.setAttribute("data-fleet-popup-root", "");
    doc.body.appendChild(ownedPopupContainer);
    popupElement = ownedPopupContainer;
  }

  const popupRoot = createSlotValue<HTMLElement | null>(popupElement);
  let holdCount = 0;
  let showCount = 0;

  const slot: PopupLayerSlot = {
    root: popupRoot,
    hold(): () => void {
      holdCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holdCount = Math.max(0, holdCount - 1);
      };
    },
    show(): () => void {
      showCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        showCount = Math.max(0, showCount - 1);
      };
    },
  };

  return {
    slot,
    getCounts: () => ({ hold: holdCount, show: showCount }),
    dispose(): void {
      popupRoot.set(null);
      if (ownedPopupContainer !== null) {
        ownedPopupContainer.remove();
        ownedPopupContainer = null;
      }
    },
  };
}

/**
 * 일반 브라우저 탭용 여섯 자리 구현(`ScreenSlots`, 계약 6절 v0.24).
 */
export function createWebSlots(options: CreateWebSlotsOptions = {}): WebSlotsHandle {
  const doc = options.document !== undefined
    ? options.document
    : (typeof document !== "undefined" ? document : null);
  const win = options.window !== undefined
    ? options.window
    : (typeof window !== "undefined" ? (window as unknown as WebFontsWindow) : null);

  const connection = createWebConnection({
    id: "home",
    kind: "home",
    ...options.connection,
  });

  const disposeWake = installWebConnectionWake(connection, {
    window: win,
    document: doc,
    ...options.wake,
  });

  const allConnections = createSlotValue<readonly ServerConnection[]>([connection]);
  const connections: ConnectionSlot = {
    all: allConnections,
    home: connection,
    manage: null,
    preferred: null,
  };

  const { slots, permissionWatcher, popupLayer } = createBrowserSlots(connections, doc, win, options, (common) => ({
    mobile: options.mobile ?? false,
    layout: options.mobile ? "compact" : "wide",
    appVersion: null,
    screenSource: "served",
    ...common,
    openLocalPath: null,
    openExternal(url: string): void {
      openSafeExternalUrl(win, url);
    },
    window: null,
    managed: null,
  }));

  return {
    slots,
    connection,
    getPopupCounts: popupLayer.getCounts,
    dispose(): void {
      permissionWatcher.dispose();
      disposeWake();
      connection.dispose();
      popupLayer.dispose();
    },
  };
}

type BrowserShellDefaults = Pick<ShellSlot, "routeBase" | "signalReady" | "setLocale" | "insets" | "setAppearance" | "storage">;

export function createBrowserSlots(
  connections: ConnectionSlot,
  doc: Document | null,
  win: WebFontsWindow | null,
  options: Pick<CreateWebSlotsOptions, "popupContainer" | "permissions">,
  createShell: (common: BrowserShellDefaults) => ShellSlot,
) {
  const popupLayer = createInDocumentPopupLayer(doc, options.popupContainer);
  const insets = createSlotValue({ top: 0, right: 0, bottom: 0, left: 0 });
  let readySignaled = false;

  const shell = createShell({
    routeBase: "/console",
    signalReady: () => {
      if (readySignaled) return;
      readySignaled = true;
      doc?.documentElement?.setAttribute("data-fleet-console-ready", "");
    },
    setLocale: () => undefined,
    insets,
    setAppearance: () => undefined,
    storage: null,
  });

  const fontScale = createSlotValue(1);
  const localFontsSupported = typeof win?.queryLocalFonts === "function";
  const permissions: LocalFontsPermissionsProvider | null = options.permissions !== undefined
    ? options.permissions
    : (typeof navigator !== "undefined" ? (navigator.permissions as unknown as LocalFontsPermissionsProvider ?? null) : null);

  // 첫 권한 조회가 답하기 전에는 `"unavailable"`로 두어 이미 허용·거부된 브라우저에서 단추가 깜박이지 않게 한다.
  const deviceFonts = createSlotValue<DeviceFontsPermission>("unavailable");
  const permissionWatcher = createLocalFontsPermissionWatcher({
    supported: localFontsSupported,
    permissions,
    window: win,
    document: doc,
    onChange(next) {
      if (!localFontsSupported) {
        deviceFonts.set("unavailable");
        return;
      }
      deviceFonts.set(next === "unknown" ? "prompt" : next);
    },
  });

  const fonts: FontSlot = {
    deviceFonts,
    bundled: SCREEN_BUNDLED_FONTS,
    scale: fontScale,
    async listDeviceFonts() {
      try {
        return await queryWindowLocalFonts(win, doc);
      } finally {
        // Recheck after the prompt settles even if the browser did not emit PermissionStatus.change.
        void permissionWatcher.recheck();
      }
    },
  };

  const slots: ScreenSlots = {
    connections,
    shell,
    popups: popupLayer.slot,
    pages: null,
    fonts,
    updates: null,
  };

  return { slots, permissionWatcher, popupLayer };
}
