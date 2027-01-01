import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import type { CodexAccountsDto, QuotaSummaryDto, QuotaWindow } from "@fleet-console/protocol/features/models/shared/quota";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import type { getT, QuotaMessageKey } from "./i18n/index.js";
import { startLogin } from "./provider-login.js";
import { getAntigravityRevision, publishQuotaSummary, reconcileSummaryWithAntigravity, refreshAccountSummary, requestQuota } from "./summary-store.js";
import { clampPercent, displayPercent, isFinitePercent, localPercentSeverity } from "./meter.js";
import "./codex-accounts.css";

type T = ReturnType<typeof getT>;
type Row = CodexAccountsDto["rows"][number];

export function accountLabels(row: Row, t: T, rows: readonly Row[]) {
  const label = row.email ?? t("quota.accounts.account", { tag: row.shortTag });
  // 이메일·업무 공간 이름은 같을 수도 있다. 두 화면에서 같은 구분값을 쓴다.
  const ambiguous = rows.some((other) => other.id !== row.id && other.email?.toLowerCase() === row.email?.toLowerCase() && (!row.workspace || !other.workspace || other.workspace === row.workspace));
  const identity = [label, row.workspace, row.email && ambiguous ? row.shortTag : null].filter(Boolean);
  const meta = identity.slice(1).join(" · ");
  return { name: identity.join(" · "), label, meta, detail: [...identity.slice(1), row.quota.plan].filter(Boolean).join(" · ") };
}

export function CurrentAccount({ accounts, t }: { accounts: CodexAccountsDto; t: T }) {
  const selected = accounts.rows.find((row) => row.id === accounts.selectedId);
  if (!selected) return accounts.rows.length ? <span className="quota-account-current">{t("quota.accounts.none")}</span> : null;
  const name = accountLabels(selected, t, accounts.rows).name;
  return <span className="quota-account-current">
    <bdi title={name}>{name}</bdi>
    {accounts.rows.length > 1 ? <small>✓ {t("quota.accounts.using")}</small> : null}
  </span>;
}

export function AccountIdentity({ label, detail, primary }: {
  readonly label: string;
  readonly detail: string;
  readonly primary: boolean;
}) {
  return (
    <span className="quota-account-identity">
      <span className="quota-account-symbol" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
          {primary ? <><circle cx="10" cy="6" r="3.2"/><path d="M3 17a7 6 0 0 1 14 0"/></>
            : <><rect x="2" y="6" width="16" height="11" rx="2"/><path d="M7 6V3h6v3M2 10q8 4 16 0M10 10v4"/></>}
        </svg>
      </span>
      <span className="quota-account-label"><bdi>{label}</bdi>{detail && <small><bdi>{detail}</bdi></small>}</span>
    </span>
  );
}

/** 본문의 overflow 밖에 그리되 스크롤로 선택 단추가 가려지면 말풍선도 거둔다. */
function ChoiceTip({ anchor, text, id }: { anchor: HTMLButtonElement; text: string; id: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    const win = anchor.ownerDocument.defaultView;
    if (!tip || !win) return;
    const place = () => {
      const area = getConsoleAreaRect(win);
      const origin = getFixedOrigin(tip);
      const rect = anchor.getBoundingClientRect();
      const bounds = anchor.closest(".quota-body, .models-stage-scroll")?.getBoundingClientRect();
      const edge = 8;
      tip.style.maxWidth = `${Math.max(0, area.width - edge * 2)}px`;
      const { width, height } = tip.getBoundingClientRect();
      const left = Math.max(area.left + edge, Math.min(rect.right, area.left + area.width - edge) - width);
      const above = rect.top - height - edge;
      const top = above >= area.top + edge ? above : Math.min(rect.bottom + edge, area.top + area.height - height - edge);
      tip.style.left = `${left - origin.x}px`;
      tip.style.top = `${Math.max(area.top + edge, top) - origin.y}px`;
      tip.style.visibility = !rect.height || (bounds && (rect.bottom <= bounds.top || rect.top >= bounds.bottom)) ? "hidden" : "visible";
    };
    place();
    const resize = subscribeConsoleAreaResize(place);
    win.addEventListener("scroll", place, true);
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    observer.observe(tip);
    return () => {
      observer.disconnect();
      resize();
      win.removeEventListener("scroll", place, true);
    };
  }, [anchor]);
  return <PopupPortal open mode="passive"><span ref={ref} id={id} role="tooltip" className="quota-account-tip">{text}</span></PopupPortal>;
}

