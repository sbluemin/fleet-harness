import type { RegionPoint } from "../region-contract.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";

const { center, plazaY, quays } = base;

/**
 * 사령부 서쪽 날개의 뒷모서리는 원래 성벽 원에 닿는다. 그 모서리 앞뒤로만 성벽을 밖으로 물려
 * 숲길이 돌아 나갈 폭을 만든다. 각도는 서쪽이 0, 북쪽이 음수다.
 */
const CORNER_ANGLE = -0.81;
// 서쪽은 서문 모델에 붙은 고정 성벽이 끝나는 자리에서 시작한다.
const CORNER_SPREAD = { west: 0.223, north: 0.34 };
const CORNER_DEPTH = 7;

export function wallSetback(angle: number): number {
  const t = (angle - CORNER_ANGLE) / (angle > CORNER_ANGLE ? CORNER_SPREAD.west : CORNER_SPREAD.north);
  return Math.abs(t) < 1 ? CORNER_DEPTH * Math.cos(t * Math.PI / 2) ** 2 : 0;
}

export function wallSetbackAt(x: number, z: number): number {
  return x < center.x ? wallSetback(Math.atan2(z - center.z, center.x - x)) : 0;
}

export const MONUMENT = { x: 323.5, z: -107.8, courtRadius: 7, baseRadius: 2.35, height: 10 };
/** 바닥과 계단 높이는 월드 좌표. `entry`는 정자 중심에서 계단을 내려가는 방향이다. */
export const PAVILION = { x: 345.8, z: -117.9, radius: 3.7, floorY: 3.32, stepLength: 2.4, stepHalf: 1.4, height: 7.4 };

/** 기념비 광장은 북쪽 비탈을 깎아 평평하게 앉힌다. 깎인 단차는 뒤쪽 기념 벽이 받친다. */
export function courtFlatness(x: number, z: number): number {
  const t = Math.max(0, Math.min(1, (MONUMENT.courtRadius + 2.2 - Math.hypot(x - MONUMENT.x, z - MONUMENT.z)) / 2));
  return t * t * (3 - 2 * t);
}

/** 풍차 옆에서 시작해 사령부 뒤를 돌아 북쪽 부두로 나가는 길의 중심선. */
export const WOODS_TRAIL: readonly (readonly [number, number])[] = [
  [277.1, -36.2], [277.3, -43], [277.4, -51], [274.6, -60], [272.2, -68], [271.9, -76], [273.3, -84.5],
  [277, -91.9], [284.5, -96.4], [293, -99.6], [302, -102.8], [310, -105.6], [317, -107.2],
  [330, -108.4], [336, -111], [343, -111.7], [351, -111.4], [359, -112],
];

