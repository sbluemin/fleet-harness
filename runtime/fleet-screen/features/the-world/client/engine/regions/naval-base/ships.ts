import { NAVAL_BASE_LAYOUT as layout } from "./layout.js";
import type { NavalBaseStructure } from "./structures.js";

type Berth = { x: number; z: number; rotationY?: number };

// A chain along the keel follows the south carrier's yaw without closing the water beside it.
function hull(berths: readonly Berth[], size: { length: number; width: number }, height: number) {
  const r = size.width / 2;
  const travel = size.length - size.width;
  const steps = Math.ceil(travel / r);
  return berths.flatMap(({ x, z, rotationY = 0 }) =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const offset = travel * (i / steps - 0.5);
      return { x: x + offset * Math.cos(rotationY), z: z - offset * Math.sin(rotationY), r, height };
    }));
}

const hulls = [
  ...hull(layout.carriers, layout.carrier, layout.carrier.deckHeight),
  ...hull(layout.destroyers, layout.destroyer, 6),
  ...hull(layout.submarines, layout.submarine, 2),
];

const island = layout.carrier.island;
const islands = layout.carriers.map(({ x, z, rotationY }) => {
  const dx = (island.x0 + island.x1) / 2;
  const dz = (island.z0 + island.z1) / 2;
  return {
    x: x + dx * Math.cos(rotationY) + dz * Math.sin(rotationY),
    z: z + dz * Math.cos(rotationY) - dx * Math.sin(rotationY),
    rotationY,
  };
});

export const ships: NavalBaseStructure = {
  colliders: hulls,
  occluders: [
    ...hulls.map(({ x, z, r, height }) => ({ x, z, radius: r, height })),
    ...hull(islands, { length: island.x1 - island.x0, width: island.z1 - island.z0 }, layout.carrier.height)
      .map(({ x, z, r, height }) => ({ x, z, radius: r, height, minY: layout.carrier.deckHeight })),
  ],
  build(ctx, _buckets, parent) {
    let disposed = false;
    let release: (() => void) | undefined;
    void import("./fleet/mount.js").then(async ({ mountFleet }) => {
      if (disposed) return;
      const close = await mountFleet(ctx, parent, () => disposed);
      if (disposed) close?.();
      else release = close;
    }).catch((error: unknown) => console.warn("[the-world] Failed to load ships", error));
    return () => {
      disposed = true;
      release?.();
    };
  },
};
