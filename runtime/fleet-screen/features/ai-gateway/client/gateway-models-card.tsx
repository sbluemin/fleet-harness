import * as React from "react";

import { useStoreSnapshot } from "@fleet-console/ui/store";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { fetchAgentState } from "../../execution/client/agent/api.js";
import { getT, useTerminalLocale } from "../../execution/client/agent/i18n/index.js";
import { hydrateAgentClis } from "../../execution/client/agent/store.js";
import { getT as getQuotaT } from "../../quota/client/i18n/index.js";
import { CodexAccounts, CurrentAccount } from "../../quota/client/codex-accounts.js";
import type { CodexAccountsDto, ProviderDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { startLogin, getLoginStates, logoutQuotaProvider, subscribeLogins } from "../../quota/client/provider-login.js";
import { CliAuthControls, LOGIN_BODY_KEY, loginExpiredBody, LoginProgress, useQuotaData } from "../../quota/client/quota-panel.js";
import { getQuotaApi, getQuotaSummarySnapshot, holdQuotaSummary, providerDtoOf, quotaServerGeneration, subscribeQuotaApi, subscribeQuotaSummary } from "../../quota/client/summary-store.js";
import { useMobileSettingsHost } from "../../settings/client/mobile-host.js";
import { SettingsGroup } from "../../settings/client/preferences-context.js";
import {
  loadSystemPromptSettings,
  useSystemPromptSettingsStore,
  type AiGatewayCatalogProvider,
} from "../../settings/client/execution-settings.js";
import { loadModelAuth, signInModel, signOutModel, useModelAuthStore, type ModelAuthProviderState } from "./model-auth.js";
import { launchProviderGlyph, type LaunchProviderGlyphId } from "./components/launch-provider-glyphs.js";
import { getModelsT } from "./i18n.js";
import { ModelsGlyph } from "./models-glyph.js";
import { compareModelProviders } from "./model-provider-order.js";
import { openModelsPage } from "./models-page-nav.js";

const PROVIDER_LABEL = {
  anthropic: "terminal.settings.aiGatewayProviderAnthropic",
  claude: "terminal.settings.aiGatewayProviderClaude",
  codex: "terminal.settings.aiGatewayProviderCodex",
  gemini: "terminal.settings.aiGatewayProviderGemini",
  antigravity: "terminal.settings.aiGatewayProviderAntigravity",
} as const;

/**
 * 게이트웨이가 각 공급자에 붙는 방식. Gemini·Anthropic은 Console에 저장한 API 키로,
 * Antigravity는 설치된 agy CLI(`agy acp`)가 직접 돌리고, 나머지는 구독 OAuth 자격으로 공급자 API를 직접 부른다.
 */
const PROVIDER_TRANSPORT = {
  anthropic: "terminal.settings.aiGatewayTransportApiKey",
  claude: "terminal.settings.aiGatewayTransportOauth",
  codex: "terminal.settings.aiGatewayTransportOauth",
  gemini: "terminal.settings.aiGatewayTransportApiKey",
  antigravity: "terminal.settings.aiGatewayTransportCli",
} as const;

/** 모델 목록의 표시 순서만 적용한다. 쿼터 레일의 개인 순서와는 무관하다. */
export function orderAiGatewayProviders<T extends { readonly id: string }>(providers: readonly T[]): T[] {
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
export function AiGatewayProviderList({ title, note, stageSearch }: { readonly stageSearch?: string; readonly title?: string; readonly note?: string } = {}): React.ReactElement {
  const activeServer = useOptionalActiveServerStore();
  const mobile = useMobileSettingsHost() !== null;
  const locale = useTerminalLocale();
  const t = getT(locale, mobile);
  React.useEffect(() => holdQuotaSummary(), [activeServer]);
  const settings = useSystemPromptSettingsStore();
  const auth = useModelAuthStore();
  const { data: quota } = useStoreSnapshot(subscribeQuotaSummary, getQuotaSummarySnapshot);
  const state = settings.state;

  React.useEffect(() => {
    const controller = new AbortController();
    void loadSystemPromptSettings(controller.signal);
    void loadModelAuth(controller.signal, activeServer);
    return () => controller.abort();
  }, [activeServer]);

  const heading = title ?? t("terminal.settings.aiGatewayProviders");
  const flat = !mobile && stageSearch !== undefined;
  if (!state) {
    if (flat) return <p className="models-note">{settings.loading ? t("terminal.settings.loading") : t("terminal.settings.unavailable")}</p>;
    return (
      <SettingsGroup ariaLabel={heading}>
        <p className="global-settings-help">{settings.loading ? t("terminal.settings.loading") : t("terminal.settings.unavailable")}</p>
      </SettingsGroup>
    );
  }

  const providers = orderAiGatewayProviders(state.aiGatewayCatalog.providers);
  // 카탈로그 공급자 중 API 키로 로그인하는 것. 그 공급자 줄이 키 입력을 진다.
  const keyAuthOf = (providerId: string): ModelAuthProviderState | undefined =>
    auth.state?.providers.find((entry) => entry.provider === providerId);

  const query = stageSearch?.trim().toLowerCase();
  const matches = new Set(providers.filter(({ id }) => {
    if (!query) return true;
    const accounts = id === "codex" ? quota?.codexAccounts?.rows.map((row) => [row.email, row.workspace, row.shortTag].join(" ")) : [];
    return [id, t(PROVIDER_LABEL[id]), t(PROVIDER_TRANSPORT[id]), ...(accounts ?? [])].join(" ").toLowerCase().includes(query);
  }).map(({ id }) => id));
  // Keep login forms and account transitions mounted while searching.
  const content = (
    <>
      {!mobile && note ? <p className="global-settings-help ai-gateway-providers-note">{note}</p> : null}
      {settings.error ? <p className="global-settings-error" role="alert">{settings.error}</p> : null}
      {auth.error ? <p className="global-settings-error" role="alert">{auth.error}</p> : null}
      {providers.map((provider) => (
        <ProviderLoginRow
          key={provider.id}
          hidden={!matches.has(provider.id)}
          provider={provider}
          // 모델 가용성의 ok는 Claude 사용량 조회 동의를 뜻하지 않는다.
          status={quota?.providers[provider.id]?.status ?? (provider.id === "codex" ? state.aiGatewayLogin.codex : null) ?? null}
          quotaProvider={providerDtoOf(quota, provider.id)}
          keyAuth={keyAuthOf(provider.id)}
          busy={auth.busyProvider === provider.id}
          accounts={provider.id === "codex" ? quota?.codexAccounts : undefined}
        />
      ))}
      {query && matches.size === 0 && <p className="models-note">{getModelsT(locale)("models.emptyProviders")}</p>}
    </>
  );
  return (
    <div className="ai-gateway-models">
      {flat ? content : <SettingsGroup ariaLabel={heading} title={heading} {...(mobile && note ? { note } : {})}>{content}</SettingsGroup>}
    </div>
  );
}

/**
 * 설정 › 모델 게이트웨이의 머리 — 공급자 로그인과 라우팅 풀은 사이드바 「모델」로 옮겼다는 안내와 그 페이지로 가는 단추.
 * 단추는 설정 모달을 닫고 모델 페이지의 「공급자 연결」을 연다(폰은 설정 › 모델).
 */
export function AiGatewayCompactCard(): React.ReactElement {
  const locale = useTerminalLocale();
  const t = getModelsT(locale);
  return (
    <SettingsGroup ariaLabel={t("models.title")}>
      <div className="ai-gateway-pool-row ai-gateway-moved-row" data-settings-item="gateway-models">
        <span className="ai-gateway-moved-glyph" aria-hidden="true"><ModelsGlyph /></span>
        <div className="ai-gateway-pool-text">
          <p className="ai-gateway-pool-title">{t("models.movedNotice")}</p>
        </div>
        <button type="button" className="ai-gateway-add-button" onClick={() => openModelsPage("providers")}>
          {t("models.movedOpen")}
        </button>
      </div>
    </SettingsGroup>
  );
}

function ProviderLoginRow({ hidden, provider, status, quotaProvider, keyAuth, busy, accounts }: {
  readonly hidden: boolean;
  readonly accounts: CodexAccountsDto | undefined;
  readonly provider: AiGatewayCatalogProvider;
  readonly status: string | null;
  readonly quotaProvider: ProviderDto | undefined;
  readonly keyAuth: ModelAuthProviderState | undefined;
  readonly busy: boolean;
}): React.ReactElement {
  const locale = useTerminalLocale();
  const mobile = useMobileSettingsHost() !== null;
  const t = getT(locale, mobile);
  const quotaT = getQuotaT(locale, mobile);
  const quotaApi = useStoreSnapshot(subscribeQuotaApi, getQuotaApi);
  const logins = useStoreSnapshot(subscribeLogins, getLoginStates);
  const active = provider.id === "codex" && logins.codex.phase !== "idle";
  const expired = status === "expired";
  const name = t(PROVIDER_LABEL[provider.id]);
  const needsLogin = status === "signed_out" || status === "not_connected" || expired;
  const [expanded, setExpanded] = React.useState(true);
  const listId = React.useId();
  return (
    <div className="ai-gateway-login-row" hidden={hidden}>
      {accounts && quotaApi ? (
        <button type="button" className="quota-account-toggle ai-gateway-codex-toggle" aria-expanded={expanded}
          aria-controls={listId} onClick={() => setExpanded(!expanded)}>
          <ProviderMark provider={provider.id} />
          <span className="ai-gateway-codex-heading">
            <span className="ai-gateway-provider-name">{name} <span aria-hidden="true" className="quota-account-chevron" /></span>
            <span className="ai-gateway-transport">{quotaT("quota.accounts.count", { n: accounts.rows.length })}</span>
          </span>
          {!expanded && <CurrentAccount accounts={accounts} t={quotaT} />}
        </button>
      ) : <>
        <ProviderMark provider={provider.id} />
        <span className="ai-gateway-provider-heading">
          <span className="ai-gateway-provider-name">{name}</span>
          <span className="ai-gateway-transport">{t(PROVIDER_TRANSPORT[provider.id])}</span>
        </span>
      </>}
      {provider.id === "claude" || provider.id === "antigravity" ? (
        <CliAuthControls
          provider={provider.id}
          api={quotaApi}
          status={status}
          {...(quotaProvider !== undefined ? { quota: quotaProvider } : {})}
          layout="models"
          t={quotaT}
        />
      ) : <span className="ai-gateway-login-control">
        {accounts && quotaApi ? (
          <>
            {!active && <button type="button" className="ai-gateway-add-button" onClick={() => {
              setExpanded(true);
              void startLogin(quotaApi, "codex", { mode: accounts.rows.length ? "add" : "primary" });
            }}>
              {accounts.rows.length ? `+ ${quotaT("quota.accounts.add")}` : quotaT("quota.login.action")}
            </button>}
          </>
        ) : keyAuth ? (
          <ApiKeyLoginControl credential={keyAuth} name={name} busy={busy} />
        ) : provider.id !== "codex" || status === null ? (
          <span className="ai-gateway-login is-unknown">{t("terminal.settings.aiGatewayLoginChecking")}</span>
        ) : active ? null : needsLogin ? (
          <>
            <span className="ai-gateway-login is-needed">{t("terminal.settings.aiGatewayNeedsLogin")}</span>
            <button type="button" className="ai-gateway-add-button" disabled={!quotaApi}
              title={expired ? loginExpiredBody("codex", quotaT) : quotaT(LOGIN_BODY_KEY.codex)}
              onClick={() => { if (quotaApi) void startLogin(quotaApi, "codex"); }}>
              {quotaT(expired ? "quota.login.action.again" : "quota.login.action")}
            </button>
          </>
        ) : quotaApi ? <CodexSignOutControl /> : (
          <span className="ai-gateway-login">{t("terminal.settings.aiGatewaySignedIn")}</span>
        )}
      </span>}
      {active && quotaApi !== null ? (
        <ProviderLoginProgress api={quotaApi} provider="codex" login={logins.codex} t={quotaT} />
      ) : null}
      {accounts && quotaApi && <div id={listId} className="ai-gateway-codex-accounts" hidden={!expanded}>
        <CodexAccounts key={quotaServerGeneration()} accounts={accounts} api={quotaApi} t={quotaT} signingIn={active} />
      </div>}
    </div>
  );
}

/** 진행 중인 로그인에만 만료 시계와 로그인 완료 후 한도 갱신을 연결한다. */
function ProviderLoginProgress(props: Omit<React.ComponentProps<typeof LoginProgress>, "now">) {
  const { now } = useQuotaData(props.api);
  return (
    <div className="quota-connect-card" data-provider={props.provider}>
      <LoginProgress {...props} now={now} />
    </div>
  );
}

/** 다계정 목록이 없는 이전 Codex 응답의 Console 로그아웃. */
function CodexSignOutControl(): React.ReactElement {
  const activeServer = useOptionalActiveServerStore();
  const activeServerRef = React.useRef(activeServer);
  activeServerRef.current = activeServer;
  const mountedRef = React.useRef(true);
  React.useEffect(() => () => { mountedRef.current = false; }, []);
  const locale = useTerminalLocale();
  const mobile = useMobileSettingsHost() !== null;
  const t = getT(locale, mobile);
  const [busy, setBusy] = React.useState(false);
  return (
    <button
      type="button"
      className="ai-gateway-signout"
      disabled={busy}
      onClick={() => {
        if (busy) return;
        const origin = activeServer;
        setBusy(true);
        void logoutQuotaProvider("codex").then((ok) => {
          if (!ok || activeServerRef.current !== origin) return;
          void loadSystemPromptSettings();
          void fetchAgentState(undefined, origin).then((agentState) => {
            if (activeServerRef.current === origin) hydrateAgentClis(agentState, origin);
          }).catch(() => undefined);
        }).finally(() => {
          if (mountedRef.current) setBusy(false);
        });
      }}
    >
      {busy ? t("terminal.auth.working") : t("terminal.auth.signOut")}
    </button>
  );
}

/** API 키 하나로 로그인하는 자격의 입력과 로그아웃. 키는 서버가 검증한 뒤에만 저장된다. */
function ApiKeyLoginControl({ credential, name, busy }: {
  readonly credential: ModelAuthProviderState;
  readonly name: string;
  readonly busy: boolean;
}): React.ReactElement {
  const activeServer = useOptionalActiveServerStore();
  const activeServerRef = React.useRef(activeServer);
  activeServerRef.current = activeServer;
  const mobile = useMobileSettingsHost() !== null;
  const t = getT(useTerminalLocale(), mobile);
  const [apiKey, setApiKey] = React.useState("");
  const afterChange = (originServer: typeof activeServer) => (ok: boolean): void => {
    if (!ok || activeServerRef.current !== originServer) return;
    setApiKey("");
    // 카탈로그 공급자의 로그인 상태는 설정 상태가 나른다. 키가 바뀌면 다시 읽는다.
    void loadSystemPromptSettings();
  };
  return credential.signedIn ? (
    <button type="button" className="ai-gateway-signout" disabled={busy} onClick={() => { const origin = activeServer; void signOutModel(credential.provider, origin).then(afterChange(origin)); }}>
      {busy ? t("terminal.auth.working") : t("terminal.auth.signOut")}
    </button>
  ) : (
    <form className="ai-gateway-key-form" onSubmit={(event) => {
      event.preventDefault();
      const origin = activeServer;
      void signInModel(credential.provider, apiKey, origin).then(afterChange(origin));
    }}>
      <input type="password" className="ai-gateway-key-input" placeholder={t("terminal.auth.apiKey")} value={apiKey} autoComplete="off" spellCheck={false} disabled={busy} aria-label={t("terminal.auth.apiKeyAria", { name })} onChange={(event) => setApiKey(event.target.value)} />
      <button type="submit" className="ai-gateway-add-button" disabled={busy || apiKey.trim().length === 0}>{busy ? t("terminal.auth.verifying") : t("terminal.auth.signIn")}</button>
    </form>
  );
}
