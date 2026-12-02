import { describe, expect, it, vi } from "vitest";

import type { ChromeSurfaceRef } from "../bridge/chrome.js";
import type { PasswordPrompt } from "../src/browser-password-page.js";
import {
  PASSWORD_REVEAL_CSP,
  PASSWORD_REVEAL_PARTITION,
  PASSWORD_REVEAL_WEB_PREFERENCES,
  buildPasswordRevealDataUrl,
  buildPasswordRevealHtml,
  computePasswordRevealDipBounds,
  createLockedPasswordRevealViewFactory,
  createPasswordRevealController,
  type ElectronLikeWebContentsView,
  type PasswordRevealDipBounds,
  type PasswordRevealOverlayMount,
  type PasswordRevealViewHandle,
} from "../src/browser-chrome-bridge/index.js";

function createFakeView(): PasswordRevealViewHandle & {
  readonly loadedUrls: string[];
  readonly boundsHistory: PasswordRevealDipBounds[];
  readonly zoomHistory: number[];
  closed: boolean;
} {
  let destroyed = false;
  const loadedUrls: string[] = [];
  const boundsHistory: PasswordRevealDipBounds[] = [];
  const zoomHistory: number[] = [];
  const handle = {
    loadedUrls,
    boundsHistory,
    zoomHistory,
    closed: false,
    loadUrl(url: string) {
      loadedUrls.push(url);
    },
    setBounds(bounds: PasswordRevealDipBounds) {
      boundsHistory.push(bounds);
    },
    setZoomFactor(z: number) {
      zoomHistory.push(z);
    },
    close() {
      destroyed = true;
      handle.closed = true;
    },
    isDestroyed() {
      return destroyed;
    },
  };
  return handle;
}

