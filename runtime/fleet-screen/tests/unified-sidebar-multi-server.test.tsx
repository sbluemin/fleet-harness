// @vitest-environment jsdom
import { openConsoleMenu } from "./console-menu.js";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UNIFIED_SIDEBAR_HOME,
  UNIFIED_SIDEBAR_PATH,
  type UnifiedSidebarLayout,
} from "@fleet-console/protocol/desktop/console-section";
import { applySidebarCommand, FLEET_SIDEBAR_PATH, fleetSidebarPlacement } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { SIDEBAR_API_PATH, SIDEBAR_CHANNEL, type SidebarCommand } from "@fleet-console/protocol/features/workbench/shared/sidebar";

import { ADMIRAL_DEFAULT_COORDINATES, EMPTY_ADMIRAL_RUN_TOTALS } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { openAdmiralConversation, readAdmiralSnapshot } from "../features/admiral/client/admiral-state.js";
import { equipWorldProp, getWorldStoreSnapshot, suspendTheWorld, unloadAllTheWorlds } from "../features/the-world/client/world-store.js";
import type { ManagedServerState, MountScreen, ServerSetupControls, ServerSetupJob } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { mountScreenForTest } from "../core/client/src/app/mount-screen.js";
import { getServerConsoleState, setServerConnectionState, openObjectiveSearch } from "../core/client/src/integration/store.js";
import { loadFeatureRegistry } from "../core/client/src/integration/feature-registry.js";
import { MachineStage, readFleetCommodores, sendToWorldCommodore } from "../core/client/src/integration/world-fleet.js";
import { getFleetLead } from "../core/client/src/runtime/fleet.js";
import { stopCommodore } from "../features/commodore/client/commodore-state.js";
import { approvalItems } from "../features/execution/client/approval/store.js";
import { getConversationMachine, moveConversation } from "../core/client/src/runtime/conversation-machine.js";
import { useMachine } from "../core/client/src/runtime/machine-scope.js";
import { ACTIVE_CONNECTION_STORAGE_KEY } from "../core/client/src/runtime/screen-storage.js";
import { preloadObjectiveRecordsDesktop } from "../features/workbench/client/workbench.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";
import { refreshCommodoreList, replaceCommodoreList, serverOfCommodore } from "../features/commodore/client/commodore-list.js";
import { openCommanderConversation } from "../features/objectives/client/commanders/commander-navigation.js";
import { requestCommodoreCreate } from "../features/commodore/client/commodore-create-modal.js";
import { batchDoneTargets, dispatchBatchDonePrompt } from "../features/flow/client/command-board-data.js";
import { isCommandBoardOpen, openWholeCommandBoard } from "../features/flow/client/command-board-store.js";
import { closeSettingsModal, openSettingsModal } from "../features/settings/client/settings-door.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOME_COMMODORE_ID = "11111111-1111-4111-8111-111111111111";
const HOME_THEATER_ID = "11111111-2222-4111-8111-111111111111";
const HOME_OBJECTIVE_ID = "11111111-3333-4111-8111-111111111111";

const REMOTE_MACHINE_ID = "rec-macos-27-shared";
const REMOTE_COMMODORE_ID = "22222222-1111-4222-8222-222222222222";
// A deleted Commodore stays out of every list for the rest of the session, so its id is not reused below.
const DELETED_COMMODORE_ID = "66666666-1111-4222-8222-666666666666";
const GONE_COMMODORE_ID = "55555555-1111-4222-8222-555555555555";
const REMOTE_THEATER_ID = "22222222-2222-4222-8222-222222222222";
const REMOTE_OBJECTIVE_ID = "22222222-3333-4222-8222-222222222222";

// Mirrors real Windows Desktop: opaque connectionId ("wsl-<recordId>") differs from
// canary 042ee2884 consoleIdOf (raw WslConsoleRecord.id, no "wsl:" prefix).
const WSL_CONNECTION_ID = "wsl-7f49db58-abcd";
const WSL_MACHINE_ID = "7f49db58-abcd";
const WSL_COMMODORE_ID = "33333333-1111-4333-8333-333333333333";
const WSL_THEATER_ID = "33333333-2222-4333-8333-333333333333";
const WSL_OBJECTIVE_ID = "33333333-3333-4333-8333-333333333333";

interface CapturedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

interface FakeUnifiedServerSeed {
  readonly id: string;
  readonly machineId?: string;
  readonly kind: "home" | "remote";
  /** Defaults to a machine of this fleet (WSL by id, otherwise SSH). "remote" is another fleet, reached by an access link. */
  readonly fleetId?: string;
  readonly accessPath?: "wsl" | "ssh" | "remote";
  readonly label: string;
  readonly status?: "open" | "connecting" | "reconnecting" | "closed" | "unauthorized" | "incompatible";
  readonly commodores: readonly {
    readonly id: string;
    readonly name: string;
    readonly theaterId: string;
    readonly objectiveId: string;
    readonly preview?: string;
  }[];
  readonly initialUnifiedLayout?: UnifiedSidebarLayout | null;
  /** `whole`: up to 1.390.0, only whole layouts. `none`: from before the fleet's placement, only the Console's own sidebar. */
  readonly oldCore?: "whole" | "none";
  readonly unifiedGetStatus?: () => number;
  readonly includeRemoteAccess?: boolean;
  /** HTTP status of the next commodore/list answer (defaults to 200). */
  readonly commodoreListStatus?: () => number;
  /** This Console's own Admiral says this. */
  readonly admiralSays?: string;
  /** Boards and records of the seeded Commodores. Records wait for `recordsReady` when it is given. */
  readonly objectives?: readonly { readonly commodoreId: string; readonly id: string; readonly title: string }[];
  readonly recordsReady?: Promise<void>;
  readonly taskforce?: { readonly id: string; readonly name: string };
}

