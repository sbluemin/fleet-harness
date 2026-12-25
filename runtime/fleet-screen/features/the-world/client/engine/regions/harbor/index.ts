import type { WorldRegionDefinition } from "../region-contract.js";

export const harborRegion: WorldRegionDefinition = {
  id: "harbor",
  ground: { height: (_lx, _lz, baseY) => baseY },
};
