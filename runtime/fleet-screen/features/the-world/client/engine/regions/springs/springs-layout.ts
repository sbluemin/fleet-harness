import type { RegionCollider, RegionPath, RegionPoint } from "../region-contract.js";

export const POOLS = [
  { x: 4, z: 15, r: 12, level: 2 },
  { x: -10, z: -7, r: 9, level: 5 },
  { x: 2, z: -26, r: 9, level: 8 },
] as const;

/** 대나무 물길 끝이 동쪽 물가에서 안쪽으로 들어온 거리. 물줄기와 물결이 함께 쓴다. */
export const SPOUT_REACH = 2.52;

export const DECK = { x: 4, z: 23, width: 9, depth: 10, y: 2.21 };
/** 정자 물통은 탕과 수면만 공유한다. */
export const PAIL_WATER = { x: DECK.x - 3.2, z: DECK.z - 4.1, r: 0.345, level: DECK.y + 0.6075 };
export const POSTS = [-3.6, 3.6].flatMap(dx => [-3.4, 3.4].map(dz => ({
  x: DECK.x + dx, z: DECK.z + dz, r: 0.3,
})));

const junction = { x: 20, z: 32 };
const terrace = { x: 4, z: 32 };
export const PATHS: readonly RegionPath[] = [
  {
    width: 4.4, color: 0xf1bd78,
    points: [
      { x: 70, z: 70 }, { x: 47, z: 47 }, { x: 36, z: 39 }, junction, terrace,
      { x: DECK.x, z: DECK.z },
    ],
  },
  {
    width: 3.8, color: 0xf1bd78,
    points: [
      terrace, { x: -12, z: 27 }, { x: -22, z: 16 }, { x: -26, z: 2 },
      { x: -25, z: -14 }, { x: -16, z: -28 }, { x: -7, z: -38 },
      { x: 6, z: -41 }, { x: 17, z: -32 }, { x: 18, z: -16 },
      { x: 23, z: 2 }, { x: 24, z: 19 }, junction,
    ],
  },
];

export const LAMPS = [
  { x: 54, z: 61 }, { x: 48, z: 41 }, { x: 33, z: 43 }, { x: 17, z: 28 },
  { x: 10, z: 28 }, { x: -3, z: 26.6 }, { x: -10, z: 23 }, { x: -20, z: 11 },
  { x: -22, z: -4 }, { x: -21, z: -13 }, { x: -12, z: -27 }, { x: 1, z: -36.5 },
  { x: 13, z: -30 }, { x: 14, z: -16 }, { x: 19, z: 2 }, { x: 20, z: 18 },
];

export function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function distanceToRim(x: number, z: number): number {
  let d = Infinity;
  for (const p of POOLS) d = Math.min(d, Math.hypot(x - p.x, z - p.z) - p.r);
  return d;
}

export function waterLevel(x: number, z: number): number | null {
  for (const p of POOLS) {
    if ((x - p.x) ** 2 + (z - p.z) ** 2 < p.r ** 2) return p.level;
  }
  return null;
}

export function onDeck(x: number, z: number): boolean {
  return Math.abs(x - DECK.x) <= DECK.width / 2 && Math.abs(z - DECK.z) <= DECK.depth / 2;
}

// The banks meet the deck at grade. Only the submerged portion needs a second surface.
export function height(x: number, z: number): number {
  const rise = 3 * (smooth(9, -3, z) + smooth(-12, -24, z));
  const hills = Math.cos(x * 0.15) * Math.sin(z * 0.13) + 0.55 * Math.cos((x + z) * 0.22);
  const slope = 2.18 + rise + hills * 0.65 * smooth(23, 43, Math.hypot(x, z));
  // Blend overlapping banks by inverse distance so neither lip is displaced.
  let sum = slope;
  let weight = 1;
  for (const p of POOLS) {
    const d = Math.hypot(x - p.x, z - p.z) - p.r;
    if (d > 7) continue;
    if (d < 0) return p.level - 1.2 * smooth(0, -2.4, d);
    const bank = p.level + 0.18 * smooth(0, 0.8, d);
    const w = (1 - smooth(1, 7, d)) * 12 / Math.max(0.0001, d * d);
    sum += bank * w;
    weight += w;
  }
  return sum / weight;
}

