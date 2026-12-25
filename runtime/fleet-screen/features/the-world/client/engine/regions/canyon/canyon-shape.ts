/**
 * 붉은 협곡의 땅 모양. three 없이 계산되는 순수 함수만 둔다.
 *
 * 좌표는 지역 중심 기준, y는 월드 절대 높이. 골짜기는 서쪽 폭포에서 동쪽 초원의 못까지 뻗고 다리는 x = 0에서 남북으로 건넌다.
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
/** 골짜기가 동쪽 바깥 절벽을 뚫고 나가 못으로 끝나는 자리. */
export const GORGE_MOUTH_X = 120;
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

/** 바닥 반폭. 양 끝은 넓고, 다리 아래는 양 끝 높이가 어긋나지 않게 고르다. */
export function gorgeHalfWidth(x: number): number {
  const ripple = Math.sin(x * 0.31) * 0.8 * smooth(6, 16, Math.abs(x)) * smooth(-GORGE_END_X, -50, x);
  if (x <= 0) return mix(GORGE_HALF, POOL_HALF, smooth(-32, -56, x)) + ripple;
  const cap = clamp01((x - 98) / (GORGE_MOUTH_X - 98));
  return (GORGE_HALF + 5 * smooth(10, 34, x) + 4 * smooth(42, 72, x) + ripple) * Math.sqrt(1 - cap * cap);
}

export interface GorgeCoord {
  /** 바닥 가장자리에서 바깥으로 잰 거리. */
  t: number;
  /** 골짜기를 따라 잰 자리. 서쪽 끝을 돌면 x보다 더 작아진다. */
  s: number;
  south: boolean;
}

