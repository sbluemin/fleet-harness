import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";

import type { AdmiralAttentionTone } from "../look/admiral-glsl.js";
import { createAdmiralWorkPose, resolveAdmiralWorkKind, sampleAdmiralWorkPose } from "./admiral-work-motion.js";
import { clamp, fract, mix, smoothstep } from "./math.js";

/** 작은 제독 아바타의 네 상태 몸짓과 쉴 때 하는 재주. */

export type AdmiralStarTrick = "none" | "spin" | "tumble" | "barrel_roll" | "star_hop" | "wave";

export const ADMIRAL_IDLE_TRICKS: readonly Exclude<AdmiralStarTrick, "none">[] = [
  "spin",
  "tumble",
  "barrel_roll",
  "star_hop",
  "wave",
] as const;

export const ADMIRAL_TRICK_DURATION_MS: Readonly<Record<Exclude<AdmiralStarTrick, "none">, number>> = {
  spin: 1050,
  tumble: 1200,
  barrel_roll: 1250,
  star_hop: 1150,
  wave: 1450,
};

/** 대기(idle) 상태에서 다음 랜덤 트릭이 발동하기까지의 간격 범위(ms). */
export const ADMIRAL_TRICK_MIN_INTERVAL_MS = 3500;
export const ADMIRAL_TRICK_MAX_INTERVAL_MS = 8000;

export const ADMIRAL_POSE_TRANSITION_MS = 360;

export interface AdmiralAnimRig {
  offX: number;
  offY: number;
  offZ: number;
  roll: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  yawAdd: number;
  pitchAdd: number;
  eyeX: number;
  eyeY: number;
  eyeBlink: number;
  wingFlapL: number;
  wingFlapR: number;
  hatBounce: number;
  supermanPose: number;
  fightPose: number;
  legStride: number;
  auraBoost: number;
  blushAdd: number;
  /** 0=normal(| |), 1=happy(^ ^), 2=sleepy(- -), 3=surprised(◉ ◉), 4=focused, 5=wink(| ^) */
  exprMode: number;
}

export function createEmptyAdmiralRig(): AdmiralAnimRig {
  return {
    offX: 0,
    offY: 0,
    offZ: 0,
    roll: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    yawAdd: 0,
    pitchAdd: 0,
    eyeX: 0,
    eyeY: 0,
    eyeBlink: 1,
    wingFlapL: 0,
    wingFlapR: 0,
    hatBounce: 0,
    supermanPose: 0,
    fightPose: 0,
    legStride: 0,
    auraBoost: 0.12,
    blushAdd: 0,
    exprMode: 0,
  };
}

const PI = Math.PI;
const TAU = Math.PI * 2;

const workPose = createAdmiralWorkPose();

