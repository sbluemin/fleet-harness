import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";

import { MONGLE_ACTIVITY_CODE } from "../look/mongle-palette.js";
import type { AdmiralWorkPose } from "./admiral-work-motion.js";
import { clamp, fract, mix, smoothstep } from "./math.js";

/** 걸어 다니는 3D 몸의 동작과 표정. 무엇을 할지 받아 몸의 자세를 계산한다. 어디를 걷는지는 모른다. */

export type WorldAnimMode =
  | "idle"
  | "walk"
  | "sprint"
  | "jump"
  | "sit"
  | "doze"
  | "sleep"
  | "talk"
  | "wave"
  | "cheer"
  | "spin"
  | "shake"
  | "work-edit"
  | "work-read"
  | "work-think"
  | "work-run"
  | "fly"
  | "dive"
  | "takeoff-charge"
  | "takeoff-ascend"
  | "hero-land"
  | "clap"
  | "twirl"
  | "fish-cast"
  | "fish-wait"
  | "fish-bite"
  | "tumble"
  | "barrel_roll"
  | "star_hop";

export type WorldExpression = "normal" | "happy" | "sleepy" | "surprised" | "focused";

export const WORLD_ANIM_CODE: Readonly<Record<WorldAnimMode, number>> = {
  idle: 0,
  walk: 1,
  sprint: 2,
  jump: 3,
  sit: 4,
  doze: 5,
  sleep: 6,
  talk: 7,
  wave: 8,
  cheer: 9,
  spin: 10,
  shake: 11,
  "work-edit": 12,
  "work-read": 13,
  "work-think": 14,
  "work-run": 15,
  fly: 16,
  dive: 17,
  "takeoff-charge": 20,
  "takeoff-ascend": 21,
  "hero-land": 22,
  clap: 23,
  twirl: 24,
  "fish-cast": 25,
  "fish-wait": 26,
  "fish-bite": 27,
  tumble: 28,
  barrel_roll: 29,
  star_hop: 30,
};

export const WORLD_EXPRESSION_CODE: Readonly<Record<WorldExpression, number>> = {
  normal: 0,
  happy: 1,
  sleepy: 2,
  surprised: 3,
  focused: 4,
};

let rigReducedMotionBound = false;
let rigReducedMotion = false;

export function isRigReducedMotion(): boolean {
  if (!rigReducedMotionBound && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    rigReducedMotionBound = true;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    rigReducedMotion = mq.matches;
    mq.addEventListener("change", (ev) => {
      rigReducedMotion = ev.matches;
    });
  }
  return rigReducedMotion;
}

export function resolveRigTransitionDuration(prevAnim: number, nextAnim: number): number {
  if (isRigReducedMotion()) return 0;
  // 시네마틱 이륙·급강하·히어로 착지 시퀀스는 타이밍 정확도를 위해 즉시/초단기 전이
  if (
    (prevAnim === 20 && nextAnim === 21)
    || (prevAnim === 21 && nextAnim === 16)
    || nextAnim === 20
    || nextAnim === 17
    || nextAnim === 22
  ) {
    return 0.06;
  }
  // 낚시 캐스팅·입질 당기기 전이는 즉각적인 손맛을 위해 민첩하게(0.11초)
  if (nextAnim === 25 || nextAnim === 27) {
    return 0.11;
  }
  // 플레이어 지상 이동·질주·점프 전이는 민첩하게(0.16초)
  if (prevAnim <= 3 && nextAnim <= 3 && (prevAnim !== 0 || nextAnim !== 0)) {
    return 0.16;
  }
  // 작업 활동·상태·감정표현 전이는 부드럽게(0.34초)
  return 0.34;
}

export interface ActorAnimRig {
  offX: number;
  offY: number;
  offZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  roll: number;
  yawAdd: number;
  pitchAdd: number;
  eyeX: number;
  eyeY: number;
  eyeBlink: number;
  wingFlapL: number;
  wingFlapR: number;
  wingFwdL: number;
  wingFwdR: number;
  hatBounce: number;
  supermanPose: number;
  fightPose: number;
  legStride: number;
  auraBoost: number;
  blushAdd: number;
  exprMode: number;
}

export function createEmptyActorRig(): ActorAnimRig {
  return {
    offX: 0,
    offY: 0,
    offZ: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    roll: 0,
    yawAdd: 0,
    pitchAdd: 0,
    eyeX: 0,
    eyeY: 0,
    eyeBlink: 1,
    wingFlapL: 0,
    wingFlapR: 0,
    wingFwdL: 0,
    wingFwdR: 0,
    hatBounce: 0,
    supermanPose: 0,
    fightPose: 0,
    legStride: 0,
    auraBoost: 0,
    blushAdd: 0,
    exprMode: 0,
  };
}

/** 앞선 자세에서 선 자세로 잇는다. 한 바퀴 도는 몸짓은 되감지 않고 가까운 쪽으로 선다. */
export function blendTowardStand(from: ActorAnimRig, rig: ActorAnimRig, k: number): void {
  for (const key of Object.keys(rig) as (keyof ActorAnimRig)[]) {
    if (key === "exprMode") {
      if (k < 0.5) rig.exprMode = from.exprMode;
      continue;
    }
    let start = from[key];
    if (key === "roll" || key === "yawAdd" || key === "pitchAdd") {
      start -= Math.round((start - rig[key]) / (Math.PI * 2)) * Math.PI * 2;
    }
    rig[key] = mix(start, rig[key], k);
  }
}

