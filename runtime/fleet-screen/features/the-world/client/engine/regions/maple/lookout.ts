import { Group, Matrix4 } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { FRONT, hill, LAMPS } from "./maple-layout.js";
import type { Stonework, StoneworkPart } from "./stonework.js";

const STEPS = { u: 4, v: 22.4, count: 12, pitch: 0.75 } as const;
const CURBS = [1.36, 6.64] as const;

/** 오르막의 돌계단. 단마다 땅 높이에 묻고, 볼은 이웃한 두 단의 기울기를 따라 이어 붙인다. */
function stairs(ctx: RegionStageContext, stonework: Stonework): Group {
  const pieces: [StoneworkPart, Matrix4][] = [];
  function height(u: number, v: number): number {
    const p = hill(u, v);
    return ctx.groundHeight(p.x, p.z);
  }
  function place(part: StoneworkPart, u: number, v: number, slope = 0): void {
    const { x, z } = hill(u, v);
    const matrix = new Matrix4().makeRotationY(FRONT);
    // 옆면은 곧게 선 채 앞뒤로만 기울도록 z축에 높이를 섞는다.
    matrix.elements[9] = slope;
    pieces.push([part, matrix.setPosition(x, height(u, v), z)]);
  }
  const { u, v, count, pitch } = STEPS;
  for (let i = 0; i < count; i++) {
    const at = v + i * pitch;
    place((["Step0", "Step2", "Step1"] as const)[i % 3]!, u, at);
    CURBS.forEach((side, k) => {
      const slope = (height(side, at + pitch / 2) - height(side, at - pitch / 2)) / pitch;
      place((i + k) % 3 ? "Curb0" : "Curb1", side, at, slope);
    });
  }
  for (const side of CURBS) {
    place("Newel", side, v - pitch / 2 - 0.28);
    place("Newel", side, v + (count - 0.5) * pitch + 0.28);
  }
  return stonework.mountMerged("stairs", pieces);
}

export function lookout(ctx: RegionStageContext, stonework: Stonework): Group {
  const root = new Group();
  root.add(
    stonework.mount("Lamp", LAMPS.map(({ x, z }) =>
      new Matrix4().makeRotationY(FRONT).setPosition(x, ctx.groundHeight(x, z), z))),
    stairs(ctx, stonework),
  );
  return root;
}
