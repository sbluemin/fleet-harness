import type { AdmiralStyle } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { MongleShape, WorldAdmiralHat } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { WORLD_PROP_SLOTS, worldBasicProp, type WorldOutfit, type WorldWardrobe } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { getWorldPropLevel, type WorldCollection, type WorldPropLevel } from "@fleet-console/protocol/features/the-world/shared/world-collection";

export type PropFinish = { level: WorldPropLevel; color: number };
export type RenderOutfit = WorldOutfit & { readonly finishes?: Readonly<Record<string, PropFinish>> };

// A full outfit replaces even the empty slots. Older outfits cover the saved basics.
export function outfitHat(outfit: WorldOutfit | undefined, fallback: WorldAdmiralHat | null) {
  if (!outfit?.full) return fallback;
  const hat = worldBasicProp(outfit.head);
  return hat?.slot === "head" ? hat.value : null;
}

export function outfitAdmiralStyle(style: AdmiralStyle, outfit: WorldOutfit | null | undefined): AdmiralStyle {
  if (!outfit?.full) return style;
  const cape = worldBasicProp(outfit.back);
  const trail = worldBasicProp(outfit.trail);
  return {
    tone: style.tone,
    hat: outfitHat(outfit, null) ?? "none",
    cape: cape?.slot === "back" ? cape.value : "none",
    trail: trail?.slot === "trail" ? trail.value : "none",
  };
}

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

// Neutral SDF surface at x=0, y=eye line / -.30 / -.08, then grip position and buddy clearance.
// Depth is measured in the same local space as sdMongleBody, sdQuakerBody and sdMarioStar.
type Fit = readonly [face: number, neck: number, back: number, gripX: number, gripY: number, gripZ: number, buddyX: number];
export type PropBody = MongleShape | "admiral" | "quaker";
export const propFit: Record<PropBody, Fit> = {
  bang:    [.540, .485, -.537, .65, -.14, .24, -.95],
  gureum:  [.458, .434, -.522, .74, -.14, .26, -1.03],
  tteok:   [.525, .516, -.524, .69, -.14, .28, -.96],
  kong:    [.364, .265, -.358, .64, -.14, .22, -.96],
  mul:     [.541, .519, -.539, .62, -.14, .23, -.93],
  kkot:    [.370, .335, -.366, .61, -.14, .22, -.96],
  dol:     [.470, .396, -.465, .68, -.14, .25, -1.00],
  sat:     [.380, .320, -.375, .59, -.14, .21, -.94],
  egg:     [.473, .475, -.487, .56, -.14, .18, -.90],
  mandu:   [.543, .518, -.542, .71, -.14, .27, -.97],
  quaker:  [.499, .408, -.488, .61, -.14, .29, -.96],
  admiral: [.401, .304, -.396, .59,  .11, .18, -.99],
};

const mongleCrown: Partial<Record<PropBody, number>> = {
  // A round brim sinks into the wide flat top unless it sits above the center height (.64).
  tteok: .68,
  bang: .59, gureum: .61, kong: .47, mul: .65, kkot: .66, dol: .52, sat: .66, egg: .66, mandu: .58,
};
/** The height a hat rests at, in the same local space as `propFit`. */
export function propCrown(body: PropBody): number {
  return mongleCrown[body] ?? .49;
}
