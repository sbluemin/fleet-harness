import { withEstimatedContextSession } from "./context-estimate.js";
import { randomUUID } from "node:crypto";

import { RuntimeError, type RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import { createCodexRuntime, locateCodexExecutable } from "@fleet-console/agent-runtime/codex";
import {
  compactThresholdTokens, findCatalogModel, runtimeNativeModel, type CompactCeiling, type ModelSpeedChoice,
} from "@fleet-console/models";

import { buildAntigravityRuntimeInputs } from "../runtime-inputs/antigravity.js";
import { prepareSessionPluginInjection } from "../runtime-inputs/plugin-injection.js";
import { chatChildEnv, withCallerSessionId } from "./launch-env.js";
import {
  checkRuntimeMcpTokens, withHomeMigration,
  type AgentRuntimeRequest, type ChatRuntimeRequest, type RuntimeHosts, type StdioHost,
} from "./runtime-port.js";
import { delegate, unavailableTransport } from "./runtime-session.js";

export async function openCodex(host: StdioHost, home: string, request: AgentRuntimeRequest | ChatRuntimeRequest, options: {
  readonly compactCeiling?: CompactCeiling | null;
  readonly modelSpeed?: ModelSpeedChoice;
  readonly pluginHomes?: RuntimeHosts["pluginHomes"];
  readonly mcpRelay?: RuntimeHosts["mcpRelay"];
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
  const label = chat ? request.label : `agent:${randomUUID()}`;
  const env = chatChildEnv(process.env);
  const internalNames = new Set([...(inputs.servedMcpServers ?? []), ...groups].map(({ name }) => name));
  return await withHomeMigration(options.pluginHomes, "codex", home, async (migration) => {
    const lifetime = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, lifetime.signal]) : lifetime.signal;
    let injected: Awaited<ReturnType<typeof prepareSessionPluginInjection>> | undefined;
    let built: Awaited<ReturnType<typeof buildAntigravityRuntimeInputs>> | undefined;
    const dispose = async () => {
      lifetime.abort();
      try { await built?.dispose(); } finally { await injected?.dispose(); }
    };
    try {
      injected = await prepareSessionPluginInjection({
        runtime: "codex",
        label,
        ...(chat && inputs.additionalDirectories ? { theaterDirs: inputs.additionalDirectories } : {}),
        ...(inputs.plugins ? { plugins: inputs.plugins } : {}),
        ...(inputs.externalMcpServers ? { externalMcpServers: inputs.externalMcpServers } : {}),
        ...(inputs.env ? { env: inputs.env } : {}),
        baseEnv: env,
        reservedMcpNames: internalNames,
        ...(options.mcpRelay?.() ? { relay: options.mcpRelay() } : {}),
        ...(migration.duplicates.length ? { duplicates: migration.duplicates } : {}),
        ...(migration.failed ? { homePrepareFailed: true } : {}),
        signal,
      });
      built = await buildAntigravityRuntimeInputs({
        ...(inputs.servedMcpServers ? { servedMcpServers: inputs.servedMcpServers } : {}),
        embeddedToolGroups: groups,
        ...(injected.stdioMcpEndpoints.length ? { preparedMcpEndpoints: injected.stdioMcpEndpoints } : {}),
        ...(inputs.additionalDirectories ? { additionalDirectories: inputs.additionalDirectories } : {}),
      }, {
        transport: host.transport ?? unavailableTransport(), label, cwd: request.cwd, env, signal,
      });
      checkRuntimeMcpTokens(built.mcp, internalNames);
      // The same tool scope a Claude session of this role gets: chat removes tools from the full set
      // (bypassPermissions), an agent lists its builtins (dontAsk). Neither asks the person.
      const disabled = chat ? new Set([...(request.policy.sdk.request?.disallowedTools ?? []), ...request.disallowedTools ?? []]) : undefined;
      const has = (...names: string[]) => chat ? names.every((name) => !disabled!.has(name)) : names.some((name) => request.builtins.includes(name));
      const port = createCodexRuntime({
        executable, spawnProcess: host.spawnProcess, codexHome: home,
        ...(chat && inputs.additionalDirectories ? { skillFiles: injected.codexSkillFiles } : {}),
        env: withCallerSessionId({ ...env, ...inputs.env }, chat ? request.objectiveId : request.callerSessionId),
        contextWindow, compactAt: !chat && request.compactAt ? Math.min(request.compactAt, threshold) : threshold,
        // Claude's Bash writes and reaches the network as freely as Edit and Write do.
        fullAccess: has("Bash") || has("Edit") || has("Write"),
        shell: has("Bash"),
        webSearch: has("WebSearch"),
        subagents: has("Agent", "Task"),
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
        ...(injected.codexSkillRoots.length ? { skillRoots: injected.codexSkillRoots } : {}),
        ...(prompt && prompt.mode !== "preset" ? { instructions: prompt } : {}),
        ...(chat && request.persistSession ? { persistSession: true } : {}),
        ...(chat && request.resumeSessionId ? { resumeSessionId: request.resumeSessionId } : {}),
        ...(request.effort ? { effort: request.effort } : {}), ...(request.signal ? { signal: request.signal } : {}),
      });
      request.onInjectionManifest?.(injected.manifest, injected.readSkill);
      // Codex 0.177.4 loads only "- mcp__<server>" names (no tool descriptions/schemas) and omits
      // skill descriptions/bodies. Count the short catalog entry for each selected plugin skill.
      const fleetMcp = built.mcp
        .filter((endpoint) => internalNames.has(endpoint.name))
        .map((endpoint) => ({ server: endpoint.name, name: `mcp__${endpoint.name}`, text: `- mcp__${endpoint.name}` }));
      const listed = await session.listSkills?.();
      const projects = injected.projectSkills;
      const estimated = withEstimatedContextSession(session, {
        skills: (listed ?? []).flatMap(({ name }) => {
          const path = projects.get(name);
          return path ? [{ name, path, source: "projectSettings", text: name }] : [];
        }),
        ...(prompt && prompt.mode !== "preset" ? { systemPrompt: prompt.text } : {}),
        mcpTools: fleetMcp, injected: injected.manifest,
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
  });
}
