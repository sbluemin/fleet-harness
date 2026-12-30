/**
 * 눈 덮인 고산의 높이·산길·물길 단일 기준 (three 없음, 화면 없이도 계산된다).
 *
 * 좌표는 모두 지역 중심 기준이고 높이만 월드 절대값이다. 산길은 입구에서 북→서→남으로 산을 한 바퀴
 * 돌아 동쪽 전망대에 닿는 나선 하나라서 어떤 좌표에도 걷는 면이 둘 생기지 않는다.
 */

import { brookProfileInto, type MutableBrookSample } from "../../brook-geometry.js";

export const ALPINE_CENTER_X = -370;
export const ALPINE_CENTER_Z = 0;
const BLEND_INNER = 100;
const BLEND_OUTER = 130;

/** 산길 제어점: [각도(도, 0 = 동쪽, 음수 = 북쪽으로 돈다), 반지름, 높이, 평탄 반폭]. */
const TRAIL_CONTROL: readonly (readonly [number, number, number, number])[] = [
  [-13.6, 127.6, 0.6, 2.8],
  [-20, 117, 0.9, 2.8],
  [-32, 105, 3.0, 2.8],
  [-50, 97, 8.0, 2.7],
  [-75, 92, 15.5, 3.0],
  [-86, 90.2, 18.7, 4.4],
  [-100, 88, 22.5, 2.8],
  [-125, 84, 28.5, 2.7],
  [-150, 79, 33.5, 2.8],
  [-172, 74, 36.6, 5.5],
  [-184, 72, 37.4, 7.5],
  [-200, 69, 39.0, 4.2],
  [-225, 64, 44.0, 2.7],
  [-255, 58, 50.0, 2.7],
  [-280, 54, 55.0, 4.6],
  [-298, 51, 58.2, 2.4],
  [-318, 48, 61.4, 2.0],
  [-328, 47, 63.0, 2.1],
  [-342, 46, 65.2, 4.2],
  [-358, 46, 66.0, 7.0],
];

export interface AlpineTrailPoint {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly halfWidth: number;
  /** 입구부터 잰 거리. */
  readonly s: number;
}

function hermite(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - p0 - 3 * p2 + p3) * t3);
}

/** 길섶이 자리마다 들고 난다. 들머리와 다리, 정상 직전의 좁은 능선은 그대로 둔다. */
function trailWidthWave(s: number): number {
  const mask = smoothstep(84, 94, s) * (1 - smoothstep(386, 398, s));
  return (alpineNoise(s * 0.085 + 11, 6.5) - 0.5) * 1.9 * mask;
}

function buildTrail(): readonly AlpineTrailPoint[] {
  const pts: AlpineTrailPoint[] = [];
  let s = 0;
  const last = TRAIL_CONTROL.length - 1;
  for (let i = 0; i < last; i += 1) {
    const a = TRAIL_CONTROL[Math.max(0, i - 1)]!;
    const b = TRAIL_CONTROL[i]!;
    const c = TRAIL_CONTROL[i + 1]!;
    const d = TRAIL_CONTROL[Math.min(last, i + 2)]!;
    const chord = Math.hypot((Math.abs(c[0] - b[0]) * Math.PI * b[1]) / 180, c[1] - b[1]);
    const steps = Math.max(2, Math.round(chord / 2.4));
    for (let k = i === 0 ? 0 : 1; k <= steps; k += 1) {
      const t = k / steps;
      const ang = (hermite(a[0], b[0], c[0], d[0], t) * Math.PI) / 180;
      const r = hermite(a[1], b[1], c[1], d[1], t);
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      const prev = pts[pts.length - 1];
      if (prev) s += Math.hypot(x - prev.x, z - prev.z);
      const ease = t * t * (3 - 2 * t);
      const halfWidth = b[3] + (c[3] - b[3]) * ease;
      pts.push({ x, z, y: hermite(a[2], b[2], c[2], d[2], t), halfWidth: Math.max(1.95, halfWidth + trailWidthWave(s)), s });
    }
  }
  return pts;
}

export const ALPINE_TRAIL: readonly AlpineTrailPoint[] = buildTrail();
export const ALPINE_TRAIL_LENGTH = ALPINE_TRAIL[ALPINE_TRAIL.length - 1]!.s;
export const ALPINE_OVERLOOK = ALPINE_TRAIL[ALPINE_TRAIL.length - 1]!;

