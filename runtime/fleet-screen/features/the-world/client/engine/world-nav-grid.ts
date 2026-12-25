/**
 * 0-GC 2D 네비게이션 그리드 + 여유공간 비용맵(Clearance Cost Field) + A* 길찾기 + 시야 스무딩.
 *
 * - 격자는 구획(`TILE_DIM`칸)으로 나누고, 씬 리빌드 뒤 처음 묻는 구획만 그때 베이크한다.
 *   맵이 넓어져도 리빌드 비용은 실제로 쓰는 땅에만 든다.
 * - 가까운 길은 창(`WINDOW_DIM`칸) 안의 A*로, 먼 길은 큰 길 그래프로 풀고 양 끝만 A*로 잇는다.
 * - 장애물 바로 옆 1~2칸에 높은 통과 비용(Clearance Penalty)을 부여해 모닥불↔벤치,
 *   우체통↔우물, 소집 종↔나무 같은 좁은 포켓을 경로 후보에서 근본적으로 회피하고
 *   넓은 광장·도로·목교 중앙으로 우회하도록 유도한다.
 * - 모든 탐색 버퍼(gScore/parent/stamp/heap)는 생성 시 1회 사전 할당하여 런타임 GC 0을 유지한다.
 */

import {
  WORLD_NAV_CELL_SIZE,
  WORLD_NAV_HALF_EXTENT,
  WORLD_NAV_MAX_ASTAR_POPS,
  WORLD_NAV_MAX_WAYPOINTS,
  WORLD_NAV_RAW_PATH_CAPACITY,
} from "./world-scale.js";
import { createWorldRoadGraph, type NavRoad, type WorldRoadGraph } from "./world-road-graph.js";

