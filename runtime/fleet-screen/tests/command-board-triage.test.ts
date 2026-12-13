import { describe, expect, it } from "vitest";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

import { installCommodoreState } from "../features/commodore/client/commodore-state.js";
import { buildCardDispatchPayload } from "../features/workspace/client/command-board/command-board-card-sheet.js";
import {
  __resetCommandBoardStoreForTests,
  clearCommandBoardFilters,
  getCommandBoardState,
  setCommandBoardOnlyOverdue,
  setCommandBoardSearchOpen,
  setCommandBoardSearchQuery,
  toggleCommandBoardCommodoreFilter,
} from "../features/workspace/client/command-board/command-board-store.js";
import {
  computeCommandBoardCounts,
  dispatchObjectivePrompt,
  selectTriageItems,
  selectTriageOpenAsks,
  type CommandBoardCardItem,
  type CommandBoardColumnId,
  type CommandBoardOpenAsk,
} from "../features/workspace/client/command-board/command-board-data.js";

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
    activityLine: null,
    mongleState: column === "review" ? "review" : column === "done" ? "done" : column === "fresh" ? "fresh" : "idle",
    objective: { id } as Objective,
    cluster: null,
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

  it("keeps inline reference marks aligned with references when merging card target", () => {
    const M = CONVERSATION_REFERENCE_MARK;
    // 현재 목표를 이미 인라인 멘션한 경우: 중복 표식을 추가하지 않는다.
    const selfMention = buildCardDispatchPayload("obj-self", `Check ${M} and ${M}`, ["obj-self", "obj-other"]);
    expect(selfMention.references).toEqual(["obj-self", "obj-other"]);
    expect(selfMention.body.split(M).length - 1).toBe(selfMention.references.length);

    // 다른 참조 3개를 멘션한 경우: 현재 목표 표식을 붙이되 상한(3)을 넘는 표식과 참조를 함께 잘라낸다.
    const threeOthers = buildCardDispatchPayload("obj-self", `Compare ${M}, ${M}, and ${M}`, ["obj-1", "obj-2", { kind: "commodore", id: "comm-3" }]);
    expect(threeOthers.references).toEqual(["obj-self", "obj-1", "obj-2"]);
    expect(threeOthers.body.split(M).length - 1).toBe(threeOthers.references.length);
  });
  it("returns exact turn receipts across out-of-order same-text dispatches and undefined when missing", async () => {
    const pending: Array<(response: Response) => void> = [];
    const cleanup = installCommodoreState({
      api: {
        fetch: (path: string) => {
          expect(path).toBe("/commodore/message");
          return new Promise<Response>((resolve) => { pending.push(resolve); });
        },
      },
      consoleEvents: { subscribe: () => () => undefined },
      experiments: { read: () => null, subscribe: () => () => undefined },
    } as never);
    try {
      const first = dispatchObjectivePrompt("comm-a", "obj-1", "동일 지시");
      const second = dispatchObjectivePrompt("comm-a", "obj-2", "동일 지시");
      const missing = dispatchObjectivePrompt("comm-a", "obj-3", "누락");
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
});
