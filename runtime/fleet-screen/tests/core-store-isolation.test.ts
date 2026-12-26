// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { APPROVAL_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import { CONSOLE_ROSTER_PATH } from "@fleet-console/protocol/desktop/console-section";

import {
  getExpandedSurfaceState,
  notifyExpandedSurfacesActiveServerChanged,
  openExpandedSurface,
  resetExpandedSurfacesForTest,
} from "../core/client/src/chrome/expanded-surface/store.js";
import {
  __resetPaneStoreForTests,
  getPaneStoreSnapshot,
  notifyPaneStoreActiveServerChanged,
  openPane,
} from "../core/client/src/chrome/pane/pane-store.js";
import {
  getRailStoreSnapshot,
  notifyRailStoreActiveServerChanged,
  openRailPanel,
  resetRailStoreHydration,
} from "../core/client/src/chrome/rail/rail-store.js";
import {
  getApiCatalogStoreState,
  loadApiCatalog,
  notifyApiCatalogActiveServerChanged,
} from "../core/client/src/integration/backend-api-catalog.js";
import {
  ensureServerObjectiveArchiveInstalled,
  getObjectiveArchiveState,
  notifyObjectiveArchiveActiveServerChanged,
} from "../core/client/src/integration/objective-archive.js";
import {
  ensureServerSseConnected,
  resetConsoleChannelsForTest,
} from "../core/client/src/integration/objective-records-sse.js";
import { noteObjectiveFocused, recentObjectiveRank } from "../core/client/src/integration/palette-recent.js";
import {
  applyObjectiveUpdate,
  getState,
  notifyConsoleStoreActiveServerChanged,
  setActiveObjective,
} from "../core/client/src/integration/store.js";
import { observeConsoleVersion } from "../core/client/src/integration/console-version.js";
import { ensureTheaterMetrics, readTheaterMetrics } from "../core/client/src/integration/world-bridge.js";
import {
  bindActiveServerForTest,
  bindScreenStorageForTest,
  createFakeDeviceStorage,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { getServerScrollMemory } from "../core/client/src/runtime/scroll-memory.js";
import {
  getServerAttentionSnapshot,
  markServerAttentionRead,
  startServerAttention,
} from "../core/client/src/runtime/server-attention.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import {
  clearRegisteredConnectionSwitchResetsForTest,
  registerConnectionSwitchReset,
  resetUnmigratedStoresForConnectionSwitch,
} from "../core/client/src/runtime/store-classification.js";

