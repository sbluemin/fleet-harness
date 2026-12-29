import type http from "node:http";

import type { QuotaRouteContext } from "./index.js";
import { parseCliLogout, parseCodexMutation, takeLoginMethod } from "@fleet-console/protocol/features/models/shared/oauth";
import type { ProviderDto, QuotaService, QuotaSummaryDto } from "@fleet-console/models";

import { isModelQuotaProviderId, loginActionsOf, type LoginAction, type LoginProvider, type ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";

export { LOGIN_PROVIDERS, loginActionsOf, type LoginProvider } from "@fleet-console/protocol/features/quota/shared/provider-order";

/**
 * Antigravity 캐시 호스트 포트. `read()`는 절대 CLI를 호출하지 않는다. `refresh()`는 호스트의 15분 자동 조회와
 * 같은 single-flight 조회를 지나므로, 겹치면 CLI를 한 번만 실행하고 그 결과를 함께 받는다.
 */
export interface AntigravityQuotaHost {
  read(): ProviderDto;
  refresh(): Promise<ProviderDto>;
}

function withAntigravityCache(
  summary: ModelQuotaSummary,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): ModelQuotaSummary {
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
 * Model quota 라우트를 읽는 창구. `stale`이면 만료된 캐시라도 먼저 받고, 그렇게 받은 응답은
 * `revalidating`으로 갱신이 뒤에서 돌고 있음을 알린다 — 공유 DTO가 아니라 이 응답에만 있다.
 */
export interface QuotaSummarySource {
  getSummary(options?: NonNullable<Parameters<QuotaService["getSummary"]>[0]> & { readonly stale?: boolean }):
    Promise<ModelQuotaSummary>;
}

export type ModelQuotaSummary = QuotaSummaryDto & { readonly revalidating?: boolean };

function rejectQuotaRequest(ctx: QuotaRouteContext, res: http.ServerResponse, status: number, error: string): void {
  ctx.host.http.writeJson(res, status, { error });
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
    return rejectQuotaRequest(ctx, res, 405, "method_not_allowed");
  }
  if (!ctx.host.security.isTerminalAuthorized(req)) {
    return rejectQuotaRequest(ctx, res, 401, "unauthorized");
  }
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const force = url.searchParams.get("force") === "1";
  // 한 공급자만 강제로 다시 읽는다(로그인 직후). 모델 호스트 대상이 아닌 id(Antigravity 포함)는 무시해 평소 읽기로 둔다.
  const requested = url.searchParams.get("forceProvider");
  const forceProvider = !force && isModelQuotaProviderId(requested) ? requested : undefined;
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
    return rejectQuotaRequest(ctx, res, 400, "invalid_refresh_request");
  }
  const provider = await antigravity.refresh();
  ctx.host.http.writeJson(res, 200, provider);
}

/**
 * 이전 모바일 앱과 화면에 남아 있는 Claude 사용량 스위치의 요청. 사용량은 늘 자동으로 읽으므로 아무것도 바꾸지 않고
 * 현재 요약만 돌려줘, 그 화면이 오류를 띄우지 않고 실제 상태로 돌아가게 한다.
 */
export async function handleConnect(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: QuotaRouteContext,
  service: QuotaSummarySource,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): Promise<void> {
  if (rejectUnlessJsonPost(req, res, ctx)) return;
  ctx.host.http.writeJson(res, 200, withAntigravityCache(await service.getSummary(), antigravity));
}

export type { LoginAction } from "@fleet-console/protocol/features/quota/shared/provider-order";

/**
 * 지출 원장의 예산을 가진 공급자 — Quota 화면에서 지출 카드를 그리는 둘뿐이다. 플러그인 라우트
 * 이름(`<id>-budget`)과 게이트웨이 라우트 이름이 이 id로 함께 세워지므로 표가 아니라 타입으로 묶는다.
 */
export type BudgetProvider = Extract<ProviderId, "anthropic">;

export const BUDGET_PROVIDERS = ["anthropic"] as const satisfies readonly BudgetProvider[];

/**
 * 공급자 지출 원장의 예산 라우트(`/api/v1/models/quota/<provider>-budget`)로 가는 창구. 예산은
 * 지출 원장과 같은 파일에 살고 원장은 모델 호스트가 소유하므로, 플러그인은 저장하지 않고 모델 호스트의
 * 판정만 옮긴다.
 */
