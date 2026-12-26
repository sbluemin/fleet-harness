import { createInstancedBucketBuilder, type InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionMaterialPalette } from "../region-contract.js";

const shade = { castShadow: true, receiveShadow: true };
const cream = 0xffedbf;
const brick = 0xff3921;
const timber = 0x693529;
const teal = 0x147e8b;
const slate = 0x294365;
export const HUB_HEIGHT = 17;
export const HUB_OFFSET = 7.4;

function windowPane(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  b.addBox(m.accent, [0, 0, 0], [1.68, 1.95, 0.24], undefined, { color: timber });
  b.addBox(m.window, [0, 0, 0.13], [1.39, 1.66, 0.1]);
  b.addBox(m.accent, [0, 0, 0.21], [1.45, 0.12, 0.1], undefined, { color: cream });
  b.addBox(m.accent, [0, 0, 0.21], [0.12, 1.66, 0.1], undefined, { color: cream });
  b.addBox(m.accent, [0, -1, 0.12], [1.95, 0.19, 0.48], undefined, { color: cream });
}

export function addMill(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  b.addCylinder(m.accent, [0, 9, 0], [11.2, 18.4, 11.2], undefined, { ...shade, tapered: true, color: cream });
  b.addCone(near ? m.roof : m.accent, [0, 21, 0], [11.9, 6, 11.9], undefined, { ...shade, color: teal });
  b.addBox(m.accent, [0, HUB_HEIGHT, 4.9], [1.2, 1.2, 4.8], undefined, { ...shade, color: timber });
  if (!near) {
    // Reuse the tower and spar batches for the gallery and roof trim.
    const band = (y: number, width: number, height: number, color: number) =>
      b.addCylinder(m.accent, [0, y, 0], [width, height, width], undefined, { ...shade, color, tapered: true });
    band(7.6, 14, 0.92, timber);
    band(16.8, 9.4, 1.9, brick);
    band(17.96, 11.6, 0.62, timber);
    b.addBox(m.accent, [0, 24.96, 0], [0.15, 2.5, 0.15], undefined, { ...shade, color: timber });
    b.addBox(m.accent, [1.19, 25.42, 0], [2.4, 1.15, 0.12], [0, 0, -0.1], { ...shade, color: brick });
    b.addBox(m.accent, [0, 2.09, 5.4], [3.35, 4.26, 0.95], undefined, { ...shade, color: teal });
    return;
  }

  b.addCylinder(m.stone, [0, 0.63, 0], [11.7, 1.65, 11.7], undefined, shade);
  b.addCylinder(m.accent, [0, 17.96, 0], [11.6, 0.62, 11.6], undefined, { ...shade, color: timber });
  b.addCylinder(m.accent, [0, 16.8, 0], [8.72, 1.9, 8.72], undefined, { ...shade, color: brick });
  b.addSphere(m.accent, [0, 24, 0], [1.08, 1.12, 1.08], undefined, { color: 0xffb008 });
  b.addBox(m.accent, [0, 24.96, 0], [0.15, 2.5, 0.15], undefined, { color: timber });
  b.addBox(m.accent, [1.19, 25.42, 0], [2.4, 1.15, 0.12], [0, 0, -0.1], { color: brick });

  // The gallery sits inside the path swept by the sails.
  b.addCylinder(m.wood, [0, 7.5, 0], [13.7, 0.46, 13.7], undefined, shade);
  for (let i = 0; i < 10; i++) {
    b.withFrame(0, 0, 0, i * Math.PI / 5, 1, () => {
      b.addBox(m.timber, [0, 8.32, 6.32], [0.2, 1.6, 0.2]);
      b.addBox(m.timber, [0, 6.46, 5.47], [0.38, 2.42, 0.35], [0.72, 0, 0]);
      b.withFrame(0, 0, 0, Math.PI / 10, 1, () => {
        for (const y of [8.28, 9]) b.addBox(m.timber, [0, y, 6.01], [4, 0.16, 0.16]);
        if (i % 2 === 0) b.withFrame(0, 12.3, 4.34, 0, 1, () => windowPane(b, m));
        if (i === 2 || i === 7) b.withFrame(0, 3.8, 5.12, 0, 1, () => windowPane(b, m));
      });
    });
  }
  b.addBox(m.accent, [0, 2.09, 5.4], [3.35, 4.26, 0.95], undefined, { ...shade, color: timber });
  b.addBox(m.accent, [0, 1.89, 5.9], [2.7, 3.87, 0.17], undefined, { ...shade, color: teal });
  for (const y of [0.55, 3.24]) b.addBox(m.timber, [0, y, 6.05], [2.65, 0.18, 0.12]);
  for (const side of [-1, 1]) b.addBox(m.lanternGlass, [side * 1.95, 3.05, 5.16], [0.42, 0.73, 0.55]);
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
    panel(1.46, 12.3, 0, 2.82, 0.75, 0.14, brick);
    panel(2.91, 8.88, 0, 0.16, 8.73, 0.18, timber);
    if (!near) continue;
    for (let j = 0; j <= 6; j++) panel(1.45, 4.66 + j * 1.41, 0.04, 3.25, 0.13, 0.19, timber);
    panel(1.47, 8.88, 0, 0.09, 8.4, 0.14, 0xd1945d);
  }
  if (near) {
    b.addCylinder(m.accent, [0, 0, 0.12], [2.72, 1.2, 2.72], [Math.PI / 2, 0, 0], { ...shade, color: brick });
    b.addSphere(m.accent, [0, 0, 0.75], [1.73, 1.73, 1.08], undefined, { color: 0xffbe1c });
  }
}

