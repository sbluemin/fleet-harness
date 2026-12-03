// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MODEL_ROSTER_CHANGED_CHANNEL, MODEL_ROSTER_PATH } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import { APPROVAL_CHANNEL, APPROVAL_LIST_ROUTE } from "@fleet-console/protocol/foundation/approval/contract";
import { AVATARS_API_PATH, commodoreAvatarKey, objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { CONVERSATION_WORKBENCH_API_PATH } from "@fleet-console/protocol/features/workspace/shared/conversation-workbench";

import type { MountScreen } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { getState, setState } from "../core/client/src/integration/store.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../core/client/src/runtime/store-classification.js";
import { getModelAuthStoreState } from "../features/ai-gateway/client/model-auth.js";
import { readModelRoster } from "../features/ai-gateway/client/model-roster-store.js";
import { openAiGatewaySettings } from "../features/ai-gateway/client/roster-fallback.js";
import { getAgentState } from "../features/execution/client/agent/store.js";
import { approvalItems } from "../features/execution/client/approval/store.js";
import { getStandaloneCliState, toggleStandaloneCli } from "../features/execution/client/standalone-cli/store.js";
import {
  ensureFinishedObjectives,
  finishedObjectives,
  readAllObjectives,
  readBoard,
} from "../features/objectives/client/objectives-state.js";
import { getQuotaSummarySnapshot } from "../features/quota/client/summary-store.js";
import { getQuotaToolbarSetting } from "../features/quota/client/toolbar-setting.js";
import { readFolds } from "../features/workspace/client/commander-tab/commander-folds.js";
import { readSort } from "../features/workspace/client/commander-tab/commander-sort.js";
import { setContextRailEnabled } from "../features/workspace/client/conversation/context-rail/store.js";
import { getWorkbenchKey, isWorkbenchEntryShown } from "../features/workspace/client/conversation/workbench/workbench-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALPHA_COMMODORE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALPHA_THEATER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ALPHA_OBJECTIVE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ALPHA_OBJECTIVE_DEL_ID = "c1111111-1111-4111-8111-111111111111";
const ALPHA_OBJECTIVE_NEW_ID = "c2222222-2222-4222-8222-222222222222";
const ALPHA_FINISHED_1_ID = "c3333333-3333-4333-8333-333333333333";
const ALPHA_FINISHED_2_ID = "c4444444-4444-4444-8444-444444444444";
const ALPHA_GROUP_ID = "g1111111-1111-4111-8111-111111111111";

const BETA_COMMODORE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BETA_THEATER_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BETA_OBJECTIVE_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

interface MutableObjectiveSeed {
  id: string;
  title: string;
}

interface MutableGroupSeed {
  id: string;
  name: string;
  color: string;
  order: number;
}

interface MutableApprovalSeed {
  id: string;
  type: string;
  createdAt: number;
  payload: Record<string, unknown>;
}

interface MutableSessionSeed {
  sessionId: string;
  cwdLabel: string;
  live: boolean;
}

interface MutableServerState {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly theaterId: string;
  objectives: MutableObjectiveSeed[];
  finishedObjectives: MutableObjectiveSeed[];
  groups: MutableGroupSeed[];
  records: MutableObjectiveSeed[];
  modelRosterLabel: string;
  modelAuthSignedIn: boolean;
  approvals: MutableApprovalSeed[];
  quotaToolbarProviders: string[];
  quotaProviderOrder: string[];
  quotaClaudeUsedPercent: number;
  avatarBase: number;
  avatarTone: "teal" | "plum" | "cerulean" | "amber";
  sessions: MutableSessionSeed[];
  agentCliAvailable: boolean;
  chatHistoryTexts: Record<string, string[]>;
  standaloneCliLive: boolean;
  standaloneCliPlacement: { commodoreId: string; theaterId: string } | null;
  commanderSortKey: "activity" | "name";
  commanderFoldDone: boolean;
  workbenchEntryId: string | null;
}

function makeObjectiveBoardItem(state: MutableServerState, seed: MutableObjectiveSeed) {
  return {
    id: seed.id,
    commodoreId: state.commodoreId,
    theaterId: state.theaterId,
    groupId: null,
    title: seed.title,
    note: `Note for ${seed.title}`,
    recorded: true,
    attachments: [],
    results: [],
    planning: false,
    criteriaOpen: false,
    archived: false,
    hasSession: true,
    removed: null,
    done: null,
    commenced: true,
    stoppedAt: null,
    dueDate: null,
    today: false,
    addedBy: null,
    requestSource: null,
    awaitingReview: false,
    awaitingHandoff: false,
    handoff: null,
    extensions: [],
    extensionActive: false,
    commander: { started: true, sessionName: `cmd-${state.id}-${seed.id}` },
    members: [],
    criteria: [],
    criteriaProposals: [],
    missions: [],
    decisions: [],
    consultations: [],
    personHolds: [],
    followups: [],
    followupBatches: [],
    followupHistory: null,
    origin: null,
    merged: [],
    createdAt: 1,
    boardUpdatedAt: 1,
  };
}

function makeRosterPayload(label: string) {
  return {
    roster: [
      {
        id: "claude",
        label: "Claude",
        rows: [
          {
            id: `model-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
            label,
            launch: { model: "sonnet[1m]" },
            chips: [{ id: "high", label: "High", launch: { effort: "high" } }],
            effortAxis: ["high"],
          },
        ],
      },
    ],
  };
}

function makeQuotaSummaryPayload(claudeUsedPercent: number) {
  const emptyProvider = { status: "not_connected" as const };
  return {
    providers: {
      anthropic: emptyProvider,
      claude: {
        status: "ok" as const,
        plan: "Max",
        windows: [
          {
            id: "session" as const,
            usedPercent: claudeUsedPercent,
            resetsAt: Date.now() + 3_600_000,
          },
        ],
        fetchedAt: Date.now(),
      },
      codex: emptyProvider,
      gemini: emptyProvider,
      "muse-code": emptyProvider,
      opencode: emptyProvider,
      xai: emptyProvider,
    },
  };
}

function makeMutableFakeServer(
  initial: MutableServerState,
  options: { readonly autoOpenOnReopen?: boolean; readonly rejectWhileConnecting?: boolean } = {},
): {
  readonly state: MutableServerState;
  readonly connection: FakeServerConnection;
  readonly requests: Array<{ readonly method: string; readonly path: string }>;
} {
  const state = initial;
  const requests: Array<{ readonly method: string; readonly path: string }> = [];

  const connection = createFakeServerConnection({
    id: state.id,
    kind: state.kind,
    label: state.label,
    status: "open",
    autoOpenOnReopen: options.autoOpenOnReopen,
    onRequest: (reqPath, init) => {
      if (options.rejectWhileConnecting && connection.status.get() !== "open") {
        return new Response(JSON.stringify({ error: "connecting" }), { status: 503 });
      }
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? init.body : "";
      requests.push({ method, path: reqPath });

      if (reqPath === "/api/v1/settings/global") {
        return new Response(JSON.stringify({
          consolePortMode: "dynamic",
          consoleStaticPort: null,
          seenFeatureTours: ["commissioning", "taskforce"],
          theme: "dark",
          language: "en",
          commanderSort: {
            key: state.commanderSortKey,
            direction: state.commanderSortKey === "name" ? "asc" : "desc",
            answerFirst: true,
            grouped: false,
          },
          commanderFolds: {
            fresh: false,
            done: state.commanderFoldDone,
            settled: false,
          },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/settings/quota") {
        return new Response(JSON.stringify({
          value: {
            toolbarProviders: state.quotaToolbarProviders,
            providerOrder: state.quotaProviderOrder,
          },
        }), { status: 200 });
      }
      if (reqPath.startsWith("/api/v1/quota/summary")) {
        return new Response(JSON.stringify(makeQuotaSummaryPayload(state.quotaClaudeUsedPercent)), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/list") {
        return new Response(JSON.stringify({
          commodores: [{
            commodoreId: state.commodoreId,
            alias: state.commodoreName,
            theaters: [{
              theaterId: state.theaterId,
              name: `${state.commodoreName} Theater`,
              status: "available",
              path: `/tmp/${state.id}/${state.theaterId}`,
            }],
            run: { phase: "idle", totals: { actions: 0 } },
            openAskCount: 0,
          }],
          order: [state.commodoreId],
          layout: { sections: [], unsectioned: [state.commodoreId] },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/state") {
        return new Response(JSON.stringify({
          commodoreId: state.commodoreId,
          theaterIds: [state.theaterId],
          enabled: true,
          active: true,
          boardReady: true,
          defaults: { backend: "claude", model: null, effort: null },
          run: { phase: "idle", totals: { actions: 0 } },
          asks: { open: 0, objectives: {} },
          state: {
            alias: state.commodoreName,
            asks: [],
            theaters: [{
              theaterId: state.theaterId,
              name: `${state.commodoreName} Theater`,
              status: "available",
              path: `/tmp/${state.id}/${state.theaterId}`,
            }],
            routines: [],
          },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/cli-status") {
        return new Response(JSON.stringify({ status: "ready" }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/marketplaces/list" || reqPath === "/api/v1/commodore/plugins/global/list") {
        return new Response(JSON.stringify({ plugins: [], marketplaces: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/transcript") {
        return new Response(JSON.stringify({ entries: [], hasMore: false, clearedThrough: 0 }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/state") {
        let parsed: { commodoreId?: string; theaterId?: string } = {};
        try { parsed = JSON.parse(body) as { commodoreId?: string; theaterId?: string }; } catch { /* ignore */ }
        const matched = (parsed.commodoreId === undefined && parsed.theaterId === undefined)
          || parsed.commodoreId === state.commodoreId
          || parsed.theaterId === state.theaterId;
        return new Response(JSON.stringify({
          objectives: matched ? state.objectives.map((seed) => makeObjectiveBoardItem(state, seed)) : [],
          groups: matched ? state.groups.map((group) => ({ ...group, commodoreId: state.commodoreId })) : [],
          launch: { available: true },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/objective/get") {
        let objectiveId = "";
        try { objectiveId = (JSON.parse(body) as { objectiveId?: string }).objectiveId ?? ""; } catch { /* ignore */ }
        const found = state.objectives.find((item) => item.id === objectiveId);
        if (!found) return new Response(JSON.stringify({ error: "unknown_objective" }), { status: 404 });
        return new Response(JSON.stringify({ objective: makeObjectiveBoardItem(state, found) }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/finished") {
        return new Response(JSON.stringify({
          objectives: state.finishedObjectives.map((seed) => ({
            ...makeObjectiveBoardItem(state, seed),
            archived: true,
            done: { at: 100, summary: `Done ${seed.title}` },
          })),
        }), { status: 200 });
      }
      if (reqPath === CONVERSATION_WORKBENCH_API_PATH) {
        const key = `session:commodore:commodore:${state.commodoreId}`;
        const layouts = state.workbenchEntryId
          ? {
            [key]: {
              updatedAt: 100,
              layout: {
                columns: [{
                  tiles: [{ id: `tile-${state.workbenchEntryId}`, kind: "entry", entryId: state.workbenchEntryId }],
                  weights: [1],
                }],
                columnWeights: [1],
                below: { tiles: [], weights: [] },
                splitRatio: 0.4,
                belowRatio: null,
                expandedTileId: null,
              },
            },
          }
          : {};
        return new Response(JSON.stringify({ version: 1, layouts }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records/groups") {
        return new Response(JSON.stringify({
          groups: state.groups.map((group) => ({
            ...group,
            commodoreId: state.commodoreId,
            theaterId: state.theaterId,
            createdAt: 1,
          })),
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records/archive") {
        return new Response(JSON.stringify({ entries: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records") {
        return new Response(JSON.stringify({
          objectiveRecords: state.records.map((record) => ({
            id: record.id,
            commodoreId: state.commodoreId,
            theaterId: state.theaterId,
            type: "agent",
            title: record.title,
            ts: { createdAt: 1, updatedAt: 1 },
          })),
        }), { status: 200 });
      }
      if (reqPath.startsWith("/api/v1/objectives/records/") && reqPath.endsWith("/describe")) {
        return new Response(JSON.stringify(null), { status: 200 });
      }
      if (reqPath.startsWith(`${MODEL_ROSTER_PATH}?`)) {
        return new Response(JSON.stringify(makeRosterPayload(state.modelRosterLabel)), { status: 200 });
      }
      if (reqPath === "/api/v1/model-auth/state") {
        return new Response(JSON.stringify({
          providers: [{
            provider: "anthropic",
            displayName: "Anthropic",
            signedIn: state.modelAuthSignedIn,
          }],
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/system-prompt/state") {
        return new Response(JSON.stringify({
          aiGatewayCatalog: { providers: [] },
          aiGateway: { models: [] },
        }), { status: 200 });
      }
      if (reqPath === `/api/v1/${APPROVAL_LIST_ROUTE}`) {
        return new Response(JSON.stringify({
          requests: state.approvals.map((item) => ({
            id: item.id,
            type: item.type,
            status: "pending",
            createdAt: item.createdAt,
            payload: item.payload,
          })),
        }), { status: 200 });
      }
      if (reqPath === AVATARS_API_PATH) {
        const commKey = commodoreAvatarKey(state.commodoreId);
        const objAvatars = Object.fromEntries(
          state.records.map((rec) => [
            objectiveRecordAvatarKey(rec.id),
            { base: state.avatarBase, tone: state.avatarTone, origin: state.avatarBase },
          ]),
        );
        return new Response(JSON.stringify({
          avatars: {
            [commKey]: {
              base: state.avatarBase,
              tone: state.avatarTone,
              origin: state.avatarBase,
            },
            ...objAvatars,
          },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/state") {
        return new Response(JSON.stringify({
          agentClis: [{
            id: "claude",
            label: "Claude Code",
            available: state.agentCliAvailable,
            signedIn: true,
          }],
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/sessions") {
        return new Response(JSON.stringify({
          sessions: state.sessions.map((session) => ({
            sessionId: session.sessionId,
            terminalSessionId: `term-${state.id}-${session.sessionId}`,
            cwdLabel: session.cwdLabel,
            status: session.live ? "live" : "dormant",
            turnState: "ended",
            chatActive: session.live,
            createdAt: 1,
            theaterId: state.theaterId,
            generation: `gen-${state.id}-${session.sessionId}`,
          })),
        }), { status: 200 });
      }
      const historyMatch = /^\/api\/v1\/agent\/sessions\/([^/]+)\/chat-history$/.exec(reqPath);
      if (historyMatch) {
        const objectiveId = decodeURIComponent(historyMatch[1]!);
        const texts = state.chatHistoryTexts[objectiveId] ?? [];
        return new Response(JSON.stringify({
          entries: texts.map((text, index) => ({
            seq: index + 1,
            at: index + 1,
            event: { kind: "dispatch", text },
          })),
          truncated: false,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/standalone-cli/state") {
        return new Response(JSON.stringify({
          slots: {
            claude: {
              installed: true,
              live: state.standaloneCliLive,
              ...(state.standaloneCliPlacement
                ? {
                  commodoreId: state.standaloneCliPlacement.commodoreId,
                  theaterId: state.standaloneCliPlacement.theaterId,
                }
                : {}),
              generation: 1,
            },
          },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/status") {
        return new Response(JSON.stringify({
          name: state.label,
          workspaces: 1,
          version: "1.324.0",
          channel: "local",
          updateAvailable: false,
          port: 3000,
          portMode: "dynamic",
          requestedPort: null,
          effectivePort: 3000,
          portHonored: true,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/updates/progress") {
        return new Response(JSON.stringify({ state: "idle" }), { status: 200 });
      }
      if (reqPath === "/api/v1/updates/release-notes") {
        return new Response(JSON.stringify({ notes: [], sourceRef: "main", fetchedAt: 1, stale: false }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });

  return { state, connection, requests };
}

function createDefaultAlphaState(overrides: Partial<MutableServerState> = {}): MutableServerState {
  return {
    id: "srv-a",
    kind: "home",
    label: "Alpha Server",
    commodoreId: ALPHA_COMMODORE_ID,
    commodoreName: "Alpha Commodore",
    theaterId: ALPHA_THEATER_ID,
    objectives: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
    finishedObjectives: [{ id: ALPHA_FINISHED_1_ID, title: "Alpha Finished v1" }],
    groups: [{ id: ALPHA_GROUP_ID, name: "Alpha Group v1", color: "teal", order: 0 }],
    records: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
    modelRosterLabel: "Alpha Model v1",
    modelAuthSignedIn: false,
    approvals: [{ id: "appr-a1", type: "commodore.intel", createdAt: 100, payload: { summary: "v1" } }],
    quotaToolbarProviders: ["claude"],
    quotaProviderOrder: ["claude", "codex"],
    quotaClaudeUsedPercent: 15,
    avatarBase: 3,
    avatarTone: "teal",
    sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "alpha-repo-v1", live: true }],
    agentCliAvailable: false,
    chatHistoryTexts: { [ALPHA_OBJECTIVE_ID]: ["Alpha timeline v1"] },
    standaloneCliLive: false,
    standaloneCliPlacement: null,
    commanderSortKey: "activity",
    commanderFoldDone: false,
    workbenchEntryId: "alpha-tool-v1",
    ...overrides,
  };
}

function createDefaultBetaState(overrides: Partial<MutableServerState> = {}): MutableServerState {
  return {
    id: "srv-b",
    kind: "remote",
    label: "Beta Server",
    commodoreId: BETA_COMMODORE_ID,
    commodoreName: "Beta Commodore",
    theaterId: BETA_THEATER_ID,
    objectives: [{ id: BETA_OBJECTIVE_ID, title: "Beta Objective v1" }],
    finishedObjectives: [],
    groups: [],
    records: [{ id: BETA_OBJECTIVE_ID, title: "Beta Objective v1" }],
    modelRosterLabel: "Beta Model v1",
    modelAuthSignedIn: false,
    approvals: [],
    quotaToolbarProviders: ["codex"],
    quotaProviderOrder: ["codex", "claude"],
    quotaClaudeUsedPercent: 40,
    avatarBase: 6,
    avatarTone: "amber",
    sessions: [{ sessionId: BETA_OBJECTIVE_ID, cwdLabel: "beta-repo-v1", live: true }],
    agentCliAvailable: true,
    chatHistoryTexts: { [BETA_OBJECTIVE_ID]: ["Beta timeline v1"] },
    standaloneCliLive: false,
    standaloneCliPlacement: null,
    commanderSortKey: "activity",
    commanderFoldDone: false,
    workbenchEntryId: "beta-tool-v1",
    ...overrides,
  };
}

function stubJsdomEnv() {
  const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
  const prevRangeRect = Range.prototype.getBoundingClientRect;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;
  const prevGetContext = HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
  Range.prototype.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}),
  });
  HTMLCanvasElement.prototype.getContext = (function (this: HTMLCanvasElement, contextId: string) {
    if (contextId !== "2d" || (this.isConnected && !this.closest(".standalone-cli-layer, .xterm"))) return null;
    return {
      measureText: (text: string) => ({ width: Math.max(8, text.length * 8), actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }),
      fillRect() {}, clearRect() {}, fillText() {}, strokeRect() {},
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      save() {}, restore() {}, scale() {}, translate() {}, setTransform() {}, drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData() {}, createImageData: () => ({ data: new Uint8ClampedArray(4) }),
      font: "", fillStyle: "", strokeStyle: "", textBaseline: "alphabetic", globalAlpha: 1,
      canvas: { width: 800, height: 600 },
    };
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  URL.createObjectURL = () => "blob:http://localhost/fake-attachment";
  URL.revokeObjectURL = () => {};
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("EventSource", class {
    readyState = 1;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    addEventListener() {} removeEventListener() {} close() {}
  });
  return () => {
    if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
    else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
    Range.prototype.getBoundingClientRect = prevRangeRect;
    HTMLCanvasElement.prototype.getContext = prevGetContext;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  };
}

async function flushUi(ms = 400): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function clickServerChip(root: HTMLElement, label: string): void {
  const section = [...root.querySelectorAll<HTMLElement>("[data-server-section]")]
    .find((candidate) => candidate.querySelector(".side-console-name b")?.textContent?.trim() === label);
  const btn = section?.querySelector<HTMLButtonElement>("[data-server-switch]")
    ?? section?.querySelector<HTMLButtonElement>("[data-server-head]")
    ?? [...root.querySelectorAll<HTMLButtonElement>(".screen-status-switch-btn")]
      .find((candidate) => candidate.textContent?.includes(label));
  expect(btn, `Server switcher entry "${label}" should be present`).not.toBeNull();
  expect(btn, `Server switcher entry "${label}" should be present`).not.toBeUndefined();
  act(() => { btn!.click(); });
}

describe("feature-a switch freshness across inactive server mutations", () => {
  let root: HTMLDivElement;
  let activeHandle: ReturnType<MountScreen> | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    activeHandle = null;
    window.history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    restoreDom = stubJsdomEnv();
  });

  afterEach(() => {
    if (activeHandle) {
      const handle = activeHandle;
      activeHandle = null;
      act(() => { handle.unmount(); });
    }
    root.remove();
    restoreDom?.();
    restoreDom = null;
    resetUnmigratedStoresForConnectionSwitch();
    resetRegisteredServerBootHooksForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setState({
      bootstrapped: false,
      objectiveRecords: [],
      objectiveRecordsHydrated: false,
      connection: "connecting",
      connectionLostAt: null,
    });
  });

  async function mountTwoServers(
    alphaOverrides: Partial<MutableServerState> = {},
    betaOverrides: Partial<MutableServerState> = {},
    storageExtra: Readonly<Record<string, string>> = {},
    alphaServerOptions: { readonly autoOpenOnReopen?: boolean; readonly rejectWhileConnecting?: boolean } = {},
  ) {
    const serverA = makeMutableFakeServer(createDefaultAlphaState(alphaOverrides), alphaServerOptions);
    const serverB = makeMutableFakeServer(createDefaultBetaState(betaOverrides));
    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      withManage: true,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en", ...storageExtra },
    });
    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(500);
    const shell = root.querySelector(".console-shell");
    expect(shell).not.toBeNull();
    return { serverA, serverB, bundle, shell };
  }

  it("switch freshness — objectives:state refreshes objective board, list, and groups mutated while inactive", async () => {
    const { serverA, shell } = await mountTwoServers();
    expect(readBoard(ALPHA_COMMODORE_ID).objectives.map((o) => o.title)).toEqual(["Alpha Objective v1"]);
    expect(readBoard(ALPHA_COMMODORE_ID).groups.map((g) => g.name)).toEqual(["Alpha Group v1"]);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A while inactive (both HTTP snapshot and live SSE broadcasts)
    const renamed = { id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v2" };
    const created = { id: ALPHA_OBJECTIVE_NEW_ID, title: "Alpha Created While Inactive" };
    serverA.state.objectives = [renamed, created];
    serverA.state.records = [renamed];
    serverA.state.groups = [{ id: ALPHA_GROUP_ID, name: "Alpha Group v2", color: "crimson", order: 0 }];
    const streamA = serverA.connection.openStreams.get("/api/v1/objectives/events");
    expect(streamA).toBeDefined();
    act(() => {
      streamA!.emit("objective:changed", JSON.stringify({
        objectiveRecord: {
          id: renamed.id,
          commodoreId: ALPHA_COMMODORE_ID,
          theaterId: ALPHA_THEATER_ID,
          type: "agent",
          title: renamed.title,
          ts: { createdAt: 1, updatedAt: 2 },
        },
      }));
      streamA!.emit("objectives:objective", JSON.stringify({
        op: "upsert",
        objectiveId: created.id,
        commodoreId: ALPHA_COMMODORE_ID,
        objective: makeObjectiveBoardItem(serverA.state, created),
      }));
      streamA!.emit("group:changed", JSON.stringify({
        group: { id: ALPHA_GROUP_ID, name: "Alpha Group v2", color: "crimson", order: 0, commodoreId: ALPHA_COMMODORE_ID },
      }));
    });

    // Switch B -> A without remounting App
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    expect(readBoard(ALPHA_COMMODORE_ID).objectives.map((o) => o.title)).toEqual([
      "Alpha Objective v2",
      "Alpha Created While Inactive",
    ]);
    expect(readBoard(ALPHA_COMMODORE_ID).groups.map((g) => g.name)).toEqual(["Alpha Group v2"]);
    expect(readAllObjectives().map((o) => o.title)).toEqual([
      "Alpha Objective v2",
      "Alpha Created While Inactive",
    ]);
  });

  it("switch freshness — sidebar objective-records stays fresh and does not revert to stale boot snapshot after switch", async () => {
    const { serverA, shell } = await mountTwoServers({
      records: [
        { id: ALPHA_OBJECTIVE_ID, title: "Alpha Record v1" },
        { id: ALPHA_OBJECTIVE_DEL_ID, title: "Alpha Record Deleted Inactive" },
      ],
      objectives: [
        { id: ALPHA_OBJECTIVE_ID, title: "Alpha Record v1" },
        { id: ALPHA_OBJECTIVE_DEL_ID, title: "Alpha Record Deleted Inactive" },
      ],
    });
    expect(getState().objectiveRecords.map((r) => r.title)).toEqual([
      "Alpha Record v1",
      "Alpha Record Deleted Inactive",
    ]);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A while inactive: rename rec1, delete recDel, create recNew
    serverA.state.records = [
      { id: ALPHA_OBJECTIVE_ID, title: "Alpha Record v2" },
      { id: ALPHA_OBJECTIVE_NEW_ID, title: "Alpha Record Created Inactive" },
    ];
    serverA.state.objectives = [
      { id: ALPHA_OBJECTIVE_ID, title: "Alpha Record v2" },
      { id: ALPHA_OBJECTIVE_NEW_ID, title: "Alpha Record Created Inactive" },
    ];
    const streamA = serverA.connection.openStreams.get("/api/v1/objectives/events");
    expect(streamA).toBeDefined();
    act(() => {
      streamA!.emit("objective:changed", JSON.stringify({
        objectiveRecord: {
          id: ALPHA_OBJECTIVE_ID,
          commodoreId: ALPHA_COMMODORE_ID,
          theaterId: ALPHA_THEATER_ID,
          type: "agent",
          title: "Alpha Record v2",
          ts: { createdAt: 1, updatedAt: 2 },
        },
      }));
      streamA!.emit("objective:changed", JSON.stringify({
        objectiveRecord: {
          id: ALPHA_OBJECTIVE_NEW_ID,
          commodoreId: ALPHA_COMMODORE_ID,
          theaterId: ALPHA_THEATER_ID,
          type: "agent",
          title: "Alpha Record Created Inactive",
          ts: { createdAt: 2, updatedAt: 2 },
        },
      }));
      streamA!.emit("objective:removed", JSON.stringify({ objectiveId: ALPHA_OBJECTIVE_DEL_ID }));
    });

    // Switch B -> A
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    expect(getState().objectiveRecords.map((r) => r.title)).toEqual([
      "Alpha Record v2",
      "Alpha Record Created Inactive",
    ]);
    const sidebarText = root.querySelector(".objective-records-side-bar")?.textContent ?? "";
    expect(sidebarText).toContain("Alpha Record v2");
    expect(sidebarText).toContain("Alpha Record Created Inactive");
    expect(sidebarText).not.toContain("Alpha Record Deleted Inactive");
  });

  it("switch freshness — ai-gateway:model-roster reloads latest roster for a non-unmounting consumer across switch", async () => {
    // Same commodoreId + objectiveId on both servers; prime Beta once so both servers are hydrated and
    // GroupComposer / LaunchControl (useModelRoster("launch")) stays mounted without unmounting on A <-> B.
    const { serverA, shell } = await mountTwoServers(
      {
        commodoreId: ALPHA_COMMODORE_ID,
        theaterId: ALPHA_THEATER_ID,
        objectives: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
        records: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
        sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "alpha-repo-v1", live: true }],
      },
      {
        commodoreId: ALPHA_COMMODORE_ID,
        theaterId: ALPHA_THEATER_ID,
        objectives: [{ id: ALPHA_OBJECTIVE_ID, title: "Beta Objective v1" }],
        records: [{ id: ALPHA_OBJECTIVE_ID, title: "Beta Objective v1" }],
        sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "beta-repo-v1", live: true }],
      },
    );
    // Warm up Beta so both server buckets are hydrated before testing a non-unmounting switch
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    clickServerChip(root, "Alpha Server");
    await flushUi(500);

    const composerBefore = root.querySelector(".group-composer");
    expect(composerBefore).not.toBeNull();
    // On A with both servers hydrated, switching A -> B keeps GroupComposer & LaunchControl mounted
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(root.querySelector(".group-composer")).toBe(composerBefore);

    // Mutate Server A model roster while inactive and emit SSE broadcast
    serverA.state.modelRosterLabel = "Alpha Model v2";
    act(() => {
      serverA.connection.openStreams.get("/api/v1/objectives/events")?.emit(MODEL_ROSTER_CHANGED_CHANNEL, "{}");
    });

    // Switch B -> A while LaunchControl remains mounted without remounting
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(root.querySelector(".group-composer")).toBe(composerBefore);

    expect(readModelRoster("launch")?.[0]?.rows[0]?.label).toBe("Alpha Model v2");
  });

  it("switch freshness — execution:approvals refreshes pending approval list mutated while inactive", async () => {
    const { serverA, shell } = await mountTwoServers();
    expect(approvalItems().map((item) => item.id)).toEqual(["appr-a1"]);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(approvalItems()).toEqual([]);

    // Mutate Server A approvals while inactive (resolve appr-a1, add appr-a2 + emit SSE)
    serverA.state.approvals = [{ id: "appr-a2", type: "computer.use", createdAt: 200, payload: { summary: "v2" } }];
    act(() => {
      serverA.connection.openStreams.get("/api/v1/objectives/events")?.emit(APPROVAL_CHANNEL, JSON.stringify({
        requests: [{ id: "appr-a2", type: "computer.use", status: "pending", createdAt: 200, payload: { summary: "v2" } }],
      }));
    });

    // Switch B -> A
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    expect(approvalItems().map((item) => item.id)).toEqual(["appr-a2"]);
  });

  it("switch freshness — quota:toolbar-setting reloads server quota preferences after switch", async () => {
    const { serverA, shell } = await mountTwoServers();
    expect(getQuotaToolbarSetting().loaded).toBe(true);
    expect(getQuotaToolbarSetting().toolbarProviders).toEqual(["claude"]);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A quota settings while inactive
    serverA.state.quotaToolbarProviders = ["claude", "codex"];
    serverA.state.quotaProviderOrder = ["codex", "claude"];

    // Switch B -> A
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    const setting = getQuotaToolbarSetting();
    expect(setting.loaded).toBe(true);
    expect(setting.toolbarProviders).toEqual(["claude", "codex"]);
    expect(setting.providerOrder.slice(0, 2)).toEqual(["codex", "claude"]);
  });

  it("switch freshness — quota:summary refreshes toolbar quota reading promptly on switch without waiting for 60s poll", async () => {
    const { serverA, shell } = await mountTwoServers(
      {
        commodoreId: ALPHA_COMMODORE_ID,
        theaterId: ALPHA_THEATER_ID,
        objectives: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
        records: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
        sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "alpha-repo-v1", live: true }],
      },
      {
        commodoreId: ALPHA_COMMODORE_ID,
        theaterId: ALPHA_THEATER_ID,
        objectives: [{ id: ALPHA_OBJECTIVE_ID, title: "Beta Objective v1" }],
        records: [{ id: ALPHA_OBJECTIVE_ID, title: "Beta Objective v1" }],
        sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "beta-repo-v1", live: true }],
      },
    );
    expect(getQuotaSummarySnapshot().data?.providers.claude.windows?.[0]?.usedPercent).toBe(15);

    // Warm up Beta so both buckets are hydrated and composer quota holders stay mounted across A <-> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    const composerBefore = root.querySelector(".group-composer");
    expect(composerBefore).not.toBeNull();

    // Switch A -> B without unmounting GroupComposer
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(root.querySelector(".group-composer")).toBe(composerBefore);

    // Mutate Server A quota summary while inactive
    serverA.state.quotaClaudeUsedPercent = 82;

    // Switch B -> A (only 500ms flush — must not wait 60s)
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(root.querySelector(".group-composer")).toBe(composerBefore);

    expect(getQuotaSummarySnapshot().data?.providers.claude.windows?.[0]?.usedPercent).toBe(82);
  });

  it("switch freshness — workspace:avatar-book reloads server avatars after switch when mounted consumers do not remount", async () => {
    // Switching back to a waking/reconnecting server: ObjectiveSearch's keyed remount happens while the
    // server is not yet open (503), so once the server reaches "open" and fires reconnect, avatar-events
    // itself must reload via subscribeConsoleReconnect rather than relying on an incidental mount.
    const { serverA, bundle, shell } = await mountTwoServers(
      {
        commodoreId: ALPHA_COMMODORE_ID,
        theaterId: ALPHA_THEATER_ID,
        objectives: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
        records: [{ id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" }],
        sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "alpha-repo-v1", live: true }],
      },
      {
        commodoreId: ALPHA_COMMODORE_ID,
        theaterId: ALPHA_THEATER_ID,
        objectives: [{ id: ALPHA_OBJECTIVE_ID, title: "Beta Objective v1" }],
        records: [{ id: ALPHA_OBJECTIVE_ID, title: "Beta Objective v1" }],
        sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "beta-repo-v1", live: true }],
      },
      { "fleet-console.server-sections-folded": JSON.stringify(["srv-a", "srv-b"]) },
      { autoOpenOnReopen: false, rejectWhileConnecting: true },
    );
    expect(root.querySelector(".conversation-pill-mark.is-tone-teal")).not.toBeNull();

    const selectServer = (id: string) => {
      act(() => { bundle.manage!.emitExternalAdd({ ok: true, id }); });
    };

    // Warm up Beta and close context rail on both servers so the conversation avatar stays mounted on A <-> B
    act(() => { setContextRailEnabled(false); });
    selectServer("srv-b");
    await flushUi(500);
    act(() => { setContextRailEnabled(false); });
    selectServer("srv-a");
    await flushUi(500);
    const pillMarkBefore = root.querySelector(".conversation-pill-mark");
    expect(pillMarkBefore).not.toBeNull();

    // Switch A -> B without unmounting the conversation header avatar
    selectServer("srv-b");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(root.querySelector(".conversation-pill-mark")).toBe(pillMarkBefore);

    // Mutate Server A avatar book while inactive and simulate a stopped/reconnecting server on return
    serverA.state.avatarBase = 9;
    serverA.state.avatarTone = "plum";
    act(() => { serverA.connection.status.set("closed"); });
    await flushUi(200);

    // Switch B -> A while Server A is still waking (not yet open), then complete reconnect to open
    selectServer("srv-a");
    await flushUi(300);
    act(() => { serverA.connection.status.set("open"); });
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(root.querySelector(".conversation-pill-mark")).toBe(pillMarkBefore);

    expect(root.querySelector(".conversation-pill-mark.is-tone-plum")).not.toBeNull();
  });

  it("switch freshness — workspace:workbench loads Beta saved layout on first switch and refreshes mutated Alpha layout on return", async () => {
    const { serverA, shell } = await mountTwoServers();
    expect(getWorkbenchKey()).toBe(`session:commodore:commodore:${ALPHA_COMMODORE_ID}`);
    expect(isWorkbenchEntryShown("alpha-tool-v1")).toBe(true);

    // Switch A -> B: Beta's saved workbench layout must load even though App/workbench-host did not remount
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(getWorkbenchKey()).toBe(`session:commodore:commodore:${BETA_COMMODORE_ID}`);
    expect(isWorkbenchEntryShown("beta-tool-v1")).toBe(true);

    // Mutate Server A's saved workbench layout while inactive
    serverA.state.workbenchEntryId = "alpha-tool-v2";

    // Switch B -> A: Alpha must reflect its updated remote workbench layout
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(isWorkbenchEntryShown("alpha-tool-v2")).toBe(true);
  });

  it("switch freshness — objectives:state finishedByOwner refreshes finished objectives mutated while inactive", async () => {
    const { serverA, shell } = await mountTwoServers();
    act(() => { ensureFinishedObjectives(ALPHA_COMMODORE_ID); });
    await flushUi(300);
    expect(finishedObjectives(ALPHA_COMMODORE_ID).map((o) => o.title)).toEqual(["Alpha Finished v1"]);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A's finished objectives while inactive
    serverA.state.finishedObjectives = [
      { id: ALPHA_FINISHED_1_ID, title: "Alpha Finished v1" },
      { id: ALPHA_FINISHED_2_ID, title: "Alpha Finished v2 Created Inactive" },
    ];

    // Switch B -> A
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    expect(finishedObjectives(ALPHA_COMMODORE_ID).map((o) => o.title)).toEqual([
      "Alpha Finished v1",
      "Alpha Finished v2 Created Inactive",
    ]);
  });

  it("switch freshness — execution:agent already refreshes sessions and CLI state on switch (ratchet)", async () => {
    const { serverA, shell } = await mountTwoServers();
    expect(getAgentState().sessions[ALPHA_OBJECTIVE_ID]?.cwdLabel).toBe("alpha-repo-v1");
    expect(getAgentState().agentClis.find((cli) => cli.id === "claude")?.available).toBe(false);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A agent sessions & CLI state while inactive
    serverA.state.sessions = [
      { sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "alpha-repo-v2", live: true },
      { sessionId: ALPHA_OBJECTIVE_NEW_ID, cwdLabel: "alpha-repo-new", live: true },
    ];
    serverA.state.agentCliAvailable = true;

    // Switch B -> A
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    expect(getAgentState().sessions[ALPHA_OBJECTIVE_ID]?.cwdLabel).toBe("alpha-repo-v2");
    expect(getAgentState().sessions[ALPHA_OBJECTIVE_NEW_ID]?.cwdLabel).toBe("alpha-repo-new");
    expect(getAgentState().agentClis.find((cli) => cli.id === "claude")?.available).toBe(true);
  });

  it("switch freshness — execution:group-timeline already re-fetches dormant chat history on switch (ratchet)", async () => {
    const { serverA, shell } = await mountTwoServers({
      sessions: [{ sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "alpha-repo-v1", live: false }],
      chatHistoryTexts: { [ALPHA_OBJECTIVE_ID]: ["Alpha timeline v1"] },
    });
    expect(root.textContent).toContain("Alpha timeline v1");

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A dormant chat history while inactive
    serverA.state.chatHistoryTexts = {
      [ALPHA_OBJECTIVE_ID]: ["Alpha timeline v1", "Alpha timeline v2"],
    };

    // Switch B -> A
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    expect(root.textContent).toContain("Alpha timeline v2");
  });

  it("switch freshness — execution:standalone-cli refreshes slot state when reopened after switch (ratchet)", async () => {
    const { serverA, shell } = await mountTwoServers();
    await act(async () => {
      await toggleStandaloneCli({ commodoreId: ALPHA_COMMODORE_ID, theaterId: ALPHA_THEATER_ID });
    });
    await flushUi(200);
    expect(getStandaloneCliState().slots.claude.live).toBe(false);

    // Switch A -> B (palette closes on switch)
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A standalone-cli state while inactive
    serverA.state.standaloneCliLive = true;
    serverA.state.standaloneCliPlacement = { commodoreId: ALPHA_COMMODORE_ID, theaterId: ALPHA_THEATER_ID };

    // Switch B -> A and reopen palette
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    await act(async () => {
      await toggleStandaloneCli({ commodoreId: ALPHA_COMMODORE_ID, theaterId: ALPHA_THEATER_ID });
    });
    await flushUi(200);

    expect(getStandaloneCliState().slots.claude.live).toBe(true);
    expect(getStandaloneCliState().slots.claude.serverPlacement).toEqual({
      commodoreId: ALPHA_COMMODORE_ID,
      theaterId: ALPHA_THEATER_ID,
    });
  });

  it("switch freshness — ai-gateway:model-auth refreshes provider sign-in state when settings reopened after switch (ratchet)", async () => {
    const { serverA, shell } = await mountTwoServers();
    act(() => { openAiGatewaySettings(); });
    await flushUi(400);
    expect(getModelAuthStoreState().state?.providers[0]?.signedIn).toBe(false);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A model auth state while inactive
    serverA.state.modelAuthSignedIn = true;

    // Switch B -> A and reopen settings
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    act(() => { openAiGatewaySettings(); });
    await flushUi(400);

    expect(getModelAuthStoreState().state?.providers[0]?.signedIn).toBe(true);
  });

  it("switch freshness — workspace:commander-sort and commander-folds follow refreshed global settings on switch (ratchet)", async () => {
    const { serverA, shell } = await mountTwoServers();
    expect(readSort().key).toBe("activity");
    expect(readFolds().done).toBe(false);

    // Switch A -> B
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    // Mutate Server A global settings while inactive
    serverA.state.commanderSortKey = "name";
    serverA.state.commanderFoldDone = true;

    // Switch B -> A
    clickServerChip(root, "Alpha Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);

    expect(readSort().key).toBe("name");
    expect(readFolds().done).toBe(true);
  });
});
