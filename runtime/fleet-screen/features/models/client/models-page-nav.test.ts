// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const closeSettingsModal = vi.hoisted(() => vi.fn());

vi.mock("../../settings/client/settings-door.js", () => ({ closeSettingsModal }));

const { getActiveStageViewId, closeStageView } = await import("../../workspace/client/conversation/stage-view-store.js");
const { getRequestedModelsSection, installModelsPageNav, MODELS_STAGE_ID, OPEN_MODELS_PAGE_EVENT, openModelsPage } = await import("./models-page-nav.js");

describe("openModelsPage", () => {
  beforeEach(() => { closeSettingsModal.mockReset(); });
  afterEach(() => { closeStageView(); });

  it("closes the settings modal and opens the models stage", () => {
    openModelsPage("providers");
    expect(closeSettingsModal).toHaveBeenCalledOnce();
    expect(getActiveStageViewId()).toBe(MODELS_STAGE_ID);
    expect(getRequestedModelsSection().section).toBe("providers");
  });

  it("opens the CLI runtimes tab", () => {
    openModelsPage("runtimes");
    expect(getActiveStageViewId()).toBe(MODELS_STAGE_ID);
    expect(getRequestedModelsSection().section).toBe("runtimes");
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
      window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT, { detail: { section: "runtimes" } }));
      expect(getRequestedModelsSection()).toEqual({ section: "runtimes", revision: before + 4 });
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
