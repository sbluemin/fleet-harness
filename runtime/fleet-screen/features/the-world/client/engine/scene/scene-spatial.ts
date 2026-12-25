/** 콜라이더·제초 구역·카메라 차폐체 목록과 2D 공간 격자. */

import type { Object3D } from "three";

import { WORLD_PLAY_RADIUS, WORLD_SPATIAL_GRID_HALF_EXTENT } from "../world-scale.js";
import type { SceneContext } from "./scene-context.js";
import { isInBrookChannel } from "./scene-math.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { isMeadowGround } from "./scene-regions.js";
import { minRoadDistance } from "./scene-road-query.js";
import { SpatialGrid2D } from "./scene-spatial-grid.js";
import { getGroundHeight, getTerrainBaseHeight } from "./scene-terrain.js";
import type { CameraOccluder, CircleCollider } from "./scene-types.js";

interface OrientedBoxClearZone {
  readonly cx: number;
  readonly cz: number;
  readonly halfW: number;
  readonly halfD: number;
  readonly cosY: number;
  readonly sinY: number;
}

export interface SpatialState {
  colliderGrid: SpatialGrid2D;
  grassClearGrid: SpatialGrid2D;
  grassBoxGrid: SpatialGrid2D;
  occluderGrid: SpatialGrid2D;
  maxColliderRadius: number;
  maxGrassClearRadius: number;
  gridQueryScratch: number[];
  occGridQueryScratch: number[];
  colliders: CircleCollider[];
  staticColliders: CircleCollider[];
  grassClearZones: CircleCollider[];
  grassClearBoxes: OrientedBoxClearZone[];
  cameraOccluders: CameraOccluder[];
  staticCameraOccluders: CameraOccluder[];
  cameraOccluderObjects: Object3D[];
  staticCameraOccluderObjects: Object3D[];
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initSpatialState(ctx: SceneContext): void {
  ctx.spatial.colliderGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 8, 8192);
  ctx.spatial.grassClearGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 8, 4096);
  ctx.spatial.grassBoxGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 8, 2048);
  ctx.spatial.occluderGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 12, 8192);
  ctx.spatial.maxColliderRadius = 1.5;
  ctx.spatial.maxGrassClearRadius = 2.0;
  ctx.spatial.gridQueryScratch = [];
  ctx.spatial.occGridQueryScratch = [];
  ctx.spatial.colliders = [];
  ctx.spatial.staticColliders = [];
  ctx.spatial.grassClearZones = [];
  ctx.spatial.grassClearBoxes = [];
  ctx.spatial.cameraOccluders = [];
  ctx.spatial.staticCameraOccluders = [];
  ctx.spatial.cameraOccluderObjects = [];
  ctx.spatial.staticCameraOccluderObjects = [];
}

export function rebuildColliderSpatialIndex(ctx: SceneContext): void {
  const { colliderGrid } = ctx.spatial;
  colliderGrid.clear(ctx.spatial.colliders.length);
  let maxR = 1.5;
  for (let i = 0; i < ctx.spatial.colliders.length; i += 1) {
    const c = ctx.spatial.colliders[i]!;
    if (c.r > maxR) maxR = c.r;
    colliderGrid.insertAABB(i, c.x - c.r, c.z - c.r, c.x + c.r, c.z + c.r);
  }
  ctx.spatial.maxColliderRadius = maxR;
}

export function rebuildGrassClearSpatialIndices(ctx: SceneContext): void {
  const { grassBoxGrid, grassClearGrid } = ctx.spatial;
  grassClearGrid.clear(ctx.spatial.grassClearZones.length);
  let maxR = 1.5;
  for (let i = 0; i < ctx.spatial.grassClearZones.length; i += 1) {
    const z = ctx.spatial.grassClearZones[i]!;
    if (z.r > maxR) maxR = z.r;
    grassClearGrid.insertAABB(i, z.x - z.r, z.z - z.r, z.x + z.r, z.z + z.r);
  }
  ctx.spatial.maxGrassClearRadius = maxR;

  grassBoxGrid.clear(ctx.spatial.grassClearBoxes.length);
  for (let i = 0; i < ctx.spatial.grassClearBoxes.length; i += 1) {
    const b = ctx.spatial.grassClearBoxes[i]!;
    const extX = Math.abs(b.cosY) * b.halfW + Math.abs(b.sinY) * b.halfD + 0.35;
    const extZ = Math.abs(b.sinY) * b.halfW + Math.abs(b.cosY) * b.halfD + 0.35;
    grassBoxGrid.insertAABB(i, b.cx - extX, b.cz - extZ, b.cx + extX, b.cz + extZ);
  }
}

