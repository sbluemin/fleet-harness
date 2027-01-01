import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FLEET_CHROME_LIMIT,
  supportsChromePreview,
  type FleetChromeCommand,
  type FleetChromeResult,
  type FleetChromeStatus,
} from "@fleet-console/protocol/desktop";

export const FLEET_CHROME_EXTENSION_ID = "mhkjolejfhlbpieojpmfmegjmieaoedk";
export const FLEET_CHROME_AVAILABLE_VERSION = "0.1.16";
export const FLEET_CHROME_HOST_NAME_PROD = "com.dotobokuri.fleet.chrome";
export const FLEET_CHROME_HOST_NAME_DEV = "com.dotobokuri.fleet.chrome.dev";
const FLEET_CHROME_ORIGIN = `chrome-extension://${FLEET_CHROME_EXTENSION_ID}/`;

const AUTH_TIMEOUT_MS = 3_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_LINE_BYTES = FLEET_CHROME_LIMIT + 1024;
const MAX_STATUS_TEXT_LEN = 256;

export type FleetChromeChannel = "prod" | "dev";

export interface FleetChromeHostOptions {
  nodePath: string;
  dataDir: string;
  log: (message: string) => void;
  channel?: FleetChromeChannel;
  platform?: "darwin" | "win32";
  homeDir?: string;
  extensionSourceDir?: string;
  relayScriptPath?: string;
  requestTimeoutMs?: number;
  copyClipboard?: (text: string) => Promise<void> | void;
  registerWindowsHost?: (hostName: string, manifestPath: string) => Promise<void> | void;
}

export interface FleetChromeHost {
  status(): FleetChromeStatus;
  run(cmd: FleetChromeCommand): Promise<FleetChromeResult>;
  dispose(): Promise<void>;
}

interface PendingRequest {
  readonly timer: NodeJS.Timeout;
  readonly resolve: (result: FleetChromeResult) => void;
}

interface PeerConnection {
  readonly socket: net.Socket;
  authenticated: boolean;
  profileId: string | null;
  version: string | null;
  authTimer: NodeJS.Timeout;
}

function clampStatusText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.length <= MAX_STATUS_TEXT_LEN ? value : value.slice(0, MAX_STATUS_TEXT_LEN);
}

function resolveChannel(dataDir: string, explicit?: FleetChromeChannel): FleetChromeChannel {
  if (explicit === "prod" || explicit === "dev") return explicit;
  if (process.env.FLEET_DESKTOP_DEV === "1") return "dev";
  return path.basename(dataDir).toLowerCase().includes("dev") ? "dev" : "prod";
}

function resolvePlatform(explicit?: "darwin" | "win32"): "darwin" | "win32" {
  if (explicit === "darwin" || explicit === "win32") return explicit;
  return process.platform === "win32" ? "win32" : "darwin";
}

function toUnpackedAsarPath(targetPath: string): string {
  return targetPath.replace(/(^|[\\/])app\.asar($|[\\/])/u, "$1app.asar.unpacked$2");
}

function asarUnpackedFirst(candidates: readonly string[]): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const unpacked = toUnpackedAsarPath(candidate);
    if (unpacked !== candidate && !seen.has(unpacked)) {
      seen.add(unpacked);
      ordered.push(unpacked);
    }
  }
  for (const candidate of candidates) {
    if (!seen.has(candidate)) {
      seen.add(candidate);
      ordered.push(candidate);
    }
  }
  return ordered;
}

export function resolveExtensionSourceDir(
  explicit?: string,
  baseDir = path.dirname(fileURLToPath(import.meta.url))
): string {
  if (explicit) {
    const unpacked = toUnpackedAsarPath(explicit);
    if (unpacked !== explicit && fs.existsSync(path.join(unpacked, "manifest.json"))) {
      return unpacked;
    }
    return explicit;
  }
  const candidates = asarUnpackedFirst([
    path.join(baseDir, "fleet-chrome-extension"),
    path.resolve(baseDir, "../fleet-chrome-extension"),
    path.resolve(baseDir, "../../fleet-chrome-extension"),
  ]);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "manifest.json"))) return c;
  }
  return candidates[0]!;
}

