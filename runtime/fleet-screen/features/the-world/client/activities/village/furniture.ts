import type { WorldVillageSpec } from "../../../shared/world-types.js";
import { PLAZA } from "../../engine/plaza-layout.js";
import type { VillageField } from "../../engine/scene/village-field.js";
import type { WorldActivityStorage, WorldActivityStorageReader } from "../activity-contract.js";

export const plans = [
  { model: "Bench", ko: "벤치", en: "Bench", radius: 1.12, item: "drift:driftwood", material: ["바닷바람 유목", "Driftwood"] },
  { model: "Lamp", ko: "가로등", en: "Lamp", radius: .42, item: "shell:scallop", material: ["부채가리비", "Scallop"] },
  { model: "Planter", ko: "화단", en: "Planter", radius: .95, item: "bath_salt:yuzu", material: ["유자 입욕제", "Yuzu salt"] },
  { model: "Cart", ko: "간식 수레", en: "Snack cart", radius: 1.18, item: "mushroom:amber", material: ["황금 단풍버섯", "Golden Chanterelle"] },
] as const;

export interface Lot {
  id: string;
  label: string;
  x: number;
  z: number;
  radius: number;
}

export const capacity = 10;
export type Placed = { kind: number; x: number; z: number; turn: number };

export function lots(villages: readonly WorldVillageSpec[], en: boolean): Lot[] {
  return [{ ...PLAZA.warp, id: "village:plaza", radius: 27, label: en ? "Plaza" : "광장" }, ...villages];
}

export function inside(lot: Lot, x: number, z: number, radius: number) {
  return Math.hypot(lot.x - x, lot.z - z) <= lot.radius - radius;
}

// 마을 중심에서 10cm 단위로 저장해 울타리가 옮겨 가도 가구가 따라간다.
export function placed(lot: Lot, store: WorldActivityStorageReader): Placed[] | null {
  const raw = store.getNote(lot.id);
  if (!raw) return [];
  const result: Placed[] = [];
  for (const line of raw.split("|")) {
    if (!/^[0-3],-?\d{1,3},-?\d{1,3},[0-3]$/.test(line)) return null;
    const [kind, x, z, turn] = line.split(",").map(Number) as [number, number, number, number];
    result.push({ kind, x: lot.x + x / 10, z: lot.z + z / 10, turn });
  }
  return result.length <= capacity ? result : null;
}

export function updateLot(lot: Lot, store: WorldActivityStorage, keep: Placed[], edits: Placed[], refund: boolean) {
  const value = keep.map(p => [p.kind, Math.round((p.x - lot.x) * 10), Math.round((p.z - lot.z) * 10), p.turn].join(",")).join("|");
  return store.mutate({
    noteOps: [{ id: lot.id, value: value || null, expected: store.getNote(lot.id) }],
    itemDeltas: edits.map(p => ({ id: plans[p.kind]!.item, delta: refund ? 1 : -1 })),
  });
}

export function fits(field: VillageField, lot: Lot, p: Placed) {
  const r = plans[p.kind]!.radius;
  return inside(lot, p.x, p.z, r) && field.canBuild(p.x, p.z, r);
}
