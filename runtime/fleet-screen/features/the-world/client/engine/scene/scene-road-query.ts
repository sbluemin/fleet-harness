/** 길 구간의 곡선 표본과 길까지의 거리 조회. */

import { NAVAL_BASE_ENABLED } from "../regions/naval-base/layout.js";
import type { Color } from "three";

import type { RegionPlacement } from "../regions/region-contract.js";
import type { SceneContext } from "./scene-context.js";
import { roadRibbonHalfWidth } from "./scene-math.js";
import type { RebuildInputCollector } from "./scene-rebuild-diff.js";

export interface PrecomputedRoadSeg {
  readonly seg: RoadSegment;
  readonly vx: number;
  readonly vz: number;
  readonly len2: number;
  readonly invLen: number;
  readonly perpX: number;
  readonly perpZ: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly hasCurve: boolean;
}

export interface RoadSegment {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly width: number;
  readonly curveAmp: number;
  readonly curvePhase: number;
  readonly curveAmp2?: number | undefined;
  readonly curvePhase2?: number | undefined;
  readonly isBridgeDeck?: boolean | undefined;
  /** 지역 길의 색. 지역 가장자리로 갈수록 초원 길 색으로 돌아온다. */
  readonly tint?: { readonly color: Color; readonly placement: RegionPlacement } | undefined;
}

/** 길 구간이 거리 조회 결과를 바꿀 수 있는 여유. `rebuildRoadSpatialIndex`가 구간을 등록하는 상자와 같다. */
function roadReach(seg: RoadSegment): number {
  return seg.width + Math.abs(seg.curveAmp) + Math.abs(seg.curveAmp2 ?? 0) + 4.5;
}

/** 길 구간을 재건 입력으로 더한다. `prefix`에는 길 자체 말고도 결과를 바꾸는 값을 넣는다. */
export function addRoadInput(inputs: RebuildInputCollector, seg: RoadSegment, prefix = ""): void {
  const pad = roadReach(seg);
  inputs.add(
    `r${prefix},${seg.ax},${seg.az},${seg.bx},${seg.bz},${seg.width},${seg.curveAmp},${seg.curvePhase},${seg.curveAmp2 ?? 0},${seg.curvePhase2 ?? 0}`,
    Math.min(seg.ax, seg.bx) - pad,
    Math.min(seg.az, seg.bz) - pad,
    Math.max(seg.ax, seg.bx) + pad,
    Math.max(seg.az, seg.bz) + pad,
  );
}

export function rebuildRoadSpatialIndex(ctx: SceneContext): void {
  const { roadGrid } = ctx.roads;
  const list: PrecomputedRoadSeg[] = new Array(ctx.roads.roadSegments.length);
  roadGrid.clear(ctx.roads.roadSegments.length);
  for (let i = 0; i < ctx.roads.roadSegments.length; i += 1) {
    const seg = ctx.roads.roadSegments[i]!;
    const vx = seg.bx - seg.ax;
    const vz = seg.bz - seg.az;
    const len2 = Math.max(0.001, vx * vx + vz * vz);
    const invLen = 1 / Math.sqrt(len2);
    const perpX = -vz * invLen;
    const perpZ = vx * invLen;
    const maxCurve = Math.abs(seg.curveAmp) + Math.abs(seg.curveAmp2 ?? 0);
    const pad = roadReach(seg);
    const minX = Math.min(seg.ax, seg.bx) - pad;
    const maxX = Math.max(seg.ax, seg.bx) + pad;
    const minZ = Math.min(seg.az, seg.bz) - pad;
    const maxZ = Math.max(seg.az, seg.bz) + pad;
    list[i] = {
      seg,
      vx,
      vz,
      len2,
      invLen,
      perpX,
      perpZ,
      minX,
      maxX,
      minZ,
      maxZ,
      hasCurve: maxCurve > 0.001,
    };
    roadGrid.insertAABB(i, minX, minZ, maxX, maxZ);
  }
  ctx.roads.precomputedRoads = list;
}

function evalRoadCurveOffset(seg: RoadSegment, t: number): number {
  if (Math.abs(seg.curveAmp) <= 0.001 && Math.abs(seg.curveAmp2 ?? 0) <= 0.001) return 0;
  // 양끝(광장·다리·마을 정문 앞마당)에서 값과 접선 기울기가 0으로 감쇠하는 C1 다중 하모닉 시골길 곡선
  const taper = Math.sin(t * Math.PI);
  const env = taper * taper;
  const h1 = Math.sin(t * Math.PI * 1.15 + seg.curvePhase) * seg.curveAmp;
  const h2 = seg.curveAmp2 ? Math.sin(t * Math.PI * 2.35 + (seg.curvePhase2 ?? 0)) * seg.curveAmp2 : 0;
  return env * (h1 + h2);
}

