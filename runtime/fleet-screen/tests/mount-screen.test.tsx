// @vitest-environment jsdom
import { getFleetLead } from "../core/client/src/runtime/fleet.js";
import { act } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appMock = vi.hoisted(() => ({
  useRealApp: false,
  renders: [] as Array<{ readonly leadId: string | null; readonly hasManaged: boolean }>,
  mounts: 0,
  unmounts: 0,
  registry: null as import("../core/client/src/runtime/server-store.js").ServerStoreRegistry | null,
}));

vi.mock("../features/workbench/client/workbench.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/workbench/client/workbench.js")>();
  const { ConsoleHelpMenu } = await import("../core/client/src/chrome/components/command-band-system-cluster.js");
  return {
    ...actual,
    ObjectiveRecords: (props: Parameters<typeof actual.ObjectiveRecords>[0]) => {
      if (!appMock.useRealApp) return <actual.ObjectiveRecords {...props} />;
      return (
        <div data-testid="real-app-workspace">
          <ConsoleHelpMenu />
        </div>
      );
    },
  };
});

vi.mock("../core/client/src/app/app.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/app/app.js")>();
  const { useEffect } = await import("react");
  const { useConsoleState } = await import("../core/client/src/hooks/use-store.js");
  const { useFleetLead } = await import("../core/client/src/runtime/fleet.js");
  const { useOptionalServerRegistry } = await import("../core/client/src/runtime/screen-context.js");
  return {
    ...actual,
    App: (props: { readonly managed?: unknown; readonly stopOverlayOpen?: boolean }) => {
      const leadId = useFleetLead()?.id ?? null;
      appMock.renders.push({ leadId, hasManaged: Boolean(props.managed) });
      appMock.registry = useOptionalServerRegistry();
      useEffect(() => {
        appMock.mounts += 1;
        return () => { appMock.unmounts += 1; };
      }, []);
      if (appMock.useRealApp) {
        return <actual.App managed={props.managed as never} stopOverlayOpen={props.stopOverlayOpen} />;
      }
      const location = useLocation();
      const consoleState = useConsoleState();
      const linkDown = consoleState.connection !== "live" && consoleState.connectionLostAt !== null;
      return (
        <div
          data-testid="real-app-mount"
          data-fleet-lead={leadId ?? ""}
          data-pathname={location.pathname}
        >
          {linkDown ? <div className="console-link-banner" role="status">reconnecting</div> : null}
          <ul data-testid="objective-titles">
            {consoleState.objectiveRecords.map((rec) => <li key={rec.id}>{rec.title}</li>)}
          </ul>
          <Routes>
            <Route path={actual.SCREEN_ROUTE_PATHS.root} element={<span data-testid="matched-route">root</span>} />
            <Route path={actual.SCREEN_ROUTE_PATHS.objectives} element={<span data-testid="matched-route">objectives</span>} />
            <Route path={actual.SCREEN_ROUTE_PATHS.settings} element={<span data-testid="matched-route">settings</span>} />
          </Routes>
        </div>
      );
    },
  };
});

vi.mock("../core/client/src/integration/feature-registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/integration/feature-registry.js")>();
  const EMPTY_CLUSTERS: readonly never[] = [];
  const stubClusterSource = { subscribe: () => () => undefined, get: () => EMPTY_CLUSTERS };
  const stubRegistry = {
    objectives: {},
    theWorld: { isEnabled: () => false, subscribeEnabled: () => () => undefined, isActive: () => false, subscribeActive: () => () => undefined, getContext: () => "console", subscribeContext: () => () => undefined, isLoaded: () => false, subscribeLoaded: () => () => undefined, suspend: () => undefined, unload: () => undefined, toggleShortcut: () => undefined, open: () => undefined, close: () => undefined },
    install: () => () => undefined,
    commodore: {},
    providers: [],
    objectiveRecordKinds: [],
    settingsSections: [],
    notificationKinds: [],
    railPanels: [],
    railEntries: [],
    panes: [],
    persistentComponents: [],
    conversationSurfaces: [],
    floatingWidgets: [],
    commandBandEntries: [],
    sidebarTopEntries: [],
    sidebarFooterEntries: [],
    composerTopEntries: [],
    expandedSurfaces: [],
    objectiveRecordCaptionContributions: [],
    theaterContributions: [],
    theaterInboxSections: [],
    objectiveRecordClusters: stubClusterSource,
    archiveSections: [],
  };
  return {
    ...actual,
    loadFeatureRegistry: async () => (appMock.useRealApp ? actual.loadFeatureRegistry() : stubRegistry),
  };
});

