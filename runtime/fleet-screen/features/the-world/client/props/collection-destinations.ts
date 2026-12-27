import { SOUND_BOTTLES } from "../activities/sound-bottles/catalog.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import { WORLD_REGION_SITES } from "../engine/world-layout.js";
import type { WorldProp } from "./contract.js";

export type Destination = WorldRegionId | "plaza";

const locations: Readonly<Partial<Record<string, Destination>>> = {
  mushroom: "springs", bath_salt: "springs", onsen: "springs", shell: "harbor", drift: "harbor",
  stele: "forest", sled: "alpine", stone_tower: "alpine", echo: "canyon",
  constellation: "maple", hide_seek: "sunflower", bubble: "sunflower", boat: "wetland", stone_skip: "wetland",
  recipe: "plaza", snack_share: "plaza", snowman: "plaza",
};

export function destinationFor(id: string): Destination | undefined {
  const [kind, sub] = id.replace(/^codex:/, "").split(":");
  if (kind === "sound") return SOUND_BOTTLES.find(row => row.recordId === id)?.regionId;
  if (kind === "scenic" || kind === "thought") return WORLD_REGION_SITES.find(site => site.id === sub)?.id;
  return kind && Object.hasOwn(locations, kind) ? locations[kind] : undefined;
}

export function destinations({ unlock }: WorldProp): Destination[] {
  if (unlock.kind === "discover") {
    const area = WORLD_REGION_SITES.find(site => Math.hypot(unlock.x - site.x, unlock.z - site.z) <= site.radius);
    return [area?.id ?? "plaza"];
  }
  const sources = unlock.kind === "craft" ? unlock.costs : unlock.kind === "all" ? unlock.conditions
    : unlock.kind === "record" ? [unlock] : [];
  const places = new Set<Destination>();
  for (const { id } of sources) {
    const area = destinationFor(id);
    if (area) places.add(area);
  }
  return [...places];
}