export interface SpendBudgetPort {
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
  port: SpendBudgetPort,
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
    return rejectQuotaRequest(ctx, res, 400, "invalid_budget_request");
  }
  const fields = Object.keys(body);
  if (fields.length !== 1 || !("usd" in body)) {
    return rejectQuotaRequest(ctx, res, 400, "invalid_budget_request");
  }
  const usd = (body as { readonly usd?: unknown }).usd;
  if (usd !== null && typeof usd !== "string") {
    return rejectQuotaRequest(ctx, res, 400, "invalid_budget_request");
  }
  let result: { readonly status: number; readonly payload: unknown };
  try {
    result = await port.setBudget(provider, { usd });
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
 * Console이 소유하는 로그인 라우트(`/api/v1/models/oauth/<provider>/*`)로 가는 창구.
 * 플러그인은 자격·device code·폴링을 갖지 않고 모델 호스트의 응답(상태 코드와 공개 DTO)을 그대로 옮긴다.
 */
export interface LoginPort {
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
  port: LoginPort,
  service: QuotaSummarySource,
  antigravity?: Pick<AntigravityQuotaHost, "read">,
): Promise<void> {
  // 중계할 때는 로컬 출처로 바뀐다. 그 전에 원 요청의 리스너·출처를 반드시 확인한다.
  const local = ctx.host.isLocalCliRequest(req);
  if (provider !== "codex" && (action === "auth" || action === "logout") && !local) {
    return rejectQuotaRequest(ctx, res, 403, "local_only");
  }
  if (!loginActionsOf(provider).includes(action)) {
    return rejectQuotaRequest(ctx, res, 404, "not_found");
  }
  let request: { readonly loginId?: string; readonly body?: Record<string, unknown> };
  if (action === "status" || action === "auth") {
    if (req.method !== "GET") {
      return rejectQuotaRequest(ctx, res, 405, "method_not_allowed");
    }
    if (!ctx.host.security.isTerminalAuthorized(req)) {
      return rejectQuotaRequest(ctx, res, 401, "unauthorized");
    }
    const loginId = new URL(req.url ?? "/", "http://localhost").searchParams.get("loginId");
    if (action === "auth") request = {};
    else if (!isLoginId(loginId)) {
      return rejectQuotaRequest(ctx, res, 400, "invalid_login_id");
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
      return rejectQuotaRequest(ctx, res, 400, "invalid_login_request");
    }
    const fields = Object.keys(body);
    if (action === "paste") {
      // 코드는 응답·오류에 되돌려 싣지 않는다. 모양은 모델 호스트가 판정한다.
      if (fields.length !== 2 || !isLoginId(body.loginId) || typeof body.code !== "string") {
        return rejectQuotaRequest(ctx, res, 400, "invalid_login_request");
      }
      request = { body: { loginId: body.loginId, code: body.code } };
    } else if (action === "cancel") {
      if (fields.length !== 1 || !isLoginId(body.loginId)) {
        return rejectQuotaRequest(ctx, res, 400, "invalid_login_id");
      }
      request = { body: { loginId: body.loginId } };
    } else if (action === "logout" && provider === "antigravity") {
      const confirmation = parseCliLogout(body);
      if (!confirmation) {
        return rejectQuotaRequest(ctx, res, 400, "invalid_login_request");
      }
      request = { body: confirmation };
    } else if (action === "start" && provider !== "claude") {
      const taken = takeLoginMethod(body);
      if (!taken || (provider === "codex" ? !parseCodexMutation(action, taken.body) : Object.keys(taken.body).length !== 0)) {
        return rejectQuotaRequest(ctx, res, 400, "invalid_login_request");
      }
      // 원격 브라우저는 이 컴퓨터의 localhost로 돌아올 수 없고, 여기서 열린 브라우저도 볼 수 없다.
      const method = local ? taken.method : "code";
      request = { body: { ...taken.body, ...(method ? { method } : {}) } };
    } else if (provider !== "antigravity") {
      if (!parseCodexMutation(action, body) || (provider === "claude" && action === "logout" && !body.id)) {
        return rejectQuotaRequest(ctx, res, 400, "invalid_login_request");
      }
      request = { body };
    } else {
      if (fields.length !== 0) {
        return rejectQuotaRequest(ctx, res, 400, "invalid_login_request");
      }
      request = { body: {} };
    }
  }
  let result: { readonly status: number; readonly payload: unknown };
  try {
    result = await port.call(provider, action, request);
  } catch {
    ctx.host.http.writeJson(res, 502, { error: "login_unavailable" });
    return;
  }
  if (provider !== "antigravity" && (action === "logout" || action === "select") && result.status === 200) {
    const summary = action === "logout" && !request.body?.id
      ? await service.getSummary() : await service.getSummary({ stale: true });
    ctx.host.http.writeJson(res, 200, withAntigravityCache(summary, antigravity));
    return;
  }
  ctx.host.http.writeJson(res, result.status, result.payload);
}
