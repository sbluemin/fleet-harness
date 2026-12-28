import type {
  RegionCollider,
  RegionLandmark,
  RegionOccluder,
  RegionPath,
  RegionPoint,
} from "../region-contract.js";
import {
  BRIDGE_DECK_HALF,
  BRIDGE_END_Z,
  BRIDGE_POST_Z,
  GORGE_END_Z,
  GORGE_MOUTH_X,
  GORGE_TIP_S,
  PLATEAU_Y,
  RAMP_END_Z,
  STREAM,
  STREAM_Y,
  TIERS,
  TRAIL_OUTER,
  TRAIL_START_S,
  TRAIL_STOP_S,
  WALL_RUN,
  canyonBlocked,
  canyonHeight,
  canyonWaterLevel,
  gorgeCoordInto,
  gorgePoint,
  mesaCollapse,
  mesaRadius,
  rampCenterX,
  rampPoint,
  rampRise,
  rampWallT,
  trailHeight,
} from "./canyon-shape.js";

/** 협곡에 놓이는 물건의 자리. three 없이 읽는다. */

export interface CanyonButte extends RegionPoint {
  readonly r: number;
  readonly top: number;
  /** 위로 갈수록 좁아지는 정도. */
  readonly taper: number;
  readonly seed: number;
}

/** 첫 번째가 폭포를 품은 큰 바위다. */
export const BUTTES: readonly CanyonButte[] = [
  { x: -98, z: 10, r: 16, top: 41, taper: 0.28, seed: 1 },
  { x: -57, z: -60, r: 9, top: 37, taper: 0.34, seed: 2 },
  { x: 60, z: -57, r: 12.5, top: 31, taper: 0.2, seed: 3 },
  { x: 70, z: 61, r: 11, top: 43, taper: 0.38, seed: 4 },
  { x: -31, z: 80, r: 12, top: 34, taper: 0.24, seed: 5 },
];

/** 초원으로 흩어진 바위 섬. 지역 원(130) 안에 머문다. */
export const ISLANDS: readonly CanyonButte[] = [
  { x: 42, z: -103, r: 5.5, top: 14, taper: 0.4, seed: 11 },
  { x: -46, z: -103, r: 6, top: 17, taper: 0.42, seed: 12 },
  { x: -103, z: -52, r: 5, top: 12, taper: 0.4, seed: 13 },
  { x: 106, z: -44, r: 5.5, top: 15, taper: 0.4, seed: 14 },
  { x: 99, z: 66, r: 5, top: 13, taper: 0.45, seed: 15 },
  { x: 31, z: 112, r: 5.5, top: 13, taper: 0.4, seed: 16 },
  { x: -91, z: 74, r: 6, top: 16, taper: 0.42, seed: 17 },
];
/** 가까이에서만 그리는 작은 바위 섬. */
export const SMALL_ISLANDS: readonly CanyonButte[] = [
  // 입구 벽 앞에 층층이 선 바위.
  { x: -5, z: -97, r: 2.7, top: 8.5, taper: 0.34, seed: 51 },
  { x: -9, z: -99.5, r: 1.9, top: 4.6, taper: 0.3, seed: 52 },
  { x: -15, z: -98.5, r: 2.8, top: 10, taper: 0.38, seed: 53 },
  { x: -20.5, z: -101.5, r: 1.8, top: 4, taper: 0.3, seed: 54 },
  { x: 18.5, z: -96.5, r: 2.8, top: 9.5, taper: 0.36, seed: 55 },
  { x: 22.5, z: -99.5, r: 1.9, top: 5, taper: 0.3, seed: 56 },
  { x: 29, z: -101, r: 2.4, top: 6.5, taper: 0.34, seed: 57 },
  { x: 55, z: -101, r: 3, top: 6.5, taper: 0.4, seed: 21 },
  { x: -59, z: -98, r: 3.2, top: 8, taper: 0.4, seed: 22 },
  { x: -112, z: -40, r: 2.8, top: 6, taper: 0.4, seed: 23 },
  { x: 114, z: -30, r: 3, top: 6.5, taper: 0.4, seed: 24 },
  { x: 78, z: 90, r: 3.4, top: 8.5, taper: 0.4, seed: 25 },
  { x: 18, z: 115, r: 2.8, top: 6, taper: 0.4, seed: 26 },
  { x: -50, z: 105, r: 3.6, top: 9, taper: 0.4, seed: 27 },
  { x: -82, z: 87, r: 3, top: 6.5, taper: 0.4, seed: 28 },
];
/** 골짜기가 초원으로 열리는 어귀의 양쪽 기둥. */
export const MOUTH_PILLARS: readonly CanyonButte[] = [
  { ...gorgePoint(84, false, 1.6), r: 5, top: 25, taper: 0.36, seed: 31 },
  { ...gorgePoint(86, true, 1.8), r: 5.6, top: 21, taper: 0.34, seed: 32 },
];

