import { ConeGeometry, IcosahedronGeometry, SphereGeometry } from "three";
import type { BufferGeometry, Color, Vector3 } from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { drawBeachedBoat } from "./harbor-boats.js";
import { drawPerchedGull } from "./harbor-gulls.js";
import {
  ANCHOR,
  BRIDGE,
  bridgeDeckHeight,
  hash,
  HOUSES,
  LAMP_POSTS,
  PIER_DECKS,
  PIER_Y,
  QUAY,
  QUAY_Y,
  ROCKS,
  shoreDistance,
  STALLS,
} from "./harbor-ground.js";
import type { Rect } from "./harbor-ground.js";
import { drawLighthouseDetail } from "./harbor-lighthouse.js";
import { createPaintKit, GLOW } from "./harbor-paint.js";
import type { PaintKit } from "./harbor-paint.js";

type GroundAt = (x: number, z: number) => number;

const PLANKS = [0xc99058, 0xd8a56b, 0xbb8049, 0xcf9a62] as const;
const WOOD = 0xb0743f;
const WOOD_DARK = 0x76492c;
const ROPE = 0xe8d0a0;
const IRON = 0x33465f;
const CORAL = 0xee6a5b;
const TEAL = 0x35a9a6;
const YELLOW = 0xf5b83d;
const CREAM = 0xfff3da;
const NET = 0x47a893;

function drawDeck(kit: PaintKit, d: Rect): void {
  const alongX = d.x1 - d.x0 >= d.z1 - d.z0;
  const len = alongX ? d.x1 - d.x0 : d.z1 - d.z0;
  const across = alongX ? d.z1 - d.z0 : d.x1 - d.x0;
  const n = Math.round(len / 0.62);
  const step = len / n;
  for (let i = 0; i < n; i += 1) {
    const t = (alongX ? d.x0 : d.z0) + (i + 0.5) * step;
    const v = hash(t, across);
    const mid = (alongX ? d.z0 + d.z1 : d.x0 + d.x1) / 2 + (v - 0.5) * 0.12;
    const size = across + (v - 0.5) * 0.18;
    const y = PIER_Y - 0.07 + (v - 0.5) * 0.02;
    const color = PLANKS[Math.floor(v * PLANKS.length)]!;
    if (alongX) kit.box(color, [t, y, mid], [step - 0.06, 0.13, size]);
    else kit.box(color, [mid, y, t], [size, 0.13, step - 0.06]);
  }
  for (const side of [0.12, 0.88]) {
    const off = (alongX ? d.z0 : d.x0) + across * side;
    if (alongX) kit.box(WOOD_DARK, [(d.x0 + d.x1) / 2, PIER_Y - 0.3, off], [len, 0.3, 0.24]);
    else kit.box(WOOD_DARK, [off, PIER_Y - 0.3, (d.z0 + d.z1) / 2], [0.24, 0.3, len]);
  }
}

function crate(kit: PaintKit, x: number, y: number, z: number, s: number, yaw: number, color = 0xcf9a5e): void {
  kit.frame(x, y, z, yaw, () => {
    kit.box(color, [0, s * 0.5, 0], [s * 0.94, s * 0.94, s * 0.94]);
    for (const a of [-1, 1]) {
      for (const b of [-1, 1]) kit.box(WOOD_DARK, [a * s * 0.45, s * 0.5, b * s * 0.45], [s * 0.14, s, s * 0.14]);
      kit.box(WOOD, [0, s * 0.5 + a * s * 0.43, 0], [s, s * 0.13, s]);
    }
  });
}

function barrel(kit: PaintKit, x: number, y: number, z: number, color = 0xb87843, s = 1): void {
  kit.lathe((p, _n, out: Color) => out.setHex(p.y > 0.16 && p.y < 0.28 || p.y > 0.68 && p.y < 0.8 ? IRON : color),
    [[0, 0], [0.31, 0], [0.37, 0.2], [0.4, 0.27], [0.42, 0.48], [0.4, 0.69], [0.37, 0.77], [0.31, 0.96], [0.27, 0.92], [0, 0.92]].map(([r, h]) => [r! * s, h! * s] as const),
    12, [x, y, z]);
}

function ropeCoil(kit: PaintKit, x: number, y: number, z: number): void {
  for (let i = 0; i < 3; i += 1) kit.ring(ROPE, [x, y + 0.06 + i * 0.09, z], 0.34 - i * 0.03, 0.06, undefined, 12);
}

