import { fakeBrowserWindow } from "./fixtures/browser-window.js";
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";

import { ADMIRAL_TALK_AWAY } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { encodeAccessLink } from "@fleet-console/protocol/remote";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  CONNECTIONS_BRIDGE_ACTIONS,
  DESKTOP_BRIDGE_ACTION_LIST,
  DESKTOP_BRIDGE_DOMAINS,
  DESKTOP_BRIDGE_EVENTS,
} from "../bridge/index.js";
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_COMPANION_CHAT_URL,
  DESKTOP_COMPANION_OVERLAY_URL,
  createDesktopAppProtocolHandler,
  createDetachedWindowAppProtocolHandler,
} from "../src/app-scheme.js";
import {
  createConnectionJoinExecutor,
  createExternalAccessLinkCoordinator,
} from "../src/connection-join.js";
import { createConnectionRegistry } from "../src/connection-registry.js";
import { createConnectionRelay } from "../src/connection-relay.js";
import { createConnectionSocketRelay } from "../src/connection-socket-relay.js";
import { createDesktopState } from "../src/desktop-state.js";
import { createDeviceStorage } from "../src/device-storage.js";
import {
  createManagedLifecycleBridge, joinManagedPorts, type ManagedSshPort,
  type ManagedProofState,
  type ManagedWslTargetSnapshot,
  type PowerMonitorLike,
} from "../src/managed-lifecycle-bridge.js";
import { createChromeBridgeHandlers } from "../src/browser-chrome-bridge/handlers.js";
import { createOwnScreenChromeController } from "../src/own-screen-chrome-controller.js";
import {
  createOwnScreenController,
  createOwnScreenStartNavigationHandler,
  toBridgeConnectionRecords,
  type OwnScreenWindowLike,
} from "../src/own-screen-controller.js";
import { createPageSlotController } from "../src/page-slot-controller.js";
import { createPopupLayerPoolRegistry } from "../src/popup-layer-pool.js";
import {
  createScreenBridge,
  type BridgeIpcMainEvent,
  type BridgeIpcMainInvokeEvent,
  type BridgeIpcMainLike,
  type BridgeSenderFrame,
  type BridgeWebContents,
} from "../src/screen-bridge.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const FP_A = "4E65DB042A0B820A0833F016ADAD49B03D7DB5BC43100696AD023A77B647E325";
const CERT_A = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBezCCASKgAwIBAgIBATAKBggqhkjOPQQDAjAdMRswGQYDVQQDDBJmbGVldC1j",
  "b25zb2xlLXRlc3QwHhcNMjYwODA3MTEzMTE4WhcNMzYwODA0MTEzMTE4WjAdMRsw",
  "GQYDVQQDDBJmbGVldC1jb25zb2xlLXRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMB",
  "BwNCAATIGn5NFTF1E2zSev1fJbQh1d7vQX7x2NhChPgNEidaSXCtbbiR5WcOhv9m",
  "tpQCzNOq7NTfL+7X9aKUYd3CG8Afo1MwUTAdBgNVHQ4EFgQUPIXykl6ADdwOykfp",
  "5di45jwyE3gwHwYDVR0jBBgwFoAUPIXykl6ADdwOykfp5di45jwyE3gwDwYDVR0T",
  "AQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiAcerFTzrB6EGtD6SQUbsvvAyTq",
  "YVJb5bEcgcrn6qUm5QIgB2vujyeKrfiyuxsANZse3zlHOstj3TFdaoxovsexxXM=",
  "-----END CERTIFICATE-----",
  "",
].join("\n");
const KEY_A = [
  "-----BEGIN PRIVATE KEY-----",
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgfN7fRhySfa0C/HaT",
  "fqgMoLJI4HcIrdRtEqR3r/SlwLWhRANCAATIGn5NFTF1E2zSev1fJbQh1d7vQX7x",
  "2NhChPgNEidaSXCtbbiR5WcOhv9mtpQCzNOq7NTfL+7X9aKUYd3CG8Af",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-c6-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function encodeServerWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.byteLength;
  const headerLen = len < 126 ? 2 : len <= 0xffff ? 4 : 10;
  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  let offset = 2;
  if (len < 126) {
    frame[1] = len;
  } else if (len <= 0xffff) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }
  payload.copy(frame, offset);
  return frame;
}

function createFakeIpcMain() {
  let bootstrapListener: ((event: BridgeIpcMainEvent) => void) | null = null;
  let callListener: ((event: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>) | null = null;

  const ipcMain: BridgeIpcMainLike = {
    on(channel, listener) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL) bootstrapListener = listener;
    },
    removeListener(channel, listener) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL && bootstrapListener === listener) bootstrapListener = null;
    },
    handle(channel, listener) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = listener;
    },
    removeHandler(channel) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = null;
    },
  };

  return {
    ipcMain,
    sendSyncBootstrap(sender: BridgeWebContents, senderFrame: BridgeSenderFrame | null): unknown {
      const event: BridgeIpcMainEvent = { sender, senderFrame, returnValue: undefined };
      bootstrapListener?.(event);
      return event.returnValue;
    },
    invokeCall(
      sender: BridgeWebContents,
      senderFrame: BridgeSenderFrame | null,
      action: unknown,
      args: unknown,
    ): Promise<unknown> {
      if (!callListener) throw new Error("no_call_handler");
      return callListener({ sender, senderFrame }, action, args);
    },
  };
}

function createFakeWebContents(url: string) {
  const sent: Array<{ readonly channel: string; readonly topic: string; readonly payload: unknown }> = [];
  const mainFrame: BridgeSenderFrame = {
    url,
    origin: DESKTOP_APP_ORIGIN,
    send(channel, ...args) {
      const envelope = args[0] as { readonly topic: string; readonly payload: unknown };
      sent.push({ channel, topic: envelope.topic, payload: envelope.payload });
    },
  };
  const contents: BridgeWebContents = {
    mainFrame,
    isDestroyed: () => false,
  };
  return { contents, mainFrame, sent };
}

function createFakeWindow(): {
  readonly win: OwnScreenWindowLike;
  readonly trigger: (event: string) => void;
  setWindowState(state: { fullscreen?: boolean; maximized?: boolean; focused?: boolean }): void;
} {
  const listeners = new Map<string, Set<() => void>>();
  let fullscreen = false;
  let maximized = false;
  let focused = true;

  const win: OwnScreenWindowLike = {
    base: {
      isDestroyed: () => false,
      isFullScreen: () => fullscreen,
      isMaximized: () => maximized,
      isFocused: () => focused,
      minimize: vi.fn(),
      maximize: vi.fn(),
      unmaximize: vi.fn(),
      close: vi.fn(),
      setBackgroundColor: vi.fn(),
      on(event, listener) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(listener);
      },
      removeListener(event, listener) {
        listeners.get(event)?.delete(listener);
      },
    },
    consoleView: { setBackgroundColor: vi.fn() },
    consoleContents: { isDestroyed: () => false, getZoomFactor: () => 1 },
  };

  return {
    win,
    trigger(event) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener();
    },
    setWindowState(next) {
      if (next.fullscreen !== undefined) fullscreen = next.fullscreen;
      if (next.maximized !== undefined) maximized = next.maximized;
      if (next.focused !== undefined) focused = next.focused;
    },
  };
}

function createFakePowerMonitor(): PowerMonitorLike & { emitResume(): void } {
  const listeners = new Set<() => void>();
  return {
    on(_event, listener) {
      listeners.add(listener);
    },
    removeListener(_event, listener) {
      listeners.delete(listener);
    },
    emitResume() {
      for (const listener of [...listeners]) listener();
    },
  };
}

function collectStrings(value: unknown, pathLabel: string, out: Array<{ readonly path: string; readonly text: string }>): void {
  if (typeof value === "string") {
    out.push({ path: pathLabel, text: value });
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    out.push({ path: pathLabel, text: String(value) });
    return;
  }
  if (value instanceof Uint8Array) {
    out.push({ path: pathLabel, text: Buffer.from(value).toString("utf8") });
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectStrings(value[i], `${pathLabel}[${i}]`, out);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out.push({ path: `${pathLabel}.<key:${key}>`, text: key });
      collectStrings(child, `${pathLabel}.${key}`, out);
    }
  }
}

async function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ readonly origin: string; readonly port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("unexpected address");
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { origin: `http://127.0.0.1:${address.port}`, port: address.port };
}

async function startPinnedHttpsServer(options: {
  readonly onRequest: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
  readonly onUpgrade?: (req: http.IncomingMessage, socket: Duplex) => void;
}): Promise<{ readonly origin: string; readonly port: number }> {
  const server = https.createServer({ cert: CERT_A, key: KEY_A }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      options.onRequest(req, Buffer.concat(chunks).toString("utf8"), res);
    });
  });

  if (options.onUpgrade) {
    server.on("upgrade", (req, socket) => {
      const key = req.headers["sec-websocket-key"];
      if (typeof key !== "string") {
        socket.destroy();
        return;
      }
      const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n"
        + "Upgrade: websocket\r\n"
        + "Connection: Upgrade\r\n"
        + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      options.onUpgrade?.(req, socket);
    });
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("unexpected address");
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { origin: `https://127.0.0.1:${address.port}`, port: address.port };
}

