// @vitest-environment jsdom
import { bindFleetForTest, getFleetLead, getFleetMachines, requestTo } from "../core/client/src/runtime/fleet.js";
import { openFleet } from "./console-menu.js";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountScreenForTest, type ScreenTestMount } from "../core/client/src/app/mount-screen.js";
import { preloadObjectiveRecordsDesktop } from "../features/workbench/client/workbench.js";
import { getT } from "../core/client/src/i18n/index.js";
import { screenEn, screenKo } from "../core/client/src/i18n/messages/screen.js";
import { navigateConsoleRoute } from "../core/client/src/integration/console-location.js";
import { createClientCapabilities } from "../core/client/src/integration/http-capabilities.js";
import { getServerConsoleState, openKeyboardShortcuts, setServerConsoleState } from "../core/client/src/integration/store.js";
import { createFakeDeviceStorage, createFakeScreenSlots, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import {
  useOptionalScreenSlots,
  useOptionalScreenStorage,
} from "../core/client/src/runtime/screen-context.js";
import {
  ScreenStorageNotBoundError,
  bindScreenRuntimeHost,
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  getScreenSlots,
  getScreenStorage,
  hasScreenStorage,
  isScreenStorageNotBoundError,
} from "../core/client/src/runtime/screen-runtime.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import {
  getServerBootState,
  isServerBootAuthorized,
  markServerSettingsBooted,
  registerServerBootHook,
  resetRegisteredServerBootHooksForTest,
  resetServerBootState,
  runServerBootHooks,
} from "../core/client/src/runtime/server-boot.js";
import { getConversationMachine, moveConversation, onConversationMoved } from "../core/client/src/runtime/conversation-machine.js";
import { chooseMachine, getChosenMachine } from "../core/client/src/runtime/machine-choice.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("core:boot authorization and 10-second closed-server silence (M1-나)", () => {
  let root: HTMLDivElement;
  let activeHandle: ScreenTestMount | null = null;

  beforeEach(() => {
    activeHandle = null;
    window.history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
  });

  afterEach(() => {
    if (activeHandle) {
      const handle = activeHandle;
      activeHandle = null;
      act(() => { handle.unmount(); });
    }
    root.remove();
    resetRegisteredServerBootHooksForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setServerConsoleState(getFleetLead(), {
      bootstrapped: false,
      objectiveRecords: [],
      objectiveRecordsHydrated: false,
      connection: "connecting",
      connectionLostAt: null,
    });
  });

  it("executes registered server boot hooks only once for open/reconnecting servers and never for closed/unauthorized/incompatible/connecting servers", () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const statuses = ["closed", "unauthorized", "incompatible", "connecting"] as const;
    const hookCalls: string[] = [];
    const cleanupCalls: string[] = [];
    const unregister = registerServerBootHook("test:boot", (store) => {
      hookCalls.push(store.id);
      return () => { cleanupCalls.push(store.id); };
    });

    for (const status of statuses) {
      const conn = createFakeServerConnection({ id: `srv-${status}`, status });
      const store = createServerStore({ connection: conn, screenStorage: storage });
      expect(isServerBootAuthorized(store)).toBe(false);
      runServerBootHooks(store);
      expect(getServerBootState(store).bootedHooks).toEqual([]);
      store.dispose();
    }
    expect(hookCalls).toEqual([]);

    const openConn = createFakeServerConnection({ id: "srv-open", status: "open" });
    const openStore = createServerStore({ connection: openConn, screenStorage: storage });
    expect(isServerBootAuthorized(openStore)).toBe(true);
    runServerBootHooks(openStore);
    runServerBootHooks(openStore); // idempotent per server
    expect(hookCalls).toEqual(["srv-open"]);
    expect(getServerBootState(openStore).bootedHooks).toEqual(["test:boot"]);
    markServerSettingsBooted(openStore);
    expect(getServerBootState(openStore)).toMatchObject({ everOpened: true, settingsBooted: true });

    // Resetting for incompatible cleans up hooks and clears everOpened/settingsBooted
    resetServerBootState(openStore);
    expect(cleanupCalls).toEqual(["srv-open"]);
    expect(getServerBootState(openStore)).toEqual({ everOpened: false, settingsBooted: false, bootedHooks: [] });

    unregister();
    openStore.dispose();
    storage.dispose();
  });

  it("produces 0 HTTP requests, 0 SSE opens, 0 sockets, 0 error toasts, and 0 leaked records over 10 seconds when selecting a closed server", async () => {
    vi.useFakeTimers();

    const makeOpenServer = () => createFakeServerConnection({
      id: "srv-open",
      kind: "home",
      label: "Open Alpha",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
          }), { status: 200 });
        }
        if (reqPath === "/api/v1/commodore/list") {
          return new Response(JSON.stringify({ commodores: [], order: [] }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/objectives/records")) {
          return new Response(JSON.stringify({
            objectiveRecords: [{
              id: "obj-alpha-only",
              commodoreId: "c-alpha",
              theaterId: "t-alpha",
              title: "Alpha Secret Task",
              ts: { createdAt: 1, updatedAt: 1 },
            }],
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/status")) {
          return new Response(JSON.stringify({
            name: "Open Alpha",
            workspaces: 1,
            version: "1.324.0",
            channel: "local",
            updateAvailable: false,
            port: 3000,
            portMode: "dynamic",
            requestedPort: null,
            effectivePort: 3000,
            portHonored: true,
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/updates/progress")) {
          return new Response(JSON.stringify({ state: "idle" }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/updates/release-notes")) {
          return new Response(JSON.stringify({ notes: [], sourceRef: "main", fetchedAt: 1, stale: false }), { status: 200 });
        }
        return new Response(JSON.stringify({ entries: [], hasMore: false, requests: [], plugins: [], providers: {} }), { status: 200 });
      },
    });

    // 1) Cold boot directly onto a never-opened closed server: 10 seconds -> 0 requests, 0 SSE, 0 sockets, 0 toasts
    const coldClosed = createFakeServerConnection({
      id: "srv-cold-closed",
      kind: "remote",
      label: "Cold Closed",
      status: "closed",
    });
    const coldBundle = createFakeScreenSlots({
      connections: [coldClosed],
      home: null,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreenForTest(root, coldBundle.slots); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

    expect(root.querySelector('[data-screen-state="closed"]')).not.toBeNull();
    expect(coldClosed.requests).toEqual([]);
    expect(coldClosed.openStreams.size).toBe(0);
    expect(coldClosed.sockets).toEqual([]);
    expect(coldClosed.reopenCalls).toBe(0);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector(".toast")).toBeNull();
    expect(root.querySelector(".screen-add-notice")).toBeNull();
    act(() => { activeHandle?.unmount(); activeHandle = null; });

    // 2) Switch from open Server A (with live records) to never-opened closed Server B, then wait 10 seconds
    const connA = makeOpenServer();
    const connB = createFakeServerConnection({
      id: "srv-closed-b",
      kind: "remote",
      label: "Closed Beta",
      status: "closed",
    });
    const multiBundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    // Stub jsdom missing APIs for real App mount
    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    const prevRangeRect = Range.prototype.getBoundingClientRect;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}) });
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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ requests: [], entries: [], total: 0, revision: 0, plugins: [] }), { status: 200 })));

    try {
      act(() => { activeHandle = mountScreenForTest(root, multiBundle.slots); });
      await act(async () => {
        await preloadObjectiveRecordsDesktop();
        await vi.advanceTimersByTimeAsync(500);
      });
      const [alphaObjectivesStream] = [...connA.openStreams];
      expect(alphaObjectivesStream).not.toBeUndefined();
      expect(connA.openStreams.size).toBeLessThanOrEqual(2);
      expect(getServerConsoleState(getFleetLead()).objectiveRecords.map((r) => r.id)).toContain("obj-alpha-only");

      // Select Closed Beta through the mount runtime
      openFleet(activeHandle, { id: "srv-closed-b" });

      // Advance 10 full seconds (past the 6s cold-start status recheck timer too!)
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

      expect(root.querySelector('[data-screen-state="closed"]')).not.toBeNull();
      expect(connB.requests).toEqual([]);
      expect(connB.openStreams.size).toBe(0);
      expect(connB.sockets).toEqual([]);
      expect(connB.reopenCalls).toBe(0);
      // Inactive Server A drops secondary agent handle on switch and keeps only its 1 core:sse handle alive
      expect(connA.openStreams.size).toBe(1);
      expect(connA.openStreams.has(alphaObjectivesStream!)).toBe(true);
      // Zero data from Server A leaked into active state or DOM
      expect(getServerConsoleState(getFleetLead()).objectiveRecords).toEqual([]);
      expect(root.textContent).not.toContain("Alpha Secret Task");
      // Zero error toasts or notices
      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(root.querySelector(".toast")).toBeNull();
      expect(root.querySelector(".screen-add-notice")).toBeNull();
      expect(root.querySelector(".screen-readonly-notice")).toBeNull();

      // Switching back to Open Alpha from the name bar restores retained records immediately without reopening core:sse
      vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/([^\w-])/gu, "\\$1") });
      act(() => { root.querySelector<HTMLButtonElement>("button.fleet-name")!.click(); });
      const openAlphaBtn = document.querySelector<HTMLButtonElement>('[data-fleet-id="srv-open"] [role="menuitemradio"]');
      expect(openAlphaBtn).not.toBeNull();
      act(() => { openAlphaBtn!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(connA.openStreams.has(alphaObjectivesStream!)).toBe(true);
      expect(connA.openStreams.size).toBeLessThanOrEqual(2);
      expect(getServerConsoleState(getFleetLead()).objectiveRecords.map((r) => r.id)).toContain("obj-alpha-only");
    } finally {
      if (activeHandle) {
        const handle = activeHandle;
        activeHandle = null;
        act(() => { handle.unmount(); });
      }
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Range.prototype.getBoundingClientRect = prevRangeRect;
    }
  });

  it("routes late boot HTTP responses and originating-server requests strictly to Alpha without touching Beta", async () => {
    vi.useFakeTimers();

    let resolveAlphaRecords!: (response: Response) => void;
    let resolveAlphaOriginating!: (response: Response) => void;

    const connA = createFakeServerConnection({
      id: "srv-late-a",
      kind: "home",
      label: "Late Alpha",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/objectives/records") && !reqPath.includes("/archive")) {
          return new Promise<Response>((resolve) => { resolveAlphaRecords = resolve; });
        }
        if (reqPath === "/api/v1/originating-in-flight-test") {
          return new Promise<Response>((resolve) => { resolveAlphaOriginating = resolve; });
        }
        return new Response(JSON.stringify({ commodores: [], order: [], notes: [], entries: [], total: 0, revision: 0, state: "idle", version: "1.324.0", name: "Late Alpha", workspaces: 0, channel: "local", updateAvailable: false, port: 3000, portMode: "dynamic", requestedPort: null, effectivePort: 3000, portHonored: true }), { status: 200 });
      },
    });
    const connB = createFakeServerConnection({
      id: "srv-late-b",
      kind: "remote",
      label: "Clean Beta",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/objectives/records") && !reqPath.includes("/archive")) {
          return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ commodores: [], order: [], notes: [], entries: [], total: 0, revision: 0, state: "idle", version: "1.324.0", name: "Clean Beta", workspaces: 0, channel: "local", updateAvailable: false, port: 3001, portMode: "dynamic", requestedPort: null, effectivePort: 3001, portHonored: true }), { status: 200 });
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    const prevRangeRect = Range.prototype.getBoundingClientRect;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}) });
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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ requests: [], entries: [], total: 0, revision: 0, plugins: [] }), { status: 200 })));

    try {
      act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      const storeA = getFleetLead()!;
      expect(storeA.id).toBe("srv-late-a");
      expect(resolveAlphaRecords).toBeTypeOf("function");

      const originatingPromise = requestServer("/api/v1/originating-in-flight-test", undefined, storeA);
      expect(resolveAlphaOriginating).toBeTypeOf("function");

      // Switch Alpha -> Beta through the mount runtime BEFORE Alpha's boot snapshots and originating request resolve
      openFleet(activeHandle, { id: "srv-late-b" });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      const storeB = getFleetLead()!;
      expect(storeB.id).toBe("srv-late-b");

      // 1) core:sse stayed open on departed Alpha while agent handle switched away to Beta (1 handle remaining on Alpha)
      expect(connA.openStreams.size).toBe(1);

      // 2) Now complete Alpha's late boot responses and originating-server request
      resolveAlphaRecords(new Response(JSON.stringify({
        objectiveRecords: [{
          id: "late-alpha-obj",
          commodoreId: "c-a",
          theaterId: "t-a",
          title: "Late Alpha Record",
          ts: { createdAt: 1, updatedAt: 1 },
        }],
      }), { status: 200 }));
      resolveAlphaOriginating(new Response(JSON.stringify({ from: "alpha" }), { status: 200 }));

      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      // 3) Alpha's late boot responses landed strictly in Alpha's bucket; Beta's bucket and active state are untouched
      expect(getServerConsoleState(storeA).objectiveRecords.map((r) => r.id)).toEqual(["late-alpha-obj"]);
      expect(getServerConsoleState(storeB).objectiveRecords).toEqual([]);
      expect(getServerConsoleState(getFleetLead()).objectiveRecords).toEqual([]);

      // 4) Originating-server request completes cleanly for Alpha while new requestServer() routes to active Beta
      expect(await (await originatingPromise).json()).toEqual({ from: "alpha" });
      const betaRes = await requestServer("/api/v1/status");
      expect((await betaRes.json()).name).toBe("Clean Beta");
    } finally {
      if (activeHandle) {
        const handle = activeHandle;
        activeHandle = null;
        act(() => { handle.unmount(); });
      }
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Range.prototype.getBoundingClientRect = prevRangeRect;
    }
  });

  it("dismisses open modals/menus/toasts, applies inert/aria-hidden, suppresses global shortcuts, and keeps server switcher clickable when StoppedConnectionOverlay rises", async () => {
    vi.useFakeTimers();

    const makeServer = (id: string, label: string, accessPath?: "ssh") => createFakeServerConnection({
      id,
      kind: id === "srv-ov-a" ? "home" : "remote",
      label,
      ...(accessPath ? { accessPath } : {}),
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          objectiveRecords: [],
          commodores: [],
          order: [],
          notes: [],
          entries: [],
          total: 0,
          revision: 0,
          state: "idle",
          name: label,
          workspaces: 0,
          version: "1.324.0",
          channel: "local",
          updateAvailable: false,
          port: 3000,
          portMode: "dynamic",
          requestedPort: null,
          effectivePort: 3000,
          portHonored: true,
        }), { status: 200 });
      },
    });

    const connA = makeServer("srv-ov-a", "Overlay Alpha");
    const connB = makeServer("srv-ov-b", "Overlay Beta");
    const connMachine = makeServer("srv-ov-m", "build-server", "ssh");
    const bundle = createFakeScreenSlots({
      connections: [connA, connB, connMachine],
      home: connA,
      withManaged: true,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    const prevRangeRect = Range.prototype.getBoundingClientRect;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}) });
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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ requests: [], entries: [], total: 0, revision: 0, plugins: [] }), { status: 200 })));

    try {
      act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
      await act(async () => {
        await preloadObjectiveRecordsDesktop();
        await vi.advanceTimersByTimeAsync(200);
      });

      // Open PopupPortal Help menu + KeyboardShortcuts modal + toast host before connection stops
      const helpBtn = root.querySelector<HTMLButtonElement>("button.command-band-help");
      expect(helpBtn).not.toBeNull();
      act(() => { helpBtn!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(root.querySelector('[role="menu"]')).not.toBeNull();
      act(() => {
        openKeyboardShortcuts();
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(getServerConsoleState(getFleetLead()).keyboardShortcutsOpen).toBe(true);
      expect(root.querySelector(".console-shell > .app-toast-host")).not.toBeNull();

      // Transition to unauthorized -> StoppedConnectionOverlay rises with opaque scrim, NOT via PopupLayerSlot
      act(() => { connA.status.set("unauthorized"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });

      const workbenchBody = root.querySelector<HTMLElement>(".screen-workbench-body");
      const overlay = root.querySelector<HTMLElement>(".screen-stop-overlay");
      const appLayer = root.querySelector<HTMLElement>(".screen-workbench-app");
      expect(workbenchBody?.getAttribute("data-stop-overlay-open")).toBe("true");
      expect(overlay).not.toBeNull();
      expect(overlay?.getAttribute("data-screen-state")).toBe("unauthorized");
      expect(overlay?.getAttribute("data-opaque")).toBe("true");
      expect(appLayer?.getAttribute("aria-hidden")).toBe("true");
      expect(appLayer?.hasAttribute("inert")).toBe(true);
      expect(bundle.popups.getHoldCount()).toBe(0);

      // Open PopupPortal menu, modal, and toast host dismissed/suppressed
      expect(root.querySelector('[role="menu"]')).toBeNull();
      expect(getServerConsoleState(getFleetLead()).keyboardShortcutsOpen).toBe(false);
      expect(root.querySelector(".console-shell > .app-toast-host")).toBeNull();
      for (const toastHost of root.querySelectorAll(".app-toast-host")) {
        expect(toastHost.textContent).toBe("");
      }

      // Global shortcuts (Cmd+K) are suppressed while overlay is open
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
      });
      expect(getServerConsoleState(getFleetLead()).objectiveRecordSearchOpen).toBe(false);

      // A managed stop is not a lost link. Keep the offline transport constant and change only the supervisor state.
      act(() => {
        connA.status.set("reconnecting");
        setServerConsoleState(getFleetLead(), { connection: "offline", connectionLostAt: Date.now() - 15_000 });
      });
      for (const lifecycle of ["stopped", "starting", "failed", "running"] as const) {
        act(() => { bundle.managed!.states.set(new Map([[connA.id, { lifecycle, actions: [] }]])); });
        const banner = root.querySelector(".console-link-banner");
        if (lifecycle === "running") expect(banner?.querySelector("button")).toBeTruthy();
        else expect(banner, lifecycle).toBeNull();
      }

      // Transition to closed while link banner is offline -> banner keeps status text but hides duplicate ReconnectButton (strictly 1 Reconnect button on screen)
      act(() => {
        setServerConsoleState(getFleetLead(), { connection: "offline", connectionLostAt: Date.now() - 15_000 });
        connA.status.set("closed");
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      const linkBanner = root.querySelector<HTMLElement>(".console-link-banner");
      expect(linkBanner).not.toBeNull();
      expect(linkBanner!.querySelectorAll("button").length).toBe(0);
      const allReconnectButtons = [...root.querySelectorAll<HTMLButtonElement>("button")]
        .filter((btn) => btn.textContent?.trim() === "Reconnect");
      expect(allReconnectButtons.length).toBe(1);
      expect(root.querySelector(".screen-stop-overlay")?.contains(allReconnectButtons[0]!)).toBe(true);

      // Transition unauthorized -> connecting keeps overlay visible with its button disabled, then open lifts it
      act(() => { connA.status.set("connecting"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      const connectingOverlay = root.querySelector<HTMLElement>(".screen-stop-overlay");
      expect(connectingOverlay?.getAttribute("data-screen-state")).toBe("connecting");
      expect(connectingOverlay?.querySelector<HTMLButtonElement>("button:disabled")).not.toBeNull();

      // In-card server switcher sits inside the StoppedConnectionOverlay above inert App and stays clickable to jump straight to Beta
      const betaBtn = root.querySelector<HTMLButtonElement>('.screen-status-switch-btn[data-server-id="srv-ov-b"]');
      expect(betaBtn).not.toBeNull();
      // The home Console stopping must not strand the running machines of its own fleet.
      expect(root.querySelector('.screen-status-switch-btn[data-server-id="srv-ov-m"]')?.textContent).toBe("build-server");
      act(() => { betaBtn!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(root.querySelector(".screen-stop-overlay")).toBeNull();
      expect(getFleetLead()?.id).toBe("srv-ov-b");
    } finally {
      if (activeHandle) {
        const handle = activeHandle;
        activeHandle = null;
        act(() => { handle.unmount(); });
      }
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Range.prototype.getBoundingClientRect = prevRangeRect;
    }
  });

  it("leaves zero active abort listeners on epochAbort, generationSignal, or caller signals after 100 successful requests without AbortSignal.any", async () => {
    const prevAnyDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    const origAdd = AbortSignal.prototype.addEventListener;
    const origRemove = AbortSignal.prototype.removeEventListener;
    const activeListeners = new Map<AbortSignal, Set<EventListenerOrEventListenerObject>>();
    const liveLeakedCount = (): number => {
      let total = 0;
      for (const [sig, set] of activeListeners.entries()) {
        if (!sig.aborted) total += set.size;
      }
      return total;
    };

    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    AbortSignal.prototype.addEventListener = function patchedAdd(
      this: AbortSignal,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "abort") {
        let set = activeListeners.get(this);
        if (!set) {
          set = new Set();
          activeListeners.set(this, set);
        }
        set.add(listener);
      }
      return origAdd.call(this, type, listener, options);
    } as typeof AbortSignal.prototype.addEventListener;
    AbortSignal.prototype.removeEventListener = function patchedRemove(
      this: AbortSignal,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) {
      if (type === "abort") {
        activeListeners.get(this)?.delete(listener);
      }
      return origRemove.call(this, type, listener, options);
    } as typeof AbortSignal.prototype.removeEventListener;

    const conn = createFakeServerConnection({
      id: "srv-100-req",
      kind: "home",
      label: "No Leak Server",
      status: "open",
      onRequest: () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    });
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const store = createServerStore({ connection: conn, screenStorage: storage });
    const unbind = bindFleetForTest(store);
    const longLivedCaller = new AbortController();

    try {
      for (let i = 0; i < 50; i += 1) {
        const res = await requestTo(store, `/api/v1/ping?n=${i}`, { signal: longLivedCaller.signal });
        // Half read body, half inspect status and discard body — neither may leak abort listeners
        if (i % 2 === 0) await res.json();
      }
      for (let i = 0; i < 50; i += 1) {
        const res = await store.request(`/api/v1/direct-ping?n=${i}`, { signal: longLivedCaller.signal });
        if (i % 2 === 0) await res.json();
      }
      expect(liveLeakedCount()).toBe(0);
    } finally {
      AbortSignal.prototype.addEventListener = origAdd;
      AbortSignal.prototype.removeEventListener = origRemove;
      if (prevAnyDescriptor) Object.defineProperty(AbortSignal, "any", prevAnyDescriptor);
      else delete (AbortSignal as unknown as { any?: unknown }).any;
      unbind();
      store.dispose();
      storage.dispose();
    }
  });

  it("keeps a router position per fleet so Fleet B receives 0 requests containing Fleet A's objective/commodore ids and restores each fleet's route on return", async () => {
    vi.useFakeTimers();

    const makeServer = (id: string, label: string, version: string, objId: string, commId: string) => createFakeServerConnection({
      id,
      kind: id === "srv-route-a" ? "home" : "remote",
      label,
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath.startsWith("/api/v1/settings/global")) {
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
            lightMotion: false,
            lowerUnfocusedFrameRate: false,
            avatarFuzz: 1,
            taskforceBubbleColor: false,
            experiments: { commandBoard: id === "srv-route-b" },
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/status")) {
          return new Response(JSON.stringify({
            name: label,
            channel: "canary",
            version,
            updateAvailable: false,
            latestVersion: null,
            portMode: "auto",
            requestedPort: null,
            effectivePort: 3000,
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/objectives/records")) {
          return new Response(JSON.stringify({
            objectiveRecords: [{
              id: objId,
              commodoreId: commId,
              theaterId: `t-${id}`,
              title: `${label} Objective`,
              ts: { createdAt: 1, updatedAt: 1 },
            }],
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/commodores")) {
          return new Response(JSON.stringify({
            commodores: [{
              commodoreId: commId,
              label: `${label} Commodore`,
              theaters: [{ theaterId: `t-${id}`, label: "Main", status: "available" }],
              run: { phase: "idle" },
            }],
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/updates/progress")) {
          return new Response(JSON.stringify({ state: "idle" }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/updates/release-notes")) {
          return new Response(JSON.stringify({ notes: [], sourceRef: "main", fetchedAt: 1, stale: false }), { status: 200 });
        }
        return new Response(JSON.stringify({ entries: [], hasMore: false, requests: [], plugins: [], providers: {} }), { status: 200 });
      },
    });

    // Server A starts at a deep-link URL containing Server A's objective ID and route query under routeBase="/console"
    window.history.replaceState(
      null,
      "",
      "/console/objectives?op=obj-alpha-secret&focus=alpha-view",
    );

    const connA = makeServer("srv-route-a", "Route Alpha", "0.11.0-alpha", "obj-alpha-secret", "comm-alpha-secret");
    const connB = makeServer("srv-route-b", "Route Beta", "0.11.1-beta", "obj-beta-only", "comm-beta-only");
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });

    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    const prevRangeRect = Range.prototype.getBoundingClientRect;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}) });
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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ requests: [], entries: [], total: 0, revision: 0, plugins: [] }), { status: 200 })));

    try {
      act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      // Shared desktop path consumes one-shot `?op=obj-alpha-secret` into Server A's active objective
      // while keeping Server A's remaining route query (`?focus=alpha-view`).
      expect(getServerConsoleState(getFleetLead()).activeObjectiveId).toBe("obj-alpha-secret");
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toBe("?focus=alpha-view");

      // Switch Alpha -> Beta through the shared mount runtime
      openFleet(activeHandle, { id: "srv-route-b" });
      await act(async () => { await vi.advanceTimersByTimeAsync(450); });
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toBe("");

      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(getFleetLead()?.id).toBe("srv-route-b");
      expect(getServerConsoleState(getFleetLead()).activeObjectiveId).not.toBe("obj-alpha-secret");

      // CRITICAL: ZERO requests on Server B may mention Server A's objective/commodore/attachment IDs
      const leakedRequestsToB = connB.requests.filter((req) => {
        const bodyText = typeof req.init?.body === "string" ? req.init.body : "";
        return req.path.includes("obj-alpha-secret")
          || req.path.includes("comm-alpha-secret")
          || req.path.includes("att-alpha-secret")
          || bodyText.includes("obj-alpha-secret")
          || bodyText.includes("comm-alpha-secret")
          || bodyText.includes("att-alpha-secret");
      });
      expect(leakedRequestsToB).toEqual([]);

      // Navigate Server B to a distinct objectives query route
      act(() => { navigateConsoleRoute("/objectives", "?tab=beta-view"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toBe("?tab=beta-view");

      // Return to Server A -> restores A's saved route and focused objective
      openFleet(activeHandle, { id: "srv-route-a" });
      await act(async () => { await vi.advanceTimersByTimeAsync(450); });
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toBe("?focus=alpha-view");
      expect(getServerConsoleState(getFleetLead()).activeObjectiveId).toBe("obj-alpha-secret");
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });

      // Switch back to Server B -> restores B's saved /objectives?tab=beta-view route without leaking A's objective
      openFleet(activeHandle, { id: "srv-route-b" });
      await act(async () => { await vi.advanceTimersByTimeAsync(450); });
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toBe("?tab=beta-view");
      expect(getServerConsoleState(getFleetLead()).activeObjectiveId).not.toBe("obj-alpha-secret");
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    } finally {
      if (activeHandle) {
        const handle = activeHandle;
        activeHandle = null;
        act(() => { handle.unmount(); });
      }
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Range.prototype.getBoundingClientRect = prevRangeRect;
    }
  });

  it("follows the fleet lead with api.subscribe, opens nothing on a closed server and reopens when it comes back", () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const connA = createFakeServerConnection({ id: "srv-sub-a", kind: "home", label: "Sub A", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-sub-b", kind: "remote", label: "Sub B", status: "closed" });
    const storeA = createServerStore({ connection: connA, screenStorage: storage });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });
    const received: string[] = [];
    bindFleetForTest(storeA);
    const stop = createClientCapabilities().api.subscribe("/agent/events", (message) => { received.push(String(message.data)); });
    connA.emitEvent("message", "a-1");

    bindFleetForTest(storeB);
    expect(connA.openStreams.size).toBe(0);
    expect(connB.openStreams.size).toBe(0);
    connB.status.set("open");
    expect(connB.openStreams.size).toBe(1);
    connB.emitEvent("message", "b-1");
    connB.status.set("reconnecting");
    connB.status.set("open");
    expect(connB.openStreams.size).toBe(1);

    bindFleetForTest(storeA);
    connA.emitEvent("message", "a-2");
    expect(received).toEqual(["a-1", "b-1", "a-2"]);
    stop();
    expect(connA.openStreams.size).toBe(0);
    bindFleetForTest(null);
    storeA.dispose();
    storeB.dispose();
    storage.dispose();
  });

  it("keeps one open conversation and one chosen machine per fleet, and falls back to the lead when a machine leaves", () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const make = (id: string, options: { readonly kind?: "home" | "remote"; readonly fleetId?: string } = {}) =>
      createServerStore({ connection: createFakeServerConnection({ id, kind: "remote", ...options }), screenStorage: storage });
    const lead = make("lead", { kind: "home" });
    const ssh = make("ssh", { fleetId: "lead" });
    const other = make("other");
    const moves: string[] = [];
    const off = onConversationMoved((machine, previous) => { moves.push(`${previous.id}>${machine.id}`); });
    try {
      bindFleetForTest([lead, ssh]);
      expect(getFleetMachines().map((server) => server.id)).toEqual(["lead", "ssh"]);
      moveConversation(ssh);
      moveConversation(ssh);
      expect(getConversationMachine()).toBe(ssh);
      // Opening a conversation does not move the machine picked for Models and Plugins.
      expect(getChosenMachine()).toBe(lead);
      chooseMachine(ssh);
      // A server of another fleet is never a machine of this one.
      moveConversation(other);
      chooseMachine(other);
      expect(getConversationMachine()).toBe(ssh);
      expect(getChosenMachine()).toBe(ssh);
      expect(moves).toEqual(["lead>ssh"]);

      bindFleetForTest([lead]);
      expect(getConversationMachine()).toBe(lead);
      expect(getChosenMachine()).toBe(lead);
    } finally {
      off();
      bindFleetForTest(null);
      for (const store of [lead, ssh, other]) store.dispose();
      storage.dispose();
    }
  });

  it("preserves canary wording keys verbatim while enforcing console-only wording (zero '서버'/'server') in new multi-console copy and add-dialog lede split", async () => {
    const tKo = getT("ko");
    const tEn = getT("en");

    // 1) Canary keys remain verbatim in both ko and en (1-console parity)
    expect(tKo("settings.remote.tab.connect")).toBe("다른 Console에 접속");
    expect(tEn("settings.remote.tab.connect")).toBe("Connect to other consoles");
    expect(tKo("chrome.hosts.addLede")).toBe("다른 Fleet Console의 액세스 링크를 붙여넣어 주세요. 브라우저는 인증서를 대조할 수 없어서 Fleet Console 앱에서만 열려요.");
    expect(tEn("chrome.hosts.addLede")).toBe("Paste an access link from another Fleet Console. Opening one needs the Fleet Console app; a browser cannot check its certificate.");
    expect(tKo("settings.remote.hosts.title")).toBe("다른 콘솔");
    expect(tEn("settings.remote.hosts.title")).toBe("Other consoles");

    // 2) Every new M1/M2 screen.ts message uses 콘솔/console (0 occurrences of '서버' or 'server')
    for (const [key, value] of Object.entries(screenKo)) {
      // In the add window "server" is the computer reached over SSH, never the Console on it.
      if (key.startsWith("screen.addDialog.")) continue;
      expect(value, `screenKo[${key}] must not contain '서버'`).not.toContain("서버");
    }
    for (const [key, value] of Object.entries(screenEn)) {
      if (key.startsWith("screen.addDialog.")) continue;
      expect(value, `screenEn[${key}] must not contain 'server'`).not.toMatch(/\bservers?\b/i);
    }

    // 3) With two fleets the name bar's menu opens the connect window, which carries the app's lede when manage !== null
    const okJson = (body: unknown) => new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    const makeConn = (id: string, kind: "home" | "remote", label: string) => createFakeServerConnection({
      id,
      kind,
      label,
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return okJson({ consolePortMode: "dynamic", consoleStaticPort: null, seenFeatureTours: ["commissioning"], theme: "dark", language: "ko" });
        }
        if (reqPath === "/api/v1/commodore/list") return okJson({ commodores: [], order: [] });
        if (reqPath.startsWith("/api/v1/objectives/records")) return okJson({ objectiveRecords: [] });
        return okJson({ entries: [], hasMore: false, requests: [], plugins: [], marketplaces: [], providers: {} });
      },
    });
    const connA = makeConn("srv-word-a", "home", "집 Mac Studio");
    const connB = makeConn("srv-word-b", "remote", "연구실 서버");
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      withManage: true,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    const prevRangeRect = Range.prototype.getBoundingClientRect;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}) });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }));
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/([^\w-])/gu, "\\$1") });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("EventSource", class {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      close() {}
    });

    try {
      await act(async () => {
        activeHandle = mountScreenForTest(root, bundle.slots);
        await Promise.resolve();
      });
      act(() => { root.querySelector<HTMLButtonElement>("button.fleet-name")!.click(); });
      await act(async () => { await Promise.resolve(); });
      const addRowBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((btn) => btn.textContent?.trim() === tKo("fleet.connectMenu"));
      expect(addRowBtn).toBeDefined();
      act(() => { addRowBtn!.click(); });
      await act(async () => { await Promise.resolve(); });
      const dialog = document.body.querySelector<HTMLElement>(".add-host-card");
      expect(dialog).not.toBeNull();
      expect(dialog!.querySelector(".add-host-note")?.textContent).toBe(tKo("screen.addDialog.linkHint"));
      expect(dialog!.textContent).not.toContain("브라우저는 인증서를 대조할 수 없어서");
      act(() => { dialog!.querySelector<HTMLButtonElement>(".add-host-close")?.click(); });
    } finally {
      if (activeHandle) {
        const handle = activeHandle;
        activeHandle = null;
        act(() => { handle.unmount(); });
      }
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Range.prototype.getBoundingClientRect = prevRangeRect;
    }
  });

  it("manages mount-owned ScreenSlots/ScreenStorage lifecycles (nested mounts, out-of-order unmount, standalone test fallbacks, and ScreenStorageNotBoundError)", () => {
    expect(getScreenSlots()).toBeNull();
    expect(hasScreenStorage()).toBe(false);
    expect(() => getScreenStorage()).toThrow(ScreenStorageNotBoundError);
    try {
      getScreenStorage();
    } catch (error) {
      expect(isScreenStorageNotBoundError(error)).toBe(true);
    }

    const slotsA = createFakeScreenSlots({ connections: [], routeBase: "/a" }).slots;
    const slotsB = createFakeScreenSlots({ connections: [], routeBase: "/b" }).slots;
    const slotsTest = createFakeScreenSlots({ connections: [], routeBase: "/test" }).slots;
    const storageA = createScreenStorage({ backend: createFakeDeviceStorage({ host: "a" }) });
    const storageB = createScreenStorage({ backend: createFakeDeviceStorage({ host: "b" }) });
    const storageTest = createScreenStorage({ backend: createFakeDeviceStorage({ host: "test" }) });

    // Standalone React hook reactivity outside ScreenRuntimeProvider
    let observedRouteBase: string | null = null;
    let observedHost: string | null = null;
    function Probe() {
      const s = useOptionalScreenSlots();
      const st = useOptionalScreenStorage();
      observedRouteBase = s?.shell.routeBase ?? null;
      observedHost = st?.device.get("host") ?? null;
      return null;
    }

    const probeRoot = createRoot(root);
    try {
      act(() => { probeRoot.render(<Probe />); });
      expect(observedRouteBase).toBeNull();
      expect(observedHost).toBeNull();

      // 1) Standalone test fallback binds and notifies React hooks
      let unbindTestSlots!: () => void;
      let unbindTestStorage!: () => void;
      act(() => {
        unbindTestSlots = bindScreenSlotsForTest(slotsTest);
        unbindTestStorage = bindScreenStorageForTest(storageTest);
      });
      expect(getScreenSlots()).toBe(slotsTest);
      expect(getScreenStorage()).toBe(storageTest);
      expect(hasScreenStorage()).toBe(true);
      expect(observedRouteBase).toBe("/test");
      expect(observedHost).toBe("test");

      // 2) Mounted host takes priority over standalone test fallbacks
      let unbindHostA!: () => void;
      act(() => {
        unbindHostA = bindScreenRuntimeHost({ slots: slotsA, storage: storageA });
      });
      expect(getScreenSlots()).toBe(slotsA);
      expect(getScreenStorage()).toBe(storageA);
      expect(observedRouteBase).toBe("/a");
      expect(observedHost).toBe("a");

      // 3) Nested mount B overrides A; out-of-order release of A does NOT clobber active B
      let unbindHostB!: () => void;
      act(() => {
        unbindHostB = bindScreenRuntimeHost({ slots: slotsB, storage: storageB });
      });
      expect(getScreenSlots()).toBe(slotsB);
      expect(getScreenStorage()).toBe(storageB);
      expect(observedRouteBase).toBe("/b");
      expect(observedHost).toBe("b");

      act(() => { unbindHostA(); });
      expect(getScreenSlots()).toBe(slotsB);
      expect(getScreenStorage()).toBe(storageB);

      // Releasing B restores previous (A); then releasing A restores null -> standalone test fallbacks
      act(() => { unbindHostB(); });
      expect(getScreenSlots()).toBe(slotsA);
      expect(getScreenStorage()).toBe(storageA);
      act(() => { unbindHostA(); });
      expect(getScreenSlots()).toBe(slotsTest);
      expect(getScreenStorage()).toBe(storageTest);
      expect(observedRouteBase).toBe("/test");
      expect(observedHost).toBe("test");

      // 4) Releasing standalone test fallbacks restores unbound state
      act(() => {
        unbindTestSlots();
        unbindTestStorage();
      });
      expect(getScreenSlots()).toBeNull();
      expect(hasScreenStorage()).toBe(false);
      expect(() => getScreenStorage()).toThrow(ScreenStorageNotBoundError);
      expect(observedRouteBase).toBeNull();
      expect(observedHost).toBeNull();
    } finally {
      act(() => { probeRoot.unmount(); });
      storageA.dispose();
      storageB.dispose();
      storageTest.dispose();
    }
  });
});
