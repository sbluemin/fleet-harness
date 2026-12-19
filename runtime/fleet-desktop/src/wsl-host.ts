import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import path from "node:path";

/**
 * The one place Desktop talks to WSL. Everything here goes through `wsl.exe`, so a command acts inside one
 * distribution as one Linux user; nothing here ends a distribution (`--terminate`, `--shutdown`) or reads a Linux pid
 * as a Windows one.
 */
export interface WslDistro {
  readonly name: string;
  /** `wsl.exe --list --verbose` says Running. Asking never starts a distribution. */
  readonly running: boolean;
  readonly version: 1 | 2 | null;
}

export interface WslRunResult { readonly code: number | null; readonly stdout: string; readonly stderr: string; }

/**
 * What `pipe` feeds a command. A `file` goes in as it is. An `archive` is read by Windows `tar.exe`, because a minimal
 * distribution has no xz: with `member`, only that member's contents arrive; otherwise a plain tar stream of the
 * archive arrives, without the `exclude` member when one is named.
 */
export type WslPipeSource =
  | { readonly file: string }
  | { readonly archive: string; readonly member: string }
  | { readonly archive: string; readonly exclude?: string };

export interface WslHost {
  /** The distributions `wsl.exe` lists; none when it could not list them. */
  distros(): Promise<readonly WslDistro[]>;
  /** Like `distros`, but null when `wsl.exe` could not list them (an error, a non-zero exit, or no answer in time). */
  listDistros(): Promise<readonly WslDistro[] | null>;
  /** True only when `wsl.exe --status` definitively reports WSL 2 virtualization/platform unavailability. Starts no distro. */
  wsl2Unavailable?(): Promise<boolean>;
  /** Runs a POSIX sh script, handed over on stdin so no quoting crosses `wsl.exe`. Starts a stopped distribution. */
  sh(distro: string, user: string | null, script: string, timeoutMs?: number): Promise<WslRunResult>;
  /** Pipes a Windows-side file into `command` inside the distribution. `command` travels as an argument and must be free of quotes. */
  pipe(distro: string, user: string, source: WslPipeSource, command: string, timeoutMs?: number): Promise<WslRunResult>;
  /** The Windows path of a file inside a running distribution. Touching it starts a stopped distribution. */
  windowsPath(distro: string, linuxPath: string): string;
}

const DISTRO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
/** Utility distributions other products keep for themselves; they have no user to run a Console as. */
const UTILITY_DISTRO = /^(docker-desktop|rancher-desktop)/u;
export const WSL_LIST_TIMEOUT_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const QUOTE_FREE = /^[A-Za-z0-9 _./:=@&>|+-]+$/u;

export function isUsableWslDistroName(name: string): boolean {
  return DISTRO_NAME.test(name) && !UTILITY_DISTRO.test(name);
}

/**
 * Locale-independent markers emitted by `wsl.exe --status` when WSL 2 cannot start
 * (hardware/nested virtualization disabled or Virtual Machine Platform missing).
 */
const WSL2_UNAVAILABLE_STATUS =
  /aka\.ms\/enablevirtualization|wsl\.exe\s+--install\s+--no-distribution|\b(?:HCS_E_HYPERV_NOT_INSTALLED|WSL_E_HYPERV_NOT_PRESENT|WSL_E_VIRTUALIZATION_NOT_ENABLED|0x80370102)\b/iu;

export function decodeWslText(buf: Buffer): string {
  // wsl.exe writes UTF-16LE by default (ASCII paired with 0x00) and UTF-8 when WSL_UTF8=1.
  if (buf.length >= 2 && buf.includes(0)) {
    return buf.toString("utf16le").replace(/^\uFEFF/u, "").replace(/\u0000/gu, "");
  }
  return buf.toString("utf8").replace(/^\uFEFF/u, "");
}

export function isWsl2UnavailableStatus(output: string): boolean {
  return WSL2_UNAVAILABLE_STATUS.test(output.replace(/\u0000/gu, ""));
}

/** `NAME STATE VERSION` rows; the default distribution's row starts with `*`. */
export function parseWslDistroList(output: string): readonly WslDistro[] {
  const distros: WslDistro[] = [];
  for (const line of output.replace(/\u0000/gu, "").split(/\r?\n/u).slice(1)) {
    const row = /^\*?\s*(\S+)\s+(\S+)\s+(\d)\s*$/u.exec(line);
    if (!row || !isUsableWslDistroName(row[1]!)) continue;
    distros.push({ name: row[1]!, running: row[2] === "Running", version: row[3] === "1" ? 1 : row[3] === "2" ? 2 : null });
  }
  return distros;
}