export interface Mushroom extends RegionPoint {
  h: number;
  color: number;
  width: number;
}

const red = 0xff3038;
const violet = 0xa14eff;
const jade = 0x00e0bc;
const gold = 0xffac18;
const colors = [red, violet, jade, gold];

function mushroom(x: number, z: number, h: number, color: number, width = 0.42): Mushroom {
  return { x, z, h, color, width };
}

export const GIANTS = [
  mushroom(-32, 8, 32, red), mushroom(-39, -6, 20, violet),
  mushroom(-14, -21, 17, gold), mushroom(-25, -39, 28, jade),
  mushroom(-13, -49, 19, red), mushroom(7, -56, 36, red, 0.46),
  mushroom(24, -45, 23, gold), mushroom(32, -25, 29, violet),
  mushroom(12, -5, 16, red), mushroom(39, 5, 24, jade),
  mushroom(38, 25, 18, gold), mushroom(55, 38, 21, red),
  mushroom(26, 50, 22, violet), mushroom(-11, 45, 20, gold),
  mushroom(-41, 31, 24, jade),
];

export function nearTrail(x: number, z: number, pad: number): boolean {
  for (const { points, width } of PATHS) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!;
      const dx = b.x - a.x, dz = b.z - a.z;
      const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      if (Math.hypot(x - a.x - t * dx, z - a.z - t * dz) < width / 2 + pad) return true;
    }
  }
  return false;
}

export function random(i: number): number {
  const n = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function growColonies(): Mushroom[] {
  const result: Mushroom[] = [];
  for (let i = 0; i < 145; i++) {
    const a = i * 2.4;
    const d = 14 + 58 * random(i);
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    const h = i % 3 === 0 ? 4 + 7 * random(i + 80) : 1 + 1.4 * random(i + 311);
    if (distanceToRim(x, z) < 3 || nearTrail(x, z, 1 + h * 0.23)) continue;
    if (GIANTS.some(g => Math.hypot(x - g.x, z - g.z) < g.h * 0.15 + 1)) continue;
    if (LAMPS.some(l => Math.hypot(x - l.x, z - l.z) < 2)) continue;
    result.push(mushroom(x, z, h, colors[i % 4]!, 0.34 + random(i + 17) * 0.22));
    for (let j = 1; j <= 5; j++) {
      const angle = a + j * 2.4;
      const r = 0.55 + h * 0.14 + random(i * 5 + j);
      const sx = x + r * Math.cos(angle), sz = z + r * Math.sin(angle);
      if (distanceToRim(sx, sz) > 1.7 && !nearTrail(sx, sz, 0.5)) {
        result.push(mushroom(sx, sz, 0.4 + random(i * 9 + j) * 0.86, colors[(i + j % 2) % 4]!, 0.52));
      }
    }
  }
  return result;
}

export const COLONIES = growColonies();
export const STEMS = [...GIANTS, ...COLONIES.filter(m => m.h > 1.4)];

// Leave the landing and the open side of each bath clear.
export const ROCKS: RegionCollider[] = [];
export const FENCE: RegionCollider[] = [];
export const FENCE_SPANS = 8;
for (const p of POOLS) {
  const count = Math.round(p.r * 3.2);
  for (let i = 0; i < count; i++) {
    const a = (i * Math.PI * 2) / count;
    const radius = p.r + 0.14 + 0.24 * Math.cos(5 * a) + 0.19 * Math.sin(3 * a);
    const x = p.x + Math.cos(a) * radius, z = p.z + Math.sin(a) * radius;
    if (p === POOLS[0] && z > p.z && Math.abs(x - p.x) < 5.4) continue;
    ROCKS.push({ x, z, r: 0.95 + random(i + p.r) * 0.27 });
  }
  for (let i = 0; i <= FENCE_SPANS; i++) {
    const a = Math.PI * (1.12 + i * 0.052);
    FENCE.push({ x: p.x + Math.cos(a) * (p.r + 1.8), z: p.z + Math.sin(a) * (p.r + 1.8), r: 0.18 });
  }
}
