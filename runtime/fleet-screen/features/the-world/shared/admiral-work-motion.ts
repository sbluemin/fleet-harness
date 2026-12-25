/**
 * 제독이 일하는 동안의 몸짓. 콘솔 아바타(`admiral-3d-glsl.ts`)와 더 월드·컴패니언 리그(`mongle-actor-rig.ts`)가 함께 쓴다.
 *
 * - 짧은 동작 하나와 숨 고르기를 한 칸으로 묶어 잇는다. 칸의 처음과 끝은 늘 같은 기본 자세다.
 * - 한 바퀴마다 순서를 섞고 같은 동작은 잇따라 나오지 않는다.
 * - 이 기기의 시각만으로 정해지는 순수 함수다. 창이 달라도 콘솔과 컴패니언이 같은 순간에 같은 동작을 한다.
 * - 일의 종류는 어떤 동작을 고를지만 바꾼다. 칸이 바뀔 때만 새 종류를 따라 하던 동작이 끊기지 않는다.
 * - 바탕화면에서는 키가 35px 안팎이다. 눈이나 팔만이 아니라 몸 전체의 기울기와 자리로 동작을 구별한다.
 * - 팔을 더 들면 별의 어깨가 메워져 네모로 보인다. `wingFlap`은 1.3 안쪽에서 쓴다.
 * - 집중한 눈과 작업 후광은 그대로 둔다. 만세(완료)와 놀란 눈(확인 필요)은 쓰지 않는다.
 */

export type AdmiralWorkKind = "think" | "read" | "edit" | "delegate";
export type AdmiralWorkLevel = "calm" | "lively";

type WorkBeat = "survey" | "command" | "ponder" | "march" | "jot" | "read" | "stretch";

export interface AdmiralWorkPose {
  offX: number;
  offY: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  roll: number;
  yawAdd: number;
  pitchAdd: number;
  eyeX: number;
  eyeY: number;
  wingFlapL: number;
  wingFlapR: number;
  hatBounce: number;
  fightPose: number;
  legStride: number;
  auraBoost: number;
  /** 표정 코드. 두 리그가 같은 번호를 쓴다(2=감은 눈, 4=집중). */
  exprMode: number;
}

/** 두 렌더러의 망토는 후광 세기로 펄럭이는 빠르기를 정하므로 일하는 동안 후광을 고정한다. */
export const ADMIRAL_WORK_AURA = 0.56;

const BEATS: Readonly<Record<AdmiralWorkKind | "default", readonly WorkBeat[]>> = {
  default: ["survey", "command", "ponder", "march", "jot", "stretch"],
  think: ["ponder", "survey", "march"],
  read: ["read", "survey", "jot"],
  edit: ["jot", "ponder", "stretch"],
  delegate: ["command", "survey", "march"],
};

const PACE: Readonly<Record<AdmiralWorkLevel, { readonly beatSec: number; readonly restSec: number; readonly amount: number }>> = {
  calm: { beatSec: 3.2, restSec: 0.8, amount: 0.9 },
  lively: { beatSec: 2.7, restSec: 0.3, amount: 1.1 },
};

const TAU = Math.PI * 2;

function ramp(from: number, to: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** `from`에서 올라 `to`에서 내려오는 봉우리. 양 끝은 0이다. */
function bump(from: number, to: number, x: number): number {
  return x <= from || x >= to ? 0 : Math.sin(((x - from) / (to - from)) * Math.PI);
}

export function createAdmiralWorkPose(): AdmiralWorkPose {
  return {
    offX: 0, offY: 0, scaleX: 1, scaleY: 1, scaleZ: 1, roll: 0, yawAdd: 0, pitchAdd: 0, eyeX: 0, eyeY: 0,
    wingFlapL: 0, wingFlapR: 0, hatBounce: 0, fightPose: 0, legStride: 0, auraBoost: ADMIRAL_WORK_AURA, exprMode: 4,
  };
}

/** 0..1 사이의 고른 값. 같은 씨앗은 늘 같은 값이다. */
function noise(seed: number): number {
  let t = Math.imul((seed ^ 0x9e3779b9) >>> 0, 0x85ebca6b);
  t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35);
  return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
}

function shuffled(beats: readonly WorkBeat[], cycle: number): WorkBeat[] {
  const order = [...beats];
  for (let at = order.length - 1; at > 0; at -= 1) {
    const other = Math.floor(noise(cycle * 16 + at) * (at + 1));
    [order[at], order[other]] = [order[other]!, order[at]!];
  }
  return order;
}

/** 한 바퀴의 순서를 섞는다. 앞 바퀴의 끝과 같은 동작으로 시작하지 않는다. */
function pickBeat(kind: AdmiralWorkKind | null, slot: number): WorkBeat {
  const beats = BEATS[kind ?? "default"];
  const cycle = Math.floor(slot / beats.length);
  const at = slot - cycle * beats.length;
  const order = shuffled(beats, cycle);
  if (at < 2 && shuffled(beats, cycle - 1).at(-1) === order[0]) return order[1 - at]!;
  return order[at]!;
}

