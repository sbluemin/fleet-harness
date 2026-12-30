import { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { DESKTOP_BROWSER_EVENTS_PATH, DESKTOP_BROWSER_OWNER_HEADER, DESKTOP_BROWSER_RELAY_PATH, DESKTOP_BROWSER_VIEW_HEADER, DESKTOP_BROWSER_VIEWER_EVENTS_PATH, DESKTOP_BROWSER_VIEWER_PATH, DESKTOP_DEVELOPMENT_ENV, DESKTOP_LOCAL_KEY_ENV, DESKTOP_LOCAL_KEY_REQUIRED, LOCAL_KEY_HEADER, DESKTOP_OWNER_KIND_ENV, DESKTOP_OWNER_ID_ENV, DESKTOP_PROTOCOL_VERSION_ENV, DESKTOP_PROTOCOL_VERSION, DESKTOP_RESOURCE_ROOT_ENV } from "@fleet-console/protocol/desktop";
import { UPDATE_MANAGER_ENV, UPDATE_MANAGER_LEASE_HEADER, UPDATE_MANAGER_PATH, type UpdateManagerLease } from "@fleet-console/protocol/features/updates/shared/manager";
import { parseConsoleUpdateApplyResponse, parseConsoleUpdateProgress, type ConsoleUpdatePolicy } from "@fleet-console/protocol/features/updates/shared/contract";
import { DESKTOP_MACHINES_PATH, MACHINE_SESSION_LOST, MACHINE_TUNNEL_ACCESS_HEADER, MACHINE_TUNNEL_END_PATH, MACHINE_TUNNEL_FLEET_PATH, MACHINE_TUNNEL_PROTOCOL, MACHINE_TUNNEL_SOCKET_HEADER, MACHINE_TUNNEL_VIEWER_HEADER, MACHINES_PATH, RELAY_SESSIONS_PATH, RELAYED_REQUEST_HEADER } from "@fleet-console/protocol/remote/machines";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import { PassThrough, Writable, type Readable } from "node:stream";
import tls from "node:tls";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { readConsoleLockFile } from "@fleet-console/lifecycle";
import { PAIRED_DEVICE_LIMIT } from "../features/remote-access/host/paired-devices.js";
import * as remoteAuth from "../features/remote-access/host/auth.js";
import * as objectivesHost from "../features/objectives/host/index.js";
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR, API_CONTRACT_PATH } from "@fleet-console/protocol/api/contract";
import { EVENTS_TICKET_PATH, EVENTS_WS_PATH, parseConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import { PRESENCE_NEGOTIATION_HEADER } from "@fleet-console/protocol/foundation/presence/contract";
import { CONSOLE_ROSTER_BOARDS_PATH, CONSOLE_ROSTER_PATH, UNIFIED_SIDEBAR_PATH, isConsoleRosterSummary, readConsoleRosterBoard, type UnifiedSidebarLayout } from "@fleet-console/protocol/desktop/console-section";
import { FLEET_SIDEBAR_PATH, fleetSidebarPlacement, UNIFIED_SIDEBAR_COMMANDS_QUERY, type FleetSidebarPlacement } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { consoleRosterCommanders, consoleRosterLook, consoleRosterPreview, consoleRosterRun, consoleRosterSections, type RosterCommanderSource } from "../features/commodore/host/roster.js";
import { normalizeFingerprint } from "../features/remote-access/host/remote-identity.js";
import { parseAccessLink } from "../features/remote-access/host/access-link.js";
import { createConsoleServer, type ConsoleServer, type ConsoleServerDeps } from "../core/host/bootstrap/server.js";
import type { ConsoleRemoteAccessSettings } from "../features/settings/host/settings-domain.js";
import * as browserMcpModule from "../features/browser/host/mcp.js";
import * as chromeRelayModule from "../features/browser/host/chrome-relay.js";
import * as computerUseMcp from "../features/computer-use/host/mcp.js";
import * as fleetHelper from "../features/computer-use/runtime/fleet-helper.js";
import type { ComputerUseWindowState } from "../features/computer-use/runtime/platform.js";
import { REMOTE_PREVIEW_FRAME_PATH, REMOTE_PREVIEW_STATE_EVENT, REMOTE_PREVIEW_VIEWERS_EVENT } from "@fleet-console/protocol/features/computer-use/shared/remote-preview";

// 원격 리스너는 자기 인증서로만 신원을 증명한다. 링크가 실어 나른 지문으로 검증해야
// 하므로, 테스트 클라이언트도 CA가 아니라 지문으로 서버를 확인한다.
//
// 루프백은 원격 바인드 주소로 거부되고(같은 포트를 이미 쓰는 리스너와도 충돌한다) 별칭
// 루프백은 바인드되지 않는 플랫폼이 있어, 이 머신이 실제로 가진 비내부 IPv4를 쓴다.
// 그런 주소가 없으면 원격을 열 수 없으므로 조용히 통과시키지 않고 눈에 띄게 건너뛴다.
const REMOTE_HOST = findBindableHost();
const BIND_HOST = REMOTE_HOST ?? "127.0.0.1";

function findBindableHost(): string | null {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return null;
}

interface Fixture {
  readonly dir: string;
  readonly server: ConsoleServer;
  readonly loopbackEndpoint: string;
  readonly remotePort: number;
  readonly lockToken: string;
  readonly fingerprint: string;
}

const servers: ConsoleServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.stop();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { force: true, recursive: true });
  vi.restoreAllMocks();
});

