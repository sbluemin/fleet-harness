import type { ActivityLocalizedText, WorldChallengeTierSpec } from "../activity-contract.js";

const t = (ko: string, en: string): ActivityLocalizedText => ({ ko, en });

export const COPY = {
  title: t("열기구 비행", "Balloon flight"),
  prompt: t("열기구 타기", "Board the balloon"),
  busy: t("함께 온 사령관이 지금은 바빠요. 일이 끝나면 다시 와 주세요.", "Your Commodore is busy right now. Come back when they are free."),
  controls: t(
    "고리가 금빛 원에 겹칠 때 Space로 신호 · WASD 방향 · Shift 내려가기",
    "Space as the ring meets the gold circle · WASD to steer · Shift to descend",
  ),
  called: t("사령관에게 일이 생겨 이륙장으로 돌아왔어요.", "Your Commodore was called to duty, so the flight ended safely."),
} as const;

export const GOALS = {
  collect: t("별등을 찾아 바람 타기", "Ride the wind to the lanterns"),
  land: t("과녁에 내려앉기", "Land on the target"),
  lantern: t("별등", "Lanterns"),
  rhythm: t("맞춘 호흡", "In rhythm"),
  time: t("시간", "Time"),
} as const;

export const TIERS: readonly [WorldChallengeTierSpec, WorldChallengeTierSpec, WorldChallengeTierSpec] = [
  {
    goal: t("별등 5개 중 4개를 모아 이륙장 과녁에 착륙", "Collect 4 of 5 star lanterns and land on the launch target"),
    perfect: t("별등을 모두 모으고 신호를 열에 일곱 번 넘게 맞춰 금빛 해바라기에 착륙", "Collect every lantern, match 7 in 10 calls and land on the golden sunflower"),
  },
  {
    goal: t("새 떼와 비구름을 피해 별등 7개 중 6개를 모아 수레 과녁에 착륙", "Dodge birds and rain, collect 6 of 7 and land on the wagon"),
    perfect: t("부딪히지 않고 별등을 모두 모아, 신호를 열에 일곱 번 넘게 맞춰 금빛 해바라기에 착륙", "Take no hits, collect every lantern, match 7 in 10 calls and land on the golden sunflower"),
    atmosphere: { time: "sunset" },
  },
  {
    goal: t("바뀌는 바람과 유성 사이로 별등 8개 중 7개를 모아 움직이는 수레에 착륙", "Ride shifting winds through meteors, collect 7 of 8 and land on the moving wagon"),
    atmosphere: { time: "night", weather: "clear" },
  },
];

export const FAILURES = {
  missed: t("과녁을 벗어났어요. 높은 곳에서 바람을 먼저 읽고 내려가 보세요.", "You missed the target. Read the wind before you descend."),
  fuel: t("연료가 떨어졌어요. 고리에 맞춰 신호하면 훨씬 덜 써요.", "Out of fuel. Matching the ring burns far less."),
  time: t("해가 기울었어요. 별등 쪽으로 부는 바람을 골라 타 보세요.", "Out of time. Ride the wind that blows toward the lantern."),
  struck: t("유성에 세 번 부딪혔어요. 붉은 빛기둥이 보이면 비켜나세요.", "Three meteors hit you. Move away from the red beams."),
} as const;

const layers2 = [t("아래쪽", "low"), t("위쪽", "high")];
const layers3 = [t("낮은", "low"), t("가운데", "middle"), t("높은", "high")];

/** 사령관이 하늘에서 건네는 말. */
export const LINES = {
  takeoff: t("제가 불을 맡을게요. 고리가 겹칠 때 신호해 주세요!", "I have the burner. Call when the rings meet!"),
  ride: (layer: number, count: number) => {
    const name = (count === 2 ? layers2 : layers3)[layer]!;
    return t(`별등이 보여요! ${name.ko} 바람이 그쪽으로 불어요.`, `I see a lantern! The ${name.en} wind blows that way.`);
  },
  stay: t("저기 별등이에요! 이 바람을 그대로 타요.", "There's the lantern! Stay on this wind."),
  higher: t("별등이 조금 더 위에 있어요!", "The lantern is a little higher!"),
  lower: t("별등이 조금 더 아래예요. 줄을 당겨요!", "It's a little lower. Pull the vent rope!"),
  good: t("호흡이 딱 맞아요!", "Perfectly in step!"),
  early: t("앗, 조금 빨랐어요!", "Oh, a touch early!"),
  late: t("앗, 조금 늦었어요!", "Oh, a touch late!"),
  skipped: t("하나 지나쳤어요. 다음 별등으로 가요!", "We passed one. On to the next!"),
  flock: t("새 떼가 와요! 높이를 바꿔요!", "Birds! Change height!"),
  rain: t("비에 젖어서 무거워요. 구름 밑을 벗어나요!", "The rain weighs us down. Get out from under it!"),
  soon: t("곧 바람이 바뀔 것 같아요!", "The wind is about to turn!"),
  shifted: t("바람이 바뀌었어요!", "The wind has turned!"),
  meteor: t("유성이에요! 붉은 빛에서 비켜요!", "Meteor! Get out of the red light!"),
  hit: t("으앗! 꽉 잡으세요!", "Whoa! Hold on!"),
  fuel: t("연료가 얼마 없어요. 박자를 꼭 맞춰요!", "Fuel is low. Keep to the beat!"),
  target: t("과녁이 열렸어요! 바람을 보고 내려가요.", "The target is open! Watch the wind and descend."),
  miss: t("과녁을 벗어났어요. 다시 떠올라요!", "We missed. Up again!"),
  landed: t("해냈어요! 멋진 착륙이에요!", "We did it! What a landing!"),
  failed: t("아쉬워요. 한 번 더 타 볼까요?", "So close. Shall we go again?"),
  duty: t("임무가 생겼어요. 먼저 다녀올게요!", "Duty calls. I'll be right back!"),
} as const;
