import type { WorldRegionDefinition } from "../region-contract.js";

export const alpineRegion: WorldRegionDefinition = {
  id: "alpine",
  ground: { height: (_lx, _lz, baseY) => baseY },
};
