import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FLEET_CHROME_AVAILABLE_VERSION,
  FLEET_CHROME_EXTENSION_ID,
  FLEET_CHROME_HOST_NAME_DEV,
  FLEET_CHROME_HOST_NAME_PROD,
  createFleetChromeHost,
  resolveExtensionSourceDir,
  resolveRelayScriptPath,
  type FleetChromeHost,
} from "../src/fleet-chrome/host.js";

const VALID_ORIGIN = `chrome-extension://${FLEET_CHROME_EXTENSION_ID}/`;
const RELAY_PATH = path.resolve(import.meta.dirname, "../src/fleet-chrome/relay.mjs");
const EXT_SRC_DIR = path.resolve(import.meta.dirname, "../fleet-chrome-extension");

const tempDirs: string[] = [];
const hosts: FleetChromeHost[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function readIpcConfig(dataDir: string, channel: "prod" | "dev" = "prod"): { ipcPath: string; token: string; hostName: string } {
  const cfgPath = path.join(dataDir, "fleet-chrome", channel, "ipc-config.json");
  return JSON.parse(fs.readFileSync(cfgPath, "utf8"));
}

async function waitForFile(filePath: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

async function waitForCondition(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

function connectRawIpc(ipcPath: string): Promise<{
  socket: net.Socket;
  send: (obj: unknown) => void;
  nextMessage: () => Promise<Record<string, unknown>>;
  closed: Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(ipcPath);
    const queue: Record<string, unknown>[] = [];
    const waiters: Array<(msg: Record<string, unknown>) => void> = [];
    let buf = "";
    const closed = new Promise<void>((res) => socket.once("close", () => res()));
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let idx: number;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (waiters.length > 0) waiters.shift()!(msg);
        else queue.push(msg);
      }
    });
    socket.once("error", reject);
    socket.once("connect", () => {
      resolve({
        socket,
        send: (obj) => socket.write(JSON.stringify(obj) + "\n"),
        nextMessage: () =>
          queue.length > 0
            ? Promise.resolve(queue.shift()!)
            : new Promise((res) => waiters.push(res)),
        closed,
      });
    });
  });
}

function encodeNativeMsg(obj: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(body.length, 0);
  return Buffer.concat([hdr, body]);
}

async function createInstalledHost(opts: {
  dataDir: string;
  homeDir: string;
  channel?: "prod" | "dev";
  platform?: "darwin" | "win32";
  copyClipboard?: (text: string) => void;
  registerWindowsHost?: (hostName: string, manifestPath: string) => void;
  requestTimeoutMs?: number;
}): Promise<FleetChromeHost> {
  const host = createFleetChromeHost({
    nodePath: opts.platform === "win32" ? "C:\\Program Files\\Fleet\\node.exe" : process.execPath,
    dataDir: opts.dataDir,
    homeDir: opts.homeDir,
    platform: opts.platform ?? "darwin",
    channel: opts.channel ?? "prod",
    extensionSourceDir: EXT_SRC_DIR,
    relayScriptPath: RELAY_PATH,
    copyClipboard: opts.copyClipboard ?? vi.fn(),
    registerWindowsHost: opts.registerWindowsHost,
    requestTimeoutMs: opts.requestTimeoutMs ?? 5_000,
    log: () => {},
  });
  hosts.push(host);
  const setupRes = await host.run({ action: "setup", input: {}, owner: "sys", participant: "sys" });
  expect(setupRes.error).toBeUndefined();
  return host;
}

