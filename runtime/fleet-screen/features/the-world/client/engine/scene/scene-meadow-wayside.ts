/** 큰 길 옆 여행자 시설. 모든 로컬 +Z가 길을 바라본다. */

import { Vector3 } from "three";

import type { InstancedBucketBuilder } from "../instanced-buckets.js";
import { registerFlame } from "./scene-ambient.js";
import type { SceneContext } from "./scene-context.js";
import { hash2 } from "./scene-math.js";
import { addContactShadow, addWoodenBench } from "./scene-props.js";
import { addCameraOccluder, addGrassClearZone } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";

export type Wayside = "shelter" | "camp" | "bridge" | "sign";

function sign(ctx: SceneContext, b: InstancedBucketBuilder): void {
  const { matTimber, matWoodLight } = ctx.materials;
  b.addBox(matTimber, [0, 0.88, 0], [0.15, 1.88, 0.15]);
  b.addBox(matWoodLight, [0, 1.82, 0], [0.24, 0.09, 0.24]);
  for (const s of [-1, 1]) {
    const y = 1.33 + 0.18 * s;
    b.addBox(matWoodLight, [s * 0.17, y, 0.1], [1.02, 0.28, 0.09]);
    b.addBox(matTimber, [s * 0.17, y, 0.15], [0.62, 0.045, 0.02]);
    for (const tip of [-1, 1]) {
      b.addBox(matTimber, [s * 0.43, y + tip * 0.05, 0.15], [0.18, 0.05, 0.025], [0, 0, -s * tip * 0.68]);
    }
  }
}

function lantern(ctx: SceneContext, b: InstancedBucketBuilder, x: number, y: number, z: number): void {
  const { matTimber, matLanternGlass } = ctx.materials;
  b.addBox(matLanternGlass, [x, y, z], [0.21, 0.3, 0.21]);
  for (const s of [-1, 1]) {
    b.addBox(matTimber, [x, y + s * 0.17, z], [0.29, 0.05, 0.29]);
    b.addBox(matTimber, [x + s * 0.105, y, z + 0.1], [0.025, 0.3, 0.025]);
  }
}

function shelter(ctx: SceneContext, b: InstancedBucketBuilder, color: number): void {
  const { matTimber, matWoodLight, matCanvas } = ctx.materials;
  for (const s of [-1, 1]) {
    b.addBox(matTimber, [s * 1.28, 1.13, 0], [0.16, 2.62, 0.16]);
    b.addBox(matWoodLight, [s * 1.28, 0.2, 0], [0.25, 0.6, 0.25]);
    b.addBox(matTimber, [s * 1.28, 2.02, 0], [0.13, 0.13, 2.16]);
    for (const end of [-1, 1]) {
      b.addBox(matWoodLight, [s * 1.28, 1.81, end * 0.34], [0.09, 0.86, 0.09], [end * 0.93, 0, 0]);
    }
    // 7폭 줄무늬 천막과 가장자리 늘어진 천.
    for (let i = -3; i <= 3; i++) {
      const tint = { color: i % 2 ? color : 0xfff3ce };
      b.addBox(matCanvas, [i * 0.47, 2.32, s * 0.54], [0.47, 0.065, 1.24], [s * 0.45, 0, 0], tint);
      b.addBox(matCanvas, [i * 0.47, 1.98, s * 1.08], [0.47, i % 2 ? 0.22 : 0.17, 0.055], undefined, tint);
    }
  }
  b.addBox(matTimber, [0, 2.52, 0], [3.46, 0.13, 0.14]);
  b.addBox(matTimber, [1.28, 1.9, 0.82], [0.035, 0.25, 0.035]);
  lantern(ctx, b, 1.28, 1.61, 0.82);
}

