import { NAVAL_BASE_LAYOUT } from "./layout.js";

const { x, z, width, depth, door, height, anchor, stairs } = NAVAL_BASE_LAYOUT.headquarters;
const half = width / 2;
const sides = [-1, 1] as const;

/** World-space metres. Keep the stair deck open between the two parapets. */
export const headquartersBounds = {
  footprints: [
    { x0: x - half, x1: x + half, z0: z - depth / 2, z1: door.z },
    ...sides.flatMap(side => {
      const wing = x + side * (half + 8);
      const rail = x + side * ((stairs.x1 - stairs.x0) / 2 - 0.5);
      return [
        { x0: wing - 8, x1: wing + 8, z0: z - 12, z1: z + 16 },
        { x0: rail - 0.5, x1: rail + 0.5, z0: stairs.z0, z1: stairs.z1 },
      ];
    }),
  ],
  colliders: [{ x: anchor.x, z: anchor.z, r: anchor.radius }],
  occluders: [
    { x, z, radius: 10, height, kind: "building" },
    ...[-30, -15, 0, 15, 30].flatMap(dx =>
      sides.map(side => ({ x: x + dx, z: z + side * 9, radius: 9, height: 31, kind: "building" as const }))),
    ...sides.flatMap(side => [-4, 8].map(dz => ({
      x: x + side * (half + 8), z: z + dz, radius: 8, height: 30, kind: "building" as const,
    }))),
    { ...anchor, height: 9, kind: "prop" },
  ],
} as const;
