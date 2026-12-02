// @vitest-environment jsdom
import { act } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appMock = vi.hoisted(() => ({
  renders: [] as Array<{ readonly connectionId?: string | null; readonly hasManaged: boolean }>,
}));

vi.mock("../core/client/src/app/app.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/app/app.js")>();
  return {
    ...actual,
    App: (props: { readonly managed?: unknown; readonly connectionId?: string | null }) => {
      const location = useLocation();
      appMock.renders.push({ connectionId: props.connectionId, hasManaged: Boolean(props.managed) });
      return (
        <div
          data-testid="real-app-mount"
          data-connection-id={props.connectionId ?? ""}
          data-pathname={location.pathname}
        >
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
  const stubRegistry = {
    objectives: {},
    theWorld: { isEnabled: () => false, toggleShortcut: () => undefined },
    install: () => () => undefined,
    commodore: {},
    providers: [],
    objectiveRecordKinds: [],
    conversationSurfaces: [],
    composerTopEntries: [],
    objectiveRecordClusters: [],
    theaterInboxSections: [],
  };
  return {
    ...actual,
    loadFeatureRegistry: async () => stubRegistry,
  };
});

import type { MountScreen, ServerManagement } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { ALL_SCREEN_ROUTE_PATHS } from "../core/client/src/app/app.js";
import { getConsoleRouteBase, navigateConsoleRoute } from "../core/client/src/integration/console-location.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { setState } from "../core/client/src/integration/store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushUi(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

describe("mountScreen thin vertical slice", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    appMock.renders = [];
    window.history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
  });

  afterEach(() => {
    root.remove();
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
    setState({ bootstrapped: false, objectiveRecordsHydrated: false, controlReclaimed: null });
  });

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
    };
    const bundle = createFakeScreenSlots({
      connections: [],
      home: null,
      manage,
      layout: "compact",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "ko" },
    });

    let handle!: ReturnType<MountScreen>;
    act(() => { handle = fn(root, bundle.slots); });
    await flushUi();

    expect(bundle.shell.locales[0]).toBe("ko");
    expect(bundle.shell.getSignalReadyCalls()).toBeGreaterThanOrEqual(1);
    expect(root.querySelector('[data-screen-state="empty"]')).not.toBeNull();
    expect(root.textContent).toContain("연결된 Fleet 서버가 없습니다");
    expect(document.documentElement.dataset.viewMode).toBe("mobile");

    act(() => { handle.unmount(); });
  });

  it("mounts BrowserRouter and history writes under both root routeBase (\"\") and \"/console\"", async () => {
    const makeOpenConn = () => createFakeServerConnection({
      id: "srv-route",
      kind: "home",
      label: "Route Server",
      status: "open",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records/groups")) return new Response(JSON.stringify({ groups: [] }), { status: 200 });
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
    let rootHandle!: ReturnType<MountScreen>;
    act(() => { rootHandle = mountScreen(root, rootBundle.slots); });
    await flushUi();

    expect(getConsoleRouteBase()).toBe("");
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-pathname")).toBe("/");
    expect(root.querySelector('[data-testid="matched-route"]')?.textContent).toBe("root");
    act(() => { navigateConsoleRoute("/settings", "?section=general"); });
    expect(window.location.pathname).toBe("/settings");
    expect(window.location.search).toBe("?section=general");
    act(() => { rootHandle.unmount(); });

    // 2) routeBase === "/console" (Web & Mobile)
    window.history.replaceState(null, "", "/console/objectives");
    const consoleBundle = createFakeScreenSlots({
      connections: [makeOpenConn()],
      layout: "wide",
      routeBase: "/console",
      storageInitial: { "fleet-console.locale": "en" },
    });
    let consoleHandle!: ReturnType<MountScreen>;
    act(() => { consoleHandle = mountScreen(root, consoleBundle.slots); });
    await flushUi();

    expect(getConsoleRouteBase()).toBe("/console");
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-pathname")).toBe("/objectives");
    expect(root.querySelector('[data-testid="matched-route"]')?.textContent).toBe("objectives");
    act(() => { navigateConsoleRoute("/settings", "?section=general"); });
    expect(window.location.pathname).toBe("/console/settings");
    expect(window.location.search).toBe("?section=general");

    act(() => { consoleHandle.unmount(); });
    expect(getConsoleRouteBase()).toBe("");
  });

  it("renders all six ConnectionStatus states without blank screens, enforces user-only reopen(), and mounts App on open/reconnecting", async () => {
    window.history.replaceState(null, "", "/console/objectives");
    const conn = createFakeServerConnection({
      id: "srv-1",
      kind: "remote",
      label: "Lab Mac",
      detail: "Office",
      status: "connecting",
      contract: null,
      autoOpenOnReopen: false,
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records/groups")) {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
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

    let handle!: ReturnType<MountScreen>;
    act(() => { handle = mountScreen(root, bundle.slots); });
    await flushUi();

    // 1) connecting
    expect(root.querySelector('[data-screen-state="connecting"]')).not.toBeNull();
    expect(root.textContent).toContain("Connecting to server");
    expect(bundle.shell.titleBarBands).toContain(52);
    expect(document.documentElement.dataset.windowDrag).toBe("true");
    expect(document.documentElement.style.getPropertyValue("--titlebar-leading-width")).toBe("78px");
    expect(document.documentElement.style.getPropertyValue("--titlebar-trailing-width")).toBe("138px");

    // 2) incompatible (null contract => update-server guidance, NOT a blank screen)
    act(() => { conn.status.set("incompatible"); });
    await flushUi();
    expect(root.querySelector('[data-screen-state="incompatible"]')).not.toBeNull();
    expect(root.textContent).toContain("Update Fleet Console on this server");

    // incompatible with newer server major => update-screen guidance
    act(() => {
      conn.contract.set({
        contract: { major: 99, minor: 0 },
        server: { id: "s1", version: "99.0.0" },
        capabilities: [],
      });
    });
    await flushUi();
    expect(root.textContent).toContain("Update this app");

    // 3) unauthorized => re-pair prompt
    act(() => { conn.status.set("unauthorized"); });
    await flushUi();
    expect(root.querySelector('[data-screen-state="unauthorized"]')).not.toBeNull();
    expect(root.textContent).toContain("Re-pairing is required");

    // 4) closed => user-only reopen()
    act(() => { conn.status.set("closed"); });
    await flushUi();
    expect(root.querySelector('[data-screen-state="closed"]')).not.toBeNull();
    expect(conn.reopenCalls).toBe(0);
    const reconnectBtn = root.querySelector<HTMLButtonElement>('[data-screen-state="closed"] button.screen-server-btn');
    expect(reconnectBtn).not.toBeNull();
    act(() => { reconnectBtn!.click(); });
    expect(conn.reopenCalls).toBe(1);
    expect(conn.status.get()).toBe("connecting");

    // 5) open => mounts real App with managed + connectionId and opens SSE stream
    act(() => { conn.status.set("open"); });
    await flushUi();
    const mountedApp = root.querySelector('[data-testid="real-app-mount"]');
    expect(mountedApp).not.toBeNull();
    expect(mountedApp?.getAttribute("data-connection-id")).toBe("srv-1");
    expect(mountedApp?.getAttribute("data-pathname")).toBe("/objectives");
    expect(appMock.renders.at(-1)).toEqual({ connectionId: "srv-1", hasManaged: true });
    expect(conn.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(bundle.shell.appearances.length).toBeGreaterThanOrEqual(1);

    // 6) reconnecting => keeps App mounted (never asks to re-pair)
    act(() => { conn.status.set("reconnecting"); });
    await flushUi();
    expect(root.querySelector('[data-testid="real-app-mount"]')).not.toBeNull();
    expect(root.querySelector('[data-screen-state="unauthorized"]')).toBeNull();

    // Unmount cleans up streams and DOM markers
    act(() => { handle.unmount(); });
    expect(conn.openStreams.size).toBe(0);
    expect(document.documentElement.dataset.windowDrag).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--titlebar-leading-width")).toBe("");
    popupRoot.remove();
  });

  it("closes the previous server's SSE stream when switching between two open servers", async () => {
    const makeConn = (id: string, label: string) => createFakeServerConnection({
      id,
      kind: id === "srv-a" ? "home" : "remote",
      label,
      status: "open",
      onRequest: (path) => {
        if (path.startsWith("/api/v1/objectives/records/groups")) return new Response(JSON.stringify({ groups: [] }), { status: 200 });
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

    let handle!: ReturnType<MountScreen>;
    act(() => { handle = mountScreen(root, bundle.slots); });
    await flushUi();
    expect(connA.openStreams.size).toBe(1);
    expect(connB.openStreams.size).toBe(0);

    const betaBtn = [...root.querySelectorAll<HTMLButtonElement>(".screen-server-chip-main")]
      .find((btn) => btn.textContent?.includes("Beta"));
    expect(betaBtn).not.toBeUndefined();
    act(() => { betaBtn!.click(); });
    await flushUi();

    expect(connA.openStreams.size).toBe(0);
    expect(connB.openStreams.size).toBe(1);
    expect(root.querySelector('[data-testid="real-app-mount"]')?.getAttribute("data-connection-id")).toBe("srv-b");

    act(() => { handle.unmount(); });
    expect(connB.openStreams.size).toBe(0);
  });
});