function camp(ctx: SceneContext, b: InstancedBucketBuilder, color: number): void {
  const { matCanvas, matTimber, matWoodLight } = ctx.materials;
  // 천막 입구는 모닥불을 향해 열어 두고 뒤만 막는다.
  b.add("gableWall", matCanvas, [0, -0.08, -3.16], [2.54, 1.98, 0.02], undefined, { color });
  b.addBox(matTimber, [0, 1.87, -2.06], [0.09, 0.1, 2.96]);
  for (const s of [-1, 1]) {
    b.addBox(matCanvas, [s * 0.66, 0.86, -2.06], [2.48, 0.065, 2.5], [0, 0, -s * 0.99], { color });
    b.addBox(matWoodLight, [s * 0.59, 0.98, -0.79], [0.08, 2.6, 0.08], [0, 0, s * 0.58]);
    b.addBox(matCanvas, [s * 1.18, 0.08, -2.06], [0.16, 0.18, 2.54], [0, 0, -s * 0.99], { color: 0xffdf8b });
    // 통나무 의자와 양쪽 나이테 단면.
    b.addCylinder(matTimber, [s * 1.46, 0.18, 0.28], [0.43, 1.56, 0.43], [Math.PI / 2, 0, 0]);
    for (const end of [-1, 1]) {
      b.addCylinder(matWoodLight, [s * 1.46, 0.18, 0.28 + end * 0.79], [0.33, 0.035, 0.33], [Math.PI / 2, 0, 0]);
    }
    b.addCylinder(matTimber, [0, 0.115, 0], [0.16, 0.83, 0.16], [Math.PI / 2, s * 0.75, 0]);
  }
  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI / 5;
    b.addDodeca(ctx.vegetation.matGladeRock, [0.57 * Math.cos(a), 0.08, 0.57 * Math.sin(a)], [0.36, 0.26, 0.33],
      [0.13, a, 0.1], { flat: true, receiveShadow: true, color: 0xf8e6c9 });
  }
  b.addBox(matTimber, [-1.76, 0.6, -1.12], [0.1, 1.4, 0.1]);
  b.addBox(matTimber, [-1.76, 1.24, -0.89], [0.09, 0.09, 0.65]);
  lantern(ctx, b, -1.76, 1.01, -0.65);
}

/** 얕은 도랑은 길과 직각, 다리는 길과 나란하다. 난간으로 아치를 그리고 판자는 땅을 따라간다. */
function bridge(ctx: SceneContext, b: InstancedBucketBuilder, ground: (dx: number, dz: number) => number): void {
  const { matAccentBase, matTimber, matWoodLight, matBushCrown } = ctx.materials;
  // 분수 전용 셰이더 변형을 추가하지 않고 같은 원통 묶음에 물빛과 잔물결을 겹친다.
  b.addCylinder(matAccentBase, [0, -0.03, 0], [2.52, 0.12, 6.2], undefined, { color: 0x5ed9cc });
  b.addCylinder(matAccentBase, [0, -0.02, 0], [1.98, 0.12, 5.4], undefined, { color: 0x28aab9 });
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      b.addCylinder(matAccentBase, [side * (i % 2 ? 0.21 : -0.19), 0.046, side * (1.47 + i * 0.36)],
        [0.49 - 0.09 * i, 0.012, 0.068], undefined, { color: 0xb7f7e7 });
    }
  }
  for (let i = -6; i <= 6; i++) {
    const dx = i * 0.32;
    const rise = 1 - (i / 6) ** 2;
    const y = ground(dx, 0) + 0.054 * rise;
    b.addBox(matWoodLight, [dx, y, 0], [0.31, 0.08, 1.84], [0, 0, -0.056 * i / 6],
      { color: i % 2 ? 0xffedcc : 0xffffff });
  }
  for (const side of [-1, 1]) {
    const dz = side * 0.85;
    for (let i = -2; i <= 2; i++) {
      const dx = i * 0.92;
      const h = 0.78 - 0.07 * i * i;
      b.addBox(matTimber, [dx, h / 2, dz], [0.12, h + 0.16, 0.12]);
      b.addBox(matWoodLight, [dx, h + 0.08, dz], [0.17, 0.08, 0.17]);
      if (i < 2) {
        const dy = -0.07 * (2 * i + 1);
        b.addBox(matTimber, [dx + 0.46, h + dy / 2, dz], [0.96, 0.09, 0.09], [0, 0, Math.atan2(dy, 0.92)]);
      }
    }
    for (let i = -5; i <= 5; i++) {
      const a = i * 0.24;
      const x = 1.22 * Math.sin(a);
      const z = side * 3.02 * Math.cos(a);
      const size = 0.36 + 0.34 * hash2(i, side);
      b.addDodeca(ctx.vegetation.matGladeRock, [x, 0.03, z], [size, size * 0.55, size * 1.2], [0.1, a, 0],
        { flat: true, receiveShadow: true, color: i % 2 ? 0xc5d49c : 0xffebc8 });
      if (i % 3 === 0) {
        for (const lean of [-0.3, 0, 0.3]) {
          b.add("leafCrown", matBushCrown, [x - lean * 0.4, 0.31, z], [0.12, 0.86, 0.12], [0, 0, lean],
            { color: 0x95c54b, receiveShadow: true });
        }
      }
    }
  }
}