function lobsterPot(kit: PaintKit, x: number, y: number, z: number, yaw: number): void {
  kit.frame(x, y, z, yaw, () => {
    kit.box(WOOD, [0, 0.04, 0], [0.95, 0.08, 0.62]);
    for (const t of [-0.44, 0, 0.44]) kit.ring(WOOD_DARK, [t, 0.08, 0], 0.3, 0.035, [0, Math.PI / 2, 0], 10);
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 5) * Math.PI;
      kit.rod(NET, [-0.44, 0.08 + Math.sin(a) * 0.3, Math.cos(a) * 0.3], [0.44, 0.08 + Math.sin(a) * 0.3, Math.cos(a) * 0.3], 0.018, 3);
    }
  });
}

/** 장대에 걸어 말리는 그물. 코마다 막대를 두지 않고 처진 줄 몇 가닥으로 읽히게 한다. */
function dryingNet(kit: PaintKit, x: number, y: number, z: number, yaw: number, width: number): void {
  kit.frame(x, y, z, yaw, () => {
    for (const s of [-1, 1]) {
      kit.rod(WOOD, [s * width * 0.5, 0, -0.45], [s * width * 0.5, 2.45, 0.05], 0.06, 5);
      kit.rod(WOOD, [s * width * 0.5, 0, 0.5], [s * width * 0.5, 2.45, -0.05], 0.06, 5);
    }
    kit.rod(WOOD, [-width * 0.56, 2.3, 0], [width * 0.56, 2.3, 0], 0.06, 5);
    const cols = Math.round(width / 0.32);
    const sag = (u: number, v: number): [number, number, number] => [
      (u - 0.5) * width * 0.94, 2.27 - v * (1.55 - Math.sin(u * Math.PI * 3) * 0.14) - Math.sin(u * Math.PI) * 0.12, 0.08 + v * 0.42,
    ];
    for (let i = 0; i < cols; i += 1) {
      kit.rod(NET, sag(i / cols, 0), sag((i + 1) / cols, 1), 0.017, 3);
      kit.rod(NET, sag((i + 1) / cols, 0), sag(i / cols, 1), 0.017, 3);
    }
    for (let i = 0; i <= 5; i += 1) kit.ball([CORAL, YELLOW][i % 2]!, sag(i / 5, 1), [0.2, 0.2, 0.2], 6);
  });
}

function fishStall(kit: PaintKit, x: number, z: number, color: number): void {
  kit.frame(x, QUAY_Y, z, 0, () => {
    for (const a of [-1, 1]) for (const b of [-1, 1]) kit.cylinder(WOOD, [a * 0.95, 1.2, b * 1.7], 0.06, 0.07, a > 0 ? 2.1 : 2.6, 6);
    // 바다 쪽으로 기운 줄무늬 차양.
    for (let i = 0; i < 9; i += 1) {
      const c = i % 2 === 0 ? color : CREAM;
      kit.box(c, [0.12, 2.43, -1.78 + i * 0.445], [2.75, 0.07, 0.445], [0, 0, -0.2]);
      kit.cylinder(c, [1.47, 2.09, -1.78 + i * 0.445], 0.222, 0.222, 0.05, 8, [0, 0, Math.PI / 2]);
    }
    kit.box(0xc98d55, [0.1, 0.45, 0], [1.3, 0.9, 3.4]);
    kit.box(CREAM, [0.1, 0.95, 0], [1.5, 0.12, 3.6]);
    for (let i = 0; i < 4; i += 1) {
      const zz = -1.3 + i * 0.87;
      kit.box([TEAL, 0x7fc7e6, YELLOW, CORAL][i]!, [0.1, 1.08, zz], [1.15, 0.16, 0.74], [0, 0, -0.1]);
      for (let k = 0; k < 4; k += 1) {
        const fish = [0xb9d4e6, 0xf08a6c, 0x8fc4d8, 0xf6c667][(i + k) % 4]!;
        kit.ball(fish, [-0.28 + k * 0.25, 1.2 - k * 0.025, zz], [0.17, 0.12, 0.5], 6, [0, 0.12, 0]);
        kit.cone(fish, [-0.28 + k * 0.25, 1.2 - k * 0.025, zz - 0.3], 0.1, 0.16, 4, [Math.PI / 2, 0, 0]);
      }
    }
    kit.ball(0xffdc8a, [0.9, 1.95, 1.2], [0.26, 0.32, 0.26], 8, undefined, GLOW);
  });
}

