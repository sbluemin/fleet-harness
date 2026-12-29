import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { PropUnlocks } from "../contract.js";

const summerHint = {
  ko: "여름에 항구에서 수박씨를 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather watermelon seeds at the harbor in summer. Stardust can cover missing materials.",
};

export default {
  "summer-shades": {
    hint: summerHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-shades"]! },
  },
  "summer-lemon": {
    hint: summerHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-lemon"]! },
  },
  "summer-pineapple": {
    hint: summerHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-pineapple"]! },
  },
  "summer-ice-pop": {
    hint: summerHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-ice-pop"]! },
  },
  "summer-sun": {
    hint: summerHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-sun"]! },
  },
  "summer-melon": {
    hint: summerHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["summer-melon"]! },
  },
  "summer-seal": {
    hint: { ko: "여름 과일 가게 세트를 모으세요.", en: "Complete the Summer Fruit Stand set." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
