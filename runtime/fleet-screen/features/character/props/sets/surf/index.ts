import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const cleared = "challenge:harbor-surf";
const perfect = "challenge:harbor-surf:perfect";

export default {
  id: "surf",
  name: { ko: "외항 파도타기", en: "Outer Harbor Surf" },
  props: [
    {
      id: "surf-coral", slot: "neck", rarity: "epic", model: "coral.glb",
      palette: [5.4, "mint", "gold"],
      name: { ko: "산호 가지 목걸이", en: "Coral Branch Necklace" },
      description: { ko: "분홍 산호 가지를 진주와 함께 보랏빛 끈에 꿰었어요.", en: "Pink coral and pearls strung on a violet cord." },
      hint: { ko: "부두 끝 서핑 오두막에서 외항 파도타기 1단계를 깨요.", en: "Clear tier 1 of Outer Harbor Surf at the end of the pier." },
      scale: 0.9, offset: [0, 0.045, 0],
      unlock: { kind: "record", id: cleared, min: 1 },
      effect: { motion: "rise", spark: "bubble", colors: [0x8a3cff, 0xff7fc4] },
    },
    {
      id: "surf-spray", slot: "trail", rarity: "epic", model: "spray.glb",
      palette: [4.4, "rose", "gold"],
      name: { ko: "물보라 발자취", en: "Sea Spray Steps" },
      description: { ko: "발을 디딜 때마다 보랏빛 물보라가 왕관처럼 튀어요.", en: "Every step throws up a crown of violet spray." },
      hint: { ko: "외항 파도타기 1단계에서 넘어지지 않고 모든 부표를 지나요.", en: "Pass every gate without a fall in tier 1 of Outer Harbor Surf." },
      unlock: { kind: "record", id: perfect, min: 1 },
      effect: { motion: "burst", spark: "drop", colors: [0x6b45f0, 0x8fdcff] },
    },
    {
      id: "surf-crown", slot: "head", rarity: "legendary", model: "crown.glb",
      palette: [3.5, "violet", "rose"],
      name: { ko: "파도 왕관", en: "Crown of Waves" },
      description: { ko: "말려 오르는 파도 여덟 자락을 금테에 세우고 주황 보석을 박았어요.", en: "Curling waves rise from a gold band set with orange gems." },
      hint: { ko: "외항 파도타기 2단계를 깨요.", en: "Clear tier 2 of Outer Harbor Surf." },
      unlock: { kind: "record", id: cleared, min: 2 },
      effect: { motion: "orbit", spark: "drop", colors: [0xf07a00, 0x4fd8f0] },
    },
    {
      id: "surf-jelly-lamp", slot: "hand", rarity: "legendary", model: "jelly-lamp.glb",
      palette: [3, "violet", "rose"],
      name: { ko: "심해 해파리 등불", en: "Deep-Sea Jelly Lantern" },
      description: { ko: "깊은 바다의 해파리가 금빛 고리에 매달려 노을색으로 빛나요.", en: "A deep-sea jelly glows like sunset from a golden hook." },
      hint: { ko: "외항 파도타기 2단계에서 넘어지지 않고 모든 부표를 지나며 묘기 1600점을 채워요.", en: "In tier 2, pass every gate without a fall and score 1600 trick points." },
      scale: 0.9, offset: [0.03, 0.02, 0.04],
      unlock: { kind: "record", id: perfect, min: 2 },
      effect: { motion: "drift", spark: "mote", colors: [0xf08200, 0x3fdccb] },
    },
    {
      id: "surf-sea-dragon", slot: "halo", rarity: "mythic", model: "sea-dragon.glb",
      palette: [3.05, "violet", "rose"],
      name: { ko: "바다용 후광", en: "Sea Dragon Halo" },
      description: { ko: "폭풍을 넘은 사람만 따르는 물줄기 용이 온몸을 감고 돌아요.", en: "A dragon of living water that follows only those who outride the storm." },
      hint: { ko: "외항 파도타기 3단계에서 폭풍 속 파도 터널을 빠져나와요.", en: "Escape the storm tunnel in tier 3 of Outer Harbor Surf." },
      unlock: { kind: "record", id: cleared, min: 3 },
      // 몸을 감는 모양이라 가장 낮은 점이 아니라 위쪽 고리가 머리에 얹힌다.
      rest: -0.1,
      effect: {
        motion: "orbit", spark: "drop", colors: [0x0a9ccb, 0x7ff4ff], center: [0, 0.2, 0], radius: 0.62,
        signature: () => import("./sea-dragon-stream.js"),
      },
    },
  ],
} satisfies WorldPropSet;
