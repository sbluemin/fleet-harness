import type { ChildProcess } from "node:child_process";

/** Environment variable recognized by official `agy` to suppress background self-update spawns. */
export const AGY_DISABLE_AUTO_UPDATE_ENV = "AGY_CLI_DISABLE_AUTO_UPDATE";

/**
 * Returns a child environment with `AGY_CLI_DISABLE_AUTO_UPDATE=true`. On Windows environment keys
 * are case-insensitive, so any differently cased entry is cleared before setting the canonical key.
 */
export function withAgyAutoUpdateDisabled(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === AGY_DISABLE_AUTO_UPDATE_ENV) continue;
    next[key] = value;
  }
  next[AGY_DISABLE_AUTO_UPDATE_ENV] = "true";
  return next;
}

/** Same shape as the Claude spawner request, so a host passes one owned-process spawner to both runtimes. */
export interface AgyProcessSpawnRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * Child returned by a host spawner. When the host spawns the CLI inside an owned process group (or Windows job),
 * exposing `killGroup` lets `close()` end both the parent `agy acp` and any `--worker` descendants together.
 */
export type AgySpawnedProcess = ChildProcess & {
  readonly killGroup?: (signal?: NodeJS.Signals) => boolean;
};

/**
 * Host port that starts the child with stdin/stdout/stderr piped, without a shell (`windowsHide` on Windows), inside a
 * process group the Console owns (OwnedProcessPort rules). This package only signals the child (or its owned group)
 * it was given.
 */
export type AgyProcessSpawner = (request: AgyProcessSpawnRequest) => AgySpawnedProcess;

export type AgyExit =
  | { readonly kind: "exit"; readonly code: number | null; readonly signal: NodeJS.Signals | null }
  | { readonly kind: "spawn-error" };

export interface AgyProcess {
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  /** Process exit, independent of pipe closure. */
  readonly exited: Promise<AgyExit>;
  /** Idempotent: EOF on stdin, then SIGTERM, then SIGKILL, each after a short grace. */
  close(): Promise<void>;
}

const EXIT_GRACE_MS = 1_000;

export function startAgyProcess(spawn: AgyProcessSpawner, request: AgyProcessSpawnRequest): AgyProcess {
  const child = spawn(request);
  let settled = false;
  const exited = new Promise<AgyExit>((resolve) => {
    const finish = (exit: AgyExit): void => {
      if (settled) return;
      settled = true;
      resolve(exit);
    };
    child.once("exit", (code, signal) => finish({ kind: "exit", code, signal }));
    // After a successful spawn an error event can be a failed signal, not an exit.
    child.on("error", () => { if (child.pid === undefined) finish({ kind: "spawn-error" }); });
  });
  const { stdin, stdout, stderr } = child;
  // Never forward stderr (it can carry account details); drain it so the child never blocks on a full pipe.
  for (const stream of [stdin, stdout, stderr]) stream?.on("error", () => {});
  stderr?.resume();

  const waitExit = async (): Promise<boolean> => {
    if (settled) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), EXIT_GRACE_MS); }),
      ]);
    } finally { clearTimeout(timer); }
  };

  const waitMs = (ms: number): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    timer.unref?.();
  });

  const killGroup = typeof child.killGroup === "function" ? child.killGroup.bind(child) : undefined;
  const signalProcess = (signal: NodeJS.Signals): boolean => {
    try {
      return killGroup ? killGroup(signal) : child.kill(signal);
    } catch {
      /* The host registry still owns the group. */
      return false;
    }
  };

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= (async () => {
    try {
      stdin?.end();
      if (await waitExit()) {
        // Parent exited during stdin EOF grace (or earlier). Clean up any worker still alive in its owned group.
        if (killGroup && signalProcess("SIGTERM")) {
          await waitMs(EXIT_GRACE_MS);
          signalProcess("SIGKILL");
        }
        return;
      }
      const termSentAt = Date.now();
      const termSignalled = signalProcess("SIGTERM");
      if (await waitExit()) {
        // Parent exited after SIGTERM; let the remaining SIGTERM grace finish before escalating stubborn workers.
        if (killGroup && termSignalled) {
          const remaining = EXIT_GRACE_MS - (Date.now() - termSentAt);
          if (remaining > 0) await waitMs(remaining);
          signalProcess("SIGKILL");
        }
        return;
      }
      signalProcess("SIGKILL");
      await waitExit();
    } finally {
      for (const stream of [stdin, stdout, stderr]) stream?.destroy();
    }
  })();

  if (!stdin || !stdout) {
    void close();
    throw new Error("agy child has no stdio pipes");
  }
  return { stdin, stdout, exited, close };
}
