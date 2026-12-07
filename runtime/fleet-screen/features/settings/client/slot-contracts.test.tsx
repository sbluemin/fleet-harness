// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DesktopCompanionControls, FontSlot } from "../../../slots/index.js";
import { mountScreen } from "../../../core/client/src/app/mount-screen.js";
import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  bindTestStorage,
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeSlotValue,
  createFakeSocket,
  type BoundTestStorage,
  type FakeSocketLike,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage, LOCALE_STORAGE_KEY } from "../../../core/client/src/runtime/screen-storage.js";
import { getScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import type { BrowserEngineState } from "../../browser/client/browser-engine.js";
import { DesktopCompanionIntroLink } from "../../onboarding/client/desktop-companion-intro.js";
import { FEATURE_CARDS } from "../../onboarding/client/feature-cards.js";
import { DESKTOP_COMPANION_INTRO_SEEN_KEY } from "../../onboarding/client/seen-store.js";
import { persistDisplayLanguage } from "./appearance-preferences.js";
import {
  loadDeviceFontsFromSlot,
  resetDeviceFontsState,
  resolveDeviceFontsUi,
  type DeviceFontsAvailability,
  type DeviceFontsState,
  type DeviceFontsUi,
} from "./device-fonts.js";
import { ExperimentsSection } from "./experiments-section.js";
import { hydrateGlobalSettings, setGlobalSettingsField } from "./global-settings-store.js";
import {
  browserSettingsSectionVisible,
  LanguageCard,
  readNativeBrowserSettingsCapability,
  TypographyCard,
} from "./sections.js";
import { requestDesktopCompanionRowHighlight, takeDesktopCompanionRowHighlight } from "./taskforce-highlight.js";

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
    expect(await loadDeviceFontsFromSlot(deniedSlot)).toEqual({ status: "declined" });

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

    // LanguageCard defaults to the bound ScreenStorage.device while routing PUT /api/v1/settings/global through active ServerStore.
    const requests: Array<{ readonly path: string; readonly method: string; readonly body: string }> = [];
    const conn = createFakeServerConnection({
      id: "srv-lang",
      kind: "home",
      status: "open",
      onRequest: (path, init) => {
        requests.push({ path, method: init?.method ?? "GET", body: String(init?.body ?? "") });
        return Response.json({ state: { language: "en" } });
      },
    });
    const server = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    cleanups.push(() => server.dispose());
    cleanups.push(bindActiveServerForTest(server));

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
    expect(requests).toContainEqual({
      path: "/api/v1/settings/global",
      method: "PUT",
      body: JSON.stringify({ language: "en" }),
    });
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
    cleanups.push(bindScreenSlotsForTest(fake.slots));

    const managedServer = createServerStore({
      connection: createFakeServerConnection({ id: "srv-managed", kind: "home", status: "open" }),
      screenStorage: testStorage!.storage,
    });
    cleanups.push(() => managedServer.dispose());
    cleanups.push(bindActiveServerForTest(managedServer));
    expect(readNativeBrowserSettingsCapability()).toEqual({ hasNativePages: true, managedTarget: true });

    const unmanagedServer = createServerStore({
      connection: createFakeServerConnection({ id: "srv-remote", kind: "remote", status: "open" }),
      screenStorage: testStorage!.storage,
    });
    cleanups.push(() => unmanagedServer.dispose());
    cleanups.push(bindActiveServerForTest(unmanagedServer));
    expect(readNativeBrowserSettingsCapability()).toEqual({ hasNativePages: true, managedTarget: false });
  });

  it("drives TypographyCard device-font UI and auto-load from FontSlot.deviceFonts state and transitions", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    cleanups.push(() => {
      HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
      vi.unstubAllGlobals();
    });

    let visibilityState: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    cleanups.push(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
    });

    const serverRequests: string[] = [];
    const server = createServerStore({
      connection: createFakeServerConnection({
        id: "srv-fonts",
        kind: "home",
        status: "open",
        onRequest: (path) => {
          serverRequests.push(path);
          return Response.json({ fonts: [] });
        },
      }),
      screenStorage: testStorage!.storage,
    });
    cleanups.push(() => server.dispose());
    cleanups.push(bindActiveServerForTest(server));

    const fake = createFakeScreenSlots();
    const listDeviceFonts = vi.fn<() => Promise<readonly { readonly family: string; readonly monospace: boolean }[] | null>>();
    const slots = {
      ...fake.slots,
      fonts: { ...fake.slots.fonts, listDeviceFonts },
    };
    cleanups.push(bindScreenSlotsForTest(slots));

    const mountTypography = async () => {
      act(() => root?.unmount());
      container?.remove();
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      const state = { language: "en" } as unknown as GlobalSettingsState;
      await act(async () => {
        root!.render(<TypographyCard state={state} saving={false} />);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      const trigger = container.querySelector<HTMLButtonElement>('[data-font-axis="ui"] .settings-font-trigger');
      expect(trigger).not.toBeNull();
      await act(async () => { trigger!.click(); });
      const popover = document.body.querySelector<HTMLElement>(".settings-font-popover");
      expect(popover).not.toBeNull();
      return popover!;
    };

    const loadButton = (popover: HTMLElement) => popover.querySelector<HTMLButtonElement>(".settings-device-fonts-button");
    const statusNotes = (popover: HTMLElement) => [...popover.querySelectorAll<HTMLElement>('.settings-font-note[role="status"]')].map((n) => n.textContent ?? "");

    // 1. unavailable (default): no button, no denied notice, never calls listDeviceFonts.
    listDeviceFonts.mockResolvedValue([{ family: "Mock Sans", monospace: false }]);
    let popover = await mountTypography();
    expect(loadButton(popover)).toBeNull();
    expect(statusNotes(popover)).toEqual([]);
    expect(listDeviceFonts).toHaveBeenCalledTimes(0);

    // 2. prompt: shows button without auto-calling; clicking when listDeviceFonts returns null
    // keeps only the button without a denied notice (canary behavior when prompt is dismissed).
    listDeviceFonts.mockResolvedValueOnce(null);
    await act(async () => { fake.fonts.deviceFonts.set("prompt"); });
    expect(loadButton(popover)).not.toBeNull();
    expect(listDeviceFonts).toHaveBeenCalledTimes(0);

    await act(async () => {
      loadButton(popover)!.click();
      await Promise.resolve();
    });
    expect(listDeviceFonts).toHaveBeenCalledTimes(1);
    expect(loadButton(popover)).not.toBeNull();
    expect(statusNotes(popover)).toEqual([]);

    // 3. prompt -> granted: removes button and automatically calls listDeviceFonts().
    listDeviceFonts.mockResolvedValueOnce([{ family: "Mock Sans", monospace: false }]);
    await act(async () => {
      fake.fonts.deviceFonts.set("granted");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listDeviceFonts).toHaveBeenCalledTimes(2);
    expect(loadButton(popover)).toBeNull();
    expect(statusNotes(popover)).toEqual([]);

    // 4. denied -> granted revival: denied shows notice only (no button, 0 calls); switching to granted auto-loads.
    resetDeviceFontsState();
    listDeviceFonts.mockClear();
    listDeviceFonts.mockResolvedValueOnce([{ family: "Revived Sans", monospace: false }]);
    fake.fonts.deviceFonts.set("denied");
    popover = await mountTypography();
    expect(loadButton(popover)).toBeNull();
    expect(statusNotes(popover).some((text) => text.includes("blocks access to local fonts"))).toBe(true);
    expect(listDeviceFonts).toHaveBeenCalledTimes(0);

    await act(async () => {
      fake.fonts.deviceFonts.set("granted");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listDeviceFonts).toHaveBeenCalledTimes(1);
    expect(loadButton(popover)).toBeNull();
    expect(statusNotes(popover)).toEqual([]);

    // 5. granted on hidden tab defers auto-load until visibilitychange makes the document visible.
    resetDeviceFontsState();
    listDeviceFonts.mockClear();
    listDeviceFonts.mockResolvedValueOnce([{ family: "Visible Sans", monospace: false }]);
    visibilityState = "hidden";
    fake.fonts.deviceFonts.set("granted");
    popover = await mountTypography();
    expect(listDeviceFonts).toHaveBeenCalledTimes(0);
    expect(loadButton(popover)).toBeNull();

    visibilityState = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listDeviceFonts).toHaveBeenCalledTimes(1);

    // 6. granted failure does not auto-retry in a loop and shows retry button + failure notice.
    resetDeviceFontsState();
    listDeviceFonts.mockClear();
    listDeviceFonts.mockRejectedValueOnce(new Error("boom"));
    listDeviceFonts.mockResolvedValueOnce([{ family: "Recovered Sans", monospace: false }]);
    fake.fonts.deviceFonts.set("granted");
    popover = await mountTypography();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(listDeviceFonts).toHaveBeenCalledTimes(1);
    expect(loadButton(popover)).not.toBeNull();
    expect(statusNotes(popover).some((text) => text.includes("could not be loaded"))).toBe(true);

    await act(async () => {
      loadButton(popover)!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listDeviceFonts).toHaveBeenCalledTimes(2);
    expect(loadButton(popover)).toBeNull();

    // 7. granted returning null is treated as failure (retry button + failure note, no denied note, no loop).
    resetDeviceFontsState();
    listDeviceFonts.mockClear();
    listDeviceFonts.mockResolvedValueOnce(null);
    listDeviceFonts.mockResolvedValueOnce([{ family: "Retried Sans", monospace: false }]);
    fake.fonts.deviceFonts.set("granted");
    popover = await mountTypography();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(listDeviceFonts).toHaveBeenCalledTimes(1);
    expect(loadButton(popover)).not.toBeNull();
    expect(statusNotes(popover).some((text) => text.includes("could not be loaded"))).toBe(true);
    expect(statusNotes(popover).some((text) => text.includes("blocks access to local fonts"))).toBe(false);

    await act(async () => {
      loadButton(popover)!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listDeviceFonts).toHaveBeenCalledTimes(2);
    expect(loadButton(popover)).toBeNull();
    expect(statusNotes(popover)).toEqual([]);
    // Contract 6.5: TypographyCard never asks home or remote servers for /api/v1/system-fonts.
    expect(serverRequests.filter((path) => path.includes("/api/v1/system-fonts"))).toEqual([]);
  });

  it("maps every (deviceFonts availability x internal status) pair in resolveDeviceFontsUi", () => {
    const availabilities: readonly DeviceFontsAvailability[] = ["unavailable", "denied", "prompt", "granted"];
    const statuses: readonly DeviceFontsState["status"][] = ["idle", "loading", "declined", "failed", "loaded"];
    const expected: Record<DeviceFontsAvailability, Record<DeviceFontsState["status"], DeviceFontsUi>> = {
      unavailable: {
        idle: { button: false, note: null },
        loading: { button: false, note: null },
        declined: { button: false, note: null },
        failed: { button: false, note: null },
        loaded: { button: false, note: null },
      },
      denied: {
        idle: { button: false, note: "denied" },
        loading: { button: false, note: "denied" },
        declined: { button: false, note: "denied" },
        failed: { button: false, note: "denied" },
        loaded: { button: false, note: null },
      },
      prompt: {
        idle: { button: true, note: null },
        loading: { button: true, note: null },
        declined: { button: true, note: null },
        failed: { button: true, note: "failed" },
        loaded: { button: false, note: null },
      },
      granted: {
        idle: { button: false, note: null },
        loading: { button: false, note: null },
        declined: { button: true, note: "failed" },
        failed: { button: true, note: "failed" },
        loaded: { button: false, note: null },
      },
    };
    for (const availability of availabilities) {
      for (const status of statuses) {
        expect(resolveDeviceFontsUi(availability, status)).toEqual(expected[availability][status]);
      }
    }
  });

  it("keeps device font lists strictly in memory across network, sockets, storage, console logs, selection, and server switches", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    cleanups.push(() => {
      HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
      vi.unstubAllGlobals();
    });

    const PROBES = [
      "Zz Fingerprint Probe Alpha",
      "Zz Fingerprint Probe Beta",
      "Zz Fingerprint Probe Gamma",
    ] as const;

    const consoleCalls: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      const orig = console[level];
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        consoleCalls.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" "));
        void orig;
      });
    }

    const deviceBackend = createFakeDeviceStorage();
    const sessionBackend = createFakeDeviceStorage();
    const storage = createScreenStorage({ backend: deviceBackend, sessionBackend, coalesceMs: 0 });
    cleanups.push(bindScreenStorageForTest(storage));
    cleanups.push(() => storage.dispose());

    const serializeHeaders = (headers: HeadersInit | undefined): string => {
      if (!headers) return "";
      if (headers instanceof Headers) return JSON.stringify([...headers.entries()]);
      return JSON.stringify(headers);
    };

    const makeRecordedServer = (id: string) => {
      const requests: Array<{ readonly url: string; readonly method: string; readonly headers: string; readonly body: string }> = [];
      const openedSockets: FakeSocketLike[] = [];
      const baseState = {
        consolePortMode: "dynamic",
        consoleStaticPort: null,
        effectiveConsolePort: 3000,
        language: "en",
        theme: "dark",
      };
      const conn = createFakeServerConnection({
        id,
        kind: "remote",
        status: "open",
        onRequest: (path, init) => {
          const body = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
          requests.push({
            url: path,
            method: init?.method ?? "GET",
            headers: serializeHeaders(init?.headers),
            body,
          });
          if (path === "/api/v1/settings/global" && init?.method === "PUT") {
            return Response.json({ state: baseState });
          }
          return Response.json({ fonts: [] });
        },
        onSocket: () => {
          const sock = createFakeSocket();
          openedSockets.push(sock);
          return { socket: sock, grant: { kind: "chat", expiresAt: Date.now() + 60_000 } };
        },
      });
      const server = createServerStore({ connection: conn, screenStorage: storage });
      cleanups.push(() => server.dispose());
      return { server, requests, openedSockets };
    };

    const assertNoProbeIn = (haystack: string, probes: readonly string[]) => {
      for (const probe of probes) {
        expect(haystack).not.toContain(probe);
      }
    };

    const assertAllSinksClean = (
      servers: ReadonlyArray<{ readonly requests: ReadonlyArray<{ readonly url: string; readonly headers: string; readonly body: string }>; readonly openedSockets: readonly FakeSocketLike[] }>,
      probes: readonly string[],
    ) => {
      storage.flush();
      for (const srv of servers) {
        for (const req of srv.requests) {
          assertNoProbeIn(`${req.url}\n${req.headers}\n${req.body}`, probes);
        }
        for (const sock of srv.openedSockets) {
          for (const frame of sock.sent) {
            assertNoProbeIn(typeof frame === "string" ? frame : String(frame), probes);
          }
        }
      }
      for (const [key, value] of deviceBackend.map.entries()) {
        assertNoProbeIn(`${key}=${value}`, probes);
      }
      for (const [key, value] of sessionBackend.map.entries()) {
        assertNoProbeIn(`${key}=${value}`, probes);
      }
      for (const line of consoleCalls) {
        assertNoProbeIn(line, probes);
      }
    };

    const serverA = makeRecordedServer("srv-remote-a");
    const serverB = makeRecordedServer("srv-remote-b");
    const unbindA = bindActiveServerForTest(serverA.server);
    cleanups.push(unbindA);

    const fake = createFakeScreenSlots();
    fake.fonts.deviceFonts.set("granted");
    const listDeviceFonts = vi.fn(async () => PROBES.map((family) => ({ family, monospace: false })));
    cleanups.push(bindScreenSlotsForTest({
      ...fake.slots,
      fonts: { ...fake.slots.fonts, listDeviceFonts },
    }));

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const settingsState = { language: "en" } as unknown as GlobalSettingsState;

    const flush = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    // 1. Mount with granted -> auto-loads PROBES; open, search, scroll, close -> zero leakage to any sink.
    await act(async () => { root!.render(<TypographyCard state={settingsState} saving={false} />); });
    await flush();
    expect(listDeviceFonts).toHaveBeenCalledTimes(1);

    const uiTrigger = () => container!.querySelector<HTMLButtonElement>('[data-font-axis="ui"] .settings-font-trigger')!;
    await act(async () => { uiTrigger().click(); });
    const popover = document.body.querySelector<HTMLElement>(".settings-font-popover")!;
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain(PROBES[0]);
    expect(popover.textContent).toContain(PROBES[1]);
    expect(popover.textContent).toContain(PROBES[2]);

    // Search and scroll inside the picker.
    const search = popover.querySelector<HTMLInputElement>('input[type="search"]')!;
    const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setInputValue.call(search, "Zz Fingerprint");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const listbox = popover.querySelector<HTMLElement>('[role="listbox"]')!;
    await act(async () => {
      listbox.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    // Close popover via Escape.
    await act(async () => {
      popover.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelector(".settings-font-popover")).toBeNull();

    assertAllSinksClean([serverA, serverB], PROBES);

    // 2. Selecting one font sends ONLY that single chosen name in PUT /api/v1/settings/global; never the other names.
    await act(async () => { uiTrigger().click(); });
    const openPopover = document.body.querySelector<HTMLElement>(".settings-font-popover")!;
    const betaOption = [...openPopover.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent?.includes(PROBES[1]),
    );
    expect(betaOption).toBeDefined();
    await act(async () => { betaOption!.click(); });
    await flush();

    const saveRequests = serverA.requests.filter((req) => req.url === "/api/v1/settings/global" && req.method === "PUT");
    expect(saveRequests).toHaveLength(1);
    expect(saveRequests[0]!.body).toContain(PROBES[1]);
    expect(saveRequests[0]!.body).not.toContain(PROBES[0]);
    expect(saveRequests[0]!.body).not.toContain(PROBES[2]);
    // Storage, sockets, logs, and Server B remain completely clean of ALL probe names (even the chosen one was not written to DeviceStorage).
    assertAllSinksClean([serverB], PROBES);
    for (const [key, value] of deviceBackend.map.entries()) assertNoProbeIn(`${key}=${value}`, PROBES);
    for (const [key, value] of sessionBackend.map.entries()) assertNoProbeIn(`${key}=${value}`, PROBES);

    // 3. Switching active server to Server B and re-assembling screen with the same persisted storage
    // does NOT revive the device font list from storage (must be requested again).
    unbindA();
    cleanups.push(bindActiveServerForTest(serverB.server));
    act(() => root!.unmount());

    // Simulate a fresh screen assembly on the same persisted device/session backends (memory cleared, slot in prompt).
    resetDeviceFontsState();
    const reassembledStorage = createScreenStorage({ backend: deviceBackend, sessionBackend, coalesceMs: 0 });
    cleanups.push(bindScreenStorageForTest(reassembledStorage));
    cleanups.push(() => reassembledStorage.dispose());
    fake.fonts.deviceFonts.set("prompt");
    listDeviceFonts.mockClear();

    root = createRoot(container);
    await act(async () => { root!.render(<TypographyCard state={settingsState} saving={false} />); });
    await flush();
    expect(listDeviceFonts).toHaveBeenCalledTimes(0);

    await act(async () => { uiTrigger().click(); });
    const afterReassembly = document.body.querySelector<HTMLElement>(".settings-font-popover")!;
    expect(afterReassembly).not.toBeNull();
    for (const probe of PROBES) {
      expect(afterReassembly.textContent).not.toContain(probe);
    }
    expect(afterReassembly.querySelector(".settings-device-fonts-button")).not.toBeNull();
    assertAllSinksClean([serverB], PROBES);
    // Contract 6.5: neither remote server ever receives /api/v1/system-fonts.
    expect(serverA.requests.filter((req) => req.url.includes("/api/v1/system-fonts"))).toEqual([]);
    expect(serverB.requests.filter((req) => req.url.includes("/api/v1/system-fonts"))).toEqual([]);
  });

  it("gates Desktop Companion feature card autoShow, link fallback, and highlights DesktopCompanionRow on request", async () => {
    takeDesktopCompanionRowHighlight();
    cleanups.push(() => { takeDesktopCompanionRowHighlight(); });

    const companionCard = FEATURE_CARDS.find((card) => card.seenKey === DESKTOP_COMPANION_INTRO_SEEN_KEY);
    expect(companionCard).toBeDefined();
    expect(FEATURE_CARDS.at(-1)?.seenKey).toBe(DESKTOP_COMPANION_INTRO_SEEN_KEY);

    const baseSettings = {
      language: "ko",
      experiments: { computerUse: false, computerUseRemotePreview: false, commandBoard: false, theWorld: false },
    } as unknown as GlobalSettingsState;
    const makeCompanion = (enabledInitial: boolean): DesktopCompanionControls => ({
      enabled: createFakeSlotValue(enabledInitial),
      setEnabled: vi.fn(),
      enter: vi.fn(),
    });

    // Only auto-shows on Fleet Desktop when companion is disabled.
    expect(companionCard!.autoShow(baseSettings, { companion: makeCompanion(false) })).toBe(true);
    expect(companionCard!.autoShow(baseSettings, { companion: makeCompanion(true) })).toBe(false);
    expect(companionCard!.autoShow(baseSettings, { companion: null })).toBe(false);

    // Web/mobile replay (no companion slot) renders safe desktop-only notice without requesting highlight.
    const webFake = createFakeScreenSlots();
    cleanups.push(bindScreenSlotsForTest(webFake.slots));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => { root!.render(<DesktopCompanionIntroLink onLeave={vi.fn()} />); });
    expect(container.querySelector("button.tfi-link")).toBeNull();
    expect(container.querySelector(".dci-desktop-only-note")).not.toBeNull();
    expect(takeDesktopCompanionRowHighlight()).toBe(0);

    // Desktop link closes card and requests DesktopCompanionRow highlight; row flashes and scrolls into view.
    const desktopCompanion = makeCompanion(false);
    const desktopFake = createFakeScreenSlots();
    const desktopSlots = {
      ...desktopFake.slots,
      shell: { ...desktopFake.slots.shell, companion: desktopCompanion },
    };
    cleanups.push(bindScreenSlotsForTest(desktopSlots));
    const scrollIntoView = vi.fn();
    const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    cleanups.push(() => { HTMLElement.prototype.scrollIntoView = prevScrollIntoView; });

    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    cleanups.push(() => rafSpy.mockRestore());

    act(() => {
      root!.render(<ExperimentsSection state={baseSettings} saving={false} />);
    });
    const companionRow = container.querySelector<HTMLElement>("[data-companion-sub-row]");
    expect(companionRow).not.toBeNull();
    expect(companionRow!.classList.contains("is-experiment-target")).toBe(false);

    act(() => {
      requestDesktopCompanionRowHighlight();
    });
    act(() => {
      while (rafCallbacks.length > 0) rafCallbacks.shift()?.(16);
    });
    expect(companionRow!.classList.contains("is-experiment-target")).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(takeDesktopCompanionRowHighlight()).toBe(0);
  });

  it("syncs global settings language changes to device storage and slots.shell.setLocale even when a device locale was already persisted", async () => {
    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("EventSource", class {
      readyState = 1;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      close() {}
    });
    cleanups.push(() => {
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      vi.unstubAllGlobals();
    });

    const serverState: GlobalSettingsState = {
      consolePortMode: "dynamic",
      consoleStaticPort: null,
      language: "ko",
      theme: "dark",
      lightMotion: false,
      experiments: { computerUse: false, computerUseRemotePreview: false, commandBoard: false, theWorld: false },
      seenFeatureTours: [],
      shortcuts: {},
    } as unknown as GlobalSettingsState;

    const conn = createFakeServerConnection({
      id: "srv-locale-sync",
      kind: "home",
      label: "Locale Sync Server",
      status: "open",
      onRequest: (reqPath, init) => {
        if (reqPath === "/api/v1/settings/global" && init?.method === "PUT") {
          const patch = JSON.parse(String(init.body ?? "{}")) as Partial<GlobalSettingsState>;
          return Response.json({ state: { ...serverState, ...patch } });
        }
        if (reqPath === "/api/v1/settings/global") {
          return Response.json(serverState);
        }
        if (reqPath.startsWith("/api/v1/objectives/records")) {
          return Response.json({ objectiveRecords: [] });
        }
        return Response.json({}, { status: 404 });
      },
    });
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      layout: "wide",
      routeBase: "",
      withWindow: false,
      storageInitial: { [LOCALE_STORAGE_KEY]: "ko" },
    });

    container = document.createElement("div");
    document.body.append(container);
    const handle = mountScreen(container, bundle.slots);
    cleanups.push(() => {
      act(() => handle.unmount());
    });

    const flush = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    };

    await flush();
    expect(bundle.shell.locales.at(-1)).toBe("ko");
    expect(document.documentElement.lang).toBe("ko");

    // Simulate PUT /api/v1/settings/global -> language: "en" even with persisted device locale "ko".
    await act(async () => {
      await setGlobalSettingsField("language", "en");
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    getScreenStorage().flush();

    expect(bundle.storage.map.get(LOCALE_STORAGE_KEY)).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(bundle.shell.locales.at(-1)).toBe("en");

    // Simulate external server sync back to "ko" (hydrateGlobalSettings).
    await act(async () => {
      hydrateGlobalSettings({ ...serverState, language: "ko" });
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    getScreenStorage().flush();

    expect(bundle.storage.map.get(LOCALE_STORAGE_KEY)).toBe("ko");
    expect(document.documentElement.lang).toBe("ko");
    expect(bundle.shell.locales.at(-1)).toBe("ko");
  });
});
