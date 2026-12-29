import { challengePerfectRecordId, challengeRecordId } from "../../../../the-world/shared/world-challenge.js";
import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const cleared = challengeRecordId("canyon-glide");
const perfect = challengePerfectRecordId("canyon-glide");

export default {
  id: "canyon-glide",
  name: { ko: "협곡의 바람", en: "Canyon Winds" },
  props: [
    {
      id: "canyon-glide-goggles", slot: "face", rarity: "epic", model: "goggles.glb", palette: [4.4, "teal", "rose"],
      name: { ko: "바람깃 고글", en: "Windfeather Goggles" },
      description: { ko: "보랏빛 렌즈 옆으로 바람깃이 살랑여요.", en: "Wind feathers flutter beside violet lenses." },
      hint: { ko: "협곡 활공 1단계에 성공하세요.", en: "Clear stage 1 of the canyon glide." },
      unlock: { kind: "record", id: cleared },
      effect: { motion: "drift", spark: "feather", colors: [0x7a35e0, 0xe6d0ff] },
    },
    {
      id: "canyon-glide-kite-trail", slot: "trail", rarity: "epic", model: "kite-trail.glb", palette: [0.2, "sky", "violet"],
      name: { ko: "연 꼬리 발자취", en: "Kite-Tail Steps" },
      description: { ko: "걸음마다 작은 연이 꼬리를 말며 내려앉아요.", en: "A tiny kite curls its tail with every step." },
      hint: { ko: "협곡 활공 1단계를 완벽하게 성공하세요.", en: "Clear stage 1 of the canyon glide perfectly." },
      unlock: { kind: "record", id: perfect },
      effect: { motion: "rise", spark: "petal", colors: [0x8f2fd6, 0xffb8ec] },
    },
    {
      id: "canyon-glide-storm-cape", slot: "back", rarity: "legendary", model: "storm-cape.glb", palette: [3.8, "berry", "pine"],
      name: { ko: "폭풍 날개 망토", en: "Stormwing Cape" },
      description: { ko: "자락마다 폭풍의 깃이 금빛으로 갈라져요.", en: "Its hem splits into golden storm feathers." },
      hint: { ko: "협곡 활공 2단계에 성공하세요.", en: "Clear stage 2 of the canyon glide." },
      unlock: { kind: "record", id: cleared, min: 2 },
      effect: { motion: "stream", spark: "feather", colors: [0xee6a00, 0xffe08a] },
    },
    {
      id: "canyon-glide-vortex-compass", slot: "hand", rarity: "legendary", model: "vortex-compass.glb", palette: [0.4, "sky", "rose"],
      name: { ko: "소용돌이 나침반", en: "Vortex Compass" },
      description: { ko: "바늘 대신 작은 회오리가 바람길을 가리켜요.", en: "A tiny whirlwind points the way instead of a needle." },
      hint: { ko: "협곡 활공 2단계를 완벽하게 성공하세요.", en: "Clear stage 2 of the canyon glide perfectly." },
      unlock: { kind: "record", id: perfect, min: 2 },
      effect: { motion: "orbit", spark: "star", colors: [0xe58200, 0xfff0b0] },
    },
    {
      id: "canyon-glide-thunderbird", slot: "buddy", rarity: "mythic", model: "thunderbird.glb", palette: [4, "plum", "teal"],
      name: { ko: "천둥새", en: "Thunderbird" },
      description: { ko: "폭풍을 넘은 이의 곁에서만 날개를 펴요. 깃 끝에서 번개가 튀어요.", en: "It spreads its wings only for those who outfly the storm. Lightning leaps from its feathers." },
      hint: { ko: "협곡 활공 3단계에 성공하세요.", en: "Clear stage 3 of the canyon glide." },
      unlock: { kind: "record", id: cleared, min: 3 },
      effect: { motion: "burst", spark: "bolt", colors: [0x2a5cff, 0xffe45c], signature: () => import("./thunder.js") },
    },
  ],
} as const satisfies WorldPropSet;
