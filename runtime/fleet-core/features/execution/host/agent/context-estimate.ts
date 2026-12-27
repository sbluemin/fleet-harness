import type { RuntimeContextUsage, RuntimeSession } from "@fleet-console/agent-runtime/canonical";

import type { SessionInjectionManifest } from "@fleet-console/protocol/features/execution/shared/session-injection";
import { delegate } from "./runtime-session.js";

export const ESTIMATED_SYSTEM_PROMPT_LABEL = "System prompt";
export const ESTIMATED_MCP_TOOLS_LABEL = "MCP tools";
export const ESTIMATED_SKILLS_LABEL = "Skills";
export const ESTIMATED_CONVERSATION_LABEL = "Conversation and other";

/** One visible MCP catalog entry, e.g. a server name when tools are deferred. */
export interface EstimatedMcpToolMaterial {
  readonly name: string;
  readonly server?: string;
  /** Only the text eagerly loaded into context (never deferred/lazy tool schemas). */
  readonly text: string;
}

/** One skill entry whose text is actually loaded into the model context. */
export interface EstimatedSkillMaterial {
  readonly name: string;
  /** Only the text eagerly loaded into context (never unread SKILL.md bodies). */
  readonly text: string;
  readonly source?: string;
  readonly plugin?: string;
  readonly pluginId?: string;
  readonly path?: string;
}

/**
 * Independent input for estimating a session's context breakdown.
 * Callers supply only materials verified to load into context and exclude lazy/unverified entries.
 */
export interface ContextEstimateMaterials {
  readonly systemPrompt?: string;
  readonly injected?: SessionInjectionManifest;
  readonly mcpTools?: readonly EstimatedMcpToolMaterial[];
  readonly skills?: readonly EstimatedSkillMaterial[];
}

/** Coarse, dependency-free UTF-8 token estimate (~4 bytes per token). */
function estimateTextTokens(text: string | undefined): number {
  if (!text || !text.trim()) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / 4));
}

type WeightedItem =
  | { readonly kind: "system"; readonly raw: number }
  | { readonly kind: "mcp"; readonly raw: number; readonly tool: Omit<EstimatedMcpToolMaterial, "text"> }
  | { readonly kind: "skill"; readonly raw: number; readonly skill: Omit<EstimatedSkillMaterial, "text"> };

/**
 * Scales positive integer weights proportionally so their integer sum equals `target` exactly
 * using the largest-remainder (Hamilton) method.
 */
function scaleToTarget(weights: readonly number[], target: number): number[] {
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (target <= 0 || totalWeight <= 0) return weights.map(() => 0);
  const exact = weights.map((weight) => (weight * target) / totalWeight);
  const floored = exact.map((value) => Math.floor(value));
  const deficit = target - floored.reduce((sum, value) => sum + value, 0);
  if (deficit > 0) {
    const order = exact
      .map((value, index) => ({ index, remainder: value - floored[index]!, weight: weights[index]! }))
      .sort((left, right) => right.remainder - left.remainder || right.weight - left.weight || left.index - right.index);
    for (let i = 0; i < deficit && i < order.length; i += 1) {
      floored[order[i]!.index]! += 1;
    }
  }
  return floored;
}

/** Size the fixed portion only once per session. Keep neither instructions nor tool text in the estimator. */
function prepareEstimate(materials: ContextEstimateMaterials) {
  const items: WeightedItem[] = [];
  const systemRaw = estimateTextTokens(materials.systemPrompt);
  if (systemRaw > 0) items.push({ kind: "system", raw: systemRaw });

  // Only delivered entries have a visible name. Never count skip notices, duplicate homes or plugin declarations.
  const injected = materials.injected;
  const servers = new Map(injected?.mcpServers.map((row) => [row.canonicalName, row]));
  const aliases = new Set([...servers.values()].flatMap((row) => [row.sessionName, row.canonicalName]));
  const mcpTools: EstimatedMcpToolMaterial[] = [
    ...(materials.mcpTools ?? []).filter((row) => !row.server || !aliases.has(row.server)),
    ...[...servers.values()].map(({ sessionName }) => ({ name: sessionName, server: sessionName, text: sessionName })),
  ];
  const seenMcp = new Set<string>();
  for (const tool of mcpTools) {
    const name = tool.name.trim();
    if (!name) continue;
    const server = tool.server?.trim() || undefined;
    const key = `${(server ?? "").toLowerCase()}\0${name.toLowerCase()}`;
    if (seenMcp.has(key)) continue;
    seenMcp.add(key);
    const raw = estimateTextTokens(tool.text);
    if (raw > 0) items.push({ kind: "mcp", raw, tool: { name, ...(server ? { server } : {}) } });
  }

  const seenSkills = new Set<string>();
  const pluginSkills = injected?.skills.map(({ name, plugin }) => ({
    name, plugin, source: "plugin", text: `${plugin}:${name}`,
  })) ?? [];
  for (const skill of [...pluginSkills, ...materials.skills ?? []]) {
    const name = skill.name.trim();
    if (!name) continue;
    const key = `${(skill.plugin ?? "").trim().toLowerCase()}\0${name.toLowerCase()}`;
    if (seenSkills.has(key)) continue;
    seenSkills.add(key);
    const { text, ...metadata } = skill;
    const raw = estimateTextTokens(text);
    if (raw > 0) items.push({ kind: "skill", raw, skill: { ...metadata, name } });
  }

  const rawSum = items.reduce((sum, item) => sum + item.raw, 0);
  return { items, rawSum };
}

