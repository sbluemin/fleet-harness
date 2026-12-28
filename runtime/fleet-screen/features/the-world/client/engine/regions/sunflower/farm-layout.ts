import type { Color } from "three";
import type { RegionCollider, RegionGround, RegionOccluder, RegionPath, RegionPoint } from "../region-contract.js";

// From the loop road the farm faces northwest. u runs across the rows to the
// right and v runs downhill towards the gate. Only the contract uses x and z.
export const FACING = -Math.PI * 0.75;

export function point(u: number, v: number): RegionPoint {
  return { x: -(u + v) * Math.SQRT1_2, z: (u - v) * Math.SQRT1_2 };
}

export const MILL = { u: -14, v: -12 };
export const BARN = { u: 21, v: 3 };
export const SILO = { u: 32, v: -3 };
// The balloon ground: a mown circle with the launch deck and the landing target.
export const BALLOON_FIELD = { u: 21, v: 58.5, r: 10.4 };
export const BALLOON_PAD = { u: 26, v: 59.2 };
export const BALLOON_TARGET = { u: 16.4, v: 57.6, r: 4.6 };
const fork = point(3, 15.5);
const millDoor = point(MILL.u, MILL.v + 10.5);
const barnDoor = point(BARN.u, BARN.v + 12.5);
const lookout = point(-8, -44);

export const paths: RegionPath[] = [{
  width: 3.2,
  color: 0xedb668,
  points: [
    { x: -70, z: -70 }, point(-3, 82), point(-7, 67), point(-7, 58),
    point(-4, 47), point(2, 33), point(4, 23), fork,
    point(-2, 9), point(-9, 5), millDoor,
    point(-26, -5), point(-32, -13), point(-33, -24), point(-27, -35),
    point(-18, -42), lookout, point(8, -42), point(25, -36), point(39, -26),
    point(45, -15), point(46, -4), point(42, 7), point(33, 13), barnDoor, fork,
  ],
}, {
  width: 2.6,
  color: 0xedb668,
  points: [point(-5.6, 52.5), point(3, 53.6), point(9.5, 56)],
}];

export const landmarks = [
  { ...point(-4, 47), id: "sunflower-fields" },
  { ...millDoor, id: "sunflower-windmill" },
  { ...barnDoor, id: "sunflower-barn" },
  { ...lookout, id: "sunflower-lookout" },
];

export const posts = [
  [-12, 67], [-2, 67], [-10, 48], [8, 34], [-1, 22],
  [-5, 13], [-20, -8.5], [-38, -19], [-22, -45], [8, -47],
  [36, -34], [51, -5], [38, 16], [29.5, 8.5], [13, 20.5],
] as const;

export const fences = [
  [-32, -14, 67], [0, 15, 67], [-39, -12, 46], [11, 38, 36],
  [-34, -16, 12], [5, 17, 8], [10, 37, -14], [-17, 1, -49],
  [-63, -39, -2], [37, 55, 22], [-14, 13, -65],
] as const;

export const bales = [
  [-18, 63], [8, 63], [-16, 41], [15, 32], [9, 2],
  [34, 5], [31, -11], [-24, -19], [-11, -53], [42, 26],
] as const;
export const CART = { u: 18, v: 22 };

export const colliders: RegionCollider[] = [
  { ...point(MILL.u, MILL.v), r: 5.7 },
  { ...point(SILO.u, SILO.v), r: 3.45 },
  { ...point(CART.u, CART.v), r: 1.75 },
  { ...point(BALLOON_PAD.u, BALLOON_PAD.v), r: 2.8 },
  // The sign, then the trunk and barrels beside the deck.
  { ...point(BALLOON_PAD.u - 2.6, BALLOON_PAD.v + 2.6), r: 0.5 },
  { ...point(BALLOON_PAD.u - 0.6, BALLOON_PAD.v + 3.6), r: 0.9 },
  { ...point(BALLOON_PAD.u + 1, BALLOON_PAD.v + 3.6), r: 0.9 },
  ...posts.map(([u, v]) => ({ ...point(u, v), r: 0.23 })),
  ...bales.map(([u, v]) => ({ ...point(u, v), r: 1.8 })),
];

export const occluders: RegionOccluder[] = [
  { ...point(MILL.u, MILL.v), radius: 5.8, height: 24, kind: "building" },
  { ...point(SILO.u, SILO.v), radius: 3.55, height: 15, kind: "building" },
  { ...point(BARN.u, BARN.v), radius: 8.6, height: 11, kind: "building" },
  ...bales.map(([u, v]) => ({ ...point(u, v), radius: 1.72, height: 3.2, kind: "prop" as const })),
];

function smooth(min: number, max: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return t * t * (3 - 2 * t);
}

