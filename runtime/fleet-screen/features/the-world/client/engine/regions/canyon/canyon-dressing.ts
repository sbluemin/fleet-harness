import type { Group } from "three";
import { createInstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionStageContext } from "../region-contract.js";
import { BRIDGE_POSTS, BUSHES, CACTI, DEAD_TREES, LAMP_POSTS, MARKERS, PILLARS, coordRandom } from "./canyon-layout.js";
import { PLATEAU_Y } from "./canyon-shape.js";

const CACTUS_GREENS = [0x3fa45b, 0x4fb562, 0x2f9460];
const BUSH_TONES = [0x8fbf4d, 0xb7c74a, 0x6fae55];
const BLOSSOMS = [0xff5f9e, 0xffd23f, 0xff7a3d];

/** 선인장·덤불·등불 기둥. 모두 공유 재질 인스턴스다. */
export function buildDressing({ materials, groundHeight }: RegionStageContext): Group {
  const b = createInstancedBucketBuilder();
  const soft = { castShadow: false };

  for (const c of CACTI) {
    const color = CACTUS_GREENS[Math.floor(coordRandom(c.x, c.z, 5) * 3)]!;
    const blossom = BLOSSOMS[Math.floor(coordRandom(c.x, c.z, 6) * 3)]!;
    b.withFrame(c.x, groundHeight(c.x, c.z) - 0.08, c.z, c.turn, c.size, () => {
      b.addCylinder(materials.accent, [0, 1.15, 0], [0.72, 2.3, 0.72], undefined, { color });
      b.addSphere(materials.accent, [0, 2.3, 0], [0.72, 0.72, 0.72], undefined, { color });
      for (const side of [1, -1]) {
        const y = side > 0 ? 1.15 : 1.5;
        b.addSphere(materials.accent, [side * 0.62, y, 0], [0.78, 0.42, 0.42], undefined, { color, ...soft });
        b.addCylinder(materials.accent, [side * 0.84, y + 0.42, 0], [0.4, 0.84, 0.4], undefined, { color });
        b.addSphere(materials.accent, [side * 0.84, y + 0.84, 0], [0.4, 0.44, 0.4], undefined, { color, ...soft });
      }
      b.addSphere(materials.accent, [0.06, 2.7, 0.04], [0.34, 0.22, 0.34], undefined, { color: blossom, ...soft });
    });
  }

  for (const bush of BUSHES) {
    const color = BUSH_TONES[Math.floor(coordRandom(bush.x, bush.z, 5) * 3)]!;
    const y = groundHeight(bush.x, bush.z);
    const s = bush.size;
    b.add("bushBloom", materials.foliage, [bush.x, y + 0.26 * s, bush.z], [1.25 * s, 0.86 * s, 1.15 * s], [0, bush.turn, 0], { color, ...soft });
    if (coordRandom(bush.x, bush.z, 7) < 0.55) {
      const petal = BLOSSOMS[Math.floor(coordRandom(bush.x, bush.z, 8) * 3)]!;
      for (let i = 0; i < 4; i += 1) {
        const a = bush.turn + i * 1.9;
        b.addSphere(materials.accent, [bush.x + Math.cos(a) * 0.34 * s, y + (0.52 + (i % 2) * 0.12) * s, bush.z + Math.sin(a) * 0.34 * s], [0.15, 0.13, 0.15], undefined, { color: petal, low: true, ...soft });
      }
    }
  }

  const sandstone = [0xd98a58, 0xc9683c, 0xe3a06a];
  for (const m of MARKERS) {
    b.withFrame(m.x, groundHeight(m.x, m.z) - 0.1, m.z, m.turn, m.size, () => {
      let y = 0;
      [1.15, 0.86, 0.98, 0.7, 0.8].forEach((w, i) => {
        const h = i === 2 ? 0.62 : 0.34;
        b.addBox(materials.accent, [(i % 2) * 0.05, y + h / 2, 0], [w, h, w * 0.86], [0, i * 0.23, (i - 2) * 0.015], { color: sandstone[i % 3] });
        // 가운데 돌에는 청록 무늬를 새긴다.
        if (i === 2) {
          for (const face of [1, -1]) {
            b.addBox(materials.accent, [0.05, y + h / 2, face * 0.43], [0.46, 0.09, 0.04], [0, i * 0.23, 0], { color: 0x23b5a6, ...soft });
            b.addBox(materials.accent, [0.05, y + h / 2, face * 0.43], [0.09, 0.4, 0.04], [0, i * 0.23, 0], { color: 0x23b5a6, ...soft });
          }
        }
        y += h;
      });
    });
  }
  for (const p of PILLARS) {
    const y = groundHeight(p.x, p.z);
    b.addBox(materials.accent, [p.x, y + 0.14, p.z], [1.5, 0.4, 1.5], [0, p.x, 0], { color: sandstone[1] });
    b.addCylinder(materials.accent, [p.x, y + 0.3 + p.size, p.z], [0.98, p.size * 2, 0.98], [0.03, 0, coordRandom(p.x, p.z, 9) * 0.08], { color: sandstone[0] });
    b.addCylinder(materials.accent, [p.x + 0.06, y + 0.3 + p.size * 2, p.z], [1.16, 0.3, 1.16], [0.1, 0, 0.12], { color: sandstone[2] });
  }
  for (const t of DEAD_TREES) {
    b.withFrame(t.x, groundHeight(t.x, t.z) - 0.1, t.z, t.turn, t.size, () => {
      const limb = (x: number, y: number, z: number, length: number, width: number, tiltX: number, tiltZ: number): void =>
        b.addCylinder(materials.bark, [
          x - Math.sin(tiltZ) * length * 0.5,
          y + Math.cos(tiltZ) * Math.cos(tiltX) * length * 0.5,
          z + Math.sin(tiltX) * length * 0.5,
        ], [width, length, width], [tiltX, 0, tiltZ], { tapered: true });
      limb(0, 0, 0, 2.5, 0.56, 0.06, 0.1);
      limb(-0.2, 1.9, 0.1, 1.9, 0.34, 0.1, 0.72);
      limb(-0.2, 2.1, 0.1, 1.7, 0.3, -0.25, -0.55);
      limb(-1.15, 2.95, 0.2, 1.1, 0.18, 0.3, 0.1);
      limb(0.45, 3.1, -0.15, 1, 0.16, 0.5, -0.95);
      limb(-0.1, 1.4, 0, 1.2, 0.2, 0.95, -0.2);
    });
  }

  const lantern = (x: number, y: number, z: number): void => {
    b.addSphere(materials.lanternGlass, [x, y, z], [0.36, 0.42, 0.36], undefined, soft);
    b.addCone(materials.timber, [x, y + 0.27, z], [0.52, 0.24, 0.52], undefined, soft);
  };
  for (const l of LAMP_POSTS) {
    const y = groundHeight(l.x, l.z);
    b.addCylinder(materials.timber, [l.x, y + 1.05, l.z], [0.17, 2.3, 0.17]);
    lantern(l.x, y + 2.38, l.z);
  }
  for (const p of BRIDGE_POSTS) lantern(p.x + Math.sign(p.x) * 0.42, PLATEAU_Y + 2.5, p.z);
  return b.build("canyon-dressing");
}
