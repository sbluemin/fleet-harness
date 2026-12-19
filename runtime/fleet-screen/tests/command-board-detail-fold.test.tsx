// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import {
  bindActiveServerForTest,
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { replaceCommodoreList } from "../features/commodore/client/commodore-list.js";
import { upsertObjectiveLocally } from "../features/objectives/client/objectives-state.js";
import { CommandBoardStage } from "../features/workspace/client/command-board/command-board.js";
import { CommandBoardCardSheet } from "../features/workspace/client/command-board/command-board-card-sheet.js";
import type { CommandBoardCardItem } from "../features/workspace/client/command-board/command-board-data.js";
import { shouldShowCardRetroRefsButton } from "../features/workspace/client/command-board/command-board-retro-refs.js";
import { installObjectiveState } from "../features/objectives/client/objectives-state.js";
import {
  OBJECTIVE_DETAIL_FOLD_KEY,
  foldEntryKey,
  readFoldOverrides,
} from "../features/workspace/client/command-board/command-board-detail-fold.js";

const COMMODORE = "cmd-fold";

function mission(id: string, title: string, done = false) {
  return {
    id, title, text: `${title} body`, done, prerequisites: [], why: {}, member: null,
    objectiveId: null, sessionName: null, records: [], seen: 0,
  };
}

function makeObjective(id: string, patch: Partial<Record<string, unknown>> = {}): Objective {
  return {
    id,
    commodoreId: COMMODORE,
    theaterId: "th-fold",
    title: `Objective ${id}`,
    note: "Short brief.",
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
    commander: { started: true, sessionName: `cmd-${id}` },
    members: [],
    criteria: [],
    criteriaProposals: [],
    missions: [mission("m1", "First mission"), mission("m2", "Second mission")],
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
    ...patch,
  } as unknown as Objective;
}

let testStorage: BoundTestStorage | null = null;
let server: ServerStore | null = null;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  testStorage = bindTestStorage();
  const conn = createFakeServerConnection({
    id: "srv-fold", kind: "home", status: "open",
    onRequest: async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }),
  });
  server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  const unbind = bindActiveServerForTest(server);
  cleanups.push(() => { unbind(); server?.dispose(); server = null; });
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  testStorage?.unbind();
  testStorage = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render(objective: Objective, column: CommandBoardCardItem["column"], props: Record<string, unknown> = {}) {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  cleanups.push(() => { act(() => root.unmount()); node.remove(); });
  const item = { objective, column, commodoreId: COMMODORE, note: objective.note, due: null } as unknown as CommandBoardCardItem;
  const draw = (extra: Record<string, unknown>) => act(() => {
    root.render(createElement(CommandBoardCardSheet, {
      objectiveId: objective.id, item, language: "en", onClose: () => {}, ...props, ...extra,
    }));
  });
  draw({});
  return { node, rerender: draw };
}

function section(node: HTMLElement, name: string) {
  return node.querySelector<HTMLElement>(`[data-sheet-section="${name}"]`)!;
}

function sectionToggle(node: HTMLElement, name: string) {
  return section(node, name).querySelector<HTMLButtonElement>(".command-board-sheet-sec-toggle")!;
}