function height(u: number, v: number): number {
  const mill = Math.hypot(u - MILL.u, v - MILL.v);
  const yard = Math.hypot(u - 24, v - 1);
  const roll = Math.sin(u * 0.093 + v * 0.05) + Math.cos(v * 0.14);
  const hills = 2.65 + roll * 0.85 + 2.4 * (1 - smooth(6, 34, Math.hypot(u + 38, v - 41)));
  // Let the hill descend sooner on its east side to give the barn a level pad.
  const meadow = hills + (11.4 - hills) * (1 - smooth(10, 47, mill));
  const terrace = 11.4 - 6.4 * smooth(9, 27, mill);
  const land = terrace + (meadow - terrace) * smooth(16, 37, yard);
  // Level the balloon ground so the deck and the target sit flat.
  return land + (2.2 - land) * (1 - smooth(9.4, 14, Math.hypot(u - BALLOON_FIELD.u, v - BALLOON_FIELD.v)));
}

function laneDistance(u: number, v: number): number {
  const { x, z } = point(u, v);
  let d2 = Infinity;
  for (const { points: road } of paths) {
    for (let i = 1; i < road.length; i++) {
      const a = road[i - 1]!;
      const b = road[i]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      d2 = Math.min(d2, (x - a.x - t * dx) ** 2 + (z - a.z - t * dz) ** 2);
    }
  }
  return Math.sqrt(d2);
}

// The rows follow a gentle bow, leaving a grass strip every few rows.
export const ROW_GAP = 1.96;

export function bend(u: number): number {
  return Math.sin(u * 0.065) * 2.4 + Math.sin(u * 0.14) * 0.7;
}

export function inField(u: number, v: number, pad: number): boolean {
  return Math.hypot(u, v) < 78 - pad
    && Math.hypot(u - MILL.u, v - MILL.v) > 10 + pad
    && (u < 4 - pad || u > 37 + pad || v > 12 + pad || v < -14 - pad)
    && Math.hypot(u - CART.u, v - CART.v) > 3 + pad
    && Math.hypot(u - BALLOON_FIELD.u, v - BALLOON_FIELD.v) > BALLOON_FIELD.r + pad
    && laneDistance(u, v) > 4 + pad;
}

/** Warm earth between the leaves, with weeds in patches. */
export function soil(u: number, v: number, out: Color): Color {
  const weeds = 0.5 + 0.5 * Math.sin(u * 0.41 + Math.sin(v * 0.33) * 2);
  return out.setRGB(0.2 - 0.05 * weeds, 0.125 + 0.13 * weeds, 0.036);
}

export const ground: RegionGround = {
  height(x, z) {
    return height((z - x) * Math.SQRT1_2, -(x + z) * Math.SQRT1_2);
  },
  blocked(x, z) {
    const u = (z - x) * Math.SQRT1_2;
    const v = -(x + z) * Math.SQRT1_2;
    if (Math.abs(u - BARN.u) < 7.5 && Math.abs(v - BARN.v) < 7.5) return true;
    return fences.some(([a, b, row]) => u > a - 0.35 && u < b + 0.35 && Math.abs(v - row) < 0.44);
  },
  meadow(x, z) {
    const u = (z - x) * Math.SQRT1_2;
    const v = -(x + z) * Math.SQRT1_2;
    return Math.hypot(u - BALLOON_TARGET.u, v - BALLOON_TARGET.v) < BALLOON_TARGET.r + 0.5
      || Math.hypot(u - BALLOON_PAD.u, v - BALLOON_PAD.v) < 4.6 ? 0 : 0.65;
  },
  tint(x, z, _y, out) {
    const u = (z - x) * Math.SQRT1_2;
    const v = -(x + z) * Math.SQRT1_2;
    if (u > 3 && u < 38 && v < 13 && v > -14) out.setHex(0xe4b365);
    else if (!inField(u, v, 0)) {
      const sun = 0.5 + 0.5 * Math.sin(x * 0.11 + Math.cos(z * 0.09) * 1.5);
      const shade = 0.5 + 0.5 * Math.cos((x - z) * 0.08 + Math.sin(z * 0.05) * 1.2);
      const t = sun * 0.68 + (1 - shade) * 0.32;
      out.setRGB(0.068 + 0.172 * t, 0.440 + 0.275 * t, 0.080 + 0.018 * t);
    } else soil(u, v, out);
    // Contact shade at the foot of the buildings also works without shadow maps.
    const edge = Math.min(
      Math.hypot(u - MILL.u, v - MILL.v) - 5.7,
      Math.hypot(u - SILO.u, v - SILO.v) - 3.4,
      Math.max(Math.abs(u - BARN.u), Math.abs(v - BARN.v)) - 7,
    );
    out.multiplyScalar(0.49 + smooth(0, 3.5, edge) * 0.51);
    return 0.88;
  },
};
