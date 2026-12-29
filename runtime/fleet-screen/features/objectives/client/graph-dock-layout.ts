import { isLoose, missionDepths, type ObjectiveMission } from "@fleet-console/protocol/features/objectives/shared/types";
import type { MissionDockVisualState } from "./mission-states.js";

export type MissionDockDirection = "vertical" | "horizontal";

export type MissionDockEdgeState = "done" | "running" | "awaiting" | "ready" | "blocked" | "error";

export interface MissionDockNodeBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly scale: number;
}

export interface MissionDockEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly state: MissionDockEdgeState;
}

export interface MissionDockLayout {
  readonly nodes: ReadonlyMap<string, MissionDockNodeBox>;
  readonly edges: readonly MissionDockEdge[];
  readonly scale: number;
  readonly contentW: number;
  readonly contentH: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly isPannable: boolean;
  readonly panX: number;
  readonly panY: number;
  readonly panMinX: number;
  readonly panMaxX: number;
  readonly panMinY: number;
  readonly panMaxY: number;
  readonly overflowX: number;
  readonly overflowY: number;
}

export interface MissionDockPoint {
  readonly x: number;
  readonly y: number;
}

export interface MissionDockCurve {
  readonly d: string;
  readonly p0: MissionDockPoint;
  readonly p1: MissionDockPoint;
  readonly p2: MissionDockPoint;
  readonly p3: MissionDockPoint;
}

const MIN_READABLE_SCALE = 0.68;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * 상시 임무 그래프의 차수별 순서와 간선 상태를 정한다.
 *
 * 위상 깊이는 프로토콜의 `missionDepths`를 그대로 사용해 기존 그래프·편성 순과 동일한 차수를
 * 보장한다. 세로 배치는 위→아래 차수 행, 가로 배치는 좌→우 차수 열로 배치하며 각 차수는
 * 교차축 중앙에 정렬된다. 선행 평균 레인 기준 정렬로 분기→합류 교차를 줄인다.
 */
export function prepareMissionDock(
  missions: readonly ObjectiveMission[],
  states: ReadonlyMap<string, MissionDockVisualState>,
  direction: MissionDockDirection,
) {
  if (missions.length === 0) return null;
  const orderIndex = new Map<string, number>();
  missions.forEach((mission, index) => orderIndex.set(mission.id, index + 1));

  const placed: ObjectiveMission[] = [];
  const loose: ObjectiveMission[] = [];
  for (const mission of missions) {
    if (isLoose(mission)) loose.push(mission);
    else placed.push(mission);
  }

  const placedById = new Map(placed.map((mission) => [mission.id, mission]));
  const prereqsById = new Map<string, readonly string[]>();
  for (const mission of placed) {
    const valid = [...new Set(mission.prerequisites)].filter((id) => id !== mission.id && placedById.has(id));
    prereqsById.set(mission.id, valid);
  }

  // 프로토콜의 missionDepths로 위상 깊이를 계산한다(미분류·순환 보호 포함).
  // 가로 도크에서는 미분류 임무가 한 열에 세로 적층되지 않도록 배치된 마지막 열 다음부터 좌→우로 흐르게 둔다.
  const depth = missionDepths(placed);
  const maxPlacedRank = placed.length > 0 ? Math.max(0, ...depth.values()) : -1;
  const looseStartRank = placed.length > 0 ? maxPlacedRank + 1 : 0;
  loose.forEach((mission, index) => {
    depth.set(mission.id, direction === "horizontal" ? looseStartRank + index : looseStartRank);
    prereqsById.set(mission.id, []);
  });

  const maxRank = Math.max(0, ...depth.values());
  const ranks: ObjectiveMission[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const mission of missions) {
    ranks[depth.get(mission.id) ?? 0]!.push(mission);
  }

  const laneOrder = new Map<string, number>();
  const indexOf = (mission: ObjectiveMission) => orderIndex.get(mission.id) ?? 0;
  ranks[0]!.sort((a, b) => indexOf(a) - indexOf(b));
  ranks[0]!.forEach((mission, idx) => laneOrder.set(mission.id, idx));

  for (let rank = 1; rank <= maxRank; rank += 1) {
    ranks[rank]!.sort((a, b) => {
      const avgLane = (mission: ObjectiveMission): number => {
        const parents = (prereqsById.get(mission.id) ?? []).filter((id) => laneOrder.has(id));
        if (parents.length === 0) return Number.MAX_SAFE_INTEGER;
        const sum = parents.reduce((acc, id) => acc + (laneOrder.get(id) ?? 0), 0);
        return sum / parents.length;
      };
      const diff = avgLane(a) - avgLane(b);
      return Math.abs(diff) > 0.01 ? diff : indexOf(a) - indexOf(b);
    });
    ranks[rank]!.forEach((mission, idx) => laneOrder.set(mission.id, idx));
  }

  const maxLanes = Math.max(1, ...ranks.map((group) => group.length));
  const edges: MissionDockEdge[] = [];
  for (const mission of placed) {
    const toState = states.get(mission.id) ?? "blocked";
    for (const parentId of prereqsById.get(mission.id) ?? []) {
      const fromState = states.get(parentId) ?? "blocked";
      const edgeState: MissionDockEdgeState = toState === "error"
        ? "error"
        : toState === "running"
          ? "running"
          : toState === "awaiting"
            ? "awaiting"
            : fromState === "done" && toState === "done"
              ? "done"
              : toState === "blocked" || toState === "unplaced"
                ? "blocked"
                : "ready";
      edges.push({
        id: `${parentId}->${mission.id}`,
        from: parentId,
        to: mission.id,
        state: edgeState,
      });
    }
  }

  return { direction, ranks, maxRank, maxLanes, edges };
}

