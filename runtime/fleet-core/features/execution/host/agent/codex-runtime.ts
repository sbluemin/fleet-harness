import { randomUUID } from "node:crypto";

import { RuntimeError, type RuntimeMcpEndpoint, type RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import { createCodexRuntime, locateCodexExecutable } from "@fleet-console/agent-runtime/codex";
import { assertInternalMcpTokensNotShared } from "@fleet-console/agent-runtime/mcp";
import {
  compactThresholdTokens, findCatalogModel, runtimeNativeModel, type CompactCeiling, type ModelSpeedChoice,
} from "@fleet-console/models";

import { buildAntigravityRuntimeInputs } from "../runtime-inputs/antigravity.js";
import type { InjectedSkillEntry, SessionInjectionManifest } from "@fleet-console/protocol/features/execution/shared/session-injection";
import { withEstimatedContextSession } from "./context-estimate.js";
import { chatChildEnv, withCallerSessionId } from "./launch-env.js";
import type { AgentRuntimeRequest, StdioHost, ChatRuntimeRequest } from "./runtime-port.js";
import { delegate, unavailableTransport } from "./runtime-session.js";

/** Validate after external ${VAR} expansion and before either set of endpoints reaches the child. */
function checkMcp(mcp: readonly RuntimeMcpEndpoint[], internal: ReadonlySet<string>): void {
  const http = mcp.flatMap((endpoint) => endpoint.transport === "http" ? [{
    type: "http" as const, name: endpoint.name, url: endpoint.url,
    headers: Object.entries(endpoint.headers ?? {}).map(([name, value]) => ({ name, value })),
  }] : []);
  const tokens = http.flatMap((server) => !internal.has(server.name) ? [] : server.headers.flatMap(({ name, value }) => {
    const token = name.toLowerCase() === "authorization" && /^Bearer (.+)$/i.exec(value)?.[1];
    return token ? [{ serverName: server.name, token }] : [];
  }));
  assertInternalMcpTokensNotShared(http, tokens);
  for (const endpoint of mcp) {
    if (internal.has(endpoint.name)) continue;
    const values = endpoint.transport === "http" ? [endpoint.url] : [endpoint.command, ...endpoint.args ?? [], ...Object.values(endpoint.env ?? {})];
    if (tokens.some(({ token }) => values.some((value) => value.includes(token)))) throw new RuntimeError("invalid-request", "Invalid external MCP credentials.");
  }
}

export async function openCodex(host: StdioHost, home: string, request: AgentRuntimeRequest | ChatRuntimeRequest, options: {
  readonly skills?: readonly InjectedSkillEntry[];
  readonly compactCeiling?: CompactCeiling | null;
  readonly modelSpeed?: ModelSpeedChoice;
  /** Installed disabled in the account home; only the owning role's selection is enabled in memory. */
  readonly plugins?: Readonly<Record<string, { enabled: boolean }>>;
}): Promise<RuntimeSession> {
  const chat = "policy" in request;
  // Codex's code-mode tools are not fully removed by disabling shell_tool. Never silently
  // promote a tool-free judge into an agent that can read files or execute programs.
  if (!chat && request.isolateTools) throw new RuntimeError("unsupported", "Codex cannot guarantee a tool-free session.");
  const executable = locateCodexExecutable({ env: process.env });
  if (!executable) throw new Error(chat ? "chat_cli_unavailable" : "agent_cli_unavailable");
  const initial = findCatalogModel(request.model);
  if (initial?.provider !== "codex" || !initial.contextWindow) throw new RuntimeError("invalid-request", "Not a Codex model.");
  const contextWindow = initial.contextWindow;
  const threshold = compactThresholdTokens(contextWindow, options.compactCeiling);
  const inputs = chat ? await request.inputs({ abortOnCallDisconnect: true }) : request.inputs;
  const groups = [
    ...inputs.embeddedToolGroups ?? [],
    ...(inputs.embeddedServers ?? []).flatMap((server) => server.tools?.length ? [{ name: server.name, tools: server.tools,
      ...(server.instructions ? { instructions: server.instructions } : {}) }] : []),
  ];
  // The CLI loads managed plugin servers from its home. Do not also forward their Claude names.
  const externalMcpServers = Object.fromEntries(Object.entries(inputs.externalMcpServers ?? {}).filter(([name]) => !name.startsWith("plugin:")));
  const env = chatChildEnv(process.env);
  const lifetime = new AbortController();
  const built = await buildAntigravityRuntimeInputs({ ...inputs, embeddedToolGroups: groups, externalMcpServers }, {
    transport: host.transport ?? unavailableTransport(), label: chat ? request.label : `agent:${randomUUID()}`,
    cwd: request.cwd, env, signal: request.signal ? AbortSignal.any([request.signal, lifetime.signal]) : lifetime.signal,
  });
  const dispose = async () => { lifetime.abort(); await built.dispose(); };
  try {
    const internalMcp = new Set([...(inputs.servedMcpServers ?? []), ...groups].map(({ name }) => name));
    checkMcp(built.mcp, internalMcp);
    // The same tool scope a Claude session of this role gets: chat removes tools from the full set
    // (bypassPermissions), an agent lists its builtins (dontAsk). Neither asks the person.
    const disabled = chat ? new Set([...(request.policy.sdk.request?.disallowedTools ?? []), ...request.disallowedTools ?? []]) : undefined;
    const has = (...names: string[]) => chat ? names.every((name) => !disabled!.has(name)) : names.some((name) => request.builtins.includes(name));
    const port = createCodexRuntime({
      executable, spawnProcess: host.spawnProcess, codexHome: home,
      env: withCallerSessionId({ ...env, ...inputs.env }, chat ? request.objectiveId : request.callerSessionId),
      contextWindow, compactAt: !chat && request.compactAt ? Math.min(request.compactAt, threshold) : threshold,
      // Claude's Bash writes and reaches the network as freely as Edit and Write do.
      fullAccess: has("Bash") || has("Edit") || has("Write"),
      shell: has("Bash"),
      webSearch: has("WebSearch"),
      subagents: has("Agent", "Task"),
      ...(options.plugins ? { plugins: options.plugins } : {}),
      resolveModel({ model, effort }) {
        const entry = findCatalogModel(model);
        if (entry?.provider !== "codex" || entry.contextWindow !== contextWindow) throw new RuntimeError("unsupported", "This model requires a new session.");
        if (effort != null && (!entry.effort.supported || !entry.effort.levels.some((level) => level === effort))) {
          throw new RuntimeError("unsupported", "This effort is not in the Codex model catalog.");
        }
        const native = runtimeNativeModel(model, effort ?? undefined);
        if (!native || native.runtime !== "codex") throw new RuntimeError("invalid-request", "Not a Codex model.");
        const speed = options.modelSpeed && findCatalogModel(options.modelSpeed.model)?.id === entry.id ? options.modelSpeed.speed : "standard";
        if ((speed === "fast" && !entry.fastSupported) || (speed === "ultrafast" && !entry.ultrafastSupported)) {
          throw new RuntimeError("unsupported", "This speed is not in the Codex model catalog.");
        }
        return { ...native, ...(speed === "standard" ? {} : { serviceTier: speed === "fast" ? "priority" : "ultrafast" }) };
      },
    });
    const prompt = chat ? request.policy.sdk.request?.systemPrompt : request.instructions;
    const session = await port.open({
      model: request.model, cwd: request.cwd, mcp: built.mcp, additionalRoots: built.additionalRoots,
      ...(prompt && prompt.mode !== "preset" ? { instructions: prompt } : {}),
      ...(request.effort ? { effort: request.effort } : {}), ...(request.signal ? { signal: request.signal } : {}),
    });
    // Codex 0.177.4 loads only "- mcp__<server>" names (no tool descriptions/schemas) and omits
    // skill descriptions/bodies. Count the short catalog entry for each selected plugin skill.
    const fleetMcp = built.mcp
      .filter((endpoint) => internalMcp.has(endpoint.name))
      .map((endpoint) => ({ server: endpoint.name, name: `mcp__${endpoint.name}`, text: `- mcp__${endpoint.name}` }));
    const skills = options.skills ?? [];
    const injected: SessionInjectionManifest = {
      runtime: "codex", skills, mcpServers: [], plugins: [...new Set(skills.map((entry) => entry.plugin))],
    };
    request.onInjectionManifest?.(injected);
    const estimated = withEstimatedContextSession(session, {
      ...(prompt && prompt.mode !== "preset" && prompt.text ? { systemPrompt: prompt.text } : {}),
      mcpTools: fleetMcp, injected,
    });
    return delegate(estimated, {
      // AgentHost appends every text event, whereas chat needs both live deltas and a complete ledger block.
      ...(!chat ? { events: (async function* () {
        let streamed = false;
        for await (const event of estimated.events) {
          if (event.kind === "text") {
            const duplicate = event.complete && streamed;
            streamed = !event.complete;
            if (duplicate) continue;
          } else if (event.kind === "turn-ended") streamed = false;
          yield event;
        }
      })() } : {}),
      async close() { try { await estimated.close(); } finally { await dispose(); } },
    });
  } catch (error) { await dispose(); throw error; }
}
