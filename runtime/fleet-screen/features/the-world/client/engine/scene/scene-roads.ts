/** 길 구간 생성, 길 거리 조회, 길 리본 메쉬, 길가 소품. */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  EqualDepth,
  GLSL3,
  Group,
  LessEqualDepth,
  Mesh,
  ShaderMaterial,
  Vector3,
} from "three";

import type { WorldVillageSpec } from "../../../shared/world-types.js";
import { markSharedMaterial } from "../instanced-buckets.js";
import { ROAD_RIBBON_DEPTH_FRAGMENT, ROAD_RIBBON_FRAGMENT, ROAD_RIBBON_VERTEX } from "../meadow-shaders.js";
import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "../regions/naval-base/layout.js";
import { nearestMainRoadPoint, WORLD_MAIN_ROADS } from "../world-layout.js";
import { WORLD_SPATIAL_GRID_HALF_EXTENT } from "../world-scale.js";
import {
  BRIDGE_EAST,
  BRIDGE_WEST,
  BRIDGES,
  fromBridgeLocal,
} from "./scene-bridges.js";
import type { SceneContext } from "./scene-context.js";
import { freezeStaticObjectTree, hash2, isInBrookChannel, roadRibbonHalfWidth, smoothstep } from "./scene-math.js";
import { addContactShadow, addFenceRun, addHangingStreetlamp, addWoodenSignpost } from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { type Bounds, changedBounds, RebuildInputCollector, type RebuildInputs, touchesAny } from "./scene-rebuild-diff.js";
import { isMeadowGround } from "./scene-regions.js";
import { hasRoadSurface, ROAD_COLUMNS, roadSurface } from "./scene-road-bed.js";
import {
  addRoadInput,
  distSqPointToSegment2D,
  minRoadDistance,
  type PrecomputedRoadSeg,
  rebuildRoadSpatialIndex,
  type RoadSegment,
  sampleRoadPoint,
} from "./scene-road-query.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import { SpatialGrid2D } from "./scene-spatial-grid.js";
import { addGrassClearZone, hasPropOverlap, isClearPropSpot } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import type { SceneFrame } from "./scene-update.js";
import { addBushAndRockCluster, tryAddMeadowTree } from "./scene-vegetation.js";
import { isStonePavedVillage, villageGateRadius } from "./scene-village-theme.js";

export interface RoadsState {
  roadDepthPrepassMat: ShaderMaterial;
  roadRibbonMat: ShaderMaterial;
  precomputedRoads: PrecomputedRoadSeg[];
  roadGrid: SpatialGrid2D;
  roadQueryScratch: number[];
  minRoadDistScratch: { dist: number; halfWidth: number; };
  roadSegments: RoadSegment[];
  /** 구간마다 한 번 구해 둔 길 면. */
  surfaces: WeakMap<RoadSegment, Float64Array>;
  /** 큰 길과 마을 길의 리본. 재건 묶음 밖에 두고 바뀐 구획만 갈아 끼운다. */
  ribbonGroup: Group;
  ribbonTiles: Map<string, RoadRibbonTile>;
  /** `ribbonTiles`를 마지막으로 만들 때의 조건. */
  ribbonInputs: RebuildInputs;
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initRoadsState(ctx: SceneContext): void {
  ctx.roads.precomputedRoads = [];
  ctx.roads.roadGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 16, 2048);
  ctx.roads.roadQueryScratch = [];
  ctx.roads.minRoadDistScratch = { dist: 999, halfWidth: 1.35 };
  ctx.roads.roadSegments = [];
  ctx.roads.surfaces = new WeakMap();
  ctx.roads.ribbonGroup = new Group();
  ctx.roads.ribbonGroup.name = "meadow-road-ribbon-group";
  ctx.roads.ribbonTiles = new Map();
  ctx.roads.ribbonInputs = new Map();
}

/** 길 리본 머티리얼을 만든다. */
export function setupRoadMaterials(ctx: SceneContext): void {
  const { meadowSnowUniform, textures } = ctx.core;

  // 2b. 연속 곡선 흙길 리본 공유 머티리얼 (동일 합집합 마스크 깊이 선패스 + EqualDepth 색 패스 → 교차로 이중 블렌딩 0)
  ctx.roads.roadDepthPrepassMat = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    depthFunc: LessEqualDepth,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: ROAD_RIBBON_VERTEX,
    fragmentShader: ROAD_RIBBON_DEPTH_FRAGMENT,
  }));
  ctx.roads.roadRibbonMat = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    depthFunc: EqualDepth,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: {
      uNight: { value: 0 },
      uSnow: meadowSnowUniform,
      uSunDir: { value: new Vector3(0.5, 0.85, 0.4) },
      uRoadGravel: { value: textures.gravelTile },
      uTurf: { value: textures.turfTile },
      // 값은 렌더러가 장면 안개에서 채운다.
      fogColor: { value: new Color() },
      fogDensity: { value: 0 },
    },
    fog: true,
    vertexShader: ROAD_RIBBON_VERTEX,
    fragmentShader: ROAD_RIBBON_FRAGMENT,
  }));
}

