import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "./regions/naval-base/layout.js";
import { BROOK_BRIDGES, type BrookBridgeSpec } from "./brook-geometry.js";
import type { WorldRegionId } from "./regions/region-contract.js";
import { REGION_PLACEMENTS } from "./regions/region-layout.js";

/**
 * 큰 맵의 자리 배치 단일 진실 — 큰 길과 사령관 마을 자리.
 *
 * - three 없이 계산되는 순수 값만 둔다. 지형·길 메쉬, 마을 투영, 길찾기, 미니맵이 같은 값을 읽는다.
 * - 큰 길은 마을 수와 무관하게 고정한다. 마을은 가장 가까운 큰 길로 정문을 낸다.
 */

export interface WorldPoint {
  readonly x: number;
  readonly z: number;
}

export interface WorldRegionSite extends WorldPoint {
  readonly id: WorldRegionId;
  readonly radius: number;
  /** 큰 길이 닿는 지역 입구(월드 좌표). */
  readonly entrance: WorldPoint;
}

export const WORLD_REGION_SITES: readonly WorldRegionSite[] = Object.values(REGION_PLACEMENTS).map((region) => ({
  id: region.id,
  x: region.x,
  z: region.z,
  radius: region.radius,
  entrance: { x: region.x + region.gate.x, z: region.z + region.gate.z },
}));

export interface WorldMainRoad {
  readonly id: string;
  readonly width: number;
  /** 약 12m 간격으로 표본한 중심선. */
  readonly points: readonly WorldPoint[];
}

const ROAD_SAMPLE_STEP = 12;

