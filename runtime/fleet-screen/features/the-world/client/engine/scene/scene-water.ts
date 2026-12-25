/** 시냇물 수면, 목교, 수변 식물, 낚시터. */

import {
  CircleGeometry,
  GLSL3,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  RingGeometry,
  ShaderMaterial,
  TorusGeometry,
  Vector3,
  Vector4,
} from "three";

import { BROOK_SPAN_HALF_X, brookProfile, brookSlope, distanceToBrookEdge } from "../brook-geometry.js";
import { getUnitGeometries, type InstancedBucketBuilder, markSharedGeometry } from "../instanced-buckets.js";
import { BROOK_FRAGMENT, BROOK_MAX_WARM_LIGHTS, BROOK_VERTEX } from "../meadow-shaders.js";
import { paintIceHole } from "../world-prop-geometry.js";
import { WORLD_BROOK_PLANE_SEGMENTS_X, WORLD_BROOK_PLANE_WIDTH } from "../world-scale.js";
import { BRIDGE_BANK_Y, BRIDGES, fromBridgeLocal } from "./scene-bridges.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";
import { hash2 } from "./scene-math.js";
import { addContactShadow } from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { minRoadDistance } from "./scene-road-query.js";
import { mountTexturedPlaque } from "./scene-signage.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import { addCameraOccluder, addGrassClearZone } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import type { FishingSpotAnchor } from "./scene-types.js";
import type { SceneFrame } from "./scene-update.js";

export interface WaterState {
  brookGeo: PlaneGeometry;
  brookWarmLightUniforms: Vector4[];
  brookWarmLightCandidates: { readonly x: number; readonly z: number; readonly radius: number; readonly strength: number }[];
  brookWarmTopIdx: Int32Array;
  brookWarmTopDist2: Float64Array;
  brookMat: ShaderMaterial;
  brookMesh: Mesh<PlaneGeometry, ShaderMaterial>;
  fishingSpotAnchors: FishingSpotAnchor[];
  lilypadGroup: Group | null;
  iceHoleGroup: Group | null;
  dockIceHoleWaterGeo: CircleGeometry;
  dockIceHoleRimGeo: RingGeometry;
  dockIceHoleRidgeGeo: TorusGeometry;
  matDockIceHoleWater: MeshStandardMaterial;
  matDockIceHoleFrost: MeshStandardMaterial;
}

const BROOK_WATER_Y = -0.045;
const BROOK_STEPPING_STONE_XS: readonly number[] = [-142.0, -98.0, -52.0, -26.0, 18.5, 50.0, 96.0, 140.0];

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initWaterState(ctx: SceneContext): void {
  ctx.water.brookWarmLightUniforms = Array.from({ length: BROOK_MAX_WARM_LIGHTS }, () => new Vector4(0, 0, 1, 0));
  ctx.water.brookWarmLightCandidates = [];
  ctx.water.brookWarmTopIdx = new Int32Array(BROOK_MAX_WARM_LIGHTS);
  ctx.water.brookWarmTopDist2 = new Float64Array(BROOK_MAX_WARM_LIGHTS);
  ctx.water.fishingSpotAnchors = [];
  ctx.water.lilypadGroup = null;
  ctx.water.iceHoleGroup = null;
}

/** 시냇물 수면을 만든다. */
export function setupBrookWater(ctx: SceneContext): void {
  const { meadowSnowUniform, root } = ctx.core;
  const { brookWarmLightUniforms } = ctx.water;

  // 2. 시냇물 & 연못 수면 메쉬 (|x| <= 172, S자 곡류 전체 커버 · 픽셀 단위 해석 수변 블렌딩)
  const brookGeo = (ctx.water.brookGeo = new PlaneGeometry(WORLD_BROOK_PLANE_WIDTH, 56, WORLD_BROOK_PLANE_SEGMENTS_X, 28));
  brookGeo.rotateX(-Math.PI * 0.5);
  const brookMat = (ctx.water.brookMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uRain: { value: 0 },
      uSnow: meadowSnowUniform,
      uSunDir: { value: new Vector3(0.5, 0.85, 0.4) },
      uWarmLights: { value: brookWarmLightUniforms },
      uWarmLightCount: { value: 0 },
    },
    vertexShader: BROOK_VERTEX,
    fragmentShader: BROOK_FRAGMENT,
  }));
  const brookMesh = (ctx.water.brookMesh = new Mesh(brookGeo, brookMat));
  brookMesh.position.set(0, BROOK_WATER_Y, 14.5);
  root.add(brookMesh);
}

