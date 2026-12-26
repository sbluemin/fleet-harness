/**
 * 고산 눈썰매 경로·안전 차로·서쪽 나무 활강로 기하 정의(three 없음).
 *
 * - 모든 지역 좌표는 고산 중심(`ALPINE_CENTER_X = -370, ALPINE_CENTER_Z = 0`) 기준이며
 *   `toWorldAlpine`로 월드 좌표로 변환한다.
 * - 산길 차로는 등불(`ALPINE_LAMPS`), 눈사람(`ALPINE_SNOWMEN`), 돌탑(`ALPINE_CAIRN` 및 94b69955 돌탑 구역),
 *   얼음 문 기둥, 나무다리 난간, 좁은 능선 난간을 여유 폭과 함께 회피하도록 계산한다.
 */

import {
  ALPINE_CAIRN_S,
  ALPINE_COLLIDERS,
  ALPINE_ICE_ARCH_S,
  ALPINE_SHELTER_S,
  ALPINE_SNOWMEN,
  besideTrail,
} from "../../engine/regions/alpine/alpine-layout.js";
import {
  ALPINE_BRIDGE_HALF_WIDTH,
  ALPINE_BRIDGE_S,
  ALPINE_CENTER_X,
  ALPINE_CENTER_Z,
  ALPINE_TRAIL_LENGTH,
  alpineGroundHeight,
  sampleAlpineTrail,
} from "../../engine/regions/alpine/alpine-terrain.js";

export const ALPINE_SLED_ACTIVITY_ID = "alpine-sled";
export const ALPINE_SLED_RIDE_ID = "alpine-sled:ride";

export const SLED_SUMMIT_SPOT_ID = "alpine-sled:summit";
export const SLED_SHELTER_SPOT_ID = "alpine-sled:shelter";

/** 썰매 본체 반폭(m). 차로 여유 계산에 사용한다. */
export const SLED_HALF_WIDTH = 0.48;
/** 썰매 날 바닥 대비 방석 위 플레이어 착석 높이(m, `WorldRidePose.seatHeight`로 전달). */
export const SLED_SEAT_HEIGHT_OFFSET = 0.30;

export const SLED_RECORD_BEST_SCORE = "sled:best";
export const SLED_RECORD_RUNS = "sled:runs";
export const SLED_RECORD_SUMMIT_TRAIL_BEST_DS = "sled:summit_trail_best_ds";
export const SLED_RECORD_SUMMIT_CHUTE_BEST_DS = "sled:summit_chute_best_ds";
export const SLED_RECORD_SHELTER_CHUTE_BEST_DS = "sled:shelter_chute_best_ds";
export const SLED_RECORD_SHELTER_TRAIL_BEST_DS = "sled:shelter_trail_best_ds";

export type SledRouteId = "summit-trail" | "summit-chute" | "shelter-chute" | "shelter-trail";
export type SledLaunchKind = "summit" | "shelter";

/** 정상 출발대 산길 거리(전망대 돌바닥 중앙을 비운 남쪽 들머리). */
export const SLED_SUMMIT_START_S = 440;
/** 대피소 출발대 산길 거리(대피소 앞 넓은 서쪽 선반). */
export const SLED_SHELTER_START_S = 276;
/** 산길 본선 도착선(산기슭 들머리 돌기둥 문). */
export const SLED_TRAIL_FINISH_S = 18;
/** 대피소 갈림길(서쪽 활강로 분기) 중심 산길 거리. */
export const SLED_FORK_S = 271;
/** 갈림길 진입 판정 구간 [하한, 상한]. */
export const SLED_FORK_CAPTURE_MIN_S = 266.5;
export const SLED_FORK_CAPTURE_MAX_S = 277.5;
/** 갈림길 안내 배너가 켜지는 접근 구간. */
export const SLED_FORK_HINT_MAX_S = 304;
/** 서쪽 활강로 진입이 결정되는 가로 경계(음수 = 왼쪽/서쪽 바깥). */
export const SLED_FORK_CHUTE_SIDE_THRESHOLD = -1.45;

export interface SledRouteMeta {
  readonly id: SledRouteId;
  readonly launch: SledLaunchKind;
  readonly startS: number;
  readonly startSide: number;
  readonly prefersChute: boolean;
  readonly alternateRouteId: SledRouteId;
  readonly bestRecordKey: string;
}

