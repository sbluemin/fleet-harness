import { MACOS_TRAFFIC_LIGHTS } from "@fleet-console/protocol/desktop/chrome";
import { COMPANION_CHAT_MIN_HEIGHT, COMPANION_CHAT_MIN_WIDTH } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { BaseWindow, BaseWindowConstructorOptions, BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails, Session, View, WebContents, WebContentsView, WindowOpenHandlerResponse } from "electron";

import { isAllowedDesktopDocumentUrl } from "./app-scheme.js";
import { keepWindowEnabled } from "./native-modal-guard.js";
import { createDesktopShellWindow, createDesktopViewStack, type DesktopShellWindow } from "./shell-window.js";
import { DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from "./window-state.js";

export interface SecureWindowOptions {
  readonly iconPath: string;
  readonly platform?: NodeJS.Platform;
  /** 지난 실행에 기억해 둔 창 자리와 크기. 없으면 기본 크기로 뜬다. */
  readonly bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** 지난 실행에 기억해 둔 사용자 테마. 없으면 다크 기본값으로 뜬다. */
  readonly backgroundColor?: string;
  readonly titleBarOverlay?: { readonly color: string; readonly symbolColor: string; readonly height: number };
  /** 지난 실행에 기억해 둔 맨 위 줄 높이(chrome.band). 없으면 대화 중심 화면의 맨 위 줄 52px 이다. */
  readonly chromeBand?: number;
  /** 앱 스킴 화면 문서에만 붙는 샌드박스 preload 경로. 페이지 뷰에는 붙이지 않는다. */
  readonly screenPreloadPath?: string;
  /** 앱 스킴과 요청 관문이 걸린 화면 전용 세션. */
  readonly screenSession?: Session;
  /** 숨은 동안 렌더러의 애니메이션과 타이머를 쉬게 할지. 기본은 쉬지 않음이다. */
  readonly backgroundThrottling?: boolean;
}

const DESKTOP_WINDOW_TITLE = "Fleet Console";

/** 독립 브라우저 창의 제목. 창 목록에서 잘려도 어느 머신인지 남도록 이름을 앞에 둔다. */
export function browserWindowTitle(lang: "ko" | "en", machineName?: string | null): string {
  const browser = lang === "ko" ? "플릿 브라우저" : "Fleet Browser";
  return machineName ? `${machineName} · ${browser}` : browser;
}

/** 대화 다크의 `--canvas-abyss`(#121212). 사용자 테마를 모를 때의 창 바탕이며 Windows 캡션 버튼 오버레이와 같은 색이다. */
export const CANVAS_FAR_BACKGROUND_COLOR = "#121212";
/**
 * Console 화면 맨 위 줄의 높이 — conversation.css 의 `--conversation-top-row` 와 같다. 바꾸면 함께 바꾼다.
 */
export const CONVERSATION_TOP_ROW = 52;

/**
 * Windows 캡션 버튼 스트립의 첫 모습 — 바탕은 항상 투명(`#00000000`)으로 비워 아래 실제 표면(진입 베일·대화·
 * 우측 레일·설정/보관함 스크림·목표 보드 구분선·브라우저 크롬 등)의 색이 그대로 비치게 두고, 기호 색과 높이만 맞춘다.
 * 폭 138 DIP(46×3)는 Console 맨 위 줄이 비워 두는 자리다. 폭은 Chromium이 정하므로 여기서 지정하지도, 되읽지도 못한다.
 *
 * 그 폭을 클라이언트에 알려 주던 길은 WCO 기하 env(titlebar-area-*)였는데, Console이
 * BaseWindow의 내장 webContents가 아니라 자식 WebContentsView로 그려지면서 끊겼다
 * (createSecureShellWindow). env의 fallback은 값이 없다는 말을 0으로 바꿔 놓으므로 예약이
 * 조용히 사라진다 — 그래서 conversation.css가 이 138 DIP를 계약으로 함께 들고 큰 쪽을 쓴다.
 * 여기를 고치면 그쪽도 같이 고친다.
 */
export const TRANSPARENT_TITLE_BAR_OVERLAY_COLOR = "#00000000";
export const LIGHT_VEIL_SYMBOL_COLOR = "#1c1c1c";
export const INITIAL_WINDOWS_TITLE_BAR_OVERLAY = {
  color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR,
  symbolColor: "#a7a7a7",
  height: CONVERSATION_TOP_ROW,
} as const;

export interface WindowsTitleBarOverlayOptions {
  readonly symbolColor?: string;
  readonly height?: number;
  readonly startupVeil?: {
    readonly active: boolean;
    readonly scheme?: "dark" | "light";
  };
}

/**
 * Windows 캡션 버튼 오버레이를 계산한다.
 * 브라우저 부착 여부·화면 종류·기억된 레거시 스냅샷과 무관하게 바탕은 항상 투명(`#00000000`)으로 유지한다.
 * 진입 베일이 떠 있는 동안에는 뒤쪽 화면의 `setAppearance`가 베일 극성과 반대인 기호 색을 먼저 덮어쓰지 않도록
 * 베일 극성에 맞는 기호 색을 유지하고, 베일이 걷힌 뒤 최신 `symbolColor`를 적용한다.
 */
export function resolveWindowsTitleBarOverlay(
  options: WindowsTitleBarOverlayOptions = {},
): { readonly color: string; readonly symbolColor: string; readonly height: number } {
  const height = options.height ?? CONVERSATION_TOP_ROW;
  if (options.startupVeil?.active) {
    const symbolColor = options.startupVeil.scheme === "light"
      ? LIGHT_VEIL_SYMBOL_COLOR
      : INITIAL_WINDOWS_TITLE_BAR_OVERLAY.symbolColor;
    return { color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR, symbolColor, height };
  }
  return {
    color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR,
    symbolColor: options.symbolColor ?? INITIAL_WINDOWS_TITLE_BAR_OVERLAY.symbolColor,
    height,
  };
}

/**
 * macOS 신호등의 자리는 Console 맨 위 줄과의 합의다 — 대화 중심 화면의 맨 위 줄(`--conversation-top-row: 52px`,
 * Console 이 테마 스냅샷 `chrome.band` 로 알린다)과 여기의 x·y가 한 좌표계를 나눠 갖는다.
 *
 * 그런데 신호등은 네이티브라 페이지 줌을 타지 않는다. 그 줄만 줌에 비례해 자라므로 y를
 * 생성 시점 상수로 굳히면 확대할수록 신호등이 줄 천장에 붙고(실측 131%에서 7px 위),
 * 축소하면 아래로 처진다. 세로는 줌이 바뀔 때마다 여기서 다시 계산해 신호등을 줄 한가운데로 옮긴다.
 *
 * x는 줌과 무관한 고정값이다 — 신호등 자체가 줌을 타지 않으니 창 모서리와의 거리도
 * 변할 이유가 없다. OS 실측 범위는 x 16–76 DIP(지름 14, 간격 9)이며, 좁은 열은 오른쪽에도 같은 여백을 둔다.
 */

/**
 * 맨 위 줄의 높이(`band`)는 Console 이 테마 스냅샷의 `chrome.band` 로 알린다 — 지금 Console 은 늘 대화 중심 화면의
 * 맨 위 줄 52px 을 보내므로, 스냅샷이 오기 전에도 같은 값에서 출발해 신호등이 튀지 않게 한다. 신호등은 그 줄의 세로 가운데에 선다.
 */
export function trafficLightPosition(zoomFactor: number, band: number = CONVERSATION_TOP_ROW): { x: number; y: number } {
  const factor = zoomFactor > 0 ? zoomFactor : 1;
  return { x: MACOS_TRAFFIC_LIGHTS.left, y: Math.max(0, Math.round((band * factor - MACOS_TRAFFIC_LIGHTS.height) / 2)) };
}

const SECURE_RENDERER_PREFERENCES = { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } as const;

/** 콘솔과 독립 브라우저의 제목줄은 숨기고 OS 창 버튼만 남긴다. */
export function consoleWindowChrome(options: Pick<SecureWindowOptions, "platform" | "titleBarOverlay" | "chromeBand">): BaseWindowConstructorOptions {
  return {
    ...(options.platform === "darwin" ? { titleBarStyle: "hiddenInset", trafficLightPosition: trafficLightPosition(1, options.chromeBand) } : {}),
    ...(options.platform === "win32" ? { titleBarStyle: "hidden", titleBarOverlay: options.titleBarOverlay ?? INITIAL_WINDOWS_TITLE_BAR_OVERLAY } : {}),
  };
}

function secureShellWindowOptions(options: SecureWindowOptions): BaseWindowConstructorOptions {
  return {
    show: false,
    title: DESKTOP_WINDOW_TITLE,
    icon: options.iconPath,
    backgroundColor: options.backgroundColor ?? CANVAS_FAR_BACKGROUND_COLOR,
    ...(options.bounds
      ? {
          x: options.bounds.x,
          y: options.bounds.y,
          width: options.bounds.width,
          height: options.bounds.height,
        }
      : {
          width: DEFAULT_WINDOW_WIDTH,
          height: DEFAULT_WINDOW_HEIGHT,
        }),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    // 두 플랫폼 모두 첫 기하는 Console 테마 스냅샷이 오면 그 값(chrome.band·titleBarOverlay)으로 바뀐다.
    ...consoleWindowChrome(options),
  };
}

/** 독립 브라우저 창. */
export function createSecureShellWindow(
  BaseWindowCtor: typeof BaseWindow,
  WebContentsViewCtor: typeof WebContentsView,
  options: SecureWindowOptions & { readonly title: string },
): DesktopShellWindow {
  const base = new BaseWindowCtor({ ...secureShellWindowOptions(options), title: options.title });
  keepWindowEnabled(base, options.platform);
  const consoleView = new WebContentsViewCtor({
    webPreferences: {
      ...SECURE_RENDERER_PREFERENCES,
      backgroundThrottling: options.backgroundThrottling ?? false,
      ...(options.screenPreloadPath ? { preload: options.screenPreloadPath } : {}),
      ...(options.screenSession ? { session: options.screenSession } : {}),
    },
  });
  consoleView.setBackgroundColor(options.backgroundColor ?? CANVAS_FAR_BACKGROUND_COLOR);
  const stack = createDesktopViewStack(base, consoleView);
  return createDesktopShellWindow(base, consoleView, stack);
}

export interface SecureCompanionWindowOptions {
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly iconPath: string;
  readonly platform?: NodeJS.Platform;
  /** 앱 스킴 컴패니언 문서에만 붙는 샌드박스 preload 경로. */
  readonly screenPreloadPath: string;
  /** 앱 스킴과 요청 관문이 걸린 화면 전용 세션. */
  readonly screenSession: Session;
  readonly onPermissionDenied?: (permission: string, phase: "check" | "request") => void;
}

/**
 * 데스크톱 컴패니언 투명 오버레이 창(`companion-overlay.html`).
 * 메인 창과 동일한 샌드박스·격리·preload 배선을 이 모듈 한 곳에서 적용하고, 공유 `ownScreenSession`의
 * 세션 권한 처리기를 덮어쓰지 않으면서 항해·팝업 울타리를 `companion-overlay` 역할로 잠근다.
 */
export function createSecureCompanionOverlayWindow(
  BrowserWindowCtor: typeof BrowserWindow,
  options: SecureCompanionWindowOptions,
): BrowserWindow {
  const windowOptions: BrowserWindowConstructorOptions = {
    x: options.bounds.x,
    y: options.bounds.y,
    width: options.bounds.width,
    height: options.bounds.height,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    icon: options.iconPath,
    // Windows에서 투명 오버레이가 콘솔 창의 Chromium 가림 판정과 스로틀을 건드리지 않도록 WS_EX_TOOLWINDOW를 붙인다.
    ...(options.platform === "darwin" ? { type: "panel" as const } : options.platform === "win32" ? { type: "toolbar" as const } : {}),
    webPreferences: {
      ...SECURE_RENDERER_PREFERENCES,
      backgroundThrottling: false,
      preload: options.screenPreloadPath,
      session: options.screenSession,
    },
  };
  const win = new BrowserWindowCtor(windowOptions);
  applyOwnScreenWindowPolicy(win.webContents, {
    role: "companion-overlay",
    installSessionPermissionHandlers: false,
    ...(options.onPermissionDenied ? { onPermissionDenied: options.onPermissionDenied } : {}),
  });
  return win;
}

/** 콘솔의 보통 창. 문서와 팝업은 `viewport`에 담겨 퀵 입력 패널과 오간다. */
export function createConsoleWindow(
  BaseWindowCtor: typeof BaseWindow,
  ViewCtor: typeof WebContentsView,
  viewport: View,
  options: SecureCompanionWindowOptions & Pick<SecureWindowOptions, "backgroundColor" | "titleBarOverlay" | "chromeBand">,
): DesktopShellWindow {
  const base = new BaseWindowCtor({
    ...secureShellWindowOptions(options),
    ...options.bounds,
    minWidth: COMPANION_CHAT_MIN_WIDTH,
    minHeight: COMPANION_CHAT_MIN_HEIGHT,
  });
  keepWindowEnabled(base, options.platform);
  const view = new ViewCtor({
    webPreferences: {
      ...SECURE_RENDERER_PREFERENCES,
      backgroundThrottling: true,
      preload: options.screenPreloadPath,
      session: options.screenSession,
    },
  });
  // 패널에서는 카드 밖이 비쳐야 한다. 보통 창에서는 창의 바탕색이 비친다.
  view.setBackgroundColor("#00000000");
  return createDesktopShellWindow(base, view, createDesktopViewStack(base, view, viewport, options.platform));
}

/** 퀵 입력과 갑판이 서는 투명한 패널. macOS 타 앱 전체 화면 위에서는 `fullScreenPanel` 전용 `NSPanel`을 쓴다. */
export function createQuickPanel(
  BaseWindowCtor: typeof BaseWindow,
  options: Pick<SecureCompanionWindowOptions, "bounds" | "iconPath" | "platform"> & { readonly fullScreenPanel?: boolean },
): BaseWindow {
  const useMacPanel = options.platform === "darwin" && options.fullScreenPanel === true;
  const panel = new BaseWindowCtor({
    ...options.bounds,
    title: useMacPanel ? "Fleet Quick Input (Full Screen)" : "Fleet Quick Input",
    icon: options.iconPath,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    roundedCorners: false,
    acceptFirstMouse: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // macOS ElectronNSPanel(type: "panel")은 NSPanel 하위 클래스가 아니며 생성 후 setStyleMask로
    // NSWindowStyleMaskNonactivatingPanel(0x80)을 끌 수 없다. 일반 바탕화면 패널은 보통 floating 창으로
    // 만들어 외부 앱에서 클릭·전환 시 정상 keyWindow와 document.hasFocus()를 보장하고,
    // 타 앱 전체 화면 Space 위 단축키 퀵 입력 전용 창에만 type: "panel"을 부여한다.
    ...(useMacPanel ? { type: "panel" as const } : {}),
  });
  if (options.platform === "darwin") panel.excludedFromShownWindowsMenu = true;
  keepWindowEnabled(panel, options.platform);
  return panel;
}

export interface OwnScreenWindowPolicyOptions {
  /** 창 역할(`"main"` 주 화면 창, `"detached"` 떼어낸 브라우저 창, `"companion-overlay"`). 기본값 `"main"`. */
  readonly role?: "main" | "detached" | "companion-overlay";
  /**
   * 세션 단위 권한 처리기(`setPermissionCheckHandler`/`setPermissionRequestHandler`)를 설치할지 여부.
   * 기본값 `true`. 주 화면과 같은 `ownScreenSession`을 공유하는 컴패니언 창에서는 `false`로 두어
   * 주 화면 세션의 권한 처리기를 덮어쓰지 않는다.
   */
  readonly installSessionPermissionHandlers?: boolean;
  /**
   * 팝업 층 구현안이 `window.open`을 쓰기로 확정되면 이 한 곳에서만 허용 대상을 연다.
   * null 또는 미지정이면 모든 `window.open`을 거절한다.
   */
  readonly allowPopupWindowOpen?: (details: HandlerDetails) => WindowOpenHandlerResponse | null;
  /** `shell.managedPrepareCapture` 1회성 캡처 예약이 살아 있을 때만 true. */
  readonly isCaptureReservationActive?: () => boolean;
  readonly onPermissionDenied?: (permission: string, phase: "check" | "request") => void;
}

/**
 * `--own-screen` 화면 문서(`fleet-desktop://app`) 전용 항해·팝업·권한 울타리.
 *
 * - 항해는 창 역할(`"main"` 또는 `"detached"`)에 맞는 `fleet-desktop://app` 문서 경로로만 가둔다.
 * - `window.open`은 기본적으로 모두 거절하며, 팝업 층 허용이 필요하면 `allowPopupWindowOpen`
 *   한 곳에서만 제어한다.
 * - 권한은 자기 문서의 `clipboard-sanitized-write`·`local-fonts`(mainFrame), 그리고 캡처 예약이
 *   살아 있을 때의 `display-capture`(mainFrame)만 허용한다.
 */
export function applyOwnScreenWindowPolicy(
  contents: WebContents,
  options: OwnScreenWindowPolicyOptions = {},
): void {
  const documentKind = options.role ?? "main";
  contents.on("will-navigate", (event, url) => {
    if (!isAllowedDesktopDocumentUrl(url, documentKind)) {
      event.preventDefault();
    }
  });
  contents.on("will-frame-navigate", (details) => {
    if (!details.isMainFrame || !isAllowedDesktopDocumentUrl(details.url, documentKind)) {
      details.preventDefault();
    }
  });
  contents.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
    const mainFrame = typeof isMainFrame === "boolean"
      ? isMainFrame
      : (event as { readonly isMainFrame?: boolean }).isMainFrame !== false;
    if (!mainFrame || !isAllowedDesktopDocumentUrl(url, documentKind)) {
      event.preventDefault();
    }
  });

  contents.setWindowOpenHandler((details) => {
    const allowed = options.allowPopupWindowOpen?.(details);
    return allowed ?? { action: "deny" };
  });

  if (options.installSessionPermissionHandlers === false) {
    return;
  }

  const permitsClipboardWrite = (
    requestingContents: WebContents | null,
    permission: string,
    requestingUrl: string,
  ): boolean => permission === "clipboard-sanitized-write"
    && (requestingContents === null || requestingContents === contents)
    && (documentKind === "main" || documentKind === "detached")
    && isAllowedDesktopDocumentUrl(requestingUrl, documentKind);
  const permitsLocalFonts = (permission: string, requestingUrl: string): boolean =>
    permission === "local-fonts"
    && (documentKind === "main" || documentKind === "detached")
    && isAllowedDesktopDocumentUrl(requestingUrl, documentKind);
  const permitsDisplayCapture = (permission: string, requestingUrl: string): boolean =>
    permission === "display-capture"
    && documentKind === "main"
    && isAllowedDesktopDocumentUrl(requestingUrl, "main")
    && options.isCaptureReservationActive?.() === true;

  const reportedDenials = new Set<string>();
  const deny = (permission: string, phase: "check" | "request"): false => {
    const key = `${phase}\u0000${permission}`;
    if (!reportedDenials.has(key)) {
      reportedDenials.add(key);
      options.onPermissionDenied?.(permission, phase);
    }
    return false;
  };

  contents.session.setPermissionCheckHandler((requestingContents, permission, requestingOrigin, details) => {
    const requestingUrl = details.requestingUrl ?? requestingOrigin;
    return (permitsClipboardWrite(requestingContents, permission, requestingUrl)
      || (requestingContents === contents && details.isMainFrame && permitsLocalFonts(permission, requestingUrl))
      || (requestingContents === contents && details.isMainFrame && permitsDisplayCapture(permission, requestingUrl)))
      || deny(permission, "check");
  });

  contents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    const allowed = permitsClipboardWrite(wc, permission, details.requestingUrl)
      || (wc === contents && details.isMainFrame && permitsLocalFonts(permission, details.requestingUrl))
      || (wc === contents && details.isMainFrame && permission === "media" && "mediaTypes" in details && details.mediaTypes?.length === 0
        && permitsDisplayCapture("display-capture", details.requestingUrl))
      || (wc === contents && details.isMainFrame && permitsDisplayCapture(permission, details.requestingUrl));
    callback(allowed || deny(permission, "request"));
  });
}