/** 얼음낚시 구멍 지오메트리를 만든다. */
export function setupIceHoles(ctx: SceneContext): void {
  // 결빙 시 낚시터 앞 얼음낚시 구멍 공용 지오메트리·머티리얼 (리빌드 간 공유, dispose 시 1회 해제)
  const dockIceHoleWaterGeo = (ctx.water.dockIceHoleWaterGeo = markSharedGeometry(new CircleGeometry(0.54, 24)));
  dockIceHoleWaterGeo.rotateX(-Math.PI * 0.5);
  const dockIceHoleRimGeo = (ctx.water.dockIceHoleRimGeo = markSharedGeometry(new RingGeometry(0.50, 0.74, 24)));
  dockIceHoleRimGeo.rotateX(-Math.PI * 0.5);
  const dockIceHoleRidgeGeo = (ctx.water.dockIceHoleRidgeGeo = markSharedGeometry(new TorusGeometry(0.56, 0.062, 8, 24)));
  dockIceHoleRidgeGeo.rotateX(Math.PI * 0.5);
  paintIceHole(dockIceHoleWaterGeo, dockIceHoleRimGeo, dockIceHoleRidgeGeo);
  ctx.water.matDockIceHoleWater = ownMat(ctx, new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.24,
    metalness: 0.12,
  }));
  ctx.water.matDockIceHoleFrost = ownMat(ctx, new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.04,
  }));
}

