import type { RegionCollider, RegionPoint } from "../../engine/regions/region-contract.js";

/**
 * 덩굴 그네 길의 자리. 돌문 서쪽 큰길가에서 쓰러진 거목 위를 지나 숲 서쪽 끝의 꼭대기 고목까지 이어진다.
 * 놀이와 숲 배치(`engine/regions/forest`)가 함께 읽으므로 three 없이 계산한다. 좌표는 지역 중심 기준이다.
 */

export interface SwingStation extends RegionPoint {
  /** 발판 윗면의 높이(월드 y). */
  readonly deckY: number;
  /** 발판을 받치는 거목의 키. 마지막 발판은 부러진 고목 위에 있어 0이다. */
  readonly treeHeight: number;
}

export const SWING_STATIONS: readonly SwingStation[] = [
  { x: -14, z: 47, deckY: 6.6, treeHeight: 30 },
  { x: -40, z: 45, deckY: 7.6, treeHeight: 32 },
  { x: -66, z: 48, deckY: 9.0, treeHeight: 34 },
  { x: -92, z: 43, deckY: 11.0, treeHeight: 36 },
  { x: -114, z: 33, deckY: 15.2, treeHeight: 0 },
];

/** 각 구간 덩굴 줄의 양 끝 높이. 앞 구간은 거목 줄기에, 마지막은 고목의 남은 가시 줄기에 걸린다. */
const LIANA_ENDS: readonly (readonly [number, number])[] = [[13.4, 14.0], [15.0, 15.6], [16.8, 17.6], [19.0, 22.2]];

/** 발판 중심에서 거목 줄기 중심까지(진행 방향의 오른쪽, 북쪽). */
export const SWING_TREE_OFFSET = 5.4;
export const SWING_DECK_R = 2.6;
/** 버섯 갓 꼭대기 높이(땅 기준). */
export const SWING_MUSHROOM_TOP = 2.3;

const stationS: number[] = [0];
for (let i = 1; i < SWING_STATIONS.length; i += 1) {
  const a = SWING_STATIONS[i - 1]!;
  const b = SWING_STATIONS[i]!;
  stationS.push(stationS[i - 1]! + Math.hypot(b.x - a.x, b.z - a.z));
}
/** 출발 발판에서 각 발판까지 코스를 따라 잰 거리. */
export const SWING_STATION_S: readonly number[] = stationS;

export interface SwingLinePoint {
  x: number;
  z: number;
  /** 진행 방향 단위 벡터. */
  dx: number;
  dz: number;
}

function legAt(s: number): number {
  let i = 0;
  while (i < stationS.length - 2 && s > stationS[i + 1]!) i += 1;
  return i;
}

/** 코스 거리 s의 지역 좌표와 진행 방향. 발판 앞뒤 3에서 방향을 부드럽게 돌린다. */
export function swingLineAt(s: number, out: SwingLinePoint = { x: 0, z: 0, dx: 1, dz: 0 }): SwingLinePoint {
  const i = legAt(s);
  const a = SWING_STATIONS[i]!;
  const b = SWING_STATIONS[i + 1]!;
  const s0 = stationS[i]!;
  const len = stationS[i + 1]! - s0;
  let dx = (b.x - a.x) / len;
  let dz = (b.z - a.z) / len;
  out.x = a.x + dx * (s - s0);
  out.z = a.z + dz * (s - s0);
  const nearNext = s0 + len - s < s - s0;
  const j = nearNext ? i + 1 : i - 1;
  const c = SWING_STATIONS[j];
  const d = SWING_STATIONS[j + 1];
  const gap = nearNext ? s0 + len - s : s - s0;
  if (c && d && gap < 3) {
    const l = Math.hypot(d.x - c.x, d.z - c.z);
    const w = 0.5 * (1 - gap / 3);
    dx += ((d.x - c.x) / l - dx) * w;
    dz += ((d.z - c.z) / l - dz) * w;
    const n = Math.hypot(dx, dz);
    dx /= n;
    dz /= n;
  }
  out.dx = dx;
  out.dz = dz;
  return out;
}

