import { WORLD_SEASON_RECIPES } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { PropUnlocks } from "../contract.js";

const autumnHint = {
  ko: "가을에 해바라기 농장에서 황금 이삭을 주워요. 부족한 재료는 별가루로 대신할 수 있어요.",
  en: "Gather golden wheat at the sunflower farm in autumn. Stardust can cover missing materials.",
};

export default {
  "autumn-kite": {
    hint: autumnHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-kite"]! },
  },
  "autumn-ginkgo": {
    hint: autumnHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-ginkgo"]! },
  },
  "autumn-persimmon": {
    hint: autumnHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-persimmon"]! },
  },
  "autumn-owl": {
    hint: autumnHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-owl"]! },
  },
  "autumn-songpyeon": {
    hint: autumnHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-songpyeon"]! },
  },
  "autumn-wheat": {
    hint: autumnHint,
    unlock: { kind: "craft", costs: WORLD_SEASON_RECIPES["autumn-wheat"]! },
  },
  "autumn-rabbit": {
    hint: { ko: "가을 달맞이 세트를 모으세요.", en: "Complete the Harvest Moon set." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
