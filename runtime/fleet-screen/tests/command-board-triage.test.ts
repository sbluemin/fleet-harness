import { describe, expect, it } from "vitest";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

import { getT } from "../core/client/src/i18n/index.js";
import { bindFleetForTest, createFakeDeviceStorage, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { installCommodoreState } from "../features/commodore/client/commodore-state.js";
import { projectObjectiveConversation } from "../features/flow/client/command-board-conversation.js";
import {
  __resetCommandBoardStoreForTests,
  clearCommandBoardFilters,
  getCommandBoardState,
  setCommandBoardOnlyOverdue,
  setCommandBoardSearchOpen,
  setCommandBoardSearchQuery,
  toggleCommandBoardCommodoreFilter,
} from "../features/flow/client/command-board-store.js";
import {
  classifyObjectiveColumn,
  computeCommandBoardCounts,
  batchDoneTargets,
  dispatchBatchDonePrompt,
  dispatchObjectivePrompt,
  selectTriageItems,
  selectTriageOpenAsks,
  type CommandBoardCardItem,
  type CommandBoardColumnId,
  type CommandBoardOpenAsk,
} from "../features/flow/client/command-board-data.js";

/** 가짜 콘솔 하나를 함대로 묶고 사령관 상태를 세운다. */
function mountConsole(onRequest: (path: string, init?: RequestInit) => Promise<Response>) {
  const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
  const connection = createFakeServerConnection({ onRequest: (path, init) => onRequest(path.replace(/^\/api\/v1/, ""), init) });
  const server = createServerStore({ connection, screenStorage: storage });
  const offs = [
    bindFleetForTest(server),
    installCommodoreState({ consoleEvents: { subscribe: () => () => undefined }, experiments: { read: () => null, subscribe: () => () => undefined } } as never),
    () => server.dispose(), () => storage.dispose(),
  ];
  return { server, cleanup: () => { for (const off of offs) off(); } };
}

function makeCard(
  id: string,
  column: CommandBoardColumnId,
  options: {
    readonly commodoreId?: string;
    readonly due?: { readonly date: string; readonly overdue: boolean } | null;
    readonly updatedAt?: number;
  } = {},
): CommandBoardCardItem {
  const updatedAt = options.updatedAt ?? 1_000;
  return {
    id,
    commodoreId: options.commodoreId ?? "comm-a",
    title: `Objective ${id}`,
    note: "",
    column,
    due: options.due ?? null,
    progress: null,
    doneAt: column === "done" ? updatedAt : null,
    updatedAt,
    hasSession: column !== "fresh",
    needsAttention: column === "review" || options.due?.overdue === true,
    reviewNote: null,
    personHolds: [],
    conversationSummary: null,
    activityLine: null,
    mongleState: column === "review" ? "review" : column === "done" ? "done" : column === "fresh" ? "fresh" : "idle",
    objective: { id } as Objective,
    cluster: null,
    server: null,
  };
}

function makeOpenAsk(overrides: {
  readonly id: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly objectiveId?: string | null;
  readonly objectiveTitle?: string | null;
  readonly text: string;
  readonly reason?: string;
  readonly createdAt?: number;
}): CommandBoardOpenAsk {
  const createdAt = overrides.createdAt ?? 1_000;
  const reason = overrides.reason ?? "Needs confirmation";
  const ask: CommodoreAsk = {
    id: overrides.id,
    at: createdAt,
    reason,
    objectiveId: overrides.objectiveId ?? null,
    questions: [
      {
        id: `${overrides.id}-q1`,
        text: overrides.text,
        options: [],
        multiSelect: false,
      },
    ],
  };
  return {
    id: overrides.id,
    commodoreId: overrides.commodoreId,
    commodoreName: overrides.commodoreName,
    objectiveId: overrides.objectiveId ?? null,
    objectiveTitle: overrides.objectiveTitle ?? null,
    text: overrides.text,
    reason,
    questionCount: ask.questions.length,
    createdAt,
    ask,
  };
}

describe("command board unified triage contract", () => {
  it("deduplicates review ∪ overdue objectives, excludes done, and aligns counts.attention with triage + open asks", () => {
    const items: readonly CommandBoardCardItem[] = [
      makeCard("fresh-normal", "fresh", { updatedAt: 500 }),
      makeCard("fresh-overdue", "fresh", { due: { date: "2026-12-02", overdue: true }, updatedAt: 600 }),
      makeCard("active-normal", "active", { due: { date: "2026-12-20", overdue: false }, updatedAt: 700 }),
      makeCard("active-overdue", "active", { due: { date: "2026-12-01", overdue: true }, updatedAt: 400 }),
      makeCard("review-only", "review", { updatedAt: 900 }),
      makeCard("review-and-overdue", "review", { due: { date: "2026-12-03", overdue: true }, updatedAt: 800 }),
      // Duplicate id must still count as one objective.
      makeCard("review-and-overdue", "review", { due: { date: "2026-12-03", overdue: true }, updatedAt: 800 }),
      makeCard("done-item", "done", { due: { date: "2026-11-01", overdue: true }, updatedAt: 1_000 }),
    ];

    const triage = selectTriageItems(items);
    expect(triage.map((item) => item.id)).toEqual([
      "active-overdue",
      "fresh-overdue",
      "review-and-overdue",
      "review-only",
    ]);

    const asks: readonly CommandBoardOpenAsk[] = [
      makeOpenAsk({ id: "ask-1", commodoreId: "comm-a", commodoreName: "Alpha", text: "Deploy canary?" }),
      makeOpenAsk({ id: "ask-2", commodoreId: "comm-b", commodoreName: "Beta", text: "Keep legacy flag?" }),
    ];

    const uniqueItems = items.filter((item, index) => items.findIndex((candidate) => candidate.id === item.id) === index);
    const counts = computeCommandBoardCounts(uniqueItems, asks);

    expect(counts).toEqual({
      fresh: 2,
      active: 2,
      review: 2,
      done: 1,
      overdue: 3,
      totalOpen: 6,
      asks: 2,
      triageObjectives: 4,
      attention: 6,
    });
    expect(counts.attention).toBe(selectTriageItems(uniqueItems).length + asks.length);
  });

  it("filters open asks by due/overdue exclusivity, selected commodores, and case-insensitive search", () => {
    const asks: readonly CommandBoardOpenAsk[] = [
      makeOpenAsk({
        id: "ask-1",
        commodoreId: "comm-a",
        commodoreName: "Harbor Alpha",
        objectiveId: "obj-1",
        objectiveTitle: "Release Pipeline",
        text: "Approve Canary Promotion?",
        createdAt: 100,
      }),
      makeOpenAsk({
        id: "ask-2",
        commodoreId: "comm-b",
        commodoreName: "Dock Beta",
        objectiveId: null,
        objectiveTitle: null,
        text: "Rotate API credentials?",
        createdAt: 200,
      }),
    ];

    expect(selectTriageOpenAsks(asks)).toEqual(asks);
    expect(selectTriageOpenAsks(asks, { onlyDue: true })).toEqual([]);
    expect(selectTriageOpenAsks(asks, { onlyOverdue: true })).toEqual([]);

    expect(selectTriageOpenAsks(asks, { selectedCommodores: new Set(["comm-b"]) }).map((item) => item.id)).toEqual(["ask-2"]);
    expect(selectTriageOpenAsks(asks, { searchQuery: "canary" }).map((item) => item.id)).toEqual(["ask-1"]);
    expect(selectTriageOpenAsks(asks, { searchQuery: "dock beta" }).map((item) => item.id)).toEqual(["ask-2"]);
    expect(selectTriageOpenAsks(asks, { searchQuery: "RELEASE PIPELINE" }).map((item) => item.id)).toEqual(["ask-1"]);
    expect(
      selectTriageOpenAsks(asks, { selectedCommodores: new Set(["comm-a"]), searchQuery: "credentials" }),
    ).toEqual([]);
  });

  it("merges only the selected objective's attributed dialogue, authors and decisions, even on a shared Commodore turn", () => {
    const owner = { kind: "commodore", commodoreId: "c1", why: "reason" } as const;
    const ref = { id: "a", title: "A" };
    const question = { text: "Which?", options: [{ id: "1", label: "One" }], multiSelect: false };
    const { items, decisions } = projectObjectiveConversation({
      name: "Owner", language: "en",
      objective: {
        id: "a", commodoreId: "c1",
        consultations: [
          { id: "q1", at: 2, by: "commander", question: "Advice?", reply: { kind: "advice", by: "human", text: "Yes", at: 4 } },
          { id: "q2", at: 6, by: "commander", question: "More?", reply: { kind: "no-additional-advice", by: owner, at: 7 } },
          { id: "q3", at: 9, by: "commander", question: "Pending?" },
        ],
        decisions: [
          { id: "d1", at: 5, by: owner, question, answer: { selectedOptionIds: ["1"], text: "" } },
          { id: "d2", at: 8, declined: true, question, answer: { selectedOptionIds: [], text: "" } },
        ],
      },
      entries: [
        { kind: "message", seq: 1, at: 1, threadObjectiveId: "a", references: [ref], text: "￼ hello" },
        { kind: "text", seq: 2, at: 3, threadObjectiveId: "a", text: "hi" },
        { kind: "message", seq: 3, at: 10, objective: ref, text: "context" },
        { kind: "message", seq: 4, at: 11, references: [ref], text: "see ￼" },
        { kind: "message", seq: 5, at: 12, references: [{ ...ref, kind: "plugin" }], text: "plugin ￼" },
        { kind: "text", seq: 6, at: 13, text: "general" },
        { kind: "message", seq: 7, at: 14, threadObjectiveId: "b", text: "other" },
        { kind: "text", seq: 8, at: 15, threadObjectiveId: "b", text: "other" },
        { kind: "ask", seq: 9, at: 16, askId: "ask", objective: ref, reason: "confirm", questions: [] },
        { kind: "ask-answered", seq: 10, at: 17, askId: "other", answers: [] },
        { kind: "ask-answered", seq: 11, at: 18, askId: "ask", answers: [{ question: "confirm", selected: [], text: "ok" }] },
        { kind: "wake", seq: 12, at: 19, reasons: ["message"], turnId: "now", threadObjectiveId: "a" },
      ],
      live: [
        { kind: "text-delta", turnId: "old", threadObjectiveId: "a", text: "stale" },
        { kind: "text-delta", turnId: "now", threadObjectiveId: "a", text: "reply" },
        { kind: "text-delta", turnId: "now", source: "mixed", text: "unscoped" },
        { kind: "text-delta", turnId: "now", threadObjectiveId: "b", text: "other" },
      ],
    });
    expect(items.flatMap((item) => item.kind === "date" ? [] : [item.at])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 16, 18, 19]);
    expect(items.filter((item) => item.kind === "reply")).toMatchObject([
      { speaker: { kind: "human" }, text: "Yes" }, { speaker: { kind: "commodore", name: "Owner" } },
    ]);
    expect(items.find((item) => item.kind === "consult")).toMatchObject({ speaker: { kind: "commander" } });
    expect(items.at(-1)).toMatchObject({ streaming: true, text: "reply" });
    expect(decisions).toMatchObject([{ answer: "One", decision: { by: owner } }, { decision: { declined: true } }]);
  });

  it("returns exact turn receipts across out-of-order same-text dispatches and undefined when missing", async () => {
    const pending: Array<(response: Response) => void> = [];
    const { server, cleanup } = mountConsole((path, init) => {
      if (path !== "/commodore/message") return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
      const objectiveId = `obj-${pending.length + 1}`;
      expect(JSON.parse(String(init!.body))).toMatchObject({
        commodoreId: "comm-a", text: objectiveId === "obj-3" ? "￼ 누락" : "￼ 동일 지시",
        references: [objectiveId], threadObjectiveId: objectiveId,
      });
      return new Promise<Response>((resolve) => { pending.push(resolve); });
    });
    try {
      const first = dispatchObjectivePrompt("comm-a", "obj-1", "동일 지시", server);
      const second = dispatchObjectivePrompt("comm-a", "obj-2", "동일 지시", server);
      const missing = dispatchObjectivePrompt("comm-a", "obj-3", "누락", server);
      pending[1]?.(Response.json({ commodoreId: "comm-a", entry: { kind: "message", seq: 42, at: 20_000, text: "동일 지시" } }));
      pending[0]?.(Response.json({ commodoreId: "comm-a", entry: { kind: "message", seq: 41, at: 10_000, text: "동일 지시" } }));
      pending[2]?.(Response.json({ commodoreId: "comm-a" }));
      expect(await first).toEqual({ entryId: "c41", at: 10_000 });
      expect(await second).toEqual({ entryId: "c42", at: 20_000 });
      expect(await missing).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it("sends one unreferenced prompt per unique commodore on dispatchBatchDonePrompt", async () => {
    const sent: Array<{ commodoreId: string; text: string; references?: unknown }> = [];
    const { server, cleanup } = mountConsole((path, init) => {
      if (path !== "/commodore/message") return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
      const body = JSON.parse(String(init!.body)) as { commodoreId: string; text: string; references?: unknown };
      sent.push(body);
      return Promise.resolve(Response.json({
        commodoreId: body.commodoreId,
        entry: { kind: "message", seq: sent.length, at: 1_000 * sent.length, text: body.text },
      }));
    });
    try {
      const items: CommandBoardCardItem[] = [
        ...Array.from({ length: 15 }, (_, i) => makeCard(`a-${i + 1}`, "done", { commodoreId: "comm-a" })),
        makeCard("b-1", "done", { commodoreId: "comm-b" }),
        makeCard("b-2", "done", { commodoreId: "comm-b" }),
      ];
      const count = await dispatchBatchDonePrompt(batchDoneTargets(items.map((item) => ({ ...item, server })), getT("ko")), "완료된 목표들을 보관 처리해 줘.");
      expect(count).toBe(2);
      expect(sent).toHaveLength(2);
      expect(sent.map((r) => r.commodoreId)).toEqual(["comm-a", "comm-b"]);
      expect(sent[0]!.text).toBe("완료된 목표들을 보관 처리해 줘.\nObjective a-1, Objective a-2, Objective a-3 외 12개");
      expect(sent[1]!.text).toBe("완료된 목표들을 보관 처리해 줘.\nObjective b-1, Objective b-2");
      for (const req of sent) expect(req.references).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it("clears both active filters and search query together on clearCommandBoardFilters", () => {
    __resetCommandBoardStoreForTests();
    toggleCommandBoardCommodoreFilter("comm-a");
    setCommandBoardOnlyOverdue(true);
    setCommandBoardSearchOpen(true);
    setCommandBoardSearchQuery("no-match");

    clearCommandBoardFilters();
    const state = getCommandBoardState();
    expect(state.selectedCommodores.size).toBe(0);
    expect(state.onlyOverdue).toBe(false);
    expect(state.searchQuery).toBe("");
    expect(state.searchOpen).toBe(false);
    __resetCommandBoardStoreForTests();
  });

  it("classifies restored unstarted objectives with a dormant session record as fresh, while active, review, and done stay accurate", () => {
    const base: Objective = {
      id: "obj-1",
      commodoreId: "comm-a",
      theaterId: "t1",
      title: "Restored draft",
      createdAt: 1_000,
      hasSession: true,
      commenced: false,
      planning: false,
      criteriaOpen: false,
      commander: { sessionName: "cmd-1", started: false },
      note: "",
      attachments: [],
      results: [],
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [],
      criteriaProposals: [],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [],
      removed: null,
      merged: [],
    };

    expect(classifyObjectiveColumn(base, null, "ended")).toBe("fresh");
    expect(classifyObjectiveColumn(base, null, "idle")).toBe("fresh");
    expect(classifyObjectiveColumn(base, null, "running")).toBe("active");
    expect(classifyObjectiveColumn({ ...base, planning: true }, null, "ended")).toBe("active");
    expect(classifyObjectiveColumn({ ...base, commenced: true }, null, "ended")).toBe("active");
    expect(classifyObjectiveColumn({ ...base, commander: { sessionName: "cmd-1", started: true } }, null, "ended")).toBe("active");
    expect(classifyObjectiveColumn({ ...base, awaitingReview: true }, null, "ended")).toBe("review");
    expect(classifyObjectiveColumn({ ...base, done: { at: 2_000, by: "human" } }, null, "ended")).toBe("done");
  });
});
