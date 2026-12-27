import { WORLD_PROP_SLOTS, type WorldOutfit, type WorldWardrobe } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { getWorldPropLevel, type WorldCollection, type WorldPropLevel } from "@fleet-console/protocol/features/the-world/shared/world-collection";

export type PropFinish = { level: WorldPropLevel; color: number };
export type RenderOutfit = WorldOutfit & { readonly finishes?: Readonly<Record<string, PropFinish>> };

// Only equipped upgrades enter the portrait cache key. Never persist this projection.
export function renderOutfit(outfit: WorldOutfit | undefined, collection?: WorldCollection): RenderOutfit | undefined {
  if (!outfit || !collection?.levels) return outfit;
  let finishes: Record<string, PropFinish> | undefined;
  for (const slot of WORLD_PROP_SLOTS) {
    const id = outfit[slot];
    if (!id) continue;
    const level = getWorldPropLevel(id, collection);
    if (level !== 2 && level !== 3) continue;
    const color = collection.colors?.[id];
    (finishes ??= {})[id] = { level, color: color === 1 || color === 2 ? color : 0 };
  }
  return finishes ? { ...outfit, finishes } : outfit;
}

export function renderOutfits({ outfits }: WorldWardrobe, collection?: WorldCollection) {
  return Object.fromEntries(Object.entries(outfits).map(([who, outfit]) => [who, renderOutfit(outfit, collection)!]));
}