function computeBaseStateRig(
  out: AdmiralAnimRig,
  state: AdmiralStarState,
  activity: string | null | undefined,
  attentionTone: AdmiralAttentionTone,
  t: number,
  frozen: boolean,
  workTime: number,
): void {
  out.offX = 0;
  out.offY = 0;
  out.offZ = 0;
  out.roll = 0;
  out.scaleX = 1;
  out.scaleY = 1;
  out.scaleZ = 1;
  out.yawAdd = 0;
  out.pitchAdd = 0;
  out.eyeX = 0;
  out.eyeY = 0;
  out.eyeBlink = 1;
  out.wingFlapL = 0;
  out.wingFlapR = 0;
  out.hatBounce = 0;
  out.supermanPose = 0;
  out.fightPose = 0;
  out.legStride = 0;
  out.auraBoost = 0.14;
  out.blushAdd = 0;
  out.exprMode = 0;

  if (frozen) {
    // 감속 모션 / inactive 정지 자세 — 회전·랜덤 트릭 없이 4상태가 즉시 구별되는 실루엣·표정·후광
    if (state === "working") {
      out.pitchAdd = 0.06;
      out.roll = -0.09;
      out.wingFlapL = 0.24;
      out.wingFlapR = -0.14;
      out.hatBounce = 0.02;
      out.auraBoost = 0.56;
      out.exprMode = 4;
    } else if (state === "complete") {
      out.offY = 0.04;
      out.scaleX = 0.96;
      out.scaleY = 1.06;
      out.scaleZ = 0.96;
      out.fightPose = 0.82;
      out.hatBounce = 0.035;
      out.auraBoost = 0.68;
      out.blushAdd = 0.72;
      out.exprMode = 1;
    } else if (state === "attention") {
      out.roll = attentionTone === "coral" ? 0.15 : -0.15;
      out.eyeY = 0.03;
      out.wingFlapL = 0.36;
      out.wingFlapR = 0.36;
      out.hatBounce = 0.03;
      out.auraBoost = 0.86;
      out.exprMode = 3;
    } else {
      out.auraBoost = 0.14;
      out.exprMode = 0;
    }
    return;
  }

  // 자연스러운 눈 깜빡임 주기
  const bt = fract(t / 4.2);
  if (bt > 0.92 && bt < 0.98) {
    out.eyeBlink = mix(1.0, 0.10, Math.sin(((bt - 0.92) / 0.06) * PI));
  }

  if (state === "idle") {
    // 부드러운 부유 · 숨쉬기 · 미세 좌우 흔들림
    const breath = Math.sin(t * 2.15);
    const hover = Math.sin(t * 1.65);
    out.offY = hover * 0.045;
    out.scaleX = 1.0 + breath * 0.024;
    out.scaleY = 1.0 - breath * 0.026;
    out.scaleZ = 1.0 + breath * 0.016;
    out.roll = Math.sin(t * 1.1) * 0.045;
    out.yawAdd = Math.sin(t * 0.85) * 0.065;
    const armFloat = Math.sin(t * 2.4) * 0.14;
    out.wingFlapL = armFloat;
    out.wingFlapR = armFloat;
    out.hatBounce = -Math.cos(t * 1.65) * 0.012;
    out.auraBoost = 0.13 + 0.05 * Math.sin(t * 2.2);
    out.exprMode = 0;
    return;
  }

  if (state === "working") {
    sampleAdmiralWorkPose(workPose, resolveAdmiralWorkKind(activity), workTime);
    Object.assign(out, workPose);
    return;
  }

  if (state === "complete") {
    // 화이팅 만세 · 기쁜 반달눈 · 축하 점프
    const cyc = fract(t / 1.85);
    const hop = cyc < 0.58 ? Math.sin((cyc / 0.58) * PI) : Math.sin(((cyc - 0.58) / 0.42) * PI) * 0.48;
    const st = (hop - 0.30) * 0.14;
    out.offY = hop * 0.155;
    out.scaleX = 1.0 - st * 0.58;
    out.scaleY = 1.0 + st * 0.88;
    out.scaleZ = 1.0 - st * 0.52;
    out.roll = Math.sin(t * 4.2) * 0.12;
    out.yawAdd = Math.sin(t * 2.4) * 0.09;
    out.wingFlapL = 0.46 + Math.sin(t * 10.0) * 0.26;
    out.wingFlapR = 0.46 + Math.sin(t * 10.0) * 0.26;
    out.fightPose = 0.72 + hop * 0.28;
    out.hatBounce = Math.max(0, Math.sin(cyc * TAU - 0.48)) * 0.078;
    out.auraBoost = 0.66 + 0.26 * hop;
    out.blushAdd = 0.76;
    out.exprMode = 1;
    return;
  }

  // attention: 주목 흔들림 · 호출 시선 · 주의 후광
  const cyc = fract(t / 1.9);
  let hop = 0;
  if (cyc < 0.24) hop = Math.sin((cyc / 0.24) * PI);
  else if (cyc > 0.28 && cyc < 0.48) hop = Math.sin(((cyc - 0.28) / 0.20) * PI) * 0.64;

  out.offY = hop * 0.145;
  out.scaleX = 1.0 - hop * 0.07;
  out.scaleY = 1.0 + hop * 0.09;
  out.scaleZ = 1.0 - hop * 0.05;
  out.roll = Math.sin(t * 5.0) * 0.19;
  out.yawAdd = Math.sin(t * 3.4) * 0.14;
  out.eyeX = Math.sin(t * 3.4) * 0.032;
  out.eyeY = 0.035;
  out.wingFlapL = 0.30 + Math.sin(t * 9.6) * 0.30;
  out.wingFlapR = 0.30 + Math.sin(t * 9.6) * 0.30;
  out.hatBounce = hop * 0.072;
  out.auraBoost = 0.78 + 0.22 * (0.5 + 0.5 * Math.sin(t * 6.4));
  out.exprMode = 3;

  if (attentionTone === "coral" && cyc > 0.56 && cyc < 0.78) {
    const shU = (cyc - 0.56) / 0.22;
    const env = Math.sin(shU * PI);
    out.offX = Math.sin(shU * 26.0) * 0.055 * env;
    out.roll += Math.sin(shU * 22.0) * 0.12 * env;
  }
}