export function rebuildOccluderSpatialIndex(ctx: SceneContext): void {
  const { occluderGrid } = ctx.spatial;
  occluderGrid.clear(ctx.spatial.cameraOccluders.length);
  for (let i = 0; i < ctx.spatial.cameraOccluders.length; i += 1) {
    const occ = ctx.spatial.cameraOccluders[i]!;
    const r = occ.radius + 1.0;
    occluderGrid.insertAABB(i, occ.x - r, occ.z - r, occ.x + r, occ.z + r);
  }
}

export function addGrassClearZone(ctx: SceneContext, x: number, z: number, r: number): void {
  ctx.spatial.grassClearZones.push({ x, z, r });
}

export function addGrassClearBox(ctx: SceneContext, cx: number, cz: number, halfW: number, halfD: number, rotY = 0): void {
  ctx.spatial.grassClearBoxes.push({
    cx,
    cz,
    halfW,
    halfD,
    cosY: Math.cos(rotY),
    sinY: Math.sin(rotY),
  });
}

export function isPointInGrassClearBoxes(ctx: SceneContext, x: number, z: number, extraPad = 0): boolean {
  const { grassBoxGrid, gridQueryScratch } = ctx.spatial;
  const hitCount = grassBoxGrid.queryBox(
    x - extraPad,
    z - extraPad,
    x + extraPad,
    z + extraPad,
    gridQueryScratch,
  );
  for (let k = 0; k < hitCount; k += 1) {
    const box = ctx.spatial.grassClearBoxes[gridQueryScratch[k]!]!;
    const dx = x - box.cx;
    const dz = z - box.cz;
    const localX = dx * box.cosY - dz * box.sinY;
    const localZ = dx * box.sinY + dz * box.cosY;
    if (Math.abs(localX) <= box.halfW + extraPad && Math.abs(localZ) <= box.halfD + extraPad) {
      return true;
    }
  }
  return false;
}

export function addCameraOccluder(
  ctx: SceneContext,
  x: number,
  z: number,
  radius: number,
  height: number,
  minY?: number,
  kind?: CameraOccluder["kind"],
): void {
  ctx.spatial.cameraOccluders.push({
    x,
    z,
    radius,
    height,
    baseY: getGroundHeight(ctx, x, z),
    ...(minY !== undefined ? { minY } : {}),
    ...(kind !== undefined ? { kind } : {}),
  });
}

/**
 * 모든 사령관 마을 입구·스폰·착지 직후 3인칭 카메라 후방/3/4 측면 시야 회랑 판정.
 * 이 회랑 안에 대형 수목·벚나무를 심지 않아 최초 진입 및 18마을 전환 직후 수관 차폐를 원천 차단한다.
 */
export function isInVillageEntranceSightCorridor(ctx: SceneContext, tx: number, tz: number, extraLat = 0): boolean {
  for (let i = 0; i < ctx.core.currentVillages.length; i += 1) {
    const v = ctx.core.currentVillages[i]!;
    const gCos = Math.cos(v.gateAngle);
    const gSin = Math.sin(v.gateAngle);
    const dx = tx - v.x;
    const dz = tz - v.z;
    const along = dx * gCos + dz * gSin;
    const lateral = -dx * gSin + dz * gCos;
    const fanHalfW = 5.8 + Math.max(0, along - (v.radius - 2.6)) * 0.24 + extraLat;
    if (along >= v.radius - 2.6 && along <= v.radius + 12.8 && Math.abs(lateral) < fanHalfW) {
      return true;
    }
  }
  return false;
}

