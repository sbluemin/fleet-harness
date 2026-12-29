/** Blender에서 만든 초원 식생의 단위 모델. 수천 개가 인스턴스로 깔리므로 모양마다 가까운 모델과 먼 모델을 짝지어 둔다. */

import { BufferAttribute, BufferGeometry } from "three";

import shapes from "../assets/models/meadow-plants.json";

/** 가까이에서는 `Near`, 멀리서는 `Far` 모델을 그린다. */
export type PlantLevel = "Near" | "Far";

interface PlantShape {
  /** 1/1000 단위 정수. 나머지 값은 1/100 단위 정수다. */
  readonly position: readonly number[];
  readonly normal: readonly number[];
  readonly color: readonly number[];
  readonly index: readonly number[];
  /** 풀잎: 잎 안의 상대 높이와 바람 위상. */
  readonly blade?: readonly number[];
  /** 홑꽃: 부위(0 줄기와 잎, 1 꽃잎, 2 꽃술)와 명암. */
  readonly part?: readonly number[];
}

function decode(values: readonly number[], unit: number, size: number): BufferAttribute {
  return new BufferAttribute(Float32Array.from(values, (v) => v / unit), size);
}

export function createPlantGeometry(name: keyof typeof shapes): BufferGeometry {
  const shape: PlantShape = shapes[name];
  const geo = new BufferGeometry();
  geo.setIndex([...shape.index]);
  geo.setAttribute("position", decode(shape.position, 1000, 3));
  geo.setAttribute("normal", decode(shape.normal, 100, 3));
  geo.setAttribute("color", decode(shape.color, 100, 3));
  if (shape.blade) geo.setAttribute("aBlade", decode(shape.blade, 100, 2));
  if (shape.part) geo.setAttribute("aPart", decode(shape.part, 100, 2));
  geo.computeBoundingSphere();
  return geo;
}

/** 덤불 재질의 잎결 텍스처를 옆면에서도 늘어나지 않게 비스듬히 입힌다. */
export function createBushGeometry(name: keyof typeof shapes): BufferGeometry {
  const geo = createPlantGeometry(name);
  const pos = geo.getAttribute("position");
  const uv = new BufferAttribute(new Float32Array(pos.count * 2), 2);
  for (let i = 0; i < pos.count; i += 1) {
    uv.setXY(i, (pos.getX(i) + pos.getY(i) * 0.6) * 1.6, (pos.getZ(i) + pos.getY(i) * 0.6) * 1.6);
  }
  geo.setAttribute("uv", uv);
  return geo;
}
