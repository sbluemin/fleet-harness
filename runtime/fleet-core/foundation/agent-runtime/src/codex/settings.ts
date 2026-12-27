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
  /** Only these caller-selected files can become slash completions. */
  readonly skillFiles?: ReadonlyMap<string, string>;
  readonly contextWindow: number;
  readonly compactAt: number;
  /**
   * Fleet never asks the person to approve a tool call, as Claude's `bypassPermissions` and agy's
   * `--dangerously-skip-permissions`. A session that may write runs unsandboxed with network access;
   * one with no write tool stays read-only. The caller decides which from its tool scope.
   */
  readonly fullAccess?: boolean;
  readonly shell?: boolean;
  /** Codex sub-agents, the counterpart of Claude's `Agent` tool. */
  readonly subagents?: boolean;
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
    // The caller already scoped these tools. Without "approve", Codex asks before any tool that is not
    // marked read-only and, under approval policy "never", refuses it unless the sandbox is fully open.
    const shared = { tool_timeout_sec: 1800, default_tools_approval_mode: "approve" };
    servers[endpoint.name] = endpoint.transport === "http"
      ? { url: endpoint.url, http_headers: endpoint.headers, ...shared }
      : { command: endpoint.command, args: endpoint.args, env: endpoint.env, ...shared };
  }
  return {
    // Codex 0.177.4 reports floor(95% of the configured window) and caps the automatic
    // threshold at floor(90%). Compensate for both reserves, not Claude's 33k reserve.
    model_context_window: Math.max(Math.ceil(contextWindow * 100 / 95), Math.ceil(compactAt * 100 / 90)),
    model_auto_compact_token_limit: compactAt,
    features: {
      shell_snapshot: false, shell_tool: !!options.shell, unified_exec: !!options.shell,
      plugins: enablePlugins, hooks: enablePlugins, image_generation: false,
      ...(options.subagents ? {} : { multi_agent: false, multi_agent_v2: false }),
    },
    ...(options.plugins ? { plugins: options.plugins } : {}),
    web_search: options.webSearch ? "live" : "disabled",
    mcp_servers: servers,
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
