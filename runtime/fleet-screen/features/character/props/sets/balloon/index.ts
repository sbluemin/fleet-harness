import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

export default {
  id: "balloon",
  name: { ko: "하늘 농장", en: "Sky Farm" },
  props: [
    {
      id: "balloon-goggles", slot: "face", rarity: "epic", model: "goggles.glb",
      palette: [0.5, "teal", "rose"],
      name: { ko: "구름길 고글", en: "Cloudway Goggles" },
      description: { ko: "하늘빛 렌즈를 작은 해바라기 단추로 고정한 기구 조종사 고글이에요.", en: "Balloonist’s goggles with sky-blue lenses and tiny sunflower rivets." },
      hint: { ko: "해바라기 농장으로 사령관을 데려와 열기구 1단계를 깨 보세요.", en: "Bring a Commodore to the sunflower farm and clear balloon stage 1." },
      unlock: { kind: "record", id: "challenge:sunflower-balloon", min: 1 },
      effect: { motion: "drift", spark: "mote", colors: [0x1f9dff, 0xffd84a] },
    },
    {
      id: "balloon-scarf", slot: "neck", rarity: "epic", model: "scarf.glb",
      palette: [0.5, "sky", "coral"],
      name: { ko: "해바라기 바람 스카프", en: "Sunflower Wind Scarf" },
      description: { ko: "바람이 없는 날에도 초록 술이 한쪽으로 살랑여요.", en: "Its green tassels flutter to one side, even on a still day." },
      hint: { ko: "열기구 1단계에서 별등을 모두 모으고 호흡을 맞춰 금빛 해바라기에 내려앉으세요.", en: "In balloon stage 1, collect every star lantern, keep the rhythm and land on the golden sunflower." },
      unlock: { kind: "record", id: "challenge:sunflower-balloon:perfect", min: 1 },
      effect: { motion: "drift", spark: "petal", colors: [0xf79a00, 0x7fd13a] },
    },
    {
      id: "balloon-buddy", slot: "buddy", rarity: "legendary", model: "buddy.glb",
      palette: [0.4, "berry", "violet"],
      name: { ko: "꼬마 열기구", en: "Little Balloon" },
      description: { ko: "바구니에 웃는 얼굴이 있는 작은 열기구가 곁을 둥실둥실 따라와요.", en: "A tiny balloon with a smiling basket floats along beside you." },
      hint: { ko: "사령관과 열기구를 타고 2단계를 깨 보세요.", en: "Fly the balloon with a Commodore and clear stage 2." },
      unlock: { kind: "record", id: "challenge:sunflower-balloon", min: 2 },
      effect: { motion: "rise", spark: "star", colors: [0xff8a1f, 0xffe48a] },
    },
    {
      id: "balloon-cape", slot: "back", rarity: "legendary", model: "cape.glb",
      palette: [0.3, "blue", "plum"],
      name: { ko: "노을 망토", en: "Sunset Cape" },
      description: { ko: "금빛에서 보랏빛으로 물드는 저녁 하늘에 해와 구름을 수놓았어요.", en: "An evening sky from gold to violet, stitched with suns and clouds." },
      hint: { ko: "열기구 2단계에서 한 번도 부딪히지 않고 별등을 모두 모아 금빛 해바라기에 내려앉으세요.", en: "In balloon stage 2, take no hits, collect every star lantern and land on the golden sunflower." },
      unlock: { kind: "record", id: "challenge:sunflower-balloon:perfect", min: 2 },
      effect: { motion: "stream", spark: "mote", colors: [0xf0445a, 0xffc24a] },
    },
    {
      id: "balloon-sun", slot: "halo", rarity: "mythic", model: "sun.glb",
      palette: [0.5, "sky", "rose"],
      name: { ko: "태양 고리", en: "Sun Crown" },
      description: { ko: "금빛 불꽃이 소용돌이치며 작은 태양을 머리 위로 떠받쳐요.", en: "Golden flames swirl around a small sun above your head." },
      hint: { ko: "사령관과 열기구를 타고 마지막 3단계를 깨 보세요.", en: "Fly the balloon with a Commodore and clear the final stage." },
      unlock: { kind: "record", id: "challenge:sunflower-balloon", min: 3 },
      effect: {
        motion: "orbit", spark: "flame", colors: [0xff7414, 0xffe07a],
        signature: () => import("./sun-corona.js"),
      },
    },
  ],
} satisfies WorldPropSet;
