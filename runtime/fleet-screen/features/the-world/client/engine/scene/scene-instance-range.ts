/**
 * 월드 전체를 덮는 인스턴스 묶음을 카메라 둘레 구획만 담아 그린다.
 *
 * - 나무(`tree`)는 가까우면 원래 모델, 멀면 단순 모델로 그린다. 한 그루가 둘로 겹치거나 비지 않도록 같은 구획 판정을 쓴다.
 * - 이동 반경이 중심 초원보다 클 때만 쓴다(`rangeSpanFor`). 그 전에는 모든 인스턴스를 항상 그린다.
 */

import { Color, DynamicDrawUsage, type Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3 } from "three";

import type { InstanceRange, RangedInstances } from "../instanced-buckets.js";
import { WORLD_MEADOW_CORE_RADIUS, WORLD_PLAY_RADIUS } from "../world-scale.js";
import type { SceneContext } from "./scene-context.js";
import type { FarTreeModels, FarTreeShape } from "./scene-far-trees.js";

/** 구획의 한 변. 등급 거리는 구획 중심까지 잰다. */
const RANGE_SPAN = 22;
/** 이만큼 움직일 때마다 담긴 구획을 다시 고른다. */
const REFILL_DISTANCE = 11;
/** 덤불과 꽃띠가 가까운 모델에서 먼 모델로 바뀌는 거리. */
const PLANT_DETAIL_DISTANCE = 34;
/** 등급별로 그리는 거리의 시작과 끝. `near`와 `mid`·`beyond`는 같은 구획 판정으로 맞물린다. */
const RANGE_DISTANCE: Readonly<Record<InstanceRange, readonly [number, number]>> = {
  tree: [-1, 72],
  detail: [-1, 150],
  near: [-1, PLANT_DETAIL_DISTANCE],
  mid: [PLANT_DETAIL_DISTANCE, 150],
  beyond: [PLANT_DETAIL_DISTANCE, Infinity],
};
/** 나무 단순 모델을 그리는 거리. */
const FAR_TREE_DISTANCE = 520;

export interface FarTree {
  readonly shape: FarTreeShape;
  readonly blossom?: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotationY: number;
  readonly height: number;
  readonly color: number;
}

interface FarTreeLayer {
  readonly mesh: InstancedMesh;
  readonly trees: readonly FarTree[];
  readonly blossom: InstancedBufferAttribute;
  readonly matrices: Float32Array;
  readonly colors: Float32Array;
}

export interface RangeState {
  farTreeModels: FarTreeModels | null;
  farTrees: FarTree[];
  farLayers: FarTreeLayer[];
  ranged: readonly RangedInstances[];
  centerX: number;
  centerZ: number;
}

/** 거리로 끊어 그릴 때 배칭 빌더에 넘길 구획 크기. 월드가 중심 초원보다 넓지 않으면 `undefined`. */
export function rangeSpanFor(): number | undefined {
  return WORLD_PLAY_RADIUS > WORLD_MEADOW_CORE_RADIUS ? RANGE_SPAN : undefined;
}

export function initRangeState(ctx: SceneContext): void {
  ctx.range.farTreeModels = null;
  ctx.range.farTrees = [];
  ctx.range.farLayers = [];
  ctx.range.ranged = [];
  ctx.range.centerX = Number.NaN;
  ctx.range.centerZ = Number.NaN;
}

export function resetInstanceRanges(ctx: SceneContext): void {
  ctx.range.farTrees = [];
  ctx.range.farLayers = [];
  ctx.range.ranged = [];
}

export function addFarTree(ctx: SceneContext, tree: FarTree): void {
  if (rangeSpanFor() !== undefined) ctx.range.farTrees.push(tree);
}

/** 배칭이 끝난 묶음을 넘겨받고 단순 모델 나무를 올린다. */
export function mountInstanceRanges(ctx: SceneContext, ranged: readonly RangedInstances[], parent: Group): void {
  ctx.range.ranged = ranged;
  for (const { mesh } of ranged) {
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor?.setUsage(DynamicDrawUsage);
    // 담긴 구획이 늘 카메라를 둘러싸므로 묶음 단위 컬링은 이득이 없다.
    mesh.frustumCulled = false;
  }
  const models = ctx.range.farTreeModels;
  for (const shape of models ? (["round", "pointed"] as const) : []) {
    const trees = ctx.range.farTrees.filter((tree) => tree.shape === shape);
    if (trees.length > 0) ctx.range.farLayers.push(createFarTreeLayer(models!, shape, trees, parent));
  }
  ctx.range.centerX = Number.NaN;
}

