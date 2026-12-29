import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const winterHint = {
  ko: "겨울에 눈 덮인 고산에서 겨울 솜을 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather winter cotton on the alpine trail in winter. Stardust can cover missing materials.",
};

export default {
  id: "winter",
  name: { ko: "겨울 과자 마을", en: "Winter Bakery" },
  props: [
    {
      id: "winter-candy", slot: "face", rarity: "rare", model: "candy.glb",
      name: { ko: "사탕 지팡이 안경", en: "Candy Cane Specs" },
      description: { ko: "줄무늬 사탕을 둥글게 말고 호랑가시나무 잎을 달았어요.", en: "Striped candy curls into frames tipped with holly." },
      hint: winterHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-candy"]! },
    },
    {
      id: "winter-cottage", slot: "head", rarity: "epic", model: "cottage.glb",
      name: { ko: "생강 과자 집", en: "Gingerbread Cottage" },
      description: { ko: "하얀 설탕 지붕 아래로 창가에 불이 켜졌어요.", en: "Warm windows glow under a sugar roof." },
      hint: winterHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-cottage"]! },
    },
    {
      id: "winter-mittens", slot: "neck", rarity: "common", model: "mittens.glb",
      name: { ko: "두 짝 벙어리장갑", en: "Mitten Pair" },
      description: { ko: "한 짝도 잃어버리지 않게 끈으로 묶었어요.", en: "A cord keeps these mittens together." },
      hint: winterHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-mittens"]! },
    },
    {
      id: "winter-gift", slot: "back", rarity: "rare", model: "gift.glb",
      name: { ko: "리본 선물 상자", en: "Ribboned Present" },
      description: { ko: "민트빛 상자에 빨간 리본을 둘렀어요.", en: "A scarlet ribbon wraps a mint box." },
      hint: winterHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-gift"]! },
    },
    {
      id: "winter-sugar", slot: "halo", rarity: "epic", model: "sugar.glb",
      name: { ko: "별사탕 궤도", en: "Sugar Star Orbit" },
      description: { ko: "일곱 개 별사탕이 하늘빛 고리에 매달렸어요.", en: "Seven sugar stars hang from a sky-blue hoop." },
      hint: winterHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-sugar"]! },
    },
    {
      id: "winter-paws", slot: "trail", rarity: "common", model: "paws.glb",
      name: { ko: "곰 발바닥 발자취", en: "Polar Paw Prints" },
      description: { ko: "눈 위에 북극곰 발자국이 찍혀요.", en: "Stamp little polar bear tracks in the snow." },
      hint: winterHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-paws"]! },
    },
    {
      id: "winter-penguin", slot: "buddy", rarity: "legendary", model: "penguin.glb",
      name: { ko: "꼬마 펭귄", en: "Little Penguin" },
      description: { ko: "민트 귀마개와 빨간 목도리로 무장했어요.", en: "Mint earmuffs and a red scarf keep it snug." },
      hint: { ko: "겨울 과자 마을 세트를 모으세요.", en: "Complete the Winter Bakery set." },
      unlock: { kind: "complete" },
    },
  ],
} satisfies WorldPropSet;
