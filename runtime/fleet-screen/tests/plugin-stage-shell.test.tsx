// @vitest-environment jsdom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { DESKTOP_BROWSER_OPEN_PATH } from "@fleet-console/protocol/desktop/browser-surface";
import { BrowserDesktopEntryPanel } from "../features/workspace/client/conversation/context-rail/browser-chip.js";

import { MemoryRouter } from "react-router-dom";
import { ObjectiveSearch } from "../core/client/src/chrome/components/objective-search.js";
import { useConsoleState } from "../core/client/src/hooks/use-store.js";
import { getRailStoreSnapshot, openRailPanel, resetRailStoreHydration } from "../core/client/src/chrome/rail/rail-store.js";
import { FeatureRegistryProvider, useFeatureRegistry, type FeatureRegistry } from "../core/client/src/integration/feature-registry.js";
import { closeObjectiveSearch, getState, openObjectiveSearch, setState } from "../core/client/src/integration/store.js";
import { replaceCommodoreList, setZoneCommodore } from "../features/commodore/client/commodore-list.js";
import { bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { bindScreenSlotsForTest } from "../core/client/src/runtime/screen-runtime.js";
import { bindActiveServerController, bindActiveServerForTest, createActiveServerController } from "../core/client/src/runtime/server-bucket.js";
import { createServerStore, createServerStoreRegistry } from "../core/client/src/runtime/server-store.js";
import { GlobalPluginsEntry } from "../features/commodore/client/commodore-plugins.js";
import { installCommodoreState } from "../features/commodore/client/commodore-state.js";
import type { CommodoreClientDeps } from "../features/commodore/client/deps.js";
import { installGlobalPlugins } from "../features/commodore/client/global-plugins.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";
import { openCommanderConversation } from "../features/workspace/client/commander-tab/commander-navigation.js";
import {
  __resetCommandBoardStoreForTests,
  clearCommandBoardWorldReturn,
  closeCommandBoard,
  getCommandBoardState,
  isCommandBoardOpen,
  openCommandBoard,
  restoreCommandBoardFromWorld,
  setCommandBoardSelectedCardId,
  suspendCommandBoardForWorld,
} from "../features/workspace/client/command-board/command-board-store.js";
import { __resetConversationComposerFocusForTests, focusComposerDomElement, useRegisterStageComposer } from "../features/workspace/client/conversation/conversation-composer-focus.js";
import { registerContextRailProvider } from "../features/workspace/client/conversation/context-rail/registry.js";
import { getContextRailState } from "../features/workspace/client/conversation/context-rail/store.js";
import { ConversationRightRail, ConversationShellHost, ConversationStage } from "../features/workspace/client/conversation/conversation-shell.js";
import { getConversationSurface, openConversationSurface } from "../features/workspace/client/conversation/conversation-surface-store.js";
import { bindAdmiralChat } from "../features/admiral/client/admiral-state.js";
import { __resetStageViewStoreForTests, closeStageView, isStageViewOpen, openStageView } from "../features/workspace/client/conversation/stage-view-store.js";
import { createSidebarContextNavigator, dispatchSidebarObjectiveSelection } from "../features/workspace/client/sidebar/sidebar-context-navigator.js";
import {
  enterTheWorld,
  getWorldStoreSnapshot,
  onWorldExitToConsole,
  resolveWorldForegroundContext,
  suspendTheWorld,
  unloadTheWorld,
} from "../features/the-world/client/world-store.js";
import { openWorkbenchTile, resetWorkbenchForTest } from "../features/workspace/client/conversation/workbench/workbench-store.js";
import type { ConversationSurfaceDescriptor } from "../features/workspace/shared/conversation-surfaces.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof Range !== "undefined" && typeof Range.prototype.getBoundingClientRect !== "function") {
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}
if (typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.scrollIntoView !== "function") {
  HTMLElement.prototype.scrollIntoView = () => {};
}

const SURFACE_WITH_RAIL_ID = "test-commodore-with-rail";
const SURFACE_PLAIN_ID = "test-commodore-plain";
const contextSession = {
  id: "ctx-session-1", name: "Commodore", role: "commodore" as const, focus: true,
  measure: { occupied: 1000, max: 10000, slices: [], memoryFiles: [], mcpTools: [], skills: [{ name: "proofread", tokens: 200 }] },
};

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  popupHost?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  __resetStageViewStoreForTests();
  __resetCommandBoardStoreForTests();
  __resetConversationComposerFocusForTests();
  resetWorkbenchForTest();
  resetRailStoreHydration();
  vi.restoreAllMocks();
});

function createTestRegistry(base: FeatureRegistry, options: {
  readonly worldActiveRef: { current: boolean };
  readonly onWorldClose: () => void;
  readonly worldListeners?: Set<() => void>;
  readonly extraSurfaces?: readonly (ConversationSurfaceDescriptor & { readonly pluginId: string })[];
}): FeatureRegistry {
  const worldListeners = options.worldListeners ?? new Set<() => void>();
  const extraIds = new Set((options.extraSurfaces ?? []).map((surface) => surface.id));
  const surfaceWithRail: ConversationSurfaceDescriptor = {
    id: SURFACE_WITH_RAIL_ID,
    title: () => contextSession.name,
    avatarHeader: ({ params }) => params.header ? {
      lead: { key: "commodore:c1", role: "commodore", label: contextSession.name },
      context: contextSession,
    } : null,
    render: () => <div data-testid="surface-with-rail-body">Conversation With Rail</div>,
  };
  const surfacePlain: ConversationSurfaceDescriptor = {
    id: SURFACE_PLAIN_ID,
    title: () => "Plain Surface",
    render: () => <div data-testid="surface-plain-body">Plain Conversation</div>,
  };
  return {
    ...base,
    stageViews: [
      ...base.stageViews.filter((view) => view.id !== "global-plugins"),
      { id: "global-plugins", render: () => <div data-testid="plugins-stage-body">Global Plugins Stage</div> },
    ],
    railEntries: [
      ...base.railEntries,
      { id: "test-extra-rail", title: "Extra", icon: null, scope: "fleet", opensWithoutTheater: true, conversationTab: true, panes: ["test-extra-pane"], pluginId: "test" },
    ],
    panes: [
      ...base.panes,
      { id: "test-extra-pane", role: "primary", mounts: ["rail"], title: () => "Extra", render: () => <div data-testid="extra-rail-body">Extra Rail</div> },
    ],
    conversationSurfaces: [
      ...base.conversationSurfaces.filter((surface) => !extraIds.has(surface.id)),
      { ...surfaceWithRail, pluginId: "test" },
      { ...surfacePlain, pluginId: "test" },
      ...(options.extraSurfaces ?? []),
    ],
    theWorld: {
      ...base.theWorld,
      isEnabled: () => true,
      subscribeEnabled: () => () => {},
      isActive: () => options.worldActiveRef.current,
      subscribeActive: (listener) => {
        worldListeners.add(listener);
        return () => { worldListeners.delete(listener); };
      },
      getContext: () => (options.worldActiveRef.current ? "world" : "console"),
      subscribeContext: (listener) => {
        worldListeners.add(listener);
        return () => { worldListeners.delete(listener); };
      },
      isLoaded: () => options.worldActiveRef.current,
      subscribeLoaded: (listener) => {
        worldListeners.add(listener);
        return () => { worldListeners.delete(listener); };
      },
      suspend: () => {
        if (!options.worldActiveRef.current) return;
        options.worldActiveRef.current = false;
        options.onWorldClose();
        for (const listener of worldListeners) listener();
      },
      unload: () => {
        if (!options.worldActiveRef.current) return;
        options.worldActiveRef.current = false;
        options.onWorldClose();
        for (const listener of worldListeners) listener();
      },
      close: () => {
        if (!options.worldActiveRef.current) return;
        options.worldActiveRef.current = false;
        options.onWorldClose();
        for (const listener of worldListeners) listener();
      },
      Layer: () => (options.worldActiveRef.current ? <div data-testid="world-layer">The World</div> : null),
    },
  };
}

