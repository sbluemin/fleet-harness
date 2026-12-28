/**
 * 깊은 숲과 고대 유적의 배치. 좌표는 모두 지역 중심 기준(+x 동, -z 북)이고 three 없이 계산한다.
 *
 * 흐름: 남쪽 입구의 쌍둥이 거목 → 굽은 숲길 → 무너진 돌문 → 돌문에서 탑까지 트인 옛길 → 언덕 위 고대 탑.
 * 돌문 앞은 나무로 시야를 막고, 돌문부터는 `REVEAL`을 따라 거목을 비워 탑이 처음 드러나게 한다.
 */

import type { RegionCollider, RegionLandmark, RegionPath, RegionPoint } from "../region-contract.js";
import { SWING_STATIONS, swingCorridorDistance, swingTreeAt } from "../../../activities/forest-swing/place.js";

export type GiantKind = "broad" | "conifer";
export type UnderstoryKind = "oak" | "pine" | "birch" | "cypress";

export interface GiantTree extends RegionPoint {
  readonly kind: GiantKind;
  /** 전체 키. 기존 초원 나무는 가장 커도 7 남짓이다. */
  readonly height: number;
  readonly trunkR: number;
  readonly yaw: number;
  /** 0~1. 수관 색과 기울기를 정한다. */
  readonly tone: number;
}

export interface ForestProp extends RegionPoint {
  readonly yaw: number;
  readonly scale: number;
}

export interface UnderstoryTree extends ForestProp {
  readonly kind: UnderstoryKind;
}

export const GATE: ForestProp = { x: 6, z: 58, yaw: 0.1, scale: 1 };
/** 돌문 기둥 중심에서 가운데까지의 거리. 통로 폭은 (이 값 - 기둥 반경) * 2 다. */
export const GATE_PILLAR_OFFSET = 4.6;
export const GATE_PILLAR_R = 1.35;

export const TOWER = { x: 0, z: -66, radius: 6.4, height: 49 } as const;
/** 탑 언덕: 안쪽 반경까지 평평하고 바깥 반경까지 완만하게 내려간다(최대 경사 약 0.33). */
export const TOWER_HILL = { innerR: 21, outerR: 46, lift: 5.5 } as const;

export const GLADE = { x: -46, z: -6, r: 15 } as const;
export const STELES = { x: 41, z: 14, r: 9.5 } as const;
export const GUARDIAN = { x: 49, z: -37, r: 9, yaw: -0.95 } as const;
/** 쓰러진 거목의 뿌리 쪽(a)과 끝(b). */
export const FALLEN_GIANT = { ax: -46, az: 74, bx: -26, bz: 50, radiusA: 2.1, radiusB: 1.3 } as const;

const p = (x: number, z: number): RegionPoint => ({ x, z });

export const FOREST_PATHS: readonly RegionPath[] = [
  // 입구 → 돌문 → 탑 앞마당
  {
    width: 4.2,
    points: [
      p(0, 126), p(-3, 108), p(-9, 92), p(-4, 76), p(6, 58),
      p(9, 40), p(3, 23), p(-4, 6), p(-3, -14), p(0, -32), p(0, -54),
    ],
  },
  // 쓰러진 고목 구경길
  { width: 3.2, points: [p(-4, 76), p(-16, 69), p(-28, 64)] },
  // 빛이 드는 빈터를 돌아 탑으로
  { width: 3.2, points: [p(-4, 6), p(-22, 4), p(-46, -6), p(-37, -28), p(-22, -45), p(-10, -53)] },
  // 비석터와 돌 수호상을 돌아 탑으로
  { width: 3.2, points: [p(3, 23), p(20, 22), p(41, 14), p(47, -8), p(42, -30), p(24, -44), p(10, -53)] },
];

/** 돌문에서 탑까지 시야를 비우는 띠. */
const REVEAL = { ax: 6, az: 58, bx: 0, bz: -66, halfWidth: 11 } as const;

export function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function segmentDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}

/** 가장 가까운 길의 가장자리까지 거리. 길 위에서는 음수다. */
export function pathEdgeDistance(x: number, z: number): number {
  let best = Infinity;
  for (const path of FOREST_PATHS) {
    for (let i = 1; i < path.points.length; i += 1) {
      const a = path.points[i - 1]!;
      const b = path.points[i]!;
      best = Math.min(best, segmentDistance(x, z, a.x, a.z, b.x, b.z) - path.width * 0.5);
    }
  }
  return best;
}

const CLEARINGS: readonly RegionCollider[] = [
  { x: TOWER.x, z: TOWER.z, r: 20 },
  { x: GATE.x, z: GATE.z, r: 8 },
  GLADE,
  STELES,
  GUARDIAN,
];

