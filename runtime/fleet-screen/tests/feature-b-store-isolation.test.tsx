// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalPluginsView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";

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
import { installCommodoreState } from "../features/commodore/client/commodore-state.js";
import {
  installGlobalPlugins,
  loadGlobalPlugins,
  setGlobalPlugin,
  useGlobalPlugins,
} from "../features/commodore/client/global-plugins.js";
import type { CommodoreClientDeps } from "../features/commodore/client/deps.js";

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
});