const pines = [
  [261.7, -58.8], [262.6, -62.9], [264.7, -66.6], [266.2, -61.3], [268.9, -72.9], [269.2, -63.1],
  [269.6, -67], [271.5, -58.7], [274.5, -76.4], [274.9, -81.1], [280.1, -56.8], [284.2, -100.2],
  [284.3, -93.5], [287.8, -93.8], [287.9, -102.1], [292.1, -104], [296.6, -105.4], [300.6, -106.8],
  [304.9, -100.4], [305.4, -108.5], [310.4, -101.1], [312.7, -109.8], [313.1, -103.8], [314.8, -100.7],
  [323, -99.4], [325.3, -117.2], [330.2, -99.4], [331.8, -113.8], [333.1, -117.6], [334.8, -104.7],
  [335.3, -114.7], [335.4, -100.4], [336.3, -120.9], [337, -108.6], [338.5, -116.1], [340.8, -103.8],
  [342.9, -100], [346.2, -103.5], [346.7, -99.5], [347.9, -107.2],
] as const;
const shrubs = [
  [263.7, -65.4], [264.8, -59.5], [266.1, -71.1], [268.4, -70.3], [276.3, -65.8], [276.4, -82.5],
  [276.8, -70.7], [276.6, -79.6], [277.2, -68.8], [278.1, -63.1], [285.9, -93.2], [289.6, -93.5],
  [298.5, -99.5], [300.4, -97.7], [306.2, -107.5], [309.1, -103], [312.7, -102.2], [316, -111.8],
  [319.7, -99], [323.6, -97.9], [324.5, -116.2], [326.5, -97.1], [329.7, -100.6], [330.8, -118.7],
  [331.2, -114.8], [333.2, -115.8], [333.6, -101.3], [338.2, -98.6], [338.7, -102.7], [338.8, -121.9],
  [339.6, -97.7], [339.7, -100.6], [340.8, -117.3], [341.1, -121], [342.1, -105.9], [343.2, -107.6],
  [344.9, -99.8], [345.5, -105.6], [346.5, -123.4], [348.6, -101.2], [349.9, -121.3], [350.1, -97.8],
  [351, -114.1], [351.8, -124.1], [352, -120], [352.6, -99.7], [353.9, -101.4], [355, -97.8], [355.4, -123],
  [355.7, -119.3], [357, -114], [358.8, -117.4],
] as const;
const ferns = [
  [266.7, -57.2], [266.8, -72.2], [268.1, -61.1], [268.2, -69.4], [270.4, -62.5], [271.8, -57],
  [274.6, -77.4], [277.3, -85.3], [279, -59.7], [292.4, -95.5], [292.5, -105], [302.3, -100], [303.2, -96.9],
  [306.4, -99.6], [311.7, -110.8], [314.1, -112.6], [314.8, -102.8], [315.8, -96.6], [317.4, -100.8],
  [319.2, -97.9], [327, -99.4], [332.1, -116.8], [332.5, -112.5], [333.9, -118.4], [334.7, -101.9],
  [337, -113.6], [343.6, -97.9], [351.5, -107.7], [353.4, -118.4], [353.7, -98.5], [353.7, -106.3],
  [354, -115], [354.9, -124.4], [355.5, -107.9],
] as const;
const rocks = [
  [264.6, -68.2], [270.6, -60.1], [275.7, -75.5], [292.6, -91.6], [297.3, -104], [303.6, -98.6],
  [309, -109.2], [336.5, -99.4], [342.5, -122.3], [345.5, -109.3], [354.1, -99.8],
] as const;
export const WOODS_PLANTS = { pines, shrubs, ferns, rocks };

/** 석등. 빛은 월드가 이미 가진 가로등 광원 묶음이 가까운 자리부터 비춘다. */
export const WOODS_LANTERNS: readonly (readonly [number, number])[] = [
  [275.5, -47.3],
  [277.6, -57.6],
  [274.5, -66.9],
  [269.8, -76.0],
  [275.5, -84.6],
  [277.2, -94.8],
  [287.6, -95.5],
  [296.1, -102.9],
  [307.3, -102.6],
  [315.4, -109.0],
  [334.4, -108.3],
  [349.8, -109.4],
  [317.2, -112.8],
  [329.8, -112.8],
];

/** 육각 정자의 남쪽 칸으로 계단이 난다. 정자 바닥과 앞 계단의 월드 높이. 다른 곳은 null이다. */
export function woodsDeckHeight(x: number, z: number): number | null {
  const dx = x - PAVILION.x;
  const dz = z - PAVILION.z;
  // 원으로 재면 변보다 바깥인 계단 위까지 바닥 높이가 된다. 마주 보는 세 쌍의 변으로 잰다.
  const apothem = PAVILION.radius * Math.cos(Math.PI / 6);
  const diagonal = Math.abs(dx) * Math.sin(Math.PI / 3) + Math.abs(dz) * 0.5;
  if (Math.max(Math.abs(dz), diagonal) <= apothem) return PAVILION.floorY;
  if (Math.abs(dx) > PAVILION.stepHalf || dz < 0 || dz > apothem + PAVILION.stepLength) return null;
  const t = Math.min(1, (apothem + PAVILION.stepLength - dz) / PAVILION.stepLength);
  const foot = plazaY + (quays.north.y - plazaY) * Math.max(0, Math.min(1, (-110 - z) / 11));
  return foot + (PAVILION.floorY - foot) * t;
}

type Circle = RegionPoint & { readonly r: number };

