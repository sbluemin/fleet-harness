import type { BaseWindow } from "electron";
import type { CompanionChatWindowLike } from "./companion-controller.js";
import type { DesktopShellWindow } from "./shell-window.js";

/** macOS 전체 화면 Space 위에 입력을 받으려면 panel이어야 한다. 화면과 팝업은 통째로 옮겨 초안과 세션을 보존한다. */
export function companionChatWindow(screen: DesktopShellWindow, Panel?: typeof BaseWindow): CompanionChatWindowLike {
  const { base, consoleContents } = screen;
  let active = base;
  let panel: BaseWindow | undefined;
  let ignoresMouse = false;
  let leavingFullScreen = false;
  const listeners: Array<[string, (...args: unknown[]) => void]> = [];
  const listen = (win: NodeJS.EventEmitter, event: string, fn: (...args: unknown[]) => void) => {
    win.on(event, (...args) => { if (active === win) fn(...args); });
  };
  const focus = () => {
    active.focus();
    if (!consoleContents.isDestroyed()) consoleContents.focus();
  };
  const useQuickPanel = (quick: boolean) => {
    if (!Panel || quick === (active !== base)) return;
    if (quick && !panel) {
      const created = new Panel({
        type: "panel", show: false, frame: false, transparent: true, hasShadow: false,
        resizable: false, fullscreenable: false, skipTaskbar: true, acceptFirstMouse: true,
        backgroundColor: "#00000000", roundedCorners: false,
      });
      for (const [event, fn] of listeners) listen(created, event, fn);
      created.on("close", (event) => {
        if (base.isDestroyed()) return;
        event.preventDefault();
        base.close();
      });
      base.once("closed", () => { if (!created.isDestroyed()) created.destroy(); });
      panel = created;
    }
    const previous = active;
    active = quick ? panel! : base;
    const visible = previous.isVisible() && !previous.isMinimized();
    if (visible) active.setBounds(previous.getBounds());
    // 숨긴 화면을 옮길 때도 지난 그림을 가린 채로 넘긴다.
    active.setOpacity(previous.getOpacity());
    active.setIgnoreMouseEvents(ignoresMouse);
    screen.stack.moveTo(active);
    if (visible) {
      active.show();
      focus();
    }
    previous.hide();
  };
  return {
    webContents: consoleContents,
    setViewport: (bounds) => screen.stack.setViewport(bounds),
    useQuickPanel,
    deferFullScreenClose(close) {
      if (leavingFullScreen) return true;
      if (active !== base || base.isDestroyed() || !base.isFullScreen()) return false;
      // macOS에서 전체 화면을 그대로 숨기면 빈 Space가 남는다. leave 뒤의 show까지 끝나고 숨긴다.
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
    isVisible: () => active.isVisible() && !active.isMinimized(),
    isEnabled: () => active.isEnabled(),
    isFocused: () => active.isFocused(),
    setOpacity: (opacity) => active.setOpacity(opacity),
    getBounds: () => active.getBounds(),
    setIgnoreMouseEvents: (ignore, options) => {
      ignoresMouse = ignore;
      active.setIgnoreMouseEvents(ignore, options);
    },
    setShape: (rects) => active.setShape(rects),
    setBounds: (bounds) => {
      if (!active.isFullScreen()) active.setBounds(bounds);
      if (active !== base) screen.stack.layoutConsole();
    },
    setAlwaysOnTop: (flag, level) => active.setAlwaysOnTop(flag, level),
    setVisibleOnAllWorkspaces: (visible, options) => active.setVisibleOnAllWorkspaces(visible, options),
    show: () => {
      if (active.isMinimized()) active.restore();
      active.show();
    },
    showInactive: () => active.showInactive(),
    focus,
    blur: () => active.blur(),
    hide: () => active.hide(),
    on: (event, listener) => {
      listeners.push([event, listener]);
      listen(base, event, listener);
      if (panel) listen(panel, event, listener);
    },
    once: (event, listener) => (base as NodeJS.EventEmitter).once(event, listener),
  };
}
