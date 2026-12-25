/**
 * 정지한 캠프·전과 기념비의 같은 부품을 한 번에 그리는 묶음.
 *
 * 캠프와 기념비는 하나씩 더하고 빼려고 저마다 메시를 갖는다. 그대로 그리면 캠프 수만큼 드로우가 늘어,
 * 지오메트리·재질이 같은 부품끼리 `InstancedMesh` 하나로 모아 그리고 원본은 레이어만 끈다.
 * 등장·퇴장 중인 것은 묶지 않고 원본으로 그린다.
 *
 * 화면과 그림자 범위에 드는지는 부품마다 원본으로 판정해, 드는 것만 앞에서부터 채운다. 그래서 묶어도 화면 밖의 캠프를 그리지 않는다.
 */

import {
  Color,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  type Object3D,
  SkinnedMesh,
  Sphere,
} from "three";

import type { SceneContext } from "./scene-context.js";
import { isLargeEnough, isSizeCullable, type Sight } from "./scene-sight.js";

/** 묶인 뒤에도 스스로 움직이는 부모에 표시한다. 그 아래 부품의 행렬은 매 프레임 다시 읽는다. */
export const PROP_BATCH_MOVING = "propBatchMoving";

interface PropBatch {
  readonly mesh: InstancedMesh;
  readonly sources: readonly Mesh[];
  /** `sources[i]`의 인스턴스는 `matrices`의 `starts[i]`번째부터 `starts[i + 1]`번째 앞까지다. */
  readonly starts: Int32Array;
  readonly matrices: Float32Array;
  readonly colors: Float32Array | null;
  readonly moving: boolean;
  /** 원본마다 월드 중심, 인스턴스가 흩어진 반지름, 가장 큰 인스턴스의 반지름. 크기로 숨기지 않는 것은 `Infinity`다. */
  readonly spheres: Float32Array;
  readonly shown: Uint8Array;
  /** 지금 버퍼에 담긴 원본 번호. 앞쪽 `drawnSources`개가 화면용이고 나머지는 그림자에만 쓴다. */
  readonly filled: Int32Array;
  filledSources: number;
  drawnSources: number;
  drawnCount: number;
  shadowCount: number;
}

export interface PropBatchesState {
  propBatchGroup: Group;
  propBatches: PropBatch[];
  propBatchesDirty: boolean;
  propBatchGeneration: number;
}

const tmpMatrix = new Matrix4();
const tmpColor = new Color();
const tmpSphere = new Sphere();
let nextFilled = new Int32Array(64);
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
    // 반투명 물체는 중심이 먼 것부터 그린다. 묶으면 중심이 하나가 되어 불빛·그림자와 겹치는 순서가 달라진다.
    const plain =
      !Array.isArray(material) && !material.transparent && !(node instanceof SkinnedMesh) && node.layers.mask === DRAWN_LAYERS;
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
  const starts = new Int32Array(sources.length + 1);
  sources.forEach((source, i) => {
    starts[i + 1] = starts[i]! + (source instanceof InstancedMesh ? source.count : 1);
  });
  const count = starts[sources.length]!;
  const matrices = new Float32Array(count * 16);
  const colors = first instanceof InstancedMesh && first.instanceColor ? new Float32Array(count * 3) : null;
  sources.forEach((source, s) => {
    const start = starts[s]!;
    if (!(source instanceof InstancedMesh)) {
      source.matrixWorld.toArray(matrices, start * 16);
      return;
    }
    for (let i = 0; i < source.count; i += 1) {
      source.getMatrixAt(i, tmpMatrix);
      tmpMatrix.premultiply(source.matrixWorld).toArray(matrices, (start + i) * 16);
      if (colors) {
        source.getColorAt(i, tmpColor);
        tmpColor.toArray(colors, (start + i) * 3);
      }
    }
  });

  const mesh = new InstancedMesh(first.geometry, first.material, count);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  if (colors) {
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);
  }
  mesh.castShadow = first.castShadow;
  mesh.receiveShadow = first.receiveShadow;
  mesh.renderOrder = first.renderOrder;
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.visible = false;
  const batch: PropBatch = {
    mesh, sources, starts, matrices, colors, moving,
    spheres: partSpheres(sources, starts, matrices), shown: new Uint8Array(sources.length),
    filled: new Int32Array(sources.length), filledSources: 0, drawnSources: 0, drawnCount: 0, shadowCount: 0,
  };
  mesh.onBeforeShadow = () => {
    mesh.count = batch.shadowCount;
  };
  mesh.onAfterShadow = () => {
    mesh.count = batch.drawnCount;
  };
  return batch;
}

