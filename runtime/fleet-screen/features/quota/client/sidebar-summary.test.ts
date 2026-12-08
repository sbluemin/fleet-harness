// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const view = vi.hoisted(() => ({ effective: "desktop" as "desktop" | "mobile" }));
const closeSettingsModal = vi.hoisted(() => vi.fn());
const openSettingsSurface = vi.hoisted(() => vi.fn());

vi.mock("../../../core/client/src/integration/view-mode-store.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../core/client/src/integration/view-mode-store.js")>(),
  getViewModeSnapshot: () => view,
}));
vi.mock("../../settings/client/settings-door.js", () => ({ closeSettingsModal, openSettingsSurface }));

const { placePopover, QUOTA_PANEL_OPEN_EVENT, requestQuotaPanelOpen } = await import("./toolbar-summary.js");
const { quotaClient } = await import("./index.js");

function summary(placement: string, visible: boolean): HTMLElement {
  const element = document.createElement("div");
  element.className = "quota-toolbar-summary";
  element.dataset.quotaPlacement = placement;
  element.getClientRects = () => (visible ? [new DOMRect(0, 0, 10, 10)] : []) as unknown as DOMRectList;
  document.body.append(element);
  return element;
}

describe("sidebar quota summary", () => {
  beforeEach(() => { vi.useFakeTimers(); view.effective = "desktop"; closeSettingsModal.mockReset(); openSettingsSurface.mockReset(); });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  it("registers in the sidebar footer, not above the chat composer", () => {
    expect(quotaClient.composerTopEntries ?? []).toEqual([]);
    expect(quotaClient.sidebarFooterEntries?.map((entry) => entry.id)).toEqual(["summary"]);
  });

  it("opens the popover from the sidebar summary after closing the settings modal", () => {
    const composer = summary("top", true);
    const sidebar = summary("sidebar", true);
    const onSidebar = vi.fn();
    const onComposer = vi.fn();
    sidebar.addEventListener("fleet:quota-toolbar-open", onSidebar);
    composer.addEventListener("fleet:quota-toolbar-open", onComposer);
    requestQuotaPanelOpen();
    expect(closeSettingsModal).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(onSidebar).toHaveBeenCalledOnce();
    expect(onComposer).not.toHaveBeenCalled();
  });

  it("falls back to the centered sign-in panel when no summary is visible", () => {
    const hidden = summary("sidebar", false);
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

  it("opens upward from the sidebar's left edge toward the stage", () => {
    const placed = placePopover({ left: 0, width: 280, top: 760, bottom: 800 }, { width: 1440, height: 900 }, "start");
    expect(placed.left).toBe(8);
    expect(placed.width).toBe(364);
    expect(placed.bottom).toBe(900 - 754);
    expect(placed.top).toBeUndefined();
  });
});
