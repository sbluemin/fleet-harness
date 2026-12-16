import type { ClaudeExternalMcpServer } from "@fleet-console/agent-runtime/claude";
import type { SessionInjectionRuntime } from "@fleet-console/protocol/features/execution/shared/session-injection";

/**
 * Session-scoped local loopback MCP relay port.
 *
 * The runtime opens one lease per CLI child session and releases it on session close or open failure.
 * Upstream OAuth tokens remain inside the relay; the session receives only loopback HTTP endpoints
 * and per-session ephemeral headers.
 */
export interface SessionMcpRelayCandidate {
  /** Owning plugin display/namespace name (`pluginNameOf`). */
  readonly plugin: string;
  /** Optional `plugin@marketplace` id when known. */
  readonly pluginId?: string;
  /** Server key declared in `.mcp.json` or `plugin.json`. */
  readonly server: string;
  /** Canonical server name (`plugin:<plugin>:<server>`). */
  readonly canonicalName: string;
  /** Original plugin MCP declaration (`${CLAUDE_PLUGIN_ROOT}` expanded, `${VAR}` preserved). */
  readonly config: ClaudeExternalMcpServer;
}

export interface SessionMcpRelayOpenRequest {
  /** Unique id per opened CLI child session. */
  readonly sessionId: string;
  /** Caller-facing session label (e.g. `chat:<objectiveId>`, `agent:<uuid>`). */
  readonly label: string;
  readonly runtime: SessionInjectionRuntime;
  /** Candidate plugin MCP servers allowed for this session. */
  readonly servers: readonly SessionMcpRelayCandidate[];
  /** Aborted when the runtime session closes or opening is cancelled. */
  readonly signal?: AbortSignal;
}

export interface SessionMcpRelayEndpoint {
  /** Owning plugin display/namespace name (`pluginNameOf`). */
  readonly plugin: string;
  readonly pluginId?: string;
  /** Server key declared in `.mcp.json` or `plugin.json`. */
  readonly server: string;
  /** Canonical server name (`plugin:<plugin>:<server>`). */
  readonly canonicalName: string;
  /** Local loopback HTTP endpoint URL (`http://127.0.0.1:<port>/...` or `http://[::1]:<port>/...`). */
  readonly url: string;
  /** Per-session auth headers only (e.g. `Authorization: Bearer <ephemeral-session-token>`). Never upstream OAuth tokens. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly toolTimeoutSeconds?: number;
  readonly alwaysLoad?: boolean;
}

export interface SessionMcpRelayLease {
  /** Loopback HTTP MCP endpoints issued for this session only. */
  readonly endpoints: readonly SessionMcpRelayEndpoint[];
  /**
   * Canonical names of servers owned by the relay, including relay-managed servers that are currently
   * disconnected/unauthenticated so the runtime never falls back to raw upstream URLs.
   */
  readonly handledCanonicalNames: readonly string[];
  /**
   * Optional canonical names explicitly kept on Claude native OAuth pass-through (e.g. Figma).
   * Passed through with original `plugin:<plugin>:<server>` config on Claude and skipped on Codex/agy.
   */
  readonly claudeOauthCanonicalNames?: readonly string[];
  /** Optional non-secret skip reasons for relay-managed servers not attached to this session. */
  readonly skipped?: readonly { readonly canonicalName: string; readonly reason: string }[];
  /** Revokes this session's relay token(s) and drops its lease. Must be idempotent. */
  release(): Promise<void> | void;
}

export interface SessionMcpRelayPort {
  open(request: SessionMcpRelayOpenRequest): Promise<SessionMcpRelayLease>;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Verifies that a relay endpoint uses loopback HTTP without embedded URL credentials. */
export function isLoopbackHttpUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  if (parsed.username || parsed.password) return false;
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}