describe("isolated password reveal overlay controller", () => {
  it("builds a scriptless, CSP-locked HTML document with HTML-escaped plaintext and CSS-injection defense", () => {
    const hostilePassword = `</style><script>alert("xss")</script><img src=x onerror='pwn()'>&`;
    const html = buildPasswordRevealHtml(hostilePassword, {
      scheme: "dark",
      foreground: "red; background: url(https://evil.example/leak)",
      background: "#112233",
    });

    expect(html).toContain(`content="${PASSWORD_REVEAL_CSP}"`);
    expect(html).toContain("script-src 'none'");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<(?:script|img|iframe|object|embed|svg|link|form|input|button|a)\b/iu);
    expect(html.replace(/<span class="pw">[\s\S]*?<\/span>/u, "")).not.toMatch(/\son[a-z]+\s*=/iu);
    expect(html).not.toContain("https://evil.example");
    // Hostile password is present strictly as escaped text inside .pw span.
    expect(html).toContain(
      `&lt;/style&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&lt;img src=x onerror=&#39;pwn()&#39;&gt;&amp;`,
    );
    // Valid hex background passes; hostile foreground falls back cleanly.
    expect(html).toContain("background:#112233");
    expect(html).toContain("color:#f5f5f7");

    const dataUrl = buildPasswordRevealDataUrl(hostilePassword);
    expect(dataUrl.startsWith("data:text/html;charset=utf-8,")).toBe(true);
  });

  it("enforces sandboxed, JS-disabled, memory-only webPreferences and session lockdown", () => {
    expect(PASSWORD_REVEAL_WEB_PREFERENCES).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      javascript: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
      partition: PASSWORD_REVEAL_PARTITION,
    });
    expect(PASSWORD_REVEAL_PARTITION.startsWith("persist:")).toBe(false);
    expect("preload" in (PASSWORD_REVEAL_WEB_PREFERENCES as unknown as Record<string, unknown>)).toBe(false);

    const captured: {
      windowOpenHandler: (() => { action: "deny" }) | null;
      permReqHandler: ((wc: unknown, perm: string, cb: (allow: boolean) => void) => void) | null;
      permCheckHandler: (() => boolean) | null;
      beforeReqHandler: ((details: { url: string }, cb: (res: { cancel?: boolean }) => void) => void) | null;
    } = {
      windowOpenHandler: null,
      permReqHandler: null,
      permCheckHandler: null,
      beforeReqHandler: null,
    };
    const listeners = new Map<string, (e: { preventDefault(): void }) => void>();

    const fakeElectronView: ElectronLikeWebContentsView = {
      webContents: {
        setWindowOpenHandler(h) { captured.windowOpenHandler = h; },
        on(event, listener) { listeners.set(event, listener); },
        loadURL: vi.fn(async () => undefined),
        setZoomFactor: vi.fn(),
        close: vi.fn(),
        isDestroyed: () => false,
        session: {
          setPermissionRequestHandler(h) { captured.permReqHandler = h; },
          setPermissionCheckHandler(h) { captured.permCheckHandler = h; },
          webRequest: {
            onBeforeRequest(_filter, listener) { captured.beforeReqHandler = listener; },
          },
        },
      },
      setBounds: vi.fn(),
      setBackgroundColor: vi.fn(),
    };

    const factory = createLockedPasswordRevealViewFactory(() => fakeElectronView);
    factory(PASSWORD_REVEAL_WEB_PREFERENCES);

    expect(captured.windowOpenHandler?.()).toEqual({ action: "deny" });
    const navEvent = { preventDefault: vi.fn() };
    listeners.get("will-navigate")?.(navEvent);
    expect(navEvent.preventDefault).toHaveBeenCalledTimes(1);

    const permCb = vi.fn();
    captured.permReqHandler?.({}, "clipboard-read", permCb);
    expect(permCb).toHaveBeenCalledWith(false);
    expect(captured.permCheckHandler?.()).toBe(false);

    const allowData = vi.fn();
    captured.beforeReqHandler?.({ url: "data:text/html;charset=utf-8,hello" }, allowData);
    expect(allowData).toHaveBeenCalledWith({ cancel: false });

    const blockHttp = vi.fn();
    captured.beforeReqHandler?.({ url: "https://attacker.example/exfil" }, blockHttp);
    expect(blockHttp).toHaveBeenCalledWith({ cancel: true });
  });

  it("manages attach, flicker-free bounds updates, prompt mismatch refusal, and memory wipe on hide", () => {
    const views: ReturnType<typeof createFakeView>[] = [];
    const mountCalls: Array<{ readonly op: string; readonly windowId: string; readonly bounds?: PasswordRevealDipBounds }> = [];
    const mount: PasswordRevealOverlayMount = {
      attach(windowId, _view, bounds) { mountCalls.push({ op: "attach", windowId, bounds }); },
      updateBounds(windowId, _view, bounds) { mountCalls.push({ op: "updateBounds", windowId, bounds }); },
      detach(windowId) { mountCalls.push({ op: "detach", windowId }); },
    };

    const controller = createPasswordRevealController({
      createView: () => {
        const v = createFakeView();
        views.push(v);
        return v;
      },
      mount,
    });

    const surface: ChromeSurfaceRef = { connectionId: "home", surfaceId: "s-1" };
    const savePrompt: PasswordPrompt = {
      kind: "save-prompt",
      viewId: "tab-1",
      origin: "https://login.example.org",
      username: "alice",
      password: "MySecretPassword!1",
      mode: "save",
    };

    // Show at CSS rect with 1.5x zoom -> attaches at DIP bounds.
    expect(
      controller.update({
        surface,
        windowId: "win-main",
        promptId: "password-tab-1",
        rect: { x: 100, y: 200, width: 160, height: 20 },
        prompt: savePrompt,
        zoom: 1.5,
      }),
    ).toBe(true);
    expect(controller.hasActive(surface)).toBe(true);
    expect(views).toHaveLength(1);
    expect(views[0]!.loadedUrls).toHaveLength(1);
    expect(decodeURIComponent(views[0]!.loadedUrls[0]!)).toContain("MySecretPassword!1");
    expect(mountCalls).toEqual([
      { op: "attach", windowId: "win-main", bounds: { x: 150, y: 300, width: 240, height: 30 } },
    ]);

    // Repositioning updates bounds without reloading the data URL (zero flicker).
    expect(
      controller.update({
        surface,
        windowId: "win-main",
        promptId: "password-tab-1",
        rect: { x: 120, y: 210, width: 160, height: 20 },
        prompt: savePrompt,
        zoom: 1.5,
      }),
    ).toBe(true);
    expect(views[0]!.loadedUrls).toHaveLength(1);
    expect(mountCalls[1]).toEqual({
      op: "updateBounds",
      windowId: "win-main",
      bounds: { x: 180, y: 315, width: 240, height: 30 },
    });

    // Mismatched promptId refuses and tears down active view (wiping to about:blank before close).
    expect(
      controller.update({
        surface,
        windowId: "win-main",
        promptId: "password-tab-other",
        rect: { x: 100, y: 200, width: 160, height: 20 },
        prompt: savePrompt,
        zoom: 1.5,
      }),
    ).toBe(false);
    expect(controller.hasActive(surface)).toBe(false);
    expect(views[0]!.loadedUrls.at(-1)).toBe("about:blank");
    expect(views[0]!.closed).toBe(true);
    expect(mountCalls.at(-1)).toEqual({ op: "detach", windowId: "win-main" });

    // Re-open then clear via syncPrompt(null).
    expect(
      controller.update({
        surface,
        windowId: "win-main",
        promptId: "password-tab-1",
        rect: { x: 10, y: 20, width: 120, height: 20 },
        prompt: savePrompt,
        zoom: 1,
      }),
    ).toBe(true);
    expect(views).toHaveLength(2);
    controller.syncPrompt(surface, null);
    expect(controller.hasActive(surface)).toBe(false);
    expect(views[1]!.closed).toBe(true);

    // Clamping keeps DIP bounds strictly inside viewport bounds.
    expect(
      computePasswordRevealDipBounds(
        { x: 950, y: 780, width: 200, height: 40 },
        1,
        { x: 0, y: 0, width: 1000, height: 800 },
      ),
    ).toEqual({ x: 950, y: 780, width: 50, height: 20 });
  });
});