function createFarTreeLayer(models: FarTreeModels, shape: FarTreeShape, trees: readonly FarTree[], parent: Group): FarTreeLayer {
  const mesh = new InstancedMesh(models[shape], models.material, trees.length);
  // 둥근 나무는 한 묶음으로 두고 벚나무의 낮게 퍼진 꽃가지만 구별한다.
  const blossom = new InstancedBufferAttribute(new Uint8Array(trees.length), 1).setUsage(DynamicDrawUsage);
  mesh.geometry.setAttribute("aBlossom", blossom);
  const matrices = new Float32Array(trees.length * 16);
  const colors = new Float32Array(trees.length * 3);
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const up = new Vector3(0, 1, 0);
  const color = new Color();
  trees.forEach((tree, i) => {
    position.set(tree.x, tree.y, tree.z);
    rotation.setFromAxisAngle(up, tree.rotationY);
    scale.setScalar(tree.height);
    matrix.compose(position, rotation, scale).toArray(matrices, i * 16);
    color.setHex(tree.color).toArray(colors, i * 3);
    mesh.setColorAt(i, color);
  });
  mesh.name = `meadow-far-trees-${shape}`;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.instanceColor!.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.matrixAutoUpdate = false;
  parent.add(mesh);
  return { mesh, trees, blossom, matrices, colors };
}

/** 카메라가 충분히 움직였을 때만 담긴 구획을 다시 고른다. */
export function updateInstanceRanges(ctx: SceneContext, camX: number, camZ: number): void {
  const { ranged, farLayers } = ctx.range;
  if (ranged.length === 0 && farLayers.length === 0) return;
  const moved = Math.hypot(camX - ctx.range.centerX, camZ - ctx.range.centerZ);
  if (moved < REFILL_DISTANCE) return;
  ctx.range.centerX = camX;
  ctx.range.centerZ = camZ;
  for (let i = 0; i < ranged.length; i += 1) fillRanged(ranged[i]!, camX, camZ);
  for (let i = 0; i < farLayers.length; i += 1) fillFarTrees(farLayers[i]!, camX, camZ);
}

function tileDistanceSq(tileX: number, tileZ: number, camX: number, camZ: number): number {
  const dx = (tileX + 0.5) * RANGE_SPAN - camX;
  const dz = (tileZ + 0.5) * RANGE_SPAN - camZ;
  return dx * dx + dz * dz;
}

function fillRanged(instances: RangedInstances, camX: number, camZ: number): void {
  const { mesh, matrices, colors, tiles, range } = instances;
  const [from, to] = RANGE_DISTANCE[range];
  const fromSq = from < 0 ? -1 : from * from;
  const toSq = to * to;
  let count = 0;
  for (let t = 0; t < tiles.length; t += 4) {
    const dSq = tileDistanceSq(tiles[t]!, tiles[t + 1]!, camX, camZ);
    if (dSq <= fromSq || dSq > toSq) continue;
    const start = tiles[t + 2]!;
    const end = start + tiles[t + 3]!;
    mesh.instanceMatrix.array.set(matrices.subarray(start * 16, end * 16), count * 16);
    if (colors) mesh.instanceColor!.array.set(colors.subarray(start * 3, end * 3), count * 3);
    count += end - start;
  }
  commitCount(mesh, count);
}

function fillFarTrees(layer: FarTreeLayer, camX: number, camZ: number): void {
  const { mesh, trees, matrices, colors } = layer;
  const nearSq = RANGE_DISTANCE.tree[1] ** 2;
  const farSq = FAR_TREE_DISTANCE ** 2;
  let count = 0;
  for (let i = 0; i < trees.length; i += 1) {
    const tree = trees[i]!;
    const dSq = tileDistanceSq(Math.floor(tree.x / RANGE_SPAN), Math.floor(tree.z / RANGE_SPAN), camX, camZ);
    if (dSq <= nearSq || dSq > farSq) continue;
    layer.blossom.setX(count, tree.blossom ? 1 : 0);
    mesh.instanceMatrix.array.set(matrices.subarray(i * 16, i * 16 + 16), count * 16);
    mesh.instanceColor!.array.set(colors.subarray(i * 3, i * 3 + 3), count * 3);
    count += 1;
  }
  if (count) layer.blossom.needsUpdate = true;
  commitCount(mesh, count);
}

function commitCount(mesh: InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.visible = count > 0;
  if (count === 0) return;
  for (const attribute of [mesh.instanceMatrix, mesh.instanceColor]) {
    if (!attribute) continue;
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * attribute.itemSize);
    attribute.needsUpdate = true;
  }
}
