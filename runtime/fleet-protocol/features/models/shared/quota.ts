export type QuotaCadence = "session" | "daily" | "weekly" | "monthly";
export type QuotaWindowPressure = "ok" | "elevated" | "critical";

/**
 * Burn-pace ratio at or above which a window enters elevated pressure on pace
 * alone. Shared between the gateway verdict and UI captions so a usage-only
 * warning never attaches a pace warning below this threshold.
 */
export const QUOTA_PACE_ELEVATED = 1.1;

/** The host's polling cadence is also the basis for routing freshness. */
export const ANTIGRAVITY_POLL_INTERVAL_MS = 15 * 60_000;

export const QUOTA_CACHE_TTL_MS = 5 * 60_000;

/** Allow one minute for the next observation to arrive. */
export function maxObservationAgeMs(provider?: string): number {
  return (provider === "antigravity" ? ANTIGRAVITY_POLL_INTERVAL_MS : QUOTA_CACHE_TTL_MS) + 60_000;
}

/** Only a current, binding limit can rule out a model selected for first use. */
export function isQuotaWindowExhausted(
  provider: string,
  quota: { readonly status: string; readonly fetchedAt?: number },
  window: { readonly usedPercent?: number; readonly resetsAt?: number; readonly period?: { readonly startsAt?: number; readonly durationMs: number } },
  now: number,
): boolean {
  const at = quota.fetchedAt;
  if (quota.status !== "ok" || at === undefined || !Number.isFinite(at) || at < 0 || at > now || now - at > maxObservationAgeMs(provider)) return false;
  const reset = window.resetsAt ?? (window.period?.startsAt === undefined ? undefined : window.period.startsAt + window.period.durationMs);
  return window.usedPercent === 100 && (reset === undefined || reset > now);
}

export interface QuotaWindowRisk {
  /** Normalized reset-length class; window ids like `cycle` do not name one. */
  readonly cadence?: QuotaCadence;
  /**
   * How much of the window's clock has run, 0–1. The companion to
   * `usedPercent`: the two together are what makes a spend rate legible, and a
   * surface that draws one without the other is drawing half the reading.
   */
  readonly elapsedFraction?: number;
  /**
   * (used fraction) ÷ (elapsed fraction). Above 1.0 the window is being spent
   * faster than its clock refills it. Omitted while the window is too young for
   * the ratio to mean anything.
   */
  readonly paceRatio?: number;
  /** Linear projection of when the window empties; present only when that lands before the reset. */
  readonly projectedExhaustionAt?: number;
  /** Half the window length: the average lockout bought by draining this pool now. */
  readonly recoveryHalfLifeMs?: number;
  /** The verdict on this window's state. It describes the window, never a choice. */
  readonly pressure: QuotaWindowPressure;
}

export type ProviderStatus = "ok" | "not_connected" | "signed_out" | "expired" | "no_subscription" | "stale" | "error";
export type CredentialMethod = "keychain" | "file";
export type WindowId = "session" | "weekly" | "model" | "cycle";

/**
 * Sub-budget a window measures, when a provider bills one subscription through
 * more than one pool. A scoped window must not be confused with the provider's
 * combined usage, which can be healthy while one pool is exhausted.
 *
 * - `"pool:<slug>"` — a model family that shares one allowance. Every model of the
 *   family binds to it.
 * - `"model:<slug>"` — a single model's own limit inside its pool (e.g.
 *   `"model:fable"`, `"model:gemini-4-argon"`).
 * - `"auto"` — a legacy named sub-pool.
 */
export type QuotaScope = "auto" | `pool:${string}` | `model:${string}`;

/**
 * Where a window's time boundary came from. `upstream` is a value the provider
 * stated; `catalog` is Fleet's knowledge of the product (e.g. Claude's 5-hour
 * session), which can go stale silently if the product changes; `derived` is
 * arithmetic over the other two (e.g. start = reset − duration), which assumes
 * a contiguous fixed window. Consumers may weight trust by this tag.
 */
export type WindowDurationBasis = "upstream" | "catalog";
export type WindowStartBasis = "upstream" | "derived";

export interface QuotaWindowPeriod {
  readonly durationMs: number;
  readonly durationBasis: WindowDurationBasis;
  readonly startsAt?: number;
  readonly startsAtBasis?: WindowStartBasis;
}

/**
 * Absolute usage as decimal strings, exactly as the provider quantifies them.
 * Emitted only where the upstream unit is a plain count (never money).
 */
export interface QuotaWindowAmounts {
  readonly used: string;
  readonly limit: string;
}

export interface QuotaWindow {
  readonly id: WindowId;
  /** Absent when the window covers the provider's whole allowance. */
  readonly scope?: QuotaScope;
  readonly label?: string;
  /**
   * Share of the window used, 0–100. Absent means unknown: the provider listed the window but did not say how much
   * of it is left (agy 1.5.28+ omits `remaining_fraction` then). Only the host-read Antigravity CLI quota omits it;
   * Gateway providers always carry it. A reader must show such a window as unknown, never as 0% or 100%.
   */
  readonly usedPercent?: number;
  readonly resetsAt?: number;
  /**
   * The window's time boundary. Without it, `usedPercent` values from windows
   * that reset on different clocks (5h vs weekly vs monthly) are incomparable.
   */
  readonly period?: QuotaWindowPeriod;
  /**
   * Marks a window whose figure is the sum of sibling scoped windows rather
   * than a pool of its own; headroom math must not count it twice.
   */
  readonly isAggregate?: true;
  readonly amounts?: QuotaWindowAmounts;
  /**
   * Judgements derived from the fields above, attached by the summary service.
   * Provider probes never set it — keeping it in its own object is what stops a
   * reader from mistaking a verdict for something the provider stated.
   */
  readonly risk?: QuotaWindowRisk;
}