import type { MountScreen, ServerManagement } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { ALL_SCREEN_ROUTE_PATHS } from "../core/client/src/app/app.js";
import { BOOT_STATUS_REVEAL_DELAY_MS } from "../core/client/src/app/mount-screen.js";
import { getStoredPaneWidth } from "../core/client/src/chrome/pane/pane-width-store.js";
import { readStoredOuterWidth } from "../core/client/src/chrome/rail/pane-width.js";
import { getRailStoreSnapshot } from "../core/client/src/chrome/rail/rail-store.js";
import { getConsoleRouteBase, navigateConsoleRoute } from "../core/client/src/integration/console-location.js";
import { createFakeScreenSlots, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import {
  getScreenStorage,
  isScreenStorageNotBoundError,
} from "../core/client/src/runtime/screen-runtime.js";

import { __resetStageViewStoreForTests, getActiveStageViewId } from "../features/workbench/client/conversation/stage-view-store.js";
import { getRequestedModelsSection, MODELS_STAGE_ID } from "../features/models/client/models-page-nav.js";
import { closeCommandBoard, isCommandBoardOpen, openCommandBoard } from "../features/flow/client/command-board-store.js";
import { bindAdmiralChat } from "../features/admiral/client/admiral-state.js";
import { closeConversationSurface, getConversationSurface, openConversationSurface } from "../features/workbench/client/conversation/conversation-surface-store.js";
import { replaceCommodoreList } from "../features/commodore/client/commodore-list.js";
import { connectTaskforceConversation } from "../features/commodore/client/taskforce/nav.js";
import { REQUEST_GATE_FIRST_PAINT_QUIET_MS } from "../core/client/src/runtime/request-gate.js";
import { getConversationMachine } from "../core/client/src/runtime/conversation-machine.js";
import { getServerConsoleState, setServerConsoleState } from "../core/client/src/integration/store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushUi(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

describe("mountScreen thin vertical slice", () => {
  let root: HTMLDivElement;
  let activeHandle: ReturnType<MountScreen> | null = null;
  let warnSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(() => {
    appMock.useRealApp = false;
    appMock.renders = [];
    appMock.mounts = 0;
    appMock.unmounts = 0;
    appMock.registry = null;
    activeHandle = null;
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    window.history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);
    // Frames run at once, but a frame asked for inside a frame waits: an avatar's render loop would otherwise never return.
    let inFrame = false;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      if (inFrame) return window.setTimeout(() => cb(performance.now()), 16);
      inFrame = true;
      try { cb(0); } finally { inFrame = false; }
      return 1;
    });
  });

  afterEach(() => {
    if (activeHandle) {
      const closing = activeHandle;
      activeHandle = null;
      act(() => { closing.unmount(); });
    }
    const popupFallbackWarnings = (warnSpy?.mock.calls ?? []).filter((args: readonly unknown[]) =>
      args.some((arg: unknown) => typeof arg === "string" && arg.toLowerCase().includes("popup")),
    );
    warnSpy?.mockRestore();
    warnSpy = null;
    expect(popupFallbackWarnings).toEqual([]);
    root.remove();
    window.history.replaceState(null, "", "/");
    document.documentElement.removeAttribute("style");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setServerConsoleState(getFleetLead(), {
      bootstrapped: false,
      objectiveRecords: [],
      objectiveRecordsHydrated: false,
      connection: "connecting",
      connectionLostAt: null,
      releaseNotes: [],
      releaseNotesLoading: false,
      releaseNotesLocale: null,
      whatsNewOpen: false,
      fleetAtAGlanceOpen: false,
      featureCardsReplayOpen: false,
      onboardingOpen: false,
    });
    appMock.useRealApp = false;
  });

  function mount(slots: Parameters<MountScreen>[1]): ReturnType<MountScreen> {
    let handle!: ReturnType<MountScreen>;
    act(() => { handle = mountScreen(root, slots); });
    activeHandle = handle;
    return handle;
  }

  function unmountActive(): void {
    if (!activeHandle) return;
    const closing = activeHandle;
    activeHandle = null;
    act(() => { closing.unmount(); });
  }

  it("keeps all screen route paths clear of relay (/s), API (/api) and bundle (/assets) prefixes", () => {
    const reservedPrefix = /^\/(?:s|api|assets)(?:\/|$)/i;
    expect(ALL_SCREEN_ROUTE_PATHS.length).toBeGreaterThan(0);
    for (const routePath of ALL_SCREEN_ROUTE_PATHS) {
      expect(routePath.startsWith("/")).toBe(true);
      expect(reservedPrefix.test(routePath)).toBe(false);
    }
  });

  it("matches MountScreen contract and boots 0-connection state with setLocale and signalReady", async () => {
    const fn: MountScreen = mountScreen;
    const addMock = vi.fn(async () => ({ ok: true as const, id: "srv-new" }));
    const manage: ServerManagement = {
      add: addMock,
      forget: async () => undefined,
      rename: async () => undefined,
      onExternalAdd: null,
    };
    const bundle = createFakeScreenSlots({
      connections: [],
      home: null,
      manage,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    act(() => { activeHandle = fn(root, bundle.slots); });
    await flushUi();

    expect(bundle.shell.locales[0]).toBe("ko");
    expect(bundle.shell.getSignalReadyCalls()).toBeGreaterThanOrEqual(1);
    expect(root.querySelector('[data-screen-state="empty"]')).not.toBeNull();
    expect(root.textContent).toContain("연결된 Fleet Console이 없습니다");

    unmountActive();
  });

  it("opens the Models page when Desktop Companion asks the main window for it, and keeps commodore focus requests on conversations", async () => {
    const bundle = createFakeScreenSlots();
    let focus: Parameters<NonNullable<NonNullable<typeof bundle.slots.shell.companion>["onFocusCommodore"]>>[0] | null = null;
    const companion: NonNullable<typeof bundle.slots.shell.companion> = {
      enabled: { get: () => true, subscribe: () => () => {} },
      setEnabled: () => {},
      enter: () => {},
      onFocusCommodore: (listener) => { focus = listener; return () => { focus = null; }; },
    };
    mount({ ...bundle.slots, shell: { ...bundle.slots.shell, companion } });
    await flushUi();
    expect(focus).not.toBeNull();
    expect(getActiveStageViewId()).toBeNull();
    // A plain commodore focus (no screen) never opens the Models page.
    act(() => { focus!("0f1d2c3b-4a59-4687-9a1b-2c3d4e5f6a7b", null, null, null); });
    expect(getActiveStageViewId()).toBeNull();

    const before = getRequestedModelsSection().revision;
    act(() => { focus!(null, null, null, { surface: "models", section: "providers" }); });
    expect(getActiveStageViewId()).toBe(MODELS_STAGE_ID);
    expect(getRequestedModelsSection()).toEqual({ section: "providers", revision: before + 1 });

    // 제독은 보던 화면을 바꾸지 않고 그 위의 대화창으로 열린다.
    const openAdmiralChat = vi.fn();
    const unbindAdmiralChat = bindAdmiralChat(openAdmiralChat);
    const stageBefore = getConversationSurface();
    act(() => { focus!(null, null, null, { surface: "admiral" }); });
    unbindAdmiralChat();
    expect(openAdmiralChat).toHaveBeenCalledOnce();
    expect(getActiveStageViewId()).toBe(MODELS_STAGE_ID);
    expect(getConversationSurface()).toBe(stageBefore);

    const taskforceId = "f2878677-5f2f-4c08-859f-06731367fe32";
    const disconnectTaskforce = connectTaskforceConversation({ open: openConversationSurface, close: () => {} } as never);
    act(() => { focus!(null, null, null, { surface: "taskforce", taskforceId }); });
    disconnectTaskforce();
    expect(getActiveStageViewId()).toBeNull();
    expect(getConversationSurface()).toMatchObject({ surfaceId: "taskforce", params: { taskforceId } });
    act(() => { focus!(null, null, null, { surface: "models" }); });

    // Focusing an objective from Companion closes Models/Command Board/Commodore chat and lands on that objective.
    const targetCommodoreId = "0f1d2c3b-4a59-4687-9a1b-2c3d4e5f6a7b";
    const targetObjectiveId = "obj-target-1";
    act(() => {
      setServerConsoleState(getFleetLead(), {
        objectiveRecords: [{
          id: targetObjectiveId,
          commodoreId: targetCommodoreId,
          theaterId: "th-1",
          title: "Target objective",
          type: "agent",
          pluginId: null,
          parentObjectiveId: null,
          session: null,
          ts: { createdAt: 1, updatedAt: 1 },
        } as never],
      });
      openConversationSurface("commodore", { commodoreId: targetCommodoreId }, getFleetLead());
    });
    expect(getConversationSurface()?.surfaceId).toBe("commodore");
    act(() => { focus!(targetCommodoreId, targetObjectiveId, null, null); });
    expect(getActiveStageViewId()).toBeNull();
    expect(getConversationSurface()).toBeNull();
    expect(getServerConsoleState(getFleetLead()).activeObjectiveId).toBe(targetObjectiveId);

    act(() => { openCommandBoard(); });
    expect(isCommandBoardOpen()).toBe(true);
    act(() => { focus!(targetCommodoreId, targetObjectiveId, null, null); });
    // Flow is the chat window's page, so the center can move without closing it.
    expect(isCommandBoardOpen()).toBe(true);
    expect(getServerConsoleState(getFleetLead()).activeObjectiveId).toBe(targetObjectiveId);

    unmountActive();
    closeCommandBoard();
    closeConversationSurface();
    __resetStageViewStoreForTests();
  });

  it("handles shell.onBrowserOpenHandoff by exiting overlays, focusing the conversation, and opening the browser of the machine that sent it", async () => {
    const home = createFakeServerConnection();
    const sender = createFakeServerConnection({ id: "srv-ssh", kind: "remote", accessPath: "ssh" });
    const bundle = createFakeScreenSlots({ connections: [home, sender], withPages: true });
    let handoff: Parameters<NonNullable<typeof bundle.slots.shell.onBrowserOpenHandoff>>[0] | null = null;
    mount({
      ...bundle.slots,
      shell: {
        ...bundle.slots.shell,
        onBrowserOpenHandoff: (listener) => {
          handoff = listener;
          return () => { handoff = null; };
        },
      },
    });
    await flushUi();
    expect(handoff).not.toBeNull();

    const targetCommodoreId = "0f1d2c3b-4a59-4687-9a1b-2c3d4e5f6a7b";
    const targetObjectiveId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const machine = appMock.registry!.get(sender.id)!;
    const browserSurface = { connectionId: sender.id, surfaceId: "global" };

    // The machine that sent it is enough: nothing of it has been read yet.
    act(() => { handoff!({ connectionId: sender.id, commodoreId: targetCommodoreId }); });
    expect(bundle.pages!.openedWindows).toEqual([browserSurface]);
    expect(bundle.pages!.selectedSpaces.at(-1)?.surface).toEqual(browserSurface);
    closeConversationSurface();

    act(() => {
      replaceCommodoreList([{ commodoreId: targetCommodoreId, label: "Sender", theaters: [] } as never], machine);
      setServerConsoleState(machine, {
        objectiveRecords: [{
          id: targetObjectiveId,
          commodoreId: targetCommodoreId,
          theaterId: "th-1",
          title: "Browser handoff objective",
          type: "agent",
          pluginId: null,
          parentObjectiveId: null,
          session: null,
          ts: { createdAt: 1, updatedAt: 1 },
        } as never],
      });
      openCommandBoard();
    });
    expect(isCommandBoardOpen()).toBe(true);

    act(() => {
      handoff!({
        connectionId: sender.id,
        commodoreId: targetCommodoreId,
        objectiveId: targetObjectiveId,
      });
    });

    expect(isCommandBoardOpen()).toBe(true);
    expect(getServerConsoleState(machine).activeObjectiveId).toBe(targetObjectiveId);
    expect(bundle.pages!.selectedSpaces.at(-1)).toEqual({
      surface: browserSurface,
      spaceId: `commodore:${targetCommodoreId}`,
    });
    expect(bundle.pages!.openedWindows).toEqual([browserSurface, browserSurface]);

    unmountActive();
    closeCommandBoard();
    closeConversationSurface();
    __resetStageViewStoreForTests();
  });

  it("covers the screen for a stopped lead only when no other machine of the fleet is reachable", async () => {
    const home = createFakeServerConnection({ status: "closed" });
    const box = createFakeServerConnection({ id: "srv-ssh", kind: "remote", accessPath: "ssh" });
    mount(createFakeScreenSlots({ connections: [home, box] }).slots);
    await flushUi();
    expect(root.querySelector('[data-testid="real-app-mount"]')).not.toBeNull();
    expect(root.querySelector(".screen-stop-overlay")).toBeNull();
    act(() => { box.status.set("closed"); });
    expect(root.querySelector('[data-screen-state="closed"]')).not.toBeNull();
    unmountActive();
  });

  it("reads real theme CSS tokens as sRGB hex (#rrggbb/#rrggbbaa) and skips or omits unset tokens", async () => {
    const docStyle = document.documentElement.style;

    // 0) When required tokens are unset/empty, setAppearance is NOT called (never sends empty strings)
    const emptyBundle = createFakeScreenSlots({
      connections: [],
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });
    window.history.replaceState(null, "", "/console/");
    mount(emptyBundle.slots);
    await flushUi();
    expect(emptyBundle.shell.appearances).toEqual([]);
    unmountActive();

    // 1) Converts oklch() tokens (from theme.css) to #rrggbb / #rrggbbaa,
    // mapping --canvas-abyss -> background/surfaces.bg and --ink-abyss -> surfaces.bgDeep.
    docStyle.setProperty("--ink-abyss", "oklch(15% 0 0)");
    docStyle.setProperty("--canvas-abyss", "oklch(18.2% 0 0)");
    docStyle.setProperty("--surface-panel", "oklch(21.8% 0 0)");
    docStyle.setProperty("--dialog-scrim", "oklch(6% 0 0 / 26%)");
    docStyle.setProperty("--text-primary", "oklch(97% 0 0)");

    const fullBundle = createFakeScreenSlots({
      connections: [],
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    window.history.replaceState(null, "", "/");
    mount(fullBundle.slots);
    await flushUi();

    const fullAppearance = fullBundle.shell.appearances.at(-1);
    expect(fullAppearance).toEqual({
      scheme: "dark",
      background: "#121212",
      foreground: "#f5f5f5",
      surfaces: {
        bg: "#121212",
        bgDeep: "#0b0b0b",
        surface: "#1a1a1a",
        scrim: "#01010142",
      },
    });
    unmountActive();

    // 2) If scrim is missing/empty while bg & foreground are valid, omit optional surfaces rather than passing invalid hex
    docStyle.removeProperty("--dialog-scrim");
    const partialBundle = createFakeScreenSlots({
      connections: [],
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    mount(partialBundle.slots);
    await flushUi();
    expect(partialBundle.shell.appearances.at(-1)).toEqual({
      scheme: "dark",
      background: "#121212",
      foreground: "#f5f5f5",
    });
    unmountActive();
  });

  it("hydrates locale, sidebar widths, rail active panel, and notification preferences strictly from shell.storage with zero pre-mount or localStorage reads", async () => {
    // Before mountScreen, unbound transitional storage throws rather than falling back to localStorage.
    let thrown: unknown = null;
    try { getScreenStorage(); } catch (error) { thrown = error; }
    expect(isScreenStorageNotBoundError(thrown)).toBe(true);

    const localGetSpy = vi.fn(() => { throw new Error("localStorage.getItem must not be called when shell.storage is bound"); });
    const localSetSpy = vi.fn(() => { throw new Error("localStorage.setItem must not be called when shell.storage is bound"); });
    vi.stubGlobal("localStorage", {
      getItem: localGetSpy,
      setItem: localSetSpy,
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    });

    const conn = createFakeServerConnection({
      id: "srv-storage",
      kind: "home",
      label: "Storage Server",
      status: "open",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const bundle = createFakeScreenSlots({
      connections: [conn],
      routeBase: "",
      withWindow: false,
      storageInitial: {
        "fleet-console.locale": "ko",
        "fleet-console.rail.outerWidth": "412",
        "fleet-console.pane.width.files": "360",
        "c:srv-storage:fleet-console.rail.activePanelId": "git",
        "fleet-console.notificationPreferences": JSON.stringify({
          version: 1,
          preferences: { globalMute: true, dnd: false, mutedTheaterIds: {} },
        }),
      },
    });

    // Zero reads on shell.storage before mountScreen
    expect(bundle.storage.reads).toEqual([]);

    mount(bundle.slots);
    await flushUi();

    expect(bundle.shell.locales[0]).toBe("ko");
    expect(readStoredOuterWidth(null)).toBe(412);
    expect(getStoredPaneWidth("files")).toBe(360);
    expect(getRailStoreSnapshot().activePanelId).toBe("git");
    expect(getServerConsoleState(getFleetLead()).notificationPreferences.globalMute).toBe(true);
    expect(localGetSpy).not.toHaveBeenCalled();
    expect(localSetSpy).not.toHaveBeenCalled();
    expect(bundle.storage.reads.length).toBeGreaterThan(0);

    unmountActive();
  });

  it("suppresses connecting/loading boot cards when boot finishes within 100ms, and reveals connecting card only after the grace delay", async () => {
    vi.useFakeTimers();
    const seenBootCards: string[] = [];
    const observer = new MutationObserver(() => {
      for (const state of ["connecting", "loading"]) {
        if (root.querySelector(`[data-screen-state="${state}"]`)) seenBootCards.push(state);
      }
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true });

    const fastConn = createFakeServerConnection({
      id: "srv-fast",
      kind: "home",
      label: "Fast Server",
      status: "connecting",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const fastBundle = createFakeScreenSlots({
      connections: [fastConn],
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(fastBundle.slots);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    act(() => { fastConn.status.set("open"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    expect(seenBootCards).toEqual([]);
    expect(root.querySelector('[data-testid="real-app-mount"]')).not.toBeNull();
    observer.disconnect();
    unmountActive();

    // Slow connecting (> BOOT_STATUS_REVEAL_DELAY_MS) DOES reveal the card
    const slowConn = createFakeServerConnection({
      id: "srv-slow",
      kind: "remote",
      label: "Slow Server",
      status: "connecting",
    });
    const slowBundle = createFakeScreenSlots({
      connections: [slowConn],
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    mount(slowBundle.slots);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(root.querySelector('[data-screen-state="connecting"]')).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(BOOT_STATUS_REVEAL_DELAY_MS); });
    expect(root.querySelector('[data-screen-state="connecting"]')).not.toBeNull();
    expect(root.textContent).toContain("Connecting…");
    unmountActive();
  });

  it("mounts BrowserRouter and history writes under both root routeBase (\"\") and \"/console\"", async () => {
    const makeOpenConn = () => createFakeServerConnection({
      id: "srv-route",
      kind: "home",
      label: "Route Server",
      status: "open",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });

    // 1) routeBase === "" (Desktop app origin root)
    window.history.replaceState(null, "", "/");
    const rootBundle = createFakeScreenSlots({
      connections: [makeOpenConn()],
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    mount(rootBundle.slots);
    await flushUi();

    expect(getConsoleRouteBase()).toBe("");
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-pathname")).toBe("/");
    expect(root.querySelector('[data-testid="matched-route"]')?.textContent).toBe("root");
    act(() => { navigateConsoleRoute("/settings", "?section=general"); });
    expect(window.location.pathname).toBe("/settings");
    expect(window.location.search).toBe("?section=general");
    unmountActive();

    // 2) routeBase === "/console" (Web)
    window.history.replaceState(null, "", "/console/objectives");
    const consoleBundle = createFakeScreenSlots({
      connections: [makeOpenConn()],
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });
    mount(consoleBundle.slots);
    await flushUi();

    expect(getConsoleRouteBase()).toBe("/console");
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-pathname")).toBe("/objectives");
    expect(root.querySelector('[data-testid="matched-route"]')?.textContent).toBe("objectives");
    act(() => { navigateConsoleRoute("/settings", "?section=general"); });
    expect(window.location.pathname).toBe("/console/settings");
    expect(window.location.search).toBe("?section=general");

    unmountActive();
    expect(getConsoleRouteBase()).toBe("");
  });

  it("renders all six ConnectionStatus states, supports Check again on incompatible, enforces user-only reopen(), shows mount-local readonly notice, and mounts App on open/reconnecting", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/console/objectives");
    let stayIncompatibleOnReopen = true;
    const conn = createFakeServerConnection({
      id: "srv-1",
      kind: "remote",
      label: "Lab Mac",
      detail: "Office",
      status: "connecting",
      contract: null,
      autoOpenOnReopen: false,
      onReopen: (fromStatus) => {
        if (fromStatus === "incompatible" && stayIncompatibleOnReopen) return;
        conn.status.set("connecting");
      },
      onRequest: (path) => {
        if (path === "/api/v1/write-test") {
          return new Response(JSON.stringify({ error: "monitoring_read_only" }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (path.startsWith("/api/v1/objectives/records")) {
          return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        }
        if (path.startsWith("/api/v1/status")) {
          return new Response(JSON.stringify({
            name: "Lab Mac", workspaces: 0, version: "1.0.0", channel: "stable",
            updateAvailable: false, port: 4173, portMode: "dynamic",
            requestedPort: null, effectivePort: 4173, portHonored: true,
          }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const addMock = vi.fn(async () => ({ ok: true as const, id: "srv-1" }));
    const manage: ServerManagement = {
      add: addMock,
      forget: async () => undefined,
      rename: async () => undefined,
      onExternalAdd: null,
    };
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: null,
      manage,
      routeBase: "/console",
      withWindow: true,
      withManaged: true,
      popupRoot,
      storageInitial: { "fleet-console.locale": "en" },
    });
    bundle.shell.titleBarCutouts.set({
      bandHeight: 52,
      leading: { width: 78, height: 38 },
      trailing: { width: 138, height: 32 },
    });
    document.documentElement.style.setProperty("--ink-abyss", "#0b0d12");
    document.documentElement.style.setProperty("--canvas-abyss", "#08090d");
    document.documentElement.style.setProperty("--surface-panel", "#141821");
    document.documentElement.style.setProperty("--dialog-scrim", "rgb(0 0 0 / 26%)");
    document.documentElement.style.setProperty("--text-primary", "#eceae4");

    mount(bundle.slots);
    // First flush featureRegistry load so ActiveServerAppHost mounts in `connecting`, then advance past grace delay.
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(BOOT_STATUS_REVEAL_DELAY_MS + 50); });

    // 1) connecting (after grace delay)
    expect(root.querySelector('[data-screen-state="connecting"]')).not.toBeNull();
    expect(root.textContent).toContain("Connecting…");
    expect(bundle.shell.titleBarBands).toContain(52);
    expect(document.documentElement.dataset.windowDrag).toBe("true");
    expect(document.documentElement.style.getPropertyValue("--titlebar-leading-width")).toBe("78px");
    expect(document.documentElement.style.getPropertyValue("--titlebar-trailing-width")).toBe("138px");

    // 2) incompatible (null contract => update-server guidance + Check again button, NOT a blank screen)
    act(() => { conn.status.set("incompatible"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(root.querySelector('[data-screen-state="incompatible"]')).not.toBeNull();
    expect(root.textContent).toContain("Update Fleet on Lab Mac");
    const checkAgainBtn = root.querySelector<HTMLButtonElement>('button[data-action="check-again"]');
    expect(checkAgainBtn).not.toBeNull();
    expect(checkAgainBtn!.textContent).toBe("Check again");
    expect(checkAgainBtn!.disabled).toBe(false);

    // Click Check again while server stays incompatible => invokes reopen(), disables briefly against double-click, then re-enables
    act(() => { checkAgainBtn!.click(); });
    expect(conn.reopenCalls).toBe(1);
    expect(checkAgainBtn!.disabled).toBe(true);
    act(() => { checkAgainBtn!.click(); });
    expect(conn.reopenCalls).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_050); });
    expect(checkAgainBtn!.disabled).toBe(false);

    // incompatible with newer server major => update-screen guidance
    act(() => {
      conn.contract.set({
        contract: { major: 99, minor: 0 },
        server: { id: "s1", version: "99.0.0" },
        capabilities: [],
      });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(root.textContent).toContain("Update this app");

    // 3) unauthorized => re-pair prompt
    act(() => { conn.status.set("unauthorized"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(root.querySelector('[data-screen-state="unauthorized"]')).not.toBeNull();
    expect(root.textContent).toContain("Reconnect with a new access link");

    // 4) closed => user-only reopen()
    stayIncompatibleOnReopen = false;
    act(() => { conn.status.set("closed"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(root.querySelector('[data-screen-state="closed"]')).not.toBeNull();
    expect(conn.reopenCalls).toBe(1);
    const reconnectBtn = root.querySelector<HTMLButtonElement>('[data-screen-state="closed"] button.screen-server-btn');
    expect(reconnectBtn).not.toBeNull();
    act(() => { reconnectBtn!.click(); });
    expect(conn.reopenCalls).toBe(2);
    expect(conn.status.get()).toBe("connecting");

    // 5) open => mounts real App with managed in its fleet and opens SSE stream
    act(() => { conn.status.set("open"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const mountedApp = root.querySelector('[data-testid="real-app-mount"]');
    expect(mountedApp).not.toBeNull();
    expect(root.querySelector(".screen-server-bar")).toBeNull();
    expect(mountedApp?.getAttribute("data-fleet-lead")).toBe("srv-1");
    expect(mountedApp?.getAttribute("data-pathname")).toBe("/objectives");
    expect(appMock.renders.at(-1)).toEqual({ leadId: "srv-1", hasManaged: true });
    expect(conn.openStreams.size).toBeGreaterThan(0);
    expect(bundle.shell.appearances.length).toBeGreaterThanOrEqual(1);

    // Mount-local monitoring_read_only notice (no window CustomEvent needed)
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    await act(async () => {
      await getFleetLead()!.request("/api/v1/write-test", { method: "POST" }).catch(() => undefined);
    });
    expect(root.querySelector(".screen-readonly-notice")?.textContent).toContain("read-only (monitoring)");
    expect(dispatchSpy.mock.calls.some(([ev]) => ev.type === "fleet-screen:monitoring-readonly")).toBe(false);
    act(() => {
      root.querySelector<HTMLButtonElement>(".screen-readonly-notice button")?.click();
    });
    expect(root.querySelector(".screen-readonly-notice")).toBeNull();
    dispatchSpy.mockRestore();

    // 6) reconnecting => keeps App mounted (never asks to re-pair)
    act(() => { conn.status.set("reconnecting"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(root.querySelector('[data-testid="real-app-mount"]')).not.toBeNull();
    expect(root.querySelector('[data-screen-state="unauthorized"]')).toBeNull();

    // Unmount cleans up streams and DOM markers
    unmountActive();
    expect(conn.openStreams.size).toBe(0);
    expect(document.documentElement.dataset.windowDrag).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--titlebar-leading-width")).toBe("");
    popupRoot.remove();
  });

  it("streams every machine of the fleet from boot, keeps the fleet live behind another fleet without mixing their updates, and closes all streams on unmount", async () => {
    const alphaTask = {
      id: "bg-alpha-obj",
      commodoreId: "c-a",
      theaterId: "t-a",
      title: "Background Alpha Task",
      ts: { createdAt: 10, updatedAt: 10 },
    };
    let alphaRecords: readonly typeof alphaTask[] = [];
    const makeConn = (id: string, label: string) => createFakeServerConnection({
      id,
      kind: id === "srv-a" ? "home" : "remote",
      ...(id === "srv-ssh" ? { accessPath: "ssh" as const } : {}),
      label,
      status: "open",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: id === "srv-a" ? alphaRecords : [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const connA = makeConn("srv-a", "Alpha");
    const connSsh = makeConn("srv-ssh", "Build box");
    const connB = makeConn("srv-b", "Beta");
    const bundle = createFakeScreenSlots({
      connections: [connA, connSsh, connB],
      home: connA,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(bundle.slots);
    await flushUi();
    // The lead's own requests go out first. The other machines follow once it has been quiet.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, REQUEST_GATE_FIRST_PAINT_QUIET_MS + 50)); });
    expect(connA.openStreams.size).toBe(1);
    expect(connSsh.openStreams.size).toBe(1);
    expect(connB.openStreams.size).toBe(0);

    expect(root.querySelector(".screen-server-bar")).toBeNull();
    expect(appMock.registry).not.toBeNull();
    act(() => { appMock.registry!.openFleet("srv-b"); });
    await flushUi();

    // M1-나: Alpha 함대의 core:sse 스트림은 다른 함대로 가도 닫히지 않고, Beta는 자기 1스트림을 연다.
    expect(connA.openStreams.size).toBe(1);
    expect(connSsh.openStreams.size).toBe(1);
    expect(connB.openStreams.size).toBe(1);
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-fleet-lead")).toBe("srv-b");

    // Beta 함대를 보는 동안 Alpha에 도착한 SSE 갱신은 Alpha 버킷에만 쌓이고 Beta 화면에는 비치지 않는다.
    alphaRecords = [alphaTask];
    act(() => { connA.emitEvent("objective:changed", JSON.stringify({ objectiveRecord: alphaTask })); });
    await flushUi();
    expect(getServerConsoleState(appMock.registry!.get("srv-a")).objectiveRecords.map((rec) => rec.title)).toEqual(["Background Alpha Task"]);
    expect(getServerConsoleState(getFleetLead()).objectiveRecords).toEqual([]);
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).not.toContain("Background Alpha Task");

    // Alpha로 되돌아가면 중복 SSE 열기 없이 백그라운드 갱신이 보인다.
    act(() => { appMock.registry!.openFleet("srv-a"); });
    await flushUi();
    expect(connA.openStreams.size).toBe(1);
    expect(getServerConsoleState(getFleetLead()).objectiveRecords.map((rec) => rec.title)).toContain("Background Alpha Task");
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).toContain("Background Alpha Task");

    unmountActive();
    expect(connA.openStreams.size).toBe(0);
    expect(connSsh.openStreams.size).toBe(0);
    expect(connB.openStreams.size).toBe(0);
  });

  it("revives objective list SSE updates after closed -> reopenByUser() -> open and unauthorized -> re-pair -> open", async () => {
    const conn = createFakeServerConnection({
      id: "srv-recover",
      kind: "remote",
      label: "Recoverable Server",
      status: "open",
      autoOpenOnReopen: false,
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const manage: ServerManagement = {
      add: async () => {
        // Simulate runtime `paired()` returning the same connection id to `open`
        conn.status.set("connecting");
        conn.status.set("open");
        return { ok: true, id: conn.id };
      },
      forget: async () => undefined,
      rename: async () => undefined,
      onExternalAdd: null,
    };
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: null,
      manage,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(bundle.slots);
    await flushUi();
    expect(conn.openStreams.size).toBeGreaterThan(0);

    // 1) open -> closed -> reopenByUser() -> open => new objective:changed frame appears in screen state & DOM
    act(() => { conn.status.set("closed"); });
    await flushUi();
    expect(root.querySelector('[data-screen-state="closed"]')).not.toBeNull();
    const reconnectBtn = root.querySelector<HTMLButtonElement>('[data-screen-state="closed"] button.screen-server-btn');
    act(() => { reconnectBtn!.click(); });
    expect(conn.reopenCalls).toBe(1);
    act(() => { conn.status.set("open"); });
    await flushUi();

    act(() => {
      conn.emitEvent("objective:changed", JSON.stringify({
        objectiveRecord: {
          id: "obj-after-reopen",
          commodoreId: "c1",
          theaterId: "t1",
          title: "Recovered after reopen",
          ts: { createdAt: 1, updatedAt: 1 },
        },
      }));
    });
    await flushUi();
    expect(getServerConsoleState(getFleetLead()).objectiveRecords.map((r) => r.title)).toContain("Recovered after reopen");
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).toContain("Recovered after reopen");

    // 2) open -> unauthorized -> paired() -> open => new objective:changed frame appears in screen state & DOM
    act(() => { conn.status.set("unauthorized"); });
    await flushUi();
    expect(root.querySelector('[data-screen-state="unauthorized"]')).not.toBeNull();
    await act(async () => { await manage.add("fleet://renewed-access-link"); });
    await flushUi();

    act(() => {
      conn.emitEvent("objective:changed", JSON.stringify({
        objectiveRecord: {
          id: "obj-after-repair",
          commodoreId: "c1",
          theaterId: "t1",
          title: "Recovered after re-pair",
          ts: { createdAt: 2, updatedAt: 2 },
        },
      }));
    });
    await flushUi();
    expect(getServerConsoleState(getFleetLead()).objectiveRecords.map((r) => r.title)).toContain("Recovered after re-pair");
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).toContain("Recovered after re-pair");

    unmountActive();
  });

  it("keeps connection banner free of flicker on 200ms wake cycles and surfaces >2s outages", async () => {
    vi.useFakeTimers();

    const conn = createFakeServerConnection({
      id: "srv-wake",
      kind: "home",
      label: "Wake",
      status: "open",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const bundle = createFakeScreenSlots({
      connections: [conn],
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(bundle.slots);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const stream = [...conn.openStreams][0];
    expect(stream).not.toBeUndefined();
    expect(getServerConsoleState(getFleetLead()).connection).toBe("live");

    const flickers: string[] = [];
    const observer = new MutationObserver(() => {
      if (root.querySelector(".console-link-banner")) flickers.push("banner");
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true });

    // Simulate wake: stream drops to connecting and reopens 200ms later
    act(() => { stream!.state.set("connecting"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    act(() => { stream!.state.set("open"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    expect(flickers, "200ms wake must not flicker").toEqual([]);
    expect(getServerConsoleState(getFleetLead()).connection).toBe("live");
    expect(getServerConsoleState(getFleetLead()).connectionLostAt).toBeNull();
    observer.disconnect();

    // Prolonged drop (> 2s) DOES surface banner + connectionLostAt
    act(() => { stream!.state.set("connecting"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(getServerConsoleState(getFleetLead()).connection).toBe("connecting");
    expect(getServerConsoleState(getFleetLead()).connectionLostAt).not.toBeNull();
    expect(root.querySelector(".console-link-banner")).not.toBeNull();

    unmountActive();
    setServerConsoleState(getFleetLead(), { connection: "connecting", connectionLostAt: null, objectiveRecords: [] });
  });

  it("boots real App through mountScreen, resolves bootstrapped after delayed global settings, fetches release notes once, and opens What's New from Help menu", async () => {
    appMock.useRealApp = true;
    window.history.replaceState(null, "", "/console/objectives");
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);

    const requestedPaths: string[] = [];
    const conn = createFakeServerConnection({
      id: "srv-real-boot",
      contract: { contract: { major: 2, minor: 1 }, server: { id: crypto.randomUUID(), version: "1.324.0" }, capabilities: [] },
      kind: "home",
      label: "Real Boot Console",
      status: "open",
      onRequest: async (path) => {
        requestedPaths.push(path);
        if (path === "/api/v1/settings/global") {
          // Deliberately resolve slower than /api/v1/commodore/list to catch bootstrap ordering races.
          await new Promise((resolve) => setTimeout(resolve, 25));
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "ko",
          }), { status: 200 });
        }
        if (path === "/api/v1/commodore/list") {
          return new Response(JSON.stringify({
            commodores: [{ commodoreId: "comm-1", label: "Alpha", theaters: [], run: { phase: "idle" } }],
            order: ["comm-1"],
          }), { status: 200 });
        }
        if (path.startsWith("/api/v1/updates/release-notes")) {
          return new Response(JSON.stringify({
            notes: [{
              version: "1.324.0",
              date: "2026-12-03",
              localizationFallback: false,
              sections: [{
                heading: "Added",
                items: [{ text: "Multi-server foundation", packageTags: ["fleet-console"], product: "fleet-console" }],
              }],
            }],
            sourceRef: "main",
            fetchedAt: 1700000000000,
            stale: false,
          }), { status: 200 });
        }
        if (path.startsWith("/api/v1/objectives/records")) {
          return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        }
        if (path.startsWith("/api/v1/status")) {
          return new Response(JSON.stringify({
            name: "Real Boot Console",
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
        if (path.startsWith("/api/v1/updates/progress")) {
          return new Response(JSON.stringify({ state: "idle" }), { status: 200 });
        }
        if (path.startsWith("/api/v1/models/roster")) {
          return new Response(JSON.stringify({ roster: [] }), { status: 200 });
        }
        if (path === "/api/v1/agent/state") {
          return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
        }
        if (path === "/api/v1/agent/sessions") {
          return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      routeBase: "/console",
      popupRoot,
      storageInitial: { "fleet-console.locale": "ko" },
    });

    // Stub global fetch & jsdom missing DOM APIs (getAnimations/ResizeObserver/EventSource) for real App mount.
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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ requests: [], entries: [], total: 0, revision: 0, plugins: [] }), { status: 200 })));

    mount(bundle.slots);
    // 1) Flush loadFeatureRegistry() -> mounts ActiveServerAppHost and starts /api/v1/settings/global (25ms).
    await flushUi();
    // 2) Wait for delayed /api/v1/settings/global to settle -> mounts real App and runs App boot effects.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    // 3) Flush App's post-mount requests (/api/v1/commodore/list, /api/v1/updates/release-notes, etc.).
    await flushUi();

    // Every boot-time serverRequest fired and state.bootstrapped is true
    expect(getServerConsoleState(getFleetLead()).bootstrapped).toBe(true);
    expect(getServerConsoleState(getFleetLead()).objectiveRecordsHydrated).toBe(true);
    expect(getServerConsoleState(getFleetLead()).releaseNotesLoading).toBe(false);
    expect(getServerConsoleState(getFleetLead()).releaseNotes).toHaveLength(1);
    expect(bundle.shell.getSignalReadyCalls()).toBeGreaterThanOrEqual(1);

    const releaseNotesCalls = requestedPaths.filter((p) => p.startsWith("/api/v1/updates/release-notes"));
    // In StrictMode, mount -> cleanup (abort) -> mount runs twice, but EVERY request must use the hydrated "ko" locale (zero premature "en" calls).
    expect(releaseNotesCalls.length).toBeGreaterThanOrEqual(1);
    expect([...new Set(releaseNotesCalls)]).toEqual(["/api/v1/updates/release-notes?locale=ko"]);
    expect(requestedPaths).toContain("/api/v1/settings/global");
    expect(requestedPaths).toContain("/api/v1/objectives/records");
    expect(requestedPaths).toContain("/api/v1/status");
    expect(requestedPaths).toContain("/api/v1/updates/progress");
    expect(requestedPaths).toContain("/api/v1/commodore/list");
    expect(requestedPaths).toContain("/api/v1/agent/state");
    expect(requestedPaths).toContain("/api/v1/agent/sessions");
    expect(conn.openStreams.size).toBeGreaterThanOrEqual(2);

    // Web (pages === null): .console-layout-frame > .console-area > .console-shell renders with zero browser column DOM.
    const webLayoutFrame = root.querySelector<HTMLElement>(".console-layout-frame");
    expect(webLayoutFrame).not.toBeNull();
    expect(webLayoutFrame?.querySelector(":scope > .console-area > .console-shell")).not.toBeNull();

    // Open Help menu -> verify "새 소식" is enabled -> click -> What's New dialog opens
    const helpBtn = root.querySelector<HTMLButtonElement>("button.command-band-help");
    expect(helpBtn).not.toBeNull();
    act(() => { helpBtn!.click(); });
    await flushUi();

    const menuItems = [...root.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')];
    const whatsNewBtn = menuItems.find((item) => item.textContent?.includes("새 소식") || item.textContent?.includes("What's New"));
    expect(whatsNewBtn).not.toBeUndefined();
    expect(whatsNewBtn!.disabled).toBe(false);

    act(() => { whatsNewBtn!.click(); });
    await flushUi();

    const whatsNewDialog = root.querySelector<HTMLElement>('.whatsnew-overlay[role="dialog"]');
    expect(whatsNewDialog).not.toBeNull();
    expect(whatsNewDialog?.textContent).toContain("v1.324.0");
    expect(whatsNewDialog?.textContent).toContain("Multi-server foundation");

    // Close What's New and verify "한눈에 보기" (also gated on state.bootstrapped) opens from Help menu
    act(() => { root.querySelector<HTMLButtonElement>("button.whatsnew-close")?.click(); });
    await flushUi();
    expect(root.querySelector('.whatsnew-overlay[role="dialog"]')).toBeNull();

    act(() => { helpBtn!.click(); });
    await flushUi();
    const glanceBtn = [...root.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')]
      .find((item) => item.textContent?.includes("한눈에 보기") || item.textContent?.includes("Fleet at a Glance"));
    expect(glanceBtn).not.toBeUndefined();
    act(() => { glanceBtn!.click(); });
    await flushUi();
    expect(document.querySelector('.glance-dialog[role="dialog"]')).not.toBeNull();
    // Contract v0.42 6.3 rule 1: .console-area mounts its sibling .console-area-popup-root and sets --console-vw before paint,
    // and normal screen popups never hold/show the separate overlay PopupLayerSlot.
    const consoleAreaEl = root.querySelector<HTMLElement>('.console-area');
    expect(consoleAreaEl).not.toBeNull();
    expect(consoleAreaEl?.querySelector(':scope > .console-area-popup-root')).not.toBeNull();
    expect(consoleAreaEl?.style.getPropertyValue('--console-vw')).toMatch(/^\d+(?:\.\d+)?px$/);
    expect(bundle.popups.getHoldCount()).toBe(0);
    expect(bundle.popups.getShowCount()).toBe(0);

    unmountActive();

    if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
    else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
    popupRoot.remove();
  });

  it("keeps App mounted (0 remounts) while conversations move between machines of the fleet and across closed/connecting/open, and unauthorized/open, and starts App afresh for another fleet and after incompatible while preserving retained human drafts (M1-다)", async () => {
    let alphaVersion = 1;
    const connA = createFakeServerConnection({
      id: "srv-m1c-a",
      kind: "home",
      label: "Alpha",
      status: "open",
      autoOpenOnReopen: false,
      onRequest: (reqPath) => {
        if (reqPath.startsWith("/api/v1/objectives/records")) {
          return new Response(JSON.stringify({
            objectiveRecords: [{
              id: `dto-v${alphaVersion}`,
              commodoreId: "c1",
              theaterId: "t1",
              title: `Version ${alphaVersion}`,
              ts: { createdAt: alphaVersion, updatedAt: alphaVersion },
            }],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    const connB = createFakeServerConnection({
      id: "srv-m1c-b",
      kind: "remote",
      accessPath: "ssh",
      label: "Beta",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    const connOther = createFakeServerConnection({ id: "srv-m1c-other", kind: "remote", label: "Other fleet", status: "open" });
    const bundle = createFakeScreenSlots({
      connections: [connA, connB, connOther],
      home: connA,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(bundle.slots);
    await flushUi();

    // Note: React StrictMode runs mount->unmount->mount once on initial commit, so capture baseline mount/unmount count after boot.
    const baselineMounts = appMock.mounts;
    const baselineUnmounts = appMock.unmounts;
    expect(baselineMounts - baselineUnmounts).toBe(1);
    const storeA = getFleetLead()!;
    expect(storeA.id).toBe("srv-m1c-a");

    // Retain a human-authored draft on Server A (text + attachments + quotes)
    const draftSlot = storeA.retain("test:human-draft", () => ({
      draftText: "Unsent prompt with attachments",
      attachments: ["att-1"],
      quotes: ["q-1"],
    }));

    // 1) Conversations on A and B share one fleet: ZERO additional App mounts or unmounts!
    const storeB = appMock.registry!.get("srv-m1c-b")!;
    act(() => { openConversationSurface("commodore", { commodoreId: "c-b" }, storeB); });
    await flushUi();
    expect(getConversationMachine()).toBe(storeB);
    expect(appMock.mounts).toBe(baselineMounts);
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-fleet-lead")).toBe("srv-m1c-a");

    act(() => { openConversationSurface("commodore", { commodoreId: "c-a" }, storeA); });
    await flushUi();
    expect(getConversationMachine()).toBe(storeA);
    expect(appMock.mounts).toBe(baselineMounts);
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-fleet-lead")).toBe("srv-m1c-a");

    // 2) open -> closed -> reopenByUser() (connecting) -> open: ZERO App unmounts. The other machine still works, so
    //    the workspace stays usable until that one is gone too.
    act(() => { connA.status.set("closed"); });
    await flushUi();
    expect(root.querySelector(".screen-stop-overlay")).toBeNull();
    act(() => { connB.status.set("closed"); });
    await flushUi();
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('.screen-stop-overlay[data-screen-state="closed"]')).not.toBeNull();
    expect(root.querySelector(".screen-workbench-app")?.hasAttribute("inert")).toBe(true);

    act(() => { storeA.reopenByUser(); });
    await flushUi();
    expect(connA.status.get()).toBe("connecting");
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('.screen-stop-overlay[data-screen-state="connecting"]')).not.toBeNull();

    act(() => { connA.status.set("open"); });
    await flushUi();
    expect(appMock.mounts).toBe(baselineMounts);
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector(".screen-stop-overlay")).toBeNull();

    // 3) open -> unauthorized (opaque overlay) -> open: ZERO App unmounts!
    act(() => { connA.status.set("unauthorized"); });
    await flushUi();
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('.screen-stop-overlay[data-screen-state="unauthorized"][data-opaque="true"]')).not.toBeNull();

    act(() => { connA.status.set("open"); });
    await flushUi();
    expect(appMock.mounts).toBe(baselineMounts);
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector(".screen-stop-overlay")).toBeNull();

    // 4) open -> incompatible: UNMOUNTS App and resets server DTO cache, while PRESERVING retained human drafts!
    act(() => {
      setServerConsoleState(getFleetLead(), {
        objectiveRecords: [{
          id: "dto-v1",
          commodoreId: "c1",
          theaterId: "t1",
          title: "Old DTO",
          ts: { createdAt: 1, updatedAt: 1 },
        } as never],
        bootstrapped: true,
      });
    });
    expect(getServerConsoleState(getFleetLead()).objectiveRecords).toHaveLength(1);

    act(() => { connA.status.set("incompatible"); });
    await flushUi();
    expect(appMock.unmounts).toBeGreaterThan(baselineUnmounts);
    expect(root.querySelector('[data-testid="real-app-mount"]')).toBeNull();
    expect(root.querySelector('.screen-status-shell[data-screen-state="incompatible"]')).not.toBeNull();
    // Server DTO cache cleared, human draft slot preserved untouched
    expect(getServerConsoleState(getFleetLead()).objectiveRecords).toEqual([]);
    expect(getServerConsoleState(getFleetLead()).bootstrapped).toBe(false);
    expect(storeA.getRetained("test:human-draft")).toBe(draftSlot);

    // 5) incompatible -> reopenByUser() -> open: mounts fresh App while human draft is STILL intact!
    alphaVersion = 2;
    const mountsBeforeReopen = appMock.mounts;
    act(() => { storeA.reopenByUser(); });
    act(() => { connA.status.set("open"); });
    await flushUi();
    expect(appMock.mounts).toBeGreaterThan(mountsBeforeReopen);
    expect(root.querySelector('[data-testid="real-app-mount"]')).not.toBeNull();
    expect(storeA.getRetained("test:human-draft")).toEqual({
      draftText: "Unsent prompt with attachments",
      attachments: ["att-1"],
      quotes: ["q-1"],
    });

    // 6) Another fleet starts its own App, and coming back finds the human draft untouched.
    for (const fleet of ["srv-m1c-other", "srv-m1c-a"]) {
      const { mounts, unmounts } = appMock;
      act(() => { appMock.registry!.openFleet(fleet); });
      await flushUi();
      expect(appMock.mounts).toBeGreaterThan(mounts);
      expect(appMock.unmounts).toBeGreaterThan(unmounts);
      expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-fleet-lead")).toBe(fleet);
    }
    expect(storeA.getRetained("test:human-draft")).toBe(draftSlot);

    unmountActive();
  });

  it("disconnects the modal-open MutationObserver on unmount so detached hosts do not keep observing document.body", async () => {
    const bundle = createFakeScreenSlots({
      connections: [],
      home: null,
      routeBase: "",
    });
    mount(bundle.slots);
    await flushUi();

    const probe = document.createElement("div");
    probe.setAttribute("aria-modal", "true");
    document.body.append(probe);
    await flushUi();
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
    probe.remove();
    await flushUi();
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);

    unmountActive();

    const afterUnmount = document.createElement("div");
    afterUnmount.setAttribute("aria-modal", "true");
    document.body.append(afterUnmount);
    try {
      await flushUi();
      expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
    } finally {
      afterUnmount.remove();
    }
  });
});