/** 일하는 몸짓을 `gain`만큼 얹는다. 0이면 원래 자세 그대로다. */
export function applyAdmiralWorkPose(rig: ActorAnimRig, pose: AdmiralWorkPose, gain: number): void {
  rig.offX = mix(rig.offX, pose.offX, gain);
  rig.offY = mix(rig.offY, pose.offY, gain);
  rig.scaleX = mix(rig.scaleX, pose.scaleX, gain);
  rig.scaleY = mix(rig.scaleY, pose.scaleY, gain);
  rig.scaleZ = mix(rig.scaleZ, pose.scaleZ, gain);
  rig.roll = mix(rig.roll, pose.roll, gain);
  rig.yawAdd = mix(rig.yawAdd, pose.yawAdd, gain);
  rig.pitchAdd = mix(rig.pitchAdd, pose.pitchAdd, gain);
  rig.eyeX = mix(rig.eyeX, pose.eyeX, gain);
  rig.eyeY = mix(rig.eyeY, pose.eyeY, gain);
  rig.wingFlapL = mix(rig.wingFlapL, pose.wingFlapL, gain);
  rig.wingFlapR = mix(rig.wingFlapR, pose.wingFlapR, gain);
  rig.fightPose = mix(rig.fightPose, pose.fightPose, gain);
  rig.legStride = mix(rig.legStride, pose.legStride, gain);
  rig.hatBounce += pose.hatBounce * gain;
  if (gain > 0.5 && rig.exprMode === WORLD_EXPRESSION_CODE.focused) rig.exprMode = pose.exprMode;
}

export interface ActorAnimInputs {
  readonly isStarlight: boolean;
  readonly isQuaker: boolean;
  readonly expression: number;
  readonly animPhase: number;
  readonly moveSpeed: number;
  readonly jumpVel: number;
  readonly hatBounce: number;
  /** 0보다 크면 정지 유휴 동작이 이 길이(초)로 매끄럽게 되풀이되도록 박자를 맞춘다. */
  readonly loopSec?: number | undefined;
}

function actorLoopRate(w: number, loopSec: number): number {
  return loopSec > 0 ? Math.max(1, Math.round((w * loopSec) / (Math.PI * 2))) * ((Math.PI * 2) / loopSec) : w;
}

/** 별빛 요정의 보행을 유지하고 제독의 유한 트릭만 정규화된 위상으로 계산한다. */
export function applyAdmiralRig(
  rig: ActorAnimRig,
  star: AdmiralStarState,
  mode: WorldAnimMode,
  phase: number,
  t = 0,
  loopSec = 0,
): void {
  const u = clamp(phase, 0, 1);
  const arc = Math.sin(Math.PI * u);
  const turn = smoothstep(0, 1, u) * Math.PI * 2;
  rig.auraBoost = 0.14;
  if (star === "working") {
    rig.auraBoost = 0.56;
    rig.wingFlapL += 0.24;
    rig.wingFlapR -= 0.14;
  } else if (star === "complete") {
    const breath = Math.sin(t * actorLoopRate(2.2, loopSec));
    const armWave = Math.sin(t * actorLoopRate(3.2, loopSec));
    if (mode === "idle") {
      rig.scaleX = 1.0 + breath * 0.025;
      rig.scaleY = 1.0 - breath * 0.026;
      rig.scaleZ = 1.0 + breath * 0.018;
      rig.roll = Math.sin(t * actorLoopRate(1.2, loopSec)) * 0.04;
      rig.wingFlapL = armWave * 0.14;
      rig.wingFlapR = armWave * 0.14;
    }
    rig.fightPose = 0.78 + armWave * 0.08;
    rig.hatBounce += 0.035 + breath * 0.012;
    rig.auraBoost = 0.72;
  } else if (star === "attention") {
    rig.roll -= 0.15;
    rig.eyeY = 0.03;
    rig.wingFlapL += 0.36;
    rig.wingFlapR += 0.36;
    rig.auraBoost = 0.88;
  } else if (mode === "wave") {
    const w = clamp((u - 0.32) / 0.68, 0, 1);
    const sweep = Math.sin(Math.min(u / 0.32, 1) * Math.PI * 2);
    const raise = Math.sin(w * Math.PI);
    rig.yawAdd += sweep * 0.28;
    rig.eyeX = sweep * 0.058;
    rig.wingFlapR += (1.45 + Math.sin(w * 18) * 0.76) * raise;
    rig.roll -= raise * 0.15;
    rig.hatBounce += raise * 0.045;
    rig.auraBoost += raise * 0.36;
    if (raise > 0.36) rig.exprMode = 5;
  } else if (mode === "spin" || mode === "barrel_roll") {
    if (mode === "spin") {
      rig.yawAdd += turn;
      rig.wingFlapL += arc * 0.65;
      rig.wingFlapR += arc * 0.65;
    } else {
      rig.roll += turn;
      rig.pitchAdd += arc * 0.34;
      rig.supermanPose = 0.72 * arc;
      rig.offX += Math.sin(u * Math.PI * 2) * 0.085;
      if (u > 0.54 && u < 0.9) rig.exprMode = 5;
    }
    rig.offY += arc * 0.16;
    rig.scaleX -= arc * 0.08;
    rig.scaleY += arc * 0.12;
    rig.hatBounce += arc * 0.08;
    rig.auraBoost += arc * 0.56;
  } else if (mode === "tumble" || mode === "star_hop") {
    const air = clamp((u - 0.16) / 0.68, 0, 1);
    const squash = Math.sin(Math.PI * Math.min(1, u / 0.16, (1 - u) / 0.16));
    let hop = Math.sin(air * Math.PI);
    if (mode === "tumble") {
      rig.pitchAdd += smoothstep(0, 1, air) * Math.PI * 2;
      rig.legStride = Math.sin(air * Math.PI * 2) * 0.45;
    } else {
      hop = air < 0.55 ? Math.sin(air / 0.55 * Math.PI) : Math.sin((air - 0.55) / 0.45 * Math.PI) * 0.72;
      rig.fightPose = Math.min(1, hop * 1.8) - squash * 0.24;
      rig.roll += Math.sin(air * Math.PI * 2) * 0.14;
    }
    rig.offY += hop * 0.23 - squash * 0.08;
    rig.scaleX += squash * 0.15 - hop * 0.08;
    rig.scaleY += hop * 0.12 - squash * 0.17;
    rig.scaleZ += squash * 0.12;
    rig.hatBounce += hop * 0.085 + squash * (u < 0.5 ? -0.025 : 0.055);
    rig.auraBoost += hop * 0.62;
    if (u < 0.16) rig.exprMode = 4;
  }
}

