import type { QuotaRouteContext } from "../host/index.js";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { QuotaService } from "@fleet-console/ai-gateway";
import { describe, expect, it, vi } from "vitest";

import { handleConnect, handleProviderLogin, handleSummary } from "../host/handlers.js";
import { PROVIDER_ORDER_DEFAULT, sanitizeProviderOrder, shiftProviderOrder } from "@fleet-console/protocol/features/quota/shared/provider-order";
import type { LoginGateway, SettingsSerializer } from "../host/handlers.js";

function createSerializer(): SettingsSerializer {
  let chain = Promise.resolve();
  return <T>(objectiveRecord: () => Promise<T>) => {
    const result = chain.then(objectiveRecord, objectiveRecord);
    chain = result.then(() => undefined, () => undefined);
    return result;
  };
}

function harness(
  method: string,
  url = "/api/v1/quota/summary",
  body: unknown = null,
  contentType = "application/json",
) {
  const writes: Array<{ status: number; payload: unknown }> = [];
  const writeJson = vi.fn(async () => {});
  const readJson = vi.fn(async (): Promise<Record<string, unknown>> => ({ claudeConnected: true }));
  const ctx = {
    host: {
      security: { isTerminalAuthorized: () => true },
      storage: { read: readJson, write: writeJson },
      http: {
        readJsonBody: async () => body,
        writeJson: (_res: unknown, status: number, payload: unknown) => writes.push({ status, payload }),
      },
    },
  } as unknown as QuotaRouteContext;
  const req = {
    method,
    url,
    headers: { host: "localhost", "content-type": contentType },
  } as IncomingMessage;
  const service = {
    getSummary: vi.fn(async () => ({
      providers: {
        claude: { status: "ok", windows: [{ id: "session", usedPercent: 1 }], fetchedAt: 10 },
        codex: { status: "signed_out" },
      },
    })),
  } as unknown as QuotaService;
  return {
    ctx,
    req,
    res: {} as ServerResponse,
    service,
    serializeSettings: createSerializer(),
    writes,
    readJson,
    writeJson,
  };
}

describe("quota route handlers", () => {
  it("accepts only force=1 and emits a credential-free DTO", async () => {
    const test = harness("GET", "/api/v1/quota/summary?force=1");
    await handleSummary(test.req, test.res, test.ctx, test.service);
    expect(test.service.getSummary).toHaveBeenCalledWith({ force: true });
    const json = JSON.stringify(test.writes[0]?.payload);
    expect(json).not.toMatch(/accessToken|access_token|account_id|Users|\\\\Users/);
  });

  it("ignores manual-only providers on forceProvider in summary requests", async () => {
    const test = harness("GET", "/api/v1/quota/summary?forceProvider=antigravity");
    await handleSummary(test.req, test.res, test.ctx, test.service);
    expect(test.service.getSummary).toHaveBeenCalledWith({ force: false });
  });

  it("guards the settings-writing connect route with method, auth, and media-type gates", async () => {
    const request = { provider: "claude", connected: true };
    const wrongMethod = harness("GET", "/api/v1/quota/connect", request);
    await handleConnect(wrongMethod.req, wrongMethod.res, wrongMethod.ctx, wrongMethod.service, wrongMethod.serializeSettings);
    expect(wrongMethod.writes).toEqual([{ status: 405, payload: { error: "method_not_allowed" } }]);

    const wrongType = harness("POST", "/api/v1/quota/connect", request, "text/plain");
    await handleConnect(wrongType.req, wrongType.res, wrongType.ctx, wrongType.service, wrongType.serializeSettings);
    expect(wrongType.writes).toEqual([{ status: 415, payload: { error: "unsupported_media_type" } }]);

    const unauthorized = harness("POST", "/api/v1/quota/connect", request);
    (unauthorized.ctx.host.security as unknown as { isTerminalAuthorized: () => boolean }).isTerminalAuthorized = () => false;
    await handleConnect(unauthorized.req, unauthorized.res, unauthorized.ctx, unauthorized.service, unauthorized.serializeSettings);
    expect(unauthorized.writes).toEqual([{ status: 401, payload: { error: "unauthorized" } }]);
    expect(unauthorized.writeJson).not.toHaveBeenCalled();

    const pending = harness("POST", "/api/v1/quota/connect", request);
    pending.writeJson.mockRejectedValue(new Error("quota_migration_pending"));
    await handleConnect(pending.req, pending.res, pending.ctx, pending.service, pending.serializeSettings);
    expect(pending.writes).toEqual([{ status: 409, payload: { error: "quota_migration_pending" } }]);
    expect(pending.service.getSummary).not.toHaveBeenCalled();
  });

  it("forwards provider sign-in calls to Console only for authorized callers", async () => {
    // 프록시는 서버 자신의 Origin으로 Gateway를 부른다 — 브라우저 호출자를 거르는 문은 이 라우트뿐이다.
    const gateway = { call: vi.fn(async () => ({ status: 200, payload: { signedIn: false } })) } satisfies LoginGateway;
    for (const [method, url, action] of [
      ["POST", "/api/v1/quota/xai/logout", "logout"],
      ["GET", "/api/v1/quota/codex/status?loginId=abc", "status"],
    ] as const) {
      const denied = harness(method, url, {});
      (denied.ctx.host.security as unknown as { isTerminalAuthorized: () => boolean }).isTerminalAuthorized = () => false;
      await handleProviderLogin(denied.req, denied.res, denied.ctx, "xai", action, gateway, denied.service);
      expect(denied.writes).toEqual([{ status: 401, payload: { error: "unauthorized" } }]);
    }
    expect(gateway.call).not.toHaveBeenCalled();

    const allowed = harness("POST", "/api/v1/quota/xai/logout", {});
    await handleProviderLogin(allowed.req, allowed.res, allowed.ctx, "xai", "logout", gateway, allowed.service);
    expect(gateway.call).toHaveBeenCalledWith("xai", "logout", { body: {} });
    expect(allowed.writes[0]?.status).toBe(200);
  });
});

