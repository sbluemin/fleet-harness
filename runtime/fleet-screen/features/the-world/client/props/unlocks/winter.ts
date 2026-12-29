import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { PropUnlocks } from "../contract.js";

const winterHint = {
  ko: "겨울에 눈 덮인 고산에서 겨울 솜을 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather winter cotton on the alpine trail in winter. Stardust can cover missing materials.",
};

export default {
  "winter-candy": {
    hint: winterHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-candy"]! },
  },
  "winter-cottage": {
    hint: winterHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-cottage"]! },
  },
  "winter-mittens": {
    hint: winterHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-mittens"]! },
  },
  "winter-gift": {
    hint: winterHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-gift"]! },
  },
  "winter-sugar": {
    hint: winterHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-sugar"]! },
  },
  "winter-paws": {
    hint: winterHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["winter-paws"]! },
  },
  "winter-penguin": {
    hint: { ko: "겨울 과자 마을 세트를 모으세요.", en: "Complete the Winter Bakery set." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