/** 길 리본 한 구획. 재건해도 닿는 것이 바뀌지 않으면 그대로 다시 쓴다. */
interface RoadRibbonTile {
  readonly group: Group;
  readonly geometry: BufferGeometry;
}

/**
 * 모든 비-교량 오솔길 세그먼트를 지형 표면에 밀착하는 구획별 BufferGeometry 리본(깊이 선패스 + 색 패스)으로 생성한다.
 * `keep`이 참이라고 한 구획은 만들지 않고, 모든 구획의 이름을 돌려준다.
 * - 5점 횡단면(0..1)과 전체 도로 합집합 정규 거리(`aRoadEdge`)로 교차로 내부 어두운 경계 띠를 없애고,
 *   정적 가로등/모닥불 온기(`aLampWarm`)를 정점에 베이킹해 야간 가로등 아래만 은은한 호박빛이 스미게 한다.
 */
function buildRoadRibbonTiles(
  ctx: SceneContext,
  segments: readonly RoadSegment[],
  villages: readonly WorldVillageSpec[],
  keep: (key: string, bounds: Bounds) => boolean,
): { readonly keys: ReadonlySet<string>; readonly built: ReadonlyMap<string, RoadRibbonTile> } {
  const { campfireGroundAnchors, lampGroundAnchors } = ctx.architecture;
  const highTierPlazas = villages.filter((v) => isStonePavedVillage(v));
  interface RoadPolylineCache {
    readonly halfW: number;
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
    readonly xs: Float32Array;
    readonly zs: Float32Array;
    readonly seg: RoadSegment;
  }

  const caches: RoadPolylineCache[] = [];
  for (const seg of segments) {
    if (!hasRoadSurface(seg)) continue;
    const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
    const halfW = roadRibbonHalfWidth(seg.width);
    const samples = Math.max(4, Math.ceil(segLen / 0.90));
    const xs = new Float32Array(samples + 1);
    const zs = new Float32Array(samples + 1);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i <= samples; i += 1) {
      const pt = sampleRoadPoint(seg, i / samples);
      xs[i] = pt.x;
      zs[i] = pt.z;
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.z < minZ) minZ = pt.z;
      if (pt.z > maxZ) maxZ = pt.z;
    }
    const pad = halfW + 1.2;
    caches.push({
      halfW,
      minX: minX - pad,
      maxX: maxX + pad,
      minZ: minZ - pad,
      maxZ: maxZ + pad,
      xs,
      zs,
      seg,
    });
  }

  const cacheGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 16, 4096);
  const cacheHits: number[] = [];
  cacheGrid.clear(caches.length);
  for (let i = 0; i < caches.length; i += 1) {
    const c = caches[i]!;
    cacheGrid.insertAABB(i, c.minX, c.minZ, c.maxX, c.maxZ);
  }

  // 모든 비-교량 도로 합집합 기준 정규 거리 (0=중앙선/교차로 내부, 1=최외곽 풀밭 경계)
  const evalUnionRoadEdge = (x: number, z: number): number => {
    let best = 1.6;
    const hitCount = cacheGrid.queryBox(x, z, x, z, cacheHits);
    for (let k = 0; k < hitCount; k += 1) {
      const c = caches[cacheHits[k]!]!;
      if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
      const xs = c.xs;
      const zs = c.zs;
      let minD2 = Infinity;
      for (let i = 0; i < xs.length - 1; i += 1) {
        const ax = xs[i]!;
        const az = zs[i]!;
        const bx = xs[i + 1]!;
        const bz = zs[i + 1]!;
        const d2 = distSqPointToSegment2D(x, z, ax, az, bx, bz);
        if (d2 < minD2) minD2 = d2;
      }
      const norm = Math.sqrt(minD2) / c.halfW;
      if (norm < best) best = norm;
    }
    return best;
  };

  const evalLampWarmth = (x: number, z: number): number => {
    let warm = 0;
    for (let i = 0; i < lampGroundAnchors.length; i += 1) {
      const la = lampGroundAnchors[i]!;
      const dx = x - la.x;
      const dz = z - la.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 34.0) {
        warm += Math.exp(-d2 / 8.0);
      }
    }
    for (let i = 0; i < campfireGroundAnchors.length; i += 1) {
      const ca = campfireGroundAnchors[i]!;
      const dx = x - ca.x;
      const dz = z - ca.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 56.0) {
        warm += Math.exp(-d2 / 14.0) * 1.1;
      }
    }
    return Math.min(1.0, warm);
  };

  // 구획은 구간의 시작점으로 나누므로, 구획의 범위는 그 안 구간들의 범위다. 끝을 늘인 만큼 더 잡는다.
  const chunkBounds = new Map<string, { minX: number; minZ: number; maxX: number; maxZ: number }>();
  const chunkKeys = caches.map((cache) => {
    const key = `${Math.floor(cache.xs[0]! / ROAD_CHUNK_SIZE)}:${Math.floor(cache.zs[0]! / ROAD_CHUNK_SIZE)}`;
    const pad = cache.halfW * 1.28;
    const bounds = chunkBounds.get(key) ?? { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
    bounds.minX = Math.min(bounds.minX, cache.minX - pad);
    bounds.minZ = Math.min(bounds.minZ, cache.minZ - pad);
    bounds.maxX = Math.max(bounds.maxX, cache.maxX + pad);
    bounds.maxZ = Math.max(bounds.maxZ, cache.maxZ + pad);
    chunkBounds.set(key, bounds);
    return key;
  });
  const kept = new Set([...chunkBounds].filter(([key, bounds]) => keep(key, bounds)).map(([key]) => key));

  const chunks = new Map<string, RoadRibbonChunk>();

  for (let si = 0; si < caches.length; si += 1) {
    const cache = caches[si]!;
    const seg = cache.seg;
    const chunkKey = chunkKeys[si]!;
    if (kept.has(chunkKey)) continue;
    let chunk = chunks.get(chunkKey);
    if (!chunk) {
      chunk = { positions: [], roadEdges: [], lampWarms: [], tints: [], indices: [] };
      chunks.set(chunkKey, chunk);
    }
    const { positions, roadEdges, lampWarms, tints, indices } = chunk;
    const vertOffset = positions.length / 3;
    // 세그먼트별 미세 고도 오프셋(0..0.0085m)으로 평지 교차점에서도 깊이 선패스 단일 승자 확정
    // (최대 yLift 0.0285m < 캐릭터 AO 블롭 0.032m < 가로등 헤일로 0.068m)
    const yLift = 0.020 + (si % ROAD_LIFT_STEPS) * 0.00018;

    const surface = roadSurface(ctx, seg);
    const steps = surface.length / 3 / ROAD_COLUMNS - 1;

    for (let i = 0; i <= steps; i += 1) {
      for (let ci = 0; ci < ROAD_COLUMNS; ci += 1) {
        const at = (i * ROAD_COLUMNS + ci) * 3;
        const vx = surface[at]!;
        const vy = surface[at + 1]! + yLift;
        const vz = surface[at + 2]!;
        positions.push(vx, vy, vz);
        let edgeVal = evalUnionRoadEdge(vx, vz);
        // 석재 포장 광장(Tier 3 이상·citadel) 경계에서 네모 급단절 없이 가장자리부터 둥글게 테이퍼 페이드아웃
        for (let hi = 0; hi < highTierPlazas.length; hi += 1) {
          const hv = highTierPlazas[hi]!;
          const dxH = vx - hv.x;
          const dzH = vz - hv.z;
          const dPlaza = Math.hypot(dxH, dzH);
          if (dPlaza < hv.radius + 3.85) {
            let dGate = Math.abs(Math.atan2(dzH, dxH) - hv.gateAngle);
            if (dGate > Math.PI) dGate = Math.PI * 2 - dGate;
            const gateBlend = 1 - smoothstep(0.32, 0.62, dGate);
            const innerR = hv.radius + (1 - gateBlend) * 0.35 - gateBlend * 0.65;
            const outerR = hv.radius + 0.35 + (1 - gateBlend) * 3.50;
            if (dPlaza < outerR) {
              const fadeIntoStone = 1 - smoothstep(innerR, outerR, dPlaza);
              const radialEdge = Math.hypot(edgeVal, fadeIntoStone * 1.18) + fadeIntoStone * 0.16;
              if (radialEdge > edgeVal) edgeVal = radialEdge;
            }
          }
        }
        roadEdges.push(edgeVal);
        lampWarms.push(evalLampWarmth(vx, vz));
        if (seg.tint) {
          const { color, placement } = seg.tint;
          const inside = placement.radius - Math.hypot(vx - placement.x, vz - placement.z);
          tints.push(color.r, color.g, color.b, smoothstep(5, 26, inside));
        } else {
          tints.push(0, 0, 0, 0);
        }
      }

      if (i < steps) {
        const row0 = vertOffset + i * ROAD_COLUMNS;
        const row1 = row0 + ROAD_COLUMNS;
        for (let ci = 0; ci < ROAD_COLUMNS - 1; ci += 1) {
          const a = row0 + ci;
          const b = a + 1;
          const c = row1 + ci;
          const d = c + 1;
          indices.push(a, b, c, b, d, c);
        }
      }
    }
  }

  const built = new Map<string, RoadRibbonTile>();
  for (const [key, chunk] of chunks) built.set(key, createRoadRibbonTile(ctx, chunk));
  return { keys: new Set(chunkKeys), built };
}

