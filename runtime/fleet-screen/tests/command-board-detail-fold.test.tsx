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
  act(() => root.render(createElement(CommandBoardStage, { navigation: { openCommodore: () => undefined, openObjective: () => undefined, openArchive: () => undefined } })));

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

it("opens a related goal that is not on the board through the window that shows Flow", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  replaceCommodoreList([{ commodoreId: COMMODORE, name: "Alpha", active: true, run: { phase: "idle" }, theaters: [] } as never]);
  upsertObjectiveLocally(makeObjective("elsewhere", { commodoreId: "cmd-unlisted", title: "First goal" }));
  upsertObjectiveLocally(makeObjective("next", { origin: { objectiveId: "elsewhere", title: "First goal", followupIds: [] } }));
  const openObjective = vi.fn();
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  cleanups.push(() => { act(() => root.unmount()); node.remove(); });
  act(() => root.render(createElement(CommandBoardStage, { navigation: { openCommodore: () => undefined, openObjective, openArchive: () => undefined } })));

  act(() => node.querySelector<HTMLButtonElement>('[data-command-board-card="next"] .command-board-card-title')!.click());
  act(() => node.querySelector<HTMLButtonElement>(".command-board-sheet-origin button")!.click());
  expect(openObjective.mock.calls).toEqual([["cmd-unlisted", "elsewhere"]]);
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