export function gorgeCoordInto(x: number, z: number, out: GorgeCoord): GorgeCoord {
  if (x > -GORGE_END_X) {
    const slope = gorgeCenterSlope(x);
    const dz = z - gorgeCenterZ(x);
    // 폭이 0이 되는 동쪽 끝 너머로 물길이 실금처럼 이어지지 않게 끝에서 닫는다.
    out.t = Math.max(Math.abs(dz) / Math.sqrt(1 + slope * slope) - gorgeHalfWidth(x), x - (GORGE_MOUTH_X - WALL_RUN));
    out.s = x;
    out.south = dz > 0;
    return out;
  }
  const dx = -x - GORGE_END_X;
  const dz = z - GORGE_END_Z;
  out.t = Math.hypot(dx, dz) - POOL_HALF;
  out.south = dz > 0;
  out.s = -GORGE_END_X - Math.atan2(dx, Math.abs(dz)) * 24;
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

/** 고원 바깥 절벽의 위쪽 가장자리: [방위(도), 반지름]. 만과 곶이 번갈아 나온다. */
const MESA_EDGE: readonly (readonly [number, number])[] = [
  [-172, 90], [-153, 79], [-134, 88], [-118, 77], [-104, 91], [-90, 90], [-76, 87], [-61, 74], [-44, 89], [-24, 75], [-8, 84],
  [10, 86], [26, 87], [42, 89], [62, 94], [76, 90], [90, 72], [110, 87], [128, 73], [143, 82], [160, 95], [176, 93],
];
/** 절벽이 무너져 비탈이 된 자리: [방위(도), 반폭(도)]. */
const COLLAPSES: readonly (readonly [number, number])[] = [[-153, 9], [-61, 10], [90, 10], [127, 9]];
const COLLAPSE_RUN = 15;

const TURN = Math.PI * 2;
const EDGE_STEPS = 720;

function edgeTable(sample: (degrees: number) => number): Float32Array {
  return Float32Array.from({ length: EDGE_STEPS + 1 }, (_, i) => sample((i / EDGE_STEPS) * 360 - 180));
}

function readEdge(table: Float32Array, theta: number): number {
  const turns = theta / TURN + 0.5;
  const k = (turns - Math.floor(turns)) * EDGE_STEPS;
  const i = Math.floor(k);
  return mix(table[i]!, table[Math.min(EDGE_STEPS, i + 1)]!, k - i);
}

const mesaTable = edgeTable((d) => {
  const n = MESA_EDGE.length;
  let i = MESA_EDGE.findIndex((e) => e[0] > d);
  if (i < 0) i = n;
  const a = MESA_EDGE[(i + n - 1) % n]!;
  const b = MESA_EDGE[i % n]!;
  const from = i === 0 ? a[0] - 360 : a[0];
  const to = i === n ? b[0] + 360 : b[0];
  const theta = (d / 360) * TURN;
  return mix(a[1], b[1], smooth(from, to, d)) + Math.sin(theta * 13 + 2.1) * 1.1 + Math.sin(theta * 29) * 0.5;
});
const collapseTable = edgeTable((d) =>
  COLLAPSES.reduce((most, [at, half]) => Math.max(most, 1 - smooth(half * 0.45, half, Math.abs(d - at))), 0));

export function mesaRadius(theta: number): number {
  return readEdge(mesaTable, theta);
}

/** 0 = 곧은 절벽, 1 = 무너진 비탈. */
export function mesaCollapse(theta: number): number {
  return readEdge(collapseTable, theta);
}

/** 고원 위에 한 단 더 솟거나, 고원 밖에 낮게 붙은 바위 단. */
export interface CanyonTier {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  readonly top: number;
  readonly seed: number;
}

export const TIERS: readonly CanyonTier[] = [
  { x: 59, z: -52, r: 17, top: 24.5, seed: 1 },
  { x: -61, z: -57, r: 14, top: 22.5, seed: 2 },
  { x: 72, z: 60, r: 16, top: 25, seed: 3 },
  { x: -30, z: 78, r: 14, top: 21.5, seed: 4 },
  { x: 31, z: -86, r: 9.5, top: 9.5, seed: 5 },
  { x: -29, z: -89, r: 9, top: 6.5, seed: 6 },
  { x: 86, z: -36, r: 10, top: 11, seed: 7 },
  { x: -86, z: -45, r: 11, top: 10, seed: 8 },
  { x: 9, z: 88, r: 12, top: 8, seed: 9 },
  { x: -61, z: 72, r: 12, top: 10.5, seed: 10 },
  { x: 94, z: 44, r: 8, top: 7, seed: 11 },
];

export function tierRadius(tier: CanyonTier, theta: number): number {
  const { seed } = tier;
  return tier.r * (1 + 0.12 * Math.sin(theta * 2 + seed * 1.7) + 0.08 * Math.sin(theta * 3 + seed * 2.9) + 0.035 * Math.sin(theta * 7 + seed));
}

/** 바위 단의 벽 좌표. 멀면 계산을 건너뛴다. */
function tierT(tier: CanyonTier, x: number, z: number): number {
  const dx = x - tier.x;
  const dz = z - tier.z;
  const d = Math.hypot(dx, dz);
  if (d > tier.r * 1.25 + 14) return -Infinity;
  return tierRadius(tier, Math.atan2(dz, dx)) + WALL_RUN - d;
}

/** 초원으로 흘러나온 낮은 붉은 언덕: x, z, 반지름, 높이. */
const HILLS: readonly (readonly [number, number, number, number])[] = [
  [47, -99, 19, 5.5], [70, -84, 16, 4], [-49, -99, 18, 5], [-76, -82, 17, 4.5], [-104, -44, 17, 5], [104, -46, 18, 5.5],
  [102, 62, 18, 5], [72, 92, 16, 4], [28, 108, 19, 5], [-14, 109, 15, 3.5], [-52, 101, 18, 5], [-88, 72, 18, 5.5], [-112, 40, 14, 3.5],
];

/** 언덕이 솟은 정도(m). */
export function hillRise(x: number, z: number): number {
  let rise = 0;
  for (const [hx, hz, r, height] of HILLS) {
    const k = 1 - ((x - hx) ** 2 + (z - hz) ** 2) / (r * r);
    if (k > 0) rise = Math.max(rise, height * k * k);
  }
  return rise;
}

const TALUS_Y = 2.2;

function outerHeight(x: number, z: number, baseY: number): number {
  const r = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const collapse = mesaCollapse(theta);
  const t = mesaRadius(theta) + WALL_RUN - r;
  let h = baseY + Math.max(TALUS_Y * smooth(-14, 0, t), hillRise(x, z));
  if (t > 0) {
    const top = PLATEAU_Y + Math.sin(x * 0.09 + 1.2) * Math.cos(z * 0.08) * 0.35;
    const cliff = smooth(0, WALL_RUN, t);
    // 비탈은 골이 패어 결이 고르지 않다.
    const u = clamp01(t / COLLAPSE_RUN);
    const slope = clamp01(u + Math.sin(theta * 47 + t * 0.35) * 0.05 * Math.sin(u * Math.PI));
    h = mix(h, Math.max(h, top), mix(cliff, slope, collapse));
  }
  for (const tier of TIERS) {
    const k = tierT(tier, x, z);
    if (k <= -9 || h >= tier.top) continue;
    if (tier.top < PLATEAU_Y) h = Math.max(h, baseY + 1.3 * smooth(-9, 0, k));
    if (k > 0) h = mix(h, tier.top, smooth(0, WALL_RUN, k));
  }
  return h;
}

/** 남쪽 고원의 샘에서 골짜기로 떨어지는 시내. */
export const STREAM: readonly { readonly x: number; readonly z: number }[] = [
  { x: 59, z: 42.5 }, { x: 54, z: 40.5 }, { x: 49.5, z: 36 }, { x: 46, z: 31 }, { x: 44, z: 24 },
];
export const STREAM_HALF = 2.1;
export const STREAM_Y = PLATEAU_Y - 0.45;

function streamDistance(x: number, z: number): number {
  if (x < 36 || x > 67 || z < 16 || z > 50) return Infinity;
  let best = Infinity;
  for (let i = 1; i < STREAM.length; i += 1) {
    const a = STREAM[i - 1]!;
    const b = STREAM[i]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const k = clamp01(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz));
    best = Math.min(best, Math.hypot(x - a.x - dx * k, z - a.z - dz * k));
  }
  return best;
}

