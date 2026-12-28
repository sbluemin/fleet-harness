/** 남쪽 정원의 월드 좌표(m). 지면·충돌·장면과 모델 원본이 같은 값을 쓴다. */
export interface GardenPoint {
  readonly x: number;
  readonly z: number;
}

export interface GardenPath {
  readonly width: number;
  readonly loop?: boolean;
  readonly points: readonly (readonly [x: number, z: number])[];
}

/** 모델 원점. 높이는 마당 바닥을 0으로 둔다. */
export const GARDEN_ORIGIN = { x: 312, z: 62 } as const;
export const POND = { x: 312, z: 62, halfX: 19.5, halfZ: 11, level: 0.8 } as const;
export const GARDEN_BRIDGE = { x: 313, z: 62, half: 13.2, width: 3.4, walk: 1.16, rise: 1.62 } as const;
export const GREENHOUSE = { x: 280, z: 57, hall: 12, wingWidth: 8.4, half: 15, door: 1.5 } as const;
export const BANDSTAND = { x: 334, z: 91, radius: 5.6, floor: 0.9, facing: Math.PI * 1.25 } as const;
export const PARTERRE = { x: 303, z: 89, radius: 9 } as const;
/** 원형 꽃밭의 네 화단과 십자 통로. */
export const BEDS = { inner: 2.9, outer: 7, gap: 0.92 } as const;
export const SEAT_ROWS = { radii: [9.4, 11.6, 13.8], from: 0.13, to: 1.05 } as const;
export const GREAT_OAK = { x: 341, z: 57, ring: 4.6 } as const;
export const PERGOLA = { x: 313, z0: 31, z1: 43, half: 2.15 } as const;

/** 연못 중심에서 잰 물가까지의 거리. 각도는 +x에서 +z로 돈다. */
export function pondReach(angle: number): number {
  const c = Math.cos(angle) / POND.halfX;
  const s = Math.sin(angle) / POND.halfZ;
  return (1 + 0.075 * Math.sin(2 * angle + 0.7) + 0.05 * Math.cos(3 * angle - 0.5)) / Math.hypot(c, s);
}

/** 물가 밖은 양수, 물 안은 음수인 근사 거리. */
export function pondDistance(x: number, z: number): number {
  const dx = x - POND.x;
  const dz = z - POND.z;
  if (Math.abs(dx) > 34 || Math.abs(dz) > 26) return 99;
  const d = Math.hypot(dx, dz);
  return d - pondReach(Math.atan2(dz, dx));
}

/** 물가를 `offset`만큼 띄운 닫힌 선. */
export function pondRing(offset: number, count: number): [number, number][] {
  return Array.from({ length: count }, (_, i) => {
    const a = i * Math.PI * 2 / count;
    const r = pondReach(a) + offset;
    return [POND.x + r * Math.cos(a), POND.z + r * Math.sin(a)];
  });
}

export const GARDEN_PATHS: readonly GardenPath[] = [
  { width: 3.2, points: [[310.4, 2.6], [308.4, 6.4], [308, 12], [309.3, 21], [312.4, 29], [313, 36], [313, 47.6]] },
  { width: 2.9, loop: true, points: pondRing(3.1, 40) },
  { width: 2.4, points: [[295.6, 51.5], [289.5, 44], [283.5, 39.2], [280, 41.4]] },
  { width: 2.4, points: [[286.6, 57], [290.2, 57.6]] },
  { width: 2.4, points: [[280, 72.6], [282, 77.5], [287.5, 82.5], [294.6, 86.2]] },
  { width: 2.6, points: [[311.6, 76.6], [309.6, 80], [307.2, 82.2]] },
  { width: 2.6, points: [[317.6, 76], [321, 78.4], [328.4, 85.4]] },
  { width: 2.2, points: [[310.6, 93], [316, 99.5], [325, 103], [334, 102.4], [336.4, 98.6]] },
  { width: 2.4, points: [[333.6, 60], [337, 58]] },
  { width: 2.4, points: [[326, 49.8], [331, 46.4], [337, 48.4], [340.4, 52.6]] },
];

export type GardenTree = "oak" | "pine" | "blossom" | "birch" | "cypress" | "willow";

/** 성벽을 따라 두 줄로 심는 숲. 각도는 기지 중심에서 정남이 90도, 서쪽으로 갈수록 작다. */
const WALL_CENTER_X = 370;
function belt(angle: number, reach: number): [number, number] {
  const a = angle * Math.PI / 180;
  return [WALL_CENTER_X - reach * Math.cos(a), reach * Math.sin(a)];
}

