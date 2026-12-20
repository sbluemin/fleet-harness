import {
  DEFAULT_ADMIRAL_STYLE,
  type AdmiralStarState,
  type WorldAdmiralCape,
  type WorldAdmiralHat,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { MONGLE_SDF_MATH_GLSL, PLUSH_VIVID_TONES, type MongleRgb } from "@fleet-console/ui/mongle-3d-glsl";

/**
 * 더 월드 별빛 요정(`mongle-actor-rig.ts`, `ACTOR_KIND == 2`) + 5종 모자(`uHat`)·5종 망토(`uCape`) 기반
 * Admiral 전용 3D 볼류메트릭 셰이더 및 CPU 애니메이션 리그(작업 상태 4종 + 대기 랜덤 트릭 5종).
 */

export type AdmiralAvatarHat = WorldAdmiralHat;

export type AdmiralAvatarCape = WorldAdmiralCape;

export const DEFAULT_ADMIRAL_AVATAR_HAT: AdmiralAvatarHat = DEFAULT_ADMIRAL_STYLE.hat;
export const DEFAULT_ADMIRAL_AVATAR_CAPE: AdmiralAvatarCape = DEFAULT_ADMIRAL_STYLE.cape;
export const DEFAULT_ADMIRAL_AVATAR_TONE: IdentityTone = DEFAULT_ADMIRAL_STYLE.tone;

export type AdmiralAttentionTone = "warn" | "coral";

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

export const ADMIRAL_STATE_CODE: Readonly<Record<AdmiralStarState, number>> = {
  idle: 0,
  working: 1,
  complete: 2,
  attention: 3,
};

export const ADMIRAL_HAT_CODE: Readonly<Record<AdmiralAvatarHat, number>> = {
  admiral: 0,
  crown: 1,
  explorer: 2,
  none: 3,
  flower_crown: 4,
};

export const ADMIRAL_CAPE_CODE: Readonly<Record<AdmiralAvatarCape, number>> = {
  starlight: 0,
  hero: 1,
  forest: 2,
  none: 3,
  aurora: 4,
};

export const ADMIRAL_YAW = -0.18;
export const ADMIRAL_PITCH = 0.08;
export const ADMIRAL_POSE_TRANSITION_MS = 360;

/**
 * 더 월드 별빛 요정 기본 색조.
 * `amber`일 때 슈퍼마리오 스타 골드-옐로우(`[1.0, 0.86, 0.22]`),
 * 그 외 정체성 톤은 `PLUSH_VIVID_TONES`를 밝고 부드러운 별빛 톤으로 보정한다.
 */
export function resolveAdmiralStarRgb(tone: IdentityTone = "amber"): MongleRgb {
  if (tone === "amber") {
    return [1.0, 0.86, 0.22];
  }
  const rgb = PLUSH_VIVID_TONES[tone];
  return [
    rgb[0] * 0.82 + 0.18,
    rgb[1] * 0.82 + 0.18,
    rgb[2] * 0.82 + 0.18,
  ];
}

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

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function mix(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function normalizeActivity(activity: string | null | undefined): "think" | "read" | "edit" | "delegate" | "default" {
  if (!activity) return "default";
  const low = activity.toLowerCase();
  if (low.includes("think") || low.includes("plan") || low.includes("reason")) return "think";
  if (low.includes("read") || low.includes("search") || low.includes("fetch") || low.includes("inspect")) return "read";
  if (low.includes("edit") || low.includes("write") || low.includes("code") || low.includes("tool")) return "edit";
  if (low.includes("delegate") || low.includes("dispatch") || low.includes("commodore") || low.includes("steer")) return "delegate";
  return "default";
}

function computeBaseStateRig(
  out: AdmiralAnimRig,
  state: AdmiralStarState,
  activity: string | null | undefined,
  attentionTone: AdmiralAttentionTone,
  t: number,
  frozen: boolean,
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
    // 경쾌한 고개·팔 리듬, 별빛 오라 맥동, 왕관 통통 바운스, 집중 표정
    const kind = normalizeActivity(activity);
    const beat = Math.sin(t * 5.2);
    const bounce = Math.abs(beat);
    const armSwing = Math.sin(t * 6.8);
    out.offY = bounce * 0.058;
    out.scaleX = 1.0 - (bounce - 0.45) * 0.06;
    out.scaleY = 1.0 + (bounce - 0.45) * 0.075;
    out.scaleZ = 1.0 - (bounce - 0.45) * 0.04;
    out.roll = Math.sin(t * 3.2) * 0.11;
    out.pitchAdd = 0.05 + Math.sin(t * 5.2) * 0.055;
    out.yawAdd = Math.sin(t * 2.5) * 0.12;
    out.wingFlapL = 0.18 + armSwing * 0.34;
    out.wingFlapR = 0.18 - armSwing * 0.34;
    out.hatBounce = Math.max(0, Math.sin(t * 5.2 - 0.55)) * 0.058;
    out.auraBoost = 0.52 + 0.28 * (0.5 + 0.5 * Math.sin(t * 5.6));
    out.eyeX = Math.sin(t * 2.6) * 0.045;
    out.eyeY = -0.015 + Math.cos(t * 2.0) * 0.015;
    out.exprMode = 4;

    if (kind === "think") {
      out.roll = -0.14 + Math.sin(t * 2.1) * 0.06;
      out.pitchAdd = -0.05;
      out.eyeX = Math.sin(t * 1.5) * 0.05;
      out.eyeY = 0.045;
    } else if (kind === "read") {
      const scan = Math.sin(t * 3.0);
      out.pitchAdd = 0.09 + Math.sin(t * 6.0) * 0.025;
      out.yawAdd = scan * 0.14;
      out.eyeX = scan * 0.058;
      out.eyeY = -0.038;
    } else if (kind === "edit") {
      const tap = Math.sin(t * 9.2);
      out.scaleX = 1.0 + tap * 0.055;
      out.scaleY = 1.0 - tap * 0.065;
      out.wingFlapR = 0.24 + Math.sin(t * 11.0) * 0.36;
      out.hatBounce = Math.abs(Math.sin(t * 9.2 - 0.4)) * 0.052;
    } else if (kind === "delegate") {
      out.yawAdd = 0.14 + Math.sin(t * 3.4) * 0.08;
      out.wingFlapR = 0.52 + Math.sin(t * 8.4) * 0.30;
      out.fightPose = 0.25 + Math.max(0, Math.sin(t * 4.2)) * 0.22;
    }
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
  computeBaseStateRig(rigCurrScratch, input.state, input.activity, input.attentionTone, input.timeSec, input.frozen);

  const blend = input.frozen || input.prevState === input.state ? 1 : smoothstep(0, 1, clamp(input.transBlend, 0, 1));
  if (blend >= 0.999) {
    Object.assign(out, rigCurrScratch);
  } else {
    computeBaseStateRig(rigPrevScratch, input.prevState, input.activity, input.attentionTone, input.timeSec, false);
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

export const ADMIRAL_VERT_SRC = `#version 300 es
precision highp float;

out vec2 vUv;

const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));

void main() {
  vec2 p = P[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const ADMIRAL_FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

uniform float uTime;
uniform float uFuzz;
uniform float uYaw;
uniform float uPitch;
uniform int   uState;         // 0=idle, 1=working, 2=complete, 3=attention
uniform int   uAttentionTone; // 0=warn, 1=coral
uniform int   uHat;           // 0=admiral, 1=crown, 2=explorer, 3=none, 4=flower_crown
uniform int   uCape;          // 0=starlight, 1=hero, 2=forest, 3=none, 4=aurora
uniform int   uMini;          // 1=소형 아이콘(바닥 그림자 생략)
uniform int   uLightBg;       // 1=라이트 테마 배경 보정
uniform vec3  uBaseCol;
uniform vec2  uFragOffset;
uniform int   uLoopZero;      // 항상 0 — FXC 루프 강제 전개 방지 가드
uniform vec4  uRig0;          // offset.xyz, roll
uniform vec4  uRig1;          // scale.xyz, yawAdd
uniform vec4  uRig2;          // pitchAdd, eyeShift.xy, eyeBlink
uniform vec4  uRig3;          // wingFlapL, wingFlapR, hatBounce, supermanPose
uniform vec4  uRig4;          // fightPose, legStride, auraBoost, blushAdd
uniform int   uRigExprMode;   // 0=normal, 1=happy, 2=sleepy, 3=surprised, 4=focused, 5=wink

${MONGLE_SDF_MATH_GLSL}

vec2 opU(vec2 a, vec2 b) { return a.x < b.x ? a : b; }

struct AnimRig {
  vec3  offset;
  vec3  scale;
  float roll;
  float yawAdd;
  float pitchAdd;
  vec2  eyeShift;
  float eyeBlink;
  float wingFlapL;
  float wingFlapR;
  float hatBounce;
  float supermanPose;
  float fightPose;
  float legStride;
  float auraBoost;
  float blushAdd;
  int   exprMode;
};

AnimRig unpackAnimRig() {
  AnimRig r;
  r.offset = uRig0.xyz;
  r.roll = uRig0.w;
  r.scale = uRig1.xyz;
  r.yawAdd = uRig1.w;
  r.pitchAdd = uRig2.x;
  r.eyeShift = uRig2.yz;
  r.eyeBlink = uRig2.w;
  r.wingFlapL = uRig3.x;
  r.wingFlapR = uRig3.y;
  r.hatBounce = uRig3.z;
  r.supermanPose = uRig3.w;
  r.fightPose = uRig4.x;
  r.legStride = uRig4.y;
  r.auraBoost = uRig4.z;
  r.blushAdd = uRig4.w;
  r.exprMode = uRigExprMode;
  return r;
}

float sdHappyEyeArc(vec2 p) {
  vec2 q = vec2(abs(p.x), p.y);
  float xC = clamp(q.x, 0.0, 0.084);
  float yC = 0.040 - (xC * xC) * 6.8;
  return length(q - vec2(xC, yC)) - 0.022;
}

float sdSleepyEyeLine(vec2 p) {
  vec2 q = vec2(abs(p.x), p.y);
  float xC = clamp(q.x, 0.0, 0.084);
  float yC = -0.015 + (xC * xC) * 2.8;
  return length(q - vec2(xC, yC)) - 0.017;
}

// 왕관 5회 대칭 접기 (mongle-actor-rig.ts SSOT)
vec2 foldPetal(vec2 p) {
  const vec2 n72 = vec2(-0.9510565, 0.3090170);
  const vec2 n36 = vec2(-0.5877853, 0.8090170);
  p.y = abs(p.y);
  p -= 2.0 * max(dot(p, n72), 0.0) * n72;
  p.y = abs(p.y);
  return p - 2.0 * max(dot(p, n36), 0.0) * n36;
}

vec3 toPoseDir(vec3 q, AnimRig rig) {
  q.xz = rot2(-rig.yawAdd) * q.xz;
  q.xy = rot2(-rig.roll) * q.xy;
  q.yz = rot2(rig.pitchAdd) * q.yz;
  return q;
}

vec3 toLocal(vec3 p, AnimRig rig) {
  return toPoseDir(p - rig.offset, rig) / rig.scale;
}

// 더 월드 별빛 요정 5각 마시멜로 쿠션 별 (mongle-actor-rig.ts sdMarioStar SSOT)
float sdMarioStar(vec3 q, AnimRig rig) {
  vec3 sp = q - vec3(0.0, 0.01, 0.0);
  float core = sdEllipsoid(sp, vec3(0.45, 0.43, 0.38));

// 위쪽 꼭짓점: 모자 착용 시 안쪽으로 수납해 관통 방지 (mongle-actor-rig.ts SSOT)
  float topY = (uHat == 3) ? 0.55 : ((uHat == 4) ? 0.41 : 0.39);
  float topPt = sdRoundCone(sp, vec3(0.0, 0.08, 0.0), vec3(0.0, topY, 0.0), 0.255, 0.155);

  float sm = clamp(rig.supermanPose, 0.0, 1.0);
  float fp = clamp(rig.fightPose, -0.35, 1.0);

  vec3 armLStart = mix(vec3(-0.14, 0.03, 0.0), vec3(-0.14, 0.02, -0.02), sm);
  vec3 armLBase = vec3(-0.56, 0.17, 0.0);
  vec2 alOff = rot2(rig.wingFlapL * 0.26) * (armLBase.xy - armLStart.xy);
  vec3 armLTip = vec3(armLStart.xy + alOff, 0.0);
  if (fp > 0.001) {
    armLTip = mix(armLTip, vec3(-0.48, 0.45, 0.12), fp);
  } else if (fp < -0.001) {
    armLTip = mix(armLTip, vec3(-0.52, -0.02, 0.06), -fp);
  }
  armLTip = mix(armLTip, vec3(-0.38, -0.08, -0.05), sm);
  float armL = sdRoundCone(sp, armLStart, armLTip, 0.245, 0.152);

  vec3 armRStart = mix(vec3(0.14, 0.03, 0.0), vec3(0.12, 0.14, 0.03), sm);
  vec3 armRBase = vec3(0.56, 0.17, 0.0);
  vec2 arOff = rot2(-rig.wingFlapR * 0.26) * (armRBase.xy - armRStart.xy);
  vec3 armRTip = vec3(armRStart.xy + arOff, 0.0);
  if (fp > 0.001) {
    armRTip = mix(armRTip, vec3(0.48, 0.45, 0.12), fp);
  } else if (fp < -0.001) {
    armRTip = mix(armRTip, vec3(0.52, -0.02, 0.06), -fp);
  }
  armRTip = mix(armRTip, vec3(0.22, 0.66, 0.06), sm);
  float armR = sdRoundCone(sp, armRStart, armRTip, 0.245, 0.152);

  vec3 legLTip = vec3(-0.35, -0.47, 0.0);
  vec3 legRTip = vec3( 0.35, -0.47, 0.0);
  if (abs(rig.legStride) > 0.001) {
    legLTip += vec3(0.0, max(0.0, rig.legStride) * 0.08, rig.legStride * 0.16);
    legRTip += vec3(0.0, max(0.0, -rig.legStride) * 0.08, -rig.legStride * 0.16);
  }
  legLTip = mix(legLTip, vec3(-0.19, -0.58, -0.04), sm);
  legRTip = mix(legRTip, vec3( 0.19, -0.58, -0.04), sm);
  float legL = sdRoundCone(sp, vec3(-0.08, -0.10, 0.0), legLTip, 0.245, 0.158);
  float legR = sdRoundCone(sp, vec3( 0.08, -0.10, 0.0), legRTip, 0.245, 0.158);

  float d = smin(core, topPt, 0.23);
  d = smin(d, armL, 0.23);
  d = smin(d, armR, 0.23);
  d = smin(d, legL, 0.22);
  d = smin(d, legR, 0.22);
  return d;
}

float sdPlushOnly(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  return sdMarioStar(q, rig) * sMin;
}

struct CapeDrape {
  float u;
  float speed;
  float billow;
  float hemY;
  float halfW;
};

CapeDrape capeDrape(float y, float sm, float auraBoost) {
  float lenSpan = mix(0.48, 0.62, sm);
  float u = clamp((-0.09 - y) / lenSpan, 0.0, 1.0);
  float spd = clamp((uState == 1 ? 1.8 : (uState == 2 ? 2.4 : (uState == 3 ? 2.1 : 0.6))) + sm * 4.8 + auraBoost * 1.4, 0.0, 8.5);
  float billow = (0.11 + spd * 0.044) * (u * u);
  float hemY = mix(-0.56, -0.68, sm) + billow * mix(0.22, 0.08, sm);
  float halfW = mix(0.23, mix(0.38, 0.42, sm), u);
  return CapeDrape(u, spd, billow, hemY, halfW);
}

// 등 뒤에서만 펄럭이는 4종 미니 망토 (mongle-actor-rig.ts sdStarlightCape SSOT)
float sdStarlightCape(vec3 q, float t, AnimRig rig) {
  float sm = clamp(rig.supermanPose, 0.0, 1.0);
  CapeDrape cape = capeDrape(q.y, sm, rig.auraBoost);
  float u = cape.u;
  float spd = cape.speed;
  float flutter = sin(t * (4.2 + spd * 1.2) - u * 5.4 + q.x * 4.0) * (0.016 + spd * 0.0065) * (u * u);
  float midY = 0.5 * (-0.09 + cape.hemY);
  float halfH = max(0.07, 0.5 * (-0.11 - cape.hemY));
  float curveZ = mix(-0.425, -0.465, sm) - mix(0.12, 0.18, sm) * u - cape.billow * mix(1.0, 0.72, sm) + flutter + mix(0.20, 0.10, sm) * q.x * q.x;
  vec3 cp = vec3(q.x, q.y - midY, q.z - curveZ);
  return sdRoundBox(cp, vec3(cape.halfW, halfH, 0.005), 0.032) * 0.65;
}

// 제독 4종 착용 모자 SDF (mongle-actor-rig.ts mapAdmiralHats SSOT)
vec2 mapAdmiralHats(vec2 res, vec3 hatOrigin, float hb, float sMin, int hatCode) {
  if (hatCode == 0) {
    // 해군 제독모 (Admiral Cap)
    vec3 cp = hatOrigin - vec3(0.0, hb, 0.0);
    cp.yz = rot2(-0.14 - hb * 0.65) * cp.yz;

    vec2 bandXZ = cp.xz / vec2(0.410, 0.390);
    float rBand = (length(bandXZ) - 1.0) * 0.390;
    float hBand = abs(cp.y - 0.012) - 0.072;
    float band = length(max(vec2(rBand, hBand), 0.0)) + min(max(rBand, hBand), 0.0) - 0.022;

    float crownBase = sdEllipsoid(cp - vec3(0.0, 0.098, -0.01), vec3(0.455, 0.095, 0.432));
    float crownTop = smin(
      sdEllipsoid(cp - vec3(0.0, 0.188, -0.02), vec3(0.555, 0.140, 0.500)),
      sdEllipsoid(cp - vec3(0.0, 0.228,  0.20), vec3(0.275, 0.105, 0.235)),
      0.095
    );
    float crown = smin(crownBase, crownTop, 0.065);
    res = opU(res, vec2(crown * sMin, 3.0));
    res = opU(res, vec2(band * sMin, 5.0));

    vec3 vp = cp - vec3(0.0, -0.052, 0.265);
    vp.yz = rot2(0.19) * vp.yz;
    float visorArch = 0.18 * vp.x * vp.x;
    float visor = sdEllipsoid(vec3(vp.x, vp.y + visorArch, vp.z), vec3(0.361, 0.026, 0.251)) * 0.85 - 0.0034;
    res = opU(res, vec2(visor * sMin, 2.0));

    vec3 ap = cp - vec3(0.0, 0.034, 0.420);
    float ancShaft = sdCapsule(ap, vec3(0.0, -0.044, 0.0), vec3(0.0, 0.042, 0.0), 0.012);
    float ancCross = sdCapsule(ap, vec3(-0.036, 0.020, 0.0), vec3(0.036, 0.020, 0.0), 0.010);
    float ancRing = sdSphere(ap - vec3(0.0, 0.050, 0.0), 0.014);
    float flukeX = clamp(ap.x, -0.042, 0.042);
    float flukeY = -0.044 + (flukeX * flukeX) * 14.0;
    float ancFluke = length(ap - vec3(flukeX, flukeY, 0.0)) - 0.011;
    float anc = min(min(ancShaft, ancCross), min(ancRing, ancFluke));

    vec3 side = vec3(abs(cp.x), cp.yz);
    vec2 dir = side.xz / vec2(0.437, 0.418);
    dir *= inversesqrt(max(dot(dir, dir), 1e-8));
    const vec2 endDir = vec2(sin(1.02), cos(1.02));
    if (dir.y < endDir.y) dir = endDir;
    vec3 cordPt = vec3(dir.x * 0.437, -0.020 - 0.016 * dir.y, dir.y * 0.418);
    vec3 buttonPt = vec3(endDir.x * 0.437, -0.020 - 0.016 * endDir.y, endDir.y * 0.418);
    float cord = length(side - cordPt) - 0.015;
    float buttons = sdSphere(side - buttonPt, 0.024);
    res = opU(res, vec2(min(anc, min(cord, buttons)) * sMin, 4.0));
  } else if (hatCode == 1) {
    // 황금 왕관 (Crown)
    vec3 crp = hatOrigin - vec3(0.0, 0.02 + hb, 0.0);
    crp.yz = rot2(-0.10 - hb * 0.65) * crp.yz;
    float band = sdEllipsoid(crp - vec3(0.0, 0.03, 0.0), vec3(0.36, 0.11, 0.34));
    float rim = sdEllipsoid(crp - vec3(0.0, -0.05, 0.0), vec3(0.39, 0.055, 0.37));
    vec3 sp = crp;
    sp.xz = foldPetal(sp.xz);
    float spike = sdRoundCone(sp, vec3(0.30, 0.05, 0.0), vec3(0.34, 0.27, 0.0), 0.075, 0.027);
    float orb = sdSphere(sp - vec3(0.34, 0.30, 0.0), 0.042);
    res = opU(res, vec2(min(min(band, rim), spike) * sMin, 4.0));
    res = opU(res, vec2(orb * sMin, 6.0));
  } else if (hatCode == 2) {
    // 탐험가 챙모자 (Explorer Hat)
    vec3 epHat = hatOrigin - vec3(0.0, 0.01 + hb, 0.0);
    epHat.yz = rot2(-0.12 - hb * 0.65) * epHat.yz;
    float brim = sdEllipsoid(epHat - vec3(0.0, -0.04, 0.02), vec3(0.68, 0.055, 0.64));
    float dome = sdEllipsoid(epHat - vec3(0.0, 0.14, 0.0), vec3(0.39, 0.23, 0.37));
    float leather = smin(brim, dome, 0.045);
    res = opU(res, vec2(leather * sMin, 8.0));
    float hatBand = sdEllipsoid(epHat - vec3(0.0, 0.025, 0.0), vec3(0.415, 0.052, 0.395));
    res = opU(res, vec2(hatBand * sMin, 4.0));
    vec3 fp = epHat - vec3(0.36, 0.21, -0.04);
    fp.xy = rot2(-0.48 - hb * 1.1) * fp.xy;
    float feather = sdEllipsoid(fp, vec3(0.045, 0.19, 0.085));
    res = opU(res, vec2(feather * sMin, 3.0));
  } else if (hatCode == 4) {
    // 들꽃 화관 (Flower Crown)
    vec3 fp = hatOrigin - vec3(0.0, 0.005 + hb, 0.0);
    fp.yz = rot2(-0.14 - hb * 0.65) * fp.yz;
    float aFl = atan(fp.z, fp.x);
    float rEll = length(fp.xz / vec2(1.03, 0.96));
    float vineWaveY = sin(aFl * 8.0) * 0.011;
    float vineWaveR = cos(aFl * 8.0) * 0.007;
    vec2 qTorus = vec2(rEll - (0.318 + vineWaveR), fp.y - (0.012 + vineWaveY));
    float vine = (length(qTorus) - 0.026) * 0.85;
    res = opU(res, vec2(vine * sMin, 13.0));

    float sector = 0.7853982;
    float flIdxF = floor((aFl + 3.1415926) / sector);
    float isAlt = mod(flIdxF, 2.0);
    float seg = mod(aFl + 3.1415926, sector) - sector * 0.5;
    float rLocal = length(fp.xz);
    vec3 sf = vec3(cos(seg) * rLocal, fp.y, sin(seg) * rLocal);
    float flScale = mix(1.0, 0.82, isAlt);
    float flRad = mix(0.352, 0.340, isAlt);
    float flY = mix(0.044, 0.022, isAlt);
    vec3 fc = (sf - vec3(flRad, flY, 0.0)) / flScale;
    fc.xy = rot2(-0.34) * fc.xy;
    vec3 pf = vec3(fc.x, foldPetal(fc.yz));
    pf.x -= pf.y * pf.y * 1.9;
    float petals = sdEllipsoid(pf - vec3(0.006, 0.038, 0.0), vec3(0.020, 0.036, 0.029)) * flScale * 0.82;
    float bud = sdSphere(fc - vec3(0.024, 0.0, 0.0), 0.023) * flScale;

    vec3 sl = sf;
    sl.xz = rot2(sector * 0.5) * vec2(sf.x, abs(sf.z));
    vec3 lf = sl - vec3(0.334, 0.022, 0.0);
    lf.xy = rot2(-0.28) * lf.xy;
    float leaf = sdEllipsoid(lf, vec3(0.020, 0.020, 0.060)) * 0.82;
    res = opU(res, vec2(petals * sMin, 14.0));
    res = opU(res, vec2(bud * sMin, 4.0));
    res = opU(res, vec2(leaf * sMin, 12.0));
  }
  return res;
}

vec3 mapScene(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  float starD = sdMarioStar(q, rig) * sMin;
  vec2 res = vec2(starD, 11.0);

  // 등 뒤에서 펄럭이는 4종 미니 망토 (uCape == 3이면 망토 없음)
  if (uCape != 3) {
    res = opU(res, vec2(sdStarlightCape(q, uTime, rig) * sMin, 9.0));
  }

  float hb = rig.hatBounce;
  if (uHat == 3) {
    vec3 mp = q - vec3(0.0, 0.68 + hb * 0.5, 0.0);
    vec3 m1 = vec3(cos(uTime * 2.2) * 0.29, sin(uTime * 3.1) * 0.052 + 0.03, sin(uTime * 2.2) * 0.29);
    vec3 m2 = vec3(cos(uTime * 2.2 + 3.14159) * 0.25, -sin(uTime * 2.7) * 0.042 - 0.02, sin(uTime * 2.2 + 3.14159) * 0.25);
    float motes = min(sdSphere(mp - m1, 0.033), sdSphere(mp - m2, 0.024));
    res = opU(res, vec2(motes * sMin, 10.0));
  } else {
    float hatY = (uHat == 4) ? 0.46 : ((uHat == 1) ? 0.52 : 0.49);
    res = mapAdmiralHats(res, q - vec3(0.0, hatY, 0.0), hb, sMin, uHat);
  }
  return vec3(res, starD);
}

vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0005)), vec3(2.2)); }

vec3 plushColorAt(vec3 q) {
  vec3 col = uBaseCol;
  float tipBright = smoothstep(0.30, 0.74, length(q.xy));
  return mix(col, mix(col, vec3(1.0, 0.98, 0.78), 0.35), tipBright * 0.50);
}

vec3 stateAuraColor() {
  if (uState == 1) {
    return toLinear(mix(vec3(1.0, 0.87, 0.34), vec3(0.30, 0.88, 0.98), 0.36));
  }
  if (uState == 2) {
    return toLinear(mix(vec3(1.0, 0.90, 0.40), vec3(0.28, 0.92, 0.56), 0.38));
  }
  if (uState == 3) {
    return (uAttentionTone == 1)
      ? toLinear(vec3(0.99, 0.34, 0.36))
      : toLinear(vec3(1.0, 0.70, 0.16));
  }
  return toLinear(vec3(1.0, 0.88, 0.40));
}

void main() {
  vec2 uv = (vUv - 0.5) * 2.0;

  float camDist = 3.38;
  vec3 ro = vec3(0.0, 0.0, camDist);
  vec3 rd = normalize(vec3(uv * 0.96, -2.55));

  mat2 rP = rot2(uPitch);
  mat2 rY = rot2(uYaw);
  ro.yz = rP * ro.yz; rd.yz = rP * rd.yz;
  ro.xz = rY * ro.xz; rd.xz = rY * rd.xz;
  ro.y += 0.11;

  AnimRig rig = unpackAnimRig();
  vec3 auraColLin = stateAuraColor();

  // 바닥 접지 음영 + 상태 후광 반사 (소형 20px 미니 아이콘에서는 생략해 실루엣 선명도 확보)
  vec3 floorCol = vec3(0.0);
  float floorAlpha = 0.0;
  if (rd.y < -0.001 && uMini == 0) {
    float tf = (-0.82 - ro.y) / rd.y;
    if (tf > 0.0 && tf < 10.0) {
      vec3 fp = ro + rd * tf;
      float lift = clamp(rig.offset.y, -0.1, 0.32);
      float shR = length((fp.xz - vec2(rig.offset.x, 0.0)) / vec2(0.66, 0.54));
      float sh = exp(-shR * shR * 2.7) * clamp(0.34 - lift * 0.72, 0.06, 0.40);
      vec3 shCol = (uLightBg == 1) ? vec3(0.18, 0.19, 0.24) : vec3(0.0, 0.0, 0.02);
      floorCol = shCol;
      floorAlpha = clamp(sh * (uLightBg == 1 ? 0.36 : 0.52), 0.0, 0.52);

      if (rig.auraBoost > 0.32) {
        vec2 gp = (fp.xz - vec2(rig.offset.x, 0.0)) / vec2(0.80, 0.46);
        float g = exp(-dot(gp, gp) * 2.3) * clamp((rig.auraBoost - 0.32) * 1.15, 0.0, 0.85);
        vec3 auraSrgb = pow(clamp(auraColLin, 0.0, 1.0), vec3(1.0 / 2.2));
        floorCol = mix(floorCol, auraSrgb, clamp(g * 0.95, 0.0, 1.0));
        floorAlpha = max(floorAlpha, clamp(g * (uLightBg == 1 ? 0.48 : 0.68), 0.0, 0.72));
      }
    }
  }

  vec3 oc = ro - vec3(0.0, 0.11, 0.0);
  float b = dot(oc, rd);
  float c = dot(oc, oc) - 1.62 * 1.62;
  float disc = b * b - c;
  if (disc < 0.0) {
    fragColor = vec4(floorCol, floorAlpha);
    return;
  }
  float tStart = max(0.0, -b - sqrt(disc));
  float tEnd = -b + sqrt(disc);

  float t = tStart;
  float hitMat = -1.0;
  float tHit = tEnd;
  float minPlushD = 9.9;
  float minPlushT = tStart;
  vec3 hitP = vec3(0.0);
  vec3 N = vec3(0.0, 0.0, 1.0);
  float aoOcc = 0.0;
  float aoSca = 1.0;

  // 단일 mapScene 호출 루프: phase 0=레이마칭(최대 56), 1=사면체 노멀(4), 2=AO(4)
  int phase = 0;
  int stepIdx = 0;
  int maxIter = 64 + min(uLoopZero, 0);
  for (int iter = 0; iter < 64; iter++) {
    if (iter >= maxIter) break;
    vec3 evalP = vec3(0.0);
    vec3 tetE = vec3(0.0);
    float hAO = 0.0;
    if (phase == 0) {
      evalP = ro + rd * t;
    } else if (phase == 1) {
      tetE = 0.0024 * (2.0 * vec3(float(((stepIdx + 3) >> 1) & 1), float((stepIdx >> 1) & 1), float(stepIdx & 1)) - 1.0);
      evalP = hitP + tetE;
    } else if (phase == 2) {
      hAO = 0.035 + 0.075 * float(stepIdx);
      evalP = hitP + hAO * N;
    } else {
      break;
    }

    vec3 h = mapScene(evalP, rig);

    if (phase == 0) {
      if (h.z < minPlushD) {
        minPlushD = h.z;
        minPlushT = t;
      }
      bool doneRay = false;
      if (h.x < 0.0020) {
        hitMat = h.y;
        tHit = t;
        hitP = evalP;
        doneRay = true;
      } else {
        t += max(h.x * 0.88, 0.0065);
        stepIdx++;
        if (t > tEnd || stepIdx >= 56) doneRay = true;
      }
      if (doneRay) {
        stepIdx = 0;
        if (hitMat >= 0.0) {
          N = vec3(0.0);
          phase = 1;
        } else {
          phase = 3;
        }
      }
    } else if (phase == 1) {
      N += tetE * h.x;
      stepIdx++;
      if (stepIdx >= 4) {
        N = normalize(N);
        stepIdx = 0;
        phase = 2;
      }
    } else if (phase == 2) {
      aoOcc += (hAO - h.x) * aoSca;
      aoSca *= 0.68;
      stepIdx++;
      if (stepIdx >= 4) phase = 3;
    }
  }

  vec3 L1 = normalize(vec3(-0.62, 0.82, 0.80));
  vec3 L2 = normalize(vec3( 0.72,-0.22, 0.52));
  vec3 L3 = normalize(vec3( 0.48, 0.70,-0.80));
  vec3 V = -rd;

  bool covered = uHat != 3;
  float brimY = 0.42 + rig.hatBounce;

  vec3 coreCol = vec3(0.0);
  float coreAlpha = 0.0;
  float grazeMask = 1.0;

  if (hitMat >= 0.0) {
    vec3 p = hitP;
    vec3 q = toLocal(p, rig);
    float ao = clamp(1.0 - 2.0 * aoOcc, 0.28, 1.0);
    int mId = int(hitMat + 0.5);

    if (mId == 11) {
      vec3 nLoc = normalize(toPoseDir(N, rig));
      vec3 starAlbedo = plushColorAt(q);

      // 슈퍼마리오 스타 시그니처 세로 타원 눈(| |) + 6종 표정(normal/happy/sleepy/surprised/focused/wink) + 복숭아 볼터치
      float eyeMask = 0.0;
      float eyeGlint = 0.0;
      if (q.z > 0.08 && nLoc.z > 0.16) {
        float frontFade = smoothstep(0.16, 0.36, nLoc.z);
        int expr = rig.exprMode;
        float blushAmt = clamp(max(rig.blushAdd, (expr == 1 || expr == 5) ? 0.76 : 0.0), 0.0, 1.0);
        float eyeY = 0.04;
        vec2 ep = q.xy - vec2(0.0, eyeY) - rig.eyeShift * 0.58;
        vec2 eL = ep - vec2(-0.132, 0.0);
        vec2 eR = ep - vec2( 0.132, 0.0);

        if (expr == 1) {
          // happy (^ ^ 반달 웃는 눈)
          float dArc = min(sdHappyEyeArc(eL), sdHappyEyeArc(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dArc)) * frontFade;
        } else if (expr == 2) {
          // sleepy (- - 감은 눈)
          float dSlp = min(sdSleepyEyeLine(eL), sdSleepyEyeLine(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dSlp)) * frontFade;
        } else if (expr == 3) {
          // surprised / attention (◉ ◉ 크게 뜬 반짝 눈)
          float dEye = min(length(eL), length(eR)) - 0.096;
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float g1 = 1.0 - smoothstep(0.022, 0.036, length(nearE - vec2(-0.022, 0.032)));
          float g2 = 1.0 - smoothstep(0.011, 0.020, length(nearE - vec2(0.024, -0.024)));
          eyeGlint = clamp(g1 + g2 * 0.85, 0.0, 1.0) * eyeMask;
        } else if (expr == 4) {
          // focused (작업 집중 눈)
          float dEyeL = max(sdRoundedBox2(eL, vec2(0.046, 0.112), 0.044), eL.y - (0.042 - eL.x * 0.30));
          float dEyeR = max(sdRoundedBox2(eR, vec2(0.046, 0.112), 0.044), eR.y - (0.042 + eR.x * 0.30));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, min(dEyeL, dEyeR))) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          eyeGlint = (1.0 - smoothstep(0.014, 0.024, length(nearE - vec2(-0.010, 0.012)))) * eyeMask;
        } else if (expr == 5) {
          // wink (왼눈 세로 타원 | · 오른눈 기쁜 반달 ^)
          float dL = sdRoundedBox2(eL, vec2(0.044, 0.128), 0.042);
          float dR = sdHappyEyeArc(eR);
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, min(dL, dR))) * frontFade;
          if (dL < dR) {
            eyeGlint = (1.0 - smoothstep(0.015, 0.027, length(eL - vec2(-0.009, 0.056)))) * eyeMask;
          }
        } else {
          // normal (세로 길쭉 검은 타원 눈 | | + 상단 하얀 하이라이트)
          float hE = max(0.015, 0.128 * rig.eyeBlink);
          float dEye = min(sdRoundedBox2(eL, vec2(0.044, hE), 0.042),
                           sdRoundedBox2(eR, vec2(0.044, hE), 0.042));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float gTop = 1.0 - smoothstep(0.015, 0.027, length(nearE - vec2(-0.009, 0.056 * rig.eyeBlink)));
          eyeGlint = gTop * eyeMask;
        }

        float finalBlush = max(0.30, blushAmt * 0.72);
        float bM = min(
          length((q.xy - vec2(-0.240, eyeY - 0.105)) / vec2(0.092, 0.052)),
          length((q.xy - vec2( 0.240, eyeY - 0.105)) / vec2(0.092, 0.052))
        );
        starAlbedo = mix(starAlbedo, vec3(0.99, 0.56, 0.54), (1.0 - smoothstep(0.20, 1.0, bM)) * finalBlush * frontFade);
      }

      grazeMask = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.55) * 0.62 * (1.0 - eyeMask);

      // 플러시 벨벳·솜결 볼류메트릭 셰이딩
      vec3 baseLin = toLinear(starAlbedo);
      float fAmt = 0.22 * clamp(uFuzz, 0.0, 1.5);
      vec3 fp = q * 34.0;
      float n0 = noise3(fp);
      vec3 fGrad = vec3(
        noise3(fp + vec3(0.18, 0.0, 0.0)) - n0,
        noise3(fp + vec3(0.0, 0.18, 0.0)) - n0,
        noise3(fp + vec3(0.0, 0.0, 0.18)) - n0
      );
      vec3 Nf = normalize(N + fGrad * (1.8 * fAmt) * (1.0 - eyeMask));
      float fineGrain = (noise3(q * 92.0) - 0.5) * (1.0 - eyeMask);

      float diff1 = clamp((dot(Nf, L1) + 0.40) / 1.40, 0.0, 1.0);
      float diff2 = clamp((dot(Nf, L2) + 0.30) / 1.30, 0.0, 1.0);
      float velvet = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.4);
      float rimBack = pow(clamp(dot(N, L3) * 0.5 + 0.5, 0.0, 1.0), 1.8) * velvet;

      vec3 deepPlush = pow(max(baseLin, vec3(0.002)), vec3(1.34)) * (uLightBg == 1 ? 0.22 : 0.18);
      vec3 warmShadow = mix(deepPlush, baseLin * vec3(0.56, 0.44, 0.34), 0.54);
      vec3 litCol = baseLin * 1.12 + vec3(0.024);

      coreCol = mix(warmShadow, litCol, pow(diff1, 1.02));
      coreCol += baseLin * diff2 * 0.15;
      float cushion = smoothstep(0.28, 0.68, length(q.xy));
      coreCol += mix(baseLin, vec3(1.0, 0.95, 0.80), 0.36) * (velvet * (0.24 + 0.22 * diff1) + rimBack * 0.34);
      coreCol += baseLin * vec3(0.15, 0.10, 0.06) * cushion * (1.0 - diff1);
      coreCol *= (1.0 + fineGrain * 0.10 * clamp(uFuzz, 0.0, 1.5));

      if (uLightBg == 1) {
        coreCol += vec3(0.025) * clamp(-N.y, 0.0, 1.0);
      }

      // 상태별 별빛 오라 림 글로우
      if (rig.auraBoost > 0.01) {
        float auraPulse = 0.90 + 0.10 * sin(uTime * 5.2);
        coreCol += auraColLin * (0.14 * rig.auraBoost + velvet * (0.72 * rig.auraBoost)) * auraPulse * (1.0 - eyeMask);
      }

      // 왕관 챙 아래 접촉 음영
      if (covered) {
        float contact = smoothstep(-0.24, -0.035, q.y - brimY)
                      * (1.0 - smoothstep(0.14, 0.34, dot(q.xz, q.xz)));
        coreCol *= 1.0 - 0.22 * contact;
      }

      coreCol *= mix(0.52, 1.0, ao);

      if (eyeMask > 0.001) {
        vec3 H1 = normalize(L1 + V);
        float eyeSpec = pow(max(dot(N, H1), 0.0), 28.0);
        vec3 eyeGloss = vec3(0.012, 0.011, 0.024) + vec3(0.32) * eyeSpec * 0.32;
        eyeGloss = mix(eyeGloss, vec3(1.12, 1.11, 1.08), eyeGlint);
        coreCol = mix(coreCol, eyeGloss, eyeMask);
      }
    } else {
      grazeMask = 0.0;
      vec3 H1 = normalize(L1 + V);
      float wrap = clamp((dot(N, L1) + 0.34) / 1.34, 0.0, 1.0);
      float edge = 1.0 - clamp(dot(N, V), 0.0, 1.0);
      float rim = edge * edge;
      float spec = pow(max(dot(N, H1), 0.0), 30.0);

      if (mId == 2) {
        // 해군 제독모 챙(바이저)
        coreCol = (toLinear(vec3(0.11, 0.13, 0.20)) * (0.35 + 0.90 * wrap)
          + vec3(0.06, 0.07, 0.10) * (spec * 0.65 + 0.46 * rim)) * ao;
      } else if (mId == 3) {
        // 흰 제독모 크라운 / 탐험가 깃털
        coreCol = (mix(vec3(0.26, 0.28, 0.34), toLinear(vec3(0.95, 0.94, 0.91)), wrap)
          + vec3(0.09, 0.085, 0.075) * rim) * ao;
      } else if (mId == 4) {
        // 금색 (황금 왕관 · 제독모 닻/금줄 · 탐험가 띠 · 들꽃 수술)
        vec3 darkGold = toLinear(vec3(0.42, 0.26, 0.08));
        vec3 brightGold = toLinear(vec3(0.98, 0.78, 0.28));
        float backRim = pow(max(dot(N, L3), 0.0), 2.8);
        coreCol = (mix(darkGold, brightGold, 0.26 + 0.78 * wrap)
          + vec3(1.0, 0.90, 0.58) * (spec * 0.78 + rim * 0.14)
          + brightGold * backRim * 0.36) * ao;
      } else if (mId == 5) {
        // 해군 제독모 남색 밴드
        coreCol = (toLinear(vec3(0.16, 0.20, 0.32)) * (0.35 + 0.82 * wrap)
          + vec3(0.04, 0.052, 0.09) * rim) * ao;
      } else if (mId == 6) {
        // 왕관 끝 진주·별빛 구슬
        vec3 orbCol = toLinear(vec3(1.0, 0.90, 0.42));
        coreCol = (orbCol * (0.46 + 0.72 * wrap)
          + vec3(1.0, 0.96, 0.82) * spec * 0.55
          + orbCol * rim * 0.28) * ao;
      } else if (mId == 8) {
        // 탐험가 챙모자 가죽 본체
        coreCol = (toLinear(vec3(0.54, 0.33, 0.17)) * (0.36 + 0.80 * wrap)
          + vec3(0.35, 0.22, 0.10) * (spec * 0.12 + rim * 0.18)) * ao;
      } else if (mId == 9) {
        // 4종 벨벳/오로라 미니 망토 (0=별빛 딥네이비 · 1=영웅 진홍 · 2=숲 에메랄드 · 4=오로라 별빛)
        vec3 nLocC = toPoseDir(N, rig);
        CapeDrape cape = capeDrape(q.y, clamp(rig.supermanPose, 0.0, 1.0), rig.auraBoost);
        float capeSpan = max(-0.09 - cape.hemY, 0.18);
        float capeU = clamp((-0.09 - q.y) / capeSpan, 0.0, 1.0);
        float capeV = q.x / cape.halfW;
        float capeRim = rim * 0.88;
        vec3 baseCloth = (uCape == 1)
          ? vec3(0.66, 0.11, 0.16)
          : (uCape == 2 ? vec3(0.11, 0.37, 0.22) : vec3(0.10, 0.14, 0.33));
        vec3 rimTint = (uCape == 1)
          ? vec3(0.96, 0.48, 0.36)
          : (uCape == 2 ? vec3(0.42, 0.82, 0.54) : vec3(0.40, 0.50, 0.90));
        vec3 auroraEmit = vec3(0.0);
        if (uCape == 4) {
          float rawWave = 0.5 + 0.5 * sin(q.y * 5.6 + q.x * 3.4 - uTime * 2.1 + sin(q.x * 5.8 + uTime * 1.4) * 0.85);
          float aurWave = smoothstep(0.14, 0.86, rawWave);
          float aurGold = smoothstep(0.56, 0.96, 0.5 + 0.5 * cos(q.y * 4.6 - q.x * 3.8 + uTime * 1.6));
          vec3 aurCyan = vec3(0.08, 0.92, 0.98);
          vec3 aurViolet = vec3(0.46, 0.22, 0.94);
          vec3 aurStar = vec3(1.0, 0.88, 0.34);
          baseCloth = mix(mix(aurCyan, aurViolet, aurWave), aurStar, aurGold * 0.58);
          rimTint = mix(aurCyan, aurStar, aurWave);
          auroraEmit = toLinear(baseCloth) * (0.18 + capeRim * 0.34);
        }
        float pleat = sin(capeV * 9.0 + sin(uTime * 2.0 - capeU * 2.8) * 0.32) * smoothstep(0.08, 0.55, capeU);
        float clothWrap = clamp(wrap + pleat * 0.08, 0.0, 1.0);
        vec3 capeVelvet = toLinear(baseCloth) * (0.34 + 0.74 * clothWrap)
          + toLinear(rimTint) * capeRim * (0.26 + 0.08 * clothWrap)
          + auroraEmit;
        float outerTrimW = (uCape == 1) ? 0.095 : 0.080;
        float outerTrim = smoothstep(1.0 - outerTrimW - 0.016, 1.0 - outerTrimW + 0.016, capeU);
        float backFace = smoothstep(-0.12, 0.28, -nLocC.z) * smoothstep(0.14, 0.26, -q.z);
        vec2 stP = vec2(capeV * 0.31, (0.48 - capeU) * 0.44);
        float dBackStar = sdStar5_2D(stP, (uCape == 1) ? 0.118 : 0.106, (uCape == 2) ? 0.50 : 0.44);
        float backStarMask = (1.0 - smoothstep(-0.008, 0.008, dBackStar)) * backFace;
        vec3 goldTrimCol = toLinear(vec3(0.96, 0.78, 0.26)) * (0.54 + 0.56 * clothWrap)
          + vec3(0.95, 0.86, 0.52) * spec * 0.18;
        coreCol = mix(capeVelvet, goldTrimCol, clamp(max(outerTrim * 0.9, backStarMask), 0.0, 1.0)) * ao;
      } else if (mId == 12) {
        // 들꽃 화관 초록 잎사귀
        vec3 leafDark = toLinear(vec3(0.20, 0.52, 0.24));
        vec3 leafBright = toLinear(vec3(0.42, 0.76, 0.32));
        coreCol = (mix(leafDark, leafBright, 0.35 + 0.55 * wrap)
          + toLinear(vec3(0.68, 0.92, 0.42)) * rim * 0.24) * ao;
      } else if (mId == 13) {
        // 들꽃 화관 세이지 초록 덩굴
        coreCol = (toLinear(vec3(0.28, 0.56, 0.27)) * (0.44 + 0.64 * wrap)
          + toLinear(vec3(0.62, 0.84, 0.44)) * rim * 0.14) * ao;
      } else if (mId == 14) {
        // 들꽃 화관 8송이 파스텔 꽃잎 (mongle-actor-rig.ts SSOT)
        int octant = abs(q.z) > abs(q.x) ? 1 : 0;
        int flIdx = q.z < 0.0 ? (q.x < 0.0 ? octant : 3 - octant) : (q.x < 0.0 ? 7 - octant : 4 + octant);
        vec3 flCol = (flIdx == 0) ? vec3(0.98, 0.68, 0.80)
          : ((flIdx == 1) ? vec3(0.99, 0.91, 0.52)
          : ((flIdx == 2) ? vec3(0.62, 0.86, 0.98)
          : ((flIdx == 3) ? vec3(0.99, 0.97, 0.91)
          : ((flIdx == 4) ? vec3(0.80, 0.70, 0.98)
          : ((flIdx == 5) ? vec3(0.99, 0.74, 0.64)
          : ((flIdx == 6) ? vec3(0.98, 0.95, 0.82)
          : vec3(0.94, 0.66, 0.74)))))));
        coreCol = (toLinear(flCol) * (0.58 + 0.49 * wrap) + vec3(1.0, 0.98, 0.93) * rim * 0.19) * ao;
      } else {
        // 부유 별빛 입자 (mId == 10, uHat == 3 전용)
        float pulse = 0.92 + 0.12 * sin(uTime * 3.4);
        vec3 mote = toLinear(vec3(1.0, 0.90, 0.42));
        coreCol = mote * (0.78 + 0.34 * wrap) * pulse + vec3(1.0, 0.96, 0.80) * spec * 0.28;
      }
    }
    coreAlpha = 1.0;
  }

  // 별빛 플러시 볼류메트릭 솜털 외곽 셸 (왕관 아래로만 마스킹)
  float furLen = 0.044 * clamp(uFuzz, 0.0, 1.5);
  vec3 furAccum = vec3(0.0);
  float furAlpha = 0.0;

  if (furLen > 0.004 && minPlushD < furLen && grazeMask > 0.02) {
    vec3 pNear = ro + rd * minPlushT;
    vec3 gN = vec3(0.0);
    vec3 gNLoc = vec3(0.0, 0.0, 1.0);
    float jitter = hash12(gl_FragCoord.xy + uFragOffset);
    float span = (hitMat >= 0.0) ? min(0.075, furLen * 1.25) : 0.20;
    float t0 = (hitMat >= 0.0) ? max(tStart, tHit - span) : max(tStart, minPlushT - span * 0.5);
    float t1 = (hitMat >= 0.0) ? tHit : min(tEnd, minPlushT + span * 0.5);
    float dt = (t1 - t0) / 6.0;

    // 단일 sdPlushOnly 호출 루프: 0..3=그라디언트, 4..9=털 샘플링
    int furMax = 10 + min(uLoopZero, 0);
    for (int fIdx = 0; fIdx < 10; fIdx++) {
      if (fIdx >= furMax) break;
      vec3 evalF = vec3(0.0);
      vec3 tetF = vec3(0.0);
      if (fIdx < 4) {
        tetF = 0.004 * (2.0 * vec3(float(((fIdx + 3) >> 1) & 1), float((fIdx >> 1) & 1), float(fIdx & 1)) - 1.0);
        evalF = pNear + tetF;
      } else {
        float ts = t0 + (float(fIdx - 4) + jitter) * dt;
        evalF = ro + rd * ts;
      }

      float dp = sdPlushOnly(evalF, rig);

      if (fIdx < 4) {
        gN += tetF * dp;
        if (fIdx == 3) {
          gN = normalize(gN);
          gNLoc = normalize(toPoseDir(gN, rig));
        }
      } else if (dp > 0.0 && dp < furLen) {
        vec3 qs = toLocal(evalF, rig);
        float capMask = covered ? smoothstep(0.0, 0.16, brimY - qs.y) : 1.0;
        if (capMask > 0.01) {
          vec3 qSurf = qs - gNLoc * dp;
          float strand = smoothstep(0.26, 0.84, noise3(qSurf * vec3(76.0, 58.0, 76.0)));
          float tipLen = furLen * (0.25 + 0.75 * strand);
          float h = dp / max(tipLen, 0.001);
          if (h < 1.0) {
            float dens = (1.0 - smoothstep(0.10, 1.0, h)) * 0.34 * grazeMask * capMask;
            vec3 bCol = toLinear(plushColorAt(qSurf));
            float d1 = clamp((dot(gN, L1) + 0.38) / 1.38, 0.0, 1.0);
            float backRim = pow(clamp(dot(gN, L3) * 0.5 + 0.5, 0.0, 1.0), 1.6);
            vec3 hairCol = bCol * (0.72 + 0.42 * d1) + mix(bCol, vec3(1.0, 0.96, 0.82), 0.42) * backRim * 0.24;
            float a = dens * (1.0 - furAlpha);
            furAccum += hairCol * a;
            furAlpha += a;
            if (furAlpha > 0.92) break;
          }
        }
      }
    }
  }

  vec3 bodyPre = furAccum + coreCol * coreAlpha * (1.0 - furAlpha);
  float bodyA = furAlpha + coreAlpha * (1.0 - furAlpha);

  // 상태·트릭 연동 별빛 후광 (별 본체 SDF 외곽 소프트 글로우 + 캔버스 경계 감쇠)
  float haloBand = mix(0.15, 0.26, clamp(rig.auraBoost, 0.0, 1.0));
  float effHaloD = max(minPlushD - furLen * 0.35, 0.0);
  float haloAlpha = 0.0;
  if (effHaloD < haloBand) {
    float edge = 1.0 - smoothstep(0.0, haloBand, effHaloD);
    float softEdge = pow(edge, 1.85);
    float haloStrength = clamp(0.18 + rig.auraBoost * 0.62, 0.0, 0.88);
    float edgeFade = 1.0 - smoothstep(0.76, 0.98, max(abs(uv.x), abs(uv.y)));
    haloAlpha = softEdge * haloStrength * (uLightBg == 1 ? 0.46 : 0.66) * edgeFade;
  }
  vec3 haloPre = bodyPre + auraColLin * 1.25 * haloAlpha * (1.0 - bodyA);
  float haloOutA = bodyA + haloAlpha * (1.0 - bodyA);

  vec3 floorLin = toLinear(floorCol);
  vec3 outPre = haloPre + floorLin * floorAlpha * (1.0 - haloOutA);
  float outA = haloOutA + floorAlpha * (1.0 - haloOutA);

  vec3 outRgb = (outA > 0.001) ? (outPre / outA) : vec3(0.0);
  outRgb = (outRgb * (2.51 * outRgb + 0.03)) / (outRgb * (2.43 * outRgb + 0.59) + 0.14);
  outRgb = pow(clamp(outRgb, 0.0, 1.0), vec3(1.0 / 2.2));

  fragColor = vec4(outRgb, clamp(outA, 0.0, 1.0));
}
`;
