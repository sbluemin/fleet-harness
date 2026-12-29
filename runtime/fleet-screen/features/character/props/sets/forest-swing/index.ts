import type { OutfitSet } from "../../contract.js";

export default {
  id: "forest-swing",
  name: { ko: "덩굴 그네", en: "Vine Swing" },
  props: [
    {
      id: "forest-swing-vine-necklace", slot: "neck", rarity: "epic", model: "vine-necklace.glb",
      name: { ko: "덩굴꽃 목걸이", en: "Vineflower Necklace" },
      description: { ko: "그네를 탄 덩굴을 세 가닥으로 땋아 보랏빛 꽃망울을 달았어요.", en: "Three strands of swinging vine, braided around a violet bud." },
      effect: { motion: "drift", spark: "petal", colors: [0x8b5cf6, 0xdcc6ff] },
      palette: [2, "teal", "gold"],
    },
    {
      id: "forest-swing-firefly-trail", slot: "trail", rarity: "epic", model: "firefly-trail.glb",
      name: { ko: "반딧불 잎새 발자취", en: "Firefly Leaf Trail" },
      description: { ko: "잎사귀 발자국마다 보랏빛 반딧불이가 모여들어요.", en: "Violet fireflies gather over every leafy footprint." },
      effect: { motion: "rise", spark: "mote", colors: [0x9b6bff, 0xf3e6ff] },
      palette: [4.5, "mint", "gold"],
    },
    {
      id: "forest-swing-elder-antlers", slot: "head", rarity: "legendary", model: "elder-antlers.glb",
      name: { ko: "고목 사슴뿔 관", en: "Elderwood Antlers" },
      description: { ko: "이끼 낀 고목 가지 끝마다 호박빛 수액이 맺혔어요.", en: "Amber sap glows at the tip of every mossy old branch." },
      effect: { motion: "rise", spark: "leaf", colors: [0xf08a24, 0xffd27a] },
      palette: [0.5, "sky", "rose"],
    },
    {
      id: "forest-swing-spirit-lantern", slot: "hand", rarity: "legendary", model: "spirit-lantern.glb",
      name: { ko: "숲 정령 등불", en: "Forest Spirit Lantern" },
      description: { ko: "뿌리로 엮은 등불 안에서 꼬마 정령이 빼꼼 내다봐요.", en: "A little spirit peeks out from a lantern woven of roots." },
      effect: { motion: "orbit", spark: "mote", colors: [0xf59b2e, 0xffe2a0] },
      palette: [0.5, "mint", "lilac"],
    },
    {
      id: "forest-swing-world-tree-ring", slot: "halo", rarity: "mythic", model: "world-tree-ring.glb",
      name: { ko: "세계수의 고리", en: "World Tree Ring" },
      description: { ko: "금빛 뿌리가 둥글게 얽힌 자리에 작은 세계수가 자라요.", en: "A tiny world tree grows where golden roots entwine." },
      effect: { motion: "fall", spark: "leaf", colors: [0x18b48e, 0xffd45e], signature: () => import("./world-tree-bloom.js") },
      palette: [0.6, "lilac", "sky"],
    },
  ],
} satisfies OutfitSet;
