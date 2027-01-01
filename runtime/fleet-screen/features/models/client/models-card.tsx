import * as React from "react";

import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { getT, useTerminalLocale } from "../../execution/client/agent/i18n/index.js";
import { getT as getQuotaT } from "../../quota/client/i18n/index.js";
import { ProviderAccounts, providerAccounts, CurrentAccount } from "../../quota/client/codex-accounts.js";
import type { CodexAccountsDto, ProviderDto } from "@fleet-console/protocol/features/models/shared/quota";
import { startLogin, useLoginStates } from "../../quota/client/provider-login.js";
import { CliAuthControls, LOGIN_BODY_KEY, loginExpiredBody, LoginProgress, useQuotaData } from "../../quota/client/quota-panel.js";
import { holdQuotaSummary, providerDtoOf, useQuotaSummary } from "../../quota/client/summary-store.js";
import { SettingsGroup } from "../../settings/client/preferences-context.js";
import {
  loadSystemPromptSettings,
  useSystemPromptSettingsStore,
  type ModelCatalogProvider,
} from "../../settings/client/execution-settings.js";
import { loadModelAuth, signInModel, signOutModel, useModelAuthStore, type ModelAuthProviderState } from "./model-auth.js";
import { launchProviderGlyph, type LaunchProviderGlyphId } from "./components/launch-provider-glyphs.js";
import { getModelsT, readableError } from "./i18n.js";
import { compareModelProviders } from "./model-provider-order.js";

const PROVIDER_LABEL = {
  anthropic: "terminal.settings.modelProviderAnthropic",
  claude: "terminal.settings.modelProviderClaude",
  codex: "terminal.settings.modelProviderCodex",
  antigravity: "terminal.settings.modelProviderAntigravity",
} as const;

const PROVIDER_TRANSPORT = {
  anthropic: "terminal.settings.modelPoolTransportApiKey",
  claude: "terminal.settings.modelPoolTransportCli",
  codex: "terminal.settings.modelPoolTransportCli",
  antigravity: "terminal.settings.modelPoolTransportCli",
} as const;

/** 모델 목록의 표시 순서만 적용한다. 쿼터 레일의 개인 순서와는 무관하다. */
export function orderModelProviders<T extends { readonly id: string }>(providers: readonly T[]): T[] {
  return [...providers].sort((a, b) => compareModelProviders(a.id, b.id));
}

/** 박스 없는 순수 공급자 글리프 — 사령관·지휘관 칩의 ProviderMark와 같은 클래스다. */
function ProviderMark({ provider }: { readonly provider: LaunchProviderGlyphId }): React.ReactNode {
  return (
    <span className={`objective-launch-provider-glyph fc-coord-trigger-provider is-${provider}`} aria-hidden="true">
      {launchProviderGlyph(provider)}
    </span>
  );
}