export function sampleRoadPoint(
  seg: RoadSegment,
  t: number,
): { x: number; z: number; dirX: number; dirZ: number; perpX: number; perpZ: number } {
  const vx = seg.bx - seg.ax;
  const vz = seg.bz - seg.az;
  const len = Math.max(0.001, Math.hypot(vx, vz));
  const dirX = vx / len;
  const dirZ = vz / len;
  const perpX = -dirZ;
  const perpZ = dirX;
  const curve = evalRoadCurveOffset(seg, t);
  return {
    x: seg.ax + vx * t + perpX * curve,
    z: seg.az + vz * t + perpZ * curve,
    dirX,
    dirZ,
    perpX,
    perpZ,
  };
}

// 포장 리본과 울타리가 같은 굽이를 따라가도록 국소 법선을 공유한다.
export function sampleRoadFrame(seg: RoadSegment, t: number) {
  const pt = sampleRoadPoint(seg, t);
  const pPrev = sampleRoadPoint(seg, Math.max(0, t - 0.015));
  const pNext = sampleRoadPoint(seg, Math.min(1, t + 0.015));
  const tx = pNext.x - pPrev.x;
  const tz = pNext.z - pPrev.z;
  const tLen = Math.max(1e-4, Math.hypot(tx, tz));
  return { x: pt.x, z: pt.z, dirX: pt.dirX, dirZ: pt.dirZ, nx: -tz / tLen, nz: tx / tLen };
}

export function distSqPointToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const ab2 = abx * abx + abz * abz;
  let t = ab2 > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / ab2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dz * dz;
}

export function isFenceSpanClearOfRoads(ctx: SceneContext, ax: number, az: number, bx: number, bz: number, margin = 0.45): boolean {
  const plazaClear = 4.6 + margin;
  if (!NAVAL_BASE_ENABLED && distSqPointToSegment2D(0, -1.6, ax, az, bx, bz) < plazaClear * plazaClear) {
    return false;
  }
  const fMinX = Math.min(ax, bx);
  const fMaxX = Math.max(ax, bx);
  const fMinZ = Math.min(az, bz);
  const fMaxZ = Math.max(az, bz);
  for (let si = 0; si < ctx.roads.precomputedRoads.length; si += 1) {
    const ps = ctx.roads.precomputedRoads[si]!;
    if (fMaxX < ps.minX || fMinX > ps.maxX || fMaxZ < ps.minZ || fMinZ > ps.maxZ) continue;
    const seg = ps.seg;
    const segLen = Math.hypot(ps.vx, ps.vz);
    if (segLen < 0.001) continue;
    const reqDist = roadRibbonHalfWidth(seg.width) + margin;
    const reqDist2 = reqDist * reqDist;
    const samples = Math.max(4, Math.ceil(segLen / 0.5));
    for (let i = 0; i <= samples; i += 1) {
      const pt = sampleRoadPoint(seg, i / samples);
      if (distSqPointToSegment2D(pt.x, pt.z, ax, az, bx, bz) < reqDist2) {
        return false;
      }
    }
  }
  return true;
}

/** 도로까지 최단 거리 계산 (포장도로 정점 컬러 & 풀잎 제외 마스크용, 0-GC 공간 격자 조회) */
export function minRoadDistance(ctx: SceneContext, x: number, z: number): { dist: number; halfWidth: number } {
  const { minRoadDistScratch, roadGrid, roadQueryScratch } = ctx.roads;
  const pz = z + 1.6;
  if (x * x + pz * pz < 4.6 * 4.6) {
    minRoadDistScratch.dist = 0;
    minRoadDistScratch.halfWidth = 4.6;
    return minRoadDistScratch;
  }
  let bestDist2 = 999 * 999;
  let bestW = 1.35;
  const hitCount = roadGrid.queryBox(x, z, x, z, roadQueryScratch);
  for (let k = 0; k < hitCount; k += 1) {
    const ps = ctx.roads.precomputedRoads[roadQueryScratch[k]!]!;
    if (x < ps.minX || x > ps.maxX || z < ps.minZ || z > ps.maxZ) continue;
    const seg = ps.seg;
    const rawT = ((x - seg.ax) * ps.vx + (z - seg.az) * ps.vz) / ps.len2;
    const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
    let px = seg.ax + ps.vx * t;
    let pz2 = seg.az + ps.vz * t;
    if (ps.hasCurve) {
      const curve = evalRoadCurveOffset(seg, t);
      px += ps.perpX * curve;
      pz2 += ps.perpZ * curve;
    }
    const dx = x - px;
    const dz = z - pz2;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestW = seg.width;
    }
  }
  minRoadDistScratch.dist = bestDist2 < 999 * 999 ? Math.sqrt(bestDist2) : 999;
  minRoadDistScratch.halfWidth = bestW;
  return minRoadDistScratch;
}