export function resolveRelayScriptPath(
  explicit?: string,
  baseDir = path.dirname(fileURLToPath(import.meta.url))
): string {
  if (explicit) {
    const unpacked = toUnpackedAsarPath(explicit);
    if (unpacked !== explicit && fs.existsSync(unpacked)) {
      return unpacked;
    }
    return explicit;
  }
  const candidates = asarUnpackedFirst([
    path.join(baseDir, "fleet-chrome", "relay.mjs"),
    path.join(baseDir, "relay.mjs"),
    path.resolve(baseDir, "../../src/fleet-chrome/relay.mjs"),
  ]);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0]!;
}

function computeIpcPath(platform: "darwin" | "win32", installDir: string, channel: FleetChromeChannel): string {
  const hash = crypto.createHash("sha256").update(`${installDir}:${channel}`).digest("hex").slice(0, 12);
  if (platform === "win32") {
    return `\\\\.\\pipe\\fleet-chrome-${channel}-${hash}`;
  }
  const preferred = path.join(installDir, "host.sock");
  // macOS sun_path is capped at 104 bytes; fall back to a short temp path when dataDir is deeply nested.
  if (Buffer.byteLength(preferred, "utf8") < 100) return preferred;
  const short = path.join(os.tmpdir(), `fc-${channel}-${hash}.sock`);
  return Buffer.byteLength(short) < 100 ? short : path.join("/tmp", `fc-${crypto.randomUUID()}.sock`);
}

function safeTokenEquals(expected: string, received: unknown): boolean {
  if (typeof received !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function execFileQuiet(file: string, args: string[], input?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { windowsHide: true, timeout: 5_000 }, (err) => {
      if (err) reject(err);
      else resolve();
    });
    if (input !== undefined && child.stdin) {
      child.stdin.end(input, "utf8");
    }
  });
}

function copyTree(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.writeFileSync(dstPath, fs.readFileSync(srcPath), { mode: 0o644 });
    }
  }
}

function copyDirectory(srcDir: string, dstDir: string): void {
  fs.rmSync(dstDir, { recursive: true, force: true });
  copyTree(srcDir, dstDir);
}