function applyIdleTrick(out: AdmiralAnimRig, trick: Exclude<AdmiralStarTrick, "none">, uRaw: number): void {
  const u = clamp(uRaw, 0, 1);
  // 시작·끝 자연 블렌딩 포락선
  const env = smoothstep(0.0, 0.12, u) * (1.0 - smoothstep(0.86, 1.0, u));
  const easeU = u * u * (3.0 - 2.0 * u);

  if (trick === "spin") {
    // 360° 제자리 회전 + 우아한 상승 호 + 왕관 관성 바운스 + 반달 미소
    const arc = Math.sin(u * PI);
    out.yawAdd += easeU * TAU;
    out.offY += arc * 0.16;
    out.scaleX = mix(out.scaleX, 1.0 - arc * 0.10, env);
    out.scaleY = mix(out.scaleY, 1.0 + arc * 0.15, env);
    out.scaleZ = mix(out.scaleZ, 1.0 - arc * 0.10, env);
    out.roll = mix(out.roll, Math.sin(u * TAU) * 0.10, env);
    out.wingFlapL = mix(out.wingFlapL, 0.52 * arc + 0.18, env);
    out.wingFlapR = mix(out.wingFlapR, 0.52 * arc + 0.18, env);
    out.hatBounce += Math.sin(clamp(u - 0.08, 0, 1) * PI) * 0.082;
    out.auraBoost += arc * 0.45;
    out.blushAdd = Math.max(out.blushAdd, 0.60 * env);
    if (u > 0.12 && u < 0.88) out.exprMode = 1;
    return;
  }

  if (trick === "tumble") {
    // 공중 덤블링(앞공중제비): 웅크림 → 도약 + 360° 전방 회전 → 탄성 착지
    if (u < 0.18) {
      const p = Math.sin((u / 0.18) * PI);
      out.offY -= p * 0.085;
      out.scaleX = mix(out.scaleX, 1.15, p);
      out.scaleY = mix(out.scaleY, 0.83, p);
      out.scaleZ = mix(out.scaleZ, 1.14, p);
      out.fightPose = -0.25 * p;
      out.hatBounce -= p * 0.025;
      out.exprMode = 4;
    } else if (u < 0.82) {
      const air = (u - 0.18) / 0.64;
      const easeAir = air * air * (3.0 - 2.0 * air);
      const arc = Math.sin(air * PI);
      out.offY += arc * 0.21;
      out.pitchAdd += easeAir * TAU;
      out.scaleX = mix(1.0, 0.90, arc);
      out.scaleY = mix(1.0, 1.14, arc);
      out.scaleZ = mix(1.0, 0.92, arc);
      out.wingFlapL = 0.42 * arc;
      out.wingFlapR = 0.42 * arc;
      out.legStride = Math.sin(air * TAU) * 0.45;
      out.hatBounce += Math.sin(air * PI) * 0.088;
      out.auraBoost += arc * 0.56;
      out.blushAdd = Math.max(out.blushAdd, 0.55 * arc);
      out.exprMode = air < 0.55 ? 3 : 1;
    } else {
      const land = (u - 0.82) / 0.18;
      const bounce = Math.sin(land * PI);
      out.offY -= bounce * 0.065;
      out.scaleX = mix(1.0, 1.12, bounce);
      out.scaleY = mix(1.0, 0.88, bounce);
      out.scaleZ = mix(1.0, 1.10, bounce);
      out.hatBounce += bounce * 0.062;
      out.auraBoost += (1.0 - land) * 0.25;
      out.blushAdd = Math.max(out.blushAdd, 0.68 * (1.0 - land));
      out.exprMode = 1;
    }
    return;
  }

  if (trick === "barrel_roll") {
    // 배럴롤: 히어로 전방 기울임 + 360° 에일러론 롤 + 착지 윙크
    const arc = Math.sin(u * PI);
    out.offX += Math.sin(u * TAU) * 0.085;
    out.offY += arc * 0.145;
    out.roll += easeU * TAU;
    out.pitchAdd = mix(out.pitchAdd, 0.34 * arc, env);
    out.supermanPose = 0.72 * arc;
    out.scaleX = mix(out.scaleX, 0.94, arc);
    out.scaleY = mix(out.scaleY, 1.09, arc);
    out.scaleZ = mix(out.scaleZ, 0.95, arc);
    out.wingFlapL = 0.28 * arc;
    out.wingFlapR = 0.28 * arc;
    out.hatBounce += Math.sin(clamp(u - 0.06, 0, 1) * PI) * 0.085;
    out.auraBoost += arc * 0.58;
    out.blushAdd = Math.max(out.blushAdd, 0.64 * env);
    if (u > 0.14 && u < 0.92) out.exprMode = u < 0.52 ? 1 : 5;
    return;
  }

  if (trick === "star_hop") {
    // 별 점프 · 만세: 웅크림 → 2연속 V-만세 축하 점프 → 왕관 탄성 착지
    if (u < 0.18) {
      const p = Math.sin((u / 0.18) * PI);
      out.offY -= p * 0.09;
      out.scaleX = mix(out.scaleX, 1.16, p);
      out.scaleY = mix(out.scaleY, 0.83, p);
      out.scaleZ = mix(out.scaleZ, 1.14, p);
      out.fightPose = -0.26 * p;
      out.hatBounce -= p * 0.025;
      out.exprMode = 4;
    } else if (u < 0.86) {
      const air = (u - 0.18) / 0.68;
      const hop = air < 0.55
        ? Math.sin((air / 0.55) * PI)
        : Math.sin(((air - 0.55) / 0.45) * PI) * 0.72;
      const st = (hop - 0.28) * 0.16;
      out.offY += hop * 0.205;
      out.scaleX = 1.0 - st * 0.62;
      out.scaleY = 1.0 + st * 0.96;
      out.scaleZ = 1.0 - st * 0.56;
      out.roll = Math.sin(air * TAU) * 0.14;
      out.wingFlapL = 0.48 + hop * 0.34;
      out.wingFlapR = 0.48 + hop * 0.34;
      out.fightPose = 0.78 + hop * 0.22;
      out.hatBounce += Math.max(0, Math.sin(air * TAU - 0.45)) * 0.095;
      out.auraBoost += 0.34 + hop * 0.36;
      out.blushAdd = Math.max(out.blushAdd, 0.78);
      out.exprMode = 1;
    } else {
      const settle = (u - 0.86) / 0.14;
      const tail = 1.0 - settle;
      out.fightPose = 0.55 * tail;
      out.hatBounce += Math.sin(settle * PI) * 0.045;
      out.blushAdd = Math.max(out.blushAdd, 0.55 * tail);
      out.exprMode = 1;
    }
    return;
  }

  // wave: 좌우 살피기 → 반갑게 윙크하며 오른팔 흔들기
  if (u < 0.38) {
    const look = u / 0.38;
    const sweep = Math.sin(look * TAU);
    out.yawAdd += sweep * 0.28;
    out.roll += sweep * 0.09;
    out.eyeX = sweep * 0.058;
    out.eyeY = 0.015;
    out.hatBounce += Math.abs(sweep) * 0.024;
    out.auraBoost += 0.14 * Math.sin(look * PI);
    out.exprMode = 0;
  } else {
    const w = (u - 0.38) / 0.62;
    const wEnv = smoothstep(0.0, 0.16, w) * (1.0 - smoothstep(0.82, 1.0, w));
    const waveOsc = Math.sin(w * 18.0);
    const hop = Math.abs(Math.sin(w * 9.0));
    out.offY += hop * 0.062 * wEnv;
    out.roll = mix(out.roll, -0.14 + waveOsc * 0.08, wEnv);
    out.yawAdd = mix(out.yawAdd, 0.09 + Math.sin(w * 6.0) * 0.06, wEnv);
    out.wingFlapR = mix(out.wingFlapR, 0.66 + waveOsc * 0.36, wEnv);
    out.wingFlapL = mix(out.wingFlapL, -0.06, wEnv);
    out.hatBounce += hop * 0.054 * wEnv;
    out.auraBoost += 0.34 * wEnv;
    out.blushAdd = Math.max(out.blushAdd, 0.70 * wEnv);
    if (w > 0.08 && w < 0.90) out.exprMode = 5;
  }
}