export interface NavColliderCircle {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

export interface NavPoint {
  x: number;
  z: number;
}

export interface WorldNavGrid {
  /** 씬 콜라이더·시냇물로 그리드를 새로 정한다. 구획은 처음 쓰일 때 베이크하므로 넘긴 함수는 다음 `bake`까지 유효해야 한다. */
  bake(
    colliders: readonly NavColliderCircle[],
    isWaterBlocked: (x: number, z: number) => boolean,
    isOnBridge: (x: number, z: number) => boolean,
    playRadius: number,
    roads?: readonly NavRoad[],
  ): void;
  /** 정적 베이크 결과를 유지한 채 동적 콜라이더(목표 캠프·기념비 등) 영향 셀만 국소 갱신한다. */
  applyDynamicColliders(
    dynamicColliders: readonly NavColliderCircle[],
    isOnBridge: (x: number, z: number) => boolean,
  ): void;
  /** 좌표가 이동 가능한 셀인지(및 최소 여유도 `minClearance`: 1=통과가능, 2=여유공간) 판별한다. */
  isOpen(x: number, z: number, minClearance?: number): boolean;
  /** 막히거나 좁은 포켓 좌표를 가장 가까운 열린 셀로 스냅한다 (0-GC 출력 객체 사용 가능). */
  snapToOpen(x: number, z: number, preferClear?: boolean, out?: NavPoint): NavPoint;
  /** 두 좌표 사이 직선 시야에 막힌 셀(및 선택적 좁은 틈)이 없는지 판별한다. */
  hasLineOfSight(ax: number, az: number, bx: number, bz: number, avoidTight?: boolean): boolean;
  /**
   * 0-GC A* 경로 탐색 + String-Pulling 스무딩.
   * 반환 배열은 호출마다 새로 쓰이는 웨이포인트 목록이다. 먼 길은 큰 길을 따라간다.
   */
  findPath(startX: number, startZ: number, goalX: number, goalZ: number): NavPoint[];
}

const HALF_EXTENT = WORLD_NAV_HALF_EXTENT;
const CELL_SIZE = WORLD_NAV_CELL_SIZE;
const GRID_DIM = Math.ceil((HALF_EXTENT * 2) / CELL_SIZE);
const CELL_COUNT = GRID_DIM * GRID_DIM;
/** 한 번에 베이크하는 구획의 한 변 칸 수(약 83m). */
const TILE_DIM = 64;
const TILE_SHIFT = 6;
const TILES_PER_SIDE = Math.ceil(GRID_DIM / TILE_DIM);
/** 여유도 계산이 이웃 구획을 들여다보는 칸 수. */
const TILE_PAD = 2;
const SCRATCH_DIM = TILE_DIM + TILE_PAD * 2;
/** A* 창의 한 변 칸 수(약 348m). */
const WINDOW_DIM = 268;
const WINDOW_CELLS = WINDOW_DIM * WINDOW_DIM;
/** 이보다 먼 목적지는 창 안에서 우회할 여유가 없으므로 큰 길로 간다(m). */
const LOCAL_PATH_REACH = 200;
/** 큰 길 위의 점을 시야로 건너뛸 때 한 번에 살피는 거리(m). */
const ROAD_SKIP_REACH = 60;
const NPC_NAV_RADIUS = 0.56;
const MAX_ASTAR_POPS = WORLD_NAV_MAX_ASTAR_POPS;

// 8방향 이웃 오프셋 (상하좌우 cost×10, 대각선 cost×14)
const DIR_DX = [1, -1, 0, 0, 1, 1, -1, -1] as const;
const DIR_DZ = [0, 0, 1, -1, 1, -1, 1, -1] as const;
const DIR_STEP = [10, 10, 10, 10, 14, 14, 14, 14] as const;

export function createWorldNavGrid(): WorldNavGrid {
  // 0 = blocked, 1 = tight(벽 인접), 2 = medium, 3 = wide open
  const clearance = new Uint8Array(CELL_COUNT);
  // 통과 비용 가중치 (0 = blocked, 10 = 넓은 길, 18 = 보통, 56 = 좁은 벽 인접 틈)
  const cellCost = new Uint8Array(CELL_COUNT);
  // 정적 월드 베이크 스냅샷 (동적 캠프·기념비 추가/제거 시 O(localArea) 국소 복원·갱신용)
  const baseClearance = new Uint8Array(CELL_COUNT);
  const baseCellCost = new Uint8Array(CELL_COUNT);
  let prevDynamicBounds: { minGx: number; maxGx: number; minGz: number; maxGz: number }[] = [];
  let baked = false;

  const snapStartScratch: NavPoint = { x: 0, z: 0 };
  const snapGoalScratch: NavPoint = { x: 0, z: 0 };

  // 구획 베이크 입력과 상태
  const tileReady = new Uint8Array(TILES_PER_SIDE * TILES_PER_SIDE);
  const tileColliders: NavColliderCircle[][] = Array.from({ length: TILES_PER_SIDE * TILES_PER_SIDE }, () => []);
  const tileOpen = new Uint8Array(SCRATCH_DIM * SCRATCH_DIM);
  let blockedAt: (x: number, z: number) => boolean = () => false;
  let bridgeAt: (x: number, z: number) => boolean = () => false;
  let playRadiusSq = 0;
  let roadGraph: WorldRoadGraph | null = null;

  // 0-GC A* 재사용 버퍼 (창 기준 칸 번호)
  const gScore = new Int32Array(WINDOW_CELLS);
  const parentCell = new Int32Array(WINDOW_CELLS);
  const visitStamp = new Uint32Array(WINDOW_CELLS);
  const closedStamp = new Uint32Array(WINDOW_CELLS);
  // 한 칸이 이웃에서 더 싼 비용으로 여러 번 들어올 수 있어 확장 상한 × 이웃 8개만큼 잡는다.
  const heapCells = new Int32Array(MAX_ASTAR_POPS * 8 + 1);
  const heapF = new Int32Array(MAX_ASTAR_POPS * 8 + 1);
  const rawPathCells = new Int32Array(WORLD_NAV_RAW_PATH_CAPACITY);
  let stampSeq = 1;

  const worldToGrid = (w: number): number => {
    const g = Math.floor((w + HALF_EXTENT) / CELL_SIZE);
    return g < 0 ? 0 : g >= GRID_DIM ? GRID_DIM - 1 : g;
  };

  const gridToWorld = (g: number): number => -HALF_EXTENT + (g + 0.5) * CELL_SIZE;

  const nextStamp = (): number => {
    stampSeq += 1;
    if (stampSeq >= 0x7ffffff0) {
      visitStamp.fill(0);
      closedStamp.fill(0);
      stampSeq = 1;
    }
    return stampSeq;
  };

  function bake(
    colliders: readonly NavColliderCircle[],
    isWaterBlocked: (x: number, z: number) => boolean,
    isOnBridge: (x: number, z: number) => boolean,
    playRadius: number,
    roads: readonly NavRoad[] = [],
  ): void {
    const maxR = Math.max(10, playRadius - 1.2);
    playRadiusSq = maxR * maxR;
    blockedAt = isWaterBlocked;
    bridgeAt = isOnBridge;
    roadGraph = roads.length > 0 ? createWorldRoadGraph(roads) : null;
    tileReady.fill(0);
    for (const list of tileColliders) list.length = 0;
    for (let i = 0; i < colliders.length; i += 1) {
      const col = colliders[i]!;
      const reach = col.r + NPC_NAV_RADIUS + TILE_PAD * CELL_SIZE;
      const maxTx = worldToGrid(col.x + reach) >> TILE_SHIFT;
      const maxTz = worldToGrid(col.z + reach) >> TILE_SHIFT;
      for (let tz = worldToGrid(col.z - reach) >> TILE_SHIFT; tz <= maxTz; tz += 1) {
        for (let tx = worldToGrid(col.x - reach) >> TILE_SHIFT; tx <= maxTx; tx += 1) {
          tileColliders[tz * TILES_PER_SIDE + tx]!.push(col);
        }
      }
    }
    prevDynamicBounds = [];
    baked = true;
  }

  function bakeTile(tx: number, tz: number): void {
    const tile = tz * TILES_PER_SIDE + tx;
    tileReady[tile] = 1;
    const originGx = tx * TILE_DIM - TILE_PAD;
    const originGz = tz * TILE_DIM - TILE_PAD;

    // 1) 지형·시냇물·외곽 경계
    for (let sz = 0; sz < SCRATCH_DIM; sz += 1) {
      const wz = gridToWorld(originGz + sz);
      for (let sx = 0; sx < SCRATCH_DIM; sx += 1) {
        const wx = gridToWorld(originGx + sx);
        tileOpen[sz * SCRATCH_DIM + sx] = wx * wx + wz * wz > playRadiusSq || blockedAt(wx, wz) ? 0 : 3;
      }
    }

    // 2) 원형 콜라이더 래스터화
    for (const col of tileColliders[tile]!) {
      const effR = col.r + NPC_NAV_RADIUS;
      const effR2 = effR * effR;
      const minSx = Math.max(0, Math.floor((col.x - effR + HALF_EXTENT) / CELL_SIZE) - originGx);
      const maxSx = Math.min(SCRATCH_DIM - 1, Math.floor((col.x + effR + HALF_EXTENT) / CELL_SIZE) - originGx);
      const minSz = Math.max(0, Math.floor((col.z - effR + HALF_EXTENT) / CELL_SIZE) - originGz);
      const maxSz = Math.min(SCRATCH_DIM - 1, Math.floor((col.z + effR + HALF_EXTENT) / CELL_SIZE) - originGz);
      for (let sz = minSz; sz <= maxSz; sz += 1) {
        const dz = gridToWorld(originGz + sz) - col.z;
        for (let sx = minSx; sx <= maxSx; sx += 1) {
          const dx = gridToWorld(originGx + sx) - col.x;
          if (dx * dx + dz * dz <= effR2) tileOpen[sz * SCRATCH_DIM + sx] = 0;
        }
      }
    }

    // 3) 2-패스 여유도: blocked에 인접(8방향)하면 1(좁은 틈), 그 상하좌우 옆이면 2, 그 외 3
    for (let sz = 1; sz < SCRATCH_DIM - 1; sz += 1) {
      for (let sx = 1; sx < SCRATCH_DIM - 1; sx += 1) {
        const i = sz * SCRATCH_DIM + sx;
        if (tileOpen[i] === 0) continue;
        if (
          tileOpen[i - 1] === 0
          || tileOpen[i + 1] === 0
          || tileOpen[i - SCRATCH_DIM] === 0
          || tileOpen[i + SCRATCH_DIM] === 0
          || tileOpen[i - SCRATCH_DIM - 1] === 0
          || tileOpen[i - SCRATCH_DIM + 1] === 0
          || tileOpen[i + SCRATCH_DIM - 1] === 0
          || tileOpen[i + SCRATCH_DIM + 1] === 0
        ) {
          tileOpen[i] = 1;
        }
      }
    }

    // 4) 여유도와 통과 비용 기록 (목교·지역 상판은 물이나 벼랑 옆이라도 비용 11로 통행)
    const maxGx = Math.min(GRID_DIM, (tx + 1) * TILE_DIM);
    const maxGz = Math.min(GRID_DIM, (tz + 1) * TILE_DIM);
    for (let gz = tz * TILE_DIM; gz < maxGz; gz += 1) {
      for (let gx = tx * TILE_DIM; gx < maxGx; gx += 1) {
        const i = (gz - originGz) * SCRATCH_DIM + (gx - originGx);
        const idx = gz * GRID_DIM + gx;
        let c = tileOpen[i]!;
        let cost = 10;
        if (c === 0) {
          cost = 0;
        } else if (c === 1) {
          if (bridgeAt(gridToWorld(gx), gridToWorld(gz))) {
            c = 2;
            cost = 11;
          } else {
            // 모닥불↔벤치, 우체통↔우물 같은 1칸 좁은 틈에 강한 패널티 → A*가 자동 우회
            cost = 56;
          }
        } else if (
          tileOpen[i - 1] === 1
          || tileOpen[i + 1] === 1
          || tileOpen[i - SCRATCH_DIM] === 1
          || tileOpen[i + SCRATCH_DIM] === 1
        ) {
          c = 2;
          cost = 17;
        }
        clearance[idx] = c;
        cellCost[idx] = cost;
        baseClearance[idx] = c;
        baseCellCost[idx] = cost;
      }
    }
  }

  function ensureCell(gx: number, gz: number): void {
    const tx = gx >> TILE_SHIFT;
    const tz = gz >> TILE_SHIFT;
    if (tileReady[tz * TILES_PER_SIDE + tx] === 0) bakeTile(tx, tz);
  }

  function clearanceAt(gx: number, gz: number): number {
    ensureCell(gx, gz);
    return clearance[gz * GRID_DIM + gx]!;
  }

  function applyDynamicColliders(
    dynamicColliders: readonly NavColliderCircle[],
    isOnBridge: (x: number, z: number) => boolean,
  ): void {
    if (!baked) return;

    // 1) 이전 동적 콜라이더가 덮었던 국소 박스만 정적 스냅샷에서 복원
    for (let bi = 0; bi < prevDynamicBounds.length; bi += 1) {
      const b = prevDynamicBounds[bi]!;
      for (let gz = b.minGz; gz <= b.maxGz; gz += 1) {
        const rowOff = gz * GRID_DIM;
        for (let gx = b.minGx; gx <= b.maxGx; gx += 1) {
          const idx = rowOff + gx;
          clearance[idx] = baseClearance[idx]!;
          cellCost[idx] = baseCellCost[idx]!;
        }
      }
    }

    if (dynamicColliders.length === 0) {
      prevDynamicBounds = [];
      return;
    }

    // 2) 새 동적 콜라이더 래스터화 및 2칸 확장 여유도 갱신 영역 수집
    const nextBounds: { minGx: number; maxGx: number; minGz: number; maxGz: number }[] = [];
    for (let i = 0; i < dynamicColliders.length; i += 1) {
      const col = dynamicColliders[i]!;
      const effR = col.r + NPC_NAV_RADIUS;
      const effR2 = effR * effR;
      const minGx = Math.max(0, Math.floor((col.x - effR + HALF_EXTENT) / CELL_SIZE));
      const maxGx = Math.min(GRID_DIM - 1, Math.floor((col.x + effR + HALF_EXTENT) / CELL_SIZE));
      const minGz = Math.max(0, Math.floor((col.z - effR + HALF_EXTENT) / CELL_SIZE));
      const maxGz = Math.min(GRID_DIM - 1, Math.floor((col.z + effR + HALF_EXTENT) / CELL_SIZE));
      // 정적 값이 먼저 있어야 덮어쓰고 되돌릴 수 있다.
      for (let tz = Math.max(0, minGz - 3) >> TILE_SHIFT; tz <= Math.min(GRID_DIM - 1, maxGz + 3) >> TILE_SHIFT; tz += 1) {
        for (let tx = Math.max(0, minGx - 3) >> TILE_SHIFT; tx <= Math.min(GRID_DIM - 1, maxGx + 3) >> TILE_SHIFT; tx += 1) {
          ensureCell(tx * TILE_DIM, tz * TILE_DIM);
        }
      }
      for (let gz = minGz; gz <= maxGz; gz += 1) {
        const dz = gridToWorld(gz) - col.z;
        const dz2 = dz * dz;
        const rowOff = gz * GRID_DIM;
        for (let gx = minGx; gx <= maxGx; gx += 1) {
          const dx = gridToWorld(gx) - col.x;
          if (dx * dx + dz2 <= effR2) {
            const idx = rowOff + gx;
            clearance[idx] = 0;
            cellCost[idx] = 0;
          }
        }
      }
      nextBounds.push({
        minGx: Math.max(1, minGx - 2),
        maxGx: Math.min(GRID_DIM - 2, maxGx + 2),
        minGz: Math.max(1, minGz - 2),
        maxGz: Math.min(GRID_DIM - 2, maxGz + 2),
      });
    }

    // 3) 국소 2-패스 여유도 & 통과 비용 갱신
    for (let bi = 0; bi < nextBounds.length; bi += 1) {
      const b = nextBounds[bi]!;
      for (let gz = b.minGz; gz <= b.maxGz; gz += 1) {
        const rowOff = gz * GRID_DIM;
        for (let gx = b.minGx; gx <= b.maxGx; gx += 1) {
          const idx = rowOff + gx;
          if (clearance[idx] === 0) continue;
          if (
            clearance[idx - 1] === 0
            || clearance[idx + 1] === 0
            || clearance[idx - GRID_DIM] === 0
            || clearance[idx + GRID_DIM] === 0
            || clearance[idx - GRID_DIM - 1] === 0
            || clearance[idx - GRID_DIM + 1] === 0
            || clearance[idx + GRID_DIM - 1] === 0
            || clearance[idx + GRID_DIM + 1] === 0
          ) {
            clearance[idx] = 1;
          }
        }
      }
    }
    for (let bi = 0; bi < nextBounds.length; bi += 1) {
      const b = nextBounds[bi]!;
      for (let gz = b.minGz; gz <= b.maxGz; gz += 1) {
        const wz = gridToWorld(gz);
        const rowOff = gz * GRID_DIM;
        for (let gx = b.minGx; gx <= b.maxGx; gx += 1) {
          const idx = rowOff + gx;
          let c = clearance[idx]!;
          if (c === 3 && (
            clearance[idx - 1] === 1
            || clearance[idx + 1] === 1
            || clearance[idx - GRID_DIM] === 1
            || clearance[idx + GRID_DIM] === 1
          )) {
            c = 2;
            clearance[idx] = 2;
          }
          if (c === 0) {
            cellCost[idx] = 0;
          } else if (c === 1) {
            const wx = gridToWorld(gx);
            if (isOnBridge(wx, wz)) {
              clearance[idx] = 2;
              cellCost[idx] = 11;
            } else {
              cellCost[idx] = 56;
            }
          } else if (c === 2) {
            cellCost[idx] = 17;
          } else {
            cellCost[idx] = 10;
          }
        }
      }
    }

    prevDynamicBounds = nextBounds;
  }

  function costAt(gx: number, gz: number): number {
    ensureCell(gx, gz);
    return cellCost[gz * GRID_DIM + gx]!;
  }

  function isOpen(x: number, z: number, minClearance = 1): boolean {
    if (!baked) return true;
    const gx = worldToGrid(x);
    const gz = worldToGrid(z);
    return clearanceAt(gx, gz) >= minClearance;
  }

  function snapToOpen(x: number, z: number, preferClear = true, out?: NavPoint): NavPoint {
    const res = out ?? { x, z };
    if (!baked) {
      res.x = x;
      res.z = z;
      return res;
    }
    const cx = worldToGrid(x);
    const cz = worldToGrid(z);
    const desiredClear = preferClear ? 2 : 1;
    if (clearanceAt(cx, cz) >= desiredClear) {
      res.x = x;
      res.z = z;
      return res;
    }

    // 나선형 반경 탐색: 우선 여유도 >= 2 셀 탐색, 없으면 >= 1 셀 폴백
    let fallbackGx = -1;
    let fallbackGz = -1;
    let fallbackDist2 = Infinity;
    for (let rad = 1; rad <= 14; rad += 1) {
      let bestGx = -1;
      let bestGz = -1;
      let bestDist2 = Infinity;
      const minX = Math.max(1, cx - rad);
      const maxX = Math.min(GRID_DIM - 2, cx + rad);
      const minZ = Math.max(1, cz - rad);
      const maxZ = Math.min(GRID_DIM - 2, cz + rad);
      for (let gz = minZ; gz <= maxZ; gz += 1) {
        const stepX = (gz === minZ || gz === maxZ) ? 1 : Math.max(1, maxX - minX);
        for (let gx = minX; gx <= maxX; gx += stepX) {
          const c = clearanceAt(gx, gz);
          if (c === 0) continue;
          const wx = gridToWorld(gx);
          const wz = gridToWorld(gz);
          const d2 = (wx - x) * (wx - x) + (wz - z) * (wz - z);
          if (c >= desiredClear && d2 < bestDist2) {
            bestDist2 = d2;
            bestGx = gx;
            bestGz = gz;
          } else if (fallbackGx < 0 || d2 < fallbackDist2) {
            fallbackDist2 = d2;
            fallbackGx = gx;
            fallbackGz = gz;
          }
        }
      }
      if (bestGx >= 0) {
        res.x = gridToWorld(bestGx);
        res.z = gridToWorld(bestGz);
        return res;
      }
    }
    if (fallbackGx >= 0) {
      res.x = gridToWorld(fallbackGx);
      res.z = gridToWorld(fallbackGz);
      return res;
    }
    res.x = x;
    res.z = z;
    return res;
  }

  function hasLineOfSight(ax: number, az: number, bx: number, bz: number, avoidTight = true): boolean {
    if (!baked) return true;
    const dx = bx - ax;
    const dz = bz - az;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) return true;
    const steps = Math.max(2, Math.ceil(dist / (CELL_SIZE * 0.45)));
    const minClear = avoidTight ? 2 : 1;
    for (let s = 1; s < steps; s += 1) {
      const t = s / steps;
      const gx = worldToGrid(ax + dx * t);
      const gz = worldToGrid(az + dz * t);
      if (clearanceAt(gx, gz) < minClear) return false;
    }
    return true;
  }

