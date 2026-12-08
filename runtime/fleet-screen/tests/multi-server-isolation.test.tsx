// @vitest-environment jsdom
import { selectConsole } from "./console-menu.js";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountScreenForTest, type ScreenTestMount } from "../core/client/src/app/mount-screen.js";
import { preloadObjectiveRecordsDesktop } from "../features/workspace/client/objective-records.js";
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
import {
  fillGroupComposerDraft,
  readGroupComposerDraftText,
} from "../features/execution/client/agent/chat/group/group-composer.js";
import { getComposerDraft } from "../features/execution/client/objective-view-state.js";
import { ensureCommanderExpanded } from "../features/workspace/client/sidebar/commander-expansion.js";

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
  readonly holdAttachmentUpload?: {
    readonly onStarted: (info: { readonly signal: AbortSignal | undefined; readonly release: () => void }) => void;
  };
  readonly liveAgentSession?: boolean;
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
    commander: { started: true, sessionName: `cmd-${seed.id}` },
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
          seenFeatureTours: ["commissioning", "taskforce"],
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
        let parsed: { commodoreId?: string; theaterId?: string } = {};
        try { parsed = JSON.parse(body) as { commodoreId?: string; theaterId?: string }; } catch { /* ignore */ }
        const matched = (parsed.commodoreId === undefined && parsed.theaterId === undefined)
          || parsed.commodoreId === seed.commodoreId
          || parsed.theaterId === seed.theaterId;
        return new Response(JSON.stringify({
          objectives: matched ? [objectiveBoardItem] : [],
          launch: { available: true },
        }), { status: 200 });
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
        const makeOk = () => new Response(JSON.stringify({
          id,
          name: `${seed.id}.png`,
          mimeType: "image/png",
          size: 68,
        }), { status: 200 });
        if (seed.holdAttachmentUpload) {
          const signal = init?.signal ?? undefined;
          return new Promise<Response>((resolve, reject) => {
            if (signal?.aborted) {
              reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
              return;
            }
            const onAbort = () => {
              reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            seed.holdAttachmentUpload!.onStarted({
              signal,
              release: () => {
                signal?.removeEventListener("abort", onAbort);
                resolve(makeOk());
              },
            });
          });
        }
        return makeOk();
      }
      if (reqPath.startsWith("/api/v1/agent/attachments/") && method === "DELETE") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/state") {
        return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/sessions") {
        const sessions = seed.liveAgentSession
          ? [{
            sessionId: seed.objectiveId,
            cwdLabel: `${seed.id}-repo`,
            status: "live",
            turnState: "ended",
            chatActive: true,
            createdAt: 1,
            theaterId: seed.theaterId,
            generation: `gen-${seed.id}`,
          }]
          : [];
        return new Response(JSON.stringify({ sessions }), { status: 200 });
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
  const prevGetContext = HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
  Range.prototype.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}),
  });
  HTMLCanvasElement.prototype.getContext = (function (this: HTMLCanvasElement, contextId: string) {
    // Provide a minimal 2D context for detached measurement canvases without activating intro or 3D WebGL loops.
    if (contextId !== "2d" || this.isConnected) return null;
    return {
      measureText: (text: string) => ({ width: Math.max(8, text.length * 8), actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }),
      fillRect() {},
      clearRect() {},
      fillText() {},
      strokeRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      save() {},
      restore() {},
      scale() {},
      translate() {},
      setTransform() {},
      drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData() {},
      createImageData: () => ({ data: new Uint8ClampedArray(4) }),
      font: "",
      fillStyle: "",
      strokeStyle: "",
      textBaseline: "alphabetic",
      globalAlpha: 1,
      canvas: { width: 800, height: 600 },
    };
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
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

function openCommodoreInUi(commodoreId: string): void {
  act(() => {
    expect(openCommodoreConversation(commodoreId)).toBe(true);
  });
}

describe("multi-server real App isolation & live stream verification (M1-다)", () => {
  let root: HTMLDivElement;
  let activeHandle: ScreenTestMount | null = null;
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

    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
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
    selectConsole(activeHandle, { label: "Beta Distinct" });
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

    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
    await flushUi(500);

    const appShellBefore = root.querySelector(".console-shell");
    expect(appShellBefore).not.toBeNull();
    expect(root.textContent).toContain("Alpha Commodore");
    expect(getState().objectiveRecords.map((r) => r.title)).toEqual(["Alpha Shared Objective"]);
    expect(root.querySelector(".objectives-commodore-mark-badge")?.textContent).toBe("1");
    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);

    // Seed Objective draft + uploaded attachment on Server A (real GroupComposer DOM + standalone composer store)
    const pngFile = makeTestPng();
    act(() => {
      fillGroupComposerDraft(SHARED_OBJECTIVE_ID, "ALPHA_SAME_ID_OBJ_DRAFT");
      const objDraft = getComposerDraft(SHARED_OBJECTIVE_ID);
      objDraft.setText("ALPHA_SAME_ID_OBJ_DRAFT");
      objDraft.addFile(pngFile);
    });
    const alphaFileInput = root.querySelector<HTMLInputElement>(".group-composer input[type='file']");
    expect(alphaFileInput).not.toBeNull();
    act(() => {
      Object.defineProperty(alphaFileInput!, "files", { configurable: true, value: [pngFile] });
      alphaFileInput!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flushUi(250);
    const alphaObjTextarea = root.querySelector<HTMLTextAreaElement>(
      "textarea.group-composer-input, textarea.agent-chat-composer-input",
    );
    expect(alphaObjTextarea?.value).toBe("ALPHA_SAME_ID_OBJ_DRAFT");
    expect(root.querySelectorAll(".group-composer img[src^='blob:']").length).toBeGreaterThanOrEqual(1);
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
    selectConsole(activeHandle, { label: "Beta Clone" });
    await flushUi(500);

    expect(root.querySelector(".console-shell")).toBe(appShellBefore);
    expect(root.textContent).toContain("Beta Commodore");
    expect(root.textContent).not.toContain("Alpha Commodore");
    expect(getState().objectiveRecords.map((r) => r.title)).toEqual(["Beta Shared Objective"]);
    expect(openAsks(SHARED_COMMODORE_ID)).toEqual([]);
    expect(root.querySelector(".objectives-commodore-mark-badge")).toBeNull();
    expect(serverB.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);

    // Same-ID Objective composer on Beta (both GroupComposer DOM/store and standalone store) must be empty, never Alpha's
    const betaObjTextarea = root.querySelector<HTMLTextAreaElement>(
      "textarea.group-composer-input, textarea.agent-chat-composer-input",
    );
    if (betaObjTextarea) {
      expect(betaObjTextarea.value).toBe("");
    }
    expect(readGroupComposerDraftText(SHARED_OBJECTIVE_ID)).toBe("");
    expect(root.querySelectorAll(".group-composer img[src^='blob:']").length).toBe(0);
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
    selectConsole(activeHandle, { label: "Alpha Clone" });
    await flushUi(500);
    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(root.querySelector(".objectives-commodore-mark-badge")?.textContent).toBe("1");
    expect(readGroupComposerDraftText(SHARED_OBJECTIVE_ID)).toBe("ALPHA_SAME_ID_OBJ_DRAFT");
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

    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
    await flushUi(500);
    expect(openAsks(SHARED_COMMODORE_ID)).toHaveLength(1);
    expect(root.querySelector(".objectives-commodore-mark-badge")?.textContent).toBe("1");

    selectConsole(activeHandle, { label: "Beta Clone" });
    await flushUi(200);

    // Alpha's open ask on the same commodoreId must not linger on Beta while Beta loads.
    expect(openAsks(SHARED_COMMODORE_ID)).toEqual([]);
    expect(root.querySelector(".objectives-commodore-mark-badge")).toBeNull();

    // Returning B -> A must restore Alpha's own ask badge rather than retaining Beta's view.
    selectConsole(activeHandle, { label: "Alpha Clone" });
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

    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
    await flushUi(500);

    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(serverA.connection.openStreams.has("/api/v1/agent/events")).toBe(true);

    // A -> B: Beta must open both long-lived SSE streams
    selectConsole(activeHandle, { label: "Beta Live" });
    await flushUi(500);
    expect(serverB.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(serverB.connection.openStreams.has("/api/v1/agent/events")).toBe(true);

    // B -> A: Alpha must reopen both long-lived SSE streams (not remain disconnected on agent/events)
    selectConsole(activeHandle, { label: "Alpha Live" });
    await flushUi(500);
    expect(serverA.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(serverA.connection.openStreams.has("/api/v1/agent/events")).toBe(true);
  });

  // In-flight Objective attachment uploads are bound to the originating `ServerStore.request` instead of transitional
  // `serverRequest`, so switching A -> B while an upload is in-flight does not abort it via `closeGenerationTransports`
  // (`ConnectionSwitchedError`) and preserves the user's attachment on B -> A.
  it("preserves an in-flight Objective attachment upload across A -> B -> A without aborting it on switch", async () => {
    let uploadSignal: AbortSignal | undefined;
    let releaseUpload: (() => void) | null = null;

    const serverA = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Upload",
      commodoreId: ALPHA_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: ALPHA_THEATER_ID,
      objectiveId: ALPHA_OBJECTIVE_ID,
      objectiveTitle: "Alpha Objective",
      attachmentId: "att-alpha-inflight",
      holdAttachmentUpload: {
        onStarted: ({ signal, release }) => {
          uploadSignal = signal;
          releaseUpload = release;
        },
      },
    });
    const serverB = makeFakeServer({
      id: "srv-b",
      kind: "remote",
      label: "Beta Upload",
      commodoreId: BETA_COMMODORE_ID,
      commodoreName: "Beta Commodore",
      theaterId: BETA_THEATER_ID,
      objectiveId: BETA_OBJECTIVE_ID,
      objectiveTitle: "Beta Objective",
      attachmentId: "att-beta-upload",
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
    await flushUi(500);

    // Begin attachment upload on Alpha via the real GroupComposer file input and confirm HTTP upload is held in-flight
    act(() => {
      fillGroupComposerDraft(ALPHA_OBJECTIVE_ID, "ALPHA_INFLIGHT_UPLOAD");
    });
    const alphaFileInput = root.querySelector<HTMLInputElement>(".group-composer input[type='file']");
    expect(alphaFileInput).not.toBeNull();
    act(() => {
      Object.defineProperty(alphaFileInput!, "files", { configurable: true, value: [makeTestPng("inflight.png")] });
      alphaFileInput!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flushUi(100);
    expect(releaseUpload, "POST /api/v1/agent/attachments should be in-flight on Server A").not.toBeNull();
    expect(root.querySelectorAll(".group-composer img[src^='blob:']").length).toBe(1);

    // Switch A -> B WHILE the upload is still in-flight, then allow Server A's upload response to finish
    serverB.captured.length = 0;
    selectConsole(activeHandle, { label: "Beta Upload" });
    await flushUi(300);
    act(() => { releaseUpload?.(); });
    await flushUi(300);

    // Originating upload must NOT have been aborted by ConnectionSwitchedError on switch
    expect(uploadSignal?.aborted).toBe(false);
    expect(
      serverB.captured.filter((req) => req.path.includes("att-alpha-inflight") || req.method === "DELETE"),
    ).toEqual([]);

    // Switch B -> A: Alpha's Objective draft & attachment must survive intact with no failure notice
    selectConsole(activeHandle, { label: "Alpha Upload" });
    await flushUi(500);
    expect(readGroupComposerDraftText(ALPHA_OBJECTIVE_ID)).toBe("ALPHA_INFLIGHT_UPLOAD");
    expect(root.querySelectorAll(".group-composer img[src^='blob:']").length).toBe(1);
    expect(root.querySelector(".fc-composer-attach-notice")).toBeNull();
  });

  it("seats the Commodore settings chips only in the Commodore composer — no routing pool chip, none in the commander composer — and stands the Settings card right under Routines", async () => {
    const server = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Chips",
      commodoreId: ALPHA_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: ALPHA_THEATER_ID,
      objectiveId: ALPHA_OBJECTIVE_ID,
      objectiveTitle: "Alpha Objective",
    });
    const bundle = createFakeScreenSlots({
      connections: [server.connection],
      home: server.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
    await flushUi(500);

    // The commander (objective) conversation's composer carries no settings chips.
    expect(root.querySelector(".group-composer")).not.toBeNull();
    expect(root.querySelector(".conversation-composer-trailing")).toBeNull();
    expect(root.querySelector(".commodore-composer-chips-switch")).toBeNull();

    // The Commodore composer seats the chips inside its capsule, just before send: Commodore model, Commander model, Theaters.
    openCommodoreInUi(ALPHA_COMMODORE_ID);
    await flushUi(300);
    const capsule = root.querySelector<HTMLElement>(".objectives-commodore-composer");
    expect(capsule?.classList.contains("has-trailing")).toBe(true);
    const trailing = capsule!.querySelector<HTMLElement>(":scope > .conversation-composer-trailing");
    expect(trailing?.querySelector(".commodore-composer-chips-switch")).not.toBeNull();
    expect(trailing?.nextElementSibling?.classList.contains("fc-composer-send")).toBe(true);
    expect(Array.from(trailing!.querySelectorAll<HTMLElement>(".commodore-composer-chip")).map((chip) => chip.dataset.section))
      .toEqual(["commodore", "commander", "theaters"]);
    expect(root.querySelector('.commodore-composer-chip[data-section="pool"]')).toBeNull();

    // The Theaters chip opens its popover with the advanced options (system prompt, auto memory, subagents) under the Theater list.
    act(() => { trailing!.querySelector<HTMLButtonElement>('.commodore-composer-chip[data-section="theaters"]')!.click(); });
    await flushUi(100);
    const popover = document.querySelector<HTMLElement>(".commodore-settings-popover");
    expect(popover?.querySelector(".commodore-composer-panel-theaters")).not.toBeNull();
    expect(popover?.querySelector(".commodore-composer-panel-advanced .objectives-commodore-advanced.is-inline")).not.toBeNull();

    // Right card stack: … Routines → Settings → divider → Browser.
    const stack = Array.from(root.querySelectorAll<HTMLElement>(".context-rail-stack > .context-rail-chip-slot, .context-rail-stack > hr"))
      .map((node) => node.tagName === "HR" ? "hr" : node.querySelector<HTMLElement>("[data-edge-chip]")?.dataset.edgeChip ?? "other");
    expect(stack.slice(stack.indexOf("routines"))).toEqual(["routines", "commodore-settings", "hr", "browser"]);
  });

  it("preserves same-ID commander expansion child objective row in the sidebar across A -> B -> A", async () => {
    const serverA = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Clone",
      commodoreId: SHARED_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: SHARED_THEATER_ID,
      objectiveId: SHARED_OBJECTIVE_ID,
      objectiveTitle: "Alpha Shared Objective",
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
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
    await flushUi(500);

    const getSidebar = () => root.querySelector<HTMLElement>(".objective-records-side-bar") ?? root.querySelector<HTMLElement>("aside");
    const readSidebarText = () => (getSidebar()?.textContent ?? "").replace(/\s+/g, " ").trim();

    // Expand Alpha's Commodore so its active child objective row is visible in the sidebar
    act(() => { ensureCommanderExpanded(SHARED_COMMODORE_ID); });
    await flushUi(300);
    expect(readSidebarText()).toContain("Alpha Shared Objective");

    // Switch A -> B: Beta sidebar renders Beta Commodore (not Alpha's child objective)
    selectConsole(activeHandle, { label: "Beta Clone" });
    await flushUi(500);
    expect(readSidebarText()).toContain("Beta Commodore");
    expect(readSidebarText()).not.toContain("Alpha Shared Objective");

    // Switch B -> A: Alpha's expanded Commodore MUST still show its child objective row without re-expanding
    selectConsole(activeHandle, { label: "Alpha Clone" });
    await flushUi(500);
    expect(readSidebarText()).toContain("Alpha Commodore");
    expect(readSidebarText()).toContain("Alpha Shared Objective");
  });

  it("sends zero Alpha IDs in Server B ticket POSTs, chat WebSocket fields, and outbound first frames during A -> B", async () => {
    const serverA = makeFakeServer({
      id: "srv-a",
      kind: "home",
      label: "Alpha Sockets",
      commodoreId: ALPHA_COMMODORE_ID,
      commodoreName: "Alpha Commodore",
      theaterId: ALPHA_THEATER_ID,
      objectiveId: ALPHA_OBJECTIVE_ID,
      objectiveTitle: "Alpha Objective",
      liveAgentSession: true,
    });
    const serverB = makeFakeServer({
      id: "srv-b",
      kind: "remote",
      label: "Beta Sockets",
      commodoreId: BETA_COMMODORE_ID,
      commodoreName: "Beta Commodore",
      theaterId: BETA_THEATER_ID,
      objectiveId: BETA_OBJECTIVE_ID,
      objectiveTitle: "Beta Objective",
      liveAgentSession: true,
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    act(() => { activeHandle = mountScreenForTest(root, bundle.slots); });
    await flushUi(600);

    // Confirm Server A opened live chat socket before switching A -> B
    expect(serverA.connection.sockets.some((s) => s.kind === "chat")).toBe(true);

    // Clear Server B observations and switch A -> B
    serverB.captured.length = 0;
    const betaSocketsBefore = serverB.connection.sockets.length;
    selectConsole(activeHandle, { label: "Beta Sockets" });
    await flushUi(600);

    const alphaTokens = [
      ALPHA_COMMODORE_ID,
      ALPHA_OBJECTIVE_ID,
      ALPHA_THEATER_ID,
      `sess-srv-a-${ALPHA_OBJECTIVE_ID}`,
    ];

    // Confirm Server B opened its own chat socket after A -> B
    const newBetaSockets = serverB.connection.sockets.slice(betaSocketsBefore);
    expect(newBetaSockets.some((s) => s.kind === "chat")).toBe(true);

    // 1) Chat ticket POSTs on Server B must contain 0 Alpha IDs
    const betaTicketLeaks = serverB.captured
      .filter((req) => req.path.endsWith("/ticket"))
      .filter((req) => alphaTokens.some((tok) => req.path.includes(tok) || req.body.includes(tok)));
    expect(betaTicketLeaks).toEqual([]);

    // 2) Chat WebSocket open fields and outbound first frames on Server B must contain 0 Alpha IDs
    const betaSocketLeaks = newBetaSockets.filter((opened) => {
      const serializedFields = JSON.stringify(opened.fields);
      const serializedFrames = opened.socket.sent
        .map((frame) => (typeof frame === "string" ? frame : ""))
        .join("\n");
      return alphaTokens.some((tok) => serializedFields.includes(tok) || serializedFrames.includes(tok));
    });
    expect(
      betaSocketLeaks.map((s) => ({ kind: s.kind, fields: s.fields, firstFrames: s.socket.sent.slice(0, 3) })),
    ).toEqual([]);
  });
});