export const SLED_ROUTES: Readonly<Record<SledRouteId, SledRouteMeta>> = {
  "summit-trail": {
    id: "summit-trail",
    launch: "summit",
    startS: SLED_SUMMIT_START_S,
    startSide: 0.2,
    prefersChute: false,
    alternateRouteId: "summit-chute",
    bestRecordKey: SLED_RECORD_SUMMIT_TRAIL_BEST_DS,
  },
  "summit-chute": {
    id: "summit-chute",
    launch: "summit",
    startS: SLED_SUMMIT_START_S,
    startSide: -0.2,
    prefersChute: true,
    alternateRouteId: "summit-trail",
    bestRecordKey: SLED_RECORD_SUMMIT_CHUTE_BEST_DS,
  },
  "shelter-chute": {
    id: "shelter-chute",
    launch: "shelter",
    startS: SLED_SHELTER_START_S,
    startSide: -2.4,
    prefersChute: true,
    alternateRouteId: "shelter-trail",
    bestRecordKey: SLED_RECORD_SHELTER_CHUTE_BEST_DS,
  },
  "shelter-trail": {
    id: "shelter-trail",
    launch: "shelter",
    startS: SLED_SHELTER_START_S,
    startSide: 0.4,
    prefersChute: false,
    alternateRouteId: "shelter-chute",
    bestRecordKey: SLED_RECORD_SHELTER_TRAIL_BEST_DS,
  },
};

export function routesForLaunch(launch: SledLaunchKind): readonly SledRouteMeta[] {
  return launch === "summit"
    ? [SLED_ROUTES["summit-trail"], SLED_ROUTES["summit-chute"]]
    : [SLED_ROUTES["shelter-chute"], SLED_ROUTES["shelter-trail"]];
}

export function toWorldAlpine(lx: number, lz: number): { readonly x: number; readonly z: number } {
  return { x: ALPINE_CENTER_X + lx, z: ALPINE_CENTER_Z + lz };
}

export function toLocalAlpine(wx: number, wz: number): { readonly lx: number; readonly lz: number } {
  return { lx: wx - ALPINE_CENTER_X, lz: wz - ALPINE_CENTER_Z };
}

/** 출발대 3D 소품과 상호작용 자리(지역 좌표). */
export const SLED_SUMMIT_DOCK = besideTrail(SLED_SUMMIT_START_S + 2.5, 3.0);
export const SLED_SHELTER_DOCK = besideTrail(SLED_SHELTER_START_S + 2.0, -4.4);

