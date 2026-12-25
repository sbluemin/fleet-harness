/** 나비·비단잉어·오리 가족·철새. */

import {
  AdditiveBlending,
  BoxGeometry,
  ConeGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  type InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SphereGeometry,
} from "three";

import { brookProfile, brookProfileInto, type MutableBrookSample } from "../brook-geometry.js";
import { markSharedGeometry } from "../instanced-buckets.js";
import { PLAZA_LAYOUT } from "../plaza-layout.js";
import { paintAquaticGeometry } from "../world-prop-geometry.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";
import { smoothstep } from "./scene-math.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import type { SceneFrame } from "./scene-update.js";

interface ButterflySeed {
  readonly anchorX: number;
  readonly anchorZ: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly baseAlt: number;
  readonly speed: number;
  readonly flapSpeed: number;
  readonly phase: number;
  readonly scale: number;
  readonly tintHex: number;
}

interface KoiSeed {
  readonly centerX: number;
  readonly spanX: number;
  readonly lateral: number;
  readonly speed: number;
  readonly phase: number;
  readonly scale: number;
}

interface DynamicGlbInstancedLayer {
  readonly mesh: InstancedMesh;
  readonly baseLocalMat: Matrix4;
}

interface DuckActor {
  readonly group: Group;
  readonly headPivot: Group;
  readonly wakeMesh: Mesh;
  readonly lagDist: number;
  readonly bobPhase: number;
}

interface SkyBirdActor {
  readonly group: Group;
  readonly wingL: Group;
  readonly wingR: Group;
  readonly timeLag: number;
  readonly offsetLat: number;
  readonly offsetY: number;
  readonly flapSpeed: number;
  readonly flapPhase: number;
  readonly scale: number;
}

export interface WildlifeState {
  ecosystemButterflyGroup: Group;
  ecosystemKoiGroup: Group;
  butterflySeeds: readonly ButterflySeed[];
  butterflyLayers: DynamicGlbInstancedLayer[];
  koiLayers: DynamicGlbInstancedLayer[];
  duckFamilyGroup: Group;
  duckBodyGeo: SphereGeometry;
  duckHeadGeo: SphereGeometry;
  duckBeakGeo: ConeGeometry;
  duckWingGeo: SphereGeometry;
  duckEyeGeo: SphereGeometry;
  duckActors: DuckActor[];
  skyBirdsGroup: Group;
  birdBodyGeo: SphereGeometry;
  birdWingGeo: BoxGeometry;
  skyBirds: SkyBirdActor[];
  brookScratchAnimA: MutableBrookSample;
  brookScratchAnimB: MutableBrookSample;
}

const BUTTERFLY_PALETTE = [
  0xfef08a, 0xf9a8d4, 0x7dd3fc, 0xfdba74,
  0xc4b5fd, 0x86efac, 0xfda4af, 0xfde047,
] as const;

const BUTTERFLY_ANCHORS: readonly [number, number][] = [
  [-5.2, -5.0], [7.2, -4.6], [-6.6, 2.0], [6.8, 4.2],
  [PLAZA_LAYOUT.well.x + 1.2, PLAZA_LAYOUT.well.z + 0.8], [2.4, 4.6], [-6.8, 5.2], [5.8, 7.6],
  [11.2, 6.2], [-10.5, 5.8], [14.5, 14.8], [-15.2, 13.5],
  [9.4, -2.4], [-9.2, -4.4], [2.4, 14.5], [-2.8, 13.8],
  [-30.0, -18.0], [30.0, -18.5], [-26.0, 26.0], [26.0, 27.0],
  [-54.0, 4.5], [54.0, 2.5], [0.0, -28.0], [0.0, 46.0],
  [-19.5, -14.8], [20.2, -15.4], [21.5, 25.5], [-21.5, 24.8],
  [-45.0, -24.5], [46.0, -24.5], [-46.0, 24.0], [46.0, 24.0],
  [-16.0, -48.0], [16.0, -48.0], [-14.0, 52.0], [14.0, 52.0],
];

