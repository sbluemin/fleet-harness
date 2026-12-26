import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import {
  HALF_WIDTH,
  HALL,
  PIER,
  WATER,
  centerV,
  local,
  onDeck,
  shoreDistance,
  shoreRadius,
  waterWillows,
  willows,
} from "../../engine/regions/wetland/marsh-layout.js";

/**
 * 습지 나룻배 좌표 변환, 수면 경계·장애물 판정, 안전한 땅/부두 하차 계산 (0-GC).
 *
 * - 습지는 지역 중심 기준 `(u, v)` 좌표계가 `YAW = PI / 4` 회전되어 있다.
 * - 산책로 상판이 수면과 0.2m 남짓 떨어져 밑으로 지나갈 수 없으므로, 나룻배는
 *   부두가 뻗은 쪽(`v > centerV(u) + HALF_WIDTH`)의 넓은 호수 분지를 다닌다.
 * - 부두 끝 서쪽 모서리(`u = 18.2, v = 21.5`, 반경 1.55m)만 탑승 자리로 써서
 *   나머지 부두 끝 낚시 자리와 산책로 건너편 물수제비 자리를 비워 둔다.
 */

export const WETLAND_BOAT_ACTIVITY_ID = "wetland-boat";
export const WETLAND_BOAT_SPOT_ID = "wetland-boat-pier";
export const WETLAND_BOAT_RIDE_ID = "wetland-boat-ride";
export const WETLAND_BOAT_TRIPS_RECORD_ID = "boat:trips";

export const BOAT_WATER_Y = WATER;

/** 부두 끝 서쪽 모서리 탑승 자리(습지 u, v). */
export const BOAT_BOARD_UV = { u: 18.2, v: 21.5 } as const;
export const BOAT_BOARD_LOCAL = local(BOAT_BOARD_UV.u, BOAT_BOARD_UV.v);
export const BOAT_BOARD_RADIUS = 1.55;

/** 부두 끝 원래 정박 자리(습지 u, v). */
export const BOAT_MOOR_UV = { u: PIER.u, v: PIER.end + 1.86 } as const;
export const BOAT_MOOR_LOCAL = local(BOAT_MOOR_UV.u, BOAT_MOOR_UV.v);

/**
 * 정박 시 뱃머리 방향(월드 yaw).
 * `-u` 방향(정자와 버드나무가 있는 넓은 서쪽 호수)을 바라보도록 `-PI / 4`로 맞춘다.
 * (`dx = (-1 + 0) / sqrt(2) = -0.7071`, `dz = (0 - (-1)) / sqrt(2) = +0.7071` → `atan2(dx, dz) = -PI / 4`).
 */
export const BOAT_MOOR_YAW = -Math.PI / 4;

/**
 * 5점 선체 포락선(중앙·전후반·뱃머리 초롱불·선미).
 * - 선체 길이는 ±4.07m, 뱃머리 초롱불 끝은 +4.13m, 중앙 반폭은 1.44m다.
 * - `offset + deckMargin`이 선수(+3.55 + 0.85 = 4.40m)·선미(3.45 + 0.85 = 4.30m) 모두
 *   실제 외형을 넘어 정면 충돌 시에도 부두·산책로·호안을 뚫지 않는다.
 * - 중앙 `deckMargin = 1.56m`은 정박 자리(`v = PIER.end + 1.86`)에서 0.30m 여유를 남긴다.
 */
interface HullStation {
  readonly offset: number;
  readonly deckMargin: number;
  readonly shoreMargin: number;
  readonly willowMargin: number;
}

const HULL_STATIONS: readonly HullStation[] = [
  { offset: 0, deckMargin: 1.56, shoreMargin: 2.35, willowMargin: 1.56 },
  { offset: 1.9, deckMargin: 1.32, shoreMargin: 2.05, willowMargin: 1.32 },
  { offset: -1.9, deckMargin: 1.32, shoreMargin: 2.05, willowMargin: 1.32 },
  { offset: 3.55, deckMargin: 0.85, shoreMargin: 1.45, willowMargin: 0.85 },
  { offset: -3.45, deckMargin: 0.85, shoreMargin: 1.45, willowMargin: 0.85 },
];
const WATER_WILLOW_ROCK_RADIUS_SCALE = 3.85;
const WATER_WILLOW_ROCK_PAD = 0.85;

