import type { WorldRegionDefinition } from "../region-contract.js";

export const canyonRegion: WorldRegionDefinition = {
  id: "canyon",
  ground: { height: (_lx, _lz, baseY) => baseY },
};
