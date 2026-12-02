import {
  createConnection,
  type ConnectionTransport,
  type ManagedConnection,
  type TransportEventStream,
} from "@fleet-console/screen/connection";
import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import type {
  AppUpdateState,
  ConnectionSlot,
  FontSlot,
  ManagedConsoleControls,
  ScreenSlots,
  ServerConnection,
  ShellSlot,
  TitleBar,
  UpdateSlot,
  WindowControls,
} from "@fleet-console/screen/slots";

import type { DesktopPlatform } from "../../detect-shell.js";
import {
  createSlotValue,
  createWebTransport,
  type CreateWebConnectionOptions,
  type WebConnectionLocation,
} from "../../web-connection.js";
import {
  createInDocumentPopupLayer,
  createLocalFontsPermissionWatcher,
  openSafeExternalUrl,
  queryWindowLocalFonts,
  type DeviceFontsPermission,
  type LocalFontsPermissionsProvider,
  type RawLocalFontsPermission,
  type WebFontsWindow,
  type WebSlotsHandle,
} from "../../web-slots.js";
import {
  installWebConnectionWake,
  type InstallWebConnectionWakeOptions,
} from "../../web-wake.js";
import {
  createDesktopLegacyPageSlot,
  hasRemoteBrowserViewerCapability,
  type DesktopLegacyPageSlotHandle,
} from "./pages.js";

const DESKTOP_SHELL_PATH = "/api/v1/desktop/shell";
const DESKTOP_SHELL_UPDATE_PATH = "/api/v1/desktop/shell-update";
const DESKTOP_SHELL_UPDATE_COMMAND_PATH = "/api/v1/desktop/shell-update/command";
const DESKTOP_WINDOW_COMMAND_PATH = "/api/v1/desktop/window/command";
const DESKTOP_THEME_OVERLAY_PATH = "/api/v1/desktop/theme/overlay";
const DESKTOP_SCREEN_PERMISSION_PATH = "/api/v1/desktop/screen-permission";
const OBJECTIVES_EVENTS_PATH = "/api/v1/objectives/events";

const CONSOLE_SECTION_EVENT = "fleet:console-section-state";
const CONSOLE_WSL_CAPABILITY = "console-wsl";
const LOCAL_FONTS_CAPABILITY = "local-fonts";
const SCREEN_RECORDING_PERMISSION_REASON = "screen_recording_permission_required";

const TITLE_BAR_BAND_HEIGHT = 52;
const MACOS_LEADING_CUTOUT_DIP = 92;
const MACOS_TRAFFIC_LIGHT_HEIGHT_DIP = 14;
const WINDOWS_TRAILING_CUTOUT_DIP = 138;
const DEFAULT_REMOTE_FONTS_DIALOG_TIMEOUT_MS = 1_500;
const DEFAULT_REMOTE_FONTS_POLL_MS = 300;
const DEFAULT_REMOTE_FONTS_POLL_ATTEMPTS = 10;
const DEFAULT_REMOTE_FONTS_UNSEEN_POLL_MS = 1_000;
const DEFAULT_REMOTE_FONTS_UNSEEN_LIMIT_MS = 120_000;
const PERMISSION_INPUT_RECHECK_MIN_MS = 1_000;

export interface DesktopLegacyMediaQueryList {
  addEventListener(type: "change", listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener?(type: "change", listener: () => void): void;
}

export interface DesktopLegacyWindow extends WebFontsWindow {
  readonly outerHeight?: number;
  readonly innerHeight?: number;
  readonly devicePixelRatio?: number;
  readonly location?: {
    readonly protocol?: string;
    readonly host?: string;
    readonly hostname?: string;
    readonly origin?: string;
    readonly assign?: (url: string) => void;
  };
  readonly matchMedia?: (query: string) => DesktopLegacyMediaQueryList;
  readonly requestAnimationFrame?: (callback: (time: number) => void) => number;
  readonly cancelAnimationFrame?: (handle: number) => void;
  addEventListener?(type: string, listener: (event: unknown) => void, options?: boolean | { readonly once?: boolean }): void;
  removeEventListener?(type: string, listener: (event: unknown) => void, options?: boolean): void;
}

export interface DisplayMediaProvider {
  readonly getDisplayMedia?: (constraints?: DisplayMediaStreamOptions) => Promise<MediaStream>;
}

export type { LocalFontsPermissionsProvider };

export interface CreateDesktopLegacySlotsOptions {
  /** 진입점(`detectDesktopPlatform(navigator.userAgent)`)에서 판별해 넘긴 OS 플랫폼. */
  readonly platform?: DesktopPlatform;
  readonly connection?: CreateWebConnectionOptions;
  readonly document?: Document | null;
  readonly window?: DesktopLegacyWindow | null;
  readonly popupContainer?: HTMLElement | null;
  readonly isLoopback?: boolean;
  readonly origin?: string;
  readonly navigate?: (url: string) => void;
  readonly mediaDevices?: DisplayMediaProvider | null;
  readonly permissions?: LocalFontsPermissionsProvider | null;
  /** 시험 또는 선행 조회에서 이미 알고 있는 셸 능력(원격에서 뷰어 능력이 비어 있으면 `pages: null`). */
  readonly initialCapabilities?: readonly string[];
  readonly initialAppVersion?: string | null;
  /** 초기 `/api/v1/desktop/shell`, `/desktop/shell-update`, 브라우저 상태 1회 조회 실행 여부(기본 true). */
  readonly autoFetch?: boolean;
  readonly shortcutsDebounceMs?: number;
  readonly remoteFontsDialogTimeoutMs?: number;
  readonly remoteFontsPollMs?: number;
  readonly remoteFontsPollAttempts?: number;
  readonly remoteFontsUnseenPollMs?: number;
  readonly remoteFontsUnseenLimitMs?: number;
  readonly wake?: Omit<InstallWebConnectionWakeOptions, "window" | "document">;
}

export interface DesktopLegacySlotsHandle extends WebSlotsHandle {
  /** 테스트·진단용: 현재 수신된 옛 Desktop 셸 메타데이터. */
  getShellSnapshot(): {
    readonly homeOrigin: string | null;
    readonly version: string | null;
    readonly capabilities: readonly string[];
    readonly managedConfirmed: boolean;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1"
    || lower === "localhost"
    || lower === "::1"
    || lower === "[::1]"
    || lower.startsWith("127.");
}

function resolveLocation(win: DesktopLegacyWindow | null, explicit?: WebConnectionLocation): WebConnectionLocation {
  if (explicit) return explicit;
  if (win?.location?.protocol && win.location.host && win.location.hostname) {
    return {
      protocol: win.location.protocol,
      host: win.location.host,
      hostname: win.location.hostname,
    };
  }
  return { protocol: "http:", host: "127.0.0.1", hostname: "127.0.0.1" };
}

function normalizeOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = new URL(raw);
    return parsed.origin === raw ? raw : null;
  } catch {
    return null;
  }
}

