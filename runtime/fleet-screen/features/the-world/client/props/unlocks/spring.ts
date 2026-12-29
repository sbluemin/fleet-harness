import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { PropUnlocks } from "../contract.js";

const springHint = {
  ko: "봄에 유적의 숲에서 튤립 구근을 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather tulip bulbs on the forest path in spring. Stardust can cover missing materials.",
};

export default {
  "spring-lily": {
    hint: springHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-lily"]! },
  },
  "spring-butterfly": {
    hint: springHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-butterfly"]! },
  },
  "spring-tulip": {
    hint: springHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-tulip"]! },
  },
  "spring-peas": {
    hint: springHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-peas"]! },
  },
  "spring-watering-can": {
    hint: springHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-watering-can"]! },
  },
  "spring-waltz": {
    hint: springHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["spring-waltz"]! },
  },
  "spring-bee": {
    hint: { ko: "봄 정원 세트를 모으세요.", en: "Complete the Spring Garden set." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
