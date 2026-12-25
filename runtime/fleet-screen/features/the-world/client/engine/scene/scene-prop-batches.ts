/**
 * 정지한 캠프·전과 기념비의 같은 부품을 한 번에 그리는 묶음.
 *
 * 캠프와 기념비는 하나씩 더하고 빼려고 저마다 메시를 갖는다. 그대로 그리면 캠프 수만큼 드로우가 늘어,
 * 지오메트리·재질이 같은 부품끼리 `InstancedMesh` 하나로 모아 그리고 원본은 레이어만 끈다.
 * 등장·퇴장 중인 것은 묶지 않고 원본으로 그린다.
 */

import { Color, Group, InstancedMesh, type Material, Matrix4, Mesh, type Object3D, SkinnedMesh } from "three";

import type { SceneContext } from "./scene-context.js";

/** 묶인 뒤에도 스스로 움직이는 부모에 표시한다. 그 아래 부품의 행렬은 매 프레임 다시 읽는다. */
export const PROP_BATCH_MOVING = "propBatchMoving";

interface PropBatch {
  readonly mesh: InstancedMesh;
  /** 같은 재질을 쓰는 부품은 함께 켜지고 꺼지므로, 첫 원본의 표시 여부를 따른다. */
  readonly sources: readonly Mesh[];
  readonly moving: boolean;
}

export interface PropBatchesState {
  propBatchGroup: Group;
  propBatches: PropBatch[];
  propBatchesDirty: boolean;
  propBatchGeneration: number;
}

const tmpMatrix = new Matrix4();
const tmpColor = new Color();
const HIDDEN_LAYERS = 0;
const DRAWN_LAYERS = 1;

export function initPropBatchesState(ctx: SceneContext): void {
  ctx.propBatches.propBatches = [];
  ctx.propBatches.propBatchesDirty = false;
  ctx.propBatches.propBatchGeneration = 0;
}

export function setupPropBatches(ctx: SceneContext): void {
  const group = (ctx.propBatches.propBatchGroup = new Group());
  group.name = "meadow-prop-batches";
  ctx.core.root.add(group);
}

export function markPropBatchesDirty(ctx: SceneContext): void {
  ctx.propBatches.propBatchesDirty = true;
}

/** 원본을 다시 그리게 하고 묶음을 버린다. 지오메트리와 재질은 원본의 것이라 남긴다. */
export function clearPropBatches(ctx: SceneContext): void {
  const { propBatchGroup, propBatches } = ctx.propBatches;
  ctx.propBatches.propBatchGeneration += 1;
  for (const batch of propBatches) {
    for (const source of batch.sources) source.layers.mask = DRAWN_LAYERS;
    batch.mesh.dispose();
  }
  propBatches.length = 0;
  propBatchGroup.clear();
}

// 인스턴싱은 기울어진(shear) 축과 뒤집힌 축의 법선을 바르게 돌리지 못한다.
function canInstance(m: Matrix4): boolean {
  if (m.determinant() <= 0) return false;
  const e = m.elements;
  const xx = Math.hypot(e[0]!, e[1]!, e[2]!);
  const yy = Math.hypot(e[4]!, e[5]!, e[6]!);
  const zz = Math.hypot(e[8]!, e[9]!, e[10]!);
  const xy = Math.abs(e[0]! * e[4]! + e[1]! * e[5]! + e[2]! * e[6]!) / (xx * yy);
  const yz = Math.abs(e[4]! * e[8]! + e[5]! * e[9]! + e[6]! * e[10]!) / (yy * zz);
  const zx = Math.abs(e[8]! * e[0]! + e[9]! * e[1]! + e[10]! * e[2]!) / (zz * xx);
  return Math.max(xy, yz, zx) < 1e-4;
}

function collectSources(node: Object3D, moving: boolean, groups: Map<string, { sources: Mesh[]; moving: boolean }>): void {
  if (node instanceof Mesh) {
    const material = node.material as Material | Material[];
    const instanced = node instanceof InstancedMesh;
    const plain = !Array.isArray(material) && !(node instanceof SkinnedMesh) && node.layers.mask === DRAWN_LAYERS;
    // 직접 쓴 정점 셰이더는 인스턴스 행렬을 읽지 않는다.
    const readsInstances = instanced ? !moving : (!("isShaderMaterial" in (material as Material)) && canInstance(node.matrixWorld));
    if (plain && readsInstances) {
      const color = instanced && node.instanceColor ? 1 : 0;
      const key = [
        node.geometry.uuid, material.uuid, +node.castShadow, +node.receiveShadow, node.renderOrder, color, +moving, +node.visible,
      ].join("|");
      const entry = groups.get(key);
      if (entry) entry.sources.push(node);
      else groups.set(key, { sources: [node], moving });
    }
  } else if (!node.visible) {
    // 아직 셰이더를 만드는 중이거나 꾸미기 시야에서 치운 묶음
    return;
  }
  const childMoving = moving || node.userData[PROP_BATCH_MOVING] === true;
  for (const child of node.children) collectSources(child, childMoving, groups);
}