export function withEstimatedContextBreakdown(usage: RuntimeContextUsage, materials: ContextEstimateMaterials) {
  return applyEstimate(usage, prepareEstimate(materials));
}

function applyEstimate(usage: RuntimeContextUsage, { items, rawSum }: ReturnType<typeof prepareEstimate>): RuntimeContextUsage {
  if (usage.breakdown?.length) return usage;
  const total = usage.usedTokens;
  if (total === undefined || !Number.isSafeInteger(total) || total < 0) return usage;
  const totalSource = usage.totalSource ?? "measured";
  if (total === 0) return { ...usage, totalSource };

  const allocated = rawSum > total ? scaleToTarget(items.map((item) => item.raw), total) : items.map((item) => item.raw);
  const remainder = rawSum > total ? 0 : total - rawSum;

  let systemTokens = 0;
  const mcpTools: NonNullable<RuntimeContextUsage["mcpTools"]>[number][] = [];
  const skills: NonNullable<RuntimeContextUsage["skills"]>[number][] = [];

  for (let i = 0; i < items.length; i += 1) {
    const tokens = allocated[i]!;
    if (tokens <= 0) continue;
    const item = items[i]!;
    if (item.kind === "system") {
      systemTokens += tokens;
    } else if (item.kind === "mcp") {
      mcpTools.push({
        name: item.tool.name,
        ...(item.tool.server ? { server: item.tool.server } : {}),
        tokens,
      });
    } else {
      skills.push({
        name: item.skill.name,
        tokens,
        ...(item.skill.source ? { source: item.skill.source } : {}),
        ...(item.skill.plugin ? { plugin: item.skill.plugin } : {}),
        ...(item.skill.pluginId ? { pluginId: item.skill.pluginId } : {}),
        ...(item.skill.path ? { path: item.skill.path } : {}),
      });
    }
  }

  const mcpTokens = mcpTools.reduce((sum, tool) => sum + tool.tokens, 0);
  const skillTokens = skills.reduce((sum, skill) => sum + skill.tokens, 0);
  const breakdown: { readonly label: string; readonly tokens: number }[] = [];
  if (systemTokens > 0) breakdown.push({ label: ESTIMATED_SYSTEM_PROMPT_LABEL, tokens: systemTokens });
  if (mcpTokens > 0) breakdown.push({ label: ESTIMATED_MCP_TOOLS_LABEL, tokens: mcpTokens });
  if (skillTokens > 0) breakdown.push({ label: ESTIMATED_SKILLS_LABEL, tokens: skillTokens });
  if (remainder > 0) breakdown.push({ label: ESTIMATED_CONVERSATION_LABEL, tokens: remainder });

  return {
    ...usage,
    totalSource,
    breakdownSource: "estimated",
    breakdown,
    ...(mcpTools.length > 0 ? { mcpTools } : {}),
    ...(skills.length > 0 ? { skills } : {}),
  };
}

/**
 * Wraps a RuntimeSession so context events and `getContextUsage()` attach an estimated breakdown
 * whenever the runtime reports measured occupancy without a breakdown.
 */
export function withEstimatedContextSession(
  session: RuntimeSession,
  materials: ContextEstimateMaterials,
): RuntimeSession {
  const prepared = prepareEstimate(materials);
  return delegate(session, {
    events: (async function* () {
      for await (const event of session.events) {
        yield event.kind === "context"
          ? { ...event, usage: applyEstimate(event.usage, prepared) }
          : event;
      }
    })(),
    ...(session.getContextUsage ? {
      async getContextUsage() {
        const usage = await session.getContextUsage!();
        return usage ? applyEstimate(usage, prepared) : usage;
      },
    } : {}),
  });
}
