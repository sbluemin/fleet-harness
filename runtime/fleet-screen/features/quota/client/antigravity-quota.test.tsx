// @vitest-environment jsdom

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ProviderDto, QuotaSummaryDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { PROVIDER_ORDER_DEFAULT } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { resetUnmigratedStoresForConnectionSwitch } from "../../../core/client/src/runtime/store-classification.js";
import { QuotaPanel } from "./quota-panel.js";
import { getAntigravityRefreshState, getQuotaSummarySnapshot, providerDtoOf } from "./summary-store.js";
import { ringPresentationOf, toolbarReadings } from "./toolbar-summary.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(payload: unknown, ok = true, status = ok ? 200 : 500): Response {
  return {
    ok,
    status,
    json: async () => payload,
  } as unknown as Response;
}

function baseSummary(antigravity?: ProviderDto): QuotaSummaryDto {
  const providers: Record<string, ProviderDto> = {
    anthropic: { status: "signed_out" },
    claude: { status: "ok", windows: [{ id: "session", usedPercent: 10 }], fetchedAt: 1_000 },
    codex: { status: "ok", windows: [{ id: "session", usedPercent: 20 }], fetchedAt: 1_000 },
    gemini: { status: "signed_out" },
    "muse-code": { status: "signed_out" },
    opencode: { status: "signed_out" },
    xai: { status: "signed_out" },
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

  it("leaves periodic reads to the host: never POSTs refresh on mount, global refresh, or ticks; POSTs only on explicit click, shows unknown usage as –, and preserves cache on failure", async () => {
    const t0 = Date.now();
    const calls: Array<{ readonly path: string; readonly method: string; readonly body?: unknown }> = [];
    // agy가 `remaining_fraction`을 빼고 준 버킷은 `usedPercent` 없는 창으로 온다.
    const windows = [
      { id: "session", usedPercent: 25 },
      { id: "weekly", label: "Weekly", resetsAt: t0 + 3 * 3_600_000 },
      { id: "weekly", scope: "pool:claude-and-gpt-models", usedPercent: 99 },
    ] as const;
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
        // Old-server compatible: omit antigravity on initial summary
        return jsonResponse(baseSummary());
      }),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };

    const mounted = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-title" }));
    root = mounted.root;
    await flushMicrotasks();

    // 1. Initial load: zero POSTs, unqueried message shown (not error)
    const agySection = () => mounted.host.querySelector<HTMLElement>('[data-provider="antigravity"]')!;
    expect(agySection()).not.toBeNull();
    expect(agySection().textContent).toContain("Not checked yet");
    expect(calls.filter((c) => c.path === "quota/antigravity/refresh")).toHaveLength(0);

    // 2. Global Refresh button calls summary?force=1 only, never POST antigravity
    const globalRefresh = mounted.host.querySelector<HTMLButtonElement>(".quota-refresh")!;
    act(() => { globalRefresh.click(); });
    await flushMicrotasks();
    expect(calls.some((c) => c.path === "quota/summary?force=1")).toBe(true);
    expect(calls.filter((c) => c.path === "quota/antigravity/refresh")).toHaveLength(0);

    // 3. Explicit Antigravity Refresh click calls POST quota/antigravity/refresh with JSON {}
    const agyRefreshBtn = () => agySection().querySelector<HTMLButtonElement>(".quota-disconnect")!;
    act(() => { agyRefreshBtn().click(); });
    await flushMicrotasks();
    const agyPosts = calls.filter((c) => c.path === "quota/antigravity/refresh");
    expect(agyPosts).toHaveLength(1);
    expect(agyPosts[0]).toEqual({ path: "quota/antigravity/refresh", method: "POST", body: "{}" });
    expect(agySection().textContent).toContain("Session");
    expect(agySection().textContent).toContain("25%");
    expect(agySection().textContent).not.toContain("99%");
    expect(agySection().textContent).toContain("Updated just now");
    // 사용률을 모르는 창은 막대 없이 빈 값과 리셋 시각만 보이고, 수치로 꾸미지 않는다.
    expect(agySection().textContent).toContain("Weekly–");
    expect(agySection().textContent).toContain("Resets in 3h");
    expect(agySection().textContent).not.toContain("NaN");
    expect(agySection().querySelectorAll('[role="progressbar"]')).toHaveLength(1);

    // 4. Local elapsed-time tick updates label without calling POST again
    await act(async () => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(agySection().textContent).toContain("Updated 5m ago");
    expect(calls.filter((c) => c.path === "quota/antigravity/refresh")).toHaveLength(1);

    // 5. Subsequent refresh failure preserves cached 25% window and fetchedAt
    nextAgyResponse = async () =>
      jsonResponse({
        status: "error",
        windows,
        fetchedAt: t0,
      } satisfies ProviderDto);
    act(() => { agyRefreshBtn().click(); });
    await flushMicrotasks();
    expect(calls.filter((c) => c.path === "quota/antigravity/refresh")).toHaveLength(2);
    expect(agySection().textContent).toContain("25%");
    expect(agySection().textContent).toContain("5m ago");

    // Toolbar readings still surface the cached Antigravity window even in error state
    const readings = toolbarReadings(getQuotaSummarySnapshot().data, PROVIDER_ORDER_DEFAULT, PROVIDER_ORDER_DEFAULT);
    const agyReading = readings.find((r) => r.id === "antigravity");
    expect(agyReading?.lines.map((line) => line.usedPercent)).toEqual([25]);

    // 모든 창의 사용률을 모르면 도구모음 링은 수치 없는 빈 링이다.
    const unknownOnly = baseSummary({ status: "ok", windows: [{ id: "weekly", label: "Weekly" }], fetchedAt: t0 });
    const unknownReading = toolbarReadings(unknownOnly, PROVIDER_ORDER_DEFAULT, PROVIDER_ORDER_DEFAULT).find((r) => r.id === "antigravity")!;
    expect(unknownReading.lines).toEqual([]);
    expect(ringPresentationOf(unknownReading, unknownOnly)).toMatchObject({ percent: null, disconnected: false, pillLines: [] });
  });

  it("drops late POST responses across server switch and protects newer POST results from late GET summary", async () => {
    const t1 = Date.now();
    let resolveSlowSummary!: (res: Response) => void;
    let resolveAgyPost!: (res: Response) => void;
    let summaryCount = 0;

    const api: ClientApiCapability = {
      fetch: vi.fn((path: string) => {
        if (path === "quota/antigravity/refresh") {
          return new Promise<Response>((resolve) => { resolveAgyPost = resolve; });
        }
        summaryCount += 1;
        if (summaryCount === 1) {
          return Promise.resolve(jsonResponse(baseSummary({ status: "not_connected" })));
        }
        return new Promise<Response>((resolve) => { resolveSlowSummary = resolve; });
      }),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };

    const mounted = mount(createElement(QuotaPanel, { api, locale: "en", labelId: "q-title" }));
    root = mounted.root;
    await flushMicrotasks();

    // Start a slow GET quota/summary?force=1
    act(() => { mounted.host.querySelector<HTMLButtonElement>(".quota-refresh")!.click(); });
    // Click Antigravity Refresh twice while in flight (deduplicated)
    const agyBtn = mounted.host.querySelector<HTMLButtonElement>('[data-provider="antigravity"] .quota-disconnect')!;
    act(() => { agyBtn.click(); });
    act(() => { agyBtn.click(); });
    expect(agyBtn.disabled).toBe(true);

    // Complete POST before slow GET resolves
    resolveAgyPost(jsonResponse({
      status: "ok",
      windows: [{ id: "session", usedPercent: 25 }],
      fetchedAt: t1,
    } satisfies ProviderDto));
    await flushMicrotasks();
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "antigravity")?.windows?.[0]?.usedPercent).toBe(25);

    // Now the earlier slow GET resolves with stale unqueried antigravity — must NOT overwrite 25%
    resolveSlowSummary(jsonResponse(baseSummary({ status: "not_connected" })));
    await flushMicrotasks();
    expect(providerDtoOf(getQuotaSummarySnapshot().data, "antigravity")?.windows?.[0]?.usedPercent).toBe(25);

    // Start another POST, then switch servers before it finishes -> late response must be dropped
    act(() => { agyBtn.click(); });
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
});