function setupShellHarness() {
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const conn = createFakeServerConnection({
    id: "srv-stage",
    kind: "home",
    status: "open",
    onRequest: (path) => {
      if (path.endsWith("/commodore/plugins/global/list")) {
        return Response.json({ plugins: ["alpha@official"], objectiveExcluded: [] });
      }
      if (path.endsWith("/commodore/marketplaces/list")) {
        return Response.json({ marketplaces: [], plugins: [] });
      }
      return Response.json({});
    },
  });
  const fake = createFakeScreenSlots({ connections: [conn] });
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  const store = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  cleanups.push(() => store.dispose());
  cleanups.push(bindActiveServerForTest(store));

  const consoleEvents = { subscribe: () => () => {}, onReconnect: () => () => {} };
  cleanups.push(installCommodoreState({
    api: { fetch: (path: string, init?: RequestInit) => conn.request(path, init), url: (path: string) => path },
    consoleEvents,
    consoleState: { subscribe: () => () => {}, getConnection: () => "live" },
    experiments: { read: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, commandBoard: true }), subscribe: () => () => {} },
  } as unknown as CommodoreClientDeps));
  cleanups.push(installGlobalPlugins(consoleEvents));

  // Enable theWorld experiment on this server store for stage shell transitions.
  hydrateGlobalSettings({
    experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, commandBoard: true, theWorld: true },
    shortcuts: {},
  } as unknown as Parameters<typeof hydrateGlobalSettings>[0], store);

  const onUnifiedAction = vi.fn();
  // Register a lightweight context-rail provider for SURFACE_WITH_RAIL_ID so we observe ContextRail hide/restore.
  cleanups.push(registerContextRailProvider(({ scope, children }) => {
    if (scope.kind !== "surface" || scope.surfaceId !== SURFACE_WITH_RAIL_ID) return null;
    if (scope.params.multi) {
      return children([
        contextSession,
        {
          id: "ctx-session-2",
          name: "Scout",
          role: "member" as const,
          focus: false,
          measure: { occupied: 6000, max: 10000, slices: [{ name: "Messages", tokens: 4500 }], memoryFiles: [], mcpTools: [], skills: [] },
          actions: [{ id: "view-team", label: "View team", onPress: onUnifiedAction }],
        },
      ]);
    }
    return children([contextSession]);
  }));

  popupHost = document.createElement("div");
  document.body.append(popupHost);
  fake.popups.root.set(popupHost);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);

  const worldActiveRef = { current: false };
  const onWorldClose = vi.fn();

  function Harness() {
    const base = useFeatureRegistry();
    const registry = createTestRegistry(base, { worldActiveRef, onWorldClose });
    const railApi = {
      fetch: async () => new Response("{}", { status: 200 }),
      url: (path: string) => path,
      subscribe: () => () => {},
      resync: () => () => {},
    };
    return (
      <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
        <FeatureRegistryProvider value={registry}>
          <ConversationShellHost />
          <div className="side-bar-nav-wrap">
            <GlobalPluginsEntry />
          </div>
          <ConversationStage
            state={getState()}
            insets={{ top: 0, right: 0, bottom: 0, left: 0 }}
            language="en"
            objectiveRecordKinds={[]}
            onClose={() => {}}
            toolContext={{
              language: "en",
              theme: "dark",
              theaterId: "t1",
              commodoreId: "c1",
              pathContext: { kind: "root", relPath: null, label: "Theater" },
              api: railApi,
            } as unknown as Parameters<typeof ConversationStage>[0]["toolContext"]}
          />
          <ConversationRightRail theaterId="t1" api={railApi} />
        </FeatureRegistryProvider>
      </PopupLayerProvider>
    );
  }

  act(() => {
    root!.render(<Harness />);
  });

  return { store, fake, worldActiveRef, onWorldClose, onUnifiedAction };
}

