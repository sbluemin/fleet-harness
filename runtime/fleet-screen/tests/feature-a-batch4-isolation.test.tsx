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
  notifyRailStoreActiveServerChanged,
} from "../core/client/src/chrome/rail/rail-store.js";
import {
  bindActiveServerForTest,
  bindScreenStorageForTest,
  bindTestStorage,
  createFakeDeviceStorage,
  createFakeServerConnection,
  notifyActiveServerSwitchForTest,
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
import type { GlobalSettingsState } from "../core/client/src/integration/types.js";
import { replaceCommodoreList } from "../features/commodore/client/commodore-list.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";
import { CommandBoardStage } from "../features/workspace/client/command-board/command-board.js";
import {
  cardDraftKey,
  enterConversationFromCommandBoard,
  getCommandBoardState,
  getQuickDraft,
  isCommandBoardOpen,
  openCommandBoard,
  setCommandBoardOnlyAttention,
  setCommandBoardOnlyDue,
  setCommandBoardOnlyOverdue,
  setCommandBoardSearchOpen,
  setCommandBoardSearchQuery,
  setCommandBoardSelectedCardId,
  setCommandBoardViewMode,
  toggleCommandBoardCommodoreFilter,
  toggleCommandBoardLaneCollapsed,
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
  ensureCommanderExpanded,
  noteCommanderNavigated,
  readCommanderExpanded,
  reselectCommander,
  useCommanderExpanded,
} from "../features/workspace/client/sidebar/commander-expansion.js";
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
  toggleContextCard,
  toggleContextDetail,
  useContextRailState,
} from "../features/workspace/client/conversation/context-rail/store.js";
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
      bindActiveServerForTest(null);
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
    bindActiveServerForTest(store);
    resetUnmigratedStoresForConnectionSwitch();
    notifyRailStoreActiveServerChanged();
  }

  it("retains workspace:context-rail memory/details per server in server.storage while closing transient flyout on switch", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindActiveServerForTest(storeA);
    });
    const probe = mountProbe(() => useContextRailState());

    act(() => {
      toggleContextCard("sess-a-focus", true);
      toggleContextCard("sess-a-other", false);
      toggleContextDetail("mcp:alpha");
      setContextFlyout("sess-a-flyout");
    });

    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
    expect(probe.current().details.has("mcp:alpha")).toBe(true);
    expect(probe.current().flyout).toBe("sess-a-flyout");
    expect(storeA.storage.get("fleet-console.contextRail.cards")).toContain("sess-a-focus");

    // Switch A -> B: B sees clean default state and zero A memory/details/flyout
    act(() => {
      switchTo(storeB);
    });
    expect(probe.current().memory).toEqual({ collapsedFocus: [], expandedOthers: [] });
    expect(probe.current().details.size).toBe(0);
    expect(probe.current().flyout).toBeNull();
    expect(storeB.storage.get("fleet-console.contextRail.cards")).toBeNull();

    // Mutate distinct state on B
    act(() => {
      toggleContextCard("sess-b-other", false);
      toggleContextDetail("mcp:beta");
      setContextFlyout("sess-b-flyout");
    });
    expect(probe.current().memory.expandedOthers).toEqual(["sess-b-other"]);
    expect(probe.current().details.has("mcp:beta")).toBe(true);

    // Switch B -> A: A's memory/details are preserved while transient flyout was closed on switch
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
    expect(probe.current().details.has("mcp:alpha")).toBe(true);
    expect(probe.current().details.has("mcp:beta")).toBe(false);
    expect(probe.current().flyout).toBeNull();
    expect(getContextRailState(storeB).flyout).toBeNull();

    // Cold reload of Server A on the same ScreenStorage restores card memory from A's server.storage
    storeA.dispose();
    testStorage!.storage.flush();
    const storeAReloaded = makeServer("srv-a");
    act(() => {
      switchTo(storeAReloaded);
    });
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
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
      bindActiveServerForTest(storeA);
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

  it("retains workspace:commander-expansion open set per server in server.storage across A -> B -> A and cold reload", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");
    storeA.storage.set("fleet-console.sidebar.commanderSections.collapsed", "[\"legacy\"]");

    act(() => {
      bindActiveServerForTest(storeA);
    });
    const openProbe = mountProbe(() => useCommanderExpanded());

    // Creating A's bucket drops the legacy sections key from A's storage
    expect(storeA.storage.get("fleet-console.sidebar.commanderSections.collapsed")).toBeNull();

    act(() => {
      ensureCommanderExpanded("cmd-alpha-1");
      noteCommanderNavigated("cmd-alpha-2");
    });
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);
    expect(storeA.storage.get("fleet-console.sidebar.commanderExpanded")).toContain("cmd-alpha-2");
    expect(testStorage!.storage.device.get("fleet-console.sidebar.commanderExpanded")).toBeNull();

    // Switch A -> B: B starts clean with zero A expansion leakage
    act(() => {
      switchTo(storeB);
    });
    expect(openProbe.current().size).toBe(0);

    // Mutate distinct expansion on B
    act(() => {
      ensureCommanderExpanded("cmd-beta-1");
    });
    expect([...openProbe.current()]).toEqual(["cmd-beta-1"]);
    expect([...readCommanderExpanded(storeA)]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);

    // Switch B -> A: A's retained expansion set returns cleanly
    act(() => {
      switchTo(storeA);
    });
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);
    expect(openProbe.current().has("cmd-beta-1")).toBe(false);

    // Cold reload of Server A restores open set from server.storage, and reselect still toggles collapse/expand
    storeA.dispose();
    testStorage!.storage.flush();
    const storeAReloaded = makeServer("srv-a");
    act(() => {
      switchTo(storeAReloaded);
    });
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);
    act(() => {
      reselectCommander("cmd-alpha-2");
    });
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1"]);
    act(() => {
      reselectCommander("cmd-alpha-2");
    });
    expect([...openProbe.current()]).toEqual(["cmd-alpha-1", "cmd-alpha-2"]);
  });

  it("splits objective-records-side-bar-store into device width/manualCompact (storage.device) and per-server workspace:sidebar-activity baselines across A -> B -> A", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindActiveServerForTest(storeA);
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

  it("retains workspace:command-board open & commodore filter per server, keeps viewMode in storage.device, and ignores cross-server conversation-surface switch notifications", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    const mountScreenSwitchTo = (next: ServerStore) => {
      // Mirrors mount-screen.tsx order: bind(deferNotify) -> notifyConversationSurfaceActiveServerChanged -> notifyTransitionalServerListeners
      bindActiveServerForTest(next, { deferNotify: true });
      notifyConversationSurfaceActiveServerChanged();
      notifyActiveServerSwitchForTest("switch");
      resetUnmigratedStoresForConnectionSwitch();
    };

    act(() => {
      bindActiveServerForTest(storeA);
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

    // Open a conversation surface on A first, then open Command Board + set device viewMode & round-trip filters
    act(() => {
      openConversationSurface("commodore", { commodoreId: "c-alpha-1" }, storeA);
      expect(openCommandBoard({ commodoreId: "c-alpha-1" })).toBe(true);
      toggleCommandBoardCommodoreFilter("c-alpha-2");
      setCommandBoardOnlyAttention(true);
      setCommandBoardOnlyDue(true);
      setCommandBoardOnlyOverdue(true);
      setCommandBoardSearchOpen(true);
      setCommandBoardSearchQuery("card-query");
      toggleCommandBoardLaneCollapsed("c-alpha-1");
      setCommandBoardSelectedCardId("obj-card-1");
      setCommandBoardViewMode("commodore");
    });

    expect(boardProbe.current().open).toBe(true);
    expect([...boardProbe.current().selectedCommodores]).toEqual(["c-alpha-1", "c-alpha-2"]);
    expect(boardProbe.current().onlyAttention).toBe(true);
    expect(boardProbe.current().onlyDue).toBe(true);
    expect(boardProbe.current().onlyOverdue).toBe(true);
    expect(boardProbe.current().searchOpen).toBe(true);
    expect(boardProbe.current().searchQuery).toBe("card-query");
    expect([...boardProbe.current().collapsedLanes]).toEqual(["c-alpha-1"]);
    expect(boardProbe.current().selectedCardId).toBe("obj-card-1");
    expect(boardProbe.current().viewMode).toBe("commodore");
    expect(testStorage!.storage.device.get("fleet-console.commandBoard.viewMode")).toBe("commodore");

    // Switch A -> B using exact mount-screen notification order (B has its own closed board and conversation surface)
    act(() => {
      mountScreenSwitchTo(storeB);
    });
    expect(boardProbe.current().open).toBe(false);
    expect(boardProbe.current().selectedCommodores.size).toBe(0);
    expect(boardProbe.current().onlyDue).toBe(false);
    expect(boardProbe.current().searchQuery).toBe("");
    expect(boardProbe.current().collapsedLanes.size).toBe(0);
    expect(boardProbe.current().selectedCardId).toBeNull();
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
    expect(boardProbe.current().onlyDue).toBe(true);
    expect(boardProbe.current().searchQuery).toBe("card-query");
    expect([...boardProbe.current().collapsedLanes]).toEqual(["c-alpha-1"]);
    expect(boardProbe.current().selectedCardId).toBe("obj-card-1");
    expect(boardProbe.current().viewMode).toBe("commodore");

    // A specific question must not follow the same Commodore ID to another server or a later conversation.
    const review = {
      mode: "packet", commodoreId: "c-alpha-1", askId: "second",
      keys: ["ask:c-alpha-1:first", "ask:c-alpha-1:second"], index: 1, resolvedCount: 2,
    } as const;
    const navigate = () => openConversationSurface("commodore", { commodoreId: review.commodoreId }, storeA);
    act(() => {
      setCommandBoardViewMode("triage");
      enterConversationFromCommandBoard(navigate, review);
    });
    expect(boardProbe.current().returnTarget).toMatchObject({ kind: "surface", review });
    act(() => {
      mountScreenSwitchTo(storeB);
      openConversationSurface("commodore", { commodoreId: review.commodoreId }, storeB);
    });
    expect(boardProbe.current().returnTarget).toBeNull();
    expect(boardProbe.current().resumeReview).toBeNull();
    act(() => { mountScreenSwitchTo(storeA); });
    act(() => { expect(openCommandBoard()).toBe(true); });
    expect(boardProbe.current().resumeReview).toMatchObject(review);
    expect(boardProbe.current().returnTarget).toBeNull();
    act(() => { enterConversationFromCommandBoard(navigate); });
    expect(boardProbe.current().resumeReview).toBeNull();
    expect(boardProbe.current().returnTarget).not.toHaveProperty("review");
    expect(boardProbe.current().open).toBe(false);
    expect(boardProbe.current().returnTarget).toMatchObject({ kind: "surface", surfaceId: "commodore" });
    expect(getCommandBoardState(storeB).returnTarget).toBeNull();

    // Opening another conversation surface from outside the board clears returnTarget.
    act(() => {
      openConversationSurface("commodore", { commodoreId: "c-alpha-2" }, storeA);
    });
    expect(boardProbe.current().returnTarget).toBeNull();
    expect(getCommandBoardState(storeA).open).toBe(false);

    // Reopening via openCommandBoard() keeps filters intact; clearCommodoreFilter opens the full unfiltered board.
    act(() => {
      expect(openCommandBoard()).toBe(true);
    });
    expect([...boardProbe.current().selectedCommodores]).toEqual(["c-alpha-1", "c-alpha-2"]);
    expect(boardProbe.current().onlyDue).toBe(true);
    expect(boardProbe.current().searchQuery).toBe("card-query");
    expect([...boardProbe.current().collapsedLanes]).toEqual(["c-alpha-1"]);
    expect(boardProbe.current().selectedCardId).toBe("obj-card-1");

    // A targeted entry must not change the view preference shared with server B.
    act(() => { openCommandBoard({ commodoreId: "c-alpha-2" }); });
    expect([...boardProbe.current().selectedCommodores]).toEqual(["c-alpha-2"]);
    expect(boardProbe.current()).toMatchObject({
      viewMode: "unified", selectedCardId: null, searchQuery: "", searchOpen: false,
      onlyAttention: false, onlyDue: false, onlyOverdue: false,
    });
    expect(getCommandBoardState(storeB).viewMode).toBe("triage");
    expect(testStorage!.storage.device.get("fleet-console.commandBoard.viewMode")).toBe("triage");

    act(() => {
      expect(openCommandBoard({ clearCommodoreFilter: true })).toBe(true);
    });
    expect(boardProbe.current().selectedCommodores.size).toBe(0);
  });

  it("only consumes the submitted card draft on its own server, even after retyping identical text", async () => {
    const serverA = makeServer("srv-a");
    const serverB = makeServer("srv-b");
    const key = cardDraftKey("comm", "objective");
    const draft = getQuickDraft(key, serverA);
    draft.drawer.setOpen(true);
    draft.drawer.scroll.conversation = 120;
    draft.drawer.setDecisionsOnly(true);
    draft.drawer.toggleDecision("decision");
    expect(getQuickDraft(key, serverB).drawer.read().open).toBe(false);
    expect(getQuickDraft(cardDraftKey("comm", "another"), serverA).drawer.read().expanded.size).toBe(0);
    draft.edit("resume");
    const pending = draft.send(async () => {});
    expect(getQuickDraft(key, serverB).read().text).toBe("");
    expect(getQuickDraft(cardDraftKey("other", "objective"), serverA).read().text).toBe("");
    getQuickDraft(key, serverB).edit("another server");
    draft.edit("");
    draft.edit("resume");
    await pending;
    expect(getQuickDraft(key, serverA).read().text).toBe("resume");
    await expect(draft.send(async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(draft.read().text).toBe("resume");
    await draft.send(async () => {});
    expect(draft.read().text).toBe("");
    expect(getQuickDraft(key, serverB).read().text).toBe("another server");
    const resumed = getQuickDraft(key, serverA).drawer;
    expect(resumed.read()).toMatchObject({ open: true, decisionsOnly: true, expanded: new Set(["decision"]) });
    resumed.setDecisionsOnly(false);
    expect(resumed.scroll.conversation).toBe(120);
  });

  it("starts the objective flow strip expanded and keeps the person's fold per objective", () => {
    const server = makeServer("srv-flow");
    const drawer = getQuickDraft(cardDraftKey("comm", "flow"), server).drawer;
    expect(drawer.read().flowOpen).toBe(true);
    drawer.setFlowOpen(false);
    expect(getQuickDraft(cardDraftKey("comm", "flow"), server).drawer.read().flowOpen).toBe(false);
    expect(getQuickDraft(cardDraftKey("comm", "other"), server).drawer.read().flowOpen).toBe(true);
    drawer.setFlowOpen(true);
    drawer.setOpen(true);
    expect(drawer.read()).toMatchObject({ open: true, flowOpen: false });
  });

  it("dismisses CommandBoard filter popover and create modal when PopupLayerController.dismissAllLayers() runs", () => {
    const storeA = makeServer("srv-a");
    act(() => {
      bindActiveServerForTest(storeA);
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

  it("retains workspace:theater-inbox per server across A -> B -> A while stripping focusRequest and disconnected opener", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindActiveServerForTest(storeA);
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

    // Switch A -> B: B's connected opener stays attached while focusRequest is stripped
    act(() => {
      switchTo(storeB);
    });
    expect(inboxProbe.current()?.theaterId).toBe("t-beta");
    expect(inboxProbe.current()?.focusRequest).toBeNull();
    expect(inboxProbe.current()?.opener).toBe(connectedOpener);
  });
});
