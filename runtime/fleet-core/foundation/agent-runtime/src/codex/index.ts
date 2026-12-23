import path from "node:path";

import { resolvePathBinary } from "@fleet-console/process";
import { RuntimeError, type RuntimePort } from "../canonical/index.js";
import { isolatedAgentEnv } from "../child-env.js";
import { startStdioProcess, type StdioProcessSpawner } from "../stdio/process.js";
import { StdioRpc } from "../stdio/wire.js";
import { capabilities, CodexSession } from "./session.js";
import { type CodexRuntimeOptions, type CodexExecutable, threadConfig } from "./settings.js";

export type { CodexExecutable, CodexRuntimeOptions } from "./settings.js";
export type { StdioProcessSpawner as CodexProcessSpawner } from "../stdio/process.js";

/** An explicit override is authoritative. Keep Windows shim quoting in the process package. */
export function locateCodexExecutable({ env, override = env.CODEX_BIN?.trim() || undefined, platform = process.platform }: {
  readonly env: NodeJS.ProcessEnv;
  readonly override?: string;
  readonly platform?: NodeJS.Platform;
}): CodexExecutable | undefined {
  const standalone = platform === "win32"
    ? env.LOCALAPPDATA && path.win32.isAbsolute(env.LOCALAPPDATA)
      && path.win32.join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin", "codex.exe")
    : env.HOME && path.posix.join(env.HOME, ".local", "bin", "codex");
  const npmCmd = platform === "win32" && env.APPDATA && path.win32.join(env.APPDATA, "npm", "codex.cmd");
  for (const candidate of override !== undefined ? [override] : ["codex", standalone, npmCmd]) {
    if (!candidate) continue;
    try {
      const binary = resolvePathBinary(candidate, env, { platform });
      if (binary) return { command: binary.bin, prefixArgs: binary.prefixArgs };
    } catch { /* A shim that cannot be quoted safely is not a usable executable. */ }
  }
  return undefined;
}

/** One process and one memory-only thread per session. Login and refresh belong to the CLI. */
export function createCodexRuntime(options: CodexRuntimeOptions): RuntimePort {
  return {
    id: "codex", capabilities,
    async open(request) {
      if (request.signal?.aborted) throw new RuntimeError("cancelled");
      if (!path.isAbsolute(options.codexHome)) throw new RuntimeError("invalid-request", "Codex requires an absolute account home.");
      if (request.skillRoots?.some((root) => typeof root !== "string" || !path.isAbsolute(root) || root.includes("\0"))) {
        throw new RuntimeError("invalid-request", "Codex skill roots must be absolute paths.");
      }
      const config = threadConfig(options, request);
      let child;
      try {
        child = startStdioProcess(options.spawnProcess, {
          command: options.executable.command,
          args: [...options.executable.prefixArgs, "app-server", "--disable", "shell_snapshot",
            "-c", "cli_auth_credentials_store=\"file\"", "-c", "mcp_oauth_credentials_store=\"file\""],
          env: { ...isolatedAgentEnv(options.env), CODEX_HOME: options.codexHome },
          cwd: options.codexHome,
        });
      } catch { throw new RuntimeError("failed", "Could not start the installed Codex CLI."); }
      const session = new CodexSession(child, options);
      const abort = () => { void session.close(); };
      request.signal?.addEventListener("abort", abort, { once: true });
      try {
        if (!request.signal?.aborted) await session.open(request, config);
        if (request.signal?.aborted) throw new RuntimeError("cancelled");
        return session;
      } catch (error) {
        await session.close();
        if (request.signal?.aborted) throw new RuntimeError("cancelled");
        throw error;
      } finally { request.signal?.removeEventListener("abort", abort); }
    },
  };
}

/** Best-effort deletion of a single Codex thread inside an isolated `CODEX_HOME`. Never touches other threads or settings. */
export async function deleteCodexThread(options: {
  readonly executable: CodexExecutable;
  readonly spawnProcess: StdioProcessSpawner;
  readonly codexHome: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly threadId: string;
  readonly timeoutMs?: number;
}): Promise<boolean> {
  if (!path.isAbsolute(options.codexHome) || !/^[0-9a-f-]{8,64}$/i.test(options.threadId)) return false;
  let child;
  try {
    child = startStdioProcess(options.spawnProcess, {
      command: options.executable.command,
      args: [...options.executable.prefixArgs, "app-server", "--disable", "shell_snapshot",
        "-c", "cli_auth_credentials_store=\"file\"", "-c", "mcp_oauth_credentials_store=\"file\""],
      env: { ...isolatedAgentEnv(options.env ?? process.env), CODEX_HOME: options.codexHome },
      cwd: options.codexHome,
    });
  } catch { return false; }
  const wire = new StdioRpc(child, () => {}, () => {}, {
    disconnected: () => new RuntimeError("disconnected"),
    rpcError: () => new RuntimeError("failed"),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        await wire.call("initialize", { clientInfo: { name: "fleet", version: "1.0.0" }, capabilities: {} });
        wire.notify("initialized");
        await wire.call("thread/delete", { threadId: options.threadId });
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), options.timeoutMs ?? 5_000); }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    wire.end();
    await child.close().catch(() => {});
  }
}
