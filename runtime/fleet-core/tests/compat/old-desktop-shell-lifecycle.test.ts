/**
 * Compatibility pins for legacy Fleet Desktop shells (`desktop-v0.33.0` through `desktop-v0.49.2`,
 * plus the `0.16.0+` boot and shell-update exit floor) against the current `fleet-core` server.
 *
 * Every wire literal (HTTP path, SSE event name, header name, env var name, marker file, and
 * User-Agent token) is pinned in `OLD_SHELL` as a raw string cited to `desktop-v0.49.2` so that
 * renaming a server/protocol constant cannot silently shift the test along with it. Only the
 * fields that released Desktop shells actually read are asserted; additive server fields remain
 * allowed. None of these assertions depend on control-holder SSE (`control:changed`), WebSocket
 * `4000`/`4002` close codes, or terminal ticket changes.
 *
 * Retirement condition (Contract §9): this file may be removed once compatibility for
 * `desktop-v0.49.2` and earlier shells is dropped and `fleet-web/compat/desktop-legacy/` is retired.
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { readConsoleLockFile } from "@fleet-console/lifecycle";
import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";

import { createConsoleServer, type ConsoleServer, type ConsoleServerDeps } from "../../core/host/bootstrap/server.js";
import type { ConsoleLockPayload } from "../../core/host/transport/console-contract-types.js";
import { readDesktopProtocolEnvironment } from "../../core/host/shell/desktop-protocol.js";
import { createConsoleUpdateCheckService } from "../../features/updates/host/update-check.js";

/**
 * Raw wire values sent and read by released Fleet Desktop shells (`0.16.0`~`0.49.2`).
 * Never replace these literals with server or protocol constant imports.
 */
const OLD_SHELL = {
  // Supervisor env vars & resource-root marker (0.16.0~0.49.2)
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/index.ts:68-81
  protocolVersion: 1,
  resourceRootEnv: "FLEET_CONSOLE_RESOURCE_ROOT",
  ownerIdEnv: "FLEET_CONSOLE_OWNER_ID",
  ownerKindEnv: "FLEET_CONSOLE_OWNER_KIND",
  protocolVersionEnv: "FLEET_CONSOLE_PROTOCOL_VERSION",
  resourceRootMarker: ".fleet-console-resource-root",
  resourceRootMarkerContent: "1\n",
  developmentEnv: "FLEET_CONSOLE_DESKTOP_DEVELOPMENT",
  consoleSourceEnv: "FLEET_DESKTOP_CONSOLE_SOURCE",
  consoleSourceGithubRelease: "github-release",
  // desktop-v0.49.2:runtime/fleet-desktop/src/environment.ts:43
  desktopVersionEnv: "FLEET_CONSOLE_DESKTOP_VERSION",

  // Health & status paths (0.16.0~0.49.2)
  // desktop-v0.49.2:runtime/fleet-desktop/src/sidecar-supervisor.ts:320-345, console-section-controller.ts:422
  healthPath: "/api/v1/health",
  statusPath: "/api/v1/status",
  updatesCheckPath: "/api/v1/updates/check",
  updatesApplyPath: "/api/v1/updates/apply",

  // Pre-loadURL 5+1 & Desktop sync paths/events
  // desktop-v0.49.2:runtime/fleet-desktop/src/desktop-theme-sync.ts:24
  themePath: "/api/v1/desktop/theme",
  // desktop-v0.49.2:runtime/fleet-desktop/src/desktop-update-sync.ts:17-19 (0.7.0~0.49.2)
  desktopUpdatePath: "/api/v1/desktop/update",
  desktopUpdateEventsPath: "/api/v1/desktop/update/events",
  desktopUpdateEvent: "desktop:update",
  // desktop-v0.49.2:runtime/fleet-desktop/src/main.ts:81 (0.33.0~0.49.2, base 0.5.0+)
  shellPath: "/api/v1/desktop/shell",
  // desktop-v0.49.2:runtime/fleet-console/core/client/src/integration/desktop-shell.ts:144-172
  shellEvent: "desktop:shell",
  // desktop-v0.49.2:runtime/fleet-desktop/src/shell-update.ts:19-22 (0.13.0~0.49.2, exit floor 0.16.0+)
  shellUpdatePath: "/api/v1/desktop/shell-update",
  shellUpdateCommandPath: "/api/v1/desktop/shell-update/command",
  shellUpdateCommandEventsPath: "/api/v1/desktop/shell-update/command/events",
  shellUpdateCommandEvent: "desktop:shell-update-command",
  // desktop-v0.49.2:runtime/fleet-console/core/client/src/integration/desktop-shell-update.ts:20
  shellUpdateEvent: "desktop:shell-update",
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/index.ts:615-617 (0.26.0~0.49.2)
  windowCommandPath: "/api/v1/desktop/window/command",
  windowCommandEventsPath: "/api/v1/desktop/window/command/events",
  windowCommandEvent: "desktop:window-command",
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/index.ts:592,597 (0.26.0~0.49.2)
  screenPermissionPath: "/api/v1/desktop/screen-permission",
  screenPermissionReportAgent: "FleetShell-ScreenPermission",
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/index.ts:144,146,152 (0.11.0~0.49.2)
  desktopBrowserPath: "/api/v1/desktop/browser",
  desktopBrowserRelayPath: "/api/v1/desktop/browser/relay",
  browserOwnerHeader: "x-fleet-browser-owner",
  browserStatusPath: "/api/v1/browser",
  // desktop-v0.49.2:runtime/fleet-console/core/client/src/integration/objective-records-sse.ts:291-298
  objectivesEventsPath: "/api/v1/objectives/events",
} as const;