/** 재건과 따로 놓이는 짧은 길(캠프 진입로)의 리본. */
export function buildRoadRibbonMesh(
  ctx: SceneContext,
  segments: readonly RoadSegment[],
  villages: readonly WorldVillageSpec[],
): Group | null {
  const { built } = buildRoadRibbonTiles(ctx, segments, villages, () => false);
  if (built.size === 0) return null;
  const group = new Group();
  for (const tile of built.values()) group.add(tile.group);
  return group;
}

/** 보이는 구획의 길만 그리도록 리본을 나누는 한 변(m). */
const ROAD_CHUNK_SIZE = 264;
/** 길마다 다른 미세 높이의 가짓수. */
const ROAD_LIFT_STEPS = 48;

interface RoadRibbonChunk {
  readonly positions: number[];
  readonly roadEdges: number[];
  readonly lampWarms: number[];
  readonly tints: number[];
  readonly indices: number[];
}

function createRoadRibbonTile(ctx: SceneContext, chunk: RoadRibbonChunk): RoadRibbonTile {
  const group = new Group();
  const { roadDepthPrepassMat, roadRibbonMat } = ctx.roads;
  const { positions, roadEdges, lampWarms, tints, indices } = chunk;
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("aRoadEdge", new BufferAttribute(new Float32Array(roadEdges), 1));
  geo.setAttribute("aRoadTint", new BufferAttribute(new Float32Array(tints), 4));
  geo.setAttribute("aLampWarm", new BufferAttribute(new Float32Array(lampWarms), 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();

  const depthMesh = new Mesh(geo, roadDepthPrepassMat);
  depthMesh.renderOrder = 0.5;
  group.add(depthMesh);

  const colorMesh = new Mesh(geo, roadRibbonMat);
  colorMesh.renderOrder = 1;
  group.add(colorMesh);
  return { group, geometry: geo };
}

/** 광장·목교·마을 정문을 잇는 길 구간 목록을 만든다. */
export function buildRoadNetwork(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { villages, zones } = pass;
  const eastNorth = fromBridgeLocal(BRIDGE_EAST, 0, -BRIDGE_EAST.halfSpan - 0.35);
  const eastSouth = (pass.eastSouth = fromBridgeLocal(BRIDGE_EAST, 0, BRIDGE_EAST.halfSpan + 0.45));
  const westNorth = fromBridgeLocal(BRIDGE_WEST, 0, -BRIDGE_WEST.halfSpan - 0.35);
  const westSouth = (pass.westSouth = fromBridgeLocal(BRIDGE_WEST, 0, BRIDGE_WEST.halfSpan + 0.45));

  // 중앙 광장 → 중앙 목교 2기 진입로 + 전체 목교 직선 교량 구간
  ctx.roads.roadSegments.push({ ax: NAVAL_BASE_ENABLED ? 0 : 1.6, az: NAVAL_BASE_ENABLED ? 0 : 2.0, bx: eastNorth.x, bz: eastNorth.z, width: 1.45, curveAmp: 1.35, curvePhase: 0.45 });
  ctx.roads.roadSegments.push({ ax: NAVAL_BASE_ENABLED ? 0 : -2.2, az: NAVAL_BASE_ENABLED ? 0 : 2.2, bx: westNorth.x, bz: westNorth.z, width: 1.40, curveAmp: -1.30, curvePhase: -0.35 });
  for (let bi = 0; bi < BRIDGES.length; bi += 1) {
    const br = BRIDGES[bi]!;
    const bn = fromBridgeLocal(br, 0, -br.halfSpan - 0.4);
    const bs = fromBridgeLocal(br, 0, br.halfSpan + 0.45);
    ctx.roads.roadSegments.push({
      ax: bn.x,
      az: bn.z,
      bx: bs.x,
      bz: bs.z,
      width: br.isOuter ? 1.25 : 1.35,
      curveAmp: 0,
      curvePhase: 0,
      isBridgeDeck: true,
    });
  }

  for (const road of WORLD_MAIN_ROADS) {
    const endX = NAVAL_BASE_ENABLED && road.id === "trunk-harbor"
      ? NAVAL_BASE_LAYOUT.gateApproach.endX - 1.28 * roadRibbonHalfWidth(road.width)
      : Infinity;
    for (let i = 1; i < road.points.length; i += 1) {
      const a = road.points[i - 1]!;
      const b = road.points[i]!;
      // 흙길의 끝단이 반폭 이상 연장되므로 서문 석재 포장 앞에서 미리 자른다.
      if (a.x >= endX) break;
      const t = b.x > endX
        ? (endX - a.x) / (b.x - a.x) : 1;
      ctx.roads.roadSegments.push({
        ax: a.x, az: a.z, bx: t === 1 ? b.x : endX, bz: t === 1 ? b.z : a.z + (b.z - a.z) * t,
        width: road.width, curveAmp: 0, curvePhase: 0,
      });
    }
  }

  // 마을 정문은 가장 가까운 큰 길로 난다.
  for (const v of villages) {
    const gCos = Math.cos(v.gateAngle);
    const gSin = Math.sin(v.gateAngle);
    const gateInnerR = villageGateRadius(v);
    const road = nearestMainRoadPoint(v.x, v.z);
    ctx.roads.roadSegments.push({
      ax: road.x,
      az: road.z,
      bx: v.x + gCos * gateInnerR,
      bz: v.z + gSin * gateInnerR,
      width: 1.40,
      curveAmp: 0,
      curvePhase: 0,
    });
  }

  for (const zSpec of zones) {
    if (zSpec.kind === "plaza" || zSpec.kind === "village" || zSpec.kind === "outpost") continue;
    if (zSpec.kind === "garden") {
      ctx.roads.roadSegments.push({
        ax: eastSouth.x,
        az: eastSouth.z,
        bx: zSpec.x,
        bz: zSpec.z,
        width: 1.30,
        curveAmp: 0.45,
        curvePhase: 0.3,
      });
    }
  }
  rebuildRoadSpatialIndex(ctx);
}

/** 광장 대표 가로등과 길가 가로등·울타리를 놓는다. */
export function placeRoadsideProps(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { streetlampAnchors } = ctx.architecture;
  const { bucketBuilder, villages, zones } = pass;

  // 4. 광장 및 초원 외곽 풍경림 · 울타리 · 길가 가로등 · 갈림길 이정표 · 초원 쉼터 배치
  if (NAVAL_BASE_ENABLED) {
    const { x, z } = NAVAL_BASE_LAYOUT.spawn;
    for (const side of [-1, 1]) {
      addHangingStreetlamp(ctx, bucketBuilder, x + side * 9, z + 3, -side * 0.4, true);
      addHangingStreetlamp(ctx, bucketBuilder, x + side * 12, z - 12, -side * 0.8, true);
    }
  } else {
    // 중앙 광장 대표 가로등 4기 (넓힌 광장·우체통·원탁·연못 여유 확보)
    addHangingStreetlamp(ctx, bucketBuilder, -6.2, -5.8, 0.4, true);
    addHangingStreetlamp(ctx, bucketBuilder, 5.8, -6.4, -0.4, true);
    addHangingStreetlamp(ctx, bucketBuilder, 8.6, 5.2, -0.8, true);
    addHangingStreetlamp(ctx, bucketBuilder, -9.2, 5.8, 0.8, true);
  }

  // 4a-1. 큰 길을 따라 가로등과 낮은 울타리를 번갈아 놓는다.
  for (const [roadIndex, road] of WORLD_MAIN_ROADS.entries()) {
    const isTrunk = road.width >= 1.8;
    const lampGap = isTrunk ? 38 : 58;
    walkRoad(road.points, lampGap, lampGap * 0.45, (x, z, dirX, dirZ, index) => {
      const side = (roadIndex + index) % 2 === 0 ? 1 : -1;
      const offset = road.width + 1.15;
      const lx = x - dirZ * offset * side;
      const lz = z + dirX * offset * side;
      // 초원에서 서문 아치가 보이도록 마지막 길가 가로등은 생략한다.
      if (NAVAL_BASE_ENABLED && road.id === "trunk-harbor" && lx > NAVAL_BASE_LAYOUT.gate.x - lampGap) return;
      if (getTerrainBaseHeight(ctx, lx, lz) < 0.16 || isInBrookChannel(lx, lz, 1.4) || !isMeadowGround(ctx, lx, lz)) return;
      if (Math.hypot(lx, lz) < 15.5) return;
      if (zones.some((zone) => zone.kind !== "plaza" && Math.hypot(lx - zone.x, lz - zone.z) < zone.radius + 2.0)) return;
      if (villages.some((v) => Math.hypot(lx - v.x, lz - v.z) < v.radius + 2.2)) return;
      if (streetlampAnchors.some((anchor) => Math.hypot(lx - anchor.x, lz - anchor.z) < 9.2)) return;
      const rd = minRoadDistance(ctx, lx, lz);
      if (rd.dist < rd.halfWidth + 0.7) return;
      addHangingStreetlamp(ctx, bucketBuilder, lx, lz, Math.atan2(dirZ * side, -dirX * side), true);
    });

    // 길가 목장 울타리(4기둥) — 막히면 반대편을 한 번 더 본다.
    walkRoad(road.points, 74, 34, (x, z, dirX, dirZ, index) => {
      const offset = roadRibbonHalfWidth(road.width) + 1.15;
      const firstSide = (roadIndex + index) % 2 === 0 ? -1 : 1;
      for (const side of [firstSide, -firstSide]) {
        const mx = x - dirZ * offset * side;
        const mz = z + dirX * offset * side;
        const clear =
          !isInBrookChannel(mx, mz, 4.5)
          && Math.hypot(mx, mz) > 17.5
          && isMeadowGround(ctx, mx, mz)
          && !zones.some((zone) => zone.kind !== "plaza" && Math.hypot(mx - zone.x, mz - zone.z) < zone.radius + 4.5)
          && !villages.some((v) => Math.hypot(mx - v.x, mz - v.z) < v.radius + 5);
        if (clear && addFenceRun(ctx, bucketBuilder, mx - dirX * 3.6, mz - dirZ * 3.6, mx + dirX * 3.6, mz + dirZ * 3.6, 4)) break;
      }
    });
  }
}

/** 길을 걷는 내내 가까운 볼거리가 이어지도록 길섶에 나무·덤불·들꽃·바위를 놓는다. */
export function dressRoadsides(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, gladeFlowerAnchors, placedMicroProps } = pass;
  const treeKinds = ["oak", "blossom", "birch", "pine", "cypress"] as const;
  for (const road of WORLD_MAIN_ROADS) {
    for (const side of [-1, 1] as const) {
      walkRoad(road.points, 13, side > 0 ? 4 : 10.5, (x, z, dirX, dirZ) => {
        const roll = hash2(x * 1.7, z * 2.3);
        const offset = road.width + 2.6 + hash2(z * 1.3, x * 3.1) * 8.5;
        const px = x - dirZ * offset * side;
        const pz = z + dirX * offset * side;
        if (roll < 0.40) {
          const kind = treeKinds[Math.floor(hash2(Math.floor(px / 90), Math.floor(pz / 90)) * treeKinds.length)]!;
          tryAddMeadowTree(ctx, pass, px, pz, 0.98 + hash2(px, pz) * 0.6, kind, 1.4, 4.2);
          return;
        }
        if (!isClearPropSpot(ctx, pass, px, pz, 1.2) || hasPropOverlap(ctx, pass, px, pz, 1.2)) return;
        const y = getTerrainBaseHeight(ctx, px, pz);
        const rotationY = hash2(pz, px) * Math.PI * 2;
        if (roll < 0.62) {
          addBushAndRockCluster(ctx, bucketBuilder, px, pz, 0.9 + hash2(px, pz) * 0.5);
        } else if (roll < 0.88 && assetRegistry.hasCustomModel("wildflower-cluster")) {
          for (let k = 0; k < 3; k += 1) {
            const angle = rotationY + k * 2.1;
            const fx = px + Math.cos(angle) * 1.1;
            const fz = pz + Math.sin(angle) * 1.1;
            queueInstancedSlot(ctx, "wildflower-cluster", { x: fx, y: getTerrainBaseHeight(ctx, fx, fz) - 0.02, z: fz, rotationY: angle, scale: 0.95 + hash2(fx, fz) * 0.4 });
          }
          gladeFlowerAnchors.push({ x: px, z: pz, count: 12, minR: 0.8, spread: 3.2, hasModel: true });
        } else if (assetRegistry.hasCustomModel("mossy-boulder")) {
          const scale = 0.8 + hash2(px, pz) * 0.5;
          queueInstancedSlot(ctx, "mossy-boulder", { x: px, y: y - 0.03, z: pz, rotationY, scale });
          addContactShadow(ctx, bucketBuilder, px, pz, 1.05 * scale, 0.85 * scale, rotationY);
          addGrassClearZone(ctx, px, pz, 1.25 * scale);
          ctx.spatial.colliders.push({ x: px, z: pz, r: 0.95 * scale });
        }
        placedMicroProps.add(px, pz, 1.4);
      });
    }
  }
}

/** 꺾은선을 따라 일정한 간격마다 자리와 진행 방향을 알린다. */
function walkRoad(
  points: readonly { readonly x: number; readonly z: number }[],
  gap: number,
  start: number,
  visit: (x: number, z: number, dirX: number, dirZ: number, index: number) => void,
): void {
  let next = start;
  let index = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 0.001) continue;
    const dirX = (b.x - a.x) / length;
    const dirZ = (b.z - a.z) / length;
    while (next <= length) {
      visit(a.x + dirX * next, a.z + dirZ * next, dirX, dirZ, index);
      index += 1;
      next += gap;
    }
    next -= length;
  }
}

