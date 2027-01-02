import { Group } from "three";
import { createTreeMaterial, mountTreeBatch } from "../../meadow-tree-models.js";
import type { RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { createGullFlock } from "../harbor/harbor-gulls.js";
import { createFarSeaGeometry, createNearSeaGeometry, createSeaSurface } from "../harbor/harbor-sea.js";
import { navalGround } from "./ground.js";
import { NAVAL_BASE_LAYOUT as layout, NAVAL_PIER_LIGHTS, toHarborLocal } from "./layout.js";
import { acquireNavalMaterials } from "./materials.js";
import { createQuayDetails } from "./quay-details.js";
import { buildRevetment } from "./revetment.js";

const nearDrawnAt = new WeakMap<RegionStageContext, number>();

// 안벽 난간 모듈의 기둥 머리. 중심에서 좌우 1.5m, 가장자리에서 안쪽 26cm다.
function onRail(x: number, z: number, yaw: number) {
  return { ...toHarborLocal({ x, z }), y: layout.pier.y + .015 + 1.06, yaw };
}
const pierGulls = {
  perches: [
    onRail(400.5, -32.74, 1.1), onRail(415.5, -32.74, -.6), onRail(430.5, -22.26, -2.6),
    onRail(436.5, -32.74, .8), onRail(451.5, -27.26, 2.4), onRail(490.5, -32.74, -.4),
  ],
  // 신호 요새 남쪽과 중앙 항모 북쪽 사이의 열린 물길 위를 돈다.
  routes: [
    { x: 59, z: -38, r: 10, y: 9, speed: .28 },
    { x: 68, z: -45, r: 16, y: 13, speed: -.21 },
    { x: 74, z: -43, r: 18, y: 16, speed: .24 },
    { x: 88, z: -40, r: 14, y: 8, speed: -.31 },
    { x: 99, z: -42, r: 20, y: 12, speed: .18 },
    { x: 115, z: -40, r: 16, y: 18, speed: .21 },
  ],
};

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
    const sea = createSeaSurface(ctx);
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
    const sea = createSeaSurface(ctx);
    const gulls = createGullFlock(() => ctx.isReducedMotion(), pierGulls);
    root.add(sea.createMesh(createNearSeaGeometry()), gulls.root);
    const trees = grove.map(([x, z], i) => {
      const position = toHarborLocal({ x, z });
      return {
        ...position, y: ctx.groundHeight(position.x, position.z) - 0.13,
        rotationY: i * 2.4, scale: 0.75 + 0.14 * (i % 4),
      };
    });
    mountTreeBatch(root, "pine", 7, trees, createTreeMaterial(ctx.uniforms));
    return { root, dispose: gulls.dispose, update(frame) {
      gulls.update(frame);
      nearDrawnAt.set(ctx, frame.elapsed);
      sea.update(frame);
    } };
  },
};