describe.skipIf(REMOTE_HOST === null)("remote access listener", () => {
  it("stays closed until remote access is enabled", async () => {
    const fixture = await startFixture({ remote: false });

    const response = await fetch(`${fixture.loopbackEndpoint}api/v1/access-links`, {
      method: "POST",
      headers: { Authorization: `Bearer ${fixture.lockToken}` },
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "remote_access_disabled" });
  });

  it("serves the remote listener over tls with the fingerprint the link advertises", async () => {
    const fixture = await startFixture({ remote: true });
    const link = await createLink(fixture);
    const parsed = parseAccessLink(link);

    const presented = await readPresentedCertificateFingerprint(fixture.remotePort);

    expect(normalizeFingerprint(parsed.fingerprint)).toBe(normalizeFingerprint(presented));
    expect(parsed.origin).toBe(`https://${BIND_HOST}:${fixture.remotePort}`);
  });

  it("runs approved Computer Use across full and monitoring joins without widening remote writes", async () => {
    const mcpFactory = vi.spyOn(computerUseMcp, "createComputerUseMcpHost");
    // Hold one native response on demand; exercise the real service, Objective MCP, approval, and TLS listeners.
    let hold: { entered: () => void; release: Promise<void> } | undefined;
    let listed = false;
    const selected = { pid: 5, windowId: 10, processStartedAt: 100, app: "Fixture", bundleId: "example.fixture", bundlePath: "/fixture.app", title: "Fixture window", frame: { x: 0, y: 0, w: 100, h: 100 }, front: false, hidden: false, minimized: false, onCurrentSpace: true, engine: "appkit" } satisfies fleetHelper.HelperWindow;
    let windowState: ComputerUseWindowState = { identity: "unknown", onscreen: false };
    const spawnHelper = vi.fn(() => {
      const child = new ChildProcess();
      const stdout = new PassThrough();
      const reply = async ({ id, method }: { id: number; method: string }) => {
        if (method === "windows" && hold) {
          const waiting = hold;
          hold = undefined;
          waiting.entered();
          await waiting.release;
        }
        const result = method === "hello" ? { protocol: 1, permissions: { accessibility: true, screenRecording: true }, selfCheck: { ok: true } }
          : method === "windows" ? { windows: listed ? [selected] : [] }
          : method === "snapshot" ? { window: selected, elements: [], omitted: 0, complete: true } : {};
        stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
        if (method === "shutdown") child.emit("close", 0, null);
      };
      Object.assign(child, { stdout, stdin: new Writable({ write(chunk, _encoding, callback) {
        void reply(JSON.parse(String(chunk)));
        callback();
      } }) });
      return child;
    });
    vi.spyOn(fleetHelper, "createFleetComputerUsePlatform").mockReturnValue({
      supported: () => true,
      host: () => ({ status: "connected", platform: "darwin", osRelease: "25.5.0", hostLabel: null }),
      inspectInstallation: async () => true,
      createClient: () => new fleetHelper.FleetHelperClient(spawnHelper),
      readPermissions: async () => ({ accessibility: true, screenRecording: true }),
      windowState: async () => windowState, captureStill: async () => null, resolveApp: async () => ({ error: "exact_target_required" }),
      openApp: async () => ({ requestDispatched: false, windowReady: false }), openPrivacySettings: async () => false,
      preparePaste: async () => { throw new Error("unexpected clipboard request"); },
    });
    const fixture = await startFixture({ remote: true });
    const origin = new URL(fixture.loopbackEndpoint).origin;
    const local = (route: string, method: string, body: unknown) => fetch(`${origin}/api/v1/${route}`, {
      method, headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const { experiments } = await (await fetch(`${origin}/api/v1/settings/global`)).json() as { experiments: Record<string, unknown> };
    expect((await local("settings/global", "PUT", { experiments: { ...experiments, computerUse: true } })).status).toBe(200);
    const { commodoreId } = await (await local("commodore/create", "POST", { alias: "Computer Use fixture" })).json() as { commodoreId: string };
    const { folderGrantId } = await (await local("theaters/folder-grants", "POST", { path: fixture.dir })).json() as { folderGrantId: string };
    const added = await local("commodore/theaters/add", "POST", { commodoreId, folderGrantId });
    expect(added.status).toBe(200);
    const { theaterId } = await added.json() as { theaterId: string };
    const record = await local("objectives/records", "POST", { commodoreId, theaterId, title: "Computer Use fixture" });
    expect(record.status).toBe(201);
    const { objectiveRecord } = await record.json() as { objectiveRecord: { id: string } };
    const connection = mcpFactory.mock.results[0]!.value.connect();
    const { servers: endpoints } = await connection.getEndpoint();
    const [{ token }] = connection.issueSessionToken({ label: objectiveRecord.id, cwd: fixture.dir });
    const call = (name = "computer_apps", args: Record<string, unknown> = {}) => fetch(endpoints[0]!.url, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }).then(async (res) => ((await res.json()) as { result?: unknown }).result);
    const monitor = await joinAs(fixture, "monitoring", "Read-only device");
    const initial = call();
    const monitorEvents = await openRemoteEvents(fixture, monitor);
    const { requests } = await monitorEvents.waitFor("objective-use:state", (data) => data.requests?.length === 1);
    const answer = JSON.stringify({ id: requests[0].id, decision: "always" });
    const headers = { origin: `https://${BIND_HOST}:${fixture.remotePort}` };
    expect(spawnHelper).not.toHaveBeenCalled();
    for (const [route, payload] of [
      ["/api/v1/approvals/answer", answer],
      ["/api/v1/commodore/message", JSON.stringify({ commodoreId, text: "test" })],
      ["/api/v1/agent/ticket", JSON.stringify({ objectiveId: objectiveRecord.id, channel: "chat" })],
    ] as const) {
      const denied = await remoteRequest(fixture, "POST", route, payload, monitor, headers);
      expect(denied.status).toBe(403);
      expect(JSON.parse(denied.body)).toEqual({ error: "monitoring_read_only" });
    }
    // 403 거절은 세션을 끊지 않는다 — 같은 monitoring 세션의 읽기는 그대로 200이다.
    expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, monitor, headers)).status).toBe(200);
    // 미인증·오류 쿠키는 유효 경로와 무관하게 모두 동일한 401이다(403 구분은 유효 자격에만 보인다).
    for (const badCookie of [undefined, `fleet_console_pairing_${fixture.remotePort}=invalid`]) {
      for (const route of ["/api/v1/approvals/answer", "/api/v1/agent/ticket", "/api/v1/console-sidebar/alias"]) {
        const unauth = await remoteRequest(fixture, "POST", route, "{}", badCookie, headers);
        expect(unauth.status).toBe(401);
        expect(JSON.parse(unauth.body)).toEqual({ error: "unauthorized" });
      }
    }
    monitorEvents.close();
    const full = await joinAs(fixture, "full", "Full-access device");
    expect((await remoteRequest(fixture, "POST", "/api/v1/approvals/answer", answer, full, headers)).status).toBe(200);
    const success = { content: [{ type: "text", text: "No matching apps or windows." }] };
    await expect(initial).resolves.toMatchObject(success);
    for (const [method, route] of [["GET", "/api/v1/computer-use"], ["POST", "/api/v1/computer-use/stop-operator"], ["POST", "/api/v1/computer-use/privacy-settings"], ["GET", "/api/v1/desktop/computer-capture"]] as const) {
      expect((await remoteRequest(fixture, method, route, undefined, full, headers)).status).toBe(404);
    }
    expect((await remoteRequest(fixture, "PUT", "/api/v1/settings/global", JSON.stringify({ experiments: { ...experiments, computerUse: false } }), full, headers)).status).toBe(403);
    const deferred = (): { promise: Promise<void>; resolve: () => void } => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      return { promise, resolve };
    };
    for (const access of ["monitoring", "full"]) {
      const entered = deferred();
      const release = deferred();
      hold = { entered: entered.resolve, release: release.promise };
      const inFlight = call();
      try {
        await Promise.race([entered.promise, inFlight.then(() => { throw new Error("Computer Use returned before reaching the helper"); })]);
        await joinAs(fixture, access, `Joining ${access} device`);
      } finally { release.resolve(); }
      await expect(inFlight).resolves.toMatchObject(success);
      await expect(call()).resolves.toMatchObject(success);
    }
    // Exercise the real host snapshot/SSE and hub through the Desktop and full-remote listeners.
    const viewer = await joinAs(fixture, "full", "Preview viewer");
    const desktopEvents = await openLoopbackEvents(fixture, undefined, true);
    const viewerEvents = await openRemoteEvents(fixture, viewer);
    try {
      listed = true;
      await expect(call()).resolves.toMatchObject({ content: [{ type: "text", text: expect.stringContaining('w1 "Fixture window"') }] });
      await expect(call("computer_state", { window: "w1" })).resolves.not.toMatchObject({ isError: true });
      const initialCapture = await desktopEvents.waitFor("computer-capture:state", (data) => data.target?.offscreen === false);
      const id = initialCapture.target.id;
      const localUse = await (await fetch(`${origin}/api/v1/objective-use`)).json();
      expect(localUse).toMatchObject({ computerOperators: [expect.objectContaining({ objectiveId: objectiveRecord.id, id: expect.any(String) })] });
      const remoteUse = await remoteRequest(fixture, "GET", "/api/v1/objective-use", undefined, viewer, headers);
      expect(remoteUse.status).toBe(200);
      expect(JSON.parse(remoteUse.body)).not.toHaveProperty("computerOperators");
      expect(await viewerEvents.waitFor("objective-use:state", () => true)).not.toHaveProperty("computerOperators");
      expect((await local("computer-use/stop-operator", "POST", {})).status).toBe(400);
      expect((await local("computer-use/stop-operator", "POST", { id: "stale" })).status).toBe(404);
      expect(await (await fetch(`${origin}/api/v1/objective-use`)).json()).toEqual(localUse);
      const initialRemote = await viewerEvents.waitFor(REMOTE_PREVIEW_STATE_EVENT, (data) => data.target?.id === id);
      expect(initialRemote).toMatchObject({ sending: true, target: { id } });

      const readFrame = () => remoteRequest(fixture, "GET", REMOTE_PREVIEW_FRAME_PATH, undefined, viewer, headers);
      const watching = readFrame();
      void watching.catch(() => undefined);
      await desktopEvents.waitFor(REMOTE_PREVIEW_VIEWERS_EVENT, (data) => data.count === 1);
      // 최소화는 Windows 헬퍼만 싣고, 화면 밖일 때만 카드에 실린다. 원격 full에는 최소화 여부만 새 상태로 알린다.
      let remoteMinimized = false;
      for (const { onscreen, minimized } of [{ onscreen: false, minimized: false }, { onscreen: false, minimized: true }, { onscreen: true, minimized: true }]) {
        const previewEvents = viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT);
        windowState = { identity: "matches", onscreen, ...(minimized ? { minimized } : {}) };
        const reading = await (await fetch(`${origin}/api/v1/desktop/computer-capture`)).json() as { target: { id: string; offscreen: boolean; minimized?: boolean } };
        expect(reading.target).toMatchObject({ id, offscreen: !onscreen });
        const expected = !onscreen && minimized;
        expect(reading.target.minimized === true).toBe(expected);
        if (expected !== remoteMinimized) {
          await viewerEvents.waitFor(REMOTE_PREVIEW_STATE_EVENT, () => viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT) > previewEvents);
          expect(viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT)).toBe(previewEvents + 1);
          const state = viewerEvents.last(REMOTE_PREVIEW_STATE_EVENT);
          expect(state).toMatchObject({ sending: true, target: { id } });
          expect(state.target.minimized === true).toBe(expected);
          remoteMinimized = expected;
        } else {
          expect(viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT)).toBe(previewEvents);
        }
      }
      // 느린 헬퍼(시간 초과·조회 불가)는 판정이 아니다 — 최소화된 대상을 화면 위로 뒤집지 않고, 원격에도 새 상태를 보내지 않는다.
      const beforeMinimize = viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT);
      windowState = { identity: "matches", onscreen: false, minimized: true };
      await (await fetch(`${origin}/api/v1/desktop/computer-capture`)).json();
      await viewerEvents.waitFor(REMOTE_PREVIEW_STATE_EVENT, () => viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT) > beforeMinimize);
      expect(viewerEvents.last(REMOTE_PREVIEW_STATE_EVENT).target.minimized).toBe(true);
      const beforeUnknown = viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT);
      windowState = { identity: "unknown", onscreen: false };
      const held = await (await fetch(`${origin}/api/v1/desktop/computer-capture`)).json() as { target: { id: string; offscreen: boolean; minimized?: boolean } };
      expect(held.target).toMatchObject({ id, offscreen: true, minimized: true });
      expect(viewerEvents.seen(REMOTE_PREVIEW_STATE_EVENT)).toBe(beforeUnknown);
    } finally {
      desktopEvents.close();
      viewerEvents.close();
    }
    expect(spawnHelper).toHaveBeenCalledTimes(1);
  });

  it("exposes computerOperators without apps and individual stop only to full remote mobile sessions", async () => {
    const mcpFactory = vi.spyOn(computerUseMcp, "createComputerUseMcpHost");
    const windows: fleetHelper.HelperWindow[] = [
      { pid: 10, windowId: 101, processStartedAt: 100, app: "Notes", bundleId: "com.example.notes", bundlePath: "/Applications/Notes.app", appKey: "app:/Applications/Notes.app", title: "Notes window", frame: { x: 0, y: 0, w: 100, h: 100 }, front: false, hidden: false, minimized: false, onCurrentSpace: true, engine: "appkit" },
      { pid: 20, windowId: 201, processStartedAt: 100, app: "Safari", bundleId: "com.example.safari", bundlePath: "/Applications/Safari.app", appKey: "app:/Applications/Safari.app", title: "Safari window", frame: { x: 0, y: 0, w: 100, h: 100 }, front: false, hidden: false, minimized: false, onCurrentSpace: true, engine: "appkit" },
    ];
    const spawnHelper = vi.fn(() => {
      const child = new ChildProcess();
      const stdout = new PassThrough();
      const reply = async ({ id, method, params }: { id: number; method: string; params?: { windowId?: number } }) => {
        const window = windows.find((entry) => entry.windowId === params?.windowId) ?? windows[0]!;
        const result = method === "hello" ? { protocol: 1, appConcurrency: true, permissions: { accessibility: true, screenRecording: true }, selfCheck: { ok: true } }
          : method === "windows" ? { windows }
          : method === "snapshot" ? { window, elements: [], omitted: 0, complete: true } : {};
        stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
        if (method === "shutdown") child.emit("close", 0, null);
      };
      Object.assign(child, { stdout, stdin: new Writable({ write(chunk, _encoding, callback) {
        void reply(JSON.parse(String(chunk)));
        callback();
      } }) });
      return child;
    });
    vi.spyOn(fleetHelper, "createFleetComputerUsePlatform").mockReturnValue({
      supported: () => true,
      host: () => ({ status: "connected", platform: "darwin", osRelease: "25.5.0", hostLabel: null }),
      inspectInstallation: async () => true,
      createClient: () => new fleetHelper.FleetHelperClient(spawnHelper),
      readPermissions: async () => ({ accessibility: true, screenRecording: true }),
      windowState: async () => ({ identity: "matches", onscreen: true }), captureStill: async () => null,
      resolveApp: async () => ({ error: "exact_target_required" }),
      openApp: async () => ({ requestDispatched: false, windowReady: false }), openPrivacySettings: async () => false,
      preparePaste: async () => { throw new Error("unexpected clipboard request"); },
    });
    const fixture = await startFixture({ remote: true });
    const origin = new URL(fixture.loopbackEndpoint).origin;
    const remoteOrigin = `https://${BIND_HOST}:${fixture.remotePort}`;
    const local = (route: string, method: string, body: unknown) => fetch(`${origin}/api/v1/${route}`, {
      method, headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const { experiments } = await (await fetch(`${origin}/api/v1/settings/global`)).json() as { experiments: Record<string, unknown> };
    expect((await local("settings/global", "PUT", { experiments: { ...experiments, computerUse: true } })).status).toBe(200);
    const { commodoreId } = await (await local("commodore/create", "POST", { alias: "Mobile stop fixture" })).json() as { commodoreId: string };
    const { folderGrantId } = await (await local("theaters/folder-grants", "POST", { path: fixture.dir })).json() as { folderGrantId: string };
    const { theaterId } = await (await local("commodore/theaters/add", "POST", { commodoreId, folderGrantId })).json() as { theaterId: string };
    const { objectiveRecord: objA } = await (await local("objectives/records", "POST", { commodoreId, theaterId, title: "Operator A" })).json() as { objectiveRecord: { id: string } };
    const { objectiveRecord: objB } = await (await local("objectives/records", "POST", { commodoreId, theaterId, title: "Operator B" })).json() as { objectiveRecord: { id: string } };

    const connection = mcpFactory.mock.results[0]!.value.connect();
    const { servers: endpoints } = await connection.getEndpoint();
    const [{ token: tokenA }] = connection.issueSessionToken({ label: objA.id, cwd: fixture.dir });
    const [{ token: tokenB }] = connection.issueSessionToken({ label: objB.id, cwd: fixture.dir });
    const callAs = (token: string, name: string, args: Record<string, unknown> = {}) => fetch(endpoints[0]!.url, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }).then(async (res) => ((await res.json()) as { result?: { content?: { text?: string }[]; isError?: boolean } }).result);

    const monitorMobile = await joinAs(fixture, "monitoring", "Monitoring Phone");
    const fullMobile = await joinAs(fixture, "full", "Full Phone");
    const fullWeb = await joinAs(fixture, "full", "Full Web");
    const fullDesktop = await joinAs(fixture, "full", "Full Desktop");

    // Approve both operators and have each lease a distinct app concurrently.
    const approve = async (token: string) => {
      const pending = callAs(token, "computer_apps");
      const deadline = Date.now() + 5000;
      let requestId: string | undefined;
      while (!requestId && Date.now() < deadline) {
        const snapshot = await (await fetch(`${origin}/api/v1/objective-use`)).json() as { requests?: { id: string }[] };
        requestId = snapshot.requests?.[0]?.id;
        if (!requestId) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(requestId).toBeDefined();
      expect((await local("approvals/answer", "POST", { id: requestId, decision: "always" })).status).toBe(200);
      return await pending;
    };
    const listA = await approve(tokenA);
    const listB = await approve(tokenB);
    const winId = (text: string | undefined, title: string) => new RegExp(`^(w\\d+) "${title}"`, "mu").exec(text ?? "")![1]!;
    expect((await callAs(tokenA, "computer_state", { window: winId(listA?.content?.[0]?.text, "Notes window") }))?.isError).not.toBe(true);
    expect((await callAs(tokenB, "computer_state", { window: winId(listB?.content?.[0]?.text, "Safari window") }))?.isError).not.toBe(true);

    const iosHeaders = { origin: remoteOrigin, [PRESENCE_NEGOTIATION_HEADER]: "1/ios" };
    const androidHeaders = { origin: remoteOrigin, [PRESENCE_NEGOTIATION_HEADER]: "1/android" };
    const webHeaders = { origin: remoteOrigin, [PRESENCE_NEGOTIATION_HEADER]: "1/browser;key=web_prof_1234" };
    const desktopHeaders = { origin: remoteOrigin, "user-agent": "Electron/42", [PRESENCE_NEGOTIATION_HEADER]: "1/desktop" };

    // 1. GET /api/v1/objective-use by audience.
    const localUse = await (await fetch(`${origin}/api/v1/objective-use`)).json() as { computerOperators: Array<{ id: string; objectiveId: string | null; commodoreId: string | null; actor: string; apps?: string[] }> };
    expect(localUse.computerOperators).toHaveLength(2);
    expect(localUse.computerOperators.find((op) => op.objectiveId === objA.id)?.apps).toEqual(["Notes"]);
    expect(localUse.computerOperators.find((op) => op.objectiveId === objB.id)?.apps).toEqual(["Safari"]);

    for (const mobileHeaders of [iosHeaders, androidHeaders]) {
      const mobileUseRes = await remoteRequest(fixture, "GET", "/api/v1/objective-use", undefined, fullMobile, mobileHeaders);
      expect(mobileUseRes.status).toBe(200);
      const mobileUse = JSON.parse(mobileUseRes.body) as { computerOperators: Array<Record<string, unknown>>; computer: string[]; computerActor: string | null };
      expect(mobileUse.computerOperators).toHaveLength(2);
      expect(new Set(mobileUse.computer)).toEqual(new Set([objA.id, objB.id]));
      expect(mobileUse.computerActor).toBeNull();
      for (const op of mobileUse.computerOperators) {
        expect(Object.keys(op).sort()).toEqual(["actor", "commodoreId", "id", "objectiveId"]);
        expect(op).not.toHaveProperty("apps");
      }
    }

    for (const [cookie, extra] of [
      [fullWeb, webHeaders],
      [fullWeb, { origin: remoteOrigin }],
      [fullDesktop, desktopHeaders],
      [monitorMobile, iosHeaders],
    ] as const) {
      const res = await remoteRequest(fixture, "GET", "/api/v1/objective-use", undefined, cookie, extra);
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).not.toHaveProperty("computerOperators");
    }

    // 2. Event streams (WS + legacy SSE): initial snapshot and live broadcast per audience.
    const iosWs = await openRemoteEventWs(fixture, fullMobile, iosHeaders);
    const androidSse = await openRemoteEvents(fixture, fullMobile, "/api/v1/objectives/events", false, androidHeaders);
    const webWs = await openRemoteEventWs(fixture, fullWeb, webHeaders);
    const desktopWs = await openRemoteEventWs(fixture, fullDesktop, desktopHeaders);
    const monitorWs = await openRemoteEventWs(fixture, monitorMobile, iosHeaders);
    try {
      const iosInitial = await iosWs.waitFor("objective-use:state", (data) => Array.isArray(data.computerOperators) && data.computerOperators.length === 2);
      const androidInitial = await androidSse.waitFor("objective-use:state", (data) => Array.isArray(data.computerOperators) && data.computerOperators.length === 2);
      for (const snap of [iosInitial, androidInitial]) {
        for (const op of snap.computerOperators as Array<Record<string, unknown>>) {
          expect(Object.keys(op).sort()).toEqual(["actor", "commodoreId", "id", "objectiveId"]);
          expect(op).not.toHaveProperty("apps");
        }
      }
      expect(await webWs.waitFor("objective-use:state", () => true)).not.toHaveProperty("computerOperators");
      expect(await desktopWs.waitFor("objective-use:state", () => true)).not.toHaveProperty("computerOperators");
      expect(await monitorWs.waitFor("objective-use:state", () => true)).not.toHaveProperty("computerOperators");

      const opA = (iosInitial.computerOperators as Array<{ id: string; objectiveId: string | null }>).find((op) => op.objectiveId === objA.id)!;
      const opB = (iosInitial.computerOperators as Array<{ id: string; objectiveId: string | null }>).find((op) => op.objectiveId === objB.id)!;

      // 3. Other computer-use routes remain 404 even for full remote mobile.
      for (const [method, route] of [
        ["GET", "/api/v1/computer-use"],
        ["POST", "/api/v1/computer-use/permission-request"],
        ["GET", "/api/v1/computer-use/stop-operator"],
      ] as const) {
        expect((await remoteRequest(fixture, method, route, method === "POST" ? "{}" : undefined, fullMobile, iosHeaders)).status).toBe(404);
      }

      // 4. stop-operator authorization gates: exact Origin, monitoring 403, web/desktop 404, invalid/unknown id.
      expect((await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({ id: opA.id }), fullMobile, { [PRESENCE_NEGOTIATION_HEADER]: "1/ios" })).status).toBe(403);
      expect((await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({ id: opA.id }), fullMobile, { origin: "https://evil.example", [PRESENCE_NEGOTIATION_HEADER]: "1/ios" })).status).toBe(403);
      const monitorStop = await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({ id: opA.id }), monitorMobile, iosHeaders);
      expect(monitorStop.status).toBe(403);
      expect(JSON.parse(monitorStop.body)).toEqual({ error: "monitoring_read_only" });
      for (const [cookie, extra] of [
        [fullWeb, webHeaders],
        [fullWeb, { origin: remoteOrigin }],
        [fullDesktop, desktopHeaders],
      ] as const) {
        expect((await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({ id: opA.id }), cookie, extra)).status).toBe(404);
      }
      expect((await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({}), fullMobile, iosHeaders)).status).toBe(400);
      const missingStop = await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({ id: "missing-op" }), fullMobile, iosHeaders);
      expect(missingStop.status).toBe(404);
      expect(JSON.parse(missingStop.body)).toEqual({ error: "operator_not_found" });

      // 5. Full mobile stops Operator A only; Operator B continues using Computer Use and broadcasts update.
      const stopA = await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({ id: opA.id }), fullMobile, iosHeaders);
      expect(stopA.status).toBe(200);
      expect(JSON.parse(stopA.body)).toEqual({ ok: true });

      const afterStopIos = await iosWs.waitFor("objective-use:state", (data) => Array.isArray(data.computerOperators) && data.computerOperators.length === 1);
      const afterStopAndroid = await androidSse.waitFor("objective-use:state", (data) => Array.isArray(data.computerOperators) && data.computerOperators.length === 1);
      expect(afterStopIos.computerOperators).toEqual([{ id: opB.id, objectiveId: objB.id, commodoreId: null, actor: objB.id }]);
      expect(afterStopAndroid.computerOperators).toEqual([{ id: opB.id, objectiveId: objB.id, commodoreId: null, actor: objB.id }]);
      expect((afterStopIos.computerOperators as Array<Record<string, unknown>>)[0]).not.toHaveProperty("apps");
      for (const remoteProbe of [webWs, desktopWs, monitorWs]) {
        const updated = await remoteProbe.waitFor("objective-use:state", (data) => Array.isArray(data.computer) && data.computer.includes(objB.id));
        expect(updated).not.toHaveProperty("computerOperators");
      }

      // Operator B keeps working undisturbed.
      const bFollowUp = await callAs(tokenB, "computer_state", { window: winId(listB?.content?.[0]?.text, "Safari window") });
      expect(bFollowUp?.isError).not.toBe(true);

      // Stopping the already-stopped operator id returns 404 operator_not_found.
      const repeatStopA = await remoteRequest(fixture, "POST", "/api/v1/computer-use/stop-operator", JSON.stringify({ id: opA.id }), fullMobile, androidHeaders);
      expect(repeatStopA.status).toBe(404);
      expect(JSON.parse(repeatStopA.body)).toEqual({ error: "operator_not_found" });

      // Local loopback still stops the remaining operator cleanly.
      expect((await local("computer-use/stop-operator", "POST", { id: opB.id })).status).toBe(200);
      await iosWs.waitFor("objective-use:state", (data) => Array.isArray(data.computerOperators) && data.computerOperators.length === 0);
    } finally {
      iosWs.close();
      androidSse.close();
      webWs.close();
      desktopWs.close();
      monitorWs.close();
    }
  });

  it("opens Fleet Browser chat previews and handoff extend only to remote full mobile while locking viewer/* to Desktop", async () => {
    const ownerId = "desktop-mobile-preview-owner";
    const consolePackageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../fleet-console");
    vi.stubEnv(DESKTOP_DEVELOPMENT_ENV, "1");
    vi.stubEnv(DESKTOP_PROTOCOL_VERSION_ENV, String(DESKTOP_PROTOCOL_VERSION));
    vi.stubEnv(DESKTOP_OWNER_KIND_ENV, "desktop");
    vi.stubEnv(DESKTOP_OWNER_ID_ENV, ownerId);
    vi.stubEnv(DESKTOP_RESOURCE_ROOT_ENV, consolePackageRoot);

    const browserFactory = vi.spyOn(browserMcpModule, "createBrowserMcpHost");
    const chromePreview = {
      ownerId: "chrome-owner",
      participantId: "chrome-participant",
      actorLabel: "Chrome",
      spaceId: "chrome",
      tabId: "chrome-tab-1",
      title: "External Chrome",
      url: "https://chrome.example.com/",
      action: "navigate",
      source: "chrome" as const,
    };
    const origCreateChromeRelay = chromeRelayModule.createChromeRelay;
    vi.spyOn(chromeRelayModule, "createChromeRelay").mockImplementation((deps) => {
      const relay = origCreateChromeRelay(deps);
      return { ...relay, previews: () => [chromePreview] };
    });

    const fixture = await startFixture({ remote: true });
    const loopbackOrigin = new URL(fixture.loopbackEndpoint).origin;
    const remoteOrigin = `https://${BIND_HOST}:${fixture.remotePort}`;
    const managerHeaders = {
      Authorization: `Bearer ${fixture.lockToken}`,
      [DESKTOP_BROWSER_OWNER_HEADER]: ownerId,
    };
    const desktopLocalHeaders = { Origin: loopbackOrigin, "User-Agent": "FleetDesktop Electron/42" };
    const desktopRemoteHeaders = { origin: remoteOrigin, "user-agent": "FleetDesktop Electron/42" };
    const iosHeaders = { origin: remoteOrigin, "x-fleet-presence": "1/ios" };
    const androidHeaders = { origin: remoteOrigin, "x-fleet-presence": "1/android" };
    const webHeaders = { origin: remoteOrigin, "user-agent": "Mozilla/5.0 Chrome/140" };

    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const browserEventsAbort = new AbortController();
    let handoffPromise: Promise<unknown> | null = null;
    let disposeMcp: (() => Promise<void>) | null = null;
    const openedSockets: WebSocket[] = [];
    try {
      // Connect managing Desktop engine and prove native shell.
      const hostSse = await fetch(`${loopbackOrigin}${DESKTOP_BROWSER_EVENTS_PATH}`, {
        headers: { ...managerHeaders, Accept: "text/event-stream" },
        signal: browserEventsAbort.signal,
      });
      expect(hostSse.status).toBe(200);
      expect((await fetch(`${loopbackOrigin}${DESKTOP_BROWSER_RELAY_PATH}`, {
        method: "POST",
        headers: { ...managerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ hello: { product: "Chrome/134", userAgent: "Mozilla/5.0", hostLabel: "studio", platform: "darwin", accessPath: "loopback" } }),
      })).status).toBe(204);
      expect((await fetch(`${loopbackOrigin}/api/v1/desktop/shell`, {
        method: "PUT",
        headers: { ...managerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ homeOrigin: loopbackOrigin, version: "1.0.0" }),
      })).status).toBe(204);

      // Drive the Desktop engine SSE relay automatically for CDP calls (create tab, navigate, captureScreenshot).
      const attachedViews = new Set<string>();
      const handledCommands = new Set<number>();
      let lastViewId = "";
      const relayPump = (async () => {
        const reader = hostSse.body!.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += decoder.decode(chunk.value, { stream: true });
          let idx = buf.indexOf("\n\n");
          while (idx !== -1) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const dataLine = block.split("\n").find((line) => line.startsWith("data:"));
            if (dataLine) {
              const snap = JSON.parse(dataLine.slice(5).trim()) as {
                views?: Array<{ id: string }>;
                commands?: Array<{ id: number; viewId: string; method: string }>;
              };
              const newAttached: string[] = [];
              const newSizes: Array<{ viewId: string; width: number; height: number; scale: number }> = [];
              for (const view of snap.views ?? []) {
                lastViewId = view.id;
                if (!attachedViews.has(view.id)) {
                  attachedViews.add(view.id);
                  newAttached.push(view.id);
                  newSizes.push({ viewId: view.id, width: 1024, height: 768, scale: 1 });
                }
              }
              const results: Array<{ id: number; result: unknown }> = [];
              const events: Array<{ viewId: string; method: string; params: Record<string, unknown> }> = [];
              for (const cmd of snap.commands ?? []) {
                if (handledCommands.has(cmd.id)) continue;
                handledCommands.add(cmd.id);
                if (cmd.method === "Page.captureScreenshot") {
                  results.push({ id: cmd.id, result: { data: jpegBytes.toString("base64") } });
                } else if (cmd.method === "Page.getNavigationHistory") {
                  results.push({ id: cmd.id, result: { currentIndex: 0, entries: [{ url: "https://app.example.com/login?secret=1", title: "Login" }] } });
                } else if (cmd.method === "Page.navigate") {
                  results.push({ id: cmd.id, result: { frameId: "main" } });
                  events.push(
                    { viewId: cmd.viewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://app.example.com/login?secret=1" } } },
                    { viewId: cmd.viewId, method: "Page.loadEventFired", params: {} },
                  );
                } else {
                  results.push({ id: cmd.id, result: {} });
                }
              }
              if (newAttached.length > 0 || results.length > 0 || events.length > 0) {
                await fetch(`${loopbackOrigin}${DESKTOP_BROWSER_RELAY_PATH}`, {
                  method: "POST",
                  headers: { ...managerHeaders, "Content-Type": "application/json" },
                  body: JSON.stringify({
                    ...(newAttached.length > 0 ? { attached: newAttached, sizes: newSizes } : {}),
                    ...(results.length > 0 ? { results } : {}),
                    ...(events.length > 0 ? { events } : {}),
                  }),
                }).catch(() => undefined);
              }
            }
            idx = buf.indexOf("\n\n");
          }
        }
      })().catch(() => undefined);
      void relayPump;

      // Create a Commodore and run a real browser MCP navigate + login handoff in its space.
      const created = await (await fetch(`${loopbackOrigin}/api/v1/commodore/create`, {
        method: "POST",
        headers: { ...desktopLocalHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ alias: "Preview Commodore" }),
      })).json() as { commodoreId: string };
      const spaceId = `commodore:${created.commodoreId}`;
      const mcpConnection = browserFactory.mock.results[0]!.value.connectPlugin({ pluginId: "commodore", scopeId: spaceId, enabled: () => true });
      disposeMcp = () => mcpConnection.dispose();
      const callBrowserTool = async (name: string, args: Record<string, unknown>) => {
        const tool = mcpConnection.tools.find((entry: { readonly name: string }) => entry.name === name);
        expect(tool).toBeDefined();
        return tool!.execute(args);
      };

      await callBrowserTool("navigate", { url: "https://app.example.com/login?secret=1" });
      handoffPromise = callBrowserTool("handoff", { action: "request", kind: "login", reason: "Sign in", timeout_ms: 60_000 });

      // Wait for login handoff preview to appear on managing Desktop.
      let fleetPreview!: { spaceId: string; participantId: string; tabId: string; handoffExpiresAt: number; url: string };
      await vi.waitFor(async () => {
        const localUse = await (await fetch(`${loopbackOrigin}/api/v1/objective-use`, { headers: desktopLocalHeaders })).json() as {
          browserPreviews?: Array<{ spaceId: string; participantId: string; tabId: string; handoffExpiresAt?: number; url: string; source?: string }>;
        };
        const found = localUse.browserPreviews?.find((p) => p.spaceId === spaceId && typeof p.handoffExpiresAt === "number");
        expect(found).toBeDefined();
        expect(localUse.browserPreviews?.some((p) => p.source === "chrome")).toBe(true);
        fleetPreview = found as typeof fleetPreview;
      });
      expect(fleetPreview.url).toBe("https://app.example.com/login");

      const fullMobileCookie = await joinAs(fixture, "full", "iPhone");
      const monMobileCookie = await joinAs(fixture, "monitoring", "Monitor iPhone");
      const fullWebCookie = await joinAs(fixture, "full", "Remote Web");
      const fullDesktopCookie = await joinAs(fixture, "full", "Remote Desktop");
      const monDesktopCookie = await joinAs(fixture, "monitoring", "Monitor Desktop");
      expect((await remoteRequest(fixture, "PUT", "/api/v1/desktop/shell", JSON.stringify({ homeOrigin: "http://127.0.0.1:50692", version: "1.0.0", capabilities: ["browser-remote-control"] }), fullDesktopCookie, desktopRemoteHeaders)).status).toBe(204);

      const openEventsWs = async (cookie: string, headers: Record<string, string>) => {
        const ticketRes = await remoteRequest(fixture, "POST", EVENTS_TICKET_PATH, "{}", cookie, headers);
        expect(ticketRes.status).toBe(200);
        const { ticket } = JSON.parse(ticketRes.body) as { ticket: string };
        const ws = new WebSocket(`wss://${BIND_HOST}:${fixture.remotePort}${EVENTS_WS_PATH}?ticket=${encodeURIComponent(ticket)}`, {
          headers: { origin: remoteOrigin, cookie, ...headers },
          rejectUnauthorized: false,
        });
        openedSockets.push(ws);
        const events: Array<{ event: string; data: Record<string, unknown> }> = [];
        ws.on("message", (raw) => {
          const parsed = JSON.parse(String(raw)) as { event?: string; data?: Record<string, unknown> };
          if (parsed.event && parsed.data) events.push({ event: parsed.event, data: parsed.data });
        });
        await new Promise<void>((resolve, reject) => {
          ws.once("open", () => resolve());
          ws.once("error", reject);
        });
        return { ws, events };
      };

      const fullIosWs = await openEventsWs(fullMobileCookie, iosHeaders);
      const monIosWs = await openEventsWs(monMobileCookie, iosHeaders);
      const fullWebWs = await openEventsWs(fullWebCookie, webHeaders);

      // Contract 1: objective-use:state & GET /api/v1/objective-use (both browserPreviews and computerOperators coexist)
      for (const mobileHeaders of [iosHeaders, androidHeaders] as const) {
        const res = await remoteRequest(fixture, "GET", "/api/v1/objective-use", undefined, fullMobileCookie, mobileHeaders);
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body) as { browserPreviews?: Array<{ spaceId: string; source?: string }>; computerOperators?: unknown[] };
        expect(Array.isArray(body.computerOperators)).toBe(true);
        expect(body.browserPreviews).toHaveLength(1);
        expect(body.browserPreviews![0]!.spaceId).toBe(spaceId);
        expect(body.browserPreviews!.some((p) => p.source === "chrome")).toBe(false);
      }
      await vi.waitFor(() => {
        const mobileEvent = fullIosWs.events.find((e) => e.event === "objective-use:state");
        expect(Array.isArray(mobileEvent?.data.computerOperators)).toBe(true);
        expect(mobileEvent?.data.browserPreviews).toHaveLength(1);
        expect((mobileEvent?.data.browserPreviews as Array<{ source?: string }>).some((p) => p.source === "chrome")).toBe(false);
        const monEvent = monIosWs.events.find((e) => e.event === "objective-use:state");
        expect(monEvent).toBeDefined();
        expect("browserPreviews" in monEvent!.data).toBe(false);
        expect("computerOperators" in monEvent!.data).toBe(false);
        const webEvent = fullWebWs.events.find((e) => e.event === "objective-use:state");
        expect(webEvent).toBeDefined();
        expect("browserPreviews" in webEvent!.data).toBe(false);
        expect("computerOperators" in webEvent!.data).toBe(false);
      });
      // Monitoring mobile, full web, and full mobile without exact Origin (HTTP and legacy SSE) omit browserPreviews.
      for (const [cookie, headers] of [
        [monMobileCookie, iosHeaders],
        [fullWebCookie, webHeaders],
        [fullMobileCookie, { "x-fleet-presence": "1/ios" }],
      ] as const) {
        const res = await remoteRequest(fixture, "GET", "/api/v1/objective-use", undefined, cookie, headers);
        expect(res.status).toBe(200);
        expect("browserPreviews" in (JSON.parse(res.body) as Record<string, unknown>)).toBe(false);
      }
      const noOriginSse = await openRemoteEvents(fixture, fullMobileCookie, "/api/v1/objectives/events", false, { origin: "https://evil.example", "x-fleet-presence": "1/ios" });
      try {
        const snap = await noOriginSse.waitFor("objective-use:state", () => true);
        expect("browserPreviews" in snap).toBe(false);
        expect("computerOperators" in snap).toBe(false);
      } finally {
        noOriginSse.close();
      }

      // Contract 2: preview-frame
      const previewPath = `/api/v1/browser/objectives/${encodeURIComponent(spaceId)}/preview-frame?participantId=${encodeURIComponent(fleetPreview.participantId)}&tabId=${encodeURIComponent(fleetPreview.tabId)}`;
      const localPreview = await fetch(`${loopbackOrigin}${previewPath}`, { headers: desktopLocalHeaders });
      expect(localPreview.status).toBe(200);
      expect(Buffer.from(await localPreview.arrayBuffer())).toEqual(jpegBytes);
      for (const mobileHeaders of [iosHeaders, androidHeaders] as const) {
        const okFrame = await remoteRequest(fixture, "GET", previewPath, undefined, fullMobileCookie, mobileHeaders);
        expect(okFrame.status).toBe(200);
        expect(okFrame.headers["content-type"]).toBe("image/jpeg");
        expect(okFrame.raw).toEqual(jpegBytes);
      }
      const staleFrame = await remoteRequest(fixture, "GET", `/api/v1/browser/objectives/${encodeURIComponent(spaceId)}/preview-frame?participantId=stale&tabId=${encodeURIComponent(fleetPreview.tabId)}`, undefined, fullMobileCookie, iosHeaders);
      expect(staleFrame.status).toBe(404);
      expect(JSON.parse(staleFrame.body)).toEqual({ error: "browser_preview_not_current" });
      for (const [cookie, headers] of [
        [monMobileCookie, iosHeaders],
        [fullWebCookie, webHeaders],
        [fullDesktopCookie, desktopRemoteHeaders],
      ] as const) {
        const denied = await remoteRequest(fixture, "GET", previewPath, undefined, cookie, headers);
        expect(denied.status).toBe(403);
      }

      // Contract 3: global/control extend only for remote full mobile; all other control/write routes stay 403.
      const beforeEventsCount = fullIosWs.events.filter((e) => e.event === "objective-use:state").length;
      const extended = await remoteRequest(fixture, "POST", "/api/v1/browser/objectives/global/control", JSON.stringify({ spaceId, action: "extend", extendMs: 120_000 }), fullMobileCookie, iosHeaders);
      expect(extended.status).toBe(200);
      expect(JSON.parse(extended.body)).toMatchObject({ spaceId, control: "user" });
      await vi.waitFor(() => {
        const useEvents = fullIosWs.events.filter((e) => e.event === "objective-use:state");
        expect(useEvents.length).toBeGreaterThan(beforeEventsCount);
        const latestPreviews = useEvents.at(-1)!.data.browserPreviews as Array<{ handoffExpiresAt?: number }>;
        expect(latestPreviews[0]!.handoffExpiresAt).toBeGreaterThan(fleetPreview.handoffExpiresAt);
      });
      for (const [pathName, payload] of [
        ["/api/v1/browser/objectives/global/control", { spaceId, action: "take" }],
        ["/api/v1/browser/objectives/global/control", { spaceId, action: "return", outcome: "completed" }],
        ["/api/v1/browser/objectives/global/control", { spaceId, action: "stop" }],
        [`/api/v1/browser/objectives/${encodeURIComponent(spaceId)}/control`, { spaceId, action: "extend", extendMs: 60_000 }],
        ["/api/v1/browser/objectives/global/navigate", { url: "https://example.com", spaceId }],
        ["/api/v1/browser/objectives/global/tabs", { action: "create", spaceId }],
        ["/api/v1/browser/objectives/global/input", { tabId: fleetPreview.tabId, type: "click", x: 1, y: 1 }],
      ] as const) {
        const denied = await remoteRequest(fixture, "POST", pathName, JSON.stringify(payload), fullMobileCookie, iosHeaders);
        expect(denied.status).toBe(403);
        expect(JSON.parse(denied.body)).toEqual({ error: "browser_viewer_read_only" });
      }
      expect((await remoteRequest(fixture, "POST", "/api/v1/browser/objectives/global/control", JSON.stringify({ spaceId, action: "extend", extendMs: 60_000 }), monMobileCookie, iosHeaders)).status).toBe(403);
      expect((await remoteRequest(fixture, "POST", "/api/v1/browser/objectives/global/control", JSON.stringify({ spaceId, action: "extend", extendMs: 60_000 }), fullWebCookie, webHeaders)).status).toBe(403);

      // Contract 5: viewer/* closed to remote web & remote mobile (full and monitoring), open to remote Desktop (full and monitoring).
      const viewerRoutes: Array<readonly ["GET", string]> = [
        ["GET", DESKTOP_BROWSER_VIEWER_PATH],
        ["GET", DESKTOP_BROWSER_VIEWER_EVENTS_PATH],
      ];
      for (const [cookie, headers] of [
        [fullMobileCookie, iosHeaders],
        [monMobileCookie, iosHeaders],
        [fullWebCookie, webHeaders],
      ] as const) {
        for (const [method, route] of viewerRoutes) {
          const denied = await remoteRequest(fixture, method, route, undefined, cookie, headers);
          expect(denied.status).toBe(403);
        }
      }
      for (const cookie of [fullDesktopCookie, monDesktopCookie]) {
        const chromeRes = await remoteRequest(fixture, "GET", DESKTOP_BROWSER_VIEWER_PATH, undefined, cookie, desktopRemoteHeaders);
        expect(chromeRes.status).toBe(200);
      }
      // Full remote Desktop keeps full control (return completes the handoff and clears preview-frame).
      const returned = await remoteRequest(fixture, "POST", "/api/v1/browser/objectives/global/control", JSON.stringify({ spaceId, action: "return", outcome: "completed" }), fullDesktopCookie, desktopRemoteHeaders);
      expect(returned.status).toBe(200);
      await handoffPromise;
    } finally {
      for (const ws of openedSockets) ws.close();
      await disposeMcp?.().catch(() => undefined);
      browserEventsAbort.abort();
      await handoffPromise?.catch(() => undefined);
      vi.unstubAllEnvs();
    }
  });

  it("matches admission and catalog gates for individual and batch descriptions", async () => {
    const fixture = await startFixture({ remote: true });
    const base = "/api/v1/objectives/records";
    const single = base + "/missing/describe";
    const batch = base + "/archive/descriptions";
    const catalog = "/api/v1/settings/api-catalog";
    const paths = [single, batch + "?objectiveId=missing", catalog];
    const monitor = await joinAs(fixture, "monitoring", "description-monitor");
    const full = await joinAs(fixture, "full", "description-full");
    const pairing = full.split("; ").find((cookie) => cookie.startsWith("fleet_console_pairing_"))!;
    for (const path of paths) {
      for (const cookie of [undefined, pairing, "invalid=1"]) {
        expect((await remoteRequest(fixture, "GET", path, undefined, cookie)).status).toBe(401);
      }
      const denied = await remoteRequest(fixture, "POST", path, "{}", monitor);
      expect(denied.status).toBe(403);
      expect(JSON.parse(denied.body)).toEqual({ error: "monitoring_read_only" });
      expect((await remoteRequest(fixture, "POST", path, "{}", full)).status).toBe(405);
    }
    for (const cookie of [monitor, full]) {
      const results = await Promise.all(paths.map((path) => remoteRequest(fixture, "GET", path, undefined, cookie)));
      expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
      expect(JSON.parse(results[0]!.body)).toBeNull();
      expect(JSON.parse(results[1]!.body)).toEqual({ descriptions: [{ objectiveId: "missing", description: null }] });
      const { routes } = JSON.parse(results[2]!.body);
      for (const path of [base + "/:objectiveId/describe", batch]) {
        expect(routes.filter((entry: { path: string }) => entry.path === path)).toEqual([
          expect.objectContaining({ method: "GET", gate: "loopback", transport: "http" }),
        ]);
      }
    }
  });

  it("refuses every remote request that carries no session", async () => {
    const fixture = await startFixture({ remote: true });

    await expect(remoteRequest(fixture, "GET", "/api/v1/objectives/records")).resolves.toMatchObject({ status: 401 });
    await expect(remoteRequest(fixture, "GET", "/console/")).resolves.toMatchObject({ status: 401 });
    await expect(remoteRequest(fixture, "GET", "/api/v1/status")).resolves.toMatchObject({ status: 401 });
    await expect(remoteRequest(fixture, "GET", API_CONTRACT_PATH)).resolves.toMatchObject({ status: 401 });
  });

  it("admits GET/HEAD /api/v1/contract through normal remote session admission including monitoring", async () => {
    const fixture = await startFixture({ remote: true });
    const expected = await (await fetch(new URL(API_CONTRACT_PATH.slice(1), fixture.loopbackEndpoint))).json();
    const privatePath = "/api/v1/desktop/update-manager/lease";
    expect((await remoteRequest(fixture, "POST", privatePath, "{}")).status).toBe(401);
    expect(expected).toMatchObject({
      contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
      capabilities: ["console-update-v1", "objective-descriptions-v1", "machine-relay-v1", "fleet-link-v1", "taskforce-fleet-v1"],
    });

    await expect(remoteRequest(fixture, "GET", API_CONTRACT_PATH)).resolves.toMatchObject({ status: 401 });

    const monitoring = await joinAs(fixture, "monitoring", "contract-monitor");
    const monitorGet = await remoteRequest(fixture, "GET", API_CONTRACT_PATH, undefined, monitoring);
    expect(monitorGet.status).toBe(200);
    expect(JSON.parse(monitorGet.body)).toEqual(expected);
    const monitorHead = await remoteRequest(fixture, "HEAD", API_CONTRACT_PATH, undefined, monitoring);
    expect(monitorHead.status).toBe(200);
    expect(monitorHead.body).toBe("");
    const monitorPost = await remoteRequest(fixture, "POST", API_CONTRACT_PATH, "{}", monitoring);
    expect(monitorPost.status).toBe(403);
    expect(JSON.parse(monitorPost.body)).toEqual({ error: "monitoring_read_only" });

    const full = await joinAs(fixture, "full", "contract-full");
    const exact = { origin: `https://${BIND_HOST}:${fixture.remotePort}` };
    for (const [cookie, error] of [[monitoring, "monitoring_read_only"], [full, "local_only"]] as const) {
      const denied = await remoteRequest(fixture, "POST", "/api/v1/models/cli-runtimes/action", "{}", cookie, exact);
      expect(denied.status).toBe(403);
      expect(JSON.parse(denied.body)).toEqual({ error });
    }
    expect((await remoteRequest(fixture, "POST", privatePath, "{}", full, exact)).status).toBe(404);
    expect((await remoteRequest(fixture, "POST", "/api/v1/lifecycle/stop", "{}", full)).status).toBe(404);
    expect((await remoteRequest(fixture, "GET", "/api/v1/desktop/update-manager/events", undefined, monitoring)).status).toBe(404);
    expect((await remoteRequest(fixture, "POST", privatePath, "{}", monitoring)).status).toBe(403);
    expect((await remoteRequest(fixture, "POST", "/api/v1/updates/check", "{}", monitoring, exact)).status).toBe(403);
    expect((await remoteRequest(fixture, "POST", "/api/v1/updates/apply", "{}", full)).status).toBe(401);
    const status = await remoteRequest(fixture, "GET", "/api/v1/status", undefined, full);
    expect(JSON.parse(status.body).updatePolicy).toMatchObject({ requiresHostRestartAck: true });
    expect(status.body).not.toMatch(/leaseId|claimId|managedKey|token|ownerId|tarball/);
    const fullGet = await remoteRequest(fixture, "GET", API_CONTRACT_PATH, undefined, full);
    expect(fullGet.status).toBe(200);
    expect(JSON.parse(fullGet.body)).toEqual(expected);
    const fullHead = await remoteRequest(fixture, "HEAD", API_CONTRACT_PATH, undefined, full);
    expect(fullHead.status).toBe(200);
    expect(fullHead.body).toBe("");
    expect((await remoteRequest(fixture, "POST", API_CONTRACT_PATH, "{}", full)).status).toBe(405);

    // 세션 없이 페어링 쿠키만으로는 입장하지 못하며, 기존 입장 판정의 종료 사유를 그대로 받는다.
    const held = (await readRemoteStatus(fixture)).devices.find((device) => device.device === "contract-full")!;
    expect(await revoke(fixture, `access-sessions/${held.sessionHandle}`)).toBe(204);
    const pairedOnly = full.split("; ").find((cookie) => cookie.startsWith("fleet_console_pairing_"))!;
    expect((await remoteRequest(fixture, "POST", privatePath, "{}", pairedOnly)).status).toBe(401);
    const afterRevoke = await remoteRequest(fixture, "GET", API_CONTRACT_PATH, undefined, pairedOnly);
    expect(afterRevoke.status).toBe(401);
    expect(JSON.parse(afterRevoke.body)).toEqual({ error: "unauthorized", reason: "reclaimed" });
  });

  it("projects a legacy worker failure without its private diagnostics even for remote monitoring", async () => {
    const fixture = await startFixture({ remote: true });
    const monitoring = await joinAs(fixture, "monitoring", "legacy-progress");
    const file = path.join(fixture.dir, "fleet-home", "console", "update-progress.json");
    const read = () => remoteRequest(fixture, "GET", "/api/v1/updates/progress", undefined, monitoring);
    const now = new Date().toISOString();
    const record = { phase: "failed", startedAt: now, updatedAt: now, fromVersion: "1.2.2", targetVersion: "1.2.3",
      error: "lifecycle_runtime_mismatch: /private/fixture-only/DO_NOT_EXPOSE", description: "DO_NOT_EXPOSE" };
    fs.writeFileSync(file, JSON.stringify(record));
    const response = await read();
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ state: "failed", phase: "failed", startedAt: now, fromVersion: "1.2.2", targetVersion: "1.2.3",
      reason: "lifecycle-runtime-mismatch", description: expect.any(String) });
    expect(response.body).not.toMatch(/fixture-only|DO_NOT_EXPOSE/);
    for (const invalid of [{ fromVersion: "1.2.2/DO_NOT_EXPOSE" }, { startedAt: "DO_NOT_EXPOSE 2026-01-01" }]) {
      fs.writeFileSync(file, JSON.stringify({ ...record, ...invalid }));
      expect(JSON.parse((await read()).body)).toEqual({ state: "idle" });
    }
  });

  it("binds a remote full apply to one authenticated local WSL manager and verifies the result after restart", async () => {
    const owner = "manager-test";
    const packageRoot = fileURLToPath(new URL("../../fleet-console", import.meta.url));
    vi.stubEnv(DESKTOP_DEVELOPMENT_ENV, "1");
    vi.stubEnv(DESKTOP_PROTOCOL_VERSION_ENV, String(DESKTOP_PROTOCOL_VERSION));
    vi.stubEnv(DESKTOP_OWNER_KIND_ENV, "desktop");
    vi.stubEnv(DESKTOP_OWNER_ID_ENV, owner);
    vi.stubEnv(DESKTOP_RESOURCE_ROOT_ENV, packageRoot);
    vi.stubEnv(UPDATE_MANAGER_ENV, "wsl-v1");
    const streams: AbortController[] = [];
    const status = { updateAvailable: true, latestVersion: "1.2.3" };
    const updateCheck = { getStatus: () => status, refresh: async () => status, check: async () => status,
      latestRelease: () => ({ schema: 1, package: "@dotobokuri/fleet-console", version: "1.2.3", tag: "v1.2.3", tarball: { name: "fleet-console-1.2.3.tgz", size: 5, sha256: "a".repeat(64) } } as const) };
    const start = vi.fn(async () => { throw new Error("must not run the worker"); });
    const updateApply = { start };
    const instanceId = crypto.randomUUID();
    const attach = async (fixture: Fixture) => {
      const root = `${new URL(fixture.loopbackEndpoint).origin}${UPDATE_MANAGER_PATH}`;
      const headers = { Authorization: `Bearer ${fixture.lockToken}`, [DESKTOP_BROWSER_OWNER_HEADER]: owner };
      const post = (name: string, data: object) => fetch(`${root}/${name}`, { method: "POST", headers, body: JSON.stringify(data) });
      const leaseResponse = await post("lease", { v: 1, instanceId, role: "wsl" });
      expect(leaseResponse.status).toBe(200);
      const lease = await leaseResponse.json() as UpdateManagerLease;
      const controller = new AbortController(); streams.push(controller);
      const events = await fetch(`${root}/events`, { headers: { ...headers, [UPDATE_MANAGER_LEASE_HEADER]: lease.leaseId }, signal: controller.signal });
      expect(events.status).toBe(200);
      const reader = events.body!.getReader();
      await reader.read();
      return { lease, reader, post };
    };
    try {
      const fixture = await startFixture({ remote: true, release: { channel: "stable", version: "1.2.2", packageRoot }, updateCheck, updateApply });
      const full = await joinAs(fixture, "full", "full-update");
      const path = `${UPDATE_MANAGER_PATH}/lease`;
      const headers = { Authorization: `Bearer ${fixture.lockToken}`, [DESKTOP_BROWSER_OWNER_HEADER]: owner };
      const local = new URL(fixture.loopbackEndpoint).origin;
      expect((await remoteRequest(fixture, "POST", path, "{}", full, headers)).status).toBe(404);
      expect((await fetch(local + path, { method: "POST" })).status).toBe(401);
      expect((await fetch(local + path, { method: "POST", headers: { ...headers, Origin: local } })).status).toBe(403);
      const api = (name: string, data?: object) => remoteRequest(fixture, data ? "POST" : "GET", `/api/v1/${name}`, data ? JSON.stringify(data) : undefined, full, { origin: `https://${BIND_HOST}:${fixture.remotePort}` });
      const policy = async () => JSON.parse((await api("status")).body).updatePolicy as ConsoleUpdatePolicy;
      expect(await policy()).toMatchObject({ installation: "desktop-wsl", manager: "unavailable", block: "manager_unavailable" });
      expect((await api("updates/apply", { acknowledgeHostRestart: true })).status).toBe(503);
      const stale = await policy();
      const { lease, reader, post } = await attach(fixture);
      const staleApply = await api("updates/apply", { acknowledgeHostRestart: true, requestId: crypto.randomUUID(), offerId: stale.offerId });
      expect(JSON.parse(staleApply.body)).toMatchObject({ error: "target_changed" });
      const { offerId } = await policy();
      expect(JSON.parse((await api("updates/check", {})).body).updatePolicy).toMatchObject({ manager: "ready", offerId, requiresHostRestartAck: true });
      const requestId = crypto.randomUUID();
      const body = { offerId, requestId };
      expect((await api("updates/apply", { ...body, managedKey: "injected" })).status).toBe(400);
      expect(JSON.parse((await api("updates/apply", body)).body)).toEqual({ error: "host_restart_confirmation_required" });
      expect((await policy()).operationId).toBeNull();
      const apply = api("updates/apply", { ...body, acknowledgeHostRestart: true });
      const frame = new TextDecoder().decode((await reader.read()).value);
      const { operationId, generation } = JSON.parse(/^data: (.*)$/mu.exec(frame)![1]!);
      const binding = { operationId, generation, leaseId: lease.leaseId, claimId: crypto.randomUUID() };
      const legacy = await openRemoteEvents(fixture, full, "/api/v1/desktop/update/events");
      try { expect(await legacy.waitFor("desktop:update", () => true)).toEqual({ requestId: null, requestedVersion: null }); }
      finally { legacy.close(); }
      const claim = await post("claim", binding);
      expect(await claim.json()).toMatchObject({ decision: "commit", generation, operationId });
      const accepted = await apply;
      expect(accepted.status).toBe(202);
      expect(parseConsoleUpdateApplyResponse(JSON.parse(accepted.body))).toMatchObject({ status: "delegated", operation: { operationId, generation } });
      expect((await post("progress", { ...binding, seq: 1, step: "downloading" })).status).toBe(200);
      expect((await post("progress", { ...binding, seq: 2, step: "stopping" })).status).toBe(200);
      streams[0]!.abort();
      await stopFixture(fixture);
      const root = `${fixture.dir}/fleet-home`;
      const next = await bootFixture(fixture.dir, root, `${root}/console`, true, undefined, { release: { channel: "stable", version: "1.2.3", packageRoot }, updateCheck, updateApply });
      const fresh = await attach(next);
      expect((await fresh.post("result", { ...binding, step: "completed" })).status).toBe(409);
      expect((await fresh.post("result", { ...binding, leaseId: fresh.lease.leaseId, step: "completed" })).status).toBe(200);
      const missed = await fetch(`${next.loopbackEndpoint}api/v1/updates/progress?operationId=${crypto.randomUUID()}`);
      expect(await missed.json()).toEqual({ state: "idle" });
      const progress = await fetch(`${next.loopbackEndpoint}api/v1/updates/progress?requestId=${requestId}`);
      expect(progress.headers.get("cache-control")).toBe("no-store");
      const text = await progress.text();
      expect(text).not.toMatch(/leaseId|claimId|managedKey|token|ownerId|tarball/);
      expect(parseConsoleUpdateProgress(JSON.parse(text))).toMatchObject({ state: "completed", operation: { operationId, generation, observedGeneration: fresh.lease.generation, observedVersion: "1.2.3" } });
      expect(start).not.toHaveBeenCalled();
    } finally { streams.forEach((s) => s.abort()); vi.unstubAllEnvs(); }
  }, 30_000);

  it("reads only the minimized roster with a live pairing without opening or changing a session", async () => {
    // 실제 레지스트리를 관찰한다 — 인증·세션 판정은 대역으로 바꾸지 않는다.
    const registryFactory = vi.spyOn(remoteAuth, "createAccessRegistry");
    const fixture = await startFixture({ remote: true });
    const access = registryFactory.mock.results[0]!.value as remoteAuth.AccessRegistry;
    const origin = fixture.loopbackEndpoint.replace(/\/$/u, "");
    const created = await fetch(`${origin}/api/v1/commodore/create`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ alias: "명부 사령관" }) });
    expect(created.status).toBe(200);
    const { commodoreId } = await created.json() as { commodoreId: string };
    const painted = await fetch(`${origin}/api/v1/avatars`, { method: "PUT", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ mode: "set", key: `theater:commodore:${commodoreId}`, base: 2, tone: "teal" }) });
    expect(painted.status).toBe(200);
    const expected = { v: 1, commodores: [{ id: commodoreId, name: "명부 사령관", look: { base: 2, tone: "teal" }, run: "quiet" }], more: 0 };
    for (const headers of [{} as Record<string, string>, { Origin: origin }]) {
      const response = await fetch(`${origin}${CONSOLE_ROSTER_PATH}`, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(expected);
    }
    expect((await fetch(`${origin}${CONSOLE_ROSTER_PATH}`, { headers: { Origin: "http://other.invalid" } })).status).toBe(401);
    expect((await fetch(`${origin}${CONSOLE_ROSTER_PATH}`, { method: "POST" })).status).toBe(405);
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_PATH)).status).toBe(401);
    const attached = await fetch(`${origin}${CONSOLE_ROSTER_BOARDS_PATH}`, { headers: { Origin: origin } });
    expect(await attached.json()).toEqual({ ...expected, boards: { [commodoreId]: { face: "idle", decisions: 0, replies: { firstSeq: 0, lastSeq: 0, count: 0 }, rows: [] } } });

    const snapshot = () => ({ full: access.hasSession("remote", "full"), monitoring: access.hasSession("remote", "monitoring"), sessions: access.listSessions("remote") });
    const readWithoutChange = async (cookie: string) => {
      const before = snapshot();
      const devices = (await readRemoteStatus(fixture)).devices;
      const response = await remoteRequest(fixture, "GET", CONSOLE_ROSTER_PATH, undefined, cookie);
      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(Buffer.byteLength(response.body, "utf8")).toBeLessThanOrEqual(16_384);
      expect(isConsoleRosterSummary(JSON.parse(response.body))).toBe(true);
      expect(JSON.parse(response.body)).toEqual(expected);
      expect(snapshot()).toEqual(before);
      expect((await readRemoteStatus(fixture)).devices).toEqual(devices);
    };
    const full = await joinAs(fixture, "full", "roster-device");
    expect(snapshot()).toMatchObject({ full: true, monitoring: false });
    await readWithoutChange(full);
    expect((await remoteRequest(fixture, "POST", CONSOLE_ROSTER_PATH, "{}", full)).status).toBe(401);
    const fullSession = full.split("; ").find((cookie) => cookie.startsWith("fleet_console_session_"))!;
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_PATH, undefined, fullSession)).status).toBe(200);
    const paired = full.split("; ").find((cookie) => cookie.startsWith("fleet_console_pairing_"))!;
    // 다른 기기가 동시에 붙어 있는 경우에도 페어링 명부가 그 세션을 바꾸면 안 된다.
    const monitoring = await joinAs(fixture, "monitoring", "roster-monitor");
    expect(snapshot()).toMatchObject({ full: true, monitoring: true });
    await readWithoutChange(monitoring);
    await readWithoutChange(paired);
    const monitoringSession = monitoring.split("; ").find((cookie) => cookie.startsWith("fleet_console_session_"))!;
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_PATH, undefined, monitoringSession)).status).toBe(200);
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_BOARDS_PATH, undefined, monitoringSession)).status).toBe(200);
    const devicesNow = (await readRemoteStatus(fixture)).devices;
    const heldMonitor = devicesNow.find((device) => device.device === "roster-monitor")!;
    const heldFull = devicesNow.find((device) => device.device === "roster-device")!;
    expect(await revoke(fixture, `access-sessions/${heldMonitor.sessionHandle}`)).toBe(204);
    expect(await revoke(fixture, `access-sessions/${heldFull.sessionHandle}`)).toBe(204);
    expect(snapshot()).toMatchObject({ full: false, monitoring: false });
    await readWithoutChange(paired);
    const head = await remoteRequest(fixture, "HEAD", CONSOLE_ROSTER_PATH, undefined, paired);
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
    for (const method of ["POST", "PUT", "DELETE"]) expect((await remoteRequest(fixture, method, CONSOLE_ROSTER_PATH, "{}", paired)).status).toBe(401);
    expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, paired)).status).toBe(401);
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_BOARDS_PATH, undefined, paired)).status).toBe(401);
    // 퇴역한 console-sidebar / console-roster 하위 경로는 페어링 예외에 포함되지 않는다.
    for (const retiredPath of ["/api/v1/console-sidebar/runtime", "/api/v1/console-roster/runtime", "/api/v1/console-roster/changes"]) {
      expect((await remoteRequest(fixture, "GET", retiredPath, undefined, paired)).status).toBe(401);
    }
    const device = (await readRemoteStatus(fixture)).devices.find((entry) => entry.device === "roster-device")!;
    expect(await revoke(fixture, `paired-devices/${device.id}`)).toBe(204);
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_PATH, undefined, paired)).status).toBe(401);
    expect(snapshot()).toMatchObject({ full: false, monitoring: false });
  });

  it("gives the computer and a paired device one sidebar placement, and each only the changes it may make", async () => {
    const fixture = await startFixture({ remote: true });
    const origin = fixture.loopbackEndpoint.replace(/\/$/u, "");
    const post = (target: string, body: unknown, from = origin) => fetch(`${origin}${target}`, { method: "POST", headers: { Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const create = async (alias: string) => (await (await post("/api/v1/commodore/create", { alias })).json() as { commodoreId: string }).commodoreId;
    const [first, second] = [await create("First"), await create("Second")];
    const { taskforce } = await (await post("/api/v1/taskforce/create", { name: "Room", topic: "topic", members: [first, second] })).json() as { taskforce: { id: string } };
    const room = `taskforce:${taskforce.id}`;
    type Full = { layout: UnifiedSidebarLayout; revision: string; createdSectionId?: string };
    const desktop = async () => (await (await fetch(`${origin}${UNIFIED_SIDEBAR_PATH}${UNIFIED_SIDEBAR_COMMANDS_QUERY}`, { headers: { Origin: origin } })).json()) as Full;
    const full = await joinAs(fixture, "full", "phone");
    const phone = async (command: unknown, cookie = full) => {
      const response = await remoteRequest(fixture, "POST", FLEET_SIDEBAR_PATH, JSON.stringify({ command }), cookie, { origin: `https://${BIND_HOST}:${fixture.remotePort}` });
      return { status: response.status, body: JSON.parse(response.body) as FleetSidebarPlacement & { error?: string; createdSectionId?: string } };
    };
    const seen = async (cookie = full) => JSON.parse((await remoteRequest(fixture, "GET", FLEET_SIDEBAR_PATH, undefined, cookie)).body) as unknown;

    // Rows this Console has are there from the start. The Desktop adds the other machine's, and cannot write over what it has not read.
    const before = await desktop();
    expect(before.layout.order.map((row) => row.commodoreId)).toEqual([first, second, room]);
    const far = { consoleId: "machine-mac", commodoreId: "22222222-2222-4222-8222-222222222222" };
    const admitted = { ...before.layout, order: [...before.layout.order, far] };
    const tidied = await (await post(UNIFIED_SIDEBAR_PATH, { layout: admitted, revision: before.revision })).json() as Full;
    expect(tidied.layout).toEqual(admitted);
    const late = await post(UNIFIED_SIDEBAR_PATH, { layout: before.layout, revision: before.revision });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: "sidebar_changed", layout: admitted, revision: tidied.revision });

    // A change made on either screen is on both, and the event tells the other one.
    const events = await openRemoteEvents(fixture, full);
    const made = await phone({ op: "create", name: "Fleet", rowId: far.commodoreId });
    expect(made.status).toBe(200);
    await events.waitFor("commodore-sidebar", () => true);
    const section = made.body.createdSectionId!;
    expect((await post(UNIFIED_SIDEBAR_PATH, { command: { op: "move", rowId: room, sectionId: section, targetId: far.commodoreId } })).status).toBe(200);
    expect((await phone({ op: "collapse", sectionId: null, collapsed: true })).status).toBe(200);
    events.close();
    const placement = { v: 1, sections: [{ id: section, name: "Fleet", collapsed: false }], membership: { [far.commodoreId]: section, [room]: section }, order: [first, second, room, far.commodoreId], unsectionedCollapsed: true };
    expect(await seen()).toEqual(placement);
    expect(fleetSidebarPlacement((await desktop()).layout)).toEqual(placement);

    // A device with view-only access reads the same and changes nothing.
    const monitoring = await joinAs(fixture, "monitoring", "viewer");
    expect(await seen(monitoring)).toEqual(placement);
    expect(await phone({ op: "collapse", sectionId: null, collapsed: false }, monitoring)).toEqual({ status: 403, body: { error: "monitoring_read_only" } });
    // No device writes a whole layout or names a row the placement does not have, and neither door opens on the other side.
    for (const body of [{ layout: admitted }, { layout: admitted, revision: tidied.revision }, { command: { op: "move", rowId: "33333333-3333-4333-8333-333333333333", sectionId: section } }]) {
      expect((await remoteRequest(fixture, "POST", FLEET_SIDEBAR_PATH, JSON.stringify(body), full)).status).toBe(400);
    }
    for (const method of ["GET", "POST"]) expect((await remoteRequest(fixture, method, UNIFIED_SIDEBAR_PATH, method === "POST" ? JSON.stringify({ layout: admitted }) : undefined, full)).status).toBe(404);
    expect((await fetch(`${origin}${FLEET_SIDEBAR_PATH}`, { headers: { Origin: origin } })).status).toBe(404);
    expect((await fetch(`${origin}${UNIFIED_SIDEBAR_PATH}`, { headers: { Origin: "http://other.invalid" } })).status).toBe(401);
    expect(await seen()).toEqual(placement);

    // The older addresses work on this Console's own rows in the same placement, for the computer and for a device.
    const old = (body: unknown, target = "/api/v1/commodore/sidebar") => remoteRequest(fixture, "POST", target, JSON.stringify(body), full, { origin: `https://${BIND_HOST}:${fixture.remotePort}` });
    const above = JSON.parse((await old({ op: "create", name: "Old", rowId: first })).body) as { createdSectionId: string; order: string[]; sidebarLayout: { membership: Record<string, string> } };
    expect(above.order).toEqual([first, second, taskforce.id]);
    expect(above.sidebarLayout.membership).toEqual({ [first]: above.createdSectionId, [taskforce.id]: section });
    for (const body of [
      { op: "rename", sectionId: above.createdSectionId, name: "Older" }, { op: "reorder", sectionId: above.createdSectionId, direction: "down" }, { op: "collapse", sectionId: section, collapsed: true },
      { op: "move", rowId: second, sectionId: section, targetId: taskforce.id },
    ]) expect((await old(body)).status).toBe(200);
    expect((await old({ commodoreIds: [taskforce.id, second, first] }, "/api/v1/commodore/order")).status).toBe(200);
    expect(await seen()).toEqual({
      ...placement, sections: [{ id: section, name: "Fleet", collapsed: true }, { id: above.createdSectionId, name: "Older", collapsed: false }],
      membership: { [far.commodoreId]: section, [room]: section, [first]: above.createdSectionId, [second]: section }, order: [room, second, first, far.commodoreId],
    });
    expect((await old({ op: "delete", sectionId: above.createdSectionId, confirm: true })).status).toBe(200);
    expect((await old({ op: "move", rowId: far.commodoreId, sectionId: null })).status).toBe(404);
  });

  it("keeps a phone's change when a Desktop up to 1.390.0 writes the whole layout it read earlier", async () => {
    const fixture = await startFixture({ remote: true });
    const origin = fixture.loopbackEndpoint.replace(/\/$/u, "");
    const desktop = async (layout?: UnifiedSidebarLayout) => (await (await fetch(`${origin}${UNIFIED_SIDEBAR_PATH}`, {
      headers: { Origin: origin, "Content-Type": "application/json" }, ...(layout ? { method: "POST", body: JSON.stringify({ layout }) } : {}),
    })).json() as { layout: UnifiedSidebarLayout }).layout;
    const row = (commodoreId: string) => ({ consoleId: "machine-mac", commodoreId });
    const [a, b, c, d] = ["a", "b", "c", "d"].map(row);
    const section = (id: string, collapsed = false) => ({ id, name: id, collapsed });
    let own: UnifiedSidebarLayout = { v: 1, seeded: true, sections: [section("one"), section("two")], membership: [{ ...a!, sectionId: "one" }], order: [a!, b!, c!], unsectionedCollapsed: false };
    // Without a read of its own to compare with, the layout is taken as it is.
    expect(await desktop(own)).toEqual(own);
    const phone = async (command: unknown) => {
      const cookie = await joinAs(fixture, "full", "phone");
      const answer = await remoteRequest(fixture, "POST", FLEET_SIDEBAR_PATH, JSON.stringify({ command }), cookie, { origin: `https://${BIND_HOST}:${fixture.remotePort}` });
      expect(answer.status).toBe(200);
    };
    await phone({ op: "move", rowId: "c", sectionId: "one", targetId: "a" });
    await phone({ op: "collapse", sectionId: "one", collapsed: true });
    // The Desktop has not seen that. It names a section, files a row and finds a new one.
    own = { ...own, sections: [section("one"), { ...section("two"), name: "Second" }], membership: [...own.membership, { ...b!, sectionId: "two" }], order: [a!, b!, d!, c!] };
    expect(fleetSidebarPlacement(await desktop(own))).toEqual({
      v: 1, sections: [section("one", true), { ...section("two"), name: "Second" }], membership: { a: "one", b: "two", c: "one" }, order: ["c", "a", "b", "d"], unsectionedCollapsed: false,
    });
    // What it deletes and reorders is what it asked for, on top of the phone's change.
    own = { ...own, sections: [own.sections[1]!], membership: own.membership.filter((item) => item.sectionId === "two"), order: [d!, a!, b!, c!] };
    expect(fleetSidebarPlacement(await desktop(own))).toEqual({
      v: 1, sections: [{ ...section("two"), name: "Second" }], membership: { b: "two" }, order: ["d", "a", "b", "c"], unsectionedCollapsed: false,
    });
  });

  it("serves the commodore's own last reply as the roster preview without opening the read", async () => {
    const fixture = await startFixture({ remote: true });
    const origin = fixture.loopbackEndpoint.replace(/\/$/u, "");
    const created = await fetch(`${origin}/api/v1/commodore/create`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ alias: "명부 사령관" }) });
    expect(created.status).toBe(200);
    const { commodoreId } = await created.json() as { commodoreId: string };
    // 생성 응답이 빈 기록을 캐시하므로, 파일을 쓴 뒤 같은 데이터로 다시 띄워 사이드바와 같은 읽기를 탄다.
    const reply = `알\u0000겠어\n${"나".repeat(180)}`;
    fs.writeFileSync(path.join(fixture.dir, "fleet-home", "console", "commodore", commodoreId, "transcript.jsonl"), `${JSON.stringify({ seq: 1, at: 1, kind: "message", text: "사람은 미리보기가 아니다" })}\n${JSON.stringify({ seq: 2, at: 2, kind: "text", text: reply })}\n`);
    const restarted = await restartFixture(fixture);
    const next = restarted.loopbackEndpoint.replace(/\/$/u, "");
    const response = await fetch(`${next}${CONSOLE_ROSTER_PATH}`, { headers: { Origin: next } });
    expect(response.status).toBe(200);
    const body = await response.json() as { commodores: { preview?: string; commanders?: unknown }[] };
    expect(isConsoleRosterSummary(body)).toBe(true);
    expect(body.commodores[0]?.preview).toBe(`알겠어 ${"나".repeat(155)}`);
    expect(body.commodores[0]?.preview).not.toContain("\u0000");
    expect(JSON.stringify(body)).not.toContain("사람은 미리보기가 아니다");
    expect(body.commodores[0]?.commanders).toBeUndefined();
    expect((await fetch(`${next}${CONSOLE_ROSTER_PATH}`, { headers: { Origin: "http://other.invalid" } })).status).toBe(401);
    expect((await remoteRequest(restarted, "GET", CONSOLE_ROSTER_PATH)).status).toBe(401);
  });

  it("ships the sidebar's own sections on the roster without widening who may read it", async () => {
    const objectives = vi.spyOn(objectivesHost, "createObjectivesFeature");
    const fixture = await startFixture({ remote: true });
    const origin = fixture.loopbackEndpoint.replace(/\/$/u, "");
    const create = async (alias: string) => {
      const created = await fetch(`${origin}/api/v1/commodore/create`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ alias }) });
      expect(created.status).toBe(200);
      return (await created.json() as { commodoreId: string }).commodoreId;
    };
    const commodoreId = await create("섹션 사령관");
    const unsectionedId = await create("기본 사령관");
    const placed = await fetch(`${origin}/api/v1/commodore/sidebar`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ op: "create", name: "플릿", rowId: commodoreId }) });
    expect(placed.status).toBe(200);
    const { createdSectionId } = await placed.json() as { createdSectionId: string };
    expect((await fetch(`${origin}/api/v1/commodore/sidebar`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ op: "collapse", sectionId: createdSectionId, collapsed: true }) })).status).toBe(200);
    expect((await fetch(`${origin}/api/v1/commodore/sidebar`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ op: "collapse", sectionId: null, collapsed: true }) })).status).toBe(200);
    const listAll = vi.spyOn(objectives.mock.results[0]!.value as objectivesHost.ObjectivesFeature, "listAll");
    const response = await fetch(`${origin}${CONSOLE_ROSTER_PATH}`, { headers: { Origin: origin } });
    expect(response.status).toBe(200);
    const body = await response.json() as { sections?: { id: string; name: string; collapsed?: true }[]; unsectionedCollapsed?: true; commodores: { id: string; section?: string }[] };
    expect(isConsoleRosterSummary(body)).toBe(true);
    expect(body.sections).toEqual([{ id: createdSectionId, name: "플릿", collapsed: true }]);
    expect(body.unsectionedCollapsed).toBe(true);
    expect(body.commodores.map((row) => row.id)).toEqual([commodoreId, unsectionedId]);
    expect(listAll).toHaveBeenCalledTimes(1);
    expect(body.commodores.find((row) => row.id === commodoreId)?.section).toBe(createdSectionId);
    expect((await fetch(`${origin}${CONSOLE_ROSTER_PATH}`, { headers: { Origin: "http://other.invalid" } })).status).toBe(401);
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_PATH)).status).toBe(401);
  });

  it("admits the console only after the link grant is exchanged", async () => {
    const fixture = await startFixture({ remote: true });
    const token = grantTokenOf(await createLink(fixture));

    const joined = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token }));
    expect(joined.status).toBe(200);
    expect(joined.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(joined.body)).toEqual({ access: "full" });
    const cookie = joined.headers["set-cookie"]?.[0] ?? "";
    expect(cookie).toContain("Secure");

    const session = cookie.split(";")[0]!;
    await expect(remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, session)).resolves.toMatchObject({ status: 200 });
    await expect(remoteRequest(fixture, "GET", "/console/", undefined, session)).resolves.toMatchObject({ status: 200 });
    await expect(remoteRequest(fixture, "POST", "/mcp/private", "{}", session)).resolves.toMatchObject({ status: 404 });
  });

  it("preserves remote admission and stream lifetime on a multiplexed HTTP/2 connection", async () => {
    const fixture = await startFixture({ remote: true });
    const authority = `${BIND_HOST}:${fixture.remotePort}`;
    const client = http2.connect(`https://${authority}`, { rejectUnauthorized: false, servername: "" });
    try {
      // :authority만 보내도 소켓의 실제 리스너를 찾아야 한다. 로컬로 오인하면 이 요청이 통과한다.
      expect((await h2Request(client, { ":path": "/api/v1/objectives/records" })).status).toBe(401);
      const joined = await h2Request(client, { ":method": "POST", ":path": "/api/v1/join", "content-type": "application/json" }, JSON.stringify({ token: grantTokenOf(await createLink(fixture)) }));
      expect(joined.status).toBe(200);
      expect(JSON.parse(joined.body)).toEqual({ access: "full" });
      const cookie = cookiesOf(joined);
      const admitted = { ":path": "/api/v1/objectives/records", cookie };
      expect((await h2Request(client, admitted)).status).toBe(200);
      expect((await h2Request(client, { ...admitted, ":authority": "wrong.invalid", host: authority })).status).toBe(403);
      expect((await h2Request(client, { ...admitted, ":authority": authority, host: "wrong.invalid" })).status).toBe(403);
      expect((await h2Request(client, { ...admitted, ":authority": authority, host: authority })).status).toBe(200);
      expect(client.alpnProtocol).toBe("h2");
      expect(client.remoteSettings.enableConnectProtocol).not.toBe(true);

      const open = async (streamPath: string) => {
        const stream = client.request({ ":path": streamPath, origin: `https://${authority}`, cookie });
        const probe = readEventStream(stream);
        const headers = await new Promise<http2.IncomingHttpHeaders>((resolve, reject) => {
          stream.once("response", resolve);
          stream.once("error", reject);
          stream.end();
        });
        expect(headers[":status"]).toBe(200);
        expect(headers.connection).toBeUndefined();
        return probe;
      };
      const objectiveRecords = await open("/api/v1/objectives/events");
      const update = await open("/api/v1/desktop/update/events");
      await update.waitFor("desktop:update", () => true);
      // 두 SSE가 끝나지 않은 동안에도 같은 세션에서 일반 응답을 받는다.
      expect((await h2Request(client, admitted)).status).toBe(200);
      const device = (await readRemoteStatus(fixture)).devices[0]!;
      expect(await revoke(fixture, `access-sessions/${device.sessionHandle}`)).toBe(204);
      await objectiveRecords.waitForClose();
      await update.waitForClose();
      expect((await h2Request(client, admitted)).status).toBe(401);

      // 비어 있는 h2 세션과 H1 폴백의 SSE가 남아도 리스너 종료가 끝나야 한다.
      const fallbackCookie = await joinAs(fixture, "full", "fallback");
      const fallback = await openRemoteEvents(fixture, fallbackCookie);
      const closed = new Promise<void>((resolve) => client.once("close", resolve));
      await stopFixture(fixture);
      await closed;
      await fallback.waitForClose();
    } finally {
      client.destroy();
    }
  }, 10_000);

  it("spends a link grant on its first exchange and pairs the device", async () => {
    const fixture = await startFixture({ remote: true });
    const token = grantTokenOf(await createLink(fixture));

    const first = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token, device: "once" }));
    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ access: "full" });
    expect((first.headers["set-cookie"] ?? []).some((cookie) => cookie.startsWith("fleet_console_pairing_"))).toBe(true);

    const second = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token, device: "once" }));
    expect(second.status).toBe(401);

    const monitorCookie = await joinAs(fixture, "monitoring", "monitor-once");
    const resumedMonitor = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({}), monitorCookie);
    expect(resumedMonitor.status).toBe(200);
    expect(resumedMonitor.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(resumedMonitor.body)).toEqual({ access: "monitoring" });
  });

  it("refuses a remote link grant presented to the loopback listener", async () => {
    const fixture = await startFixture({ remote: true });
    const token = grantTokenOf(await createLink(fixture));

    const joined = await fetch(`${fixture.loopbackEndpoint}api/v1/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });

    expect(joined.status).toBe(401);
  });

  it("leaves the join endpoint as the only door a session-less request can reach", async () => {
    const fixture = await startFixture({ remote: true });

    // 브라우저는 자기서명 인증서의 지문을 대조할 수 없어 페어링을 끝낼 수 없다. 설명 표면조차 두지 않는다.
    for (const path of ["/", "/join", "/console/", "/api/v1/state", "/api/v1/objectives/records", "/plugin-runtime/manifest"]) {
      await expect(remoteRequest(fixture, "GET", path)).resolves.toMatchObject({ status: 401 });
    }
    await expect(remoteRequest(fixture, "POST", "/join")).resolves.toMatchObject({ status: 401 });

    // 통과하는 것은 이 하나뿐이며, 자격이 없으면 401로 끝난다 — 열려 있다는 것과 들여보낸다는 것은 다르다.
    await expect(remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token: "not-a-grant" })))
      .resolves.toMatchObject({ status: 401 });
  });

  // 세션 쿠키는 포트로 갈리지 않는다 — 같은 호스트의 다른 포트 페이지가 쿠키를 싣고 보낸 쓰기는 Origin이 달라 거절된다.
  it("refuses a remote write whose Origin is another page's and admits the listener's own or none", async () => {
    const fixture = await startFixture({ remote: true });
    const cookie = await joinAs(fixture, "full", "phone");
    const own = `https://${BIND_HOST}:${fixture.remotePort}`;

    await expect(remoteRequest(fixture, "GET", "/api/v1/browser", undefined, cookie, { origin: `https://${BIND_HOST}:${fixture.remotePort + 1}` }))
      .resolves.toMatchObject({ status: 404 });
    for (const headers of [{ origin: own }, {}] as Record<string, string>[]) {
      const admitted = await remoteRequest(fixture, "GET", "/api/v1/browser", undefined, cookie, headers);
      expect(admitted.status).not.toBe(404);
    }

    // 세션 없이 닿는 join도 같은 규칙이다 — 다른 Origin은 본문을 읽기 전에 403, 같은 Origin·없음은 기존 판정(자격 없음 401).
    const join = JSON.stringify({ token: "not-a-grant" });
    await expect(remoteRequest(fixture, "POST", "/api/v1/join", join, undefined, { origin: `https://${BIND_HOST}:${fixture.remotePort + 1}` }))
      .resolves.toMatchObject({ status: 403 });
    for (const headers of [{ origin: own }, {}] as Record<string, string>[]) {
      await expect(remoteRequest(fixture, "POST", "/api/v1/join", join, undefined, headers)).resolves.toMatchObject({ status: 401 });
    }
  });

  /**
   * 서로 다른 기기는 동시에 붙고, 한 기기는 세션 하나만 가진다 — 같은 기기가 다시 join하면
   * 자기 옛 세션만 안내 없이 조용히 대체하고 다른 기기의 세션은 건드리지 않는다.
   */
  it("keeps concurrent sessions across distinct paired devices and silently replaces only the same device's prior session", async () => {
    const realNow = Date.now.bind(Date);
    let clockOffset = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + clockOffset);
    const fixture = await startFixture({ remote: true });
    const first = await joinAs(fixture, "full", "first");
    const firstStream = await openRemoteEvents(fixture, first);
    const secondLink = await createLink(fixture);
    const secondJoin = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token: grantTokenOf(secondLink), device: "second" }));
    expect(secondJoin.status).toBe(200);
    expect(JSON.parse(secondJoin.body)).toEqual({ access: "full" });
    const second = cookiesOf(secondJoin);
    const secondStream = await openRemoteEvents(fixture, second);
    const monitor = await joinAs(fixture, "monitoring", "watcher");
    const monitorStream = await openRemoteEvents(fixture, monitor);

    try {
      // 세 기기 모두 동시에 살아 있고, 어느 쪽도 superseded로 끊기지 않는다.
      const held = await readRemoteStatus(fixture);
      expect(held.devices).toHaveLength(3);
      expect(held.devices.filter((entry) => entry.sessionHandle !== null).map((entry) => entry.device).sort()).toEqual(["first", "second", "watcher"]);
      for (const cookie of [first, second, monitor]) {
        expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, cookie)).status).toBe(200);
      }

      // 같은 기기(first)가 세션 없이 페어링 쿠키만으로 다시 join하면(앱·브라우저를 다시 켜 세션 쿠키가 사라졌다) first의
      // 옛 세션과 SSE만 안내 없이 닫히고 second·watcher는 유지된다. 살아 있는 세션을 들고 붙으면 그 세션이 이어진다
      // (계약 7.1, 아래 "keeps an old Desktop's remote control…").
      const firstPairing = first.split("; ").find((cookie) => cookie.startsWith("fleet_console_pairing_"))!;
      const resumed = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({}), firstPairing);
      expect(resumed.status).toBe(200);
      expect(JSON.parse(resumed.body)).toEqual({ access: "full" });
      const current = cookiesOf(resumed);
      await firstStream.waitForClose();
      expect(firstStream.seen("control:reclaimed")).toBe(0);
      const oldFirst = await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, first);
      expect(oldFirst.status).toBe(401);
      expect(JSON.parse(oldFirst.body)).toEqual({ error: "unauthorized" });
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, current)).status).toBe(200);
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, second)).status).toBe(200);
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, monitor)).status).toBe(200);
      expect(secondStream.seen("control:reclaimed")).toBe(0);
      expect(monitorStream.seen("control:reclaimed")).toBe(0);

      // 미인증·무관 쿠키·페어링 단독 쿠키는 사유 없는 401이다.
      const secondPairing = second.split("; ").find((cookie) => cookie.startsWith("fleet_console_pairing_"))!;
      for (const cookie of [undefined, "unrelated=secret", secondPairing]) {
        const denied = await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, cookie);
        expect(denied.status).toBe(401);
        expect(JSON.parse(denied.body)).toEqual({ error: "unauthorized" });
      }
      const resumedStatus = await readRemoteStatus(fixture);
      expect(resumedStatus.rejectedJoins.count).toBe(0);
      expect(resumedStatus.devices.filter((entry) => entry.sessionHandle !== null).map((entry) => entry.device).sort()).toEqual(["first", "second", "watcher"]);

      // 주인 회수는 해당 세션 스트림만 닫고 재연결 표면에 reason: "reclaimed"를 남긴다(다른 기기 무영향).
      const device = resumedStatus.devices.find((entry) => entry.device === "first")!;
      const stream = await openRemoteEvents(fixture, current);
      expect(await revoke(fixture, `access-sessions/${device.sessionHandle}`)).toBe(204);
      await expect(stream.waitFor("control:reclaimed", () => true)).resolves.toEqual({ reason: "reclaimed" });
      await stream.waitForClose();
      const reclaimed = await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, current);
      expect(reclaimed.status).toBe(401);
      expect(JSON.parse(reclaimed.body)).toEqual({ error: "unauthorized", reason: "reclaimed" });
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, second)).status).toBe(200);
      // 회수된 세션은 살아 있지 않으므로 그 쿠키를 싣고 다시 붙어도 이어받지 못한다(계약 7.1의 재사용은 살아 있는 세션만):
      // 사람이 reopen()으로 다시 붙으면 새 세션이 열리고, 회수된 쿠키는 계속 401이다.
      const sessionCookieOf = (cookies: string) => cookies.split("; ").find((pair) => pair.startsWith("fleet_console_session_"));
      const reopenedAfterReclaim = await remoteRequest(fixture, "POST", "/api/v1/join", "{}", current);
      expect(reopenedAfterReclaim.status).toBe(200);
      expect(sessionCookieOf(cookiesOf(reopenedAfterReclaim))).toBeDefined();
      expect(sessionCookieOf(cookiesOf(reopenedAfterReclaim))).not.toBe(sessionCookieOf(current));
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, current)).status).toBe(401);
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, cookiesOf(reopenedAfterReclaim))).status).toBe(200);

      // 재시작은 메모리 사유를 잊어 사유 없는 401이 된다. 페어링은 남고 다시 join할 수 있다.
      const restarted = await restartFixture(fixture);
      const vanished = await remoteRequest(restarted, "GET", "/api/v1/objectives/records", undefined, current);
      expect(vanished.status).toBe(401);
      expect(JSON.parse(vanished.body)).toEqual({ error: "unauthorized" });
      const reopened = await remoteRequest(restarted, "POST", "/api/v1/join", "{}", current);
      expect(reopened.status).toBe(200);
      expect(JSON.parse(reopened.body)).toEqual({ access: "full" });
      let reopenedCookie = cookiesOf(reopened);
      await expect(remoteRequest(restarted, "GET", "/api/v1/objectives/records", undefined, reopenedCookie)).resolves.toMatchObject({ status: 200 });

      // 유휴 만료는 그 세션의 모든 장수명 채널을 함께 닫는다 — Objective 스트림만이 아니라 다른 SSE도.
      // 루프백 구독은 그대로 남고, 페어링된 기기는 말없이 다시 붙는다.
      const writeLocal = async <T = unknown>(route: string, method: string, body: unknown): Promise<T> => {
        const response = await fetch(`${restarted.loopbackEndpoint}api/v1/${route}`, {
          method, headers: { Origin: restarted.loopbackEndpoint.replace(/\/$/u, ""), "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        expect(response.ok).toBe(true);
        return response.json() as Promise<T>;
      };
      const grant = await writeLocal<{ folderGrantId: string }>("theaters/folder-grants", "POST", { path: restarted.dir });
      const { commodoreId } = await writeLocal<{ commodoreId: string }>("commodore/create", "POST", { alias: "Remote seat fixture" });
      const { theaterId } = await writeLocal<{ theaterId: string }>("commodore/theaters/add", "POST", { commodoreId, folderGrantId: grant.folderGrantId });
      const { objectiveRecord } = await writeLocal<{ objectiveRecord: { id: string } }>("objectives/records", "POST", { commodoreId, theaterId, type: "agent", pluginId: null, title: "before-idle", payload: {} });
      const idleStream = await openRemoteEvents(restarted, reopenedCookie);
      const secondIdleStream = await openRemoteEvents(restarted, reopenedCookie);
      const localStream = await openLoopbackEvents(restarted);
      const idleUpdate = await openRemoteEvents(restarted, reopenedCookie, "/api/v1/desktop/update/events");
      try {
        await idleUpdate.waitFor("desktop:update", () => true);
        clockOffset += 61 * 60_000;
        await writeLocal(`objectives/records/${objectiveRecord.id}`, "PATCH", { title: "after-idle" });
        await idleStream.waitForClose();
        await secondIdleStream.waitForClose();
        for (const idle of [idleStream, secondIdleStream]) {
          expect(idle.seen("objective:changed")).toBe(0);
          expect(idle.seen("control:reclaimed")).toBe(0);
        }
        await localStream.waitFor("objective:changed", (data) => data.objectiveRecord.title === "after-idle");
        // 만료는 위 전송에서 이미 판정됐다. 다른 스트림은 자기 방송을 기다리지 않고 같은 종료 신호로 닫혀 있어야 한다.
        await idleUpdate.waitForClose();
        const expired = await remoteRequest(restarted, "GET", "/api/v1/objectives/records", undefined, reopenedCookie);
        expect(expired.status).toBe(401);
        expect(JSON.parse(expired.body)).toEqual({ error: "unauthorized" });
        const rejoined = await remoteRequest(restarted, "POST", "/api/v1/join", "{}", reopenedCookie);
        expect(rejoined.status).toBe(200);
        expect(JSON.parse(rejoined.body)).toEqual({ access: "full" });
        reopenedCookie = cookiesOf(rejoined);
        const freshStream = await openRemoteEvents(restarted, reopenedCookie);
        try {
          await writeLocal(`objectives/records/${objectiveRecord.id}`, "PATCH", { title: "after-rejoin" });
          await freshStream.waitFor("objective:changed", (data) => data.objectiveRecord.title === "after-rejoin");
          expect(idleStream.seen("objective:changed")).toBe(0);
        } finally { freshStream.close(); }
      } finally {
        localStream.close();
        idleStream.close();
        secondIdleStream.close();
        idleUpdate.close();
      }

      // 언페어링은 돌아올 권한까지 걷는다. 남은 쿠키에는 사유도 재합류도 주지 않는다.
      const reopenedDevice = (await readRemoteStatus(restarted)).devices.find((entry) => entry.device === "first")!;
      expect(await revoke(restarted, `access-sessions/${reopenedDevice.sessionHandle}`)).toBe(204);
      expect(await revoke(restarted, `paired-devices/${device.id}`)).toBe(204);
      const unpaired = await remoteRequest(restarted, "GET", "/api/v1/objectives/records", undefined, reopenedCookie);
      expect(JSON.parse(unpaired.body)).toEqual({ error: "unauthorized" });
      await expect(remoteRequest(restarted, "POST", "/api/v1/join", "{}", reopenedCookie)).resolves.toMatchObject({ status: 401 });
    } finally {
      firstStream.close();
      secondStream.close();
      monitorStream.close();
    }
  });

  /**
   * 옛 Desktop(0.33.0~0.49.2)은 원격에 붙을 때 자기가 join하고 셸(원격 조작 능력 포함)을 게시한 뒤 서버의 `/console/`을
   * 싣는다. 그 화면은 이제 새 웹 화면이고, 공유 연결이 열리며 토큰 없는 join(계약 7.1, 사유 `open`)을 한 번 더 보낸다.
   * 옛 셸은 그 join을 모르므로 다시 게시하지 않는다 — 같은 페어링의 그 창은 원격 조작을 그대로 가져야 한다(계약 9절).
   */
  it("keeps an old Desktop's remote control after the served screen joins again without a token", async () => {
    const fixture = await startFixture({ remote: true });
    const cookie = await joinAs(fixture, "full", "desktop");
    const origin = `https://${BIND_HOST}:${fixture.remotePort}`;
    const electron = { "user-agent": "Electron/42" };
    const shell = { homeOrigin: "http://127.0.0.1:50692", version: "0.49.2", capabilities: ["browser-remote-control"] };
    const published = await remoteRequest(fixture, "PUT", "/api/v1/desktop/shell", JSON.stringify(shell), cookie, { origin, ...electron });
    expect(published.status).toBe(204);
    const surface = async (cookies: string) => JSON.parse((await remoteRequest(fixture, "GET", "/api/v1/browser", undefined, cookies, { "sec-fetch-site": "same-origin", ...electron })).body).surfaceMode;
    expect(await surface(cookie)).toBe("remote");

    const rejoined = await remoteRequest(fixture, "POST", "/api/v1/join", "{}", cookie, { origin, ...electron });
    expect(rejoined.status).toBe(200);
    const merged = new Map(cookie.split("; ").map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const));
    for (const pair of cookiesOf(rejoined).split("; ").filter(Boolean)) merged.set(pair.slice(0, pair.indexOf("=")), pair);
    const next = [...merged.values()].join("; ");

    // 다시 붙기는 그 세션을 잇는다: 세션 쿠키 값이 같고, 셸이 게시한 원격 조작이 남으며, 옛 쿠키도 그대로 통한다.
    const sessionOf = (cookies: string) => cookies.split("; ").find((pair) => pair.startsWith("fleet_console_session_"));
    expect(sessionOf(cookie)).toBeDefined();
    expect(sessionOf(next)).toBe(sessionOf(cookie));
    expect(await surface(next)).toBe("remote");
    expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, cookie)).status).toBe(200);
  });

  /**
   * 창은 뜨자마자 "돌아갈 곳"을 한 번 묻는다. 재기동한 콘솔은 앞선 게시를 잊었으므로 셸이 다시
   * 게시하는데, 그 순간이 물음보다 늦으면 첫 답은 빈손이다 — 그 뒤늦은 게시는 이미 붙어 있는
   * 그 창의 스트림으로 가야 하고, 그 뒤 다시 붙는 창은 붙는 순간 그 집을 받아야 한다.
   */
  it("carries a home published after the window attached to that window's stream, and to its next attach", async () => {
    const fixture = await startFixture({ remote: true });
    const cookie = await joinAs(fixture, "full", "desktop");
    const origin = `https://${BIND_HOST}:${fixture.remotePort}`;
    const home = "http://127.0.0.1:50692";
    const attached = await openRemoteEvents(fixture, cookie, undefined, true);
    const localDesktop = await openLoopbackEvents(fixture, undefined, true);
    await expect(localDesktop.waitFor("computer-capture:state", () => true)).resolves.toEqual({ targets: [], target: null, unavailableObjectiveId: null });
    localDesktop.close();

    const published = await remoteRequest(fixture, "PUT", "/api/v1/desktop/shell", JSON.stringify({ homeOrigin: home }), cookie, { origin });
    expect(published.status).toBe(204);
    await expect(attached.waitFor("desktop:shell", (data) => data.homeOrigin === home)).resolves.toEqual({ homeOrigin: home });
    // 원격 Desktop은 자기 셸 상태만 받고 로컬 Computer Use의 대상 스냅샷은 받지 않는다.
    expect(attached.seen("computer-capture:state")).toBe(0);
    attached.close();

    const reattached = await openRemoteEvents(fixture, cookie, undefined, true);
    await expect(reattached.waitFor("desktop:shell", (data) => data.homeOrigin === home)).resolves.toEqual({ homeOrigin: home });
    expect(reattached.seen("computer-capture:state")).toBe(0);
    reattached.close();
  });

  /** 저장된 것은 해시뿐이다 — 이 파일이 새어도 그것으로 붙을 수 없다. */
  it("writes no pairing secret to disk", async () => {
    const fixture = await startFixture({ remote: true });
    const cookies = await joinAs(fixture, "full", "MacBook Pro");
    const secret = /fleet_console_pairing_\d+=([^;]+)/u.exec(cookies)?.[1];
    expect(secret).toBeTruthy();

    const stored = fs.readFileSync(path.join(fixture.dir, "fleet-home", "console", "remote", "paired-devices.json"), "utf8");

    expect(stored).not.toContain(secret!);
    expect(JSON.parse(stored)).toMatchObject({ version: 1, devices: [{ device: "MacBook Pro", access: "full" }] });
  });

  it("replaces the existing pairing and its live session on re-pair without duplicating devices or clearing old credentials on failure", async () => {
    const fixture = await startFixture({ remote: true });
    const initialCookies = await joinAs(fixture, "monitoring", "Phone");
    const initialPairing = initialCookies.split("; ").find((cookie) => cookie.startsWith("fleet_console_pairing_"))!;
    const before = await readRemoteStatus(fixture);
    expect(before.devices).toHaveLength(1);
    const initialId = before.devices[0]!.id;

    // 1. 실패한 재페어링(잘못된 token)은 옛 페어링·활성 세션·클라이언트 페어링 쿠키를 건드리지 않는다.
    const failed = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token: "bogus-token" }), initialCookies);
    expect(failed.status).toBe(401);
    expect(failed.headers["set-cookie"]).toBeUndefined();
    expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, initialCookies)).status).toBe(200);
    expect((await readRemoteStatus(fixture)).devices.map((entry) => entry.id)).toEqual([initialId]);

    // 2. 유효한 페어링 쿠키를 든 채 새 full 링크로 재페어링하면 목록이 중복되지 않고 새 등급으로 교체된다.
    const oldStream = await openRemoteEvents(fixture, initialCookies);
    try {
      const upgradeLink = await createLink(fixture);
      const repaired = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token: grantTokenOf(upgradeLink) }), initialCookies);
      expect(repaired.status).toBe(200);
      expect(JSON.parse(repaired.body)).toEqual({ access: "full" });
      const repairedCookies = cookiesOf(repaired);

      // 옛 세션과 SSE는 control:reclaimed 없이 조용히 닫히고, 옛 페어링 쿠키는 더 이상 통하지 않는다.
      await oldStream.waitForClose();
      expect(oldStream.seen("control:reclaimed")).toBe(0);
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, initialCookies)).status).toBe(401);
      expect((await remoteRequest(fixture, "POST", "/api/v1/join", "{}", initialPairing)).status).toBe(401);

      const after = await readRemoteStatus(fixture);
      expect(after.devices).toHaveLength(1);
      expect(after.devices[0]!.id).not.toBe(initialId);
      expect(after.devices[0]!.access).toBe("full");
      expect(after.devices[0]!.device).toBe("Phone");
      expect(after.devices[0]!.sessionHandle).not.toBeNull();
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, repairedCookies)).status).toBe(200);
    } finally {
      oldStream.close();
    }
  });

  it("admits pairing-only reads only on the exact console-roster path and retires legacy sidebar/handoff/standalone routes", async () => {
    const fixture = await startFixture({ remote: true });
    const fullCookies = await joinAs(fixture, "full", "sidebar-guard-device");
    const pairingOnly = fullCookies.split("; ").find((cookie) => cookie.startsWith("fleet_console_pairing_"))!;
    const fullSession = fullCookies.split("; ").find((cookie) => cookie.startsWith("fleet_console_session_"))!;
    const originHeaders = { Origin: `https://${BIND_HOST}:${fixture.remotePort}` };

    // 기준 확인: 현행 명부 정확 일치 경로만 페어링 쿠키만으로 통과한다.
    expect((await remoteRequest(fixture, "GET", CONSOLE_ROSTER_PATH, undefined, pairingOnly, originHeaders)).status).toBe(200);

    // 퇴역한 구 사이드바 릴레이, 정규화 우회(%-인코딩·겹친 슬래시·대소문자·dot-segment),
    // 명부 하위 경로, 일반 API는 페어링 쿠키만으로 전부 401이어야 한다.
    const deniedForPairingOnly: ReadonlyArray<readonly [string, string, string | undefined]> = [
      ["GET", "/api/v1/console-sidebar/runtime", undefined],
      ["POST", "/api/v1/console-sidebar/alias", "{}"],
      ["GET", "/api/v1/console-roster/runtime", undefined],
      ["GET", "/api/v1/console-roster/changes", undefined],
      ["POST", "/api/v1/console-roster/preferences", "{}"],
      ["GET", "/api/v1/console-roster/extra", undefined],
      ["GET", "/api/v1/console-roster/", undefined],
      ["GET", "//127.0.0.1/api/v1/console-roster", undefined],
      ["GET", "/api/v1/foo/../console-roster", undefined],
      ["GET", "/api/v1/status", undefined],
      ["GET", "/api/v1/objectives/records", undefined],
    ];
    for (const [method, targetPath, body] of deniedForPairingOnly) {
      const response = await remoteRequest(fixture, method, targetPath, body, pairingOnly, originHeaders);
      expect(response.status, `${method} ${targetPath}`).toBe(401);
      expect(JSON.parse(response.body), `${method} ${targetPath}`).toEqual({ error: "unauthorized" });
    }

    // 살아 있는 full 세션에서도 퇴역한 구 릴레이·handoff·standalone-cli 경로는 등록되지 않아 404다.
    for (const [method, targetPath, body] of [
      ["GET", "/api/v1/console-sidebar/runtime", undefined],
      ["POST", "/api/v1/console-sidebar/alias", "{}"],
      ["GET", "/api/v1/console-roster/runtime", undefined],
      ["GET", "/api/v1/console-roster/changes", undefined],
      ["POST", "/api/v1/desktop/handoff", "{}"],
      ["POST", "/api/v1/standalone-cli/ticket", JSON.stringify({ cli: "claude" })],
    ] as const) {
      expect((await remoteRequest(fixture, method, targetPath, body, fullSession, originHeaders)).status, `${method} ${targetPath}`).toBe(404);
    }
  });

  it("does not emit control:changed when remote full sessions join or are revoked", async () => {
    const fixture = await startFixture({ remote: true });
    const origin = new URL(fixture.loopbackEndpoint).origin;
    const local = (route: string, method: string, body: unknown) => fetch(`${origin}/api/v1/${route}`, {
      method,
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const beforeJoinStream = await openLoopbackEvents(fixture);
    let afterJoinStream: EventProbe | null = null;
    try {
      await beforeJoinStream.waitFor("objective-use:state", () => true);
      expect(beforeJoinStream.seen("control:changed")).toBe(0);

      await joinAs(fixture, "full", "remote-mac");
      afterJoinStream = await openLoopbackEvents(fixture);
      await afterJoinStream.waitFor("objective-use:state", () => true);

      // 퇴역한 standalone-cli 라우트는 로컬에서도 404다.
      expect((await local("standalone-cli/ticket", "POST", { cli: "claude" })).status).toBe(404);
      expect((await local("standalone-cli/stop", "POST", { cli: "claude" })).status).toBe(404);

      // 회수 뒤에도 루프백 SSE로 control:changed 프레임이 나가지 않는다(다른 SSE 이벤트로 플러시를 확인).
      const activeHandle = (await readRemoteStatus(fixture)).devices[0]!.sessionHandle!;
      expect(await revoke(fixture, `access-sessions/${activeHandle}`)).toBe(204);
      expect((await local("desktop/shell", "PUT", { homeOrigin: origin })).status).toBe(204);
      await beforeJoinStream.waitFor("desktop:shell", (data) => data.homeOrigin === origin);
      await afterJoinStream.waitFor("desktop:shell", (data) => data.homeOrigin === origin);
      expect(beforeJoinStream.seen("control:changed")).toBe(0);
      expect(afterJoinStream.seen("control:changed")).toBe(0);
    } finally {
      beforeJoinStream.close();
      afterJoinStream?.close();
    }
  });

  it("reports live session handles for multiple concurrent devices and isolates single-session disconnect and unpair", async () => {
    const fixture = await startFixture({ remote: true });
    const origin = new URL(fixture.loopbackEndpoint).origin;
    const cookiesA = await joinAs(fixture, "full", "Device-A");
    const cookiesB = await joinAs(fixture, "full", "Device-B");
    const cookiesC = await joinAs(fixture, "monitoring", "Device-C");
    const streamA = await openRemoteEvents(fixture, cookiesA);
    const streamB = await openRemoteEvents(fixture, cookiesB);
    const streamC = await openRemoteEvents(fixture, cookiesC);
    let streamA2: EventProbe | null = null;
    try {
      await Promise.all([
        streamA.waitFor("objective-use:state", () => true),
        streamB.waitFor("objective-use:state", () => true),
        streamC.waitFor("objective-use:state", () => true),
      ]);

      // 1. 세 기기가 동시에 붙어 있을 때 관리 상태 목록이 서로 다른 non-null sessionHandle을 모두 보고한다.
      const initial = await readRemoteStatus(fixture);
      const devA = initial.devices.find((entry) => entry.device === "Device-A")!;
      const devB = initial.devices.find((entry) => entry.device === "Device-B")!;
      const devC = initial.devices.find((entry) => entry.device === "Device-C")!;
      expect(devA.sessionHandle).not.toBeNull();
      expect(devB.sessionHandle).not.toBeNull();
      expect(devC.sessionHandle).not.toBeNull();
      expect(new Set([devA.sessionHandle, devB.sessionHandle, devC.sessionHandle]).size).toBe(3);

      // 2. A의 세션만 끊으면 A만 control:reclaimed + 401 reason:"reclaimed"를 받고 B·C는 그대로 살아 있다.
      expect(await revoke(fixture, `access-sessions/${devA.sessionHandle}`)).toBe(204);
      await expect(streamA.waitFor("control:reclaimed", () => true)).resolves.toEqual({ reason: "reclaimed" });
      await streamA.waitForClose();
      const deniedA = await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, cookiesA);
      expect(deniedA.status).toBe(401);
      expect(JSON.parse(deniedA.body)).toEqual({ error: "unauthorized", reason: "reclaimed" });

      const afterDisconnect = await readRemoteStatus(fixture);
      expect(afterDisconnect.devices.find((entry) => entry.id === devA.id)?.sessionHandle).toBeNull();
      expect(afterDisconnect.devices.find((entry) => entry.id === devB.id)?.sessionHandle).toBe(devB.sessionHandle);
      expect(afterDisconnect.devices.find((entry) => entry.id === devC.id)?.sessionHandle).toBe(devC.sessionHandle);
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, cookiesB)).status).toBe(200);
      expect((await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, cookiesC)).status).toBe(200);
      expect(streamB.seen("control:reclaimed")).toBe(0);
      expect(streamC.seen("control:reclaimed")).toBe(0);

      // 3. A가 쿠키로 재합류한 뒤 A의 페어링을 해지하면 A의 열린 SSE에 control:reclaimed 후 닫히고,
      //    재합류는 401 + Set-Cookie Max-Age=0으로 거부되며, B·C의 페어링·세션·SSE는 전혀 영향받지 않는다.
      const rejoinA = await remoteRequest(fixture, "POST", "/api/v1/join", "{}", cookiesA);
      expect(rejoinA.status).toBe(200);
      expect(JSON.parse(rejoinA.body)).toEqual({ access: "full" });
      const refreshedCookiesA = cookiesOf(rejoinA);
      streamA2 = await openRemoteEvents(fixture, refreshedCookiesA);
      await streamA2.waitFor("objective-use:state", () => true);

      expect(await revoke(fixture, `paired-devices/${devA.id}`)).toBe(204);
      await expect(streamA2.waitFor("control:reclaimed", () => true)).resolves.toEqual({ reason: "reclaimed" });
      await streamA2.waitForClose();

      const afterUnpairReq = await remoteRequest(fixture, "GET", "/api/v1/objectives/records", undefined, refreshedCookiesA);
      expect(afterUnpairReq.status).toBe(401);
      expect(JSON.parse(afterUnpairReq.body)).toEqual({ error: "unauthorized" });

      const failedRejoinA = await remoteRequest(fixture, "POST", "/api/v1/join", "{}", refreshedCookiesA);
      expect(failedRejoinA.status).toBe(401);
      expect(JSON.parse(failedRejoinA.body)).toEqual({ error: "unauthorized" });
      expect((failedRejoinA.headers["set-cookie"] ?? []).some((cookie) => cookie.includes("fleet_console_pairing_") && cookie.includes("Max-Age=0"))).toBe(true);

      const afterUnpair = await readRemoteStatus(fixture);
      expect(afterUnpair.devices.map((entry) => entry.device).sort()).toEqual(["Device-B", "Device-C"]);
      expect(afterUnpair.devices.find((entry) => entry.id === devB.id)?.sessionHandle).toBe(devB.sessionHandle);
      expect(afterUnpair.devices.find((entry) => entry.id === devC.id)?.sessionHandle).toBe(devC.sessionHandle);

      // B·C의 SSE 스트림이 실제 브로드캐스트를 계속 수신하는지 확인한다.
      const created = await fetch(`${origin}/api/v1/commodore/create`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ alias: "Alive check" }),
      });
      expect(created.status).toBe(200);
      const { commodoreId } = await created.json() as { commodoreId: string };
      const { folderGrantId } = await (await fetch(`${origin}/api/v1/theaters/folder-grants`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ path: fixture.dir }),
      })).json() as { folderGrantId: string };
      const { theaterId } = await (await fetch(`${origin}/api/v1/commodore/theaters/add`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ commodoreId, folderGrantId }),
      })).json() as { theaterId: string };
      const obj = await fetch(`${origin}/api/v1/objectives/records`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ commodoreId, theaterId, title: "still-streaming" }),
      });
      expect(obj.status).toBe(201);
      await streamB.waitFor("objective:changed", (data) => data.objectiveRecord?.title === "still-streaming");
      await streamC.waitFor("objective:changed", (data) => data.objectiveRecord?.title === "still-streaming");
      expect(streamB.seen("control:reclaimed")).toBe(0);
      expect(streamC.seen("control:reclaimed")).toBe(0);
    } finally {
      streamA.close();
      streamA2?.close();
      streamB.close();
      streamC.close();
    }
  });
});

