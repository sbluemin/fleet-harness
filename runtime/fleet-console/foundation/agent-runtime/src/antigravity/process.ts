import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import type { OwnedChild, OwnedProcessPort } from "@fleet-console/process";

// This is the measured ACP release, not a minimum-version or forward-compatibility claim.
const VERIFIED_VERSION = "1.5.20";
const EXIT_GRACE_MS = 500;

export interface AgyAcpLaunch {
  /** An absolute override. If omitted, search only absolute entries in the trusted host PATH. */
  readonly executablePath?: string;
  /**
   * Non-executing lookup from trusted installation metadata for this exact resolved executable.
   * The host must establish that the metadata describes these installed bytes, including after an update.
   * Do not substitute a default, another installation's version, or a workspace/browser claim.
   * Return undefined if the version cannot be established; in that case no process is started.
   */
  readonly installedVersion: (resolvedExecutable: string) => string | undefined;
  /** The host's existing, private Console data directory; never a workspace-supplied path. */
  readonly consoleDataDir: string;
  readonly cwd: string;
  /** Trusted host environment, not session overrides. Its absolute HOME is passed through unchanged. */
  readonly env: Readonly<NodeJS.ProcessEnv>;
}

export type AgyAcpExit =
  | { readonly kind: "exit"; readonly code: number | null; readonly signal: NodeJS.Signals | null }
  | { readonly kind: "spawn-error"; readonly error: AgyAcpError };

export interface AgyAcpProcess {
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  /** Process exit, independent of pipe closure (a descendant can keep a pipe open). */
  readonly exited: Promise<AgyAcpExit>;
  /** Idempotent. Call on disposal even after exit, to release inherited pipes. EOF precedes group signals. */
  close(): Promise<void>;
}

export class AgyAcpError extends Error {
  constructor(readonly code: "unsupported-platform" | "executable-unavailable" | "unsupported-version"
    | "invalid-cwd" | "unsafe-config-directory" | "spawn-failed" | "shutdown-timeout", message: string) {
    super(message);
    this.name = "AgyAcpError";
  }
}

/** Open stdio only. This does not probe the version, initialize ACP, or perform authentication. */
export function startAgyAcp(owner: OwnedProcessPort, launch: AgyAcpLaunch): AgyAcpProcess {
  return startVerifiedAgyAcp(owner, launch, verifyAgyInstallation(launch));
}

export interface VerifiedAgyInstallation {
  readonly command: string;
  readonly identity: string;
  readonly version: string;
}

/** Check on the host without invoking agy. Keep the same file identity through launch. */
export function verifyAgyInstallation(launch: Pick<AgyAcpLaunch, "env" | "executablePath" | "installedVersion">): VerifiedAgyInstallation {
  // The raw substrate is POSIX; the supported product profile is also constrained in runtime.ts.
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new AgyAcpError("unsupported-platform", "Antigravity ACP launch is not available on this platform.");
  }
  const command = resolveExecutable(launch.executablePath, launch.env.PATH);
  const before = fileIdentity(command);
  let version: string | undefined;
  try { version = launch.installedVersion(command); } catch { /* Treat unreadable metadata as unknown. */ }
  if (version !== VERIFIED_VERSION || !before || fileIdentity(command) !== before) throw versionFailure();
  return { command, identity: before, version };
}

export function startVerifiedAgyAcp(owner: OwnedProcessPort, launch: AgyAcpLaunch, installed: VerifiedAgyInstallation): AgyAcpProcess {
  const env = { ...launch.env };
  if (!absolute(launch.cwd)) {
    throw new AgyAcpError("invalid-cwd", "Antigravity ACP requires an absolute working directory.");
  }
  const geminiDir = prepareGeminiDir(launch.consoleDataDir, env.HOME);
  // Avoid a second config-root selector. Keep HOME and the rest of the host environment intact.
  delete env.ANTIGRAVITY_GEMINI_DIR;
  if (fileIdentity(installed.command) !== installed.identity) throw versionFailure();
  let child: OwnedChild;
  try {
    child = owner.spawnOwned({ command: installed.command, args: ["acp", "--gemini-dir", geminiDir], cwd: launch.cwd, env, stdin: "pipe" });
  } catch {
    throw spawnFailure();
  }
  return manageChild(child);
}

function absolute(value: string | undefined): value is string {
  return !!value && !value.includes("\0") && path.isAbsolute(value);
}

function resolveExecutable(override: string | undefined, pathValue: string | undefined): string {
  const candidates = override === undefined
    ? (pathValue ?? "").split(path.delimiter).filter(absolute).map((dir) => path.join(dir, "agy"))
    : absolute(override) ? [override] : [];
  for (const candidate of candidates) {
    try {
      const resolved = realpathSync(candidate);
      if (!statSync(resolved).isFile()) continue;
      accessSync(resolved, constants.X_OK);
      return resolved;
    } catch { /* Not an executable candidate. A failed override does not fall back to PATH. */ }
  }
  throw new AgyAcpError("executable-unavailable", "Antigravity ACP could not find an executable agy. Select its absolute path or make it available on the Console host PATH.");
}

