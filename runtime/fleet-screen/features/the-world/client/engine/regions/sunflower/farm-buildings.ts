import { createInstancedBucketBuilder, type InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionMaterialPalette } from "../region-contract.js";

const shade = { castShadow: true, receiveShadow: true };
const cream = 0xffefc9;
const brick = 0xf34836;
const timber = 0x753d32;
const teal = 0x25aeab;
const slate = 0x2b647d;
const gold = 0xffbc27;
const barnTiles = [0x4191a9, 0x39819b, 0x3689a3, 0x388598];
export const HUB_HEIGHT = 17;
export const HUB_OFFSET = 7.4;

function windowPane(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  b.addCylinder(m.accent, [0, 0, 0], [2.15, 0.38, 2.15], [Math.PI / 2, 0, 0], { ...shade, color: timber });
  b.addCylinder(m.window, [0, 0, 0.18], [1.76, 0.19, 1.76], [Math.PI / 2, 0, 0]);
  b.addBox(m.accent, [0, 0, 0.32], [1.8, 0.13, 0.1], undefined, { color: timber });
  b.addBox(m.accent, [0, 0, 0.33], [0.13, 1.78, 0.1], undefined, { color: timber });
  b.addBox(m.accent, [0, -1, 0.12], [2.18, 0.24, 0.58], undefined, { color: timber });
  for (const side of [-1, 1]) {
    b.addBox(m.accent, [side * 1.3, -0.22, 0.08], [0.48, 1.55, 0.23], [0, side * 0.2, 0], { color: teal });
  }
}

// Both distances use the same flared eaves and stepped cap. Only the near tiles need the snow shader.
function cap(
  b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean,
  y: number, width: number, height: number, colors: readonly [number, number, number],
): void {
  const roof = near ? m.roof : m.accent;
  b.addCylinder(roof, [0, y + height * 0.13, 0], [width, height * 0.26, width], undefined, { ...shade, color: colors[0], tapered: true });
  b.addCylinder(roof, [0, y + height * 0.39, 0], [width * 0.78, height * 0.28, width * 0.78], undefined, { ...shade, color: colors[1], tapered: true });
  b.addCone(roof, [0, y + height * 0.76, 0], [width * 0.62, height * 0.48, width * 0.62], undefined, { ...shade, color: colors[2] });
}

