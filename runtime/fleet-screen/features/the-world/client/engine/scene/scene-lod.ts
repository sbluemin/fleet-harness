/** `.glb` 슬롯 대기열, 공간 청크 인스턴싱, 거리별 LOD. */

import type { BufferGeometry, InstancedMesh } from "three";

import {
  type InstancedSlotPrewarm,
  type InstancedSlotTransform,
  VILLAGE_KIT_SLOTS,
  type WorldModelSlot,
} from "../world-asset-registry.js";
import type { SceneContext } from "./scene-context.js";
import {
  applyCustomizerClearanceForGroup,
  CUSTOMIZER_CLEAR_GLB_SLOTS,
  CUSTOMIZER_CLEAR_LOW_PROP_SLOTS,
  CUSTOMIZER_CLEAR_TALL_PROP_SLOTS,
  type CustomizerClearMode,
  type CustomizerGlbClearGroup,
} from "./scene-customizer-clearance.js";
import { hideOverlappingStaticPropsForMesh } from "./scene-dynamic-layers.js";
import { type FoliageLayer, streamFoliage } from "./scene-foliage-tiles.js";
import { updateInstanceRanges } from "./scene-instance-range.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { INSTANCED_SLOT_TARGET_HEIGHTS } from "./scene-slot-queue.js";

interface LodInstancedEntry {
  readonly mesh: InstancedMesh;
  readonly category: "micro" | "tree" | "structure";
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
  readonly baseCastShadow: boolean;
  readonly detail: SlotDetail | null;
}

interface SlotDetail {
  readonly positions: readonly InstancedSlotTransform[];
  readonly ranges: Map<BufferGeometry, number>;
  near: boolean | undefined;
}

/** GLB 인덱스의 앞부분만 그리면 실루엣은 남고 작은 장식은 빠진다.
 * 같은 슬롯의 구획과 재질이 거리 판정을 공유한다. 한 곳이라도 가까우면 전부 그린다. */
function updateSlotDetail(detail: SlotDetail, camX: number, camZ: number): void {
  const limitSq = detail.near === false ? 30 * 30 : 34 * 34;
  let near = false;
  for (const { x, z } of detail.positions) {
    if ((x - camX) ** 2 + (z - camZ) ** 2 < limitSq) {
      near = true;
      break;
    }
  }
  if (detail.near === near) return;
  detail.near = near;
  for (const [geometry, farIndexCount] of detail.ranges) geometry.setDrawRange(0, near ? Infinity : farIndexCount);
}

