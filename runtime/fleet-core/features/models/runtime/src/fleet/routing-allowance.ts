import { isQuotaWindowExhausted, maxObservationAgeMs } from "@fleet-console/protocol/features/models/shared/quota";
import { isProviderCatalogVisible } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import { buildCatalogModelConstraints, type CatalogModel, type CatalogModelConstraints, type ModelQuotaScope } from "../models.js";
import { deriveQuotaWindowRisk, type QuotaWindowPressure } from "../quota/pressure.js";
import type { CatalogProviderQuota, ModelQuotaSnapshot } from "./quota-snapshot.js";
import type { ModelAssignmentExposure } from "./routing-assignment.js";
import { bindingQuotaWindows } from "./routing-quota.js";

/** 압박이 센 순서. 한 모델을 여러 창이 묶으면 가장 restrictive한 평결이 이긴다. */
const SEVERITY: Readonly<Record<QuotaWindowPressure, number>> = { ok: 0, elevated: 1, critical: 2 };

export type ModelCandidatePressure = QuotaWindowPressure | "unknown";

const CANDIDATE_PRESSURE_ORDER: Readonly<Record<ModelCandidatePressure, number>> = {
  ok: 0,
  elevated: 1,
  unknown: 2,
  critical: 3,
};

export interface CatalogModelAllowance {
  readonly pressure: ModelCandidatePressure;
  readonly remainingPercent?: number;
  readonly sustainableHeadroom?: number;
  /** 병목 제한이 처음으로 회복되는 리셋까지 남은 초. 원시 창 없이 남은 시간만 싣는다. */
  readonly resetsInSeconds?: number;
}

export interface EvaluatedModelCandidateModel {
  readonly model: CatalogModel;
  readonly constraints: CatalogModelConstraints;
  readonly allowance: CatalogModelAllowance;
}

function round(value: number): number {
  return Number(value.toPrecision(6));
}

/**
 * 한 모델의 쿼터 압박·지속 가능 여유·리셋까지 남은 시간을 계산한다.
 *
 * 읽지 못한 허용량은 `ok`로도 `critical`로도 보지 않고 `unknown`으로 구분한다.
 */
export function evaluateModelAllowance(
  quota: CatalogProviderQuota | undefined,
  constraints: { readonly provider?: string; readonly quotaScopes?: readonly ModelQuotaScope[] } | undefined,
  now = Date.now(),
): CatalogModelAllowance {
  if (!quota) return { pressure: "unknown" };
  if (quota.status !== undefined && quota.status !== "ok" && quota.status !== "stale") {
    return { pressure: "unknown" };
  }
  const fetchedAt = quota.fetchedAt;
  if (fetchedAt !== undefined && (!Number.isFinite(fetchedAt) || fetchedAt < 0 || fetchedAt > now)) {
    return { pressure: "unknown" };
  }
  // Antigravity의 오래된(stale) 스냅샷은 배정 여유·압박 근거로 쓰지 않고 미상으로 둔다.
  if (
    constraints?.provider === "antigravity"
    && (quota.status === "stale" || fetchedAt === undefined || now - fetchedAt > maxObservationAgeMs("antigravity"))
  ) {
    return { pressure: "unknown" };
  }
  const scopes = constraints?.quotaScopes;
  const binding = bindingQuotaWindows(quota, scopes);
  if (binding.length === 0) return { pressure: "unknown" };
  const hasAggregate = (quota.windows ?? []).some((window) => window.isAggregate === true);
  const at = typeof fetchedAt === "number" && Number.isFinite(fetchedAt) ? fetchedAt : now;

  let worst: QuotaWindowPressure | undefined;
  // 만료됐거나 사용률이 무효한 창 — 그것만으로는 판정하지 않는다. 다른 유효한 창이 critical 이면 그 판정이 앞선다.
  let unreadable = false;
  const facts: Array<{
    readonly remaining: number;
    readonly reset?: number;
    readonly headroom?: number;
  }> = [];

  for (const window of binding) {
    const used = window.usedPercent;
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0) {
      unreadable = true;
      continue;
    }
    const duration = window.period?.durationMs;
    const validDuration = typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : undefined;
    const rawReset = window.resetsAt ?? (
      window.period?.startsAt !== undefined && validDuration !== undefined
        ? window.period.startsAt + validDuration
        : undefined
    );
    const reset = typeof rawReset === "number" && Number.isFinite(rawReset) ? rawReset : undefined;
    if (reset !== undefined && reset <= now) {
      unreadable = true;
      continue;
    }
    const { pressure } = deriveQuotaWindowRisk({ ...window, usedPercent: used }, at);
    if (worst === undefined || SEVERITY[pressure] > SEVERITY[worst]) worst = pressure;
    const remaining = Math.max(0, 1 - Math.min(100, used) / 100);
    const validClock = reset !== undefined && validDuration !== undefined && reset > at && reset - at <= validDuration;
    const clocklessUnused = used === 0 && reset === undefined && validDuration === undefined;
    const headroom = validClock
      ? remaining / ((reset - at) / validDuration)
      : clocklessUnused
        ? remaining
        : undefined;
    facts.push({
      remaining,
      ...(reset === undefined ? {} : { reset }),
      ...(headroom === undefined ? {} : { headroom }),
    });
  }

  if (unreadable) return { pressure: worst === "critical" ? "critical" : "unknown" };
  const scopedWindow = binding.some((window) => window.scope !== undefined
    && scopes?.some((scope) => scope === window.scope) === true);
  if (hasAggregate && scopes !== undefined && scopes.length > 0 && !scopedWindow) {
    return { pressure: worst === "critical" ? "critical" : "unknown" };
  }
  if (worst === undefined) return { pressure: "unknown" };
  const remaining = Math.min(...facts.map((fact) => fact.remaining));
  const remainingPercent = round(remaining * 100);
  const completeHeadroom = facts.every((fact) => fact.headroom !== undefined);
  const sustainableHeadroom = completeHeadroom
    ? round(Math.min(Math.min(...facts.map((fact) => fact.headroom!)), 100))
    : undefined;

  let resetsInSeconds: number | undefined;
  const futureResets = [...new Set(facts.flatMap((fact) => (fact.reset !== undefined && fact.reset > now ? [fact.reset] : [])))].sort(
    (left, right) => left - right,
  );
  for (const reset of futureResets) {
    const after = Math.min(...facts.map((fact) => (fact.reset !== undefined && fact.reset <= reset ? 1 : fact.remaining)));
    if (after > remaining) {
      resetsInSeconds = Math.max(1, Math.ceil((reset - now) / 1_000));
      break;
    }
  }
  if (resetsInSeconds === undefined && futureResets.length > 0) {
    resetsInSeconds = Math.max(1, Math.ceil((futureResets[0]! - now) / 1_000));
  }

  return {
    pressure: worst,
    remainingPercent,
    ...(sustainableHeadroom === undefined ? {} : { sustainableHeadroom }),
    ...(resetsInSeconds === undefined ? {} : { resetsInSeconds }),
  };
}