export function desktopConsoleSectionCommandUrl(origin: string, command: Readonly<Record<string, unknown>>): string {
  const url = new URL("/console/", `${origin}/`);
  url.searchParams.set("desktop-surface", "console-section-command");
  url.searchParams.set("command", JSON.stringify(command));
  return url.toString();
}

export function desktopLocalFontsUrl(origin: string): string {
  const url = new URL("/console/", `${origin}/`);
  url.searchParams.set("desktop-surface", "local-fonts");
  return url.toString();
}

export function desktopReturnHomeUrl(origin: string): string {
  const url = new URL("/console/", `${origin}/`);
  url.searchParams.set("desktop-surface", "return-home");
  return url.toString();
}

export function readDesktopSurfaceQuery(search: string): string | null {
  try {
    const value = new URLSearchParams(search).get("desktop-surface");
    return value && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

function parseShellUpdateState(value: unknown): AppUpdateState | null {
  if (!isRecord(value)) return null;
  const stage = value.stage;
  const version = typeof value.version === "string" && value.version.trim().length > 0 ? value.version.trim() : null;
  const percent = typeof value.percent === "number" && Number.isFinite(value.percent)
    ? Math.max(0, Math.min(100, Math.round(value.percent)))
    : null;
  const failure = typeof value.failure === "string" && value.failure.trim().length > 0 ? value.failure.trim() : null;

  if (stage === "idle") return { phase: "idle" };
  if (stage === "available" && version !== null) return { phase: "available", version };
  if (stage === "downloading" && version !== null) return { phase: "downloading", version, progress: percent };
  if (stage === "ready" && version !== null) return { phase: "ready", version };
  if (stage === "error") return { phase: "failed", reason: failure ?? "update_failed" };
  return null;
}

function isObjectivesEventsPath(path: string): boolean {
  return path === OBJECTIVES_EVENTS_PATH || path.startsWith(`${OBJECTIVES_EVENTS_PATH}?`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 옛 Desktop 셸(`desktop-v0.33.0`~`v0.49.2`, 앞선 세대 부팅·업데이트 탈출 경로 포함)용
 * 여섯 자리 호환 구현(`ScreenSlots`, 계약 6·9절 v0.28).
 *
 * - 별도 3번째 `EventSource`를 열지 않고 `connection.events("/api/v1/objectives/events")` 스트림을 탭한다.
 * - `popups.hold()`/`show()`는 `data-covers-native-view` 표식을 올리지 않는다.
 * - `shell.managed.targets`는 `desktop:shell` 확인 전까지 `[]`를 유지한다.
 * - `pages`는 옛 `pane`·`window` 모두 `presentation: "detached"`로 투영하고 `detach`는 no-op이다.
 */
export function createDesktopLegacySlots(
  options: CreateDesktopLegacySlotsOptions = {},
): DesktopLegacySlotsHandle {
  const platform: DesktopPlatform = options.platform ?? "darwin";
  const doc = options.document !== undefined
    ? options.document
    : (typeof document !== "undefined" ? document : null);
  const win = options.window !== undefined
    ? options.window
    : (typeof window !== "undefined" ? (window as unknown as DesktopLegacyWindow) : null);

  const loc = resolveLocation(win, options.connection?.location);
  const isLoopback = options.isLoopback ?? options.connection?.isLoopback ?? isLoopbackHostname(loc.hostname);
  const origin = options.origin ?? win?.location?.origin ?? `${loc.protocol}//${loc.host}`;
  const connectionId = options.connection?.id ?? (isLoopback ? "home" : "remote");
  const connectionKind = options.connection?.kind ?? (isLoopback ? "home" : "remote");
  const fetchImpl = options.connection?.fetch ?? globalThis.fetch.bind(globalThis);
  const navigateImpl: ((url: string) => void) | null = options.navigate
    ?? (typeof win?.location?.assign === "function" ? (url) => win.location?.assign?.(url) : null);
  const mediaDevices: DisplayMediaProvider | null = options.mediaDevices !== undefined
    ? options.mediaDevices
    : (typeof navigator !== "undefined" ? (navigator.mediaDevices ?? null) : null);
  const permissions: LocalFontsPermissionsProvider | null = options.permissions !== undefined
    ? options.permissions
    : (typeof navigator !== "undefined" ? (navigator.permissions as unknown as LocalFontsPermissionsProvider ?? null) : null);

  let disposed = false;
  const abortController = new AbortController();

  // --- 셸 스냅샷(`GET /api/v1/desktop/shell` + 탭된 SSE `desktop:shell`) ---
  let homeOrigin: string | null = null;
  let desktopVersion: string | null = options.initialAppVersion ?? null;
  let capabilities: readonly string[] = options.initialCapabilities ? [...options.initialCapabilities] : [];
  let hasCapabilitiesSnapshot = options.initialCapabilities !== undefined;
  let initialShellSnapshotSettled = hasCapabilitiesSnapshot || options.autoFetch === false;
  let managedConfirmed = false;
  let sectionHomeId = "home";
  let sectionManagedIds: readonly string[] = [];

  const managedTargets = createSlotValue<readonly string[]>([]);

  function recomputeManagedTargets(): void {
    if (!isLoopback || !managedConfirmed) {
      managedTargets.set([]);
      return;
    }
    const next = ["home", ...sectionManagedIds.filter((entry) => entry !== "home")];
    const prev = managedTargets.get();
    if (prev.length === next.length && prev.every((item, index) => item === next[index])) return;
    managedTargets.set(next);
  }

  function applyDesktopShellBody(value: unknown, fromStream: boolean): void {
    if (disposed || !isRecord(value)) return;
    const nextOrigin = normalizeOrigin(value.homeOrigin);
    if (fromStream && nextOrigin === null) return;
    if (nextOrigin !== null) {
      homeOrigin = nextOrigin;
    }
    if (typeof value.version === "string" && value.version.trim().length > 0) {
      desktopVersion = value.version.trim();
    }
    if (Array.isArray(value.capabilities)) {
      const parsed = value.capabilities.filter((item): item is string => typeof item === "string");
      capabilities = parsed;
      hasCapabilitiesSnapshot = true;
    }
    initialShellSnapshotSettled = true;
    if (isLoopback && homeOrigin !== null && homeOrigin === origin) {
      managedConfirmed = true;
    }
    recomputeManagedTargets();
    recomputeDeviceFontsPermission();
    pageHandle?.refreshCapabilities();
  }

  // --- 문서 루트 표식(`data-desktop-shell`, `data-desktop-platform`) 및 줌·컷아웃 추적 ---
  const appliedShellMarker = Boolean(doc?.documentElement);
  if (doc?.documentElement) {
    doc.documentElement.setAttribute("data-desktop-shell", "true");
    doc.documentElement.setAttribute("data-desktop-platform", platform);
  }

  let zoomFactor = 1;
  let browserPaneOpen = false;

  function computeCutouts() {
    return {
      bandHeight: TITLE_BAR_BAND_HEIGHT,
      leading: platform === "darwin"
        ? { width: MACOS_LEADING_CUTOUT_DIP / zoomFactor, height: TITLE_BAR_BAND_HEIGHT }
        : null,
      trailing: platform === "win32" && !browserPaneOpen
        ? { width: WINDOWS_TRAILING_CUTOUT_DIP / zoomFactor, height: TITLE_BAR_BAND_HEIGHT }
        : null,
    } as const;
  }

  const cutouts = createSlotValue(computeCutouts());

  function publishCutouts(): void {
    const next = computeCutouts();
    const prev = cutouts.get();
    if (
      prev.bandHeight === next.bandHeight
      && prev.leading?.width === next.leading?.width
      && prev.leading?.height === next.leading?.height
      && prev.trailing?.width === next.trailing?.width
      && prev.trailing?.height === next.trailing?.height
    ) {
      return;
    }
    cutouts.set(next);
  }

  let pendingZoomRetry = false;
  let activeDprQuery: DesktopLegacyMediaQueryList | null = null;
  let activeDprListener: (() => void) | null = null;

  const retryZoomMeasurement = (): void => {
    applyZoomFactor();
  };
  const retryZoomWhenVisible = (): void => {
    if (doc?.visibilityState === "visible") applyZoomFactor();
  };

  function clearZoomRetryListeners(): void {
    if (!pendingZoomRetry) return;
    pendingZoomRetry = false;
    win?.removeEventListener?.("resize", retryZoomMeasurement);
    win?.removeEventListener?.("focus", retryZoomMeasurement);
    doc?.removeEventListener?.("visibilitychange", retryZoomWhenVisible);
  }

  function applyZoomFactor(): void {
    if (disposed || (platform !== "darwin" && platform !== "win32")) return;
    const outerHeight = win?.outerHeight ?? 0;
    const innerHeight = win?.innerHeight ?? 0;
    if (outerHeight <= 0 || innerHeight <= 0) {
      if (!pendingZoomRetry) {
        pendingZoomRetry = true;
        win?.addEventListener?.("resize", retryZoomMeasurement);
        win?.addEventListener?.("focus", retryZoomMeasurement);
        doc?.addEventListener?.("visibilitychange", retryZoomWhenVisible);
      }
      return;
    }
    clearZoomRetryListeners();
    const factor = outerHeight / innerHeight;
    zoomFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
    if (doc?.documentElement?.style) {
      doc.documentElement.style.setProperty("--desktop-zoom", `${zoomFactor}`);
      const trafficBottom = (
        Math.round((TITLE_BAR_BAND_HEIGHT * zoomFactor - MACOS_TRAFFIC_LIGHT_HEIGHT_DIP) / 2)
        + MACOS_TRAFFIC_LIGHT_HEIGHT_DIP
      ) / zoomFactor;
      doc.documentElement.style.setProperty("--desktop-traffic-bottom", `${trafficBottom}px`);
    }
    publishCutouts();
  }

  function clearDprWatcher(): void {
    if (activeDprQuery && activeDprListener) {
      activeDprQuery.removeEventListener?.("change", activeDprListener);
    }
    activeDprQuery = null;
    activeDprListener = null;
  }

  function watchDevicePixelRatio(): void {
    if (disposed || (platform !== "darwin" && platform !== "win32")) return;
    if (typeof win?.matchMedia !== "function") return;
    clearDprWatcher();
    const dpr = typeof win.devicePixelRatio === "number" && Number.isFinite(win.devicePixelRatio)
      ? win.devicePixelRatio
      : 1;
    const query = win.matchMedia(`(resolution: ${dpr}dppx)`);
    const onChange = (): void => {
      if (disposed) return;
      applyZoomFactor();
      watchDevicePixelRatio();
    };
    activeDprQuery = query;
    activeDprListener = onChange;
    query.addEventListener("change", onChange, { once: true });
  }

  if (platform === "darwin" || platform === "win32") {
    applyZoomFactor();
    watchDevicePixelRatio();
  }

  // --- Windows 투명 타이틀바 오버레이(`PUT /api/v1/desktop/theme/overlay`) ---
  let transparentDesired = false;
  let transparentSent = false;
  let transparentInFlight = false;
  let transparentReconcilePending = false;

  function flushTransparentOverlay(): void {
    if (disposed || platform !== "win32") return;
    if (transparentInFlight || transparentDesired === transparentSent) return;
    const target = transparentDesired;
    transparentInFlight = true;
    transparentReconcilePending = false;
    void fetchImpl(DESKTOP_THEME_OVERLAY_PATH, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transparent: target }),
      signal: abortController.signal,
    })
      .then((response) => {
        if (response.ok) transparentSent = target;
      })
      .catch(() => undefined)
      .finally(() => {
        transparentInFlight = false;
        if (
          !disposed
          && transparentDesired !== transparentSent
          && (transparentDesired !== target || transparentReconcilePending)
        ) {
          flushTransparentOverlay();
        }
      });
  }

  function reconcileTransparentOverlay(): void {
    if (disposed || platform !== "win32" || !transparentDesired) return;
    transparentSent = false;
    transparentReconcilePending = true;
    flushTransparentOverlay();
  }

  const onPageHide = (): void => {
    if (platform !== "win32" || (!transparentDesired && !transparentSent)) return;
    transparentDesired = false;
    transparentSent = false;
    void fetchImpl(DESKTOP_THEME_OVERLAY_PATH, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transparent: false }),
      keepalive: true,
    }).catch(() => undefined);
  };

  if (platform === "win32") {
    win?.addEventListener?.("pagehide", onPageHide);
  }

  // --- 창 포커스 상태 ---
  const windowState = createSlotValue({
    fullscreen: false,
    maximized: false,
    focused: doc?.hasFocus?.() ?? true,
  });

  const onWindowFocus = (): void => {
    const prev = windowState.get();
    if (!prev.focused) windowState.set({ ...prev, focused: true });
  };
  const onWindowBlur = (): void => {
    const prev = windowState.get();
    if (prev.focused) windowState.set({ ...prev, focused: false });
  };

  win?.addEventListener?.("focus", onWindowFocus);
  win?.addEventListener?.("blur", onWindowBlur);

  // --- 사이드바 섹션 CustomEvent(`fleet:console-section-state`) ---
  const onConsoleSectionState = (event: unknown): void => {
    if (disposed || !isRecord(event)) return;
    const detail = event.detail;
    if (!isRecord(detail) || detail.v !== 1 || !Array.isArray(detail.entries)) return;
    const nextManaged: string[] = [];
    for (const entry of detail.entries) {
      if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.length === 0) continue;
      if (entry.home === true) {
        sectionHomeId = entry.id;
        continue;
      }
      if (entry.management === "managed" || entry.lifecycle != null) {
        nextManaged.push(entry.id);
      }
    }
    sectionManagedIds = nextManaged;
    recomputeManagedTargets();
  };

  if (isLoopback) {
    win?.addEventListener?.(CONSOLE_SECTION_EVENT, onConsoleSectionState);
  }

  // --- UpdateSlot(`GET /api/v1/desktop/shell-update` + 탭된 SSE `desktop:shell-update`) ---
  const updateState = createSlotValue<AppUpdateState>({ phase: "idle" });

  function applyShellUpdatePayload(value: unknown): void {
    if (disposed) return;
    const parsed = parseShellUpdateState(value);
    if (parsed !== null) {
      updateState.set(parsed);
    }
  }

  async function sendShellUpdateCommand(command: "check" | "download" | "restart"): Promise<void> {
    if (disposed) return;
    try {
      await fetchImpl(DESKTOP_SHELL_UPDATE_COMMAND_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command }),
        signal: abortController.signal,
      });
    } catch {
      // 명령 전달 실패 시 상태는 변경하지 않는다.
    }
  }

  const updates: UpdateSlot = {
    state: updateState,
    check: () => sendShellUpdateCommand("check"),
    download: () => sendShellUpdateCommand("download"),
    install: () => sendShellUpdateCommand("restart"),
  };

  // --- 운반 수단(`createWebTransport`)과 공용 연결(`createConnection`) ---
  // 별도 3번째 EventSource를 열지 않고 transport.openEvents("/api/v1/objectives/events")를 탭한다.
  const connectionLabel = createSlotValue<string>(options.connection?.initialLabel ?? "Fleet Console");
  const connectionDetail = createSlotValue<string | null>(null);
  const connectionMark = createSlotValue<NonNullable<CreateWebConnectionOptions["mark"]> | null>(
    options.connection?.mark ?? null,
  );

  const baseTransport = createWebTransport({
    ...options.connection,
    isLoopback,
    location: loc,
    fetch: fetchImpl,
    onStatusName(name) {
      connectionLabel.set(name);
      options.connection?.onStatusName?.(name);
    },
  });

  const initialRemoteClosed = !isLoopback && baseTransport.closedFlag.get();

  // --- PageSlot(홈은 항상 non-null; 원격은 선행 능력이 뷰어 없음으로 확정된 경우에만 null) ---
  const shouldProvidePages = isLoopback
    || !hasCapabilitiesSnapshot
    || hasRemoteBrowserViewerCapability(capabilities);

  const pageHandle: DesktopLegacyPageSlotHandle | null = shouldProvidePages
    ? createDesktopLegacyPageSlot({
      connectionId,
      isLoopback,
      fetch: fetchImpl,
      document: doc,
      getCapabilities: () => capabilities,
      hasCapabilitiesSnapshot: () => hasCapabilitiesSnapshot,
      onPaneStateChange(paneOpen) {
        browserPaneOpen = paneOpen;
        publishCutouts();
      },
      shortcutsDebounceMs: options.shortcutsDebounceMs,
      autoFetch: options.autoFetch !== false && !initialRemoteClosed,
    })
    : null;

  const activeStreamTaps = new Set<() => void>();
  let seenObjectivesStreamOpen = false;

  function tapObjectivesTransportStream(raw: TransportEventStream): TransportEventStream {
    let outerOnOpen: (() => void) | null = null;
    let openPending = false;
    let cleaned = false;

    const unsubs: Array<() => void> = [
      raw.on("desktop:shell", (rawData) => {
        try {
          applyDesktopShellBody(JSON.parse(rawData), true);
        } catch {
          // ignore malformed event payload
        }
      }),
      raw.on("desktop:shell-update", (rawData) => {
        try {
          applyShellUpdatePayload(JSON.parse(rawData));
        } catch {
          // ignore malformed event payload
        }
      }),
      raw.on("browser:state", (rawData) => {
        pageHandle?.handleBrowserStateEvent(rawData);
      }),
      raw.on("browser:attach", (rawData) => {
        pageHandle?.handleBrowserAttachEvent(rawData);
      }),
      raw.on("browser:availability", (rawData) => {
        pageHandle?.handleBrowserAvailabilityEvent(rawData);
      }),
    ];

    raw.onopen = () => {
      if (cleaned) return;
      if (seenObjectivesStreamOpen) {
        reconcileTransparentOverlay();
      }
      seenObjectivesStreamOpen = true;
      if (outerOnOpen !== null) outerOnOpen();
      else openPending = true;
    };

    const cleanupTap = (): void => {
      if (cleaned) return;
      cleaned = true;
      openPending = false;
      outerOnOpen = null;
      for (const unsub of unsubs) unsub();
      activeStreamTaps.delete(cleanupTap);
    };
    activeStreamTaps.add(cleanupTap);

    return {
      get onopen() {
        return outerOnOpen;
      },
      set onopen(handler) {
        outerOnOpen = handler;
        if (handler !== null && openPending && !cleaned) {
          openPending = false;
          handler();
        }
      },
      get onerror() {
        return raw.onerror;
      },
      set onerror(handler) {
        raw.onerror = handler;
      },
      on: raw.on.bind(raw),
      close(): void {
        cleanupTap();
        raw.close();
      },
    };
  }

  const legacyTransport: ConnectionTransport = {
    request: baseTransport.request,
    join: baseTransport.join,
    openEvents(path: string): TransportEventStream {
      const raw = baseTransport.openEvents(path);
      return isObjectivesEventsPath(path) ? tapObjectivesTransportStream(raw) : raw;
    },
    openSocket: baseTransport.openSocket,
    mediaUrl: baseTransport.mediaUrl,
    closedFlag: baseTransport.closedFlag,
  };

  const reconnect = options.connection?.reconnectBaseMs !== undefined || options.connection?.reconnectMaxMs !== undefined
    ? {
      ...(options.connection.reconnectBaseMs !== undefined ? { baseMs: options.connection.reconnectBaseMs } : {}),
      ...(options.connection.reconnectMaxMs !== undefined ? { maxMs: options.connection.reconnectMaxMs } : {}),
    }
    : undefined;

  const connection: ManagedConnection = createConnection(legacyTransport, {
    id: connectionId,
    kind: connectionKind,
    label: connectionLabel,
    detail: connectionDetail,
    mark: connectionMark,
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
    home: isLoopback ? connection : null,
    manage: null,
    preferred: null,
  };

  // --- 초기 1회 조회(`/api/v1/desktop/shell`, `/api/v1/desktop/shell-update`) ---
  let shellFetchedOk = false;
  let shellUpdateFetchedOk = false;

  function fetchInitialShellSnapshots(): void {
    if (disposed || options.autoFetch === false) return;
    if (!shellFetchedOk) {
      void fetchImpl(DESKTOP_SHELL_PATH, {
        method: "GET",
        signal: abortController.signal,
      })
        .then(async (response) => {
          if (!response.ok || disposed) return;
          shellFetchedOk = true;
          applyDesktopShellBody(await response.json(), false);
        })
        .catch(() => undefined)
        .finally(() => {
          if (!disposed && !initialShellSnapshotSettled) {
            initialShellSnapshotSettled = true;
            recomputeDeviceFontsPermission();
          }
        });
    }

    if (!shellUpdateFetchedOk) {
      void fetchImpl(DESKTOP_SHELL_UPDATE_PATH, {
        method: "GET",
        signal: abortController.signal,
      })
        .then(async (response) => {
          if (!response.ok || disposed) return;
          shellUpdateFetchedOk = true;
          applyShellUpdatePayload(await response.json());
        })
        .catch(() => undefined);
    }
  }

  if (options.autoFetch !== false && !initialRemoteClosed) {
    fetchInitialShellSnapshots();
  }

  // 원격 연결이 `join("open")` 이후 처음 `open`이 되면 미완료 초기 조회를 1회 재시도한다.
  let retriedOnRemoteOpen = false;
  const unsubscribeConnectionStatus = !isLoopback && options.autoFetch !== false
    ? connection.status.subscribe(() => {
      if (disposed || retriedOnRemoteOpen || connection.status.get() !== "open") return;
      retriedOnRemoteOpen = true;
      fetchInitialShellSnapshots();
      pageHandle?.retryInitialFetchIfNeeded();
    })
    : null;

  // --- 진입 덮개 준비 신호(`data-fleet-console-ready`, `[data-fleet-brand-mark]` 방어, `console-ready`) ---
  let readySignaled = false;
  let rafFirst: number | null = null;
  let rafSecond: number | null = null;
  let fallbackBrandMark: HTMLElement | null = null;

  function ensureBrandMarkFallback(): void {
    if (!doc?.body) return;
    const existing = doc.querySelector<HTMLElement>("[data-fleet-brand-mark]");
    const existingHidden = existing !== null
      && (existing.hidden === true
        || existing.style?.display === "none"
        || existing.style?.visibility === "hidden");
    if (existing !== null && !existingHidden) return;
    if (fallbackBrandMark !== null) return;
    const marker = doc.createElement("span");
    marker.setAttribute("data-fleet-brand-mark", "");
    marker.setAttribute("data-fleet-brand-mark-fallback", "");
    marker.setAttribute("aria-hidden", "true");
    marker.style.position = "fixed";
    marker.style.top = "0";
    marker.style.left = "0";
    marker.style.width = "1px";
    marker.style.height = "1px";
    marker.style.opacity = "0";
    marker.style.pointerEvents = "none";
    doc.body.appendChild(marker);
    fallbackBrandMark = marker;
  }

  function emitReadySignals(): void {
    if (disposed) return;
    ensureBrandMarkFallback();
    doc?.documentElement?.setAttribute("data-fleet-console-ready", "");
    void fetchImpl(DESKTOP_WINDOW_COMMAND_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "console-ready" }),
      signal: abortController.signal,
    }).catch(() => undefined);
  }

  function signalReady(): void {
    if (readySignaled || disposed) return;
    readySignaled = true;
    const raf = win?.requestAnimationFrame
      ?? (typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null);
    if (raf === null) {
      emitReadySignals();
      return;
    }
    rafFirst = raf(() => {
      rafFirst = null;
      if (disposed) return;
      rafSecond = raf(() => {
        rafSecond = null;
        emitReadySignals();
      });
    });
  }

  // --- WindowControls & TitleBar ---
  const titleBar: TitleBar = {
    setBand(_height: number): void {
      // 옛 Desktop 셸은 서버의 chrome.band(52px)를 고정 사용한다.
    },
    cutouts,
    setBackdropTransparent: platform === "win32"
      ? (transparent: boolean): void => {
        transparentDesired = transparent;
        flushTransparentOverlay();
      }
      : null,
  };

  const windowControls: WindowControls = {
    state: windowState,
    minimize: () => undefined,
    toggleMaximize: () => undefined,
    close: () => undefined,
    titleBar,
  };

  // --- ManagedConsoleControls (루프백 홈 전용) ---
  async function readScreenRecordingPermissionDenied(): Promise<boolean> {
    try {
      const response = await fetchImpl(DESKTOP_SCREEN_PERMISSION_PATH, {
        method: "GET",
        signal: abortController.signal,
      });
      if (!response.ok) return false;
      const body: unknown = await response.json();
      return isRecord(body) && body.reason === SCREEN_RECORDING_PERMISSION_REASON;
    } catch {
      return false;
    }
  }

  const managed: ManagedConsoleControls | null = isLoopback
    ? {
      targets: managedTargets,
      async run(target: string, action: "start" | "restart" | "stop") {
        if (!managedTargets.get().includes(target) || navigateImpl === null) {
          return { ok: false, reason: "unsupported" };
        }
        const id = target === "home" ? sectionHomeId : target;
        navigateImpl(desktopConsoleSectionCommandUrl(origin, { lifecycle: { id, action } }));
        return { ok: true };
      },
      async requestPermission(_target: string, kind: "screen-recording" | "accessibility") {
        const command = kind === "screen-recording"
          ? "open-screen-recording-settings"
          : "request-accessibility-permission";
        try {
          await fetchImpl(DESKTOP_WINDOW_COMMAND_PATH, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ command }),
            signal: abortController.signal,
          });
        } catch {
          // ignore transport errors
        }
      },
      get openAddManaged(): (() => void) | null {
        if (platform !== "win32" || !capabilities.includes(CONSOLE_WSL_CAPABILITY) || navigateImpl === null) {
          return null;
        }
        return () => {
          navigateImpl(desktopConsoleSectionCommandUrl(origin, { add: true }));
        };
      },
      openDetails: navigateImpl !== null
        ? (target: string): void => {
          const id = target === "home" ? sectionHomeId : target;
          navigateImpl(desktopConsoleSectionCommandUrl(origin, { manage: id }));
        }
        : null,
      async captureWindow(_target: string, _windowId: string) {
        if (typeof mediaDevices?.getDisplayMedia !== "function") {
          return { ok: false, reason: "unavailable" };
        }
        try {
          const stream = await mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: 10, max: 15 } },
            audio: false,
          });
          return { ok: true, stream };
        } catch {
          const denied = await readScreenRecordingPermissionDenied();
          return {
            ok: false,
            reason: denied ? "screen-recording-permission" : "unavailable",
          };
        }
      },
    }
    : null;

  // --- ShellSlot ---
  const insets = createSlotValue({ top: 0, right: 0, bottom: 0, left: 0 });
  const shell: ShellSlot = {
    get appVersion(): string | null {
      return desktopVersion;
    },
    layout: "wide",
    routeBase: "/console",
    signalReady,
    setLocale: () => undefined,
    insets,
    setAppearance: () => undefined,
    systemBars: null,
    preferences: null,
    storage: null,
    openExternal(url: string): void {
      openSafeExternalUrl(win, url);
    },
    window: windowControls,
    back: null,
    managed,
  };

  // --- FontSlot(`deviceFonts` 4분기 + 원격 `requestDesktopDeviceFonts` 동의 항해·포커스 대기) ---
  const fontScale = createSlotValue(1);
  const localFontsSupported = typeof win?.queryLocalFonts === "function";
  let rawLocalFontsPermission: RawLocalFontsPermission | "pending" = "pending";
  let desktopDeniedInRun = false;
  let remoteFontsInFlight: Promise<readonly { readonly family: string; readonly monospace: boolean }[] | null> | null = null;
  let postDenialPollTimer: ReturnType<typeof setInterval> | null = null;
  let lastInputPermissionCheck = 0;

  function computeDesktopDeviceFontsPermission(): DeviceFontsPermission {
    if (!localFontsSupported) return "unavailable";
    if (isLoopback) return "granted";
    // 첫 권한 조회가 답하기 전에는 `"unavailable"`로 두어 이미 허용된 원격 창에서 단추가 깜박이지 않게 한다.
    if (rawLocalFontsPermission === "pending") return "unavailable";
    if (rawLocalFontsPermission === "granted") return "granted";
    if (desktopDeniedInRun) return "denied";
    if (capabilities.includes(LOCAL_FONTS_CAPABILITY) && navigateImpl !== null) return "prompt";
    // 원격 셸 능력 스냅숏이 아직 오지 않았다면 `"denied"`/`"prompt"` 사이 깜박임을 막기 위해 보류한다.
    if (!initialShellSnapshotSettled) return "unavailable";
    return rawLocalFontsPermission === "unknown" ? "prompt" : rawLocalFontsPermission;
  }

  const deviceFonts = createSlotValue<DeviceFontsPermission>(computeDesktopDeviceFontsPermission());

  function stopPostDenialPoll(): void {
    if (postDenialPollTimer !== null) {
      clearInterval(postDenialPollTimer);
      postDenialPollTimer = null;
    }
  }

  function recomputeDeviceFontsPermission(): void {
    if (disposed) return;
    if (rawLocalFontsPermission === "granted") {
      desktopDeniedInRun = false;
      stopPostDenialPoll();
    }
    deviceFonts.set(computeDesktopDeviceFontsPermission());
  }

  const permissionWatcher = createLocalFontsPermissionWatcher({
    supported: localFontsSupported && !isLoopback,
    permissions,
    window: win,
    document: doc,
    onChange(next) {
      rawLocalFontsPermission = next;
      recomputeDeviceFontsPermission();
    },
  });

  // Electron은 권한 변경 시 change 이벤트를 내지 않으므로 원격에서는 입력 시 초당 1회 재조회한다.
  const onDesktopFontInputRecheck = (): void => {
    if (disposed) return;
    const now = Date.now();
    if (now - lastInputPermissionCheck < PERMISSION_INPUT_RECHECK_MIN_MS) return;
    lastInputPermissionCheck = now;
    void permissionWatcher.recheck();
  };

  if (localFontsSupported && !isLoopback) {
    win?.addEventListener?.("pointerdown", onDesktopFontInputRecheck, true);
    win?.addEventListener?.("keydown", onDesktopFontInputRecheck, true);
  }

  function startPostDenialPoll(): void {
    if (disposed || isLoopback || !localFontsSupported) return;
    stopPostDenialPoll();
    const unseenPollMs = Math.max(1, options.remoteFontsUnseenPollMs ?? DEFAULT_REMOTE_FONTS_UNSEEN_POLL_MS);
    const unseenLimitMs = Math.max(0, options.remoteFontsUnseenLimitMs ?? DEFAULT_REMOTE_FONTS_UNSEEN_LIMIT_MS);
    if (unseenLimitMs === 0) return;
    const startedAt = Date.now();
    postDenialPollTimer = setInterval(() => {
      if (disposed || Date.now() - startedAt > unseenLimitMs) {
        stopPostDenialPoll();
        return;
      }
      void permissionWatcher.recheck();
    }, unseenPollMs);
  }

  async function untilWindowFocused(): Promise<void> {
    if (disposed || !doc || typeof doc.hasFocus !== "function" || doc.hasFocus()) return;
    await new Promise<void>((resolve) => {
      if (!win?.addEventListener) {
        resolve();
        return;
      }
      const finish = (): void => {
        win.removeEventListener?.("focus", finish);
        abortController.signal.removeEventListener("abort", finish);
        resolve();
      };
      win.addEventListener("focus", finish, { once: true });
      abortController.signal.addEventListener("abort", finish, { once: true });
    });
  }

  async function pollAnswerAfterDialog(pollMs: number, pollAttempts: number): Promise<boolean> {
    for (let attempt = 0; attempt < pollAttempts && !disposed; attempt += 1) {
      await untilWindowFocused();
      if (disposed) return false;
      if (await permissionWatcher.recheck() === "granted") return true;
      await sleep(pollMs);
    }
    return false;
  }

  async function waitForRemoteFontsConsent(): Promise<boolean> {
    const dialogTimeoutMs = Math.max(0, options.remoteFontsDialogTimeoutMs ?? DEFAULT_REMOTE_FONTS_DIALOG_TIMEOUT_MS);
    const pollMs = Math.max(1, options.remoteFontsPollMs ?? DEFAULT_REMOTE_FONTS_POLL_MS);
    const pollAttempts = Math.max(1, options.remoteFontsPollAttempts ?? DEFAULT_REMOTE_FONTS_POLL_ATTEMPTS);
    const unseenPollMs = Math.max(1, options.remoteFontsUnseenPollMs ?? DEFAULT_REMOTE_FONTS_UNSEEN_POLL_MS);
    const unseenLimitMs = Math.max(0, options.remoteFontsUnseenLimitMs ?? DEFAULT_REMOTE_FONTS_UNSEEN_LIMIT_MS);

    let dialogSeen = false;
    const onBlur = (): void => {
      dialogSeen = true;
    };
    win?.addEventListener?.("blur", onBlur);
    try {
      navigateImpl?.(desktopLocalFontsUrl(origin));
      const appearDeadline = Date.now() + dialogTimeoutMs;
      while (!disposed && !dialogSeen && Date.now() < appearDeadline) {
        if (await permissionWatcher.recheck() === "granted") return true;
        await sleep(Math.min(100, pollMs));
      }
      if (disposed) return false;
      const lostFocus = dialogSeen || (doc !== null && typeof doc.hasFocus === "function" && !doc.hasFocus());
      if (lostFocus) {
        return await pollAnswerAfterDialog(pollMs, pollAttempts);
      }
      // macOS 시트 등 blur 없이 뜨는 확인창: 최대 unseenLimitMs 동안 폴링하고 그사이 blur되면 대화상자 경로로 전환한다.
      const unseenDeadline = Date.now() + unseenLimitMs;
      while (!disposed && Date.now() < unseenDeadline) {
        if (await permissionWatcher.recheck() === "granted") return true;
        if (dialogSeen || (doc !== null && typeof doc.hasFocus === "function" && !doc.hasFocus())) {
          return await pollAnswerAfterDialog(pollMs, pollAttempts);
        }
        await sleep(unseenPollMs);
      }
      return false;
    } finally {
      win?.removeEventListener?.("blur", onBlur);
    }
  }

  const fonts: FontSlot = {
    deviceFonts,
    bundled: SCREEN_BUNDLED_FONTS,
    scale: fontScale,
    async listDeviceFonts() {
      if (disposed || !localFontsSupported) return null;
      if (isLoopback) {
        return await queryWindowLocalFonts(win, doc);
      }
      if (remoteFontsInFlight !== null) {
        return await remoteFontsInFlight;
      }
      const run = (async () => {
        try {
          const currentPerm = await permissionWatcher.recheck();
          if (disposed) return null;
          if (currentPerm === "granted") {
            return await queryWindowLocalFonts(win, doc);
          }
          if (capabilities.includes(LOCAL_FONTS_CAPABILITY) && navigateImpl !== null) {
            const granted = await waitForRemoteFontsConsent();
            if (disposed) return null;
            if (!granted) {
              desktopDeniedInRun = true;
              recomputeDeviceFontsPermission();
              startPostDenialPoll();
              return null;
            }
            desktopDeniedInRun = false;
            recomputeDeviceFontsPermission();
            return await queryWindowLocalFonts(win, doc);
          }
          // local-fonts 능력을 모르는 옛 셸: 권한이 denied가 아니면 직접 시도를 허용한다.
          if (currentPerm === "denied") return null;
          return await queryWindowLocalFonts(win, doc);
        } finally {
          remoteFontsInFlight = null;
          if (!disposed) {
            void permissionWatcher.recheck();
          }
        }
      })();
      remoteFontsInFlight = run;
      return await run;
    },
  };

  // --- PopupLayerSlot (웹과 동일, data-covers-native-view 미부여) ---
  const popupLayer = createInDocumentPopupLayer(doc, options.popupContainer);

  const slots: ScreenSlots = {
    connections,
    shell,
    popups: popupLayer.slot,
    pages: pageHandle ? pageHandle.slot : null,
    fonts,
    updates,
  };

  return {
    slots,
    connection,
    getPopupCounts: popupLayer.getCounts,
    getShellSnapshot: () => ({
      homeOrigin,
      version: desktopVersion,
      capabilities: [...capabilities],
      managedConfirmed,
    }),
    dispose(): void {
      if (disposed) return;
      disposed = true;
      abortController.abort();

      const cancelRaf = win?.cancelAnimationFrame
        ?? (typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame.bind(globalThis) : null);
      if (rafFirst !== null) {
        cancelRaf?.(rafFirst);
        rafFirst = null;
      }
      if (rafSecond !== null) {
        cancelRaf?.(rafSecond);
        rafSecond = null;
      }

      clearZoomRetryListeners();
      clearDprWatcher();

      win?.removeEventListener?.("focus", onWindowFocus);
      win?.removeEventListener?.("blur", onWindowBlur);
      if (platform === "win32") {
        win?.removeEventListener?.("pagehide", onPageHide);
      }
      if (isLoopback) {
        win?.removeEventListener?.(CONSOLE_SECTION_EVENT, onConsoleSectionState);
      }

      if (fallbackBrandMark !== null) {
        fallbackBrandMark.remove();
        fallbackBrandMark = null;
      }

      if (appliedShellMarker && doc?.documentElement) {
        doc.documentElement.removeAttribute("data-desktop-shell");
        doc.documentElement.removeAttribute("data-desktop-platform");
        doc.documentElement.style?.removeProperty("--desktop-zoom");
        doc.documentElement.style?.removeProperty("--desktop-traffic-bottom");
      }

      stopPostDenialPoll();
      permissionWatcher.dispose();
      if (localFontsSupported && !isLoopback) {
        win?.removeEventListener?.("pointerdown", onDesktopFontInputRecheck, true);
        win?.removeEventListener?.("keydown", onDesktopFontInputRecheck, true);
      }
      disposeWake();
      unsubscribeConnectionStatus?.();
      for (const cleanup of [...activeStreamTaps]) cleanup();
      pageHandle?.dispose();
      popupLayer.dispose();
      connection.dispose();
    },
  };
}
