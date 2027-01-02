import type { BaseWindow } from "electron";

import type { CompanionChatWindowLike, CompanionScreenLike } from "./companion-controller.js";
import type { CompanionQuickSlot } from "./companion-quick-slot.js";
import type { DesktopShellWindow } from "./shell-window.js";

function chatWindow(base: BaseWindow, focusContents: () => void): CompanionChatWindowLike {
  return {
    isDestroyed: () => base.isDestroyed(),
    isVisible: () => base.isVisible() && !base.isMinimized(),
    isEnabled: () => base.isEnabled(),
    isFocused: () => base.isFocused(),
    setOpacity: (opacity) => base.setOpacity(opacity),
    getBounds: () => base.getBounds(),
    setBounds: (bounds) => base.setBounds(bounds),
    setAlwaysOnTop: (flag, level) => base.setAlwaysOnTop(flag, level),
    getNativeWindowHandle: () => base.getNativeWindowHandle(),
    show: () => {
      if (base.isMinimized()) base.restore();
      base.show();
    },
    showInactive: () => base.showInactive(),
    focus: () => {
      base.focus();
      focusContents();
    },
    blur: () => base.blur(),
    hide: () => base.hide(),
    on: (event, listener) => (base as NodeJS.EventEmitter).on(event, listener),
    once: (event, listener) => (base as NodeJS.EventEmitter).once(event, listener),
    removeListener: (event, listener) => (base as NodeJS.EventEmitter).removeListener(event, listener),
  };
}

export interface QuickPanelHostDeps {
  readonly window: Pick<DesktopShellWindow, "base" | "stack" | "isDestroyed">;
  readonly createPanel: () => BaseWindow;
  readonly isQuitting: () => boolean;
  readonly onClose: () => boolean;
  readonly onPanelChanged?: (panel: BaseWindow | null) => void;
}

export interface QuickPanelHost {
  current(): BaseWindow | null;
  ensure(): BaseWindow | null;
  destroy(): void;
}

/**
 * 투명 퀵 입력 패널의 생성·닫기 가로채기·예기치 않은 파기 뒤 복구를 한 곳에서 맡는다.
 * 앱 종료나 콘솔 창 파기 중에는 닫기를 막지 않고, 평상시의 OS 닫기(⌘W·Ctrl+W·Alt+F4)만 평소의 닫기 길로 돌린다.
 */
export function createQuickPanelHost(deps: QuickPanelHostDeps): QuickPanelHost {
  let panel: BaseWindow | null = null;

  const ensure = (): BaseWindow | null => {
    if (panel && !panel.isDestroyed()) return panel;
    if (deps.isQuitting() || deps.window.isDestroyed()) return null;
    const created = deps.createPanel();
    panel = created;
    created.on("resize", () => {
      if (!deps.window.isDestroyed()) deps.window.stack.layoutConsole();
    });
    created.on("close", (event) => {
      if (deps.isQuitting() || deps.window.isDestroyed()) return;
      event.preventDefault();
      if (!deps.onClose() && !created.isDestroyed()) created.hide();
    });
    created.once("closed", () => {
      if (panel === created) {
        panel = null;
        deps.onPanelChanged?.(null);
      }
      if (!deps.window.isDestroyed() && !deps.isQuitting()) {
        deps.window.stack.moveTo(deps.window.base);
      }
    });
    deps.onPanelChanged?.(created);
    return created;
  };

  return {
    current: () => (panel && !panel.isDestroyed() ? panel : null),
    ensure,
    destroy: () => {
      const target = panel;
      panel = null;
      deps.onPanelChanged?.(null);
      if (target && !target.isDestroyed()) target.destroy();
    },
  };
}

/** 콘솔은 보통 창에, 퀵 입력과 갑판은 투명한 패널에 선다. 콘솔이 열린 동안 패널은 같은 렌더러의 퀵 입력 자식 뷰를 얹는다. */
export function companionScreen(screen: DesktopShellWindow, panel: BaseWindow, quickSlot?: CompanionQuickSlot | null): CompanionScreenLike {
  const { base, consoleContents, stack } = screen;
  let leavingFullScreen = false;
  let hostWhere: "console" | "panel" = "console";
  const focusConsole = (): void => {
    if (!consoleContents.isDestroyed()) consoleContents.focus();
  };
  const focusPanel = (): void => {
    if (hostWhere === "console" && quickSlot) quickSlot.focus();
    else focusConsole();
  };
  return {
    webContents: consoleContents,
    onQuickMouseEvent: quickSlot ? (listener) => quickSlot.onMouseEvent(listener) : undefined,
    host: (where) => {
      if (where === "console") {
        if (base.isDestroyed()) return;
        hostWhere = where;
        stack.moveTo(base);
        quickSlot?.setHostedInPanel(true);
      } else {
        if (panel.isDestroyed()) return;
        hostWhere = where;
        quickSlot?.setHostedInPanel(false);
        stack.moveTo(panel);
      }
    },
    console: {
      ...chatWindow(base, focusConsole),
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
      ...chatWindow(panel, focusPanel),
      setIgnoreMouseEvents: (ignore, options) => panel.setIgnoreMouseEvents(ignore, options),
      setShape: (rects) => panel.setShape(rects),
      setVisibleOnAllWorkspaces: (visible, options) => panel.setVisibleOnAllWorkspaces(visible, options),
    },
  };
}
