import type { ActivityLocalizedText, WorldChallengeProgress, WorldChallengeResult } from "../activity-contract.js";
import type { GlideCourse } from "./glide-courses.js";
import { ringCharge, type GlideFailure, type GlideOutcome, type GlideState } from "./glide-sim.js";

const text = (ko: string, en: string): ActivityLocalizedText => ({ ko, en });
const PERFECT = text("고리를 모두 지나 과녁 한가운데에 내려앉기", "Fly through every ring and land in the center");
const RINGS = text("고리", "Rings");

export const GLIDE_COPY = {
  name: text("협곡 활공", "Canyon Glide"),
  prompt: text("협곡 활공", "Canyon glide"),
  controls: text("W로 내려가며 빨라지고 S로 솟아올라요. A · D로 돌고 Space로 속도를 줄여요.", "Dive with W, climb with S, turn with A and D, slow down with Space."),
  riding: text("활공 중 · 그만둘 땐 E · Esc", "Gliding · E · Esc to stop"),
  goals: [
    { goal: text("고리 4개를 지나 넓은 과녁에 내려앉기", "Fly through 4 rings and land on the wide target"), perfect: PERFECT },
    { goal: text("흔들리는 고리 6개를 지나 폭포 앞 뗏목에 내려앉기", "Fly through 6 drifting rings and land on the raft by the falls"), perfect: PERFECT },
    { goal: text("번개를 피해 고리 7개를 지나 바위 꼭대기에 내려앉기", "Dodge the lightning, fly through 7 rings and land on the clifftop") },
  ],
} as const;

const FAILURES: Record<GlideFailure, ActivityLocalizedText> = {
  water: text("물에 풍덩", "Into the water"),
  rock: text("바위에 쿵", "Hit the rocks"),
  offTarget: text("과녁을 벗어남", "Off the target"),
  rings: text("고리가 모자람", "Too few rings"),
  strayed: text("협곡을 벗어남", "Left the canyon"),
};

const ACCURACY = text("과녁까지", "Off center");

export function resultOf(course: GlideCourse, o: GlideOutcome): WorldChallengeResult {
  const time = { label: text("시간", "Time"), value: `${o.seconds.toFixed(1)}s` };
  const rings = { label: RINGS, value: `${o.rings} / ${o.success ? o.total : course.need}` };
  return {
    success: o.success,
    perfect: o.perfect,
    stats: o.miss === null ? [rings, time] : [rings, { label: ACCURACY, value: `${o.miss.toFixed(1)}m` }, time],
  };
}

/** 상황에 맞는 조작이나 결과 하나만 알려 준다. */
function tip(course: GlideCourse, s: GlideState): ActivityLocalizedText | undefined {
  const { outcome: o } = s;
  if (o) return o.failure ? FAILURES[o.failure] : text("사뿐히 착지!", "Smooth landing!");
  if (s.time < 4) return text("W 내려가기 · S 솟아오르기 · A/D 방향 · Space 감속", "W dive · S climb · A/D turn · Space slow down");
  const next = course.rings[s.next];
  if (!next) {
    return s.passed < course.need ? text("고리가 모자라요. 그래도 내려앉아 봐요!", "Not enough rings, but try the landing!")
      : text("이제 과녁으로! Space로 속도를 줄여요", "Now the target! Slow down with Space");
  }
  if (next.spark && ringCharge(next, s.time) > 0 && Math.hypot(next.x - s.x, next.z - s.z) < 34) {
    return text("번개가 멎으면 지나가요! Space로 기다려요", "Wait for the lightning to stop. Slow down with Space");
  }
  if (s.lift > 1.2) return text("상승 기류! S로 더 높이", "Updraft! Climb with S");
  if (s.speed < 8.4) return text("너무 느려요! W로 속도를 내요", "Too slow! Speed up with W");
  return undefined;
}

export function progressOf(course: GlideCourse, s: GlideState): WorldChallengeProgress {
  const whole = s.passed + s.rings.filter((r) => r === "ahead").length === course.rings.length;
  return {
    goal: tip(course, s),
    elapsed: s.time,
    count: { value: s.passed, max: course.need, label: RINGS },
    lives: course.bumps > 0 ? { left: s.bumps + 1, max: course.bumps + 1 } : undefined,
    perfect: course.id === 3 ? undefined : s.outcome ? (s.outcome.perfect ? "done" : false) : whole,
  };
}
