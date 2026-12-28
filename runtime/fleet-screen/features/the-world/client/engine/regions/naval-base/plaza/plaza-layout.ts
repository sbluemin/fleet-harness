import type { NavalFootprint } from "../structures.js";

/** 광장과 부두 앞의 월드 좌표(m). 모델은 북쪽(-z)을 등지고 남쪽(+z)을 본다. */
export interface PlazaSite {
  readonly model: string;
  readonly x: number;
  readonly z: number;
  readonly yaw?: number;
}
interface Solid {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  readonly height?: number;
}

const west = -Math.PI / 2;
const east = Math.PI / 2;

/** 장면 묶음의 원점. 바닥 높이는 기지 광장과 같다. */
export const PLAZA_ORIGIN = { x: 361, z: -20 } as const;
export const FOUNTAIN = { x: 360.5, z: 0.6, radius: 4.3 } as const;
export const CAFE = { x: 361, z: -54.4, width: 11, depth: 5.4 } as const;

const admiral = { x: 370.6, z: 9.4 };
const mongle = { x: 349.6, z: -1.6 };
export const STATUES = [admiral, mongle] as const;
/** 작전대에서 항모가 보이는 구간과 부두 진입로는 비운다. */
export const STREET_TREES = [
  { x: 374.1, z: -56, kind: "blossom", scale: 1 },
  { x: 374.1, z: -48.4, kind: "blossom", scale: 1.1 },
  { x: 374.1, z: -40.8, kind: "blossom", scale: 0.94 },
  { x: 374.1, z: -3.4, kind: "blossom", scale: 1.02 },
  { x: 374.1, z: 4.4, kind: "blossom", scale: 1.12 },
  { x: 374.1, z: 14.6, kind: "blossom", scale: 0.96 },
  { x: 374.1, z: 21.6, kind: "blossom", scale: 1.06 },
  { x: 349.8, z: -9.2, kind: "blossom", scale: 0.92 },
  { x: 368.6, z: -8.2, kind: "blossom", scale: 0.9 },
  { x: 352.6, z: 6, kind: "blossom", scale: 0.9 },
  { x: 318, z: -24.2, kind: "blossom", scale: 1 },
  { x: 318, z: -36.6, kind: "blossom", scale: 1.04 },
] as const;

/** 안벽 쪽 국기 게양대와 사령부 문 왼쪽의 세 깃대. 부두 입구와 신호 요새 길은 비운다. */
export const FLAGS = [
  ...[-43.6, -36.2, -23.8, -14.4, -5, 4.4, 13.8].map((z, i) => ({ x: 387.6, z, tone: i % 3 })),
  ...[316.6, 320, 323.4].map((x, i) => ({ x, z: -56.8, tone: i })),
];

const tables = [[356.9, -47.9], [360.6, -46.7], [364.6, -47.9]] as const;
const lanterns = [
  [354, -44.8], [368, -44.8], [354.8, -5.6], [366.2, -5.6], [355.6, 6.9], [365.6, 6.9],
  [386.6, -40], [386.6, -9.6], [386.6, 9.2],
] as const;
const benches = [
  { x: 386.7, z: -19.1, yaw: east }, { x: 386.7, z: -0.4, yaw: east }, { x: 386.7, z: 18.4, yaw: east },
  { x: 353.6, z: 0.6, yaw: east }, { x: 367.4, z: -2.6, yaw: west }, { x: 360.5, z: -6.9 + 0.2, yaw: 0 },
] as const;
const boxes = [
  { x: 372.9, z: 0.5, yaw: east }, { x: 372.9, z: 18.1, yaw: east },
  { x: 374.1, z: -52.2, yaw: east }, { x: 374.1, z: -44.6, yaw: east },
  { x: 320, z: -55.2, yaw: 0 },
] as const;

export const PLAZA_SITES: readonly PlazaSite[] = [
  { model: "Fountain", ...FOUNTAIN },
  { model: "Cafe", ...CAFE },
  { model: "Admiral", ...admiral, yaw: -2.3 },
  { model: "Mongle", ...mongle, yaw: -1.9 },
  ...STREET_TREES.map(({ x, z }) => ({ model: "Pit", x, z })),
  ...FLAGS.map(({ x, z }) => ({ model: "Mast", x, z })),
  ...tables.map(([x, z], i) => ({ model: "Table", x, z, yaw: i * 0.7 })),
  ...lanterns.map(([x, z]) => ({ model: "Lantern", x, z, yaw: x > 380 ? east : 0 })),
  ...benches.map(b => ({ model: "Bench", ...b })),
  ...boxes.map(b => ({ model: "Box", ...b })),
];
export const PLAZA_LANTERNS = lanterns.map(([x, z]) => ({ x, z }));

const alongBox = boxes.flatMap(({ x, z, yaw }) => [-1, 0, 1].map(t => ({
  x: x + Math.cos(yaw) * t, z: z - Math.sin(yaw) * t, r: 0.6,
})));
const solids: Solid[] = [
  { x: FOUNTAIN.x, z: FOUNTAIN.z, r: FOUNTAIN.radius, height: 2.2 },
  { ...admiral, r: 1.45, height: 4.6 }, { ...mongle, r: 1.3, height: 2.6 },
  ...STREET_TREES.map(({ x, z }) => ({ x, z, r: 0.42 })),
  ...FLAGS.map(({ x, z }) => ({ x, z, r: 0.34 })),
  ...tables.map(([x, z]) => ({ x, z, r: 0.95 })),
  ...PLAZA_LANTERNS.map(p => ({ ...p, r: 0.28 })),
  ...benches.flatMap(({ x, z, yaw }) => [-0.5, 0.5].map(t => ({
    x: x + Math.cos(yaw) * t, z: z - Math.sin(yaw) * t, r: 0.36,
  }))),
  ...alongBox,
];

const cafe: NavalFootprint = {
  x0: CAFE.x - CAFE.width / 2, x1: CAFE.x + CAFE.width / 2,
  z0: CAFE.z - CAFE.depth / 2, z1: CAFE.z + CAFE.depth / 2,
};
export const plazaBounds = {
  footprints: [cafe],
  colliders: solids.map(({ x, z, r }) => ({ x, z, r })),
  occluders: [
    ...[-1, 1].map(side => ({
      x: CAFE.x + side * CAFE.width / 4, z: CAFE.z, radius: CAFE.depth / 2, height: 5, kind: "building" as const,
    })),
    ...solids.filter(s => s.height).map(({ x, z, r, height }) => ({ x, z, radius: r, height: height!, kind: "prop" as const })),
    ...STREET_TREES.map(({ x, z }) => ({ x, z, radius: 1.5, minY: 1.8, height: 5, kind: "tree" as const })),
  ],
};
