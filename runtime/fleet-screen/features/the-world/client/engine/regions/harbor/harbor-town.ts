import type { Group } from "three";
import { createInstancedBucketBuilder } from "../../instanced-buckets.js";
import type { InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionMaterialPalette } from "../region-contract.js";
import { hash, HOUSES, PIER_DECKS, QUAY, QUAY_WET_X, QUAY_Y } from "./harbor-ground.js";
import type { HouseSpec } from "./harbor-ground.js";

/** 마을 건물과 같은 공유 재질을 쓰는 어부의 집들과 석축. */

function addHouse(b: InstancedBucketBuilder, m: RegionMaterialPalette, h: HouseSpec): void {
  const w = h.width;
  const d = h.depth;
  b.withFrame(h.x, QUAY_Y, h.z, 0, 1, () => {
    const shade = { castShadow: true, receiveShadow: true };
    b.addBox(m.stoneDark, [0, 0.22, 0], [w + 0.3, 0.5, d + 0.3], undefined, { receiveShadow: true });
    b.addBox(m.plaster, [0, h.wall * 0.5, 0], [w, h.wall, d], undefined, { ...shade, color: h.tint });
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      b.addBox(m.timber, [x * w * 0.5, h.wall * 0.5, z * d * 0.5], [0.24, h.wall, 0.24]);
    }
    b.addBox(m.timber, [w * 0.5 + 0.02, h.wall - 0.12, 0], [0.16, 0.22, d + 0.1]);
    // 용마루가 바다를 향하도록 90도 돌린 박공지붕.
    b.withFrame(0, h.wall, 0, Math.PI / 2, 1, () => {
      b.addPitchedRoof(m.roof, m.plaster, m.timber, { y: 0, width: d, height: 2.1, depth: w, roofColor: h.roof });
    });
    const front = w * 0.5;
    b.addBox(m.wood, [front + 0.05, 1.05, 0], [0.12, 2.1, 1.05]);
    b.addBox(m.timber, [front + 0.06, 2.18, 0], [0.18, 0.16, 1.4]);
    b.addBox(m.stone, [front + 0.45, 0.1, 0], [0.8, 0.2, 1.5], undefined, { receiveShadow: true });
    b.addBox(m.lanternGlass, [front + 0.3, 2.45, 0.85], [0.2, 0.3, 0.2]);
    b.addBox(m.iron, [front + 0.16, 2.64, 0.85], [0.42, 0.06, 0.06]);
    const window = (x: number, y: number, z: number, ry: number): void => b.withFrame(x, y, z, ry, 1, () => {
      b.addBox(m.window, [0, 0, 0], [0.86, 0.92, 0.1]);
      b.addBox(m.timber, [0, 0, 0.05], [0.07, 0.96, 0.08]);
      b.addBox(m.timber, [0, 0.52, 0.04], [1.08, 0.1, 0.16]);
      b.addBox(m.timber, [0, -0.52, 0.08], [1.08, 0.1, 0.26]);
      for (const s of [-1, 1]) b.addBox(m.accent, [s * 0.68, 0, 0.05], [0.4, 0.98, 0.07], undefined, { color: h.roof });
    });
    for (const z of [-1, 1]) window(front + 0.04, 1.45, z * d * 0.33, Math.PI / 2);
    if (h.wall > 3.6) for (const z of [-0.75, 0.75]) window(front + 0.04, 3.35, z, Math.PI / 2);
    // 길에서 먼저 보이는 뒷면에도 창과 꽃 상자를 둔다.
    for (const z of [-1, 1]) window(-front - 0.04, 1.5, z * d * 0.25, -Math.PI / 2);
    if (h.wall > 3.6) window(-front - 0.04, 3.35, 0, -Math.PI / 2);
    for (const z of [-1, 1]) {
      b.addBox(m.wood, [-front - 0.26, 0.86, z * d * 0.25], [0.3, 0.26, 1.15]);
      for (let k = -2; k <= 2; k += 1) {
        b.addSphere(m.accent, [-front - 0.3, 1.06, z * d * 0.25 + k * 0.22], [0.27, 0.27, 0.27], undefined, {
          low: true,
          color: [0xff7f8e, 0xffd35c, 0xffffff][(k + 2) % 3],
        });
      }
    }
    window(w * 0.1, 1.5, d * 0.5 + 0.04, 0);
    window(-w * 0.1, 1.5, -d * 0.5 - 0.04, Math.PI);
    b.addBox(m.stone, [-w * 0.24, h.wall + 1.75, d * 0.2], [0.62, 2.0, 0.62], undefined, { castShadow: true });
    b.addBox(m.stoneDark, [-w * 0.24, h.wall + 2.78, d * 0.2], [0.78, 0.18, 0.78]);
  });
}

