import { spawn, type ChildProcessByStdio, type SpawnOptionsWithStdioTuple } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { release } from "node:os";
import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  DESKTOP_COMPUTER_USE_EVENT, DESKTOP_COMPUTER_USE_EVENTS_PATH, DESKTOP_COMPUTER_USE_HEARTBEAT_MS,
  DESKTOP_COMPUTER_USE_MAX_PROCESSES, DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES, DESKTOP_COMPUTER_USE_RELAY_PATH,
  DESKTOP_COMPUTER_USE_RELAY_VERSION, isDesktopComputerUseCommand,
  type DesktopComputerUseCommand, type DesktopComputerUseEvent, type DesktopComputerUseHello, type DesktopComputerUseMode,
  type DesktopComputerUseRelayBody, type DesktopComputerRecordTarget,
} from "@fleet-console/protocol/desktop";
import { browserJsonHeaders, managedBrowserHeaders, type ManagedBrowserConnection } from "./browser-connection.js";
import { isLoopbackConsoleOrigin } from "./console-links.js";
import { consumeDesktopSse, parseDesktopSseFrame } from "./desktop-event-stream.js";
import { sanitizeComputerUseHelperEnvironment } from "./environment.js";
import { createRecorder } from "./recorder.js";

const MODE_ARGS: Record<DesktopComputerUseMode, readonly string[]> = {
  session: [], platform: ["--platform"], "paste-lease": ["--paste-lease"],
};
const POST_TIMEOUT_MS = 5_000;
const STDOUT_CHUNK_BYTES = 64 * 1024;
const MAX_QUEUED_EVENTS = 1024;
// Windows may spend up to two seconds opening the clipboard to restore the saved contents.
const PASTE_LEASE_RELEASE_MS = 3_000;

interface HelperConfiguration {
  readonly executable: string | undefined;
  readonly platformVersion: number | null;
  readonly env: NodeJS.ProcessEnv;
}

/** Match the old home-sidecar launch environment without sharing Fleet control keys or credentials. */
export function computerUseHelperConfiguration(serviceEnv: NodeJS.ProcessEnv, development: boolean): HelperConfiguration {
  let executable = serviceEnv.FLEET_COMPUTER_USE_HELPER;
  try {
    if (!executable || !isAbsolute(executable)) executable = undefined;
    else accessSync(executable, constants.X_OK);
  } catch { executable = undefined; }
  const version = Number(serviceEnv.FLEET_COMPUTER_USE_PLATFORM_VERSION);
  const env = sanitizeComputerUseHelperEnvironment(serviceEnv);
  // Preserve the development launcher's native self-check fault injection, never a Console-supplied value.
  if (development && process.env.FLEET_COMPUTER_USE_FAULT) env.FLEET_COMPUTER_USE_FAULT = process.env.FLEET_COMPUTER_USE_FAULT;
  return { executable, platformVersion: executable && Number.isSafeInteger(version) && version > 0 ? version : null, env };
}

type HelperChild = ChildProcessByStdio<Writable, Readable, null>;
type SpawnHelper = (file: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<"pipe", "pipe", "ignore">) => HelperChild;
interface HostOptions {
  readonly platform: DesktopComputerUseHello["platform"];
  readonly hostLabel: () => string;
  readonly helper: HelperConfiguration;
  readonly log: (message: string) => void;
  readonly fetch?: typeof fetch;
  readonly spawn?: SpawnHelper;
}

interface ManagedHost {
  readonly connection: ManagedBrowserConnection;
  readonly lifetime: AbortController;
}

