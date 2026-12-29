import { WORLD_PROP_ID } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { OutfitProp, OutfitSet } from "./contract.js";

const sets = import.meta.glob<OutfitSet>("./sets/*/index.ts", { eager: true, import: "default" });
const models = import.meta.glob<string>("../../../assets/character/*/*.glb", { eager: true, query: "?url", import: "default" });
export const OUTFIT_SETS: readonly OutfitSet[] = Object.values(sets);
const byId = new Map<string, OutfitProp>();
const urls = new Map<string, string>();
for (const [path, set] of Object.entries(sets)) {
  if (!WORLD_PROP_ID.test(set.id) || path !== `./sets/${set.id}/index.ts`) throw new Error(path);
  for (const prop of set.props) {
    const url = models[`../../../assets/character/${set.id}/${prop.model}`];
    if (!WORLD_PROP_ID.test(prop.id) || byId.has(prop.id)) throw new Error(`Invalid prop: ${prop.id}`);
    byId.set(prop.id, prop);
    if (url) urls.set(prop.id, url);
  }
}

export const getOutfitProp = (id: string) => byId.get(id);
export const getWorldPropModelUrl = (id: string) => urls.get(id);
