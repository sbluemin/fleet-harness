import type { InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionMaterialPalette, RegionStageContext } from "../region-contract.js";
import { CHART, CHART_YAW, FRONT, hill, LAMPS, SCOPE } from "./maple-layout.js";

const NAVY = 0x132c52;
const shadow = { castShadow: true, receiveShadow: true };

function addChart(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  for (const x of [-1.36, 1.36]) {
    b.addBox(m.timber, [x, 1.57, 0], [0.22, 3.25, 0.22], undefined, shadow);
    b.addOctahedron(m.brass, [x, 3.34, 0], [0.36, 0.6, 0.36]);
  }
  b.addBox(m.timber, [0, 2.06, 0], [3.9, 2.21, 0.3], undefined, shadow);
  b.addBox(m.accent, [0, 2.06, 0.16], [3.63, 1.96, 0.04], undefined, { color: NAVY });
  for (const y of [1.1, 3.02]) b.addBox(m.brass, [0, y, 0.19], [3.62, 0.056, 0.06]);
  // 북두칠성. 두 끝별에서 시작해 국자 손잡이까지 이어진다.
  const stars = [[1.43, 2.36], [1.21, 1.56], [0.3, 1.48], [0.07, 2.13], [-0.5, 2.34], [-1.01, 2.64], [-1.56, 2.53]] as const;
  for (const [i, [x, y]] of stars.entries()) {
    b.addOctahedron(m.lanternGlass, [x, y, 0.25], [0.12, 0.34, 0.1]);
    b.addOctahedron(m.lanternGlass, [x, y, 0.25], [0.26, 0.1, 0.1]);
    const [u, v] = stars[i === 0 ? 3 : i - 1]!;
    b.addBox(m.brass, [(x + u) / 2, (y + v) / 2, 0.206], [Math.hypot(x - u, y - v), 0.032, 0.027], [0, 0, Math.atan2(y - v, x - u)]);
  }
}

function addDeck(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  for (let i = 0; i < 20; i++) {
    b.addBox(i % 3 ? m.wood : m.woodLight, [-10.5, -0.08, 3.25 + i * 0.5], [11, 0.26, 0.485], undefined, shadow);
  }
  for (let i = 0; i <= 10; i++) {
    const x = i < 6 ? -16 : -16 + (i - 5) * 2.2;
    const z = i < 6 ? 3 + i * 2 : 13;
    b.addBox(m.timber, [x, 0.53, z], [0.23, 1.24, 0.23], undefined, shadow);
    b.addCylinder(m.brass, [x, 1.2, z], [0.33, 0.14, 0.33]);
  }
  for (const y of [0.46, 1.02]) {
    b.addBox(m.timber, [-16, y, 8], [0.16, 0.14, 10], undefined, shadow);
    b.addBox(m.timber, [-10.5, y, 13], [11, 0.14, 0.16], undefined, shadow);
  }
  // 마루에 박힌 방위표의 긴 축은 정북을 가리킨다.
  b.addCylinder(m.accent, [-9.4, 0.045, 7.2], [5.5, 0.06, 5.5], undefined, { color: NAVY });
  for (let i = 0; i < 4; i++) {
    b.addOctahedron(m.brass, [-9.4, 0.08, 7.2], [0.64, 0.06, i % 2 ? 5.1 : 3.04], [0, i * Math.PI / 4, 0]);
  }
}

function addTripod(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  for (let i = 0; i < 3; i++) {
    b.withFrame(0, 0, 0, i * Math.PI * 2 / 3, 1, () => {
      b.addBox(m.timber, [0, 0.89, 0.42], [0.17, 1.89, 0.17], [0.44, 0, 0], shadow);
    });
  }
  b.addCylinder(m.brass, [0, 1.86, 0], [0.48, 0.5, 0.48]);
  b.addCylinder(m.accent, [0, 2.18, 0], [0.53, 2.18, 0.53], [1.34, 0, 0], { color: NAVY });
  b.addCylinder(m.brass, [0, 2.4, 0.96], [0.74, 0.6, 0.74], [1.34, 0, 0]);
  b.addCylinder(m.accent, [0, 2.48, 1.27], [0.59, 0.055, 0.59], [1.34, 0, 0], { color: 0x35aec6 });
  b.addCylinder(m.brass, [0, 1.91, -1.16], [0.31, 0.44, 0.31], [1.34, 0, 0]);
}

export function addLookout(b: InstancedBucketBuilder, ctx: RegionStageContext): void {
  const m = ctx.materials;
  const top = ctx.groundHeight(0, 0);
  b.withFrame(0, top, 0, FRONT, 1, () => addDeck(b, m));
  b.withFrame(SCOPE.x, top, SCOPE.z, FRONT - 0.38, 1, () => addTripod(b, m));
  b.withFrame(CHART.x, top, CHART.z, CHART_YAW, 1, () => addChart(b, m));
  for (const { x, z } of LAMPS) {
    b.withFrame(x, ctx.groundHeight(x, z), z, FRONT, 1, () => {
      b.addCylinder(m.stone, [0, 0.17, 0], [0.79, 0.64, 0.79], undefined, shadow);
      b.addBox(m.timber, [0, 1.48, 0], [0.23, 2.46, 0.23], undefined, shadow);
      b.addCylinder(m.brass, [0, 2.68, 0], [0.72, 0.17, 0.72]);
      b.addCylinder(m.lanternGlass, [0, 3.08, 0], [0.58, 0.72, 0.58]);
      b.addCone(m.roof, [0, 3.64, 0], [1.07, 0.55, 1.07], undefined, { color: NAVY });
      b.addOctahedron(m.brass, [0, 3.98, 0], [0.26, 0.42, 0.26]);
    });
  }
  // 길의 완만한 마지막 오르막에 낮은 화강암 디딤돌을 묻는다.
  for (let i = 0; i < 12; i++) {
    for (const u of [1.36, 6.64]) {
      const p = hill(u, 22.4 + i * 0.75);
      const y = ctx.groundHeight(p.x, p.z);
      b.addBox(m.stoneDark, [p.x, y, p.z], [0.42, 0.55, 0.73], [0, FRONT, 0], { receiveShadow: true });
    }
    for (let j = -1; j <= 1; j++) {
      const { x, z } = hill(4 + j * 1.62, 22.4 + i * 0.75);
      const y = ctx.groundHeight(x, z);
      b.addBox(m.stone, [x, y - 0.11, z], [1.6, 0.43, 0.74], [0, FRONT, 0], { receiveShadow: true });
    }
  }
}
