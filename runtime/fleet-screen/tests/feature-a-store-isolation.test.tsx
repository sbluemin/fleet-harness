// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { MODEL_ROSTER_PATH } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ClientSettingsCapability } from "../features/settings/shared/client-ports.js";
import type { ObjectiveRecord } from "../core/client/src/integration/types.js";

import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import {
  listRegisteredConnectionSwitchResets,
  resetUnmigratedStoresForConnectionSwitch,
} from "../core/client/src/runtime/store-classification.js";
import { bindTransitionalServer } from "../core/client/src/runtime/transitional/index.js";

// A-owned stores — importing registers every switch reset handler.
import { loadModelRoster, readModelRoster } from "../features/ai-gateway/client/model-roster-store.js";
import { drainComposerInbox, pushComposerInbox } from "../features/execution/client/agent/chat/composer-inbox.js";
import { demandGroupTimeline, resetGroupTimelineStore } from "../features/execution/client/agent/chat/group-timeline-store.js";
import { frameCommanderLedger, isCommanderLedgerChosen, setCommanderLedger } from "../features/execution/client/agent/chat/group/commander-ledger.js";
import { fillGroupComposerDraft } from "../features/execution/client/agent/chat/group/group-composer.js";
import { markLedgerSplitPane } from "../features/execution/client/agent/chat/group/ledger-split-panes.js";
import { getObjectiveReveal, recordObjectiveReveal } from "../features/execution/client/agent/experiments-api.js";
import { getAgentState, getSessionStep, hydrateSessions, selectSession } from "../features/execution/client/agent/store.js";
import { approvalOpen, openApprovalList } from "../features/execution/client/approval/store.js";
import {
  getDepartureIds,
  getIdleArrivalIds,
  getObjectiveStatusDetailSnapshot,
  markDeparture,
  markIdleArrival,
  setObjectiveStatusDetail,
} from "../features/execution/client/objective-marks.js";
import {
  getComposerDraft,
  readTerminalViewPosition,
  saveTerminalViewPosition,
} from "../features/execution/client/objective-view-state.js";
import {
  getStandaloneCliState,
  toggleStandaloneCli,
} from "../features/execution/client/standalone-cli/store.js";
import {
  isFollowupOpen,
  readSelection,
  requestFollowupFocus,
  setFollowupOpen,
  takeFollowupFocus,
  toggleFollowupSelection,
} from "../features/objectives/client/followups.js";
import {
  findAnyObjective,
  patchOwnerView,
  readOwnerView,
  revealObjective,
  takeReveal,
  upsertObjectiveLocally,
} from "../features/objectives/client/objectives-state.js";
import { openResultWindow } from "../features/objectives/client/result-window.js";
import "../features/objectives/client/shared-folder-count.js";
import { getLoginStates, startLogin } from "../features/quota/client/provider-login.js";
import { getQuotaSummarySnapshot, publishQuotaSummary } from "../features/quota/client/summary-store.js";
import { connectQuotaToolbarSetting, getQuotaToolbarSetting } from "../features/quota/client/toolbar-setting.js";
import { refreshAvatarBook, resolveMongleLook } from "../features/workspace/client/avatar-events.js";
import {
  getCommandBoardState,
  toggleCommandBoardCommodoreFilter,
} from "../features/workspace/client/command-board/command-board-store.js";
import { readFolds, setFold } from "../features/workspace/client/commander-tab/commander-folds.js";
import { readSort, setSort } from "../features/workspace/client/commander-tab/commander-sort.js";
import "../features/workspace/client/conversation/context-rail/mobile.js";
import { setContextFlyout, toggleContextDetail } from "../features/workspace/client/conversation/context-rail/store.js";
import {
  getConversationStandIn,
  getConversationSubject,
  publishConversationClusters,
  publishConversationStandIn,
  publishConversationSubject,
  setConversationBodyRenderer,
} from "../features/workspace/client/conversation/conversation-slots.js";
import {
  clearConversationStage,
  getConversationSurface,
  isConversationStageEmpty,
  openConversationSurface,
} from "../features/workspace/client/conversation/conversation-surface-store.js";
import {
  getWorkbenchKey,
  setWorkbenchConversation,
} from "../features/workspace/client/conversation/workbench/workbench-store.js";
import { ensureCommanderExpanded, setCommanderKeepExpanded, readCommanderKeepExpanded } from "../features/workspace/client/sidebar/commander-expansion.js";
import "../features/workspace/client/sidebar/group-collapse-store.js";
import {
  getSideBarState,
  setSideBarWidth,
  trackObjectiveActivityTransitions,
} from "../features/workspace/client/sidebar/objective-records-side-bar-store.js";
import "../features/workspace/client/sidebar/remote-sidebar-store.js";
import "../features/workspace/client/sidebar/unified-sidebar.js";
import { openTheaterInbox, readTheaterInbox } from "../features/workspace/client/theater-inbox/store.js";