describe("Claude sign-in through the quota routes", () => {
  it("passes a pasted code to Console, and has no logout for Claude", async () => {
    // Claude 로그아웃은 터미널 로그인까지 끊는다 — 직접 부른 요청도 Gateway까지 가지 않는다.
    const gateway = { call: vi.fn(async () => ({ status: 200, payload: { accepted: true } })) } satisfies LoginGateway;
    const logout = harness("POST", "/api/v1/quota/claude/logout", {});
    await handleProviderLogin(logout.req, logout.res, logout.ctx, "claude", "logout", gateway, logout.service);
    expect(logout.writes).toEqual([{ status: 404, payload: { error: "not_found" } }]);
    const paste = harness("POST", "/api/v1/quota/claude/paste", { loginId: "id", code: "abc#def" });
    await handleProviderLogin(paste.req, paste.res, paste.ctx, "claude", "paste", gateway, paste.service);
    expect(gateway.call).toHaveBeenCalledWith("claude", "paste", { body: { loginId: "id", code: "abc#def" } });
    const other = harness("POST", "/api/v1/quota/codex/paste", { loginId: "id", code: "abc#def" });
    await handleProviderLogin(other.req, other.res, other.ctx, "codex", "paste", gateway, other.service);
    expect(other.writes[0]?.status).toBe(404);
    expect(gateway.call).toHaveBeenCalledTimes(1);
  });
});

describe("provider order", () => {
  it("drops unknown ids, keeps the saved sequence, and appends missing providers in the default order", () => {
    expect(sanitizeProviderOrder(["gemini", "retired", "gemini", "claude"])).toEqual([
      "gemini",
      "claude",
      "anthropic",
      "codex",
      "xai",
      "muse-code",
      "opencode",
      "antigravity",
    ]);
    expect(sanitizeProviderOrder(undefined)).toEqual([...PROVIDER_ORDER_DEFAULT]);
    expect(sanitizeProviderOrder({ providerOrder: ["codex"] })).toEqual([...PROVIDER_ORDER_DEFAULT]);
  });

  it("moves a provider one step and leaves the ends alone", () => {
    expect(shiftProviderOrder(["claude", "gemini", "codex"], "gemini", -1)).toEqual([
      "gemini",
      "claude",
      "codex",
      "anthropic",
      "xai",
      "muse-code",
      "opencode",
      "antigravity",
    ]);
    expect(shiftProviderOrder(PROVIDER_ORDER_DEFAULT, "claude", -1)).toEqual([...PROVIDER_ORDER_DEFAULT]);
    expect(shiftProviderOrder(PROVIDER_ORDER_DEFAULT, "antigravity", 1)).toEqual([...PROVIDER_ORDER_DEFAULT]);
  });
});
