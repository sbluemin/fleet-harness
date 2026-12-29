import { CAMPFIRE_SEAT_SPEC, resolveActivitySpotWorldPos, type WorldSeason } from "../activities/activity-contract.js";
import { BATH_SALTS } from "../activities/bath-salts/catalog.js";
import { CANYON_ECHO_SPOTS } from "../activities/canyon-echo/data.js";
import { WORLD_ACTIVITY_REGISTRY } from "../activities/index.js";
import { LANDMARK_THOUGHTS } from "../activities/landmark-thoughts/thoughts-catalog.js";
import { MUSHROOM_PATCHES, MUSHROOM_SPECIES } from "../activities/mushroom-codex/catalog.js";
import type { RainbowSession } from "../activities/rainbow-end/rainbow-logic.js";
import { SCENIC_SEATS } from "../activities/scenic-seat/scenic-data.js";
import { HARBOR_BEACH_SLOTS } from "../activities/shell-snack-share/beach-visit.js";
import { hasAnyHeldSnack, resolveRoastIngredient } from "../activities/shell-snack-share/catalog.js";
import { SNOWMAN_PLAZA_SPOT } from "../activities/snowman/snowman-logic.js";
import { SOUND_BOTTLES } from "../activities/sound-bottles/catalog.js";
import { STELE_CHAPTERS } from "../activities/stele-story/data.js";
import { STARLIGHT_POND_POS } from "../engine/scene/scene-types.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import type { WorldStoreSnapshot } from "../world-store.js";
import { challengeSpot, destinationAt, destinationFor, type Destination } from "./collection-destinations.js";
import type { PropText, WorldProp } from "./contract.js";
import { getPropRecordProgress, getPropRiddle, getWorldCollectionCost, getWorldOpenSets, getWorldSetProgress, WORLD_PROP_SETS } from "./index.js";
import { getSeasonMaterial } from "./season-materials.js";

type ClueState = Pick<WorldStoreSnapshot, "wardrobe" | "collection" | "activityItems" | "activityRecords"
  | "caughtFishCounts" | "weatherMode" | "companionActorIds">;

export interface ClueConditions {
  readonly season: WorldSeason;
  readonly night: boolean;
  readonly rainbow: RainbowSession | null;
}

interface Target {
  readonly place: Destination;
  readonly x: number;
  readonly z: number;
}

export interface CollectionClue {
  readonly prop: WorldProp;
  readonly target: Target | null;
  readonly material?: PropText | undefined;
  readonly progress: number;
}

const activities: Readonly<Record<string, string>> = {
  sled: "alpine-sled", stone_tower: "stone-tower", boat: "wetland-boat", stone_skip: "stone-skip",
  hide_seek: "sunflower-hide-seek", bubble: "bubble-play", onsen: "onsen-bath", bath_salt: "bath-salts",
  constellation: "constellation",
};

// 채집물은 도감 기록과 제작 재료가 같은 자리를 가리킨다. 해변은 방문할 때마다 배치가 바뀐다.
function targetFor(id: string, state: ClueState, env: ClueConditions): Target | null {
  const material = getSeasonMaterial(id);
  if (material) {
    const { condition, regionId: place, x, z } = material;
    const active = condition.kind === "night" ? env.night : condition.kind === "season"
      ? env.season === condition.season : state.weatherMode === condition.weather;
    return active ? { place, x, z } : null;
  }
  if (id === "rainbow_end:found") {
    const arc = env.rainbow;
    if (!arc || arc.reached || state.weatherMode !== "clear") return null;
    const point = { x: arc.endX, z: arc.endZ };
    return { place: destinationAt(point), ...point };
  }
  const place = destinationFor(id);
  if (!place) return null;
  const challenge = challengeSpot(id);
  if (challenge) return { place, ...challenge };
  if (id === "snowman:built") return state.weatherMode === "snow" ? { place, ...SNOWMAN_PLAZA_SPOT } : null;
  if (id.startsWith("recipe:") || id === "snack_share:given") {
    if (id === "snack_share:given" && !hasAnyHeldSnack(state.activityItems)) return null;
    return { place, x: CAMPFIRE_SEAT_SPEC.x, z: CAMPFIRE_SEAT_SPEC.z };
  }
  if (place === "plaza") return null;
  const [kind] = id.replace(/^codex:/, "").split(":");
  const local = (spot?: { lx: number; lz: number }) => spot
    ? { place, ...resolveActivitySpotWorldPos({ regionId: place, lx: spot.lx, lz: spot.lz }) } : null;
  switch (kind) {
    case "shell":
    case "drift": return local(HARBOR_BEACH_SLOTS.find(slot => slot.nearEntry));
    case "mushroom": {
      const species = MUSHROOM_SPECIES.find(s => s.itemId === id || s.codexRecordId === id);
      if (!species || (species.nightOnly && !env.night)) return null;
      return local(MUSHROOM_PATCHES.find(p => p.slug === species.slug));
    }
    case "stele": return local(STELE_CHAPTERS.find(s => s.recordId === id));
    case "sound": return local(SOUND_BOTTLES.find(s => s.recordId === id));
    case "echo": return local(CANYON_ECHO_SPOTS.find(s => s.recordId === id));
    case "scenic": return local(SCENIC_SEATS.find(s => s.recordId === id));
    case "thought": return state.companionActorIds.length ? local(LANDMARK_THOUGHTS[place]) : null;
  }
  const activity = activities[kind ?? ""];
  const spot = WORLD_ACTIVITY_REGISTRY.staticSpots.find(s => s.activityId === activity
    && (!id.startsWith("sled:shelter") || s.spot.id.endsWith(":shelter")));
  return spot ? { place, x: spot.worldX, z: spot.worldZ } : null;
}