function buildBatch(sources: readonly Mesh[], moving: boolean): PropBatch {
  const first = sources[0]!;
  let count = 0;
  for (const source of sources) count += source instanceof InstancedMesh ? source.count : 1;
  const mesh = new InstancedMesh(first.geometry, first.material, count);
  mesh.castShadow = first.castShadow;
  mesh.receiveShadow = first.receiveShadow;
  mesh.renderOrder = first.renderOrder;
  mesh.matrixAutoUpdate = false;
  let at = 0;
  for (const source of sources) {
    if (!(source instanceof InstancedMesh)) {
      mesh.setMatrixAt(at, source.matrixWorld);
      at += 1;
      continue;
    }
    for (let i = 0; i < source.count; i += 1) {
      source.getMatrixAt(i, tmpMatrix);
      mesh.setMatrixAt(at, tmpMatrix.premultiply(source.matrixWorld));
      if (source.instanceColor) {
        source.getColorAt(i, tmpColor);
        mesh.setColorAt(at, tmpColor);
      }
      at += 1;
    }
  }
  mesh.computeBoundingSphere();
  // 흔들리는 등불은 경계 구를 다시 재지 않으므로 여유를 둔다.
  if (moving && mesh.boundingSphere) mesh.boundingSphere.radius += 0.5;
  return { mesh, sources, moving };
}

function rebuildPropBatches(ctx: SceneContext): void {
  const { outpostEntries, villageTrophyEntries } = ctx.dynamicLayers;
  const { propBatchGroup, propBatches } = ctx.propBatches;
  clearPropBatches(ctx);
  const groups = new Map<string, { sources: Mesh[]; moving: boolean }>();
  for (const entries of [outpostEntries, villageTrophyEntries]) {
    for (const entry of entries.values()) {
      if (entry.state !== "steady") continue;
      entry.group.updateWorldMatrix(true, true);
      collectSources(entry.group, false, groups);
    }
  }
  const pending = new Group();
  const built: PropBatch[] = [];
  for (const { sources, moving } of groups.values()) {
    if (sources.length < 2) continue;
    const batch = buildBatch(sources, moving);
    built.push(batch);
    pending.add(batch.mesh);
  }
  if (built.length === 0) return;

  const generation = ctx.propBatches.propBatchGeneration;
  const swapIn = (): void => {
    if (ctx.core.disposed || generation !== ctx.propBatches.propBatchGeneration) {
      for (const batch of built) batch.mesh.dispose();
      return;
    }
    for (const batch of built) {
      for (const source of batch.sources) source.layers.mask = HIDDEN_LAYERS;
      propBatches.push(batch);
      propBatchGroup.add(batch.mesh);
    }
    syncPropBatches(ctx);
  };
  // 셰이더가 준비될 때까지 원본이 계속 그린다.
  const { compileObject } = ctx.core.options ?? {};
  if (compileObject) void compileObject(pending).then(swapIn, swapIn);
  else swapIn();
}

function syncPropBatches(ctx: SceneContext): void {
  const { propBatches } = ctx.propBatches;
  for (let b = 0; b < propBatches.length; b += 1) {
    const { mesh, sources, moving } = propBatches[b]!;
    mesh.visible = sources[0]!.visible;
    if (!moving || !mesh.visible) continue;
    for (let i = 0; i < sources.length; i += 1) {
      const source = sources[i]!;
      source.parent!.updateWorldMatrix(false, false);
      source.updateWorldMatrix(false, false);
      mesh.setMatrixAt(i, source.matrixWorld);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
}

/** 캠프·기념비의 등장·퇴장과 흔들림이 정해진 뒤 매 프레임 부른다. */
export function updatePropBatches(ctx: SceneContext): void {
  if (ctx.propBatches.propBatchesDirty) {
    ctx.propBatches.propBatchesDirty = false;
    rebuildPropBatches(ctx);
  }
  syncPropBatches(ctx);
}