/** 갈림길 방향 이정표를 놓는다. */
export function placeCrossroadSigns(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { bucketBuilder, eastSouth, villages, westSouth, worldEpochGroup, zones } = pass;

  // 4a-2. 주요 갈림길 나무 방향 이정표
  const crossroadSigns: readonly [number, number, number][] = [
    [3.2, -17.8, 0.18],
    [-17.8, -14.5, -0.52],
    [eastSouth.x + 2.8, eastSouth.z + 2.8, 2.85],
    [westSouth.x - 2.8, westSouth.z + 2.6, -2.75],
    [4.6, -94.0, 0.08],
    [-64.0, -20.0, -1.15],
    [64.0, -20.0, 1.15],
    [11.6, 100.0, 3.05],
    [10.8, -173.0, 0.05],
    [177.0, -32.0, 1.35],
    [-177.0, -32.0, -1.35],
    [-11.2, 177.0, 3.1],
    [95.0, -146.0, 0.78],
    [-95.0, -146.0, -0.78],
    [92.0, 148.0, 2.4],
    [-92.0, 148.0, -2.4],
  ];
  for (const [sx, sz, syaw] of crossroadSigns) {
    const sy = getTerrainBaseHeight(ctx, sx, sz);
    if (sy < 0.18 || isInBrookChannel(sx, sz, 1.6) || !isMeadowGround(ctx, sx, sz)) continue;
    if (zones.some((z) => z.kind !== "plaza" && Math.hypot(sx - z.x, sz - z.z) < z.radius + 2.0)) continue;
    if (villages.some((v) => Math.hypot(sx - v.x, sz - v.z) < v.radius + 2.4)) continue;
    const rd = minRoadDistance(ctx, sx, sz);
    if (rd.dist < rd.halfWidth + 0.65) continue;
    addWoodenSignpost(ctx, bucketBuilder, worldEpochGroup, sx, sz, syaw, false);
  }
}