export function buildWayside(ctx: SceneContext, b: InstancedBucketBuilder, kind: Wayside, x: number, z: number, yaw: number): boolean {
  const y = getTerrainBaseHeight(ctx, x, z);
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const wx = (dx: number, dz: number) => x + cos * dx + sin * dz;
  const wz = (dx: number, dz: number) => z - sin * dx + cos * dz;
  const ground = (dx: number, dz: number) => getTerrainBaseHeight(ctx, wx(dx, dz), wz(dx, dz)) - y;
  const block = (dx: number, dz: number, r: number) => {
    ctx.spatial.colliders.push({ x: wx(dx, dz), z: wz(dx, dz), r });
  };
  if (kind === "sign") {
    // 광장과 같은 나무 판재 두 묶음에 합친다.
    b.withFrame(x, y, z, yaw, 1, () => sign(ctx, b));
    block(0, 0, 0.19);
    addGrassClearZone(ctx, x, z, 0.48);
    addContactShadow(ctx, b, x, z, 0.45);
    return true;
  }
  if (kind === "bridge") {
    for (const dx of [-1.2, 0, 1.2]) {
      for (const dz of [-3, -1, 1, 3]) {
        if (Math.abs(ground(dx, dz)) > 0.034) return false;
      }
    }
    b.withFrame(x, y, z, yaw, 1, () => bridge(ctx, b, ground));
    for (const side of [-1, 1]) {
      for (let i = -3; i <= 3; i++) block(i * 0.61, side * 0.85, 0.12);
      block(0, side * 1.99, 1.12);
    }
    addGrassClearZone(ctx, x, z, 3.1);
    return true;
  }

  const color = hash2(x, z) < 0.5 ? 0x21ac9e : 0xf07836;
  if (kind === "shelter") {
    b.withFrame(x, y, z, yaw, 1, () => shelter(ctx, b, color));
    for (const side of [-1, 1]) block(side * 1.28, 0, 0.17);
    addWoodenBench(ctx, b, x, z, yaw);
    addCameraOccluder(ctx, x, z, 1.45, 2.6, 1.88, "prop");
  } else {
    for (const side of [-1, 1]) {
      if (Math.abs(ground(side * 1.3, -3.2)) > 0.095 || Math.abs(ground(side * 1.5, 1)) > 0.045) return false;
    }
    b.withFrame(x, y, z, yaw, 1, () => camp(ctx, b, color));
    block(0, -2.06, 1.3);
    block(0, 0, 0.57);
    for (const side of [-1, 1]) {
      addContactShadow(ctx, b, wx(side * 1.46, 0.28), wz(side * 1.46, 0.28), 0.48, 1.02, yaw);
      for (const dz of [-0.26, 0.28, 0.82]) block(side * 1.46, dz, 0.23);
    }
    addCameraOccluder(ctx, wx(0, -2.06), wz(0, -2.06), 1.4, 1.94, 0, "prop");
    addContactShadow(ctx, b, wx(0, -2.06), wz(0, -2.06), 1.89, 1.85, yaw);
    const count = ctx.ambient.animatedFlames.length;
    registerFlame(ctx, x, y + 0.14, z, 0.89);
    // 마을 불꽃으로 애니메이션 한도가 찼어도 불씨와 불빛은 남긴다.
    if (ctx.ambient.animatedFlames.length === count) {
      b.addCone(ctx.materials.matLanternGlass, [x, y + 0.39, z], [0.45, 0.72, 0.45], [0, 0, 0.16]);
      ctx.architecture.campfireGroundAnchors.push(new Vector3(x, y, z));
    }
    ctx.architecture.streetlampAnchors.push(new Vector3(x, y + 0.7, z));
  }
  const lx = kind === "camp" ? wx(-1.76, -0.65) : wx(1.28, 0.82);
  const lz = kind === "camp" ? wz(-1.76, -0.65) : wz(1.28, 0.82);
  ctx.architecture.streetlampAnchors.push(new Vector3(lx, y + (kind === "camp" ? 1.01 : 1.61), lz));
  ctx.architecture.lampGroundAnchors.push(new Vector3(lx, getTerrainBaseHeight(ctx, lx, lz), lz));
  addGrassClearZone(ctx, x, z, kind === "camp" ? 3.6 : 1.68);
  addContactShadow(ctx, b, x, z, 2, 1.5, yaw);
  return true;
}
