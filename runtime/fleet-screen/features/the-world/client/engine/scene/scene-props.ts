/** 여러 곳에서 되풀이해 놓는 소품(가로등·벤치·이정표·울타리·지붕·창·접지 그림자). */

import { NAVAL_BASE_ENABLED } from "../regions/naval-base/layout.js";
import { Euler, Group, Mesh, type MeshStandardMaterial, Quaternion, Vector3 } from "three";

import { groundTiltInto } from "../ground-tilt.js";
import type { InstancedBucketBuilder } from "../instanced-buckets.js";
import type { SceneContext } from "./scene-context.js";
import { hash2, isInBrookChannel } from "./scene-math.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { isFenceSpanClearOfRoads } from "./scene-road-query.js";
import { mountTexturedPlaque } from "./scene-signage.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import { addCameraOccluder, addGrassClearZone, hasPropOverlap, isClearPropSpot } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";

export const houseTint = { plaster: 0xffe9cb, footing: 0xc9dbfa, tower: 0xbccff6 };

const shadowTilt = new Quaternion();
const shadowEuler = new Euler();

/** 발밑의 짙은 그늘. 한 물체에 다리가 여럿이고 사이가 트여 있으면 다리마다 하나씩 부른다. */
export function addContactShadow(
  ctx: SceneContext,
  b: InstancedBucketBuilder,
  x: number,
  z: number,
  radiusX: number,
  radiusZ = radiusX,
  rotY = 0,
  groundOffset = 0.038,
): void {
  const { contactShadowMat } = ctx.materials;
  const gy = getTerrainBaseHeight(ctx, x, z);
  if (gy < 0.02) return;
  groundTiltInto(shadowTilt, (sx, sz) => getTerrainBaseHeight(ctx, sx, sz), x, z, Math.max(radiusX, radiusZ) * 0.7, rotY);
  shadowEuler.setFromQuaternion(shadowTilt);
  b.withRange("detail", () => b.addPlane(
    contactShadowMat,
    [x, gy + groundOffset, z],
    [radiusX * 2, 1, radiusZ * 2],
    [shadowEuler.x, shadowEuler.y, shadowEuler.z],
    { renderOrder: 1 },
  ));
}

// 건물 박공은 벽 폭에서 경사를 정하고 그 선을 처마 끝까지 연장한다. 시설 차양과 같은 6개 인스턴스만 사용한다.
export function addHouseRoof(
  ctx: SceneContext,
  b: InstancedBucketBuilder,
  gable: MeshStandardMaterial,
  { x = 0, y, z = 0, width, depth, rise, eave, color }: {
    x?: number; y: number; z?: number; width: number; depth: number; rise: number; eave: number; color: number;
  },
): void {
  const { matRoofBase, matTimber } = ctx.materials;
  const run = width / 2 + eave;
  const drop = rise * run / (width / 2);
  const pitch = Math.atan2(drop, run);
  const slope = Math.hypot(run, drop);
  const ridgeY = y + rise;
  const span = depth + 2 * Math.max(0.16, eave);
  const shadow = { castShadow: true, receiveShadow: true };
  b.add("gableWall", gable, [x, y, z], [width, rise, depth], undefined, shadow);
  b.addBox(matTimber, [x, ridgeY, z], [0.21, 0.22, span + 0.12], undefined, { castShadow: true });
  for (const side of [-1, 1]) {
    b.addBox(matTimber, [x, y + rise * 0.46, z + side * depth / 2], [0.13, rise * 0.94, 0.12]);
    // 상면 UV의 +V(-Z)가 양쪽 모두 용마루를 향해야 기와 단이 물매를 따라 겹친다.
    b.withFrame(x, ridgeY, z, side * Math.PI / 2, 1, () => {
      b.addBox(matRoofBase, [0, -drop / 2, run / 2], [span, 0.14, slope], [pitch, 0, 0], { ...shadow, color });
    });
  }
}

export function addWindowLattice(ctx: SceneContext, b: InstancedBucketBuilder, glass: MeshStandardMaterial): void {
  const { matTimber } = ctx.materials;
  // 창틀·유리·세로살·가로살의 전면 깊이를 달리해 비스듬히 보아도 빛과 격자가 겹치지 않는다.
  b.addBox(matTimber, [0, 0, 0], [0.78, 0.88, 0.14]);
  b.addBox(glass, [0, 0, 0.06], [0.61, 0.71, 0.06]);
  b.addBox(matTimber, [0, 0, 0.09], [0.055, 0.74, 0.06]);
  b.addBox(matTimber, [0, 0.09, 0.09], [0.64, 0.06, 0.08]);
}

