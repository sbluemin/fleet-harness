import { NAVAL_BASE_ENABLED } from "../../engine/regions/naval-base/layout.js";
import { WORLD_CAMPFIRE_BENCH_POS } from "../../engine/plaza-layout.js";
import type { PropUnlocks } from "../contract.js";

export default {
  "dawn-lantern": {
    hint: { ko: NAVAL_BASE_ENABLED ? "해군기지 모닥불 옆 벤치에 다가가세요." : "광장 모닥불 옆 벤치에 다가가세요.", en: NAVAL_BASE_ENABLED ? "Visit the campfire bench at the naval base." : "Visit the bench by the plaza campfire." },
    unlock: { kind: "discover", x: WORLD_CAMPFIRE_BENCH_POS.x, z: WORLD_CAMPFIRE_BENCH_POS.z, radius: WORLD_CAMPFIRE_BENCH_POS.radius },
  },
  "dawn-halo": {
    hint: { ko: "첫 불씨 세트를 모으세요.", en: "Complete First embers." },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
