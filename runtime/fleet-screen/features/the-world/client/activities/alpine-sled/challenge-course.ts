/**
 * 눈썰매 도전 3단계의 코스 배치와 규칙(three 없음).
 *
 * 자리는 산길 거리 `s`(내려갈수록 줄어든다)와 차로 비율 `u`(-1 바깥 .. +1 안쪽)로 적는다.
 * 좁은 능선·다리에는 뛰어넘는 장애물만, 넓은 턱에는 옆으로 피하는 장애물만 둔다.
 */

import { besideTrail } from "../../engine/regions/alpine/alpine-layout.js";
import { sampleTrailCorridor } from "./sled-courses.js";

export type SledTier = 1 | 2 | 3;

/** 정상 전망대 가장자리의 도전 비석. 여기서 단계를 고른다. */
export const SLED_CHALLENGE_SPOT_ID = "alpine-sled:challenge";
export const CHALLENGE_MONUMENT = besideTrail(446.5, -4.1);

export const CHALLENGE_START_S = 438;
/** 다리를 건너자마자. 이보다 아래는 눈이 끝나고 풀밭이 시작된다. */
export const CHALLENGE_FINISH_S = 64;
/** 문 중심에서 깃발 기둥까지의 거리(m). 썰매 중심이 이 안을 지나야 통과다. */
export const GATE_HALF_WIDTH = 1.34;

export type HazardKind = "snowball" | "boulder" | "crevasse" | "cornice";

export interface ChallengeGate {
  readonly s: number;
  readonly lateral: number;
}

export interface ChallengeHazard {
  readonly kind: HazardKind;
  readonly s: number;
  readonly lateral: number;
  /** 옆으로 구르는 눈덩이가 끝나는 자리. 나머지는 `lateral`과 같다. */
  readonly toLateral: number;
  /** 부딪히는 반지름(m). 갈라진 틈은 길이의 절반. */
  readonly radius: number;
}

export interface ChallengeIce {
  /** 위쪽(먼저 닿는) 끝과 아래쪽 끝. */
  readonly from: number;
  readonly to: number;
}

export interface ChallengeStar {
  readonly s: number;
  readonly lateral: number;
  /** 점프대·홉으로만 닿는 높이(m). 0이면 길 위. */
  readonly height: number;
}

export interface ChallengeRamp {
  readonly s: number;
  readonly lateral: number;
}

export interface ChallengeGust {
  readonly from: number;
  readonly to: number;
  /** 옆으로 미는 가속도(m/s²). 음수면 골짜기 쪽. */
  readonly push: number;
}

export interface ChallengeCourse {
  readonly tier: SledTier;
  readonly hearts: number;
  readonly timeLimitSec: number;
  readonly cruise: number;
  readonly tuck: number;
  readonly gates: readonly ChallengeGate[];
  readonly hazards: readonly ChallengeHazard[];
  readonly ice: readonly ChallengeIce[];
  readonly ramps: readonly ChallengeRamp[];
  readonly stars: readonly ChallengeStar[];
  readonly gusts: readonly ChallengeGust[];
  /** 눈사태. 없으면 쫓기지 않는다. `gap`이 벌릴 수 있는 가장 먼 거리라 늘 등 뒤에 있다. */
  readonly avalanche: { readonly gap: number; readonly speed: number; readonly gain: number } | null;
}

export function laneToLateral(s: number, u: number): number {
  const c = sampleTrailCorridor(s);
  const mid = (c.minSide + c.maxSide) / 2;
  // 넓은 턱에서도 한 번에 옮길 거리는 사람이 꺾을 수 있는 만큼으로 묶는다.
  return mid + Math.min(1.75, (c.maxSide - c.minSide) / 2) * u;
}

const gate = (s: number, u: number): ChallengeGate => ({ s, lateral: laneToLateral(s, u) });
const star = (s: number, u: number, height = 0): ChallengeStar => ({ s, lateral: laneToLateral(s, u), height });
const ramp = (s: number, u: number): ChallengeRamp => ({ s, lateral: laneToLateral(s, u) });

function hazard(kind: HazardKind, s: number, u: number, toU = u): ChallengeHazard {
  const radius = kind === "crevasse" ? 1.6 : kind === "snowball" ? 0.76 : kind === "cornice" ? 0.8 : 0.6;
  return { kind, s, lateral: laneToLateral(s, u), toLateral: laneToLateral(s, toU), radius };
}

