// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  bindBrowserTabPresence,
  resolveBrowserPresenceLayer,
  setBrowserPresenceSurfaceResolver,
  type BrowserPresenceSurfaceLayer,
} from "./browser-presence.js";

describe("browser-presence shared layer wrapper", () => {
  afterEach(() => {
    setBrowserPresenceSurfaceResolver(null);
  });

  it("resolves through the single shared surface hook without creating a duplicate surface", () => {
    const fakeStore = {} as ServerStore;
    expect(resolveBrowserPresenceLayer(fakeStore, document)).toBeNull();

    const fakeLayer: BrowserPresenceSurfaceLayer = {
      registerTarget: vi.fn(),
    };
    const resolver = vi.fn(() => fakeLayer);
    setBrowserPresenceSurfaceResolver(resolver);

    expect(resolveBrowserPresenceLayer(fakeStore, document)).toBe(fakeLayer);
    expect(resolver).toHaveBeenCalledWith(fakeStore, document);
  });

  it("binds tab target and viewport anchor without activating on bind and isolates late disposal", () => {
    const offAnchor = vi.fn();
    const activate = vi.fn();
    const setMode = vi.fn();
    const panelDispose = vi.fn();
    const layerDispose = vi.fn();
    const registerAnchor = vi.fn(() => offAnchor);
    const registerTarget = vi.fn(() => ({
      registerAnchor,
      activate,
      setMode,
      dispose: panelDispose,
    }));
    const layer: BrowserPresenceSurfaceLayer & { readonly dispose: ReturnType<typeof vi.fn> } = {
      registerTarget,
      dispose: layerDispose,
    };

    const panelElement = document.createElement("div");
    const viewportElement = document.createElement("div");
    const binding = bindBrowserTabPresence({
      layer,
      tabId: "tab-9",
      pageEpoch: 2,
      panelElement,
      viewportElement,
    });

    expect(binding).not.toBeNull();
    expect(binding?.target).toBe("tab:tab-9:2");
    expect(binding?.anchor).toBe("viewport");
    expect(registerTarget).toHaveBeenCalledWith({
      surface: "browser",
      target: "tab:tab-9:2",
      element: panelElement,
    });
    expect(registerAnchor).toHaveBeenCalledWith({
      anchor: "viewport",
      element: viewportElement,
    });
    expect(activate).not.toHaveBeenCalled();
    expect(setMode).not.toHaveBeenCalled();

    binding!.dispose();
    binding!.dispose(); // idempotent
    binding!.activate("editing"); // late call after dispose must be ignored
    binding!.setMode("viewing");

    expect(offAnchor).toHaveBeenCalledTimes(1);
    expect(panelDispose).toHaveBeenCalledTimes(1);
    expect(activate).not.toHaveBeenCalled();
    expect(setMode).not.toHaveBeenCalled();
    expect(layerDispose).not.toHaveBeenCalled();
  });
});
