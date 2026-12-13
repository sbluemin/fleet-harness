import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { useStoreSnapshot } from "@fleet-console/ui/store";
import type { SettingsSectionDescriptor } from "../../settings/shared/types.js";

import { clampPercent, displayPercent } from "./meter.js";
import { providerGlyph } from "./cli-glyphs.js";
import { getQuotaToolbarSetting, subscribeQuotaToolbarSetting } from "./toolbar-setting.js";
import { getT } from "./i18n/index.js";
import { isSpendProvider, SpendRows } from "./spend-section.js";
import type { QuotaWindow } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { CliAuthControls, creditBalanceText, elapsed, expiredMessageKey, formatUpdatedAgo, hasReadableWindows, isUnqueriedHostProvider, LOGIN_BODY_KEY, LOGIN_FAILURE_KEY, loginExpiredBody, NO_SUBSCRIPTION_KEY, providerName, signedOutMessageKey, UNQUERIED_HOST_PROVIDER, UNREPORTED_PROVIDER, displayPlanName, loginPendingKey, isMeasuredWindow, meterSeverity, needsConsoleLogin, useQuotaData, windowLabel, type LogoutProvider } from "./quota-panel.js";
import { cancelLogin, getLoginStates, openExternal, resetLogin, startLogin, subscribeLogins } from "./provider-login.js";
import { isHostQuotaProvider, type ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";
import "./mobile.css";
import { getQuotaApi, getQuotaSummarySnapshot, holdQuotaSummary, providerDtoOf, subscribeQuotaApi, subscribeQuotaSummary } from "./summary-store.js";
import { QUOTA_USAGE_SECTION_ID } from "./section-id.js";
import { summaryLines } from "./toolbar-summary.js";

/**
 * 폰의 「설정 › 사용량」 — 데스크톱에는 이미 도구모음 요약과 팝업이 있어 이 섹션은 폰에서만 선다(`mobile.only`).
 * 같은 원천·같은 판정(useQuotaData·meterSeverity)을 쓰고 그림만 시안 문법이다: 공급자마다 머리 + 묶음 카드(한도 창마다 두 줄 행 + 막대),
 * 연결되지 않은 공급자는 그 묶음에 「연결」 행. 목록 행의 보조 줄은 가장 짧은 창 하나(예: 「5시간 한도 42% 사용」)다.
 */
function UsageBody() {
  const api = useStoreSnapshot(subscribeQuotaApi, getQuotaApi);
  if (api === null) return null;
  return <UsageList api={api} />;
}

function UsageList({ api }: { readonly api: ClientApiCapability }) {
  const locale: ConsoleLocale = document.documentElement.lang === "ko" ? "ko" : "en";
  const t = getT(locale, true);
  const { data, now, requestError, logout, saveBudget, antigravityRefreshing, refreshAntigravity } = useQuotaData(api);
  const { providerOrder } = useStoreSnapshot(subscribeQuotaToolbarSetting, getQuotaToolbarSetting);
  if (requestError && data === null) return <p className="quota-m-note">{t(requestError)}</p>;
  if (data === null) return <p className="quota-m-note" role="status">{t("quota.loading.title")}</p>;
  return (
    <div className="quota-m">
      {requestError ? <p className="quota-m-note" role="alert">{t(requestError)}</p> : null}
      {providerOrder.map((id) => {
        const hostRead = isHostQuotaProvider(id);
        const provider = providerDtoOf(data, id) ?? (hostRead ? UNQUERIED_HOST_PROVIDER : UNREPORTED_PROVIDER);
        const name = providerName(id, true);
        const readable = hasReadableWindows(id, provider);
        const unqueried = isUnqueriedHostProvider(id, provider);
        const login = needsConsoleLogin(id, provider.status);
        const windows = readable ? provider.windows ?? [] : [];
        return (
          <section className="quota-m-provider" key={id} data-provider={id}>
            <h3 className="quota-m-head">
              <span className={`quota-m-mark quota-provider__mark quota-provider__mark--${id}`} aria-hidden="true">{providerGlyph(id)}</span>
              <span className="quota-m-head-name">{name}</span>
              {provider.plan ? <span className="quota-m-plan">{displayPlanName(id, provider.plan)}</span> : null}
              {hostRead && provider.fetchedAt !== undefined ? <small className="quota-m-updated">{formatUpdatedAgo(provider.fetchedAt, now, t)}</small> : null}
            </h3>
            <div className="quota-m-group">
              {id === "claude" || id === "antigravity" ? (
                <CliAuthControls provider={id} api={api} status={provider.status} t={t} now={now} />
              ) : id === "codex" && login ? (
                <LoginRows api={api} expired={provider.status === "expired"} now={now} locale={locale} t={t} logout={logout} />
              ) : null}
              {readable && isSpendProvider(id) && provider.spend !== undefined ? (
                <SpendRows
                  provider={id}
                  spend={provider.spend}
                  {...(provider.block !== undefined ? { block: provider.block } : {})}
                  locale={locale}
                  t={t}
                  saveBudget={(usd) => saveBudget(id, usd)}
                />
              ) : null}
              {windows.map((window, index) => {
                const severity = meterSeverity(window);
                const label = mobileWindowLabel(window, t);
                // 사용률을 모르는 창은 수치 자리에 빈 값(–)만 두고 막대를 그리지 않는다.
                const used = isMeasuredWindow(window) ? window.usedPercent : undefined;
                const reset = window.resetsAt === undefined ? null : t("mobile.usage.reset", { t: countdownText(window.resetsAt - now, locale) });
                return (
                  <div className="quota-m-row" key={`${window.id}-${window.label ?? index}`}>
                    <span className="quota-m-copy">
                      <span className="quota-m-meter-head">
                        <span className="quota-m-meter-label">{label}</span>
                        <span className={`quota-m-meter-pct is-${severity}`} {...(used === undefined ? { "aria-label": t("quota.meter.usedUnknown") } : {})}>
                          {used === undefined ? "–" : t("quota.meter.used", { pct: displayPercent(used) })}
                        </span>
                      </span>
                      {reset ? <small>{reset}</small> : null}
                      {used !== undefined ? (
                        <span className="quota-m-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={displayPercent(clampPercent(used))}>
                          <i className={`is-${severity}`} style={{ width: `${clampPercent(used)}%` }} />
                        </span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
              {readable && provider.creditBalance ? (
                <div className="quota-m-row" data-credit-balance={provider.creditBalance.unlimited ? "unlimited" : "balance"}>
                  <span className="quota-m-copy">
                    {creditBalanceText(provider.creditBalance, locale, t)}
                    {provider.creditBalance.overageLimitReached ? <small>{t("quota.creditBalance.overage")}</small> : null}
                  </span>
                </div>
              ) : null}
              {hostRead && antigravityRefreshing && !readable ? (
                <div className="quota-m-row" role="status">
                  <span className="quota-m-copy">{t("quota.antigravity.loading")}</span>
                </div>
              ) : unqueried ? (
                <div className="quota-m-row">
                  <span className="quota-m-copy">{t("quota.antigravity.unqueried")}</span>
                </div>
              ) : null}
              {hostRead && readable && provider.status === "error" && provider.fetchedAt !== undefined ? (
                <div className="quota-m-row">
                  <span className="quota-m-copy">{t("quota.antigravity.errorCached", { provider: name, t: elapsed(provider.fetchedAt, now) })}</span>
                </div>
              ) : hostRead && readable && provider.status === "stale" ? (
                <div className="quota-m-row">
                  <span className="quota-m-copy">{t("quota.stale", { provider: name, t: elapsed(provider.fetchedAt, now) })}</span>
                </div>
              ) : !readable && !login && !unqueried && !(hostRead && antigravityRefreshing) ? (
                <div className="quota-m-row">
                  <span className="quota-m-copy">{statusLine(id, provider.status, t)}</span>
                </div>
              ) : null}
              {hostRead ? (
                <button
                  type="button"
                  className="quota-m-row quota-m-action"
                  disabled={antigravityRefreshing}
                  aria-busy={antigravityRefreshing || undefined}
                  onClick={refreshAntigravity}
                >
                  <span className="quota-m-copy">
                    {t(antigravityRefreshing ? "quota.antigravity.refreshing" : "quota.refresh")}
                  </span>
                  <ChevronGlyph direction="right" className="quota-m-caret" />
                </button>
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/**
 * Codex는 폰에서 승인 페이지를 열고 Console에서 승인을 확인한다.
 */
function LoginRows({ api, expired, now, locale, t, logout }: {
  readonly api: ClientApiCapability;
  readonly expired: boolean;
  readonly now: number;
  readonly locale: ConsoleLocale;
  readonly t: ReturnType<typeof getT>;
  readonly logout: (provider: LogoutProvider) => void;
}) {
  const provider = "codex";
  const login = useStoreSnapshot(subscribeLogins, getLoginStates)[provider];
  switch (login.phase) {
    case "idle":
      return (
        <>
          <button type="button" className="quota-m-row quota-m-action" onClick={() => void startLogin(api, provider)}>
            <span className="quota-m-copy">
              {t(expired ? "quota.login.action.again" : "quota.login.action")}
              <small>{expired ? loginExpiredBody(provider, t) : t(LOGIN_BODY_KEY[provider])}</small>
            </span>
            <ChevronGlyph direction="right" className="quota-m-caret" />
          </button>
          {expired ? (
            <button type="button" className="quota-m-row quota-m-action" onClick={() => logout(provider)}>
              <span className="quota-m-copy">{t("quota.login.logout")}</span>
              <ChevronGlyph direction="right" className="quota-m-caret" />
            </button>
          ) : null}
        </>
      );
    case "starting":
      return <div className="quota-m-row" role="status"><span className="quota-m-copy">{t("quota.login.starting")}</span></div>;
    case "pending":
      return (
        <>
          <div className="quota-m-row">
            <span className="quota-m-copy">
              {login.userCode !== "" ? <span className="quota-m-code">{login.userCode}</span> : null}
              <small role="status">{t("quota.login.pending.wait", { t: countdownText(login.expiresAt - now, locale) })}</small>
            </span>
          </div>
          <button type="button" className="quota-m-row quota-m-action" onClick={() => openExternal(login.url)}>
            <span className="quota-m-copy">{t("quota.login.open")}<small>{t(loginPendingKey(login))}</small></span>
            <ChevronGlyph direction="right" className="quota-m-caret" />
          </button>
          <button type="button" className="quota-m-row quota-m-action" onClick={() => cancelLogin(api, provider)}>
            <span className="quota-m-copy">{t("quota.login.cancel")}</span>
            <ChevronGlyph direction="right" className="quota-m-caret" />
          </button>
        </>
      );
    case "failed":
      return (
        <>
          <div className="quota-m-row" role="alert"><span className="quota-m-copy">{t(LOGIN_FAILURE_KEY[login.reason])}</span></div>
          <button type="button" className="quota-m-row quota-m-action" onClick={() => { resetLogin(provider); void startLogin(api, provider); }}>
            <span className="quota-m-copy">{t("quota.login.retry")}</span>
            <ChevronGlyph direction="right" className="quota-m-caret" />
          </button>
        </>
      );
    case "signed_in":
      return <div className="quota-m-row" role="status"><span className="quota-m-copy">{t("quota.login.signedIn")}</span></div>;
  }
}

/** 시안의 창 이름 — 이름이 없는 세션·주간 창은 「5시간 한도」·「주간 한도」로 부른다(공급자가 이름을 준 창은 그대로). */
function mobileWindowLabel(window: QuotaWindow, t: ReturnType<typeof getT>): string {
  if (window.label === undefined && window.id === "session") return t("mobile.usage.session");
  if (window.label === undefined && window.id === "weekly") return t("mobile.usage.weekly");
  return windowLabel(window, t);
}

/** 「2시간 13분」·「2일 23시간」 — 가장 큰 두 단위. */
function countdownText(ms: number, locale: ConsoleLocale): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (locale === "ko") return days > 0 ? `${days}일 ${hours}시간` : hours > 0 ? `${hours}시간 ${minutes}분` : `${minutes}분`;
  return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

/** 읽을 수 있는 한도가 없는 공급자의 한 줄 — 팝업과 같은 문구 키를 쓴다. */
function statusLine(id: ProviderId, status: string, t: ReturnType<typeof getT>): string {
  if (status === "signed_out") {
    const key = signedOutMessageKey(id);
    if (key !== undefined) return t(key);
  }
  if (status === "no_subscription") return t(NO_SUBSCRIPTION_KEY[id]);
  if (status === "expired") {
    const key = expiredMessageKey(id);
    if (key !== undefined) return t(key);
  }
  return t("quota.error", { provider: providerName(id, true) });
}

function summary(locale: ConsoleLocale): string | null {
  const data = getQuotaSummarySnapshot().data;
  if (data === null) return null;
  const t = getT(locale, true);
  for (const id of getQuotaToolbarSetting().providerOrder) {
    const provider = providerDtoOf(data, id);
    if (!hasReadableWindows(id, provider)) continue;
    const line = summaryLines(provider?.windows ?? [])[0];
    if (line !== undefined) return `${mobileWindowLabel(line, t)} ${t("quota.meter.used", { pct: displayPercent(line.usedPercent) })}`;
  }
  return null;
}

/** 목록이 서 있는 동안 요약 폴링을 쥔다 — 값이 읽혀야 보조 줄이 선다. */
function subscribe(listener: () => void): () => void {
  const release = holdQuotaSummary();
  const off = subscribeQuotaSummary(listener);
  const offOrder = subscribeQuotaToolbarSetting(listener);
  return () => { off(); offOrder(); release(); };
}

export const quotaSettingsSection: SettingsSectionDescriptor = {
  id: QUOTA_USAGE_SECTION_ID,
  // 시안·명세의 행·상세 제목은 「사용량」이다(데스크톱 팝업의 「사용 한도」와 다른 자리).
  title: (locale) => getT(locale, true)("mobile.usage.title"),
  group: "work",
  render: () => <UsageBody />,
  // 폰의 「플러그인」 화면에도 한 행으로 선다(S-46 「사용량 / 구독 한도 요약」) — 누르면 설정 › 사용량.
  mobile: {
    only: true, group: "use", order: -1, summary, subscribe,
    pluginRow: {
      icon: <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 4v16h16" /><path d="M8 15l3-4 3 2 5-6" /></svg>,
      subtitle: (locale) => getT(locale, true)("mobile.usage.subtitle"),
    },
  },
};
