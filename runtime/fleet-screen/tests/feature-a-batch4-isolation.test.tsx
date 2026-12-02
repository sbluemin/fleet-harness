// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONVERSATION_WORKBENCH_API_PATH, workbenchTiles } from "@fleet-console/protocol/features/workspace/shared/conversation-workbench";

import {
  dismissRailPanel,
  notifyRailStoreActiveServerChanged,
  presentRailPanel,
} from "../core/client/src/chrome/rail/rail-store.js";
import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../core/client/src/runtime/store-classification.js";
import { bindTransitionalServer } from "../core/client/src/runtime/transitional/index.js";
import type { GlobalSettingsState } from "../core/client/src/integration/types.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";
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
});
