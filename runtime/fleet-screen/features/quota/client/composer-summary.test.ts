// @vitest-environment jsdom

import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ProviderDto, QuotaSummaryDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { PROVIDER_ORDER_DEFAULT, type ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";
import type { ClientSettingsCapability } from "../../settings/shared/client-ports.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../../../core/client/src/runtime/store-classification.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const view = vi.hoisted(() => ({ effective: "desktop" as "desktop" | "mobile" }));
const closeSettingsModal = vi.hoisted(() => vi.fn());
const openSettingsSurface = vi.hoisted(() => vi.fn());

vi.mock("../../../core/client/src/integration/view-mode-store.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../core/client/src/integration/view-mode-store.js")>(),
  getViewModeSnapshot: () => view,
}));
vi.mock("../../settings/client/settings-door.js", () => ({ closeSettingsModal, openSettingsSurface }));

const {
  placePopover,
  QUOTA_PANEL_OPEN_EVENT,
  QuotaToolbarSummary,
  reorderVisibleProviders,
  requestQuotaPanelOpen,
  ringPresentationOf,
  summaryLines,
  toolbarReadings,
} = await import("./toolbar-summary.js");
const { connectQuotaSummaryApi, publishQuotaSummary } = await import("./summary-store.js");
const { connectQuotaToolbarSetting } = await import("./toolbar-setting.js");
const { quotaClient } = await import("./index.js");

function summary(visible: boolean): HTMLElement {
  const element = document.createElement("div");
  element.className = "quota-toolbar-summary";
  element.getClientRects = () => (visible ? [new DOMRect(0, 0, 10, 10)] : []) as unknown as DOMRectList;
  document.body.append(element);
  return element;
}

function makeQuotaData(overrides: Partial<Record<ProviderId, ProviderDto>> = {}): QuotaSummaryDto {
  const providers: Record<string, ProviderDto> = {
    claude: {
      status: "ok",
      windows: [
        { id: "session", usedPercent: 18 },
        { id: "weekly", usedPercent: 42 },
      ],
      fetchedAt: 1_000,
    },
    anthropic: { status: "signed_out" },
    codex: {
      status: "ok",
      windows: [{ id: "session", usedPercent: 86 }],
      fetchedAt: 1_000,
    },
    gemini: { status: "signed_out" },
    antigravity: { status: "not_connected" },
    ...overrides,
  };
  return { providers } as unknown as QuotaSummaryDto;
}

function pointerEvent(type: string, init: {
  readonly pointerId?: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly button?: number;
  readonly buttons?: number;
  readonly isPrimary?: boolean;
  readonly pointerType?: string;
} = {}): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
    buttons: init.buttons ?? 1,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(event, "isPrimary", { value: init.isPrimary ?? true });
  Object.defineProperty(event, "pointerType", { value: init.pointerType ?? "mouse" });
  return event;
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("composer quota summary", () => {
  beforeEach(() => { vi.useFakeTimers(); view.effective = "desktop"; closeSettingsModal.mockReset(); openSettingsSurface.mockReset(); });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  it("registers above the chat composer, not in the sidebar", () => {
    // 쿼터 링은 사령관·지휘관 대화 입력창 위 줄의 오른쪽 끝에 선다. 사이드바 바닥에는 기여하지 않는다.
    expect("sidebarFooterEntries" in quotaClient).toBe(false);
    expect(quotaClient.composerTopEntries?.map((entry) => entry.id)).toEqual(["summary"]);
  });

  it("continues a composer sign-in under Models > Provider connections", () => {
    summary(true);
    const onModels = vi.fn();
    window.addEventListener("fleet:open-models-page", onModels);
    try {
      requestQuotaPanelOpen();
      expect(closeSettingsModal).toHaveBeenCalledOnce();
      vi.runAllTimers();
    } finally {
      window.removeEventListener("fleet:open-models-page", onModels);
    }
    expect(onModels).toHaveBeenCalledWith(expect.objectContaining({ detail: { section: "providers" } }));
  });

  it("falls back to the centered sign-in panel when no summary is visible", () => {
    summary(false);
    const onModels = vi.fn();
    const onPanel = vi.fn();
    window.addEventListener("fleet:open-models-page", onModels);
    window.addEventListener(QUOTA_PANEL_OPEN_EVENT, onPanel);
    try {
      requestQuotaPanelOpen();
      vi.runAllTimers();
    } finally {
      window.removeEventListener("fleet:open-models-page", onModels);
      window.removeEventListener(QUOTA_PANEL_OPEN_EVENT, onPanel);
    }
    expect(onModels).not.toHaveBeenCalled();
    expect(onPanel).toHaveBeenCalledOnce();
  });

  it("goes to Settings › Usage on a phone", () => {
    view.effective = "mobile";
    requestQuotaPanelOpen();
    expect(openSettingsSurface).toHaveBeenCalledOnce();
    expect(closeSettingsModal).not.toHaveBeenCalled();
  });

  it("opens upward from the composer row's right edge", () => {
    const placed = placePopover({ left: 900, width: 300, top: 760, bottom: 796 }, { width: 1440, height: 900 }, "end");
    expect(placed.left! + placed.width).toBe(1200);
    expect(placed.bottom).toBe(900 - 754);
    expect(placed.top).toBeUndefined();
  });
});