/** 볼거리와 겹치지 않으면 가장 가까운 볼거리 가장자리까지의 거리(양수)를 돌려준다. */
function clearingDistance(x: number, z: number): number {
  let best = segmentDistance(x, z, FALLEN_GIANT.ax, FALLEN_GIANT.az, FALLEN_GIANT.bx, FALLEN_GIANT.bz) - 5;
  for (const c of CLEARINGS) best = Math.min(best, Math.hypot(x - c.x, z - c.z) - c.r);
  return best;
}

/** 흔든 격자. 이웃 칸과 겹치지 않도록 흔드는 폭을 칸의 70%로 묶는다. */
function scatter(cell: number, maxR: number, seed: number, visit: (x: number, z: number, roll: number) => void): void {
  const n = Math.ceil(maxR / cell);
  for (let gz = -n; gz <= n; gz += 1) {
    for (let gx = -n; gx <= n; gx += 1) {
      const x = (gx + (hash2(gx + seed, gz) - 0.5) * 0.7) * cell;
      const z = (gz + (hash2(gz - seed, gx + 3.7) - 0.5) * 0.7) * cell;
      if (Math.hypot(x, z) <= maxR) visit(x, z, hash2(x + seed, z - seed));
    }
  }
}

function makeGiant(x: number, z: number, kind: GiantKind, height: number): GiantTree {
  const tone = hash2(x * 1.9 + 7.3, z * 2.2);
  return { x, z, kind, height, trunkR: height * (kind === "broad" ? 0.082 : 0.064), yaw: tone * Math.PI * 2, tone };
}

function buildGiants(): readonly GiantTree[] {
  // 입구의 쌍둥이 거목은 숲의 문 역할이라 자리를 고정한다.
  const out: GiantTree[] = [makeGiant(-15, 107, "broad", 21), makeGiant(12, 104, "broad", 22.5)];
  // 덩굴 그네의 발판을 받치는 가장 오래된 거목들.
  SWING_STATIONS.forEach((station, i) => {
    if (!station.treeHeight) return;
    const at = swingTreeAt(i);
    out.push(makeGiant(at.x, at.z, "broad", station.treeHeight));
  });
  scatter(14.5, 112, 11, (x, z, roll) => {
    const kind: GiantKind = hash2(x * 0.07, z * 0.05) + roll * 0.4 > 0.72 ? "conifer" : "broad";
    // 가장자리로 갈수록 낮아져 초원에서 볼 때 숲의 어깨가 둥글게 보인다.
    const rim = 1 - 0.24 * smoothstep(70, 112, Math.hypot(x, z));
    const tree = makeGiant(x, z, kind, (kind === "broad" ? 15.5 + roll * 5 : 18 + roll * 5.5) * rim);
    if (pathEdgeDistance(x, z) < tree.trunkR * 1.7 + 0.9) return;
    if (clearingDistance(x, z) < tree.trunkR + 1.4) return;
    if (segmentDistance(x, z, REVEAL.ax, REVEAL.az, REVEAL.bx, REVEAL.bz) < REVEAL.halfWidth) return;
    // 입구 앞에서는 쌍둥이 사이로 탑 꼭대기가 보여야 하므로 다른 거목을 두지 않는다.
    if (z > 84 && x > -14 && x < 12) return;
    if (out.some((t) => Math.hypot(t.x - x, t.z - z) < 8.5)) return;
    if (swingCorridorDistance(x, z) < tree.trunkR) return;
    out.push(tree);
  });
  return out;
}

export const GIANT_TREES: readonly GiantTree[] = buildGiants();

function nearestGiantGap(x: number, z: number): number {
  let best = Infinity;
  for (const t of GIANT_TREES) best = Math.min(best, Math.hypot(t.x - x, t.z - z) - t.trunkR * 1.6);
  return best;
}

function buildUnderstory(): readonly UnderstoryTree[] {
  const out: UnderstoryTree[] = [];
  scatter(10, 124, 29, (x, z, roll) => {
    const r = Math.hypot(x, z);
    // 안쪽은 거목 밑이 트여야 하므로 성기게, 가장자리는 초원 숲과 이어지게 촘촘히 둔다.
    if (roll > 0.33 + 0.42 * smoothstep(80, 112, r)) return;
    if (pathEdgeDistance(x, z) < 2.6 || clearingDistance(x, z) < 2.2 || nearestGiantGap(x, z) < 2.6) return;
    if (segmentDistance(x, z, REVEAL.ax, REVEAL.az, REVEAL.bx, REVEAL.bz) < 7 || swingCorridorDistance(x, z) < 1) return;
    const pick = hash2(z * 0.7, x * 1.3);
    const kind: UnderstoryKind =
      pick < 0.36 ? "oak" : pick < 0.64 ? "pine" : pick < 0.86 ? "birch" : "cypress";
    out.push({ x, z, kind, yaw: pick * Math.PI * 2, scale: 1.05 + hash2(x, z) * 0.6 });
  });
  return out;
}

