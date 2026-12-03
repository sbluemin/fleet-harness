// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MODEL_ROSTER_CHANGED_CHANNEL, MODEL_ROSTER_PATH } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import { CONSOLE_ROSTER_PATH } from "@fleet-console/protocol/desktop/console-section";
import { APPROVAL_CHANNEL, APPROVAL_LIST_ROUTE } from "@fleet-console/protocol/foundation/approval/contract";
import { AVATARS_API_PATH, commodoreAvatarKey, objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { CONVERSATION_WORKBENCH_API_PATH } from "@fleet-console/protocol/features/workspace/shared/conversation-workbench";

import type { MountScreen } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { getState, setState } from "../core/client/src/integration/store.js";
import { subscribeConsoleReconnect } from "../core/client/src/integration/objective-records-sse.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../core/client/src/runtime/store-classification.js";
import { getModelAuthStoreState } from "../features/ai-gateway/client/model-auth.js";
import { loadModelRoster, readModelRoster, refreshModelRoster } from "../features/ai-gateway/client/model-roster-store.js";
import { openAiGatewaySettings } from "../features/ai-gateway/client/roster-fallback.js";
import { openCommodoreConversation } from "../features/commodore/client/commodore-conversation.js";
import { selectMobileCommodore } from "../features/commodore/client/commodore-list.js";
import { getAgentState } from "../features/execution/client/agent/store.js";
import { fetchAgentCliStatus } from "../features/execution/client/agent/api.js";
import { approvalItems } from "../features/execution/client/approval/store.js";
import { getStandaloneCliState, toggleStandaloneCli } from "../features/execution/client/standalone-cli/store.js";
import { subscribeFinishedObjectives } from "../features/objectives/client/mobile.js";
import {
  ensureFinishedObjectives,
  finishedObjectives,
  finishedObjectivesLoaded,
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
const ALPHA_DELETED_COMMODORE_ID = "a9999999-9999-4999-8999-999999999999";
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
  updatedAt?: number;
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
  extraCommodores?: Array<{ readonly id: string; readonly name: string }>;
  unclaimedAvatarKeys?: Set<string>;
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
  exposeConsoleRoster?: boolean;
  interceptRequest?: ((reqPath: string, body: string) => Promise<Response> | null) | undefined;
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
  readonly requests: Array<{ readonly method: string; readonly path: string; readonly body: string }>;
} {
  const state = initial;
  const requests: Array<{ readonly method: string; readonly path: string; readonly body: string }> = [];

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
      requests.push({ method, path: reqPath, body });
      const intercepted = state.interceptRequest?.(reqPath, body);
      if (intercepted) return intercepted;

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
        const extra = (state.extraCommodores ?? []).map((entry) => ({
          commodoreId: entry.id,
          alias: entry.name,
          theaters: [],
          run: { phase: "idle", totals: { actions: 0 } },
          openAskCount: 0,
        }));
        const allIds = [state.commodoreId, ...(state.extraCommodores ?? []).map((entry) => entry.id)];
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
          }, ...extra],
          order: allIds,
          layout: { sections: [], unsectioned: allIds },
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
        let parsed: { commodoreId?: string } = {};
        try { parsed = JSON.parse(body) as { commodoreId?: string }; } catch { /* ignore */ }
        const matched = parsed.commodoreId === undefined || parsed.commodoreId === state.commodoreId;
        return new Response(JSON.stringify({
          objectives: matched
            ? state.finishedObjectives.map((seed) => ({
              ...makeObjectiveBoardItem(state, seed),
              archived: true,
              done: { at: 100, summary: `Done ${seed.title}` },
            }))
            : [],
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
            ts: { createdAt: 1, updatedAt: record.updatedAt ?? 1 },
          })),
        }), { status: 200 });
      }
      if (reqPath === CONSOLE_ROSTER_PATH && state.exposeConsoleRoster) {
        return new Response(JSON.stringify({
          v: 1,
          more: 0,
          commodores: [{
            id: state.commodoreId,
            name: state.commodoreName,
            look: null,
            run: "quiet",
            commanders: state.records.map((record) => ({
              id: record.id,
              title: record.title,
              done: 0,
              total: 1,
              run: "working",
            })),
          }],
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
        const unclaimed = state.unclaimedAvatarKeys ?? new Set<string>();
        if (method === "PUT") {
          try {
            const parsed = JSON.parse(body) as { mode?: string; entries?: Array<{ key: string }> };
            if (parsed.mode === "claim" && Array.isArray(parsed.entries)) {
              for (const entry of parsed.entries) unclaimed.delete(entry.key);
            }
          } catch { /* ignore */ }
        }
        const commKeys = [
          commodoreAvatarKey(state.commodoreId),
          ...(state.extraCommodores ?? []).map((entry) => commodoreAvatarKey(entry.id)),
        ];
        const objKeys = state.records.map((rec) => objectiveRecordAvatarKey(rec.id));
        const avatars: Record<string, { base: number; tone: MutableServerState["avatarTone"]; origin: number }> = {};
        for (const key of [...commKeys, ...objKeys]) {
          if (unclaimed.has(key)) continue;
          avatars[key] = { base: state.avatarBase, tone: state.avatarTone, origin: state.avatarBase };
        }
        return new Response(JSON.stringify({ avatars }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/cli-status") {
        return new Response(JSON.stringify({ status: "ready" }), { status: 200 });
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
  const notice = [...root.querySelectorAll<HTMLElement>(".unified-machine-notice")]
    .find((candidate) => candidate.querySelector("b")?.textContent?.trim() === label);
  const unifiedRow = [...root.querySelectorAll<HTMLElement>("li.side-bar-theater-section[data-server-id]")]
    .find((candidate) => candidate.querySelector(".unified-machine-chip-label")?.textContent?.trim() === label
      || candidate.querySelector<HTMLButtonElement>(".side-bar-theater-activate")?.title.includes(label)
      || (label.toLowerCase().includes("alpha") && candidate.dataset.serverId === "srv-a"));
  const btn = notice?.querySelector<HTMLButtonElement>("[data-server-switch]")
    ?? unifiedRow?.querySelector<HTMLButtonElement>(".side-bar-theater-activate")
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
    alphaServerOptions: { readonly autoOpenOnReopen?: boolean; readonly rejectWhileConnecting?: boolean; readonly layout?: "wide" | "compact" } = {},
  ) {
    const serverA = makeMutableFakeServer(createDefaultAlphaState(alphaOverrides), alphaServerOptions);
    const serverB = makeMutableFakeServer(createDefaultBetaState(betaOverrides));
    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      withManage: true,
      layout: alphaServerOptions.layout ?? "wide",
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

  it("switch freshness — ai-gateway:model-roster sends one request per target per switch across remount -> paint -> reconnect (both resolved and in-flight) and reloads on active-server reconnect", async () => {
    const { serverA, serverB, shell } = await mountTwoServers();
    // Ensure both "launch" (objective composer) and "agent" (commodore composer) targets are active.
    act(() => {
      openCommodoreConversation(ALPHA_COMMODORE_ID);
    });
    await flushUi(400);
    await loadModelRoster("launch");
    await loadModelRoster("agent");
    expect(readModelRoster("launch")?.[0]?.rows[0]?.label).toBe("Alpha Model v1");
    expect(readModelRoster("agent")?.[0]?.rows[0]?.label).toBe("Alpha Model v1");

    const countTarget = (
      requests: ReadonlyArray<{ readonly path: string }>,
      fromIndex: number,
      target: "launch" | "agent",
    ) => requests.slice(fromIndex).filter((entry) => entry.path === `${MODEL_ROSTER_PATH}?target=${target}`).length;
    const countPath = (
      requests: ReadonlyArray<{ readonly method: string; readonly path: string }>,
      fromIndex: number,
      method: string,
      path: string,
    ) => requests.slice(fromIndex).filter((entry) => entry.method === method && entry.path === path).length;

    // Defer rAF manually so we observe the real browser order: remount fetch -> paint (rAF) -> reconnect signal (setTimeout 0).
    const rafQueue: FrameRequestCallback[] = [];
    let rafSeq = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return ++rafSeq;
    });
    const flushPaint = () => {
      act(() => {
        for (const cb of rafQueue.splice(0)) cb(16);
      });
    };

    const onReconnect = vi.fn();
    const stopReconnectSpy = subscribeConsoleReconnect(onReconnect);
    try {
      // 1) Switch A -> B: fast remount fetch resolves BEFORE paint (rAF), then paint -> reconnect signal fires.
      // Same switch generation must skip a 2nd fetch for already-loaded targets/avatars/approvals.
      const betaStart = serverB.requests.length;
      clickServerChip(root, "Beta Server");
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(root.querySelector(".console-shell")).toBe(shell);
      // Before paint (rAF): reconnect signal has not fired yet, while remounted consumers already started their fetch.
      expect(onReconnect).toHaveBeenCalledTimes(0);
      expect(countPath(serverB.requests, betaStart, "GET", AVATARS_API_PATH)).toBe(1);
      // Now paint completes (rAF) -> setTimeout(0) fires deferred switch reconnect signal once.
      flushPaint();
      await flushUi(100);
      expect(onReconnect).toHaveBeenCalledTimes(1);
      await flushUi(300);

      expect(countTarget(serverB.requests, betaStart, "launch")).toBe(1);
      expect(countTarget(serverB.requests, betaStart, "agent")).toBe(1);
      expect(countPath(serverB.requests, betaStart, "GET", AVATARS_API_PATH)).toBe(1);
      expect(countPath(serverB.requests, betaStart, "POST", `/api/v1/${APPROVAL_LIST_ROUTE}`)).toBe(1);
      expect(readModelRoster("launch")?.[0]?.rows[0]?.label).toBe("Beta Model v1");
      expect(readModelRoster("agent")?.[0]?.rows[0]?.label).toBe("Beta Model v1");

      // 2) Return switch B -> A: hold remount fetches IN FLIGHT across paint -> reconnect signal, then resolve.
      // Same switch generation must coalesce without marking stale so .finally() sends 0 follow-up fetches.
      serverA.state.modelRosterLabel = "Alpha Model v2";
      const pendingAlphaResolvers: Array<() => void> = [];
      serverA.state.interceptRequest = (reqPath) => {
        if (reqPath.startsWith(`${MODEL_ROSTER_PATH}?`)) {
          return new Promise<Response>((resolve) => {
            pendingAlphaResolvers.push(() => resolve(new Response(JSON.stringify(makeRosterPayload(serverA.state.modelRosterLabel)), { status: 200 })));
          });
        }
        if (reqPath === AVATARS_API_PATH) {
          return new Promise<Response>((resolve) => {
            pendingAlphaResolvers.push(() => resolve(new Response(JSON.stringify({
              avatars: {
                [commodoreAvatarKey(serverA.state.commodoreId)]: { base: serverA.state.avatarBase, tone: serverA.state.avatarTone, origin: serverA.state.avatarBase },
                [objectiveRecordAvatarKey(ALPHA_OBJECTIVE_ID)]: { base: serverA.state.avatarBase, tone: serverA.state.avatarTone, origin: serverA.state.avatarBase },
              },
            }), { status: 200 })));
          });
        }
        return null;
      };
      const alphaStart = serverA.requests.length;
      clickServerChip(root, "Alpha Server");
      await act(async () => { await Promise.resolve(); });
      expect(root.querySelector(".console-shell")).toBe(shell);
      expect(onReconnect).toHaveBeenCalledTimes(1);
      // Paint + deferred reconnect signal fire while remount fetches are still in flight.
      flushPaint();
      await flushUi(50);
      expect(onReconnect).toHaveBeenCalledTimes(2);
      serverA.state.interceptRequest = undefined;
      for (const release of pendingAlphaResolvers.splice(0)) release();
      await flushUi(400);

      expect(countTarget(serverA.requests, alphaStart, "launch")).toBe(1);
      expect(countTarget(serverA.requests, alphaStart, "agent")).toBe(1);
      expect(countPath(serverA.requests, alphaStart, "GET", AVATARS_API_PATH)).toBe(1);
      expect(readModelRoster("launch")?.[0]?.rows[0]?.label).toBe("Alpha Model v2");
      expect(readModelRoster("agent")?.[0]?.rows[0]?.label).toBe("Alpha Model v2");

      // 3) Genuine active-server reconnect (cached): must reload fresh roster for both targets.
      serverA.state.modelRosterLabel = "Alpha Model v3 Reconnect";
      act(() => { serverA.connection.status.set("closed"); });
      await flushUi(150);
      act(() => { serverA.connection.status.set("open"); });
      flushPaint();
      await flushUi(400);

      expect(readModelRoster("launch")?.[0]?.rows[0]?.label).toBe("Alpha Model v3 Reconnect");
      expect(readModelRoster("agent")?.[0]?.rows[0]?.label).toBe("Alpha Model v3 Reconnect");

      // 4) Genuine active-server reconnect while a pre-disconnect request is in flight: must mark stale and re-fetch once finished.
      let resolvePreDisconnect!: (response: Response) => void;
      serverA.state.interceptRequest = (reqPath) => {
        if (reqPath !== `${MODEL_ROSTER_PATH}?target=launch`) return null;
        serverA.state.interceptRequest = undefined;
        return new Promise<Response>((resolve) => {
          resolvePreDisconnect = resolve;
        });
      };
      act(() => { refreshModelRoster(); });
      expect(resolvePreDisconnect).toBeTypeOf("function");

      serverA.state.modelRosterLabel = "Alpha Model v4 Mid-Flight Reconnect";
      act(() => { serverA.connection.status.set("closed"); });
      await flushUi(150);
      act(() => { serverA.connection.status.set("open"); });
      flushPaint();
      await flushUi(150);
      // Resolve stale pre-disconnect response AFTER reconnect -> .finally() must trigger follow-up fetch for v4.
      resolvePreDisconnect(new Response(JSON.stringify(makeRosterPayload("Alpha Model v3 Reconnect")), { status: 200 }));
      await flushUi(400);

      expect(readModelRoster("launch")?.[0]?.rows[0]?.label).toBe("Alpha Model v4 Mid-Flight Reconnect");
    } finally {
      stopReconnectSpy();
    }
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

  it("switch freshness — workspace:avatar-book sends zero PUT /api/v1/avatars on unchanged or delete-only switches and batches new claims into one PUT", async () => {
    const ALPHA_DEL_COMMODORE_ID = "a2222222-2222-4222-8222-222222222222";
    const ALPHA_NEW_COMMODORE_ID = "a3333333-3333-4333-8333-333333333333";
    const { serverA, serverB, shell } = await mountTwoServers({
      extraCommodores: [{ id: ALPHA_DEL_COMMODORE_ID, name: "Alpha Delete Target" }],
    });

    const countAvatarPuts = (requests: ReadonlyArray<{ readonly method: string; readonly path: string }>, from: number) =>
      requests.slice(from).filter((r) => r.method === "PUT" && r.path === AVATARS_API_PATH).length;

    // 1) Normal switch A -> B -> A with all avatars already claimed: 0 PUT /api/v1/avatars
    const betaPutStart = serverB.requests.length;
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(countAvatarPuts(serverB.requests, betaPutStart)).toBe(0);

    // 2) Delete a commodore on inactive A (server drops its avatar too) and delay commodore/list behind GET /avatars:
    // useAvatarClaims must wait for commodore/list to settle instead of firing a spurious PUT for the deleted commodore.
    serverA.state.extraCommodores = [];
    let releaseCommodoreList!: () => void;
    const holdCommodoreList = (target: typeof serverA) => {
      target.state.interceptRequest = (reqPath) => {
        if (reqPath !== "/api/v1/commodore/list") return null;
        target.state.interceptRequest = undefined;
        return new Promise<Response>((resolve) => {
          releaseCommodoreList = () => {
            const extra = (target.state.extraCommodores ?? []).map((entry) => ({
              commodoreId: entry.id,
              alias: entry.name,
              theaters: [],
              run: { phase: "idle", totals: { actions: 0 } },
              openAskCount: 0,
            }));
            const allIds = [target.state.commodoreId, ...(target.state.extraCommodores ?? []).map((entry) => entry.id)];
            resolve(new Response(JSON.stringify({
              commodores: [{
                commodoreId: target.state.commodoreId,
                alias: target.state.commodoreName,
                theaters: [{
                  theaterId: target.state.theaterId,
                  name: `${target.state.commodoreName} Theater`,
                  status: "available",
                  path: `/tmp/${target.state.id}/${target.state.theaterId}`,
                }],
                run: { phase: "idle", totals: { actions: 0 } },
                openAskCount: 0,
              }, ...extra],
              order: allIds,
              layout: { sections: [], unsectioned: allIds },
            }), { status: 200 }));
          };
        });
      };
    };

    holdCommodoreList(serverA);
    const alphaDeleteSwitchStart = serverA.requests.length;
    clickServerChip(root, "Alpha Server");
    await flushUi(50);
    expect(releaseCommodoreList).toBeTypeOf("function");
    releaseCommodoreList();
    await flushUi(500);
    expect(countAvatarPuts(serverA.requests, alphaDeleteSwitchStart)).toBe(0);

    // 3) Create a brand-new unclaimed commodore + objective while inactive and delay commodore/list by 50ms:
    // both unclaimed keys coalesce into a single batched PUT (not 2).
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    serverA.state.extraCommodores = [{ id: ALPHA_NEW_COMMODORE_ID, name: "Alpha New Comm" }];
    serverA.state.records = [
      { id: ALPHA_OBJECTIVE_ID, title: "Alpha Objective v1" },
      { id: ALPHA_OBJECTIVE_NEW_ID, title: "Alpha New Obj" },
    ];
    serverA.state.unclaimedAvatarKeys = new Set([
      commodoreAvatarKey(ALPHA_NEW_COMMODORE_ID),
      objectiveRecordAvatarKey(ALPHA_OBJECTIVE_NEW_ID),
    ]);
    holdCommodoreList(serverA);
    const alphaCreateSwitchStart = serverA.requests.length;
    clickServerChip(root, "Alpha Server");
    await flushUi(50);
    releaseCommodoreList();
    await flushUi(500);
    expect(countAvatarPuts(serverA.requests, alphaCreateSwitchStart)).toBe(1);
  });

  it("switch freshness — execution:agent coalesces concurrent GET /api/v1/agent/cli-status across mobile pooled composers to one request per switch", async () => {
    const BETA_OBJECTIVE_2_ID = "f2222222-2222-4222-8222-222222222222";
    const { serverA, serverB, bundle, shell } = await mountTwoServers(
      {
        objectives: [
          { id: ALPHA_OBJECTIVE_ID, title: "Alpha Obj 1" },
          { id: ALPHA_OBJECTIVE_NEW_ID, title: "Alpha Obj 2" },
        ],
        records: [
          { id: ALPHA_OBJECTIVE_ID, title: "Alpha Obj 1" },
          { id: ALPHA_OBJECTIVE_NEW_ID, title: "Alpha Obj 2" },
        ],
        sessions: [
          { sessionId: ALPHA_OBJECTIVE_ID, cwdLabel: "alpha-1", live: true },
          { sessionId: ALPHA_OBJECTIVE_NEW_ID, cwdLabel: "alpha-2", live: true },
        ],
      },
      {
        objectives: [
          { id: BETA_OBJECTIVE_ID, title: "Beta Obj 1" },
          { id: BETA_OBJECTIVE_2_ID, title: "Beta Obj 2" },
        ],
        records: [
          { id: BETA_OBJECTIVE_ID, title: "Beta Obj 1" },
          { id: BETA_OBJECTIVE_2_ID, title: "Beta Obj 2" },
        ],
        sessions: [
          { sessionId: BETA_OBJECTIVE_ID, cwdLabel: "beta-1", live: true },
          { sessionId: BETA_OBJECTIVE_2_ID, cwdLabel: "beta-2", live: true },
        ],
      },
      {},
      { layout: "compact" },
    );

    const selectServer = (id: string) => {
      act(() => { bundle.manage!.emitExternalAdd({ ok: true, id }); });
    };
    const countCliStatus = (requests: ReadonlyArray<{ readonly method: string; readonly path: string }>, from: number) =>
      requests.slice(from).filter((r) => r.method === "GET" && r.path === "/api/v1/agent/cli-status").length;

    // Hold GET /api/v1/agent/cli-status in flight while mobile ObjectiveBodyPool mounts 2 pooled composers on B
    const betaResolvers: Array<() => void> = [];
    serverB.state.interceptRequest = (reqPath) => {
      if (reqPath !== "/api/v1/agent/cli-status") return null;
      return new Promise<Response>((resolve) => {
        betaResolvers.push(() => resolve(new Response(JSON.stringify({ status: "ready" }), { status: 200 })));
      });
    };
    const betaStart = serverB.requests.length;
    selectServer("srv-b");
    await flushUi(150);
    expect(root.querySelector(".console-shell")).toBe(shell);
    serverB.state.interceptRequest = undefined;
    for (const release of betaResolvers.splice(0)) release();
    await flushUi(300);
    expect(countCliStatus(serverB.requests, betaStart)).toBe(1);

    // Return switch B -> A with 2 pooled composers on A: also 1 request
    const alphaResolvers: Array<() => void> = [];
    serverA.state.interceptRequest = (reqPath) => {
      if (reqPath !== "/api/v1/agent/cli-status") return null;
      return new Promise<Response>((resolve) => {
        alphaResolvers.push(() => resolve(new Response(JSON.stringify({ status: "ready" }), { status: 200 })));
      });
    };
    const alphaStart = serverA.requests.length;
    selectServer("srv-a");
    await flushUi(150);
    expect(root.querySelector(".console-shell")).toBe(shell);
    serverA.state.interceptRequest = undefined;
    for (const release of alphaResolvers.splice(0)) release();
    await flushUi(300);
    expect(countCliStatus(serverA.requests, alphaStart)).toBe(1);

    // After in-flight completes, explicit subsequent recheck still queries the server
    const recheckStart = serverA.requests.length;
    expect(await fetchAgentCliStatus()).toBe("ready");
    expect(countCliStatus(serverA.requests, recheckStart)).toBe(1);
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

  it("switch freshness — objectives:state waits for commodore/list on switch so deleted commodore fires 0 state/finished requests while surviving owner fires 1 each without pruning other server", async () => {
    const { serverA, serverB, shell } = await mountTwoServers(
      { extraCommodores: [{ id: ALPHA_DELETED_COMMODORE_ID, name: "Alpha Delete Me" }] },
      { extraCommodores: [{ id: ALPHA_DELETED_COMMODORE_ID, name: "Beta Same-ID Surviving" }] },
    );
    // Hydrate both surviving and soon-to-be-deleted owners' boards and finished caches on Server A
    expect(readBoard(ALPHA_COMMODORE_ID).loaded).toBe(true);
    expect(readBoard(ALPHA_DELETED_COMMODORE_ID).loaded).toBe(true);
    act(() => {
      ensureFinishedObjectives(ALPHA_COMMODORE_ID);
      ensureFinishedObjectives(ALPHA_DELETED_COMMODORE_ID);
    });
    await flushUi(300);
    expect(finishedObjectivesLoaded(ALPHA_COMMODORE_ID)).toBe(true);
    expect(finishedObjectivesLoaded(ALPHA_DELETED_COMMODORE_ID)).toBe(true);

    // Switch A -> B and hydrate the same UUID on Server B to prove per-server bucket isolation
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(readBoard(ALPHA_DELETED_COMMODORE_ID).loaded).toBe(true);
    act(() => { ensureFinishedObjectives(ALPHA_DELETED_COMMODORE_ID); });
    await flushUi(300);
    expect(finishedObjectivesLoaded(ALPHA_DELETED_COMMODORE_ID)).toBe(true);

    // While Server A is inactive: delete ALPHA_DELETED_COMMODORE_ID and mutate surviving finished objectives on A
    serverA.state.extraCommodores = [];
    serverA.state.finishedObjectives = [
      { id: ALPHA_FINISHED_1_ID, title: "Alpha Finished v1" },
      { id: ALPHA_FINISHED_2_ID, title: "Alpha Finished v2 After Delete" },
    ];

    // Hold POST /api/v1/commodore/list in flight on Server A to reproduce the real reconnect race
    let releaseCommodoreList: (() => void) | null = null;
    serverA.state.interceptRequest = (reqPath) => {
      if (reqPath !== "/api/v1/commodore/list") return null;
      return new Promise<Response>((resolve) => {
        releaseCommodoreList = () => resolve(new Response(JSON.stringify({
          commodores: [{
            commodoreId: serverA.state.commodoreId,
            alias: serverA.state.commodoreName,
            theaters: [{
              theaterId: serverA.state.theaterId,
              name: `${serverA.state.commodoreName} Theater`,
              status: "available",
              path: `/tmp/${serverA.state.id}/${serverA.state.theaterId}`,
            }],
            run: { phase: "idle", totals: { actions: 0 } },
            openAskCount: 0,
          }],
          order: [serverA.state.commodoreId],
          layout: { sections: [], unsectioned: [serverA.state.commodoreId] },
        }), { status: 200 }));
      });
    };

    const countObjectivesReq = (path: string, commodoreId: string, start: number) =>
      serverA.requests.slice(start).filter((req) => {
        if (req.path !== path) return false;
        try { return (JSON.parse(req.body) as { commodoreId?: string }).commodoreId === commodoreId; } catch { return false; }
      }).length;

    const switchStart = serverA.requests.length;
    clickServerChip(root, "Alpha Server");
    await flushUi(100);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(releaseCommodoreList).not.toBeNull();
    // While commodore/list is still in flight, neither deleted nor surviving objectives refresh fires prematurely
    expect(countObjectivesReq("/api/v1/objectives/state", ALPHA_DELETED_COMMODORE_ID, switchStart)).toBe(0);
    expect(countObjectivesReq("/api/v1/objectives/finished", ALPHA_DELETED_COMMODORE_ID, switchStart)).toBe(0);

    // Release commodore/list: deleted owner must be pruned (0 state, 0 finished); surviving owner refreshes once each
    serverA.state.interceptRequest = undefined;
    act(() => { releaseCommodoreList?.(); });
    await flushUi(500);

    expect(countObjectivesReq("/api/v1/objectives/state", ALPHA_DELETED_COMMODORE_ID, switchStart)).toBe(0);
    expect(countObjectivesReq("/api/v1/objectives/finished", ALPHA_DELETED_COMMODORE_ID, switchStart)).toBe(0);
    expect(countObjectivesReq("/api/v1/objectives/state", ALPHA_COMMODORE_ID, switchStart)).toBe(1);
    expect(countObjectivesReq("/api/v1/objectives/finished", ALPHA_COMMODORE_ID, switchStart)).toBe(1);
    expect(readBoard(ALPHA_DELETED_COMMODORE_ID).loaded).toBe(false);
    expect(finishedObjectivesLoaded(ALPHA_DELETED_COMMODORE_ID)).toBe(false);
    expect(finishedObjectives(ALPHA_COMMODORE_ID).map((o) => o.title)).toEqual([
      "Alpha Finished v1",
      "Alpha Finished v2 After Delete",
    ]);

    // Server B's bucket with the exact same commodore UUID must stay intact
    const betaBeforeReturn = serverB.requests.length;
    clickServerChip(root, "Beta Server");
    await flushUi(500);
    expect(readBoard(ALPHA_DELETED_COMMODORE_ID).loaded).toBe(true);
    expect(finishedObjectivesLoaded(ALPHA_DELETED_COMMODORE_ID)).toBe(true);
    expect(serverB.requests.slice(betaBeforeReturn).filter((req) => {
      if (req.path !== "/api/v1/objectives/state") return false;
      try { return (JSON.parse(req.body) as { commodoreId?: string }).commodoreId === ALPHA_DELETED_COMMODORE_ID; } catch { return false; }
    })).toHaveLength(1);
  });

  it("switch freshness (mobile) — deleted active mobile commodore fires 0 objectives/state and 0 objectives/finished on switch back", async () => {
    const { serverA, bundle, shell } = await mountTwoServers(
      { extraCommodores: [{ id: ALPHA_DELETED_COMMODORE_ID, name: "Alpha Mobile Delete Me" }] },
      {},
      {},
      { layout: "compact" },
    );
    const selectServer = (id: string) => {
      act(() => { bundle.manage!.emitExternalAdd({ ok: true, id }); });
    };
    // Subscribe mobile archived-finished follower (as MobileArchivedFinished does) while viewing the soon-to-be-deleted commodore
    const offMobileFinished = subscribeFinishedObjectives(() => {});
    try {
      act(() => {
        selectMobileCommodore(ALPHA_DELETED_COMMODORE_ID);
        ensureFinishedObjectives(ALPHA_COMMODORE_ID);
      });
      await flushUi(300);
      expect(readBoard(ALPHA_DELETED_COMMODORE_ID).loaded).toBe(true);
      expect(finishedObjectivesLoaded(ALPHA_DELETED_COMMODORE_ID)).toBe(true);

      // Switch A -> B on mobile, select Beta's commodore so global state would diverge if not per-server bucketed
      selectServer("srv-b");
      await flushUi(500);
      expect(root.querySelector(".console-shell")).toBe(shell);
      act(() => { selectMobileCommodore(BETA_COMMODORE_ID); });
      await flushUi(200);

      // Delete ALPHA_DELETED_COMMODORE_ID on Server A while inactive
      serverA.state.extraCommodores = [];

      const switchStart = serverA.requests.length;
      selectServer("srv-a");
      await flushUi(500);
      expect(root.querySelector(".console-shell")).toBe(shell);

      const countObjectivesReq = (path: string, commodoreId: string) =>
        serverA.requests.slice(switchStart).filter((req) => {
          if (req.path !== path) return false;
          try { return (JSON.parse(req.body) as { commodoreId?: string }).commodoreId === commodoreId; } catch { return false; }
        }).length;

      expect(countObjectivesReq("/api/v1/objectives/state", ALPHA_DELETED_COMMODORE_ID)).toBe(0);
      expect(countObjectivesReq("/api/v1/objectives/finished", ALPHA_DELETED_COMMODORE_ID)).toBe(0);
      expect(countObjectivesReq("/api/v1/objectives/state", ALPHA_COMMODORE_ID)).toBe(1);
      expect(countObjectivesReq("/api/v1/objectives/finished", ALPHA_COMMODORE_ID)).toBe(1);
      expect(readBoard(ALPHA_DELETED_COMMODORE_ID).loaded).toBe(false);
      expect(finishedObjectivesLoaded(ALPHA_DELETED_COMMODORE_ID)).toBe(false);
    } finally {
      offMobileFinished();
    }
  });

  it("first-visit switch (sw1) to a specific Objective opens 1 agent socket for the clicked Objective and 0 for other Objectives (holding objectives/state and commodore/list), and revisit stays intact", async () => {
    const BETA_OBJECTIVE_2_ID = "f2222222-2222-4222-8222-222222222222";
    const { serverB, bundle, shell } = await mountTwoServers(
      {},
      {
        exposeConsoleRoster: true,
        objectives: [
          { id: BETA_OBJECTIVE_ID, title: "Beta Latest Objective", updatedAt: 200 },
          { id: BETA_OBJECTIVE_2_ID, title: "Beta Clicked Target", updatedAt: 100 },
        ],
        records: [
          { id: BETA_OBJECTIVE_ID, title: "Beta Latest Objective", updatedAt: 200 },
          { id: BETA_OBJECTIVE_2_ID, title: "Beta Clicked Target", updatedAt: 100 },
        ],
        sessions: [
          { sessionId: BETA_OBJECTIVE_ID, cwdLabel: "beta-latest", live: true },
          { sessionId: BETA_OBJECTIVE_2_ID, cwdLabel: "beta-target", live: true },
        ],
      },
    );
    const selectServer = (id: string) => {
      act(() => { bundle.manage!.emitExternalAdd({ ok: true, id }); });
    };

    // Wait for inactive Server B's roster to render in the unified sidebar so we can click a specific Objective on first visit
    await flushUi(200);
    const betaSection = root.querySelector<HTMLElement>('li.side-bar-theater-section[data-server-id="srv-b"]');
    expect(betaSection).not.toBeNull();
    const targetBtn = Array.from(betaSection!.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Beta Clicked Target"),
    );
    expect(targetBtn, "Inactive Server B roster should render the specific Objective button").toBeDefined();

    // Hold BOTH /api/v1/objectives/state and /api/v1/commodore/list in flight on first-visit Server B
    let releaseObjectivesState: (() => void) | null = null;
    let releaseCommodoreList: (() => void) | null = null;
    serverB.state.interceptRequest = (reqPath) => {
      if (reqPath === "/api/v1/objectives/state") {
        return new Promise<Response>((resolve) => {
          releaseObjectivesState = () => resolve(new Response(JSON.stringify({
            objectives: serverB.state.objectives.map((seed) => makeObjectiveBoardItem(serverB.state, seed)),
            groups: [],
            launch: { available: true },
          }), { status: 200 }));
        });
      }
      if (reqPath === "/api/v1/commodore/list") {
        return new Promise<Response>((resolve) => {
          releaseCommodoreList = () => resolve(new Response(JSON.stringify({
            commodores: [{
              commodoreId: serverB.state.commodoreId,
              alias: serverB.state.commodoreName,
              theaters: [{
                theaterId: serverB.state.theaterId,
                name: `${serverB.state.commodoreName} Theater`,
                status: "available",
                path: `/tmp/${serverB.state.id}/${serverB.state.theaterId}`,
              }],
              run: { phase: "idle", totals: { actions: 0 } },
              openAskCount: 0,
            }],
            order: [serverB.state.commodoreId],
            layout: { sections: [], unsectioned: [serverB.state.commodoreId] },
          }), { status: 200 }));
        });
      }
      return null;
    };

    const countChatSockets = (objectiveId: string, from = 0) =>
      serverB.connection.sockets.slice(from).filter(
        (entry) => entry.kind === "chat" && entry.fields.objectiveId === objectiveId,
      ).length;

    const sw1SocketStart = serverB.connection.sockets.length;
    act(() => { targetBtn!.click(); });
    await flushUi(150);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(releaseObjectivesState).not.toBeNull();
    expect(releaseCommodoreList).not.toBeNull();

    // While objectives/state is still unknown and commodore/list is still pending:
    // 0 sockets for the clicked Objective (no premature AgentChatView) and 0 sockets for latest() Objective
    expect(countChatSockets(BETA_OBJECTIVE_2_ID, sw1SocketStart)).toBe(0);
    expect(countChatSockets(BETA_OBJECTIVE_ID, sw1SocketStart)).toBe(0);

    // Release objectives/state first (commodore/list still in flight): group status settles -> exactly 1 socket for clicked Objective, 0 for other
    act(() => { releaseObjectivesState?.(); });
    await flushUi(200);
    expect(countChatSockets(BETA_OBJECTIVE_2_ID, sw1SocketStart)).toBe(1);
    expect(countChatSockets(BETA_OBJECTIVE_ID, sw1SocketStart)).toBe(0);

    // Release commodore/list so pendingJump consumes: still exactly 1 socket for clicked Objective and 0 for other
    serverB.state.interceptRequest = undefined;
    act(() => { releaseCommodoreList?.(); });
    await flushUi(300);
    expect(countChatSockets(BETA_OBJECTIVE_2_ID, sw1SocketStart)).toBe(1);
    expect(countChatSockets(BETA_OBJECTIVE_ID, sw1SocketStart)).toBe(0);
    expect(getState().activeObjectiveId).toBe(BETA_OBJECTIVE_2_ID);

    // Revisit switch B -> A -> B: board is already settled, clicked Objective stays active with 1 socket and 0 for other
    selectServer("srv-a");
    await flushUi(300);
    const revisitSocketStart = serverB.connection.sockets.length;
    selectServer("srv-b");
    await flushUi(300);
    expect(getState().activeObjectiveId).toBe(BETA_OBJECTIVE_2_ID);
    expect(countChatSockets(BETA_OBJECTIVE_2_ID, revisitSocketStart)).toBe(1);
    expect(countChatSockets(BETA_OBJECTIVE_ID, revisitSocketStart)).toBe(0);
  });

  it("first-visit switch (sw1) to a standalone 1:1 chat settles from unknown to single once objectives/state returns empty", async () => {
    const BETA_SOLO_ID = "f3333333-3333-4333-8333-333333333333";
    const { serverB, shell } = await mountTwoServers(
      {},
      {
        // objectives board does NOT contain BETA_SOLO_ID -> confirmed standalone 1:1 chat
        objectives: [],
        records: [{ id: BETA_SOLO_ID, title: "Beta Solo Chat", updatedAt: 100 }],
        sessions: [{ sessionId: BETA_SOLO_ID, cwdLabel: "beta-solo", live: true }],
      },
    );

    let releaseObjectivesState: (() => void) | null = null;
    serverB.state.interceptRequest = (reqPath) => {
      if (reqPath !== "/api/v1/objectives/state") return null;
      return new Promise<Response>((resolve) => {
        releaseObjectivesState = () => resolve(new Response(JSON.stringify({
          objectives: [],
          groups: [],
          launch: { available: true },
        }), { status: 200 }));
      });
    };

    const startSockets = serverB.connection.sockets.length;
    clickServerChip(root, "Beta Server");
    await flushUi(150);
    expect(root.querySelector(".console-shell")).toBe(shell);
    expect(releaseObjectivesState).not.toBeNull();
    // Waiting while unknown: 0 sockets yet
    expect(serverB.connection.sockets.slice(startSockets).filter((s) => s.kind === "chat")).toHaveLength(0);

    // Once objectives/state settles empty, standalone 1:1 AgentChatView unblocks and opens its chat view
    serverB.state.interceptRequest = undefined;
    act(() => { releaseObjectivesState?.(); });
    await flushUi(300);
    expect(root.querySelector(".agent-chat")).not.toBeNull();
    expect(serverB.connection.sockets.slice(startSockets).some((s) => s.kind === "chat" && s.fields.objectiveId === BETA_SOLO_ID)).toBe(true);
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
