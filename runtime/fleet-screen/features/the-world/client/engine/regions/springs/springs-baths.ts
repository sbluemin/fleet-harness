import { createInstancedBucketBuilder, type InstancedBucketBuilder } from "../../instanced-buckets.js";
import { landmark } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { COLONIES, DECK, FENCE, FENCE_SPANS, GIANTS, LAMPS, POOLS, POSTS, ROCKS, random } from "./springs-layout.js";

export function pavilion(ctx: RegionStageContext, near: boolean) {
  const root = landmark(ctx, near ? "Bath" : "BathFar", !near);
  root.position.set(DECK.x, DECK.y, DECK.z);
  return root;
}

function deck(b: InstancedBucketBuilder, ctx: RegionStageContext) {
  const { wood, timber, brass, lanternGlass, accent } = ctx.materials;
  const { x, z, y } = DECK;
  // A wooden pail, a ladle and folded towels on the waterside corners.
  b.withFrame(x - 3.2, y, z - 4.1, 0.7, 1, () => {
    b.addCylinder(wood, [0, 0.29, 0], [0.8, 0.58, 0.8]);
    for (const h of [0.1, 0.49]) b.addCylinder(brass, [0, h, 0], [0.82, 0.055, 0.82]);
    b.addCylinder(accent, [0, 0.59, 0], [0.69, 0.035, 0.69], undefined, { color: 0x329b94 });
    b.addCylinder(wood, [0.26, 0.68, 0], [0.065, 0.94, 0.065], [0, 0, -1.41]);
    b.addCylinder(wood, [-0.2, 0.66, 0], [0.25, 0.15, 0.25]);
  });
  for (let i = 0; i < 3; i++) {
    b.addBox(accent, [x + 3.2, y + 0.07 + i * 0.14, z - 4.1], [0.85, 0.14, 0.58],
      [0, 0.12 * i, 0], { color: i === 1 ? 0x65dcca : 0xfff6df });
  }
  for (const p of POSTS) {
    for (const h of [0.3, 3.6]) b.addBox(brass, [p.x, y + h, p.z], [0.5, 0.14, 0.5]);
    const lx = p.x + Math.sign(x - p.x) * 0.94;
    b.addCylinder(timber, [lx, y + 3.63, p.z], [0.055, 0.74, 0.055]);
    b.addSphere(lanternGlass, [lx, y + 3.02, p.z], [0.72, 0.96, 0.72]);
    for (const h of [2.6, 3.44]) b.addCylinder(timber, [lx, y + h, p.z], [0.39, 0.1, 0.39]);
    b.addCylinder(accent, [lx, y + 2.39, p.z], [0.11, 0.35, 0.11], undefined, { color: 0xf5411e });
  }
}

