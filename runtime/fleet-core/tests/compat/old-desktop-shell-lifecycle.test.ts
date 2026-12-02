/**
 * Compatibility pins for legacy Fleet Desktop shells (`desktop-v0.33.0` through `desktop-v0.49.2`,
 * plus the `0.16.0+` boot and shell-update exit floor) against the current `fleet-core` server.
 *
 * Each test exercises only the exact HTTP/SSE fields and status codes that those released Desktop
 * shells read, citing the tagged shell source (`desktop-v0.49.2:...`) rather than importing shell
 * code. Additive server fields remain allowed. None of these assertions depend on control-holder
 * SSE (`control:changed`), WebSocket `4000`/`4002` close codes, or terminal ticket changes.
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
import {
  DESKTOP_BROWSER_OWNER_HEADER,
  DESKTOP_BROWSER_PATH,
  DESKTOP_BROWSER_RELAY_PATH,
  DESKTOP_CONSOLE_SOURCE_ENV,
  DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE,
  DESKTOP_DEVELOPMENT_ENV,
  DESKTOP_OWNER_ID_ENV,
  DESKTOP_OWNER_KIND_ENV,
  DESKTOP_PROTOCOL_VERSION,
  DESKTOP_PROTOCOL_VERSION_ENV,
  DESKTOP_RESOURCE_ROOT_ENV,
  DESKTOP_RESOURCE_ROOT_MARKER,
  DESKTOP_WINDOW_COMMAND_PATH,
  formatDesktopResourceRootMarker,
} from "@fleet-console/protocol/desktop";
import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";

import { createConsoleServer, type ConsoleServer, type ConsoleServerDeps } from "../../core/host/bootstrap/server.js";
import type { ConsoleLockPayload } from "../../core/host/transport/console-contract-types.js";
import {
  DESKTOP_SHELL_EVENT,
  DESKTOP_SHELL_PATH,
  DESKTOP_SHELL_UPDATE_COMMAND_PATH,
  DESKTOP_THEME_PATH,
  DESKTOP_UPDATE_PATH,
} from "../../core/host/shell/desktop-contract.js";
import { readDesktopProtocolEnvironment } from "../../core/host/shell/desktop-protocol.js";
import { createConsoleUpdateCheckService } from "../../features/updates/host/update-check.js";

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
    [DESKTOP_DEVELOPMENT_ENV]: "1",
    [DESKTOP_RESOURCE_ROOT_ENV]: FLEET_CONSOLE_PACKAGE_ROOT,
    [DESKTOP_OWNER_KIND_ENV]: "desktop",
    [DESKTOP_OWNER_ID_ENV]: ownerId,
    [DESKTOP_PROTOCOL_VERSION_ENV]: String(DESKTOP_PROTOCOL_VERSION),
    FLEET_CONSOLE_DESKTOP_VERSION: options.desktopVersion ?? "0.49.2",
    [DESKTOP_CONSOLE_SOURCE_ENV]: "consoleSource" in options ? options.consoleSource : DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE,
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
    [DESKTOP_BROWSER_OWNER_HEADER]: ownerId,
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
  fs.writeFileSync(path.join(latest, DESKTOP_RESOURCE_ROOT_MARKER), formatDesktopResourceRootMarker());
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
      [DESKTOP_RESOURCE_ROOT_ENV]: markedRoot,
      [DESKTOP_OWNER_KIND_ENV]: "desktop",
      [DESKTOP_OWNER_ID_ENV]: "desktop-marked-owner",
      [DESKTOP_PROTOCOL_VERSION_ENV]: "1",
      FLEET_CONSOLE_DESKTOP_VERSION: "0.49.2",
      [DESKTOP_CONSOLE_SOURCE_ENV]: DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE,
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

    const health = await fetch(`${fixture.origin}/api/v1/health`, {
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

    const theme = await fetch(`${fixture.origin}${DESKTOP_THEME_PATH}`, { headers: originHeader });
    expect(theme.status).toBe(200);
    const themeBody = await theme.json() as Record<string, unknown>;
    expect(typeof themeBody.theme).toBe("string");
    expect(typeof themeBody.titleBarOverlay).toBe("object");
    expect(typeof themeBody.chrome).toBe("object");
    expect(typeof themeBody.entry).toBe("object");

    const update = await fetch(`${fixture.origin}${DESKTOP_UPDATE_PATH}`, { headers: originHeader });
    expect(update.status).toBe(200);
    expect(await update.json()).toMatchObject({ requestedVersion: null, requestId: null });

    const shellUpdateCmd = await fetch(`${fixture.origin}${DESKTOP_SHELL_UPDATE_COMMAND_PATH}`, { headers: originHeader });
    expect(shellUpdateCmd.status).toBe(200);
    expect(await shellUpdateCmd.json()).toMatchObject({ command: null, commandId: null });

    const windowCmd = await fetch(`${fixture.origin}${DESKTOP_WINDOW_COMMAND_PATH}`, { headers: originHeader });
    expect(windowCmd.status).toBe(200);
    expect(await windowCmd.json()).toMatchObject({ command: null });

    const relayHello = await fetch(`${fixture.origin}${DESKTOP_BROWSER_RELAY_PATH}`, {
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

    const browser = await fetch(`${fixture.origin}${DESKTOP_BROWSER_PATH}`, {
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
    const sse = await openSse(`${fixture.origin}/api/v1/objectives/events`, {
      Origin: fixture.origin,
      "User-Agent": ELECTRON_UA,
    });

    const initialShell = await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`);
    expect(initialShell.status).toBe(200);
    expect(await initialShell.json()).toMatchObject({ homeOrigin: null });

    // Before the managing shell proves itself via loopback PUT with lock token + owner header, surfaceMode stays viewer.
    const beforeProven = await fetch(`${fixture.origin}/api/v1/browser`, {
      headers: { Origin: fixture.origin, "User-Agent": ELECTRON_UA },
    });
    expect(beforeProven.status).toBe(200);
    expect((await beforeProven.json() as Record<string, unknown>).surfaceMode).toBe("viewer");

    // Stage 1: old Desktop publishes { homeOrigin } first so a race with window load still preserves return-home.
    const mark1 = sse.mark();
    const stage1 = await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: fixture.origin }),
    });
    expect(stage1.status).toBe(204);
    expect(await sse.waitFor(DESKTOP_SHELL_EVENT, (data) => data.homeOrigin === fixture.origin, { fromIndex: mark1 })).toMatchObject({
      homeOrigin: fixture.origin,
    });

    const afterStage1 = await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`);
    expect(afterStage1.status).toBe(200);
    expect(await afterStage1.json()).toMatchObject({ homeOrigin: fixture.origin });

    // Managing shell proof flips loopback Electron surfaceMode to native.
    const afterProven = await fetch(`${fixture.origin}/api/v1/browser`, {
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
    const stage2 = await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: fixture.origin, version: "0.49.2", capabilities }),
    });
    expect(stage2.status).toBe(204);
    expect(await sse.waitFor(DESKTOP_SHELL_EVENT, (data) => data.version === "0.49.2", { fromIndex: mark2 })).toMatchObject({
      homeOrigin: fixture.origin,
      version: "0.49.2",
      capabilities,
    });

    const afterStage2 = await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`);
    expect(afterStage2.status).toBe(200);
    expect(await afterStage2.json()).toMatchObject({
      homeOrigin: fixture.origin,
      version: "0.49.2",
      capabilities,
    });

    // Reconnecting screen receives the published desktop:shell snapshot immediately on connect.
    const reconnected = await openSse(`${fixture.origin}/api/v1/objectives/events`, {
      Origin: fixture.origin,
      "User-Agent": ELECTRON_UA,
    });
    expect(await reconnected.waitFor(DESKTOP_SHELL_EVENT, (data) => data.homeOrigin === fixture.origin)).toMatchObject({
      homeOrigin: fixture.origin,
      version: "0.49.2",
      capabilities,
    });

    // Unknown fields trigger 400 (the fallback condition in desktop-v0.49.2:main.ts:977).
    const invalid = await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: fixture.origin, version: "0.49.2", unsupportedKey: true }),
    });
    expect(invalid.status).toBe(400);

    // Clearing homeOrigin resets GET back to { homeOrigin: null }.
    const clear = await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ homeOrigin: null }),
    });
    expect(clear.status).toBe(204);
    expect(await (await fetch(`${fixture.origin}${DESKTOP_SHELL_PATH}`)).json()).toMatchObject({ homeOrigin: null });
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

    const legacyCheck = await fetch(`${legacy.origin}/api/v1/updates/check`, {
      method: "POST",
      headers: { Origin: legacy.origin },
    });
    expect(legacyCheck.status).toBe(200);

    const legacyStatusRes = await fetch(`${legacy.origin}/api/v1/status`);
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
      env: { [DESKTOP_CONSOLE_SOURCE_ENV]: DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE },
    });
    const releaseAware = await startManagedDesktopServer({
      ownerId: "desktop-owner-release-capable",
      version: "1.324.0",
      consoleSource: DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE,
      release: legacyRelease,
      updateCheck: releaseAwareUpdateCheck,
    });

    const releaseCheck = await fetch(`${releaseAware.origin}/api/v1/updates/check`, {
      method: "POST",
      headers: { Origin: releaseAware.origin },
    });
    expect(releaseCheck.status).toBe(200);

    const releaseStatusRes = await fetch(`${releaseAware.origin}/api/v1/status`);
    expect(releaseStatusRes.status).toBe(200);
    const releaseStatus = await releaseStatusRes.json() as Record<string, unknown>;
    expect(typeof releaseStatus.name).toBe("string");
    expect((releaseStatus.name as string).trim().length).toBeGreaterThan(0);
    expect(releaseStatus.version).toBe("1.324.0");
    expect(releaseStatus.updateAvailable).toBe(true);
    expect(releaseStatus.latestVersion).toBe("9.9.9");
    expect(releaseStatus.shellUpdateRequired).toBeUndefined();
  });
});
