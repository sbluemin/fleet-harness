/**
 * Compatibility pins for legacy Fleet Desktop shells (`desktop-v0.33.0` through `desktop-v0.49.2`)
 * covering the Fleet Browser surface, attach, availability, native view header classification,
 * shortcut sync, Chrome REST actions, and loopback screen-permission / computer-capture routes.
 *
 * Every wire literal (HTTP path, SSE event name, header name, env var name, and User-Agent token)
 * is pinned in `OLD_SHELL` as a raw string cited to `desktop-v0.49.2` so renaming a server/protocol
 * constant cannot silently shift the test along with it. Only fields that released Desktop shells
 * actually read are asserted; additive server fields remain allowed. None of these assertions
 * depend on control-holder SSE (`control:changed`), WebSocket `4000`/`4002` close codes, or
 * terminal ticket changes.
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

import { createConsoleServer, type ConsoleServer } from "../../core/host/bootstrap/server.js";
import type { ConsoleLockPayload } from "../../core/host/transport/console-contract-types.js";

/**
 * Raw wire values sent and read by released Fleet Desktop shells (`0.33.0`~`0.49.2`).
 * Never replace these literals with server or protocol constant imports.
 */
const OLD_SHELL = {
  // Supervisor env vars (0.16.0~0.49.2)
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/index.ts:68-81, environment.ts:43
  protocolVersion: 1,
  resourceRootEnv: "FLEET_CONSOLE_RESOURCE_ROOT",
  ownerIdEnv: "FLEET_CONSOLE_OWNER_ID",
  ownerKindEnv: "FLEET_CONSOLE_OWNER_KIND",
  protocolVersionEnv: "FLEET_CONSOLE_PROTOCOL_VERSION",
  developmentEnv: "FLEET_CONSOLE_DESKTOP_DEVELOPMENT",
  desktopVersionEnv: "FLEET_CONSOLE_DESKTOP_VERSION",
  consoleSourceEnv: "FLEET_DESKTOP_CONSOLE_SOURCE",
  consoleSourceGithubRelease: "github-release",

  // Desktop shell & Objectives SSE stream
  // desktop-v0.49.2:runtime/fleet-desktop/src/main.ts:81, core/client/src/integration/objective-records-sse.ts:291-298
  shellPath: "/api/v1/desktop/shell",
  shellEvent: "desktop:shell",
  objectivesEventsPath: "/api/v1/objectives/events",
  objectiveUseStateEvent: "objective-use:state",

  // Managed browser engine relay & headers (0.11.0~0.49.2; x-fleet-browser-view 0.16.1+)
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/index.ts:144-152, browser-views.ts:963-975
  desktopBrowserEventsPath: "/api/v1/desktop/browser/events",
  desktopBrowserRelayPath: "/api/v1/desktop/browser/relay",
  desktopBrowserEvent: "desktop:browser",
  browserOwnerHeader: "x-fleet-browser-owner",
  browserViewHeader: "x-fleet-browser-view",

  // Browser status, surface, attach, shortcuts, Chrome REST, and SSE events (0.17.0~0.49.2; surface/attach 0.33.0+)
  // desktop-v0.49.2:runtime/fleet-desktop/src/browser-actions.ts:67-374, browser-viewer.ts:129,145,317,
  // features/browser/client/browser-engine.ts:82-145, browser-surface.ts:16,59-82,
  // browser-session-host.tsx:18,83-84, browser-shortcuts-sync.ts:21,44
  browserStatusPath: "/api/v1/browser",
  browserAttachPath: "/api/v1/browser/attach",
  browserShortcutsPath: "/api/v1/browser/shortcuts",
  browserDefaultProfilePath: "/api/v1/browser/default-profile",
  browserSuggestPath: "/api/v1/browser/suggest",
  browserSuggestionSettingsPath: "/api/v1/browser/suggestion-settings",
  browserImportSourcesPath: "/api/v1/browser/import-sources",
  browserGlobalPrefix: "/api/v1/browser/objectives/global",
  browserGlobalStatePath: "/api/v1/browser/objectives/global/state",
  browserGlobalSurfacePath: "/api/v1/browser/objectives/global/surface",
  browserGlobalTabsPath: "/api/v1/browser/objectives/global/tabs",
  browserStateEvent: "browser:state",
  browserAvailabilityEvent: "browser:availability",
  browserAttachEvent: "browser:attach",

  // Screen permission & computer capture (computer-capture 0.8.0+; screen-permission 0.26.0+)
  // desktop-v0.49.2:runtime/fleet-console/protocol/desktop/index.ts:17,592,597, computer-capture.ts:46-55,113-166
  screenPermissionPath: "/api/v1/desktop/screen-permission",
  screenPermissionReportAgent: "FleetShell-ScreenPermission",
  computerCapturePath: "/api/v1/desktop/computer-capture",
} as const;

