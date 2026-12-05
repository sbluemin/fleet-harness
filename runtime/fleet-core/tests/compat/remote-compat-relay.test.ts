/**
 * Old-app compatibility pins for released Desktop shells (0.33.0–0.49.2) and Mobile apps
 * (0.9.0–0.10.0) across the remote-attach, roster, and sidebar-relay endpoints kept under
 * docs/arch-transition-contract.md §9 ("Remote attach and roster"):
 *   - GET/POST/PATCH/DELETE /api/v1/remote-hosts and POST /api/v1/remote-hosts/:id/probes
 *   - POST /api/v1/desktop/handoff
 *   - GET /api/v1/local-consoles
 *   - Remote POST /api/v1/commodore/create and PUT /api/v1/avatars
 *   - Live end-to-end routing of all 18 frozen /api/v1/console-sidebar/<operation> relays
 *     with pairing-only admission and monitoring read-only boundaries.
 *
 * External wire values (paths, methods, headers, cookie prefixes, body fields, error codes,
 * and the 18 sidebar operation names) are written as literal strings below rather than imported
 * from server or protocol constants so a server-side change cannot silently pass these pins.
 *
 * Non-dependence note: Desktop 0.33.0–0.49.2 and Mobile 0.7.0–0.10.0 never read `superseded`,
 * `control:changed`, or WebSocket close code `4002`; these tests do not depend on them.
 *
 * Retirement condition (docs/arch-transition-contract.md §9): this file may be removed when
 * compatibility for Desktop 0.49.2 and earlier (and Mobile 0.10.0 and earlier) is retired
 * together with `fleet-web/compat/desktop-legacy/`.
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readConsoleLockFile } from "@fleet-console/lifecycle";
import * as localConsoles from "../../core/host/bootstrap/local-consoles.js";
import { createConsoleServer, type ConsoleServer } from "../../core/host/bootstrap/server.js";

// Literal wire table pinned to released desktop-v0.49.2 (0.33.0–0.49.2) and mobile-v0.10.0 (0.9.0–0.10.0).
const OLD_DESKTOP_REMOTE_WIRE = {
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-bridge.ts:84,261-268,427-434;
  // console-section-controller.ts:299-306,422-461,863 (0.5.0–0.49.2; PATCH/DELETE/probes 0.27.0+)
  remoteHostsPath: "/api/v1/remote-hosts",
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-bridge.ts:74-82,140-157 (0.5.0–0.49.2)
  handoffPath: "/api/v1/desktop/handoff",
  // desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:422,442-444;
  // remote-bridge.ts:83,137,212-223 (0.5.0–0.49.2)
  localConsolesPath: "/api/v1/local-consoles",
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-access.ts:219-265 (0.5.0–0.49.2)
  joinPath: "/api/v1/join",
  // desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:274-294,320-353 (0.34.0–0.49.2)
  // mobile-v0.10.0:.../android/.../RosterHttp.kt:10-40; .../ios/Core/RemoteConnection.swift:67-113 (0.9.0–0.10.0)
  rosterPath: "/api/v1/console-roster",
  // desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:675-698 (0.38.0–0.49.2)
  commodoreCreatePath: "/api/v1/commodore/create",
  avatarsPath: "/api/v1/avatars",
  // desktop-v0.49.2:runtime/fleet-desktop/src/shell-network.ts:66 (0.37.1–0.49.2)
  pairingCookiePrefix: "fleet_console_pairing_",
  // desktop-v0.49.2:runtime/fleet-desktop/src/remote-bridge.ts:74-84,140-157,261-268
  errorUnauthorized: "unauthorized",
  errorMonitoringReadOnly: "monitoring_read_only",
  errorPairingTargetInvalid: "pairing_target_invalid",
  errorRemoteHostIsSelf: "remote_host_is_self",
  errorRemoteHostFingerprintMismatch: "remote_host_fingerprint_mismatch",
  errorRemoteHostUnreachable: "remote_host_unreachable",
  errorRemoteHostUnknown: "remote_host_unknown",
  errorRemoteHostLabelInvalid: "remote_host_label_invalid",
  // desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:708-756;
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/sidebar.ts:5-65 (0.42.0–0.49.2; 18 frozen operations)
  sidebarReads: [
    { name: "folders", method: "POST", path: "/api/v1/console-sidebar/folders" },
    { name: "runtime", method: "GET", path: "/api/v1/console-sidebar/runtime" },
    { name: "changes", method: "GET", path: "/api/v1/console-sidebar/changes" },
    { name: "deletePreview", method: "POST", path: "/api/v1/console-sidebar/deletePreview" },
    { name: "taskforces", method: "POST", path: "/api/v1/console-sidebar/taskforces" },
  ] as const,
  sidebarWrites: [
    { name: "folderGrant", method: "POST", path: "/api/v1/console-sidebar/folderGrant" },
    { name: "addTheater", method: "POST", path: "/api/v1/console-sidebar/addTheater" },
    { name: "alias", method: "POST", path: "/api/v1/console-sidebar/alias" },
    { name: "patch", method: "POST", path: "/api/v1/console-sidebar/patch" },
    { name: "archive", method: "POST", path: "/api/v1/console-sidebar/archive" },
    { name: "complete", method: "POST", path: "/api/v1/console-sidebar/complete" },
    { name: "createCommodore", method: "POST", path: "/api/v1/console-sidebar/createCommodore" },
    { name: "deleteCommodore", method: "POST", path: "/api/v1/console-sidebar/deleteCommodore" },
    { name: "groupCreate", method: "POST", path: "/api/v1/console-sidebar/groupCreate" },
    { name: "saveSettings", method: "POST", path: "/api/v1/console-sidebar/saveSettings" },
    { name: "taskforceCreate", method: "POST", path: "/api/v1/console-sidebar/taskforceCreate" },
    { name: "taskforceUpdate", method: "POST", path: "/api/v1/console-sidebar/taskforceUpdate" },
    { name: "taskforceDelete", method: "POST", path: "/api/v1/console-sidebar/taskforceDelete" },
  ] as const,
} as const;

const REMOTE_HOST = findBindableHost();
const BIND_HOST = REMOTE_HOST ?? "127.0.0.1";

const servers: ConsoleServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.stop();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { force: true, recursive: true });
  vi.restoreAllMocks();
});

describe.skipIf(REMOTE_HOST === null)("old Desktop 0.33.0-0.49.2 remote attach, local-consoles, handoff, and sidebar relay compatibility", () => {
  // Evidence: desktop-v0.49.2:runtime/fleet-desktop/src/remote-bridge.ts:84,261-268,427-434;
  // console-section-controller.ts:299-306,422-461,863.
  it("serves /api/v1/remote-hosts CRUD and /probes over HTTP with live TLS fingerprint verification for Desktop 0.33.0-0.49.2", async () => {
    const home = await startRemoteFixture();
    const target = await startRemoteFixture();
    const homeHeaders = { Origin: home.loopbackOrigin, "Content-Type": "application/json" };

    // Loopback GET starts empty; remote listener refuses GET /api/v1/remote-hosts.
    const initialList = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`);
    expect(initialList.status).toBe(200);
    expect(await initialList.json()).toEqual({ hosts: [] });

    const homeRemoteCookie = await joinRemote(home, "full", "remote-blocked");
    const remoteGet = await remoteHttp1(home, "GET", OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath, {
      headers: { Cookie: homeRemoteCookie },
    });
    expect(remoteGet.status).toBe(401);

    // Invalid link -> 400 pairing_target_invalid; self link -> 409 remote_host_is_self.
    const malformed = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ link: "https://not-a-fleet-link.invalid" }),
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorPairingTargetInvalid });

    const selfLink = await issueAccessLink(home, "full");
    const selfAdd = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ link: selfLink }),
    });
    expect(selfAdd.status).toBe(409);
    expect(await selfAdd.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorRemoteHostIsSelf });

    // Mismatched fingerprint against live target -> 409 remote_host_fingerprint_mismatch.
    const targetLink = await issueAccessLink(target, "full");
    const tamperedLink = tamperAccessLinkFingerprint(targetLink);
    const mismatchAdd = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ link: tamperedLink }),
    });
    expect(mismatchAdd.status).toBe(409);
    expect(await mismatchAdd.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorRemoteHostFingerprintMismatch });

    // Valid link -> 201 { host } with the fields Desktop reads for its pin ledger and sidebar.
    const added = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ link: targetLink }),
    });
    expect(added.status).toBe(201);
    const { host } = (await added.json()) as {
      readonly host: {
        readonly id: string;
        readonly origin: string;
        readonly label: string;
        readonly hostname: string;
        readonly port: number;
        readonly fingerprint: string;
      };
    };
    expect(typeof host.id).toBe("string");
    expect(host.origin).toBe(target.remoteOrigin);
    expect(host.hostname).toBe(BIND_HOST);
    expect(host.port).toBe(target.remotePort);
    expect(typeof host.label).toBe("string");
    expect(host.label.length).toBeGreaterThan(0);
    expect(host.fingerprint.length).toBeGreaterThan(0);

    // GET lists the saved host with the fields Desktop reads.
    const listed = await (await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`)).json() as {
      readonly hosts: readonly Record<string, unknown>[];
    };
    expect(listed.hosts).toHaveLength(1);
    expect(listed.hosts[0]).toMatchObject({
      id: host.id,
      origin: target.remoteOrigin,
      hostname: BIND_HOST,
      port: target.remotePort,
      fingerprint: host.fingerprint,
    });

    // POST /:id/probes while live & matching -> { reachable: true, trusted: true }.
    const liveProbe = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/${host.id}/probes`, {
      method: "POST",
      headers: homeHeaders,
    });
    expect(liveProbe.status).toBe(200);
    expect(await liveProbe.json()).toMatchObject({ reachable: true, trusted: true });

    // PATCH /:id renames the host label; empty label -> 400; unknown id -> 404.
    const renamed = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/${host.id}`, {
      method: "PATCH",
      headers: homeHeaders,
      body: JSON.stringify({ label: "Studio Mac" }),
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ host: { id: host.id, label: "Studio Mac" } });

    const badLabel = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/${host.id}`, {
      method: "PATCH",
      headers: homeHeaders,
      body: JSON.stringify({ label: "   " }),
    });
    expect(badLabel.status).toBe(400);
    expect(await badLabel.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorRemoteHostLabelInvalid });

    const unknownPatch = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/unknown-host`, {
      method: "PATCH",
      headers: homeHeaders,
      body: JSON.stringify({ label: "Nope" }),
    });
    expect(unknownPatch.status).toBe(404);
    expect(await unknownPatch.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorRemoteHostUnknown });

    // Rotate target identity -> probe reports { reachable: true, trusted: false }.
    const rotated = await fetch(`${target.loopbackOrigin}/api/v1/remote-identity/rotations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${target.lockToken}`, Origin: target.loopbackOrigin },
    });
    expect(rotated.status).toBe(200);
    const untrustedProbe = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/${host.id}/probes`, {
      method: "POST",
      headers: homeHeaders,
    });
    expect(untrustedProbe.status).toBe(200);
    expect(await untrustedProbe.json()).toMatchObject({ reachable: true, trusted: false });

    // Stop target -> probe reports { reachable: false, trusted: false }, and adding its link returns 502 remote_host_unreachable.
    await stopFixture(target);
    const offlineProbe = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/${host.id}/probes`, {
      method: "POST",
      headers: homeHeaders,
    });
    expect(offlineProbe.status).toBe(200);
    expect(await offlineProbe.json()).toMatchObject({ reachable: false, trusted: false });

    const offlineAdd = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ link: targetLink }),
    });
    expect(offlineAdd.status).toBe(502);
    expect(await offlineAdd.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorRemoteHostUnreachable });

    // DELETE /:id forgets the host -> 204; second DELETE -> 404.
    const removed = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/${host.id}`, {
      method: "DELETE",
      headers: { Origin: home.loopbackOrigin },
    });
    expect(removed.status).toBe(204);
    expect(await (await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`)).json()).toEqual({ hosts: [] });

    const removedAgain = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}/${host.id}`, {
      method: "DELETE",
      headers: { Origin: home.loopbackOrigin },
    });
    expect(removedAgain.status).toBe(404);
    expect(await removedAgain.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorRemoteHostUnknown });
  });

  // Evidence: desktop-v0.49.2:runtime/fleet-desktop/src/remote-bridge.ts:74-82,140-157.
  it("hands off remote host metadata and one-time token via POST /api/v1/desktop/handoff for Desktop 0.33.0-0.49.2", async () => {
    const home = await startRemoteFixture();
    const target = await startRemoteFixture();
    const targetLink = await issueAccessLink(target, "full");
    const targetPayload = decodeAccessLinkPayload(targetLink);
    const homeHeaders = { Origin: home.loopbackOrigin, "Content-Type": "application/json" };

    const added = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.remoteHostsPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ link: targetLink }),
    });
    expect(added.status).toBe(201);

    // 1st handoff delivers host metadata and the one-time token.
    const first = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.handoffPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ origin: target.remoteOrigin }),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      origin: target.remoteOrigin,
      hostname: BIND_HOST,
      port: target.remotePort,
      token: targetPayload.token,
    });

    // 2nd handoff keeps host metadata but returns token: null (one-time grant already consumed).
    const second = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.handoffPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ origin: target.remoteOrigin }),
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      origin: target.remoteOrigin,
      hostname: BIND_HOST,
      port: target.remotePort,
      token: null,
    });

    // Unknown origin -> 404 remote_host_unknown; foreign Origin -> 401; non-POST -> 405; remote listener -> 401.
    const unknown = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.handoffPath}`, {
      method: "POST",
      headers: homeHeaders,
      body: JSON.stringify({ origin: "https://192.0.2.99:50000" }),
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorRemoteHostUnknown });

    const foreignOrigin = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.handoffPath}`, {
      method: "POST",
      headers: { Origin: "http://foreign.invalid", "Content-Type": "application/json" },
      body: JSON.stringify({ origin: target.remoteOrigin }),
    });
    expect(foreignOrigin.status).toBe(401);

    const wrongMethod = await fetch(`${home.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.handoffPath}`);
    expect(wrongMethod.status).toBe(405);

    const homeRemoteCookie = await joinRemote(home, "full", "remote-handoff-denied");
    const remoteHandoff = await remoteHttp1(home, "POST", OLD_DESKTOP_REMOTE_WIRE.handoffPath, {
      headers: { Origin: home.remoteOrigin, Cookie: homeRemoteCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ origin: target.remoteOrigin }),
    });
    expect(remoteHandoff.status).toBe(401);
  });

  // Evidence: desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:422,442-444;
  // remote-bridge.ts:83,137,212-223.
  it("serves GET /api/v1/local-consoles on loopback and blocks it on the remote listener for Desktop 0.33.0-0.49.2", async () => {
    // Isolate from any real Console running on the host machine while pinning the exact HTTP contract fields.
    const spy = vi.spyOn(localConsoles, "listLocalConsoles").mockResolvedValue([
      { origin: "http://127.0.0.1:43123", version: "1.324.0-compat", owner: "cli", distro: null, state: "ready" },
      { origin: "http://127.0.0.1:43124", version: "1.324.0-compat", owner: "desktop", distro: "Ubuntu", state: "stopping" },
    ]);
    const fixture = await startRemoteFixture();

    const localGet = await fetch(`${fixture.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.localConsolesPath}`);
    expect(localGet.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    const localBody = (await localGet.json()) as { readonly consoles: readonly Record<string, unknown>[] };
    expect(localBody.consoles).toEqual([
      { origin: "http://127.0.0.1:43123", version: "1.324.0-compat", owner: "cli", distro: null, state: "ready" },
      { origin: "http://127.0.0.1:43124", version: "1.324.0-compat", owner: "desktop", distro: "Ubuntu", state: "stopping" },
    ]);

    const wrongMethod = await fetch(`${fixture.loopbackOrigin}${OLD_DESKTOP_REMOTE_WIRE.localConsolesPath}`, {
      method: "POST",
      headers: { Origin: fixture.loopbackOrigin },
    });
    expect(wrongMethod.status).toBe(405);

    // Remote listener must never expose loopback consoles even to an authenticated full session.
    const fullCookie = await joinRemote(fixture, "full", "remote-local-denied");
    const remoteGet = await remoteHttp1(fixture, "GET", OLD_DESKTOP_REMOTE_WIRE.localConsolesPath, {
      headers: { Cookie: fullCookie },
    });
    expect(remoteGet.status).toBe(401);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  // Evidence: desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:675-698.
  it("supports remote POST /api/v1/commodore/create and PUT /api/v1/avatars as called by Desktop 0.38.0-0.49.2 unified sidebar", async () => {
    const fixture = await startRemoteFixture();
    const fullCookie = await joinRemote(fixture, "full", "desktop-full");
    const monitorCookie = await joinRemote(fixture, "monitoring", "desktop-monitor");
    const pairingOnly = extractPairingCookie(fullCookie, fixture.remotePort);

    // Unauthenticated -> 401; monitoring session -> 403 monitoring_read_only.
    for (const [method, route, body] of [
      ["POST", OLD_DESKTOP_REMOTE_WIRE.commodoreCreatePath, JSON.stringify({ alias: "Blocked" })],
      ["PUT", OLD_DESKTOP_REMOTE_WIRE.avatarsPath, JSON.stringify({ mode: "set", key: "theater:commodore:none", base: 2, tone: "teal" })],
    ] as const) {
      const unauth = await remoteHttp1(fixture, method, route, {
        headers: { Origin: fixture.remoteOrigin, "Content-Type": "application/json" },
        body,
      });
      expect(unauth.status, `${method} ${route} unauth`).toBe(401);

      const mon = await remoteHttp1(fixture, method, route, {
        headers: { Origin: fixture.remoteOrigin, Cookie: monitorCookie, "Content-Type": "application/json" },
        body,
      });
      expect(mon.status, `${method} ${route} monitoring`).toBe(403);
      expect(JSON.parse(mon.body)).toMatchObject({ error: OLD_DESKTOP_REMOTE_WIRE.errorMonitoringReadOnly });
    }

    // Full session -> POST /api/v1/commodore/create returns { commodoreId }, PUT /api/v1/avatars saves look,
    // and GET /api/v1/console-roster reflects both.
    const created = await remoteHttp1(fixture, "POST", OLD_DESKTOP_REMOTE_WIRE.commodoreCreatePath, {
      headers: { Origin: fixture.remoteOrigin, Cookie: fullCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ alias: "Remote Created" }),
    });
    expect(created.status).toBe(200);
    const { commodoreId } = JSON.parse(created.body) as { readonly commodoreId?: unknown };
    expect(typeof commodoreId).toBe("string");
    expect((commodoreId as string).length).toBeGreaterThan(0);

    const painted = await remoteHttp1(fixture, "PUT", OLD_DESKTOP_REMOTE_WIRE.avatarsPath, {
      headers: { Origin: fixture.remoteOrigin, Cookie: fullCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "set", key: `theater:commodore:${commodoreId as string}`, base: 2, tone: "teal" }),
    });
    expect(painted.status).toBe(200);

    const roster = await remoteHttp1(fixture, "GET", OLD_DESKTOP_REMOTE_WIRE.rosterPath, {
      headers: { Origin: fixture.remoteOrigin, Cookie: pairingOnly },
    });
    expect(roster.status).toBe(200);
    const rosterBody = JSON.parse(roster.body) as {
      readonly v: number;
      readonly commodores: readonly { readonly id: string; readonly name: string; readonly look?: { readonly base: number; readonly tone: string } }[];
    };
    expect(rosterBody.v).toBe(1);
    expect(rosterBody.commodores).toContainEqual(
      expect.objectContaining({ id: commodoreId, name: "Remote Created", look: { base: 2, tone: "teal" } }),
    );
  });

  // Evidence: desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:708-756;
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/sidebar.ts:5-65 (18 frozen operations).
  it("routes all 18 frozen /api/v1/console-sidebar/<op> relays to live handlers with pairing-only admission and monitoring read-only boundary for Desktop 0.39.0-0.49.2", async () => {
    const fixture = await startRemoteFixture();

    // Enable the taskforce experiment on loopback so all 4 taskforce sidebar relays execute live.
    const { experiments } = (await (await fetch(`${fixture.loopbackOrigin}/api/v1/settings/global`)).json()) as {
      readonly experiments: Record<string, unknown>;
    };
    const enableTf = await fetch(`${fixture.loopbackOrigin}/api/v1/settings/global`, {
      method: "PUT",
      headers: { Origin: fixture.loopbackOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ experiments: { ...experiments, taskforce: true } }),
    });
    expect(enableTf.status).toBe(200);

    // Pair full + monitoring devices, extract pairing-only cookies, and revoke both active sessions
    // so every relay call below runs with ZERO active sessions (true pairing-only admission).
    const fullCookies = await joinRemote(fixture, "full", "sidebar-full");
    const monitorCookies = await joinRemote(fixture, "monitoring", "sidebar-monitor");
    const fullPairing = extractPairingCookie(fullCookies, fixture.remotePort);
    const monitorPairing = extractPairingCookie(monitorCookies, fixture.remotePort);
    const accessStatus = (await (await fetch(`${fixture.loopbackEndpoint}api/v1/access-links`)).json()) as {
      readonly devices: readonly { readonly sessionHandle: string | null }[];
    };
    for (const device of accessStatus.devices) {
      if (device.sessionHandle) {
        const res = await fetch(`${fixture.loopbackOrigin}/api/v1/access-sessions/${device.sessionHandle}`, {
          method: "DELETE",
          headers: { Origin: fixture.loopbackOrigin },
        });
        expect(res.status).toBe(204);
      }
    }

    const exercisedPaths = new Set<string>();
    const relay = (
      cookie: string,
      method: "GET" | "POST",
      reqPath: string,
      body?: unknown,
    ) => {
      if (cookie === fullPairing) exercisedPaths.add(reqPath.split("?")[0]!);
      return remoteHttp1(fixture, method, reqPath, {
        headers: {
          Origin: fixture.remoteOrigin,
          Cookie: cookie,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    };

    // 1. Every one of the 13 frozen write operations is refused 403 monitoring_read_only for a monitoring pairing.
    expect(OLD_DESKTOP_REMOTE_WIRE.sidebarReads.length + OLD_DESKTOP_REMOTE_WIRE.sidebarWrites.length).toBe(18);
    for (const op of OLD_DESKTOP_REMOTE_WIRE.sidebarWrites) {
      const denied = await relay(monitorPairing, op.method, op.path, {});
      expect(denied.status, `monitoring write ${op.name}`).toBe(403);
      expect(JSON.parse(denied.body), `monitoring write ${op.name}`).toMatchObject({
        error: OLD_DESKTOP_REMOTE_WIRE.errorMonitoringReadOnly,
      });
    }

    // 2. Exercise all 13 write operations live with full pairing-only cookie (proving each target route is wired).
    const c1Res = await relay(fullPairing, "POST", "/api/v1/console-sidebar/createCommodore", { alias: "Sidebar One" });
    expect(c1Res.status, "createCommodore #1").toBe(200);
    const c1 = (JSON.parse(c1Res.body) as { readonly commodoreId: string }).commodoreId;

    const c2Res = await relay(fullPairing, "POST", "/api/v1/console-sidebar/createCommodore", { alias: "Sidebar Two" });
    expect(c2Res.status, "createCommodore #2").toBe(200);
    const c2 = (JSON.parse(c2Res.body) as { readonly commodoreId: string }).commodoreId;

    const c3Res = await relay(fullPairing, "POST", "/api/v1/console-sidebar/createCommodore", { alias: "Sidebar Delete Me" });
    expect(c3Res.status, "createCommodore #3").toBe(200);
    const c3 = (JSON.parse(c3Res.body) as { readonly commodoreId: string }).commodoreId;

    const aliasRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/alias", { commodoreId: c1, alias: "Sidebar Renamed" });
    expect(aliasRes.status, "alias").toBe(200);

    const grantRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/folderGrant", { path: fixture.dir });
    expect(grantRes.status, "folderGrant").toBe(200);
    const { folderGrantId } = JSON.parse(grantRes.body) as { readonly folderGrantId: string };

    const addTheaterRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/addTheater", { commodoreId: c1, folderGrantId });
    expect(addTheaterRes.status, "addTheater").toBe(200);
    const { theaterId } = JSON.parse(addTheaterRes.body) as { readonly theaterId: string };

    const settingsBeforeRetired = await (await fetch(`${fixture.loopbackOrigin}/api/v1/settings/global`)).text();
    const groupRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/groupCreate", {
      commodoreId: c1,
      name: "Relay Group",
      color: "teal",
    });
    expect(groupRes.status, "groupCreate").toBe(410);
    expect(JSON.parse(groupRes.body)).toMatchObject({ error: "feature_retired_update_required", operation: "groupCreate" });

    const saveSettingsRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/saveSettings", {
      commanderKeepExpanded: false,
      commanderSort: { key: "name", direction: "asc", answerFirst: false, grouped: true },
    });
    expect(saveSettingsRes.status, "saveSettings").toBe(410);
    expect(JSON.parse(saveSettingsRes.body)).toMatchObject({ error: "feature_retired_update_required", operation: "saveSettings" });
    expect(await (await fetch(`${fixture.loopbackOrigin}/api/v1/settings/global`)).text()).toBe(settingsBeforeRetired);

    // Seed an objective on loopback (creating an objective is intentionally outside the 18 sidebar ops),
    // then patch, complete, and archive it via the frozen sidebar write relays.
    const createdObj = await fetch(`${fixture.loopbackOrigin}/api/v1/objectives/records`, {
      method: "POST",
      headers: { Origin: fixture.loopbackOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ commodoreId: c1, theaterId, title: "Relay Objective" }),
    });
    expect(createdObj.status).toBe(201);
    const { objectiveRecord } = (await createdObj.json()) as { readonly objectiveRecord: { readonly id: string } };

    const patchRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/patch", {
      objectiveId: objectiveRecord.id,
      patch: { title: "Relay Objective Patched" },
    });
    expect(patchRes.status, "patch").toBe(200);

    const completeRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/complete", {
      objectiveId: objectiveRecord.id,
    });
    expect(completeRes.status, "complete").toBe(200);

    const archiveRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/archive", {
      objectiveId: objectiveRecord.id,
    });
    expect(archiveRes.status, "archive").toBe(200);

    const tfCreateRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/taskforceCreate", {
      name: "Relay TF",
      topic: "Verify sidebar relay routing",
      members: [c1, c2],
    });
    expect(tfCreateRes.status, "taskforceCreate").toBe(200);
    const { taskforce } = JSON.parse(tfCreateRes.body) as { readonly taskforce: { readonly id: string } };

    const tfUpdateRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/taskforceUpdate", {
      taskforceId: taskforce.id,
      name: "Relay TF Updated",
    });
    expect(tfUpdateRes.status, "taskforceUpdate").toBe(200);

    const tfDeleteRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/taskforceDelete", {
      taskforceId: taskforce.id,
    });
    expect(tfDeleteRes.status, "taskforceDelete").toBe(200);

    // 3. Exercise all 5 frozen read operations with BOTH full and monitoring pairing-only cookies.
    for (const [label, pairing] of [["full", fullPairing], ["monitoring", monitorPairing]] as const) {
      const foldersRes = await relay(pairing, "POST", "/api/v1/console-sidebar/folders", { path: fixture.dir });
      expect(foldersRes.status, `folders (${label})`).toBe(200);

      const runtimeRes = await relay(pairing, "GET", "/api/v1/console-sidebar/runtime");
      expect(runtimeRes.status, `runtime (${label})`).toBe(200);
      expect(JSON.parse(runtimeRes.body)).toMatchObject({
        v: 1,
        writable: label === "full",
        groups: [],
        preferences: {
          sort: { key: "progress", direction: "desc", answerFirst: true, grouped: false },
          folds: { fresh: false, done: false, settled: false },
          keepExpanded: true,
          showSettled: true,
        },
      });

      // Passing after=999999 triggers immediate reset response instead of waiting 10s on long-poll.
      const changesRes = await relay(pairing, "GET", "/api/v1/console-sidebar/changes?after=999999");
      expect(changesRes.status, `changes (${label})`).toBe(200);

      const previewRes = await relay(pairing, "POST", "/api/v1/console-sidebar/deletePreview", { commodoreId: c3 });
      expect(previewRes.status, `deletePreview (${label})`).toBe(200);

      const tfListRes = await relay(pairing, "POST", "/api/v1/console-sidebar/taskforces", {});
      expect(tfListRes.status, `taskforces (${label})`).toBe(200);
    }

    // Current direct runtime route stays clean (no legacy compat groups/preferences injected).
    const directRuntime = await fetch(`${fixture.loopbackOrigin}/api/v1/console-roster/runtime`, {
      headers: { Origin: fixture.loopbackOrigin },
    });
    expect(directRuntime.status).toBe(200);
    const directBody = await directRuntime.json() as Record<string, unknown>;
    expect(directBody).not.toHaveProperty("groups");
    expect(directBody).not.toHaveProperty("preferences");

    // Complete the 13th write op (deleteCommodore) after deletePreview has read c3.
    const deleteRes = await relay(fullPairing, "POST", "/api/v1/console-sidebar/deleteCommodore", {
      commodoreId: c3,
      confirm: true,
      alias: "Sidebar Delete Me",
    });
    expect(deleteRes.status, "deleteCommodore").toBe(200);

    // Guarantee all 18 frozen operations in the literal table were exercised live.
    const expectedPaths = [
      ...OLD_DESKTOP_REMOTE_WIRE.sidebarReads.map((op) => op.path),
      ...OLD_DESKTOP_REMOTE_WIRE.sidebarWrites.map((op) => op.path),
    ].sort();
    expect([...exercisedPaths].sort()).toEqual(expectedPaths);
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

async function startRemoteFixture(): Promise<RemoteFixture> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-compat-relay-"));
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
  });
  servers.push(server);
  const loopbackEndpoint = await server.start({ dir, lockFile: path.join(dir, "console.lock") });
  const lock = readConsoleLockFile(path.join(dir, "console.lock"))!;
  const status = (await (await fetch(`${loopbackEndpoint}api/v1/access-links`)).json()) as {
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

async function stopFixture(fixture: RemoteFixture): Promise<void> {
  const index = servers.findIndex((entry) => entry === fixture.server);
  if (index !== -1) await servers.splice(index, 1)[0]!.stop();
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
  const code = parsed.searchParams.get("code");
  expect(code).toBeTruthy();
  return JSON.parse(Buffer.from(code!, "base64url").toString("utf8"));
}

function tamperAccessLinkFingerprint(link: string): string {
  const payload = decodeAccessLinkPayload(link);
  const hex = payload.fingerprint.replace(/:/gu, "").toUpperCase();
  const flipped = ((Number.parseInt(hex.slice(-2), 16) ^ 0xff) >>> 0).toString(16).padStart(2, "0").toUpperCase();
  const next = { ...payload, fingerprint: `${hex.slice(0, -2)}${flipped}` };
  return `fleet://join?code=${Buffer.from(JSON.stringify(next), "utf8").toString("base64url")}`;
}

async function joinRemote(fixture: RemoteFixture, access: "full" | "monitoring", device: string): Promise<string> {
  const token = decodeAccessLinkPayload(await issueAccessLink(fixture, access)).token;
  const res = await remoteHttp1(fixture, "POST", OLD_DESKTOP_REMOTE_WIRE.joinPath, {
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ token, device }),
  });
  expect(res.status).toBeGreaterThanOrEqual(200);
  expect(res.status).toBeLessThan(300);
  return res.setCookies.map((header) => header.split(";")[0]!).join("; ");
}

function extractPairingCookie(cookieHeader: string, port: number): string {
  const prefix = `${OLD_DESKTOP_REMOTE_WIRE.pairingCookiePrefix}${port}=`;
  const found = cookieHeader.split("; ").find((part) => part.startsWith(prefix));
  expect(found, `missing pairing cookie ${prefix}`).toBeTruthy();
  return found!;
}

function remoteHttp1(
  fixture: RemoteFixture,
  method: string,
  reqPath: string,
  options: { readonly headers?: Record<string, string>; readonly body?: string } = {},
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
          Host: `${BIND_HOST}:${fixture.remotePort}`,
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
