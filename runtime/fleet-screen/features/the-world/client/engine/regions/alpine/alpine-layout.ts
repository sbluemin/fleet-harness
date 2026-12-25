/** 고산의 물체 자리(three 없음). 난수는 좌표 해시로만 만들어 접속마다 같다. */

import type { RegionCollider, RegionOccluder, RegionPoint } from "../region-contract.js";
import {
  ALPINE_BRIDGE,
  ALPINE_BRIDGE_S,
  ALPINE_OVERLOOK,
  ALPINE_SPRING,
  ALPINE_TARN,
  ALPINE_TRAIL_LENGTH,
  alpineGroundHeight,
  alpineNoise,
  alpineRidge,
  alpineWaterLevel,
  createAlpineTrailHit,
  queryAlpineTrail,
  sampleAlpineTrail,
} from "./alpine-terrain.js";

export interface AlpinePlacement extends RegionPoint {
  readonly scale: number;
  readonly yaw: number;
  readonly variant: number;
}

/** 자리 계산에 쓰는 초원 기본 높이. 실제 높이는 놓을 때 `groundHeight`로 다시 읽는다. */
const BASE_Y = 0.56;

export function alpineSlope(x: number, z: number, step = 0.8): number {
  const dx = alpineGroundHeight(x + step, z, BASE_Y) - alpineGroundHeight(x - step, z, BASE_Y);
  const dz = alpineGroundHeight(x, z + step, BASE_Y) - alpineGroundHeight(x, z - step, BASE_Y);
  return Math.hypot(dx, dz) / (step * 2);
}

export function alpineHash(ix: number, iz: number, salt: number): number {
  let n = Math.imul(ix + 911, 73856093) ^ Math.imul(iz + 577, 19349663) ^ Math.imul(salt + 3, 83492791);
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
  n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967295;
}

/** 산길 안쪽(산 쪽)이 +, 바깥(골짜기 쪽)이 -인 옆 자리. */
export function besideTrail(s: number, side: number): { x: number; z: number; y: number; yaw: number } {
  const p = sampleAlpineTrail(s);
  // 산길은 산을 왼쪽에 두고 돈다.
  const x = p.x + p.dirZ * side;
  const z = p.z - p.dirX * side;
  const inward = Math.hypot(x, z) < Math.hypot(p.x, p.z);
  const k = inward === side > 0 ? 1 : -1;
  return { x: p.x + p.dirZ * side * k, z: p.z - p.dirX * side * k, y: p.y, yaw: Math.atan2(p.dirX, p.dirZ) };
}

/** 대피소가 있는 서쪽 선반의 산길 거리. */
export const ALPINE_SHELTER_S = nearestTrailS(-72, 5);
/** 산길 위에 걸친 얼음 문. */
export const ALPINE_ICE_ARCH_S = nearestTrailS(-48, -68);

function nearestTrailS(x: number, z: number): number {
  return queryAlpineTrail(x, z, createAlpineTrailHit()).s;
}

export const ALPINE_HUT = besideTrail(ALPINE_SHELTER_S, 5.4);
/** 대피소 정면이 보는 방향: 올라오는 길 쪽으로 돌리되 산길로 살짝 튼다. */
export const ALPINE_HUT_YAW = hutYaw();

function hutYaw(): number {
  const p = sampleAlpineTrail(ALPINE_SHELTER_S);
  const toTrail = Math.hypot(p.x - ALPINE_HUT.x, p.z - ALPINE_HUT.z);
  const mix = 0.5;
  return Math.atan2(-p.dirX + ((p.x - ALPINE_HUT.x) / toTrail) * mix, -p.dirZ + ((p.z - ALPINE_HUT.z) / toTrail) * mix);
}
export const ALPINE_ICE_ARCH = sampleAlpineTrail(ALPINE_ICE_ARCH_S);
const archWidth = ALPINE_ICE_ARCH.halfWidth + 1.3;
export const ALPINE_ICE_ARCH_FEET: readonly RegionPoint[] = [-1, 1].map((side) => ({
  x: ALPINE_ICE_ARCH.x - ALPINE_ICE_ARCH.dirZ * archWidth * side,
  z: ALPINE_ICE_ARCH.z + ALPINE_ICE_ARCH.dirX * archWidth * side,
}));