/** The input is the supervisor's proof, never a list of window origins or saved remotes. */
export function createComputerUseHost(options: HostOptions) {
  const managed = new Map<string, ManagedHost>();
  const loggedLegacy = new Set<string>();
  const releasing = new Set<Promise<void>>();
  let stopped = false;

  const releasePasteLease = (child: HelperChild) => {
    const done = new Promise<void>((resolve) => {
      const finish = () => { clearTimeout(deadline); child.off("close", finish); resolve(); };
      const deadline = setTimeout(() => { forceKill(child); finish(); }, PASTE_LEASE_RELEASE_MS);
      child.once("close", finish);
      // Closing stdin (including queued writes) ends the lease. Drain the helper's final reply locally.
      child.stdin.destroy();
      child.stdout.resume();
    });
    releasing.add(done);
    void done.then(() => releasing.delete(done));
  };

  const connect = async ({ connection, lifetime }: ManagedHost) => {
    let failures = 0;
    let legacyFailures = 0;
    while (!lifetime.signal.aborted) {
      const { legacy, healthy } = await runChannel(connection, lifetime.signal, options, releasePasteLease);
      if (lifetime.signal.aborted) break;
      if (legacy && !loggedLegacy.has(connection.key)) {
        loggedLegacy.add(connection.key);
        options.log(`computer use relay unavailable on an older ${connection.accessPath} Console`);
      }
      if (healthy) failures = 0;
      if (!legacy) legacyFailures = 0;
      const delay = legacy ? Math.min(30_000 * 2 ** Math.min(legacyFailures++, 4), 300_000)
        : Math.min(1_000 * 2 ** Math.min(failures++, 5), 30_000);
      await waitToReconnect(delay, lifetime.signal);
    }
  };

  return {
    sync(connections: readonly ManagedBrowserConnection[]): void {
      if (stopped) return;
      // Managed home and WSL both use the loopback listener (WSL through localhost forwarding).
      const next = new Map(connections.filter(({ origin }) => isLoopbackConsoleOrigin(origin)).map((connection) => [connection.key, connection]));
      for (const [key, host] of managed) {
        const arriving = next.get(key);
        const previous = host.connection;
        if (arriving && arriving.origin === previous.origin && arriving.token === previous.token
          && arriving.ownerId === previous.ownerId && arriving.accessPath === previous.accessPath) {
          next.delete(key);
        } else {
          managed.delete(key);
          host.lifetime.abort();
        }
      }
      for (const [key, connection] of next) {
        const host: ManagedHost = { connection, lifetime: new AbortController() };
        managed.set(key, host);
        void connect(host);
      }
    },
    managesOrigin(origin: string): boolean {
      return [...managed.values()].some(({ connection }) => connection.origin === origin);
    },
    async stop(): Promise<void> {
      stopped = true;
      for (const host of managed.values()) host.lifetime.abort();
      managed.clear();
      await Promise.all(releasing);
    },
  };
}

function waitToReconnect(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, delay);
    timer.unref();
    signal.addEventListener("abort", finish, { once: true });
  });
}

function forceKill(child: HelperChild): void {
  try { child.kill("SIGKILL"); } catch { /* Already gone. */ }
}

/** One dedicated native pipe for the clip. The input helper stays free to operate the same window. */
function windowFrames(child: HelperChild, { pid, windowId, processStartedAt }: DesktopComputerRecordTarget) {
  const body = Buffer.from(JSON.stringify({ version: 1, method: "recordWindow", params: { pid, windowId, processStartedAt } }));
  const request = Buffer.concat([Buffer.from(String(body.length).padStart(8, "0")), body]);
  let closed = false;
  let pending: { resolve: (frame: Buffer) => void; reject: (error: Error) => void; timer: NodeJS.Timeout } | undefined;
  const chunks: Buffer[] = [];
  let bytes = 0;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(pending?.timer);
    pending?.reject(new Error("record_capture_failed"));
    pending = undefined;
    chunks.length = 0;
    forceKill(child);
  };
  child.once("close", close);
  child.once("error", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  child.stdout.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (!pending || bytes > DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES) return close();
    chunks.push(chunk);
    const end = chunk.indexOf(10);
    if (end === -1) return;
    if (end !== chunk.length - 1) return close();
    try {
      const reply = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
      if (reply?.version !== 1 || reply.ok !== true || reply.result?.mime !== "image/png" || typeof reply.result.data !== "string") return close();
      const image = Buffer.from(reply.result.data, "base64");
      chunks.length = bytes = 0;
      clearTimeout(pending.timer);
      pending.resolve(image);
      pending = undefined;
    } catch { close(); }
  });
  const capture = () => new Promise<Buffer>((resolve, reject) => {
    if (closed || pending) throw new Error("record_capture_failed");
    pending = { resolve, reject, timer: setTimeout(close, 5_000) };
    child.stdin.write(request);
  });
  return { capture, close };
}

interface RunningHelper {
  readonly child: HelperChild;
  readonly mode: DesktopComputerUseMode;
  spawned: boolean;
}

