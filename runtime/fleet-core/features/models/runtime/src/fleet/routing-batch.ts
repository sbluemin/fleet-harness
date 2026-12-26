import { buildRoutingLoadout, routingCandidates, canonicalModelCandidateId } from "./model-loadout.js";
import { availableRoutingModels, evaluateModelAllowance } from "./routing-allowance.js";
import type { ModelAssignmentExposure } from "./routing-assignment.js";
import { exposedEffortLadder } from "./exposure.js";
import { buildCatalogModelConstraints, catalogModelQualifiesForRole } from "../models.js";
import { routingBatchInstructions, routingDifficulty, routingSeatEffort, withinRoutingCeiling, type RoutingChoice } from "./routing-decision.js";

export interface ModelRoutingBatchItem { readonly key: string; readonly prompt: string }
export interface ModelRoutingBatchDecision {
  readonly key: string;
  readonly model: string;
  readonly effort?: string;
  readonly via: "route" | "rule" | "least-used";
  readonly because: string;
}
export interface ModelRoutingBatchOptions {
  readonly target?: "commander" | "member";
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

/** 쿼터를 통과한 조합 중 지휘관 추천이 하나라도 있을 때만 모델과 강도를 함께 좁힌다. */
function routingPool(exposure: ModelAssignmentExposure, target: ModelRoutingBatchOptions["target"], now: number) {
  const candidates = routingCandidates(exposure, now);
  if (target !== "commander") return candidates;
  const recommended = candidates.flatMap(candidate => {
    const efforts = candidate.efforts.filter(effort =>
      withinRoutingCeiling(effort) && catalogModelQualifiesForRole(candidate.model.id, effort, "lead"));
    return efforts.length ? [{ ...candidate, efforts }] : [];
  });
  return recommended.length ? recommended : candidates;
}

/** 상위 세션 전용 배치. 하위 에이전트·Workflow 배정 정책에는 critical 폴백을 추가하지 않는다. */
export async function decideModelRoutingBatch(
  items: readonly ModelRoutingBatchItem[], exposure: ModelAssignmentExposure, options: ModelRoutingBatchOptions,
): Promise<readonly ModelRoutingBatchDecision[]> {
  const abort = () => { if (options.signal?.aborted) throw options.signal.reason ?? new Error("Aborted"); };
  abort();
  const current = options.refreshExposure?.() ?? exposure;
  const now = Date.now();
  const candidates = routingPool(current, options.target, now);
  if (!candidates.length && !availableRoutingModels(current, now).length) throw new NoEnabledCatalogModelsError("no_enabled_models");
  const sole = candidates.length === 1 && candidates[0]!.efforts.length <= 1;
  let choices: Readonly<Record<string, RoutingChoice>> = {};
  let reason = candidates.length ? "sole candidate" : "all enabled models are critical";
  if (candidates.length && !sole) {
    const tasks = items.map((item, index) => ({ id: `t${index}`, prompt: item.prompt }));
    try {
      const commander = options.commanderAssignment;
      choices = await options.choose({
        state: {
          model_pool: buildRoutingLoadout(current, candidates, now), tasks,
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
  const checkedAt = Date.now();
  const visible = availableRoutingModels(latest, checkedAt);
  if (!visible.length) throw new NoEnabledCatalogModelsError("no_enabled_models");
  const allowed = routingPool(latest, options.target, checkedAt);
  const decisions = items.map((item, index): ModelRoutingBatchDecision => {
    const choice = choices[`t${index}`];
    const selected = sole ? candidates[0]?.model : candidates.find((_, n) => choice?.seat === `c${n}`)?.model;
    const routed = allowed.find(entry => entry.model.id === selected?.id);
    const rule = allowed[0];
    const leastUsed = () => visible.reduce((best, model) => {
      const remaining = (candidate: typeof model) => evaluateModelAllowance(latest.quota?.[candidate.provider], buildCatalogModelConstraints(candidate), checkedAt).remainingPercent ?? -1;
      return remaining(model) > remaining(best) ? model : best;
    });
    const candidate = routed ?? rule;
    const model = candidate?.model ?? leastUsed();
    const id = canonicalModelCandidateId(model);
    const efforts = candidate?.efforts ?? exposedEffortLadder(model.id, buildCatalogModelConstraints(model).effortLadder, latest.effortExposure);
    const effort = routingSeatEffort(efforts, routed ? choice?.difficulty : undefined);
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
