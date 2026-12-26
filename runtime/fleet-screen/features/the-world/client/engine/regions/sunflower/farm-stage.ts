import { Group } from "three";
import { createInstancedBucketBuilder, type InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionStage, RegionStageContext } from "../region-contract.js";
import { addBarn, addMill, addSails, addSilo, createRotor, HUB_HEIGHT, HUB_OFFSET } from "./farm-buildings.js";
import { BARN, bales, CART, FACING, fences, inField, MILL, point, posts, SILO } from "./farm-layout.js";
import { createFields } from "./sunflowers.js";

type Elevation = (u: number, v: number) => number;

function elevation(ctx: RegionStageContext): Elevation {
  return (u, v) => {
    const { x, z } = point(u, v);
    return ctx.groundHeight(x, z);
  };
}

function buildings(b: InstancedBucketBuilder, ctx: RegionStageContext, y: Elevation, near: boolean): void {
  const m = ctx.materials;
  b.withFrame(MILL.u, y(MILL.u, MILL.v), MILL.v, 0, 1, () => {
    addMill(b, m, near);
    if (!near) b.withFrame(0, HUB_HEIGHT, HUB_OFFSET, 0, 1, () => addSails(b, m, false));
  });
  b.withFrame(BARN.u, y(BARN.u, BARN.v), BARN.v, 0, 1, () => addBarn(b, m, near));
  b.withFrame(SILO.u, y(SILO.u, SILO.v), SILO.v, 0, 1, () => addSilo(b, m, near));
}

function addProps(b: InstancedBucketBuilder, ctx: RegionStageContext, y: Elevation): void {
  const m = ctx.materials;
  const shade = { castShadow: true, receiveShadow: true };
  for (const [a, end, v] of fences) {
    for (let u = a; u <= end; u += 3) {
      const h = y(u, v);
      b.addBox(m.wood, [u, h + 0.67, v], [0.28, 1.76, 0.28], undefined, shade);
      if (u === end) break;
      const rise = y(u + 3, v) - h;
      for (const rail of [0.53, 1.17]) {
        b.addBox(m.woodLight, [u + 1.5, h + rise / 2 + rail, v + 0.15],
          [Math.hypot(3, rise), 0.22, 0.13], [0, 0, Math.atan2(rise, 3)], shade);
      }
    }
  }
  for (const [u, v] of posts) {
    const h = y(u, v);
    b.addBox(m.wood, [u, h + 1.37, v], [0.28, 3.1, 0.28], undefined, shade);
    b.addBox(m.timber, [u, h + 2.82, v], [0.84, 0.2, 0.84]);
    b.addBox(m.lanternGlass, [u, h + 3.27, v], [0.62, 0.86, 0.62]);
    b.addCone(m.roof, [u, h + 3.94, v], [1.26, 0.53, 1.26], undefined, { ...shade, color: 0x177782 });
    for (const x of [-0.3, 0.3]) for (const z of [-0.3, 0.3]) {
      b.addBox(m.timber, [u + x, h + 3.26, v + z], [0.07, 0.92, 0.07]);
    }
  }
  const hay = (x: number, h: number, v: number): void => {
    b.addCylinder(m.accent, [x, h, v], [1.84, 2.3, 1.84], [Math.PI / 2, 0, 0], { ...shade, color: 0xffbd31 });
    for (const sign of [-1, 1]) {
      b.addCylinder(m.accent, [x, h, v + sign * 0.71], [1.89, 0.11, 1.89], [Math.PI / 2, 0, 0], { ...shade, color: 0x9c5520 });
      b.addCylinder(m.accent, [x, h, v + sign * 1.15], [1.25, 0.05, 1.25], [Math.PI / 2, 0, 0], { ...shade, color: 0xf7a11a });
    }
  };
  for (const [u, v] of bales) {
    const left = y(u - 0.95, v) + 0.79;
    const right = y(u + 0.95, v) + 0.79;
    hay(u - 0.95, left, v);
    hay(u + 0.95, right, v);
    hay(u, (left + right) / 2 + 1.56, v);
  }
  b.withFrame(CART.u, y(CART.u, CART.v), CART.v, -0.36, 1, () => {
    b.addBox(m.wood, [0, 1, 0], [2.1, 0.26, 3.6], undefined, shade);
    b.addBox(m.timber, [0, 0.8, 0], [3.14, 0.21, 0.25]);
    for (const side of [-1, 1]) {
      b.addBox(m.timber, [side * 0.71, 0.85, 2.7], [0.17, 0.18, 3.4], [0.2, 0, 0]);
      for (const h of [1.25, 1.59, 1.93]) {
        b.addBox(m.accent, [side * 1.04, h, 0], [0.16, 0.29, 3.66], undefined, { ...shade, color: 0x128780 });
        b.addBox(m.woodLight, [0, h, side * 1.74], [2.1, 0.29, 0.15], undefined, shade);
      }
      b.addTorus(m.timber, [side * 1.31, 0.83, 0], [1.6, 1.6, 1.6], [0, 0, Math.PI / 2], { low: true });
      for (let i = 0; i < 5; i++) b.addBox(m.woodLight, [side * 1.31, 0.83, 0], [0.12, 1.58, 0.12], [i * Math.PI / 5, 0, 0], shade);
    }
    hay(0, 2.01, 0);
  });
}

// The stage runner updates the near stage first, once shader compilation is
// complete. Keep the silhouette until that frame even on a direct teleport.
const drawnAt = new WeakMap<RegionStageContext, number>();

export function createFar(ctx: RegionStageContext): RegionStage {
  const b = createInstancedBucketBuilder();
  const y = elevation(ctx);
  buildings(b, ctx, y, false);
  for (let u = -75; u <= 75; u += 6.5) {
    for (let v = -75; v <= 75; v += 5) {
      if (!inField(u, v, 1)) continue;
      b.addCone(ctx.materials.accent, [u, y(u, v) + 1.22, v], [8.2, 1.54, 6.2], undefined,
        { castShadow: true, receiveShadow: true, color: (u + v) % 3 ? 0xbe8a0d : 0x779021 });
    }
  }
  const root = new Group();
  const silhouette = b.build("sunflower-hills");
  for (const part of silhouette.children) part.castShadow = false;
  root.add(silhouette);
  root.rotation.y = FACING;
  return {
    root,
    update({ elapsed }) {
      silhouette.visible = drawnAt.get(ctx) !== elapsed;
    },
  };
}

export function createNear(ctx: RegionStageContext): RegionStage {
  const y = elevation(ctx);
  const b = createInstancedBucketBuilder();
  buildings(b, ctx, y, true);
  addProps(b, ctx, y);
  const rotor = createRotor(ctx.materials);
  rotor.position.set(MILL.u, y(MILL.u, MILL.v) + HUB_HEIGHT, MILL.v + HUB_OFFSET);
  rotor.rotation.z = Math.PI / 4;
  const fields = createFields(ctx);
  const root = new Group();
  root.rotation.y = FACING;
  root.add(b.build("sunflower-farm"), rotor, fields.root);
  return {
    root,
    update({ elapsed, dt, cameraX, cameraZ }) {
      drawnAt.set(ctx, elapsed);
      fields.update(cameraX, cameraZ);
      if (!ctx.isReducedMotion()) rotor.rotation.z -= dt * 0.29;
    },
  };
}
