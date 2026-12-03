// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONVERSATION_WORKBENCH_API_PATH, workbenchTiles } from "@fleet-console/protocol/features/workspace/shared/conversation-workbench";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { createConsoleAreaPopupSlot } from "@fleet-console/ui/console-area";
import { PopupLayerProvider, type PopupLayerController } from "@fleet-console/ui/popup-layer";

import {
  dismissRailPanel,
  notifyRailStoreActiveServerChanged,
  presentRailPanel,
} from "../core/client/src/chrome/rail/rail-store.js";
import { bindViewModeLayoutPolicy } from "../core/client/src/integration/view-mode-store.js";
import {
  bindScreenStorageForTest,
  bindTestStorage,
  createFakeDeviceStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import {
  createScreenStorage,
  isLegacyServerStorageKey,
  LEGACY_SERVER_STORAGE_KEYS,
  migrateLegacyServerStorage,
  serverStorageKey,
} from "../core/client/src/runtime/screen-storage.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../core/client/src/runtime/store-classification.js";
import {
  bindTransitionalServer,
  notifyTransitionalServerListeners,
} from "../core/client/src/runtime/transitional/index.js";
import type { GlobalSettingsState } from "../core/client/src/integration/types.js";
import { replaceCommodoreList } from "../features/commodore/client/commodore-list.js";
import {
  getTerminalPrefsSnapshot,
  setTerminalInactiveFlush,
  setTerminalRenderer,
} from "../features/execution/client/terminal/shared/terminal-preferences.js";
import {
  readGroupConversationView,
  setGroupConversationView,
  useGroupConversationView,
} from "../features/execution/client/agent/chat/group/conversation-view.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";
import { CommandBoardStage } from "../features/workspace/client/command-board/command-board.js";
import {
  getCommandBoardState,
  isCommandBoardOpen,
  openCommandBoard,
  setCommandBoardViewMode,
  toggleCommandBoardCommodoreFilter,
  useCommandBoardState,
} from "../features/workspace/client/command-board/command-board-store.js";
import {
  notifyConversationSurfaceActiveServerChanged,
  openConversationSurface,
} from "../features/workspace/client/conversation/conversation-surface-store.js";
import {
  openTheaterInbox,
  readTheaterInbox,
  readTheaterInboxState,
  useTheaterInboxState,
} from "../features/workspace/client/theater-inbox/store.js";
import {
  readFolds,
  setFold,
  useCommanderFolds,
} from "../features/workspace/client/commander-tab/commander-folds.js";
import {
  readSort,
  setSort,
  useSortPreference,
} from "../features/workspace/client/commander-tab/commander-sort.js";
import {
  ensureCommanderExpanded,
  noteCommanderNavigated,
  readCommanderExpanded,
  readCommanderKeepExpanded,
  setCommanderKeepExpanded,
  useCommanderExpanded,
  useCommanderKeepExpanded,
} from "../features/workspace/client/sidebar/commander-expansion.js";
import {
  forgetTheaterGroupCollapse,
  getTheaterGroupCollapse,
} from "../features/workspace/client/sidebar/group-collapse-store.js";
import {
  getSideBarState,
  setSideBarManualCompact,
  setSideBarWidth,
  trackObjectiveActivityTransitions,
} from "../features/workspace/client/sidebar/objective-records-side-bar-store.js";
import { getDepartureIds, getIdleArrivalIds } from "../features/execution/client/objective-marks.js";
import {
  getContextRailState,
  setContextFlyout,
  setContextRailEnabled,
  toggleContextCard,
  toggleContextDetail,
  useContextRailState,
} from "../features/workspace/client/conversation/context-rail/store.js";
import {
  conversationRailTab,
  mayAutoOpenConversationRail,
  useConversationRailMemory,
} from "../features/workspace/client/conversation/conversation-rail-memory.js";
import { ConversationShellHost } from "../features/workspace/client/conversation/conversation-shell.js";
import {
  getWorkbenchKey,
  getWorkbenchLayout,
  loadWorkbenchLayouts,
  openWorkbenchEntry,
  ownsWorkbenchEntry,
  setWorkbenchConversation,
  setWorkbenchToolEntries,
  useWorkbenchLayout,
} from "../features/workspace/client/conversation/workbench/workbench-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("feature-a batch 4a/4b/4c multi-server isolation", () => {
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

  function makeServer(
    id: string,
    onRequest: (path: string, init?: RequestInit) => Response | Promise<Response> = () => new Response(null, { status: 404 }),
  ): ServerStore {
    const conn = createFakeServerConnection({ id, kind: id === "srv-a" ? "home" : "remote", status: "open", onRequest });
    const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    cleanups.push(() => store.dispose());
    return store;
  }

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

  function switchTo(store: ServerStore): void {
    bindTransitionalServer(store);
    resetUnmigratedStoresForConnectionSwitch();
    notifyRailStoreActiveServerChanged();
  }

  it("retains workspace:context-rail enabled/memory/details per server in server.storage while closing transient flyout on switch", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindTransitionalServer(storeA);
    });
    const probe = mountProbe(() => useContextRailState());

    act(() => {
      setContextRailEnabled(false);
      toggleContextCard("sess-a-focus", true);
      toggleContextCard("sess-a-other", false);
      toggleContextDetail("mcp:alpha");
      setContextFlyout("sess-a-flyout");
    });

    expect(probe.current().enabled).toBe(false);
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
    expect(probe.current().details.has("mcp:alpha")).toBe(true);
    expect(probe.current().flyout).toBe("sess-a-flyout");
    expect(storeA.storage.get("fleet-console.contextRail.off")).toBe("1");
    expect(storeA.storage.get("fleet-console.contextRail.cards")).toContain("sess-a-focus");

    // Switch A -> B: B sees clean default state and zero A memory/details/flyout
    act(() => {
      switchTo(storeB);
    });
    expect(probe.current().enabled).toBe(true);
    expect(probe.current().memory).toEqual({ collapsedFocus: [], expandedOthers: [] });
    expect(probe.current().details.size).toBe(0);
    expect(probe.current().flyout).toBeNull();
    expect(storeB.storage.get("fleet-console.contextRail.off")).toBeNull();

    // Mutate distinct state on B
    act(() => {
      toggleContextCard("sess-b-other", false);
      toggleContextDetail("mcp:beta");
      setContextFlyout("sess-b-flyout");
    });
    expect(probe.current().memory.expandedOthers).toEqual(["sess-b-other"]);
    expect(probe.current().details.has("mcp:beta")).toBe(true);

    // Switch B -> A: A's enabled/memory/details are preserved while transient flyout was closed on switch
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current().enabled).toBe(false);
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
    expect(probe.current().details.has("mcp:alpha")).toBe(true);
    expect(probe.current().details.has("mcp:beta")).toBe(false);
    expect(probe.current().flyout).toBeNull();
    expect(getContextRailState(storeB).flyout).toBeNull();

    // Cold reload of Server A on the same ScreenStorage restores enabled & card memory from A's server.storage
    storeA.dispose();
    testStorage!.storage.flush();
    const storeAReloaded = makeServer("srv-a");
    act(() => {
      switchTo(storeAReloaded);
    });
    expect(probe.current().enabled).toBe(false);
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
  });

  it("isolates conversation-rail-memory and conversation-shell lastPanel per server in server.storage across A -> B -> A", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindTransitionalServer(storeA);
    });

    function RailMemoryHarness({ panelId }: { readonly panelId: string | null }): null {
      useConversationRailMemory("commodore", true, panelId, ["tab-log", "tab-goals", "tab-info"]);
      return null;
    }

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    // Server A: record lastTab = "tab-goals", dismiss rail (railClosed = true), and present a panel for ConversationShellHost lastPanel
    act(() => {
      root.render(
        createElement("div", null,
          createElement(ConversationShellHost),
          createElement(RailMemoryHarness, { panelId: "tab-goals" }),
        ),
      );
    });
    act(() => {
      presentRailPanel("panel-alpha");
    });
    act(() => {
      dismissRailPanel("panel-alpha");
    });

    expect(mayAutoOpenConversationRail("commodore")).toBe(false);
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-goals");
    expect(storeA.storage.get("fleet-console.conversation.commodore.railClosed")).toBe("1");
    expect(storeA.storage.get("fleet-console.conversation.commodore.lastTab")).toBe("tab-goals");
    expect(storeA.storage.get("fleet-console.conversation.lastPanel")).toBe("panel-alpha");

    // Switch A -> B: B sees default railClosed=false, defaultTab="tab-log", and null lastPanel (zero A leak)
    act(() => {
      switchTo(storeB);
    });
    expect(mayAutoOpenConversationRail("commodore")).toBe(true);
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-log");
    expect(storeB.storage.get("fleet-console.conversation.lastPanel")).toBeNull();

    // Server B writes its own lastTab and lastPanel without touching Server A
    act(() => {
      root.render(
        createElement("div", null,
          createElement(ConversationShellHost),
          createElement(RailMemoryHarness, { panelId: "tab-info" }),
        ),
      );
      presentRailPanel("panel-beta");
    });
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-info");
    expect(storeB.storage.get("fleet-console.conversation.lastPanel")).toBe("panel-beta");

    // Switch B -> A: Server A's saved railClosed, lastTab, and lastPanel are preserved intact
    act(() => {
      switchTo(storeA);
    });
    expect(mayAutoOpenConversationRail("commodore")).toBe(false);
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-goals");
    expect(storeA.storage.get("fleet-console.conversation.lastPanel")).toBe("panel-alpha");
  });

  it("retains workspace:workbench per server, flushes debounced saves to the originating server only, preserves host ports, and clears saveTimer on dispose", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const alphaPuts: unknown[] = [];
    const betaPuts: unknown[] = [];

    const storeA = makeServer("srv-a", (path, init) => {
      if (path === CONVERSATION_WORKBENCH_API_PATH && init?.method === "PUT") {
        alphaPuts.push(JSON.parse(String(init.body ?? "{}")));
        return Response.json({});
      }
      if (path === CONVERSATION_WORKBENCH_API_PATH) {
        return Response.json({ layouts: {} });
      }
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path, init) => {
      if (path === CONVERSATION_WORKBENCH_API_PATH && init?.method === "PUT") {
        betaPuts.push(JSON.parse(String(init.body ?? "{}")));
        return Response.json({});
      }
      if (path === CONVERSATION_WORKBENCH_API_PATH) {
        return Response.json({ layouts: {} });
      }
      return new Response(null, { status: 404 });
    });

    setWorkbenchToolEntries(["wiki", "browser"]);
    act(() => {
      bindTransitionalServer(storeA);
    });
    const probe = mountProbe(() => useWorkbenchLayout());

    act(() => {
      setWorkbenchConversation("conv-shared");
      loadWorkbenchLayouts();
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // Open a tile on Server A -> schedules 400ms debounced PUT to storeA
    act(() => {
      openWorkbenchEntry("wiki");
    });
    expect(workbenchTiles(probe.current()).map((t) => t.kind === "entry" ? t.entryId : "")).toEqual(["wiki"]);
    expect(alphaPuts).toHaveLength(0);

    // Switch A -> B BEFORE the 400ms save timer fires
    act(() => {
      switchTo(storeB);
    });
    expect(ownsWorkbenchEntry("wiki")).toBe(true);
    expect(getWorkbenchKey()).toBe("console");
    expect(workbenchTiles(probe.current())).toEqual([]);

    // 400ms timer fires while B is active -> flushes ONLY to storeA (never storeB!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(alphaPuts).toHaveLength(1);
    expect(betaPuts).toHaveLength(0);

    // Load & mutate distinct tile on Server B
    act(() => {
      setWorkbenchConversation("conv-shared");
      loadWorkbenchLayouts();
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    act(() => {
      openWorkbenchEntry("browser");
    });
    expect(workbenchTiles(probe.current()).map((t) => t.kind === "entry" ? t.entryId : "")).toEqual(["browser"]);

    // Switch B -> A: A's retained "conv-shared" key and "wiki" tile return immediately
    act(() => {
      switchTo(storeA);
    });
    expect(getWorkbenchKey()).toBe("conv-shared");
    expect(workbenchTiles(probe.current()).map((t) => t.kind === "entry" ? t.entryId : "")).toEqual(["wiki"]);

    // Schedule another dirty edit on A then dispose A before 400ms -> saveTimer is cancelled (0 extra PUTs)
    act(() => {
      openWorkbenchEntry("browser");
    });
    expect(workbenchTiles(getWorkbenchLayout(storeA))).toHaveLength(2);
    storeA.dispose();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(alphaPuts).toHaveLength(1);
  });

  it("retains workspace:commander-folds and workspace:commander-sort per server in server.storage and syncs per-server global settings without cross-server leakage", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindTransitionalServer(storeA);
    });
    const foldsProbe = mountProbe(() => useCommanderFolds());
    const sortProbe = mountProbe(() => useSortPreference());

    const alphaSort = { key: "name" as const, direction: "asc" as const, answerFirst: false, grouped: true };
    act(() => {
      setFold("done", true);
      setSort(alphaSort);
    });

    expect(foldsProbe.current()).toEqual({ fresh: false, done: true, settled: false });
    expect(sortProbe.current()).toEqual(alphaSort);
    expect(storeA.storage.get("fleet-console.commanderTab.folds")).toContain("\"done\":true");
    expect(storeA.storage.get("fleet-console.commanderTab.sort")).toContain("\"key\":\"name\"");
    expect(testStorage!.storage.device.get("fleet-console.commanderTab.folds")).toBeNull();
    expect(testStorage!.storage.device.get("fleet-console.commanderTab.sort")).toBeNull();

    // Switch A -> B: B sees defaults and zero A leakage
    act(() => {
      switchTo(storeB);
    });
    expect(foldsProbe.current()).toEqual({ fresh: false, done: false, settled: false });
    expect(sortProbe.current()).toEqual({ key: "activity", direction: "desc", answerFirst: true, grouped: false });
    expect(storeB.storage.get("fleet-console.commanderTab.folds")).toBeNull();
    expect(storeB.storage.get("fleet-console.commanderTab.sort")).toBeNull();

    // Hydrating Server B global settings updates only Server B's folds/sort and storage
    const betaFolds = { fresh: true, done: false, settled: true };
    const betaSort = { key: "due" as const, direction: "asc" as const, answerFirst: true, grouped: true };
    act(() => {
      hydrateGlobalSettings(
        { commanderFolds: betaFolds, commanderSort: betaSort } as unknown as GlobalSettingsState,
        storeB,
      );
    });
    expect(foldsProbe.current()).toEqual(betaFolds);
    expect(sortProbe.current()).toEqual(betaSort);
    expect(storeB.storage.get("fleet-console.commanderTab.folds")).toContain("\"settled\":true");
    expect(storeB.storage.get("fleet-console.commanderTab.sort")).toContain("\"key\":\"due\"");
    expect(readFolds(storeA)).toEqual({ fresh: false, done: true, settled: false });
    expect(readSort(storeA)).toEqual(alphaSort);

    // Switch B -> A: A's retained folds & sort return immediately
    act(() => {
      switchTo(storeA);
    });
    expect(foldsProbe.current()).toEqual({ fresh: false, done: true, settled: false });
    expect(sortProbe.current()).toEqual(alphaSort);

    // Cold reload of Server A on the same ScreenStorage restores A's folds & sort from server.storage
    storeA.dispose();
    testStorage!.storage.flush();
    const storeAReloaded = makeServer("srv-a");
    act(() => {
      switchTo(storeAReloaded);
    });
    expect(foldsProbe.current()).toEqual({ fresh: false, done: true, settled: false });
    expect(sortProbe.current()).toEqual(alphaSort);
  });

  it("retains workspace:commander-expansion open set and keepExpanded per server in server.storage across A -> B -> A and cold reload", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");
    storeA.storage.set("fleet-console.sidebar.commanderSections.collapsed", "[\"legacy\"]");

    act(() => {
      bindTransitionalServer(storeA);
    });
    const keepProbe = mountProbe(() => useCommanderKeepExpanded());
    const openProbe = mountProbe(() => useCommanderExpanded());

    // Creating A's bucket drops the legacy sections key from A's storage
    expect(storeA.storage.get("fleet-console.sidebar.commanderSections.collapsed")).toBeNull();

    act(() => {
      setCommanderKeepExpanded(true);
      ensureCommanderExpanded("cmd-alpha-1");
      noteCommanderNavigated("cmd-alpha-2", true);
    });
    expect(keepProbe.current()).toBe(true);
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);
    expect(storeA.storage.get("fleet-console.commanderTab.keepExpanded")).toBe("true");
    expect(storeA.storage.get("fleet-console.sidebar.commanderExpanded")).toContain("cmd-alpha-2");
    expect(testStorage!.storage.device.get("fleet-console.commanderTab.keepExpanded")).toBeNull();
    expect(testStorage!.storage.device.get("fleet-console.sidebar.commanderExpanded")).toBeNull();

    // Switch A -> B: B starts clean with zero A expansion or keepExpanded leakage
    act(() => {
      switchTo(storeB);
    });
    expect(keepProbe.current()).toBe(false);
    expect(openProbe.current().size).toBe(0);

    // Mutate distinct expansion on B and hydrate B's settings
    act(() => {
      ensureCommanderExpanded("cmd-beta-1");
      hydrateGlobalSettings({ commanderKeepExpanded: true } as unknown as GlobalSettingsState, storeB);
    });
    expect(keepProbe.current()).toBe(true);
    expect([...openProbe.current()]).toEqual(["cmd-beta-1"]);
    expect([...readCommanderExpanded(storeA)]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);

    // Switch B -> A: A's retained expansion set & keepExpanded return cleanly
    act(() => {
      switchTo(storeA);
    });
    expect(keepProbe.current()).toBe(true);
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);
    expect(openProbe.current().has("cmd-beta-1")).toBe(false);
    expect(readCommanderKeepExpanded(storeB)).toBe(true);

    // Cold reload of Server A restores both open set & keepExpanded from server.storage
    storeA.dispose();
    testStorage!.storage.flush();
    const storeAReloaded = makeServer("srv-a");
    act(() => {
      switchTo(storeAReloaded);
    });
    expect(keepProbe.current()).toBe(true);
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);
  });

  it("splits objective-records-side-bar-store into device width/manualCompact (storage.device) and per-server workspace:sidebar-activity baselines across A -> B -> A", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindTransitionalServer(storeA);
    });

    // Device layer writes exact legacy keys into storage.device and stays invariant across servers
    setSideBarWidth(360);
    setSideBarManualCompact(true);
    expect(getSideBarState().width).toBe(360);
    expect(getSideBarState().manualCompact).toBe(true);
    expect(testStorage!.storage.device.get("fleet-console.objectiveRecords.side-width")).toBe("360");
    expect(testStorage!.storage.device.get("fleet-console.objectiveRecords.side-compact")).toBe("1");

    const sharedRecord = {
      id: "obj-shared",
      ts: { createdAt: 1, updatedAt: 1 },
    } as never;

    // Server A baselines "obj-shared" as live running (first live observation -> no false departure dot)
    const movedA1 = trackObjectiveActivityTransitions({
      objectiveRecords: [sharedRecord],
      objectiveRecordRuntime: { "obj-shared": { lifecycle: "live", activity: "running" } },
      activeObjectiveId: null,
      activeObjectiveAcknowledged: false,
    });
    expect(movedA1).toEqual([]);
    expect(getDepartureIds(storeA).size).toBe(0);

    // Switch A -> B: device width/manualCompact survive; B has an independent baseline for the same objective id
    act(() => {
      switchTo(storeB);
    });
    expect(getSideBarState().width).toBe(360);
    expect(getSideBarState().manualCompact).toBe(true);

    // Server B sees "obj-shared" as live idle first -> must NOT compare against A's "running" baseline!
    const movedB1 = trackObjectiveActivityTransitions({
      objectiveRecords: [sharedRecord],
      objectiveRecordRuntime: { "obj-shared": { lifecycle: "live", activity: "idle" } },
      activeObjectiveId: null,
      activeObjectiveAcknowledged: false,
    });
    expect(movedB1).toEqual([]);
    expect(getIdleArrivalIds(storeB).size).toBe(0);

    // Server B transitions idle -> running -> triggers departure mark ONLY on B
    const movedB2 = trackObjectiveActivityTransitions({
      objectiveRecords: [sharedRecord],
      objectiveRecordRuntime: { "obj-shared": { lifecycle: "live", activity: "running" } },
      activeObjectiveId: null,
      activeObjectiveAcknowledged: false,
    });
    expect(movedB2).toEqual(["obj-shared"]);
    expect(getDepartureIds(storeB).has("obj-shared")).toBe(true);
    expect(getDepartureIds(storeA).has("obj-shared")).toBe(false);

    // Switch B -> A: A's retained baseline is still "running", so re-receiving "running" produces 0 false marks,
    // while transitioning to "idle" accurately records idle arrival on A!
    act(() => {
      switchTo(storeA);
    });
    expect(trackObjectiveActivityTransitions({
      objectiveRecords: [sharedRecord],
      objectiveRecordRuntime: { "obj-shared": { lifecycle: "live", activity: "running" } },
      activeObjectiveId: null,
      activeObjectiveAcknowledged: false,
    })).toEqual([]);
    expect(trackObjectiveActivityTransitions({
      objectiveRecords: [sharedRecord],
      objectiveRecordRuntime: { "obj-shared": { lifecycle: "live", activity: "idle" } },
      activeObjectiveId: null,
      activeObjectiveAcknowledged: false,
    })).toEqual(["obj-shared"]);
    expect(getIdleArrivalIds(storeA).has("obj-shared")).toBe(true);
    expect(getIdleArrivalIds(storeB).has("obj-shared")).toBe(false);
  });

  it("isolates workspace:group-collapse per server in server.storage, lazily ignores legacy minimized field, and scopes forgetTheaterGroupCollapse to the target server", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    storeA.storage.set(
      "fleet-console.canvas.theater-shared",
      JSON.stringify({ collapsedGroups: ["grp-alpha-1", "grp-alpha-2"], minimized: true }),
    );
    storeB.storage.set(
      "fleet-console.canvas.theater-shared",
      JSON.stringify({ collapsedGroups: ["grp-beta-1"], minimized: ["legacy"] }),
    );

    act(() => {
      bindTransitionalServer(storeA);
    });
    expect(getTheaterGroupCollapse("theater-shared")).toEqual({
      collapsedGroups: ["grp-alpha-1", "grp-alpha-2"],
    });

    // Switch A -> B: same theaterId returns only B's collapsedGroups
    act(() => {
      switchTo(storeB);
    });
    expect(getTheaterGroupCollapse("theater-shared")).toEqual({
      collapsedGroups: ["grp-beta-1"],
    });

    // Forgetting on B clears only B's key and leaves A untouched
    forgetTheaterGroupCollapse("theater-shared");
    expect(getTheaterGroupCollapse("theater-shared")).toEqual({ collapsedGroups: [] });

    // Switch B -> A: A's collapsedGroups remain intact
    act(() => {
      switchTo(storeA);
    });
    expect(getTheaterGroupCollapse("theater-shared")).toEqual({
      collapsedGroups: ["grp-alpha-1", "grp-alpha-2"],
    });
  });

  it("retains workspace:command-board open & commodore filter per server, keeps viewMode in storage.device, and ignores cross-server conversation-surface switch notifications", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    const mountScreenSwitchTo = (next: ServerStore) => {
      // Mirrors mount-screen.tsx order: bind(deferNotify) -> notifyConversationSurfaceActiveServerChanged -> notifyTransitionalServerListeners
      bindTransitionalServer(next, { deferNotify: true });
      notifyConversationSurfaceActiveServerChanged();
      notifyTransitionalServerListeners("switch");
      resetUnmigratedStoresForConnectionSwitch();
    };

    act(() => {
      bindTransitionalServer(storeA);
      hydrateGlobalSettings(
        { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commandBoard: true } } as unknown as GlobalSettingsState,
        storeA,
      );
      hydrateGlobalSettings(
        { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commandBoard: false } } as unknown as GlobalSettingsState,
        storeB,
      );
    });

    const boardProbe = mountProbe(() => useCommandBoardState());

    // Open a conversation surface on A first, then open Command Board + set device viewMode
    act(() => {
      openConversationSurface("commodore", { commodoreId: "c-alpha-1" }, storeA);
      expect(openCommandBoard({ commodoreId: "c-alpha-1" })).toBe(true);
      toggleCommandBoardCommodoreFilter("c-alpha-2");
      setCommandBoardViewMode("commodore");
    });

    expect(boardProbe.current().open).toBe(true);
    expect([...boardProbe.current().selectedCommodores]).toEqual(["c-alpha-1", "c-alpha-2"]);
    expect(boardProbe.current().viewMode).toBe("commodore");
    expect(testStorage!.storage.device.get("fleet-console.commandBoard.viewMode")).toBe("commodore");

    // Switch A -> B using exact mount-screen notification order (B has commandBoard=false and its own surface)
    act(() => {
      mountScreenSwitchTo(storeB);
    });
    expect(boardProbe.current().open).toBe(false);
    expect(boardProbe.current().selectedCommodores.size).toBe(0);
    expect(boardProbe.current().viewMode).toBe("commodore");

    // Opening a conversation surface on B must NOT close A's retained Command Board
    act(() => {
      openConversationSurface("commodore", { commodoreId: "c-beta-1" }, storeB);
    });
    expect(isCommandBoardOpen(storeA)).toBe(true);

    // Switch B -> A: restoring A's retained conversation surface must NOT close A's open Command Board!
    act(() => {
      mountScreenSwitchTo(storeA);
    });
    expect(boardProbe.current().open).toBe(true);
    expect([...boardProbe.current().selectedCommodores]).toEqual(["c-alpha-1", "c-alpha-2"]);
    expect(boardProbe.current().viewMode).toBe("commodore");

    // Opening a brand-new conversation surface ON A still closes A's Command Board
    act(() => {
      openConversationSurface("commodore", { commodoreId: "c-alpha-2" }, storeA);
    });
    expect(boardProbe.current().open).toBe(false);
    expect(getCommandBoardState(storeA).open).toBe(false);
  });

  it("dismisses CommandBoard filter popover and create modal when PopupLayerController.dismissAllLayers() runs", () => {
    const storeA = makeServer("srv-a");
    act(() => {
      bindTransitionalServer(storeA);
      hydrateGlobalSettings(
        { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commandBoard: true } } as unknown as GlobalSettingsState,
        storeA,
      );
      replaceCommodoreList([
        {
          commodoreId: "c-alpha",
          name: "Alpha",
          active: true,
          run: { phase: "idle" },
          theaters: [],
        } as never,
      ]);
      openCommandBoard();
    });

    let controller: PopupLayerController | null = null;
    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    const popupSlot = createConsoleAreaPopupSlot(() => host);
    act(() => {
      root.render(
        createElement(
          PopupLayerProvider,
          { slot: popupSlot, screenRoot: host, onController: (next) => { controller = next; }, children: createElement(CommandBoardStage) },
        ),
      );
    });

    // Open filter popover & create modal
    const filterBtn = host.querySelector<HTMLButtonElement>(".command-board-filter-trigger");
    const createBtn = host.querySelector<HTMLButtonElement>(".command-board-primary-btn");
    expect(filterBtn).not.toBeNull();
    expect(createBtn).not.toBeNull();

    act(() => {
      filterBtn!.click();
      createBtn!.click();
    });
    expect(host.querySelector(".command-board-popover")).not.toBeNull();
    expect(host.querySelector(".command-board-scrim[role=\"dialog\"]")).not.toBeNull();

    // Server-switch / stop-overlay layer dismissal closes both floating layers while CommandBoard itself stays open
    expect(controller).not.toBeNull();
    act(() => {
      controller!.dismissAllLayers();
    });
    expect(host.querySelector(".command-board-popover")).toBeNull();
    expect(host.querySelector(".command-board-scrim[role=\"dialog\"]")).toBeNull();
    expect(isCommandBoardOpen(storeA)).toBe(true);
  });

  it("retains workspace:theater-inbox per server across desktop A -> B -> A while stripping focusRequest and disconnected opener, and clears stale desktop state on mobile switch", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");
    const unbindDesktop = bindViewModeLayoutPolicy("wide");
    cleanups.push(unbindDesktop);

    act(() => {
      bindTransitionalServer(storeA);
    });
    const inboxProbe = mountProbe(() => useTheaterInboxState());

    const connectedOpener = document.createElement("button");
    const detachedOpener = document.createElement("button");
    document.body.append(connectedOpener, detachedOpener);
    cleanups.push(() => {
      connectedOpener.remove();
      detachedOpener.remove();
    });

    // Open on Server A with a connected opener and non-null focusRequest
    act(() => {
      openTheaterInbox({
        theaterId: "t-alpha",
        sectionId: "console:settings",
        pageId: "theaters",
        returnFocus: detachedOpener,
      });
    });
    expect(inboxProbe.current()?.theaterId).toBe("t-alpha");
    expect(inboxProbe.current()?.focusRequest).not.toBeNull();
    expect(inboxProbe.current()?.opener).toBe(detachedOpener);

    // Switch A -> B: B sees null (0 A leak); detach A's opener while on B
    act(() => {
      switchTo(storeB);
    });
    expect(inboxProbe.current()).toBeNull();
    expect(readTheaterInbox()).toBeNull();
    expect(readTheaterInboxState(storeA)?.focusRequest).toBeNull();
    detachedOpener.remove();

    // Open distinct inbox on B with a connected opener
    act(() => {
      openTheaterInbox({
        theaterId: "t-beta",
        sectionId: "commodore:commodore",
        pageId: "settings",
        returnFocus: connectedOpener,
      });
    });
    expect(inboxProbe.current()?.theaterId).toBe("t-beta");

    // Switch B -> A (desktop): A's theaterId/address/snapshot are preserved, focusRequest is null, detached opener is cleared
    act(() => {
      switchTo(storeA);
    });
    expect(inboxProbe.current()?.theaterId).toBe("t-alpha");
    expect(inboxProbe.current()?.address).toEqual({ sectionId: "console:settings", pageId: "theaters" });
    expect(readTheaterInbox()).toEqual({
      theaterId: "t-alpha",
      address: { sectionId: "console:settings", pageId: "theaters" },
    });
    expect(inboxProbe.current()?.focusRequest).toBeNull();
    expect(inboxProbe.current()?.opener).toBeNull();

    // Switch A -> B (desktop): B's connected opener stays attached while focusRequest is stripped
    act(() => {
      switchTo(storeB);
    });
    expect(inboxProbe.current()?.theaterId).toBe("t-beta");
    expect(inboxProbe.current()?.focusRequest).toBeNull();
    expect(inboxProbe.current()?.opener).toBe(connectedOpener);

    // Switch layout to mobile and return B -> A: mobile must NOT revive stale desktop Theater Inbox state
    const unbindMobile = bindViewModeLayoutPolicy("compact");
    cleanups.push(unbindMobile);
    act(() => {
      switchTo(storeA);
    });
    expect(inboxProbe.current()).toBeNull();
    expect(readTheaterInbox()).toBeNull();
  });

  it("persists terminal renderer and inactiveFlush preferences in storage.device with exact legacy keys across server switches and reload", () => {
    const backend = createFakeDeviceStorage();
    const firstStorage = createScreenStorage({ backend });
    const unbindFirst = bindScreenStorageForTest(firstStorage);
    cleanups.push(() => {
      unbindFirst();
      firstStorage.dispose();
    });

    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", status: "open" });
    const storeA = createServerStore({ connection: connA, screenStorage: firstStorage });
    const storeB = createServerStore({ connection: connB, screenStorage: firstStorage });
    cleanups.push(() => storeA.dispose(), () => storeB.dispose());

    act(() => {
      bindTransitionalServer(storeA);
    });

    setTerminalRenderer("dom");
    setTerminalInactiveFlush("instant");
    expect(getTerminalPrefsSnapshot().renderer).toBe("dom");
    expect(getTerminalPrefsSnapshot().inactiveFlush).toBe("instant");
    expect(firstStorage.device.get("fleet-plugin.terminal.renderer")).toBe("dom");
    expect(firstStorage.device.get("fleet-plugin.terminal.inactiveFlush")).toBe("instant");
    firstStorage.flush();
    expect(backend.get("fleet-plugin.terminal.renderer")).toBe("dom");
    expect(backend.get("fleet-plugin.terminal.inactiveFlush")).toBe("instant");
    expect(backend.get("c:srv-a:fleet-plugin.terminal.renderer")).toBeNull();
    expect(storeB.storage.get("fleet-plugin.terminal.renderer")).toBeNull();

    // Switch A -> B: device preferences remain unchanged
    act(() => {
      switchTo(storeB);
    });
    expect(getTerminalPrefsSnapshot().renderer).toBe("dom");
    expect(getTerminalPrefsSnapshot().inactiveFlush).toBe("instant");

    // Cold reload with a fresh ScreenStorage over the same device backend restores both keys
    firstStorage.flush();
    const reloadedStorage = createScreenStorage({ backend });
    const unbindReloaded = bindScreenStorageForTest(reloadedStorage);
    cleanups.push(() => {
      unbindReloaded();
      reloadedStorage.dispose();
    });
    expect(getTerminalPrefsSnapshot().renderer).toBe("dom");
    expect(getTerminalPrefsSnapshot().inactiveFlush).toBe("instant");
  });

  it("flushes queued commander-server-sync intent to its originating server after switching away instead of dropping it", async () => {
    const makeBaseSettings = (overrides: Partial<GlobalSettingsState> = {}): GlobalSettingsState => ({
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
    });

    const alphaPuts: Array<{
      readonly body: Partial<GlobalSettingsState>;
      readonly resolve: (response: Response) => void;
    }> = [];
    const betaPuts: Partial<GlobalSettingsState>[] = [];

    const storeA = makeServer("srv-a", (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as Partial<GlobalSettingsState>;
        return new Promise<Response>((resolve) => {
          alphaPuts.push({ body, resolve });
        });
      }
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        betaPuts.push(JSON.parse(String(init.body ?? "{}")) as Partial<GlobalSettingsState>);
        return Response.json({ state: makeBaseSettings() });
      }
      return new Response(null, { status: 404 });
    });

    act(() => {
      bindTransitionalServer(storeA);
      hydrateGlobalSettings(makeBaseSettings(), storeA);
      hydrateGlobalSettings(makeBaseSettings(), storeB);
    });

    const sortFirst = { key: "name" as const, direction: "asc" as const, answerFirst: false, grouped: false };
    const sortSecond = { key: "due" as const, direction: "desc" as const, answerFirst: true, grouped: true };

    // Two rapid edits on Server A while the first PUT is still in flight
    act(() => {
      setSort(sortFirst);
      setSort(sortSecond);
    });
    expect(alphaPuts).toHaveLength(1);
    expect(alphaPuts[0]!.body.commanderSort).toEqual(sortFirst);
    expect(readSort(storeA)).toEqual(sortSecond);

    // Switch A -> B BEFORE the first PUT settles
    act(() => {
      switchTo(storeB);
    });
    expect(readSort()).toEqual({ key: "activity", direction: "desc", answerFirst: true, grouped: false });

    // Resolve Server A's 1st PUT while Server B is active -> queued 2nd intent MUST flush to Server A (0 PUTs to B)
    await act(async () => {
      alphaPuts[0]!.resolve(Response.json({ state: makeBaseSettings({ commanderSort: sortFirst }) }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(alphaPuts).toHaveLength(2));
    expect(alphaPuts[1]!.body.commanderSort).toEqual(sortSecond);
    expect(betaPuts).toHaveLength(0);

    // Resolve Server A's 2nd PUT while still on B
    await act(async () => {
      alphaPuts[1]!.resolve(Response.json({ state: makeBaseSettings({ commanderSort: sortSecond }) }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Switch B -> A: Server A retains and persisted the 2nd intent instead of reverting to sortFirst
    act(() => {
      switchTo(storeA);
    });
    expect(readSort()).toEqual(sortSecond);
    expect(betaPuts).toHaveLength(0);
  });

  it("includes fleet-console.commanderTab.sort in LEGACY_SERVER_STORAGE_KEYS and migrates it for home first-paint and legacy migration", () => {
    expect(LEGACY_SERVER_STORAGE_KEYS).toContain("fleet-console.commanderTab.sort");
    expect(isLegacyServerStorageKey("fleet-console.commanderTab.sort")).toBe(true);

    const legacySort = JSON.stringify({ key: "due", direction: "asc", answerFirst: false, grouped: true });
    const backing = new Map<string, string>([
      ["fleet-console.commanderTab.sort", legacySort],
    ]);
    const fakeWebStorage: Storage = {
      get length() { return backing.size; },
      clear() { backing.clear(); },
      getItem(key: string) { return backing.get(key) ?? null; },
      key(index: number) { return [...backing.keys()][index] ?? null; },
      removeItem(key: string) { backing.delete(key); },
      setItem(key: string, value: string) { backing.set(key, value); },
    };

    const migration = migrateLegacyServerStorage("rem-upgrade", { storage: fakeWebStorage });
    expect(migration.skipped).toBe(false);
    expect(migration.migratedKeys).toContain("fleet-console.commanderTab.sort");
    expect(backing.get(serverStorageKey("rem-upgrade", "fleet-console.commanderTab.sort"))).toBe(legacySort);
    expect(backing.get("fleet-console.commanderTab.sort")).toBe(legacySort);

    // Home server first-paint read lazily copies legacy commanderTab.sort without flashing default
    const deviceBackend = createFakeDeviceStorage({ "fleet-console.commanderTab.sort": legacySort });
    const storage = createScreenStorage({ backend: deviceBackend });
    cleanups.push(() => storage.dispose());
    expect(storage.forServer("home-upgrade", true).get("fleet-console.commanderTab.sort")).toBe(legacySort);
    expect(storage.forServer("rem-fresh", false).get("fleet-console.commanderTab.sort")).toBeNull();
  });

  it("retains execution:conversation-view per server across A -> B -> A and syncs per-server global settings without cross-server leakage", async () => {
    const makeBaseSettings = (overrides: Partial<GlobalSettingsState> = {}): GlobalSettingsState => ({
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
    });

    const alphaPuts: Partial<GlobalSettingsState>[] = [];
    const betaPuts: Partial<GlobalSettingsState>[] = [];

    const storeA = makeServer("srv-a", (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as Partial<GlobalSettingsState>;
        alphaPuts.push(body);
        return Response.json({ state: makeBaseSettings(body) });
      }
      return new Response(null, { status: 404 });
    });
    const storeB = makeServer("srv-b", (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as Partial<GlobalSettingsState>;
        betaPuts.push(body);
        return Response.json({ state: makeBaseSettings(body) });
      }
      return new Response(null, { status: 404 });
    });

    act(() => {
      bindTransitionalServer(storeA);
      hydrateGlobalSettings(makeBaseSettings({ conversationView: "chat" }), storeA);
      hydrateGlobalSettings(makeBaseSettings({ conversationView: "chat" }), storeB);
    });
    const viewProbe = mountProbe(() => useGroupConversationView());
    expect(viewProbe.current()).toBe("chat");

    // Toggle Server A to "ledger" -> PUT goes only to Server A
    await act(async () => {
      setGroupConversationView("ledger");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(viewProbe.current()).toBe("ledger");
    expect(alphaPuts).toHaveLength(1);
    expect(alphaPuts[0]?.conversationView).toBe("ledger");
    expect(betaPuts).toHaveLength(0);

    // Switch A -> B: B stays "chat" with zero A leakage
    act(() => {
      switchTo(storeB);
    });
    expect(viewProbe.current()).toBe("chat");
    expect(readGroupConversationView(storeA)).toBe("ledger");

    // Hydrating B's global settings updates only B
    act(() => {
      hydrateGlobalSettings(makeBaseSettings({ conversationView: "chat" }), storeB);
    });
    expect(viewProbe.current()).toBe("chat");
    expect(readGroupConversationView(storeA)).toBe("ledger");

    // Switch B -> A: A immediately returns to retained "ledger" without reverting to "chat"
    act(() => {
      switchTo(storeA);
    });
    expect(viewProbe.current()).toBe("ledger");
    expect(betaPuts).toHaveLength(0);
  });
});
