import type { ChildProcess } from "node:child_process";

import type { ClaudeProcessSpawnRequest } from "@fleet-console/agent-runtime/claude";
import { createProcessTableSnapshot, proveExitedLeaderGroup, type OwnedProcessRegistry } from "@fleet-console/lifecycle";

/** The stderr kept per agent CLI for the failure log: the same tail the SDK would have quoted. */
const STDERR_TAIL_BYTES = 2_048;
/** The SDK ends an agent CLI that did not leave on stdin close with these; they are not failures of the CLI. */
const EXPECTED_STOP_SIGNALS = new Set<NodeJS.Signals>(["SIGTERM", "SIGKILL", "SIGINT"]);

export type AgentSpawnedProcess = ChildProcess & {
  /**
   * Ends this spawned agent CLI together with everything in its owned process group (or Windows job).
   * After the leader itself has exited, signals only when the same registration is still active and
   * proven on POSIX via the process table (I1), or while the Windows job still holds members.
   */
  killGroup(signal?: NodeJS.Signals): boolean;
};

export type AgentProcessSpawner = (request: ClaudeProcessSpawnRequest) => AgentSpawnedProcess;

const HIDDEN_MCP_AUTH_ENV = "FLEET_MCP_AUTHORIZATION_";

/**
 * Moves the Authorization values Fleet issued for its own loopback MCP servers out of the command line, which every
 * account on the machine can read, into the child's environment, which only this account can. Claude Code fills
 * `${NAME}` in MCP headers itself. Servers elsewhere are left alone: Claude Code keys their stored sign-in by the
 * exact header text.
 */
export function withHiddenMcpCredentials(request: ClaudeProcessSpawnRequest): ClaudeProcessSpawnRequest {
  const at = request.args.indexOf("--mcp-config");
  const raw = request.args[at + 1];
  if (at < 0 || raw === undefined) return request;
  let config: { mcpServers?: Record<string, { url?: unknown; headers?: Record<string, unknown> }> };
  try { config = JSON.parse(raw) as typeof config; } catch { return request; }
  const env: Record<string, string> = {};
  for (const server of Object.values(config.mcpServers ?? {})) {
    if (typeof server.url !== "string" || !URL.canParse(server.url) || new URL(server.url).hostname !== "127.0.0.1") continue;
    for (const [name, value] of Object.entries(server.headers ?? {})) {
      if (name.toLowerCase() !== "authorization" || typeof value !== "string") continue;
      const key = `${HIDDEN_MCP_AUTH_ENV}${Object.keys(env).length}`;
      env[key] = value;
      server.headers![name] = `\${${key}}`;
    }
  }
  if (Object.keys(env).length === 0) return request;
  const args = [...request.args];
  args[at + 1] = JSON.stringify(config);
  return { ...request, args, env: { ...request.env, ...env } };
}

/**
 * The spawn port every Console SDK user gets (agent chat, the routing judge). Each agent CLI starts as
 * the leader of a registered process group, so the Console's deadline and its watcher can end it with everything it
 * started. Because the SDK no longer reads the CLI's stderr itself, the tail of a CLI that fails goes to the failure log.
 */
export function createAgentProcessSpawner(registry: OwnedProcessRegistry, recordFailure: (kind: string, error: unknown) => void, options: { readonly hideMcpCredentials?: boolean } = {}): AgentProcessSpawner {
  return (request) => {
    const child = registry.spawn(options.hideMcpCredentials ? withHiddenMcpCredentials(request) : request);
    const pgid = child.pid;
    const registered = pgid === undefined
      ? undefined
      : registry.groups().find((group) => group.pgid === pgid && group.leaderExitedAt === null);
    let leaderExitedAt: number | null = null;
    let groupReleased = false;

    const currentExitedGroup = () => {
      if (!registered || pgid === undefined || groupReleased) return undefined;
      const found = registry.groups().find((group) =>
        group.pgid === pgid
        && group.spawnedAt === registered.spawnedAt
        && group.leaderExitedAt !== null
        && (leaderExitedAt === null || group.leaderExitedAt === leaderExitedAt),
      );
      if (!found) groupReleased = true;
      return found;
    };

    const killGroup = (signal: NodeJS.Signals = "SIGTERM"): boolean => {
      // Unreaped leader: its pid and group cannot be reused yet (E1), so delegate straight to the registry.
      if (child.exitCode === null && child.signalCode === null) {
        return registry.killGroup(child, signal);
      }
      // Leader has exited: verify the exact same registration is still live before touching its group/job.
      const current = currentExitedGroup();
      if (!current || pgid === undefined) return false;
      if (process.platform === "win32") {
        return registry.killGroup(child, signal);
      }
      // Fast path on POSIX: skip reading the process table when no process remains in -pgid.
      try {
        process.kill(-pgid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === "ESRCH") {
          groupReleased = true;
          return false;
        }
      }
      const table = createProcessTableSnapshot(process.env)();
      if ("error" in table) return false;
      if (!proveExitedLeaderGroup(table.rows, current, Date.now())) return false;
      try {
        process.kill(-pgid, signal);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === "ESRCH") groupReleased = true;
        return false;
      }
    };

    let tail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      tail = (tail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });
    child.once("exit", (code, signal) => {
      if (registered && pgid !== undefined) {
        const current = registry.groups().find((group) => group.pgid === pgid && group.spawnedAt === registered.spawnedAt && group.leaderExitedAt !== null);
        if (current) leaderExitedAt = current.leaderExitedAt;
        else groupReleased = true;
      }
      const failed = (code !== null && code !== 0) || (signal !== null && !EXPECTED_STOP_SIGNALS.has(signal));
      if (!failed) return;
      const how = code !== null ? `exited with code ${code}` : `was ended by ${signal}`;
      recordFailure("agent_cli_exit", new Error(`Agent CLI ${child.pid ?? "?"} ${how}${tail.trim() ? `; stderr: ${tail.trim()}` : ""}`));
    });
    return Object.assign(child, { killGroup });
  };
}
