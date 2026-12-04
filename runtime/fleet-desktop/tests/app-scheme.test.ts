import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PUBLIC_READ_ADDRESSES } from "@fleet-console/protocol/api/public-addresses";
import type { WebContents } from "electron";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ALLOWED_MAIN_SCREEN_SPA_ROUTES,
  DESKTOP_APP_CSP,
  DESKTOP_APP_ORIGIN,
  DESKTOP_APP_PRIVILEGED_SCHEME,
  DESKTOP_APP_SCHEME,
  DESKTOP_COMPANION_CHAT_URL,
  DESKTOP_COMPANION_OVERLAY_URL,
  DESKTOP_DETACHED_WINDOW_PARTITION,
  DESKTOP_SCREEN_ENTRY_URL,
  createDesktopAppProtocolHandler,
  createDetachedWindowAppProtocolHandler,
  installDetachedWindowRequestGate,
  installScreenSessionRequestGate,
  isAllowedDesktopDocumentUrl,
  isAllowedDesktopScreenUrl,
  isAllowedPublicReadRequest,
  isAllowedScreenRequestUrl,
  isDesktopAppOrigin,
  parseRelayPath,
  parseRelayRequestUrl,
  registerDesktopAppScheme,
  validateRelayContractPath,
  type ScreenRequestGateSession,
} from "../src/app-scheme.js";
import { DESKTOP_BROWSER_WINDOW_URL } from "../src/page-slot-controller.js";
import { applyOwnScreenWindowPolicy } from "../src/window-policy.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-scheme-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("fleet-desktop://app scheme & static handler", () => {
  it("registers the privileged scheme and enforces exact fleet-desktop://app origin", () => {
    const registerSchemesAsPrivileged = vi.fn();
    registerDesktopAppScheme({ registerSchemesAsPrivileged });
    expect(registerSchemesAsPrivileged).toHaveBeenCalledTimes(1);
    const registered = registerSchemesAsPrivileged.mock.calls[0]?.[0]?.[0];
    expect(registered).toEqual({
      scheme: DESKTOP_APP_SCHEME,
      privileges: DESKTOP_APP_PRIVILEGED_SCHEME.privileges,
    });
    expect(registered.privileges.standard).toBe(true);
    expect(registered.privileges.secure).toBe(true);
    expect(registered.privileges.supportFetchAPI).toBe(true);
    expect(registered.privileges.stream).toBe(true);
    expect("corsEnabled" in registered.privileges).toBe(false);

    expect(isDesktopAppOrigin("fleet-desktop://app")).toBe(true);
    expect(isDesktopAppOrigin("fleet-desktop://app/index.html")).toBe(true);
    expect(isDesktopAppOrigin("fleet-desktop://app/objectives")).toBe(true);
    expect(isDesktopAppOrigin("fleet-desktop://other/index.html")).toBe(false);
    expect(isDesktopAppOrigin("fleet-desktop://app:8080/index.html")).toBe(false);
    expect(isDesktopAppOrigin("http://127.0.0.1:4173/console/")).toBe(false);
    expect(isDesktopAppOrigin("file:///etc/passwd")).toBe(false);
    expect(isDesktopAppOrigin("not a url")).toBe(false);
  });

  it("serves contained dist/screen assets with CSP/nosniff, SPA fallback, and rejects traversal/symlinks", async () => {
    const root = makeTempDir();
    const screenDir = path.join(root, "screen");
    const outsideDir = path.join(root, "outside");
    fs.mkdirSync(path.join(screenDir, "assets"), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(screenDir, "index.html"), "<!doctype html><title>Screen</title>", "utf8");
    fs.writeFileSync(path.join(screenDir, "assets", "app.js"), "export const ok = 1;", "utf8");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret", "utf8");
    fs.symlinkSync(outsideDir, path.join(screenDir, "escape-link"), process.platform === "win32" ? "junction" : "dir");

    const handler = createDesktopAppProtocolHandler({ screenDistDir: screenDir });

    const htmlRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/index.html`));
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(htmlRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(htmlRes.headers.get("content-security-policy")).toBe(DESKTOP_APP_CSP);
    expect(DESKTOP_APP_CSP).toContain(`script-src ${DESKTOP_APP_ORIGIN}/assets/ ${DESKTOP_APP_ORIGIN}/theme-boot.js`);
    expect(DESKTOP_APP_CSP).toContain(`worker-src ${DESKTOP_APP_ORIGIN}/assets/ blob:`);
    expect(DESKTOP_APP_CSP).toContain(`style-src ${DESKTOP_APP_ORIGIN}/assets/ ${DESKTOP_APP_ORIGIN}/popup.css 'unsafe-inline'`);
    expect(DESKTOP_APP_CSP).toContain(`font-src ${DESKTOP_APP_ORIGIN}/assets/ data:`);
    expect(DESKTOP_APP_CSP).toContain("frame-src 'none'");
    expect(DESKTOP_APP_CSP).toContain("object-src 'none'");
    expect(DESKTOP_APP_CSP).toContain("form-action 'none'");
    expect(DESKTOP_APP_CSP).toContain("base-uri 'none'");
    expect(DESKTOP_APP_CSP).toContain(`connect-src 'self' ${PUBLIC_READ_ADDRESSES.join(" ")}`);
    expect(DESKTOP_APP_CSP).not.toMatch(/\bws:|wss:|img\.shields\.io/u);
    expect(await htmlRes.text()).toContain("Screen");

    const headRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/assets/app.js`, { method: "HEAD" }));
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await headRes.text()).toBe("");

    // SPA fallback: extensionless GET outside /s/ falls back to index.html; missing file with extension is 404.
    const spaRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/objectives`));
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain("Screen");
    const spaNestedRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/settings/general/`));
    expect(spaNestedRes.status).toBe(200);
    expect(await spaNestedRes.text()).toContain("Screen");

    const missingAssetRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/assets/missing.js`));
    expect(missingAssetRes.status).toBe(404);
    const dotfileRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/.env`));
    expect(dotfileRes.status).toBe(404);

    // Non-GET/HEAD on static paths rejected with 405.
    const postRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/index.html`, { method: "POST" }));
    expect(postRes.status).toBe(405);

    // Path traversal & symlink escape must return 403 and NEVER fall back to index.html.
    const symlinkRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/escape-link/secret.txt`));
    expect(symlinkRes.status).toBe(403);
    const backslashRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/..%5coutside/secret.txt`));
    expect(backslashRes.status).toBe(403);
    const encodedSlashTraversalRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/%2e%2e%2foutside/secret.txt`));
    expect(encodedSlashTraversalRes.status).toBe(403);
    const rawDotDotRes = await handler({ url: `${DESKTOP_APP_ORIGIN}/%2e%2e/outside/secret.txt`, method: "GET" } as Request);
    expect(rawDotDotRes.status).toBe(403);

    // Unregistered relay connection returns 404 when no relayHandler is wired.
    const relayRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/contract`));
    expect(relayRes.status).toBe(404);
  });
});

describe("relay path containment and /api/v1/join block", () => {
  it("accepts valid contract paths and preserves raw path and query verbatim", () => {
    expect(parseRelayRequestUrl(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/contract`)).toEqual({
      connectionId: "conn-1",
      contractPath: "/api/v1/contract",
      search: "",
    });
    expect(parseRelayRequestUrl(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/joiner?limit=20`)).toEqual({
      connectionId: "conn-1",
      contractPath: "/api/v1/joiner",
      search: "?limit=20",
    });
    expect(
      parseRelayRequestUrl(`${DESKTOP_APP_ORIGIN}/s/conn_1.a/api/v1/files/%ED%95%9C%EA%B8%80.txt?path=a%2Fb&raw=1`),
    ).toEqual({
      connectionId: "conn_1.a",
      contractPath: "/api/v1/files/%ED%95%9C%EA%B8%80.txt",
      search: "?path=a%2Fb&raw=1",
    });
    expect(parseRelayPath("/s/conn-1/api/v1/items/100%25", "?q=1")).toEqual({
      connectionId: "conn-1",
      contractPath: "/api/v1/items/100%25",
      search: "?q=1",
    });
    expect(validateRelayContractPath("/api/v1/events", "?since=1")).toEqual({
      contractPath: "/api/v1/events",
      search: "?since=1",
    });
  });

  it("rejects traversal, encoded slashes/backslashes, double encoding, empty segments, NUL/control, and /api/v1/join", async () => {
    const rejectedPaths = [
      "/s/conn-1/api/v1/%2e%2e/secret",
      "/s/conn-1/api/v1/.%2e/secret",
      "/s/conn-1/api/v1/%2E%2E/secret",
      "/s/conn-1/api/v1/..%2f..%2fetc",
      "/s/conn-1/api/v1/%5c..%5csecret",
      "/s/conn-1/api/v1//contract",
      "/s/conn-1/api/v1/a//b",
      "/s/conn-1/api/v1/../x",
      "/s/conn-1/api/v1/foo/../bar",
      "/s/conn-1/api/v1/x/..%2f..%2f..%2fetc",
      "/s/conn-1/api/v1%2f..",
      "/s/conn-1/api/v1/foo\\bar",
      "/s/conn-1/api/v1/foo%00bar",
      "/s/conn-1/api/v1/foo\u0000bar",
      "/s/conn-1/api/v1/foo%0abar",
      "/s/conn-1/api/v1/%ZZ/bar",
      "/s/conn-1/api/v1/%252e%252e/secret",
      "/s/conn-1/api/v1/..%252f..%252fetc",
      "/s/conn-1/api/v1/%255c..%255c",
      "/s/conn-1/api/v1/%2500",
      // Invalid connection IDs (colon breaks c:<id>: storage keys, dots risk traversal)
      "/s/conn:1/api/v1/contract",
      "/s/../api/v1/contract",
      "/s/./api/v1/contract",
      // /api/v1/join and /api/v1/join/... prefix blocked in every encoding / trailing slash / query form
      "/s/conn-1/api/v1/join",
      "/s/conn-1/api/v1/join/",
      "/s/conn-1/api/v1/join/sub",
      "/s/conn-1/api/v1/join/sub/deep",
      "/s/conn-1/api/v1/JOIN",
      "/s/conn-1/api/v1/JOIN/sub",
      "/s/conn-1/api/v1/%6aoin",
      "/s/conn-1/api/v1/%6aoin/sub",
      "/s/conn-1/api/v1/%6A%6f%69%6e",
      "/s/conn-1/api/v1/%256aoin",
      "/s/conn-1/api/v1/x/..%2fjoin",
    ];

    for (const rawPath of rejectedPaths) {
      expect(parseRelayPath(rawPath), rawPath).toBeNull();
      expect(parseRelayRequestUrl(`${DESKTOP_APP_ORIGIN}${rawPath}`), rawPath).toBeNull();
    }
    expect(parseRelayRequestUrl(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/join?x=1`)).toBeNull();
    expect(parseRelayRequestUrl(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/join/sub?x=1`)).toBeNull();
    expect(validateRelayContractPath("/api/v1/join", "?x=1")).toBeNull();
    expect(validateRelayContractPath("/api/v1/join/sub", "?x=1")).toBeNull();

    // Verify protocol handler refuses /api/v1/join and /api/v1/join/... regardless of HTTP method and delegates valid paths.
    const root = makeTempDir();
    const relayHandler = vi.fn(() => new Response("ok", { status: 200 }));
    const handler = createDesktopAppProtocolHandler({ screenDistDir: root, relayHandler });

    for (const method of ["GET", "POST", "PUT"]) {
      const blocked = await handler(new Request(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/join?x=1`, { method }));
      expect(blocked.status, method).toBe(404);
      const blockedPrefix = await handler(new Request(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/join/extra?x=1`, { method }));
      expect(blockedPrefix.status, `${method} prefix`).toBe(404);
    }
    expect(relayHandler).not.toHaveBeenCalled();

    const allowed = await handler(new Request(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/joiner?a=1`, { method: "POST" }));
    expect(allowed.status).toBe(200);
    expect(relayHandler).toHaveBeenCalledWith(expect.any(Request), {
      connectionId: "conn-1",
      contractPath: "/api/v1/joiner",
      search: "?a=1",
    });
  });

  it("isolates detached browser window partition: serves static assets and /chrome-frames only, never /s/ relay or public-read", async () => {
    expect(DESKTOP_DETACHED_WINDOW_PARTITION).toBe("fleet-desktop-detached");
    const root = makeTempDir();
    fs.writeFileSync(path.join(root, "browser-window.html"), "<!doctype html><title>Detached</title>", "utf8");
    const chromeFramesHandler = vi.fn(() => new Response("frame-ok", { status: 200 }));

    const detachedHandler = createDetachedWindowAppProtocolHandler({
      screenDistDir: root,
      chromeFramesHandler,
    });

    const docRes = await detachedHandler(new Request(`${DESKTOP_APP_ORIGIN}/browser-window.html`));
    expect(docRes.status).toBe(200);
    expect(docRes.headers.get("content-length")).toBe(String(Buffer.byteLength("<!doctype html><title>Detached</title>", "utf8")));
    expect(await docRes.text()).toContain("Detached");

    const frameRes = await detachedHandler(new Request(`${DESKTOP_APP_ORIGIN}/chrome-frames/conn-1/s-1?tabId=t-1&ticket=abc`));
    expect(frameRes.status).toBe(200);
    expect(chromeFramesHandler).toHaveBeenCalledTimes(1);

    // Relay path is structurally unmounted on the detached window partition -> 404.
    const relayRes = await detachedHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/contract`));
    expect(relayRes.status).toBe(404);

    // Detached request gate blocks even PUBLIC_READ_ADDRESSES while keeping fleet-desktop://app.
    let beforeReq: Parameters<ScreenRequestGateSession["webRequest"]["onBeforeRequest"]>[1] | null = null;
    const fakeSession: ScreenRequestGateSession = {
      webRequest: {
        onBeforeRequest(_filter, listener) { beforeReq = listener; },
        onBeforeSendHeaders() {},
        onHeadersReceived() {},
      },
    };
    installDetachedWindowRequestGate(fakeSession);
    const check = (url: string): boolean => {
      let canceled = false;
      beforeReq!({ url, method: "GET" }, (res) => { canceled = Boolean(res.cancel); });
      return !canceled;
    };
    expect(check(`${DESKTOP_APP_ORIGIN}/browser-window.html`)).toBe(true);
    expect(check(PUBLIC_READ_ADDRESSES[0])).toBe(false);
    expect(check("https://example.com/")).toBe(false);
  });
});

describe("screen session request gate and public-read allowlist", () => {
  function createFakeGateSession() {
    let onBeforeRequest: Parameters<ScreenRequestGateSession["webRequest"]["onBeforeRequest"]>[1] | null = null;
    let onBeforeSendHeaders: Parameters<ScreenRequestGateSession["webRequest"]["onBeforeSendHeaders"]>[1] | null = null;
    let onHeadersReceived: Parameters<ScreenRequestGateSession["webRequest"]["onHeadersReceived"]>[1] | null = null;
    const session: ScreenRequestGateSession = {
      webRequest: {
        onBeforeRequest(_filter, listener) {
          onBeforeRequest = listener;
        },
        onBeforeSendHeaders(_filter, listener) {
          onBeforeSendHeaders = listener;
        },
        onHeadersReceived(_filter, listener) {
          onHeadersReceived = listener;
        },
      },
    };
    const blocked: string[] = [];
    installScreenSessionRequestGate(session, { onBlocked: (origin) => blocked.push(origin) });
    return {
      blocked,
      beforeRequest(url: string, method = "GET"): boolean {
        let canceled = false;
        onBeforeRequest!({ url, method }, (res) => {
          canceled = Boolean(res.cancel);
        });
        return !canceled;
      },
      beforeSendHeaders(url: string, requestHeaders: Record<string, string>): Record<string, string> | undefined {
        let out: Record<string, string> | undefined;
        onBeforeSendHeaders!({ url, requestHeaders }, (res) => {
          out = res.requestHeaders;
        });
        return out;
      },
      headersReceived(
        url: string,
        statusCode: number,
        responseHeaders: Record<string, string[]>,
      ): { cancel?: boolean; responseHeaders?: Record<string, string[]> } {
        let out: { cancel?: boolean; responseHeaders?: Record<string, string[]> } = {};
        onHeadersReceived!({ url, statusCode, responseHeaders }, (res) => {
          out = res;
        });
        return out;
      },
    };
  }

  it("allows fleet-desktop://app and exact PUBLIC_READ_ADDRESSES GET, rejects everything else, strips credentials, and blocks off-list redirects", () => {
    const publicUrl = PUBLIC_READ_ADDRESSES[0];
    const gate = createFakeGateSession();

    // App origin and Chromium built-in local DevTools assets pass; arbitrary devtools:// is blocked
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/index.html`, "GET")).toBe(true);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/index.html`, "GET", { resourceType: "mainFrame" })).toBe(true);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/status`, "GET", { resourceType: "xhr" })).toBe(true);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/pic.png`, "GET", { resourceType: "image" })).toBe(true);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/clip.mp4`, "GET", { resourceType: "media" })).toBe(true);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil.html`, "GET", { resourceType: "mainFrame" })).toBe(false);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil.html`, "GET", { resourceType: "subFrame" })).toBe(false);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil.js`, "GET", { resourceType: "script" })).toBe(false);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil.css`, "GET", { resourceType: "stylesheet" })).toBe(false);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil.swf`, "GET", { resourceType: "object" })).toBe(false);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/home/global?tabId=t1&ticket=a`, "GET", { resourceType: "mainFrame" })).toBe(false);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/home/global?tabId=t1&ticket=a`, "GET", { resourceType: "script" })).toBe(false);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/home/global?tabId=t1&ticket=a`, "GET", { resourceType: "xhr" })).toBe(true);
    expect(isAllowedScreenRequestUrl(`${DESKTOP_APP_ORIGIN}/index.html`, "GET", { resourceType: "subFrame" })).toBe(false);
    expect(gate.beforeRequest(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/contract`, "POST")).toBe(true);
    expect(gate.beforeRequest("devtools://devtools/bundled/devtools_app.html", "GET")).toBe(true);
    expect(gate.beforeRequest("devtools://theme/colors.css", "GET")).toBe(true);
    expect(gate.beforeRequest("devtools://evil/leak", "GET")).toBe(false);

    // Exact public-read address passes for GET and CORS preflight OPTIONS only
    expect(isAllowedPublicReadRequest(publicUrl, "GET")).toBe(true);
    expect(gate.beforeRequest(publicUrl, "GET")).toBe(true);
    expect(gate.beforeRequest(publicUrl, "OPTIONS")).toBe(true);

    // Query, subpath, trailing slash, other methods, other hosts all rejected
    expect(gate.beforeRequest(`${publicUrl}?page=1`, "GET")).toBe(false);
    expect(gate.beforeRequest(`${publicUrl}/issues`, "GET")).toBe(false);
    expect(gate.beforeRequest(`${publicUrl}/`, "GET")).toBe(false);
    expect(gate.beforeRequest(publicUrl, "POST")).toBe(false);
    expect(gate.beforeRequest(publicUrl, "PUT")).toBe(false);
    expect(gate.beforeRequest(publicUrl, "DELETE")).toBe(false);
    expect(gate.beforeRequest(publicUrl, "HEAD")).toBe(false);
    expect(gate.beforeRequest("https://api.github.com/repos/other/repo", "GET")).toBe(false);
    expect(gate.beforeRequest("https://img.shields.io/badge/a-b-c", "GET")).toBe(false);
    expect(gate.beforeRequest("https://example.com/", "GET")).toBe(false);
    expect(gate.beforeRequest("http://127.0.0.1:4173/console/", "GET")).toBe(false);
    expect(gate.beforeRequest("ws://127.0.0.1:4173/api/v1/terminal/ws", "GET")).toBe(false);
    expect(gate.beforeRequest("file:///etc/passwd", "GET")).toBe(false);
    expect(gate.blocked.length).toBeGreaterThan(0);

    // Cookie & Authorization stripped on external request; Set-Cookie stripped on response
    const sent = gate.beforeSendHeaders(publicUrl, {
      Accept: "application/vnd.github+json",
      Cookie: "session=secret",
      authorization: "Bearer top-secret",
    });
    expect(sent).toEqual({ Accept: "application/vnd.github+json" });

    const received = gate.headersReceived(publicUrl, 200, {
      "Content-Type": ["application/json"],
      "Set-Cookie": ["gh_sess=abc; HttpOnly"],
      "set-cookie": ["other=1"],
    });
    expect(received.cancel).toBeUndefined();
    expect(received.responseHeaders).toEqual({ "Content-Type": ["application/json"] });

    // Redirect from allowlisted URL to any off-list URL is cancelled before following
    const redirectOffList = gate.headersReceived(publicUrl, 302, {
      Location: ["https://evil.example/steal"],
    });
    expect(redirectOffList.cancel).toBe(true);
    const redirectSubpath = gate.headersReceived(publicUrl, 301, {
      location: [`${publicUrl}/other`],
    });
    expect(redirectSubpath.cancel).toBe(true);
  });
});

describe("own-screen window policy", () => {
  it("confines navigation, gates window.open through one hook, and scopes permissions", () => {
    const navListeners: Array<(event: { preventDefault(): void }, url: string) => void> = [];
    let openHandler: ((details: { url: string }) => { action: string }) | null = null;
    let checkHandler:
      | ((wc: unknown, permission: string, origin: string, details: { requestingUrl?: string; isMainFrame: boolean }) => boolean)
      | null = null;
    let requestHandler:
      | ((wc: unknown, permission: string, callback: (allowed: boolean) => void, details: { requestingUrl: string; isMainFrame: boolean; mediaTypes?: string[] }) => void)
      | null = null;

    const fakeContents = {
      on(event: string, listener: (event: { preventDefault(): void }, url: string) => void) {
        if (event === "will-navigate") navListeners.push(listener);
      },
      setWindowOpenHandler(handler: (details: { url: string }) => { action: string }) {
        openHandler = handler;
      },
      session: {
        setPermissionCheckHandler(fn: NonNullable<typeof checkHandler>) {
          checkHandler = fn;
        },
        setPermissionRequestHandler(fn: NonNullable<typeof requestHandler>) {
          requestHandler = fn;
        },
      },
    };

    let captureReserved = false;
    let allowPopup = false;
    applyOwnScreenWindowPolicy(fakeContents as unknown as WebContents, {
      allowPopupWindowOpen: (details) =>
        allowPopup && details.url === `${DESKTOP_APP_ORIGIN}/popup.html` ? { action: "allow" } : null,
      isCaptureReservationActive: () => captureReserved,
    });

    // Navigation confined to allowed fleet-desktop://app document paths (never /s/ or /chrome-frames/)
    const navPrevent = (url: string): boolean => {
      let prevented = false;
      navListeners[0]!({ preventDefault: () => { prevented = true; } }, url);
      return prevented;
    };
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/`)).toBe(true);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/index.html`)).toBe(true);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/objectives`)).toBe(true);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/settings`)).toBe(true);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/popup.html?slot=primary`)).toBe(true);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/browser-window.html`)).toBe(true);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil`)).toBe(false);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/%73/home/api/v1/evil`)).toBe(false);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/objectives/../s/home/api/v1/evil`)).toBe(false);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/chrome-frames/home/global?tabId=t1&ticket=a`)).toBe(false);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/popup.html`)).toBe(false);
    expect(isAllowedDesktopScreenUrl(`${DESKTOP_APP_ORIGIN}/assets/app.js`)).toBe(false);
    expect(navPrevent(`${DESKTOP_APP_ORIGIN}/objectives`)).toBe(false);
    expect(navPrevent(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/evil`)).toBe(true);
    expect(navPrevent(`${DESKTOP_APP_ORIGIN}/chrome-frames/home/global?tabId=t1&ticket=a`)).toBe(true);
    expect(navPrevent("http://127.0.0.1:4173/console/")).toBe(true);
    expect(navPrevent("https://example.com/")).toBe(true);

    // window.open denied by default; single-point hook controls popup layer allowance
    expect(openHandler!({ url: "https://example.com/" })).toEqual({ action: "deny" });
    expect(openHandler!({ url: `${DESKTOP_APP_ORIGIN}/popup.html` })).toEqual({ action: "deny" });
    allowPopup = true;
    expect(openHandler!({ url: `${DESKTOP_APP_ORIGIN}/popup.html` })).toEqual({ action: "allow" });
    expect(openHandler!({ url: "https://example.com/" })).toEqual({ action: "deny" });

    // Permissions: local-fonts & clipboard-sanitized-write allowed for main app frame; display-capture only while reserved
    const check = (wc: unknown, perm: string, url: string, isMainFrame = true) =>
      checkHandler!(wc, perm, DESKTOP_APP_ORIGIN, { requestingUrl: url, isMainFrame });
    const req = (wc: unknown, perm: string, url: string, isMainFrame = true, mediaTypes?: string[]) => {
      let result = false;
      requestHandler!(wc, perm, (allowed) => { result = allowed; }, { requestingUrl: url, isMainFrame, mediaTypes });
      return result;
    };

    expect(check(fakeContents, "local-fonts", `${DESKTOP_APP_ORIGIN}/index.html`, true)).toBe(true);
    expect(check(fakeContents, "local-fonts", `${DESKTOP_APP_ORIGIN}/index.html`, false)).toBe(false);
    expect(check(fakeContents, "local-fonts", "https://example.com/", true)).toBe(false);
    expect(req(fakeContents, "local-fonts", `${DESKTOP_APP_ORIGIN}/index.html`, true)).toBe(true);
    expect(check(fakeContents, "clipboard-sanitized-write", `${DESKTOP_APP_ORIGIN}/index.html`, true)).toBe(true);
    expect(check(fakeContents, "geolocation", `${DESKTOP_APP_ORIGIN}/index.html`, true)).toBe(false);

    expect(check(fakeContents, "display-capture", `${DESKTOP_APP_ORIGIN}/index.html`, true)).toBe(false);
    expect(req(fakeContents, "media", `${DESKTOP_APP_ORIGIN}/index.html`, true, [])).toBe(false);
    captureReserved = true;
    expect(check(fakeContents, "display-capture", `${DESKTOP_APP_ORIGIN}/index.html`, true)).toBe(true);
    expect(req(fakeContents, "media", `${DESKTOP_APP_ORIGIN}/index.html`, true, [])).toBe(true);
    expect(req(fakeContents, "media", `${DESKTOP_APP_ORIGIN}/index.html`, false, [])).toBe(false);
  });
});

function readFleetScreenRouteContract(): {
  readonly screenRouteMap: Readonly<Record<string, string>>;
  readonly allScreenRoutePaths: readonly string[];
  readonly routeElementPaths: readonly string[];
  readonly rootRedirectTargets: readonly string[];
  readonly wildcardRedirectTargets: readonly string[];
  readonly defaultServerRoutePathname: string;
} {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const fleetScreenRoot = path.resolve(testDir, "../../fleet-screen");
  const appPath = path.join(fleetScreenRoot, "core/client/src/app/app.tsx");
  const serverRoutePath = path.join(fleetScreenRoot, "core/client/src/runtime/server-route.ts");

  const appSource = ts.createSourceFile(appPath, fs.readFileSync(appPath, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const screenRouteMap: Record<string, string> = {};
  let allRoutesUsesObjectValues = false;

  const unwrapExpression = (expr: ts.Expression): ts.Expression => {
    let cur = expr;
    while (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    }
    return cur;
  };

  const resolveRouteString = (node: ts.Node | undefined): string | null => {
    if (!node) return null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isJsxExpression(node) && node.expression) return resolveRouteString(node.expression);
    if (ts.isExpression(node)) {
      const inner = unwrapExpression(node);
      if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) return inner.text;
      if (
        ts.isPropertyAccessExpression(inner)
        && ts.isIdentifier(inner.expression)
        && inner.expression.text === "SCREEN_ROUTE_PATHS"
      ) {
        return screenRouteMap[inner.name.text] ?? null;
      }
    }
    return null;
  };

  const scanDeclarations = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (node.name.text === "SCREEN_ROUTE_PATHS") {
        const obj = unwrapExpression(node.initializer);
        if (ts.isObjectLiteralExpression(obj)) {
          for (const prop of obj.properties) {
            if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
              const value = unwrapExpression(prop.initializer);
              if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
                screenRouteMap[prop.name.text] = value.text;
              }
            }
          }
        }
      } else if (node.name.text === "ALL_SCREEN_ROUTE_PATHS") {
        const call = unwrapExpression(node.initializer);
        if (
          ts.isCallExpression(call)
          && ts.isPropertyAccessExpression(call.expression)
          && ts.isIdentifier(call.expression.expression)
          && call.expression.expression.text === "Object"
          && call.expression.name.text === "values"
          && call.arguments.length === 1
          && ts.isIdentifier(call.arguments[0]!)
          && call.arguments[0]!.text === "SCREEN_ROUTE_PATHS"
        ) {
          allRoutesUsesObjectValues = true;
        }
      }
    }
    ts.forEachChild(node, scanDeclarations);
  };
  scanDeclarations(appSource);

  expect(Object.keys(screenRouteMap).length).toBeGreaterThan(0);
  expect(allRoutesUsesObjectValues).toBe(true);

  const routeElementPaths: string[] = [];
  const rootRedirectTargets: string[] = [];
  const wildcardRedirectTargets: string[] = [];

  const findNavigateTargets = (node: ts.Node, out: string[]): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      if (ts.isIdentifier(node.tagName) && node.tagName.text === "Navigate") {
        for (const attr of node.attributes.properties) {
          if (ts.isJsxAttribute(attr) && ts.isIdentifier(attr.name) && attr.name.text === "to" && attr.initializer) {
            const target = resolveRouteString(attr.initializer);
            if (target !== null) out.push(target);
          }
        }
      }
    }
    ts.forEachChild(node, (child) => findNavigateTargets(child, out));
  };

  const scanRoutes = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      if (ts.isIdentifier(node.tagName) && node.tagName.text === "Route") {
        let routePath: string | null = null;
        let elementInit: ts.JsxAttributeValue | undefined;
        for (const attr of node.attributes.properties) {
          if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) continue;
          if (attr.name.text === "path" && attr.initializer) routePath = resolveRouteString(attr.initializer);
          if (attr.name.text === "element") elementInit = attr.initializer;
        }
        if (routePath !== null) {
          routeElementPaths.push(routePath);
          if (elementInit) {
            if (routePath === "/") findNavigateTargets(elementInit, rootRedirectTargets);
            if (routePath === "*") findNavigateTargets(elementInit, wildcardRedirectTargets);
          }
        }
      }
    }
    ts.forEachChild(node, scanRoutes);
  };
  scanRoutes(appSource);

  const serverRouteSource = ts.createSourceFile(
    serverRoutePath,
    fs.readFileSync(serverRoutePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let defaultServerRoutePathname = "";
  const scanServerRoute = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "DEFAULT_SERVER_ROUTE" && node.initializer) {
      const obj = unwrapExpression(node.initializer);
      if (ts.isObjectLiteralExpression(obj)) {
        for (const prop of obj.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === "pathname") {
            const val = unwrapExpression(prop.initializer);
            if (ts.isStringLiteral(val) || ts.isNoSubstitutionTemplateLiteral(val)) {
              defaultServerRoutePathname = val.text;
            }
          }
        }
      }
    }
    ts.forEachChild(node, scanServerRoute);
  };
  scanServerRoute(serverRouteSource);

  return {
    screenRouteMap,
    allScreenRoutePaths: Object.values(screenRouteMap),
    routeElementPaths,
    rootRedirectTargets,
    wildcardRedirectTargets,
    defaultServerRoutePathname,
  };
}

describe("fleet-screen route & desktop entry URL allowlist drift guard", () => {
  it("accepts every fleet-screen ALL_SCREEN_ROUTE_PATHS entry, subpath, root/wildcard redirect target, restored default route, and desktop entry URL", () => {
    const contract = readFleetScreenRouteContract();

    // Desktop main, detached, and companion startup entry URLs loaded by src/main.ts
    expect(isAllowedDesktopDocumentUrl(DESKTOP_SCREEN_ENTRY_URL, "main")).toBe(true);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_SCREEN_ENTRY_URL, "detached")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_SCREEN_ENTRY_URL, "companion-overlay")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_SCREEN_ENTRY_URL, "companion-chat")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_BROWSER_WINDOW_URL, "detached")).toBe(true);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_BROWSER_WINDOW_URL, "main")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_BROWSER_WINDOW_URL, "companion-overlay")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_BROWSER_WINDOW_URL, "companion-chat")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_OVERLAY_URL, "companion-overlay")).toBe(true);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_OVERLAY_URL, "companion-chat")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_OVERLAY_URL, "main")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_OVERLAY_URL, "detached")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_CHAT_URL, "companion-chat")).toBe(true);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_CHAT_URL, "companion-overlay")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_CHAT_URL, "main")).toBe(false);
    expect(isAllowedDesktopDocumentUrl(DESKTOP_COMPANION_CHAT_URL, "detached")).toBe(false);

    // Every ALL_SCREEN_ROUTE_PATHS entry must be allowed for "main" (exact, with query/hash, and subpaths)
    expect(contract.allScreenRoutePaths.length).toBeGreaterThan(0);
    for (const routePath of contract.allScreenRoutePaths) {
      expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${routePath}`, "main")).toBe(true);
      expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${routePath}?op=obj-1&section=general#top`, "main")).toBe(true);
      if (routePath !== "/") {
        expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${routePath}/item-123`, "main")).toBe(true);
        expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${routePath}/nested/view?tab=2#h`, "main")).toBe(true);
      }
    }

    // Keep ALLOWED_MAIN_SCREEN_SPA_ROUTES in exact sync with fleet-screen's non-root routes
    const nonRootScreenRoutes = contract.allScreenRoutePaths.filter((p) => p !== "/").sort();
    expect([...ALLOWED_MAIN_SCREEN_SPA_ROUTES].sort()).toEqual(nonRootScreenRoutes);

    // Every concrete <Route path=...> declared in app.tsx must also be allowed for "main"
    const concreteRoutePaths = contract.routeElementPaths.filter((p) => p !== "*");
    expect(concreteRoutePaths.length).toBeGreaterThan(0);
    for (const routePath of concreteRoutePaths) {
      expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${routePath}`, "main")).toBe(true);
    }

    // Root ("/") and wildcard ("*") <Navigate to=...> redirect targets must be allowed for "main"
    expect(contract.rootRedirectTargets.length).toBeGreaterThan(0);
    expect(contract.wildcardRedirectTargets.length).toBeGreaterThan(0);
    for (const target of [...contract.rootRedirectTargets, ...contract.wildcardRedirectTargets]) {
      expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${target}`, "main")).toBe(true);
      expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${target}/sample`, "main")).toBe(true);
    }

    // Default restored server route in fleet-screen server-route.ts must be allowed for "main"
    expect(contract.defaultServerRoutePathname).toMatch(/^\//u);
    expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${contract.defaultServerRoutePathname}`, "main")).toBe(true);
    expect(isAllowedDesktopDocumentUrl(`${DESKTOP_APP_ORIGIN}${contract.defaultServerRoutePathname}?op=restored`, "main")).toBe(true);
  });
});
