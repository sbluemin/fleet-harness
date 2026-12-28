import { BANDSTAND, BEDS, GARDEN_BRIDGE as bridge, PARTERRE, POND, SEAT_ROWS, pondDistance } from "./garden-layout.js";

const smooth = (t: number) => {
  const v = Math.max(0, Math.min(1, t));
  return v * v * (3 - 2 * v);
};

/** 연못 바닥으로 내려가는 깊이. 물가 1m 밖부터 완만하게 꺼진다. */
export function gardenDip(x: number, z: number): number {
  const d = pondDistance(x, z);
  return d > 1 ? 0 : 1.5 * smooth((1 - d) / 4.2);
}

/** 무대 정면을 +forward, 객석에서 볼 때의 좌우를 side로 둔 좌표. */
function fromStage(x: number, z: number) {
  const dx = x - BANDSTAND.x;
  const dz = z - BANDSTAND.z;
  const c = Math.cos(BANDSTAND.facing);
  const s = Math.sin(BANDSTAND.facing);
  return { r: Math.hypot(dx, dz), forward: dx * c + dz * s, side: Math.abs(dz * c - dx * s) };
}

const stairFoot = BANDSTAND.radius + 2.4;

/** 홍예다리와 음악당 무대의 높이. 마당 바닥 기준이며 둘 다 아니면 `null`이다. */
export function gardenDeck(x: number, z: number): number | null {
  if (Math.abs(x - bridge.x) <= bridge.width / 2) {
    const t = Math.abs(z - bridge.z) / bridge.half;
    if (t <= 1) return bridge.rise * Math.cos(t * Math.PI / 2) ** 2;
  }
  if (Math.abs(x - BANDSTAND.x) > 8.2 || Math.abs(z - BANDSTAND.z) > 8.2) return null;
  const { r, forward, side } = fromStage(x, z);
  if (r <= BANDSTAND.radius + 0.1) return BANDSTAND.floor;
  if (forward < BANDSTAND.radius - 0.4 || side > 1.6 || forward > stairFoot) return null;
  return BANDSTAND.floor * Math.min(1, (stairFoot - forward) / (stairFoot - BANDSTAND.radius));
}

export function gardenWater(x: number, z: number): number | null {
  return pondDistance(x, z) < 1 ? POND.level : null;
}

/** 다리 난간, 무대 둘레, 객석, 꽃밭을 막는다. 물은 지면 높이와 수위로 따로 막힌다. */
export function gardenBlocked(x: number, z: number): boolean {
  const across = Math.abs(x - bridge.x);
  if (across > bridge.walk && across < bridge.width / 2 + 0.3 && Math.abs(z - bridge.z) < bridge.half - 0.6) return true;
  const px = Math.abs(x - PARTERRE.x);
  const pz = Math.abs(z - PARTERRE.z);
  if (px < PARTERRE.radius && pz < PARTERRE.radius) {
    const r = Math.hypot(px, pz);
    return r > BEDS.inner && r < BEDS.outer && px > BEDS.gap && pz > BEDS.gap;
  }
  if (Math.abs(x - BANDSTAND.x) > 15 || Math.abs(z - BANDSTAND.z) > 15) return false;
  const { r, forward, side } = fromStage(x, z);
  if (r > BANDSTAND.radius - 0.75 && r < BANDSTAND.radius + 0.6) return forward < 0 || side > 1.2;
  if (forward > BANDSTAND.radius && forward < stairFoot + 0.3 && side > 1.35 && side < 2.3) return true;
  const turn = Math.acos(Math.max(-1, Math.min(1, forward / r)));
  return turn > SEAT_ROWS.from && turn < SEAT_ROWS.to && SEAT_ROWS.radii.some(row => Math.abs(r - row) < 0.5);
}
