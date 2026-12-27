import { REGION_PLACEMENTS, WORLD_WATER_Y } from "../region-layout.js";
import type { RegionPoint } from "../region-contract.js";

/** 완성된 기지와 중앙 마을 이전을 함께 전환한다. 꺼진 동안 새 자산은 로드하지 않는다. */
export const NAVAL_BASE_ENABLED: boolean = false;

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
  plazaY: 1.1,
  headquarters: {
    x: 335, z: -78, width: 80, depth: 36, height: 100,
    door: { x: 335, z: -60 },
    entrance: { x: 335, z: -53 },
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
    seagulls: { x: 435, z: -27 },
  },
  signalTower: { x: 420, z: -86, y: 8, approach: { x: 411.5, z: -86 } },
  slipway: {
    x: 382, z: 60, x0: 374, x1: 390, z0: 34, z1: 86,
    waves: { x: 389, z: 58.5 },
  },
  // 사령관 마을·다른 명소 쪽을 침범하지 않는 해안 띠. 양 끝은 원경 전용이다.
  coast: { z0: -350, z1: 350, innerZ: 130 },
  dryDock: { x: 409, z: 60 },
  shipyard: { x: 419, z: -160 },
  supplyPort: { x: 426, z: 200 },
  submarinePier: { x: 465, z: 228 },
  breakwaters: [{ x: 615, z: -260 }, { x: 615, z: 260 }],
  // 함선 원점은 수면 중앙, 선수는 회전 전 +X. rotationY는 라디안이다.
  carrier: { length: 216, width: 42, waterY: WORLD_WATER_Y, deckHeight: 15.4, height: 50.4 },
  carriers: [
    { id: "north", x: 560, z: -155, rotationY: 0 },
    { id: "center", x: 505, z: -2, rotationY: 0 },
    { id: "south", x: 560, z: 139, rotationY: Math.PI * 1.05 },
  ],
  destroyers: [{ x: 530, z: -228 }, { x: 548, z: -275 }],
  submarines: [{ x: 530, z: 220 }, { x: 530, z: 236 }, { x: 548, z: 267 }, { x: 548, z: 283 }],
} as const;