/** 기념비를 도는 원호. 각도는 남쪽이 0, 동쪽이 양수다(도). */
function arc(radius: number, from: number, to: number, r: number): Circle[] {
  const count = Math.ceil(radius * (to - from) * Math.PI / 180 / r);
  return Array.from({ length: count + 1 }, (_, i) => {
    const a = (from + (to - from) * i / count) * Math.PI / 180;
    return { x: MONUMENT.x + Math.sin(a) * radius, z: MONUMENT.z + Math.cos(a) * radius, r };
  });
}

/** 계단이 난 남쪽을 뺀 정자의 다섯 난간. */
function railing(): Circle[] {
  const reach = PAVILION.radius * Math.cos(Math.PI / 6) - 0.45;
  const half = reach * Math.tan(Math.PI / 6);
  return [1, 2, 3, 4, 5].flatMap(side => [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1].map(t => {
    const a = side * Math.PI / 3;
    return {
      x: PAVILION.x + Math.sin(a) * reach + Math.cos(a) * half * t,
      z: PAVILION.z + Math.cos(a) * reach - Math.sin(a) * half * t, r: 0.3,
    };
  }));
}

/**
 * 사령부의 큰 차폐 원은 네모난 뒷모서리와 평평한 뒷벽에 닿지 않아, 숲길에서 화면이 벽 속으로 들어간다.
 * 숲길을 마주한 벽면을 따라 작은 원을 이어 그 틈을 메운다. 달리며 모서리를 돌 때도 늦지 않게 벽보다 조금 내민다.
 */
function headquartersBackWall() {
  const { x, z, width, depth } = base.headquarters;
  const main = { x0: x - width / 2, x1: x + width / 2, north: z - depth / 2 };
  const wing = { west: main.x0 - 16, north: z - 12, south: z + 16 };
  const radius = 2.5;
  const inset = radius - 0.4;
  const row = (x0: number, z0: number, x1: number, z1: number) => {
    const count = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / radius);
    return Array.from({ length: count + 1 }, (_, i) => ({
      x: x0 + (x1 - x0) * i / count, z: z0 + (z1 - z0) * i / count, radius,
    }));
  };
  return [
    ...row(wing.west + inset, wing.south - inset, wing.west + inset, wing.north + inset),
    ...row(wing.west + inset, wing.north + inset, main.x0, wing.north + inset),
    ...row(main.x0 + inset, main.north + inset, main.x1 - inset, main.north + inset),
    { x: wing.west + 0.6, z: wing.north + 0.6, radius: 1.1 },
    { x: main.x0 + 0.6, z: main.north + 0.6, radius: 1.1 },
  ].map(site => ({ ...site, height: 30, kind: "building" as const }));
}

export const woodsBounds = {
  colliders: [
    { x: MONUMENT.x, z: MONUMENT.z, r: MONUMENT.baseRadius },
    ...arc(6, 22, 66, 0.55), ...arc(6, -66, -22, 0.55),
    ...arc(7.4, 128, 232, 0.35), ...arc(5.9, 142, 162, 0.34), ...arc(5.9, 198, 218, 0.34),
    ...railing(),
    // 계단 양옆의 낮은 벽.
    ...[-1, 1].flatMap(side => [0, 1, 2, 3].map(i => ({
      x: PAVILION.x + side * (PAVILION.stepHalf + 0.25), z: PAVILION.z + 3.4 + i * 0.65, r: 0.28,
    }))),
    ...pines.map(([x, z]) => ({ x, z, r: 0.36 })),
    ...rocks.map(([x, z]) => ({ x, z, r: 0.62 })),
    ...WOODS_LANTERNS.map(([x, z]) => ({ x, z, r: 0.3 })),
  ],
  occluders: [
    ...headquartersBackWall(),
    { x: MONUMENT.x, z: MONUMENT.z, radius: 0.95, height: MONUMENT.height, kind: "prop" as const },
    { x: PAVILION.x, z: PAVILION.z, radius: 4, minY: 4.1, height: PAVILION.height, kind: "prop" as const },
    // 가지가 높아 따라오는 카메라는 수관 아래로 지난다.
    ...pines.map(([x, z]) => ({ x, z, radius: 1.5, minY: 5.4, height: 10, kind: "tree" as const })),
  ],
};
