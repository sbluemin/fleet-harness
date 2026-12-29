/**
 * 카메라 둘레 구획만 그리는 식생 인스턴스 풀.
 *
 * - 월드를 정사각 구획으로 나누고, 카메라 근처 구획만 고정 개수의 InstancedMesh에 돌려 담는다. 월드가 커져도 그리는 양과 GPU 버퍼가 늘지 않는다.
 * - 구획 내용은 심는 쪽(`scene-vegetation.ts`)이 정한다. 리빌드 때 한꺼번에 심은 것(`pushFoliage`)과 처음 다가갈 때 채우는 것(`grow`)을 합쳐 한 번만 계산한다.
 * - 리빌드하는 동안에는 화면에 있는 구획을 그대로 두고 초안(`replantFoliage`)에 나눠 심은 뒤, 내용이 달라진 구획만 한 번에 바꾼다.
 */

import {
  type BufferGeometry,
  type Color,
  DynamicDrawUsage,
  type Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Material,
  type Matrix4,
  Sphere,
} from "three";

import type { CircleCollider } from "./scene-types.js";

/** 숨김 거리보다 이만큼 앞서 구획을 채운다. 달리기로 약 2.5초 거리다. */
const PREFETCH_MARGIN = 26;
/** 한 프레임에 새로 계산하는 구획 수. 보일 거리인데 비어 있으면 앞의 값을, 미리 채울 때는 뒤의 값을 쓴다. */
const GROW_PER_FRAME_VISIBLE = 2;
const GROW_PER_FRAME_AHEAD = 1;
/** 계산해 둔 구획을 이 배수만큼만 보관하고 먼 것부터 버린다. */
const CACHE_FACTOR = 4;

interface FoliageTile {
  count: number;
  matrices: Float32Array;
  colors: Float32Array;
  minY: number;
  maxY: number;
  /** `grow`까지 끝나 화면에 올려도 되는 상태. */
  grown: boolean;
  /** 리빌드 때 심은 것이 들어 있어 버리면 되살릴 수 없다. */
  pinned: boolean;
  /** 앞에서부터 이만큼은 리빌드 때 심은 것이고, 나머지는 `grow`가 채운 것이다. */
  plantedCount: number;
  /** 이 구획을 계산할 때의 리빌드 번호. */
  epoch: number;
}

export interface FoliageSlot {
  readonly mesh: InstancedMesh;
  /** 담고 있는 구획 번호. 비어 있으면 -1. */
  tile: number;
  /** 담은 구획의 전체 인스턴스 수. LOD는 앞에서부터 일부만 그린다. */
  fullCount: number;
  centerX: number;
  centerZ: number;
  masked: boolean;
}

export interface FoliageLayer {
  readonly span: number;
  readonly dim: number;
  readonly halfExtent: number;
  readonly capacity: number;
  readonly hideDistance: number;
  readonly clearPad: number;
  /** 가까운 구획과 먼 구획의 모델. LOD가 구획마다 골라 끼운다. */
  readonly geometry: BufferGeometry;
  readonly farGeometry: BufferGeometry;
  readonly slots: readonly FoliageSlot[];
  tiles: Map<number, FoliageTile>;
  /** 지금 심는 것이 들어갈 곳. 평소에는 `tiles`, 다시 심는 동안에는 초안. */
  target: Map<number, FoliageTile>;
  /** 심는 조건이 바뀔 때마다 하나씩 는다. */
  epoch: number;
  /** `tiles`가 마지막으로 모두 맞춰진 번호. */
  settledEpoch: number;
  readonly tileSlot: Int16Array;
  clearZones: readonly CircleCollider[];
  /** 구획 하나를 처음 채울 때 한 번 부른다. `pushFoliage`로만 심는다. */
  grow: (minX: number, minZ: number, span: number) => void;
}