describe.skipIf(REMOTE_HOST === null)("machines behind a server", () => {
  const owner = "machines-owner";
  const native = (origin: string, token: string) => ({ "Content-Type": "application/json", Origin: origin, Authorization: `Bearer ${token}`, [DESKTOP_BROWSER_OWNER_HEADER]: owner });
  const stubDesktop = (): void => {
    vi.stubEnv(DESKTOP_DEVELOPMENT_ENV, "1");
    vi.stubEnv(DESKTOP_PROTOCOL_VERSION_ENV, String(DESKTOP_PROTOCOL_VERSION));
    vi.stubEnv(DESKTOP_OWNER_KIND_ENV, "desktop");
    vi.stubEnv(DESKTOP_OWNER_ID_ENV, owner);
    vi.stubEnv(DESKTOP_RESOURCE_ROOT_ENV, fileURLToPath(new URL("../../fleet-console", import.meta.url)));
  };
  afterEach(() => { vi.unstubAllEnvs(); });

  it("judges a relayed loopback request as the paired device, never as the person at the machine", async () => {
    stubDesktop();
    vi.stubEnv(DESKTOP_LOCAL_KEY_ENV, DESKTOP_LOCAL_KEY_REQUIRED);
    const machine = await startFixture({ remote: false });
    const origin = machine.loopbackEndpoint.replace(/\/$/u, "");
    const open = async (access: string) => (await (await fetch(`${origin}${RELAY_SESSIONS_PATH}`, { method: "POST", headers: native(origin, machine.lockToken), body: JSON.stringify({ access }) })).json() as { session: string }).session;
    const send = (method: string, target: string, session: string | null, extra: Record<string, string> = {}) => fetch(`${origin}${target}`, {
      method,
      headers: { Origin: origin, [LOCAL_KEY_HEADER]: machine.lockToken, [RELAYED_REQUEST_HEADER]: "1", "Content-Type": "application/json", ...(session ? { Cookie: `${remoteAuth.sessionCookieName(Number(new URL(origin).port))}=${session}` } : {}), ...extra },
      ...(method === "POST" ? { body: "{}" } : {}),
    }).then((response) => response.status);
    const full = await open("full");
    const monitoring = await open("monitoring");

    expect(await send("GET", API_CONTRACT_PATH, full)).toBe(200);
    expect(await send("GET", API_CONTRACT_PATH, monitoring)).toBe(200);
    expect(await send("GET", API_CONTRACT_PATH, null)).toBe(401);
    expect(await send("GET", API_CONTRACT_PATH, full, { [LOCAL_KEY_HEADER]: "wrong" })).toBe(401);
    expect(await send("POST", "/api/v1/commodore/create", monitoring)).toBe(403);
    // Without the mark the same token admits a local request; with it, what only the person at the machine may do stays shut.
    expect((await fetch(`${origin}/api/v1/access-links`, { headers: native(origin, machine.lockToken) })).status).toBe(200);
    expect(await send("GET", "/api/v1/access-links", full)).toBe(401);
    expect(await send("POST", RELAY_SESSIONS_PATH, full, { Authorization: `Bearer ${machine.lockToken}`, [DESKTOP_BROWSER_OWNER_HEADER]: owner })).toBe(404);
    expect(await send("POST", "/api/v1/join", full)).toBe(401);
    expect(await send("GET", MACHINES_PATH, full)).toBe(404);
    // The fleet's sidebar is the home Console's. A machine keeps only the older address for its own rows.
    for (const method of ["GET", "POST"]) for (const target of [FLEET_SIDEBAR_PATH, UNIFIED_SIDEBAR_PATH]) expect(await send(method, target, full)).toBe(404);

    await fetch(`${origin}${RELAY_SESSIONS_PATH}`, { method: "DELETE", headers: native(origin, machine.lockToken), body: JSON.stringify({ session: full }) });
    expect(await send("GET", API_CONTRACT_PATH, full)).toBe(401);
  });

  it("carries only a live paired session to a machine and closes what it opened when the pairing ends", async () => {
    stubDesktop();
    const home = await startFixture({ remote: true });
    const origin = home.loopbackEndpoint.replace(/\/$/u, "");
    const seen: http2.IncomingHttpHeaders[] = [];
    let machineSideClosed = 0;
    // Stands in for Desktop: dials the tunnel, answers, and holds one stream and one socket open.
    const dial = () => new Promise<http2.ServerHttp2Session>((resolve, reject) => {
      const request = http.request(`${origin}${DESKTOP_MACHINES_PATH}`, { agent: false, headers: { ...native(origin, home.lockToken), Connection: "Upgrade", Upgrade: MACHINE_TUNNEL_PROTOCOL } });
      request.once("error", reject);
      request.once("upgrade", (_answer, socket, head) => {
        if (head.length > 0) socket.unshift(head);
        const session = http2.performServerHandshake(socket);
        session.on("error", () => undefined);
        session.on("stream", (stream, headers) => {
          // The Console's own link to a machine. No device is behind it.
          if (headers[":path"] === `/m1${MACHINE_TUNNEL_FLEET_PATH}` && headers[MACHINE_TUNNEL_VIEWER_HEADER] === undefined) {
            stream.on("error", () => undefined);
            stream.respond({ ":status": 503 }, { endStream: true });
            return;
          }
          seen.push(headers);
          stream.on("error", () => undefined);
          const target = headers[":path"]!;
          if (target.endsWith("/stream") || headers[MACHINE_TUNNEL_SOCKET_HEADER]) {
            stream.once("close", () => { machineSideClosed += 1; });
            stream.respond({ ":status": 200, "sec-websocket-accept": crypto.createHash("sha1").update(`${String(headers["sec-websocket-key"])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64") });
            stream.write(headers[MACHINE_TUNNEL_SOCKET_HEADER] ? Buffer.from([0x81, 2, 0x68, 0x69]) : "data: 1\n\n");
            return;
          }
          stream.respond({ ":status": target.endsWith("/lost") ? 401 : 200, "set-cookie": "leak=1" });
          stream.end("{}");
        });
        resolve(session);
      });
      request.end();
    });
    const at = (target: string) => `${MACHINES_PATH}/m1/api/v1${target}`;
    const report = (state: string) => fetch(`${origin}${DESKTOP_MACHINES_PATH}`, { method: "PUT", headers: native(origin, home.lockToken), body: JSON.stringify({
      machines: [{ id: "m1", name: "Build", kind: "ssh", state, address: "dev@10.0.0.9", token: "secret" }],
    }) });
    try {
      const phone = await joinAs(home, "full", "Phone");
      const tablet = await joinAs(home, "monitoring", "Tablet");
      expect((await fetch(`${origin}${DESKTOP_MACHINES_PATH}`, { method: "PUT", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}" })).status).toBe(404);
      expect((await report("on")).status).toBe(200);
      expect(JSON.parse((await remoteRequest(home, "GET", MACHINES_PATH, undefined, phone)).body)).toMatchObject({ machines: [{ state: "off" }] });
      const desktop = await dial();

      expect(JSON.parse((await remoteRequest(home, "GET", MACHINES_PATH, undefined, phone)).body)).toEqual({ machines: [{ id: "m1", name: "Build", kind: "ssh", state: "on" }], reported: true });
      expect((await fetch(`${origin}${at("/contract")}`)).status).toBe(404);
      // The Admiral's way to a machine is not a device's.
      expect((await remoteRequest(home, "GET", `${MACHINES_PATH}/m1${MACHINE_TUNNEL_FLEET_PATH}`, undefined, phone)).status).toBe(404);
      expect((await remoteRequest(home, "GET", at("/contract"))).status).toBe(401);
      expect(seen).toHaveLength(0);

      const answer = await remoteRequest(home, "GET", at("/contract"), undefined, phone);
      expect([answer.status, answer.headers["set-cookie"]]).toEqual([200, undefined]);
      expect(seen[0]).toMatchObject({ [MACHINE_TUNNEL_ACCESS_HEADER]: "full" });
      expect(seen[0]!.cookie).toBeUndefined();
      // The machine's 401 must not read as this server's, or the device would pair again here.
      expect((await remoteRequest(home, "GET", at("/lost"), undefined, phone)).status).toBe(MACHINE_SESSION_LOST.status);
      expect((await remoteRequest(home, "POST", at("/objectives/records"), "{}", tablet)).status).toBe(403);
      expect((await remoteRequest(home, "POST", at("/events/ticket"), "{}", tablet)).status).toBe(200);
      expect((await remoteRequest(home, "POST", at("/objectives/records"), "{}", phone, { origin: "https://elsewhere.example" })).status).toBe(403);

      const stream = await openRemoteEvents(home, phone, at("/stream"));
      const socket = new WebSocket(`wss://${BIND_HOST}:${home.remotePort}${at("/agent/ws")}?ticket=t`, { rejectUnauthorized: false, headers: { cookie: phone } });
      expect(await new Promise<string>((resolve, reject) => { socket.once("message", (data) => resolve(String(data))); socket.once("error", reject); })).toBe("hi");
      const socketClosed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
      socket.on("error", () => undefined);

      const device = (await readRemoteStatus(home)).devices.find((entry) => entry.device === "Phone")!;
      expect(await revoke(home, `paired-devices/${device.id}`)).toBe(204);
      await Promise.all([stream.waitForClose(), socketClosed]);
      await vi.waitFor(() => {
        expect(machineSideClosed).toBe(2);
        expect(seen.at(-1)![":path"]).toBe(MACHINE_TUNNEL_END_PATH);
      });
      const reached = seen.length;
      expect((await remoteRequest(home, "GET", at("/contract"), undefined, phone)).status).toBe(401);
      expect(seen).toHaveLength(reached);

      await report("outdated");
      expect((await remoteRequest(home, "GET", at("/contract"), undefined, tablet)).status).toBe(404);
      await report("on");
      desktop.destroy();
      await vi.waitFor(async () => expect((await remoteRequest(home, "GET", at("/contract"), undefined, tablet)).status).toBe(503));
      expect(JSON.parse((await remoteRequest(home, "GET", MACHINES_PATH, undefined, tablet)).body)).toMatchObject({ machines: [{ id: "m1", state: "off" }] });
      expect((await remoteRequest(home, "GET", API_CONTRACT_PATH, undefined, tablet)).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

interface RemoteAccessStatus {
  readonly listener: { readonly listening: boolean; readonly origin: string | null; readonly lastError: string | null };
  readonly publicReachability: "unverified";
  readonly rejectedJoins: { readonly count: number; readonly lastAt: number | null };
  readonly fingerprint: string | null;
  readonly links: readonly { readonly id: string; readonly access: string; readonly issuedAt: number; readonly expiresAt: number }[];
  readonly devices: readonly { readonly id: string; readonly device: string | null; readonly access: string; readonly pairedAt: number; readonly lastSeenAt: number; readonly sessionHandle: string | null }[];
  readonly interfaces: readonly { readonly kind: string; readonly label: string; readonly address: string }[];
}

async function joinAs(fixture: Fixture, access: string, device: string): Promise<string> {
  const response = await fetch(`${fixture.loopbackEndpoint}api/v1/access-links?access=${access}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${fixture.lockToken}` },
  });
  const token = grantTokenOf((await response.json() as { link: string }).link);
  const joined = await remoteRequest(fixture, "POST", "/api/v1/join", JSON.stringify({ token, device }));
  expect(joined.status).toBe(200);
  expect(joined.headers["cache-control"]).toBe("no-store");
  expect(JSON.parse(joined.body)).toEqual({ access });
  return cookiesOf(joined);
}

/**
 * 조인은 쿠키를 둘 실어 보낸다 — 접속을 가리키는 세션 쿠키와, 회수 전까지 사는 페어링 쿠키.
 * 앞의 하나만 집으면 재개 경로를 아예 시험할 수 없다.
 */
function cookiesOf(response: { readonly headers: import("node:http").IncomingHttpHeaders }): string {
  return (response.headers["set-cookie"] ?? []).map((entry) => entry.split(";")[0]!).join("; ");
}

/**
 * SSE를 읽는 최소 클라이언트. EventSource가 없는 환경이라 프레임을 직접 가른다 — 스트림은
 * 끝나지 않으므로 본문을 다 읽고 파싱하는 방식은 쓸 수 없다.
 */
interface EventProbe {
  waitFor(event: string, predicate: (data: any) => boolean, timeoutMs?: number): Promise<any>;
  seen(event: string): number;
  /** 그 이벤트의 가장 최근 데이터 — waitFor는 지난 이벤트도 맞추므로, 새로 온 상태는 seen 수와 이것으로 읽는다. */
  last(event: string): any;
  /** 서버가 이 스트림을 스스로 닫기를 기다린다. 자격을 잃은 구독이 남지 않았음의 증거다. */
  waitForClose(timeoutMs?: number): Promise<void>;
  close(): void;
}

function readEventStream(response: Readable): EventProbe {
  const received: Array<{ readonly event: string; readonly data: unknown }> = [];
  const waiters: Array<() => void> = [];
  let buffer = "";
  let closed = false;
  const markClosed = () => {
    closed = true;
    while (waiters.length > 0) waiters.pop()!();
  };
  response.on("end", markClosed);
  response.on("close", markClosed);
  response.setEncoding("utf8");
  response.on("data", (chunk: string) => {
    buffer += chunk;
    let split = buffer.indexOf("\n\n");
    while (split !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const event = /^event: (.+)$/mu.exec(frame)?.[1];
      const raw = /^data: (.*)$/mu.exec(frame)?.[1];
      if (event && raw !== undefined) {
        try {
          received.push({ event, data: JSON.parse(raw) });
        } catch {
          // 프레임이 깨졌으면 그 프레임만 버린다.
        }
      }
      while (waiters.length > 0) waiters.pop()!();
      split = buffer.indexOf("\n\n");
    }
  });
  return {
    seen: (event) => received.filter((entry) => entry.event === event).length,
    last: (event) => received.findLast((entry) => entry.event === event)?.data,
    async waitFor(event, predicate, timeoutMs = 5_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = received.find((entry) => entry.event === event && predicate(entry.data));
        if (hit) return hit.data;
        if (Date.now() >= deadline) throw new Error(`timed out waiting for ${event}`);
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 50);
        });
      }
    },
    async waitForClose(timeoutMs = 5_000) {
      const deadline = Date.now() + timeoutMs;
      while (!closed) {
        if (Date.now() >= deadline) throw new Error("timed out waiting for the server to close the stream");
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 50);
        });
      }
    },
    close: () => response.destroy(),
  };
}

function openLoopbackEvents(fixture: Fixture, streamPath = "/api/v1/objectives/events", desktop = false): Promise<EventProbe> {
  const url = new URL(`${fixture.loopbackEndpoint}${streamPath.slice(1)}`);
  return new Promise((resolve, reject) => {
    const request = http.request({ host: url.hostname, port: Number(url.port), path: url.pathname, method: "GET", headers: { origin: url.origin, ...(desktop ? { "user-agent": "Electron/42" } : {}) } }, (response) => resolve(readEventStream(response)));
    request.on("error", reject);
    request.end();
  });
}

function openRemoteEvents(
  fixture: Fixture,
  cookie: string,
  streamPath = "/api/v1/objectives/events",
  desktop = false,
  extraHeaders?: Record<string, string>,
): Promise<EventProbe> {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: BIND_HOST,
      port: fixture.remotePort,
      path: streamPath,
      method: "GET",
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      headers: {
        host: `${BIND_HOST}:${fixture.remotePort}`,
        origin: `https://${BIND_HOST}:${fixture.remotePort}`,
        cookie,
        ...(desktop ? { "user-agent": "Electron/42" } : {}),
        ...extraHeaders,
      },
    }, (response) => resolve(readEventStream(response)));
    request.on("error", reject);
    request.end();
  });
}

async function openRemoteEventWs(
  fixture: Fixture,
  cookie: string,
  extraHeaders?: Record<string, string>,
): Promise<EventProbe> {
  const ticketRes = await remoteRequest(fixture, "POST", EVENTS_TICKET_PATH, "{}", cookie, {
    origin: `https://${BIND_HOST}:${fixture.remotePort}`,
    ...extraHeaders,
  });
  expect(ticketRes.status).toBe(200);
  const { ticket } = JSON.parse(ticketRes.body) as { ticket: string };
  const ws = new WebSocket(`wss://${BIND_HOST}:${fixture.remotePort}${EVENTS_WS_PATH}?ticket=${encodeURIComponent(ticket)}`, {
    rejectUnauthorized: false,
    headers: {
      host: `${BIND_HOST}:${fixture.remotePort}`,
      origin: `https://${BIND_HOST}:${fixture.remotePort}`,
      cookie,
      ...extraHeaders,
    },
  });
  const events: Array<{ event: string; data: any }> = [];
  const waiters: Array<{ event: string; match: (data: any) => boolean; resolve: (data: any) => void }> = [];
  ws.on("message", (raw) => {
    const parsed = parseConsoleEventFrame(String(raw));
    if (!parsed) return;
    let data: any;
    try { data = JSON.parse(parsed.data); } catch { return; }
    events.push({ event: parsed.event, data });
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]!.event === parsed.event && waiters[i]!.match(data)) {
        waiters.splice(i, 1)[0]!.resolve(data);
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  let closed = false;
  const closeWaiters: Array<() => void> = [];
  ws.once("close", () => {
    closed = true;
    while (closeWaiters.length > 0) closeWaiters.shift()!();
  });
  return {
    waitFor(event, match, timeoutMs = 5_000) {
      const existing = events.find((entry) => entry.event === event && match(entry.data));
      if (existing) return Promise.resolve(existing.data);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
        waiters.push({ event, match, resolve: (data) => { clearTimeout(timer); resolve(data); } });
      });
    },
    waitForClose(timeoutMs = 5_000) {
      if (closed) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timed out waiting for ws close")), timeoutMs);
        closeWaiters.push(() => { clearTimeout(timer); resolve(); });
      });
    },
    seen(event) { return events.filter((entry) => entry.event === event).length; },
    last(event) { return [...events].reverse().find((entry) => entry.event === event)?.data; },
    close() { try { ws.close(); } catch { /* ignore */ } },
  };
}

