import type { WorldWardrobe } from "./world-state-contract.js";

export { WORLD_SEASON_RECIPES } from "./world-season-recipes.js";

export type WorldPropLevel = 1 | 2 | 3;
export interface WorldBoxDrop {
  readonly materialId: string;
  readonly propIds: readonly string[];
  readonly dustPropIds: readonly string[];
  readonly dust: number;
  readonly materialOverflow: boolean;
}

export interface WorldCollection {
  readonly boxes: number;
  readonly opened: number;
  readonly lastDrops: readonly WorldBoxDrop[];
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
  | { kind: "open"; count: number; opened: number }
  | { kind: "craft"; id: string }
  | { kind: "upgrade"; id: string; level: WorldPropLevel }
  | { kind: "color"; id: string; color: number }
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

export function getWorldOpenSets(_owned: readonly string[]): readonly string[] {
  return ["harbor"];
}

export function getWorldBlueprintPool(_owned: readonly string[]): readonly string[] {
  return [];
}

export function getWorldCollectionCost(
  _id: string, _snapshot: WorldCollectionSnapshot, _action: "craft" | "upgrade" = "craft",
): WorldCollectionCost | null {
  return null;
}
