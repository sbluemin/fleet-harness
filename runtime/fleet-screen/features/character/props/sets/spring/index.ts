import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const springHint = {
  ko: "봄에 유적의 숲에서 튤립 구근을 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather tulip bulbs on the forest path in spring. Stardust can cover missing materials.",
};

export default {
  id: "spring",
  name: { ko: "봄 정원", en: "Spring Garden" },
  props: [
    {
      id: "spring-lily", slot: "hand", rarity: "common", model: "lily.glb",
      name: { ko: "은방울꽃 한 줄기", en: "Lily of the Valley" },
      description: { ko: "작은 종 세 개를 분홍 리본으로 묶었어요.", en: "A pink ribbon gathers three tiny bells." },
      hint: springHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-lily"]! },
    },
    {
      id: "spring-butterfly", slot: "face", rarity: "rare", model: "butterfly.glb",
      name: { ko: "나비 가면", en: "Butterfly Mask" },
      description: { ko: "눈꼬리에 분홍 날개가 활짝 피었어요.", en: "Rose wings frame your eyes." },
      hint: springHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-butterfly"]! },
    },
    {
      id: "spring-tulip", slot: "head", rarity: "rare", model: "tulip.glb",
      name: { ko: "튤립 봉오리 모자", en: "Tulip Bonnet" },
      description: { ko: "겹겹이 포갠 꽃잎 사이로 새잎이 났어요.", en: "A sprig peeks out between layers of petals." },
      hint: springHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-tulip"]! },
    },
    {
      id: "spring-peas", slot: "neck", rarity: "common", model: "peas.glb",
      name: { ko: "완두콩 브로치", en: "Pea Pod Brooch" },
      description: { ko: "초록 꼬투리에 세 알이 나란히 앉았어요.", en: "Three peas sit snugly in a green pod." },
      hint: springHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-peas"]! },
    },
    {
      id: "spring-watering-can", slot: "back", rarity: "rare", model: "watering-can.glb",
      name: { ko: "정원 물뿌리개", en: "Garden Watering Can" },
      description: { ko: "흰 꽃이 새겨진 물뿌리개를 등에 메요.", en: "Carry a watering can with a white blossom on its side." },
      hint: springHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-watering-can"]! },
    },
    {
      id: "spring-waltz", slot: "halo", rarity: "epic", model: "waltz.glb",
      name: { ko: "나비의 왈츠", en: "Butterfly Waltz" },
      description: { ko: "나비 네 마리가 민트색 넝쿨에 내려앉았어요.", en: "Four butterflies rest on a mint vine." },
      hint: springHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-waltz"]! },
    },
    {
      id: "spring-bee", slot: "buddy", rarity: "legendary", model: "bee.glb",
      name: { ko: "꿀벌", en: "Honeybee" },
      description: { ko: "꽃가루를 두 발에 묻힌 채 따라와요.", en: "It follows you home on pollen-dusted feet." },
      hint: { ko: "봄 정원 세트를 모으세요.", en: "Complete the Spring Garden set." },
      unlock: { kind: "complete" },
    },
  ],
} satisfies WorldPropSet;
