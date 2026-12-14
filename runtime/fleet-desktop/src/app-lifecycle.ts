import type { App } from "electron";

import type { DesktopShellWindow } from "./shell-window.js";

export interface DesktopLifecycleOptions {
  /**
   * 비-macOS(Windows/Linux)에서 모든 창이 닫혔을 때 앱을 유지해야 하면 true.
   * 컴패니언이 켜져 있을 때 오버레이 재생성 등의 찰나에 `window-all-closed`로 앱이 종료되는 일을 막는다.
   * 기본 꺼짐일 때는 false를 돌려 기존 동작을 그대로 유지한다.
   */
  readonly shouldKeepAliveOnWindowAllClosed?: () => boolean;
  /** 종료 준비 시작 직후(sidecar 정지 전) 부가 창(컴패니언 등)을 막힘 없이 정리한다. */
  readonly onBeforeQuit?: () => void;
  /** 종료 준비가 실패해 앱이 살아남았을 때 정리했던 부가 창을 복원할 수 있다. */
  readonly onQuitPreparationFailed?: () => void | Promise<void>;
  /** 종료 준비가 아닌 일반 창 닫기(close→hide) 직후 호출한다(예: 컴패니언 자동 진입). */
  readonly onMainWindowHiddenByClose?: () => void;
}

export interface DesktopLifecycle {
  attachWindow(window: DesktopShellWindow): void;
  start(): Promise<void>;
  show(): Promise<DesktopShellWindow>;
  prepareToQuit(): Promise<void>;
  quit(): Promise<void>;
  isQuitting(): boolean;
}

export function createDesktopLifecycle(
  app: App,
  createWindow: () => Promise<DesktopShellWindow>,
  stopSidecar: () => Promise<void>,
  options: DesktopLifecycleOptions = {},
): DesktopLifecycle {
  let window: DesktopShellWindow | null = null;
  let windowCreation: Promise<DesktopShellWindow> | null = null;
  let quitPreparation: Promise<void> | null = null;
  const closeGuardAttached = new WeakSet<DesktopShellWindow>();

  const attachWindow = (created: DesktopShellWindow): void => {
    window = created;
    if (closeGuardAttached.has(created)) return;
    closeGuardAttached.add(created);
    // macOS의 빨간 단추도 프로세스를 끝내지 않는다. 종료 준비가 아니면 창만 숨겨 호스트가 남게 하고, Cmd+Q가 준비를 시작한 뒤에만 닫힌다.
    created.base.on("close", (event) => {
      if (!quitPreparation) {
        event.preventDefault();
        created.hide();
        try {
          options.onMainWindowHiddenByClose?.();
        } catch {
          // 부가 창 진입 실패가 메인 창 숨김을 방해하지 않게 한다.
        }
      }
    });
  };

  const ensureWindow = (): Promise<DesktopShellWindow> => {
    if (window && !window.isDestroyed()) return Promise.resolve(window);
    if (!windowCreation) {
      windowCreation = createWindow().then((created) => {
        attachWindow(created);
        return created;
      }).finally(() => { windowCreation = null; });
    }
    return windowCreation;
  };
  const show = async (): Promise<DesktopShellWindow> => {
    if (window && !window.isDestroyed()) {
      revealWindow(window);
      return window;
    }
    const activeWindow = await ensureWindow();
    revealWindow(activeWindow);
    return activeWindow;
  };
  const prepareToQuit = (): Promise<void> => {
    if (!quitPreparation) {
      try {
        options.onBeforeQuit?.();
      } catch {
        // 부가 창 정리 실패가 종료 준비를 가로막지 않게 한다.
      }
      const stop = async () => stopSidecar();
      quitPreparation = stop().catch(async (error: unknown) => {
        // 정지·복구가 겹치지 않도록 복원까지 같은 종료 준비를 공유한다.
        try { await options.onQuitPreparationFailed?.(); }
        catch { /* 복원 실패는 원래 종료 오류를 가리지 않는다. */ }
        quitPreparation = null;
        throw error;
      });
    }
    return quitPreparation;
  };
  const quit = async (): Promise<void> => {
    await prepareToQuit();
    app.quit();
  };
  const isQuitting = (): boolean => quitPreparation !== null;
  const start = async (): Promise<void> => {
    app.on("activate", () => { void show(); });
    app.on("second-instance", () => { void show(); });
    app.on("window-all-closed", () => {
      if ((process.platform === "darwin" || options.shouldKeepAliveOnWindowAllClosed?.() === true) && !quitPreparation) {
        return;
      }
      app.quit();
    });
    app.on("before-quit", (event) => {
      if (quitPreparation) return;
      event.preventDefault();
      void prepareToQuit().then(() => app.quit()).catch(() => undefined);
    });
    await ensureWindow();
  };
  return { attachWindow, start, show, prepareToQuit, quit, isQuitting };
}

function revealWindow(window: DesktopShellWindow): void {
  if (window.isMinimized?.()) window.restore();
  window.show();
  window.focus();
}
