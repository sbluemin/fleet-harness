import { REGION_PLACEMENTS, WORLD_WATER_Y } from "../region-layout.js";
import type { RegionPoint } from "../region-contract.js";

/** 완성된 기지와 중앙 마을 이전을 함께 전환한다. 꺼진 동안 새 자산은 로드하지 않는다. */
export const NAVAL_BASE_ENABLED: boolean = true;

const harbor = REGION_PLACEMENTS.harbor;

/** 자리표는 미니맵·이동과 같은 월드 좌표(m). 지역 장면에 넣을 때만 중심을 뺀다. */
export function toHarborLocal(point: RegionPoint): RegionPoint {
  return { x: point.x - harbor.x, z: point.z - harbor.z };
}

export function toHarborWorld(point: RegionPoint): RegionPoint {
  return { x: point.x + harbor.x, z: point.z + harbor.z };
}

export const NAVAL_BASE_LAYOUT = {
  center: { x: harbor.x, z: harbor.z },
  radius: harbor.radius,
  gate: toHarborWorld(harbor.gate),
  gateApproach: { startX: 226, endX: 238, z0: -35, z1: -25 },
  plazaY: 1.1,
  headquarters: {
    x: 335, z: -78, width: 80, depth: 36, height: 100,
    door: { x: 335, z: -60 },
    entrance: { x: 335, z: -53 },
    stairs: { x0: 328, x1: 342, z0: -60, z1: -53, landingZ: -58, rise: 1.8, steps: 10 },
    anchor: { x: 349, z: -51, radius: 3.2 },
  },
  spawn: { x: 335, z: -14 },
  rally: { x: 335, z: -36 },
  noticeBoard: { x: 328, z: -33 },
  mailbox: { x: 325, z: -41 },
  paradeBell: { x: 344, z: -42 },
  roundtable: { x: 308, z: -43 },
  supplyCrate: { x: 342, z: -22, radius: 3, approach: { x: 342, z: -19 } },
  exhibition: { x: 309, z: -13, door: { x: 309, z: -19 }, approach: { x: 309, z: -21 } },
  landing: { x: 356, z: -36, radius: 6 },
  operations: { x: 361, z: -18 },
  // 사령부 포장 남쪽과 안벽 사이 잔디 마당의 동쪽 경계.
  courtEdge: [[344, -6], [344, 0], [352, 8], [363, 8], [370, 15]],
  windmill: { x: 292, z: -47 },
  well: { x: 322, z: -14 },
  signpost: { x: 330, z: -7 },
  campfire: { x: 311, z: -1.5 },
  benchEast: { x: 313.05, z: -1.65 },
  benchSouth: { x: 310.75, z: 0.55 },
  campfireSeat: { x: 311, z: 0.15 },
  snowman: { x: 301, z: -3 },
  pier: {
    x: 433, z: -30, y: 1.1,
    deck: { x0: 390, x1: 504, z0: -33, z1: -27 },
    lookout: { x0: 426, x1: 440, z0: -33, z1: -22 },
    end: { x: 501, z: -30 },
    seat: { x: 437.2, z: -30 },
    exit: { x: 435.6, z: -30 },
    cannon: { x: 502.25, z: -31.65, radius: 0.85, yaw: -1.27 },
    seagulls: { x: 435, z: -27 },
  },
  signalTower: { x: 420, z: -86, y: 8, approach: { x: 411.5, z: -86 } },
  slipway: {
    x: 382, z: 60, x0: 374, x1: 390, z0: 34, z1: 86,
    waves: { x: 389, z: 58.5 },
    lowY: 0.65, lowZ0: 50, lowZ1: 70,
    slots: [
      { slotId: "beach-n1", x: 377, z: 37 },
      { slotId: "beach-n2", x: 384, z: 41 },
      { slotId: "beach-n3", x: 381, z: 45 },
      { slotId: "beach-n4", x: 376, z: 48 },
      { slotId: "beach-c1", x: 380, z: 54 },
      { slotId: "beach-c2", x: 385, z: 56 },
      { slotId: "beach-c3", x: 378, z: 59 },
      { slotId: "beach-c4", x: 385, z: 62 },
      { slotId: "beach-c5", x: 380, z: 65 },
      { slotId: "beach-c6", x: 384, z: 68 },
      { slotId: "beach-s1", x: 378, z: 74 },
      { slotId: "beach-s2", x: 385, z: 77 },
      { slotId: "beach-s3", x: 377, z: 81 },
      { slotId: "beach-s4", x: 384, z: 84 },
    ],
  },
  // 사령관 마을·다른 명소 쪽을 침범하지 않는 해안 띠. 양 끝은 원경 전용이다.
  coast: { z0: -350, z1: 350, innerZ: 130, walkingLimit: 240 },
  // 안벽의 바다 쪽 끝과 평탄부 높이. 인접 구역 사이는 경사로 연결한다.
  quays: {
    shipyard: { x0: 351, x1: 428.5, z0: -190, z1: -130, y: 3.2 },
    north: { x0: 349, x1: 425, z0: -130, z1: -110, y: 3.2 },
    signal: { x0: 349, x1: 450, z0: -110, z1: -65, y: 8 },
    central: { x0: 320, x1: 390, z0: -65, z1: 26, y: 1.1 },
    recovery: { x0: 343, x1: 394, z0: 26, z1: 94, y: 2.25 },
    service: { x0: 348, x1: 424, z0: 94, z1: 130, y: 3.2 },
  },
  // 동관(동쪽 끝 x391)을 돌아 신호 요새로 오르는 접안부.
  eastWalk: { x0: 390, x1: 410, z0: -65, z1: -47 },
  // 산책로에서 신호 요새로 오르는 정면 계단. 위쪽 단은 별채 앞과 동쪽을 돌아 요새 마당에 닿는다.
  signalStairs: { x0: 402.9, x1: 408.1, z0: -67.3, z1: -58.85 },
  signalTerrace: { x0: 402.92, x1: 414.2, z0: -78, z1: -67.3, houseX: 411, houseZ: -69.78 },
  dryDock: { x: 409, z: 60 },
  shipyard: { x: 419, z: -160 },
  supplyPort: { x: 426, z: 200 },
  submarinePier: { x: 465, z: 228 },
  breakwaters: [{ x: 615, z: -260 }, { x: 615, z: 260 }],
  // 함선 원점은 수면 중앙, 선수는 회전 전 +X. rotationY는 라디안이다.
  carrier: {
    length: 216, width: 42, waterY: WORLD_WATER_Y, deckHeight: 15.4, height: 50.4, draft: 7.2,
    island: { x0: -34, x1: -4, z0: -20, z1: -7 },
  },
  destroyer: { length: 96, width: 12, draft: 4 },
  submarine: { length: 68, width: 7, draft: 5 },
  carriers: [
    { id: "north", x: 560, z: -155, rotationY: 0 },
    { id: "center", x: 505, z: 1, rotationY: 0 },
    { id: "south", x: 560, z: 139, rotationY: Math.PI * 1.05 },
  ],
  destroyers: [{ x: 530, z: -228 }, { x: 548, z: -275 }],
  submarines: [{ x: 530, z: 220 }, { x: 530, z: 236 }, { x: 548, z: 267 }, { x: 548, z: 283 }],
} as const;