export function createFoliageLayer(options: {
  readonly parent: Group;
  readonly geometry: BufferGeometry;
  readonly farGeometry: BufferGeometry;
  readonly material: Material;
  readonly playRadius: number;
  readonly span: number;
  readonly capacity: number;
  readonly hideDistance: number;
  readonly receiveShadow: boolean;
  readonly clearPad: number;
}): FoliageLayer {
  const { parent, geometry, farGeometry, material, playRadius, span, capacity, hideDistance, receiveShadow, clearPad } = options;
  const dim = Math.ceil((playRadius * 2) / span - 1e-6);
  const slotCount = Math.min(dim * dim, maxTilesWithin((hideDistance + PREFETCH_MARGIN) / span));
  const slots: FoliageSlot[] = [];
  for (let i = 0; i < slotCount; i += 1) {
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);
    mesh.receiveShadow = receiveShadow;
    mesh.count = 0;
    mesh.visible = false;
    mesh.boundingSphere = new Sphere();
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    parent.add(mesh);
    slots.push({ mesh, tile: -1, fullCount: 0, centerX: 0, centerZ: 0, masked: false });
  }
  const tiles = new Map<number, FoliageTile>();
  return {
    span,
    dim,
    halfExtent: (dim * span) / 2,
    capacity,
    hideDistance,
    clearPad,
    geometry,
    farGeometry,
    slots,
    tiles,
    target: tiles,
    epoch: 0,
    settledEpoch: 0,
    tileSlot: new Int16Array(dim * dim).fill(-1),
    clearZones: [],
    grow: () => {},
  };
}

/** 중심이 어디에 있든 반지름 `r`(구획 단위) 안에 들어올 수 있는 구획 중심의 최대 개수. */
function maxTilesWithin(r: number): number {
  const reach = Math.ceil(r) + 1;
  let best = 0;
  for (let ox = 0; ox < 1; ox += 0.05) {
    for (let oz = 0; oz < 1; oz += 0.05) {
      let n = 0;
      for (let x = -reach; x <= reach; x += 1) {
        for (let z = -reach; z <= reach; z += 1) {
          if (Math.hypot(x - ox, z - oz) <= r) n += 1;
        }
      }
      if (n > best) best = n;
    }
  }
  // 표본 간격 사이의 자리에서 몇 개 더 들어올 수 있다.
  return best + 2;
}

/** 좌표가 속한 구획에 하나를 심는다. 구획이 가득 찼으면 `false`. */
export function pushFoliage(layer: FoliageLayer, x: number, y: number, z: number, matrix: Matrix4, color: Color): boolean {
  const index = tileIndexAt(layer, x, z);
  let tile = layer.target.get(index);
  if (!tile) {
    tile = createTile(layer, layer.capacity);
    layer.target.set(index, tile);
  }
  if (tile.count >= layer.capacity) return false;
  // `sealFoliage`가 줄여 둔 구획에 더 심으면 다시 늘린다.
  if (tile.matrices.length < layer.capacity * 16) resizeTile(tile, layer.capacity);
  matrix.toArray(tile.matrices, tile.count * 16);
  color.toArray(tile.colors, tile.count * 3);
  if (y < tile.minY) tile.minY = y;
  if (y > tile.maxY) tile.maxY = y;
  tile.count += 1;
  return true;
}

export function isFoliageTileFull(layer: FoliageLayer, x: number, z: number): boolean {
  const tile = layer.target.get(tileIndexAt(layer, x, z));
  return tile !== undefined && tile.count >= layer.capacity;
}

/**
 * 리빌드 때 심은 구획을 고정한다. `completeRadius` 원 안에 다 들어오는 구획은 더 심을 것이 없으므로 곧바로 그릴 수 있고,
 * 나머지 구획은 다가갈 때 `grow`로 마저 채운다.
 */
function sealFoliage(layer: FoliageLayer, completeRadius: number): void {
  const { span, dim, target } = layer;
  for (let index = 0; index < dim * dim; index += 1) {
    const centerX = tileMinX(layer, index) + span / 2;
    const centerZ = tileMinZ(layer, index) + span / 2;
    const complete = Math.hypot(Math.abs(centerX) + span / 2, Math.abs(centerZ) + span / 2) <= completeRadius;
    let tile = target.get(index);
    if (!tile) {
      if (!complete) continue;
      tile = createTile(layer, 0);
      target.set(index, tile);
    }
    resizeTile(tile, tile.count);
    tile.pinned = true;
    tile.plantedCount = tile.count;
    tile.grown = complete;
  }
}