/** 선반길 끝과 폭포 벽이 만나는 모서리를 덮는 바위기둥. */
export const FALLS_PILLAR: CanyonButte = {
  ...gorgePoint(TRAIL_STOP_S - 5, true, 2), r: 5, top: PLATEAU_Y + 2, taper: 0.3, seed: 6,
};

/** 남쪽 고원의 돌문. 두 다리 사이로 길이 지난다. */
export const ARCH = { ax: 17, az: 56, bx: 39, bz: 66, height: 15, foot: 3.1, crown: 1.9 } as const;

export function coordRandom(x: number, z: number, salt = 0): number {
  const v = Math.sin(x * 127.1 + z * 311.7 + salt * 74.7) * 43758.5453;
  return v - Math.floor(v);
}

export interface CanyonProp extends RegionPoint {
  readonly size: number;
  readonly turn: number;
}

/** 서쪽 벼랑의 활공대. `yaw`는 도약판이 향하는 방위, `r`은 네 다리를 품는 반지름이다. */
export const GLIDE_TOWER = { x: -56, z: -18, yaw: 1.13, r: 3.5 } as const;
/** 활공 과녁이 놓인 고원의 빈터. 바위와 풀이 나지 않는다. */
export const GLIDE_LANDING = { x: 13, z: -52, r: 8 } as const;

const PATH_MARGIN = 4.2;

const rampPath: RegionPoint[] = [];
for (let z = -126; z <= -26; z += 5) rampPath.push({ x: rampCenterX(z), z });
rampPath.push({ x: 0, z: -BRIDGE_END_Z + 0.4 });

const trailPath: RegionPoint[] = [{ x: 0, z: BRIDGE_END_Z - 0.4 }, { x: -3, z: 20.5 }];
for (let s = TRAIL_START_S + 4; s >= -66; s -= 5) trailPath.push(gorgePoint(s, true, 5.4));
// 마지막 몇 걸음은 물가로 꺾어 폭포를 마주 보고 멈춘다.
trailPath.push(gorgePoint(-68, true, 3.4), gorgePoint(-70, true, 1.4));

/** 마른 흙길. 초원 길의 회백색 대신 붉은 땅에 어울리는 색. */
const PATH_COLOR = 0xd08a58;

export const PATHS: readonly RegionPath[] = [
  { points: rampPath, width: 1.5, color: PATH_COLOR },
  { points: trailPath, width: 1.25, color: PATH_COLOR },
  { points: [{ x: -3, z: 20.5 }, { x: 9, z: 33 }, { x: 20, z: 49 }, { x: 28, z: 61 }, { x: 34, z: 74 }], width: 1.25, color: PATH_COLOR },
  { points: [{ x: 0, z: -26 }, { x: -14, z: -27 }, { x: -30, z: -21 }, { x: -42, z: -17 }], width: 1.2, color: PATH_COLOR },
];

/** 길가 볼거리. 걸어서 15~20초마다 하나씩 나오도록 직접 놓는다. */
const spot = (x: number, z: number, size: number, turn = 0): CanyonProp => ({ x, z, size, turn });

