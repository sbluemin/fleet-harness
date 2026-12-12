import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createQuotaLastGoodStore } from "../../src/quota/last-good.js";
import { createAnthropicSpendLedger } from "../../src/quota/anthropic-ledger.js";
import { priceAnthropicTurn } from "../../src/quota/anthropic-pricing.js";
import { classifyAnthropicBlock } from "../../src/upstream/anthropic/observe.js";
import { createGeminiSpendLedger } from "../../src/quota/gemini-ledger.js";
import { budgetUsedPercent, geminiTokenPrice, spendWeekBounds } from "../../src/quota/gemini-pricing.js";
import { normalizeRoutingQuota } from "../../src/fleet/routing-quota.js";
import { createQuotaService, QUOTA_CACHE_TTL_MS } from "../../src/quota/service.js";
import { getJson } from "../../src/quota/windows.js";
import type { ProviderResult, ProviderSpend, ProviderSuccess } from "../../src/quota/types.js";

function ok(fetchedAt: number, usedPercent = 10): ProviderSuccess {
  return { status: "ok", fetchedAt, windows: [{ id: "session", usedPercent }] };
}

describe("quota service", () => {
  it("does not read Claude credentials before explicit connection", async () => {
    const fetchClaude = vi.fn(async () => ok(1));
    const service = createQuotaService({
      platform: "darwin",
      isClaudeConnected: async () => false,
      fetchClaude,
      fetchCodex: async () => ({ status: "signed_out" }),
    });
    expect((await service.getSummary()).providers.claude).toEqual({ status: "not_connected", method: "keychain" });
    expect(fetchClaude).not.toHaveBeenCalled();
  });

  it("never lets an account change opt into usage or restore a signed-out account from a late read", async () => {
    let consent = false;
    let signedOut = false;
    let answer!: (result: ProviderResult) => void;
    const fetchClaude = vi.fn(() => new Promise<ProviderResult>((resolve) => { answer = resolve; }));
    const fetchCodex = vi.fn(async () => ok(1));
    const service = createQuotaService({ isClaudeConnected: async () => consent, isClaudeSignedOut: () => signedOut, fetchClaude, fetchCodex });
    await service.syncClaudeAuth();
    expect(service.peekSummary()?.providers.claude.status).toBe("not_connected");
    expect(fetchClaude).not.toHaveBeenCalled();
    consent = true;
    const first = service.syncClaudeAuth();
    await Promise.resolve();
    signedOut = true;
    await service.syncClaudeAuth();
    answer(ok(1));
    await first;
    expect(service.peekSummary()?.providers.claude).toEqual({ status: "signed_out" });
    expect(fetchClaude).toHaveBeenCalledOnce();
    expect(fetchCodex).not.toHaveBeenCalled();
  });

  it("does not let a forced refresh join a read that a record invalidated", async () => {
    const gates: Array<(value: ProviderResult) => void> = [];
    const fetchCodex = vi.fn(() => new Promise<ProviderResult>((resolve) => { gates.push(resolve); }));
    const service = createQuotaService({
      isClaudeConnected: async () => false,
      fetchClaude: async () => ({ status: "signed_out" }),
      fetchCodex,
    });
    const first = service.getSummary({ forceProvider: "codex" });
    await Promise.resolve();
    expect(gates).toHaveLength(1);
    service.record("codex", { status: "not_connected" });
    const second = service.getSummary({ forceProvider: "codex" });
    expect(gates).toHaveLength(2);
    gates[0]?.({ status: "ok", windows: [{ id: "session", usedPercent: 1 }], fetchedAt: 1 });
    gates[1]?.({ status: "ok", windows: [{ id: "session", usedPercent: 4 }], fetchedAt: 2 });
    expect((await first).providers.codex.status).toBe("not_connected");
    expect((await second).providers.codex).toMatchObject({ status: "ok", windows: [{ usedPercent: 4 }] });
  });

  it("projects only the selected Codex connection and rejects late probes after replacement or disconnect", async () => {
    const primary = { id: "primary", primary: true, shortTag: "AAAA", connectionKey: "private-old" };
    const extra = { id: "second", primary: false, shortTag: "BBBB", connectionKey: "private-extra" };
    let roster: { revision: number; selectedId: string | null; rows: typeof primary[] } = {
      revision: 1, selectedId: primary.id, rows: [primary, extra],
    };
    let start!: () => void;
    let finish!: (result: ProviderResult) => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const delayed = new Promise<ProviderResult>((resolve) => { finish = resolve; });
    const notify = vi.fn();
    const fetchCodex = vi.fn(async (pin?: { connectionKey: string }) => {
      if (pin?.connectionKey === primary.connectionKey) {
        start();
        return delayed;
      }
      return ok(1_000, pin?.connectionKey === extra.connectionKey ? 65 : 12);
    });
    const service = createQuotaService({
      now: () => 1_000,
      isClaudeConnected: async () => true,
      fetchClaude: async () => ok(1_000, 17),
      listCodexAccounts: async () => roster,
      fetchCodex,
      onProviderStatusChanged: notify,
    });
    const first = service.getSummary();
    const joined = service.getSummary();
    await started;
    expect(fetchCodex).toHaveBeenCalledTimes(2);
    expect(service.readCachedSummary()?.summary.codexAccounts?.rows[0]?.refreshing).toBe(true);

    const replacement = { ...primary, connectionKey: "private-new" };
    roster = { revision: 2, selectedId: primary.id, rows: [replacement, extra] };
    await service.syncCodexAccounts(true);
    const refreshed = await service.getSummary();
    expect(refreshed.providers.codex.windows?.[0]?.usedPercent).toBe(12);
    expect(fetchCodex).toHaveBeenCalledTimes(3);
    notify.mockClear();
    roster = { ...roster, revision: 3, selectedId: extra.id };
    await service.syncCodexAccounts(true);
    expect(service.peekSummary()?.providers.codex.windows?.[0]?.usedPercent).toBe(65);
    expect(service.readCachedSummary()?.summary.providers.codex).toEqual(refreshed.codexAccounts?.rows[1]?.quota);
    await service.getSummary();
    expect(notify).toHaveBeenCalledTimes(1);

    roster = { revision: 4, selectedId: null, rows: [replacement] };
    await service.syncCodexAccounts(true);
    finish(ok(1_000, 99));
    for (const result of await Promise.all([first, joined, service.getSummary()])) {
      expect(result.providers.codex).toEqual({ status: "not_connected" });
      expect(result.providers.claude.windows?.[0]?.usedPercent).toBe(17);
      expect(result.codexAccounts).toMatchObject({
        revision: 4, selectedId: null, rows: [{ id: "primary", quota: { windows: [{ usedPercent: 12 }] } }],
      });
      expect(JSON.stringify(result)).not.toMatch(/connectionKey|private-/);
    }
  });

  it("uses a five-minute cache, serves an expired one without lapsed windows, supports force bypass, and single-flights", async () => {
    let now = 1_000;
    let resolveClaude: ((value: ProviderSuccess) => void) | undefined;
    const fetchClaude = vi.fn(() => new Promise<ProviderSuccess>((resolve) => { resolveClaude = resolve; }));
    const service = createQuotaService({
      now: () => now,
      isClaudeConnected: async () => true,
      fetchClaude,
      fetchCodex: async () => ({ status: "signed_out" }),
    });
    const first = service.getSummary();
    const second = service.getSummary();
    await Promise.resolve();
    resolveClaude?.({
      ...ok(now),
      windows: [
        { id: "session", usedPercent: 10, resetsAt: now + 200_000 },
        { id: "weekly", usedPercent: 30, resetsAt: now + 7 * 86_400_000 },
      ],
    });
    await Promise.all([first, second]);
    expect(fetchClaude).toHaveBeenCalledTimes(1);
    now += 299_999;
    await service.getSummary();
    expect(fetchClaude).toHaveBeenCalledTimes(1);
    expect(service.readCachedSummary()?.expired).toBe(false);
    now += 1;
    // 만료된 값도 기다림 없이 내주되, 리셋이 지난 창은 이미 틀린 수치라 빠진다.
    const cached = service.readCachedSummary();
    expect(cached?.expired).toBe(true);
    expect(cached?.summary.providers.claude.windows?.map((window) => window.id)).toEqual(["weekly"]);
    expect(fetchClaude).toHaveBeenCalledTimes(1);
    const expired = service.getSummary();
    await Promise.resolve();
    resolveClaude?.(ok(now));
    await expired;
    expect(fetchClaude).toHaveBeenCalledTimes(2);
    now += 1;
    const forced = service.getSummary({ force: true });
    await Promise.resolve();
    resolveClaude?.(ok(now));
    await forced;
    expect(fetchClaude).toHaveBeenCalledTimes(3);
    expect(service.peekSummary()?.providers.claude.fetchedAt).toBe(now);
  });

  it("force-loads only the selected provider and preserves other cached snapshots", async () => {
    let claudeCount = 0;
    let codexCount = 0;
    const fetchClaude = vi.fn(async () => ok(1, 10 + ++claudeCount));
    const fetchCodex = vi.fn(async () => ok(1, 20 + ++codexCount));
    const service = createQuotaService({
      now: () => 1_000,
      isClaudeConnected: async () => true,
      fetchClaude,
      fetchCodex,
    });
    const cached = await service.getSummary();
    const refreshed = await service.getSummary({ forceProvider: "codex" });
    expect(fetchClaude).toHaveBeenCalledTimes(1);
    expect(fetchCodex).toHaveBeenCalledTimes(2);
    expect(refreshed.providers.claude).toEqual(cached.providers.claude);
    expect(refreshed.providers.codex.windows?.[0]?.usedPercent).toBe(22);
  });

  it("keeps last-good data as stale after any failure until its windows reset, but not for routing", async () => {
    let now = 100_000;
    const fetchClaude = vi.fn()
      .mockResolvedValueOnce({
        status: "ok",
        fetchedAt: now,
        windows: [
          { id: "session", usedPercent: 41, resetsAt: now + 3_600_000 },
          { id: "weekly", usedPercent: 70, resetsAt: now + 7_200_000 },
        ],
      } satisfies ProviderSuccess)
      .mockImplementationOnce(() => getJson(async () => new Response(null, { status: 429 }), "https://quota.example/usage", {}))
      .mockResolvedValueOnce({ status: "error", message: "Credential store unavailable" })
      .mockRejectedValue(new Error("Bearer super-secret upstream unavailable"));
    const service = createQuotaService({
      now: () => now,
      isClaudeConnected: async () => true,
      fetchClaude,
      fetchCodex: async () => ({ status: "signed_out" }),
    });
    await service.getSummary();
    now += 300_000;
    const limited = (await service.getSummary()).providers.claude;
    expect(limited).toMatchObject({ status: "stale", fetchedAt: 100_000, windows: [{ usedPercent: 41 }, { usedPercent: 70 }] });
    expect(limited).not.toHaveProperty("staleReason");
    await service.getSummary();
    expect(fetchClaude).toHaveBeenCalledTimes(2);

    // 조회가 예외 대신 오류 결과를 돌려줘도 실패다. 원인 문구는 stale 값에 실린다.
    const unreadable = (await service.getSummary({ force: true })).providers.claude;
    expect(unreadable).toMatchObject({ status: "stale", message: "Credential store unavailable", windows: [{ usedPercent: 41 }, { usedPercent: 70 }] });

    // 30분이 지나도 패널에는 잇되, 배정은 낡은 값을 믿지 않는다.
    now = 100_000 + 1_800_001;
    const stale = (await service.getSummary({ force: true })).providers.claude;
    expect(stale).toMatchObject({ status: "stale", windows: [{ usedPercent: 41 }, { usedPercent: 70 }] });
    expect(stale.message).not.toContain("super-secret");
    expect(service.peekSummary()?.providers.claude.status).toBe("error");

    // 리셋이 지난 창은 빠지고, 남은 창이 없으면 오류다.
    now = 100_000 + 3_600_001;
    expect((await service.getSummary({ force: true })).providers.claude.windows).toEqual([
      expect.objectContaining({ id: "weekly", usedPercent: 70 }),
    ]);
    now = 100_000 + 7_200_001;
    const error = (await service.getSummary()).providers.claude;
    expect(error.status).toBe("error");
    expect(error).not.toHaveProperty("windows");
  });

  it("keeps an empty success from erasing the last windows and restores that snapshot after restart", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "quota-last-good-"));
    const filePath = path.join(directory, "quota-last-good.json");
    let now = 1_000_000;
    const liveReset = now + 7 * 86_400_000;
    let windows: ProviderSuccess["windows"] = [
      { id: "session", usedPercent: 12, resetsAt: now - 1_000 },
      { id: "weekly", usedPercent: 30, resetsAt: liveReset },
    ];
    let plan = "Pro";
    const fetchCodex = vi.fn(async (): Promise<ProviderSuccess> => ({
      status: "ok",
      plan,
      fetchedAt: now,
      windows,
    }));
    const open = (codexFetcher: () => Promise<ProviderResult> = fetchCodex) => createQuotaService({
      now: () => now,
      isClaudeConnected: async () => false,
      fetchClaude: async () => ({ status: "signed_out" }),
      fetchCodex: codexFetcher,
      lastGoodStore: createQuotaLastGoodStore({ filePath }),
    });
    try {
      const retiredEntry = {
        status: "ok",
        fetchedAt: now,
        plan: "Pro",
        windows: [{
          id: "weekly",
          usedPercent: 5,
          resetsAt: liveReset,
          period: {
            durationMs: 7 * 86_400_000,
            durationBasis: "upstream",
            startsAt: now,
            startsAtBasis: "upstream",
          },
        }],
      };
      // 미등록 공급자만 담긴 정상 기존 파일은 기동·조회만으로 자동 재저장·삭제하지 않고 런타임에도 노출하지 않는다.
      const standaloneInactive = JSON.stringify({
        providers: { retired: retiredEntry },
        version: 1,
      });
      fs.writeFileSync(filePath, standaloneInactive);
      const signedOutService = open(async () => ({ status: "signed_out" }));
      expect(fs.readFileSync(filePath, "utf8")).toBe(standaloneInactive);
      const signedOutSummary = await signedOutService.getSummary();
      expect(Object.keys(signedOutSummary.providers).sort()).toEqual(["anthropic", "claude", "codex", "gemini"]);
      expect(fs.readFileSync(filePath, "utf8")).toBe(standaloneInactive);

      // 정상 현재 형식의 혼합 캐시(미등록 공급자 포함, 키 순서 무관)는 기동만으로 덮어쓰지 않는다.
      const cleanMixed = JSON.stringify({
        providers: {
          codex: {
            windows: [{ resetsAt: liveReset, usedPercent: 1, id: "weekly" }],
            fetchedAt: now,
            plan: "Old",
            status: "ok",
          },
          retired: retiredEntry,
        },
        version: 1,
      });
      fs.writeFileSync(filePath, cleanMixed);
      open();
      expect(fs.readFileSync(filePath, "utf8")).toBe(cleanMixed);

      // 민감·깨진 필드가 있는 혼합 캐시는 정제 저장하되 유효한 미등록 항목은 함께 보존한다.
      fs.writeFileSync(filePath, JSON.stringify({
        version: 1,
        providers: {
          codex: {
            status: "ok",
            plan: "Old",
            fetchedAt: now,
            apiKey: "secret-key",
            accessToken: "secret-token",
            windows: [{ id: "weekly", usedPercent: 1, resetsAt: liveReset, apiKey: "secret-window" }],
          },
          retired: { ...retiredEntry, apiKey: "secret-retired" },
        },
      }));
      const service = open();
      const scrubbed = fs.readFileSync(filePath, "utf8");
      expect(scrubbed).not.toMatch(/secret-key|secret-token|secret-window|secret-retired|apiKey|accessToken/);
      expect(JSON.parse(scrubbed).providers.retired).toEqual(retiredEntry);

      const summary = await service.getSummary();
      expect(Object.keys(summary.providers).sort()).toEqual(["anthropic", "claude", "codex", "gemini"]);
      const fetched = summary.providers.codex;
      expect(fetched).toMatchObject({ status: "ok", plan: "Pro" });
      expect(fetched.windows?.map((window) => window.id)).toEqual(["session", "weekly"]);
      expect(JSON.parse(fs.readFileSync(filePath, "utf8")).providers.retired).toEqual(retiredEntry);

      windows = [];
      plan = "Power";
      now += 300_000;
      const emptied = (await service.getSummary()).providers.codex;
      expect(emptied).toMatchObject({
        status: "ok",
        plan: "Power",
        fetchedAt: now,
        windows: [{ id: "weekly", usedPercent: 30 }],
      });
      expect(JSON.stringify(emptied)).not.toMatch(/secret/);
      expect(service.peekSummary()?.providers.codex).toMatchObject({ status: "ok", fetchedAt: now });
      expect(normalizeRoutingQuota(emptied, undefined, now)).toEqual({
        observation: "partial",
        ageSeconds: 0,
        remainingPercent: 70,
      });

      const sessionReset = now + 5 * 3_600_000;
      service.record("codex", {
        status: "ok",
        fetchedAt: now,
        windows: [
          { id: "session", usedPercent: 4, resetsAt: sessionReset },
          { id: "weekly", usedPercent: 30, resetsAt: liveReset },
        ],
      });
      now += 300_000;
      const afterStream = (await service.getSummary()).providers.codex;
      expect(afterStream).toMatchObject({
        status: "ok",
        plan: "Power",
        fetchedAt: now,
        windows: [
          { id: "session", usedPercent: 4 },
          { id: "weekly", usedPercent: 30 },
        ],
      });

      const restarted = (await open().getSummary()).providers.codex;
      expect(restarted).toMatchObject({
        status: "ok",
        plan: "Power",
        fetchedAt: now,
        windows: [
          { id: "session", usedPercent: 4 },
          { id: "weekly", usedPercent: 30 },
        ],
      });

      // 리셋이 지난 창은 빼고, 남은 창이 없으면 빈 성공으로 답한다.
      now = liveReset + 1;
      const lapsed = (await open().getSummary({ force: true })).providers.codex;
      expect(lapsed).toMatchObject({
        status: "ok",
        fetchedAt: now,
        windows: [],
      });

      open().record("codex", { status: "not_connected" });
      const afterLogout = JSON.parse(fs.readFileSync(filePath, "utf8"));
      expect(afterLogout.providers.codex).toBeUndefined();
      expect(afterLogout.providers.retired).toEqual(retiredEntry);

      fs.writeFileSync(filePath, "{not json");
      const ignored = (await open().getSummary()).providers.codex;
      expect(ignored).toMatchObject({
        status: "ok",
        plan: "Power",
        windows: [],
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("drops persisted windows whose scope is no longer supported instead of sharing them", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "quota-last-good-"));
    const filePath = path.join(directory, "quota-last-good.json");
    const now = 1_000_000;
    const resetsAt = now + 86_400_000;
    try {
      fs.writeFileSync(filePath, JSON.stringify({
        version: 1,
        providers: {
          codex: {
            status: "ok",
            fetchedAt: now,
            windows: [
              { id: "cycle", scope: "api", label: "API", usedPercent: 90, resetsAt },
              { id: "cycle", scope: "auto", label: "Auto", usedPercent: 10, resetsAt },
            ],
          },
          claude: {
            status: "ok",
            fetchedAt: now,
            windows: [
              { id: "weekly", usedPercent: 66, resetsAt },
              { id: "model", scope: "model:fable", label: "Fable", usedPercent: 95, resetsAt },
              { id: "model", scope: "model:future-model", label: "Future", usedPercent: 10, resetsAt },
            ],
          },
        },
      }));
      // 은퇴한 풀의 창이 scope 없이 살아남으면 Auto 모델의 공유 제한으로 읽혀 배정을 그르친다.
      const read = createQuotaLastGoodStore({ filePath }).read();
      expect(read.codex?.windows).toEqual([
        { id: "cycle", scope: "auto", label: "Auto", usedPercent: 10, resetsAt },
      ]);
      expect(read.claude?.windows).toEqual([
        { id: "weekly", usedPercent: 66, resetsAt },
        { id: "model", scope: "model:fable", label: "Fable", usedPercent: 95, resetsAt },
        { id: "model", scope: "model:future-model", label: "Future", usedPercent: 10, resetsAt },
      ]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("gemini spend ledger", () => {
  it("accumulates across week boundaries and restarts, resets on first/same-amount save and clear, and keeps blocks until usage", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-spend-"));
    const filePath = path.join(directory, "gemini-spend.json");
    // 11-16(월, PST)이 시작하는 주와, Carbon 단가가 2배가 된 뒤의 다른 주(11-30 월요일이 시작).
    const firstWeek = Date.UTC(2026, 10, 18, 12);
    const laterWeek = Date.UTC(2026, 11, 1, 9);
    try {
      const ledger = createGeminiSpendLedger({ filePath, now: () => firstWeek });
      // 레거시 v1 주 경계 계산(11-16 PST, DST 3-02 PST→3-09 PDT)과 단가 전환일(태평양시 12-01 00:00)은 그대로다.
      expect(spendWeekBounds(firstWeek)).toEqual({
        key: "2026-11-16",
        periodStart: Date.UTC(2026, 10, 16, 8),
        resetsAt: Date.UTC(2026, 10, 23, 8),
      });
      expect(spendWeekBounds(Date.UTC(2026, 2, 4, 12))).toEqual({
        key: "2026-03-02",
        periodStart: Date.UTC(2026, 2, 2, 8),
        resetsAt: Date.UTC(2026, 2, 9, 7),
      });
      expect(geminiTokenPrice("gemini-4-carbon", "standard", Date.UTC(2026, 11, 1, 8) - 1).input).toBe(2_000_000n);
      expect(geminiTokenPrice("gemini-4-carbon", "standard", Date.UTC(2026, 11, 1, 8)).input).toBe(4_000_000n);
      expect(geminiTokenPrice("gemini-4-neon", "standard", Date.UTC(2026, 11, 1, 8))).toEqual({
        input: 3_000_000n,
        output: 15_000_000n,
        cached: 150_000n,
      });
      expect(geminiTokenPrice("gemini-4-neon", "flex", firstWeek).output).toBe(7_500_000n);
      expect(geminiTokenPrice("gemini-4-neon", "priority", firstWeek).output).toBe(27_000_000n);

      // Hydrogen: 0.000243 + Carbon(11월): 0.0004 + Neon: 0.000543 = 0.001186 USD.
      ledger.observeUsage({ model: "gemini-4-hydrogen", at: firstWeek, serviceTier: "standard", promptTokens: 100, cachedTokens: 40, candidatesTokens: 10, thoughtsTokens: 10 });
      ledger.observeUsage({ model: "gemini-4-carbon", at: firstWeek, serviceTier: "standard", promptTokens: 100, cachedTokens: 0, candidatesTokens: 10, thoughtsTokens: 10 });
      ledger.observeUsage({ model: "gemini-4-neon", at: firstWeek, serviceTier: "standard", promptTokens: 100, cachedTokens: 20, candidatesTokens: 10, thoughtsTokens: 10 });
      const initialSpend = ledger.read(firstWeek).spend;
      expect(initialSpend).toEqual({ currency: "USD", spent: "0.001186", basis: "fleet_measured" });
      expect("periodStart" in initialSpend).toBe(false);
      expect("resetsAt" in initialSpend).toBe(false);

      // 주 경계를 넘겨도 초기화되지 않고, 12월 Carbon(2배 = 0.0008 USD)이 그대로 누적된다.
      ledger.observeUsage({ model: "gemini-4-carbon", at: laterWeek, serviceTier: "standard", promptTokens: 100, cachedTokens: 0, candidatesTokens: 10, thoughtsTokens: 10 });
      expect(ledger.read(laterWeek).spend.spent).toBe("0.001986");
      expect(createGeminiSpendLedger({ filePath, now: () => laterWeek }).read(laterWeek).spend.spent).toBe("0.001986");

      // 첫 예산 저장: 유효한 저장이면 기존 무예산 누적도 0으로 초기화한다. 오류 입력은 상태를 바꾸지 않는다.
      expect(budgetUsedPercent(5n * 10n ** 12n, 10n * 10n ** 12n)).toBe(50);
      expect(ledger.setBudget("0")).toBe(false);
      expect(ledger.setBudget("-3")).toBe(false);
      expect(ledger.setBudget("abc")).toBe(false);
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0.001986", basis: "fleet_measured" });
      expect(ledger.setBudget("10")).toBe(true);
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0", budget: "10", usedPercent: 0, basis: "fleet_measured" });

      // 예산 설정 후 누적 → 주 경계·재시작을 넘겨도 유지된다.
      ledger.observeUsage({ model: "gemini-4-carbon", at: firstWeek, serviceTier: "standard", promptTokens: 100, cachedTokens: 0, candidatesTokens: 10, thoughtsTokens: 10 });
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0.0004", budget: "10", usedPercent: 0, basis: "fleet_measured" });
      expect(createGeminiSpendLedger({ filePath, now: () => laterWeek }).read(laterWeek).spend).toEqual({
        currency: "USD",
        spent: "0.0004",
        budget: "10",
        usedPercent: 0,
        basis: "fleet_measured",
      });

      // 같은 금액으로 다시 저장해도 누적이 0으로 초기화되고 재시작 뒤에도 유지된다.
      expect(ledger.setBudget("10")).toBe(true);
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0", budget: "10", usedPercent: 0, basis: "fleet_measured" });
      expect(createGeminiSpendLedger({ filePath, now: () => laterWeek }).read(laterWeek).spend.spent).toBe("0");

      // 402 차단은 주가 바뀌어도 유지되고, 다음 성공 사용량이 걷는다.
      ledger.observeBlock({ model: "gemini-4-carbon", at: firstWeek, httpStatus: 402, reason: "balance_depleted", code: "payment_required", message: "Prepay credit balance is depleted." });
      expect(ledger.read(firstWeek).block).toMatchObject({ httpStatus: 402, reason: "balance_depleted", code: "payment_required" });
      expect(ledger.read(laterWeek).block).toMatchObject({ httpStatus: 402, reason: "balance_depleted", code: "payment_required" });
      ledger.observeUsage({ model: "gemini-4-carbon", at: laterWeek, serviceTier: "standard", promptTokens: 100, cachedTokens: 0, candidatesTokens: 10, thoughtsTokens: 10 });
      expect(ledger.read(laterWeek).block).toBeUndefined();
      expect(ledger.read(laterWeek).spend.spent).toBe("0.0008");

      // 예산 삭제: 상한 미설정·누적 0으로 초기화되고, 이후 무예산 지출도 주 경계·재시작을 넘어 누적된다.
      ledger.clearBudget();
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0", basis: "fleet_measured" });
      expect(createGeminiSpendLedger({ filePath, now: () => laterWeek }).read(laterWeek).spend).toEqual({
        currency: "USD",
        spent: "0",
        basis: "fleet_measured",
      });
      ledger.observeUsage({ model: "gemini-4-carbon", at: laterWeek, serviceTier: "standard", promptTokens: 100, cachedTokens: 0, candidatesTokens: 10, thoughtsTokens: 10 });
      const nextMonth = Date.UTC(2026, 11, 15, 9);
      expect(createGeminiSpendLedger({ filePath, now: () => nextMonth }).read(nextMonth).spend).toEqual({
        currency: "USD",
        spent: "0.0008",
        basis: "fleet_measured",
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("migrates a legacy v1 weekly ledger once using only the transition week's spend and existing budget", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-spend-legacy-"));
    const filePath = path.join(directory, "gemini-spend.json");
    const transitionAt = Date.UTC(2026, 10, 18, 12); // week "2026-11-16"
    const nextWeekAt = Date.UTC(2026, 10, 26, 12); // week "2026-11-23"
    const previousWeekAt = Date.UTC(2026, 10, 10, 12); // week "2026-11-09"
    try {
      fs.writeFileSync(filePath, JSON.stringify({
        version: 1,
        months: { "2026-11": "5000000000000" },
        weeks: {
          "2026-11-09": "9000000000000",
          "2026-11-16": "34150000000000",
        },
        budgetUsd: "100",
        block: { httpStatus: 429, reason: "rate_limited", at: previousWeekAt, model: "gemini-4-carbon" },
      }));
      const migrated = createGeminiSpendLedger({ filePath, now: () => transitionAt });
      // 전환 주의 사용액($34.15)과 기존 상한($100)만 승계하고, 지난주($9)·달($5)·지난주 차단은 더하거나 살리지 않는다.
      expect(migrated.read(transitionAt)).toEqual({
        spend: { currency: "USD", spent: "34.15", budget: "100", usedPercent: 34.2, basis: "fleet_measured" },
      });
      const stored = JSON.parse(fs.readFileSync(filePath, "utf8")) as { version: number; spentPicoUsd: string; months: unknown; weeks: unknown };
      expect(stored.version).toBe(2);
      expect(stored.spentPicoUsd).toBe("34150000000000");
      expect(stored.months).toEqual({ "2026-11": "5000000000000" });

      // 추가 사용 없이 다음 주에 재시작해도 전환 결과가 유지된다(1회 승계 완료).
      const afterRestart = createGeminiSpendLedger({ filePath, now: () => nextWeekAt });
      expect(afterRestart.read(nextWeekAt).spend).toEqual({
        currency: "USD",
        spent: "34.15",
        budget: "100",
        usedPercent: 34.2,
        basis: "fleet_measured",
      });

      // 동액 재저장 후 재시작해도 레거시 주 사용액을 다시 승계하지 않는다.
      expect(afterRestart.setBudget("100")).toBe(true);
      expect(createGeminiSpendLedger({ filePath, now: () => transitionAt }).read(transitionAt).spend).toEqual({
        currency: "USD",
        spent: "0",
        budget: "100",
        usedPercent: 0,
        basis: "fleet_measured",
      });

      // 전환 주 기록이 비어 있던 레거시 v1 파일은 지난주·달 누적을 더하지 않고 0과 기존 상한만 승계한다.
      const emptyWeekPath = path.join(directory, "gemini-spend-empty-week.json");
      fs.writeFileSync(emptyWeekPath, JSON.stringify({
        version: 1,
        months: { "2026-11": "5000000000000" },
        weeks: { "2026-11-09": "9000000000000" },
        budgetUsd: "50",
      }));
      const emptyWeekLedger = createGeminiSpendLedger({ filePath: emptyWeekPath, now: () => transitionAt });
      expect(emptyWeekLedger.read(transitionAt).spend).toEqual({
        currency: "USD",
        spent: "0",
        budget: "50",
        usedPercent: 0,
        basis: "fleet_measured",
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("anthropic spend ledger", () => {
  const cost = (observation: Parameters<typeof priceAnthropicTurn>[0]) => priceAnthropicTurn(observation)?.costPicoUsd;
  const turn = { at: Date.UTC(2026, 10, 18, 12), inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, webSearchRequests: 0 } as const;

  it("prices every token class, splits Haiku at 100k, accumulates across weeks/restarts, resets on save/clear, and tells credit exhaustion from other refusals", () => {
    // Sonnet 5.5: 1000×2 + 500×10 + 200×0.10 + 100×2.5 + 100×4 = 7,670 µ$ → 0.00767 USD.
    expect(cost({ ...turn, model: "claude-sonnet-5-5", inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, cacheWrite5mTokens: 100, cacheWrite1hTokens: 100 })).toBe(7_670_000_000n);
    // Haiku 5.5는 요청의 모든 입력(캐시 포함)이 100,000을 넘어야 높은 단가다 — 입력 50k + 캐시 읽기 50,001.
    expect(cost({ ...turn, model: "claude-haiku-5-5", inputTokens: 50_000, cacheReadTokens: 50_000, outputTokens: 1 })).toBe(50_000n * 100_000n + 50_000n * 10_000n + 500_000n);
    expect(cost({ ...turn, model: "claude-haiku-5-5", inputTokens: 50_000, cacheReadTokens: 50_001, outputTokens: 1 })).toBe(50_000n * 500_000n + 50_001n * 50_000n + 2_500_000n);
    // 웹 검색은 1회 $0.01이고 미국 한정 추론은 토큰에만 ×1.1이다.
    expect(cost({ ...turn, model: "claude-opus-5-5", outputTokens: 10, webSearchRequests: 2, inferenceGeo: "us" })).toBe(220_000_000n + 20_000_000_000n);

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anthropic-spend-"));
    const filePath = path.join(directory, "anthropic-spend.json");
    const firstWeek = Date.UTC(2026, 10, 18, 12);
    const laterWeek = Date.UTC(2026, 11, 1, 9);
    try {
      const ledger = createAnthropicSpendLedger({ filePath, now: () => firstWeek });
      ledger.observeUsage({ ...turn, model: "claude-opus-5-5", at: firstWeek, inputTokens: 1000, outputTokens: 100 });
      // 4×1000 + 20×100 = 6,000 µ$. 주 경계를 넘겨도 유지되고 주간 필드는 없다.
      const firstRead = ledger.read(firstWeek).spend;
      expect(firstRead).toEqual({ currency: "USD", spent: "0.006", basis: "fleet_measured" });
      expect("periodStart" in firstRead).toBe(false);
      expect("resetsAt" in firstRead).toBe(false);
      expect(ledger.read(laterWeek).spend.spent).toBe("0.006");

      // 오류 입력은 누적·예산을 건드리지 않는다. 첫 예산 저장은 누적을 0으로 초기화한다.
      expect(ledger.setBudget("0")).toBe(false);
      expect(ledger.setBudget("abc")).toBe(false);
      expect(ledger.read(laterWeek).spend.spent).toBe("0.006");
      expect(ledger.setBudget("10")).toBe(true);
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0", budget: "10", usedPercent: 0, basis: "fleet_measured" });

      // 예산 설정 후 누적은 주 경계·재시작을 넘어 유지되고, 파일에는 키·본문이 없다.
      ledger.observeUsage({ ...turn, model: "claude-opus-5-5", at: firstWeek, inputTokens: 1000, outputTokens: 100 });
      ledger.observeUsage({ ...turn, model: "claude-opus-5-5", at: laterWeek, inputTokens: 1000, outputTokens: 100 });
      expect(createAnthropicSpendLedger({ filePath, now: () => laterWeek }).read(laterWeek).spend).toEqual({
        currency: "USD",
        spent: "0.012",
        budget: "10",
        usedPercent: 0.1,
        basis: "fleet_measured",
      });
      expect(fs.readFileSync(filePath, "utf8")).not.toMatch(/sk-ant|authorization/i);

      // 동액 저장 시 0으로 초기화, 삭제 시 미설정·0으로 초기화 후 무예산 누적 계속.
      expect(ledger.setBudget("10")).toBe(true);
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0", budget: "10", usedPercent: 0, basis: "fleet_measured" });
      ledger.observeUsage({ ...turn, model: "claude-opus-5-5", at: laterWeek, inputTokens: 1000, outputTokens: 100 });
      ledger.clearBudget();
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0", basis: "fleet_measured" });
      ledger.observeUsage({ ...turn, model: "claude-opus-5-5", at: laterWeek, inputTokens: 1000, outputTokens: 100 });
      expect(createAnthropicSpendLedger({ filePath, now: () => laterWeek }).read(laterWeek).spend).toEqual({
        currency: "USD",
        spent: "0.006",
        basis: "fleet_measured",
      });

      // 잔액 소진은 400·402 어느 쪽으로 와도 같은 사유다. 모델 제약 400·인증 401은 차단이 아니다.
      const depleted400 = classifyAnthropicBlock(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } });
      const depleted402 = classifyAnthropicBlock(402, { type: "error", error: { type: "billing_error", message: "Credit balance is too low" } });
      expect(depleted400).toMatchObject({ httpStatus: 400, reason: "balance_depleted" });
      expect(depleted402).toMatchObject({ httpStatus: 402, reason: "balance_depleted", code: "billing_error" });
      expect(classifyAnthropicBlock(400, { error: { type: "invalid_request_error", message: "You have reached your specified API usage limits." } })).toMatchObject({ reason: "spend_limit" });
      expect(classifyAnthropicBlock(429, { error: { type: "rate_limit_error", message: "slow down", details: { error_code: "ramp_limit_exceeded" } } })).toMatchObject({ httpStatus: 429, reason: "rate_limited", code: "ramp_limit_exceeded" });
      expect(classifyAnthropicBlock(400, { error: { type: "invalid_request_error", message: "max_tokens: too large" } })).toBeUndefined();
      expect(classifyAnthropicBlock(401, { error: { type: "authentication_error", message: "invalid x-api-key" } })).toBeUndefined();

      // 차단은 주 경계로 자동 해제되지 않고 다음 성공 사용량이 걷는다.
      ledger.observeBlock({ model: "claude-opus-5-5", at: firstWeek, ...depleted402! });
      expect(ledger.read(firstWeek)).toMatchObject({ block: { httpStatus: 402, reason: "balance_depleted" } });
      expect(ledger.read(laterWeek)).toMatchObject({ block: { httpStatus: 402, reason: "balance_depleted" } });
      ledger.observeUsage({ ...turn, model: "claude-opus-5-5", at: laterWeek, inputTokens: 1, outputTokens: 1 });
      expect(ledger.read(laterWeek).block).toBeUndefined();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("migrates a legacy v1 weekly ledger once with only the transition week's spend, budget, and model diagnostics", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anthropic-spend-legacy-"));
    const filePath = path.join(directory, "anthropic-spend.json");
    const transitionAt = Date.UTC(2026, 10, 18, 12); // week "2026-11-16"
    const nextWeekAt = Date.UTC(2026, 10, 26, 12); // week "2026-11-23"
    try {
      fs.writeFileSync(filePath, JSON.stringify({
        version: 1,
        months: { "2026-11": "25000000000000" },
        weeks: {
          "2026-11-09": "40000000000000",
          "2026-11-16": "127540000000000",
        },
        budgetUsd: "200",
        estimates: {
          "2026-11-09": { "claude-opus-5-6": { pricedAs: "claude-opus-5-5", turns: 9, costPicoUsd: "54000000000", lastAt: transitionAt - 604_800_000 } },
          "2026-11-16": { "claude-opus-5-6": { pricedAs: "claude-opus-5-5", turns: 2, costPicoUsd: "12000000000", lastAt: transitionAt } },
        },
        unpriced: {
          "2026-11-16": { "claude-ember-1-0": { turns: 1, lastAt: transitionAt } },
        },
      }));
      const migrated = createAnthropicSpendLedger({ filePath, now: () => transitionAt });
      expect(migrated.read(transitionAt).spend).toEqual({
        currency: "USD",
        spent: "127.54",
        budget: "200",
        usedPercent: 63.8,
        basis: "fleet_measured",
      });
      const stored = JSON.parse(fs.readFileSync(filePath, "utf8")) as { version: number; estimates?: unknown; unpriced?: unknown };
      expect(stored.version).toBe(2);
      expect(stored.estimates).toEqual({ "claude-opus-5-6": { pricedAs: "claude-opus-5-5", turns: 2, costPicoUsd: "12000000000", lastAt: transitionAt } });
      expect(stored.unpriced).toEqual({ "claude-ember-1-0": { turns: 1, lastAt: transitionAt } });

      // 다음 주 재시작 뒤에도 승계된 지출·예산이 유지되고, 예산 삭제 시 누적과 모델 진단 기록이 함께 초기화된다.
      const restarted = createAnthropicSpendLedger({ filePath, now: () => nextWeekAt });
      expect(restarted.read(nextWeekAt).spend).toEqual({
        currency: "USD",
        spent: "127.54",
        budget: "200",
        usedPercent: 63.8,
        basis: "fleet_measured",
      });
      restarted.clearBudget();
      const afterClear = JSON.parse(fs.readFileSync(filePath, "utf8")) as { spentPicoUsd: string; estimates?: unknown; unpriced?: unknown };
      expect(afterClear.spentPicoUsd).toBe("0");
      expect(afterClear.estimates).toBeUndefined();
      expect(afterClear.unpriced).toBeUndefined();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("anthropic pricing for versions and families the table does not list", () => {
  const base = { at: Date.UTC(2026, 10, 18, 12), inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, webSearchRequests: 0 } as const;

  it("estimates a newer version at the latest priced version of its family and records it across weeks, and resets diagnostics with budget", () => {
    // 같은 가족의 가장 최근 표 버전(5.5)으로 추정하고, 날짜 접미가 붙어도 같은 가족·버전으로 읽는다.
    expect(priceAnthropicTurn({ ...base, model: "claude-opus-5-5" })).toMatchObject({ pricedAs: "claude-opus-5-5", estimated: false });
    const estimated = priceAnthropicTurn({ ...base, model: "claude-opus-5-6-20261201" });
    expect(estimated).toMatchObject({ pricedAs: "claude-opus-5-5", estimated: true, costPicoUsd: 6_000_000_000n });
    // 가족이 표에 없으면 단가가 없다 — 0원으로 두지도 않는다.
    expect(priceAnthropicTurn({ ...base, model: "claude-ember-1-0" })).toBeUndefined();
    expect(priceAnthropicTurn({ ...base, model: "not-a-claude-id" })).toBeUndefined();

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anthropic-estimate-"));
    const filePath = path.join(directory, "anthropic-spend.json");
    const nextWeekAt = Date.UTC(2026, 10, 26, 12);
    try {
      const ledger = createAnthropicSpendLedger({ filePath, now: () => base.at });
      ledger.observeUsage({ ...base, model: "claude-opus-5-5" });
      ledger.observeUsage({ ...base, model: "claude-opus-5-6" });
      ledger.observeUsage({ ...base, at: nextWeekAt, model: "claude-opus-5-6" });
      ledger.observeUsage({ ...base, at: nextWeekAt, model: "claude-ember-1-0" });
      // 4×1000 + 20×100 = 6,000 µ$ 가 세 번(정확 1 + 추정 2). 주 경계를 넘어도 같은 모델 기록에 누적된다.
      expect(ledger.read(nextWeekAt).spend.spent).toBe("0.018");
      const stored = JSON.parse(fs.readFileSync(filePath, "utf8")) as { estimates: unknown; unpriced: unknown };
      expect(stored.estimates).toEqual({ "claude-opus-5-6": { pricedAs: "claude-opus-5-5", turns: 2, costPicoUsd: "12000000000", lastAt: nextWeekAt } });
      expect(stored.unpriced).toEqual({ "claude-ember-1-0": { turns: 1, lastAt: nextWeekAt } });
      expect(createAnthropicSpendLedger({ filePath, now: () => nextWeekAt }).read(nextWeekAt).spend.spent).toBe("0.018");

      // 예산 저장으로 누적이 0이 되면 현재 누적 기간의 estimates·unpriced도 함께 비운다.
      expect(ledger.setBudget("50")).toBe(true);
      const resetStored = JSON.parse(fs.readFileSync(filePath, "utf8")) as { estimates?: unknown; unpriced?: unknown };
      expect(resetStored.estimates).toBeUndefined();
      expect(resetStored.unpriced).toBeUndefined();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("gemini quota provider", () => {
  it("serves spend from the ledger without making it a window, and signed_out without a stored key", async () => {
    const spend: ProviderSpend = { currency: "USD", spent: "0.000643", basis: "fleet_measured" };
    const fetchGemini = vi.fn(async (): Promise<ProviderResult> => ({ status: "ok", fetchedAt: 5, spend }));
    const service = createQuotaService({
      now: () => 10,
      isClaudeConnected: async () => false,
      fetchClaude: async () => ({ status: "signed_out" }),
      fetchCodex: async () => ({ status: "signed_out" }),
      fetchGemini,
    });
    const summary = await service.getSummary();
    expect(summary.providers.gemini).toMatchObject({ status: "ok", spend });
    // 지출·예산은 창이 아니다 — routing이 windows로 압박도를 계산하므로 여기에 싣지 않는다.
    expect(summary.providers.gemini.windows).toBeUndefined();
    // 원장이 바뀌면 게이트웨이가 캐시를 만료시켜 다음 읽기가 다시 부른다(키 저장·삭제도 같은 길).
    fetchGemini.mockResolvedValueOnce({ status: "signed_out" });
    service.expire("gemini");
    expect(service.readCachedSummary()?.expired).toBe(true);
    expect((await service.getSummary()).providers.gemini.status).toBe("signed_out");
    expect(fetchGemini).toHaveBeenCalledTimes(2);
  });
});

describe("Codex credit balance in the quota service", () => {
  it("keeps balances and unexpired windows through stale reads and restart only for the same connection", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "quota-credit-balance-"));
    const filePath = path.join(directory, "quota-last-good.json");
    let now = 1_000_000;
    let fail = true;
    const email = "shared@example.com";
    const rows = [
      { id: "primary", primary: true, shortTag: "AAAA", email, workspace: "Personal", connectionKey: "private-first" },
      { id: "second", primary: false, shortTag: "BBBB", email, workspace: "Studio", connectionKey: "private-second" },
    ];
    const open = () => createQuotaService({
      now: () => now,
      isClaudeConnected: async () => false,
      fetchClaude: async () => ({ status: "signed_out" }),
      listCodexAccounts: async () => ({ revision: 1, selectedId: "primary", rows }),
      fetchCodex: async (pin): Promise<ProviderResult> => {
        if (fail) throw new Error(`offline ${email}`);
        const primary = pin?.id === "primary";
        return {
          status: "ok",
          fetchedAt: now,
          windows: [
            { id: "session", usedPercent: 12, resetsAt: now + QUOTA_CACHE_TTL_MS },
            { id: "weekly", usedPercent: primary ? 20 : 73, resetsAt: now + 86_400_000 },
          ],
          creditBalance: { unlimited: false, balance: primary ? "54000.25" : "7" },
        };
      },
      lastGoodStore: createQuotaLastGoodStore({ filePath }),
    });
    try {
      createQuotaLastGoodStore({ filePath }).write({ codex: ok(now, 99) });
      const service = open();
      expect((await service.getSummary()).providers.codex.status).toBe("error");
      fail = false;
      const fresh = await service.getSummary({ forceProvider: "codex" });
      expect(fresh.providers.codex.creditBalance).toEqual({ unlimited: false, balance: "54000.25" });
      expect(fresh.codexAccounts?.rows[1]).toMatchObject({ email, workspace: "Studio" });
      expect(JSON.stringify(service.peekSummary())).not.toMatch(/example.com|Studio|private-/);
      expect(fs.readFileSync(filePath, "utf8")).not.toMatch(/example.com|Studio|private-/);
      fail = true;
      now += QUOTA_CACHE_TTL_MS + 1;
      const stale = (await service.getSummary()).providers.codex;
      expect(stale).toMatchObject({ status: "stale", creditBalance: { unlimited: false, balance: "54000.25" } });
      expect(JSON.stringify(stale)).not.toContain(email);
      now += QUOTA_CACHE_TTL_MS + 1;
      const restarted = await open().getSummary();
      expect(restarted.providers.codex.creditBalance).toEqual({ unlimited: false, balance: "54000.25" });
      expect(restarted.codexAccounts?.rows.map(({ quota }) => quota)).toMatchObject([
        { status: "stale", windows: [{ id: "weekly", usedPercent: 20 }], creditBalance: { balance: "54000.25" } },
        { status: "stale", windows: [{ id: "weekly", usedPercent: 73 }], creditBalance: { balance: "7" } },
      ]);
      rows[0]!.connectionKey = "private-replaced";
      const replaced = await open().getSummary();
      expect(replaced.providers.codex.status).toBe("error");
      expect(replaced.codexAccounts?.rows[1]?.quota.creditBalance?.balance).toBe("7");
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