/**
 * 전부 다시 심되 달라진 구획만 바꾼다. 부를 때마다 조금씩 나아가고, 마지막 번에 화면의 구획을 한꺼번에 바꾼다.
 * `plant`는 `pushFoliage`로 심으며 틈틈이 쉬어 간다. `isStale`은 `grow`가 채운 것까지 다시 계산해야 하는 구획을 고른다.
 */
export function* replantFoliage(
  layer: FoliageLayer,
  plant: Iterator<void, void>,
  completeRadius: number,
  isStale: (minX: number, minZ: number, span: number) => boolean,
): Generator<void, void> {
  const draft = new Map<number, FoliageTile>();
  // 쉬는 사이에도 화면 쪽은 `tiles`에 구획을 채우므로, 초안에 심는 동안만 과녁을 옮긴다.
  const intoDraft = <T>(work: () => T): T => {
    layer.target = draft;
    try {
      return work();
    } finally {
      layer.target = layer.tiles;
    }
  };
  while (!intoDraft(() => plant.next().done)) yield;
  intoDraft(() => sealFoliage(layer, completeRadius));
  yield;

  const verdicts = new Map<number, boolean>();
  const mustReplace = (index: number): boolean => {
    let verdict = verdicts.get(index);
    if (verdict === undefined) {
      const live = layer.tiles.get(index)!;
      verdict = live.epoch !== layer.settledEpoch
        || isStale(tileMinX(layer, index), tileMinZ(layer, index), layer.span)
        || !samePlanted(live, draft.get(index));
      verdicts.set(index, verdict);
    }
    return verdict;
  };
  for (const slot of layer.slots) {
    if (slot.tile < 0 || draft.get(slot.tile)?.grown || !mustReplace(slot.tile)) continue;
    const index = slot.tile;
    intoDraft(() => growTile(layer, index));
    yield;
  }

  for (const index of [...layer.tiles.keys()]) {
    const live = layer.tiles.get(index)!;
    const next = draft.get(index);
    draft.delete(index);
    // 다시 심는 사이에 새로 담긴 구획은 아직 판정하지 않았을 수 있다.
    if (!mustReplace(index)) {
      live.epoch = layer.epoch;
      continue;
    }
    const slotIndex = layer.tileSlot[index]!;
    const slot = slotIndex >= 0 ? layer.slots[slotIndex]! : null;
    if (next) layer.tiles.set(index, next);
    else layer.tiles.delete(index);
    if (slot && !next?.grown) releaseSlot(layer, slot);
    else if (slot && !sameTile(live, next!)) fillSlot(layer, slot, index);
  }
  for (const [index, tile] of draft) layer.tiles.set(index, tile);
  layer.settledEpoch = layer.epoch;
}

/** 심는 조건이 바뀌었음을 알린다. 이어서 `replantFoliage`를 끝까지 돌려야 한다. */
export function invalidateFoliage(layer: FoliageLayer): void {
  layer.epoch += 1;
}

/**
 * 카메라 둘레 구획을 풀에 담고 멀어진 구획을 비운다. 매 프레임 부른다.
 * 새로 계산하는 구획 수를 프레임마다 제한하므로 순간이동 뒤에는 몇 프레임에 걸쳐 가까운 순서로 채워진다.
 * 풀에 담긴 구획이 바뀌었으면 `true`.
 */
