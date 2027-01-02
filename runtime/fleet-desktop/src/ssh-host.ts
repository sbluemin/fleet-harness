import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import type { HomeTunnel } from "@fleet-console/protocol/desktop/home-use";

import { archiveArguments, type WslHost, type WslPipeSource, type WslRunResult } from "./wsl-host.js";

/**
 * The one place Desktop talks to a server over SSH. It runs the system `ssh`, so the person's `~/.ssh/config`, keys and
 * agent apply as they do in a terminal; Fleet stores none of them and never asks for a password (`BatchMode`).
 *
 * Each server gets one command connection that stays open, plus one tunnel to its Console. Both run a remote command
 * that ends when its input closes, so a Desktop that dies leaves no `ssh` behind, and neither keeps the Console alive
 * or ends it.
 */
export type SshFailure = "host-unknown" | "host-changed" | "auth" | "not-found" | "unreachable" | "failed";

export class SshError extends Error {
  constructor(readonly failure: SshFailure, detail = "") { super(`ssh_${failure.replace("-", "_")}${detail ? `: ${detail}` : ""}`); }
}

export interface SshDestination {
  /** What the person typed, normalised. It identifies the server in the registry and in every call below. */
  readonly address: string;
  readonly host: string;
  readonly user: string | null;
  readonly port: number | null;
}

export interface SshConfigHost { readonly address: string; readonly detail: string | null; }

export interface SshHostOptions {
  readonly ssh?: string;
  readonly tar?: string;
  /** Extra arguments before the destination. Tests and development runs point `-F` at a file of their own. */
  readonly extraArguments?: readonly string[];
  readonly log?: (message: string) => void;
  /** A connection opened or ended; the caller looks again. */
  readonly onChange?: () => void;
  readonly targets: () => readonly string[];
}

const HOST = /^(?:[A-Za-z0-9_](?:[A-Za-z0-9._-]{0,252})|\[[0-9A-Fa-f:.]{2,45}(?:%[A-Za-z0-9]+)?\])$/u;
const USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/u;
const QUOTE_FREE = /^[A-Za-z0-9 _./:=@&>|+-]+$/u;
const CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000];
const READY = "__FLEET_READY__";
const MAX_PORTS = 16;
const PORT_WATCH_MS = 60_000;
const SILENT_PORT_MS = 10 * 60_000;

/** Reads `build-box`, `dev@host`, `dev@host:2222`, `ssh://dev@host:2222` or a pasted `ssh dev@host`. Never an option. */
export function parseSshDestination(input: string): SshDestination | null {
  const text = input.trim().replace(/^ssh\s+/u, "").replace(/^ssh:\/\//u, "").replace(/\/$/u, "");
  const row = /^(?:([^@\s]+)@)?(\[[^\]]+\]|[^:\s@]+)(?::(\d{1,5}))?$/u.exec(text);
  if (!row) return null;
  const [, user = null, host, rawPort] = row;
  const port = rawPort === undefined ? null : Number(rawPort);
  if (!HOST.test(host!) || (user !== null && !USER.test(user)) || (port !== null && (port < 1 || port > 65535))) return null;
  return { address: `${user ? `${user}@` : ""}${host}${port === null ? "" : `:${port}`}`, host: host!.replace(/^\[|\]$/gu, ""), user, port };
}

/** Whether a server on this computer already answers at localhost, on either address. */
async function answers(port: number): Promise<boolean> {
  const tried = await Promise.all(["127.0.0.1", "::1"].map((host) => new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (value: boolean): void => { socket.destroy(); resolve(value); };
    socket.setTimeout(500, () => finish(false)).once("connect", () => finish(true)).once("error", () => finish(false));
  })));
  return tried.includes(true);
}

