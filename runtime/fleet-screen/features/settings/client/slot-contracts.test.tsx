// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FontSlot } from "../../../slots/index.js";
import {
  bindTestStorage,
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeSlotValue,
  type BoundTestStorage,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage, LOCALE_STORAGE_KEY } from "../../../core/client/src/runtime/screen-storage.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  bindTransitionalServer,
  bindTransitionalSlots,
} from "../../../core/client/src/runtime/transitional/index.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import type { BrowserEngineState } from "../../browser/client/browser-engine.js";
import { persistDisplayLanguage } from "./appearance-preferences.js";
import { loadDeviceFontsFromSlot, resetDeviceFontsState } from "./device-fonts.js";
import {
  browserSettingsSectionVisible,
  LanguageCard,
  readNativeBrowserSettingsCapability,
} from "./sections.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let testStorage: BoundTestStorage | null = null;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  testStorage = bindTestStorage({ coalesceMs: 0 });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  testStorage?.unbind();
  testStorage = null;
  resetDeviceFontsState();
  vi.restoreAllMocks();
});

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

  it("writes display language to both device storage key and server global settings", async () => {
    const backend = createFakeDeviceStorage();
    const storage = createScreenStorage({ backend, coalesceMs: 0 });
    cleanups.push(() => storage.dispose());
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

    // LanguageCard defaults to the bound ScreenStorage.device while issuing the server language update.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ state: { language: "en" } }), { status: 200, headers: { "content-type": "application/json" } }),
    );

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const state = { language: "ko" } as unknown as GlobalSettingsState;
    act(() => {
      root!.render(<LanguageCard state={state} saving={false} />);
    });
    const enButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === "English",
    );
    expect(enButton).toBeDefined();
    await act(async () => { enButton!.click(); });
    testStorage!.storage.flush();
    expect(testStorage!.device.map.get(LOCALE_STORAGE_KEY)).toBe("en");
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/v1/settings/global",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ language: "en" }) }),
    );
  });

  it("gates browser settings section using pages and shell.managed slots", () => {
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

    const fake = createFakeScreenSlots({ withPages: true, withManaged: true });
    fake.managed!.targets.set(["srv-managed"]);
    cleanups.push(bindTransitionalSlots(fake.slots));

    const managedServer = createServerStore({
      connection: createFakeServerConnection({ id: "srv-managed", kind: "home", status: "open" }),
      screenStorage: testStorage!.storage,
    });
    cleanups.push(() => managedServer.dispose());
    cleanups.push(bindTransitionalServer(managedServer));
    expect(readNativeBrowserSettingsCapability()).toEqual({ hasNativePages: true, managedTarget: true });

    const unmanagedServer = createServerStore({
      connection: createFakeServerConnection({ id: "srv-remote", kind: "remote", status: "open" }),
      screenStorage: testStorage!.storage,
    });
    cleanups.push(() => unmanagedServer.dispose());
    cleanups.push(bindTransitionalServer(unmanagedServer));
    expect(readNativeBrowserSettingsCapability()).toEqual({ hasNativePages: true, managedTarget: false });
  });
});
