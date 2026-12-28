import { Color } from "three";
import { harborSeaFloor } from "../harbor/harbor-ground.js";
import type { RegionGround } from "../region-contract.js";
import { WORLD_WATER_Y } from "../region-layout.js";
import { gardenBlocked, gardenDeck, gardenDip, gardenWater } from "./garden/garden-ground.js";
import { NAVAL_BASE_LAYOUT as base, NAVAL_COAST } from "./layout.js";
import { courtFlatness, wallSetbackAt, woodsDeckHeight } from "./woods-layout.js";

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

/** 신호 요새의 정면 계단과 별채를 감싼 단. 아래 경사보다 높아 먼저 판정한다. */
function signalDeck(x: number, z: number): number | null {
  const { signalStairs: s, signalTerrace: t } = base;
  if (inside(x, z, s)) return plazaY + (quays.signal.y - plazaY) * ramp(s.z1, s.z0, z);
  return inside(x, z, t) && (x >= t.houseX || z >= t.houseZ) ? quays.signal.y : null;
}

/** 지면 밖의 계단과 수면 위 상판. 모델과 이동 판정 모두 월드 높이를 쓴다. */
function deckHeight(lx: number, lz: number): number | null {
  const x = lx + center.x;
  const z = lz + center.z;
  // 경사 판정이 상판 바로 아래의 해저를 읽지 않도록 접안부 1m를 육지와 공유한다.
  if (onPier(x, z) || (x >= pier.deck.x0 - 1 && x < pier.deck.x0 && z >= pier.deck.z0 && z <= pier.deck.z1)) return pier.y;
  const s = headquarters.stairs;
  if (inside(x, z, s)) return plazaY + s.rise * ramp(s.z1, s.landingZ, z);
  const signal = signalDeck(x, z);
  if (signal !== null) return signal;
  const garden = gardenDeck(x, z);
  if (garden !== null) return plazaY + garden;
  const quay = coastAt(z);
  if (quay && x >= Math.max(quay.x0, center.x) && x <= quay.x1) return navalGroundHeight(x, z);
  return woodsDeckHeight(x, z);
}

/** 육지·석축·바다가 같은 단면을 쓴다. 구역 이음에서는 더 넓은 쪽이 끝까지 닫힌다. */
export function coastAt(z: number) {
  if (Math.abs(z) > base.coast.z1) return undefined;
  for (let i = 0; i < NAVAL_COAST.length; i++) {
    const q = NAVAL_COAST[i]!;
    if (z > q.z1) continue;
    const next = NAVAL_COAST[i + 1];
    return next && z === q.z1 && next.x1 > q.x1 ? next : q;
  }
}

function berthFloor(lx: number, lz: number, original: number): number {
  const floor = harborSeaFloor(lx, lz, original);
  if (lx < -45) return floor;
  const q = coastAt(lz);
  if (!q) return floor;
  const x = lx + center.x;
  // 배후 녹지와 석축의 높이 차이는 풀밭으로 잇는다. 접안면 뒤에서만 완만해진다.
  if (Math.abs(lz) >= 130 && x < q.x0) {
    const blend = ramp(q.x0 - 16, q.x0, x) * ramp(350, 330, Math.abs(lz));
    return floor + (navalGroundHeight(q.x0, lz) - floor) * blend * blend * (3 - 2 * blend);
  }
  // 안벽 아래까지 바닥을 내리고, 외항과 산이 만나는 마지막 24m는 원래 지형에 잇는다.
  const end = ramp(base.coast.z1, base.coast.z1 - 24, Math.abs(lz));
  const cut = ramp(q.x1 - 5, q.x1, x) * end;
  return floor + (Math.min(floor, WORLD_WATER_Y - 9.5) - floor) * cut;
}

/** 시각 물가용 거리. 안벽 밑으로 수면을 조금 넣어 파도와 타일 사이의 틈을 막는다. */
export function navalSeaDistance(lx: number, lz: number): number {
  const x = lx + center.x;
  // 수면 격자 생성 때만 계산한다. 직각으로 꺾이는 각 모서리에서도 포말 띠가 이어진다.
  let distance = Infinity;
  for (const q of NAVAL_COAST) {
    const dz = Math.max(q.z0 - lz, lz - q.z1, 0);
    const dx = Math.max(0, x - q.x1);
    distance = Math.min(distance, Math.hypot(dx, dz));
  }
  const q = coastAt(lz);
  return 1.2 + (q && x < q.x1 ? Math.max(-2, x - q.x1) : distance);
}

/** 외항을 포함해 부두가 점유하는 평면. 성벽 서쪽은 반원이고 서문 앞만 길과 이음새를 둔다. */
function hasLand(x: number, z: number): boolean {
  if (x <= center.x && (x - center.x) ** 2 + (z - center.z) ** 2 <= (radius + wallSetbackAt(x, z)) ** 2) return true;
  const q = coastAt(z);
  return !!q && x >= q.x0 && x <= q.x1;
}