async function revoke(fixture: Fixture, resource: string): Promise<number> {
  const origin = fixture.loopbackEndpoint.replace(/\/$/u, "");
  const response = await fetch(`${origin}/api/v1/${resource}`, { method: "DELETE", headers: { Origin: origin } });
  return response.status;
}

async function readRemoteStatus(fixture: Fixture): Promise<RemoteAccessStatus> {
  return readRemoteStatusAt(fixture.loopbackEndpoint);
}

async function readRemoteStatusAt(loopbackEndpoint: string): Promise<RemoteAccessStatus> {
  const response = await fetch(`${loopbackEndpoint}api/v1/access-links`);
  return await response.json() as RemoteAccessStatus;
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

async function saveRemoteAccess(fixture: Fixture, input: { readonly enabled: boolean; readonly bindHost: string }): Promise<void> {
  const remoteAccess = remoteSettings(input.enabled, input.bindHost, fixture.remotePort);
  await putRemoteAccess(fixture, remoteAccess);
  // 저장 응답은 리스너 전환이 끝난 뒤에 온다. 곧바로 읽은 상태가 이미 확정이어야 한다.
  const status = await readRemoteStatus(fixture);
  expect(status.listener.listening).toBe(remoteAccess.enabled && status.listener.lastError === null);
}

async function putRemoteAccess(fixture: Fixture, remoteAccess: ConsoleRemoteAccessSettings): Promise<void> {
  const origin = fixture.loopbackEndpoint.replace(/\/$/u, "");
  const response = await fetch(`${origin}/api/v1/settings/global`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ remoteAccess }),
  });
  if (!response.ok) throw new Error(`settings save failed: ${response.status} ${await response.text()}`);
}

