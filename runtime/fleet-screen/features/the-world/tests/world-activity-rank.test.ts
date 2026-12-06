import { describe, expect, it } from "vitest";

import { getWorldT } from "../client/i18n/index.js";
import {
  computeVillageActivityRank,
  hasActivityCitadelAchievement,
  rankVillagesByActivity,
} from "../shared/world-activity-rank.js";
import {
  buildGazetteArticles,
  extractGazetteTextAndLinks,
} from "../shared/world-gazette-articles.js";
import type {
  WorldQuestBoardData,
  WorldSnapshot,
  WorldVillageSpec,
} from "../shared/world-types.js";

function makeVillage(overrides: Partial<WorldVillageSpec>): WorldVillageSpec {
  return {
    id: "village:c1",
    commodoreId: "c1",
    label: "Atlas",
    tone: "cerulean",
    biome: "meadow",
    x: 0,
    z: 0,
    radius: 8,
    gateAngle: 0,
    overallTier: 5,
    overallTierCode: "metropolis",
    maxDistrictTier: 5,
    totalFiles: 2500,
    totalDirs: 126,
    totalEntries: 2626,
    routineCount: 0,
    completedObjectiveCount: 0,
    activeObjectiveCount: 0,
    workStep: null,
    needsAttention: false,
    hasError: false,
    openAsksCount: 0,
    districts: [],
    ...overrides,
  };
}

describe("world-activity-rank 2-axis contract", () => {
  it("distinguishes two Commodores sharing the same Tier 5 repo by actual activity and completions", () => {
    const atlas = makeVillage({
      id: "village:atlas",
      commodoreId: "atlas",
      label: "Atlas",
      completedObjectiveCount: 2,
      activeObjectiveCount: 1,
      workStep: "edit",
    });
    const bori = makeVillage({
      id: "village:bori",
      commodoreId: "bori",
      label: "Bori",
      completedObjectiveCount: 0,
      activeObjectiveCount: 0,
      workStep: null,
    });

    const ranked = rankVillagesByActivity([bori, atlas]);
    expect(ranked[0]?.village.commodoreId).toBe("atlas");
    expect(ranked[1]?.village.commodoreId).toBe("bori");
    expect(ranked[0]!.activityRank.level).toBeGreaterThan(ranked[1]!.activityRank.level);
    expect(ranked[1]!.activityRank.territoryTier).toBe(5);
    expect(ranked[1]!.activityRank.level).toBe(1);
  });

  it("does not unlock tier5_citadel achievement from large repo size or uncompleted goals alone", () => {
    const idleLargeRepo = makeVillage({
      commodoreId: "idle-t5",
      overallTier: 5,
      totalEntries: 10_000,
      completedObjectiveCount: 0,
      activeObjectiveCount: 6,
      routineCount: 4,
      workStep: "edit",
    });

    expect(computeVillageActivityRank(idleLargeRepo).level).toBeLessThan(5);
    expect(hasActivityCitadelAchievement([idleLargeRepo])).toBe(false);

    const veteranVillage = makeVillage({
      commodoreId: "veteran",
      overallTier: 2,
      totalEntries: 80,
      completedObjectiveCount: 3,
      activeObjectiveCount: 1,
      routineCount: 1,
    });
    expect(computeVillageActivityRank(veteranVillage).level).toBe(5);
    expect(hasActivityCitadelAchievement([idleLargeRepo, veteranVillage])).toBe(true);
  });

  it("counts dormant (fresh) objectives consistently with village.activeObjectiveCount without double-counting reviews", () => {
    const tori = makeVillage({
      id: "village:tori",
      commodoreId: "tori",
      label: "Tori",
      activeObjectiveCount: 3,
    });
    const questData: WorldQuestBoardData = {
      asks: [],
      pendingApprovalsCount: 0,
      pendingApprovals: [],
      reviewMissions: [
        {
          id: "m-rev",
          objectiveId: "obj-rev",
          title: "Review op",
          commodoreId: "tori",
          commodoreActorId: "commodore:tori",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "review",
          progressDone: 2,
          progressTotal: 2,
          personWaiting: true,
          activityAt: 100,
          doneAt: null,
        },
      ],
      activeMissions: [
        {
          id: "m-act",
          objectiveId: "obj-act",
          title: "Active op",
          commodoreId: "tori",
          commodoreActorId: "commodore:tori",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "active",
          progressDone: 1,
          progressTotal: 3,
          personWaiting: false,
          activityAt: 200,
          doneAt: null,
        },
      ],
      dormantMissions: [
        {
          id: "m-fresh",
          objectiveId: "obj-fresh",
          title: "Fresh op",
          commodoreId: "tori",
          commodoreActorId: "commodore:tori",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "dormant",
          progressDone: 0,
          progressTotal: 0,
          personWaiting: false,
          activityAt: 300,
          doneAt: null,
        },
      ],
      completedMissions: [],
      totalUrgentCount: 1,
    };

    const rank = computeVillageActivityRank(tori, questData);
    expect(rank.reviewCount).toBe(1);
    expect(rank.activeCount).toBe(2);
    expect(rank.activeCount + rank.reviewCount).toBe(3);
  });
});

