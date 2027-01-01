import type { WorldWardrobe } from "./world-state-contract.js";

import { WORLD_SEASON_RECIPES } from "./world-season-recipes.js";

export { WORLD_SEASON_RECIPES };

export type WorldPropLevel = 1 | 2 | 3;
export interface WorldBoxDrop {
  readonly materialId: string;
  readonly propIds: readonly string[];
  readonly dustPropIds: readonly string[];
  readonly dust: number;
  readonly materialOverflow: boolean;
}

export interface WorldBoxReceipt {
  readonly count: number;
  readonly materials: Readonly<Record<string, number>>;
  readonly fragments: Readonly<Record<string, number>>;
  readonly duplicates: Readonly<Record<string, number>>;
  readonly overflow: Readonly<Record<string, number>>;
  readonly dust: number;
}

// Retain one total per item even when a delivery contains thousands of crates.
export function summarizeWorldBoxes(drops: Iterable<WorldBoxDrop>): WorldBoxReceipt {
  const materials: Record<string, number> = {};
  const overflow: Record<string, number> = {};
  const fragments: Record<string, number> = {};
  const duplicates: Record<string, number> = {};
  let count = 0;
  let dust = 0;
  function add(items: Record<string, number>, id: string, delta = 1) {
    const total = (items[id] ?? 0) + delta;
    if (total > 0) items[id] = total;
    else delete items[id];
  }
  for (const drop of drops) {
    count++;
    add(drop.materialOverflow ? overflow : materials, drop.materialId);
    for (const id of drop.propIds) add(fragments, id);
    for (const id of drop.dustPropIds) {
      add(fragments, id, -1);
      add(duplicates, id);
    }
    dust += drop.dust;
  }
  return { count, materials, fragments, duplicates, overflow, dust };
}

// A single Korean calendar day for a remote Console and all of its screens.
export const worldDay = (now = Date.now()) => Math.floor((now + 9 * 3_600_000) / 86_400_000);

export function worldSailings(day: number) {
  // Only the third course can require companions. Each day has three distinct activities.
  const pick = (ids: readonly string[]) => ids[day % ids.length]!;
  return [
    pick(["canyon-glide", "angel-rings"]),
    pick(["alpine-sled", "harbor-surf", "naval-salute"]),
    pick(["wetland-dragonboat", "forest-swing", "maple-seesaw", "sunflower-balloon"]),
  ];
}

export const DIVE_REWARDS = [
  { id: "harbor-scallop", count: 1 },
  { id: "harbor-anchor", count: 2 },
  { id: "harbor-pearl", count: 3 },
] as const;

export interface WorldCollection {
  readonly sailings?: { readonly day: number; readonly cleared: readonly string[] } | undefined;
  readonly diveDays?: Readonly<Record<string, number>> | undefined;
  readonly boxes: number;
  readonly opened: number;
  readonly lastDrops: readonly WorldBoxDrop[];
  /** Absent on hosts that only support opening up to WORLD_BOX_BATCH. */
  readonly lastBulkReceipt?: WorldBoxReceipt | null;
  readonly dust: number;
  readonly fragments: Readonly<Record<string, number>>;
  readonly levels: Readonly<Record<string, WorldPropLevel>>;
  readonly colors: Readonly<Record<string, number>>;
  readonly crafted: number;
  readonly collected: number;
  readonly tastes: Readonly<Record<string, Readonly<Record<number, readonly string[]>>>>;
  readonly exhibits: readonly string[];
  readonly reactions: Readonly<Record<string, string>>;
}

export type WorldCollectionAction =
  | { kind: "sailing"; day: number; id: string }
  | { kind: "open"; count: number; opened: number }
  | { kind: "openAll"; count: number; opened: number }
  | { kind: "craft"; id: string }
  | { kind: "upgrade"; id: string; level: WorldPropLevel }
  | { kind: "color"; id: string; color: number }
  | { kind: "dive"; site: 0 | 1 | 2; day: number }
  | { kind: "exhibit"; ids: readonly string[] }
  | { kind: "reaction"; commodoreId: string; id: string | null; baseId?: number | undefined; pending?: string | undefined };

export interface WorldCollectionCost {
  readonly items: readonly { id: string; count: number }[];
  readonly fragments: number;
  readonly dust: number;
  readonly missing: readonly { id: string; count: number }[];
  readonly rank: WorldPropLevel;
  readonly available: boolean;
}

export interface WorldCollectionSnapshot {
  readonly wardrobe: WorldWardrobe;
  readonly activityItems: Readonly<Record<string, number>>;
  readonly collection?: WorldCollection | undefined;
}

export const WORLD_BOX_MATERIALS = ["shell:scallop", "drift:driftwood", "mushroom:amber", "bath_salt:yuzu"] as const;
export const WORLD_BOX_FRAGMENTS = 3;
export const WORLD_BOX_BATCH = 4;