/** 시냇물 횡단 아치 목교(동/서 2기) + 연못 수련잎/연꽃/갈대 */
export function buildBrookBridgesAndFlora(ctx: SceneContext, b: InstancedBucketBuilder): void {
  const { assetRegistry } = ctx.core;
  const {
    matFoliageBase, matLotus, matPad, matSteppingStone, matSteppingWet, matStone, matStoneDark, matTimber, matWood,
    matWoodLight,
  } = ctx.materials;
  const hasCustomBridge = assetRegistry.hasCustomModel("bridge");
  for (const bridge of BRIDGES) {
    // 다리 양끝 진입로와 중앙부 풀/꽃 관통 제거 (북단/남단 교대 이음새 여유 확대)
    const endA = fromBridgeLocal(bridge, 0, -bridge.halfSpan);
    const endB = fromBridgeLocal(bridge, 0, bridge.halfSpan);
    addGrassClearZone(ctx, endA.x, endA.z, 2.70);
    addGrassClearZone(ctx, endB.x, endB.z, 2.70);
    addGrassClearZone(ctx, bridge.x, bridge.z, 2.55);
    if (hasCustomBridge) {
      // bridge.glb는 코어 스팬 7.40m(진입 경사로 포함 7.92m), 데크 폭 2.68m, 기초 하단 Z=-0.80m 기준
      // world-asset-registry가 boundsMinY(-0.80)를 0으로 정규화하므로 y=-0.80에 배치해 데크 양단(0.44m)·정점(0.88m)을 지형/충돌과 1:1 정렬
      queueInstancedSlot(ctx, "bridge", {
        x: bridge.x,
        y: -0.80,
        z: bridge.z,
        rotationY: bridge.yaw + Math.PI * 0.5,
        scaleX: (bridge.halfSpan * 2) / 7.40,
        scaleY: 1.0,
        scaleZ: (bridge.deckHalfWidth * 2) / 2.68,
      });
    } else {
      b.withFrame(bridge.x, 0, bridge.z, bridge.yaw, 1, () => {
        const halfSpan = bridge.halfSpan;
        const steps = 12;
        for (let i = 0; i <= steps; i += 1) {
          const u = (i / steps) * 2 - 1;
          const lz = u * halfSpan;
          const archY = 0.32 + Math.cos(u * Math.PI * 0.5) * 0.44;
          b.addBox(i % 2 === 0 ? matWood : matWoodLight, [0, archY, lz], [2.45, 0.12, 0.50], undefined, { receiveShadow: true });
          if (i % 3 === 0) {
            for (const side of [-1.14, 1.14]) {
              b.addBox(matTimber, [side, archY + 0.38, lz], [0.11, 0.78, 0.11]);
            }
          }
        }
        for (const side of [-1.14, 1.14]) {
          for (let i = 0; i < steps; i += 1) {
            const u0 = (i / steps) * 2 - 1;
            const u1 = ((i + 1) / steps) * 2 - 1;
            const z0 = u0 * halfSpan;
            const z1 = u1 * halfSpan;
            const y0 = 0.74 + Math.cos(u0 * Math.PI * 0.5) * 0.44;
            const y1 = 0.74 + Math.cos(u1 * Math.PI * 0.5) * 0.44;
            const segLen = Math.hypot(z1 - z0, y1 - y0);
            b.addBox(matWood, [side, (y0 + y1) * 0.5, (z0 + z1) * 0.5], [0.08, 0.08, segLen + 0.04], [-Math.atan2(y1 - y0, z1 - z0), 0, 0]);
          }
        }
      });
    }

    // V3: 다리 양끝 낮은 회화풍 석재 교대·날개벽·목재 말뚝 받침 및 수변 잔자갈 마감 (보행 폭 |localX| <= walkHalfWidth 완전 보존)
    b.withFrame(bridge.x, 0, bridge.z, bridge.yaw, 1, () => {
      const hs = bridge.halfSpan;
      const hw = bridge.deckHalfWidth;
      const pierX = hw + 0.16;
      const pilingZ = hs * 0.52;
      const pilingArchY = BRIDGE_BANK_Y + Math.cos((pilingZ / hs) * Math.PI * 0.5) * 0.44;
      const pilingX = hw - 0.22;

      for (const endSign of [-1, 1] as const) {
        // 1) 다리 데크 하부 석재 기초 턱(sill): 양안 경사와 데크 아래 틈새·회백 평면 노출을 자연스럽게 막음
        b.addBox(
          matStoneDark,
          [0, -0.10, endSign * (hs - 0.76)],
          [hw * 2.12, 0.96, 1.24],
          undefined,
          { castShadow: true, receiveShadow: true },
        );
        b.addBox(
          matStone,
          [0, 0.34, endSign * (hs - 0.30)],
          [hw * 2.08, 0.18, 0.92],
          undefined,
          { receiveShadow: true },
        );

        // 2) 좌·우 낮은 회화풍 석재 교대 받침석 & 바깥으로 완만히 벌어진 석재 날개벽(wing wall)
        for (const side of [-1, 1] as const) {
          b.addBox(
            matStoneDark,
            [side * pierX, -0.02, endSign * (hs - 0.54)],
            [0.64, 1.06, 1.18],
            undefined,
            { castShadow: true, receiveShadow: true },
          );
          b.addBox(
            matStone,
            [side * pierX, 0.54, endSign * (hs - 0.54)],
            [0.72, 0.16, 1.26],
            undefined,
            { castShadow: true, receiveShadow: true },
          );
          // 바깥쪽 단차 석재 날개벽 (제방 경사로 자연스레 스며드는 계단형 마감)
          b.addBox(
            matStoneDark,
            [side * (pierX + 0.36), 0.08, endSign * (hs + 0.06)],
            [0.52, 0.80, 0.92],
            [0, -side * endSign * 0.42, 0],
            { castShadow: true, receiveShadow: true },
          );
          b.addBox(
            matStone,
            [side * (pierX + 0.36), 0.49, endSign * (hs + 0.06)],
            [0.58, 0.12, 0.98],
            [0, -side * endSign * 0.42, 0],
            { castShadow: true, receiveShadow: true },
          );
          b.addBox(
            matStoneDark,
            [side * (pierX + 0.68), 0.16, endSign * (hs + 0.56)],
            [0.44, 0.54, 0.64],
            [0, -side * endSign * 0.56, 0],
            { receiveShadow: true },
          );

          // 3) 수변 물속까지 단단히 박힌 목재 말뚝 받침 + 젖은 강돌 기단 칼라
          const pilingTop = pilingArchY - 0.08;
          const pilingH = pilingTop - (-0.72);
          b.addCylinder(
            matTimber,
            [side * pilingX, -0.72 + pilingH * 0.5, endSign * pilingZ],
            [0.24, pilingH, 0.24],
            undefined,
            { tapered: true, castShadow: true, receiveShadow: true },
          );
          // 물가 안쪽 보조 말뚝 (수변 결착감 보강)
          const outerPilingH = 0.62 - (-0.68);
          b.addCylinder(
            matTimber,
            [side * (pierX - 0.04), -0.68 + outerPilingH * 0.5, endSign * (hs - 1.18)],
            [0.20, outerPilingH, 0.20],
            undefined,
            { tapered: true, castShadow: true, receiveShadow: true },
          );
          // 말뚝 발치 젖은 강돌 칼라
          b.addDodeca(
            matSteppingWet,
            [side * pilingX, BROOK_WATER_Y - 0.03, endSign * pilingZ],
            [0.44, 0.24, 0.42],
            [0.12, side * 0.7 + endSign * 0.4, 0.08],
            { flat: true, receiveShadow: true },
          );
        }

        // 좌·우 말뚝을 묶는 아치 하부 원목 가로보 (교량 하부 구조 일체감)
        b.addBox(
          matWood,
          [0, pilingArchY - 0.16, endSign * pilingZ],
          [hw * 1.98, 0.14, 0.18],
          undefined,
          { castShadow: true, receiveShadow: true },
        );
      }
    });

    // 4) 다리 양안 수변 잔자갈·강돌 클러스터 (석재 교대·수면 페이드·제방 이음새 자연 마감)
    const pebbleSeeds: readonly [number, number, number, boolean][] = [
      [0.46, 0.54, 0.42, true],
      [0.82, 0.64, 0.34, true],
      [0.58, 0.78, 0.38, false],
      [1.04, 0.86, 0.30, false],
      [0.34, 0.94, 0.28, false],
    ];
    for (const endSign of [-1, 1] as const) {
      for (const side of [-1, 1] as const) {
        for (let pi = 0; pi < pebbleSeeds.length; pi += 1) {
          const [latOff, spanFrac, rad, isWet] = pebbleSeeds[pi]!;
          const lx = side * (bridge.deckHalfWidth + latOff + (hash2(bridge.x + pi, endSign * 3.1 + side) - 0.5) * 0.22);
          const lz = endSign * (bridge.halfSpan * spanFrac + (hash2(bridge.z + pi, side * 4.7 + endSign) - 0.5) * 0.28);
          const wp = fromBridgeLocal(bridge, lx, lz);
          const gy = getTerrainBaseHeight(ctx, wp.x, wp.z);
          const py = isWet ? Math.min(BROOK_WATER_Y + 0.02, Math.max(gy, BROOK_WATER_Y - 0.14)) : gy - 0.02;
          const sc = rad * (0.85 + hash2(wp.x, wp.z) * 0.35);
          b.addDodeca(
            isWet ? matSteppingWet : matSteppingStone,
            [wp.x, py + sc * 0.18, wp.z],
            [sc * 1.25, sc * 0.52, sc * 1.05],
            [0.15 * (pi % 3), hash2(wp.z, wp.x) * Math.PI, 0.1 * ((pi + 1) % 2)],
            { flat: true, receiveShadow: true },
          );
        }
      }
    }
  }

  const padCoords: [number, number, boolean][] = [];
  const brookMaxFloraX = Math.max(78, BROOK_SPAN_HALF_X - 5);
  for (let px = -brookMaxFloraX; px <= brookMaxFloraX; px += 6.8) {
    const jitterX = px + (hash2(px * 0.7, 3.1) - 0.5) * 2.8;
    if (BRIDGES.some((br) => Math.abs(jitterX - br.x) < 3.4)) continue;
    if (BROOK_STEPPING_STONE_XS.some((sx) => Math.abs(jitterX - sx) < 2.4)) continue;
    const bp = brookProfile(jitterX);
    const lat = (hash2(jitterX, 7.9) - 0.5) * Math.max(0.7, bp.halfWidth * 0.66);
    const hasFlower = hash2(jitterX * 1.3, 19.7) > 0.34;
    padCoords.push([jitterX, bp.centerZ + lat, hasFlower]);
  }
  const hasCustomLilypad = assetRegistry.hasCustomModel("lilypad");
  const unitGeos = hasCustomLilypad ? null : getUnitGeometries();
  for (const [px, pz, hasFlower] of padCoords) {
    if (hasCustomLilypad) {
      queueInstancedSlot(ctx, "lilypad", {
        x: px,
        y: BROOK_WATER_Y + 0.015,
        z: pz,
        rotationY: hash2(px, pz) * Math.PI * 2,
        scale: 0.88 + hash2(pz, px) * 0.38,
      });
    } else if (ctx.water.lilypadGroup && unitGeos) {
      const padMesh = new Mesh(unitGeos.cylinder, matPad);
      padMesh.position.set(px, BROOK_WATER_Y + 0.015, pz);
      padMesh.scale.set(0.72, 0.03, 0.72);
      ctx.water.lilypadGroup.add(padMesh);
      if (hasFlower) {
        const lotusMesh = new Mesh(unitGeos.cone, matLotus);
        lotusMesh.position.set(px, BROOK_WATER_Y + 0.09, pz);
        lotusMesh.scale.set(0.28, 0.16, 0.28);
        lotusMesh.rotation.set(Math.PI, 0, 0);
        ctx.water.lilypadGroup.add(lotusMesh);
      }
    }
  }

  // 시냇물 양쪽 강변 이끼 낀 강돌 클러스터 (river-rock.glb — 낚시터·징검다리·목교 회피 후 기록해 부들 관통 방지)
  const placedBankRocks: { readonly x: number; readonly z: number }[] = [];
  if (assetRegistry.hasCustomModel("river-rock")) {
    const rockSpots: [number, number][] = [];
    for (let rx = -(BROOK_SPAN_HALF_X - 4.5); rx <= BROOK_SPAN_HALF_X - 4.5; rx += 5.4) {
      const jx = rx + (hash2(rx * 1.7, 5.2) - 0.5) * 2.1;
      const bankSide = hash2(rx * 0.9, 8.4) > 0.5 ? 1 : -1;
      rockSpots.push([jx, bankSide]);
    }
    for (const [rx, bankSide] of rockSpots) {
      if (BRIDGES.some((br) => Math.abs(rx - br.x) < 2.8)) continue;
      if (BROOK_STEPPING_STONE_XS.some((sx) => Math.abs(rx - sx) < 2.2)) continue;
      const bp = brookProfile(rx);
      const rz = bp.centerZ + bankSide * (bp.halfWidth + 0.42);
      if (ctx.water.fishingSpotAnchors.some((fa) => Math.hypot(rx - fa.x, rz - fa.z) < 2.6)) continue;
      const gy = getTerrainBaseHeight(ctx, rx, rz);
      if (gy < -0.15) continue;
      queueInstancedSlot(ctx, "river-rock", {
        x: rx,
        y: gy - 0.06,
        z: rz,
        rotationY: hash2(rx * 1.7, rz) * Math.PI * 2,
        scale: 0.78 + hash2(rz * 1.3, rx) * 0.48,
      });
      placedBankRocks.push({ x: rx, z: rz });
    }
  }

  const reedSpots: [number, number][] = [];
  const reedStep = 4.6;
  for (let rx = -(BROOK_SPAN_HALF_X - 4.5); rx <= BROOK_SPAN_HALF_X - 4.5; rx += reedStep) {
    const jx = rx + (hash2(rx * 1.1, 4.3) - 0.5) * 1.8;
    const bankSide = hash2(rx * 2.3, 9.1) > 0.5 ? 1 : -1;
    reedSpots.push([jx, bankSide]);
    if (hash2(rx * 3.7, 2.9) > 0.62) {
      reedSpots.push([jx + (hash2(rx, 6.1) - 0.5) * 1.6, -bankSide]);
    }
  }
  const hasCustomReeds = assetRegistry.hasCustomModel("reeds");
  for (const [rx, bankSide] of reedSpots) {
    if (BRIDGES.some((br) => Math.abs(rx - br.x) < 2.6)) continue;
    if (BROOK_STEPPING_STONE_XS.some((sx) => Math.abs(rx - sx) < 2.1)) continue;
    const bp = brookProfile(rx);
    const rz = bp.centerZ + bankSide * (bp.halfWidth + 0.34);
    if (ctx.water.fishingSpotAnchors.some((fa) => Math.hypot(rx - fa.x, rz - fa.z) < 2.5)) continue;
    if (placedBankRocks.some((rk) => Math.hypot(rx - rk.x, rz - rk.z) < 1.35)) continue;
    const reedScale = 0.85 + hash2(rz, rx) * 0.40;
    if (hasCustomReeds) {
      const gy = Math.max(-0.08, getTerrainBaseHeight(ctx, rx, rz));
      queueInstancedSlot(ctx, "reeds", {
        x: rx,
        y: gy - 0.04,
        z: rz,
        rotationY: hash2(rx, rz) * Math.PI * 2,
        scale: reedScale,
      });
      addCameraOccluder(ctx, rx, rz, 0.58 * reedScale, 1.42 * reedScale, 0, "foliage");
    } else if (bankSide < 0) {
      b.addCylinder(matFoliageBase, [rx, 0.18, rz], [0.055, 0.85, 0.055], undefined, { color: 0x3e9e4c });
      b.addCylinder(matTimber, [rx, 0.48, rz], [0.11, 0.24, 0.11]);
      addCameraOccluder(ctx, rx, rz, 0.48, 1.18, 0, "foliage");
    }
  }

  // 시냇물 양끝(±BROOK_SPAN_HALF_X) 이끼 바위 샘물 클러스터 + 바위 외곽 갈대 마감 (샘물 바위 안쪽까지 물길 연속 연결)
  const hasCustomRock = assetRegistry.hasCustomModel("river-rock");
  for (const endSign of [-1, 1] as const) {
    const endX = endSign * (BROOK_SPAN_HALF_X - 0.8);
    const bpEnd = brookProfile(endX);
    const springRocks: { readonly x: number; readonly z: number }[] = [];
    const rockOffsets: readonly [number, number, number][] = [
      [0.45 * endSign, 0, 1.95],
      [-0.45 * endSign, -1.35, 1.42],
      [-0.40 * endSign, 1.38, 1.48],
      [1.15 * endSign, -0.78, 1.62],
      [1.08 * endSign, 0.84, 1.54],
      [-1.85 * endSign, -1.78, 1.08],
      [-1.75 * endSign, 1.78, 1.12],
    ];
    for (let ri = 0; ri < rockOffsets.length; ri += 1) {
      const [ox, oz, sc] = rockOffsets[ri]!;
      const rx = endX + ox;
      const rz = bpEnd.centerZ + oz;
      const ry = Math.max(-0.22, getTerrainBaseHeight(ctx, rx, rz));
      springRocks.push({ x: rx, z: rz });
      if (hasCustomRock) {
        queueInstancedSlot(ctx, "river-rock", {
          x: rx,
          y: ry - 0.07,
          z: rz,
          rotationY: hash2(rx, rz) * Math.PI * 2,
          scale: sc * 1.12,
        });
      } else {
        b.addDodeca(
          ri % 2 === 0 ? matStone : matStoneDark,
          [rx, ry + 0.35 * sc, rz],
          [0.95 * sc, 0.68 * sc, 0.88 * sc],
          [0.18 * ri, hash2(rx, rz) * Math.PI, 0.12],
          { flat: true, castShadow: true, receiveShadow: true },
        );
      }
    }
    // 샘물 바위 외곽 갈대 다발 4기 (바위 중심 관통 회피)
    for (const reedOff of [[-3.1, -1.9], [-2.9, 1.9], [-0.2, -2.65], [-0.3, 2.65]] as const) {
      const rx = endX + reedOff[0] * endSign;
      const rz = bpEnd.centerZ + reedOff[1];
      if (springRocks.some((sr) => Math.hypot(rx - sr.x, rz - sr.z) < 1.35)) continue;
      const ry = Math.max(-0.08, getTerrainBaseHeight(ctx, rx, rz));
      const endReedScale = 1.05 + hash2(rz, rx) * 0.35;
      if (hasCustomReeds) {
        queueInstancedSlot(ctx, "reeds", {
          x: rx,
          y: ry - 0.04,
          z: rz,
          rotationY: hash2(rx, rz) * Math.PI * 2,
          scale: endReedScale,
        });
        addCameraOccluder(ctx, rx, rz, 0.58 * endReedScale, 1.42 * endReedScale, 0, "foliage");
      } else {
        b.addCylinder(matFoliageBase, [rx, ry + 0.35, rz], [0.06, 0.92, 0.06], undefined, { color: 0x3e9e4c });
        addCameraOccluder(ctx, rx, rz, 0.48, 1.22, 0, "foliage");
      }
    }
  }
}