const STAGE_ONE: ChallengeCourse = {
  tier: 1,
  hearts: 3,
  timeLimitSec: 28,
  cruise: 15.5,
  tuck: 18.5,
  gates: [
    gate(410, 0), gate(391, 0.8), gate(377, -0.75), gate(363, 0.5), gate(346, -0.6), gate(330, 0.8),
    gate(312, -0.8), gate(299, 0.75), gate(284, 0.1), gate(268, 0.8), gate(250, -0.7), gate(238, 0.7),
    gate(212, -0.8), gate(195, 0), gate(180, 0.85), gate(165, -0.85), gate(149, 0.7), gate(133, -0.7),
    gate(112, 0.85), gate(98, -0.85), gate(72, 0),
  ],
  hazards: [],
  ice: [],
  ramps: [],
  stars: [],
  gusts: [],
  avalanche: null,
};

const STAGE_TWO: ChallengeCourse = {
  tier: 2,
  hearts: 3,
  timeLimitSec: 24,
  cruise: 18.5,
  tuck: 21.5,
  gates: [],
  hazards: [
    hazard("crevasse", 412, 0),
    hazard("snowball", 390, 1, -1),
    hazard("boulder", 376, 0.7),
    hazard("crevasse", 354, 0),
    hazard("snowball", 331, 1, -0.6),
    hazard("boulder", 309, -0.75),
    hazard("snowball", 297, 1, -0.9),
    hazard("boulder", 279, 1.6),
    hazard("snowball", 250, 1.2, -1.5),
    hazard("boulder", 238, -0.8),
    hazard("crevasse", 222, 0),
    hazard("boulder", 207, 0.85),
    hazard("snowball", 180, 1, -1),
    hazard("boulder", 167, -0.85),
    hazard("boulder", 154, 0.85),
    hazard("snowball", 131, 0.8, -2),
    hazard("crevasse", 110, 0),
    hazard("snowball", 94, 1, -1),
    hazard("crevasse", 72, 0),
  ],
  ice: [{ from: 384, to: 366 }, { from: 316, to: 302 }, { from: 246, to: 230 }, { from: 176, to: 158 }, { from: 102, to: 86 }],
  ramps: [ramp(417, 0.4), ramp(359, -0.4), ramp(227, 0.4), ramp(115, -0.6)],
  stars: [
    star(411, 0.4, 1.35), star(376, -0.8), star(353, -0.4, 1.35), star(309, 0.7),
    star(238, 0.75), star(221, 0.4, 1.35), star(167, 0.85), star(154, -0.4), star(109, -0.6, 1.35), star(94, 0.85),
  ],
  gusts: [],
  avalanche: null,
};

const STAGE_THREE: ChallengeCourse = {
  tier: 3,
  hearts: 3,
  timeLimitSec: 40,
  cruise: 19.5,
  tuck: 22.5,
  gates: [],
  hazards: [
    hazard("crevasse", 408, 0),
    hazard("cornice", 391, 0.8),
    hazard("cornice", 375, -0.8),
    hazard("crevasse", 358, 0),
    hazard("snowball", 331, 1, -0.8),
    hazard("cornice", 311, 0.8),
    hazard("boulder", 296, -0.7),
    hazard("cornice", 280, 1.55),
    hazard("snowball", 266, 1.6, -0.9),
    hazard("cornice", 252, -0.7),
    hazard("cornice", 236, 0.85),
    hazard("crevasse", 224, 0),
    hazard("cornice", 208, -0.85),
    hazard("crevasse", 196, 0),
    hazard("snowball", 179, 1, -1),
    hazard("cornice", 166, 0.9),
    hazard("cornice", 148, 0.75),
    hazard("snowball", 133, 1, -1.6),
    hazard("cornice", 117, 0.9),
    hazard("crevasse", 104, 0),
    hazard("snowball", 88, 1, -1),
    hazard("crevasse", 72, 0),
  ],
  ice: [{ from: 318, to: 294 }, { from: 246, to: 232 }, { from: 172, to: 146 }, { from: 98, to: 82 }],
  ramps: [ramp(413, -0.4), ramp(229, 0.4), ramp(109, -0.6)],
  stars: [
    star(375, 0.7), star(311, -0.8), star(280, 0.55), star(223, 0.4, 1.35), star(166, -0.85),
    star(148, -0.8), star(103, -0.6, 1.35), star(88, 0.85),
  ],
  gusts: [
    { from: 352, to: 336, push: -5.2 }, { from: 284, to: 262, push: 4.6 },
    { from: 192, to: 172, push: -5.6 }, { from: 98, to: 80, push: 5.6 },
  ],
  avalanche: { gap: 12, speed: 18.7, gain: 0.1 },
};

export const CHALLENGE_COURSES: Readonly<Record<SledTier, ChallengeCourse>> = {
  1: STAGE_ONE,
  2: STAGE_TWO,
  3: STAGE_THREE,
};