/** The named servers in `~/.ssh/config`, read as text: listing connects to nothing and runs no `Match exec`. */
export function readSshConfigHosts(home = os.homedir()): readonly SshConfigHost[] {
  const directory = path.join(home, ".ssh");
  const found = new Map<string, { host?: string; user?: string }>();
  const read = (file: string, depth: number): void => {
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); } catch { return; }
    let block: { host?: string; user?: string }[] = [];
    for (const line of text.split(/\r?\n/u)) {
      const row = /^\s*([A-Za-z]+)(?:\s+|\s*=\s*)(.+?)\s*$/u.exec(line);
      if (!row) continue;
      const keyword = row[1]!.toLowerCase();
      const values = row[2]!.match(/"[^"]*"|\S+/gu)?.map((value) => value.replace(/^"|"$/gu, "")) ?? [];
      if (keyword === "match") block = [];
      else if (keyword === "host") {
        block = values.filter((name) => /^[^*?!]+$/u.test(name) && parseSshDestination(name)?.address === name).map((name) => {
          const entry = found.get(name) ?? {};
          found.set(name, entry);
          return entry;
        });
      } else if (keyword === "include" && depth < 4) {
        for (const pattern of values) {
          const target = pattern.startsWith("~/") ? path.join(home, pattern.slice(2)) : path.isAbsolute(pattern) ? pattern : path.join(directory, pattern);
          let files: string[] = [];
          try { files = fs.globSync(target).sort(); } catch { /* An unreadable include lists nothing. */ }
          for (const included of files) read(included, depth + 1);
        }
      } else if (keyword === "hostname") for (const entry of block) entry.host ??= values[0]!;
      else if (keyword === "user") for (const entry of block) entry.user ??= values[0]!;
    }
  };
  read(path.join(directory, "config"), 0);
  // Code hosts take `git` over SSH and give no account to run a Console in.
  return [...found].filter(([, entry]) => entry.user !== "git" && !/^(?:.+\.)?(?:github|gitlab|bitbucket)\.(?:com|org)$/iu.test(entry.host ?? ""))
    .map(([address, { host, user }]) => ({ address, detail: host || user ? `${user ? `${user}@` : ""}${host ?? address}` : null }));
}

export function classifySshFailure(stderr: string): SshFailure {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|host key for .+ has changed/iu.test(stderr)) return "host-changed";
  if (/host key verification failed|host key is known for/iu.test(stderr)) return "host-unknown";
  if (/permission denied \(|permission denied, please|too many authentication failures|no supported authentication methods/iu.test(stderr)) return "auth";
  if (/could not resolve hostname|name or service not known|nodename nor servname|no such host is known/iu.test(stderr)) return "not-found";
  if (/timed out|connection refused|no route to host|unreachable|connection reset|connection closed|closed by remote|broken pipe|not responding|kex_exchange_identification/iu.test(stderr)) return "unreachable";
  return "failed";
}

interface Pending { readonly script: string; readonly timeoutMs: number; readonly settle: (result: WslRunResult) => void; }

/** One `ssh` running `sh`, fed scripts one at a time. Each answer ends with a marker nothing in the script can know. */
class CommandChannel {
  private readonly queue: Pending[] = [];
  private active: { readonly mark: string; readonly entry: Pending; timer: ReturnType<typeof setTimeout> } | null = null;
  private out = "";
  private err = "";
  private ended = false;

  constructor(private readonly child: ChildProcess, private readonly onEnd: (stderr: string) => void) {
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { this.out += chunk; this.settle(); });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { this.err += chunk; this.settle(); });
    child.stdin!.on("error", () => { /* The connection ended; `close` tells. */ });
    child.on("error", (error) => this.end(error.message));
    child.on("close", () => this.end());
  }

  run(script: string, timeoutMs: number): Promise<WslRunResult> {
    return new Promise((settle) => {
      if (this.ended) { settle({ code: null, stdout: "", stderr: "ssh_connection_ended" }); return; }
      this.queue.push({ script, timeoutMs, settle });
      this.next();
    });
  }

  close(): void { this.child.kill(); this.end(); }

  private next(): void {
    if (this.active || this.ended) return;
    const entry = this.queue.shift();
    if (!entry) return;
    const mark = `__FLEET_${randomBytes(12).toString("hex")}__`;
    this.out = "";
    this.err = "";
    // A command that outlives its budget holds the shell, so the connection goes with it. Nothing on the server is hunted.
    const timer = setTimeout(() => { this.err += "\nssh_command_timed_out"; this.close(); }, entry.timeoutMs);
    this.active = { mark, entry, timer };
    this.child.stdin!.write(`sh -s <<'${mark}'\n${entry.script}\n${mark}\nprintf '\\n${mark} %s\\n' "$?"; printf '\\n${mark}\\n' >&2\n`);
  }

  private settle(): void {
    const active = this.active;
    if (!active) return;
    const done = new RegExp(`\\n${active.mark} (\\d+)\\n`, "u").exec(this.out);
    const errAt = this.err.indexOf(`\n${active.mark}\n`);
    if (!done || errAt < 0) return;
    clearTimeout(active.timer);
    this.active = null;
    active.entry.settle({ code: Number(done[1]), stdout: this.out.slice(0, done.index), stderr: this.err.slice(0, errAt) });
    this.next();
  }

  private end(note = ""): void {
    if (this.ended) return;
    this.ended = true;
    const stderr = `${this.err}${note}`;
    if (this.active) { clearTimeout(this.active.timer); this.active.entry.settle({ code: null, stdout: this.out, stderr }); this.active = null; }
    for (const entry of this.queue.splice(0)) entry.settle({ code: null, stdout: "", stderr: "ssh_connection_ended" });
    this.onEnd(stderr);
  }
}