export interface LodState {
  instancedSlotQueues: Map<WorldModelSlot, InstancedSlotTransform[]>;
  lastPlacedModelSamples: Record<string, readonly { readonly x: number; readonly z: number }[]>;
  lodInstancedMeshes: LodInstancedEntry[];
  lastLodCamX: number;
  lastLodCamZ: number;
  lastLodFlying: boolean;
  lodFrameTick: number;
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initLodState(ctx: SceneContext): void {
  ctx.lod.instancedSlotQueues = new Map<WorldModelSlot, InstancedSlotTransform[]>();
  ctx.lod.lastPlacedModelSamples = {};
  ctx.lod.lodInstancedMeshes = [];
  ctx.lod.lastLodCamX = Number.NaN;
  ctx.lod.lastLodCamZ = Number.NaN;
  ctx.lod.lastLodFlying = false;
  ctx.lod.lodFrameTick = 0;
}

/** 마을 구성이 바뀔 때 새로 등장할 수 있는 모델. 배치할 때와 같은 그림자·지붕색 변형으로 준비한다. */
const VILLAGE_SLOT_PREWARMS: readonly InstancedSlotPrewarm[] = [
  ...([
    "village-gate-wood", "village-gate-stone", "village-signpost", "pavilion", "district-tier0",
    "district-tier1", "district-tier1-b", "district-tier1-c",
    "district-tier2", "district-tier2-b", "district-tier2-c",
    "district-tier3", "district-tier3-b", "district-tier3-c",
    "district-tier4", "district-tier4-b", "district-tier4-c",
    "district-tier5", "district-tier5-b", "district-tier5-c",
  ] as const).map((slot) => ({ slot, castShadow: true, receiveShadow: true, roofTinted: true })),
  { slot: "trophy-statue", castShadow: true, receiveShadow: true, roofTinted: false },
  ...(["village-post", "village-wall", "village-yard", "village-woodpile", "village-lantern"] as const)
    .map((slot) => ({ slot, castShadow: true, receiveShadow: true, roofTinted: slot === "village-woodpile" })),
  ...([
    "village-crown", "village-fence", "village-flag", "village-medallion", "village-garden", "village-bed",
    "village-tuft", "village-ivy",
  ] as const).map((slot) => ({ slot, castShadow: false, receiveShadow: true, roofTinted: slot === "village-crown" })),
  { slot: "campfire", castShadow: false, receiveShadow: true, roofTinted: false },
];

export function prewarmVillageSlots(ctx: SceneContext): Promise<void> {
  return ctx.core.assetRegistry.prewarmInstancedSlots(VILLAGE_SLOT_PREWARMS);
}

/** 대기열에 쌓인 `.glb` 슬롯을 공간 청크로 인스턴싱하고 거리 LOD에 등록한다. */
export function mountInstancedGlbSlots(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { customizerGlbClearGroups } = ctx.customizer;
  const { lodInstancedMeshes } = ctx.lod;
  const { worldEpochGroup } = pass;

  // 4b. Blender `.glb` 공간 청크 인스탠싱 + 거리 LOD 등록 (176m 전역 프러스텀·거리·그림자 LOD)
  const NO_SHADOW_CAST_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
    "lilypad",
    "reeds",
    "river-rock",
    "bush",
    "bench",
    "village-signpost",
    "campfire",
    "road-milestone",
    "wildflower-cluster",
    "fallen-log",
    "mossy-boulder",
    "fern-cluster",
    "hay-bale",
    "village-crown",
    "village-fence",
    "village-flag",
    "village-medallion",
    "village-garden",
    "village-bed",
    "village-tuft",
    "village-ivy",
  ]);
  const TREE_LOD_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
    "tree-oak",
    "tree-pine",
    "tree-blossom",
    "tree-maple",
    "tree-snow-pine",
    "tree-birch",
    "tree-cypress",
    "tree-willow",
  ]);
  const PRESERVE_ORIGIN_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
    "fishing-dock",
    ...VILLAGE_KIT_SLOTS,
  ]);
  const placedModelSamples: Record<string, { readonly x: number; readonly z: number }[]> = {};
  for (const [slot, transforms] of ctx.lod.instancedSlotQueues) {
    placedModelSamples[slot] = transforms.slice(0, 8).map((tf) => ({
      x: Math.round(tf.x * 100) / 100,
      z: Math.round(tf.z * 100) / 100,
    }));
    const lodCategory: "micro" | "tree" | "structure" =
      NO_SHADOW_CAST_SLOTS.has(slot)
        ? "micro"
        : TREE_LOD_SLOTS.has(slot)
          ? "tree"
          : "structure";
    const chunkSize = lodCategory === "structure" ? 128 : lodCategory === "tree" ? 96 : 88;
    const INITIAL_REVEAL_NEARBY_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
      "bench",
      "streetlamp",
      "plaza-pergola",
      "bridge",
      "village-signpost",
      "signpost",
    ]);
    const isNearbyInitialStructure =
      INITIAL_REVEAL_NEARBY_SLOTS.has(slot)
      || (slot.startsWith("district-tier") && transforms.some((tf) => Math.hypot(tf.x, tf.z) <= 58));
    assetRegistry.mountInstancedSlot({
      slot,
      container: slot === "lilypad" && ctx.water.lilypadGroup ? ctx.water.lilypadGroup : worldEpochGroup,
      transforms,
      targetHeight: INSTANCED_SLOT_TARGET_HEIGHTS[slot],
      preserveOrigin: PRESERVE_ORIGIN_SLOTS.has(slot),
      castShadow: !NO_SHADOW_CAST_SLOTS.has(slot),
      receiveShadow: true,
      chunkSize,
      requiredForInitialReveal: isNearbyInitialStructure,
      onMounted: (meshes) => {
        const custClearMode: CustomizerClearMode | null = CUSTOMIZER_CLEAR_GLB_SLOTS.has(slot)
          ? "foliage"
          : CUSTOMIZER_CLEAR_TALL_PROP_SLOTS.has(slot)
            ? "tallProp"
            : CUSTOMIZER_CLEAR_LOW_PROP_SLOTS.has(slot)
              ? "lowProp"
              : null;
        const chunkBuckets = custClearMode
          ? new Map<string, { meshes: InstancedMesh[]; cx: number; cz: number; radius: number }>()
          : null;
        const ranges = new Map<BufferGeometry, number>();
        for (const { geometry } of meshes) {
          const count = geometry.userData["farIndexCount"];
          if (typeof count === "number" && count > 0 && count % 3 === 0 && count < (geometry.index?.count ?? 0)) {
            ranges.set(geometry, count);
          }
        }
        for (let mi = 0; mi < meshes.length; mi += 1) {
          const m = meshes[mi]!;
          m.updateMatrix();
          m.updateMatrixWorld(true);
          m.matrixAutoUpdate = false;
          const cx = Number(m.userData["chunkCenterX"] ?? 0);
          const cz = Number(m.userData["chunkCenterZ"] ?? 0);
          const radius = Number(m.userData["chunkRadius"] ?? 32);
          lodInstancedMeshes.push({
            detail: mi === 0 && ranges.size ? { positions: transforms, ranges, near: undefined } : null,
            mesh: m,
            category: lodCategory,
            cx,
            cz,
            radius,
            baseCastShadow: Boolean(m.userData["baseCastShadow"]),
          });
          if (lodCategory !== "structure") {
            hideOverlappingStaticPropsForMesh(ctx, m);
          }
          if (chunkBuckets) {
            const cKey = `${cx.toFixed(2)}|${cz.toFixed(2)}|${m.count}`;
            let bucket = chunkBuckets.get(cKey);
            if (!bucket) {
              bucket = { meshes: [], cx, cz, radius };
              chunkBuckets.set(cKey, bucket);
            }
            bucket.meshes.push(m);
            if (radius > bucket.radius) bucket.radius = radius;
          }
        }
        if (chunkBuckets && custClearMode) {
          for (const bucket of chunkBuckets.values()) {
            const custGroup: CustomizerGlbClearGroup = {
              meshes: bucket.meshes,
              cx: bucket.cx,
              cz: bucket.cz,
              radius: bucket.radius,
              mode: custClearMode,
            };
            customizerGlbClearGroups.push(custGroup);
            if (ctx.customizer.customizerGlbClearActive) {
              applyCustomizerClearanceForGroup(ctx, custGroup);
            }
          }
        }
        ctx.lod.lastLodCamX = Number.NaN;
      },
    });
  }
  ctx.lod.lastPlacedModelSamples = placedModelSamples;
}

