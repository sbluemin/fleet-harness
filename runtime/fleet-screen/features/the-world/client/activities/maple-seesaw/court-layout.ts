import type { RegionCollider, RegionOccluder, RegionPoint } from "../../engine/regions/region-contract.js";

// 단풍 숲의 땅·충돌·길이 읽는 놀이마당 자리. 숲의 배치 파일과 서로 불러 쓰지 않도록 여기서 끝낸다.

/** 널 놀이마당의 가운데(숲의 u, v 축). 전망대 아래 나무가 없는 빈터라 높이 솟아도 가지에 닿지 않는다. */
const U = -16, V = 23;

function hill(u: number, v: number): RegionPoint {
  return { x: (u - v) * Math.SQRT1_2, z: (u + v) * Math.SQRT1_2 };
}

export const COURT = { ...hill(U, V), y: 19.1, r: 7.35 };
/** 마당의 +x가 숲의 u, +z가 v를 향하게 하는 회전. */
export const COURT_YAW = -Math.PI / 4;

/** 놀이마당의 널 방향(x)과 관람석 방향(z)을 지역 좌표로 옮긴다. */
export function courtPoint(x: number, z: number): RegionPoint {
  return hill(U + x, V + z);
}

export const courtDistance = (x: number, z: number): number => Math.hypot(x - COURT.x, z - COURT.z);

/** 산책로에서 갈라져 마당으로 드는 길. */
export const COURT_PATH = [hill(1.8, 17), hill(-2.5, 20), hill(-5.6, 21.8), hill(-7.4, 22.4)];

/** 마당 둘레 땅을 바닥 높이로 고르게 잇는다. */
export function levelCourt(x: number, z: number, natural: number): number {
  const t = Math.max(0, Math.min(1, (13 - courtDistance(x, z)) / 5));
  return natural + (COURT.y - natural) * t * t * (3 - 2 * t);
}

export const COURT_COLLIDERS: readonly RegionCollider[] = [
  { ...courtPoint(0, -5.6), r: 1.2 },
  { ...courtPoint(-3.55, -5.05), r: 0.9 },
  ...[2.75, 3.55, 4.35].map((x) => ({ ...courtPoint(x, -5), r: 0.42 })),
  ...[-1, 1].flatMap((s) => [
    { ...courtPoint(s * 6, -4.35), r: 0.5 },
    { ...courtPoint(s * 6, 3.6), r: 0.4 },
  ]),
  ...[-3.3, -2.5, -1.7, -0.85, 0, 0.85, 1.7, 2.5, 3.3].map((x) => ({ ...courtPoint(x, 0), r: 0.5 })),
];

export const COURT_OCCLUDERS: readonly RegionOccluder[] = [
  { ...courtPoint(0, -5.6), radius: 1.1, height: 3.1, kind: "prop" },
];