const FLEET_CONSOLE_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "fleet-console");
const ELECTRON_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) FleetDesktop/0.49.2 Chrome/134.0.0.0 Electron/35.0.0 Safari/537.36";

interface SseFrame {
  readonly event: string;
  readonly data: unknown;
}

interface SseStream {
  readonly frames: SseFrame[];
  mark(): number;
  waitFor(event: string, predicate?: (data: Record<string, unknown>) => boolean, options?: { readonly fromIndex?: number; readonly timeoutMs?: number }): Promise<Record<string, unknown>>;
  close(): void;
}

interface ManagedFixture {
  readonly dir: string;
  readonly fleetDataDir: string;
  readonly lockFile: string;
  readonly server: ConsoleServer;
  readonly endpoint: string;
  readonly origin: string;
  readonly lock: ConsoleLockPayload;
  readonly ownerId: string;
  readonly managerHeaders: Record<string, string>;
}

const servers: ConsoleServer[] = [];
const streams: SseStream[] = [];
const tempDirs: string[] = [];
const envRestores: Array<() => void> = [];

function setEnvTemporarily(values: Readonly<Record<string, string | undefined>>): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  envRestores.push(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createNoopUpdateCheck(): NonNullable<ConsoleServerDeps["updateCheck"]> {
  return {
    getStatus: () => ({ updateAvailable: false }),
    refresh: async () => ({ updateAvailable: false }),
    latestRelease: () => null,
  };
}

async function startManagedDesktopServer(options: {
  readonly ownerId?: string;
  readonly version?: string;
  readonly desktopVersion?: string;
  readonly consoleSource?: string | undefined;
  readonly release?: ConsoleServerDeps["release"];
  readonly updateCheck?: ConsoleServerDeps["updateCheck"];
  readonly updateApply?: ConsoleServerDeps["updateApply"];
} = {}): Promise<ManagedFixture> {
  const ownerId = options.ownerId ?? "desktop-legacy-0-49-2";
  setEnvTemporarily({
    [OLD_SHELL.developmentEnv]: "1",
    [OLD_SHELL.resourceRootEnv]: FLEET_CONSOLE_PACKAGE_ROOT,
    [OLD_SHELL.ownerKindEnv]: "desktop",
    [OLD_SHELL.ownerIdEnv]: ownerId,
    [OLD_SHELL.protocolVersionEnv]: String(OLD_SHELL.protocolVersion),
    [OLD_SHELL.desktopVersionEnv]: options.desktopVersion ?? "0.49.2",
    [OLD_SHELL.consoleSourceEnv]: "consoleSource" in options ? options.consoleSource : OLD_SHELL.consoleSourceGithubRelease,
  });

  const dir = makeTempDir("fleet-old-desktop-lifecycle-");
  const fleetDataDir = path.join(dir, "fleet-home");
  const lockFile = path.join(dir, "console.lock");
  const server = createConsoleServer({
    port: 0,
    version: options.version ?? "1.324.0",
    dataDir: fleetDataDir,
    release: options.release ?? { packageRoot: FLEET_CONSOLE_PACKAGE_ROOT, channel: "stable", version: options.version ?? "1.324.0" },
    updateCheck: options.updateCheck ?? createNoopUpdateCheck(),
    updateApply: options.updateApply,
  });
  servers.push(server);
  const endpoint = await server.start({ dir, lockFile });
  const lock = readConsoleLockFile<ConsoleLockPayload>(lockFile)!;
  const origin = new URL(endpoint).origin;
  const managerHeaders = {
    Origin: origin,
    Authorization: `Bearer ${lock.token}`,
    [OLD_SHELL.browserOwnerHeader]: ownerId,
  };
  return { dir, fleetDataDir, lockFile, server, endpoint, origin, lock, ownerId, managerHeaders };
}

function openSse(url: string, headers: Record<string, string>): Promise<SseStream> {
  return new Promise((resolve, reject) => {
    const frames: SseFrame[] = [];
    const waiters = new Set<() => void>();
    const req = http.request(url, { method: "GET", headers });
    let closed = false;
    let buffer = "";
    let settled = false;

    const close = () => {
      if (closed) return;
      closed = true;
      req.destroy();
    };

    const parseBlocks = () => {
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        let event = "message";
        const dataLines: string[] = [];
        for (const line of block.split("\n")) {
          if (!line || line.startsWith(":")) continue;
          if (line.startsWith("event:")) event = line.slice("event:".length).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart());
        }
        if (dataLines.length > 0) {
          const raw = dataLines.join("\n");
          let parsed: unknown = raw;
          try { parsed = JSON.parse(raw); } catch { /* keep raw string */ }
          frames.push({ event, data: parsed });
          for (const notify of waiters) notify();
        }
        sep = buffer.indexOf("\n\n");
      }
    };

    const stream: SseStream = {
      frames,
      mark: () => frames.length,
      waitFor(event, predicate = () => true, options = {}) {
        const fromIndex = options.fromIndex ?? 0;
        const timeoutMs = options.timeoutMs ?? 5_000;
        const find = (): Record<string, unknown> | null => {
          for (let i = fromIndex; i < frames.length; i += 1) {
            const frame = frames[i]!;
            if (frame.event === event && typeof frame.data === "object" && frame.data !== null && !Array.isArray(frame.data)) {
              const payload = frame.data as Record<string, unknown>;
              if (predicate(payload)) return payload;
            }
          }
          return null;
        };
        const existing = find();
        if (existing) return Promise.resolve(existing);
        return new Promise((resolveWait, rejectWait) => {
          const timer = setTimeout(() => {
            waiters.delete(check);
            rejectWait(new Error(`Timed out waiting for SSE event "${event}" (received ${frames.length} frames)`));
          }, timeoutMs);
          const check = () => {
            const matched = find();
            if (!matched) return;
            clearTimeout(timer);
            waiters.delete(check);
            resolveWait(matched);
          };
          waiters.add(check);
        });
      },
      close,
    };

    req.on("response", (res) => {
      if (res.statusCode !== 200) {
        settled = true;
        close();
        reject(new Error(`SSE ${url} returned HTTP ${res.statusCode}`));
        return;
      }
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk.replace(/\r\n/gu, "\n");
        parseBlocks();
      });
      settled = true;
      streams.push(stream);
      resolve(stream);
    });
    req.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    req.end();
  });
}

