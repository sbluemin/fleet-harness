import { Group, Object3D } from "three";
import { createInstancedBucketBuilder, type InstancedBucketBuilder } from "../../instanced-buckets.js";
import { landmark } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { mountSpringsModels, type SpringsModel, type SpringsPlacement } from "./springs-finish.js";
import {
  COLONIES, DECK, FENCE, FENCE_SPANS, GIANTS, LAMPS, POOLS, POSTS, ROCKS, distanceToRim, nearTrail, onDeck, random,
} from "./springs-layout.js";

export function distantPavilion(ctx: RegionStageContext) {
  const root = landmark(ctx, "BathFar", true);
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

/** 탕 둘레의 바위와 풀, 울타리, 물길, 석등. 자리는 충돌체와 같은 배열에서 온다. */
function garden(ctx: RegionStageContext): Group {
  const sites = new Map<SpringsModel, SpringsPlacement[]>();
  const pose = new Object3D();
  function put(
    name: SpringsModel, x: number, y: number, z: number, scale: number | readonly [number, number, number], yaw: number, roll = 0,
  ): void {
    pose.position.set(x, y, z);
    pose.rotation.set(0, yaw, roll);
    if (typeof scale === "number") pose.scale.setScalar(scale);
    else pose.scale.set(...scale);
    pose.updateMatrix();
    const list = sites.get(name) ?? [];
    list.push({ matrix: pose.matrix.clone() });
    sites.set(name, list);
  }
  function plant(name: "Fern" | "Hosta" | "Sedge" | "Moss" | "Pebble", x: number, z: number, scale: number, yaw: number): void {
    if (distanceToRim(x, z) < 0.5 || nearTrail(x, z, 0.35) || onDeck(x, z)) return;
    put(name, x, ctx.groundHeight(x, z) - 0.03, z, scale, yaw);
  }

  put("Bath", DECK.x, DECK.y, DECK.z, 1, 0);
  for (const [i, { x, z, r }] of ROCKS.entries()) {
    const h = r * (0.88 + 1.25 * random(i));
    put(`Rock${Math.floor(random(i + 11) * 4) as 0 | 1 | 2 | 3}`, x, ctx.groundHeight(x, z) + 0.03, z,
      [(2.26 + random(i + 23) * 0.54) * r, h, 2.18 * r], i * 1.9, 0.1 * random(i + 33) - 0.05);
  }
  FENCE.forEach(({ x, z }, i) => {
    const y = ctx.groundHeight(x, z);
    put("Post", x, y, z, 1, i * 0.7);
    if (i % (FENCE_SPANS + 1) === 0) return;
    const prev = FENCE[i - 1]!;
    const dy = ctx.groundHeight(prev.x, prev.z) - y;
    const dx = prev.x - x, dz = prev.z - z;
    const flat = Math.hypot(dx, dz);
    for (const h of [0.56, 1.24]) {
      put("Rail", x + dx / 2, y + h + dy / 2, z + dz / 2, [Math.hypot(flat, dy), 1, 1], -Math.atan2(dz, dx), Math.atan2(dy, flat));
    }
  });
  for (const p of POOLS) {
    // Ferns, sedge and low stones break up the regular outline of the rock baths.
    for (let i = 0; i < 25; i++) {
      const a = 2 * Math.PI * i / 25;
      const r = p.r + 1.45 + 0.35 * random(i + p.r);
      const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
      if (p === POOLS[0] && z > p.z && Math.abs(x - p.x) < 6) continue;
      const size = 0.8 + random(i + p.level) * 0.6;
      plant(i % 3 === 0 ? "Sedge" : i % 3 === 1 ? "Fern" : "Hosta", x, z, size, i * 2.1);
      plant("Pebble", x + 0.5 * Math.sin(i * 3), z + 0.5 * Math.cos(i * 5), 0.4 + 0.45 * random(i + 60), i);
      if (i % 2) plant("Moss", x + 0.7 * Math.cos(i), z + 0.7 * Math.sin(i), 0.9 + 0.7 * random(i + 90), i);
    }
    put("Spout", p.x + p.r, p.level, p.z, 1, 0);
  }
  for (const { x, z } of LAMPS) put("Lantern", x, ctx.groundHeight(x, z), z, 1, x * 0.25);
  // Low planting binds the mushrooms into clumps.
  for (const [k, m] of [...GIANTS, ...COLONIES].entries()) {
    if (m.h < 1) continue;
    const giant = m.h > 12;
    const count = giant ? 9 : m.h > 2 ? 4 : 1;
    for (let i = 0; i < count; i++) {
      const a = i * 2.4 + k;
      const r = m.width * m.h * 0.31 + (giant ? 0.25 + 0.9 * random(i + k * 9) : 0.12);
      const x = m.x + Math.cos(a) * r, z = m.z + Math.sin(a) * r;
      const kind = i % 4 === 3 ? "Moss" : (i + k) % 3 === 0 ? "Hosta" : (i + k) % 3 === 1 ? "Fern" : giant ? "Fern" : "Sedge";
      plant(kind, x, z, (giant ? 1.25 : m.h > 2 ? 0.75 : 0.45) * (0.75 + 0.5 * random(i + k * 5)), a * 3);
    }
  }
  return mountSpringsModels(ctx, new Group(), sites, true);
}

export function dressing(ctx: RegionStageContext) {
  const b = createInstancedBucketBuilder();
  deck(b, ctx);
  for (const { x, z } of LAMPS) {
    b.withFrame(x, ctx.groundHeight(x, z), z, x * 0.25, 1, () => {
      b.addBox(ctx.materials.lanternGlass, [0, 1.59, 0], [0.61, 0.65, 0.61]);
    });
  }
  const root = b.build("springs-baths");
  root.add(garden(ctx));
  return root;
}
