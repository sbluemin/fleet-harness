import { describe, expect, it, vi } from "vitest";
import type { HandlerDetails, WindowOpenHandlerResponse } from "electron";

import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import {
  applyOwnScreenWindowPolicy,
  createConsoleWindow,
  createQuickPanel,
  browserWindowTitle,
  createSecureShellWindow,
  INITIAL_WINDOWS_TITLE_BAR_OVERLAY,
  installDetachedSessionPermissionHandlers,
  LIGHT_VEIL_SYMBOL_COLOR,
  resolveWindowsTitleBarOverlay,
  TRANSPARENT_TITLE_BAR_OVERLAY_COLOR,
} from "../src/window-policy.js";

describe("secure window policy", () => {
  it("opens the Console in an ordinary window with a sandboxed view, and quick input in a clear panel", () => {
    const baseCtor = vi.fn(function BaseWindow(this: Record<string, unknown>) {
      this.getContentBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
      this.contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    });
    const viewCtor = vi.fn(function WebContentsView(this: Record<string, unknown>) {
      this.setBackgroundColor = vi.fn();
      this.setBounds = vi.fn();
      this.webContents = {};
    });
    const session = {};
    const viewport = { addChildView: vi.fn(), setBounds: vi.fn() };
    const shell = createConsoleWindow(baseCtor as never, viewCtor as never, viewport as never, {
      iconPath: "/assets/icon.png",
      platform: "darwin",
      bounds: { x: 12, y: 28, width: 1100, height: 780 },
      screenSession: session as never,
      screenPreloadPath: "/preload.cjs",
    });
    // The OS draws the frame and its buttons, so it also moves, sizes and snaps this window.
    expect(baseCtor).toHaveBeenLastCalledWith(expect.objectContaining({ titleBarStyle: "hiddenInset", x: 12, width: 1100 }));
    for (const key of ["frame", "transparent", "type", "alwaysOnTop"]) expect(baseCtor).toHaveBeenLastCalledWith(expect.not.objectContaining({ [key]: expect.anything() }));
    createQuickPanel(baseCtor as never, { iconPath: "/assets/icon.png", platform: "darwin", bounds: { x: 0, y: 0, width: 1, height: 1 } });
    expect(baseCtor).toHaveBeenLastCalledWith(expect.objectContaining({ alwaysOnTop: true, frame: false, transparent: true, skipTaskbar: true }));
    expect(baseCtor).toHaveBeenLastCalledWith(expect.not.objectContaining({ type: expect.anything() }));
    createQuickPanel(baseCtor as never, { iconPath: "/assets/icon.png", platform: "darwin", bounds: { x: 0, y: 0, width: 1, height: 1 }, fullScreenPanel: true });
    expect(baseCtor).toHaveBeenLastCalledWith(expect.objectContaining({ alwaysOnTop: true, frame: false, transparent: true, skipTaskbar: true, type: "panel" }));
    expect(viewCtor).toHaveBeenCalledWith({ webPreferences: {
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      backgroundThrottling: true, session, preload: "/preload.cjs",
    } });
    expect(shell.consoleView.setBackgroundColor).toHaveBeenCalledWith("#00000000");
  });

  it("keeps the Windows title-bar overlay on the independent browser", () => {
    const baseCtor = vi.fn(function BaseWindow(this: Record<string, unknown>) {
      this.getContentBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
      this.contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
      this.hookWindowMessage = vi.fn();
    });
    const viewCtor = vi.fn(function WebContentsView(this: Record<string, unknown>) {
      this.setBackgroundColor = vi.fn();
      this.setBounds = vi.fn();
      this.webContents = {};
    });
    createSecureShellWindow(baseCtor as never, viewCtor as never, { iconPath: "/assets/icon.png", platform: "win32", title: browserWindowTitle("en", "build-box") });
    expect(INITIAL_WINDOWS_TITLE_BAR_OVERLAY.color).toBe(TRANSPARENT_TITLE_BAR_OVERLAY_COLOR);
    expect(baseCtor).toHaveBeenCalledWith({ show: false, title: "build-box · Fleet Browser", icon: "/assets/icon.png", backgroundColor: "#121212", width: 1440, height: 900, minWidth: 900, minHeight: 560, titleBarStyle: "hidden", titleBarOverlay: INITIAL_WINDOWS_TITLE_BAR_OVERLAY });
    expect(viewCtor).toHaveBeenCalledWith({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false } });

    // Transparent Windows caption overlay preserves live symbolColor/height and protects startup veil contrast until dismissed.
    expect(resolveWindowsTitleBarOverlay({ symbolColor: "#1c1c1c", height: 48 })).toEqual({
      color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR,
      symbolColor: "#1c1c1c",
      height: 48,
    });
    expect(resolveWindowsTitleBarOverlay({ symbolColor: "#1c1c1c", height: 52, startupVeil: { active: true } })).toEqual({
      color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR,
      symbolColor: INITIAL_WINDOWS_TITLE_BAR_OVERLAY.symbolColor,
      height: 52,
    });
    expect(resolveWindowsTitleBarOverlay({ symbolColor: "#f5f5f5", height: 52, startupVeil: { active: true, scheme: "light" } })).toEqual({
      color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR,
      symbolColor: LIGHT_VEIL_SYMBOL_COLOR,
      height: 52,
    });
  });

  it("confines own-screen navigation, popup window.open, and permissions strictly to fleet-desktop://app", () => {
    const listeners = new Map<string, (...args: never[]) => unknown>();
    const session = {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    };
    const contents = {
      on: vi.fn((name: string, listener: (...args: never[]) => unknown) => listeners.set(name, listener)),
      setWindowOpenHandler: vi.fn(),
      session,
    };
    let captureReserved = false;
    const denied: Array<readonly [string, string]> = [];
    const allowPopupWindowOpen = vi.fn((details: HandlerDetails): WindowOpenHandlerResponse | null =>
      details.url === `${DESKTOP_APP_ORIGIN}/popup.html?slot=primary` ? { action: "allow" } : null,
    );

    applyOwnScreenWindowPolicy(contents as never, {
      allowPopupWindowOpen,
      isCaptureReservationActive: () => captureReserved,
      onPermissionDenied: (permission, phase) => denied.push([permission, phase]),
    });

    // 1. will-navigate, will-frame-navigate (incl. subframes), and will-redirect permit only app document paths.
    const navigate = (url: string) => {
      const preventDefault = vi.fn();
      (listeners.get("will-navigate") as (event: { preventDefault(): void }, target: string) => void)({ preventDefault }, url);
      return preventDefault;
    };
    const frameNavigate = (url: string, isMainFrame = true) => {
      const preventDefault = vi.fn();
      (listeners.get("will-frame-navigate") as (details: { preventDefault(): void; url: string; isMainFrame: boolean }) => void)({
        preventDefault,
        url,
        isMainFrame,
      });
      return preventDefault;
    };
    const redirect = (url: string, isMainFrame = true) => {
      const preventDefault = vi.fn();
      (listeners.get("will-redirect") as (event: { preventDefault(): void }, target: string, isInPlace: boolean, main: boolean) => void)(
        { preventDefault },
        url,
        false,
        isMainFrame,
      );
      return preventDefault;
    };
    expect(navigate(`${DESKTOP_APP_ORIGIN}/`)).not.toHaveBeenCalled();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/index.html`)).not.toHaveBeenCalled();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/objectives/123`)).not.toHaveBeenCalled();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/settings`)).not.toHaveBeenCalled();
    // Main window policy rejects cross-role documents (/browser-window.html, /popup.html)
    expect(navigate(`${DESKTOP_APP_ORIGIN}/popup.html?slot=primary`)).toHaveBeenCalledOnce();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/browser-window.html`)).toHaveBeenCalledOnce();
    expect(frameNavigate(`${DESKTOP_APP_ORIGIN}/browser-window.html`, true)).toHaveBeenCalledOnce();
    expect(redirect(`${DESKTOP_APP_ORIGIN}/popup.html?slot=primary`, true)).toHaveBeenCalledOnce();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil`)).toHaveBeenCalledOnce();
    // Document navigation to a shared-file download URL (without <a download>) MUST remain blocked.
    const sharedDownloadUrl = `${DESKTOP_APP_ORIGIN}/s/home/api/v1/objectives/shared/file?objectiveId=o1&path=report.txt&download=1`;
    expect(navigate(sharedDownloadUrl)).toHaveBeenCalledOnce();
    expect(frameNavigate(sharedDownloadUrl, true)).toHaveBeenCalledOnce();
    expect(redirect(sharedDownloadUrl, true)).toHaveBeenCalledOnce();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/chrome-frames/home/global?tabId=t1&ticket=a`)).toHaveBeenCalledOnce();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/assets/index.js`)).toHaveBeenCalledOnce();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/unknown`)).toHaveBeenCalledOnce();
    expect(navigate("http://127.0.0.1:4310/console/")).toHaveBeenCalledOnce();
    expect(navigate("https://evil.example/")).toHaveBeenCalledOnce();
    expect(navigate("file:///etc/passwd")).toHaveBeenCalledOnce();

    expect(frameNavigate(`${DESKTOP_APP_ORIGIN}/index.html`, true)).not.toHaveBeenCalled();
    expect(frameNavigate(`${DESKTOP_APP_ORIGIN}/index.html`, false)).toHaveBeenCalledOnce();
    expect(frameNavigate(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/html`, true)).toHaveBeenCalledOnce();
    expect(frameNavigate(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/html`, false)).toHaveBeenCalledOnce();
    expect(frameNavigate(`${DESKTOP_APP_ORIGIN}/chrome-frames/conn-1/s1?tabId=t1&ticket=x`, true)).toHaveBeenCalledOnce();

    expect(redirect(`${DESKTOP_APP_ORIGIN}/objectives`, true)).not.toHaveBeenCalled();
    expect(redirect(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/html`, true)).toHaveBeenCalledOnce();
    expect(redirect(`${DESKTOP_APP_ORIGIN}/objectives`, false)).toHaveBeenCalledOnce();
    expect(redirect("https://evil.example/", true)).toHaveBeenCalledOnce();

    // 2. window.open denies everything except explicitly approved popup pool slots.
    const openHandler = contents.setWindowOpenHandler.mock.calls[0]![0] as (details: HandlerDetails) => WindowOpenHandlerResponse;
    expect(openHandler({ url: `${DESKTOP_APP_ORIGIN}/popup.html?slot=primary` } as HandlerDetails)).toEqual({ action: "allow" });
    expect(openHandler({ url: "https://example.com/" } as HandlerDetails)).toEqual({ action: "deny" });
    expect(openHandler({ url: "file:///tmp/secret" } as HandlerDetails)).toEqual({ action: "deny" });

    // 3. Permissions: clipboard-sanitized-write, mainFrame local-fonts, and reserved display-capture on app origin only.
    const check = session.setPermissionCheckHandler.mock.calls[0]![0] as (
      requestingContents: unknown,
      permission: string,
      requestingOrigin: string,
      details: { requestingUrl?: string; isMainFrame: boolean },
    ) => boolean;
    const request = session.setPermissionRequestHandler.mock.calls[0]![0] as (
      wc: unknown,
      permission: string,
      callback: (allowed: boolean) => void,
      details: { requestingUrl: string; isMainFrame: boolean; mediaTypes?: string[] },
    ) => void;

    const appUrl = `${DESKTOP_APP_ORIGIN}/index.html`;
    expect(check(contents, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: appUrl, isMainFrame: true })).toBe(true);
    expect(check(contents, "clipboard-read", DESKTOP_APP_ORIGIN, { requestingUrl: appUrl, isMainFrame: true })).toBe(false);
    expect(check(contents, "local-fonts", DESKTOP_APP_ORIGIN, { requestingUrl: appUrl, isMainFrame: true })).toBe(true);
    expect(check(contents, "local-fonts", DESKTOP_APP_ORIGIN, { requestingUrl: appUrl, isMainFrame: false })).toBe(false);
    expect(check(contents, "local-fonts", "https://evil.example", { requestingUrl: "https://evil.example/", isMainFrame: true })).toBe(false);
    expect(check(contents, "display-capture", DESKTOP_APP_ORIGIN, { requestingUrl: appUrl, isMainFrame: true })).toBe(false);

    captureReserved = true;
    expect(check(contents, "display-capture", DESKTOP_APP_ORIGIN, { requestingUrl: appUrl, isMainFrame: true })).toBe(true);
    expect(check({}, "display-capture", DESKTOP_APP_ORIGIN, { requestingUrl: appUrl, isMainFrame: true })).toBe(false);

    const callback = vi.fn();
    request(contents, "clipboard-sanitized-write", callback, { requestingUrl: appUrl, isMainFrame: true });
    expect(callback).toHaveBeenLastCalledWith(true);
    request(contents, "local-fonts", callback, { requestingUrl: appUrl, isMainFrame: true });
    expect(callback).toHaveBeenLastCalledWith(true);
    request(contents, "display-capture", callback, { requestingUrl: appUrl, isMainFrame: true });
    expect(callback).toHaveBeenLastCalledWith(true);
    request(contents, "geolocation", callback, { requestingUrl: appUrl, isMainFrame: true });
    expect(callback).toHaveBeenLastCalledWith(false);
    expect(denied).toContainEqual(["geolocation", "request"]);

    // 4. Detached window role allows /browser-window.html only and rejects main/popup/relay paths.
    const detachedListeners = new Map<string, (...args: never[]) => unknown>();
    const detachedContents = {
      on: vi.fn((name: string, listener: (...args: never[]) => unknown) => detachedListeners.set(name, listener)),
      setWindowOpenHandler: vi.fn(),
      session: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() },
    };
    applyOwnScreenWindowPolicy(detachedContents as never, { role: "detached" });
    const detachedNav = (url: string) => {
      const preventDefault = vi.fn();
      (detachedListeners.get("will-navigate") as (event: { preventDefault(): void }, target: string) => void)({ preventDefault }, url);
      return preventDefault;
    };
    expect(detachedNav(`${DESKTOP_APP_ORIGIN}/browser-window.html`)).not.toHaveBeenCalled();
    expect(detachedNav(`${DESKTOP_APP_ORIGIN}/index.html`)).toHaveBeenCalledOnce();
    expect(detachedNav(`${DESKTOP_APP_ORIGIN}/objectives`)).toHaveBeenCalledOnce();
    expect(detachedNav(`${DESKTOP_APP_ORIGIN}/popup.html?slot=primary`)).toHaveBeenCalledOnce();
    expect(detachedNav(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil`)).toHaveBeenCalledOnce();
  });

  it("tracks multiple active detached windows on a shared session without overwriting handlers or retaining closed ones", () => {
    const sharedSession = {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    };
    const active = new Set<unknown>();
    const denied: Array<readonly [string, string]> = [];
    installDetachedSessionPermissionHandlers(sharedSession as never, {
      isDetachedContents: (wc) => active.has(wc),
      onPermissionDenied: (permission, phase) => denied.push([permission, phase]),
    });

    const wc1 = { on: vi.fn(), setWindowOpenHandler: vi.fn(), session: sharedSession };
    const wc2 = { on: vi.fn(), setWindowOpenHandler: vi.fn(), session: sharedSession };
    active.add(wc1);
    active.add(wc2);
    applyOwnScreenWindowPolicy(wc1 as never, { role: "detached", installSessionPermissionHandlers: false });
    applyOwnScreenWindowPolicy(wc2 as never, { role: "detached", installSessionPermissionHandlers: false });

    // Session handlers were installed once, never overwritten per detached window.
    expect(sharedSession.setPermissionCheckHandler).toHaveBeenCalledTimes(1);
    expect(sharedSession.setPermissionRequestHandler).toHaveBeenCalledTimes(1);

    const check = sharedSession.setPermissionCheckHandler.mock.calls[0]![0] as (
      requestingContents: unknown,
      permission: string,
      requestingOrigin: string,
      details: { requestingUrl?: string; isMainFrame: boolean },
    ) => boolean;
    const request = sharedSession.setPermissionRequestHandler.mock.calls[0]![0] as (
      wc: unknown,
      permission: string,
      callback: (allowed: boolean) => void,
      details: { requestingUrl: string; isMainFrame: boolean },
    ) => void;

    const detachedUrl = `${DESKTOP_APP_ORIGIN}/browser-window.html`;
    expect(check(wc1, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: detachedUrl, isMainFrame: true })).toBe(true);
    expect(check(wc2, "local-fonts", DESKTOP_APP_ORIGIN, { requestingUrl: detachedUrl, isMainFrame: true })).toBe(true);

    // Removing wc1 immediately revokes its permissions while wc2 remains authorized.
    active.delete(wc1);
    expect(check(wc1, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: detachedUrl, isMainFrame: true })).toBe(false);
    expect(check(wc2, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: detachedUrl, isMainFrame: true })).toBe(true);

    const cb = vi.fn();
    request(wc1, "local-fonts", cb, { requestingUrl: detachedUrl, isMainFrame: true });
    expect(cb).toHaveBeenLastCalledWith(false);
    request(wc2, "local-fonts", cb, { requestingUrl: detachedUrl, isMainFrame: true });
    expect(cb).toHaveBeenLastCalledWith(true);
    expect(denied).toContainEqual(["local-fonts", "request"]);
  });
});
