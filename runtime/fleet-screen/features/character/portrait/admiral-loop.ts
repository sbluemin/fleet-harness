import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { computeAdmiralRig, createEmptyAdmiralRig, type AdmiralAnimRig, type ComputeAdmiralRigInput } from "../motion/admiral-portrait-motion.js";
import { ADMIRAL_CAPE_VALUES } from "../look/surface-values.js";

/**
 * 제독의 몸짓을 정해진 시간에 한 바퀴 돌게 만든다. 박자는 그대로 두고 바퀴 끝에서만 다음 바퀴의 자세로 이어 붙인다.
 * 일하는 몸짓(`admiral-work-motion.ts`)은 시각에 따라 순서가 바뀌므로 바퀴가 없다.
 */
interface StateLoop {
  /** 뛰는 박자가 정수 번 들어가는 길이. */
  readonly sec: number;
  readonly joinSec: number;
}

const LOOPS: Readonly<Record<Exclude<AdmiralStarState, "working">, StateLoop>> = {
  idle: { sec: 11.424, joinSec: 0.8 },
  complete: { sec: 7.4, joinSec: 0.4 },
  attention: { sec: 3.8, joinSec: 0.4 },
};
/** 바퀴가 없는 동안 망토와 빛의 박자를 맞출 길이. */
const FREE_LOOP_SEC = LOOPS.idle.sec;

export function admiralLoopSec(state: AdmiralStarState): number {
  return state === "working" ? FREE_LOOP_SEC : LOOPS[state].sec;
}

/** `computeAdmiralRig`와 같지만 쉬는·끝난·부르는 몸짓은 바퀴 안에서 되풀이된다. 바뀌는 동안 이전 몸짓은 이전 바퀴를 따른다. */
export function computeLoopedAdmiralRig(input: ComputeAdmiralRigInput): AdmiralAnimRig {
  if (input.frozen) return computeAdmiralRig(createEmptyAdmiralRig(), input);
  const current = sampleLoop(input, input.state);
  if (input.prevState === input.state || input.transBlend >= 1) return current;
  const previous = sampleLoop({ ...input, trick: "none" }, input.prevState);
  const mode = input.transBlend >= 0.5 ? current.exprMode : previous.exprMode;
  return { ...mixRig(previous, current, smooth(input.transBlend)), exprMode: mode };
}

function sampleLoop(input: ComputeAdmiralRigInput, state: AdmiralStarState): AdmiralAnimRig {
  const at = (timeSec: number): AdmiralAnimRig =>
    computeAdmiralRig(createEmptyAdmiralRig(), { ...input, state, prevState: state, transBlend: 1, timeSec });
  if (state === "working") return at(input.timeSec);
  const { sec, joinSec } = LOOPS[state];
  const time = ((input.timeSec % sec) + sec) % sec;
  const rig = at(time);
  if (time <= sec - joinSec) return rig;
  return { ...mixRig(rig, at(time - sec), smooth((time - sec + joinSec) / joinSec)), exprMode: rig.exprMode };
}

function smooth(value: number): number {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
}

function mixRig(from: AdmiralAnimRig, to: AdmiralAnimRig, k: number): AdmiralAnimRig {
  const out = { ...from };
  for (const name of Object.keys(out) as (keyof AdmiralAnimRig)[]) out[name] = from[name] + (to[name] - from[name]) * k;
  return out;
}

/** 망토와 빛의 박자도 바퀴에 정수 번 들어가게 한다. `uLoop`가 0이면 원래 박자 그대로다. 형상과 색은 그대로다. */
export function withLoopedAdmiralRhythm(source: string): string {
  const { rate, ratePerSpeed } = ADMIRAL_CAPE_VALUES.portrait;
  return source
    .replace(
      "uniform float uTime;",
      `uniform float uTime;
uniform float uLoop;
float lw(float w) { return uLoop <= 0.0 ? w : max(1.0, floor(w * uLoop / 6.28318531 + 0.5)) * 6.28318531 / uLoop; }`,
    )
    // 펄럭이는 빠르기가 순간순간 바뀌면 바퀴가 닫히지 않는다. 상태가 정한 빠르기로 고정한다.
    .replace(`sin(t * (${rate} + spd * ${ratePerSpeed})`, `sin(t * (uLoop <= 0.0 ? ${rate} + spd * ${ratePerSpeed} : lw(${rate} + (uState == 1 ? 1.8 : (uState == 2 ? 2.4 : (uState == 3 ? 2.1 : 0.6))) * ${ratePerSpeed}))`)
    .replace(/uTime \* (\d+\.\d+)/g, "uTime * lw($1)");
}