/** 시냇가 상시 3D 낚시 포인트 표식 (나무 말뚝 + 작은 낚시 팻말 + 물결 랜턴 찌, 멀리서도 인지 가능) */
export function buildFishingSpotMarkers(ctx: SceneContext, b: InstancedBucketBuilder, parent: Group): void {
  const { assetRegistry } = ctx.core;
  const {
    matAccentBase, matBark, matBrass, matFishingSign, matIron, matLanternGlass, matTimber, matWood, matWoodLight,
  } = ctx.materials;
  const { fishingPlaqueGeo } = ctx.signage;
  const {
    dockIceHoleRidgeGeo, dockIceHoleRimGeo, dockIceHoleWaterGeo, matDockIceHoleFrost, matDockIceHoleWater,
  } = ctx.water;
  const { matBellRope } = ctx.plaza;
  const spots: readonly [number, number][] = [
    [1.4, -1],   // 중앙 광장 남측 정면 시냇가 대표 낚시 포인트
    [19.5, -1],  // 동부 연못 낚시 포인트
    [-28.5, -1], // 서부 강변 낚시 포인트
    [82.0, -1],  // 동외곽 만곡 낚시 포인트
    [-84.0, 1],  // 서외곽 만곡 낚시 포인트
  ];
  for (const [fx, bankSide] of spots) {
    if (BRIDGES.some((br) => Math.abs(fx - br.x) < 4.0)) continue;
    const bp = brookProfile(fx);
    const fz = bp.centerZ + bankSide * (bp.halfWidth + 1.05);
    const fy = getTerrainBaseHeight(ctx, fx, fz);
    if (fy < 0.14) continue;
    const rd = minRoadDistance(ctx, fx, fz);
    if (rd.dist < rd.halfWidth + 0.85) continue;
    if (ctx.core.currentVillages.some((v) => Math.hypot(fx - v.x, fz - v.z) < v.radius + 1.8)) continue;

    // 광장/산책로 방향을 향해 팻말이 잘 보이도록 정렬 (북안은 -Z 쪽을 바라봄)
    const signYaw = bankSide < 0 ? Math.PI : 0;
    const cosY = Math.cos(signYaw);
    const sinY = Math.sin(signYaw);

    const hasCustomFishingDock = assetRegistry.hasCustomModel("fishing-dock");
    if (hasCustomFishingDock) {
      queueInstancedSlot(ctx, "fishing-dock", {
        x: fx,
        y: fy,
        z: fz,
        rotationY: signYaw,
      });
    } else b.withFrame(fx, fy, fz, signYaw, 1, () => {
      // 강변 나무 데크 발판 + 2개의 짧은 계류 말뚝 + 로프 감김
      b.addBox(matWood, [0, 0.06, -0.52], [1.32, 0.10, 0.62], undefined, { receiveShadow: true });
      b.addBox(matWoodLight, [0, 0.06, -0.84], [1.26, 0.09, 0.24], undefined, { receiveShadow: true });
      b.addCylinder(matBark, [-0.56, 0.34, -0.68], [0.16, 0.72, 0.16], undefined, { tapered: true, castShadow: true });
      b.addCylinder(matBark, [0.56, 0.28, -0.62], [0.15, 0.58, 0.15], undefined, { tapered: true, castShadow: true });
      b.addTorus(matBellRope, [-0.56, 0.54, -0.68], [0.18, 0.22, 0.18]);
      // 높은 낚시 표식 나무 기둥 + 횡목 + 황동 걸이 고리 + 팻말 프레임
      b.addCylinder(matTimber, [0.02, 0.96, 0.05], [0.15, 1.94, 0.15], undefined, { tapered: true, castShadow: true });
      b.addSphere(matBrass, [0.02, 1.96, 0.05], [0.15, 0.15, 0.15]);
      b.addBox(matTimber, [0.34, 1.76, 0.05], [0.84, 0.09, 0.09], undefined, { castShadow: true });
      b.addBox(matWood, [0.16, 1.56, 0.05], [0.34, 0.07, 0.07], [0, 0, 0.72]);
      // 매달린 작은 낚시 팻말 목재 판 + 쇠고리 2개
      b.addCylinder(matIron, [0.22, 1.66, 0.05], [0.025, 0.16, 0.025]);
      b.addCylinder(matIron, [0.62, 1.66, 0.05], [0.025, 0.16, 0.025]);
      b.addBox(matWoodLight, [0.42, 1.38, 0.05], [0.74, 0.46, 0.055], undefined, { castShadow: true });
      // 횡목 끝 미니 야간 발광 찌 랜턴 (멀리서도 낚시 포인트 인지)
      b.addCylinder(matIron, [0.74, 1.66, 0.05], [0.02, 0.18, 0.02]);
      b.addCylinder(matLanternGlass, [0.74, 1.50, 0.05], [0.14, 0.18, 0.14]);
      b.addSphere(matAccentBase, [0.74, 1.59, 0.05], [0.13, 0.08, 0.13], undefined, { color: 0xef4444 });
    });

    // 앞/뒤 양면에 선명한 낚시터 캔버스 텍스처 팻말 부착
    const pLocalX = 0.42;
    const pLocalZ = 0.05;
    const px = fx + pLocalX * cosY + pLocalZ * sinY;
    const pz = fz - pLocalX * sinY + pLocalZ * cosY;
    const nX = sinY * 0.032;
    const nZ = cosY * 0.032;
    mountTexturedPlaque(ctx, parent, matFishingSign, px + nX, fy + 1.38, pz + nZ, 0.68, 0.42, signYaw, 0, fishingPlaqueGeo);

    addContactShadow(ctx, b, fx, fz - 0.35 * bankSide, 0.95, 0.78, signYaw);
    addGrassClearZone(ctx, fx, fz, 1.65);
    ctx.spatial.colliders.push({ x: fx, z: fz + 0.05, r: 0.36 });
    ctx.water.fishingSpotAnchors.push({ x: fx, z: fz, yaw: signYaw });

    // 눈 날씨 결빙 시 각 낚시터 앞 강면에 얼음낚시 구멍 배치 (해빙 시 iceHoleGroup.visible=false로 숨김)
    if (ctx.water.iceHoleGroup) {
      const holeZ = bp.centerZ + bankSide * Math.min(0.45, bp.halfWidth * 0.25);
      const holeSpot = new Group();
      holeSpot.position.set(fx, BROOK_WATER_Y + 0.018, holeZ);
      const waterDisc = new Mesh(dockIceHoleWaterGeo, matDockIceHoleWater);
      waterDisc.renderOrder = 3;
      holeSpot.add(waterDisc);
      const rimRing = new Mesh(dockIceHoleRimGeo, matDockIceHoleFrost);
      rimRing.position.y = 0.008;
      rimRing.renderOrder = 4;
      holeSpot.add(rimRing);
      const ridgeTorus = new Mesh(dockIceHoleRidgeGeo, matDockIceHoleFrost);
      ridgeTorus.position.y = 0.016;
      ridgeTorus.renderOrder = 4;
      holeSpot.add(ridgeTorus);
      ctx.water.iceHoleGroup.add(holeSpot);
    }
  }
}

