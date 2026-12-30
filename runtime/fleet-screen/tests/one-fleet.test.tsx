// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CONVERSATION_WORKBENCH_API_PATH } from "@fleet-console/protocol/features/workbench/shared/conversation";
import { UNIFIED_SIDEBAR_PATH } from "@fleet-console/protocol/desktop/console-section";
import { mountScreenForTest, type ScreenTestMount } from "../core/client/src/app/mount-screen.js";
import { createFakeScreenSlots, createFakeServerConnection, type FakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";
import { attachToCommodoreComposer, fillCommodoreComposerDraft } from "../features/commodore/client/commodore-inbox-section.js";
import { serverOfCommodore } from "../features/commodore/client/commodore-list.js";
import { readFleetTaskforces } from "../features/commodore/client/taskforce/fleet-taskforces.js";
import { fillGroupComposerDraft } from "../features/execution/client/agent/chat/group/group-composer.js";
import { FRESH_SURFACE_ID } from "../features/objectives/client/surface-ids.js";
import { ADMIRAL_TALK_AWAY, stepAdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { mountScreen } from "../index.js";
import type { CompanionChatTarget } from "../slots/index.js";
import { openModelsPage } from "../features/models/client/models-page-nav.js";
import { openCommanderConversation } from "../features/objectives/client/commanders/commander-navigation.js";
import { setGlobalSettingsField } from "../features/settings/client/global-settings-store.js";
import { closeSettingsModal, openSettingsModal } from "../features/settings/client/settings-door.js";
import { getConversationSurface } from "../features/workbench/client/conversation/conversation-surface-store.js";
import { openWorkbenchEntry } from "../features/workbench/client/conversation/workbench/workbench-store.js";
import { preloadObjectiveRecordsDesktop } from "../features/workbench/client/workbench.js";
import { getServerConsoleState } from "../core/client/src/integration/store.js";
import { findServer } from "../core/client/src/runtime/fleet.js";
import { openFleet } from "./console-menu.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Seed {
  readonly id: string;
  readonly kind: "home" | "remote";
  /** "ssh" is a machine of the home fleet. "remote" is another fleet, reached by an access link. */
  readonly accessPath: "loopback" | "ssh" | "remote";
  readonly label: string;
  readonly name: string;
  readonly digit: string;
  readonly theme?: "dark" | "light";
  readonly rooms?: readonly unknown[];
  /** Its one conversation is an ordinary chat, not a goal on the board. */
  readonly plainChat?: boolean;
  readonly boardReady?: Promise<void>;
  readonly admiral?: boolean;
  /** Its line is still down when the screen starts. */
  readonly late?: boolean;
}

/** Every id a machine owns starts with its own digit, so one search finds any id that reached the wrong machine. */
const uuid = (digit: string, kind: string): string => `${digit.repeat(8)}-${kind.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const HOME: Seed = { id: "home", kind: "home", accessPath: "loopback", label: "This computer", name: "Harbor", digit: "1" };
const BOX: Seed = { id: "build-box", kind: "remote", accessPath: "ssh", label: "build-box", name: "Dawn", digit: "2" };
const STUDIO: Seed = { id: "studio", kind: "remote", accessPath: "remote", label: "Studio Mac", name: "Studio", digit: "3", theme: "light" };
const commodoreOf = (seed: Seed): string => uuid(seed.digit, "a");
const objectiveOf = (seed: Seed): string => uuid(seed.digit, "b");
/** The Commander of this one has not started, so it has no record yet. */
const unstartedOf = (seed: Seed): string => uuid(seed.digit, "c");
const theaterOf = (seed: Seed): string => uuid(seed.digit, "d");
const approvalOf = (seed: Seed): string => uuid(seed.digit, "e");
const askOf = (seed: Seed): string => uuid(seed.digit, "f");

interface Machine {
  readonly seed: Seed;
  readonly connection: FakeServerConnection;
  readonly sent: { readonly method: string; readonly path: string; readonly body: string }[];
  /** While set, image uploads wait for `releaseUploads`. */
  holdUploads: boolean;
  releaseUploads(): void;
  /** The next message arrives, but its reply is lost on the way back. */
  loseNextReply: boolean;
  /** Nothing gets through. */
  unreachable: boolean;
}

function makeMachine(seed: Seed): Machine {
  const sent: Machine["sent"] = [];
  const waiting: (() => void)[] = [];
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
  const commodoreId = commodoreOf(seed);
  const theaters = [{ theaterId: theaterOf(seed), name: `${seed.name} folder`, label: `${seed.name} folder`, status: "available", path: `/tmp/${seed.id}` }];
  const board = (id: string, title: string, started: boolean) => ({
    id, commodoreId, theaterId: theaterOf(seed), title, note: "", attachments: [], results: [], planning: false, criteriaOpen: false, archived: false,
    hasSession: started, recorded: started, removed: null, done: null, commenced: started, stoppedAt: null, dueDate: null, today: false, addedBy: null, requestSource: null,
    awaitingReview: false, awaitingHandoff: false, handoff: null, extensions: [], extensionActive: false, executionMode: "members",
    commander: { started, sessionName: id, model: null, effort: null }, members: [], criteria: [], criteriaProposals: [], missions: [], decisions: [], consultations: [],
    personHolds: [], followups: [], followupBatches: [], followupHistory: null, origin: null, merged: [], createdAt: 1, boardUpdatedAt: 1,
  });
  let asks: readonly unknown[] = [{
    id: askOf(seed), at: 1, reason: `${seed.name} question`, objectiveId: null,
    questions: [{ id: "q", text: `${seed.name} question`, multiSelect: false, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }],
  }];
  const view = () => ({
    commodoreId, theaterIds: [theaterOf(seed)], enabled: true, active: true, boardReady: true, defaults: { backend: "claude", model: null, effort: null },
    run: { phase: "idle", totals: { actions: 0 } }, asks: { open: asks.length, objectives: {} }, state: { alias: `${seed.name} Commodore`, asks, theaters, routines: [], description: { text: "", rev: 0, updatedAt: 1 } },
  });
  let approvals: readonly unknown[] = [{ id: approvalOf(seed), type: "commodore.description", status: "pending", createdAt: 1, payload: { targetId: commodoreId } }];
  const received = new Set<string>();
  let uploads = 0;

  const answers: Readonly<Record<string, () => unknown>> = {
    "/api/v1/settings/global": () => ({ consolePortMode: "dynamic", consoleStaticPort: null, seenFeatureTours: ["commissioning", "taskforce"], theme: seed.theme ?? "dark", language: "en", experiments: { commodore: true, taskforce: true, admiral: seed.admiral === true } }),
    "/api/v1/admiral/state": () => ({ enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [] }),
    "/api/v1/admiral/transcript": () => ({ entries: [], clearedThrough: 0, hasMore: false }),
    "/api/v1/commodore/list": () => ({ commodores: [{ commodoreId, alias: `${seed.name} Commodore`, theaters, run: { phase: "idle", totals: { actions: 0 } }, openAskCount: asks.length }], order: [commodoreId], layout: { sections: [], unsectioned: [commodoreId] } }),
    "/api/v1/commodore/state": view,
    "/api/v1/commodore/roster": () => ({ v: 1, more: 0, sections: [], commodores: [{ id: commodoreId, name: `${seed.name} Commodore`, run: "quiet", preview: `${seed.name} is ready`, look: { base: 1, tone: "teal" }, commanders: [] }] }),
    [UNIFIED_SIDEBAR_PATH]: () => ({ v: 1, layout: null }),
    "/api/v1/commodore/cli-status": () => ({ status: "ready" }),
    "/api/v1/commodore/transcript": () => ({ entries: [{ seq: 1, at: 1, kind: "text", text: `${seed.name} said hello` }], hasMore: false, clearedThrough: 0 }),
    "/api/v1/commodore/ask/answer": () => { asks = []; return view(); },
    "/api/v1/taskforce/list": () => ({ taskforces: seed.rooms ?? [] }),
    "/api/v1/commodore/marketplaces/list": () => ({ plugins: [], marketplaces: [] }),
    "/api/v1/commodore/plugins/global/list": () => ({ plugins: [] }),
    "/api/v1/objectives/state": () => ({ objectives: seed.plainChat ? [] : [board(objectiveOf(seed), `${seed.name} goal`, true), board(unstartedOf(seed), `${seed.name} next goal`, false)], launch: { available: true } }),
    "/api/v1/objectives/records": () => ({ objectiveRecords: [{ id: objectiveOf(seed), commodoreId, theaterId: theaterOf(seed), type: "agent", title: `${seed.name} goal`, session: { harness: "claude-code" }, ts: { createdAt: 1, updatedAt: 1 } }] }),
    "/api/v1/objectives/records/archive": () => ({ entries: [], total: 0, revision: 1 }),
    "/api/v1/agent/state": () => ({ agentClis: [] }),
    "/api/v1/agent/sessions": () => ({ sessions: [{ sessionId: objectiveOf(seed), cwdLabel: seed.id, status: "live", turnState: "ended", chatActive: true, createdAt: 1, theaterId: theaterOf(seed), generation: `gen-${seed.id}` }] }),
    "/api/v1/approvals/list": () => ({ requests: approvals }),
    "/api/v1/approvals/answer": () => { approvals = []; return { ok: true }; },
    "/api/v1/avatars": () => ({ avatars: {} }),
    "/api/v1/updates/progress": () => ({ state: "idle" }),
    "/api/v1/updates/release-notes": () => ({ notes: [], sourceRef: "main", fetchedAt: 1, stale: false }),
  };
  const connection = createFakeServerConnection({
    id: seed.id, kind: seed.kind, accessPath: seed.accessPath, label: seed.label, status: seed.late ? "reconnecting" : "open",
    onRequest: (path, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? init.body : "";
      if (machine.unreachable) return json({ error: "upstream_unreachable" }, 502);
      sent.push({ method, path, body });
      if (path === "/api/v1/settings/global" && method === "PUT") return json({ state: { ...answers[path]!() as object, ...JSON.parse(body) as object } });
      if (path === "/api/v1/agent/attachments" && method === "POST") {
        const done = () => json({ id: `att-${seed.id}-${uploads += 1}` });
        return machine.holdUploads ? new Promise<Response>((resolve) => { waiting.push(() => resolve(done())); }) : done();
      }
      if (path.endsWith("/message-receipt")) {
        const { receiptKey } = JSON.parse(body) as { receiptKey: string };
        return json(received.has(receiptKey) ? { status: "accepted", result: { position: { seq: 2, at: 2 } } } : { status: "missing" });
      }
      if (path === "/api/v1/commodore/message" || path === "/api/v1/objectives/commander/message") {
        received.add((JSON.parse(body) as { receiptKey: string }).receiptKey);
        if (machine.loseNextReply) { machine.loseNextReply = false; throw new Error("connection lost"); }
        return json({ position: { seq: 2, at: 2 } });
      }
      const answer = () => json(answers[path]?.() ?? {});
      return path === "/api/v1/objectives/state" && seed.boardReady ? seed.boardReady.then(answer) : answer();
    },
  });
  const machine: Machine = {
    seed, connection, sent, holdUploads: false, loseNextReply: false, unreachable: seed.late === true,
    releaseUploads() { machine.holdUploads = false; for (const release of waiting.splice(0)) release(); },
  };
  return machine;
}

/** Everything that left for this machine. The home machine keeps the row order of the whole fleet, so that one save names every Commodore. */
function wire(machine: Machine): string {
  const requests = machine.sent.filter(({ path }) => path !== UNIFIED_SIDEBAR_PATH).map(({ method, path, body }) => `${method} ${path} ${body}`);
  const sockets = machine.connection.sockets.map(({ kind, fields, socket }) => `${kind} ${JSON.stringify(fields)} ${socket.sent.filter((frame) => typeof frame === "string").join(" ")}`);
  return [...requests, ...sockets].join("\n");
}
const ownedIds = (seed: Seed): readonly string[] => [commodoreOf(seed), objectiveOf(seed), unstartedOf(seed), theaterOf(seed), approvalOf(seed), askOf(seed), `att-${seed.id}`];
/** No machine was ever told an id that another one owns. */
function expectNoCrossing(...machines: readonly Machine[]): void {
  for (const machine of machines) {
    const lines = wire(machine).split("\n");
    expect(lines.some((line) => line.includes(commodoreOf(machine.seed))), `${machine.seed.id} was asked about its own`).toBe(true);
    for (const other of machines) {
      if (other === machine) continue;
      expect(lines.filter((line) => ownedIds(other.seed).some((id) => line.includes(id))), `${other.seed.id} ids sent to ${machine.seed.id}`).toEqual([]);
    }
  }
}
const bodies = (machine: Machine, path: string): readonly Record<string, unknown>[] =>
  machine.sent.filter((request) => request.path === path && request.method !== "GET").map(({ body }) => JSON.parse(body) as Record<string, unknown>);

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

describe("one fleet over several machines (real App)", () => {
  let root: HTMLDivElement;
  let mounted: ScreenTestMount | null = null;
  let unmount: (() => void) | null = null;
  let restoreDom: () => void;
  let talkTarget: CompanionChatTarget | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/");
    root = document.body.appendChild(document.createElement("div"));
    // Wide enough that an open conversation does not fold the sidebar.
    vi.stubGlobal("innerWidth", 2_400);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    restoreDom = stubJsdomEnv();
  });

  afterEach(() => {
    act(() => unmount?.());
    unmount = null;
    mounted = null;
    talkTarget = null;
    root.remove();
    restoreDom();
    resetRegisteredServerBootHooksForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  const flush = (ms = 400) => act(async () => { await preloadObjectiveRecordsDesktop(); await vi.advanceTimersByTimeAsync(ms); });
  const click = async (target: Element | null | undefined) => {
    expect(target).toBeTruthy();
    act(() => { (target as HTMLElement).click(); });
    await flush();
  };

  async function open(...seeds: readonly Seed[]) {
    const machines = seeds.map(makeMachine);
    const { slots } = createFakeScreenSlots({
      connections: machines.map(({ connection }) => connection), home: machines[0]!.connection,
      withWindow: true, withManage: true, popupRoot: document.body, routeBase: "", storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => { 
      if (talkTarget) unmount = mountScreen(root, slots, { initialTarget: talkTarget, onTalk: () => {} }).unmount;
      else { mounted = mountScreenForTest(root, slots); unmount = mounted.unmount; }
    });
    await flush(600);
    return machines;
  }

  const shell = () => root.querySelector(".console-shell");
  const sidebar = () => root.querySelector(".objective-records-side-bar");
  const openCommodore = (seed: Seed) => click(root.querySelector(`:is([data-commodore-id="${commodoreOf(seed)}"], [data-theater-id="${commodoreOf(seed)}"]) .side-bar-theater-activate`));
  const openGoal = async (seed: Seed) => { act(() => { openCommanderConversation(commodoreOf(seed), objectiveOf(seed)); }); await flush(); };
  const talk = () => root.querySelector<HTMLElement>(".objectives-commodore-composer-input");
  const goalTalk = () => root.querySelector<HTMLElement>(".group-composer-input");
  const write = async (seed: Seed, text: string) => { act(() => { fillCommodoreComposerDraft(commodoreOf(seed), text); }); await flush(50); };
  const say = async (seed: Seed, text: string) => { await write(seed, text); await click(root.querySelector(".objectives-commodore-composer .fc-composer-send")); };
  /** The line to a machine breaks and is tried again on its own. */
  const drop = ({ connection }: Machine) => act(() => { connection.status.set("reconnecting"); for (const stream of connection.openStreams) stream.state.set("connecting"); });
  const resume = ({ connection }: Machine) => act(() => { connection.status.set("open"); for (const stream of connection.openStreams) stream.state.set("open"); });
  const png = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });

  it("lists every machine's Commodores and rooms in one sidebar, and reads the last words of a room as plain text", async () => {
    const room = (id: string, name: string, text: string) => ({
      id, name, topic: name, members: [], createdAt: 1, lastSeq: 1, judging: [], counts: { person: 1, commodore: 0 }, preview: { seq: 1, at: 1, text, speaker: { kind: "person" } },
    });
    // A room moving to the fleet's lead stands on both machines for a while.
    await open(
      { ...HOME, rooms: [room("room-moved", "Harbor room", "Next: `design-kit` then **gateway**")] },
      { ...BOX, rooms: [room("room-moved", "Old copy", "old words"), room("room-box", "Dock room", "dock words")] },
    );
    const text = sidebar()?.textContent ?? "";
    for (const name of ["Harbor Commodore", "Dawn Commodore", "Harbor room", "Dock room"]) expect(text.split(name)).toHaveLength(2);
    // Every list a room is picked from takes the lead's copy.
    expect(readFleetTaskforces().map(({ name }) => name)).toEqual(["Harbor room", "Dock room"]);
    expect(text).toContain("Next: design-kit then gateway");
  });

  it("opens another machine's Commodore in the same screen and sends talk, answers and approvals only to the machine that keeps them", async () => {
    const [home, box] = await open(HOME, BOX) as [Machine, Machine];
    act(() => { openSettingsModal(); });
    await flush();
    const settings = () => document.querySelector(".settings-modal");
    const before = [shell(), sidebar(), settings()];
    expect(before.every(Boolean)).toBe(true);

    await openCommodore(BOX);
    expect(root.textContent).toContain("Dawn said hello");
    for (const [index, element] of [shell(), sidebar(), settings()].entries()) expect(element === before[index], `window ${index} stayed`).toBe(true);
    expect(root.querySelector(`[data-commodore-id="${commodoreOf(HOME)}"]`)).not.toBeNull();
    act(() => { closeSettingsModal(); });

    await say(BOX, "to the box");
    await openGoal(BOX);
    act(() => { fillGroupComposerDraft(objectiveOf(BOX), "to its Commander", serverOfCommodore(commodoreOf(BOX))); });
    await flush(50);
    await click(root.querySelector(".group-composer .fc-composer-send"));
    await openCommodore(HOME);
    await say(HOME, "to home");
    expect(bodies(box, "/api/v1/commodore/message")).toMatchObject([{ commodoreId: commodoreOf(BOX), text: "to the box" }]);
    expect(bodies(box, "/api/v1/objectives/commander/message")).toMatchObject([{ objectiveId: objectiveOf(BOX), text: "to its Commander" }]);
    expect(bodies(home, "/api/v1/commodore/message")).toMatchObject([{ commodoreId: commodoreOf(HOME), text: "to home" }]);

    await click(root.querySelector(".approval-entry"));
    const card = (id: string) => document.querySelector<HTMLElement>(`.approval-surface [aria-labelledby$="${id}"]`)!;
    await click(card(approvalOf(BOX)).querySelector(".approval-btn.is-primary"));
    await click(card(askOf(BOX)).querySelector(".approval-fold"));
    await click(card(askOf(BOX)).querySelector(".group-card-choice-pick"));
    await click(card(askOf(BOX)).querySelector(".group-card-send"));
    expect(bodies(box, "/api/v1/approvals/answer")).toEqual([{ id: approvalOf(BOX), decision: "approve" }]);
    expect(bodies(box, "/api/v1/commodore/ask/answer")).toMatchObject([{ commodoreId: commodoreOf(BOX), askId: askOf(BOX), answers: [{ selectedOptionIds: ["yes"] }] }]);
    expect(bodies(home, "/api/v1/approvals/answer")).toEqual([]);
    expect(bodies(home, "/api/v1/commodore/ask/answer")).toEqual([]);

    // A goal whose Commander has not started opens on its machine too.
    act(() => { openCommanderConversation(commodoreOf(BOX), unstartedOf(BOX)); });
    await flush();
    expect(getConversationSurface()).toMatchObject({ surfaceId: FRESH_SURFACE_ID, params: { objectiveId: unstartedOf(BOX) } });
    expect(shell() === before[0]).toBe(true);
    // Live chat of the opened goal, and nothing the other machine owns, crossed the wire.
    expect(box.connection.sockets.some(({ kind, fields }) => kind === "chat" && fields.objectiveId === objectiveOf(BOX))).toBe(true);
    expectNoCrossing(home, box);
  });

  it("opens a plain chat on another machine only after its board tells what the conversation is", async () => {
    let tell!: () => void;
    const told = new Promise<void>((resolve) => { tell = resolve; });
    const [home, box] = await open(HOME, { ...BOX, plainChat: true, boardReady: told }) as [Machine, Machine];
    const chats = () => box.connection.sockets.filter(({ kind }) => kind === "chat").map(({ fields }) => fields.objectiveId);
    await openGoal(BOX);
    expect(chats()).toEqual([]);
    tell();
    await flush();
    expect(root.querySelector(".agent-chat")).not.toBeNull();
    expect([...new Set(chats())]).toEqual([objectiveOf(BOX)]);
    expectNoCrossing(home, box);
  });

  it("offers to reconnect the main machine inside its own conversation while the other machine keeps working", async () => {
    const [home, box] = await open(HOME, BOX) as [Machine, Machine];
    const recovery = () => root.querySelector(".conversation-stage-connection-state");
    await openCommodore(HOME);
    act(() => { home.connection.status.set("closed"); });
    await flush();
    expect(root.querySelector(".screen-stop-overlay")).toBeNull();
    expect(recovery()).not.toBeNull();
    expect(talk()).toBeNull();
    await openCommodore(BOX);
    expect(recovery()).toBeNull();
    await say(BOX, "box goes on");
    expect(bodies(box, "/api/v1/commodore/message")).toMatchObject([{ text: "box goes on" }]);
  });

  it("opens a Commodore whose machine only came up after the screen did", async () => {
    const [home, box] = await open(HOME, { ...BOX, late: true }) as [Machine, Machine];
    await openCommodore(HOME);
    box.unreachable = false;
    resume(box);
    await flush(1_000);
    await openCommodore(BOX);
    expect(root.textContent).toContain("Dawn said hello");
    await say(BOX, "hello at last");
    expect(bodies(box, "/api/v1/commodore/message")).toMatchObject([{ text: "hello at last" }]);
    expectNoCrossing(home, box);
  });

  it("opens the picked Commodore, not the Admiral, from the Models screen and from a stopped machine's card", async () => {
    // The window opened its chat to type in, as the desktop app does.
    await import("../core/client/src/app/screen-window-frame.js");
    talkTarget = { connectionId: HOME.id, card: { x: 0, y: 0, width: 460, height: 620 }, talk: stepAdmiralTalk(ADMIRAL_TALK_AWAY, { type: "chat" }) };
    const [, box] = await open({ ...HOME, admiral: true }, BOX) as [Machine, Machine];
    const partner = () => root.querySelector('[data-testid="companion-partner-avatar"]')?.getAttribute("aria-label");
    for (const seed of [BOX, HOME]) {
      act(() => { openModelsPage(); });
      await flush();
      await openCommodore(seed);
      expect(partner()).toContain(`${seed.name} Commodore`);
    }
    await openCommodore(BOX);
    act(() => { box.connection.status.set("closed"); });
    await flush();
    await openCommodore(HOME);
    expect(partner()).toContain("Harbor Commodore");
  });

  it("keeps each machine's words and images while the person moves between conversations, and finishes an upload where it began", async () => {
    const [home, box] = await open(HOME, BOX) as [Machine, Machine];
    const boxServer = () => serverOfCommodore(commodoreOf(BOX));
    const images = () => root.querySelectorAll(".objectives-commodore-composer img[src^='blob:']").length;
    await openCommodore(BOX);
    await write(BOX, "box words");
    act(() => { openWorkbenchEntry("browser"); });
    box.holdUploads = true;
    act(() => { attachToCommodoreComposer(commodoreOf(BOX), [png("box.png")], boxServer()); });
    await openGoal(BOX);
    act(() => { fillGroupComposerDraft(objectiveOf(BOX), "box goal words", boxServer()); });
    await flush(50);

    await openGoal(HOME);
    expect(goalTalk()?.textContent?.trim()).toBe("");
    await openCommodore(HOME);
    expect(talk()?.textContent?.trim()).toBe("");
    expect(images()).toBe(0);
    await write(HOME, "home words");
    // The upload ends while the other machine's talk is open, and a quote sent there joins the words already written.
    act(() => { box.releaseUploads(); });
    act(() => { fillCommodoreComposerDraft(commodoreOf(BOX), "and a quote", { preserveExisting: true }); });
    await flush();
    expect(talk()?.textContent).toBe("home words");

    await openGoal(BOX);
    expect(goalTalk()?.textContent).toContain("box goal words");
    await openCommodore(BOX);
    expect(talk()?.textContent).toContain("box words");
    expect(talk()?.textContent).toContain("and a quote");
    expect(images()).toBe(1);
    await click(root.querySelector(".objectives-commodore-composer .fc-composer-send"));
    expect(bodies(box, "/api/v1/commodore/message")).toMatchObject([{ commodoreId: commodoreOf(BOX), attachmentIds: [`att-${BOX.id}-1`] }]);
    expect(talk()?.textContent?.trim()).toBe("");
    await openCommodore(HOME);
    expect(talk()?.textContent).toBe("home words");
    const layouts = (machine: Machine) => machine.sent.filter(({ method, path }) => method === "PUT" && path === CONVERSATION_WORKBENCH_API_PATH);
    expect(layouts(box).some(({ body }) => body.includes(commodoreOf(BOX)))).toBe(true);
    expect(home.sent.some(({ path }) => path.startsWith("/api/v1/agent/attachments"))).toBe(false);
    expect([...home.sent, ...box.sent].some(({ method }) => method === "DELETE")).toBe(false);
    expectNoCrossing(home, box);
  });

  it("says a broken line in the conversation it belongs to, keeps the words there, and connects again when asked", async () => {
    await import("../core/client/src/app/screen-window-frame.js");
    talkTarget = { connectionId: HOME.id, card: { x: 0, y: 0, width: 460, height: 620 }, talk: stepAdmiralTalk(ADMIRAL_TALK_AWAY, { type: "chat" }) };
    const [, box] = await open({ ...HOME, admiral: true }, BOX) as [Machine, Machine];
    const band = () => root.querySelector(".conversation-link-band");
    await openCommodore(BOX);
    drop(box);
    await flush(3_000);
    // A short break passes without a word.
    expect(band()).toBeNull();
    await flush(9_000);
    expect(band()?.textContent).toContain("Reconnect");
    expect(root.textContent).toContain("Dawn said hello");
    await openCommodore(HOME);
    expect(band()).toBeNull();
    await openCommodore(BOX);
    const asked = box.sent.length;
    await click(band()?.querySelector("button"));
    expect(box.sent.length).toBeGreaterThan(asked);
    resume(box);
    await flush(1_000);
    expect(band()).toBeNull();
    await say(BOX, "back again");
    expect(bodies(box, "/api/v1/commodore/message")).toMatchObject([{ text: "back again" }]);
  });

  it("comes back to the open conversation after a reload, waits for a machine that is late, and starts with the Admiral in a new window", async () => {
    await import("../core/client/src/app/screen-window-frame.js");
    talkTarget = { connectionId: HOME.id, card: { x: 0, y: 0, width: 460, height: 620 }, talk: stepAdmiralTalk(ADMIRAL_TALK_AWAY, { type: "chat" }) };
    const partner = () => root.querySelector('[data-testid="companion-partner-avatar"]')?.getAttribute("aria-label") ?? "";
    const place = () => getConversationSurface()?.params.commodoreId ?? null;
    const startAgain = async (type: "reload" | "navigate", ...seeds: readonly Seed[]) => {
      act(() => unmount?.());
      root.replaceChildren();
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type } as unknown as PerformanceEntry]);
      return await open({ ...HOME, admiral: true }, ...seeds);
    };
    await open({ ...HOME, admiral: true }, BOX);
    await openCommodore(BOX);

    await startAgain("reload", BOX);
    expect(partner()).toContain("Dawn Commodore");
    expect(root.textContent).toContain("Dawn said hello");

    const [, late] = await startAgain("reload", { ...BOX, late: true }) as [Machine, Machine];
    expect(place()).toBe(commodoreOf(BOX));
    // Nothing was read yet, so the screen claims neither an empty record nor a failed save.
    expect(root.querySelector(".objectives-commodore-failure")).toBeNull();
    expect(root.textContent).not.toContain("Nothing yet.");
    expect(root.textContent).toContain("Loading");
    late.unreachable = false;
    resume(late);
    await flush(1_000);
    expect(root.textContent).toContain("Dawn said hello");

    // A goal's conversation comes back too, on its own machine.
    await openGoal(BOX);
    await startAgain("reload", BOX);
    expect(getServerConsoleState(findServer(BOX.id)).activeObjectiveId).toBe(objectiveOf(BOX));

    // The one that was open is gone: the Admiral takes the screen instead of an empty conversation.
    await openCommodore(BOX);
    await startAgain("reload", { ...BOX, digit: "4" });
    expect(place()).toBeNull();

    await openCommodore({ ...BOX, digit: "4" });
    await startAgain("navigate", { ...BOX, digit: "4" });
    expect(place()).toBeNull();
  });

  it("keeps working on the other machines when one drops, and settles that machine's unanswered message there without sending it twice", async () => {
    const [home, box] = await open(HOME, BOX) as [Machine, Machine];
    await openCommodore(BOX);
    box.loseNextReply = true;
    await say(BOX, "sent before the drop");
    await write(BOX, "still writing");
    drop(box);
    await flush();
    expect(root.querySelector(`[data-commodore-id="${commodoreOf(BOX)}"]`)?.classList.contains("is-unified-dim")).toBe(true);
    expect(talk()?.textContent).toBe("still writing");

    await openCommodore(HOME);
    await say(HOME, "home goes on");
    expect(bodies(home, "/api/v1/commodore/message")).toMatchObject([{ text: "home goes on" }]);

    resume(box);
    await flush(1_000);
    await openCommodore(BOX);
    expect(root.textContent).toContain("sent before the drop");
    // The machine says the message had arrived, so the notice goes away without another send.
    await flush(6_000);
    expect(root.textContent).not.toContain("sent before the drop");
    expect(root.textContent).toContain("Dawn said hello");
    expect(talk()?.textContent).toBe("still writing");
    expect(bodies(box, "/api/v1/commodore/message")).toMatchObject([{ text: "sent before the drop" }]);
    // Nobody opened the plugin list, so no machine was asked for its catalog, not even after the line came back.
    expect([...home.sent, ...box.sent].some(({ path }) => path === "/api/v1/commodore/marketplaces/list")).toBe(false);
    expectNoCrossing(home, box);
  });

  it("stands the screen up anew for another fleet without the first one's data, and finds everything in place on the way back", async () => {
    const [home, box, studio] = await open(HOME, BOX, STUDIO) as [Machine, Machine, Machine];
    // One machine alone keeps the plain list, which marks its rows with the other attribute.
    const rows = () => [...root.querySelectorAll<HTMLElement>(".objective-records-side-bar [data-theater-id]")].map(({ dataset }) => dataset.commodoreId ?? dataset.theaterId);
    await openCommodore(BOX);
    await write(BOX, "box words");
    const first = shell();

    openFleet(mounted, { id: STUDIO.id });
    await flush(600);
    expect(shell()).not.toBeNull();
    expect(shell() === first).toBe(false);
    expect(rows()).toEqual([commodoreOf(STUDIO)]);
    expect(root.textContent).not.toMatch(/Harbor|Dawn/u);
    await openCommodore(STUDIO);
    expect(talk()?.textContent?.trim()).toBe("");
    await write(STUDIO, "studio words");
    // How the screen looks belongs to this computer. The rest of the settings belong to the fleet on screen.
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    await act(async () => {
      await setGlobalSettingsField("theme", "light");
      await setGlobalSettingsField("archiveRetentionDays", 30, mounted!.servers.getLead());
    });
    expect(bodies(home, "/api/v1/settings/global")).toEqual([{ theme: "light" }]);
    expect(bodies(studio, "/api/v1/settings/global")).toEqual([{ archiveRetentionDays: 30 }]);

    openFleet(mounted, { id: HOME.id });
    await flush(600);
    expect(new Set(rows())).toEqual(new Set([commodoreOf(HOME), commodoreOf(BOX)]));
    expect(root.textContent).toContain("Dawn said hello");
    expect(talk()?.textContent).toBe("box words");
    expect(root.textContent).not.toContain("Studio Commodore");
    openFleet(mounted, { id: STUDIO.id });
    await flush(600);
    expect(talk()?.textContent).toBe("studio words");
    expectNoCrossing(home, box, studio);
  });
});