interface FoliageLod {
  /** 이 거리까지 가까운 모델을 끼운다. 구획 중심까지 재므로 구획 반폭보다 커야 발밑이 늘 가까운 모델이다. */
  readonly detail: number;
  /** 이 거리까지 `near` 비율로, `mid` 거리까지 `far` 비율로 그리고 그 밖은 숨긴다. */
  readonly full: number;
  readonly mid: number;
  readonly near: number;
  readonly far: number;
}

const GRASS_LOD_GROUND: FoliageLod = { detail: 34, full: 76, mid: 114, near: 1, far: 0.55 };
const GRASS_LOD_FLYING: FoliageLod = { detail: 0, full: 42, mid: 66, near: 0.28, far: 0.14 };
const FLOWER_LOD_GROUND: FoliageLod = { detail: 44, full: 68, mid: 102, near: 1, far: 0.45 };
const FLOWER_LOD_FLYING: FoliageLod = { detail: 0, full: 38, mid: 58, near: 0.30, far: 0.15 };

function applyFoliageLod(layer: FoliageLayer, camX: number, camZ: number, lod: FoliageLod): void {
  for (let i = 0; i < layer.slots.length; i += 1) {
    const { mesh, fullCount, centerX, centerZ } = layer.slots[i]!;
    const dx = centerX - camX;
    const dz = centerZ - camZ;
    const dSq = dx * dx + dz * dz;
    mesh.visible = fullCount > 0 && dSq <= lod.mid * lod.mid;
    if (!mesh.visible) continue;
    mesh.count = Math.max(1, Math.floor(fullCount * (dSq <= lod.full * lod.full ? lod.near : lod.far)));
    mesh.geometry = dSq <= lod.detail * lod.detail ? layer.geometry : layer.farGeometry;
  }
}