export function addFramedWindow(ctx: SceneContext, b: InstancedBucketBuilder, wx: number, wy: number, wz: number, rotY = 0, scale = 1, withFlowerBox = true): void {
  const { matBlossomBase, matWindow, matWood } = ctx.materials;
  b.withFrame(wx, wy, wz, rotY, scale, () => {
    addWindowLattice(ctx, b, matWindow);
    if (withFlowerBox) {
      b.addBox(matWood, [0, -0.46, 0.11], [0.84, 0.15, 0.23]);
      const flowerColors = [0xf4b6c8, 0xf6e29c, 0xd4c4f4];
      flowerColors.forEach((hex, idx) => {
        b.addDodeca(matBlossomBase, [(idx - 1) * 0.23, idx === 1 ? -0.31 : -0.34, 0.16], [0.22, 0.18, 0.20], undefined, { color: hex, flat: true });
      });
    }
  });
}

export function addPicket(ctx: SceneContext, b: InstancedBucketBuilder, x: number, y: number, z: number, yaw: number): void {
  const { matFence } = ctx.materials;
  b.withFrame(x, y, z, yaw, 1, () => {
    // 기둥은 판재를 세워 결이 위로 흐르게 한다. 상단은 꿀빛 턱과 짙은 지붕으로 마감한다.
    b.add("fenceTimber", matFence, [0, 0.33, 0], [0.137, 0.137, 0.728], [-Math.PI / 2, 0, 0], { color: 0xbb7540 });
    b.add("fenceTimber", matFence, [0, 0.644, 0], [0.157, 0.055, 0.158], undefined, { color: 0xffcf76 });
    // 양끝 19%를 깎은 단면을 돌려도 이전 덮개의 폭과 높이가 같다.
    const cap = 0.119 / 0.81;
    b.add("fenceTimber", matFence, [0, 0.69, 0], [cap, cap, 0.165], [0, 0, Math.PI / 4], { color: 0x99542f });
    for (const h of [0.28, 0.54]) {
      b.add("fenceTimber", matFence, [0, h, 0], [0.051, 0.051, 0.154], [0, Math.PI / 2, 0], { color: 0x50362c });
    }
  });
}

