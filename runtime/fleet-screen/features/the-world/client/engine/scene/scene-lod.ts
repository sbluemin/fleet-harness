/** `.glb` 슬롯 대기열, 공간 청크 인스턴싱, 거리별 LOD. */

import type { InstancedMesh } from "three";

import type { InstancedSlotTransform, WorldModelSlot } from "../world-asset-registry.js";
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
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { INSTANCED_SLOT_TARGET_HEIGHTS } from "./scene-slot-queue.js";

interface LodInstancedEntry {
  readonly mesh: InstancedMesh;
  readonly category: "micro" | "tree" | "structure";
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
  readonly baseCastShadow: boolean;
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
    "flowerbed",
    "grass-tuft",
    "bush",
    "bench",
    "village-signpost",
    "campfire",
    "road-milestone",
    "wildflower-cluster",
    "stepping-stones",
    "fallen-log",
    "mossy-boulder",
    "fern-cluster",
    "hay-bale",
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
        for (let mi = 0; mi < meshes.length; mi += 1) {
          const m = meshes[mi]!;
          m.updateMatrix();
          m.updateMatrixWorld(true);
          m.matrixAutoUpdate = false;
          const cx = Number(m.userData["chunkCenterX"] ?? 0);
          const cz = Number(m.userData["chunkCenterZ"] ?? 0);
          const radius = Number(m.userData["chunkRadius"] ?? 32);
          lodInstancedMeshes.push({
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

export function applySceneLod(ctx: SceneContext, camX: number, camZ: number, flightAlt: number): void {
  const {
    flowerChunkCentersX, flowerChunkCentersZ, flowerChunkFullCounts, flowerChunks, grassChunkCentersX,
    grassChunkCentersZ, grassChunkFullCounts, grassChunks,
  } = ctx.vegetation;
  const { lodInstancedMeshes } = ctx.lod;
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
    return;
  }
  ctx.lod.lastLodCamX = camX;
  ctx.lod.lastLodCamZ = camZ;
  ctx.lod.lastLodFlying = isFlying;

  // 1) 8×8 잔디 청크 거리·밀도 LOD (지상: 근거리 100% 풍성, 중거리 55%, 원거리 숨김 / 비행: 고고도 초경량)
  const grassFullSq = isFlying ? 42 * 42 : 76 * 76;
  const grassMidSq = isFlying ? 66 * 66 : 114 * 114;
  for (let ci = 0; ci < grassChunks.length; ci += 1) {
    const full = grassChunkFullCounts[ci]!;
    const chunk = grassChunks[ci]!;
    if (full <= 0) {
      chunk.visible = false;
      continue;
    }
    const dx = grassChunkCentersX[ci]! - camX;
    const dz = grassChunkCentersZ[ci]! - camZ;
    const dSq = dx * dx + dz * dz;
    if (dSq > grassMidSq) {
      chunk.visible = false;
    } else if (dSq <= grassFullSq) {
      chunk.visible = true;
      chunk.count = isFlying ? Math.max(1, Math.floor(full * 0.28)) : full;
    } else {
      chunk.visible = true;
      chunk.count = Math.max(1, Math.floor(full * (isFlying ? 0.14 : 0.55)));
    }
  }

  // 2) 6×6 들꽃 청크 거리·밀도 LOD
  const flowerFullSq = isFlying ? 38 * 38 : 68 * 68;
  const flowerMidSq = isFlying ? 58 * 58 : 102 * 102;
  for (let ci = 0; ci < flowerChunks.length; ci += 1) {
    const full = flowerChunkFullCounts[ci]!;
    const chunk = flowerChunks[ci]!;
    if (full <= 0) {
      chunk.visible = false;
      continue;
    }
    const dx = flowerChunkCentersX[ci]! - camX;
    const dz = flowerChunkCentersZ[ci]! - camZ;
    const dSq = dx * dx + dz * dz;
    if (dSq > flowerMidSq) {
      chunk.visible = false;
    } else if (dSq <= flowerFullSq) {
      chunk.visible = true;
      chunk.count = isFlying ? Math.max(1, Math.floor(full * 0.30)) : full;
    } else {
      chunk.visible = true;
      chunk.count = Math.max(1, Math.floor(full * (isFlying ? 0.15 : 0.45)));
    }
  }

  // 3) 공간 청크 인스탠스 GLB 거리·그림자 LOD (신규 11종 + 기존 수목·소품·건물 통합 적용)
  const microMaxDist = isFlying ? 78 : 110;
  const treeShadowDist = isFlying ? 70 : 88;
  const treeMaxDist = isFlying ? 220 : 250;
  const structShadowDist = isFlying ? 76 : 98;
  for (let i = 0; i < lodInstancedMeshes.length; i += 1) {
    const entry = lodInstancedMeshes[i]!;
    const dist = Math.hypot(entry.cx - camX, entry.cz - camZ) - entry.radius;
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