afterEach(async () => {
  while (hosts.length > 0) {
    await hosts.pop()!.dispose();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("createFleetChromeHost", () => {
  it("does not create IPC files when uninstalled and emits safe error codes on setup failure", async () => {
    const dataDir = makeTempDir("fc-uninstalled-");
    const homeDir = makeTempDir("fc-home-");
    const logs: string[] = [];
    const host = createFleetChromeHost({
      nodePath: process.execPath,
      dataDir,
      homeDir,
      platform: "darwin",
      channel: "prod",
      extensionSourceDir: path.join(dataDir, "nonexistent-secret-path"),
      relayScriptPath: RELAY_PATH,
      copyClipboard: vi.fn(),
      log: (s) => logs.push(s),
    });
    hosts.push(host);

    const cfgPath = path.join(dataDir, "fleet-chrome", "prod", "ipc-config.json");
    expect(host.status().installed).toBe(false);
    expect(fs.existsSync(cfgPath)).toBe(false);

    const res = await host.run({ action: "setup", input: {}, owner: "sys", participant: "sys" });
    expect(res).toEqual({ error: "extension_source_missing" });
    expect(host.status().error).toBe("extension_source_missing");
    expect(logs.join("\n")).not.toContain("nonexistent-secret-path");
    expect(fs.existsSync(cfgPath)).toBe(false);
  });

  it("rejects unauthorized token and forged origin peers", async () => {
    const dataDir = makeTempDir("fc-auth-");
    const homeDir = makeTempDir("fc-home-");
    const host = await createInstalledHost({ dataDir, homeDir });

    const cfg = readIpcConfig(dataDir, "prod");
    await waitForFile(cfg.ipcPath);

    const badToken = await connectRawIpc(cfg.ipcPath);
    badToken.send({ type: "relay_auth", token: "wrong", origin: VALID_ORIGIN });
    await badToken.closed;
    expect(host.status().connected).toBe(false);

    const badOrigin = await connectRawIpc(cfg.ipcPath);
    badOrigin.send({ type: "relay_auth", token: cfg.token, origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/" });
    await badOrigin.closed;
    expect(host.status().connected).toBe(false);
  });

  it("relays commands via relay.mjs, ignores stale responses, and fails in-flight commands on disconnect", async () => {
    const dataDir = makeTempDir("fc-relay-");
    const homeDir = makeTempDir("fc-home-");
    const host = await createInstalledHost({ dataDir, homeDir });

    const cfgPath = path.join(dataDir, "fleet-chrome", "prod", "ipc-config.json");
    const cfg = readIpcConfig(dataDir, "prod");
    await waitForFile(cfg.ipcPath);

    // The Chrome bridge is local IPC, with no network endpoint.
    expect(fs.statSync(cfg.ipcPath).isSocket()).toBe(true);
    if (process.platform === "darwin") expect(fs.statSync(cfg.ipcPath).mode & 0o077).toBe(0);

    const relay = spawn(process.execPath, [RELAY_PATH, VALID_ORIGIN], {
      env: { ...process.env, FLEET_CHROME_IPC_CONFIG: cfgPath },
      stdio: ["pipe", "pipe", "ignore"],
    });

    const received: Array<Record<string, unknown>> = [];
    let outBuf = Buffer.alloc(0);
    relay.stdout.on("data", (chunk: Buffer) => {
      outBuf = Buffer.concat([outBuf, chunk]);
      while (outBuf.length >= 4) {
        const len = outBuf.readUInt32LE(0);
        if (outBuf.length < 4 + len) return;
        const msg = JSON.parse(outBuf.subarray(4, 4 + len).toString("utf8")) as Record<string, unknown>;
        outBuf = outBuf.subarray(4 + len);
        received.push(msg);
      }
    });

    relay.stdin.write(
      encodeNativeMsg({ type: "hello", version: FLEET_CHROME_AVAILABLE_VERSION, profileId: "profile-a", activeGroup: "🔎 Docs" })
    );
    await waitForCondition(() => host.status().connected);
    expect(host.status().activeGroup).toBe("🔎 Docs");

    const cmdPromise = host.run({ action: "tabs_context", input: {}, owner: "o1", participant: "p1" });
    await waitForCondition(() => received.length === 1);
    const reqId = received[0]!.id as string;

    // Stale response with wrong ID must be ignored.
    relay.stdin.write(encodeNativeMsg({ type: "response", id: "stale-id", value: { ok: false } }));
    relay.stdin.write(
      encodeNativeMsg({ type: "response", id: reqId, value: { tabs: [] }, activeGroup: "✨ Work" })
    );
    const res = await cmdPromise;
    expect(res).toEqual({ value: { tabs: [] } });
    expect(host.status().activeGroup).toBe("✨ Work");

    // In-flight command fails immediately on disconnect.
    const inflight = host.run({ action: "tabs_context", input: {}, owner: "o1", participant: "p1" });
    await waitForCondition(() => received.length === 2);
    relay.kill("SIGKILL");
    const discRes = await inflight;
    expect(discRes).toEqual({ error: "disconnected" });
    expect(host.status().connected).toBe(false);
    expect(host.status().activeGroup).toBeNull();
  });

  it("blocks a second profile from silently replacing an active connection", async () => {
    const dataDir = makeTempDir("fc-multi-");
    const homeDir = makeTempDir("fc-home-");
    const host = await createInstalledHost({ dataDir, homeDir });

    const cfg = readIpcConfig(dataDir, "prod");
    await waitForFile(cfg.ipcPath);

    const p1 = await connectRawIpc(cfg.ipcPath);
    p1.send({ type: "relay_auth", token: cfg.token, origin: VALID_ORIGIN });
    p1.send({ type: "hello", version: "0.1.0", profileId: "profile-1" });
    await waitForCondition(() => host.status().connected);

    const p2 = await connectRawIpc(cfg.ipcPath);
    p2.send({ type: "relay_auth", token: cfg.token, origin: VALID_ORIGIN });
    p2.send({ type: "hello", version: "0.1.0", profileId: "profile-2" });
    await p2.closed;

    expect(host.status().connected).toBe(true);
    expect(host.status().error).toBe("multi_profile_conflict");
    p1.socket.destroy();
  });

  it("auto-starts IPC on restart when already installed, isolates dev/prod, and reloads outdated versions", async () => {
    const darwinData = makeTempDir("fc-darwin-dev-");
    const darwinHome = makeTempDir("fc-darwin-home-");
    const clipboard = vi.fn();
    const first = await createInstalledHost({
      dataDir: darwinData,
      homeDir: darwinHome,
      channel: "dev",
      platform: "darwin",
      copyClipboard: clipboard,
    });
    expect(clipboard).toHaveBeenCalledWith(path.join(darwinData, "fleet-chrome", "dev", "extension"));
    await first.dispose();
    hosts.pop();

    // Restart: already installed, so IPC must auto-start without calling setup again.
    const restarted = createFleetChromeHost({
      nodePath: process.execPath,
      dataDir: darwinData,
      homeDir: darwinHome,
      platform: "darwin",
      channel: "dev",
      extensionSourceDir: EXT_SRC_DIR,
      relayScriptPath: RELAY_PATH,
      copyClipboard: clipboard,
      log: () => {},
    });
    hosts.push(restarted);
    expect(restarted.status().installed).toBe(true);
    const cfg = readIpcConfig(darwinData, "dev");
    await waitForFile(cfg.ipcPath);

    const oldPeer = await connectRawIpc(cfg.ipcPath);
    oldPeer.send({ type: "relay_auth", token: cfg.token, origin: VALID_ORIGIN });
    oldPeer.send({ type: "hello", version: "0.1.1", profileId: "p-dev" });
    await waitForCondition(() => restarted.status().connected);

    expect(await restarted.run({ action: "preview", input: { frame: true }, owner: "o", participant: "p" }))
      .toEqual({ value: null });
    oldPeer.socket.destroy();
    await waitForCondition(() => !restarted.status().connected);
    const previewPeer = await connectRawIpc(cfg.ipcPath);
    previewPeer.send({ type: "relay_auth", token: cfg.token, origin: VALID_ORIGIN });
    previewPeer.send({ type: "hello", version: "0.1.2", profileId: "p-dev" });
    await waitForCondition(() => restarted.status().connected);
    const input = { frame: true, mode: "compact", maxWidth: 480, maxHeight: 320 };
    const preview = restarted.run({ action: "preview", input, owner: "o", participant: "p" });
    const request = await previewPeer.nextMessage();
    expect(request.cmd).toMatchObject({ action: "preview", input });
    // 0.1.2 ignores the extra options and returns a normal frame.
    const value = { tabId: "controlled", data: "/9j/2Q==" };
    previewPeer.send({ type: "response", id: request.id, value });
    expect(await preview).toEqual({ value });
    const setupRes = await restarted.run({ action: "setup", input: {}, owner: "sys", participant: "sys" });
    expect(setupRes.error).toBeUndefined();
    const reloadMsg = await previewPeer.nextMessage();
    expect(reloadMsg).toEqual({ type: "reload" });

    const manifestPath = path.join(
      darwinHome,
      "Library",
      "Application Support",
      "Google",
      "Chrome",
      "NativeMessagingHosts",
      `${FLEET_CHROME_HOST_NAME_DEV}.json`
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { name: string; allowed_origins: string[] };
    expect(manifest.name).toBe(FLEET_CHROME_HOST_NAME_DEV);
    expect(manifest.allowed_origins).toEqual([VALID_ORIGIN]);
    previewPeer.socket.destroy();

    const winData = makeTempDir("fc-win-prod-");
    const winRegister = vi.fn();
    await createInstalledHost({
      dataDir: winData,
      homeDir: darwinHome,
      channel: "prod",
      platform: "win32",
      registerWindowsHost: winRegister,
    });
    expect(winRegister).toHaveBeenCalledWith(
      FLEET_CHROME_HOST_NAME_PROD,
      path.join(winData, "fleet-chrome", "prod", `${FLEET_CHROME_HOST_NAME_PROD}.json`)
    );
  });

  it("prefers app.asar.unpacked over app.asar virtual paths for extension and relay during setup", async () => {
    const resourcesDir = makeTempDir("fc-asar-resources-");
    const asarDist = path.join(resourcesDir, "app.asar", "dist");
    const unpackedDist = path.join(resourcesDir, "app.asar.unpacked", "dist");

    // Simulate Electron's packaged layout where both app.asar virtual entries and app.asar.unpacked exist.
    fs.mkdirSync(path.join(asarDist, "fleet-chrome-extension"), { recursive: true });
    fs.writeFileSync(path.join(asarDist, "fleet-chrome-extension", "manifest.json"), '{"name":"asar-virtual"}');
    fs.mkdirSync(path.join(asarDist, "fleet-chrome"), { recursive: true });
    fs.writeFileSync(path.join(asarDist, "fleet-chrome", "relay.mjs"), "// asar-virtual");

    fs.mkdirSync(path.join(unpackedDist, "fleet-chrome-extension", "nested"), { recursive: true });
    fs.writeFileSync(path.join(unpackedDist, "fleet-chrome-extension", "manifest.json"), '{"name":"asar-unpacked"}');
    fs.writeFileSync(path.join(unpackedDist, "fleet-chrome-extension", "nested", "asset.txt"), "ok");
    fs.mkdirSync(path.join(unpackedDist, "fleet-chrome"), { recursive: true });
    fs.writeFileSync(path.join(unpackedDist, "fleet-chrome", "relay.mjs"), "// asar-unpacked");

    expect(resolveExtensionSourceDir(undefined, asarDist)).toBe(path.join(unpackedDist, "fleet-chrome-extension"));
    expect(resolveRelayScriptPath(undefined, asarDist)).toBe(path.join(unpackedDist, "fleet-chrome", "relay.mjs"));

    const dataDir = makeTempDir("fc-asar-data-");
    const homeDir = makeTempDir("fc-asar-home-");
    const host = createFleetChromeHost({
      nodePath: process.execPath,
      dataDir,
      homeDir,
      platform: "darwin",
      channel: "prod",
      extensionSourceDir: path.join(asarDist, "fleet-chrome-extension"),
      relayScriptPath: path.join(asarDist, "fleet-chrome", "relay.mjs"),
      copyClipboard: vi.fn(),
      log: () => {},
    });
    hosts.push(host);

    const res = await host.run({ action: "setup", input: {}, owner: "sys", participant: "sys" });
    expect(res.error).toBeUndefined();

    const installedExtDir = path.join(dataDir, "fleet-chrome", "prod", "extension");
    expect(fs.readFileSync(path.join(installedExtDir, "manifest.json"), "utf8")).toBe('{"name":"asar-unpacked"}');
    expect(fs.readFileSync(path.join(installedExtDir, "nested", "asset.txt"), "utf8")).toBe("ok");
    expect(fs.readFileSync(path.join(dataDir, "fleet-chrome", "prod", "relay.mjs"), "utf8")).toBe("// asar-unpacked");
  });
});
