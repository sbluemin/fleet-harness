// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MountScreen } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { getT } from "../core/client/src/i18n/index.js";
import { screenEn, screenKo } from "../core/client/src/i18n/messages/screen.js";
import { showMobileToast } from "../core/client/src/chrome/mobile/mobile-toast.js";
import { pushMobileSheet } from "../core/client/src/chrome/mobile/mobile-store.js";
import { navigateConsoleRoute } from "../core/client/src/integration/console-location.js";
import { createClientCapabilities } from "../core/client/src/integration/http-capabilities.js";
import { getServerConsoleState, getState, openKeyboardShortcuts, setState } from "../core/client/src/integration/store.js";
import {
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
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
import {
  createServerBucket,
  getActiveServer,
  subscribeActiveServer,
} from "../core/client/src/runtime/server-bucket.js";
import { ConnectionSwitchedError, createServerStore } from "../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../core/client/src/runtime/store-classification.js";
import {
  bindTransitionalServer,
  getTransitionalServer,
  isNoActiveConnectionError,
  serverEvents,
  serverRequest,
  subscribeTransitionalServer,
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

      // Click Closed Beta switch button in M2 formal Wide sidebar section
      const closedBetaBtn = root.querySelector<HTMLButtonElement>('[data-server-switch="srv-closed-b"]');
      expect(closedBetaBtn).not.toBeNull();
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

      // Switching back to Open Alpha via the StoppedConnectionCard server switcher restores retained records immediately without reopening core:sse
      const openAlphaBtn = root.querySelector<HTMLButtonElement>('.screen-status-switch-btn[data-server-id="srv-open"]');
      expect(openAlphaBtn).not.toBeNull();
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

      // Switch Alpha -> Beta via M2 formal Wide sidebar BEFORE Alpha's boot snapshots and deferred body resolve
      const betaBtn = root.querySelector<HTMLButtonElement>('[data-server-switch="srv-late-b"]');
      expect(betaBtn).not.toBeNull();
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

      // Transition to closed while link banner is offline -> banner keeps status text but hides duplicate ReconnectButton (strictly 1 Reconnect button on screen)
      act(() => {
        setState({ connection: "offline", connectionLostAt: Date.now() - 15_000 });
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

      // Transition unauthorized -> connecting keeps overlay visible with disabled connecting button, then open lifts it
      act(() => { connA.status.set("connecting"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      const connectingOverlay = root.querySelector<HTMLElement>(".screen-stop-overlay");
      expect(connectingOverlay?.getAttribute("data-screen-state")).toBe("connecting");
      expect(connectingOverlay?.querySelector<HTMLButtonElement>("button:disabled")).not.toBeNull();

      // In-card server switcher sits inside the StoppedConnectionOverlay above inert App and stays clickable to jump straight to Beta
      const betaBtn = root.querySelector<HTMLButtonElement>('.screen-status-switch-btn[data-server-id="srv-ov-b"]');
      expect(betaBtn).not.toBeNull();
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

  it("isolates router position per server (core:route) so Server B receives 0 requests containing Server A's objective/commodore ids and restores each server's route on return", async () => {
    vi.useFakeTimers();

    const makeServer = (id: string, label: string, version: string, objId: string, commId: string) => createFakeServerConnection({
      id,
      kind: id === "srv-route-a" ? "home" : "remote",
      label,
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath.startsWith("/api/v1/settings/global")) {
          return new Response(JSON.stringify({
            theme: "dark",
            language: "en",
            lightMotion: false,
            lowerUnfocusedFrameRate: false,
            avatarFuzz: 1,
            taskforceBubbleColor: false,
            experiments: {},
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
        if (reqPath.startsWith("/api/v1/objectives/groups")) {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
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

    // Server A starts at a deep-link URL containing Server A's objective ID under routeBase="/console"
    window.history.replaceState(
      null,
      "",
      "/console/objectives?op=obj-alpha-secret",
    );

    // Register a (다) reset callback that synchronously fires transitional HTTP requests (mimicking
    // objectives-state describe + objective-view-state attachment discard) — must hit NoActiveConnectionError
    // and send 0 requests to Server B!
    const resetErrors: unknown[] = [];
    const unregisterResetProbe = registerConnectionSwitchReset("test:reset-probe-no-leak", () => {
      void serverRequest("/api/v1/objectives/records/obj-alpha-secret/describe").catch((err) => {
        resetErrors.push(err);
      });
      void serverRequest("/api/v1/agent/attachments/att-alpha-secret", { method: "DELETE" }).catch((err) => {
        resetErrors.push(err);
      });
    });

    const connA = makeServer("srv-route-a", "Route Alpha", "0.11.0-alpha", "obj-alpha-secret", "comm-alpha-secret");
    const connB = makeServer("srv-route-b", "Route Beta", "0.11.1-beta", "obj-beta-only", "comm-beta-only");
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      layout: "compact",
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
      act(() => { activeHandle = mountScreen(root, bundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      const initialShell = root.querySelector(".console-shell");
      expect(initialShell).not.toBeNull();
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toContain("obj-alpha-secret");

      // Switch via M2 Mobile ConsoleSheet (uses visible [data-mobile-console-switcher] pill/card on Home & Settings, or ConsoleSheet directly when deep-linked)
      const pickServerInSheet = async (serverId: string, expectVisibleTrigger: boolean) => {
        const trigger = root.querySelector<HTMLButtonElement>("[data-mobile-console-switcher]");
        if (expectVisibleTrigger) {
          expect(trigger).not.toBeNull();
          act(() => { trigger!.click(); });
        } else {
          act(() => { pushMobileSheet({ kind: "console" }); });
        }
        await act(async () => { await vi.advanceTimersByTimeAsync(20); });
        const rowBtn = root.querySelector<HTMLButtonElement>(`[data-server-id="${serverId}"] .mobile-sheet-row-main`);
        expect(rowBtn).not.toBeNull();
        act(() => { rowBtn!.click(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(450); });
      };

      await pickServerInSheet("srv-route-b", false);
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toBe("");

      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(getTransitionalServer()?.id).toBe("srv-route-b");
      // <App /> stays mounted (0 remounts)
      expect(root.querySelector(".console-shell")).toBe(initialShell);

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
      expect(resetErrors.length).toBeGreaterThanOrEqual(2);
      expect(resetErrors.every((err) => isNoActiveConnectionError(err))).toBe(true);

      // Verify MobileHome (.mobile-home-console) and MobileSettingsPage (.mobile-console-card) both expose
      // [data-mobile-console-switcher] for compat/mobile-legacy and open ConsoleSheet when clicked
      const homePill = root.querySelector<HTMLButtonElement>(".mobile-home-console[data-mobile-console-switcher]");
      expect(homePill).not.toBeNull();
      act(() => { homePill!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(root.querySelector('[data-server-id="srv-route-a"] .mobile-sheet-row-main')).not.toBeNull();
      act(() => { root.querySelector<HTMLButtonElement>(".mobile-sheet-close")?.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      act(() => { navigateConsoleRoute("/settings", ""); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      const settingsCard = root.querySelector<HTMLButtonElement>(".mobile-console-card[data-mobile-console-switcher]");
      expect(settingsCard).not.toBeNull();
      act(() => { settingsCard!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(root.querySelector('[data-server-id="srv-route-b"] .mobile-sheet-row-main')).not.toBeNull();
      act(() => { root.querySelector<HTMLButtonElement>(".mobile-sheet-close")?.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      // Navigate Server B to /settings?section=advanced
      act(() => { navigateConsoleRoute("/settings", "?section=advanced"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(window.location.pathname).toBe("/console/settings");
      expect(window.location.search).toBe("?section=advanced");

      // Return to Server A via ConsoleSheet -> restores A's saved route (including A's query params)
      await pickServerInSheet("srv-route-a", false);
      expect(window.location.pathname).toBe("/console/objectives");
      expect(window.location.search).toContain("obj-alpha-secret");
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(root.querySelector(".console-shell")).toBe(initialShell);

      // Switch back to Server B -> restores B's saved /settings?section=advanced route
      await pickServerInSheet("srv-route-b", false);
      expect(window.location.pathname).toBe("/console/settings");
      expect(window.location.search).toBe("?section=advanced");
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(root.querySelector(".console-shell")).toBe(initialShell);
    } finally {
      unregisterResetProbe();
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

  it("notifies subscribeTransitionalServer on A -> B -> closed C -> reopened C -> A so long-lived streams (api.subscribe / agent events pattern) reopen cleanly with 0 opens on closed servers", () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const connA = createFakeServerConnection({ id: "srv-sub-a", kind: "home", label: "Sub A", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-sub-b", kind: "remote", label: "Sub B", status: "open" });
    const connC = createFakeServerConnection({ id: "srv-sub-c", kind: "remote", label: "Sub C", status: "closed" });
    const storeA = createServerStore({ connection: connA, screenStorage: storage });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });
    const storeC = createServerStore({ connection: connC, screenStorage: storage });

    const events: string[] = [];
    const received: string[] = [];

    bindTransitionalServer(storeA);
    const offSub = subscribeTransitionalServer((store, reason) => {
      events.push(`${store?.id ?? "null"}:${reason}`);
    });
    const caps = createClientCapabilities();
    const stopApiSub = caps.api.subscribe("/agent/events", (msg) => {
      received.push(String(msg.data));
    });

    // Initially open on A
    expect(connA.openStreams.has("/api/v1/agent/events")).toBe(true);
    connA.emitEvent("/api/v1/agent/events", "message", "a-1");
    expect(received).toEqual(["a-1"]);

    // Switch A -> B: A's stream closes, B's stream opens
    bindTransitionalServer(storeB);
    expect(connA.openStreams.has("/api/v1/agent/events")).toBe(false);
    expect(connB.openStreams.has("/api/v1/agent/events")).toBe(true);
    connB.emitEvent("/api/v1/agent/events", "message", "b-1");
    expect(received).toEqual(["a-1", "b-1"]);

    // Switch B -> closed C: B's stream closes, C opens 0 streams
    bindTransitionalServer(storeC);
    expect(connB.openStreams.has("/api/v1/agent/events")).toBe(false);
    expect(connC.openStreams.size).toBe(0);

    // Closed C transitions to open -> "reopened" fires and C opens stream
    connC.status.set("open");
    expect(connC.openStreams.has("/api/v1/agent/events")).toBe(true);
    connC.emitEvent("/api/v1/agent/events", "message", "c-1");
    expect(received).toEqual(["a-1", "b-1", "c-1"]);

    // Transient open -> reconnecting -> open on C does NOT churn the stream
    connC.status.set("reconnecting");
    connC.status.set("open");
    expect(events).toEqual(["srv-sub-b:switch", "srv-sub-c:switch", "srv-sub-c:reopened"]);

    // Return C -> A: C closes, A REOPENS /api/v1/agent/events and delivers live frames!
    bindTransitionalServer(storeA);
    expect(connC.openStreams.has("/api/v1/agent/events")).toBe(false);
    expect(connA.openStreams.has("/api/v1/agent/events")).toBe(true);
    connA.emitEvent("/api/v1/agent/events", "message", "a-2");
    expect(received).toEqual(["a-1", "b-1", "c-1", "a-2"]);

    // Direct serverEvents on active A also works and cleans up on unsubscribe
    const direct = serverEvents("/api/v1/custom/events");
    expect(connA.openStreams.has("/api/v1/custom/events")).toBe(true);
    direct.close();
    stopApiSub();
    offSub();
    expect(connA.openStreams.size).toBe(0);
    bindTransitionalServer(null)();
    storeA.dispose();
    storeB.dispose();
    storeC.dispose();
    storage.dispose();
  });

  it("delivers current active server immediately to late-imported modules and isolates createServerBucket writes without shadow variables", async () => {
    const okJson = (body: unknown) => new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    const makeConn = (id: string, kind: "home" | "remote", label: string, status: "open" | "closed") => createFakeServerConnection({
      id,
      kind,
      label,
      status,
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return okJson({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
          });
        }
        if (reqPath === "/api/v1/commodore/list") return okJson({ commodores: [], order: [] });
        if (reqPath.startsWith("/api/v1/objectives/records/groups")) return okJson({ groups: [] });
        if (reqPath.startsWith("/api/v1/objectives/records")) return okJson({ objectiveRecords: [] });
        return okJson({ entries: [], hasMore: false, requests: [], plugins: [], marketplaces: [], providers: {} });
      },
    });
    const connA = makeConn("srv-late-a", "home", "Late A", "open");
    const connB = makeConn("srv-late-b", "remote", "Late B", "closed");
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
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      close() {}
    });

    try {
      // 1) Boot mountScreen FIRST (before any lazy-imported module registers)
      await act(async () => {
        activeHandle = mountScreen(root, bundle.slots);
        await Promise.resolve();
      });

      // 2) Simulate a module dynamically imported AFTER mountScreen bound srv-late-a (no server switch!)
      const immediateEvents: string[] = [];
      const deferredEvents: string[] = [];
      const disposedIds: string[] = [];

      const offImmediate = subscribeActiveServer((store, reason, previous) => {
        immediateEvents.push(`${store?.id ?? "null"}:${reason}:${previous?.id ?? "null"}`);
      });
      const offDeferred = subscribeActiveServer((store, reason, previous) => {
        deferredEvents.push(`${store?.id ?? "null"}:${reason}:${previous?.id ?? "null"}`);
      }, { immediate: false });

      // Immediate default notifies synchronously on registration with current active server
      expect(immediateEvents).toEqual(["srv-late-a:initial:null"]);
      expect(deferredEvents).toEqual([]);

      // createServerBucket reads active server directly (no module shadow variable) and writes to srv-late-a, NOT unbound
      const lateBucket = createServerBucket({
        key: "test:late-import-clicks",
        create: (server) => ({ serverId: server?.id ?? "unbound", clicked: false }),
        dispose: (b) => { disposedIds.push(b.serverId); },
      });

      const activeA = lateBucket.activeServer();
      expect(activeA?.id).toBe("srv-late-a");
      expect(lateBucket.peek(activeA)).toBeUndefined();

      // Non-React setter on single server writes into srv-late-a bucket, leaving unbound untouched
      const resolved = lateBucket.resolve();
      expect(resolved.server).toBe(activeA);
      resolved.bucket.clicked = true;
      expect(lateBucket.unbound.clicked).toBe(false);
      expect(lateBucket.current().clicked).toBe(true);
      expect(lateBucket.forServer(activeA!).clicked).toBe(true);
      expect(lateBucket.peek(activeA)?.clicked).toBe(true);

      // React component using bucket.useActive() sees the exact same srv-late-a bucket on a single server without switching
      const readerHost = document.createElement("div");
      document.body.appendChild(readerHost);
      const readerRoot = createRoot(readerHost);
      const LateReader = () => {
        const b = lateBucket.useActive();
        return <output data-late-read={`${b.serverId}:${String(b.clicked)}`} />;
      };
      try {
        act(() => { readerRoot.render(<LateReader />); });
        expect(readerHost.querySelector("output")?.getAttribute("data-late-read")).toBe("srv-late-a:true");
      } finally {
        act(() => { readerRoot.unmount(); });
        readerHost.remove();
      }

      // ConsoleClientCapabilities.servers exposes active(), get(), all(), subscribeActive
      const caps = createClientCapabilities();
      expect(caps.servers.active()?.id).toBe("srv-late-a");
      expect(caps.servers.get("srv-late-b")?.id).toBe("srv-late-b");
      expect(caps.servers.all().map((s) => s.id)).toEqual(["srv-late-a", "srv-late-b"]);

      // 3) During connection switch reset window, active() is suspended to null; afterwards switch delivers (next, "switch", prev)
      const activeSeenDuringReset: Array<string | null> = [];
      const unregisterReset = registerConnectionSwitchReset("test:late-import-reset-check", () => {
        activeSeenDuringReset.push(getActiveServer()?.id ?? null);
      });

      try {
        const switchBtn = root.querySelector<HTMLButtonElement>('[data-server-switch="srv-late-b"]');
        expect(switchBtn).not.toBeNull();
        await act(async () => {
          switchBtn!.click();
          await Promise.resolve();
        });

        expect(activeSeenDuringReset).toEqual([null]);
        expect(immediateEvents).toEqual([
          "srv-late-a:initial:null",
          "srv-late-b:switch:srv-late-a",
        ]);
        expect(deferredEvents).toEqual(["srv-late-b:switch:srv-late-a"]);

        // srv-late-b gets its own fresh bucket while srv-late-a preserves clicked=true
        expect(lateBucket.current().clicked).toBe(false);
        expect(lateBucket.forServer(activeA!).clicked).toBe(true);

        // Reopening closed srv-late-b emits "reopened" once, and open <-> reconnecting does not churn
        act(() => {
          connB.status.set("open");
          connB.status.set("reconnecting");
          connB.status.set("open");
        });
        expect(immediateEvents).toEqual([
          "srv-late-a:initial:null",
          "srv-late-b:switch:srv-late-a",
          "srv-late-b:reopened:srv-late-b",
        ]);
      } finally {
        unregisterReset();
        offImmediate();
        offDeferred();
      }

      // 4) Unmount disposes retained server buckets and resets active server to null
      act(() => {
        activeHandle!.unmount();
        activeHandle = null;
      });
      expect(getActiveServer()).toBeNull();
      expect(disposedIds).toEqual(expect.arrayContaining(["srv-late-a", "srv-late-b"]));
    } finally {
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Range.prototype.getBoundingClientRect = prevRangeRect;
    }
  });

  it("preserves canary wording keys verbatim while enforcing console-only wording (zero '서버'/'server') in new multi-console copy and add-dialog lede split", async () => {
    const tKo = getT("ko");
    const tEn = getT("en");

    // 1) Canary keys remain verbatim in both ko and en (1-console parity),
    //    except ko mobile.sheet.console.title unified to "콘솔" alongside "콘솔 추가" in the same sheet
    expect(tKo("mobile.sheet.console.title")).toBe("콘솔");
    expect(tEn("mobile.sheet.console.title")).toBe("Console");
    expect(tKo("settings.remote.tab.connect")).toBe("다른 Console에 접속");
    expect(tEn("settings.remote.tab.connect")).toBe("Connect to other consoles");
    expect(tKo("chrome.hosts.add")).toBe("콘솔 추가...");
    expect(tEn("chrome.hosts.add")).toBe("Add console...");
    expect(tKo("chrome.hosts.addTitle")).toBe("콘솔 추가");
    expect(tEn("chrome.hosts.addTitle")).toBe("Add a console");
    expect(tKo("chrome.hosts.addLede")).toBe("다른 Fleet Console의 액세스 링크를 붙여넣어 주세요. 브라우저는 인증서를 대조할 수 없어서 Fleet Console 앱에서만 열려요.");
    expect(tEn("chrome.hosts.addLede")).toBe("Paste an access link from another Fleet Console. Opening one needs the Fleet Console app; a browser cannot check its certificate.");
    expect(tKo("settings.remote.hosts.title")).toBe("다른 콘솔");
    expect(tEn("settings.remote.hosts.title")).toBe("Other consoles");

    // 2) Every new M1/M2 screen.ts message uses 콘솔/console (0 occurrences of '서버' or 'server')
    for (const [key, value] of Object.entries(screenKo)) {
      expect(value, `screenKo[${key}] must not contain '서버'`).not.toContain("서버");
    }
    for (const [key, value] of Object.entries(screenEn)) {
      expect(value, `screenEn[${key}] must not contain 'server'`).not.toMatch(/\bservers?\b/i);
    }
    expect(tKo("screen.servers.addManaged")).toBe("이 기기 콘솔 추가");
    expect(tEn("screen.servers.addManaged")).toBe("Add local console");
    expect(tKo("screen.servers.otherServerBadge", { count: "4" })).toBe("다른 콘솔에 확인할 일 4개");
    expect(tEn("screen.servers.otherServerBadge", { count: "4" })).toBe("Other consoles: 4 need attention");

    // 3) Wide 2+ console sidebar uses chrome.hosts.add ('콘솔 추가...') and opens AddHostDialog with screen.addDialog.lede when manage !== null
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
        if (reqPath.startsWith("/api/v1/objectives/records/groups")) return okJson({ groups: [] });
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
      layout: "wide",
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
        activeHandle = mountScreen(root, bundle.slots);
        await Promise.resolve();
      });
      const addRowBtn = root.querySelector<HTMLButtonElement>(".side-server-add-row");
      expect(addRowBtn?.textContent?.trim()).toBe("콘솔 추가...");
      act(() => { addRowBtn!.click(); });
      await act(async () => { await Promise.resolve(); });
      const dialog = document.body.querySelector<HTMLElement>(".add-host-card");
      expect(dialog).not.toBeNull();
      expect(dialog!.querySelector(".add-host-lede")?.textContent).toBe("다른 Fleet Console의 액세스 링크를 붙여넣어 연결해요.");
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

    const slotsA = createFakeScreenSlots({ connections: [], layout: "wide" }).slots;
    const slotsB = createFakeScreenSlots({ connections: [], layout: "compact" }).slots;
    const slotsTest = createFakeScreenSlots({ connections: [], layout: "auto" }).slots;
    const storageA = createScreenStorage({ backend: createFakeDeviceStorage({ host: "a" }) });
    const storageB = createScreenStorage({ backend: createFakeDeviceStorage({ host: "b" }) });
    const storageTest = createScreenStorage({ backend: createFakeDeviceStorage({ host: "test" }) });

    // Standalone React hook reactivity outside ScreenRuntimeProvider
    let observedLayout: string | null = null;
    let observedHost: string | null = null;
    function Probe() {
      const s = useOptionalScreenSlots();
      const st = useOptionalScreenStorage();
      observedLayout = s?.shell.layout ?? null;
      observedHost = st?.device.get("host") ?? null;
      return null;
    }

    const probeRoot = createRoot(root);
    try {
      act(() => { probeRoot.render(<Probe />); });
      expect(observedLayout).toBeNull();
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
      expect(observedLayout).toBe("auto");
      expect(observedHost).toBe("test");

      // 2) Mounted host takes priority over standalone test fallbacks
      let unbindHostA!: () => void;
      act(() => {
        unbindHostA = bindScreenRuntimeHost({ slots: slotsA, storage: storageA });
      });
      expect(getScreenSlots()).toBe(slotsA);
      expect(getScreenStorage()).toBe(storageA);
      expect(observedLayout).toBe("wide");
      expect(observedHost).toBe("a");

      // 3) Nested mount B overrides A; out-of-order release of A does NOT clobber active B
      let unbindHostB!: () => void;
      act(() => {
        unbindHostB = bindScreenRuntimeHost({ slots: slotsB, storage: storageB });
      });
      expect(getScreenSlots()).toBe(slotsB);
      expect(getScreenStorage()).toBe(storageB);
      expect(observedLayout).toBe("compact");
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
      expect(observedLayout).toBe("auto");
      expect(observedHost).toBe("test");

      // 4) Releasing standalone test fallbacks restores unbound state
      act(() => {
        unbindTestSlots();
        unbindTestStorage();
      });
      expect(getScreenSlots()).toBeNull();
      expect(hasScreenStorage()).toBe(false);
      expect(() => getScreenStorage()).toThrow(ScreenStorageNotBoundError);
      expect(observedLayout).toBeNull();
      expect(observedHost).toBeNull();
    } finally {
      act(() => { probeRoot.unmount(); });
      storageA.dispose();
      storageB.dispose();
      storageTest.dispose();
    }
  });
});