function escapeSh(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function escapeCmd(value: string): string {
  return `"${value.replaceAll("%", "%%").replace(/"/g, '""')}"`;
}

export function createFleetChromeHost(options: FleetChromeHostOptions): FleetChromeHost {
  const channel = resolveChannel(options.dataDir, options.channel);
  const platform = resolvePlatform(options.platform);
  const homeDir = options.homeDir ?? os.homedir();
  const hostName = channel === "dev" ? FLEET_CHROME_HOST_NAME_DEV : FLEET_CHROME_HOST_NAME_PROD;
  const installDir = path.join(options.dataDir, "fleet-chrome", channel);
  const extensionDir = path.join(installDir, "extension");
  const relayDestPath = path.join(installDir, "relay.mjs");
  const ipcConfigPath = path.join(installDir, "ipc-config.json");
  const ipcPath = computeIpcPath(platform, installDir, channel);
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const token = crypto.randomBytes(32).toString("hex");

  const darwinManifestPath = path.join(
    homeDir,
    "Library",
    "Application Support",
    "Google",
    "Chrome",
    "NativeMessagingHosts",
    `${hostName}.json`
  );
  const winManifestPath = path.join(installDir, `${hostName}.json`);

  let disposed = false;
  let installed = false;
  let version: string | null = null;
  let error: string | null = null;
  let activeGroup: string | null = null;
  let activePeer: PeerConnection | null = null;
  let boundProfile: string | null = null;
  let serverReady = false;
  let serverStartPromise: Promise<void> | null = null;

  const allSockets = new Set<net.Socket>();
  const pending = new Map<string, PendingRequest>();

  function detectInstalled(): boolean {
    try {
      const hasExt = fs.existsSync(path.join(extensionDir, "manifest.json"));
      const hasRelay = fs.existsSync(relayDestPath);
      const manifestPath = platform === "darwin" ? darwinManifestPath : winManifestPath;
      return hasExt && hasRelay && fs.existsSync(manifestPath);
    } catch {
      return false;
    }
  }

  function writeIpcConfig(): void {
    fs.mkdirSync(installDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      ipcConfigPath,
      JSON.stringify({ ipcPath, token, hostName, extensionId: FLEET_CHROME_EXTENSION_ID }, null, 2),
      { mode: 0o600 }
    );
  }

  function failAllPending(reason: string): void {
    for (const [id, req] of pending) {
      pending.delete(id);
      clearTimeout(req.timer);
      req.resolve({ error: reason });
    }
  }

  function sendJson(socket: net.Socket, obj: unknown): boolean {
    if (socket.destroyed) return false;
    try {
      const encoded = JSON.stringify(obj);
      if (Buffer.byteLength(encoded, "utf8") > FLEET_CHROME_LIMIT) return false;
      socket.write(encoded + "\n");
      return true;
    } catch {
      return false;
    }
  }

  function detachPeer(peer: PeerConnection, reason: string): void {
    clearTimeout(peer.authTimer);
    if (activePeer === peer) {
      activePeer = null;
      activeGroup = null;
      failAllPending(reason);
      options.log(`fleet-chrome disconnected: ${reason}`);
    }
  }

  function handlePeerMessage(peer: PeerConnection, msg: Record<string, unknown>): void {
    if (!peer.authenticated) {
      if (msg.type !== "relay_auth") {
        options.log("fleet-chrome rejected peer: missing relay_auth");
        peer.socket.destroy();
        return;
      }
      if (!safeTokenEquals(token, msg.token) || msg.origin !== FLEET_CHROME_ORIGIN) {
        options.log("fleet-chrome rejected peer: invalid token or origin");
        peer.socket.destroy();
        return;
      }
      peer.authenticated = true;
      clearTimeout(peer.authTimer);
      return;
    }

    if (msg.type === "hello") {
      const incomingProfile = typeof msg.profileId === "string" && msg.profileId.length > 0
        ? msg.profileId
        : null;
      const incomingVersion = clampStatusText(msg.version);

      if (!incomingProfile) {
        options.log("fleet-chrome rejected hello: missing profileId");
        peer.socket.destroy();
        return;
      }

      // A disconnect must not silently transfer live sessions to a different profile.
      if (boundProfile && boundProfile !== incomingProfile) {
        error = "multi_profile_conflict";
        peer.socket.destroy();
        return;
      }
      boundProfile = incomingProfile;
      if (activePeer && activePeer !== peer && !activePeer.socket.destroyed) {
        // Same profile reconnecting replaces the stale socket cleanly.
        const stale = activePeer;
        detachPeer(stale, "reconnected");
        stale.socket.destroy();
      }

      peer.profileId = incomingProfile;
      peer.version = incomingVersion;
      activePeer = peer;
      version = incomingVersion;
      if ("activeGroup" in msg) activeGroup = clampStatusText(msg.activeGroup);
      error = null;
      options.log(`fleet-chrome connected (version=${incomingVersion ?? "unknown"})`);
      return;
    }

    if (activePeer !== peer) {
      // Ignore messages from non-active / superseded connections.
      return;
    }

    if (msg.type === "heartbeat") {
      if ("activeGroup" in msg) activeGroup = clampStatusText(msg.activeGroup);
      return;
    }

    if (msg.type === "response" && typeof msg.id === "string") {
      const entry = pending.get(msg.id);
      if (!entry) {
        // Stale or unknown request ID.
        return;
      }
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if ("activeGroup" in msg) {
        activeGroup = clampStatusText(msg.activeGroup);
      }
      if (typeof msg.error === "string") {
        entry.resolve({ error: msg.error });
        return;
      }
      if (msg.value && typeof msg.value === "object" && !Array.isArray(msg.value)) {
        const rec = msg.value as Record<string, unknown>;
        if (!("activeGroup" in msg) && "activeGroup" in rec) {
          activeGroup = clampStatusText(rec.activeGroup);
        }
      }
      entry.resolve({ value: msg.value });
    }
  }

  // Local IPC only. Chrome starts the stdio relay, which dials this private
  // Unix socket or Windows named pipe. There is no HTTP or TCP listener.
  const pipe = new net.Server();
  pipe.maxConnections = 8;
  pipe.on("connection", (socket) => {
    allSockets.add(socket);
    const peer: PeerConnection = {
      socket,
      authenticated: false,
      profileId: null,
      version: null,
      authTimer: setTimeout(() => {
        if (!peer.authenticated) {
          options.log("fleet-chrome rejected peer: auth timeout");
          socket.destroy();
        }
      }, AUTH_TIMEOUT_MS),
    };

    // A frame can span many reads. Count and scan only the new text until a line ends.
    let partial = "";
    let bufferedBytes = 0;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      bufferedBytes += Buffer.byteLength(chunk, "utf8");
      if (bufferedBytes > MAX_LINE_BYTES * 2) {
        socket.destroy();
        return;
      }
      let start = 0;
      let idx: number;
      while ((idx = chunk.indexOf("\n", start)) !== -1) {
        const line = partial + chunk.slice(start, idx);
        partial = "";
        start = idx + 1;
        if (!line.trim()) continue;
        if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
          socket.destroy();
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          socket.destroy();
          return;
        }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          handlePeerMessage(peer, parsed as Record<string, unknown>);
        }
      }
      partial += chunk.slice(start);
      if (start > 0) bufferedBytes = Buffer.byteLength(partial, "utf8");
    });

    socket.on("close", () => {
      allSockets.delete(socket);
      detachPeer(peer, "disconnected");
    });

    socket.on("error", () => {
      allSockets.delete(socket);
      detachPeer(peer, "disconnected");
    });
  });

  function ensureServerStarted(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (serverReady) return Promise.resolve();
    if (serverStartPromise) return serverStartPromise;
    serverStartPromise = new Promise<void>((resolve, reject) => {
      try {
        writeIpcConfig();
        if (platform === "darwin") {
          try { fs.unlinkSync(ipcPath); } catch {}
        }
      } catch (err) {
        serverStartPromise = null;
        reject(err);
        return;
      }
      const onError = () => {
        serverStartPromise = null;
        error = "ipc_listen_failed";
        options.log("fleet-chrome ipc listen failed: ipc_listen_failed");
        reject(new Error("ipc_listen_failed"));
      };
      pipe.once("error", onError);
      pipe.listen({ path: ipcPath, exclusive: true }, () => {
        pipe.off("error", onError);
        if (platform === "darwin") {
          try { fs.chmodSync(ipcPath, 0o600); } catch {}
        }
        serverReady = true;
        resolve();
      });
    });
    return serverStartPromise;
  }

  installed = detectInstalled();
  // Do not create IPC files or listen until installed; auto-recover on restart only when installed.
  if (installed) {
    void ensureServerStarted().catch(() => {
      // Safe error code is already captured in status.error and logged.
    });
  }

  async function copyFolder() {
    if (options.copyClipboard) await options.copyClipboard(extensionDir);
    else if (platform === "darwin") await execFileQuiet("pbcopy", [], extensionDir);
    else await execFileQuiet("clip.exe", [], extensionDir);
  }

  async function runSetup(): Promise<FleetChromeResult> {
    let stepCode = "setup_failed";
    try {
      const extSrc = resolveExtensionSourceDir(options.extensionSourceDir);
      const relaySrc = resolveRelayScriptPath(options.relayScriptPath);
      if (!fs.existsSync(path.join(extSrc, "manifest.json"))) {
        stepCode = "extension_source_missing";
        throw new Error(stepCode);
      }
      if (!fs.existsSync(relaySrc)) {
        stepCode = "relay_source_missing";
        throw new Error(stepCode);
      }

      stepCode = "ipc_listen_failed";
      await ensureServerStarted();

      stepCode = "extension_copy_failed";
      copyDirectory(extSrc, extensionDir);
      fs.writeFileSync(
        path.join(extensionDir, "fleet-chrome-config.json"),
        JSON.stringify({ hostName, channel, version: FLEET_CHROME_AVAILABLE_VERSION }, null, 2),
        { mode: 0o644 }
      );

      stepCode = "relay_copy_failed";
      fs.copyFileSync(relaySrc, relayDestPath);
      writeIpcConfig();

      stepCode = "host_registration_failed";
      let launcherPath: string;
      if (platform === "darwin") {
        launcherPath = path.join(installDir, "relay-launcher.sh");
        const script = `#!/bin/sh\nexport FLEET_CHROME_IPC_CONFIG=${escapeSh(ipcConfigPath)}\nexec ${escapeSh(options.nodePath)} ${escapeSh(relayDestPath)} "$@"\n`;
        fs.writeFileSync(launcherPath, script, { mode: 0o755 });
        const manifest = {
          name: hostName,
          description: "Fleet Chrome native messaging host",
          path: launcherPath,
          type: "stdio",
          allowed_origins: [FLEET_CHROME_ORIGIN],
        };
        fs.mkdirSync(path.dirname(darwinManifestPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(darwinManifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
      } else {
        launcherPath = path.join(installDir, "relay-launcher.cmd");
        const script = `@echo off\r\nset "FLEET_CHROME_IPC_CONFIG=${ipcConfigPath.replaceAll("%", "%%")}"\r\n${escapeCmd(options.nodePath)} ${escapeCmd(relayDestPath)} %*\r\n`;
        fs.writeFileSync(launcherPath, script, "utf8");
        const manifest = {
          name: hostName,
          description: "Fleet Chrome native messaging host",
          path: launcherPath,
          type: "stdio",
          allowed_origins: [FLEET_CHROME_ORIGIN],
        };
        fs.mkdirSync(path.dirname(winManifestPath), { recursive: true });
        fs.writeFileSync(winManifestPath, JSON.stringify(manifest, null, 2), "utf8");
        if (options.registerWindowsHost) {
          await options.registerWindowsHost(hostName, winManifestPath);
        } else {
          const regKey = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`;
          await execFileQuiet("reg.exe", ["add", regKey, "/ve", "/t", "REG_SZ", "/d", winManifestPath, "/f"]);
        }
      }

      installed = true;
      if (!activePeer) boundProfile = null;
      error = null;

      // Best-effort clipboard copy of extension folder path (no path leaked in logs/errors).
      // A connected extension reloads by itself, so an update leaves the person's clipboard alone.
      if (!activePeer || activePeer.socket.destroyed) {
        try {
          await copyFolder();
        } catch {
          options.log("fleet-chrome clipboard copy skipped: clipboard_copy_failed");
        }
      }

      // If connected with an older version, ask the extension to reload onto the new version.
      if (activePeer && !activePeer.socket.destroyed && activePeer.version !== FLEET_CHROME_AVAILABLE_VERSION) {
        sendJson(activePeer.socket, { type: "reload" });
      }

      return { value: status() };
    } catch {
      error = stepCode;
      options.log(`fleet-chrome setup failed: ${stepCode}`);
      return { error: stepCode };
    }
  }

  function status(): FleetChromeStatus {
    return {
      installed,
      connected: Boolean(activePeer && !activePeer.socket.destroyed),
      version,
      availableVersion: FLEET_CHROME_AVAILABLE_VERSION,
      platform,
      error,
      activeGroup,
    };
  }

  async function run(cmd: FleetChromeCommand): Promise<FleetChromeResult> {
    if (disposed) return { error: "disposed" };
    if (cmd.action === "copy") {
      if (!installed || !detectInstalled()) return { error: "chrome_not_prepared" };
      try {
        await copyFolder();
        return { value: status() };
      } catch {
        return { error: "chrome_copy_failed" };
      }
    }
    if (cmd.action === "setup") {
      return runSetup();
    }
    const peer = activePeer;
    if (!peer || peer.socket.destroyed) {
      return { error: "not_connected" };
    }
    if (cmd.action === "preview" && !supportsChromePreview(peer.version)) return { value: null };
    const id = crypto.randomUUID();
    const payload = { type: "command", id, cmd };
    let encoded: string;
    try {
      encoded = JSON.stringify(payload);
    } catch {
      return { error: "invalid_command" };
    }
    if (Buffer.byteLength(encoded, "utf8") > FLEET_CHROME_LIMIT) {
      return { error: "request_too_large" };
    }

    return new Promise<FleetChromeResult>((resolve) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve({ error: "timeout" });
        }
      }, requestTimeoutMs);
      pending.set(id, { timer, resolve });
      try {
        peer.socket.write(encoded + "\n");
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ error: "disconnected" });
      }
    });
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    failAllPending("disposed");
    if (activePeer) {
      clearTimeout(activePeer.authTimer);
      activePeer = null;
    }
    for (const socket of allSockets) {
      try { socket.destroy(); } catch {}
    }
    allSockets.clear();
    if (serverReady || pipe.listening) {
      await Promise.race([
        new Promise<void>((resolve) => pipe.close(() => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
      ]);
      serverReady = false;
    }
  }

  return { status, run, dispose };
}
