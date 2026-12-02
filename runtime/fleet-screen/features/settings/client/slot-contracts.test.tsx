// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DevicePreferences, FontSlot } from "../../../slots/index.js";
import { bindTestStorage, createFakeDeviceStorage, createFakeSlotValue, type BoundTestStorage } from "../../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage, LOCALE_STORAGE_KEY } from "../../../core/client/src/runtime/screen-storage.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import type { BrowserEngineState } from "../../browser/client/browser-engine.js";
import { persistDisplayLanguage, useDevicePreferences, type DeviceAppearanceSnapshot } from "./appearance-preferences.js";
import { loadDeviceFontsFromSlot, resetDeviceFontsState } from "./device-fonts.js";
import { browserSettingsSectionVisible, LanguageCard } from "./sections.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let testStorage: BoundTestStorage | null = null;

beforeEach(() => {
  testStorage = bindTestStorage();
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  testStorage?.unbind();
  testStorage = null;
  resetDeviceFontsState();
  vi.restoreAllMocks();
});

function createFakePreferences(): {
  readonly preferences: DevicePreferences;
  readonly systemScheme: ReturnType<typeof createFakeSlotValue<"dark" | "light">>;
} {
  const colorMode = createFakeSlotValue<"system" | "dark" | "light">("system");
  const textSize = createFakeSlotValue<"small" | "default" | "large">("default");
  const systemScheme = createFakeSlotValue<"dark" | "light">("dark");
  return {
    systemScheme,
    preferences: {
      colorMode,
      setColorMode: (mode) => colorMode.set(mode),
      textSize,
      setTextSize: (size) => textSize.set(size),
      systemScheme,
    },
  };
}

describe("settings slot contracts (B2)", () => {
  it("enumerates, denies, and handles failures through FontSlot.listDeviceFonts", async () => {
    const grantedSlot: FontSlot = {
      deviceFonts: createFakeSlotValue<"granted" | "prompt" | "denied" | "unavailable">("granted"),
      bundled: ["Inter"],
      scale: createFakeSlotValue(1),
      listDeviceFonts: async () => [
        { family: "Zed Mono", monospace: true },
        { family: "Apple SD Gothic Neo", monospace: false },
        { family: "apple sd gothic neo", monospace: false },
      ],
    };
    const loaded = await loadDeviceFontsFromSlot(grantedSlot);
    expect(loaded).toEqual({
      status: "loaded",
      fonts: [
        { family: "Apple SD Gothic Neo", monospace: false, uiSuitable: true },
        { family: "Zed Mono", monospace: true, uiSuitable: false },
      ],
    });

    resetDeviceFontsState();
    const deniedSlot: FontSlot = {
      deviceFonts: createFakeSlotValue<"granted" | "prompt" | "denied" | "unavailable">("prompt"),
      bundled: [],
      scale: createFakeSlotValue(1),
      listDeviceFonts: async () => null,
    };
    expect(await loadDeviceFontsFromSlot(deniedSlot)).toEqual({ status: "denied" });

    resetDeviceFontsState();
    const failingSlot: FontSlot = {
      deviceFonts: createFakeSlotValue<"granted" | "prompt" | "denied" | "unavailable">("granted"),
      bundled: [],
      scale: createFakeSlotValue(1),
      listDeviceFonts: async () => { throw new Error("font enumeration failed"); },
    };
    expect(await loadDeviceFontsFromSlot(failingSlot)).toEqual({ status: "failed" });
  });

  it("tracks DevicePreferences when present and returns null when preferences slot is null", () => {
    const snapshots: Array<DeviceAppearanceSnapshot | null> = [];
    function Probe({ preferences }: { readonly preferences: DevicePreferences | null }) {
      const value = useDevicePreferences(preferences);
      snapshots.push(value);
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    // Web/Desktop (preferences === null) -> screen owns appearance/text-size settings.
    act(() => { root!.render(<Probe preferences={null} />); });
    expect(snapshots.at(-1)).toBeNull();

    // Mobile (preferences !== null) -> resolves "system" via systemScheme and reacts to updates.
    const { preferences, systemScheme } = createFakePreferences();
    act(() => { root!.render(<Probe preferences={preferences} />); });
    expect(snapshots.at(-1)).toEqual({
      colorMode: "system",
      textSize: "default",
      systemScheme: "dark",
      resolvedScheme: "dark",
    });

    act(() => { systemScheme.set("light"); });
    expect(snapshots.at(-1)?.resolvedScheme).toBe("light");

    act(() => {
      preferences.setColorMode("dark");
      preferences.setTextSize("large");
    });
    expect(snapshots.at(-1)).toEqual({
      colorMode: "dark",
      textSize: "large",
      systemScheme: "light",
      resolvedScheme: "dark",
    });
  });

  it("writes display language to both device storage key and server global settings", async () => {
    const backend = createFakeDeviceStorage();
    const storage = createScreenStorage({ backend, coalesceMs: 0 });
    const savedOnServer: string[] = [];

    const ok = await persistDisplayLanguage("ko", {
      deviceStorage: storage.device,
      saveServerLanguage: async (lang) => {
        savedOnServer.push(lang);
        return true;
      },
    });
    storage.flush();
    expect(ok).toBe(true);
    expect(backend.map.get(LOCALE_STORAGE_KEY)).toBe("ko");
    expect(savedOnServer).toEqual(["ko"]);

    // LanguageCard dual-writes LOCALE_STORAGE_KEY via deviceStorage while issuing server update.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ language: "en" }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const state = { language: "ko" } as unknown as GlobalSettingsState;
    act(() => {
      root!.render(<LanguageCard state={state} saving={false} deviceStorage={storage.device} />);
    });
    const enButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === "English",
    );
    expect(enButton).toBeDefined();
    await act(async () => { enButton!.click(); });
    storage.flush();
    expect(backend.map.get(LOCALE_STORAGE_KEY)).toBe("en");
    expect(fetchSpy).toHaveBeenCalled();
    storage.dispose();
  });

  it("gates browser settings section using hasNativePages and managedTarget slots", () => {
    const native: Exclude<BrowserEngineState, null> = {
      available: true,
      surfaceMode: "native",
      executionHost: { managed: true, connected: true, status: "connected", hostLabel: null, platform: "darwin", accessPath: "loopback" },
    };
    const local = { remoteAccess: { enabled: false } } as unknown as GlobalSettingsState;

    expect(browserSettingsSectionVisible({ hasNativePages: false, managedTarget: true, state: local, engine: native })).toBe(false);
    expect(browserSettingsSectionVisible({ hasNativePages: true, managedTarget: false, state: local, engine: native })).toBe(false);
    expect(browserSettingsSectionVisible({ hasNativePages: true, managedTarget: true, state: local, engine: native })).toBe(true);
    expect(browserSettingsSectionVisible({ hasNativePages: true, managedTarget: true, state: local, engine: null })).toBe(true);
  });
});