export function streamFoliage(layer: FoliageLayer, camX: number, camZ: number): boolean {
  const { span, dim, halfExtent, hideDistance, slots } = layer;
  const keep = hideDistance + PREFETCH_MARGIN;
  const keepSq = keep * keep;
  const hideSq = hideDistance * hideDistance;
  let changed = false;

  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!;
    if (slot.tile < 0) continue;
    const dx = slot.centerX - camX;
    const dz = slot.centerZ - camZ;
    if (dx * dx + dz * dz > keepSq) {
      releaseSlot(layer, slot);
      changed = true;
    }
  }

  const minX = Math.max(0, Math.floor((camX - keep + halfExtent) / span));
  const maxX = Math.min(dim - 1, Math.floor((camX + keep + halfExtent) / span));
  const minZ = Math.max(0, Math.floor((camZ - keep + halfExtent) / span));
  const maxZ = Math.min(dim - 1, Math.floor((camZ + keep + halfExtent) / span));
  let grown = 0;
  for (;;) {
    let nearest = -1;
    let nearestSq = keepSq;
    for (let tz = minZ; tz <= maxZ; tz += 1) {
      for (let tx = minX; tx <= maxX; tx += 1) {
        const index = tz * dim + tx;
        if (layer.tileSlot[index]! >= 0) continue;
        const dx = (tx + 0.5) * span - halfExtent - camX;
        const dz = (tz + 0.5) * span - halfExtent - camZ;
        const dSq = dx * dx + dz * dz;
        if (dSq <= nearestSq) {
          nearest = index;
          nearestSq = dSq;
        }
      }
    }
    if (nearest < 0) return changed;
    if (!layer.tiles.get(nearest)?.grown) {
      if (grown >= (nearestSq <= hideSq ? GROW_PER_FRAME_VISIBLE : GROW_PER_FRAME_AHEAD)) return changed;
      growTile(layer, nearest);
      grown += 1;
    }
    const slot = slots.find((s) => s.tile < 0);
    if (!slot) return changed;
    fillSlot(layer, slot, nearest);
    changed = true;
  }
}

/** 캠프·기념비가 놓인 원 안의 식생을 숨긴다. 이미 담긴 구획에는 바로, 새로 담는 구획에는 담을 때 적용한다. */
export function setFoliageClearZones(layer: FoliageLayer, zones: readonly CircleCollider[]): void {
  layer.clearZones = zones;
  for (let i = 0; i < layer.slots.length; i += 1) {
    const slot = layer.slots[i]!;
    if (slot.tile >= 0 && (slot.masked || touchesClearZone(layer, slot.centerX, slot.centerZ))) writeSlotMatrices(layer, slot);
  }
}

export function disposeFoliageLayer(layer: FoliageLayer): void {
  for (let i = 0; i < layer.slots.length; i += 1) layer.slots[i]!.mesh.dispose();
  layer.tiles.clear();
}

function tileIndexAt(layer: FoliageLayer, x: number, z: number): number {
  const { span, dim, halfExtent } = layer;
  const tx = Math.max(0, Math.min(dim - 1, Math.floor((x + halfExtent) / span)));
  const tz = Math.max(0, Math.min(dim - 1, Math.floor((z + halfExtent) / span)));
  return tz * dim + tx;
}

function tileMinX(layer: FoliageLayer, index: number): number {
  return (index % layer.dim) * layer.span - layer.halfExtent;
}

function tileMinZ(layer: FoliageLayer, index: number): number {
  return Math.floor(index / layer.dim) * layer.span - layer.halfExtent;
}

function createTile(layer: FoliageLayer, capacity: number): FoliageTile {
  return {
    count: 0,
    matrices: new Float32Array(capacity * 16),
    colors: new Float32Array(capacity * 3),
    minY: Infinity,
    maxY: -Infinity,
    grown: false,
    pinned: false,
    plantedCount: 0,
    epoch: layer.epoch,
  };
}