/** 강폭에 맞춘 수변 징검다리를 놓는다. */
export function placeBrookSteppingStones(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { matSteppingStone, matSteppingWet } = ctx.materials;
  const { bucketBuilder } = pass;

  // 수변 징검다리 — 강바닥까지 부드럽게 뿌리 내린 자연 둥근 강돌 열 (벽돌 기둥·공중 부양·저폴리 초록 다면체 없음, 0 추가 draw call)
  for (let i = 0; i < BROOK_STEPPING_STONE_XS.length; i += 1) {
    const sx = BROOK_STEPPING_STONE_XS[i]!;
    if (Math.abs(sx) > BROOK_SPAN_HALF_X - 8) continue;
    if (BRIDGES.some((br) => Math.abs(sx - br.x) < 6.5)) continue;
    const bp = brookProfile(sx);
    const slope = brookSlope(sx);
    const invLen = 1 / Math.hypot(1, slope);
    const tanX = invLen;
    const tanZ = slope * invLen;
    const perpX = -tanZ;
    const perpZ = tanX;
    const spanHalf = Math.max(0.88, bp.halfWidth * 0.72);
    const stoneCount = Math.max(4, Math.min(7, Math.round(bp.halfWidth * 1.95)));
    for (let si = 0; si < stoneCount; si += 1) {
      const u = stoneCount === 1 ? 0 : (si / (stoneCount - 1)) * 2 - 1;
      const along = u * spanHalf;
      const sway = (hash2(sx * 1.7 + si * 3.1, bp.centerZ + si) - 0.5) * 0.30;
      const px = sx + perpX * along + tanX * sway;
      const pz = bp.centerZ + perpZ * along + tanZ * sway;
      const rx = 0.36 + hash2(px, pz * 1.3) * 0.13;
      const rz = 0.28 + hash2(pz, px * 1.7) * 0.11;
      const yaw = hash2(px * 0.9, pz * 1.1) * Math.PI;
      const topY = BROOK_WATER_Y + 0.065 + hash2(px * 2.1, pz) * 0.022;
      const bedY = Math.min(-0.44, getTerrainBaseHeight(ctx, px, pz) - 0.05);
      const wetH = Math.max(0.24, BROOK_WATER_Y + 0.008 - bedY);
      bucketBuilder.withFrame(px, 0, pz, yaw, 1, () => {
        // 수면 아래 젖은 강돌 하부 (강바닥에 넓게 안착해 떠 보이지 않으며 기둥처럼 솟지 않음)
        bucketBuilder.addSphere(
          matSteppingWet,
          [0, bedY + wetH * 0.48, 0],
          [rx * 2.38, wetH * 1.15, rz * 2.38],
          undefined,
          { color: 0xb0d0dc, receiveShadow: true },
        );
        // 물에 젖은 사면과 마른 윗면을 기존 인스턴스 버킷의 색으로 구분한다.
        const stoneMat = si % 3 === 1 ? matSteppingWet : matSteppingStone;
        const warm = rx > 0.425;
        const shoulder = 0.08 * Math.cos(yaw * 2);
        bucketBuilder.addSphere(
          stoneMat,
          [0, topY - 0.105, 0],
          [rx * (2.12 + shoulder), 0.21, rz * (2.12 - shoulder)],
          undefined,
          { color: warm ? 0xe4d5c4 : 0xbacee1, receiveShadow: true },
        );
        // 윗면 가장자리는 사면 안으로 잠기도록 한다.
        bucketBuilder.addSphere(
          matSteppingStone,
          [0, topY - 0.024, 0],
          [rx * (1.23 + shoulder), 0.063, rz * (1.23 - shoulder)],
          undefined,
          { color: warm ? 0xfff1d9 : 0xe2f1ff, receiveShadow: true },
        );
      });
    }
    addGrassClearZone(ctx, sx, bp.centerZ, bp.halfWidth + 1.4);
  }
}