function lampPost(kit: PaintKit, x: number, y: number, z: number): void {
  kit.cylinder(IRON, [x, y + 0.12, z], 0.13, 0.2, 0.26, 8);
  kit.cylinder(IRON, [x, y + 1.35, z], 0.055, 0.075, 2.5, 6);
  kit.cylinder(IRON, [x, y + 2.62, z], 0.2, 0.1, 0.1, 8);
  kit.cylinder(0xffe2a0, [x, y + 2.86, z], 0.19, 0.14, 0.38, 8, undefined, GLOW);
  kit.cone(CORAL, [x, y + 3.18, z], 0.31, 0.28, 8);
}

function rock(kit: PaintKit, x: number, y: number, z: number, size: number, seed: number, mossy: boolean): void {
  // 면마다 갈라진 꼭짓점을 합쳐 둥글고 부드러운 바위로 만든다.
  const source = new IcosahedronGeometry(1, 2);
  source.deleteAttribute("uv");
  source.deleteAttribute("normal");
  const geo: BufferGeometry = mergeVertices(source);
  source.dispose();
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const w = 1 + Math.sin(px * 3.1 + seed * 7) * 0.13 + Math.sin(py * 4.3 + pz * 2.7 + seed * 3) * 0.12;
    pos.setXYZ(i, px * w, Math.max(-0.7, py * w * 0.86), pz * w);
  }
  geo.computeVertexNormals();
  const s = size * 0.62;
  kit.geometry(geo, (p: Vector3, n: Vector3, out: Color) => {
    const level = y + p.y * s * 1.15;
    if (level < 0.28) out.setHex(0x5e6f75);
    else if (mossy && n.y > 0.72) out.setHex(0x86b557);
    else out.setHex(level < 0.65 ? 0x9a9088 : n.y > 0.35 ? 0xd8c3a5 : 0xb7977b);
  }, [x, y, z], [0, seed * 6.28, 0], [s, s * 1.15, s * (0.85 + seed * 0.4)]);
}

function duneGrass(kit: PaintKit, x: number, y: number, z: number, seed: number): void {
  for (let i = 0; i < 7; i += 1) {
    const a = seed * 9 + i * 0.9;
    const lean = 0.22 + hash(i, seed) * 0.38;
    const h = 0.5 + hash(seed, i) * 0.55;
    kit.geometry(
      bladeGeometry(h, lean),
      (p, _n, out: Color) => out.setHex(p.y > h * 0.55 ? 0xd9cf77 : 0x8fb04e),
      [x + Math.cos(a) * 0.13, y - 0.05, z + Math.sin(a) * 0.13], [0, a, 0], undefined,
      (p) => [0, (p.y / h) ** 2 * 0.9, 0],
    );
  }
}

function bladeGeometry(height: number, lean: number): BufferGeometry {
  // 삼각뿔 한 개를 끝에서 휘어 풀잎 하나로 쓴다.
  const geo = new IcosahedronGeometry(1, 0);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    const t = (pos.getY(i) + 1) / 2;
    const w = 0.045 * (1 - t);
    pos.setXYZ(i, pos.getX(i) * w + lean * t * t, t * height, pos.getZ(i) * w);
  }
  geo.computeVertexNormals();
  return geo;
}

function starfish(kit: PaintKit, x: number, y: number, z: number, yaw: number, color: number): void {
  kit.frame(x, y, z, yaw, () => {
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2;
      kit.ball(color, [Math.cos(a) * 0.13, 0.03, Math.sin(a) * 0.13], [0.3, 0.09, 0.12], 6, [0, -a, 0]);
    }
  });
}

function parasol(kit: PaintKit, x: number, y: number, z: number, color: number): void {
  kit.frame(x, y, z, hash(x, z) * 6, () => {
    kit.rod(CREAM, [0, 0, 0], [0.3, 2.5, 0], 0.05, 6);
    for (let i = 0; i < 8; i += 1) {
      const slice = new SphereGeometry(1.75, 2, 4, (i / 8) * Math.PI * 2, Math.PI / 4, 0, Math.PI * 0.4);
      kit.geometry(slice, i % 2 === 0 ? color : CREAM, [0.3, 1.45, 0], [0, 0, -0.12], [1, 0.72, 1]);
    }
    kit.cylinder(CREAM, [0.35, 1.84, 0], 1.6, 1.6, 0.02, 16, [0, 0, -0.12]);
    kit.ball(YELLOW, [0.46, 2.74, 0], [0.16, 0.16, 0.16], 6);
    kit.box(color, [-0.9, 0.05, 0.9], [1.0, 0.05, 2.1], [0, 0.25, 0]);
    kit.box(CREAM, [-0.9, 0.06, 0.9], [0.34, 0.05, 2.12], [0, 0.25, 0]);
  });
}

