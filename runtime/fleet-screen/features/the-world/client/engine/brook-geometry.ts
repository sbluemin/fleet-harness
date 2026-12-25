/**
 * 더 월드 시냇물(Brook) 및 목교의 단일 진실 곡선 기하학.
 *
 * `meadow-scene.ts`(3D 지형·수면·목교), `world-projection.ts`(마을·구역 수로 회피),
 * `fishing-controller.ts`(시냇가 낚시 좌표 판정)가 모두 이 모듈을 공유해
 * 지형·물길·다리·낚시 지점이 100% 일치한다.
 */

import { WORLD_BROOK_SPAN_HALF_X } from "./world-scale.js";

export const BROOK_SPAN_HALF_X = WORLD_BROOK_SPAN_HALF_X;

export interface BrookSample {
  readonly centerZ: number;
  readonly halfWidth: number;
}

export interface MutableBrookSample {
  centerZ: number;
  halfWidth: number;
}

const brookScratchA: MutableBrookSample = { centerZ: 0, halfWidth: 0 };
const brookScratchB: MutableBrookSample = { centerZ: 0, halfWidth: 0 };

export interface BrookBridgeSpec {
  readonly id:
    | "east-central"
    | "west-central"
    | "east-mid"
    | "west-mid"
    | "east-outer"
    | "west-outer"
    | "east-far"
    | "west-far";
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly halfSpan: number;
  readonly deckHalfWidth: number;
  readonly walkHalfWidth: number;
  readonly isOuter: boolean;
}

/**
 * 자연스러운 지브리풍 S자 곡류 시냇물 중심선 및 가변 강폭.
 *
 * - 강이 흐르는 전 구간에서 부드러운 S자 곡류(z≈4.1..24.3m)와 완만한 연못 폭을 유지하며
 *   중앙 광장 및 다중 링 사령관 마을 앵커와 여유 간격을 유지한다.
 */
export function brookProfileInto(x: number, out: MutableBrookSample): MutableBrookSample {
  const centerZ = 14.2
    - Math.cos(x * 0.068) * 4.2
    + Math.sin(x * 0.036 + 0.35) * 4.4
    + Math.sin(x * 0.135 - 0.7) * 1.5;

  // 동쪽 큰 만곡 연못(`x≈19.5`) + 서쪽 작은 웅덩이(`x≈-31`), 다리 지점은 건너기 좋게 슬림하게 유지
  const eastPond = Math.exp(-Math.pow((x - 19.5) / 6.2, 2)) * 2.15;
  const westPond = Math.exp(-Math.pow((x + 31.0) / 5.4, 2)) * 1.55;
  const gentleBreath = 0.28 * Math.sin(x * 0.08 + 0.6);
  out.centerZ = centerZ;
  out.halfWidth = Math.max(1.35, 1.55 + eastPond + westPond + gentleBreath);
  return out;
}

export function brookProfile(x: number): BrookSample {
  return brookProfileInto(x, { centerZ: 0, halfWidth: 0 });
}

/**
 * 강기슭까지 포함해 물길이 닿을 수 있는 z 범위. `brookProfileInto`의 진폭을 모두 더한 값보다 넉넉하다.
 * 이 밖에서는 물길 단면을 계산할 필요가 없다.
 */
export const BROOK_REACH_MIN_Z = -7;
export const BROOK_REACH_MAX_Z = 36;

/** 시냇물 중심선의 수치 접선 기울기 `dz/dx` (목교 수직 정렬용). */
export function brookSlope(x: number): number {
  const eps = 0.25;
  brookProfileInto(x + eps, brookScratchA);
  brookProfileInto(x - eps, brookScratchB);
  return (brookScratchA.centerZ - brookScratchB.centerZ) / (eps * 2);
}

function makeBridge(
  id: BrookBridgeSpec["id"],
  x: number,
  isOuter: boolean,
): BrookBridgeSpec {
  const bp = brookProfile(x);
  const slope = brookSlope(x);
  // 다리 진행축(+localZ = (sin(yaw), cos(yaw)))이 강 접선(1, slope)에 정확히 직교하도록 yaw = -atan(slope)
  const yaw = -Math.atan(slope);
  const halfSpan = Math.max(isOuter ? 3.5 : 3.7, bp.halfWidth + 2.05);
  return {
    id,
    x,
    z: bp.centerZ,
    yaw,
    halfSpan,
    deckHalfWidth: isOuter ? 1.55 : 1.75,
    walkHalfWidth: isOuter ? 1.45 : 1.62,
    isOuter,
  };
}

/** 중앙 목교 2기 + 중외곽 목교 2기(x≈±64) + 외곽 산책로 목교 2기(x≈±126) + 순환로 목교 2기(x≈±168), 총 8기. */
export const BROOK_BRIDGES: readonly BrookBridgeSpec[] = [
  makeBridge("east-central", 8.6, false),
  makeBridge("west-central", -11.5, false),
  makeBridge("east-mid", 64.0, true),
  makeBridge("west-mid", -64.0, true),
  makeBridge("east-outer", 126.0, true),
  makeBridge("west-outer", -126.0, true),
  makeBridge("east-far", 168.0, true),
  makeBridge("west-far", -168.0, true),
];

/** 좌표에서 시냇물 중심선까지의 근사 최단 거리(공간 음향·배치 클리어존용). */
export function distanceToBrookEdge(x: number, z: number): number {
  const clampedX = Math.max(-BROOK_SPAN_HALF_X, Math.min(BROOK_SPAN_HALF_X, x));
  const bp = brookProfileInto(clampedX, brookScratchA);
  const dx = x - clampedX;
  const dz = z - bp.centerZ;
  return Math.max(0, Math.hypot(dx, dz) - bp.halfWidth);
}