function makeManagedPackageRoot(prefix: string): string {
  const base = makeTempDir(prefix);
  const latest = path.join(base, "console", "latest");
  fs.mkdirSync(latest, { recursive: true });
  fs.writeFileSync(path.join(latest, OLD_SHELL.resourceRootMarker), OLD_SHELL.resourceRootMarkerContent);
  return latest;
}

function fakeReleaseManifest(version: string): ConsoleReleaseManifest {
  return {
    schema: 1,
    package: "@dotobokuri/fleet-console",
    version,
    tag: `v${version}`,
    tarball: {
      name: `fleet-console-${version}.tgz`,
      sha256: "a".repeat(64),
      size: 1024,
    },
  };
}

afterEach(async () => {
  while (streams.length > 0) streams.pop()!.close();
  while (servers.length > 0) await servers.pop()!.stop();
  while (envRestores.length > 0) envRestores.pop()!();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("old Desktop shell lifecycle compatibility (0.33.0~0.49.2 · boot/update floor 0.16.0)", () => {
  // D-07: desktop-v0.49.2:runtime/fleet-desktop/src/environment.ts:30-47,190-248, sidecar-supervisor.ts:323-342,603-670
  it("accepts legacy Desktop supervisor env vars and writes v1 desktop owner metadata into console.lock (D-07)", async () => {
    const markedRoot = makeManagedPackageRoot("fleet-old-desktop-marker-");
    const parsedMarked = readDesktopProtocolEnvironment({
      [OLD_SHELL.resourceRootEnv]: markedRoot,
      [OLD_SHELL.ownerKindEnv]: "desktop",
      [OLD_SHELL.ownerIdEnv]: "desktop-marked-owner",
      [OLD_SHELL.protocolVersionEnv]: String(OLD_SHELL.protocolVersion),
      [OLD_SHELL.desktopVersionEnv]: "0.49.2",
      [OLD_SHELL.consoleSourceEnv]: OLD_SHELL.consoleSourceGithubRelease,
    }, { expectedPackageRoot: markedRoot });
    expect(parsedMarked?.owner).toEqual({ kind: "desktop", id: "desktop-marked-owner", protocolVersion: 1 });

    const fixture = await startManagedDesktopServer({ ownerId: "desktop-owner-0-49-2", version: "1.324.0" });

    expect(fixture.lock.pid).toBe(process.pid);
    expect(fixture.lock.endpoint).toBe(fixture.endpoint);
    expect(typeof fixture.lock.token).toBe("string");
    expect(fixture.lock.token.length).toBeGreaterThan(0);
    expect(typeof fixture.lock.startedAt).toBe("number");
    expect(fixture.lock.version).toBe("1.324.0");
    expect(fixture.lock.owner).toEqual({
      kind: "desktop",
      id: "desktop-owner-0-49-2",
      protocolVersion: 1,
    });

    const health = await fetch(`${fixture.origin}${OLD_SHELL.healthPath}`, {
      headers: { Authorization: `Bearer ${fixture.lock.token}` },
    });
    expect(health.status).toBe(200);
    const body = await health.json() as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.pid).toBe(process.pid);
    expect(body.lifecycleWire).toBe(1);
    expect(body.stopRequest).toBe(1);
    expect(body.owner).toEqual({ kind: "desktop", id: "desktop-owner-0-49-2", protocolVersion: 1 });
  });

  // D-10: desktop-v0.49.2:runtime/fleet-desktop/src/launch-controller.ts:107, main.ts:905-914,
  // desktop-event-stream.ts:34,97-112, browser-views.ts:1353-1354
  it("answers all 5+1 pre-loadURL Desktop requests immediately with 2xx before any renderer loads (D-10)", async () => {
    const fixture = await startManagedDesktopServer();
    const originHeader = { Origin: fixture.origin };

    const theme = await fetch(`${fixture.origin}${OLD_SHELL.themePath}`, { headers: originHeader });
    expect(theme.status).toBe(200);
    const themeBody = await theme.json() as Record<string, unknown>;
    expect(typeof themeBody.theme).toBe("string");
    expect(typeof themeBody.titleBarOverlay).toBe("object");
    expect(typeof themeBody.chrome).toBe("object");
    expect(typeof themeBody.entry).toBe("object");

    const update = await fetch(`${fixture.origin}${OLD_SHELL.desktopUpdatePath}`, { headers: originHeader });
    expect(update.status).toBe(200);
    expect(await update.json()).toMatchObject({ requestedVersion: null, requestId: null });

    const shellUpdateCmd = await fetch(`${fixture.origin}${OLD_SHELL.shellUpdateCommandPath}`, { headers: originHeader });
    expect(shellUpdateCmd.status).toBe(200);
    expect(await shellUpdateCmd.json()).toMatchObject({ command: null, commandId: null });

    const windowCmd = await fetch(`${fixture.origin}${OLD_SHELL.windowCommandPath}`, { headers: originHeader });
    expect(windowCmd.status).toBe(200);
    expect(await windowCmd.json()).toMatchObject({ command: null });

    const relayHello = await fetch(`${fixture.origin}${OLD_SHELL.desktopBrowserRelayPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({
        hello: {
          product: "Chrome/134.0.0.0",
          userAgent: ELECTRON_UA,
          hostLabel: "legacy-desktop-host",
          platform: "darwin",
          accessPath: "loopback",
        },
      }),
    });
    expect(relayHello.status).toBe(204);

    const browser = await fetch(`${fixture.origin}${OLD_SHELL.desktopBrowserPath}`, {
      headers: fixture.managerHeaders,
    });
    expect(browser.status).toBe(200);
    const browserBody = await browser.json() as Record<string, unknown>;
    expect(typeof browserBody.generation).toBe("number");
    expect(Array.isArray(browserBody.views)).toBe(true);
    expect(Array.isArray(browserBody.commands)).toBe(true);
  });

  // D-11: desktop-v0.49.2:runtime/fleet-desktop/src/main.ts:81-83,950-987, console-handoff.ts:42-64,175-194
  it("supports two-stage loopback desktop/shell publish, desktop:shell SSE replay, and managingShellProven (D-11)", async () => {
    const fixture = await startManagedDesktopServer();
    const sse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, {
      Origin: fixture.origin,
      "User-Agent": ELECTRON_UA,
    });

    const initialShell = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`);
    expect(initialShell.status).toBe(200);
    expect(await initialShell.json()).toMatchObject({ homeOrigin: null });

    // Before the managing shell proves itself via loopback PUT with lock token + owner header, surfaceMode stays viewer.
    const beforeProven = await fetch(`${fixture.origin}${OLD_SHELL.browserStatusPath}`, {
      headers: { Origin: fixture.origin, "User-Agent": ELECTRON_UA },
    });
    expect(beforeProven.status).toBe(200);
    expect((await beforeProven.json() as Record<string, unknown>).surfaceMode).toBe("viewer");

    // Stage 1: old Desktop publishes { homeOrigin } first so a race with window load still preserves return-home.
    const mark1 = sse.mark();
    const stage1 = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: fixture.origin }),
    });
    expect(stage1.status).toBe(204);
    expect(await sse.waitFor(OLD_SHELL.shellEvent, (data) => data.homeOrigin === fixture.origin, { fromIndex: mark1 })).toMatchObject({
      homeOrigin: fixture.origin,
    });

    const afterStage1 = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`);
    expect(afterStage1.status).toBe(200);
    expect(await afterStage1.json()).toMatchObject({ homeOrigin: fixture.origin });

    // Managing shell proof flips loopback Electron surfaceMode to native.
    const afterProven = await fetch(`${fixture.origin}${OLD_SHELL.browserStatusPath}`, {
      headers: { Origin: fixture.origin, "User-Agent": ELECTRON_UA },
    });
    expect(afterProven.status).toBe(200);
    expect((await afterProven.json() as Record<string, unknown>).surfaceMode).toBe("native");

    // Stage 2: old Desktop overwrites with { homeOrigin, version, capabilities }.
    const capabilities = [
      "console-sidebar",
      "local-fonts",
      "console-directory",
      "console-roster",
      "console-roster-seamless",
      "console-unified-sidebar",
      "desktop-browser-surface",
      "desktop-browser-viewer",
      "desktop-browser-remote-control",
    ];
    const mark2 = sse.mark();
    const stage2 = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: fixture.origin, version: "0.49.2", capabilities }),
    });
    expect(stage2.status).toBe(204);
    expect(await sse.waitFor(OLD_SHELL.shellEvent, (data) => data.version === "0.49.2", { fromIndex: mark2 })).toMatchObject({
      homeOrigin: fixture.origin,
      version: "0.49.2",
      capabilities,
    });

    const afterStage2 = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`);
    expect(afterStage2.status).toBe(200);
    expect(await afterStage2.json()).toMatchObject({
      homeOrigin: fixture.origin,
      version: "0.49.2",
      capabilities,
    });

    // Reconnecting screen receives the published desktop:shell snapshot immediately on connect.
    const reconnected = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, {
      Origin: fixture.origin,
      "User-Agent": ELECTRON_UA,
    });
    expect(await reconnected.waitFor(OLD_SHELL.shellEvent, (data) => data.homeOrigin === fixture.origin)).toMatchObject({
      homeOrigin: fixture.origin,
      version: "0.49.2",
      capabilities,
    });

    // Unknown fields trigger 400 (the fallback condition in desktop-v0.49.2:main.ts:977).
    const invalid = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: fixture.origin, version: "0.49.2", unsupportedKey: true }),
    });
    expect(invalid.status).toBe(400);

    // Clearing homeOrigin resets GET back to { homeOrigin: null }.
    const clear = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: null }),
    });
    expect(clear.status).toBe(204);
    expect(await (await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`)).json()).toMatchObject({ homeOrigin: null });
  });

  // D-18: desktop-v0.49.2:runtime/fleet-desktop/src/console-section-controller.ts:422,431,
  // core/client/src/integration/console-version.ts:13-37, update-notice-bubble.tsx:55,85-89
  it("reports legacy Desktop status fields and branches shellUpdateRequired by FLEET_DESKTOP_CONSOLE_SOURCE (D-18)", async () => {
    const managedRoot = makeManagedPackageRoot("fleet-old-desktop-status-");
    const manifest = fakeReleaseManifest("9.9.9");

    // Pre-github-release managed Desktop (no FLEET_DESKTOP_CONSOLE_SOURCE): requires a shell update first.
    const legacyRelease = { packageRoot: managedRoot, channel: "stable" as const, version: "1.324.0" };
    const legacyUpdateCheck = createConsoleUpdateCheckService({
      readRelease: () => legacyRelease,
      fetchRelease: async () => ({ ok: true as const, manifest }),
      env: {},
    });
    const legacy = await startManagedDesktopServer({
      version: "1.324.0",
      consoleSource: undefined,
      release: legacyRelease,
      updateCheck: legacyUpdateCheck,
    });

    const legacyCheck = await fetch(`${legacy.origin}${OLD_SHELL.updatesCheckPath}`, {
      method: "POST",
      headers: { Origin: legacy.origin },
    });
    expect(legacyCheck.status).toBe(200);

    const legacyStatusRes = await fetch(`${legacy.origin}${OLD_SHELL.statusPath}`);
    expect(legacyStatusRes.status).toBe(200);
    const legacyStatus = await legacyStatusRes.json() as Record<string, unknown>;
    expect(typeof legacyStatus.name).toBe("string");
    expect((legacyStatus.name as string).trim().length).toBeGreaterThan(0);
    expect(legacyStatus.version).toBe("1.324.0");
    expect(legacyStatus.updateAvailable).toBe(true);
    expect(legacyStatus.latestVersion).toBe("9.9.9");
    expect(legacyStatus.shellUpdateRequired).toBe(true);

    // Release-capable managed Desktop (FLEET_DESKTOP_CONSOLE_SOURCE=github-release): omits shellUpdateRequired.
    const releaseAwareUpdateCheck = createConsoleUpdateCheckService({
      readRelease: () => legacyRelease,
      fetchRelease: async () => ({ ok: true as const, manifest }),
      env: { [OLD_SHELL.consoleSourceEnv]: OLD_SHELL.consoleSourceGithubRelease },
    });
    const releaseAware = await startManagedDesktopServer({
      ownerId: "desktop-owner-release-capable",
      version: "1.324.0",
      consoleSource: OLD_SHELL.consoleSourceGithubRelease,
      release: legacyRelease,
      updateCheck: releaseAwareUpdateCheck,
    });

    const releaseCheck = await fetch(`${releaseAware.origin}${OLD_SHELL.updatesCheckPath}`, {
      method: "POST",
      headers: { Origin: releaseAware.origin },
    });
    expect(releaseCheck.status).toBe(200);

    const releaseStatusRes = await fetch(`${releaseAware.origin}${OLD_SHELL.statusPath}`);
    expect(releaseStatusRes.status).toBe(200);
    const releaseStatus = await releaseStatusRes.json() as Record<string, unknown>;
    expect(typeof releaseStatus.name).toBe("string");
    expect((releaseStatus.name as string).trim().length).toBeGreaterThan(0);
    expect(releaseStatus.version).toBe("1.324.0");
    expect(releaseStatus.updateAvailable).toBe(true);
    expect(releaseStatus.latestVersion).toBe("9.9.9");
    expect(releaseStatus.shellUpdateRequired).toBeUndefined();
  });

  // D-12: desktop-v0.49.2:runtime/fleet-desktop/src/shell-update.ts:19,200-219,
  // core/client/src/integration/desktop-shell-update.ts:20,44-67
  it("publishes every shell-update stage via PUT/GET and streams live + reconnect desktop:shell-update SSE (D-12)", async () => {
    const fixture = await startManagedDesktopServer();
    const originHeaders = { Origin: fixture.origin };
    const sse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, {
      Origin: fixture.origin,
      "User-Agent": ELECTRON_UA,
    });

    const initial = await fetch(`${fixture.origin}${OLD_SHELL.shellUpdatePath}`, { headers: originHeaders });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({ stage: "idle", version: null, percent: null, failure: null });

    const stages = [
      { stage: "available", version: "0.50.0", percent: null, failure: null },
      { stage: "downloading", version: "0.50.0", percent: 42, failure: null },
      { stage: "ready", version: "0.50.0", percent: 100, failure: null },
      { stage: "error", version: "0.50.0", percent: null, failure: "download_failed" },
      { stage: "idle", version: null, percent: null, failure: null },
    ] as const;

    for (const snapshot of stages) {
      const mark = sse.mark();
      const put = await fetch(`${fixture.origin}${OLD_SHELL.shellUpdatePath}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...originHeaders },
        body: JSON.stringify(snapshot),
      });
      expect(put.status).toBe(204);

      const frame = await sse.waitFor(
        OLD_SHELL.shellUpdateEvent,
        (data) => data.stage === snapshot.stage && data.percent === snapshot.percent && data.failure === snapshot.failure,
        { fromIndex: mark },
      );
      expect(frame).toMatchObject(snapshot);

      const get = await fetch(`${fixture.origin}${OLD_SHELL.shellUpdatePath}`, { headers: originHeaders });
      expect(get.status).toBe(200);
      expect(await get.json()).toMatchObject(snapshot);

      // Reconnecting client while stage is "ready" must receive the current snapshot on initial SSE connect.
      if (snapshot.stage === "ready") {
        const reconnected = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, {
          Origin: fixture.origin,
          "User-Agent": ELECTRON_UA,
        });
        expect(await reconnected.waitFor(OLD_SHELL.shellUpdateEvent, (data) => data.stage === "ready")).toMatchObject(snapshot);
      }
    }
  });

  // D-13: desktop-v0.49.2:runtime/fleet-desktop/src/shell-update.ts:20-22,162-194,
  // core/client/src/integration/desktop-shell-update.ts:21,75-86
  it("relays check, download, and restart shell-update commands with unique commandIds over GET and SSE (D-13)", async () => {
    const fixture = await startManagedDesktopServer();
    const originHeaders = { Origin: fixture.origin };
    // desktop-v0.49.2:runtime/fleet-desktop/src/shell-update.ts:24
    const commandIdPattern = /^[A-Za-z0-9._-]{1,128}$/;

    const initial = await fetch(`${fixture.origin}${OLD_SHELL.shellUpdateCommandPath}`, { headers: originHeaders });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({ command: null, commandId: null });

    const sse = await openSse(`${fixture.origin}${OLD_SHELL.shellUpdateCommandEventsPath}`, originHeaders);
    expect(await sse.waitFor(OLD_SHELL.shellUpdateCommandEvent, (data) => data.command === null)).toMatchObject({
      command: null,
      commandId: null,
    });

    const seenIds = new Set<string>();
    for (const command of ["check", "download", "restart"] as const) {
      const mark = sse.mark();
      const post = await fetch(`${fixture.origin}${OLD_SHELL.shellUpdateCommandPath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...originHeaders },
        body: JSON.stringify({ command }),
      });
      expect(post.status).toBe(204);

      const frame = await sse.waitFor(OLD_SHELL.shellUpdateCommandEvent, (data) => data.command === command, { fromIndex: mark });
      expect(frame.command).toBe(command);
      expect(typeof frame.commandId).toBe("string");
      expect(frame.commandId as string).toMatch(commandIdPattern);
      expect(seenIds.has(frame.commandId as string)).toBe(false);
      seenIds.add(frame.commandId as string);

      const polled = await fetch(`${fixture.origin}${OLD_SHELL.shellUpdateCommandPath}`, { headers: originHeaders });
      expect(polled.status).toBe(200);
      expect(await polled.json()).toMatchObject({ command, commandId: frame.commandId });
    }
  });

  // D-14: desktop-v0.49.2:runtime/fleet-desktop/src/desktop-window-command.ts:18-26,130-145, main.ts:430-457
  it("relays window commands over GET and desktop:window-command SSE including browser-space and permission gates (D-14)", async () => {
    const fixture = await startManagedDesktopServer();
    const originHeaders = { Origin: fixture.origin };

    const initial = await fetch(`${fixture.origin}${OLD_SHELL.windowCommandPath}`, { headers: originHeaders });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({ command: null });

    const sse = await openSse(`${fixture.origin}${OLD_SHELL.windowCommandEventsPath}`, originHeaders);
    expect(await sse.waitFor(OLD_SHELL.windowCommandEvent, (data) => data.command === null)).toMatchObject({ command: null });

    const postCommand = (body: Record<string, unknown>) =>
      fetch(`${fixture.origin}${OLD_SHELL.windowCommandPath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...originHeaders },
        body: JSON.stringify(body),
      });

    const markReady = sse.mark();
    expect((await postCommand({ command: "console-ready" })).status).toBe(204);
    expect(await sse.waitFor(OLD_SHELL.windowCommandEvent, (data) => data.command === "console-ready", { fromIndex: markReady })).toMatchObject({
      command: "console-ready",
    });

    const markToggle = sse.mark();
    expect((await postCommand({ command: "toggle-browser-viewer" })).status).toBe(204);
    expect(await sse.waitFor(OLD_SHELL.windowCommandEvent, (data) => data.command === "toggle-browser-viewer", { fromIndex: markToggle })).toMatchObject({
      command: "toggle-browser-viewer",
    });

    const spaceId = "commodore:00000000-0000-0000-0000-000000000001";
    const markSpace = sse.mark();
    expect((await postCommand({ command: "select-browser-space", spaceId })).status).toBe(204);
    expect(await sse.waitFor(OLD_SHELL.windowCommandEvent, (data) => data.command === "select-browser-space", { fromIndex: markSpace })).toMatchObject({
      command: "select-browser-space",
      spaceId,
    });

    // open-screen-recording-settings forwards once the shell has reported screen_recording_permission_required.
    const reportPermission = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.origin,
        "User-Agent": OLD_SHELL.screenPermissionReportAgent,
      },
      body: JSON.stringify({ reason: "screen_recording_permission_required" }),
    });
    expect(reportPermission.status).toBe(204);

    const markScreenSettings = sse.mark();
    expect((await postCommand({ command: "open-screen-recording-settings" })).status).toBe(204);
    expect(await sse.waitFor(OLD_SHELL.windowCommandEvent, (data) => data.command === "open-screen-recording-settings", { fromIndex: markScreenSettings })).toMatchObject({
      command: "open-screen-recording-settings",
    });

    // request-accessibility-permission is accepted (204) and only forwarded when computer-use reports accessibility blocked.
    const markAccessibility = sse.mark();
    expect((await postCommand({ command: "request-accessibility-permission" })).status).toBe(204);
    expect((await postCommand({ command: "console-ready" })).status).toBe(204);
    await sse.waitFor(OLD_SHELL.windowCommandEvent, (data) => data.command === "console-ready", { fromIndex: markAccessibility });
    const afterAccessibility = sse.frames.slice(markAccessibility);
    expect(afterAccessibility.some((frame) => frame.event === OLD_SHELL.windowCommandEvent && (frame.data as Record<string, unknown>)?.command === "request-accessibility-permission")).toBe(false);
  });

  // D-17: desktop-v0.49.2:runtime/fleet-desktop/src/desktop-update-sync.ts:17-56, update-controller.ts:22-43
  it("delegates managed updates to 202 { status: delegated } and emits desktop:update without spawning an in-place worker (D-17)", async () => {
    // desktop-v0.49.2:runtime/fleet-desktop/src/desktop-update-sync.ts:20-21
    const requestIdPattern = /^[A-Za-z0-9._-]{1,128}$/;
    const versionPattern = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;

    const managedRoot = makeManagedPackageRoot("fleet-old-desktop-delegate-");
    let workerInvoked = false;
    const fixture = await startManagedDesktopServer({
      version: "1.324.0",
      consoleSource: OLD_SHELL.consoleSourceGithubRelease,
      release: { packageRoot: managedRoot, channel: "stable", version: "1.324.0" },
      updateCheck: {
        getStatus: () => ({ updateAvailable: true, latestVersion: "1.325.0" }),
        refresh: async () => ({ updateAvailable: true, latestVersion: "1.325.0" }),
        latestRelease: () => fakeReleaseManifest("1.325.0"),
      },
      updateApply: {
        start: async () => {
          workerInvoked = true;
          throw new Error("managed Desktop runtime must delegate updates instead of spawning a worker");
        },
      },
    });
    const originHeaders = { Origin: fixture.origin };

    const sse = await openSse(`${fixture.origin}${OLD_SHELL.desktopUpdateEventsPath}`, originHeaders);
    expect(await sse.waitFor(OLD_SHELL.desktopUpdateEvent, (data) => data.requestId === null)).toMatchObject({
      requestedVersion: null,
      requestId: null,
    });

    const mark = sse.mark();
    const apply = await fetch(`${fixture.origin}${OLD_SHELL.updatesApplyPath}`, {
      method: "POST",
      headers: originHeaders,
    });
    expect(apply.status).toBe(202);
    expect(await apply.json()).toMatchObject({ status: "delegated" });
    expect(workerInvoked).toBe(false);

    const frame = await sse.waitFor(OLD_SHELL.desktopUpdateEvent, (data) => data.requestedVersion === "1.325.0", { fromIndex: mark });
    expect(frame.requestedVersion).toBe("1.325.0");
    expect(frame.requestedVersion as string).toMatch(versionPattern);
    expect(typeof frame.requestId).toBe("string");
    expect(frame.requestId as string).toMatch(requestIdPattern);

    const polled = await fetch(`${fixture.origin}${OLD_SHELL.desktopUpdatePath}`, { headers: originHeaders });
    expect(polled.status).toBe(200);
    expect(await polled.json()).toMatchObject({ requestedVersion: "1.325.0", requestId: frame.requestId });

    const duplicate = await fetch(`${fixture.origin}${OLD_SHELL.updatesApplyPath}`, {
      method: "POST",
      headers: originHeaders,
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: "update_already_in_progress" });

    // Without FLEET_DESKTOP_CONSOLE_SOURCE=github-release, managed apply refuses with shell_update_required.
    const oldShell = await startManagedDesktopServer({
      ownerId: "desktop-owner-pre-release",
      version: "1.324.0",
      consoleSource: undefined,
      release: { packageRoot: managedRoot, channel: "stable", version: "1.324.0" },
      updateCheck: {
        getStatus: () => ({ updateAvailable: true, latestVersion: "1.325.0", shellUpdateRequired: true }),
        refresh: async () => ({ updateAvailable: true, latestVersion: "1.325.0", shellUpdateRequired: true }),
        latestRelease: () => fakeReleaseManifest("1.325.0"),
      },
      updateApply: {
        start: async () => {
          workerInvoked = true;
          throw new Error("managed Desktop runtime must not spawn an in-place worker");
        },
      },
    });
    const refused = await fetch(`${oldShell.origin}${OLD_SHELL.updatesApplyPath}`, {
      method: "POST",
      headers: { Origin: oldShell.origin },
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "shell_update_required" });
    expect(workerInvoked).toBe(false);
    expect(await (await fetch(`${oldShell.origin}${OLD_SHELL.desktopUpdatePath}`, { headers: { Origin: oldShell.origin } })).json()).toMatchObject({
      requestedVersion: null,
      requestId: null,
    });
  });
});