function sandcastle(kit: PaintKit, x: number, y: number, z: number): void {
  const sand = 0xe8c27d;
  kit.frame(x, y, z, 0.4, () => {
    kit.box(sand, [0, 0.2, 0], [1.3, 0.45, 1.3]);
    for (const a of [-1, 1]) for (const b of [-1, 1]) {
      kit.cylinder(sand, [a * 0.6, 0.42, b * 0.6], 0.2, 0.26, 0.85, 8);
      kit.cone(sand, [a * 0.6, 0.98, b * 0.6], 0.24, 0.3, 8);
    }
    kit.cylinder(sand, [0, 0.7, 0], 0.28, 0.36, 0.8, 9);
    kit.cone(sand, [0, 1.28, 0], 0.33, 0.4, 9);
    kit.rod(WOOD_DARK, [0, 1.4, 0], [0, 1.85, 0], 0.018, 3);
    kit.box(CORAL, [0.14, 1.74, 0], [0.28, 0.17, 0.02], undefined, [0, 0.3, 0]);
  });
}

function drawBridge(kit: PaintKit): void {
  const n = 24;
  const len = BRIDGE.z1 - BRIDGE.z0;
  const w = BRIDGE.halfWidth * 2;
  for (let i = 0; i < n; i += 1) {
    const z = BRIDGE.z0 + ((i + 0.5) * len) / n;
    const slope = Math.atan2(bridgeDeckHeight(z + 0.2) - bridgeDeckHeight(z - 0.2), 0.4);
    kit.box(PLANKS[Math.floor(hash(i, 5) * 4)]!, [BRIDGE.x, bridgeDeckHeight(z) - 0.07, z], [w + 0.2, 0.13, len / n - 0.05], [-slope, 0, 0]);
  }
  for (const side of [-1, 1]) {
    const x = BRIDGE.x + side * (BRIDGE.halfWidth + 0.08);
    for (let i = 0; i < 6; i += 1) {
      const z0 = BRIDGE.z0 + (i * len) / 6;
      const z1 = z0 + len / 6;
      kit.rod(WOOD_DARK, [x, bridgeDeckHeight(z0) - 0.28, z0], [x, bridgeDeckHeight(z1) - 0.28, z1], 0.13, 5);
      kit.rod(ROPE, [x, bridgeDeckHeight(z0) + 0.86, z0], [x, bridgeDeckHeight(z1) + 0.86, z1], 0.05, 5);
      if (i > 0) kit.cylinder(WOOD, [x, bridgeDeckHeight(z0) + 0.3, z0], 0.08, 0.1, 1.35, 6);
    }
    for (const z of [BRIDGE.z0, BRIDGE.z1]) {
      kit.cylinder(WOOD, [x, 1.05, z], 0.13, 0.16, 1.9, 8);
      kit.ball(CORAL, [x, 2.06, z], [0.32, 0.28, 0.32], 8);
    }
  }
}

const FLAGSTONES = [0xecc897, 0xdfb684, 0xf3d7ab, 0xd9ab7c, 0xe8c2a0] as const;
const WET_STONE = 0xb48a68;
const COMPASS_BLUE = 0x3f8fb5;

