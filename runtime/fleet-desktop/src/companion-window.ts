import type { CompanionChatWindowLike } from "./companion-controller.js";
import type { DesktopShellWindow } from "./shell-window.js";

/** 창의 수명과 문서 적재는 앱이 맡고 컴패니언은 위치·입력·보임만 조절한다. */
export function companionChatWindow(screen: DesktopShellWindow): CompanionChatWindowLike {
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
