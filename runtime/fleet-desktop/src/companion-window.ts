import type { BaseWindow, WebContentsView } from "electron";

import type { CompanionChatWindowLike } from "./companion-controller.js";
import { keepWindowEnabled } from "./native-modal-guard.js";
import { createDesktopShellWindow, createDesktopViewStack, type DesktopShellWindow } from "./shell-window.js";
import { SECURE_RENDERER_PREFERENCES, type SecureCompanionWindowOptions } from "./window-policy.js";

/** 시작 안내부터 퀵 입력·채팅·월드까지 같은 창이다. 제독 오버레이만 별도의 패널이다. */
export function createCompanionScreen(
  BaseWindowCtor: typeof BaseWindow,
  ViewCtor: typeof WebContentsView,
  options: SecureCompanionWindowOptions,
): DesktopShellWindow {
  const base = new BaseWindowCtor({
    ...options.bounds,
    title: "Fleet Console",
    icon: options.iconPath,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    roundedCorners: false,
    acceptFirstMouse: true,
    // Windows의 키보드 창 배치에는 크기 조절이 가능한 일반 창이 필요하다.
    resizable: options.platform === "win32",
    maximizable: true,
    minimizable: true,
    fullscreenable: true,
    skipTaskbar: false,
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
  view.setBackgroundColor("#00000000");
  return createDesktopShellWindow(base, view, createDesktopViewStack(base, view));
}

/** 창의 수명과 문서 적재는 앱이 맡고 컴패니언은 위치·입력·보임만 조절한다. */
export function companionChatWindow(screen: DesktopShellWindow): Omit<CompanionChatWindowLike, "destroy" | "loadURL"> {
  const { base, consoleContents } = screen;
  const events: NodeJS.EventEmitter = base;
  return {
    webContents: consoleContents,
    isDestroyed: () => screen.isDestroyed(),
    isVisible: () => screen.isVisible() && !screen.isMinimized(),
    isEnabled: () => base.isEnabled(),
    isFocused: () => base.isFocused(),
    setOpacity: (opacity) => base.setOpacity(opacity),
    getBounds: () => screen.getBounds(),
    setIgnoreMouseEvents: (ignore, options) => base.setIgnoreMouseEvents(ignore, options),
    setShape: (rects) => base.setShape(rects),
    setBounds: (bounds) => {
      if (!base.isFullScreen()) base.setBounds(bounds);
    },
    setAlwaysOnTop: (flag, level) => base.setAlwaysOnTop(flag, level),
    setVisibleOnAllWorkspaces: (visible, options) => base.setVisibleOnAllWorkspaces(visible, options),
    show: () => {
      if (screen.isMinimized()) screen.restore();
      screen.show();
    },
    showInactive: () => screen.show(true),
    focus: () => {
      screen.focus();
      if (!consoleContents.isDestroyed()) consoleContents.focus();
    },
    blur: () => base.blur(),
    hide: () => screen.hide(),
    on: (event, listener) => events.on(event, listener),
    once: (event, listener) => events.once(event, listener),
  };
}