const scratch: GorgeCoord = { t: 0, s: 0, south: false };

/** 바위 단 발치와 못가를 덮는 붉은 흙의 정도(0..1). */
export function looseSoil(x: number, z: number): number {
  let soil = x > 80 ? 1 - smooth(4, 10, gorgeCoordInto(x, z, scratch).t) : 0;
  for (const tier of TIERS) soil = Math.max(soil, smooth(-9, -1, tierT(tier, x, z)));
  return soil;
}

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
  if (c.t >= TRAIL_OUTER + WALL_RUN && streamDistance(x, z) > STREAM_HALF + 0.9) return h;
  // 다리 양 끝이 정확히 고원 높이에 닿도록 골짜기 언저리는 평평하게 고른다.
  h = mix(h, PLATEAU_Y, smooth(PLATEAU_Y - 3, PLATEAU_Y - 0.5, h) * (1 - smooth(TRAIL_OUTER, TRAIL_OUTER + WALL_RUN, c.t)));
  h = mix(Math.min(h, PLATEAU_Y - 1.3), h, smooth(STREAM_HALF - 0.9, STREAM_HALF + 0.9, streamDistance(x, z)));
  const trail = trailWeight(c);
  const inner = trail > 0 ? trailInner(c.s) : TRAIL_INNER;
  let shelf = h;
  if (trail > 0) {
    const y = mix(h, trailHeight(c.s), trail);
    shelf = mix(y, h, smooth(TRAIL_OUTER, TRAIL_OUTER + WALL_RUN, c.t));
  }
  // 못 바닥은 가장자리에서 초원과 섞여도 물에 잠기도록 더 깊다.
  return mix(GORGE_BED_Y - 2.6 * smooth(94, 114, x), shelf, smooth(inner - WALL_RUN, inner, c.t));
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
  if (gorgeCoordInto(x, z, scratch).t < WALL_RUN) return GORGE_WATER_Y;
  return streamDistance(x, z) < STREAM_HALF + 0.9 ? STREAM_Y : null;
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
  const theta = Math.atan2(z, x);
  const collapse = mesaCollapse(theta);
  const t = mesaRadius(theta) + WALL_RUN - Math.hypot(x, z);
  if (t > -WALL_FRONT && t < mix(WALL_RUN, COLLAPSE_RUN, collapse)) return true;
  for (const tier of TIERS) {
    // 고원 안에 묻힌 낮은 단은 벽이 없다.
    if (t > 0 && tier.top < PLATEAU_Y) continue;
    const k = tierT(tier, x, z);
    if (k > -WALL_FRONT && k < WALL_RUN) return true;
  }
  return false;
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
  if (s > -GORGE_END_X) {
    const slope = gorgeCenterSlope(s);
    return { x: s, z: gorgeCenterZ(s) + side * (gorgeHalfWidth(s) + t) * Math.sqrt(1 + slope * slope) };
  }
  const around = (-s - GORGE_END_X) / 24;
  const r = POOL_HALF + t;
  return {
    x: -(GORGE_END_X + Math.sin(around) * r),
    z: GORGE_END_Z + side * Math.cos(around) * r,
  };
}

/** 오르막 길 가운데에서 옆으로 벽 좌표 t만큼 떨어진 자리. */
export function rampPoint(z: number, side: 1 | -1, t: number): { x: number; z: number } {
  const slope = rampCenterSlope(z);
  return { x: rampCenterX(z) + side * (RAMP_HALF + t) * Math.sqrt(1 + slope * slope), z };
}

/** 서쪽 웅덩이를 반의반 바퀴 돈 끝의 |s|. */
export const GORGE_TIP_S = GORGE_END_X + 12 * Math.PI;
export const TRAIL_START_S = TRAIL_TOP_S;
export const TRAIL_STOP_S = TRAIL_END_S;
