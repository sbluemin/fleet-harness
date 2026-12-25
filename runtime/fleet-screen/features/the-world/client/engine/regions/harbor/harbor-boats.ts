import { BufferAttribute, BufferGeometry, Group, Mesh } from "three";
import type { Color, Material } from "three";
import { WORLD_WATER_Y } from "../region-layout.js";
import type { RegionFrame } from "../region-contract.js";
import { createPaintKit, GLOW } from "./harbor-paint.js";
import type { PaintKit, Vec3 } from "./harbor-paint.js";

/** 배는 +z가 뱃머리, y = 0이 수면이다. */
interface HullSpec {
  readonly length: number;
  readonly beam: number;
  readonly height: number;
  readonly paint: number;
  readonly trim: number;
}

const WOOD = 0xb77a48;
const WOOD_LIGHT = 0xe0b67c;
const WOOD_DARK = 0x7a4c2e;
const CREAM = 0xfff4dc;
const ROPE = 0xe6cd9a;

/** 앞은 뾰족하게 들리고 뒤는 둥글게 닫힌 선체. 바깥판·안판·뱃전 띠를 한 번에 만든다. */
function drawHull(kit: PaintKit, h: HullSpec): (t: number) => { half: number; sheer: number } {
  const stations = 12;
  const at = (t: number): { half: number; sheer: number; keel: number } => ({
    half: h.beam * 0.5 * (t < 0.45 ? 0.72 + 0.28 * Math.sin((t / 0.45) * Math.PI * 0.5) : Math.sqrt(Math.max(0, 1 - ((t - 0.45) / 0.55) ** 2.3))),
    sheer: h.height * (0.82 + 0.75 * Math.max(0, t - 0.5) ** 1.7 * 2 + 0.22 * Math.max(0, 0.25 - t)),
    keel: -h.height * 0.55 * (t < 0.7 ? 1 : 1 - ((t - 0.7) / 0.3) ** 2 * 1.35),
  });
  const ribs = 5;
  const shell = (inner: boolean): BufferGeometry => {
    const positions: number[] = [];
    const indices: number[] = [];
    const cols = ribs * 2 + 1;
    const shrink = inner ? 0.88 : 1;
    for (let i = 0; i <= stations; i += 1) {
      const t = i / stations;
      const s = at(t);
      for (let j = -ribs; j <= ribs; j += 1) {
        const u = Math.abs(j) / ribs;
        const x = Math.sign(j) * s.half * shrink * Math.sin(u * Math.PI * 0.5) ** 0.7;
        const floor = inner ? Math.max(s.keel * 0.3, -h.height * 0.1) : s.keel;
        const y = floor + (s.sheer - floor) * (1 - Math.cos(u * Math.PI * 0.5)) ** 0.85;
        positions.push(x, y, (t - 0.5) * h.length * (inner ? 0.95 : 1));
      }
    }
    for (let i = 0; i < stations; i += 1) {
      for (let j = 0; j < cols - 1; j += 1) {
        const a = i * cols + j;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        if (inner) indices.push(a, c, b, b, c, d);
        else indices.push(a, b, c, b, d, c);
      }
    }
    if (!inner) for (let j = 1; j < cols - 1; j += 1) indices.push(0, j + 1, j);
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  };
  // 널 한 줄마다 따로 칠해 배 밑·물금·옆판의 경계를 또렷하게 한다.
  const outside = shell(false);
  const all = Array.from(outside.index!.array);
  const cols = ribs * 2 + 1;
  const strake = (first: number): number => {
    const j = Math.min(all[first]! % cols, all[first + 1]! % cols, all[first + 2]! % cols);
    return j < ribs ? ribs - 1 - j : j - ribs;
  };
  for (const [from, to, color] of [[0, 2, h.trim], [2, 3, CREAM], [3, ribs, h.paint]] as const) {
    const part = outside.clone();
    const kept: number[] = [];
    for (let i = 0; i < all.length; i += 3) {
      const s = strake(i);
      if (s >= from && s < to) kept.push(all[i]!, all[i + 1]!, all[i + 2]!);
    }
    part.setIndex(kept);
    kit.geometry(part, color);
  }
  outside.dispose();
  kit.geometry(shell(true), WOOD_LIGHT);
  for (const side of [-1, 1]) {
    for (let i = 0; i < stations; i += 1) {
      const a = at(i / stations);
      const b = at((i + 1) / stations);
      const z = (t: number): number => (t / stations - 0.5) * h.length;
      kit.rod(WOOD_DARK, [side * a.half * 0.95, a.sheer, z(i)], [side * b.half * 0.95, b.sheer, z(i + 1)], 0.055, 4);
    }
  }
  kit.rod(WOOD_DARK, [-at(0).half * 0.95, at(0).sheer, -h.length / 2], [at(0).half * 0.95, at(0).sheer, -h.length / 2], 0.07, 4);
  return at;
}

