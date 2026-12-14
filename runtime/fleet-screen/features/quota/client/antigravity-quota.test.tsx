// @vitest-environment jsdom

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ProviderDto, QuotaSummaryDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { PROVIDER_ORDER_DEFAULT } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { resetUnmigratedStoresForConnectionSwitch } from "../../../core/client/src/runtime/store-classification.js";
import { CliAuthControls, QuotaPanel } from "./quota-panel.js";
import { quotaSettingsSection } from "./mobile-settings.js";
import { CodexAccounts } from "./codex-accounts.js";
import { getT } from "./i18n/index.js";
import * as events from "../../../core/client/src/integration/objective-records-sse.js";
import { connectQuotaSummaryApi, getAntigravityRefreshState, getQuotaSummarySnapshot, holdQuotaSummary, mergeAntigravityDto, providerDtoOf, refreshAccountSummary } from "./summary-store.js";
import { ringPresentationOf, toolbarReadings } from "./toolbar-summary.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(payload: unknown, ok = true, status = ok ? 200 : 500): Response {
  return {
    ok,
    status,
    json: async () => payload,
  } as unknown as Response;
}

function baseSummary(antigravity?: ProviderDto, claude?: ProviderDto): QuotaSummaryDto {
  const providers: Record<string, ProviderDto> = {
    anthropic: { status: "signed_out" },
    claude: claude ?? { status: "ok", windows: [{ id: "session", usedPercent: 10 }], fetchedAt: 1_000 },
    codex: { status: "ok", windows: [{ id: "session", usedPercent: 20 }], fetchedAt: 1_000 },
    gemini: { status: "signed_out" },
  };
  if (antigravity !== undefined) providers.antigravity = antigravity;
  return { providers } as unknown as QuotaSummaryDto;
}

