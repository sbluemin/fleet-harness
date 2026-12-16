import { buildModelLoadout, buildEnabledModels, canonicalModelCandidateId } from "./model-loadout.js";
import { evaluateModelCandidateModels, evaluateModelAllowance } from "./routing-allowance.js";
import { visibleDelegationModels, type ModelAssignmentExposure } from "./routing-assignment.js";
import { buildCatalogModelConstraints } from "../models.js";
import { routingBatchInstructions, routingDifficulty, routingSeatEffort, type RoutingChoice } from "./routing-decision.js";

export interface ModelRoutingBatchItem { readonly key: string; readonly prompt: string }
export interface ModelRoutingBatchDecision {
  readonly key: string;
  readonly model: string;
  readonly effort?: string;
  readonly via: "route" | "rule" | "least-used";
  readonly because: string;
}
export interface ModelRoutingBatchOptions {
  readonly choose: (input: {
    readonly state: Readonly<Record<string, unknown>>;
    readonly instructions: readonly string[];
    readonly criteria: Readonly<Record<string, string>>;
    readonly difficulty: typeof routingDifficulty;
    readonly tasks: readonly string[];
  }, signal?: AbortSignal) => Promise<Readonly<Record<string, RoutingChoice>>>;
  readonly signal?: AbortSignal;
  readonly refreshExposure?: () => ModelAssignmentExposure;
  /** 실제로 확정·저장된 지휘관 모델·강도. 앞 턴의 판단 답이 아니다. */
  readonly commanderAssignment?: { readonly model: string; readonly effort?: string };
}
export class NoEnabledCatalogModelsError extends Error {}

/** 상위 세션 전용 배치. 하위 에이전트·Workflow 배정 정책에는 critical 폴백을 추가하지 않는다. */
export async function decideModelRoutingBatch(
  items: readonly ModelRoutingBatchItem[], exposure: ModelAssignmentExposure, options: ModelRoutingBatchOptions,
): Promise<readonly ModelRoutingBatchDecision[]> {
  const abort = () => { if (options.signal?.aborted) throw options.signal.reason ?? new Error("Aborted"); };
  abort();
  const current = options.refreshExposure?.() ?? exposure;
  if (!visibleDelegationModels(current).length) throw new NoEnabledCatalogModelsError("no_enabled_models");
  const candidates = evaluateModelCandidateModels(current);
  const enabled = buildEnabledModels(current).models;
  const sole = candidates.length === 1 && (enabled.find(row => row.model === canonicalModelCandidateId(candidates[0]!.model))?.efforts.length ?? 0) <= 1;
  let choices: Readonly<Record<string, RoutingChoice>> = {};
  let reason = candidates.length ? "sole candidate" : "all enabled models are critical";
  if (candidates.length && !sole) {
    const tasks = items.map((item, index) => ({ id: `t${index}`, prompt: item.prompt }));
    try {
      const commander = options.commanderAssignment;
      choices = await options.choose({
        state: {
          model_pool: buildModelLoadout(current), tasks,
          ...(commander ? { commanderAssignment: { model: commander.model, ...(commander.effort ? { effort: commander.effort } : {}) } } : {}),
        },
        instructions: routingBatchInstructions, difficulty: routingDifficulty,
        criteria: Object.fromEntries(candidates.map((entry, index) => [`c${index}`, canonicalModelCandidateId(entry.model)])),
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
  const visible = visibleDelegationModels(latest);
  if (!visible.length) throw new NoEnabledCatalogModelsError("no_enabled_models");
  const allowed = evaluateModelCandidateModels(latest);
  const rows = buildEnabledModels(latest).models;
  const decisions = items.map((item, index): ModelRoutingBatchDecision => {
    const choice = choices[`t${index}`];
    const selected = sole ? candidates[0]?.model : candidates.find((_, n) => choice?.seat === `c${n}`)?.model;
    const routed = selected && allowed.some(entry => entry.model.id === selected.id) ? selected : undefined;
    const rule = allowed[0]?.model;
    const leastUsed = () => visible.reduce((best, model) => {
      const remaining = (candidate: typeof model) => evaluateModelAllowance(latest.quota?.[candidate.provider], buildCatalogModelConstraints(candidate)).remainingPercent ?? -1;
      return remaining(model) > remaining(best) ? model : best;
    });
    const model = routed ?? rule ?? leastUsed();
    const id = canonicalModelCandidateId(model);
    const effort = routingSeatEffort(rows.find(row => row.model === id)?.efforts ?? [], routed ? choice?.difficulty : undefined);
    return { key: item.key, model: id, ...(effort ? { effort } : {}), via: routed ? "route" : rule ? "rule" : "least-used", because: routed ? (sole ? "sole candidate" : "AI model") : reason };
  });
  abort();
  for (const decision of decisions) {
    const model = visible.find(model => canonicalModelCandidateId(model) === decision.model)!;
    latest.providerLoad?.set(model.provider, (latest.providerLoad.get(model.provider) ?? 0) + 1);
    latest.distribution?.record(model.provider, latest);
  }
  return decisions;
}