// 목표 상세 접힘의 저장 무결성: 사람이 바꾼 것만 저장하고, 딥링크 강제 펼침은 저장하지 않는다.
describe("objective detail fold storage", () => {
  it("writes the person's toggle per objective to server storage and lets status defaults keep following", () => {
    const objective = makeObjective("obj-persist", { criteria: [{ id: "c1", text: "Criterion", by: "human" }] });
    const view = render(objective, "active");
    const entry = foldEntryKey(COMMODORE, objective.id);

    act(() => { sectionToggle(view.node, "missions").click(); });
    expect(section(view.node, "missions").dataset.fold).toBe("closed");
    expect(readFoldOverrides(entry, server)).toEqual({ "s:missions": false });
    const stored = JSON.parse(server!.storage.get(OBJECTIVE_DETAIL_FOLD_KEY) ?? "[]") as [string, string][];
    expect(stored).toEqual([[entry, JSON.stringify({ "s:missions": false })]]);

    // 기본값으로 되돌리면 저장 항목이 사라진다.
    act(() => { sectionToggle(view.node, "missions").click(); });
    expect(readFoldOverrides(entry, server)).toEqual({});
    expect(server!.storage.get(OBJECTIVE_DETAIL_FOLD_KEY)).toBeNull();

    // 건드리지 않은 구역은 상태가 바뀌면 새 기본값을 따른다.
    expect(section(view.node, "criteria").dataset.fold).toBe("closed");
    view.rerender({ item: { objective, column: "review", commodoreId: COMMODORE, note: objective.note, due: null } });
    expect(section(view.node, "criteria").dataset.fold).toBe("open");
  });

  it("force-opens a deep-link target over a stored override without persisting it", () => {
    const objective = makeObjective("obj-deep");
    const entry = foldEntryKey(COMMODORE, objective.id);
    const view = render(objective, "active");

    // 사람이 임무 구역을 접어 두었다(덮어쓰기 저장).
    act(() => { sectionToggle(view.node, "missions").click(); });
    expect(section(view.node, "missions").dataset.fold).toBe("closed");
    expect(readFoldOverrides(entry, server)).toEqual({ "s:missions": false });

    // 딥링크는 구역과 대상 임무를 강제로 펼치되 저장값은 건드리지 않는다.
    view.rerender({ focusMissionId: "m2", focusNonce: 1 });
    expect(section(view.node, "missions").dataset.fold).toBe("open");
    expect(view.node.querySelector('[data-mission-id="m2"] .command-board-sheet-mission-top')!.getAttribute("aria-expanded")).toBe("true");
    expect(readFoldOverrides(entry, server)).toEqual({ "s:missions": false });
    expect(JSON.parse(server!.storage.get(OBJECTIVE_DETAIL_FOLD_KEY) ?? "[]")).toEqual([[entry, JSON.stringify({ "s:missions": false })]]);

    // 딥링크가 바뀌면 사람의 선택으로 돌아간다.
    view.rerender({ focusMissionId: undefined, section: "evidence", focusNonce: 2 });
    expect(section(view.node, "missions").dataset.fold).toBe("closed");
  });
});

