import { BoxGeometry } from "three";
import { GLOW, type PaintKit, type Vec3 } from "../harbor/harbor-paint.js";
import { BANK, DECK, HALF_WIDTH, HALL, PIER, WATER, centerV, columns, deckY, lamps, noise } from "./marsh-layout.js";

const BEAM = 0x733e27;
const GOLD = 0xffb647;
const TEAL = 0x167879;
const ROOF = 0x234c70;
const PLANKS = [0xd88c4a, 0xe6a15b, 0xc47a43, 0xd99654];

function ringPoint(i: number, radius: number, y: number): Vec3 {
  const a = (i + 0.5) * Math.PI / 4;
  return [HALL.u + Math.cos(a) * radius, y, HALL.v + Math.sin(a) * radius];
}

/** Keep the octagonal pavilion and the stringers in view during the approach. */
export function skyline(kit: PaintKit): void {
  for (let u = -BANK; u < BANK; u += 2) {
    const dv = centerV(u + 2) - centerV(u);
    kit.box(BEAM, [u + 1, deckY(u + 1) - 0.34, centerV(u + 1)],
      [Math.hypot(2, dv) + 0.4, 0.32, 4.55], [0, -Math.atan2(dv, 2), 0]);
  }
  kit.box(BEAM, [PIER.u, DECK - 0.34, 17], [5.6, 0.32, 11.8]);
  kit.box(BEAM, [HALL.u, DECK - 0.34, HALL.v], [13.8, 0.32, 13.8]);
  for (const { u, v } of columns) kit.cylinder(0xa64828, [u, 3.5, v], 0.24, 0.34, 7.2, 8);

  kit.frame(HALL.u, 0, HALL.v, Math.PI / 8, () => {
    kit.cylinder(BEAM, [0, 6.9, 0], 8.95, 7.4, 0.55, 8);
    kit.cylinder(GOLD, [0, 7.22, 0], 9.1, 9, 0.13, 8);
    kit.cylinder(TEAL, [0, 7.65, 0], 5.6, 9.1, 0.75, 8);
    kit.cylinder(ROOF, [0, 8.88, 0], 2.6, 5.6, 1.72, 8);
    kit.cylinder(BEAM, [0, 10.15, 0], 2.3, 2.6, 0.85, 8);
    kit.cylinder(GOLD, [0, 10.62, 0], 4.15, 3.8, 0.16, 8);
    kit.cylinder(TEAL, [0, 11.12, 0], 2.35, 4.15, 0.84, 8);
    kit.cone(ROOF, [0, 12.64, 0], 2.35, 2.2, 8);
    kit.ball(GOLD, [0, 13.7, 0], [1, 1.35, 1]);
    kit.cone(GOLD, [0, 14.55, 0], 0.25, 1.55, 6);
  });
}

function lantern(kit: PaintKit, u: number, y: number, v: number): void {
  kit.cylinder(BEAM, [u, y - 0.54, v], 0.39, 0.26, 0.2, 8);
  kit.ball(0xff962e, [u, y, v], [0.84, 1.07, 0.84], 10, undefined, GLOW);
  kit.cylinder(GOLD, [u, y + 0.47, v], 0.3, 0.36, 0.13);
  kit.cone(ROOF, [u, y + 0.68, v], 0.58, 0.34, 8);
  kit.ball(GOLD, [u, y + 0.86, v], [0.18, 0.24, 0.18], 6);
}

function pavilion(kit: PaintKit): void {
  columns.forEach(({ u, v, angle }, i) => {
    for (const y of [1.25, 6.26]) kit.cylinder(TEAL, [u, y, v], 0.46, 0.46, 0.42);
    for (const y of [1.51, 5.99]) kit.cylinder(GOLD, [u, y, v], 0.4, 0.4, 0.1);
    kit.rod(BEAM, ringPoint(i, 5.9, 6.41), ringPoint(i + 1, 5.9, 6.41), 0.25, 8);
    kit.rod(BEAM, [u, 5.3, v], ringPoint(i, 7.65, 6.8), 0.17);
    kit.rod(TEAL, ringPoint(i, 2.5, 9.83), ringPoint(i, 5.6, 8.1), 0.18);
    kit.rod(TEAL, ringPoint(i, 5.6, 8.1), ringPoint(i, 9.25, 7.37), 0.18);
    kit.rod(GOLD, ringPoint(i, 9.15, 7.37), ringPoint(i, 9.95, 7.92), 0.14);
    const [x, , z] = ringPoint(i, 8.25, 0);
    kit.rod(BEAM, [x, 6.97, z], [x, 6.04, z], 0.04);
    lantern(kit, x, 5.42, z);
    kit.box(0xd03924, [x, 4.49, z], [0.11, 0.72, 0.11], [0, -angle, 0]);
    if (i === 3 || i === 7) return;
    for (const y of [1.48, 2.23]) kit.rod(BEAM, ringPoint(i, 5.9, y), ringPoint(i + 1, 5.9, y), 0.1);
    for (let j = 1; j < 7; j++) {
      const next = columns[(i + 1) % 8]!;
      kit.box(0xab5928, [u + (next.u - u) * j / 7, 1.85, v + (next.v - v) * j / 7], [0.1, 0.74, 0.1]);
    }
  });
  kit.rod(BEAM, [HALL.u, 6.94, HALL.v], [HALL.u, 5.65, HALL.v], 0.06);
  lantern(kit, HALL.u, 5.1, HALL.v);
}

