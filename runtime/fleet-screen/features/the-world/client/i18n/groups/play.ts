/** 바퀴, 비행·관전·낚시 막대, 도전과 놀이, 드나드는 화면의 문구. 키는 `theWorld.play2.`로 시작한다. */
export const playEn = {
  "theWorld.play2.flight": "Starlight flight",
  "theWorld.play2.roll": "Roll",
  "theWorld.play2.newFish": "First time, {rarity}",
  "theWorld.play2.fishAgain": "Fish again",
  "theWorld.play2.fishBook": "See in the book",
  "theWorld.play2.standUp": "Get up",
} as const;

export const playKo: Record<keyof typeof playEn, string> = {
  "theWorld.play2.flight": "별빛 비행",
  "theWorld.play2.roll": "한 바퀴",
  "theWorld.play2.newFish": "새로 만났어요, {rarity}",
  "theWorld.play2.fishAgain": "더 낚기",
  "theWorld.play2.fishBook": "도감에서 보기",
  "theWorld.play2.standUp": "일어나기",
};
