import type { RuntimeModel, RuntimeModelId } from "@fleet-console/agent-runtime/canonical";
import { buildGatewayLoadout, buildGatewayEnabledModels, canonicalGatewayCandidateId } from "./model-loadout.js";
import { evaluateGatewayCandidateModels, evaluateModelAllowance } from "./routing-allowance.js";
import { visibleDelegationModels, type GatewayAssignmentExposure } from "./routing-assignment.js";
import { buildGatewayModelConstraints, type GatewayProvider } from "../models.js";
import { toAntigravityModelId } from "../model-family.js";
import { catalogAntigravityModelIntelligence } from "../settings/index.js";
import { routingBatchInstructions, routingDifficulty, routingSeatEffort, type RoutingChoice } from "./routing-decision.js";

export type GatewayRoutingTargetRole = "commander" | "member";
export interface GatewayRoutingBatchItem { readonly key: string; readonly prompt: string }
export interface GatewayRoutingBatchDecision extends RuntimeModelId {
  readonly key: string;
  /** Compatibility alias for callers that only requested Claude candidates. */
  readonly model: string;
  readonly effort?: string;
  readonly via: "route" | "rule" | "least-used";
  readonly because: string;
}
export interface GatewayRoutingBatchOptions {
  readonly choose: (input: {
    readonly state: Readonly<Record<string, unknown>>;
    readonly instructions: readonly string[];
    readonly criteria: Readonly<Record<string, string>>;
    readonly difficulty: typeof routingDifficulty;
    readonly tasks: readonly string[];
  }, signal?: AbortSignal) => Promise<Readonly<Record<string, RoutingChoice>>>;
  readonly signal?: AbortSignal;
  readonly refreshExposure?: () => GatewayAssignmentExposure;
  /** A projection hint only, not an authorization claim. Legacy callers receive only Claude targets. */
  readonly targetRole?: GatewayRoutingTargetRole;
  /** Host-confirmed, cached availability. This read never probes accounts, quota or starts a runtime. */
  readonly readAntigravityRoutingModels?: () => readonly RuntimeModel[] | undefined;
  /** 실제로 확정·저장된 지휘관 모델·강도. 앞 턴의 판단 답이 아니다. */
  readonly commanderAssignment?: { readonly model: string; readonly effort?: string };
}
export class NoEnabledGatewayModelsError extends Error {}

type Candidate = RuntimeModelId & {
  readonly judgeId: string;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  readonly provider?: GatewayProvider;
};
const ANTIGRAVITY_POOL = "antigravity:unobserved";

function antigravityModels(options: GatewayRoutingBatchOptions): readonly RuntimeModel[] {
  if (options.targetRole !== "commander" && options.targetRole !== "member") return [];
  const models = new Map<string, RuntimeModel>();
  try {
    for (const entry of options.readAntigravityRoutingModels?.() ?? []) {
      if (entry.model.runtime === "antigravity" && entry.model.id.trim() && !models.has(entry.model.id)) {
        models.set(entry.model.id, entry);
      }
    }
  } catch { return []; }
  return [...models.values()];
}

function readCandidates(exposure: GatewayAssignmentExposure, options: GatewayRoutingBatchOptions) {
  const visible = visibleDelegationModels(exposure);
  const rows = buildGatewayEnabledModels(exposure).models;
  const claude = (model: typeof visible[number]): Candidate => {
    const id = canonicalGatewayCandidateId(model);
    return { id, runtime: "claude", judgeId: id, provider: model.provider, efforts: rows.find(row => row.model === id)?.efforts ?? [] };
  };
  const antigravity = antigravityModels(options);
  const candidates = [
    ...evaluateGatewayCandidateModels(exposure).map(entry => claude(entry.model)),
    ...antigravity.map(({ model, efforts = [], defaultEffort }): Candidate => ({
      ...model, judgeId: toAntigravityModelId(model.id), efforts: efforts.map(effort => effort.id),
      ...(defaultEffort && efforts.some(effort => effort.id === defaultEffort) ? { defaultEffort } : {}),
    })),
  ];
  const leastUsed = () => {
    const remaining = (model: typeof visible[number]) => evaluateModelAllowance(exposure.quota?.[model.provider], buildGatewayModelConstraints(model)).remainingPercent;
    const model = visible.reduce<typeof visible[number] | undefined>((best, next) => {
      if (!best) return next;
      const available = remaining(next);
      const previous = remaining(best);
      return available !== undefined && (previous === undefined || available > previous) ? next : best;
    }, undefined);
    return model && claude(model);
  };
  if (!visible.length && !antigravity.length) throw new NoEnabledGatewayModelsError("no_enabled_models");
  return { candidates, leastUsed };
}

