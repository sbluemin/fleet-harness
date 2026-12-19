import {
  buildCatalogModelConstraints, buildCatalogModelQuota, catalogModelIntelligence, catalogModelSummary, toClaudeModelId,
  type CatalogModel, type CatalogModelIntelligence, type ModelReasoningEffort,
} from "../models.js";
import { visibleDelegationModels } from "./routing-assignment.js";
import { normalizeRoutingQuota, type RoutingQuota } from "./routing-quota.js";
import { catalogModelContextWindow } from "../settings/index.js";
import { exposedEffortLadder } from "./exposure.js";
import type { ModelAssignmentExposure } from "./routing-assignment.js";
import { evaluateModelCandidateModels, type ModelCandidatePressure } from "./routing-allowance.js";

export interface ModelCandidate {
  readonly model: string;
  readonly fast: boolean;
  readonly efforts: readonly ModelReasoningEffort[];
  readonly summary: string;
  readonly pressure: ModelCandidatePressure;
}

export interface ModelCandidatesResponse {
  readonly candidates: readonly ModelCandidate[];
}

/** 선택 입력에 그대로 쓰는 정준 모델 ID. Claude는 별칭(`opus[1m]`), 나머지는 scoped ID(`codex--gpt-6.1-terra`). */
export function canonicalModelCandidateId(model: CatalogModel): string {
  return toClaudeModelId(model);
}

/**
 * 설정 화면에 기계적 규칙의 순서를 보여 주는 `candidates` 응답.
 *
 * 행은 `model`·`fast`·`efforts`·`summary`·`pressure` 다섯 필드뿐이다. 제외 모델·원시 쿼터 창·리셋 시각·최근 배정·선호 근거·순위는
 * 싣지 않으며, 배열 순서 자체가 여유 순서다.
 * 쿼터 미상은 `ok`가 아닌 `"unknown"`으로 끝에 둔다.
 */
export function buildModelCandidates(
  exposure: Pick<ModelAssignmentExposure, "delegationModels" | "effortExposure" | "quota">,
  now = Date.now(),
): ModelCandidatesResponse {
  const candidates: ModelCandidate[] = evaluateModelCandidateModels(exposure, now).map(
    ({ model, constraints, allowance }) => ({
      model: canonicalModelCandidateId(model),
      fast: model.fast === true,
      efforts: exposedEffortLadder(model.id, constraints.effortLadder, exposure.effortExposure),
      summary: catalogModelSummary(model),
      pressure: allowance.pressure,
    }),
  );
  return { candidates };
}

export function loadoutMetrics(efforts: readonly ModelReasoningEffort[], intelligence?: CatalogModelIntelligence) {
  if (!intelligence || !efforts.length) return {};
  const metrics: Partial<Record<"scores" | "cost" | "time", (number | null)[]>> = {};
  for (const [key, values] of [
    ["scores", intelligence.scores],
    ["cost", intelligence.costPerTaskUsd],
    ["time", intelligence.timePerTaskMinutes],
  ] as const) {
    if (!values) continue;
    const aligned = efforts.map(effort => values[effort] ?? null);
    if (aligned.some(value => value !== null)) metrics[key] = aligned;
  }
  return metrics;
}

export function routingCandidates(exposure: ModelAssignmentExposure, now: number) {
  return evaluateModelCandidateModels(exposure, now).map(({ model, constraints }) => ({
    model, constraints,
    efforts: exposedEffortLadder(model.id, constraints.effortLadder, exposure.effortExposure),
  }));
}

export function buildModelLoadout(exposure: ModelAssignmentExposure, now = Date.now()) {
  return buildRoutingLoadout(exposure, routingCandidates(exposure, now), now);
}

/** AI 판단용 model_pool. 지표 배열은 노출한 efforts 순서에 맞추고 관측값이 하나도 없으면 생략한다. */
export function buildRoutingLoadout(
  exposure: ModelAssignmentExposure, candidates: ReturnType<typeof routingCandidates>, now: number,
) {
  const quotaPools: Record<string, RoutingQuota> = {};
  const preference = [...new Set(exposure.providerPriority ?? [])];
  const models = candidates
    .map(({ model, constraints, efforts }) => {
      const providerQuota = exposure.quota?.[model.provider];
      const liveScopes = new Set((providerQuota?.windows ?? []).flatMap((window) => (window.scope === undefined ? [] : [window.scope])));
      // 풀 이름은 실제로 관측된 범위 가운데 가장 좁은 것을 쓴다 — 자기 하위 한도가 있으면 그 풀(Argon),
      // 없으면 같은 패밀리가 공유하는 풀이다. 모델이 공유하는 풀만 같은 `quotaPools` 키를 쓴다.
      const observed = [...constraints.quotaScopes].reverse().find((scope) => liveScopes.has(scope));
      const pool = observed !== undefined
        ? `${model.provider}:${observed}`
        : buildCatalogModelQuota(model).quotaPool;
      quotaPools[pool] ??= normalizeRoutingQuota(providerQuota, constraints.quotaScopes, now, model.provider);
      const rank = preference.indexOf(model.provider);
      // 카탈로그 창을 그대로 싣는다 — Claude 가족 항목은 모두 1M이다.
      const contextWindow = catalogModelContextWindow(model);
      return {
        modelId: canonicalModelCandidateId(model), provider: model.provider, quotaPool: pool, efforts,
        ...loadoutMetrics(efforts, catalogModelIntelligence(model.id)),
        ...(rank < 0 ? {} : { preferenceRank: rank + 1 }),
        ...(contextWindow === null ? {} : { contextWindow }),
      };
    });
  return { quotaPools, models,
    ...(exposure.distribution ? { recentAssignments: exposure.distribution.snapshot(exposure) } : {}),
  };
}

/** 켠 모델을 설정 순서대로 공개한다. 쿼터 압박과 그 순서는 이 응답에 싣지 않는다. */
export function buildEnabledModels(exposure: Pick<ModelAssignmentExposure, "delegationModels" | "effortExposure" | "quota">) {
  return { models: visibleDelegationModels(exposure).map(model => ({
    model: canonicalModelCandidateId(model), fast: model.fast === true,
    efforts: exposedEffortLadder(model.id, buildCatalogModelConstraints(model).effortLadder, exposure.effortExposure),
    summary: catalogModelSummary(model),
  })) };
}
export type EnabledModelsResponse = ReturnType<typeof buildEnabledModels>;