function grantTokenOf(link: string): string {
  return parseAccessLink(link).token;
}

async function createLink(fixture: Fixture): Promise<string> {
  const response = await fetch(`${fixture.loopbackEndpoint}api/v1/access-links`, {
    method: "POST",
    headers: { Authorization: `Bearer ${fixture.lockToken}` },
  });
  return (await response.json() as { link: string }).link;
}

function readPresentedCertificateFingerprint(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = https.request({ host: BIND_HOST, port, path: "/api/v1/join", method: "POST", rejectUnauthorized: false }, (response) => {
      response.resume();
      resolve((request.socket as import("node:tls").TLSSocket).getPeerCertificate().fingerprint256);
    });
    request.on("error", reject);
    request.end();
  });
}

function h2Request(client: http2.ClientHttp2Session, headers: http2.OutgoingHttpHeaders, body?: string): Promise<{ status: number; headers: http2.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const request = client.request(headers);
    let responseHeaders: http2.IncomingHttpHeaders = {};
    const chunks: Buffer[] = [];
    request.once("response", (received) => { responseHeaders = received; });
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("error", reject);
    request.once("end", () => resolve({ status: Number(responseHeaders[":status"]), headers: responseHeaders, body: Buffer.concat(chunks).toString("utf8") }));
    request.end(body);
  });
}