describe("world-gazette live articles contract", () => {
  it("extracts safe http(s) links from markdown and strips raw syntax while rejecting unsafe schemes", () => {
    const parsed = extractGazetteTextAndLinks(
      "Merged [PR #2890](https://github.com/sbluemin/fleet-harness/pull/2890) and [bad](javascript:alert(1))",
    );
    expect(parsed.text).not.toContain("https://github.com");
    expect(parsed.text).toContain("PR #2890");
    expect(parsed.links).toEqual([
      { label: "PR #2890", url: "https://github.com/sbluemin/fleet-harness/pull/2890" },
    ]);
  });

  it("derives live articles from asks, completed ops, reports, and activity without static Tier landmark filler", () => {
    const atlas = makeVillage({
      id: "village:atlas",
      commodoreId: "atlas",
      label: "Atlas",
      completedObjectiveCount: 1,
      activeObjectiveCount: 1,
      openAsksCount: 1,
    });
    const bori = makeVillage({
      id: "village:bori",
      commodoreId: "bori",
      label: "Bori",
      completedObjectiveCount: 0,
      activeObjectiveCount: 0,
    });
    const snapshot: WorldSnapshot = {
      zones: [],
      villages: [atlas, bori],
      actors: [],
      activeCount: 1,
      totalPopulation: 2,
      attentionCount: 1,
    };
    const questData: WorldQuestBoardData = {
      asks: [
        {
          id: "ask-1",
          askId: "ask-1",
          commodoreId: "atlas",
          commodoreActorId: "commodore:atlas",
          commodoreName: "Atlas",
          commodoreTone: "cerulean",
          reason: "Confirm deployment window",
          firstQuestion: "Ship tonight?",
          questionCount: 1,
          at: Date.now() - 60_000,
          objectiveId: "obj-1",
        },
      ],
      pendingApprovalsCount: 0,
      pendingApprovals: [],
      reviewMissions: [],
      activeMissions: [],
      completedMissions: [
        {
          id: "m-1",
          objectiveId: "obj-done",
          title: "Unify Fleet Gazette",
          commodoreId: "atlas",
          commodoreActorId: "commodore:atlas",
          commodoreName: "Atlas",
          commodoreTone: "cerulean",
          status: "completed",
          progressDone: 4,
          progressTotal: 4,
          personWaiting: false,
          activityAt: Date.now() - 120_000,
          doneAt: Date.now() - 120_000,
        },
      ],
      totalUrgentCount: 1,
    };

    const articles = buildGazetteArticles({
      snapshot,
      questData,
      reportItems: [
        {
          key: "r-1",
          kind: "report",
          title: "Atlas Report",
          summary: "Ready in [PR #2890](https://github.com/sbluemin/fleet-harness/pull/2890)",
          commodoreId: "atlas",
          commodoreName: "Atlas",
          commodoreTone: "cerulean",
          actorId: "commodore:atlas",
          at: Date.now() - 30_000,
        },
      ],
      focusTodaySessions: 2,
      unlockedStampsCount: 3,
      caughtFishCounts: { golden_koi: 1 },
      t: getWorldT("ko"),
    });

    expect(articles.map((a) => a.kind)).toEqual(
      expect.arrayContaining(["ask", "completed", "report", "mvp", "activity"]),
    );
    expect(articles.every((a) => !a.headline.includes("랜드마크"))).toBe(true);
    const reportArticle = articles.find((a) => a.kind === "report");
    expect(reportArticle?.links).toHaveLength(1);
    expect(reportArticle?.summary).not.toContain("](https://");
  });
});
