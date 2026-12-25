/** 외형 꾸미기 클로즈업에서 시야를 가리는 식생·소품을 걷어내는 처리. */

import type { BufferGeometry, InstancedMesh, Material, MaterialEventMap, Object3D } from "three";

import type { WorldModelSlot } from "../world-asset-registry.js";
import type { SceneContext } from "./scene-context.js";
import { markPropBatchesDirty } from "./scene-prop-batches.js";

// 외형 꾸미기 클로즈업 시 제독·카메라 시야를 관통하는 3D GLB 식생 및 근접 비수목 소품(가로등·표지판 등) 일시 숨김·복원 상태
export type CustomizerClearMode = "foliage" | "lowProp" | "tallProp";

export interface CustomizerGlbClearGroup {
  readonly meshes: readonly InstancedMesh[];
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
  readonly mode: CustomizerClearMode;
}

export interface CustomizerClearableObject {
  readonly obj: Object3D;
  readonly x: number;
  readonly z: number;
  readonly mode: CustomizerClearMode;
  readonly ownerId?: string | undefined;
}

export interface CustomizerState {
  customizerGlbClearGroups: CustomizerGlbClearGroup[];
  customizerHiddenGlbMatrices: Map<InstancedMesh<BufferGeometry, Material<MaterialEventMap> | Material<MaterialEventMap>[]>, Map<number, Float32Array<ArrayBufferLike>>>;
  customizerClearableObjects: CustomizerClearableObject[];
  customizerHiddenObjects: Map<Object3D, boolean>;
  customizerGlbClearActive: boolean;
  customizerGlbSubjX: number;
  customizerGlbSubjZ: number;
  customizerGlbCamX: number;
  customizerGlbCamZ: number;
}

export const CUSTOMIZER_CLEAR_GLB_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
  "fern-cluster",
  "wildflower-cluster",
  "grass-tuft",
  "bush",
  "reeds",
]);

export const CUSTOMIZER_CLEAR_TALL_PROP_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
  "streetlamp",
  "village-signpost",
  "signpost",
  "road-milestone",
  "lantern-arch",
]);

export const CUSTOMIZER_CLEAR_LOW_PROP_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
  "bench",
  "hay-bale",
  "mossy-boulder",
  "fallen-log",
]);

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initCustomizerState(ctx: SceneContext): void {
  ctx.customizer.customizerGlbClearGroups = [];
  ctx.customizer.customizerHiddenGlbMatrices = new Map<InstancedMesh, Map<number, Float32Array>>();
  ctx.customizer.customizerClearableObjects = [];
  ctx.customizer.customizerHiddenObjects = new Map<Object3D, boolean>();
  ctx.customizer.customizerGlbClearActive = false;
  ctx.customizer.customizerGlbSubjX = 0;
  ctx.customizer.customizerGlbSubjZ = 0;
  ctx.customizer.customizerGlbCamX = 0;
  ctx.customizer.customizerGlbCamZ = 0;
}

export function isPointInCustomizerClearance(
  px: number,
  pz: number,
  subjX: number,
  subjZ: number,
  camX: number,
  camZ: number,
  mode: CustomizerClearMode = "foliage",
): boolean {
  const subjR = mode === "tallProp" ? 3.25 : mode === "lowProp" ? 1.80 : 1.65;
  const corrR = mode === "tallProp" ? 2.35 : mode === "lowProp" ? 1.75 : 1.65;
  const minT = mode === "tallProp" ? -0.45 : mode === "lowProp" ? -0.10 : 0.0;
  const maxT = mode === "tallProp" ? 1.40 : 1.35;
  const dSubjX = px - subjX;
  const dSubjZ = pz - subjZ;
  // 3D GLB 식생 및 근접 가로등·표지판 등 차폐 소품을 제독 주변 반경과 제독–카메라 시선 통로에서 여유 있게 비움
  if (dSubjX * dSubjX + dSubjZ * dSubjZ <= subjR * subjR) return true;
  const segX = camX - subjX;
  const segZ = camZ - subjZ;
  const segLenSq = segX * segX + segZ * segZ;
  if (segLenSq < 1e-4) return false;
  const projT = Math.max(minT, Math.min(maxT, (dSubjX * segX + dSubjZ * segZ) / segLenSq));
  const closeX = subjX + segX * projT;
  const closeZ = subjZ + segZ * projT;
  const dCorrX = px - closeX;
  const dCorrZ = pz - closeZ;
  return dCorrX * dCorrX + dCorrZ * dCorrZ <= corrR * corrR;
}

