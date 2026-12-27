import { Group } from "three";
import type { RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { createFarSeaGeometry, createNearSeaGeometry, createSeaSurface } from "../harbor/harbor-sea.js";
import { navalGround } from "./ground.js";
import { NAVAL_BASE_LAYOUT as layout, toHarborLocal } from "./layout.js";
import { acquireNavalMaterials } from "./materials.js";
import { buildRevetment } from "./revetment.js";

const nearDrawnAt = new WeakMap<RegionStageContext, number>();

export const navalRegion: WorldRegionDefinition = {
  id: "harbor",
  ground: navalGround,
  landmarks: [
    { id: "harbor-pier", ...toHarborLocal(layout.pier) },
    { id: "harbor-lighthouse", ...toHarborLocal(layout.signalTower.approach) },
    { id: "harbor-beach", ...toHarborLocal(layout.slipway) },
  ],
  createFar(ctx) {
    const root = new Group();
    const sea = createSeaSurface(ctx.uniforms);
    const { geometry, outerCount } = createFarSeaGeometry();
    root.add(sea.createMesh(geometry));
    const shared = acquireNavalMaterials();
    root.add(buildRevetment(shared.materials));
    return { root, dispose: shared.release, update(frame) {
      sea.update(frame);
      geometry.setDrawRange(0, nearDrawnAt.get(ctx) === frame.elapsed ? outerCount : Infinity);
    } };
  },
  createNear(ctx) {
    const root = new Group();
    const sea = createSeaSurface(ctx.uniforms);
    root.add(sea.createMesh(createNearSeaGeometry()));
    return { root, update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      sea.update(frame);
    } };
  },
};
