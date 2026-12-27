/** 멀리 있는 나무를 대신하는 단순 모델. 종류마다 한 덩어리이고, 나무마다 다른 잎 색은 인스턴스 색으로 곱한다. */

import type { BufferGeometry, Material } from "three";

import { markSharedGeometry } from "../instanced-buckets.js";
import { createTreeSilhouetteGeometry, createTreeSilhouetteMaterial, type TreeSilhouetteKind } from "../tree-silhouettes.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";

export type FarTreeShape = TreeSilhouetteKind;

/** 밑동이 원점이고 높이가 1인 지오메트리. 정점 색에 잎의 명암과 줄기 색을 담는다. */
export interface FarTreeModels {
  readonly round: BufferGeometry;
  readonly pointed: BufferGeometry;
  readonly material: Material;
}

export function createFarTreeModels(ctx: SceneContext): FarTreeModels {
  return {
    round: markSharedGeometry(createTreeSilhouetteGeometry("round")),
    pointed: markSharedGeometry(createTreeSilhouetteGeometry("pointed")),
    material: ownMat(ctx, createTreeSilhouetteMaterial(ctx.core.meadowSnowUniform, ctx.core.meadowNightUniform)),
  };
}

/** 공유 표시가 붙어 있어 `disposeObjectTree`가 건너뛰므로 따로 해제한다. 재질은 `ownMat`이 맡는다. */
export function disposeFarTreeModels(models: FarTreeModels): void {
  models.round.dispose();
  models.pointed.dispose();
}