/** 지금 쓰는 도구나 단계의 이름을 일의 종류로 옮긴다. 모르면 null이고 여러 동작을 고루 한다. */
export function resolveAdmiralWorkKind(step: string | null | undefined): AdmiralWorkKind | null {
  if (!step) return null;
  const low = step.toLowerCase();
  if (/think|plan|reason/.test(low)) return "think";
  if (/read|search|fetch|inspect/.test(low)) return "read";
  if (/edit|write|code|tool/.test(low)) return "edit";
  if (/delegate|dispatch|commodore|steer/.test(low)) return "delegate";
  return null;
}

/** 일하는 몸짓의 시계(초). 창마다 다른 `performance.now()`를 쓰면 콘솔과 컴패니언의 동작이 어긋난다. */
export function admiralWorkTime(): number {
  return Date.now() / 1000;
}

/** 이 시각의 칸 번호. 일의 종류는 이 값이 바뀔 때만 새로 고른다. */
export function admiralWorkSlot(timeSec: number, level: AdmiralWorkLevel): number {
  const { beatSec, restSec } = PACE[level];
  return Math.floor(timeSec / (beatSec + restSec));
}

export function sampleAdmiralWorkPose(
  out: AdmiralWorkPose,
  kind: AdmiralWorkKind | null,
  timeSec: number,
  level: AdmiralWorkLevel,
): AdmiralWorkPose {
  const { beatSec, restSec, amount } = PACE[level];
  const breath = Math.sin(timeSec * 2.1);
  out.offX = 0;
  out.offY = 0.012 + 0.012 * breath;
  out.scaleX = 1 - breath * 0.014;
  out.scaleY = 1 + breath * 0.018;
  out.scaleZ = 1 - breath * 0.010;
  out.roll = Math.sin(timeSec * 1.05) * 0.025;
  out.yawAdd = 0;
  out.pitchAdd = 0.03;
  out.eyeX = 0;
  out.eyeY = -0.01;
  out.wingFlapL = 0.16 + breath * 0.10;
  out.wingFlapR = 0.16 - breath * 0.10;
  out.hatBounce = 0;
  out.fightPose = 0;
  out.legStride = 0;
  out.auraBoost = ADMIRAL_WORK_AURA;
  out.exprMode = 4;

  const slot = admiralWorkSlot(timeSec, level);
  const u = (timeSec - slot * (beatSec + restSec)) / beatSec;
  const side = noise(slot + 7) < 0.5 ? 1 : -1;
  if (u >= 1) {
    // 다음 동작에 앞서 곁눈으로 한 번 살핀다.
    const glance = bump(0, 1, ((u - 1) * beatSec) / restSec) * amount;
    out.yawAdd += side * glance * 0.14;
    out.eyeX += side * glance * 0.050;
    out.hatBounce += glance * 0.022;
    return out;
  }
  const hold = ramp(0, 0.14, u) * (1 - ramp(0.86, 1, u)) * amount;

  switch (pickBeat(kind, slot)) {
    case "survey": {
      // 한쪽으로 몸을 돌려 살피고 반대쪽을 살핀다. 고개를 돌릴 때마다 모자가 따라 흔들린다.
      const look = (ramp(0.02, 0.20, u) - 2 * ramp(0.42, 0.60, u) + ramp(0.84, 1, u)) * side * amount;
      out.yawAdd += look * 0.56;
      out.eyeX += look * 0.060;
      out.roll += look * 0.08;
      out.offX += look * 0.10;
      out.pitchAdd += hold * 0.04;
      out.wingFlapL += Math.max(0, -look) * 0.85;
      out.wingFlapR += Math.max(0, look) * 0.85;
      out.hatBounce += (bump(0.04, 0.26, u) + bump(0.44, 0.68, u)) * 0.040 * amount;
      break;
    }
    case "command": {
      // 좌우를 번갈아 가리키며 세 번 지시한다. 가리킬 때마다 그쪽으로 통통 뛴다.
      const call = [bump(0.08, 0.36, u), bump(0.36, 0.64, u), bump(0.64, 0.92, u)] as const;
      const point = (call[0] - call[1] + call[2]) * side * amount;
      const pop = (call[0] + call[1] + call[2]) * amount;
      out.yawAdd += point * 0.40;
      out.eyeX += point * 0.045;
      out.offX += point * 0.11;
      out.roll += point * 0.13;
      out.offY += pop * 0.13;
      out.scaleY += pop * 0.05;
      out.scaleX -= pop * 0.035;
      out.wingFlapL += point < 0 ? -point * 1.1 : -point * 1.2;
      out.wingFlapR += point > 0 ? point * 1.1 : point * 1.2;
      out.hatBounce += pop * 0.050;
      break;
    }
    case "ponder": {
      // 고개를 크게 갸웃하고 위를 보며 생각하다가 떠올랐다는 듯 폴짝 뛴다.
      const muse = ramp(0, 0.14, u) * (1 - ramp(0.64, 0.74, u)) * amount;
      const idea = bump(0.68, 0.95, u) * amount;
      out.roll -= side * muse * (0.25 + Math.sin(u * TAU * 1.6) * 0.045);
      out.yawAdd += side * muse * 0.12;
      out.pitchAdd -= muse * 0.09;
      out.eyeX += side * muse * 0.040;
      out.eyeY += muse * 0.060;
      out.fightPose -= muse * 0.26;
      out.offY += idea * 0.17;
      out.scaleY += idea * 0.08;
      out.scaleX -= idea * 0.050;
      out.scaleZ -= idea * 0.040;
      out.wingFlapL += idea * 0.9;
      out.wingFlapR += idea * 0.9;
      out.hatBounce += bump(0.72, 1, u) * 0.095 * amount;
      break;
    }
    case "march": {
      // 뒤뚱뒤뚱 발을 구르며 한쪽으로 갔다가 돌아온다.
      const step = Math.sin(u * TAU * 4);
      const stride = Math.sin(u * TAU) * side * amount;
      const heading = Math.cos(u * TAU) * side * hold;
      out.legStride = step * hold;
      out.offX += stride * 0.19;
      out.yawAdd += heading * 0.46;
      out.offY += Math.abs(step) * hold * 0.085;
      out.roll += step * hold * 0.17;
      out.wingFlapL += step * hold * 1.1;
      out.wingFlapR -= step * hold * 1.1;
      out.hatBounce += Math.abs(Math.sin(u * TAU * 4 - 0.5)) * hold * 0.040;
      break;
    }
    case "jot": {
      // 옆으로 몸을 숙여 한 줄씩 적는다. 적는 동안 몸이 줄을 따라가고, 줄이 끝나면 휙 돌아와 모자가 들썩인다.
      const line = (u * 3) % 1;
      const across = (ramp(0, 0.74, line) - ramp(0.78, 1, line)) * 2 - 1;
      const tap = Math.sin(u * beatSec * TAU * 2.6) * bump(0, 0.76, line) * hold;
      out.roll -= side * hold * 0.20;
      out.yawAdd += side * hold * 0.30;
      out.pitchAdd += hold * 0.16;
      out.offX += across * side * hold * 0.105;
      out.offY -= hold * 0.040;
      out.scaleY -= hold * 0.085 + Math.abs(tap) * 0.025;
      out.scaleX += hold * 0.050;
      out.eyeX += across * side * hold * 0.045;
      out.eyeY -= hold * 0.045;
      out.wingFlapL += side < 0 ? hold * 0.2 + tap * 1.0 : -hold * 0.8;
      out.wingFlapR += side > 0 ? hold * 0.2 + tap * 1.0 : -hold * 0.8;
      out.hatBounce += bump(0.76, 1, line) * hold * 0.050;
      break;
    }
    case "read": {
      // 고개를 좌우로 천천히 옮기며 읽고 끝에 크게 끄덕인다.
      const scan = Math.sin(u * TAU * 1.5) * side * hold;
      const nod = bump(0.74, 0.96, u) * amount;
      out.pitchAdd += hold * 0.10 + nod * 0.20;
      out.yawAdd += scan * 0.30;
      out.roll += scan * 0.06;
      out.eyeX += scan * 0.060;
      out.eyeY -= hold * 0.035;
      out.fightPose -= hold * 0.26;
      out.offY -= hold * 0.025 + nod * 0.030;
      out.hatBounce += nod * 0.050;
      break;
    }
    case "stretch": {
      // 웅크렸다가 쭉 기지개를 켜고, 들썩인 모자를 털어 제자리에 앉힌다.
      const crouch = bump(0.02, 0.24, u) * amount;
      const reach = ramp(0.16, 0.34, u) * (1 - ramp(0.54, 0.66, u)) * amount;
      const shake = Math.sin((u - 0.66) * TAU * 6) * bump(0.66, 0.94, u) * amount;
      out.offY += reach * 0.070 - crouch * 0.050;
      out.scaleY += reach * 0.140 - crouch * 0.120;
      out.scaleX += crouch * 0.090 - reach * 0.070;
      out.scaleZ += crouch * 0.065 - reach * 0.050;
      out.wingFlapL += reach * 0.70 - crouch * 0.6;
      out.wingFlapR += reach * 0.70 - crouch * 0.6;
      out.fightPose += reach * 0.30;
      out.pitchAdd -= reach * 0.10;
      out.roll += shake * 0.12;
      out.hatBounce += bump(0.56, 0.78, u) * 0.110 * amount;
      if (reach > 0.4) out.exprMode = 2;
      break;
    }
  }
  return out;
}