function mount(node: ReactNode): { readonly root: Root; readonly host: HTMLDivElement } {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => { root.render(node); });
  return { root, host };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Antigravity quota UI contract (host auto poll + manual refresh)", () => {
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:00.000Z"));
    resetUnmigratedStoresForConnectionSwitch();
  });

  afterEach(() => {
    if (root) {
      act(() => { root!.unmount(); });
      root = null;
    }
    document.body.replaceChildren();
    resetUnmigratedStoresForConnectionSwitch();
    vi.useRealTimers();
  });

  it("rounds fractional usage in settings and the panel without rounding the store", async () => {
    const windows = [
      { id: "weekly", usedPercent: 13.703924417495728 },
      { id: "session", usedPercent: 52.19876766204834 },
    ] as const;
    const data: QuotaSummaryDto = {
      providers: {
        ...baseSummary({ status: "ok", windows, fetchedAt: Date.now() }).providers,
        claude: { status: "signed_out" },
        codex: { status: "signed_out" },
        gemini: { status: "ok", spend: { currency: "USD", basis: "fleet_measured", spent: "12.36", budget: "10", usedPercent: 123.6 } },
      },
    };
    const api: ClientApiCapability = {
      fetch: vi.fn(async () => jsonResponse(data)),
      subscribe: vi.fn(() => () => {}), resync: vi.fn(),
    };
    const disconnect = connectQuotaSummaryApi(api);
    try {
      const mounted = mount(<>{quotaSettingsSection.render?.()}<QuotaPanel api={api} locale="en" labelId="quota" /></>);
      root = mounted.root;
      await flushMicrotasks();
      expect(quotaSettingsSection.mobile?.summary?.("ko")).toContain("52%");
      const sections = mounted.host.querySelectorAll('[data-provider="antigravity"]');
      expect(sections).toHaveLength(2);
      for (const section of sections) {
        expect(section.textContent).toContain("14%");
        expect(section.textContent).toContain("52%");
        const bars = [...section.querySelectorAll('[role="progressbar"]')];
        expect(bars.map((bar) => bar.getAttribute("aria-valuenow")).sort()).toEqual(["14", "52"]);
      }
      const budgets = mounted.host.querySelectorAll('[data-provider="gemini"]');
      expect(budgets).toHaveLength(2);
      for (const budget of budgets) {
        expect(budget.textContent).toContain("124%");
        expect(budget.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100");
      }
      expect(budgets[1]?.querySelector(".quota-meter__percent")?.getAttribute("title")).toContain("0% left");
      expect(providerDtoOf(getQuotaSummarySnapshot().data, "antigravity")?.windows?.map((w) => w.usedPercent))
        .toEqual([13.703924417495728, 52.19876766204834]);
    } finally {
      disconnect();
    }
  });

  it("keeps a rounded 100% distinct from an account at its limit", () => {
    const api: ClientApiCapability = { fetch: vi.fn(), subscribe: vi.fn(), resync: vi.fn() };
    const t = getT("en");
    const mounted = mount(null);
    root = mounted.root;
    for (const [usedPercent, atLimit] of [[99.999999, false], [100, true]] as const) {
      const quota: ProviderDto = { status: "ok", windows: [{ id: "session", usedPercent }] };
      const accounts = { revision: 1, selectedId: "primary", rows: [{ id: "primary", primary: true, shortTag: "AB23", quota }] };
      act(() => { mounted.root.render(<CodexAccounts api={api} accounts={accounts} t={t} />); });
      expect(mounted.host.textContent).toContain("100%");
      expect(mounted.host.textContent?.includes(t("quota.accounts.limit"))).toBe(atLimit);
      const data = baseSummary(quota);
      const reading = toolbarReadings(data, ["antigravity"], PROVIDER_ORDER_DEFAULT)[0]!;
      const ring = ringPresentationOf(reading, data, "rail");
      expect(ring.percent).toBe(usedPercent);
      expect(ring.pillLines[0]?.percent).toBe(100);
      expect(ring.exhausted).toBe(atLimit);
    }
  });

  it("unifies manual refresh in the panel header: never POSTs on mount or auto-poll, triggers summary?force=1 + POST on top-right Refresh, omits card-level controls, shows unknown usage as –, and preserves cache on failure", async () => {
    const t0 = Date.now();
    const calls: Array<{ readonly path: string; readonly method: string; readonly body?: unknown }> = [];
    // agy가 `remaining_fraction`을 빼고 준 버킷은 `usedPercent` 없는 창으로 온다.
    const windows = [
      { id: "session", usedPercent: 25 },
      { id: "weekly", label: "Weekly", resetsAt: t0 + 3 * 3_600_000 },
      { id: "weekly", scope: "pool:claude-and-gpt-models", usedPercent: 99 },
    ] as const;
    let claudeUsed = 10;
    let nextAgyResponse: () => Promise<Response> = async () =>
      jsonResponse({
        status: "ok",
        windows,
        fetchedAt: t0,
      } satisfies ProviderDto);

    const api: ClientApiCapability = {
      fetch: vi.fn(async (path: string, init?: RequestInit) => {
        calls.push({ path, method: init?.method ?? "GET", body: init?.body });
        if (path === "quota/antigravity/refresh") return nextAgyResponse();
        return jsonResponse(baseSummary(undefined, { status: "ok", windows: [{ id: "session", usedPercent: claudeUsed }], fetchedAt: t0 }));
      }),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };

    const mounted = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-title" }));
    root = mounted.root;
    await flushMicrotasks();

    // 1. Initial load: zero POSTs, unqueried message shown (not error), no per-card refresh button or timestamp
    const agySection = () => mounted.host.querySelector<HTMLElement>('[data-provider="antigravity"]')!;
    expect(agySection()).not.toBeNull();
    expect(agySection().textContent).toContain("Not checked yet");
    expect(agySection().querySelector(".quota-disconnect")).toBeNull();
    expect(agySection().querySelector(".quota-provider__when")).toBeNull();
    expect(calls.filter((c) => c.path === "quota/antigravity/refresh")).toHaveLength(0);

    // 2. Top-right Refresh triggers both GET quota/summary?force=1 and POST quota/antigravity/refresh
    claudeUsed = 33;
    const globalRefresh = mounted.host.querySelector<HTMLButtonElement>(".quota-refresh")!;
    act(() => { globalRefresh.click(); });
    await flushMicrotasks();
    expect(calls.some((c) => c.path === "quota/summary?force=1")).toBe(true);
    const agyPosts = calls.filter((c) => c.path === "quota/antigravity/refresh");
    expect(agyPosts).toHaveLength(1);
    expect(agyPosts[0]).toEqual({ path: "quota/antigravity/refresh", method: "POST", body: "{}" });
    expect(agySection().querySelector(".quota-disconnect")).toBeNull();
    expect(agySection().querySelector(".quota-provider__when")).toBeNull();
    expect(agySection().textContent).toContain("Session");
    expect(agySection().textContent).toContain("25%");
    expect(agySection().textContent).not.toContain("99%");
    expect(mounted.host.querySelector<HTMLElement>('[data-provider="claude"]')?.textContent).toContain("33%");
    // 사용률을 모르는 창은 막대 없이 빈 값과 리셋 시각만 보이고, 수치로 꾸미지 않는다.
    expect(agySection().textContent).toContain("Weekly–");
    expect(agySection().textContent).toContain("Resets in 3h");
    expect(agySection().textContent).not.toContain("NaN");
    expect(agySection().querySelectorAll('[role="progressbar"]')).toHaveLength(1);

    // 3. 60s auto-poll and local ticker never call POST quota/antigravity/refresh
    await act(async () => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    await flushMicrotasks();
    expect(calls.filter((c) => c.path === "quota/antigravity/refresh")).toHaveLength(1);

    // 4. Subsequent refresh failure (HTTP 500 / transport error) does not block other providers and preserves cached 25% window as stale
    claudeUsed = 44;
    nextAgyResponse = async () => jsonResponse({ error: "boom" }, false, 500);
    act(() => { globalRefresh.click(); });
    await flushMicrotasks();
    expect(calls.filter((c) => c.path === "quota/antigravity/refresh")).toHaveLength(2);
    expect(mounted.host.querySelector<HTMLElement>('[data-provider="claude"]')?.textContent).toContain("44%");
    expect(agySection().textContent).toContain("25%");
    expect(agySection().textContent).toContain("5m ago");
    expect(agySection().querySelector(".quota-strip--stale")).not.toBeNull();
    expect(agySection().querySelector(".quota-strip--error")).toBeNull();

    // Toolbar readings still surface the cached Antigravity window in stale state
    const staleData = getQuotaSummarySnapshot().data;
    const readings = toolbarReadings(staleData, PROVIDER_ORDER_DEFAULT, PROVIDER_ORDER_DEFAULT);
    const agyReading = readings.find((r) => r.id === "antigravity")!;
    expect(agyReading.lines.map((line) => line.usedPercent)).toEqual([25]);
    expect(ringPresentationOf(agyReading, staleData)).toMatchObject({ stale: true, disconnected: false });

    // mergeAntigravityDto drops lapsed windows on fallback and clears cache on terminal auth/subscription statuses
    const cachedWithReset: ProviderDto = {
      status: "ok",
      fetchedAt: t0,
      windows: [
        { id: "session", usedPercent: 40, resetsAt: t0 + 1_000 },
        { id: "weekly", usedPercent: 20, resetsAt: t0 + 10_000 },
      ],
    };
    expect(mergeAntigravityDto(cachedWithReset, undefined, t0 + 2_000)).toMatchObject({
      status: "stale",
      windows: [{ id: "weekly", usedPercent: 20, resetsAt: t0 + 10_000 }],
    });
    expect(mergeAntigravityDto(cachedWithReset, undefined, t0 + 20_000)).toEqual({ status: "error" });
    expect(mergeAntigravityDto(cachedWithReset, { status: "expired" }, t0 + 500)).toEqual({ status: "expired" });
    expect(mergeAntigravityDto(cachedWithReset, { status: "no_subscription" }, t0 + 500)).toEqual({ status: "no_subscription" });

    // 모든 창의 사용률을 모르면 도구모음 링은 수치 없는 빈 링이다.
    const unknownOnly = baseSummary({ status: "ok", windows: [{ id: "weekly", label: "Weekly" }], fetchedAt: t0 });
    const unknownReading = toolbarReadings(unknownOnly, PROVIDER_ORDER_DEFAULT, PROVIDER_ORDER_DEFAULT).find((r) => r.id === "antigravity")!;
    expect(unknownReading.lines).toEqual([]);
    expect(ringPresentationOf(unknownReading, unknownOnly)).toMatchObject({ percent: null, disconnected: false, pillLines: [] });
  });

  it("renders shared risk severity, elapsed tick, projection hatch, and forecast for Antigravity while omitting them on uncertain windows", async () => {
    const t0 = Date.now();
    const agy: ProviderDto = {
      status: "ok",
      fetchedAt: t0,
      windows: [
        {
          id: "weekly",
          scope: "pool:gemini-models",
          label: "Gemini Models - Weekly",
          usedPercent: 35,
          resetsAt: t0 + 6 * 86_400_000,
          period: { durationMs: 7 * 86_400_000, durationBasis: "catalog" },
          risk: {
            cadence: "weekly",
            elapsedFraction: 0.14,
            paceRatio: 2.5,
            projectedExhaustionAt: t0 + 2 * 86_400_000 + 10 * 3_600_000,
            pressure: "critical",
          },
        },
        {
          id: "session",
          scope: "pool:gemini-models",
          label: "Gemini Models - Five Hour",
          usedPercent: 47,
          resetsAt: t0 + 2 * 3_600_000,
          risk: { pressure: "ok" },
        },
        {
          id: "weekly",
          scope: "pool:gemini-models",
          label: "Unknown Usage",
          resetsAt: t0 + 5 * 86_400_000,
        },
      ],
    };
    const api: ClientApiCapability = {
      fetch: vi.fn(async () => jsonResponse(baseSummary(agy))),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };
    const mounted = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-risk" }));
    root = mounted.root;
    await flushMicrotasks();

    const meters = [...mounted.host.querySelectorAll<HTMLElement>('[data-provider="antigravity"] .quota-meter')];
    expect(meters).toHaveLength(3);

    // Risk-bearing weekly window shows critical severity, elapsed tick, projection hatch, and forecast note.
    expect(meters[0]!.classList.contains("quota-meter--critical")).toBe(true);
    expect(meters[0]!.querySelector(".quota-meter__elapsed")).not.toBeNull();
    expect(meters[0]!.querySelector(".quota-meter__projection")).not.toBeNull();
    expect(meters[0]!.querySelector(".quota-meter__forecast")?.textContent).toContain("Out in 2d 10h");

    // Window without period/projection draws neither elapsed tick, projection hatch, nor forecast.
    expect(meters[1]!.classList.contains("quota-meter--normal")).toBe(true);
    expect(meters[1]!.querySelector(".quota-meter__elapsed")).toBeNull();
    expect(meters[1]!.querySelector(".quota-meter__projection")).toBeNull();
    expect(meters[1]!.querySelector(".quota-meter__forecast")).toBeNull();

    // Unmeasured window draws no progressbar, elapsed tick, projection, or forecast.
    expect(meters[2]!.querySelector('[role="progressbar"]')).toBeNull();
    expect(meters[2]!.querySelector(".quota-meter__elapsed")).toBeNull();
    expect(meters[2]!.querySelector(".quota-meter__projection")).toBeNull();
    expect(meters[2]!.querySelector(".quota-meter__forecast")).toBeNull();
  });

  it.each([true, false].flatMap((panel) => [
    { panel, revision: 8, initial: false, oldFirst: false },
    { panel, revision: 7, initial: false, oldFirst: false },
    { panel, revision: 7, initial: true, oldFirst: true },
    { panel, revision: 7, initial: true, oldFirst: false },
  ]))("restarts Codex ordering on reconnect (panel=$panel, revision=$revision, initial=$initial, oldFirst=$oldFirst)", async ({ panel, revision, initial, oldFirst }) => {
    const summary = (rev: number, snapshotSeq: number, usedPercent: number): QuotaSummaryDto => {
      const codex: ProviderDto = { status: "ok", windows: [{ id: "session", usedPercent }] };
      return {
        providers: { ...baseSummary().providers, codex },
        codexAccounts: { revision: rev, snapshotSeq, selectedId: "primary", rows: [
          { id: "primary", primary: true, shortTag: "ABC2", quota: codex },
        ] },
      };
    };
    const pending: ((response: Response) => void)[] = [];
    const api: ClientApiCapability = {
      fetch: (path) => path.endsWith("/auth")
        ? Promise.resolve(jsonResponse({ provider: path.split("/")[1], status: "signed_in" }))
        : new Promise<Response>((resolve) => pending.push(resolve)),
      subscribe: vi.fn(() => () => {}), resync: vi.fn(),
    };
    const reconnect = vi.spyOn(events, "subscribeConsoleReconnect");
    const disconnect = connectQuotaSummaryApi(api);
    const release = panel ? undefined : holdQuotaSummary();
    try {
      if (panel) root = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-title" })).root;
      const reply = async (index: number, data: QuotaSummaryDto) => {
        await act(async () => { pending[index]!(jsonResponse(data)); });
      };
      if (!initial) {
        await reply(0, summary(8, 90, 21));
        await act(async () => { vi.advanceTimersByTime(60_000); });
      }
      const old = initial ? 0 : 1;
      expect(pending).toHaveLength(old + 1); // 첫 조회 또는 이전 연결의 폴링이 아직 미완료다.
      act(() => reconnect.mock.calls[0]![0]());
      expect(pending).toHaveLength(old + 2);
      const replyFromOldConnection = async () => {
        const before = getQuotaSummarySnapshot();
        vi.advanceTimersByTime(1000);
        await reply(old, summary(8, 91, 22));
        expect(getQuotaSummarySnapshot()).toEqual(before); // checkedAt도 이전 응답으로 바뀌지 않는다.
      };
      if (oldFirst) await replyFromOldConnection();
      await reply(old + 1, summary(revision, 1, 46));
      expect(getQuotaSummarySnapshot().data).toEqual(summary(revision, 1, 46));
      if (!oldFirst) await replyFromOldConnection();
      if (panel) expect(document.querySelector('[data-provider="codex"]')?.textContent).toContain("46%");
      const older = refreshAccountSummary(api, false);
      const newer = refreshAccountSummary(api, false);
      await reply(old + 3, summary(revision, 3, 65));
      await reply(old + 2, summary(revision, 2, 57));
      await Promise.all([older, newer]);
      expect(getQuotaSummarySnapshot().data).toEqual(summary(revision, 3, 65));
    } finally {
      release?.();
      disconnect();
      reconnect.mockRestore();
    }
  });

  it("only signs out the confirmed CLI and rejects usage from a refresh started on its previous account", async () => {
    const mutations: unknown[] = [];
    let signedIn = true;
    let authRevision = "observed-a";
    let finishOldRefresh!: (response: Response) => void;
    const api: ClientApiCapability = {
      fetch: async (path, init) => {
        if (path === "quota/antigravity/refresh") return new Promise((resolve) => { finishOldRefresh = resolve; });
        if (init?.method === "POST") {
          mutations.push([path, JSON.parse(String(init.body))]);
          if (path === "quota/antigravity/logout") signedIn = false;
        }
        if (path === "quota/claude/auth") return jsonResponse({ provider: "claude", status: "signed_in", usageConnected: false });
        if (path.startsWith("quota/antigravity/")) return jsonResponse({ provider: "antigravity", ...(signedIn ? { status: "signed_in", authRevision } : { status: "signed_out" }) });
        return jsonResponse(baseSummary(signedIn
          ? { status: "ok", windows: [{ id: "session", usedPercent: 42 }] }
          : { status: "signed_out" }, { status: "not_connected" }));
      },
      subscribe: vi.fn(() => () => {}), resync: vi.fn(),
    };
    const mounted = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-title" }));
    root = mounted.root;
    await flushMicrotasks();
    const signOut = () => mounted.host.querySelector<HTMLButtonElement>('[data-provider="antigravity"] .quota-cli-logout')!.click();
    act(signOut);
    expect(mutations).toEqual([]);
    act(() => document.querySelector<HTMLButtonElement>('[role="alertdialog"] .fc-confirm__button--cancel')!.click());
    expect(mutations).toEqual([]);
    act(signOut);
    authRevision = "observed-b";
    act(() => { window.dispatchEvent(new Event("focus")); });
    await flushMicrotasks();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(mutations).toEqual([]);
    act(() => mounted.host.querySelector<HTMLButtonElement>(".quota-refresh")!.click());
    act(signOut);
    act(() => document.querySelector<HTMLButtonElement>('[role="alertdialog"] .fc-confirm__button--danger')!.click());
    await flushMicrotasks();
    expect(mutations).toEqual([["quota/antigravity/logout", { confirmed: true, authRevision: "observed-b" }]]);
    finishOldRefresh(jsonResponse({ status: "ok", windows: [{ id: "session", usedPercent: 79 }] }));
    await flushMicrotasks();
    expect(getQuotaSummarySnapshot().data?.providers.antigravity).toEqual({ status: "signed_out" });
    expect(getQuotaSummarySnapshot().data?.providers.claude.status).toBe("not_connected");
  });

  it("keeps the new Codex selection and refreshed Antigravity value when an older summary arrives last", async () => {
    const { providers } = baseSummary({ status: "not_connected" });
    const extra: ProviderDto = { status: "ok", windows: [{ id: "session", usedPercent: 72 }] };
    const rows = [
      { id: "primary", primary: true, shortTag: "ABC2", quota: providers.codex },
      { id: "other", primary: false, shortTag: "DEF3", quota: extra },
    ];
    const initial = { providers, codexAccounts: { revision: 1, selectedId: "primary", rows } };
    const selected = { providers: { ...providers, codex: extra }, codexAccounts: { revision: 2, selectedId: "other", rows } };
    let finishRead!: (res: Response) => void;
    let finishSwitch!: (res: Response) => void;
    let first = true;
    const api: ClientApiCapability = {
      fetch: async (path) => {
        if (path === "quota/codex/select") return new Promise<Response>((resolve) => { finishSwitch = resolve; });
        if (path === "quota/antigravity/refresh") return jsonResponse({ status: "ok", fetchedAt: 2500 });
        if (!first) return new Promise<Response>((resolve) => { finishRead = resolve; });
        first = false;
        return jsonResponse(initial);
      },
      subscribe: vi.fn(() => () => {}), resync: vi.fn(),
    };
    const mounted = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-title" }));
    root = mounted.root;
    await flushMicrotasks();
    const toggle = mounted.host.querySelector<HTMLButtonElement>('[data-provider="codex"] button[aria-expanded]')!;
    if (toggle.getAttribute("aria-expanded") === "false") act(() => toggle.click());
    const choose = () => mounted.host.querySelector<HTMLButtonElement>('[data-provider="codex"] button[aria-pressed="false"]')!.click();
    act(() => { mounted.host.querySelector<HTMLButtonElement>(".quota-refresh")!.click(); choose(); });
    await flushMicrotasks();
    finishSwitch(jsonResponse(selected));
    await flushMicrotasks();
    finishRead(jsonResponse(initial));
    await flushMicrotasks();
    expect(getQuotaSummarySnapshot().data).toMatchObject({
      codexAccounts: { selectedId: "other" }, providers: { codex: extra, antigravity: { fetchedAt: 2500 } },
    });
    act(choose);
    act(() => { resetUnmigratedStoresForConnectionSwitch(); });
    finishSwitch(jsonResponse(initial));
    await flushMicrotasks();
    expect(getQuotaSummarySnapshot().data).toBeNull();
  });

  it("preserves both summary and Antigravity updates across either response order, isolates GET failure, deduplicates in-flight POST, and drops late POST across server switch", async () => {
    const t1 = Date.now();
    let resolveSummary!: (res: Response) => void;
    let resolveAgyPost!: (res: Response) => void;
    let summaryCount = 0;
    let agyPostCount = 0;

    const api: ClientApiCapability = {
      fetch: vi.fn((path: string) => {
        if (path === "quota/antigravity/refresh") {
          agyPostCount += 1;
          return new Promise<Response>((resolve) => { resolveAgyPost = resolve; });
        }
        summaryCount += 1;
        if (summaryCount === 1) {
          return Promise.resolve(jsonResponse(baseSummary({ status: "not_connected" })));
        }
        return new Promise<Response>((resolve) => { resolveSummary = resolve; });
      }),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };

    const mounted = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-title" }));
    root = mounted.root;
    await flushMicrotasks();

    const globalRefresh = mounted.host.querySelector<HTMLButtonElement>(".quota-refresh")!;
    const agySection = () => mounted.host.querySelector<HTMLElement>('[data-provider="antigravity"]')!;

    // 1. Order A: POST finishes BEFORE slow GET; duplicate click while in flight deduplicates POST
    act(() => { globalRefresh.click(); });
    expect(agySection().textContent).toContain("Reading Antigravity usage…");
    act(() => { globalRefresh.click(); });
    expect(agyPostCount).toBe(1);
    expect(getAntigravityRefreshState().inFlight).toBe(true);

    resolveAgyPost(jsonResponse({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25 }],
      fetchedAt: t1,
    } satisfies ProviderDto));
    await flushMicrotasks();
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "antigravity")?.windows?.[0]?.usedPercent).toBe(25);

    // Slow GET resolves later with stale antigravity + updated claude(40%) — must keep both 25% and 40%
    const summaryOrderA = baseSummary(
      { status: "not_connected" },
      { status: "ok", windows: [{ id: "session", usedPercent: 40 }], fetchedAt: t1 },
    );
    resolveSummary(jsonResponse(summaryOrderA));
    await flushMicrotasks();
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "antigravity")?.windows?.[0]?.usedPercent).toBe(25);
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "claude")?.windows?.[0]?.usedPercent).toBe(40);

    // 2. Order B: GET finishes FIRST, then POST finishes in the same microtask turn before passive effects flush
    act(() => { globalRefresh.click(); });
    expect(agyPostCount).toBe(2);

    const summaryOrderB = baseSummary(
      { status: "ok", windows: [{ id: "session", usedPercent: 25 }], fetchedAt: t1 },
      { status: "ok", windows: [{ id: "session", usedPercent: 55 }], fetchedAt: t1 + 1_000 },
    );
    resolveSummary(jsonResponse(summaryOrderB));
    resolveAgyPost(jsonResponse({
      status: "ok",
      windows: [{ id: "session", usedPercent: 60 }],
      fetchedAt: t1 + 1_000,
    } satisfies ProviderDto));
    await flushMicrotasks();
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "claude")?.windows?.[0]?.usedPercent).toBe(55);
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "antigravity")?.windows?.[0]?.usedPercent).toBe(60);
    expect(mounted.host.querySelector<HTMLElement>('[data-provider="claude"]')?.textContent).toContain("55%");
    expect(agySection().textContent).toContain("60%");

    // 3. GET failure does not block POST update
    act(() => { globalRefresh.click(); });
    expect(agyPostCount).toBe(3);
    resolveSummary(jsonResponse({ error: "summary_down" }, false, 500));
    resolveAgyPost(jsonResponse({
      status: "ok",
      windows: [{ id: "session", usedPercent: 72 }],
      fetchedAt: t1 + 2_000,
    } satisfies ProviderDto));
    await flushMicrotasks();
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "antigravity")?.windows?.[0]?.usedPercent).toBe(72);
    expect(agySection().textContent).toContain("72%");

    // 4. Start another refresh, then switch servers before POST finishes -> late response must be dropped
    act(() => { globalRefresh.click(); });
    expect(agyPostCount).toBe(4);
    act(() => { resetUnmigratedStoresForConnectionSwitch(); });
    expect(getQuotaSummarySnapshot().data).toBeNull();
    expect(getAntigravityRefreshState().inFlight).toBe(false);

    resolveAgyPost(jsonResponse({
      status: "ok",
      windows: [{ id: "session", usedPercent: 99 }],
      fetchedAt: t1 + 10_000,
    } satisfies ProviderDto));
    await flushMicrotasks();
    expect(getQuotaSummarySnapshot().data).toBeNull();
  });

  it("renders unified single-account rows in models layout, enforces Claude usage consent, and clears stale emails on auth transitions", async () => {
    let claudeAuth: Record<string, unknown> = {
      provider: "claude",
      status: "signed_in",
      email: "claude-user@example.test",
      authRevision: "rev-c1",
      usageConnected: false,
    };
    let agyAuth: Record<string, unknown> = {
      provider: "antigravity",
      status: "signed_in",
      email: "agy-user@example.test",
      authRevision: "rev-a1",
    };
    const api: ClientApiCapability = {
      fetch: vi.fn(async (path: string) => {
        if (path === "quota/claude/auth") return jsonResponse(claudeAuth);
        if (path === "quota/antigravity/auth") return jsonResponse(agyAuth);
        return jsonResponse(baseSummary());
      }),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };
    const claudeQuota: ProviderDto = {
      status: "ok",
      plan: "Claude Max",
      windows: [
        { id: "session", usedPercent: 18 },
        { id: "weekly", usedPercent: 45 },
      ],
    };
    const agyQuota: ProviderDto = {
      status: "ok",
      windows: [
        { id: "model", scope: "pool:gemini", label: "Gemini 4", usedPercent: 25 },
        { id: "weekly", label: "Weekly" },
      ],
    };
    const t = getT("en");
    const renderBoth = () => createElement("div", null,
      createElement(CliAuthControls, { provider: "claude", api, status: "ok", quota: claudeQuota, layout: "models", t }),
      createElement(CliAuthControls, { provider: "antigravity", api, status: "ok", quota: agyQuota, layout: "models", t }),
    );
    const mounted = mount(renderBoth());
    root = mounted.root;
    await flushMicrotasks();

    const claudeRow = () => mounted.host.querySelector<HTMLElement>('[data-cli="claude"]')!;
    const agyRow = () => mounted.host.querySelector<HTMLElement>('[data-cli="antigravity"]')!;

    // Claude with consent off: shows email, keeps consent switch, hides usage bars and plan, no multi-account controls.
    expect(claudeRow().querySelector(".quota-account-row")).not.toBeNull();
    expect(claudeRow().textContent).toContain("claude-user@example.test");
    expect(claudeRow().textContent).not.toContain("18%");
    expect(claudeRow().textContent).not.toContain("Claude Max");
    expect(claudeRow().querySelectorAll(".quota-account-track")).toHaveLength(0);
    expect(mounted.host.querySelector<HTMLInputElement>('input[role="switch"]')?.checked).toBe(false);
    expect(claudeRow().querySelector(".quota-account-choice")).toBeNull();

    // Antigravity signed in: shows email and only the measured pool window (no empty bar for unmeasured Weekly).
    expect(agyRow().querySelector(".quota-account-row")).not.toBeNull();
    expect(agyRow().textContent).toContain("agy-user@example.test");
    expect(agyRow().textContent).toContain("Gemini 4");
    expect(agyRow().textContent).toContain("25%");
    expect(agyRow().querySelectorAll(".quota-account-track")).toHaveLength(1);

    // Enable Claude usage consent and transition Antigravity to email-less signed_in -> Claude shows bars, Antigravity drops stale email.
    claudeAuth = { ...claudeAuth, usageConnected: true };
    agyAuth = { provider: "antigravity", status: "signed_in", authRevision: "rev-a2" };
    act(() => { window.dispatchEvent(new Event("focus")); });
    await flushMicrotasks();

    expect(claudeRow().textContent).toContain("18%");
    expect(claudeRow().textContent).toContain("45%");
    expect(claudeRow().textContent).toContain("Claude Max");
    expect(claudeRow().querySelectorAll(".quota-account-track")).toHaveLength(2);
    expect(agyRow().textContent).not.toContain("agy-user@example.test");
    expect(agyRow().textContent).toContain("Signed in.");

    // Transition Antigravity to signed_out (even if a payload erroneously carried an email) -> email is stripped.
    agyAuth = { provider: "antigravity", status: "signed_out", email: "leaked@example.test" };
    act(() => { window.dispatchEvent(new Event("focus")); });
    await flushMicrotasks();
    expect(agyRow().textContent).not.toContain("leaked@example.test");
    expect(agyRow().textContent).toContain("Sign in");

    // Server switch clears cached auth and emails immediately.
    claudeAuth = { provider: "claude", status: "unknown" };
    agyAuth = { provider: "antigravity", status: "unknown" };
    act(() => { resetUnmigratedStoresForConnectionSwitch(); });
    expect(mounted.host.textContent).not.toContain("claude-user@example.test");
    await flushMicrotasks();
    expect(mounted.host.textContent).not.toContain("claude-user@example.test");
  });

  it("renders read-only per-account Codex quota comparison in mobile settings and preserves login when disconnected", async () => {
    const t0 = Date.now();
    const codexPrimary: ProviderDto = {
      status: "ok",
      plan: "Codex Pro 20x",
      windows: [
        { id: "session", usedPercent: 18, resetsAt: t0 + 2 * 3_600_000 },
        { id: "weekly", usedPercent: 64, resetsAt: t0 + 5 * 86_400_000 },
      ],
      creditBalance: { unlimited: false, balance: "345.22" },
    };
    const multiSummary: QuotaSummaryDto = {
      providers: {
        ...baseSummary().providers,
        codex: codexPrimary,
      },
      codexAccounts: {
        revision: 1,
        selectedId: "acct-1",
        rows: [
          { id: "acct-1", primary: true, shortTag: "A1B2", email: "dup@example.test", workspace: "Studio", quota: codexPrimary },
          {
            id: "acct-2",
            primary: false,
            shortTag: "C3D4",
            email: "dup@example.test",
            workspace: "Studio",
            quota: {
              status: "ok",
              plan: "Plus",
              windows: [{ id: "weekly", label: "Weekly" }],
              creditBalance: { unlimited: true },
            },
          },
          {
            id: "acct-3",
            primary: false,
            shortTag: "E5F6",
            quota: { status: "expired" },
          },
        ],
      },
    };
    const disconnectedSummary: QuotaSummaryDto = {
      providers: {
        ...baseSummary().providers,
        codex: { status: "not_connected" },
      },
    };
    let currentSummary = multiSummary;
    const api: ClientApiCapability = {
      fetch: vi.fn(async () => jsonResponse(currentSummary)),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };
    const disconnect = connectQuotaSummaryApi(api);
    try {
      const mounted = mount(quotaSettingsSection.render?.());
      root = mounted.root;
      await flushMicrotasks();

      const codex = () => mounted.host.querySelector<HTMLElement>('[data-provider="codex"]')!;
      expect(codex().querySelectorAll("button")).toHaveLength(0);
      const cards = [...codex().querySelectorAll<HTMLElement>(".quota-m-account")];
      expect(cards).toHaveLength(3);

      // Account 1: active, disambiguated with shortTag, plan stripped of provider prefix, both windows + credits.
      expect(cards[0]!.dataset.selected).toBe("true");
      expect(cards[0]!.textContent).toContain("dup@example.test");
      expect(cards[0]!.textContent).toContain("Studio · A1B2");
      expect(cards[0]!.textContent).toContain("Pro 20x");
      expect(cards[0]!.textContent).toContain("In use");
      expect(cards[0]!.textContent).toContain("18%");
      expect(cards[0]!.textContent).toContain("64%");
      expect(cards[0]!.textContent).toContain("345.22");
      expect(cards[0]!.querySelectorAll('[role="progressbar"]')).toHaveLength(2);

      // Account 2: not selected, disambiguated with C3D4, unmeasured window shows – without progressbar, unlimited credits.
      expect(cards[1]!.dataset.selected).toBeUndefined();
      expect(cards[1]!.textContent).toContain("Studio · C3D4");
      expect(cards[1]!.textContent).toContain("Plus");
      expect(cards[1]!.textContent).not.toContain("In use");
      expect(cards[1]!.textContent).toContain("Unlimited credits");
      expect(cards[1]!.querySelectorAll('[role="progressbar"]')).toHaveLength(0);

      // Account 3: email-less shortTag fallback, read-only expired notice, no buttons.
      expect(cards[2]!.textContent).toContain("Account E5F6");
      expect(cards[2]!.textContent).toContain("expired");

      // Selected primary account expired with rows present: preserves legacy LoginRows alongside per-account list.
      currentSummary = {
        providers: { ...baseSummary().providers, codex: { status: "expired" } },
        codexAccounts: {
          revision: 2,
          selectedId: "acct-1",
          rows: [
            { id: "acct-1", primary: true, shortTag: "A1B2", email: "primary@example.test", quota: { status: "expired" } },
            { id: "acct-2", primary: false, shortTag: "C3D4", email: "second@example.test", quota: codexPrimary },
          ],
        },
      };
      act(() => { resetUnmigratedStoresForConnectionSwitch(); });
      act(() => { mounted.root.render(<div key="expired-primary">{quotaSettingsSection.render?.()}</div>); });
      await flushMicrotasks();
      expect(codex().querySelectorAll(".quota-m-account")).toHaveLength(2);
      expect(codex().querySelectorAll("button").length).toBeGreaterThan(0);

      // No active account (selectedId: null): mobile read-only notice without action buttons or legacy LoginRows.
      currentSummary = {
        providers: { ...baseSummary().providers, codex: { status: "not_connected" } },
        codexAccounts: {
          revision: 3,
          selectedId: null,
          rows: [
            { id: "acct-1", primary: true, shortTag: "A1B2", quota: codexPrimary },
          ],
        },
      };
      act(() => { resetUnmigratedStoresForConnectionSwitch(); });
      act(() => { mounted.root.render(<div key="unselected">{quotaSettingsSection.render?.()}</div>); });
      await flushMicrotasks();
      expect(codex().querySelectorAll("button")).toHaveLength(0);
      expect(codex().textContent).toContain("No account is currently in use.");
      expect(codex().textContent).not.toContain("Select an account to use Codex.");

      // Disconnected without codexAccounts preserves existing Codex login action.
      currentSummary = disconnectedSummary;
      act(() => { resetUnmigratedStoresForConnectionSwitch(); });
      act(() => { mounted.root.render(<div key="disconnected">{quotaSettingsSection.render?.()}</div>); });
      await flushMicrotasks();
      expect(codex().querySelectorAll(".quota-m-account")).toHaveLength(0);
      expect(codex().querySelectorAll("button").length).toBeGreaterThan(0);
    } finally {
      disconnect();
    }
  });
});
