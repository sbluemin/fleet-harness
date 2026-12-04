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
import { installCommodoreList } from "./commodore-list.js";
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

function mountStage() {
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const requests: Array<{ readonly path: string; readonly body: unknown }> = [];
  let globalState: GlobalPluginsView = {
    plugins: ["brief-skill@official"],
    objectiveExcluded: [],
    installedBy: {
      "dock-mcp@official": [{ commodoreId: "comm-alpha", alias: "Alpha" }],
    },
  };
  let alphaPlugins = ["dock-mcp@official"];
  let alphaExcluded: string[] = [];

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

      if (path.endsWith("/commodore/list")) {
        return Response.json({
          commodores: [{ commodoreId: "comm-alpha", label: "Alpha", alias: "Alpha" }],
        });
      }
      if (path.endsWith("/commodore/state")) {
        return Response.json({
          commodoreId: "comm-alpha",
          state: { plugins: alphaPlugins, objectiveExcluded: alphaExcluded },
        });
      }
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
        return Response.json({
          plugin: {
            ...base,
            runs: id === "guard-hook@workbench"
              ? [{ kind: "hook", label: "PreToolUse", command: "node ./check-boundary.mjs" }]
              : [],
          },
        });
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
        return Response.json(globalState);
      }
      if (path.endsWith("/commodore/plugins/set")) {
        const id = String(body.pluginId ?? "");
        const wantInstalled = Boolean(body.installed);
        if (wantInstalled && !alphaPlugins.includes(id)) alphaPlugins = [...alphaPlugins, id];
        if (!wantInstalled) {
          alphaPlugins = alphaPlugins.filter((item) => item !== id);
          alphaExcluded = alphaExcluded.filter((item) => item !== id);
        }
        return Response.json({
          commodoreId: "comm-alpha",
          state: { plugins: alphaPlugins, objectiveExcluded: alphaExcluded },
        });
      }
      return Response.json({});
    },
  });

  const fake = createFakeScreenSlots({ connections: [conn], appVersion: "1.0.0", layout: "wide" });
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
  cleanups.push(installCommodoreList(consoleEvents));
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

  return { requests };
}