/** 산길 들머리의 돌기둥 문. */
export const ALPINE_GATE_S = 18;
export const ALPINE_GATE_FEET = [-1, 1].map((side) => besideTrail(ALPINE_GATE_S, side * 3.5));
/** 첫 굽이의 돌탑. */
export const ALPINE_CAIRN_S = 134;
export const ALPINE_CAIRN = besideTrail(ALPINE_CAIRN_S, -2.9);
/** 얼음 문을 지나 이어지는 고드름 벽 구간. */
export const ALPINE_GALLERY: readonly { x: number; z: number; y: number; k: number }[] = Array.from({ length: 24 }, (_, k) => {
  const s = 208 + k * 1.5;
  return { ...besideTrail(s, sampleAlpineTrail(s).halfWidth + 1.25 + alpineHash(k, 9, 31) * 0.4), k };
});
/** 대피소를 떠난 뒤 만나는 눈사람 셋: [산길 거리, 옆 거리, 크기]. */
export const ALPINE_SNOWMEN = ([[318, 2.9, 1.25], [320.8, 2.2, 0.85], [322.6, 2.8, 0.6]] as const).map(([s, side, scale]) => ({ ...besideTrail(s, side), scale }));
/** 산 쪽 벽을 타고 얼어붙은 폭포. */
export const ALPINE_FROZEN_FALL_S = 348;
export const ALPINE_FROZEN_FALL: readonly { x: number; z: number; k: number }[] = Array.from({ length: 32 }, (_, k) => {
  const row = Math.floor(k / 4);
  const s = ALPINE_FROZEN_FALL_S + ((k % 4) - 1.5) * (1.15 - row * 0.07) + (alpineHash(k, 2, 33) - 0.5) * 0.4;
  const p = besideTrail(s, sampleAlpineTrail(s).halfWidth + 0.9 + row * 0.95);
  return { x: p.x, z: p.z, k };
});
/** 마을이 내려다보이는 남쪽 쉼터. */
export const ALPINE_REST_S = 380;
export const ALPINE_REST_BENCHES = [-2.1, 2.1].map((ds) => besideTrail(ALPINE_REST_S + ds, -3));

/** 전망대 종각. 남쪽 길과 동쪽 조망을 비우고 북쪽에 둔다. */
export const ALPINE_PAVILION: RegionPoint = { x: ALPINE_OVERLOOK.x - 1.6, z: ALPINE_OVERLOOK.z - 3.6 };
export const ALPINE_MAST: RegionPoint = { x: ALPINE_OVERLOOK.x + 4.4, z: ALPINE_OVERLOOK.z - 3.8 };

export interface AlpineLamp extends RegionPoint {
  readonly yaw: number;
}

function buildLamps(): readonly AlpineLamp[] {
  const out: AlpineLamp[] = [];
  for (let s = 14; s < ALPINE_TRAIL_LENGTH - 12; s += 34) {
    if (Math.abs(s - ALPINE_ICE_ARCH_S) < 6 || Math.abs(s - ALPINE_BRIDGE_S) < 6) continue;
    const p = besideTrail(s, -(sampleAlpineTrail(s).halfWidth - 0.35));
    out.push({ x: p.x, z: p.z, yaw: p.yaw });
  }
  out.push({ x: ALPINE_PAVILION.x, z: ALPINE_PAVILION.z, yaw: 0 });
  return out;
}

export const ALPINE_LAMPS: readonly AlpineLamp[] = buildLamps();