describe("Criterion 6 IPC-entry managed lifecycle refusal and exhaustive document secret scan", () => {
  it("validates shell.managedRun at IPC entry, refuses approved remote targets with 0 manager/network hits, and enforces detached isolation", async () => {
    const dir = makeTempDir();
    const ipc = createFakeIpcMain();
    const logs: string[] = [];
    let clockMs = 100_000;

    const homeServer = await startHttpServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    const homeRestartedServer = await startHttpServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    let remoteHitsAfterPairing = 0;
    let pairedOnce = false;
    let remotePortRef = 0;
    const remoteServer = await startPinnedHttpsServer({
      onRequest(req, _body, res) {
        if (pairedOnce) remoteHitsAfterPairing += 1;
        if (req.url === "/api/v1/join" && req.method === "POST") {
          pairedOnce = true;
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": [
              `fleet_console_pairing_${remotePortRef}=pair-ipc-refusal-01; Path=/; HttpOnly; Secure; SameSite=Strict`,
              `fleet_console_session_${remotePortRef}=sess-ipc-refusal-01; Path=/; HttpOnly; Secure; SameSite=Strict`,
            ],
          });
          res.end(JSON.stringify({ access: "full" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      },
    });
    remotePortRef = remoteServer.port;

    const registry = createConnectionRegistry({
      statePath: path.join(dir, "connections.json"),
      cookiesPath: path.join(dir, "cookies.json"),
      knownHostsPath: path.join(dir, "known-hosts.json"),
      log: (msg) => logs.push(msg),
    });
    registry.registerHome({ origin: homeServer.origin });

    const relay = createConnectionRelay({ registry, log: (msg) => logs.push(msg) });
    cleanups.push(() => relay.dispose());

    let bridge: ReturnType<typeof createScreenBridge> | null = null;
    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage: (sender, ev) => bridge?.emit("connections.socketMessage", ev, { sender: sender as BridgeWebContents }),
      emitClosed: (sender, ev) => bridge?.emit("connections.socketClosed", ev, { sender: sender as BridgeWebContents }),
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => socketRelay.dispose());

    const joinExecutor = createConnectionJoinExecutor({
      registry,
      relay,
      confirmApproval: async () => true,
      onConnectionTeardown: (id) => socketRelay.closeForConnection(id),
      log: (msg) => logs.push(msg),
    });

    const managedHomeState = vi.fn<() => Promise<ManagedProofState>>(async () => ({
      management: "this-desktop",
      lifecycle: "running",
      identityProven: true,
    }));
    let releaseDeferredHomeRun: (() => void) | null = null;
    let deferNextHomeRun = false;
    const managedHomeRun = vi.fn<(action: "start" | "restart") => Promise<string>>(async () => {
      if (deferNextHomeRun) {
        deferNextHomeRun = false;
        await new Promise<void>((resolve) => {
          releaseDeferredHomeRun = resolve;
        });
      }
      return homeRestartedServer.origin;
    });

    let wslIdentityProven = true;
    const managedWslList = vi.fn<() => Promise<readonly ManagedWslTargetSnapshot[]>>(async () => [
      {
        key: "wsl:Ubuntu",
        label: "Ubuntu",
        origin: "http://127.0.0.1:45555",
        state: {
          management: "this-desktop",
          lifecycle: "running",
          identityProven: wslIdentityProven,
        },
      },
    ]);
    const managedWslRun = vi.fn<(key: string, action: "start" | "restart" | "stop") => Promise<string | null>>(
      async () => null,
    );

    const managedLifecycle = createManagedLifecycleBridge({
      registry,
      managedHome: { state: managedHomeState, run: managedHomeRun },
      managedWsl: {
        list: managedWslList,
        run: managedWslRun,
        distros: async () => [],
        inspect: async () => { throw new Error("wsl_unavailable"); },
        add: () => { throw new Error("wsl_unavailable"); },
        checkTools: async () => [],
        takeOver: async () => { throw new Error("wsl_unavailable"); },
        maintenance: async () => { throw new Error("wsl_unavailable"); },
        remove: async () => false,
      },
      emitWake: (ev) => bridge?.emit("connections.wake", ev),
      emitManagedTargetsChanged: (targets) => bridge?.emit("shell.managedTargetsChanged", { targets }),
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => managedLifecycle.dispose());

    const fakeWin = createFakeWindow();
    const firstChromeBundle = createChromeBridgeHandlers({
      resolver: { find: () => null },
      pageEvents: { emitAttachment: () => {} },
      lang: () => "en",
    });
    cleanups.push(() => firstChromeBundle.dispose());
    const controller = createOwnScreenController({
      platform: "darwin",
      appVersion: "0.49.2",
      initialLocale: "en",
      deviceStorage: createDeviceStorage(path.join(dir, "device-storage.json")),
      desktopState: createDesktopState(path.join(dir, "desktop-state.json")),
      openExternal: async () => undefined,
      getWindow: () => fakeWin.win,
      connections: { registry, relay, joinExecutor, socketRelay, managedLifecycle },
      chrome: firstChromeBundle,
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => controller.dispose());

    // Wrap controller handlers in spies so we can prove detached calls invoke 0 main handlers.
    const handlerCallCounts = new Map<string, number>();
    const spiedHandlers = Object.fromEntries(
      Object.entries(controller.handlers).map(([name, fn]) => [
        name,
        (...args: unknown[]) => {
          handlerCallCounts.set(name, (handlerCallCounts.get(name) ?? 0) + 1);
          return (fn as (...a: unknown[]) => unknown)(...args);
        },
      ]),
    ) as typeof controller.handlers;

    bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: () => controller.getBootstrapData(),
      handlers: spiedHandlers,
      now: () => clockMs,
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => bridge?.dispose());

    const mainDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const detachedDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    bridge.attach(mainDoc.contents, { role: "main", windowId: "win-main" });
    bridge.attach(detachedDoc.contents, {
      role: "detached",
      windowId: "win-det-1",
      surface: { connectionId: "home", surfaceId: "surf-1" },
    });

    // Pair and approve a real remote server through the IPC bridge.
    const link = encodeAccessLink({
      endpoint: remoteServer.origin,
      token: "0123456789abcdef0123456789abcdef",
      fingerprint: FP_A,
      label: "Remote Box",
    });
    const addResult = await ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "connections.add", { accessLink: link });
    expect(addResult).toMatchObject({ ok: true });
    const remoteId = (addResult as { ok: true; id: string }).id;
    remoteHitsAfterPairing = 0;

    // 1. IPC-entry validation rejects invalid actions and non-string/invalid targets before reaching any manager.
    const invalidSecret = "INVALID_MANAGED_ARG_SENTINEL_771";
    const invalidManagedRunPayloads: unknown[] = [
      { target: "home", action: "kill" },
      { target: "home", action: invalidSecret },
      { target: "home", action: "" },
      { target: "home", action: 123 },
      { target: "home", action: null },
      { target: 123, action: "restart" },
      { target: null, action: "restart" },
      { target: { id: "home" }, action: "restart" },
      { target: "", action: "restart" },
      { target: "..", action: "restart" },
      { target: "home:1", action: "restart" },
      { target: "a".repeat(65), action: "restart" },
      invalidSecret,
    ];
    for (const badArgs of invalidManagedRunPayloads) {
      clockMs += 5_000; // refill action rate-limit bucket so every probe hits the validator
      await expect(
        ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", badArgs),
      ).rejects.toThrow("bridge_rejected:invalid_args");
    }
    expect(logs.join("\n")).not.toContain(invalidSecret);
    expect(handlerCallCounts.get("shell.managedRun") ?? 0).toBe(0);
    expect(managedHomeState).not.toHaveBeenCalled();
    expect(managedHomeRun).not.toHaveBeenCalled();
    expect(managedWslList).not.toHaveBeenCalled();
    expect(managedWslRun).not.toHaveBeenCalled();

    // 2. (a) Detached browser window sender is refused at IPC entry for shell.managedRun AND all connections.* actions (0 main handler calls!).
    await expect(ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedMaintenance", { target: remoteId, kind: "delegated" })).rejects.toThrow("bridge_rejected:invalid_args");
    await expect(ipc.invokeCall(detachedDoc.contents, detachedDoc.mainFrame, "shell.managedMaintenance", { target: remoteId, kind: "node-only" })).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedMaintenance", { target: remoteId, kind: "migrate-legacy" })).resolves.toEqual({ ok: false, reason: "not_managed" });
    const countsBeforeDetached = new Map(handlerCallCounts);
    const detachedProbes: ReadonlyArray<readonly [string, unknown]> = [
      ["shell.chooseStartupConsole", {}],
      ["shell.managedRun", { target: "home", action: "restart" }],
      ["connections.add", { accessLink: link }],
      ["connections.forget", { id: remoteId }],
      ["connections.rename", { id: remoteId, label: "Hijacked" }],
      ["connections.join", { id: remoteId, cause: "open" }],
      ["connections.setClosed", { id: remoteId, closed: true }],
      ["connections.cancelRelay", { relayId: "req-1" }],
      ["connections.socketOpen", { id: remoteId, kind: "chat", fields: { objectiveId: "obj-1" } }],
      ["connections.socketSend", { socketId: "sock-1", data: "hi" }],
      ["connections.socketSendPresence", { socketId: "sock-1", data: "hi" }],
      ["connections.socketAck", { socketId: "sock-1", bytes: 10 }],
      ["connections.socketClose", { socketId: "sock-1", code: 1000 }],
    ];
    // Confirm every connections.* action in CONNECTIONS_BRIDGE_ACTIONS is probed above.
    expect(detachedProbes.map(([name]) => name).filter(name => name.startsWith("connections.")).sort()).toEqual(
      Object.values(CONNECTIONS_BRIDGE_ACTIONS).map((spec) => spec.name).sort(),
    );
    for (const [actionName, args] of detachedProbes) {
      clockMs += 5_000;
      await expect(
        ipc.invokeCall(detachedDoc.contents, detachedDoc.mainFrame, actionName, args),
      ).rejects.toThrow("bridge_rejected:unauthorized_frame");
    }
    expect(handlerCallCounts).toEqual(countsBeforeDetached);

    // IPC-entry also rejects `connections.setClosed({ closed: false })` from main.
    await expect(
      ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "connections.setClosed", { id: remoteId, closed: false }),
    ).rejects.toThrow("bridge_rejected:invalid_args");

    // 3. Approved remote server is NOT managed -> IPC entry reaches main adjudication, refuses with 0 manager calls & 0 remote HTTP hits.
    for (const action of ["start", "restart", "stop"] as const) {
      clockMs += 5_000;
      await expect(
        ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", { target: remoteId, action }),
      ).resolves.toEqual({ ok: false, reason: "not_managed" });
    }
    clockMs += 5_000;
    await expect(
      ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", { target: "unknown-99", action: "restart" }),
    ).resolves.toEqual({ ok: false, reason: "not_managed" });

    expect(managedHomeState).not.toHaveBeenCalled();
    expect(managedHomeRun).not.toHaveBeenCalled();
    expect(managedWslList).not.toHaveBeenCalled();
    expect(managedWslRun).not.toHaveBeenCalled();
    expect(remoteHitsAfterPairing).toBe(0);

    // 4. (c) In-flight managedRun for the same target does NOT overlap: second call immediately returns { ok: false, reason: "busy" }.
    clockMs += 5_000;
    await expect(
      ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", { target: "home", action: "stop" }),
    ).resolves.toEqual({ ok: false, reason: "action_not_allowed" });
    expect(managedHomeRun).not.toHaveBeenCalled();

    deferNextHomeRun = true;
    clockMs += 5_000;
    const firstRestartPromise = ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", {
      target: "home",
      action: "restart",
    });
    await vi.waitFor(() => {
      expect(releaseDeferredHomeRun).not.toBeNull();
    });
    // Concurrent call for the same target while first is in-flight is rejected cleanly with "busy" (0 extra run calls).
    const concurrentRestart = await ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", {
      target: "home",
      action: "restart",
    });
    expect(concurrentRestart).toEqual({ ok: false, reason: "busy" });
    expect(managedHomeRun).toHaveBeenCalledTimes(1);

    releaseDeferredHomeRun!();
    releaseDeferredHomeRun = null;
    await expect(firstRestartPromise).resolves.toEqual({ ok: true });
    expect(managedHomeRun).toHaveBeenCalledTimes(1);
    expect(managedHomeRun).toHaveBeenCalledWith("restart");
    expect(registry.get("home")?.origin).toBe(homeRestartedServer.origin);
    expect(mainDoc.sent.some((m) => m.topic === "connections.wake")).toBe(true);
    expect(detachedDoc.sent).toEqual([]);

    // 5. Managed WSL target obeys live proof state from IPC entry.
    await managedLifecycle.syncManagedWsl();
    const wslId = registry.findByManagedKey("wsl:Ubuntu")?.id;
    expect(wslId).toBeTruthy();

    clockMs += 5_000;
    await expect(
      ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", { target: wslId!, action: "stop" }),
    ).resolves.toEqual({ ok: true });
    expect(managedWslRun).toHaveBeenCalledTimes(1);

    wslIdentityProven = false;
    clockMs += 5_000;
    await expect(
      ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.managedRun", { target: wslId!, action: "stop" }),
    ).resolves.toEqual({ ok: false, reason: "action_not_allowed" });
    expect(managedWslRun).toHaveBeenCalledTimes(1);
  });

  it("scans bootstrap, EVERY declared bridge action response, EVERY declared push topic, and relay HTTP/SSE responses for zero leaked secrets", async () => {
    // Pin the exact audited catalogs from DESKTOP_BRIDGE_DOMAINS & DESKTOP_BRIDGE_EVENTS so adding ANY
    // future domain, action, or push topic breaks this test until audited here.
    expect(Object.keys(DESKTOP_BRIDGE_DOMAINS).sort()).toEqual([
      "chrome",
      "companion",
      "connections",
      "pages",
      "popups",
      "shell",
      "streamSender",
      "updates",
    ]);
    const declaredActionsFromDomains = Object.values(DESKTOP_BRIDGE_DOMAINS)
      .flatMap((catalog) => Object.values(catalog).map((spec) => spec.name))
      .sort();
    expect(declaredActionsFromDomains).toEqual(DESKTOP_BRIDGE_ACTION_LIST.map((spec) => spec.name).sort());
    expect(Object.keys(DESKTOP_BRIDGE_EVENTS).sort()).toEqual([
      "chrome.presenceEvent",
      "chrome.snapshot",
      "companion.appearanceInvalidated",
      "companion.chatTargetChanged",
      "companion.displayChanged",
      "companion.flowClosed",
      "companion.focusCommodore",
      "companion.localeChanged",
      "companion.pointerChanged",
      "companion.positionReset",
      "companion.powerPaused",
      "companion.preferencesChanged",
      "companion.stateChanged",
      "companion.summonRequested",
      "companion.themeChanged",
      "connections.changed",
      "connections.externalAdd",
      "connections.socketClosed",
      "connections.socketMessage",
      "connections.wake",
      "pages.attachment",
      "pages.presentationChanged",
      "pages.viewportChanged",
      "shell.insetsChanged",
      "shell.managedDetailsChanged",
      "shell.managedSshJobsChanged",
      "shell.managedTargetsChanged",
      "shell.openBrowserHandoff",
      "shell.storagePrefixRemoved",
      "shell.titleBarCutoutsChanged",
      "shell.windowStateChanged",
      "streamSender.command",
      "streamSender.frame",
      "updates.stateChanged",
    ]);
    expect(declaredActionsFromDomains).toEqual([
      "chrome.annotateInspect",
      "chrome.answerPageDialog",
      "chrome.answerPasswordPrompt",
      "chrome.answerPermission",
      "chrome.answerSelectPopup",
      "chrome.cancelFileChooser",
      "chrome.captureScreenshot",
      "chrome.clearProfile",
      "chrome.closeTab",
      "chrome.deliverAttachment",
      "chrome.importChromeProfile",
      "chrome.listImportSources",
      "chrome.navigate",
      "chrome.newTab",
      "chrome.openExternal",
      "chrome.openFileChooser",
      "chrome.openRemoteFrames",
      "chrome.pickPassword",
      "chrome.remoteStreamControl",
      "chrome.requestHide",
      "chrome.selectSpace",
      "chrome.selectTab",
      "chrome.sendPresence",
      "chrome.sendRemoteInput",
      "chrome.sendViewportPanInput",
      "chrome.setControl",
      "chrome.setDefaultProfile",
      "chrome.setDraft",
      "chrome.setPasswordRevealRect",
      "chrome.setPresenceActive",
      "chrome.setProfile",
      "chrome.setStripPrefs",
      "chrome.setSuggestEnabled",
      "chrome.setTabAlias",
      "chrome.setViewerQuality",
      "chrome.setViewport",
      "chrome.setViewportPan",
      "chrome.suggest",
      "companion.chatHop",
      "companion.chatReady",
      "companion.closeFlow",
      "companion.displayDrawn",
      "companion.dragToDisplay",
      "companion.enlargeChat",
      "companion.enter",
      "companion.getState",
      "companion.moveChat",
      "companion.openChat",
      "companion.openExternal",
      "companion.openFlow",
      "companion.openMainWindow",
      "companion.pickImages",
      "companion.pointerPressed",
      "companion.reportAnchor",
      "companion.reportFlowOpen",
      "companion.resetPosition",
      "companion.resizeChat",
      "companion.savePosition",
      "companion.selectDisplay",
      "companion.setDeck",
      "companion.setEnabled",
      "companion.setPointerPassthrough",
      "companion.setPreferences",
      "companion.setQuickSize",
      "companion.setShortcut",
      "companion.setSnoozed",
      "companion.setWorldVisible",
      "companion.stood",
      "companion.summonChat",
      "companion.talk",
      "companion.wordsShown",
      "connections.add",
      "connections.cancelRelay",
      "connections.forget",
      "connections.join",
      "connections.rename",
      "connections.setClosed",
      "connections.socketAck",
      "connections.socketClose",
      "connections.socketOpen",
      "connections.socketSend",
      "connections.socketSendPresence",
      "pages.attachmentResult",
      "pages.closeWindow",
      "pages.openWindow",
      "pages.selectSpace",
      "pages.setBounds",
      "pages.setForwardedShortcuts",
      "popups.completeToastMouse",
      "popups.setSlots",
      "popups.setState",
      "shell.chooseStartupConsole",
      "shell.managedCheckTools",
      "shell.managedClearCapture",
      "shell.managedGetDetails",
      "shell.managedMaintenance",
      "shell.managedOpenLogsFolder",
      "shell.managedPrepareCapture",
      "shell.managedRemove",
      "shell.managedRequestPermission",
      "shell.managedRun",
      "shell.managedSetAutostart",
      "shell.managedSshConnect",
      "shell.managedSshDismiss",
      "shell.managedSshList",
      "shell.managedSshTrust",
      "shell.managedTakeOver",
      "shell.managedUninstall",
      "shell.managedWslAdd",
      "shell.managedWslInspect",
      "shell.managedWslList",
      "shell.openExternal",
      "shell.openLocalPath",
      "shell.setAppearance",
      "shell.setLocale",
      "shell.signalReady",
      "shell.storageSet",
      "shell.titleBarSetBackdropTransparent",
      "shell.titleBarSetBand",
      "shell.windowClose",
      "shell.windowMinimize",
      "shell.windowToggleMaximize",
      "streamSender.ackFrame",
      "streamSender.reportCapabilities",
      "streamSender.reportTargetEvent",
      "streamSender.sendPacket",
      "streamSender.syncComputerTargets",
      "updates.check",
      "updates.download",
      "updates.install",
    ]);

    const dir = makeTempDir();
    const screenDistDir = path.join(dir, "screen-dist");
    fs.mkdirSync(screenDistDir, { recursive: true });
    fs.writeFileSync(path.join(screenDistDir, "index.html"), "<!doctype html><title>ok</title>", "utf8");

    const ipc = createFakeIpcMain();
    const logs: string[] = [];
    let clockMs = 500_000;

    // Distinct high-entropy sentinels covering every forbidden secret class.
    const PAIRING_COOKIE_SECRET = "pair-sentinel-cookie-9f4c2a1b";
    const SESSION_COOKIE_SECRET = "sess-sentinel-cookie-7e3d8b4a";
    const WS_TICKET_SECRET = "ws-ticket-sentinel-5a6b7c8d";
    const LOCK_TOKEN_SECRET = "lock-token-sentinel-2d4f6a8c";
    const PASSWORD_PLAINTEXT_SECRET = "VaultPlaintext!Sentinel#8821";
    const GRANT_TOKEN_SECRET = "abcdef0123456789abcdef0123456789";
    const FAIL_GRANT_TOKEN = "fedcba9876543210fedcba9876543210";

    let remoteServerRef: { readonly origin: string; readonly port: number } | null = null;
    let homeHttpHits = 0;
    let remoteHttpHits = 0;
    const homeServer = await startHttpServer((req, res) => {
      homeHttpHits += 1;
      if (req.url === "/api/v1/contract") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": `fleet_session=${SESSION_COOKIE_SECRET}; Path=/; HttpOnly`,
          "X-Fleet-Relay-Error": "spoofed-by-upstream",
        });
        res.end(JSON.stringify({ contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR }, server: { id: "srv-home", version: "1.0.0" }, capabilities: [] }));
        return;
      }
      if (req.url === "/api/v1/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Set-Cookie": `fleet_session=${SESSION_COOKIE_SECRET}; Path=/; HttpOnly`,
        });
        res.write("event: ping\ndata: ok\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    const remoteServer = await startPinnedHttpsServer({
      onRequest(req, body, res) {
        remoteHttpHits += 1;
        const port = remoteServerRef?.port ?? 0;
        if (req.url === "/api/v1/join" && req.method === "POST") {
          const parsed = JSON.parse(body || "{}") as { token?: string };
          if (parsed.token === FAIL_GRANT_TOKEN) {
            // Hostile remote echoes secrets & internal details inside a 409 error payload.
            res.writeHead(409, {
              "Content-Type": "application/json",
              "Set-Cookie": `fleet_console_pairing_${port}=${PAIRING_COOKIE_SECRET}; Path=/; HttpOnly; Secure`,
            });
            res.end(JSON.stringify({
              error: `raw_err ${remoteServerRef?.origin ?? ""} ${LOCK_TOKEN_SECRET} ${PASSWORD_PLAINTEXT_SECRET} ${FP_A}`,
            }));
            return;
          }
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": [
              `fleet_console_pairing_${port}=${PAIRING_COOKIE_SECRET}; Path=/; HttpOnly; Secure; SameSite=Strict`,
              `fleet_console_session_${port}=${SESSION_COOKIE_SECRET}; Path=/; HttpOnly; Secure; SameSite=Strict`,
            ],
          });
          res.end(JSON.stringify({ access: "full" }));
          return;
        }
        if (req.url === "/api/v1/agent/ticket" && req.method === "POST") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": `fleet_console_session_${port}=${SESSION_COOKIE_SECRET}; Path=/; HttpOnly; Secure; SameSite=Strict`,
          });
          res.end(JSON.stringify({
            ticket: WS_TICKET_SECRET,
            ttlMs: 30_000,
            role: "control",
          }));
          return;
        }
        if (req.url === "/api/v1/contract") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": `fleet_console_session_${port}=${SESSION_COOKIE_SECRET}; Path=/; HttpOnly; Secure`,
            "X-Fleet-Relay-Error": "spoofed-remote",
          });
          res.end(JSON.stringify({ contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR }, server: { id: "srv-remote", version: "1.0.0" }, capabilities: [] }));
          return;
        }
        res.writeHead(404);
        res.end();
      },
      onUpgrade(_req, socket) {
        // Send one normal text message, then echo close frame when client initiates close.
        socket.write(encodeServerWsFrame(0x1, Buffer.from("chat-ready", "utf8")));
        socket.on("data", (chunk: Buffer) => {
          if (chunk.length > 0 && (chunk[0]! & 0x0f) === 0x8) {
            socket.end(encodeServerWsFrame(0x8, Buffer.alloc(0)));
          }
        });
      },
    });
    remoteServerRef = remoteServer;

    const registry = createConnectionRegistry({
      statePath: path.join(dir, "connections.json"),
      cookiesPath: path.join(dir, "cookies.json"),
      knownHostsPath: path.join(dir, "known-hosts.json"),
      log: (msg) => logs.push(msg),
    });

    const relay = createConnectionRelay({ registry, log: (msg) => logs.push(msg) });
    cleanups.push(() => relay.dispose());

    const screenProtocol = createDesktopAppProtocolHandler({
      screenDistDir,
      relayHandler: relay.handler,
      log: (msg) => logs.push(msg),
    });
    const detachedProtocol = createDetachedWindowAppProtocolHandler({
      screenDistDir,
      log: (msg) => logs.push(msg),
    });

    let bridge: ReturnType<typeof createScreenBridge> | null = null;
    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage: (sender, ev) => bridge?.emit("connections.socketMessage", ev, { sender: sender as BridgeWebContents }),
      emitClosed: (sender, ev) => bridge?.emit("connections.socketClosed", ev, { sender: sender as BridgeWebContents }),
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => socketRelay.dispose());

    // Use maxBytes=100000 so numeric substrings ("10000", "00000") can never collide with OS ephemeral ports.
    const deviceStorage = createDeviceStorage(path.join(dir, "device-storage.json"), { maxBytes: 100_000 });
    const joinExecutor = createConnectionJoinExecutor({
      registry,
      relay,
      confirmApproval: async () => true,
      onConnectionTeardown: (id) => socketRelay.closeForConnection(id),
      onRemoveStoragePrefix: (prefix) => {
        deviceStorage.removePrefix(prefix);
        bridge?.emit("shell.storagePrefixRemoved", { prefix });
      },
      log: (msg) => logs.push(msg),
    });

    const powerMonitor = createFakePowerMonitor();
    let failHomeRunWithSecrets = false;
    // A server over SSH: its tunnel origin and token belong to the relay, never to details, jobs or lists.
    const sshPort: ManagedSshPort = {
      has: (key) => key === "server-1",
      list: async () => [{ key: "server-1", label: "build-box", origin: homeServer.origin, version: "1.0.0", path: "ssh", localKey: LOCK_TOKEN_SECRET,
        ssh: { link: null, connected: true, autostart: true }, state: { management: "this-desktop", lifecycle: "running", identityProven: true } }],
      candidates: () => [{ address: "gpu-lab", detail: null }],
      jobs: () => [{ address: "build-box", step: "tunnel", startedAt: 1, stepStartedAt: 1, result: { ok: true, key: "server-1", autostart: true, claudeMissing: false } }],
      connect: () => undefined, trust: async () => undefined, dismiss: () => undefined, remove: async () => false,
      run: async () => null, takeOver: async () => undefined, maintenance: async () => undefined,
      setAutostart: async () => { throw new Error(`ssh failed token=${LOCK_TOKEN_SECRET}`); },
      uninstall: async () => { throw new Error(`ssh failed at ${homeServer.origin}`); },
    };
    const managedLifecycle = createManagedLifecycleBridge({
      registry,
      managedHome: {
        state: async () => ({ management: "this-desktop", lifecycle: "running", identityProven: true }),
        run: async () => {
          if (failHomeRunWithSecrets) {
            throw new Error(
              `supervisor crash at ${homeServer.origin} token=${LOCK_TOKEN_SECRET} pass=${PASSWORD_PLAINTEXT_SECRET}`,
            );
          }
          return homeServer.origin;
        },
      },
      managedWsl: joinManagedPorts(null, sshPort),
      managedSsh: sshPort,
      powerMonitor,
      emitWake: (ev) => bridge?.emit("connections.wake", ev),
      emitManagedTargetsChanged: (targets) => bridge?.emit("shell.managedTargetsChanged", { targets }),
      emitManagedDetailsChanged: (ev) => bridge?.emit("shell.managedDetailsChanged", ev),
      requestPermission: () => true,
      openLogsFolder: async () => undefined,
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => managedLifecycle.dispose());

    const fakeWin = createFakeWindow();
    const sc6PopupPools = createPopupLayerPoolRegistry<never>();
    let sc6Chrome: ReturnType<typeof createOwnScreenChromeController> | null = null;
    const sc6PageSlots = createPageSlotController<never>({
      popupPools: sc6PopupPools,
      createDetachedWindow: fakeBrowserWindow,
      events: {
        emitViewportChanged: (viewport) => bridge?.emit("pages.viewportChanged", viewport),
        emitPresentationChanged: (entry) => bridge?.emit("pages.presentationChanged", entry),
        emitAttachment: (payload) => bridge?.emit("pages.attachment", payload),
      },
      onSurfaceChanged: (surface) => {
        sc6Chrome?.syncSurfacePresentation(surface);
      },
      onAttachmentResult: (input) => {
        sc6Chrome?.handleAttachmentResult(input);
      },
    });
    cleanups.push(() => sc6PageSlots.dispose());
    sc6Chrome = createOwnScreenChromeController({
      platform: "darwin",
      lang: () => "en",
      pageSlots: sc6PageSlots,
      getConnectionInfo: (connectionId) => {
        const rec = registry.get(connectionId);
        if (!rec) return null;
        return {
          connectionId: rec.id,
          managed: rec.managedKey !== null,
          origin: rec.origin,
          serverIdentity: {
            origin: rec.origin,
            host: rec.hostname,
            port: rec.port,
            fingerprint: rec.fingerprint,
            displayLabel: rec.label,
          },
        };
      },
      fetchManagedConsole: async (_connectionId, contractPath) => {
        if (contractPath.includes("/screenshot")) {
          return new Response(
            JSON.stringify({ pngBase64: "iVBORw0KGgo=", width: 100, height: 80 }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (contractPath.includes("/history")) {
          return new Response(
            JSON.stringify({ items: [{ url: "https://example.com/docs", title: "Docs" }] }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (contractPath.includes("/import")) {
          return new Response(
            JSON.stringify({ sources: [], imported: { cookies: 0 } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (contractPath.includes("/inspect")) {
          return new Response(
            JSON.stringify({ element: { tag: "button", text: "Go" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        // Include hostile secrets in an error body for clear-profile to prove sanitizer strips them before chrome.snapshot.
        if (contractPath.includes("/clear-profile")) {
          return new Response(
            JSON.stringify({
              error: "browser_request_failed",
              message: `failed at ${homeServer.origin} fp=${FP_A} token=${LOCK_TOKEN_SECRET} pass=${PASSWORD_PLAINTEXT_SECRET}`,
            }),
            { status: 500, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      createRemoteFetch: () => (async () => new Response(null, { status: 404 })) as typeof fetch,
      getWindowMetrics: () => ({ zoom: 1, cutouts: null }),
      emitAttachment: (payload) => {
        bridge?.emit("pages.attachment", payload);
        queueMicrotask(() => {
          sc6Chrome?.handleAttachmentResult({ requestId: payload.requestId, accepted: true });
        });
      },
      openExternal: () => {},
      runLocalPasswordAction: async () => {},
      setPasswordReveal: () => {},
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => sc6Chrome?.dispose());

    const controller = createOwnScreenController({
      platform: "darwin",
      appVersion: "0.49.2",
      initialLocale: "en",
      deviceStorage,
      desktopState: createDesktopState(path.join(dir, "desktop-state.json")),
      openExternal: async () => undefined,
      getWindow: () => fakeWin.win,
      connections: { registry, relay, joinExecutor, socketRelay, managedLifecycle },
      pages: sc6PageSlots,
      chrome: sc6Chrome,
      updates: {
        state: () => ({ phase: "idle" }),
        check: () => undefined,
        download: () => undefined,
        install: () => undefined,
      },
      updatesEnabled: true,
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => controller.dispose());

    bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: (role) => {
        if (role === "companion-overlay") return controller.getCompanionOverlayBootstrapData();
        if (role === "companion-chat") return controller.getCompanionChatBootstrapData();
        return controller.getBootstrapData();
      },
      handlers: controller.handlers,
      now: () => clockMs,
      log: (msg) => logs.push(msg),
    });
    cleanups.push(() => bridge?.dispose());

    const unsubRegistry = registry.subscribe(() => {
      bridge?.emit("connections.changed", {
        all: toBridgeConnectionRecords(registry.listProjections()),
        homeId: registry.homeId(),
      });
    });
    cleanups.push(unsubRegistry);

    const externalAdd = createExternalAccessLinkCoordinator({
      joinExecutor,
      emitExternalAdd: (result) => bridge?.emit("connections.externalAdd", result),
      log: (msg) => logs.push(msg),
    });

    const mainDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const detachedBrowserDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    const companionOverlayDoc = createFakeWebContents(DESKTOP_COMPANION_OVERLAY_URL);
    const companionChatDoc = createFakeWebContents(DESKTOP_COMPANION_CHAT_URL);
    bridge.attach(mainDoc.contents, { role: "main", windowId: "win-main" });
    bridge.attach(detachedBrowserDoc.contents, {
      role: "detached",
      windowId: "detached-1",
      surface: { connectionId: "home", surfaceId: "global" },
    });
    bridge.attach(companionOverlayDoc.contents, { role: "companion-overlay", windowId: "companion-overlay" });
    bridge.attach(companionChatDoc.contents, { role: "companion-chat", windowId: "companion-chat" });
    const detachSc6Chrome = sc6Chrome.attachDetachedWindow("detached-1", { connectionId: "home", surfaceId: "global" }, (_topic, snapshot) => {
      bridge?.emit("chrome.snapshot", snapshot, { windowId: "detached-1", surface: snapshot.surface });
    });
    cleanups.push(detachSc6Chrome);
    const unbindWindow = controller.bindWindow(fakeWin.win, bridge);
    cleanups.push(unbindWindow);
    externalAdd.markDocumentReady();

    // Register home via managedLifecycle (triggers connections.changed + shell.managedTargetsChanged + connections.wake).
    managedLifecycle.notifyHomeRecovered(homeServer.origin, "self-recovery");

    const documentBoundSamples: Array<{ readonly label: string; readonly value: unknown }> = [];
    const exercisedActions = new Set<string>();

    const callAction = async (action: string, args: unknown): Promise<unknown> => {
      clockMs += 5_000;
      exercisedActions.add(action);
      const doc = action.startsWith("chrome.") || action === "pages.setBounds" ? detachedBrowserDoc : mainDoc;
      const result = await ipc.invokeCall(doc.contents, doc.mainFrame, action, args);
      documentBoundSamples.push({ label: `action:${action}`, value: result });
      return result;
    };

    // Capture bootstrap before pairing.
    documentBoundSamples.push({
      label: "bootstrap:initial",
      value: ipc.sendSyncBootstrap(mainDoc.contents, mainDoc.mainFrame),
    });
    documentBoundSamples.push({
      label: "bootstrap:companion-overlay",
      value: ipc.sendSyncBootstrap(companionOverlayDoc.contents, companionOverlayDoc.mainFrame),
    });
    documentBoundSamples.push({
      label: "bootstrap:companion-chat",
      value: ipc.sendSyncBootstrap(companionChatDoc.contents, companionChatDoc.mainFrame),
    });

    // Exercise ALL shell.* and updates.* actions.
    await callAction("shell.signalReady", {});
    await callAction("shell.setLocale", { locale: "ko" });
    await callAction("shell.setAppearance", { scheme: "dark", background: "#121212", foreground: "#f0f1f2" });
    await callAction("shell.storageSet", { entries: [{ key: "c:home:theme", value: "dark" }] });
    await callAction("shell.openLocalPath", { path: "unsupported" });
    await callAction("shell.openExternal", { url: "https://example.com/docs" });
    await callAction("shell.windowMinimize", {});
    await callAction("shell.windowToggleMaximize", {});
    await callAction("shell.windowClose", {});
    await callAction("shell.titleBarSetBand", { height: 48 });
    await callAction("shell.titleBarSetBackdropTransparent", { transparent: true });
    await callAction("shell.managedRun", { target: "home", action: "restart" });
    await callAction("shell.managedGetDetails", { target: "home" });
    await callAction("shell.managedCheckTools", { target: "home" });
    await callAction("shell.managedRequestPermission", { target: "home", kind: "screen-recording" });
    await callAction("shell.managedPrepareCapture", { target: "home", windowId: "win-1" });
    await callAction("shell.managedClearCapture", {});
    await callAction("shell.chooseStartupConsole", {});
    await callAction("shell.managedWslList", {});
    await callAction("shell.managedWslInspect", { distro: "Ubuntu" });
    await callAction("shell.managedWslAdd", { distro: "Ubuntu" });
    await callAction("shell.managedTakeOver", { target: "home" });
    await callAction("shell.managedMaintenance", { target: "home", kind: "node-only" });
    await callAction("shell.managedRemove", { target: "home" });
    await callAction("shell.managedOpenLogsFolder", { target: "home" });
    await managedLifecycle.syncManagedWsl();
    await callAction("shell.managedSshList", {});
    await callAction("shell.managedSshConnect", { address: "build-box" });
    await callAction("shell.managedSshTrust", { address: "build-box", fingerprint: `SHA256:${"a".repeat(43)}` });
    await callAction("shell.managedSshDismiss", { address: "build-box" });
    await callAction("shell.managedGetDetails", { target: "ssh-server-1" });
    await callAction("shell.managedSetAutostart", { target: "ssh-server-1", on: false });
    await callAction("shell.managedUninstall", { target: "ssh-server-1" });
    expect(registry.snapshotRequestCredentials("ssh-server-1")?.localKey).toBe(LOCK_TOKEN_SECRET);
    bridge.emit("shell.managedSshJobsChanged", { jobs: managedLifecycle.sshJobs() });
    await callAction("updates.check", {});
    await callAction("updates.download", {});
    await callAction("updates.install", {});
    bridge.emit("updates.stateChanged", { phase: "available", version: "0.50.0" });

    // Also test shell.managedRun error sanitization when supervisor throws secrets.
    failHomeRunWithSecrets = true;
    const failedManaged = await callAction("shell.managedRun", { target: "home", action: "restart" });
    expect(failedManaged).toEqual({ ok: false, reason: "managed_run_failed" });
    failHomeRunWithSecrets = false;

    // Exercise connections.add (hostile error + real success) and externalAdd push.
    const failingLink = encodeAccessLink({
      endpoint: remoteServer.origin,
      token: FAIL_GRANT_TOKEN,
      fingerprint: FP_A,
      label: "Hostile",
    });
    const failAdd = await callAction("connections.add", { accessLink: failingLink });
    expect(failAdd).toEqual({ ok: false, reason: "unreachable" });

    const validLink = encodeAccessLink({
      endpoint: remoteServer.origin,
      token: GRANT_TOKEN_SECRET,
      fingerprint: FP_A,
      label: "Studio",
    });
    const okAdd = await callAction("connections.add", { accessLink: validLink });
    expect(okAdd).toMatchObject({ ok: true });
    const remoteId = (okAdd as { ok: true; id: string }).id;

    // Trigger connections.externalAdd via OS link coordinator (re-pair same server).
    externalAdd.enqueue(validLink);
    await vi.waitFor(() => {
      expect(mainDoc.sent.some((m) => m.topic === "connections.externalAdd")).toBe(true);
    });

    // Capture bootstrap after pairing remote (must contain opaque remoteId, 0 secrets).
    const postPairBootstrap = ipc.sendSyncBootstrap(mainDoc.contents, mainDoc.mainFrame);
    documentBoundSamples.push({ label: "bootstrap:post-pair", value: postPairBootstrap });

    // Exercise remaining connections.* actions: join, rename, cancelRelay, socketOpen/Send/Ack/Close, setClosed, forget.
    const joinRes = await callAction("connections.join", { id: remoteId, cause: "open" });
    expect(joinRes).toEqual({ kind: "joined", access: "full" });
    await callAction("connections.rename", { id: remoteId, label: "Studio Renamed" });
    await callAction("connections.cancelRelay", { relayId: "req-noop-1" });

    const sockOpen = await callAction("connections.socketOpen", {
      id: remoteId,
      kind: "chat",
      fields: { objectiveId: "obj-1" },
    });
    expect(sockOpen).toMatchObject({ ok: true, grant: { role: "control" } });
    const socketId = (sockOpen as { ok: true; socketId: string; grant: Record<string, unknown> }).socketId;
    expect("ticket" in (sockOpen as { grant: Record<string, unknown> }).grant).toBe(false);
    expect("ttlMs" in (sockOpen as { grant: Record<string, unknown> }).grant).toBe(false);

    // Wait for real WS message push (`connections.socketMessage`).
    await vi.waitFor(() => {
      expect(mainDoc.sent.some((m) => m.topic === "connections.socketMessage")).toBe(true);
    });
    await callAction("connections.socketSend", { socketId, data: "echo hi\n" });
    // The Companion document cannot use the main window's live chat socket for presence.
    exercisedActions.add("connections.socketSendPresence");
    const presenceResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "connections.socketSendPresence",
      { socketId, data: JSON.stringify({ event: "presence:activity", data: { v: 1, seq: 1, surface: "companion", target: null, mode: "idle" } }) },
    );
    expect(presenceResult).toEqual({ ok: false });
    documentBoundSamples.push({ label: "action:connections.socketSendPresence", value: presenceResult });
    // The Companion chat only listens to one goal's conversation. The overlay and wider requests stay refused.
    const openAs = (doc: typeof companionChatDoc, fields: Record<string, string>) => {
      clockMs += 5_000;
      return ipc.invokeCall(doc.contents, doc.mainFrame, "connections.socketOpen", { id: remoteId, kind: "chat", fields });
    };
    const listening = await openAs(companionChatDoc, { objectiveId: "obj-1" }) as { ok: boolean; socketId: string };
    expect(listening.ok).toBe(true);
    await expect(ipc.invokeCall(companionChatDoc.contents, companionChatDoc.mainFrame, "connections.socketSend", { socketId: listening.socketId, data: "hi" }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await ipc.invokeCall(companionChatDoc.contents, companionChatDoc.mainFrame, "connections.socketClose", { socketId: listening.socketId, code: 1000 });
    await expect(openAs(companionChatDoc, { objectiveId: "obj-1", channel: "pty" })).rejects.toThrow("bridge_rejected:invalid_args");
    expect(await openAs(companionOverlayDoc, { objectiveId: "obj-1" })).toEqual({ ok: false, kind: "refused", code: "forbidden" });
    await callAction("connections.socketAck", { socketId, bytes: 14 });
    await callAction("connections.socketClose", { socketId, code: 1000, reason: "done" });
    await vi.waitFor(() => {
      expect(mainDoc.sent.some((m) => m.topic === "connections.socketClosed")).toBe(true);
    });

    // Exercise pages.*, popups.*, and ALL 34 chrome.* actions + chrome.snapshot push (carrying hostile secrets) for 100% coverage & zero-secret scan.
    const homeSurface = { connectionId: "home", surfaceId: "global" };
    await callAction("pages.openWindow", homeSurface);
    sc6Chrome.applyManagedSurface(
      homeSurface,
      { id: "surf-home-1", browserId: "global", mode: "window" },
      {
        browserId: "global",
        driving: false,
        available: true,
        reason: null,
        profile: null,
        defaultProfile: null,
        activeTabId: "tab-1",
        tabs: [
          {
            id: "tab-1",
            spaceId: "default",
            url: "https://example.com/login",
            title: "Login",
            loading: false,
            canGoBack: false,
            canGoForward: false,
            favicon: null,
            dialog: { id: "dlg-1", type: "alert", message: "Hello", origin: "https://example.com" },
          },
        ],
        spaces: [
          {
            id: "default",
            kind: "default",
            label: "Default",
            driving: false,
            agentTabIds: [],
            viewportPreset: "responsive",
            control: "user",
            attention: null,
            pointer: null,
          },
        ],
        viewport: { preset: "responsive", width: 560, height: 748, setBy: null },
      },
      homeServer.origin,
    );
    sc6Chrome.updateManagedPasswordPrompt(homeSurface, {
      kind: "save-prompt",
      viewId: "tab-1",
      origin: "https://example.com",
      username: "alice@example.com",
      password: PASSWORD_PLAINTEXT_SECRET,
      mode: "save",
    });

    await callAction("chrome.navigate", { surface: homeSurface, url: "https://example.com/docs" });
    await callAction("chrome.newTab", { surface: homeSurface, spaceId: "default" });
    await callAction("chrome.selectTab", { surface: homeSurface, tabId: "tab-1" });
    await callAction("chrome.setTabAlias", { surface: homeSurface, tabId: "tab-1", alias: "Docs" });
    await callAction("chrome.closeTab", { surface: homeSurface, tabId: "tab-1" });
    await callAction("chrome.selectSpace", { surface: homeSurface, spaceId: "default" });
    await callAction("chrome.setStripPrefs", { surface: homeSurface, pinned: true, orientation: "vertical", autoExpand: true });
    await callAction("chrome.openExternal", { surface: homeSurface });
    await callAction("chrome.setDraft", { surface: homeSurface, value: "example" });
    await callAction("chrome.suggest", { surface: homeSurface, query: "ex" });
    await callAction("chrome.setSuggestEnabled", { surface: homeSurface, enabled: true });
    await callAction("chrome.captureScreenshot", { surface: homeSurface });
    await callAction("chrome.annotateInspect", { surface: homeSurface, x: 10, y: 12 });
    await callAction("chrome.deliverAttachment", { surface: homeSurface, kind: "screenshot", pngBase64: "iVBORw0KGgo=" });
    await callAction("chrome.setViewport", { surface: homeSurface, preset: "mobile" });
    await callAction("chrome.setViewportPan", { surface: homeSurface, x: 0, y: 120 });
    await callAction("chrome.sendViewportPanInput", { surface: homeSurface, type: "down", x: 187, y: 772, button: 0, clickCount: 1 });
    await callAction("chrome.setViewerQuality", { surface: homeSurface, quality: "high" });
    await callAction("chrome.setProfile", { surface: homeSurface, profile: "default" });
    await callAction("chrome.setDefaultProfile", { surface: homeSurface, profile: null });
    await callAction("chrome.listImportSources", { surface: homeSurface });
    await callAction("chrome.importChromeProfile", { surface: homeSurface, profileId: "Profile 1" });
    await callAction("chrome.clearProfile", { surface: homeSurface });
    await callAction("chrome.answerPageDialog", { surface: homeSurface, tabId: "tab-1", dialogId: "dlg-1", accept: true });
    await callAction("chrome.setControl", { surface: homeSurface, control: "take" });
    await callAction("chrome.sendRemoteInput", { surface: homeSurface, tabId: "tab-1", seq: 1, events: [{ kind: "mouse", type: "wheel", x: 10, y: 10, deltaX: 0, deltaY: 12 }] });
    await callAction("chrome.answerSelectPopup", { surface: homeSurface, popupId: "sel-1", tabId: "tab-1", choice: "cancel" });
    await callAction("chrome.answerPermission", { surface: homeSurface, promptId: "perm-1", tabId: "tab-1", allow: false });
    await callAction("chrome.openFileChooser", { surface: homeSurface, chooserId: "fc-1", tabId: "tab-1", multiple: false });
    await callAction("chrome.cancelFileChooser", { surface: homeSurface, chooserId: "fc-1", tabId: "tab-1" });
    await callAction("chrome.pickPassword", { surface: homeSurface, username: "alice@example.com", origin: "https://example.com" });
    await callAction("chrome.answerPasswordPrompt", { surface: homeSurface, decision: "dismiss" });
    await callAction("chrome.setPasswordRevealRect", { surface: homeSurface, promptId: "pw-prompt-1", rect: { x: 20, y: 40, width: 120, height: 24 } });
    await callAction("chrome.openRemoteFrames", { surface: homeSurface, tabId: "tab-1" });
    await callAction("chrome.remoteStreamControl", {
      surface: homeSurface,
      tabId: "tab-1",
      action: "request-keyframe",
      reason: "decoder-recovery",
    });
    await callAction("chrome.setPresenceActive", {
      surface: homeSurface,
      active: true,
    });
    await callAction("chrome.sendPresence", {
      surface: homeSurface,
      event: "presence:activity",
      data: { v: 1, seq: 1, surface: "browser", target: "tab:tab-1:0", mode: "viewing" },
    });
    bridge.emit(
      "chrome.presenceEvent",
      { surface: homeSurface, kind: "state", state: "open" },
      { windowId: "detached-1", surface: homeSurface },
    );
    await callAction("streamSender.reportCapabilities", {
      capabilities: { codecs: ["h264"], jpeg: true, maxWidth: 1920, maxHeight: 1080 },
    });
    await callAction("streamSender.syncComputerTargets", {
      connectionId: "home",
      targets: [{ targetId: "target-1", hasTrack: false, offscreen: false }],
    });
    await callAction("streamSender.sendPacket", {
      streamKey: "rs-1-computer-use-target-1",
      packet: new Uint8Array(16),
    });
    await callAction("streamSender.reportTargetEvent", {
      streamKey: "rs-1-computer-use-target-1",
      streamEpoch: 1,
      event: "keyframe-emitted",
    });
    await callAction("streamSender.ackFrame", {
      streamKey: "rs-1-browser-tab-1",
      streamEpoch: 1,
      frameSeq: 1,
    });
    bridge.emit("streamSender.command", {
      op: "stop",
      streamKey: "rs-1-browser-tab-1",
    });
    bridge.emit("streamSender.frame", {
      streamKey: "rs-1-browser-tab-1",
      streamEpoch: 1,
      frameSeq: 1,
      width: 4,
      height: 4,
      timestampUs: 1000,
      pixelFormat: "BGRA",
      bgra: new Uint8Array(4 * 4 * 4),
    });

    await callAction("pages.setBounds", {
      ...homeSurface,
      bounds: { x: 600, y: 52, width: 600, height: 748 },
    });
    await callAction("pages.selectSpace", { ...homeSurface, spaceId: "default" });
    await callAction("chrome.requestHide", { surface: homeSurface });
    await callAction("pages.closeWindow", homeSurface);
    await callAction("pages.setForwardedShortcuts", { chords: ["Mod+K"] });
    await callAction("pages.attachmentResult", { requestId: "att-req-1", accepted: true });
    await callAction("popups.setState", { holdCount: 0, showCount: 0 });
    await callAction("popups.setSlots", {
      slots: [{ slot: "primary", rect: { x: 640, y: 52, width: 560, height: 748 }, zIndex: 10, inputMode: "hold" }],
    });
    await callAction("popups.completeToastMouse", {
      type: "mouseDown",
      modifiers: { shift: false, control: false, alt: false, meta: false },
    });
    bridge.emit("pages.viewportChanged", { width: 600, height: 748 });
    bridge.emit("pages.presentationChanged", { ...homeSurface, presentation: "detached" });
    bridge.emit("pages.attachment", {
      requestId: "att-req-1",
      ...homeSurface,
      kind: "screenshot",
      pngBytes: new Uint8Array([137, 80, 78, 71]),
    });

    // Trigger remaining shell & companion actions and push topics.
    await callAction("companion.getState", {});
    await callAction("companion.setEnabled", { enabled: true });
    await callAction("companion.setShortcut", { enabled: true, accelerator: "Alt+Shift+M" });
    await callAction("companion.enter", {});
    await callAction("companion.summonChat", {});
    await callAction("companion.openChat", {});
    await callAction("companion.openFlow", {});
    await callAction("companion.closeFlow", {});
    await callAction("companion.setWorldVisible", { visible: false });
    bridge.emit("companion.flowClosed", { connectionId: null });
    clockMs += 5_000;
    exercisedActions.add("companion.setPointerPassthrough");
    const passthroughResult = await ipc.invokeCall(
      companionOverlayDoc.contents,
      companionOverlayDoc.mainFrame,
      "companion.setPointerPassthrough",
      { passthrough: false },
    );
    documentBoundSamples.push({ label: "action:companion.setPointerPassthrough", value: passthroughResult });
    exercisedActions.add("companion.savePosition");
    const savePosResult = await ipc.invokeCall(
      companionOverlayDoc.contents,
      companionOverlayDoc.mainFrame,
      "companion.savePosition",
      { xRatio: 0.85, yRatio: 0.4 },
    );
    documentBoundSamples.push({ label: "action:companion.savePosition", value: savePosResult });
    exercisedActions.add("companion.setSnoozed");
    const snoozeResult = await ipc.invokeCall(
      companionOverlayDoc.contents,
      companionOverlayDoc.mainFrame,
      "companion.setSnoozed",
      { snoozed: false },
    );
    documentBoundSamples.push({ label: "action:companion.setSnoozed", value: snoozeResult });
    exercisedActions.add("companion.resetPosition");
    const resetPosResult = await ipc.invokeCall(
      companionOverlayDoc.contents,
      companionOverlayDoc.mainFrame,
      "companion.resetPosition",
      {},
    );
    documentBoundSamples.push({ label: "action:companion.resetPosition", value: resetPosResult });
    exercisedActions.add("companion.setPreferences");
    const setPrefsResult = await ipc.invokeCall(
      companionOverlayDoc.contents,
      companionOverlayDoc.mainFrame,
      "companion.setPreferences",
      { motionMode: "calm" },
    );
    documentBoundSamples.push({ label: "action:companion.setPreferences", value: setPrefsResult });
    exercisedActions.add("companion.selectDisplay");
    const selectDisplayResult = await ipc.invokeCall(
      companionOverlayDoc.contents,
      companionOverlayDoc.mainFrame,
      "companion.selectDisplay",
      { displayId: 1 },
    );
    documentBoundSamples.push({ label: "action:companion.selectDisplay", value: selectDisplayResult });
    for (const [action, args] of [["companion.dragToDisplay", { displayId: 1 }], ["companion.displayDrawn", {}], ["companion.reportAnchor", { anchor: { x: 100, y: 200, actorSize: 45 } }], ["companion.stood", { nonce: 1 }]] as const) {
      exercisedActions.add(action);
      const value = await ipc.invokeCall(companionOverlayDoc.contents, companionOverlayDoc.mainFrame, action, args);
      documentBoundSamples.push({ label: `action:${action}`, value });
    }
    exercisedActions.add("companion.openExternal");
    const companionExternalResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.openExternal",
      { url: "https://example.com/pr/1" },
    );
    documentBoundSamples.push({ label: "action:companion.openExternal", value: companionExternalResult });
    exercisedActions.add("companion.chatReady");
    const chatReadyResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.chatReady",
      {},
    );
    documentBoundSamples.push({ label: "action:companion.chatReady", value: chatReadyResult });
    exercisedActions.add("companion.reportFlowOpen");
    const reportFlowResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.reportFlowOpen",
      { open: false },
    );
    documentBoundSamples.push({ label: "action:companion.reportFlowOpen", value: reportFlowResult });
    exercisedActions.add("companion.setDeck");
    const setDeckResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.setDeck",
      { rects: [{ x: 0, y: 0, width: 10, height: 10 }], moving: false },
    );
    documentBoundSamples.push({ label: "action:companion.setDeck", value: setDeckResult });
    exercisedActions.add("companion.setQuickSize");
    const setQuickSizeResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.setQuickSize",
      { height: 120, top: 0, right: 0, bottom: 0, left: 0, drawn: false },
    );
    documentBoundSamples.push({ label: "action:companion.setQuickSize", value: setQuickSizeResult });
    exercisedActions.add("companion.resizeChat");
    const resizeChatResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.resizeChat",
      { edge: "se", dx: 0, dy: 0, phase: "start" },
    );
    documentBoundSamples.push({ label: "action:companion.resizeChat", value: resizeChatResult });
    exercisedActions.add("companion.moveChat");
    const moveChatResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.moveChat",
      { x: 10, y: 20, phase: "start" },
    );
    documentBoundSamples.push({ label: "action:companion.moveChat", value: moveChatResult });
    exercisedActions.add("companion.enlargeChat");
    const enlargeChatResult = await ipc.invokeCall(companionChatDoc.contents, companionChatDoc.mainFrame, "companion.enlargeChat", { on: true });
    documentBoundSamples.push({ label: "action:companion.enlargeChat", value: enlargeChatResult });
    exercisedActions.add("companion.chatHop");
    const chatHopResult = await ipc.invokeCall(
      companionChatDoc.contents,
      companionChatDoc.mainFrame,
      "companion.chatHop",
      { phase: "drawn", seq: 1 },
    );
    documentBoundSamples.push({ label: "action:companion.chatHop", value: chatHopResult });
    exercisedActions.add("companion.pickImages");
    const pickImagesResult = await ipc.invokeCall(companionChatDoc.contents, companionChatDoc.mainFrame, "companion.pickImages", {});
    documentBoundSamples.push({ label: "action:companion.pickImages", value: pickImagesResult });
    exercisedActions.add("companion.pointerPressed");
    const pointerPressedResult = await ipc.invokeCall(companionOverlayDoc.contents, companionOverlayDoc.mainFrame, "companion.pointerPressed", {});
    documentBoundSamples.push({ label: "action:companion.pointerPressed", value: pointerPressedResult });
    exercisedActions.add("companion.wordsShown");
    const wordsShownResult = await ipc.invokeCall(companionOverlayDoc.contents, companionOverlayDoc.mainFrame, "companion.wordsShown", {});
    documentBoundSamples.push({ label: "action:companion.wordsShown", value: wordsShownResult });
    exercisedActions.add("companion.talk");
    const talkResult = await ipc.invokeCall(
      companionOverlayDoc.contents,
      companionOverlayDoc.mainFrame,
      "companion.talk",
      { event: { type: "press" }, anchor: { x: 240, y: 180 } },
    );
    documentBoundSamples.push({ label: "action:companion.talk", value: talkResult });
    await callAction("companion.openMainWindow", { commodoreId: "f2878677-5f2f-4c08-859f-06731367fe32" });
    bridge.emit("companion.stateChanged", {
      enabled: true,
      overlayVisible: true,
      mainWindowVisible: true,
      homeConnectionId: "home",
      chatOpen: false,
      chatConnectionId: null, chatPlanning: false, chatInFront: false,
    });
    bridge.emit("companion.displayChanged", {
      workArea: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 2 },
    });
    bridge.emit("companion.chatTargetChanged", {
      talk: ADMIRAL_TALK_AWAY,
      connectionId: "home",
      card: { x: 28, y: 22, width: 460, height: 620 },
    });
    bridge.emit("companion.themeChanged", { theme: "dark" });
    bridge.emit("companion.localeChanged", { locale: "ko" });
    bridge.emit("companion.appearanceInvalidated", { kind: "avatarFuzz" });
    bridge.emit("companion.pointerChanged", { inside: true, x: 240, y: 180 });
    bridge.emit("companion.focusCommodore", { commodoreId: "f2878677-5f2f-4c08-859f-06731367fe32" });
    bridge.emit("companion.positionReset", {});
    bridge.emit("companion.preferencesChanged", {
      preferences: {
        actorSize: "auto",
        motionMode: "calm",
        hideOnFullScreen: false,
        stillOnBattery: false,
      },
    });
    bridge.emit("companion.powerPaused", { paused: false });
    bridge.emit("companion.summonRequested", {});

    // Trigger remaining shell push topics: shell.insetsChanged, shell.windowStateChanged, shell.titleBarCutoutsChanged, connections.wake(resume).
    bridge.emit("shell.insetsChanged", { top: 0, right: 0, bottom: 0, left: 0 });
    fakeWin.setWindowState({ fullscreen: true });
    fakeWin.trigger("enter-full-screen");
    powerMonitor.emitResume();

    // Exercise HTTP & SSE relay through app-scheme (and verify detached window refuses /s/ with 404).
    const privateRequest = new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/desktop/update-manager/lease`, { method: "POST" });
    expect((await screenProtocol(privateRequest)).status).toBe(404);
    const homeHttpRes = await screenProtocol(new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/contract`));
    expect(homeHttpRes.status).toBe(200);
    expect(homeHttpRes.headers.get("set-cookie")).toBeNull();
    expect(homeHttpRes.headers.get("x-fleet-relay-error")).toBeNull();
    documentBoundSamples.push({
      label: "relay:home-http",
      value: { headers: Object.fromEntries(homeHttpRes.headers.entries()), body: await homeHttpRes.text() },
    });

    const homeSseRes = await screenProtocol(new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/events`));
    expect(homeSseRes.status).toBe(200);
    expect(homeSseRes.headers.get("set-cookie")).toBeNull();
    documentBoundSamples.push({
      label: "relay:home-sse",
      value: { headers: Object.fromEntries(homeSseRes.headers.entries()), body: await homeSseRes.text() },
    });

    const remoteHttpRes = await screenProtocol(new Request(`${DESKTOP_APP_ORIGIN}/s/${remoteId}/api/v1/contract`));
    expect(remoteHttpRes.status).toBe(200);
    expect(remoteHttpRes.headers.get("set-cookie")).toBeNull();
    expect(remoteHttpRes.headers.get("x-fleet-relay-error")).toBeNull();
    documentBoundSamples.push({
      label: "relay:remote-http",
      value: { headers: Object.fromEntries(remoteHttpRes.headers.entries()), body: await remoteHttpRes.text() },
    });

    // (b) Detached window partition has NO relayHandler: /s/<id>/api/... returns 404 with 0 upstream hits.
    const homeHitsBeforeDetached = homeHttpHits;
    const remoteHitsBeforeDetached = remoteHttpHits;
    const detachedHomeAttempt = await detachedProtocol(new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/contract`));
    expect(detachedHomeAttempt.status).toBe(404);
    const detachedRemoteAttempt = await detachedProtocol(new Request(`${DESKTOP_APP_ORIGIN}/s/${remoteId}/api/v1/contract`));
    expect(detachedRemoteAttempt.status).toBe(404);
    expect(homeHttpHits).toBe(homeHitsBeforeDetached);
    expect(remoteHttpHits).toBe(remoteHitsBeforeDetached);

    // Exercise setClosed and forget (triggers shell.storagePrefixRemoved + connections.changed).
    await callAction("shell.storageSet", { entries: [{ key: `c:${remoteId}:draft`, value: "hello" }] });
    await callAction("connections.setClosed", { id: remoteId, closed: true });
    await callAction("connections.forget", { id: remoteId });
    bridge.emit("shell.openBrowserHandoff", {
      connectionId: registry.homeId(),
      commodoreId: "11111111-2222-3333-4444-555555555555",
    });

    // Verify 100% action coverage and 100% push topic coverage across all attached document roles!
    expect([...exercisedActions].sort()).toEqual(DESKTOP_BRIDGE_ACTION_LIST.map((s) => s.name).sort());
    const allSent = [...mainDoc.sent, ...detachedBrowserDoc.sent, ...companionOverlayDoc.sent, ...companionChatDoc.sent];
    const observedTopics = new Set(allSent.map((m) => m.topic));
    expect([...observedTopics].sort()).toEqual(Object.keys(DESKTOP_BRIDGE_EVENTS).sort());
    expect(allSent.every((m) => m.channel === BRIDGE_EVENT_CHANNEL)).toBe(true);

    for (let i = 0; i < allSent.length; i += 1) {
      const msg = allSent[i]!;
      documentBoundSamples.push({ label: `push[${i}]:${msg.topic}`, value: msg.payload });
    }

    // Exhaustive secret scan across EVERY single document-bound value!
    const colonFp = FP_A.match(/.{2}/gu)!.join(":");
    const forbiddenSentinels = [
      { name: "homeOrigin", value: homeServer.origin },
      { name: "remoteOrigin", value: remoteServer.origin },
      { name: "loopbackHost", value: "127.0.0.1" },
      { name: "homePort", value: String(homeServer.port) },
      { name: "remotePort", value: String(remoteServer.port) },
      { name: "fingerprintUpper", value: FP_A },
      { name: "fingerprintLower", value: FP_A.toLowerCase() },
      { name: "fingerprintColon", value: colonFp },
      { name: "pairingCookie", value: PAIRING_COOKIE_SECRET },
      { name: "sessionCookie", value: SESSION_COOKIE_SECRET },
      { name: "wsTicket", value: WS_TICKET_SECRET },
      { name: "lockToken", value: LOCK_TOKEN_SECRET },
      { name: "passwordPlaintext", value: PASSWORD_PLAINTEXT_SECRET },
      { name: "grantToken", value: GRANT_TOKEN_SECRET },
    ];

    const extracted: Array<{ readonly path: string; readonly text: string }> = [];
    for (const sample of documentBoundSamples) {
      collectStrings(sample.value, sample.label, extracted);
    }
    expect(extracted.length).toBeGreaterThan(50);

    const leaks: string[] = [];
    for (const entry of extracted) {
      const lowerText = entry.text.toLowerCase();
      for (const sentinel of forbiddenSentinels) {
        if (entry.text.includes(sentinel.value) || lowerText.includes(sentinel.value.toLowerCase())) {
          leaks.push(`${sentinel.name} leaked at ${entry.path}`);
        }
      }
    }
    expect(leaks).toEqual([]);

    // Also verify main-process logs never leaked cookies, tickets, grant tokens, or fingerprints.
    const joinedLogs = logs.join("\n");
    for (const logForbidden of [
      PAIRING_COOKIE_SECRET,
      SESSION_COOKIE_SECRET,
      WS_TICKET_SECRET,
      GRANT_TOKEN_SECRET,
      FP_A,
      FP_A.toLowerCase(),
    ]) {
      expect(joinedLogs).not.toContain(logForbidden);
    }
  });
});

describe("own-screen did-start-navigation cleanup", () => {
  it("keeps own-screen relays and sockets alive on same-document navigation and tears them down on full document navigation", () => {
    const clearComputerCapture = vi.fn();
    const markDocumentNotReady = vi.fn();
    const cancelAllRelays = vi.fn();
    const closeSenderSockets = vi.fn();
    const contents = new EventEmitter();
    contents.on("did-start-navigation", createOwnScreenStartNavigationHandler({
      clearComputerCapture,
      markDocumentNotReady,
      cancelAllRelays,
      closeSenderSockets,
    }));

    // (a) Same-document SPA navigation (history.pushState / replaceState): relays and sockets stay alive.
    contents.emit("did-start-navigation", {}, `${DESKTOP_APP_ORIGIN}/objectives`, true, true);
    contents.emit("did-start-navigation", {}, `${DESKTOP_APP_ORIGIN}/sub.html`, false, false);
    expect(cancelAllRelays).toHaveBeenCalledTimes(0);
    expect(closeSenderSockets).toHaveBeenCalledTimes(0);
    expect(markDocumentNotReady).toHaveBeenCalledTimes(0);
    expect(clearComputerCapture).toHaveBeenCalledTimes(0);

    // (b) Full main-frame document navigation (reload / new document): all four resets still fire.
    contents.emit("did-start-navigation", {}, `${DESKTOP_APP_ORIGIN}/index.html`, false, true);
    expect(cancelAllRelays).toHaveBeenCalledTimes(1);
    expect(closeSenderSockets).toHaveBeenCalledTimes(1);
    expect(markDocumentNotReady).toHaveBeenCalledTimes(1);
    expect(clearComputerCapture).toHaveBeenCalledTimes(1);
  });
});
