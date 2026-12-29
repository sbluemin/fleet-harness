import type { OutfitProp, PropText } from "../../../character/props/contract.js";

export type { PropSlot, PropText } from "../../../character/props/contract.js";
export type { WorldWardrobe } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
export type PropTarget = "admiral" | `commodore:${string}` | `commanders:${string}`;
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
/** 의상을 얻는 방법과 그 안내. 의상마다 하나씩 있어야 한다. */
export interface PropUnlockRule {
  readonly hint: PropText;
  /** 이 활동 기록이 생길 때까지 조건과 위치 대신 보여 줄 단서. */
  readonly riddle?: { readonly until: string; readonly text: PropText };
  readonly unlock: PropUnlock;
}
export type PropUnlocks = Readonly<Record<string, PropUnlockRule>>;

export type WorldProp = OutfitProp & PropUnlockRule;
export interface WorldPropSet {
  readonly id: string;
  readonly name: PropText;
  readonly props: readonly WorldProp[];
}

export type {
  WorldBoxDrop, WorldBoxReceipt, WorldCollection, WorldCollectionAction, WorldCollectionCost, WorldCollectionSnapshot, WorldPropLevel,
} from "@fleet-console/protocol/features/the-world/shared/world-collection";
