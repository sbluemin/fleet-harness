import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createQuotaLastGoodStore } from "../../src/quota/last-good.js";
import { createAnthropicSpendLedger } from "../../src/quota/anthropic-ledger.js";
import { normalizeRoutingQuota } from "../../src/fleet/routing-quota.js";
import { createQuotaService, QUOTA_CACHE_TTL_MS } from "../../src/quota/service.js";
import { getJson } from "../../src/quota/windows.js";
import type { ProviderResult, ProviderSuccess } from "../../src/quota/types.js";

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
    await service.syncAccounts(true);
    const refreshed = await service.getSummary();
    expect(refreshed.providers.codex.windows?.[0]?.usedPercent).toBe(12);
    expect(fetchCodex).toHaveBeenCalledTimes(3);
    notify.mockClear();
    roster = { ...roster, revision: 3, selectedId: extra.id };
    await service.syncAccounts(true);
    expect(service.peekSummary()?.providers.codex.windows?.[0]?.usedPercent).toBe(65);
    expect(service.readCachedSummary()?.summary.providers.codex).toEqual(refreshed.codexAccounts?.rows[1]?.quota);
    await service.getSummary();
    expect(notify).toHaveBeenCalledTimes(1);

    roster = { revision: 4, selectedId: null, rows: [replacement] };
    await service.syncAccounts(true);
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
      expect(Object.keys(signedOutSummary.providers).sort()).toEqual(["anthropic", "claude", "codex"]);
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
      expect(Object.keys(summary.providers).sort()).toEqual(["anthropic", "claude", "codex"]);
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

describe("anthropic spend ledger", () => {
  it("accumulates SDK turn costs across weeks and restarts, and resets on budget save or clear", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anthropic-spend-"));
    const filePath = path.join(directory, "anthropic-spend.json");
    const firstWeek = Date.UTC(2026, 10, 18, 12);
    const laterWeek = Date.UTC(2026, 11, 1, 9);
    try {
      const ledger = createAnthropicSpendLedger({ filePath, now: () => firstWeek });
      ledger.recordCostUsd(0.006);
      // 주 경계를 넘겨도 유지되고 주간 필드는 없다.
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
      ledger.recordCostUsd(0.006);
      ledger.recordCostUsd(0.006);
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
      ledger.recordCostUsd(0.006);
      ledger.clearBudget();
      expect(ledger.read(laterWeek).spend).toEqual({ currency: "USD", spent: "0", basis: "fleet_measured" });
      ledger.recordCostUsd(0.006);
      expect(createAnthropicSpendLedger({ filePath, now: () => laterWeek }).read(laterWeek).spend).toEqual({
        currency: "USD",
        spent: "0.006",
        basis: "fleet_measured",
      });

      ledger.recordCostUsd(0.012345);
      expect(createAnthropicSpendLedger({ filePath }).read().spend.spent).toBe("0.018345");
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
