import type { WorldRegionDefinition } from "../region-contract.js";
import { FOREST_COLLIDERS, FOREST_LAMPS, FOREST_OCCLUDERS, forestBlocked, forestHeight, forestMeadow, forestSurface, forestTint } from "./forest-ground.js";
import { FOREST_LANDMARKS, FOREST_PATHS } from "./forest-layout.js";
import { createForestFar, createForestNear } from "./forest-scene.js";

export const forestRegion: WorldRegionDefinition = {
  id: "forest",
  ground: { height: forestHeight, blocked: forestBlocked, surface: forestSurface, meadow: forestMeadow, tint: forestTint },
  colliders: FOREST_COLLIDERS,
  occluders: FOREST_OCCLUDERS,
  lamps: FOREST_LAMPS,
  paths: FOREST_PATHS,
  landmarks: FOREST_LANDMARKS,
  createFar: createForestFar,
  createNear: createForestNear,
};