export function applyCustomizerClearanceForObject(ctx: SceneContext, item: CustomizerClearableObject): void {
  const { customizerHiddenObjects } = ctx.customizer;
  const shouldHide =
    ctx.customizer.customizerGlbClearActive
    && isPointInCustomizerClearance(
      item.x,
      item.z,
      ctx.customizer.customizerGlbSubjX,
      ctx.customizer.customizerGlbSubjZ,
      ctx.customizer.customizerGlbCamX,
      ctx.customizer.customizerGlbCamZ,
      item.mode,
    );
  if (shouldHide) {
    if (!customizerHiddenObjects.has(item.obj)) {
      customizerHiddenObjects.set(item.obj, item.obj.visible);
      item.obj.visible = false;
      markPropBatchesDirty(ctx);
    }
  } else if (customizerHiddenObjects.has(item.obj)) {
    const origVisible = customizerHiddenObjects.get(item.obj) ?? true;
    item.obj.visible = origVisible;
    customizerHiddenObjects.delete(item.obj);
    markPropBatchesDirty(ctx);
  }
}

function restoreAllCustomizerHiddenGlbFoliage(ctx: SceneContext): void {
  const { hiddenStaticPropMatrices, tmpHideMat } = ctx.dynamicLayers;
  const { customizerHiddenGlbMatrices, customizerHiddenObjects } = ctx.customizer;
  for (const [mesh, savedMap] of [...customizerHiddenGlbMatrices.entries()]) {
    const outpostHidden = hiddenStaticPropMatrices.get(mesh);
    let dirty = false;
    for (const [idx, origElements] of savedMap.entries()) {
      if (outpostHidden?.has(idx)) continue;
      tmpHideMat.fromArray(origElements);
      mesh.setMatrixAt(idx, tmpHideMat);
      dirty = true;
    }
    if (dirty) mesh.instanceMatrix.needsUpdate = true;
  }
  customizerHiddenGlbMatrices.clear();
  for (const [obj, origVisible] of [...customizerHiddenObjects.entries()]) {
    obj.visible = origVisible;
  }
  if (customizerHiddenObjects.size > 0) markPropBatchesDirty(ctx);
  customizerHiddenObjects.clear();
}

export function applyCustomizerClearanceForGroup(ctx: SceneContext, entry: CustomizerGlbClearGroup): void {
  const { hiddenStaticPropMatrices, tmpHideMat, tmpHideZeroMat } = ctx.dynamicLayers;
  const { customizerHiddenGlbMatrices } = ctx.customizer;
  const meshes = entry.meshes;
  if (meshes.length === 0) return;
  const count = meshes[0]!.count;
  if (count <= 0) return;
  const dirtyMeshes = new Set<InstancedMesh>();

  // 1) 기존에 숨김 처리됐으나 현재 시야 반경 밖으로 벗어난 인스턴스를 서브메시 일괄 복원
  const previouslyHiddenIndices = new Set<number>();
  for (let mi = 0; mi < meshes.length; mi += 1) {
    const savedMap = customizerHiddenGlbMatrices.get(meshes[mi]!);
    if (!savedMap) continue;
    for (const idx of savedMap.keys()) previouslyHiddenIndices.add(idx);
  }

  if (previouslyHiddenIndices.size > 0) {
    for (const idx of previouslyHiddenIndices) {
      let stillBlocked = false;
      if (ctx.customizer.customizerGlbClearActive) {
        for (let mi = 0; mi < meshes.length; mi += 1) {
          const mesh = meshes[mi]!;
          const origElements = customizerHiddenGlbMatrices.get(mesh)?.get(idx);
          let px: number;
          let pz: number;
          if (origElements) {
            px = origElements[12]!;
            pz = origElements[14]!;
          } else {
            mesh.getMatrixAt(idx, tmpHideMat);
            px = tmpHideMat.elements[12]!;
            pz = tmpHideMat.elements[14]!;
          }
          if (
            isPointInCustomizerClearance(
              px,
              pz,
              ctx.customizer.customizerGlbSubjX,
              ctx.customizer.customizerGlbSubjZ,
              ctx.customizer.customizerGlbCamX,
              ctx.customizer.customizerGlbCamZ,
              entry.mode,
            )
          ) {
            stillBlocked = true;
            break;
          }
        }
      }
      if (!stillBlocked) {
        for (let mi = 0; mi < meshes.length; mi += 1) {
          const mesh = meshes[mi]!;
          const savedMap = customizerHiddenGlbMatrices.get(mesh);
          const origElements = savedMap?.get(idx);
          if (!savedMap || !origElements) continue;
          const outpostHidden = hiddenStaticPropMatrices.get(mesh);
          if (!outpostHidden?.has(idx)) {
            tmpHideMat.fromArray(origElements);
            mesh.setMatrixAt(idx, tmpHideMat);
            dirtyMeshes.add(mesh);
          }
          savedMap.delete(idx);
          if (savedMap.size === 0) customizerHiddenGlbMatrices.delete(mesh);
        }
      }
    }
  }

  // 2) 활성 클로즈업 반경·시선 통로 안쪽 3D GLB 식생·가로등·표지판 서브메시 원자적 일시 숨김
  if (ctx.customizer.customizerGlbClearActive) {
    const midX = (ctx.customizer.customizerGlbSubjX + ctx.customizer.customizerGlbCamX) * 0.5;
    const midZ = (ctx.customizer.customizerGlbSubjZ + ctx.customizer.customizerGlbCamZ) * 0.5;
    const halfSpan = Math.hypot(ctx.customizer.customizerGlbCamX - ctx.customizer.customizerGlbSubjX, ctx.customizer.customizerGlbCamZ - ctx.customizer.customizerGlbSubjZ) * 0.75;
    const chunkReach = entry.radius + halfSpan + 4.8;
    const cdx = entry.cx - midX;
    const cdz = entry.cz - midZ;
    if (cdx * cdx + cdz * cdz <= chunkReach * chunkReach) {
      for (let i = 0; i < count; i += 1) {
        if (previouslyHiddenIndices.has(i)) continue;
        let hitsClearance = false;
        for (let mi = 0; mi < meshes.length; mi += 1) {
          const mesh = meshes[mi]!;
          if (hiddenStaticPropMatrices.get(mesh)?.has(i)) continue;
          mesh.getMatrixAt(i, tmpHideMat);
          const px = tmpHideMat.elements[12]!;
          const pz = tmpHideMat.elements[14]!;
          if (
            isPointInCustomizerClearance(
              px,
              pz,
              ctx.customizer.customizerGlbSubjX,
              ctx.customizer.customizerGlbSubjZ,
              ctx.customizer.customizerGlbCamX,
              ctx.customizer.customizerGlbCamZ,
              entry.mode,
            )
          ) {
            hitsClearance = true;
            break;
          }
        }
        if (hitsClearance) {
          for (let mi = 0; mi < meshes.length; mi += 1) {
            const mesh = meshes[mi]!;
            if (hiddenStaticPropMatrices.get(mesh)?.has(i)) continue;
            let savedMap = customizerHiddenGlbMatrices.get(mesh);
            if (savedMap?.has(i)) continue;
            mesh.getMatrixAt(i, tmpHideMat);
            if (!savedMap) {
              savedMap = new Map();
              customizerHiddenGlbMatrices.set(mesh, savedMap);
            }
            savedMap.set(i, new Float32Array(tmpHideMat.elements));
            mesh.setMatrixAt(i, tmpHideZeroMat);
            dirtyMeshes.add(mesh);
          }
        }
      }
    }
  }

  for (const mesh of dirtyMeshes) {
    mesh.instanceMatrix.needsUpdate = true;
  }
}