const PAVING = [0xfff1dc, 0xf4e2cc, 0xe9e4df, 0xffe9d2] as const;

function addQuay(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  // 줄눈이 어긋난 판석 바닥.
  const step = 2.35;
  let row = 0;
  for (let x = QUAY.x0 + 9; x < QUAY.x1 - 2.6; x += step, row += 1) {
    for (let z = QUAY.z0 + 2 + (row % 2) * step * 0.5; z < QUAY.z1 - 1.6; z += step) {
      if (HOUSES.some((h) => Math.abs(x - h.x) < h.width * 0.5 + 0.6 && Math.abs(z - h.z) < h.depth * 0.5 + 0.6)) continue;
      const v = hash(x, z);
      b.addBox(m.stone, [x, QUAY_Y - 0.09 + v * 0.02, z], [step - 0.1, 0.2, step - 0.1], [0, (v - 0.5) * 0.03, 0], {
        receiveShadow: true,
        color: PAVING[Math.floor(v * PAVING.length)],
      });
    }
  }
  // 석축: 물에 잠긴 벽 두 단과 갓돌.
  const wall = (ax: number, az: number, bx: number, bz: number): void => {
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.round(len / 2.3));
    const yaw = Math.atan2(bx - ax, bz - az);
    for (let i = 0; i < n; i += 1) {
      const t = (i + 0.5) / n;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const v = hash(x * 3, z);
      b.withFrame(x, 0, z, yaw, 1, () => {
        b.addBox(m.stone, [0.1, QUAY_Y - 0.12, 0], [2.7, 0.3, len / n - 0.05], undefined, { receiveShadow: true, castShadow: true, color: PAVING[Math.floor(v * 4)] });
        b.addBox(m.stoneDark, [0, 0.1 + v * 0.06, 0], [2.4, 1.2, len / n + 0.02], [0, (v - 0.5) * 0.04, 0], { receiveShadow: true });
        b.addBox(m.stoneDark, [0.15, -1.7, 0], [2.5, 2.6, len / n + 0.02]);
      });
    }
  };
  const inset = 1.4;
  const e = QUAY.x1 - inset;
  const n = QUAY.z0 + inset;
  const s = QUAY.z1 - inset;
  wall(e, s - 1, e, n + 1);
  wall(e, n, QUAY_WET_X - 2, n);
  wall(QUAY_WET_X - 2, s, e, s);
}

function addPiles(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  for (const d of PIER_DECKS) {
    const alongX = d.x1 - d.x0 >= d.z1 - d.z0;
    const len = alongX ? d.x1 - d.x0 : d.z1 - d.z0;
    const n = Math.max(2, Math.round(len / 5.4));
    for (let i = 0; i <= n; i += 1) {
      for (const side of [0, 1]) {
        const t = 0.4 + ((len - 0.8) * i) / n;
        const x = alongX ? d.x0 + t : side ? d.x1 + 0.08 : d.x0 - 0.08;
        const z = alongX ? (side ? d.z1 + 0.08 : d.z0 - 0.08) : d.z0 + t;
        if (x < 0) continue;
        const v = hash(x, z);
        b.addCylinder(m.bark, [x, -0.95, z], [0.44, 4.9 + v * 0.35, 0.44], [0, v * 6, 0], { castShadow: true });
        b.addCylinder(m.canvas, [x, 1.36, z], [0.49, 0.16, 0.49]);
      }
    }
  }
}

export function createTown(materials: RegionMaterialPalette): Group {
  const b = createInstancedBucketBuilder();
  for (const house of HOUSES) addHouse(b, materials, house);
  addQuay(b, materials);
  addPiles(b, materials);
  return b.build("harbor-town");
}