export function addMill(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  b.addCylinder(m.accent, [0, 9, 0], [11.2, 18.4, 11.2], undefined, { ...shade, tapered: true, color: cream });
  const band = (y: number, width: number, height: number, color: number) =>
    b.addCylinder(m.accent, [0, y, 0], [width, height, width], undefined, { ...shade, color });
  band(0.63, 11.7, 1.65, 0xb8876b);
  band(7.5, 13.7, 0.64, timber);
  band(16.8, 8.94, 1.9, brick);
  band(17.96, 11.6, 0.62, timber);
  cap(b, m, near, 18.22, 12, 5.78, [0x1d9295, teal, 0x36beb3]);
  b.addBox(m.accent, [0, HUB_HEIGHT, 4.9], [1.2, 1.2, 4.8], undefined, { ...shade, color: timber });
  b.addBox(m.accent, [0, 24.96, 0], [0.18, 2.5, 0.18], undefined, { ...shade, color: timber });
  b.addBox(m.accent, [1.19, 25.42, 0], [2.4, 1.15, 0.12], [0, 0, -0.1], { ...shade, color: brick });
  b.addBox(m.accent, [0, 2.09, 5.4], [3.35, 4.26, 0.95], undefined, { ...shade, color: timber });
  b.addBox(m.accent, [0, 1.89, 5.9], [2.7, 3.87, 0.17], undefined, { ...shade, color: teal });
  if (!near) return;
  b.addSphere(m.accent, [0, 24, 0], [1.12, 1.12, 1.12], undefined, { color: gold, low: true });
  band(7.74, 13.81, 0.17, 0xdf9355);
  band(15.87, 9.21, 0.29, gold);
  band(18.18, 11.91, 0.22, 0xffd275);

  // The gallery and its brackets follow the ten faces of the tower, inside the path swept by the sails.
  for (let i = 0; i < 10; i++) {
    b.withFrame(0, 0, 0, i * Math.PI / 5, 1, () => {
      b.addBox(m.timber, [0, 8.42, 6.32], [0.23, 1.67, 0.23]);
      b.addBox(m.timber, [0, 6.46, 5.47], [0.38, 2.42, 0.35], [0.72, 0, 0]);
      b.withFrame(0, 0, 0, Math.PI / 10, 1, () => {
        for (const y of [8.28, 9]) b.addBox(m.timber, [0, y, 6.01], [4, 0.19, 0.19]);
        if (i % 2 === 0) b.withFrame(0, 12.3, 4.34, 0, 1, () => windowPane(b, m));
        if (i === 2 || i === 7) b.withFrame(0, 3.8, 5.12, 0, 1, () => windowPane(b, m));

        // Stagger the warm stone joints and let a few bricks show through the limewash.
        for (const side of [-1, 1]) {
          const stone = (i + side) % 3 === 0 ? 0xecba87 : 0xe5a77c;
          b.addBox(m.accent, [side * 0.9, 1.08, 5.55], [1.72, 0.65, 0.21], undefined, { color: stone });
        }
        b.addBox(m.accent, [0, 0.34, 5.54], [3.49, 0.69, 0.2], undefined, { color: i % 2 ? 0xc68865 : 0xd99b73 });
        const y = i % 2 ? 10.54 : 14.68;
        const z = (5.6 - (y + 0.2) * 1.568 / 18.4) * Math.cos(Math.PI / 10);
        b.addBox(m.accent, [0.5, y, z], [0.94, 0.38, 0.16], undefined, { color: 0xf2c28c });
        b.addBox(m.accent, [-0.14, y + 0.42, z - 0.03], [0.7, 0.34, 0.14], undefined, { color: 0xffd6a3 });
      });
    });
  }
  for (const x of [-0.72, 0, 0.72]) b.addBox(m.accent, [x, 2.26, 5.99], [0.055, 4.46, 0.05], undefined, { color: 0x166f74 });
  for (const y of [0.55, 3.24]) b.addBox(m.timber, [0, y, 6.05], [2.65, 0.18, 0.12]);
  b.addCylinder(m.accent, [0, 4.12, 5.33], [3.35, 1.07, 3.35], [Math.PI / 2, 0, 0], { ...shade, color: timber });
  b.addCylinder(m.accent, [0, 3.83, 5.91], [2.7, 0.14, 2.7], [Math.PI / 2, 0, 0], { ...shade, color: teal });
  b.addSphere(m.accent, [0.88, 1.8, 6.03], [0.4, 0.4, 0.4], undefined, { color: gold, low: true });
  for (const side of [-1, 1]) {
    b.addBox(m.lanternGlass, [side * 1.95, 3.05, 5.16], [0.42, 0.73, 0.55]);
    b.addBox(m.timber, [side * 1.95, 3.46, 4.93], [0.56, 0.18, 1.08]);
  }
}