describe("per-server core isolation (M1-나)", () => {
  afterEach(() => {
    clearRegisteredConnectionSwitchResetsForTest();
    resetConsoleChannelsForTest();
    resetExpandedSurfacesForTest();
    __resetPaneStoreForTests();
    resetRailStoreHydration();
    bindActiveServerForTest(null);
    bindScreenStorageForTest(null);
    vi.useRealTimers();
  });

  it("isolates all core (가) per-server stores across A <-> B switch and synchronously resets (다) registered stores", async () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const unbindStorage = bindScreenStorageForTest(storage);

    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      label: "Alpha",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/api-catalog") {
          return new Response(JSON.stringify({
            version: 1,
            routes: [{ method: "GET", path: "/api/v1/alpha", summary: "Alpha", category: "core", gate: "loopback", transport: "http" }],
          }), { status: 200 });
        }
        if (reqPath === "/api/v1/objectives/records/archive") {
          return new Response(JSON.stringify({ total: 3, revision: 1, entries: [] }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/the-world/metrics")) {
          return new Response(JSON.stringify({ metrics: { "t-a": { status: "ready", fileCount: 11, dirCount: 2, totalEntries: 13, truncated: false } } }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      label: "Beta",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/api-catalog") {
          return new Response(JSON.stringify({
            version: 1,
            routes: [{ method: "GET", path: "/api/v1/beta", summary: "Beta", category: "core", gate: "loopback", transport: "http" }],
          }), { status: 200 });
        }
        if (reqPath === "/api/v1/objectives/records/archive") {
          return new Response(JSON.stringify({ total: 7, revision: 2, entries: [] }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/the-world/metrics")) {
          return new Response(JSON.stringify({ metrics: { "t-b": { status: "ready", fileCount: 42, dirCount: 5, totalEntries: 47, truncated: false } } }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });

    const storeA = createServerStore({ connection: connA, screenStorage: storage });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });

    const unmigratedResetCalls: string[] = [];
    const unregisterReset = registerConnectionSwitchReset("test:feature-c", () => {
      unmigratedResetCalls.push("cleared");
    });

    const switchTo = (next: typeof storeA): void => {
      bindActiveServerForTest(next);
      resetUnmigratedStoresForConnectionSwitch();
      notifyConsoleStoreActiveServerChanged();
      notifyObjectiveArchiveActiveServerChanged();
      notifyApiCatalogActiveServerChanged();
      notifyRailStoreActiveServerChanged();
      notifyPaneStoreActiveServerChanged();
      notifyExpandedSurfacesActiveServerChanged();
    };

    // Populate Server A across every core (가) store
    bindActiveServerForTest(storeA);
    applyObjectiveUpdate({
      id: "obj-a1",
      commodoreId: "c-a",
      theaterId: "t-a",
      title: "Alpha Objective",
      ts: { createdAt: 1, updatedAt: 1 },
    } as never);
    setActiveObjective("obj-a1");
    noteObjectiveFocused("obj-a1");
    openRailPanel("git");
    openPane({ paneId: "pane-alpha", params: { file: "a.ts" } });
    openExpandedSurface({ surfaceId: "shell-alpha", params: { cwd: "/alpha" } });
    getServerScrollMemory(storeA).save("chat:obj-a1", { scrollTop: 340, following: false, bottomDistance: 120 });
    ensureServerSseConnected(storeA);
    ensureServerObjectiveArchiveInstalled(storeA);
    await loadApiCatalog();
    await ensureTheaterMetrics();
    const reloadSpy = vi.fn();
    expect(observeConsoleVersion("1.0.0", reloadSpy, storeA)).toBe(false);
    await vi.waitFor(() => expect(getObjectiveArchiveState().total).toBe(3));
    expect(readTheaterMetrics()["t-a"]?.fileCount).toBe(11);

    // Switch to Server B: transient sheet & (다) reset run; all core (가) stores show B's clean state
    switchTo(storeB);
    expect(unmigratedResetCalls).toEqual(["cleared"]);
    expect(getState().objectiveRecords).toEqual([]);
    expect(getState().activeObjectiveId).toBeNull();
    expect(recentObjectiveRank("obj-a1")).toBe(Number.MAX_SAFE_INTEGER);
    expect(getRailStoreSnapshot().activePanelId).toBeNull();
    expect(getPaneStoreSnapshot().rail).toEqual([]);
    expect(getExpandedSurfaceState().instances).toEqual([]);
    expect(getServerScrollMemory(storeB).read("chat:obj-a1")).toBeNull();
    expect(getApiCatalogStoreState().state).toBeNull();
    expect(getObjectiveArchiveState().total).toBe(0);
    expect(readTheaterMetrics()).toEqual({});
    // Different compatible version on Server B does NOT trigger a bogus reload
    expect(observeConsoleVersion("1.0.1", reloadSpy, storeB)).toBe(false);
    expect(reloadSpy).not.toHaveBeenCalled();

    // Populate Server B with distinct values
    applyObjectiveUpdate({
      id: "obj-b1",
      commodoreId: "c-b",
      theaterId: "t-b",
      title: "Beta Objective",
      ts: { createdAt: 2, updatedAt: 2 },
    } as never);
    setActiveObjective("obj-b1");
    openRailPanel("objectives");
    openPane({ paneId: "pane-beta", params: { file: "b.ts" } });
    openExpandedSurface({ surfaceId: "shell-beta", params: { cwd: "/beta" } });
    getServerScrollMemory(storeB).save("chat:obj-b1", { scrollTop: 90, following: true, bottomDistance: 0 });
    ensureServerSseConnected(storeB);
    ensureServerObjectiveArchiveInstalled(storeB);
    await loadApiCatalog();
    await ensureTheaterMetrics();
    await vi.waitFor(() => expect(getObjectiveArchiveState().total).toBe(7));
    expect(getApiCatalogStoreState().state?.[0]?.path).toBe("/api/v1/beta");
    expect(readTheaterMetrics()["t-b"]?.fileCount).toBe(42);

    // Switch back to Server A: EVERY core (가) store preserved A's exact state!
    switchTo(storeA);
    expect(getState().activeObjectiveId).toBe("obj-a1");
    expect(getState().objectiveRecords.map((r) => r.id)).toEqual(["obj-a1"]);
    expect(recentObjectiveRank("obj-a1")).toBe(0);
    expect(getRailStoreSnapshot().activePanelId).toBe("git");
    expect(getPaneStoreSnapshot().rail.map((p) => p.paneId)).toEqual(["pane-alpha"]);
    expect(getExpandedSurfaceState().instances.map((i) => i.surfaceId)).toEqual(["shell-alpha"]);
    expect(getServerScrollMemory(storeA).read("chat:obj-a1")?.scrollTop).toBe(340);
    expect(getApiCatalogStoreState().state?.[0]?.path).toBe("/api/v1/alpha");
    expect(getObjectiveArchiveState().total).toBe(3);
    expect(readTheaterMetrics()["t-a"]?.fileCount).toBe(11);

    unregisterReset();
    storeA.dispose();
    storeB.dispose();
    unbindStorage();
    storage.dispose();
  });

  it("tracks core:attention approvals, use requests, roster runs, unread counts on open servers while sending 0 requests/SSE on closed servers", async () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const connClosed = createFakeServerConnection({ id: "srv-closed", kind: "remote", status: "closed" });
    const connOpen = createFakeServerConnection({
      id: "srv-open",
      kind: "remote",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === CONSOLE_ROSTER_PATH) {
          return new Response(JSON.stringify({
            v: 1,
            more: 0,
            commodores: [
              {
                id: "comm-1",
                name: "Admiral",
                look: null,
                run: "waiting",
                commanders: [{ id: "cmd-1", title: "Build", done: 1, total: 2, run: "working" }],
              },
            ],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const connLegacy = createFakeServerConnection({
      id: "srv-legacy",
      kind: "remote",
      status: "open",
      onRequest: () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }),
    });

    const storeClosed = createServerStore({ connection: connClosed, screenStorage: storage });
    const storeOpen = createServerStore({ connection: connOpen, screenStorage: storage });
    const storeLegacy = createServerStore({ connection: connLegacy, screenStorage: storage });

    // Closed server: startServerAttention triggers 0 HTTP requests & 0 SSE opens
    const stopClosed = startServerAttention(storeClosed, { isActive: () => false });
    expect(connClosed.requests).toHaveLength(0);
    expect(connClosed.openStreams.size).toBe(0);
    expect(getServerAttentionSnapshot(storeClosed).rosterStatus).toBe("idle");

    // Open inactive server: opens 1 SSE + 1 console-roster GET
    const stopOpen = startServerAttention(storeOpen, { isActive: () => false });
    await vi.waitFor(() => expect(getServerAttentionSnapshot(storeOpen).rosterStatus).toBe("ok"));
    expect(connOpen.openStreams.size).toBe(1);
    expect(connOpen.requests.filter((r) => r.path === CONSOLE_ROSTER_PATH)).toHaveLength(1);
    expect(getServerAttentionSnapshot(storeOpen).awaitingInput).toBe(1);
    expect(getServerAttentionSnapshot(storeOpen).working).toBe(1);

    // SSE frames update approvals, use requests, and unread counts without extra HTTP calls
    connOpen.emitEvent(APPROVAL_CHANNEL, JSON.stringify({ requests: [{ id: "a1" }, { id: "a2" }] }));
    connOpen.emitEvent("objective-use:state", JSON.stringify({ requests: [{ objectiveId: "o1" }] }));
    connOpen.emitEvent("commodore", JSON.stringify({ op: "transcript", commodoreId: "comm-1", entry: { from: "commodore" } }));
    expect(getServerAttentionSnapshot(storeOpen)).toMatchObject({
      pendingApprovals: 2,
      pendingUseRequests: 1,
      unread: 1,
    });
    markServerAttentionRead(storeOpen, "commodore:comm-1");
    expect(getServerAttentionSnapshot(storeOpen).unread).toBe(0);
    // Removed commodore evicts its unread key without waiting for server activation
    connOpen.emitEvent("commodore", JSON.stringify({ op: "transcript", commodoreId: "comm-gone", entry: { from: "commodore" } }));
    expect(getServerAttentionSnapshot(storeOpen).unread).toBe(1);
    connOpen.emitEvent("commodore", JSON.stringify({ op: "removed", commodoreId: "comm-gone" }));
    expect(getServerAttentionSnapshot(storeOpen).unread).toBe(0);

    // Legacy 404 server pins rosterStatus = "unsupported" and does not retry
    const stopLegacy = startServerAttention(storeLegacy, { isActive: () => false });
    await vi.waitFor(() => expect(getServerAttentionSnapshot(storeLegacy).rosterStatus).toBe("unsupported"));
    expect(connLegacy.requests.filter((r) => r.path === CONSOLE_ROSTER_PATH)).toHaveLength(1);

    stopClosed();
    stopOpen();
    stopLegacy();
    storeClosed.dispose();
    storeOpen.dispose();
    storeLegacy.dispose();
    storage.dispose();
  });

  it("core:attention dispatches leading-edge console-roster refresh immediately on SSE run events while coalescing bursts within 500ms", async () => {
    vi.useFakeTimers();
    const storage = createScreenStorage({ backend: null });
    let currentRun: "quiet" | "working" = "quiet";
    const conn = createFakeServerConnection({
      id: "srv-throttle",
      kind: "remote",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === CONSOLE_ROSTER_PATH) {
          return new Response(JSON.stringify({
            v: 1,
            more: 0,
            sections: [],
            commodores: [{ id: "comm-1", name: "Remote Alpha", look: null, run: currentRun }],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const store = createServerStore({ connection: conn, screenStorage: storage });
    const rosterCount = () => conn.requests.filter((r) => r.path === CONSOLE_ROSTER_PATH).length;

    try {
      const stop = startServerAttention(store, { isActive: () => false });
      await vi.advanceTimersByTimeAsync(0);
      expect(rosterCount()).toBe(1);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("quiet");

      // After 500ms quiet period, a commodore run SSE event triggers an immediate (0ms) leading-edge refresh.
      await vi.advanceTimersByTimeAsync(500);
      currentRun = "working";
      conn.emitEvent("commodore", JSON.stringify({ op: "run", commodoreId: "comm-1", run: { phase: "running" } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(rosterCount()).toBe(2);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("working");
      expect(getServerAttentionSnapshot(store).working).toBe(1);

      // Burst of 5 SSE events within the 500ms cooldown must NOT issue extra immediate GETs.
      currentRun = "quiet";
      for (const offsetMs of [50, 50, 50, 50, 50]) {
        await vi.advanceTimersByTimeAsync(offsetMs);
        conn.emitEvent("objective:changed", JSON.stringify({ objectiveRecord: { id: "obj-1" } }));
      }
      expect(rosterCount()).toBe(2);

      // At 500ms from the leading trigger, strictly 1 trailing GET coalesces the burst and lands the final state.
      await vi.advanceTimersByTimeAsync(250);
      expect(rosterCount()).toBe(3);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("quiet");
      expect(getServerAttentionSnapshot(store).working).toBe(0);

      // Another quiet 500ms later, turn start fires immediately (0ms) again.
      await vi.advanceTimersByTimeAsync(500);
      currentRun = "working";
      conn.emitEvent("commodore", JSON.stringify({ op: "run", commodoreId: "comm-1", run: { phase: "running" } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(rosterCount()).toBe(4);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("working");

      stop();
    } finally {
      store.dispose();
      storage.dispose();
      vi.useRealTimers();
    }
  });
});
