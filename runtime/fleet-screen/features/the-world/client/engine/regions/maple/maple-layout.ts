import type { RegionCollider, RegionGround, RegionOccluder, RegionPath, RegionPoint } from "../region-contract.js";
import {
  COURT, COURT_COLLIDERS, COURT_OCCLUDERS, COURT_PATH, courtDistance, levelCourt,
} from "../../../activities/maple-seesaw/court-layout.js";

/** 본관에서 남서쪽 입구를 바라볼 때 오른쪽이 u, 입구 방향이 v다. */
export const FRONT = -Math.PI / 4;

export function hill(u: number, v: number): RegionPoint {
  return { x: (u - v) * Math.SQRT1_2, z: (u + v) * Math.SQRT1_2 };
}

export const TOWER = hill(0, -13);
export const CHART = hill(6.5, 5);
export const CHART_YAW = FRONT - 0.32;
export const SCOPE = hill(-12, 9.5);

// 공동 산책로가 닿는 첫 점은 좌표 변환에 의한 반올림 없이 그대로 둔다.
const trail = [
  { x: -70, z: 70 }, hill(0, 81), hill(-4, 68), hill(-9, 56), hill(-8, 48),
  hill(-3, 40), hill(4, 31), hill(4, 22), hill(1, 13), hill(0, 5), hill(0, -2),
];

export const PATHS: readonly RegionPath[] = [
  { points: trail, width: 3.4, color: 0xeeb36b },
  { points: COURT_PATH, width: 2.2, color: 0xeeb36b },
];

export const LAMPS = [
  hill(-5, 81), hill(5, 81), hill(1, 67), hill(-14, 55), hill(-3, 48),
  hill(-8, 38), hill(9, 32), hill(-1, 24), hill(6, 15),
  hill(-5, 1), hill(5, 1), hill(-15.8, 3.2), hill(-5.2, 12.8),
];

export function noise(i: number, seed: number): number {
  const n = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function pathDistance(points: readonly RegionPoint[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, (x - a.x - t * dx) ** 2 + (z - a.z - t * dz) ** 2);
  }
  return Math.sqrt(best);
}

/** 가장 가까운 길섶까지의 거리. 길 위에서는 음수다. */
export function pathClearance(x: number, z: number): number {
  return Math.min(...PATHS.map((path) => pathDistance(path.points, x, z) - path.width / 2));
}

interface Maple extends RegionPoint {
  readonly scale: number;
  readonly yaw: number;
  readonly color: number;
}

const COLORS = [0xffaf13, 0xffce2e, 0xff7816, 0xff5213, 0xf53916, 0xdf1826, 0xc91935];

function grove(): Maple[] {
  const trees: Maple[] = [
    { ...hill(-15, -3), yaw: 1.4, scale: 1.3, color: 0xf52518 },
    { ...hill(15, 4), yaw: 0.8, scale: 1.15, color: 0xffad0e },
  ];
  for (let i = 0; i < 1600 && trees.length < 190; i++) {
    const x = noise(i, 3) * 178 - 89, z = noise(i, 7) * 178 - 89;
    const r = Math.hypot(x, z);
    if (r < 23 || r > 88 || pathDistance(trail, x, z) < 6.6) continue;
    // 데크 아래쪽과 길 굽이 너머로 광장과 돔이 보이도록 비운다.
    const u = (x + z) * Math.SQRT1_2, v = (z - x) * Math.SQRT1_2;
    if (v > 0 && (Math.abs(u) < 5 || (u < -8 && u > -27 && v < 44))) continue;
    if (LAMPS.some((p) => Math.hypot(x - p.x, z - p.z) < 3)) continue;
    const scale = 0.76 + noise(i, 8) * 0.72;
    if (trees.some((t) => Math.hypot(x - t.x, z - t.z) < 3.6 * (scale + t.scale))) continue;
    const hue = 0.5 + 0.23 * Math.sin(u * 0.12 + Math.cos(v * 0.15)) + 0.53 * (noise(i, 9) - 0.5);
    trees.push({ x, z, scale, yaw: noise(i, 4) * Math.PI * 2, color: COLORS[Math.floor(hue * COLORS.length)]! });
  }
  return trees;
}