/** 덩굴을 매다는 줄의 높이. 가운데가 살짝 처진다. */
export function swingLianaY(s: number): number {
  const i = legAt(s);
  const [y0, y1] = LIANA_ENDS[i]!;
  const t = Math.max(0, Math.min(1, (s - stationS[i]!) / (stationS[i + 1]! - stationS[i]!)));
  return y0 + (y1 - y0) * t - 1.6 * t * (1 - t);
}

/** 거목 줄기 중심. 발판의 북쪽에 서서 코스와 남쪽 카메라를 가리지 않는다. */
export function swingTreeAt(index: number): SwingLinePoint {
  const p = swingLineAt(stationS[index]!);
  // 진행 방향 (dx, dz)의 오른쪽은 (-dz, dx)다. 서쪽으로 가므로 북쪽(-z)을 가리킨다.
  return { ...p, x: p.x - p.dz * SWING_TREE_OFFSET, z: p.z + p.dx * SWING_TREE_OFFSET };
}

/** 떨어지는 제독을 받아 주는 통통 버섯. 구간마다 둘씩 코스 바로 아래에 둔다. */
export const SWING_MUSHROOM_S: readonly number[] = stationS
  .slice(0, -1)
  .flatMap((s, i) => [0.31, 0.7].map((t) => s + (stationS[i + 1]! - s) * t));

/** 큰길에서 보이는 출발 자리와 제독을 첫 발판으로 튕겨 올리는 버섯. */
export const SWING_START: RegionPoint = { x: -3.4, z: 51.2 };
export const SWING_START_MUSHROOM: RegionPoint = { x: -7.6, z: 49.6 };

/**
 * 코스와 카메라가 지나는 띠. 카메라는 코스의 왼쪽(남쪽)에서 따라가므로 남쪽을 더 넓게 비운다.
 * 띠 안이면 음수, 밖이면 가장자리까지의 거리다.
 */
export function swingCorridorDistance(x: number, z: number): number {
  let best = Infinity;
  for (let i = 1; i < SWING_STATIONS.length; i += 1) {
    const a = SWING_STATIONS[i - 1]!;
    const b = SWING_STATIONS[i]!;
    const len = stationS[i]! - stationS[i - 1]!;
    const dx = (b.x - a.x) / len;
    const dz = (b.z - a.z) / len;
    const t = Math.max(-7, Math.min(len + 5, (x - a.x) * dx + (z - a.z) * dz));
    const px = x - a.x - dx * t;
    const pz = z - a.z - dz * t;
    const north = -px * dz + pz * dx;
    best = Math.min(best, Math.hypot(px, pz) - (north > 0 ? 8 : 15));
  }
  return best;
}

/** 통통 버섯 전부. 출발 자리 것이 마지막이다. */
export const SWING_MUSHROOMS: readonly (RegionPoint & { readonly yaw: number; readonly scale: number })[] = [
  ...SWING_MUSHROOM_S.map((s, i) => {
    const at = swingLineAt(s);
    return { x: at.x, z: at.z, yaw: i * 1.9, scale: 1 };
  }),
  { ...SWING_START_MUSHROOM, yaw: 0.6, scale: 0.8 },
];
export const SWING_SIGN = { x: SWING_START.x - 0.6, z: SWING_START.z + 2.4, yaw: 1.25 } as const;
/** 꼭대기 종이 걸린 부러진 고목. */
export const SWING_SNAG: SwingStation = SWING_STATIONS[SWING_STATIONS.length - 1]!;

/** 숲이 땅에서 막을 것들. 거목은 숲 배치가 따로 막는다. */
export const SWING_COLLIDERS: readonly RegionCollider[] = [
  ...SWING_MUSHROOMS.map((m) => ({ x: m.x, z: m.z, r: 0.75 * m.scale })),
  { x: SWING_SIGN.x, z: SWING_SIGN.z, r: 0.3 },
  { x: SWING_SNAG.x, z: SWING_SNAG.z, r: 3 },
];
