import { NAVAL_BASE_LAYOUT as layout } from "../layout.js";
import type { NavalBaseStructure } from "../structures.js";

const { signalTower: tower, slipway: ramp, shipyard: yard, supplyPort: depot } = layout;
export const works = { x: yard.x - 39, z: yard.z - 2.5 };
export const watch = { x: yard.x + 1, z: yard.z - 56 };
const tanks = [
  { x: depot.x - 1, z: depot.z - 21, r: 6.05 },
  { x: depot.x + 3.24, z: depot.z - 8.27, r: 7.04 },
  { x: depot.x + 1, z: depot.z + 6.1, r: 5.36 },
];
const handrails = [ramp.x0 + 0.2, ramp.x1 - 0.2].flatMap(x =>
  ([[ramp.z0, ramp.lowZ0], [ramp.lowZ1, ramp.z1]] as const).map(([z0, z1]) => ({
    x0: x - 0.12, x1: x + 0.12, z0, z1,
  })));
const { signalStairs: steps, signalTerrace: terrace } = layout;
/** 별채 앞뒤로 열린 단의 난간. 요새 모델과 같은 자리에 둔다. */
const terraceRails = [
  [steps.x0, terrace.houseZ, steps.x0, terrace.z1 - 0.14],
  [steps.x1, terrace.z1 - 0.14, terrace.x1 - 0.12, terrace.z1 - 0.14],
  [terrace.x1 - 0.12, terrace.z0, terrace.x1 - 0.12, terrace.z1 - 0.14],
] as const;
const signalRails = [
  ...[steps.x0, steps.x1].map(x => [x, steps.z0, x, steps.z1] as const),
  ...terraceRails,
];
// 윗마당과 경사의 화단·벤치. 요새 모델(signal.glb)과 같은 자리이며 길과 정문 앞은 비운다.
const slopeRibs = [4.9, 12.9, 20.9, 28.9].map(x => tower.x + x);
const signalGarden = [
  ...[[-10.4, -3.9], [-10.4, 4.9], [-19.6, -3.9], [-19.6, 6.2]].map(([x, z]) => footing(x!, z!, 0.55, 0.55)),
  footing(-14.6, 6.45, 1.15, 0.35), footing(-14.6, -5.05, 1.15, 0.35),
  ...[steps.x0 - 0.17, steps.x1 + 0.17].map(x => footing(x - tower.x, 27.2, 0.33, 0.33)),
  // 별채 단 옆 2m를 열어 마당과 경사가 계속 이어진다.
  footing(12.9, 7.75, 15.65, 0.23),
  ...slopeRibs.slice(1).flatMap((x, i) => [11.2, 15.4, 19.2].map(z => ({
    x0: slopeRibs[i]! + 0.5, x1: x - 0.5, z0: tower.z + z - 1.3, z1: tower.z + z + 0.2,
  }))),
];
const gardenWall = [-1, 1].flatMap(side => Array.from({ length: 21 }, (_, i) => {
  const angle = Math.PI + side * (0.395 + i * 0.105);
  return { x: tower.x + 8.5 * Math.cos(angle), z: tower.z - 8.5 * Math.sin(angle), r: 0.55 };
}));

function footing(dx: number, dz: number, halfX: number, halfZ: number) {
  const x = tower.x + dx, z = tower.z + dz;
  return { x0: x - halfX, x1: x + halfX, z0: z - halfZ, z1: z + halfZ };
}

const signalHouses = [
  { x0: tower.x - 22.68, x1: tower.x - 11.14, z0: tower.z - 17, z1: tower.z - 6 },
  { x0: tower.x - 20, x1: tower.x - 9, z0: tower.z + 8, z1: tower.z + 16 },
];
const legs = [-6, 6].flatMap(dx => [-4.5, 4.5].map(dz => ({ x: yard.x + dx, z: yard.z + dz })));

// 팔레트 중심, 가로·세로 적재 수. 보행 가능한 안벽만 막는다.
type Lot = readonly [number, number, number, number];
function freight(origin: { x: number; z: number }, lots: Lot[]) {
  return lots.map(([dx, dz, columns, rows]) => {
    const x = origin.x + dx;
    const z = origin.z + dz;
    return { x0: x - 1.27 * columns, x1: x + 1.27 * columns, z0: z - 1.085 * rows, z1: z + 1.085 * rows };
  });
}

const cargo = [
  ...freight(yard, [
    [-11, 21, 3, 2], [-28, 26, 4, 2], [-44, 29, 5, 2], [-17, -23, 4, 2],
    [-2, -25, 3, 2], [20, -46, 2, 3], [7, -70, 4, 2],
  ]),
  ...freight(depot, [
    [-29, -30, 2, 2], [-1, -44, 4, 2], [-36, -17, 3, 4], [-3, -68, 3, 2],
    [16, 18, 4, 2], [17, 37, 3, 3], [-26, 41, 3, 2],
  ]),
  ...freight(ramp, [[28, 48, 3, 2], [5, 60, 3, 2], [-13, 54, 2, 2], [22, 63, 2, 2]]),
];
const stores = [
  { x0: yard.x - 19.3, x1: yard.x - 0.4, z0: yard.z - 58.4, z1: yard.z - 40.6 },
  { x0: ramp.x + 5.7, x1: ramp.x + 20.3, z0: ramp.z + 43.7, z1: ramp.z + 56.3 },
  { x0: ramp.x + 19.1, x1: ramp.x + 33.1, z0: ramp.z + 37.2, z1: ramp.z + 44.8 },
  { x0: depot.x - 30.2, x1: depot.x - 21.5, z0: depot.z + 16.8, z1: depot.z + 34.3 },
];
function yardBox(dx: number, dz: number, width: number, depth: number) {
  const x = yard.x + dx;
  const z = yard.z + dz;
  return { x0: x - width / 2, x1: x + width / 2, z0: z - depth / 2, z1: z + depth / 2 };
}