/** 따뜻한 돌바닥. 물가 쪽은 젖어 짙고, 가운데에는 나침반 무늬가 박혀 있다. */
function drawPlaza(kit: PaintKit): void {
  const inside = (x: number, z: number): boolean => !HOUSES.some((h) => (
    Math.abs(x - h.x) < h.width * 0.5 + 0.3 && Math.abs(z - h.z) < h.depth * 0.5 + 0.3
  ));
  let row = 0;
  for (let z = QUAY.z0 + 1.6; z < QUAY.z1 - 0.8; row += 1) {
    const deep = 1.15 + hash(row, 2) * 0.75;
    for (let x = QUAY.x0 + 1.4 + (row % 2) * 0.6; x < QUAY.x1 - 2.4;) {
      const wide = 1.1 + hash(x * 1.7, z) * 1.5;
      const cx = x + wide / 2;
      const cz = z + deep / 2;
      const v = hash(cx, cz);
      if (inside(cx, cz)) {
        const damp = Math.sin(cx * 0.42 + Math.sin(cz * 0.31) * 2.2) + Math.sin(cz * 0.53) * 0.7 > 1.12 || (cx > -9.5 && v > 0.55);
        const color = Math.hypot(cx - ANCHOR.x, cz - ANCHOR.z) < 3.6 ? 0xf7e6c8 : damp ? WET_STONE : FLAGSTONES[Math.floor(v * 5)]!;
        kit.box(color, [cx, QUAY_Y - 0.085 + v * 0.025, cz], [wide - 0.09, 0.2, deep - 0.09]);
      }
      x += wide;
    }
    z += deep;
  }
  kit.frame(ANCHOR.x, QUAY_Y + 0.045, ANCHOR.z, 0, () => {
    kit.ring(COMPASS_BLUE, [0, 0, 0], 3.3, 0.09, undefined, 36);
    for (let i = 0; i < 8; i += 1) {
      const long = i % 2 === 0;
      kit.frame(0, 0, 0, (i / 8) * Math.PI * 2, () => {
        kit.geometry(new ConeGeometry(long ? 0.48 : 0.34, long ? 1.85 : 1.2, 4), long ? CORAL : COMPASS_BLUE,
          [0, 0, long ? 2.2 : 1.9], [Math.PI / 2, 0, 0], [1, 1, 0.14]);
      });
    }
    // 닻 기념물.
    kit.cylinder(0xd9b48c, [0, 0.16, 0], 1.25, 1.4, 0.36, 16);
    kit.cylinder(0xf0d2a4, [0, 0.46, 0], 0.95, 1.05, 0.3, 16);
    kit.frame(0, 0.6, 0, Math.PI / 2, () => {
      kit.rod(IRON, [0, 0.1, 0], [0, 2.75, 0], 0.13, 8);
      kit.rod(IRON, [-0.8, 2.35, 0], [0.8, 2.35, 0], 0.09, 8);
      for (const s of [-1, 1]) {
        kit.ball(IRON, [s * 0.82, 2.35, 0], [0.26, 0.26, 0.26], 8);
        for (let k = 0; k < 5; k += 1) {
          const a = (k / 5) * 1.25;
          const b = ((k + 1) / 5) * 1.25;
          kit.rod(IRON, [s * Math.sin(a) * 1.2, 1.3 - Math.cos(a) * 1.2, 0], [s * Math.sin(b) * 1.2, 1.3 - Math.cos(b) * 1.2, 0], 0.14, 7);
        }
        kit.cone(IRON, [s * 1.2, 1.12, 0], 0.32, 0.6, 5, [0, 0, s * -0.35]);
      }
      kit.ring(YELLOW, [0, 3.0, 0], 0.27, 0.07, [0, 0, 0], 14);
      kit.rod(ROPE, [0.05, 2.9, 0.12], [0.45, 1.4, 0.2], 0.05, 5);
      kit.rod(ROPE, [0.45, 1.4, 0.2], [-0.3, 0.25, 0.3], 0.05, 5);
    });
  });
}

