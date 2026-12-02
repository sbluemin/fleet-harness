// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MountScreen } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { getState, setState } from "../core/client/src/integration/store.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";
import { openCommodoreConversation } from "../features/commodore/client/commodore-conversation.js";
import {
  attachToCommodoreComposer,
  fillCommodoreComposerDraft,
} from "../features/commodore/client/commodore-inbox-section.js";
import { openAsks } from "../features/commodore/client/commodore-state.js";
import { getComposerDraft } from "../features/execution/client/objective-view-state.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHARED_COMMODORE_ID = "11111111-1111-4111-8111-111111111111";
const SHARED_THEATER_ID = "22222222-2222-4222-8222-222222222222";
const SHARED_OBJECTIVE_ID = "33333333-3333-4333-8333-333333333333";

const ALPHA_COMMODORE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALPHA_THEATER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ALPHA_OBJECTIVE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const BETA_COMMODORE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BETA_THEATER_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BETA_OBJECTIVE_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const PNG_1X1_BYTES = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
  (ch) => ch.charCodeAt(0),
);

function makeTestPng(name = "alpha.png"): File {
  return new File([PNG_1X1_BYTES], name, { type: "image/png" });
}

interface FakeServerSeed {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly theaterId: string;
  readonly objectiveId: string;
  readonly objectiveTitle: string;
  readonly openAskReason?: string;
  readonly attachmentId?: string;
  readonly holdCommodoreState?: boolean;
}

interface CapturedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