// 널뛰기를 바라보는 앞쪽 한 그루를 비워 카메라가 가지에 끼지 않게 한다.
export const TREES = grove().filter((t) => courtDistance(t.x, t.z) > 13);

export const COLLIDERS: RegionCollider[] = [
  { ...TOWER, r: 8.65 },
  { ...SCOPE, r: 0.86 },
  ...[-1.35, 0, 1.35].map((u) => ({
    x: CHART.x + u * Math.cos(CHART_YAW),
    z: CHART.z - u * Math.sin(CHART_YAW),
    r: 0.6,
  })),
  ...LAMPS.map((p) => ({ ...p, r: 0.28 })),
  ...COURT_COLLIDERS,
  ...TREES.map((t) => ({ x: t.x, z: t.z, r: 0.5 * t.scale })),
];

export const OCCLUDERS: RegionOccluder[] = [
  { ...TOWER, radius: 8.8, height: 18.8, kind: "building" },
  { ...CHART, radius: 1.55, height: 3.4, kind: "prop" },
  ...COURT_OCCLUDERS,
  ...TREES.map((t) => ({ x: t.x, z: t.z, radius: 3.25 * t.scale, minY: 3.3 * t.scale, height: 9 * t.scale, kind: "tree" as const })),
];

function smooth(t: number): number {
  const s = Math.max(0, Math.min(1, t));
  return s * s * (3 - 2 * s);
}

// 전망대는 정상의 평탄면에 직접 깐 마루다. 땅과 마루의 보행 높이는 같다.
function onDeck(x: number, z: number): boolean {
  const u = (x + z) * Math.SQRT1_2, v = (z - x) * Math.SQRT1_2;
  return u >= -16 && u <= -5 && v >= 3 && v <= 13;
}

export const GROUND: RegionGround = {
  height(x, z) {
    const r = Math.hypot(x, z);
    const ridge = Math.sin(x * 0.085) * Math.cos(z * 0.076) * 2.6;
    const t = smooth((r - 22) / 65);
    return levelCourt(x, z, 0.56 + (1 - t) * (19 + t * ridge));
  },
  blocked(x, z) {
    const u = (x + z) * Math.SQRT1_2, v = (z - x) * Math.SQRT1_2;
    return (Math.abs(u + 16) < 0.55 && v > 2.5 && v < 13.5)
      || (Math.abs(v - 13) < 0.55 && u > -16.5 && u < -4.5);
  },
  surface(x, z) {
    if (onDeck(x, z)) return "wood";
    if (courtDistance(x, z) < COURT.r) return "stone";
    const u = (x + z) * Math.SQRT1_2, v = (z - x) * Math.SQRT1_2;
    return Math.hypot(x, z) < 10 || (Math.abs(u - 4) < 2.4 && v > 22 && v < 31) ? "stone" : "grass";
  },
  tint(x, z, _y, out) {
    const patch = Math.sin(x * 0.19 + Math.sin(z * 0.16)) * Math.cos(z * 0.23);
    const fleck = Math.cos(x * 1.57 - z) * Math.sin(x + z * 1.76);
    out.setRGB(0.56 + patch * 0.13, 0.225 + patch * 0.08 + fleck * 0.04, 0.045 + patch * 0.024);
    // 낙엽이 엷어지는 초원 경계에만 마른 올리브빛을 섞는다.
    const grass = smooth((Math.hypot(x, z) - 32) / 43) * (0.13 - patch * 0.08);
    out.r += (0.24 - out.r) * grass;
    out.g += (0.46 - out.g) * grass;
    out.b += (0.078 - out.b) * grass;
    return 0.86 + patch * 0.12;
  },
};