interface ForwardedPort { child: ChildProcess | null; silentSince: number | null; readonly opening: Promise<number>; }
interface Tunnel { readonly child: ChildProcess; readonly remotePort: number; readonly localPort: number; }
interface Server {
  channel: CommandChannel | null;
  opening: Promise<void> | null;
  tunnel: Tunnel | null;
  forwarding: Promise<number> | null;
  /** Kept across reconnects so the screen's connection does not have to move. */
  localPort: number | null;
  /** Development servers forwarded now, by their port on the machine. */
  readonly ports: Map<number, ForwardedPort>;
  /** Where each one was last, so an open tab keeps its address after a reconnect. */
  readonly portChoices: Map<number, number>;
  failure: SshFailure | null;
  attempts: number;
  retry: ReturnType<typeof setTimeout> | null;
}

export interface SshHost extends WslHost {
  /** Opens the command connection, or throws the {@link SshError} that says why not. */
  open(address: string): Promise<void>;
  isOpen(address: string): boolean;
  /** Why the last attempt failed, or null while connected or never tried. */
  failure(address: string): SshFailure | null;
  /** Keeps trying in the background until the server is connected, dropped, or needs the person. */
  keep(address: string): void;
  /** The loopback port here that reaches `remotePort` on the server's loopback. */
  forward(address: string, remotePort: number): Promise<number>;
  /** Reaches a development server on the machine's localhost from this computer's. */
  openPort(address: string, requested: number): Promise<HomeTunnel>;
  closePorts(address: string): void;
  /** Drops what a sleep or a network change left half-open and connects again at once. */
  reconnectAll(): void;
  /** The same for one server, because the person asked. Ends once it is connected, and fails with the reason if not. */
  reconnect(address: string): Promise<void>;
  drop(address: string): void;
  dropAll(): void;
  /** The key a server shows, read without signing in. */
  hostKey(address: string): Promise<SshHostKey>;
  /** The name the server's key is filed under, as `ssh-keygen -R` takes it. */
  knownHostName(address: string): Promise<string>;
  /** Adds a key the person confirmed to their own known_hosts file. */
  trust(address: string, key: SshHostKey): Promise<void>;
}

export interface SshHostKey { readonly fingerprint: string; readonly line: string; }