function drawRowboat(kit: PaintKit, paint: number, oars = true): void {
  drawHull(kit, { length: 3.9, beam: 1.6, height: 0.52, paint, trim: WOOD });
  for (const z of [-1.0, 0.25]) kit.box(WOOD, [0, 0.27, z], [1.3, 0.07, 0.32]);
  if (!oars) return;
  for (const side of [-1, 1]) {
    kit.rod(WOOD_LIGHT, [side * 0.3, 0.42, -1.5], [side * 0.62, 0.6, 1.0], 0.035, 5);
    kit.box(WOOD_LIGHT, [side * 0.66, 0.62, 1.25], [0.2, 0.04, 0.55], [0.07, side * 0.12, 0]);
  }
}

/** 바람을 받아 부푼 돛. 마스트에 붙은 변은 흔들리지 않는다. */
function sail(kit: PaintKit, mast: Vec3, height: number, reach: number, color: number, stripe: number): void {
  const n = 7;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let side = 0; side < 2; side += 1) {
    const base = positions.length / 3;
    for (let i = 0; i <= n; i += 1) {
      for (let j = 0; j <= n; j += 1) {
        const v = i / n;
        const u = (j / n) * (1 - v) ** 0.85;
        const belly = Math.sin(u * Math.PI * 0.8) * (1 - v * 0.55) * Math.abs(reach) * 0.24;
        positions.push(mast[0] + belly, mast[1] + v * height, mast[2] + u * reach);
      }
    }
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        const a = base + i * (n + 1) + j;
        const c = a + n + 1;
        if (side === 0) indices.push(a, c, a + 1, a + 1, c, c + 1);
        else indices.push(a, a + 1, c, a + 1, c + 1, c);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  kit.geometry(geo, (p, _normal, out: Color) => {
    const v = (p.y - mast[1]) / height;
    out.setHex(v > 0.28 && v < 0.45 ? stripe : color);
  }, undefined, undefined, undefined, (p) => [0, Math.min(1, Math.abs(p.z - mast[2]) / Math.abs(reach)) * 0.8, 0]);
}

function pennant(kit: PaintKit, at: Vec3, color: number): void {
  kit.cone(color, [at[0], at[1], at[2] - 0.45], 0.2, 0.9, 4, [-Math.PI / 2, 0, 0]);
}

function drawSailboat(kit: PaintKit, paint: number, stripe: number, raised: boolean): void {
  drawHull(kit, { length: 6.6, beam: 2.2, height: 0.85, paint, trim: 0x3d5a86 });
  kit.box(CREAM, [0, 0.82, 0.55], [1.25, 0.6, 1.7]);
  kit.box(WOOD, [0, 1.16, 0.55], [1.45, 0.1, 1.9]);
  for (const side of [-1, 1]) for (const z of [0.15, 0.95]) {
    kit.cylinder(0xffe3a0, [side * 0.63, 0.86, z], 0.16, 0.16, 0.05, 10, [0, 0, Math.PI / 2], GLOW);
  }
  kit.box(WOOD, [0, 0.45, -1.6], [1.6, 0.08, 0.5]);
  kit.cylinder(WOOD_LIGHT, [0, 4.1, 0.1], 0.06, 0.1, 7.2, 7);
  kit.rod(WOOD_LIGHT, [0, 1.65, 0.05], [0, 1.6, -2.9], 0.05, 5);
  if (raised) {
    sail(kit, [0, 1.75, 0], 5.6, -2.8, CREAM, stripe);
    sail(kit, [0, 1.3, 0.35], 5.0, 2.5, 0xfffbf0, 0xfffbf0);
  } else {
    // 정박 중에는 돛을 활대에 말아 묶는다.
    kit.cylinder(CREAM, [0, 1.82, -1.45], 0.17, 0.2, 2.7, 8, [Math.PI / 2, 0, 0]);
    for (const z of [-0.5, -1.4, -2.3]) kit.ring(stripe, [0, 1.8, z], 0.21, 0.035, [0, 0, 0], 8);
    for (const side of [-1, 1]) kit.rod(ROPE, [0, 7.4, 0.1], [side * 0.98, 0.95, -0.4], 0.018, 3);
    kit.rod(ROPE, [0, 7.4, 0.1], [0, 1.4, 3.0], 0.018, 3);
  }
  pennant(kit, [0, 7.55, 0.05], stripe);
}