function remoteRequest(
  fixture: Fixture,
  method: string,
  requestPath: string,
  body?: string,
  cookie?: string,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: string; raw: Buffer }> {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: BIND_HOST,
      port: fixture.remotePort,
      path: requestPath,
      method,
      // 링크가 실어 나른 지문으로 서버를 확인한다 — CA 신뢰가 아니라 핀이다.
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      headers: {
        host: `${BIND_HOST}:${fixture.remotePort}`,
        ...(body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}),
        ...(cookie ? { cookie } : {}),
        ...extraHeaders,
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: raw.toString("utf8"), raw });
      });
    });
    request.on("error", reject);
    if (body) request.write(body);
    request.end();
  });
}

function remoteRequestBody(
  fixture: Fixture,
  method: string,
  requestPath: string,
  /** Host를 위조한 요청을 보내기 위한 자리 — 게이트가 헤더를 믿지 않는지 확인한다. */
  hostHeader?: string,
  cookie?: string,
): Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: BIND_HOST,
      port: fixture.remotePort,
      path: requestPath,
      method,
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      headers: {
        host: hostHeader ?? `${BIND_HOST}:${fixture.remotePort}`,
        ...(cookie ? { cookie } : {}),
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

function remoteSettings(enabled: boolean, host: string, port: number) {
  return {
    enabled,
    publicEndpointEnabled: true,
    listenAddress: host,
    advertisedHost: host,
    listenPort: { mode: "custom" as const, value: port },
    advertisedPort: { mode: "custom" as const, value: port },
    acknowledgment: enabled ? { version: 1 as const, listenAddress: host, listenPort: port, advertisedHost: host, advertisedPort: port } : null,
  };
}

async function startFixture(options: { readonly remote: boolean; readonly bindHost?: string; readonly remoteAccess?: ConsoleRemoteAccessSettings; readonly remoteRandomInt?: (min: number, maxExclusive: number) => number; readonly release?: ConsoleServerDeps["release"]; readonly updateCheck?: ConsoleServerDeps["updateCheck"]; readonly updateApply?: ConsoleServerDeps["updateApply"] }): Promise<Fixture> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-console-remote-"));
  const dataRoot = path.join(dir, "fleet-home");
  tempDirs.push(dir);
  // durable state는 dataDir 아래 console/ 슬롯에 co-locate된다.
  const consoleDataDir = path.join(dataRoot, "console");
  if (options.remote) {
    fs.mkdirSync(consoleDataDir, { recursive: true });
    let remoteAccess = options.remoteAccess;
    if (!remoteAccess) {
      const host = options.bindHost ?? BIND_HOST;
      // Desktop이 :50000을 점유하면 고정 기본 포트가 custom_port_unavailable로 연쇄 실패한다.
      // 바인드 가능한 호스트만 예약하고, 의도적 불가 주소(예: 203.0.113.9)는 기존 50_000을 유지한다.
      const port = host === BIND_HOST ? await reservePort(BIND_HOST) : 50_000;
      remoteAccess = remoteSettings(true, host, port);
    }
    fs.writeFileSync(
      path.join(consoleDataDir, "settings.json"),
      JSON.stringify({ version: 1, general: { remoteAccess }, plugins: {} }),
    );
  }
  return bootFixture(dir, dataRoot, consoleDataDir, options.remote, options.remoteRandomInt, options);
}

