/** 활공 중 부딪히는 것들. three 없이 계산한다. 좌표는 협곡 지역 기준. */
import { ARCH, BUTTES, FALLS_PILLAR, ISLANDS, MOUTH_PILLARS } from "../../engine/regions/canyon/canyon-layout.js";
import { BRIDGE_DECK_HALF, BRIDGE_END_Z, GORGE_WATER_Y, PLATEAU_Y, bridgeDeckY, canyonHeight, canyonWaterLevel } from "../../engine/regions/canyon/canyon-shape.js";
import { NEEDLES, NEEDLE_R, NEEDLE_TOP, PERCH, TOWER } from "./glide-courses.js";

const MEADOW_Y = 0.56;
/** 암봉 모델(`KitMerge.butte`)의 높이 십분위마다 가장 튀어나온 폭. 밑자락이 넓고 위로 갈수록 좁다. */
const BUTTE_PROFILE = [1.21, 1.18, 1, 0.97, 0.95, 0.94, 0.86, 0.87, 0.79, 0.75];
const ROCKS = [...BUTTES, ...ISLANDS, ...MOUTH_PILLARS, { ...FALLS_PILLAR, r: FALLS_PILLAR.r * 1.3 }].map((b) => {
  let foot = Infinity;
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    foot = Math.min(foot, canyonHeight(b.x + Math.cos(a) * b.r, b.z + Math.sin(a) * b.r, MEADOW_Y));
  }
  return { x: b.x, z: b.z, top: b.top, foot, width: b.r * 0.95 * (1 - (b.taper * Math.max(0, foot) * 0.75) / b.top) };
});
/** 날개 끝과 몸이 차지하는 반폭. */
const BODY = 0.7;
/** 발에서 돛 꼭대기까지. */
const SAIL = 2;
/** 벽 모델은 밑으로 갈수록 땅 높이보다 3m 가까이 앞으로 나온다(`addCliff`의 `lean`). */
const WALL_REACH = 3.2;

/** 돌문의 가운데 줄. 바위 모양(`addArch`)과 같은 식이다. */
const ARCH_LINE = Array.from({ length: 25 }, (_, i) => {
  const a = (i / 24) * Math.PI;
  const crown = Math.sin(a);
  const span = Math.hypot(ARCH.bx - ARCH.ax, ARCH.bz - ARCH.az);
  const h = -Math.cos(a) * span / 2;
  return {
    x: (ARCH.ax + ARCH.bx) / 2 + ((ARCH.bx - ARCH.ax) / span) * h,
    y: PLATEAU_Y - 1.2 + crown ** 0.72 * ARCH.height,
    z: (ARCH.az + ARCH.bz) / 2 + ((ARCH.bz - ARCH.az) / span) * h,
    r: ARCH.foot + (ARCH.crown - ARCH.foot) * crown ** 0.8,
  };
});

/** 내려설 수 있는 면의 높이. 물 위에서는 수면이다. */
export function glideFloor(x: number, z: number): number {
  if (Math.hypot(x - PERCH.x, z - PERCH.z) < PERCH.r) return PERCH.y;
  const ground = canyonHeight(x, z, MEADOW_Y);
  return Math.max(ground, canyonWaterLevel(x, z) ?? GORGE_WATER_Y - 9);
}

/** 바로 곁에 솟은 벼랑이 있는지. 바위 면이 튀어나온 만큼 벽보다 먼저 닿는다. */
export function glideWall(x: number, y: number, z: number, reach = WALL_REACH, rise = 1.6): boolean {
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    if (glideFloor(x + Math.cos(a) * reach, z + Math.sin(a) * reach) > y + rise) return true;
  }
  return false;
}

export function glideOverWater(x: number, z: number): boolean {
  const level = canyonWaterLevel(x, z);
  return level !== null && canyonHeight(x, z, MEADOW_Y) < level;
}

/** 바위·다리·돌문에 닿았는지. `pad`만큼 넉넉히 본다. */
export function glideBlocked(x: number, y: number, z: number, pad = BODY, sail = SAIL): boolean {
  for (const b of ROCKS) {
    if (y > b.top + 0.3) continue;
    const level = Math.floor(((y - b.foot) / (b.top - b.foot)) * BUTTE_PROFILE.length);
    const r = b.width * BUTTE_PROFILE[Math.max(0, Math.min(BUTTE_PROFILE.length - 1, level))]! + pad;
    if ((x - b.x) ** 2 + (z - b.z) ** 2 < r * r) return true;
  }
  if (y < NEEDLE_TOP) {
    for (const n of NEEDLES) if ((x - n.x) ** 2 + (z - n.z) ** 2 < (NEEDLE_R * 0.9 + pad) ** 2) return true;
  }
  if (y < TOWER.y + TOWER.deck + 3 && (x - TOWER.x) ** 2 + (z - TOWER.z) ** 2 < (2.8 + pad) ** 2) return true;
  if (Math.abs(x) < BRIDGE_DECK_HALF + pad && Math.abs(z) < BRIDGE_END_Z) {
    const deck = bridgeDeckY(z);
    if (y < deck + 1.1 && y + sail > deck - 0.2) return true;
  }
  if (Math.abs(x - 28) < 18 && Math.abs(z - 61) < 14) {
    for (const p of ARCH_LINE) {
      if ((x - p.x) ** 2 + (y + sail / 2 - p.y) ** 2 + (z - p.z) ** 2 < (p.r + pad + sail / 3) ** 2) return true;
    }
  }
  return false;
}