/** 돌을 쌓아 새긴 이정표. */
export const MARKERS: readonly CanyonProp[] = [
  spot(-1.6, -112, 1.15, 0.3), spot(12.6, -108, 1.15, -0.2),
  spot(5.2, -25.5, 1, 0.5), spot(-19, -31, 0.9, 1.1),
  spot(3.8, 21.5, 1, 2.4), spot(17, 40, 0.95, 0.8), spot(37.5, 69, 1, 1.9),
];
/** 무너진 돌기둥 고리: 북쪽 갈림길과 돌문 너머. */
export const PILLARS: readonly CanyonProp[] = [
  spot(17, -33, 1.5), spot(22.5, -36, 0.7), spot(25, -30.5, 1.15), spot(20.5, -26.5, 0.45), spot(15.5, -27.5, 0.9),
  spot(42, 78, 1.2), spot(27.5, 79.5, 0.6), spot(45.5, 73, 0.8),
];
export const DEAD_TREES: readonly CanyonProp[] = [
  spot(-9.5, -34, 1.1, 0.4), spot(-35, -28, 1.25, 2.2), spot(10, 24.5, 1.15, 1.2),
  spot(14, 47, 1.3, 3.4), spot(-18, 40, 1.2, 5), spot(40, -30, 1.35, 0.9), spot(-52, -34, 1.2, 4.1), spot(52, 44, 1.3, 2.7),
];
const ROCK_GROUPS: readonly RegionPoint[] = [
  { x: -23, z: -36 }, { x: 9, z: -34.5 }, { x: -44, z: -24 }, { x: 5, z: 40 }, { x: 26, z: 44 }, { x: 44, z: 63 }, { x: -12, z: 32 }, { x: 34, z: -44 },
];
const GROUP_ROCKS: readonly CanyonProp[] = ROCK_GROUPS.flatMap((g, i) =>
  ([[0, 0, 1.75], [2.1, 0.9, 1], [-1, 1.9, 0.72], [0.8, -1.9, 0.55]] as const).map(([dx, dz, size]) => {
    const a = i * 1.7;
    return spot(g.x + dx * Math.cos(a) - dz * Math.sin(a), g.z + dx * Math.sin(a) + dz * Math.cos(a), size, i + dx);
  }));
const LANDMARK_PROPS = [...MARKERS, ...PILLARS, ...DEAD_TREES, ...GROUP_ROCKS];

function distanceToPaths(x: number, z: number): number {
  let best = Infinity;
  for (const path of PATHS) {
    for (let i = 1; i < path.points.length; i += 1) {
      const a = path.points[i - 1]!;
      const b = path.points[i]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      best = Math.min(best, Math.hypot(x - a.x - dx * t, z - a.z - dz * t));
    }
  }
  return best;
}

/** 고원 위 평지이고 길·바위기둥과 떨어진 자리만 고른다. */
function plateauSpots(step: number, keep: number, salt: number, margin = PATH_MARGIN): CanyonProp[] {
  const out: CanyonProp[] = [];
  for (let gx = -84; gx <= 84; gx += step) {
    for (let gz = -84; gz <= 84; gz += step) {
      if (coordRandom(gx, gz, salt) > keep) continue;
      const x = gx + (coordRandom(gx, gz, salt + 1) - 0.5) * step;
      const z = gz + (coordRandom(gx, gz, salt + 2) - 0.5) * step;
      if (Math.hypot(x, z) > mesaRadius(Math.atan2(z, x)) - 5) continue;
      let flat = true;
      for (const [ox, oz] of [[0, 0], [3.5, 0], [-3.5, 0], [0, 3.5], [0, -3.5]] as const) {
        if (Math.abs(canyonHeight(x + ox, z + oz, 0.56) - PLATEAU_Y) > 0.6) flat = false;
      }
      if (!flat || distanceToPaths(x, z) < margin) continue;
      if (BUTTES.some((b) => Math.hypot(x - b.x, z - b.z) < b.r + 2.5)) continue;
      if (LANDMARK_PROPS.some((p) => Math.hypot(x - p.x, z - p.z) < 3)) continue;
      if (Math.hypot(x - ARCH.ax, z - ARCH.az) < 6 || Math.hypot(x - ARCH.bx, z - ARCH.bz) < 6) continue;
      if (Math.hypot(x - GLIDE_TOWER.x, z - GLIDE_TOWER.z) < 7 || Math.hypot(x - GLIDE_LANDING.x, z - GLIDE_LANDING.z) < GLIDE_LANDING.r + 2) continue;
      out.push({ x, z, size: 0.75 + coordRandom(x, z, 3) * 0.6, turn: coordRandom(x, z, 4) * Math.PI * 2 });
    }
  }
  return out;
}

