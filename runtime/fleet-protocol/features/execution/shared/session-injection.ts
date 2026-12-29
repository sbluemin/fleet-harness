/**
 * Secret-free summary of skills and MCP servers injected into a CLI session from the Console `plugins/` directory.
 *
 * Shared between host runtime injection and context breakdown provenance.
 * Must never contain tokens, headers, credentials, environment values, raw URLs, or filesystem paths.
 */

export type SessionInjectionRuntime = "claude" | "codex" | "antigravity";

export type InjectedMcpDelivery = "relay" | "claude-oauth" | "passthrough";

export interface InjectedSkillEntry {
  /** Exposed skill name (directory name under `skills/`). */
  readonly name: string;
  /** Owning plugin display/namespace name (`pluginNameOf`). */
  readonly plugin: string;
  /** Optional `plugin@marketplace` id when known. */
  readonly pluginId?: string;
}

export interface InjectedMcpEntry {
  /** Owning plugin display/namespace name (`pluginNameOf`). */
  readonly plugin: string;
  /** Optional `plugin@marketplace` id when known. */
  readonly pluginId?: string;
  /** Server key declared in `.mcp.json` or `plugin.json`. */
  readonly server: string;
  /** Canonical server name (`plugin:<plugin>:<server>`). */
  readonly canonicalName: string;
  /** Effective server name registered in the CLI session (normalized for Codex/agy). */
  readonly sessionName: string;
  /** Delivery mechanism used for this server (no URLs or secrets). */
  readonly delivery: InjectedMcpDelivery;
}

export interface SessionInjectionSkippedItem {
  readonly plugin?: string;
  readonly kind: "skill" | "mcp" | "plugin";
  readonly name: string;
  readonly reason: string;
}

export interface SessionInjectionDuplicateNotice {
  readonly fleetPluginId: string;
}

export interface SessionInjectionManifest {
  readonly runtime: SessionInjectionRuntime;
  /** Owning plugin names (`pluginNameOf`) included in this session. */
  readonly plugins: readonly string[];
  readonly skills: readonly InjectedSkillEntry[];
  readonly mcpServers: readonly InjectedMcpEntry[];
  /** Non-secret skip notices (e.g. name collision, unsupported transport, claude_oauth_only, home_duplicate, home_prepare_failed). */
  readonly skipped?: readonly SessionInjectionSkippedItem[];
  /** Fleet-owned plugins excluded because a duplicate home installation was reported by `prepareHome`. */
  readonly duplicates?: readonly SessionInjectionDuplicateNotice[];
}