/** 모델 페이지 「공급자 연결」 — OAuth 로그인과 API 키 입력 모두 해당 공급자 행에서 진행한다. */
export function ModelProviderList({ title, note, stageSearch }: { readonly stageSearch?: string; readonly title?: string; readonly note?: string } = {}): React.ReactElement {
  const machine = useMachine();
  const locale = useTerminalLocale();
  const t = getT(locale);
  React.useEffect(() => holdQuotaSummary(machine), [machine]);
  const settings = useSystemPromptSettingsStore();
  const auth = useModelAuthStore();
  const { data: quota } = useQuotaSummary();
  const state = settings.state;

  React.useEffect(() => {
    const controller = new AbortController();
    void loadSystemPromptSettings(controller.signal, machine);
    void loadModelAuth(controller.signal, machine);
    return () => controller.abort();
  }, [machine]);

  const heading = title ?? t("terminal.settings.modelProviders");
  const flat = stageSearch !== undefined;
  if (!state) {
    if (flat) return <p className="models-note">{settings.loading ? t("terminal.settings.loading") : t("terminal.settings.unavailable")}</p>;
    return (
      <SettingsGroup ariaLabel={heading}>
        <p className="global-settings-help">{settings.loading ? t("terminal.settings.loading") : t("terminal.settings.unavailable")}</p>
      </SettingsGroup>
    );
  }

  const providers = orderModelProviders(state.modelCatalog.providers);
  // 카탈로그 공급자 중 API 키로 로그인하는 것. 그 공급자 줄이 키 입력을 진다.
  const keyAuthOf = (providerId: string): ModelAuthProviderState | undefined =>
    auth.state?.providers.find((entry) => entry.provider === providerId);

  const query = stageSearch?.trim().toLowerCase();
  const matches = new Set(providers.filter(({ id }) => {
    if (!query) return true;
    const accounts = providerAccounts(quota, id)?.rows.map((row) => [row.email, row.workspace, row.shortTag].join(" "));
    return [id, t(PROVIDER_LABEL[id]), t(PROVIDER_TRANSPORT[id]), ...(accounts ?? [])].join(" ").toLowerCase().includes(query);
  }).map(({ id }) => id));
  // Keep login forms and account transitions mounted while searching.
  const content = (
    <>
      {note ? <p className="global-settings-help models-providers-note">{note}</p> : null}
      {settings.error ? <p className="global-settings-error" role="alert">{readableError(getModelsT(locale), settings.error)}</p> : null}
      {auth.error ? <p className="global-settings-error" role="alert">{readableError(getModelsT(locale), auth.error)}</p> : null}
      {providers.map((provider) => (
        <ProviderLoginRow
          key={provider.id}
          hidden={!matches.has(provider.id)}
          provider={provider}
          status={quota?.providers[provider.id]?.status ?? (provider.id === "codex" ? state.modelLogin.codex : null) ?? null}
          quotaProvider={providerDtoOf(quota, provider.id)}
          keyAuth={keyAuthOf(provider.id)}
          busy={auth.busyProvider === provider.id}
          accounts={providerAccounts(quota, provider.id)}
        />
      ))}
      {query && matches.size === 0 && <p className="models-note">{getModelsT(locale)("models.emptyProviders")}</p>}
    </>
  );
  return (
    <div className="models-models">
      {flat ? content : <SettingsGroup ariaLabel={heading} title={heading}>{content}</SettingsGroup>}
    </div>
  );
}

