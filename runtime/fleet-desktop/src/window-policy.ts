import { MACOS_TRAFFIC_LIGHTS } from "@fleet-console/protocol/desktop/chrome";
import type { BaseWindow, BaseWindowConstructorOptions, BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails, Session, WebContents, WebContentsView, WindowOpenHandlerResponse } from "electron";

import { isAllowedDesktopDocumentUrl } from "./app-scheme.js";
import { keepWindowEnabled } from "./native-modal-guard.js";
import { createDesktopShellWindow, createDesktopViewStack, type DesktopShellWindow } from "./shell-window.js";
import type { WindowHideReleaseOptions } from "./window-hide-release.js";
import { DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from "./window-state.js";

export interface SecureWindowOptions {
  readonly iconPath: string;
  readonly platform?: NodeJS.Platform;
  /** 지난 실행에 기억해 둔 사용자 테마. 없으면 다크 기본값으로 뜬다. */
  readonly backgroundColor?: string;
  readonly titleBarOverlay?: { readonly color: string; readonly symbolColor: string; readonly height: number };
  /** 지난 실행에 기억해 둔 맨 위 줄 높이(chrome.band). 없으면 대화 중심 화면의 맨 위 줄 52px 이다. */
  readonly chromeBand?: number;
  /** 첫 창의 자리와 크기(resolveInitialWindow). 없으면 기본 크기로, 자리는 OS가 정한다. */
  readonly bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** 앱 스킴 화면 문서에만 붙는 샌드박스 preload 경로. 페이지 뷰에는 붙이지 않는다. */
  readonly screenPreloadPath?: string;
  /** 앱 스킴과 요청 관문이 걸린 화면 전용 세션. */
  readonly screenSession?: Session;
  /** 숨은 동안 렌더러의 애니메이션과 타이머를 쉬게 할지. 기본은 쉬지 않음이다. */
  readonly backgroundThrottling?: boolean;
  /** 숨길 때 창 버퍼를 놓으려면 준다. 없으면 숨은 동안에도 버퍼가 남는다. */
  readonly hideRelease?: Pick<WindowHideReleaseOptions, "displayBounds">;
}

const DESKTOP_WINDOW_TITLE = "Fleet Console";

/** 대화 다크의 `--canvas-abyss`(#121212). 사용자 테마를 모를 때의 창 바탕이며 Windows 캡션 버튼 오버레이와 같은 색이다. */
export const CANVAS_FAR_BACKGROUND_COLOR = "#121212";
/**
 * Console 맨 위 줄의 높이 — Console 이 테마 스냅샷 `chrome.band`·`titleBarOverlay.height` 로 보내는 값
 * (Console desktop-contract.ts `CONVERSATION_TOP_ROW`)과 같다. Desktop 은 Console 내부를 가져오지 않으므로 값을 맞춰 둔다.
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

/** main과 동반 Console 표면이 같은 native controls/제목막대 정책을 쓴다. */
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
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    ...options.bounds,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    // 두 플랫폼 모두 첫 기하는 Console 테마 스냅샷이 오면 그 값(chrome.band·titleBarOverlay)으로 바뀐다.
    ...consoleWindowChrome(options),
  };
}

/**
 * 화면을 비우는 스타일. 요소를 `visibility`나 `display`로 숨기면 입력 초점과 스크롤을 잃으므로 전체는 투명하게만 한다.
 * 캔버스는 투명해도 합성 층에 남아 그림을 잡고 있어 따로 숨긴다. 초점을 받는 캔버스는 없다.
 */
const BLANK_SCREEN = `globalThis.blankSheet ??= new CSSStyleSheet();
blankSheet.replaceSync(":root{opacity:0!important}canvas{visibility:hidden!important}");
document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(sheet => sheet !== blankSheet), blankSheet];`;
const UNBLANK_SCREEN = 'globalThis.blankSheet?.replaceSync("");';

/**
 * BaseWindow + 명시적 Console WebContentsView.
 * BrowserWindow 의 webContents 는 다른 View 로 adopt 할 수 없으므로 Console 은 처음부터 View 로 만든다.
 */
