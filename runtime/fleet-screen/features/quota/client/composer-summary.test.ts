// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuotaWindow } from "@fleet-console/protocol/features/ai-gateway/shared/quota";

const view = vi.hoisted(() => ({ effective: "desktop" as "desktop" | "mobile" }));
const closeSettingsModal = vi.hoisted(() => vi.fn());
const openSettingsSurface = vi.hoisted(() => vi.fn());

vi.mock("../../../core/client/src/integration/view-mode-store.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../core/client/src/integration/view-mode-store.js")>(),
  getViewModeSnapshot: () => view,
}));
vi.mock("../../settings/client/settings-door.js", () => ({ closeSettingsModal, openSettingsSurface }));

const { placePopover, QUOTA_PANEL_OPEN_EVENT, requestQuotaPanelOpen } = await import("./toolbar-summary.js");
const { meterSeverity, riskNote } = await import("./quota-panel.js");
const { quotaClient } = await import("./index.js");

function summary(visible: boolean): HTMLElement {
  const element = document.createElement("div");
  element.className = "quota-toolbar-summary";
  element.getClientRects = () => (visible ? [new DOMRect(0, 0, 10, 10)] : []) as unknown as DOMRectList;
  document.body.append(element);
  return element;
}

describe("composer quota summary", () => {
  beforeEach(() => { vi.useFakeTimers(); view.effective = "desktop"; closeSettingsModal.mockReset(); openSettingsSurface.mockReset(); });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  it("registers above the chat composer, not in the sidebar", () => {
    // 쿼터 링은 사령관·지휘관 대화 입력창 위 줄의 오른쪽 끝에 선다. 사이드바 바닥에는 기여하지 않는다.
    expect("sidebarFooterEntries" in quotaClient).toBe(false);
    expect(quotaClient.composerTopEntries?.map((entry) => entry.id)).toEqual(["summary"]);
  });

  it("opens the popover from the visible composer summary after closing the settings modal", () => {
    const composer = summary(true);
    const onComposer = vi.fn();
    composer.addEventListener("fleet:quota-toolbar-open", onComposer);
    requestQuotaPanelOpen();
    expect(closeSettingsModal).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(onComposer).toHaveBeenCalledOnce();
  });

  it("falls back to the centered sign-in panel when no summary is visible", () => {
    const hidden = summary(false);
    const onHidden = vi.fn();
    const onPanel = vi.fn();
    hidden.addEventListener("fleet:quota-toolbar-open", onHidden);
    window.addEventListener(QUOTA_PANEL_OPEN_EVENT, onPanel);
    try {
      requestQuotaPanelOpen();
      vi.runAllTimers();
    } finally {
      window.removeEventListener(QUOTA_PANEL_OPEN_EVENT, onPanel);
    }
    expect(onHidden).not.toHaveBeenCalled();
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

describe("quota meter risk note", () => {
  const now = 1_000_000;
  const t = ((key: string, vars?: Record<string, unknown>) =>
    `${key}(${Object.entries(vars ?? {}).map(([name, value]) => `${name}=${String(value)}`).join(",")})`
  ) as unknown as Parameters<typeof riskNote>[2];

  const makeWindow = (usedPercent: number, risk?: QuotaWindow["risk"]): QuotaWindow => ({
    id: "weekly",
    usedPercent,
    ...(risk ? { risk } : {}),
  });

  it("omits pace note when pressure is elevated or critical on usage alone while keeping warning severity", () => {
    const elevatedUsage = makeWindow(84, { pressure: "elevated", paceRatio: 1.02, elapsedFraction: 0.82 });
    expect(meterSeverity(elevatedUsage)).toBe("warning");
    expect(riskNote(elevatedUsage, now, t)).toBeNull();

    const criticalUsage = makeWindow(96, { pressure: "critical", paceRatio: 1.0, elapsedFraction: 0.96 });
    expect(meterSeverity(criticalUsage)).toBe("critical");
    expect(riskNote(criticalUsage, now, t)).toBeNull();
  });

  it("keeps pace note when paceRatio reaches the elevated or critical threshold", () => {
    const elevatedPace = makeWindow(64, { pressure: "elevated", paceRatio: 1.1, elapsedFraction: 0.58 });
    expect(meterSeverity(elevatedPace)).toBe("warning");
    expect(riskNote(elevatedPace, now, t)).toBe("quota.meter.pace(n=1.1)");

    const criticalPace = makeWindow(44, { pressure: "critical", paceRatio: 1.5, elapsedFraction: 0.29 });
    expect(meterSeverity(criticalPace)).toBe("critical");
    expect(riskNote(criticalPace, now, t)).toBe("quota.meter.pace(n=1.5)");
  });

  it("prefers live exhaustion forecast over pace note", () => {
    const projected = makeWindow(84, {
      pressure: "elevated",
      paceRatio: 1.02,
      elapsedFraction: 0.82,
      projectedExhaustionAt: now + 3_600_000,
    });
    expect(riskNote(projected, now, t)).toBe("quota.meter.exhausts(t=1h 0m)");

    const lapsed = makeWindow(44, {
      pressure: "critical",
      paceRatio: 1.5,
      projectedExhaustionAt: now - 60_000,
    });
    expect(riskNote(lapsed, now, t)).toBe("quota.meter.pace(n=1.5)");
  });
});