export function computeActorAnimRigFor(
  out: ActorAnimRig,
  worldAnim: number,
  state: number,
  activity: number,
  t: number,
  inp: ActorAnimInputs,
): void {
  out.offX = 0;
  out.offY = 0;
  out.offZ = 0;
  out.scaleX = 1;
  out.scaleY = 1;
  out.scaleZ = 1;
  out.roll = 0;
  out.yawAdd = 0;
  out.pitchAdd = 0;
  out.eyeX = 0;
  out.eyeY = 0;
  out.eyeBlink = 1;
  out.wingFlapL = 0;
  out.wingFlapR = 0;
  out.wingFwdL = 0;
  out.wingFwdR = 0;
  out.hatBounce = clamp(inp.hatBounce, -0.18, 0.18);
  out.supermanPose = 0;
  out.fightPose = 0;
  out.legStride = 0;
  out.auraBoost = 0;
  out.blushAdd = 0;
  out.exprMode = inp.expression;

  const idleLoop = worldAnim === 0 && state === 0 ? (inp.loopSec ?? 0) : 0;

  if (inp.isQuaker || inp.isStarlight) {
    const wAmp = (state === 1 || state === 2) ? 0.30 : 0.14;
    const wSpd = (state === 1 || state === 2) ? 7.0 : actorLoopRate(3.2, idleLoop);
    const wf = Math.sin(t * wSpd) * wAmp;
    out.wingFlapL = wf;
    out.wingFlapR = wf;
  }

  const bt = fract(t / 4.4);
  if (bt > 0.92 && bt < 0.98) {
    out.eyeBlink = mix(1.0, 0.12, Math.sin(((bt - 0.92) / 0.06) * 3.14159));
  }

  if (worldAnim === 0) {
    if (state === 0) {
      const breath = Math.sin(t * actorLoopRate(2.2, idleLoop));
      out.scaleX = 1.0 + breath * 0.025;
      out.scaleY = 1.0 - breath * 0.026;
      out.scaleZ = 1.0 + breath * 0.018;
      out.roll = Math.sin(t * actorLoopRate(1.2, idleLoop)) * 0.04;
    } else if (state === 1) {
      out.roll = Math.sin(t * 1.8) * 0.06;
      if (activity === 1) {
        const w = Math.sin(t * 2.2);
        out.roll = -0.12 + w * 0.05;
        out.eyeX = Math.sin(t * 1.5) * 0.04;
        out.eyeY = 0.04;
      } else if (activity === 2) {
        out.pitchAdd = 0.07;
        out.eyeX = Math.sin(t * 2.6) * 0.05;
        out.eyeY = -0.04;
      } else if (activity === 3) {
        const w = Math.sin(t * 7.8);
        out.scaleX = 1.0 + w * 0.06;
        out.scaleY = 1.0 - w * 0.07;
        out.scaleZ = 1.0 + w * 0.03;
        out.eyeX = -0.02;
        out.eyeY = -0.035;
      } else if (activity === 4) {
        const p = fract(t * 0.9);
        const sq = Math.sin(p * 6.28318);
        out.scaleX = 1.0 - sq * 0.08;
        out.scaleY = 1.0 + sq * 0.09;
        out.scaleZ = 1.0 - sq * 0.05;
      } else if (activity === 5) {
        const sc = Math.sin(t * 2.6);
        out.yawAdd = sc * 0.18;
        out.eyeX = sc * 0.05;
        out.eyeY = 0.025;
      } else if (activity === 6) {
        const w = Math.sin(t * 4.2);
        out.scaleX = 1.0 - w * 0.04;
        out.scaleY = 1.0 + w * 0.05;
      }
    } else if (state === 2 || state === 3) {
      const sw = Math.sin(t * 2.4);
      out.roll = sw * 0.16;
      out.eyeY = 0.035;
    }
  } else if (worldAnim === 1) {
    const spd = clamp(inp.moveSpeed / 3.4, 0.40, 1.50);
    const g = t * (7.2 + spd * 3.6);
    const stepBounce = Math.abs(Math.sin(g));
    const st = (stepBounce - 0.5) * 0.075 * spd;
    out.roll = Math.sin(g) * (0.11 + 0.05 * spd);
    out.pitchAdd = 0.055 * spd;
    out.offY += stepBounce * 0.068 * spd;
    out.scaleX = 1.0 - st * 0.65;
    out.scaleY = 1.0 + st;
    out.scaleZ = 1.0 - st * 0.65;
    out.wingFlapL = Math.sin(g) * 0.34;
    out.wingFlapR = -Math.sin(g) * 0.34;
  } else if (worldAnim === 2) {
    const g = t * 15.2;
    const sb = Math.abs(Math.sin(g));
    const st = (sb - 0.45) * 0.13;
    out.pitchAdd = 0.26;
    out.roll = Math.sin(g) * 0.13;
    out.offY += sb * 0.095;
    out.scaleX = 1.0 - st * 0.70;
    out.scaleY = 1.0 + st;
    out.scaleZ = 1.0 + 0.05 - st * 0.45;
    out.wingFlapL = 0.18 + Math.sin(g * 1.15) * 0.42;
    out.wingFlapR = -0.18 - Math.sin(g * 1.15) * 0.42;
    out.legStride = Math.sin(g);
  } else if (worldAnim === 3) {
    const jv = clamp(inp.jumpVel * 0.13, -0.22, 0.24);
    const stretch = Math.abs(jv);
    out.scaleX = 1.0 - stretch * 0.42;
    out.scaleY = 1.0 + stretch * 0.64;
    out.scaleZ = 1.0 - stretch * 0.42;
    out.pitchAdd = -jv * 0.42;
    out.wingFlapL = 0.44 + Math.sin(t * 14.0) * 0.16;
    out.wingFlapR = out.wingFlapL;
  } else if (worldAnim === 4) {
    const br = Math.sin(t * 1.8);
    out.offY = -0.10;
    out.scaleX = 1.10 + br * 0.022;
    out.scaleY = 0.87 - br * 0.020;
    out.scaleZ = 1.10 + br * 0.018;
    out.roll = Math.sin(t * 1.3) * 0.055;
    out.pitchAdd = -0.04;
    out.wingFlapL = -0.10;
    out.wingFlapR = -0.10;
  } else if (worldAnim === 5) {
    const ph = inp.animPhase > 0.001 ? inp.animPhase : t;
    const cyc = fract(ph / 3.6);
    const br = Math.sin(ph * 1.5);
    out.offY = -0.09;
    out.scaleX = 1.08 + br * 0.025;
    out.scaleY = 0.88 - br * 0.022;
    out.scaleZ = 1.08;
    if (cyc < 0.78) {
      const droop = smoothstep(0.05, 0.76, cyc);
      out.pitchAdd = droop * 0.30;
      out.roll = Math.sin(ph * 1.1) * 0.06 + droop * 0.08;
      if (droop > 0.28) out.exprMode = 2;
    } else if (cyc < 0.90) {
      const jolt = Math.sin(((cyc - 0.78) / 0.12) * 3.14159);
      out.pitchAdd = mix(0.28, -0.09, jolt);
      out.offY += jolt * 0.06;
      out.scaleX *= 1.0 - jolt * 0.06;
      out.scaleY *= 1.0 + jolt * 0.08;
      out.scaleZ *= 1.0 - jolt * 0.06;
      out.exprMode = 3;
    } else {
      const settle = (cyc - 0.90) / 0.10;
      out.pitchAdd = mix(-0.06, 0.02, settle);
    }
  } else if (worldAnim === 6) {
    const br = Math.sin(t * 1.25);
    out.offY = -0.12;
    out.roll = 0.23 + br * 0.025;
    out.pitchAdd = 0.10;
    out.scaleX = 1.11 + br * 0.045;
    out.scaleY = 0.84 - br * 0.038;
    out.scaleZ = 1.09 + br * 0.032;
    out.wingFlapL = -0.14;
    out.wingFlapR = -0.14;
    out.exprMode = 2;
  } else if (worldAnim === 7) {
    const nod = Math.sin(t * 6.8);
    out.pitchAdd = nod * 0.10;
    out.roll = Math.sin(t * 3.1) * 0.13;
    out.yawAdd = Math.sin(t * 2.4) * 0.10;
    out.offY += Math.max(0.0, nod) * 0.038;
    out.scaleX = 1.0 - nod * 0.03;
    out.scaleY = 1.0 + nod * 0.04;
    out.scaleZ = 1.0 - nod * 0.03;
    out.wingFlapL = Math.sin(t * 6.8) * 0.26;
    out.wingFlapR = -Math.sin(t * 6.8 + 0.6) * 0.26;
  } else if (worldAnim === 8) {
    const ph = inp.animPhase;
    const wv = Math.sin(ph * 11.5);
    const sq = Math.sin(ph * 5.8) * 0.05;
    out.roll = -0.14 + wv * 0.10;
    out.yawAdd = 0.08 + Math.sin(ph * 5.5) * 0.07;
    out.offY += Math.abs(Math.sin(ph * 5.8)) * 0.055;
    out.scaleX = 1.0 - sq;
    out.scaleY = 1.0 + sq;
    out.scaleZ = 1.0 - sq;
    out.wingFlapR = 0.54 + wv * 0.34;
    out.wingFlapL = -0.06 + Math.sin(ph * 4.0) * 0.06;
  } else if (worldAnim === 9) {
    const ph = inp.animPhase;
    if (ph < 0.18) {
      const dip = Math.sin((ph / 0.18) * 3.1415926);
      out.offY -= dip * 0.09;
      out.scaleX = 1.0 + dip * 0.14;
      out.scaleY = 1.0 - dip * 0.16;
      out.scaleZ = 1.0 + dip * 0.14;
      out.fightPose = -0.22 * dip;
    } else {
      const hp = ph - 0.18;
      const hop = Math.abs(Math.sin(hp * 7.6));
      const st = (hop - 0.32) * 0.16;
      out.offY += hop * 0.19;
      out.scaleX = 1.0 - st * 0.62;
      out.scaleY = 1.0 + st;
      out.scaleZ = 1.0 - st * 0.62;
      out.roll = Math.sin(hp * 7.6) * 0.14;
      out.wingFlapL = 0.50 + Math.sin(hp * 16.0) * 0.34;
      out.wingFlapR = out.wingFlapL;
      out.fightPose = 0.68 + hop * 0.32;
      out.blushAdd = 0.55;
      out.exprMode = 1;
    }
  } else if (worldAnim === 10) {
    const u = clamp(inp.animPhase / 0.85, 0.0, 1.0);
    const easeU = u * u * (3.0 - 2.0 * u);
    const arc = Math.sin(u * 3.1415926);
    out.yawAdd = easeU * 6.2831853;
    out.offY += arc * 0.18;
    out.scaleX = 1.0 - arc * 0.12;
    out.scaleY = 1.0 + arc * 0.18;
    out.scaleZ = 1.0 - arc * 0.12;
    out.wingFlapL = arc * 0.56;
    out.wingFlapR = arc * 0.56;
  } else if (worldAnim === 11) {
    const ph = inp.animPhase;
    const env = Math.sin(clamp(ph / 0.85, 0.0, 1.0) * 3.1415926);
    const sh = Math.sin(ph * 36.0) * env;
    out.roll = sh * 0.24;
    out.yawAdd = Math.cos(ph * 36.0) * env * 0.20;
    out.scaleX = 1.0 + Math.abs(sh) * 0.08;
    out.scaleY = 1.0 - Math.abs(sh) * 0.07;
    out.scaleZ = 1.0 + Math.abs(sh) * 0.06;
    out.wingFlapL = sh * 0.44;
    out.wingFlapR = -sh * 0.44;
    out.exprMode = 2;
  } else if (worldAnim === 12) {
    const w = Math.sin(t * 8.4);
    const hit = Math.pow(Math.max(0.0, w), 2.0);
    out.pitchAdd = 0.06 + hit * 0.16;
    out.scaleX = 1.0 + hit * 0.08;
    out.scaleY = 1.0 - hit * 0.09;
    out.scaleZ = 1.0 + hit * 0.05;
    out.eyeX = -0.02;
    out.eyeY = -0.04;
    out.wingFlapR = 0.18 + hit * 0.38;
  } else if (worldAnim === 13) {
    const sc = Math.sin(t * 2.8);
    out.pitchAdd = 0.12;
    out.yawAdd = sc * 0.12;
    out.eyeX = sc * 0.065;
    out.eyeY = -0.055;
  } else if (worldAnim === 14) {
    const w = Math.sin(t * 2.1);
    out.roll = -0.15 + w * 0.06;
    out.pitchAdd = -0.05;
    out.eyeX = Math.sin(t * 1.4) * 0.05;
    out.eyeY = 0.055;
  } else if (worldAnim === 15) {
    const p = Math.sin(t * 6.4);
    out.scaleX = 1.0 - p * 0.07;
    out.scaleY = 1.0 + p * 0.08;
    out.scaleZ = 1.0 - p * 0.05;
    out.offY += Math.max(0.0, p) * 0.045;
    out.wingFlapL = p * 0.25;
    out.wingFlapR = p * 0.25;
  } else if (worldAnim === 16) {
    const moveGlide = smoothstep(0.35, 4.8, inp.moveSpeed);
    const boost = smoothstep(20.0, 32.0, inp.moveSpeed);
    const hover = Math.sin(t * 2.9);
    out.offY += hover * mix(0.105, 0.038, moveGlide);
    if (inp.isStarlight) {
      // 정지 호버·저속 비행 중에도 뻣뻣히 서지 않고 은은하게 앞 기울임과 유영 포즈를 유지한다.
      const hoverSway = Math.sin(t * 2.1) * 0.045;
      out.pitchAdd = mix(0.38 + hoverSway, 0.80 + boost * 0.14, moveGlide);
      out.roll = Math.sin(t * 1.95) * mix(0.065, 0.030, moveGlide);
      out.scaleX = mix(0.99 + hover * 0.014, 0.94, moveGlide);
      out.scaleY = mix(1.02 - hover * 0.014, 1.09 + boost * 0.06, moveGlide);
      out.scaleZ = mix(0.99 + hover * 0.010, 0.95, moveGlide);
      const wf = mix(0.20 + Math.sin(t * 3.8) * 0.14, 0.09, moveGlide);
      out.wingFlapL = wf;
      out.wingFlapR = wf;
      out.supermanPose = mix(0.36, 1.0, moveGlide);
    } else if (inp.isQuaker) {
      const flapSpd = mix(9.2, 15.5 + boost * 3.5, moveGlide);
      const flap = Math.sin(t * flapSpd) * mix(0.34, 0.50, moveGlide);
      out.pitchAdd = mix(0.08, 0.62 + boost * 0.16, moveGlide);
      out.roll = Math.sin(t * 2.4) * mix(0.06, 0.035, moveGlide);
      out.scaleX = mix(1.0 + hover * 0.018, 0.96, moveGlide);
      out.scaleY = mix(1.0 - hover * 0.018, 1.06 + boost * 0.04, moveGlide);
      out.scaleZ = mix(1.0 + hover * 0.014, 0.96, moveGlide);
      out.wingFlapL = 0.24 + flap;
      out.wingFlapR = 0.24 + flap;
      out.supermanPose = moveGlide;
    } else {
      const paddle = Math.sin(t * mix(6.5, 12.0, moveGlide)) * 0.28;
      out.pitchAdd = mix(0.08, 0.68 + boost * 0.16, moveGlide);
      out.roll = Math.sin(t * 2.3) * mix(0.06, 0.03, moveGlide);
      out.scaleX = mix(1.0 + hover * 0.020, 0.95, moveGlide);
      out.scaleY = mix(1.0 - hover * 0.020, 1.06 + boost * 0.05, moveGlide);
      out.scaleZ = mix(1.0 + hover * 0.015, 0.96, moveGlide);
      out.wingFlapL = 0.22 + paddle;
      out.wingFlapR = 0.22 + paddle;
      out.supermanPose = moveGlide;
    }
    out.auraBoost = 0.34 + moveGlide * 0.26 + boost * 0.24;
    if (boost > 0.35 && out.exprMode === 0) out.exprMode = 1;
  } else if (worldAnim === 17) {
    const ph = inp.animPhase > 0.001 ? inp.animPhase : t;
    out.yawAdd = ph * 12.6;
    out.pitchAdd = inp.isStarlight ? 0.88 : 0.68;
    out.roll = Math.sin(ph * 9.0) * 0.10;
    out.scaleX = 0.88;
    out.scaleY = 1.18;
    out.scaleZ = 0.90;
    const dFlap = inp.isQuaker ? (0.52 + Math.sin(t * 18.0) * 0.24) : 0.58;
    out.wingFlapL = dFlap;
    out.wingFlapR = dFlap;
    out.supermanPose = 0.55;
    out.auraBoost = 1.0;
    out.exprMode = 1;
  } else if (worldAnim === 20) {
    const ph = clamp(inp.animPhase, 0.0, 1.0);
    if (ph < 0.34) {
      const u = smoothstep(0.0, 0.34, ph);
      out.offY -= u * 0.11;
      out.scaleX = mix(1.0, 1.16, u);
      out.scaleY = mix(1.0, 0.82, u);
      out.scaleZ = mix(1.0, 1.16, u);
      out.pitchAdd = 0.14 * u;
      out.fightPose = -0.28 * u;
      out.auraBoost = u * 0.25;
      out.exprMode = 4;
    } else {
      const u = smoothstep(0.34, 0.62, ph);
      const hold = smoothstep(0.34, 1.0, ph);
      const pulse = Math.sin(ph * 26.0) * 0.022 * u;
      out.offY += mix(-0.11, 0.11, u) + pulse;
      out.scaleX = mix(1.16, 0.95, u);
      out.scaleY = mix(0.82, 1.15, u);
      out.scaleZ = mix(1.16, 0.95, u);
      out.pitchAdd = mix(0.14, -0.06, u);
      out.roll = Math.sin(ph * 18.0) * 0.045 * u;
      out.hatBounce += Math.sin(u * 3.1415926) * 0.07;
      out.wingFlapL = 0.65 * u;
      out.wingFlapR = 0.65 * u;
      out.fightPose = u;
      out.auraBoost = mix(0.28, 0.86, hold);
      out.blushAdd = 0.82 * u;
      out.exprMode = 1;
    }
  } else if (worldAnim === 21) {
    const ph = inp.animPhase > 0.001 ? clamp(inp.animPhase, 0.0, 1.0) : fract(t * 1.4);
    const ease = smoothstep(0.0, 0.18, ph);
    out.yawAdd = ph * 15.707963;
    out.pitchAdd = -0.06 * ease;
    out.scaleX = mix(0.96, 0.86, ease);
    out.scaleY = mix(1.12, 1.24, ease);
    out.scaleZ = mix(0.96, 0.86, ease);
    out.wingFlapL = 0.72;
    out.wingFlapR = 0.72;
    out.fightPose = 0.88;
    out.auraBoost = 1.0;
    out.blushAdd = 0.65;
    out.exprMode = 1;
  } else if (worldAnim === 22) {
    const ph = clamp(inp.animPhase, 0.0, 1.0);
    if (ph < 0.44) {
      const u = Math.sin((ph / 0.44) * 3.1415926);
      out.offY -= u * 0.16;
      out.scaleX = mix(1.0, 1.22, u);
      out.scaleY = mix(1.0, 0.72, u);
      out.scaleZ = mix(1.0, 1.22, u);
      out.pitchAdd = 0.22 * u;
      out.fightPose = -0.24 * u;
      out.auraBoost = (1.0 - ph / 0.44) * 0.65;
      out.exprMode = 4;
    } else {
      const u = smoothstep(0.44, 0.72, ph);
      const tail = 1.0 - smoothstep(0.85, 1.0, ph);
      const pop = Math.sin(u * 3.1415926);
      const kScale = pop * 0.75 * tail;
      out.offY += pop * 0.15 * tail;
      out.scaleX = mix(1.0, 0.94, kScale);
      out.scaleY = mix(1.0, 1.13, kScale);
      out.scaleZ = mix(1.0, 0.94, kScale);
      out.pitchAdd = -0.05 * u * tail;
      out.hatBounce += pop * 0.06 * tail;
      out.wingFlapL = 0.62 * u * tail;
      out.wingFlapR = 0.62 * u * tail;
      out.fightPose = u * tail;
      out.auraBoost = 0.32 * tail;
      out.blushAdd = 0.72 * tail;
      out.exprMode = 1;
    }
  } else if (worldAnim === 23) {
    const ph = inp.animPhase > 0.001 ? inp.animPhase : t;
    const clapWave = Math.sin(ph * 12.6);
    const clapHit = Math.pow(Math.max(0.0, clapWave), 2.0);
    const hop = Math.abs(Math.sin(ph * 6.3));
    out.offY += hop * 0.085;
    out.scaleX = 1.0 + clapHit * 0.055 - hop * 0.04;
    out.scaleY = 1.0 - clapHit * 0.055 + hop * 0.07;
    out.scaleZ = 1.0 + clapHit * 0.04;
    out.roll = Math.sin(ph * 6.3) * 0.11;
    out.pitchAdd = -0.04 + clapHit * 0.05;
    out.wingFlapL = 0.24 + clapWave * 0.36;
    out.wingFlapR = 0.24 + clapWave * 0.36;
    out.fightPose = 0.22 + clapHit * 0.24;
    out.blushAdd = 0.56;
    out.exprMode = 1;
  } else if (worldAnim === 24) {
    const u = inp.animPhase > 0.001 ? fract(inp.animPhase / 1.15) : fract(t * 0.85);
    const easeU = u * u * (3.0 - 2.0 * u);
    const arc = Math.sin(u * 3.1415926);
    out.yawAdd = easeU * 6.2831853;
    out.offY += arc * 0.16;
    out.roll = Math.sin(u * 6.2831853) * 0.10;
    out.scaleX = 1.0 - arc * 0.10;
    out.scaleY = 1.0 + arc * 0.14;
    out.scaleZ = 1.0 - arc * 0.10;
    out.wingFlapL = 0.42 + arc * 0.34;
    out.wingFlapR = 0.42 + arc * 0.34;
    out.fightPose = 0.45 + arc * 0.40;
    out.auraBoost = 0.32 + arc * 0.38;
    out.blushAdd = 0.65;
    out.exprMode = 1;
  } else if (worldAnim === 25) {
    const ph = clamp(inp.animPhase, 0.0, 1.0);
    if (ph < 0.38) {
      const u = smoothstep(0.0, 0.38, ph);
      out.pitchAdd = -0.24 * u;
      out.yawAdd = -0.18 * u;
      out.roll = 0.06 * u;
      out.scaleX = mix(1.0, 0.96, u);
      out.scaleY = mix(1.0, 1.06, u);
      out.scaleZ = mix(1.0, 0.96, u);
      out.wingFlapR = 0.62 * u;
      out.exprMode = 4;
    } else if (ph < 0.68) {
      const u = smoothstep(0.38, 0.68, ph);
      out.pitchAdd = mix(-0.24, 0.26, u);
      out.yawAdd = mix(-0.18, 0.14, u);
      out.roll = mix(0.06, -0.07, u);
      out.offY += Math.sin(u * 3.1415926) * 0.055;
      out.scaleX = mix(0.96, 1.05, u);
      out.scaleY = mix(1.06, 0.94, u);
      out.scaleZ = mix(0.96, 1.05, u);
      out.wingFlapR = mix(0.62, -0.34, u);
      out.wingFlapL = -0.18 * u;
      out.exprMode = 4;
    } else {
      const u = smoothstep(0.68, 1.0, ph);
      out.pitchAdd = mix(0.26, 0.04, u);
      out.yawAdd = mix(0.14, 0.0, u);
      out.roll = mix(-0.07, 0.0, u);
      out.scaleX = mix(1.05, 1.0, u);
      out.scaleY = mix(0.94, 1.0, u);
      out.scaleZ = mix(1.05, 1.0, u);
      out.wingFlapR = mix(-0.34, 0.12, u);
      out.exprMode = 4;
    }
  } else if (worldAnim === 26) {
    const br = Math.sin(t * 2.1);
    const nod = Math.pow(Math.max(0.0, Math.sin(t * 0.65)), 6.0) * 0.065;
    out.offY += br * 0.014;
    out.scaleX = 1.0 + br * 0.012;
    out.scaleY = 1.0 - br * 0.014;
    out.scaleZ = 1.0 + br * 0.010;
    out.pitchAdd = 0.04 + nod;
    out.roll = Math.sin(t * 1.15) * 0.025;
    out.eyeX = Math.sin(t * 0.9) * 0.022;
    out.eyeY = -0.045;
    out.wingFlapR = 0.12 + Math.sin(t * 1.8) * 0.04;
    out.wingFlapL = -0.06;
  } else if (worldAnim === 27) {
    const pull = 0.5 + 0.5 * Math.sin(t * 17.5);
    out.offY -= 0.055 + pull * 0.032;
    out.pitchAdd = -0.26 - pull * 0.08;
    out.roll = Math.sin(t * 12.0) * 0.095;
    out.yawAdd = Math.cos(t * 11.0) * 0.055;
    out.scaleX = 1.06 + pull * 0.04;
    out.scaleY = 0.91 - pull * 0.03;
    out.scaleZ = 1.05;
    out.wingFlapL = -0.32 - pull * 0.20;
    out.wingFlapR = -0.36 - pull * 0.24;
    out.blushAdd = 0.45;
    out.exprMode = 3;
  }

  if (inp.isQuaker && isWorkingPose(worldAnim, state)) {
    applyQuakerWorkWings(out, activity, t);
  }
}

