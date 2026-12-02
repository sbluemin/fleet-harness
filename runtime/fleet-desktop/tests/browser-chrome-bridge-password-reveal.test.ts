import { describe, expect, it, vi } from "vitest";

import type { ChromeSurfaceRef } from "../bridge/chrome.js";
import type { PasswordPrompt } from "../src/browser-password-page.js";
import {
  PASSWORD_REVEAL_ORIGIN,
  PASSWORD_REVEAL_PARTITION,
  PASSWORD_REVEAL_SCHEME,
  PASSWORD_REVEAL_WEB_PREFERENCES,
  buildPasswordRevealDocument,
  computePasswordRevealDipBounds,
  createLockedPasswordRevealViewFactory,
  createPasswordRevealController,
  createPasswordRevealDocumentStore,
  escapePasswordRevealHtml,
  isBlockedRevealShortcut,
  redactUrlForLog,
  type ElectronLikeInputEvent,
  type ElectronLikeWebContentsView,
  type PasswordRevealDipBounds,
  type PasswordRevealOverlayMount,
  type PasswordRevealProtocolSession,
  type PasswordRevealViewHandle,
} from "../src/browser-chrome-bridge/index.js";

function createFakeView(): PasswordRevealViewHandle & {
  readonly loadedUrls: string[];
  readonly boundsHistory: PasswordRevealDipBounds[];
  readonly zoomHistory: number[];
  clearHistoryCalls: number;
  closed: boolean;
} {
  let destroyed = false;
  const loadedUrls: string[] = [];
  const boundsHistory: PasswordRevealDipBounds[] = [];
  const zoomHistory: number[] = [];
  const handle: PasswordRevealViewHandle & {
    readonly loadedUrls: string[];
    readonly boundsHistory: PasswordRevealDipBounds[];
    readonly zoomHistory: number[];
    clearHistoryCalls: number;
    closed: boolean;
  } = {
    loadedUrls,
    boundsHistory,
    zoomHistory,
    clearHistoryCalls: 0,
    closed: false,
    loadUrl(url: string) {
      loadedUrls.push(url);
    },
    clearHistory() {
      handle.clearHistoryCalls += 1;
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

describe("isolated password reveal overlay controller (Option B: one-time isolated body, selectable & copyable)", () => {
  it("builds HTML-escaped selectable body text under strict SHA-256 script-free CSP", () => {
    const hostilePassword = `"><script>alert('xss')</script>&'\\비밀\u0000`;
    const escaped = escapePasswordRevealHtml(hostilePassword);
    expect(escaped).toBe("&quot;&gt;&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;&amp;&#39;\\비밀\uFFFD");

    const doc = buildPasswordRevealDocument(hostilePassword, {
      scheme: "dark",
      foreground: "red; background: url(https://evil.example/leak)",
      background: "#112233",
      fontSizePx: 13,
    });
    expect(doc.csp).toContain("default-src 'none'");
    expect(doc.csp).toContain("script-src 'none'");
    expect(doc.csp).toContain(`style-src 'sha256-${doc.cssHash}'`);
    expect(doc.csp).not.toContain("unsafe-inline");
    expect(doc.css).toContain("background:#112233");
    expect(doc.css).toContain("color:#f5f5f7");
    expect(doc.css).not.toContain("https://evil.example");
    // Only `.pw` text is selectable; body remains user-select: none.
    expect(doc.css).toMatch(/html,body\{[^}]*user-select:none/);
    expect(doc.css).toMatch(/\.pw\{[^}]*user-select:text/);
    expect(doc.html).toContain(`<span class="pw">${escaped}</span>`);
    expect(doc.html).not.toContain("<script>");
  });

  it("serves one-time secret document once with no-store, returns 404 on replay/reload, and isolates protocol to one session", async () => {
    const store = createPasswordRevealDocumentStore();
    const secret = "OneTime-S3cr3t!#42";
    const issued = store.issue(secret);

    // Unguessable 256-bit hex path; zero plaintext in URL.
    expect(issued.url).toBe(`${PASSWORD_REVEAL_ORIGIN}/${issued.token}`);
    expect(issued.token).toMatch(/^[a-f0-9]{64}$/u);
    expect(issued.url).not.toContain("OneTime");
    expect(issued.url).not.toContain("S3cr3t");
    expect(store.pendingCount()).toBe(1);
    expect(store.isActiveTokenUrl(issued.url)).toBe(true);

    // Attach strictly to isolatedSession; anotherSession has NO handler for PASSWORD_REVEAL_SCHEME.
    const isolatedHandlers = new Map<string, (req: Request) => Response | Promise<Response>>();
    const isolatedSession: PasswordRevealProtocolSession = {
      protocol: {
        handle(scheme, handler) { isolatedHandlers.set(scheme, handler); },
        unhandle(scheme) { isolatedHandlers.delete(scheme); },
      },
    };
    const otherSessionHandlers = new Map<string, (req: Request) => Response | Promise<Response>>();
    const detach = store.attachToSession(isolatedSession);

    expect(isolatedHandlers.has(PASSWORD_REVEAL_SCHEME)).toBe(true);
    expect(otherSessionHandlers.has(PASSWORD_REVEAL_SCHEME)).toBe(false);

    // Non-GET rejected with 405 and does not consume token.
    const postRes = await isolatedHandlers.get(PASSWORD_REVEAL_SCHEME)!(new Request(issued.url, { method: "POST" }));
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get("cache-control")).toContain("no-store");
    expect(store.pendingCount()).toBe(1);

    // First GET serves 200 with no-store + strict CSP + escaped plaintext in response body, then deletes from memory.
    const firstRes = await isolatedHandlers.get(PASSWORD_REVEAL_SCHEME)!(new Request(issued.url, { method: "GET" }));
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(firstRes.headers.get("cache-control")).toContain("no-store");
    expect(firstRes.headers.get("pragma")).toBe("no-cache");
    expect(firstRes.headers.get("expires")).toBe("0");
    expect(firstRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(firstRes.headers.get("content-security-policy")).toContain("script-src 'none'");
    expect(await firstRes.text()).toContain(secret);
    expect(store.pendingCount()).toBe(0);
    expect(store.isActiveTokenUrl(issued.url)).toBe(false);

    // Second GET (reload / goBack / replay) returns 404 with empty body and no-store.
    const secondRes = await isolatedHandlers.get(PASSWORD_REVEAL_SCHEME)!(new Request(issued.url, { method: "GET" }));
    expect(secondRes.status).toBe(404);
    expect(secondRes.headers.get("cache-control")).toContain("no-store");
    expect(await secondRes.text()).toBe("");

    // Revoked unconsumed token also returns 404.
    const issued2 = store.issue("RevokedSecret");
    store.revoke(issued2.token);
    expect(store.pendingCount()).toBe(0);
    const revokedRes = await isolatedHandlers.get(PASSWORD_REVEAL_SCHEME)!(new Request(issued2.url, { method: "GET" }));
    expect(revokedRes.status).toBe(404);

    detach();
    expect(isolatedHandlers.has(PASSWORD_REVEAL_SCHEME)).toBe(false);
  });

  it("redacts one-time URLs from logs, enforces memory-only partition, blocks reload/history shortcuts, and locks down session", () => {
    const store = createPasswordRevealDocumentStore();
    const issued = store.issue("LogLeakCheckSecret!");

    expect(redactUrlForLog(issued.url)).toBe(`${PASSWORD_REVEAL_SCHEME}:<redacted>`);
    expect(redactUrlForLog(issued.url)).not.toContain(issued.token);
    const secretDataUrl = "data:text/html;charset=utf-8,S3cr3t-Plaintext!";
    expect(redactUrlForLog(secretDataUrl)).toBe(`data:${Buffer.byteLength(secretDataUrl, "utf8")}B`);
    expect(redactUrlForLog("https://user:pass@example.com/secret?token=abc#frag")).toBe("https://example.com");
    expect(redactUrlForLog("about:blank")).toBe("about:");

    // Partition must NEVER start with persist: (memory-only session).
    expect(PASSWORD_REVEAL_PARTITION.startsWith("persist:")).toBe(false);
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
    expect("preload" in (PASSWORD_REVEAL_WEB_PREFERENCES as unknown as Record<string, unknown>)).toBe(false);

    // Reload/history shortcuts are blocked; Copy (Cmd/Ctrl+C) and Select All (Cmd/Ctrl+A) remain allowed.
    expect(isBlockedRevealShortcut({ type: "keyDown", key: "r", meta: true })).toBe(true);
    expect(isBlockedRevealShortcut({ type: "keyDown", key: "F5" })).toBe(true);
    expect(isBlockedRevealShortcut({ type: "keyDown", key: "[", meta: true })).toBe(true);
    expect(isBlockedRevealShortcut({ type: "keyDown", key: "ArrowLeft", alt: true })).toBe(true);
    expect(isBlockedRevealShortcut({ type: "keyDown", key: "c", meta: true })).toBe(false);
    expect(isBlockedRevealShortcut({ type: "keyDown", key: "c", control: true })).toBe(false);
    expect(isBlockedRevealShortcut({ type: "keyDown", key: "a", meta: true })).toBe(false);

    const captured: {
      windowOpenHandler: (() => { action: "deny" }) | null;
      permReqHandler: ((wc: unknown, perm: string, cb: (allow: boolean) => void) => void) | null;
      permCheckHandler: (() => boolean) | null;
      beforeReqHandler: ((details: { url: string }, cb: (res: { cancel?: boolean }) => void) => void) | null;
      willNavigate: ((e: { preventDefault(): void }) => void) | null;
      beforeInput: ((e: { preventDefault(): void }, input: ElectronLikeInputEvent) => void) | null;
      didFinishLoad: (() => void) | null;
      didFailLoad: ((e: unknown, code: number, desc: string, url: string) => void) | null;
      protocolSchemes: string[];
    } = {
      windowOpenHandler: null,
      permReqHandler: null,
      permCheckHandler: null,
      beforeReqHandler: null,
      willNavigate: null,
      beforeInput: null,
      didFinishLoad: null,
      didFailLoad: null,
      protocolSchemes: [],
    };
    const clearHistorySpy = vi.fn();

    const fakeElectronView: ElectronLikeWebContentsView = {
      webContents: {
        setWindowOpenHandler(h) { captured.windowOpenHandler = h; },
        on(event: string, listener: (...args: never[]) => void) {
          if (event === "will-navigate") captured.willNavigate = listener as unknown as (e: { preventDefault(): void }) => void;
          if (event === "before-input-event") captured.beforeInput = listener as unknown as (e: { preventDefault(): void }, input: ElectronLikeInputEvent) => void;
          if (event === "did-finish-load") captured.didFinishLoad = listener as unknown as () => void;
          if (event === "did-fail-load") captured.didFailLoad = listener as unknown as (e: unknown, code: number, desc: string, url: string) => void;
        },
        loadURL: vi.fn(async () => undefined),
        navigationHistory: { clear: clearHistorySpy },
        setZoomFactor: vi.fn(),
        close: vi.fn(),
        isDestroyed: () => false,
        session: {
          protocol: {
            handle(scheme) { captured.protocolSchemes.push(scheme); },
          },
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

    const blockedLog: string[] = [];
    const loadFailLog: Array<{ readonly errorCode: number; readonly description: string; readonly url: string }> = [];
    const factory = createLockedPasswordRevealViewFactory(() => fakeElectronView, store, {
      onBlockedRequest: (u) => blockedLog.push(u),
      onLoadFailed: (info) => loadFailLog.push(info),
    });

    // Persistent partition must be refused outright.
    expect(() =>
      factory({ ...PASSWORD_REVEAL_WEB_PREFERENCES, partition: "persist:bad" }),
    ).toThrow("password_reveal_partition_must_be_memory_only");

    factory(PASSWORD_REVEAL_WEB_PREFERENCES);
    expect(captured.protocolSchemes).toEqual([PASSWORD_REVEAL_SCHEME]);
    expect(captured.windowOpenHandler?.()).toEqual({ action: "deny" });

    const navEvent = { preventDefault: vi.fn() };
    captured.willNavigate?.(navEvent);
    expect(navEvent.preventDefault).toHaveBeenCalledTimes(1);

    const reloadShortcut = { preventDefault: vi.fn() };
    captured.beforeInput?.(reloadShortcut, { type: "keyDown", key: "r", meta: true });
    expect(reloadShortcut.preventDefault).toHaveBeenCalledTimes(1);

    const copyShortcut = { preventDefault: vi.fn() };
    captured.beforeInput?.(copyShortcut, { type: "keyDown", key: "c", meta: true });
    expect(copyShortcut.preventDefault).toHaveBeenCalledTimes(0);

    // did-finish-load immediately clears navigation history.
    captured.didFinishLoad?.();
    expect(clearHistorySpy).toHaveBeenCalledTimes(1);

    const permCb = vi.fn();
    captured.permReqHandler?.({}, "clipboard-read", permCb);
    expect(permCb).toHaveBeenCalledWith(false);
    expect(captured.permCheckHandler?.()).toBe(false);

    // Own reveal origin and about:blank pass webRequest to the one-time protocol handler (200 once -> 404);
    // other reveal hosts and external URLs are cancelled at webRequest and redacted in diagnostics.
    const allowActive = vi.fn();
    captured.beforeReqHandler?.({ url: issued.url }, allowActive);
    expect(allowActive).toHaveBeenCalledWith({ cancel: false });

    // Consume token once -> replay reaches protocol handler and returns 404 with empty body + no-store.
    expect(store.handleRequest(new Request(issued.url)).status).toBe(200);
    expect(store.handleRequest(new Request(issued.url)).status).toBe(404);

    const blockOtherRevealHost = vi.fn();
    captured.beforeReqHandler?.({ url: `${PASSWORD_REVEAL_SCHEME}://other/${issued.token}` }, blockOtherRevealHost);
    expect(blockOtherRevealHost).toHaveBeenCalledWith({ cancel: true });

    const blockHttp = vi.fn();
    captured.beforeReqHandler?.({ url: "https://attacker.example/exfil?pw=1" }, blockHttp);
    expect(blockHttp).toHaveBeenCalledWith({ cancel: true });

    // Diagnostic callbacks never leak the one-time nonce path or plaintext.
    expect(blockedLog).toEqual([`${PASSWORD_REVEAL_SCHEME}:<redacted>`, "https://attacker.example"]);
    expect(JSON.stringify(blockedLog)).not.toContain(issued.token);
    expect(JSON.stringify(blockedLog)).not.toContain("LogLeakCheckSecret");

    captured.didFailLoad?.({}, -3, "ERR_ABORTED", issued.url);
    expect(loadFailLog).toEqual([
      { errorCode: -3, description: "ERR_ABORTED", url: `${PASSWORD_REVEAL_SCHEME}:<redacted>` },
    ]);
    expect(JSON.stringify(loadFailLog)).not.toContain(issued.token);
  });

  it("issues one-time URLs without plaintext, preserves selection on reposition, and destroys view + revokes tokens on hide", async () => {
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

    // 1. Show at CSS rect with 1.5x zoom -> loads one-time URL with ZERO plaintext in URL.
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
    const firstUrl = views[0]!.loadedUrls[0]!;
    expect(firstUrl.startsWith(`${PASSWORD_REVEAL_ORIGIN}/`)).toBe(true);
    expect(firstUrl).not.toContain("MySecretPassword!1");
    expect(mountCalls).toEqual([
      { op: "attach", windowId: "win-main", bounds: { x: 150, y: 300, width: 240, height: 30 } },
    ]);

    // Simulate isolated view fetching its one-time body -> 200 once, 404 on second read.
    const res1 = controller.store.handleRequest(new Request(firstUrl));
    expect(res1.status).toBe(200);
    expect(await res1.text()).toContain("MySecretPassword!1");
    expect(controller.store.handleRequest(new Request(firstUrl)).status).toBe(404);

    // 2. Repositioning updates bounds ONLY without reloading URL (preserves active drag-selection).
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

    // 3. Password change issues a fresh one-time URL; old token is revoked.
    const updatedPrompt: PasswordPrompt = { ...savePrompt, password: "UpdatedSecret!2" };
    expect(
      controller.update({
        surface,
        windowId: "win-main",
        promptId: "password-tab-1",
        rect: { x: 120, y: 210, width: 160, height: 20 },
        prompt: updatedPrompt,
        zoom: 1.5,
      }),
    ).toBe(true);
    expect(views[0]!.loadedUrls).toHaveLength(2);
    const secondUrl = views[0]!.loadedUrls[1]!;
    expect(secondUrl).not.toBe(firstUrl);
    expect(secondUrl).not.toContain("UpdatedSecret!2");

    // 4. Mismatched promptId revokes unconsumed token, clears history, wipes to about:blank, and destroys view!
    expect(
      controller.update({
        surface,
        windowId: "win-main",
        promptId: "password-tab-other",
        rect: { x: 100, y: 200, width: 160, height: 20 },
        prompt: updatedPrompt,
        zoom: 1.5,
      }),
    ).toBe(false);
    expect(controller.hasActive(surface)).toBe(false);
    expect(controller.store.pendingCount()).toBe(0);
    expect(controller.store.handleRequest(new Request(secondUrl)).status).toBe(404);
    expect(views[0]!.clearHistoryCalls).toBe(1);
    expect(views[0]!.loadedUrls.at(-1)).toBe("about:blank");
    expect(views[0]!.closed).toBe(true);
    expect(views[0]!.isDestroyed()).toBe(true);
    expect(mountCalls.at(-1)).toEqual({ op: "detach", windowId: "win-main" });

    // 5. syncPrompt(null) and disposeAll() tear down cleanly and leave 0 pending tokens.
    controller.update({
      surface,
      windowId: "win-main",
      promptId: "password-tab-1",
      rect: { x: 10, y: 20, width: 120, height: 20 },
      prompt: savePrompt,
      zoom: 1,
    });
    expect(controller.store.pendingCount()).toBe(1);
    controller.syncPrompt(surface, null);
    expect(controller.hasActive(surface)).toBe(false);
    expect(controller.store.pendingCount()).toBe(0);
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
