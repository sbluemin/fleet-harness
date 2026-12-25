import { BufferAttribute, BufferGeometry, Points } from "three";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { marshMaterial } from "./lake.js";
import { WATER, centerV, deckY, lamps, noise, shoreRadius, willows } from "./marsh-layout.js";

/** A single additive pass. Negative seeds are the stationary halos of the dock lanterns. */
export function fireflies(ctx: RegionStageContext) {
  const positions: number[] = [];
  const seeds: number[] = [];
  for (const { u, v } of lamps) {
    positions.push(u, deckY(u) + 2.3, v);
    seeds.push(-1);
  }
  for (let i = 0; i < 88; i++) {
    const a = noise(i, 6) * 2 * Math.PI;
    const r = shoreRadius(a) - 2;
    const tree = willows[i % willows.length]!;
    const u = i % 3 === 0 ? tree.u : i % 3 === 1 ? r * Math.cos(a) : noise(i, 30) * 96 - 48;
    const v = i % 3 === 0 ? tree.v : i % 3 === 1 ? r * Math.sin(a) : centerV(u) + (i % 2 ? 6 : -6);
    const h = i % 3 === 0 ? Math.max(WATER, ctx.groundHeight(tree.x, tree.z)) : WATER;
    for (let j = 0; j < 13; j++) {
      const k = i * 13 + j;
      positions.push(u + noise(k, 31) * 10 - 5, h + 1 + 4.8 * noise(k, 32) ** 2, v + noise(k, 33) * 10 - 5);
      seeds.push(noise(k, 34));
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("aValue", new BufferAttribute(new Float32Array(seeds), 1));
  const { material, update } = marshMaterial(ctx, true);
  const points = new Points(geometry, material);
  points.renderOrder = 4;
  return {
    points,
    update(frame: RegionFrame) {
      points.visible = frame.night > 0.16 && frame.edgeDistance < 80;
      if (points.visible) update(frame);
    },
  };
}
