import type { WorldRegionDefinition } from "../region-contract.js";

/** 북서 모서리 — 온천과 버섯 숲 (구현 예정 스텁). */
export const springsRegion: WorldRegionDefinition = {
  id: "springs",
  ground: {
    height: (_lx, _lz, baseY) => baseY,
    meadow: () => 1,
  },
};
