import { describe, expect, it } from "vitest";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

import {
  computeCommandBoardCounts,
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
});
