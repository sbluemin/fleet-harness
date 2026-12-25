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
import { brookProfile } from "../brook-geometry.js";
import { markSharedMaterial } from "../instanced-buckets.js";
import { ROAD_RIBBON_DEPTH_FRAGMENT, ROAD_RIBBON_FRAGMENT, ROAD_RIBBON_VERTEX } from "../meadow-shaders.js";
import { WORLD_PLAY_RADIUS, WORLD_SPATIAL_GRID_HALF_EXTENT } from "../world-scale.js";
import {
  BRIDGE_EAST,
  BRIDGE_EAST_OUTER,
  BRIDGE_WEST,
  BRIDGE_WEST_OUTER,
  BRIDGES,
  fromBridgeLocal,
} from "./scene-bridges.js";
import type { SceneContext } from "./scene-context.js";
import { freezeStaticObjectTree, hash2, isInBrookChannel, roadRibbonHalfWidth, smoothstep } from "./scene-math.js";
import { addContactShadow, addFenceRun, addHangingStreetlamp, addWoodenSignpost } from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import {
  distSqPointToSegment2D,
  minRoadDistance,
  type PrecomputedRoadSeg,
  rebuildRoadSpatialIndex,
  type RoadSegment,
  sampleRoadFrame,
  sampleRoadPoint,
} from "./scene-road-query.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import { SpatialGrid2D } from "./scene-spatial-grid.js";
import { addGrassClearZone, hasPropOverlap } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import type { SceneFrame } from "./scene-update.js";
import { isStonePavedVillage, villageGateRadius } from "./scene-village-theme.js";

export interface RoadsState {
  roadDepthPrepassMat: ShaderMaterial;
  roadRibbonMat: ShaderMaterial;
  precomputedRoads: PrecomputedRoadSeg[];
  roadGrid: SpatialGrid2D;
  roadQueryScratch: number[];
  minRoadDistScratch: { dist: number; halfWidth: number; };
  roadSegments: RoadSegment[];
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initRoadsState(ctx: SceneContext): void {
  ctx.roads.precomputedRoads = [];
  ctx.roads.roadGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 16, 2048);
  ctx.roads.roadQueryScratch = [];
  ctx.roads.minRoadDistScratch = { dist: 999, halfWidth: 1.35 };
  ctx.roads.roadSegments = [];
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
      uRoadGravel: { value: textures.villageGravelBump },
      // 값은 렌더러가 장면 안개에서 채운다.
      fogColor: { value: new Color() },
      fogDensity: { value: 0 },
    },
    fog: true,
    vertexShader: ROAD_RIBBON_VERTEX,
    fragmentShader: ROAD_RIBBON_FRAGMENT,
  }));
}

/**
 * 모든 비-교량 오솔길 세그먼트를 지형 표면에 밀착하는 단일 병합 BufferGeometry 리본(깊이 선패스 + 색 패스)으로 생성한다.
 * - 5점 횡단면(0..1)과 전체 도로 합집합 정규 거리(`aRoadEdge`)로 교차로 내부 어두운 경계 띠를 없애고,
 *   정적 가로등/모닥불 온기(`aLampWarm`)를 정점에 베이킹해 야간 가로등 아래만 은은한 호박빛이 스미게 한다.
 */
