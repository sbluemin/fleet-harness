import type { MongleActivity, MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";

/**
 * 몽글의 몸짓을 정해진 시간에 한 바퀴 돌게 만든다. 여러 박자가 겹친 움직임은 그대로 두면 되풀이되지 않아 시트로 옮길 수 없다.
 * 박자마다 바퀴 안에 정수 번 들어가도록 조금씩 맞춘다. 아래 길이는 그 차이가 가장 작은 값이다. 쉬는 동작은 눈 깜빡임
 * 4.8 → 4.9초, 좌우 보기 -5%이고, 나머지도 눈에 띄는 박자는 대부분 10% 안쪽이다.
 */
const STATE_LOOP_SEC: Readonly<Record<MongleState, number>> = {
  idle: 14.7,
  running: 7.75,
  awaiting: 4.45,
  decision: 6.2,
  review: 6.0,
  unseen: 9.6,
  done: 4.1,
  ended: 5.2,
  error: 7.8,
  fresh: 14.7,
};
const ACTIVITY_LOOP_SEC: Readonly<Record<MongleActivity, number>> = {
  think: 9.0,
  read: 4.65,
  edit: 6.4,
  run: 4.65,
  fetch: 4.7,
  delegate: 4.65,
  text: 4.45,
  compact: 6.55,
  background: 8.5,
};

/** 셰이더 시간(`uTempo`로 나눈 뒤)으로 한 바퀴의 길이(초). */
export function mongleLoopSec(state: MongleState, activity: MongleActivity | null): number {
  return state === "running" && activity ? ACTIVITY_LOOP_SEC[activity] : STATE_LOOP_SEC[state];
}

const LOOP_GLSL = `
uniform float uLoop;
uniform float uPrevLoop;
uniform float uLoopMix;
float gLoop;
float loopRate(float w, float len) { return len <= 0.0 ? w : max(1.0, floor(w * len / 6.28318531 + 0.5)) * 6.28318531 / len; }
float lw(float w) { return loopRate(w, gLoop); }
float swayBoth(float t, float w) { return mix(sin(t * loopRate(w, uPrevLoop)), sin(t * loopRate(w, uLoop)), uLoopMix); }
`;

/** 길이가 0이면 원래 박자 그대로다. 원래 셰이더의 `sin(t * w)`·`fract(t / p)` 꼴 박자를 바퀴에 맞춘 박자로 바꾼다. 형상과 색은 건드리지 않는다. */
export function withLoopedRhythm(source: string): string {
  return source
    .replace("uniform float uTime;", `uniform float uTime;${LOOP_GLSL}`)
    .replace(/void main\(\) \{/, "void main() {\n  gLoop = uLoop;")
    // 상태와 함께 바뀌지 않는 안테나·산타 모자·도리 스카프의 흔들림은 두 바퀴를 섞어 잇는다.
    .replace(/sin\(t \* (3\.0)\) \* 0\.04;/, "swayBoth(t, $1) * 0.04;")
    .replace(/sin\(t \* (2\.4)\) \* 0\.016;/, "swayBoth(t, $1) * 0.016;")
    .replace(/sin\(t \* (2\.5)\) \* 0\.026;/, "swayBoth(t, $1) * 0.026;")
    .replace(/\b(sin|cos)\(t \* (\d+\.\d+)\)/g, "$1(t * lw($2))")
    .replace("sin(t * wSpd)", "sin(t * lw(wSpd))")
    .replace(/fract\(t \/ (\d+\.\d+)\)/g, "fract(t * lw(6.28318531 / $1) / 6.28318531)")
    .replace(/fract\(t \* (\d+\.\d+)\)/g, "fract(t * lw(6.28318531 * $1) / 6.28318531)")
    .replace(/: t \* (\d+\.\d+)\)/g, ": t * lw($1))")
    // 바뀌는 동안 이전 상태의 자세와 소품은 이전 바퀴로 그린다.
    .replace("MongleAnimRig prev = computeAnimRigFor(", "gLoop = uPrevLoop;\n  MongleAnimRig prev = computeAnimRigFor(")
    .replace(/res = (mapActivityProps|mapStateBadge)\((res, [^;]*, sc)\);/g, "gLoop = (k == 0) ? uLoop : uPrevLoop;\n      res = $1($2);\n      gLoop = uLoop;");
}
