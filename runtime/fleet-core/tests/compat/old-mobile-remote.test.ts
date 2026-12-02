/**
 * Old-app compatibility pins for released Mobile apps (0.7.1–0.10.0; boundary 0.7.0 has
 * identical HTTP/TLS/WS wire behavior) and released Desktop remote attach (0.33.0–0.49.2).
 *
 * These tests pin only the external wire contract that released apps read from fleet-core
 * (TLS leaf pinning + HTTP/1.1 ALPN, strict FleetCookiePolicy Set-Cookie rules, join error
 * status/body/Retry-After branches, remote GET /api/v1/status, remote /console/ HTML + CSP +
 * static assets + headless 404 screen_not_installed, and remote HTTP/1.1 SSE + WebSocket 101
 * upgrade). External wire values are declared as literal strings below rather than imported
 * from server or protocol constants so a server-side rename cannot silently pass these pins.
 *
 * Non-dependence note: Mobile 0.7.0–0.10.0 and Desktop 0.33.0–0.49.2 never read `superseded`,
 * `control:changed`, or WebSocket close code `4002`; these tests do not depend on them.
 *
 * Retirement condition (docs/arch-transition-contract.md §9): this file may be removed when
 * compatibility for Mobile 0.10.0 and earlier (and Desktop 0.49.2 and earlier) is retired
 * together with `fleet-web/compat/mobile-legacy/`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readConsoleLockFile } from "@fleet-console/lifecycle";
import { createConsoleServer, type ConsoleServer } from "../../core/host/bootstrap/server.js";

// Literal wire table pinned to released mobile-v0.10.0 (matching 0.7.0–0.10.0) and desktop-v0.49.2 (0.33.0–0.49.2).
// Android prefix: runtime/fleet-mobile/modules/fleet-console-view/android/src/main/java/com/dotobokuri/fleet/mobile/
// iOS prefix:     runtime/fleet-mobile/modules/fleet-console-view/ios/
const OLD_MOBILE_WIRE = {
  // mobile-v0.10.0:.../mobile/RemoteConnection.kt:85-111; .../ios/Core/RemoteConnection.swift:31-53
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-access.ts:219-265 (0.33.0–0.49.2)
  joinPath: "/api/v1/join",
  // mobile-v0.10.0:.../mobile/RemoteConnection.kt:112-118, StageReadiness.kt:10-33; .../ios/Core/RemoteConnection.swift:55-61, ReadinessScript.swift:11-31 (0.7.0–0.10.0)
  statusPath: "/api/v1/status",
  // mobile-v0.10.0:.../mobile/LoopbackGateway.kt:61,168-227; .../ios/Core/LoopbackGateway.swift:52,200-238 (0.7.0–0.10.0)
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-bridge.ts:177,196-210 (0.33.0–0.49.2)
  consolePath: "/console/",
  // mobile-v0.10.0:.../mobile/LoopbackGateway.kt:130-235; .../ios/Core/GatewayPolicy.swift:433-503 (0.7.0–0.10.0)
  eventsPath: "/api/v1/objectives/events",
  standaloneTicketPath: "/api/v1/standalone-cli/ticket",
  terminalWsPath: "/api/v1/terminal/ws",
  // mobile-v0.10.0:.../mobile/FleetConsoleView.kt:1284; .../ios/FleetConsoleView.swift:19 (0.2.0–0.10.0)
  userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 FleetMobile/0.1.0",
  // mobile-v0.10.0:.../mobile/RemoteConnection.kt (FleetCookiePolicy); .../ios/Core/FleetCookiePolicy.swift:213-253 (0.7.0–0.10.0)
  // desktop-v0.49.2:runtime/fleet-desktop/src/shell-network.ts:66 (0.37.1–0.49.2)
  sessionCookiePrefix: "fleet_console_session_",
  pairingCookiePrefix: "fleet_console_pairing_",
  cookieValuePattern: /^[A-Za-z0-9_-]*$/,
  cookieAllowedAttrs: new Set(["httponly", "secure", "samesite", "path", "max-age"]),
  // mobile-v0.10.0:.../mobile/RemoteConnection.kt:54-83; .../ios/Core/CertificatePolicy.swift:15-52 (0.7.0–0.10.0)
  http1Alpn: "http/1.1",
  // mobile-v0.10.0:.../mobile/RemoteConnection.kt:120-165; .../ios/Core/RemoteConnection.swift:149-187 (0.7.0–0.10.0)
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-access.ts:231-265 (0.33.0–0.49.2)
  errorUnauthorized: "unauthorized",
  errorForbidden: "forbidden",
  errorHostMismatch: "host_mismatch",
  errorPairedDeviceLimit: "paired_device_limit",
  errorTooManyAttempts: "too_many_attempts",
  errorScreenNotInstalled: "screen_not_installed",
  // docs/arch-transition-contract.md §7.1; server paired device ceiling
  pairedDeviceLimit: 64,
  // RFC 6455 accept GUID checked by mobile-v0.10.0:.../mobile/LoopbackGateway.kt:226-229; .../ios/Core/LoopbackGateway.swift:230-233
  wsAcceptGuid: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
} as const;

const REMOTE_HOST = findBindableHost();
const BIND_HOST = REMOTE_HOST ?? "127.0.0.1";

const servers: ConsoleServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.stop();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { force: true, recursive: true });
  const hooks = globalThis as { __fleetTerminalLaunch?: unknown; __fleetTerminalStartShell?: unknown };
  delete hooks.__fleetTerminalLaunch;
  delete hooks.__fleetTerminalStartShell;
  vi.restoreAllMocks();
});

describe.skipIf(REMOTE_HOST === null)("old Mobile 0.7.0-0.10.0 and remote attach compatibility", () => {
  // Evidence: mobile-v0.10.0:.../android/.../RemoteConnection.kt:34-36,54-83;
  // .../ios/Core/CertificatePolicy.swift:15-52; .../ios/Core/RemoteConnection.swift:26-29,255-344;
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-access.ts:269-277, remote-bridge.ts:164-175.
  it("pins remote TLS leaf certificate, SAN, validity window, fingerprint, and HTTP/1.1 ALPN for Mobile 0.7.0-0.10.0 and Desktop 0.33.0-0.49.2", async () => {
    const fixture = await startRemoteFixture();
    const link = await issueAccessLink(fixture, "full");
    const payload = decodeAccessLinkPayload(link);

    const handshake = await new Promise<{
      readonly protocol: string | null;
      readonly alpnProtocol: string | false | null | undefined;
      readonly peer: tls.DetailedPeerCertificate;
    }>((resolve, reject) => {
      const socket = tls.connect(
        {
          host: BIND_HOST,
          port: fixture.remotePort,
          rejectUnauthorized: false,
          ALPNProtocols: [OLD_MOBILE_WIRE.http1Alpn],
        },
        () => {
          const protocol = socket.getProtocol();
          const alpnProtocol = socket.alpnProtocol;
          const peer = socket.getPeerCertificate(true);
          socket.destroy();
          resolve({ protocol, alpnProtocol, peer });
        },
      );
      socket.once("error", reject);
    });

    expect(["TLSv1.2", "TLSv1.3"]).toContain(handshake.protocol);
    expect(handshake.alpnProtocol).not.toBe("h2");
    expect(handshake.peer.raw).toBeInstanceOf(Buffer);
    expect(handshake.peer.ca).not.toBe(true);

    const now = Date.now();
    expect(Date.parse(handshake.peer.valid_from)).toBeLessThanOrEqual(now);
    expect(Date.parse(handshake.peer.valid_to)).toBeGreaterThanOrEqual(now);
    expect(handshake.peer.subjectaltname ?? "").toContain(`IP Address:${BIND_HOST}`);

    const derSha256 = crypto.createHash("sha256").update(handshake.peer.raw).digest("hex").toUpperCase();
    const expectedFp = String(payload.fingerprint).replace(/:/gu, "").toUpperCase();
    expect(derSha256).toBe(expectedFp);
  });

  // Evidence: mobile-v0.10.0:.../android/.../RemoteConnection.kt (FleetCookiePolicy.validateSetCookieHeaders);
  // .../ios/Core/FleetCookiePolicy.swift:213-253; desktop-v0.49.2:runtime/fleet-desktop/src/shell-network.ts:66;
  // docs/arch-transition-contract.md §7.1.
  it("enforces FleetCookiePolicy strict Set-Cookie attributes on join, resume, and 401 pairing expiry for Mobile 0.7.0-0.10.0 and Desktop 0.37.1-0.49.2", async () => {
    const fixture = await startRemoteFixture();
    const token = decodeAccessLinkPayload(await issueAccessLink(fixture, "full")).token;

    // 1. Initial token join: non-3xx 2xx, both session (no Max-Age) and pairing (integer Max-Age > 0).
    const initial = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ token, device: "FleetMobile-0.10.0" }),
    });
    expect(initial.status).toBeGreaterThanOrEqual(200);
    expect(initial.status).toBeLessThan(300);
    const initialParsed = assertFleetCookiePolicy(initial.setCookies, fixture.remotePort);
    const sessionName = `${OLD_MOBILE_WIRE.sessionCookiePrefix}${fixture.remotePort}`;
    const pairingName = `${OLD_MOBILE_WIRE.pairingCookiePrefix}${fixture.remotePort}`;
    expect(initialParsed.byName.get(sessionName)?.value.length).toBeGreaterThan(0);
    expect(initialParsed.byName.get(sessionName)?.maxAge).toBeUndefined();
    expect(initialParsed.byName.get(pairingName)?.value.length).toBeGreaterThan(0);
    expect(Number(initialParsed.byName.get(pairingName)?.maxAge)).toBeGreaterThan(0);

    // 2. Tokenless resume with pairing cookie only: non-3xx 2xx, both cookies renewed under FleetCookiePolicy.
    const pairingCookieHeader = `${pairingName}=${initialParsed.byName.get(pairingName)!.value}`;
    const resumed = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: pairingCookieHeader },
      body: JSON.stringify({ device: "FleetMobile-0.10.0" }),
    });
    expect(resumed.status).toBeGreaterThanOrEqual(200);
    expect(resumed.status).toBeLessThan(300);
    const resumedParsed = assertFleetCookiePolicy(resumed.setCookies, fixture.remotePort);
    expect(resumedParsed.byName.get(sessionName)?.maxAge).toBeUndefined();
    expect(Number(resumedParsed.byName.get(pairingName)?.maxAge)).toBeGreaterThan(0);

    // 3. Invalid token join: 401 unauthorized with NO Set-Cookie (never clears live pairing on bad token).
    const badToken = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: pairingCookieHeader },
      body: JSON.stringify({ token: "invalid-one-time-token", device: "FleetMobile-0.10.0" }),
    });
    expect(badToken.status).toBe(401);
    expect(JSON.parse(badToken.body)).toMatchObject({ error: OLD_MOBILE_WIRE.errorUnauthorized });
    expect(badToken.setCookies).toHaveLength(0);

    // 4. Tokenless resume with unknown/revoked pairing cookie: 401 unauthorized WITH clearing Set-Cookie (empty value + Max-Age=0).
    const badResume = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: `${pairingName}=revoked_secret_value` },
      body: JSON.stringify({ device: "FleetMobile-0.10.0" }),
    });
    expect(badResume.status).toBe(401);
    expect(JSON.parse(badResume.body)).toMatchObject({ error: OLD_MOBILE_WIRE.errorUnauthorized });
    const cleared = assertFleetCookiePolicy(badResume.setCookies, fixture.remotePort);
    expect(cleared.byName.size).toBe(1);
    expect(cleared.byName.get(pairingName)).toMatchObject({ value: "", maxAge: "0" });
  });

  // Evidence: mobile-v0.10.0:.../android/.../RemoteConnection.kt:120-165;
  // .../ios/Core/RemoteConnection.swift:149-187;
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-access.ts:231-265;
  // docs/arch-transition-contract.md §7.1.
  it("preserves POST /api/v1/join failure statuses, bodies, and Retry-After headers for Mobile 0.7.0-0.10.0 and Desktop 0.33.0-0.49.2", async () => {
    const fixture = await startRemoteFixture();

    // Foreign Origin -> 403 {"error":"forbidden"}
    const foreignOrigin = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: {
        Origin: `https://${BIND_HOST}:${fixture.remotePort + 1}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: "unused-token" }),
    });
    expect(foreignOrigin.status).toBe(403);
    expect(JSON.parse(foreignOrigin.body)).toMatchObject({ error: OLD_MOBILE_WIRE.errorForbidden });

    // Mismatched Host -> 403 {"error":"host_mismatch"}
    const wrongHost = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      hostHeader: "wrong-host.invalid:443",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "unused-token" }),
    });
    expect(wrongHost.status).toBe(403);
    expect(JSON.parse(wrongHost.body)).toMatchObject({ error: OLD_MOBILE_WIRE.errorHostMismatch });

    // Paired device limit (64) -> 409 {"error":"paired_device_limit"} without spending the 65th grant.
    for (let i = 0; i < OLD_MOBILE_WIRE.pairedDeviceLimit; i += 1) {
      const linkToken = decodeAccessLinkPayload(await issueAccessLink(fixture, "full")).token;
      const joined = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: linkToken, device: `device-${i}` }),
      });
      expect(joined.status).toBeGreaterThanOrEqual(200);
      expect(joined.status).toBeLessThan(300);
    }
    const overflowToken = decodeAccessLinkPayload(await issueAccessLink(fixture, "full")).token;
    const overflow = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: overflowToken, device: "device-overflow" }),
    });
    expect(overflow.status).toBe(409);
    expect(JSON.parse(overflow.body)).toMatchObject({ error: OLD_MOBILE_WIRE.errorPairedDeviceLimit });

    // Revoke one paired device -> the previously rejected 65th link token still succeeds.
    const statusJson = await (await fetch(`${fixture.loopbackEndpoint}api/v1/access-links`)).json() as {
      readonly devices: readonly { readonly id: string }[];
    };
    const revokeRes = await fetch(`${fixture.loopbackOrigin}/api/v1/paired-devices/${statusJson.devices[0]!.id}`, {
      method: "DELETE",
      headers: { Origin: fixture.loopbackOrigin },
    });
    expect(revokeRes.status).toBe(204);
    const recovered = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: overflowToken, device: "device-overflow" }),
    });
    expect(recovered.status).toBeGreaterThanOrEqual(200);
    expect(recovered.status).toBeLessThan(300);

    // Exhaust per-source failure budget (default 10 failures) -> 429 {"error":"too_many_attempts"} + integer Retry-After.
    for (let i = 0; i < 10; i += 1) {
      const denied = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: `bad-token-${i}` }),
      });
      expect(denied.status).toBe(401);
    }
    const throttled = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "bad-token-11" }),
    });
    expect(throttled.status).toBe(429);
    expect(JSON.parse(throttled.body)).toMatchObject({ error: OLD_MOBILE_WIRE.errorTooManyAttempts });
    expect(throttled.headers["retry-after"]).toMatch(/^[1-9]\d*$/u);
  });

  // Evidence: mobile-v0.10.0:.../android/.../RemoteConnection.kt:112-118,210-213, StageReadiness.kt:10-33;
  // .../ios/Core/RemoteConnection.swift:55-61,139-146, ReadinessScript.swift:11-31.
  it("serves non-redirect GET /api/v1/status with non-empty name and version over remote TLS for Mobile 0.7.0-0.10.0 verifyReachable and StageReadiness", async () => {
    const fixture = await startRemoteFixture();

    const unauth = await remoteHttp1(fixture, "GET", OLD_MOBILE_WIRE.statusPath, {
      headers: { Accept: "application/json", "User-Agent": OLD_MOBILE_WIRE.userAgent },
    });
    expect(unauth.status).toBe(401);

    for (const access of ["full", "monitoring"] as const) {
      const cookie = await joinRemote(fixture, access, `mobile-${access}`);
      const res = await remoteHttp1(fixture, "GET", OLD_MOBILE_WIRE.statusPath, {
        headers: {
          Accept: "application/json",
          Cookie: cookie,
          Origin: fixture.remoteOrigin,
          Referer: `${fixture.remoteOrigin}${OLD_MOBILE_WIRE.consolePath}`,
          "User-Agent": OLD_MOBILE_WIRE.userAgent,
        },
      });
      expect(res.status).toBe(200);
      const body = JSON.parse(res.body) as { readonly name?: unknown; readonly version?: unknown };
      expect(typeof body.name).toBe("string");
      expect((body.name as string).trim().length).toBeGreaterThan(0);
      expect(typeof body.version).toBe("string");
      expect((body.version as string).trim().length).toBeGreaterThan(0);
    }
  });

  // Evidence: mobile-v0.10.0:.../android/.../LoopbackGateway.kt:61,168-227, FleetConsoleView.kt:738-741,1284;
  // .../ios/Core/LoopbackGateway.swift:52,200-238, FleetConsoleView.swift:19,562-570;
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-bridge.ts:177,196-210.
  it("serves non-redirect /console/ HTML with CSP and static assets over remote TLS, and 404 screen_not_installed when headless, for Mobile 0.7.0-0.10.0 and Desktop 0.33.0-0.49.2", async () => {
    // 1. Package root with built client document + static assets
    const withScreenRoot = createStaticPackageRoot();
    const withScreen = await startRemoteFixture({ packageRoot: withScreenRoot });
    const cookie = await joinRemote(withScreen, "full", "mobile-webview");

    const unauthDoc = await remoteHttp1(withScreen, "GET", OLD_MOBILE_WIRE.consolePath, {
      headers: { "User-Agent": OLD_MOBILE_WIRE.userAgent },
    });
    expect(unauthDoc.status).toBe(401);

    const doc = await remoteHttp1(withScreen, "GET", OLD_MOBILE_WIRE.consolePath, {
      headers: {
        Cookie: cookie,
        Origin: withScreen.remoteOrigin,
        Referer: `${withScreen.remoteOrigin}${OLD_MOBILE_WIRE.consolePath}`,
        "User-Agent": OLD_MOBILE_WIRE.userAgent,
      },
    });
    expect(doc.status).toBe(200);
    expect(doc.headers["content-type"]).toContain("text/html");
    expect(typeof doc.headers["content-security-policy"]).toBe("string");
    expect(doc.headers["content-security-policy"]!.length).toBeGreaterThan(0);
    expect(doc.body).toContain("old-mobile-compat-doc");

    for (const [assetPath, expectedMime] of [
      ["/console/theme-boot.js", "text/javascript"],
      ["/console/favicon.svg", "image/svg+xml"],
      ["/console/assets/app.js", "text/javascript"],
    ] as const) {
      const asset = await remoteHttp1(withScreen, "GET", assetPath, {
        headers: {
          Cookie: cookie,
          Referer: `${withScreen.remoteOrigin}${OLD_MOBILE_WIRE.consolePath}`,
          "User-Agent": OLD_MOBILE_WIRE.userAgent,
        },
      });
      expect(asset.status, assetPath).toBe(200);
      expect(asset.headers["content-type"], assetPath).toContain(expectedMime);
    }

    // 2. Headless server (no dist/client) -> 404 screen_not_installed (not 200 trap, not 401 session-expired).
    const headlessRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-compat-headless-"));
    tempDirs.push(headlessRoot);
    const headless = await startRemoteFixture({ packageRoot: headlessRoot });
    const headlessCookie = await joinRemote(headless, "full", "mobile-headless");
    const missing = await remoteHttp1(headless, "GET", OLD_MOBILE_WIRE.consolePath, {
      headers: { Cookie: headlessCookie, "User-Agent": OLD_MOBILE_WIRE.userAgent },
    });
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body)).toMatchObject({ error: OLD_MOBILE_WIRE.errorScreenNotInstalled });
  });

  // Evidence: mobile-v0.10.0:.../android/.../LoopbackGateway.kt:130-235,332-351;
  // .../ios/Core/LoopbackGateway.swift:230-261; .../ios/Core/GatewayPolicy.swift:433-503.
  it("keeps remote HTTP/1.1 SSE and WebSocket 101 upgrade with RFC 6455 Sec-WebSocket-Accept and closes socket on session revoke for Mobile 0.7.0-0.10.0 LoopbackGateway", async () => {
    // Inject mock PTY hooks before server creation so no real host agent CLI is ever spawned.
    const hooks = globalThis as {
      __fleetTerminalLaunch?: (cwd?: string) => Promise<{ bin: string; args: string[]; cwd: string; env: Record<string, string> }>;
      __fleetTerminalStartShell?: () => {
        onData: () => { dispose: () => void };
        onExit: () => { dispose: () => void };
        write: () => void;
        resize: () => void;
        kill: () => void;
      };
    };
    hooks.__fleetTerminalLaunch = async (cwd?: string) => ({ bin: "mock", args: [], cwd: cwd ?? os.tmpdir(), env: { TERM: "xterm-256color" } });
    hooks.__fleetTerminalStartShell = () => ({
      onData: () => ({ dispose: () => undefined }),
      onExit: () => ({ dispose: () => undefined }),
      write: () => undefined,
      resize: () => undefined,
      kill: () => undefined,
    });

    const fixture = await startRemoteFixture();
    const cookie = await joinRemote(fixture, "full", "mobile-ws");

    // 1. HTTP/1.1 SSE over TLS: non-3xx 200 text/event-stream.
    const sse = await openRawTlsResponseHead(fixture, [
      `GET ${OLD_MOBILE_WIRE.eventsPath} HTTP/1.1`,
      `Host: ${BIND_HOST}:${fixture.remotePort}`,
      `Accept: text/event-stream`,
      `Origin: ${fixture.remoteOrigin}`,
      `Cookie: ${cookie}`,
      `User-Agent: ${OLD_MOBILE_WIRE.userAgent}`,
    ]);
    try {
      expect(sse.status).toBe(200);
      expect(sse.headers["content-type"]).toContain("text/event-stream");
    } finally {
      sse.socket.destroy();
    }

    // 2. Seed a Commodore + Theater on loopback, then request a standalone terminal ticket over remote TLS.
    const localPost = (route: string, body: unknown) => fetch(`${fixture.loopbackOrigin}${route}`, {
      method: "POST",
      headers: { Origin: fixture.loopbackOrigin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const { commodoreId } = await (await localPost("/api/v1/commodore/create", { alias: "WS Compat" })).json() as { commodoreId: string };
    const { folderGrantId } = await (await localPost("/api/v1/theaters/folder-grants", { path: fixture.dir })).json() as { folderGrantId: string };
    const { theaterId } = await (await localPost("/api/v1/commodore/theaters/add", { commodoreId, folderGrantId })).json() as { theaterId: string };

    // Request a standalone terminal ticket over remote TLS with full session.
    const ticketRes = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.standaloneTicketPath, {
      headers: {
        Origin: fixture.remoteOrigin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cli: "claude", commodoreId, theaterId }),
    });
    expect(ticketRes.status).toBe(200);
    const { ticket } = JSON.parse(ticketRes.body) as { readonly ticket: string };
    expect(typeof ticket).toBe("string");
    expect(ticket.length).toBeGreaterThan(0);

    // Unauthenticated remote WebSocket upgrade must be rejected (socket destroyed without 101).
    const unauthKey = crypto.randomBytes(16).toString("base64");
    const unauthUpgrade = await attemptRawTlsUpgrade(fixture, [
      `GET ${OLD_MOBILE_WIRE.terminalWsPath}?ticket=${encodeURIComponent(ticket)} HTTP/1.1`,
      `Host: ${BIND_HOST}:${fixture.remotePort}`,
      `Origin: ${fixture.remoteOrigin}`,
      `Upgrade: websocket`,
      `Connection: Upgrade`,
      `Sec-WebSocket-Key: ${unauthKey}`,
      `Sec-WebSocket-Version: 13`,
    ]);
    expect(unauthUpgrade.status).not.toBe(101);

    // Authenticated HTTP/1.1 WebSocket upgrade: 101 + RFC 6455 Sec-WebSocket-Accept.
    const wsKey = crypto.randomBytes(16).toString("base64");
    const expectedAccept = crypto.createHash("sha1").update(`${wsKey}${OLD_MOBILE_WIRE.wsAcceptGuid}`).digest("base64");
    const upgraded = await openRawTlsResponseHead(fixture, [
      `GET ${OLD_MOBILE_WIRE.terminalWsPath}?ticket=${encodeURIComponent(ticket)} HTTP/1.1`,
      `Host: ${BIND_HOST}:${fixture.remotePort}`,
      `Origin: ${fixture.remoteOrigin}`,
      `Cookie: ${cookie}`,
      `Upgrade: websocket`,
      `Connection: Upgrade`,
      `Sec-WebSocket-Key: ${wsKey}`,
      `Sec-WebSocket-Version: 13`,
    ]);
    try {
      expect(upgraded.status).toBe(101);
      expect(upgraded.headers.upgrade?.toLowerCase()).toBe("websocket");
      expect(upgraded.headers.connection?.toLowerCase()).toContain("upgrade");
      expect(upgraded.headers["sec-websocket-accept"]).toBe(expectedAccept);

      // Revoking the owning remote session must close the upgraded socket promptly.
      const closed = new Promise<void>((resolve) => {
        upgraded.socket.once("close", () => resolve());
        upgraded.socket.once("end", () => resolve());
      });
      const statusJson = await (await fetch(`${fixture.loopbackEndpoint}api/v1/access-links`)).json() as {
        readonly devices: readonly { readonly device: string | null; readonly sessionHandle: string | null }[];
      };
      const handle = statusJson.devices.find((entry) => entry.device === "mobile-ws")?.sessionHandle;
      expect(handle).toBeTruthy();
      const revoked = await fetch(`${fixture.loopbackOrigin}/api/v1/access-sessions/${handle}`, {
        method: "DELETE",
        headers: { Origin: fixture.loopbackOrigin },
      });
      expect(revoked.status).toBe(204);
      await closed;
    } finally {
      upgraded.socket.destroy();
    }
  });
});

interface RemoteFixture {
  readonly dir: string;
  readonly server: ConsoleServer;
  readonly loopbackEndpoint: string;
  readonly loopbackOrigin: string;
  readonly remotePort: number;
  readonly remoteOrigin: string;
  readonly lockToken: string;
}

function findBindableHost(): string | null {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return null;
}

async function reservePort(host: string): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, host, () => { probe.off("error", reject); resolve(); });
  });
  const address = probe.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function createStaticPackageRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-compat-screen-"));
  tempDirs.push(root);
  const assetsDir = path.join(root, "dist", "client", "assets");
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(
    path.join(root, "dist", "client", "index.html"),
    '<!doctype html><html data-theme="dark"><head><script src="/console/theme-boot.js"></script><link rel="icon" href="/console/favicon.svg"><script type="module" src="/console/assets/app.js"></script></head><body>old-mobile-compat-doc</body></html>',
  );
  fs.writeFileSync(path.join(root, "dist", "client", "theme-boot.js"), "window.__themeBoot = true;\n");
  fs.writeFileSync(path.join(root, "dist", "client", "favicon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>\n");
  fs.writeFileSync(path.join(assetsDir, "app.js"), "export const ready = true;\n");
  return root;
}

async function startRemoteFixture(options: { readonly packageRoot?: string } = {}): Promise<RemoteFixture> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-compat-mobile-"));
  const dataRoot = path.join(dir, "fleet-home");
  const consoleDataDir = path.join(dataRoot, "console");
  tempDirs.push(dir);
  fs.mkdirSync(consoleDataDir, { recursive: true });

  const port = await reservePort(BIND_HOST);
  fs.writeFileSync(
    path.join(consoleDataDir, "settings.json"),
    JSON.stringify({
      version: 1,
      general: {
        remoteAccess: {
          enabled: true,
          publicEndpointEnabled: true,
          listenAddress: BIND_HOST,
          advertisedHost: BIND_HOST,
          listenPort: { mode: "custom", value: port },
          advertisedPort: { mode: "custom", value: port },
          acknowledgment: { version: 1, listenAddress: BIND_HOST, listenPort: port, advertisedHost: BIND_HOST, advertisedPort: port },
        },
      },
      plugins: {},
    }),
  );

  const server = createConsoleServer({
    port: 0,
    version: "1.324.0-compat",
    agentRuntime: createFakeConsoleRuntime() as never,
    dataDir: dataRoot,
    systemFonts: { getFonts: async () => [] },
    ...(options.packageRoot ? { release: { channel: "local", version: "1.324.0-compat", packageRoot: options.packageRoot } } : {}),
  });
  servers.push(server);
  const loopbackEndpoint = await server.start({ dir, lockFile: path.join(dir, "console.lock") });
  const lock = readConsoleLockFile(path.join(dir, "console.lock"))!;
  const status = await (await fetch(`${loopbackEndpoint}api/v1/access-links`)).json() as {
    readonly listener: { readonly origin: string | null };
  };
  const remoteOrigin = status.listener.origin!;
  const remotePort = Number(new URL(remoteOrigin).port);
  return {
    dir,
    server,
    loopbackEndpoint,
    loopbackOrigin: loopbackEndpoint.replace(/\/$/u, ""),
    remotePort,
    remoteOrigin,
    lockToken: lock.token,
  };
}

async function issueAccessLink(fixture: RemoteFixture, access: "full" | "monitoring"): Promise<string> {
  const response = await fetch(`${fixture.loopbackEndpoint}api/v1/access-links?access=${access}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${fixture.lockToken}` },
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { readonly link: string }).link;
}

function decodeAccessLinkPayload(link: string): {
  readonly v: number;
  readonly endpoint: string;
  readonly token: string;
  readonly fingerprint: string;
  readonly label: string;
} {
  const parsed = new URL(link);
  expect(parsed.protocol).toBe("fleet:");
  expect(parsed.hostname).toBe("join");
  const code = parsed.searchParams.get("code");
  expect(code).toBeTruthy();
  return JSON.parse(Buffer.from(code!, "base64url").toString("utf8"));
}

async function joinRemote(fixture: RemoteFixture, access: "full" | "monitoring", device: string): Promise<string> {
  const token = decodeAccessLinkPayload(await issueAccessLink(fixture, access)).token;
  const res = await remoteHttp1(fixture, "POST", OLD_MOBILE_WIRE.joinPath, {
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ token, device }),
  });
  expect(res.status).toBeGreaterThanOrEqual(200);
  expect(res.status).toBeLessThan(300);
  return res.setCookies.map((header) => header.split(";")[0]!).join("; ");
}

function remoteHttp1(
  fixture: RemoteFixture,
  method: string,
  reqPath: string,
  options: { readonly hostHeader?: string; readonly headers?: Record<string, string>; readonly body?: string } = {},
): Promise<{
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly setCookies: readonly string[];
  readonly body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: BIND_HOST,
        port: fixture.remotePort,
        path: reqPath,
        method,
        rejectUnauthorized: false,
        checkServerIdentity: () => undefined,
        headers: {
          Host: options.hostHeader ?? `${BIND_HOST}:${fixture.remotePort}`,
          Connection: "close",
          ...(options.body !== undefined ? { "Content-Length": String(Buffer.byteLength(options.body, "utf8")) } : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const rawSetCookie = res.headers["set-cookie"];
          const setCookies = Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : [];
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            setCookies,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function openRawTlsResponseHead(
  fixture: RemoteFixture,
  requestLines: readonly string[],
): Promise<{
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly socket: tls.TLSSocket;
}> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: BIND_HOST,
        port: fixture.remotePort,
        rejectUnauthorized: false,
        ALPNProtocols: [OLD_MOBILE_WIRE.http1Alpn],
      },
      () => {
        socket.write(`${requestLines.join("\r\n")}\r\n\r\n`);
      },
    );
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      const sep = buffer.indexOf("\r\n\r\n");
      if (sep < 0) return;
      socket.off("data", onData);
      const lines = buffer.slice(0, sep).split("\r\n");
      const match = /^HTTP\/\d\.\d\s+(\d+)/u.exec(lines[0] ?? "");
      const headers: Record<string, string> = {};
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(":");
        if (idx <= 0) continue;
        headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
      }
      resolve({ status: match ? Number(match[1]) : 0, headers, socket });
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

function attemptRawTlsUpgrade(
  fixture: RemoteFixture,
  requestLines: readonly string[],
): Promise<{ readonly status: number }> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host: BIND_HOST,
        port: fixture.remotePort,
        rejectUnauthorized: false,
        ALPNProtocols: [OLD_MOBILE_WIRE.http1Alpn],
      },
      () => {
        socket.write(`${requestLines.join("\r\n")}\r\n\r\n`);
      },
    );
    let buffer = "";
    let settled = false;
    const finish = (status: number) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ status });
    };
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      const sep = buffer.indexOf("\r\n\r\n");
      if (sep < 0) return;
      const match = /^HTTP\/\d\.\d\s+(\d+)/u.exec(buffer.slice(0, sep).split("\r\n")[0] ?? "");
      finish(match ? Number(match[1]) : 0);
    });
    socket.once("close", () => finish(0));
    socket.once("end", () => finish(0));
    socket.once("error", () => finish(0));
  });
}

function assertFleetCookiePolicy(
  setCookies: readonly string[],
  port: number,
): { readonly byName: Map<string, { readonly value: string; readonly maxAge: string | undefined }> } {
  const sessionName = `${OLD_MOBILE_WIRE.sessionCookiePrefix}${port}`;
  const pairingName = `${OLD_MOBILE_WIRE.pairingCookiePrefix}${port}`;
  const allowedNames = new Set([sessionName, pairingName]);
  const byName = new Map<string, { readonly value: string; readonly maxAge: string | undefined }>();

  expect(setCookies.length).toBeGreaterThan(0);
  for (const raw of setCookies) {
    const parts = raw.split(";").map((part) => part.trim()).filter(Boolean);
    const [nv, ...attrParts] = parts;
    expect(nv).toBeDefined();
    const eq = nv!.indexOf("=");
    expect(eq).toBeGreaterThan(0);
    const name = nv!.slice(0, eq);
    const value = nv!.slice(eq + 1);

    expect(allowedNames.has(name), `unexpected cookie name: ${name}`).toBe(true);
    expect(byName.has(name), `duplicate cookie name: ${name}`).toBe(false);
    expect(OLD_MOBILE_WIRE.cookieValuePattern.test(value), `invalid cookie value chars for ${name}`).toBe(true);

    const attrs = new Map<string, string | null>();
    for (const part of attrParts) {
      const aeq = part.indexOf("=");
      const key = (aeq < 0 ? part : part.slice(0, aeq)).trim().toLowerCase();
      const val = aeq < 0 ? null : part.slice(aeq + 1).trim();
      expect(OLD_MOBILE_WIRE.cookieAllowedAttrs.has(key), `unknown cookie attr ${key} on ${name}`).toBe(true);
      expect(attrs.has(key), `duplicate cookie attr ${key} on ${name}`).toBe(false);
      attrs.set(key, val);
    }

    expect(attrs.has("httponly") && attrs.get("httponly") === null, `HttpOnly flag required on ${name}`).toBe(true);
    expect(attrs.has("secure") && attrs.get("secure") === null, `Secure flag required on ${name}`).toBe(true);
    expect((attrs.get("samesite") ?? "").toLowerCase(), `SameSite=Strict required on ${name}`).toBe("strict");
    expect(attrs.get("path"), `Path=/ required on ${name}`).toBe("/");

    const maxAge = attrs.has("max-age") ? (attrs.get("max-age") ?? "") : undefined;
    if (name === sessionName) {
      // mobile-v0.10.0 FleetCookiePolicy rejects Max-Age on fleet_console_session_<port>.
      expect(maxAge, `session cookie must not include Max-Age: ${raw}`).toBeUndefined();
    } else {
      expect(maxAge, `pairing cookie must include integer Max-Age: ${raw}`).toMatch(/^\d+$/u);
    }
    if (value === "") {
      expect(maxAge, `empty cookie value requires Max-Age=0: ${raw}`).toBe("0");
    }

    byName.set(name, { value, maxAge });
  }

  return { byName };
}

function createFakeConsoleRuntime(): unknown {
  const handlers = new Set<(event: unknown) => void>();
  return {
    carrierRuntime: {
      jobs: {
        streaming: {
          register(callback: (event: unknown) => void) {
            handlers.add(callback);
            return () => handlers.delete(callback);
          },
        },
      },
    },
    cleanup: vi.fn(async () => undefined),
  };
}
