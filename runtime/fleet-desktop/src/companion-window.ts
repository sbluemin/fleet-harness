import type { CompanionChatWindowLike } from "./companion-controller.js";
import type { DesktopShellWindow } from "./shell-window.js";

/** 제독의 창. 퀵 입력, 채팅, 갑판이 모두 이 창 하나에 선다. */
export function companionChatWindow(screen: DesktopShellWindow): CompanionChatWindowLike {
  const { base, consoleContents } = screen;
  let leavingFullScreen = false;
  const focus = () => {
    base.focus();
    if (!consoleContents.isDestroyed()) consoleContents.focus();
  };
  return {
    webContents: consoleContents,
    setViewport: (bounds) => screen.stack.setViewport(bounds),
    deferFullScreenClose(close) {
      if (leavingFullScreen) return true;
      if (base.isDestroyed() || !base.isFullScreen()) return false;
      // 전체 화면을 그대로 숨기면 빈 화면이 남는다. leave 뒤의 show까지 끝나고 숨긴다.
      leavingFullScreen = true;
      const finish = () => {
        clearTimeout(limit);
        base.off("leave-full-screen", finish);
        base.off("closed", finish);
        setImmediate(() => {
          leavingFullScreen = false;
          if (!base.isDestroyed()) close();
        });
      };
      // OS가 전환 이벤트를 보내지 않아도 닫기는 끝낸다. 앱 종료는 이 타이머를 기다리지 않는다.
      const limit = setTimeout(finish, 1_500);
      limit.unref();
      base.once("closed", finish);
      base.once("leave-full-screen", finish);
      base.setFullScreen(false);
      return true;
    },
    isDestroyed: () => screen.isDestroyed(),
    isVisible: () => base.isVisible() && !base.isMinimized(),
    isEnabled: () => base.isEnabled(),
    isFocused: () => base.isFocused(),
    setOpacity: (opacity) => base.setOpacity(opacity),
    getBounds: () => base.getBounds(),
    setIgnoreMouseEvents: (ignore, options) => base.setIgnoreMouseEvents(ignore, options),
    setShape: (rects) => base.setShape(rects),
    setBounds: (bounds) => {
      if (!base.isFullScreen()) base.setBounds(bounds);
    },
    setAlwaysOnTop: (flag, level) => base.setAlwaysOnTop(flag, level),
    setVisibleOnAllWorkspaces: (visible, options) => base.setVisibleOnAllWorkspaces(visible, options),
    show: () => {
      if (base.isMinimized()) base.restore();
      base.show();
    },
    showInactive: () => base.showInactive(),
    moveTop: () => base.moveTop(),
    focus,
    blur: () => base.blur(),
    hide: () => base.hide(),
    on: (event, listener) => (base as NodeJS.EventEmitter).on(event, listener),
    once: (event, listener) => (base as NodeJS.EventEmitter).once(event, listener),
  };
}
