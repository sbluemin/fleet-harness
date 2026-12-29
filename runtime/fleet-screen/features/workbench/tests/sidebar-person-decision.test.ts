import { describe, expect, it } from "vitest";

import { clusterHasPersonDecision, countBoardPersonDecisions, type ObjectiveCluster } from "../../objectives/shared/objective-clusters.js";
import { groupObjectiveCardRows, sortCommanderRows } from "../../objectives/client/commanders/commander-sort.js";
import type { SideBarRowItem } from "../client/sidebar/side-bar-cluster-row.js";

const cluster = (overrides: Partial<ObjectiveCluster> & Pick<ObjectiveCluster, "id" | "title">): ObjectiveCluster => ({
  theaterId: "t1",
  members: [],
  ...overrides,
} as ObjectiveCluster);

const rowItem = (id: string, row: ObjectiveCluster["row"]): SideBarRowItem => ({
  layout: { cluster: cluster({ id, title: id, commodoreId: "c1", row }), byId: new Map(), memberIds: new Set() } as unknown as SideBarRowItem["layout"],
  row: row!,
  anchor: null,
  fold: [],
});

describe("person holds in the sidebar", () => {
  it("넘긴 항목만 사람 차례로 세며 다른 사령관과 별도 ask 배지는 구분한다", () => {
    const held = cluster({ id: "held", title: "held", commodoreId: "c1", row: { order: 0, fold: [], personTurnAt: 7, personItems: 2 } });
    const ordinary = cluster({ id: "ordinary", title: "ordinary", commodoreId: "c1" });
    const ask = cluster({ id: "ask", title: "ask", commodoreId: "c1", row: { order: -1, fold: [], commodore: true, personTurnAt: 8 } });
    const other = cluster({ id: "other", title: "other", commodoreId: "c2", row: { order: 0, fold: [], personTurnAt: 9 } });
    expect(clusterHasPersonDecision(held)).toBe(true);
    expect(clusterHasPersonDecision(ordinary)).toBe(false);
    const clusters = [held, ordinary, ask, other];
    expect(countBoardPersonDecisions(clusters, "c1")).toBe(2);
    expect(countBoardPersonDecisions([cluster({ id: "legacy", title: "legacy", commodoreId: "c1", row: { order: 0, fold: [], personTurnAt: 3 } })], "c1")).toBe(1);
    expect(countBoardPersonDecisions(clusters, "c2")).toBe(1);
    expect(countBoardPersonDecisions(clusters, "c9")).toBe(0);
  });

  it("고정 정렬은 답할 항목을 맨 위에 두고 각 묶음 안에서는 진행률 내림차순·최근 활동순으로 세운다", () => {
    const sorted = sortCommanderRows([
      rowItem("no-progress", { order: 0, fold: [], activityAt: 500 }),
      rowItem("low", { order: 1, fold: [], progress: { done: 1, total: 4 }, activityAt: 400 }),
      rowItem("high", { order: 2, fold: [], progress: { done: 3, total: 4 }, activityAt: 100 }),
      rowItem("wait-low", { order: 3, fold: [], personTurnAt: 10, progress: { done: 1, total: 5 }, activityAt: 100 }),
      rowItem("wait-high", { order: 4, fold: [], personTurnAt: 20, progress: { done: 4, total: 5 }, activityAt: 50 }),
      rowItem("high-recent", { order: 5, fold: [], progress: { done: 6, total: 8 }, activityAt: 200 }),
      rowItem("fresh", { order: 6, fold: [], glyph: "fresh", progress: { done: 0, total: 3 } }),
      rowItem("fresh-waiting", { order: 9, fold: [], glyph: "fresh", personTurnAt: 15, progress: { done: 0, total: 2 } }),
      rowItem("review-only", { order: 10, fold: [], glyph: "review", progress: { done: 2, total: 4 }, activityAt: 150 }),
      rowItem("done-old", { order: 7, fold: [], glyph: "done", doneAt: 300, progress: { done: 7, total: 7 } }),
      rowItem("done-recent", { order: 8, fold: [], glyph: "done", activityAt: 700 }),
    ]);
    expect(sorted.map((item) => item.layout.cluster.id)).toEqual([
      "wait-high",
      "wait-low",
      "fresh-waiting",
      "done-old",
      "high-recent",
      "high",
      "review-only",
      "low",
      "fresh",
      "done-recent",
      "no-progress",
    ]);
    const { open, active, fresh, completed } = groupObjectiveCardRows(sorted);
    expect(active.map((item) => item.layout.cluster.id)).toEqual(["wait-high", "wait-low", "fresh-waiting", "high-recent", "high", "review-only", "low", "no-progress"]);
    expect(fresh.map((item) => item.layout.cluster.id)).toEqual(["fresh"]);
    expect(open.map((item) => item.layout.cluster.id)).toEqual(["wait-high", "wait-low", "fresh-waiting", "high-recent", "high", "review-only", "low", "no-progress", "fresh"]);
    expect(completed.map((item) => item.layout.cluster.id)).toEqual(["done-recent", "done-old"]);
  });
});