/** 입구에서 먼저 보이는 집 뒷면: 덩굴, 장작, 화분, 기대 놓은 노, 굴뚝 그을음. */
function drawBackyards(kit: PaintKit): void {
  HOUSES.forEach((h, i) => {
    kit.frame(h.x - h.width / 2, QUAY_Y, h.z, 0, () => {
      const wing = i % 2 === 0 ? 1 : -1;
      const edge = h.depth * 0.5;
      for (let k = 0; k < 26; k += 1) {
        const v = hash(k, i + 100);
        const y = 0.2 + (k / 26) * (h.wall - 0.2);
        const spread = 0.95 * (1 - (k / 26) * 0.55);
        kit.ball(v > 0.86 ? 0xff9fb0 : v > 0.45 ? 0x4f9f4a : 0x6dbb55, [-0.12, y, wing * (edge - 0.12 - v * spread)], [0.26, 0.42, 0.44], 5);
      }
      // 장작더미.
      for (let r = 0; r < 4; r += 1) for (let k = 0; k < 5 - (r % 2); k += 1) {
        kit.cylinder((r + k) % 2 ? 0xd9a871 : 0xc48e58, [-0.42, 0.15 + r * 0.25, -wing * (edge - 0.35 - k * 0.27 - (r % 2) * 0.13)], 0.13, 0.13, 0.75, 7, [0, 0, Math.PI / 2]);
      }
      for (const z of [-0.45, 0.42]) {
        kit.lathe(0xd9794f, [[0, 0], [0.22, 0], [0.31, 0.42], [0.35, 0.44], [0.3, 0.5], [0, 0.46]], 10, [-0.5, 0, z]);
        kit.ball(0x5fae4e, [-0.5, 0.68, z], [0.62, 0.52, 0.62], 7);
        for (let k = 0; k < 5; k += 1) {
          kit.ball([YELLOW, CORAL, CREAM][(k + i) % 3]!, [-0.5 + Math.cos(k * 1.26) * 0.25, 0.82, z + Math.sin(k * 1.26) * 0.25], [0.17, 0.17, 0.17], 5);
        }
      }
      if (i % 2 === 0) {
        kit.rod(WOOD, [-0.55, 0, 0.05], [-0.1, 2.5, 0.3], 0.045, 5);
        kit.box(TEAL, [-0.06, 2.65, 0.32], [0.05, 0.75, 0.24], [0.1, 0, -0.18]);
      } else {
        kit.ring(CORAL, [-0.12, h.wall * 0.62, 0], 0.36, 0.1, [0, Math.PI / 2, 0], 14);
      }
      // 굴뚝 꼭대기의 그을음.
      kit.box(0x5b5552, [h.width * 0.26, h.wall + 2.55, h.depth * 0.2], [0.66, 0.34, 0.66]);
      kit.box(0x7d746d, [h.width * 0.26, h.wall + 2.3, h.depth * 0.2], [0.645, 0.2, 0.645]);
    });
  });
}

function handcart(kit: PaintKit, x: number, z: number, yaw: number): void {
  kit.frame(x, QUAY_Y, z, yaw, () => {
    kit.box(0xc98d55, [0, 0.62, 0], [1.1, 0.1, 1.7]);
    for (const s of [-1, 1]) {
      kit.box(TEAL, [s * 0.55, 0.82, 0], [0.08, 0.34, 1.7]);
      kit.ring(WOOD_DARK, [s * 0.68, 0.42, -0.1], 0.38, 0.055, [0, Math.PI / 2, 0], 14);
      for (let k = 0; k < 3; k += 1) kit.box(WOOD, [s * 0.68, 0.42, -0.1], [0.04, 0.74, 0.05], [(k / 3) * Math.PI, 0, 0]);
      kit.rod(WOOD, [s * 0.4, 0.62, 0.8], [s * 0.34, 0.85, 1.85], 0.045, 5);
    }
    for (let k = 0; k < 9; k += 1) kit.ball([0xb9d4e6, 0xf08a6c, 0x8fc4d8][k % 3]!, [-0.32 + (k % 3) * 0.32, 0.78 + Math.floor(k / 6) * 0.1, -0.5 + Math.floor(k / 3) * 0.45], [0.2, 0.17, 0.58], 6);
  });
}

function netPile(kit: PaintKit, x: number, z: number): void {
  kit.ball(NET, [x, QUAY_Y + 0.16, z], [1.9, 0.75, 1.5], 9);
  kit.ball(0x3a8f80, [x + 0.35, QUAY_Y + 0.36, z - 0.2], [1.15, 0.55, 0.95], 8);
  for (let k = 0; k < 7; k += 1) {
    const a = k * 0.9;
    kit.ball(k % 2 ? CORAL : YELLOW, [x + Math.cos(a) * 0.75, QUAY_Y + 0.33, z + Math.sin(a) * 0.6], [0.25, 0.25, 0.25], 6);
  }
  ropeCoil(kit, x + 1.15, QUAY_Y, z + 0.75);
}

