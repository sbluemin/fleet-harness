/** Blender에서 만든 외곽 숲의 둥근 나무와 침엽수. 걸어서 다가갈 수 있는 나무만 자세한 모양(`Near`)을 쓴다. */

import { BufferAttribute, BufferGeometry } from "three";

import shapes from "./horizon-trees.json";

/** 원점은 수관 밑, +Y가 위다. `color`의 rgb는 명암의 절반 값, a는 잎 1 · 줄기 0이다. */
export function createRimTreeGeometry(kind: "broad" | "conifer", level: "Near" | "Far"): BufferGeometry {
  // 위치는 1/1000, 법선과 색은 1/100 단위 정수로 적혀 있다.
  const shape = shapes[`${kind}${level}`];
  const attribute = (values: readonly number[], unit: number, size: number) =>
    new BufferAttribute(Float32Array.from(values, (v) => v / unit), size);
  const geo = new BufferGeometry();
  geo.setAttribute("position", attribute(shape.position, 1000, 3));
  geo.setAttribute("normal", attribute(shape.normal, 100, 3));
  geo.setAttribute("color", attribute(shape.color, 100, 4));
  // 가까운 나무의 잎가지만 공용 그림의 윤곽을 읽는다.
  if ("uv" in shape) geo.setAttribute("uv", attribute(shape.uv, 1024, 2));
  geo.setIndex(shape.index);
  geo.computeBoundingSphere();
  return geo;
}
