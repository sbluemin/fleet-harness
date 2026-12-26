// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import type { GlobalPluginsView, PluginCatalogView, PluginDetail } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { bindScreenSlotsForTest } from "../../../core/client/src/runtime/screen-runtime.js";
import { bindActiveServerController, createActiveServerController } from "../../../core/client/src/runtime/server-bucket.js";
import { createServerStoreRegistry } from "../../../core/client/src/runtime/server-store.js";
import { GlobalPluginsStage } from "./commodore-plugins.js";
import { installCommodoreState } from "./commodore-state.js";
import type { CommodoreClientDeps } from "./deps.js";
import { installGlobalPlugins } from "./global-plugins.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

function cleanupMount(): void {
  act(() => root?.unmount());
  mountNode?.remove();
  popupHost?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
}

afterEach(cleanupMount);

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function mountStage(inspectGate?: Promise<void>) {
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const requests: Array<{ readonly path: string; readonly body: unknown }> = [];
  let globalState: GlobalPluginsView = {
    plugins: ["brief-skill@official"],
    objectiveExcluded: [],
    admiralExcluded: [],
  };

  const catalog: PluginCatalogView = {
    marketplaces: [
      { name: "official", kind: "github", locator: "org/official", preset: true, enabled: true, status: "ready", pluginCount: 2 },
      { name: "workbench", kind: "github", locator: "org/workbench", preset: false, enabled: true, status: "ready", pluginCount: 1 },
    ],
    plugins: [
      {
        id: "brief-skill@official",
        name: "brief-skill",
        displayName: "Brief Skill",
        marketplace: "official",
        description: "Summarizes objective outcomes.",
        version: "1.2.0",
        components: { skills: 2, agents: 0, commands: 1, hooks: 0, mcp: 0 },
      },
      {
        id: "dock-mcp@official",
        name: "dock-mcp",
        displayName: "Dock MCP",
        marketplace: "official",
        description: "Inspects workspace services.",
        version: "2.0.1",
        components: { skills: 0, agents: 0, commands: 0, hooks: 0, mcp: 1 },
      },
      {
        id: "guard-hook@workbench",
        name: "guard-hook",
        displayName: "Guard Hook",
        marketplace: "workbench",
        description: "Checks package boundaries before edits.",
        version: "0.9.0",
        components: { skills: 0, agents: 0, commands: 0, hooks: 1, mcp: 0 },
      },
    ],
  };

  const conn = createFakeServerConnection({
    id: "srv-plugins-stage",
    kind: "home",
    status: "open",
    onRequest: (path, init) => {
      const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) as Record<string, unknown> : {};
      requests.push({ path, body });

      if (path.endsWith("/commodore/marketplaces/list")) {
        return Response.json(catalog);
      }
      if (path.endsWith("/commodore/plugins/global/list")) {
        return Response.json(globalState);
      }
      if (path.endsWith("/commodore/plugins/auth/status")) {
        return Response.json({ checked: true, plugins: [] });
      }
      if (path.endsWith("/commodore/plugins/detail")) {
        const id = String(body.pluginId ?? "");
        const base = catalog.plugins.find((entry) => entry.id === id) ?? catalog.plugins[0]!;
        const detail: PluginDetail = {
          ...base,
          contents: {
            skills: base.components?.skills ? ["summarize"] : [],
            commands: base.components?.commands ? ["/brief"] : [],
            agents: [],
            hooks: base.components?.hooks ? ["PreToolUse"] : [],
            mcp: base.components?.mcp ? ["dock"] : [],
          },
          runs: id === "guard-hook@workbench"
            ? [{ kind: "hook", label: "PreToolUse", command: "node ./check-boundary.mjs" }]
            : [],
          readme: "# Plugin README\nReal catalog detail.",
        };
        return Response.json({ plugin: detail });
      }
      if (path.endsWith("/commodore/plugins/inspect")) {
        const id = String(body.pluginId ?? "");
        const base = catalog.plugins.find((entry) => entry.id === id) ?? catalog.plugins[0]!;
        return Promise.resolve(inspectGate).then(() => Response.json({
          plugin: {
            ...base,
            runs: id === "guard-hook@workbench"
              ? [{ kind: "hook", label: "PreToolUse", command: "node ./check-boundary.mjs" }]
              : [],
          },
        }));
      }
      if (path.endsWith("/commodore/plugins/global/set")) {
        const id = String(body.pluginId ?? "");
        const wantInstalled = Boolean(body.installed);
        if (wantInstalled && !globalState.plugins.includes(id)) {
          globalState = { ...globalState, plugins: [...globalState.plugins, id] };
        } else if (!wantInstalled) {
          globalState = {
            ...globalState,
            plugins: globalState.plugins.filter((item) => item !== id),
            objectiveExcluded: globalState.objectiveExcluded.filter((item) => item !== id),
          };
        }
        if (wantInstalled && typeof body.forObjectives === "boolean") {
          globalState = {
            ...globalState,
            objectiveExcluded: body.forObjectives
              ? globalState.objectiveExcluded.filter((item) => item !== id)
              : [...new Set([...globalState.objectiveExcluded, id])],
          };
        }
        if (wantInstalled && typeof body.forAdmiral === "boolean") {
          globalState = { ...globalState, admiralExcluded: body.forAdmiral ? [] : [id] };
        }
        return Response.json(globalState);
      }
      return Response.json({});
    },
  });

  popupHost = document.createElement("div");
  const fake = createFakeScreenSlots({ popupRoot: popupHost, connections: [conn], appVersion: "1.0.0" });
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  const registry = createServerStoreRegistry({
    connections: fake.slots.connections,
    screenStorage: testStorage.storage,
  });
  const controller = createActiveServerController(registry);
  const unbindController = bindActiveServerController(controller);
  cleanups.push(() => {
    unbindController();
    controller.dispose();
    registry.disposeAll();
  });

  const consoleEvents = {
    subscribe: () => () => {},
    onReconnect: () => () => {},
  };
  cleanups.push(installCommodoreState({
    api: {
      fetch: (path: string, init?: RequestInit) => conn.request(path, init),
      url: (path: string) => path,
    },
    consoleEvents,
    consoleState: {
      subscribe: () => () => {},
      getConnection: () => "live",
    },
    experiments: {
      read: () => ({ commodore: true }),
      subscribe: () => () => {},
    },
  } as unknown as CommodoreClientDeps));
  cleanups.push(installGlobalPlugins(consoleEvents));

  mountNode = document.createElement("div");
  document.body.append(mountNode, popupHost);
  root = createRoot(mountNode);
  act(() => {
    root!.render(
      <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
        <GlobalPluginsStage />
      </PopupLayerProvider>,
    );
  });

  return { requests };
}

