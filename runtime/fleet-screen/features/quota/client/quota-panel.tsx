import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type FormEvent } from "react";

import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ConfirmDialog } from "@fleet-console/ui/react";
import { useStoreSnapshot } from "@fleet-console/ui/store";

import {
  QUOTA_PACE_ELEVATED,
  type CreditBalance,
  type ProviderDto,
  type ProviderStatus,
  type QuotaSummaryDto,
  type QuotaWindow,
  type ResetCredits,
} from "@fleet-console/protocol/features/models/shared/quota";
import type { CliAuthProvider } from "@fleet-console/protocol/features/models/shared/oauth";
import { isLoginProvider, isHostQuotaProvider, PROVIDER_ORDER_DEFAULT, type LoginProvider, type ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { AccountIdentity, AccountUsagePreview, ProviderAccounts, providerAccounts, needsAccountLogin, CurrentAccount } from "./codex-accounts.js";
import { providerGlyph } from "./cli-glyphs.js";
import { isSpendProvider, SpendSection, spendSetLabel, useBudgetEditor, type SpendProvider } from "./spend-section.js";
import { clampPercent, displayPercent, isFinitePercent, localPercentSeverity, UsageMeter, type MeterSeverity } from "./meter.js";
import { getT, type QuotaMessageKey } from "./i18n/index.js";
import {
  cancelLogin,
  getLoginStates,
  openExternal,
  resetLogin,
  startLogin,
  submitLoginCode,
  subscribeLogins,
  type LoginFailure,
  type LoginState,
} from "./provider-login.js";
import {
  getAntigravityRefreshState,
  getAntigravityRevision,
  getQuotaSummarySnapshot,
  holdQuotaPanel,
  providerDtoOf,
  publishQuotaSummary,
  reconcileSummaryWithAntigravity,
  quotaServerGeneration,
  refreshAntigravityQuota,
  subscribeQuotaSummary,
} from "./summary-store.js";
import { useCliAuth } from "./cli-auth.js";
import "./cli-auth-controls.css";
import { getQuotaToolbarSetting, restoreQuotaProviderOrder, subscribeQuotaToolbarSetting } from "./toolbar-setting.js";
import { MODEL_PROVIDER_ORDER } from "../../models/client/model-provider-order.js";

type T = Translate<QuotaMessageKey>;
/** Console이 관리하는 로그인만 해당한다. CLI 로그아웃에는 별도 확인이 필요하다. */

export const PROVIDER_NAME: Readonly<Record<ProviderId, string>> = {
  anthropic: "Anthropic",
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
};

export function providerName(id: ProviderId): string {
  return PROVIDER_NAME[id];
}

/**
 * Upstream plan 라벨에서 카드 헤더가 이미 말하는 공급자명을 걷어낸 표시명.
 * 게이트웨이는 upstream 원문을 그대로 실어 오므로(예: "Codex Pro"),
 * 헤더의 공급자명과 칩이 겹쳐 읽힌다. 공급자명 접두사(대소문자 무시)와 뒤따르는
 * 구분자를 함께 걷으며, 남는 것이 없으면 원문을 그대로 둔다.
 */
export function displayPlanName(id: ProviderId, plan: string): string {
  const name = PROVIDER_NAME[id];
  if (!plan.toLowerCase().startsWith(name.toLowerCase())) return plan;
  const afterPrefix = plan.slice(name.length);
  // 접두사와 구분자 없이 이어지는 낱말(예: "Codexian Pro")은 공급자명이 아니다.
  if (afterPrefix.length > 0 && !/^[\s\-–—:·|/()[\]{}]/.test(afterPrefix)) return plan;
  const removedLead = /^[\s\-–—:·|/()[\]{}]+/.exec(afterPrefix)?.[0] ?? "";
  let stripped = afterPrefix.slice(removedLead.length);
  // 앞에서 연 괄호를 걷어냈을 때만 짝이 맞는 닫는 괄호를 함께 걷는다.
  // "High Usage (5x)"처럼 본문에 딸린 괄호는 손대지 않는다.
  if (/[(\[{]$/.test(removedLead)) {
    const open = removedLead.charAt(removedLead.length - 1);
    const close = open === "(" ? ")" : open === "[" ? "]" : "}";
    if (stripped.endsWith(close)) stripped = stripped.slice(0, -close.length);
  }
  stripped = stripped.replace(/[\s\-–—:·|/]+$/, "").trim();
  return stripped.length > 0 ? stripped : plan;
}

/** Claude는 이 표에 없다 — 로그인 카드가 그 자리를 맡는다. */
export const SIGNED_OUT_KEY: Readonly<Record<Exclude<ProviderId, "claude">, QuotaMessageKey>> = {
  anthropic: "quota.anthropic.signedOut",
  antigravity: "quota.antigravity.signedOut",
  codex: "quota.codex.signedOut",
};

/** 만료를 말하는 공급자 — API 키 두 곳은 만료 개념이 없어 이 표에 없다. */
export const EXPIRED_KEY: Readonly<Record<Exclude<ProviderId, "anthropic" | "claude">, QuotaMessageKey>> = {
  antigravity: "quota.expired.antigravity",
  codex: "quota.expired.codex",
};

export function expiredMessageKey(id: ProviderId): QuotaMessageKey | undefined {
  // Anthropic은 API 키(만료 개념 없음)라 이 줄을 쓰지 않는다. Claude는 로그인 카드가 말한다.
  if (id === "anthropic" || id === "claude") return undefined;
  return EXPIRED_KEY[id];
}

export function signedOutMessageKey(id: ProviderId): QuotaMessageKey | undefined {
  return id === "claude" ? undefined : SIGNED_OUT_KEY[id];
}

// 구독이 없는 상태는 공급자에 관계없이 같은 안내를 쓴다.
export const NO_SUBSCRIPTION_KEY: Readonly<Record<ProviderId, QuotaMessageKey>> = {
  anthropic: "quota.noSubscription",
  antigravity: "quota.noSubscription",
  claude: "quota.noSubscription",
  codex: "quota.noSubscription",
};

/** 이 모델 호스트가 아직 보고하지 않는 공급자 — 카드를 빼지 않고 읽을 수 없음으로 둔다. */
export const UNREPORTED_PROVIDER: ProviderDto = { status: "error" };

/** 호스트가 직접 읽는 공급자(Antigravity)의 첫 조회 전 상태(구버전 서버에서 필드가 빠진 경우도 동일). */
export const UNQUERIED_HOST_PROVIDER: ProviderDto = { status: "not_connected" };

/** 한도 창을 화면에 그릴 수 있는 상태인가. 실패 후 캐시 유지도 공통 `stale`로 받는다. */
export function hasReadableWindows(provider: ProviderDto | undefined): boolean {
  return provider !== undefined && (provider.status === "ok" || provider.status === "stale");
}

/** 호스트가 직접 읽는 공급자가 아직 한 번도 조회되지 않은 상태인가(Console이 막 떠 첫 자동 조회 전 등). */
export function isUnqueriedHostProvider(id: ProviderId, provider: ProviderDto | undefined): boolean {
  if (!isHostQuotaProvider(id)) return false;
  if (provider === undefined) return true;
  if (provider.fetchedAt !== undefined || (provider.windows?.length ?? 0) > 0) return false;
  return provider.status === "not_connected" || provider.status === "ok";
}

export function needsConsoleLogin(id: ProviderId, status: ProviderStatus | undefined): id is LoginProvider {
  return isLoginProvider(id) && (status === "not_connected" || status === "signed_out" || status === "expired");
}

export const LOGIN_FAILURE_KEY: Readonly<Record<LoginFailure, QuotaMessageKey>> = {
  denied: "quota.login.denied",
  expired: "quota.login.codeExpired",
  failed: "quota.login.failed",
  duplicate_account: "quota.accounts.duplicate",
  account_mismatch: "quota.accounts.mismatch",
};

/** 로그인 카드의 설명. 어느 계정으로 로그인하는지는 공급자마다 다르다. */
export const LOGIN_BODY_KEY: Readonly<Record<LoginProvider, QuotaMessageKey>> = {
  claude: "quota.login.body.claude",
  antigravity: "quota.login.body.antigravity",
  codex: "quota.login.body.codex",
};

/** 만료된 로그인 단추의 설명. Claude는 문구가 따로다. */
export function loginExpiredBody(provider: LoginProvider, t: T): string {
  return provider === "claude" ? t("quota.login.body.claude.expired") : t("quota.login.body.expired", { provider: PROVIDER_NAME[provider] });
}

/** 진행 중 안내: 링크에 코드가 실려 있으면 확인, 아니면 입력, 코드가 없으면 승인만. */
export function loginPendingKey(login: Extract<LoginState, { phase: "pending" }>): QuotaMessageKey {
  if (login.userCode === "") return "quota.login.pending.approve";
  return login.codeInUrl ? "quota.login.pending.confirm" : "quota.login.pending.enter";
}

interface RequestGeneration {
  current: number;
}

export function beginRequestGeneration(generation: RequestGeneration): number {
  generation.current += 1;
  return generation.current;
}

export function isLatestRequestGeneration(generation: RequestGeneration, captured: number): boolean {
  return generation.current === captured;
}

export function elapsed(at: number | undefined, now: number): string {
  const delta = Math.max(0, now - (at ?? now));
  const days = Math.floor(delta / 86_400_000);
  if (days > 0) return `${days}d`;
  const hours = Math.floor(delta / 3_600_000);
  if (hours > 0) return `${hours}h`;
  return `${Math.floor(delta / 60_000)}m`;
}

export function formatCountdown(target: number | undefined, now: number, locale?: ConsoleLocale): string {
  let delta = Math.max(0, (target ?? now) - now);
  const days = Math.floor(delta / 86_400_000);
  delta -= days * 86_400_000;
  const hours = Math.floor(delta / 3_600_000);
  delta -= hours * 3_600_000;
  const minutes = Math.floor(delta / 60_000);
  if (locale === "ko") {
    if (days > 0) return `${days}일 ${hours}시간`;
    if (hours > 0) return `${hours}시간 ${minutes}분`;
    return `${minutes}분`;
  }
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

const DAY_MS = 86_400_000;

function isFiniteTimestamp(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((entry) => entry.type === type)?.value ?? "";
}

/**
 * Calendar instant of a reset, complementary to the remaining-time countdown.
 * More than a day out names the date and local hour; a day or less names the clock.
 */
export function formatResetInstant(
  target: number | undefined,
  now: number,
  locale: ConsoleLocale,
): string | null {
  if (!isFiniteTimestamp(target)) return null;
  const instant = new Date(target);
  if (Number.isNaN(instant.getTime())) return null;
  const remaining = Math.max(0, target - now);
  const clock = new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
  if (remaining <= DAY_MS) return clock;
  const intlLocale = locale === "ko" ? "ko-KR" : "en-US";
  const parts = new Intl.DateTimeFormat(intlLocale, {
    month: locale === "ko" ? "numeric" : "short",
    day: "numeric",
    weekday: "short",
  }).formatToParts(instant);
  const month = part(parts, "month");
  const day = part(parts, "day");
  const weekday = part(parts, "weekday");
  const hour = String(instant.getHours()).padStart(2, "0");
  return locale === "ko"
    ? `${month}월 ${day}일 (${weekday}) ${hour}시`
    : `${month} ${day} (${weekday}) ${clock}`;
}

function resetCaption(resetsAt: number, now: number, locale: ConsoleLocale, t: T): string {
  const countdown = formatCountdown(resetsAt, now, locale);
  const at = formatResetInstant(resetsAt, now, locale);
  return at === null
    ? t("quota.meter.resets", { t: countdown })
    : t("quota.meter.resets.at", { t: countdown, at });
}

/**
 * Codex는 보유량이 0이어도 크레딧 응답을 준다. 0은 알릴 것이 없는 상태이지 알려야 할
 * 사실이 아니므로, 이 자리에서 통째로 걷어 카드가 "0회 사용 가능" 한 줄을 상시로
 * 차지하지 않게 한다. 공급자가 크레딧을 아예 보고하지 않는 경우와 같은 취급이다.
 */
export function visibleCredits(credits: ResetCredits | undefined): ResetCredits | null {
  return credits !== undefined && credits.available > 0 ? credits : null;
}

/**
 * 크레딧 잔액 칩 문구. 잔액은 십진 문자열로 오므로 표시할 때만 숫자로 바꾸고 소수 둘째 자리까지 보인다.
 * 숫자로 읽을 수 없는 값은 원문 그대로 둔다.
 */
export function creditBalanceText(balance: CreditBalance, locale: ConsoleLocale, t: T): string {
  if (balance.unlimited || balance.balance === undefined) return t("quota.creditBalance.unlimited");
  const value = Number(balance.balance);
  const n = Number.isFinite(value)
    ? new Intl.NumberFormat(locale === "ko" ? "ko-KR" : "en-US", { maximumFractionDigits: 2 }).format(value)
    : balance.balance;
  return t("quota.creditBalance", { n });
}

const SEVERITY_RANK: Readonly<Record<MeterSeverity, number>> = {
  critical: 2,
  normal: 0,
  warning: 1,
};

/**
 * The gateway's own verdict decides the meter's severity. Re-deriving one from
 * `usedPercent` alone is what let a window read calm here while the roster a
 * model reads called it critical: a pool 44% spent one fifth of the way into
 * its cycle is in trouble, and no percentage band can see that. The local bands
 * survive only as a fallback for a reading that arrived without a verdict.
 */
export function meterSeverity(window: QuotaWindow): MeterSeverity {
  switch (window.risk?.pressure) {
    case "critical": return "critical";
    case "elevated": return "warning";
    case "ok": return "normal";
    default: return window.usedPercent === undefined ? "normal" : localPercentSeverity(window.usedPercent);
  }
}

/** 사용률을 아는 창. `usedPercent`가 없는 창은 사용률을 모르는 창이다(Antigravity가 버킷 잔량을 빼고 줄 때). */
export type MeasuredQuotaWindow = QuotaWindow & { readonly usedPercent: number };

export function isMeasuredWindow(window: QuotaWindow): window is MeasuredQuotaWindow {
  return isFinitePercent(window.usedPercent);
}

/**
 * 공급자를 대변할 가장 급한 창 하나(도구모음 요약의 긴 창 줄).
 *
 * 집계 창(isAggregate)은 형제 풀의 합이라 개별 풀이 말라도 평온하게 읽힌다 —
 * 실제 풀이 하나라도 있으면 후보에서 뺀다. 그다음 순위는 퍼센트가 아니라 게이트웨이의
 * 압력 판정이 먼저다. 회차의 5분의 1 지점에서 44%를 쓴 창은 조용한
 * 60% 창보다 급하고, 퍼센트만 보는 비교로는 그 사실을 볼 수 없다.
 */
export function mostUrgentWindow(windows: readonly QuotaWindow[] | undefined): MeasuredQuotaWindow | null {
  // 사용률을 모르는 창은 견줄 수 없어 후보에서 뺀다. 모두 모르면 대표 창이 없다.
  const measured = (windows ?? []).filter(isMeasuredWindow);
  if (measured.length === 0) return null;
  const pools = measured.filter((window) => window.isAggregate !== true);
  return (pools.length > 0 ? pools : measured).reduce((worst, window) => {
    const rank = SEVERITY_RANK[meterSeverity(window)] - SEVERITY_RANK[meterSeverity(worst)];
    if (rank !== 0) return rank > 0 ? window : worst;
    return window.usedPercent > worst.usedPercent ? window : worst;
  });
}

/**
 * The gateway's projection, but only while it is still a forecast. A reading
 * outlives it: the summary is cached for five minutes and served stale for
 * thirty, so the target can pass before the next one lands. Both the hatching
 * and the note read the projection through here so a lapsed one cannot survive
 * in one channel after being suppressed in the other.
 */
function liveProjectionAt(window: QuotaWindow, now: number): number | undefined {
  const projectedExhaustionAt = window.risk?.projectedExhaustionAt;
  return projectedExhaustionAt !== undefined && projectedExhaustionAt > now ? projectedExhaustionAt : undefined;
}

/**
 * The stretch of the bar the current burn rate is on track to consume before
 * the window resets. The gateway carries a projection only when it lands short
 * of the reset, so an absent span states "this lasts to reset" rather than
 * "unknown".
 */
export function projectedSpan(window: QuotaWindow, now: number): { readonly left: number; readonly width: number } | null {
  if (liveProjectionAt(window, now) === undefined || window.usedPercent === undefined) return null;
  const left = clampPercent(window.usedPercent);
  return left >= 100 ? null : { left, width: 100 - left };
}

/** Where the window's clock stands, which is what makes the fill's position mean anything. */
export function elapsedMarkPercent(window: QuotaWindow): number | null {
  const elapsed = window.risk?.elapsedFraction;
  return isFinitePercent(elapsed) ? clampPercent(displayPercent(elapsed * 100)) : null;
}

export function formatPace(paceRatio: number): string {
  return `${Math.round(paceRatio * 10) / 10}`;
}

function exhaustNote(window: QuotaWindow, now: number, t: T): string | null {
  const projectedExhaustionAt = liveProjectionAt(window, now);
  return projectedExhaustionAt === undefined
    ? null
    : t("quota.meter.exhausts", { t: formatCountdown(projectedExhaustionAt, now) });
}

export function riskNote(window: QuotaWindow, now: number, t: T): string | null {
  const risk = window.risk;
  if (!risk) return null;
  const exhaust = exhaustNote(window, now, t);
  if (exhaust !== null) return exhaust;
  // Pressure also rises on usedPercent alone (80% / 95%), so guard the pace
  // caption with the gateway's own elevated pace threshold rather than pressure.
  if (risk.paceRatio !== undefined && risk.paceRatio >= QUOTA_PACE_ELEVATED && risk.pressure !== "ok") {
    return t("quota.meter.pace", { n: formatPace(risk.paceRatio) });
  }
  return null;
}

export function windowLabel(window: QuotaWindow, t: T): string {
  return window.label ?? t(
    window.id === "session"
      ? "quota.meter.session"
      : window.id === "cycle" ? "quota.meter.cycle" : "quota.meter.weekly",
  );
}

/** 창의 주기 표식(5h·7d·Nd). 같은 라벨을 쓰는 창들은 이것으로만 갈린다. */
function windowChip(window: QuotaWindow, cycleDays?: number): string | undefined {
  return window.id === "session"
    ? "5h"
    : window.id === "weekly"
      ? "7d"
      : window.id === "cycle" && cycleDays !== undefined ? `${cycleDays}d` : undefined;
}

function Meter({
  window,
  cycleDays,
  now,
  locale,
  t,
}: {
  readonly window: QuotaWindow;
  readonly cycleDays?: number;
  readonly now: number;
  readonly locale: ConsoleLocale;
  readonly t: T;
}) {
  const severity = meterSeverity(window);
  const label = window.id === "session" && !window.label ? t("quota.meter.sessionShort") : windowLabel(window, t);
  const chip = windowChip(window, cycleDays);
  const note = riskNote(window, now, t);
  const projection = projectedSpan(window, now);
  const elapsedMark = elapsedMarkPercent(window);
  return (
    <UsageMeter
      label={label}
      {...(chip ? { labelTitle: `${label} · ${chip}` } : {})}
      t={t}
      {...(isMeasuredWindow(window) ? { percent: window.usedPercent } : {})}
      severity={severity}
      note={note}
      {...(projection ? { projection, projectionTitle: t("quota.meter.projected") } : {})}
      {...(elapsedMark !== null ? { elapsedMark, elapsedTitle: t("quota.meter.elapsed", { pct: elapsedMark }) } : {})}
      {...(window.resetsAt !== undefined ? {
        caption: t("quota.meter.resetIn", { t: formatCountdown(window.resetsAt, now, locale) }),
        captionTitle: resetCaption(window.resetsAt, now, locale, t),
      } : {})}
    />
  );
}

function StatusStrip({ kind, children }: { readonly kind: "expired" | "stale" | "error"; readonly children: React.ReactNode }) {
  return <div className={`quota-strip quota-strip--${kind}`}>{children}</div>;
}

/**
 * 막대의 채움·눈금·빗금이 각각 무엇인지, 그리고 이 수치가 어디서 오는지 설명한다.
 * 미터마다 두지 않고 패널에 하나만 두는 이유는 한 번 읽으면 끝나는 설명이기 때문이다 —
 * 최대 11개까지 뜨는 미터마다 붙이면 같은 문장을 열한 번 물어보게 된다.
 *
 * 팝업 머리에 사는 만큼 아래로 열린다. hover는 마우스용이고, 포인터가 없는 기기와
 * 키보드는 버튼을 눌러 고정한다. 두 경로를 모두 두지 않으면 터치에서는 영영 열리지 않는다.
 * 포커스만으로는 열지 않는다 — 그러면 Escape가 상태를 내려도 화면에는 남는다.
 */
function BarLegend({ t }: { readonly t: T }) {
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // 고정된 말풍선은 LIFO 스택 최상단에 올라 Escape가 말풍선만 먼저 닫고 부모 팝업은 유지되게 한다.
  usePopupDismiss({
    open: pinned,
    surfaceRef: rootRef,
    outsidePolicy: "topmost",
    onDismiss: () => { setPinned(false); },
  });

  return (
    <div className={`quota-legend${pinned ? " quota-legend--pinned" : ""}`} ref={rootRef}>
      <button
        type="button"
        className="quota-legend__toggle"
        aria-expanded={pinned}
        aria-label={t("quota.legend.action")}
        title={t("quota.legend.action")}
        onClick={() => setPinned((value) => !value)}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6" />
          <path d="M6.4 6.2a1.7 1.7 0 1 1 2.4 1.55c-.55.28-.8.6-.8 1.25" />
          <circle cx="8" cy="11.35" r="0.45" fill="currentColor" stroke="none" />
        </svg>
      </button>
      <div className="quota-legend__bubble" role="note">
        <p className="quota-legend__row">
          <span className="quota-legend__swatch" aria-hidden="true"><i className="quota-legend__swatch-fill" /></span>
          {t("quota.legend.fill")}
        </p>
        <p className="quota-legend__row">
          <span className="quota-legend__swatch" aria-hidden="true"><i className="quota-legend__swatch-elapsed" /></span>
          {t("quota.legend.elapsed")}
        </p>
        <p className="quota-legend__row">
          <span className="quota-legend__swatch" aria-hidden="true"><i className="quota-legend__swatch-projection" /></span>
          {t("quota.legend.projection")}
        </p>
        <p className="quota-legend__note">{t("quota.privacy")}</p>
      </div>
    </div>
  );
}

/** 크레딧 칩의 표식. 미터의 리셋 카운트다운과 달리 "내가 당길 수 있는 리셋"이라 회전 화살표를 쓴다. */
function ResetGlyph() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.5 6a4.5 4.5 0 1 1-4.5-4.5c1.26 0 2.47.53 3.35 1.41L10.5 4" />
      <path d="M10.5 1.5V4H8" />
    </svg>
  );
}

/**
 * Console 로그인 진행 본문(`starting`~`signed_in`) — `LoginCard`와 모델 › 공급자 행이 같은 상태 UI를 공유한다.
 * 코드와 승인 링크는 서버가 받아 온 것을 보여 줄 뿐이고, 승인 여부는 서버가 확인한다.
 */
export function LoginProgress({
  api,
  provider,
  now,
  t,
  login,
}: {
  readonly api: ClientApiCapability;
  readonly provider: LoginProvider;
  readonly now: number;
  readonly t: T;
  readonly login: LoginState;
}) {
  const name = PROVIDER_NAME[provider];
  const retry = () => {
    resetLogin(provider);
    void startLogin(api, provider, login.phase === "failed" ? login.intent : undefined);
  };
  if (login.phase === "starting") {
    return <p role="status">{t("quota.login.starting")}</p>;
  }
  if (login.phase === "pending") {
    return (
      <>
        <p>{t(login.url ? loginPendingKey(login) : "quota.cli.hostBrowser")}</p>
        {login.userCode !== "" ? (
          <div className="quota-login-code">
            <span className="quota-login-code__label">{t("quota.login.code")}</span>
            <strong className="quota-login-code__value">{login.userCode}</strong>
          </div>
        ) : null}
        <p className="quota-connect-card__hint" role="status">
          {t("quota.login.pending.wait", { t: formatCountdown(login.expiresAt, now) })}
        </p>
        <div className="quota-connect-card__actions">
          {login.url && <button type="button" className="quota-button quota-button--primary" onClick={() => openExternal(login.url)}>{t("quota.login.open")}</button>}
          <button type="button" className="quota-button" onClick={() => cancelLogin(api, provider)}>{t("quota.login.cancel")}</button>
        </div>
        {provider === "claude" && login.pasteSupported !== false ? <LoginPasteForm api={api} provider={provider} t={t} /> : null}
      </>
    );
  }
  if (login.phase === "failed") {
    return (
      <>
        <p role="alert">{t(LOGIN_FAILURE_KEY[login.reason], { provider: name })}</p>
        <div className="quota-connect-card__actions">
          <button type="button" className="quota-button" onClick={() => resetLogin(provider)}>{t("quota.login.cancel")}</button>
          <button type="button" className="quota-button quota-button--primary" onClick={retry}>{t("quota.login.retry")}</button>
        </div>
      </>
    );
  }
  if (login.phase === "signed_in") {
    return <p role="status">{t("quota.login.signedIn")}</p>;
  }
  return null;
}

/**
 * Console 로그인 카드 — 연결 카드와 같은 문법(머리 · 설명 · 1차 단추)으로 로그인을 끝까지 안내한다.
 * `onOpenProviderModels`가 주어지면(팝오버) 머리줄 단추로 모델 › 공급자 탭으로만 이동하고 진행 상태 UI는 그리지 않는다.
 */
function LoginCard({
  api,
  provider,
  expired,
  spotlight,
  now,
  t,
  onOpenProviderModels,
}: {
  readonly api: ClientApiCapability;
  readonly provider: LoginProvider;
  readonly expired: boolean;
  readonly spotlight: boolean;
  readonly now: number;
  readonly t: T;
  readonly onOpenProviderModels?: () => void;
}) {
  const login = useStoreSnapshot(subscribeLogins, getLoginStates)[provider];
  const name = PROVIDER_NAME[provider];
  const showAction = onOpenProviderModels !== undefined || login.phase === "idle";
  return (
    <section className={`quota-connect-card${spotlight ? " quota-provider--spotlight" : ""}`} data-provider={provider}>
      <header className="quota-provider__header">
        <span className={`quota-provider__mark quota-provider__mark--${provider}`}>{providerGlyph(provider)}</span>
        <h3>{name}</h3>
        {showAction ? (
          <button
            type="button"
            className="quota-button quota-button--primary"
            title={expired ? loginExpiredBody(provider, t) : t(LOGIN_BODY_KEY[provider])}
            onClick={onOpenProviderModels ?? (() => void startLogin(api, provider))}
          >
            {t(expired ? "quota.login.action.again" : "quota.login.action")}
          </button>
        ) : null}
      </header>
      {onOpenProviderModels === undefined ? <LoginProgress api={api} provider={provider} now={now} t={t} login={login} /> : null}
    </section>
  );
}

/** 코드 칸의 상태. 거절되면 안내가 서고, 다시 입력하면 사라진다. */
export function useLoginCodeField(api: ClientApiCapability, provider: LoginProvider) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"invalid" | "failed" | null>(null);
  const change = (next: string) => { setValue(next); setError(null); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const code = value.trim();
    if (code === "" || busy) return;
    setBusy(true);
    setError(null);
    void submitLoginCode(api, provider, code).then((result) => {
      setBusy(false);
      if (result === "accepted") setValue("");
      else setError(result);
    });
  };
  return { value, busy, error, change, submit };
}

/**
 * 대기 중인 Claude 로그인의 코드 칸. 승인하면 브라우저에 코드가 보이고, CLI는 Console 컴퓨터에서 그 코드를 기다린다.
 * 칸의 안내는 키 하나(`quota.login.paste.hint`)다.
 */
export function LoginPasteForm({ api, provider, t }: { readonly api: ClientApiCapability; readonly provider: LoginProvider; readonly t: T }) {
  const field = useLoginCodeField(api, provider);
  return (
    <form onSubmit={field.submit}>
      <p className="quota-connect-card__hint">{t("quota.login.paste.hint")}</p>
      <div className="quota-connect-card__actions">
        <input
          className="quota-budget__input"
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label={t("quota.login.code")}
          aria-invalid={field.error === "invalid"}
          value={field.value}
          disabled={field.busy}
          onChange={(event) => field.change(event.target.value)}
        />
        <button type="submit" className="quota-button" disabled={field.busy || field.value.trim() === ""}>{t("quota.login.paste.submit")}</button>
      </div>
      {field.error && <p className="quota-budget__error" role="alert">{t(field.error === "invalid" ? "quota.login.paste.invalid" : "quota.login.paste.failed")}</p>}
    </form>
  );
}

/** 확인 대화상자의 수명은 이 서버·이 계정의 로그인 상태와 같다. */
function CliSignOut({ provider, identified, logout, t, buttonClassName = "quota-action-quiet quota-cli-logout" }: {
  readonly provider: CliAuthProvider;
  readonly identified: boolean;
  readonly logout: () => Promise<void>;
  readonly t: T;
  readonly buttonClassName?: string;
}) {
  const [confirm, setConfirm] = useState(false);
  const question = t(provider === "claude" ? "quota.cli.signOutClaude" : "quota.cli.signOutAgy");
  return <>
    <button type="button" className={buttonClassName}
      onClick={() => setConfirm(true)}>{t("quota.login.logout")}</button>
    {confirm && <ConfirmDialog danger
      question={identified ? question : `${question} ${t("quota.cli.unidentified")}`}
      cancelLabel={t("quota.login.cancel")}
      confirmLabel={t("quota.login.logout")}
      onCancel={() => setConfirm(false)}
      onConfirm={() => { setConfirm(false); void logout(); }}
    />}
  </>;
}

function previewDurationMs(window: QuotaWindow): number {
  if (window.period?.durationMs !== undefined) return window.period.durationMs;
  if (window.id === "session") return 5 * 3_600_000;
  if (window.id === "weekly") return 7 * DAY_MS;
  return Number.POSITIVE_INFINITY;
}

/** 모델 › 공급자 행에서 보여 줄 최대 2개의 실제 사용량 창. 동의 전이나 미측정 창은 비워 둔다. */
function previewWindowsFor(quota: ProviderDto | undefined, usageAllowed: boolean): readonly QuotaWindow[] {
  if (!usageAllowed || !hasReadableWindows(quota)) return [];
  const measured = (quota?.windows ?? []).filter(isMeasuredWindow);
  const pools = measured.filter((w) => w.isAggregate !== true);
  const candidates = pools.length > 0 ? pools : measured;
  const primary = (["session", "weekly"] as const)
    .map((id) => candidates.find((w) => w.id === id && !w.scope))
    .filter((w): w is MeasuredQuotaWindow => w !== undefined);
  if (primary.length > 0) return primary;
  return [...candidates]
    .sort((a, b) => previewDurationMs(a) - previewDurationMs(b))
    .slice(0, 2);
}

/** 사용량 조회 여부와 CLI 인증은 다르다. 원격에서는 기존 Claude 로그인과 사용량 동의만 허용한다. */
export function CliAuthControls({ provider, api, status, quota, selectedId = null, layout = "inline", t, now, children }: {
  readonly provider: CliAuthProvider;
  readonly api: ClientApiCapability | null;
  readonly status: string | null;
  readonly quota?: ProviderDto;
  readonly selectedId?: string | null;
  readonly layout?: "inline" | "panel" | "models" | "consent";
  readonly t: T;
  readonly now?: number;
  readonly children?: React.ReactNode;
}) {
  const { auth, restricted, working, error, refresh, logout, setUsageConnected } = useCliAuth(provider, api, selectedId);
  const login = useStoreSnapshot(subscribeLogins, getLoginStates)[provider];
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (now !== undefined || login.phase !== "pending") return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [now, login.phase]);
  const remoteUsage = status === "not_connected" ? false
    : status === "ok" || status === "stale" || status === "expired" ? true : undefined;
  // 요약과 CLI 상태는 따로 도착한다. 계정이 일치하기 전에는 이전 동의를 표시하지 않는다.
  const usage = !selectedId ? undefined : restricted ? remoteUsage
    : auth?.status === "signed_in" && auth.accountId === selectedId ? auth.usageConnected : undefined;
  const showConsent = provider === "claude" && typeof usage === "boolean";
  const loginButton = <button type="button" className="quota-button quota-button--primary" disabled={!api || working}
    title={t(LOGIN_BODY_KEY[provider])} onClick={() => { if (api) void startLogin(api, provider); }}>
    {t(status === "expired" ? "quota.login.action.again" : "quota.login.action")}
  </button>;
  const check = <button type="button" className="quota-button" disabled={working} onClick={refresh}>{t("quota.cli.refresh")}</button>;
  const renderConsent = (quiet = false) => showConsent ? (
    <label className={`quota-cli-consent${quiet ? " quota-cli-consent--quiet" : ""}`}>
      <input type="checkbox" role="switch" checked={usage} disabled={!api || working || !!auth?.busy || login.phase !== "idle"}
        onChange={(event) => void setUsageConnected(event.currentTarget.checked)} />
      <span>{t("quota.cli.usage")}</span>
    </label>
  ) : null;
  const consentControl = renderConsent(false);
  const errorBanner = error ? (
    <div className="quota-cli-error" role="alert">
      {t(error === "migration" ? "quota.error.migration" : error === "usage" ? "quota.cli.usageFailed"
        : error === "changed" ? "quota.cli.statusChanged" : "quota.cli.logoutFailed")}
      {error === "logout" && auth?.status === "signed_in" && check}
    </div>
  ) : null;
  if (layout === "consent") return <>{consentControl}{errorBanner}</>;
  function controls() {
    if (restricted && provider === "antigravity") return <span>{t("quota.cli.localOnly")}</span>;
    if (api && login.phase !== "idle") return <div className="quota-connect-card">
      <LoginProgress api={api} provider={provider} login={login} now={now ?? clock} t={t} />
    </div>;
    if (restricted) {
      return status === "ok" || status === "stale" ? <span>{t("quota.cli.localOnly")}</span> : loginButton;
    }
    if (!api || !auth) return <span role="status">{t("quota.cli.checking")}</span>;
    if (auth.busy) return <span role="status">{t(auth.busy === "logout" ? "quota.cli.logoutBusy" : "quota.cli.loginBusy")}</span>;
    if (auth.status === "signed_in") return <>
      <bdi className="quota-cli-identity">{auth.email || t("quota.login.signedIn")}</bdi>
      {!working && (auth.authRevision ? (
        <CliSignOut key={`${quotaServerGeneration()}:${provider}:${auth.authRevision}`}
          provider={provider} identified={!!auth.email} t={t} logout={logout} />
      ) : <span>{t("quota.cli.localOnly")}</span>)}
    </>;
    if (auth.status === "signed_out") return loginButton;
    const reason = auth.status === "other_auth" ? "quota.cli.otherAuth"
      : auth.status === "missing" ? "quota.cli.missing"
      : auth.status === "unsupported" || auth.code === "unsupported" ? "quota.cli.unsupported"
      : auth.code === "timeout" ? "quota.cli.timeout" : "quota.cli.unknown";
    return <><span role="status">{t(reason, { provider: PROVIDER_NAME[provider] })}</span>{check}</>;
  }
  if (layout === "panel") {
    const signedInReady = !restricted && api && login.phase === "idle" && auth && !auth.busy && auth.status === "signed_in";
    const deferConsent = Boolean(showConsent && usage === true);
    if (signedInReady) {
      return (
        <>
          <div className="quota-cli-auth quota-cli-auth--panel" data-cli={provider} aria-busy={working}>
            <div className="quota-cli-meta">
              <bdi className="quota-cli-identity">{auth.email || t("quota.login.signedIn")}</bdi>
              {!working && (auth.authRevision ? (
                <CliSignOut
                  key={`${quotaServerGeneration()}:${provider}:${auth.authRevision}`}
                  provider={provider}
                  identified={!!auth.email}
                  t={t}
                  logout={logout}
                  buttonClassName="quota-action-quiet quota-cli-logout"
                />
              ) : <span className="quota-cli-local-only">{t("quota.cli.localOnly")}</span>)}
            </div>
            {!deferConsent && consentControl}
            {errorBanner}
          </div>
          {children}
          {deferConsent ? (
            <div className="quota-cli-foot" data-cli={provider} aria-busy={working}>
              {renderConsent(true)}
            </div>
          ) : null}
        </>
      );
    }
    return (
      <>
        <div className="quota-cli-auth quota-cli-auth--panel" data-cli={provider} aria-busy={working}>
          <div className="quota-cli-main">{controls()}</div>
          {!deferConsent && consentControl}
          {errorBanner}
        </div>
        {children}
        {deferConsent ? (
          <div className="quota-cli-foot" data-cli={provider} aria-busy={working}>
            {renderConsent(true)}
          </div>
        ) : null}
      </>
    );
  }
  if (layout === "models" && !restricted && api && login.phase === "idle" && auth && !auth.busy && auth.status === "signed_in") {
    const usageAllowed = provider === "claude" ? usage === true : true;
    const previewWindows = previewWindowsFor(quota, usageAllowed);
    const detail = quota?.plan && usageAllowed && hasReadableWindows(quota)
      ? displayPlanName(provider, quota.plan)
      : "";
    return <>
      {consentControl && <span className="models-login-control">{consentControl}</span>}
      <div className="models-codex-accounts quota-cli-accounts" data-cli={provider} aria-busy={working}>
        <div className="quota-accounts" data-layout="models">
          <div className="quota-account">
            <div className="quota-account-row">
              <AccountIdentity label={auth.email || t("quota.login.signedIn")} detail={detail} primary />
              <AccountUsagePreview windows={previewWindows} t={t} />
              <div className="quota-account-actions">
                {!working && (auth.authRevision ? (
                  <CliSignOut
                    key={`${quotaServerGeneration()}:${provider}:${auth.authRevision}`}
                    provider={provider}
                    identified={!!auth.email}
                    t={t}
                    logout={logout}
                    buttonClassName="quota-account-link quota-cli-logout"
                  />
                ) : <span className="quota-account-local-only">{t("quota.cli.localOnly")}</span>)}
              </div>
              <span className="quota-account-status">
                <span aria-hidden="true">✓ </span>{t("quota.accounts.using")}
              </span>
            </div>
            {errorBanner}
          </div>
        </div>
      </div>
    </>;
  }
  return <div className="quota-cli-auth" data-cli={provider} aria-busy={working}>
    <div className="quota-cli-main">{controls()}</div>
    {consentControl}
    {errorBanner}
  </div>;
}

function ProviderCard({
  id,
  provider,
  spotlight,
  now,
  locale,
  t,
  api,
  saveBudget,
  manualRefreshing = false,
  onOpenProviderModels,
}: {
  readonly id: ProviderId;
  readonly provider: ProviderDto;
  readonly spotlight: boolean;
  readonly now: number;
  readonly locale: ConsoleLocale;
  readonly t: T;
  readonly api: ClientApiCapability;
  readonly saveBudget: (provider: SpendProvider, usd: string | null) => Promise<boolean>;
  readonly manualRefreshing?: boolean;
  readonly onOpenProviderModels?: () => void;
}) {
  const name = id === "claude" ? "Claude" : providerName(id);
  const cli = id === "claude" || id === "antigravity";
  const hostRead = isHostQuotaProvider(id);
  const readable = hasReadableWindows(provider);
  const unqueried = isUnqueriedHostProvider(id, provider);
  // 지출 카드의 예산 폼은 머리줄 단추와 본문이 같은 상태를 본다 — 이 카드가 편집 상태를 소유한다.
  const spendProvider: SpendProvider | undefined =
    (provider.status === "ok" || provider.status === "stale") && isSpendProvider(id) && provider.spend !== undefined ? id : undefined;
  const budgetEditor = useBudgetEditor(provider.spend?.budget, (usd) =>
    spendProvider === undefined ? Promise.resolve(false) : saveBudget(spendProvider, usd));
  if (id === "codex" && needsConsoleLogin(id, provider.status)) {
    return (
      <LoginCard
        api={api}
        provider={id}
        expired={provider.status === "expired"}
        spotlight={spotlight}
        now={now}
        t={t}
        {...(onOpenProviderModels !== undefined ? { onOpenProviderModels } : {})}
      />
    );
  }
  const providerBody = (
    <>
      {hostRead && manualRefreshing && !readable ? (
        <div className="quota-signed-out" role="status">{t("quota.antigravity.loading")}</div>
      ) : unqueried ? (
        <div className="quota-signed-out">{t("quota.antigravity.unqueried")}</div>
      ) : null}
      {(provider.status === "signed_out" || (provider.status === "not_connected" && isSpendProvider(id))) && signedOutMessageKey(id) !== undefined ? (
        <div className="quota-signed-out">{t(signedOutMessageKey(id)!)}</div>
      ) : null}
      {onOpenProviderModels && isSpendProvider(id) && (provider.status === "signed_out" || provider.status === "not_connected") && (
        <button type="button" className="quota-button" onClick={onOpenProviderModels}>{t("quota.login.action")}</button>
      )}
      {provider.status === "no_subscription" ? <div className="quota-signed-out">{t(NO_SUBSCRIPTION_KEY[id])}</div> : null}
      {provider.status === "expired" && expiredMessageKey(id) !== undefined ? <StatusStrip kind="expired">{t(expiredMessageKey(id)!)}</StatusStrip> : null}
      {provider.status === "stale" ? (
        <StatusStrip kind="stale">{t("quota.stale", { provider: name, t: elapsed(provider.fetchedAt, now) })}</StatusStrip>
      ) : null}
      {provider.status === "error" ? (() => {
        const match = provider.message?.match(/^Certificate verification failed \(([A-Za-z0-9_]+)\)$/);
        if (match?.[1] !== undefined) {
          return <StatusStrip kind="error">{t("quota.error.tls", { provider: name, code: match[1] })}</StatusStrip>;
        }
        return <div className="quota-error">{t("quota.error", { provider: name })}</div>;
      })() : null}
      {spendProvider !== undefined && provider.spend !== undefined ? (
        <SpendSection
          provider={spendProvider}
          spend={provider.spend}
          {...(provider.block !== undefined ? { block: provider.block } : {})}
          locale={locale}
          t={t}
          editor={budgetEditor}
        />
      ) : null}
      {readable && <QuotaReadings provider={provider} now={now} locale={locale} t={t} />}
    </>
  );
  return (
    <section className={`quota-provider${spotlight ? " quota-provider--spotlight" : ""}`} data-provider={id}>
      <header className="quota-provider__header">
        <span className={`quota-provider__mark quota-provider__mark--${id}`}>{providerGlyph(id)}</span>
        <h3>{name}</h3>
        {/* 예산 유무와 관계없이 같은 머리줄 단추 문구 하나로 편집을 연다. */}
        {spendProvider !== undefined && !budgetEditor.editing ? <button type="button" className="quota-disconnect" onClick={budgetEditor.begin}>{t(spendSetLabel(spendProvider))}</button> : null}
        {provider.plan ? <span className="quota-plan" title={provider.plan}>{displayPlanName(id, provider.plan)}</span> : null}
      </header>
      {cli ? (
        <CliAuthControls provider={id} api={api} t={t} now={now} status={provider.status} layout="panel">
          {providerBody}
        </CliAuthControls>
      ) : providerBody}
    </section>
  );
}

function QuotaReadings({ provider, now, locale, t }: {
  readonly provider: ProviderDto;
  readonly now: number;
  readonly locale: ConsoleLocale;
  readonly t: T;
}) {
  return (
    <>
      {provider.windows?.map((window, index) => (
        <Meter key={`${window.id}-${window.label ?? index}`} window={window} cycleDays={provider.cycleDays} now={now} locale={locale} t={t} />
      ))}
      {(() => {
        const credits = visibleCredits(provider.credits);
        const balance = provider.creditBalance;
        if (!credits && !balance) return null;
        return (
          <div className="quota-credits">
            <span className="quota-credits__chips">
              {balance ? (
                <span className="quota-credits__chip quota-credits__chip--balance" data-credit-balance={balance.unlimited ? "unlimited" : "balance"}>
                  {creditBalanceText(balance, locale, t)}
                </span>
              ) : null}
              {credits ? (
                <span className="quota-credits__chip">
                  <ResetGlyph />
                  {t("quota.credits", { n: credits.available })}
                </span>
              ) : null}
            </span>
            {balance?.overageLimitReached ? <small className="quota-credits__overage">{t("quota.creditBalance.overage")}</small> : null}
            {credits?.nextExpiresAt !== undefined ? <small>{t("quota.credits.expiry", { t: formatCountdown(credits.nextExpiresAt, now) })}</small> : null}
          </div>
        );
      })()}
    </>
  );
}

/**
 * `revalidating`은 `stale=1` 요청이 만료된 캐시를 먼저 받았고 모델 호스트가 뒤에서 다시 읽는
 * 중이라는 뜻이다 — 공유 DTO가 아니라 이 플러그인 응답에만 있다.
 */
type SummaryResponse = QuotaSummaryDto & { readonly revalidating?: boolean };

/**
 * 사용 한도 요약의 읽기 상태 — 팝업 패널이 원천과 폴링을 공유한다.
 * 마운트되어 있는 동안 폴링은 이 훅의 소유자 몫이다(holdQuotaPanel).
 * 마지막으로 그린 요약은 `summary-store`에 남아 재열기 시 즉시 복원되고, 서버 전환 시 동기적으로 비워진다.
 */
export function useQuotaData(api: ClientApiCapability) {
  const sharedSnapshot = useStoreSnapshot(subscribeQuotaSummary, getQuotaSummarySnapshot);
  const antigravityState = useStoreSnapshot(subscribeQuotaSummary, getAntigravityRefreshState);
  const [data, setData] = useState<QuotaSummaryDto | null>(() => sharedSnapshot.data);
  const [checkedAt, setCheckedAt] = useState(() => sharedSnapshot.checkedAt);
  const [requestError, setRequestError] = useState<"quota.error.summary" | null>(null);
  const [now, setNow] = useState(Date.now());
  const [refreshNonce, setRefreshNonce] = useState(0);
  /** 다음 요청의 강제 범위 — 모두(true), 한 공급자(id), 또는 캐시 허용(false). */
  const forceRef = useRef<boolean | ProviderId>(false);
  /** 수동 새로고침에서 summary GET과 Antigravity POST를 함께 시작할 때 GET이 POST 결과를 덮지 않도록 클릭 시점 리비전을 고정한다. */
  const refreshAgyRevisionRef = useRef<number | null>(null);
  const requestGenerationRef = useRef(0);
  const shownRef = useRef({ data, checkedAt });
  shownRef.current = { data, checkedAt };

  const adoptSummary = useCallback((result: SummaryResponse, agyRevision: number, keepCheckedAt = false) => {
    const reconciled = reconcileSummaryWithAntigravity(result, agyRevision);
    if (!reconciled) return false;
    const adoptedAt = Date.now();
    const nextCheckedAt = keepCheckedAt ? getQuotaSummarySnapshot().checkedAt : adoptedAt;
    shownRef.current = { data: reconciled, checkedAt: nextCheckedAt };
    // GET 직후 마이크로태스크에서 Antigravity POST가 끝나더라도 최신 요약 위에 병합되도록 동기 발행한다.
    publishQuotaSummary(reconciled, nextCheckedAt);
    setData(reconciled);
    setRequestError(null);
    setNow(adoptedAt);
    setCheckedAt(nextCheckedAt);
    return true;
  }, []);

  const refresh = useCallback((forceRequest: boolean | ProviderId = false) => {
    forceRef.current = forceRequest;
    refreshAgyRevisionRef.current = getAntigravityRevision();
    setRefreshNonce((value) => value + 1);
  }, []);

  const refreshAntigravity = useCallback(() => {
    void refreshAntigravityQuota(api);
  }, [api]);

  /**
   * 지출 원장의 월 예산 저장·삭제(`usd: null`). 공급자마다 라우트가 하나이고(`quota/<provider>-budget`),
   * 성공하면 모델 호스트가 저장된 예산이 반영된 요약을 돌려주므로 곧바로 그린다 — 막대가 서고, 지우면
   * 금액만 남는다. 실패는 입력 자리가 말한다.
   */
  const saveBudget = useCallback((provider: SpendProvider, usd: string | null): Promise<boolean> => {
    const server = quotaServerGeneration();
    const generation = beginRequestGeneration(requestGenerationRef);
    const agyRevision = getAntigravityRevision();
    if (server === quotaServerGeneration() && isLatestRequestGeneration(requestGenerationRef, generation)) setRequestError(null);
    return api.fetch(`quota/${provider}-budget`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usd }),
    })
      .then((response) => response.json() as Promise<SummaryResponse>)
      .then((result) => {
        if (server === quotaServerGeneration() && isLatestRequestGeneration(requestGenerationRef, generation)) {
          adoptSummary(result, agyRevision);
        }
        return true;
      })
      .catch(() => false);
  }, [adoptSummary, api]);

  useEffect(() => {
    const server = quotaServerGeneration();
    const generation = beginRequestGeneration(requestGenerationRef);
    const agyRevision = refreshAgyRevisionRef.current ?? getAntigravityRevision();
    refreshAgyRevisionRef.current = null;
    if (server === quotaServerGeneration() && isLatestRequestGeneration(requestGenerationRef, generation)) setRequestError(null);
    const force = forceRef.current;
    forceRef.current = false;
    // 그릴 것이 하나도 없을 때만 만료된 캐시라도 먼저 받는다. 이미 그린 화면이 있으면
    // 기다림이 보이지 않으므로 평소대로 새 값을 기다린다.
    const path = force === true
      ? "summary?force=1"
      : force !== false
        ? `summary?forceProvider=${encodeURIComponent(force)}`
        : data === null ? "summary?stale=1" : "summary";
    api.fetch(`quota/${path}`)
      .then((response) => {
        if (!response.ok) throw new Error("summary_failed");
        return response.json() as Promise<SummaryResponse>;
      })
      .then((result) => {
        if (server === quotaServerGeneration() && isLatestRequestGeneration(requestGenerationRef, generation)) {
          if (!adoptSummary(result, agyRevision, result.revalidating === true)) return;
          // 뒤에서 도는 갱신에 일반 요청으로 합류한다 — 모델 호스트가 single-flight로 묶어 upstream을
          // 다시 부르지 않고, 그 갱신이 끝나는 순간 답이 온다.
          if (result.revalidating === true) refresh(false);
        }
      })
      .catch(() => {
        if (server === quotaServerGeneration() && isLatestRequestGeneration(requestGenerationRef, generation)) setRequestError("quota.error.summary");
      });
    return () => {
      if (server === quotaServerGeneration() && isLatestRequestGeneration(requestGenerationRef, generation)) {
        beginRequestGeneration(requestGenerationRef);
      }
    };
  }, [adoptSummary, api, refresh, refreshNonce]);

  useEffect(() => () => {
    beginRequestGeneration(requestGenerationRef);
  }, []);

  // 팝업이 서 있는 동안은 폴링이 패널 몫이다 — 도구모음 요약은 그동안 따로 묻지 않는다.
  useEffect(() => holdQuotaPanel(), []);

  // 패널 밖(CLI 인증 변경·Antigravity 수동 새로고침·서버 전환 초기화)이
  // 공유 요약을 바꾸면 이 화면도 즉시 따라간다.
  useEffect(() => subscribeQuotaSummary(() => {
    const published = getQuotaSummarySnapshot();
    if (published.data === null) {
      if (shownRef.current.data !== null || shownRef.current.checkedAt !== 0) {
        shownRef.current = { data: null, checkedAt: 0 };
        setData(null);
        setCheckedAt(0);
        setRequestError(null);
      }
      return;
    }
    if (published.data === shownRef.current.data) return;
    shownRef.current = { data: published.data, checkedAt: published.checkedAt };
    setData(published.data);
    setCheckedAt(published.checkedAt);
    setNow(Date.now());
  }), []);

  // CLI 인증은 사용량 동의와 무관하다. Console이 관리하는 Codex만 한도 응답으로 완료를 판단한다.
  const codexLogin = useStoreSnapshot(subscribeLogins, getLoginStates).codex.phase;
  useEffect(() => {
    if (codexLogin === "signed_in") refresh("codex");
  }, [codexLogin, refresh]);
  useEffect(() => {
    const status = data?.providers.codex?.status;
    if (codexLogin === "signed_in" && status !== undefined && (!needsConsoleLogin("codex", status) || data?.codexAccounts)) resetLogin("codex");
  }, [codexLogin, data]);

  useEffect(() => {
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") refresh(false);
    }, 60_000);
    const ticker = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(poll);
      clearInterval(ticker);
    };
  }, [refresh]);

  return {
    data,
    checkedAt,
    now,
    requestError,
    refresh,
    saveBudget,
    antigravityRefreshing: antigravityState.inFlight,
    refreshAntigravity,
  };
}

