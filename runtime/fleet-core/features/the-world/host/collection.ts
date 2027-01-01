import { randomInt } from "node:crypto";
import { z } from "zod";

import {
  worldDay, worldSailings, getWorldBlueprintPool, getWorldCollectionCost, getWorldPropLevel, summarizeWorldBoxes,
  DIVE_REWARDS, WORLD_BOX_BATCH, WORLD_BOX_FRAGMENTS, WORLD_BOX_MATERIALS, WORLD_WORKSHOP,
  type WorldBoxDrop, type WorldBoxReceipt, type WorldCollection, type WorldCollectionAction, type WorldCollectionSnapshot,
} from "@fleet-console/protocol/features/the-world/shared/world-collection";
import {
  applyWorldActivityMutation, isValidWorldActivityId, worldBasicProp, MAX_ACTIVITY_ITEM_STACK, MAX_ACTIVITY_ITEM_TYPES,
  MAX_ACTIVITY_MUTATION_OPS, WORLD_PROP_ID,
  type WorldActivityMutation, type WorldActivityMutationRejectionReason, type WorldWardrobe,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

const prop = z.string().regex(WORLD_PROP_ID);
const owner = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).refine(id => !Object.hasOwn(Object.prototype, id));
const count = z.number().int().nonnegative();
const level = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const color = count.max(2);
const exhibits = z.array(prop).max(8).refine(ids => new Set(ids).size === ids.length);

export const collectionActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sailing"), day: count, id: prop }).strict(),
  z.object({ kind: z.literal("open"), count: count.min(1).max(WORLD_BOX_BATCH), opened: count }).strict(),
  z.object({ kind: z.literal("openAll"), count: count.min(1), opened: count }).strict(),
  z.object({ kind: z.literal("craft"), id: prop }).strict(),
  z.object({ kind: z.literal("upgrade"), id: prop, level }).strict(),
  z.object({ kind: z.literal("color"), id: prop, color }).strict(),
  z.object({ kind: z.literal("dive"), site: z.union([z.literal(0), z.literal(1), z.literal(2)]), day: count }).strict(),
  z.object({ kind: z.literal("exhibit"), ids: exhibits }).strict(),
  z.object({
    kind: z.literal("reaction"), commodoreId: owner, id: prop.nullable(),
    baseId: count.max(255).optional(), pending: prop.optional(),
  }).strict(),
]);

// Old receipts describe what was delivered, independently of today's draw table.
// A damaged entry must not invalidate other props or the player's balance.
function savedMap<T>(key: z.ZodType<string>, value: z.ZodType<T>) {
  return z.record(z.string(), z.unknown()).catch({}).transform(entries => {
    const valid: Record<string, T> = {};
    for (const [id, raw] of Object.entries(entries)) {
      if (!key.safeParse(id).success) continue;
      const item = value.safeParse(raw);
      if (item.success) valid[id] = item.data;
    }
    return valid;
  }).default({});
}

const material = z.string().refine(isValidWorldActivityId);
const savedDrops = z.array(z.object({
  materialId: material,
  propIds: z.array(prop).max(MAX_ACTIVITY_MUTATION_OPS),
  dustPropIds: z.array(prop).max(MAX_ACTIVITY_MUTATION_OPS),
  dust: count, materialOverflow: z.boolean(),
})).max(MAX_ACTIVITY_MUTATION_OPS);

export const collectionSchema = z.object({
  sailings: z.object({ day: count, cleared: z.array(prop).max(3) }).refine(({ day, cleared }) =>
    new Set(cleared).size === cleared.length && cleared.every(id => worldSailings(day).includes(id))
  ).optional().catch(undefined),
  boxes: count.catch(0).default(0), opened: count.catch(0).default(0), dust: count.catch(0).default(0),
  crafted: count.catch(0).default(0), collected: count.catch(0).default(0),
  lastDrops: savedDrops.catch([]).default([]),
  lastBulkReceipt: z.object({
    count: count.min(1), dust: count,
    materials: z.record(material, count), overflow: z.record(material, count),
    fragments: z.record(prop, count), duplicates: z.record(prop, count),
  }).nullable().catch(null).default(null),
  diveDays: z.partialRecord(z.enum(["0", "1", "2"]), count).optional().catch(undefined),
  fragments: savedMap(prop, count.max(MAX_ACTIVITY_ITEM_STACK)),
  levels: savedMap(prop, level), colors: savedMap(prop, color), exhibits: exhibits.catch([]).default([]),
  reactions: savedMap(owner, prop),
  tastes: savedMap(owner, savedMap(z.string().regex(/^\d{1,3}$/), z.array(prop).max(1024))),
});

