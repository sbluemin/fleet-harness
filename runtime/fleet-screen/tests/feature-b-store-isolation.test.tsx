// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import type { GlobalPluginsView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { TaskforceLedgerEntry, TaskforceState, TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";

import { getShortcutOverrides } from "../core/client/src/integration/shortcut-bindings.js";
import { getState as getConsoleState, notifyConsoleStoreActiveServerChanged } from "../core/client/src/integration/store.js";
import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../core/client/src/runtime/store-classification.js";
import { bindTransitionalServer, serverRequest } from "../core/client/src/runtime/transitional/index.js";
import {
  getBrowserEngineSnapshot,
  publishBrowserPluginAttach,
  refreshBrowserEngine,
  useBrowserPluginAttach,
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
  readMobileCommodoreId,
  readZoneCommodore,
  replaceCommodoreList,
  replaceSidebarOrder,
  selectMobileCommodore,
  setZoneCommodore,
  useCommodoreList,
  useMobileCommodoreSelection,
  useSidebarOrder,
} from "../features/commodore/client/commodore-list.js";
import { getT as getCommodoreT } from "../features/commodore/client/i18n/index.js";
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
import { installCommodoreState } from "../features/commodore/client/commodore-state.js";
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
import type { CommodoreClientDeps } from "../features/commodore/client/deps.js";
import { rememberSeen } from "../features/onboarding/client/seen-store.js";
import {
  getGlobalSettingsStoreState,
  hydrateGlobalSettings,
  isSavingGlobalSettingsField,
  setGlobalSettingsField,
  useGlobalSettingsStore,
} from "../features/settings/client/global-settings-store.js";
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
    sideBarDoubleClickOpen: false,
    lightMotion: false,
    avatarFuzz: 1.05,
    commodoreComposerChipsExpanded: false,
    commanderSort: null,
    commanderFolds: null,
    commanderKeepExpanded: null,
    commanderShowSettled: null,
    conversationView: null,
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
      bindTransitionalServer(null)();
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
    bindTransitionalServer(store);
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
    bindTransitionalServer(storeA);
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

    bindTransitionalServer(storeA);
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
    const viewA: GlobalPluginsView = { plugins: ["alpha@market"], objectiveExcluded: [], installedBy: {} };
    const viewB: GlobalPluginsView = { plugins: ["beta@market"], objectiveExcluded: [], installedBy: {} };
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
      fetch: (path: string, init?: RequestInit) => serverRequest(path.startsWith("/api/v1") ? path : `/api/v1${path}`, init),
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

    bindTransitionalServer(storeA);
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
    deferredMutateA.resolve(Response.json({ plugins: ["late-alpha@market"], objectiveExcluded: [], installedBy: {} }));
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

    bindTransitionalServer(storeA);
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

    bindTransitionalServer(storeA);
    act(() => {
      setCommodoreMapMode("comm-shared", "map");
      setCommodoreMapSelection("comm-shared", "intel");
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
      setCommodoreMapSelection("comm-shared", "intel");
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
    bindTransitionalServer(storeA);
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
    bindTransitionalServer(storeB);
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
    bindTransitionalServer(storeA);
    renderComposer();
    expect(host.querySelector<HTMLElement>('[role="textbox"]')?.textContent).toBe("Alpha unsent draft");
    expect(host.innerHTML).toContain("alpha.png");
    expect(host.innerHTML).not.toContain("beta.png");
  });

  it("retains settings:global per server, immediately re-applies document fonts/shortcuts/theme on switch, and isolates in-flight saves", async () => {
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
      bindTransitionalServer(storeA);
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

  it("retains commodore:list per server and stores fleet.mobile.commodore in per-server storage across A -> B -> A", () => {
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
      mobile: useMobileCommodoreSelection(),
    }));

    // Populate Server A
    act(() => {
      bindTransitionalServer(storeA);
      replaceCommodoreList([makeCommodore("comm-a1", "Alpha One"), makeCommodore("comm-a2", "Alpha Two")]);
      replaceSidebarOrder(["comm-a2", "comm-a1"]);
      setZoneCommodore("comm-a2");
      selectMobileCommodore("comm-a2");
    });
    expect(probe.current().list.map((c) => c.commodoreId)).toEqual(["comm-a1", "comm-a2"]);
    expect(probe.current().order).toEqual(["comm-a2", "comm-a1"]);
    expect(probe.current().mobile).toBe("comm-a2");
    expect(storeA.storage.get("fleet.mobile.commodore")).toBe("comm-a2");

    // Switch A -> B: B starts empty and never sees A's commodores, order, zone, or mobile selection
    act(() => {
      switchTo(storeB);
    });
    expect(commodoreListLoaded()).toBe(false);
    expect(readCommodoreList()).toEqual([]);
    expect(readZoneCommodore()).toBeNull();
    expect(readMobileCommodoreId()).toBeNull();
    expect(probe.current()).toEqual({ list: [], order: [], mobile: null });

    // Populate Server B with its own list: B's forgetMissingMobileCommodore must NOT erase A's saved mobile selection
    act(() => {
      replaceCommodoreList([makeCommodore("comm-b1", "Beta One")]);
      replaceSidebarOrder(["comm-b1"]);
      setZoneCommodore("comm-b1");
      selectMobileCommodore("comm-b1");
    });
    expect(storeB.storage.get("fleet.mobile.commodore")).toBe("comm-b1");
    expect(storeA.storage.get("fleet.mobile.commodore")).toBe("comm-a2");

    // Switch B -> A: A's list, sidebar order, zone, and mobile selection return immediately
    act(() => {
      switchTo(storeA);
    });
    expect(commodoreListLoaded()).toBe(true);
    expect(probe.current().list.map((c) => c.commodoreId)).toEqual(["comm-a1", "comm-a2"]);
    expect(probe.current().order).toEqual(["comm-a2", "comm-a1"]);
    expect(readZoneCommodore()).toBe("comm-a2");
    expect(probe.current().mobile).toBe("comm-a2");

    // Cold reload of Server A on the same ScreenStorage restores fleet.mobile.commodore from A's server storage
    storeA.dispose();
    const storeAReloaded = makeServer("srv-a", () => new Response(null, { status: 404 }));
    act(() => {
      switchTo(storeAReloaded);
      replaceCommodoreList([makeCommodore("comm-a1", "Alpha One"), makeCommodore("comm-a2", "Alpha Two")]);
    });
    expect(readMobileCommodoreId()).toBe("comm-a2");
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
        fetch: (path: string, init?: RequestInit) => serverRequest(path.startsWith("/api/v1") ? path : `/api/v1/${path.replace(/^\/+/, "")}`, init),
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
    bindTransitionalServer(storeA);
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
});
