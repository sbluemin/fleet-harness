import { PlaneGeometry, type Group } from "three";
import { createInstancedBucketBuilder, getUnitGeometries } from "../../instanced-buckets.js";
import type { InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionMaterialPalette } from "../region-contract.js";
import { hash, HOUSES, PIER_DECKS, QUAY, QUAY_WET_X, QUAY_Y } from "./harbor-ground.js";
import type { HouseSpec } from "./harbor-ground.js";
import type { PaintKit } from "./harbor-paint.js";

const CREAM = 0xffedc6;
const TIMBER = 0x874725;
const SHINGLE_ROWS = 4;

// 원경 외피와 근경 창틀이 같은 박공면에 붙도록 지붕창의 기준점을 공유한다.
function dormer(h: HouseSpec, index: number) {
  if (index !== 0 && index !== 2) return null;
  const side = index === 0 ? 1 : -1;
  return { x: h.width * 0.18, z: side * h.depth * 0.31, yaw: side > 0 ? 0 : Math.PI };
}

// 용마루에서 처마까지 내려갈수록 경사가 완만해진다.
function roofHeight(h: HouseSpec, t: number): number {
  return h.wall - 0.14 + (h.wall > 3.6 ? 2.35 : 2.1) * (1 - t) * (1 - 0.24 * t);
}

function tileCount(h: HouseSpec): number {
  return Math.round((h.width + 0.92) / 0.63);
}

// 처마까지 이어지는 한 장에서 기와마다 가운데만 살짝 들어 올린다.
function drawRoof(kit: PaintKit, h: HouseSpec): void {
  const run = h.depth / 2 + 0.48;
  const width = h.width + 0.92;
  const count = tileCount(h);
  for (const side of [-1, 1]) {
    const tiles = new PlaneGeometry(width, 1, count * 2, SHINGLE_ROWS);
    tiles.rotateX(-Math.PI / 2);
    const pos = tiles.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const t = 0.5 + side * pos.getZ(i);
      const crest = i % (count * 2 + 1) % 2;
      pos.setXYZ(i, pos.getX(i), roofHeight(h, t) + 0.18 + crest * 0.064, t * run * side);
    }
    tiles.computeVertexNormals();
    kit.geometry(tiles, (p, _, c) => {
      const col = Math.round((p.x / width + 0.5) * count * 2);
      const row = Math.round(Math.abs(p.z) / run * SHINGLE_ROWS);
      c.setHex(h.roof).multiplyScalar(col % 2 ? 1.04 + hash(col, row) * 0.24 : 0.78);
    });
    for (let i = 0; i < SHINGLE_ROWS; i++) {
      const y = roofHeight(h, i / SHINGLE_ROWS);
      const drop = y - roofHeight(h, (i + 1) / SHINGLE_ROWS);
      const span = run / SHINGLE_ROWS;
      // 맞닿은 서까래 단면이 같은 평면에서 깜빡이지 않게 조금씩 물린다.
      kit.box((_, n, c) => c.setHex(Math.abs(n.x) > 0 ? 0xb96535 : h.roof),
        [0, y - drop / 2, side * (i + 0.5) * span],
        [width - i * 0.005, 0.26, Math.hypot(span, drop) + 0.12], [side * Math.atan2(drop, span), 0, 0]);
    }
  }
}

/** 등대와 함께 항상 남는 외피. 비행 중에도 같은 회벽과 기와 색, 박공선이 보인다. */
export function drawHouseShells(kit: PaintKit): void {
  HOUSES.forEach((h, index) => kit.frame(h.x, QUAY_Y, h.z, 0, () => {
    const peak = roofHeight(h, 0);
    kit.box((p, _, c) => {
      const light = p.y > 0 ? 1 : 0.74;
      c.setHex(h.tint).multiplyScalar(light + p.x * 0.014);
    }, [0, h.wall / 2, 0], [h.width, h.wall, h.depth]);
    // PaintKit이 조립 후 지오메트리를 해제하므로 공용 박공은 복제한다.
    kit.geometry(getUnitGeometries().gableWall.clone(), h.tint, [0, h.wall, 0], [0, Math.PI / 2, 0],
      [h.depth, peak - h.wall, h.width]);
    drawRoof(kit, h);
    kit.cylinder(h.roof, [0, peak + 0.1, 0], 0.26, 0.26, h.width + 1.12, 8, [0, 0, Math.PI / 2]);
    kit.box(0xd38860, [-h.width * 0.24, h.wall + 1.75, h.depth * 0.2], [0.62, 2, 0.62]);
    kit.box(0xffdfac, [-h.width * 0.24, h.wall + 2.78, h.depth * 0.2], [0.81, 0.22, 0.81]);
    const attic = dormer(h, index);
    if (attic) {
      kit.frame(attic.x, h.wall, attic.z, attic.yaw, () => {
        kit.box(CREAM, [0, 0.96, 0], [1.32, 1.22, 1.38]);
        kit.geometry(getUnitGeometries().gableWall.clone(), CREAM, [0, 1.57, 0], undefined, [1.32, 0.47, 1.38]);
        for (const s of [-1, 1]) {
          kit.box(h.roof, [s * 0.38, 1.77, 0.03], [1.03, 0.2, 1.74], [0, 0, -s * 0.6]);
        }
      });
    }
  }));
}