export const CACTI = plateauSpots(13, 0.34, 11);
export const BOULDERS: readonly CanyonProp[] = [
  ...plateauSpots(15, 0.3, 23).filter((b) => CACTI.every((c) => Math.hypot(b.x - c.x, b.z - c.z) > 3.4)),
  ...GROUP_ROCKS,
];
export const BUSHES = plateauSpots(7, 0.36, 37)
  .filter((b) => [...CACTI, ...BOULDERS].every((c) => Math.hypot(b.x - c.x, b.z - c.z) > 2.4));

/** 절벽 밖 붉은 흙에 흩어 놓는 자리. 길과 바위, 물을 피한다. */
function lowlandSpots(step: number, keep: number, salt: number, margin: number): CanyonProp[] {
  const out: CanyonProp[] = [];
  const rocks = [...ISLANDS, ...SMALL_ISLANDS, ...MOUTH_PILLARS];
  for (let gx = -126; gx <= 126; gx += step) {
    for (let gz = -126; gz <= 126; gz += step) {
      if (coordRandom(gx, gz, salt) > keep) continue;
      const x = gx + (coordRandom(gx, gz, salt + 1) - 0.5) * step;
      const z = gz + (coordRandom(gx, gz, salt + 2) - 0.5) * step;
      const edge = Math.hypot(x, z) - mesaRadius(Math.atan2(z, x));
      const onRamp = z < RAMP_END_Z - 12 && rampWallT(x, z) < -2.6;
      if (Math.hypot(x, z) > 120 || (!onRamp && (edge < WALL_RUN + 3 || edge > 13))) continue;
      if (canyonWaterLevel(x, z) !== null || canyonBlocked(x, z) || distanceToPaths(x, z) < margin) continue;
      if (rocks.some((b) => Math.hypot(x - b.x, z - b.z) < b.r * 1.2 + 0.8)) continue;
      out.push({ x, z, size: 0.75 + coordRandom(x, z, 3) * 0.6, turn: coordRandom(x, z, 4) * Math.PI * 2 });
    }
  }
  return out;
}

const clearOf = (spots: readonly CanyonProp[], others: readonly CanyonProp[], gap: number): CanyonProp[] =>
  spots.filter((b) => others.every((c) => Math.hypot(b.x - c.x, b.z - c.z) > gap));

/** 빈 모래를 채우는 낮은 것들. 발에 걸리지 않는 높이라 충돌체가 없다. */
export const OUTCROPS: readonly CanyonProp[] = clearOf(
  [...plateauSpots(10, 0.4, 131, 3.4), ...lowlandSpots(12, 0.4, 137, 3.4)], [...CACTI, ...BOULDERS], 2.6,
).map((p) => ({ ...p, size: 0.8 + coordRandom(p.x, p.z, 12) ** 2 * 1.5 }));
export const GRAVEL: readonly CanyonProp[] = clearOf([...plateauSpots(5.2, 0.42, 141, 2.3), ...lowlandSpots(6.5, 0.45, 147, 2.3)], CACTI, 1);
/** 마른 풀은 몇 포기씩 모여 난다. */
export const GRASSES: readonly CanyonProp[] = clearOf([...plateauSpots(4.2, 0.55, 151, 2.4), ...lowlandSpots(5, 0.5, 157, 2.4)], BOULDERS, 1.5)
  .flatMap((p) => Array.from({ length: 1 + Math.floor(coordRandom(p.x, p.z, 13) * 4) }, (_, i) => ({
    x: p.x + (i ? Math.cos(p.turn + i * 2.2) * (0.35 + 0.18 * i) : 0),
    z: p.z + (i ? Math.sin(p.turn + i * 2.2) * (0.35 + 0.18 * i) : 0),
    size: p.size * (i ? 0.72 : 1),
    turn: p.turn + i * 1.7,
  })));