/** 추적 카메라가 경사와 부두를 지형과 같은 경계로 판정한다. */
export function isNavalWalkway(x: number, z: number): boolean {
  return x >= base.gate.x && Math.abs(z) < base.coast.walkingLimit && (hasLand(x, z) || onPier(x, z));
}

function onApproach(x: number, z: number): boolean {
  return x >= gateApproach.startX && x <= base.gate.x &&
    z >= gateApproach.z0 - 2 && z <= gateApproach.z1 + 2;
}

function coverage(lx: number, lz: number): number {
  if (lx < gateApproach.startX - center.x || lx > 190 || Math.abs(lz) > base.coast.z1) return 0;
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
  if (Math.abs(z) >= 190) return 3.2 + 2.8 * ramp(288, 336, Math.abs(z));
  if (z <= quays.central.z0) {
    // 사령부 동관은 평탄하게 두고 신호탑 길은 북쪽 조선소와 남쪽 광장에서 올라간다.
    const north = ramp(-110, -121, z) * (1 - courtFlatness(x, z));
    const east = ramp(387, 397, x);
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

const grass = new Color(0x91bc5b);

/** 월드 좌표. 0은 포장, 1은 잔디다. */
export function lawn(x: number, z: number): number {
  if (x >= center.x || (x < 299 && z >= -35 && z <= -25)) return 0;
  if (z >= -6) {
    const edge = base.courtEdge;
    for (let i = 1; i < edge.length; i++) {
      const [x0, z0] = edge[i - 1]!, [x1, z1] = edge[i]!;
      if (z < z1) return x < x0 + (x1 - x0) * ramp(z0, z1, z) ? 1 : 0;
    }
    return 1;
  }
  if (z <= -110) return 1;
  if (x >= 299 && z >= -60) return 0;
  if (z >= -97 && z < -60 && x > 278) return 0;
  const edge = Math.max(0, Math.max(-60 - z, z + 6, 299 - x));
  return ramp(0, 4, edge) * Math.max(ramp(362, 332, x), ramp(-97, -110, z));
}

export const navalGround: RegionGround = {
  meshStep: 1,
  coverage,
  outer: {
    height: berthFloor,
    waterLevel: (lx) => lx < -90 ? null : WORLD_WATER_Y,
  },
  height(lx, lz, baseY) {
    const x = lx + center.x;
    const z = lz + center.z;
    if (!hasLand(x, z) && !onApproach(x, z)) return baseY;
    // 상판 아래의 저해상도 지형이 마감면과 겹치지 않게 한다.
    const q = coastAt(z);
    if (q && x >= Math.max(q.x0, center.x) + 1 && x <= q.x1) {
      return Math.min(baseY, navalGroundHeight(x, z) - 0.3);
    }
    return navalGroundHeight(x, z) - gardenDip(x, z);
  },
  deckHeight,
  waterLevel: (lx, lz) => gardenWater(lx + center.x, lz + center.z) ?? WORLD_WATER_Y,
  surface: (lx, lz) => lawn(lx + center.x, lz) > 0.5 ? "grass" : "stone",
  blocked(lx, lz) {
    const x = lx + center.x;
    if (onPier(x, lz)) {
      if (inside(x, lz, pier.lookout) && lz > pier.deck.z1 - 0.52) {
        return lz > pier.lookout.z1 - 0.45 || x < pier.lookout.x0 + 0.45 || x > pier.lookout.x1 - 0.45;
      }
      return x > pier.deck.x1 - 0.6 || lz < pier.deck.z0 + 0.52 || lz > pier.deck.z1 - 0.52;
    }
    if (Math.abs(lz) >= base.coast.walkingLimit || gardenBlocked(x, lz)) return true;
    const turn = base.eastWalk;
    if (x >= turn.x0 && lz <= turn.z1 && lz > turn.z1 - 0.6) return true;
    const q = coastAt(lz);
    if (!q || x < q.x1 - 0.6) return false;
    return lz < pier.deck.z0 + 0.52 || lz > pier.deck.z1 - 0.52;
  },
  meadow(lx, lz) {
    return lawn(lx + center.x, lz);
  },
  tint(lx, lz, _y, out) {
    const x = lx + center.x;
    // 연석 아래까지 잔디색을 채워 경계 격자에 모래색이 비치지 않게 한다.
    const yard = x >= 298 && x <= center.x && lz >= -7 && lz <= 26;
    out.setHex(0xc9c4af).lerp(grass, yard ? 1 : lawn(x, lz));
    return 1;
  },
};