function applyFoliageLods(ctx: SceneContext, camX: number, camZ: number, isFlying: boolean): void {
  applyFoliageLod(ctx.vegetation.grassTiles, camX, camZ, isFlying ? GRASS_LOD_FLYING : GRASS_LOD_GROUND);
  applyFoliageLod(ctx.vegetation.flowerTiles, camX, camZ, isFlying ? FLOWER_LOD_FLYING : FLOWER_LOD_GROUND);
}

export function applySceneLod(ctx: SceneContext, camX: number, camZ: number, flightAlt: number): void {
  const { flowerTiles, grassTiles } = ctx.vegetation;
  const { lodInstancedMeshes } = ctx.lod;
  updateInstanceRanges(ctx, camX, camZ);
  const grassChanged = streamFoliage(grassTiles, camX, camZ);
  const flowersChanged = streamFoliage(flowerTiles, camX, camZ);
  ctx.lod.lodFrameTick += 1;
  const isFlying = flightAlt > 5.0;
  const movedSq =
    (camX - ctx.lod.lastLodCamX) * (camX - ctx.lod.lastLodCamX)
    + (camZ - ctx.lod.lastLodCamZ) * (camZ - ctx.lod.lastLodCamZ);
  if (
    Number.isFinite(ctx.lod.lastLodCamX)
    && isFlying === ctx.lod.lastLodFlying
    && (movedSq < 0.04 || (movedSq < 2.25 && ctx.lod.lodFrameTick % 4 !== 0))
  ) {
    // 새로 담긴 구획만 직전 판정 기준으로 켠다.
    if (grassChanged || flowersChanged) applyFoliageLods(ctx, ctx.lod.lastLodCamX, ctx.lod.lastLodCamZ, isFlying);
    return;
  }
  ctx.lod.lastLodCamX = camX;
  ctx.lod.lastLodCamZ = camZ;
  ctx.lod.lastLodFlying = isFlying;

  // 1) 풀잎·들꽃 구획 거리·밀도 LOD (지상: 근거리 100% 풍성, 중거리 감축, 원거리 숨김 / 비행: 고고도 초경량)
  applyFoliageLods(ctx, camX, camZ, isFlying);

  // 2) 공간 청크 인스탠스 GLB 거리·그림자 LOD (신규 11종 + 기존 수목·소품·건물 통합 적용)
  const microMaxDist = isFlying ? 78 : 110;
  const treeShadowDist = isFlying ? 70 : 88;
  const treeMaxDist = isFlying ? 220 : 250;
  const structShadowDist = isFlying ? 76 : 98;
  for (let i = 0; i < lodInstancedMeshes.length; i += 1) {
    const entry = lodInstancedMeshes[i]!;
    const dist = Math.hypot(entry.cx - camX, entry.cz - camZ) - entry.radius;
    if (entry.detail) updateSlotDetail(entry.detail, camX, camZ);
    if (entry.category === "micro") {
      entry.mesh.visible = dist <= microMaxDist;
      entry.mesh.castShadow = false;
    } else if (entry.category === "tree") {
      entry.mesh.visible = dist <= treeMaxDist;
      entry.mesh.castShadow = entry.baseCastShadow && dist <= treeShadowDist;
    } else {
      entry.mesh.visible = true;
      entry.mesh.castShadow = entry.baseCastShadow && dist <= structShadowDist;
    }
  }
}