export const LOWLAND_BUSHES: readonly CanyonProp[] = lowlandSpots(8, 0.42, 163, 3.2);

/** 바깥 절벽과 입구 벽에서 반쯤 튀어나온 바위기둥. 벽 앞 막힌 띠 안에 머문다. */
export const BUTTRESSES: readonly CanyonButte[] = (() => {
  const out: CanyonButte[] = [];
  const push = (p: RegionPoint, k: number, r: number): void => {
    out.push({ x: p.x, z: p.z, r: r + coordRandom(k, 3, 71) * 0.9, top: 5 + coordRandom(k, 4, 72) * 10, taper: 0.3, seed: 40 + k });
  };
  let k = 0;
  for (let a = -Math.PI; a < Math.PI; k += 1) {
    const near = Math.abs(a + Math.PI / 2) < 0.75;
    a += (near ? 0.055 : 0.1) + coordRandom(k, 5, 73) * (near ? 0.05 : 0.12);
    const r = mesaRadius(a) + 1.6;
    const p = { x: Math.cos(a) * r, z: Math.sin(a) * r };
    if (mesaCollapse(a) > 0.05 || (p.z < 0 && Math.abs(p.x - rampCenterX(p.z)) < 10.5)) continue;
    if (gorgeCoordInto(p.x, p.z, { t: 0, s: 0, south: false }).t < 5) continue;
    push(p, k, 3.7);
  }
  for (const side of [1, -1] as const) {
    for (let z = -86; z < -52; k += 1) {
      push(rampPoint(z, side, 2.2), k, 3);
      z += 4.5 + coordRandom(k, 6, 74) * 5;
    }
  }
  return out;
})();

/** 절벽 발치에 떨어져 쌓인 바위. */
export const TALUS_ROCKS: readonly CanyonProp[] = (() => {
  const out: CanyonProp[] = [];
  for (let a = -Math.PI, k = 0; a < Math.PI; k += 1) {
    a += Math.abs(a + Math.PI / 2) < 0.6 ? 0.045 : 0.11;
    if (coordRandom(k, 1, 91) > 0.68 || mesaCollapse(a) > 0.2) continue;
    const r = mesaRadius(a) + WALL_RUN + 0.7 + coordRandom(k, 2, 92) * 1.2;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (z < 0 && Math.abs(x - rampCenterX(z)) < 11) continue;
    if (gorgeCoordInto(x, z, { t: 0, s: 0, south: false }).t < 5) continue;
    if (TIERS.some((t) => Math.hypot(x - t.x, z - t.z) < t.r * 1.2 + WALL_RUN)) continue;
    out.push({ x, z, size: 0.55 + coordRandom(k, 3, 93) ** 2 * 1.35, turn: coordRandom(k, 4, 94) * 6.28 });
  }
  return out;
})();

/** 무너진 비탈에 널린 바위. 비탈 전체가 막혀 있어 충돌체가 없다. */
export const DEBRIS: readonly CanyonProp[] = (() => {
  const out: CanyonProp[] = [];
  for (let a = -Math.PI, k = 0; a < Math.PI; a += 0.022, k += 1) {
    if (mesaCollapse(a) < 0.35) continue;
    for (let j = 0; j < 3; j += 1) {
      if (coordRandom(k, j, 81) > 0.6) continue;
      const down = coordRandom(k, j, 82) ** 0.6;
      const r = mesaRadius(a) - 10 + down * 12.5;
      out.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, size: 0.45 + coordRandom(k, j, 83) ** 2 * 1.9 * (0.5 + down), turn: coordRandom(k, j, 84) * 6.28 });
    }
  }
  return out;
})();