export function addFenceRails(ctx: SceneContext, b: InstancedBucketBuilder, ax: number, ay: number, az: number, bx: number, bz: number): void {
  const { matFence } = ctx.materials;
  // 중앙 지면 높이를 쓰면 경사면에서 가로대가 빠진다. 양쪽 장부 높이에 끝을 맞춘다.
  const by = getTerrainBaseHeight(ctx, bx, bz);
  const span = Math.hypot(bx - ax, bz - az);
  const yaw = Math.atan2(bx - ax, bz - az);
  const pitch = Math.atan2(ay - by, span);
  const length = Math.hypot(span, by - ay);
  b.withFrame((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, yaw, 1, () => {
    b.add("fenceTimber", matFence, [0, 0.28, 0], [0.075, 0.083, length], [pitch, 0, 0], { color: 0xbc743a });
    b.add("fenceTimber", matFence, [0, 0.54, 0], [0.082, 0.108, length], [pitch, 0, 0], { color: 0xe9a962 });
    // 위 가로대를 받치는 빗장 양끝이 경사에서도 기둥과 판재에 파고들도록 놓는다.
    for (const side of [-1, 1]) {
      const rise = 0.19 + side * 0.31 * Math.tan(pitch);
      const y = 0.35 - side * (ay - by) / 2 + rise / 2;
      b.add("fenceTimber", matFence, [0, y, side * (span - 0.31) / 2], [0.055, 0.057, Math.hypot(0.31, rise)],
        [side * Math.atan2(rise, 0.31), 0, 0], { color: 0xcc8547 });
    }
  });
}

export function addFenceRun(
  ctx: SceneContext,
  b: InstancedBucketBuilder, ax: number, az: number, bx: number, bz: number, posts: number,
  clear: (x: number, z: number, r: number) => void = (x, z, r) => addGrassClearZone(ctx, x, z, r),
): boolean {
  if (!isFenceSpanClearOfRoads(ctx, ax, az, bx, bz)) return false;
  const yaw = Math.atan2(bx - ax, bz - az);
  const dx = (bx - ax) / Math.max(1, posts - 1);
  const dz = (bz - az) / Math.max(1, posts - 1);
  for (let i = 0; i < posts; i += 1) {
    const px = ax + dx * i;
    const pz = az + dz * i;
    const py = getTerrainBaseHeight(ctx, px, pz);
    if (py < 0.05) continue;
    addPicket(ctx, b, px, py, pz, yaw);
    clear(px, pz, 0.42);
    if (i < posts - 1) addFenceRails(ctx, b, px, py, pz, px + dx, pz + dz);
  }
  return true;
}

export function addHangingStreetlamp(ctx: SceneContext, b: InstancedBucketBuilder, lx: number, lz: number, armYaw = 0, registerLight = true): void {
  const { assetRegistry } = ctx.core;
  const { matIron, matLanternGlass } = ctx.materials;
  const { lampGroundAnchors, streetlampAnchors, streetlampPoles } = ctx.architecture;
  const gy = getTerrainBaseHeight(ctx, lx, lz);
  if (gy < 0.05) return;

  streetlampPoles.push({ x: lx, z: lz, yaw: armYaw });
  if (registerLight) {
    const worldBulbX = lx + Math.sin(armYaw) * 0.48;
    const worldBulbZ = lz + Math.cos(armYaw) * 0.48;
    streetlampAnchors.push(new Vector3(worldBulbX, gy + 0.18, worldBulbZ));
    lampGroundAnchors.push(new Vector3(worldBulbX, gy, worldBulbZ));
  }

  if (assetRegistry.hasCustomModel("streetlamp")) {
    queueInstancedSlot(ctx, "streetlamp", {
      x: lx,
      y: gy,
      z: lz,
      rotationY: armYaw,
    });
  } else {
    b.withFrame(lx, gy, lz, armYaw, 1, () => {
      b.addCylinder(matIron, [0, 0.12, 0], [0.38, 0.24, 0.38], undefined, { tapered: true });
      b.addCylinder(matIron, [0, 1.24, 0], [0.15, 2.25, 0.15], undefined, { tapered: true });
      b.addBox(matIron, [0, 2.34, 0.24], [0.06, 0.06, 0.58], [-0.14, 0, 0]);
      b.addBox(matIron, [0, 2.15, 0.14], [0.045, 0.36, 0.045], [0.65, 0, 0]);
      b.addCone(matIron, [0, 2.24, 0.48], [0.38, 0.16, 0.38]);
      b.addCylinder(matLanternGlass, [0, 2.08, 0.48], [0.24, 0.24, 0.24]);
      b.addCylinder(matIron, [0, 1.94, 0.48], [0.18, 0.06, 0.18], undefined, { tapered: true });
    });
  }
  addContactShadow(ctx, b, lx, lz, 0.48, 0.48);
  addGrassClearZone(ctx, lx, lz, 0.68);
  addCameraOccluder(ctx, lx, lz, 0.30, 2.65, 0, "prop");
}

export function addWoodenBench(ctx: SceneContext, b: InstancedBucketBuilder, bx: number, bz: number, yaw: number): void {
  const { assetRegistry } = ctx.core;
  const { matTimber, matWoodLight } = ctx.materials;
  const gy = getTerrainBaseHeight(ctx, bx, bz);
  if (gy < 0.05) return;
  if (assetRegistry.hasCustomModel("bench")) {
    queueInstancedSlot(ctx, "bench", {
      x: bx,
      y: gy,
      z: bz,
      rotationY: yaw,
      scale: 1.0,
    });
  } else {
    b.withFrame(bx, gy, bz, yaw, 1, () => {
      b.addBox(matWoodLight, [0, 0.34, 0], [1.38, 0.09, 0.42], undefined, { receiveShadow: true });
      b.addBox(matWoodLight, [0, 0.54, -0.18], [1.34, 0.24, 0.07], [-0.14, 0, 0]);
      for (const lx of [-0.52, 0.52]) {
        b.addBox(matTimber, [lx, 0.17, 0.13], [0.10, 0.34, 0.10]);
        b.addBox(matTimber, [lx, 0.29, -0.15], [0.10, 0.58, 0.10]);
      }
    });
  }
  addContactShadow(ctx, b, bx, bz, 0.98, 0.62, yaw);
  addGrassClearZone(ctx, bx, bz, 1.35);
  // 벤치 좌/우 쌍 원형 충돌체 (제독·NPC가 나무 벤치 판자/다리를 관통하지 않도록 차단)
  const benchCos = Math.cos(yaw);
  const benchSin = Math.sin(yaw);
  for (const lx of [-0.40, 0.40]) {
    const lz = -0.05;
    ctx.spatial.colliders.push({
      x: bx + lx * benchCos + lz * benchSin,
      z: bz - lx * benchSin + lz * benchCos,
      r: 0.34,
    });
  }
}

export function addWoodenSignpost(
  ctx: SceneContext,
  b: InstancedBucketBuilder,
  parent: Group,
  sx: number,
  sz: number,
  yaw: number,
  isPlaza = false,
): void {
  const { matPlazaSignLeft, matPlazaSignRight, matRoadSignLeft, matRoadSignRight } = ctx.materials;
  const { directionPlaqueGeo } = ctx.signage;
  const { customizerClearableObjects } = ctx.customizer;
  const sy = getTerrainBaseHeight(ctx, sx, sz);
  if (sy < 0.08) return;
  queueInstancedSlot(ctx, "signpost", { x: sx, y: sy, z: sz, rotationY: yaw });
  // 글자판은 기둥과 따로 그리므로 외형 꾸미기 클로즈업에서 함께 숨도록 한 그룹에 담는다.
  const signGroup = new Group();
  signGroup.name = isPlaza ? "plaza-wooden-signpost" : "road-wooden-signpost";
  signGroup.position.set(sx, sy, sz);
  signGroup.rotation.y = yaw;

  // signpost.glb 두 화살표 판의 앞뒤에 방향 안내를 붙인다.
  const topMat = isPlaza ? matPlazaSignRight : matRoadSignRight;
  const botMat = isPlaza ? matPlazaSignLeft : matRoadSignLeft;
  const placeArmDecals = (lx: number, ly: number, width: number, armRotY: number, mat: MeshStandardMaterial) => {
    const nX = Math.sin(armRotY) * 0.036;
    const nZ = Math.cos(armRotY) * 0.036;
    mountTexturedPlaque(ctx, signGroup, mat, lx + nX, ly, nZ, width, 0.17, armRotY, 0, directionPlaqueGeo);
  };
  placeArmDecals(0.22, 1.50, 0.88, 0.34, topMat);
  placeArmDecals(-0.20, 1.22, 0.80, -0.44, botMat);

  parent.add(signGroup);
  customizerClearableObjects.push({ obj: signGroup, x: sx, z: sz, mode: "tallProp" });

  addContactShadow(ctx, b, sx, sz, 0.52, 0.52);
  addGrassClearZone(ctx, sx, sz, 0.90);
  ctx.spatial.colliders.push({ x: sx, z: sz, r: 0.34 });
}

/** 덩굴 파고라를 놓는다. */
export function placePergolas(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, placedMicroProps, placedTrees } = pass;

  // (a) 중앙 광장·외곽 쉼터 덩굴 파고라 (plaza-pergola.glb — 가로등·나무·울타리와 3.5m+ 여유 확보)
  if (assetRegistry.hasCustomModel("plaza-pergola")) {
    const pergolaSpots: readonly [number, number, number, boolean][] = [
      [-13.0, -1.6, 0.30, true],  // 광장 서쪽 쉼터 아치 (우물·원탁·소집종·가로등·자작나무 완전 이격)
      [14.6, -4.6, -0.45, true],  // 광장 동북쪽 산책 아치 (풍차·게시판·연못·울타리 완전 이격)
      [-66.0, -26.0, 0.82, false],
      [68.0, -26.0, -0.78, false],
      [15.0, 74.0, 3.05, false],
      [-12.0, -178.0, 0.20, false],
      [186.0, -18.0, -1.40, false],
      [-186.0, -18.0, 1.40, false],
    ];
    for (const [px, pz, pyaw, inPlaza] of pergolaSpots) {
      if (NAVAL_BASE_ENABLED && inPlaza) continue;
      if (!inPlaza && !isClearPropSpot(ctx, pass, px, pz, 2.8)) continue;
      if (hasPropOverlap(ctx, pass, px, pz, 2.4)) continue;
      if (placedTrees.touches(px, pz, 3.6)) continue;
      const py = getTerrainBaseHeight(ctx, px, pz);
      if (py < 0.16) continue;
      queueInstancedSlot(ctx, "plaza-pergola", { x: px, y: py, z: pz, rotationY: pyaw, scale: 1.0 });
      // 가운데는 뚫려 있으므로 네 주춧돌 발밑에만 접지 그림자를 둔다.
      const cosYaw = Math.cos(pyaw);
      const sinYaw = Math.sin(pyaw);
      for (const footX of [-1.21, 1.21]) {
        for (const footZ of [-0.64, 0.64]) {
          addContactShadow(ctx, bucketBuilder, px + footX * cosYaw + footZ * sinYaw, pz - footX * sinYaw + footZ * cosYaw, 0.34);
        }
      }
      addGrassClearZone(ctx, px, pz, 2.15);
      placedMicroProps.add(px, pz, 2.6);
    }
  }
}