function makeFakeServer(seed: FakeUnifiedServerSeed): {
  readonly connection: FakeServerConnection;
  readonly captured: CapturedRequest[];
  readonly savedLayouts: UnifiedSidebarLayout[];
  getStoredLayout: () => UnifiedSidebarLayout | null;
  /** Another screen changed it. */
  setStoredLayout: (layout: UnifiedSidebarLayout) => void;
} {
  const captured: CapturedRequest[] = [];
  const savedLayouts: UnifiedSidebarLayout[] = [];
  let storedLayout: UnifiedSidebarLayout | null = seed.initialUnifiedLayout ?? null;
  const layoutPath = seed.kind === "home" ? UNIFIED_SIDEBAR_PATH : FLEET_SIDEBAR_PATH;
  let created = 0;
  const readLayout = () => storedLayout ?? { v: 1 as const, seeded: true, sections: [], membership: [], order: commodores.map((c) => ({ consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: c.id })), unsectionedCollapsed: false };
  const save = (layout: UnifiedSidebarLayout) => { storedLayout = layout; savedLayouts.push(layout); };

  const commodores = [...seed.commodores];
  const objectives = [...seed.objectives ?? []];
  const boardObjective = (item: { readonly commodoreId: string; readonly id: string; readonly title: string }) => ({
    ...item, theaterId: "th", createdAt: 1, archived: false, hasSession: true, recorded: true, removed: null, done: null, executionMode: "members",
    commander: { sessionName: item.id, model: null, effort: null, started: true }, note: "", attachments: [], results: [], planning: false, criteriaOpen: false,
    dueDate: null, today: false, addedBy: null, requestSource: { kind: "direct" }, commenced: true, stoppedAt: null, awaitingHandoff: false, awaitingReview: false, handoff: null,
    extensions: [], extensionActive: false, criteria: [], criteriaProposals: [], members: [], missions: [], decisions: [], consultations: [], followups: [], followupBatches: [], personHolds: [], merged: [],
  });
  let createdSeq = 0;

  const buildCommodoreList = () => commodores.map((c) => ({
    commodoreId: c.id,
    alias: c.name,
    theaters: [{
      theaterId: c.theaterId,
      name: `${c.name} Theater`,
      status: "available",
      path: `/tmp/${seed.id}/${c.theaterId}`,
    }],
    run: { phase: "idle", totals: { actions: 0 } },
    openAskCount: 0,
  }));

  const connection = createFakeServerConnection({
    id: seed.id,
    ...(seed.machineId !== undefined ? { machineId: seed.machineId } : {}),
    ...(seed.fleetId !== undefined ? { fleetId: seed.fleetId } : {}),
    kind: seed.kind,
    accessPath: seed.accessPath ?? (seed.kind === "home" ? "loopback" : seed.id === WSL_CONNECTION_ID ? "wsl" : "ssh"),
    label: seed.label,
    status: seed.status ?? "open",
    onRequest: (reqPath, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? init.body : "";
      captured.push({ method, path: reqPath, body });

      if (reqPath.split("?")[0] === UNIFIED_SIDEBAR_PATH || reqPath === FLEET_SIDEBAR_PATH) {
        const overrideStatus = method === "GET" ? seed.unifiedGetStatus?.() ?? 200 : 200;
        if (overrideStatus !== 200) return new Response(JSON.stringify({ error: "temporary_unavailable" }), { status: overrideStatus });
        if (reqPath.split("?")[0] !== layoutPath || seed.oldCore === "none") return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        const wrote = method === "POST" ? JSON.parse(body) as { layout?: UnifiedSidebarLayout; revision?: string; command?: SidebarCommand } : null;
        if (seed.oldCore === "whole") {
          if (wrote && !wrote.layout) return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
          if (wrote?.layout) save(wrote.layout);
          return new Response(JSON.stringify({ v: 1, layout: storedLayout }), { status: 200 });
        }
        const answer = (status = 200) => new Response(JSON.stringify(seed.kind === "home" ? { v: 1, layout: readLayout(), revision: JSON.stringify(readLayout()) } : fleetSidebarPlacement(readLayout())), { status });
        if (wrote?.layout) {
          if (wrote.revision !== JSON.stringify(readLayout())) return answer(409);
          save(wrote.layout);
        } else if (wrote) {
          const next = wrote.command && applySidebarCommand(readLayout(), wrote.command, () => `created-${++created}`);
          if (!next) return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
          save(next);
        }
        return answer();
      }
      if (reqPath === SIDEBAR_API_PATH && method === "POST") {
        const next = applySidebarCommand(readLayout(), JSON.parse(body) as SidebarCommand, () => `created-${++created}`);
        if (!next) return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
        save(next);
        const { order, ...sidebarLayout } = fleetSidebarPlacement(next);
        return new Response(JSON.stringify({ commodores: buildCommodoreList(), order, sidebarLayout }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/roster" || reqPath === "/api/v1/console-roster") {
        return new Response(JSON.stringify({
          v: 1,
          more: 0,
          sections: [],
          ...(seed.taskforce ? { taskforces: [{ ...seed.taskforce, topic: "Topic", members: [], lastSeq: 0, counts: { person: 0, commodore: 0 }, judging: [] }] } : {}),
          commodores: commodores.map((c) => ({
            id: c.id,
            name: c.name,
            run: "quiet",
            preview: c.preview ?? `Ready on ${seed.label}`,
            look: { base: 1, tone: "teal" },
            commanders: [],
          })),
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/create" && method === "POST") {
        createdSeq += 1;
        let alias = `Created ${createdSeq}`;
        try { alias = (JSON.parse(body) as { alias?: string }).alias ?? alias; } catch { /* ignore */ }
        const newId = `44444444-${String(createdSeq).padStart(4, "0")}-4444-8444-444444444444`;
        commodores.push({ id: newId, name: alias, theaterId: `th-${newId}`, objectiveId: `obj-${newId}` });
        return new Response(JSON.stringify({ commodoreId: newId }), { status: 200 });
      }
      if (reqPath === "/api/v1/settings/global") {
        return new Response(JSON.stringify({
          consolePortMode: "dynamic",
          consoleStaticPort: null,
          seenFeatureTours: ["commissioning", "taskforce"],
          theme: "dark",
          language: "en",
          ...(seed.admiralSays !== undefined ? { experiments: { admiral: true, theWorld: false } } : {}),
          ...(seed.includeRemoteAccess ? {
            remoteAccess: {
              enabled: false,
              publicEndpointEnabled: false,
              listenAddress: "",
              advertisedHost: "",
              listenPort: { mode: "auto", value: 52000 },
              advertisedPort: { mode: "auto", value: 52000 },
              acknowledgment: null,
            },
          } : {}),
        }), { status: 200 });
      }
      if (seed.admiralSays !== undefined && reqPath === "/api/v1/admiral/state") {
        return new Response(JSON.stringify({
          enabled: true, language: "en", reportLevel: "milestones", coordinates: null, defaults: ADMIRAL_DEFAULT_COORDINATES,
          star: { state: "idle", activeTasks: 0, attentionCount: 0, updatedAt: 1 }, run: { phase: "idle", totals: EMPTY_ADMIRAL_RUN_TOTALS },
          routines: [], tasks: [], historyCount: 0, lastAcknowledgedAt: 0, delegations: [], activity: [], commodores: [], clearedThrough: 0, updatedAt: 1,
        }), { status: 200 });
      }
      if (seed.admiralSays !== undefined && reqPath === "/api/v1/admiral/transcript") {
        return new Response(JSON.stringify({ entries: [{ kind: "text", seq: 1, at: 1, text: seed.admiralSays }], hasMore: false, clearedThrough: 0 }), { status: 200 });
      }
      if (reqPath === "/api/v1/access-links") {
        return new Response(JSON.stringify({
          listener: { listening: false, origin: null, lastError: null },
          publicReachability: "unverified",
          rejectedJoins: { count: 0, lastAt: null },
          fingerprint: null,
          links: [],
          devices: [],
          interfaces: [],
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/list") {
        const listStatus = seed.commodoreListStatus?.() ?? 200;
        if (listStatus !== 200) return new Response(JSON.stringify({ error: "temporary_unavailable" }), { status: listStatus });
        return new Response(JSON.stringify({
          commodores: buildCommodoreList(),
          order: commodores.map((c) => c.id),
          ...(seed.oldCore === "none" ? { sidebarLayout: fleetSidebarPlacement(readLayout()), order: fleetSidebarPlacement(readLayout()).order } : {}),
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/state") {
        let requestedId = "";
        try { requestedId = (JSON.parse(body) as { commodoreId?: string }).commodoreId ?? ""; } catch { /* ignore */ }
        const matched = commodores.find((c) => c.id === requestedId);
        if (!matched) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        return new Response(JSON.stringify({
          commodoreId: matched.id,
          theaterIds: [matched.theaterId],
          enabled: true,
          active: true,
          boardReady: true,
          defaults: { backend: "claude", model: null, effort: null },
          run: { phase: "idle", totals: { actions: 0 } },
          asks: { open: 0, objectives: {} },
          state: {
            alias: matched.name,
            asks: [],
            theaters: [{
              theaterId: matched.theaterId,
              name: `${matched.name} Theater`,
              status: "available",
              path: `/tmp/${seed.id}/${matched.theaterId}`,
            }],
            routines: [],
          },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/delete-preview") {
        const row = commodores.find((c) => c.id === (JSON.parse(body) as { commodoreId: string }).commodoreId);
        if (!row) return new Response(JSON.stringify({ error: "unknown_commodore" }), { status: 404 });
        return new Response(JSON.stringify({
          commodore: { theaters: [] }, confirmationAlias: row.name, objectives: { total: 0, active: 0, archived: 0 },
          memoryEntries: 0, runningSessions: 0, activeTurn: false, legacyWarning: false, diskBytes: 0, diskBytesTruncated: false,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/delete") {
        const at = commodores.findIndex((c) => c.id === (JSON.parse(body) as { commodoreId: string }).commodoreId);
        if (at >= 0) commodores.splice(at, 1);
        return new Response(JSON.stringify({ deleted: true, warnings: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/world") {
        const { commodoreId, ...world } = JSON.parse(body) as { commodoreId: string };
        return new Response(JSON.stringify({ commodoreId, state: { world }, changed: true }), { status: 200 });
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
        const { commodoreId } = JSON.parse(body) as { commodoreId: string };
        return new Response(JSON.stringify({ objectives: objectives.filter((item) => item.commodoreId === commodoreId).map(boardObjective), launch: { available: true } }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/objective/get") {
        const found = objectives.find((item) => item.id === (JSON.parse(body) as { objectiveId: string }).objectiveId);
        return found ? new Response(JSON.stringify({ objective: boardObjective(found) }), { status: 200 }) : new Response(JSON.stringify({ error: "unknown_objective" }), { status: 404 });
      }
      if (reqPath.endsWith("/archive") && method === "POST") {
        const id = reqPath.split("/").at(-2)!;
        const at = objectives.findIndex((item) => item.id === id);
        if (at >= 0) objectives.splice(at, 1);
        return new Response(JSON.stringify({ rootObjectiveId: id, objectiveIds: [id], archivedAt: 1, revision: 1 }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/taskforce/list") {
        return new Response(JSON.stringify({ taskforces: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records/archive") {
        return new Response(JSON.stringify({ entries: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records") {
        const list = () => new Response(JSON.stringify({ objectiveRecords: objectives.map(({ id, commodoreId, title }) => ({
          id, commodoreId, theaterId: "th", title, ts: { createdAt: 1, updatedAt: 1 }, sessions: [],
        })) }), { status: 200 });
        return seed.recordsReady ? seed.recordsReady.then(list) : list();
      }
      if (reqPath === "/api/v1/agent/state") {
        return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/sessions") {
        return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/approvals/list") {
        return new Response(JSON.stringify({ requests: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/status") {
        return new Response(JSON.stringify({ name: seed.label, workspaces: 1 }), { status: 200 });
      }
      if (reqPath === "/api/v1/avatars") {
        return new Response(JSON.stringify({ ok: true, avatars: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  return {
    connection,
    captured,
    savedLayouts,
    getStoredLayout: () => storedLayout,
    setStoredLayout: (layout) => { storedLayout = layout; },
  };
}

function setManagedStates(
  managed: NonNullable<ReturnType<typeof createFakeScreenSlots>["managed"]>,
  entries: ReadonlyArray<readonly [string, ManagedServerState]>,
): void {
  managed.states.set(new Map(entries));
}

function installDomStubs(): () => void {
  const prevGetAnimations = document.getAnimations;
  const prevRangeRect = Range.prototype.getBoundingClientRect;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;
  const prevScrollIntoView = Element.prototype.scrollIntoView;
  const prevGetContext = HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  Element.prototype.scrollIntoView = () => {};
  HTMLCanvasElement.prototype.getContext = ((contextId: string) => {
    if (contextId !== "2d") return null;
    return {
      clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, closePath() {},
      moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, save() {}, restore() {},
      scale() {}, translate() {}, setTransform() {}, drawImage() {},
      createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData() {}, createImageData: () => ({ data: new Uint8ClampedArray(4) }),
      font: "", fillStyle: "", strokeStyle: "", textBaseline: "alphabetic", globalAlpha: 1,
      canvas: { width: 64, height: 64 },
    };
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  if (typeof globalThis.CSS === "undefined" || typeof globalThis.CSS.escape !== "function") {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/([^\w-])/gu, "\\$1") });
  }
  URL.createObjectURL = () => "blob:http://localhost/fake";
  URL.revokeObjectURL = () => {};
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("EventSource", class {
    readyState = 1;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    addEventListener() {}
    removeEventListener() {}
    close() {}
  });
  return () => {
    if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
    else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
    Range.prototype.getBoundingClientRect = prevRangeRect;
    Element.prototype.scrollIntoView = prevScrollIntoView;
    HTMLCanvasElement.prototype.getContext = prevGetContext;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  };
}

async function flushUi(ms = 400): Promise<void> {
  await act(async () => {
    await preloadObjectiveRecordsDesktop();
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The one row whose conversation is open. */
/** The machine's row on the shared machine page in the center. */
const machineRow = (serverId: string) => document.querySelector<HTMLElement>(`[data-stage-view-id="machines"] .machines-row[data-server-id="${serverId}"]`);

function currentRow(): string | undefined {
  const rows = document.querySelectorAll<HTMLElement>("aside.objective-records-side-bar .side-bar-theater-section--active");
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0]?.dataset.commodoreId;
}

describe("unified Desktop sidebar across connected servers (ext3 regression)", () => {
  let root: HTMLDivElement;
  let activeHandle: ReturnType<MountScreen> | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    activeHandle = null;
    window.history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    restoreDom = installDomStubs();
    resetRegisteredServerBootHooksForTest();
  });

  afterEach(() => {
    act(() => { closeSettingsModal(); });
    if (activeHandle) {
      const handle = activeHandle;
      activeHandle = null;
      act(() => { handle.unmount(); });
    }
    delete (window as { __ext3DocMarker?: string }).__ext3DocMarker;
    restoreDom?.();
    restoreDom = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    root.remove();
  });

  it("renders home, remote, and WSL commodores inside the existing home unifiedSidebar section with no server headers, naming a machine only when it is off or a name repeats", async () => {
    const existingLayout: UnifiedSidebarLayout = {
      v: 1,
      seeded: true,
      sections: [
        { id: "sec-fleet", name: "플릿", collapsed: false },
        { id: "sec-meta", name: "플릿 메타", collapsed: false },
      ],
      membership: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID, sectionId: "sec-fleet" },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID, sectionId: "sec-fleet" },
        { consoleId: WSL_MACHINE_ID, commodoreId: WSL_COMMODORE_ID, sectionId: "sec-fleet" },
      ],
      order: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID },
        { consoleId: WSL_MACHINE_ID, commodoreId: WSL_COMMODORE_ID },
      ],
      unsectionedCollapsed: false,
    };

    const homeServer = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: existingLayout,
    });
    const remoteServer = makeFakeServer({
      id: REMOTE_MACHINE_ID,
      machineId: REMOTE_MACHINE_ID,
      kind: "remote",
      label: "macos-27.shared",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "토리 (Mac)", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }],
    });
    const wslServer = makeFakeServer({
      id: WSL_CONNECTION_ID,
      machineId: WSL_MACHINE_ID,
      kind: "remote",
      label: "Ubuntu",
      commodores: [{ id: WSL_COMMODORE_ID, name: "도리 (WSL)", theaterId: WSL_THEATER_ID, objectiveId: WSL_OBJECTIVE_ID }],
    });

    const bundle = createFakeScreenSlots({
      connections: [homeServer.connection, remoteServer.connection, wslServer.connection],
      home: homeServer.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    bundle.managed!.targets.set(["home", WSL_CONNECTION_ID]);

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(600);

    // No server-header split in Desktop multi-server mode.
    expect(root.querySelector("[data-server-section]")).toBeNull();

    // Existing section "플릿" contains all three commodores directly.
    const fleetSection = root.querySelector<HTMLElement>('[data-sidebar-section="sec-fleet"]');
    expect(fleetSection).not.toBeNull();
    const homeRow = fleetSection!.querySelector<HTMLElement>(`[data-commodore-id="${HOME_COMMODORE_ID}"]`);
    const remoteRow = fleetSection!.querySelector<HTMLElement>(`[data-commodore-id="${REMOTE_COMMODORE_ID}"]`);
    const wslRow = fleetSection!.querySelector<HTMLElement>(`[data-commodore-id="${WSL_COMMODORE_ID}"]`);
    expect(homeRow).not.toBeNull();
    expect(remoteRow).not.toBeNull();
    expect(wslRow).not.toBeNull();

    // Rows from SSH and WSL machines carry a machine chip; this computer's do not.
    expect(homeRow!.querySelector(".unified-machine-chip")).toBeNull();
    expect(remoteRow!.querySelector(".unified-machine-chip")?.textContent).toContain("macos-27.shared");
    expect(wslRow!.querySelector(".unified-machine-chip")?.textContent).toContain("Ubuntu");
    // An off machine keeps its rows and says so in the chip.
    act(() => { wslServer.connection.status.set("closed"); });
    await flushUi(300);
    const offChip = root.querySelector<HTMLButtonElement>(`[data-commodore-id="${WSL_COMMODORE_ID}"] .unified-machine-chip`);
    expect(offChip?.textContent).toContain("Ubuntu");
    act(() => offChip!.click());
    await flushUi(100);
    expect(machineRow(WSL_CONNECTION_ID)).not.toBeNull();
    // Stable desktop machineId prevented duplicate WSL rows under the opaque connection id.
    expect(root.querySelectorAll(`[data-commodore-id="${WSL_COMMODORE_ID}"]`)).toHaveLength(1);
    const leakedOpaqueId = homeServer.savedLayouts.some((saved) =>
      saved.order.some((row) => row.consoleId === WSL_CONNECTION_ID),
    );
    expect(leakedOpaqueId).toBe(false);
  });

  it("persists section moves, collapse, reorder, and remote commodore creation via home POST /api/v1/desktop/unified-sidebar, switches zero-reload, and preserves membership when remote stops", async () => {
    const existingLayout: UnifiedSidebarLayout = {
      v: 1,
      seeded: true,
      sections: [
        { id: "sec-fleet", name: "플릿", collapsed: false },
        { id: "sec-meta", name: "플릿 메타", collapsed: false },
      ],
      membership: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID, sectionId: "sec-fleet" },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID, sectionId: "sec-fleet" },
      ],
      order: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID },
      ],
      unsectionedCollapsed: false,
    };

    const homeServer = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: existingLayout,
    });
    const remoteServer = makeFakeServer({
      id: REMOTE_MACHINE_ID,
      machineId: REMOTE_MACHINE_ID,
      kind: "remote",
      label: "macos-27.shared",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "토리 (Mac)", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }],
    });

    const bundle = createFakeScreenSlots({
      connections: [homeServer.connection, remoteServer.connection],
      home: homeServer.connection,
      withWindow: true,
      withManage: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(600);

    // 1. Move remote commodore from "플릿" to "플릿 메타" via row menu -> Move-to-section submenu.
    const remoteRowBefore = root.querySelector<HTMLElement>(`[data-sidebar-section="sec-fleet"] [data-commodore-id="${REMOTE_COMMODORE_ID}"]`);
    expect(remoteRowBefore).not.toBeNull();
    const rowHead = remoteRowBefore!.querySelector<HTMLElement>(".side-bar-theater-header");
    expect(rowHead).not.toBeNull();
    act(() => { rowHead!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 80 })); });
    await flushUi(100);

    const submenuTrigger = document.querySelector<HTMLButtonElement>('[role="menu"] [aria-haspopup="menu"]');
    expect(submenuTrigger).not.toBeNull();
    act(() => { submenuTrigger!.click(); });
    await flushUi(100);

    const moveBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-section-submenu] [role="menuitemradio"]')]
      .find((btn) => btn.textContent?.includes("플릿 메타"));
    expect(moveBtn).toBeDefined();
    act(() => { moveBtn!.click(); });
    await flushUi(300);

    // Home received POST /api/v1/desktop/unified-sidebar with updated membership; remote received 0.
    expect(homeServer.savedLayouts.length).toBeGreaterThanOrEqual(1);
    expect(homeServer.savedLayouts.at(-1)!.membership.find((m) => m.consoleId === REMOTE_MACHINE_ID && m.commodoreId === REMOTE_COMMODORE_ID)?.sectionId).toBe("sec-meta");
    expect(remoteServer.captured.filter((r) => r.path.startsWith(UNIFIED_SIDEBAR_PATH))).toHaveLength(0);
    expect(root.querySelector(`[data-sidebar-section="sec-meta"] [data-commodore-id="${REMOTE_COMMODORE_ID}"]`)).not.toBeNull();

    // 2. Collapse "플릿" and reorder "플릿 메타" up -> both persist via home POST in serial order.
    const savesBeforeCollapse = homeServer.savedLayouts.length;
    const fleetHead = root.querySelector<HTMLButtonElement>('[data-sidebar-section="sec-fleet"] .workbench-sidebar-section-head');
    expect(fleetHead).not.toBeNull();
    act(() => { fleetHead!.click(); });
    await flushUi(200);
    expect(homeServer.savedLayouts.length).toBeGreaterThan(savesBeforeCollapse);
    expect(homeServer.savedLayouts.at(-1)!.sections.find((s) => s.id === "sec-fleet")?.collapsed).toBe(true);

    const metaHead = root.querySelector<HTMLButtonElement>('[data-sidebar-section="sec-meta"] .workbench-sidebar-section-head');
    expect(metaHead).not.toBeNull();
    act(() => { metaHead!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 80 })); });
    await flushUi(100);
    const moveUpBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')]
      .find((btn) => /move up|위로/i.test(btn.textContent ?? ""));
    expect(moveUpBtn).toBeDefined();
    act(() => { moveUpBtn!.click(); });
    await flushUi(200);
    expect(homeServer.savedLayouts.at(-1)!.sections.map((s) => s.id)).toEqual(["sec-meta", "sec-fleet"]);
    // Re-expand "플릿" so home row is clickable below.
    act(() => { root.querySelector<HTMLButtonElement>('[data-sidebar-section="sec-fleet"] .workbench-sidebar-section-head')!.click(); });
    await flushUi(200);

    // 3. Create a new commodore on the remote machine -> remote create + home POST unified-sidebar.
    const savesBeforeCreate = homeServer.savedLayouts.length;
    act(() => { requestCommodoreCreate(); });
    await flushUi(100);
    const machineSelectBtn = document.querySelector<HTMLButtonElement>(".commodore-create-machine button");
    expect(machineSelectBtn).not.toBeNull();
    act(() => { machineSelectBtn!.click(); });
    await flushUi(100);
    const remoteOption = [...document.querySelectorAll<HTMLElement>('.commodore-create-machine-popup [role="option"]')]
      .find((opt) => opt.textContent?.includes("macos-27.shared"));
    expect(remoteOption).toBeDefined();
    act(() => { remoteOption!.click(); });
    await flushUi(100);
    const nameInput = document.querySelector<HTMLInputElement>("input.commodore-create-name");
    expect(nameInput).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(nameInput!, "새 원격 사령관");
      nameInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submitBtn = document.querySelector<HTMLButtonElement>(".commodore-create-foot .fc-btn--primary");
    expect(submitBtn).not.toBeNull();
    act(() => { submitBtn!.click(); });
    await flushUi(400);
    expect(remoteServer.captured.some((req) => req.method === "POST" && req.path === "/api/v1/commodore/create")).toBe(true);
    expect(homeServer.savedLayouts.length).toBeGreaterThan(savesBeforeCreate);
    expect(homeServer.savedLayouts.at(-1)!.order.some((row) => row.consoleId === REMOTE_MACHINE_ID && row.commodoreId !== REMOTE_COMMODORE_ID)).toBe(true);

    // 4. Click remote commodore -> opens it at once with zero reload; click home -> opens that one, zero reload.
    (window as { __ext3DocMarker?: string }).__ext3DocMarker = "no-reload-alive";
    const activateRemote = root.querySelector<HTMLButtonElement>(
      `[data-commodore-id="${REMOTE_COMMODORE_ID}"] .side-bar-theater-activate`,
    );
    expect(activateRemote).not.toBeNull();
    act(() => { activateRemote!.click(); });
    await flushUi(600);

    expect((window as { __ext3DocMarker?: string }).__ext3DocMarker).toBe("no-reload-alive");
    expect(remoteServer.captured.some((req) => req.path === "/api/v1/commodore/state" && req.body.includes(REMOTE_COMMODORE_ID))).toBe(true);
    const activeRemoteRow = root.querySelector<HTMLElement>(`[data-commodore-id="${REMOTE_COMMODORE_ID}"]`);
    expect(activeRemoteRow?.classList.contains("side-bar-theater-section--active")).toBe(true);

    const activateHome = root.querySelector<HTMLButtonElement>(
      `[data-commodore-id="${HOME_COMMODORE_ID}"] .side-bar-theater-activate`,
    );
    expect(activateHome).not.toBeNull();
    act(() => { activateHome!.click(); });
    await flushUi(600);
    expect((window as { __ext3DocMarker?: string }).__ext3DocMarker).toBe("no-reload-alive");
    expect(currentRow()).toBe(HOME_COMMODORE_ID);
    // Each machine was only ever asked about its own Commodore.
    expect(homeServer.captured.some((req) => req.path === "/api/v1/commodore/state" && req.body.includes(REMOTE_COMMODORE_ID))).toBe(false);

    // 5. Remote disconnects (reconnecting): remote rows stay dimmed with the machine named, and saved section membership survives. The app menu lists no consoles.
    act(() => { remoteServer.connection.status.set("reconnecting"); });
    await flushUi(300);
    const dimmedRow = root.querySelector<HTMLElement>(`[data-commodore-id="${REMOTE_COMMODORE_ID}"]`);
    expect(dimmedRow?.classList.contains("is-unified-dim")).toBe(true);
    expect(dimmedRow?.querySelector(".unified-machine-chip")?.textContent).toContain("macos-27.shared");
    expect(openConsoleMenu(root).querySelectorAll('[role="menuitemradio"]')).toHaveLength(0);
    expect(homeServer.getStoredLayout()?.membership.find((m) => m.consoleId === REMOTE_MACHINE_ID && m.commodoreId === REMOTE_COMMODORE_ID)?.sectionId).toBe("sec-meta");

    // Remote recovers -> row returns to "플릿 메타" automatically and the notice disappears.
    act(() => { remoteServer.connection.status.set("open"); });
    await flushUi(600);
    expect(root.querySelector(`[data-sidebar-section="sec-meta"] [data-commodore-id="${REMOTE_COMMODORE_ID}"]`)).not.toBeNull();
    expect(root.querySelector(`.unified-machine-notice[data-server-id="${REMOTE_MACHINE_ID}"]`)).toBeNull();
  });

  it("offers one row menu on every machine, sends its commands to the row's own machine, and holds them back while that machine is off", async () => {
    const homeServer = makeFakeServer({
      id: "home", machineId: UNIFIED_SIDEBAR_HOME, kind: "home", label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Same Name", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
    });
    const remoteServer = makeFakeServer({
      id: REMOTE_MACHINE_ID, machineId: REMOTE_MACHINE_ID, kind: "remote", label: "build-box",
      commodores: [
        { id: DELETED_COMMODORE_ID, name: "Same Name", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID },
        { id: GONE_COMMODORE_ID, name: "Other", theaterId: "th-other", objectiveId: "obj-other" },
      ],
    });
    const bundle = createFakeScreenSlots({
      connections: [homeServer.connection, remoteServer.connection], home: homeServer.connection,
      withWindow: true, withManage: true, popupRoot: document.body, routeBase: "", storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(600);

    const openRowMenu = async (id: string) => {
      const head = root.querySelector<HTMLElement>(`[data-commodore-id="${id}"] .side-bar-theater-header`)!;
      act(() => { head.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 80 })); });
      await flushUi(100);
      return [...document.querySelectorAll<HTMLButtonElement>('[data-section-menu] > button, [data-section-menu] > div > button')];
    };
    const closeMenu = async () => {
      act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      await flushUi(100);
    };
    const labels = (items: readonly HTMLButtonElement[]) => items.map((item) => item.textContent);

    const homeItems = labels(await openRowMenu(HOME_COMMODORE_ID));
    expect(homeItems).toContain("Delete commodore");
    await closeMenu();

    remoteServer.connection.status.set("closed");
    await flushUi(300);
    const offItems = await openRowMenu(DELETED_COMMODORE_ID);
    expect(labels(offItems)).toEqual(homeItems);
    expect(labels(offItems.filter((item) => item.disabled))).toEqual(["Commodore settings", "Add Theater", "Delete commodore"]);
    await closeMenu();

    remoteServer.connection.status.set("open");
    await flushUi(600);
    const remoteItems = await openRowMenu(DELETED_COMMODORE_ID);
    expect(labels(remoteItems)).toEqual(homeItems);
    expect(remoteItems.some((item) => item.disabled)).toBe(false);

    // These Consoles predate rooms shared across machines, so the room belongs on the row's own machine.
    act(() => { remoteItems.find((item) => /task ?force/iu.test(item.textContent ?? ""))!.click(); });
    await flushUi(300);
    expect([...document.querySelectorAll(".taskforce-dialog .taskforce-member strong")].map((name) => name.textContent)).toEqual(["Same Name"]);
    await closeMenu();

    const deleteItem = (await openRowMenu(DELETED_COMMODORE_ID)).find((item) => item.textContent === "Delete commodore")!;
    act(() => { deleteItem.click(); });
    await flushUi(300);
    const dialog = () => document.querySelector<HTMLElement>(".commodore-delete")!;
    expect(dialog().textContent).toContain("build-box");
    act(() => { [...dialog().querySelectorAll<HTMLButtonElement>("footer button")].at(-1)!.click(); });
    await flushUi(100);
    const input = dialog().querySelector<HTMLInputElement>(".commodore-delete-input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Same Name");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => { dialog().querySelector<HTMLButtonElement>(".commodore-delete-confirm")!.click(); });
    await flushUi(1_500);

    const deletes = (server: typeof homeServer) => server.captured.filter((request) => request.path.startsWith("/api/v1/commodore/delete"));
    expect(deletes(homeServer)).toEqual([]);
    const removed = deletes(remoteServer).filter((request) => request.path === "/api/v1/commodore/delete");
    expect(removed.map((request) => (JSON.parse(request.body) as { commodoreId: string }).commodoreId)).toEqual([DELETED_COMMODORE_ID]);
    expect(document.querySelector(".commodore-delete")).toBeNull();
    expect(root.querySelector(`[data-commodore-id="${DELETED_COMMODORE_ID}"]`)).toBeNull();
    expect(root.querySelector(`[data-commodore-id="${HOME_COMMODORE_ID}"]`)).not.toBeNull();
  });

  it("opens any machine's objective at once, marks only that one, archives it where it lives, and keeps every machine's rooms after a reload", async () => {
    // Wide enough that the open conversation does not fold the sidebar to its narrow column.
    vi.stubGlobal("innerWidth", 2_400);
    let recordsArrive!: () => void;
    const recordsReady = new Promise<void>((resolve) => { recordsArrive = resolve; });
    const home = makeFakeServer({ id: "home", kind: "home", label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      objectives: [{ commodoreId: HOME_COMMODORE_ID, id: HOME_OBJECTIVE_ID, title: "Home goal" }] });
    const ssh = makeFakeServer({ id: "ssh-box", kind: "remote", label: "build-box",
      commodores: [{ id: WSL_COMMODORE_ID, name: "SSH Commodore", theaterId: WSL_THEATER_ID, objectiveId: WSL_OBJECTIVE_ID }],
      objectives: [{ commodoreId: WSL_COMMODORE_ID, id: WSL_OBJECTIVE_ID, title: "SSH goal" }], recordsReady,
      // The machine tells its room in the roster, and its own list has not caught up.
      taskforce: { id: "room-1", name: "SSH room" } });
    const bundle = createFakeScreenSlots({
      connections: [home.connection, ssh.connection], home: home.connection,
      withWindow: true, withManage: true, withPages: true, popupRoot: document.body, routeBase: "", storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(600);
    const sshServer = () => serverOfCommodore(WSL_COMMODORE_ID)!;
    const goal = (id: string) => root.querySelector<HTMLButtonElement>(`[data-side-bar-chip-id="${id}"] .side-bar-cluster-row-main`);
    const marked = () => [...root.querySelectorAll(".side-bar-cluster-row--active .side-bar-cluster-row-title")].map((title) => title.textContent);
    expect(root.querySelector('[data-commodore-id="taskforce:room-1"]')?.textContent).toContain("SSH room");

    // Before the machine's records arrive the goal waits in the stage, and opens when they do.
    act(() => { openCommanderConversation(WSL_COMMODORE_ID, WSL_OBJECTIVE_ID); });
    await flushUi(100);
    expect(getServerConsoleState(sshServer()).activeObjectiveId).toBeNull();
    recordsArrive();
    await flushUi(600);
    expect(getServerConsoleState(sshServer()).activeObjectiveId).toBe(WSL_OBJECTIVE_ID);
    expect(marked()).toEqual(["SSH goal"]);

    // The sidebar's browser belongs to the open conversation, so it opens on that conversation's machine.
    const browserOpensOn = () => {
      act(() => { root.querySelector<HTMLButtonElement>('[data-testid="side-bar-browser-entry"]')!.click(); });
      return bundle.pages!.openedWindows.at(-1)?.connectionId;
    };
    expect(browserOpensOn()).toBe("ssh-box");

    // Another machine's Commodore opens and takes the only mark along.
    act(() => { root.querySelector<HTMLButtonElement>(`[data-commodore-id="${HOME_COMMODORE_ID}"] .side-bar-theater-activate`)!.click(); });
    await flushUi(300);
    act(() => { goal(HOME_OBJECTIVE_ID)!.click(); });
    await flushUi(300);
    expect(marked()).toEqual(["Home goal"]);
    expect(browserOpensOn()).toBe("home");
    expect(getServerConsoleState(sshServer()).activeObjectiveId).toBeNull();

    // Archiving another machine's open goal goes to the machine it lives on.
    act(() => { goal(WSL_OBJECTIVE_ID)!.click(); });
    await flushUi(300);
    act(() => { openObjectiveSearch("archive"); });
    const archiveCommand = () => document.querySelector<HTMLButtonElement>(`[id^="objective-search-option-command-archive-objectiveRecord-"]`);
    await vi.waitFor(async () => { await flushUi(20); expect(archiveCommand()).not.toBeNull(); });
    act(() => { archiveCommand()!.click(); });
    await flushUi(300);
    const archives = (server: typeof home) => server.captured.filter(({ method, path }) => method === "POST" && path.endsWith("/archive")).map(({ path }) => path.split("/").at(-2));
    expect(archives(ssh)).toEqual([WSL_OBJECTIVE_ID]);
    expect(archives(home)).toEqual([]);
    expect(marked()).toEqual([]);
  });

  it("keeps commodore-list loading, failure, and empty recovery apart, keeps the home failure bar informational and opens WSL details from the machine list without switching, and keeps the app menu to Help and Settings", async () => {
    const existingLayout: UnifiedSidebarLayout = {
      v: 1,
      seeded: true,
      sections: [{ id: "sec-fleet", name: "플릿", collapsed: false }],
      membership: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID, sectionId: "sec-fleet" },
      ],
      order: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID },
      ],
      unsectionedCollapsed: false,
    };

    // Home has no commodores and its first commodore/list answer fails, so loading, failure, and an empty recovery stay apart.
    let homeListStatus = 503;
    const homeServer = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [],
      initialUnifiedLayout: existingLayout,
      commodoreListStatus: () => homeListStatus,
    });
    // Mirrors Windows stopped WSL: connection status may still be "connecting" while managed details report lifecycle "stopped" + actions ["start"].
    const stoppedWsl = makeFakeServer({
      id: WSL_CONNECTION_ID,
      machineId: WSL_MACHINE_ID,
      kind: "remote",
      label: "Ubuntu",
      status: "connecting",
      commodores: [],
    });

    const bundle = createFakeScreenSlots({
      connections: [homeServer.connection, stoppedWsl.connection],
      home: homeServer.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    bundle.managed!.targets.set(["home", WSL_CONNECTION_ID]);
    setManagedStates(bundle.managed!, [
      ["home", { lifecycle: "running", actions: ["restart", "stop"] }],
      [WSL_CONNECTION_ID, { lifecycle: "stopped", actions: ["start"] }],
    ]);

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    const failureBar = () => root.querySelector<HTMLElement>(".sidebar-roster-failure-bar");
    const failedNote = () => root.querySelector<HTMLElement>('[data-testid="side-bar-list-failed"]');
    const starter = () => root.querySelector('[data-testid="side-bar-starter"]');
    // In flight: the list has not answered, so neither the starter nor the failure surfaces show.
    expect(failureBar()).toBeNull();
    expect(failedNote()).toBeNull();
    expect(starter()).toBeNull();
    await flushUi(600);

    // Failed: a machine bar stands outside the list and the list offers a retry instead of the starter.
    expect(failureBar()).not.toBeNull();
    expect(root.querySelector(".objective-records-side-bar-chips .sidebar-roster-failure-bar")).toBeNull();
    expect(failedNote()).not.toBeNull();
    expect(starter()).toBeNull();
    // Home has no management entry, even when its roster fails.
    expect(failureBar()!.matches("button, [role=button], [tabindex], [aria-haspopup]")).toBe(false);
    expect(failureBar()!.textContent).not.toMatch(/manage/i);
    expect(failureBar()!.querySelector(".sidebar-roster-failure-next")).toBeNull();
    act(() => { failureBar()!.click(); });
    await flushUi(100);
    expect(bundle.managed!.openDetailsCalls).toEqual([]);
    expect(document.querySelector(".machines-row")).toBeNull();

    // A stopped WSL without commodores gets a ScreenMachineNotices entry (Start + Manage, 0 auto-starts),
    // while the app menu stays scoped to the active console + add/Help/Settings (no machine list or lifecycle rows).
    const stoppedWslNotice = root.querySelector<HTMLLIElement>(`.unified-machine-notice[data-server-id="${WSL_CONNECTION_ID}"]`);
    expect(stoppedWslNotice).not.toBeNull();
    expect(stoppedWslNotice?.querySelector('[data-action="managed-start"]')).not.toBeNull();
    expect(stoppedWslNotice?.querySelector('[data-action="machine-card"]')).not.toBeNull();
    const menu = openConsoleMenu(root);
    expect(menu.querySelector('[data-action="manage-console"]')).not.toBeNull();
    expect(menu.querySelectorAll('[role="menuitemradio"]')).toHaveLength(0);
    expect(menu.textContent).not.toMatch(/Start|Restart|No commodores/);
    expect(bundle.managed!.runCalls).toEqual([]);

    // Recovery: the retried list answers with no commodores — the bar and retry go away and the empty list shows the starter.
    homeListStatus = 200;
    act(() => { failedNote()!.querySelector<HTMLButtonElement>("button")!.click(); });
    await flushUi(300);
    expect(failureBar()).toBeNull();
    expect(failedNote()).toBeNull();
    expect(starter()).not.toBeNull();

    // The app menu's machine list opens one machine's management while the window stays on home.
    act(() => { activeHandle!.unmount(); activeHandle = null; });
    const withWslRowLayout: UnifiedSidebarLayout = {
      v: 1,
      seeded: true,
      sections: [{ id: "sec-fleet", name: "플릿", collapsed: false }],
      membership: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID, sectionId: "sec-fleet" },
        { consoleId: WSL_MACHINE_ID, commodoreId: WSL_COMMODORE_ID, sectionId: "sec-fleet" },
      ],
      order: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID },
        { consoleId: WSL_MACHINE_ID, commodoreId: WSL_COMMODORE_ID },
      ],
      unsectionedCollapsed: false,
    };
    const homeWithWsl = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: withWslRowLayout,
    });
    let wslListStatus = 200;
    const runningWsl = makeFakeServer({
      commodoreListStatus: () => wslListStatus,
      id: WSL_CONNECTION_ID,
      machineId: WSL_MACHINE_ID,
      kind: "remote",
      label: "Ubuntu",
      status: "open",
      commodores: [{ id: WSL_COMMODORE_ID, name: "도리 (WSL)", theaterId: WSL_THEATER_ID, objectiveId: WSL_OBJECTIVE_ID }],
    });
    const cardBundle = createFakeScreenSlots({
      connections: [homeWithWsl.connection, runningWsl.connection],
      home: homeWithWsl.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    cardBundle.managed!.targets.set(["home", WSL_CONNECTION_ID]);
    setManagedStates(cardBundle.managed!, [
      ["home", { lifecycle: "running", actions: ["restart", "stop"] }],
      [WSL_CONNECTION_ID, { lifecycle: "running", actions: ["restart", "stop"] }],
    ]);
    act(() => { activeHandle = mountScreen(root, cardBundle.slots); });
    await flushUi(600);

    const manageMenu = openConsoleMenu(root);
    act(() => { manageMenu.querySelector<HTMLButtonElement>('[data-action="manage-console"]')!.click(); });
    await flushUi(100);
    expect(cardBundle.managed!.openDetailsCalls).toEqual([]);
    act(() => machineRow(WSL_CONNECTION_ID)!.querySelector<HTMLButtonElement>(".machines-row-more")!.click());
    act(() => document.querySelector<HTMLButtonElement>('[role="menu"] [data-action=local-tools]')!.click());
    expect(cardBundle.managed!.openDetailsCalls).toEqual([WSL_CONNECTION_ID]);
    expect(currentRow()).not.toBe(WSL_COMMODORE_ID);

    // With a WSL Commodore open, a failed list refresh of that machine takes nothing away.
    act(() => { root.querySelector<HTMLButtonElement>(`[data-commodore-id="${WSL_COMMODORE_ID}"] .side-bar-theater-activate`)!.click(); });
    await flushUi(600);
    expect(currentRow()).toBe(WSL_COMMODORE_ID);
    wslListStatus = 503;
    await act(async () => { await refreshCommodoreList(getConversationMachine()); });
    // Its list could not be read again, and the row and the open talk stay.
    expect(currentRow()).toBe(WSL_COMMODORE_ID);
  });

  it("draws the fleet's one placement in the Desktop, the browser and another fleet, and follows what another screen changes there", async () => {
    const homeLayout: UnifiedSidebarLayout = {
      v: 1,
      seeded: true,
      sections: [{ id: "sec-fleet", name: "플릿", collapsed: false }],
      membership: [{ consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID, sectionId: "sec-fleet" }],
      order: [{ consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID }],
      unsectionedCollapsed: false,
    };

    // (1) 1-server Desktop reads the home placement on this computer.
    const desktopHome = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: homeLayout,
    });
    const desktopBundle = createFakeScreenSlots({
      connections: [desktopHome.connection],
      home: desktopHome.connection,
      withWindow: true,
      withManage: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreen(root, desktopBundle.slots); });
    await flushUi(500);
    expect(desktopHome.captured.some((r) => r.method === "GET" && r.path.startsWith(UNIFIED_SIDEBAR_PATH))).toBe(true);
    expect(root.querySelector('[data-sidebar-section="sec-fleet"]')).not.toBeNull();
    act(() => { activeHandle!.unmount(); activeHandle = null; });

    // (2) A browser on this computer reads the same one.
    const browserHome = makeFakeServer({
      id: "local",
      kind: "home",
      label: "Browser Local",
      commodores: [{ id: HOME_COMMODORE_ID, name: "브라우저 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: homeLayout,
    });
    const browserBundle = createFakeScreenSlots({
      connections: [browserHome.connection],
      home: browserHome.connection,
      withWindow: false,
      withManage: false,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreen(root, browserBundle.slots); });
    await flushUi(500);
    expect(root.querySelector(`[data-sidebar-section="sec-fleet"] [data-theater-id="${HOME_COMMODORE_ID}"]`)).not.toBeNull();
    act(() => { activeHandle!.unmount(); activeHandle = null; });

    // (3) Another fleet of two machines, reached by an access link. Its placement is read and changed there, one command at a time.
    const lead = makeFakeServer({
      id: "lead", kind: "remote", accessPath: "remote", label: "Harbor",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Lead", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: {
        ...homeLayout, sections: [...homeLayout.sections, { id: "sec-meta", name: "Meta", collapsed: false }],
        membership: [...homeLayout.membership, { consoleId: "far", commodoreId: REMOTE_COMMODORE_ID, sectionId: "sec-meta" }],
        order: [{ consoleId: "far", commodoreId: REMOTE_COMMODORE_ID }, ...homeLayout.order],
      },
    });
    const machine = makeFakeServer({
      id: "lead/far", kind: "remote", accessPath: "ssh", fleetId: "lead", label: "Far",
      commodores: [
        { id: REMOTE_COMMODORE_ID, name: "Far One", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID },
        { id: GONE_COMMODORE_ID, name: "Not placed yet", theaterId: "th-new", objectiveId: "obj-new" },
      ],
    });
    const otherBundle = createFakeScreenSlots({
      connections: [lead.connection, machine.connection], home: null, withWindow: false, withManage: true, popupRoot: document.body, routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreen(root, otherBundle.slots); });
    await flushUi(500);
    const rowsIn = (section: string) => [...root.querySelectorAll<HTMLElement>(`[data-sidebar-section="${section}"] [data-commodore-id]`)].map((row) => row.dataset.commodoreId);
    const head = (section: string) => root.querySelector<HTMLButtonElement>(`[data-sidebar-section="${section}"] .workbench-sidebar-section-head`)!;
    expect(rowsIn("sec-meta")).toEqual([REMOTE_COMMODORE_ID]);
    expect(rowsIn("")).toEqual([GONE_COMMODORE_ID]);
    act(() => { head("sec-meta").click(); });
    // The screen shows the change before the answer.
    expect(head("sec-meta").getAttribute("aria-expanded")).toBe("false");
    await flushUi(300);
    expect(lead.getStoredLayout()?.sections[1]?.collapsed).toBe(true);
    // Nobody but the fleet's own Desktop writes a whole layout, and this screen never asks the door of that computer.
    expect(lead.captured.filter((r) => r.method === "POST" && r.path === FLEET_SIDEBAR_PATH).map((r) => JSON.parse(r.body))).toEqual([{ command: { op: "collapse", sectionId: "sec-meta", collapsed: true } }]);
    expect([...lead.captured, ...machine.captured].filter((r) => r.path.startsWith(UNIFIED_SIDEBAR_PATH))).toHaveLength(0);

    // A phone moves a row there and a section goes away. This screen follows, and a change that no longer fits goes back.
    lead.setStoredLayout({ ...lead.getStoredLayout()!, sections: [{ id: "sec-fleet", name: "플릿", collapsed: false }], membership: [{ consoleId: "far", commodoreId: REMOTE_COMMODORE_ID, sectionId: "sec-fleet" }] });
    act(() => { head("sec-meta").click(); });
    await flushUi(300);
    expect(head("sec-meta")).toBeNull();
    expect(root.querySelector(".side-bar-theater-error")).not.toBeNull();
    lead.setStoredLayout({ ...lead.getStoredLayout()!, unsectionedCollapsed: true });
    act(() => { lead.connection.emitEvent(SIDEBAR_CHANNEL, JSON.stringify({ op: "changed" })); });
    await flushUi(300);
    expect(rowsIn("sec-fleet")).toEqual([REMOTE_COMMODORE_ID]);
    expect(head("").getAttribute("aria-expanded")).toBe("false");
    act(() => { activeHandle!.unmount(); activeHandle = null; });
  });

  it("sends unsaved sidebar changes in order after home reconnects from closed", async () => {
    const initialLayout: UnifiedSidebarLayout = {
      v: 1,
      seeded: true,
      sections: [
        { id: "sec-fleet", name: "플릿", collapsed: false },
        { id: "sec-meta", name: "플릿 메타", collapsed: false },
      ],
      membership: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID, sectionId: "sec-fleet" },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID, sectionId: "sec-fleet" },
      ],
      order: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID },
      ],
      unsectionedCollapsed: false,
    };

    const home = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: initialLayout,
    });
    const remote = makeFakeServer({
      id: REMOTE_MACHINE_ID,
      machineId: REMOTE_MACHINE_ID,
      kind: "remote",
      label: "macos-27.shared",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "원격 사령관", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }],
    });

    const bundle = createFakeScreenSlots({
      connections: [home.connection, remote.connection],
      home: home.connection,
      withWindow: true,
      withManage: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(600);

    // Switch to the open remote server, then drop home to closed while user keeps working on remote.
    const remoteActivate = root.querySelector<HTMLButtonElement>(
      `[data-sidebar-section="sec-fleet"] [data-commodore-id="${REMOTE_COMMODORE_ID}"] .side-bar-theater-activate`,
    );
    expect(remoteActivate).not.toBeNull();
    act(() => { remoteActivate!.click(); });
    await flushUi(400);

    act(() => { home.connection.status.set("closed"); });
    await flushUi(150);
    const postsWhileClosedBefore = home.savedLayouts.length;

    // Move remote commodore from "플릿" to "플릿 메타" while home is closed.
    const remoteHeader = root.querySelector<HTMLElement>(
      `[data-sidebar-section="sec-fleet"] [data-commodore-id="${REMOTE_COMMODORE_ID}"] .side-bar-theater-header`,
    );
    expect(remoteHeader).not.toBeNull();
    act(() => {
      remoteHeader!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    });
    await flushUi(100);
    const submenuTrigger = document.querySelector<HTMLButtonElement>('[role="menu"] [aria-haspopup="menu"]');
    expect(submenuTrigger).not.toBeNull();
    act(() => { submenuTrigger!.click(); });
    await flushUi(100);
    const moveTarget = [...document.querySelectorAll<HTMLButtonElement>('[data-section-submenu] [role="menuitemradio"]')]
      .find((b) => b.textContent?.includes("플릿 메타"));
    expect(moveTarget).toBeDefined();
    act(() => { moveTarget!.click(); });
    await flushUi(150);

    // Also collapse "플릿" while home is still closed so more than one change waits.
    const fleetHead = root.querySelector<HTMLButtonElement>('[data-sidebar-section="sec-fleet"] .workbench-sidebar-section-head');
    expect(fleetHead).not.toBeNull();
    act(() => { fleetHead!.click(); });
    await flushUi(150);

    // Zero POSTs while home is closed.
    expect(home.savedLayouts.length).toBe(postsWhileClosedBefore);

    // Reopen home -> each waiting change is sent once.
    act(() => { home.connection.status.set("open"); });
    await flushUi(400);
    expect(home.savedLayouts.length).toBe(postsWhileClosedBefore + 2);
    const persisted = home.getStoredLayout();
    expect(persisted?.membership).toContainEqual({
      consoleId: REMOTE_MACHINE_ID,
      commodoreId: REMOTE_COMMODORE_ID,
      sectionId: "sec-meta",
    });
    expect(persisted?.sections.find((s) => s.id === "sec-fleet")?.collapsed).toBe(true);
  });

  it("retries initial unified-sidebar GET after transient 503 and loads user sections on 200, and keeps working with older homes", async () => {
    const initialLayout: UnifiedSidebarLayout = {
      v: 1,
      seeded: true,
      sections: [{ id: "sec-fleet", name: "플릿", collapsed: false }],
      membership: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID, sectionId: "sec-fleet" },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID, sectionId: "sec-fleet" },
      ],
      order: [
        { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: HOME_COMMODORE_ID },
        { consoleId: REMOTE_MACHINE_ID, commodoreId: REMOTE_COMMODORE_ID },
      ],
      unsectionedCollapsed: false,
    };

    let homeGetStatus = 503;
    const home = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      initialUnifiedLayout: initialLayout,
      unifiedGetStatus: () => homeGetStatus,
    });
    const remote = makeFakeServer({
      id: REMOTE_MACHINE_ID,
      machineId: REMOTE_MACHINE_ID,
      kind: "remote",
      label: "macos-27.shared",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "원격 사령관", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }],
    });

    const bundle = createFakeScreenSlots({
      connections: [home.connection, remote.connection],
      home: home.connection,
      withWindow: true,
      withManage: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(500);

    const unifiedGets = () => home.captured.filter((r) => r.method === "GET" && r.path.startsWith(UNIFIED_SIDEBAR_PATH));
    const getsWhile503 = unifiedGets().length;
    expect(getsWhile503).toBeGreaterThanOrEqual(1);
    expect(getsWhile503).toBeLessThanOrEqual(3);
    expect(root.querySelector('[data-sidebar-section="sec-fleet"]')).toBeNull();

    // Once home recovers (200), the next status change retries GET and restores the user's "플릿" section.
    homeGetStatus = 200;
    act(() => {
      home.connection.status.set("reconnecting");
      home.connection.status.set("open");
    });
    await flushUi(500);

    expect(unifiedGets().length).toBe(getsWhile503 + 1);
    expect(root.querySelector('[data-sidebar-section="sec-fleet"]')).not.toBeNull();
    expect(root.querySelector(`[data-sidebar-section="sec-fleet"] [data-commodore-id="${REMOTE_COMMODORE_ID}"]`)).not.toBeNull();

    // A home from before the placements were merged takes only whole layouts. One from before that keeps its own sidebar, and other machines' rows stand after it.
    for (const oldCore of ["whole", "none"] as const) {
      act(() => { activeHandle!.unmount(); activeHandle = null; });
      const oldHome = makeFakeServer({
        id: `home-${oldCore}`, machineId: UNIFIED_SIDEBAR_HOME, kind: "home", label: "Old Home", oldCore,
        commodores: [{ id: HOME_COMMODORE_ID, name: "옛 집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
        initialUnifiedLayout: oldCore === "whole" ? initialLayout : { ...initialLayout, membership: initialLayout.membership.slice(0, 1), order: initialLayout.order.slice(0, 1) },
      });
      const oldBundle = createFakeScreenSlots({
        connections: [oldHome.connection, remote.connection], home: oldHome.connection, withWindow: true, withManage: true, popupRoot: document.body, routeBase: "",
        storageInitial: { "fleet-console.locale": "en" },
      });
      act(() => { activeHandle = mountScreen(root, oldBundle.slots); });
      await flushUi(500);
      const rows = [...root.querySelectorAll<HTMLElement>("[data-sidebar-section] [data-commodore-id]")].map((row) => [row.closest<HTMLElement>("[data-sidebar-section]")!.dataset.sidebarSection, row.dataset.commodoreId]);
      expect(rows, oldCore).toEqual([["sec-fleet", HOME_COMMODORE_ID], [oldCore === "whole" ? "sec-fleet" : "", REMOTE_COMMODORE_ID]]);
      act(() => { root.querySelector<HTMLButtonElement>('[data-sidebar-section="sec-fleet"] .workbench-sidebar-section-head')!.click(); });
      await flushUi(300);
      expect(oldHome.savedLayouts, oldCore).toHaveLength(1);
      expect(oldHome.getStoredLayout()?.sections[0]?.collapsed).toBe(true);
      expect(root.querySelector(".side-bar-theater-error"), oldCore).toBeNull();
    }
  });

  it("lists only remote consoles in Remote Access settings with canary unreachable status/buttons and keeps Open switching alive", async () => {
    const home = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "집 사령관", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
      includeRemoteAccess: true,
    });
    const wsl = makeFakeServer({
      id: WSL_CONNECTION_ID,
      machineId: WSL_MACHINE_ID,
      kind: "remote",
      label: "Ubuntu",
      status: "connecting",
      commodores: [],
    });
    const remote = makeFakeServer({
      id: REMOTE_MACHINE_ID,
      machineId: REMOTE_MACHINE_ID,
      kind: "remote",
      accessPath: "remote",
      label: "Mac-Studio",
      status: "reconnecting",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "원격 사령관", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }],
    });

    const bundle = createFakeScreenSlots({
      connections: [home.connection, wsl.connection, remote.connection],
      home: home.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    bundle.managed!.targets.set(["home", WSL_CONNECTION_ID]);

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(500);

    // Open Settings -> Remote Access -> "Connect to other consoles" subtab.
    act(() => { openSettingsModal("connectivity"); });
    await flushUi(300);

    const subtabs = [...document.querySelectorAll<HTMLButtonElement>('.remote-subtab[role="tab"]')];
    expect(subtabs).toHaveLength(2);
    const connectTab = subtabs[1]!;
    // Subtab badge counts only remote consoles (1), excluding home ("This computer") and managed WSL.
    expect(connectTab.querySelector(".remote-subtab-count")?.textContent?.trim()).toBe("1");

    act(() => { connectTab.click(); });
    await flushUi(150);

    // Only the remote console row appears — home and managed WSL must never appear here.
    const rows = () => [...document.querySelectorAll<HTMLLIElement>('[data-remote-card="hosts"] .remote-host.is-slot-server')];
    expect(rows()).toHaveLength(1);
    expect(document.querySelector('[data-remote-card="hosts"] [data-server-id="home"]')).toBeNull();
    expect(document.querySelector(`[data-remote-card="hosts"] [data-server-id="${WSL_CONNECTION_ID}"]`)).toBeNull();

    // Stopped (reconnecting) remote matches canary copy/buttons: "no answer", disabled "Open", enabled "Forget".
    const stoppedRow = rows()[0]!;
    expect(stoppedRow.dataset.serverId).toBe(REMOTE_MACHINE_ID);
    const stoppedMeta = stoppedRow.querySelector("small")?.textContent ?? "";
    expect(stoppedMeta).toContain("no answer");
    expect(stoppedMeta.toLowerCase()).not.toContain("reconnecting");

    const openBtnBefore = stoppedRow.querySelector<HTMLButtonElement>(".remote-host-open");
    const forgetBtn = stoppedRow.querySelector<HTMLButtonElement>(".remote-revoke");
    expect(openBtnBefore).not.toBeNull();
    expect(openBtnBefore!.textContent?.trim()).toBe("Open");
    expect(openBtnBefore!.disabled).toBe(true);
    expect(forgetBtn).not.toBeNull();
    expect(forgetBtn!.textContent?.trim()).toBe("Forget");
    expect(forgetBtn!.disabled).toBe(false);

    // When the remote comes back open, status becomes "answering", "Open" enables, and clicking it switches active server zero-reload.
    (window as { __ext3DocMarker?: string }).__ext3DocMarker = "no-reload-settings-open";
    act(() => { remote.connection.status.set("open"); });
    await flushUi(200);

    const liveRow = rows()[0]!;
    expect(liveRow.querySelector("small")?.textContent ?? "").toContain("answering");
    const openBtnLive = liveRow.querySelector<HTMLButtonElement>(".remote-host-open");
    expect(openBtnLive).not.toBeNull();
    expect(openBtnLive!.textContent?.trim()).toBe("Open");
    expect(openBtnLive!.disabled).toBe(false);

    act(() => { openBtnLive!.click(); });
    await flushUi(400);

    expect((window as { __ext3DocMarker?: string }).__ext3DocMarker).toBe("no-reload-settings-open");
    expect(getFleetLead()?.id).toBe(REMOTE_MACHINE_ID);
  });

  it("shows ScreenMachineNotices for stopped WSL (0 auto-start) and stopped remotes, and isolates non-home failure inside ConversationStage while keeping local shell and sidebar active", async () => {
    const home = makeFakeServer({
      id: "home",
      machineId: UNIFIED_SIDEBAR_HOME,
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
    });
    const wslStopped = makeFakeServer({
      id: WSL_CONNECTION_ID,
      machineId: WSL_MACHINE_ID,
      kind: "remote",
      label: "Ubuntu",
      status: "closed",
      commodores: [],
    });
    const remoteClosed = makeFakeServer({
      id: "rem-closed",
      machineId: "rem-closed",
      kind: "remote",
      label: "Closed Mac",
      status: "closed",
      commodores: [],
    });
    const remoteUnauth = makeFakeServer({
      id: "rem-unauth",
      machineId: "rem-unauth",
      kind: "remote",
      label: "Unauth Mac",
      status: "unauthorized",
      commodores: [],
    });
    const remoteIncompat = makeFakeServer({
      id: "rem-incompat",
      machineId: "rem-incompat",
      kind: "remote",
      label: "Old Mac",
      status: "incompatible",
      commodores: [],
    });
    const remoteLive = makeFakeServer({
      id: REMOTE_MACHINE_ID,
      machineId: REMOTE_MACHINE_ID,
      kind: "remote",
      label: "Live Mac",
      status: "open",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "Secret Remote Commodore", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }],
    });

    const bundle = createFakeScreenSlots({
      connections: [
        home.connection,
        wslStopped.connection,
        remoteClosed.connection,
        remoteUnauth.connection,
        remoteIncompat.connection,
        remoteLive.connection,
      ],
      home: home.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      // Startup safety: stored active id points to a stopped non-home server -> must boot on home!
      storageInitial: {
        "fleet-console.locale": "en",
        [ACTIVE_CONNECTION_STORAGE_KEY]: "rem-closed",
      },
    });
    bundle.managed!.targets.set(["home", WSL_CONNECTION_ID]);
    setManagedStates(bundle.managed!, [
      ["home", { lifecycle: "running", actions: ["restart", "stop"] }],
      [WSL_CONNECTION_ID, { lifecycle: "stopped", actions: ["start"] }],
    ]);

    let testMount!: ReturnType<typeof mountScreenForTest>;
    act(() => {
      testMount = mountScreenForTest(root, bundle.slots);
      activeHandle = testMount;
    });
    await flushUi(500);

    // 1) A stopped WSL is never started on its own.
    expect(bundle.managed!.runCalls).toEqual([]);
    expect(wslStopped.connection.requests).toEqual([]);

    // 2) ScreenMachineNotices renders stopped WSL (WSL tag + Start + Manage) and closed/unauthorized/incompatible remotes.
    const wslNotice = root.querySelector<HTMLLIElement>(`.unified-machine-notice[data-server-id="${WSL_CONNECTION_ID}"]`);
    expect(wslNotice).not.toBeNull();
    expect(wslNotice!.querySelector(".side-console-tag")?.textContent).toBe("WSL");
    const wslStartBtn = wslNotice!.querySelector<HTMLButtonElement>('[data-action="managed-start"]');
    const wslManageBtn = wslNotice!.querySelector<HTMLButtonElement>('[data-action="machine-card"]');
    expect(wslStartBtn).not.toBeNull();
    expect(wslManageBtn).not.toBeNull();
    expect(bundle.managed!.runCalls).toEqual([]);

    // Clicking Start calls shellManaged.run(WSL_CONNECTION_ID, "start") ONLY on user click.
    act(() => { wslStartBtn!.click(); });
    expect(bundle.managed!.runCalls).toEqual([{ target: WSL_CONNECTION_ID, action: "start" }]);
    act(() => { wslManageBtn!.click(); });
    await flushUi(100);
    expect(machineRow(WSL_CONNECTION_ID)).not.toBeNull();

    const closedNotice = root.querySelector<HTMLLIElement>('.unified-machine-notice[data-server-id="rem-closed"]');
    expect(closedNotice?.querySelector('[data-action="reconnect"]')).not.toBeNull();
    expect(closedNotice?.querySelector('[data-action="machine-card"]')).not.toBeNull();

    const unauthNotice = root.querySelector<HTMLLIElement>('.unified-machine-notice[data-server-id="rem-unauth"]');
    expect(unauthNotice?.querySelector('[data-action="repair"]')).not.toBeNull();
    expect(unauthNotice?.querySelector('[data-action="machine-card"]')).not.toBeNull();

    const incompatNotice = root.querySelector<HTMLLIElement>('.unified-machine-notice[data-server-id="rem-incompat"]');
    expect(incompatNotice?.querySelector('[data-action="check-again"]')).not.toBeNull();
    expect(incompatNotice?.querySelector('[data-action="machine-card"]')).not.toBeNull();

    // 3) Open the remote Commodore, then transition its machine it to closed / unauthorized / incompatible:
    //    Local shell (<App />) and unified sidebar stay mounted, NOT inert, NO root stop overlay,
    //    and ConversationStage renders scoped recovery card without exposing remote conversation body!
    act(() => { root.querySelector<HTMLButtonElement>(`[data-commodore-id="${REMOTE_COMMODORE_ID}"] .side-bar-theater-activate`)!.click(); });
    await flushUi(400);
    expect(currentRow()).toBe(REMOTE_COMMODORE_ID);
    expect(root.querySelector(".conversation-stage-connection-state")).toBeNull();

    for (const stoppedStatus of ["closed", "unauthorized", "incompatible"] as const) {
      act(() => { remoteLive.connection.status.set(stoppedStatus); });
      await flushUi(200);

      // Root App shell and sidebar stay active and non-inert!
      expect(root.querySelector(".screen-stop-overlay")).toBeNull();
      expect(root.querySelector(".screen-workbench-app")?.hasAttribute("inert")).toBe(false);
      expect(root.querySelector(".screen-workbench-app")?.getAttribute("aria-hidden")).toBeNull();
      expect(root.querySelector("aside.objective-records-side-bar")).not.toBeNull();

      // Stage isolates failure with scoped card and hides conversation body & right rail.
      const stageCard = root.querySelector<HTMLElement>(".conversation-stage-connection-state");
      expect(stageCard, `stage recovery card for ${stoppedStatus}`).not.toBeNull();
      expect(stageCard?.dataset.screenState).toBe(stoppedStatus);
      if (stoppedStatus === "unauthorized") {
        expect(stageCard?.dataset.opaque).toBe("true");
      }
      expect(root.querySelector(".conversation-column")).toBeNull();
      expect(root.querySelector(".conversation-stage-view")).toBeNull();
      // The sidebar beside it is the way elsewhere; the card keeps one row of its own actions.
      expect(stageCard?.querySelectorAll(".screen-server-add-actions")).toHaveLength(1);
    }

    // Clicking a home commodore opens it at once.
    const homeRowBtn = root.querySelector<HTMLButtonElement>(`[data-commodore-id="${HOME_COMMODORE_ID}"] .side-bar-theater-activate`);
    expect(homeRowBtn).not.toBeNull();
    act(() => { homeRowBtn!.click(); });
    await flushUi(400);
    expect(currentRow()).toBe(HOME_COMMODORE_ID);
    expect(root.querySelector(".conversation-stage-connection-state")).toBeNull();
  });

  it("keeps a machine with an older version on the phone list and says that it needs an update", async () => {
    const home = makeFakeServer({
      id: "home",
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
    });
    const wsl = makeFakeServer({ id: WSL_CONNECTION_ID, machineId: WSL_MACHINE_ID, kind: "remote", label: "fleet-ux-probe", status: "incompatible", commodores: [] });
    const bundle = createFakeScreenSlots({
      connections: [home.connection, wsl.connection],
      home: home.connection,
      withWindow: false,
      withManage: false,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreenForTest(root, { ...bundle.slots, shell: { ...bundle.slots.shell, layout: "compact" } }); });
    await flushUi(500);

    const machine = root.querySelector<HTMLElement>(`[data-server-section="${WSL_CONNECTION_ID}"]`);
    expect(machine?.textContent).toContain("fleet-ux-probe");
    expect(machine?.textContent).toContain("Update required");
    act(() => { machine!.querySelector("button")!.click(); });
    await flushUi(300);
    expect(document.querySelector<HTMLElement>(".console-management")?.dataset.serverId).toBe(WSL_CONNECTION_ID);
  });

  it("shows fleets in the name bar only from the second one, keeps their lists apart, and offers machines and fleets in their own places", async () => {
    const home = makeFakeServer({
      id: "home",
      kind: "home",
      label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
    });
    const wsl = makeFakeServer({
      id: WSL_CONNECTION_ID,
      machineId: WSL_MACHINE_ID,
      kind: "remote",
      label: "fleet-ux-probe",
      commodores: [{ id: WSL_COMMODORE_ID, name: "WSL Commodore", theaterId: WSL_THEATER_ID, objectiveId: WSL_OBJECTIVE_ID }],
    });
    const remote = makeFakeServer({
      id: REMOTE_MACHINE_ID,
      machineId: REMOTE_MACHINE_ID,
      kind: "remote",
      accessPath: "remote",
      label: "Studio Mac",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "Remote Commodore", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }],
    });

    const noJobs: readonly ServerSetupJob[] = [];
    const servers = {
      candidates: async () => [], connect: async () => null, trust: async () => false, choose: async () => false, setAutostart: async () => false, dismiss: () => undefined,
      jobs: { get: () => noJobs, subscribe: () => () => undefined },
    } satisfies ServerSetupControls;
    const bundle = createFakeScreenSlots({
      connections: [home.connection, wsl.connection, remote.connection],
      home: home.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    bundle.managed!.targets.set(["home", WSL_CONNECTION_ID]);
    setManagedStates(bundle.managed!, [
      ["home", { lifecycle: "running", actions: ["restart"] }],
      [WSL_CONNECTION_ID, { lifecycle: "running", actions: ["restart", "stop"] }],
    ]);

    let testMount!: ReturnType<typeof mountScreenForTest>;
    act(() => {
      testMount = mountScreenForTest(root, { ...bundle.slots, shell: { ...bundle.slots.shell, managed: { ...bundle.slots.shell.managed!, servers } } });
      activeHandle = testMount;
    });
    await flushUi(400);

    const row = (id: string) => root.querySelector<HTMLElement>(`aside.objective-records-side-bar [data-theater-id="${id}"], aside.objective-records-side-bar [data-commodore-id="${id}"]`);
    const nameBar = () => root.querySelector<HTMLButtonElement>("button.fleet-name");
    const plusItems = () => {
      act(() => { root.querySelector<HTMLButtonElement>('button[data-create-menu="sidebar"]')!.click(); });
      const items = [...document.querySelectorAll<HTMLElement>('.taskforce-create-menu [role="menuitem"]')].map((el) => el.textContent);
      act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
      return items;
    };
    const openFleet = (id: string) => {
      act(() => { nameBar()!.click(); });
      act(() => { document.querySelector<HTMLButtonElement>(`[data-fleet-id="${id}"] [role="menuitemradio"]`)!.click(); });
    };

    // 1) Two fleets: the bar names this one, WSL rows share its list, the linked fleet's rows do not.
    expect(nameBar()?.textContent).toContain("This computer fleet");
    expect(row(HOME_COMMODORE_ID)).not.toBeNull();
    expect(row(WSL_COMMODORE_ID)).not.toBeNull();
    expect(row(REMOTE_COMMODORE_ID)).toBeNull();
    expect(plusItems()).toHaveLength(3);
    // With a name bar, connecting a fleet lives in its menu, not in the app menu.
    expect(openConsoleMenu(root).querySelector('[data-action="connect-fleet"]')).toBeNull();

    // 2) Opening another machine's Commodore keeps the list and the bar.
    act(() => { row(WSL_COMMODORE_ID)!.querySelector<HTMLButtonElement>(".side-bar-theater-activate")!.click(); });
    await flushUi(300);
    expect(nameBar()?.textContent).toContain("This computer fleet");
    expect(row(HOME_COMMODORE_ID)).not.toBeNull();

    // 3) The other fleet replaces the whole list, and a machine cannot be added to it from here.
    openFleet(REMOTE_MACHINE_ID);
    await flushUi(400);
    expect(getFleetLead()?.id).toBe(REMOTE_MACHINE_ID);
    expect(nameBar()?.textContent).toContain("Studio Mac fleet");
    expect(row(REMOTE_COMMODORE_ID)).not.toBeNull();
    expect(row(HOME_COMMODORE_ID)).toBeNull();
    expect(row(WSL_COMMODORE_ID)).toBeNull();
    expect(plusItems()).toHaveLength(2);

    // 4) Coming back shows the talk that was open there. The machine page reaches rename and disconnect of the other fleet.
    openFleet("home");
    await flushUi(400);
    expect(currentRow()).toBe(WSL_COMMODORE_ID);
    act(() => { nameBar()!.click(); });
    act(() => { document.querySelector<HTMLButtonElement>('[role="menu"] [data-action="machines"]')!.click(); });
    await flushUi(100);
    expect(document.querySelector(".theater-menu")).toBeNull();
    const surface = machineRow(REMOTE_MACHINE_ID)!;
    act(() => surface.querySelector<HTMLButtonElement>(".machines-row-more")!.click());
    act(() => document.querySelector<HTMLButtonElement>('[role="menu"] [data-action=disconnect]')!.click());
    expect(bundle.manage!.forgetCalls).toHaveLength(0);
    // The confirm group is named by its question.
    const confirmRow = surface.querySelector<HTMLElement>(".console-management-confirm")!;
    expect(confirmRow.getAttribute("aria-labelledby")).toBe(confirmRow.querySelector("p")?.id);
    await act(async () => surface.querySelector<HTMLButtonElement>(".console-management-confirm button.is-danger")!.click());
    expect(bundle.manage!.forgetCalls).toEqual([REMOTE_MACHINE_ID]);
    let menu: HTMLElement;

    // 5) One fleet: no name bar, and the app menu connects another; a browser (no manage/managed) keeps the common management entry.
    act(() => { activeHandle!.unmount(); activeHandle = null; });
    const macBundle = createFakeScreenSlots({
      connections: [home.connection],
      home: home.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreenForTest(root, macBundle.slots); });
    await flushUi(300);
    menu = openConsoleMenu(root);
    expect(menu.querySelector('[data-action="manage-console"]')).not.toBeNull();
    expect(nameBar()).toBeNull();
    expect(menu.querySelector('[data-action="connect-fleet"]')).not.toBeNull();

    act(() => { activeHandle!.unmount(); activeHandle = null; });
    const browserBundle = createFakeScreenSlots({
      connections: [home.connection],
      home: null,
      withWindow: false,
      withManage: false,
      withManaged: false,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreenForTest(root, browserBundle.slots); });
    await flushUi(300);
    menu = openConsoleMenu(root);
    expect(menu.querySelector('[data-action="manage-console"]')).not.toBeNull();
    expect(menu.querySelector('[data-action="connect-fleet"]')).toBeNull();
  });

  it("keeps one Admiral and one World per fleet: a machine's Commodore changes neither, another fleet has its own", async () => {
    const home = makeFakeServer({ id: "home", kind: "home", label: "This computer", admiralSays: "Home Admiral here",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }] });
    // The machine still has an Admiral from when it stood alone.
    const ssh = makeFakeServer({ id: "ssh-box", kind: "remote", accessPath: "ssh", label: "build-box", admiralSays: "Machine Admiral here",
      commodores: [{ id: WSL_COMMODORE_ID, name: "SSH Commodore", theaterId: WSL_THEATER_ID, objectiveId: WSL_OBJECTIVE_ID }] });
    const other = makeFakeServer({ id: REMOTE_MACHINE_ID, kind: "remote", accessPath: "remote", label: "Studio Mac", admiralSays: "Studio Admiral here",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "Remote Commodore", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }] });
    const bundle = createFakeScreenSlots({
      connections: [home.connection, ssh.connection, other.connection], home: home.connection,
      withWindow: true, withManage: true, withManaged: true, popupRoot: document.body, routeBase: "", storageInitial: { "fleet-console.locale": "en" },
    });
    let testMount!: ReturnType<typeof mountScreenForTest>;
    act(() => { testMount = mountScreenForTest(root, bundle.slots); activeHandle = testMount; });
    await flushUi(500);
    const says = () => readAdmiralSnapshot().transcript.map((entry) => "text" in entry ? entry.text : "").join();
    const active = () => getConversationMachine()?.id;
    const portal = () => root.querySelector<HTMLButtonElement>(".the-world-portal-btn");
    const openSsh = async () => {
      act(() => { root.querySelector<HTMLElement>(`[data-commodore-id="${WSL_COMMODORE_ID}"] button`)!.click(); });
      await flushUi(400);
      expect(active()).toBe("ssh-box");
      expect(root.querySelector(".companion-admiral.has-partner")).not.toBeNull();
    };
    expect(says()).toBe("Home Admiral here");

    // A flow board left open at home is not a place the person picks on the way out of the World.
    act(() => { openWholeCommandBoard(); });
    // 1) The SSH Commodore opens. The Admiral and the World row stay the home ones, and nothing asks the machine for its own.
    await openSsh();
    expect(says()).toBe("Home Admiral here");
    expect(portal()).not.toBeNull();
    expect(ssh.captured.some(({ path }) => path === "/api/v1/admiral/transcript")).toBe(false);
    act(() => { home.connection.emitEvent("admiral", JSON.stringify({ op: "transcript", entry: { kind: "text", seq: 2, at: 2, text: "News from home" } })); });
    expect(says()).toBe("Home Admiral here,News from home");

    // 2) The row opens the home World over the SSH Commodore. The open talk stays, before and after.
    act(() => { portal()!.click(); });
    expect(active()).toBe("ssh-box");
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");
    await act(async () => { suspendTheWorld(); });
    await flushUi(100);
    expect(active()).toBe("ssh-box");
    expect(root.querySelector(".companion-admiral.has-partner")).not.toBeNull();

    // 3) Talking to the Admiral happens at home, where its Commodores are.
    act(() => { openAdmiralConversation(); });
    await flushUi(300);
    expect(active()).toBe("home");
    expect(root.querySelector(".companion-admiral")?.textContent).toContain("News from home");

    // 4) A fleet reached by an access link has its own Admiral, and its own World.
    act(() => { testMount.servers.openFleet(REMOTE_MACHINE_ID); });
    await flushUi(400);
    expect(says()).toBe("Studio Admiral here");
    expect(portal()).not.toBeNull();
    act(() => { testMount.servers.openFleet("home"); });
    await flushUi(300);
    expect(says()).toContain("Home Admiral here");
    expect(portal()).not.toBeNull();

    // 5) Home goes down while the SSH Commodore is open: the talk goes on, and the machine's Admiral never fills in.
    await openSsh();
    act(() => { home.connection.status.set("closed"); });
    await flushUi(200);
    expect(active()).toBe("ssh-box");
    expect(root.querySelector(".companion-admiral.has-partner")).not.toBeNull();
    expect(says()).toContain("Home Admiral here");
    act(() => { unloadAllTheWorlds(); });
  });

  it("stands every machine's Commodores in one World, keeps it open across machines, and sends each word to the machine its Commodore lives on", async () => {
    const seed = { admiralSays: "Hello" } as const;
    const home = makeFakeServer({ ...seed, id: "home", kind: "home", label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }] });
    // Folder ids come from paths, so two machines can hand out the same one.
    const ssh = makeFakeServer({ id: "ssh-box", kind: "remote", accessPath: "ssh", label: "build-box",
      commodores: [{ id: WSL_COMMODORE_ID, name: "SSH Commodore", theaterId: HOME_THEATER_ID, objectiveId: WSL_OBJECTIVE_ID }] });
    const other = makeFakeServer({ ...seed, id: REMOTE_MACHINE_ID, kind: "remote", accessPath: "remote", label: "Studio Mac",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "Remote Commodore", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }] });
    // The first list read fails while connected. Only the sidebar roster is known when the machine later drops.
    const gone = makeFakeServer({ id: "gone-box", kind: "remote", accessPath: "ssh", label: "gone-box",
      commodoreListStatus: () => 503,
      commodores: [{ id: GONE_COMMODORE_ID, name: "Gone Commodore", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }] });
    const bundle = createFakeScreenSlots({
      connections: [home.connection, ssh.connection, gone.connection, other.connection], home: home.connection,
      withWindow: true, withManage: true, withManaged: true, popupRoot: document.body, routeBase: "", storageInitial: { "fleet-console.locale": "en" },
    });
    let testMount!: ReturnType<typeof mountScreenForTest>;
    act(() => { testMount = mountScreenForTest(root, bundle.slots); activeHandle = testMount; });
    await flushUi(500);
    expect(readFleetCommodores().find((row) => row.commodoreId === GONE_COMMODORE_ID)).toMatchObject({
      alias: "Gone Commodore", machine: { id: "gone-box", offline: false },
    });
    act(() => { gone.connection.status.set("closed"); });
    const servers = { home, ssh, other };
    const active = () => getConversationMachine()?.id;
    const open = (id: string) => { act(() => { moveConversation(testMount.servers.get(id)); }); };
    const measured = () => sent("/api/v1/the-world/metrics");
    const row = (id: string) => root.querySelector<HTMLElement>(`[data-commodore-id="${id}"] button`)!;
    const sent = (path: string) => Object.entries(servers).flatMap(([name, { captured }]) => captured.filter((request) => request.path === path).map(() => name));
    const world = readFleetCommodores;
    const { commodore } = await loadFeatureRegistry();
    // Only the World needs folder sizes, so nothing asks for them before it opens.
    expect(measured()).toEqual([]);

    // Opening the World gathers this fleet's machines, home first, and never another fleet's.
    act(() => { root.querySelector<HTMLButtonElement>(".the-world-portal-btn")!.click(); });
    await flushUi(1_200);
    expect(world().map(({ commodoreId, machine }) => [commodoreId, machine?.offline])).toEqual([[HOME_COMMODORE_ID, undefined], [WSL_COMMODORE_ID, false], [GONE_COMMODORE_ID, true]]);
    expect(serverOfCommodore(GONE_COMMODORE_ID)?.id).toBe("gone-box");
    expect(active()).toBe("home");
    expect(measured()).toContain("ssh");

    // Going back and forth never takes the World down, nor moves the list under the pointer.
    const list = root.querySelector<HTMLElement>(".objective-records-side-bar-chips")!;
    list.scrollTop = 120;
    for (const id of [WSL_COMMODORE_ID, HOME_COMMODORE_ID, WSL_COMMODORE_ID]) act(() => { row(id).click(); });
    await flushUi(300);
    expect(list.scrollTop).toBe(120);
    expect(getWorldStoreSnapshot().lifecycle).not.toBe("suspended");

    // A word, a stop and an approval reach their own machine, whichever machine's talk is open or opens meanwhile.
    const approve = (id: string) => JSON.stringify({ requests: [{ id, type: "commodore.description", status: "pending", createdAt: 1, payload: {} }] });
    act(() => { home.connection.emitEvent("approval:state", approve("ask-home")); ssh.connection.emitEvent("approval:state", approve("ask-ssh")); });
    const { answerApprovalInWorld, toggleCommodoreRoutineInWorld } = await import("../core/client/src/integration/world-bridge.js");
    for (const [here, there] of [["home", "ssh-box"], ["ssh-box", "home"]] as const) {
      open(here);
      const words = [sendToWorldCommodore(commodore, WSL_COMMODORE_ID, "to ssh"), sendToWorldCommodore(commodore, HOME_COMMODORE_ID, "to home"),
        answerApprovalInWorld("ask-ssh", "approve"), toggleCommodoreRoutineInWorld(WSL_COMMODORE_ID, "routine", true).catch(() => undefined)];
      open(there);
      await act(async () => { await Promise.all(words); });
    }
    const bodies = (server: typeof home, path: string) => server.captured.filter((request) => request.path === path).map(({ body }) => (JSON.parse(body) as { text?: string }).text);
    expect(bodies(ssh, "/api/v1/commodore/message")).toEqual(["to ssh", "to ssh"]);
    expect(bodies(home, "/api/v1/commodore/message")).toEqual(["to home", "to home"]);
    expect(sent("/api/v1/approvals/answer")).toEqual(["ssh", "ssh"]);
    expect(sent("/api/v1/commodore/routine-toggle")).toEqual(["ssh", "ssh"]);

    // A gift hat is one write on the Commodore's machine: nothing takes the worn hat off first.
    await act(async () => { await equipWorldProp(`commodore:${WSL_COMMODORE_ID}`, "head", "basic-hat-crown"); });
    const worldWrites = (server: typeof home) => server.captured.filter(({ path }) => path === "/api/v1/commodore/world").map(({ body }) => JSON.parse(body) as unknown);
    expect(worldWrites(ssh)).toEqual([{ commodoreId: WSL_COMMODORE_ID, giftHat: "crown" }]);
    expect(worldWrites(home)).toEqual([]);

    // A stop pressed inside the World's conversation goes where that Commodore lives, and the talk left open in the console stays.
    const panel = document.createElement("div");
    document.body.appendChild(panel);
    const panelRoot = createRoot(panel);
    const Stop = () => {
      const machine = useMachine();
      return <button type="button" onClick={() => { void stopCommodore(WSL_COMMODORE_ID, machine).catch(() => undefined); }}>stop</button>;
    };
    open("home");
    act(() => { panelRoot.render(<MachineStage server={testMount.servers.get("ssh-box")}><Stop /></MachineStage>); });
    act(() => { panel.querySelector("button")!.click(); });
    await flushUi(50);
    expect(sent("/api/v1/commodore/stop")).toEqual(["ssh"]);
    expect(active()).toBe("home");
    act(() => { panelRoot.unmount(); panel.remove(); });

    // A machine that drops keeps its Commodore in place and only loses its state.
    act(() => { ssh.connection.status.set("closed"); });
    await flushUi(100);
    expect(world().map(({ commodoreId, machine }) => [commodoreId, machine?.offline])).toEqual([[HOME_COMMODORE_ID, undefined], [WSL_COMMODORE_ID, true], [GONE_COMMODORE_ID, true]]);
    // Once an empty list arrives, a failed refresh must not bring back a stale roster.
    const goneStore = testMount.servers.get("gone-box");
    act(() => { replaceCommodoreList([], goneStore); });
    expect(world().some((row) => row.commodoreId === GONE_COMMODORE_ID)).toBe(false);
    await act(async () => { await refreshCommodoreList(goneStore); });
    expect(world().some((row) => row.commodoreId === GONE_COMMODORE_ID)).toBe(false);
    act(() => { ssh.connection.status.set("open"); });
    await flushUi(300);

    // Leaving the World comes back to the talk that was open, and every machine's news keeps arriving.
    open("ssh-box");
    await act(async () => { suspendTheWorld(); });
    await flushUi(300);
    expect(active()).toBe("ssh-box");
    act(() => { ssh.connection.emitEvent("approval:state", approve("ask-later")); });
    expect(approvalItems(testMount.servers.get("ssh-box")).map(({ id }) => id)).toEqual(["ask-later"]);
    expect(other.captured.some(({ path }) => path.startsWith("/api/v1/the-world"))).toBe(false);
    act(() => { unloadAllTheWorlds(); });
  });

  it("gathers one fleet's Commodores in Flow, keeps it open across machines, and sends each goal to the machine its Commodore lives on", async () => {
    const seed = { admiralSays: "Hello" } as const;
    const home = makeFakeServer({ ...seed, id: "home", kind: "home", label: "This computer",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }] });
    const ssh = makeFakeServer({ ...seed, id: "ssh-box", kind: "remote", accessPath: "ssh", label: "build-box",
      commodores: [{ id: WSL_COMMODORE_ID, name: "SSH Commodore", theaterId: HOME_THEATER_ID, objectiveId: WSL_OBJECTIVE_ID }] });
    const other = makeFakeServer({ ...seed, id: REMOTE_MACHINE_ID, kind: "remote", accessPath: "remote", label: "Studio Mac",
      commodores: [{ id: REMOTE_COMMODORE_ID, name: "Remote Commodore", theaterId: REMOTE_THEATER_ID, objectiveId: REMOTE_OBJECTIVE_ID }] });
    const bundle = createFakeScreenSlots({
      connections: [home.connection, ssh.connection, other.connection], home: home.connection,
      withWindow: true, withManage: true, withManaged: true, popupRoot: document.body, routeBase: "", storageInitial: { "fleet-console.locale": "en" },
    });
    let testMount!: ReturnType<typeof mountScreenForTest>;
    act(() => { testMount = mountScreenForTest(root, bundle.slots); activeHandle = testMount; });
    await flushUi(500);
    act(() => { openWholeCommandBoard(); });
    await flushUi(500);
    const names = () => {
      const trigger = root.querySelector<HTMLButtonElement>(".command-board-filter-trigger")!;
      act(() => { trigger.click(); });
      const found = [...root.querySelectorAll(".command-board-popover-item-name")].map((item) => item.textContent);
      act(() => { trigger.click(); });
      return found;
    };
    expect(names()).toEqual(["Home Commodore", "SSH Commodore"]);

    // The same board stands whichever machine's talk is open, and each goal goes home with its Commodore even if another talk opens meanwhile.
    const open = (id: string) => { act(() => { moveConversation(testMount.servers.get(id)); }); };
    const said = (server: typeof home) => server.captured.filter(({ path }) => path === "/api/v1/commodore/message").map(({ body }) => (JSON.parse(body) as { text: string }).text);
    for (const [here, there] of [["home", "ssh-box"], ["ssh-box", "home"]] as const) {
      open(here);
      await flushUi(200);
      expect(isCommandBoardOpen()).toBe(true);
      for (const [index, text] of ["to home", "to ssh"].entries()) {
        const targets = batchDoneTargets([{ commodoreId: [HOME_COMMODORE_ID, WSL_COMMODORE_ID][index], title: text, server: testMount.servers.get(["home", "ssh-box"][index]!) }] as never, ((key: string) => key) as never);
        const sending = dispatchBatchDonePrompt(targets, "Tidy up");
        open(there);
        await act(async () => { await sending; });
        open(here);
      }
    }
    expect(said(home)).toEqual(["Tidy up\nto home", "Tidy up\nto home"]);
    expect(said(ssh)).toEqual(["Tidy up\nto ssh", "Tidy up\nto ssh"]);

    // Another fleet starts from its own closed Flow, and holds only its own Commodores.
    act(() => { testMount.servers.openFleet(REMOTE_MACHINE_ID); });
    await flushUi(300);
    expect(isCommandBoardOpen()).toBe(false);
    act(() => { openWholeCommandBoard(); });
    await flushUi(400);
    expect(names()).toEqual(["Remote Commodore"]);
    expect(said(other)).toEqual([]);
  });

  it("unifies managed sidebar labels with manage popup, limits transitioning actions to Manage, and shows info restart banner", async () => {
    const home = makeFakeServer({
      id: "home",
      machineId: "home",
      kind: "home",
      label: "이 컴퓨터",
      status: "open",
      commodores: [{ id: HOME_COMMODORE_ID, name: "Home Commodore", theaterId: HOME_THEATER_ID, objectiveId: HOME_OBJECTIVE_ID }],
    });
    const wsl = makeFakeServer({
      id: WSL_CONNECTION_ID,
      machineId: WSL_CONNECTION_ID,
      kind: "remote",
      label: "fleet-ux-probe",
      status: "closed",
      commodores: [],
    });

    const bundle = createFakeScreenSlots({
      connections: [home.connection, wsl.connection],
      home: home.connection,
      withWindow: true,
      withManage: true,
      withManaged: true,
      popupRoot: document.body,
      routeBase: "",
      storageInitial: {
        "fleet-console.locale": "ko",
      },
    });
    bundle.managed!.targets.set(["home", WSL_CONNECTION_ID]);
    setManagedStates(bundle.managed!, [
      ["home", { lifecycle: "running", phase: null, actions: ["restart"] }],
      [WSL_CONNECTION_ID, { lifecycle: "stopped", phase: null, actions: ["start"] }],
    ]);

    let testMount!: ReturnType<typeof mountScreenForTest>;
    act(() => {
      testMount = mountScreenForTest(root, bundle.slots);
      activeHandle = testMount;
    });
    await flushUi(500);

    const cases: ReadonlyArray<{
      readonly state: ManagedServerState;
      readonly expectedLabel: string;
      readonly expectStartButton: boolean;
    }> = [
      { state: { lifecycle: "stopped", phase: null, actions: ["start"] }, expectedLabel: "중지됨", expectStartButton: true },
      { state: { lifecycle: "failed", phase: null, actions: ["start"] }, expectedLabel: "시작하지 못했어요", expectStartButton: true },
      { state: { lifecycle: "starting", phase: "starting", actions: [] }, expectedLabel: "시작 중", expectStartButton: false },
      { state: { lifecycle: "stopping", phase: "stopping", actions: [] }, expectedLabel: "종료 중", expectStartButton: false },
      { state: { lifecycle: "starting", phase: "installing", actions: [] }, expectedLabel: "설치 중", expectStartButton: false },
      { state: { lifecycle: "starting", phase: "restarting", actions: [] }, expectedLabel: "재시작 중", expectStartButton: false },
      { state: { lifecycle: "starting", phase: "updating", actions: [] }, expectedLabel: "런타임 업데이트 중", expectStartButton: false },
    ];

    for (const entry of cases) {
      act(() => {
        setManagedStates(bundle.managed!, [
          ["home", { lifecycle: "running", phase: null, actions: ["restart"] }],
          [WSL_CONNECTION_ID, entry.state],
        ]);
      });
      await flushUi(100);

      const notice = root.querySelector<HTMLLIElement>(`.unified-machine-notice[data-server-id="${WSL_CONNECTION_ID}"]`);
      expect(notice, `sidebar notice for ${entry.expectedLabel}`).not.toBeNull();
      expect(notice!.querySelector("p")?.textContent).toBe(`fleet-ux-probe WSL · ${entry.expectedLabel}`);
      expect(notice!.querySelector('[data-action="machine-card"]')).not.toBeNull();
      expect(notice!.querySelector('[data-action="managed-start"]') !== null).toBe(entry.expectStartButton);
    }

    // This fleet's own console disconnected during restarting -> info banner instead of red disconnected banner.
    act(() => {
      wsl.connection.status.set("open");
      setManagedStates(bundle.managed!, [
        ["home", { lifecycle: "running", phase: null, actions: ["restart"] }],
        [WSL_CONNECTION_ID, { lifecycle: "running", phase: null, actions: ["restart", "stop"] }],
      ]);
    });
    await flushUi(200);
    act(() => {
      setServerConnectionState(testMount.servers.get("home")!, "offline");
      setManagedStates(bundle.managed!, [
        ["home", { lifecycle: "starting", phase: "restarting", actions: [] }],
        [WSL_CONNECTION_ID, { lifecycle: "running", phase: null, actions: ["restart", "stop"] }],
      ]);
    });
    await flushUi(100);

    const infoBanner = root.querySelector<HTMLElement>(".console-link-banner.console-link-banner--info");
    expect(infoBanner).not.toBeNull();
    expect(infoBanner!.textContent).toContain("재시작 중…");
    expect(infoBanner!.querySelector("button")).toBeNull();

    // Outside restarting (ordinary disconnect while running) -> standard disconnected banner with reconnect button.
    act(() => {
      setManagedStates(bundle.managed!, [
        ["home", { lifecycle: "running", phase: null, actions: ["restart"] }],
        [WSL_CONNECTION_ID, { lifecycle: "running", phase: null, actions: ["restart", "stop"] }],
      ]);
    });
    await flushUi(100);

    expect(root.querySelector(".console-link-banner--info")).toBeNull();
    const offlineBanner = root.querySelector<HTMLElement>(".console-link-banner");
    expect(offlineBanner).not.toBeNull();
    expect(offlineBanner!.textContent).toContain("연결 끊김");
    expect(offlineBanner!.querySelector("button")).not.toBeNull();
  });
});