function isWorkingPose(worldAnim: number, state: number): boolean {
  return state === 1 && (worldAnim === 0 || (worldAnim >= 12 && worldAnim <= 15));
}

// 콘솔 아바타와 같은 날갯짓과 전방 회전. 월드 리그는 날개를 드는 각도의 부호가 반대다.
function applyQuakerWorkWings(out: ActorAnimRig, activity: number, t: number): void {
  switch (activity) {
    case MONGLE_ACTIVITY_CODE.think:
      out.wingFlapL = -0.16 - Math.abs(Math.sin(t * 4.5)) * 0.22;
      out.wingFlapR = 0.14 - Math.sin(t * 2.2) * 0.05;
      out.wingFwdL = 0.58;
      out.wingFwdR = -0.05;
      break;
    case MONGLE_ACTIVITY_CODE.read:
      out.wingFlapL = 0.12;
      out.wingFlapR = 0.10 - Math.max(0, Math.sin(t * 2.8)) * 0.26;
      out.wingFwdL = out.wingFwdR = 0.88;
      break;
    case MONGLE_ACTIVITY_CODE.edit:
      out.wingFlapL = 0.14;
      out.wingFlapR = 0.06 - Math.cos(t * 11) * 0.13;
      out.wingFwdL = 0.82;
      out.wingFwdR = 0.78 + Math.sin(t * 14) * 0.07;
      break;
    case MONGLE_ACTIVITY_CODE.run:
      out.wingFlapL = out.wingFlapR = -0.28 - Math.sin(t * 11) * 0.44;
      out.wingFwdL = out.wingFwdR = 0.14;
      break;
    case MONGLE_ACTIVITY_CODE.fetch:
      out.wingFlapL = 0.18;
      out.wingFlapR = -0.14 - Math.sin(t * 2.6) * 0.08;
      out.wingFwdL = -0.10;
      out.wingFwdR = 0.62;
      break;
    case MONGLE_ACTIVITY_CODE.delegate:
      out.wingFlapL = 0.22;
      out.wingFlapR = -0.56 - Math.sin(t * 7) * 0.26;
      out.wingFwdL = -0.08;
      out.wingFwdR = -0.10;
      break;
    case MONGLE_ACTIVITY_CODE.text: {
      const beat = Math.sin(t * 5.8);
      const left = Math.max(0, beat);
      const right = Math.max(0, -beat);
      out.wingFlapL = -0.05 - left * 0.42;
      out.wingFlapR = -0.05 - right * 0.42;
      out.wingFwdL = 0.38 + left * 0.20;
      out.wingFwdR = 0.38 + right * 0.20;
      break;
    }
    case MONGLE_ACTIVITY_CODE.compact: {
      const squeeze = 0.5 + 0.5 * Math.sin(t * 3.8);
      out.wingFlapL = out.wingFlapR = 0.08 - 0.34 * squeeze;
      out.wingFwdL = out.wingFwdR = 0.30 + 0.80 * squeeze;
      break;
    }
    case MONGLE_ACTIVITY_CODE.background:
      out.wingFlapL = out.wingFlapR = 0.16 - Math.sin(t * 2.2) * 0.06;
      out.wingFwdL = out.wingFwdR = 0.08;
      break;
  }
}

export function hasWorldActivityProp(isQuaker: boolean, worldAnim: number, state: number, activity: number): boolean {
  if (isQuaker) {
    return isWorkingPose(worldAnim, state) && activity >= 1 && activity <= 7 && activity !== 4;
  }
  if (
    worldAnim === 8 || worldAnim === 9 || worldAnim === 10
    || worldAnim === 16 || worldAnim === 17
    || (worldAnim >= 20 && worldAnim <= 24)
  ) {
    return true;
  }
  return state === 1 && activity >= 1 && activity <= 6;
}
