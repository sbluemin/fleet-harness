import { Group } from "three";
import { createInstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionStage, RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { addSeesawCourt } from "../../../activities/maple-seesaw/court.js";
import { courtPoint } from "../../../activities/maple-seesaw/court-layout.js";
import { addGrove, addShrubs, fallenLeaves } from "./grove.js";
import { addLookout } from "./lookout.js";
import { COLLIDERS, GROUND, hill, LAMPS, OCCLUDERS, PATHS } from "./maple-layout.js";
import { observatory } from "./observatory.js";

// 근경 컴파일이 끝나 실제 그려지는 프레임에만 원경 대역을 숨긴다.
const nearDrawnAt = new WeakMap<RegionStageContext, number>();

function createFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const skyline = new Group();
  skyline.name = "maple-skyline";
  addGrove(skyline, ctx, true);
  skyline.add(observatory(ctx, true).root);
  root.add(skyline);
  return {
    root,
    update(frame) {
      skyline.visible = nearDrawnAt.get(ctx) !== frame.elapsed;
    },
  };
}

function createNear(ctx: RegionStageContext): RegionStage {
  const b = createInstancedBucketBuilder();
  addShrubs(b, ctx);
  const deck = addLookout(b, ctx);
  const root = b.build();
  addGrove(root, ctx, false);
  const leaves = fallenLeaves(ctx);
  const { root: building, dome } = observatory(ctx, false);
  const home = dome.rotation.y;
  const court = addSeesawCourt(ctx);
  root.add(building, deck, leaves, court.root);
  let phase = 0;
  return {
    root,
    update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      court.update();
      leaves.visible = frame.edgeDistance < 12 && frame.snow < 0.55;
      if (!ctx.isReducedMotion() && frame.edgeDistance < 60) {
        phase += frame.dt * 0.1;
        dome.rotation.y = home + 0.58 * Math.sin(phase);
      }
    },
  };
}

export const mapleRegion: WorldRegionDefinition = {
  id: "maple",
  ground: GROUND,
  paths: PATHS,
  colliders: COLLIDERS,
  occluders: OCCLUDERS,
  lamps: LAMPS,
  landmarks: [
    { id: "maple-observatory", ...hill(0, -2) },
    { id: "maple-lookout", ...hill(-10, 8) },
    { id: "maple-star-chart", ...hill(5, 7.5) },
    { id: "maple-seesaw", ...courtPoint(0, 2.6) },
  ],
  createFar,
  createNear,
};