/** 도크 크기나 팬 위치가 바뀌어도 임무의 차수와 간선은 그대로 쓴다. */
export function computeMissionDockLayout(
  graph: ReturnType<typeof prepareMissionDock>,
  viewW: number,
  viewH: number,
  panX = 0,
  panY = 0,
): MissionDockLayout {
  if (!graph) {
    return {
      nodes: new Map(),
      edges: [],
      scale: 1,
      contentW: 0,
      contentH: 0,
      offsetX: 0,
      offsetY: 0,
      isPannable: false,
      panX: 0,
      panY: 0,
      panMinX: 0,
      panMaxX: 0,
      panMinY: 0,
      panMaxY: 0,
      overflowX: 0,
      overflowY: 0,
    };
  }

  const { direction, ranks, maxRank, maxLanes, edges } = graph;
  const safeW = Math.max(160, viewW);
  const safeH = Math.max(96, viewH);
  const padX = direction === "vertical" && safeW < 300 ? 12 : 18;
  const padY = direction === "horizontal" && safeH < 150 ? 10 : 18;
  const innerW = Math.max(120, safeW - padX * 2);
  const innerH = Math.max(64, safeH - padY * 2);

  let nodeW: number;
  let nodeH: number;
  let rankGap: number;
  let laneGap: number;

  if (direction === "vertical") {
    nodeW = maxLanes === 1
      ? Math.min(220, Math.max(168, Math.round(innerW * 0.72)))
      : Math.min(184, Math.max(150, Math.round((innerW - (maxLanes - 1) * 14) / maxLanes)));
    nodeH = 54;
    laneGap = maxLanes > 1
      ? Math.min(24, Math.max(12, Math.round((innerW - maxLanes * nodeW) / (maxLanes + 1))))
      : 0;
    const idealRankGap = maxRank > 0 ? Math.round((innerH - (maxRank + 1) * nodeH) / (maxRank + 1.4)) : 44;
    rankGap = clamp(idealRankGap, 36, 72);
  } else {
    nodeW = Math.min(186, Math.max(152, Math.round((innerW - maxRank * 44) / (maxRank + 1))));
    nodeH = maxLanes === 1 ? 56 : 50;
    const idealRankGap = maxRank > 0 ? Math.round((innerW - (maxRank + 1) * nodeW) / (maxRank + 1.4)) : 44;
    rankGap = clamp(idealRankGap, 40, 76);
    const idealLaneGap = maxLanes > 1 ? Math.round((innerH - maxLanes * nodeH) / (maxLanes + 1)) : 0;
    laneGap = maxLanes > 1 ? clamp(idealLaneGap, 10, 26) : 0;
  }

  const rawNodes = new Map<string, { x: number; y: number; w: number; h: number }>();
  let contentW = 0;
  let contentH = 0;

  if (direction === "vertical") {
    const singleW = Math.min(212, Math.max(nodeW, Math.round(innerW * 0.66)));
    const widthForRank = (count: number) => (count === 1 ? singleW : nodeW);
    const rankWidths = ranks.map((group) => group.length * widthForRank(group.length) + Math.max(0, group.length - 1) * laneGap);
    contentW = Math.max(1, ...rankWidths);
    contentH = (maxRank + 1) * nodeH + maxRank * rankGap;

    ranks.forEach((group, rank) => {
      const w = widthForRank(group.length);
      const rowW = rankWidths[rank]!;
      const startX = (contentW - rowW) / 2;
      const y = rank * (nodeH + rankGap);
      group.forEach((mission, index) => {
        const x = startX + index * (w + laneGap);
        rawNodes.set(mission.id, { x, y, w, h: nodeH });
      });
    });
  } else {
    const rankHeights = ranks.map((group) => group.length * nodeH + Math.max(0, group.length - 1) * laneGap);
    contentW = (maxRank + 1) * nodeW + maxRank * rankGap;
    contentH = Math.max(1, ...rankHeights);

    ranks.forEach((group, rank) => {
      const colH = rankHeights[rank]!;
      const startY = (contentH - colH) / 2;
      const x = rank * (nodeW + rankGap);
      group.forEach((mission, index) => {
        const y = startY + index * (nodeH + laneGap);
        rawNodes.set(mission.id, { x, y, w: nodeW, h: nodeH });
      });
    });
  }

  const fitScale = Math.min(1, innerW / Math.max(1, contentW), innerH / Math.max(1, contentH));
  const scale = Math.max(MIN_READABLE_SCALE, fitScale);
  const scaledW = contentW * scale;
  const scaledH = contentH * scale;
  const excessW = Math.max(0, scaledW - innerW);
  const excessH = Math.max(0, scaledH - innerH);
  const overflowX = excessW / 2;
  const overflowY = excessH / 2;
  const isPannable = overflowX > 2 || overflowY > 2;

  // 주 흐름 축이 넘칠 때는 첫 임무(가로=좌측, 세로=상단)부터 보이도록 시작 정렬하고, 교차축은 중앙 정렬한다.
  const startAlignX = direction === "horizontal" && overflowX > 2;
  const startAlignY = direction === "vertical" && overflowY > 2;
  const panMinX = overflowX > 2 ? (startAlignX ? -excessW : -overflowX) : 0;
  const panMaxX = overflowX > 2 ? (startAlignX ? 0 : overflowX) : 0;
  const panMinY = overflowY > 2 ? (startAlignY ? -excessH : -overflowY) : 0;
  const panMaxY = overflowY > 2 ? (startAlignY ? 0 : overflowY) : 0;
  const clampedPanX = isPannable ? clamp(panX, panMinX, panMaxX) : 0;
  const clampedPanY = isPannable ? clamp(panY, panMinY, panMaxY) : 0;

  const baseOffsetX = startAlignX ? padX : (safeW - scaledW) / 2;
  const baseOffsetY = startAlignY ? padY : (safeH - scaledH) / 2;
  const offsetX = baseOffsetX + clampedPanX;
  const offsetY = baseOffsetY + clampedPanY;

  const nodes = new Map<string, MissionDockNodeBox>();
  for (const [id, box] of rawNodes.entries()) {
    nodes.set(id, {
      x: offsetX + box.x * scale,
      y: offsetY + box.y * scale,
      w: box.w,
      h: box.h,
      scale,
    });
  }

  return {
    nodes,
    edges,
    scale,
    contentW,
    contentH,
    offsetX,
    offsetY,
    isPannable,
    panX: clampedPanX,
    panY: clampedPanY,
    panMinX,
    panMaxX,
    panMinY,
    panMaxY,
    overflowX,
    overflowY,
  };
}