const WETLAND_ORIGIN = REGION_PLACEMENTS.wetland;

export interface Vec2Out {
  x: number;
  z: number;
}

export interface UVOut {
  u: number;
  v: number;
}

export interface BoatDismountEnv {
  getGroundHeight(x: number, z: number): number;
  isWalkable(x: number, z: number, radius?: number): boolean;
}

export interface BoatDismountSpot {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

const uvScratch: UVOut = { u: 0, v: 0 };
const worldScratch: Vec2Out = { x: 0, z: 0 };
const slideScratchA: Vec2Out = { x: 0, z: 0 };
const slideScratchB: Vec2Out = { x: 0, z: 0 };

export function worldToMarshUV(wx: number, wz: number, out: UVOut = uvScratch): UVOut {
  const lx = wx - WETLAND_ORIGIN.x;
  const lz = wz - WETLAND_ORIGIN.z;
  out.u = (lx - lz) * Math.SQRT1_2;
  out.v = (lx + lz) * Math.SQRT1_2;
  return out;
}

export function marshUVToWorld(u: number, v: number, out: Vec2Out = worldScratch): Vec2Out {
  out.x = WETLAND_ORIGIN.x + (u + v) * Math.SQRT1_2;
  out.z = WETLAND_ORIGIN.z + (v - u) * Math.SQRT1_2;
  return out;
}

export function getBoatMoorWorld(out: Vec2Out = { x: 0, z: 0 }): Vec2Out {
  return marshUVToWorld(BOAT_MOOR_UV.u, BOAT_MOOR_UV.v, out);
}

export function getBoatBoardWorld(out: Vec2Out = { x: 0, z: 0 }): Vec2Out {
  return marshUVToWorld(BOAT_BOARD_UV.u, BOAT_BOARD_UV.v, out);
}

function isMarshStationNavigable(u: number, v: number, station: HullStation): boolean {
  // 1) 산책로 너머 북서 분지로 건너가지 않도록 부두 쪽(+v) 호수에 머문다.
  if (v < centerV(u) + HALF_WIDTH + station.deckMargin) return false;
  // 2) 호수 기슭 갈대밭·마른 땅 위로 올라타지 않는다.
  if (shoreDistance(u, v) > -station.shoreMargin) return false;
  // 3) 산책로·부두·팔각정자 상판과 겹치지 않는다.
  if (onDeck(u, v, station.deckMargin)) return false;
  // 4) 물속 버드나무 줄기 및 주변 바위·갈대 무리를 피한다.
  for (let i = 0; i < waterWillows.length; i += 1) {
    const [wu, wv, scale] = waterWillows[i]!;
    const minDist = station.willowMargin + WATER_WILLOW_ROCK_PAD + WATER_WILLOW_ROCK_RADIUS_SCALE * scale;
    const du = u - wu;
    const dv = v - wv;
    if (du * du + dv * dv < minDist * minDist) return false;
  }
  return true;
}

/** 선체 중심(wx, wz)과 뱃머리 각도(yaw)에서 5개 포락선 지점이 모두 안전 수면 위인지 판정한다. */
export function isBoatHullClear(wx: number, wz: number, yaw: number): boolean {
  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);
  for (let i = 0; i < HULL_STATIONS.length; i += 1) {
    const station = HULL_STATIONS[i]!;
    const sx = wx + sinY * station.offset;
    const sz = wz + cosY * station.offset;
    worldToMarshUV(sx, sz, uvScratch);
    if (!isMarshStationNavigable(uvScratch.u, uvScratch.v, station)) return false;
  }
  return true;
}

/**
 * 이동 후보 좌표를 호수 경계·부두·산책로·물속 버드나무에 맞춰 부드럽게 슬라이딩 보정한다.
 * 반환값 `hit`: 경계에 닿아 일부 또는 전부가 막혔으면 `true`.
 */