/**
 * 두 후보의 여유 순위를 비교한다(음수면 left가 더 여유 있음).
 *
 * - 측정된 후보(`ok`, `elevated`)가 `unknown`보다 앞선다.
 * - `ok`가 `elevated`보다 앞선다.
 * - 같은 압박 등급 안에서는 지속 가능 여유(`sustainableHeadroom`)가 1순위다: 양쪽 모두 있으면 그 값만 비교하고(동률이면 `0`),
 *   한쪽만 있으면 `sustainableHeadroom`이 있는 쪽이 앞선다.
 * - 양쪽 모두 `sustainableHeadroom`이 없을 때만 `remainingPercent`로 비교한다.
 * - `unknown`끼리는 순위를 매기지 않는다(`0`).
 */
export function compareModelAllowance(
  left: CatalogModelAllowance,
  right: CatalogModelAllowance,
): number {
  const leftRank = CANDIDATE_PRESSURE_ORDER[left.pressure];
  const rightRank = CANDIDATE_PRESSURE_ORDER[right.pressure];
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (left.pressure === "unknown" || right.pressure === "unknown") return 0;
  if (left.sustainableHeadroom !== undefined && right.sustainableHeadroom !== undefined) {
    return right.sustainableHeadroom - left.sustainableHeadroom;
  }
  if (left.sustainableHeadroom !== undefined) return -1;
  if (right.sustainableHeadroom !== undefined) return 1;
  const leftRemaining = left.remainingPercent ?? -1;
  const rightRemaining = right.remainingPercent ?? -1;
  if (leftRemaining !== rightRemaining) return rightRemaining - leftRemaining;
  return 0;
}

type CandidateExposure = Pick<ModelAssignmentExposure, "delegationModels" | "quota" | "providerPriority">;

/** 먼저 쓰기를 켜면 소진이 확인된 모델은 최후의 least-used 배정에서도 제외한다. */
export function availableRoutingModels(exposure: CandidateExposure, now: number): readonly CatalogModel[] {
  const available = exposure.delegationModels.filter(model => {
    const quota = exposure.quota?.[model.provider];
    if (!isProviderCatalogVisible(quota?.status)) return false;
    if (!exposure.providerPriority?.length || !quota) return true;
    return !bindingQuotaWindows(quota, buildCatalogModelConstraints(model).quotaScopes)
      .some(window => isQuotaWindowExhausted(model.provider, quota, window, now));
  });
  const first = exposure.providerPriority?.find(provider => available.some(model => model.provider === provider));
  return first === undefined ? available : available.filter(model => model.provider === first);
}

/** 먼저 쓰기가 적용되는 공급자만 소진 전까지 critical 후보를 유지한다. */
export function evaluateModelCandidateModels(
  exposure: CandidateExposure,
  now = Date.now(),
): readonly EvaluatedModelCandidateModel[] {
  return availableRoutingModels(exposure, now)
    .map(model => {
      const constraints = buildCatalogModelConstraints(model);
      const allowance = evaluateModelAllowance(exposure.quota?.[model.provider], constraints, now);
      return { model, constraints, allowance };
    })
    .filter(entry => entry.allowance.pressure !== "critical" || exposure.providerPriority?.includes(entry.model.provider))
    .sort((left, right) => compareModelAllowance(left.allowance, right.allowance));
}

export function modelPressure(
  quota: CatalogProviderQuota | undefined,
  constraints: { readonly provider?: string; readonly quotaScopes?: readonly ModelQuotaScope[] } | undefined,
  now = Date.now(),
): QuotaWindowPressure | undefined {
  const allowance = evaluateModelAllowance(quota, constraints, now);
  return allowance.pressure === "unknown" ? undefined : allowance.pressure;
}

/** 이 공급자의 허용량을 아예 읽지 못했는가. `signed_out`도 여기에 들어온다. */
export function allowanceUnreadable(snapshot: ModelQuotaSnapshot | undefined, provider: string): boolean {
  const quota = snapshot?.[provider];
  if (!quota) return true;
  return evaluateModelAllowance(quota, { provider }).pressure === "unknown";
}
