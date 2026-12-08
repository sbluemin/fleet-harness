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

const { getMobileSheetStack, pushMobileSheet } = await import("../../../core/client/src/chrome/mobile/mobile-store.js");
const { getActiveStageViewId, closeStageView } = await import("../../workspace/client/conversation/stage-view-store.js");
const { getRequestedModelsSection, installModelsPageNav, MODELS_SETTINGS_SECTION_ID, MODELS_STAGE_ID, OPEN_MODELS_PAGE_EVENT, openModelsPage } = await import("./models-page-nav.js");

describe("openModelsPage", () => {
  beforeEach(() => { view.effective = "desktop"; closeSettingsModal.mockReset(); openSettingsSurface.mockReset(); });
  afterEach(() => { closeStageView(); });

  it("closes the settings modal and opens the models stage on desktop", () => {
    openModelsPage("providers");
    expect(closeSettingsModal).toHaveBeenCalledOnce();
    expect(getActiveStageViewId()).toBe(MODELS_STAGE_ID);
    expect(getRequestedModelsSection().section).toBe("providers");
    expect(openSettingsSurface).not.toHaveBeenCalled();
  });

  it("goes to Settings › Models on a phone, above any open sheet", () => {
    view.effective = "mobile";
    pushMobileSheet({ kind: "profile" });
    expect(getMobileSheetStack()).toHaveLength(1);
    openModelsPage();
    expect(getMobileSheetStack()).toHaveLength(0);
    expect(openSettingsSurface).toHaveBeenCalledWith(MODELS_SETTINGS_SECTION_ID);
    expect(getRequestedModelsSection().section).toBe("pool");
    expect(getActiveStageViewId()).toBeNull();
  });

  it("answers the window event with its section, ignoring unknown sections", () => {
    const off = installModelsPageNav(window);
    try {
      const before = getRequestedModelsSection().revision;
      window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT, { detail: { section: "pool" } }));
      expect(getActiveStageViewId()).toBe(MODELS_STAGE_ID);
      expect(getRequestedModelsSection()).toEqual({ section: "pool", revision: before + 1 });
      window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT, { detail: { section: "elsewhere" } }));
      expect(getRequestedModelsSection().section).toBe("pool");
      window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT));
      expect(getRequestedModelsSection().revision).toBe(before + 3);
    } finally {
      off();
    }
    const revision = getRequestedModelsSection().revision;
    window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT, { detail: { section: "providers" } }));
    expect(getRequestedModelsSection().revision).toBe(revision);
  });
});

describe("getRequestedModelsSection", () => {
  it("keeps the same snapshot between requests so a subscribed page does not loop", () => {
    const first = getRequestedModelsSection();
    expect(getRequestedModelsSection()).toBe(first);
    openModelsPage("pool");
    const next = getRequestedModelsSection();
    expect(next).not.toBe(first);
    expect(getRequestedModelsSection()).toBe(next);
    closeStageView();
  });
});
