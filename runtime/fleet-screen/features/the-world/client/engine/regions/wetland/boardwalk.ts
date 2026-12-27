import { BoxGeometry } from "three";
import { GLOW, type PaintKit, type Vec3 } from "../harbor/harbor-paint.js";
import { BANK, DECK, HALF_WIDTH, HALL, PIER, centerV, columns, deckY, lamps, noise } from "./marsh-layout.js";

const BEAM = 0x733e27;
const GOLD = 0xffb647;
const ROOF = 0x234c70;
const PLANKS = [0xd88c4a, 0xe6a15b, 0xc47a43, 0xd99654];

function ringPoint(i: number, radius: number, y: number): Vec3 {
  const a = (i + 0.5) * Math.PI / 4;
  return [HALL.u + Math.cos(a) * radius, y, HALL.v + Math.sin(a) * radius];
}

/** Keep the deck stringers in view during the approach. */
export function skyline(kit: PaintKit): void {
  for (let u = -BANK; u < BANK; u += 2) {
    const dv = centerV(u + 2) - centerV(u);
    kit.box(BEAM, [u + 1, deckY(u + 1) - 0.34, centerV(u + 1)],
      [Math.hypot(2, dv) + 0.4, 0.32, 4.55], [0, -Math.atan2(dv, 2), 0]);
  }
  kit.box(BEAM, [PIER.u, DECK - 0.34, 17], [5.6, 0.32, 11.8]);
  kit.box(BEAM, [HALL.u, DECK - 0.34, HALL.v], [13.8, 0.32, 13.8]);
}

function lantern(kit: PaintKit, u: number, y: number, v: number): void {
  kit.cylinder(BEAM, [u, y - 0.54, v], 0.39, 0.26, 0.2, 8);
  kit.ball(0xff962e, [u, y, v], [0.84, 1.07, 0.84], 10, undefined, GLOW);
  kit.cylinder(GOLD, [u, y + 0.47, v], 0.3, 0.36, 0.13);
  kit.cone(ROOF, [u, y + 0.68, v], 0.58, 0.34, 8);
  kit.ball(GOLD, [u, y + 0.86, v], [0.18, 0.24, 0.18], 6);
}

function pavilion(kit: PaintKit): void {
  columns.forEach(({ angle }, i) => {
    const [x, , z] = ringPoint(i, 8.25, 0);
    kit.rod(BEAM, [x, 6.97, z], [x, 6.04, z], 0.04);
    lantern(kit, x, 5.42, z);
    kit.box(0xd03924, [x, 4.49, z], [0.11, 0.72, 0.11], [0, -angle, 0]);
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
