import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import type { CodexAccountsDto, QuotaSummaryDto, QuotaWindow } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { getT, QuotaMessageKey } from "./i18n/index.js";
import { startLogin } from "./provider-login.js";
import { getAntigravityRevision, publishQuotaSummary, quotaServerGeneration, reconcileSummaryWithAntigravity, refreshAccountSummary } from "./summary-store.js";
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
    <small>✓ {t("quota.accounts.using")}</small>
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

interface Props {
  readonly accounts: CodexAccountsDto;
  readonly api: ClientApiCapability;
  readonly t: T;
  readonly signingIn?: boolean;
  readonly spotlightAccount?: string | null;
  /** 쿼터 창은 기존 미터와 리셋·크레딧 표시를 그대로 쓴다. */
  readonly meters?: (row: Row) => ReactNode;
}

export function CodexAccounts({ accounts, api, t, signingIn, meters, spotlightAccount }: Props) {
  const tipId = useId();
  const [tip, setTip] = useState<{ id: string; anchor: HTMLButtonElement } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; revision: number } | null>(null);
  const [found, setFound] = useState(false);
  const [error, setError] = useState<QuotaMessageKey | null>(null);
  const primary = accounts.rows.find((row) => row.primary);
  const disabled = busy || signingIn;
  async function mutate(action: "select" | "logout" | "discover-local", id?: string) {
    if (disabled) return;
    const server = quotaServerGeneration();
    const revision = getAntigravityRevision();
    setBusy(true);
    setError(null);
    setFound(false);
    setConfirm(null);
    try {
      const response = await api.fetch(`quota/codex/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(id ? { id } : {}),
      });
      if (!response.ok) throw { body: await response.json() };
      const data = await response.json() as QuotaSummaryDto & { readonly revalidating?: boolean };
      if (server !== quotaServerGeneration()) return;
      if (!data.codexAccounts || !data.providers?.codex) throw new Error("invalid_summary");
      publishQuotaSummary(reconcileSummaryWithAntigravity(data, revision), Date.now());
      setFound(action === "discover-local" && data.codexAccounts.rows.some((row) => row.primary));
      if (data.revalidating) void refreshAccountSummary(api, false);
    } catch (failure) {
      if (server !== quotaServerGeneration()) return;
      const code = (failure as { body?: { error?: string } } | null)?.body?.error;
      setError(code === "duplicate_account" ? "quota.accounts.duplicate" : code === "local_not_found" ? "quota.accounts.missing"
        : code === "account_conflict" && action === "discover-local" ? "quota.accounts.disconnectFirst"
        : code === "account_conflict" || code === "account_not_found" ? "quota.accounts.changed" : "quota.accounts.failed");
      void refreshAccountSummary(api);
    } finally {
      if (server === quotaServerGeneration()) setBusy(false);
    }
  }
  const findLocal = <button type="button" className="quota-account-link" disabled={disabled} onClick={() => void mutate("discover-local")}>{t("quota.accounts.find")}</button>;
  return (
    <div className="quota-accounts" data-layout={meters ? "quota" : "models"}>
      {!meters && !primary && <div className="quota-account-empty">
        <strong>{t("quota.accounts.primary")}</strong>{findLocal}
        {accounts.rows.length > 0 && <button type="button" className="quota-account-choice" disabled={disabled} onClick={() => void startLogin(api, "codex", { mode: "primary" })}>{t("quota.accounts.signIn")}</button>}
      </div>}
      {accounts.rows.map((row) => {
        const selected = row.id === accounts.selectedId;
        const { label, detail, name: identity } = accountLabels(row, t, accounts.rows);
        const name = [identity, row.quota.plan].filter(Boolean).join(" · ");
        const signIn = ["expired", "signed_out", "not_connected"].includes(row.quota.status);
        const atLimit = row.quota.windows?.some((w) => !w.scope && (w.usedPercent ?? 0) >= 100);
        const status = row.refreshing ? t("quota.accounts.loading") : signIn ? t("quota.login.action.again")
          : row.quota.status === "no_subscription" ? t("quota.noSubscription")
          : row.quota.status === "error" ? t("quota.error", { provider: "Codex" })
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
              {row.primary && findLocal}
              {signIn && <button type="button" className="quota-account-link" disabled={disabled} onClick={() => void startLogin(api, "codex", { mode: "reauth", id: row.id })}>{t("quota.login.action.again")}</button>}
              <button type="button" className="quota-account-link" aria-label={`${name} · ${t("quota.accounts.disconnect")}`} disabled={disabled} onClick={() => setConfirm({ id: row.id, revision: accounts.revision })}>{t("quota.accounts.disconnect")}</button>
            </div>}
            <button type="button" className="quota-account-choice" disabled={!selectable}
              aria-label={`${name} · ${choice}`} aria-pressed={selected} aria-describedby={showTip ? tipId : undefined}
              onPointerEnter={(event) => {
                if (selectable && event.pointerType !== "touch") setTip({ id: row.id, anchor: event.currentTarget });
              }}
              onPointerLeave={() => setTip(null)}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) setTip({ id: row.id, anchor: event.currentTarget });
              }}
              onBlur={() => setTip(null)}
              onClick={() => { setTip(null); void mutate("select", row.id); }}>
              {selected && <span aria-hidden="true">✓ </span>}{choice}
            </button>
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
            <button type="button" className="quota-account-choice" disabled={disabled} onClick={() => void mutate("logout", row.id)}>{t("quota.accounts.disconnect")}</button>
          </div>}
        </div>;
      })}
      {found && primary && <p className="quota-account-notice" role="status">{t("quota.accounts.found")}</p>}
      {error && <p className="quota-account-error" role="alert">{t(error)}</p>}
      {accounts.rows.length > 0 && accounts.selectedId === null && <p className="quota-account-notice" role="status">{t("quota.accounts.none")}</p>}
    </div>
  );
}
