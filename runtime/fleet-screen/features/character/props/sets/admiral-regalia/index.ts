import type { OutfitSet } from "../../contract.js";

export default {
  id: "admiral-regalia",
  name: { ko: "제독 세트", en: "Admiral Regalia" },
  wornEffect: () => import("./salute.js"),
  props: [
    {
      id: "admiral-regalia-sextant", slot: "hand", rarity: "epic", model: "sextant.glb",
      name: { ko: "황동 육분의", en: "Brass Sextant" },
      description: { ko: "별과 수평선 사이를 재면 황동 눈금에 별빛이 맺혀요.", en: "Measure a star above the horizon and its light settles on the brass scale." },
      effect: { motion: "burst", spark: "star", colors: [0xffae24, 0xfff08e], center: [.18, .22, .2], radius: .3 },
      palette: [4, "teal", "berry"],
    },
    {
      id: "admiral-regalia-glass", slot: "face", rarity: "epic", model: "glass.glb",
      name: { ko: "파수의 외알안경", en: "Lookout’s Monocle" },
      description: { ko: "수평선 너머 돛을 찾을 때마다 금사슬 끝이 반짝여요.", en: "A glint runs down the chain whenever a sail comes into view." },
      effect: { motion: "rise", spark: "mote", colors: [0x12dcd4, 0xffdb56], center: [-.43, -.03, -.09], radius: .21 },
      palette: [3.6, "rose", "violet"],
    },
    {
      id: "admiral-regalia-cord", slot: "neck", rarity: "legendary", model: "cord.glb",
      name: { ko: "대양의 예식줄", en: "Ocean Aiguillette" },
      description: { ko: "두 줄로 꼰 금사 끝에 붉은 술을 매달았어요.", en: "Scarlet tassels finish a double braid of golden thread." },
      effect: { motion: "fall", spark: "drop", colors: [0xffa619, 0xfff498], center: [.21, -.075, .04], radius: .3 },
      palette: [4, "violet", "pine"],
    },
    {
      id: "admiral-regalia-coat", slot: "back", rarity: "legendary", model: "coat.glb",
      name: { ko: "해일 대례복", en: "High Tide Dress Coat" },
      description: { ko: "금견장을 두르고 돌아서면 타륜 아래로 파도가 넘실거려요.", en: "Turn around to see golden waves curl beneath the ship’s wheel." },
      effect: { motion: "drift", spark: "bubble", colors: [0x29dcd9, 0xffdf6a], center: [0, .13, -.14], radius: .62 },
      palette: [4.1, "teal", "plum"],
    },
    {
      id: "admiral-regalia-flagship", slot: "buddy", rarity: "mythic", model: "flagship.glb", offset: [-.21, .085, .07],
      name: { ko: "여명 기함", en: "Dawn Flagship" },
      description: { ko: "제독 세트 다섯 가지를 함께 입으면 금빛 해도가 펼쳐지고 예포가 터져요.", en: "Wear all five pieces of Admiral Regalia to unfurl a golden chart and fire a salute." },
      effect: {
        motion: "stream", spark: "star", colors: [0x25cfea, 0xffd24a], center: [-.21, .085, .07], radius: .45,
        signature: () => import("./wake.js"),
      },
      palette: [4, "rose", "pine"],
    },
  ],
} satisfies OutfitSet;
