import { useState, type ReactNode } from "react";
import type { CodexAccountsDto, QuotaSummaryDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { getT, QuotaMessageKey } from "./i18n/index.js";
import { startLogin } from "./provider-login.js";
import { getAntigravityRevision, publishQuotaSummary, quotaServerGeneration, reconcileSummaryWithAntigravity, refreshAccountSummary } from "./summary-store.js";
import { clampPercent, localPercentSeverity } from "./meter.js";
import "./codex-accounts.css";

type T = ReturnType<typeof getT>;
type Row = CodexAccountsDto["rows"][number];

function labels(row: Row, t: T, rows: readonly Row[], current = false) {
  const label = row.email ?? t("quota.accounts.account", { tag: row.shortTag });
  // 이메일·업무 공간 이름은 같을 수도 있다. 두 화면에서 같은 구분값을 쓴다.
  const ambiguous = !row.workspace || rows.some((other) => other.id !== row.id && other.email === row.email && other.workspace === row.workspace);
  const detail = [current ? "ChatGPT" : null, row.workspace, row.email && ambiguous ? row.shortTag : null,
    current ? t("quota.accounts.using") : row.quota.plan].filter(Boolean).join(" · ");
  return { label, detail };
}

export function AccountIdentity({ row, rows, t, current }: {
  readonly row: Row;
  readonly rows: readonly Row[];
  readonly t: T;
  readonly current?: boolean;
}) {
  const { label, detail } = labels(row, t, rows, current);
  return (
    <span className="quota-account-identity">
      <span className="quota-account-symbol" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
          {row.primary ? <><circle cx="10" cy="6" r="3.2"/><path d="M3 17a7 6 0 0 1 14 0"/></>
            : <><rect x="2" y="6" width="16" height="11" rx="2"/><path d="M7 6V3h6v3M2 10q8 4 16 0M10 10v4"/></>}
        </svg>
      </span>
      <span className="quota-account-label"><bdi>{label}</bdi>{detail && <small><bdi>{detail}</bdi></small>}</span>
    </span>
  );
}

function UsagePreview({ row, t }: { readonly row: Row; readonly t: T }) {
  return <div className="quota-account-preview">{(["session", "weekly"] as const).map((id) => {
    const value = row.quota.windows?.find((w) => w.id === id && !w.scope)?.usedPercent;
    const pct = value === undefined ? undefined : clampPercent(value);
    return <span key={id} data-severity={pct === undefined ? undefined : localPercentSeverity(pct)}>
      {t(id === "session" ? "quota.meter.session" : "quota.meter.weekly")}
      <b>{pct === undefined ? "–" : `${Math.round(pct)}%`}</b>
      <span className="quota-account-track" aria-hidden="true">{pct !== undefined && <span style={{ width: `${pct}%` }} />}</span>
    </span>;
  })}</div>;
}

interface Props {
  readonly accounts: CodexAccountsDto;
  readonly api: ClientApiCapability;
  readonly t: T;
  readonly signingIn?: boolean;
  /** 쿼터 창은 기존 미터와 리셋·크레딧 표시를 그대로 쓴다. */
  readonly meters?: (row: Row) => ReactNode;
}

export function CodexAccounts({ accounts, api, t, signingIn, meters }: Props) {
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
      {!meters && accounts.rows.length > 0 && <p className="quota-account-notice">{t("quota.accounts.scope")}</p>}
      {!meters && !primary && <div className="quota-account-empty">
        <strong>{t("quota.accounts.primary")}</strong>{findLocal}
        {accounts.rows.length > 0 && <button type="button" className="quota-account-choice" disabled={disabled} onClick={() => void startLogin(api, "codex", { mode: "primary" })}>{t("quota.accounts.signIn")}</button>}
      </div>}
      {accounts.rows.map((row) => {
        const selected = row.id === accounts.selectedId;
        const { label, detail } = labels(row, t, accounts.rows);
        const name = [label, detail].filter(Boolean).join(" · ");
        const signIn = ["expired", "signed_out", "not_connected"].includes(row.quota.status);
        const atLimit = row.quota.windows?.some((w) => !w.scope && (w.usedPercent ?? 0) >= 100);
        const status = row.refreshing ? t("quota.accounts.loading") : signIn ? t("quota.login.action.again")
          : row.quota.status === "no_subscription" ? t("quota.noSubscription")
          : row.quota.status === "error" ? t("quota.error", { provider: "Codex" })
          : atLimit ? t("quota.accounts.limit") : null;
        const choice = selected ? t("quota.accounts.using") : t("quota.accounts.select");
        return <div key={row.id} className="quota-account" data-selected={selected}>
          <div className="quota-account-row">
            <AccountIdentity row={row} rows={accounts.rows} t={t} />
            {!meters && <UsagePreview row={row} t={t} />}
            {!meters && <div className="quota-account-actions">
              {row.primary && findLocal}
              {signIn && <button type="button" className="quota-account-link" disabled={disabled} onClick={() => void startLogin(api, "codex", { mode: "reauth", id: row.id })}>{t("quota.login.action.again")}</button>}
              <button type="button" className="quota-account-link" aria-label={`${name} · ${t("quota.accounts.disconnect")}`} disabled={disabled} onClick={() => setConfirm({ id: row.id, revision: accounts.revision })}>{t("quota.accounts.disconnect")}</button>
            </div>}
            <button type="button" className="quota-account-choice" disabled={disabled || selected || signIn} aria-label={`${name} · ${choice}`} aria-pressed={selected} onClick={() => void mutate("select", row.id)}>
              {selected && <span aria-hidden="true">✓ </span>}{choice}
            </button>
          </div>
          {status && <p className="quota-account-notice">{status}</p>}
          {meters?.(row)}
          {!meters && confirm?.id === row.id && confirm.revision === accounts.revision && <div className="quota-account-confirm">
            <span>{t("quota.accounts.confirm", { name })} {selected && t("quota.accounts.unselect")}</span>
            <button type="button" className="quota-account-link" onClick={() => setConfirm(null)}>{t("quota.login.cancel")}</button>
            <button type="button" className="quota-account-choice" disabled={disabled} onClick={() => void mutate("logout", row.id)}>{t("quota.accounts.disconnect")}</button>
          </div>}
        </div>;
      })}
      {found && primary && <p className="quota-account-notice" role="status">{t("quota.accounts.found")}</p>}
      {error && <p className="quota-account-error" role="alert">{t(error)}</p>}
      {accounts.rows.length > 0 && (meters || accounts.selectedId === null) && <p className="quota-account-notice" role="status">{t(accounts.selectedId === null ? "quota.accounts.none" : "quota.accounts.next")}</p>}
    </div>
  );
}