function drawTrawler(kit: PaintKit): void {
  const at = drawHull(kit, { length: 11.5, beam: 3.7, height: 1.55, paint: 0x2f86c9, trim: 0xd9483f });
  kit.box(WOOD_LIGHT, [0, 0.62, -0.3], [2.9, 0.1, 8.0]);
  // 조타실.
  kit.box(CREAM, [0, 1.95, 1.1], [2.2, 2.5, 2.4]);
  kit.box(0xe4574b, [0, 3.3, 1.1], [2.7, 0.2, 3.0]);
  kit.box(0xe4574b, [0, 3.46, 1.1], [2.2, 0.16, 2.5]);
  for (const x of [-0.55, 0.55]) kit.box(0xffe3a0, [x, 2.45, 2.31], [0.75, 0.72, 0.06], undefined, GLOW);
  for (const side of [-1, 1]) kit.box(0xffe3a0, [side * 1.11, 2.45, 1.4], [0.06, 0.72, 1.1], undefined, GLOW);
  kit.box(WOOD, [0, 1.65, -0.13], [0.8, 1.7, 0.07]);
  kit.cylinder(0x384b63, [0.65, 3.95, 0.5], 0.17, 0.2, 1.1, 8);
  kit.cylinder(0xe4574b, [0.65, 4.45, 0.5], 0.21, 0.21, 0.22, 8);
  // 돛대, 그물을 매단 활대, 갑판의 물고기 상자.
  kit.cylinder(WOOD, [0, 3.9, -1.0], 0.07, 0.12, 6.6, 7);
  kit.rod(WOOD, [0, 2.6, -1.0], [0, 5.7, -4.7], 0.07, 6);
  kit.rod(ROPE, [0, 7.0, -1.0], [0, 5.7, -4.7], 0.02, 3);
  kit.rod(ROPE, [0, 7.0, -1.0], [0, at(1).sheer, 5.6], 0.02, 3);
  for (let i = 0; i < 5; i += 1) {
    const t = i / 4;
    kit.rod(0x4fae9c, [-0.7 + t * 1.4, 1.1, -3.9], [0, 5.6, -4.6], 0.022, 3);
    kit.ring(0x4fae9c, [0, 1.6 + t * 2.7, -4.0 - t * 0.45], 0.72 * (1 - t * 0.75), 0.03, undefined, 8);
  }
  for (const [x, z, c] of [[-0.8, -2.2, 0xf2b33d], [0.75, -2.5, 0x4bb3b8], [-0.75, -3.2, 0x4bb3b8]] as const) {
    kit.box(c, [x, 0.9, z], [0.85, 0.42, 0.62]);
    for (let k = 0; k < 3; k += 1) kit.ball(0xc6dbe9, [x - 0.24 + k * 0.24, 1.14, z], [0.18, 0.14, 0.5], 6);
  }
  for (const side of [-1, 1]) for (const z of [-3, -0.6, 1.8]) {
    const s = at(z / 11.5 + 0.5);
    kit.ring(0x2d3949, [side * (s.half + 0.08), 0.95, z], 0.3, 0.12, [0, Math.PI / 2, 0], 10);
  }
  kit.ball(0xffd977, [0, 7.3, -1.0], [0.3, 0.36, 0.3], 8, undefined, GLOW);
  pennant(kit, [0, 7.0, -1.1], 0xf2b33d);
}