function partSpheres(sources: readonly Mesh[], starts: Int32Array, matrices: Float32Array): Float32Array {
  const spheres = new Float32Array(sources.length * 5);
  sources.forEach((source, s) => {
    const { geometry } = source;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const instanced = source instanceof InstancedMesh;
    if (instanced && !source.boundingSphere) source.computeBoundingSphere();
    let largest = isSizeCullable(source.material) ? 0 : Infinity;
    for (let i = starts[s]!; i < starts[s + 1]!; i += 1) {
      largest = Math.max(largest, geometry.boundingSphere!.radius * tmpMatrix.fromArray(matrices, i * 16).getMaxScaleOnAxis());
    }
    const { center, radius } = tmpSphere.copy(instanced ? source.boundingSphere! : geometry.boundingSphere!).applyMatrix4(source.matrixWorld);
    spheres.set([center.x, center.y, center.z, instanced ? radius : 0, largest], s * 5);
  });
  return spheres;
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
  };
  // 셰이더가 준비될 때까지 원본이 계속 그린다.
  const { compileObject } = ctx.core.options ?? {};
  if (compileObject) void compileObject(pending).then(swapIn, swapIn);
  else swapIn();
}

export function cullPropBatches(ctx: SceneContext, sight: Sight): void {
  const { propBatches } = ctx.propBatches;
  for (let b = 0; b < propBatches.length; b += 1) cullBatch(propBatches[b]!, sight);
}

function isPartLargeEnough(batch: PropBatch, index: number, sight: Sight): boolean {
  const { shown, spheres } = batch;
  const at = index * 5;
  const large = isLargeEnough(sight, spheres[at]!, spheres[at + 1]!, spheres[at + 2]!, spheres[at + 3]!, spheres[at + 4]!, shown[index] === 1);
  shown[index] = large ? 1 : 0;
  return large;
}

function cullBatch(batch: PropBatch, sight: Sight): void {
  const { shadow, view } = sight;
  const { mesh, sources, filled } = batch;
  if (nextFilled.length < sources.length) nextFilled = new Int32Array(sources.length * 2);
  // 같은 재질을 쓰는 부품은 함께 켜지고 꺼지므로, 첫 원본의 표시 여부를 따른다.
  if (!sources[0]!.visible) {
    mesh.visible = false;
    return;
  }
  let drawn = 0;
  for (let i = 0; i < sources.length; i += 1) {
    if (view.intersectsObject(sources[i]!) && isPartLargeEnough(batch, i, sight)) nextFilled[drawn++] = i;
  }
  let total = drawn;
  let castAny = false;
  if (shadow && mesh.castShadow) {
    for (let i = 0; i < sources.length; i += 1) {
      if (!shadow.intersectsObject(sources[i]!) || !isPartLargeEnough(batch, i, sight)) continue;
      castAny = true;
      let seen = false;
      for (let k = 0; k < drawn && !seen; k += 1) seen = nextFilled[k] === i;
      if (!seen) nextFilled[total++] = i;
    }
  }
  mesh.visible = total > 0;
  if (total === 0) return;

  let same = batch.moving === false && batch.drawnSources === drawn && batch.filledSources >= total;
  for (let i = 0; i < total && same; i += 1) same = filled[i] === nextFilled[i];
  if (!same) {
    for (let i = 0; i < total; i += 1) filled[i] = nextFilled[i]!;
    batch.filledSources = total;
    batch.drawnSources = drawn;
    fillBatch(batch);
  }
  mesh.count = batch.drawnCount;
  batch.shadowCount = castAny ? filledCount(batch, total) : 0;
}

function filledCount(batch: PropBatch, sources: number): number {
  let count = 0;
  for (let i = 0; i < sources; i += 1) count += batch.starts[batch.filled[i]! + 1]! - batch.starts[batch.filled[i]!]!;
  return count;
}

function fillBatch(batch: PropBatch): void {
  const { mesh, sources, starts, matrices, colors, moving, filled } = batch;
  let at = 0;
  for (let i = 0; i < batch.filledSources; i += 1) {
    const source = filled[i]!;
    const start = starts[source]!;
    const end = starts[source + 1]!;
    if (moving) sources[source]!.matrixWorld.toArray(mesh.instanceMatrix.array, at * 16);
    else mesh.instanceMatrix.array.set(matrices.subarray(start * 16, end * 16), at * 16);
    if (colors) mesh.instanceColor!.array.set(colors.subarray(start * 3, end * 3), at * 3);
    at += end - start;
  }
  batch.drawnCount = filledCount(batch, batch.drawnSources);
  for (const attribute of [mesh.instanceMatrix, mesh.instanceColor]) {
    if (!attribute) continue;
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, at * attribute.itemSize);
    attribute.needsUpdate = true;
  }
}

/** 캠프·기념비의 등장·퇴장이 정해진 뒤 매 프레임 부른다. */
export function updatePropBatches(ctx: SceneContext): void {
  if (!ctx.propBatches.propBatchesDirty) return;
  ctx.propBatches.propBatchesDirty = false;
  rebuildPropBatches(ctx);
}