/** 길가 석조 마일스톤을 놓는다. */
export function placeRoadMilestones(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, placedMicroProps, villages } = pass;

  // (b) 길가 석조 이정표 마일스톤 (road-milestone.glb)
  if (assetRegistry.hasCustomModel("road-milestone")) {
    const milestoneCoords: [number, number, number][] = [[4.2, -16.2, 0.25]];
    for (const [roadIndex, road] of WORLD_MAIN_ROADS.entries()) {
      walkRoad(road.points, 130, 64, (x, z, dirX, dirZ, index) => {
        const side = (roadIndex + index) % 2 === 0 ? -1 : 1;
        const offset = road.width + 1.30;
        const mx = x - dirZ * offset * side;
        const mz = z + dirX * offset * side;
        const rd = minRoadDistance(ctx, mx, mz);
        if (
          getTerrainBaseHeight(ctx, mx, mz) < 0.16
          || isInBrookChannel(mx, mz, 1.6)
          || !isMeadowGround(ctx, mx, mz)
          || Math.hypot(mx, mz) < 18.0
          || rd.dist < rd.halfWidth + 0.7
          || villages.some((v) => Math.hypot(mx - v.x, mz - v.z) < v.radius + 2.4)
          || hasPropOverlap(ctx, pass, mx, mz, 1.4)
        ) {
          return;
        }
        milestoneCoords.push([mx, mz, Math.atan2(dirZ * side, -dirX * side)]);
      });
    }
    for (const [mx, mz, myaw] of milestoneCoords) {
      const my = getTerrainBaseHeight(ctx, mx, mz);
      if (my < 0.14) continue;
      queueInstancedSlot(ctx, "road-milestone", { x: mx, y: my, z: mz, rotationY: myaw, scale: 1.0 });
      addContactShadow(ctx, bucketBuilder, mx, mz, 0.56, 0.48, myaw);
      addGrassClearZone(ctx, mx, mz, 0.85);
      ctx.spatial.colliders.push({ x: mx, z: mz, r: 0.48 });
      placedMicroProps.add(mx, mz, 1.2);
    }
  }
}