function makeFakeServer(seed: FakeServerSeed): {
  readonly connection: FakeServerConnection;
  readonly captured: CapturedRequest[];
} {
  const captured: CapturedRequest[] = [];
  const asks = seed.openAskReason
    ? [{
      id: `ask-${seed.id}`,
      commodoreId: seed.commodoreId,
      objectiveId: seed.objectiveId,
      reason: seed.openAskReason,
      createdAt: 1,
      settled: false,
      questions: [{
        header: "Scope",
        text: `Question from ${seed.label}?`,
        options: [{ label: "Yes", description: "Proceed" }],
      }],
    }]
    : [];

  const objectiveRecord = {
    id: seed.objectiveId,
    commodoreId: seed.commodoreId,
    theaterId: seed.theaterId,
    type: "agent",
    title: seed.objectiveTitle,
    ts: { createdAt: 1, updatedAt: 1 },
  };

  const objectiveBoardItem = {
    id: seed.objectiveId,
    commodoreId: seed.commodoreId,
    theaterId: seed.theaterId,
    title: seed.objectiveTitle,
    note: `Note for ${seed.label}`,
    attachments: [],
    results: [],
    planning: false,
    criteriaOpen: false,
    archived: false,
    removed: false,
    done: false,
    commenced: false,
    stoppedAt: null,
    awaitingReview: false,
    awaitingHandoff: false,
    commander: { started: false, sessionName: null },
    members: [],
    criteria: [],
    criteriaProposals: [],
    missions: [],
    decisions: [],
    consultations: [],
    inboxHolds: [],
    personHolds: [],
    followups: [],
    createdAt: 1,
    updatedAt: 1,
    ts: { createdAt: 1, updatedAt: 1 },
  };

  const commodoreSummary = {
    commodoreId: seed.commodoreId,
    alias: seed.commodoreName,
    theaters: [{
      theaterId: seed.theaterId,
      name: `${seed.commodoreName} Theater`,
      status: "available",
      path: `/tmp/${seed.id}/${seed.theaterId}`,
    }],
    run: { phase: "idle", totals: { actions: 0 } },
    openAskCount: asks.length,
  };

  const connection = createFakeServerConnection({
    id: seed.id,
    kind: seed.kind,
    label: seed.label,
    status: "open",
    onRequest: (reqPath, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? init.body : "";
      captured.push({ method, path: reqPath, body });

      if (reqPath === "/api/v1/settings/global") {
        return new Response(JSON.stringify({
          consolePortMode: "dynamic",
          consoleStaticPort: null,
          seenFeatureTours: ["commissioning"],
          theme: "dark",
          language: "en",
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/list") {
        return new Response(JSON.stringify({
          commodores: [commodoreSummary],
          order: [seed.commodoreId],
          layout: { sections: [], unsectioned: [seed.commodoreId] },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/state") {
        if (seed.holdCommodoreState) {
          return new Promise<Response>(() => undefined);
        }
        let requestedId = "";
        try { requestedId = (JSON.parse(body) as { commodoreId?: string }).commodoreId ?? ""; } catch { /* ignore */ }
        if (requestedId !== seed.commodoreId) {
          return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        }
        return new Response(JSON.stringify({
          commodoreId: seed.commodoreId,
          theaterIds: [seed.theaterId],
          enabled: true,
          active: true,
          boardReady: true,
          defaults: { backend: "claude", model: null, effort: null },
          run: { phase: "idle", totals: { actions: 0 } },
          asks: {
            open: asks.length,
            objectives: seed.openAskReason ? { [seed.objectiveId]: { title: seed.objectiveTitle } } : {},
          },
          state: {
            alias: seed.commodoreName,
            asks,
            theaters: commodoreSummary.theaters,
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
        let requestedId = "";
        try { requestedId = (JSON.parse(body) as { commodoreId?: string }).commodoreId ?? ""; } catch { /* ignore */ }
        const matched = requestedId === seed.commodoreId;
        return new Response(JSON.stringify({
          objectives: matched ? [objectiveBoardItem] : [],
          groups: [],
          launch: { available: true },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records/groups") {
        return new Response(JSON.stringify({ groups: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records/archive") {
        return new Response(JSON.stringify({ entries: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records") {
        return new Response(JSON.stringify({ objectiveRecords: [objectiveRecord] }), { status: 200 });
      }
      if (reqPath.startsWith("/api/v1/objectives/records/") && reqPath.endsWith("/describe")) {
        return new Response(JSON.stringify(null), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/attachments" && method === "POST") {
        const id = seed.attachmentId ?? `att-${seed.id}-1`;
        return new Response(JSON.stringify({
          id,
          name: `${seed.id}.png`,
          mimeType: "image/png",
          size: 68,
        }), { status: 200 });
      }
      if (reqPath.startsWith("/api/v1/agent/attachments/") && method === "DELETE") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/sessions") {
        return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/state") {
        return new Response(JSON.stringify({ sessions: [], active: null }), { status: 200 });
      }
      if (reqPath === "/api/v1/approvals/list") {
        return new Response(JSON.stringify({ requests: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/status") {
        return new Response(JSON.stringify({
          name: seed.label,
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
      if (reqPath === "/api/v1/avatars") {
        return new Response(JSON.stringify({ entries: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });

  return { connection, captured };
}

function stubJsdomEnv() {
  const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
  const prevRangeRect = Range.prototype.getBoundingClientRect;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;
  Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
  Range.prototype.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}),
  });
  URL.createObjectURL = () => "blob:http://localhost/fake-attachment";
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
    ?? [...root.querySelectorAll<HTMLButtonElement>(".screen-status-switch-btn")]
      .find((candidate) => candidate.textContent?.includes(label));
  expect(btn, `Server switcher entry "${label}" should be present`).not.toBeNull();
  expect(btn, `Server switcher entry "${label}" should be present`).not.toBeUndefined();
  act(() => { btn!.click(); });
}

function openCommodoreInUi(commodoreId: string): void {
  act(() => {
    expect(openCommodoreConversation(commodoreId)).toBe(true);
  });
}

describe("multi-server real App isolation & live stream verification (M1-다)", () => {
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
    resetRegisteredServerBootHooksForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setState({
      bootstrapped: false,
      objectiveRecords: [],
      objectiveRecordsHydrated: false,
      controlReclaimed: null,
      connection: "connecting",
      connectionLostAt: null,
    });
  });

  async function mountDistinctServersAndSwitchToB() {
    const serverA = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Distinct",
      commodoreId: ALPHA_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: ALPHA_THEATER_ID,
      objectiveId: ALPHA_OBJECTIVE_ID,
      objectiveTitle: "Alpha Objective",
      openAskReason: "Alpha pending decision",
      attachmentId: "att-alpha-only",
    });
    const serverB = makeFakeServer({
      id: "srv-b",
      kind: "remote",
      label: "Beta Distinct",
      commodoreId: BETA_COMMODORE_ID,
      commodoreName: "Beta Commodore",
      theaterId: BETA_THEATER_ID,
      objectiveId: BETA_OBJECTIVE_ID,
      objectiveTitle: "Beta Objective",
      attachmentId: "att-beta-only",
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(500);

    const pngFile = makeTestPng();
    act(() => {
      const objDraft = getComposerDraft(ALPHA_OBJECTIVE_ID);
      objDraft.setText("ALPHA_OBJ_DRAFT");
      objDraft.addFile(pngFile);
    });
    await flushUi(200);
    expect(serverA.captured.some((req) => req.method === "POST" && req.path === "/api/v1/agent/attachments")).toBe(true);

    serverB.captured.length = 0;
    clickServerChip(root, "Beta Distinct");
    await flushUi(600);
    return { serverA, serverB };
  }

  it("isolates same-ID servers across A -> B without remounting App (sidebar, commodore & objective drafts + attachments) and preserves Alpha drafts on B -> A", async () => {
    const serverA = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Clone",
      commodoreId: SHARED_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: SHARED_THEATER_ID,
      objectiveId: SHARED_OBJECTIVE_ID,
      objectiveTitle: "Alpha Shared Objective",
      openAskReason: "Alpha pending decision",
      attachmentId: "att-alpha-shared",
    });
    const serverB = makeFakeServer({
      id: "srv-b",
      kind: "remote",
      label: "Beta Clone",
      commodoreId: SHARED_COMMODORE_ID,
      commodoreName: "Beta Commodore",
      theaterId: SHARED_THEATER_ID,
      objectiveId: SHARED_OBJECTIVE_ID,
      objectiveTitle: "Beta Shared Objective",
      attachmentId: "att-beta-shared",
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(500);

    const appShellBefore = root.querySelector(".console-shell");
    expect(appShellBefore).not.toBeNull();
    expect(root.textContent).toContain("Alpha Commodore");
    expect(getState().objectiveRecords.map((r) => r.title)).toEqual(["Alpha Shared Objective"]);
    expect(root.querySelector(".objectives-commodore-mark-badge")?.textContent).toBe("1");
    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);

    // Seed Objective draft + uploaded attachment on Server A (default open Objective composer in DOM)
    const pngFile = makeTestPng();
    act(() => {
      const objDraft = getComposerDraft(SHARED_OBJECTIVE_ID);
      objDraft.setText("ALPHA_SAME_ID_OBJ_DRAFT");
      objDraft.addFile(pngFile);
    });
    await flushUi(250);
    const alphaObjTextarea = root.querySelector<HTMLTextAreaElement>("textarea.agent-chat-composer-input");
    expect(alphaObjTextarea?.value).toBe("ALPHA_SAME_ID_OBJ_DRAFT");
    expect(getComposerDraft(SHARED_OBJECTIVE_ID).read().attachments.length).toBe(1);

    // Open Alpha Commodore conversation in real App UI and seed Commodore draft + PNG attachment
    openCommodoreInUi(SHARED_COMMODORE_ID);
    await flushUi(250);
    act(() => {
      fillCommodoreComposerDraft(SHARED_COMMODORE_ID, "ALPHA_SAME_ID_COMM_DRAFT");
      attachToCommodoreComposer(SHARED_COMMODORE_ID, [pngFile]);
    });
    await flushUi(250);

    const alphaCommInput = root.querySelector<HTMLElement>(".objectives-commodore-composer-input");
    expect(alphaCommInput?.textContent).toContain("ALPHA_SAME_ID_COMM_DRAFT");
    expect(root.querySelectorAll("img[src^='blob:']").length).toBeGreaterThanOrEqual(1);

    // Switch A -> B without remounting <App />
    clickServerChip(root, "Beta Clone");
    await flushUi(500);

    expect(root.querySelector(".console-shell")).toBe(appShellBefore);
    expect(root.textContent).toContain("Beta Commodore");
    expect(root.textContent).not.toContain("Alpha Commodore");
    expect(getState().objectiveRecords.map((r) => r.title)).toEqual(["Beta Shared Objective"]);
    expect(openAsks(SHARED_COMMODORE_ID)).toEqual([]);
    expect(root.querySelector(".objectives-commodore-mark-badge")).toBeNull();
    expect(serverB.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);

    // Same-ID Objective composer on Beta (both DOM textarea and store) must be empty, never Alpha's
    const betaObjTextarea = root.querySelector<HTMLTextAreaElement>("textarea.agent-chat-composer-input");
    if (betaObjTextarea) {
      expect(betaObjTextarea.value).toBe("");
    }
    expect(getComposerDraft(SHARED_OBJECTIVE_ID).read().text).toBe("");
    expect(getComposerDraft(SHARED_OBJECTIVE_ID).read().attachments).toEqual([]);

    // Open same-ID Commodore on Beta: real DOM composer & attachments must be empty, never Alpha's
    openCommodoreInUi(SHARED_COMMODORE_ID);
    await flushUi(300);
    const betaCommInput = root.querySelector<HTMLElement>(".objectives-commodore-composer-input");
    expect(betaCommInput).not.toBeNull();
    expect(betaCommInput?.textContent?.trim() ?? "").toBe("");
    expect(root.querySelectorAll("img[src^='blob:']").length).toBe(0);

    // Switch B -> A: Alpha's Commodore & Objective drafts, attachments, and ask badge survive per-server retain
    clickServerChip(root, "Alpha Clone");
    await flushUi(500);
    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(root.querySelector(".objectives-commodore-mark-badge")?.textContent).toBe("1");
    expect(getComposerDraft(SHARED_OBJECTIVE_ID).read().text).toBe("ALPHA_SAME_ID_OBJ_DRAFT");
    expect(getComposerDraft(SHARED_OBJECTIVE_ID).read().attachments.length).toBe(1);
    openCommodoreInUi(SHARED_COMMODORE_ID);
    await flushUi(300);
    expect(root.querySelector<HTMLElement>(".objectives-commodore-composer-input")?.textContent).toContain("ALPHA_SAME_ID_COMM_DRAFT");
    expect(root.querySelectorAll("img[src^='blob:']").length).toBeGreaterThanOrEqual(1);
  });

  it("isolates same-ID openAsks and sidebar ask badge immediately on A -> B (before Beta /commodore/state resolves) and restores Alpha's badge on B -> A", async () => {
    const serverA = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Clone",
      commodoreId: SHARED_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: SHARED_THEATER_ID,
      objectiveId: SHARED_OBJECTIVE_ID,
      objectiveTitle: "Alpha Shared Objective",
      openAskReason: "Alpha pending decision",
    });
    const serverB = makeFakeServer({
      id: "srv-b",
      kind: "remote",
      label: "Beta Clone",
      commodoreId: SHARED_COMMODORE_ID,
      commodoreName: "Beta Commodore",
      theaterId: SHARED_THEATER_ID,
      objectiveId: SHARED_OBJECTIVE_ID,
      objectiveTitle: "Beta Shared Objective",
      holdCommodoreState: true,
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(500);
    expect(openAsks(SHARED_COMMODORE_ID)).toHaveLength(1);
    expect(root.querySelector(".objectives-commodore-mark-badge")?.textContent).toBe("1");

    clickServerChip(root, "Beta Clone");
    await flushUi(200);

    // Alpha's open ask on the same commodoreId must not linger on Beta while Beta loads.
    expect(openAsks(SHARED_COMMODORE_ID)).toEqual([]);
    expect(root.querySelector(".objectives-commodore-mark-badge")).toBeNull();

    // Returning B -> A must restore Alpha's own ask badge rather than retaining Beta's view.
    clickServerChip(root, "Alpha Clone");
    await flushUi(500);
    expect(openAsks(SHARED_COMMODORE_ID)).toHaveLength(1);
    expect(root.querySelector(".objectives-commodore-mark-badge")?.textContent).toBe("1");
  });

  it("sends zero Alpha IDs (commodore, objective, theater, attachment) to Server B over the wire during A -> B switch", async () => {
    const { serverB } = await mountDistinctServersAndSwitchToB();

    const alphaTokens = [ALPHA_COMMODORE_ID, ALPHA_OBJECTIVE_ID, ALPHA_THEATER_ID, "att-alpha-only"];
    const leaksToB = serverB.captured.filter((req) =>
      alphaTokens.some((tok) => req.path.includes(tok) || req.body.includes(tok)),
    );
    expect(leaksToB.map((r) => `${r.method} ${r.path} ${r.body}`.trim())).toEqual([]);
  });

  it("keeps objectives/events and agent/events open on B during A -> B and reopens both on A after A -> B -> A", async () => {
    const serverA = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Live",
      commodoreId: SHARED_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: SHARED_THEATER_ID,
      objectiveId: SHARED_OBJECTIVE_ID,
      objectiveTitle: "Alpha Shared Objective",
    });
    const serverB = makeFakeServer({
      id: "srv-b",
      kind: "remote",
      label: "Beta Live",
      commodoreId: SHARED_COMMODORE_ID,
      commodoreName: "Beta Commodore",
      theaterId: SHARED_THEATER_ID,
      objectiveId: SHARED_OBJECTIVE_ID,
      objectiveTitle: "Beta Shared Objective",
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreen(root, bundle.slots); });
    await flushUi(500);

    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(serverA.connection.openStreams.has("/api/v1/agent/events")).toBe(true);

    // A -> B: Beta must open both long-lived SSE streams
    clickServerChip(root, "Beta Live");
    await flushUi(500);
    expect(serverB.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(serverB.connection.openStreams.has("/api/v1/agent/events")).toBe(true);

    // B -> A: Alpha must reopen both long-lived SSE streams (not remain disconnected on agent/events)
    clickServerChip(root, "Alpha Live");
    await flushUi(500);
    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(serverA.connection.openStreams.has("/api/v1/agent/events")).toBe(true);
  });
});