/** 광장 외곽 이끼 바위를 놓는다. */
export function placeHeroBoulders(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, placedMicroProps } = pass;

  // (c) 광장 외곽 이끼 바위(mossy-boulder.glb) + 강폭에 맞춘 절차형 수변 징검다리
  if (assetRegistry.hasCustomModel("mossy-boulder")) {
    const heroBoulders: readonly [number, number, number][] = [
      [15.4, 6.0, 0.96],
      [-16.4, -4.2, 1.02],
    ];
    for (const [bx, bz, bsc] of heroBoulders) {
      const by = getTerrainBaseHeight(ctx, bx, bz);
      if (by >= 0.16 && !isInBrookChannel(bx, bz, 1.4) && !hasPropOverlap(ctx, pass, bx, bz, 1.6)) {
        queueInstancedSlot(ctx, "mossy-boulder", { x: bx, y: by - 0.03, z: bz, rotationY: hash2(bx, bz) * Math.PI * 2, scale: bsc });
        addContactShadow(ctx, bucketBuilder, bx, bz, 1.05 * bsc, 0.85 * bsc);
        addGrassClearZone(ctx, bx, bz, 1.25 * bsc);
        ctx.spatial.colliders.push({ x: bx, z: bz, r: 0.92 * bsc });
        placedMicroProps.add(bx, bz, 1.6);
      }
    }
  }
}