const koiSeeds: readonly KoiSeed[] = [
  { centerX: 5.6, spanX: 3.6, lateral: -0.35, speed: 0.28, phase: 0.2, scale: 0.96 },
  { centerX: 6.2, spanX: 3.2, lateral: 0.38, speed: 0.24, phase: 2.1, scale: 1.08 },
  { centerX: 4.5, spanX: 2.9, lateral: 0.05, speed: 0.31, phase: 4.0, scale: 0.88 },
  { centerX: -2.4, spanX: 4.2, lateral: -0.22, speed: 0.26, phase: 1.1, scale: 1.00 },
  { centerX: -6.8, spanX: 3.8, lateral: 0.26, speed: 0.29, phase: 3.3, scale: 0.92 },
  { centerX: -14.8, spanX: 4.4, lateral: -0.18, speed: 0.25, phase: 5.2, scale: 1.04 },
  { centerX: -20.5, spanX: 3.6, lateral: 0.20, speed: 0.27, phase: 2.7, scale: 0.90 },
  { centerX: 13.2, spanX: 4.0, lateral: -0.24, speed: 0.30, phase: 0.8, scale: 1.02 },
  { centerX: 18.6, spanX: 3.8, lateral: 0.22, speed: 0.24, phase: 4.6, scale: 0.94 },
  { centerX: 0.8, spanX: 3.4, lateral: 0.30, speed: 0.32, phase: 1.8, scale: 0.86 },
  { centerX: -27.5, spanX: 4.6, lateral: 0.18, speed: 0.26, phase: 1.4, scale: 0.96 },
  { centerX: -34.0, spanX: 5.0, lateral: -0.22, speed: 0.25, phase: 0.9, scale: 1.02 },
  { centerX: -43.5, spanX: 4.8, lateral: 0.20, speed: 0.28, phase: 3.8, scale: 0.94 },
  { centerX: -52.0, spanX: 5.4, lateral: 0.24, speed: 0.23, phase: 3.1, scale: 0.95 },
  { centerX: -60.5, spanX: 4.6, lateral: -0.22, speed: 0.26, phase: 0.5, scale: 1.00 },
  { centerX: -68.0, spanX: 4.8, lateral: -0.18, speed: 0.27, phase: 5.0, scale: 0.92 },
  { centerX: -75.5, spanX: 4.2, lateral: 0.22, speed: 0.25, phase: 2.2, scale: 0.90 },
  { centerX: 26.5, spanX: 4.6, lateral: -0.16, speed: 0.27, phase: 4.1, scale: 0.98 },
  { centerX: 34.0, spanX: 5.0, lateral: 0.20, speed: 0.26, phase: 1.6, scale: 1.04 },
  { centerX: 43.0, spanX: 4.8, lateral: -0.20, speed: 0.29, phase: 5.4, scale: 0.92 },
  { centerX: 52.0, spanX: 5.2, lateral: -0.24, speed: 0.24, phase: 4.2, scale: 0.98 },
  { centerX: 60.5, spanX: 4.8, lateral: 0.22, speed: 0.27, phase: 1.2, scale: 0.96 },
  { centerX: 68.0, spanX: 4.6, lateral: 0.16, speed: 0.28, phase: 2.5, scale: 0.90 },
  { centerX: 75.5, spanX: 4.2, lateral: -0.20, speed: 0.25, phase: 3.9, scale: 0.94 },
];

const DUCK_SPECS: readonly { readonly scale: number; readonly lagDist: number; readonly isMother: boolean }[] = [
  { scale: 1.0, lagDist: 0, isMother: true },
  { scale: 0.56, lagDist: 0.72, isMother: false },
  { scale: 0.52, lagDist: 1.32, isMother: false },
  { scale: 0.50, lagDist: 1.90, isMother: false },
];

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initWildlifeState(ctx: SceneContext): void {
  ctx.wildlife.butterflyLayers = [];
  ctx.wildlife.koiLayers = [];
  ctx.wildlife.duckActors = [];
  ctx.wildlife.skyBirds = [];
  ctx.wildlife.brookScratchAnimA = { centerZ: 0, halfWidth: 0 };
  ctx.wildlife.brookScratchAnimB = { centerZ: 0, halfWidth: 0 };
}