export function initialCollection(collected: number, boxes = 3): WorldCollection {
  return {
    boxes, opened: 0, lastDrops: [], lastBulkReceipt: null, dust: 0, fragments: {}, levels: {}, colors: {},
    crafted: 0, collected, exhibits: [], reactions: {}, tastes: {},
  };
}

type Change = {
  collection: WorldCollection;
  items?: Readonly<Record<string, number>>;
  wardrobe?: WorldWardrobe;
  drops?: readonly WorldBoxDrop[];
  receipt?: WorldBoxReceipt;
} | { reason: WorldActivityMutationRejectionReason };

type Snapshot = WorldCollectionSnapshot & { collection: WorldCollection };

function* drawBoxes(
  wardrobe: WorldWardrobe, items: Record<string, number>, fragments: Record<string, number>, amount: number,
): Generator<WorldBoxDrop> {
  const pool = getWorldBlueprintPool(wardrobe.owned);
  const owned = new Set(wardrobe.owned);
  for (let i = 0; i < amount; i++) {
    const materialId = WORLD_BOX_MATERIALS[randomInt(WORLD_BOX_MATERIALS.length)]!;
    const quantity = items[materialId] ?? 0;
    const materialOverflow = quantity >= MAX_ACTIVITY_ITEM_STACK
      || (!quantity && Object.keys(items).length >= MAX_ACTIVITY_ITEM_TYPES);
    if (!materialOverflow) items[materialId] = quantity + 1;
    const propIds = Array.from({ length: WORLD_BOX_FRAGMENTS }, () => pool[randomInt(pool.length)]!);
    const dustPropIds: string[] = [];
    for (const id of propIds) {
      const held = fragments[id] ?? 0;
      if (owned.has(id) || held >= WORLD_WORKSHOP.fragments) dustPropIds.push(id);
      else fragments[id] = held + 1;
    }
    const converted = dustPropIds.length + Number(materialOverflow);
    yield { materialId, materialOverflow, propIds, dustPropIds, dust: converted };
  }
}

function openBoxes({ wardrobe, activityItems, collection }: Snapshot, amount: number, all: boolean): Change {
  const items = { ...activityItems };
  const fragments = { ...collection.fragments };
  const draws = drawBoxes(wardrobe, items, fragments, amount);
  const drops = all ? undefined : Array.from(draws);
  const receipt = summarizeWorldBoxes(drops ?? draws);
  return {
    items, ...(drops ? { drops } : { receipt }),
    collection: {
      ...collection, boxes: collection.boxes - amount, opened: collection.opened + amount,
      lastDrops: drops ?? [], lastBulkReceipt: all ? receipt : null, fragments, dust: collection.dust + receipt.dust,
    },
  };
}

// Discoveries and legacy crafting share the same inventory as blueprints.
export function afterWardrobeChange(
  collection: WorldCollection, wardrobe: WorldWardrobe, op: NonNullable<WorldActivityMutation["wardrobe"]>,
): WorldCollection {
  if ("acquire" in op) {
    const fragments = { ...collection.fragments };
    let dust = collection.dust;
    for (const id of op.acquire) {
      if (!Object.hasOwn(fragments, id)) continue;
      dust += fragments[id]!;
      delete fragments[id];
    }
    return { ...collection, collected: wardrobe.owned.length, fragments, dust };
  }
  if (!op.target.startsWith("commodore:")) return collection;
  const key = op.target.slice("commodore:".length);
  if (!owner.safeParse(key).success) return collection;
  const reactions = { ...collection.reactions };
  // A replacement leaves at most one gift to acknowledge, even for a busy Commodore.
  if ("replace" in op) {
    const gift = !op.undo && Object.values(op.replace).find(id => !worldBasicProp(id));
    if (gift) reactions[key] = gift;
    else delete reactions[key];
  } else if (op.id && !worldBasicProp(op.id)) reactions[key] = op.id;
  else if (!Object.values(wardrobe.outfits[op.target] ?? {}).includes(reactions[key]!)) delete reactions[key];
  return { ...collection, reactions };
}