/** 산길 위 거리 s의 위치와 진행 방향(단위 벡터). */
export function sampleAlpineTrail(s: number): { x: number; z: number; y: number; halfWidth: number; dirX: number; dirZ: number } {
  let i = 1;
  while (i < ALPINE_TRAIL.length - 1 && ALPINE_TRAIL[i]!.s < s) i += 1;
  const a = ALPINE_TRAIL[i - 1]!;
  const b = ALPINE_TRAIL[i]!;
  const len = b.s - a.s;
  const t = Math.max(0, Math.min(1, (s - a.s) / len));
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    y: a.y + (b.y - a.y) * t,
    halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * t,
    dirX: (b.x - a.x) / len,
    dirZ: (b.z - a.z) / len,
  };
}

/** 발길이 다져 놓은 골: 산길 중심선에서 벗어난 거리(가로)와 반폭. 좁은 외길이 되었다가 넓게 퍼진다. */
export function alpineTread(s: number): { center: number; half: number } {
  const room = sampleAlpineTrail(s).halfWidth;
  const half = Math.min(room - 0.9, 0.75 + alpineNoise(s * 0.06 + 70, 1.5) ** 1.6 * 1.95);
  const center = (alpineNoise(s * 0.05 + 33, 9.5) - 0.5) * 2 * Math.min(1.5, Math.max(0, room - half - 0.7));
  return { center, half };
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function hash(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + 0x2f6e2b1;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

/** 0..1 값 노이즈. */
export function alpineNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz);
  const b = hash(ix + 1, iz);
  const c = hash(ix, iz + 1);
  const d = hash(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

// ─── 물길 ────────────────────────────────────────────────────────────────

/** 강 수면 높이(초원의 강과 같다). */
export const ALPINE_RIVER_LEVEL = -0.045;
/** 폭포 아래 못. */
export const ALPINE_TARN = { x: 76, z: 34, radius: 10.5, level: 2.4 } as const;
/** 폭포가 떨어지기 시작하는 절벽 샘. */
export const ALPINE_SPRING = { x: 57, z: 34.5 } as const;

export interface AlpineStreamPoint {
  readonly x: number;
  readonly z: number;
  readonly halfWidth: number;
  readonly level: number;
}

/** 못에서 초원 강까지의 물길. x가 단조 증가하고 마지막 구간은 강 중심선과 일치한다. */
function buildStream(): readonly AlpineStreamPoint[] {
  const scratch: MutableBrookSample = { centerZ: 0, halfWidth: 0 };
  const pts: AlpineStreamPoint[] = [];
  const x0 = ALPINE_TARN.x;
  for (let x = x0; x <= BLEND_OUTER; x += 1.5) {
    const brook = brookProfileInto(ALPINE_CENTER_X + x, scratch);
    const join = smoothstep(x0 + 2, 106, x);
    // 계단처럼 두 번 떨어지고 그 사이는 잔잔하다.
    const drop = 0.5 * smoothstep(86, 90, x) + 0.5 * smoothstep(97, 101, x);
    pts.push({
      x,
      z: ALPINE_TARN.z + (brook.centerZ - ALPINE_TARN.z) * join,
      halfWidth: 1.9 + (brook.halfWidth - 1.9) * join,
      level: ALPINE_TARN.level + (ALPINE_RIVER_LEVEL - ALPINE_TARN.level) * drop,
    });
  }
  return pts;
}

export const ALPINE_STREAM: readonly AlpineStreamPoint[] = buildStream();

interface WaterHit {
  /** 물가까지의 부호 거리(음수 = 물 안). */
  edge: number;
  level: number;
}

const waterScratch: WaterHit = { edge: 99, level: 0 };

export function queryWater(x: number, z: number, out: WaterHit): void {
  out.edge = 99;
  out.level = ALPINE_TARN.level;
  if (x < 34 || z < -30 || z > 74) return;
  const tarnAng = Math.atan2(z - ALPINE_TARN.z, x - ALPINE_TARN.x);
  const tarnR = ALPINE_TARN.radius * (1 + 0.09 * Math.sin(tarnAng * 3 + 0.6));
  out.edge = Math.hypot(x - ALPINE_TARN.x, z - ALPINE_TARN.z) - tarnR;
  if (x < ALPINE_TARN.x) return;
  for (let i = 1; i < ALPINE_STREAM.length; i += 1) {
    const a = ALPINE_STREAM[i - 1]!;
    if (Math.abs(a.x - x) > 14) continue;
    const b = ALPINE_STREAM[i]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
    const d = Math.hypot(x - a.x - dx * t, z - a.z - dz * t) - (a.halfWidth + (b.halfWidth - a.halfWidth) * t);
    if (d < out.edge) {
      out.edge = d;
      out.level = a.level + (b.level - a.level) * t;
    }
  }
}

/** 수면 높이. 물 밖이면 null. */
export function alpineWaterLevel(x: number, z: number): number | null {
  queryWater(x, z, waterScratch);
  return waterScratch.edge < 0.6 ? waterScratch.level : null;
}

// ─── 산 높이 ──────────────────────────────────────────────────────────────

export interface AlpineTrailHit {
  /** 산길 중심선까지 거리. */
  distance: number;
  /** 가장 가까운 산길 높이(두 갈래 사이에서는 부드럽게 섞인다). */
  y: number;
  halfWidth: number;
  s: number;
  /** 가장 가까운 산길 점이 산 중심에서 떨어진 거리. */
  radius: number;
}

export function createAlpineTrailHit(): AlpineTrailHit {
  return { distance: 0, y: 0, halfWidth: 0, s: 0, radius: 0 };
}

const trailScratch = createAlpineTrailHit();

/** 구간마다 [시작 x, z, y, 변화 dx, dz, dy, 1/길이²]. 땅 한 점마다 전부 훑으므로 평평한 배열로 둔다. */
const SEGMENT_STRIDE = 7;
const SEGMENTS = new Float64Array((ALPINE_TRAIL.length - 1) * SEGMENT_STRIDE);
for (let i = 1; i < ALPINE_TRAIL.length; i += 1) {
  const a = ALPINE_TRAIL[i - 1]!;
  const b = ALPINE_TRAIL[i]!;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  SEGMENTS.set([a.x, a.z, a.y, dx, dz, b.y - a.y, 1 / (dx * dx + dz * dz)], (i - 1) * SEGMENT_STRIDE);
}

export function queryAlpineTrail(x: number, z: number, out: AlpineTrailHit): AlpineTrailHit {
  let best = Infinity;
  let bestAt = 0;
  let bestT = 0;
  let sumW = 0;
  let sumY = 0;
  for (let o = 0; o < SEGMENTS.length; o += SEGMENT_STRIDE) {
    const px = x - SEGMENTS[o]!;
    const pz = z - SEGMENTS[o + 1]!;
    const dx = SEGMENTS[o + 3]!;
    const dz = SEGMENTS[o + 4]!;
    const raw = (px * dx + pz * dz) * SEGMENTS[o + 6]!;
    const t = raw < 0 ? 0 : raw > 1 ? 1 : raw;
    const ex = px - dx * t;
    const ez = pz - dz * t;
    const d2 = ex * ex + ez * ez;
    const inv = 1 / (d2 + 0.05);
    const w = inv * inv * inv * inv;
    sumW += w;
    sumY += w * (SEGMENTS[o + 2]! + SEGMENTS[o + 5]! * t);
    if (d2 < best) {
      best = d2;
      bestAt = o;
      bestT = t;
    }
  }
  const a = ALPINE_TRAIL[bestAt / SEGMENT_STRIDE]!;
  const b = ALPINE_TRAIL[bestAt / SEGMENT_STRIDE + 1]!;
  out.distance = Math.sqrt(best);
  out.y = sumY / sumW;
  out.halfWidth = a.halfWidth + (b.halfWidth - a.halfWidth) * bestT;
  out.s = a.s + (b.s - a.s) * bestT;
  out.radius = Math.hypot(a.x + (b.x - a.x) * bestT, a.z + (b.z - a.z) * bestT);
  return out;
}

/** 녹은 빙하수가 산길을 가로지르는 골과 그 위의 나무다리. */
export const ALPINE_BRIDGE_S = 72;
export const ALPINE_BRIDGE = sampleAlpineTrail(ALPINE_BRIDGE_S);
export const ALPINE_BRIDGE_HALF_LENGTH = 3.1;
export const ALPINE_BRIDGE_HALF_WIDTH = 1.8;
/** 산길 진행 방향의 오른쪽이 골짜기 쪽이면 1. */
const VALLEY_SIDE = ALPINE_BRIDGE.x * -ALPINE_BRIDGE.dirZ + ALPINE_BRIDGE.z * ALPINE_BRIDGE.dirX > 0 ? 1 : -1;
const GULLY_DEPTH = 2.6;
const GULLY_UPPER = -13;
const GULLY_LOWER = 9;

/** 다리 기준 좌표: along은 산길 방향, down은 골짜기 쪽. */
export function bridgeToLocal(x: number, z: number): { along: number; down: number } {
  const dx = x - ALPINE_BRIDGE.x;
  const dz = z - ALPINE_BRIDGE.z;
  return {
    along: dx * ALPINE_BRIDGE.dirX + dz * ALPINE_BRIDGE.dirZ,
    down: (dz * ALPINE_BRIDGE.dirX - dx * ALPINE_BRIDGE.dirZ) * VALLEY_SIDE,
  };
}

/** 다리 기준 좌표를 지역 좌표로. */
export function bridgeToRegion(along: number, down: number): { x: number; z: number } {
  return {
    x: ALPINE_BRIDGE.x + ALPINE_BRIDGE.dirX * along - ALPINE_BRIDGE.dirZ * VALLEY_SIDE * down,
    z: ALPINE_BRIDGE.z + ALPINE_BRIDGE.dirZ * along + ALPINE_BRIDGE.dirX * VALLEY_SIDE * down,
  };
}

function gullyCap(x: number, z: number, baseY: number): number {
  const { along, down } = bridgeToLocal(x, z);
  if (down < GULLY_UPPER || down > GULLY_LOWER || Math.abs(along) > 9) return Infinity;
  const bed = ALPINE_BRIDGE.y - GULLY_DEPTH + Math.max(0, -down - 3) * 1.1 - Math.max(0, down - 2.6) * 1.7;
  const ends = smoothstep(GULLY_LOWER - 3, GULLY_LOWER, down) * 4 + smoothstep(-GULLY_UPPER - 4, -GULLY_UPPER, -down) * 6;
  return Math.max(baseY - 0.1, bed) + Math.max(0, Math.abs(along) - 1.4) * 2.3 + ends;
}

/** 다리 상판 높이. */
export function alpineDeckHeight(x: number, z: number): number | null {
  const { along, down } = bridgeToLocal(x, z);
  if (Math.abs(along) > ALPINE_BRIDGE_HALF_LENGTH || Math.abs(down) > ALPINE_BRIDGE_HALF_WIDTH) return null;
  return sampleAlpineTrail(ALPINE_BRIDGE_S + along).y + 0.06;
}

/** 봉우리 하나: 중심에서 멀어질수록 뾰족하게 낮아지는 원뿔. */
function horn(x: number, z: number, cx: number, cz: number, top: number, slope: number): number {
  return top - Math.hypot(x - cx, z - cz) * slope;
}

/** 산등성이일수록 1에 가깝다. 암벽도 이 줄기를 따라 이어진다. */
export function alpineRidge(x: number, z: number): number {
  return 1 - Math.abs(alpineNoise(x * 0.047 + 40, z * 0.047 + 7) * 2 - 1);
}

/** 산길을 깎기 전의 산. */
function rawMountain(x: number, z: number, baseY: number): number {
  const r = Math.hypot(x, z);
  const ang = Math.atan2(z, x);
  const foot = 104 + 5 * Math.sin(ang * 3 + 0.8);
  const cone = 92 * Math.pow(Math.max(0, 1 - r / foot), 1.08);
  // 주봉과 낮은 두 봉우리가 능선으로 이어진다.
  const main = horn(x, z, -9, -6, 108, 1.75);
  const south = horn(x, z, -20, 23, 90, 1.9);
  const north = horn(x, z, 7, -29, 82, 1.9);
  let h = Math.max(cone, main, south, north);
  // 날 선 바위 골.
  const mask = smoothstep(2, 16, h);
  const ridge = alpineRidge(x, z);
  const crease = 1 - Math.abs(alpineNoise(x * 0.12 + 13, z * 0.12 + 31) * 2 - 1);
  h += mask * ((ridge - 0.62) * 13 + (crease - 0.6) * 5);
  return baseY + Math.max(0, h);
}

const CLIFF_SLOPE = 1.9;
/** 못 뒤 폭포 절벽의 기울기. 전망대와 산길 선반은 건드리지 않을 만큼 가파르다. */
const WATER_BANK_SLOPE = 2.7;

export function alpineGroundHeight(x: number, z: number, baseY: number): number {
  const r = Math.hypot(x, z);
  let h = rawMountain(x, z, baseY);

  const trail = queryAlpineTrail(x, z, trailScratch);
  let shelfY = trail.y + (baseY - trail.y) * smoothstep(104, 122, r) * (trail.s < 60 ? 1 : 0);
  // 전망대 돌바닥 아래는 오르막 없이 평평하다.
  const toOverlook = Math.hypot(x - ALPINE_OVERLOOK.x, z - ALPINE_OVERLOOK.z);
  shelfY += (ALPINE_OVERLOOK.y - shelfY) * (1 - smoothstep(6.6, 10.5, toOverlook));
  const off = trail.distance - trail.halfWidth;
  if (off <= 0) {
    h = shelfY;
  } else {
    // 선반 모서리를 살짝 둥글려 땅 메쉬의 격자 톱니를 줄인다.
    const reach = (off * off * CLIFF_SLOPE) / (off + 1.4);
    // 산 쪽 땅은 산길보다 낮아지지 않게 해 길이 둑처럼 떠 보이지 않게 한다.
    const inside = smoothstep(0.25, 0.85, (trail.radius - r) / trail.distance) * smoothstep(0, 40, trail.s);
    const wall = shelfY + Math.min(14, reach * 0.85) + (alpineNoise(x * 0.16 + 3, z * 0.16 + 17) - 0.5) * Math.min(5, reach * 0.35);
    // 정상 직전에는 산 쪽도 떨어지는 좁은 능선을 걷는다.
    const ridge = smoothstep(394, 404, trail.s) * (1 - smoothstep(422, 432, trail.s));
    h += (Math.max(h, wall) - h) * inside * (1 - ridge);
    const hollow = shelfY - Math.min(reach, 11 - Math.max(0, off - 7) * 1.9);
    h += (Math.min(h, hollow) - h) * inside * ridge;
    h = Math.max(shelfY - reach, Math.min(shelfY + reach, h));
  }

  if (Math.abs(trail.s - ALPINE_BRIDGE_S) < 14) h = Math.min(h, gullyCap(x, z, baseY));

  queryWater(x, z, waterScratch);
  const edge = waterScratch.edge;
  if (edge < 34) {
    const level = waterScratch.level;
    const bank = level + 0.55 + Math.max(0, edge - 1.2) * WATER_BANK_SLOPE;
    const floor = level - 0.75;
    const lowered = edge < 1.2 ? floor + (bank - floor) * smoothstep(-1.1, 1.2, edge) : bank;
    h = Math.min(h, lowered);
    // 물보다 낮은 땅은 둑으로 받친다.
    if (edge > 0 && edge < 6) h = Math.max(h, Math.min(lowered, level + 0.35 - Math.max(0, edge - 2.5) * 0.5));
  }
  // 가장자리 섞기가 물길 바닥을 들어 올리는 만큼 미리 더 깊게 판다. 전역 강 파임이 시작되는 x=118 부근까지만 필요하다.
  if (r > BLEND_INNER && edge < 3 && x < 122) {
    const weight = Math.max(0.2, 1 - smoothstep(BLEND_INNER, BLEND_OUTER, r));
    h = baseY + (h - baseY) / weight;
  }
  return h;
}

/** 다리 밑 골과, 산길보다 한참 위의 산속. 비탈 사이 완만한 틈으로 정상 바위까지 새어 올라가지 않게 막는다. */
export function alpineBlocked(x: number, z: number): boolean {
  const bridge = bridgeToLocal(x, z);
  if (Math.abs(bridge.along) < 2.3 && bridge.down > GULLY_UPPER && bridge.down < GULLY_LOWER) return alpineDeckHeight(x, z) === null;
  if (x * x + z * z > 96 * 96) return false;
  const trail = queryAlpineTrail(x, z, trailScratch);
  if (trail.distance < trail.halfWidth + 1.5 || Math.hypot(x, z) > trail.radius) return false;
  const ceiling = trail.y + 7;
  return alpineGroundHeight(x, z, 0.56) > ceiling;
}
