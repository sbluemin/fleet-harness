import { NAVAL_BASE_LAYOUT } from "../../engine/regions/naval-base/layout.js";

const hall = NAVAL_BASE_LAYOUT.exhibition;
export const GALLERY_SITE = {
  ...hall, y: NAVAL_BASE_LAYOUT.plazaY,
  yaw: Math.atan2(hall.door.x - hall.x, hall.door.z - hall.z),
};
export const GALLERY_BOUNDS = {
  x0: hall.x - 8, x1: hall.x + 8,
  z0: hall.z - 6, z1: hall.z + 6,
};