/** 부두와 석축 위의 짐·그물·가게. */
export function createWharfGeometry(ground: GroundAt): BufferGeometry {
  const kit = createPaintKit();
  for (const deck of PIER_DECKS) drawDeck(kit, deck);
  drawPlaza(kit);
  drawBackyards(kit);
  handcart(kit, -24.4, -24.4, 0.7);
  netPile(kit, -8.6, -21.6);
  LAMP_POSTS.forEach((p, i) => lampPost(kit, p.x, i >= 7 && i <= 11 ? PIER_Y : Math.max(QUAY_Y * Number(p.x > -30 && p.x < 0 && p.z > -56 && p.z < -8), ground(p.x, p.z)), p.z));
  STALLS.forEach((s, i) => fishStall(kit, s.x, s.z, [CORAL, TEAL, YELLOW][i]!));

  // 석축 가장자리의 배말뚝과 밧줄.
  for (const z of [-50, -44, -38, -22, -16, -11]) {
    kit.cylinder(IRON, [-4, QUAY_Y + 0.25, z], 0.2, 0.26, 0.55, 8);
    kit.ball(IRON, [-4, QUAY_Y + 0.56, z], [0.6, 0.28, 0.6], 8);
  }
  ropeCoil(kit, -5.2, QUAY_Y, -20.6);
  ropeCoil(kit, -5.4, QUAY_Y, -39.6);
  const loads: readonly (readonly [number, number, number, number])[] = [
    [-7.4, -51.2, 1.1, 0.1], [-8.7, -51.4, 0.95, 0.5], [-7.9, -50.0, 0.8, 1.0],
    [-16.2, -10.6, 1.05, 0.2], [-15.0, -10.5, 0.9, 0.7],
  ];
  for (const [x, z, s, yaw] of loads) crate(kit, x, QUAY_Y, z, s, yaw);
  crate(kit, -8.0, QUAY_Y + 1.1, -51.3, 0.85, 0.7, 0xdcb27a);
  for (const [x, z, c] of [[-22, -51.4, 0xb87843], [-21.1, -51.8, TEAL], [-20.9, -10.4, 0xb87843], [-21.9, -10.2, CORAL], [-21.4, -11.2, 0xb87843]] as const) {
    barrel(kit, x, QUAY_Y, z, c);
  }
  dryingNet(kit, -20.5, QUAY_Y, -42.4, Math.PI / 2, 4.4);
  dryingNet(kit, -20.5, QUAY_Y, -16.2, Math.PI / 2, 3.8);

  // 부두 위: 통로를 비우고 한쪽으로 붙인다.
  crate(kit, 57.4, PIER_Y, -36.9, 0.95, 0.15);
  crate(kit, 58.5, PIER_Y, -37.1, 0.8, 0.6, 0xdcb27a);
  crate(kit, 57.8, PIER_Y + 0.95, -37.0, 0.65, 0.4);
  barrel(kit, 57.3, PIER_Y, -35.6, TEAL);
  for (const [x, z, a] of [[58, -23, 0.1], [59.2, -22.9, -0.2], [58.6, -23.8, 0.3]] as const) lobsterPot(kit, x, PIER_Y, z, a);
  lobsterPot(kit, 58.5, PIER_Y + 0.42, -23.2, 0.9);
  lobsterPot(kit, 14.8, PIER_Y, -28.3, 0.05);
  ropeCoil(kit, 21, PIER_Y, -11.7);
  ropeCoil(kit, 68.8, PIER_Y, -26);
  ropeCoil(kit, 40.8, PIER_Y, -47.4);
  crate(kit, 38.6, PIER_Y, -47.4, 0.75, 0.2);
  // 끝 광장의 긴 의자와 망원경.
  kit.box(WOOD, [68.8, PIER_Y + 0.45, -31.4], [0.5, 0.09, 2.6]);
  for (const z of [-32.4, -30.4]) kit.box(WOOD_DARK, [68.8, PIER_Y + 0.21, z], [0.42, 0.42, 0.12]);
  kit.cylinder(IRON, [69.2, PIER_Y + 0.55, -28.6], 0.05, 0.12, 1.1, 6);
  kit.cylinder(YELLOW, [69.2, PIER_Y + 1.22, -28.6], 0.13, 0.09, 0.8, 8, [0, 0, -1.35]);

  // 구명환과 갈매기.
  for (const [x, z] of [[30, -27.95], [56.1, -34.5]] as const) {
    kit.ring(CORAL, [x, PIER_Y + 1.35, z + 0.1], 0.33, 0.09, [0, 0, 0], 14);
    kit.cylinder(WOOD, [x, PIER_Y + 0.8, z], 0.06, 0.07, 1.6, 6);
  }
  const perches: readonly (readonly [number, number, number, number])[] = [
    [12.9, 1.45, -27.72, 0.6], [35.2, 1.45, -32.28, 2.6], [69.6, 1.45, -38.08, 1.2], [23.48, 1.45, -16.6, 2.1],
    [-7.9, QUAY_Y + 1.95, -51.3, 1.4], [57.8, PIER_Y + 1.6, -37, 2.0],
  ];
  for (const [x, y, z, yaw] of perches) kit.frame(x, y, z, yaw, () => drawPerchedGull(kit), 1.1);
  drawBridge(kit);
  return kit.build();
}