/** 외곽 목초지 건초 더미를 놓는다. */
export function placeOuterHayBales(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, placedMicroProps } = pass;

  // (g) 외곽 목초지·풍차 언덕 전원 건초 더미 (hay-bale.glb)
  if (assetRegistry.hasCustomModel("hay-bale")) {
    const hayCandidates: readonly [number, number, number][] = [
      [-14.0, -134.0, 0.4],
      [32.0, -132.0, -0.6],
      [-136.0, -8.0, 1.2],
      [-62.0, -112.0, 0.7],
      [110.0, 138.0, -1.8],
      [136.0, -8.0, -1.1],
      [-36.0, 134.0, 2.8],
      [38.0, 132.0, -2.7],
      [108.0, -214.0, 0.5],
      [336.0, -256.0, -0.9],
      [337.0, -238.0, 1.6],
      [-224.0, -346.0, 0.3],
      [-244.0, -345.0, 2.1],
      [-242.0, 346.0, -0.4],
      [-262.0, 345.0, 1.1],
      [222.0, 346.0, 2.4],
      [340.0, 186.0, -1.3],
      [-152.0, -320.0, 0.9],
      [174.0, -126.0, 0.2],
      [-174.0, 126.0, 2.9],
    ];
    for (const [hx, hz, hyaw] of hayCandidates) {
      if (!isClearPropSpot(ctx, pass, hx, hz, 2.4) || hasPropOverlap(ctx, pass, hx, hz, 2.0)) continue;
      const hy = getTerrainBaseHeight(ctx, hx, hz);
      const hsc = 0.92 + hash2(hx, hz) * 0.24;
      queueInstancedSlot(ctx, "hay-bale", { x: hx, y: hy - 0.02, z: hz, rotationY: hyaw, scale: hsc });
      addContactShadow(ctx, bucketBuilder, hx, hz, 1.15 * hsc, 0.95 * hsc, hyaw);
      addGrassClearZone(ctx, hx, hz, 1.35 * hsc);
      ctx.spatial.colliders.push({ x: hx, z: hz, r: 0.95 * hsc });
      placedMicroProps.add(hx, hz, 2.0);
    }
  }
}

/** 내곽 공원 건초 더미를 놓는다. */
export function placeInnerHayBales(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, placedMicroProps } = pass;
  if (assetRegistry.hasCustomModel("hay-bale")) {
    const innerHaySpots: readonly [number, number, number][] = [
      [-28.0, -24.0, 0.55],
      [29.0, -23.0, -0.75],
      [-30.0, 26.0, 2.15],
      [30.0, 25.0, -2.05],
    ];
    for (const [hx, hz, hyaw] of innerHaySpots) {
      if (!isClearPropSpot(ctx, pass, hx, hz, 2.2) || hasPropOverlap(ctx, pass, hx, hz, 1.9)) continue;
      const hy = getTerrainBaseHeight(ctx, hx, hz);
      queueInstancedSlot(ctx, "hay-bale", { x: hx, y: hy - 0.02, z: hz, rotationY: hyaw, scale: 0.96 });
      addContactShadow(ctx, bucketBuilder, hx, hz, 1.1, 0.9, hyaw);
      addGrassClearZone(ctx, hx, hz, 1.25);
      ctx.spatial.colliders.push({ x: hx, z: hz, r: 0.92 });
      placedMicroProps.add(hx, hz, 1.9);
    }
  }
}
