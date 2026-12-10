import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

import { buildCardDispatchPayload } from "../features/workspace/client/command-board/command-board-card-sheet.js";
import {
  COMMAND_BOARD_MOVE_DELAY_MS,
  computeCommandBoardCounts,
  createCommandBoardMoveScheduler,
  selectTriageItems,
  selectTriageOpenAsks,
  type CommandBoardCardItem,
  type CommandBoardColumnId,
  type CommandBoardOpenAsk,
  type CommandBoardScheduledMove,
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
});

describe("command board delayed undoable move scheduler", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const makeMove = (cardId: string, to: CommandBoardColumnId): CommandBoardScheduledMove => ({
    cardId,
    commodoreId: "comm-a",
    title: `Objective ${cardId}`,
    from: "fresh",
    to,
    label: "Start work",
    prompt: "Please start working on this objective now.",
    scheduledAt: 1_000,
  });

  it("cancels pending dispatch with zero callback on undo, expires after 4s, replaces same-card timers, and cleans up on dispose", () => {
    const scheduler = createCommandBoardMoveScheduler(COMMAND_BOARD_MOVE_DELAY_MS);
    const expired: CommandBoardScheduledMove[] = [];

    // 1) Undo before expiry must prevent expiry callback completely.
    scheduler.schedule(makeMove("card-undo", "active"), (move) => expired.push(move));
    expect(scheduler.snapshot().has("card-undo")).toBe(true);
    vi.advanceTimersByTime(COMMAND_BOARD_MOVE_DELAY_MS - 500);
    const cancelled = scheduler.cancel("card-undo");
    expect(cancelled?.cardId).toBe("card-undo");
    expect(scheduler.snapshot().has("card-undo")).toBe(false);
    vi.advanceTimersByTime(COMMAND_BOARD_MOVE_DELAY_MS);
    expect(expired).toEqual([]);

    // 2) Re-moving the same card replaces its previous timer; moving another card runs independently.
    scheduler.schedule(makeMove("card-a", "active"), (move) => expired.push(move));
    vi.advanceTimersByTime(2_000);
    scheduler.schedule(makeMove("card-a", "review"), (move) => expired.push(move));
    scheduler.schedule(makeMove("card-b", "active"), (move) => expired.push(move));
    expect(scheduler.snapshot().size).toBe(2);

    vi.advanceTimersByTime(2_000);
    // Original card-a timer would have fired by now, but replacement keeps it pending for another 2s.
    expect(expired).toEqual([]);

    vi.advanceTimersByTime(2_000);
    expect(expired.map((move) => `${move.cardId}:${move.to}`)).toEqual(["card-a:review", "card-b:active"]);
    expect(scheduler.snapshot().size).toBe(0);

    // 3) Dispose clears timers on unmount without firing callbacks.
    scheduler.schedule(makeMove("card-unmount", "active"), (move) => expired.push(move));
    scheduler.dispose();
    vi.advanceTimersByTime(COMMAND_BOARD_MOVE_DELAY_MS * 2);
    expect(expired.length).toBe(2);
    expect(scheduler.snapshot().size).toBe(0);
  });
});
