import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { ProviderDto } from "@fleet-console/protocol/features/models/shared/quota";
import type { QuotaSettingsHost } from "./storage.js";
import type { ServerOriginPort } from "@fleet-console/infra/http/host-ports";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import {
  createAntigravityQuotaCache,
  type AntigravityQuotaCacheStore,
} from "./antigravity-cache.js";
import {
  BUDGET_PROVIDERS,
  handleAntigravityRefresh,
  handleConnect,
  handleProviderLogin,
  handleSpendBudget,
  handleSummary,
  LOGIN_PROVIDERS,
  loginActionsOf,
  type ModelQuotaSummary,
  type LoginAction,
  type LoginPort,
  type LoginProvider,
  type QuotaSummarySource,
  type SpendBudgetPort,
} from "./handlers.js";

const LOGIN_LABEL: Readonly<Record<LoginProvider, string>> = {
  claude: "Claude",
  antigravity: "Antigravity",
  codex: "Codex",
};

const LOGIN_ROUTES: readonly { readonly action: LoginAction; readonly method: "GET" | "POST"; readonly summary: (label: string) => string }[] = [
  { action: "select", method: "POST", summary: (label) => `Select a ${label} account for new turns.` },
  { action: "start", method: "POST", summary: (label) => `Start ${label} sign-in from the quota panel.` },
  { action: "auth", method: "GET", summary: (label) => `Read local ${label} CLI authentication.` },
  { action: "status", method: "GET", summary: (label) => `Read ${label} sign-in progress for the quota panel.` },
  { action: "cancel", method: "POST", summary: (label) => `Cancel ${label} sign-in from the quota panel.` },
  { action: "logout", method: "POST", summary: (label) => `Remove the local ${label} sign-in from the quota panel.` },
  { action: "paste", method: "POST", summary: (label) => `Pass the code copied from the ${label} sign-in page from the quota panel.` },
];

