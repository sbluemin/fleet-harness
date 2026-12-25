/**
 * 붉은 협곡의 땅 모양. three 없이 계산되는 순수 함수만 둔다.
 *
 * 좌표는 지역 중심 기준, y는 월드 절대 높이. 골짜기는 동서로 뻗고 다리는 x = 0에서 남북으로 건넌다.
 * 벽은 "벽 좌표" t로 다룬다: t <= 0은 낮은 쪽, t >= WALL_RUN은 높은 쪽, 그 사이에서만 높이가 바뀐다.
 */

export const PLATEAU_Y = 18;
export const GORGE_WATER_Y = 0.3;
export const GORGE_BED_Y = -1.2;
export const BEACH_Y = 1.1;
/** 벽 하나가 차지하는 가로 폭. */
export const WALL_RUN = 3;
/** 바위 면이 튀어나온 만큼 벽 앞에서 미리 막는 폭. */
export const WALL_FRONT = 2.4;

export const GORGE_END_X = Math.PI / 0.05;
export const GORGE_END_Z = 10;
const GORGE_HALF = 11;
const POOL_HALF = 16;

export const BRIDGE_DECK_HALF = 2.1;
export const BRIDGE_WALK_HALF = 1.6;
const BRIDGE_SAG = 1.8;
/** 상판이 땅 위에 얹히는 길이. 벽 꼭대기의 둥근 어깨를 넘어선 뒤 끝난다. */
const BRIDGE_LANDING = 2.6;

export const TRAIL_INNER = 3;
export const TRAIL_OUTER = 10;
const TRAIL_TOP_S = -14;
const TRAIL_LOW_S = -60;
const TRAIL_END_S = -84;
const BEACH_INNER = -3;

