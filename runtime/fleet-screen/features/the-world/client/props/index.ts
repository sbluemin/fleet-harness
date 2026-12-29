import {
  isValidWorldActivityId,
  MAX_ACTIVITY_ITEM_STACK,
  MAX_ACTIVITY_MUTATION_OPS,
  WORLD_PROP_ID,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { WorldVillageSpec } from "../../shared/world-types.js";
import type { PropRecord, WorldProp, WorldPropSet, WorldWardrobe } from "./contract.js";

const sets = import.meta.glob<WorldPropSet>("../../../character/props/sets/*/index.ts", { eager: true, import: "default" });
const models = import.meta.glob<string>("../../../../assets/character/*/*.glb", { eager: true, query: "?url", import: "default" });
export const WORLD_PROP_SETS: readonly WorldPropSet[] = Object.values(sets);
export const WORLD_PROPS: readonly WorldProp[] = WORLD_PROP_SETS.flatMap((set) => set.props);
const byId = new Map<string, WorldProp>();
const urls = new Map<string, string>();
for (const [path, set] of Object.entries(sets)) {
  if (!WORLD_PROP_ID.test(set.id) || path !== `../../../character/props/sets/${set.id}/index.ts`) throw new Error(path);
  for (const prop of set.props) {
    const url = models[`../../../../assets/character/${set.id}/${prop.model}`];
    if (!WORLD_PROP_ID.test(prop.id) || byId.has(prop.id)) throw new Error(`Invalid prop: ${prop.id}`);
    if (prop.unlock.kind === "craft") {
      const costs = prop.unlock.costs;
      if (!costs.length || costs.length > MAX_ACTIVITY_MUTATION_OPS || new Set(costs.map(c => c.id)).size !== costs.length
        || costs.some(c => !isValidWorldActivityId(c.id) || !Number.isInteger(c.count) || c.count < 1 || c.count > MAX_ACTIVITY_ITEM_STACK)) {
        throw new Error(`Invalid recipe: ${prop.id}`);
      }
    }
    byId.set(prop.id, prop);
    if (url) urls.set(prop.id, url);
  }
}

export const getWorldPropModelUrl = (id: string) => urls.get(id);
export const getWorldProp = (id: string) => byId.get(id);

type Counts = Readonly<Record<string, number>>;
interface PropState {
  readonly wardrobe: WorldWardrobe;
  readonly activityItems: Counts;
  readonly activityRecords: Counts;
  readonly caughtFishCounts?: Counts;
  readonly unlockedStamps?: readonly string[];
  readonly focusTodaySessions?: number;
}

export function getWorldPropStatus(id: string, state: PropState): "owned" | "craftable" | "locked" {
  if (state.wardrobe.owned.includes(id)) return "owned";
  const rule = byId.get(id)?.unlock;
  return rule?.kind === "craft" && rule.costs.every(c => (state.activityItems[c.id] ?? 0) >= c.count)
    ? "craftable" : "locked";
}

export function getWorldSetProgress(set: WorldPropSet, owned: readonly string[]) {
  const pieces = set.props.filter(p => p.unlock.kind !== "complete");
  const count = pieces.filter(p => owned.includes(p.id)).length;
  return { count, total: pieces.length, complete: pieces.length > 0 && count === pieces.length };
}

export function getPropRecordProgress(rule: PropRecord, state: PropState, villages: readonly WorldVillageSpec[]) {
  const { id, min = 1, max } = rule;
  let value = 0;
  switch (rule.source) {
    case "world":
      if (id === "focusToday") value = state.focusTodaySessions ?? 0;
      for (const village of villages) {
        if (id === "completed") value += village.completedObjectiveCount;
        if (id === "prs") value += village.deliverablePrCount ?? 0;
        if (id === "evidence") value += village.deliverableEvidenceCount ?? 0;
        if (id === "villageTier") value = Math.max(value, village.overallTier);
      }
      break;
    case "stamp":
      value = id === "total" ? state.unlockedStamps?.length ?? 0 : Number(state.unlockedStamps?.includes(id) ?? false);
      break;
    case "fish": {
      const fish = state.caughtFishCounts ?? {};
      value = id === "total" ? Object.values(fish).reduce((a, b) => a + b, 0)
        : id === "species" ? Object.values(fish).filter(n => n > 0).length : fish[id] ?? 0;
      break;
    }
    default: value = state.activityRecords[id] ?? 0;
  }
  return { value, min, max, met: value > 0 && value >= min && (max === undefined || value <= max) };
}

export function earnedWorldProps(state: PropState, villages: readonly WorldVillageSpec[], x: number, z: number) {
  const owned = new Set(state.wardrobe.owned);
  const met = (rule: PropRecord) => getPropRecordProgress(rule, state, villages).met;
  const records: string[] = [];
  const discoveries: string[] = [];
  for (const { id, unlock } of WORLD_PROPS) {
    if (owned.has(id)) continue;
    if ((unlock.kind === "record" && met(unlock))
      || (unlock.kind === "all" && unlock.conditions.length && unlock.conditions.every(met))) records.push(id);
    if (unlock.kind === "discover" && Math.hypot(x - unlock.x, z - unlock.z) <= unlock.radius) discoveries.push(id);
  }
  const rewards: string[] = [];
  for (const set of WORLD_PROP_SETS) {
    if (!getWorldSetProgress(set, state.wardrobe.owned).complete) continue;
    for (const p of set.props) if (p.unlock.kind === "complete" && !owned.has(p.id)) rewards.push(p.id);
  }
  return { records, discoveries, rewards };
}

export {
  getWorldBlueprintPool, getWorldCollectionCost, getWorldOpenSets, getWorldPropLevel, getWorldWorkshopRank, summarizeWorldBoxes,
  WORLD_BOX_BATCH, WORLD_BOX_FRAGMENTS, WORLD_BOX_MATERIALS, WORLD_SEASON_RECIPES, WORLD_WORKSHOP,
} from "@fleet-console/protocol/features/the-world/shared/world-collection";
