import type { AdmiralPlanShip } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { describe, expect, it } from "vitest";
import { changedShips, computeFleetLayout, computeStageGeometry, type FleetView } from "../client/stage/stage-layout.js";

const fleet = (...waves: number[]): AdmiralPlanShip[] => {
  let n = 0;
  return waves.flatMap((count, w) => Array.from({ length: count }, () => {
    n += 1;
    return { id: `s${n}`, commodoreId: "c", goal: `goal ${n}`, items: [], why: "why", wave: w + 1 };
  }));
};

describe("planning stage on a narrow screen", () => {
  it("reaches every ship through the wave tabs and the rest button, and never splits a wide stage", () => {
    const ships = fleet(9, 6, 5);
    const narrow = computeStageGeometry(600, 620);
    const seen = new Set<string>();
    for (const wave of [1, 2, 3]) {
      let view: FleetView | null = { wave };
      for (let page = 0; view && page < ships.length; page += 1) {
        const { spots, split } = computeFleetLayout(ships, narrow, 1, undefined, view);
        expect(split?.wave).toBe(wave);
        for (const id of spots.keys()) seen.add(id);
        view = split?.nextShipId && !seen.has(split.nextShipId) ? { shipId: split.nextShipId, wave } : null;
      }
    }
    expect(seen.size).toBe(ships.length);
    expect(computeFleetLayout(ships, computeStageGeometry(960, 720)).split).toBeNull();
    expect(computeFleetLayout(fleet(2, 1), narrow).split).toBeNull();
  });

  it("follows edited and moved ships, but not waves that only renumbered", () => {
    const ships = fleet(1, 2, 2);
    const renumbered = ships.slice(1).map((s) => ({ ...s, wave: s.wave - 1 }));
    expect(changedShips(ships, renumbered).map((c) => c.shipId)).toEqual(["s1"]);
    const moved = ships.map((s) => (s.id === "s4" ? { ...s, wave: 2 } : s.id === "s2" ? { ...s, goal: "new" } : s));
    expect(changedShips(ships, moved)).toEqual([{ shipId: "s2", wave: 2 }, { shipId: "s4", wave: 2 }]);
  });
});
