import type { WorldRegionDefinition } from "../region-contract.js";

/** 북동 모서리 — 단풍 언덕과 천문대 (구현 예정 스텁). */
export const mapleRegion: WorldRegionDefinition = {
  id: "maple",
  ground: {
    height: (_lx, _lz, baseY) => baseY,
    meadow: () => 1,
  },
};
