import type { ActivityLocalizedText } from "../activity-contract.js";
import type { SurfFailReason } from "./surf-ride.js";
import { SURF_STAGES, type SurfTier } from "./surf-course.js";

type Text = ActivityLocalizedText;

export const SURF_COPY = {
  title: { ko: "외항 파도타기", en: "Outer Harbor Surf" },
  prompt: { ko: "서핑보드 타기", en: "Ride a surfboard" },
  controls: {
    ko: "A·D 방향 · W·S 속도 · Space 점프 · 공중에서 A·D 회전, Space 누르기 보드 잡기",
    en: "A·D steer · W·S speed · Space jump · in the air, A·D spin and hold Space to grab",
  },
  gates: { ko: "부표", en: "Gates" },
  tricks: { ko: "묘기", en: "Tricks" },
  time: { ko: "기록", en: "Time" },
} satisfies Record<string, Text>;

export function surfGoal(tier: SurfTier): Text {
  const { need, gates, tunnel } = SURF_STAGES[tier];
  const total = gates.length;
  return {
    ko: `${tunnel ? "폭풍 속 파도 터널을 빠져나와 " : ""}부표 ${total}곳 중 ${need.gates}곳 통과${need.tricks ? `, 묘기 ${need.tricks}점` : ""}`,
    en: `${tunnel ? "Escape the storm tunnel, pass" : "Pass"} ${need.gates} of ${total} gates${need.tricks ? ` and score ${need.tricks} trick points` : ""}`,
  };
}

export function surfPerfectGoal(tier: SurfTier): Text {
  const { perfectTricks } = SURF_STAGES[tier];
  return {
    ko: `넘어지지 않고 모든 부표 통과${perfectTricks ? `, 묘기 ${perfectTricks}점` : ""}`,
    en: `Every gate without a fall${perfectTricks ? ` and ${perfectTricks} trick points` : ""}`,
  };
}

const FAIL: Readonly<Record<SurfFailReason, Text>> = {
  hearts: { ko: "세 번 넘어졌어요. 통이 보이면 미리 방향을 틀어 보세요.", en: "Three falls. Turn early when a barrel drifts in." },
  gates: { ko: "부표를 더 지나야 해요. 다음 부표에 선 빛기둥을 따라가세요.", en: "You need more gates. Follow the light on the next pair." },
  tricks: { ko: "묘기 점수가 모자라요. 물마루에서 뛰면 더 높이 솟아요.", en: "You need more trick points. Jumping at the crest sends you higher." },
  tunnel: { ko: "파도 터널을 빠져나오지 못했어요.", en: "The tunnel closed before you got out." },
};
export const surfFailHint = (reason: SurfFailReason): Text => FAIL[reason];

export const SURF_CALLS = {
  go: { ko: "출발!", en: "Go!" },
  crash: { ko: "풍덩!", en: "Splash!" },
  miss: { ko: "부표를 놓쳤어요", en: "Missed the gate" },
  leap: { ko: "통 넘기", en: "Barrel jump" },
  grab: { ko: "보드 잡기", en: "Grab" },
  sketchy: { ko: "아슬아슬", en: "Sketchy" },
  tunnelIn: { ko: "터널이 무너져요. 달려요!", en: "It's collapsing. Go!" },
  tunnelOut: { ko: "터널 탈출!", en: "Out of the tunnel!" },
} satisfies Record<string, Text>;

export function surfTrick(turns: number, grab: boolean): Text {
  const ko = [turns > 0 ? `${turns}바퀴` : "", grab ? SURF_CALLS.grab.ko : ""].filter(Boolean).join(" + ");
  const en = [turns > 0 ? `${turns * 360}°` : "", grab ? SURF_CALLS.grab.en : ""].filter(Boolean).join(" + ");
  return { ko, en };
}
