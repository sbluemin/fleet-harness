import type { OutfitSet } from "../../contract.js";

export default {
  id: "summer",
  name: { ko: "여름 과일 가게", en: "Summer Fruit Stand" },
  props: [
    {
      id: "summer-shades", slot: "face", rarity: "rare", model: "shades.glb",
      name: { ko: "수박 선글라스", en: "Melon Shades" },
      description: { ko: "빨간 눈썹 위로 까만 씨가 콕콕 박혔어요.", en: "Tiny black seeds dot the red browline." },
    },
    {
      id: "summer-lemon", slot: "neck", rarity: "common", model: "lemon.glb",
      name: { ko: "레몬 단면 목걸이", en: "Lemon Slice Necklace" },
      description: { ko: "햇빛에 비치면 과육이 한 쪽씩 보여요.", en: "Hold it to the light to see every wedge." },
    },
    {
      id: "summer-pineapple", slot: "back", rarity: "epic", model: "pineapple.glb",
      name: { ko: "파인애플 배낭", en: "Pineapple Pack" },
      description: { ko: "삐죽삐죽 솟은 잎이 지퍼 손잡이예요.", en: "A tuft of spiky leaves doubles as a zipper pull." },
    },
    {
      id: "summer-ice-pop", slot: "hand", rarity: "rare", model: "ice-pop.glb",
      name: { ko: "수박 아이스바", en: "Watermelon Ice Pop" },
      description: { ko: "초록 껍질까지 아삭하게 얼렸어요.", en: "Frozen crisp right down to the green rind." },
    },
    {
      id: "summer-sun", slot: "halo", rarity: "epic", model: "sun.glb",
      name: { ko: "한낮의 햇살", en: "High Noon" },
      description: { ko: "한낮의 해가 열두 갈래로 빛을 뻗어요.", en: "Twelve rays flare from a double sun ring." },
    },
    {
      id: "summer-melon", slot: "trail", rarity: "common", model: "melon.glb",
      name: { ko: "수박 조각 발자취", en: "Melon Trail" },
      description: { ko: "한 걸음에 달콤한 수박 한 조각씩 남겨요.", en: "Leave a sweet slice with every step." },
    },
    {
      id: "summer-seal", slot: "buddy", rarity: "legendary", model: "seal.glb",
      name: { ko: "아기 물개", en: "Baby Seal" },
      description: { ko: "머리 위에 공을 얹고 균형을 잡아요.", en: "It balances a beach ball on its head." },
    },
  ],
} satisfies OutfitSet;
