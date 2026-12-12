import type http from "node:http";

import type { QuotaRouteContext } from "./index.js";
import { parseCliLogout, parseCodexMutation } from "@fleet-console/protocol/features/ai-gateway/shared/oauth";
import type { ProviderDto, QuotaService, QuotaSummaryDto } from "@fleet-console/ai-gateway";

import { isGatewayQuotaProviderId, loginActionsOf, type LoginAction, type LoginProvider, type ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";

export { LOGIN_PROVIDERS, loginActionsOf, type LoginProvider } from "@fleet-console/protocol/features/quota/shared/provider-order";

export type SettingsSerializer = <T>(objectiveRecord: () => Promise<T>) => Promise<T>;

/**
 * Antigravity 캐시 호스트 포트. `read()`는 절대 CLI를 호출하지 않는다. `refresh()`는 호스트의 15분 자동 조회와
 * 같은 single-flight 조회를 지나므로, 겹치면 CLI를 한 번만 실행하고 그 결과를 함께 받는다.
 */
export interface AntigravityQuotaHost {
  read(): ProviderDto;
  refresh(): Promise<ProviderDto>;
}

function withAntigravityCache(
  summary: GatewayQuotaSummary,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): GatewayQuotaSummary {
  if (!antigravity) return summary;
  return {
    ...summary,
    providers: {
      ...summary.providers,
      antigravity: antigravity.read(),
    },
  };
}

/**
 * Gateway quota 라우트를 읽는 창구. `stale`이면 만료된 캐시라도 먼저 받고, 그렇게 받은 응답은
 * `revalidating`으로 갱신이 뒤에서 돌고 있음을 알린다 — 공유 DTO가 아니라 이 응답에만 있다.
 */
export interface QuotaSummarySource {
  getSummary(options?: NonNullable<Parameters<QuotaService["getSummary"]>[0]> & { readonly stale?: boolean }):
    Promise<GatewayQuotaSummary>;
}

export type GatewayQuotaSummary = QuotaSummaryDto & { readonly revalidating?: boolean };

interface StoredSettings {
  readonly claudeConnected?: unknown;
}

async function readStoredSettings(ctx: QuotaRouteContext): Promise<StoredSettings> {
  const stored = await ctx.host.storage.read();
  return stored !== null && typeof stored === "object" && !Array.isArray(stored)
    ? stored as StoredSettings
    : {};
}

// 저장 문서에 남길 키의 화이트리스트. 카드 순서·접힘이 없어진 뒤 남은 옛 키(providerOrder·foldedProviders)와
// claudeConnected는 Gateway(ai-gateway host start.ts)도 직접 읽는다.
function retainedSettings(settings: StoredSettings): Record<string, unknown> {
  return typeof settings.claudeConnected === "boolean" ? { claudeConnected: settings.claudeConnected } : {};
}

function rejectUnlessJsonPost(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: QuotaRouteContext,
): boolean {
  if (req.method !== "POST") {
    ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" });
    return true;
  }
  if (!ctx.host.security.isTerminalAuthorized(req)) {
    ctx.host.http.writeJson(res, 401, { error: "unauthorized" });
    return true;
  }
  const contentType = req.headers["content-type"];
  const mediaType = typeof contentType === "string"
    ? contentType.split(";", 1)[0]?.trim().toLowerCase()
    : undefined;
  if (mediaType !== "application/json") {
    ctx.host.http.writeJson(res, 415, { error: "unsupported_media_type" });
    return true;
  }
  return false;
}

export async function handleSummary(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: QuotaRouteContext,
  service: QuotaSummarySource,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): Promise<void> {
  if (req.method !== "GET") {
    ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" });
    return;
  }
  if (!ctx.host.security.isTerminalAuthorized(req)) {
    ctx.host.http.writeJson(res, 401, { error: "unauthorized" });
    return;
  }
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const force = url.searchParams.get("force") === "1";
  // 한 공급자만 강제로 다시 읽는다(로그인 직후). Gateway 대상이 아닌 id(Antigravity 포함)는 무시해 평소 읽기로 둔다.
  const requested = url.searchParams.get("forceProvider");
  const forceProvider = !force && isGatewayQuotaProviderId(requested) ? requested : undefined;
  const stale = !force && forceProvider === undefined && url.searchParams.get("stale") === "1";
  const summary = await service.getSummary({
    force,
    ...(forceProvider !== undefined ? { forceProvider } : {}),
    ...(stale ? { stale } : {}),
  });
  ctx.host.http.writeJson(res, 200, withAntigravityCache(summary, antigravity));
}

/**
 * Antigravity 수동 새로고침 라우트(`POST /api/v1/quota/antigravity/refresh`). 자동 조회를 기다리지 않고 바로 읽는다.
 * 인증·Origin·JSON `{}` 본문을 검증하고, 전체 요약이 아닌 `ProviderDto` 단독으로 응답한다.
 */
export async function handleAntigravityRefresh(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: QuotaRouteContext,
  antigravity: Pick<AntigravityQuotaHost, "refresh">,
): Promise<void> {
  if (rejectUnlessJsonPost(req, res, ctx)) return;
  let body: unknown;
  try {
    body = await ctx.host.http.readJsonBody(req);
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
    ctx.host.http.writeJson(res, 400, { error: "invalid_refresh_request" });
    return;
  }
  const provider = await antigravity.refresh();
  ctx.host.http.writeJson(res, 200, provider);
}

export async function handleConnect(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: QuotaRouteContext,
  service: QuotaSummarySource,
  serializeSettings: SettingsSerializer,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): Promise<void> {
  if (rejectUnlessJsonPost(req, res, ctx)) return;
  let body: { readonly provider?: unknown; readonly connected?: unknown } | null;
  try {
    body = await ctx.host.http.readJsonBody(req);
  } catch {
    body = null;
  }
  if (
    !body
    || Object.keys(body).length !== 2
    || body.provider !== "claude"
    || typeof body.connected !== "boolean"
  ) {
    ctx.host.http.writeJson(res, 400, { error: "invalid_connect_request" });
    return;
  }
  const connected = body.connected;
  try {
    await serializeSettings(async () => {
      const next = {
        ...retainedSettings(await readStoredSettings(ctx)),
        claudeConnected: connected,
      };
      await ctx.host.storage.write(next);
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "quota_migration_pending") throw error;
    ctx.host.http.writeJson(res, 409, { error: "quota_migration_pending" });
    return;
  }
  const summary = await service.getSummary({ forceProvider: body.provider });
  ctx.host.http.writeJson(res, 200, withAntigravityCache(summary, antigravity));
}

export type { LoginAction } from "@fleet-console/protocol/features/quota/shared/provider-order";

/**
 * 지출 원장의 예산을 가진 공급자 — Quota 화면에서 지출 카드를 그리는 둘뿐이다. 플러그인 라우트
 * 이름(`<id>-budget`)과 게이트웨이 라우트 이름이 이 id로 함께 세워지므로 표가 아니라 타입으로 묶는다.
 */
export type BudgetProvider = Extract<ProviderId, "gemini" | "anthropic">;

export const BUDGET_PROVIDERS = ["gemini", "anthropic"] as const satisfies readonly BudgetProvider[];

/**
 * 공급자 지출 원장의 예산 라우트(`/api/v1/ai-gateway/quota/<provider>-budget`)로 가는 창구. 예산은
 * 지출 원장과 같은 파일에 살고 원장은 Gateway가 소유하므로, 플러그인은 저장하지 않고 Gateway의
 * 판정만 옮긴다.
 */
export interface SpendBudgetGateway {
  /** `usd: null`은 삭제다. */
  setBudget(
    provider: BudgetProvider,
    request: { readonly usd: string | null },
  ): Promise<{ readonly status: number; readonly payload: unknown }>;
}

/**
 * 지출 카드의 예산 저장·삭제. 저장(같은 금액 포함)과 삭제 모두 누적 지출을 0으로 초기화하며,
 * 성공하면 갱신된 요약을 함께 돌려줘 카드가 곧바로 반영된다.
 * 값 검증(양수·숫자)은 원장과 입력 UI가 각자 하고, 여기서는 모양만 본다.
 */
export async function handleSpendBudget(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: QuotaRouteContext,
  provider: BudgetProvider,
  gateway: SpendBudgetGateway,
  service: QuotaSummarySource,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): Promise<void> {
  if (rejectUnlessJsonPost(req, res, ctx)) return;
  let body: unknown;
  try {
    body = await ctx.host.http.readJsonBody(req);
  } catch {
    body = null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    ctx.host.http.writeJson(res, 400, { error: "invalid_budget_request" });
    return;
  }
  const fields = Object.keys(body);
  if (fields.length !== 1 || !("usd" in body)) {
    ctx.host.http.writeJson(res, 400, { error: "invalid_budget_request" });
    return;
  }
  const usd = (body as { readonly usd?: unknown }).usd;
  if (usd !== null && typeof usd !== "string") {
    ctx.host.http.writeJson(res, 400, { error: "invalid_budget_request" });
    return;
  }
  let result: { readonly status: number; readonly payload: unknown };
  try {
    result = await gateway.setBudget(provider, { usd });
  } catch {
    ctx.host.http.writeJson(res, 502, { error: "budget_unavailable" });
    return;
  }
  if (result.status !== 200) {
    ctx.host.http.writeJson(res, result.status, result.payload);
    return;
  }
  ctx.host.http.writeJson(res, 200, withAntigravityCache(await service.getSummary(), antigravity));
}

const LOGIN_ID_MAX = 128;

/**
 * Console이 소유하는 로그인 라우트(`/api/v1/ai-gateway/oauth/<provider>/*`)로 가는 창구.
 * 플러그인은 자격·device code·폴링을 갖지 않고 Gateway의 응답(상태 코드와 공개 DTO)을 그대로 옮긴다.
 */
export interface LoginGateway {
  call(
    provider: LoginProvider,
    action: LoginAction,
    request: { readonly loginId?: string; readonly body?: Record<string, unknown> },
  ): Promise<{ readonly status: number; readonly payload: unknown }>;
}

function isLoginId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= LOGIN_ID_MAX;
}

/**
 * status와 auth는 GET, 나머지는 JSON POST다. CLI 로그아웃은 공식 상태를, Codex는 요약을 돌려준다.
 */
export async function handleProviderLogin(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: QuotaRouteContext,
  provider: LoginProvider,
  action: LoginAction,
  gateway: LoginGateway,
  service: QuotaSummarySource,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): Promise<void> {
  // 중계할 때는 로컬 출처로 바뀐다. 그 전에 원 요청의 리스너·출처를 반드시 확인한다.
  if ((provider === "antigravity" || (provider === "claude" && (action === "auth" || action === "logout"))) && !ctx.host.isLocalCliRequest(req)) {
    ctx.host.http.writeJson(res, 403, { error: "local_only" });
    return;
  }
  if (!loginActionsOf(provider).includes(action)) {
    ctx.host.http.writeJson(res, 404, { error: "not_found" });
    return;
  }
  let request: { readonly loginId?: string; readonly body?: Record<string, unknown> };
  if (action === "status" || action === "auth") {
    if (req.method !== "GET") {
      ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" });
      return;
    }
    if (!ctx.host.security.isTerminalAuthorized(req)) {
      ctx.host.http.writeJson(res, 401, { error: "unauthorized" });
      return;
    }
    const loginId = new URL(req.url ?? "/", "http://localhost").searchParams.get("loginId");
    if (action === "auth") request = {};
    else if (!isLoginId(loginId)) {
      ctx.host.http.writeJson(res, 400, { error: "invalid_login_id" });
      return;
    } else request = { loginId };
  } else {
    if (rejectUnlessJsonPost(req, res, ctx)) return;
    let body: Record<string, unknown> | null;
    try {
      body = await ctx.host.http.readJsonBody(req);
    } catch {
      body = null;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      ctx.host.http.writeJson(res, 400, { error: "invalid_login_request" });
      return;
    }
    const fields = Object.keys(body);
    if (action === "paste") {
      // 코드는 응답·오류에 되돌려 싣지 않는다. 모양은 Gateway가 판정한다.
      if (fields.length !== 2 || !isLoginId(body.loginId) || typeof body.code !== "string") {
        ctx.host.http.writeJson(res, 400, { error: "invalid_login_request" });
        return;
      }
      request = { body: { loginId: body.loginId, code: body.code } };
    } else if (action === "cancel") {
      if (fields.length !== 1 || !isLoginId(body.loginId)) {
        ctx.host.http.writeJson(res, 400, { error: "invalid_login_id" });
        return;
      }
      request = { body: { loginId: body.loginId } };
    } else if (action === "logout" && provider !== "codex") {
      const confirmation = parseCliLogout(body);
      if (!confirmation) {
        ctx.host.http.writeJson(res, 400, { error: "invalid_login_request" });
        return;
      }
      request = { body: confirmation };
    } else if (provider === "codex") {
      if (!parseCodexMutation(action, body)) {
        ctx.host.http.writeJson(res, 400, { error: "invalid_login_request" });
        return;
      }
      request = { body };
    } else {
      if (fields.length !== 0) {
        ctx.host.http.writeJson(res, 400, { error: "invalid_login_request" });
        return;
      }
      request = { body: {} };
    }
  }
  let result: { readonly status: number; readonly payload: unknown };
  try {
    result = await gateway.call(provider, action, request);
  } catch {
    ctx.host.http.writeJson(res, 502, { error: "login_unavailable" });
    return;
  }
  if (provider === "codex" && (action === "logout" || action === "select" || action === "discover-local") && result.status === 200) {
    const summary = action === "logout" && !request.body?.id
      ? await service.getSummary() : await service.getSummary({ stale: true });
    ctx.host.http.writeJson(res, 200, withAntigravityCache(summary, antigravity));
    return;
  }
  ctx.host.http.writeJson(res, result.status, result.payload);
}
