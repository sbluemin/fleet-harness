import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";

import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { useStoreSnapshot } from "@fleet-console/ui/store";

import {
  QUOTA_PACE_ELEVATED,
  type CreditBalance,
  type ProviderDto,
  type ProviderStatus,
  type QuotaSummaryDto,
  type QuotaWindow,
  type ResetCredits,
} from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { isLoginProvider, isManualQuotaProvider, isProviderId, LOGIN_PROVIDERS, PROVIDER_ORDER_DEFAULT, sameProviderOrder, type LoginProvider, type ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { providerGlyph } from "./cli-glyphs.js";
import { isSpendProvider, SpendSection, spendSetLabel, useBudgetEditor, type SpendProvider } from "./spend-section.js";
import { clampPercent, localPercentSeverity, UsageMeter, type MeterSeverity } from "./meter.js";
import { getT, type QuotaMessageKey } from "./i18n/index.js";
import {
  beginClaudeLogin,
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
  refreshAntigravityQuota,
  subscribeQuotaSummary,
} from "./summary-store.js";
import { getQuotaToolbarSetting, moveQuotaProvider, setQuotaProviderOrder, subscribeQuotaToolbarSetting, toggleQuotaToolbarProvider } from "./toolbar-setting.js";

type T = Translate<QuotaMessageKey>;
/** Providers whose credential read is gated behind an explicit connect. */
type ConnectableProviderId = "claude";
/** 로그아웃을 가진 로그인 공급자. Claude는 없다 — 로그아웃하면 터미널 로그인까지 끊긴다. */
export type LogoutProvider = Exclude<LoginProvider, "claude">;

export const PROVIDER_NAME: Readonly<Record<ProviderId, string>> = {
  anthropic: "Anthropic",
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini",
  "muse-code": "Muse Code",
  opencode: "OpenCode Go",
  xai: "xAI",
};

export function providerName(id: ProviderId, mobile = false): string {
  return mobile && id === "claude" ? "Claude" : PROVIDER_NAME[id];
}

/**
 * Upstream plan 라벨에서 카드 헤더가 이미 말하는 공급자명을 걷어낸 표시명.
 * 게이트웨이는 upstream 원문을 그대로 실어 오므로("Muse Code High Usage"),
 * 헤더의 "Muse Code"와 칩이 겹쳐 읽힌다. 공급자명 접두사(대소문자 무시)와 뒤따르는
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
  gemini: "quota.gemini.signedOut",
  "muse-code": "quota.museCode.signedOut",
  opencode: "quota.opencode.signedOut",
  xai: "quota.xai.signedOut",
};

/** 만료를 말하는 공급자 — API 키 두 곳은 만료 개념이 없어 이 표에 없다. */
export const EXPIRED_KEY: Readonly<Record<Exclude<ProviderId, "gemini" | "anthropic" | "claude">, QuotaMessageKey>> = {
  antigravity: "quota.expired.antigravity",
  codex: "quota.expired.codex",
  "muse-code": "quota.expired.museCode",
  opencode: "quota.expired.opencode",
  xai: "quota.expired.xai",
};

export function expiredMessageKey(id: ProviderId): QuotaMessageKey | undefined {
  // Gemini·Anthropic은 API 키(만료 개념 없음)라 이 줄을 쓰지 않는다. Claude는 로그인 카드가 말한다.
  if (id === "gemini" || id === "anthropic" || id === "claude") return undefined;
  return EXPIRED_KEY[id];
}

export function signedOutMessageKey(id: ProviderId): QuotaMessageKey | undefined {
  return id === "claude" ? undefined : SIGNED_OUT_KEY[id];
}

// 구독이 없는 상태는 공급자에 관계없이 같은 안내를 쓴다. OpenCode Go만 키는 유효한데 구독이
// 없는 경우(403)라, 다시 로그인하라는 대신 그 키에 구독이 없다고 말한다.
export const NO_SUBSCRIPTION_KEY: Readonly<Record<ProviderId, QuotaMessageKey>> = {
  anthropic: "quota.noSubscription",
  antigravity: "quota.noSubscription",
  claude: "quota.noSubscription",
  codex: "quota.noSubscription",
  gemini: "quota.noSubscription",
  "muse-code": "quota.noSubscription",
  opencode: "quota.opencode.noSubscription",
  xai: "quota.noSubscription",
};

/** 이 Gateway가 아직 보고하지 않는 공급자 — 카드를 빼지 않고 읽을 수 없음으로 둔다. */
export const UNREPORTED_PROVIDER: ProviderDto = { status: "error" };

/** 수동 새로고침 전용 공급자의 초기 미조회 상태(구버전 서버에서 필드가 빠진 경우도 동일). */
export const UNQUERIED_MANUAL_PROVIDER: ProviderDto = { status: "not_connected" };

/**
 * 한도 창을 화면에 그릴 수 있는 상태인가.
 * 수동 새로고침 전용 공급자(Antigravity)는 이후 조회가 실패해도(`error`·`signed_out` 등)
 * 마지막 성공 `windows`가 남아 있으면 그대로 표시한다.
 */
export function hasReadableWindows(id: ProviderId, provider: ProviderDto | undefined): boolean {
  if (provider === undefined) return false;
  if (provider.status === "ok" || provider.status === "stale") return true;
  return isManualQuotaProvider(id) && (provider.windows?.length ?? 0) > 0;
}

/** 수동 새로고침 전용 공급자가 아직 한 번도 조회되지 않은 상태인가. */
export function isUnqueriedManualProvider(id: ProviderId, provider: ProviderDto | undefined): boolean {
  if (!isManualQuotaProvider(id)) return false;
  if (provider === undefined) return true;
  if (provider.fetchedAt !== undefined || (provider.windows?.length ?? 0) > 0) return false;
  return provider.status === "not_connected" || provider.status === "ok";
}

/** 마지막 성공 시각 이후 경과 시간만 로컬 시계로 표기한다(절대 시각을 쓰지 않는다). */
export function formatUpdatedAgo(fetchedAt: number, now: number, t: T): string {
  const minutes = Math.max(0, Math.floor((now - fetchedAt) / 60_000));
  return minutes < 1 ? t("quota.updated.now") : t("quota.antigravity.updatedAgo", { t: elapsed(fetchedAt, now) });
}

export function isConnectable(id: ProviderId): id is ConnectableProviderId {
  return id === "claude";
}

/**
 * Claude·Codex·xAI·Muse Code는 로그인 카드를 세운다 — 로그인이 없거나 만료되면 한도 대신 로그인 카드가 선다.
 * (`signed_out`은 옛 Gateway가 보내던 미로그인 상태라 같은 카드로 받는다. Claude는 연결 동의 전의 `not_connected`도 같은 카드다.)
 */
export function needsConsoleLogin(id: ProviderId, status: ProviderStatus | undefined): id is LoginProvider {
  return isLoginProvider(id) && (status === "not_connected" || status === "signed_out" || status === "expired");
}

export const LOGIN_FAILURE_KEY: Readonly<Record<LoginFailure, QuotaMessageKey>> = {
  denied: "quota.login.denied",
  entitlement_required: "quota.login.entitlement",
  expired: "quota.login.codeExpired",
  failed: "quota.login.failed",
};

/** 로그인 카드의 설명. 어느 계정으로 로그인하는지는 공급자마다 다르다. */
export const LOGIN_BODY_KEY: Readonly<Record<LoginProvider, QuotaMessageKey>> = {
  claude: "quota.login.body.claude",
  codex: "quota.login.body.codex",
  "muse-code": "quota.login.body.museCode",
  xai: "quota.login.body.xai",
};

/** 만료된 로그인 단추의 설명. Claude는 문구가 따로다. */
export function loginExpiredBody(provider: LoginProvider, t: T): string {
  return provider === "claude" ? t("quota.login.body.claude.expired") : t("quota.login.body.expired", { provider: PROVIDER_NAME[provider] });
}

/** 로그인 단추. Claude는 CLI 기본 로그인을 먼저 찾고(`beginClaudeLogin`), 만료면 곧바로 카드를 연다. */
export function beginLogin(api: ClientApiCapability, provider: LoginProvider, expired: boolean): void {
  void (provider === "claude" && !expired ? beginClaudeLogin(api) : startLogin(api, provider));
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

export function formatCountdown(target: number | undefined, now: number): string {
  let delta = Math.max(0, (target ?? now) - now);
  const days = Math.floor(delta / 86_400_000);
  delta -= days * 86_400_000;
  const hours = Math.floor(delta / 3_600_000);
  delta -= hours * 3_600_000;
  const minutes = Math.floor(delta / 60_000);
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
  const countdown = formatCountdown(resetsAt, now);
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
    default: return localPercentSeverity(window.usedPercent);
  }
}

/**
 * 공급자를 대변할 가장 급한 창 하나(도구모음 요약의 긴 창 줄).
 *
 * 집계 창(isAggregate)은 형제 풀의 합이라 개별 풀이 말라도 평온하게 읽힌다 —
 * 실제 풀이 하나라도 있으면 후보에서 뺀다. 그다음 순위는 퍼센트가 아니라 게이트웨이의
 * 압력 판정이 먼저다. 회차의 5분의 1 지점에서 44%를 쓴 창은 조용한
 * 60% 창보다 급하고, 퍼센트만 보는 비교로는 그 사실을 볼 수 없다.
 */
export function mostUrgentWindow(windows: readonly QuotaWindow[] | undefined): QuotaWindow | null {
  if (windows === undefined || windows.length === 0) return null;
  const pools = windows.filter((window) => window.isAggregate !== true);
  return (pools.length > 0 ? pools : windows).reduce((worst, window) => {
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
  if (liveProjectionAt(window, now) === undefined) return null;
  const left = clampPercent(window.usedPercent);
  return left >= 100 ? null : { left, width: 100 - left };
}

/** Where the window's clock stands, which is what makes the fill's position mean anything. */
export function elapsedMarkPercent(window: QuotaWindow): number | null {
  const elapsed = window.risk?.elapsedFraction;
  return elapsed === undefined ? null : clampPercent(Math.round(elapsed * 100));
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
  const label = windowLabel(window, t);
  const chip = windowChip(window, cycleDays);
  const usedText = t("quota.meter.used", { pct: window.usedPercent });
  const note = riskNote(window, now, t);
  const projection = projectedSpan(window, now);
  const elapsedMark = elapsedMarkPercent(window);
  return (
    <UsageMeter
      label={label}
      {...(chip ? { labelTitle: `${label} · ${chip}` } : {})}
      percent={window.usedPercent}
      usedText={usedText}
      severity={severity}
      note={note}
      {...(projection ? { projection, projectionTitle: t("quota.meter.projected") } : {})}
      {...(elapsedMark !== null ? { elapsedMark, elapsedTitle: t("quota.meter.elapsed", { pct: elapsedMark }) } : {})}
      {...(window.resetsAt !== undefined ? {
        resetText: t("quota.meter.resets", { t: formatCountdown(window.resetsAt, now) }),
        resetTitle: resetCaption(window.resetsAt, now, locale, t),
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
        onClick={() => setPinned((value) => !value)}
      >
        ?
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
 * Console 로그인 카드 — 연결 카드와 같은 문법(머리 · 설명 · 1차 단추)으로 로그인을 끝까지 안내한다.
 * 코드와 승인 링크는 서버가 받아 온 것을 보여 줄 뿐이고, 승인 여부는 서버가 확인한다.
 */
function LoginCard({
  api,
  provider,
  expired,
  spotlight,
  now,
  t,
  logout,
  disconnect,
}: {
  readonly api: ClientApiCapability;
  readonly provider: LoginProvider;
  readonly expired: boolean;
  readonly spotlight: boolean;
  readonly now: number;
  readonly t: T;
  readonly logout: (provider: LogoutProvider) => void;
  /** Claude의 「연결 해제」 — 동의만 거둔다. Claude에는 로그아웃이 없다(터미널 로그인까지 끊기므로). */
  readonly disconnect: () => void;
}) {
  const login = useStoreSnapshot(subscribeLogins, getLoginStates)[provider];
  const name = PROVIDER_NAME[provider];
  const retry = () => {
    resetLogin(provider);
    void startLogin(api, provider);
  };
  return (
    <section className={`quota-connect-card${spotlight ? " quota-provider--spotlight" : ""}`} data-provider={provider}>
      <header className="quota-provider__header">
        <span className={`quota-provider__mark quota-provider__mark--${provider}`}>{providerGlyph(provider)}</span>
        <h3>{name}</h3>
        {login.phase === "finding" ? <span className="quota-connect-hint" role="status">{t("quota.login.finding")}</span> : null}
        {expired && login.phase === "idle" ? (
          provider === "claude"
            ? <button type="button" className="quota-disconnect" onClick={disconnect}>{t("quota.disconnect.action")}</button>
            : <button type="button" className="quota-disconnect" onClick={() => logout(provider)}>{t("quota.login.logout")}</button>
        ) : null}
        {login.phase === "idle" ? <button type="button" className="quota-button quota-button--primary" title={expired ? loginExpiredBody(provider, t) : t(LOGIN_BODY_KEY[provider])} onClick={() => beginLogin(api, provider, expired)}>{t(expired ? "quota.login.action.again" : "quota.login.action")}</button> : null}
      </header>
      {login.phase === "starting" ? <p role="status">{t("quota.login.starting")}</p> : null}
      {login.phase === "pending" ? (
        <>
          <p>{t(loginPendingKey(login))}</p>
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
            <button type="button" className="quota-button quota-button--primary" onClick={() => openExternal(login.url)}>{t("quota.login.open")}</button>
            <button type="button" className="quota-button" onClick={() => cancelLogin(api, provider)}>{t("quota.login.cancel")}</button>
          </div>
          {provider === "claude" ? <LoginPasteForm api={api} provider={provider} t={t} /> : null}
        </>
      ) : null}
      {login.phase === "failed" ? (
        <>
          <p role="alert">{t(LOGIN_FAILURE_KEY[login.reason], { provider: name })}</p>
          <div className="quota-connect-card__actions">
            {login.reason === "entitlement_required" && login.actionUrl !== undefined ? (
              <button type="button" className="quota-button quota-button--primary" onClick={() => openExternal(login.actionUrl!)}>{t("quota.login.entitlement.action")}</button>
            ) : null}
            <button type="button" className={`quota-button${login.reason === "entitlement_required" && login.actionUrl !== undefined ? "" : " quota-button--primary"}`} onClick={retry}>{t("quota.login.retry")}</button>
          </div>
        </>
      ) : null}
      {login.phase === "signed_in" ? <p role="status">{t("quota.login.signedIn")}</p> : null}
    </section>
  );
}

/** 코드 칸의 상태. 거절되면 안내가 서고, 다시 입력하면 사라진다. */
export function useLoginCodeField(api: ClientApiCapability, provider: LoginProvider) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const change = (next: string) => { setValue(next); setInvalid(false); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const code = value.trim();
    if (code === "" || busy) return;
    setBusy(true);
    setInvalid(false);
    void submitLoginCode(api, provider, code).then((result) => {
      setBusy(false);
      if (result === "accepted") setValue("");
      else if (result === "invalid") setInvalid(true);
    });
  };
  return { value, busy, invalid, change, submit };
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
          aria-invalid={field.invalid}
          value={field.value}
          disabled={field.busy}
          onChange={(event) => field.change(event.target.value)}
        />
        <button type="submit" className="quota-button" disabled={field.busy || field.value.trim() === ""}>{t("quota.login.paste.submit")}</button>
      </div>
      {field.invalid ? <p className="quota-budget__error" role="alert">{t("quota.login.paste.invalid")}</p> : null}
    </form>
  );
}

function ProviderCard({
  id,
  mobile,
  provider,
  spotlight,
  now,
  locale,
  t,
  api,
  connect,
  logout,
  saveBudget,
  manualRefreshing = false,
  refreshManual,
}: {
  readonly id: ProviderId;
  readonly mobile: boolean;
  readonly provider: ProviderDto;
  readonly spotlight: boolean;
  readonly now: number;
  readonly locale: ConsoleLocale;
  readonly t: T;
  readonly api: ClientApiCapability;
  readonly connect: (provider: ConnectableProviderId, connected: boolean) => void;
  readonly logout: (provider: LogoutProvider) => void;
  readonly saveBudget: (provider: SpendProvider, usd: string | null) => Promise<boolean>;
  readonly manualRefreshing?: boolean;
  readonly refreshManual?: () => void;
}) {
  const name = providerName(id, mobile);
  const manual = isManualQuotaProvider(id);
  const readable = hasReadableWindows(id, provider);
  const unqueried = isUnqueriedManualProvider(id, provider);
  // 지출 카드의 예산 폼은 머리줄 단추와 본문이 같은 상태를 본다 — 이 카드가 편집 상태를 소유한다.
  const spendProvider: SpendProvider | undefined =
    (provider.status === "ok" || provider.status === "stale") && isSpendProvider(id) && provider.spend !== undefined ? id : undefined;
  const budgetEditor = useBudgetEditor(provider.spend?.budget, (usd) =>
    spendProvider === undefined ? Promise.resolve(false) : saveBudget(spendProvider, usd));
  if (needsConsoleLogin(id, provider.status)) {
    return <LoginCard api={api} provider={id} expired={provider.status === "expired"} spotlight={spotlight} now={now} t={t} logout={logout} disconnect={() => connect("claude", false)} />;
  }
  return (
    <section className={`quota-provider${spotlight ? " quota-provider--spotlight" : ""}`} data-provider={id}>
      <header className="quota-provider__header">
        <span className={`quota-provider__mark quota-provider__mark--${id}`}>{providerGlyph(id)}</span>
        <h3>{name}</h3>
        {manual && provider.fetchedAt !== undefined ? (
          <span className="quota-provider__when">{formatUpdatedAgo(provider.fetchedAt, now, t)}</span>
        ) : null}
        {manual && refreshManual !== undefined ? (
          <button
            type="button"
            className="quota-disconnect"
            disabled={manualRefreshing}
            aria-busy={manualRefreshing || undefined}
            onClick={refreshManual}
          >
            {t(manualRefreshing ? "quota.antigravity.refreshing" : "quota.refresh")}
          </button>
        ) : null}
        {isConnectable(id) ? <button type="button" className="quota-disconnect" onClick={() => connect(id, false)}>{t("quota.disconnect.action")}</button> : null}
        {isLoginProvider(id) && id !== "claude" ? <button type="button" className="quota-disconnect" onClick={() => logout(id)}>{t("quota.login.logout")}</button> : null}
        {/* 로그아웃과 같은 머리줄 자리 — 예산 유무와 관계없이 같은 단추 문구 하나로 연다. */}
        {spendProvider !== undefined && !budgetEditor.editing ? <button type="button" className="quota-disconnect" onClick={budgetEditor.begin}>{t(spendSetLabel(spendProvider))}</button> : null}
        {provider.plan ? <span className="quota-plan" title={provider.plan}>{displayPlanName(id, provider.plan)}</span> : null}
      </header>
      {manual && manualRefreshing && !readable ? (
        <div className="quota-signed-out" role="status">{t("quota.antigravity.loading")}</div>
      ) : unqueried ? (
        <div className="quota-signed-out">{t("quota.antigravity.unqueried")}</div>
      ) : null}
      {provider.status === "signed_out" && signedOutMessageKey(id) !== undefined ? (
        readable
          ? <StatusStrip kind="error">{t(signedOutMessageKey(id)!)}</StatusStrip>
          : <div className="quota-signed-out">{t(signedOutMessageKey(id)!)}</div>
      ) : null}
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
        if (manual && readable && provider.fetchedAt !== undefined) {
          return <StatusStrip kind="error">{t("quota.antigravity.errorCached", { provider: name, t: elapsed(provider.fetchedAt, now) })}</StatusStrip>;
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
      {readable ? provider.windows?.map((window, index) => (
        <Meter key={`${window.id}-${window.label ?? index}`} window={window} cycleDays={provider.cycleDays} now={now} locale={locale} t={t} />
      )) : null}
      {readable ? (() => {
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
      })() : null}
    </section>
  );
}

/**
 * `revalidating`은 `stale=1` 요청이 만료된 캐시를 먼저 받았고 Gateway가 뒤에서 다시 읽는
 * 중이라는 뜻이다 — 공유 DTO가 아니라 이 플러그인 응답에만 있다.
 */
type SummaryResponse = QuotaSummaryDto & { readonly revalidating?: boolean };

/**
 * 사용 한도 요약의 읽기 상태 — 팝업 패널(데스크톱)과 폰의 설정 상세가 같은 원천·같은 폴링·같은 연결 동작을 쓴다.
 * 마운트되어 있는 동안 폴링은 이 훅의 소유자 몫이다(holdQuotaPanel).
 * 마지막으로 그린 요약은 `summary-store`에 남아 재열기 시 즉시 복원되고, 서버 전환 시 동기적으로 비워진다.
 */
export function useQuotaData(api: ClientApiCapability) {
  const sharedSnapshot = useStoreSnapshot(subscribeQuotaSummary, getQuotaSummarySnapshot);
  const antigravityState = useStoreSnapshot(subscribeQuotaSummary, getAntigravityRefreshState);
  const [data, setData] = useState<QuotaSummaryDto | null>(() => sharedSnapshot.data);
  const [checkedAt, setCheckedAt] = useState(() => sharedSnapshot.checkedAt);
  const [requestError, setRequestError] = useState<"quota.error.summary" | "quota.error.migration" | null>(null);
  const [now, setNow] = useState(Date.now());
  const [refreshNonce, setRefreshNonce] = useState(0);
  /** 다음 요청의 강제 범위 — 모두(true), 한 공급자(id), 또는 캐시 허용(false). */
  const forceRef = useRef<boolean | ProviderId>(false);
  const requestGenerationRef = useRef(0);

  const refresh = useCallback((forceRequest: boolean | ProviderId = false) => {
    forceRef.current = forceRequest;
    setRefreshNonce((value) => value + 1);
  }, []);

  const refreshAntigravity = useCallback(() => {
    void refreshAntigravityQuota(api);
  }, [api]);

  /** 설정을 바꾸는 POST — 응답에 실린 요약을 곧바로 그린다(연결·로그아웃). */
  const postForSummary = useCallback((path: string, body: Readonly<Record<string, unknown>>) => {
    const generation = beginRequestGeneration(requestGenerationRef);
    const agyRevision = getAntigravityRevision();
    if (isLatestRequestGeneration(requestGenerationRef, generation)) setRequestError(null);
    api.fetch(`quota/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((response) => response.json() as Promise<SummaryResponse>)
      .then((result) => {
        if (isLatestRequestGeneration(requestGenerationRef, generation)) {
          setData(reconcileSummaryWithAntigravity(result, agyRevision));
          setRequestError(null);
          const adoptedAt = Date.now();
          setNow(adoptedAt);
          setCheckedAt(adoptedAt);
        }
      })
      .catch((error: unknown) => {
        if (isLatestRequestGeneration(requestGenerationRef, generation)) {
          // 호스트 포트는 비정상 응답을 ApiError로 거절한다. core 클래스에 의존하지 않고 공개된 오류 모양만 읽는다.
          const failure = error as { name?: unknown; status?: unknown; body?: { error?: unknown } } | null;
          const migrationPending = failure?.name === "ApiError" && failure.status === 409 && failure.body?.error === "quota_migration_pending";
          setRequestError(migrationPending ? "quota.error.migration" : "quota.error.summary");
        }
      });
  }, [api]);

  const connect = useCallback((provider: ConnectableProviderId, connected: boolean) => {
    postForSummary("connect", { provider, connected });
  }, [postForSummary]);

  const logout = useCallback((provider: LogoutProvider) => {
    resetLogin(provider);
    postForSummary(`${provider}/logout`, {});
  }, [postForSummary]);

  /**
   * 지출 원장의 월 예산 저장·삭제(`usd: null`). 공급자마다 라우트가 하나이고(`quota/<provider>-budget`),
   * 성공하면 Gateway가 저장된 예산이 반영된 요약을 돌려주므로 곧바로 그린다 — 막대가 서고, 지우면
   * 금액만 남는다. 실패는 입력 자리가 말한다.
   */
  const saveBudget = useCallback((provider: SpendProvider, usd: string | null): Promise<boolean> => {
    const generation = beginRequestGeneration(requestGenerationRef);
    const agyRevision = getAntigravityRevision();
    if (isLatestRequestGeneration(requestGenerationRef, generation)) setRequestError(null);
    return api.fetch(`quota/${provider}-budget`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usd }),
    })
      .then((response) => response.json() as Promise<SummaryResponse>)
      .then((result) => {
        if (isLatestRequestGeneration(requestGenerationRef, generation)) {
          setData(reconcileSummaryWithAntigravity(result, agyRevision));
          setRequestError(null);
          const adoptedAt = Date.now();
          setNow(adoptedAt);
          setCheckedAt(adoptedAt);
        }
        return true;
      })
      .catch(() => false);
  }, [api]);

  useEffect(() => {
    const generation = beginRequestGeneration(requestGenerationRef);
    const agyRevision = getAntigravityRevision();
    if (isLatestRequestGeneration(requestGenerationRef, generation)) setRequestError(null);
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
        if (isLatestRequestGeneration(requestGenerationRef, generation)) {
          setData(reconcileSummaryWithAntigravity(result, agyRevision));
          setRequestError(null);
          const adoptedAt = Date.now();
          setNow(adoptedAt);
          if (result.revalidating !== true) setCheckedAt(adoptedAt);
          // 뒤에서 도는 갱신에 일반 요청으로 합류한다 — Gateway가 single-flight로 묶어 upstream을
          // 다시 부르지 않고, 그 갱신이 끝나는 순간 답이 온다.
          if (result.revalidating === true) refresh(false);
        }
      })
      .catch(() => {
        if (isLatestRequestGeneration(requestGenerationRef, generation)) setRequestError("quota.error.summary");
      });
    return () => {
      if (isLatestRequestGeneration(requestGenerationRef, generation)) {
        beginRequestGeneration(requestGenerationRef);
      }
    };
  }, [api, refresh, refreshNonce]);

  useEffect(() => () => {
    beginRequestGeneration(requestGenerationRef);
  }, []);

  // 화면에 선 그대로를 남긴다. 도구모음 요약도 같은 값을 읽는다.
  useEffect(() => {
    if (data === null) return;
    publishQuotaSummary(data, checkedAt);
  }, [data, checkedAt]);

  // 팝업이 서 있는 동안은 폴링이 패널 몫이다 — 도구모음 요약은 그동안 따로 묻지 않는다.
  useEffect(() => holdQuotaPanel(), []);

  // 패널 밖(로그인 단추의 CLI 로그인 찾기·Antigravity 수동 새로고침·서버 전환 초기화)이
  // 공유 요약을 바꾸면 이 화면도 즉시 따라간다.
  const shownRef = useRef({ data, checkedAt });
  shownRef.current = { data, checkedAt };
  useEffect(() => subscribeQuotaSummary(() => {
    const published = getQuotaSummarySnapshot();
    if (published.data === null) {
      if (shownRef.current.data !== null || shownRef.current.checkedAt !== 0) {
        setData(null);
        setCheckedAt(0);
        setRequestError(null);
      }
      return;
    }
    if (published.data === shownRef.current.data) return;
    setData(published.data);
    setCheckedAt(published.checkedAt);
    setNow(Date.now());
  }), []);

  // 로그인이 끝나면 그 공급자만 다시 읽는다. 로그인 직후의 캐시는 아직 미로그인일 수 있다.
  const logins = useStoreSnapshot(subscribeLogins, getLoginStates);
  const signedInKey = LOGIN_PROVIDERS.filter((provider) => logins[provider].phase === "signed_in").join(",");
  useEffect(() => {
    for (const provider of LOGIN_PROVIDERS) {
      if (signedInKey.split(",").includes(provider)) refresh(provider);
    }
  }, [signedInKey, refresh]);
  // 새 요약이 로그인된 상태를 말하면 카드의 완료 표시를 걷는다.
  useEffect(() => {
    for (const provider of LOGIN_PROVIDERS) {
      const status = data?.providers[provider]?.status;
      if (logins[provider].phase === "signed_in" && status !== undefined && !needsConsoleLogin(provider, status)) resetLogin(provider);
    }
  }, [logins, data]);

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
    connect,
    logout,
    saveBudget,
    antigravityRefreshing: antigravityState.inFlight,
    refreshAntigravity,
  };
}

/**
 * 사용 한도 팝업의 내용 — 머리(제목·갱신 시각·범례·새로고침), 공급자 카드(사용자 순서), 바닥의
 * 「사이드바에 표시」 글리프 줄. 열려 있는 동안 폴링은 이 패널 몫이다(holdQuotaPanel).
 * 연결 안 됨 묶음도 같은 순서를 따르되, 묶음은 연결된 카드 아래에 그대로 둔다.
 */
const SPOTLIGHT_DURATION_MS = 900;

export function QuotaPanel({ api, locale, labelId, mobile = false, spotlightProvider = null }: {
  readonly api: ClientApiCapability;
  readonly locale: ConsoleLocale;
  readonly labelId: string;
  readonly mobile?: boolean;
  /** 상단 요약 링 클릭으로 열렸을 때 해당 공급자 구역으로 부드럽게 스크롤하고 은은히 강조한다. */
  readonly spotlightProvider?: ProviderId | null;
}) {
  const t = useMemo(() => getT(locale, mobile), [locale, mobile]);
  const { data, checkedAt, now, requestError, refresh, connect, logout, saveBudget, antigravityRefreshing, refreshAntigravity } = useQuotaData(api);
  const { providerOrder } = useStoreSnapshot(subscribeQuotaToolbarSetting, getQuotaToolbarSetting);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [activeSpotlight, setActiveSpotlight] = useState<ProviderId | null>(null);
  const hasData = data !== null;

  useEffect(() => {
    if (spotlightProvider === null || !hasData) return;
    setActiveSpotlight(spotlightProvider);
    const frame = window.requestAnimationFrame(() => {
      const target = bodyRef.current?.querySelector<HTMLElement>(`[data-provider="${spotlightProvider}"]`);
      if (target) {
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
        target.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
      }
    });
    const timer = window.setTimeout(() => {
      setActiveSpotlight((current) => (current === spotlightProvider ? null : current));
    }, SPOTLIGHT_DURATION_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [spotlightProvider, hasData]);

  const fetchedAt = Math.max(0, ...PROVIDER_ORDER_DEFAULT.map((id) => providerDtoOf(data, id)?.fetchedAt ?? 0));
  const updatedMinutes = Math.max(0, Math.floor((now - fetchedAt) / 60_000));
  const checkedMinutes = Math.max(0, Math.floor((now - checkedAt) / 60_000));
  const providerFor = (id: ProviderId): ProviderDto => providerDtoOf(data, id) ?? (isManualQuotaProvider(id) ? UNQUERIED_MANUAL_PROVIDER : UNREPORTED_PROVIDER);
  const disconnected = (id: ProviderId) => {
    const provider = providerFor(id);
    if (isManualQuotaProvider(id)) {
      return !hasReadableWindows(id, provider) && (provider.status === "signed_out" || provider.status === "expired");
    }
    return ["not_connected", "signed_out", "expired"].includes(provider.status);
  };
  const renderProvider = (id: ProviderId) => (
    <ProviderCard
      key={id}
      id={id}
      mobile={mobile}
      provider={providerFor(id)}
      spotlight={activeSpotlight === id}
      now={now}
      locale={locale}
      t={t}
      api={api}
      connect={connect}
      logout={logout}
      saveBudget={saveBudget}
      {...(isManualQuotaProvider(id) ? { manualRefreshing: antigravityRefreshing, refreshManual: refreshAntigravity } : {})}
    />
  );
  return (
    <div className="quota-root">
      <header className="quota-head">
        <h2 className="quota-head__title" id={labelId}>{t("quota.panel.title")}</h2>
        <span className="quota-head__when">
          {fetchedAt > 0
            ? (updatedMinutes < 1 ? t("quota.updated.now") : t("quota.updated.ago", { m: updatedMinutes }))
            : checkedAt > 0
              ? (checkedMinutes < 1 ? t("quota.checked.now") : t("quota.checked.ago", { m: checkedMinutes }))
              : null}
        </span>
        <BarLegend t={t} />
        <button type="button" className="quota-refresh" onClick={() => refresh(true)}>{t("quota.refresh")}</button>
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
        {data ? providerOrder.filter((id) => !disconnected(id)).map(renderProvider) : null}
        {data && providerOrder.some((id) => disconnected(id)) ? <section className="quota-disconnected" aria-label={t("quota.disconnected")}><h3>{t("quota.disconnected")}</h3>{providerOrder.filter((id) => disconnected(id)).map(renderProvider)}</section> : null}
      </div>
      <footer className="quota-footer">
        <ToolbarProviderPicker t={t} mobile={mobile} />
      </footer>
    </div>
  );
}

/** 포인터가 이웃 글리프의 가운데를 지나면 그 칸으로 옮긴 순서를 돌려준다. 줄이 비거나 어긋나면 그대로 둔다. */
function orderFromPointer(id: ProviderId, clientX: number, row: HTMLElement): readonly ProviderId[] | null {
  const buttons = [...row.querySelectorAll<HTMLButtonElement>("[data-provider]")];
  const ids = buttons.map((button) => button.dataset.provider).filter((value): value is ProviderId => isProviderId(value));
  const from = ids.indexOf(id);
  if (from < 0 || ids.length !== buttons.length) return null;
  let to = from;
  for (let index = 0; index < buttons.length; index += 1) {
    const rect = buttons[index]?.getBoundingClientRect();
    if (rect === undefined) continue;
    const mid = rect.left + rect.width / 2;
    if (index < from && clientX < mid) {
      to = index;
      break;
    }
    if (index > from && clientX > mid) to = index;
  }
  if (to === from) return ids;
  const next = [...ids];
  const [moving] = next.splice(from, 1);
  if (moving === undefined) return ids;
  next.splice(to, 0, moving);
  return next;
}

const DRAG_THRESHOLD_PX = 5;

/**
 * 팝업 바닥의 도구모음 표시 글리프 줄 — 공급자마다 글리프 하나로 요약에 세울지를 고른다.
 * 같은 줄을 끌어 옮기거나(클릭과 구분되는 움직임만), 포커스 뒤 왼쪽·오른쪽 화살표로 순서를 바꾼다.
 * 포인터 캡처는 버튼이 아니라 줄에 둔다. 순서가 바뀌며 버튼이 DOM에서 옮겨져도 드래그가 끊기지 않는다.
 * 모두 끄면 도구모음에는 막대 글리프 하나만 남아 이 팝업을 다시 연다.
 */
function ToolbarProviderPicker({ t, mobile }: { readonly t: T; readonly mobile: boolean }) {
  const { toolbarProviders, providerOrder } = useStoreSnapshot(subscribeQuotaToolbarSetting, getQuotaToolbarSetting);
  const rowRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<{ id: ProviderId; startX: number; pointerId: number; active: boolean } | null>(null);
  const previewRef = useRef<readonly ProviderId[] | null>(null);
  const suppressClickRef = useRef(false);
  const focusProviderRef = useRef<ProviderId | null>(null);
  const [draggingId, setDraggingId] = useState<ProviderId | null>(null);
  const [preview, setPreview] = useState<readonly ProviderId[] | null>(null);
  const displayed = preview ?? providerOrder;

  useEffect(() => {
    const id = focusProviderRef.current;
    if (id === null) return;
    focusProviderRef.current = null;
    rowRef.current?.querySelector<HTMLButtonElement>(`[data-provider="${id}"]`)?.focus();
  }, [providerOrder]);

  const finishDrag = (commit: boolean) => {
    const drag = dragRef.current;
    if (drag === null) return;
    const next = previewRef.current;
    // releasePointerCapture가 lostpointercapture를 동기적으로 부르므로, 먼저 드래그를 비운다.
    dragRef.current = null;
    previewRef.current = null;
    setDraggingId(null);
    setPreview(null);
    if (drag.active) suppressClickRef.current = true;
    const row = rowRef.current;
    if (row?.hasPointerCapture(drag.pointerId) === true) row.releasePointerCapture(drag.pointerId);
    if (!commit || next === null || sameProviderOrder(next, getQuotaToolbarSetting().providerOrder)) return;
    void setQuotaProviderOrder(next);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0) return;
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-provider]") : null;
    if (button === null || !event.currentTarget.contains(button)) return;
    const id = button.dataset.provider;
    if (!isProviderId(id)) return;
    suppressClickRef.current = false;
    dragRef.current = { id, startX: event.clientX, pointerId: event.pointerId, active: false };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    if (!drag.active && Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD_PX) return;
    if (!drag.active) {
      drag.active = true;
      setDraggingId(drag.id);
      // 버튼이 아니라 줄이 캡처를 쥔다. 순서가 바뀌어 버튼이 옮겨져도 캡처가 풀리지 않는다.
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const next = orderFromPointer(drag.id, event.clientX, event.currentTarget);
    if (next === null) return;
    const base = previewRef.current ?? getQuotaToolbarSetting().providerOrder;
    if (sameProviderOrder(next, base)) return;
    previewRef.current = next;
    setPreview(next);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    // 임계값 전의 손떼기는 클릭이다. 버튼의 onClick이 토글한다.
    if (!drag.active) {
      dragRef.current = null;
      return;
    }
    finishDrag(true);
  };

  return (
    <div
      className="quota-footer__row quota-footer__toolbar"
      role="group"
      aria-label={`${t("quota.toolbar.toggle")}. ${t("quota.order.hint")}`}
    >
      <span
        ref={rowRef}
        className={`quota-toolbar-picks${draggingId !== null ? " is-reordering" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(event) => {
          if (dragRef.current?.pointerId !== event.pointerId) return;
          finishDrag(false);
        }}
        onLostPointerCapture={(event) => {
          if (dragRef.current?.pointerId !== event.pointerId) return;
          finishDrag(true);
        }}
      >
        {displayed.map((id) => {
          const shown = toolbarProviders.includes(id);
          const label = t("quota.toolbar.switch", { provider: providerName(id, mobile) });
          return (
            <button
              key={id}
              type="button"
              data-provider={id}
              draggable={false}
              className={`quota-toolbar-pick${draggingId === id ? " is-dragging" : ""}`}
              aria-pressed={shown}
              aria-keyshortcuts="ArrowLeft ArrowRight"
              aria-label={label}
              title={label}
              onDragStart={(event) => event.preventDefault()}
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                toggleQuotaToolbarProvider(id, !shown).catch(() => undefined);
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                const rtl = rowRef.current !== null && getComputedStyle(rowRef.current).direction === "rtl";
                const delta: -1 | 1 = event.key === "ArrowRight" ? (rtl ? -1 : 1) : (rtl ? 1 : -1);
                const before = getQuotaToolbarSetting().providerOrder;
                focusProviderRef.current = id;
                void moveQuotaProvider(id, delta).then(() => {
                  if (sameProviderOrder(getQuotaToolbarSetting().providerOrder, before)) focusProviderRef.current = null;
                });
              }}
            >
              <span className={`quota-provider__mark quota-provider__mark--${id}`} aria-hidden="true">{providerGlyph(id)}</span>
            </button>
          );
        })}
      </span>
    </div>
  );
}