function sameValues(a: Float32Array, b: Float32Array, length: number): boolean {
  for (let i = 0; i < length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function samePlanted(live: FoliageTile, next: FoliageTile | undefined): boolean {
  const planted = next?.plantedCount ?? 0;
  if (live.pinned !== (next?.pinned ?? false) || live.plantedCount !== planted) return false;
  return !next || (sameValues(live.matrices, next.matrices, planted * 16) && sameValues(live.colors, next.colors, planted * 3));
}

function sameTile(a: FoliageTile, b: FoliageTile): boolean {
  return a.count === b.count && sameValues(a.matrices, b.matrices, a.count * 16) && sameValues(a.colors, b.colors, a.count * 3);
}

function resizeTile(tile: FoliageTile, capacity: number): void {
  const matrices = new Float32Array(capacity * 16);
  const colors = new Float32Array(capacity * 3);
  matrices.set(tile.matrices.subarray(0, tile.count * 16));
  colors.set(tile.colors.subarray(0, tile.count * 3));
  tile.matrices = matrices;
  tile.colors = colors;
}

function growTile(layer: FoliageLayer, index: number): void {
  const { target } = layer;
  layer.grow(tileMinX(layer, index), tileMinZ(layer, index), layer.span);
  let tile = target.get(index);
  if (!tile) {
    tile = createTile(layer, 0);
    target.set(index, tile);
  }
  resizeTile(tile, tile.count);
  tile.grown = true;
  if (target === layer.tiles && target.size > layer.slots.length * CACHE_FACTOR) dropColdTiles(layer, index);
}

/** 풀에 담기지 않은, 다시 계산할 수 있는 구획을 방금 채운 구획에서 먼 순서로 버린다. */
function dropColdTiles(layer: FoliageLayer, near: number): void {
  const { dim } = layer;
  const cold = [...layer.tiles.entries()]
    .filter(([index, tile]) => !tile.pinned && layer.tileSlot[index]! < 0 && index !== near)
    .map(([index]) => ({ index, d: Math.hypot((index % dim) - (near % dim), Math.floor(index / dim) - Math.floor(near / dim)) }))
    .sort((a, b) => b.d - a.d);
  for (let i = 0; i < Math.ceil(cold.length / 4); i += 1) layer.tiles.delete(cold[i]!.index);
}

function releaseSlot(layer: FoliageLayer, slot: FoliageSlot): void {
  if (slot.tile >= 0) layer.tileSlot[slot.tile] = -1;
  slot.tile = -1;
  slot.fullCount = 0;
  slot.masked = false;
  slot.mesh.count = 0;
  slot.mesh.visible = false;
}

function fillSlot(layer: FoliageLayer, slot: FoliageSlot, index: number): void {
  const { span, dim, halfExtent } = layer;
  const tile = layer.tiles.get(index)!;
  const { mesh } = slot;
  layer.tileSlot[index] = layer.slots.indexOf(slot);
  slot.tile = index;
  slot.fullCount = tile.count;
  slot.centerX = ((index % dim) + 0.5) * span - halfExtent;
  slot.centerZ = (Math.floor(index / dim) + 0.5) * span - halfExtent;
  if (tile.count === 0) return;

  writeSlotMatrices(layer, slot);
  const color = mesh.instanceColor!;
  color.array.set(tile.colors);
  color.clearUpdateRanges();
  color.addUpdateRange(0, tile.count * 3);
  color.needsUpdate = true;
  const sphere = mesh.boundingSphere!;
  sphere.center.set(slot.centerX, (tile.minY + tile.maxY) * 0.5, slot.centerZ);
  // 바람에 눕는 잎끝까지 감싼다.
  sphere.radius = Math.hypot(span * Math.SQRT1_2, (tile.maxY - tile.minY) * 0.5) + 2;
}

function touchesClearZone(layer: FoliageLayer, centerX: number, centerZ: number): boolean {
  const half = layer.span * 0.5;
  for (let i = 0; i < layer.clearZones.length; i += 1) {
    const zone = layer.clearZones[i]!;
    const r = zone.r + layer.clearPad;
    if (Math.abs(zone.x - centerX) <= half + r && Math.abs(zone.z - centerZ) <= half + r) return true;
  }
  return false;
}

/** 구획 원본 행렬을 풀 버퍼에 쓰고, 비움 원 안의 인스턴스는 크기를 0으로 만든다. */
function writeSlotMatrices(layer: FoliageLayer, slot: FoliageSlot): void {
  const tile = layer.tiles.get(slot.tile)!;
  const attribute = slot.mesh.instanceMatrix;
  const out = attribute.array;
  out.set(tile.matrices);
  slot.masked = touchesClearZone(layer, slot.centerX, slot.centerZ);
  if (slot.masked) {
    for (let i = 0; i < tile.count; i += 1) {
      const offset = i * 16;
      const x = tile.matrices[offset + 12]!;
      const z = tile.matrices[offset + 14]!;
      for (let k = 0; k < layer.clearZones.length; k += 1) {
        const zone = layer.clearZones[k]!;
        const dx = x - zone.x;
        const dz = z - zone.z;
        const r = zone.r + layer.clearPad;
        if (dx * dx + dz * dz >= r * r) continue;
        for (let c = 0; c < 11; c += 1) if (c % 4 !== 3) out[offset + c] = 0;
        break;
      }
    }
  }
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, tile.count * 16);
  attribute.needsUpdate = true;
}