export function nearFixture(x: number, z: number, pad: number): boolean {
  if (Math.hypot(x - ALPINE_HUT.x, z - ALPINE_HUT.z) < 5 + pad) return true;
  if (Math.hypot(x - ALPINE_PAVILION.x, z - ALPINE_PAVILION.z) < 8 + pad) return true;
  if (Math.hypot(x - ALPINE_BRIDGE.x, z - ALPINE_BRIDGE.z) < 9 + pad) return true;
  if (ALPINE_GALLERY.some((g) => Math.hypot(x - g.x, z - g.z) < 3.6 + pad)) return true;
  if (ALPINE_FROZEN_FALL.some((g) => Math.hypot(x - g.x, z - g.z) < 2 + pad)) return true;
  if ([ALPINE_CAIRN, ...ALPINE_SNOWMEN, ...ALPINE_GATE_FEET].some((g) => Math.hypot(x - g.x, z - g.z) < 2.4 + pad)) return true;
  return ALPINE_ICE_ARCH_FEET.some((f) => Math.hypot(x - f.x, z - f.z) < 2.6 + pad);
}

const hit = createAlpineTrailHit();

function clearOfTrail(x: number, z: number): number {
  queryAlpineTrail(x, z, hit);
  return hit.distance - hit.halfWidth;
}

export function clearOfWater(x: number, z: number, pad: number): boolean {
  for (let i = 0; i < 8; i += 1) {
    const a = (i * Math.PI) / 4;
    if (alpineWaterLevel(x + Math.cos(a) * pad, z + Math.sin(a) * pad) !== null) return false;
  }
  return alpineWaterLevel(x, z) === null;
}

/** 산기슭과 완만한 턱의 침엽수. 위로 갈수록 드물고 작다. */
function buildTrees(): readonly AlpinePlacement[] {
  const out: AlpinePlacement[] = [];
  const cell = 5.4;
  const n = Math.ceil(127 / cell);
  for (let iz = -n; iz <= n; iz += 1) {
    for (let ix = -n; ix <= n; ix += 1) {
      const x = (ix + 0.15 + alpineHash(ix, iz, 1) * 0.7) * cell;
      const z = (iz + 0.15 + alpineHash(ix, iz, 2) * 0.7) * cell;
      const r = Math.hypot(x, z);
      if (r > 125) continue;
      const y = alpineGroundHeight(x, z, BASE_Y);
      if (y > 46 || alpineHash(ix, iz, 3) > 0.92 - (y / 46) * 0.5) continue;
      if (alpineNoise(x * 0.045 + 80, z * 0.045 + 21) < 0.36) continue;
      if (clearOfTrail(x, z) < 2.4 || nearFixture(x, z, 0) || !clearOfWater(x, z, 3)) continue;
      if (alpineSlope(x, z) > 1.35) continue;
      out.push({ x, z, scale: (0.82 + alpineHash(ix, iz, 4) * 0.62) * (1 - y * 0.008), yaw: alpineHash(ix, iz, 5) * 6.283, variant: alpineHash(ix, iz, 6) < 0.55 ? 0 : 1 });
    }
  }
  return out;
}

const SPRING_CRAGS: readonly (readonly [number, number, number, number])[] = [
  [1.4, -3.4, 2.6, 2],
  [1.8, 3.6, 2.9, 0],
  [-1.2, -0.4, 2.3, 1],
];

/** 폭포가 흐르는 절벽 면. */
export function inWaterfallFace(x: number, z: number, pad: number): boolean {
  return x > 55 && x < 70 && Math.abs(z - ALPINE_TARN.z) < 3 + pad;
}

