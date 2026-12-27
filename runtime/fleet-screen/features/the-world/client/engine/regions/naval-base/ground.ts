import { harborSeaFloor } from "../harbor/harbor-ground.js";
import type { RegionGround } from "../region-contract.js";
import { WORLD_WATER_Y } from "../region-layout.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";

const { center, radius, gateApproach, headquarters, pier, plazaY, quays, slipway } = base;

function ramp(a: number, b: number, v: number): number {
  return Math.max(0, Math.min(1, (v - a) / (b - a)));
}

function inside(x: number, z: number, r: { x0: number; x1: number; z0: number; z1: number }): boolean {
  return x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
}

/** 월드 z. 손잡이와 줍기 자리도 보행면의 두 경사와 가운데 평탄부를 그대로 쓴다. */
export function slipwayHeight(z: number): number {
  const low = Math.min(ramp(slipway.z0, slipway.lowZ0, z), ramp(slipway.z1, slipway.lowZ1, z));
  return quays.recovery.y + (slipway.lowY - quays.recovery.y) * low;
}

function onPier(x: number, z: number): boolean {
  return inside(x, z, pier.deck) || inside(x, z, pier.lookout);
}

/** 지면 밖의 계단과 수면 위 상판. 모델과 이동 판정 모두 월드 높이를 쓴다. */
function deckHeight(lx: number, lz: number): number | null {
  const x = lx + center.x;
  const z = lz + center.z;
  // 경사 판정이 상판 바로 아래의 해저를 읽지 않도록 접안부 1m를 육지와 공유한다.
  if (onPier(x, z) || (x >= pier.deck.x0 - 1 && x < pier.deck.x0 && z >= pier.deck.z0 && z <= pier.deck.z1)) return pier.y;
  const s = headquarters.stairs;
  if (inside(x, z, s)) return plazaY + s.rise * ramp(s.z1, s.landingZ, z);
  return null;
}

const platforms = Object.values(quays);

/** 외항을 포함해 부두가 점유하는 평면. 성벽 서쪽은 반원이고 서문 앞만 길과 이음새를 둔다. */
function hasLand(x: number, z: number): boolean {
  if (x <= center.x && (x - center.x) ** 2 + (z - center.z) ** 2 <= radius * radius) return true;
  for (const q of platforms) if (inside(x, z, q)) return true;
  return false;
}

function onApproach(x: number, z: number): boolean {
  return x >= gateApproach.startX && x <= base.gate.x &&
    z >= gateApproach.z0 - 2 && z <= gateApproach.z1 + 2;
}

function coverage(lx: number, lz: number): number {
  if (lx < gateApproach.startX - center.x || lx > radius + 6 || Math.abs(lz) > 190) return 0;
  const x = lx + center.x;
  const z = lz + center.z;
  if (lx * lx + lz * lz < radius * radius || hasLand(x, z) || onPier(x, z)) return 1;
  if (onApproach(x, z)) {
    const t = ramp(gateApproach.startX, gateApproach.endX, x);
    return t * t * (3 - 2 * t) * ramp(7, 5, Math.abs(z - base.gate.z));
  }
  return 0;
}

/** 월드 좌표. 서문~전시관~광장은 하나의 수평면으로 두고, 고도 변화는 건물 바깥에서 끝낸다. */
export function navalGroundHeight(x: number, z: number): number {
  if (z <= quays.central.z0) {
    // 사령부 동관은 평탄하게 두고 신호탑 길은 북쪽 조선소와 남쪽 광장에서 올라간다.
    const north = ramp(-105, -121, z);
    const east = ramp(376, 397, x);
    const rise = Math.min(ramp(-65, -78, z), ramp(-110, -103, z));
    return plazaY + (quays.north.y - plazaY) * north +
      (quays.signal.y - plazaY) * rise * east;
  }
  if (z < quays.central.z1) return plazaY;
  const south = Math.min(ramp(26, 34, z), ramp(340, 352, x));
  const shelf = plazaY + (quays.recovery.y - plazaY) * south +
    (quays.service.y - quays.recovery.y) * ramp(90, 102, z) * ramp(340, 352, x);
  const across = Math.min(ramp(slipway.x0 - 4, slipway.x0, x), ramp(slipway.x1 + 4, slipway.x1, x));
  return shelf + (slipwayHeight(z) - quays.recovery.y) * across;
}

export const navalGround: RegionGround = {
  meshStep: 1,
  coverage,
  outer: {
    height: harborSeaFloor,
    waterLevel: (lx) => lx < -90 ? null : WORLD_WATER_Y,
  },
  height(lx, lz, baseY) {
    const x = lx + center.x;
    const z = lz + center.z;
    if (!hasLand(x, z) && !onApproach(x, z)) return baseY;
    return navalGroundHeight(x, z);
  },
  deckHeight,
  waterLevel: () => WORLD_WATER_Y,
  surface: () => "stone",
  meadow: () => 0,
  tint(_x, _z, _y, out) {
    out.setHex(0xc9c4af);
    return 1;
  },
};