export const UNDERSTORY_TREES: readonly UnderstoryTree[] = buildUnderstory();

function buildBoulders(): readonly ForestProp[] {
  const out: ForestProp[] = [];
  scatter(23, 116, 53, (x, z, roll) => {
    if (pathEdgeDistance(x, z) < 2.4 || clearingDistance(x, z) < 1.8 || nearestGiantGap(x, z) < 1.6) return;
    if (UNDERSTORY_TREES.some((t) => Math.hypot(t.x - x, t.z - z) < 2.8)) return;
    out.push({ x, z, yaw: roll * Math.PI * 2, scale: 0.95 + roll * 1.15 });
  });
  return out;
}

export const BOULDERS: readonly ForestProp[] = buildBoulders();

/** 탑에서 떨어진 돌과 앞마당을 두르던 낮은 담. scale은 돌의 반 너비다. */
function buildTowerRubble(): readonly ForestProp[] {
  const out: ForestProp[] = [];
  const put = (angle: number, r: number, scale: number, yaw: number): void => {
    const x = TOWER.x + Math.cos(angle) * r;
    const z = TOWER.z + Math.sin(angle) * r;
    // 문 앞은 넓게 비운다.
    if (pathEdgeDistance(x, z) < scale + 0.9 || (Math.abs(x) < 7.5 && z > TOWER.z)) return;
    out.push({ x, z, yaw, scale });
  };
  // 군데군데 끊긴 원형 담
  for (let i = 0; i < 46; i += 1) {
    const angle = (i / 46) * Math.PI * 2;
    if (Math.sin(angle * 3 + 0.8) + hash2(i, 7.7) * 0.7 < 0.15) continue;
    put(angle, 18.2, 0.95 + hash2(i, 3.1) * 0.25, -angle);
  }
  for (let i = 0; i < 30; i += 1) {
    put(i * 2.4, 8.6 + 7.4 * hash2(i, 1.9), 0.4 + 0.75 * hash2(i, 5.3) ** 2, i * 1.7);
  }
  return out;
}

export const TOWER_RUBBLE: readonly ForestProp[] = buildTowerRubble();

function buildFerns(): readonly ForestProp[] {
  const out: ForestProp[] = [];
  scatter(7.2, 118, 83, (x, z, roll) => {
    if (roll > 0.2) return;
    if (pathEdgeDistance(x, z) < 0.7 || clearingDistance(x, z) < -2 || nearestGiantGap(x, z) < 0.5) return;
    if (BOULDERS.some((b) => Math.hypot(b.x - x, b.z - z) < 1.7 * b.scale)) return;
    out.push({ x, z, yaw: roll * 21, scale: 1.05 + hash2(z, x) * 0.95 });
  });
  // 탑 앞마당은 무너진 돌 틈마다 고사리가 자란다.
  for (const stone of TOWER_RUBBLE) {
    const angle = stone.yaw * 3;
    const x = stone.x + Math.cos(angle) * (stone.scale + 0.5);
    const z = stone.z + Math.sin(angle) * (stone.scale + 0.5);
    if (hash2(x, z) < 0.62 && pathEdgeDistance(x, z) > 0.6) out.push({ x, z, yaw: angle, scale: 1 + hash2(z, x) * 0.6 });
  }
  return out;
}

export const FERNS: readonly ForestProp[] = buildFerns();

function buildBushes(): readonly ForestProp[] {
  const out: ForestProp[] = [];
  scatter(7.8, 122, 131, (x, z, roll) => {
    if (roll > 0.44) return;
    if (pathEdgeDistance(x, z) < 1.1 || clearingDistance(x, z) < 0.8 || nearestGiantGap(x, z) < 0.3) return;
    if (BOULDERS.some((b) => Math.hypot(b.x - x, b.z - z) < 1.8 * b.scale)) return;
    out.push({ x, z, yaw: roll * 25, scale: 1.1 + hash2(z, x) * 1.3 });
  });
  return out;
}

/** 거목 밑을 채우는 낮은 덤불. 지나다닐 수 있다. */
export const BUSHES: readonly ForestProp[] = buildBushes();

