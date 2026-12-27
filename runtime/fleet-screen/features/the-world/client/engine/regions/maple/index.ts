import { Group } from "three";
import { createInstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionStage, RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { addGrove, addShrubs, fallenLeaves } from "./grove.js";
import { addLookout } from "./lookout.js";
import { COLLIDERS, FRONT, GROUND, hill, LAMPS, OCCLUDERS, PATHS, TOWER } from "./maple-layout.js";
import { addHall, addSkyline, createDome } from "./observatory.js";

// 근경 컴파일이 끝나 실제 그려지는 프레임에만 원경 대역을 숨긴다.
const nearDrawnAt = new WeakMap<RegionStageContext, number>();

function createFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const b = createInstancedBucketBuilder();
  b.withFrame(TOWER.x, ctx.groundHeight(TOWER.x, TOWER.z), TOWER.z, FRONT, 1, () => addSkyline(b, ctx.materials));
  const skyline = b.build("maple-skyline");
  addGrove(skyline, ctx, true);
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
  const top = ctx.groundHeight(TOWER.x, TOWER.z);
  addShrubs(b, ctx);
  addLookout(b, ctx);
  b.withFrame(TOWER.x, top, TOWER.z, FRONT, 1, () => addHall(b, ctx.materials));
  const root = b.build();
  addGrove(root, ctx, false);
  const leaves = fallenLeaves(ctx);
  const dome = createDome(ctx.materials);
  dome.position.x = TOWER.x;
  dome.position.y += top;
  dome.position.z = TOWER.z;
  dome.rotation.y += FRONT;
  const home = dome.rotation.y;
  root.add(dome, leaves);
  let phase = 0;
  return {
    root,
    update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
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
  ],
  createFar,
  createNear,
};