/** 나비 16마리(butterfly.glb)와 시냇물 비단잉어 10마리(koi-fish.glb)를 만든다. */
export function setupButterfliesAndKoi(ctx: SceneContext): void {
  const { assetRegistry, root } = ctx.core;
  const { butterflyLayers, koiLayers } = ctx.wildlife;

  const ecosystemButterflyGroup = (ctx.wildlife.ecosystemButterflyGroup = new Group());
  const ecosystemKoiGroup = (ctx.wildlife.ecosystemKoiGroup = new Group());
  root.add(ecosystemButterflyGroup, ecosystemKoiGroup);

  const butterflySeeds: readonly ButterflySeed[] = (ctx.wildlife.butterflySeeds = BUTTERFLY_ANCHORS.map(([ax, az], i) => ({
    anchorX: ax,
    anchorZ: az,
    radiusX: 1.5 + (i % 4) * 0.48,
    radiusZ: 1.3 + ((i + 2) % 4) * 0.44,
    baseAlt: 0.78 + (i % 3) * 0.34,
    speed: 0.44 + (i % 5) * 0.08,
    flapSpeed: 13.5 + (i % 4) * 2.2,
    phase: i * 1.43,
    scale: 0.85 + (i % 3) * 0.18,
    tintHex: BUTTERFLY_PALETTE[i % BUTTERFLY_PALETTE.length]!,
  })));

  if (assetRegistry.hasCustomModel("butterfly")) {
    assetRegistry.mountInstancedSlot({
      slot: "butterfly",
      container: ecosystemButterflyGroup,
      transforms: butterflySeeds.map((seed, idx) => ({
        x: idx === 0 ? 0 : seed.anchorX,
        y: idx === 0 ? 0 : 1.0,
        z: idx === 0 ? 0 : seed.anchorZ,
        scale: 1,
        roofTintHex: seed.tintHex,
      })),
      castShadow: false,
      receiveShadow: false,
      onMounted: (meshes) => {
        for (const m of meshes) {
          const baseLocalMat = new Matrix4();
          m.getMatrixAt(0, baseLocalMat);
          m.instanceMatrix.setUsage(DynamicDrawUsage);
          m.frustumCulled = false;
          butterflyLayers.push({ mesh: m, baseLocalMat });
        }
      },
    });
  }

  if (assetRegistry.hasCustomModel("koi-fish")) {
    assetRegistry.mountInstancedSlot({
      slot: "koi-fish",
      container: ecosystemKoiGroup,
      transforms: koiSeeds.map((seed, idx) => ({
        x: idx === 0 ? 0 : seed.centerX,
        y: idx === 0 ? 0 : -0.22,
        z: idx === 0 ? 0 : brookProfile(seed.centerX).centerZ,
        scale: 1,
      })),
      castShadow: false,
      receiveShadow: false,
      onMounted: (meshes) => {
        for (const m of meshes) {
          const baseLocalMat = new Matrix4();
          m.getMatrixAt(0, baseLocalMat);
          m.instanceMatrix.setUsage(DynamicDrawUsage);
          m.frustumCulled = false;
          koiLayers.push({ mesh: m, baseLocalMat });
        }
      },
    });
  }
}

