import type { RegionGround, RegionPoint } from "../region-contract.js";
import { REGION_PLACEMENTS } from "../region-layout.js";

/** u follows the diagonal toward the gate, v runs across the boardwalk. */
export const YAW = Math.PI / 4;
export const WATER = 0.36;
export const DECK = 1.06;
export const BANK = 53;
export const HALF_WIDTH = 3.05;
export const HALL = { u: -11, v: -2, half: 7 };
export const PIER = { u: 20, half: 3, end: 23 };
/** Dragon boat jetty on the open northern side. activities/wetland-dragonboat draws it. */
export const JETTY = { u: 9, half: 2.6, end: -8 };

export function local(u: number, v: number): RegionPoint {
  return { x: (u + v) * Math.SQRT1_2, z: (v - u) * Math.SQRT1_2 };
}

export function noise(i: number, salt: number): number {
  const n = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function smooth(t: number): number {
  const f = Math.min(1, Math.max(0, t));
  return f * f * (3 - 2 * f);
}

/** Flatten the two landings so the entire last plank meets dry ground at once. */
export function shoreRadius(angle: number): number {
  const wave = 5 * Math.sin(3 * angle + 1) + 4 * Math.cos(5 * angle) + 2 * Math.sin(8 * angle);
  const straight = BANK / Math.max(0.9, Math.abs(Math.cos(angle)));
  return straight + (BANK + wave - straight) * smooth((Math.abs(Math.sin(angle)) - 0.1) * 4);
}

export function shoreDistance(u: number, v: number): number {
  return Math.hypot(u, v) - shoreRadius(Math.atan2(v, u));
}

export function centerV(u: number): number {
  const landing = 10;
  return HALL.v * smooth((u + 42) / 24)
    + (landing - HALL.v) * smooth((u + 4) / 20)
    - landing * smooth((u - 24) / 20);
}

export function jettyRootV(u: number): number {
  return centerV(u) - HALF_WIDTH;
}

// The landing model's stone feet extend 2.71 m each way, 0.36 m beyond the post axes.
export const jettyGate = { v: jettyRootV(JETTY.u - JETTY.half) - 0.4, scale: 0.92 };
export const jettyPosts = [-2.35, 2.35].map((du) => ({ u: JETTY.u + du * jettyGate.scale, v: jettyGate.v }));

export function deckY(u: number): number {
  return WATER + 0.04 + (DECK - WATER - 0.04) * smooth((BANK - Math.abs(u)) / 5);
}

export function onDeck(u: number, v: number, pad = 0): boolean {
  if (Math.abs(u) >= BANK + pad) return false;
  // The apron beyond the pavilion railing is not a second path.
  const du = Math.abs(u - HALL.u);
  const dv = Math.abs(v - HALL.v);
  if (pad > 0 && Math.max(du, dv) <= HALL.half + pad) return true;
  const inside = 5.9 * Math.cos(Math.PI / 8);
  if (Math.max(du, dv, (du + dv) * Math.SQRT1_2) <= inside) return true;
  if (Math.abs(u - PIER.u) <= PIER.half + pad && v >= centerV(PIER.u) - pad && v <= PIER.end + pad) return true;
  if (Math.abs(u - JETTY.u) <= JETTY.half + pad && v <= jettyRootV(u) + pad && v >= JETTY.end - pad) return true;
  return Math.abs(v - centerV(u)) <= HALF_WIDTH + pad;
}

export const marshGround: RegionGround = {
  height(x, z) {
    const u = (x - z) * Math.SQRT1_2;
    const v = (x + z) * Math.SQRT1_2;
    const d = shoreDistance(u, v);
    const hill = 1.2 + Math.sin(x * 0.12) * Math.cos(z * 0.11);
    return WATER + Math.min(0.95, Math.max(-2, d * 0.14)) + hill * smooth(d / 20);
  },
  waterLevel: (x, z) => x * x + z * z < 66 * 66 ? WATER : null,
  deckHeight(x, z) {
    const u = (x - z) * Math.SQRT1_2;
    return onDeck(u, (x + z) * Math.SQRT1_2) ? deckY(u) : null;
  },
  meadow: (x, z) => smooth((Math.hypot(x, z) - 58) / 14) * 0.84,
  tint(x, z, y, out) {
    if (y < WATER + 0.46) {
      // Wet sand continues under the translucent fringe without a hard turquoise step.
      const dry = smooth((y - WATER + 0.19) / 0.52);
      const wet = smooth((y - WATER + 0.8) / 0.56);
      out.setRGB(0.008 + 0.24 * wet + 0.44 * dry, 0.27 + 0.24 * dry, 0.31 - 0.13 * wet + 0.007 * dry);
    } else {
      const wave = Math.sin(0.11 * x + 0.07 * z + Math.cos(0.08 * z) * 1.4) * 0.65
        + Math.cos(0.17 * x - 0.13 * z) * 0.35;
      const t = smooth(wave * 0.5 + 0.5);
      out.setRGB(0.065 + 0.158 * t, 0.462 + 0.210 * t, 0.109 - 0.016 * t);
    }
    return y < WATER + 0.46 ? 0.92 : 0.58;
  },
};

export const trail = [
  REGION_PLACEMENTS.wetland.gate, local(80, -4), local(65, 0), local(BANK, 0),
  ...[44, 39, 34, 29, 24, 20, 16, 12, 8, 4, 0, -4, -11, -18, -24, -30, -36, -42, -53, -64]
    .map((u) => local(u, centerV(u))),
];

export const lamps = [48, 36, 24, 15, 3, -21, -36, -48].map((u, i) => ({
  u, v: centerV(u) + (i % 2 ? 1 : -1) * (HALF_WIDTH - 0.16),
}));
lamps.push({ u: PIER.u - 2.8, v: PIER.end - 0.3 }, { u: HALL.u, v: HALL.v + 6.7 });

export const columns = Array.from({ length: 8 }, (_, i) => {
  const angle = (i + 0.5) * Math.PI / 4;
  return { u: HALL.u + 5.9 * Math.cos(angle), v: HALL.v + 5.9 * Math.sin(angle), angle };
});

// Small colliders follow the solid handrails, leaving both doorways open.
export const rails = columns.flatMap(({ u, v }, i) => {
  if (i === 3 || i === 7) return [];
  const next = columns[(i + 1) % columns.length]!;
  return Array.from({ length: 3 }, (_, j) => {
    const t = (j + 1) / 4;
    return { ...local(u + (next.u - u) * t, v + (next.v - v) * t), r: 0.21 };
  });
});

export const waterWillows: [number, number, number][] = [
  [29, -12, 0.93], [-4, 15, 1.14], [-27, -18, 0.83],
];

const trees: [number, number, number][] = [
  [55, -12, 1.12], [60, 13, 0.96], [70, 16, 1.23], [74, -17, 0.84],
  ...waterWillows,
  ...Array.from({ length: 19 }, (_, i): [number, number, number] => {
    const a = (i + 0.8 + noise(i, 1) * 0.46) * Math.PI / 10.5;
    const r = shoreRadius(a) + noise(i, 2) * 10 - 2;
    const v = r * Math.sin(a);
    return [r * Math.cos(a), Math.sign(v) * Math.max(8, Math.abs(v)), 0.78 + noise(i, 3) * 0.56];
  }),
];
export const willows = trees.map(([u, v, scale], i) => ({
  u, v, scale, yaw: noise(i, 4) * Math.PI * 2, ...local(u, v),
}));