/** 물속과 절벽 밑에 깔리는 바위. 걷는 곳 밖이라 충돌체가 없다. */
export const WATER_ROCKS: readonly CanyonProp[] = (() => {
  const out: CanyonProp[] = [];
  for (let s = -96; s <= GORGE_MOUTH_X - 12; s += 6.5) {
    for (const south of [false, true]) {
      if (south && s < -52) continue;
      if (coordRandom(s, south ? 1 : 0, 5) > 0.62) continue;
      const along = s + (coordRandom(s, south ? 5 : 4, 6) - 0.5) * 5;
      const p = gorgePoint(along, south, -1.4 - coordRandom(s, south ? 3 : 2, 6) ** 2 * 4.5);
      out.push({ ...p, size: 0.6 + coordRandom(p.x, p.z, 7) ** 2 * 1.8, turn: coordRandom(p.x, p.z, 8) * 6.28 });
    }
  }
  return out;
})();

export interface CanyonFall {
  readonly lip: RegionPoint;
  readonly foot: RegionPoint;
  readonly lipY: number;
  readonly half: number;
}

const streamEnd = STREAM.at(-1)!;
/** 서쪽 큰 바위의 폭포, 남쪽 시내가 떨어지는 폭포. */
export const FALLS: readonly [CanyonFall, CanyonFall] = [
  { lip: { x: -86, z: GORGE_END_Z }, foot: { x: -75.5, z: GORGE_END_Z }, lipY: 22.5, half: 5.6 },
  { lip: { x: streamEnd.x + 0.8, z: streamEnd.z + 2.9 }, foot: { x: streamEnd.x - 1.2, z: streamEnd.z - 5 }, lipY: STREAM_Y, half: 2.3 },
];

/** 폭포 물줄기 양옆 발치의 바위. 모두 물 위라 걷는 길과 닿지 않는다. */
export const FALL_ROCKS: readonly (CanyonProp & { readonly y: number })[] = FALLS.flatMap(({ lip, foot, half }, f) => {
  const reach = Math.hypot(foot.x - lip.x, foot.z - lip.z);
  const ux = (foot.x - lip.x) / reach;
  const uz = (foot.z - lip.z) / reach;
  const big = f === 0 ? 1 : 0.55;
  return [-1, 1].flatMap((side) =>
    ([[reach - 0.6, 1.1, 1.7, 0.1], [reach + 1.6, 0.1, 1.15, 0], [reach + 2.6, 1.9, 0.8, 0]] as const)
      .map(([out, wide, size, y], i) => {
        const across = side * (half * 1.12 + wide * big);
        return { x: lip.x + ux * out - uz * across, z: lip.z + uz * out + ux * across, y, size: size * big, turn: i * 1.9 + side };
      }));
});

export interface CanyonLamp extends RegionPoint {
  readonly y: number;
}

const lampAt = (x: number, z: number): CanyonLamp => ({ x, z, y: canyonHeight(x, z, 0.56) });
const postX = BRIDGE_DECK_HALF + 0.15;

/** 등불 기둥. 다리 기둥 네 개에도 등이 달린다. */
export const LAMP_POSTS: readonly CanyonLamp[] = [
  ...[-108, -88, -68, -48].map((z, i) => {
    const p = rampPoint(z, i % 2 === 0 ? 1 : -1, -2.6);
    return lampAt(p.x, p.z);
  }),
  lampAt(-42, -14.6),
  lampAt(11.5, 31.5),
  lampAt(34.5, 77),
  ...[-26, -44, -62].map((s) => {
    const p = gorgePoint(s, true, s < -60 ? 6.8 : 7.1);
    return lampAt(p.x, p.z);
  }),
];

export const BRIDGE_POSTS: readonly RegionPoint[] = [
  { x: -postX, z: -BRIDGE_POST_Z },
  { x: postX, z: -BRIDGE_POST_Z },
  { x: -postX, z: BRIDGE_POST_Z },
  { x: postX, z: BRIDGE_POST_Z },
];

