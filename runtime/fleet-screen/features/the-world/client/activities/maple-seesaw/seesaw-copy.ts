import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import type { ActivityLocalizedText, WorldChallengeDefinition } from "../activity-contract.js";
import type { Grade, SeesawTierSpec } from "./seesaw-sim.js";
import { SEESAW_TIERS } from "./seesaw-sim.js";

export const SEESAW_COPY = {
  title: { ko: "단풍 널뛰기", en: "Maple Seesaw" },
  prompt: { ko: "사령관과 널뛰기", en: "Seesaw with your Commodore" },
  revoked: {
    ko: "사령관이 일하러 돌아가서 널뛰기를 멈췄어요.",
    en: "Your Commodore was called to duty, so the seesaw stopped.",
  },
  leave: { ko: "널에서 내리기", en: "Step off the board" },
  controls: {
    ko: "누구든 널에 닿는 순간 Space · 공중에서 W 묘기, A와 D 좌우",
    en: "Space when either of you lands · In the air, W for a trick, A and D to steer",
  },
  lanterns: { ko: "등불", en: "Lanterns" },
  tricks: { ko: "묘기", en: "Tricks" },
  flow: { ko: "최고 호흡", en: "Best flow" },
  height: { ko: "최고 높이", en: "Top height" },
} satisfies Record<string, ActivityLocalizedText>;

const goal = (tier: WorldChallengeTier): ActivityLocalizedText => {
  const { lanternGoal: lanterns, trickGoal: tricks, flights } = SEESAW_TIERS[tier];
  return tricks
    ? {
        ko: `${flights}번 솟는 동안 등불 ${lanterns}개를 잡고 묘기를 ${tricks}번 성공`,
        en: `Catch ${lanterns} lanterns and land ${tricks} tricks in ${flights} jumps`,
      }
    : { ko: `${flights}번 솟는 동안 등불 ${lanterns}개 잡기`, en: `Catch ${lanterns} lanterns in ${flights} jumps` };
};

export const SEESAW_TIER_SPECS: WorldChallengeDefinition["tiers"] = [
  {
    goal: goal(1),
    perfect: { ko: "엇박 없이 등불 8개 모두", en: "All 8 lanterns without missing a beat" },
  },
  {
    goal: goal(2),
    perfect: { ko: "엇박 없이 등불 10개와 묘기 10번", en: "All 10 lanterns and 10 tricks without missing a beat" },
  },
  { goal: goal(3), atmosphere: { time: "night" } },
];

/** 등불 수는 틀이 따로 세므로 묘기만 함께 적는다. */
export function runGoal(spec: SeesawTierSpec, tricks: number): ActivityLocalizedText {
  const done = Math.min(tricks, spec.trickGoal);
  return {
    ko: `등불 ${spec.lanternGoal}개 · 묘기 ${done}/${spec.trickGoal}`,
    en: `${spec.lanternGoal} lanterns · Tricks ${done}/${spec.trickGoal}`,
  };
}

export const GRADE_TEXT: Record<Grade, ActivityLocalizedText> = {
  perfect: { ko: "얼쑤!", en: "Perfect!" },
  good: { ko: "좋아!", en: "Good!" },
  miss: { ko: "엇박!", en: "Off beat!" },
};

const PARTNER_LINES: Record<"start" | "perfect" | "miss" | "win" | "lose", readonly ActivityLocalizedText[]> = {
  start: [
    { ko: "제독님, 저만 믿고 구르세요!", en: "Admiral, jump and trust me!" },
    { ko: "준비됐어요. 하나, 둘!", en: "Ready when you are. One, two!" },
  ],
  perfect: [
    { ko: "얼쑤! 더 높이요!", en: "That's it! Higher!" },
    { ko: "우리 호흡 최고예요!", en: "We're perfectly in step!" },
    { ko: "구름에 닿겠어요!", en: "I can almost touch the clouds!" },
  ],
  miss: [
    { ko: "앗, 박자가 엇갈렸어요!", en: "Oops, we missed the beat!" },
    { ko: "괜찮아요, 다시 맞춰요!", en: "It's fine, let's find it again!" },
  ],
  win: [{ ko: "해냈어요, 제독님!", en: "We did it, Admiral!" }],
  lose: [{ ko: "한 번만 더 해요. 감 잡았어요!", en: "One more try. I've got the feel now!" }],
};

export function partnerLine(kind: keyof typeof PARTNER_LINES, index: number, locale: string | undefined): string {
  const lines = PARTNER_LINES[kind];
  const line = lines[index % lines.length]!;
  return locale === "en" ? line.en : line.ko;
}