/** 암벽 발치에 모여 앉은 바위와 눈밭의 외톨이 바위. 가파른 벽 자체는 `alpine-cliffs.ts`가 만든다. */
function buildRocks(): readonly AlpinePlacement[] {
  const out: AlpinePlacement[] = [];
  const cell = 4.6;
  const n = Math.ceil(112 / cell);
  for (let iz = -n; iz <= n; iz += 1) {
    for (let ix = -n; ix <= n; ix += 1) {
      const x = (ix + alpineHash(ix, iz, 11)) * cell;
      const z = (iz + alpineHash(ix, iz, 12)) * cell;
      if (Math.hypot(x, z) > 112) continue;
      const slope = alpineSlope(x, z, 1.2);
      const cluster = Math.max(0, alpineRidge(x, z) - 0.45) * 1.1;
      // 급한 벽에 얹힌 돌은 떠 보이므로 두지 않는다.
      const chance = slope > 1.05 ? 0 : slope > 0.6 ? cluster : 0.02 + cluster * 0.14;
      if (alpineHash(ix, iz, 13) > chance) continue;
      // 작은 돌이 많고 큰 바위는 드물다.
      const scale = 0.5 + alpineHash(ix, iz, 14) ** 2.4 * (slope > 0.6 ? 2.6 : 1.7);
      if (clearOfTrail(x, z) < scale * 1.25 + 0.3 || nearFixture(x, z, 0) || !clearOfWater(x, z, scale + 0.6)) continue;
      if (inWaterfallFace(x, z, scale)) continue;
      out.push({ x, z, scale, yaw: alpineHash(ix, iz, 15) * 6.283, variant: Math.floor(alpineHash(ix, iz, 16) * 4) });
    }
  }
  // 폭포가 솟는 바위 틈.
  for (const [dx, dz, scale, variant] of SPRING_CRAGS) {
    out.push({ x: ALPINE_SPRING.x + dx, z: ALPINE_SPRING.z + dz, scale, yaw: dz, variant });
  }
  return out;
}

/** 푸른 얼음 기둥 무리: 못 둘레, 얼음 문 곁, 산허리 빙하. */
function buildIce(): readonly AlpinePlacement[] {
  const out: AlpinePlacement[] = [];
  const add = (x: number, z: number, scale: number, k: number): void => {
    if (clearOfTrail(x, z) < scale * 0.7 + 0.5 || nearFixture(x, z, -1.4)) return;
    out.push({ x, z, scale, yaw: alpineHash(k, 5, 21) * 6.283, variant: k % 2 });
  };
  for (let i = 0; i < 26; i += 1) {
    const a = 1.75 + (i / 25) * 3.1;
    const r = ALPINE_TARN.radius + 1.2 + alpineHash(i, 1, 22) * 2.6;
    add(ALPINE_TARN.x + Math.cos(a) * r, ALPINE_TARN.z + Math.sin(a) * r, 0.8 + alpineHash(i, 2, 22) * 1.7, i);
  }
  for (let i = 0; i < 16; i += 1) {
    const foot = ALPINE_ICE_ARCH_FEET[i % 2]!;
    const a = alpineHash(i, 3, 23) * 6.283;
    const r = 1.5 + alpineHash(i, 4, 23) * 3.4;
    add(foot.x + Math.cos(a) * r, foot.z + Math.sin(a) * r, 0.7 + alpineHash(i, 5, 23) * 1.3, i + 40);
  }
  for (let i = 0; i < 64; i += 1) {
    const t = alpineHash(i, 6, 24);
    const spread = (alpineHash(i, 7, 24) - 0.5) * 2;
    const p = glacierPoint(t, spread * 0.86);
    add(p.x, p.z, 1.1 + alpineHash(i, 8, 24) * 1.9, i + 80);
  }
  return out;
}

/** 북동쪽 사면의 빙하: t는 위(0)에서 아래(1), v는 가로 -1..1. */
export function glacierPoint(t: number, v: number): RegionPoint {
  const r = 24 + t * 58;
  const ang = -0.66 + Math.sin(t * 3.4) * 0.1 + (v * (5 + t * 7)) / r;
  return { x: Math.cos(ang) * r, z: Math.sin(ang) * r };
}

/** 빙하 덮임 정도 0..1. */
export function glacierAmount(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const t = (r - 24) / 58;
  if (t < -0.1 || t > 1.08) return 0;
  const ang = Math.atan2(z, x);
  const v = Math.abs(((ang + 0.66 - Math.sin(t * 3.4) * 0.1) * r) / (5 + t * 7));
  const end = Math.min(1, Math.max(0, (t + 0.1) * 8)) * Math.min(1, Math.max(0, (1.08 - t) * 8));
  return Math.max(0, Math.min(1, (1.12 - v) * 4)) * end;
}

export const ALPINE_TREES: readonly AlpinePlacement[] = buildTrees();
export const ALPINE_ROCKS: readonly AlpinePlacement[] = buildRocks();
export const ALPINE_ICE: readonly AlpinePlacement[] = buildIce();