export function buildRoadRibbonMesh(
  ctx: SceneContext,
  segments: readonly RoadSegment[],
  villages: readonly WorldVillageSpec[],
): Group | null {
  const { roadDepthPrepassMat, roadRibbonMat } = ctx.roads;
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
    readonly segLen: number;
  }

  const caches: RoadPolylineCache[] = [];
  for (const seg of segments) {
    if (seg.isBridgeDeck) continue;
    const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
    if (segLen < 0.4) continue;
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
      segLen,
    });
  }

  if (caches.length === 0) return null;

  // 모든 비-교량 도로 합집합 기준 정규 거리 (0=중앙선/교차로 내부, 1=최외곽 풀밭 경계)
  const evalUnionRoadEdge = (x: number, z: number): number => {
    let best = 1.6;
    for (let ci = 0; ci < caches.length; ci += 1) {
      const c = caches[ci]!;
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

  const positions: number[] = [];
  const roadEdges: number[] = [];
  const lampWarms: number[] = [];
  const indices: number[] = [];
  const COLS = 5;
  let vertOffset = 0;

  for (let si = 0; si < caches.length; si += 1) {
    const cache = caches[si]!;
    const seg = cache.seg;
    const segLen = cache.segLen;
    const halfW = cache.halfW;
    // 교차점/정문 접합부 틈새를 막고 단독 끝단은 합집합 거리(>= 1.28)로 알파 0까지 둥글게 페이드되도록 연장
    const extT = Math.min(0.35, (halfW * 1.28) / segLen);
    const steps = Math.max(6, Math.ceil((segLen * (1 + extT * 2)) / 0.72));
    // 세그먼트별 미세 고도 오프셋(0..0.0085m)으로 평지 교차점에서도 깊이 선패스 단일 승자 확정
    // (최대 yLift 0.0285m < 캐릭터 AO 블롭 0.032m < 가로등 헤일로 0.068m)
    const yLift = 0.020 + (si % 48) * 0.00018;

    for (let i = 0; i <= steps; i += 1) {
      const uStep = i / steps;
      const tRaw = -extT + uStep * (1 + extT * 2);
      const t = Math.max(0, Math.min(1, tRaw));
      const pt = sampleRoadFrame(seg, t);
      const extraAlong = (tRaw - t) * segLen;
      const cx = pt.x + pt.dirX * extraAlong;
      const cz = pt.z + pt.dirZ * extraAlong;
      const sideX = pt.nx;
      const sideZ = pt.nz;

      for (let ci = 0; ci < COLS; ci += 1) {
        const offsetFrac = (ci / (COLS - 1)) * 2 - 1; // -1, -0.5, 0, 0.5, 1
        const vx = cx + sideX * halfW * offsetFrac;
        const vz = cz + sideZ * halfW * offsetFrac;
        const vy = Math.max(0.12, getTerrainBaseHeight(ctx, vx, vz)) + yLift;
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
      }

      if (i < steps) {
        const row0 = vertOffset + i * COLS;
        const row1 = row0 + COLS;
        for (let ci = 0; ci < COLS - 1; ci += 1) {
          const a = row0 + ci;
          const b = a + 1;
          const c = row1 + ci;
          const d = c + 1;
          indices.push(a, b, c, b, d, c);
        }
      }
    }
    vertOffset += (steps + 1) * COLS;
  }

  if (positions.length === 0) return null;
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("aRoadEdge", new BufferAttribute(new Float32Array(roadEdges), 1));
  geo.setAttribute("aLampWarm", new BufferAttribute(new Float32Array(lampWarms), 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();

  const group = new Group();
  group.name = "meadow-road-ribbon-group";

  const depthMesh = new Mesh(geo, roadDepthPrepassMat);
  depthMesh.renderOrder = 0.5;
  depthMesh.frustumCulled = false;
  group.add(depthMesh);

  const colorMesh = new Mesh(geo, roadRibbonMat);
  colorMesh.renderOrder = 1;
  colorMesh.frustumCulled = false;
  group.add(colorMesh);

  return group;
}

/** 광장·목교·마을 정문을 잇는 길 구간 목록을 만든다. */
export function buildRoadNetwork(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { villages, zones } = pass;
  const eastNorth = fromBridgeLocal(BRIDGE_EAST, 0, -BRIDGE_EAST.halfSpan - 0.35);
  const eastSouth = (pass.eastSouth = fromBridgeLocal(BRIDGE_EAST, 0, BRIDGE_EAST.halfSpan + 0.45));
  const westNorth = fromBridgeLocal(BRIDGE_WEST, 0, -BRIDGE_WEST.halfSpan - 0.35);
  const westSouth = (pass.westSouth = fromBridgeLocal(BRIDGE_WEST, 0, BRIDGE_WEST.halfSpan + 0.45));
  const rightmostBridge = BRIDGES.reduce((best, cur) => (cur.x > best.x ? cur : best), BRIDGE_EAST_OUTER);
  const leftmostBridge = BRIDGES.reduce((best, cur) => (cur.x < best.x ? cur : best), BRIDGE_WEST_OUTER);
  const eastOuterNorth = fromBridgeLocal(rightmostBridge, 0, -rightmostBridge.halfSpan - 0.4);
  const eastOuterSouth = fromBridgeLocal(rightmostBridge, 0, rightmostBridge.halfSpan + 0.45);
  const westOuterNorth = fromBridgeLocal(leftmostBridge, 0, -leftmostBridge.halfSpan - 0.4);
  const westOuterSouth = fromBridgeLocal(leftmostBridge, 0, leftmostBridge.halfSpan + 0.45);

  // 중앙 광장 → 중앙 목교 2기 진입로 + 전체 목교 직선 교량 구간
  ctx.roads.roadSegments.push({ ax: 1.6, az: 2.0, bx: eastNorth.x, bz: eastNorth.z, width: 1.45, curveAmp: 1.35, curvePhase: 0.45 });
  ctx.roads.roadSegments.push({ ax: -2.2, az: 2.2, bx: westNorth.x, bz: westNorth.z, width: 1.40, curveAmp: -1.30, curvePhase: -0.35 });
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

  const villageGateNodes: {
    readonly v: WorldVillageSpec;
    readonly outerX: number;
    readonly outerZ: number;
    readonly isSouth: boolean;
  }[] = [];

  for (let vi = 0; vi < villages.length; vi += 1) {
    const v = villages[vi]!;
    const gCos = Math.cos(v.gateAngle);
    const gSin = Math.sin(v.gateAngle);
    const gateInnerR = villageGateRadius(v);
    const gateInnerX = v.x + gCos * gateInnerR;
    const gateInnerZ = v.z + gSin * gateInnerR;
    const gateOuterX = v.x + gCos * (v.radius + 2.8);
    const gateOuterZ = v.z + gSin * (v.radius + 2.8);
    const isSouth = v.z > brookProfile(v.x).centerZ + 1.5;
    villageGateNodes.push({ v, outerX: gateOuterX, outerZ: gateOuterZ, isSouth });

    // 1) 정문 앞마당 → 정문 입구 직선 에이프런 (울타리 측면 관통 방지)
    ctx.roads.roadSegments.push({
      ax: gateOuterX,
      az: gateOuterZ,
      bx: gateInnerX,
      bz: gateInnerZ,
      width: 1.40,
      curveAmp: 0,
      curvePhase: 0,
    });
    // 2) 광장/남부 목교 남단 → 정문 앞마당 자연스러운 다중 하모닉 S자 시골 오솔길 (직선 바퀴살 느낌 탈피)
    const startPt = isSouth
      ? (v.x >= -2 ? eastSouth : westSouth)
      : { x: 0, z: -1.2 };
    const segLen = Math.hypot(gateOuterX - startPt.x, gateOuterZ - startPt.z);
    const baseSign = vi % 2 === 0 ? 1 : -1;
    const baseCurveAmp = segLen >= 16 ? Math.min(5.2, Math.max(3.2, segLen * 0.115)) : 1.15;
    const curvePhase = (hash2(v.x, v.z) - 0.5) * 0.55;
    const curvePhase2 = 0.65 + (hash2(v.z, v.x) - 0.5) * 0.6;
    // 중간 경유 마을 석재 담장을 정면 관통하지 않도록 두 곡률 부호의 최소 여유 거리를 비교해 우회 방향 선택
    const scoreMainRoadSign = (s: number): number => {
      const cand: RoadSegment = {
        ax: startPt.x,
        az: startPt.z,
        bx: gateOuterX,
        bz: gateOuterZ,
        width: 1.35,
        curveAmp: baseCurveAmp * s,
        curvePhase,
        curveAmp2: segLen >= 22 ? baseCurveAmp * s * -0.34 : 0,
        curvePhase2,
      };
      let minMargin = Infinity;
      for (const st of [0.25, 0.42, 0.58, 0.75]) {
        const pt = sampleRoadPoint(cand, st);
        for (let oi = 0; oi < villages.length; oi += 1) {
          if (oi === vi) continue;
          const ov = villages[oi]!;
          const margin = Math.hypot(pt.x - ov.x, pt.z - ov.z) - (ov.radius + 2.6);
          if (margin < minMargin) minMargin = margin;
        }
      }
      return minMargin;
    };
    const posMargin = scoreMainRoadSign(baseSign);
    const negMargin = posMargin < 0 ? scoreMainRoadSign(-baseSign) : posMargin;
    const sign = negMargin > posMargin + 0.35 ? -baseSign : baseSign;
    const curveAmp = baseCurveAmp * sign;
    const curveAmp2 = segLen >= 22 ? curveAmp * -0.34 : 0;
    ctx.roads.roadSegments.push({
      ax: startPt.x,
      az: startPt.z,
      bx: gateOuterX,
      bz: gateOuterZ,
      width: 1.35,
      curveAmp,
      curvePhase,
      curveAmp2,
      curvePhase2,
      isMainRoad: true,
    });
  }

  // 1b. 외곽 순환 산책로(Outer Scenic Ring Loop): 동/서 외곽 목교 2기와 인접 마을 정문 앞마당을 자연 곡선으로 순환 연결
  const northLoop = villageGateNodes
    .filter((n) => !n.isSouth)
    .sort((a, b) => a.v.x - b.v.x);
  const southLoop = villageGateNodes
    .filter((n) => n.isSouth)
    .sort((a, b) => b.v.x - a.v.x);

  const pushScenicLoopLeg = (ax: number, az: number, bx: number, bz: number, idx: number, preferOutward: boolean) => {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 6.0) return;
    const midX = (ax + bx) * 0.5;
    const midZ = (az + bz) * 0.5;
    const dx = (bx - ax) / len;
    const dz = (bz - az) / len;
    const perpX = -dz;
    const perpZ = dx;
    // 마을 중심과 겹치지 않는 방향으로 자연스러운 시골길 굽이(3.2..5.4m) 부여
    const baseAmp = Math.min(5.4, Math.max(3.2, len * 0.11));
    const dotOrigin = perpX * midX + perpZ * midZ;
    let dirSign = preferOutward ? (dotOrigin >= 0 ? 1 : -1) : (idx % 2 === 0 ? 1 : -1);
    // 후보 곡선의 전 구간(25/50/75%) 중 다른 마을과 겹치는 정도가 적은 방향으로 우회
    const phase1 = (hash2(ax, bz) - 0.5) * 0.45;
    const scoreLoopSign = (s: number): number => {
      const cand: RoadSegment = {
        ax,
        az,
        bx,
        bz,
        width: 1.24,
        curveAmp: baseAmp * s,
        curvePhase: phase1,
        curveAmp2: baseAmp * -0.26 * s,
        curvePhase2: 0.7,
      };
      let minMargin = Infinity;
      for (const st of [0.25, 0.50, 0.75]) {
        const pt = sampleRoadPoint(cand, st);
        for (let vi2 = 0; vi2 < villages.length; vi2 += 1) {
          const v2 = villages[vi2]!;
          const margin = Math.hypot(pt.x - v2.x, pt.z - v2.z) - (v2.radius + 2.4);
          if (margin < minMargin) minMargin = margin;
        }
      }
      return minMargin;
    };
    const curMargin = scoreLoopSign(dirSign);
    if (curMargin < 0 && scoreLoopSign(-dirSign) > curMargin + 0.35) {
      dirSign = -dirSign;
    }
    ctx.roads.roadSegments.push({
      ax,
      az,
      bx,
      bz,
      width: 1.24,
      curveAmp: baseAmp * dirSign,
      curvePhase: phase1,
      curveAmp2: baseAmp * -0.26 * dirSign,
      curvePhase2: 0.7,
      isMainRoad: len >= 20,
    });
  };

  if (northLoop.length > 0) {
    pushScenicLoopLeg(westOuterNorth.x, westOuterNorth.z, northLoop[0]!.outerX, northLoop[0]!.outerZ, 0, false);
    for (let i = 0; i < northLoop.length - 1; i += 1) {
      const a = northLoop[i]!;
      const b = northLoop[i + 1]!;
      pushScenicLoopLeg(a.outerX, a.outerZ, b.outerX, b.outerZ, i + 1, false);
    }
    const lastN = northLoop[northLoop.length - 1]!;
    pushScenicLoopLeg(lastN.outerX, lastN.outerZ, eastOuterNorth.x, eastOuterNorth.z, northLoop.length + 1, false);
  }
  if (southLoop.length > 0) {
    pushScenicLoopLeg(eastOuterSouth.x, eastOuterSouth.z, southLoop[0]!.outerX, southLoop[0]!.outerZ, 10, false);
    for (let i = 0; i < southLoop.length - 1; i += 1) {
      const a = southLoop[i]!;
      const b = southLoop[i + 1]!;
      pushScenicLoopLeg(a.outerX, a.outerZ, b.outerX, b.outerZ, 11 + i, false);
    }
    const lastS = southLoop[southLoop.length - 1]!;
    pushScenicLoopLeg(lastS.outerX, lastS.outerZ, westOuterSouth.x, westOuterSouth.z, 20, false);
  } else if (northLoop.length > 0) {
    pushScenicLoopLeg(eastOuterSouth.x, eastOuterSouth.z, westOuterSouth.x, westOuterSouth.z, 21, true);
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
  // 중앙 광장 대표 가로등 4기 (넓힌 광장·우체통·원탁·연못 여유 확보)
  addHangingStreetlamp(ctx, bucketBuilder, -6.2, -5.8, 0.4, true);
  addHangingStreetlamp(ctx, bucketBuilder, 5.8, -6.4, -0.4, true);
  addHangingStreetlamp(ctx, bucketBuilder, 8.6, 5.2, -0.8, true);
  addHangingStreetlamp(ctx, bucketBuilder, -9.2, 5.8, 0.8, true);

  // 4a-1. 34~60m 장거리 마을 간 오솔길 양옆 길가 가로등 + 낮은 시골 울타리 + 정문 앞 디딤돌 (0 추가 draw call)
  for (let si = 0; si < ctx.roads.roadSegments.length; si += 1) {
    const seg = ctx.roads.roadSegments[si]!;
    if (!seg.isMainRoad) continue;
    const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
    if (segLen < 18) continue;
    const stops: readonly number[] = segLen >= 38 ? [0.27, 0.53, 0.77] : [0.35, 0.67];
    for (let k = 0; k < stops.length; k += 1) {
      const pt = sampleRoadPoint(seg, stops[k]!);
      const side = (si + k) % 2 === 0 ? 1 : -1;
      const offset = seg.width + 1.15;
      const lx = pt.x + pt.perpX * offset * side;
      const lz = pt.z + pt.perpZ * offset * side;
      const ly = getTerrainBaseHeight(ctx, lx, lz);
      if (ly < 0.16 || isInBrookChannel(lx, lz, 1.4)) continue;
      if (Math.hypot(lx, lz) < 15.5 || Math.hypot(lx, lz) > WORLD_PLAY_RADIUS - 3.5) continue;
      if (zones.some((z) => z.kind !== "plaza" && Math.hypot(lx - z.x, lz - z.z) < z.radius + 2.0)) continue;
      if (villages.some((v) => Math.hypot(lx - v.x, lz - v.z) < v.radius + 2.2)) continue;
      if (streetlampAnchors.some((a) => Math.hypot(lx - a.x, lz - a.z) < 9.2)) continue;
      const armYaw = Math.atan2(-pt.perpX * side, -pt.perpZ * side);
      addHangingStreetlamp(ctx, bucketBuilder, lx, lz, armYaw, true);
    }

    // 긴 오솔길 중간 굽이에 소박한 목장 울타리(4기둥) — 도로 침범 시 반대편 1회 재시도 후 불가 시 생략
    if (segLen >= 24) {
      const midT = 0.44 + (si % 3) * 0.08;
      const fSide = si % 2 === 0 ? -1 : 1;
      const fSpanT = Math.min(0.14, 3.6 / segLen);
      const pA = sampleRoadFrame(seg, Math.max(0.15, midT - fSpanT));
      const pB = sampleRoadFrame(seg, Math.min(0.85, midT + fSpanT));
      const fOff = roadRibbonHalfWidth(seg.width) + 1.15;
      for (const side of [fSide, -fSide]) {
        const fax = pA.x + pA.nx * fOff * side;
        const faz = pA.z + pA.nz * fOff * side;
        const fbx = pB.x + pB.nx * fOff * side;
        const fbz = pB.z + pB.nz * fOff * side;
        const fmx = (fax + fbx) * 0.5;
        const fmz = (faz + fbz) * 0.5;
        const fenceClear =
          !isInBrookChannel(fax, faz, 1.6)
          && !isInBrookChannel(fbx, fbz, 1.6)
          && !isInBrookChannel(fmx, fmz, 1.6)
          && Math.hypot(fmx, fmz) > 17.5
          && Math.hypot(fmx, fmz) < WORLD_PLAY_RADIUS - 4.0
          && !zones.some((z) => z.kind !== "plaza" && Math.hypot(fmx - z.x, fmz - z.z) < z.radius + 3.2)
          && !villages.some((v) => Math.hypot(fmx - v.x, fmz - v.z) < v.radius + 3.5);
        if (fenceClear && addFenceRun(ctx, bucketBuilder, fax, faz, fbx, fbz, 4)) {
          break;
        }
      }
    }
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
    [1.2, -46.0, 0.08],
    [-52.0, -7.5, -1.15],
    [54.0, -8.0, 1.15],
    [-98.0, -24.0, -0.95],
    [98.0, -24.0, 0.95],
    [0.0, 74.0, 3.14],
  ];
  for (const [sx, sz, syaw] of crossroadSigns) {
    const sy = getTerrainBaseHeight(ctx, sx, sz);
    if (sy < 0.18 || isInBrookChannel(sx, sz, 1.6)) continue;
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
    for (let si = 0; si < ctx.roads.roadSegments.length && milestoneCoords.length < 18; si += 1) {
      const seg = ctx.roads.roadSegments[si]!;
      if (!seg.isMainRoad) continue;
      const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
      if (segLen < 28) continue;
      const pt = sampleRoadPoint(seg, 0.50);
      const side = si % 2 === 0 ? -1 : 1;
      const off = seg.width + 1.30;
      const mx = pt.x + pt.perpX * off * side;
      const mz = pt.z + pt.perpZ * off * side;
      const my = getTerrainBaseHeight(ctx, mx, mz);
      if (
        my < 0.16
        || isInBrookChannel(mx, mz, 1.6)
        || Math.hypot(mx, mz) < 18.0
        || Math.hypot(mx, mz) > WORLD_PLAY_RADIUS - 4.0
        || villages.some((v) => Math.hypot(mx - v.x, mz - v.z) < v.radius + 2.4)
        || milestoneCoords.some(([ex, ez]) => Math.hypot(mx - ex, mz - ez) < 22.0)
        || hasPropOverlap(ctx, pass, mx, mz, 1.4)
      ) {
        continue;
      }
      const yaw = Math.atan2(-pt.perpX * side, -pt.perpZ * side);
      milestoneCoords.push([mx, mz, yaw]);
    }
    for (const [mx, mz, myaw] of milestoneCoords) {
      const my = getTerrainBaseHeight(ctx, mx, mz);
      if (my < 0.14) continue;
      queueInstancedSlot(ctx, "road-milestone", { x: mx, y: my, z: mz, rotationY: myaw, scale: 1.0 });
      addContactShadow(ctx, bucketBuilder, mx, mz, 0.56, 0.48, myaw);
      addGrassClearZone(ctx, mx, mz, 0.85);
      ctx.spatial.colliders.push({ x: mx, z: mz, r: 0.48 });
      placedMicroProps.push({ x: mx, z: mz, r: 1.2 });
    }
  }
}

/** 가로등·모닥불 앵커 수집이 끝난 뒤 길 리본 메쉬를 올린다. */
export function mountRoadRibbon(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { villages, worldEpochGroup } = pass;

  // 4a. 끊김 없는 연속 곡선 오솔길 리본 메쉬 (가로등·모닥불 앵커 수집 완료 후 정점 온기 베이킹 + 교차로 깊이 선패스)
  const roadRibbonMesh = buildRoadRibbonMesh(ctx, ctx.roads.roadSegments, villages);
  if (roadRibbonMesh) {
    worldEpochGroup.add(roadRibbonMesh);
    freezeStaticObjectTree(roadRibbonMesh);
  }
}

/** 길 리본 셰이더 유니폼을 갱신한다. */
export function updateRoadRibbon(ctx: SceneContext, frame: SceneFrame): void {
  const { roadRibbonMat } = ctx.roads;
  const { nightFactor, sunDir } = frame;

  roadRibbonMat.uniforms["uNight"]!.value = nightFactor;
  (roadRibbonMat.uniforms["uSunDir"]!.value as Vector3).copy(sunDir);
}
