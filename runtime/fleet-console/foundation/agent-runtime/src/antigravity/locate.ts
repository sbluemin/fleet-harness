import path from "node:path";

import { resolvePathBinary } from "@fleet-console/process";

/** The installed `agy` as a spawnable command. On Windows a `.cmd` shim runs through `cmd.exe` with `prefixArgs`. */
export interface AgyExecutable {
  readonly command: string;
  readonly prefixArgs: readonly string[];
}

export interface AgyLocateOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** The user's home directory; defaults to HOME (POSIX) or USERPROFILE (Windows) from `env`. */
  readonly homeDir?: string;
  /** A configured absolute path or PATH name. When set it is the only candidate — no fallback. */
  readonly override?: string;
}

/**
 * Where an installed `agy` is looked for, in order. Pure: no filesystem access.
 *
 * The official installer writes `<home>/.local/bin/agy` and then adds that directory to the shell PATH, so a
 * Console started outside a login shell can miss it on PATH; the install location is the fallback.
 * On Windows the binary is `agy.exe` (PATHEXT also finds a `.cmd` shim on PATH); the home fallback lists both.
 */
export function agyCandidates(options: AgyLocateOptions): readonly string[] {
  if (options.override !== undefined) return [options.override];
  const platform = options.platform ?? process.platform;
  const windows = platform === "win32";
  const join = windows ? path.win32.join : path.posix.join;
  const home = options.homeDir ?? (windows ? options.env.USERPROFILE : options.env.HOME);
  const local = home ? (windows ? ["agy.exe", "agy.cmd"] : ["agy"]).map((name) => join(home, ".local", "bin", name)) : [];
  return ["agy", ...local];
}

/**
 * Resolves the first executable candidate. Uses the same PATH/PATHEXT resolution as the Claude CLI lookup, which
 * wraps a Windows `.cmd`/`.bat` shim in `cmd.exe /d /s /c call "<path>"` so the spawner never needs `shell: true`
 * and a path with spaces stays one argument.
 */
export function locateAgyExecutable(options: AgyLocateOptions): AgyExecutable | undefined {
  const platform = options.platform ?? process.platform;
  for (const candidate of agyCandidates(options)) {
    try {
      const resolved = resolvePathBinary(candidate, options.env, { platform });
      if (resolved) return { command: resolved.bin, prefixArgs: [...resolved.prefixArgs] };
    } catch { /* A cmd-expansion-sensitive shim path is treated as not found. */ }
  }
  return undefined;
}