export function resolveBoatMove(
  curX: number,
  curZ: number,
  nextX: number,
  nextZ: number,
  yaw: number,
  out: Vec2Out,
): boolean {
  if (isBoatHullClear(nextX, nextZ, yaw)) {
    out.x = nextX;
    out.z = nextZ;
    return false;
  }

  // 습지 (u, v) 축 분리 슬라이딩으로 부두·산책로·호안을 매끄럽게 따라 미끄러진다.
  const curUV = worldToMarshUV(curX, curZ, { u: 0, v: 0 });
  const nextUV = worldToMarshUV(nextX, nextZ, { u: 0, v: 0 });

  marshUVToWorld(nextUV.u, curUV.v, slideScratchA);
  const canU = isBoatHullClear(slideScratchA.x, slideScratchA.z, yaw);

  marshUVToWorld(curUV.u, nextUV.v, slideScratchB);
  const canV = isBoatHullClear(slideScratchB.x, slideScratchB.z, yaw);

  if (canU && canV) {
    const du = Math.abs(nextUV.u - curUV.u);
    const dv = Math.abs(nextUV.v - curUV.v);
    if (du >= dv) {
      out.x = slideScratchA.x;
      out.z = slideScratchA.z;
    } else {
      out.x = slideScratchB.x;
      out.z = slideScratchB.z;
    }
    return true;
  }
  if (canU) {
    out.x = slideScratchA.x;
    out.z = slideScratchA.z;
    return true;
  }
  if (canV) {
    out.x = slideScratchB.x;
    out.z = slideScratchB.z;
    return true;
  }

  // 이분 탐색으로 닿기 직전까지 전진.
  let lo = 0;
  let hi = 1;
  let bestX = curX;
  let bestZ = curZ;
  for (let i = 0; i < 4; i += 1) {
    const mid = (lo + hi) * 0.5;
    const tx = curX + (nextX - curX) * mid;
    const tz = curZ + (nextZ - curZ) * mid;
    if (isBoatHullClear(tx, tz, yaw)) {
      bestX = tx;
      bestZ = tz;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  out.x = bestX;
  out.z = bestZ;
  return true;
}

/**
 * 제자리 선회 시 선수·선미가 부두나 기슭에 걸리지 않도록 회전각을 보정한다.
 * 부두 바로 옆에서 뱃머리를 돌릴 때 살짝 밀려나며 회전이 막히지 않게 돕는다.
 */
export function resolveBoatYaw(
  x: number,
  z: number,
  curYaw: number,
  nextYaw: number,
  outPos: Vec2Out,
): number {
  outPos.x = x;
  outPos.z = z;
  if (isBoatHullClear(x, z, nextYaw)) return nextYaw;

  // 부두·호안에서 바깥쪽으로 살짝 밀어 선회 공간을 확보한다.
  const uv = worldToMarshUV(x, z, { u: 0, v: 0 });
  const pushDirs: readonly (readonly [number, number])[] = [
    [0, 0.5],
    [-0.5, 0.35],
    [0.5, 0.35],
    [0, 0.95],
    [-0.85, 0.65],
    [0.85, 0.65],
    [0, -0.5],
    [-0.5, -0.35],
    [0.5, -0.35],
  ];
  for (let i = 0; i < pushDirs.length; i += 1) {
    const [du, dv] = pushDirs[i]!;
    marshUVToWorld(uv.u + du, uv.v + dv, slideScratchA);
    if (isBoatHullClear(slideScratchA.x, slideScratchA.z, nextYaw)) {
      outPos.x = slideScratchA.x;
      outPos.z = slideScratchA.z;
      return nextYaw;
    }
  }
  return curYaw;
}

function isClearOfWillows(u: number, v: number): boolean {
  for (let i = 0; i < willows.length; i += 1) {
    const w = willows[i]!;
    const minR = 1.35 * w.scale + 0.9;
    const du = u - w.u;
    const dv = v - w.v;
    if (du * du + dv * dv < minR * minR) return false;
  }
  return true;
}

/**
 * 어디서 하차하더라도(직접 내리기·월드 나가기·재우기 포함) 항상 가장 가까운
 * 걸을 수 있는 마른 땅이나 부두·산책로 위로 돌려보낸다.
 */
export function resolveSafeBoatDismount(
  boatX: number,
  boatZ: number,
  env?: BoatDismountEnv | null,
): BoatDismountSpot {
  const boatUV = worldToMarshUV(boatX, boatZ, { u: 0, v: 0 });
  const pierSpot = getBoatBoardWorld({ x: 0, z: 0 });

  let bestX = pierSpot.x;
  let bestZ = pierSpot.z;
  let bestScore = Math.hypot(pierSpot.x - boatX, pierSpot.z - boatZ) - 2.2;
  let foundVerified = false;

  const canWalk = (wx: number, wz: number, requireDryLand: boolean): boolean => {
    if (!env) return true;
    if (!env.isWalkable(wx, wz, 0.6)) return false;
    if (requireDryLand && env.getGroundHeight(wx, wz) < WATER + 0.14) return false;
    return true;
  };

  if (canWalk(pierSpot.x, pierSpot.z, false)) {
    foundVerified = true;
  }

  // 1) 부두 끝 중앙 후보 (탑승 자리보다 가까울 때만)
  const pierMid = marshUVToWorld(PIER.u, PIER.end - 2.2, { x: 0, z: 0 });
  if (canWalk(pierMid.x, pierMid.z, false)) {
    const d = Math.hypot(pierMid.x - boatX, pierMid.z - boatZ);
    if (!foundVerified || d < bestScore) {
      bestX = pierMid.x;
      bestZ = pierMid.z;
      bestScore = d;
      foundVerified = true;
    }
  }

  // 2) 가장 가까운 호수 외곽 마른 땅 후보 (물가 너머 shoreDistance >= 2.2)
  const baseAngle = Math.atan2(boatUV.v, boatUV.u);
  const angleOffsets = [0, 0.08, -0.08, 0.16, -0.16, 0.26, -0.26] as const;
  const bankOffsets = [3.0, 4.6, 6.4] as const;
  for (let ai = 0; ai < angleOffsets.length; ai += 1) {
    const a = baseAngle + angleOffsets[ai]!;
    const sr = shoreRadius(a);
    for (let bi = 0; bi < bankOffsets.length; bi += 1) {
      const r = sr + bankOffsets[bi]!;
      const cu = Math.cos(a) * r;
      const cv = Math.sin(a) * r;
      if (shoreDistance(cu, cv) < 2.2) continue;
      if (!isClearOfWillows(cu, cv)) continue;
      const wp = marshUVToWorld(cu, cv, { x: 0, z: 0 });
      if (!canWalk(wp.x, wp.z, true)) continue;
      const d = Math.hypot(wp.x - boatX, wp.z - boatZ);
      if (!foundVerified || d < bestScore) {
        bestX = wp.x;
        bestZ = wp.z;
        bestScore = d;
        foundVerified = true;
      }
      break;
    }
  }

  // 3) 가장 가까운 산책로 상판 후보 (팔각정자 난간 구간 제외)
  const clampedU = Math.max(-46, Math.min(46, boatUV.u));
  const deckSamples = [clampedU, clampedU - 5, clampedU + 5] as const;
  for (let i = 0; i < deckSamples.length; i += 1) {
    const du = Math.max(-48, Math.min(48, deckSamples[i]!));
    // 정자 기둥·난간 경계 바로 위는 피하고 정자 중앙(-11)이나 바깥 산책로를 고른다.
    if (Math.abs(du - HALL.u) > 3.2 && Math.abs(du - HALL.u) < 8.0) continue;
    const dv = centerV(du);
    const wp = marshUVToWorld(du, dv, { x: 0, z: 0 });
    if (!canWalk(wp.x, wp.z, false)) continue;
    const d = Math.hypot(wp.x - boatX, wp.z - boatZ);
    if (!foundVerified || d < bestScore) {
      bestX = wp.x;
      bestZ = wp.z;
      bestScore = d;
      foundVerified = true;
    }
  }

  // 내린 뒤 호수 쪽을 자연스럽게 바라보도록 각도를 맞춘다.
  const lookDx = boatX - bestX;
  const lookDz = boatZ - bestZ;
  const yaw = Math.hypot(lookDx, lookDz) > 0.25 ? Math.atan2(lookDx, lookDz) : BOAT_MOOR_YAW;

  return { x: bestX, z: bestZ, yaw };
}