export function createRotor(m: RegionMaterialPalette) {
  const b = createInstancedBucketBuilder();
  addSails(b, m, true);
  return b.build("sunflower-sails");
}

export function addBarn(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  b.addBox(m.accent, [0, 3, 0], [14, 7.4, 14], undefined, { ...shade, color: brick });
  for (const side of [-1, 1]) {
    const pitch = -side * Math.atan2(4.8, 7.7);
    b.addBox(near ? m.roof : m.accent, [side * 3.8, 8.68, 0], [9.25, 0.52, 15.7], [0, 0, pitch], { ...shade, color: slate });
    if (!near) continue;
    for (const end of [-1, 1]) {
      b.addBox(m.accent, [side * 3.8, 8.6, end * 7.87], [9.36, 0.65, 0.22], [0, 0, pitch], { ...shade, color: cream });
      b.addBox(m.accent, [side * 6.94, 3.08, end * 6.94], [0.46, 6.56, 0.46], undefined, { ...shade, color: cream });
    }
    b.withFrame(0, 0, 0, side * Math.PI / 2, 1, () => {
      for (const x of [-4.5, 0, 4.5]) b.withFrame(x, 3.5, 7.1, 0, 1.25, () => windowPane(b, m));
    });
  }
  b.add("gableWall", m.accent, [0, 6.5, 0], [14, 4.38, 14], undefined, { ...shade, color: brick });
  if (!near) return;
  for (const yaw of [0, Math.PI]) b.withFrame(0, 0, 0, yaw, 1, () => {
    for (let i = -8; i <= 8; i++) {
      const x = i * 0.78;
      b.addBox(m.accent, [x, 3.1, 7], [0.12, 6.3, 0.18], undefined, { ...shade, color: 0xcf1c13 });
      b.addBox(m.accent, [7, 3.1, x], [0.18, 6.3, 0.12], undefined, { ...shade, color: 0xcf1c13 });
    }
    b.addBox(m.accent, [0, 6.34, 7.11], [14.1, 0.42, 0.28], undefined, { ...shade, color: cream });
    b.withFrame(0, 8.04, 7.06, 0, 1.08, () => windowPane(b, m));
    b.addBox(m.accent, [0, 2.55, 7.16], [6.58, 5.25, 0.23], undefined, { ...shade, color: 0xe82515 });
    for (const x of [-3.28, 0, 3.28]) b.addBox(m.accent, [x, 2.56, 7.34], [0.28, 5.16, 0.19], undefined, { ...shade, color: cream });
    for (const y of [0.24, 5]) b.addBox(m.accent, [0, y, 7.34], [6.89, 0.31, 0.22], undefined, { ...shade, color: cream });
    for (const side of [-1, 1]) {
      b.addBox(m.accent, [0, 2.61, 7.35], [7.81, 0.26, 0.12], [0, 0, side * 0.63], { ...shade, color: cream });
      b.addBox(m.lanternGlass, [side * 4.04, 4.2, 7.25], [0.56, 0.88, 0.46]);
      b.addBox(m.timber, [side * 4.04, 4.72, 7.28], [0.81, 0.18, 0.66]);
    }
  });
  b.addBox(m.accent, [0, 11.59, 0], [2.08, 1.82, 2.08], undefined, { ...shade, color: cream });
  b.addCone(m.roof, [0, 13.25, 0], [3.57, 1.74, 3.57], undefined, { ...shade, color: teal });
}

export function addSilo(b: InstancedBucketBuilder, m: RegionMaterialPalette, near: boolean): void {
  b.addCylinder(m.accent, [0, 6.4, 0], [6.6, 13.6, 6.6], undefined, { ...shade, color: 0xc4d7ce, tapered: !near });
  b.addCone(near ? m.roof : m.accent, [0, 14.43, 0], [7.48, 2.6, 7.48], undefined, { ...shade, color: brick });
  if (!near) return;
  for (let i = 0; i <= 6; i++) b.addCylinder(m.accent, [0, 0.54 + i * 2.06, 0], [6.75, 0.18, 6.75], undefined, { ...shade, color: slate });
  for (const x of [-0.58, 0.58]) b.addBox(m.timber, [x, 6.88, 3.48], [0.14, 13.67, 0.18]);
  for (let i = 0; i < 23; i++) b.addBox(m.timber, [0, 0.52 + i * 0.58, 3.48], [1.22, 0.13, 0.13]);
}