/**
 * 프로세스 재기동을 흉내 낸다 — 같은 데이터 디렉터리에 서버를 새로 세운다. 살아 있는 서버의
 * 설정만 껐다 켜는 것과 달리 콘솔 포트가 다시 뽑히고, 디스크에 남은 것만으로 원격이 복원된다.
 */
async function restartFixture(fixture: Fixture): Promise<Fixture> {
  await stopFixture(fixture);
  return bootFixtureFrom(fixture);
}

/** 재기동을 두 걸음으로 가른다 — 그사이에 포트가 비는 순간을 시험이 쓸 수 있게. */
async function stopFixture(fixture: Fixture): Promise<void> {
  const index = servers.findIndex((entry) => entry === fixture.server);
  if (index !== -1) await servers.splice(index, 1)[0]!.stop();
}

function bootFixtureFrom(fixture: Fixture): Promise<Fixture> {
  const dataRoot = path.join(fixture.dir, "fleet-home");
  return bootFixture(fixture.dir, dataRoot, path.join(dataRoot, "console"), true);
}

async function bootFixture(dir: string, dataRoot: string, consoleDataDir: string, remote: boolean, remoteRandomInt?: (min: number, maxExclusive: number) => number, updateDeps: Pick<ConsoleServerDeps, "release" | "updateCheck" | "updateApply"> = {}): Promise<Fixture> {
  const server = createConsoleServer({
    port: 0,
    version: updateDeps.release?.version ?? "test",
    agentRuntime: createFakeConsoleRuntime() as never,
    dataDir: dataRoot,
    remoteRandomInt,
    ...(updateDeps.release ? { release: updateDeps.release } : {}),
    ...(updateDeps.updateCheck ? { updateCheck: updateDeps.updateCheck } : {}),
    ...(updateDeps.updateApply ? { updateApply: updateDeps.updateApply } : {}),
  });
  servers.push(server);
  const loopbackEndpoint = await server.start({ dir, lockFile: path.join(dir, "console.lock") });
  const lock = readConsoleLockFile(path.join(dir, "console.lock"))!;
  const certificateFile = path.join(consoleDataDir, "remote", "identity-cert.pem");
  const fingerprint = remote && fs.existsSync(certificateFile)
    ? new crypto.X509Certificate(fs.readFileSync(certificateFile, "utf8")).fingerprint256
    : "";
  /**
   * 원격 포트는 콘솔 포트를 따라가지 않는다 — 처음 열린 포트를 계속 연다. 그러니 테스트도
   * lock의 포트가 아니라 리스너가 실제로 공표한 origin에서 읽어야 한다.
   */
  const base = { dir, server, loopbackEndpoint, lockToken: lock.token, fingerprint };
  if (!remote) return { ...base, remotePort: lock.port };
  const status = await readRemoteStatusAt(loopbackEndpoint);
  const published = status.listener.origin === null ? null : Number(new URL(status.listener.origin).port);
  return { ...base, remotePort: published ?? lock.port };
}