/**
 * 사용 한도 팝업의 내용 — 머리(제목·갱신 시각·범례·새로고침), 공급자 카드(사용자 순서).
 * 열려 있는 동안 폴링은 이 패널 몫이다(holdQuotaPanel).
 * 로그인 상태가 바뀌어도 공급자와 조작 위치는 사용자 순서대로 유지한다.
 */
const SPOTLIGHT_DURATION_MS = 900;

export function QuotaPanel({ api, locale, labelId, spotlightProvider = null, spotlightAccount = null, onOpenProviderModels, onClose }: {
  readonly api: ClientApiCapability;
  readonly locale: ConsoleLocale;
  readonly labelId: string;
  /** 상단 요약 링 클릭으로 열렸을 때 해당 공급자 구역으로 부드럽게 스크롤하고 은은히 강조한다. */
  readonly spotlightProvider?: ProviderId | null;
  readonly spotlightAccount?: string | null;
  readonly onClose?: () => void;
  /** Codex 계정 관리와 API 키 입력은 공급자 탭에서 한다. */
  readonly onOpenProviderModels?: () => void;
}) {
  const t = useMemo(() => getT(locale), [locale]);
  const { data, checkedAt, now, requestError, refresh, saveBudget, antigravityRefreshing, refreshAntigravity } = useQuotaData(api);
  const { providerOrder, hasPersonalOrder } = useStoreSnapshot(subscribeQuotaToolbarSetting, getQuotaToolbarSetting);
  const logins = useStoreSnapshot(subscribeLogins, getLoginStates);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [spotlight, setSpotlight] = useState<{
    provider: ProviderId;
    child: string | null;
    selectedId: string | null;
  } | null>(null);
  const activeSpotlight = spotlight?.provider;
  const [openAccounts, setOpenAccounts] = useState<Partial<Record<ProviderId, boolean>>>({});
  const accountsPrefix = useId();
  const panelOrder = hasPersonalOrder ? providerOrder : MODEL_PROVIDER_ORDER;
  const hasData = data !== null;

  const fetchedAt = Math.max(0, ...PROVIDER_ORDER_DEFAULT.map((id) => providerDtoOf(data, id)?.fetchedAt ?? 0));
  const updatedMinutes = Math.max(0, Math.floor((now - fetchedAt) / 60_000));
  const checkedMinutes = Math.max(0, Math.floor((now - checkedAt) / 60_000));
  const providerFor = (id: ProviderId): ProviderDto => providerDtoOf(data, id) ?? (isHostQuotaProvider(id) ? UNQUERIED_HOST_PROVIDER : UNREPORTED_PROVIDER);
  const accounts = providerAccounts(data, spotlightProvider);
  const targetId = accounts?.rows.find((row) => row.id === spotlightAccount)?.id ?? null;
  const child = spotlight && spotlight.selectedId === accounts?.selectedId ? spotlight.child : null;

  // 링으로 들어온 순간에만 대표·하위를 구별한다. 패널에서 계정을 바꿔도 옛 대표를 다시 강조하지 않는다.
  const startSpotlight = useEffectEvent((provider: ProviderId, target: string | null) => {
    const selectedId = accounts?.selectedId ?? null;
    const child = target !== selectedId ? target : null;
    if (child !== null) setOpenAccounts((open) => ({ ...open, [provider]: true }));
    setSpotlight({ provider, child, selectedId });
  });

  const scrollToSpotlight = useCallback(() => {
    if (!spotlightProvider) return;
    const section = bodyRef.current?.querySelector<HTMLElement>(`[data-provider="${spotlightProvider}"]`);
    const target = section?.querySelector<HTMLElement>(".quota-account[data-spotlight]") ?? section;
    if (target) {
      const reduced = target.ownerDocument.documentElement.dataset.stateMotion === "stepped" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
      target.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    }
  }, [spotlightProvider]);

  useEffect(() => {
    if (spotlightProvider === null || !hasData) return;
    startSpotlight(spotlightProvider, targetId);
    const frame = window.requestAnimationFrame(scrollToSpotlight);
    const timer = window.setTimeout(() => setSpotlight(null), SPOTLIGHT_DURATION_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [spotlightProvider, targetId, hasData, scrollToSpotlight]);

  const handleRefresh = () => {
    refresh(true);
    refreshAntigravity();
  };

  const renderProvider = (id: ProviderId) => {
    const accounts = providerAccounts(data, id);
    const selected = accounts?.rows.find((row) => row.id === accounts.selectedId);
    const accountsId = `${accountsPrefix}-${id}`;
    const accountsOpen = openAccounts[id] ?? (!!selected && needsAccountLogin(id, selected));
    const renderReadings = ({ quota }: { quota: ProviderDto }) => <>
      {quota.status === "stale" && <StatusStrip kind="stale">{t("quota.stale", { provider: providerName(id), t: elapsed(quota.fetchedAt, now) })}</StatusStrip>}
      {hasReadableWindows(quota) && <QuotaReadings provider={quota} now={now} locale={locale} t={t} />}
    </>;
    return (id === "codex" || id === "claude") && accounts?.rows.length ? (
      <section key={id} className={`quota-provider${activeSpotlight === id ? " quota-provider--spotlight" : ""}`} data-provider={id}>
        <header className="quota-provider__header">
          <h3>
            <button type="button" className="quota-account-toggle" aria-expanded={accountsOpen} aria-controls={accountsId}
              onClick={() => setOpenAccounts((open) => ({ ...open, [id]: !accountsOpen }))}>
              <span className="quota-account-toggle__top">
                <span className={`quota-provider__mark quota-provider__mark--${id}`}>{providerGlyph(id)}</span>
                <span className="quota-account-toggle__name">{providerName(id)}</span>
                <span className="quota-plan">{t(accounts.rows.length === 1 ? "quota.accounts.single" : "quota.accounts.shortCount", { n: accounts.rows.length })}</span>
                <span aria-hidden="true" className="quota-account-chevron" />
              </span>
              <CurrentAccount accounts={accounts} t={t} />
            </button>
          </h3>
        </header>
        {selected && renderReadings(selected)}
        {id === "claude" && <CliAuthControls provider={id} api={api} t={t} status={providerFor(id).status} selectedId={accounts.selectedId} layout="consent" />}
        <div id={accountsId} className="quota-account-fold" inert={!accountsOpen} aria-hidden={!accountsOpen}
          onTransitionEnd={(event) => {
            if (event.propertyName === "grid-template-rows" && accountsOpen && child && activeSpotlight === id) scrollToSpotlight();
          }}>
          <div>
            <ProviderAccounts provider={id} key={quotaServerGeneration()} accounts={accounts} api={api} t={t} signingIn={logins[id].phase !== "idle"}
              spotlightAccount={activeSpotlight === id ? child : null} meters={renderReadings} onOpenProviderModels={onOpenProviderModels} />
            {!onOpenProviderModels && <LoginProgress api={api} provider={id} login={logins[id]} now={now} t={t} />}
            {onOpenProviderModels && <button type="button" className="quota-disconnect" onClick={onOpenProviderModels}>{t("quota.accounts.manage")}</button>}
          </div>
        </div>
      </section>
    ) : (
      <ProviderCard
        key={id}
        id={id}
        provider={providerFor(id)}
        spotlight={activeSpotlight === id}
        now={now}
        locale={locale}
        t={t}
        api={api}
        saveBudget={saveBudget}
        {...(isHostQuotaProvider(id) ? { manualRefreshing: antigravityRefreshing } : {})}
        {...(onOpenProviderModels !== undefined ? { onOpenProviderModels } : {})}
      />
    );
  };
  return (
    <div className="quota-root">
      <header className="quota-head">
        <h2 className="quota-head__title" id={labelId}>{t("quota.panel.title")}</h2>
        <span className="quota-head__when" aria-live="polite">
          {fetchedAt > 0
            ? (updatedMinutes < 1 ? t("quota.updated.now") : t("quota.updated.ago", { m: updatedMinutes }))
            : checkedAt > 0
              ? (checkedMinutes < 1 ? t("quota.checked.now") : t("quota.checked.ago", { m: checkedMinutes }))
              : null}
        </span>
        <BarLegend t={t} />
        <button type="button" className="quota-refresh" onClick={handleRefresh} aria-label={t("quota.refresh")} title={t("quota.refresh")}>
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 8a7 7 0 0 1 13-2l1 2m0-5v5h-5M17 12a7 7 0 0 1-13 2l-1-2m0 5v-5h5" />
          </svg>
        </button>
        {onClose && <button type="button" className="quota-close" onClick={onClose} aria-label={t("quota.signin.close")} title={t("quota.signin.close")}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M4 12l8-8" />
          </svg>
        </button>}
      </header>
      <div className="quota-body" ref={bodyRef}>
        {requestError ? <div className="quota-error">{t(requestError)}</div> : null}
        {!data && !requestError ? (
          <div className="quota-state" role="status">
            <span className="quota-state__mark" aria-hidden="true" />
            <strong>{t("quota.loading.title")}</strong>
            <p>{t("quota.loading.body")}</p>
          </div>
        ) : null}
        {data && panelOrder.map(renderProvider)}
      </div>
      <footer className="quota-footer">
        <span>{t(hasPersonalOrder ? "quota.order.custom" : "quota.order.default")}</span>
        {hasPersonalOrder ? (
          <button type="button" onClick={() => void restoreQuotaProviderOrder()}>{t("quota.order.restore")}</button>
        ) : <span>{t("quota.order.drag")}</span>}
      </footer>
    </div>
  );
}
