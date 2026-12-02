// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MountScreen } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { getState, setState } from "../core/client/src/integration/store.js";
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
import { createServerStore } from "../core/client/src/runtime/server-store.js";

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
});