describe("plugin stage shell integration", () => {
  it("enters GlobalPluginsStage idempotently on desktop without a modal scrim, and exits cleanly via other navigation", () => {
    const { store, worldActiveRef, onWorldClose } = setupShellHarness();

    act(() => {
      openConversationSurface(SURFACE_PLAIN_ID, {}, store);
    });
    expect(mountNode!.querySelector('[data-testid="surface-plain-body"]')).not.toBeNull();

    const navBtn = mountNode!.querySelector<HTMLButtonElement>(".commodore-plugins-nav")!;
    expect(navBtn).not.toBeNull();
    expect(navBtn.getAttribute("aria-haspopup")).toBeNull();
    expect(navBtn.getAttribute("aria-current")).toBeNull();

    // Clicking Plugins opens the right-hand stage body with no modal or scrim.
    act(() => { navBtn.click(); });
    expect(isStageViewOpen("global-plugins")).toBe(true);
    expect(navBtn.getAttribute("aria-current")).toBe("page");
    expect(navBtn.classList.contains("is-active")).toBe(true);
    expect(mountNode!.querySelector('[data-testid="plugins-stage-body"]')).not.toBeNull();
    expect(mountNode!.querySelector('[data-testid="surface-plain-body"]')).toBeNull();
    expect(popupHost!.querySelector('[aria-modal="true"]')).toBeNull();

    // Clicking Plugins again while already active is idempotent (does NOT toggle back to conversation).
    act(() => { navBtn.click(); });
    expect(isStageViewOpen("global-plugins")).toBe(true);
    expect(mountNode!.querySelector('[data-testid="plugins-stage-body"]')).not.toBeNull();

    // Flow opens in the chat window, so the Plugins stage stays put and neither closes the other.
    act(() => { expect(openCommandBoard(undefined, store)).toBe(true); });
    expect(isCommandBoardOpen(store)).toBe(true);
    expect(isStageViewOpen("global-plugins")).toBe(true);
    expect(mountNode!.querySelector('[data-testid="plugins-stage-body"]')).not.toBeNull();
    act(() => { navBtn.click(); });
    expect(isCommandBoardOpen(store)).toBe(true);
    act(() => { closeCommandBoard(store); });

    // Opening Plugins while The World is active closes The World.
    worldActiveRef.current = true;
    act(() => { openStageView("global-plugins"); });
    expect(onWorldClose).toHaveBeenCalledTimes(1);
    expect(worldActiveRef.current).toBe(false);

    // Navigating to another conversation exits Plugins without stealing focus from a focused destination control.
    const externalFocus = document.createElement("button");
    mountNode!.append(externalFocus);
    externalFocus.focus();
    act(() => { openConversationSurface(SURFACE_PLAIN_ID, {}, store); });
    expect(isStageViewOpen("global-plugins")).toBe(false);
    expect(mountNode!.querySelector('[data-testid="surface-plain-body"]')).not.toBeNull();
    expect(document.activeElement).toBe(externalFocus);

    // Navigating via openCommanderConversation also exits Plugins stage cleanly.
    act(() => { navBtn.click(); });
    expect(isStageViewOpen("global-plugins")).toBe(true);
    act(() => { openCommanderConversation("c1", "obj-1"); });
    expect(isStageViewOpen("global-plugins")).toBe(false);
  });

  it("hides right conversation rail chrome on Plugins entry, restores it on return, and avoids false reappearance on non-sidebar bodies", () => {
    const { store, onUnifiedAction } = setupShellHarness();

    // 1) Conversation with ContextRail OPEN and ConversationWorkbench OPEN.
    act(() => {
      openConversationSurface(SURFACE_WITH_RAIL_ID, { header: true }, store);
    });
    act(() => {
      openWorkbenchTile({ kind: "surface", surfaceId: "test-workbench-surface", params: {} }, {}, store);
    });
    expect(mountNode!.querySelector(".context-rail-overlay")).not.toBeNull();
    expect(mountNode!.querySelector(".conversation-workbench")).not.toBeNull();

    // A header session replaces only its rail entry and keeps the original detail and dismissal paths.
    const trigger = mountNode!.querySelector<HTMLButtonElement>("[data-context-header-trigger]")!;
    expect(mountNode!.querySelector(".context-rail-chip .context-rail-pct")).toBeNull();
    act(() => { trigger.click(); });
    const detail = mountNode!.querySelector<HTMLButtonElement>(".context-rail-detail-head")!;
    act(() => { detail.click(); });
    expect(mountNode!.querySelector(".context-rail-origin-section")).not.toBeNull();
    act(() => { detail.focus(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.activeElement).toBe(trigger);
    expect(getContextRailState(store).flyout).toBeNull();
    act(() => { trigger.click(); });
    expect(getContextRailState(store).flyout).toBe("ctx-session-1");

    // Enter Plugins -> ContextRail hidden, flyout cleared, ConversationWorkbench hidden.
    const navBtn = mountNode!.querySelector<HTMLButtonElement>(".commodore-plugins-nav")!;
    act(() => { navBtn.click(); });
    expect(mountNode!.querySelector('[data-testid="plugins-stage-body"]')).not.toBeNull();
    expect(mountNode!.querySelector(".context-rail-overlay")).toBeNull();
    expect(mountNode!.querySelector(".conversation-workbench")).toBeNull();
    expect(getRailStoreSnapshot(store).railOccupiedPx).toBe(0);
    expect(getContextRailState(store).flyout).toBeNull();

    // Return to conversation -> ContextRail (open) and ConversationWorkbench (open) restore.
    act(() => { openConversationSurface(SURFACE_WITH_RAIL_ID, {}, store); });
    expect(mountNode!.querySelector(".context-rail-overlay")).not.toBeNull();
    expect(mountNode!.querySelector(".conversation-workbench")).not.toBeNull();

    // Without the avatar header the same session must still be reachable through the rail.
    const railChip = mountNode!.querySelector<HTMLButtonElement>(".context-rail-chip:has(.context-rail-pct)")!;
    act(() => { railChip.click(); });
    expect(getContextRailState(store).flyout).toBe(contextSession.id);
    act(() => { railChip.click(); });
    expect(getContextRailState(store).flyout).toBeNull();

    // Multi-session conversations collapse into a single unified context button showing peak % and participant count,
    // while keeping per-participant breakdowns, actions, and Escape focus restoration intact.
    act(() => { openConversationSurface(SURFACE_WITH_RAIL_ID, { multi: true }, store); });
    const railOverlay = mountNode!.querySelector(".context-rail-overlay")!;
    expect(railOverlay.classList.contains("has-floating")).toBe(false);
    const unifiedChips = mountNode!.querySelectorAll<HTMLButtonElement>("[data-context-unified]");
    expect(unifiedChips).toHaveLength(1);
    const unifiedTrigger = unifiedChips[0]!;
    expect(unifiedTrigger.querySelector(".context-rail-unified-count")?.textContent).toBe("2");
    expect(unifiedTrigger.querySelector(".context-rail-unified-ring-pct")?.textContent).toBe("60%");
    act(() => { unifiedTrigger.click(); });
    expect(railOverlay.classList.contains("has-floating")).toBe(true);
    const unifiedRows = mountNode!.querySelectorAll<HTMLButtonElement>(".context-rail-unified-head");
    expect(unifiedRows).toHaveLength(2);
    act(() => { unifiedRows[1]!.click(); });
    expect(mountNode!.querySelector(".context-rail-unified-card-body")?.textContent).toContain("Messages");
    const actionBtn = mountNode!.querySelector<HTMLButtonElement>(".context-rail-unified-action")!;
    expect(actionBtn.textContent).toBe("View team");
    act(() => { actionBtn.click(); });
    expect(onUnifiedAction).toHaveBeenCalledTimes(1);
    expect(getContextRailState(store).flyout).toBeNull();
    expect(railOverlay.classList.contains("has-floating")).toBe(false);
    act(() => { unifiedTrigger.click(); });
    expect(railOverlay.classList.contains("has-floating")).toBe(true);
    act(() => { unifiedTrigger.focus(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.activeElement).toBe(unifiedTrigger);
    expect(getContextRailState(store).flyout).toBeNull();
    expect(railOverlay.classList.contains("has-floating")).toBe(false);

    // Without a native PageSlot (web), clicking the right-rail browser chip opens the Desktop entry guide
    // with the official release download link instead of staying disabled, and Escape restores chip focus.
    const browserChip = mountNode!.querySelector<HTMLButtonElement>('[data-edge-chip="browser"]')!;
    expect(browserChip.getAttribute("aria-disabled")).toBeNull();
    expect(browserChip.getAttribute("aria-expanded")).toBe("false");
    act(() => { browserChip.click(); });
    expect(browserChip.getAttribute("aria-expanded")).toBe("true");
    const entryPanel = mountNode!.querySelector<HTMLElement>('[data-browser-desktop-entry="true"]');
    expect(entryPanel).not.toBeNull();
    const openLink = entryPanel!.querySelector<HTMLAnchorElement>('[data-browser-desktop-open="true"]');
    expect(openLink?.getAttribute("href")).toBe("fleet://browser");
    const downloadLink = entryPanel!.querySelector<HTMLAnchorElement>('[data-browser-desktop-download="true"]');
    expect(downloadLink?.getAttribute("href")).toBe("https://github.com/sbluemin/fleet-harness/releases/latest");
    act(() => { browserChip.focus(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.activeElement).toBe(browserChip);
    expect(mountNode!.querySelector('[data-browser-desktop-entry="true"]')).toBeNull();
    expect(browserChip.getAttribute("aria-expanded")).toBe("false");

    // 2) Enter Plugins, then leave to a non-sidebar body (Command Board & Plain Surface) -> ContextRail does NOT appear.
    act(() => { navBtn.click(); });
    act(() => { openCommandBoard(undefined, store); });
    expect(isCommandBoardOpen(store)).toBe(true);
    expect(mountNode!.querySelector(".context-rail-overlay")).toBeNull();

    act(() => { navBtn.click(); });
    act(() => { openConversationSurface(SURFACE_PLAIN_ID, {}, store); });
    expect(mountNode!.querySelector('[data-testid="surface-plain-body"]')).not.toBeNull();
    expect(mountNode!.querySelector(".context-rail-overlay")).toBeNull();

    // 3) Non-surface RightRail panel hides visually/width-wise during Plugins without losing activePanelId, and restores on return.
    act(() => { openRailPanel("test-extra-rail"); });
    expect(mountNode!.querySelector(".right-rail.is-open")).not.toBeNull();
    expect(getRailStoreSnapshot(store).activePanelId).toBe("test-extra-rail");

    act(() => { navBtn.click(); });
    expect(mountNode!.querySelector(".right-rail.is-open")).toBeNull();
    expect(getRailStoreSnapshot(store).railOccupiedPx).toBe(0);
    expect(getRailStoreSnapshot(store).activePanelId).toBe("test-extra-rail");

    act(() => { openConversationSurface(SURFACE_PLAIN_ID, {}, store); });
    expect(mountNode!.querySelector(".right-rail.is-open")).not.toBeNull();
    expect(getRailStoreSnapshot(store).activePanelId).toBe("test-extra-rail");
  });

  it("closes Plugins stage on server switch", () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      status: "open",
      onRequest: () => Response.json({ marketplaces: [], plugins: [], objectiveExcluded: [] }),
    });
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      status: "open",
      onRequest: () => Response.json({ marketplaces: [], plugins: [], objectiveExcluded: [] }),
    });
    const fake = createFakeScreenSlots({ connections: [connA, connB] });
    cleanups.push(bindScreenSlotsForTest(fake.slots));

    const serverRegistry = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: testStorage.storage });
    const controller = createActiveServerController(serverRegistry);
    const unbindController = bindActiveServerController(controller);
    cleanups.push(() => {
      unbindController();
      controller.dispose();
      serverRegistry.disposeAll();
    });

    const consoleEvents = { subscribe: () => () => {}, onReconnect: () => () => {} };
    cleanups.push(installCommodoreState({
      api: { fetch: (path: string, init?: RequestInit) => (controller.active()?.request(path, init) ?? connA.request(path, init)), url: (path: string) => path },
      consoleEvents,
      consoleState: { subscribe: () => () => {}, getConnection: () => "live" },
      experiments: { read: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }), subscribe: () => () => {} },
    } as unknown as CommodoreClientDeps));
    cleanups.push(installGlobalPlugins(consoleEvents));

    popupHost = document.createElement("div");
    document.body.append(popupHost);
    fake.popups.root.set(popupHost);
    mountNode = document.createElement("div");
    document.body.append(mountNode);
    root = createRoot(mountNode);

    act(() => {
      root!.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
          <GlobalPluginsEntry />
        </PopupLayerProvider>,
      );
    });

    // Server switch A -> B closes the Plugins stage cleanly.
    act(() => { expect(openStageView("global-plugins")).toBe(true); });
    expect(isStageViewOpen("global-plugins")).toBe(true);

    act(() => {
      const storeB = serverRegistry.get("srv-b");
      controller.commitSwitch(storeB);
    });
    expect(isStageViewOpen("global-plugins")).toBe(false);
  });

  it("dispatches sidebar commodore/objective/taskforce actions strictly by foreground context across world -> suspend -> console -> world re-entry", () => {
    unloadTheWorld();
    const calls: string[] = [];
    const theWorldPort = {
      getContext: () => resolveWorldForegroundContext(getWorldStoreSnapshot().lifecycle),
      suspend: () => {
        calls.push("world:suspend");
        suspendTheWorld();
      },
      focusCommodore: (id: string) => calls.push(`world:commodore:${id}`),
      focusObjective: (cid: string, oid: string) => calls.push(`world:objective:${cid}/${oid}`),
      openTaskforce: (id: string) => calls.push(`world:taskforce:${id}`),
    };
    const nav = createSidebarContextNavigator({
      theWorld: theWorldPort,
      openCommodoreInConsole: (id) => calls.push(`console:commodore:${id}`),
      reselectCommodoreInConsole: (id) => calls.push(`console:reselect:${id}`),
      syncCommodoreInWorld: (id) => calls.push(`world:sync:${id}`),
      openObjectiveInConsole: (cid, oid) => calls.push(`console:objective:${cid}/${oid}`),
      openTaskforceInConsole: (id) => calls.push(`console:taskforce:${id}`),
      syncTaskforceInWorld: (id) => calls.push(`world:sync-tf:${id}`),
      closeStageView: () => calls.push("stage:close"),
    });

    // 1. Enter The World -> foreground is "world", opening Objectives suspends The World without unloading.
    enterTheWorld({ reducedMotion: true });
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");
    nav.openConsoleSurface(() => calls.push("console:commandBoard"), () => calls.push("console:toggleCommandBoard"));
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
    expect(calls).toEqual(["world:suspend", "console:commandBoard"]);

    // 2. While suspended in background, sidebar clicks MUST route to normal Console chat, never in-world jump.
    calls.length = 0;
    nav.openCommodore("cmd-1", null, false);
    dispatchSidebarObjectiveSelection(theWorldPort, "cmd-1", "obj-1", (cid, oid) => calls.push(`console:objective:${cid}/${oid}`));
    nav.openTaskforce("tf-1");
    expect(calls).toEqual([
      "console:commodore:cmd-1",
      "console:objective:cmd-1/obj-1",
      "stage:close",
      "console:taskforce:tf-1",
    ]);

    // 3. Explicitly re-entering The World switches foreground back to "world" (resumeDive=true) and restores in-world dispatch.
    calls.length = 0;
    enterTheWorld({ reducedMotion: true });
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");
    expect(getWorldStoreSnapshot().resumeDive).toBe(true);
    nav.openCommodore("cmd-2", null, false);
    dispatchSidebarObjectiveSelection(theWorldPort, "cmd-2", "obj-2", (cid, oid) => calls.push(`console:objective:${cid}/${oid}`));
    nav.openTaskforce("tf-2");
    expect(calls).toEqual([
      "world:sync:cmd-2",
      "world:commodore:cmd-2",
      "console:objective:cmd-2/obj-2",
      "world:objective:cmd-2/obj-2",
      "stage:close",
      "world:sync-tf:tf-2",
      "world:taskforce:tf-2",
    ]);

    unloadTheWorld();
  });

  it("ObjectiveSearch dispatches commodore, commander, and member selections through the screen context dispatcher and syncs browser space", () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const conn = createFakeServerConnection({
      id: "srv-palette",
      kind: "home",
      status: "open",
      onRequest: () => Response.json({}),
    });
    const fake = createFakeScreenSlots({ connections: [conn], withPages: true });
    cleanups.push(bindScreenSlotsForTest(fake.slots));

    const store = createServerStore({ connection: conn, screenStorage: testStorage.storage });
    cleanups.push(() => store.dispose());
    cleanups.push(bindActiveServerForTest(store));

    hydrateGlobalSettings({
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, commandBoard: true, theWorld: true },
      shortcuts: {},
    } as unknown as Parameters<typeof hydrateGlobalSettings>[0], store);

    const cmdAlpha = "11111111-2222-4333-8444-555555555551";
    const cmdBeta = "11111111-2222-4333-8444-555555555552";
    const browserSurface = { connectionId: "srv-palette", surfaceId: "global" };
    const now = Date.now();
    replaceCommodoreList([
      {
        commodoreId: cmdAlpha,
        label: "Alpha Commodore",
        alias: "Alpha Commodore",
        run: { phase: "idle" },
        theaters: [],
      } as never,
      {
        commodoreId: cmdBeta,
        label: "Beta Commodore",
        alias: "Beta Commodore",
        run: { phase: "idle" },
        theaters: [],
      } as never,
    ]);
    setZoneCommodore(cmdAlpha);
    setState({
      objectiveRecords: [
        {
          id: "obj-beta",
          commodoreId: cmdBeta,
          theaterId: "th-beta",
          title: "Beta Camp",
          sessions: [
            {
              id: "mem-beta",
              title: "Beta Scout",
              ts: { createdAt: now, updatedAt: now },
            },
          ],
          ts: { createdAt: now, updatedAt: now },
        },
      ],
    });

    popupHost = document.createElement("div");
    document.body.append(popupHost);
    fake.popups.root.set(popupHost);

    mountNode = document.createElement("div");
    document.body.append(mountNode);
    root = createRoot(mountNode);

    const worldActiveRef = { current: true };
    const focusCommodore = vi.fn();
    const focusObjective = vi.fn();
    const openTaskforce = vi.fn();

    function PaletteHarness() {
      const base = useFeatureRegistry();
      const state = useConsoleState();
      const baseTest = createTestRegistry(base, { worldActiveRef, onWorldClose: () => {} });
      const registry: FeatureRegistry = {
        ...baseTest,
        theWorld: {
          ...baseTest.theWorld,
          focusCommodore,
          focusObjective,
          openTaskforce,
        },
      };
      return (
        <MemoryRouter initialEntries={["/objectives"]}>
          <FeatureRegistryProvider value={registry}>
            <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
              <ObjectiveSearch state={state} railPanels={[]} plugins={[]} theaterSections={[]} />
            </PopupLayerProvider>
          </FeatureRegistryProvider>
        </MemoryRouter>
      );
    }

    act(() => {
      root!.render(<PaletteHarness />);
    });

    const clickOption = (text: string) => {
      const options = Array.from(popupHost!.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      const target = options.find((el) => el.textContent?.includes(text));
      expect(target, `palette option containing "${text}"`).toBeDefined();
      act(() => { target!.click(); });
    };

    // 1. World context: selecting commodore, commander objective, and member routes through theWorld focus ports and syncs browser space.
    act(() => { openObjectiveSearch(); });
    clickOption("Beta Commodore");
    expect(focusCommodore).toHaveBeenCalledTimes(1);
    expect(focusCommodore).toHaveBeenCalledWith(cmdBeta);
    expect(fake.pages!.selectedSpaces.at(-1)).toEqual({ surface: browserSurface, spaceId: `commodore:${cmdBeta}` });

    act(() => { openObjectiveSearch(); });
    clickOption("Beta Camp");
    expect(focusObjective).toHaveBeenCalledTimes(1);
    expect(focusObjective).toHaveBeenCalledWith(cmdBeta, "obj-beta");
    expect(getState().activeObjectiveId).toBe("obj-beta");
    expect(fake.pages!.selectedSpaces.at(-1)).toEqual({ surface: browserSurface, spaceId: `commodore:${cmdBeta}` });

    act(() => { openObjectiveSearch("mem-beta"); });
    clickOption("mem-beta");
    expect(focusObjective).toHaveBeenCalledTimes(2);
    expect(focusObjective).toHaveBeenLastCalledWith(cmdBeta, "obj-beta");
    expect(getState().activeObjectiveId).toBe("obj-beta");
    expect(getState().nestedBodySelection["obj-beta"]).toBe("mem-beta");
    expect(fake.pages!.selectedSpaces.at(-1)).toEqual({ surface: browserSurface, spaceId: `commodore:${cmdBeta}` });

    // 2. Console context: world focus ports must not fire while console selection and browser space sync still work.
    worldActiveRef.current = false;
    focusCommodore.mockClear();
    focusObjective.mockClear();
    act(() => { setState({ activeObjectiveId: null, nestedBodySelection: {} }); });

    act(() => { openObjectiveSearch(); });
    clickOption("Alpha Commodore");
    expect(focusCommodore).not.toHaveBeenCalled();
    expect(fake.pages!.selectedSpaces.at(-1)).toEqual({ surface: browserSurface, spaceId: `commodore:${cmdAlpha}` });

    act(() => { openObjectiveSearch(); });
    clickOption("Beta Camp");
    expect(focusObjective).not.toHaveBeenCalled();
    expect(getState().activeObjectiveId).toBe("obj-beta");
    expect(fake.pages!.selectedSpaces.at(-1)).toEqual({ surface: browserSurface, spaceId: `commodore:${cmdBeta}` });

    act(() => { openObjectiveSearch("mem-beta"); });
    clickOption("mem-beta");
    expect(focusObjective).not.toHaveBeenCalled();
    expect(getState().activeObjectiveId).toBe("obj-beta");
    expect(getState().nestedBodySelection["obj-beta"]).toBe("mem-beta");
    expect(fake.pages!.selectedSpaces.at(-1)).toEqual({ surface: browserSurface, spaceId: `commodore:${cmdBeta}` });

    // Admiral is always listed and searchable in both languages.
    act(() => { openObjectiveSearch(); });
    expect(popupHost!.querySelector('[id="objective-search-option-admiral"]')).not.toBeNull();
    act(() => { closeObjectiveSearch(); });

    act(() => { openObjectiveSearch("제독"); });
    expect(popupHost!.querySelector('[id="objective-search-option-admiral"]')).not.toBeNull();
    act(() => { closeObjectiveSearch(); });

    act(() => { openObjectiveSearch("Admiral"); });
    const admiralOption = popupHost!.querySelector<HTMLButtonElement>('[id="objective-search-option-admiral"]');
    expect(admiralOption).not.toBeNull();
    // 제독은 대화창으로 열리고, 보던 가운데 대화는 그대로다.
    const openAdmiralChat = vi.fn();
    const unbindAdmiralChat = bindAdmiralChat(openAdmiralChat);
    const stageBefore = getConversationSurface();
    act(() => { admiralOption!.click(); });
    unbindAdmiralChat();
    expect(openAdmiralChat).toHaveBeenCalledOnce();
    expect(getConversationSurface()).toBe(stageBefore);

    act(() => { closeObjectiveSearch(); });
  });

  it("excludes mobile-only rail panels from desktop palette while keeping search-only entries", async () => {
    const { isDesktopPaletteRailBinding } = await import("../core/client/src/chrome/pane/pane-registry.js");
    const makeBinding = (overrides: {
      readonly id: string;
      readonly desktop?: false;
      readonly hasPane?: boolean;
      readonly hasSearch?: boolean;
    }) => ({
      entry: {
        id: overrides.id,
        icon: "target" as const,
        title: overrides.id,
        ...(overrides.desktop === undefined ? {} : { mobile: { desktop: overrides.desktop } }),
        ...(overrides.hasSearch ? { search: async () => [] } : {}),
      },
      panes: overrides.hasPane
        ? [{ id: `${overrides.id}:pane`, role: "primary" as const, mounts: ["rail"] as const, title: () => overrides.id, render: () => null }]
        : [],
      projected: false,
    });

    // Mobile-only panels (e.g. Commodore / Objective) must not appear in the desktop command palette.
    expect(isDesktopPaletteRailBinding(makeBinding({ id: "commodore", desktop: false, hasPane: true }))).toBe(false);
    expect(isDesktopPaletteRailBinding(makeBinding({ id: "objectives", desktop: false, hasPane: true, hasSearch: true }))).toBe(false);
    // Search-only entries remain eligible even when desktop rail icon is hidden.
    expect(isDesktopPaletteRailBinding(makeBinding({ id: "search-only", desktop: false, hasSearch: true }))).toBe(true);
    // Regular desktop rail panels remain eligible.
    expect(isDesktopPaletteRailBinding(makeBinding({ id: "desktop-panel", hasPane: true }))).toBe(true);
  });

  it("restores Flow and its open objective detail when exiting The World, unless an explicit Console navigation cleared return, isolated per server", () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const connA = createFakeServerConnection({ id: "srv-flow-a", kind: "home", status: "open", onRequest: () => Response.json({}) });
    const connB = createFakeServerConnection({ id: "srv-flow-b", kind: "remote", status: "open", onRequest: () => Response.json({}) });
    const fake = createFakeScreenSlots({ connections: [connA, connB] });
    cleanups.push(bindScreenSlotsForTest(fake.slots));

    const serverRegistry = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: testStorage.storage });
    const controller = createActiveServerController(serverRegistry);
    const unbindController = bindActiveServerController(controller);
    cleanups.push(() => {
      unbindController();
      controller.dispose();
      serverRegistry.disposeAll();
    });

    const storeA = serverRegistry.get("srv-flow-a");
    const storeB = serverRegistry.get("srv-flow-b");
    cleanups.push(onWorldExitToConsole((server) => { restoreCommandBoardFromWorld(server); }));

    // 1. Open Flow with an objective detail card selected -> enter The World -> exit The World restores Flow + selectedCardId.
    openCommandBoard(undefined, storeA);
    setCommandBoardSelectedCardId("obj-detail-1", storeA);
    expect(isCommandBoardOpen(storeA)).toBe(true);

    expect(suspendCommandBoardForWorld(storeA)).toBe(true);
    enterTheWorld({ reducedMotion: true });
    expect(isCommandBoardOpen(storeA)).toBe(false);
    expect(getCommandBoardState(storeA).selectedCardId).toBe("obj-detail-1");

    suspendTheWorld();
    expect(isCommandBoardOpen(storeA)).toBe(true);
    expect(getCommandBoardState(storeA).selectedCardId).toBe("obj-detail-1");

    // 2. Unloading a suspended World after closing Flow must NOT reopen Flow.
    closeCommandBoard(storeA);
    expect(isCommandBoardOpen(storeA)).toBe(false);
    unloadTheWorld();
    expect(isCommandBoardOpen(storeA)).toBe(false);

    // 3. Explicit Console navigation inside The World clears pending Flow return.
    openCommandBoard(undefined, storeA);
    expect(suspendCommandBoardForWorld(storeA)).toBe(true);
    enterTheWorld({ reducedMotion: true });
    clearCommandBoardWorldReturn(storeA);
    suspendTheWorld();
    expect(isCommandBoardOpen(storeA)).toBe(false);
    unloadTheWorld();

    // 4. Multi-server isolation: switching A -> B while A's World is foreground neither restores A prematurely nor leaks into B.
    openCommandBoard(undefined, storeA);
    setCommandBoardSelectedCardId("obj-detail-a", storeA);
    expect(suspendCommandBoardForWorld(storeA)).toBe(true);
    enterTheWorld({ reducedMotion: true });

    controller.commitSwitch(storeB);
    expect(isCommandBoardOpen(storeA)).toBe(false);
    expect(isCommandBoardOpen(storeB)).toBe(false);

    controller.commitSwitch(storeA);
    expect(isCommandBoardOpen(storeA)).toBe(false);
    suspendTheWorld();
    expect(isCommandBoardOpen(storeA)).toBe(true);
    expect(getCommandBoardState(storeA).selectedCardId).toBe("obj-detail-a");
    expect(isCommandBoardOpen(storeB)).toBe(false);
    unloadTheWorld();
  });

  it("restores composer focus and caret after returning from Flow, The World, or Web Browser guide Esc only when engaged on the same conversation", () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const conn = createFakeServerConnection({
      id: "srv-focus",
      kind: "home",
      status: "open",
      onRequest: () => Response.json({}),
    });
    const fake = createFakeScreenSlots({ connections: [conn] });
    cleanups.push(bindScreenSlotsForTest(fake.slots));

    const store = createServerStore({ connection: conn, screenStorage: testStorage.storage });
    cleanups.push(() => store.dispose());
    cleanups.push(bindActiveServerForTest(store));

    hydrateGlobalSettings({
      experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, commandBoard: true, theWorld: true },
      shortcuts: {},
    } as unknown as Parameters<typeof hydrateGlobalSettings>[0], store);

    cleanups.push(registerContextRailProvider(({ scope, children }) => {
      if (scope.kind !== "surface" || scope.surfaceId !== "commodore") return null;
      return children([contextSession]);
    }));

    popupHost = document.createElement("div");
    document.body.append(popupHost);
    fake.popups.root.set(popupHost);

    mountNode = document.createElement("div");
    document.body.append(mountNode);
    root = createRoot(mountNode);

    const worldActiveRef = { current: false };
    const worldListeners = new Set<() => void>();
    const setWorldOpen = (next: boolean) => {
      worldActiveRef.current = next;
      const stage = mountNode!.querySelector<HTMLElement>(".conversation-stage");
      if (stage) stage.inert = next;
      for (const listener of worldListeners) listener();
    };

    const drafts = new Map<string, { text: string; caret: number }>([
      ["c1", { text: "안녕 세상", caret: 2 }],
      ["c2", { text: "다른 대화", caret: 4 }],
    ]);

    function TestCommodoreComposer({ commodoreId }: { readonly commodoreId: string }) {
      const inputRef = useRef<HTMLTextAreaElement | null>(null);
      const saved = drafts.get(commodoreId)!;
      useRegisterStageComposer({
        focus: () => {
          const input = inputRef.current;
          if (!focusComposerDomElement(input)) return false;
          input?.setSelectionRange(saved.caret, saved.caret);
          return true;
        },
        isFocused: () => inputRef.current !== null && document.activeElement === inputRef.current,
        contains: (node) => inputRef.current !== null && node !== null && inputRef.current.contains(node),
      });
      return (
        <textarea
          ref={inputRef}
          data-testid={`composer-${commodoreId}`}
          defaultValue={saved.text}
          onBlur={(event) => {
            saved.caret = event.currentTarget.selectionStart ?? saved.caret;
          }}
        />
      );
    }

    const commodoreSurface: ConversationSurfaceDescriptor & { readonly pluginId: string } = {
      id: "commodore",
      pluginId: "test",
      title: ({ params }) => `Commodore ${String(params.commodoreId)}`,
      render: ({ params }) => <TestCommodoreComposer commodoreId={String(params.commodoreId)} />,
    };

    function FocusHarness() {
      const base = useFeatureRegistry();
      const registry = createTestRegistry(base, {
        worldActiveRef,
        worldListeners,
        onWorldClose: () => {},
        extraSurfaces: [commodoreSurface],
      });
      const railApi = {
        fetch: async () => new Response("{}", { status: 200 }),
        url: (path: string) => path,
        subscribe: () => () => {},
        resync: () => () => {},
      };
      return (
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
          <FeatureRegistryProvider value={registry}>
            <ConversationShellHost />
            <ConversationStage
              state={getState()}
              insets={{ top: 0, right: 0, bottom: 0, left: 0 }}
              language="en"
              objectiveRecordKinds={[]}
              onClose={() => {}}
              toolContext={{
                language: "en",
                theme: "dark",
                theaterId: "t1",
                commodoreId: "c1",
                pathContext: { kind: "root", relPath: null, label: "Theater" },
                api: railApi,
              } as unknown as Parameters<typeof ConversationStage>[0]["toolContext"]}
            />
          </FeatureRegistryProvider>
        </PopupLayerProvider>
      );
    }

    act(() => { root!.render(<FocusHarness />); });
    act(() => { openConversationSurface("commodore", { commodoreId: "c1" }, store); });

    const getComposer = (id: string) => mountNode!.querySelector<HTMLTextAreaElement>(`[data-testid="composer-${id}"]`)!;

    // 1. Flow round-trip restores composer focus & mid-draft caret offset.
    act(() => {
      const c1 = getComposer("c1");
      c1.focus();
      c1.setSelectionRange(2, 2);
      drafts.get("c1")!.caret = 2;
    });
    expect(document.activeElement).toBe(getComposer("c1"));
    act(() => { openCommandBoard(undefined, store); });
    expect(isCommandBoardOpen(store)).toBe(true);
    act(() => { closeCommandBoard(store); });
    expect(document.activeElement).toBe(getComposer("c1"));
    expect(getComposer("c1").selectionStart).toBe(2);

    // 2. The World round-trip restores composer focus & caret after inert clears.
    act(() => { setWorldOpen(true); });
    act(() => { getComposer("c1").blur(); });
    expect(document.activeElement).not.toBe(getComposer("c1"));
    act(() => { setWorldOpen(false); });
    expect(document.activeElement).toBe(getComposer("c1"));
    expect(getComposer("c1").selectionStart).toBe(2);

    // 3. Clicking Web Browser guide chip while typing -> Esc restores composer focus (not browser chip).
    const browserChip = mountNode!.querySelector<HTMLButtonElement>('[data-edge-chip="browser"]')!;
    expect(browserChip).not.toBeNull();
    act(() => {
      browserChip.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      browserChip.focus();
      browserChip.click();
    });
    expect(mountNode!.querySelector('[data-browser-desktop-entry="true"]')).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(mountNode!.querySelector('[data-browser-desktop-entry="true"]')).toBeNull();
    expect(document.activeElement).toBe(getComposer("c1"));
    expect(getComposer("c1").selectionStart).toBe(2);

    // 4. Leaving without composer focus does not steal focus on return.
    act(() => { getComposer("c1").blur(); });
    expect(document.activeElement).not.toBe(getComposer("c1"));
    act(() => { openCommandBoard(undefined, store); });
    act(() => { closeCommandBoard(store); });
    expect(document.activeElement).not.toBe(getComposer("c1"));

    // 5. Returning to a different conversation does not hijack the new conversation's focus.
    act(() => { getComposer("c1").focus(); });
    act(() => { openStageView("global-plugins"); });
    act(() => {
      openConversationSurface("commodore", { commodoreId: "c2" }, store);
      closeStageView("global-plugins");
    });
    expect(document.activeElement).not.toBe(getComposer("c2"));
  });

  it("BrowserDesktopEntryPanel opens connected Desktop via POST, falls back to fleet://browser on failure, and uses deep link when disconnected", async () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());

    const commodoreId = "11111111-2222-3333-4444-555555555555";
    const objectiveId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const requests: Array<{ path: string; method: string; body: unknown }> = [];
    let nextStatus = 204;
    const conn = createFakeServerConnection({
      id: "srv-web",
      kind: "home",
      status: "open",
      onRequest: (path, init) => {
        if (path === DESKTOP_BROWSER_OPEN_PATH) {
          requests.push({
            path,
            method: init?.method ?? "GET",
            body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
          });
          return nextStatus === 204
            ? new Response(null, { status: 204 })
            : Response.json({ error: "desktop_not_connected" }, { status: nextStatus });
        }
        return Response.json({});
      },
    });
    const fake = createFakeScreenSlots({ connections: [conn], withPages: false });
    cleanups.push(bindScreenSlotsForTest(fake.slots));
    const serverRegistry = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: testStorage.storage });
    const controller = createActiveServerController(serverRegistry);
    const unbindController = bindActiveServerController(controller);
    cleanups.push(() => {
      unbindController();
      controller.dispose();
      serverRegistry.disposeAll();
    });

    const deepLinks: string[] = [];
    const expectedDeepLink = `fleet://browser?commodoreId=${commodoreId}&objectiveId=${objectiveId}`;

    // 1) Connected + 204: POST succeeds with inline confirmation and no deep-link fallback.
    mountNode = document.createElement("div");
    document.body.appendChild(mountNode);
    root = createRoot(mountNode);
    act(() => {
      root!.render(
        <BrowserDesktopEntryPanel
          executionStatus="connected"
          commodoreId={commodoreId}
          objectiveId={objectiveId}
          onClose={() => {}}
          onTriggerDeepLink={(url) => deepLinks.push(url)}
        />,
      );
    });
    const openAction = mountNode.querySelector<HTMLAnchorElement>('[data-browser-desktop-open="true"]')!;
    expect(openAction.getAttribute("href")).toBe(expectedDeepLink);
    await act(async () => {
      openAction.click();
      await Promise.resolve();
    });
    expect(requests).toEqual([{ path: DESKTOP_BROWSER_OPEN_PATH, method: "POST", body: { commodoreId, objectiveId } }]);
    expect(deepLinks).toEqual([]);
    expect(mountNode.querySelector('[data-browser-desktop-feedback="opened"]')).not.toBeNull();

    // 2) Connected + 409: falls back to fleet://browser deep link and shows fallback hint.
    nextStatus = 409;
    await act(async () => {
      openAction.click();
      await Promise.resolve();
    });
    expect(deepLinks).toEqual([expectedDeepLink]);
    expect(mountNode.querySelector('[data-browser-desktop-feedback="fallback"]')).not.toBeNull();

    // 3) Disconnected: directly invokes fleet://browser deep link and shows launch hint without POST.
    deepLinks.length = 0;
    requests.length = 0;
    act(() => {
      root!.render(
        <BrowserDesktopEntryPanel
          executionStatus="manager_disconnected"
          commodoreId={commodoreId}
          onClose={() => {}}
          onTriggerDeepLink={(url) => deepLinks.push(url)}
        />,
      );
    });
    const disconnectedAction = mountNode.querySelector<HTMLAnchorElement>('[data-browser-desktop-open="true"]')!;
    expect(disconnectedAction.getAttribute("href")).toBe(`fleet://browser?commodoreId=${commodoreId}`);
    act(() => { disconnectedAction.click(); });
    expect(requests).toEqual([]);
    expect(deepLinks).toEqual([`fleet://browser?commodoreId=${commodoreId}`]);
    expect(mountNode.querySelector('[data-browser-desktop-feedback="launched"]')).not.toBeNull();
  });
});
