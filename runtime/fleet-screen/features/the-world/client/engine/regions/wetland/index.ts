import type { WorldRegionDefinition } from "../region-contract.js";

/** 남서 모서리 — 호수와 반딧불 습지 (구현 예정 스텁). */
export const wetlandRegion: WorldRegionDefinition = {
  id: "wetland",
  ground: {
    height: (_lx, _lz, baseY) => baseY,
    meadow: () => 1,
  },
};
