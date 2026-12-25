/** 멀리 있는 나무를 대신하는 단순 모델. 종류마다 한 덩어리이고, 나무마다 다른 잎 색은 인스턴스 색으로 곱한다. */

import {
  BufferAttribute,
  type BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  IcosahedronGeometry,
  type Material,
  MeshStandardMaterial,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { markSharedGeometry } from "../instanced-buckets.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";

export type FarTreeShape = "round" | "pointed";

/** 밑동이 원점이고 높이가 1인 지오메트리. 정점 색에 잎의 명암과 줄기 색을 담는다. */
export interface FarTreeModels {
  readonly round: BufferGeometry;
  readonly pointed: BufferGeometry;
  readonly material: Material;
}

export function createFarTreeModels(ctx: SceneContext): FarTreeModels {
  const trunk = (height: number) => paint(new CylinderGeometry(0.05, 0.07, height, 4, 1, true).translate(0, height / 2, 0), 0x7a5a44, 0x7a5a44);
  const crown = paint(new IcosahedronGeometry(0.5, 0).scale(0.72, 0.62, 0.72).translate(0, 0.69, 0), 0xb9c4b4, 0xffffff);
  const cone = paint(new ConeGeometry(0.27, 0.84, 6, 1, true).translate(0, 0.58, 0), 0xa9b8ae, 0xffffff);
  return {
    round: markSharedGeometry(mergeGeometries([trunk(0.45), crown])),
    pointed: markSharedGeometry(mergeGeometries([trunk(0.2), cone])),
    material: ownMat(ctx, new MeshStandardMaterial({ vertexColors: true, roughness: 0.92 })),
  };
}

/** 공유 표시가 붙어 있어 `disposeObjectTree`가 건너뛰므로 따로 해제한다. 재질은 `ownMat`이 맡는다. */
export function disposeFarTreeModels(models: FarTreeModels): void {
  models.round.dispose();
  models.pointed.dispose();
}

/** 아래에서 위로 색을 이어 정점 색을 굽는다. */
function paint(source: BufferGeometry, bottomHex: number, topHex: number): BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source;
  geometry.deleteAttribute("uv");
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const position = geometry.attributes["position"]!;
  const bottom = new Color(bottomHex);
  const top = new Color(topHex);
  const color = new Color();
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    color.copy(bottom).lerp(top, (position.getY(i) - min.y) / Math.max(1e-6, max.y - min.y)).toArray(colors, i * 3);
  }
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
  return geometry;
}
