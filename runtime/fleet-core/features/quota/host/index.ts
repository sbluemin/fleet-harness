import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { ProviderDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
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
  type GatewayQuotaSummary,
  type LoginAction,
  type LoginGateway,
  type LoginProvider,
  type QuotaSummarySource,
  type SpendBudgetGateway,
} from "./handlers.js";

const LOGIN_LABEL: Readonly<Record<LoginProvider, string>> = {
  claude: "Claude",
  "muse-code": "Muse Code",
  codex: "Codex",
  xai: "xAI",
};

const LOGIN_ROUTES: readonly { readonly action: LoginAction; readonly method: "GET" | "POST"; readonly summary: (label: string) => string }[] = [
  { action: "start", method: "POST", summary: (label) => `Start ${label} sign-in from the quota panel.` },
  { action: "status", method: "GET", summary: (label) => `Read ${label} sign-in progress for the quota panel.` },
  { action: "cancel", method: "POST", summary: (label) => `Cancel ${label} sign-in from the quota panel.` },
  { action: "logout", method: "POST", summary: (label) => `Remove the local ${label} sign-in from the quota panel.` },
  { action: "paste", method: "POST", summary: (label) => `Pass the code copied from the ${label} sign-in page from the quota panel.` },
];

export type QuotaFeatureDeps = {
  readonly server: ServerOriginPort;
  readonly storage: QuotaSettingsHost;
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  readonly antigravityCache?: AntigravityQuotaCacheStore;
  readonly readAntigravityUsage?: () => Promise<ProviderDto>;
  readonly antigravityScopeKey?: string;
  readonly now?: () => number;
};
export interface QuotaRouteContext { readonly host: QuotaFeatureDeps }
export function createQuotaFeature(deps: QuotaFeatureDeps) {
  const ctx = { host: deps };
  const routes: { path: string; handler: RouteHandler; catalog: readonly ApiCatalogEntry[] }[] = [];
  const addRoute = (name: string, handler: RouteHandler, catalog: ApiCatalogEntry) => {
    const path = `/api/v1/quota/${name}`;
    routes.push({ path, handler, catalog: [{ ...catalog, path: path + catalog.path }] });
  };
  // CLI 연동(미션 2)이 같은 host 폴더의 `antigravity-usage.ts`에서 `readAntigravityUsage()`를 제공한다.
  // 단독 브랜치에서는 임시 stub 파일을 두지 않고 deps 주입으로 연결하며, 미주입 시 안전한 오류만 돌려준다.
  const readAntigravity = deps.readAntigravityUsage
    ?? (async (): Promise<ProviderDto> => ({ status: "error", message: "antigravity_unavailable" }));
  const antigravity = createAntigravityQuotaCache({
    readUsage: readAntigravity,
    ...(deps.antigravityCache !== undefined ? { store: deps.antigravityCache } : {}),
    ...(deps.antigravityScopeKey !== undefined ? { scopeKey: deps.antigravityScopeKey } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  });
  let settingsMutation = Promise.resolve();
  const serializeSettings = <T>(objectiveRecord: () => Promise<T>): Promise<T> => {
    const result = settingsMutation.then(objectiveRecord, objectiveRecord);
    settingsMutation = result.then(() => undefined, () => undefined);
    return result;
  };
  // 공급자 수집과 캐시는 Gateway가 소유한다. 플러그인은 Claude 연결 동의와 명시적 새로고침만 전달한다.
  const service: QuotaSummarySource = {
    async getSummary(options = {}) {
      const origin = ctx.host.server.origin();
      if (!origin) throw new Error("Console is not listening");
      const url = new URL("/api/v1/ai-gateway/quota", origin);
      if (options.force) url.searchParams.set("force", "1");
      if (options.forceProvider) url.searchParams.set("forceProvider", options.forceProvider);
      if (options.stale) url.searchParams.set("stale", "1");
      const response = await fetch(url, {
        headers: { Origin: origin, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
      });
      if (!response.ok) throw new Error("Gateway quota lookup failed");
      return await response.json() as GatewayQuotaSummary;
    },
  };
  // 공급자 로그인은 Console(Gateway)이 소유한다. 플러그인은 getSummary처럼 공개 라우트를 옮겨 부를 뿐이다.
  const login: LoginGateway = {
    async call(provider, action, request) {
      const origin = ctx.host.server.origin();
      if (!origin) throw new Error("Console is not listening");
      const url = new URL(`/api/v1/ai-gateway/oauth/${provider}/${action}`, origin);
      if (request.loginId !== undefined) url.searchParams.set("loginId", request.loginId);
      const response = await fetch(url, {
        method: action === "status" ? "GET" : "POST",
        headers: {
          Origin: origin,
          Accept: "application/json",
          ...(request.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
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
  }, { method: "POST", path: "", summary: "Manually refresh Antigravity CLI quota and update its cached snapshot.", category: "Quota", gate: "origin-write", transport: "http" });
  addRoute("connect", async ({ req, res }) => {
    await handleConnect(req, res, ctx, service, serializeSettings, antigravity);
    return true;
  }, { method: "POST", path: "", summary: "Update provider quota connection state.", category: "Quota", gate: "origin-write", transport: "http" });
  // 주 예산은 지출 원장과 같은 파일에 살고 원장은 Gateway가 소유한다. 플러그인은 저장하지 않고
  // Gateway의 판정을 옮긴 뒤, 저장된 예산이 반영된 요약을 돌려준다(연결·로그아웃과 같은 규칙).
  const budget: SpendBudgetGateway = {
    async setBudget(provider, request) {
      const origin = ctx.host.server.origin();
      if (!origin) throw new Error("Console is not listening");
      const url = new URL(`/api/v1/ai-gateway/quota/${provider}-budget`, origin);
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
    }, { method: "POST", path: "", summary: `Set or clear the ${provider} weekly spend budget.`, category: "Quota", gate: "origin-write", transport: "http" });
  }
  for (const provider of LOGIN_PROVIDERS) {
    for (const route of LOGIN_ROUTES.filter((entry) => loginActionsOf(provider).includes(entry.action))) {
      addRoute(`${provider}/${route.action}`, async ({ req, res }) => {
        await handleProviderLogin(req, res, ctx, provider, route.action, login, service, antigravity);
        return true;
      }, { method: route.method, path: "", summary: route.summary(LOGIN_LABEL[provider]), category: "Quota", gate: "origin-write", transport: "http" });
    }
  }
  return { routes };
}
