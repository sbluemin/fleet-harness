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
import { CommandBoardCardSheet, deepLinkFoldKeys } from "../features/workspace/client/command-board/command-board-card-sheet.js";
import type { CommandBoardCardItem } from "../features/workspace/client/command-board/command-board-data.js";
import {
  OBJECTIVE_DETAIL_FOLD_KEY,
  foldEntryKey,
  readFoldOverrides,
  resolveFold,
  sectionFoldDefault,
  withFoldOverride,
} from "../features/workspace/client/command-board/command-board-detail-fold.js";
import { cardDraftKey, getQuickDraft } from "../features/workspace/client/command-board/command-board-store.js";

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

describe("objective detail fold defaults", () => {
  it("follows the status table for every column", () => {
    const table = (column: Parameters<typeof sectionFoldDefault>[0]) =>
      (["brief", "members", "criteria", "missions", "evidence", "followup"] as const).map((key) => sectionFoldDefault(column, key));
    expect(table("active")).toEqual([false, true, false, true, false, true]);
    expect(table("review")).toEqual([false, true, true, false, true, true]);
    expect(table("fresh")).toEqual([true, true, true, true, false, true]);
    expect(table("done")).toEqual([false, true, true, false, true, true]);
  });

  it("opens criteria and evidence for review and focuses missions while active", () => {
    const criteria = [{ id: "c1", text: "Criterion one", by: "human", met: "proof" }];
    const results = [{ kind: "evidence", id: "r1", evidenceId: "e1", name: "log.txt", mediaType: "text/plain", bytes: 10, capturedAt: 1 }];
    const review = render(makeObjective("obj-review", { awaitingReview: true, criteria, results }), "review");
    expect(section(review.node, "criteria").dataset.fold).toBe("open");
    expect(section(review.node, "evidence").dataset.fold).toBe("open");
    expect(section(review.node, "missions").dataset.fold).toBe("closed");

    const active = render(makeObjective("obj-active", { criteria, results }), "active");
    expect(section(active.node, "missions").dataset.fold).toBe("open");
    expect(section(active.node, "criteria").dataset.fold).toBe("closed");
    expect(section(active.node, "evidence").dataset.fold).toBe("closed");
    // 닫힌 본문은 포커스·보조기기에서 빠진다.
    expect(section(active.node, "criteria").querySelector(".command-board-sheet-fold")!.hasAttribute("inert")).toBe(true);
  });

  it("shows a non-interactive 'None' beside empty sections instead of a fold", () => {
    const { node } = render(makeObjective("obj-empty", { missions: [] }), "active");
    for (const name of ["criteria", "missions", "followup"]) {
      const sec = section(node, name);
      expect(sec.querySelector(".command-board-sheet-sec-none")?.textContent).toBe("None");
      expect(sec.querySelector(".command-board-sheet-sec-toggle")).toBeNull();
    }
    // 증거는 공유 폴더를 아직 읽는 중이면 "없음"이라 말하지 않는다.
    expect(section(node, "evidence").querySelector(".command-board-sheet-sec-none")).toBeNull();
  });
});

describe("objective detail empty brief and criterion rows", () => {
  it("shows 'None' beside an empty brief title instead of the empty-state sentence", () => {
    const { node } = render(makeObjective("obj-nobrief", { note: "" }), "active");
    const brief = section(node, "brief");
    expect(brief.querySelector(".command-board-sheet-sec-none")?.textContent).toBe("None");
    expect(brief.querySelector(".command-board-sheet-sec-toggle")).toBeNull();
    expect(brief.querySelector(".command-board-sheet-fold-chev")).toBeNull();
    expect(brief.textContent).not.toContain("No brief yet.");
  });

  it("lets only a cut-off criterion without secondary text expand, and keeps measuring when the cut appears later", () => {
    // 실제 브라우저처럼: 관찰 중인 요소만 다시 재고, 문서에서 떨어진 요소는 0으로 잰다.
    const observers: { callback: () => void; targets: Set<Element> }[] = [];
    vi.stubGlobal("ResizeObserver", class {
      private readonly entry: { callback: () => void; targets: Set<Element> };
      constructor(callback: () => void) { this.entry = { callback, targets: new Set() }; observers.push(this.entry); }
      observe(target: Element) { this.entry.targets.add(target); }
      unobserve(target: Element) { this.entry.targets.delete(target); }
      disconnect() { this.entry.targets.clear(); }
    });
    const resizeAll = () => act(() => { for (const entry of observers) if (entry.targets.size > 0) entry.callback(); });
    let narrow = false;
    const isText = (el: HTMLElement) => el.classList.contains("command-board-sheet-criterion-text");
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return isText(this) && this.isConnected && narrow ? 300 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return isText(this) && this.isConnected ? 100 : 0;
    });

    const criteria = [{ id: "c-long", text: "A very long criterion", by: "human" }];
    const objective = makeObjective("obj-crit-cut", { criteria });
    const view = render(objective, "review");
    const li = () => section(view.node, "criteria").querySelector<HTMLElement>(".command-board-sheet-criterion")!;
    const row = () => li().querySelector<HTMLElement>(".command-board-sheet-criterion-row")!;

    // 잘리지 않으면 반응하지 않는다.
    expect(li().classList.contains("is-static")).toBe(true);
    expect(row().getAttribute("role")).toBeNull();

    // 폭이 줄어 잘리기 시작하면(cut false→true) 버튼 역할이 붙고, 이후 다시 재도 유지된다.
    narrow = true;
    resizeAll();
    resizeAll();
    expect(row().getAttribute("role")).toBe("button");
    expect(row().getAttribute("aria-expanded")).toBe("false");

    act(() => { row().click(); });
    expect(row().getAttribute("aria-expanded")).toBe("true");
    expect(li().classList.contains("is-open")).toBe(true);
    expect(readFoldOverrides(foldEntryKey(COMMODORE, objective.id), server)).toEqual({ "c:c-long": true });

    // 키보드로도 접는다.
    act(() => { row().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(row().getAttribute("aria-expanded")).toBe("false");
  });
});

