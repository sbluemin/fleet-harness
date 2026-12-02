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
}

export interface CreateWebSlotsOptions {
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

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url, "https://example.invalid");
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function openSafeExternalUrl(win: Pick<WebFontsWindow, "open"> | null, url: string): void {
  if (!isSafeExternalUrl(url)) return;
  win?.open?.(url, "_blank", "noopener,noreferrer");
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
    if (disposed || typeof options.permissions?.query !== "function") {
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
 * `data-covers-native-view` 표식은 어떤 구현에서도 올리지 않는다.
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

  const popupLayer = createInDocumentPopupLayer(doc, options.popupContainer);
  const insets = createSlotValue({ top: 0, right: 0, bottom: 0, left: 0 });
  let readySignaled = false;

  const shell: ShellSlot = {
    appVersion: null,
    layout: "auto",
    routeBase: "/console",
    signalReady: () => {
      if (readySignaled) return;
      readySignaled = true;
      doc?.documentElement?.setAttribute("data-fleet-console-ready", "");
    },
    setLocale(locale: string): void {
      if (doc?.documentElement && locale.trim().length > 0) {
        doc.documentElement.lang = locale.trim();
      }
    },
    insets,
    setAppearance: () => undefined,
    systemBars: null,
    preferences: null,
    storage: null,
    openExternal(url: string): void {
      openSafeExternalUrl(win, url);
    },
    window: null,
    back: null,
    managed: null,
  };

  const fontScale = createSlotValue(1);
  const localFontsSupported = typeof win?.queryLocalFonts === "function";
  const permissions: LocalFontsPermissionsProvider | null = options.permissions !== undefined
    ? options.permissions
    : (typeof navigator !== "undefined" ? (navigator.permissions as unknown as LocalFontsPermissionsProvider ?? null) : null);

  const deviceFonts = createSlotValue<DeviceFontsPermission>(
    localFontsSupported ? "prompt" : "unavailable",
  );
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
