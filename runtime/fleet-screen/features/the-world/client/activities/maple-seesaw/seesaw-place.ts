import { COURT, courtPoint } from "./court-layout.js";
import { COURT_FLOOR_Y } from "./court.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";

const { x: MX, z: MZ } = REGION_PLACEMENTS.maple;

/** 놀이마당 바닥 가운데의 월드 좌표. */
export const ORIGIN = { x: MX + COURT.x, y: COURT_FLOOR_Y, z: MZ + COURT.z };

/** 놀이마당 좌표(x: 널 방향, z: 카메라 쪽)를 월드로 옮긴다. */
export function toWorld(x: number, z = 0): { x: number; z: number } {
  const p = courtPoint(x, z);
  return { x: MX + p.x, z: MZ + p.z };
}

/** 두 사람은 서로를 보되 표정이 보이도록 카메라 쪽으로 조금 돌아선다. */
export const ADMIRAL_YAW = Math.PI / 4 - 0.42;
export const PARTNER_YAW = (-3 * Math.PI) / 4 + 0.42;
