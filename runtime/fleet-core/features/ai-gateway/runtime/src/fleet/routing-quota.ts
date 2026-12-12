import { ANTIGRAVITY_POLL_INTERVAL_MS } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import type { GatewayProviderQuota, GatewayQuotaWindow } from "./quota-snapshot.js";

import { QUOTA_CACHE_TTL_MS } from "../quota/service.js";

// 공유 캐시와 비동기 갱신 여유 1분. 오래된 성공값은 나이를 표시한 채 보존한다.
const MAX_OBSERVATION_AGE_MS = QUOTA_CACHE_TTL_MS + 60_000;
const ANTIGRAVITY_MAX_OBSERVATION_AGE_MS = ANTIGRAVITY_POLL_INTERVAL_MS + 60_000;

export function maxObservationAgeMs(provider?: string): number {
  return provider === "antigravity" ? ANTIGRAVITY_MAX_OBSERVATION_AGE_MS : MAX_OBSERVATION_AGE_MS;
}

export interface RoutingQuota {
  readonly observation: "fresh" | "partial" | "stale" | "unknown";
  readonly ageSeconds?: number;
  readonly remainingPercent?: number;
  readonly sustainableHeadroom?: number;
  /** 추가 소비가 없을 때 병목 잔여량이 처음으로 개선되는 시점. */
  readonly recovery?: { readonly inSeconds: number; readonly remainingPercent: number };
}

/**
 * 이 모델에 묶이는 창. 범위 없는 창은 공급자 공통 한도라 모든 모델에 묶이고, 범위가 있는 창은
 * 모델이 무는 범위일 때만 묶인다 — 풀끼리 잔여량이 섞이지 않는다.
 * 집계 풀은 뺀다.
 */
export function bindingQuotaWindows(quota: GatewayProviderQuota | undefined, scopes?: readonly string[]): readonly GatewayQuotaWindow[] {
  return (quota?.windows ?? []).filter(window => window.isAggregate !== true
    && (window.scope === undefined || scopes?.includes(window.scope) === true));
}

/** 원자료는 그대로 두고 판단 모델에만 병목을 보존한 무차원 여유를 제공한다. */
export function normalizeRoutingQuota(
  quota: GatewayProviderQuota | undefined,
  scopes: readonly string[] | undefined,
  now: number,
  provider?: string,
): RoutingQuota {
  const at = quota?.fetchedAt;
  if (at === undefined || !Number.isFinite(at) || at < 0 || at > now) return { observation: "unknown" };
  const ageSeconds = Math.floor((now - at) / 1_000);
  const isAntigravity = provider === "antigravity";
  const stale = quota?.status === "stale" || now - at > maxObservationAgeMs(provider);
  const windows = bindingQuotaWindows(quota, scopes);
  if ((quota?.status !== "ok" && quota?.status !== "stale") || windows.length === 0) return { observation: "unknown", ageSeconds };
  // Antigravity의 오래된(stale) 관측은 나이만 남기고 여유·회복 수치로 쓰지 않는다.
  if (isAntigravity && stale) return { observation: "stale", ageSeconds };
  // 집계 풀만 보고 모델 전용 풀의 잔여량을 추정하지 않는다. 공통 제한만 있는 계정은 그 공통 창으로 판정한다.
  const hasAggregate = (quota?.windows ?? []).some(window => window.isAggregate === true);
  const missingScope = hasAggregate && scopes !== undefined && scopes.length > 0
    && !windows.some(window => window.scope !== undefined && scopes.includes(window.scope));
  const facts = windows.map(window => {
    const used = window.usedPercent;
    const remaining = typeof used === "number" && Number.isFinite(used) && used >= 0 ? Math.max(0, 1 - used / 100) : undefined;
    const duration = window.period?.durationMs;
    const reset = window.resetsAt ?? (window.period?.startsAt !== undefined && duration !== undefined
      ? window.period.startsAt + duration : undefined);
    const validReset = reset !== undefined && Number.isFinite(reset);
    const expired = validReset && reset <= now;
    const validClock = validReset && duration !== undefined && Number.isFinite(duration) && duration > 0
      && reset > at && reset - at <= duration;
    const clocklessUnused = remaining !== undefined && used === 0 && !validReset
      && !(typeof duration === "number" && Number.isFinite(duration) && duration > 0);
    return { remaining, reset: validReset ? reset : undefined, expired,
      // 관측 이후 시간이 흐른 것만으로 소비 여유가 커지지 않도록 관측 시각을 사용한다.
      // 사용 0%이고 리셋도 기간도 없으면 창이 아직 열리지 않은 것이다. 남은 기간 비율은 1이다.
      // resetsAt이나 사용량은 만들지 않는다.
      headroom: remaining !== undefined && validClock ? remaining / ((reset - at) / duration)
        : clocklessUnused ? remaining : undefined };
  });
  // 리셋을 넘긴 옛 사용량을 0% 사용으로 자동 갱신하지 않는다. 새 관측이 필요하다.
  if (facts.some(fact => fact.expired)) return { observation: "stale", ageSeconds };
  const complete = !missingScope && facts.every(fact => fact.remaining !== undefined && fact.headroom !== undefined);
  const remainingKnown = !missingScope && facts.every(fact => fact.remaining !== undefined);
  const remaining = remainingKnown ? Math.min(...facts.map(fact => fact.remaining!)) : undefined;
  const headroom = complete ? Math.min(...facts.map(fact => fact.headroom!)) : undefined;
  let recovery: RoutingQuota["recovery"];
  // Antigravity는 기간(period) 추정 없이도 관측된 리셋 시각으로 회복 시점과 회복 잔여량을 계산한다.
  if ((complete || (isAntigravity && remainingKnown)) && remaining !== undefined) {
    // 첫 리셋이 다른 병목을 해소하지 않으면 건너뛴다. 이미 리셋된 풀은 추가 사용 없이 100%다.
    // 시계가 없는 창은 리셋 시각이 없으므로 여기서 100%로 올리지 않는다.
    for (const reset of [...new Set(facts.flatMap(fact => fact.reset === undefined ? [] : [fact.reset]))].sort((a, b) => a - b)) {
      const after = Math.min(...facts.map(fact => fact.reset !== undefined && fact.reset <= reset ? 1 : fact.remaining!));
      if (after > remaining) {
        recovery = { inSeconds: Math.max(1, Math.ceil((reset - now) / 1_000)), remainingPercent: round(after * 100) };
        break;
      }
    }
  }
  const hasAnyRemaining = facts.some(fact => fact.remaining !== undefined);
  const observation: RoutingQuota["observation"] = stale
    ? "stale"
    : complete
      ? "fresh"
      : isAntigravity && !hasAnyRemaining
        ? "unknown"
        : "partial";
  return {
    observation, ageSeconds,
    ...(remaining === undefined ? {} : { remainingPercent: round(remaining * 100) }),
    ...(headroom === undefined ? {} : { sustainableHeadroom: round(Math.min(headroom, 100)) }),
    ...(recovery === undefined ? {} : { recovery }),
  };
}

// 아주 작은 양수 잔여량을 0(소진)으로 바꾸지 않는다.
function round(value: number): number { return Number(value.toPrecision(6)); }