export const RAMP_HALF = 5.5;
export const RAMP_START_Z = -101;
export const RAMP_END_Z = -33;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export function smooth(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

export function gorgeCenterZ(x: number): number {
  return 5 * (1 - Math.cos(x * 0.05));
}

function gorgeCenterSlope(x: number): number {
  return 0.25 * Math.sin(x * 0.05);
}

/** 바닥 반폭. 서쪽 끝은 폭포 웅덩이라 넓고, 다리 아래는 양 끝 높이가 어긋나지 않게 고르다. */
export function gorgeHalfWidth(x: number): number {
  const ripple = Math.sin(x * 0.31) * 0.8 * smooth(6, 16, Math.abs(x)) * smooth(GORGE_END_X, 50, Math.abs(x));
  return mix(GORGE_HALF, POOL_HALF, smooth(-32, -56, x)) + ripple;
}

export interface GorgeCoord {
  /** 바닥 가장자리에서 바깥으로 잰 거리. */
  t: number;
  /** 골짜기를 따라 잰 자리. 서쪽 끝을 돌면 x보다 더 작아진다. */
  s: number;
  south: boolean;
}

export function gorgeCoordInto(x: number, z: number, out: GorgeCoord): GorgeCoord {
  if (x > -GORGE_END_X && x < GORGE_END_X) {
    const slope = gorgeCenterSlope(x);
    const dz = z - gorgeCenterZ(x);
    out.t = Math.abs(dz) / Math.sqrt(1 + slope * slope) - gorgeHalfWidth(x);
    out.s = x;
    out.south = dz > 0;
    return out;
  }
  const west = x < 0;
  const dx = Math.abs(x) - GORGE_END_X;
  const dz = z - GORGE_END_Z;
  out.t = Math.hypot(dx, dz) - (west ? POOL_HALF : GORGE_HALF);
  out.south = dz > 0;
  const around = Math.atan2(dx, Math.abs(dz)) * 24;
  out.s = west ? -GORGE_END_X - around : GORGE_END_X + around;
  return out;
}

/** 남쪽 벽을 따라 웅덩이 가로 내려가는 선반길 높이. */
export function trailHeight(s: number): number {
  const u = clamp01((TRAIL_TOP_S - s) / (TRAIL_TOP_S - TRAIL_LOW_S));
  // 양 끝만 부드럽게 눕힌 직선. 가운데 경사는 직선의 1 / 0.9배다.
  const e = 0.1;
  const v = u < e ? (u * u) / (2 * e) : u > 1 - e ? 1 - e - ((1 - u) * (1 - u)) / (2 * e) : u - e / 2;
  return mix(PLATEAU_Y, BEACH_Y, v / (1 - e));
}

/** 선반길이 있는 정도. 물가 끝에서 폭포 옆 벽으로 막힌다. */
function trailWeight(c: GorgeCoord): number {
  return c.south && c.s < TRAIL_TOP_S ? smooth(TRAIL_END_S - WALL_RUN, TRAIL_END_S, c.s) : 0;
}

export function trailInner(s: number): number {
  return mix(TRAIL_INNER, BEACH_INNER + WALL_RUN, smooth(-56, -64, s));
}

export function rampCenterX(z: number): number {
  const u = clamp01((z + 126) / 100);
  return 9 * Math.sin(u * Math.PI * 2) * smooth(0, 0.12, u) * smooth(1, 0.88, u);
}

function rampCenterSlope(z: number): number {
  return (rampCenterX(z + 0.1) - rampCenterX(z - 0.1)) / 0.2;
}

/** 0 = 초원 높이, 1 = 고원 높이. */
export function rampRise(z: number): number {
  return smooth(RAMP_START_Z, RAMP_END_Z, z);
}

/** 오르막 길 옆벽의 벽 좌표. */
export function rampWallT(x: number, z: number): number {
  const slope = rampCenterSlope(z);
  return Math.abs(x - rampCenterX(z)) / Math.sqrt(1 + slope * slope) - RAMP_HALF;
}

/** 고원 바깥 절벽의 위쪽 가장자리 반지름. */
export function mesaRadius(theta: number): number {
  return 91 + Math.sin(theta * 3 + 0.6) * 3 + Math.sin(theta * 7 + 2.1) * 2 + Math.sin(theta * 12) * 0.8;
}

const TALUS_Y = 2.2;

function outerHeight(x: number, z: number, baseY: number): number {
  const r = Math.hypot(x, z);
  const t = mesaRadius(Math.atan2(z, x)) + WALL_RUN - r;
  const foot = baseY + TALUS_Y * smooth(-14, 0, t);
  if (t <= 0) return foot;
  const top = PLATEAU_Y + Math.sin(x * 0.09 + 1.2) * Math.cos(z * 0.08) * 0.35;
  return mix(foot, top, smooth(0, WALL_RUN, t));
}

const scratch: GorgeCoord = { t: 0, s: 0, south: false };

export function canyonHeight(x: number, z: number, baseY: number): number {
  let h = outerHeight(x, z, baseY);

  if (z < RAMP_END_Z + 6) {
    const t = rampWallT(x, z);
    if (t < WALL_RUN) {
      const floor = mix(baseY, PLATEAU_Y, rampRise(z));
      h = mix(Math.min(h, floor), h, smooth(0, WALL_RUN, t));
    }
  }

  const c = gorgeCoordInto(x, z, scratch);
  if (c.t >= TRAIL_OUTER + WALL_RUN) return h;
  // 다리 양 끝이 정확히 고원 높이에 닿도록 골짜기 언저리는 평평하게 고른다.
  h = mix(h, PLATEAU_Y, smooth(PLATEAU_Y - 3, PLATEAU_Y - 0.5, h) * (1 - smooth(TRAIL_OUTER, TRAIL_OUTER + WALL_RUN, c.t)));
  const trail = trailWeight(c);
  const inner = trail > 0 ? trailInner(c.s) : TRAIL_INNER;
  let shelf = h;
  if (trail > 0) {
    const y = mix(h, trailHeight(c.s), trail);
    shelf = mix(y, h, smooth(TRAIL_OUTER, TRAIL_OUTER + WALL_RUN, c.t));
  }
  return mix(GORGE_BED_Y, shelf, smooth(inner - WALL_RUN, inner, c.t));
}

/** 처지기 시작하는 자리(기둥). 여기서 끝까지는 고원 높이의 평평한 디딤판이다. */
export const BRIDGE_POST_Z = GORGE_HALF + WALL_RUN - 0.4;
export const BRIDGE_END_Z = BRIDGE_POST_Z + BRIDGE_LANDING;

/** 다리 상판의 처진 곡선. 양 끝은 고원 높이와 같다. */
export function bridgeDeckY(z: number): number {
  const u = clamp01(Math.abs(z) / BRIDGE_POST_Z);
  return PLATEAU_Y + 0.04 - BRIDGE_SAG * (1 - u * u);
}

export function canyonDeckHeight(x: number, z: number): number | null {
  if (Math.abs(x) > BRIDGE_DECK_HALF || Math.abs(z) > BRIDGE_END_Z) return null;
  return bridgeDeckY(z);
}

export function canyonWaterLevel(x: number, z: number): number | null {
  return gorgeCoordInto(x, z, scratch).t < WALL_RUN ? GORGE_WATER_Y : null;
}

/** 물·급경사 말고 막을 곳: 다리 난간, 바위 면이 튀어나온 벽 바로 앞. */
export function canyonBlocked(x: number, z: number): boolean {
  if (Math.abs(z) <= BRIDGE_END_Z && Math.abs(x) <= BRIDGE_DECK_HALF + 0.4) return Math.abs(x) > BRIDGE_WALK_HALF;

  const c = gorgeCoordInto(x, z, scratch);
  if (c.south && c.s < TRAIL_TOP_S && c.s > TRAIL_END_S - WALL_RUN && c.t < TRAIL_OUTER + WALL_RUN) {
    if (c.s <= TRAIL_END_S + WALL_FRONT) return true;
    if (c.t > TRAIL_OUTER - WALL_FRONT) return PLATEAU_Y - trailHeight(c.s) > 1.8;
  }

  if (z < RAMP_END_Z) {
    const t = rampWallT(x, z);
    if (t < WALL_RUN) return t > -WALL_FRONT && wallRiseBesideRamp(x, z) > 1.8;
  }
  const t = mesaRadius(Math.atan2(z, x)) + WALL_RUN - Math.hypot(x, z);
  return t > -WALL_FRONT && t < WALL_RUN;
}

function wallRiseBesideRamp(x: number, z: number): number {
  const side = x < rampCenterX(z) ? -1 : 1;
  const slope = rampCenterSlope(z);
  const wx = rampCenterX(z) + side * (RAMP_HALF + WALL_RUN) * Math.sqrt(1 + slope * slope);
  return outerHeight(wx, z, 0.56) - mix(0.56, PLATEAU_Y, rampRise(z));
}

/** 골짜기를 따라 s, 바닥 가장자리에서 t만큼 떨어진 자리. `gorgeCoordInto`의 역함수. */
export function gorgePoint(s: number, south: boolean, t: number): { x: number; z: number } {
  const side = south ? 1 : -1;
  if (Math.abs(s) < GORGE_END_X) {
    const slope = gorgeCenterSlope(s);
    return { x: s, z: gorgeCenterZ(s) + side * (gorgeHalfWidth(s) + t) * Math.sqrt(1 + slope * slope) };
  }
  const west = s < 0;
  const around = (Math.abs(s) - GORGE_END_X) / 24;
  const r = (west ? POOL_HALF : GORGE_HALF) + t;
  return {
    x: (west ? -1 : 1) * (GORGE_END_X + Math.sin(around) * r),
    z: GORGE_END_Z + side * Math.cos(around) * r,
  };
}

/** 오르막 길 가운데에서 옆으로 벽 좌표 t만큼 떨어진 자리. */
export function rampPoint(z: number, side: 1 | -1, t: number): { x: number; z: number } {
  const slope = rampCenterSlope(z);
  return { x: rampCenterX(z) + side * (RAMP_HALF + t) * Math.sqrt(1 + slope * slope), z };
}

/** 골짜기 양 끝을 반 바퀴 돌았을 때의 |s|. */
export const GORGE_TIP_S = GORGE_END_X + 12 * Math.PI;
export const TRAIL_START_S = TRAIL_TOP_S;
export const TRAIL_STOP_S = TRAIL_END_S;
