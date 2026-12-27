import { NAVAL_BASE_ENABLED } from "./naval-base/layout.js";
import { navalRegion } from "./naval-base/index.js";
import { alpineRegion } from "./alpine/index.js";
import { canyonRegion } from "./canyon/index.js";
import { forestRegion } from "./forest/index.js";
import { harborRegion } from "./harbor/index.js";
import { mapleRegion } from "./maple/index.js";
import type { WorldRegionDefinition } from "./region-contract.js";
import { springsRegion } from "./springs/index.js";
import { sunflowerRegion } from "./sunflower/index.js";
import { wetlandRegion } from "./wetland/index.js";

export const WORLD_REGIONS: readonly WorldRegionDefinition[] = [
  forestRegion,
  NAVAL_BASE_ENABLED ? navalRegion : harborRegion,
  canyonRegion,
  alpineRegion,
  mapleRegion,
  sunflowerRegion,
  wetlandRegion,
  springsRegion,
];