function addHouse(b: InstancedBucketBuilder, m: RegionMaterialPalette, h: HouseSpec, index: number): void {
  const w = h.width;
  const d = h.depth;
  const tall = h.wall > 3.6;
  const trim = [0x168d98, 0x237a89, 0xb04d34, 0x315f9e][index] ?? h.roof;
  const disk = (x: number, y: number, z: number, radius: number, color?: number) =>
    b.addCylinder(color === undefined ? m.window : m.accent, [x, y, z], [radius * 2, 0.09, radius * 2],
      [Math.PI / 2, 0, 0], { color });
  const box = (color: number, x: number, y: number, z: number, width: number, height: number, depth: number, pitch = 0) =>
    b.addBox(m.accent, [x, y, z], [width, height, depth], [pitch, 0, 0], { color });
  const roundWindow = (y: number, z: number, radius: number): void => {
    disk(0, y, z + 0.03, radius + 0.11, TIMBER);
    disk(0, y, z + 0.1, radius);
    box(TIMBER, 0, y, z + 0.16, radius * 2, 0.08, 0.09);
    box(TIMBER, 0, y, z + 0.16, 0.08, radius * 2, 0.08);
  };
  b.withFrame(h.x, QUAY_Y, h.z, 0, 1, () => {
    const attic = dormer(h, index);
    if (attic) {
      b.withFrame(attic.x, h.wall, attic.z, attic.yaw, 1, () => roundWindow(1.18, 0.69, 0.32));
    }
    b.addBox(m.stoneDark, [0, 0.18, 0], [w + 0.24, 0.44, d + 0.24], undefined, { receiveShadow: true });
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) {
        b.addBox(m.timber, [end * w / 2, h.wall / 2, side * d / 2], [0.27, h.wall, 0.27]);
        b.addBox(m.timber, [end * (w / 2 - 0.63), h.wall - 0.81, side * d / 2], [0.19, 1.72, 0.22],
          [0, 0, end * 0.79]);
      }
      // 처마 끝의 둥근 기와 마감.
      const count = tileCount(h);
      const step = (w + 0.92) / count;
      for (let i = 0; i < count; i++) {
        const x = (i + 0.5 - count / 2) * step;
        b.addSphere(m.accent, [x, roofHeight(h, 1) + 0.05, side * (d / 2 + 0.49)], [step * 1.14, 0.43, 0.55],
          [side * 0.35, 0, 0], { color: h.roof, low: true });
      }
      box(TIMBER, 0, h.wall - 0.22, side * d / 2, w, 0.24, 0.22);
      b.withFrame(0, 0, 0, side * Math.PI / 2, 1, () => {
        const z = w / 2;
        box(TIMBER, 0, h.wall - 0.13, z, d + 0.2, 0.24, 0.32);
        for (let i = -3; i <= 3; i++) {
          const stone = [0xe5bb92, 0xeecfac, 0xd29a76][(i + 3 + index) % 3]!;
          box(stone, i * d / 7, 0.26, z + 0.12, d / 7 - 0.04, 0.42, 0.12);
        }
        // 용마루 끝의 황동 마개와 둥근 선창.
        disk(0, roofHeight(h, 0) + 0.1, z + 0.58, 0.2, 0xffb326);
        roundWindow(h.wall + 0.64, z, 0.44);
        for (const s of [-1, 1]) {
          b.addBox(m.accent, [s * 1.2, h.wall + 0.38, z + 0.05], [0.18, 1.24, 0.17],
            [0, 0, -s * 0.76], { color: TIMBER });
        }
      });
    }
    const front = w / 2;
    b.withFrame(front, 0, 0, Math.PI / 2, 1, () => {
      box(TIMBER, 0, 0.82, 0.08, 1.44, 1.64, 0.15);
      disk(0, 1.62, 0.12, 0.74, TIMBER);
      box(trim, 0, 0.82, 0.18, 1.14, 1.64, 0.09);
      disk(0, 1.62, 0.19, 0.6, trim);
      for (const x of [-0.26, 0, 0.26]) box(TIMBER, x, 1.14, 0.24, 0.03, 1.84, 0.03);
      for (const y of [0.59, 1.39]) box(TIMBER, -0.37, y, 0.25, 0.41, 0.09, 0.06);
      box(0xffbd43, 0.32, 1.02, 0.31, 0.16, 0.16, 0.14);
      b.addBox(m.stone, [0, 0.1, 0.45], [1.5, 0.2, 0.8], undefined, { receiveShadow: true });
      b.addBox(m.lanternGlass, [-0.85, 2.12, 0.3], [0.21, 0.32, 0.21]);
      box(TIMBER, -0.85, 2.31, 0.16, 0.32, 0.09, 0.52);
      if (tall) {
        // 이층 푸른 집은 넓은 발코니, 노란 집은 짧은 난간.
        const span = index === 1 ? 3.8 : 2.38;
        box(TIMBER, 0, 2.6, 0.45, span, 0.22, 1.02);
        box(trim, 0, 3.22, 0.9, span, 0.13, 0.15);
        for (let k = -4; k <= 4; k++) box(CREAM, k * span / 9, 2.94, 0.9, 0.1, 0.59, 0.1);
      } else {
        // 생선 가게의 천막과 파란 집의 작은 현관 지붕.
        const stripe = index === 0 ? 0.54 : 0.24;
        for (let i = -4; i <= 4; i++) {
          const color = index === 0 && i % 2 === 0 ? CREAM : h.roof;
          box(color, i * stripe, 2.62, 0.5, stripe, 0.17, 1.14, 0.28);
          box(color, i * stripe, 2.39, 1, stripe, 0.22, 0.12);
        }
      }
    });
    const window = (x: number, y: number, z: number, ry: number): void => b.withFrame(x, y, z, ry, 1, () => {
      disk(0, 0.08, 0, 0.53, TIMBER);
      disk(0, 0.08, 0.05, 0.44);
      b.addBox(m.window, [0, -0.2, 0.06], [0.86, 0.57, 0.09]);
      box(TIMBER, 0, 0, 0.12, 0.08, 1.04, 0.08);
      box(TIMBER, 0, 0.08, 0.12, 0.89, 0.08, 0.09);
      box(TIMBER, 0, -0.52, 0.08, 1.11, 0.1, 0.26);
      for (const s of [-1, 1]) {
        box(trim, s * 0.63, -0.09, 0.05, 0.39, 0.76, 0.12);
        for (const y of [-0.34, 0.17]) box(CREAM, s * 0.63, y, 0.12, 0.37, 0.07, 0.05);
      }
    });
    for (const z of [-1, 1]) window(front + 0.04, 1.45, z * d * 0.32, Math.PI / 2);
    if (tall) {
      for (const z of index === 1 ? [-0.89, 0.89] : [0]) window(front + 0.04, 3.29, z, Math.PI / 2);
    }
    // 길에서 먼저 보이는 뒷면에도 창과 꽃 상자를 둔다.
    for (const z of [-1, 1]) window(-front - 0.04, 1.5, z * d * 0.25, -Math.PI / 2);
    if (tall) window(-front - 0.04, 3.29, 0, -Math.PI / 2);
    b.withFrame(-front, 0, 0, -Math.PI / 2, 1, () => {
      if (index === 1) {
        box(TIMBER, 0, 2.63, 0.22, 2.1, 0.18, 0.52);
        for (let k = -3; k <= 3; k++) box(CREAM, k * 0.3, 2.94, 0.4, 0.09, 0.54, 0.09);
        box(trim, 0, 3.2, 0.41, 2.1, 0.09, 0.12);
      } else if (index === 3) {
        for (const side of [-1, 1]) {
          for (let i = -2; i <= 2; i++) box(i % 2 === 0 ? trim : CREAM, side * d / 4 + i * 0.37, 2.33, 0.36,
            0.37, 0.16, 0.8, 0.31);
        }
      }
    });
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
  });
}

const COPING = [0xffdcae, 0xf6cf9f, 0xffe4bd, 0xefc795] as const;

function addQuay(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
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
        b.addBox(m.stone, [0.1, QUAY_Y - 0.12, 0], [2.7, 0.3, len / n - 0.05], undefined, { receiveShadow: true, castShadow: true, color: COPING[Math.floor(v * 4)] });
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
  HOUSES.forEach((house, index) => addHouse(b, materials, house, index));
  addQuay(b, materials);
  addPiles(b, materials);
  return b.build("harbor-town");
}