/** 오리 가족과 철새 떼를 만든다. */
export function setupDucksAndBirds(ctx: SceneContext): void {
  const { root } = ctx.core;
  const { pondRippleGeo } = ctx.pond;
  const { duckActors, skyBirds } = ctx.wildlife;

  // 살아있는 초원 생태계 3: 시냇물 오리 가족 (어미 하얀 오리 1 + 노란 아기 오리 3, 0-GC)
  const duckFamilyGroup = (ctx.wildlife.duckFamilyGroup = new Group());
  root.add(duckFamilyGroup);
  const duckBodyGeo = (ctx.wildlife.duckBodyGeo = markSharedGeometry(new SphereGeometry(0.18, 10, 8)));
  const duckHeadGeo = (ctx.wildlife.duckHeadGeo = markSharedGeometry(new SphereGeometry(0.115, 9, 7)));
  const duckBeakGeo = (ctx.wildlife.duckBeakGeo = markSharedGeometry(new ConeGeometry(0.048, 0.11, 6)));
  duckBeakGeo.rotateX(Math.PI * 0.5);
  const duckWingGeo = (ctx.wildlife.duckWingGeo = markSharedGeometry(new SphereGeometry(0.11, 8, 6)));
  const duckEyeGeo = (ctx.wildlife.duckEyeGeo = markSharedGeometry(new SphereGeometry(0.022, 6, 5)));
  // 등에서 꼬리로 갈수록 가늘게 솟는 깃털과 볼록한 뺨, 납작한 부리.
  paintAquaticGeometry(duckBodyGeo, 0x9cb7cd, 0xfff9e8, (p, ny) => {
    const tail = 1 - smoothstep(-0.18, -0.02, p.z);
    p.x *= 1 - 0.26 * tail;
    p.y += 0.055 * tail;
    return smoothstep(-0.85, 0.42, ny);
  });
  paintAquaticGeometry(duckWingGeo, 0xa2bada, 0xfff3d8, (p, ny) => {
    const tip = 1 - smoothstep(-0.11, 0.01, p.z);
    p.y = p.y * (1 - tip * 0.45) + tip * 0.037;
    p.z -= tip * 0.022;
    return smoothstep(-0.96, 0.7, ny);
  });
  paintAquaticGeometry(duckHeadGeo, 0xf1c7a5, 0xffffff, (p, ny) => {
    p.x *= 1 + 0.12 * smoothstep(0, 0.6, -ny);
    return smoothstep(-0.98, 0.16, ny);
  });
  paintAquaticGeometry(duckBeakGeo, 0xf7a473, 0xfff5d6, (p) => {
    p.y *= 0.54;
    p.x *= 1.26;
    return smoothstep(-0.06, 0.05, p.z);
  });
  paintAquaticGeometry(duckEyeGeo, 0x142139, 0xe4fbff, (p, ny) => ny > 0.7 && p.x < 0 && p.z > 0.008 ? 1 : 0);
  const matDuckWhite = ownMat(ctx, new MeshStandardMaterial({ vertexColors: true, color: 0xfffef8, roughness: 0.55 }));
  const matDucklingYellow = ownMat(ctx, new MeshStandardMaterial({ vertexColors: true, color: 0xffe663, roughness: 0.52 }));
  const matDuckBeak = ownMat(ctx, new MeshStandardMaterial({ vertexColors: true, color: 0xff9225, roughness: 0.45 }));
  const matDuckEye = ownMat(ctx, new MeshBasicMaterial({ vertexColors: true }));
  const matDuckWake = ownMat(ctx, new MeshBasicMaterial({
    color: 0xe0f2fe,
    vertexColors: true,
    transparent: true,
    opacity: 0.44,
    side: DoubleSide,
    blending: AdditiveBlending,
    depthWrite: false,
  }));
  for (let i = 0; i < DUCK_SPECS.length; i += 1) {
    const spec = DUCK_SPECS[i]!;
    const matFeather = spec.isMother ? matDuckWhite : matDucklingYellow;
    const dGroup = new Group();
    dGroup.scale.setScalar(spec.scale);

    const body = new Mesh(duckBodyGeo, matFeather);
    body.scale.set(0.86, 0.72, 1.34);
    body.position.set(0, 0.08, 0);
    body.castShadow = true;
    dGroup.add(body);

    const tail = new Mesh(duckBeakGeo, matFeather);
    tail.position.set(0, 0.16, -0.22);
    tail.rotation.x = -0.55;
    tail.scale.set(1.2, 1.0, 1.25);
    dGroup.add(tail);

    const wingL = new Mesh(duckWingGeo, matFeather);
    wingL.position.set(-0.14, 0.10, -0.02);
    wingL.scale.set(0.38, 0.64, 1.25);
    const wingR = new Mesh(duckWingGeo, matFeather);
    wingR.position.set(0.14, 0.10, -0.02);
    wingR.scale.set(0.38, 0.64, 1.25);
    dGroup.add(wingL, wingR);

    const headPivot = new Group();
    headPivot.position.set(0, 0.22, 0.15);
    const head = new Mesh(duckHeadGeo, matFeather);
    headPivot.add(head);
    const beak = new Mesh(duckBeakGeo, matDuckBeak);
    beak.position.set(0, -0.015, 0.13);
    headPivot.add(beak);
    const eyeL = new Mesh(duckEyeGeo, matDuckEye);
    eyeL.position.set(-0.068, 0.032, 0.072);
    const eyeR = new Mesh(duckEyeGeo, matDuckEye);
    eyeR.position.set(0.068, 0.032, 0.072);
    headPivot.add(eyeL, eyeR);
    dGroup.add(headPivot);

    const wakeMesh = new Mesh(pondRippleGeo, matDuckWake);
    wakeMesh.position.set(0, 0.02, -0.10);
    wakeMesh.renderOrder = 5;
    dGroup.add(wakeMesh);

    duckFamilyGroup.add(dGroup);
    duckActors.push({
      group: dGroup,
      headPivot,
      wakeMesh,
      lagDist: spec.lagDist,
      bobPhase: i * 1.15,
    });
  }

  // 살아있는 초원 생태계 4: 하늘 지브리 하얀 철새 떼 (8마리, 유기적 리사주/S곡선 선회, 0-GC)
  const skyBirdsGroup = (ctx.wildlife.skyBirdsGroup = new Group());
  root.add(skyBirdsGroup);
  // 가슴에서 꼬리까지 가늘어지는 몸통, 위로 살짝 꺾인 후퇴익. 날갯짓 축은 어깨에 둔다.
  const birdBodyGeo = (ctx.wildlife.birdBodyGeo = markSharedGeometry(new SphereGeometry(1, 6, 2)));
  birdBodyGeo.scale(0.108, 0.34, 0.096);
  birdBodyGeo.rotateX(Math.PI * 0.5);
  const birdWingGeo = (ctx.wildlife.birdWingGeo = markSharedGeometry(new BoxGeometry(0.62, 0.028, 0.24)));
  birdWingGeo.translate(0.31, 0, 0);
  const wingPos = birdWingGeo.getAttribute("position");
  for (let i = 0; i < wingPos.count; i++) {
    if (wingPos.getX(i) > 0.3) {
      wingPos.setXYZ(i, 0.64, wingPos.getY(i) + 0.09, wingPos.getZ(i) * 0.26 - 0.17);
    }
  }
  birdWingGeo.computeVertexNormals();
  const matSkyBird = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xe2e8f0,
    emissiveIntensity: 0.26,
    roughness: 0.48,
  }));
  for (let i = 0; i < 8; i += 1) {
    const bGroup = new Group();
    const scale = 0.88 + (i % 3) * 0.14;
    bGroup.scale.setScalar(scale);

    const body = new Mesh(birdBodyGeo, matSkyBird);
    bGroup.add(body);

    const wingL = new Group();
    wingL.position.set(-0.04, 0.02, 0.04);
    const wMeshL = new Mesh(birdWingGeo, matSkyBird);
    wMeshL.scale.x = -1;
    wingL.add(wMeshL);

    const wingR = new Group();
    wingR.position.set(0.04, 0.02, 0.04);
    const wMeshR = new Mesh(birdWingGeo, matSkyBird);
    wingR.add(wMeshR);

    bGroup.add(wingL, wingR);
    skyBirdsGroup.add(bGroup);

    const rank = Math.ceil(i / 2);
    const side = i === 0 ? 0 : (i % 2 === 1 ? -1 : 1);
    skyBirds.push({
      group: bGroup,
      wingL,
      wingR,
      timeLag: rank * 0.68 + (i % 2) * 0.22,
      offsetLat: side * (1.85 * rank + 0.45),
      offsetY: (i % 3 - 1) * 0.95,
      flapSpeed: 5.4 + (i % 4) * 0.45,
      flapPhase: i * 0.92,
      scale,
    });
  }
}