export interface ResetCredits {
  readonly available: number;
  readonly nextExpiresAt?: number;
}

/**
 * 계정의 사용 크레딧 잔액(Codex `wham/usage`의 `credits`). 한도 초기화권(`ResetCredits`)과 다른 값이다.
 * 잔액은 업스트림이 준 십진 문자열 그대로 나른다 — 부동소수로 바꾸는 일은 표시하는 쪽의 몫이다.
 * 표시 전용이다: routing은 이 값을 보지 않는다.
 */
export interface CreditBalance {
  readonly unlimited: boolean;
  /** 남은 크레딧. `unlimited`이면 없다. */
  readonly balance?: string;
  /** 크레딧 초과 사용 한도에 닿았다. */
  readonly overageLimitReached?: true;
}

/**
 * Money a provider is billed in, as far as Fleet can measure it.
 *
 * 금액은 부동소수 누적을 하지 않는다 — 원장이 정수(pico-USD)로 세고, 경계를 넘을 때만
 * 십진 문자열로 바꾼다. 이 DTO는 그 문자열을 그대로 나른다. `budget`이 없으면 누적 금액만
 * 보이고, 있으면 상한 대비 사용률 막대를 세운다. 주간 리셋은 없으며 예산을 저장·삭제할 때
 * 누적이 0으로 초기화된다. 이 값은 `QuotaWindow`가 아니다: routing은 `windows`로 압박도를
 * 계산하므로, 지출을 창으로 만들면 사람이 요청한 적 없는 라우팅 제외가 생긴다.
 */
export interface ProviderSpend {
  readonly currency: "USD";
  /** 누적 지출. USD 십진 문자열(최대 12자리 소수). 예산 저장·삭제 시 0으로 초기화된다. */
  readonly spent: string;
  /** 사람이 정한 예산 상한. 없으면 금액만 보인다. */
  readonly budget?: string;
  /** `spent / budget` 백분율(소수 한 자리). 예산을 넘으면 100을 넘는다. */
  readonly usedPercent?: number;
  /**
   * 값의 출처. 플릿이 응답의 사용량과 단가로 계산한 추정치다.
   */
  readonly basis: "fleet_measured";
}

/**
 * 업스트림이 거절한 마지막 사실. 다음 성공 사용량이 오면 원장이 걷는다.
 *
 * Anthropic은 잔액 소진이 HTTP 400 `invalid_request_error`로도 오므로
 * 400이 더해졌고, 그래서 **상태 코드만으로 사유를 정하지 않는다** — 모델 제약 400과 섞인다.
 * 사유는 `error.type`·`error.message`로 가린 값이다.
 */
export interface ProviderBlock {
  readonly httpStatus: 400 | 402 | 429;
  /**
   * - `balance_depleted`: 크레딧·선불 잔액 소진.
   * - `rate_limited`: 속도 한도.
   * - `spend_limit`: 사람이 정했거나 티어가 정한 월 지출 한도(Anthropic).
   */
  readonly reason: "balance_depleted" | "rate_limited" | "spend_limit";
  readonly at: number;
  readonly model?: string;
  /** 오류 본문의 기계 코드(예: "RESOURCE_EXHAUSTED", "payment_required"). */
  readonly code?: string;
  /** 오류 본문 `error.message` 원문. 키·요청 본문은 담지 않는다. */
  readonly message?: string;
}

export interface ProviderDto {
  readonly status: ProviderStatus;
  readonly method?: CredentialMethod;
  readonly plan?: string;
  readonly cycleDays?: number;
  readonly windows?: readonly QuotaWindow[];
  readonly credits?: ResetCredits;
  readonly creditBalance?: CreditBalance;
  /** 지출을 금액으로만 아는 공급자(Anthropic API 키)의 누적 지출. 창이 아니다. */
  readonly spend?: ProviderSpend;
  /** 마지막 거절(402·429, Anthropic은 400 포함). 성공 사용량이 오면 사라진다. */
  readonly block?: ProviderBlock;
  readonly fetchedAt?: number;
  readonly message?: string;
}

/** Console-local handles only. Display labels are optional and never identify a subscription for routing. */
export interface CodexAccountView {
  readonly id: string;
  readonly primary: boolean;
  readonly shortTag: string;
  readonly email?: string;
  readonly workspace?: string;
}

export interface CodexAccountsDto {
  readonly revision: number;
  /** Orders quota responses within the same roster revision, including background refreshes. */
  readonly snapshotSeq?: number;
  /** No implicit fallback after disconnecting the selected account. */
  readonly selectedId: string | null;
  readonly rows: readonly (CodexAccountView & { readonly quota: ProviderDto; readonly refreshing?: boolean })[];
}

export interface QuotaSummaryDto {
  /** Absent on older hosts. providers.codex remains the selected account, never a sum. */
  readonly codexAccounts?: CodexAccountsDto;
  readonly claudeAccounts?: CodexAccountsDto;
  readonly providers: {
    /**
     * Anthropic API 키(크레딧) — 플릿이 응답 usage로 센 누적 지출과 마지막 거절 사유를 싣는다.
     * 구독 `claude`와 별도 항목이다.
     */
    readonly anthropic: ProviderDto;
    /**
     * Antigravity CLI 사용량. Console 호스트가 실행 중 15분마다 자동으로, 그리고 수동 새로고침
     * (`POST /api/v1/quota/antigravity/refresh`)으로 갱신한다. 라우팅은 호스트의 관측을 읽기만 한다.
     */
    readonly antigravity?: ProviderDto;
    readonly claude: ProviderDto;
    readonly codex: ProviderDto;
  };
}
