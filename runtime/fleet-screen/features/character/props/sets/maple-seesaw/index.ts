import type { OutfitSet } from "../../contract.js";

export default {
  id: "maple-seesaw",
  name: { ko: "단풍 널뛰기", en: "Maple Seesaw" },
  props: [
    {
      id: "maple-seesaw-pin", slot: "head", rarity: "epic", model: "maple-pin.glb",
      name: { ko: "단풍 등불 머리핀", en: "Maple Lantern Pin" },
      description: { ko: "금빛 잎맥 끝에 첫 등불을 작게 매달았어요.", en: "Your first lantern hangs from a gold-veined maple leaf." },
      palette: [0.25, "violet", "teal"],
      effect: { motion: "fall", spark: "leaf", colors: [0xdf3d16, 0xffc23d] },
    },
    {
      id: "maple-seesaw-steps", slot: "trail", rarity: "epic", model: "leaf-steps.glb",
      name: { ko: "낙엽 발자취", en: "Fallen Leaf Steps" },
      description: { ko: "널을 구르던 박자대로 단풍잎이 내려앉아요.", en: "Maple leaves settle in the rhythm of your jumps." },
      palette: [0.25, "gold", "plum"],
      effect: { motion: "rise", spark: "leaf", colors: [0xd4351a, 0xffb02e] },
    },
    {
      id: "maple-seesaw-fan", slot: "hand", rarity: "legendary", model: "maple-fan.glb",
      name: { ko: "단풍바람 부채", en: "Maple Gale Fan" },
      description: { ko: "한 번 부치면 가을바람이 단풍잎 아홉 장을 데려와요.", en: "One wave calls an autumn gale and nine maple leaves." },
      scale: 0.92,
      palette: [0.3, "teal", "berry"],
      effect: { motion: "stream", spark: "leaf", colors: [0xe8480c, 0xffcf4a] },
    },
    {
      id: "maple-seesaw-foxfire", slot: "buddy", rarity: "legendary", model: "foxfire.glb",
      name: { ko: "꼬마 여우불", en: "Little Foxfire" },
      description: { ko: "밤마다 등불을 띄우던 여우불이 제독을 따라왔어요.", en: "The foxfire that floats the lanterns has followed you home." },
      palette: [0.3, "sky", "lilac"],
      effect: { motion: "orbit", spark: "flame", colors: [0xf0500a, 0xffd257] },
    },
    {
      id: "maple-seesaw-nine-tails", slot: "back", rarity: "mythic", model: "nine-tails.glb",
      name: { ko: "구미호의 아홉 꼬리", en: "Nine Tails of the Fox" },
      description: { ko: "구름 위 여우길을 끝까지 오른 이에게만 아홉 꼬리가 일렁여요.", en: "Nine tails of living flame for those who climb the fox road above the clouds." },
      palette: [0.25, "violet", "sea"],
      effect: {
        motion: "rise", spark: "flame", colors: [0xe8330f, 0xffdc7a], center: [0, 0.2, -0.16], radius: 0.6,
        signature: () => import("./nine-tails-flame.js"),
      },
    },
  ],
} satisfies OutfitSet;