describe("console roster commanders", () => {
  const source = (patch: Partial<RosterCommanderSource> & Pick<RosterCommanderSource, "id">): RosterCommanderSource => ({
    title: patch.title ?? patch.id, activityAt: 1, done: 1, total: 4, run: "quiet", waiting: false, ...patch,
  });

  it("keeps in-progress rows in fixed waiting-first progress-desc order, within the contract", () => {
    expect(consoleRosterRun(true, ["running"])).toBe("waiting");
    expect(consoleRosterRun(false, ["idle", "awaiting"])).toBe("waiting");
    expect(consoleRosterRun(false, ["background"])).toBe("working");
    expect(consoleRosterRun(false, [null])).toBe("quiet");
    expect(consoleRosterPreview("알\u0000겠어")).toBe("알겠어");
    expect(consoleRosterPreview("\u0000")).toBeUndefined();

    const waiting = source({ id: "old", activityAt: 10, waiting: true, run: "waiting", done: 1, total: 5 });
    const higherProgress = source({ id: "high", activityAt: 5, done: 3, total: 4 });
    const recent = source({ id: "new", activityAt: 20, title: `줄\n${"가".repeat(200)}`, done: 1, total: 4 });
    const noMissions = source({ id: "none", activityAt: 30, done: 0, total: 0 });
    const ordered = consoleRosterCommanders([noMissions, recent, higherProgress, waiting]);
    expect(ordered.commanders.map((row) => row.id)).toEqual(["old", "high", "new", "none"]);
    expect(ordered.commanders[0]).toMatchObject({ done: 1, total: 5, run: "waiting" });
    expect(ordered.commanders[2]?.title.length).toBeLessThanOrEqual(120);
    expect(ordered.commanders[2]?.title).not.toMatch(/[\n\u0000]/u);

    const many = consoleRosterCommanders(Array.from({ length: 9 }, (_, index) => source({ id: `c${index}`, activityAt: index })));
    expect(many.commanders.map((row) => row.id)).toEqual(["c8", "c7", "c6", "c5", "c4", "c3", "c2", "c1"]);
    expect(many.moreCommanders).toBe(1);
    expect(consoleRosterCommanders([source({ id: "face", look: { base: 4, tone: "teal" }, executionMode: "swarm" })]).commanders[0]).toMatchObject({ look: { base: 4, tone: "teal" }, executionMode: "swarm" });
    expect(isConsoleRosterSummary({ v: 1, commodores: [{ id: "commodore-1", name: "보리", look: null, run: "quiet", commanders: [{ id: "s1", title: "Swarm", done: 0, total: 0, run: "working", executionMode: "swarm" }] }], more: 0 })).toBe(true);
    expect(isConsoleRosterSummary({ v: 1, commodores: [{ id: "commodore-1", name: "보리", look: null, run: "quiet", commanders: [{ id: "s1", title: "Bad", done: 0, total: 0, run: "working", executionMode: "invalid" }] }], more: 0 })).toBe(false);
    // 새 화면의 줄은 요약 상한과 무관하게 같은 순서로 모두 서고, 모르는 값은 그 값만 빠진다.
    const detailed = consoleRosterCommanders(Array.from({ length: 9 }, (_, index) => source({ id: `c${index}`, activityAt: index, row: { activity: "background", glyph: "review", notes: ["stalled"] } })));
    expect(detailed.rows.map((row) => row.id)).toEqual(["c8", "c7", "c6", "c5", "c4", "c3", "c2", "c1", "c0"]);
    const future = { v: 1 as const, commodores: [], more: 0, boards: { c: { face: "dancing", decisions: 2, rows: [{ ...detailed.rows[0], glyph: "later", notes: ["stalled", "later"] }, { id: "" }] } } } as never;
    expect(readConsoleRosterBoard(future, "c")).toEqual({ face: "idle", decisions: 2, rows: [{ id: "c8", title: "c8", done: 1, total: 4, look: null, activity: "background", notes: ["stalled"] }] });
    expect(readConsoleRosterBoard(future, "toString")).toBeNull();
    expect(consoleRosterLook(null)).toBeNull();
    expect(consoleRosterLook({ base: -1, tone: null })).toBeNull();
    expect(consoleRosterSections(undefined)).toEqual({});
    expect(consoleRosterSections({ sections: [], unsectionedCollapsed: true })).toEqual({});
    expect(consoleRosterSections({ sections: [{ id: "s", name: "플릿", collapsed: false }], unsectionedCollapsed: false })).toEqual({ sections: [{ id: "s", name: "플릿" }] });
    const placed = consoleRosterSections({ sections: [{ id: "s", name: "플릿", collapsed: true }], unsectionedCollapsed: true });
    expect(placed).toEqual({ sections: [{ id: "s", name: "플릿", collapsed: true }], unsectionedCollapsed: true });
    expect(isConsoleRosterSummary({ v: 1, commodores: [{ id: "commodore-1", name: "보리", look: null, run: "quiet", section: "s", commanders: many.commanders, moreCommanders: many.moreCommanders }], more: 0, ...placed })).toBe(true);
  });
});


function createFakeConsoleRuntime(): unknown {
  const handlers = new Set<(event: unknown) => void>();
  return {
    carrierRuntime: { jobs: { streaming: { register(callback: (event: unknown) => void) { handlers.add(callback); return () => handlers.delete(callback); } } } },
    cleanup: vi.fn(async () => undefined),
  };
}