describe("GlobalPluginsStage (Option A hub)", () => {
  it("browses filtered catalog and installed plugin details without starting a mutation", async () => {
    const { requests } = mountStage();
    await flush();

    const searchInput = mountNode!.querySelector<HTMLInputElement>(".commodore-palette-input")!;
    act(() => { setInputValue(searchInput, "Dock"); });
    expect(mountNode!.querySelectorAll(".commodore-stage-card")).toHaveLength(1);
    const detailTrigger = mountNode!.querySelector<HTMLButtonElement>('[data-trigger-key="card-open:dock-mcp@official"]')!;
    await act(async () => {
      detailTrigger.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mountNode!.querySelector(".commodore-stage-detail")).not.toBeNull();
    // Detail view has no per-commodore scopes section and exposes the reach toggle for installed plugins.
    expect(mountNode!.querySelector(".commodore-stage-scopes-card")).toBeNull();
    act(() => { mountNode!.querySelector<HTMLButtonElement>(".commodore-stage-back-btn")!.click(); });
    expect(mountNode!.querySelectorAll(".commodore-stage-card")).toHaveLength(1);
    act(() => { mountNode!.querySelector<HTMLButtonElement>(".commodore-search-clear")!.click(); });

    // The tab bar (Plugins / Installed plugins / Marketplaces) supports ArrowRight/Escape/Browse return.
    const tabs = [...mountNode!.querySelectorAll<HTMLButtonElement>('.commodore-plugins-tabs [role="tab"]')];
    expect(tabs).toHaveLength(3);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs[2]!.textContent).toContain("2/2");
    // The Plugins tab holds only the catalog.
    expect(mountNode!.querySelector(".commodore-stage-my-row")).toBeNull();
    expect(mountNode!.textContent).not.toContain("Manage marketplaces");
    act(() => { tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
    act(() => { tabs[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
    expect(mountNode!.querySelector(".commodore-marketplaces")).not.toBeNull();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    act(() => { mountNode!.querySelector<HTMLButtonElement>('[data-trigger-key="add"]')!.click(); });
    act(() => { [...popupHost!.querySelectorAll("button")].find((button) => button.textContent === "Marketplace")!.click(); });
    expect(document.activeElement).toBe(mountNode!.querySelector(".commodore-marketplaces-add input"));
    act(() => { setInputValue(mountNode!.querySelector<HTMLInputElement>(".commodore-palette-input")!, "org/official"); });
    expect(mountNode!.querySelectorAll(".commodore-market-row")).toHaveLength(1);
    const browseBtn = [...mountNode!.querySelectorAll<HTMLButtonElement>(".commodore-market-row button")].find((el) => el.textContent === "Browse")!;
    act(() => { browseBtn.click(); });
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(mountNode!.querySelectorAll(".commodore-stage-card")).toHaveLength(2);
    const filter = mountNode!.querySelector<HTMLButtonElement>('[data-trigger-key="filter"]')!;
    act(() => { filter.click(); });
    const mcp = [...popupHost!.querySelectorAll("button")].find((button) => button.textContent === "MCP")!;
    act(() => { mcp.click(); });
    expect(mountNode!.querySelectorAll(".commodore-stage-card")).toHaveLength(1);
    expect(mountNode!.querySelector(".commodore-stage-card")!.textContent).toContain("Dock MCP");
    act(() => { mcp.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(popupHost!.querySelector('[role="dialog"]')).toBeNull();
    act(() => { mountNode!.querySelector<HTMLButtonElement>(".commodore-stage-summary")!.click(); });

    act(() => { tabs[1]!.click(); });
    const myViewBtn = mountNode!.querySelector<HTMLButtonElement>('[data-trigger-key="my-view:brief-skill@official"]')!;
    act(() => { myViewBtn.click(); });
    await act(async () => {
      popupHost!.querySelector<HTMLButtonElement>("button")!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const backToMy = mountNode!.querySelector<HTMLButtonElement>(".commodore-stage-back-btn")!;
    act(() => { backToMy.click(); });
    expect(mountNode!.querySelector(".commodore-stage-detail")).toBeNull();
    expect(mountNode!.querySelector(".commodore-stage-my-row")).not.toBeNull();
    expect(requests.some(({ path }) => ["/inspect", "/set", "/update", "/auth/action"].some((suffix) => path.endsWith(suffix)))).toBe(false);
  });

  it("enforces command trust before install and 2-step removal confirmation with multi-step Escape", async () => {
    let finishInspect!: () => void;
    const { requests } = mountStage(new Promise<void>((resolve) => { finishInspect = resolve; }));
    await flush();

    // Installing a plugin with hook commands must stop at TrustPanel before posting /global/set.
    const guardCard = [...mountNode!.querySelectorAll<HTMLElement>(".commodore-stage-card")].find((el) => el.textContent?.includes("Guard Hook"))!;
    const installBtn = [...guardCard.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.getAttribute("aria-label")?.startsWith("Install "))!;
    await act(async () => {
      installBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Looking at the installed list during inspection must not strand the install before its trust decision.
    const tab = (index: number) => mountNode!.querySelectorAll<HTMLButtonElement>('.commodore-plugins-tabs [role="tab"]')[index]!;
    act(() => { tab(1).click(); });
    act(() => { mountNode!.querySelector<HTMLButtonElement>(".commodore-stage-my-row .commodore-plugin-reach")!.click(); });
    await act(async () => { finishInspect(); });
    act(() => { tab(0).click(); });
    const trustPanel = mountNode!.querySelector<HTMLElement>(".commodore-palette-trust");
    expect(trustPanel).not.toBeNull();
    expect(requests.some((req) => req.path.endsWith("/commodore/plugins/global/set"))).toBe(false);
    expect(trustPanel!.textContent).toContain("node ./check-boundary.mjs");

    // Confirming trust posts trusted=true.
    const trustConfirm = [...trustPanel!.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === "Trust and install")!;
    await act(async () => {
      trustConfirm.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requests.some((req) => req.path.endsWith("/commodore/plugins/global/set") && (req.body as { pluginId?: string; trusted?: boolean }).pluginId === "guard-hook@workbench" && (req.body as { trusted?: boolean }).trusted === true)).toBe(true);

    // Removing from detail requires 2-step confirmation, and Escape dismisses only the confirmation first.
    const openBrief = mountNode!.querySelector<HTMLButtonElement>('[data-trigger-key="card-open:brief-skill@official"]')!;
    await act(async () => {
      openBrief.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Toggling reach inside detail view posts only that audience to /commodore/plugins/global/set.
    const detailReachBtn = mountNode!.querySelector<HTMLButtonElement>('.commodore-stage-detail-action [data-audience="crew"]')!;
    expect(detailReachBtn).not.toBeNull();
    await act(async () => {
      detailReachBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requests.some((req) => req.path.endsWith("/commodore/plugins/global/set") && (req.body as { pluginId?: string; forObjectives?: boolean }).pluginId === "brief-skill@official" && typeof (req.body as { forObjectives?: boolean }).forObjectives === "boolean")).toBe(true);
    const admiralBtn = mountNode!.querySelector<HTMLButtonElement>('.commodore-stage-detail-action [data-audience="admiral"]')!;
    await act(async () => { admiralBtn.click(); });
    await flush();
    expect(requests.at(-1)!.body).toEqual({ pluginId: "brief-skill@official", installed: true, forAdmiral: false });
    expect(admiralBtn.getAttribute("aria-pressed")).toBe("false");
    expect(detailReachBtn.getAttribute("aria-pressed")).toBe("false");

    const removeBtn = [...mountNode!.querySelectorAll<HTMLButtonElement>(".commodore-stage-detail-action button")].find((el) => el.textContent === "Remove")!;
    act(() => { removeBtn.click(); });
    expect(mountNode!.querySelector(".commodore-plugin-detail-notice")).not.toBeNull();
    expect(requests.some((req) => req.path.endsWith("/commodore/plugins/global/set") && (req.body as { installed?: boolean }).installed === false)).toBe(false);

    // First Escape closes only the confirmation notice, keeping detail open.
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(mountNode!.querySelector(".commodore-plugin-detail-notice")).toBeNull();
    expect(mountNode!.querySelector(".commodore-stage-detail")).not.toBeNull();

    // Opening remove confirmation again and confirming actually sends installed=false.
    // Reach changes still being saved must land before the removal, or the server reads them as a new install.
    act(() => { admiralBtn.click(); });
    act(() => { detailReachBtn.click(); });
    act(() => { removeBtn.click(); });
    const confirmRemoveBtn = [...mountNode!.querySelectorAll<HTMLButtonElement>(".commodore-plugin-detail-notice-actions button")].find((el) => el.textContent === "Press again to remove")!;
    await act(async () => {
      confirmRemoveBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    await flush();
    const saves = requests.filter((req) => req.path.endsWith("/commodore/plugins/global/set")).map((req) => req.body as { installed: boolean });
    expect(saves.slice(-3).map((body) => body.installed)).toEqual([true, true, false]);
  });

  it("blocks late inspect and trust_required follow-ups across server switch and unmount", async () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    let resolveInspectA: ((res: Response) => void) | null = null;
    let resolveTrustFollowupA: ((res: Response) => void) | null = null;
    let inspectCallsA = 0;
    const serverBMutations: string[] = [];
    const serverAMutations: string[] = [];

    const catalogFor = (label: string): PluginCatalogView => ({
      marketplaces: [{ name: "official", kind: "github", locator: "org/official", preset: true, enabled: true, status: "ready", pluginCount: 2 }],
      plugins: [
        { id: "safe-skill@official", name: "safe-skill", displayName: `${label} Safe Skill`, marketplace: "official", description: "No runs" },
        { id: "late-trust@official", name: "late-trust", displayName: `${label} Late Trust`, marketplace: "official", description: "Server demands trust" },
      ],
    });

    const connA = createFakeServerConnection({
      id: "srv-stage-a",
      kind: "home",
      status: "open",
      onRequest: (path, init) => {
        const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) as Record<string, unknown> : {};
        if (path.endsWith("/commodore/list")) return Response.json({ commodores: [] });
        if (path.endsWith("/commodore/marketplaces/list")) return Response.json(catalogFor("ServerA"));
        if (path.endsWith("/commodore/plugins/global/list")) return Response.json({ plugins: [], objectiveExcluded: [] });
        if (path.endsWith("/commodore/plugins/auth/status")) return Response.json({ checked: true, plugins: [] });
        if (path.endsWith("/commodore/plugins/inspect")) {
          const id = String(body.pluginId ?? "");
          if (id === "safe-skill@official") {
            return new Promise<Response>((resolve) => { resolveInspectA = resolve; });
          }
          if (id === "late-trust@official") {
            inspectCallsA += 1;
            if (inspectCallsA === 1) {
              return Response.json({ plugin: { id, name: "late-trust", displayName: "ServerA Late Trust", marketplace: "official" } });
            }
            return new Promise<Response>((resolve) => { resolveTrustFollowupA = resolve; });
          }
        }
        if (path.endsWith("/commodore/plugins/global/set")) {
          const id = String(body.pluginId ?? "");
          serverAMutations.push(id);
          if (id === "late-trust@official") {
            return Response.json({ error: "trust_required" }, { status: 409 });
          }
          return Response.json({ plugins: [id], objectiveExcluded: [] });
        }
        return Response.json({});
      },
    });

    const connB = createFakeServerConnection({
      id: "srv-stage-b",
      kind: "remote",
      status: "open",
      onRequest: (path, init) => {
        const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) as Record<string, unknown> : {};
        if (path.endsWith("/commodore/list")) return Response.json({ commodores: [] });
        if (path.endsWith("/commodore/marketplaces/list")) return Response.json(catalogFor("ServerB"));
        if (path.endsWith("/commodore/plugins/global/list")) return Response.json({ plugins: [], objectiveExcluded: [] });
        if (path.endsWith("/commodore/plugins/auth/status")) return Response.json({ checked: true, plugins: [] });
        if (path.endsWith("/commodore/plugins/global/set")) {
          serverBMutations.push(String(body.pluginId ?? ""));
        }
        return Response.json({});
      },
    });

    const fake = createFakeScreenSlots({ connections: [connA, connB], appVersion: "1.0.0" });
    cleanups.push(bindScreenSlotsForTest(fake.slots));

    const registry = createServerStoreRegistry({
      connections: fake.slots.connections,
      screenStorage: testStorage.storage,
    });
    const controller = createActiveServerController(registry);
    const unbindController = bindActiveServerController(controller);
    cleanups.push(() => {
      unbindController();
      controller.dispose();
      registry.disposeAll();
    });
    const switchTo = (serverId: string) => {
      controller.commitSwitch(controller.get(serverId));
    };

    const consoleEvents = {
      subscribe: () => () => {},
      onReconnect: () => () => {},
    };
    cleanups.push(installCommodoreState({
      api: {
        fetch: (path: string, init?: RequestInit) => (controller.active()?.id === "srv-stage-b" ? connB : connA).request(path, init),
        url: (path: string) => path,
      },
      consoleEvents,
      consoleState: {
        subscribe: () => () => {},
        getConnection: () => "live",
      },
      experiments: {
        read: () => ({ commodore: true }),
        subscribe: () => () => {},
      },
    } as unknown as CommodoreClientDeps));
    cleanups.push(installGlobalPlugins(consoleEvents));

    mountNode = document.createElement("div");
    popupHost = document.createElement("div");
    document.body.append(mountNode, popupHost);
    root = createRoot(mountNode);
    act(() => {
      root!.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
          <GlobalPluginsStage />
        </PopupLayerProvider>,
      );
    });
    await flush();

    // 1) Start install on Server A; switch to Server B while inspect is in-flight; resolve stale inspect.
    const safeCard = [...mountNode!.querySelectorAll<HTMLElement>(".commodore-stage-card")].find((el) => el.textContent?.includes("ServerA Safe Skill"))!;
    const safeInstallBtn = [...safeCard.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.getAttribute("aria-label")?.startsWith("Install "))!;
    act(() => { safeInstallBtn.click(); });
    expect(resolveInspectA).not.toBeNull();

    await act(async () => {
      switchTo("srv-stage-b");
      await Promise.resolve();
    });
    await act(async () => {
      resolveInspectA!(Response.json({ plugin: { id: "safe-skill@official", name: "safe-skill", displayName: "ServerA Safe Skill", marketplace: "official" } }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Stale inspect must NEVER post /global/set to Server B or render a stale TrustPanel.
    expect(serverBMutations).toEqual([]);
    expect(mountNode!.querySelector(".commodore-palette-trust")).toBeNull();

    // 2) Switch back to Server A, trigger trust_required -> deferred follow-up inspect, then switch to Server B before it resolves.
    await act(async () => {
      switchTo("srv-stage-a");
      await Promise.resolve();
    });
    await flush();

    const lateTrustCard = [...mountNode!.querySelectorAll<HTMLElement>(".commodore-stage-card")].find((el) => el.textContent?.includes("ServerA Late Trust"))!;
    const lateTrustBtn = [...lateTrustCard.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.getAttribute("aria-label")?.startsWith("Install "))!;
    await act(async () => {
      lateTrustBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(resolveTrustFollowupA).not.toBeNull();

    await act(async () => {
      switchTo("srv-stage-b");
      await Promise.resolve();
    });
    await act(async () => {
      resolveTrustFollowupA!(Response.json({
        plugin: {
          id: "late-trust@official",
          name: "late-trust",
          displayName: "ServerA Late Trust",
          marketplace: "official",
          runs: [{ kind: "hook", label: "PreToolUse", command: "node ./late.mjs" }],
        },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mountNode!.querySelector(".commodore-palette-trust")).toBeNull();
    expect(serverBMutations).toEqual([]);

    // 3) Unmount while inspect is in-flight -> late resolve must not trigger /global/set.
    await act(async () => {
      switchTo("srv-stage-a");
      await Promise.resolve();
    });
    await flush();
    resolveInspectA = null;
    const beforeUnmountCount = serverAMutations.length;
    const safeCardAgain = [...mountNode!.querySelectorAll<HTMLElement>(".commodore-stage-card")].find((el) => el.textContent?.includes("ServerA Safe Skill"))!;
    const safeInstallAgain = [...safeCardAgain.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.getAttribute("aria-label")?.startsWith("Install "))!;
    act(() => { safeInstallAgain.click(); });
    expect(resolveInspectA).not.toBeNull();

    act(() => { root!.unmount(); });
    await act(async () => {
      resolveInspectA!(Response.json({ plugin: { id: "safe-skill@official", name: "safe-skill", displayName: "ServerA Safe Skill", marketplace: "official" } }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(serverAMutations.length).toBe(beforeUnmountCount);
  });
});
