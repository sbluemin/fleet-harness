import type { OutfitSet } from "../../contract.js";

export default {
  id: "festival",
  name: { ko: "다섯 계절의 축제", en: "Five festivals" },
  props: [
    {
      id: "festival-lantern", model: "lantern.glb", slot: "buddy", rarity: "epic",
      name: { ko: "소원 풍등", en: "Wish lantern" },
      description: { ko: "잊지 않으려고 소원을 품고 졸졸 따라와요.", en: "A tiny light follows you to keep your wish safe." },
      palette: [5.6, "berry", "blue"], effect: { motion: "rise", spark: "mote", colors: [0xff4934, 0xffca45] },
    },
    {
      id: "festival-blossoms", model: "blossoms.glb", slot: "head", rarity: "epic",
      name: { ko: "꽃비 화관", en: "Blossom crown" },
      description: { ko: "흩날리던 꽃잎을 한 송이씩 엮었어요.", en: "Fallen petals bloom again in your crown." },
      palette: [5.4, "lilac", "sky"], effect: { motion: "fall", spark: "petal", colors: [0xff78a2, 0xffd8ee] },
    },
    {
      id: "festival-sparkler", model: "sparkler.glb", slot: "hand", rarity: "epic",
      name: { ko: "여름밤 불꽃봉", en: "Summer sparkler" },
      description: { ko: "작은 별 끝에서 여름이 톡톡 터져요.", en: "A little star crackles with summer light." },
      palette: [3.8, "rose", "mint"], effect: { motion: "burst", spark: "star", colors: [0x58c5fe, 0xff7a33] },
    },
    {
      id: "festival-moon", model: "moon.glb", slot: "neck", rarity: "epic",
      name: { ko: "한가위 달 목걸이", en: "Harvest moon pendant" },
      description: { ko: "반달 송편을 품은 보름달이에요.", en: "A full moon cradles a crescent rice cake." },
      palette: [2.7, "sky", "grape"], effect: { motion: "drift", spark: "mote", colors: [0xffba2a, 0xffef99] },
    },
    {
      id: "festival-parcel", model: "parcel.glb", slot: "back", rarity: "epic",
      name: { ko: "몰래 온 선물 가방", en: "Secret gift pack" },
      description: { ko: "딸랑이는 방울 대신 폭신한 리본을 달았어요.", en: "A soft bow keeps this gift quiet on its way down the chimney." },
      palette: [5.7, "sky", "plum"], effect: { motion: "fall", spark: "star", colors: [0x21bd89, 0xff5146] },
    },
  ],
} satisfies OutfitSet;