export function hasPropOverlap(ctx: SceneContext, pass: WorldRebuildPass, px: number, pz: number, r: number): boolean {
  const { streetlampAnchors } = ctx.architecture;
  const { placedMicroProps } = pass;
  const lampReachSq = (r + 1.6) * (r + 1.6);
  return placedMicroProps.some((p) => (px - p.x) * (px - p.x) + (pz - p.z) * (pz - p.z) < (p.r + r) * (p.r + r))
  || streetlampAnchors.some((a) => (px - a.x) * (px - a.x) + (pz - a.z) * (pz - a.z) < lampReachSq);
}

// 4a-8. 신규 환경 .glb 구역별 특화 배치 (파고라·마일스톤·들꽃군락·징검다리·산기슭암반·석조아치·건초더미)
export function isClearPropSpot(ctx: SceneContext, pass: WorldRebuildPass, px: number, pz: number, clearance: number, allowNearPlaza = false): boolean {
  const { villages, zones } = pass;
  const r = Math.hypot(px, pz);
  if (!allowNearPlaza && r < 18.0) return false;
  if (r > WORLD_PLAY_RADIUS - 2.0 || !isMeadowGround(ctx, px, pz)) return false;
  if (isInBrookChannel(px, pz, clearance)) return false;
  if (getTerrainBaseHeight(ctx, px, pz) < 0.16) return false;
  if (zones.some((z) => z.kind !== "plaza" && Math.hypot(px - z.x, pz - z.z) < z.radius + clearance)) return false;
  if (villages.some((v) => Math.hypot(px - v.x, pz - v.z) < v.radius + clearance + 0.8)) return false;
  if (isInVillageEntranceSightCorridor(ctx, px, pz)) return false;
  const rd = minRoadDistance(ctx, px, pz);
  if (rd.dist < rd.halfWidth + clearance * 0.75) return false;
  return true;
}

export function isInsideAnyVillage(pass: Pick<WorldRebuildPass, "villages">, px: number, pz: number, extraPad: number): boolean {
  const { villages } = pass;
  for (let vi = 0; vi < villages.length; vi += 1) {
    const v = villages[vi]!;
    const r = v.radius + extraPad;
    const dx = px - v.x;
    const dz = pz - v.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

export function hitsStaticCollider(ctx: SceneContext, px: number, pz: number, extraPad: number): boolean {
  const { colliderGrid, gridQueryScratch } = ctx.spatial;
  const qPad = extraPad + ctx.spatial.maxColliderRadius;
  const n = colliderGrid.queryBox(px - qPad, pz - qPad, px + qPad, pz + qPad, gridQueryScratch);
  for (let k = 0; k < n; k += 1) {
    // 캠프·기념비 충돌체는 정적 충돌체 뒤에 붙는다. 사라진 뒤 풀이 빈 채로 남지 않도록 건너뛴다.
    if (gridQueryScratch[k]! >= ctx.spatial.staticColliders.length) continue;
    const c = ctx.spatial.colliders[gridQueryScratch[k]!]!;
    const r = c.r + extraPad;
    const dx = px - c.x;
    const dz = pz - c.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

export function hitsAnyGrassClearZone(ctx: SceneContext, px: number, pz: number, extraPad: number): boolean {
  const { grassClearGrid, gridQueryScratch } = ctx.spatial;
  const qPad = extraPad + ctx.spatial.maxGrassClearRadius;
  const n = grassClearGrid.queryBox(px - qPad, pz - qPad, px + qPad, pz + qPad, gridQueryScratch);
  for (let k = 0; k < n; k += 1) {
    const z = ctx.spatial.grassClearZones[gridQueryScratch[k]!]!;
    const r = z.r + extraPad;
    const dx = px - z.x;
    const dz = pz - z.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

export function queryCameraOccludersInBox(
  ctx: SceneContext,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  out: CameraOccluder[],
): number {
  const { occGridQueryScratch, occluderGrid } = ctx.spatial;
  out.length = 0;
  const n = occluderGrid.queryBox(minX, minZ, maxX, maxZ, occGridQueryScratch);
  for (let k = 0; k < n; k += 1) {
    out.push(ctx.spatial.cameraOccluders[occGridQueryScratch[k]!]!);
  }
  return out.length;
}