export interface ComputeAdmiralRigInput {
  readonly state: AdmiralStarState;
  readonly prevState: AdmiralStarState;
  readonly transBlend: number;
  readonly activity?: string | null;
  readonly attentionTone: AdmiralAttentionTone;
  readonly timeSec: number;
  /** 일하는 몸짓의 시계. 넘기지 않으면 `timeSec`을 쓴다. */
  readonly workTimeSec?: number;
  readonly frozen: boolean;
  readonly trick: AdmiralStarTrick;
  /** 현재 트릭 진행도(0..1). `trick === "none"`일 때는 무시된다. */
  readonly trickProgress: number;
}

const rigCurrScratch = createEmptyAdmiralRig();
const rigPrevScratch = createEmptyAdmiralRig();

/**
 * 현재 작업 상태·전이 블렌드·대기 랜덤 트릭을 합산해 3D 별빛 요정의 CPU 리그 값을 계산한다.
 */
export function computeAdmiralRig(out: AdmiralAnimRig, input: ComputeAdmiralRigInput): AdmiralAnimRig {
  computeBaseStateRig(rigCurrScratch, input.state, input.activity, input.attentionTone, input.timeSec, input.frozen, input.workTimeSec ?? input.timeSec);

  const blend = input.frozen || input.prevState === input.state ? 1 : smoothstep(0, 1, clamp(input.transBlend, 0, 1));
  if (blend >= 0.999) {
    Object.assign(out, rigCurrScratch);
  } else {
    computeBaseStateRig(rigPrevScratch, input.prevState, input.activity, input.attentionTone, input.timeSec, false, input.workTimeSec ?? input.timeSec);
    out.offX = mix(rigPrevScratch.offX, rigCurrScratch.offX, blend);
    out.offY = mix(rigPrevScratch.offY, rigCurrScratch.offY, blend);
    out.offZ = mix(rigPrevScratch.offZ, rigCurrScratch.offZ, blend);
    out.roll = mix(rigPrevScratch.roll, rigCurrScratch.roll, blend);
    out.scaleX = mix(rigPrevScratch.scaleX, rigCurrScratch.scaleX, blend);
    out.scaleY = mix(rigPrevScratch.scaleY, rigCurrScratch.scaleY, blend);
    out.scaleZ = mix(rigPrevScratch.scaleZ, rigCurrScratch.scaleZ, blend);
    out.yawAdd = mix(rigPrevScratch.yawAdd, rigCurrScratch.yawAdd, blend);
    out.pitchAdd = mix(rigPrevScratch.pitchAdd, rigCurrScratch.pitchAdd, blend);
    out.eyeX = mix(rigPrevScratch.eyeX, rigCurrScratch.eyeX, blend);
    out.eyeY = mix(rigPrevScratch.eyeY, rigCurrScratch.eyeY, blend);
    out.eyeBlink = mix(rigPrevScratch.eyeBlink, rigCurrScratch.eyeBlink, blend);
    out.wingFlapL = mix(rigPrevScratch.wingFlapL, rigCurrScratch.wingFlapL, blend);
    out.wingFlapR = mix(rigPrevScratch.wingFlapR, rigCurrScratch.wingFlapR, blend);
    out.hatBounce = mix(rigPrevScratch.hatBounce, rigCurrScratch.hatBounce, blend);
    out.supermanPose = mix(rigPrevScratch.supermanPose, rigCurrScratch.supermanPose, blend);
    out.fightPose = mix(rigPrevScratch.fightPose, rigCurrScratch.fightPose, blend);
    out.legStride = mix(rigPrevScratch.legStride, rigCurrScratch.legStride, blend);
    out.auraBoost = mix(rigPrevScratch.auraBoost, rigCurrScratch.auraBoost, blend);
    out.blushAdd = mix(rigPrevScratch.blushAdd, rigCurrScratch.blushAdd, blend);
    out.exprMode = blend >= 0.5 ? rigCurrScratch.exprMode : rigPrevScratch.exprMode;
  }

  if (!input.frozen && input.state === "idle" && input.trick !== "none") {
    applyIdleTrick(out, input.trick, input.trickProgress);
  }

  out.hatBounce = clamp(out.hatBounce, -0.14, 0.16);
  return out;
}
