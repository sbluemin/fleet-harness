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
  /** The user's home directory for the POSIX fallback; defaults to HOME from `env`. */
  readonly homeDir?: string;
  /** A configured absolute path or PATH name. When set it is the only candidate — no fallback. */
  readonly override?: string;
}

/**
 * Search PATH first, then the official installation directory: `%LOCALAPPDATA%\agy\bin` on Windows or
 * `~/.local/bin` elsewhere. A running Console may have inherited PATH before the installer updated it.
 */
export function agyCandidates(options: AgyLocateOptions): readonly string[] {
  if (options.override !== undefined) return [options.override];
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    const localAppData = options.env.LOCALAPPDATA;
    return localAppData ? ["agy", path.win32.join(localAppData, "agy", "bin", "agy.exe")] : ["agy"];
  }
  const home = options.homeDir ?? options.env.HOME;
  return home ? ["agy", path.posix.join(home, ".local", "bin", "agy")] : ["agy"];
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