export interface TrailCorridor {
  /** 바깥(왼쪽, 음수) 허용 한계(썰매 중심 기준). */
  readonly minSide: number;
  /** 안쪽(오른쪽, 양수) 허용 한계(썰매 중심 기준). */
  readonly maxSide: number;
  /** 자연스러운 주행 권장선(돌탑·눈사람 회피선 포함). */
  readonly idealSide: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothWindow(s: number, start: number, peakStart: number, peakEnd: number, end: number): number {
  if (s <= start || s >= end) return 0;
  if (s >= peakStart && s <= peakEnd) return 1;
  const t = s < peakStart ? (s - start) / (peakStart - start) : (end - s) / (end - peakEnd);
  return t * t * (3 - 2 * t);
}

/**
 * 산길 거리 `s`에서 썰매 중심이 안전하게 지날 수 있는 가로 차로 `[minSide, maxSide]`와 권장선.
 *
 * - 바깥쪽 등불(`-(hw - 0.35)`, r=0.16)과 밧줄 난간을 피해 기본 바깥 여유를 `0.85 + SLED_HALF_WIDTH` 이상 확보한다.
 * - `ALPINE_CAIRN`(s=134, side=-2.9, r=1.15) 및 돌탑(94b69955) 작업 구역(s=120..148 바깥 절반)은
 *   차로를 안쪽(`minSide >= +0.85`, `idealSide ≈ +1.95`)으로 옮겨 완전히 비킨다.
 * - `ALPINE_SNOWMEN`(s=318..322.6, side=+2.2..+2.9) 구간은 안쪽 한계를 `+0.82`로 제한하고
 *   s=320 바깥 등불(`side=-2.24`)과도 0.9m 이상 띄운 `[-1.18, +0.82]`로 통과한다.
 * - 나무다리(s=72, 반폭 1.8m), 얼음 문(s=195.1, 기둥 안쪽 ±2.2m), 좁은 능선(s=402..426)을 매끄럽게 좁혀 통과한다.
 */
export function sampleTrailCorridor(s: number): TrailCorridor {
  const clampedS = clamp(s, 0, ALPINE_TRAIL_LENGTH);
  const p = sampleAlpineTrail(clampedS);
  // 등불 기둥이 바깥 -(hw - 0.35)에 서 있으므로 바깥 여유를 더 넉넉히 잡는다.
  const outerClearance = 0.35 + 0.16 + SLED_HALF_WIDTH + 0.36; // 1.35m from outer trail rim
  const innerClearance = SLED_HALF_WIDTH + 0.42; // 0.90m from inner mountain wall

  let minSide = -(p.halfWidth - outerClearance);
  let maxSide = p.halfWidth - innerClearance;
  let idealSide = 0;

  // 1) 나무다리 (s = 72, halfWidth = 1.8m)
  const bridgeW = smoothWindow(clampedS, ALPINE_BRIDGE_S - 11, ALPINE_BRIDGE_S - 4.5, ALPINE_BRIDGE_S + 4.5, ALPINE_BRIDGE_S + 11);
  if (bridgeW > 0) {
    const bridgeLimit = ALPINE_BRIDGE_HALF_WIDTH - SLED_HALF_WIDTH - 0.42; // 0.90m
    minSide = Math.max(minSide, -bridgeLimit * bridgeW + minSide * (1 - bridgeW));
    maxSide = Math.min(maxSide, bridgeLimit * bridgeW + maxSide * (1 - bridgeW));
  }

  // 2) 돌탑 구역 (s = 134, 바깥쪽 side = -2.9, 반경 1.15 + 94b69955 돌탑 여유)
  const cairnW = smoothWindow(clampedS, ALPINE_CAIRN_S - 18, ALPINE_CAIRN_S - 9, ALPINE_CAIRN_S + 9, ALPINE_CAIRN_S + 18);
  if (cairnW > 0) {
    minSide = Math.max(minSide, -0.4 + 1.35 * cairnW); // 피크에서 +0.95 이상(돌탑 중심과 3.85m+ 이격)
    idealSide += 1.95 * cairnW;
  }

  // 3) 얼음 문 (s = 195.1, 기둥 안쪽 가장자리 ±2.20m)
  const archW = smoothWindow(clampedS, ALPINE_ICE_ARCH_S - 10, ALPINE_ICE_ARCH_S - 4, ALPINE_ICE_ARCH_S + 4, ALPINE_ICE_ARCH_S + 10);
  if (archW > 0) {
    const archLimit = 1.05;
    minSide = Math.max(minSide, -archLimit * archW + minSide * (1 - archW));
    maxSide = Math.min(maxSide, archLimit * archW + maxSide * (1 - archW));
  }

  // 4) 대피소 통나무집(s = 275.7, 안쪽 side = +5.4, 반경 2.8m → 안쪽 가장자리 +2.6m)
  const shelterW = smoothWindow(clampedS, ALPINE_SHELTER_S - 16, ALPINE_SHELTER_S - 6, ALPINE_SHELTER_S + 6, ALPINE_SHELTER_S + 16);
  if (shelterW > 0) {
    maxSide = Math.min(maxSide, 1.55 * shelterW + maxSide * (1 - shelterW));
    // 서쪽 활강로 갈림길 구간에서는 바깥(왼쪽) 진입 여유를 넓혀 둔다(등불·난간 없음).
    minSide = Math.min(minSide, -(p.halfWidth - 1.35) * shelterW + minSide * (1 - shelterW));
  }

  // 4b) 대피소 하단 본선 진입 아치(s = 260) — 기둥(±2.6m) 안쪽으로 부드럽게 유도
  const mainGateW = smoothWindow(clampedS, 253, 257, 263, 266);
  if (mainGateW > 0) {
    minSide = Math.max(minSide, -1.75 * mainGateW + minSide * (1 - mainGateW));
    maxSide = Math.min(maxSide, 1.75 * mainGateW + maxSide * (1 - mainGateW));
  }

  // 5) 눈사람 셋 (s = 318..322.6, 안쪽 side = +2.2..+2.9) + s=320 등불(바깥 side = -2.24)
  const snowmenW = smoothWindow(clampedS, 309, 315, 326, 332);
  if (snowmenW > 0) {
    // 눈사람 안쪽 가장자리(+1.67)와 등불 바깥 가장자리(-2.08) 사이 안전한 중앙·바깥 차로
    maxSide = Math.min(maxSide, 0.78 * snowmenW + maxSide * (1 - snowmenW));
    minSide = Math.max(minSide, -1.16 * snowmenW + minSide * (1 - snowmenW));
    idealSide += -0.24 * snowmenW;
  }

  // 6) 남쪽 쉼터 의자 (s = 380, 바깥 side = -3.0, 반경 0.5m)
  const restW = smoothWindow(clampedS, 369, 375, 385, 391);
  if (restW > 0) {
    minSide = Math.max(minSide, -1.55 * restW + minSide * (1 - restW));
    idealSide += 0.45 * restW;
  }

  // 7) 정상 직전 좁은 능선 (s = 402..426, 양쪽 난간 + s=422 바깥 등불)
  const ridgeW = smoothWindow(clampedS, 396, 402, 426, 432);
  if (ridgeW > 0) {
    minSide = Math.max(minSide, -0.88 * ridgeW + minSide * (1 - ridgeW));
    maxSide = Math.min(maxSide, 0.92 * ridgeW + maxSide * (1 - ridgeW));
  }

  // 8) 정상 출발 아치(s = 440, 기둥 ±2.6m) — 출발대·기둥 안쪽으로 유지
  const summitGateW = smoothWindow(clampedS, 435, 438, 444, 449);
  if (summitGateW > 0) {
    minSide = Math.max(minSide, -1.65 * summitGateW + minSide * (1 - summitGateW));
    maxSide = Math.min(maxSide, 1.55 * summitGateW + maxSide * (1 - summitGateW));
  }

  // 폭이 좁아져도 역전되지 않게 보정
  if (minSide > maxSide) {
    const mid = (minSide + maxSide) * 0.5;
    minSide = mid - 0.15;
    maxSide = mid + 0.15;
  }

  return {
    minSide,
    maxSide,
    idealSide: clamp(idealSide, minSide + 0.1, maxSide - 0.1),
  };
}

/**
 * 산길 거리 `s`, 가로 `side`(+안쪽/-바깥쪽)의 지역 좌표와 **내려가는 방향** 단위 벡터.
 * 내려갈 때는 `s`가 줄어들므로 진행 방향은 `(-dirX, -dirZ)`다.
 */
export function sampleDownhillTrailPoint(s: number, side: number): {
  readonly lx: number;
  readonly lz: number;
  readonly y: number;
  readonly fwdX: number;
  readonly fwdZ: number;
  readonly yaw: number;
  readonly grade: number;
  readonly rightX: number;
  readonly rightZ: number;
} {
  const clampedS = clamp(s, 0, ALPINE_TRAIL_LENGTH);
  const p = sampleAlpineTrail(clampedS);
  const pos = besideTrail(clampedS, side);
  const fwdX = -p.dirX;
  const fwdZ = -p.dirZ;
  // 내려가는 방향 기준 오른쪽(+side = 안쪽 산 쪽) 단위 벡터
  const inwardProbe = besideTrail(clampedS, 1);
  const rx = inwardProbe.x - p.x;
  const rz = inwardProbe.z - p.z;
  const rLen = Math.hypot(rx, rz) || 1;
  // 내리막 경사: 양수일수록 아래로 떨어지는 급경사
  const aheadS = Math.max(0, clampedS - 1.5);
  const behindS = Math.min(ALPINE_TRAIL_LENGTH, clampedS + 1.5);
  const dy = sampleAlpineTrail(behindS).y - sampleAlpineTrail(aheadS).y;
  const ds = Math.max(0.5, behindS - aheadS);
  return {
    lx: pos.x,
    lz: pos.z,
    y: p.y,
    fwdX,
    fwdZ,
    yaw: Math.atan2(fwdX, fwdZ),
    grade: dy / ds,
    rightX: rx / rLen,
    rightZ: rz / rLen,
  };
}

// ─── 서쪽 나무 활강로 (대피소 갈림길 → 서쪽 들판) ─────────────────────────

/** 활강로 수평 구간: 데크 출발(-75.0) → 활강 끝(-114.5) → 들판 완주 아치(-121.0). */
export const CHUTE_DECK_START_X = -75.0;
export const CHUTE_DECK_END_X = -114.5;
export const CHUTE_FINISH_X = -121.0;
export const CHUTE_START_Z = -1.0;
export const CHUTE_DECK_END_Z = -4.4;
export const CHUTE_FINISH_Z = -5.0;
export const CHUTE_HALF_WIDTH = 1.65;
export const CHUTE_SAFE_LATERAL = CHUTE_HALF_WIDTH - SLED_HALF_WIDTH - 0.27; // 0.90m

/** 활강로 완주 아치 거리(m, 대피소 데크 진입~서쪽 들판 완주 아치). */
export const CHUTE_TOTAL_LENGTH = 58.0;
/** 완주 아치 통과 후 기둥을 완전히 벗어나 감속 정지할 수 있는 여유 활주 끝 거리(m). */
export const CHUTE_RUNOUT_LENGTH = 67.5;
/** 목재 활강로가 지면에 닿는 시점(m, 이후는 평탄 들판 감속 구간). */
export const CHUTE_LANDING_DIST = 51.0;

export interface ChuteSample {
  readonly lx: number;
  readonly lz: number;
  readonly y: number;
  readonly fwdX: number;
  readonly fwdZ: number;
  readonly rightX: number;
  readonly rightZ: number;
  readonly yaw: number;
  readonly grade: number;
  /** 목재 활강로 위(true)인지 착지 후 평탄 들판(false)인지. */
  readonly onTrestle: boolean;
}

function evalChuteCenter(dist: number): { readonly lx: number; readonly lz: number; readonly y: number; readonly onTrestle: boolean } {
  const d = clamp(dist, 0, CHUTE_RUNOUT_LENGTH);
  if (d <= CHUTE_LANDING_DIST) {
    const u = d / CHUTE_LANDING_DIST;
    const lx = CHUTE_DECK_START_X + (CHUTE_DECK_END_X - CHUTE_DECK_START_X) * u;
    const lz = CHUTE_START_Z + (CHUTE_DECK_END_Z - CHUTE_START_Z) * u + Math.sin(u * Math.PI) * 1.6;
    // u <= 0.12까지는 대피소 선반 위 평탄 진입 데크, 이후 3차 S곡선으로 절벽 암반 위를 여유 있게 넘어 착지한다.
    const tDrop = u <= 0.12 ? 0 : (u - 0.12) / 0.88;
    const drop = tDrop * tDrop * (3 - 2 * tDrop);
    const y = 37.3 * (1 - drop) + 0.62 * drop;
    return { lx, lz, y, onTrestle: true };
  }
  // 착지점(-114.5, -4.4)에서 완주 아치(-121.0, -5.0)를 지나 평탄 들판 여유 활주 구간까지 같은 방향으로 이어진다.
  const v = (d - CHUTE_LANDING_DIST) / (CHUTE_TOTAL_LENGTH - CHUTE_LANDING_DIST);
  const lx = CHUTE_DECK_END_X + (CHUTE_FINISH_X - CHUTE_DECK_END_X) * v;
  const lz = CHUTE_DECK_END_Z + (CHUTE_FINISH_Z - CHUTE_DECK_END_Z) * v;
  const y = 0.62 + (alpineGroundHeight(lx, lz, 0.56) - 0.62) * Math.min(1, v * 2);
  return { lx, lz, y, onTrestle: false };
}

export function sampleChutePoint(dist: number, lateral = 0): ChuteSample {
  const d = clamp(dist, 0, CHUTE_RUNOUT_LENGTH);
  const c = evalChuteCenter(d);
  // 구간 끝에서도 ahead !== behind 를 보장해 진행 방향 yaw가 0으로 꺾이지 않게 한다.
  const aheadDist = Math.min(CHUTE_RUNOUT_LENGTH, Math.max(1.6, d + 0.8));
  const behindDist = Math.max(0, Math.min(CHUTE_RUNOUT_LENGTH - 1.6, d - 0.8));
  const ahead = evalChuteCenter(aheadDist);
  const behind = evalChuteCenter(behindDist);
  const dx = ahead.lx - behind.lx;
  const dz = ahead.lz - behind.lz;
  const horiz = Math.hypot(dx, dz) || 1;
  const fwdX = dx / horiz;
  const fwdZ = dz / horiz;
  // 진행 방향 기준 오른쪽 벡터: fwd × up = (-fwdZ, 0, fwdX)
  const rightX = -fwdZ;
  const rightZ = fwdX;
  const grade = (behind.y - ahead.y) / horiz;
  const clampedLat = clamp(lateral, -CHUTE_SAFE_LATERAL, CHUTE_SAFE_LATERAL);
  return {
    lx: c.lx + rightX * clampedLat,
    lz: c.lz + rightZ * clampedLat,
    y: c.y,
    fwdX,
    fwdZ,
    rightX,
    rightZ,
    yaw: Math.atan2(fwdX, fwdZ),
    grade,
    onTrestle: c.onTrestle,
  };
}

// ─── 통과 깃발(슬라롬 게이트) ─────────────────────────────────────────────

export interface SledGateSpec {
  readonly id: string;
  readonly mode: "trail" | "chute";
  /** trail이면 산길 거리 `s`, chute이면 활강로 거리 `dist`. */
  readonly at: number;
  readonly side: number;
  readonly tone: "blue" | "red";
}

export const SLED_GATES: readonly SledGateSpec[] = [
  // 상단 산길 (정상 → 대피소)
  { id: "ridge-gate", mode: "trail", at: 408, side: 0, tone: "blue" },
  { id: "rest-gate", mode: "trail", at: 374, side: 0.5, tone: "blue" },
  { id: "snowman-clear-gate", mode: "trail", at: 320, side: -0.25, tone: "blue" },
  { id: "shelter-approach", mode: "trail", at: 288, side: -0.4, tone: "blue" },
  // 하단 산길 본선 (대피소 → 산기슭)
  { id: "gallery-gate", mode: "trail", at: 230, side: 0, tone: "blue" },
  { id: "arch-gate", mode: "trail", at: 195, side: 0, tone: "blue" },
  { id: "cairn-inner-gate", mode: "trail", at: 134, side: 1.95, tone: "blue" },
  { id: "bridge-gate", mode: "trail", at: 72, side: 0, tone: "blue" },
  // 서쪽 활강로 (대피소 갈림길 → 서쪽 들판)
  { id: "chute-entry", mode: "chute", at: 7, side: 0, tone: "red" },
  { id: "chute-mid", mode: "chute", at: 28, side: 0, tone: "red" },
  { id: "chute-landing", mode: "chute", at: 49, side: 0, tone: "red" },
];

/** 테스트·안전 검증용: 주어진 지역 좌표가 기존 고산 충돌체·눈사람·돌탑과 유지하는 최소 이격(m). */
export function measureAlpineObstacleClearance(lx: number, lz: number): {
  readonly minColliderGap: number;
  readonly minSnowmanGap: number;
  readonly cairnGap: number;
} {
  let minColliderGap = Number.POSITIVE_INFINITY;
  for (const col of ALPINE_COLLIDERS) {
    const gap = Math.hypot(lx - col.x, lz - col.z) - col.r;
    if (gap < minColliderGap) minColliderGap = gap;
  }
  let minSnowmanGap = Number.POSITIVE_INFINITY;
  for (const man of ALPINE_SNOWMEN) {
    const gap = Math.hypot(lx - man.x, lz - man.z) - 0.62 * man.scale;
    if (gap < minSnowmanGap) minSnowmanGap = gap;
  }
  const cairn = besideTrail(ALPINE_CAIRN_S, -2.9);
  const cairnGap = Math.hypot(lx - cairn.x, lz - cairn.z) - 1.15;
  return { minColliderGap, minSnowmanGap, cairnGap };
}