export const portFacilities: NavalBaseStructure = {
  colliders: [{ x: tower.x, z: tower.z, r: 7.15 }, { ...watch, r: 7 }, ...gardenWall, ...tanks,
    { x: yard.x + 27, z: yard.z - 72, r: 2.91 },
    { x: depot.x + 1, z: depot.z - 32, r: 2.91 },
  ],
  footprints: [
    ...signalHouses, ...signalGarden, ...handrails, ...cargo, ...stores,
    { x0: layout.submarinePier.x - 9.8, x1: layout.submarinePier.x - 9.4,
      z0: layout.submarinePier.z - 1.83, z1: layout.submarinePier.z + 1.83 },
    { x0: watch.x + 7, x1: watch.x + 11, z0: watch.z - 14.3, z1: watch.z - 11.2 },
    { x0: depot.x - 45, x1: depot.x - 34.1, z0: depot.z - 34.3, z1: depot.z - 31.2 },
    { x0: depot.x - 6, x1: depot.x - 2.1, z0: depot.z - 34.3, z1: depot.z - 31.2 },
    ...signalRails.map(([x0, z0, x1, z1]) => ({ x0, x1, z0, z1 })),
    { x0: tower.x + 8.2, x1: tower.x + 12.1, z0: tower.z - 4.4, z1: tower.z - 1.3 },
    { x0: works.x - 15.2, x1: works.x + 16, z0: works.z - 14.7, z1: works.z + 14.7 },
    { x0: works.x - 9.4, x1: works.x + 8.2, z0: works.z - 17.82, z1: works.z - 14.7 },
    { x0: works.x + 5, x1: works.x + 8.93, z0: works.z + 26.77, z1: works.z + 29.77 },
    { x0: works.x + 10, x1: works.x + 13.8, z0: works.z + 34.74, z1: works.z + 37.73 },
    { x0: depot.x - 63.2, x1: depot.x - 29.8, z0: depot.z - 56.2, z1: depot.z - 36.8 },
    { x0: depot.x - 27.1, x1: depot.x - 23.1, z0: depot.z - 52.3, z1: depot.z - 41.25 },
    { x0: depot.x - 7.4, x1: depot.x - 6.54, z0: depot.z - 25, z1: depot.z + 10 },
    ...[-12.76, 12.76].map(dz => ({
      x0: ramp.x - 10.65, x1: ramp.x - 8.75, z0: ramp.z + dz - 1.87, z1: ramp.z + dz + 1.87,
    })),
    ...legs.map(({ x, z }) => ({ x0: x - 1.05, x1: x + 1.05, z0: z - 1.85, z1: z + 1.85 })),
    yardBox(2.55, 4.45, 3.65, 1.77), yardBox(3.04, 7.03, 2.66, 3.65),
    yardBox(-9.38, 5.92, 3.05, 4.12), yardBox(-2.64, -9.17, 3.72, 1.85),
    yardBox(8.92, 0, 0.61, 30.9),
  ],
  occluders: [
    { ...watch, radius: 5.82, height: 29, kind: "building" },
    ...tanks.map(t => ({ x: t.x, z: t.z, radius: t.r, height: 14, kind: "building" as const })),
    ...[-10, 0, 10].map(dx => ({
      x: depot.x - 46.5 + dx, z: depot.z - 46.5, radius: 10, height: 10, kind: "building" as const,
    })),
    ...[-7, 7].flatMap(dx => [-7, 7].map(dz => ({
      x: works.x + dx, z: works.z + dz, radius: 9, height: 12.6, kind: "building" as const,
    }))),
    ...[-12.76, 12.76].map(dz => ({ x: ramp.x - 9.7, z: ramp.z + dz, radius: 1.53, height: 3.5, kind: "prop" as const })),
    { x: tower.x, z: tower.z, radius: 7.1, height: 9.6, kind: "building" },
    { x: tower.x, z: tower.z, radius: 4.8, minY: 9, height: 38, kind: "building" },
    ...[...signalHouses, ...stores].map(h => ({
      x: (h.x0 + h.x1) / 2, z: (h.z0 + h.z1) / 2, radius: 5.6, height: 8.5, kind: "building" as const,
    })),
    ...cargo.map(box => ({
      x: (box.x0 + box.x1) / 2, z: (box.z0 + box.z1) / 2,
      radius: (box.z1 - box.z0) / 2, height: 3.45, kind: "prop" as const,
    })),
    ...legs.map(p => ({ ...p, radius: 1.31, height: 14, kind: "prop" as const })),
    ...[-8, -1, 6, 13, 19].map(dx => ({
      x: yard.x + dx, z: yard.z, radius: 4.2, minY: 14, height: dx > 6 ? 20 : 27, kind: "prop" as const,
    })),
  ],
  build(ctx, _buckets, parent) {
    let disposed = false;
    let release: (() => void) | undefined;
    void import("./mount.js").then(({ mountPort }) => {
      if (!disposed) release = mountPort(ctx, parent);
    }).catch((error: unknown) => console.warn("[the-world] Port facilities", error));
    return () => {
      disposed = true;
      release?.();
    };
  },
};
