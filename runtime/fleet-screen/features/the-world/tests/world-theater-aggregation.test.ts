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

  it("builds unique theater atlas entries with co-owners and cross-commodore linked objectives", () => {
    const tori = makeVillage("cmd-tori", [
      makeDistrict({
        id: "d-t-nebula",
        theaterId: "th-nebula",
        label: "nebula-design-kit",
        commodoreId: "cmd-tori",
        commodoreName: "토리",
        totalEntries: 746,
        tier: 4,
        needsAttention: true,
        linkedObjectiveIds: ["objective:obj-wcag"],
      }),
      makeDistrict({
        id: "d-t-solo",
        theaterId: "th-atlas",
        label: "starlight-atlas",
        commodoreId: "cmd-tori",
        commodoreName: "토리",
        totalEntries: 2575,
        tier: 5,
      }),
    ]);
    const bori = makeVillage("cmd-bori", [
      makeDistrict({
        id: "d-b-nebula",
        theaterId: "th-nebula",
        label: "nebula-design-kit",
        commodoreId: "cmd-bori",
        commodoreName: "보리",
        totalEntries: 746,
        tier: 4,
        activeWorkStep: "edit",
        linkedObjectiveIds: ["obj-tokens", "objective:obj-tokens"],
      }),
    ]);
    const kkoti = makeVillage("cmd-kkoti", [
      makeDistrict({
        id: "d-k-nebula",
        theaterId: "th-nebula",
        label: "nebula-design-kit",
        commodoreId: "cmd-kkoti",
        commodoreName: "꽃이",
        totalEntries: 746,
        tier: 4,
      }),
    ]);

    const result = aggregateWorldTheaters([tori, bori, kkoti]);
    expect(result.uniqueTheaters).toHaveLength(2);
    expect(result.sharedTheaters).toHaveLength(1);

    const nebula = result.theaterById.get("th-nebula");
    expect(nebula).toBeDefined();
    expect(nebula?.isShared).toBe(true);
    expect(nebula?.owners.map((o) => o.commodoreName)).toEqual(["토리", "보리", "꽃이"]);
    expect(nebula?.needsAttention).toBe(true);
    expect(nebula?.activeWorkStep).toBe("edit");
    expect(nebula?.linkedObjectives).toEqual([
      { commodoreId: "cmd-tori", commodoreName: "토리", objectiveId: "obj-wcag" },
      { commodoreId: "cmd-bori", commodoreName: "보리", objectiveId: "obj-tokens" },
    ]);

    const solo = result.theaterById.get("th-atlas");
    expect(solo?.isShared).toBe(false);
    expect(solo?.owners).toHaveLength(1);
  });
});
