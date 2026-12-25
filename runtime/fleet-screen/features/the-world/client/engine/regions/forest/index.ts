import type { WorldRegionDefinition } from "../region-contract.js";

export const forestRegion: WorldRegionDefinition = {
  id: "forest",
  ground: { height: (_lx, _lz, baseY) => baseY },
};
