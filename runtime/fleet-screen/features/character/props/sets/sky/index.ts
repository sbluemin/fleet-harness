import type { OutfitSet } from "../../contract.js";

export default {
  id: "sky",
  name: { ko: "밤하늘과 날씨", en: "Night Sky & Weather" },
  props: [
    {
      id: "sky-cloud-pack", slot: "back", rarity: "common", model: "cloud-pack.glb",
      name: { ko: "소나기 구름 배낭", en: "Raincloud Pack" },
      description: { ko: "번개 모양 잠금쇠 아래로 빗방울 두 알이 달랑여요.", en: "Two raindrops hang beneath a lightning-bolt clasp." },
    },
    {
      id: "sky-rainbow-scarf", slot: "neck", rarity: "common", model: "rainbow-scarf.glb",
      name: { ko: "무지개 목도리", en: "Rainbow Scarf" },
      description: { ko: "무지개 끝에서 한 줄씩 떠 온 다섯 빛깔 목도리예요.", en: "Five bands of color knitted from the end of a rainbow." },
    },
    {
      id: "sky-snow-pendant", slot: "neck", rarity: "common", model: "snow-pendant.glb",
      name: { ko: "첫눈 목걸이", en: "First Snow Pendant" },
      description: { ko: "체온에도 녹지 않는 첫눈 한 송이를 꿰었어요.", en: "A single snowflake that stays frozen against your heart." },
    },
    {
      id: "sky-moon-pin", slot: "head", rarity: "common", model: "moon-pin.glb",
      name: { ko: "초승달 머리핀", en: "Crescent Pin" },
      description: { ko: "초승달이 금빛 별과 분홍 별을 나란히 품었어요.", en: "A crescent cradles a golden star and a pink one." },
    },
    {
      id: "sky-star-specs", slot: "face", rarity: "rare", model: "star-specs.glb",
      name: { ko: "별 안경", en: "Star Specs" },
      description: { ko: "두 눈에 작은 별자리가 생기는 금빛 안경이에요.", en: "Golden frames turn your eyes into twin stars." },
      scale: 0.94,
    },
    {
      id: "sky-petal-fan", slot: "hand", rarity: "rare", model: "petal-fan.glb",
      name: { ko: "벚꽃 부채", en: "Cherry Blossom Fan" },
      description: { ko: "활짝 펼치면 부챗살마다 벚꽃 한 잎이 피어요.", en: "A cherry blossom petal opens along each rib." },
      scale: 0.9,
    },
    {
      id: "sky-star-lamp", slot: "hand", rarity: "rare", model: "star-lamp.glb",
      name: { ko: "별빛 랜턴", en: "Starlight Lantern" },
      description: { ko: "밤길에 앞장서는 작은 별 하나를 담았어요.", en: "A single star lights the path home at night." },
      scale: 0.85,
    },
    {
      id: "sky-telescope", slot: "hand", rarity: "rare", model: "telescope.glb",
      name: { ko: "길잡이 망원경", en: "Navigator’s Telescope" },
      description: { ko: "푸른 렌즈에 낮에도 보이는 별 하나가 맺혀요.", en: "A daytime star glints in the blue lens." },
    },
    {
      id: "sky-wizard-hat", slot: "head", rarity: "epic", model: "wizard-hat.glb",
      name: { ko: "밤하늘 고깔", en: "Midnight Wizard Hat" },
      description: { ko: "고개를 숙이면 고깔 끝의 별도 인사해요.", en: "When you bow, the star on the tip bows with you." },
    },
    {
      id: "sky-aurora-wings", slot: "back", rarity: "epic", model: "aurora-wings.glb",
      name: { ko: "오로라 날개", en: "Aurora Wings" },
      description: { ko: "오로라 두 줄기를 나비 날개처럼 접었어요.", en: "Twin ribbons of northern light folded into butterfly wings." },
    },
    {
      id: "sky-diadem", slot: "head", rarity: "legendary", model: "diadem.glb",
      name: { ko: "사계절 별자리 관", en: "Four Skies Diadem" },
      description: { ko: "네 계절에 그린 별자리를 금실로 이었어요.", en: "Gold thread joins the constellations of four seasons." },
    },
    {
      id: "sky-comet", slot: "buddy", rarity: "legendary", model: "comet.glb",
      name: { ko: "꼬마 유성", en: "Little Comet" },
      description: { ko: "세 빛깔 꼬리를 끌며 곁을 지키는 유성이에요.", en: "A smiling companion with a three-color tail." },
    },
    {
      id: "sky-galaxy", slot: "halo", rarity: "legendary", model: "galaxy.glb",
      name: { ko: "은하수 후광", en: "Milky Way Halo" },
      description: { ko: "두 별길이 만나고 작은 행성이 그 곁을 돌아요.", en: "Two star paths cross beside a tiny ringed planet." },
    },
  ],
} satisfies OutfitSet;