function nextStep(prop: WorldProp, state: ClueState, env: ClueConditions): CollectionClue | null {
  const { unlock } = prop;
  if (unlock.kind === "complete") return null;
  const cost = state.collection && getWorldCollectionCost(prop.id, state);
  if (cost?.available) return { prop, target: null, progress: 1 };
  // 조각과 별가루가 충분하고 지역 재료만 부족한 경우 그 재료 한 곳으로 안내한다.
  if (cost?.fragments && state.collection && state.collection.dust >= cost.dust && cost.missing.length === 1) {
    const { id } = cost.missing[0]!;
    const target = targetFor(id, state, env);
    const material = resolveRoastIngredient(id)?.name ?? BATH_SALTS.find(s => s.itemId === id)?.name;
    if (target && material) return { prop, target, material, progress: cost.fragments / (cost.fragments + 1) };
  }
  if (unlock.kind === "discover") {
    return { prop, target: { place: destinationAt(unlock), x: unlock.x, z: unlock.z }, progress: 0 };
  }
  if (unlock.kind === "craft") {
    const missing = unlock.costs.filter(c => (state.activityItems[c.id] ?? 0) < c.count);
    if (!missing.length) return { prop, target: null, progress: 1 };
    const progress = unlock.costs.reduce((sum, c) => sum + Math.min(1, (state.activityItems[c.id] ?? 0) / c.count), 0)
      / unlock.costs.length;
    for (const { id } of missing) {
      const target = targetFor(id, state, env);
      if (!target) continue;
      const material = getSeasonMaterial(id)?.name ?? resolveRoastIngredient(id)?.name ?? BATH_SALTS.find(s => s.itemId === id)?.name;
      return { prop, target, progress, material };
    }
    return null;
  }
  const rules = unlock.kind === "record" ? [unlock] : unlock.conditions;
  let target: Target | null = null;
  let progress = 0;
  for (const rule of rules) {
    if (rule.source === "world" || rule.source === "stamp") return null;
    const { met, min, value } = getPropRecordProgress(rule, state, []);
    progress += met ? 1 : Math.min(1, value / Math.max(1, min));
    if (target || met) continue;
    target = rule.source === "fish" ? { place: destinationAt(STARLIGHT_POND_POS), ...STARLIGHT_POND_POS } : targetFor(rule.id, state, env);
  }
  return target ? { prop, target, progress: progress / rules.length } : null;
}

const routes: Readonly<Partial<Record<string, WorldRegionId>>> = {
  harbor: "harbor", "forest-snow": "forest", "spa-farm": "springs", sky: "maple",
};

export interface CollectionInvitation {
  readonly key: string;
  readonly from: PropText;
  readonly region: WorldRegionId;
}

export function collectionInvitation(owned: readonly string[]): CollectionInvitation | null {
  // 이전 이용자도 가장 최근에 열린 미완성 지역 한 통만 받는다.
  const open = getWorldOpenSets(owned);
  const next = open.at(-1);
  const region = next && routes[next];
  const previous = WORLD_PROP_SETS.find(set => set.id === (open.at(-2) ?? "dawn"));
  const destination = WORLD_PROP_SETS.find(set => set.id === next);
  if (!region || !previous || !destination || !getWorldSetProgress(previous, owned).complete
    || getWorldSetProgress(destination, owned).complete) return null;
  return { key: `collection:${next}`, from: previous.name, region };
}

export function collectionClues(state: ClueState, env: ClueConditions) {
  const { owned } = state.wardrobe;
  const open = getWorldOpenSets(owned);
  const choices = new Map<string, CollectionClue>();
  let suggested: CollectionClue | null = null;
  let best: readonly number[] = [];
  for (const set of WORLD_PROP_SETS) {
    if (set.id === "uniforms") continue;
    const { count, total, complete } = getWorldSetProgress(set, owned);
    if (complete) continue;
    const home = routes[set.id];
    const unlocked = open.includes(set.id);
    for (const prop of set.props) {
      if (owned.includes(prop.id) || getPropRiddle(prop, state.activityRecords)) continue;
      const step = nextStep(prop, state, env);
      if (!step) continue;
      choices.set(prop.id, step);
      // 도감의 직접 선택은 기존 획득 경로도 허용한다. 자동 추천만 지역 순서를 따른다.
      if (home && !unlocked) continue;
      // 입문 이후에는 소품과 세트 진행도를 먼저 본다. 동률이면 초대 지역에서 바로 찾을 수 있는 소품부터.
      const priority = [
        Number(set.id === "dawn"), step.progress, count / total, Number(unlocked),
        Number(home !== undefined && step.target?.place === home), Number(prop.unlock.kind === "discover"),
      ];
      const difference = priority.findIndex((value, index) => value !== best[index]);
      if (difference >= 0 && priority[difference]! > (best[difference] ?? -1)) {
        suggested = step;
        best = priority;
      }
    }
  }
  return { choices, suggested };
}