describe("rail quota ring percent and reorder contracts", () => {
  let root: Root | null = null;
  let disconnectSetting: (() => void) | null = null;
  let disconnectApi: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    view.effective = "desktop";
    delete document.documentElement.dataset.stateMotion;
    resetUnmigratedStoresForConnectionSwitch();
  });

  afterEach(() => {
    if (root) {
      act(() => { root!.unmount(); });
      root = null;
    }
    disconnectSetting?.();
    disconnectSetting = null;
    disconnectApi?.();
    disconnectApi = null;
    delete document.documentElement.dataset.stateMotion;
    document.body.replaceChildren();
    resetUnmigratedStoresForConnectionSwitch();
    vi.useRealTimers();
  });

  it("always shows percent for readable rail rings without elevating normal rings, while leaving top/capsule and unreadable rings unchanged", () => {
    const data = makeQuotaData({
      antigravity: {
        status: "ok",
        windows: [{ id: "session", usedPercent: 98 }],
        fetchedAt: 1_000,
      },
    });
    const shown: readonly ProviderId[] = ["claude", "codex", "antigravity", "gemini"];
    const readings = toolbarReadings(data, shown, PROVIDER_ORDER_DEFAULT);
    const byId = (id: ProviderId) => readings.find((r) => r.id === id)!;

    // Normal readable ring: rail shows percent without capsule elevation; top & capsule stay hidden.
    const claudeRail = ringPresentationOf(byId("claude"), data, "rail");
    expect(claudeRail.showPercent).toBe(true);
    expect(claudeRail.elevated).toBe(false);
    expect(claudeRail.pillLines.map((line) => line.percent)).toEqual([18, 42]);
    expect(ringPresentationOf(byId("claude"), data, "top").showPercent).toBe(false);
    expect(ringPresentationOf(byId("claude"), data, "capsule").showPercent).toBe(false);

    // Warning/critical readable rings remain elevated in rail and top.
    const codexRail = ringPresentationOf(byId("codex"), data, "rail");
    expect(codexRail.elevated).toBe(true);
    expect(codexRail.showPercent).toBe(true);
    const antigravityRail = ringPresentationOf(byId("antigravity"), data, "rail");
    expect(antigravityRail.elevated).toBe(true);
    expect(antigravityRail.showPercent).toBe(true);

    // Single scoped pool (e.g. Antigravity Gemini 5h + weekly) keeps two short+long lines and elevates on risk pressure.
    const scopedData = makeQuotaData({
      antigravity: {
        status: "ok",
        fetchedAt: 1_000,
        windows: [
          {
            id: "weekly",
            scope: "pool:gemini-models",
            usedPercent: 35,
            period: { durationMs: 7 * 86_400_000, durationBasis: "catalog" },
            risk: { cadence: "weekly", elapsedFraction: 0.14, paceRatio: 2.5, pressure: "critical" },
          },
          {
            id: "session",
            scope: "pool:gemini-models",
            usedPercent: 47,
            period: { durationMs: 5 * 3_600_000, durationBasis: "catalog" },
            risk: { cadence: "session", elapsedFraction: 0.44, paceRatio: 1.07, pressure: "ok" },
          },
          { id: "weekly", scope: "pool:claude-and-gpt-models", usedPercent: 99 },
        ],
      },
    });
    const agyReading = toolbarReadings(scopedData, ["antigravity"], PROVIDER_ORDER_DEFAULT)[0]!;
    expect(agyReading.lines.map((line) => [line.id, line.usedPercent])).toEqual([["session", 47], ["weekly", 35]]);
    const agyRing = ringPresentationOf(agyReading, scopedData, "top");
    expect(agyRing.severity).toBe("critical");
    expect(agyRing.elevated).toBe(true);
    expect(agyRing.pillLines).toEqual([
      { percent: 47, severity: "normal" },
      { percent: 35, severity: "critical" },
    ]);
    // Distinct pools still collapse to one most-urgent line per pool.
    expect(summaryLines([
      { id: "session", scope: "pool:a", usedPercent: 20 },
      { id: "weekly", scope: "pool:a", usedPercent: 60 },
      { id: "weekly", scope: "pool:b", usedPercent: 40 },
    ]).map((line) => [line.scope, line.usedPercent])).toEqual([["pool:a", 60], ["pool:b", 40]]);

    // Disconnected and loading rings never show percent or placeholders in rail.
    const geminiRail = ringPresentationOf(byId("gemini"), data, "rail");
    expect(geminiRail.disconnected).toBe(true);
    expect(geminiRail.showPercent).toBe(false);
    expect(geminiRail.pillLines).toEqual([]);
    const loadingRail = ringPresentationOf(byId("claude"), null, "rail");
    expect(loadingRail.loading).toBe(true);
    expect(loadingRail.showPercent).toBe(false);
    expect(loadingRail.pillLines).toEqual([]);
  });

  it("reorders only visible providers while preserving hidden providers at their original slots", () => {
    const fullOrder: readonly ProviderId[] = [
      "claude",
      "anthropic",
      "codex",
      "gemini",
      "antigravity",
    ];
    // Hidden: anthropic (1), antigravity (4)
    const visible: readonly ProviderId[] = ["claude", "codex", "gemini"];

    // Forward move: claude (visible 0) -> visible 2 (after gemini)
    const movedForward = reorderVisibleProviders(fullOrder, visible, "claude", 2);
    expect(movedForward).toEqual([
      "codex",
      "anthropic",
      "gemini",
      "claude",
      "antigravity",
    ]);

    // Backward move: gemini (visible 2) -> visible 0
    const movedBackward = reorderVisibleProviders(fullOrder, visible, "gemini", 0);
    expect(movedBackward).toEqual([
      "gemini",
      "anthropic",
      "claude",
      "codex",
      "antigravity",
    ]);

    // Clamping out-of-range targets and preserving order on no-op / hidden source
    expect(reorderVisibleProviders(fullOrder, visible, "claude", 99)).toEqual([
      "codex",
      "anthropic",
      "gemini",
      "claude",
      "antigravity",
    ]);
    expect(reorderVisibleProviders(fullOrder, visible, "claude", 0)).toEqual(fullOrder);
    expect(reorderVisibleProviders(fullOrder, visible, "anthropic", 2)).toEqual(fullOrder);
  });

  async function mountRail(options: {
    readonly shown: readonly ProviderId[];
    readonly providerOrder: readonly ProviderId[];
  }) {
    const writes: Array<Record<string, unknown>> = [];
    const settings: ClientSettingsCapability = {
      read: vi.fn(async () => ({
        toolbarProviders: [...options.shown],
        providerOrder: [...options.providerOrder],
      })),
      write: vi.fn(async (doc: Record<string, unknown>) => {
        writes.push(doc);
      }),
    };
    const api: ClientApiCapability = {
      fetch: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => makeQuotaData(),
      }) as unknown as Response),
      subscribe: vi.fn(() => () => {}),
      resync: vi.fn(),
    };
    disconnectSetting = connectQuotaToolbarSetting(settings);
    disconnectApi = connectQuotaSummaryApi(api);
    publishQuotaSummary(makeQuotaData(), Date.now());
    await flushMicrotasks();

    const host = document.createElement("div");
    document.body.append(host);
    const anchorRef = createRef<HTMLElement>();
    anchorRef.current = host;
    root = createRoot(host);
    act(() => {
      root!.render(createElement(QuotaToolbarSummary, {
        popoverAnchorRef: anchorRef,
        layout: "desktop",
        placement: "rail",
      }));
    });
    await flushMicrotasks();

    const mockSlotRects = () => {
      const buttons = [...host.querySelectorAll<HTMLButtonElement>(".quota-toolbar-summary__ring")];
      buttons.forEach((button, index) => {
        const top = 100 + index * 33;
        Object.defineProperty(button, "offsetTop", { configurable: true, value: index * 33 });
        Object.defineProperty(button, "offsetHeight", { configurable: true, value: 24 });
        button.getBoundingClientRect = () => new DOMRect(0, top, 54, 24);
      });
      return buttons;
    };

    return { host, writes, mockSlotRects };
  }

  it("keeps each Codex account's own usage when the active account changes", async () => {
    const { host } = await mountRail({ shown: ["codex"], providerOrder: PROVIDER_ORDER_DEFAULT });
    const { providers } = makeQuotaData();
    const rows = [
      { id: "primary", primary: true, shortTag: "AB23", email: "first@example.invalid", quota: providers.codex },
      { id: "second", primary: false, shortTag: "CD45", email: "other@example.invalid", quota: {
        status: "ok", windows: [{ id: "session", usedPercent: 31 }],
      } },
    ] as const;
    for (const [index, selected] of rows.entries()) {
      act(() => { publishQuotaSummary({
        providers: { ...providers, codex: selected.quota },
        codexAccounts: { revision: index + 1, selectedId: selected.id, rows },
      }, Date.now()); });
      const buttons = [...host.querySelectorAll<HTMLButtonElement>("button[data-provider=codex]")];
      expect(buttons).toHaveLength(rows.length);
      expect(buttons[0]?.getAttribute("aria-label")).toContain(selected.email);
      for (const row of rows) {
        const button = buttons.find((item) => item.getAttribute("aria-label")?.includes(row.email));
        expect(button?.textContent).toContain(`${row.quota.windows?.[0]?.usedPercent}%`);
      }
    }
  });

  it("reorders rail rings on pointer drag preserving hidden providers and suppresses trailing click", async () => {
    const fullOrder: readonly ProviderId[] = [
      "claude",
      "anthropic",
      "codex",
      "gemini",
      "antigravity",
    ];
    const { host, writes, mockSlotRects } = await mountRail({
      shown: ["claude", "codex", "gemini"],
      providerOrder: fullOrder,
    });

    const buttons = mockSlotRects();
    expect(buttons.map((b) => b.dataset.provider)).toEqual(["claude", "codex", "gemini"]);

    const claudeBtn = buttons[0]!;
    // Drag claude (slot 0, center 112) down past gemini (slot 2, center 178) to center 190
    act(() => {
      claudeBtn.dispatchEvent(pointerEvent("pointerdown", { pointerId: 7, clientX: 20, clientY: 112 }));
    });
    act(() => {
      window.dispatchEvent(pointerEvent("pointermove", { pointerId: 7, clientX: 20, clientY: 190 }));
    });
    expect(host.querySelector(".quota-toolbar-summary")?.classList.contains("is-reordering")).toBe(true);
    expect(claudeBtn.classList.contains("is-dragging")).toBe(true);

    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", { pointerId: 7, clientX: 20, clientY: 190 }));
    });
    await flushMicrotasks();

    // Persisted order preserves hidden providers (anthropic@1, antigravity@4)
    expect(writes).toHaveLength(1);
    expect(writes[0]?.providerOrder).toEqual([
      "codex",
      "anthropic",
      "gemini",
      "claude",
      "antigravity",
    ]);
    const reordered = [...host.querySelectorAll<HTMLButtonElement>(".quota-toolbar-summary__ring")].map((b) => b.dataset.provider);
    expect(reordered).toEqual(["codex", "gemini", "claude"]);

    // Trailing browser click after drop must NOT open the quota popover
    act(() => { claudeBtn.click(); });
    expect(document.querySelector(".quota-popover")).toBeNull();
  });

  it("preserves click-to-open below drag threshold and cancels drag cleanly on Escape", async () => {
    const fullOrder: readonly ProviderId[] = [
      "claude",
      "anthropic",
      "codex",
      "gemini",
      "antigravity",
    ];
    const { host, writes, mockSlotRects } = await mountRail({
      shown: ["claude", "codex", "gemini"],
      providerOrder: fullOrder,
    });

    const buttons = mockSlotRects();
    const claudeBtn = buttons[0]!;

    // 1) Drag past threshold, then press Escape -> cancels without saving and suppresses click on later release
    act(() => {
      claudeBtn.dispatchEvent(pointerEvent("pointerdown", { pointerId: 3, clientX: 20, clientY: 112 }));
      window.dispatchEvent(pointerEvent("pointermove", { pointerId: 3, clientX: 20, clientY: 160 }));
    });
    expect(claudeBtn.classList.contains("is-dragging")).toBe(true);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(claudeBtn.classList.contains("is-dragging")).toBe(false);
    expect(writes).toHaveLength(0);
    // Later pointer release + click still suppressed
    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", { pointerId: 3, clientX: 20, clientY: 160 }));
      claudeBtn.click();
    });
    expect(document.querySelector(".quota-popover")).toBeNull();
    act(() => { vi.advanceTimersByTime(10); });

    // 2) Short press (< 5px) + click opens the popover as before without reordering
    act(() => {
      claudeBtn.dispatchEvent(pointerEvent("pointerdown", { pointerId: 4, clientX: 20, clientY: 112 }));
      window.dispatchEvent(pointerEvent("pointermove", { pointerId: 4, clientX: 21, clientY: 114 }));
      window.dispatchEvent(pointerEvent("pointerup", { pointerId: 4, clientX: 21, clientY: 114 }));
      claudeBtn.click();
    });
    expect(writes).toHaveLength(0);
    expect(document.querySelector(".quota-popover")).not.toBeNull();
    await flushMicrotasks();
  });
});