/** 곶의 벼랑과 앞바다 바위, 등대의 가까운 장식. */
export function createCapeGeometry(ground: GroundAt): BufferGeometry {
  const kit = createPaintKit();
  drawLighthouseDetail(kit);
  ROCKS.forEach((r, i) => {
    const offshore = shoreDistance(r.x, r.z) > 8;
    const y = offshore ? -0.35 : Math.max(-0.4, ground(r.x, r.z) + r.size * 0.08);
    rock(kit, r.x, y, r.z, r.size, hash(i, 41), i < 46);
  });
  // 길에서 벼랑으로 떨어지지 않게 세운 낮은 울타리.
  const fence = [[4, -76.8], [11, -76.6], [18, -76.6], [25, -76.6], [32, -76.6], [39, -76.8]] as const;
  fence.forEach(([x, z], i) => {
    const y = ground(x, z);
    kit.cylinder(CREAM, [x, y + 0.45, z], 0.08, 0.1, 1.2, 6);
    const next = fence[i + 1];
    if (!next) return;
    const y1 = ground(next[0], next[1]);
    for (const h of [0.5, 0.88]) kit.rod(CREAM, [x, y + h, z], [next[0], y1 + h, next[1]], 0.045, 4);
  });
  return kit.build();
}

/** 모래사장과 모래언덕. */
export function createBeachGeometry(ground: GroundAt): BufferGeometry {
  const kit = createPaintKit();
  const put = (x: number, z: number, yaw: number, draw: () => void): void => kit.frame(x, ground(x, z), z, yaw, draw);
  put(-4.5, 34, 1.2, () => kit.frame(0, 0.18, 0, 0, () => drawBeachedBoat(kit, TEAL)));
  put(-3.6, 40, 1.5, () => kit.frame(0, 0.18, 0, 0, () => drawBeachedBoat(kit, CORAL)));
  parasol(kit, -10, ground(-10, 50), 50, CORAL);
  parasol(kit, -12, ground(-12, 68), 68, 0x3f9ed6);
  parasol(kit, -8, ground(-8, 81), 81, YELLOW);
  sandcastle(kit, -5.5, ground(-5.5, 60) - 0.03, 60);
  // 떠내려온 나무.
  put(-3, 73, 0.5, () => {
    kit.cylinder(0xcfae86, [0, 0.16, 0], 0.13, 0.22, 3.4, 7, [0, 0, Math.PI / 2]);
    kit.rod(0xcfae86, [0.6, 0.2, 0], [1.2, 0.85, 0.35], 0.08, 5);
    kit.rod(0xcfae86, [-0.4, 0.2, 0], [-0.7, 0.62, -0.4], 0.06, 5);
  });
  dryingNet(kit, -16, ground(-16, 36), 36, 0.5, 4.2);
  for (let i = 0; i < 26; i += 1) {
    const z = 27 + hash(i, 51) * 72;
    for (let x = -30; x < 20; x += 0.5) {
      if (shoreDistance(x, z) < -1.4 - hash(i, 53) * 5) continue;
      if (i % 3 === 0) starfish(kit, x, ground(x, z), z, i, [CORAL, YELLOW, 0xf49ab0][i % 9 / 3]!);
      else kit.ball([0xfff0e2, 0xf7c9b8, 0xe9d3f0][i % 3]!, [x, ground(x, z) + 0.04, z], [0.24, 0.13, 0.19], 6, [0, i, 0.3]);
      break;
    }
  }
  let planted = 0;
  for (let i = 0; planted < 130 && i < 900; i += 1) {
    const x = -44 + hash(i, 61) * 58;
    const z = -128 + hash(i, 63) * 250;
    const inland = -shoreDistance(x, z);
    if (inland < 7.5 || inland > 19 || (z > -58 && z < -4) || Math.hypot(x, z) > 124) continue;
    if (z < -62 && z > -110 && x > -28) continue;
    duneGrass(kit, x, ground(x, z), z, hash(i, 67));
    planted += 1;
  }
  return kit.build();
}
