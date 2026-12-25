import type { RegionPlacement, WorldRegionId } from "./region-contract.js";

/**
 * 여덟 지역의 자리. 동서남북 네 지역에 더해 네 모서리 명소를 대각선에 배치한다.
 * 강은 +x로 흐르므로 상류인 서쪽이 고산, 하류인 동쪽이 바다다.
 *
 * 지역 전체가 이동 반경 안에 들어올 때만 켜진다(`createRegionField`).
 */
export const REGION_RADIUS = 130;
export const CORNER_REGION_RADIUS = 104;
const REGION_CENTER_DISTANCE = 370;
const CORNER_REGION_COORD = 298;
const CORNER_GATE_OFFSET = 70;

const CORNER_FAR_HIDE_DISTANCE = 250;

export const REGION_PLACEMENTS: Readonly<Record<WorldRegionId, RegionPlacement>> = {
  forest: { id: "forest", x: 0, z: -REGION_CENTER_DISTANCE, radius: REGION_RADIUS, gate: { x: 0, z: 126 } },
  harbor: { id: "harbor", x: REGION_CENTER_DISTANCE, z: 0, radius: REGION_RADIUS, gate: { x: -124, z: -30 } },
  canyon: { id: "canyon", x: 0, z: REGION_CENTER_DISTANCE, radius: REGION_RADIUS, gate: { x: 0, z: -126 } },
  alpine: { id: "alpine", x: -REGION_CENTER_DISTANCE, z: 0, radius: REGION_RADIUS, gate: { x: 124, z: -30 } },
  maple: { id: "maple", x: CORNER_REGION_COORD, z: -CORNER_REGION_COORD, radius: CORNER_REGION_RADIUS, gate: { x: -CORNER_GATE_OFFSET, z: CORNER_GATE_OFFSET }, farHideDistance: CORNER_FAR_HIDE_DISTANCE },
  sunflower: { id: "sunflower", x: CORNER_REGION_COORD, z: CORNER_REGION_COORD, radius: CORNER_REGION_RADIUS, gate: { x: -CORNER_GATE_OFFSET, z: -CORNER_GATE_OFFSET }, farHideDistance: CORNER_FAR_HIDE_DISTANCE },
  wetland: { id: "wetland", x: -CORNER_REGION_COORD, z: CORNER_REGION_COORD, radius: CORNER_REGION_RADIUS, gate: { x: CORNER_GATE_OFFSET, z: -CORNER_GATE_OFFSET }, farHideDistance: CORNER_FAR_HIDE_DISTANCE },
  springs: { id: "springs", x: -CORNER_REGION_COORD, z: -CORNER_REGION_COORD, radius: CORNER_REGION_RADIUS, gate: { x: CORNER_GATE_OFFSET, z: CORNER_GATE_OFFSET }, farHideDistance: CORNER_FAR_HIDE_DISTANCE },
};

/** 강과 바다가 함께 쓰는 수면 높이. */
export const WORLD_WATER_Y = -0.045;