/** 산길 바깥쪽 밧줄 난간 구간 [시작, 끝](산길 거리). */
export const ALPINE_ROPE_SPANS: readonly (readonly [number, number])[] = [
  [ALPINE_BRIDGE_S + 8, ALPINE_ICE_ARCH_S - 8],
  [ALPINE_ICE_ARCH_S + 8, ALPINE_SHELTER_S - 20],
  [ALPINE_SHELTER_S + 22, ALPINE_TRAIL_LENGTH - 16],
];
/** 산 쪽도 떨어지는 정상 직전 능선의 안쪽 난간. */
export const ALPINE_RIDGE_SPAN: readonly [number, number] = [402, 426];

function buildColliders(): readonly RegionCollider[] {
  const out: RegionCollider[] = [];
  for (const t of ALPINE_TREES) out.push({ x: t.x, z: t.z, r: 0.42 * t.scale });
  // 이미 비탈로 막힌 곳의 바위와 얼음은 충돌 목록에 넣지 않는다.
  for (const list of [ALPINE_ROCKS, ALPINE_ICE]) {
    for (const o of list) if (alpineSlope(o.x, o.z) < 1.15) out.push({ x: o.x, z: o.z, r: Math.min(2.6, o.scale * 0.8) });
  }
  for (const lamp of ALPINE_LAMPS.slice(0, -1)) out.push({ x: lamp.x, z: lamp.z, r: 0.16 });
  for (const f of ALPINE_ICE_ARCH_FEET) out.push({ x: f.x, z: f.z, r: 1.25 });
  out.push({ x: ALPINE_HUT.x, z: ALPINE_HUT.z, r: 2.8 });
  for (const g of ALPINE_GALLERY) out.push({ x: g.x, z: g.z, r: 0.75 });
  for (const g of ALPINE_GATE_FEET) out.push({ x: g.x, z: g.z, r: 0.7 });
  for (const m of ALPINE_SNOWMEN) out.push({ x: m.x, z: m.z, r: 0.62 * m.scale });
  for (const g of ALPINE_FROZEN_FALL) if (g.k < 4) out.push({ x: g.x, z: g.z, r: 0.7 });
  out.push({ x: ALPINE_CAIRN.x, z: ALPINE_CAIRN.z, r: 1.15 });
  for (const b of ALPINE_REST_BENCHES) out.push({ x: b.x, z: b.z, r: 0.5 });
  for (const [ox, oz] of PAVILION_POSTS) out.push({ x: ALPINE_PAVILION.x + ox, z: ALPINE_PAVILION.z + oz, r: 0.2 });
  out.push({ x: ALPINE_MAST.x, z: ALPINE_MAST.z, r: 0.35 });
  return out;
}

export const PAVILION_POSTS: readonly (readonly [number, number])[] = [
  [-1.7, -1.7],
  [1.7, -1.7],
  [1.7, 1.7],
  [-1.7, 1.7],
];

export const ALPINE_COLLIDERS: readonly RegionCollider[] = buildColliders();

function buildOccluders(): readonly RegionOccluder[] {
  const out: RegionOccluder[] = [];
  for (const t of ALPINE_TREES) if (clearOfTrail(t.x, t.z) < 12) out.push({ x: t.x, z: t.z, radius: 1.3 * t.scale, height: 6 * t.scale, kind: "tree" });
  for (const r of ALPINE_ROCKS) if (clearOfTrail(r.x, r.z) < 10) out.push({ x: r.x, z: r.z, radius: r.scale * 0.95, height: r.scale * 1.5, kind: "wall" });
  for (const f of ALPINE_ICE_ARCH_FEET) out.push({ x: f.x, z: f.z, radius: 1.3, height: 6.5, kind: "wall" });
  out.push({ x: ALPINE_HUT.x, z: ALPINE_HUT.z, radius: 2.7, height: 4.6, kind: "building" });
  for (const g of ALPINE_GALLERY) if (g.k % 2 === 0) out.push({ x: g.x, z: g.z, radius: 1, height: 5, kind: "wall" });
  return out;
}

export const ALPINE_OCCLUDERS: readonly RegionOccluder[] = buildOccluders();