function versionFailure(): AgyAcpError {
  return new AgyAcpError("unsupported-version", `Antigravity ACP requires a verified installation of agy ${VERIFIED_VERSION} for the selected executable.`);
}

function fileIdentity(file: string): string | undefined {
  try {
    const info = lstatSync(file, { bigint: true });
    if (!info.isFile() || (info.mode & 0o022n) !== 0n) return;
    return [file, info.dev, info.ino, info.size, info.mode, info.mtimeNs, info.ctimeNs].join(":");
  } catch { return undefined; }
}

function within(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

type HomeLayout = { readonly root: string; readonly home: string; readonly geminiDir: string; readonly personalGemini: string };

export function verifyAgyHome(consoleDir: string, home: string | undefined): HomeLayout {
  try {
    if (!absolute(consoleDir) || !absolute(home)) throw new Error();
    const root = realpathSync(consoleDir);
    const realHome = realpathSync(home);
    const dir = path.join(root, "antigravity-gemini");
    const rootInfo = statSync(root);
    if (root === realHome || root === path.parse(root).root || within(dir, realHome)
      || !rootInfo.isDirectory() || (rootInfo.mode & 0o022) !== 0 || rootInfo.uid !== process.getuid?.()
      || !statSync(realHome).isDirectory()) throw new Error();
    // Resolve an existing personal root too: it can be symlinked outside HOME or use different casing.
    const personalDir = path.join(realHome, ".gemini");
    let realPersonalDir = personalDir;
    try { realPersonalDir = realpathSync(personalDir); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (within(realPersonalDir, dir) || within(dir, realPersonalDir) || within(personalDir, dir)) throw new Error();
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.() || realpathSync(dir) !== dir)) throw new Error();
    return { root, home: realHome, geminiDir: dir, personalGemini: realPersonalDir };
  } catch { throw homeFailure(); }
}

function prepareGeminiDir(consoleDir: string, home: string | undefined): string {
  const { geminiDir } = verifyAgyHome(consoleDir, home);
  try { mkdirSync(geminiDir, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw homeFailure(); }
  if (verifyAgyHome(consoleDir, home).geminiDir !== geminiDir) throw homeFailure();
  return geminiDir;
}

function homeFailure(): AgyAcpError {
  return new AgyAcpError("unsafe-config-directory", "Antigravity ACP needs a private settings directory inside the Console data slot, outside the user's Gemini settings.");
}

function spawnFailure(): AgyAcpError {
  // Do not surface paths, environment contents, or untrusted stderr in product diagnostics.
  return new AgyAcpError("spawn-failed", "Antigravity ACP could not start. Check the installed executable and working directory on the Console host.");
}

function manageChild(child: OwnedChild): AgyAcpProcess {
  let settled = false;
  const exited = new Promise<AgyAcpExit>((resolve) => {
    const finish = (result: AgyAcpExit): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.on("exit", (code, signal) => finish({ kind: "exit", code, signal }));
    child.on("error", () => {
      // After a successful spawn an error can be a failed signal, not evidence of exit.
      if (child.pid === undefined) finish({ kind: "spawn-error", error: spawnFailure() });
    });
  });
  const { stdin, stdout, stderr } = child;
  // Handle pipe errors even if the protocol layer has not yet attached (e.g. EPIPE on shutdown).
  // Other listeners on stdin/stdout still receive those errors. Never forward or retain stderr.
  for (const stream of [stdin, stdout, stderr]) stream?.on("error", () => {});
  stderr?.resume();

  async function waitForExit(): Promise<boolean> {
    if (settled) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), EXIT_GRACE_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    return closing ??= (async () => {
      try {
        stdin?.end();
        for (const signal of ["SIGTERM", "SIGKILL"] as const) {
          if (await waitForExit() || settled) return;
          // Never signal remembered pids. If the leader exits before signalling, the Console
          // registry keeps ownership of any remainder under its own process-identity rules.
          try { child.killGroup(signal); } catch { /* Await confirmation, not just a signal attempt. */ }
        }
        if (!await waitForExit()) {
          throw new AgyAcpError("shutdown-timeout", "Antigravity ACP did not confirm exit before the shutdown deadline; the Console still owns cleanup.");
        }
      } finally {
        // A descendant must not be able to keep the Console reading an abandoned ACP pipe.
        for (const stream of [stdin, stdout, stderr]) {
          (stream as (typeof stream & { destroy?(): void }) | null)?.destroy?.();
        }
      }
    })();
  }

  if (!stdin || !stdout || !stderr) {
    void close().catch(() => { /* The host still owns this child if its port failed to provide pipes. */ });
    throw spawnFailure();
  }
  return { stdin, stdout, exited, close };
}