/** 시냇물 수면 반사에 쓸 강변 등불·모닥불 후보를 모은다. */
export function collectBrookWarmLights(ctx: SceneContext): void {
  const { brookWarmLightCandidates } = ctx.water;
  const { campfireGroundAnchors, lampGroundAnchors } = ctx.architecture;

  // 시냇물 수면 야간·노을 등불/모닥불 호박빛 반사용 근접 광원 후보 수집 (강변 18m 이내)
  brookWarmLightCandidates.length = 0;
  for (let i = 0; i < campfireGroundAnchors.length; i += 1) {
    const ca = campfireGroundAnchors[i]!;
    if (distanceToBrookEdge(ca.x, ca.z) <= 18.0) {
      brookWarmLightCandidates.push({ x: ca.x, z: ca.z, radius: 11.5, strength: 0.42 });
    }
  }
  for (let i = 0; i < lampGroundAnchors.length; i += 1) {
    const la = lampGroundAnchors[i]!;
    if (distanceToBrookEdge(la.x, la.z) <= 16.0) {
      brookWarmLightCandidates.push({ x: la.x, z: la.z, radius: 8.6, strength: 0.34 });
    }
  }
}

/** 시냇물 수면과 근접 등불 반사를 갱신한다. */
export function updateBrookWater(ctx: SceneContext, frame: SceneFrame): void {
  const { brookMat, brookWarmLightCandidates, brookWarmLightUniforms, brookWarmTopDist2, brookWarmTopIdx } = ctx.water;
  const { cameraPos, elapsed, nightFactor, sunDir } = frame;

  brookMat.uniforms["uTime"]!.value = elapsed;
  brookMat.uniforms["uNight"]!.value = nightFactor;
  brookMat.uniforms["uRain"]!.value = ctx.core.rainStrength;
  (brookMat.uniforms["uSunDir"]!.value as Vector3).copy(sunDir);

  // 야간·노을 시냇물 수면 반사용 최근접 등불/모닥불 최대 8기 선택 (0-GC)
  if (nightFactor > 0.10 && brookWarmLightCandidates.length > 0) {
    const refX = cameraPos ? cameraPos.x : 0;
    const refZ = cameraPos ? cameraPos.z : 14.2;
    const k = Math.min(brookWarmLightCandidates.length, BROOK_MAX_WARM_LIGHTS);
    brookWarmTopDist2.fill(Infinity);
    brookWarmTopIdx.fill(-1);
    for (let i = 0; i < brookWarmLightCandidates.length; i += 1) {
      const cand = brookWarmLightCandidates[i]!;
      const dx = cand.x - refX;
      const dz = cand.z - refZ;
      const d2 = dx * dx + dz * dz;
      if (d2 >= brookWarmTopDist2[k - 1]!) continue;
      let pos = k - 1;
      while (pos > 0 && d2 < brookWarmTopDist2[pos - 1]!) {
        brookWarmTopDist2[pos] = brookWarmTopDist2[pos - 1]!;
        brookWarmTopIdx[pos] = brookWarmTopIdx[pos - 1]!;
        pos -= 1;
      }
      brookWarmTopDist2[pos] = d2;
      brookWarmTopIdx[pos] = i;
    }
    for (let i = 0; i < k; i += 1) {
      const cand = brookWarmLightCandidates[brookWarmTopIdx[i]!]!;
      brookWarmLightUniforms[i]!.set(cand.x, cand.z, cand.radius, cand.strength);
    }
    brookMat.uniforms["uWarmLightCount"]!.value = k;
  } else {
    brookMat.uniforms["uWarmLightCount"]!.value = 0;
  }
}