const EXPECTED_FEATURE_A_RESET_KEYS = [
  "ai-gateway:model-roster",
  "execution:agent",
  "execution:approvals",
  "execution:commander-ledger",
  "execution:composer-inbox",
  "execution:group-drafts",
  "execution:group-timeline",
  "execution:ledger-split-panes",
  "execution:marks",
  "execution:objective-reveals",
  "execution:standalone-cli",
  "execution:view-state",
  "objectives:followups",
  "objectives:result-window",
  "objectives:shared-folder-count",
  "objectives:state",
  "quota:provider-login",
  "quota:summary",
  "quota:toolbar-setting",
  "workspace:avatar-book",
  "workspace:command-board",
  "workspace:commander-expansion",
  "workspace:commander-folds",
  "workspace:commander-sort",
  "workspace:context-rail",
  "workspace:conversation-slots",
  "workspace:conversation-surface",
  "workspace:group-collapse",
  "workspace:mobile-context-rail",
  "workspace:remote-sidebar",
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

  it("registers connection-switch resets for every A-owned Category (다) store", () => {
    const registered = new Set(listRegisteredConnectionSwitchResets());
    for (const key of EXPECTED_FEATURE_A_RESET_KEYS) {
      expect(registered.has(key), `missing reset registration: ${key}`).toBe(true);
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
      if (path === "/api/v1/standalone-cli/state") {
        return new Response(JSON.stringify({ slots: { claude: { live: true, installed: true, commodoreId: "c-a", theaterId: "t-a" } } }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    const serverB = createMockServer("srv-b");

    unbindServer = bindTransitionalServer(serverA);

    // 1. Populate execution stores on Server A
    const draftA = getComposerDraft("obj-shared");
    draftA.setText("ALPHA_UNSENT_DRAFT");
    saveTerminalViewPosition("obj-shared", { following: false, bottomDistance: 240 });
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
    const unmarkSplit = markLedgerSplitPane("obj-shared", { kind: "member", name: "Alpha", objectiveId: "obj-shared" });
    recordObjectiveReveal({ objectiveId: "obj-shared", reason: "alpha-signal", at: 100 });
    demandGroupTimeline("obj-shared");
    await toggleStandaloneCli({ commodoreId: "c-a", theaterId: "t-a" });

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
    openResultWindow("obj-shared", "res-a");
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
    setFold("done", true);
    setSort({ key: "name", direction: "asc", answerFirst: false, grouped: true });
    setCommanderKeepExpanded(true);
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
    unbindServer = bindTransitionalServer(serverB);
    resetUnmigratedStoresForConnectionSwitch();

    // Late in-flight Server A model-roster response resolves AFTER switch -> must NOT leak into Server B!
    resolveAlphaRoster(new Response(JSON.stringify({ roster: [{ id: "alpha-group", label: "Alpha", rows: [] }] }), { status: 200 }));
    await rosterPromise;
    expect(readModelRoster("launch")).toBeNull();

    // Execution stores are clean on Server B
    expect(getComposerDraft("obj-shared").read().text).toBe("");
    expect(readTerminalViewPosition("obj-shared")).toBeUndefined();
    expect(drainComposerInbox("obj-shared")).toEqual([]);
    expect(getAgentState().sessions).toEqual({});
    expect(getAgentState().activeTerminalSessionId).toBeNull();
    expect(getSessionStep("sess-alpha")).toBeUndefined();
    expect(approvalOpen()).toBe(false);
    expect(getDepartureIds().size).toBe(0);
    expect(getIdleArrivalIds().size).toBe(0);
    expect(getObjectiveStatusDetailSnapshot("obj-shared")).toEqual({ detail: null, activityChangedAt: null });
    expect(isCommanderLedgerChosen("obj-shared")).toBe(false);
    expect(getObjectiveReveal("obj-shared")).toBeNull();
    expect(getStandaloneCliState().paletteOpen).toBe(false);
    expect(getStandaloneCliState().activeCli).toBeNull();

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
    expect(readFolds()).toEqual({ fresh: false, done: false, settled: false });
    expect(readSort().key).toBe("activity");
    expect(readCommanderKeepExpanded()).toBe(false);
    expect(readTheaterInbox()).toBeNull();
    expect(getSideBarState().width).toBe(widthBeforeSwitch);

    // Clean up local test handles
    unframeLedger();
    unmarkSplit();
    disconnectToolbarSetting();
    disposeBodyRenderer();
    resetGroupTimelineStore();
  });
});