/** 제어점을 모두 지나는 Catmull-Rom 곡선의 표본. */
function sampleRoad(controls: readonly WorldPoint[]): readonly WorldPoint[] {
  const out: WorldPoint[] = [];
  const last = controls.length - 1;
  for (let i = 0; i < last; i += 1) {
    const p0 = controls[Math.max(0, i - 1)]!;
    const p1 = controls[i]!;
    const p2 = controls[i + 1]!;
    const p3 = controls[Math.min(last, i + 2)]!;
    const steps = Math.max(1, Math.round(Math.hypot(p2.x - p1.x, p2.z - p1.z) / ROAD_SAMPLE_STEP));
    for (let s = 0; s < steps; s += 1) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push({
        x: 0.5 * (2 * p1.x + (p2.x - p0.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (3 * p1.x - p0.x - 3 * p2.x + p3.x) * t3),
        z: 0.5 * (2 * p1.z + (p2.z - p0.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (3 * p1.z - p0.z - 3 * p2.z + p3.z) * t3),
      });
    }
  }
  out.push(controls[last]!);
  return out;
}

function bridgeEnd(id: BrookBridgeSpec["id"], side: -1 | 1): WorldPoint {
  const bridge = BROOK_BRIDGES.find((entry) => entry.id === id)!;
  const reach = side * (bridge.halfSpan + 0.45);
  return { x: bridge.x + Math.sin(bridge.yaw) * reach, z: bridge.z + Math.cos(bridge.yaw) * reach };
}

function polar(radius: number, degrees: number): WorldPoint {
  const angle = (degrees * Math.PI) / 180;
  return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
}

const TRUNK_WIDTH = 2.2;
const RING_WIDTH = 1.8;
const LOOP_WIDTH = 1.55;

const LANE_WIDTH = 1.45;

const NORTH_LANE: WorldPoint = { x: 0, z: -90 };
const SOUTH_LANE: WorldPoint = { x: 7, z: 96 };
const EAST_LANE: WorldPoint = { x: 60, z: -14 };
const WEST_LANE: WorldPoint = { x: -60, z: -14 };
const EAST_CUT: WorldPoint = { x: 116, z: -20 };
const WEST_CUT: WorldPoint = { x: -116, z: -20 };
const NORTH_CROSS: WorldPoint = { x: 6, z: -168 };
const SOUTH_CROSS: WorldPoint = { x: -6, z: 172 };
const EAST_CROSS: WorldPoint = { x: 172, z: -26 };
const WEST_CROSS: WorldPoint = { x: -172, z: -26 };
const SOUTH_FORK: WorldPoint = { x: 0, z: 50 };

/** 사분면 고리길 — 순환로에서 나가 지역 사이 들판과 모서리 명소 입구를 돌아 다시 순환로로 돌아온다. */
function quadrantLoop(id: string, base: number, from: WorldPoint, to: WorldPoint, regionId: WorldRegionId): WorldMainRoad {
  const region = REGION_PLACEMENTS[regionId];
  const entrance: WorldPoint = { x: region.x + region.gate.x, z: region.z + region.gate.z };
  return {
    id,
    width: LOOP_WIDTH,
    points: sampleRoad([
      from,
      polar(232, base - 14),
      polar(312, base - 19),
      polar(346, base - 14),
      entrance,
      polar(340, base + 14),
      polar(304, base + 18),
      polar(236, base + 13),
      to,
    ]),
  };
}

const NE_A = polar(170, -38);
const NE_B = polar(172, -55);
const NW_A = polar(172, -125);
const NW_B = polar(170, -142);
const SE_A = polar(172, 36);
const SE_B = polar(172, 56);
const SW_A = polar(172, 124);
const SW_B = polar(172, 144);

const crossroads: WorldPoint = { x: 0, z: 0 };
const { gate, gateApproach } = NAVAL_BASE_LAYOUT;
// 기존 마을의 정문 방향을 결정하는 마지막 굽이까지는 이전 곡선을 그대로 쓴다.
const lastBend = { x: 212, z: -34 };
const harborRoad = sampleRoad([{ x: 18, z: -5 }, EAST_LANE, EAST_CUT, EAST_CROSS, lastBend, gate]);
const harborApproach = NAVAL_BASE_ENABLED ? [
  ...harborRoad.filter((point) => point.x <= lastBend.x),
  { x: lastBend.x + 6, z: lastBend.z },
  { x: gateApproach.startX, z: gate.z },
  gate,
] : harborRoad;

const meadowJunction: readonly WorldMainRoad[] = NAVAL_BASE_ENABLED ? [
  { id: "fork-north", width: TRUNK_WIDTH, points: [crossroads, { x: 0, z: -19 }] },
  { id: "fork-west", width: TRUNK_WIDTH, points: [crossroads, { x: -18, z: -5 }] },
  { id: "fork-east", width: TRUNK_WIDTH, points: [crossroads, { x: 18, z: -5 }] },
] : [];

export const WORLD_MAIN_ROADS: readonly WorldMainRoad[] = [
  // 광장에서 네 지역 입구로 곧게 뻗는 큰 길
  { id: "trunk-forest", width: TRUNK_WIDTH, points: sampleRoad([{ x: 0, z: -19 }, { x: -7, z: -54 }, NORTH_LANE, { x: 9, z: -128 }, NORTH_CROSS, { x: -5, z: -208 }, { x: 0, z: -244 }]) },
  { id: "trunk-harbor", width: TRUNK_WIDTH, points: harborApproach },
  { id: "trunk-alpine", width: TRUNK_WIDTH, points: sampleRoad([{ x: -18, z: -5 }, WEST_LANE, WEST_CUT, WEST_CROSS, { x: -212, z: -34 }, { x: -246, z: -30 }]) },
  { id: "trunk-canyon-east", width: TRUNK_WIDTH, points: sampleRoad([bridgeEnd("east-central", 1), { x: 6, z: 36 }, SOUTH_FORK]) },
  { id: "trunk-canyon-west", width: TRUNK_WIDTH, points: sampleRoad([bridgeEnd("west-central", 1), { x: -8, z: 38 }, SOUTH_FORK]) },
  { id: "trunk-canyon", width: TRUNK_WIDTH, points: sampleRoad([SOUTH_FORK, SOUTH_LANE, { x: -6, z: 134 }, SOUTH_CROSS, { x: 5, z: 212 }, { x: 0, z: 244 }]) },
  // 안쪽 마을길 — 중간 다리로 강을 건너 광장을 한 바퀴 돈다
  { id: "lane-north-east", width: LANE_WIDTH, points: sampleRoad([NORTH_LANE, polar(104, -66), polar(106, -42), { x: 84, z: -34 }, EAST_LANE]) },
  { id: "lane-north-west", width: LANE_WIDTH, points: sampleRoad([NORTH_LANE, polar(104, -114), polar(106, -138), { x: -84, z: -34 }, WEST_LANE]) },
  { id: "lane-bridge-east", width: LANE_WIDTH, points: sampleRoad([EAST_LANE, bridgeEnd("east-mid", -1)]) },
  { id: "lane-bridge-west", width: LANE_WIDTH, points: sampleRoad([WEST_LANE, bridgeEnd("west-mid", -1)]) },
  { id: "lane-south-east", width: LANE_WIDTH, points: sampleRoad([bridgeEnd("east-mid", 1), polar(92, 34), polar(108, 56), SOUTH_LANE]) },
  { id: "lane-south-west", width: LANE_WIDTH, points: sampleRoad([bridgeEnd("west-mid", 1), polar(92, 146), polar(108, 122), SOUTH_LANE]) },
  // 순환로로 빠지는 지름길 — 바깥 다리를 건넌다
  { id: "cut-bridge-east", width: LANE_WIDTH, points: sampleRoad([EAST_CUT, bridgeEnd("east-outer", -1)]) },
  { id: "cut-bridge-west", width: LANE_WIDTH, points: sampleRoad([WEST_CUT, bridgeEnd("west-outer", -1)]) },
  { id: "cut-south-east", width: LANE_WIDTH, points: sampleRoad([bridgeEnd("east-outer", 1), { x: 122, z: 62 }, SE_A]) },
  { id: "cut-south-west", width: LANE_WIDTH, points: sampleRoad([bridgeEnd("west-outer", 1), { x: -122, z: 62 }, SW_B]) },
  // 순환로 — 강은 동·서 먼 다리로 건넌다
  { id: "ring-north-east", width: RING_WIDTH, points: sampleRoad([NORTH_CROSS, polar(174, -72), NE_B, NE_A, polar(168, -22), EAST_CROSS]) },
  { id: "ring-north-west", width: RING_WIDTH, points: sampleRoad([NORTH_CROSS, polar(174, -108), NW_A, NW_B, polar(168, -158), WEST_CROSS]) },
  { id: "ring-bridge-east", width: RING_WIDTH, points: sampleRoad([EAST_CROSS, bridgeEnd("east-far", -1)]) },
  { id: "ring-bridge-west", width: RING_WIDTH, points: sampleRoad([WEST_CROSS, bridgeEnd("west-far", -1)]) },
  { id: "ring-south-east", width: RING_WIDTH, points: sampleRoad([bridgeEnd("east-far", 1), polar(174, 22), SE_A, SE_B, polar(172, 74), SOUTH_CROSS]) },
  { id: "ring-south-west", width: RING_WIDTH, points: sampleRoad([bridgeEnd("west-far", 1), polar(174, 158), SW_B, SW_A, polar(172, 106), SOUTH_CROSS]) },
  quadrantLoop("loop-north-east", -45, NE_B, NE_A, "maple"),
  quadrantLoop("loop-north-west", -135, NW_B, NW_A, "springs"),
  quadrantLoop("loop-south-east", 45, SE_A, SE_B, "sunflower"),
  quadrantLoop("loop-south-west", 135, SW_A, SW_B, "wetland"),
  ...meadowJunction,
];

/** 길찾기만 쓰는 이음 — 광장 둘레와 다리 상판. 광장 바닥과 다리는 장면이 따로 그린다. */
export const WORLD_ROAD_LINKS: readonly (readonly WorldPoint[])[] = [
  NAVAL_BASE_ENABLED ? [bridgeEnd("east-central", -1), crossroads, bridgeEnd("west-central", -1)] : [
    { x: 0, z: -19 },
    { x: 13, z: -14 },
    { x: 18, z: -5 },
    { x: 14, z: 4 },
    bridgeEnd("east-central", -1),
    bridgeEnd("west-central", -1),
    { x: -15, z: 4 },
    { x: -18, z: -5 },
    { x: -13, z: -14 },
    { x: 0, z: -19 },
  ],
  ...BROOK_BRIDGES.map((bridge) => [bridgeEnd(bridge.id, -1), bridgeEnd(bridge.id, 1)]),
];

/** 큰 길에서 가장 가까운 점과 거리. */
export function nearestMainRoadPoint(x: number, z: number): WorldPoint & { readonly distance: number } {
  let bestX = 0;
  let bestZ = 0;
  let best = Number.POSITIVE_INFINITY;
  for (const road of WORLD_MAIN_ROADS) {
    for (let i = 1; i < road.points.length; i += 1) {
      const a = road.points[i - 1]!;
      const b = road.points[i]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lengthSq = dx * dx + dz * dz;
      const t = lengthSq > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lengthSq)) : 0;
      const px = a.x + dx * t;
      const pz = a.z + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d < best) {
        best = d;
        bestX = px;
        bestZ = pz;
      }
    }
  }
  return { x: bestX, z: bestZ, distance: best };
}

