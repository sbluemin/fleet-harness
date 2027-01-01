import {
  WORLD_BASIC_PROPS, WORLD_PROP_SLOTS, requiredWorldStamps,
  type WorldBasicProp, type WorldOutfit, type WorldOutfitSlots,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { WorldAdmiralStyle, WorldAdmiralHat } from "../../shared/world-types.js";
import type { PropSlot, WorldProp } from "./contract.js";

type Slots = Partial<Record<PropSlot, string>>;
const rank = { common: 0, rare: 1, epic: 2, legendary: 3, mythic: 4 };

// Capture what is visible, including basics that older outfits kept outside the wardrobe.
export function wornSlots(outfit: WorldOutfit | undefined, style: WorldAdmiralStyle | undefined, gift: WorldAdmiralHat | undefined): WorldOutfitSlots {
  const slots: Slots = {};
  if (!outfit?.full) {
    const base = { head: style?.hat ?? gift, back: style?.cape, trail: style?.trail };
    for (const item of WORLD_BASIC_PROPS) {
      if (base[item.slot] === item.value) slots[item.slot] = item.id;
    }
  }
  for (const slot of WORLD_PROP_SLOTS) {
    if (outfit?.[slot]) slots[slot] = outfit[slot];
  }
  return slots;
}

export function sameOutfit(a: WorldOutfitSlots, b: WorldOutfitSlots) {
  return WORLD_PROP_SLOTS.every(slot => a[slot] === b[slot]);
}

export function setOutfit(owned: readonly WorldProp[]): WorldOutfitSlots {
  const best = new Map<PropSlot, WorldProp>();
  for (const prop of owned) {
    const current = best.get(prop.slot);
    if (!current || rank[prop.rarity] > rank[current.rarity]) best.set(prop.slot, prop);
  }
  return Object.fromEntries(Array.from(best, ([slot, prop]) => [slot, prop.id]));
}

export function randomOutfit(items: readonly (WorldBasicProp | WorldProp)[], stamps: number, current: WorldOutfitSlots): WorldOutfitSlots {
  const eligible = items.filter(item => !("value" in item) || requiredWorldStamps(item.value) <= stamps);
  const slots: Slots = {};
  for (const slot of WORLD_PROP_SLOTS) {
    const choices = eligible.filter(item => item.slot === slot);
    if (choices.length && Math.random() >= 0.15) slots[slot] = choices[Math.floor(Math.random() * choices.length)]!.id;
  }
  // Even an empty collection has several unlocked hats. Avoid an empty or repeated roll without retrying.
  if (!Object.keys(slots).length || sameOutfit(current, slots)) {
    const hats = eligible.filter(item => item.slot === "head" && item.id !== current.head);
    slots.head = hats[Math.floor(Math.random() * hats.length)]!.id;
  }
  return slots;
}
