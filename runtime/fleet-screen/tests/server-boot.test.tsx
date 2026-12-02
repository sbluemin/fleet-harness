// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MountScreen } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { showMobileToast } from "../core/client/src/chrome/mobile/mobile-toast.js";
import { getServerConsoleState, getState, openKeyboardShortcuts, setState } from "../core/client/src/integration/store.js";
import {
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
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
import { ConnectionSwitchedError, createServerStore } from "../core/client/src/runtime/server-store.js";
import {
  bindTransitionalServer,
  getTransitionalServer,
  serverRequest,
} from "../core/client/src/runtime/transitional/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("core:boot authorization and 10-second closed-server silence (M1-나)", () => {
  let root: HTMLDivElement;
  let activeHandle: ReturnType<MountScreen> | null = null;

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
    setState({
      bootstrapped: false,
      objectiveRecords: [],
      objectiveRecordsHydrated: false,
      controlReclaimed: null,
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
        if (reqPath.startsWith("/api/v1/objectives/records/groups")) {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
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
        return new Response(JSON.stringify({}), { status: 200 });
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
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreen(root, coldBundle.slots); });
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
      layout: "wide",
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
      act(() => { activeHandle = mountScreen(root, multiBundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      const alphaObjectivesStream = connA.openStreams.get("/api/v1/objectives/events");
      expect(alphaObjectivesStream).not.toBeUndefined();
      expect(connA.openStreams.size).toBeLessThanOrEqual(2);
      expect(getState().objectiveRecords.map((r) => r.id)).toContain("obj-alpha-only");

      // Click Closed Beta chip in server bar
      const closedBetaBtn = [...root.querySelectorAll<HTMLButtonElement>(".screen-server-chip-main")]
        .find((btn) => btn.textContent?.includes("Closed Beta"));
      expect(closedBetaBtn).not.toBeUndefined();
      act(() => { closedBetaBtn!.click(); });

      // Advance 10 full seconds (past the 6s cold-start status recheck timer too!)
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

      expect(root.querySelector('[data-screen-state="closed"]')).not.toBeNull();
      expect(connB.requests).toEqual([]);
      expect(connB.openStreams.size).toBe(0);
      expect(connB.sockets).toEqual([]);
      expect(connB.reopenCalls).toBe(0);
      // Inactive Server A drops secondary agent SSE on switch and keeps only its 1 core:sse stream alive
      expect(connA.openStreams.size).toBe(1);
      expect(connA.openStreams.get("/api/v1/objectives/events")).toBe(alphaObjectivesStream);
      // Zero data from Server A leaked into active state or DOM
      expect(getState().objectiveRecords).toEqual([]);
      expect(root.textContent).not.toContain("Alpha Secret Task");
      // Zero error toasts or notices
      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(root.querySelector(".toast")).toBeNull();
      expect(root.querySelector(".screen-add-notice")).toBeNull();
      expect(root.querySelector(".screen-readonly-notice")).toBeNull();

      // Switching back to Open Alpha restores its retained records immediately without reopening core:sse
      const openAlphaBtn = [...root.querySelectorAll<HTMLButtonElement>(".screen-server-chip-main")]
        .find((btn) => btn.textContent?.includes("Open Alpha"));
      expect(openAlphaBtn).not.toBeUndefined();
      act(() => { openAlphaBtn!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(connA.openStreams.get("/api/v1/objectives/events")).toBe(alphaObjectivesStream);
      expect(connA.openStreams.size).toBeLessThanOrEqual(2);
      expect(getState().objectiveRecords.map((r) => r.id)).toContain("obj-alpha-only");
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

  it("routes late boot HTTP responses strictly to the originating server's bucket and blocks late transitional serverRequest body reads even without AbortSignal.any", async () => {
    vi.useFakeTimers();

    let resolveAlphaRecords!: (response: Response) => void;
    let resolveAlphaGroups!: (response: Response) => void;
    let resolveAlphaDeferredBody!: (text: string) => void;
    let inFlightForwardedSignal: AbortSignal | undefined;

    const connA = createFakeServerConnection({
      id: "srv-late-a",
      kind: "home",
      label: "Late Alpha",
      status: "open",
      onRequest: (reqPath, init) => {
        if (reqPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/objectives/records/groups")) {
          return new Promise<Response>((resolve) => { resolveAlphaGroups = resolve; });
        }
        if (reqPath.startsWith("/api/v1/objectives/records") && !reqPath.includes("/archive")) {
          return new Promise<Response>((resolve) => { resolveAlphaRecords = resolve; });
        }
        if (reqPath === "/api/v1/in-flight-header-test") {
          inFlightForwardedSignal = init?.signal ?? undefined;
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
          });
        }
        if (reqPath === "/api/v1/deferred-body-test") {
          const fakeResp = new Response("{}", { status: 200 });
          vi.spyOn(fakeResp, "json").mockImplementation(
            () => new Promise<unknown>((resolve) => { resolveAlphaDeferredBody = (text) => resolve(JSON.parse(text)); }),
          );
          return fakeResp;
        }
        if (reqPath === "/api/v1/buffered-body-test") {
          return new Response(JSON.stringify({ leaked: "alpha-buffered" }), { status: 200 });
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
        if (reqPath.startsWith("/api/v1/objectives/records/groups")) {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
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
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    const prevAnyDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    const restoreAbortSignalAny = () => {
      if (prevAnyDescriptor) Object.defineProperty(AbortSignal, "any", prevAnyDescriptor);
      else delete (AbortSignal as unknown as { any?: unknown }).any;
    };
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
      act(() => { activeHandle = mountScreen(root, bundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      const storeA = getTransitionalServer()!;
      expect(storeA.id).toBe("srv-late-a");
      expect(resolveAlphaRecords).toBeTypeOf("function");
      expect(resolveAlphaGroups).toBeTypeOf("function");

      // Force mergeSignal fallback path (iOS < 17.4 WebView without AbortSignal.any) while launching transitional requests
      Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
      const callerAbort1 = new AbortController();
      const callerAbort2 = new AbortController();
      const callerAbort3 = new AbortController();
      const inFlightOutcome = serverRequest("/api/v1/in-flight-header-test", { signal: callerAbort3.signal }).then(
        (response) => ({ ok: true as const, response }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const transitionalResp = await serverRequest("/api/v1/deferred-body-test", { signal: callerAbort1.signal });
      const bufferedResp = await serverRequest("/api/v1/buffered-body-test", { signal: callerAbort2.signal });
      restoreAbortSignalAny();

      expect(inFlightForwardedSignal).toBeDefined();
      expect(inFlightForwardedSignal!.aborted).toBe(false);

      const transitionalBodyOutcome = transitionalResp.json().then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );

      // Switch Alpha -> Beta BEFORE Alpha's boot snapshots and deferred body resolve
      const betaBtn = [...root.querySelectorAll<HTMLButtonElement>(".screen-server-chip-main")]
        .find((btn) => btn.textContent?.includes("Clean Beta"));
      expect(betaBtn).not.toBeUndefined();
      act(() => { betaBtn!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      const storeB = getTransitionalServer()!;
      expect(storeB.id).toBe("srv-late-b");

      // 1) In-flight request (before headers) IS aborted on switch even without AbortSignal.any
      expect(inFlightForwardedSignal!.aborted).toBe(true);
      const inFlightResult = await inFlightOutcome;
      expect(inFlightResult.ok).toBe(false);
      if (!inFlightResult.ok) expect(inFlightResult.error).toBeInstanceOf(ConnectionSwitchedError);
      // 2) Pre-buffered IPC/fallback Response.json() rejects with ConnectionSwitchedError after switch
      await expect(bufferedResp.json()).rejects.toBeInstanceOf(ConnectionSwitchedError);
      // 3) Secondary transitional serverEvents stream (/api/v1/agent/events) closed on switch while core:sse stayed open
      expect(connA.openStreams.has("/api/v1/agent/events")).toBe(false);
      expect(connA.openStreams.has("/api/v1/objectives/events")).toBe(true);

      // Now complete Alpha's late boot responses and deferred body read
      resolveAlphaRecords(new Response(JSON.stringify({
        objectiveRecords: [{
          id: "late-alpha-obj",
          commodoreId: "c-a",
          theaterId: "t-a",
          title: "Late Alpha Record",
          ts: { createdAt: 1, updatedAt: 1 },
        }],
      }), { status: 200 }));
      resolveAlphaGroups(new Response(JSON.stringify({
        groups: [{
          id: "late-alpha-grp",
          commodoreId: "c-a",
          theaterId: "t-a",
          name: "Alpha Group",
          color: "teal",
          order: 0,
          createdAt: 1,
        }],
      }), { status: 200 }));
      resolveAlphaDeferredBody('{"from":"alpha"}');

      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      // 4) Alpha's late boot responses landed strictly in Alpha's bucket; Beta's bucket and active state are untouched
      expect(getServerConsoleState(storeA).objectiveRecords.map((r) => r.id)).toEqual(["late-alpha-obj"]);
      expect(getServerConsoleState(storeA).groups.map((g) => g.id)).toEqual(["late-alpha-grp"]);
      expect(getServerConsoleState(storeB).objectiveRecords).toEqual([]);
      expect(getServerConsoleState(storeB).groups).toEqual([]);
      expect(getState().objectiveRecords).toEqual([]);
      expect(getState().groups).toEqual([]);

      // 5) Deferred body read from Alpha rejects with ConnectionSwitchedError so (다) feature stores cannot be refilled
      const bodyOutcome = await transitionalBodyOutcome;
      expect(bodyOutcome.ok).toBe(false);
      if (!bodyOutcome.ok) expect(bodyOutcome.error).toBeInstanceOf(ConnectionSwitchedError);
    } finally {
      if (activeHandle) {
        const handle = activeHandle;
        activeHandle = null;
        act(() => { handle.unmount(); });
      }
      restoreAbortSignalAny();
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Range.prototype.getBoundingClientRect = prevRangeRect;
      bindTransitionalServer(null)();
    }
  });

  it("dismisses open modals/menus/toasts, applies inert/aria-hidden, suppresses global shortcuts, and keeps server switcher clickable when StoppedConnectionOverlay rises", async () => {
    vi.useFakeTimers();

    const makeServer = (id: string, label: string) => createFakeServerConnection({
      id,
      kind: id === "srv-ov-a" ? "home" : "remote",
      label,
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
          groups: [],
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
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      layout: "wide",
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
      act(() => { activeHandle = mountScreen(root, bundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });

      // Open PopupPortal Help menu + KeyboardShortcuts modal + mobile toast before connection stops
      const helpBtn = root.querySelector<HTMLButtonElement>("button.command-band-help");
      expect(helpBtn).not.toBeNull();
      act(() => { helpBtn!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(root.querySelector('[role="menu"]')).not.toBeNull();
      act(() => {
        openKeyboardShortcuts();
        showMobileToast("Pending toast");
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(getState().keyboardShortcutsOpen).toBe(true);
      expect(root.querySelector(".console-shell > .app-toast-host")).not.toBeNull();

      // Transition to unauthorized -> StoppedConnectionOverlay rises with opaque scrim, NOT via PopupLayerSlot
      act(() => { connA.status.set("unauthorized"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });

      const workspaceBody = root.querySelector<HTMLElement>(".screen-workspace-body");
      const overlay = root.querySelector<HTMLElement>(".screen-stop-overlay");
      const appLayer = root.querySelector<HTMLElement>(".screen-workspace-app");
      expect(workspaceBody?.getAttribute("data-stop-overlay-open")).toBe("true");
      expect(overlay).not.toBeNull();
      expect(overlay?.getAttribute("data-screen-state")).toBe("unauthorized");
      expect(overlay?.getAttribute("data-opaque")).toBe("true");
      expect(appLayer?.getAttribute("aria-hidden")).toBe("true");
      expect(appLayer?.hasAttribute("inert")).toBe(true);
      expect(bundle.popups.getHoldCount()).toBe(0);

      // Open PopupPortal menu, modal, and toast host dismissed/suppressed
      expect(root.querySelector('[role="menu"]')).toBeNull();
      expect(getState().keyboardShortcutsOpen).toBe(false);
      expect(root.querySelector(".console-shell > .app-toast-host")).toBeNull();
      for (const toastHost of root.querySelectorAll(".app-toast-host")) {
        expect(toastHost.textContent).toBe("");
      }

      // Global shortcuts (Cmd+K) are suppressed while overlay is open
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
      });
      expect(getState().objectiveRecordSearchOpen).toBe(false);

      // Transition unauthorized -> connecting keeps overlay visible with disabled connecting button, then open lifts it
      act(() => { connA.status.set("connecting"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      const connectingOverlay = root.querySelector<HTMLElement>(".screen-stop-overlay");
      expect(connectingOverlay?.getAttribute("data-screen-state")).toBe("connecting");
      expect(connectingOverlay?.querySelector<HTMLButtonElement>("button:disabled")).not.toBeNull();

      // Server switcher bar sits outside the overlay and stays clickable to jump straight to Beta
      const betaBtn = [...root.querySelectorAll<HTMLButtonElement>(".screen-server-chip-main")]
        .find((btn) => btn.textContent?.includes("Overlay Beta"));
      expect(betaBtn).not.toBeUndefined();
      act(() => { betaBtn!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(root.querySelector(".screen-stop-overlay")).toBeNull();
      expect(getTransitionalServer()?.id).toBe("srv-ov-b");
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
    const unbind = bindTransitionalServer(store);
    const longLivedCaller = new AbortController();

    try {
      for (let i = 0; i < 50; i += 1) {
        const res = await serverRequest(`/api/v1/ping?n=${i}`, { signal: longLivedCaller.signal });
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
});
