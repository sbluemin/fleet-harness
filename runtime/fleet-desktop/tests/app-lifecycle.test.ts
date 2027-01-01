import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";

import { createDesktopLifecycle } from "../src/app-lifecycle.js";
import { installApplicationMenu } from "../src/menu.js";
import { createQuitFarewell } from "../src/quit-farewell.js";

describe("desktop lifecycle", () => {
  it("focuses the existing window for a second launch and only stops on explicit quit", async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const app = { on: vi.fn((event: string, listener: (...args: unknown[]) => void) => listeners.set(event, listener)), quit: vi.fn() };
    const window = { base: { on: vi.fn() }, isDestroyed: () => false, show: vi.fn(), focus: vi.fn() };
    const stop = vi.fn(async () => undefined);
    const lifecycle = createDesktopLifecycle(app as never, async () => window as never, stop);

    await lifecycle.start();
    listeners.get("second-instance")?.();

    expect(window.show).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    await lifecycle.quit();
    expect(stop).toHaveBeenCalledOnce();
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it("attaches the non-macOS close guard before procurement resolves", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      let close: ((event: { preventDefault(): void }) => void) | undefined;
      const window = { base: { on: vi.fn((_event: string, listener: typeof close) => { close = listener; }) }, isDestroyed: () => false, show: vi.fn(), focus: vi.fn(), hide: vi.fn() };
      const lifecycle = createDesktopLifecycle({ on: vi.fn(), quit: vi.fn() } as never, async () => new Promise(() => undefined) as never, async () => undefined);
      lifecycle.attachWindow(window as never);
      const event = { preventDefault: vi.fn() };
      close?.(event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(window.hide).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    }
  });

  it("allows close through once quit preparation has started", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      let close: ((event: { preventDefault(): void }) => void) | undefined;
      let finishStop: (() => void) | undefined;
      const window = { base: { on: vi.fn((_event: string, listener: typeof close) => { close = listener; }) }, isDestroyed: () => false, show: vi.fn(), focus: vi.fn(), hide: vi.fn() };
      const lifecycle = createDesktopLifecycle({ on: vi.fn(), quit: vi.fn() } as never, async () => window as never, () => new Promise<void>((resolve) => { finishStop = resolve; }));
      lifecycle.attachWindow(window as never);
      const preparation = lifecycle.prepareToQuit();
      const event = { preventDefault: vi.fn() };
      close?.(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(window.hide).not.toHaveBeenCalled();
      finishStop?.();
      await preparation;
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    }
  });

  it("hides a macOS window on close and lets it close once quit preparation has started", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    try {
      let close: ((event: { preventDefault(): void }) => void) | undefined;
      let finishStop: (() => void) | undefined;
      const window = { base: { on: vi.fn((_event: string, listener: typeof close) => { close = listener; }) }, isDestroyed: () => false, show: vi.fn(), focus: vi.fn(), hide: vi.fn() };
      const lifecycle = createDesktopLifecycle({ on: vi.fn(), quit: vi.fn() } as never, async () => window as never, () => new Promise<void>((resolve) => { finishStop = resolve; }));
      lifecycle.attachWindow(window as never);
      const hidden = { preventDefault: vi.fn() };
      close?.(hidden);
      expect(hidden.preventDefault).toHaveBeenCalledOnce();
      expect(window.hide).toHaveBeenCalledOnce();
      const preparation = lifecycle.prepareToQuit();
      const quitting = { preventDefault: vi.fn() };
      close?.(quitting);
      expect(quitting.preventDefault).not.toHaveBeenCalled();
      expect(window.hide).toHaveBeenCalledOnce();
      finishStop?.();
      await preparation;
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    }
  });

  it("never lets the quit farewell hold up quit or outlive a failed quit", async () => {
    const shell = {
      isDestroyed: () => false,
      isVisible: () => true,
      base: { on: vi.fn(), off: vi.fn(), isMinimized: () => false, setOpacity: vi.fn() },
      stack: { layoutConsole: () => ({ x: 0, y: 0, width: 900, height: 600 }), presentVeil: vi.fn(), removeVeil: vi.fn() },
      consoleContents: { getZoomFactor: () => 1 },
      show: vi.fn(), focus: vi.fn(),
    };
    const never = () => new Promise<never>(() => undefined);
    const lifecycleWith = (farewell: { loadFile: () => Promise<void>; push: (phase: string) => Promise<void> }, stop: () => Promise<void>) => {
      const app = { on: vi.fn(), quit: vi.fn() };
      const view = { setBounds: vi.fn(), webContents: { loadFile: farewell.loadFile, setZoomFactor: vi.fn(), executeJavaScript: vi.fn(async () => false), close: vi.fn() } };
      const run = createQuitFarewell({
        shell: () => shell as never,
        createView: () => view as never,
        entryPagePath: "/entry/index.html",
        snapshot: (phase) => ({ platform: "darwin", lang: "en", dev: false, tagline: "", tone: "busy", title: "Quitting Fleet…", versions: "", farewell: phase }),
        pushEntry: async (_contents, snapshot) => farewell.push(snapshot.farewell ?? ""),
        // 실제 시간 순서만 남기고 줄인다 — 띄우기 제한(600ms)이 판을 얹는 짧은 대기들보다 늦게 끝난다.
        sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms >= 600 ? 5 : 0)),
      }).run;
      return { app, view, lifecycle: createDesktopLifecycle(app as never, async () => shell as never, () => run(stop)) };
    };

    // 판이 끝내 뜨지 않아도 Console은 멈추고 앱은 종료된다.
    const stuck = lifecycleWith({ loadFile: never, push: async () => undefined }, vi.fn(async () => undefined));
    await stuck.lifecycle.quit();
    expect(stuck.app.quit).toHaveBeenCalledOnce();

    // 판을 얹은 뒤 전환이 멈춘 채 정지가 실패해도, 판은 걷히고 Console이 다시 보인다.
    const failed = lifecycleWith({ loadFile: async () => undefined, push: (phase) => phase === "shown" ? never() : Promise.resolve() }, async () => { throw new Error("console_lock_process_unhealthy"); });
    await expect(failed.lifecycle.prepareToQuit()).rejects.toThrow("console_lock_process_unhealthy");
    expect(shell.stack.presentVeil).toHaveBeenCalledWith(failed.view);
    expect(shell.stack.removeVeil).toHaveBeenCalledWith(failed.view);
    expect(failed.app.quit).not.toHaveBeenCalled();
  });

  it("keeps non-macOS window-all-closed default quit when companion is off, keeps alive when enabled, and tears down on quit/update", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const app = { on: vi.fn((event: string, listener: (...args: unknown[]) => void) => listeners.set(event, listener)), quit: vi.fn() };
      const window = { base: { on: vi.fn() }, isDestroyed: () => false, show: vi.fn(), focus: vi.fn(), hide: vi.fn() };
      let companionEnabled = false;
      const onBeforeQuit = vi.fn();
      const onQuitPreparationFailed = vi.fn();
      let failNextStop = false;
      const lifecycle = createDesktopLifecycle(
        app as never,
        async () => window as never,
        async () => {
          if (failNextStop) {
            failNextStop = false;
            throw new Error("stop_failed");
          }
        },
        {
          shouldKeepAliveOnWindowAllClosed: () => companionEnabled,
          onBeforeQuit,
          onQuitPreparationFailed,
        },
      );

      await lifecycle.start();

      // Default off: existing Windows window-all-closed quits immediately.
      listeners.get("window-all-closed")?.();
      expect(app.quit).toHaveBeenCalledTimes(1);

      // Companion enabled: window-all-closed does not quit while not quitting.
      companionEnabled = true;
      listeners.get("window-all-closed")?.();
      expect(app.quit).toHaveBeenCalledTimes(1);
      expect(lifecycle.isQuitting()).toBe(false);

      // Failed quit preparation invokes recovery callback and leaves quitting=false.
      failNextStop = true;
      await expect(lifecycle.prepareToQuit()).rejects.toThrow("stop_failed");
      expect(onBeforeQuit).toHaveBeenCalledTimes(1);
      expect(onQuitPreparationFailed).toHaveBeenCalledTimes(1);
      expect(lifecycle.isQuitting()).toBe(false);

      // Explicit quit / update restart tears down companion first and lets window-all-closed quit.
      await lifecycle.quit();
      expect(onBeforeQuit).toHaveBeenCalledTimes(2);
      expect(lifecycle.isQuitting()).toBe(true);
      expect(app.quit).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    }
  });

  it("installs standard OS role:close window shortcuts on macOS and hidden-menubar Windows without gating on consoleReady", () => {
    const actions = {
      show: vi.fn(),
      quit: vi.fn(),
      diagnostics: vi.fn(),
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      actualSize: vi.fn(),
      reloadConsole: vi.fn(),
      consoleReady: () => false,
      updates: { enabled: () => false, stage: () => "idle" as const, version: () => null, check: vi.fn(), download: vi.fn(), restart: vi.fn() },
    };

    let darwinTemplate: MenuItemConstructorOptions[] = [];
    const darwinMenu = {
      buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => {
        darwinTemplate = template;
        return { template };
      }),
      setApplicationMenu: vi.fn(),
    };
    installApplicationMenu(darwinMenu as never, { ...actions, getLocale: () => "ko" }, "darwin");
    const windowMenu = darwinTemplate.find((item) => item.role === "windowMenu");
    const windowSub = Array.isArray(windowMenu?.submenu) ? windowMenu.submenu : [];
    const darwinMinimize = windowSub.find((item) => item.role === "minimize");
    expect(darwinMinimize).toMatchObject({ label: "최소화", role: "minimize" });
    expect(darwinMinimize?.enabled).not.toBe(false);
    expect(darwinMinimize?.click).toBeUndefined();
    const darwinClose = windowSub.find((item) => item.role === "close");
    expect(darwinClose).toBeDefined();
    expect(darwinClose?.enabled).not.toBe(false);
    expect(darwinClose?.click).toBeUndefined();
    const appMenu = darwinTemplate.find((item) => item.role === "appMenu");
    const appSub = Array.isArray(appMenu?.submenu) ? appMenu.submenu : [];
    expect(appSub.find((item) => item.role === "hide")).toMatchObject({ label: "Fleet Console 가리기", role: "hide" });
    expect(appSub.find((item) => item.role === "hideOthers")).toMatchObject({ label: "기타 가리기", role: "hideOthers" });
    expect(appSub.find((item) => item.role === "unhide")).toMatchObject({ label: "모두 보기", role: "unhide" });
    expect(appSub.some((item) => item.role === "quit")).toBe(true);

    installApplicationMenu(darwinMenu as never, { ...actions, getLocale: () => "en" }, "darwin");
    const enWindowSub = Array.isArray(darwinTemplate.find((item) => item.role === "windowMenu")?.submenu)
      ? (darwinTemplate.find((item) => item.role === "windowMenu")!.submenu as MenuItemConstructorOptions[])
      : [];
    const enAppSub = Array.isArray(darwinTemplate.find((item) => item.role === "appMenu")?.submenu)
      ? (darwinTemplate.find((item) => item.role === "appMenu")!.submenu as MenuItemConstructorOptions[])
      : [];
    expect(enWindowSub.find((item) => item.role === "minimize")).toMatchObject({ label: "Minimize", role: "minimize" });
    expect(enAppSub.find((item) => item.role === "hide")).toMatchObject({ label: "Hide Fleet Console", role: "hide" });
    expect(enAppSub.find((item) => item.role === "hideOthers")).toMatchObject({ label: "Hide Others", role: "hideOthers" });
    expect(enAppSub.find((item) => item.role === "unhide")).toMatchObject({ label: "Show All", role: "unhide" });

    let winTemplate: MenuItemConstructorOptions[] = [];
    const winMenu = {
      buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => {
        winTemplate = template;
        return { template };
      }),
      setApplicationMenu: vi.fn(),
    };
    const winHost = { setMenu: vi.fn(), setMenuBarVisibility: vi.fn() };
    installApplicationMenu(winMenu as never, actions, "win32", winHost);
    const winSubmenu = Array.isArray(winTemplate[0]?.submenu) ? winTemplate[0].submenu : [];
    const winClose = winSubmenu.find((item) => item.role === "close");
    expect(winClose).toBeDefined();
    expect(winClose?.enabled).not.toBe(false);
    expect(winClose?.click).toBeUndefined();
    expect(winMenu.setApplicationMenu).toHaveBeenCalledOnce();
    expect(winHost.setMenu).toHaveBeenCalledOnce();
    expect(winHost.setMenuBarVisibility).toHaveBeenCalledWith(false);
  });
});
