import os from "node:os";
import { isolatedAgentEnv } from "@fleet-console/agent-runtime";
import { locateAgyExecutable, isSupportedAgyVersion, parseAgyVersion, withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import { locateCodexExecutable } from "@fleet-console/agent-runtime/codex";
import type { OwnedProcessPort } from "@fleet-console/process";
import {
  isCliRuntimeVersion, type CliRuntimeActionKind, type CliRuntimeCommand, type CliRuntimeErrorCode,
  type CliRuntimeId, type CliRuntimeItemDto, type CliRuntimeSource, type CliRuntimeVersion,
} from "@fleet-console/protocol/features/models/shared/cli-runtimes";
import { resolveAgentCliBinary } from "../../execution/host/agent/agent-cli-paths.js";
import { listRunningWslDistrosOnHost, runOwnedCliCommand, windowsCliLookup } from "../../quota/host/antigravity-usage.js";
import { isVersionGreater } from "../../updates/runtime/version-check.js";
import { CLAUDE_MIN_VERSION, parseClaudeCliVersion } from "./cli-auth.js";

export const commands: Record<CliRuntimeId, CliRuntimeCommand> = { claude: "claude", codex: "codex", antigravity: "agy" };
const installerRoots = {
  claude: "https://claude.ai", codex: "https://chatgpt.com/codex", antigravity: "https://antigravity.google/cli",
} as const;

export interface CliRuntimeCommandDeps {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly processes: OwnedProcessPort;
  readonly readUserPaths: () => Promise<Readonly<Record<string, string>>>;
}

export interface CliRuntimeExecutable {
  readonly command: string;
  readonly prefixArgs: readonly string[];
  readonly source: CliRuntimeSource;
}

export type Detection = Pick<CliRuntimeItemDto, "source" | "installedVersion" | "status">;
export const missing: Detection = { source: null, installedVersion: null, status: "missing" };

function installed(id: CliRuntimeId, source: CliRuntimeSource, output: string): Detection {
  let installedVersion: CliRuntimeVersion | null;
  let supported: boolean;
  if (id === "antigravity") {
    const parsed = parseAgyVersion(output);
    installedVersion = parsed && `${parsed.major}.${parsed.minor}.${parsed.patch}`;
    supported = !!parsed && isSupportedAgyVersion(parsed);
  } else if (id === "claude") {
    installedVersion = parseClaudeCliVersion(output);
    supported = !!installedVersion && !isVersionGreater(CLAUDE_MIN_VERSION, installedVersion);
  } else {
    const version = /^(?:codex(?:-cli)?\s+)?v?(\d+\.\d+\.\d+)\b/im.exec(output.trim())?.[1];
    installedVersion = isCliRuntimeVersion(version) ? version : null;
    supported = installedVersion !== null;
  }
  return { source, installedVersion, status: supported ? "installed" : "unsupported" };
}

function classifyFailure(text: string, kind: CliRuntimeActionKind): CliRuntimeErrorCode {
  if (/package manager|homebrew|brew (?:upgrade|install)|npm (?:install|update)|managed by (?:npm|brew|winget)|winget upgrade/i.test(text)) return "package_manager_managed";
  if (/EACCES|EPERM|permission denied|access (?:is )?denied|not permitted|unauthorizedaccess/i.test(text)) return "permission_denied";
  if (/timed? ?out|ETIMEDOUT/i.test(text)) return "timeout";
  if (/network|ENOTFOUND|ECONN|EAI_AGAIN|could not resolve|failed to (?:connect|fetch|download)|curl: \(|TLS|certificate/i.test(text)) return "network_error";
  return kind === "install" ? "install_failed" : "update_failed";
}

function installer(id: CliRuntimeId, platform: NodeJS.Platform) {
  const root = installerRoots[id];
  if (platform === "win32") return {
    command: "powershell.exe",
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `irm ${root}/install.ps1 | iex`],
  };
  const command = id === "codex" ? "sh" : "bash";
  return { command, args: ["-c", `curl -fsSL ${root}/install.sh | ${command}`] };
}

export function createCliRuntimeCommands(deps: CliRuntimeCommandDeps, signal: AbortSignal) {
  const { platform, processes } = deps;
  const run = (request: Parameters<typeof runOwnedCliCommand>[1]) => runOwnedCliCommand(processes, { ...request, signal });

  let listingWsl: Promise<readonly string[]> | undefined;
  function runningWsl() {
    listingWsl ??= listRunningWslDistrosOnHost(deps.env, run, signal).finally(() => { listingWsl = undefined; });
    return listingWsl;
  }

  async function resolve(id: CliRuntimeId): Promise<CliRuntimeExecutable | undefined> {
    const userPaths = id === "claude" ? await deps.readUserPaths() : {};
    const override = (id === "claude" ? deps.env.CLAUDE_BIN : id === "codex" ? deps.env.CODEX_BIN : deps.env.AGY_BIN)?.trim();
    const selected = override || userPaths.claude;
    let env = deps.env;
    if (platform === "win32") {
      const guard = await windowsCliLookup(env, [selected], runningWsl);
      if (guard.blocked(selected)) return undefined;
      env = guard.env;
    }
    if (id === "claude") {
      const { resolved, source } = resolveAgentCliBinary({ cliCommand: "claude", env, userPaths, platform });
      // The SDK cannot launch a cmd.exe wrapper. Never switch to another binary behind it.
      if (!resolved || resolved.prefixArgs.length) return undefined;
      return { command: resolved.bin, prefixArgs: resolved.prefixArgs, source };
    }
    const locate = id === "codex" ? locateCodexExecutable : locateAgyExecutable;
    // The authoritative single-candidate lookup also distinguishes PATH from the native fallback.
    const direct = locate({ env, platform, override: override || commands[id] });
    if (direct) return { ...direct, source: override ? "env" : "path" };
    if (override) return undefined;
    const fallback = locate({ env, platform });
    return fallback && { ...fallback, source: "fallback" };
  }

  async function detect(id: CliRuntimeId): Promise<Detection> {
    const exe = await resolve(id);
    if (!exe) return missing;
    const env = isolatedAgentEnv(deps.env);
    const result = await run({
      command: exe.command, args: [...exe.prefixArgs, "--version"], cwd: os.tmpdir(),
      env: id === "antigravity" ? withAgyAutoUpdateDisabled(env) : env, timeoutMs: 5_000,
    });
    const output = result.exitCode === 0 && !result.timedOut ? `${result.stdout}\n${result.stderr}` : "";
    return installed(id, exe.source, output);
  }

  async function execute(
    id: CliRuntimeId, kind: CliRuntimeActionKind, exe: CliRuntimeExecutable | undefined, onFirstOutput: () => void,
  ): Promise<CliRuntimeErrorCode | null> {
    // Only the host chooses the installer and argv. No request or DTO string is executed.
    if (kind === "update" && !exe) return "missing";
    const command = kind === "update" && exe
      ? { command: exe.command, args: [...exe.prefixArgs, "update"] }
      : installer(id, platform);
    // isolatedAgentEnv also removes inherited AGY_CLI_DISABLE_AUTO_UPDATE in any casing.
    const env = isolatedAgentEnv(deps.env);
    if (id === "codex") env.CODEX_NON_INTERACTIVE = "true";
    try {
      const result = await run({
        ...command, cwd: os.tmpdir(), onFirstOutput, timeoutMs: 5 * 60_000,
        env: id === "antigravity" && kind === "install" ? withAgyAutoUpdateDisabled(env) : env,
      });
      if (result.timedOut) return "timeout";
      // A failed curl in a pipeline can leave the receiving shell with exit status zero.
      if (result.exitCode === 0 && !(kind === "install" && /curl: \(\d+\)/.test(result.stderr))) return null;
      return classifyFailure(`${result.spawnErrorCode ?? ""}\n${result.stderr}\n${result.stdout}`, kind);
    } catch (error) {
      return classifyFailure(error instanceof Error ? error.message : "", kind);
    }
  }
  return { resolve, detect, execute };
}
