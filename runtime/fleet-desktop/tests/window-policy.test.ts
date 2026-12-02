import { describe, expect, it, vi } from "vitest";
import type { HandlerDetails, WindowOpenHandlerResponse } from "electron";

import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import { applyOwnScreenWindowPolicy, createSecureShellWindow, INITIAL_WINDOWS_TITLE_BAR_OVERLAY } from "../src/window-policy.js";

describe("secure window policy", () => {
  it("creates a BaseWindow shell with sandboxed Console view and no Node privilege", () => {
    const baseCtor = vi.fn(function BaseWindow(this: Record<string, unknown>) {
      this.getContentBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
      this.contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    });
    const viewCtor = vi.fn(function WebContentsView(this: Record<string, unknown>) {
      this.setBackgroundColor = vi.fn();
      this.setBounds = vi.fn();
      this.webContents = {};
    });
    const shell = createSecureShellWindow(baseCtor as never, viewCtor as never, { iconPath: "/assets/icon.png", platform: "darwin" });
    expect(baseCtor).toHaveBeenCalledWith({ show: false, title: "Fleet Console", icon: "/assets/icon.png", backgroundColor: "#121212", width: 1440, height: 900, minWidth: 900, minHeight: 560, titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 19 } });
    expect(viewCtor).toHaveBeenCalledWith({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false } });
    expect(shell.consoleView.setBackgroundColor).toHaveBeenCalledWith("#121212");
  });

  it("applies Windows title-bar overlay on the BaseWindow shell", () => {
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
    createSecureShellWindow(baseCtor as never, viewCtor as never, { iconPath: "/assets/icon.png", platform: "win32" });
    expect(baseCtor).toHaveBeenCalledWith({ show: false, title: "Fleet Console", icon: "/assets/icon.png", backgroundColor: "#121212", width: 1440, height: 900, minWidth: 900, minHeight: 560, titleBarStyle: "hidden", titleBarOverlay: INITIAL_WINDOWS_TITLE_BAR_OVERLAY });
    expect(viewCtor).toHaveBeenCalledWith({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false } });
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

    // 1. will-navigate permits only fleet-desktop://app URLs.
    const navigate = (url: string) => {
      const preventDefault = vi.fn();
      (listeners.get("will-navigate") as (event: { preventDefault(): void }, target: string) => void)({ preventDefault }, url);
      return preventDefault;
    };
    expect(navigate(`${DESKTOP_APP_ORIGIN}/index.html`)).not.toHaveBeenCalled();
    expect(navigate(`${DESKTOP_APP_ORIGIN}/objectives/123`)).not.toHaveBeenCalled();
    expect(navigate("http://127.0.0.1:4310/console/")).toHaveBeenCalledOnce();
    expect(navigate("https://evil.example/")).toHaveBeenCalledOnce();
    expect(navigate("file:///etc/passwd")).toHaveBeenCalledOnce();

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
  });
});
