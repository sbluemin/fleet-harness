import { Group } from "three";
import { createTreeMaterial, mountTreeBatch } from "../../meadow-tree-models.js";
import type { RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { createFarSeaGeometry, createNearSeaGeometry, createSeaSurface } from "../harbor/harbor-sea.js";
import { navalGround } from "./ground.js";
import { NAVAL_BASE_LAYOUT as layout, NAVAL_PIER_LIGHTS, toHarborLocal } from "./layout.js";
import { acquireNavalMaterials } from "./materials.js";
import { createQuayDetails } from "./quay-details.js";
import { buildRevetment } from "./revetment.js";

const nearDrawnAt = new WeakMap<RegionStageContext, number>();

const grove = [
  [356, -182], [360, -178], [354, -173], [355, -142], [360, -137], [355, -131],
  [355, 138], [359, 141], [356, 154], [354, 161], [359, 171], [363, 175], [356, 181],
] as const;

export const navalRegion: WorldRegionDefinition = {
  id: "harbor",
  ground: navalGround,
  lamps: NAVAL_PIER_LIGHTS.map(({ x, side }) => toHarborLocal({ x, z: layout.pier.z + side * 2.73 })),
  colliders: [
    ...grove.map(([x, z]) => ({ ...toHarborLocal({ x, z }), r: 0.46 })),
    { ...toHarborLocal(layout.pier.cannon), r: layout.pier.cannon.radius },
  ],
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
    const details = createQuayDetails();
    root.add(buildRevetment(shared.materials), details.root);
    return { root, dispose() {
      details.dispose();
      shared.release();
    }, update(frame) {
      details.update(frame);
      sea.update(frame);
      geometry.setDrawRange(0, nearDrawnAt.get(ctx) === frame.elapsed ? outerCount : Infinity);
    } };
  },
  createNear(ctx) {
    const root = new Group();
    const sea = createSeaSurface(ctx.uniforms);
    root.add(sea.createMesh(createNearSeaGeometry()));
    const trees = grove.map(([x, z], i) => {
      const position = toHarborLocal({ x, z });
      return {
        ...position, y: ctx.groundHeight(position.x, position.z) - 0.13,
        rotationY: i * 2.4, scale: 0.75 + 0.14 * (i % 4),
      };
    });
    mountTreeBatch(root, "pine", 7, trees, createTreeMaterial(ctx.uniforms));
    return { root, update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      sea.update(frame);
    } };
  },
};