  let heapSize = 0;
  let astarGoalGx = 0;
  let astarGoalGz = 0;

  function heapPush(cellIdx: number, fVal: number): void {
    let i = heapSize;
    heapSize += 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p]! <= fVal) break;
      heapCells[i] = heapCells[p]!;
      heapF[i] = heapF[p]!;
      i = p;
    }
    heapCells[i] = cellIdx;
    heapF[i] = fVal;
  }

  function heapPop(): number {
    const top = heapCells[0]!;
    heapSize -= 1;
    if (heapSize > 0) {
      const lastCell = heapCells[heapSize]!;
      const lastF = heapF[heapSize]!;
      let i = 0;
      const half = heapSize >> 1;
      while (i < half) {
        let left = (i << 1) + 1;
        const right = left + 1;
        if (right < heapSize && heapF[right]! < heapF[left]!) {
          left = right;
        }
        if (lastF <= heapF[left]!) break;
        heapCells[i] = heapCells[left]!;
        heapF[i] = heapF[left]!;
        i = left;
      }
      heapCells[i] = lastCell;
      heapF[i] = lastF;
    }
    return top;
  }

  function octileHeuristic(ax: number, az: number): number {
    const adx = Math.abs(astarGoalGx - ax);
    const adz = Math.abs(astarGoalGz - az);
    const lo = adx < adz ? adx : adz;
    const hi = adx > adz ? adx : adz;
    // 최소 셀 비용(10) 기준 허용 휴리스틱
    return (lo * 14 + (hi - lo) * 10) * 10;
  }

  function findPath(startX: number, startZ: number, goalX: number, goalZ: number): NavPoint[] {
    if (!baked) return [{ x: goalX, z: goalZ }];
    if (roadGraph === null || Math.max(Math.abs(goalX - startX), Math.abs(goalZ - startZ)) <= LOCAL_PATH_REACH) {
      return findLocalPath(startX, startZ, goalX, goalZ);
    }
    const route = roadGraph.route(startX, startZ, goalX, goalZ);
    if (!route) return findLocalPath(startX, startZ, goalX, goalZ);

    const path = findLocalPath(startX, startZ, route[0]!.x, route[0]!.z);
    let at = path[path.length - 1]!;
    for (let i = 1; i < route.length;) {
      // 트여 있는 한 멀리 건너뛰어 웨이포인트를 줄이고, 막힌 구간만 A*로 돌아간다.
      let next = i;
      while (
        next + 1 < route.length
        && Math.hypot(route[next + 1]!.x - at.x, route[next + 1]!.z - at.z) <= ROAD_SKIP_REACH
        && hasLineOfSight(at.x, at.z, route[next + 1]!.x, route[next + 1]!.z, true)
      ) {
        next += 1;
      }
      const target = route[next]!;
      for (const point of findLocalPath(at.x, at.z, target.x, target.z)) path.push(point);
      at = path[path.length - 1]!;
      i = next + 1;
    }
    for (const point of findLocalPath(at.x, at.z, goalX, goalZ)) path.push(point);
    return path;
  }

  function findLocalPath(startX: number, startZ: number, goalX: number, goalZ: number): NavPoint[] {
    snapToOpen(startX, startZ, false, snapStartScratch);
    snapToOpen(goalX, goalZ, true, snapGoalScratch);
    const sx = snapStartScratch.x;
    const sz = snapStartScratch.z;
    const gxW = snapGoalScratch.x;
    const gzW = snapGoalScratch.z;

    if (Math.hypot(gxW - sx, gzW - sz) < 0.45) {
      return [{ x: gxW, z: gzW }];
    }

    // 고속 직통 시야 체크: 좁은 틈 없이 완전히 트여 있으면 A* 없이 즉시 1-세그먼트 반환
    if (hasLineOfSight(sx, sz, gxW, gzW, true)) {
      return [{ x: gxW, z: gzW }];
    }

    const startGx = worldToGrid(sx);
    const startGz = worldToGrid(sz);
    const goalGx = worldToGrid(gxW);
    const goalGz = worldToGrid(gzW);
    const originGx = Math.max(0, Math.min(GRID_DIM - WINDOW_DIM, ((startGx + goalGx) >> 1) - (WINDOW_DIM >> 1)));
    const originGz = Math.max(0, Math.min(GRID_DIM - WINDOW_DIM, ((startGz + goalGz) >> 1) - (WINDOW_DIM >> 1)));
    const startIdx = (startGz - originGz) * WINDOW_DIM + (startGx - originGx);
    const goalIdx = (goalGz - originGz) * WINDOW_DIM + (goalGx - originGx);
    if (startIdx === goalIdx) {
      return [{ x: gxW, z: gzW }];
    }
    const cellX = (cell: number): number => gridToWorld(originGx + (cell % WINDOW_DIM));
    const cellZ = (cell: number): number => gridToWorld(originGz + Math.floor(cell / WINDOW_DIM));

    const stamp = nextStamp();
    heapSize = 0;
    astarGoalGx = goalGx - originGx;
    astarGoalGz = goalGz - originGz;

    visitStamp[startIdx] = stamp;
    gScore[startIdx] = 0;
    parentCell[startIdx] = -1;
    heapPush(startIdx, octileHeuristic(startGx - originGx, startGz - originGz));

    let found = false;
    let bestClosestIdx = startIdx;
    let bestClosestH = octileHeuristic(startGx - originGx, startGz - originGz);
    let pops = 0;

    while (heapSize > 0 && pops < MAX_ASTAR_POPS) {
      const cur = heapPop();
      if (closedStamp[cur] === stamp) continue;
      closedStamp[cur] = stamp;
      pops += 1;

      if (cur === goalIdx) {
        found = true;
        break;
      }

      const cx = cur % WINDOW_DIM;
      const cz = (cur - cx) / WINDOW_DIM;
      const curG = gScore[cur]!;
      const curH = octileHeuristic(cx, cz);
      if (curH < bestClosestH) {
        bestClosestH = curH;
        bestClosestIdx = cur;
      }

      for (let d = 0; d < 8; d += 1) {
        const nx = cx + DIR_DX[d]!;
        const nz = cz + DIR_DZ[d]!;
        if (nx < 1 || nx >= WINDOW_DIM - 1 || nz < 1 || nz >= WINDOW_DIM - 1) continue;
        const nIdx = nz * WINDOW_DIM + nx;
        const nCost = costAt(originGx + nx, originGz + nz);
        if (nCost === 0 || closedStamp[nIdx] === stamp) continue;
        // 대각선 코너 깎기(Corner Cutting) 방지: 직교 인접 2칸 모두 통과 가능해야 대각 이동 허용
        if (d >= 4) {
          if (costAt(originGx + nx, originGz + cz) === 0 || costAt(originGx + cx, originGz + nz) === 0) continue;
        }
        const tentativeG = curG + DIR_STEP[d]! * nCost;
        if (visitStamp[nIdx] !== stamp || tentativeG < gScore[nIdx]!) {
          visitStamp[nIdx] = stamp;
          gScore[nIdx] = tentativeG;
          parentCell[nIdx] = cur;
          heapPush(nIdx, tentativeG + octileHeuristic(nx, nz));
        }
      }
    }

    const endIdx = found ? goalIdx : bestClosestIdx;
    if (endIdx === startIdx) {
      return [{ x: gxW, z: gzW }];
    }

    // 경로 역추적 (최대 1024 셀)
    let rawLen = 0;
    let trace = endIdx;
    while (trace !== -1 && trace !== startIdx && rawLen < rawPathCells.length) {
      rawPathCells[rawLen] = trace;
      rawLen += 1;
      trace = parentCell[trace]!;
    }
    if (rawLen === 0) {
      return [{ x: gxW, z: gzW }];
    }

    // 역순 정렬 + String-Pulling(시야 스무딩): 불필요한 지그재그 격자점을 제거해 매끄러운 웨이포인트 생성
    const smoothed: NavPoint[] = [];
    let anchorX = sx;
    let anchorZ = sz;
    // rawPathCells[rawLen - 1] 이 시작점 다음 첫 셀, rawPathCells[0] 이 도착점
    let cursor = rawLen - 1;
    while (cursor >= 0 && smoothed.length < WORLD_NAV_MAX_WAYPOINTS) {
      // 가장 멀리 직선 시야가 트인 셀을 탐욕적으로 선택
      let furthest = cursor;
      for (let probe = 0; probe < cursor; probe += 1) {
        const pCell = rawPathCells[probe]!;
        const px = probe === 0 && found ? gxW : cellX(pCell);
        const pz = probe === 0 && found ? gzW : cellZ(pCell);
        if (hasLineOfSight(anchorX, anchorZ, px, pz, true)) {
          furthest = probe;
          break;
        }
      }
      const chosen = rawPathCells[furthest]!;
      const wx = furthest === 0 && found ? gxW : cellX(chosen);
      const wz = furthest === 0 && found ? gzW : cellZ(chosen);
      smoothed.push({ x: wx, z: wz });
      anchorX = wx;
      anchorZ = wz;
      cursor = furthest - 1;
    }

    if (smoothed.length === 0) {
      smoothed.push({ x: gxW, z: gzW });
    }
    return smoothed;
  }

  return {
    bake,
    applyDynamicColliders,
    isOpen,
    snapToOpen,
    hasLineOfSight,
    findPath,
  };
}
