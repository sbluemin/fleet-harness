import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { QuotaRouteContext } from "../host/index.js";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ProviderDto, QuotaService } from "@fleet-console/models";
import { ANTIGRAVITY_POLL_INTERVAL_MS } from "@fleet-console/protocol/features/models/shared/quota";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ANTIGRAVITY_CACHE_FILE_NAME,
  ANTIGRAVITY_MAX_WINDOWS,
  createAntigravityQuotaCache,
  createAntigravityQuotaCacheStore,
  resolveAntigravityCacheScopeKey,
  type AntigravityLastGood,
  type AntigravityQuotaCacheStore,
} from "../host/antigravity-cache.js";
import { createQuotaFeature } from "../host/index.js";
import { handleAntigravityRefresh, handleConnect, handleProviderLogin, handleSpendBudget, handleSummary } from "../host/handlers.js";
import { PROVIDER_ORDER_DEFAULT, sanitizeProviderOrder, shiftProviderOrder } from "@fleet-console/protocol/features/quota/shared/provider-order";
import type { LoginPort, SettingsSerializer, SpendBudgetPort } from "../host/handlers.js";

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
      isLocalCliRequest: () => true,
      getClaudeAccounts: () => ({
        auth: async () => ({ status: "signed_in", accountId: "aa1122334455" }),
        list: async () => ({ selectedId: "aa1122334455", rows: [{ id: "aa1122334455" }, { id: "bb1122334455" }] }),
      }),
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

  it("ignores host-read providers (Antigravity) on forceProvider in summary requests", async () => {
    const test = harness("GET", "/api/v1/quota/summary?forceProvider=antigravity");
    await handleSummary(test.req, test.res, test.ctx, test.service);
    expect(test.service.getSummary).toHaveBeenCalledWith({ force: false });
  });

  it("guards the settings-writing connect route with method, auth, and media-type gates", async () => {
    const request = { provider: "claude", connected: true, id: "aa1122334455" };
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

    const stale = harness("POST", "/api/v1/quota/connect", { ...request, id: "bb1122334455" });
    await handleConnect(stale.req, stale.res, stale.ctx, stale.service, stale.serializeSettings);
    expect(stale.writes[0]?.status).toBe(409);
    expect(stale.writeJson).not.toHaveBeenCalled();

    const own = harness("POST", "/api/v1/quota/connect", request);
    await handleConnect(own.req, own.res, own.ctx, own.service, own.serializeSettings);
    expect(own.writeJson).toHaveBeenCalledWith({ claudeAccountIds: [request.id] });
  });

  it("forwards provider sign-in calls to Console only for authorized callers", async () => {
    // 프록시는 서버 자신의 Origin으로 Gateway를 부른다 — 브라우저 호출자를 거르는 문은 이 라우트뿐이다.
    const gateway = { call: vi.fn(async () => ({ status: 200, payload: { signedIn: false } })) } satisfies LoginPort;
    for (const [method, url, action] of [
      ["POST", "/api/v1/quota/codex/logout", "logout"],
      ["GET", "/api/v1/quota/codex/status?loginId=abc", "status"],
    ] as const) {
      const denied = harness(method, url, {});
      (denied.ctx.host.security as unknown as { isTerminalAuthorized: () => boolean }).isTerminalAuthorized = () => false;
      await handleProviderLogin(denied.req, denied.res, denied.ctx, "codex", action, gateway, denied.service);
      expect(denied.writes).toEqual([{ status: 401, payload: { error: "unauthorized" } }]);
    }
    expect(gateway.call).not.toHaveBeenCalled();

    const allowed = harness("POST", "/api/v1/quota/codex/logout", {});
    await handleProviderLogin(allowed.req, allowed.res, allowed.ctx, "codex", "logout", gateway, allowed.service);
    expect(gateway.call).toHaveBeenCalledWith("codex", "logout", { body: {} });
    expect(allowed.writes[0]?.status).toBe(200);

    // 잘못된 새 요청을 빈 요청으로 중계하면 엉뚱한 1번 계정이 해제된다.
    gateway.call.mockClear();
    const invalid = harness("POST", "/api/v1/quota/codex/logout", { id: "" });
    await handleProviderLogin(invalid.req, invalid.res, invalid.ctx, "codex", "logout", gateway, invalid.service);
    expect(invalid.writes[0]?.status).toBe(400);
    expect(gateway.call).not.toHaveBeenCalled();
    const select = harness("POST", "/api/v1/quota/codex/select", { id: "additional" });
    await handleProviderLogin(select.req, select.res, select.ctx, "codex", "select", gateway, select.service);
    expect(gateway.call).toHaveBeenCalledWith("codex", "select", { body: { id: "additional" } });
    expect(select.service.getSummary).toHaveBeenCalledTimes(1);
  });

  it("forwards budget saves and clears to the gateway and returns the refreshed summary", async () => {
    const gateway = { setBudget: vi.fn(async () => ({ status: 200, payload: { ok: true } })) } satisfies SpendBudgetPort;
    for (const [provider, body] of [
      ["anthropic", { usd: "10" }],
      ["anthropic", { usd: null }],
    ] as const) {
      const test = harness("POST", `/api/v1/quota/${provider}-budget`, body);
      await handleSpendBudget(test.req, test.res, test.ctx, provider, gateway, test.service);
      expect(gateway.setBudget).toHaveBeenCalledWith(provider, body);
      expect(test.writes[0]?.status).toBe(200);
      expect(test.service.getSummary).toHaveBeenCalledTimes(1);
    }

    const bad = harness("POST", "/api/v1/quota/anthropic-budget", { usd: 10 });
    await handleSpendBudget(bad.req, bad.res, bad.ctx, "anthropic", gateway, bad.service);
    expect(bad.writes).toEqual([{ status: 400, payload: { error: "invalid_budget_request" } }]);
    expect(gateway.setBudget).toHaveBeenCalledTimes(2);
  });
});