// Each canvas is laced along one edge of the spar. The whole set rotates as a
// single group around the axle, without rewriting the instance buffers.
export function addSails(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  for (let i = 0; i < 4; i++) {
    const angle = i * Math.PI / 2 + (near ? 0 : Math.PI / 4);
    const panel = (x: number, y: number, z: number, w: number, h: number, d: number, color: number): void => {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      b.addBox(m.accent, [x * c - y * s, x * s + y * c, z], [w, h, d], [0, 0, angle], { ...shade, color });
    };
    panel(0, 6.6, 0, 0.42, 13.5, 0.39, timber);
    panel(1.46, 8.88, -0.11, 2.82, 8.38, 0.14, 0xfff6d4);
    panel(1.46, 12.3, 0, 2.82, 0.86, 0.14, brick);
    panel(2.91, 8.88, 0, 0.16, 8.73, 0.18, timber);
    if (!near) continue;
    panel(1.46, 11.51, 0, 2.82, 0.32, 0.14, gold);
    for (let j = 0; j <= 6; j++) panel(1.45, 4.66 + j * 1.41, 0.04, 3.25, 0.13, 0.19, timber);
    panel(1.47, 8.88, 0, 0.09, 8.4, 0.14, 0xd1945d);
  }
  b.addCylinder(m.accent, [0, 0, 0.12], [2.72, 1.2, 2.72], [Math.PI / 2, 0, 0], { ...shade, color: gold });
  if (near) {
    for (let i = 0; i < 10; i++) {
      const a = i * Math.PI / 5;
      b.addSphere(m.accent, [-Math.sin(a), Math.cos(a), 0.76], [0.71, 1.54, 0.58], [0, 0, a], { low: true, color: i % 2 ? gold : 0xffdb46 });
    }
    b.addSphere(m.accent, [0, 0, 0.85], [1.59, 1.59, 1.08], undefined, { low: true, color: timber });
  }
}

export function createRotor(m: RegionMaterialPalette) {
  const b = createInstancedBucketBuilder();
  addSails(b, m, true);
  return b.build("sunflower-sails");
}

function barnRoof(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  // Fill the gable with clapboards. Their ends tuck under the same curved roof at both distances.
  const roof = near ? m.roof : m.accent;
  const rise = (t: number) => 6.48 + 2.9 * t + 1.7 * t * t;
  for (let i = 0; i < 6; i++) {
    const x = 7.8 - 1.3 * (i + 0.5);
    const lo = rise(i / 6);
    const hi = rise((i + 1) / 6);
    const len = Math.hypot(1.3, hi - lo) + 0.22;
    const y = (lo + hi) / 2;
    b.addBox(m.accent, [0, y, 0], [2 * x, hi - lo + 0.02, 14.04 + i * 0.02], undefined, { ...shade, color: i % 2 ? brick : 0xe03b2e });
    for (const side of [-1, 1]) {
      const pitch = -side * Math.atan2(hi - lo, 1.3);
      b.addBox(roof, [side * x, y, 0], [len, 0.88, 15.7], [0, 0, pitch], { ...shade, color: near ? slate : 0x388598 });
      if (near) {
        // Lay the tiles along the roof normal with a lip over the course below.
        const tx = side * x - Math.sin(pitch) * 0.45;
        const ty = y + Math.cos(pitch) * 0.45;
        for (let j = 0; j < 10; j++) {
          const color = barnTiles[(i + j * 3) % barnTiles.length]!;
          const z = (j - 4.5) * 1.57;
          b.addBox(roof, [tx, ty, z], [len - 0.17, 0.23, 1.55], [0, 0, pitch], { ...shade, color });
          if (i === 0) {
            b.addCylinder(m.accent, [side * 8, 6.88, z], [0.53, 1.54, 0.53], [Math.PI / 2, 0, 0], { ...shade, color });
          }
        }
      }
      for (const end of [-1, 1]) {
        b.addBox(m.accent, [side * x, y - 0.03, end * (7.87 + i * 0.02)], [len, 0.91, 0.24], [0, 0, pitch], { ...shade, color: cream });
      }
    }
  }
  b.addCylinder(m.accent, [0, 11.22, 0], [0.93, 16.42, 0.93], [Math.PI / 2, 0, 0], { ...shade, color: slate });
  if (near) {
    for (const end of [-1, 1]) {
      b.addCylinder(m.accent, [0, 11.22, end * 8.21], [0.7, 0.23, 0.7], [Math.PI / 2, 0, 0], { ...shade, color: gold });
    }
  }
  b.addBox(m.accent, [0, 11.9, 0], [2.24, 1.7, 2.24], undefined, { ...shade, color: cream });
  b.addCone(roof, [0, 13.49, 0], [3.93, 1.82, 3.93], undefined, { ...shade, color: teal });
}