function ProviderLoginRow({ hidden, provider, status, quotaProvider, keyAuth, busy, accounts }: {
  readonly hidden: boolean;
  readonly accounts: CodexAccountsDto | undefined;
  readonly provider: ModelCatalogProvider;
  readonly status: string | null;
  readonly quotaProvider: ProviderDto | undefined;
  readonly keyAuth: ModelAuthProviderState | undefined;
  readonly busy: boolean;
}): React.ReactElement {
  const locale = useTerminalLocale();
  const t = getT(locale);
  const quotaT = getQuotaT(locale);
  const machine = useMachine();
  const logins = useLoginStates();
  const accountProvider = provider.id === "codex" || provider.id === "claude" ? provider.id : null;
  const active = accountProvider !== null && logins[accountProvider].phase !== "idle";
  const expired = status === "expired";
  const name = t(PROVIDER_LABEL[provider.id]);
  const needsLogin = status === "signed_out" || status === "not_connected" || expired;
  const [expanded, setExpanded] = React.useState(true);
  const listId = React.useId();
  return (
    <div data-person-only="" className="models-login-row" hidden={hidden}>
      {accountProvider && accounts ? (
        <button type="button" className="quota-account-toggle models-codex-toggle" aria-expanded={expanded}
          aria-controls={listId} onClick={() => setExpanded(!expanded)}>
          <ProviderMark provider={provider.id} />
          <span className="models-codex-heading">
            <span className="models-provider-name">{name} <span aria-hidden="true" className="quota-account-chevron" /></span>
            {accounts.rows.length > 1 && <span className="models-transport">{quotaT("quota.accounts.count", { n: accounts.rows.length })}</span>}
          </span>
          {!expanded && <CurrentAccount accounts={accounts} t={quotaT} />}
        </button>
      ) : <>
        <ProviderMark provider={provider.id} />
        <span className="models-provider-heading">
          <span className="models-provider-name">{name}</span>
          <span className="models-transport">{t(PROVIDER_TRANSPORT[provider.id])}</span>
        </span>
      </>}
      {provider.id === "antigravity" ? (
        <CliAuthControls
          provider={provider.id}
          status={status}
          {...(quotaProvider !== undefined ? { quota: quotaProvider } : {})}
          layout="models"
          t={quotaT}
        />
      ) : <span className="models-login-control">
        {accountProvider && accounts ? (
          <>
            {!active && <button type="button" className="models-add-button" onClick={() => {
              setExpanded(true);
              void startLogin(machine, accountProvider, { mode: accounts.rows.length ? "add" : "primary" });
            }}>
              {accounts.rows.length ? `+ ${quotaT("quota.accounts.add")}` : quotaT("quota.login.action")}
            </button>}
          </>
        ) : keyAuth ? (
          <ApiKeyLoginControl credential={keyAuth} name={name} busy={busy} />
        ) : !accountProvider || status === null ? (
          <span className="models-login is-unknown">{t("terminal.settings.modelLoginChecking")}</span>
        ) : active ? null : needsLogin ? (
          <>
            <span className="models-login is-needed">{t("terminal.settings.modelPoolNeedsLogin")}</span>
            <button type="button" className="models-add-button"
              title={expired ? loginExpiredBody(accountProvider, quotaT) : quotaT(LOGIN_BODY_KEY[accountProvider])}
              onClick={() => { void startLogin(machine, accountProvider); }}>
              {quotaT(expired ? "quota.login.action.again" : "quota.login.action")}
            </button>
          </>
        ) : (
          <span className="models-login">{t("terminal.settings.modelPoolSignedIn")}</span>
        )}
      </span>}
      {active && accountProvider ? (
        <ProviderLoginProgress provider={accountProvider} login={logins[accountProvider]} t={quotaT} />
      ) : null}
      {accountProvider && accounts && <div id={listId} className="models-codex-accounts" hidden={!expanded}>
        <ProviderAccounts provider={accountProvider} accounts={accounts} t={quotaT} signingIn={active} />
      </div>}
    </div>
  );
}

/** 진행 중인 로그인에만 만료 시계와 로그인 완료 후 한도 갱신을 연결한다. */
function ProviderLoginProgress(props: Omit<React.ComponentProps<typeof LoginProgress>, "now">) {
  const { now } = useQuotaData();
  return (
    <div data-person-only="" className="quota-connect-card" data-provider={props.provider}>
      <LoginProgress {...props} now={now} />
    </div>
  );
}

/** API 키 하나로 로그인하는 자격의 입력과 로그아웃. 키는 서버가 검증한 뒤에만 저장된다. */
function ApiKeyLoginControl({ credential, name, busy }: {
  readonly credential: ModelAuthProviderState;
  readonly name: string;
  readonly busy: boolean;
}): React.ReactElement {
  const machine = useMachine();
  const t = getT(useTerminalLocale());
  const [apiKey, setApiKey] = React.useState("");
  const afterChange = (ok: boolean): void => {
    if (!ok) return;
    setApiKey("");
    // 카탈로그 공급자의 로그인 상태는 설정 상태가 나른다. 키가 바뀌면 다시 읽는다.
    void loadSystemPromptSettings(undefined, machine);
  };
  return credential.signedIn ? (
    <button type="button" className="models-signout" disabled={busy} onClick={() => { void signOutModel(credential.provider, machine).then(afterChange); }}>
      {busy ? t("terminal.auth.working") : t("terminal.auth.signOut")}
    </button>
  ) : (
    <form className="models-key-form" onSubmit={(event) => {
      event.preventDefault();
      void signInModel(credential.provider, apiKey, machine).then(afterChange);
    }}>
      <input type="password" className="models-key-input" placeholder={t("terminal.auth.apiKey")} value={apiKey} autoComplete="off" spellCheck={false} disabled={busy} aria-label={t("terminal.auth.apiKeyAria", { name })} onChange={(event) => setApiKey(event.target.value)} />
      <button type="submit" className="models-add-button" disabled={busy || apiKey.trim().length === 0}>{busy ? t("terminal.auth.verifying") : t("terminal.auth.signIn")}</button>
    </form>
  );
}