const FLEET_CONSOLE_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "fleet-console");
const ELECTRON_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) FleetDesktop/0.49.2 Chrome/134.0.0.0 Electron/35.0.0 Safari/537.36";
const CHROME_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
// Valid 1x1 transparent PNG payload (base64).
const SAMPLE_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

interface SseFrame {
  readonly event: string;
  readonly data: unknown;
}

interface SseStream {
  readonly frames: SseFrame[];
  mark(): number;
  onFrame(listener: (frame: SseFrame) => void): () => void;
  waitFor(event: string, predicate?: (data: Record<string, unknown>) => boolean, options?: { readonly fromIndex?: number; readonly timeoutMs?: number }): Promise<Record<string, unknown>>;
  close(): void;
}

interface ManagedFixture {
  readonly server: ConsoleServer;
  readonly origin: string;
  readonly lock: ConsoleLockPayload;
  readonly ownerId: string;
  readonly managerHeaders: Record<string, string>;
  readonly desktopRendererHeaders: Record<string, string>;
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

async function startManagedDesktopServer(ownerId = "desktop-browser-0-49-2"): Promise<ManagedFixture> {
  setEnvTemporarily({
    [OLD_SHELL.developmentEnv]: "1",
    [OLD_SHELL.resourceRootEnv]: FLEET_CONSOLE_PACKAGE_ROOT,
    [OLD_SHELL.ownerKindEnv]: "desktop",
    [OLD_SHELL.ownerIdEnv]: ownerId,
    [OLD_SHELL.protocolVersionEnv]: String(OLD_SHELL.protocolVersion),
    [OLD_SHELL.desktopVersionEnv]: "0.49.2",
    [OLD_SHELL.consoleSourceEnv]: OLD_SHELL.consoleSourceGithubRelease,
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-old-desktop-browser-"));
  tempDirs.push(dir);
  const fleetDataDir = path.join(dir, "fleet-home");
  const lockFile = path.join(dir, "console.lock");
  const server = createConsoleServer({
    port: 0,
    version: "1.324.0",
    dataDir: fleetDataDir,
    release: { packageRoot: FLEET_CONSOLE_PACKAGE_ROOT, channel: "stable", version: "1.324.0" },
    updateCheck: {
      getStatus: () => ({ updateAvailable: false }),
      refresh: async () => ({ updateAvailable: false }),
      latestRelease: () => null,
    },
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
  const desktopRendererHeaders = {
    Origin: origin,
    "User-Agent": ELECTRON_UA,
  };
  return { server, origin, lock, ownerId, managerHeaders, desktopRendererHeaders };
}

function openSse(url: string, headers: Record<string, string>): Promise<SseStream> {
  return new Promise((resolve, reject) => {
    const frames: SseFrame[] = [];
    const frameListeners = new Set<(frame: SseFrame) => void>();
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
          const frame: SseFrame = { event, data: parsed };
          frames.push(frame);
          for (const listener of frameListeners) listener(frame);
        }
        sep = buffer.indexOf("\n\n");
      }
    };

    const stream: SseStream = {
      frames,
      mark: () => frames.length,
      onFrame(listener) {
        frameListeners.add(listener);
        return () => { frameListeners.delete(listener); };
      },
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
            off();
            rejectWait(new Error(`Timed out waiting for SSE event "${event}" (received ${frames.length} frames)`));
          }, timeoutMs);
          const off = stream.onFrame(() => {
            const matched = find();
            if (!matched) return;
            clearTimeout(timer);
            off();
            resolveWait(matched);
          });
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

async function proveManagingShell(fixture: ManagedFixture): Promise<void> {
  const response = await fetch(`${fixture.origin}${OLD_SHELL.shellPath}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
    body: JSON.stringify({ homeOrigin: fixture.origin, version: "0.49.2" }),
  });
  expect(response.status).toBe(204);
}

async function connectManagingBrowser(fixture: ManagedFixture, options: { readonly autoRespond?: boolean } = {}): Promise<{
  readonly stream: SseStream;
  readonly stopAutoRespond: () => void;
}> {
  const hello = await fetch(`${fixture.origin}${OLD_SHELL.desktopBrowserRelayPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
    body: JSON.stringify({
      hello: {
        product: "Chrome/134.0.0.0",
        userAgent: ELECTRON_UA,
        hostLabel: "studio",
        platform: "darwin",
        accessPath: "loopback",
      },
    }),
  });
  expect(hello.status).toBe(204);

  const stream = await openSse(`${fixture.origin}${OLD_SHELL.desktopBrowserEventsPath}`, fixture.managerHeaders);
  await stream.waitFor(OLD_SHELL.desktopBrowserEvent, (data) => typeof data.generation === "number");

  let off = () => {};
  if (options.autoRespond) {
    const attached = new Set<string>();
    const answered = new Set<number>();
    const handleSnapshot = (snapshot: Record<string, unknown>) => {
      const views = Array.isArray(snapshot.views) ? snapshot.views as Array<{ readonly id?: unknown }> : [];
      const commands = Array.isArray(snapshot.commands) ? snapshot.commands as Array<{ readonly id?: unknown; readonly method?: unknown }> : [];
      const newlyAttached: string[] = [];
      const sizes: Array<{ readonly viewId: string; readonly width: number; readonly height: number; readonly scale: number }> = [];
      for (const view of views) {
        if (typeof view.id === "string" && !attached.has(view.id)) {
          attached.add(view.id);
          newlyAttached.push(view.id);
          sizes.push({ viewId: view.id, width: 1280, height: 800, scale: 1 });
        }
      }
      const results: Array<{ readonly id: number; readonly result: Record<string, unknown> }> = [];
      for (const cmd of commands) {
        if (typeof cmd.id === "number" && !answered.has(cmd.id)) {
          answered.add(cmd.id);
          const result = cmd.method === "Page.getNavigationHistory"
            ? { currentIndex: 0, entries: [{ url: "about:blank", title: "New Tab" }] }
            : {};
          results.push({ id: cmd.id, result });
        }
      }
      if (newlyAttached.length === 0 && results.length === 0) return;
      void fetch(`${fixture.origin}${OLD_SHELL.desktopBrowserRelayPath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
        body: JSON.stringify({
          ...(newlyAttached.length > 0 ? { attached: newlyAttached, sizes } : {}),
          ...(results.length > 0 ? { results } : {}),
        }),
      }).catch(() => {});
    };

    for (const existing of stream.frames) {
      if (existing.event === OLD_SHELL.desktopBrowserEvent && typeof existing.data === "object" && existing.data !== null) {
        handleSnapshot(existing.data as Record<string, unknown>);
      }
    }
    off = stream.onFrame((frame) => {
      if (frame.event === OLD_SHELL.desktopBrowserEvent && typeof frame.data === "object" && frame.data !== null) {
        handleSnapshot(frame.data as Record<string, unknown>);
      }
    });
  }

  return { stream, stopAutoRespond: off };
}

afterEach(async () => {
  while (streams.length > 0) streams.pop()!.close();
  while (servers.length > 0) await servers.pop()!.stop();
  while (envRestores.length > 0) envRestores.pop()!();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("old Desktop browser surface compatibility (0.33.0~0.49.2)", () => {
  // D-24: desktop-v0.49.2:runtime/fleet-console/features/browser/client/browser-engine.ts:82-145,
  // browser-surface.ts:180-187, browser-session-host.tsx:74-85
  it("transitions GET /api/v1/browser and browser:availability SSE when the managing Desktop connects and disconnects (D-24)", async () => {
    const fixture = await startManagedDesktopServer();
    await proveManagingShell(fixture);
    const objectivesSse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, fixture.desktopRendererHeaders);

    const beforeRes = await fetch(`${fixture.origin}${OLD_SHELL.browserStatusPath}`, { headers: fixture.desktopRendererHeaders });
    expect(beforeRes.status).toBe(200);
    const before = await beforeRes.json() as Record<string, unknown>;
    expect(before.available).toBe(false);
    expect(before.reason).toBe("desktop_required");
    expect(before.surfaceMode).toBe("native");
    expect(before.executionHost).toMatchObject({
      managed: true,
      connected: false,
      status: "manager_disconnected",
    });

    // Connect managing Desktop engine (hello + desktop:browser SSE).
    const connectMark = objectivesSse.mark();
    const { stream: browserStream, stopAutoRespond } = await connectManagingBrowser(fixture, { autoRespond: true });
    const connectedNotice = await objectivesSse.waitFor(
      OLD_SHELL.browserAvailabilityEvent,
      (data) => data.available === true,
      { fromIndex: connectMark },
    );
    expect(connectedNotice.available).toBe(true);
    expect(connectedNotice.reason).toBeNull();
    expect(connectedNotice.surfaceMode).toBe("native");
    expect(connectedNotice.executionHost).toMatchObject({
      managed: true,
      connected: true,
      status: "connected",
      hostLabel: "studio",
      platform: "darwin",
      accessPath: "loopback",
    });

    const connectedRes = await fetch(`${fixture.origin}${OLD_SHELL.browserStatusPath}`, { headers: fixture.desktopRendererHeaders });
    expect(connectedRes.status).toBe(200);
    const connected = await connectedRes.json() as Record<string, unknown>;
    expect(connected.available).toBe(true);
    expect(connected.reason).toBeNull();
    expect(connected.surfaceMode).toBe("native");
    expect(connected.executionHost).toMatchObject({
      managed: true,
      connected: true,
      status: "connected",
      hostLabel: "studio",
      platform: "darwin",
      accessPath: "loopback",
    });

    // Acquire the engine via one tab so engine close emits the disconnect transition after reconnect grace (5s).
    const created = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalTabsPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ action: "create" }),
    });
    expect(created.status).toBe(200);

    const disconnectMark = objectivesSse.mark();
    stopAutoRespond();
    browserStream.close();

    const disconnectedNotice = await objectivesSse.waitFor(
      OLD_SHELL.browserAvailabilityEvent,
      (data) => data.available === false,
      { fromIndex: disconnectMark, timeoutMs: 10_000 },
    );
    expect(disconnectedNotice.available).toBe(false);
    expect(disconnectedNotice.reason).toBe("desktop_required");
    expect(disconnectedNotice.executionHost).toMatchObject({
      managed: true,
      connected: false,
      status: "manager_disconnected",
    });

    const afterRes = await fetch(`${fixture.origin}${OLD_SHELL.browserStatusPath}`, { headers: fixture.desktopRendererHeaders });
    expect(afterRes.status).toBe(200);
    const after = await afterRes.json() as Record<string, unknown>;
    expect(after.available).toBe(false);
    expect(after.reason).toBe("desktop_required");
    expect(after.executionHost).toMatchObject({
      managed: true,
      connected: false,
      status: "manager_disconnected",
    });
  });

  // D-22: desktop-v0.49.2:runtime/fleet-desktop/src/browser-actions.ts:162,171, browser-surface.ts:516-575,640-698,
  // features/browser/client/browser-surface.ts:34-38,59-82,107-136
  it("synchronizes surface open, window mode, focus, and close across HTTP, state GET, browser:state SSE, and desktop:browser SSE (D-22)", async () => {
    const fixture = await startManagedDesktopServer();
    await proveManagingShell(fixture);
    const { stream: desktopBrowserSse } = await connectManagingBrowser(fixture);
    const objectivesSse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, fixture.desktopRendererHeaders);

    const postSurface = async (body: Record<string, unknown>) => {
      const response = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalSurfacePath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return await response.json() as { readonly surface: Record<string, unknown> | null };
    };
    const readState = async () => {
      const response = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalStatePath}`, { headers: fixture.desktopRendererHeaders });
      expect(response.status).toBe(200);
      return await response.json() as Record<string, unknown>;
    };

    // 1. open (default mode: "pane")
    const objOpenMark = objectivesSse.mark();
    const deskOpenMark = desktopBrowserSse.mark();
    const opened = await postSurface({ action: "open" });
    expect(opened.surface).not.toBeNull();
    const surfaceId = opened.surface!.id as string;
    expect(typeof surfaceId).toBe("string");
    expect(surfaceId.length).toBeGreaterThan(0);
    expect(opened.surface!.browserId).toBe("global");
    expect(opened.surface!.mode).toBe("pane");
    const initialFocus = typeof opened.surface!.focusRequest === "number" ? opened.surface!.focusRequest : 0;

    expect(await readState()).toMatchObject({
      surfaceMode: "native",
      surface: { id: surfaceId, browserId: "global", mode: "pane" },
    });
    expect(await objectivesSse.waitFor(
      OLD_SHELL.browserStateEvent,
      (data) => (data.surface as Record<string, unknown> | null)?.id === surfaceId && (data.surface as Record<string, unknown> | null)?.mode === "pane",
      { fromIndex: objOpenMark },
    )).toMatchObject({
      surfaceMode: "native",
      surface: { id: surfaceId, browserId: "global", mode: "pane" },
    });
    expect(await desktopBrowserSse.waitFor(
      OLD_SHELL.desktopBrowserEvent,
      (data) => (data.surface as Record<string, unknown> | null)?.id === surfaceId && (data.surface as Record<string, unknown> | null)?.mode === "pane",
      { fromIndex: deskOpenMark },
    )).toMatchObject({
      surface: { id: surfaceId, browserId: "global", mode: "pane" },
    });

    // 2. mode -> "window"
    const objWindowMark = objectivesSse.mark();
    const deskWindowMark = desktopBrowserSse.mark();
    const windowed = await postSurface({ action: "mode", id: surfaceId, mode: "window" });
    expect(windowed.surface).toMatchObject({ id: surfaceId, browserId: "global", mode: "window" });
    expect(await readState()).toMatchObject({ surface: { id: surfaceId, browserId: "global", mode: "window" } });
    expect(await objectivesSse.waitFor(
      OLD_SHELL.browserStateEvent,
      (data) => (data.surface as Record<string, unknown> | null)?.mode === "window",
      { fromIndex: objWindowMark },
    )).toMatchObject({ surface: { id: surfaceId, browserId: "global", mode: "window" } });
    expect(await desktopBrowserSse.waitFor(
      OLD_SHELL.desktopBrowserEvent,
      (data) => (data.surface as Record<string, unknown> | null)?.mode === "window",
      { fromIndex: deskWindowMark },
    )).toMatchObject({ surface: { id: surfaceId, browserId: "global", mode: "window" } });

    // 3. focus -> focusRequest increments
    const objFocusMark = objectivesSse.mark();
    const deskFocusMark = desktopBrowserSse.mark();
    const focused = await postSurface({ action: "focus", id: surfaceId });
    const focusedCount = focused.surface!.focusRequest as number;
    expect(typeof focusedCount).toBe("number");
    expect(focusedCount).toBeGreaterThan(initialFocus);
    expect(await readState()).toMatchObject({ surface: { id: surfaceId, focusRequest: focusedCount } });
    expect(await objectivesSse.waitFor(
      OLD_SHELL.browserStateEvent,
      (data) => (data.surface as Record<string, unknown> | null)?.focusRequest === focusedCount,
      { fromIndex: objFocusMark },
    )).toMatchObject({ surface: { id: surfaceId, focusRequest: focusedCount } });
    expect(await desktopBrowserSse.waitFor(
      OLD_SHELL.desktopBrowserEvent,
      (data) => (data.surface as Record<string, unknown> | null)?.focusRequest === focusedCount,
      { fromIndex: deskFocusMark },
    )).toMatchObject({ surface: { id: surfaceId, focusRequest: focusedCount } });

    // 4. close -> surface: null everywhere
    const objCloseMark = objectivesSse.mark();
    const deskCloseMark = desktopBrowserSse.mark();
    const closed = await postSurface({ action: "close", id: surfaceId });
    expect(closed.surface).toBeNull();
    expect(await readState()).toMatchObject({ surface: null });
    expect(await objectivesSse.waitFor(
      OLD_SHELL.browserStateEvent,
      (data) => data.surface === null,
      { fromIndex: objCloseMark },
    )).toMatchObject({ surface: null });
    expect(await desktopBrowserSse.waitFor(
      OLD_SHELL.desktopBrowserEvent,
      (data) => data.surface === null,
      { fromIndex: deskCloseMark },
    )).toMatchObject({ surface: null });
  });

  // D-23: desktop-v0.49.2:runtime/fleet-desktop/src/browser-actions.ts:88-95,231,264,
  // features/browser/client/browser-session-host.tsx:18,54-67
  it("delivers POST /api/v1/browser/attach only to Desktop SSE subscribers and answers 409 without one (D-23)", async () => {
    const fixture = await startManagedDesktopServer();
    await proveManagingShell(fixture);

    // Non-Desktop browser tab cannot receive browser:attach.
    const plainBrowserSse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, {
      Origin: fixture.origin,
      "User-Agent": CHROME_UA,
    });
    await plainBrowserSse.waitFor(OLD_SHELL.objectiveUseStateEvent);

    const postAttach = (kind: "screenshot" | "annotation") =>
      fetch(`${fixture.origin}${OLD_SHELL.browserAttachPath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
        body: JSON.stringify({ kind, mime: "image/png", data: SAMPLE_PNG_BASE64 }),
      });

    const noView = await postAttach("screenshot");
    expect(noView.status).toBe(409);
    expect(await noView.json()).toMatchObject({ error: "no_console_view" });

    // Once a Desktop Electron renderer subscribes to /api/v1/objectives/events, both screenshot and annotation deliver.
    const desktopSse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, fixture.desktopRendererHeaders);
    await desktopSse.waitFor(OLD_SHELL.objectiveUseStateEvent);

    for (const kind of ["screenshot", "annotation"] as const) {
      const mark = desktopSse.mark();
      const response = await postAttach(kind);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ delivered: true });
      const delivered = await desktopSse.waitFor(
        OLD_SHELL.browserAttachEvent,
        (data) => data.kind === kind,
        { fromIndex: mark },
      );
      expect(delivered).toMatchObject({ kind, mime: "image/png", data: SAMPLE_PNG_BASE64 });
    }

    // Confirm plain browser subscriber never received browser:attach (flush with a desktop:shell sentinel).
    const sentinelMark = plainBrowserSse.mark();
    await proveManagingShell(fixture);
    await plainBrowserSse.waitFor(OLD_SHELL.shellEvent, () => true, { fromIndex: sentinelMark });
    expect(plainBrowserSse.frames.some((frame) => frame.event === OLD_SHELL.browserAttachEvent)).toBe(false);
  });

  // D-21: desktop-v0.49.2:runtime/fleet-desktop/src/browser-views.ts:963-975
  it("classifies x-fleet-browser-view on /api/v1/objectives/events as objective-browser and excludes it from browser:attach and browser:state (D-21)", async () => {
    const fixture = await startManagedDesktopServer();
    await proveManagingShell(fixture);
    const { stream: desktopBrowserSse, stopAutoRespond } = await connectManagingBrowser(fixture, { autoRespond: true });

    // Create a real native view owned by DesktopEngine so the server trusts its viewId.
    const created = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalTabsPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ action: "create" }),
    });
    expect(created.status).toBe(200);
    const snapshot = await desktopBrowserSse.waitFor(
      OLD_SHELL.desktopBrowserEvent,
      (data) => Array.isArray(data.views) && data.views.length > 0,
    );
    const ownedViewId = ((snapshot.views as Array<{ readonly id: string }>)[0]!).id;
    expect(typeof ownedViewId).toBe("string");

    // Subscribe with an owned x-fleet-browser-view header (even with Electron UA): classified as objective-browser.
    const nativeViewSse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, {
      ...fixture.desktopRendererHeaders,
      [OLD_SHELL.browserViewHeader]: ownedViewId,
    });
    await nativeViewSse.waitFor(OLD_SHELL.objectiveUseStateEvent);

    // Because only an objective-browser view is subscribed, browser:attach has no Console Desktop view recipient -> 409.
    const attachWhileOnlyNativeView = await fetch(`${fixture.origin}${OLD_SHELL.browserAttachPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ kind: "screenshot", mime: "image/png", data: SAMPLE_PNG_BASE64 }),
    });
    expect(attachWhileOnlyNativeView.status).toBe(409);
    expect(await attachWhileOnlyNativeView.json()).toMatchObject({ error: "no_console_view" });

    // Connect a real Console Desktop view (no x-fleet-browser-view): attach now succeeds for the Desktop view only.
    const desktopSse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, fixture.desktopRendererHeaders);
    await desktopSse.waitFor(OLD_SHELL.browserStateEvent);

    const attachOk = await fetch(`${fixture.origin}${OLD_SHELL.browserAttachPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ kind: "screenshot", mime: "image/png", data: SAMPLE_PNG_BASE64 }),
    });
    expect(attachOk.status).toBe(200);
    await desktopSse.waitFor(OLD_SHELL.browserAttachEvent, (data) => data.kind === "screenshot");

    // Trigger a live surface update and a desktop:shell sentinel to flush the nativeViewSse stream.
    const surfaceOpen = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalSurfacePath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ action: "open" }),
    });
    expect(surfaceOpen.status).toBe(200);
    const sentinelMark = nativeViewSse.mark();
    await proveManagingShell(fixture);
    await nativeViewSse.waitFor(OLD_SHELL.shellEvent, () => true, { fromIndex: sentinelMark });

    expect(nativeViewSse.frames.some((frame) => frame.event === OLD_SHELL.browserAttachEvent)).toBe(false);
    expect(nativeViewSse.frames.some((frame) => frame.event === OLD_SHELL.browserStateEvent)).toBe(false);

    // An unowned/spoofed x-fleet-browser-view header does not downgrade a Desktop subscriber.
    desktopSse.close();
    const spoofedSse = await openSse(`${fixture.origin}${OLD_SHELL.objectivesEventsPath}`, {
      ...fixture.desktopRendererHeaders,
      [OLD_SHELL.browserViewHeader]: "unowned-spoofed-view-id",
    });
    await spoofedSse.waitFor(OLD_SHELL.browserStateEvent);
    const attachToSpoofed = await fetch(`${fixture.origin}${OLD_SHELL.browserAttachPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.managerHeaders },
      body: JSON.stringify({ kind: "annotation", mime: "image/png", data: SAMPLE_PNG_BASE64 }),
    });
    expect(attachToSpoofed.status).toBe(200);
    await spoofedSse.waitFor(OLD_SHELL.browserAttachEvent, (data) => data.kind === "annotation");