export function createSshHost(options: SshHostOptions): SshHost {
  const windows = process.platform === "win32";
  const system = path.join(process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows", "System32");
  const bundled = path.join(system, "OpenSSH", "ssh.exe");
  const ssh = options.ssh ?? (windows ? (fs.existsSync(bundled) ? bundled : "ssh.exe") : "ssh");
  const tar = options.tar ?? (windows ? path.join(system, "tar.exe") : "tar");
  const servers = new Map<string, Server>();
  const log = options.log ?? (() => undefined);

  const server = (address: string): Server => {
    let entry = servers.get(address);
    if (!entry) servers.set(address, entry = { channel: null, opening: null, tunnel: null, forwarding: null, localPort: null, ports: new Map(), portChoices: new Map(), failure: null, attempts: 0, retry: null });
    return entry;
  };

  /** `accept-new` never appears here: an unknown or changed key always stops the connection. */
  function argumentsFor(address: string, extra: readonly string[], command: readonly string[]): string[] {
    const target = parseSshDestination(address);
    if (!target) throw new SshError("failed", "destination_invalid");
    return [
      ...(options.extraArguments ?? []), "-T",
      ...["BatchMode=yes", "ConnectTimeout=10", "ServerAliveInterval=10", "ServerAliveCountMax=3", "ControlMaster=no", "ControlPath=none",
        "RemoteCommand=none", "ForwardAgent=no", "ForwardX11=no", "PermitLocalCommand=no", ...extra].flatMap((option) => ["-o", option]),
      ...(target.port === null ? [] : ["-p", String(target.port)]), ...(target.user === null ? [] : ["-l", target.user]),
      "--", target.host, ...command,
    ];
  }
  const start = (args: readonly string[]): ChildProcess => spawn(ssh, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const STRICT = "StrictHostKeyChecking=yes";

  async function open(address: string): Promise<void> {
    const entry = server(address);
    if (entry.channel) return;
    entry.opening ??= (async () => {
      if (entry.retry) { clearTimeout(entry.retry); entry.retry = null; }
      let stderr = "";
      const channel = new CommandChannel(start(argumentsFor(address, [STRICT, "ClearAllForwardings=yes"], ["sh"])), (text) => {
        stderr = text;
        if (entry.channel !== channel) return;
        entry.channel = null;
        closePorts(address);
        log(`ssh ${address} ended`);
        options.onChange?.();
        keep(address);
      });
      const hello = await channel.run("echo ready", CONNECT_TIMEOUT_MS);
      if (hello.code !== 0 || !hello.stdout.includes("ready")) {
        channel.close();
        const failure = classifySshFailure(`${hello.stderr}${stderr}`);
        entry.failure = failure;
        log(`ssh ${address} ${failure}`);
        throw new SshError(failure);
      }
      if (servers.get(address) !== entry) { channel.close(); throw new SshError("failed", "dropped"); }
      entry.channel = channel;
      entry.failure = null;
      entry.attempts = 0;
      options.onChange?.();
    })().finally(() => { entry.opening = null; });
    return entry.opening;
  }

  function keep(address: string): void {
    const entry = server(address);
    if (entry.channel || entry.opening || entry.retry || !options.targets().includes(address)) return;
    // These wait for the person: trying again on a timer would only fill the server's log with refused sign-ins.
    if (entry.failure === "auth" || entry.failure === "host-changed" || entry.failure === "host-unknown") return;
    const delay = entry.attempts === 0 && entry.failure === null ? 0 : RECONNECT_DELAYS_MS[Math.min(entry.attempts, RECONNECT_DELAYS_MS.length - 1)]!;
    entry.attempts += 1;
    entry.retry = setTimeout(() => {
      entry.retry = null;
      open(address).catch(() => { options.onChange?.(); keep(address); });
    }, delay);
    entry.retry.unref?.();
  }

  /** One `ssh` that only forwards. `taken`: an address it should listen on here is in use. */
  async function startForward(address: string, localPort: number, forwards: readonly string[], exact = false): Promise<{ readonly child: ChildProcess; readonly result: "ready" | "taken" | "no-address" | SshFailure }> {
    const child = start(argumentsFor(address, [STRICT, `ExitOnForwardFailure=${exact ? "yes" : "no"}`], [`echo ${READY}; exec cat`]).toSpliced(0, 0, ...forwards.flatMap((forward) => ["-L", forward])));
    const result = await new Promise<"ready" | "taken" | "no-address" | SshFailure>((resolve) => {
      let out = "";
      let err = "";
      const timer = setTimeout(() => { child.kill(); resolve("unreachable"); }, CONNECT_TIMEOUT_MS);
      const finish = (value: "ready" | "taken" | "no-address" | SshFailure): void => { clearTimeout(timer); resolve(value); };
      child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { err = (err + chunk).slice(-4_000); });
      child.stdin!.on("error", () => undefined);
      // Forwards are set up before the command runs, so by now a port that could not be bound has been reported.
      child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
        if (!(out = (out + chunk).slice(-4_000)).includes(READY)) return;
        finish(new RegExp(`(?:port:? |\\]?:)${localPort}\\b`, "u").test(err) ? "taken" : "ready");
      });
      child.on("error", () => finish("failed"));
      child.on("close", () => finish(/address already in use|permission denied\s*$|cannot bind/imu.test(err) && /bind \[/iu.test(err) ? "taken"
        : /local forwarding|cannot listen to port/iu.test(err) ? "no-address" : classifySshFailure(err)));
    });
    return { child, result };
  }

  async function openTunnel(address: string, entry: Server, remotePort: number): Promise<number> {
    // The address the screen already has, then the server's own port, then anywhere. ssh itself says which one is taken.
    const ports = [...new Set([entry.localPort, remotePort >= 1024 ? remotePort : null, ...Array.from({ length: 6 }, () => randomInt(20_000, 60_000))])];
    for (const localPort of ports) {
      if (localPort === null) continue;
      const { child, result } = await startForward(address, localPort, [`127.0.0.1:${localPort}:127.0.0.1:${remotePort}`]);
      if (result === "ready") {
        const tunnel: Tunnel = { child, remotePort, localPort };
        entry.tunnel = tunnel;
        entry.localPort = localPort;
        child.on("close", () => {
          if (entry.tunnel !== tunnel) return;
          entry.tunnel = null;
          log(`ssh tunnel ${address} ended`);
          options.onChange?.();
        });
        return localPort;
      }
      child.kill();
      if (result !== "taken") throw new SshError(result === "no-address" ? "failed" : result);
      if (entry.localPort === localPort) entry.localPort = null;
    }
    throw new SshError("failed", "no_local_port");
  }

  async function forward(address: string, remotePort: number): Promise<number> {
    const entry = server(address);
    while (entry.forwarding) await entry.forwarding.catch(() => undefined);
    if (entry.tunnel?.remotePort === remotePort) return entry.tunnel.localPort;
    // The Console came back on another port; the old tunnel leads nowhere.
    const stale = entry.tunnel;
    entry.tunnel = null;
    if (stale) { stale.child.kill(); await new Promise((resolve) => stale.child.exitCode === null && stale.child.signalCode === null ? stale.child.once("close", resolve) : resolve(null)); }
    entry.forwarding = openTunnel(address, entry, remotePort).finally(() => { entry.forwarding = null; });
    return entry.forwarding;
  }

  async function listenFor(address: string, entry: Server, remotePort: number, port: ForwardedPort): Promise<number> {
    // Where it was before, then the server's own port, then anywhere.
    const choices = new Set([entry.portChoices.get(remotePort) ?? null, remotePort >= 1024 ? remotePort : null, ...Array.from({ length: 6 }, () => randomInt(20_000, 60_000))]);
    for (const localPort of choices) {
      if (localPort === null || await answers(localPort)) continue;
      // Both addresses or none: with one of them in someone else's hands, localhost could lead to either server.
      const at = (host: string): string => `${host}:${localPort}:localhost:${remotePort}`;
      let { child, result } = await startForward(address, localPort, [at("127.0.0.1"), at("[::1]")], true);
      // Without IPv6 here, or with ssh told not to use it, only the one address exists for localhost. One in use is another matter.
      if (result === "no-address" && !await answers(localPort)) ({ child, result } = await startForward(address, localPort, [at("127.0.0.1")], true));
      // The person may have turned the tunnel off while ssh was still connecting.
      if (result === "ready" && entry.ports.get(remotePort) === port) {
        port.child = child;
        entry.portChoices.set(remotePort, localPort);
        child.on("close", () => { if (entry.ports.get(remotePort) === port) entry.ports.delete(remotePort); });
        log(`ssh port ${remotePort} of ${address} is at ${localPort}`);
        return localPort;
      }
      child.kill();
      if (result !== "taken" && result !== "no-address") throw new SshError(result === "ready" ? "failed" : result, "port_not_forwarded");
    }
    throw new SshError("failed", "no_local_port");
  }

  /**
   * Development servers of the machine, each at this computer's localhost on its own port. Only ports an agent or the
   * person asked for are open, on the two loopback addresses, so no other computer reaches them.
   *
   * ssh binds beside a server that listens on one of the two addresses, or on all of them, without an error. This
   * computer's own localhost would then lead to the machine, so a port that answers here is left alone.
   */
  async function openPort(address: string, requested: number): Promise<HomeTunnel> {
    const entry = server(address);
    // An address this gave out before, opened again: its port is this computer's, not the machine's.
    const remotePort = entry.ports.has(requested) ? requested : [...entry.portChoices].find(([, localPort]) => localPort === requested)?.[0] ?? requested;
    const known = entry.ports.get(remotePort);
    if (known) return { port: await known.opening, remote: remotePort, fresh: false };
    if (entry.ports.size >= MAX_PORTS) throw new SshError("failed", "too_many_ports");
    const port: ForwardedPort = { child: null, silentSince: null, opening: Promise.resolve().then(() => listenFor(address, entry, remotePort, port)) };
    entry.ports.set(remotePort, port);
    watchPorts();
    try { return { port: await port.opening, remote: remotePort, fresh: true }; }
    catch (error) {
      if (entry.ports.get(remotePort) === port) entry.ports.delete(remotePort);
      throw error;
    }
  }

  function closePorts(address: string): void {
    const entry = servers.get(address);
    if (!entry) return;
    const open = [...entry.ports.values()];
    entry.ports.clear();
    for (const { child } of open) child?.kill();
  }

  /** Closes a port some time after its server on the machine ended, so it does not stand in the way of one on this computer. */
  function watchPorts(): void {
    portWatch ??= setInterval(() => {
      const busy = [...servers].filter(([, entry]) => entry.ports.size > 0);
      if (busy.length === 0) { clearInterval(portWatch!); portWatch = null; }
      for (const [address, entry] of busy) void entry.channel?.run("cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; :", DEFAULT_TIMEOUT_MS).then(({ code, stdout }) => {
        if (code !== 0 || !stdout.includes("local_address")) return;
        const listening = new Set([...stdout.matchAll(/^\s*\d+: [0-9A-F]+:([0-9A-F]{4}) \S+ 0A /gmu)].map(([, port]) => Number.parseInt(port!, 16)));
        for (const [remotePort, port] of entry.ports) {
          if (!port.child || listening.has(remotePort)) { port.silentSince = null; continue; }
          port.silentSince ??= Date.now();
          if (Date.now() - port.silentSince < SILENT_PORT_MS) continue;
          entry.ports.delete(remotePort);
          port.child.kill();
          log(`ssh port ${remotePort} of ${address} closed: nothing listens there any more`);
        }
      });
    }, PORT_WATCH_MS);
    portWatch.unref?.();
  }
  let portWatch: ReturnType<typeof setInterval> | null = null;

  function drop(address: string): void {
    const entry = servers.get(address);
    if (!entry) return;
    closePorts(address);
    servers.delete(address);
    if (entry.retry) clearTimeout(entry.retry);
    const { channel, tunnel } = entry;
    entry.channel = null;
    entry.tunnel = null;
    channel?.close();
    tunnel?.child.kill();
  }

  /** Drops the connection but keeps the address the screen already has. */
  function renew(address: string): void {
    const before = servers.get(address);
    drop(address);
    const entry = server(address);
    entry.localPort = before?.localPort ?? null;
    for (const [remotePort, localPort] of before?.portChoices ?? []) entry.portChoices.set(remotePort, localPort);
  }

  function reconnectAll(): void {
    for (const address of [...servers.keys()]) {
      renew(address);
      keep(address);
    }
    options.onChange?.();
  }

  async function reconnect(address: string): Promise<void> {
    renew(address);
    try { await open(address); } catch (error) {
      options.onChange?.();
      keep(address);
      throw error;
    }
  }

  async function run(args: readonly string[], source: WslPipeSource, timeoutMs: number): Promise<WslRunResult> {
    return new Promise((resolve) => {
      const child = start(args);
      const feeder = "archive" in source ? spawn(tar, archiveArguments(source), { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }) : null;
      let out = "";
      let err = "";
      let settled = false;
      const finish = (code: number | null, note = ""): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        feeder?.kill();
        resolve({ code, stdout: out, stderr: `${err}${note}` });
      };
      const timer = setTimeout(() => { child.kill(); finish(null, "\nssh_command_timed_out"); }, timeoutMs);
      child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { out += chunk; });
      child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { err += chunk; });
      child.on("error", (error) => finish(null, `\n${error.message}`));
      child.on("close", (code) => finish(code));
      child.stdin!.on("error", () => { /* The command ended before it read everything; its exit code tells. */ });
      if (feeder) { feeder.on("error", () => child.stdin!.end()); feeder.stdout!.pipe(child.stdin!); }
      else fs.createReadStream((source as { readonly file: string }).file).on("error", () => child.stdin!.end()).pipe(child.stdin!);
    });
  }

  /** The value of one `ssh -G` line: the configuration ssh itself resolves for this server. */
  async function resolved(address: string, name: string): Promise<string | null> {
    const child = start(argumentsFor(address, [], []).toSpliced(0, 0, "-G"));
    child.stdin!.end();
    let out = "";
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { out += chunk; });
    await new Promise((resolve) => { child.on("close", resolve); child.on("error", resolve); });
    return new RegExp(`^${name} (.+)$`, "mu").exec(out)?.[1]?.trim() ?? null;
  }

  async function hostKey(address: string): Promise<SshHostKey> {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "fleet-ssh-key-"));
    try {
      const file = path.join(directory, "known_hosts");
      const quoted = (target: string): string => `"${target.replace(/\\/gu, "/")}"`;
      // The key goes to a file of our own and no sign-in is offered, so an unconfirmed server learns nothing.
      const child = start(argumentsFor(address, ["StrictHostKeyChecking=accept-new", `UserKnownHostsFile=${quoted(file)}`, `GlobalKnownHostsFile=${quoted(path.join(directory, "none"))}`,
        "UpdateHostKeys=no", "PreferredAuthentications=none", "PubkeyAuthentication=no", "ClearAllForwardings=yes"], ["true"]));
      let err = "";
      child.stdin!.end();
      child.stdout!.resume();
      child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { err += chunk; });
      const timer = setTimeout(() => child.kill(), CONNECT_TIMEOUT_MS);
      await new Promise((resolve) => { child.on("close", resolve); child.on("error", resolve); });
      clearTimeout(timer);
      const line = (await fs.promises.readFile(file, "utf8").catch(() => "")).split(/\r?\n/u).find((row) => row.trim() !== "");
      const key = line?.split(" ")[2];
      if (!line || !key) { const failure = classifySshFailure(err); throw new SshError(failure === "auth" || failure === "host-unknown" ? "failed" : failure); }
      return { line, fingerprint: `SHA256:${createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/u, "")}` };
    } finally { await fs.promises.rm(directory, { recursive: true, force: true }); }
  }

  async function trust(address: string, key: SshHostKey): Promise<void> {
    const configured = (await resolved(address, "userknownhostsfile"))?.match(/"[^"]+"|\S+/u)?.[0]?.replace(/^"|"$/gu, "") ?? "~/.ssh/known_hosts";
    const file = configured.replace(/^~(?=[\\/])/u, () => os.homedir());
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const before = await fs.promises.readFile(file, "utf8").catch(() => "");
    await fs.promises.appendFile(file, `${before === "" || before.endsWith("\n") ? "" : "\n"}${key.line}\n`, { mode: 0o600 });
    server(address).failure = null;
  }

  async function knownHostName(address: string): Promise<string> {
    const target = parseSshDestination(address);
    const alias = await resolved(address, "hostkeyalias");
    if (alias && alias !== "none") return alias;
    const name = await resolved(address, "hostname") ?? target?.host ?? address;
    const port = await resolved(address, "port");
    return port === null || port === "22" ? name : `"[${name}]:${port}"`;
  }

  async function sh(address: string, _user: string | null, script: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<WslRunResult> {
    try { await open(address); } catch (error) { return { code: null, stdout: "", stderr: error instanceof Error ? error.message : String(error) }; }
    const channel = servers.get(address)?.channel;
    return channel ? channel.run(script, timeoutMs) : { code: null, stdout: "", stderr: "ssh_connection_ended" };
  }

  const listDistros = async () => options.targets().map((name) => ({ name, running: servers.get(name)?.channel != null, version: null }));
  return {
    open, keep, forward, openPort, closePorts, drop, reconnectAll, reconnect, hostKey, knownHostName, trust, sh, listDistros, distros: listDistros,
    isOpen: (address) => servers.get(address)?.channel != null,
    failure: (address) => servers.get(address)?.failure ?? null,
    dropAll: () => { for (const address of [...servers.keys()]) drop(address); },
    async pipe(address, _user, source, command, timeoutMs = DEFAULT_TIMEOUT_MS) {
      if (!QUOTE_FREE.test(command)) throw new Error("ssh_command_invalid");
      return run(argumentsFor(address, [STRICT, "ClearAllForwardings=yes"], [`exec sh -c '${command}'`]), source, timeoutMs);
    },
    windowsPath() { throw new Error("ssh_has_no_local_path"); },
  };
}
