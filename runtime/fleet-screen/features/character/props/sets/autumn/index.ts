import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { WorldPropSet } from "../../../../the-world/client/props/contract.js";

const autumnHint = {
  ko: "가을에 해바라기 농장에서 황금 이삭을 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather golden wheat at the sunflower farm in autumn. Stardust can cover missing materials.",
};

export default {
  id: "autumn",
  name: { ko: "가을 달맞이", en: "Harvest Moon" },
  props: [
    {
      id: "autumn-kite", slot: "back", rarity: "epic", model: "kite.glb",
      name: { ko: "보름달 연", en: "Full Moon Kite" },
      description: { ko: "쪽빛 연 위로 금빛 달이 떴어요.", en: "A golden moon rises over indigo silk." },
      hint: autumnHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-kite"]! },
    },
    {
      id: "autumn-ginkgo", slot: "trail", rarity: "rare", model: "ginkgo.glb",
      name: { ko: "은행잎 발자취", en: "Ginkgo Trail" },
      description: { ko: "걸음마다 노란 부채가 두 장씩 펼쳐져요.", en: "Twin golden fans open underfoot." },
      hint: autumnHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-ginkgo"]! },
    },
    {
      id: "autumn-persimmon", slot: "head", rarity: "common", model: "persimmon.glb",
      name: { ko: "꼭지 달린 홍시", en: "Ripe Persimmon" },
      description: { ko: "말랑한 홍시 위에 초록 꼭지가 남았어요.", en: "A soft persimmon with its green cap still on." },
      hint: autumnHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-persimmon"]! },
    },
    {
      id: "autumn-owl", slot: "face", rarity: "rare", model: "owl.glb",
      name: { ko: "부엉이 가면", en: "Owl Mask" },
      description: { ko: "짙은 눈썹 아래 금빛 테가 두 겹이에요.", en: "Bold brows arch over two rings of amber." },
      hint: autumnHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-owl"]! },
    },
    {
      id: "autumn-songpyeon", slot: "hand", rarity: "common", model: "songpyeon.glb",
      name: { ko: "삼색 송편 꼬치", en: "Songpyeon Trio" },
      description: { ko: "쑥빛, 흰빛, 분홍빛 송편을 한입씩 꿰었어요.", en: "Three little rice cakes in mugwort green, white and pink." },
      hint: autumnHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-songpyeon"]! },
    },
    {
      id: "autumn-wheat", slot: "halo", rarity: "epic", model: "wheat.glb",
      name: { ko: "이삭 달무리", en: "Wheat Halo" },
      description: { ko: "달무리를 따라 익은 이삭이 고개를 숙여요.", en: "Ripe wheat bows along a circle of moonlight." },
      hint: autumnHint,
      unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-wheat"]! },
    },
    {
      id: "autumn-rabbit", slot: "buddy", rarity: "legendary", model: "rabbit.glb",
      name: { ko: "달토끼", en: "Moon Rabbit" },
      description: { ko: "작은 보름달을 두 팔로 꼭 안았어요.", en: "It cradles a tiny harvest moon." },
      hint: { ko: "가을 달맞이 세트를 모으세요.", en: "Complete the Harvest Moon set." },
      unlock: { kind: "complete" },
    },
  ],
} satisfies WorldPropSet;
