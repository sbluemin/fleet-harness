/** 길 면과 그 밑의 땅. 그려지는 땅 메쉬가 길을 뚫고 나오지 않게 길 밑의 격자 꼭짓점만 낮춘다. */

import { getBridgeDeckHeight } from "./scene-bridges.js";
import type { SceneContext } from "./scene-context.js";
import { roadRibbonHalfWidth } from "./scene-math.js";
import { type RoadSegment, sampleRoadFrame } from "./scene-road-query.js";
import type { TerrainGrid } from "./scene-terrain-tiles.js";

/** 길 면의 가로 정점 수와 진행 방향 표본 간격(m). */
export const ROAD_COLUMNS = 5;
const ROAD_ROW_STEP = 1.4;
/** 이보다 작은 차이는 계산 오차로 본다(m). */
const TOLERANCE = 1e-4;

/** 다리 상판과 아주 짧은 토막은 길 면을 깔지 않는다. */
export function hasRoadSurface(seg: RoadSegment): boolean {
  return !seg.isBridgeDeck && Math.hypot(seg.bx - seg.ax, seg.bz - seg.az) >= 0.4;
}

/**
 * 길 면의 정점(x, y, z)을 가로 `ROAD_COLUMNS`개씩 진행 방향으로 늘어놓는다. y는 띄우기 전 높이다.
 * 구간 객체는 재건마다 새로 만들어지므로 한 번 구한 값을 구간에 묶어 둔다.
 */
export function roadSurface(ctx: SceneContext, seg: RoadSegment): Float64Array {
  const known = ctx.roads.surfaces.get(seg);
  if (known) return known;
  const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
  const halfW = roadRibbonHalfWidth(seg.width);
  // 교차점/정문 접합부 틈새를 막고 단독 끝단은 합집합 거리(>= 1.28)로 알파 0까지 둥글게 페이드되도록 연장
  const extT = Math.min(0.35, (halfW * 1.28) / segLen);
  const steps = Math.max(6, Math.ceil((segLen * (1 + extT * 2)) / ROAD_ROW_STEP));
  const surface = new Float64Array((steps + 1) * ROAD_COLUMNS * 3);
  let o = 0;
  for (let i = 0; i <= steps; i += 1) {
    const tRaw = -extT + (i / steps) * (1 + extT * 2);
    const t = Math.max(0, Math.min(1, tRaw));
    const pt = sampleRoadFrame(seg, t);
    const extraAlong = (tRaw - t) * segLen;
    const cx = pt.x + pt.dirX * extraAlong;
    const cz = pt.z + pt.dirZ * extraAlong;
    for (let ci = 0; ci < ROAD_COLUMNS; ci += 1) {
      const offsetFrac = (ci / (ROAD_COLUMNS - 1)) * 2 - 1; // -1, -0.5, 0, 0.5, 1
      const x = cx + pt.nx * halfW * offsetFrac;
      const z = cz + pt.nz * halfW * offsetFrac;
      surface[o] = x;
      surface[o + 1] = Math.max(0.12, ctx.terrain.sampleBaseHeight(x, z));
      surface[o + 2] = z;
      o += 3;
    }
  }
  ctx.roads.surfaces.set(seg, surface);
  return surface;
}

/**
 * 땅 구획 하나에서 길 면보다 높게 그려질 자리를 찾아, 그 세모의 꼭짓점을 낮출 깊이를 `drop`에 쓴다.
 * 길과 땅은 모두 평평한 세모로 이어지므로 두 메쉬의 꼭짓점과 변이 만나는 점만 보면 빠짐이 없다.
 */
export function sinkGroundUnderRoads(ctx: SceneContext, grid: TerrainGrid, drop: Float32Array): void {
  const { precomputedRoads, roadGrid, roadQueryScratch } = ctx.roads;
  const span = (grid.side - 1) * grid.step;
  const hitCount = roadGrid.queryBox(grid.x, grid.z, grid.x + span, grid.z + span, roadQueryScratch);
  for (let k = 0; k < hitCount; k += 1) {
    const road = precomputedRoads[roadQueryScratch[k]!]!;
    if (!hasRoadSurface(road.seg)) continue;
    if (road.maxX < grid.x || road.minX > grid.x + span || road.maxZ < grid.z || road.minZ > grid.z + span) continue;
    sinkUnderSurface(ctx, grid, drop, roadSurface(ctx, road.seg));
  }
}

