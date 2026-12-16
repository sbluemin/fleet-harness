import { RuntimeError, type RuntimeModelSelection, type RuntimeOpenRequest } from "../canonical/index.js";
import type { StdioProcessSpawner } from "../stdio/process.js";
import { array, object, text, type Fields } from "../stdio/wire.js";

export interface CodexExecutable {
  readonly command: string;
  readonly prefixArgs: readonly string[];
}

export interface CodexRuntimeOptions {
  readonly executable: CodexExecutable;
  readonly spawnProcess: StdioProcessSpawner;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly codexHome: string;
  readonly contextWindow: number;
  readonly compactAt: number;
  readonly workspaceWrite?: boolean;
  readonly interactiveApprovals?: boolean;
  readonly shell?: boolean;
  readonly webSearch?: boolean;
  readonly plugins?: Readonly<Record<string, { enabled: boolean }>>;
  /** The caller owns catalog aliases and service-tier eligibility. */
  readonly resolveModel?: (selection: RuntimeModelSelection) => RuntimeModelSelection & { serviceTier?: "priority" | "ultrafast" };
}

export function threadConfig(options: CodexRuntimeOptions, request: RuntimeOpenRequest): Fields {
  const { contextWindow, compactAt } = options;
  const enablePlugins = Object.values(options.plugins ?? {}).some((plugin) => plugin.enabled);
  if (!Number.isSafeInteger(contextWindow) || !Number.isSafeInteger(compactAt) || compactAt <= 0 || compactAt > contextWindow) {
    throw new RuntimeError("invalid-request", "Invalid Codex context or compaction threshold.");
  }
  if (request.instructions && !request.instructions.text.trim()) throw new RuntimeError("invalid-request", "Empty instructions.");
  const servers: Fields = Object.create(null);
  for (const endpoint of request.mcp ?? []) {
    if (!/^[a-zA-Z0-9_-]+$/.test(endpoint.name) || endpoint.name in servers) {
      throw new RuntimeError("invalid-request", "Invalid or duplicate Codex MCP server name.");
    }
    servers[endpoint.name] = endpoint.transport === "http"
      ? { url: endpoint.url, http_headers: endpoint.headers, tool_timeout_sec: 1800 }
      : { command: endpoint.command, args: endpoint.args, env: endpoint.env, tool_timeout_sec: 1800 };
  }
  return {
    // Codex 0.177.4 reports floor(95% of the configured window) and caps the automatic
    // threshold at floor(90%). Compensate for both reserves, not Claude's 33k reserve.
    model_context_window: Math.max(Math.ceil(contextWindow * 100 / 95), Math.ceil(compactAt * 100 / 90)),
    model_auto_compact_token_limit: compactAt,
    features: {
      shell_snapshot: false, shell_tool: !!options.shell, unified_exec: !!options.shell,
      plugins: enablePlugins, hooks: enablePlugins, image_generation: false,
    },
    plugins: options.plugins,
    web_search: options.webSearch ? "live" : "disabled",
    mcp_servers: servers,
    ...(options.workspaceWrite ? { sandbox_workspace_write: { writable_roots: request.additionalRoots ?? [] } } : {}),
  };
}

/** Check the selected account's catalog, not a global CLI version or a list from another home. */
export function selectModel(models: readonly Fields[], options: CodexRuntimeOptions, selection: RuntimeModelSelection) {
  const native = options.resolveModel?.(selection) ?? selection;
  const entry = models.find((item) => item.id === native.model || item.model === native.model);
  const model = text(entry?.model);
  if (!entry || !model) throw new RuntimeError("unsupported", "The selected model is not available in this Codex account.");
  const effort = native.effort ?? text(entry.defaultReasoningEffort);
  if (!effort || !array(entry.supportedReasoningEfforts).some((option) => object(option).reasoningEffort === effort)) {
    throw new RuntimeError("unsupported", "This Codex model does not support the selected reasoning effort.");
  }
  const serviceTier = "serviceTier" in native ? native.serviceTier : undefined;
  if (serviceTier && !array(entry.serviceTiers).some((tier) => object(tier).id === serviceTier)) {
    throw new RuntimeError("unsupported", "This Codex account does not offer the selected speed for this model.");
  }
  return { model, effort, serviceTier: serviceTier ?? "default" };
}
