// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";

const worldRuntimeTracker = vi.hoisted(() => ({
  created: 0,
  disposed: 0,
  live: 0,
  peakLive: 0,
  /** The runtime only gives its WebGL context back when its canvas has already left the document. */
  detachedOnDispose: 0,
}));

vi.mock("../features/the-world/client/engine/world-runtime.js", () => ({
  createWorldRuntime(config: {
    readonly canvas: HTMLCanvasElement;
    readonly onBootProgress?: ((progress: { readonly stage: "ready"; readonly progress: number }) => void) | undefined;
  }) {
    worldRuntimeTracker.created += 1;
    worldRuntimeTracker.live += 1;
    worldRuntimeTracker.peakLive = Math.max(worldRuntimeTracker.peakLive, worldRuntimeTracker.live);
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) config.onBootProgress?.({ stage: "ready", progress: 1 });
    });
    const handle = new Proxy(
      {
        dispose() {
          if (disposed) return;
          disposed = true;
          worldRuntimeTracker.disposed += 1;
          worldRuntimeTracker.live -= 1;
          if (!config.canvas.isConnected) worldRuntimeTracker.detachedOnDispose += 1;
        },
        getRenderStats: () => ({ fps: 60, draws: 0, triangles: 0 }),
        getPlayerPosition: () => ({ x: 0, z: 0 }),
        captureSnapshot: () => null,
        getDistrictScreenPosition: () => null,
        pickDistrictAt: () => null,
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop as keyof typeof target];
          return () => undefined;
        },
      },
    );
    return handle;
  },
}));

import { ensureServerSseConnected, resetConsoleChannelsForTest } from "../core/client/src/integration/objective-records-sse.js";
import type { GlobalSettingsState } from "../core/client/src/integration/types.js";
import { bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots, createFakeServerConnection, type BoundTestStorage } from "../core/client/src/runtime/fake-slots.js";
import { bindFleet, bindFleetForTest } from "../core/client/src/runtime/fleet.js";
import { ScreenRuntimeProvider } from "../core/client/src/runtime/screen-context.js";
import { createServerStore, createServerStoreRegistry } from "../core/client/src/runtime/server-store.js";
import { replaceCommodoreList } from "../features/commodore/client/commodore-list.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";
import type { TheWorldBootstrapDeps } from "../features/the-world/client/deps.js";
import { createTheWorldClient } from "../features/the-world/client/index.js";
import { enterTheWorld, exitTheWorld, getWorldStoreSnapshot, resetWorldProgressData, setAuroraEnabled, setGraphicsQuality, setSoundMuted, setVillageBiome, setWeatherMode, useWorldStore } from "../features/the-world/client/world-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeGlobalSettings(overrides: Partial<GlobalSettingsState> = {}): GlobalSettingsState {
  return {
    consolePortMode: "dynamic",
    consoleStaticPort: null,
    seenFeatureTours: [],
    theme: "dark",
    lightMotion: false,
    avatarFuzz: 1.05,
    sidebarCommanderAvatar: true,
    sidebarHideCommanders: false,
    commodoreChatWidth: "full",
    lowerUnfocusedFrameRate: true,
    taskforceBubbleColor: false,
    shortcuts: {},
    fonts: DEFAULT_FONTS,
    uiFont: { source: "builtin", id: "manrope", size: 14 },
    language: "auto",
    experiments: DEFAULT_EXPERIMENT_SETTINGS,
    archiveRetentionDays: null,
    ...overrides,
  };
}