/** 물 밖에 끌어올린 거룻배. 부두 소품과 한 메쉬로 묶는다. */
export function drawBeachedBoat(kit: PaintKit, paint: number): void {
  drawRowboat(kit, paint, false);
}

interface Mooring {
  readonly draw: (kit: PaintKit) => void;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly weight: number;
  /** 앞바다를 도는 배만 갖는 타원 항로의 두 반지름. */
  readonly loop?: readonly [number, number];
  readonly shadow?: boolean;
}

function buoy(color: number): (kit: PaintKit) => void {
  return (kit) => {
    kit.lathe((p, _n, out) => out.setHex(p.y > 0.55 ? CREAM : color), [[0, -0.5], [0.62, -0.2], [0.72, 0.15], [0.55, 0.5], [0.3, 0.55], [0.18, 1.5], [0, 1.55]], 12);
    kit.ball(0xffd977, [0, 1.72, 0], [0.32, 0.36, 0.32], 8, undefined, GLOW);
  };
}

const MOORINGS: readonly Mooring[] = [
  { draw: drawTrawler, x: 48, z: -25.2, yaw: Math.PI / 2, weight: 0.45, shadow: true },
  { draw: (k) => drawSailboat(k, 0xf7efe0, 0xe4574b, false), x: 25.4, z: -18.4, yaw: 0, weight: 0.8, shadow: true },
  { draw: (k) => drawSailboat(k, 0x37a7a0, 0xf2b33d, false), x: 36.2, z: -41, yaw: Math.PI, weight: 0.8, shadow: true },
  { draw: (k) => drawRowboat(k, 0xf2a93b), x: 18.4, z: -15.6, yaw: 0.12, weight: 1.25 },
  { draw: (k) => drawRowboat(k, 0xe86a5c), x: 43, z: -44.4, yaw: 3.0, weight: 1.25 },
  { draw: (k) => drawSailboat(k, 0xe4574b, 0x2f9fb0, true), x: 122, z: 74, yaw: 0, weight: 0.7, loop: [26, 40] },
  { draw: (k) => drawSailboat(k, 0x2f86c9, 0xf2b33d, true), x: 128, z: -78, yaw: 0, weight: 0.7, loop: [22, 34] },
  { draw: buoy(0xe4473f), x: 82, z: -46, yaw: 0, weight: 1.6 },
  { draw: buoy(0x2f9f78), x: 80, z: -14, yaw: 0, weight: 1.6 },
];

export interface Fleet {
  readonly root: Group;
  update(frame: RegionFrame): void;
}

export function createFleet(material: Material, still: () => boolean): Fleet {
  const root = new Group();
  const boats = MOORINGS.map((mooring) => {
    const kit = createPaintKit();
    mooring.draw(kit);
    const mesh = new Mesh(kit.build(), material);
    mesh.castShadow = mooring.shadow === true;
    mesh.receiveShadow = mooring.shadow === true;
    mesh.rotation.order = "YXZ";
    root.add(mesh);
    return { mesh, mooring };
  });
  return {
    root,
    update({ elapsed, rain }) {
      const t = still() ? 0 : elapsed;
      boats.forEach(({ mesh, mooring: m }, i) => {
        let { x, z, yaw } = m;
        if (m.loop) {
          const a = t * 0.028 + i * 2.1;
          x += Math.cos(a) * m.loop[0];
          z += Math.sin(a) * m.loop[1];
          yaw = Math.atan2(-Math.sin(a) * m.loop[0], Math.cos(a) * m.loop[1]);
        }
        const rough = m.weight * (1 + rain * 0.8);
        mesh.position.set(x, WORLD_WATER_Y + Math.sin(t * 0.95 + i * 1.7) * 0.055 * rough, z);
        mesh.rotation.set(Math.sin(t * 0.8 + i * 2.3) * 0.022 * rough, yaw, Math.sin(t * 0.68 + i) * 0.034 * rough + (m.loop ? 0.09 : 0));
      });
    },
  };
}