export type QuotaFeatureDeps = {
  readonly server: ServerOriginPort;
  readonly storage: QuotaSettingsHost;
  readonly getClaudeAccounts: () => {
    auth(): Promise<{ status: string; accountId?: string }>;
    list(): Promise<{ selectedId: string | null; rows: readonly { id: string; needsLogin?: boolean }[] }>;
  };
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  readonly isLocalCliRequest: (req: import("node:http").IncomingMessage) => boolean;
  readonly antigravityCache?: AntigravityQuotaCacheStore;
  /** Antigravity CLI 조회기. `signal`이 중단되면 실행 중인 `agy` 자식을 끝낸다. */
  readonly readAntigravityUsage: (signal: AbortSignal) => Promise<ProviderDto>;
  readonly antigravityScopeKey?: string;
  readonly now?: () => number;
  /** Antigravity 자동 조회 주기. 기본값은 `ANTIGRAVITY_POLL_INTERVAL_MS`(15분). */
  readonly antigravityPollIntervalMs?: number;
};
export interface QuotaRouteContext { readonly host: QuotaFeatureDeps }
export function createQuotaFeature(deps: QuotaFeatureDeps) {
  const ctx = { host: deps };
  const routes: { path: string; handler: RouteHandler; catalog: readonly ApiCatalogEntry[] }[] = [];
  const addRoute = (name: string, handler: RouteHandler, catalog: ApiCatalogEntry) => {
    const path = `/api/v1/quota/${name}`;
    routes.push({ path, handler, catalog: [{ ...catalog, path: path + catalog.path }] });
  };
  const antigravity = createAntigravityQuotaCache({
    readUsage: deps.readAntigravityUsage,
    ...(deps.antigravityCache !== undefined ? { store: deps.antigravityCache } : {}),
    ...(deps.antigravityScopeKey !== undefined ? { scopeKey: deps.antigravityScopeKey } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
    ...(deps.antigravityPollIntervalMs !== undefined ? { pollIntervalMs: deps.antigravityPollIntervalMs } : {}),
  });
  let settingsMutation = Promise.resolve();
  const serializeSettings = <T>(objectiveRecord: () => Promise<T>): Promise<T> => {
    const result = settingsMutation.then(objectiveRecord, objectiveRecord);
    settingsMutation = result.then(() => undefined, () => undefined);
    return result;
  };
  // Antigravity를 뺀 공급자 수집과 캐시는 모델 호스트가 소유한다. 플러그인은 Claude 연결 동의와 명시적 새로고침만 전달한다.
  // Antigravity CLI 사용량은 이 기능이 15분 자동 조회와 수동 새로고침으로 직접 읽어 캐시한다.
  const service: QuotaSummarySource = {
    async getSummary(options = {}) {
      const origin = ctx.host.server.origin();
      if (!origin) throw new Error("Console is not listening");
      const url = new URL("/api/v1/models/quota", origin);
      url.searchParams.set("codexAccounts", "1");
      if (options.force) url.searchParams.set("force", "1");
      if (options.forceProvider) url.searchParams.set("forceProvider", options.forceProvider);
      if (options.stale) url.searchParams.set("stale", "1");
      const response = await fetch(url, {
        headers: { Origin: origin, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
      });
      if (!response.ok) throw new Error("Model quota lookup failed");
      return await response.json() as ModelQuotaSummary;
    },
  };
  // 공급자 로그인은 Console이 소유한다. 플러그인은 getSummary처럼 공개 라우트를 옮겨 부를 뿐이다.
  const login: LoginPort = {
    async call(provider, action, request) {
      const origin = ctx.host.server.origin();
      if (!origin) throw new Error("Console is not listening");
      const url = new URL(`/api/v1/models/oauth/${provider}/${action}`, origin);
      if (request.loginId !== undefined) url.searchParams.set("loginId", request.loginId);
      const response = await fetch(url, {
        method: action === "status" || action === "auth" ? "GET" : "POST",
        headers: {
          Origin: origin,
          Accept: "application/json",
          ...(request.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(provider === "codex" ? 25_000 : 35_000),
      });
      return { status: response.status, payload: await response.json() as unknown };
    },
  };
  addRoute("summary", async ({ req, res }) => {
    await handleSummary(req, res, ctx, service, antigravity);
    return true;
  }, { method: "GET", path: "", summary: "Read provider quota summary.", category: "Quota", gate: "origin-write", transport: "http" });
  addRoute("antigravity/refresh", async ({ req, res, pathname }) => {
    if (pathname !== "/api/v1/quota/antigravity/refresh") return false;
    await handleAntigravityRefresh(req, res, ctx, antigravity);
    return true;
  }, { method: "POST", path: "", summary: "Refresh Antigravity CLI quota now, sharing any read already running, and update its cached snapshot.", category: "Quota", gate: "origin-write", transport: "http" });
  addRoute("connect", async ({ req, res }) => {
    await handleConnect(req, res, ctx, service, serializeSettings, antigravity);
    return true;
  }, { method: "POST", path: "", summary: "Update provider quota connection state.", category: "Quota", gate: "origin-write", transport: "http" });
  // 지출 예산은 지출 원장과 같은 파일에 살고 원장은 모델 호스트가 소유한다. 플러그인은 저장하지 않고
  // 모델 호스트의 판정을 옮긴 뒤, 저장·초기화된 예산이 반영된 요약을 돌려준다(연결·로그아웃과 같은 규칙).
  const budget: SpendBudgetPort = {
    async setBudget(provider, request) {
      const origin = ctx.host.server.origin();
      if (!origin) throw new Error("Console is not listening");
      const url = new URL(`/api/v1/models/quota/${provider}-budget`, origin);
      const response = await fetch(url, {
        method: "POST",
        headers: { Origin: origin, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
      });
      return { status: response.status, payload: await response.json().catch(() => null) as unknown };
    },
  };
  for (const provider of BUDGET_PROVIDERS) {
    addRoute(`${provider}-budget`, async ({ req, res }) => {
      await handleSpendBudget(req, res, ctx, provider, budget, service, antigravity);
      return true;
    }, { method: "POST", path: "", summary: `Set or clear the ${provider} spend budget.`, category: "Quota", gate: "origin-write", transport: "http" });
  }
  for (const provider of LOGIN_PROVIDERS) {
    for (const route of LOGIN_ROUTES.filter((entry) => loginActionsOf(provider).includes(entry.action))) {
      addRoute(`${provider}/${route.action}`, async ({ req, res }) => {
        await handleProviderLogin(req, res, ctx, provider, route.action, login, service, antigravity);
        return true;
      }, { method: route.method, path: "", summary: route.summary(LOGIN_LABEL[provider]), category: "Quota", gate: "origin-write", transport: "http" });
    }
  }
  return {
    routes,
    readAntigravityQuota: antigravity.readForRouting,
    syncAntigravityAuth: antigravity.syncAuth,
    /** Console이 뜬 뒤 Antigravity 15분 자동 조회를 시작한다. */
    startAntigravityPoll: () => antigravity.start(),
    /** 자동 조회 타이머를 풀고 진행 중인 `agy` 조회를 중단해 끝내기를 기다린다. */
    dispose: () => antigravity.dispose(),
  };
}
