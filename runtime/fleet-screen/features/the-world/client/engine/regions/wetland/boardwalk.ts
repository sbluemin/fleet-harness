import { ExtrudeGeometry, Shape, type Group } from "three";
import { GLOW, type PaintKit, type Vec3 } from "../harbor/harbor-paint.js";
import { POST_GRAIN, REED_ROPE, TIMBER, stamp } from "./marsh-materials.js";
import { BANK, DECK, HALF_WIDTH, HALL, JETTY, PIER, centerV, columns, deckY, jettyRootV, lamps, noise } from "./marsh-layout.js";

const BEAM = 0x733e27;
const POST = 0x8a5233;
const PLANKS = [0xc98d56, 0xdaa36a, 0xb27746, 0xcf965c, 0xa66f45];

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

function lantern(kit: PaintKit, model: Group, u: number, y: number, v: number, tassel: boolean): void {
  stamp(kit, model, "LanternPaper", [u, y, v], undefined, undefined, GLOW);
  stamp(kit, model, "LanternFrame", [u, y, v]);
  if (tassel) stamp(kit, model, "Tassel", [u, y - 0.65, v]);
}

function pavilion(kit: PaintKit, model: Group): void {
  for (let i = 0; i < columns.length; i++) {
    const [x, , z] = ringPoint(i, 8.25, 0);
    kit.rod(BEAM, [x, 6.97, z], [x, 6.5, z], 0.04);
    lantern(kit, model, x, 5.42, z, true);
  }
  kit.rod(BEAM, [HALL.u, 6.94, HALL.v], [HALL.u, 6.2, HALL.v], 0.06);
  lantern(kit, model, HALL.u, 5.1, HALL.v, true);
}

/** Eased upper edges catch the light and leave a dark seam between neighbours. */
function plankGeometry(width: number, length: number): ExtrudeGeometry {
  const w = width / 2;
  const plank = new ExtrudeGeometry(new Shape()
    .moveTo(-w, -0.1).lineTo(w, -0.1).lineTo(w, 0.065).lineTo(w - 0.035, 0.1).lineTo(0.035 - w, 0.1).lineTo(-w, 0.065),
  { depth: length, bevelEnabled: false });
  plank.translate(0, 0, -length / 2);
  return plank;
}

// Bend both ends of each plank onto the exact same curve as the walking surface.
function planks(kit: PaintKit): void {
  for (let i = 0; i < 4 * BANK; i++) {
    const u = -BANK + (i + 0.5) / 2;
    const width = Math.abs(u - HALL.u) < HALL.half ? HALL.half : HALF_WIDTH;
    const plank = plankGeometry(0.488, 2 * width + noise(i, 20) * 0.08);
    // Trim only the ends that meet the jetty. Leave the other ends uneven.
    const meetsJetty = Math.abs(u - JETTY.u) < JETTY.half + 0.25;
    const p = plank.getAttribute("position");
    for (let j = 0; j < p.count; j++) {
      const x = u + p.getX(j);
      const v = meetsJetty && p.getZ(j) < 0 ? jettyRootV(x) : centerV(x) + p.getZ(j);
      p.setXYZ(j, x, deckY(x) + p.getY(j) - 0.1, v);
    }
    plank.computeVertexNormals();
    kit.geometry(plank, PLANKS[Math.floor(noise(i, 14) * PLANKS.length)]!,
      undefined, undefined, undefined, TIMBER);
    for (const side of [-1, 1]) {
      kit.cylinder(0x4a3428, [u, deckY(u), centerV(u) + side * (width - 0.48)], 0.048, 0.048, 0.018, 5);
    }
  }
  const start = centerV(PIER.u) + HALF_WIDTH;
  const step = (PIER.end - start) / 21;
  for (let i = 0; i < 21; i++) {
    kit.geometry(plankGeometry(step - 0.012, PIER.half * 2), PLANKS[i % PLANKS.length]!,
      [PIER.u, DECK - 0.1, start + step * (i + 0.5)], [0, Math.PI / 2, 0], undefined, TIMBER);
  }
}

function bollard(kit: PaintKit, model: Group, u: number, v: number, top: number): void {
  // Both ends are buried in the water and cap. Spend their faces on a flared foot.
  kit.lathe(POST, [[0.23, 0], [0.23, 0.52], [0.19, top - 0.45]], 10, [u, 0, v], POST_GRAIN);
  stamp(kit, model, "BollardCap", [u, top, v], [0, u * 1.7, 0]);
}

export function boardwalk(kit: PaintKit): void {
  planks(kit);
}

/** Posts, twisted ropes and paper lanterns, placed once the model file is ready. */
export function fittings(kit: PaintKit, model: Group): void {
  pavilion(kit, model);
  for (const side of [-1, 1]) {
    let last: Vec3 | undefined;
    for (let u = -51; u <= 51; u += 3) {
      if (Math.abs(u - HALL.u) < 8 || (side > 0 && Math.abs(u - PIER.u) < 4)
        || (side < 0 && Math.abs(u - JETTY.u) < 3.6)) {
        last = undefined;
        continue;
      }
      const v = centerV(u) + side * (HALF_WIDTH - 0.16);
      const top = deckY(u) + 1.06;
      const isLamp = lamps.some((l) => l.u === u && l.v === v);
      if (!isLamp) bollard(kit, model, u, v, top);
      const end: Vec3 = [u, top - 0.22, v];
      if (last) {
        const [lu, ly, lv] = last;
        const run = Math.hypot(u - lu, v - lv);
        kit.frame(lu, ly, lv, -Math.atan2(v - lv, u - lu), () => {
          stamp(kit, model, "RopeSpan", [0, 0, 0], [0, 0, Math.atan2(end[1] - ly, run)], [Math.hypot(run, end[1] - ly) / 3, 1, 1], REED_ROPE);
        });
      }
      last = end;
    }
    for (const v of [14, 18, 22.7]) {
      if (side < 0 && v === 22.7) continue;
      bollard(kit, model, PIER.u + side * 2.8, v, 2);
    }
  }
  for (const { u, v } of lamps) {
    bollard(kit, model, u, v, deckY(u) + 1.72);
    lantern(kit, model, u, deckY(u) + 2.36, v, false);
  }
}
