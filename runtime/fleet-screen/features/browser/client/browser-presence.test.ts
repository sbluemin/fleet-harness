// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { getServerStorePresenceSurface } from "../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  bindBrowserTabPresence,
  resolveBrowserPresenceLayer,
  type BrowserPresenceSurfaceLayer,
} from "./browser-presence.js";

function createFakeServerStore(): ServerStore {
  const retained = new Map<string, { value: unknown; dispose?: (value: unknown) => void }>();
  return {
    retain<T>(key: string, create: () => T, dispose?: (value: T) => void): T {
      const existing = retained.get(key);
      if (existing) return existing.value as T;
      const value = create();
      retained.set(key, { value, dispose: dispose as ((value: unknown) => void) | undefined });
      return value;
    },
  } as unknown as ServerStore;
}

describe("browser-presence shared layer wrapper", () => {
  it("resolves the exact shared ServerStore surface without creating a duplicate layer", () => {
    expect(resolveBrowserPresenceLayer(null, document)).toBeNull();

    const store = createFakeServerStore();
    const shared = getServerStorePresenceSurface(store, document);
    expect(resolveBrowserPresenceLayer(store, document)).toBe(shared);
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
