// @vitest-environment jsdom
import { adoptSidebar, useSidebarOrder } from "../features/workbench/client/sidebar/sidebar-state.js";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import type { GlobalPluginsView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreStateView } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { TaskforceLedgerEntry, TaskforceState, TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";

const worldRuntimeTracker = vi.hoisted(() => ({
  created: 0,
  disposed: 0,
  live: 0,
  peakLive: 0,
  detachedOnDispose: 0,
  connectedOnDispose: 0,
  reset() {
    this.created = 0;
    this.disposed = 0;
    this.live = 0;
    this.peakLive = 0;
    this.detachedOnDispose = 0;
    this.connectedOnDispose = 0;
  },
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
          if (!config.canvas.isConnected) {
            worldRuntimeTracker.detachedOnDispose += 1;
            config.canvas.width = 0;
            config.canvas.height = 0;
          } else {
            worldRuntimeTracker.connectedOnDispose += 1;
          }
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

import { getShortcutOverrides } from "../core/client/src/integration/shortcut-bindings.js";
import { ensureServerSseConnected, subscribeLiveConsoleChannel, subscribeLiveConsoleReconnect } from "../core/client/src/integration/objective-records-sse.js";
import { getState as getConsoleState, notifyConsoleStoreActiveServerChanged } from "../core/client/src/integration/store.js";
import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { ScreenRuntimeProvider } from "../core/client/src/runtime/screen-context.js";
import {
  bindActiveServerController,
  createActiveServerController,
  requestServer,
} from "../core/client/src/runtime/server-bucket.js";
import { createServerStore, createServerStoreRegistry, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../core/client/src/runtime/store-classification.js";
import {
  getBrowserEngineSnapshot,
  publishBrowserPluginAttach,
  refreshBrowserEngine,
  useBrowserPluginAttach,
  watchBrowserEngine,
} from "../features/browser/client/browser-engine.js";
import {
  loadSuggestionSettings,
  saveSuggestionSettings,
  useSuggestionSettings,
} from "../features/browser/client/suggestion-settings.js";
import {
  attachToCommodoreComposer,
  CommodoreComposer,
  fillCommodoreComposerDraft,
} from "../features/commodore/client/commodore-inbox-section.js";
import {
  commodoreListLoaded,
  readCommodoreList,
  readZoneCommodore,
  replaceCommodoreList,
  setZoneCommodore,
  useCommodoreList,
} from "../features/commodore/client/commodore-list.js";
import { getT as getCommodoreT } from "../features/commodore/client/i18n/index.js";
import { publishCommodoreLifecycle, wasCommodoreRemoved } from "../features/commodore/client/commodore-delete-events.js";
import {
  readCommodoreMapMode,
  readCommodoreMapSelection,
  requestCommodoreMapEdit,
  setCommodoreMapMode,
  setCommodoreMapSelection,
  useCommodoreMapEditRequest,
  useCommodoreMapMode,
  useCommodoreMapSelection,
} from "../features/commodore/client/commodore-map/map-mode.js";
import {
  commodoreBoardOf,
  installCommodoreState,
  loadCommodore,
  loadCommodoreMemory,
  loadTranscript,
  openAsks,
  readCommodore,
  readCommodoreMemory,
  saveCommodoreDescription,
  useCommodore,
} from "../features/commodore/client/commodore-state.js";
import {
  installGlobalPlugins,
  loadGlobalPlugins,
  setGlobalPlugin,
  useGlobalPlugins,
} from "../features/commodore/client/global-plugins.js";
import {
  installTaskforces,
  loadTaskforce,
  mutateTaskforce,
  readTaskforce,
  readTaskforces,
  useTaskforce,
  useTaskforces,
} from "../features/commodore/client/taskforce/state.js";
import { useMobileTaskforces } from "../features/commodore/client/taskforce/mobile-taskforces.js";
import type { CommodoreClientDeps } from "../features/commodore/client/deps.js";
import {
  ComputerScreenShareProvider,
  useAllObjectiveUseRequests,
  useObjectiveUse,
} from "../features/computer-use/client/computer-screen-share.js";
import { rememberSeen } from "../features/onboarding/client/seen-store.js";
import {
  getDisplaySettingsOwnerServer,
  getDisplaySettingsStoreState,
  getGlobalSettingsStoreState,
  hydrateGlobalSettings,
  isSavingGlobalSettingsField,
  setGlobalSettingsField,
  subscribe as subscribeGlobalSettings,
  useDeviceDisplaySettingsStore,
  useGlobalSettingsStore,
} from "../features/settings/client/global-settings-store.js";
import { createTheWorldClient } from "../features/the-world/client/index.js";
import type { TheWorldBootstrapDeps } from "../features/the-world/client/deps.js";
import type { WorldActorConversationState } from "../features/the-world/shared/world-types.js";
import {
  enterTheWorld,
  exitTheWorld,
  getWorldStoreSnapshot,
  markMailboxRead,
  recordFishCatch,
  recordFocusSessionComplete,
  registerWorldAdmiralHandoffBridge,
  resetWorldProgressData,
  setAdmiralStyle,
  setAmbientChatCollapsed,
  setAuroraEnabled,
  setBgmEnabled,
  setCommodoreGift,
  setDistrictNote,
  setDistrictStyleVariant,
  setGraphicsQuality,
  setMinimapCollapsed,
  setOperationFlag,
  setSoundMuted,
  setVillageBiome,
  setVillageEmblem,
  setVillageLandmark,
  setWeatherMode,
  setWorldAdmiralHandoffHidden,
  setWorldDisplayContrast,
  setWorldDisplayScale,
  togglePinnedDestination,
  unlockStamp,
  useAmbientChatCollapsed,
  useOperationFlag,
  useVillageBiomes,
  useWorldStore,
} from "../features/the-world/client/world-store.js";
import type { GlobalSettingsState } from "../core/client/src/integration/types.js";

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

describe("feature-b (다) store multi-server isolation", () => {
  let testStorage: BoundTestStorage | null = null;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    testStorage = bindTestStorage();
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
    act(() => {
      bindActiveServerForTest(null);
      resetUnmigratedStoresForConnectionSwitch();
    });
    vi.useRealTimers();
    testStorage?.unbind();
    testStorage = null;
    document.body.replaceChildren();
  });

  function mountProbe<T>(read: () => T): { readonly current: () => T; readonly unmount: () => void } {
    let latest!: T;
    function Probe(): null {
      latest = read();
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    act(() => {
      root.render(createElement(Probe));
    });
    const unmount = () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    };
    cleanups.push(unmount);
    return { current: () => latest, unmount };
  }

  function makeServer(
    id: string,
    onRequest: (path: string, init?: RequestInit) => Response | Promise<Response>,
  ): ServerStore {
    const conn = createFakeServerConnection({ id, kind: id === "srv-a" ? "home" : "remote", status: "open", onRequest });
    const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    cleanups.push(() => store.dispose());
    return store;
  }

  function switchTo(store: ServerStore): void {
    bindActiveServerForTest(store);
    resetUnmigratedStoresForConnectionSwitch();
    notifyConsoleStoreActiveServerChanged();
  }

  it("resets browser-engine state and pluginAttach on A -> B switch, drops late A responses, and reloads cleanly on B -> A", async () => {
    let alphaCalls = 0;
    const deferredAlpha = createDeferred<Response>();
    const storeA = makeServer("srv-a", (path) => {
      if (path === "/api/v1/browser") {
        alphaCalls += 1;
        if (alphaCalls === 2) return deferredAlpha.promise;
        return Response.json({
          available: true,
          surfaceMode: "native",
          executionHost: { managed: true, connected: true, status: "connected", hostLabel: "AlphaHost", platform: "darwin", accessPath: "loopback" },
        });
      }
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path) => {
      if (path === "/api/v1/browser") {
        return Response.json({
          available: false,
          surfaceMode: "viewer",
          executionHost: { managed: false, connected: false, status: "unmanaged", hostLabel: "BetaHost", platform: null, accessPath: null },
        });
      }
      return new Response(null, { status: 404 });
    });

    const attachProbe = mountProbe(() => useBrowserPluginAttach());

    // Load A + publish A's pluginAttach handle
    bindActiveServerForTest(storeA);
    const attachA = vi.fn();
    act(() => {
      publishBrowserPluginAttach(attachA);
    });
    expect(attachProbe.current()).toBe(attachA);

    refreshBrowserEngine();
    await vi.waitFor(() => expect(getBrowserEngineSnapshot()?.executionHost.hostLabel).toBe("AlphaHost"));

    // Start a second in-flight refresh on A before switching to B
    refreshBrowserEngine();
    await vi.waitFor(() => expect(alphaCalls).toBe(2));

    // Switch A -> B: synchronously cleared, A never leaks to B
    act(() => {
      switchTo(storeB);
    });
    expect(getBrowserEngineSnapshot()).toBeNull();
    expect(attachProbe.current()).toBeNull();

    // Late A response resolves after switch: ignored on B
    deferredAlpha.resolve(Response.json({
      available: true,
      surfaceMode: "native",
      executionHost: { managed: true, connected: true, status: "connected", hostLabel: "StaleAlpha", platform: "darwin", accessPath: "loopback" },
    }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(getBrowserEngineSnapshot()).toBeNull();

    // B loads its own state
    refreshBrowserEngine();
    await vi.waitFor(() => expect(getBrowserEngineSnapshot()?.executionHost.hostLabel).toBe("BetaHost"));
    expect(getBrowserEngineSnapshot()?.available).toBe(false);

    // Switch B -> A: synchronously cleared, then reloads A's state
    act(() => {
      switchTo(storeA);
    });
    expect(getBrowserEngineSnapshot()).toBeNull();
    refreshBrowserEngine();
    await vi.waitFor(() => expect(getBrowserEngineSnapshot()?.executionHost.hostLabel).toBe("AlphaHost"));
  });

  it("resets suggestion-settings on A -> B switch, drops late A saves, and reloads cleanly on B -> A", async () => {
    const deferredSaveA = createDeferred<Response>();
    const deferredLoadB = createDeferred<Response>();
    const storeA = makeServer("srv-a", (path, init) => {
      if (path === "/api/v1/browser/suggestion-settings") {
        if (init?.method === "POST") return deferredSaveA.promise;
        return Response.json({ enabled: true, prompted: true });
      }
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path) => {
      if (path === "/api/v1/browser/suggestion-settings") {
        return deferredLoadB.promise;
      }
      return new Response(null, { status: 404 });
    });

    bindActiveServerForTest(storeA);
    const probe = mountProbe(() => useSuggestionSettings());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(probe.current().settings).toEqual({ enabled: true, prompted: true });

    // Start in-flight save on A
    let savePromise!: Promise<void>;
    act(() => {
      savePromise = saveSuggestionSettings(false);
    });
    expect(probe.current().saving).toBe(true);

    // Switch A -> B: synchronously clears settings & saving flag (while B's GET is still pending)
    act(() => {
      switchTo(storeB);
    });
    expect(probe.current()).toEqual({ settings: null, saving: false, failed: false });

    // Late A save resolves with prompted: true after switch: discarded, never leaks into B
    deferredSaveA.resolve(Response.json({ enabled: false, prompted: true }));
    await act(async () => { await savePromise; });
    expect(probe.current()).toEqual({ settings: null, saving: false, failed: false });

    // B's load resolves with B's own values
    await act(async () => {
      deferredLoadB.resolve(Response.json({ enabled: false, prompted: false }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(probe.current()).toEqual({ settings: { enabled: false, prompted: false }, saving: false, failed: false });

    // Switch B -> A: clears B synchronously, then loads A's fresh settings
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current()).toEqual({ settings: null, saving: false, failed: false });
    await act(async () => { await loadSuggestionSettings(); });
    expect(probe.current()).toEqual({ settings: { enabled: true, prompted: true }, saving: false, failed: false });
  });

  it("resets global-plugins on A -> B switch, drops late A mutations, and reloads cleanly on B -> A", async () => {
    const viewA: GlobalPluginsView = { plugins: ["alpha@market"], objectiveExcluded: [], admiralExcluded: [] };
    const viewB: GlobalPluginsView = { plugins: ["beta@market"], objectiveExcluded: [], admiralExcluded: [] };
    const deferredMutateA = createDeferred<Response>();

    const storeA = makeServer("srv-a", (path) => {
      if (path === "/api/v1/commodore/plugins/global/list") return Response.json(viewA);
      if (path === "/api/v1/commodore/plugins/global/set") return deferredMutateA.promise;
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path) => {
      if (path === "/api/v1/commodore/plugins/global/list") return Response.json(viewB);
      return new Response(null, { status: 404 });
    });

    const api = {
      fetch: (path: string, init?: RequestInit) => requestServer(path.startsWith("/api/v1") ? path : `/api/v1${path}`, init),
      subscribe: () => () => undefined,
      resync: () => undefined,
    };
    const noopEvents = { subscribe: () => () => undefined };
    const uninstallState = installCommodoreState({
      api,
      consoleEvents: noopEvents,
      experiments: { read: () => ({ commodore: true }), subscribe: () => () => undefined },
      consoleState: { getViewedCommodoreId: () => null, subscribe: () => () => undefined },
      rail: { open: () => undefined, close: () => undefined, subscribe: () => () => undefined },
      navigate: { openObjective: () => undefined },
      objectiveRecords: { list: () => [], subscribe: () => () => undefined },
      models: { read: () => null, subscribe: () => () => undefined },
      chat: {} as CommodoreClientDeps["chat"],
      composer: {} as CommodoreClientDeps["composer"],
    } as unknown as CommodoreClientDeps);
    cleanups.push(uninstallState);

    bindActiveServerForTest(storeA);
    const uninstallGlobal = installGlobalPlugins(noopEvents);
    cleanups.push(uninstallGlobal);

    const probe = mountProbe(() => useGlobalPlugins());
    await act(async () => { await loadGlobalPlugins(); });
    expect(probe.current().view?.plugins).toEqual(["alpha@market"]);

    // Start in-flight mutation on A
    const mutatePromise = setGlobalPlugin("late-alpha@market", true).catch(() => undefined);
    await Promise.resolve();

    // Switch A -> B: synchronously cleared
    act(() => {
      switchTo(storeB);
    });
    expect(probe.current()).toEqual({ view: null, error: null });

    // Late A mutation resolves after switch: discarded
    deferredMutateA.resolve(Response.json({ plugins: ["late-alpha@market"], objectiveExcluded: [], admiralExcluded: [] }));
    await act(async () => { await mutatePromise; });
    expect(probe.current()).toEqual({ view: null, error: null });

    // Load B's plugins
    await act(async () => { await loadGlobalPlugins(); });
    expect(probe.current().view?.plugins).toEqual(["beta@market"]);

    // Switch B -> A: synchronously cleared, then reloads A's plugins
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current()).toEqual({ view: null, error: null });
    await act(async () => { await loadGlobalPlugins(); });
    expect(probe.current().view?.plugins).toEqual(["alpha@market"]);
  });

  it("cancels pending seen-store retry loops on A -> B switch so A never writes into B", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let failAlpha = true;
    const alphaPuts: unknown[] = [];
    const betaPuts: unknown[] = [];

    const storeA = makeServer("srv-a", async (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as { seenFeatureTours?: string[] };
        alphaPuts.push(body);
        if (failAlpha) return new Response(JSON.stringify({ error: "busy" }), { status: 503 });
        return Response.json({ state: makeGlobalSettings({ seenFeatureTours: body.seenFeatureTours ?? [] }) });
      }
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", async (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as { seenFeatureTours?: string[] };
        betaPuts.push(body);
        return Response.json({ state: makeGlobalSettings({ seenFeatureTours: body.seenFeatureTours ?? [] }) });
      }
      return new Response(null, { status: 404 });
    });

    bindActiveServerForTest(storeA);
    hydrateGlobalSettings(makeGlobalSettings({ seenFeatureTours: [] }));
    testStorage!.storage.flush();
    expect(vi.getTimerCount()).toBe(0);

    // Start rememberSeen on A while PUT fails -> enters 500ms retry sleep
    rememberSeen(["alpha-tour"]);
    await vi.waitFor(() => {
      expect(alphaPuts).toHaveLength(1);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
    });

    // Switch A -> B: pending retry timer is cancelled immediately, B receives 0 writes from A
    switchTo(storeB);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(betaPuts).toHaveLength(0);

    // Return B -> A with A healthy: new rememberSeen writes cleanly to A
    failAlpha = false;
    switchTo(storeA);
    hydrateGlobalSettings(makeGlobalSettings({ seenFeatureTours: [] }));
    rememberSeen(["alpha-tour"]);
    await vi.waitFor(() => expect(alphaPuts).toHaveLength(2));
    expect(betaPuts).toHaveLength(0);
  });

  it("resets commodore map-mode, selection, and editRequest on A -> B and B -> A switches", () => {
    const storeA = makeServer("srv-a", () => new Response(null, { status: 404 }));
    const storeB = makeServer("srv-b", () => new Response(null, { status: 404 }));
    const probe = mountProbe(() => ({
      mode: useCommodoreMapMode("comm-shared"),
      selected: useCommodoreMapSelection("comm-shared"),
      edit: useCommodoreMapEditRequest("comm-shared"),
    }));

    bindActiveServerForTest(storeA);
    act(() => {
      setCommodoreMapMode("comm-shared", "map");
      setCommodoreMapSelection("comm-shared", "mem:person");
      requestCommodoreMapEdit("comm-shared", "desc");
    });
    expect(probe.current().mode).toBe("map");
    expect(probe.current().selected).toBe("desc");
    expect(probe.current().edit?.target).toBe("desc");

    // Switch A -> B: synchronously clears map state so B never sees A's mode/selection
    act(() => {
      switchTo(storeB);
    });
    expect(readCommodoreMapMode("comm-shared")).toBe("chat");
    expect(readCommodoreMapSelection("comm-shared")).toBeNull();
    expect(probe.current()).toEqual({ mode: "chat", selected: null, edit: null });

    // Set distinct map state on B, then switch B -> A: clears B cleanly
    act(() => {
      setCommodoreMapMode("comm-shared", "map");
      setCommodoreMapSelection("comm-shared", "mem:person");
    });
    expect(probe.current().mode).toBe("map");
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current()).toEqual({ mode: "chat", selected: null, edit: null });
  });

  it("retains commodore:drafts text and attachments per server across A -> B -> A without cross-leaking", async () => {
    const storeA = makeServer("srv-a", () => new Response(null, { status: 404 }));
    const storeB = makeServer("srv-b", () => new Response(null, { status: 404 }));
    let uploadSeq = 0;
    const attachmentPort = {
      upload: vi.fn(async (file: File) => ({
        id: `att-${++uploadSeq}`,
        name: file.name,
        mimeType: file.type || "image/png",
        size: file.size,
      })),
      discard: vi.fn(async () => undefined),
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    const renderComposer = () => {
      act(() => {
        root.render(createElement(CommodoreComposer, {
          t: getCommodoreT("en"),
          theaterId: "theater-shared",
          active: true,
          attachmentPort,
          onFail: vi.fn(),
          onClear: vi.fn(),
        }));
      });
    };

    // Populate draft text + inbox attachment on Server A
    bindActiveServerForTest(storeA);
    renderComposer();
    await act(async () => {
      fillCommodoreComposerDraft("theater-shared", "Alpha unsent draft");
      attachToCommodoreComposer("theater-shared", [new File(["aaa"], "alpha.png", { type: "image/png" })]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector<HTMLElement>('[role="textbox"]')?.textContent).toBe("Alpha unsent draft");
    expect(host.innerHTML).toContain("alpha.png");

    // Switch A -> B: B sees clean empty draft and zero A attachments
    bindActiveServerForTest(storeB);
    renderComposer();
    expect(host.querySelector<HTMLElement>('[role="textbox"]')?.textContent).toBe("");
    expect(host.innerHTML).not.toContain("alpha.png");

    // Populate distinct draft + attachment on Server B
    await act(async () => {
      fillCommodoreComposerDraft("theater-shared", "Beta unsent draft");
      attachToCommodoreComposer("theater-shared", [new File(["bbb"], "beta.png", { type: "image/png" })]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector<HTMLElement>('[role="textbox"]')?.textContent).toBe("Beta unsent draft");
    expect(host.innerHTML).toContain("beta.png");

    // Switch B -> A: Server A's original draft and attachment are preserved verbatim
    bindActiveServerForTest(storeA);
    renderComposer();
    expect(host.querySelector<HTMLElement>('[role="textbox"]')?.textContent).toBe("Alpha unsent draft");
    expect(host.innerHTML).toContain("alpha.png");
    expect(host.innerHTML).not.toContain("beta.png");

    // Preserve-existing quote appends after the unsent draft without overwriting it
    await act(async () => {
      fillCommodoreComposerDraft("theater-shared", "[Quote] Memory summary\n", { preserveExisting: true });
      await Promise.resolve();
    });
    const combined = host.querySelector<HTMLElement>('[role="textbox"]')?.textContent ?? "";
    expect(combined).toContain("Alpha unsent draft");
    expect(combined).toContain("[Quote] Memory summary");
  });

  it("keeps device display settings home-owned across home <-> remote switches while isolating server settings", async () => {
    const homeRequests: Array<{ readonly path: string; readonly method: string; readonly body: string }> = [];
    const remoteRequests: Array<{ readonly path: string; readonly method: string; readonly body: string }> = [];
    const homeSettings = makeGlobalSettings({
      theme: "light",
      language: "ko",
      lightMotion: true,
      fonts: {
        ...DEFAULT_FONTS,
        ui: { ...DEFAULT_FONTS.ui, size: 18 },
      },
      shortcuts: { "commandPalette": ["Mod+Shift+K"] },
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, theWorld: true },
    });
    const remoteSettings = makeGlobalSettings({
      theme: "dark",
      language: "en",
      lightMotion: false,
      fonts: {
        ...DEFAULT_FONTS,
        ui: { ...DEFAULT_FONTS.ui, size: 15 },
      },
      shortcuts: { "commandPalette": ["Mod+P"] },
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: false, theWorld: false },
    });

    const homeConn = createFakeServerConnection({
      id: "srv-home",
      kind: "home",
      status: "open",
      onRequest: (path, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        homeRequests.push({ path, method: init?.method ?? "GET", body });
        if (path === "/api/v1/settings/global" && init?.method === "PUT") {
          const patch = JSON.parse(body) as Partial<GlobalSettingsState>;
          return Response.json({ state: { ...homeSettings, ...patch } });
        }
        if (path === "/api/v1/settings/global") return Response.json(homeSettings);
        return new Response(null, { status: 404 });
      },
    });
    const remoteConn = createFakeServerConnection({
      id: "srv-remote",
      kind: "remote",
      status: "open",
      onRequest: (path, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        remoteRequests.push({ path, method: init?.method ?? "GET", body });
        if (path === "/api/v1/settings/global" && init?.method === "PUT") {
          const patch = JSON.parse(body) as Partial<GlobalSettingsState>;
          return Response.json({ state: { ...remoteSettings, ...patch } });
        }
        if (path === "/api/v1/settings/global") return Response.json(remoteSettings);
        return new Response(null, { status: 404 });
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [homeConn, remoteConn],
      home: homeConn,
    });
    const registry = createServerStoreRegistry({
      connections: bundle.slots.connections,
      screenStorage: testStorage!.storage,
    });
    const controller = createActiveServerController(registry);
    cleanups.push(() => {
      controller.dispose();
      registry.disposeAll();
    });
    const homeStore = registry.get("srv-home")!;
    const remoteStore = registry.get("srv-remote")!;

    cleanups.push(bindScreenSlotsForTest(bundle.slots));
    cleanups.push(bindActiveServerController(controller));

    const serverProbe = mountProbe(() => useGlobalSettingsStore());
    const displayProbe = mountProbe(() => useDeviceDisplaySettingsStore());

    // 1. Hydrate home: document styles and display store reflect home.
    act(() => {
      hydrateGlobalSettings(homeSettings, homeStore);
    });
    expect(getDisplaySettingsOwnerServer()).toBe(homeStore);
    expect(displayProbe.current().state?.theme).toBe("light");
    expect(displayProbe.current().state?.lightMotion).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("18px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+Shift+K"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(getConsoleState().activeTheme).toBe("light");

    // 2. Switch home -> remote: remote server bucket is pending, but document styles and display store stay 100% invariant.
    act(() => {
      registry.select("srv-remote");
      controller.commitSwitch(remoteStore);
    });
    expect(getDisplaySettingsOwnerServer()).toBe(homeStore);
    expect(serverProbe.current().loadStatus).toBe("pending");
    expect(displayProbe.current().loadStatus).toBe("ready");
    expect(displayProbe.current().state?.lightMotion).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("18px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+Shift+K"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(getConsoleState().activeTheme).toBe("light");

    // 3. Hydrate remote with distinct display/server settings: server experiments isolate to remote, document styles stay home-owned.
    act(() => {
      hydrateGlobalSettings(remoteSettings, remoteStore);
    });
    expect(serverProbe.current().state?.experiments.theWorld).toBe(false);
    expect(displayProbe.current().state?.theme).toBe("light");
    expect(displayProbe.current().state?.lightMotion).toBe(true);
    expect(getDisplaySettingsStoreState().state?.fonts.ui.size).toBe(18);
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("18px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+Shift+K"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(getConsoleState().activeTheme).toBe("light");

    // 4. Editing a display field while viewing remote PUTs ONLY to home, never to remote.
    await act(async () => {
      await setGlobalSettingsField("theme", "dark");
    });
    expect(homeRequests.filter((r) => r.method === "PUT" && r.path === "/api/v1/settings/global")).toHaveLength(1);
    expect(remoteRequests.filter((r) => r.method === "PUT")).toHaveLength(0);
    expect(displayProbe.current().state?.theme).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(getConsoleState().activeTheme).toBe("dark");

    // 5. Editing a server field (experiments) while viewing remote PUTs ONLY to remote, leaving home experiments untouched.
    await act(async () => {
      await setGlobalSettingsField("experiments", { ...DEFAULT_EXPERIMENT_SETTINGS, theWorld: true });
    });
    expect(remoteRequests.filter((r) => r.method === "PUT" && r.path === "/api/v1/settings/global")).toHaveLength(1);
    expect(homeRequests.filter((r) => r.method === "PUT" && r.path === "/api/v1/settings/global")).toHaveLength(1);
    expect(serverProbe.current().state?.experiments.theWorld).toBe(true);
    expect(getGlobalSettingsStoreState(homeStore).state?.experiments.commodore).toBe(true);

    // 6. Switch remote -> home: home display settings and document styles remain invariant.
    act(() => {
      registry.select("srv-home");
      controller.commitSwitch(homeStore);
    });
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("18px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+Shift+K"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(getConsoleState().activeTheme).toBe("dark");
  });

  it("falls back to active server when home is null (standalone) and isolates per-server settings and in-flight saves", async () => {
    const deferredPutA = createDeferred<Response>();
    const settingsA = makeGlobalSettings({
      theme: "light",
      language: "ko",
      fonts: {
        ...DEFAULT_FONTS,
        ui: { ...DEFAULT_FONTS.ui, size: 18 },
      },
      shortcuts: { "commandPalette": ["Mod+Shift+K"] },
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, theWorld: true },
    });
    const settingsB = makeGlobalSettings({
      theme: "dark",
      language: "en",
      fonts: {
        ...DEFAULT_FONTS,
        ui: { ...DEFAULT_FONTS.ui, size: 15 },
      },
      shortcuts: { "commandPalette": ["Mod+P"] },
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: false, theWorld: false },
    });

    const storeA = makeServer("srv-a", (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") return deferredPutA.promise;
      if (path === "/api/v1/settings/global") return Response.json(settingsA);
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path) => {
      if (path === "/api/v1/settings/global") return Response.json(settingsB);
      return new Response(null, { status: 404 });
    });

    const probe = mountProbe(() => useGlobalSettingsStore());

    // Hydrate Server A and verify document fonts, shortcuts, and theme apply immediately
    act(() => {
      bindActiveServerForTest(storeA);
      hydrateGlobalSettings(settingsA);
    });
    expect(probe.current().loadStatus).toBe("ready");
    expect(probe.current().state?.experiments.theWorld).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("18px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+Shift+K"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(getConsoleState().activeTheme).toBe("light");

    // Start an in-flight save on Server A (optimistically sets language: "en")
    let savePromiseA!: Promise<boolean>;
    act(() => {
      savePromiseA = setGlobalSettingsField("language", "en");
    });
    expect(isSavingGlobalSettingsField("language")).toBe(true);
    expect(probe.current().savingFields.has("language")).toBe(true);

    // Switch A -> B: B is clean pending with no A savingFields; document resets off A's custom fonts/shortcuts
    act(() => {
      switchTo(storeB);
    });
    expect(probe.current().loadStatus).toBe("pending");
    expect(probe.current().state).toBeNull();
    expect(probe.current().savingFields.size).toBe(0);
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe(`${DEFAULT_FONTS.ui.size}px`);
    expect(getShortcutOverrides()).toEqual({});

    // Hydrate Server B with distinct theme, fonts, and shortcuts
    act(() => {
      hydrateGlobalSettings(settingsB);
    });
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("15px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+P"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(getConsoleState().activeTheme).toBe("dark");

    // A's in-flight save settles while B is active: B's state, savingFields, error, and document are completely untouched
    deferredPutA.resolve(Response.json({ state: { ...settingsA, language: "en" } }));
    await act(async () => { await savePromiseA; });
    expect(probe.current().state?.language).toBe("en");
    expect(probe.current().state?.experiments.theWorld).toBe(false);
    expect(probe.current().error).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("15px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+P"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    // Switch B -> A: A's retained settings AND document fonts/shortcuts/theme restore immediately without fetching
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current().loadStatus).toBe("ready");
    expect(probe.current().state?.experiments.theWorld).toBe(true);
    expect(probe.current().savingFields.size).toBe(0);
    expect(probe.current().error).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("18px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+Shift+K"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(getConsoleState().activeTheme).toBe("light");

    // Switch A -> B again: B's document fonts/shortcuts/theme re-apply immediately
    act(() => {
      switchTo(storeB);
    });
    expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("15px");
    expect(getShortcutOverrides()).toEqual({ "commandPalette": ["Mod+P"] });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(getConsoleState().activeTheme).toBe("dark");
    expect(getGlobalSettingsStoreState(storeA).state?.experiments.theWorld).toBe(true);
  });

  it("retains commodore:list per server across A -> B -> A", () => {
    const storeA = makeServer("srv-a", () => new Response(null, { status: 404 }));
    const storeB = makeServer("srv-b", () => new Response(null, { status: 404 }));

    const makeCommodore = (id: string, label: string): ConsoleCommodoreSummary => ({
      commodoreId: id,
      label,
      theaters: [],
    } as unknown as ConsoleCommodoreSummary);

    const probe = mountProbe(() => ({
      list: useCommodoreList(),
      order: useSidebarOrder(),
    }));

    // Populate Server A
    act(() => {
      bindActiveServerForTest(storeA);
      replaceCommodoreList([makeCommodore("comm-a1", "Alpha One"), makeCommodore("comm-a2", "Alpha Two")]);
      adoptSidebar({ order: ["comm-a2", "comm-a1"] });
      setZoneCommodore("comm-a2");
    });
    expect(probe.current().list.map((c) => c.commodoreId)).toEqual(["comm-a1", "comm-a2"]);
    expect(probe.current().order).toEqual(["comm-a2", "comm-a1"]);

    // Switch A -> B: B starts empty and never sees A's commodores, order, or zone
    act(() => {
      switchTo(storeB);
    });
    expect(commodoreListLoaded()).toBe(false);
    expect(readCommodoreList()).toEqual([]);
    expect(readZoneCommodore()).toBeNull();
    expect(probe.current()).toEqual({ list: [], order: [] });

    // Populate Server B with its own list
    act(() => {
      replaceCommodoreList([makeCommodore("comm-b1", "Beta One")]);
      adoptSidebar({ order: ["comm-b1"] });
      setZoneCommodore("comm-b1");
    });

    // Switch B -> A: A's list, sidebar order, and zone return immediately
    act(() => {
      switchTo(storeA);
    });
    expect(commodoreListLoaded()).toBe(true);
    expect(probe.current().list.map((c) => c.commodoreId)).toEqual(["comm-a1", "comm-a2"]);
    expect(probe.current().order).toEqual(["comm-a2", "comm-a1"]);
    expect(readZoneCommodore()).toBe("comm-a2");
  });

  it("retains commodore:taskforces summaries and ledgers per server across A -> B -> A and blocks late A mutations", async () => {
    const deferredMutateA = createDeferred<Response>();

    const makeTfState = (id: string, title: string): TaskforceState => ({
      id,
      title,
      topic: title,
      members: [],
      createdAt: 100,
      lastSeq: 1,
    } as unknown as TaskforceState);
    const makeTfSummary = (id: string, title: string): TaskforceSummary => ({
      ...makeTfState(id, title),
      judging: [],
    } as unknown as TaskforceSummary);
    const makeEntry = (seq: number, text: string): TaskforceLedgerEntry => ({
      seq,
      at: 100 + seq,
      text,
      speaker: { kind: "person" },
    } as unknown as TaskforceLedgerEntry);

    const storeA = makeServer("srv-a", (path) => {
      if (path.endsWith("/taskforce/list")) return Response.json({ taskforces: [makeTfSummary("tf-alpha", "Alpha TF")] });
      if (path.endsWith("/taskforce/read")) {
        return Response.json({
          taskforce: makeTfState("tf-alpha", "Alpha TF"),
          entries: [makeEntry(1, "Alpha ledger line")],
          hasMore: false,
          judging: { taskforceId: "tf-alpha", judging: [], at: 1 },
        });
      }
      if (path.endsWith("/taskforce/post")) return deferredMutateA.promise;
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path) => {
      if (path.endsWith("/taskforce/list")) return Response.json({ taskforces: [makeTfSummary("tf-beta", "Beta TF")] });
      if (path.endsWith("/taskforce/read")) {
        return Response.json({
          taskforce: makeTfState("tf-beta", "Beta TF"),
          entries: [makeEntry(1, "Beta ledger line")],
          hasMore: false,
          judging: { taskforceId: "tf-beta", judging: [], at: 1 },
        });
      }
      return new Response(null, { status: 404 });
    });

    const makeDeps = (): CommodoreClientDeps => ({
      api: {
        fetch: (path: string, init?: RequestInit) => requestServer(path.startsWith("/api/v1") ? path : `/api/v1/${path.replace(/^\/+/, "")}`, init),
        subscribe: () => () => undefined,
        resync: () => undefined,
      },
      consoleEvents: { subscribe: () => () => undefined },
      experiments: { read: () => ({ commodore: true, taskforce: true }), subscribe: () => () => undefined },
      consoleState: { getViewedCommodoreId: () => null, subscribe: () => () => undefined },
      rail: { open: () => undefined, close: () => undefined, subscribe: () => () => undefined },
      navigate: { openObjective: () => undefined },
      objectiveRecords: { list: () => [], subscribe: () => () => undefined },
      models: { read: () => null, subscribe: () => () => undefined },
      chat: {} as CommodoreClientDeps["chat"],
      composer: {} as CommodoreClientDeps["composer"],
    } as unknown as CommodoreClientDeps);

    const probe = mountProbe(() => ({
      list: useTaskforces(),
      alpha: useTaskforce("tf-alpha"),
      beta: useTaskforce("tf-beta"),
    }));

    // Mount & load Server A's taskforce list and ledger
    bindActiveServerForTest(storeA);
    let uninstallA = installTaskforces(makeDeps());
    await vi.waitFor(() => expect(probe.current().list.map((row) => row.id)).toEqual(["tf-alpha"]));
    await act(async () => { await loadTaskforce("tf-alpha"); });
    expect(probe.current().alpha.loaded).toBe(true);
    expect(probe.current().alpha.entries[0]?.text).toBe("Alpha ledger line");

    // Start in-flight mutation on A before switching away
    const mutatePromiseA = mutateTaskforce("post", { taskforceId: "tf-alpha", text: "Late A" }).catch(() => undefined);
    await Promise.resolve();

    // Unmount A's install (as App key={store.id} does on switch) and switch A -> B
    act(() => {
      uninstallA();
      switchTo(storeB);
    });
    expect(readTaskforces()).toEqual([]);
    expect(readTaskforce("tf-alpha").loaded).toBe(false);
    expect(probe.current().list).toEqual([]);

    // Install & load on Server B, then resolve A's late mutation: must NOT touch B
    const uninstallB = installTaskforces(makeDeps());
    await vi.waitFor(() => expect(probe.current().list.map((row) => row.id)).toEqual(["tf-beta"]));
    deferredMutateA.resolve(Response.json({
      taskforce: makeTfState("tf-alpha", "Mutated Late Alpha"),
      entry: makeEntry(2, "Late A"),
    }));
    await act(async () => { await mutatePromiseA; });
    expect(probe.current().list.map((row) => row.id)).toEqual(["tf-beta"]);
    expect(readTaskforce("tf-alpha").loaded).toBe(false);

    // Switch B -> A (even before re-installing/refetching on A): A's retained list & ledger are immediately present!
    act(() => {
      uninstallB();
      switchTo(storeA);
    });
    expect(probe.current().list.map((row) => row.id)).toEqual(["tf-alpha"]);
    expect(probe.current().alpha.loaded).toBe(true);
    expect(probe.current().alpha.entries[0]?.text).toBe("Alpha ledger line");
    expect(probe.current().beta.loaded).toBe(false);

    uninstallA = installTaskforces(makeDeps());
    cleanups.push(() => uninstallA());
  });

  it("loads the home rooms on a phone starting on a machine and keeps only its distinct local rooms", async () => {
    const room = (id: string, name: string) => ({ id, name, topic: name, members: [], createdAt: 100, lastSeq: 1, judging: [], counts: { person: 0, commodore: 0 } });
    const home = createFakeServerConnection({
      id: "home", onRequest: (path) => path.endsWith("/taskforce/list")
        ? Response.json({ taskforces: [room("shared", "Harbor")] })
        : new Response(null, { status: 404 }),
    });
    const machine = createFakeServerConnection({
      id: "box", kind: "remote", accessPath: "ssh",
      onRequest: () => Response.json({ taskforces: [room("shared", "Old copy"), room("local", "Dock")] }),
    });
    const { slots } = createFakeScreenSlots({ connections: [home, machine], home });
    const registry = createServerStoreRegistry({ connections: slots.connections, screenStorage: testStorage!.storage });
    registry.select(machine.id);
    const controller = createActiveServerController(registry);
    cleanups.push(() => { controller.dispose(); registry.disposeAll(); });
    cleanups.push(bindScreenSlotsForTest(slots), bindActiveServerController(controller));
    cleanups.push(installTaskforces({
      api: { fetch: requestServer },
      consoleEvents: { subscribe: subscribeLiveConsoleChannel, onReconnect: subscribeLiveConsoleReconnect },
    } as unknown as CommodoreClientDeps));
    const probe = mountProbe(useMobileTaskforces);
    const names = () => probe.current().map((row) => row.name);
    await act(async () => {
      await vi.waitFor(() => {
        expect(home.openStreams.size).toBe(1);
        expect(names()).toEqual(["Harbor", "Dock"]);
      });
    });
    await act(async () => home.emitEvent("commodore", JSON.stringify({
      op: "taskforce-state", taskforceId: "shared", state: room("shared", "Updated"),
    })));
    expect(names()).toEqual(["Updated", "Dock"]);
    act(() => home.status.set("reconnecting"));
    expect(names()).toEqual(["Updated", "Dock"]);
  });

  it("retains the-world:state per-server keys (including auroraEnabled) per server, shares 7 device prefs across servers, and isolates timers and reset", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const storeA = makeServer("srv-a", () => new Response(null, { status: 404 }));
    const storeB = makeServer("srv-b", () => new Response(null, { status: 404 }));

    const probe = mountProbe(() => ({
      snap: useWorldStore(),
      biomes: useVillageBiomes(),
      flag: useOperationFlag(),
      chatCollapsed: useAmbientChatCollapsed(),
    }));

    // Populate ALL 13 server keys + ALL 8 device keys on Server A and start diving transition
    act(() => {
      bindActiveServerForTest(storeA);
      setVillageBiome("comm-a", "sakura");
      setVillageLandmark("comm-a", "fountain");
      setVillageEmblem("comm-a", "crown");
      setDistrictStyleVariant("dist-a", 2);
      setCommodoreGift("comm-a", "crown");
      setDistrictNote("dist-a", "Alpha harbor note");
      unlockStamp("first_dive");
      recordFishCatch("golden_koi", { senderName: "Alpha" });
      markMailboxRead(["mail-a-1"]);
      recordFocusSessionComplete();
      togglePinnedDestination("village:comm-a");
      setOperationFlag({
        id: "flag-a",
        createdAt: 100,
        villageId: "village:comm-a",
        commodoreId: "comm-a",
        commodoreName: "Alpha",
        label: "Op Alpha",
        directive: "Hold harbor",
        x: 3,
        z: 4,
      });

      setSoundMuted(true);
      setBgmEnabled(true);
      setWeatherMode("rain");
      setAdmiralStyle({ hat: "crown", cape: "aurora" });
      setAuroraEnabled(false);
      setAmbientChatCollapsed(true);
      setMinimapCollapsed(true);
      setGraphicsQuality("high");
      setWorldDisplayScale("large");
      setWorldDisplayContrast("high");

      enterTheWorld({ reducedMotion: true });
    });

    expect(probe.current().snap.lifecycle).toBe("diving");
    expect(probe.current().snap.admiralStyle.hat).toBe("crown");
    expect(probe.current().biomes["comm-a"]).toBe("sakura");
    expect(probe.current().flag?.label).toBe("Op Alpha");
    expect(probe.current().chatCollapsed).toBe(true);
    expect(storeA.storage.get("fleet.theWorld.villageBiomes.v1")).toContain("sakura");
    expect(storeA.storage.get("fleet.theWorld.operationFlag.v1")).toContain("Op Alpha");
    expect(testStorage!.storage.device.get("fleet.theWorld.graphicsQuality.v1")).toBe("high");
    expect(testStorage!.storage.device.get("fleet.theWorld.displayScale.v1")).toBe("large");
    expect(testStorage!.storage.device.get("fleet.theWorld.displayContrast.v1")).toBe("high");
    expect(testStorage!.storage.device.get("fleet.theWorld.soundMuted.v1")).toBe("1");

    // A deck can unmount after another server becomes active. Restore only its own scene.
    setWorldAdmiralHandoffHidden(true);
    // Switch A -> B while A's dive timer is still pending
    act(() => {
      switchTo(storeB);
    });
    // B sees ZERO of A's 13 server keys and starts closed
    expect(probe.current().snap.lifecycle).toBe("closed");
    expect(probe.current().snap.villageBiomes).toEqual({});
    expect(probe.current().snap.villageLandmarks).toEqual({});
    expect(probe.current().snap.villageEmblems).toEqual({});
    expect(probe.current().snap.districtStyles).toEqual({});
    expect(probe.current().snap.commodoreGifts).toEqual({});
    expect(probe.current().snap.districtNotes).toEqual({});
    expect(probe.current().snap.unlockedStamps).toEqual([]);
    expect(probe.current().snap.caughtFishCounts).toEqual({});
    expect(probe.current().snap.releasedFishIds).toEqual([]);
    expect(probe.current().snap.mailboxReadKeys).toEqual([]);
    expect(probe.current().snap.focusTodaySessions).toBe(0);
    expect(probe.current().snap.pinnedDestinations).toEqual([]);
    expect(probe.current().snap.operationFlag).toBeNull();
    // B DOES inherit ALL 7 device preferences; server-backed weatherMode, auroraEnabled & admiralStyle stay isolated per server
    expect(probe.current().snap.soundMuted).toBe(true);
    expect(probe.current().snap.bgmEnabled).toBe(true);
    expect(probe.current().snap.weatherMode).toBe("clear");
    expect(probe.current().snap.admiralStyle.hat).toBe("admiral");
    expect(probe.current().snap.auroraEnabled).toBe(true);
    expect(probe.current().snap.ambientChatCollapsed).toBe(true);
    expect(probe.current().snap.minimapCollapsed).toBe(true);
    expect(probe.current().snap.graphicsQuality).toBe("high");
    expect(probe.current().snap.displayScale).toBe("large");
    expect(probe.current().snap.displayContrast).toBe("high");

    const readSpot = () => ({ spot: null, sceneHidden: false });
    const hiddenB = vi.fn();
    const detachB = registerWorldAdmiralHandoffBridge({ readSpot, setHidden: hiddenB });
    expect(hiddenB).toHaveBeenLastCalledWith(false);
    setWorldAdmiralHandoffHidden(true);
    setWorldAdmiralHandoffHidden(false, storeA);
    expect(hiddenB).toHaveBeenLastCalledWith(true);
    detachB();

    // A's pending dive timer settles while B is active: updates ONLY A's bucket, never opens B
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(probe.current().snap.lifecycle).toBe("closed");
    expect(getWorldStoreSnapshot(storeA).lifecycle).toBe("open");

    // Write distinct progress on B + update device prefs on B, then reset B's progress
    act(() => {
      setVillageBiome("comm-b", "snow");
      setDistrictNote("dist-b", "Beta note");
      setGraphicsQuality("eco");
      setAmbientChatCollapsed(false);
    });
    expect(probe.current().biomes["comm-b"]).toBe("snow");
    act(() => {
      resetWorldProgressData();
    });
    expect(probe.current().biomes).toEqual({});
    expect(probe.current().snap.districtNotes).toEqual({});

    // Switch B -> A: A's retained progress (all 13 keys!) is untouched by B's reset, and updated device prefs sync in
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current().snap.lifecycle).toBe("open");
    const hiddenA = vi.fn();
    const detachA = registerWorldAdmiralHandoffBridge({ readSpot, setHidden: hiddenA });
    expect(hiddenA).toHaveBeenLastCalledWith(false);
    detachA();
    expect(probe.current().snap.villageBiomes).toEqual({ "comm-a": "sakura" });
    expect(probe.current().snap.villageLandmarks).toEqual({ "comm-a": "fountain" });
    expect(probe.current().snap.villageEmblems).toEqual({ "comm-a": "crown" });
    expect(probe.current().snap.districtStyles).toEqual({ "dist-a": 2 });
    expect(probe.current().snap.commodoreGifts).toEqual({ "comm-a": "crown" });
    expect(probe.current().snap.districtNotes).toEqual({ "dist-a": "Alpha harbor note" });
    expect(probe.current().snap.unlockedStamps).toEqual(["first_dive"]);
    expect(probe.current().snap.caughtFishCounts).toEqual({ golden_koi: 1 });
    expect(probe.current().snap.releasedFishIds).toEqual(["golden_koi"]);
    expect(probe.current().snap.mailboxReadKeys).toEqual(["mail-a-1"]);
    expect(probe.current().snap.focusTodaySessions).toBe(1);
    expect(probe.current().snap.pinnedDestinations).toEqual(["village:comm-a"]);
    expect(probe.current().snap.operationFlag?.label).toBe("Op Alpha");
    expect(probe.current().snap.auroraEnabled).toBe(false);
    expect(probe.current().snap.graphicsQuality).toBe("eco");
    expect(probe.current().snap.displayScale).toBe("large");
    expect(probe.current().snap.displayContrast).toBe("high");
    expect(probe.current().chatCollapsed).toBe(false);

    // Cold reload of Server A on the same ScreenStorage restores all 13 server keys + cancels pending exit timer on dispose
    act(() => {
      exitTheWorld({ reducedMotion: true });
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    storeA.dispose();
    testStorage!.storage.flush();
    expect(vi.getTimerCount()).toBe(0);

    const storeAReloaded = makeServer("srv-a", () => new Response(null, { status: 404 }));
    act(() => {
      switchTo(storeAReloaded);
    });
    expect(probe.current().snap.lifecycle).toBe("closed");
    expect(probe.current().snap.villageBiomes).toEqual({ "comm-a": "sakura" });
    expect(probe.current().snap.villageLandmarks).toEqual({ "comm-a": "fountain" });
    expect(probe.current().snap.villageEmblems).toEqual({ "comm-a": "crown" });
    expect(probe.current().snap.districtStyles).toEqual({ "dist-a": 2 });
    expect(probe.current().snap.commodoreGifts).toEqual({ "comm-a": "crown" });
    expect(probe.current().snap.districtNotes).toEqual({ "dist-a": "Alpha harbor note" });
    expect(probe.current().snap.unlockedStamps).toEqual(["first_dive"]);
    expect(probe.current().snap.caughtFishCounts).toEqual({ golden_koi: 1 });
    expect(probe.current().snap.releasedFishIds).toEqual(["golden_koi"]);
    expect(probe.current().snap.mailboxReadKeys).toEqual(["mail-a-1"]);
    expect(probe.current().snap.focusTodaySessions).toBe(1);
    expect(probe.current().snap.pinnedDestinations).toEqual(["village:comm-a"]);
    expect(probe.current().snap.operationFlag?.label).toBe("Op Alpha");
    expect(probe.current().snap.graphicsQuality).toBe("eco");
    expect(probe.current().snap.displayScale).toBe("large");
    expect(probe.current().snap.displayContrast).toBe("high");
  });

  it("migrates the-world shared fields and commodore village fields once via ifUnset, guards monotonic seq against late GET, syncs SSE and reset, and keeps 7 device prefs", async () => {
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

    bindActiveServerForTest(store);
    hydrateGlobalSettings(makeGlobalSettings({
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, theWorld: true },
    }));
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
      }));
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
      }]);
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

  it("disposes The World 3D runtime and detaches canvas on every switch across 20 A <-> B switches while retaining server progress", async () => {
    worldRuntimeTracker.reset();
    const prevResizeObserver = globalThis.ResizeObserver;
    class StubResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
    cleanups.push(() => {
      globalThis.ResizeObserver = prevResizeObserver;
    });

    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", status: "open", onRequest: () => new Response(null, { status: 404 }) });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", status: "open", onRequest: () => new Response(null, { status: 404 }) });
    const fake = createFakeScreenSlots({ connections: [connA, connB] });
    cleanups.push(bindScreenSlotsForTest(fake.slots));

    const popupHost = document.createElement("div");
    document.body.append(popupHost);
    fake.popups.root.set(popupHost);

    const servers = createServerStoreRegistry({
      connections: fake.slots.connections,
      screenStorage: testStorage!.storage,
    });
    cleanups.push(() => servers.disposeAll());

    const selectServer = (id: "srv-a" | "srv-b") => {
      servers.select(id);
      const active = servers.getActive();
      bindActiveServerForTest(active);
      resetUnmigratedStoresForConnectionSwitch();
      notifyConsoleStoreActiveServerChanged();
    };
    selectServer("srv-a");

    const emptyCommodores: readonly ConsoleCommodoreSummary[] = [];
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
    const emptyConversation = {
      status: "idle" as const,
      entries: [],
      live: [],
      sending: false,
      error: null,
    } as unknown as WorldActorConversationState;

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
        useActorConversation: () => emptyConversation,
        openCreateCommodore: () => undefined,
        openApprovals: () => undefined,
        renderActorConversation: () => null,
        renderCommodoreAsks: () => null,
      }),
    };

    const worldClient = createTheWorldClient(deps);

    // Seed Server A & Server B with distinct world progress and open The World on BOTH servers
    act(() => {
      setVillageBiome("comm-a", "sakura");
      setDistrictNote("dist-a", "Alpha preserved across 20 switches");
      enterTheWorld({ reducedMotion: true });
    });
    act(() => {
      selectServer("srv-b");
      setVillageBiome("comm-b", "snow");
      setDistrictNote("dist-b", "Beta preserved across 20 switches");
      enterTheWorld({ reducedMotion: true });
    });
    act(() => {
      selectServer("srv-a");
    });

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
      popupHost.remove();
    });

    const WorldLayer = worldClient.Layer;
    act(() => {
      root.render(
        <ScreenRuntimeProvider value={{ slots: fake.slots, storage: testStorage!.storage, servers }}>
          <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
            <WorldLayer />
          </PopupLayerProvider>
        </ScreenRuntimeProvider>,
      );
    });

    // Wait for lazy WorldStage import + first runtime creation on Server A
    await vi.waitFor(() => {
      expect(worldRuntimeTracker.created).toBe(1);
      expect(host.querySelectorAll("canvas").length).toBe(1);
    }, { timeout: 10_000 });

    // Perform 20 A <-> B switches while The World is open on both servers:
    // every switch must unmount WorldStage, detach the previous <canvas>, and dispose the 3D runtime
    for (let i = 0; i < 20; i += 1) {
      const nextServer: "srv-a" | "srv-b" = i % 2 === 0 ? "srv-b" : "srv-a";
      act(() => {
        selectServer(nextServer);
      });
      expect(worldRuntimeTracker.created).toBe(i + 2);
      expect(worldRuntimeTracker.disposed).toBe(i + 1);
      expect(worldRuntimeTracker.live).toBe(1);
      expect(worldRuntimeTracker.peakLive).toBe(1);
      expect(host.querySelectorAll("canvas").length).toBe(1);
    }

    // Every single disposal saw !canvas.isConnected so world-runtime forceContextLoss + 0x0 resize runs on every switch
    expect(worldRuntimeTracker.detachedOnDispose).toBe(20);
    expect(worldRuntimeTracker.connectedOnDispose).toBe(0);

    // Switching from open Server A to closed Server B drops live runtimes & DOM canvases to 0, while returning to A remounts cleanly
    act(() => {
      selectServer("srv-b");
      exitTheWorld({ reducedMotion: true });
    });
    await vi.waitFor(
      () => expect(getWorldStoreSnapshot(servers.get("srv-b")).lifecycle).toBe("closed"),
      { timeout: 5_000 },
    );
    expect(worldRuntimeTracker.live).toBe(0);
    expect(host.querySelectorAll("canvas").length).toBe(0);

    act(() => {
      selectServer("srv-a");
    });
    expect(worldRuntimeTracker.live).toBe(1);
    expect(host.querySelectorAll("canvas").length).toBe(1);

    // Server A and Server B progress remained completely intact after 20+ switches
    expect(getWorldStoreSnapshot(servers.get("srv-a")).villageBiomes).toEqual({ "comm-a": "sakura" });
    expect(getWorldStoreSnapshot(servers.get("srv-a")).districtNotes).toEqual({ "dist-a": "Alpha preserved across 20 switches" });
    expect(getWorldStoreSnapshot(servers.get("srv-b")).villageBiomes).toEqual({ "comm-b": "snow" });
    expect(getWorldStoreSnapshot(servers.get("srv-b")).districtNotes).toEqual({ "dist-b": "Beta preserved across 20 switches" });

    // Unmounting Layer tears down the final runtime & canvas cleanly
    act(() => {
      root.unmount();
    });
    expect(worldRuntimeTracker.live).toBe(0);
    expect(worldRuntimeTracker.disposed).toBe(worldRuntimeTracker.created);
    expect(worldRuntimeTracker.detachedOnDispose).toBe(worldRuntimeTracker.created);
    expect(worldRuntimeTracker.connectedOnDispose).toBe(0);
    expect(host.querySelectorAll("canvas").length).toBe(0);
  }, 15_000);

  it("retains commodore:state per server, clears Alpha ask badge (1) on Beta, sends 0 Alpha /commodore/state requests to srv-b on settings hydrate, and preserves LRU", async () => {
    const betaStateRequestIds: string[] = [];
    const alphaStateRequestIds: string[] = [];
    const deferredAlphaWrite = createDeferred<Response>();

    const makeCommodoreView = (
      commodoreId: string,
      alias: string,
      asks: readonly { readonly id: string; readonly settled: boolean; readonly text: string }[] = [],
    ): CommodoreStateView => ({
      commodoreId,
      enabled: true,
      boardReady: true,
      active: true,
      state: {
        alias,
        description: `${alias} description`,
        routines: [],
        asks: asks.map((ask) => ({
          id: ask.id,
          settled: ask.settled,
          createdAt: 100,
          questions: [{ id: "q1", text: ask.text, options: [] }],
        })),
        transcriptClearedThrough: 0,
        transcriptClearedAt: null,
      },
      run: {
        phase: "idle",
        step: null,
        stalled: [],
      },
    } as unknown as CommodoreStateView);

    const storeA = makeServer("srv-a", async (path, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { commodoreId?: string };
      if (path === "/api/v1/commodore/state") {
        if (body.commodoreId) alphaStateRequestIds.push(body.commodoreId);
        if (body.commodoreId === "comm-alpha") {
          return Response.json(makeCommodoreView("comm-alpha", "Alpha Admiral", [
            { id: "ask-alpha-1", settled: false, text: "Alpha question waiting" },
          ]));
        }
        return Response.json(makeCommodoreView(body.commodoreId ?? "comm-a", `Alpha ${body.commodoreId}`));
      }
      if (path === "/api/v1/commodore/transcript") {
        return Response.json({
          entries: [{ seq: 1, at: 100, kind: "text", text: `Transcript for ${body.commodoreId}` }],
          hasMore: false,
          clearedThrough: 0,
        });
      }
      if (path === "/api/v1/commodore/memory") {
        return Response.json({ entries: [{ id: "mem-a", text: "Alpha memory", updatedAt: 100 }] });
      }
      if (path === "/api/v1/commodore/description") {
        return deferredAlphaWrite.promise;
      }
      return new Response(null, { status: 404 });
    });

    const storeB = makeServer("srv-b", async (path, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { commodoreId?: string };
      if (path === "/api/v1/commodore/state") {
        if (body.commodoreId) betaStateRequestIds.push(body.commodoreId);
        if (body.commodoreId === "comm-beta") {
          return Response.json(makeCommodoreView("comm-beta", "Beta Admiral", []));
        }
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (path === "/api/v1/commodore/transcript") {
        return Response.json({
          entries: [{ seq: 1, at: 200, kind: "text", text: "Beta transcript line" }],
          hasMore: false,
          clearedThrough: 0,
        });
      }
      return new Response(null, { status: 404 });
    });

    await import("../core/client/src/integration/feature-registry.js");
    const { createCommodoreClient } = await import("../features/commodore/client/index.js");
    const commodoreClient = createCommodoreClient(null);
    const makeSummary = (id: string, label: string): ConsoleCommodoreSummary => ({
      commodoreId: id,
      label,
      theaters: [],
    } as unknown as ConsoleCommodoreSummary);

    // Mount once on Server A (matching M1-다 where App stays mounted across A <-> B switches!)
    bindActiveServerForTest(storeA);
    hydrateGlobalSettings(makeGlobalSettings({
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true },
    }));
    testStorage!.storage.flush();
    replaceCommodoreList([makeSummary("comm-alpha", "Alpha Admiral")]);

    const uninstallState = installCommodoreState({
      api: {
        fetch: (path: string, init?: RequestInit) => requestServer(path.startsWith("/api/v1") ? path : `/api/v1${path}`, init),
        subscribe: () => () => undefined,
        resync: () => undefined,
      },
      consoleEvents: { subscribe: () => () => undefined },
      experiments: {
        read: () => getGlobalSettingsStoreState().state?.experiments ?? null,
        subscribe: subscribeGlobalSettings,
      },
      consoleState: { getViewedCommodoreId: () => null, subscribe: () => () => undefined },
      rail: { open: () => undefined, close: () => undefined, subscribe: () => () => undefined },
      navigate: { openObjective: () => undefined },
      objectiveRecords: { list: () => [], subscribe: () => () => undefined },
      models: { read: () => null, subscribe: () => () => undefined },
      chat: {} as CommodoreClientDeps["chat"],
      composer: {} as CommodoreClientDeps["composer"],
    } as unknown as CommodoreClientDeps);
    cleanups.push(uninstallState);

    const probe = mountProbe(() => ({
      alpha: useCommodore("comm-alpha"),
      beta: useCommodore("comm-beta"),
      alphaAsks: openAsks("comm-alpha"),
      alphaHostAsks: commodoreClient.host.read("comm-alpha").asks,
      betaHostAsks: commodoreClient.host.read("comm-beta").asks,
    }));

    // Wait for Alpha's view (with 1 unsettled ask!), then load Alpha's transcript and memory
    await vi.waitFor(() => expect(probe.current().alpha.view?.state.alias).toBe("Alpha Admiral"));
    await act(async () => {
      await loadTranscript("comm-alpha");
      await loadCommodoreMemory("comm-alpha");
    });
    expect(probe.current().alphaAsks).toHaveLength(1);
    expect(probe.current().alphaHostAsks).toHaveLength(1);
    const alphaEntryBefore = readCommodore("comm-alpha").entries[0];
    expect(alphaEntryBefore?.kind === "text" ? alphaEntryBefore.text : null).toBe("Transcript for comm-alpha");
    expect(readCommodoreMemory("comm-alpha").entries).toHaveLength(1);
    expect(commodoreBoardOf("comm-alpha").active).toBe(true);

    // Start an in-flight write on Alpha before switching to Beta
    let writeErrorA: unknown = null;
    const writePromiseA = saveCommodoreDescription("comm-alpha", "Late Alpha description").catch((err) => {
      writeErrorA = err;
    });
    await Promise.resolve();

    // Switch A -> B (WITHOUT unmounting installCommodoreState):
    // - 0 HTTP requests sent during switchTo itself
    // - Alpha's (1) ask badge & view immediately drop to 0/null on Beta
    act(() => {
      switchTo(storeB);
    });
    expect(betaStateRequestIds).toEqual([]);
    expect(probe.current().alpha.view).toBeNull();
    expect(probe.current().alphaAsks).toEqual([]);
    expect(probe.current().alphaHostAsks).toEqual([]);
    expect(probe.current().betaHostAsks).toEqual([]);
    expect(commodoreBoardOf("comm-alpha").active).toBe(false);

    // Hydrate Beta's global settings (triggers offExperiments subscriber!) — MUST send 0 requests for comm-alpha to srv-b!
    act(() => {
      hydrateGlobalSettings(makeGlobalSettings({
        experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true },
      }));
      testStorage!.storage.flush();
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(betaStateRequestIds).not.toContain("comm-alpha");
    expect(betaStateRequestIds).toEqual([]);

    // Populate Beta's own commodore list: srv-b loads ONLY comm-beta (never comm-alpha)
    act(() => {
      replaceCommodoreList([makeSummary("comm-beta", "Beta Admiral")]);
    });
    await vi.waitFor(() => expect(probe.current().beta.view?.state.alias).toBe("Beta Admiral"));
    expect(betaStateRequestIds).toEqual(["comm-beta"]);
    expect(probe.current().alphaHostAsks).toEqual([]);
    expect(probe.current().betaHostAsks).toEqual([]);

    // Late Alpha write settles after switch (pinned to originating Alpha bucket): never touches Beta
    deferredAlphaWrite.resolve(Response.json(makeCommodoreView("comm-alpha", "Alpha Admiral Updated", [
      { id: "ask-alpha-1", settled: false, text: "Alpha question waiting" },
    ])));
    await act(async () => { await writePromiseA; });
    expect(writeErrorA).toBeNull();
    expect(probe.current().alpha.view).toBeNull();
    expect(probe.current().alphaHostAsks).toEqual([]);
    expect(probe.current().beta.view?.state.alias).toBe("Beta Admiral");

    // Switch B -> A: Alpha's retained view (now carrying the completed Alpha write), transcript, memory, and (1) ask badge return immediately; Beta disappears
    const alphaCountBeforeReturn = alphaStateRequestIds.length;
    act(() => {
      switchTo(storeA);
    });
    expect(alphaStateRequestIds.length).toBe(alphaCountBeforeReturn);
    expect(probe.current().alpha.view?.state.alias).toBe("Alpha Admiral Updated");
    expect(probe.current().alphaAsks).toHaveLength(1);
    expect(probe.current().alphaHostAsks).toHaveLength(1);
    const alphaEntryAfter = readCommodore("comm-alpha").entries[0];
    expect(alphaEntryAfter?.kind === "text" ? alphaEntryAfter.text : null).toBe("Transcript for comm-alpha");
    expect(readCommodoreMemory("comm-alpha").entries).toHaveLength(1);
    expect(probe.current().beta.view).toBeNull();

    // Memory ④ LRU cap (MAX_CACHED_TRANSCRIPTS = 8) stays enforced per server on A without affecting B
    await act(async () => {
      for (let i = 1; i <= 8; i += 1) {
        const id = `comm-lru-${i}`;
        await loadCommodore(id);
        await loadTranscript(id);
      }
    });
    // comm-alpha was #1 in LRU, so after 8 newer transcripts its entries were evicted while its view & ask badge remain intact!
    expect(readCommodore("comm-alpha").transcriptLoaded).toBe(false);
    expect(readCommodore("comm-alpha").entries).toEqual([]);
    expect(readCommodore("comm-alpha").view?.state.alias).toBe("Alpha Admiral Updated");
    expect(openAsks("comm-alpha")).toHaveLength(1);

    // Server B's retained commodore view is unaffected by A's LRU activity, and disposing A clears A's bucket
    expect(readCommodore("comm-beta", storeB).view?.state.alias).toBe("Beta Admiral");
    storeA.dispose();
    expect(readCommodore("comm-alpha", storeB).view).toBeNull();
  });

  it("resets ComputerScreenShareProvider objective-use activity and re-fetches /api/v1/objective-use on A -> B -> A without unmounting", async () => {
    let alphaObjectiveUseHits = 0;
    let betaObjectiveUseHits = 0;
    const deferredBetaUse = createDeferred<Response>();

    const storeA = makeServer("srv-a", (path) => {
      if (path === "/api/v1/objective-use") {
        alphaObjectiveUseHits += 1;
        return Response.json({
          computer: ["obj-alpha"],
          computerActor: "obj-alpha",
          browser: [],
          requests: [{ id: "req-a", objectiveId: "obj-alpha", capability: "computer", tools: ["click"], expiresAt: Date.now() + 60_000 }],
        });
      }
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path) => {
      if (path === "/api/v1/objective-use") {
        betaObjectiveUseHits += 1;
        return deferredBetaUse.promise;
      }
      return new Response(null, { status: 404 });
    });

    bindActiveServerForTest(storeA);

    let latest!: {
      readonly alpha: { readonly computer: boolean; readonly browser: boolean };
      readonly beta: { readonly computer: boolean; readonly browser: boolean };
      readonly requestIds: readonly string[];
    };
    function Probe(): null {
      latest = {
        alpha: useObjectiveUse("obj-alpha"),
        beta: useObjectiveUse("obj-beta"),
        requestIds: useAllObjectiveUseRequests().map((r) => r.objectiveId),
      };
      return null;
    }

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    act(() => {
      root.render(
        <ComputerScreenShareProvider>
          <Probe />
        </ComputerScreenShareProvider>,
      );
    });

    await vi.waitFor(() => {
      expect(alphaObjectiveUseHits).toBe(1);
      expect(latest.alpha.computer).toBe(true);
      expect(latest.requestIds).toEqual(["obj-alpha"]);
    });

    // Switch A -> B without unmounting provider: immediately clears A's activity & queries B's /api/v1/objective-use
    act(() => {
      switchTo(storeB);
    });
    expect(latest.alpha.computer).toBe(false);
    expect(latest.requestIds).toEqual([]);
    await vi.waitFor(() => expect(betaObjectiveUseHits).toBe(1));

    // Resolve B's /api/v1/objective-use: B's own activity populates cleanly
    deferredBetaUse.resolve(Response.json({
      computer: [],
      browser: ["obj-beta"],
      requests: [],
    }));
    await vi.waitFor(() => expect(latest.beta.browser).toBe(true));
    expect(latest.alpha.computer).toBe(false);

    // Switch B -> A without unmounting: clears B and re-fetches A cleanly
    act(() => {
      switchTo(storeA);
    });
    await vi.waitFor(() => {
      expect(alphaObjectiveUseHits).toBe(2);
      expect(latest.alpha.computer).toBe(true);
      expect(latest.beta.browser).toBe(false);
    });
  });

  it("refreshes watchBrowserEngine immediately on transitional server switch and closed -> open reopen without polling wait", async () => {
    let alphaHits = 0;
    let betaHits = 0;
    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      status: "open",
      onRequest: (path) => {
        if (path === "/api/v1/browser") {
          alphaHits += 1;
          return Response.json({
            available: true,
            surfaceMode: "native",
            executionHost: { managed: true, connected: true, status: "connected", hostLabel: "AlphaWatch", platform: "darwin", accessPath: "loopback" },
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      status: "closed",
      onRequest: (path) => {
        if (path === "/api/v1/browser") {
          betaHits += 1;
          return Response.json({
            available: false,
            surfaceMode: "viewer",
            executionHost: { managed: false, connected: false, status: "unmanaged", hostLabel: "BetaWatch", platform: null, accessPath: null },
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    const storeA = createServerStore({ connection: connA, screenStorage: testStorage!.storage });
    const storeB = createServerStore({ connection: connB, screenStorage: testStorage!.storage });
    cleanups.push(() => { storeA.dispose(); storeB.dispose(); });

    bindActiveServerForTest(storeA);
    const stopWatch = watchBrowserEngine();
    cleanups.push(stopWatch);

    await vi.waitFor(() => expect(getBrowserEngineSnapshot()?.executionHost.hostLabel).toBe("AlphaWatch"));
    expect(alphaHits).toBe(1);

    // Switch A -> closed B: immediately clears A snapshot and sends 0 requests to closed B
    act(() => {
      switchTo(storeB);
    });
    expect(getBrowserEngineSnapshot()).toBeNull();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(betaHits).toBe(0);

    // Reopen B (closed -> open): subscribeTransitionalServer("reopened") triggers immediate 1-shot refresh
    act(() => {
      connB.status.set("open");
    });
    await vi.waitFor(() => expect(getBrowserEngineSnapshot()?.executionHost.hostLabel).toBe("BetaWatch"));
    expect(betaHits).toBe(1);

    // Switch B -> A: subscribeTransitionalServer("switch") triggers immediate 1-shot refresh without waiting 30s
    act(() => {
      switchTo(storeA);
    });
    await vi.waitFor(() => expect(getBrowserEngineSnapshot()?.executionHost.hostLabel).toBe("AlphaWatch"));
    expect(alphaHits).toBe(2);
  });

  it("prunes commodore map-mode on commodore removal while retaining removal tombstones", () => {
    setCommodoreMapMode("comm-m10", "map");
    setCommodoreMapSelection("comm-m10", "node-1");
    expect(readCommodoreMapMode("comm-m10")).toBe("map");
    expect(readCommodoreMapSelection("comm-m10")).toBe("node-1");

    publishCommodoreLifecycle({ op: "removed", commodoreId: "comm-m10", theaterIds: [] });
    expect(readCommodoreMapMode("comm-m10")).toBe("chat");
    expect(readCommodoreMapSelection("comm-m10")).toBeNull();
    expect(wasCommodoreRemoved("comm-m10")).toBe(true);
  });
});
