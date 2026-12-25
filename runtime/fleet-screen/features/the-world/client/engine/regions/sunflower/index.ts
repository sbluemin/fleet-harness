import type { WorldRegionDefinition } from "../region-contract.js";

/** 남동 모서리 — 해바라기 들판과 풍차 농장 (구현 예정 스텁). */
export const sunflowerRegion: WorldRegionDefinition = {
  id: "sunflower",
  ground: {
    height: (_lx, _lz, baseY) => baseY,
    meadow: () => 1,
  },
};
