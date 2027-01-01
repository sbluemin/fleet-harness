import { CAMPFIRE_SEAT_SPEC } from "../activities/activity-contract.js";
import { WORLD_ACTIVITY_REGISTRY } from "../activities/index.js";
import { SNOWMAN_PLAZA_SPOT } from "../activities/snowman/snowman-logic.js";
import { SOUND_BOTTLES } from "../activities/sound-bottles/catalog.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import { WORLD_REGION_SITES } from "../engine/world-layout.js";
import type { WorldProp } from "./contract.js";
import { getSeasonMaterial } from "./season-materials.js";

export type Destination = WorldRegionId | "plaza";

const locations: Readonly<Partial<Record<string, Destination>>> = {
  festival: "harbor",
  mushroom: "springs", bath_salt: "springs", onsen: "springs", shell: "harbor", drift: "harbor",
  stele: "forest", sled: "alpine", stone_tower: "alpine", echo: "canyon",
  constellation: "maple", hide_seek: "sunflower", bubble: "sunflower", boat: "wetland", stone_skip: "wetland",
  recipe: destinationAt(CAMPFIRE_SEAT_SPEC), snack_share: destinationAt(CAMPFIRE_SEAT_SPEC),
  snowman: destinationAt(SNOWMAN_PLAZA_SPOT),
};

export function destinationAt({ x, z }: { x: number; z: number }): Destination {
  return WORLD_REGION_SITES.find(site => Math.hypot(x - site.x, z - site.z) <= site.radius)?.id ?? "plaza";
}

/** `challenge:<놀이id>` 소품은 놀이가 등록한 첫 자리를 가리킨다. */
export function challengeSpot(id: string) {
  const activity = /^challenge:([^:]+)/.exec(id)?.[1];
  const spot = activity && WORLD_ACTIVITY_REGISTRY.staticSpots.find(row => row.activityId === activity);
  return spot ? { x: spot.worldX, z: spot.worldZ } : undefined;
}

export function destinationFor(id: string): Destination | undefined {
  const challenge = challengeSpot(id);
  if (challenge) return destinationAt(challenge);
  const seasonal = getSeasonMaterial(id);
  if (seasonal) return seasonal.regionId;
  const [kind, sub] = id.replace(/^codex:/, "").split(":");
  if (kind === "sound") return SOUND_BOTTLES.find(row => row.recordId === id)?.regionId;
  if (kind === "scenic" || kind === "thought") return WORLD_REGION_SITES.find(site => site.id === sub)?.id;
  return kind && Object.hasOwn(locations, kind) ? locations[kind] : undefined;
}

export function destinations({ unlock }: WorldProp): Destination[] {
  if (unlock.kind === "discover") return [destinationAt(unlock)];
  const sources = unlock.kind === "craft" ? unlock.costs : unlock.kind === "all" ? unlock.conditions
    : unlock.kind === "record" ? [unlock] : [];
  const places = new Set<Destination>();
  for (const { id } of sources) {
    const area = destinationFor(id);
    if (area) places.add(area);
  }
  return [...places];
}