/** 월드 좌표, 북단부터 남단까지. 각 구간 x1은 바다 쪽 마감선이다. */
const quays = NAVAL_BASE_LAYOUT.quays;
// 외항 끝은 경사이므로 높이는 navalGroundHeight에서 구한다.
const outer = [
  { x0: 395, x1: 456, z0: 190, z1: 250 },
  { x0: 411, x1: 475, z0: 250, z1: 300 },
  { x0: 433, x1: 509, z0: 300, z1: 325 },
  { x0: 472, x1: 552, z0: 325, z1: NAVAL_BASE_LAYOUT.coast.z1 },
] as const;

export const NAVAL_COAST = [
  ...outer.map(q => ({ ...q, z0: -q.z1, z1: -q.z0 })).reverse(),
  quays.shipyard, quays.north, quays.signal,
  { ...quays.central, z1: NAVAL_BASE_LAYOUT.eastWalk.z1, x1: NAVAL_BASE_LAYOUT.eastWalk.x1 },
  { ...quays.central, z0: NAVAL_BASE_LAYOUT.eastWalk.z1 },
  quays.recovery, quays.service,
  { x0: 351, x1: 438, z0: 130, z1: 190 },
  ...outer,
] as const;

/** 등주와 수면 반사 기준을 공유한다. 북쪽이 -1, 남쪽이 +1이다. */
export const NAVAL_PIER_LIGHTS = [393, 405, 423, 441, 453, 471, 483, 501].map((x, i) => ({
  x, side: i % 2 === 0 ? -1 : 1,
}));

/** 먼 길을 찾는 대원용 안벽 통로. 석재 포장 위에 초원 흙길은 그리지 않는다. */
const cross = { x: 381, z: NAVAL_BASE_LAYOUT.pier.z };
export const NAVAL_WALK_ROADS = [
  [NAVAL_BASE_LAYOUT.gate, { x: NAVAL_BASE_LAYOUT.rally.x, z: cross.z }, cross, NAVAL_BASE_LAYOUT.pier.end],
  [cross, { x: 381, z: -53 }, { x: 395, z: -53 }, { x: 395, z: -87 },
    { x: 397, z: -150 }, { x: 396, z: -183 }, { x: 405, z: -237 }],
  [cross, { x: 381, z: 61 }, { x: 382, z: 123 }, { x: 410, z: 154 }, { x: 410, z: 237 }],
] as const;

/** 기존 항구 반경 밖으로 뻗은 선석과 보행 부두도 HUD와 비행 안내에서 같은 지명을 쓴다. */
export function isNavalExtension(x: number, z: number): boolean {
  if (!NAVAL_BASE_ENABLED || x < NAVAL_BASE_LAYOUT.gate.x || Math.abs(z) > NAVAL_BASE_LAYOUT.coast.walkingLimit) return false;
  const { deck } = NAVAL_BASE_LAYOUT.pier;
  if (x >= deck.x0 && x <= deck.x1 && z >= deck.z0 && z <= deck.z1) return true;
  for (const q of NAVAL_COAST) {
    if (z >= q.z0 && z <= q.z1 && x >= q.x0 && x <= q.x1) return true;
  }
  return false;
}
