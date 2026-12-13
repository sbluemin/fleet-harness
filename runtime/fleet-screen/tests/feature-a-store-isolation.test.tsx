// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { MODEL_ROSTER_PATH } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ClientSettingsCapability } from "../features/settings/shared/client-ports.js";
import type { ObjectiveRecord } from "../core/client/src/integration/types.js";
import type { ClientConsoleStateCapability } from "../features/workspace/shared/console-state.js";

import {
  bindActiveServerForTest,
  bindScreenStorageForTest,
  bindTestStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  notifyActiveServerSwitchForTest,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createLayoutPolicyStore } from "../core/client/src/runtime/layout-policy.js";
import { ScreenRuntimeProvider, type ScreenRuntimeValue } from "../core/client/src/runtime/screen-context.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStore, createServerStoreRegistry, type ServerStore } from "../core/client/src/runtime/server-store.js";
import {
  listRegisteredConnectionSwitchResets,
  resetUnmigratedStoresForConnectionSwitch,
} from "../core/client/src/runtime/store-classification.js";
import { setState as setConsoleState } from "../core/client/src/integration/store.js";
import {
  adoptObjectiveFollowupInWorld,
  discardObjectiveFollowupInWorld,
} from "../core/client/src/integration/world-bridge.js";

// A-owned stores — importing registers every remaining (다) switch reset handler.
import { loadModelRoster, readModelRoster } from "../features/ai-gateway/client/model-roster-store.js";
import { clearComposerInbox, drainComposerInbox, pushComposerInbox } from "../features/execution/client/agent/chat/composer-inbox.js";
import { demandGroupTimeline, installGroupTimeline, resetGroupTimelineStore, useGroupTimeline } from "../features/execution/client/agent/chat/group-timeline-store.js";
import { frameCommanderLedger, isCommanderLedgerChosen, setCommanderLedger } from "../features/execution/client/agent/chat/group/commander-ledger.js";
import { disposeGroupComposerDraft, fillGroupComposerDraft, getGroupComposerDraft, readGroupComposerDraftText } from "../features/execution/client/agent/chat/group/group-composer.js";
import { agentExecution, installAgentExecution } from "../features/execution/client/agent/index.js";
import { OBJECTIVE_PURGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { useAttachmentUpload } from "../features/objectives/client/attachments.js";
import { GroupConversation, type ConversationLogSnapshot } from "../features/execution/client/agent/chat/group/group-conversation.js";
import { ConversationCommodoreContext } from "../features/execution/client/agent/chat/group/speaker-mark.js";
import { clearObjectiveReveal, getObjectiveReveal, recordObjectiveReveal } from "../features/execution/client/agent/experiments-api.js";
import { getAgentState, getSessionStep, hydrateSessions, selectSession } from "../features/execution/client/agent/store.js";
import { approvalItems, approvalOpen, installApprovals, openApprovalList } from "../features/execution/client/approval/store.js";
import {
  clearObjectiveMarks,
  getDepartureIds,
  getIdleArrivalIds,
  getObjectiveStatusDetailSnapshot,
  markDeparture,
  markIdleArrival,
  pruneObjectiveMarks,
  recordObjectiveActivityTransition,
  setObjectiveStatusDetail,
} from "../features/execution/client/objective-marks.js";
import {
  getComposerDraft,
  installObjectiveViewState,
} from "../features/execution/client/objective-view-state.js";
import {
  forgetObjectiveFollowups,
  isFollowupOpen,
  readSelection,
  readSelectionRevs,
  requestFollowupFocus,
  setFollowupOpen,
  takeFollowupFocus,
  toggleFollowupSelection,
} from "../features/objectives/client/followups.js";
import { setGraphOrientation, useGraphOrientation } from "../features/objectives/client/graph.js";
import {
  findAnyObjective,
  installObjectiveState,
  patchOwnerView,
  readBoard,
  readOwnerView,
  revealObjective,
  takeReveal,
  upsertObjectiveLocally,
} from "../features/objectives/client/objectives-state.js";
import { openResultViewer } from "../features/objectives/client/evidence-viewer.js";
import { getUnifiedViewerState } from "../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import { agentChatAttachmentPreviewUrl } from "../features/execution/client/agent/api.js";
import { currentTerminalLocale } from "../features/execution/client/agent/i18n/index.js";
import "../features/objectives/client/shared-folder-count.js";
import "../features/quota/client/cli-auth.js";
import { getLoginStates, startLogin } from "../features/quota/client/provider-login.js";
import { getQuotaSummarySnapshot, publishQuotaSummary } from "../features/quota/client/summary-store.js";
import { connectQuotaToolbarSetting, getQuotaToolbarSetting } from "../features/quota/client/toolbar-setting.js";
import { refreshAvatarBook, resolveMongleLook } from "../features/workspace/client/avatar-events.js";
import {
  getCommandBoardState,
  toggleCommandBoardCommodoreFilter,
} from "../features/workspace/client/command-board/command-board-store.js";
import "../features/workspace/client/conversation/context-rail/mobile.js";
import { setContextFlyout, toggleContextDetail } from "../features/workspace/client/conversation/context-rail/store.js";
import {
  getConversationStandIn,
  getConversationSubject,
  publishConversationClusters,
  publishConversationStandIn,
  publishConversationSubject,
  setConversationBodyRenderer,
  subscribeConversationStandIn,
  subscribeConversationSubject,
} from "../features/workspace/client/conversation/conversation-slots.js";
import {
  clearConversationStage,
  getConversationSurface,
  isConversationStageEmpty,
  notifyConversationSurfaceActiveServerChanged,
  openConversationSurface,
  useConversationSurface,
} from "../features/workspace/client/conversation/conversation-surface-store.js";
import {
  getWorkbenchKey,
  setWorkbenchConversation,
} from "../features/workspace/client/conversation/workbench/workbench-store.js";
import { ensureCommanderExpanded } from "../features/workspace/client/sidebar/commander-expansion.js";
import {
  getSideBarState,
  setSideBarWidth,
  trackObjectiveActivityTransitions,
} from "../features/workspace/client/sidebar/objective-records-side-bar-store.js";
import "../features/workspace/client/sidebar/unified-sidebar.js";
import { openTheaterInbox, readTheaterInbox } from "../features/workspace/client/theater-inbox/store.js";

const EXPECTED_FEATURE_A_RESET_KEYS = [
  "ai-gateway:model-roster",
  "execution:group-timeline",
  "execution:objective-reveals",
  "core:unified-media-viewer",
  "objectives:shared-folder-count",
  "quota:cli-auth",
  "quota:provider-login",
  "quota:summary",
  "quota:toolbar-setting",
  "workspace:avatar-book",
  "workspace:conversation-slots",
  "workspace:mobile-context-rail",
] as const;

const PROMOTED_RETAINED_KEYS = [
  "execution:agent",
  "execution:approvals",
  "execution:commander-ledger",
  "execution:composer-inbox",
  "execution:group-drafts",
  "execution:marks",
  "execution:view-state",
  "objectives:followups",
  "objectives:state",
  "workspace:command-board",
  "workspace:commander-expansion",
  "workspace:context-rail",
  "workspace:conversation-surface",
  "workspace:sidebar-activity",
  "workspace:theater-inbox",
  "workspace:unified-sidebar",
  "workspace:workbench",
] as const;

let testStorage: BoundTestStorage | null = null;
let serversToDispose: ServerStore[] = [];
let unbindServer: (() => void) | null = null;

function createMockServer(id: string, onRequest?: (path: string, init?: RequestInit) => Response | Promise<Response>): ServerStore {
  if (!testStorage) testStorage = bindTestStorage();
  const conn = createFakeServerConnection({ id, kind: id === "srv-a" ? "home" : "remote", status: "open", onRequest });
  const store = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  serversToDispose.push(store);
  return store;
}

describe("feature-a store isolation across server switches (Batch 0)", () => {
  afterEach(() => {
    resetUnmigratedStoresForConnectionSwitch();
    unbindServer?.();
    unbindServer = null;
    for (const store of serversToDispose) store.dispose();
    serversToDispose = [];
    testStorage?.unbind();
    testStorage = null;
    vi.useRealTimers();
  });

  it("registers connection-switch resets for every remaining Category (다) store and removes them for Batch 1 retained stores", () => {
    const registered = new Set(listRegisteredConnectionSwitchResets());
    for (const key of EXPECTED_FEATURE_A_RESET_KEYS) {
      expect(registered.has(key), `missing reset registration: ${key}`).toBe(true);
    }
    for (const key of PROMOTED_RETAINED_KEYS) {
      expect(registered.has(key), `retained store must not register switch reset: ${key}`).toBe(false);
    }
  });

  it("leaves zero Server A state visible after switching to Server B while preserving host registrations and device layout", async () => {
    let resolveAlphaRoster!: (response: Response) => void;
    const serverA = createMockServer("srv-a", (path) => {
      if (path.startsWith(MODEL_ROSTER_PATH)) {
        return new Promise<Response>((resolve) => { resolveAlphaRoster = resolve; });
      }
      if (path === "/api/v1/avatars") {
        return new Response(JSON.stringify({ avatars: { "objective:obj-1": { base: 7, tone: "teal" } } }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    const serverB = createMockServer("srv-b");

    unbindServer = bindActiveServerForTest(serverA);

    // 1. Populate execution stores on Server A
    const draftA = getComposerDraft("obj-shared");
    draftA.setText("ALPHA_UNSENT_DRAFT");
    fillGroupComposerDraft("obj-shared", "ALPHA_GROUP_DRAFT");
    pushComposerInbox("obj-shared", { files: [new File(["img"], "alpha.png", { type: "image/png" })] });
    hydrateSessions([{
      sessionId: "sess-alpha",
      objectiveId: "obj-shared",
      agentCli: "claude",
      title: "Alpha Session",
      status: "running",
      createdAt: 100,
      turnState: "working",
      step: { kind: "tool", label: "read_file" },
    } as never]);
    selectSession("sess-alpha");
    openApprovalList();
    markDeparture("obj-shared");
    markIdleArrival("obj-shared");
    setObjectiveStatusDetail("obj-shared", "Alpha working");
    setCommanderLedger("obj-shared", true);
    const unframeLedger = frameCommanderLedger("obj-shared");
    recordObjectiveReveal({ objectiveId: "obj-shared", reason: "alpha-signal", at: 100 });
    demandGroupTimeline("obj-shared");

    // 2. Populate objectives, ai-gateway, quota stores on Server A
    const rosterPromise = loadModelRoster("launch");
    const alphaObjective = {
      id: "obj-shared",
      commodoreId: "c-a",
      theaterId: "t-a",
      title: "Alpha Objective",
      members: [],
      missions: [],
      criteria: [],
      archived: false,
      done: null,
      ts: { createdAt: 1, updatedAt: 1 },
    } as unknown as Objective;
    upsertObjectiveLocally(alphaObjective);
    patchOwnerView("c-a", () => ({ detailTab: "missions" }));
    revealObjective({ objectiveId: "obj-shared" });
    toggleFollowupSelection("obj-shared", "cand-a", true, 1);
    setFollowupOpen("obj-shared", true);
    requestFollowupFocus("obj-shared");
    openResultViewer("obj-shared", "res-a");
    expect(getUnifiedViewerState()?.sourceId).toBe("obj-shared");
    publishQuotaSummary({ updatedAt: 123, providers: {} } as never, 123);
    const fakeQuotaApi: ClientApiCapability = {
      fetch: vi.fn(async () => new Response(JSON.stringify({
        loginId: "login-a",
        userCode: "CODE-A",
        verificationUri: "https://example.com/verify",
        expiresAt: Date.now() + 60_000,
      }), { status: 200 })),
    } as unknown as ClientApiCapability;
    await startLogin(fakeQuotaApi, "claude");
    expect(getLoginStates().claude.phase).toBe("pending");
    const disconnectToolbarSetting = connectQuotaToolbarSetting({
      read: async () => ({ toolbarProviders: ["claude"], providerOrder: ["claude"] }),
      write: async () => undefined,
    } as unknown as ClientSettingsCapability);
    await vi.waitFor(() => expect(getQuotaToolbarSetting().loaded).toBe(true));

    // 3. Populate workspace stores & host registration on Server A
    await refreshAvatarBook();
    const disposeBodyRenderer = setConversationBodyRenderer(() => null);
    publishConversationSubject({ id: "obj-shared" } as ObjectiveRecord);
    publishConversationStandIn("obj-standin-a");
    publishConversationClusters([{ rootId: "obj-shared" } as never]);
    openConversationSurface("commodore", { commodoreId: "c-a" });
    clearConversationStage();
    setWorkbenchConversation("conv-a");
    toggleCommandBoardCommodoreFilter("c-a");
    ensureCommanderExpanded("c-a");
    setContextFlyout("sess-alpha");
    toggleContextDetail("mcp:alpha");
    openTheaterInbox({ theaterId: "t-a", sectionId: "sec-a", pageId: "page-a" });
    setSideBarWidth(340);
    const widthBeforeSwitch = getSideBarState().width;
    trackObjectiveActivityTransitions({
      objectiveRecords: [{ id: "obj-shared", status: "running", ts: { createdAt: 1, updatedAt: 1 } } as never],
      objectiveRecordRuntime: { "obj-shared": { status: "running" } as never },
      activeObjectiveId: null,
      activeObjectiveAcknowledged: false,
    });

    // ── Switch Server A -> Server B ──
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    resetUnmigratedStoresForConnectionSwitch();

    expect(getUnifiedViewerState()).toBeNull();
    // Late in-flight Server A model-roster response resolves AFTER switch -> must NOT leak into Server B!
    resolveAlphaRoster(new Response(JSON.stringify({ roster: [{ id: "alpha-group", label: "Alpha", rows: [] }] }), { status: 200 }));
    await rosterPromise;
    expect(readModelRoster("launch")).toBeNull();

    // Execution stores are clean on Server B
    expect(getComposerDraft("obj-shared").read().text).toBe("");
    expect(drainComposerInbox("obj-shared")).toEqual([]);
    expect(getAgentState().sessions).toEqual({});
    expect(getAgentState().activeSessionId).toBeNull();
    expect(getSessionStep("sess-alpha")).toBeUndefined();
    expect(approvalOpen()).toBe(false);
    expect(getDepartureIds().size).toBe(0);
    expect(getIdleArrivalIds().size).toBe(0);
    expect(getObjectiveStatusDetailSnapshot("obj-shared")).toEqual({ detail: null, activityChangedAt: null });
    expect(isCommanderLedgerChosen("obj-shared")).toBe(false);
    expect(getObjectiveReveal("obj-shared")).toBeNull();

    // Objectives & quota stores are clean on Server B
    expect(findAnyObjective("obj-shared")).toBeNull();
    expect(readOwnerView("c-a")).toEqual({});
    expect(takeReveal()).toBeNull();
    expect(readSelection("obj-shared").size).toBe(0);
    expect(isFollowupOpen("obj-shared")).toBe(false);
    expect(takeFollowupFocus("obj-shared")).toBe(false);
    expect(getLoginStates().claude.phase).toBe("idle");
    expect(getQuotaSummarySnapshot()).toEqual({ data: null, checkedAt: 0 });
    expect(getQuotaToolbarSetting().loaded).toBe(false);

    // Workspace stores are clean on Server B, while device layout & host registrations survive
    expect(resolveMongleLook(null, "objective:obj-1").stored).toBe(false);
    expect(getConversationSubject()).toBeNull();
    expect(getConversationStandIn()).toBeNull();
    expect(getConversationSurface()).toBeNull();
    expect(isConversationStageEmpty()).toBe(false);
    expect(getWorkbenchKey()).toBe("console");
    expect(getCommandBoardState().open).toBe(false);
    expect(getCommandBoardState().selectedCommodores.size).toBe(0);
    expect(readTheaterInbox()).toBeNull();
    expect(getSideBarState().width).toBe(widthBeforeSwitch);

    // Clean up local test handles
    unframeLedger();
    disconnectToolbarSetting();
    disposeBodyRenderer();
    resetGroupTimelineStore();
  });
});

describe("feature-a Batch 1 per-server retain & scroll restoration (A -> B 0 leak -> A preserved)", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    resetUnmigratedStoresForConnectionSwitch();
    unbindServer?.();
    unbindServer = null;
    for (const store of serversToDispose) store.dispose();
    serversToDispose = [];
    testStorage?.unbind();
    testStorage = null;
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("isolates open conversation surface, unsent drafts, quotes, terminal scroll, inbox, and group drafts across A -> B -> A", () => {
    const serverA = createMockServer("srv-a");
    const serverB = createMockServer("srv-b");

    // ── Server A: populate all 4 Batch 1 retained stores ──
    unbindServer = bindActiveServerForTest(serverA);

    expect(openConversationSurface("commodore", { commodoreId: "comm-alpha" })).toBe(true);
    const draftA = getComposerDraft("obj-shared");
    draftA.setText("ALPHA_UNSENT_DRAFT");
    draftA.quotes.add({ kind: "comment", excerpt: "alpha quote", source: { label: "alpha.ts:10" } });
    fillGroupComposerDraft("obj-shared", "ALPHA_GROUP_DRAFT");
    pushComposerInbox("obj-shared", { files: [new File(["img"], "alpha.png", { type: "image/png" })] });

    // Install objective view-state pruning listener — pruning on Server B must NEVER wipe Server A's drafts.
    const stateListeners = new Set<() => void>();
    let currentRecords: ObjectiveRecord[] = [{ id: "obj-shared" } as ObjectiveRecord];
    const fakeConsoleState = {
      getObjectiveRecords: () => currentRecords,
      subscribe: (listener: () => void) => {
        stateListeners.add(listener);
        return () => { stateListeners.delete(listener); };
      },
    } as unknown as ClientConsoleStateCapability;
    const disposeViewState = installObjectiveViewState(fakeConsoleState);
    cleanups.push(disposeViewState);

    // ── Switch Server A -> Server B: 0 Server A leak ──
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    resetUnmigratedStoresForConnectionSwitch();
    notifyConversationSurfaceActiveServerChanged();
    currentRecords = [{ id: "obj-beta-only" } as ObjectiveRecord];
    for (const listener of stateListeners) listener();

    expect(getConversationSurface()).toBeNull();
    expect(isConversationStageEmpty()).toBe(false);
    expect(getComposerDraft("obj-shared").read().text).toBe("");
    expect(getComposerDraft("obj-shared").quotes.read()).toEqual([]);
    expect(readGroupComposerDraftText("obj-shared")).toBe("");
    expect(drainComposerInbox("obj-shared")).toEqual([]);

    // Populate independent Server B state
    expect(openConversationSurface("commodore", { commodoreId: "comm-beta" })).toBe(true);
    getComposerDraft("obj-shared").setText("BETA_UNSENT_DRAFT");
    fillGroupComposerDraft("obj-shared", "BETA_GROUP_DRAFT");

    // ── Switch Server B -> Server A: Server A state returns intact, zero Server B leak ──
    unbindServer();
    unbindServer = bindActiveServerForTest(serverA);
    resetUnmigratedStoresForConnectionSwitch();
    notifyConversationSurfaceActiveServerChanged();
    currentRecords = [{ id: "obj-shared" } as ObjectiveRecord];
    for (const listener of stateListeners) listener();

    expect(getConversationSurface()).toMatchObject({
      surfaceId: "commodore",
      params: { commodoreId: "comm-alpha" },
    });
    expect(getComposerDraft("obj-shared").read().text).toBe("ALPHA_UNSENT_DRAFT");
    expect(getComposerDraft("obj-shared").quotes.read().map((q) => q.excerpt)).toEqual(["alpha quote"]);
    expect(readGroupComposerDraftText("obj-shared")).toBe("ALPHA_GROUP_DRAFT");
    const drainedA = drainComposerInbox("obj-shared");
    expect(drainedA).toHaveLength(1);
    expect(drainedA[0]?.files[0]?.name).toBe("alpha.png");

    // ── Verify Server B still retains its own state on A -> B ──
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    notifyConversationSurfaceActiveServerChanged();
    expect(getConversationSurface()).toMatchObject({
      surfaceId: "commodore",
      params: { commodoreId: "comm-beta" },
    });
    expect(getComposerDraft("obj-shared").read().text).toBe("BETA_UNSENT_DRAFT");
    expect(readGroupComposerDraftText("obj-shared")).toBe("BETA_GROUP_DRAFT");
  });

  it("updates React useConversationSurface() and restores GroupConversation scrollTop across A -> B -> A even with async loading & ResizeObserver", () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", status: "open" });
    const fake = createFakeScreenSlots({ connections: [connA, connB] });
    const storage = createScreenStorage({ backend: fake.storage });
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage });
    const layout = createLayoutPolicyStore(fake.slots.shell.layout);
    const runtime: ScreenRuntimeValue = { slots: fake.slots, storage, servers, layout };
    cleanups.push(() => {
      layout.dispose();
      servers.disposeAll();
      storage.dispose();
    });

    const resizeCallbacks: Array<() => void> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class FakeResizeObserver {
      private readonly cb: () => void;
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver);
        resizeCallbacks.push(this.cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        const index = resizeCallbacks.indexOf(this.cb);
        if (index !== -1) resizeCallbacks.splice(index, 1);
      }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    cleanups.push(() => {
      if (OriginalResizeObserver === undefined) {
        delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      } else {
        vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
      }
    });

    const serverA = servers.get("srv-a")!;
    const serverB = servers.get("srv-b")!;
    unbindServer = bindActiveServerForTest(serverA);

    const makeSnapshot = (prefix: string, loading: boolean, count: number): ConversationLogSnapshot => ({
      rootObjectiveId: null,
      entries: Array.from({ length: count }, (_, idx) => ({
        kind: "message" as const,
        id: `${prefix}-msg-${idx}`,
        at: 1000 + idx,
        objectiveId: `obj-${prefix}`,
        speaker: { kind: "commodore" as const, name: `${prefix} Commodore`, commodoreId: `comm-${prefix}` },
        text: `${prefix} line ${idx}`,
        streaming: false,
      })),
      participants: [{ speaker: { kind: "commodore", name: `${prefix} Commodore`, commodoreId: `comm-${prefix}` }, activity: "idle" }],
      working: [],
      decision: null,
      holds: [],
      preview: null,
      loading,
      truncated: false,
      unavailableObjectiveIds: [],
    });

    const mountHost = document.createElement("div");
    document.body.appendChild(mountHost);
    const root: Root = createRoot(mountHost);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      mountHost.remove();
    });

    const SurfaceProbe = () => {
      const surface = useConversationSurface();
      return <div data-testid="surface-probe">{surface ? `${surface.surfaceId}:${String(surface.params.commodoreId ?? "")}` : "none"}</div>;
    };

    const renderView = (commodoreId: string | null, snapshot: ConversationLogSnapshot | null) => {
      act(() => {
        root.render(
          <ScreenRuntimeProvider value={runtime}>
            <SurfaceProbe />
            {commodoreId && snapshot ? (
              <ConversationCommodoreContext.Provider value={commodoreId}>
                <GroupConversation snapshot={snapshot} language="en" />
              </ConversationCommodoreContext.Provider>
            ) : null}
          </ScreenRuntimeProvider>,
        );
      });
    };

    const setGeometry = (log: HTMLElement, clientHeight: number, scrollHeight: number) => {
      Object.defineProperty(log, "clientHeight", { configurable: true, value: clientHeight });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: scrollHeight });
    };

    // 1. Open Alpha surface on Server A and scroll up to scrollTop = 120
    openConversationSurface("commodore", { commodoreId: "comm-alpha" }, serverA);
    renderView("comm-alpha", makeSnapshot("alpha", false, 20));
    expect(mountHost.querySelector('[data-testid="surface-probe"]')?.textContent).toBe("commodore:comm-alpha");

    const logA = mountHost.querySelector<HTMLElement>(".group-chat-log")!;
    expect(logA).toBeTruthy();
    setGeometry(logA, 600, 2400);
    act(() => {
      for (const cb of [...resizeCallbacks]) cb();
    });
    expect(logA.scrollTop).toBe(2400);

    // Real user wheel + scroll to 120
    act(() => {
      logA.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -400 }));
      logA.scrollTop = 120;
      logA.dispatchEvent(new Event("scroll", { bubbles: false }));
    });
    expect(logA.scrollTop).toBe(120);

    // 2. Switch Server A -> Server B (unmounts Alpha GroupConversation; Server B shows no Alpha surface)
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    act(() => {
      servers.select("srv-b");
      resetUnmigratedStoresForConnectionSwitch();
      notifyConversationSurfaceActiveServerChanged();
    });
    renderView(null, null);
    expect(mountHost.querySelector('[data-testid="surface-probe"]')?.textContent).toBe("none");

    // 3. Switch Server B -> Server A: surface returns immediately; GroupConversation mounts loading=[] then entries arrive
    unbindServer();
    unbindServer = bindActiveServerForTest(serverA);
    act(() => {
      servers.select("srv-a");
      resetUnmigratedStoresForConnectionSwitch();
      notifyConversationSurfaceActiveServerChanged();
    });
    renderView("comm-alpha", makeSnapshot("alpha", true, 0));
    expect(mountHost.querySelector('[data-testid="surface-probe"]')?.textContent).toBe("commodore:comm-alpha");

    const logReturned = mountHost.querySelector<HTMLElement>(".group-chat-log")!;
    setGeometry(logReturned, 600, 600);
    act(() => {
      for (const cb of [...resizeCallbacks]) cb();
    });

    // Transcript arrives (loading=false, 20 entries, scrollHeight grows to 2400)
    setGeometry(logReturned, 600, 2400);
    renderView("comm-alpha", makeSnapshot("alpha", false, 20));
    expect(logReturned.scrollTop).toBe(120);

    // Subsequent ResizeObserver firing (e.g. markdown/image layout) MUST keep scrollTop at 120, NOT jump to bottom!
    setGeometry(logReturned, 600, 3200);
    act(() => {
      for (const cb of [...resizeCallbacks]) cb();
    });
    expect(logReturned.scrollTop).toBe(120);
  });

  it("emits zero network requests during switch resets or ServerStore.dispose (no attachment DELETE, no synchronous conversation-slots listener cascade)", async () => {
    const revoke = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: () => "blob:alpha-att", revokeObjectURL: revoke });
    const requestsA: Array<{ path: string; method: string }> = [];
    const requestsB: Array<{ path: string; method: string }> = [];
    const serverA = createMockServer("srv-a", (path, init) => {
      requestsA.push({ path, method: init?.method ?? "GET" });
      if (path === "/api/v1/agent/attachments") {
        return new Response(JSON.stringify({ id: "att-alpha-1" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    const serverB = createMockServer("srv-b", (path, init) => {
      requestsB.push({ path, method: init?.method ?? "GET" });
      return new Response(JSON.stringify({}), { status: 200 });
    });

    unbindServer = bindActiveServerForTest(serverA);
    const draftA = getComposerDraft("obj-alpha");
    draftA.addFile(new File(["png"], "alpha.png", { type: "image/png" }));
    await vi.waitFor(() => expect(draftA.read().attachments[0]?.id).toBe("att-alpha-1"));

    publishConversationSubject({ id: "obj-alpha" } as ObjectiveRecord);
    publishConversationStandIn("obj-standin-alpha");
    const subjectListener = vi.fn();
    const standInListener = vi.fn();
    cleanups.push(subscribeConversationSubject(subjectListener));
    cleanups.push(subscribeConversationStandIn(standInListener));

    requestsA.length = 0;
    requestsB.length = 0;

    // Switch A -> B: zero HTTP requests during switch reset, zero synchronous conversation-slots listener fire!
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    resetUnmigratedStoresForConnectionSwitch();

    expect(getConversationSubject()).toBeNull();
    expect(getConversationStandIn()).toBeNull();
    expect(subjectListener).not.toHaveBeenCalled();
    expect(standInListener).not.toHaveBeenCalled();
    expect(requestsA).toEqual([]);
    expect(requestsB).toEqual([]);

    // Disposing Server A cleans up local blob URL without issuing DELETE /api/v1/agent/attachments/att-alpha-1!
    serverA.dispose();
    expect(revoke).toHaveBeenCalledWith("blob:alpha-att");
    expect(requestsA).toEqual([]);
    expect(requestsB).toEqual([]);
  });

  it("re-demands mounted useGroupTimeline roots and reopens group chat sockets across A -> B -> A", async () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", status: "open" });
    const fake = createFakeScreenSlots({ connections: [connA, connB] });
    const storage = createScreenStorage({ backend: fake.storage });
    const unbindStorage = bindScreenStorageForTest(storage);
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage });
    const layout = createLayoutPolicyStore(fake.slots.shell.layout);
    const runtime: ScreenRuntimeValue = { slots: fake.slots, storage, servers, layout };
    cleanups.push(() => {
      resetGroupTimelineStore();
      layout.dispose();
      servers.disposeAll();
      unbindStorage();
      storage.dispose();
    });

    const serverA = servers.get("srv-a")!;
    const serverB = servers.get("srv-b")!;
    unbindServer = bindActiveServerForTest(serverA);

    const record = (id: string) => ({
      id,
      commodoreId: "c1",
      theaterId: "t1",
      title: id,
      ts: { createdAt: 1, updatedAt: 1 },
    } as ObjectiveRecord);
    const liveSession = (id: string) => ({
      sessionId: id,
      cwdLabel: "repo",
      status: "live" as const,
      turnState: "running" as const,
      chatActive: true,
      createdAt: 1,
    });

    setConsoleState({ objectiveRecords: [record("root-shared")] });
    hydrateSessions([liveSession("root-shared") as never]);

    const disposeTimeline = installGroupTimeline({
      experiments: { read: () => ({} as never), subscribe: () => () => {} },
    });
    cleanups.push(disposeTimeline);

    const mountHost = document.createElement("div");
    document.body.appendChild(mountHost);
    const root: Root = createRoot(mountHost);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      mountHost.remove();
    });

    function Probe() {
      useGroupTimeline("root-shared");
      return null;
    }
    act(() => {
      root.render(<ScreenRuntimeProvider value={runtime}><Probe /></ScreenRuntimeProvider>);
    });
    await vi.waitFor(() => expect(connA.sockets).toHaveLength(1));

    // Switch A -> B following mountScreen order: unbind(null) -> reset -> bind(B) -> hydrate B -> notify("switch")
    unbindServer();
    unbindServer = bindActiveServerForTest(null, { deferNotify: true });
    act(() => {
      servers.select("srv-b");
      resetUnmigratedStoresForConnectionSwitch();
    });
    unbindServer = bindActiveServerForTest(serverB, { deferNotify: true });
    setConsoleState({ objectiveRecords: [record("root-shared")] });
    hydrateSessions([liveSession("root-shared") as never]);
    act(() => {
      notifyActiveServerSwitchForTest("switch");
    });
    await vi.waitFor(() => expect(connB.sockets).toHaveLength(1));

    // Switch B -> A: mounted Probe re-demands "root-shared" and reopens socket on A!
    unbindServer();
    unbindServer = bindActiveServerForTest(null, { deferNotify: true });
    act(() => {
      servers.select("srv-a");
      resetUnmigratedStoresForConnectionSwitch();
    });
    unbindServer = bindActiveServerForTest(serverA, { deferNotify: true });
    setConsoleState({ objectiveRecords: [record("root-shared")] });
    hydrateSessions([liveSession("root-shared") as never]);
    act(() => {
      notifyActiveServerSwitchForTest("switch");
    });
    await vi.waitFor(() => expect(connA.sockets).toHaveLength(2));
  });

  it("retains execution:agent sessions, steps, and activeSessionId per server across A -> B -> A", () => {
    const serverA = createMockServer("srv-a");
    const serverB = createMockServer("srv-b");

    unbindServer = bindActiveServerForTest(serverA);
    hydrateSessions([{
      sessionId: "sess-shared",
      cwdLabel: "alpha-repo",
      status: "live",
      createdAt: 100,
      turnState: "running",
      step: { kind: "tool", label: "read_file" },
    } as never]);
    selectSession("sess-shared");

    // Switch A -> B: zero Server A sessions/steps visible on Server B
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    resetUnmigratedStoresForConnectionSwitch();
    expect(getAgentState().sessions).toEqual({});
    expect(getAgentState().activeSessionId).toBeNull();
    expect(getSessionStep("sess-shared")).toBeUndefined();

    // Populate independent Server B session
    hydrateSessions([{
      sessionId: "sess-shared",
      cwdLabel: "beta-repo",
      status: "live",
      createdAt: 200,
      turnState: "idle",
      step: { kind: "tool", label: "write_file" },
    } as never]);
    selectSession("sess-beta");

    // Switch B -> A: Server A's sessions, steps, and activeSessionId are intact!
    unbindServer();
    unbindServer = bindActiveServerForTest(serverA);
    resetUnmigratedStoresForConnectionSwitch();
    expect(getAgentState().sessions["sess-shared"]?.cwdLabel).toBe("alpha-repo");
    expect(getAgentState().activeSessionId).toBe("sess-shared");
    expect(getSessionStep("sess-shared")).toEqual({ kind: "tool", label: "read_file" });

    // Switch A -> B: Server B's own state is intact too!
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    expect(getAgentState().sessions["sess-shared"]?.cwdLabel).toBe("beta-repo");
    expect(getAgentState().activeSessionId).toBe("sess-beta");
    expect(getSessionStep("sess-shared")).toEqual({ kind: "tool", label: "write_file" });
  });

  it("retains Batch 3b stores (approvals, objective-marks, commander-ledger) per server across A -> B -> A while closing transient chrome", async () => {
    const serverA = createMockServer("srv-a", (path) => {
      if (path === "/api/v1/approvals/list") {
        return new Response(JSON.stringify({
          requests: [{ id: "appr-a1", type: "tool", status: "pending", createdAt: 100, payload: {} }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    const serverB = createMockServer("srv-b", (path) => {
      if (path === "/api/v1/approvals/list") {
        return new Response(JSON.stringify({
          requests: [{ id: "appr-b1", type: "tool", status: "pending", createdAt: 200, payload: {} }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    unbindServer = bindActiveServerForTest(serverA);
    const disposeApprovals = installApprovals();
    cleanups.push(disposeApprovals);
    await vi.waitFor(() => expect(approvalItems().map((item) => item.id)).toEqual(["appr-a1"]));
    openApprovalList();
    expect(approvalOpen()).toBe(true);

    markDeparture("obj-shared");
    markIdleArrival("obj-shared");
    setObjectiveStatusDetail("obj-shared", "Alpha running");

    setCommanderLedger("obj-shared", true);
    const unframeA = frameCommanderLedger("obj-shared");
    cleanups.push(unframeA);

    // ── Switch A -> B: zero Server A leak; Server B hydrates its own approvals ──
    unbindServer();
    unbindServer = bindActiveServerForTest(serverB);
    resetUnmigratedStoresForConnectionSwitch();

    expect(approvalOpen()).toBe(false);
    await vi.waitFor(() => expect(approvalItems().map((item) => item.id)).toEqual(["appr-b1"]));
    expect(getDepartureIds().size).toBe(0);
    expect(getIdleArrivalIds().size).toBe(0);
    expect(getObjectiveStatusDetailSnapshot("obj-shared")).toEqual({ detail: null, activityChangedAt: null });
    expect(isCommanderLedgerChosen("obj-shared")).toBe(false);

    // ── Switch B -> A: Server A state preserved intact, transient popovers closed ──
    unbindServer();
    unbindServer = bindActiveServerForTest(serverA);
    resetUnmigratedStoresForConnectionSwitch();

    expect(approvalItems().map((item) => item.id)).toEqual(["appr-a1"]);
    expect(approvalOpen()).toBe(false);
    expect(getDepartureIds().has("obj-shared")).toBe(true);
    expect(getIdleArrivalIds().has("obj-shared")).toBe(true);
    expect(getObjectiveStatusDetailSnapshot("obj-shared").detail).toBe("Alpha running");
    expect(isCommanderLedgerChosen("obj-shared")).toBe(true);
  });

  it("retains objectives-state and followups per server even with identical commodore/objective IDs, stays silent on closed servers, and stores graph orientation in storage.device (Batch 3c)", async () => {
    const cleanups: Array<() => void> = [];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      container.remove();
    });

    const serverA = createMockServer("srv-a");
    const serverB = createMockServer("srv-b");
    const closedRequests: string[] = [];
    const closedConn = createFakeServerConnection({
      id: "srv-closed",
      kind: "remote",
      status: "closed",
      onRequest: (path) => {
        closedRequests.push(path);
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    const serverClosed = createServerStore({ connection: closedConn, screenStorage: testStorage!.storage });
    serversToDispose.push(serverClosed);

    const makeObjective = (title: string): Objective => ({
      id: "obj-same",
      commodoreId: "comm-same",
      theaterId: "th-same",
      title,
      members: [],
      missions: [],
      criteria: [],
      archived: false,
      done: null,
      ts: { createdAt: 1, updatedAt: 1 },
    } as unknown as Objective);

    try {
      // 1. Seed Server A under identical commodoreId + objectiveId ("comm-same" / "obj-same")
      unbindServer = bindActiveServerForTest(serverA);
      upsertObjectiveLocally(makeObjective("Alpha Shared Objective"));
      patchOwnerView("comm-same", () => ({ detailTab: "missions" }));
      revealObjective({ objectiveId: "obj-same" });
      toggleFollowupSelection("obj-same", "cand-alpha", true, 3);
      setFollowupOpen("obj-same", true);
      requestFollowupFocus("obj-same");

      expect(findAnyObjective("obj-same")?.title).toBe("Alpha Shared Objective");
      expect(readOwnerView("comm-same").detailTab).toBe("missions");
      expect([...readSelection("obj-same")]).toEqual(["cand-alpha"]);
      expect(readSelectionRevs("obj-same").get("cand-alpha")).toBe(3);
      expect(isFollowupOpen("obj-same")).toBe(true);

      // 2. Switch A -> B: zero leak from Server A, then populate Server B with the SAME IDs
      unbindServer();
      unbindServer = bindActiveServerForTest(serverB);
      resetUnmigratedStoresForConnectionSwitch();

      expect(findAnyObjective("obj-same")).toBeNull();
      expect(readBoard("comm-same").objectives).toEqual([]);
      expect(readOwnerView("comm-same")).toEqual({});
      expect([...readSelection("obj-same")]).toEqual([]);
      expect(isFollowupOpen("obj-same")).toBe(false);
      expect(takeFollowupFocus("obj-same")).toBe(false);
      expect(takeReveal()).toBeNull();

      upsertObjectiveLocally(makeObjective("Beta Shared Objective"));
      patchOwnerView("comm-same", () => ({ detailTab: "results" }));
      toggleFollowupSelection("obj-same", "cand-beta", true, 7);
      setFollowupOpen("obj-same", false);

      expect(findAnyObjective("obj-same")?.title).toBe("Beta Shared Objective");
      expect(readOwnerView("comm-same").detailTab).toBe("results");
      expect([...readSelection("obj-same")]).toEqual(["cand-beta"]);

      // 3. Switch B -> A: Server A's exact state under identical IDs is preserved with zero bleed from B
      unbindServer();
      unbindServer = bindActiveServerForTest(serverA);
      resetUnmigratedStoresForConnectionSwitch();

      expect(findAnyObjective("obj-same")?.title).toBe("Alpha Shared Objective");
      expect(readOwnerView("comm-same").detailTab).toBe("missions");
      expect([...readSelection("obj-same")]).toEqual(["cand-alpha"]);
      expect(readSelectionRevs("obj-same").get("cand-alpha")).toBe(3);
      expect(isFollowupOpen("obj-same")).toBe(true);
      expect(takeFollowupFocus("obj-same")).toBe(true);
      expect(takeReveal()?.objectiveId).toBe("obj-same");

      // 4. Switch A -> B again: Server B's state under identical IDs is still intact
      unbindServer();
      unbindServer = bindActiveServerForTest(serverB);
      resetUnmigratedStoresForConnectionSwitch();

      expect(findAnyObjective("obj-same")?.title).toBe("Beta Shared Objective");
      expect(readOwnerView("comm-same").detailTab).toBe("results");
      expect([...readSelection("obj-same")]).toEqual(["cand-beta"]);
      expect(readSelectionRevs("obj-same").get("cand-beta")).toBe(7);

      // 5. Closed server silence: switching to a closed server with installObjectiveState active emits 0 requests
      const apiRequests: string[] = [];
      const consoleListeners = new Set<() => void>();
      const disposeObjectives = installObjectiveState({
        api: {
          fetch: vi.fn(async (path: string) => {
            apiRequests.push(path);
            return new Response(JSON.stringify({ objectives: [], launch: { available: false } }), { status: 200 });
          }),
        } as unknown as ClientApiCapability,
        consoleEvents: { subscribe: () => () => undefined } as never,
        consoleState: {
          getObjectiveRecords: () => [{ id: "obj-closed-1", commodoreId: "comm-closed", theaterId: "th-1", type: "agent", title: "Closed", activity: "idle" }],
          getActiveObjectiveId: () => null,
          subscribe: (fn: () => void) => { consoleListeners.add(fn); return () => { consoleListeners.delete(fn); }; },
        } as never,
        objectiveRecords: { focus: () => undefined } as never,
        rail: { open: () => undefined } as never,
      } as never);
      cleanups.push(disposeObjectives);

      apiRequests.length = 0;
      unbindServer();
      unbindServer = bindActiveServerForTest(serverClosed);
      resetUnmigratedStoresForConnectionSwitch();
      for (const listener of [...consoleListeners]) listener();
      await Promise.resolve();
      expect(apiRequests).toEqual([]);
      expect(closedRequests).toEqual([]);

      // 6. Graph orientation uses ScreenStorage.device (no direct window.localStorage dependency)
      const orientations: string[] = [];
      function OrientationProbe() {
        const value = useGraphOrientation();
        orientations.push(value);
        return <div data-orientation={value} />;
      }
      act(() => { root.render(<OrientationProbe />); });
      expect(orientations.at(-1)).toBe("horizontal");
      act(() => { setGraphOrientation("vertical"); });
      expect(orientations.at(-1)).toBe("vertical");
      expect(testStorage!.storage.device.get("fleet.objectives.graph.orientation")).toBe("vertical");
      act(() => { setGraphOrientation("horizontal"); });
      expect(testStorage!.storage.device.get("fleet.objectives.graph.orientation")).toBe("horizontal");

      // 7. Media URL helper accepts explicit ServerStore and terminal locale reads storage.device without HTTP
      const prefixedConn = { ...createFakeServerConnection({ id: "srv-media", kind: "remote", status: "open" }), mediaUrl: (p: string) => `/s/srv-media${p}` };
      const mediaStore = createServerStore({ connection: prefixedConn, screenStorage: testStorage!.storage });
      serversToDispose.push(mediaStore);
      expect(agentChatAttachmentPreviewUrl("att-9", mediaStore)).toBe("/s/srv-media/api/v1/agent/attachments/att-9/preview");

      const prevLang = document.documentElement.lang;
      document.documentElement.lang = "";
      testStorage!.storage.device.set("fleet-console.locale", "ko");
      expect(currentTerminalLocale()).toBe("ko");
      testStorage!.storage.device.set("fleet-console.locale", "en");
      expect(currentTerminalLocale()).toBe("en");
      document.documentElement.lang = prevLang;

      // 8. In-flight World follow-up adopt/discard responses bind to originating server across A -> B switches
      disposeObjectives();
      let resolveAdopt!: (res: Response) => void;
      let resolveDiscard!: (res: Response) => void;
      let resolveFallback!: (res: Response) => void;
      const followupCalls: string[] = [];
      const disposeFollowupObjectives = installObjectiveState({
        api: {
          fetch: vi.fn((path: string) => {
            followupCalls.push(path);
            if (path === "/objectives/followup/adopt") {
              return new Promise<Response>((resolve) => { resolveAdopt = resolve; });
            }
            if (path === "/objectives/followup/discard" && followupCalls.filter((p) => p === path).length === 1) {
              return new Promise<Response>((resolve) => { resolveDiscard = resolve; });
            }
            if (path === "/objectives/followup/discard") {
              return new Promise<Response>((resolve) => { resolveFallback = resolve; });
            }
            return Promise.resolve(new Response(JSON.stringify({ objectives: [], launch: { available: false } }), { status: 200 }));
          }),
        } as unknown as ClientApiCapability,
        consoleEvents: { subscribe: () => () => undefined } as never,
        consoleState: {
          getObjectiveRecords: () => [],
          getActiveObjectiveId: () => null,
          subscribe: () => () => undefined,
        } as never,
        objectiveRecords: { focus: () => undefined } as never,
        rail: { open: () => undefined } as never,
      } as never);
      cleanups.push(disposeFollowupObjectives);

      unbindServer();
      unbindServer = bindActiveServerForTest(serverA);
      resetUnmigratedStoresForConnectionSwitch();

      const adoptPromise = adoptObjectiveFollowupInWorld("obj-a-adopt", "cand-1", 1, "en");
      const discardPromise = discardObjectiveFollowupInWorld("obj-a-discard", "cand-2", "en");
      const fallbackPromise = discardObjectiveFollowupInWorld("obj-a-fallback", "cand-3", "en");

      unbindServer();
      unbindServer = bindActiveServerForTest(serverB);
      resetUnmigratedStoresForConnectionSwitch();

      const adoptedObj = { ...makeObjective("Adopted On A"), id: "obj-a-adopt", followupBatches: [] } as unknown as Objective;
      const discardedObj = { ...makeObjective("Discarded On A"), id: "obj-a-discard", followupBatches: [] } as unknown as Objective;
      resolveAdopt(new Response(JSON.stringify({ objective: adoptedObj }), { status: 200 }));
      resolveDiscard(new Response(JSON.stringify({ objective: discardedObj }), { status: 200 }));
      resolveFallback(new Response(JSON.stringify({}), { status: 200 }));

      expect((await adoptPromise).ok).toBe(true);
      expect((await discardPromise).ok).toBe(true);
      expect((await fallbackPromise).ok).toBe(true);

      expect(findAnyObjective("obj-a-adopt", serverB)).toBeNull();
      expect(findAnyObjective("obj-a-discard", serverB)).toBeNull();
      expect(findAnyObjective("obj-a-adopt", serverA)?.title).toBe("Adopted On A");
      expect(findAnyObjective("obj-a-discard", serverA)?.title).toBe("Discarded On A");
      expect(followupCalls.filter((p) => p === "/objectives/objective/get")).toEqual([]);
    } finally {
      for (const cleanup of cleanups.reverse()) cleanup();
    }
  });

  it("completes in-flight attachment uploads on the originating server across A -> B -> A without leaking chips, uploads, or DELETEs to Server B (4 upload surfaces)", async () => {
    const prevUrl = globalThis.URL;
    let blobSeq = 0;
    const revokedUrls: string[] = [];
    vi.stubGlobal("URL", Object.assign(function (...args: ConstructorParameters<typeof URL>) {
      return new prevUrl(...args);
    }, prevUrl, {
      createObjectURL: () => `blob:upload-switch-${++blobSeq}`,
      revokeObjectURL: (url: string) => { revokedUrls.push(url); },
    }));

    const requestsA: Array<{ method: string; path: string }> = [];
    const requestsB: Array<{ method: string; path: string }> = [];
    const pendingUploadsA: Array<(response: Response) => void> = [];
    let pendingBriefingA: ((response: Response) => void) | null = null;

    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      status: "open",
      onRequest: (path, init) => {
        const method = (init?.method ?? "GET").toUpperCase();
        requestsA.push({ method, path });
        if (path === "/api/v1/agent/attachments" && method === "POST") {
          return new Promise<Response>((resolve) => { pendingUploadsA.push(resolve); });
        }
        if (path.startsWith("/api/v1/objectives/attachment/add") && method === "POST") {
          return new Promise<Response>((resolve) => { pendingBriefingA = resolve; });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      status: "open",
      onRequest: (path, init) => {
        const method = (init?.method ?? "GET").toUpperCase();
        requestsB.push({ method, path });
        return new Response(JSON.stringify({ id: "att-beta-unexpected" }), { status: 200 });
      },
    });

    if (!testStorage) testStorage = bindTestStorage();
    const bundle = createFakeScreenSlots({
      connections: [connA, connB],
      home: connA,
      layout: "wide",
      routeBase: "",
    });
    const registry = createServerStoreRegistry({
      connections: bundle.slots.connections,
      screenStorage: testStorage.storage,
    });
    const layout = createLayoutPolicyStore(bundle.slots.shell.layout);
    const serverA = registry.get("srv-a")!;
    const serverB = registry.get("srv-b")!;
    const runtimeValue: ScreenRuntimeValue = {
      slots: bundle.slots,
      storage: testStorage.storage,
      servers: registry,
      layout,
    };

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    let triggerBriefingUpload: ((files: readonly File[]) => Promise<void>) | null = null;
    let latestBriefingState: { sending: number; error: string | null } = { sending: 0, error: null };
    const sharedObjective = { id: "obj-same", attachments: [] } as unknown as Objective;

    function BriefingUploadProbe() {
      const state = useAttachmentUpload(sharedObjective, ((key: string) => key) as never);
      triggerBriefingUpload = state.upload;
      latestBriefingState = { sending: state.sending, error: state.error };
      return <div data-sending={String(state.sending)} data-error={state.error ?? ""} />;
    }

    try {
      unbindServer = bindActiveServerForTest(serverA);
      act(() => {
        root.render(
          <ScreenRuntimeProvider value={runtimeValue}>
            <BriefingUploadProbe />
          </ScreenRuntimeProvider>,
        );
      });

      const fileObj = new File(["img-obj"], "obj.png", { type: "image/png" });
      const fileObjCancel = new File(["img-cancel"], "cancel.png", { type: "image/png" });
      const fileGroup = new File(["img-group"], "group.png", { type: "image/png" });
      const fileLaunch = new File(["img-launch"], "launch.png", { type: "image/png" });
      const fileBriefing = new File(["img-brief"], "brief.png", { type: "image/png" });

      // 1. Start uploads on all 4 surfaces while on Server A (all held pending)
      const draftObjA = getComposerDraft("obj-same", serverA);
      draftObjA.addFile(fileObj);
      draftObjA.addFile(fileObjCancel);
      const cancelKey = draftObjA.read().attachments[1]!.key;
      draftObjA.removeAttachment(cancelKey); // canceled mid-upload -> late response must DELETE on Server A only!

      const draftGroupA = getGroupComposerDraft("obj-same", serverA);
      draftGroupA.attachments.add([fileGroup]);

      const launchUploadPromise = agentExecution.uploadLaunchAttachment!(fileLaunch);

      let briefingPromise!: Promise<void>;
      act(() => { briefingPromise = triggerBriefingUpload!([fileBriefing]); });
      expect(latestBriefingState.sending).toBe(1);
      expect(pendingUploadsA).toHaveLength(4);
      expect(pendingBriefingA).not.toBeNull();

      // 2. Switch A -> B while all uploads are STILL in flight
      act(() => {
        unbindServer?.();
        unbindServer = bindActiveServerForTest(serverB);
        registry.select("srv-b");
        resetUnmigratedStoresForConnectionSwitch();
      });

      // Server B has zero chips, zero sending indicator, and zero attachment requests
      expect(getComposerDraft("obj-same", serverB).read().attachments).toEqual([]);
      expect(getGroupComposerDraft("obj-same", serverB).attachments.read().items).toEqual([]);
      expect(latestBriefingState).toEqual({ sending: 0, error: null });
      expect(requestsB).toEqual([]);

      // 3. Resolve all Server A uploads while user is STILL viewing Server B
      pendingUploadsA[0]!(new Response(JSON.stringify({ id: "att-obj-a1" }), { status: 200, headers: { "content-type": "application/json" } }));
      pendingUploadsA[1]!(new Response(JSON.stringify({ id: "att-obj-canceled-a2" }), { status: 200, headers: { "content-type": "application/json" } }));
      pendingUploadsA[2]!(new Response(JSON.stringify({ id: "att-group-a3" }), { status: 200, headers: { "content-type": "application/json" } }));
      pendingUploadsA[3]!(new Response(JSON.stringify({ id: "att-launch-a4" }), { status: 200, headers: { "content-type": "application/json" } }));
      pendingBriefingA!(new Response(JSON.stringify({ ok: true }), { status: 200 }));

      const launchResult = await launchUploadPromise;
      expect(launchResult).toEqual({ id: "att-launch-a4" });
      await briefingPromise;

      // Wait for late canceled chip's DELETE on Server A + also test explicit launch discard while still on Server B
      await agentExecution.discardLaunchAttachment!("att-launch-a4");
      await vi.waitFor(() => {
        expect(requestsA.some((r) => r.method === "DELETE" && r.path === "/api/v1/agent/attachments/att-obj-canceled-a2")).toBe(true);
      });
      expect(requestsA.some((r) => r.method === "DELETE" && r.path === "/api/v1/agent/attachments/att-launch-a4")).toBe(true);

      // Server B STILL has 0 chips, 0 POSTs, 0 DELETEs, and 0 briefing error/spinner
      expect(getComposerDraft("obj-same", serverB).read().attachments).toEqual([]);
      expect(getGroupComposerDraft("obj-same", serverB).attachments.read().items).toEqual([]);
      expect(latestBriefingState).toEqual({ sending: 0, error: null });
      expect(requestsB).toEqual([]);

      // 4. Switch B -> A: Server A's drafts contain the completed chips with server IDs intact
      act(() => {
        unbindServer?.();
        unbindServer = bindActiveServerForTest(serverA);
        registry.select("srv-a");
        resetUnmigratedStoresForConnectionSwitch();
      });

      const objAttachmentsA = getComposerDraft("obj-same", serverA).read().attachments;
      expect(objAttachmentsA).toHaveLength(1);
      expect(objAttachmentsA[0]).toMatchObject({ id: "att-obj-a1", uploading: false, name: "obj.png" });
      expect(getComposerDraft("obj-same", serverA).read().attachmentNotice).toBeNull();

      const groupAttachmentsA = getGroupComposerDraft("obj-same", serverA).attachments.read();
      expect(groupAttachmentsA.items).toHaveLength(1);
      expect(groupAttachmentsA.items[0]).toMatchObject({ id: "att-group-a3", uploading: false, name: "group.png" });
      expect(groupAttachmentsA.notice).toBeNull();

      // Briefing POST went exclusively to Server A
      expect(requestsA.filter((r) => r.path.startsWith("/api/v1/objectives/attachment/add"))).toHaveLength(1);
      expect(requestsB).toEqual([]);
      expect(revokedUrls.length).toBeGreaterThanOrEqual(1);
    } finally {
      act(() => { root.unmount(); });
      container.remove();
      registry.disposeAll();
      layout.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("preserves group drafts, inbox, ledgers, and reveals across archive and clears them only on purge or closeObjective (M3)", async () => {
    const revokedUrls: string[] = [];
    const deletePaths: string[] = [];
    let urlSeq = 0;
    vi.stubGlobal("URL", {
      createObjectURL: () => `blob:m3-${++urlSeq}`,
      revokeObjectURL: (url: string) => { revokedUrls.push(url); },
    });
    const store = createMockServer(
      "srv-m3",
      (path, init) => {
        if (init?.method === "DELETE") deletePaths.push(path);
        return new Response(JSON.stringify({ id: "att-m3" }), { status: 200 });
      },
    );
    unbindServer = bindActiveServerForTest(store);
    const channelListeners = new Map<string, Set<(payload: unknown) => void>>();
    const consoleListeners = new Set<() => void>();
    let liveRecords: Array<{ readonly id: string }> = [{ id: "obj-dead" }, { id: "obj-live" }];
    const emitEvent = (channel: string, payload: unknown) => {
      for (const listener of [...(channelListeners.get(channel) ?? [])]) listener(payload);
    };
    const disposeInstall = installAgentExecution({
      api: { resync: () => Promise.resolve() } as never,
      consoleEvents: {
        subscribe: (channel: string, listener: (payload: unknown) => void) => {
          const set = channelListeners.get(channel) ?? new Set();
          set.add(listener);
          channelListeners.set(channel, set);
          return () => { set.delete(listener); };
        },
        onReconnect: () => () => undefined,
      } as never,
      consoleState: {
        getObjectiveRecords: () => liveRecords,
        getActiveObjectiveId: () => null,
        subscribe: (listener: () => void) => {
          consoleListeners.add(listener);
          return () => { consoleListeners.delete(listener); };
        },
      } as never,
      notifications: { emit: () => undefined, dismiss: () => undefined } as never,
      conversation: { isActive: () => false, subscribe: () => () => undefined } as never,
      objectiveRecords: { getObjectiveRecords: () => liveRecords, focus: () => undefined } as never,
      runtime: { setHydration: () => undefined, setRuntime: () => undefined, clearRuntime: () => undefined } as never,
    } as never);
    try {
      fillGroupComposerDraft("obj-dead", "unsent group text", store);
      fillGroupComposerDraft("obj-live", "keep me", store);
      const deadDraft = getGroupComposerDraft("obj-dead", store);
      deadDraft.attachments.add([new File(["img"], "dead.png", { type: "image/png" })]);
      await Promise.resolve();

      pushComposerInbox("obj-dead", { files: [new File(["img2"], "inbox.png", { type: "image/png" })] }, store);
      pushComposerInbox("obj-live", { files: [new File(["img3"], "live.png", { type: "image/png" })] }, store);

      setCommanderLedger("obj-dead", true, store);
      setCommanderLedger("obj-live", true, store);
      recordObjectiveReveal({ objectiveId: "obj-dead", reason: "done", at: 1 });
      recordObjectiveReveal({ objectiveId: "obj-live", reason: "active", at: 2 });

      // 1) Archive (objective:cluster-changed + leaving live records) must NOT discard group draft/inbox/ledger/reveal or issue DELETE.
      liveRecords = [{ id: "obj-live" }];
      emitEvent("objective:cluster-changed", { removedIds: ["obj-dead"] });
      for (const listener of [...consoleListeners]) listener();
      expect(readGroupComposerDraftText("obj-dead", store)).toBe("unsent group text");
      expect(isCommanderLedgerChosen("obj-dead", store)).toBe(true);
      expect(getObjectiveReveal("obj-dead")).toMatchObject({ objectiveId: "obj-dead" });
      expect(deletePaths).toEqual([]);
      expect(revokedUrls).toEqual([]);

      // 2) Permanent purge clears group draft (revoking blob URL locally with 0 remote DELETE), inbox, ledger, and reveal.
      emitEvent(OBJECTIVE_PURGED_EVENT, { objectiveId: "obj-dead" });
      expect(readGroupComposerDraftText("obj-dead", store)).toBe("");
      expect(readGroupComposerDraftText("obj-live", store)).toBe("keep me");
      expect(revokedUrls).toContain("blob:m3-1");
      expect(deletePaths).toEqual([]);
      expect(drainComposerInbox("obj-dead", store)).toEqual([]);
      expect(drainComposerInbox("obj-live", store)).toHaveLength(1);
      expect(isCommanderLedgerChosen("obj-dead", store)).toBe(false);
      expect(isCommanderLedgerChosen("obj-live", store)).toBe(true);
      expect(getObjectiveReveal("obj-dead")).toBeNull();
      expect(getObjectiveReveal("obj-live")).toMatchObject({ objectiveId: "obj-live" });

      // 3) Explicit per-objective cleanup helpers (used by closeObjective) also clear live entries.
      disposeGroupComposerDraft("obj-live", store);
      clearComposerInbox("obj-live", store);
      clearObjectiveReveal("obj-live");
      expect(readGroupComposerDraftText("obj-live", store)).toBe("");
      expect(getObjectiveReveal("obj-live")).toBeNull();
    } finally {
      disposeInstall();
      vi.unstubAllGlobals();
    }
  });

  it("removes discarded launch attachment IDs from ownedIds without losing active entries", async () => {
    let seq = 0;
    const store = createMockServer(
      "srv-m4",
      (path) => {
        if (path.includes("attachments")) return new Response(JSON.stringify({ id: `att-${++seq}` }), { status: 200 });
        return new Response(null, { status: 204 });
      },
    );
    unbindServer = bindActiveServerForTest(store);
    const file = new File(["x"], "x.png", { type: "image/png" });
    await agentExecution.uploadLaunchAttachment!(file);
    await agentExecution.uploadLaunchAttachment!(file);
    const owned = store.getRetained<Set<string>>("execution:launch-attachment-origins");
    expect(owned).toBeDefined();
    expect(owned!.size).toBe(2);
    expect(owned!.has("att-1")).toBe(true);
    expect(owned!.has("att-2")).toBe(true);

    await agentExecution.discardLaunchAttachment!("att-2");
    expect(owned!.has("att-2")).toBe(false);
    expect(owned!.has("att-1")).toBe(true);
    expect(owned!.size).toBe(1);
  });

  it("clears per-objective followups state on forgetObjectiveFollowups without affecting other objectives", () => {
    const store = createMockServer("srv-m9");
    unbindServer = bindActiveServerForTest(store);
    toggleFollowupSelection("obj-gone", "cand-1", true, 1, store);
    setFollowupOpen("obj-gone", true, store);
    requestFollowupFocus("obj-gone", store);

    toggleFollowupSelection("obj-keep", "cand-2", true, 2, store);
    setFollowupOpen("obj-keep", true, store);

    forgetObjectiveFollowups("obj-gone", store);
    expect(readSelection("obj-gone", store).size).toBe(0);
    expect(readSelectionRevs("obj-gone", store).size).toBe(0);
    expect(isFollowupOpen("obj-gone", store)).toBe(false);
    expect(takeFollowupFocus("obj-gone", store)).toBe(false);

    expect(readSelection("obj-keep", store).has("cand-2")).toBe(true);
    expect(isFollowupOpen("obj-keep", store)).toBe(true);
  });

  it("prunes and clears objective-marks (idleArrivalIds, details, activities, activityChangedAt) for removed objectives", () => {
    const store = createMockServer("srv-m13");
    unbindServer = bindActiveServerForTest(store);
    markIdleArrival("obj-dead", store);
    setObjectiveStatusDetail("obj-dead", "Running...", store);
    recordObjectiveActivityTransition("obj-dead", "running", 1000, store);

    markIdleArrival("obj-live", store);
    setObjectiveStatusDetail("obj-live", "Still working", store);
    recordObjectiveActivityTransition("obj-live", "running", 2000, store);

    pruneObjectiveMarks(new Set(["obj-live"]), store);
    expect(getIdleArrivalIds(store).has("obj-dead")).toBe(false);
    expect(getObjectiveStatusDetailSnapshot("obj-dead", store)).toEqual({ detail: null, activityChangedAt: null });
    expect(getIdleArrivalIds(store).has("obj-live")).toBe(true);
    expect(getObjectiveStatusDetailSnapshot("obj-live", store)).toEqual({ detail: "Still working", activityChangedAt: 2000 });

    clearObjectiveMarks("obj-live", store);
    expect(getIdleArrivalIds(store).has("obj-live")).toBe(false);
    expect(getObjectiveStatusDetailSnapshot("obj-live", store)).toEqual({ detail: null, activityChangedAt: null });
  });
});