function baths(b: InstancedBucketBuilder, ctx: RegionStageContext) {
  const { stone, stoneDark, wood, timber, accent, foliage } = ctx.materials;
  for (const [i, { x, z, r }] of ROCKS.entries()) {
    const y = ctx.groundHeight(x, z);
    const h = r * (0.88 + 1.25 * random(i));
    b.addDodeca(random(i + 11) > 0.4 ? stone : stoneDark, [x, y + 0.03, z], [(2.26 + random(i + 23) * 0.54) * r, h, 2.18 * r],
      [random(i + 33) * 0.45, i, 0.13], { castShadow: true, receiveShadow: true });
    if (random(i + 75) < 0.37) b.addDodeca(foliage, [x, y + h * 0.41, z], [r * 1.64, 0.38, r * 1.38], undefined, { color: 0x89c62e });
  }
  FENCE.forEach(({ x, z }, i) => {
    const y = ctx.groundHeight(x, z);
    b.addCylinder(timber, [x, y + 0.72, z], [0.33, 2, 0.33]);
    b.addCylinder(wood, [x, y + 1.68, z], [0.39, 0.13, 0.39]);
    if (i % (FENCE_SPANS + 1) === 0) return;
    const prev = FENCE[i - 1]!;
    const dy = ctx.groundHeight(prev.x, prev.z) - y;
    const dx = prev.x - x, dz = prev.z - z;
    const length = Math.hypot(dx, dz);
    b.withFrame(x, y, z, -Math.atan2(dz, dx), 1, () => {
      for (const h of [0.56, 1.24]) b.addBox(wood, [length / 2, h + dy / 2, 0],
        [Math.hypot(length, dy), 0.23, 0.15], [0, 0, Math.atan2(dy, length)]);
    });
  });
  for (const p of POOLS) {
    // Reeds and small stones break up the regular outline of the rock baths.
    for (let i = 0; i < 25; i++) {
      const a = 2 * Math.PI * i / 25;
      const r = p.r + 1.35;
      const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
      if (p === POOLS[0] && z > p.z && Math.abs(x - p.x) < 6) continue;
      const y = ctx.groundHeight(x, z);
      b.addDodeca(stoneDark, [x, y, z], [1.3, 0.64, 0.9], [0, i, 0]);
      b.withFrame(x, y, z, -a, 0.65 + random(i) * 0.62, () => {
        for (let j = -2; j <= 2; j++) {
          b.add("sphereLow", foliage, [0.17, 0.44, j * 0.2], [0.28, 1.2, 0.17],
            [j * 0.35, 0, -0.38], { color: j % 2 ? 0x319762 : 0x76ce46 });
        }
      });
    }
    b.withFrame(p.x + p.r, p.level, p.z, 0, 1, () => {
      b.addCylinder(accent, [0.81, 1.01, 0], [0.47, 2.98, 0.47], undefined, { color: 0xa5bc38 });
      for (const y of [0.7, 1.44, 2.37]) b.addCylinder(timber, [0.81, y, 0], [0.51, 0.14, 0.51]);
      b.addCylinder(accent, [-0.6, 1.83, 0], [0.42, 3.6, 0.42], [0, 0, -1.43], { color: 0xc5cc39 });
      for (const x of [-2.3, -1, 0.35, 1.08]) b.addCylinder(accent, [x, 1.92 + x * 0.14, 0],
        [0.48, 0.085, 0.48], [0, 0, -1.43], { color: 0x687e21 });
      b.addCylinder(timber, [-2.395, 1.58, 0], [0.3, 0.055, 0.3], [0, 0, -1.43]);
      b.addCylinder(accent, [-2.3, 0.73, 0], [0.17, 1.55, 0.17], undefined, { color: 0x9cfff4 });
    });
  }
}

export function dressing(ctx: RegionStageContext) {
  const b = createInstancedBucketBuilder();
  const { stone, stoneDark, lanternGlass, timber, foliage } = ctx.materials;
  baths(b, ctx);
  deck(b, ctx);
  for (const { x, z } of LAMPS) {
    b.withFrame(x, ctx.groundHeight(x, z), z, x * 0.25, 1, () => {
      b.addCylinder(stoneDark, [0, 0.12, 0], [0.95, 0.42, 0.95], undefined, { tapered: true });
      b.addCylinder(stone, [0, 0.72, 0], [0.48, 1, 0.48], undefined, { tapered: true });
      b.addBox(stoneDark, [0, 1.2, 0], [0.87, 0.2, 0.87]);
      b.addBox(lanternGlass, [0, 1.59, 0], [0.61, 0.65, 0.61]);
      for (const dx of [-0.31, 0.31]) {
        for (const dz of [-0.31, 0.31]) b.addBox(timber, [dx, 1.59, dz], [0.07, 0.68, 0.07]);
      }
      b.addCone(stoneDark, [0, 2.12, 0], [1.46, 0.48, 1.46]);
      b.addSphere(stone, [0, 2.39, 0], [0.24, 0.31, 0.24]);
    });
  }
  // Low, radiating leaves bind the mushrooms into clumps.
  for (const m of [...GIANTS, ...COLONIES]) {
    if (m.h < 1) continue;
    const y = ctx.groundHeight(m.x, m.z);
    const size = Math.min(1.6, 0.55 + m.h * 0.08);
    b.withFrame(m.x, y, m.z, m.x, size, () => {
      for (let i = 0; i < 9; i++) {
        b.withFrame(0, 0, 0, i * 2.4, 1, () => {
          b.add("sphereLow", foliage, [0.62 + m.h * 0.06, 0.26, 0], [1.62, 0.14, 0.48],
            [0, 0, 0.34 + 0.6 * random(i)], { color: i % 2 ? 0x50b345 : 0x99cf32 });
        });
      }
    });
  }
  return b.build("springs-baths");
}