/** 두 노드 상자 사이의 3차 베지에 곡선 — 세로는 하단→상단 포트, 가로는 우측→좌측 포트를 잇는다. */
export function missionDockBezierPath(
  from: MissionDockNodeBox,
  to: MissionDockNodeBox,
  direction: MissionDockDirection,
): MissionDockCurve {
  const aw = from.w * from.scale;
  const ah = from.h * from.scale;
  const bw = to.w * to.scale;
  const bh = to.h * to.scale;

  if (direction === "vertical") {
    const x1 = from.x + aw / 2;
    const y1 = from.y + ah;
    const x2 = to.x + bw / 2;
    const y2 = to.y;
    const dy = Math.max(24, Math.abs(y2 - y1) * 0.52);
    const p0 = { x: x1, y: y1 };
    const p1 = { x: x1, y: y1 + dy };
    const p2 = { x: x2, y: y2 - dy };
    const p3 = { x: x2, y: y2 };
    return {
      d: `M ${round1(p0.x)} ${round1(p0.y)} C ${round1(p1.x)} ${round1(p1.y)}, ${round1(p2.x)} ${round1(p2.y)}, ${round1(p3.x)} ${round1(p3.y)}`,
      p0,
      p1,
      p2,
      p3,
    };
  }

  const x1 = from.x + aw;
  const y1 = from.y + ah / 2;
  const x2 = to.x;
  const y2 = to.y + bh / 2;
  const dx = Math.max(24, Math.abs(x2 - x1) * 0.52);
  const p0 = { x: x1, y: y1 };
  const p1 = { x: x1 + dx, y: y1 };
  const p2 = { x: x2 - dx, y: y2 };
  const p3 = { x: x2, y: y2 };
  return {
    d: `M ${round1(p0.x)} ${round1(p0.y)} C ${round1(p1.x)} ${round1(p1.y)}, ${round1(p2.x)} ${round1(p2.y)}, ${round1(p3.x)} ${round1(p3.y)}`,
    p0,
    p1,
    p2,
    p3,
  };
}