function sinkUnderSurface(ctx: SceneContext, grid: TerrainGrid, drop: Float32Array, surface: Float64Array): void {
  const { regionField } = ctx.regions;
  const { heights, side, step } = grid;
  const last = side - 1;

  const lower = (vertex: number, depth: number): void => {
    if (depth > drop[vertex]!) drop[vertex] = depth;
  };
  /** 격자 좌표 (u, v)에서 땅이 높이 y를 넘으면 그 점을 받치는 꼭짓점을 넘은 만큼 낮춘다. */
  const press = (u: number, v: number, y: number): void => {
    if (u < 0 || v < 0 || u > last || v > last) return;
    const iu = Math.min(last - 1, Math.floor(u));
    const iv = Math.min(last - 1, Math.floor(v));
    const fu = u - iu;
    const fv = v - iv;
    const right = iv * side + iu + 1;
    const down = right + side - 1;
    const near = fu + fv <= 1;
    const corner = near ? right - 1 : down + 1;
    const wCorner = Math.abs(1 - fu - fv);
    const wRight = near ? fu : 1 - fv;
    const wDown = near ? fv : 1 - fu;
    const over = heights[corner]! * wCorner + heights[right]! * wRight + heights[down]! * wDown - y;
    // 다리 상판이 덮는 자리는 길이 보이지 않는다. 낮추면 벼랑 끝만 패인다.
    if (over <= TOLERANCE) return;
    const x = grid.x + u * step;
    const z = grid.z + v * step;
    if (getBridgeDeckHeight(x, z) !== null || regionField.deckHeight(x, z) !== null) return;
    if (wCorner > 1e-6) lower(corner, over);
    if (wRight > 1e-6) lower(right, over);
    if (wDown > 1e-6) lower(down, over);
  };

  const u = (i: number): number => (surface[i * 3]! - grid.x) / step;
  const v = (i: number): number => (surface[i * 3 + 2]! - grid.z) / step;
  const y = (i: number): number => surface[i * 3 + 1]!;

  /** 길 면의 변이 땅 격자의 가로·세로·빗금과 만나는 점. */
  const pressEdge = (a: number, b: number): void => {
    const au = u(a);
    const av = v(a);
    const du = u(b) - au;
    const dv = v(b) - av;
    const dy = y(b) - y(a);
    for (let axis = 0; axis < 3; axis += 1) {
      const from = axis === 0 ? au : axis === 1 ? av : au + av;
      const delta = axis === 0 ? du : axis === 1 ? dv : du + dv;
      if (Math.abs(delta) < 1e-9) continue;
      const end = Math.floor(Math.max(from, from + delta));
      for (let line = Math.ceil(Math.min(from, from + delta)); line <= end; line += 1) {
        const t = (line - from) / delta;
        press(au + du * t, av + dv * t, y(a) + dy * t);
      }
    }
  };
  /** 길 면의 세모 안에 든 땅 꼭짓점. */
  const pressInside = (a: number, b: number, c: number): void => {
    const cu = u(c);
    const cv = v(c);
    const au = u(a) - cu;
    const av = v(a) - cv;
    const bu = u(b) - cu;
    const bv = v(b) - cv;
    const det = au * bv - bu * av;
    if (Math.abs(det) < 1e-9) return;
    const maxU = Math.floor(cu + Math.max(au, bu, 0));
    const maxV = Math.floor(cv + Math.max(av, bv, 0));
    for (let iv = Math.ceil(cv + Math.min(av, bv, 0)); iv <= maxV; iv += 1) {
      for (let iu = Math.ceil(cu + Math.min(au, bu, 0)); iu <= maxU; iu += 1) {
        const wa = ((iu - cu) * bv - bu * (iv - cv)) / det;
        const wb = (au * (iv - cv) - (iu - cu) * av) / det;
        if (wa >= 0 && wb >= 0 && wa + wb <= 1) press(iu, iv, y(a) * wa + y(b) * wb + y(c) * (1 - wa - wb));
      }
    }
  };

  /** 이 줄과 다음 줄이 구획 밖에 있는지. 첫 정점에서 길의 폭과 다음 줄까지의 간격보다 멀면 닿지 않는다. */
  const width = Math.hypot(surface[(ROAD_COLUMNS - 1) * 3]! - surface[0]!, surface[(ROAD_COLUMNS - 1) * 3 + 2]! - surface[2]!);
  const margin = (width + ROAD_ROW_STEP * 2) / step;
  const isFar = (a: number): boolean => u(a) < -margin || v(a) < -margin || u(a) > last + margin || v(a) > last + margin;

  const rows = surface.length / 3 / ROAD_COLUMNS;
  for (let row = 0; row < rows; row += 1) {
    if (isFar(row * ROAD_COLUMNS)) continue;
    for (let ci = 0; ci < ROAD_COLUMNS; ci += 1) {
      const a = row * ROAD_COLUMNS + ci;
      const b = a + 1;
      const c = a + ROAD_COLUMNS;
      press(u(a), v(a), y(a));
      const hasNextRow = row + 1 < rows;
      if (hasNextRow) pressEdge(a, c);
      if (ci + 1 === ROAD_COLUMNS) continue;
      pressEdge(a, b);
      if (!hasNextRow) continue;
      pressEdge(b, c);
      pressInside(a, b, c);
      pressInside(b, c + 1, c);
    }
  }
}