it("opens a card's latest decision in the existing drawer and keeps consultation-only goals in full chat", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  replaceCommodoreList([{ commodoreId: COMMODORE, name: "Alpha", active: true, run: { phase: "idle" }, theaters: [] } as never]);
  const question = { text: "Which?", options: [], multiSelect: false };
  const consultations = [{ id: "q1", at: 1, by: "commander", question: "Advice?" }];
  upsertObjectiveLocally(makeObjective("empty"));
  upsertObjectiveLocally(makeObjective("consult", { consultations }));
  upsertObjectiveLocally(makeObjective("decision", {
    consultations, actionCounts: { steer: 2 },
    decisions: [
      { id: "edited", at: 2, updatedAt: 4, question, answer: { selectedOptionIds: [], text: "**Ship**\nDetails" } },
      { id: "other", at: 3, question, answer: { selectedOptionIds: [], text: "Wait" } },
    ],
  }));
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  cleanups.push(() => { act(() => root.unmount()); node.remove(); });
  act(() => root.render(createElement(CommandBoardStage)));

  const summary = (id: string) => node.querySelector<HTMLButtonElement>(`[data-command-board-card="${id}"] .command-board-card-conversation`);
  const drawer = () => node.querySelector('.command-board-chat-layer[data-open="true"]');
  expect(summary("empty")).toBeNull();
  expect(summary("decision")?.textContent).toContain("1 · ");
  expect(summary("decision")?.textContent).toContain("2 · Ship");
  act(() => summary("decision")!.click());
  expect(drawer()?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  expect(drawer()?.querySelector('[data-decision-id="edited"] strong')?.textContent).toBe("Ship");

  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(drawer()).toBeNull();
  expect(node.querySelector('[data-command-board-sheet="decision"]')).not.toBeNull();
  act(() => summary("decision")!.click());
  expect(drawer()?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  act(() => summary("consult")!.click());
  expect(drawer()?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(drawer()?.textContent).toContain("Advice?");
  act(() => node.querySelector<HTMLButtonElement>('[data-command-board-card="decision"] .command-board-card-title')!.click());
  expect(drawer()?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
});

// 반영된 지난 아쉬움 계약: 출처별 선택 항목만 Retrospective로 표시하고, 소유자·인계 시각·소실·삭제·일시 실패를 구분한다.
describe("applied retrospective refs in card detail", () => {
  function installApi(handler: (path: string, body: Record<string, unknown>) => Promise<Response>) {
    const subscribers = new Map<string, Set<(payload: unknown) => void>>();
    const cleanup = installObjectiveState({
      api: {
        fetch: (path: string, init?: RequestInit) => handler(path, JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>),
      },
      consoleEvents: {
        subscribe: (channel: string, listener: (payload: unknown) => void) => {
          const set = subscribers.get(channel) ?? new Set();
          set.add(listener);
          subscribers.set(channel, set);
          return () => { set.delete(listener); };
        },
      },
      consoleState: {
        getObjectiveRecords: () => [],
        getActiveObjectiveId: () => null,
        subscribe: () => () => undefined,
      },
      objectiveRecords: { focus: () => undefined },
    } as never);
    cleanups.push(cleanup);
    return (channel: string, payload: unknown) => {
      for (const fn of subscribers.get(channel) ?? []) fn(payload);
    };
  }

  async function flushMicrotasks() {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  it("renders selected point/ifOnly per source, guards owner/handoff/delete transitions, and retries transient errors", async () => {
    const archivedSource = makeObjective("src-archived", {
      title: "Archived capture run",
      archived: true,
      done: { at: 1_500 },
      handoff: {
        by: "commander",
        at: 1_000,
        retrospective: {
          wentWell: [{ point: "Fast build", because: "Cached workspace" }],
          fellShort: [
            { point: "Missed seed length", ifOnly: "Check long title seed before capture" },
            { point: "Unselected miss", ifOnly: "Should not appear" },
            { point: "Forgot consult before stop", ifOnly: "Consult before stopping isolated console" },
          ],
        },
      },
    });
    const extendedSource = makeObjective("src-extended", {
      title: "Extended popover run",
      handoff: {
        by: "commander",
        at: 3_000,
        retrospective: { wentWell: [], fellShort: [{ point: "Wrong round handoff", ifOnly: "Must not substitute" }] },
      },
      extensions: [{
        n: 1, at: 2_500, context: "Round 2", missionIds: [], criterionIds: [],
        previousHandoff: {
          by: "commander",
          at: 2_000,
          retrospective: {
            wentWell: [{ point: "Good motion", because: "Used FLIP" }],
            fellShort: [{ point: "Short motion missed", ifOnly: "Record click and capture together" }],
          },
        },
      }],
    });
    const otherOwnerSource = makeObjective("src-other-owner", {
      commodoreId: "cmd-other",
      title: "Secret other commodore",
      done: { at: 4_500 },
      handoff: { by: "commander", at: 4_000, retrospective: { wentWell: [], fellShort: [{ point: "Leaked point", ifOnly: "Leaked ifOnly" }] } },
    });
    const flakySource = makeObjective("src-flaky", {
      title: "Flaky archived source",
      archived: true,
      done: { at: 5_500 },
      handoff: { by: "commander", at: 5_000, retrospective: { wentWell: [], fellShort: [{ point: "Retry succeeded point", ifOnly: "Retry succeeded ifOnly" }] } },
    });

    const objectivesById = new Map<string, Objective>([
      [archivedSource.id, archivedSource],
      [extendedSource.id, extendedSource],
      [otherOwnerSource.id, otherOwnerSource],
      [flakySource.id, flakySource],
    ]);
    let flakyAttempts = 0;

    const emit = installApi(async (path, body) => {
      if (path !== "/objectives/objective/get") return Response.json({ error: "not_found" }, { status: 404 });
      const id = String(body.objectiveId ?? "");
      if (id === flakySource.id && flakyAttempts++ === 0) return Response.json({ error: "temporary_failure" }, { status: 503 });
      const found = objectivesById.get(id);
      return found ? Response.json({ objective: found }) : Response.json({ error: "unknown_objective" }, { status: 404 });
    });

    const target = makeObjective("obj-with-refs", {
      commenced: false,
      done: null,
      planning: true,
      retrospectiveRefs: [
        { sourceObjectiveId: archivedSource.id, handoffAt: 1_000, index: 0 },
        { sourceObjectiveId: archivedSource.id, handoffAt: 1_000, index: 2 },
        { sourceObjectiveId: extendedSource.id, handoffAt: 2_000, index: 0 },
        { sourceObjectiveId: extendedSource.id, handoffAt: 9_999, index: 0 },
        { sourceObjectiveId: otherOwnerSource.id, handoffAt: 4_000, index: 0 },
        { sourceObjectiveId: "src-deleted", handoffAt: 6_000, index: 0 },
        { sourceObjectiveId: flakySource.id, handoffAt: 5_000, index: 0 },
      ],
    });
    objectivesById.set(target.id, target);

    const view = render(target, "active");
    await flushMicrotasks();

    const retroSection = section(view.node, "retroRefs");
    expect(retroSection.dataset.fold).toBe("open");

    const archivedEl = retroSection.querySelector<HTMLElement>('[data-retro-source="src-archived"]')!;
    expect(archivedEl.textContent).toContain("Archived capture run");
    expect(archivedEl.textContent).toContain("Missed seed length");
    expect(archivedEl.textContent).toContain("Forgot consult before stop");
    expect(archivedEl.textContent).not.toContain("Fast build");
    expect(archivedEl.textContent).not.toContain("Unselected miss");

    const extendedEl = retroSection.querySelector<HTMLElement>('[data-retro-source="src-extended"]')!;
    expect(extendedEl.textContent).toContain("Short motion missed");
    expect(extendedEl.textContent).not.toContain("Wrong round handoff");
    expect(extendedEl.textContent).toContain("1 referenced item(s) could not be found.");

    const otherEl = retroSection.querySelector<HTMLElement>('[data-retro-source="src-other-owner"]')!;
    expect(otherEl.dataset.retroState).toBe("missing");
    expect(otherEl.textContent).not.toContain("Secret other commodore");
    expect(retroSection.querySelector<HTMLElement>('[data-retro-source="src-deleted"]')!.dataset.retroState).toBe("missing");

    // Transient 503 recovers on Retry.
    const flakyEl = retroSection.querySelector<HTMLElement>('[data-retro-source="src-flaky"]')!;
    expect(flakyEl.dataset.retroState).toBe("error");
    act(() => { flakyEl.querySelector<HTMLButtonElement>("button")!.click(); });
    await flushMicrotasks();
    expect(retroSection.querySelector<HTMLElement>('[data-retro-source="src-flaky"]')!.dataset.retroState).toBe("resolved");

    // Deleting a hydrated source later transitions cleanly to missing instead of getting stuck in loading.
    objectivesById.delete(archivedSource.id);
    act(() => { emit("objectives:objective", { op: "remove", commodoreId: COMMODORE, objectiveId: archivedSource.id }); });
    await flushMicrotasks();
    expect(retroSection.querySelector<HTMLElement>('[data-retro-source="src-archived"]')!.dataset.retroState).toBe("missing");
  });

  it("hides card front trigger once commenced or empty while keeping detail accessible after commence", () => {
    const preCommencePlanned = makeObjective("obj-pre", {
      commenced: false, done: null, planning: true, hasSession: true,
      commander: { started: true, sessionName: "cmd-pre" },
      retrospectiveRefs: [{ sourceObjectiveId: "src-1", handoffAt: 1_000, index: 0 }],
    });
    const commenced = makeObjective("obj-live", {
      commenced: true, done: null,
      retrospectiveRefs: [{ sourceObjectiveId: "src-1", handoffAt: 1_000, index: 0 }],
    });
    const completed = makeObjective("obj-done", {
      commenced: true, done: { at: 2_000 },
      retrospectiveRefs: [{ sourceObjectiveId: "src-1", handoffAt: 1_000, index: 0 }],
    });
    const empty = makeObjective("obj-empty", { commenced: false, done: null, retrospectiveRefs: [] });

    expect(shouldShowCardRetroRefsButton(preCommencePlanned)).toBe(true);
    expect(shouldShowCardRetroRefsButton(commenced)).toBe(false);
    expect(shouldShowCardRetroRefsButton(completed)).toBe(false);
    expect(shouldShowCardRetroRefsButton(empty)).toBe(false);

    expect(section(render(commenced, "active").node, "retroRefs").dataset.fold).toBe("closed");
    expect(render(empty, "fresh").node.querySelector('[data-sheet-section="retroRefs"]')).toBeNull();
  });
});

describe("objective detail phone handoff picker", () => {
  it("lists eligible phones, sends to the chosen phone, surfaces errors, and dismisses without closing the detail sheet", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const sendCalls: unknown[] = [];
    let failNextSend = false;
    const conn = createFakeServerConnection({
      id: "srv-handoff",
      kind: "home",
      status: "open",
      onRequest: async (reqPath, init) => {
        if (reqPath === "/api/v1/objectives/phone-handoff/targets") {
          return new Response(JSON.stringify({
            targets: [
              { deviceId: "d-ios", name: "iOS 1", kind: "ios" },
              { deviceId: "d-and", name: "Android 2", kind: "android" },
            ],
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (reqPath === "/api/v1/objectives/phone-handoff/send") {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          sendCalls.push(parsed);
          if (failNextSend) {
            return new Response(JSON.stringify({ error: "target_offline" }), { status: 409, headers: { "Content-Type": "application/json" } });
          }
          return new Response(JSON.stringify({
            ok: true,
            handoffId: "h-1",
            deviceId: parsed.deviceId,
            deviceName: "iOS 1",
            kind: "ios",
            sentAt: Date.now(),
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      },
    });
    const handoffServer = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    const unbind = bindActiveServerForTest(handoffServer);
    cleanups.push(() => { unbind(); handoffServer.dispose(); });

    const onClose = vi.fn();
    const onScrimClick = vi.fn();
    const scrim = document.createElement("div");
    scrim.className = "commodore-objective-panel-scrim";
    scrim.addEventListener("click", onScrimClick);
    document.body.append(scrim);
    cleanups.push(() => { scrim.remove(); });

    const objective = makeObjective("obj-handoff");
    render(objective, "active", { onClose });

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="command-board-phone-handoff-trigger"]');
    expect(trigger).not.toBeNull();

    // Open picker and send to iOS 1 only.
    act(() => { trigger!.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const popover = document.querySelector<HTMLElement>('[data-testid="command-board-phone-handoff-popover"]');
    expect(popover).not.toBeNull();
    const iosBtn = popover!.querySelector<HTMLButtonElement>('[data-testid="command-board-phone-handoff-device-d-ios"]')!;
    act(() => { iosBtn.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(sendCalls).toEqual([{ objectiveId: "obj-handoff", commodoreId: COMMODORE, deviceId: "d-ios" }]);
    expect(popover!.textContent).toContain("Sent to iOS 1");

    // Failed send surfaces real error (no false success).
    failNextSend = true;
    const andBtn = popover!.querySelector<HTMLButtonElement>('[data-testid="command-board-phone-handoff-device-d-and"]')!;
    act(() => { andBtn.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(popover!.querySelector('[role="alert"]')?.textContent).toContain("no longer connected");

    // Pressing Escape closes ONLY the picker, not CommandBoardCardSheet.
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[data-testid="command-board-phone-handoff-popover"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Re-open picker and click narrow-drawer scrim: closes ONLY the picker, never triggers scrim close or sheet onClose.
    act(() => { trigger!.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(document.querySelector('[data-testid="command-board-phone-handoff-popover"]')).not.toBeNull();
    act(() => {
      scrim.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      scrim.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[data-testid="command-board-phone-handoff-popover"]')).toBeNull();
    expect(onScrimClick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("rejects malformed or mismatched 2xx send responses and ignores late responses after switching objectives", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let resolveDelayedSend: ((response: Response) => void) | null = null;
    let sendMode: "bad-json" | "mismatch" | "delayed" = "bad-json";
    let targetFetches = 0;

    const conn = createFakeServerConnection({
      id: "srv-handoff-strict",
      kind: "home",
      status: "open",
      onRequest: async (reqPath) => {
        if (reqPath === "/api/v1/objectives/phone-handoff/targets") {
          targetFetches += 1;
          return new Response(JSON.stringify({
            targets: [{ deviceId: "d-ios", name: "iOS 1", kind: "ios" }],
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (reqPath === "/api/v1/objectives/phone-handoff/send") {
          if (sendMode === "bad-json") {
            return new Response("not-json", { status: 200, headers: { "Content-Type": "text/plain" } });
          }
          if (sendMode === "mismatch") {
            return new Response(JSON.stringify({
              ok: true,
              handoffId: "h-wrong",
              deviceId: "d-other",
              deviceName: "Other",
              kind: "ios",
              sentAt: Date.now(),
            }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          return new Promise<Response>((resolve) => { resolveDelayedSend = resolve; });
        }
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      },
    });
    const strictServer = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    const unbind = bindActiveServerForTest(strictServer);
    cleanups.push(() => { unbind(); strictServer.dispose(); });

    const objA = makeObjective("obj-a");
    const objB = makeObjective("obj-b");
    const view = render(objA, "active");
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="command-board-phone-handoff-trigger"]')!;
    const popover = () => document.querySelector<HTMLElement>('[data-testid="command-board-phone-handoff-popover"]');

    act(() => { trigger().click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // Malformed 200 body must NOT show success.
    act(() => { popover()!.querySelector<HTMLButtonElement>('[data-testid="command-board-phone-handoff-device-d-ios"]')!.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(popover()!.querySelector('[role="alert"]')).not.toBeNull();
    expect(popover()!.textContent).not.toContain("Sent to");

    // Device mismatch in 200 body must NOT show success.
    sendMode = "mismatch";
    act(() => { popover()!.querySelector<HTMLButtonElement>('[data-testid="command-board-phone-handoff-device-d-ios"]')!.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(popover()!.querySelector('[role="alert"]')).not.toBeNull();
    expect(popover()!.textContent).not.toContain("Sent to");

    // Switching objective while a send is in-flight isolates state and ignores the late response.
    sendMode = "delayed";
    act(() => { popover()!.querySelector<HTMLButtonElement>('[data-testid="command-board-phone-handoff-device-d-ios"]')!.click(); });
    await act(async () => { await Promise.resolve(); });
    const fetchesBeforeSwitch = targetFetches;
    view.rerender({
      objectiveId: objB.id,
      item: { objective: objB, column: "active", commodoreId: COMMODORE, note: objB.note, due: null },
    });
    expect(popover()).toBeNull();

    // Late resolution from objA must not update objB or trigger extra refreshes.
    await act(async () => {
      resolveDelayedSend?.(new Response(JSON.stringify({ error: "target_offline" }), { status: 409 }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(targetFetches).toBe(fetchesBeforeSwitch);
    act(() => { trigger().click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(popover()!.querySelector('[role="alert"]')).toBeNull();
  });
});
