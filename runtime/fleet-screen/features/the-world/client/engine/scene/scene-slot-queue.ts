/** `.glb` 슬롯 배치 대기열과 슬롯별 목표 높이. */

import type { InstancedSlotTransform, WorldModelSlot } from "../world-asset-registry.js";
import type { SceneContext } from "./scene-context.js";

// ─── InstancedBucketBuilder & GLB 인스탠싱 기반 고디테일 오브젝트 빌더 ───────────

export const INSTANCED_SLOT_TARGET_HEIGHTS: Partial<Record<WorldModelSlot, number>> = {
  "tree-oak": 3.65,
  "tree-pine": 4.15,
  "tree-blossom": 3.55,
  "tree-maple": 3.70,
  "tree-snow-pine": 4.25,
  bush: 0.92,
  streetlamp: 3.05,
  "district-tier0": 1.92,
  "district-tier1": 2.15,
  "district-tier1-b": 2.25,
  "district-tier1-c": 2.20,
  "district-tier2": 3.10,
  "district-tier2-b": 3.15,
  "district-tier2-c": 3.05,
  "district-tier3": 4.15,
  "district-tier3-b": 4.25,
  "district-tier3-c": 4.10,
  "district-tier4": 5.75,
  "district-tier4-b": 5.75,
  "district-tier4-c": 5.65,
  "district-tier5": 5.60,
  "district-tier5-b": 5.85,
  "district-tier5-c": 5.65,
  "village-gate-wood": 3.40,
  "village-gate-stone": 3.90,
  "village-signpost": 1.88,
  "river-rock": 0.52,
  reeds: 1.12,
  lilypad: 0.19,
  flowerbed: 0.62,
  bench: 0.72,
  "lantern-arch": 3.15,
  "trophy-statue": 2.45,
  "plaza-pergola": 3.20,
  "road-milestone": 1.42,
  "tree-birch": 3.55,
  "tree-cypress": 4.05,
  "mossy-boulder": 1.24,
  "wildflower-cluster": 0.82,
  "tree-willow": 3.65,
  "stepping-stones": 0.36,
  "foothill-crag": 3.60,
  "ruin-arch": 3.30,
  "fallen-log": 0.84,
  "fern-cluster": 0.78,
  "hay-bale": 1.05,
};

export function queueInstancedSlot(ctx: SceneContext, slot: WorldModelSlot, tf: InstancedSlotTransform): void {
  let list = ctx.lod.instancedSlotQueues.get(slot);
  if (!list) {
    list = [];
    ctx.lod.instancedSlotQueues.set(slot, list);
  }
  list.push(tf);
}
