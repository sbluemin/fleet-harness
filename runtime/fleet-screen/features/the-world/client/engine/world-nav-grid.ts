/**
 * 0-GC 2D 네비게이션 그리드 + 여유공간 비용맵(Clearance Cost Field) + A* 길찾기 + 시야 스무딩.
 *
 * - `meadow-scene.ts`의 실제 `colliders` · 시냇물/목교(`isWaterBlocked`) · `WORLD_PLAY_RADIUS`에서
 *   씬 리빌드 시 1회(<1ms) 자동 베이크한다.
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
  /** 씬 콜라이더·시냇물에서 네비게이션 그리드와 여유공간 비용맵을 재베이크한다. */
  bake(
    colliders: readonly NavColliderCircle[],
    isWaterBlocked: (x: number, z: number) => boolean,
    isOnBridge: (x: number, z: number) => boolean,
    playRadius: number,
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
   * 반환 배열은 호출마다 새로 쓰이는 웨이포인트 목록(최대 40개)이다.
   */
  findPath(startX: number, startZ: number, goalX: number, goalZ: number): NavPoint[];
}

const HALF_EXTENT = WORLD_NAV_HALF_EXTENT;
const CELL_SIZE = WORLD_NAV_CELL_SIZE;
const GRID_DIM = Math.ceil((HALF_EXTENT * 2) / CELL_SIZE); // 반경 176m 기준 268
const CELL_COUNT = GRID_DIM * GRID_DIM; // 반경 176m 기준 71,824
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

  // 0-GC A* 재사용 버퍼
  const gScore = new Int32Array(CELL_COUNT);
  const parentCell = new Int32Array(CELL_COUNT);
  const visitStamp = new Uint32Array(CELL_COUNT);
  const closedStamp = new Uint32Array(CELL_COUNT);
  const heapCells = new Int32Array(CELL_COUNT);
  const heapF = new Int32Array(CELL_COUNT);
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
  ): void {
    const maxR = Math.max(10, playRadius - 1.2);
    const maxR2 = maxR * maxR;
    // 1) 기본 지형/시냇물/외곽 경계 패스
    for (let gz = 0; gz < GRID_DIM; gz += 1) {
      const wz = gridToWorld(gz);
      const rowOff = gz * GRID_DIM;
      for (let gx = 0; gx < GRID_DIM; gx += 1) {
        const wx = gridToWorld(gx);
        if (wx * wx + wz * wz > maxR2 || isWaterBlocked(wx, wz)) {
          clearance[rowOff + gx] = 0;
        } else {
          clearance[rowOff + gx] = 3;
        }
      }
    }

    // 2) 원형 콜라이더 직접 래스터화 (O(colliders × localArea) < 0.5ms)
    for (let i = 0; i < colliders.length; i += 1) {
      const col = colliders[i]!;
      const effR = col.r + NPC_NAV_RADIUS;
      const effR2 = effR * effR;
      const minGx = Math.max(0, Math.floor((col.x - effR + HALF_EXTENT) / CELL_SIZE));
      const maxGx = Math.min(GRID_DIM - 1, Math.floor((col.x + effR + HALF_EXTENT) / CELL_SIZE));
      const minGz = Math.max(0, Math.floor((col.z - effR + HALF_EXTENT) / CELL_SIZE));
      const maxGz = Math.min(GRID_DIM - 1, Math.floor((col.z + effR + HALF_EXTENT) / CELL_SIZE));
      for (let gz = minGz; gz <= maxGz; gz += 1) {
        const dz = gridToWorld(gz) - col.z;
        const dz2 = dz * dz;
        const rowOff = gz * GRID_DIM;
        for (let gx = minGx; gx <= maxGx; gx += 1) {
          const dx = gridToWorld(gx) - col.x;
          if (dx * dx + dz2 <= effR2) {
            clearance[rowOff + gx] = 0;
          }
        }
      }
    }

    // 3) 2-패스 여유도(Clearance) 계산:
    //    blocked에 인접(8방향)하면 clearance=1 (좁은 틈), 2칸 이내면 clearance=2, 그 외 3
    for (let gz = 1; gz < GRID_DIM - 1; gz += 1) {
      const rowOff = gz * GRID_DIM;
      for (let gx = 1; gx < GRID_DIM - 1; gx += 1) {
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
    for (let gz = 1; gz < GRID_DIM - 1; gz += 1) {
      const rowOff = gz * GRID_DIM;
      for (let gx = 1; gx < GRID_DIM - 1; gx += 1) {
        const idx = rowOff + gx;
        if (clearance[idx] !== 3) continue;
        if (
          clearance[idx - 1] === 1
          || clearance[idx + 1] === 1
          || clearance[idx - GRID_DIM] === 1
          || clearance[idx + GRID_DIM] === 1
        ) {
          clearance[idx] = 2;
        }
      }
    }

    // 4) 통과 비용맵 작성 (목교 데크는 시냇물 옆이라도 정상 통행 가능하도록 비용 10 유지)
    for (let gz = 0; gz < GRID_DIM; gz += 1) {
      const wz = gridToWorld(gz);
      const rowOff = gz * GRID_DIM;
      for (let gx = 0; gx < GRID_DIM; gx += 1) {
        const idx = rowOff + gx;
        const c = clearance[idx]!;
        if (c === 0) {
          cellCost[idx] = 0;
        } else if (c === 1) {
          const wx = gridToWorld(gx);
          if (isOnBridge(wx, wz)) {
            clearance[idx] = 2;
            cellCost[idx] = 11;
          } else {
            // 모닥불↔벤치, 우체통↔우물 같은 1칸 좁은 틈에 강한 패널티 → A*가 자동 우회
            cellCost[idx] = 56;
          }
        } else if (c === 2) {
          cellCost[idx] = 17;
        } else {
          cellCost[idx] = 10;
        }
      }
    }
    baseClearance.set(clearance);
    baseCellCost.set(cellCost);
    prevDynamicBounds = [];
    baked = true;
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

  function isOpen(x: number, z: number, minClearance = 1): boolean {
    if (!baked) return true;
    const gx = worldToGrid(x);
    const gz = worldToGrid(z);
    return clearance[gz * GRID_DIM + gx]! >= minClearance;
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
    if (clearance[cz * GRID_DIM + cx]! >= desiredClear) {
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
        const rowOff = gz * GRID_DIM;
        const stepX = (gz === minZ || gz === maxZ) ? 1 : Math.max(1, maxX - minX);
        for (let gx = minX; gx <= maxX; gx += stepX) {
          const c = clearance[rowOff + gx]!;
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
      if (clearance[gz * GRID_DIM + gx]! < minClear) return false;
    }
    return true;
  }

  const snapStartScratch: NavPoint = { x: 0, z: 0 };
  const snapGoalScratch: NavPoint = { x: 0, z: 0 };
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
    const startIdx = startGz * GRID_DIM + startGx;
    const goalIdx = goalGz * GRID_DIM + goalGx;
    if (startIdx === goalIdx) {
      return [{ x: gxW, z: gzW }];
    }

    const stamp = nextStamp();
    heapSize = 0;
    astarGoalGx = goalGx;
    astarGoalGz = goalGz;

    visitStamp[startIdx] = stamp;
    gScore[startIdx] = 0;
    parentCell[startIdx] = -1;
    heapPush(startIdx, octileHeuristic(startGx, startGz));

    let found = false;
    let bestClosestIdx = startIdx;
    let bestClosestH = octileHeuristic(startGx, startGz);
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

      const cx = cur % GRID_DIM;
      const cz = (cur - cx) / GRID_DIM;
      const curG = gScore[cur]!;
      const curH = octileHeuristic(cx, cz);
      if (curH < bestClosestH) {
        bestClosestH = curH;
        bestClosestIdx = cur;
      }

      for (let d = 0; d < 8; d += 1) {
        const nx = cx + DIR_DX[d]!;
        const nz = cz + DIR_DZ[d]!;
        if (nx < 1 || nx >= GRID_DIM - 1 || nz < 1 || nz >= GRID_DIM - 1) continue;
        const nIdx = nz * GRID_DIM + nx;
        const nCost = cellCost[nIdx]!;
        if (nCost === 0 || closedStamp[nIdx] === stamp) continue;
        // 대각선 코너 깎기(Corner Cutting) 방지: 직교 인접 2칸 모두 통과 가능해야 대각 이동 허용
        if (d >= 4) {
          if (cellCost[cz * GRID_DIM + nx] === 0 || cellCost[nz * GRID_DIM + cx] === 0) continue;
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
        const px = probe === 0 && found ? gxW : gridToWorld(pCell % GRID_DIM);
        const pz = probe === 0 && found ? gzW : gridToWorld(Math.floor(pCell / GRID_DIM));
        if (hasLineOfSight(anchorX, anchorZ, px, pz, true)) {
          furthest = probe;
          break;
        }
      }
      const chosen = rawPathCells[furthest]!;
      const wx = furthest === 0 && found ? gxW : gridToWorld(chosen % GRID_DIM);
      const wz = furthest === 0 && found ? gzW : gridToWorld(Math.floor(chosen / GRID_DIM));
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
