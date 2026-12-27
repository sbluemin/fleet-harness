import { Group } from "three";
import { type RegionStage, type RegionStageContext } from "../region-contract.js";
import { buildHornGeometry, PaintedMeshBuilder, transformOf } from "./alpine-geometry.js";
import { addFarCliffs, buildCliffGeometry } from "./alpine-cliffs.js";
import { createAlpineSolidMaterial } from "./alpine-materials.js";

import { solidMesh } from "./alpine-mesh.js";
import { addTrailAndIce } from "./alpine-ice-stage.js";
import { addFarProps, addFarTrees, addProps, addTrees } from "./alpine-props-stage.js";

const nearDrawnAt = new WeakMap<RegionStageContext, number>();

export function createAlpineNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const solid = createAlpineSolidMaterial();
  const updateTrees = addTrees(root, ctx);
  root.add(solidMesh(buildCliffGeometry(ctx), solid));
  const ice = addTrailAndIce(root, ctx);
  const addLightsAndFlags = addProps(root, ctx, solid);
  ice.addArch();
  addLightsAndFlags();
  const updateWaterAndTrail = ice.addWater();

  return {
    root,
    update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      updateTrees(frame);
      updateWaterAndTrail(frame);
    },
  };
}

/** 멀리서 보이는 실루엣: 정상 바위 왕관, 전망대 깃대와 종각 지붕, 듬성한 숲과 암벽. */
export function createAlpineFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const solid = createAlpineSolidMaterial();

  const crown = new PaintedMeshBuilder();
  // [x, z, 밑면 반지름, 높이, 밑동을 묻는 깊이]
  const horns: readonly (readonly [number, number, number, number, number])[] = [
    [-9, -6, 13, 34, 20], [-17, -11, 9, 21, 12], [-2, -11, 8, 18, 11], [-15, 4, 8, 17, 10],
    [-20, 23, 10, 24, 14], [-26, 17, 7, 15, 9], [-13, 28, 7, 14, 9],
    [7, -29, 10, 23, 13], [13, -24, 6.5, 13, 8], [0, -34, 7, 14, 9],
  ];
  horns.forEach(([x, z, radius, height, buried], i) => {
    crown.add(buildHornGeometry(i + 1), transformOf(x, ctx.groundHeight(x, z) - buried, z, i * 1.3, radius, height, radius), null);
  });
  root.add(solidMesh(crown.build(), solid));

  const forestGeo = new PaintedMeshBuilder();
  const spruces = addFarTrees(root, ctx);
  addFarCliffs(forestGeo, ctx);
  const forest = solidMesh(forestGeo.build(), solid, false);
  root.add(forest);

  const updateProps = addFarProps(root, ctx, solid);

  return {
    root,
    update(frame) {
      // 근경이 켜지는 거리(120)보다 안쪽에서 바꿔 빈 순간이 생기지 않게 한다.
      const showFar = frame.edgeDistance > 100;
      forest.visible = showFar;
      spruces.visible = nearDrawnAt.get(ctx) !== frame.elapsed;
      updateProps(showFar);
    },
  };
}