export function AccountUsagePreview({ windows, t }: { readonly windows: readonly QuotaWindow[]; readonly t: T }) {
  if (windows.length === 0) return <span className="quota-account-preview" aria-hidden="true" />;
  return <span className="quota-account-preview">{windows.map((window, index) => {
    const value = window.usedPercent;
    const pct = isFinitePercent(value) ? clampPercent(value) : undefined;
    const label = window.label ?? t(window.id === "session" ? "quota.meter.session" : window.id === "cycle" ? "quota.meter.cycle" : "quota.meter.weekly");
    const severity = pct === undefined ? undefined
      : window.risk?.pressure === "critical" ? "critical"
      : window.risk?.pressure === "elevated" ? "warning"
      : window.risk?.pressure === "ok" ? undefined
      : localPercentSeverity(pct);
    return <span key={`${window.id}-${window.scope ?? window.label ?? index}`} data-severity={severity}>
      <span className="quota-account-preview-label" title={label}>{label}</span>
      <b>{pct === undefined ? "–" : `${displayPercent(pct)}%`}</b>
      <span className="quota-account-track" aria-hidden="true">{pct !== undefined && <span style={{ width: `${pct}%` }} />}</span>
    </span>;
  })}</span>;
}

function UsagePreview({ row, t, compact = false }: { readonly row: Row; readonly t: T; readonly compact?: boolean }) {
  return <span className="quota-account-preview">{(["session", "weekly"] as const).map((id) => {
    const window = row.quota.windows?.find((w) => w.id === id && !w.scope);
    const value = window?.usedPercent;
    const pct = isFinitePercent(value) ? clampPercent(value) : undefined;
    const severity = pct === undefined ? undefined
      : window?.risk?.pressure === "critical" ? "critical"
      : window?.risk?.pressure === "elevated" ? "warning"
      : window?.risk?.pressure === "ok" ? undefined
      : localPercentSeverity(pct);
    return <span key={id} data-severity={severity}>
      {t(id === "session" ? (compact ? "quota.meter.sessionShort" : "quota.meter.session") : "quota.meter.weekly")}
      <b>{pct === undefined ? "–" : `${displayPercent(pct)}%`}</b>
      {!compact && <span className="quota-account-track" aria-hidden="true">{pct !== undefined && <span style={{ width: `${pct}%` }} />}</span>}
    </span>;
  })}</span>;
}

export type AccountProvider = "claude" | "codex";

export function providerAccounts(data: QuotaSummaryDto | null, provider: string | null) {
  return provider === "claude" ? data?.claudeAccounts : provider === "codex" ? data?.codexAccounts : undefined;
}

export function needsAccountLogin(provider: string, row: Row) {
  const status = row.quota.status;
  return status === "expired" || status === "signed_out" || (provider === "codex" && status === "not_connected");
}

interface Props {
  readonly provider: AccountProvider;
  readonly accounts: CodexAccountsDto;
  readonly t: T;
  readonly signingIn?: boolean;
  readonly spotlightAccount?: string | null;
  readonly onOpenProviderModels?: () => void;
  /** 쿼터 창은 기존 미터와 리셋·크레딧 표시를 그대로 쓴다. */
  readonly meters?: (row: Row) => ReactNode;
}