// Bend both ends of each plank onto the exact same curve as the walking surface.
function planks(kit: PaintKit): void {
  for (let i = 0; i < 4 * BANK; i++) {
    const u = -BANK + (i + 0.5) / 2;
    const width = Math.abs(u - HALL.u) < HALL.half ? HALL.half : HALF_WIDTH;
    const plank = new BoxGeometry(0.484, 0.2, 2 * width + noise(i, 20) * 0.08);
    const p = plank.getAttribute("position");
    for (let j = 0; j < p.count; j++) {
      const x = u + p.getX(j);
      p.setXYZ(j, x, deckY(x) + p.getY(j) - 0.1, centerV(x) + p.getZ(j));
    }
    plank.computeVertexNormals();
    kit.geometry(plank, PLANKS[Math.floor(noise(i, 14) * PLANKS.length)]!);
    for (const side of [-1, 1]) {
      kit.cylinder(0x744125, [u, deckY(u), centerV(u) + side * (width - 0.48)], 0.048, 0.048, 0.018, 5);
    }
  }
  const start = centerV(PIER.u) + HALF_WIDTH;
  const step = (PIER.end - start) / 21;
  for (let i = 0; i < 21; i++) {
    kit.box(PLANKS[i % 4]!, [PIER.u, DECK - 0.1, start + step * (i + 0.5)], [PIER.half * 2, 0.2, step - 0.018]);
  }
}

function bollard(kit: PaintKit, u: number, v: number, top: number): void {
  kit.cylinder(BEAM, [u, top / 2, v], 0.19, 0.24, top);
  kit.cylinder(0xffc080, [u, top, v], 0.2, 0.2, 0.08);
  kit.cylinder(0xe6b064, [u, top - 0.19, v], 0.21, 0.21, 0.15);
}

export function boardwalk(kit: PaintKit): void {
  planks(kit);
  pavilion(kit);
  for (const side of [-1, 1]) {
    let last: Vec3 | undefined;
    for (let u = -51; u <= 51; u += 3) {
      if (Math.abs(u - HALL.u) < 8 || (side > 0 && Math.abs(u - PIER.u) < 4)) {
        last = undefined;
        continue;
      }
      const v = centerV(u) + side * (HALF_WIDTH - 0.16);
      const top = deckY(u) + 1.06;
      const isLamp = lamps.some((l) => l.u === u && l.v === v);
      if (!isLamp) bollard(kit, u, v, top);
      const end: Vec3 = [u, top - 0.2, v];
      if (last) {
        const mid: Vec3 = [u - 1.5, (last[1] + end[1]) / 2 - 0.25, (v + last[2]) / 2];
        kit.rod(0xf0bd74, last, mid, 0.05);
        kit.rod(0xf0bd74, mid, end, 0.05);
      }
      last = end;
    }
    for (const v of [14, 18, 22.7]) {
      if (side < 0 && v === 22.7) continue;
      bollard(kit, PIER.u + side * 2.8, v, 2);
    }
  }
  for (const { u, v } of lamps) {
    bollard(kit, u, v, deckY(u) + 1.72);
    lantern(kit, u, deckY(u) + 2.3, v);
  }
}

export function ferry(kit: PaintKit): void {
  // Keel, curved gunwales, two thwarts and a pair of oars.
  kit.frame(PIER.u, WATER, PIER.end + 1.86, 0, () => {
    const beam = (u: number): number => 1.32 * (1 - (u / 4.1) ** 2);
    for (let i = 0; i < 16; i++) {
      const u = (i - 7.5) * 0.5;
      const rise = 0.034 * u * u;
      kit.box(BEAM, [u, rise + 0.03, 0], [0.52, 0.32, beam(u) * 1.6], [0, 0, 0.068 * u]);
      for (const side of [-1, 1]) {
        const yaw = Math.atan(side * 0.157 * u);
        kit.box(0x99502c, [u, 0.35 + rise, side * beam(u) * 0.88], [0.64, 0.82, 0.22], [side * 0.27, yaw, 0.068 * u]);
        kit.box(TEAL, [u, 0.76 + rise, side * beam(u)], [0.63, 0.14, 0.24], [0, yaw, 0.068 * u]);
      }
    }
    for (const s of [-1, 1]) {
      kit.box(0xe4a35a, [s * 1.5, 0.64, 0], [0.62, 0.12, 2.13]);
      kit.rod(0xf2be73, [-1.7, 0.85, 0.52 * s], [1.9, 0.85, 0.37 * s], 0.07);
      kit.box(0xf5b650, [2.21, 0.85, 0.37 * s], [0.88, 0.09, 0.32]);
      kit.rod(0xf6cb81, [s * 3, 1, -0.6], [s * 2.8, 1.48, -2.16], 0.055);
    }
  });
}