export function createSecureShellWindow(
  BaseWindowCtor: typeof BaseWindow,
  WebContentsViewCtor: typeof WebContentsView,
  options: SecureWindowOptions,
): DesktopShellWindow {
  const base = new BaseWindowCtor(secureShellWindowOptions(options));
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
  // 창을 닫는 중이면 webContents가 이미 없을 수 있다. 그 자리에서 던지지 않고 거절로 돌려준다.
  const run = async (code: string): Promise<unknown> => consoleView.webContents.executeJavaScriptInIsolatedWorld(8, [{ code }]);
  const painted = "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
  return createDesktopShellWindow(base, consoleView, stack, options.hideRelease && {
    ...options.hideRelease,
    view: consoleView,
    setBlank: (blank) => run(blank ? `${BLANK_SCREEN} ${painted}` : UNBLANK_SCREEN),
    painted: () => run(painted),
  });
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

export const COMPANION_CHAT_BACKGROUND_DARK = "#141416";
export const COMPANION_CHAT_BACKGROUND_LIGHT = "#fcfcfc";

export function resolveCompanionChatBackgroundColor(theme: "dark" | "light"): string {
  return theme === "light" ? COMPANION_CHAT_BACKGROUND_LIGHT : COMPANION_CHAT_BACKGROUND_DARK;
}

export interface SecureCompanionChatWindowOptions extends SecureCompanionWindowOptions {
  readonly minWidth: number;
  readonly minHeight: number;
  readonly theme?: "dark" | "light";
  readonly backgroundColor?: string;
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
    ...(options.platform === "darwin" ? { type: "panel" as const } : {}),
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

/**
 * 데스크톱 컴패니언 별도 대화 창(`companion-chat.html`).
 * 포커스 가능한 플로팅 창으로 생성하되, 동일한 샌드박스·격리·preload 배선과 `companion-chat` 역할 울타리를 적용한다.
 */
export function createSecureCompanionChatWindow(
  BrowserWindowCtor: typeof BrowserWindow,
  options: SecureCompanionChatWindowOptions,
): BrowserWindow {
  const windowOptions: BrowserWindowConstructorOptions = {
    x: options.bounds.x,
    y: options.bounds.y,
    width: options.bounds.width,
    height: options.bounds.height,
    minWidth: options.minWidth,
    minHeight: options.minHeight,
    show: false,
    frame: false,
    transparent: false,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: options.backgroundColor ?? resolveCompanionChatBackgroundColor(options.theme ?? "dark"),
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: true,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    icon: options.iconPath,
    // Dock 아이콘을 둔 채 전체 화면 앱 위에 뜨려면 패널이어야 한다.
    ...(options.platform === "darwin" ? { type: "panel" as const } : {}),
    webPreferences: {
      ...SECURE_RENDERER_PREFERENCES,
      // 숨긴 상태에서는 Chromium 백그라운드 스로틀을 켜서 유휴 CPU·메모리 낭비를 막는다.
      backgroundThrottling: true,
      preload: options.screenPreloadPath,
      session: options.screenSession,
    },
  };
  const win = new BrowserWindowCtor(windowOptions);
  applyOwnScreenWindowPolicy(win.webContents, {
    role: "companion-chat",
    installSessionPermissionHandlers: false,
    ...(options.onPermissionDenied ? { onPermissionDenied: options.onPermissionDenied } : {}),
  });
  return win;
}

export interface OwnScreenWindowPolicyOptions {
  /** 창 역할(`"main"` 주 화면 창, `"detached"` 떼어낸 브라우저 창, `"companion-overlay"`, `"companion-chat"`). 기본값 `"main"`. */
  readonly role?: "main" | "detached" | "companion-overlay" | "companion-chat";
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
  /** 같은 `ownScreenSession`을 공유하는 컴패니언 대화 창(`companion-chat.html`) 여부 확인. */
  readonly isCompanionChatContents?: (contents: WebContents) => boolean;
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
  ): boolean => {
    if (permission !== "clipboard-sanitized-write") return false;
    if (
      (requestingContents === null || requestingContents === contents)
      && (documentKind === "main" || documentKind === "detached" || documentKind === "companion-chat")
      && isAllowedDesktopDocumentUrl(requestingUrl, documentKind)
    ) {
      return true;
    }
    if (
      documentKind === "main"
      && requestingContents !== null
      && isAllowedDesktopDocumentUrl(requestingUrl, "companion-chat")
      && (options.isCompanionChatContents ? options.isCompanionChatContents(requestingContents) : true)
    ) {
      return true;
    }
    return false;
  };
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