/** 가로등·모닥불 앵커 수집이 끝난 뒤 길 리본 메쉬를 올린다. */
export function mountRoadRibbon(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { root } = ctx.core;
  const { ribbonGroup, ribbonTiles, roadSegments } = ctx.roads;
  // 4a. 끊김 없는 연속 곡선 오솔길 리본 메쉬 (가로등·모닥불 앵커 수집 완료 후 정점 온기 베이킹 + 교차로 깊이 선패스)
  const inputs = collectRibbonInputs(ctx, pass.villages);
  const changed = changedBounds(ctx.roads.ribbonInputs, inputs);
  const { keys, built } = buildRoadRibbonTiles(ctx, roadSegments, pass.villages, (key, bounds) =>
    ribbonTiles.has(key) && !touchesAny(changed, bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ));
  for (const [key, tile] of [...ribbonTiles]) {
    if (keys.has(key) && !built.has(key)) continue;
    ribbonGroup.remove(tile.group);
    tile.geometry.dispose();
    ribbonTiles.delete(key);
  }
  for (const [key, tile] of built) {
    ribbonTiles.set(key, tile);
    ribbonGroup.add(tile.group);
    freezeStaticObjectTree(tile.group);
  }
  ctx.roads.ribbonInputs = inputs;
  if (!ribbonGroup.parent) root.add(ribbonGroup);
}

