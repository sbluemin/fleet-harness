/** 마을 배치가 달라져도 그대로 남는 구릉과 들꽃 색 띠. */

import { WORLD_MEADOW_CORE_RADIUS, WORLD_PLAY_RADIUS } from "../world-scale.js";
import { hash2 } from "./scene-math.js";

// [중심 x, 중심 z, 반경]. 길과 정문 연결선에서 9m, 빈 마을 자리에서도 19m 이상 비운다.
// 서로 겹치지 않는 원 안에서만 높이를 바꾼다. 시냇물·지역 경계도 원 밖이다.
export const MEADOW_HILLS: readonly (readonly [number, number, number])[] = [
  [197, 398, 23], [176, 450, 20], [428, -188, 46], [428, 188, 46], [-188, 424, 46], [184, -428, 46],
  [-424, 188, 46], [-184, -424, 46], [-424, -184, 46], [188, -200, 25], [-200, -188, 25],
  [-188, 192, 25], [352, -160, 22], [228, -80, 22], [-224, 64, 22], [160, 352, 22],
  [-156, -352, 21], [184, 180, 21], [76, 232, 21], [-64, 224, 20], [-356, 156, 20],
  [-68, -216, 20], [-352, -180, 18], [60, -228, 18], [228, 60, 18], [356, 184, 17],
  [184, -356, 17], [124, 460, 17], [-124, 460, 17], [460, -124, 17], [44, 120, 15],
  [-176, 356, 14], [-160, -136, 14], [-456, 124, 14], [-460, -120, 14], [196, 92, 13],
  [460, 124, 17], [-72, -112, 13], [-140, 136, 13], [-108, -264, 13], [-124, -76, 13],
  [120, -460, 14], [-120, -460, 14], [-232, -152, 13], [264, -168, 13],
];

const CELL = 32;
const HALF = Math.ceil(WORLD_PLAY_RADIUS / CELL);
const SIDE = HALF * 2;
interface Hill {
  x: number;
  z: number;
  height: number;
  inverseRadiusSq: number;
}

const cells = new Array<Hill[] | undefined>(SIDE * SIDE);
for (const [x, z, radius] of MEADOW_HILLS) {
  const height = Math.max(0.8, Math.min(2.6, radius * (0.098 + 0.017 * hash2(x, z))));
  const hill = { x, z, height, inverseRadiusSq: 1 / (radius * radius) };
  for (let j = Math.floor((z - radius) / CELL); j <= Math.floor((z + radius) / CELL); j++) {
    for (let i = Math.floor((x - radius) / CELL); i <= Math.floor((x + radius) / CELL); i++) {
      const index = (j + HALF) * SIDE + i + HALF;
      (cells[index] ??= []).push(hill);
    }
  }
}

/** 땅 정점과 발밑 모두 같은 셀 하나만 읽는다. 가장자리에서 높이와 기울기가 함께 0이 된다. */
export function sampleMeadowHillOffset(x: number, z: number): number {
  const i = Math.floor(x / CELL) + HALF;
  const j = Math.floor(z / CELL) + HALF;
  if (i < 0 || i >= SIDE || j < 0 || j >= SIDE) return 0;
  const cell = cells[j * SIDE + i];
  if (!cell) return 0;
  for (let k = 0; k < cell.length; k++) {
    const hill = cell[k]!;
    const dx = x - hill.x;
    const dz = z - hill.z;
    const t = 1 - (dx * dx + dz * dz) * hill.inverseRadiusSq;
    if (t > 0) return hill.height * t * t;
  }
  return 0;
}

// 라벤더, 유채, 코스모스, 물망초, 데이지의 햇빛 쪽과 그늘 쪽 꽃잎.
const BLOOMS = [
  [0xa675ff, 0xd8b1ff], [0xffbc16, 0xffe746], [0xff517d, 0xff91ae],
  [0x45adff, 0x91e4ff], [0xfffbee, 0xfff2c3],
] as const;

export function meadowPalette(x: number, z: number, shift = 0) {
  // 굽이치는 등고선처럼 색 띠를 잇고 가장자리에 이웃 색을 섞는다.
  const band = x / 48 + z / 71 + 0.84 * Math.sin(z * 0.055 + x * 0.021)
    + 0.47 * Math.cos(x * 0.087 - z * 0.037) + 0.18 * hash2(z, x);
  const index = Math.floor(band) + shift;
  return BLOOMS[((index % BLOOMS.length) + BLOOMS.length) % BLOOMS.length]!;
}

export function meadowFlowerColor(x: number, z: number, defaultHex: number): number {
  if (x * x + z * z <= WORLD_MEADOW_CORE_RADIUS ** 2) return defaultHex;
  const shade = hash2(x, z);
  if (shade < 0.09) return defaultHex;
  return meadowPalette(x, z)[shade < 0.68 ? 0 : 1];
}