export function getWorldPropLevel(id: string, collection?: WorldCollection): WorldPropLevel {
  return collection?.levels[id] ?? 1;
}

export const WORLD_WORKSHOP = {
  rank2: 10, rank3: 55, upgrades: 10,
  fragments: 3, substituteDust: 1, upgradeDust: [1, 2],
} as const;

export function getWorldWorkshopRank(collection?: WorldCollection): WorldPropLevel {
  if (!collection || collection.collected < WORLD_WORKSHOP.rank2) return 1;
  return collection.collected >= WORLD_WORKSHOP.rank3 && Object.keys(collection.levels).length >= WORLD_WORKSHOP.upgrades ? 3 : 2;
}

// Only these pieces can drop. Legendary achievements count towards a set but
// never enter the draw. The client also uses this table to quote recipes.
function region(id: string, material: string, pieces: string[], achievements: string[]) {
  const ids = (names: string[]) => names.map(name => id + "-" + name);
  return { id, material, blueprints: ids(pieces), required: ids([...pieces, ...achievements]) };
}

const regions = [
  region("harbor", "shell:scallop", [
    "bucket", "skiff", "ring", "crab", "starfish", "lantern", "scallop", "bottle",
    "pirate", "creel", "gull", "pearl", "anchor", "jelly", "mask",
  ], ["captain"]),
  region("forest-snow", "mushroom:amber", [
    "scarlet-cap", "pom-hat", "leaf-specs", "glacier-goggles", "dawn-rune", "pinecone",
    "ridge-pack", "acorn", "echo-horn", "guardian-staff", "resonance", "button",
  ], ["red-sled", "squirrel"]),
  region("spa-farm", "bath_salt:yuzu", [
    "lamb-towel", "yuzu", "sunflower", "marshmallow", "bubble-wand", "pinwheel", "straw-hat",
    "duck", "bento", "garland", "pail", "glasses", "bell",
  ], ["citrus-halo"]),
  region("sky", "drift:driftwood", [
    "cloud-pack", "rainbow-scarf", "snow-pendant", "moon-pin", "star-specs",
    "petal-fan", "star-lamp", "telescope", "wizard-hat", "aurora-wings",
  ], ["diadem", "comet"]),
];

function openRegions(owned: readonly string[]) {
  const ids = new Set(owned);
  let last = 0;
  for (const [index, set] of regions.entries()) {
    if (set.required.every(id => ids.has(id))) last = index + 1;
  }
  return regions.slice(0, last + 1);
}

export function getWorldOpenSets(owned: readonly string[]): readonly string[] {
  return openRegions(owned).map(set => set.id);
}

export function getWorldBlueprintPool(owned: readonly string[]): readonly string[] {
  return openRegions(owned).flatMap(set => set.blueprints);
}

const seasonalItems = new Set([
  "season:spring", "season:summer", "season:autumn", "season:winter",
  "night:dew", "weather:rain", "weather:snow", "weather:sakura",
]);

export function getWorldCollectionCost(
  id: string, snapshot: WorldCollectionSnapshot, action: "craft" | "upgrade" = "craft",
): WorldCollectionCost | null {
  const { collection, wardrobe, activityItems } = snapshot;
  const owned = wardrobe.owned.includes(id);
  let items: WorldCollectionCost["items"];
  let fragments = 0;
  let dust = 0;
  let rank: WorldPropLevel = 1;
  if (action === "upgrade") {
    const level = getWorldPropLevel(id, collection);
    if (!owned || level === 3) return null;
    rank = level === 1 ? 2 : 3;
    dust = WORLD_WORKSHOP.upgradeDust[level - 1]!;
    const materials = level === 1 ? ["mushroom:violet", "bubble:solution"] : ["mushroom:moonlight", "mushroom:starlight"];
    items = [{ id: materials[id.length % materials.length]!, count: 1 }];
  } else if (owned) {
    return null;
  } else if (Object.hasOwn(WORLD_SEASON_RECIPES, id)) {
    items = WORLD_SEASON_RECIPES[id]!;
  } else {
    const set = openRegions(wardrobe.owned).find(entry => entry.blueprints.includes(id));
    if (!set) return null;
    items = [{ id: set.material, count: 1 }];
    fragments = WORLD_WORKSHOP.fragments;
    dust = Math.max(0, fragments - (collection?.fragments[id] ?? 0)) * WORLD_WORKSHOP.substituteDust;
  }
  const missing: { id: string; count: number }[] = [];
  for (const item of items) {
    const count = item.count - (activityItems[item.id] ?? 0);
    if (count <= 0) continue;
    if (seasonalItems.has(item.id)) dust += count * WORLD_WORKSHOP.substituteDust;
    else missing.push({ id: item.id, count });
  }
  const available = !!collection && !missing.length && collection.dust >= dust && getWorldWorkshopRank(collection) >= rank;
  return { items, fragments, dust, rank, missing, available };
}
