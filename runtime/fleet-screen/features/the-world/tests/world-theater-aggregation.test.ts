import { describe, expect, it } from "vitest";

import {
  aggregateWorldTheaters,
  normalizeWorldObjectiveId,
} from "../shared/world-theater-aggregation.js";
import type { WorldDistrictSpec, WorldVillageSpec } from "../shared/world-types.js";

function makeDistrict(
  overrides: Partial<WorldDistrictSpec> & Pick<WorldDistrictSpec, "id" | "theaterId" | "commodoreId" | "totalEntries">,
): WorldDistrictSpec {
  return {
    villageId: `village:${overrides.commodoreId}`,
    commodoreName: overrides.commodoreId,
    label: overrides.theaterId,
    tone: "moss",
    x: 0,
    z: 0,
    radius: 4,
    rotationY: 0,
    fileCount: overrides.totalEntries,
    dirCount: 0,
    truncated: false,
    metricsLoaded: true,
    tier: 1,
    tierCode: "camp",
    progress01: 0.5,
    remainingToNext: 50,
    nextTierThreshold: 100,
    status: "available",
    linkedObjectiveIds: [],
    activeWorkStep: null,
    needsAttention: false,
    hasError: false,
    ...overrides,
  };
}

function makeVillage(
  commodoreId: string,
  districts: readonly WorldDistrictSpec[],
): WorldVillageSpec {
  const totalEntries = districts.reduce((sum, d) => sum + d.totalEntries, 0);
  return {
    id: `village:${commodoreId}`,
    commodoreId,
    label: commodoreId,
    tone: "moss",
    biome: "meadow",
    x: 0,
    z: 0,
    radius: 10,
    gateAngle: 0,
    overallTier: 1,
    overallTierCode: "camp",
    maxDistrictTier: 1,
    totalFiles: totalEntries,
    totalDirs: 0,
    totalEntries,
    routineCount: 0,
    completedObjectiveCount: 0,
    activeObjectiveCount: 0,
    workStep: null,
    needsAttention: false,
    hasError: false,
    openAsksCount: 0,
    districts,
  };
}

describe("world-theater-aggregation", () => {
  it("deduplicates shared theaterId entries across villages and reports shared counts", () => {
    const atlas = makeVillage("cmd-atlas", [
      makeDistrict({ id: "d-a1", theaterId: "shared-repo", commodoreId: "cmd-atlas", totalEntries: 2626 }),
      makeDistrict({ id: "d-a2", theaterId: "atlas-docs", commodoreId: "cmd-atlas", totalEntries: 152 }),
      makeDistrict({ id: "d-a3", theaterId: "atlas-lab", commodoreId: "cmd-atlas", totalEntries: 10 }),
    ]);
    const bori = makeVillage("cmd-bori", [
      makeDistrict({ id: "d-b1", theaterId: "shared-repo", commodoreId: "cmd-bori", totalEntries: 2626 }),
      makeDistrict({ id: "d-b2", theaterId: "bori-app", commodoreId: "cmd-bori", totalEntries: 40 }),
    ]);

    const result = aggregateWorldTheaters([atlas, bori]);

    expect(result.uniqueTotalEntries).toBe(2828);
    expect(result.uniqueDistrictCount).toBe(4);
    expect(result.assignedDistrictCount).toBe(5);
    expect(result.sharedTheaterCount).toBe(1);
    expect(result.hasSharedTheaters).toBe(true);
    expect(result.theaterCommodoreCounts.get("shared-repo")).toBe(2);
    expect(result.theaterCommodoreCounts.get("atlas-docs")).toBe(1);
    expect(result.sharedDistrictsByCommodore.get("cmd-atlas")).toBe(1);
    expect(result.sharedDistrictsByCommodore.get("cmd-bori")).toBe(1);
  });

  it("normalizes objective-prefixed ids while preserving raw uuids", () => {
    expect(normalizeWorldObjectiveId("objective:11111111-2222-3333-4444-555555555555")).toBe(
      "11111111-2222-3333-4444-555555555555",
    );
    expect(normalizeWorldObjectiveId("11111111-2222-3333-4444-555555555555")).toBe(
      "11111111-2222-3333-4444-555555555555",
    );
  });
});
