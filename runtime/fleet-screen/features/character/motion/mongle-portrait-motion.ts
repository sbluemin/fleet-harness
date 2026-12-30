import type { MongleActivity, MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { clamp, mix, smoothstep } from "./math.js";

/** 몽글이와 진급 사령관의 작은 아바타가 취하는 자세. 몸을 그리는 셰이더와 몸에 걸친 소품이 같은 값을 쓴다. */
export interface MonglePortraitRig {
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
  floorGlow: number;
  floorScale: number;
  floorShiftX: number;
  wingFlapL: number;
  wingFlapR: number;
  wingFwdL: number;
  wingFwdR: number;
}

interface PoseInput {
  readonly state: MongleState;
  readonly activity: MongleActivity | null;
  /** 한 바퀴의 길이(초). 0이면 원래 박자 그대로다. */
  readonly loop: number;
}

export interface MonglePortraitRigInput extends PoseInput {
  readonly prevState: MongleState;
  readonly prevActivity: MongleActivity | null;
  readonly prevLoop: number;
  readonly transBlend: number;
  readonly timeSec: number;
  readonly frozen: boolean;
  readonly quaker: boolean;
  readonly mini: boolean;
}

const TAU = Math.PI * 2;

/** 박자가 바퀴에 정수 번 들어가게 맞춘 각속도. */
export function loopRate(rate: number, loop: number): number {
  return loop <= 0 ? rate : Math.max(1, Math.round((rate * loop) / TAU)) * (TAU / loop);
}

export function computeMonglePortraitRig(input: MonglePortraitRigInput): MonglePortraitRig {
  const current = poseFor(input, input);
  const { prevState, prevActivity, prevLoop, transBlend } = input;
  if (input.frozen || transBlend >= 0.999 || (prevState === input.state && prevActivity === input.activity)) return current;
  const previous = poseFor({ state: prevState, activity: prevActivity, loop: prevLoop }, input);
  const k = smoothstep(0, 1, clamp(transBlend, 0, 1));
  for (const name of Object.keys(current) as (keyof MonglePortraitRig)[]) current[name] = mix(previous[name], current[name], k);
  return current;
}

function poseFor({ state, activity, loop }: PoseInput, { timeSec, frozen, quaker, mini }: MonglePortraitRigInput): MonglePortraitRig {
  const wave = (rate: number): number => Math.sin(timeSec * loopRate(rate, loop));
  const cosWave = (rate: number): number => Math.cos(timeSec * loopRate(rate, loop));
  /** `sec`초마다 0에서 1로 오른다. */
  const cycle = (sec: number): number => ((timeSec * loopRate(TAU / sec, loop)) / TAU) % 1;
  const r: MonglePortraitRig = {
    offX: 0, offY: 0, offZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1, roll: 0, yawAdd: 0, pitchAdd: 0,
    eyeX: 0, eyeY: 0, eyeBlink: 1, floorGlow: 0, floorScale: 1, floorShiftX: 0,
    wingFlapL: 0, wingFlapR: 0, wingFwdL: 0, wingFwdR: 0,
  };

  if (frozen) {
    // 정지 자세 — 움직임을 꺼도 상태와 활동의 실루엣은 읽힌다.
    if (state === "running") {
      if (activity === "think") { r.eyeX = -0.04; r.eyeY = 0.04; }
      else if (activity === "read") { r.eyeX = 0; r.eyeY = -0.04; }
      else if (activity === "edit") { r.eyeX = -0.03; r.eyeY = -0.04; r.eyeBlink = 0.8; }
      else if (activity === "run") { r.scaleX = 1.05; r.scaleY = 0.93; r.scaleZ = 1.02; }
      else if (activity === "fetch") { r.eyeX = 0.04; r.eyeY = 0.025; }
      else if (activity === "delegate") { r.eyeX = 0.045; r.eyeY = 0; }
      else if (activity === "text") { r.eyeBlink = 0.76; }
      else if (activity === "compact") { r.scaleX = 0.9; r.scaleY = 1.08; r.scaleZ = 0.94; r.eyeBlink = 0.36; }
      else if (activity === "background") { r.eyeBlink = 0.56; }
      if (quaker && !mini) {
        if (activity === "think") { r.wingFlapL = 0.22; r.wingFwdL = 0.58; r.wingFlapR = -0.14; r.wingFwdR = -0.05; }
        else if (activity === "read") { r.wingFlapL = -0.12; r.wingFlapR = 0.04; r.wingFwdL = 0.88; r.wingFwdR = 0.88; }
        else if (activity === "edit") { r.wingFlapL = -0.14; r.wingFlapR = -0.04; r.wingFwdL = 0.82; r.wingFwdR = 0.78; }
        else if (activity === "run") { r.wingFlapL = 0.5; r.wingFlapR = 0.5; r.wingFwdL = 0.14; r.wingFwdR = 0.14; }
        else if (activity === "fetch") { r.wingFlapL = -0.18; r.wingFwdL = -0.1; r.wingFlapR = 0.14; r.wingFwdR = 0.62; }
        else if (activity === "delegate") { r.wingFlapL = -0.22; r.wingFwdL = -0.08; r.wingFlapR = 0.62; r.wingFwdR = -0.1; }
        else if (activity === "text") { r.wingFlapL = 0.3; r.wingFlapR = 0.04; r.wingFwdL = 0.45; r.wingFwdR = 0.32; }
        else if (activity === "compact") { r.wingFlapL = 0.16; r.wingFlapR = 0.16; r.wingFwdL = 0.88; r.wingFwdR = 0.88; }
        else if (activity === "background") { r.wingFlapL = -0.16; r.wingFlapR = -0.16; r.wingFwdL = 0.08; r.wingFwdR = 0.08; }
      }
    } else if (state === "awaiting") {
      r.eyeY = 0.04;
      r.floorGlow = 0.85;
    } else if (state === "decision") {
      r.roll = -0.14;
      r.eyeX = -0.04;
      r.floorGlow = 0.85;
      r.floorShiftX = -0.1;
    } else if (state === "review") {
      r.scaleX = 0.95; r.scaleY = 1.07; r.scaleZ = 1;
      r.offY = 0.04;
      r.floorGlow = 0.92;
      r.floorScale = 1.15;
    } else if (state === "done" || state === "ended") {
      r.scaleX = 1.06; r.scaleY = 0.92; r.scaleZ = 1.03;
      r.offY = -0.05;
    }
    return r;
  }

  if (quaker) {
    const wAmp = (state === "running" || state === "awaiting") ? 0.3 : ((state === "ended" || state === "fresh") ? 0.03 : 0.14);
    const wSpd = (state === "running" || state === "awaiting") ? 6.8 : 3.2;
    const baseFlap = wave(wSpd) * wAmp;
    r.wingFlapL = baseFlap;
    r.wingFlapR = baseFlap;
  }

  if (mini) {
    if (state === "running") {
      const b = wave(4.4);
      r.scaleX = 1 + b * 0.06;
      r.scaleY = 1 - b * 0.07;
      r.scaleZ = 1 + b * 0.04;
    }
    return r;
  }

  if (state === "idle") {
    const breath = wave(2.1);
    r.scaleX = 1 + breath * 0.022;
    r.scaleY = 1 - breath * 0.024;
    r.scaleZ = 1 + breath * 0.015;
    r.offY = wave(1.45) * 0.03;
    r.roll = wave(1.15) * 0.042;
    r.yawAdd = wave(0.9) * 0.055;
    const bt = cycle(4.8);
    if (bt > 0.92 && bt < 0.98) {
      const bp = Math.sin(((bt - 0.92) / 0.06) * Math.PI);
      r.eyeBlink = mix(1, 0.1, bp);
    }
  } else if (state === "running") {
    r.roll = wave(1.65) * 0.065;
    if (activity === null) {
      const cyc = cycle(3.8);
      if (cyc < 0.72) {
        const b = Math.sin((cyc / 0.72) * Math.PI * 4);
        r.scaleX = 1 + b * 0.06;
        r.scaleY = 1 - b * 0.07;
        r.scaleZ = 1 + b * 0.04;
        r.offY = Math.max(0, -b) * 0.05;
      } else {
        const hp = (cyc - 0.72) / 0.28;
        const jump = Math.sin(hp * Math.PI);
        r.offY = jump * 0.19;
        r.scaleX = 1 - jump * 0.07;
        r.scaleY = 1 + jump * 0.09;
        r.scaleZ = 1 - jump * 0.05;
      }
      r.eyeX = wave(1.7) * 0.045;
      r.eyeY = cosWave(1.1) * 0.015;
      const bt = cycle(4.2);
      if (bt > 0.92 && bt < 0.98) r.eyeBlink = 0.12;
    } else if (activity === "think") {
      const w = wave(2.2);
      r.roll = -0.14 + w * 0.06;
      r.pitchAdd = -0.06;
      r.scaleX = 1 + w * 0.025;
      r.scaleY = 1 - w * 0.025;
      r.eyeX = wave(1.5) * 0.045;
      r.eyeY = 0.045;
      if (quaker) {
        r.wingFlapL = 0.16 + Math.abs(wave(4.5)) * 0.22;
        r.wingFwdL = 0.58;
        r.wingFlapR = -0.14 + w * 0.05;
        r.wingFwdR = -0.05;
      }
    } else if (activity === "read") {
      const scan = wave(2.6);
      r.pitchAdd = 0.08 + wave(5.2) * 0.025;
      r.scaleX = 1.02;
      r.scaleY = 0.98;
      r.eyeX = scan * 0.055;
      r.eyeY = -0.04;
      if (quaker) {
        r.wingFlapL = -0.12;
        r.wingFwdL = 0.88;
        r.wingFlapR = -0.1 + Math.max(0, wave(2.8)) * 0.26;
        r.wingFwdR = 0.88;
      }
    } else if (activity === "edit") {
      const w = wave(7.8);
      r.scaleX = 1 + w * 0.075;
      r.scaleY = 1 - w * 0.085;
      r.scaleZ = 1 + w * 0.04;
      r.offY = Math.max(0, -w) * 0.045;
      r.eyeX = -0.02;
      r.eyeY = -0.035;
      r.eyeBlink = 0.82;
      if (quaker) {
        r.wingFlapL = -0.14;
        r.wingFwdL = 0.82;
        r.wingFlapR = -0.06 + cosWave(11) * 0.13;
        r.wingFwdR = 0.78 + wave(14) * 0.07;
      }
    } else if (activity === "run") {
      const p = cycle(1 / 0.85);
      const j = Math.max(0, Math.sin(p * Math.PI));
      const sq = Math.sin(p * TAU);
      r.offY = (j > 0 ? Math.pow(j, 0.85) : 0) * 0.22;
      r.scaleX = 1 - sq * 0.09;
      r.scaleY = 1 + sq * 0.1;
      r.scaleZ = 1 - sq * 0.06;
      r.eyeBlink = (p < 0.18 || p > 0.82) ? 0.45 : 1;
      if (quaker) {
        const pump = 0.28 + wave(11) * 0.44;
        r.wingFlapL = pump;
        r.wingFlapR = pump;
        r.wingFwdL = 0.14;
        r.wingFwdR = 0.14;
      }
    } else if (activity === "fetch") {
      const sc = wave(2.6);
      r.offX = sc * 0.11;
      r.yawAdd = sc * 0.22;
      r.scaleX = 0.97;
      r.scaleY = 1.04;
      r.eyeX = sc * 0.055;
      r.eyeY = 0.025;
      if (quaker) {
        r.wingFlapL = -0.18;
        r.wingFwdL = -0.1;
        r.wingFlapR = 0.14 + sc * 0.08;
        r.wingFwdR = 0.62;
      }
    } else if (activity === "delegate") {
      const w = wave(4.2);
      r.offY = Math.max(0, w) * 0.09;
      r.scaleX = 1 - w * 0.05;
      r.scaleY = 1 + w * 0.06;
      r.yawAdd = 0.14;
      r.eyeX = 0.045;
      r.eyeY = 0.01;
      if (quaker) {
        r.wingFlapL = -0.22;
        r.wingFwdL = -0.08;
        r.wingFlapR = 0.56 + wave(7) * 0.26;
        r.wingFwdR = -0.1;
      }
    } else if (activity === "text") {
      const talk = Math.abs(wave(5.8));
      r.offY = talk * 0.065;
      r.scaleX = 1 - talk * 0.035;
      r.scaleY = 1 + talk * 0.045;
      r.eyeBlink = 0.78;
      if (quaker) {
        const gL = Math.max(0, wave(5.8));
        const gR = Math.max(0, -wave(5.8));
        r.wingFlapL = 0.05 + gL * 0.42;
        r.wingFlapR = 0.05 + gR * 0.42;
        r.wingFwdL = 0.38 + gL * 0.2;
        r.wingFwdR = 0.38 + gR * 0.2;
      }
    } else if (activity === "compact") {
      const sq = 0.5 + 0.5 * wave(3.8);
      r.scaleX = mix(1.05, 0.84, sq);
      r.scaleY = mix(0.95, 1.12, sq);
      r.scaleZ = mix(1.02, 0.9, sq);
      r.roll = wave(1.9) * 0.16;
      r.eyeBlink = mix(0.9, 0.32, sq);
      if (quaker) {
        const wf = mix(-0.08, 0.26, sq);
        const wd = mix(0.3, 1.1, sq);
        r.wingFlapL = wf;
        r.wingFlapR = wf;
        r.wingFwdL = wd;
        r.wingFwdR = wd;
      }
    } else {
      // background: 느린 호흡과 반쯤 감은 눈
      const bg = wave(2.2);
      r.scaleX = 1 + bg * 0.045;
      r.scaleY = 1 - bg * 0.05;
      r.scaleZ = 1 + bg * 0.02;
      r.eyeBlink = 0.56;
      if (quaker) {
        const bf = -0.16 + bg * 0.06;
        r.wingFlapL = bf;
        r.wingFlapR = bf;
        r.wingFwdL = 0.08;
        r.wingFwdR = 0.08;
      }
    }
  } else if (state === "awaiting") {
    const cyc = cycle(2.2);
    let hop = 0;
    if (cyc < 0.22) hop = Math.sin((cyc / 0.22) * Math.PI);
    else if (cyc > 0.26 && cyc < 0.44) hop = Math.sin(((cyc - 0.26) / 0.18) * Math.PI) * 0.62;
    r.offY = hop * 0.22;
    r.scaleX = 1 - hop * 0.08;
    r.scaleY = 1 + hop * 0.1;
    r.scaleZ = 1 - hop * 0.05;
    r.eyeY = 0.04;
    r.floorGlow = 0.95 - hop * 0.45;
    r.floorScale = 1.05 - hop * 0.3;
  } else if (state === "decision") {
    const sw = wave(2);
    r.roll = sw * 0.19;
    r.yawAdd = sw * 0.12;
    r.eyeX = sw * 0.04;
    r.eyeY = 0.01;
    r.floorGlow = 0.85;
    r.floorShiftX = -sw * 0.12;
  } else if (state === "review") {
    const pr = 0.5 + 0.5 * wave(2.1);
    r.scaleX = mix(1.03, 0.93, pr);
    r.scaleY = mix(0.96, 1.09, pr);
    r.offY = pr * 0.07;
    r.floorGlow = mix(0.65, 1, pr);
    r.floorScale = mix(0.95, 1.22, pr);
  } else if (state === "unseen") {
    const b = wave(2.5);
    r.offY = b * 0.045 + 0.02;
    r.scaleX = 1 - b * 0.025;
    r.scaleY = 1 + b * 0.03;
    r.roll = wave(1.4) * 0.05;
  } else if (state === "done") {
    const b = wave(1.5);
    r.scaleX = 1.07 + b * 0.015;
    r.scaleY = 0.91 - b * 0.015;
    r.scaleZ = 1.04;
    r.offY = -0.05;
  } else if (state === "ended") {
    const sl = wave(1.15);
    r.scaleX = 1.05 + sl * 0.03;
    r.scaleY = 0.92 - sl * 0.03;
    r.scaleZ = 1.03;
    r.offY = -0.06;
    r.pitchAdd = 0.08;
  } else if (state === "error") {
    const cyc = cycle(2.6);
    if (cyc < 0.22) {
      r.offX = Math.sin(cyc * 95) * 0.055 * (1 - cyc / 0.22);
      r.roll = Math.sin(cyc * 70) * 0.07;
    }
    r.scaleX = 1.02;
    r.scaleY = 0.97;
  }

  return r;
}
