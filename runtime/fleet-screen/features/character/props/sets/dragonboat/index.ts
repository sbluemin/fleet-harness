import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const CLEAR = "challenge:wetland-dragonboat";
const PERFECT = `${CLEAR}:perfect`;

export default {
  id: "dragonboat",
  name: { ko: "연꽃 용선", en: "Lotus dragon boat" },
  props: [
    {
      id: "dragonboat-drumstick", slot: "hand", rarity: "epic", model: "drumstick.glb",
      name: { ko: "용선 북채", en: "Dragon drumstick" },
      description: { ko: "둥, 둥! 사령관들의 노를 한 몸처럼 모은 북채예요.", en: "The drumstick that drew every oar into one stroke." },
      hint: { ko: "반딧불 습지에서 용선 경주 1단계를 성공하세요.", en: "Clear tier 1 of the dragon boat race in the Firefly Wetland." },
      unlock: { kind: "record", id: CLEAR, min: 1 },
      effect: { motion: "burst", spark: "note", colors: [0x8d2fd0, 0xffc24a], center: [0.13, 0.43, 0.16], radius: 0.34 },
      palette: [4.7, "teal", "coral"],
    },
    {
      id: "dragonboat-lotus-crown", slot: "head", rarity: "epic", model: "lotus-crown.glb",
      name: { ko: "연꽃관", en: "Lotus crown" },
      description: { ko: "흐트러짐 없는 박자에 습지의 연꽃이 활짝 피었어요.", en: "The marsh lotus bloomed for a flawless rhythm." },
      hint: { ko: "용선 경주 1단계를 완벽하게 성공하세요.", en: "Clear tier 1 of the dragon boat race perfectly." },
      unlock: { kind: "record", id: PERFECT, min: 1 },
      effect: { motion: "drift", spark: "petal", colors: [0xc93fa8, 0xffb8ea], radius: 0.42 },
      palette: [4.8, "sky", "peach"],
    },
    {
      id: "dragonboat-mist-cape", slot: "back", rarity: "legendary", model: "mist-cape.glb", offset: [0, 0.02, -0.15], scale: 1.12,
      name: { ko: "물안개 비늘 망토", en: "Mistscale cape" },
      description: { ko: "소용돌이를 넘은 용의 비늘. 자락마다 물안개가 말려요.", en: "Scales that crossed the whirlpools, with mist curling at the hem." },
      hint: { ko: "용선 경주 2단계를 성공하세요.", en: "Clear tier 2 of the dragon boat race." },
      unlock: { kind: "record", id: CLEAR, min: 2 },
      effect: { motion: "rise", spark: "bubble", colors: [0x0f8fa8, 0xff9d2e], radius: 0.56 },
      palette: [3.1, "violet", "rose"],
    },
    {
      id: "dragonboat-dragon-lantern", slot: "hand", rarity: "legendary", model: "dragon-lantern.glb", scale: 0.86,
      name: { ko: "용머리 등불", en: "Dragonhead lantern" },
      description: { ko: "용이 물고 온 등불. 밤 물길도 이 빛이면 환해요.", en: "A lantern carried in a dragon's jaws to light the night channel." },
      hint: { ko: "용선 경주 2단계를 완벽하게 성공하세요.", en: "Clear tier 2 of the dragon boat race perfectly." },
      unlock: { kind: "record", id: PERFECT, min: 2 },
      effect: { motion: "rise", spark: "flame", colors: [0xe2551a, 0xffc53d], center: [0, 0.34, 0.2], radius: 0.5 },
      palette: [0.4, "teal", "berry"],
    },
    {
      id: "dragonboat-azure-dragon", slot: "buddy", rarity: "mythic", model: "azure-dragon.glb", offset: [0.96, 0.06, -0.1],
      name: { ko: "청룡", en: "Azure dragon" },
      description: { ko: "유령 용선을 따라잡은 밤, 호수의 청룡이 곁을 헤엄치기 시작했어요.", en: "The night you caught the ghost boat, the lake's azure dragon began to swim beside you." },
      hint: { ko: "용선 경주 3단계에서 유령 용선을 따라잡으세요.", en: "Catch the ghost boat in tier 3 of the dragon boat race." },
      unlock: { kind: "record", id: CLEAR, min: 3 },
      effect: {
        motion: "orbit", spark: "drop", colors: [0x1673e6, 0x63e6ff], center: [0.96, 0.06, -0.1], radius: 0.62,
        circle: { period: 9 }, signature: () => import("./azure-wake.js"),
      },
      palette: [3.6, "mint", "violet"],
    },
  ],
} satisfies WorldPropSet;
