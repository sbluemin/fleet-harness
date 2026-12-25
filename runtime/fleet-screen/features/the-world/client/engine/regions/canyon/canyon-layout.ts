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
  GORGE_TIP_S,
  PLATEAU_Y,
  RAMP_END_Z,
  TRAIL_OUTER,
  TRAIL_START_S,
  TRAIL_STOP_S,
  WALL_RUN,
  canyonHeight,
  gorgePoint,
  mesaRadius,
  rampCenterX,
  rampPoint,
  rampRise,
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

/** 선반길 끝과 폭포 벽이 만나는 모서리를 덮는 바위기둥. */
export const FALLS_PILLAR: CanyonButte = {
  ...gorgePoint(TRAIL_STOP_S - 3.5, true, 1.5), r: 5, top: PLATEAU_Y + 3.5, taper: 0.3, seed: 6,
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

const PATH_MARGIN = 4.2;

const rampPath: RegionPoint[] = [];
for (let z = -126; z <= -26; z += 5) rampPath.push({ x: rampCenterX(z), z });
rampPath.push({ x: 0, z: -BRIDGE_END_Z + 0.4 });

const trailPath: RegionPoint[] = [{ x: 0, z: BRIDGE_END_Z - 0.4 }, { x: -3, z: 20.5 }];
for (let s = TRAIL_START_S + 4; s >= -78; s -= 5) trailPath.push(gorgePoint(s, true, 5.4));

export const PATHS: readonly RegionPath[] = [
  { points: rampPath, width: 1.5 },
  { points: trailPath, width: 1.25 },
  { points: [{ x: -3, z: 20.5 }, { x: 9, z: 33 }, { x: 20, z: 49 }, { x: 28, z: 61 }, { x: 34, z: 74 }], width: 1.25 },
  { points: [{ x: 0, z: -26 }, { x: -14, z: -27 }, { x: -30, z: -21 }, { x: -42, z: -17 }], width: 1.2 },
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
function plateauSpots(step: number, keep: number, salt: number): CanyonProp[] {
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
      if (!flat || distanceToPaths(x, z) < PATH_MARGIN) continue;
      if (BUTTES.some((b) => Math.hypot(x - b.x, z - b.z) < b.r + 2.5)) continue;
      if (LANDMARK_PROPS.some((p) => Math.hypot(x - p.x, z - p.z) < 3)) continue;
      if (Math.hypot(x - ARCH.ax, z - ARCH.az) < 6 || Math.hypot(x - ARCH.bx, z - ARCH.bz) < 6) continue;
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

/** 물속과 절벽 밑에 깔리는 바위. 걷는 곳 밖이라 충돌체가 없다. */
export const WATER_ROCKS: readonly CanyonProp[] = (() => {
  const out: CanyonProp[] = [];
  for (let s = -96; s <= 96; s += 6.5) {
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
    const p = gorgePoint(s, true, s < -60 ? 7.6 : 7.7);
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
  ...BUTTES.map((b) => ({ x: b.x, z: b.z, r: b.r + 0.9 })),
  { x: ARCH.ax, z: ARCH.az, r: ARCH.foot + 0.3 },
  { x: ARCH.bx, z: ARCH.bz, r: ARCH.foot + 0.3 },
  ...CACTI.map((c) => ({ x: c.x, z: c.z, r: 0.42 * c.size })),
  ...BOULDERS.map((b) => ({ x: b.x, z: b.z, r: 1.15 * b.size })),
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
    out.push(wallOccluder({ x, z }, 1));
  }
  // 자리가 벽 한가운데라 땅 높이를 위아래로 넉넉히 덮는다.
  out.push({ x: FALLS_PILLAR.x, z: FALLS_PILLAR.z, radius: FALLS_PILLAR.r, height: 24, minY: -20, kind: "wall" });
  for (const b of BUTTES) out.push({ x: b.x, z: b.z, radius: b.r * 0.9, height: b.top - 1, kind: "wall" });
  return out;
})();

export const LANDMARKS: readonly RegionLandmark[] = [
  { id: "bridge", x: 0, z: -19 },
  { id: "falls", ...gorgePoint(-76, true, 3) },
  { id: "arch", x: 28, z: 61 },
];