/** 나비 떼와 비단잉어를 갱신한다. */
export function updateButterfliesAndKoi(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animFinalMat, animMat, animPos, animQuat, animScale } = ctx.core;
  const {
    brookScratchAnimA, brookScratchAnimB, butterflyLayers, butterflySeeds, ecosystemButterflyGroup,
    ecosystemKoiGroup, koiLayers,
  } = ctx.wildlife;
  const { elapsed, flightAlt, isEcoQuality, nightFactor } = frame;

  // 살아있는 생태계 1: 파스텔 나비 16마리 (비/눈/야간/eco/고고도 비행 자동 숨김)
  const butterfliesVisible =
    !isEcoQuality
    && flightAlt < 10.0
    && ctx.core.currentWeather !== "rain"
    && ctx.core.currentWeather !== "snow"
    && nightFactor <= 0.45
    && butterflyLayers.length > 0;
  ecosystemButterflyGroup.visible = butterfliesVisible;
  if (butterfliesVisible) {
    for (let i = 0; i < butterflySeeds.length; i += 1) {
      const b = butterflySeeds[i]!;
      const t = elapsed * b.speed + b.phase;
      const bx = b.anchorX + Math.sin(t) * b.radiusX;
      const bz = b.anchorZ + Math.sin(t * 2.0 + 0.4) * b.radiusZ * 0.55;
      const vx = Math.cos(t) * b.radiusX * b.speed;
      const vz = Math.cos(t * 2.0 + 0.4) * b.radiusZ * 1.1 * b.speed;
      const groundY = Math.max(0.2, getTerrainBaseHeight(ctx, bx, bz));
      const by = groundY + b.baseAlt + Math.sin(elapsed * 2.8 + b.phase) * 0.24;
      const yaw = Math.atan2(vx, vz);
      const flap = Math.abs(Math.sin(elapsed * b.flapSpeed + b.phase));
      const roll = Math.sin(elapsed * b.flapSpeed + b.phase) * 0.18;

      animPos.set(bx, by, bz);
      animEuler.set(0.12 * Math.sin(t * 1.7), yaw, roll);
      animQuat.setFromEuler(animEuler);
      animScale.set(b.scale * (0.46 + 0.54 * flap), b.scale, b.scale);
      animMat.compose(animPos, animQuat, animScale);

      for (let l = 0; l < butterflyLayers.length; l += 1) {
        const layer = butterflyLayers[l]!;
        animFinalMat.multiplyMatrices(animMat, layer.baseLocalMat);
        layer.mesh.setMatrixAt(i, animFinalMat);
      }
    }
    for (let l = 0; l < butterflyLayers.length; l += 1) {
      butterflyLayers[l]!.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  // 살아있는 생태계 2: 시냇물 비단잉어 (고고도 비행 시 숨겨 GPU 부하 절감)
  const koiVisible = koiLayers.length > 0 && flightAlt < 12.0;
  ecosystemKoiGroup.visible = koiVisible;
  if (koiVisible) {
    for (let i = 0; i < koiSeeds.length; i += 1) {
      const k = koiSeeds[i]!;
      const t = elapsed * k.speed + k.phase;
      const kx = k.centerX + Math.sin(t) * k.spanX;
      const dx = Math.cos(t) * k.spanX * k.speed;
      const bp = brookProfileInto(kx, brookScratchAnimA);
      const bpNext = brookProfileInto(kx + (dx >= 0 ? 0.15 : -0.15), brookScratchAnimB);
      const kz = bp.centerZ + k.lateral * bp.halfWidth * 0.56 + Math.sin(t * 2.3) * 0.16;
      const dz = (bpNext.centerZ - bp.centerZ) * (dx >= 0 ? 6.6 : -6.6) * Math.abs(dx);
      const swimWiggle = Math.sin(elapsed * 7.2 + k.phase * 1.9);
      const yaw = Math.atan2(dx, dz) + swimWiggle * 0.14;

      animPos.set(kx, -0.22 + Math.sin(elapsed * 1.8 + k.phase) * 0.02, kz);
      animEuler.set(0, yaw, swimWiggle * 0.06);
      animQuat.setFromEuler(animEuler);
      animScale.set(k.scale * (1.0 + swimWiggle * 0.05), k.scale, k.scale);
      animMat.compose(animPos, animQuat, animScale);

      for (let l = 0; l < koiLayers.length; l += 1) {
        const layer = koiLayers[l]!;
        animFinalMat.multiplyMatrices(animMat, layer.baseLocalMat);
        layer.mesh.setMatrixAt(i, animFinalMat);
      }
    }
    for (let l = 0; l < koiLayers.length; l += 1) {
      koiLayers[l]!.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}

/** 강 결빙 전환과 오리 가족을 갱신한다. */
export function updateDuckFamily(ctx: SceneContext, frame: SceneFrame): void {
  const { brookScratchAnimA, brookScratchAnimB, duckActors, duckFamilyGroup } = ctx.wildlife;
  const { elapsed } = frame;

  // 살아있는 생태계 3: 시냇물 오리 가족·연잎·얼음 구멍 결빙 전환 (눈 날씨 결빙 시 오리·연잎 숨기고 얼음낚시 구멍 노출, 해빙 시 복원)
  const isRiverFrozen = ctx.core.snowStrength > 0.5;
  if (ctx.water.lilypadGroup) ctx.water.lilypadGroup.visible = !isRiverFrozen;
  if (ctx.water.iceHoleGroup) ctx.water.iceHoleGroup.visible = isRiverFrozen;
  duckFamilyGroup.visible = !isRiverFrozen;
  if (!isRiverFrozen) {
    const duckT = elapsed * 0.135;
    const duckLeadX = -1.5 + Math.sin(duckT) * 7.2;
    const duckVelSign = Math.cos(duckT) >= 0 ? 1 : -1;
    for (let i = 0; i < duckActors.length; i += 1) {
      const d = duckActors[i]!;
      const dxPos = duckLeadX - duckVelSign * d.lagDist;
      const clampedX = Math.max(-10.5, Math.min(7.2, dxPos));
      const bp = brookProfileInto(clampedX, brookScratchAnimA);
      const bpAhead = brookProfileInto(clampedX + duckVelSign * 0.25, brookScratchAnimB);
      const lateralWiggle = Math.sin(elapsed * 1.45 + d.bobPhase) * 0.16;
      const dzPos = bp.centerZ + lateralWiggle;
      const dzDelta = (bpAhead.centerZ - bp.centerZ);
      const heading = Math.atan2(duckVelSign * 0.25, dzDelta);
      const bobY = -0.05 + Math.sin(elapsed * 4.8 + d.bobPhase) * 0.024;
      d.group.position.set(clampedX, bobY, dzPos);
      d.group.rotation.set(
        Math.sin(elapsed * 4.2 + d.bobPhase) * 0.05,
        heading,
        Math.cos(elapsed * 3.6 + d.bobPhase) * 0.06,
      );
      d.headPivot.rotation.x = Math.sin(elapsed * 3.2 + d.bobPhase) * 0.12;
      const wakeT = (elapsed * 0.72 + i * 0.27) % 1;
      const wakeSc = 0.62 + wakeT * 1.35;
      d.wakeMesh.scale.set(wakeSc, 1, wakeSc);
    }
  }
}

/** 하늘 철새 떼를 갱신한다. */
export function updateSkyBirds(ctx: SceneContext, frame: SceneFrame): void {
  const { skyBirds, skyBirdsGroup } = ctx.wildlife;
  const { elapsed, isEcoQuality } = frame;

  // 살아있는 생태계 4: 하늘 지브리 하얀 철새 떼 8마리 (eco 모드에서는 숨김)
  skyBirdsGroup.visible = !isEcoQuality;
  if (!isEcoQuality) {
  for (let i = 0; i < skyBirds.length; i += 1) {
    const b = skyBirds[i]!;
    const bt = elapsed - b.timeLag;
    const bx = Math.sin(bt * 0.105) * 46 + Math.cos(bt * 0.068) * 18;
    const bz = Math.sin(bt * 0.082 + 1.15) * 42 + Math.cos(bt * 0.128) * 14;
    const by = 27.5 + Math.sin(bt * 0.18 + 0.6) * 4.4 + b.offsetY;
    const vx = Math.cos(bt * 0.105) * 46 * 0.105 - Math.sin(bt * 0.068) * 18 * 0.068;
    const vz = Math.cos(bt * 0.082 + 1.15) * 42 * 0.082 - Math.sin(bt * 0.128) * 14 * 0.128;
    const vLen = Math.max(0.001, Math.hypot(vx, vz));
    const perpX = -vz / vLen;
    const perpZ = vx / vLen;
    const yaw = Math.atan2(vx, vz);
    const glideCycle = Math.sin(elapsed * 0.55 + b.flapPhase);
    const flapAmp = glideCycle > -0.25 ? 0.54 : 0.12;
    const flapAng = Math.sin(elapsed * b.flapSpeed + b.flapPhase) * flapAmp + 0.08;
    b.group.position.set(bx + perpX * b.offsetLat, by, bz + perpZ * b.offsetLat);
    b.group.rotation.set(
      -Math.cos(bt * 0.18 + 0.6) * 0.08,
      yaw,
      Math.sin(bt * 0.105) * 0.16,
    );
    b.wingL.rotation.z = -flapAng;
    b.wingR.rotation.z = flapAng;
  }
  }
}
