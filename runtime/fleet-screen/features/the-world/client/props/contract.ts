import type { WorldPropSlot } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

export type { WorldWardrobe } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
export type PropTarget = "admiral" | `commodore:${string}` | `commanders:${string}`;
export type PropSlot = WorldPropSlot;
export type PropText = { ko: string; en: string };
export type PropRecord = {
  kind: "record";
  source?: "activity" | "fish" | "stamp" | "world";
  id: string;
  min?: number;
  max?: number;
};
export type PropUnlock =
  | PropRecord
  | { kind: "all"; conditions: readonly PropRecord[] }
  | { kind: "craft"; costs: readonly { id: string; count: number }[] }
  | { kind: "discover"; x: number; z: number; radius: number }
  | { kind: "complete" };
export interface WorldProp {
  readonly id: string;
  readonly slot: PropSlot;
  readonly name: PropText;
  readonly description: PropText;
  readonly hint: PropText;
  readonly rarity: "common" | "rare" | "epic" | "legendary";
  readonly unlock: PropUnlock;
  readonly model: string;
  readonly offset?: readonly [number, number, number];
  readonly scale?: number;
}
export interface WorldPropSet {
  readonly id: string;
  readonly name: PropText;
  readonly props: readonly WorldProp[];
}

export type {
  WorldBoxDrop, WorldCollection, WorldCollectionAction, WorldCollectionCost, WorldCollectionSnapshot, WorldPropLevel,
} from "@fleet-console/protocol/features/the-world/shared/world-collection";