/** Objective sessions only. Child delegation, Gateway model catalogs, and the Claude judge are unchanged. */
export async function decideGatewayRoutingBatch(
  items: readonly GatewayRoutingBatchItem[], exposure: GatewayAssignmentExposure, options: GatewayRoutingBatchOptions,
): Promise<readonly GatewayRoutingBatchDecision[]> {
  const abort = () => { if (options.signal?.aborted) throw options.signal.reason ?? new Error("Aborted"); };
  abort();
  const current = options.refreshExposure?.() ?? exposure;
  const { candidates } = readCandidates(current, options);
  const sole = candidates.length === 1 && candidates[0]!.efforts.length <= 1;
  let choices: Readonly<Record<string, RoutingChoice>> = {};
  let reason = candidates.length ? "sole candidate" : "all enabled models are critical";
  if (candidates.length && !sole) {
    const tasks = items.map((item, index) => ({ id: `t${index}`, prompt: item.prompt }));
    const loadout = buildGatewayLoadout(current);
    const agy = candidates.filter(candidate => candidate.runtime === "antigravity");
    try {
      const commander = options.commanderAssignment;
      choices = await options.choose({
        state: {
          gateway_models: agy.length === 0 ? loadout : {
            ...loadout,
            quotaPools: { ...loadout.quotaPools, [ANTIGRAVITY_POOL]: { observation: "unknown" } },
            models: [...loadout.models, ...agy.map(candidate => ({
              modelId: candidate.judgeId, provider: "antigravity", quotaPool: ANTIGRAVITY_POOL, efforts: candidate.efforts,
              intelligence: catalogAntigravityModelIntelligence(candidate.id, candidate.efforts),
            }))],
          }, tasks,
          ...(commander ? { commanderAssignment: commander } : {}),
        },
        instructions: routingBatchInstructions, difficulty: routingDifficulty,
        criteria: Object.fromEntries(candidates.map((entry, index) => [`c${index}`, entry.judgeId])),
        tasks: tasks.map(task => task.id),
      }, options.signal);
      reason = "stale or invalid routing choice";
    } catch (error) {
      abort();
      reason = `routing decision failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  abort();
  const latest = options.refreshExposure?.() ?? current;
  const { candidates: allowed, leastUsed } = readCandidates(latest, options);
  const rule = allowed[0];
  const fallback = rule ?? leastUsed();
  if (!fallback) throw new NoEnabledGatewayModelsError("no_enabled_models");
  const decisions = items.map((item, index) => {
    const choice = choices[`t${index}`];
    const selected = sole ? candidates[0] : candidates.find((_, n) => choice?.seat === `c${n}`);
    const routed = selected && allowed.find(entry => entry.runtime === selected.runtime && entry.id === selected.id);
    const model = routed || fallback;
    const effort = routingSeatEffort(model.efforts, routed ? choice?.difficulty : undefined)
      ?? model.defaultEffort ?? (model.runtime === "antigravity" ? model.efforts[0] : undefined);
    const decision: GatewayRoutingBatchDecision = {
      key: item.key, model: model.id, runtime: model.runtime, id: model.id, ...(effort ? { effort } : {}),
      via: routed ? "route" : rule ? "rule" : "least-used", because: routed ? (sole ? "sole candidate" : "AI model") : reason,
    };
    return { decision, provider: model.provider };
  });
  abort();
  for (const { provider } of decisions) {
    if (!provider) continue; // No synthetic quota window, usage, or post-observation count for Antigravity.
    latest.providerLoad?.set(provider, (latest.providerLoad.get(provider) ?? 0) + 1);
    latest.distribution?.record(provider, latest);
  }
  return decisions.map(({ decision }) => decision);
}