export interface DetachedSessionPermissionOptions {
  /** 현재 살아 있는 떼어낸 브라우저 창 문서(`consoleContents`) 여부. */
  readonly isDetachedContents: (contents: WebContents) => boolean;
  readonly onPermissionDenied?: (permission: string, phase: "check" | "request") => void;
}

/**
 * 떼어낸 브라우저 창이 공유하는 전용 세션(`DESKTOP_DETACHED_WINDOW_PARTITION`)의 권한 처리기를 1회만 설치한다.
 * 창을 열 때마다 처리기를 덮어쓰며 닫힌 `WebContents` 참조를 붙잡지 않도록 활성 창 집합으로 판별한다.
 */
export function installDetachedSessionPermissionHandlers(
  targetSession: Session,
  options: DetachedSessionPermissionOptions,
): void {
  const permitsClipboardWrite = (
    requestingContents: WebContents | null,
    permission: string,
    requestingUrl: string,
  ): boolean =>
    permission === "clipboard-sanitized-write"
    && (requestingContents === null || options.isDetachedContents(requestingContents))
    && isAllowedDesktopDocumentUrl(requestingUrl, "detached");

  const permitsLocalFonts = (
    requestingContents: WebContents | null,
    isMainFrame: boolean,
    permission: string,
    requestingUrl: string,
  ): boolean =>
    permission === "local-fonts"
    && requestingContents !== null
    && options.isDetachedContents(requestingContents)
    && isMainFrame
    && isAllowedDesktopDocumentUrl(requestingUrl, "detached");

  const reportedDenials = new Set<string>();
  const deny = (permission: string, phase: "check" | "request"): false => {
    const key = `${phase}\u0000${permission}`;
    if (!reportedDenials.has(key)) {
      reportedDenials.add(key);
      options.onPermissionDenied?.(permission, phase);
    }
    return false;
  };

  targetSession.setPermissionCheckHandler((requestingContents, permission, requestingOrigin, details) => {
    const requestingUrl = details.requestingUrl ?? requestingOrigin;
    return (
      permitsClipboardWrite(requestingContents, permission, requestingUrl)
      || permitsLocalFonts(requestingContents, details.isMainFrame, permission, requestingUrl)
    ) || deny(permission, "check");
  });

  targetSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const allowed = permitsClipboardWrite(wc, permission, details.requestingUrl)
      || permitsLocalFonts(wc, details.isMainFrame, permission, details.requestingUrl);
    callback(allowed || deny(permission, "request"));
  });
}
