import type { BaseWindow } from "electron";

import type { CompanionChatWindowLike, CompanionScreenLike } from "./companion-controller.js";
import type { DesktopShellWindow } from "./shell-window.js";

function chatWindow(base: BaseWindow, contents: DesktopShellWindow["consoleContents"]): CompanionChatWindowLike {
  return {
    isDestroyed: () => base.isDestroyed(),
    isVisible: () => base.isVisible() && !base.isMinimized(),
    isEnabled: () => base.isEnabled(),
    isFocused: () => base.isFocused(),
    setOpacity: (opacity) => base.setOpacity(opacity),
    getBounds: () => base.getBounds(),
    setBounds: (bounds) => base.setBounds(bounds),
    setAlwaysOnTop: (flag, level) => base.setAlwaysOnTop(flag, level),
    show: () => {
      if (base.isMinimized()) base.restore();
      base.show();
    },
    showInactive: () => base.showInactive(),
    focus: () => {
      base.focus();
      if (!contents.isDestroyed()) contents.focus();
    },
    blur: () => base.blur(),
    hide: () => base.hide(),
    on: (event, listener) => (base as NodeJS.EventEmitter).on(event, listener),
    once: (event, listener) => (base as NodeJS.EventEmitter).once(event, listener),
  };
}

/** 콘솔은 보통 창에, 퀵 입력과 갑판은 투명한 패널에 선다. 문서는 하나이고 두 창을 오간다. */
export function companionScreen(screen: DesktopShellWindow, panel: BaseWindow): CompanionScreenLike {
  const { base, consoleContents, stack } = screen;
  let leavingFullScreen = false;
  return {
    webContents: consoleContents,
    host: (where) => stack.moveTo(where === "console" ? base : panel),
    console: {
      ...chatWindow(base, consoleContents),
      isMinimized: () => base.isMinimized(),
      isMaximized: () => base.isMaximized(),
      isFullScreen: () => base.isFullScreen(),
      getContentBounds: () => base.getContentBounds(),
      getNormalBounds: () => base.getNormalBounds(),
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
    },
    panel: {
      ...chatWindow(panel, consoleContents),
      setIgnoreMouseEvents: (ignore, options) => panel.setIgnoreMouseEvents(ignore, options),
      setShape: (rects) => panel.setShape(rects),
      setVisibleOnAllWorkspaces: (visible, options) => panel.setVisibleOnAllWorkspaces(visible, options),
    },
  };
}