describe("The World of a fleet", () => {
  let testStorage: BoundTestStorage | null = null;
  const cleanups: (() => void)[] = [];

  beforeEach(() => { testStorage = bindTestStorage(); });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    resetConsoleChannelsForTest();
    testStorage?.unbind();
    testStorage = null;
    document.body.replaceChildren();
  });

  function mountProbe<T>(read: () => T): { readonly current: () => T } {
    let latest!: T;
    function Probe(): null {
      latest = read();
      return null;
    }
    const host = document.body.appendChild(document.createElement("div"));
    const root: Root = createRoot(host);
    act(() => { root.render(createElement(Probe)); });
    cleanups.push(() => { act(() => root.unmount()); });
    return { current: () => latest };
  }

  it("moves what was kept on this computer to the machine once, never lets a late read or an older write win, and clears it everywhere only when the person resets it", async () => {
    const today = (() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    })();
    const worldPosts: Array<Record<string, unknown>> = [];
    const commodorePosts: Array<Record<string, unknown>> = [];
    const deferredLateGet = createDeferred<Response>();
    let deferredAuroraPost: ReturnType<typeof createDeferred<Response>> | null = null;
    let deferredBiomePost: ReturnType<typeof createDeferred<Response>> | null = null;
    let getCount = 0;
    let failFirstMigration = true;

    let serverWorldState: Record<string, unknown> = {
      version: 1,
      weatherMode: "snow",
      auroraEnabled: true,
      unlockedStamps: [],
      caughtFishCounts: {},
      releasedFishIds: [],
      operationFlag: null,
      pinnedDestinations: [],
      mailboxReadKeys: [],
      focusDailySessions: null,
      updatedAt: 100,
    };
    const serverPersistedFields = new Set<string>(["weatherMode"]);

    const conn = createFakeServerConnection({
      id: "srv-world-p2",
      kind: "home",
      status: "open",
      onRequest: async (path, init) => {
        if (path === "/api/v1/the-world/state" && (!init?.method || init.method === "GET")) {
          getCount += 1;
          if (getCount === 1) return deferredLateGet.promise;
          return Response.json({
            state: serverWorldState,
            persisted: serverPersistedFields.size > 0,
            persistedFields: [...serverPersistedFields],
            updatedAt: serverWorldState.updatedAt,
          });
        }
        if (path === "/api/v1/the-world/state" && init?.method === "POST") {
          const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          worldPosts.push(body);
          const isIfUnset = body.ifUnset === true;
          if (isIfUnset && failFirstMigration) {
            failFirstMigration = false;
            return new Response(JSON.stringify({ error: "transient_failure" }), { status: 500 });
          }
          if (!isIfUnset && body.auroraEnabled === false && deferredAuroraPost) {
            const p = deferredAuroraPost;
            deferredAuroraPost = null;
            return p.promise;
          }
          for (const [k, v] of Object.entries(body)) {
            if (k === "ifUnset" || v === undefined) continue;
            if (isIfUnset && serverPersistedFields.has(k)) continue;
            serverWorldState = { ...serverWorldState, [k]: v, updatedAt: Number(serverWorldState.updatedAt) + 1 };
            serverPersistedFields.add(k);
          }
          return Response.json({
            state: serverWorldState,
            persisted: serverPersistedFields.size > 0,
            persistedFields: [...serverPersistedFields],
            updatedAt: serverWorldState.updatedAt,
          });
        }
        if (path === "/api/v1/commodore/world" && init?.method === "POST") {
          const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          commodorePosts.push(body);
          if (body.ifUnset !== true && body.villageBiome === "autumn" && deferredBiomePost) {
            const p = deferredBiomePost;
            deferredBiomePost = null;
            return p.promise;
          }
          const world: Record<string, unknown> = {};
          for (const field of ["giftHat", "villageBiome", "villageLandmark", "villageEmblem", "districtStyle", "districtNote"]) {
            if (field in body) {
              world[field] = body[field] === null && (field === "districtStyle" || field === "districtNote") ? {} : body[field];
            }
          }
          return Response.json({
            commodoreId: body.commodoreId,
            theaterIds: ["th-1"],
            state: { description: { text: "", rev: 0, updatedAt: 1 }, world },
            boardReady: true,
            enabled: true,
            defaults: {},
            active: true,
            run: { phase: "idle", totals: { session: 0, costUsd: 0, actions: 0 } },
            asks: { open: 0, objectives: {} },
            changed: true,
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    cleanups.push(() => store.dispose());

    // Seed legacy keys BEFORE mounting world-store (including device auroraEnabled & server.storage keys)
    testStorage!.storage.device.set("fleet.theWorld.weatherMode.v2", "rain");
    testStorage!.storage.device.set("fleet.theWorld.auroraEnabled.v1", "0");
    store.storage.set("fleet.theWorld.unlockedStamps.v1", JSON.stringify(["first_dive"]));
    store.storage.set("fleet.theWorld.caughtFishCounts.v1", JSON.stringify({ golden_koi: 2 }));
    store.storage.set("fleet.theWorld.releasedFishIds.v1", JSON.stringify(["golden_koi"]));
    store.storage.set("fleet.theWorld.pinnedDestinations.v1", JSON.stringify(["village:comm-1"]));
    store.storage.set("fleet.theWorld.mailboxReadKeys.v1", JSON.stringify(["mail-1"]));
    store.storage.set("fleet.theWorld.focusDailySessions.v1", JSON.stringify({ date: today, count: 3 }));
    store.storage.set("fleet.theWorld.operationFlag.v1", JSON.stringify({
      id: "flag-1",
      villageId: "village:comm-1",
      commodoreId: "comm-1",
      commodoreName: "Alpha",
      label: "Flag Alpha",
      directive: "Hold line",
      x: 1,
      z: 2,
      createdAt: 500,
    }));
    store.storage.set("fleet.theWorld.villageBiomes.v1", JSON.stringify({ "comm-1": "sakura" }));
    store.storage.set("fleet.theWorld.villageLandmarks.v1", JSON.stringify({ "comm-1": "fountain" }));
    store.storage.set("fleet.theWorld.villageEmblems.v1", JSON.stringify({ "comm-1": "crown" }));
    store.storage.set("fleet.theWorld.districtStyles.v1", JSON.stringify({ "district:comm-1:th-1": 2 }));
    store.storage.set("fleet.theWorld.districtNotes.v1", JSON.stringify({ "district:comm-1:th-1": "Harbor memo" }));

    cleanups.push(bindFleetForTest(store));
    hydrateGlobalSettings(makeGlobalSettings({
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, theWorld: true },
    }), store);
    ensureServerSseConnected(store);

    const probe = mountProbe(() => useWorldStore());

    // Local weather mutation BEFORE initial GET resolves must not be clobbered by stale GET (monotonic seq guard)
    act(() => {
      setWeatherMode("sakura");
      setSoundMuted(true);
      setGraphicsQuality("eco");
    });
    expect(probe.current().weatherMode).toBe("sakura");

    // Resolve initial GET: weatherMode already persisted on server ("snow"), but local seq was bumped so "sakura" stays;
    // unpersisted 7 fields migrate once with ifUnset: true and legacy keys are cleared!
    deferredLateGet.resolve(Response.json({
      state: { ...serverWorldState, weatherMode: "snow" },
      persisted: true,
      persistedFields: ["weatherMode"],
      updatedAt: 100,
    }));

    // First migration POST returns transient 500 -> attempt markers clear so retry on settings/reconnect succeeds
    await vi.waitFor(() => {
      expect(worldPosts.filter((p) => p.ifUnset === true)).toHaveLength(1);
    });
    expect(store.storage.get("fleet.theWorld.unlockedStamps.v1")).not.toBeNull();
    act(() => {
      hydrateGlobalSettings(makeGlobalSettings({
        experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, theWorld: true },
      }), store);
    });

    await vi.waitFor(() => {
      const migrationPosts = worldPosts.filter((p) => p.ifUnset === true);
      expect(migrationPosts).toHaveLength(2);
      const migrationPost = migrationPosts[1];
      expect(migrationPost?.weatherMode).toBeUndefined();
      expect(migrationPost?.auroraEnabled).toBe(false);
      expect(migrationPost?.unlockedStamps).toEqual(["first_dive"]);
      expect(migrationPost?.caughtFishCounts).toEqual({ golden_koi: 2 });
      expect(migrationPost?.releasedFishIds).toEqual(["golden_koi"]);
      expect(migrationPost?.pinnedDestinations).toEqual(["village:comm-1"]);
      expect(migrationPost?.mailboxReadKeys).toEqual(["mail-1"]);
      expect(migrationPost?.focusDailySessions).toEqual({ date: today, count: 3 });
      expect((migrationPost?.operationFlag as { label?: string } | undefined)?.label).toBe("Flag Alpha");
      expect(store.storage.get("fleet.theWorld.unlockedStamps.v1")).toBeNull();
    });

    // Local mutation survived late GET, and legacy keys were cleared
    expect(probe.current().weatherMode).toBe("sakura");
    expect(probe.current().auroraEnabled).toBe(false);
    expect(probe.current().focusTodaySessions).toBe(3);
    expect(testStorage!.storage.device.get("fleet.theWorld.auroraEnabled.v1")).toBeNull();
    expect(store.storage.get("fleet.theWorld.unlockedStamps.v1")).toBeNull();

    // Populate commodore list -> triggers 1-time ifUnset migration for all 5 village fields
    act(() => {
      replaceCommodoreList([{
        commodoreId: "comm-1",
        label: "Alpha",
        theaters: [{ theaterId: "th-1", label: "Repo", status: "available" }],
        active: true,
        run: { phase: "idle", totals: { session: 1, costUsd: 0, actions: 0 } },
      }], store);
    });

    await vi.waitFor(() => {
      const mig = commodorePosts.find((p) => p.commodoreId === "comm-1" && p.ifUnset === true);
      expect(mig).toMatchObject({
        commodoreId: "comm-1",
        villageBiome: "sakura",
        villageLandmark: "fountain",
        villageEmblem: "crown",
        districtStyle: { "th-1": 2 },
        districtNote: { "th-1": "Harbor memo" },
        ifUnset: true,
      });
      expect(store.storage.get("fleet.theWorld.villageBiomes.v1")).toBeNull();
      expect(store.storage.get("fleet.theWorld.districtNotes.v1")).toBeNull();
    });

    // Live SSE from another tab updates both the-world state and commodore village state immediately
    act(() => {
      conn.emitEvent("the-world", JSON.stringify({
        op: "state",
        state: {
          ...serverWorldState,
          auroraEnabled: true,
          unlockedStamps: ["first_dive", "photo_snap"],
        },
        persisted: true,
        persistedFields: ["weatherMode", "auroraEnabled", "unlockedStamps"],
        updatedAt: 999,
      }));
      conn.emitEvent("commodore", JSON.stringify({
        op: "state",
        commodoreId: "comm-1",
        theaterIds: ["th-1"],
        change: "world",
        state: {
          description: { text: "", rev: 0, updatedAt: 1 },
          world: {
            villageBiome: "citadel",
            districtNote: { "th-1": "Synced memo" },
          },
        },
      }));
    });
    expect(probe.current().auroraEnabled).toBe(true);
    expect(probe.current().unlockedStamps).toEqual(["first_dive", "photo_snap"]);
    expect(probe.current().villageBiomes["comm-1"]).toBe("citadel");
    expect(probe.current().districtNotes["district:comm-1:th-1"]).toBe("Synced memo");

    // Pending write + newer concurrent SSE from another client must reconcile once the older POST finishes
    const auroraDeferred = createDeferred<Response>();
    const biomeDeferred = createDeferred<Response>();
    deferredAuroraPost = auroraDeferred;
    deferredBiomePost = biomeDeferred;
    act(() => {
      setAuroraEnabled(false);
      setVillageBiome("comm-1", "autumn");
    });
    expect(probe.current().auroraEnabled).toBe(false);
    expect(probe.current().villageBiomes["comm-1"]).toBe("autumn");
    act(() => {
      conn.emitEvent("the-world", JSON.stringify({
        op: "state",
        state: { ...serverWorldState, auroraEnabled: true },
        persisted: true,
        persistedFields: [...serverPersistedFields, "auroraEnabled"],
        updatedAt: 1001,
      }));
      conn.emitEvent("commodore", JSON.stringify({
        op: "state",
        commodoreId: "comm-1",
        theaterIds: ["th-1"],
        change: "world",
        state: {
          description: { text: "", rev: 0, updatedAt: 1 },
          world: { villageBiome: "snow" },
        },
      }));
    });
    // Still shows optimistic local state while POSTs are in-flight, then reconciles to newer SSE once POSTs settle
    auroraDeferred.resolve(Response.json({
      state: { ...serverWorldState, auroraEnabled: false },
      persisted: true,
      persistedFields: [...serverPersistedFields, "auroraEnabled"],
      updatedAt: 1000,
    }));
    biomeDeferred.resolve(Response.json({
      commodoreId: "comm-1",
      theaterIds: ["th-1"],
      state: { description: { text: "", rev: 0, updatedAt: 1 }, world: { villageBiome: "autumn" } },
      boardReady: true,
      enabled: true,
      defaults: {},
      active: true,
      run: { phase: "idle", totals: { session: 0, costUsd: 0, actions: 0 } },
      asks: { open: 0, objectives: {} },
      changed: true,
    }));
    await vi.waitFor(() => {
      expect(probe.current().auroraEnabled).toBe(true);
      expect(probe.current().villageBiomes["comm-1"]).toBe("snow");
    });

    // resetWorldProgressData syncs resets to both endpoints while keeping the 7 device prefs
    const worldPostsBeforeReset = worldPosts.length;
    const commodorePostsBeforeReset = commodorePosts.length;
    act(() => {
      resetWorldProgressData();
    });
    await vi.waitFor(() => {
      expect(worldPosts.length).toBeGreaterThanOrEqual(worldPostsBeforeReset + 2);
      expect(commodorePosts.length).toBeGreaterThan(commodorePostsBeforeReset);
    });
    const resetWorldPosts = worldPosts.slice(worldPostsBeforeReset);
    expect(resetWorldPosts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          unlockedStamps: [],
          caughtFishCounts: {},
          releasedFishIds: [],
          operationFlag: null,
          pinnedDestinations: [],
          mailboxReadKeys: [],
          focusDailySessions: null,
        }),
        { clearActivityState: true },
      ]),
    );
    expect(commodorePosts[commodorePosts.length - 1]).toMatchObject({
      commodoreId: "comm-1",
      giftHat: null,
      villageBiome: null,
      villageLandmark: null,
      villageEmblem: null,
      districtStyle: null,
      districtNote: null,
    });
    // Device prefs preserved across progress reset
    expect(probe.current().soundMuted).toBe(true);
    expect(probe.current().graphicsQuality).toBe("eco");
  });

  it("takes the scene down with its canvas when the person closes it or goes to another fleet, and keeps each fleet's own things", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    cleanups.push(() => vi.unstubAllGlobals());
    const connections = (["home", "studio"] as const).map((id) => createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", accessPath: id === "home" ? "loopback" : "remote", onRequest: () => new Response(null, { status: 404 }),
    }));
    const fake = createFakeScreenSlots({ connections });
    fake.popups.root.set(document.body.appendChild(document.createElement("div")));
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: testStorage!.storage });
    cleanups.push(() => servers.disposeAll(), bindScreenSlotsForTest(fake.slots), bindFleet(servers));
    const emptyCommodores: readonly never[] = [];
    const emptyClusters: readonly never[] = [];
    const emptyRecords: readonly never[] = [];
    const emptyMetrics = {};
    const emptyChatFeed: readonly never[] = [];
    const emptyQuestBoard = {
      asks: [],
      pendingApprovalsCount: 0,
      pendingApprovals: [],
      reviewMissions: [],
      activeMissions: [],
      completedMissions: [],
      totalUrgentCount: 0,
    };

    const deps: TheWorldBootstrapDeps = {
      isEnabled: () => true,
      subscribeEnabled: () => () => undefined,
      commodore: {
        language: () => "en",
        read: () => ({ view: null, entries: [], hasMore: false, transcriptLoaded: true, transcriptError: null, clearedThrough: 0, clearedAt: null, live: [] }),
        subscribe: () => () => undefined,
        readEnabled: () => true,
        readBoard: () => ({ active: false, stalled: [], enabled: true, peek: false }),
        openAsks: () => [],
        ownerAlias: () => null,
      } as unknown as TheWorldBootstrapDeps["commodore"],
      readCommodores: () => emptyCommodores,
      subscribeCommodores: () => () => undefined,
      clusters: { get: () => emptyClusters, subscribe: () => () => undefined } as unknown as TheWorldBootstrapDeps["clusters"],
      readObjectiveRecords: () => emptyRecords,
      subscribeObjectiveRecords: () => () => undefined,
      getViewedCommodoreId: () => null,
      getActiveObjectiveId: () => null,
      isReducedMotion: () => true,
      isLowerUnfocusedFrameRate: () => true,
      getAvatarFuzz: () => 1,
      openCommodoreInConsole: () => undefined,
      openObjectiveInConsole: () => undefined,
      sendMessageToCommodore: async () => ({ ok: true }),
      sendMessageToObjective: async () => ({ ok: true }),
      loadBridge: async () => ({
        ensureCommodoreTranscript: () => undefined,
        ensureObjectiveTimeline: () => undefined,
        readTheaterMetrics: () => emptyMetrics,
        subscribeTheaterMetrics: () => () => undefined,
        isTheaterMetricsLoading: () => false,
        ensureTheaterMetrics: async () => undefined,
        renderChatMarkdown: () => null,
        useWorldChatFeed: () => emptyChatFeed,
        useWorldQuestBoard: () => emptyQuestBoard,
        openCreateCommodore: () => undefined,
        openApprovals: () => undefined,
        renderActorConversation: () => null,
        renderCommodoreAsks: () => null,
      }),
    };

    const place = (id: string) => getWorldStoreSnapshot(servers.get(id));
    const go = (id: string) => { act(() => { servers.openFleet(id); }); };
    go("home");
    act(() => { setVillageBiome("comm-home", "sakura"); enterTheWorld({ reducedMotion: true }); });
    go("studio");
    act(() => { setVillageBiome("comm-studio", "snow"); enterTheWorld({ reducedMotion: true }); });
    go("home");

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    cleanups.push(() => { act(() => root.unmount()); });
    const { Layer } = createTheWorldClient(deps);
    act(() => {
      root.render(
        <ScreenRuntimeProvider value={{ slots: fake.slots, storage: testStorage!.storage, servers }}>
          <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}><Layer /></PopupLayerProvider>
        </ScreenRuntimeProvider>,
      );
    });
    await vi.waitFor(() => expect(worldRuntimeTracker.live).toBe(1), { timeout: 30_000 });

    for (const [index, id] of ["studio", "home", "studio"].entries()) {
      go(id);
      expect(worldRuntimeTracker).toMatchObject({ live: 1, peakLive: 1, disposed: index + 1, detachedOnDispose: index + 1 });
      expect(host.querySelectorAll("canvas")).toHaveLength(1);
    }
    act(() => { exitTheWorld({ reducedMotion: true }); });
    await vi.waitFor(() => expect(place("studio").lifecycle).toBe("closed"), { timeout: 5_000 });
    expect(worldRuntimeTracker.live).toBe(0);
    expect(worldRuntimeTracker.detachedOnDispose).toBe(worldRuntimeTracker.disposed);
    expect(host.querySelectorAll("canvas")).toHaveLength(0);
    expect(place("home").villageBiomes).toEqual({ "comm-home": "sakura" });
    expect(place("studio").villageBiomes).toEqual({ "comm-studio": "snow" });
  }, 60_000);
});