export function disposeRoadRibbon(ctx: SceneContext): void {
  for (const tile of ctx.roads.ribbonTiles.values()) tile.geometry.dispose();
  ctx.roads.ribbonTiles.clear();
  ctx.roads.ribbonGroup.removeFromParent();
}

/** 길 리본의 모양, 가장자리, 등불 온기를 정하는 것 가운데 재건 때 바뀔 수 있는 것. */
function collectRibbonInputs(ctx: SceneContext, villages: readonly WorldVillageSpec[]): RebuildInputs {
  const { campfireGroundAnchors, lampGroundAnchors } = ctx.architecture;
  const inputs = new RebuildInputCollector();
  let order = 0;
  for (const segment of ctx.roads.roadSegments) {
    if (!hasRoadSurface(segment)) continue;
    // 교차로에서 이길 쪽을 정하는 높이 차이는 길의 순번을 따른다.
    addRoadInput(inputs, segment, `${order % ROAD_LIFT_STEPS}`);
    order += 1;
  }
  for (const v of villages) {
    inputs.addCircle(`v${v.x},${v.z},${v.radius},${v.gateAngle},${v.overallTier},${isStonePavedVillage(v)}`, v.x, v.z, v.radius + 6);
  }
  for (const t of ctx.terrain.terrainZoneCache) inputs.addCircle(`t${t.x},${t.z},${t.outerR},${t.targetH}`, t.x, t.z, t.outerR);
  for (const a of lampGroundAnchors) inputs.addCircle(`l${a.x},${a.z}`, a.x, a.z, 6);
  for (const a of campfireGroundAnchors) inputs.addCircle(`c${a.x},${a.z}`, a.x, a.z, 7.6);
  return inputs.finish();
}

/** 길 리본 셰이더 유니폼을 갱신한다. */
export function updateRoadRibbon(ctx: SceneContext, frame: SceneFrame): void {
  const { roadRibbonMat } = ctx.roads;
  const { nightFactor, sunDir } = frame;

  roadRibbonMat.uniforms["uNight"]!.value = nightFactor;
  (roadRibbonMat.uniforms["uSunDir"]!.value as Vector3).copy(sunDir);
}