describe("objective detail fold persistence", () => {
  it("stores only overrides and drops them when they match the default again", () => {
    expect(withFoldOverride({}, "s:missions", true, true)).toEqual({});
    expect(withFoldOverride({}, "s:missions", false, true)).toEqual({ "s:missions": false });
    expect(withFoldOverride({ "s:missions": false }, "s:missions", true, true)).toEqual({});
    expect(resolveFold({ "s:missions": false }, "s:missions", true)).toBe(false);
    expect(resolveFold({}, "s:criteria", true)).toBe(true);
  });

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

  it("expands a mission row on tap and remembers it", () => {
    const objective = makeObjective("obj-row");
    const view = render(objective, "active");
    const row = view.node.querySelector<HTMLButtonElement>('[data-mission-id="m2"] .command-board-sheet-mission-top')!;
    expect(row.getAttribute("aria-expanded")).toBe("false");
    act(() => { row.click(); });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(readFoldOverrides(foldEntryKey(COMMODORE, objective.id), server)).toEqual({ "m:m2": true });
  });
});

describe("objective detail deep links", () => {
  it("maps deep-link targets to the folds they must open", () => {
    expect([...deepLinkFoldKeys("evidence", undefined, undefined)]).toEqual(["s:evidence"]);
    expect([...deepLinkFoldKeys(undefined, "m9", undefined)]).toEqual(["s:missions", "m:m9"]);
    expect([...deepLinkFoldKeys(undefined, undefined, "criteria")]).toEqual(["s:criteria"]);
    expect([...deepLinkFoldKeys(undefined, undefined, "review")]).toEqual([]);
  });

  it("force-opens the target section and mission row even over a stored override, without persisting it", () => {
    const objective = makeObjective("obj-deep", { awaitingReview: true });
    const entry = foldEntryKey(COMMODORE, objective.id);
    act(() => { getQuickDraft(cardDraftKey(COMMODORE, objective.id), server); });
    const view = render(objective, "review");
    expect(section(view.node, "missions").dataset.fold).toBe("closed");

    view.rerender({ focusMissionId: "m2", focusNonce: 1 });
    expect(section(view.node, "missions").dataset.fold).toBe("open");
    expect(view.node.querySelector('[data-mission-id="m2"] .command-board-sheet-mission-top')!.getAttribute("aria-expanded")).toBe("true");
    expect(readFoldOverrides(entry, server)).toEqual({});

    view.rerender({ focusMissionId: undefined, section: "evidence", focusNonce: 2 });
    expect(section(view.node, "evidence").dataset.fold ?? "empty").not.toBe("closed");
    // 딥링크가 끝나면 다시 상태 기본값을 따른다.
    expect(section(view.node, "missions").dataset.fold).toBe("closed");
  });
});

describe("objective detail footer flow and chat", () => {
  it("keeps only one of the flow strip and the chat drawer open", () => {
    const drawer = getQuickDraft(cardDraftKey(COMMODORE, "obj-one"), server).drawer;
    drawer.setFlowOpen(true);
    expect(drawer.read()).toMatchObject({ flowOpen: true, open: false });
    drawer.setOpen(true);
    expect(drawer.read()).toMatchObject({ flowOpen: false, open: true });
    drawer.setFlowOpen(true);
    expect(drawer.read()).toMatchObject({ flowOpen: true, open: false });
  });

  it("hides the chat toggle once the composer has text so send replaces it", () => {
    const objective = makeObjective("obj-composer");
    const view = render(objective, "active");
    const toggle = view.node.querySelector<HTMLButtonElement>(".command-board-chat-toggle[aria-controls]")!;
    expect(toggle.hidden).toBe(false);
    act(() => { getQuickDraft(cardDraftKey(COMMODORE, objective.id), server).edit("hello"); });
    expect(toggle.hidden).toBe(true);
    expect(view.node.querySelector(".command-board-sheet-send")).not.toBeNull();
  });
});