/** 돌문 뒤 옛길 양옆의 부러진 기둥. 높이는 scale, 길에서 6 떨어진다. */
export const AVENUE_COLUMNS: readonly ForestProp[] = [
  { x: 16.2, z: 44, yaw: 0.3, scale: 3.4 },
  { x: 1.6, z: 38, yaw: 1.2, scale: 1.7 },
  { x: -7.6, z: 18, yaw: 0.8, scale: 2.8 },
  { x: 4.6, z: -5, yaw: 2.2, scale: 4.1 },
  { x: -10.4, z: -13, yaw: 0.1, scale: 1.5 },
  { x: 6.6, z: -29, yaw: 1.7, scale: 3.1 },
  { x: -6.8, z: -31, yaw: 2.9, scale: 4.4 },
];
export const AVENUE_COLUMN_R = 0.72;

/** 비석터: 가운데를 바라보는 비석 다섯. 서쪽(들어오는 길)과 남동쪽(나가는 길)은 비운다. */
export const STELE_STONES: readonly ForestProp[] = [
  { x: 36.4, z: 21.4, scale: 2.5, yaw: 2.58 },
  { x: 42.6, z: 22.6, scale: 3.4, yaw: -2.96 },
  { x: 48.8, z: 17.4, scale: 2.9, yaw: -1.99 },
  { x: 34.6, z: 8.4, scale: 2.2, yaw: 0.85 },
  { x: 40.4, z: 5.4, scale: 2.7, yaw: 0.07 },
];

/** 기존 ruin-arch.glb를 쓰는 작은 아치. 빈터와 수호상으로 가는 갈림길에 세운다. */
export const SMALL_ARCHES: readonly ForestProp[] = [
  { x: -24.5, z: 2.96, yaw: 1.176, scale: 1.85 },
  { x: 44.7, z: -18, yaw: 0.224, scale: 1.85 },
];
/** ruin-arch.glb(폭 3.44)에서 기둥 중심까지의 거리. */
export const SMALL_ARCH_PILLAR_OFFSET = 1.4;

export const FALLEN_LOGS: readonly ForestProp[] = [
  { x: -57, z: 4, yaw: 0.7, scale: 1.7 },
  { x: 25, z: 62, yaw: 2.1, scale: 1.9 },
  { x: 27, z: -8, yaw: 1.1, scale: 1.6 },
  { x: -30, z: 88, yaw: 0.2, scale: 1.8 },
];

/** 길가 빛버섯. 밤 등불 자리이기도 하다. 길 양옆을 번갈아 약 14마다 둔다. */
function buildGlowMushrooms(): readonly ForestProp[] {
  const out: ForestProp[] = [
    { x: 43.8, z: 11.4, yaw: 0.4, scale: 1 },
    { x: -52.5, z: -12.5, yaw: 1.9, scale: 1.2 },
    { x: 45.5, z: -34.2, yaw: 2.6, scale: 1 },
  ];
  for (const path of FOREST_PATHS) {
    let travelled = 0;
    let next = 5;
    let side = 1;
    for (let i = 1; i < path.points.length; i += 1) {
      const a = path.points[i - 1]!;
      const b = path.points[i]!;
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      for (; next < travelled + length; next += 14) {
        const t = (next - travelled) / length;
        const offset = side * (path.width * 0.5 + 1.1);
        const x = a.x + (b.x - a.x) * t - ((b.z - a.z) / length) * offset;
        const z = a.z + (b.z - a.z) * t + ((b.x - a.x) / length) * offset;
        side = -side;
        if (pathEdgeDistance(x, z) < 0.6 || nearestGiantGap(x, z) < 0.2) continue;
        if (Math.hypot(x - GATE.x, z - GATE.z) < 8 && Math.abs(z - GATE.z) < 3) continue;
        if (out.some((m) => Math.hypot(m.x - x, m.z - z) < 7)) continue;
        if (TOWER_RUBBLE.some((t) => Math.hypot(t.x - x, t.z - z) < t.scale + 0.8)) continue;
        out.push({ x, z, yaw: next, scale: 0.9 + 0.5 * hash2(x, z) });
      }
      travelled += length;
    }
  }
  return out;
}

export const GLOW_MUSHROOMS: readonly ForestProp[] = buildGlowMushrooms();

/** 모두 걸어서 설 수 있는 자리다. */
export const FOREST_LANDMARKS: readonly RegionLandmark[] = [
  { id: "forest-gate", x: 6, z: 63 },
  { id: "forest-fallen-giant", x: -28, z: 64 },
  { id: "forest-glade", x: -46, z: -6 },
  { id: "forest-steles", x: 41, z: 14 },
  { id: "forest-guardian", x: 42, z: -30 },
  { id: "forest-tower", x: 0, z: -54 },
];