export function addBarn(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  b.addBox(m.accent, [0, 3, 0], [14, 7.4, 14], undefined, { ...shade, color: brick });
  barnRoof(b, m, near);
  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      b.addBox(m.accent, [side * 6.94, 3.08, end * 6.94], [0.46, 6.56, 0.46], undefined, { ...shade, color: cream });
    }
    if (!near) continue;
    b.withFrame(0, 0, 0, side * Math.PI / 2, 1, () => {
      for (const x of [-4.5, 0, 4.5]) b.withFrame(x, 3.5, 7.1, 0, 1.25, () => windowPane(b, m));
    });
  }
  for (const yaw of [0, Math.PI]) b.withFrame(0, 0, 0, yaw, 1, () => {
    b.addBox(m.accent, [0, 6.15, 7.11], [14.1, 0.42, 0.28], undefined, { ...shade, color: cream });
    b.addBox(m.accent, [0, 2.55, 7.16], [6.58, 5.25, 0.23], undefined, { ...shade, color: 0xbf3029 });
    for (const side of [-1, 1]) {
      b.addBox(m.accent, [0, 2.61, 7.33 + side * 0.016], [7.81, 0.33, 0.12], [0, 0, side * 0.63], { ...shade, color: cream });
    }
    if (!near) return;
    for (let i = -8; i <= 8; i++) {
      const x = i * 0.78;
      const color = i % 2 ? 0xe6392d : 0xff6042;
      b.addBox(m.accent, [x, 3.1, 7], [0.72, 6.3, 0.18], undefined, { ...shade, color });
      b.addBox(m.accent, [7, 3.1, x], [0.18, 6.3, 0.72], undefined, { ...shade, color });
    }
    b.withFrame(0, 8.04, 7.17, 0, 1.08, () => windowPane(b, m));
    for (const y of [11.94, 12.27]) b.addBox(m.timber, [0, y, 1.14], [1.54, 0.18, 0.12]);
    for (const x of [-3.28, 0, 3.28]) b.addBox(m.accent, [x, 2.56, 7.34], [0.28, 5.16, 0.19], undefined, { color: cream });
    for (const y of [0.24, 5]) b.addBox(m.accent, [0, y, 7.34], [6.89, 0.31, 0.22], undefined, { color: cream });
    for (const side of [-1, 1]) {
      b.addBox(m.lanternGlass, [side * 4.04, 4.2, 7.25], [0.56, 0.88, 0.46]);
      b.addBox(m.timber, [side * 4.04, 4.72, 7.28], [0.81, 0.18, 0.66]);
    }
  });
}

export function addSilo(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  b.addCylinder(m.accent, [0, 6.4, 0], [6.6, 13.6, 6.6], undefined, { ...shade, color: 0xabe0ce });
  cap(b, m, near, 13.1, 7.48, 1.96, [0xd93c31, brick, 0xff6241]);
  b.addCylinder(m.accent, [0, 14.9, 0], [1.22, 0.73, 1.22], undefined, { ...shade, color: cream });
  b.addCone(near ? m.roof : m.accent, [0, 15.47, 0], [2.13, 0.64, 2.13], undefined, { ...shade, color: brick });
  for (let i = 0; i <= 6; i++) {
    if (!near && i % 2) continue;
    b.addCylinder(m.accent, [0, 0.54 + i * 2.06, 0], [6.83, 0.31, 6.83], undefined, { ...shade, color: i === 6 ? gold : slate });
  }
  if (!near) return;
  for (let i = 0; i < 10; i++) {
    b.withFrame(0, 0, 0, i * Math.PI / 5, 1, () => {
      b.addBox(m.accent, [0, 6.6, 3.26], [0.21, 12.62, 0.15], undefined, { color: 0xf0f4cd });
    });
  }
  for (const x of [-0.58, 0.58]) b.addBox(m.timber, [x, 6.88, 3.48], [0.17, 13.67, 0.18]);
  for (let i = 0; i < 23; i++) b.addBox(m.timber, [0, 0.52 + i * 0.58, 3.48], [1.22, 0.13, 0.13]);
}