describe("GlobalPluginsStage (Option A hub)", () => {
  it("supports top scope switching, IME-safe search, component filtering, scroll and exact trigger focus restore without mutating on inspection", async () => {
    const { requests } = mountStage();
    await flush();

    // Renders inline stage without a blocking modal dialog.
    expect(mountNode!.querySelector('[role="dialog"]')).toBeNull();
    expect(mountNode!.querySelector(".commodore-plugins-stage")).not.toBeNull();

    // Top scope bar includes Global, Commodore, and Marketplaces with real data.
    const scopeTabs = [...mountNode!.querySelectorAll<HTMLButtonElement>('.commodore-stage-scopes [role="tab"]')];
    expect(scopeTabs.length).toBe(3);
    expect(scopeTabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(scopeTabs[1]!.textContent).toContain("Alpha");

    // IME composition defers filtering until compositionend.
    const searchInput = mountNode!.querySelector<HTMLInputElement>(".commodore-palette-input")!;
    act(() => {
      searchInput.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      setInputValue(searchInput, "Dock");
    });
    expect(mountNode!.querySelectorAll(".commodore-stage-card").length).toBe(3);

    act(() => {
      searchInput.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "Dock" }));
    });
    expect(mountNode!.querySelectorAll(".commodore-stage-card").length).toBe(1);
    expect(mountNode!.querySelector(".commodore-stage-card")?.textContent).toContain("Dock MCP");

    // Clear search and verify component type radio filtering (MCP -> 1 card, All -> 3 cards).
    const clearBtn = mountNode!.querySelector<HTMLButtonElement>(".commodore-search-clear")!;
    act(() => { clearBtn.click(); });
    expect(mountNode!.querySelectorAll(".commodore-stage-card").length).toBe(3);

    const mcpRadio = [...mountNode!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((el) => el.textContent === "MCP")!;
    act(() => { mcpRadio.click(); });
    expect(mcpRadio.getAttribute("aria-checked")).toBe("true");
    expect(mountNode!.querySelectorAll(".commodore-stage-card").length).toBe(1);

    // Open detail via the second trigger button ("View details") at a non-zero scrollTop.
    const scroller = mountNode!.querySelector<HTMLDivElement>(".commodore-plugins-stage-scroll")!;
    scroller.scrollTop = 180;
    const detailTrigger = mountNode!.querySelector<HTMLButtonElement>('[data-trigger-key="card-detail:dock-mcp@official"]')!;
    await act(async () => {
      detailTrigger.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Detail shows new-session notice and moves focus to contextual back button.
    const backBtn = mountNode!.querySelector<HTMLButtonElement>(".commodore-stage-back-btn")!;
    expect(backBtn).not.toBeNull();
    expect(document.activeElement).toBe(backBtn);
    expect(mountNode!.textContent).toContain("Changes apply from the next new session.");

    // Inspection alone must never send mutating requests.
    expect(requests.some((req) => req.path.endsWith("/set") || req.path.endsWith("/update") || req.path.endsWith("/auth/action"))).toBe(false);

    // Returning via Escape restores filter, scrollTop, and exact clicked trigger button focus.
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(mountNode!.querySelector(".commodore-stage-detail")).toBeNull();
    expect(scroller.scrollTop).toBe(180);
    expect(document.activeElement?.getAttribute("data-trigger-key")).toBe("card-detail:dock-mcp@official");
    const mcpRadioAfter = [...mountNode!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((el) => el.textContent === "MCP")!;
    expect(mcpRadioAfter.getAttribute("aria-checked")).toBe("true");

    // Reset filter and verify My plugins -> detail -> contextual back -> Home round-trip.
    const allRadio = [...mountNode!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((el) => el.textContent === "All")!;
    act(() => { allRadio.click(); });
    const openMyBtn = mountNode!.querySelector<HTMLButtonElement>('[data-stage-open-my="1"]')!;
    act(() => { openMyBtn.click(); });
    const myViewBtn = mountNode!.querySelector<HTMLButtonElement>('[data-trigger-key="my-view:brief-skill@official"]')!;
    await act(async () => {
      myViewBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const backToMy = mountNode!.querySelector<HTMLButtonElement>(".commodore-stage-back-btn")!;
    expect(backToMy.textContent).toContain("My plugins");
    act(() => { backToMy.click(); });
    expect(document.activeElement?.getAttribute("data-trigger-key")).toBe("my-view:brief-skill@official");
  });

  it("enforces command trust before install and 2-step removal confirmation with multi-step Escape", async () => {
    const { requests } = mountStage();
    await flush();

    // Installing a plugin with hook commands must stop at TrustPanel before posting /global/set.
    const guardCard = [...mountNode!.querySelectorAll<HTMLElement>(".commodore-stage-card")].find((el) => el.textContent?.includes("Guard Hook"))!;
    const installBtn = [...guardCard.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === "Install")!;
    await act(async () => {
      installBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(requests.some((req) => req.path.endsWith("/commodore/plugins/global/set"))).toBe(false);
    const trustPanel = guardCard.querySelector<HTMLElement>(".commodore-palette-trust");
    expect(trustPanel).not.toBeNull();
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
    act(() => { removeBtn.click(); });
    const confirmRemoveBtn = [...mountNode!.querySelectorAll<HTMLButtonElement>(".commodore-plugin-detail-notice-actions button")].find((el) => el.textContent === "Remove")!;
    await act(async () => {
      confirmRemoveBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requests.some((req) => req.path.endsWith("/commodore/plugins/global/set") && (req.body as { pluginId?: string; installed?: boolean }).pluginId === "brief-skill@official" && (req.body as { installed?: boolean }).installed === false)).toBe(true);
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
        if (path.endsWith("/commodore/plugins/global/list")) return Response.json({ plugins: [], objectiveExcluded: [], installedBy: {} });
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
          return Response.json({ plugins: [id], objectiveExcluded: [], installedBy: {} });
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
        if (path.endsWith("/commodore/plugins/global/list")) return Response.json({ plugins: [], objectiveExcluded: [], installedBy: {} });
        if (path.endsWith("/commodore/plugins/auth/status")) return Response.json({ checked: true, plugins: [] });
        if (path.endsWith("/commodore/plugins/global/set") || path.endsWith("/commodore/plugins/set")) {
          serverBMutations.push(String(body.pluginId ?? ""));
        }
        return Response.json({});
      },
    });

    const fake = createFakeScreenSlots({ connections: [connA, connB], appVersion: "1.0.0", layout: "wide" });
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
    cleanups.push(installCommodoreList(consoleEvents));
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
    const safeInstallBtn = [...safeCard.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === "Install")!;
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
    const lateTrustBtn = [...lateTrustCard.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === "Install")!;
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
    const safeInstallAgain = [...safeCardAgain.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === "Install")!;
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
