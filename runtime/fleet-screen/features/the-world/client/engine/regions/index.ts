import { alpineRegion } from "./alpine/index.js";
import { canyonRegion } from "./canyon/index.js";
import { forestRegion } from "./forest/index.js";
import { harborRegion } from "./harbor/index.js";
import type { WorldRegionDefinition } from "./region-contract.js";

export const WORLD_REGIONS: readonly WorldRegionDefinition[] = [forestRegion, harborRegion, canyonRegion, alpineRegion];
