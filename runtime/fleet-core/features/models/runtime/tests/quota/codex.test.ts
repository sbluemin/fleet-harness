import { describe, expect, it } from "vitest";

import { parseCodexCreditBalance, parseCodexUsage } from "../../src/quota/codex.js";

const USAGE = { rateLimits: {
  planType: "pro",
  primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_800_000_000 },
  secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 1_800_500_000 },
  credits: { hasCredits: true, unlimited: false, balance: "1234.5600000000" },
} };

describe("Codex credit balance", () => {
  it("carries the balance as the upstream decimal string", () => {
    expect(parseCodexUsage(USAGE).creditBalance).toEqual({ unlimited: false, balance: "1234.5600000000" });
  });

  it("reports unlimited without a balance and keeps the overage flag", () => {
    expect(parseCodexCreditBalance({ hasCredits: true, unlimited: true, balance: null })).toEqual({ unlimited: true });
    expect(parseCodexCreditBalance({ hasCredits: true, unlimited: false, balance: "0", overageLimitReached: true }))
      .toEqual({ unlimited: false, balance: "0", overageLimitReached: true });
  });

  it("omits accounts without credits and malformed balances", () => {
    expect(parseCodexCreditBalance(undefined)).toBeUndefined();
    expect(parseCodexCreditBalance({ hasCredits: false, unlimited: false, balance: "0" })).toBeUndefined();
    expect(parseCodexCreditBalance({ hasCredits: true, unlimited: false, balance: "12e9" })).toBeUndefined();
    expect(parseCodexCreditBalance({ hasCredits: true, unlimited: false })).toBeUndefined();
    expect(parseCodexUsage({ rateLimits: { ...USAGE.rateLimits, credits: undefined } })).not.toHaveProperty("creditBalance");
  });

});