    stopAutoRespond();
  });

  // D-25: desktop-v0.49.2:runtime/fleet-console/features/browser/client/browser-shortcuts-sync.ts:21,44,
  // runtime/fleet-desktop/src/browser-views.ts:978-981,1308-1310
  it("propagates POST /api/v1/browser/shortcuts including empty arrays onto desktop:browser SSE (D-25)", async () => {
    const fixture = await startManagedDesktopServer();
    await proveManagingShell(fixture);
    const { stream: desktopBrowserSse } = await connectManagingBrowser(fixture);

    // Cross-origin or missing-Origin write from a non-managing caller is refused.
    const badOrigin = await fetch(`${fixture.origin}${OLD_SHELL.browserShortcutsPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:1", "User-Agent": ELECTRON_UA },
      body: JSON.stringify({ shortcuts: ["CommandOrControl+K"] }),
    });
    expect(badOrigin.status).toBe(403);

    const bindings = ["CommandOrControl+K", "CommandOrControl+Shift+B"];
    const markSet = desktopBrowserSse.mark();
    const setRes = await fetch(`${fixture.origin}${OLD_SHELL.browserShortcutsPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ shortcuts: bindings }),
    });
    expect(setRes.status).toBe(200);
    expect(await setRes.json()).toMatchObject({ ok: true, shortcuts: bindings });
    expect(await desktopBrowserSse.waitFor(
      OLD_SHELL.desktopBrowserEvent,
      (data) => Array.isArray(data.shortcuts) && data.shortcuts.length === bindings.length,
      { fromIndex: markSet },
    )).toMatchObject({ shortcuts: bindings });

    // Clearing shortcuts must keep the explicit empty array [] on desktop:browser SSE so the shell unregisters old bindings.
    const markClear = desktopBrowserSse.mark();
    const clearRes = await fetch(`${fixture.origin}${OLD_SHELL.browserShortcutsPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ shortcuts: [] }),
    });
    expect(clearRes.status).toBe(200);
    expect(await clearRes.json()).toMatchObject({ ok: true, shortcuts: [] });
    const clearedFrame = await desktopBrowserSse.waitFor(
      OLD_SHELL.desktopBrowserEvent,
      (data) => Array.isArray(data.shortcuts) && data.shortcuts.length === 0,
      { fromIndex: markClear },
    );
    expect(clearedFrame.shortcuts).toEqual([]);
  });

  // D-26: desktop-v0.49.2:runtime/fleet-desktop/src/browser-actions.ts:67-374, browser-viewer.ts:129,145,317
  it("routes all legacy global and objective Chrome REST actions without unregistered 404s (D-26)", async () => {
    const fixture = await startManagedDesktopServer();
    await proveManagingShell(fixture);

    // Control baseline: an unknown action under /api/v1/browser/objectives/global returns 404 { error: "not_found" }.
    const unknownAction = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalPrefix}/not-a-legacy-action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({}),
    });
    expect(unknownAction.status).toBe(404);
    expect(await unknownAction.json()).toMatchObject({ error: "not_found" });

    // Global Chrome routes (before engine connect: import-sources reaches handler -> 409 browser_unavailable, not 404).
    const defaultProfileSet = await fetch(`${fixture.origin}${OLD_SHELL.browserDefaultProfilePath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ profile: "default" }),
    });
    expect(defaultProfileSet.status).toBe(200);
    expect(await defaultProfileSet.json()).toMatchObject({ defaultProfile: "default" });

    const defaultProfileClear = await fetch(`${fixture.origin}${OLD_SHELL.browserDefaultProfilePath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ profile: null }),
    });
    expect(defaultProfileClear.status).toBe(200);
    expect(await defaultProfileClear.json()).toMatchObject({ defaultProfile: null });

    const getSuggestSettings = await fetch(`${fixture.origin}${OLD_SHELL.browserSuggestionSettingsPath}`, {
      headers: fixture.desktopRendererHeaders,
    });
    expect(getSuggestSettings.status).toBe(200);
    expect(await getSuggestSettings.json()).toMatchObject({ enabled: false, prompted: false });

    const postSuggestSettings = await fetch(`${fixture.origin}${OLD_SHELL.browserSuggestionSettingsPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ enabled: false }),
    });
    expect(postSuggestSettings.status).toBe(200);
    expect(await postSuggestSettings.json()).toMatchObject({ enabled: false, prompted: true });

    // With suggestions disabled, /api/v1/browser/suggest answers 200 { suggestions: [] } with zero network egress.
    const suggest = await fetch(`${fixture.origin}${OLD_SHELL.browserSuggestPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
      body: JSON.stringify({ query: "fleet" }),
    });
    expect(suggest.status).toBe(200);
    expect(await suggest.json()).toMatchObject({ suggestions: [] });

    const importSourcesUnavailable = await fetch(`${fixture.origin}${OLD_SHELL.browserImportSourcesPath}`, {
      headers: fixture.desktopRendererHeaders,
    });
    expect(importSourcesUnavailable.status).toBe(409);
    expect(await importSourcesUnavailable.json()).toMatchObject({ error: "browser_unavailable" });

    // Favicon route while engine is disconnected returns 409 browser_unavailable (proving registration, unlike 404).
    const faviconUnavailable = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalPrefix}/favicon?tabId=missing`, {
      headers: fixture.desktopRendererHeaders,
    });
    expect(faviconUnavailable.status).toBe(409);
    expect(await faviconUnavailable.json()).toMatchObject({ error: "browser_unavailable" });

    // Connect managing Desktop so every objective action enters its concrete handler branch (past the 409 gate).
    await connectManagingBrowser(fixture);

    // 14 POST objective Chrome REST subpaths (desktop-v0.49.2:browser-actions.ts:67-374, browser-viewer.ts:129,145,317).
    const postObjectiveActions = [
      "navigate",
      "control",
      "tabs",
      "viewport",
      "inspect",
      "history",
      "import",
      "profile",
      "clear-profile",
      "select-popup",
      "permission",
      "password-action",
      "file-chooser",
      "input",
    ] as const;

    for (const action of postObjectiveActions) {
      const response = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalPrefix}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...fixture.desktopRendererHeaders },
        body: JSON.stringify({}),
      });
      // Every action reaches its dedicated handler branch (200 for valid empty viewport, 400 validation/policy for others — never unregistered 404).
      expect(response.status, `POST /objectives/global/${action}`).not.toBe(404);
      expect([200, 400], `POST /objectives/global/${action}`).toContain(response.status);
    }

    // GET screenshot reaches its handler (with no active tab: 400 policy error, never unregistered 404).
    const screenshot = await fetch(`${fixture.origin}${OLD_SHELL.browserGlobalPrefix}/screenshot`, {
      headers: fixture.desktopRendererHeaders,
    });
    expect(screenshot.status).not.toBe(404);
    expect(screenshot.status).toBe(400);
  });

  // D-29: desktop-v0.49.2:runtime/fleet-desktop/src/computer-capture.ts:46-55,113-166,
  // features/computer-use/client/computer-screen-share.tsx:48,360
  it("round-trips loopback screen-permission reports and serves computer-capture target snapshot (D-29)", async () => {
    const fixture = await startManagedDesktopServer();

    // Initial GET via Origin and via Chromium same-origin Sec-Fetch-Site both return { reason: null }.
    const initialByOrigin = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      headers: { Origin: fixture.origin },
    });
    expect(initialByOrigin.status).toBe(200);
    expect(await initialByOrigin.json()).toMatchObject({ reason: null });

    const initialByFetchSite = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    expect(initialByFetchSite.status).toBe(200);
    expect(await initialByFetchSite.json()).toMatchObject({ reason: null });

    // Renderer-originated PUT (wrong User-Agent or carrying Sec-Fetch-Site) is rejected.
    const wrongAgent = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: fixture.origin, "User-Agent": ELECTRON_UA },
      body: JSON.stringify({ reason: "screen_recording_permission_required" }),
    });
    expect(wrongAgent.status).toBe(401);

    const withFetchSite = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.origin,
        "User-Agent": OLD_SHELL.screenPermissionReportAgent,
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ reason: "screen_recording_permission_required" }),
    });
    expect(withFetchSite.status).toBe(401);

    // Shell main report with exact Origin, User-Agent: FleetShell-ScreenPermission, and no Sec-Fetch-Site succeeds.
    const reportBlocked = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.origin,
        "User-Agent": OLD_SHELL.screenPermissionReportAgent,
      },
      body: JSON.stringify({ reason: "screen_recording_permission_required" }),
    });
    expect(reportBlocked.status).toBe(204);

    const afterBlocked = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    expect(afterBlocked.status).toBe(200);
    expect(await afterBlocked.json()).toMatchObject({ reason: "screen_recording_permission_required" });

    // Clearing back to null.
    const reportCleared = await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.origin,
        "User-Agent": OLD_SHELL.screenPermissionReportAgent,
      },
      body: JSON.stringify({ reason: null }),
    });
    expect(reportCleared.status).toBe(204);
    expect(await (await fetch(`${fixture.origin}${OLD_SHELL.screenPermissionPath}`, { headers: { Origin: fixture.origin } })).json()).toMatchObject({
      reason: null,
    });

    // Desktop main reads GET /api/v1/desktop/computer-capture on loopback without an Origin header.
    const captureRes = await fetch(`${fixture.origin}${OLD_SHELL.computerCapturePath}`);
    expect(captureRes.status).toBe(200);
    const captureBody = await captureRes.json() as Record<string, unknown>;
    expect(captureBody.target).toBeNull();
  });
});
