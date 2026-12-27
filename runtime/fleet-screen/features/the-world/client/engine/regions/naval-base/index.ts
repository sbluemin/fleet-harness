import { BoxGeometry, Group, Mesh } from "three";
import type { RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { createFarSeaGeometry, createNearSeaGeometry, createSeaSurface } from "../harbor/harbor-sea.js";
import { navalGround } from "./ground.js";
import { NAVAL_BASE_LAYOUT as layout, toHarborLocal } from "./layout.js";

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
    // 부두 가장자리는 지형 격자와 별도로 그려 수면 위 상판과 걷는 면을 일치시킨다.
    const { deck, lookout, y } = layout.pier;
    for (const r of [deck, { ...lookout, z0: deck.z1 }]) {
      const platform = new Mesh(new BoxGeometry(r.x1 - r.x0, 2, r.z1 - r.z0), ctx.materials.stone);
      platform.position.set(
        (r.x0 + r.x1) / 2 - ctx.placement.x, y - 1, (r.z0 + r.z1) / 2 - ctx.placement.z,
      );
      platform.receiveShadow = true;
      root.add(platform);
    }
    return { root, update(frame) {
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
