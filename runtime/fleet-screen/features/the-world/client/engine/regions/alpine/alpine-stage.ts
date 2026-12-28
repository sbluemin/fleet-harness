import { Group } from "three";
import { type RegionStage, type RegionStageContext } from "../region-contract.js";
import { addMountain } from "./alpine-cliffs.js";
import { createAlpineSolidMaterial } from "./alpine-materials.js";
import { addFoothill } from "./alpine-foothill.js";
import { addTrailAndIce } from "./alpine-ice-stage.js";
import { addFarProps, addFarTrees, addProps, addTrees } from "./alpine-props-stage.js";

const nearDrawnAt = new WeakMap<RegionStageContext, number>();
const mountainDrawnAt = new WeakMap<RegionStageContext, number>();

export function createAlpineNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const solid = createAlpineSolidMaterial();
  const updateTrees = addTrees(root, ctx);
  const mountain = addMountain(root, true);
  const disposeFoothill = addFoothill(root, ctx);
  const ice = addTrailAndIce(root, ctx);
  const addLightsAndFlags = addProps(root, ctx, solid);
  ice.addArch();
  addLightsAndFlags();
  const updateWaterAndTrail = ice.addWater();

  return {
    root,
    update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      if (mountain.group.children.length) mountainDrawnAt.set(ctx, frame.elapsed);
      updateTrees(frame);
      updateWaterAndTrail(frame);
    },
    dispose() {
      mountain.dispose();
      disposeFoothill();
    },
  };
}

/** 멀리서 보이는 실루엣: 정상 바위 왕관, 전망대 깃대와 종각 지붕, 듬성한 숲과 암벽. */
export function createAlpineFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const solid = createAlpineSolidMaterial();

  const mountain = addMountain(root, false);
  const spruces = addFarTrees(root, ctx);
  const updateProps = addFarProps(root, ctx, solid);

  return {
    root,
    update(frame) {
      // 근경이 켜지는 거리(120)보다 안쪽에서 바꿔 빈 순간이 생기지 않게 한다.
      const showFar = frame.edgeDistance > 100;
      // 근경 모델과 텍스처가 모두 준비된 첫 프레임에만 원경을 내린다.
      mountain.group.visible = mountainDrawnAt.get(ctx) !== frame.elapsed;
      spruces.visible = nearDrawnAt.get(ctx) !== frame.elapsed;
      updateProps(showFar);
    },
    dispose: mountain.dispose,
  };
}
