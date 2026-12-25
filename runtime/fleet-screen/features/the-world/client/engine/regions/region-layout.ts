import type { RegionPlacement, WorldRegionId } from "./region-contract.js";

/**
 * 네 지역의 자리. 강은 +x로 흐르므로 상류인 서쪽이 고산, 하류인 동쪽이 바다다.
 *
 * 지역 전체가 이동 반경 안에 들어올 때만 켜진다(`createRegionField`).
 */
export const REGION_RADIUS = 130;
const REGION_CENTER_DISTANCE = 370;

export const REGION_PLACEMENTS: Readonly<Record<WorldRegionId, RegionPlacement>> = {
  forest: { id: "forest", x: 0, z: -REGION_CENTER_DISTANCE, radius: REGION_RADIUS, gate: { x: 0, z: 126 } },
  harbor: { id: "harbor", x: REGION_CENTER_DISTANCE, z: 0, radius: REGION_RADIUS, gate: { x: -124, z: -30 } },
  canyon: { id: "canyon", x: 0, z: REGION_CENTER_DISTANCE, radius: REGION_RADIUS, gate: { x: 0, z: -126 } },
  alpine: { id: "alpine", x: -REGION_CENTER_DISTANCE, z: 0, radius: REGION_RADIUS, gate: { x: 124, z: -30 } },
};

/** 강과 바다가 함께 쓰는 수면 높이. */
export const WORLD_WATER_Y = -0.045;
