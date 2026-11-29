import { describe, expect, it, vi } from "vitest";

import { fetchCodexUsage, parseCodexCreditBalance, parseCodexUsage } from "../../../src/upstream/codex/quota.js";

/** 실계정 응답(2026-11-30)의 모양만 본뜬 합성 값이다. 잔액·계정 값은 실제가 아니다. */
const USAGE = {
  plan_type: "pro",
  rate_limit: {
    primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: 1_800_000_000 },
    secondary_window: { used_percent: 40, limit_window_seconds: 604_800, reset_at: 1_800_500_000 },
  },
  credits: {
    has_credits: true,
    unlimited: false,
    overage_limit_reached: false,
    balance: "1234.5600000000",
    approx_local_messages: [10, 20],
    approx_cloud_messages: [5, 8],
  },
};

describe("Codex credit balance", () => {
  it("carries the balance as the upstream decimal string", () => {
    expect(parseCodexUsage(USAGE).creditBalance).toEqual({ unlimited: false, balance: "1234.5600000000" });
  });

  it("reports unlimited without a balance and keeps the overage flag", () => {
    expect(parseCodexCreditBalance({ has_credits: true, unlimited: true, balance: null })).toEqual({ unlimited: true });
    expect(parseCodexCreditBalance({ has_credits: true, unlimited: false, balance: "0", overage_limit_reached: true }))
      .toEqual({ unlimited: false, balance: "0", overageLimitReached: true });
  });

  it("omits accounts without credits and malformed balances", () => {
    expect(parseCodexCreditBalance(undefined)).toBeUndefined();
    expect(parseCodexCreditBalance({ has_credits: false, unlimited: false, balance: "0" })).toBeUndefined();
    expect(parseCodexCreditBalance({ has_credits: true, unlimited: false, balance: "12e9" })).toBeUndefined();
    expect(parseCodexCreditBalance({ has_credits: true, unlimited: false })).toBeUndefined();
    expect(parseCodexUsage({ ...USAGE, credits: undefined })).not.toHaveProperty("creditBalance");
  });

  it("puts the balance on the provider result from the single usage read", async () => {
    const fetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const body = String(url).endsWith("/wham/usage") ? USAGE : { available_count: 0, credits: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const result = await fetchCodexUsage({ accessToken: "synthetic" }, { fetch: fetch as typeof globalThis.fetch, now: () => 7 });
    expect(result).toMatchObject({ status: "ok", plan: "Pro 20x", creditBalance: { unlimited: false, balance: "1234.5600000000" } });
    // 표시 전용: 크레딧을 쓰게 하는 쓰기 요청은 없다.
    expect(fetch.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
  });
});