/** 계정 선택·로그아웃 요청 하나. 데스크톱 목록과 폰의 사용량 화면이 같은 요청과 오류 처리를 쓴다. */
export function useAccountActions(provider: AccountProvider, locked = false) {
  const machine = useMachine();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ readonly id: string; readonly message: QuotaMessageKey } | null>(null);
  const disabled = busy || locked;
  async function mutate(action: "select" | "logout", id: string) {
    if (disabled) return;
    const revision = getAntigravityRevision(machine);
    setBusy(true);
    setFailure(null);
    try {
      const response = await requestQuota(machine, `${provider}/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }),
      });
      if (!response.ok) throw { body: await response.json() };
      const data = await response.json() as QuotaSummaryDto & { readonly revalidating?: boolean };
      if (!providerAccounts(data, provider) || !data.providers?.[provider]) throw new Error("invalid_summary");
      publishQuotaSummary(machine, reconcileSummaryWithAntigravity(machine, data, revision), Date.now());
      if (data.revalidating) void refreshAccountSummary(machine, false);
    } catch (cause) {
      const code = (cause as { body?: { error?: string } } | null)?.body?.error;
      setFailure({ id, message: code === "account_conflict" || code === "account_not_found" ? "quota.accounts.changed" : "quota.accounts.failed" });
      void refreshAccountSummary(machine);
    } finally {
      setBusy(false);
    }
  }
  return { disabled, failure, mutate };
}

export function ProviderAccounts({ provider, accounts, t, signingIn, meters, spotlightAccount, onOpenProviderModels }: Props) {
  const machine = useMachine();
  const tipId = useId();
  const [tip, setTip] = useState<{ id: string; anchor: HTMLButtonElement } | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; revision: number } | null>(null);
  const { disabled, failure, mutate: request } = useAccountActions(provider, signingIn);
  function mutate(action: "select" | "logout", id: string) {
    if (disabled) return;
    setConfirm(null);
    void request(action, id);
  }
  return (
    <div className="quota-accounts" data-layout={meters ? "quota" : "models"}>
      {accounts.rows.map((row) => {
        const selected = row.id === accounts.selectedId;
        const { label, detail, name: identity } = accountLabels(row, t, accounts.rows);
        const name = [identity, row.quota.plan].filter(Boolean).join(" · ");
        const signIn = needsAccountLogin(provider, row);
        const atLimit = row.quota.windows?.some((w) => !w.scope && (w.usedPercent ?? 0) >= 100);
        const reauth = signIn && <button type="button" className={meters ? "quota-account-choice" : "quota-account-link"}
          disabled={disabled} onClick={onOpenProviderModels ?? (() => void startLogin(machine, provider, { mode: "reauth", id: row.id }))}>
          {t("quota.login.action.again")}
        </button>;
        const status = row.refreshing ? t("quota.accounts.loading") : signIn ? null
          : row.quota.status === "no_subscription" ? t("quota.noSubscription")
          // 계정이 있는데 not_connected인 Claude는 자동 조회를 하지 않는 이전 Console이다.
          : row.quota.status === "error" || row.quota.status === "not_connected" ? t("quota.error", { provider: provider === "codex" ? "Codex" : "Claude" })
          : atLimit ? t("quota.accounts.limit") : null;
        const choice = selected ? t("quota.accounts.using") : t("quota.accounts.select");
        const selectable = !disabled && !selected && !signIn;
        const showTip = selectable && tip?.id === row.id;
        return <div key={row.id} className="quota-account" data-spotlight={spotlightAccount === row.id || undefined}>
          <div className="quota-account-row">
            {meters ? <bdi className="quota-account-summary" title={name}>{identity}</bdi>
              : <AccountIdentity label={label} detail={detail} primary={row.primary} />}
            {!meters && <UsagePreview row={row} t={t} />}
            {!meters && <div className="quota-account-actions">
              {reauth}
              <button type="button" className="quota-account-link" aria-label={`${name} · ${t("quota.accounts.disconnect")}`} disabled={disabled} onClick={() => setConfirm({ id: row.id, revision: accounts.revision })}>{t("quota.accounts.disconnect")}</button>
            </div>}
            {meters && signIn ? reauth : accounts.rows.length === 1 && selected && !signIn ? null : <button type="button" className="quota-account-choice" disabled={!selectable}
              aria-label={`${name} · ${choice}`} aria-pressed={selected} aria-describedby={showTip ? tipId : undefined}
              onPointerEnter={(event) => {
                if (selectable && event.pointerType !== "touch") setTip({ id: row.id, anchor: event.currentTarget });
              }}
              onPointerLeave={() => setTip(null)}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) setTip({ id: row.id, anchor: event.currentTarget });
              }}
              onBlur={() => setTip(null)}
              onClick={() => { setTip(null); mutate("select", row.id); }}>
              {selected && <span aria-hidden="true">✓ </span>}{choice}
            </button>}
          </div>
          {showTip && <ChoiceTip id={tipId} anchor={tip.anchor} text={t("quota.accounts.scope")} />}
          {meters && (row.quota.status === "ok" || row.quota.status === "stale") && (
            selected ? <UsagePreview row={row} t={t} compact /> : (
              <details className="quota-account-details">
                <summary title={t("quota.accounts.details")}><UsagePreview row={row} t={t} compact /></summary>
                {meters(row)}
              </details>
            )
          )}
          {status && <p className="quota-account-notice">{status}</p>}
          {!meters && confirm?.id === row.id && confirm.revision === accounts.revision && <div className="quota-account-confirm">
            <span>{t("quota.accounts.confirm", { name })} {selected && t("quota.accounts.unselect")}</span>
            <button type="button" className="quota-account-link" onClick={() => setConfirm(null)}>{t("quota.login.cancel")}</button>
            <button type="button" className="quota-account-choice" disabled={disabled} onClick={() => mutate("logout", row.id)}>{t("quota.accounts.disconnect")}</button>
          </div>}
        </div>;
      })}
      {failure && <p className="quota-account-error" role="alert">{t(failure.message)}</p>}
      {accounts.rows.length > 0 && accounts.selectedId === null && <p className="quota-account-notice" role="status">{t("quota.accounts.none")}</p>}
    </div>
  );
}