describe("Claude sign-in through the quota routes", () => {
  it("preserves paste and refuses unconfirmed or remote CLI actions before proxying", async () => {
    const gateway = { call: vi.fn(async () => ({ status: 200, payload: { accepted: true } })) } satisfies LoginPort;
    const confirmation = { confirmed: true, authRevision: "observed-a" };
    for (const body of [{}, { confirmed: true }, { ...confirmation, extra: true }]) {
      const logout = harness("POST", "/api/v1/quota/claude/logout", body);
      await handleProviderLogin(logout.req, logout.res, logout.ctx, "claude", "logout", gateway, logout.service);
      expect(logout.writes[0]?.status).toBe(400);
    }
    for (const action of ["auth", "logout", "start"] as const) {
      const local = harness(action === "auth" ? "GET" : "POST", `/api/v1/quota/antigravity/${action}`, action === "logout" ? confirmation : {});
      const remote = { host: { ...local.ctx.host, isLocalCliRequest: () => false } };
      await handleProviderLogin(local.req, local.res, remote, "antigravity", action, gateway, local.service);
      expect(local.writes[0]?.status).toBe(403);
    }
    const paste = harness("POST", "/api/v1/quota/claude/paste", { loginId: "id", code: "abc#def" });
    await handleProviderLogin(paste.req, paste.res, paste.ctx, "claude", "paste", gateway, paste.service);
    expect(gateway.call).toHaveBeenCalledWith("claude", "paste", { body: { loginId: "id", code: "abc#def" } });
    const other = harness("POST", "/api/v1/quota/codex/paste", { loginId: "id", code: "abc#def" });
    await handleProviderLogin(other.req, other.res, other.ctx, "codex", "paste", gateway, other.service);
    expect(other.writes[0]?.status).toBe(404);
    expect(gateway.call).toHaveBeenCalledTimes(1);
    const confirmed = harness("POST", "/api/v1/quota/antigravity/logout", confirmation);
    await handleProviderLogin(confirmed.req, confirmed.res, confirmed.ctx, "antigravity", "logout", gateway, confirmed.service);
    expect(gateway.call).toHaveBeenLastCalledWith("antigravity", "logout", { body: confirmation });
  });
});

