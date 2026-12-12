import * as React from "react";

import { isLoginProvider, type LoginProvider } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { useStoreSnapshot } from "@fleet-console/ui/store";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { fetchAgentState } from "../../execution/client/agent/api.js";
import { getT, useTerminalLocale } from "../../execution/client/agent/i18n/index.js";
import { hydrateAgentClis } from "../../execution/client/agent/store.js";
import { getT as getQuotaT } from "../../quota/client/i18n/index.js";
import { AccountIdentity, CodexAccounts } from "../../quota/client/codex-accounts.js";
import type { CodexAccountsDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { startLogin, disconnectQuotaProvider, getLoginStates, logoutQuotaProvider, subscribeLogins } from "../../quota/client/provider-login.js";
import { beginLogin, LOGIN_BODY_KEY, loginExpiredBody, LoginProgress, useQuotaData } from "../../quota/client/quota-panel.js";
import { getQuotaApi, getQuotaSummarySnapshot, holdQuotaSummary, quotaServerGeneration, subscribeQuotaApi, subscribeQuotaSummary } from "../../quota/client/summary-store.js";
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

/**
 * 공급자 표시 순서: Claude가 맨 앞, 나머지 구독·CLI 공급자는 카탈로그 순서.
 * 표시 순서는 소진 우선순위를 바꾸지 않는다.
 */
export function orderAiGatewayProviders<T extends { readonly id: string }>(providers: readonly T[]): T[] {
  const claude = providers.filter((provider) => provider.id === "claude");
  const rest = providers.filter((provider) => provider.id !== "claude");
  return [...claude, ...rest];
}

/**
 * 알약만의 표시. 위임 후보 수는 이 값이 아니라 로그인 상태로 센다.
 *
 * 동의만 꺼진 Claude는 자격이 로그아웃이 아니라서 후보로 남는다. 알약을 "확인 중"으로
 * 두면 조회가 곧 끝난다는 뜻이 되어, 동의를 켜기 전에는 영원히 그 문구가 남는다.
 */
export function gatewayLoginKind(provider: string | undefined, status: string | null | undefined): "in" | "out" | "unknown" | "unlinked" {
  if (provider === "claude" && status === "not_connected") return "unlinked";
  if (status == null) return "unknown";
  if (status === "signed_out" || status === "not_connected" || status === "expired") return "out";
  return "in";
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
export function AiGatewayProviderList({ title, note }: { readonly title?: string; readonly note?: string } = {}): React.ReactElement {
  const activeServer = useOptionalActiveServerStore();
  const mobile = useMobileSettingsHost() !== null;
  const locale = useTerminalLocale();
  const t = getT(locale, mobile);
  const quotaT = getQuotaT(locale, mobile);
  const quotaApi = useStoreSnapshot(subscribeQuotaApi, getQuotaApi);
  const logins = useStoreSnapshot(subscribeLogins, getLoginStates);
  const accountsRef = React.useRef<HTMLDivElement>(null);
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
  if (!state) {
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

  return (
    <div className="ai-gateway-models">
      <SettingsGroup ariaLabel={heading} title={heading} {...(mobile && note ? { note } : {})}>
        {!mobile && note ? <p className="global-settings-help ai-gateway-providers-note">{note}</p> : null}
        {settings.error ? <p className="global-settings-error" role="alert">{settings.error}</p> : null}
        {auth.error ? <p className="global-settings-error" role="alert">{auth.error}</p> : null}
        {providers.map((provider) => (
          <ProviderLoginRow
            key={provider.id}
            provider={provider}
            status={quota?.providers[provider.id]?.status ?? state.aiGatewayLogin[provider.id] ?? null}
            keyAuth={keyAuthOf(provider.id)}
            busy={auth.busyProvider === provider.id}
            accounts={provider.id === "codex" ? quota?.codexAccounts : undefined}
            showAccounts={() => {
              const list = accountsRef.current;
              list?.scrollIntoView({ block: "nearest" });
              list?.querySelector<HTMLButtonElement>("button[aria-pressed=false]:enabled")?.focus();
            }}
          />
        ))}
      </SettingsGroup>
      {quota?.codexAccounts && quotaApi && providers.some((p) => p.id === "codex") && (
        <div className="ai-gateway-codex-accounts" ref={accountsRef}>
          <SettingsGroup title={`${quotaT("quota.accounts.title")} · ${quota.codexAccounts.rows.length}`} ariaLabel={quotaT("quota.accounts.title")}>
            <CodexAccounts key={quotaServerGeneration()} accounts={quota.codexAccounts} api={quotaApi} t={quotaT} signingIn={logins.codex.phase !== "idle"} />
          </SettingsGroup>
        </div>
      )}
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
      <div className="ai-gateway-pool-row ai-gateway-moved-row">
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

function ProviderLoginRow({ provider, status, keyAuth, busy, accounts, showAccounts }: {
  readonly accounts: CodexAccountsDto | undefined;
  readonly showAccounts: () => void;
  readonly provider: AiGatewayCatalogProvider;
  readonly status: string | null;
  readonly keyAuth: ModelAuthProviderState | undefined;
  readonly busy: boolean;
}): React.ReactElement {
  const locale = useTerminalLocale();
  const mobile = useMobileSettingsHost() !== null;
  const t = getT(locale, mobile);
  const quotaT = getQuotaT(locale, mobile);
  const quotaApi = useStoreSnapshot(subscribeQuotaApi, getQuotaApi);
  const logins = useStoreSnapshot(subscribeLogins, getLoginStates);
  const oauth = isLoginProvider(provider.id) ? provider.id : null;
  const active = oauth !== null && logins[oauth].phase !== "idle";
  const expired = status === "expired";
  const name = t(PROVIDER_LABEL[provider.id]);
  const kind = gatewayLoginKind(provider.id, status);
  const selected = accounts?.rows.find((row) => row.id === accounts.selectedId);
  return (
    <div className="ai-gateway-login-row">
      <ProviderMark provider={provider.id} />
      <span className="ai-gateway-provider-heading">
        <span className="ai-gateway-provider-name">{name}</span>
        <span className="ai-gateway-transport">{t(PROVIDER_TRANSPORT[provider.id])}</span>
      </span>
      {selected && accounts && <button type="button" className="ai-gateway-codex-current" onClick={showAccounts}><AccountIdentity row={selected} rows={accounts.rows} t={quotaT} current /></button>}
      <span className="ai-gateway-login-control">
        {accounts && quotaApi ? (
          <>
            {accounts.rows.length > 0 && <button type="button" className="ai-gateway-add-button" onClick={showAccounts}>{quotaT("quota.accounts.switch")}</button>}
            {!active && <button type="button" className="ai-gateway-add-button" onClick={() => void startLogin(quotaApi, "codex", { mode: accounts.rows.length ? "add" : "primary" })}>
              {accounts.rows.length ? `+ ${quotaT("quota.accounts.add")}` : quotaT("quota.login.action")}
            </button>}
          </>
        ) : provider.id === "antigravity" ? (
          // Fleet은 Antigravity 로그인·토큰을 다루지 않는다. 설치된 agy가 앱 로그인을 그대로 쓴다.
          <span className="ai-gateway-login">{t("terminal.settings.aiGatewayAgySignIn")}</span>
        ) : keyAuth ? (
          <ApiKeyLoginControl credential={keyAuth} name={name} busy={busy} />
        ) : oauth === null ? (
          <span className="ai-gateway-login is-unknown">{t("terminal.settings.aiGatewayLoginChecking")}</span>
        ) : active ? null : kind === "out" || kind === "unlinked" ? (
          <>
            <span className={`ai-gateway-login ${kind === "unlinked" ? "is-unlinked" : "is-needed"}`}>
              {t(kind === "unlinked" ? "terminal.settings.aiGatewayUsageUnlinked" : "terminal.settings.aiGatewayNeedsLogin")}
            </span>
            <button
              type="button"
              className="ai-gateway-add-button"
              disabled={quotaApi === null}
              title={expired ? loginExpiredBody(oauth, quotaT) : quotaT(LOGIN_BODY_KEY[oauth])}
              onClick={() => { if (quotaApi) beginLogin(quotaApi, oauth, expired); }}
            >
              {quotaT(expired ? "quota.login.action.again" : "quota.login.action")}
            </button>
          </>
        ) : kind === "in" && quotaApi !== null ? (
          <OAuthSignOutControl provider={oauth} />
        ) : (
          <span className={`ai-gateway-login${kind === "unknown" ? " is-unknown" : ""}`}>
            {kind === "unknown" ? t("terminal.settings.aiGatewayLoginChecking") : t("terminal.settings.aiGatewaySignedIn")}
          </span>
        )}
      </span>
      {active && quotaApi !== null ? (
        <ProviderLoginProgress api={quotaApi} provider={oauth} login={logins[oauth]} t={quotaT} />
      ) : null}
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

/** OAuth 공급자(Claude·Codex)의 연결 해제/로그아웃. Claude는 조회 동의만 거두고, 나머지는 Console 저장 자격을 로그아웃한다. */
function OAuthSignOutControl({ provider }: { readonly provider: LoginProvider }): React.ReactElement {
  const activeServer = useOptionalActiveServerStore();
  const activeServerRef = React.useRef(activeServer);
  activeServerRef.current = activeServer;
  const mountedRef = React.useRef(true);
  React.useEffect(() => () => { mountedRef.current = false; }, []);
  const locale = useTerminalLocale();
  const mobile = useMobileSettingsHost() !== null;
  const t = getT(locale, mobile);
  const quotaT = getQuotaT(locale, mobile);
  const [busy, setBusy] = React.useState(false);
  const label = provider === "claude" ? quotaT("quota.disconnect.usage") : t("terminal.auth.signOut");
  return (
    <button
      type="button"
      className="ai-gateway-signout"
      disabled={busy}
      onClick={() => {
        if (busy) return;
        const origin = activeServer;
        setBusy(true);
        const action = provider === "claude"
          ? disconnectQuotaProvider("claude")
          : logoutQuotaProvider(provider);
        void action.then((ok) => {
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
      {busy ? t("terminal.auth.working") : label}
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
