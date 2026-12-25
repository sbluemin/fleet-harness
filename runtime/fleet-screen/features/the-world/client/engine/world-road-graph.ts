import type { NavPoint } from "./world-nav-grid.js";

/**
 * 먼 길찾기용 큰 길 그래프.
 *
 * 격자 A*로 1km를 건너면 탐색 칸이 수십만으로 늘어난다. 먼 길은 길 위의 점을 잇는 최단 경로를 먼저 구하고,
 * 길까지 나가고 들어오는 양 끝만 격자로 푼다. 걷는 모습도 길을 따라가게 된다.
 */
export type NavRoad = readonly { readonly x: number; readonly z: number }[];

export interface WorldRoadGraph {
  /** 길 위 점의 목록. 이어진 길이 없으면 null. */
  route(startX: number, startZ: number, goalX: number, goalZ: number): NavPoint[] | null;
}

/** 서로 다른 길의 끝점을 하나의 교차로로 잇는 최대 거리. */
const JUNCTION_REACH = 9;

export function createWorldRoadGraph(roads: readonly NavRoad[]): WorldRoadGraph {
  const xs: number[] = [];
  const zs: number[] = [];
  const roadOf: number[] = [];
  const edges: { readonly to: number; readonly cost: number }[][] = [];
  const link = (a: number, b: number): void => {
    const cost = Math.hypot(xs[a]! - xs[b]!, zs[a]! - zs[b]!);
    edges[a]!.push({ to: b, cost });
    edges[b]!.push({ to: a, cost });
  };

  const ends: number[] = [];
  roads.forEach((road, roadIndex) => {
    road.forEach((point, index) => {
      const node = xs.length;
      xs.push(point.x);
      zs.push(point.z);
      roadOf.push(roadIndex);
      edges.push([]);
      if (index > 0) link(node - 1, node);
      if (index === 0 || index === road.length - 1) ends.push(node);
    });
  });
  for (const end of ends) {
    const nearestByRoad = new Map<number, { node: number; distance: number }>();
    for (let node = 0; node < xs.length; node += 1) {
      if (roadOf[node] === roadOf[end]) continue;
      const distance = Math.hypot(xs[node]! - xs[end]!, zs[node]! - zs[end]!);
      const best = nearestByRoad.get(roadOf[node]!);
      if (distance <= JUNCTION_REACH && (!best || distance < best.distance)) nearestByRoad.set(roadOf[node]!, { node, distance });
    }
    for (const { node } of nearestByRoad.values()) link(end, node);
  }

  const nearest = (x: number, z: number): number => {
    let best = -1;
    let bestSq = Number.POSITIVE_INFINITY;
    for (let node = 0; node < xs.length; node += 1) {
      const dx = xs[node]! - x;
      const dz = zs[node]! - z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq < bestSq) {
        bestSq = distanceSq;
        best = node;
      }
    }
    return best;
  };

  return {
    route(startX, startZ, goalX, goalZ) {
      const start = nearest(startX, startZ);
      const goal = nearest(goalX, goalZ);
      if (start < 0) return null;
      const cost = new Float64Array(xs.length).fill(Number.POSITIVE_INFINITY);
      const previous = new Int32Array(xs.length).fill(-1);
      const heap: { node: number; f: number }[] = [];
      const push = (node: number, f: number): void => {
        let i = heap.length;
        heap.push({ node, f });
        while (i > 0) {
          const parent = (i - 1) >> 1;
          if (heap[parent]!.f <= f) break;
          heap[i] = heap[parent]!;
          i = parent;
        }
        heap[i] = { node, f };
      };
      const pop = (): number => {
        const top = heap[0]!.node;
        const last = heap.pop()!;
        if (heap.length > 0) {
          let i = 0;
          for (;;) {
            let child = i * 2 + 1;
            if (child >= heap.length) break;
            if (child + 1 < heap.length && heap[child + 1]!.f < heap[child]!.f) child += 1;
            if (last.f <= heap[child]!.f) break;
            heap[i] = heap[child]!;
            i = child;
          }
          heap[i] = last;
        }
        return top;
      };
      const remaining = (node: number): number => Math.hypot(xs[node]! - xs[goal]!, zs[node]! - zs[goal]!);
      cost[start] = 0;
      push(start, remaining(start));
      while (heap.length > 0) {
        const node = pop();
        if (node === goal) break;
        for (const edge of edges[node]!) {
          const next = cost[node]! + edge.cost;
          if (next >= cost[edge.to]!) continue;
          cost[edge.to] = next;
          previous[edge.to] = node;
          push(edge.to, next + remaining(edge.to));
        }
      }
      if (cost[goal] === Number.POSITIVE_INFINITY) return null;
      const out: NavPoint[] = [];
      for (let node = goal; node !== -1; node = previous[node]!) out.push({ x: xs[node]!, z: zs[node]! });
      return out.reverse();
    },
  };
}