function syncCustomizerGlbFoliageClearance(ctx: SceneContext): void {
  const { customizerClearableObjects, customizerGlbClearGroups } = ctx.customizer;
  for (let i = 0; i < customizerGlbClearGroups.length; i += 1) {
    applyCustomizerClearanceForGroup(ctx, customizerGlbClearGroups[i]!);
  }
  for (let i = 0; i < customizerClearableObjects.length; i += 1) {
    applyCustomizerClearanceForObject(ctx, customizerClearableObjects[i]!);
  }
}

export function setCustomizerFoliageClearance(
  ctx: SceneContext,
  active: boolean,
  subjectX: number,
  subjectZ: number,
  camX: number,
  camZ: number,
): void {
  const { customizerClearActiveUniform, customizerClearSegUniform } = ctx.core;
  const { customizerHiddenGlbMatrices, customizerHiddenObjects } = ctx.customizer;
  customizerClearActiveUniform.value = active ? 1 : 0;
  if (active) {
    customizerClearSegUniform.value.set(subjectX, subjectZ, camX, camZ);
    const moved =
      !ctx.customizer.customizerGlbClearActive
      || Math.abs(subjectX - ctx.customizer.customizerGlbSubjX)
        + Math.abs(subjectZ - ctx.customizer.customizerGlbSubjZ)
        + Math.abs(camX - ctx.customizer.customizerGlbCamX)
        + Math.abs(camZ - ctx.customizer.customizerGlbCamZ) > 0.04;
    ctx.customizer.customizerGlbClearActive = true;
    ctx.customizer.customizerGlbSubjX = subjectX;
    ctx.customizer.customizerGlbSubjZ = subjectZ;
    ctx.customizer.customizerGlbCamX = camX;
    ctx.customizer.customizerGlbCamZ = camZ;
    if (moved) {
      syncCustomizerGlbFoliageClearance(ctx);
    }
  } else if (ctx.customizer.customizerGlbClearActive || customizerHiddenGlbMatrices.size > 0 || customizerHiddenObjects.size > 0) {
    ctx.customizer.customizerGlbClearActive = false;
    restoreAllCustomizerHiddenGlbFoliage(ctx);
  }
}
