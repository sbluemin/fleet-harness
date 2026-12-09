// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appMock = vi.hoisted(() => ({
  useRealApp: false,
  renders: [] as Array<{ readonly connectionId?: string | null; readonly hasManaged: boolean }>,
  mounts: 0,
  unmounts: 0,
  registry: null as import("../core/client/src/runtime/server-store.js").ServerStoreRegistry | null,
}));

vi.mock("../features/workspace/client/objective-records.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/workspace/client/objective-records.js")>();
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
  const { useScreenViewMode, useOptionalServerRegistry } = await import("../core/client/src/runtime/screen-context.js");
  return {
    ...actual,
    App: (props: { readonly managed?: unknown; readonly connectionId?: string | null; readonly stopOverlayOpen?: boolean }) => {
      appMock.renders.push({ connectionId: props.connectionId, hasManaged: Boolean(props.managed) });
      appMock.registry = useOptionalServerRegistry();
      useEffect(() => {
        appMock.mounts += 1;
        return () => { appMock.unmounts += 1; };
      }, []);
      if (appMock.useRealApp) {
        return <actual.App managed={props.managed as never} connectionId={props.connectionId} stopOverlayOpen={props.stopOverlayOpen} />;
      }
      const location = useLocation();
      const consoleState = useConsoleState();
      const viewMode = useScreenViewMode();
      const isMobile = viewMode.effective === "mobile";
      const linkDown = consoleState.connection !== "live" && consoleState.connectionLostAt !== null;
      return (
        <div
          data-testid="real-app-mount"
          data-connection-id={props.connectionId ?? ""}
          data-pathname={location.pathname}
        >
          {!isMobile && linkDown ? <div className="console-link-banner" role="status">reconnecting</div> : null}
          {isMobile ? (
            <div className="mobile-frame">
              <div className="mobile-frame-head">
                <span
                  className="mobile-home-console-dot"
                  data-state={consoleState.connection === "live" ? "live" : consoleState.connection === "offline" ? "failed" : "reconnecting"}
                />
              </div>
            </div>
          ) : null}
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
import { closeTopBackLayer } from "../core/client/src/chrome/mobile/mobile-back.js";
import { openMobileSettings } from "../core/client/src/chrome/mobile/mobile-settings-page.js";
import { getMobileDestination, getMobileSheetStack, setMobileDestination } from "../core/client/src/chrome/mobile/mobile-store.js";
import { getStoredPaneWidth } from "../core/client/src/chrome/pane/pane-width-store.js";
import { readStoredOuterWidth } from "../core/client/src/chrome/rail/pane-width.js";
import { getRailStoreSnapshot } from "../core/client/src/chrome/rail/rail-store.js";
import { getConsoleRouteBase, navigateConsoleRoute } from "../core/client/src/integration/console-location.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import {
  getScreenStorage,
  isScreenStorageNotBoundError,
} from "../core/client/src/runtime/screen-runtime.js";
import { getActiveServer } from "../core/client/src/runtime/server-bucket.js";
import { __resetStageViewStoreForTests, getActiveStageViewId } from "../features/workspace/client/conversation/stage-view-store.js";
import { getRequestedModelsSection, MODELS_STAGE_ID } from "../features/ai-gateway/client/models-page-nav.js";
import { getState, setState } from "../core/client/src/integration/store.js";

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
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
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
    setState({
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
      scanAccessLink: null,
      onExternalAdd: null,
    };
    const bundle = createFakeScreenSlots({
      connections: [],
      home: null,
      manage,
      layout: "compact",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    act(() => { activeHandle = fn(root, bundle.slots); });
    await flushUi();

    expect(bundle.shell.locales[0]).toBe("ko");
    expect(bundle.shell.getSignalReadyCalls()).toBeGreaterThanOrEqual(1);
    expect(root.querySelector('[data-screen-state="empty"]')).not.toBeNull();
    expect(root.textContent).toContain("연결된 Fleet Console이 없습니다");
    expect(document.documentElement.dataset.viewMode).toBe("mobile");

    unmountActive();
  });

  it("opens the Models page when Desktop Companion asks the main window for it, and keeps commodore focus requests on conversations", async () => {
    const bundle = createFakeScreenSlots({ layout: "wide" });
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

    unmountActive();
    __resetStageViewStoreForTests();
  });

  it("reads real theme CSS tokens as sRGB hex (#rrggbb/#rrggbbaa) and skips or omits unset tokens", async () => {
    const docStyle = document.documentElement.style;

    // 0) When required tokens are unset/empty, setAppearance is NOT called (never sends empty strings)
    const emptyBundle = createFakeScreenSlots({
      connections: [],
      layout: "compact",
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });
    window.history.replaceState(null, "", "/console/");
    mount(emptyBundle.slots);
    await flushUi();
    expect(emptyBundle.shell.appearances).toEqual([]);
    unmountActive();

    // 1) compact (mobile) converts --m-scrim rgb(0 0 0 / 69.7%) to #rrggbbaa (#000000b2)
    docStyle.setProperty("--m-bg", "#151515");
    docStyle.setProperty("--m-bg-deep", "#111111");
    docStyle.setProperty("--m-surface", "#1f1f1f");
    docStyle.setProperty("--m-scrim", "rgb(0 0 0 / 69.7%)");
    docStyle.setProperty("--m-text", "whitesmoke");

    const mobileBundle = createFakeScreenSlots({
      connections: [],
      layout: "compact",
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });
    window.history.replaceState(null, "", "/console/");
    mount(mobileBundle.slots);
    await flushUi();

    const mobileAppearance = mobileBundle.shell.appearances.at(-1);
    expect(mobileAppearance).toEqual({
      scheme: "dark",
      background: "#151515",
      foreground: "#f5f5f5",
      surfaces: {
        bg: "#151515",
        bgDeep: "#111111",
        surface: "#1f1f1f",
        scrim: "#000000b2",
      },
    });
    unmountActive();

    // 1b) If scrim is missing/empty while bg & foreground are valid, omit optional surfaces rather than passing invalid hex
    docStyle.removeProperty("--m-scrim");
    const partialBundle = createFakeScreenSlots({
      connections: [],
      layout: "compact",
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });
    mount(partialBundle.slots);
    await flushUi();
    expect(partialBundle.shell.appearances.at(-1)).toEqual({
      scheme: "dark",
      background: "#151515",
      foreground: "#f5f5f5",
    });
    unmountActive();

    // 2) wide (desktop) converts oklch() tokens (from theme.css) to #rrggbb / #rrggbbaa,
    // mapping --canvas-abyss -> background/surfaces.bg and --ink-abyss -> surfaces.bgDeep.
    docStyle.setProperty("--ink-abyss", "oklch(15% 0 0)");
    docStyle.setProperty("--canvas-abyss", "oklch(18.2% 0 0)");
    docStyle.setProperty("--surface-panel", "oklch(21.8% 0 0)");
    docStyle.setProperty("--dialog-scrim", "oklch(6% 0 0 / 26%)");
    docStyle.setProperty("--text-primary", "oklch(97% 0 0)");

    const wideBundle = createFakeScreenSlots({
      connections: [],
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    window.history.replaceState(null, "", "/");
    mount(wideBundle.slots);
    await flushUi();

    const wideAppearance = wideBundle.shell.appearances.at(-1);
    expect(wideAppearance).toEqual({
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
      layout: "wide",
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
    expect(getState().notificationPreferences.globalMute).toBe(true);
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
      layout: "wide",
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
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    mount(slowBundle.slots);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(root.querySelector('[data-screen-state="connecting"]')).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(BOOT_STATUS_REVEAL_DELAY_MS); });
    expect(root.querySelector('[data-screen-state="connecting"]')).not.toBeNull();
    expect(root.textContent).toContain("Connecting to console");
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
      layout: "wide",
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

    // 2) routeBase === "/console" (Web & Mobile)
    window.history.replaceState(null, "", "/console/objectives");
    const consoleBundle = createFakeScreenSlots({
      connections: [makeOpenConn()],
      layout: "wide",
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
      scanAccessLink: null,
      onExternalAdd: null,
    };
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: null,
      manage,
      layout: "wide",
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
    expect(root.textContent).toContain("Connecting to console");
    expect(bundle.shell.titleBarBands).toContain(52);
    expect(document.documentElement.dataset.windowDrag).toBe("true");
    expect(document.documentElement.style.getPropertyValue("--titlebar-leading-width")).toBe("78px");
    expect(document.documentElement.style.getPropertyValue("--titlebar-trailing-width")).toBe("138px");

    // 2) incompatible (null contract => update-server guidance + Check again button, NOT a blank screen)
    act(() => { conn.status.set("incompatible"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(root.querySelector('[data-screen-state="incompatible"]')).not.toBeNull();
    expect(root.textContent).toContain("Update Fleet Console on that device");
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
    expect(root.textContent).toContain("Re-pairing is required");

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

    // 5) open => mounts real App with managed + connectionId and opens SSE stream
    act(() => { conn.status.set("open"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const mountedApp = root.querySelector('[data-testid="real-app-mount"]');
    expect(mountedApp).not.toBeNull();
    expect(mountedApp?.getAttribute("data-connection-id")).toBe("srv-1");
    expect(mountedApp?.getAttribute("data-pathname")).toBe("/objectives");
    expect(appMock.renders.at(-1)).toEqual({ connectionId: "srv-1", hasManaged: true });
    expect(conn.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(bundle.shell.appearances.length).toBeGreaterThanOrEqual(1);

    // Mount-local monitoring_read_only notice (no window CustomEvent needed)
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    await act(async () => {
      await getActiveServer()!.request("/api/v1/write-test", { method: "POST" }).catch(() => undefined);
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

  it("keeps each server's SSE stream alive across server switches, isolates background updates per server, and closes all streams on unmount", async () => {
    const makeConn = (id: string, label: string) => createFakeServerConnection({
      id,
      kind: id === "srv-a" ? "home" : "remote",
      label,
      status: "open",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const connA = makeConn("srv-a", "Alpha");
    const connB = makeConn("srv-b", "Beta");
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(bundle.slots);
    await flushUi();
    expect(connA.openStreams.size).toBe(1);
    expect(connB.openStreams.size).toBe(0);

    expect(root.querySelector(".screen-server-bar")).toBeNull();
    expect(appMock.registry).not.toBeNull();
    act(() => { appMock.registry!.select("srv-b"); });
    await flushUi();

    // M1-나: Alpha의 core:sse 스트림은 전환 시 닫히지 않고 백그라운드 유지, Beta는 자기 1스트림을 연다.
    expect(connA.openStreams.size).toBe(1);
    expect(connB.openStreams.size).toBe(1);
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-connection-id")).toBe("srv-b");

    // Beta가 활성인 동안 Alpha에 도착한 SSE 갱신은 Alpha 버킷에만 쌓이고 Beta 화면에는 비치지 않는다.
    act(() => {
      connA.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({
        objectiveRecord: {
          id: "bg-alpha-obj",
          commodoreId: "c-a",
          theaterId: "t-a",
          title: "Background Alpha Task",
          ts: { createdAt: 10, updatedAt: 10 },
        },
      }));
    });
    await flushUi();
    expect(getState().objectiveRecords).toEqual([]);
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).not.toContain("Background Alpha Task");

    // Alpha로 되돌아가면 중복 SSE 열기 없이 백그라운드 갱신이 즉시 보인다.
    act(() => { appMock.registry!.select("srv-a"); });
    await flushUi();
    expect(connA.openStreams.size).toBe(1);
    expect(getState().objectiveRecords.map((rec) => rec.title)).toContain("Background Alpha Task");
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).toContain("Background Alpha Task");

    unmountActive();
    expect(connA.openStreams.size).toBe(0);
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
      scanAccessLink: null,
      onExternalAdd: null,
    };
    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: null,
      manage,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(bundle.slots);
    await flushUi();
    expect(conn.openStreams.has("/api/v1/objectives/events")).toBe(true);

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
      conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({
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
    expect(getState().objectiveRecords.map((r) => r.title)).toContain("Recovered after reopen");
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).toContain("Recovered after reopen");

    // 2) open -> unauthorized -> paired() -> open => new objective:changed frame appears in screen state & DOM
    act(() => { conn.status.set("unauthorized"); });
    await flushUi();
    expect(root.querySelector('[data-screen-state="unauthorized"]')).not.toBeNull();
    await act(async () => { await manage.add("fleet://renewed-access-link"); });
    await flushUi();

    act(() => {
      conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({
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
    expect(getState().objectiveRecords.map((r) => r.title)).toContain("Recovered after re-pair");
    expect(root.querySelector('[data-testid="objective-titles"]')?.textContent).toContain("Recovered after re-pair");

    unmountActive();
  });

  it("keeps connection banner and status dot free of flicker on 200ms wake cycles in both wide and mobile layouts, and surfaces >2s outages", async () => {
    vi.useFakeTimers();

    for (const layout of ["wide", "compact"] as const) {
      const conn = createFakeServerConnection({
        id: `srv-wake-${layout}`,
        kind: "home",
        label: `Wake ${layout}`,
        status: "open",
        onRequest: (path) => {
          if (path.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
          return new Response(JSON.stringify({}), { status: 404 });
        },
      });
      const bundle = createFakeScreenSlots({
        connections: [conn],
        layout,
        routeBase: "",
        storageInitial: { "fleet-console.locale": "en" },
      });

      mount(bundle.slots);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const stream = conn.openStreams.get("/api/v1/objectives/events");
      expect(stream).not.toBeUndefined();
      expect(getState().connection).toBe("live");

      const flickers: string[] = [];
      const observer = new MutationObserver(() => {
        if (root.querySelector(".console-link-banner")) flickers.push("wide-banner");
        const dot = root.querySelector(".mobile-home-console-dot");
        if (dot && dot.getAttribute("data-state") !== "live") flickers.push(`dot:${dot.getAttribute("data-state")}`);
      });
      observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });

      // Simulate wake: stream drops to connecting and reopens 200ms later
      act(() => { stream!.state.set("connecting"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      act(() => { stream!.state.set("open"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      expect(flickers, `${layout}: 200ms wake must not flicker`).toEqual([]);
      expect(getState().connection).toBe("live");
      expect(getState().connectionLostAt).toBeNull();
      observer.disconnect();

      // Prolonged drop (> 2s) DOES surface banner (wide) / non-live status dot (mobile) + connectionLostAt
      act(() => { stream!.state.set("connecting"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
      expect(getState().connection).toBe("connecting");
      expect(getState().connectionLostAt).not.toBeNull();
      if (layout === "wide") {
        expect(root.querySelector(".console-link-banner")).not.toBeNull();
      } else {
        expect(root.querySelector(".mobile-home-console-dot")?.getAttribute("data-state")).toBe("reconnecting");
      }

      unmountActive();
      setState({ connection: "connecting", connectionLostAt: null, objectiveRecords: [] });
    }
  });

  it("boots real App through mountScreen, resolves bootstrapped after delayed global settings, fetches release notes once, and opens What's New from Help menu", async () => {
    appMock.useRealApp = true;
    window.history.replaceState(null, "", "/console/objectives");
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);

    const requestedPaths: string[] = [];
    const conn = createFakeServerConnection({
      id: "srv-real-boot",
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
      layout: "wide",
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
    expect(getState().bootstrapped).toBe(true);
    expect(getState().objectiveRecordsHydrated).toBe(true);
    expect(getState().releaseNotesLoading).toBe(false);
    expect(getState().releaseNotes).toHaveLength(1);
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
    expect(conn.openStreams.has("/api/v1/agent/events")).toBe(true);

    // Web (pages === null): .console-layout-frame > .console-area > .console-shell renders with zero browser column DOM.
    const webLayoutFrame = root.querySelector<HTMLElement>(".console-layout-frame");
    expect(webLayoutFrame).not.toBeNull();
    expect(webLayoutFrame?.querySelector(":scope > .console-area > .console-shell")).not.toBeNull();
    expect(webLayoutFrame?.querySelector(":scope > .browser-column-split")).toBeNull();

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

    // Desktop (pages !== null): BrowserColumnHost mounts beside .console-area inside .console-layout-frame on host show/hide.
    const desktopBundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      layout: "wide",
      routeBase: "",
      withPages: true,
      popupRoot,
      storageInitial: { "fleet-console.locale": "ko" },
    });
    window.history.replaceState(null, "", "/objectives");
    mount(desktopBundle.slots);
    await flushUi();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await flushUi();

    const desktopFrame = root.querySelector<HTMLElement>(".console-layout-frame");
    expect(desktopFrame?.querySelector(":scope > .console-area > .console-shell")).not.toBeNull();
    expect(desktopFrame?.querySelector(":scope > .browser-column-split")).toBeNull();

    const surface = { connectionId: conn.id, surfaceId: "global" };
    act(() => { desktopBundle.pages!.emitHostRequest({ surface, action: "show" }); });
    await flushUi();
    expect(desktopFrame?.querySelector(":scope > .browser-column-split")).not.toBeNull();
    expect(desktopBundle.pages!.attached.size).toBe(1);

    act(() => { desktopBundle.pages!.emitHostRequest({ surface, action: "hide" }); });
    await flushUi();
    expect(desktopFrame?.querySelector(":scope > .browser-column-split")).toBeNull();
    expect(desktopBundle.pages!.attached.size).toBe(0);

    unmountActive();
    if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
    else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
    popupRoot.remove();
  });

  it("hides the server bar for 1 server even with manage, applies safe-area insets without double-padding mobile-frame-head for 2+ servers, and keeps web (inset 0) unchanged", async () => {
    const stylesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../core/client/src/styles");
    const styleEl = document.createElement("style");
    styleEl.textContent = [
      readFileSync(path.join(stylesDir, "theme.css"), "utf8"),
      readFileSync(path.join(stylesDir, "layout.css"), "utf8"),
      readFileSync(path.join(stylesDir, "mobile.css"), "utf8"),
    ].join("\n");
    document.head.appendChild(styleEl);

    // Resolve CSS var() / env(..., fallback) / calc(a + b + ...) from actual getComputedStyle on the element chain.
    const resolveCustomProp = (el: Element, prop: string): string => {
      for (let node: Element | null = el; node !== null; node = node.parentElement) {
        const val = window.getComputedStyle(node).getPropertyValue(prop).trim();
        if (val !== "") return val;
      }
      return "";
    };
    const splitTopLevelComma = (input: string): [string, string | null] => {
      let depth = 0;
      for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];
        if (ch === "(") depth += 1;
        else if (ch === ")") depth -= 1;
        else if (ch === "," && depth === 0) return [input.slice(0, i).trim(), input.slice(i + 1).trim()];
      }
      return [input.trim(), null];
    };
    const expandCssExpr = (el: Element, raw: string, depth = 0): string => {
      if (depth > 16) return raw;
      let expr = raw.trim();
      for (let guard = 0; guard < 32; guard += 1) {
        const match = /\b(var|env)\(/.exec(expr);
        const fn = match?.[1];
        if (!match || !fn) break;
        const start = match.index;
        let paren = 0;
        let end = -1;
        for (let i = start + fn.length; i < expr.length; i += 1) {
          if (expr[i] === "(") paren += 1;
          else if (expr[i] === ")") {
            paren -= 1;
            if (paren === 0) { end = i; break; }
          }
        }
        if (end === -1) break;
        const inner = expr.slice(start + fn.length + 1, end);
        const [name, fallback] = splitTopLevelComma(inner);
        let replacement = "";
        if (fn === "var") {
          const resolved = resolveCustomProp(el, name);
          replacement = resolved !== "" ? expandCssExpr(el, resolved, depth + 1) : (fallback !== null ? expandCssExpr(el, fallback, depth + 1) : "0px");
        } else {
          // env(safe-area-inset-*, fallback): jsdom has no hardware notch, so env() evaluates to its fallback (0px).
          replacement = fallback !== null ? expandCssExpr(el, fallback, depth + 1) : "0px";
        }
        expr = expr.slice(0, start) + replacement + expr.slice(end + 1);
      }
      return expr;
    };
    const computePx = (el: Element, prop: "paddingTop" | "paddingBottom" | "paddingLeft" | "paddingRight"): number => {
      const raw = window.getComputedStyle(el)[prop];
      const expanded = expandCssExpr(el, raw).replace(/^calc\((.*)\)$/u, "$1");
      const terms = expanded.split("+").map((part) => part.trim()).filter(Boolean);
      let total = 0;
      for (const term of terms) {
        const m = /^(-?\d+(?:\.\d+)?)(?:px)?$/u.exec(term);
        if (!m) throw new Error(`Unable to compute px for ${prop}: raw="${raw}", expanded="${expanded}"`);
        total += Number(m[1]);
      }
      return total;
    };

    const makeConn = (id: string, label: string) => createFakeServerConnection({
      id,
      kind: id === "srv-1" ? "home" : "remote",
      label,
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });

    const manage: ServerManagement = {
      add: async () => ({ ok: true, id: "srv-new" }),
      forget: async () => undefined,
      rename: async () => undefined,
      scanAccessLink: null,
      onExternalAdd: null,
    };

    try {
      // (가) 1 server + manage present (mobile & desktop) -> NO temporary .screen-server-bar rendered
      for (const layout of ["compact", "wide"] as const) {
        const oneBundle = createFakeScreenSlots({
          connections: [makeConn("srv-1", "Only Server")],
          layout,
          manage,
          withSystemBars: layout === "compact",
          routeBase: "",
          storageInitial: { "fleet-console.locale": "en" },
        });
        if (layout === "compact") oneBundle.shell.insets.set({ top: 62, right: 0, bottom: 34, left: 0 });
        mount(oneBundle.slots);
        await flushUi();
        expect(root.querySelector(".screen-server-bar")).toBeNull();
        if (layout === "compact") {
          const head = root.querySelector(".mobile-frame-head");
          expect(head).not.toBeNull();
          expect(computePx(head!, "paddingTop")).toBe(62);
        }
        unmountActive();
      }

      // (나) M2: 2 servers + mobile layout + inset top 62 -> NO temporary .screen-server-bar, mobile-frame-head owns single top inset (62px portrait / 24px landscape)
      const mobileMulti = createFakeScreenSlots({
        connections: [makeConn("srv-1", "Alpha"), makeConn("srv-2", "Beta")],
        layout: "compact",
        manage,
        withSystemBars: true,
        routeBase: "",
        storageInitial: { "fleet-console.locale": "en" },
      });
      mobileMulti.shell.insets.set({ top: 62, right: 0, bottom: 34, left: 0 });
      mount(mobileMulti.slots);
      await flushUi();

      const mobileHead = root.querySelector(".mobile-frame-head");
      expect(root.querySelector(".screen-server-bar")).toBeNull();
      expect(mobileHead).not.toBeNull();
      expect(computePx(mobileHead!, "paddingTop")).toBe(62);

      // Landscape safe-area top inset updates cleanly
      act(() => { mobileMulti.shell.insets.set({ top: 24, right: 44, bottom: 21, left: 44 }); });
      await flushUi();
      expect(computePx(mobileHead!, "paddingTop")).toBe(24);
      unmountActive();

      // (다) M2: Web (wide, 2 servers) also renders zero temporary top .screen-server-bar (formal sidebar sections own switching)
      const webMulti = createFakeScreenSlots({
        connections: [makeConn("srv-1", "Alpha"), makeConn("srv-2", "Beta")],
        layout: "wide",
        routeBase: "",
        storageInitial: { "fleet-console.locale": "en" },
      });
      mount(webMulti.slots);
      await flushUi();
      expect(root.querySelector(".screen-server-bar")).toBeNull();
      unmountActive();
    } finally {
      styleEl.remove();
    }
  });

  it("keeps App mounted (0 remounts) across A <-> B switch, closed/connecting/open, and unauthorized/open, and unmounts App on incompatible while preserving retained human drafts (M1-다)", async () => {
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
      label: "Beta",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    mount(bundle.slots);
    await flushUi();

    // Note: React StrictMode runs mount->unmount->mount once on initial commit, so capture baseline mount/unmount count after boot.
    const baselineMounts = appMock.mounts;
    const baselineUnmounts = appMock.unmounts;
    expect(baselineMounts - baselineUnmounts).toBe(1);
    const storeA = getActiveServer()!;
    expect(storeA.id).toBe("srv-m1c-a");

    // Retain a human-authored draft on Server A (text + attachments + quotes)
    const draftSlot = storeA.retain("test:human-draft", () => ({
      draftText: "Unsent prompt with attachments",
      attachments: ["att-1"],
      quotes: ["q-1"],
    }));

    // 1) Seamless A -> B -> A switch: ZERO additional App mounts or unmounts!
    act(() => { appMock.registry!.select("srv-m1c-b"); });
    await flushUi();
    expect(appMock.mounts).toBe(baselineMounts);
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-connection-id")).toBe("srv-m1c-b");

    act(() => { appMock.registry!.select("srv-m1c-a"); });
    await flushUi();
    expect(appMock.mounts).toBe(baselineMounts);
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-connection-id")).toBe("srv-m1c-a");

    // 2) open -> closed -> reopenByUser() (connecting) -> open: ZERO App unmounts, overlay covers workspace!
    act(() => { connA.status.set("closed"); });
    await flushUi();
    expect(appMock.unmounts).toBe(baselineUnmounts);
    expect(root.querySelector('.screen-stop-overlay[data-screen-state="closed"]')).not.toBeNull();
    expect(root.querySelector(".screen-workspace-app")?.hasAttribute("inert")).toBe(true);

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
      setState({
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
    expect(getState().objectiveRecords).toHaveLength(1);

    act(() => { connA.status.set("incompatible"); });
    await flushUi();
    expect(appMock.unmounts).toBeGreaterThan(baselineUnmounts);
    expect(root.querySelector('[data-testid="real-app-mount"]')).toBeNull();
    expect(root.querySelector('.screen-status-shell[data-screen-state="incompatible"]')).not.toBeNull();
    // Server DTO cache cleared, human draft slot preserved untouched
    expect(getState().objectiveRecords).toEqual([]);
    expect(getState().bootstrapped).toBe(false);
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

    unmountActive();
  });

  it("opens full-screen mobile /settings with bottom search, steps back through detail to the original destination, and isolates server switches", async () => {
    appMock.useRealApp = true;
    window.history.replaceState(null, "", "/objectives");
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);

    const makeMobileServer = (id: string, label: string, kind: "home" | "remote") => createFakeServerConnection({
      id,
      kind,
      label,
      status: "open",
      onRequest: async (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "ko",
          }), { status: 200 });
        }
        if (reqPath === "/api/v1/commodore/list") {
          return new Response(JSON.stringify({
            commodores: [{ commodoreId: `${id}-comm`, label, theaters: [], run: { phase: "idle" } }],
            order: [`${id}-comm`],
          }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/objectives/records")) return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
        if (reqPath.startsWith("/api/v1/status")) {
          return new Response(JSON.stringify({
            name: label,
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
        if (reqPath.startsWith("/api/v1/updates/progress")) return new Response(JSON.stringify({ state: "idle" }), { status: 200 });
        if (reqPath.startsWith("/api/v1/updates/release-notes")) return new Response(JSON.stringify({ notes: [], sourceRef: "main", fetchedAt: 0, stale: false }), { status: 200 });
        if (reqPath.startsWith("/api/v1/models/roster")) return new Response(JSON.stringify({ roster: [] }), { status: 200 });
        if (reqPath === "/api/v1/agent/state") return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
        if (reqPath === "/api/v1/agent/sessions") return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });

    const connA = makeMobileServer("srv-mobile-a", "Alpha Console", "home");
    const connB = makeMobileServer("srv-mobile-b", "Beta Console", "remote");
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      layout: "compact",
      routeBase: "",
      popupRoot,
      storageInitial: { "fleet-console.locale": "ko" },
    });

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

    try {
      mount(bundle.slots);
      await flushUi();
      await flushUi();

      expect(getActiveServer()?.id).toBe("srv-mobile-a");
      expect(window.location.pathname).toBe("/objectives");
      expect(getMobileSheetStack()).toHaveLength(0);

      // Start from More (`plugins`) on Server A and enter full-screen /settings.
      act(() => { setMobileDestination({ kind: "plugins" }); });
      await flushUi();
      expect(window.location.search).toBe("?dest=plugins");

      const openSettingsDetail = async () => {
        if (window.location.pathname !== "/settings") {
          act(() => { openMobileSettings(); });
          await flushUi();
        }
        expect(window.location.pathname).toBe("/settings");
        expect(window.location.search).toBe("");
        expect(getMobileSheetStack()).toHaveLength(0);
        expect(root.querySelector(".mobile-sheet.is-profile")).toBeNull();
        expect(root.querySelector('.mobile-settings-search-dock input[type="search"]')).not.toBeNull();
        const helpRow = root.querySelector<HTMLButtonElement>("#mobile-settings-help");
        expect(helpRow).not.toBeNull();
        act(() => { helpRow!.click(); });
        await flushUi();
        expect(window.location.pathname).toBe("/settings");
        expect(window.location.search).toBe("?section=help");
      };

      // Same server A: /settings detail -> back via back bridge and top-bar ‹ returns to /settings list, then back returns to More (`plugins`).
      await openSettingsDetail();
      act(() => { expect(closeTopBackLayer()).toBe(true); });
      await flushUi();
      expect(window.location.pathname).toBe("/settings");
      expect(window.location.search).toBe("");
      expect(getMobileDestination()).toEqual({ kind: "plugins" });

      await openSettingsDetail();
      const detailBackBtn = root.querySelector<HTMLButtonElement>(".mobile-frame-head button.mobile-bar-button");
      expect(detailBackBtn).not.toBeNull();
      act(() => { detailBackBtn!.click(); });
      await flushUi();
      expect(window.location.pathname).toBe("/settings");
      expect(window.location.search).toBe("");

      const listBackBtn = root.querySelector<HTMLButtonElement>(".mobile-frame-head button.mobile-bar-button");
      expect(listBackBtn).not.toBeNull();
      act(() => { listBackBtn!.click(); });
      await flushUi();
      expect(window.location.pathname).toBe("/objectives");
      expect(window.location.search).toBe("?dest=plugins");
      expect(getMobileDestination()).toEqual({ kind: "plugins" });

      // Hardware back from /settings list also returns to the original More destination.
      act(() => { openMobileSettings(); });
      await flushUi();
      expect(window.location.pathname).toBe("/settings");
      act(() => { expect(closeTopBackLayer()).toBe(true); });
      await flushUi();
      expect(window.location.pathname).toBe("/objectives");
      expect(window.location.search).toBe("?dest=plugins");
      expect(getMobileDestination()).toEqual({ kind: "plugins" });

      // Server switch A -> B while on /settings detail: Server B lands cleanly on its own home with 0 sheets and no leaked return search.
      await openSettingsDetail();
      act(() => { appMock.registry!.select("srv-mobile-b"); });
      await flushUi();
      await flushUi();
      expect(getActiveServer()?.id).toBe("srv-mobile-b");
      expect(window.location.pathname).toBe("/objectives");
      expect(window.location.search).toBe("");
      expect(getMobileDestination()).toEqual({ kind: "home" });
      expect(getMobileSheetStack()).toHaveLength(0);
      expect(root.querySelector(".mobile-sheet")).toBeNull();

      // On Server B, full-screen /settings -> detail -> back -> list -> back returns cleanly to Server B home.
      await openSettingsDetail();
      act(() => { expect(closeTopBackLayer()).toBe(true); });
      await flushUi();
      expect(window.location.pathname).toBe("/settings");
      expect(window.location.search).toBe("");
      act(() => { expect(closeTopBackLayer()).toBe(true); });
      await flushUi();
      expect(getActiveServer()?.id).toBe("srv-mobile-b");
      expect(window.location.pathname).toBe("/objectives");
      expect(window.location.search).toBe("");
      expect(getMobileDestination()).toEqual({ kind: "home" });
      expect(getMobileSheetStack()).toHaveLength(0);
    } finally {
      unmountActive();
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      popupRoot.remove();
    }
  });

  it("disconnects the modal-open MutationObserver on unmount so detached hosts do not keep observing document.body", async () => {
    const bundle = createFakeScreenSlots({
      connections: [],
      home: null,
      layout: "wide",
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