export const GARDEN_TREES: readonly (readonly [x: number, z: number, scale: number, kind: GardenTree])[] = [
  // 성벽 앞 짙은 침엽수와 밝은 활엽수
  ...([[22, 121, 2.3, "pine"], [26, 119, 1.9, "birch"], [40.5, 122.5, 2.1, "cypress"], [43.5, 122, 2.5, "pine"],
    [47, 121.5, 2.2, "birch"], [50, 123, 2.7, "pine"], [59.5, 121.5, 2.6, "pine"], [62.5, 118, 2.3, "blossom"],
    [65.5, 122, 2.4, "cypress"], [68.5, 120, 2.8, "pine"], [71, 114.5, 2.2, "birch"], [73.5, 121, 2.6, "oak"],
    [76, 115, 2.1, "blossom"], [79, 121, 2.9, "pine"], [81.5, 115.5, 2.4, "oak"], [84.5, 120.5, 2.5, "cypress"],
    [86.5, 114, 2.2, "blossom"], [36.5, 124, 1.9, "cypress"], [46, 124.5, 2, "blossom"], [53.2, 122.6, 2.3, "oak"],
    [56.4, 123.4, 2.4, "cypress"], [61, 123.6, 2.5, "pine"], [67, 116.5, 2, "birch"], [75, 123.6, 2.7, "pine"], [82.6, 123, 2.6, "pine"],
    [88.4, 120.5, 2.6, "pine"]] as const).map(([a, r, scale, kind]) => [...belt(a, r), scale, kind] as const),
  // 연못가 수양버들과 벚나무
  [297, 81.2, 2, "willow"], [342.4, 73.2, 2, "blossom"], [303.2, 43.4, 2.1, "willow"], [321.6, 45, 1.8, "blossom"],
  [289.4, 77.2, 2, "blossom"],
  // 숙소 뒤와 온실 북쪽
  [290, 36.4, 2.1, "oak"], [297.6, 38.6, 1.8, "blossom"], [268.4, 37.6, 2.3, "oak"], [264.8, 48, 2, "birch"],
  [348.6, 21, 2.2, "oak"], [343.4, 14.6, 1.8, "blossom"],
  // 동쪽 완만한 언덕
  [350.4, 47.8, 2.2, "birch"], [354.6, 58.4, 2.5, "oak"], [350.8, 68.6, 2.2, "blossom"], [347.6, 77.6, 2.4, "birch"],
  [356.6, 78.4, 2.6, "pine"], [352.6, 88.6, 2.3, "oak"], [358.4, 98, 2.7, "pine"], [349.6, 101, 2.2, "blossom"],
  [343.4, 107, 2.1, "birch"],
];

/** 연못을 바라보는 긴 의자와 산책길 등. yaw 0이면 북쪽(-z)을 본다. */
export const GARDEN_BENCHES: readonly (readonly [x: number, z: number, yaw: number])[] = [
  [302, 45.6, 2.88], [325.8, 46.4, 3.6], [287, 66.2, 1.75], [302.4, 79.4, 0.3], [324.8, 77.6, -0.35], [330.6, 105.4, 0.1],
];
export const GARDEN_LAMPS: readonly GardenPoint[] = [
  { x: 306.4, z: 10 }, { x: 311.6, z: 20.4 }, { x: 309.6, z: 28.4 }, { x: 309.8, z: 45.8 }, { x: 316.2, z: 45.8 },
  { x: 298, z: 47.6 }, { x: 329.8, z: 49 }, { x: 288.6, z: 53 }, { x: 288.8, z: 62.6 }, { x: 292.8, z: 74.4 },
  { x: 309, z: 78 }, { x: 317, z: 78.4 }, { x: 333.4, z: 69.6 }, { x: 282.8, z: 40.6 }, { x: 283.4, z: 75.2 },
  { x: 291, z: 87 }, { x: 299, z: 79.2 }, { x: 312.6, z: 93 }, { x: 320.4, z: 102.8 },
];

const g = GREENHOUSE;
const wing = g.wingWidth / 2;
const hall = g.hall / 2;
function wallBox(x0: number, x1: number, z0: number, z1: number) {
  return { x0: g.x + x0, x1: g.x + x1, z0: g.z + z0, z1: g.z + z1 };
}
/** 온실 벽과 안쪽 화단. 남북 문과 동쪽 문은 열어 둔다. */
export const GREENHOUSE_WALLS = [
  wallBox(-hall, -hall + 0.3, -hall, hall),
  wallBox(hall - 0.3, hall, -hall, -g.door), wallBox(hall - 0.3, hall, g.door, hall),
  ...[-1, 1].flatMap(side => {
    const z = (a: number, b: number): [number, number] => side > 0 ? [a, b] : [-b, -a];
    return [
      wallBox(-wing, -wing + 0.3, ...z(hall, g.half)), wallBox(wing - 0.3, wing, ...z(hall, g.half)),
      wallBox(-hall, -wing, ...z(hall - 0.3, hall)), wallBox(wing, hall, ...z(hall - 0.3, hall)),
      wallBox(-wing, -g.door, ...z(g.half - 0.3, g.half)), wallBox(g.door, wing, ...z(g.half - 0.3, g.half)),
      // 날개 양옆 화단
      wallBox(-wing, -1.75, ...z(hall + 0.6, g.half - 0.9)), wallBox(1.75, wing, ...z(hall + 0.6, g.half - 0.9)),
    ];
  }),
];