async function runChannel(
  connection: ManagedBrowserConnection, lifetime: AbortSignal, options: HostOptions,
  releasePasteLease: (child: HelperChild) => void,
): Promise<{ legacy: boolean; healthy: boolean }> {
  const controller = new AbortController();
  const signal = controller.signal;
  const disconnect = () => controller.abort();
  const channel = randomUUID();
  const headers = managedBrowserHeaders(connection);
  const fetchFor = options.fetch ?? globalThis.fetch;
  const spawnHelper: SpawnHelper = options.spawn ?? ((file, args, spawnOptions) => spawn(file, args, { ...spawnOptions, windowsHide: true }));
  const children = new Map<string, RunningHelper>();
  const canRecord = (options.platform === "darwin" || options.platform === "win32") && options.helper.platformVersion === 1 && !!options.helper.executable;
  const recorder = createRecorder();
  let frames: ReturnType<typeof windowFrames> | undefined;
  const atCapacity = () => children.size + Number(!!frames) >= DESKTOP_COMPUTER_USE_MAX_PROCESSES;
  const beforeHello: Exclude<DesktopComputerUseCommand, { op: "ready" }>[] = [];
  let beforeHelloChars = 0;
  const outgoing: { json: string; sent?: () => void }[] = [];
  // Channel UUID, object fields, and the enclosing event array. All queued event JSON is ASCII.
  const envelopeSize = `{"channel":"${channel}","events":[]}`.length;
  let queuedBytes = envelopeSize;
  let ready = false;
  let liveSince: number | null = null;
  let flushing = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(disconnect, 3 * DESKTOP_COMPUTER_USE_HEARTBEAT_MS);
    watchdog.unref();
  };
  signal.addEventListener("abort", () => {
    clearTimeout(watchdog);
    beforeHello.length = 0;
    outgoing.length = 0;
    recorder.dispose();
    frames?.close();
    for (const { child, mode } of children.values()) {
      if (mode === "paste-lease") releasePasteLease(child);
      else forceKill(child);
    }
    children.clear();
  }, { once: true });
  lifetime.addEventListener("abort", disconnect, { once: true });
  armWatchdog();

  const post = async (body: string) => {
    const response = await fetchFor(`${connection.origin}${DESKTOP_COMPUTER_USE_RELAY_PATH}`, {
      method: "POST", headers: { ...browserJsonHeaders(connection.origin), ...headers }, body, redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(POST_TIMEOUT_MS)]),
    });
    void response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw new Error("computer_use_relay_rejected");
  };
  const flush = async (hello?: DesktopComputerUseHello) => {
    flushing = true;
    try {
      if (hello) {
        await post(JSON.stringify({ channel, hello } satisfies DesktopComputerUseRelayBody));
        if (signal.aborted) return;
        liveSince = Date.now();
        for (const command of beforeHello.splice(0)) {
          if (signal.aborted) break;
          handleCommand(command);
        }
      }
      while (!signal.aborted && outgoing.length) {
        const batch = outgoing.splice(0);
        queuedBytes = envelopeSize;
        await post(`{"channel":"${channel}","events":[${batch.map(({ json }) => json).join(",")}]}`);
        if (!signal.aborted) for (const entry of batch) entry.sent?.();
      }
    } catch {
      // No retries on a live channel: we cannot know whether the POST was applied.
      disconnect();
    } finally {
      flushing = false;
    }
  };
  const enqueue = (event: DesktopComputerUseEvent, sent?: () => void) => {
    if (signal.aborted) return;
    const json = JSON.stringify(event);
    queuedBytes += json.length + Number(outgoing.length > 0);
    if (queuedBytes > DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES || outgoing.length >= MAX_QUEUED_EVENTS) {
      disconnect();
      return;
    }
    outgoing.push({ json, ...(sent ? { sent } : {}) });
    if (!flushing) void flush();
  };

  const startHelper = (id: string, mode: DesktopComputerUseMode) => {
    if (children.has(id)) return;
    if (atCapacity()) return enqueue({ op: "error", process: id, reason: "too_many_processes" });
    if (!options.helper.executable) return enqueue({ op: "error", process: id, reason: "helper_missing" });
    let child: HelperChild;
    try {
      child = spawnHelper(options.helper.executable, MODE_ARGS[mode], { env: options.helper.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch {
      return enqueue({ op: "error", process: id, reason: "spawn_failed" });
    }
    const running: RunningHelper = { child, mode, spawned: false };
    children.set(id, running);
    const finish = (event: DesktopComputerUseEvent) => {
      if (children.get(id) !== running) return;
      children.delete(id);
      enqueue(event);
    };
    child.on("error", () => {
      if (!running.spawned) finish({ op: "error", process: id, reason: "spawn_failed" });
      else if (children.get(id) === running) disconnect();
    });
    child.once("spawn", () => {
      running.spawned = true;
      enqueue({ op: "spawned", process: id });
    });
    child.stdin.on("error", () => { /* The helper may close stdin before its last stdout bytes. */ });
    child.stdout.on("error", () => { if (children.get(id) === running) forceKill(child); });
    child.stdout.on("data", (data: Buffer) => {
      if (children.get(id) !== running || signal.aborted) return;
      // Backpressure is per child: do not read unlimited stdout while its network POST is pending.
      child.stdout.pause();
      for (let offset = 0; offset < data.length && !signal.aborted; offset += STDOUT_CHUNK_BYTES) {
        const end = offset + STDOUT_CHUNK_BYTES;
        enqueue({ op: "stdout", process: id, data: data.subarray(offset, end).toString("base64") },
          end >= data.length ? () => { child.stdout.resume(); } : undefined);
      }
    });
    child.once("close", (code) => finish({ op: "exit", process: id, code }));
  };

  const record = async ({ command, request, target }: Extract<DesktopComputerUseCommand, { op: "record" }>) => {
    try {
      if (!canRecord) throw new Error("record_unavailable");
      // The recorder admits a single active job. Spawn lazily, only after admission.
      const reply = await recorder.run(command, async () => {
        if (signal.aborted || !target || !options.helper.executable) throw new Error("record_no_target");
        if (!frames) {
          if (atCapacity()) throw new Error("record_busy");
          const child = spawnHelper(options.helper.executable, MODE_ARGS.platform, { env: options.helper.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
          frames = windowFrames(child, target);
        }
        return frames.capture();
      }, () => { frames?.close(); frames = undefined; });
      enqueue({ op: "record", request, reply });
    } catch (error) {
      enqueue({ op: "record", request, error: error instanceof Error && /^record_[a-z_]{1,80}$/u.test(error.message) ? error.message : "record_capture_failed" });
    }
  };
  const handleCommand = (command: Exclude<DesktopComputerUseCommand, { op: "ready" }>) => {
    if (command.op === "record") return void record(command);
    if (command.op === "spawn") return startHelper(command.process, command.mode);
    const running = children.get(command.process);
    if (!running) return;
    const { child } = running;
    if (command.op === "kill") return forceKill(child);
    if (child.stdin.destroyed || child.stdin.writableEnded) return;
    if (command.op === "stdin-end") { child.stdin.end(); return; }
    const bytes = Buffer.from(command.data, "base64");
    if (child.stdin.writableLength + bytes.length > DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES) return disconnect();
    child.stdin.write(bytes);
  };
  const onFrame = (frame: string) => {
    const command = parseDesktopSseFrame(frame, DESKTOP_COMPUTER_USE_EVENT, (value) => isDesktopComputerUseCommand(value) ? value : null);
    if (!command) return;
    if (command.op === "ready") {
      if (ready || command.channel !== channel) return disconnect();
      ready = true;
      void flush({
        relayVersion: DESKTOP_COMPUTER_USE_RELAY_VERSION, platform: options.platform, osRelease: release(),
        ...(canRecord ? { recording: true } : {}),
        hostLabel: options.hostLabel() || null, accessPath: connection.accessPath === "wsl" ? "wsl" : "loopback",
        helper: { available: options.helper.executable !== undefined, platformVersion: options.helper.platformVersion },
      });
    } else if (!ready) {
      disconnect();
    } else if (liveSince === null) {
      // SSE commands can arrive before the hello POST response. Don't execute them until it succeeds.
      beforeHelloChars += frame.length;
      if (beforeHelloChars > DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES || beforeHello.length >= MAX_QUEUED_EVENTS) disconnect();
      else beforeHello.push(command);
    } else {
      handleCommand(command);
    }
  };

  let legacy = false;
  try {
    const url = new URL(DESKTOP_COMPUTER_USE_EVENTS_PATH, connection.origin);
    url.searchParams.set("channel", channel);
    const response = await fetchFor(url, {
      headers: { ...headers, Accept: "text/event-stream", Origin: connection.origin }, redirect: "error", signal,
    });
    legacy = response.status === 404;
    if (response.ok && response.body && response.headers.get("content-type")?.startsWith("text/event-stream")) {
      await consumeDesktopSse(response.body, signal, DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES, onFrame, () => { if (ready) armWatchdog(); });
    } else {
      void response.body?.cancel().catch(() => undefined);
    }
  } catch { /* A closed or rejected stream must be replaced; don't include URLs or payloads in logs. */ }
  finally {
    disconnect();
    lifetime.removeEventListener("abort", disconnect);
  }
  return { legacy, healthy: liveSince !== null && Date.now() - liveSince >= DESKTOP_COMPUTER_USE_HEARTBEAT_MS };
}
