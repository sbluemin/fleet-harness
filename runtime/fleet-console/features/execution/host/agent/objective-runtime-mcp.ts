import { projectAntigravityFleetInputSchema } from "./antigravity-fleet-tools.js";
import { isAbsolute } from "node:path";
import type { RuntimeMcpBinding, RuntimeMcpLease } from "@fleet-console/agent-runtime/canonical";
import { isHostSessionToolAllowed } from "@fleet-console/agent-runtime/fleet";
import { assertInternalMcpTokensNotShared, type ExecutorSessionRequest } from "@fleet-console/agent-runtime/mcp";
import type { AdmiralMcpSession } from "../../shared/admiral-mcp.js";
import type { ResidentRuntimeMcpBinding } from "./canonical-resident.js";

type ObjectiveMcpLease = RuntimeMcpLease & { cancelPending(): void; release(): void };

/** The Objective routes supply only the existing dedicated host session, not environment- or client-supplied credentials. */
export function createObjectiveRuntimeMcpCredentials(deps: {
  readonly session: Pick<AdmiralMcpSession, "getEndpoint" | "issueSessionToken" | "releaseSessionToken">;
  readonly origin: string;
  readonly onTurnFinished: (label: string) => void;
}) {
  return {
    async issue(request: ExecutorSessionRequest, opening: AbortSignal): Promise<ObjectiveMcpLease> {
      let issued = false;
      const release = () => {
        if (!issued) return;
        issued = false;
        deps.session.releaseSessionToken(request.label);
      };
      try {
        const endpoint = await deps.session.getEndpoint();
        opening.throwIfAborted();
        issued = true;
        const tokens = deps.session.issueSessionToken({ ...request, includeTool: isHostSessionToolAllowed, projectInputSchema: projectAntigravityFleetInputSchema });
        const servers = tokens.map(({ name, token }) => {
          const server = endpoint.servers.find((entry) => entry.name === name);
          if (!server) throw new Error("chat_fleet_tools_unavailable");
          const url = new URL(server.url);
          if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.origin !== deps.origin || url.username || url.password || !url.pathname.startsWith("/mcp/")) {
            throw new Error("chat_fleet_tools_not_loopback");
          }
          return { name, type: "http" as const, url: server.url, headers: [{ name: "Authorization", value: `Bearer ${token}` }] };
        });
        assertInternalMcpTokensNotShared(servers, tokens.map(({ name, token }) => ({ serverName: name, token })));
        return {
          endpoints: servers.map(({ name, url, headers }) => ({ name, url, transport: "http", rotateOnRestore: true, headers: Object.fromEntries(headers.map(({ name, value }) => [name, value])) })),
          cancelPending: () => { if (issued) deps.onTurnFinished(request.label); },
          release,
        };
      } catch (error) { release(); throw error; }
    },
  };
}

export type BindObjectiveRuntimeMcp = (input: {
  readonly objectiveId: string;
  readonly label: string;
  readonly cwd: string;
  readonly isCurrent?: () => boolean;
  readonly credentials: ReturnType<typeof createObjectiveRuntimeMcpCredentials>;
}) => ResidentRuntimeMcpBinding & Required<Pick<ResidentRuntimeMcpBinding, "beginTurn">>;

/** Make one per Console host. A label stays occupied until its old bearer and grants have been revoked. */
export function createObjectiveRuntimeMcpBinder(): BindObjectiveRuntimeMcp {
  const activeLabels = new Set<string>();
  return ({ objectiveId, label, cwd, isCurrent, credentials }) => {
    if (!objectiveId || objectiveId.trim() !== objectiveId || label !== `chat:${objectiveId}` || !isAbsolute(cwd)) throw new Error("chat_fleet_scope_invalid");
    let begin: ResidentRuntimeMcpBinding["beginTurn"];
    return {
      beginTurn() {
        if (!begin) throw new Error("chat_fleet_tools_unavailable");
        return begin();
      },
      async bind({ runtime, signal }: Parameters<RuntimeMcpBinding["bind"]>[0]) {
        if (runtime !== "antigravity") throw new Error("chat_runtime_mismatch");
        signal.throwIfAborted();
        if (isCurrent?.() === false) throw new Error("chat_fleet_scope_invalid");
        if (activeLabels.has(label)) throw new Error("chat_fleet_lease_already_bound");
        activeLabels.add(label);
        const lifetime = new AbortController();
        let turn: AbortController | undefined;
        let lease: ObjectiveMcpLease | undefined;
        let closed = false;
        const finish = (current = turn) => {
          if (!current || turn !== current || current.signal.aborted) return;
          current.abort();
          try { lease?.cancelPending(); } finally { turn = undefined; }
        };
        const release = () => {
          if (closed) return;
          closed = true;
          begin = undefined;
          signal.removeEventListener("abort", onAbort);
          try { finish(); } finally {
            lifetime.abort();
            try { lease?.release(); } finally { activeLabels.delete(label); }
          }
        };
        const onAbort = () => {
          // The explicit close still owns reporting; an AbortSignal listener cannot reject to its caller.
          try { release(); } catch { /* all revocation steps were attempted */ }
        };
        try {
          lease = await credentials.issue({ label, cwd, signal: lifetime.signal, acquireToolCallSignal: () => isCurrent?.() === false ? undefined : turn?.signal }, signal);
          signal.throwIfAborted();
          if (isCurrent?.() === false) throw new Error("chat_fleet_scope_invalid");
          signal.addEventListener("abort", onAbort, { once: true });
          begin = () => {
            if (closed || turn) throw new Error("chat_fleet_turn_unavailable");
            const current = new AbortController();
            turn = current;
            return { cancel: () => finish(current), settle: () => finish(current) };
          };
          return { endpoints: lease.endpoints, cancelPending: () => finish(), release };
        } catch (error) { release(); throw error; }
      },
    };
  };
}