/** Windows `tar.exe` (bsdtar) arguments that write what {@link WslPipeSource} promises to stdout. */
export function archiveArguments(source: { readonly archive: string; readonly member?: string; readonly exclude?: string }): string[] {
  if (source.member !== undefined) return ["-xOf", source.archive, source.member];
  return ["-cf", "-", ...(source.exclude === undefined ? [] : ["--exclude", source.exclude]), `@${source.archive}`];
}

export function createWslHost(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): WslHost | null {
  if (platform !== "win32") return null;
  const system = path.win32.join(env.SystemRoot ?? env.WINDIR ?? "C:\\Windows", "System32");
  const wsl = path.win32.join(system, "wsl.exe");
  const tar = path.win32.join(system, "tar.exe");
  const target = (distro: string, user: string | null): string[] => {
    if (!isUsableWslDistroName(distro) || (user !== null && !/^[a-z_][a-z0-9_.-]{0,31}$/u.test(user))) throw new Error("wsl_target_invalid");
    return ["-d", distro, ...(user === null ? [] : ["-u", user])];
  };

  function run(args: readonly string[], input: { readonly text?: string } | WslPipeSource, timeoutMs: number, encoding: BufferEncoding = "utf8"): Promise<WslRunResult> {
    return new Promise((resolve) => {
      const child = spawn(wsl, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const feeder = "archive" in input ? spawn(tar, archiveArguments(input), { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }) : null;
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let settled = false;
      const finish = (code: number | null, note = ""): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        feeder?.kill();
        resolve({
          code,
          stdout: encoding === "utf16le" ? decodeWslText(Buffer.concat(out)) : Buffer.concat(out).toString(encoding),
          stderr: (encoding === "utf16le" ? decodeWslText(Buffer.concat(err)) : Buffer.concat(err).toString("utf8")) + note,
        });
      };
      // A command that outlives its budget is only abandoned: the wsl.exe that carried it ends, nothing inside is hunted.
      const timer = setTimeout(() => { child.kill(); finish(null, "\nwsl_command_timed_out"); }, timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
      child.on("error", (error) => finish(null, `\n${error.message}`));
      child.on("close", (code) => finish(code));
      child.stdin.on("error", () => { /* The command ended before it read everything; its exit code tells. */ });
      if (feeder) feeder.stdout.pipe(child.stdin);
      else if ("file" in input) createReadStream(input.file).on("error", () => child.stdin.end()).pipe(child.stdin);
      else child.stdin.end(("text" in input ? input.text : undefined) ?? "");
    });
  }

  async function listDistros(): Promise<readonly WslDistro[] | null> {
    const listed = await run(["--list", "--verbose"], {}, WSL_LIST_TIMEOUT_MS, "utf16le");
    return listed.code === 0 ? parseWslDistroList(listed.stdout) : null;
  }

  async function wsl2Unavailable(): Promise<boolean> {
    const status = await run(["--status"], {}, WSL_LIST_TIMEOUT_MS, "utf16le");
    return isWsl2UnavailableStatus(`${status.stdout}\n${status.stderr}`);
  }

  return {
    listDistros,
    wsl2Unavailable,
    distros: async () => (await listDistros()) ?? [],
    sh: (distro, user, script, timeoutMs = DEFAULT_TIMEOUT_MS) => run([...target(distro, user), "-e", "sh", "-s"], { text: script }, timeoutMs),
    pipe(distro, user, source, command, timeoutMs = DEFAULT_TIMEOUT_MS) {
      if (!QUOTE_FREE.test(command)) throw new Error("wsl_command_invalid");
      return run([...target(distro, user), "-e", "sh", "-c", command], source, timeoutMs);
    },
    windowsPath(distro, linuxPath) {
      if (!isUsableWslDistroName(distro) || !linuxPath.startsWith("/")) throw new Error("wsl_target_invalid");
      return path.win32.join("\\\\wsl.localhost", distro, ...linuxPath.split("/").filter(Boolean));
    },
  };
}