export function changeCollection(state: Snapshot, action: WorldCollectionAction): Change {
  const { wardrobe, activityItems, collection } = state;
  switch (action.kind) {
    case "sailing": {
      const { day, id } = action;
      const courses = worldSailings(day);
      if (day !== worldDay() || !courses.includes(id)) return { reason: "stale_collection" };
      const cleared = collection.sailings?.day === day ? collection.sailings.cleared : [];
      if (cleared.includes(id)) return { reason: "stale_collection" };
      // The third success and its box share the same atomic state write.
      const boxes = collection.boxes + Number(cleared.length + 1 === courses.length);
      return { collection: { ...collection, boxes, sailings: { day, cleared: [...cleared, id] } } };
    }
    case "openAll":
    case "open":
      if (action.opened !== collection.opened) return { reason: "stale_collection" };
      if (action.kind === "openAll" && action.count !== collection.boxes) return { reason: "stale_collection" };
      if (action.count > collection.boxes) return { reason: "insufficient_items" };
      return openBoxes(state, action.count, action.kind === "openAll");
    case "dive": {
      const { site, day } = action;
      if (day !== worldDay() || (collection.diveDays?.[site] ?? 0) >= day) return { reason: "stale_collection" };
      const { id, count: amount } = DIVE_REWARDS[site];
      const held = collection.fragments[id] ?? 0;
      const gained = wardrobe.owned.includes(id) ? 0 : Math.max(0, Math.min(amount, WORLD_WORKSHOP.fragments - held));
      return { collection: {
        ...collection,
        diveDays: { ...collection.diveDays, [site]: day },
        fragments: gained ? { ...collection.fragments, [id]: held + gained } : collection.fragments,
        dust: collection.dust + amount - gained,
      } };
    }
    case "exhibit":
      if (action.ids.some(id => !wardrobe.owned.includes(id))) return { reason: "not_owned" };
      return { collection: { ...collection, exhibits: action.ids } };
    case "reaction": {
      const { commodoreId, id, baseId } = action;
      const reactions = { ...collection.reactions };
      const pending = reactions[commodoreId];
      if (pending !== action.pending) return { reason: "stale_collection" };
      if (id) {
        if (!wardrobe.owned.includes(id) || !Object.values(wardrobe.outfits["commodore:" + commodoreId] ?? {}).includes(id)) return { reason: "not_owned" };
        reactions[commodoreId] = id;
      } else {
        delete reactions[commodoreId];
      }
      const tastes = { ...collection.tastes };
      if (!id && pending && baseId !== undefined) {
        const history = tastes[commodoreId] ?? {};
        const seen = new Set(history[baseId]);
        seen.add(pending);
        tastes[commodoreId] = { ...history, [baseId]: [...seen] };
      }
      return { collection: { ...collection, reactions, tastes } };
    }
    case "color":
      if (!wardrobe.owned.includes(action.id)) return { reason: "not_owned" };
      if (getWorldPropLevel(action.id, collection) < 2) return { reason: "collection_locked" };
      return { collection: { ...collection, colors: { ...collection.colors, [action.id]: action.color } } };
    case "upgrade":
    case "craft": {
      const { id } = action;
      if (action.kind === "upgrade" && getWorldPropLevel(id, collection) !== action.level) return { reason: "stale_collection" };
      if (action.kind === "craft" && wardrobe.owned.includes(id)) return { reason: "already_owned" };
      const cost = getWorldCollectionCost(id, state, action.kind);
      if (!cost) return { reason: "collection_locked" };
      if (!cost.available) return { reason: cost.missing.length || cost.dust > collection.dust ? "insufficient_items" : "collection_locked" };
      const result = applyWorldActivityMutation(activityItems, {}, {}, {
        wardrobe: action.kind === "craft" ? { acquire: [id] } : undefined,
        itemDeltas: cost.items.map(item => ({ id: item.id, delta: -Math.min(item.count, activityItems[item.id] ?? 0) })),
      }, wardrobe);
      if (!result.ok) return { reason: result.reason };
      const paid = { ...collection, dust: collection.dust - cost.dust };
      if (action.kind === "upgrade") {
        const levels = { ...collection.levels, [id]: action.level === 1 ? 2 as const : 3 as const };
        return { items: result.items, collection: { ...paid, levels } };
      }
      const fragments = { ...collection.fragments };
      delete fragments[id];
      return {
        items: result.items, wardrobe: result.wardrobe,
        collection: { ...paid, crafted: paid.crafted + 1, collected: result.wardrobe.owned.length, fragments },
      };
    }
  }
}
