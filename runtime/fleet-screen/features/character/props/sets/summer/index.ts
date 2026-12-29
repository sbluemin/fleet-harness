import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const summerHint = {
  ko: "여름에 항구에서 수박씨를 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather watermelon seeds at the harbor in summer. Stardust can cover missing materials.",
};

export default {
  id: "summer",
  name: { ko: "여름 과일 가게", en: "Summer Fruit Stand" },
  props: [
    {
      id: "summer-shades", slot: "face", rarity: "rare", model: "shades.glb",
      name: { ko: "수박 선글라스", en: "Melon Shades" },
      description: { ko: "빨간 눈썹 위로 까만 씨가 콕콕 박혔어요.", en: "Tiny black seeds dot the red browline." },
      hint: summerHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-shades"]! },
    },
    {
      id: "summer-lemon", slot: "neck", rarity: "common", model: "lemon.glb",
      name: { ko: "레몬 단면 목걸이", en: "Lemon Slice Necklace" },
      description: { ko: "햇빛에 비치면 과육이 한 쪽씩 보여요.", en: "Hold it to the light to see every wedge." },
      hint: summerHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-lemon"]! },
    },
    {
      id: "summer-pineapple", slot: "back", rarity: "epic", model: "pineapple.glb",
      name: { ko: "파인애플 배낭", en: "Pineapple Pack" },
      description: { ko: "삐죽삐죽 솟은 잎이 지퍼 손잡이예요.", en: "A tuft of spiky leaves doubles as a zipper pull." },
      hint: summerHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-pineapple"]! },
    },
    {
      id: "summer-ice-pop", slot: "hand", rarity: "rare", model: "ice-pop.glb",
      name: { ko: "수박 아이스바", en: "Watermelon Ice Pop" },
      description: { ko: "초록 껍질까지 아삭하게 얼렸어요.", en: "Frozen crisp right down to the green rind." },
      hint: summerHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-ice-pop"]! },
    },
    {
      id: "summer-sun", slot: "halo", rarity: "epic", model: "sun.glb",
      name: { ko: "한낮의 햇살", en: "High Noon" },
      description: { ko: "한낮의 해가 열두 갈래로 빛을 뻗어요.", en: "Twelve rays flare from a double sun ring." },
      hint: summerHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-sun"]! },
    },
    {
      id: "summer-melon", slot: "trail", rarity: "common", model: "melon.glb",
      name: { ko: "수박 조각 발자취", en: "Melon Trail" },
      description: { ko: "한 걸음에 달콤한 수박 한 조각씩 남겨요.", en: "Leave a sweet slice with every step." },
      hint: summerHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-melon"]! },
    },
    {
      id: "summer-seal", slot: "buddy", rarity: "legendary", model: "seal.glb",
      name: { ko: "아기 물개", en: "Baby Seal" },
      description: { ko: "머리 위에 공을 얹고 균형을 잡아요.", en: "It balances a beach ball on its head." },
      hint: { ko: "여름 과일 가게 세트를 모으세요.", en: "Complete the Summer Fruit Stand set." },
      unlock: { kind: "complete" },
    },
  ],
} satisfies WorldPropSet;