describe("provider order", () => {
  it("drops unknown ids, keeps the saved sequence, and appends missing providers in the default order", () => {
    expect(sanitizeProviderOrder(["gemini", "retired", "gemini", "claude"])).toEqual([
      "claude",
      "anthropic",
      "codex",
      "antigravity",
    ]);
    expect(sanitizeProviderOrder(undefined)).toEqual([...PROVIDER_ORDER_DEFAULT]);
    expect(sanitizeProviderOrder({ providerOrder: ["codex"] })).toEqual([...PROVIDER_ORDER_DEFAULT]);
  });

  it("moves a provider one step and leaves the ends alone", () => {
    expect(shiftProviderOrder(["claude", "anthropic", "codex"], "anthropic", -1)).toEqual([
      "anthropic",
      "claude",
      "codex",
      "antigravity",
    ]);
    expect(shiftProviderOrder(PROVIDER_ORDER_DEFAULT, "claude", -1)).toEqual([...PROVIDER_ORDER_DEFAULT]);
    expect(shiftProviderOrder(PROVIDER_ORDER_DEFAULT, "antigravity", 1)).toEqual([...PROVIDER_ORDER_DEFAULT]);
  });
});

describe("antigravity auto poll, manual refresh, and cache separation", () => {
  const tempDirs: string[] = [];
  const makeTempDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-agy-quota-"));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps passive and global-force summary reads at 0 CLI calls and invokes the reader once only on explicit refresh", async () => {
    const T = 1_760_000_000_000;
    const dataDir = makeTempDir();
    const store = createAntigravityQuotaCacheStore({ dataDir });
    const scopeKey = resolveAntigravityCacheScopeKey({ platform: "darwin", homeDir: "/virtual/alice", env: {} });
    const readUsage = vi.fn(async (): Promise<ProviderDto> => ({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25 }],
      fetchedAt: T,
    }));
    const cache = createAntigravityQuotaCache({ readUsage, store, scopeKey });

    for (const url of [
      "/api/v1/quota/summary",
      "/api/v1/quota/summary?stale=1",
      "/api/v1/quota/summary?force=1",
      "/api/v1/quota/summary?forceProvider=claude",
      "/api/v1/quota/summary?forceProvider=antigravity",
    ]) {
      const test = harness("GET", url);
      await handleSummary(test.req, test.res, test.ctx, test.service, cache);
      expect(test.writes[0]?.status).toBe(200);
      const payload = test.writes[0]?.payload as { providers: Record<string, ProviderDto> };
      expect(payload.providers.antigravity).toEqual({ status: "ok" });
      expect(payload.providers.antigravity?.fetchedAt).toBeUndefined();
      expect(payload.providers.antigravity?.windows).toBeUndefined();
      if (url.includes("forceProvider=antigravity")) {
        expect(test.service.getSummary).toHaveBeenCalledWith({ force: false });
      }
    }
    expect(readUsage).toHaveBeenCalledTimes(0);

    const refresh = harness("POST", "/api/v1/quota/antigravity/refresh", {});
    await handleAntigravityRefresh(refresh.req, refresh.res, refresh.ctx, cache);
    expect(readUsage).toHaveBeenCalledTimes(1);
    expect(refresh.writes).toEqual([{
      status: 200,
      payload: { status: "ok", windows: [{ id: "session", usedPercent: 25, risk: { pressure: "ok" } }], fetchedAt: T },
    }]);
    expect((refresh.writes[0]?.payload as Record<string, unknown>).providers).toBeUndefined();

    const afterPassive = harness("GET", "/api/v1/quota/summary");
    await handleSummary(afterPassive.req, afterPassive.res, afterPassive.ctx, afterPassive.service, cache);
    const afterForce = harness("GET", "/api/v1/quota/summary?force=1");
    await handleSummary(afterForce.req, afterForce.res, afterForce.ctx, afterForce.service, cache);
    expect(readUsage).toHaveBeenCalledTimes(1);
    expect((afterPassive.writes[0]?.payload as { providers: { antigravity?: ProviderDto } }).providers.antigravity).toEqual({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25, risk: { pressure: "ok" } }],
      fetchedAt: T,
    });
    expect((afterForce.writes[0]?.payload as { providers: { antigravity?: ProviderDto } }).providers.antigravity).toEqual({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25, risk: { pressure: "ok" } }],
      fetchedAt: T,
    });
  });

  it("enforces method, auth/origin, media-type, and empty-object JSON gates on antigravity/refresh without calling the reader", async () => {
    const readUsage = vi.fn(async (): Promise<ProviderDto> => ({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25 }],
      fetchedAt: 1000,
    }));
    const cache = createAntigravityQuotaCache({ readUsage });

    const wrongMethod = harness("GET", "/api/v1/quota/antigravity/refresh", {});
    await handleAntigravityRefresh(wrongMethod.req, wrongMethod.res, wrongMethod.ctx, cache);
    expect(wrongMethod.writes).toEqual([{ status: 405, payload: { error: "method_not_allowed" } }]);

    const wrongType = harness("POST", "/api/v1/quota/antigravity/refresh", {}, "text/plain");
    await handleAntigravityRefresh(wrongType.req, wrongType.res, wrongType.ctx, cache);
    expect(wrongType.writes).toEqual([{ status: 415, payload: { error: "unsupported_media_type" } }]);

    const unauthorized = harness("POST", "/api/v1/quota/antigravity/refresh", {});
    (unauthorized.ctx.host.security as unknown as { isTerminalAuthorized: () => boolean }).isTerminalAuthorized = () => false;
    await handleAntigravityRefresh(unauthorized.req, unauthorized.res, unauthorized.ctx, cache);
    expect(unauthorized.writes).toEqual([{ status: 401, payload: { error: "unauthorized" } }]);

    for (const invalidBody of [{ extra: 1 }, [], null, "bad"]) {
      const bad = harness("POST", "/api/v1/quota/antigravity/refresh", invalidBody);
      await handleAntigravityRefresh(bad.req, bad.res, bad.ctx, cache);
      expect(bad.writes).toEqual([{ status: 400, payload: { error: "invalid_refresh_request" } }]);
    }

    expect(readUsage).toHaveBeenCalledTimes(0);
  });

  it("clears persisted account data and rejects a late agy response after CLI logout", async () => {
    const clear = vi.fn();
    const write = vi.fn();
    let release!: (value: ProviderDto) => void;
    const cache = createAntigravityQuotaCache({
      scopeKey: "fake", store: { read: () => undefined, write, clear },
      readUsage: () => new Promise((resolve) => { release = resolve; }),
    });
    const old = cache.refresh();
    await cache.syncAuth(false);
    release({ status: "ok", windows: [{ id: "session", usedPercent: 40 }], fetchedAt: 10 });
    expect(await old).toEqual({ status: "signed_out" });
    expect(cache.readForRouting()).toEqual({ status: "signed_out" });
    await cache.dispose();
    expect(clear).toHaveBeenCalledWith("fake");
    expect(write).not.toHaveBeenCalled();
  });

  it("polls every 15 minutes through the same single-flight read as manual refresh, never blocks summary reads, and stops on dispose", async () => {
    vi.useFakeTimers();
    try {
      const T = Date.now();
      const flights: Array<{ signal: AbortSignal; release: (value: ProviderDto) => void }> = [];
      const readUsage = vi.fn((signal: AbortSignal) => new Promise<ProviderDto>((resolve) => {
        flights.push({ signal, release: resolve });
      }));
      const ok = (fetchedAt: number): ProviderDto => ({ status: "ok", windows: [{ id: "session", usedPercent: 25 }], fetchedAt });
      const cache = createAntigravityQuotaCache({ readUsage, now: () => Date.now() });

      // 캐시가 없으면 시작하자마자 한 번 읽고, 그동안 누른 수동 새로고침은 같은 조회에 합류한다.
      cache.start();
      expect(readUsage).toHaveBeenCalledTimes(1);
      const r1 = harness("POST", "/api/v1/quota/antigravity/refresh", {});
      const r2 = harness("POST", "/api/v1/quota/antigravity/refresh", {});
      const p1 = handleAntigravityRefresh(r1.req, r1.res, r1.ctx, cache);
      const p2 = handleAntigravityRefresh(r2.req, r2.res, r2.ctx, cache);

      // 진행 중에도 summary 캐시 읽기는 대기하거나 추가 CLI 호출을 만들지 않는다.
      const duringFlight = harness("GET", "/api/v1/quota/summary");
      await handleSummary(duringFlight.req, duringFlight.res, duringFlight.ctx, duringFlight.service, cache);
      expect((duringFlight.writes[0]?.payload as { providers: { antigravity?: ProviderDto } }).providers.antigravity).toEqual({ status: "ok" });
      expect(readUsage).toHaveBeenCalledTimes(1);

      flights[0]!.release(ok(T));
      await Promise.all([p1, p2]);
      const expected = [{ status: 200, payload: { status: "ok", windows: [{ id: "session", usedPercent: 25, risk: { pressure: "ok" } }], fetchedAt: T } }];
      expect(r1.writes).toEqual(expected);
      expect(r2.writes).toEqual(expected);
      expect(readUsage).toHaveBeenCalledTimes(1);

      // 다음 자동 조회는 마지막 조회가 끝난 때부터 15분 뒤다.
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_POLL_INTERVAL_MS - 1);
      expect(readUsage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(readUsage).toHaveBeenCalledTimes(2);

      // 종료는 진행 중인 CLI 조회를 중단시키고, 그 뒤로는 타이머도 수동 새로고침도 CLI를 부르지 않는다.
      const disposed = cache.dispose();
      expect(flights[1]!.signal.aborted).toBe(true);
      flights[1]!.release({ status: "error", message: "antigravity_timeout" });
      await disposed;
      await cache.refresh();
      await vi.advanceTimersByTimeAsync(4 * ANTIGRAVITY_POLL_INTERVAL_MS);
      expect(readUsage).toHaveBeenCalledTimes(2);

      // 마지막 성공이 15분 안이면 시작 즉시 읽지 않고 남은 시간 뒤에 읽는다.
      const recent = createAntigravityQuotaCache({
        readUsage,
        store: { read: () => ({ status: "ok", windows: [{ id: "session", usedPercent: 25 }], fetchedAt: Date.now() - 10 * 60_000 }), write: () => {} },
        scopeKey: "scope-recent",
        now: () => Date.now(),
      });
      recent.start();
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
      expect(readUsage).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(readUsage).toHaveBeenCalledTimes(3);
      flights[2]!.release(ok(Date.now()));
      await recent.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves prior windows as stale across failures, forgets on auth loss, persists period without risk, and separates cache from quota.json", async () => {
    const T1 = 1_760_000_002_000;
    const HOUR_MS = 3_600_000;
    const FIVE_HOUR_MS = 5 * HOUR_MS;
    const resetsAt = T1 + 2 * HOUR_MS;
    const period = { durationMs: FIVE_HOUR_MS, durationBasis: "upstream" as const, startsAt: resetsAt - FIVE_HOUR_MS, startsAtBasis: "derived" as const };
    let clock = T1;
    const dataDir = makeTempDir();
    const store = createAntigravityQuotaCacheStore({ dataDir });
    const scopeA = resolveAntigravityCacheScopeKey({ platform: "win32", homeDir: "C:\\Users\\alice", env: {} });
    const scopeB = resolveAntigravityCacheScopeKey({ platform: "linux", homeDir: "/home/alice", env: { WSL_DISTRO_NAME: "Ubuntu" } });

    const readUsage = vi.fn<() => Promise<ProviderDto>>()
      .mockResolvedValueOnce({ status: "ok", windows: [{ id: "session", usedPercent: 25, resetsAt, period }], fetchedAt: T1 })
      .mockResolvedValueOnce({ status: "error", message: "antigravity_unsupported_version" })
      .mockResolvedValueOnce({ status: "error", message: "arbitrary CLI text or Bearer secret-token /Users/alice alice@example.com" })
      .mockRejectedValueOnce(new Error("spawn failed at /Users/alice/bin/agy"));
    const cacheA = createAntigravityQuotaCache({ readUsage, store, scopeKey: scopeA, now: () => clock });
    const expectedWindow = {
      id: "session",
      usedPercent: 25,
      resetsAt,
      period,
      risk: {
        cadence: "session",
        elapsedFraction: 0.6,
        paceRatio: 0.42,
        recoveryHalfLifeMs: FIVE_HOUR_MS / 2,
        pressure: "ok",
      },
    };

    const okRes = harness("POST", "/api/v1/quota/antigravity/refresh", {});
    await handleAntigravityRefresh(okRes.req, okRes.res, okRes.ctx, cacheA);
    expect(okRes.writes[0]?.payload).toEqual({
      status: "ok",
      windows: [expectedWindow],
      fetchedAt: T1,
    });

    // 라우팅 경로는 risk 없는 원시 창(period 포함)을 받으며, 리셋이 지난 창도 미리 걷어내지 않는다.
    expect(cacheA.readForRouting()).toEqual({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25, resetsAt, period }],
      fetchedAt: T1,
    });
    clock = resetsAt;
    expect(cacheA.readForRouting()).toEqual({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25, resetsAt, period }],
      fetchedAt: T1,
    });
    clock = T1;
    expect(readUsage).toHaveBeenCalledTimes(1);

    // 알려진 agy 오류 코드는 유지하되 남은 창이 있으면 stale로 통일하고 fetchedAt=T1 기준 risk를 계산한다.
    const knownErrRes = harness("POST", "/api/v1/quota/antigravity/refresh", {});
    await handleAntigravityRefresh(knownErrRes.req, knownErrRes.res, knownErrRes.ctx, cacheA);
    expect(knownErrRes.writes[0]?.payload).toEqual({
      status: "stale",
      message: "antigravity_unsupported_version",
      windows: [expectedWindow],
      fetchedAt: T1,
    });

    // 목록 밖의 임의 CLI 문자열은 정규식 통과 여부와 무관하게 고정 오류 코드로 매핑 + stale 유지.
    const errDtoRes = harness("POST", "/api/v1/quota/antigravity/refresh", {});
    await handleAntigravityRefresh(errDtoRes.req, errDtoRes.res, errDtoRes.ctx, cacheA);
    expect(errDtoRes.writes[0]?.payload).toEqual({
      status: "stale",
      message: "antigravity_refresh_failed",
      windows: [expectedWindow],
      fetchedAt: T1,
    });
    expect(JSON.stringify(errDtoRes.writes[0]?.payload)).not.toMatch(/arbitrary|Bearer|secret-token|Users|alice@example\.com/);

    // 예외: 이전 windows와 fetchedAt=T1을 stale로 유지.
    const errThrowRes = harness("POST", "/api/v1/quota/antigravity/refresh", {});
    await handleAntigravityRefresh(errThrowRes.req, errThrowRes.res, errThrowRes.ctx, cacheA);
    expect(errThrowRes.writes[0]?.payload).toEqual({
      status: "stale",
      message: "antigravity_refresh_failed",
      windows: [expectedWindow],
      fetchedAt: T1,
    });

    const stale = { status: "stale", fetchedAt: T1, windows: [{ id: "session" }] };
    expect(cacheA.readForRouting()).toEqual(stale);

    // 리셋 시각이 지나면 stale은 창 없는 error로 강등된다.
    clock = resetsAt;
    expect(cacheA.read()).toEqual({ status: "error", message: "antigravity_refresh_failed" });
    clock = T1;

    // 캐시 파일은 quota.json과 분리되며 period는 저장하되 risk·경로·토큰·오류 문자열은 저장하지 않는다.
    const cacheFile = path.join(dataDir, ANTIGRAVITY_CACHE_FILE_NAME);
    expect(fs.existsSync(cacheFile)).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "quota.json"))).toBe(false);
    const persistedRaw = fs.readFileSync(cacheFile, "utf8");
    expect((JSON.parse(persistedRaw) as { scopes: Record<string, { windows: Array<{ period?: unknown; risk?: unknown }> }> }).scopes[scopeA]?.windows[0]).toMatchObject({
      period,
    });
    expect(persistedRaw).not.toMatch(/Users|alice|Bearer|secret-token|antigravity_refresh_failed|"risk"/);

    // 재열기(같은 환경): 디스크에서 마지막 성공값과 period를 CLI 0회로 복원하고 읽기 시점에 risk를 파생한다.
    const reopenReader = vi.fn(async (): Promise<ProviderDto> => ({ status: "error", message: "should_not_run" }));
    const reopenedA = createAntigravityQuotaCache({ readUsage: reopenReader, store, scopeKey: scopeA, now: () => clock });
    const summaryA = harness("GET", "/api/v1/quota/summary");
    await handleSummary(summaryA.req, summaryA.res, summaryA.ctx, summaryA.service, reopenedA);
    expect(reopenedA.readForRouting()).toEqual(stale);
    expect(reopenReader).toHaveBeenCalledTimes(0);
    expect((summaryA.writes[0]?.payload as { providers: { antigravity?: ProviderDto } }).providers.antigravity).toEqual({
      status: "ok",
      windows: [expectedWindow],
      fetchedAt: T1,
    });

    // 인증 상실(signed_out) 수신 시 이전 windows와 디스크 영속 캐시를 모두 비운다.
    readUsage.mockResolvedValueOnce({ status: "signed_out", message: "antigravity_login_required" });
    expect(await cacheA.refresh()).toEqual({ status: "signed_out", message: "antigravity_login_required" });
    expect(cacheA.readForRouting()).toEqual({ status: "signed_out" });
    expect(createAntigravityQuotaCache({ readUsage: reopenReader, store, scopeKey: scopeA, now: () => clock }).read()).toEqual({ status: "ok" });

    // 다른 실행 환경(예: WSL)에서는 같은 디렉터리라도 캐시가 섞이지 않는다.
    const reopenedB = createAntigravityQuotaCache({ readUsage: reopenReader, store, scopeKey: scopeB, now: () => clock });
    expect(reopenedB.read()).toEqual({ status: "ok" });
    expect(reopenReader).toHaveBeenCalledTimes(0);
  });

  it("keeps windows of unknown usage, and rejects empty, partially invalid, corrupt-period, or over-limit window payloads without truncating or bumping fetchedAt", async () => {
    const T1 = 1_760_000_003_000;
    const T2 = 1_760_000_009_000;
    const dataDir = makeTempDir();
    const store = createAntigravityQuotaCacheStore({ dataDir });
    const scopeKey = "scope-strict";
    const overLimit = Array.from({ length: ANTIGRAVITY_MAX_WINDOWS + 1 }, (_, index) => ({
      id: "model" as const,
      label: `Pool ${index}`,
      usedPercent: 10,
    }));

    const readUsage = vi.fn<() => Promise<ProviderDto>>()
      .mockResolvedValueOnce({
        status: "ok",
        plan: "Ignored",
        method: "file",
        credits: { available: 5 },
        windows: [{ id: "session", usedPercent: 25, label: "Gemini 4", resetsAt: T1 + 3_600_000 }],
        fetchedAt: T1,
      })
      .mockResolvedValueOnce({ status: "ok", windows: [], fetchedAt: T2 })
      .mockResolvedValueOnce({
        status: "ok",
        windows: [
          { id: "session", usedPercent: 50 },
          { id: "model", usedPercent: 150 },
        ],
        fetchedAt: T2,
      })
      .mockResolvedValueOnce({ status: "ok", windows: overLimit, fetchedAt: T2 })
      .mockResolvedValueOnce({
        status: "ok",
        windows: [{ id: "session", usedPercent: 25, period: { durationMs: -1, durationBasis: "upstream" } }],
        fetchedAt: T2,
      })
      .mockResolvedValueOnce({ status: "ok", windows: [{ id: "weekly", label: "Gemini 4" }, { id: "session", usedPercent: 40 }], fetchedAt: T2 });

    const cache = createAntigravityQuotaCache({ readUsage, store, scopeKey, now: () => T2 });

    // 필요한 쿼터 창 필드와 fetchedAt만 저장한다(CLI가 만들지 않는 plan/credits/method 등은 제외).
    const first = await cache.refresh();
    expect(first).toEqual({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25, label: "Gemini 4", resetsAt: T1 + 3_600_000, risk: { pressure: "ok" } }],
      fetchedAt: T1,
    });

    // 빈 배열·일부 잘못된 창·버킷 수 초과·손상된 period는 모두 전체 거절하며 이전 windows와 fetchedAt=T1을 stale로 유지.
    for (let i = 0; i < 4; i += 1) {
      const rejected = await cache.refresh();
      expect(rejected).toEqual({
        status: "stale",
        message: "antigravity_invalid_response",
        windows: [{ id: "session", usedPercent: 25, label: "Gemini 4", resetsAt: T1 + 3_600_000, risk: { pressure: "ok" } }],
        fetchedAt: T1,
      });
    }

    // 디스크에도 부분 성공이나 T2가 덮어쓰이지 않았는지 재열기로 확인.
    const reopened = createAntigravityQuotaCache({ readUsage, store, scopeKey, now: () => T2 });
    expect(reopened.read()).toEqual(first);
    // 모든 창이 만료된 뒤 재열기하면 만료된 창을 노출하지 않는다.
    expect(createAntigravityQuotaCache({ readUsage, store, scopeKey, now: () => T1 + 3_600_000 }).read()).toEqual({ status: "ok" });

    // 사용률을 모르는 창(`usedPercent` 없음)은 risk 없이 성공으로 저장되고 그대로 복원된다.
    const partial = await cache.refresh();
    expect(partial).toEqual({
      status: "ok",
      windows: [{ id: "weekly", label: "Gemini 4" }, { id: "session", usedPercent: 40, risk: { pressure: "ok" } }],
      fetchedAt: T2,
    });
    expect(createAntigravityQuotaCache({ readUsage, store, scopeKey, now: () => T2 }).read()).toEqual(partial);
  });

  it("serializes cache persistence writes and wires the exact POST refresh route in createQuotaFeature", async () => {
    const writeLog: number[] = [];
    const store: AntigravityQuotaCacheStore = {
      read: () => undefined,
      async write(_scopeKey: string, value: AntigravityLastGood) {
        await new Promise((resolve) => setTimeout(resolve, value.fetchedAt === 100 ? 15 : 1));
        writeLog.push(value.fetchedAt);
      },
    };
    const readUsage = vi.fn<() => Promise<ProviderDto>>()
      .mockResolvedValueOnce({ status: "ok", windows: [{ id: "session", usedPercent: 10 }], fetchedAt: 100 })
      .mockResolvedValueOnce({ status: "ok", windows: [{ id: "session", usedPercent: 40 }], fetchedAt: 200 });

    const feature = createQuotaFeature({
      isLocalCliRequest: () => true,
      getClaudeAccounts: () => ({
        auth: async () => ({ status: "signed_in", accountId: "aa1122334455" }),
        list: async () => ({ selectedId: "aa1122334455", rows: [{ id: "aa1122334455" }, { id: "bb1122334455" }] }),
      }),
      server: { origin: () => "http://127.0.0.1:1" },
      storage: { read: async () => ({}), write: async () => {} },
      antigravityCache: store,
      antigravityScopeKey: "scope-test",
      readAntigravityUsage: readUsage,
      http: {
        readJsonBody: async <T = unknown>() => ({} as T),
        writeJson: () => {},
        securityHeaders: () => ({}),
      },
      security: {
        validateHost: () => true,
        isTerminalAuthorized: () => true,
        isLockAuthorized: () => false,
        isWriteAdmitted: () => true,
        expectedOrigin: () => "http://127.0.0.1:1",
      },
    });
    const refreshRoute = feature.routes.find((route) => route.path === "/api/v1/quota/antigravity/refresh");
    expect(refreshRoute?.catalog).toEqual([{
      method: "POST",
      path: "/api/v1/quota/antigravity/refresh",
      summary: "Refresh Antigravity CLI quota now, sharing any read already running, and update its cached snapshot.",
      category: "Quota",
      gate: "origin-write",
      transport: "http",
    }]);

    const req = { method: "POST", url: "/api/v1/quota/antigravity/refresh", headers: { host: "localhost", "content-type": "application/json" } } as IncomingMessage;
    const res = {} as ServerResponse;
    expect(await refreshRoute!.handler({ req, res, pathname: "/api/v1/quota/antigravity/refresh/extra" })).toBe(false);
    expect(readUsage).toHaveBeenCalledTimes(0);

    expect(await refreshRoute!.handler({ req, res, pathname: "/api/v1/quota/antigravity/refresh" })).toBe(true);
    expect(await refreshRoute!.handler({ req, res, pathname: "/api/v1/quota/antigravity/refresh" })).toBe(true);
    expect(readUsage).toHaveBeenCalledTimes(2);
    expect(writeLog).toEqual([100, 200]);
  });
});