export const COLLIDERS: readonly RegionCollider[] = [
  ...[...BUTTES, ...ISLANDS, ...SMALL_ISLANDS, ...MOUTH_PILLARS].map((b) => ({ x: b.x, z: b.z, r: b.r + 0.9 })),
  { x: GLIDE_TOWER.x, z: GLIDE_TOWER.z, r: GLIDE_TOWER.r },
  { x: ARCH.ax, z: ARCH.az, r: ARCH.foot + 0.3 },
  { x: ARCH.bx, z: ARCH.bz, r: ARCH.foot + 0.3 },
  ...CACTI.map((c) => ({ x: c.x, z: c.z, r: 0.42 * c.size })),
  ...[...BOULDERS, ...TALUS_ROCKS].map((b) => ({ x: b.x, z: b.z, r: 1.15 * b.size })),
  ...LAMP_POSTS.map((l) => ({ x: l.x, z: l.z, r: 0.16 })),
  ...MARKERS.map((m) => ({ x: m.x, z: m.z, r: 0.6 * m.size })),
  ...PILLARS.map((p) => ({ x: p.x, z: p.z, r: 0.72 })),
  ...DEAD_TREES.map((t) => ({ x: t.x, z: t.z, r: 0.36 * t.size })),
];

/** 카메라가 절벽 속으로 들어가지 않게 벽 안쪽에 세우는 원기둥. 바닥 높이는 고원이라 아래로 늘인다. */
function wallOccluder(p: RegionPoint, foot: number, radius = 4): RegionOccluder {
  return { ...p, radius, height: 0.2, minY: foot - PLATEAU_Y, kind: "wall" };
}

export const OCCLUDERS: readonly RegionOccluder[] = (() => {
  const out: RegionOccluder[] = [];
  // 바위 면이 튀어나온 자리(t ≈ -0.4)까지 닿게 한다.
  const inset = WALL_RUN + 0.6;
  for (let z = -95; z < RAMP_END_Z - 8; z += 3) {
    for (const side of [1, -1] as const) out.push(wallOccluder(rampPoint(z, side, inset), PLATEAU_Y * rampRise(z), 4.9));
  }
  for (let s = TRAIL_START_S - 8; s > TRAIL_STOP_S; s -= 3) {
    out.push(wallOccluder(gorgePoint(s, true, TRAIL_OUTER + inset), trailHeight(s)));
  }
  for (let s = 66; s < GORGE_TIP_S; s += 6) out.push(wallOccluder(gorgePoint(-s, false, inset), 0));
  for (let a = -Math.PI; a < Math.PI; a += 0.05) {
    const r = mesaRadius(a) - 1;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (z < 0 && Math.abs(x - rampCenterX(z)) < 14) continue;
    if (mesaCollapse(a) > 0.3 || gorgeCoordInto(x, z, { t: 0, s: 0, south: false }).t < 5) continue;
    out.push(wallOccluder({ x, z }, 1));
  }
  // 자리가 벽 한가운데라 땅 높이를 위아래로 넉넉히 덮는다.
  out.push({ x: FALLS_PILLAR.x, z: FALLS_PILLAR.z, radius: FALLS_PILLAR.r, height: 24, minY: -20, kind: "wall" });
  for (const t of TIERS) out.push({ x: t.x, z: t.z, radius: t.r * 0.95, height: 0.2, minY: -t.top, kind: "wall" });
  for (const b of [...BUTTES, ...ISLANDS, ...SMALL_ISLANDS, ...MOUTH_PILLARS]) {
    out.push({ x: b.x, z: b.z, radius: b.r * 0.9, height: b.top - 1, kind: "wall" });
  }
  return out;
})();

export const LANDMARKS: readonly RegionLandmark[] = [
  { id: "bridge", x: 0, z: -19 },
  // 기본 카메라에서 폭포 전체와 발밑이 함께 보이는 선반길 머리. 내리막에 서면 길 마루가 발을 가린다.
  { id: "falls", ...gorgePoint(-14, true, 5) },
  { id: "arch", x: 28, z: 61 },
];