/**
 * 마을 자리표. 저장된 자리 번호(`world.villageSeat`)가 가리키므로 순서를 바꾸거나 중간을 빼지 않는다.
 *
 * - 가장 큰 마을(반경 12.7m)이 들어가도 서로, 큰 길, 강, 지역, 입구와 겹치지 않는다.
 * - 앞 번호부터 광장 둘레 8곳, 순환로 6곳, 네 고리길 1곳씩을 먼저 채워 인원이 적어도 온 땅에 흩어진다.
 */
const VILLAGE_SEATS: readonly (readonly [x: number, z: number])[] = [
  [-96, 72], [-28, -72], [28, 72], [108, -56], [-116, -44], [100, 32], [44, -116], [-32, 120],
  [-28, -208], [160, 132], [212, -12], [-196, 32], [28, 212], [-132, -156], [-256, 156], [304, -136],
  [156, 256], [-136, -304], [136, -172], [-136, 172], [192, -100], [-208, -60], [84, 124], [-64, 184],
  [-180, -316], [192, -56], [-24, 200], [100, 76], [-16, -132], [316, -180], [-316, 180], [180, 316],
  [-264, -152], [264, 156], [156, -272], [-156, 272], [-60, -48], [84, -180], [-184, 76], [108, 256],
  [-104, -232], [188, 60], [48, -192], [-204, 104], [-56, -140], [100, 200], [40, -32], [-208, -8],
  [184, -248], [-148, 212], [192, 232], [-32, 40], [236, -152], [332, 148], [-332, -148], [-100, 240],
  [100, -236], [-200, -144], [236, 100], [-152, 332], [24, 148], [152, -332], [-104, -104], [-312, 144],
  [144, 312], [-84, -180], [232, -192], [-184, 248], [132, 156], [-172, -88], [20, -212], [-232, 192],
  [48, 44], [100, -112], [-248, -184], [188, -148], [-208, 152], [228, 196], [-244, -100], [-144, 48],
  [-152, -208], [-84, 124], [-192, -232], [140, -136], [-288, 120], [60, 188], [-208, -96], [260, -108],
  [20, -68], [152, 204], [-172, 140], [-100, 28], [212, 148], [-156, -256], [-256, 108], [148, -220],
];

export const VILLAGE_SEAT_COUNT = VILLAGE_SEATS.length;

export interface VillageSeat extends WorldPoint {
  /** 마을 중심에서 가장 가까운 큰 길을 향하는 정문 각도. */
  readonly gateAngle: number;
  /** 정문 길이 만나는 큰 길 위의 점. */
  readonly road: WorldPoint;
}

const seatCache = new Map<number, VillageSeat>();

/** 자리 번호의 마을 중심과 정문. 자리표를 넘는 번호는 처음부터 다시 쓴다. */
export function resolveVillageSeat(seat: number): VillageSeat {
  const index = seat % VILLAGE_SEATS.length;
  let resolved = seatCache.get(index);
  if (!resolved) {
    const [x, z] = VILLAGE_SEATS[index]!;
    const road = nearestMainRoadPoint(x, z);
    resolved = { x, z, gateAngle: Math.atan2(road.z - z, road.x - x), road: { x: road.x, z: road.z } };
    seatCache.set(index, resolved);
  }
  return resolved;
}
