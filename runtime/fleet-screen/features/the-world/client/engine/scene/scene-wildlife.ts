/** 나비·비단잉어·오리 가족·철새. */

import {
  AdditiveBlending,
  type BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  type InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Vector3,
} from "three";

import { brookProfile, brookProfileInto, type MutableBrookSample } from "../brook-geometry.js";
import { type BrookLifePart, brookLifeGeometry, createBrookLifeMaterial } from "../brook-life-models.js";
import { PLAZA_LAYOUT } from "../plaza-layout.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";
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
  /** 오리와 새의 부위별 도형. */
  fowlGeos: BufferGeometry[];
  duckActors: DuckActor[];
  skyBirdsGroup: Group;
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
  ctx.wildlife.fowlGeos = [];
  ctx.wildlife.duckActors = [];
  ctx.wildlife.skyBirds = [];
  ctx.wildlife.brookScratchAnimA = { centerZ: 0, halfWidth: 0 };
  ctx.wildlife.brookScratchAnimB = { centerZ: 0, halfWidth: 0 };
}

/** 나비와 시냇물 비단잉어. 얇은 날개와 지느러미의 양면에 같은 그림을 쓴다. */
export function setupButterfliesAndKoi(ctx: SceneContext): void {
  const { assetRegistry, root } = ctx.core;
  const { butterflyLayers, koiLayers } = ctx.wildlife;
  const scales = ownMat(ctx, createBrookLifeMaterial({ side: DoubleSide, roughness: 0.47 }, 0));
  function movingLayer(mesh: InstancedMesh): DynamicGlbInstancedLayer {
    mesh.material = scales;
    const baseLocalMat = new Matrix4();
    mesh.getMatrixAt(0, baseLocalMat);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    // 시작점들의 경계를 최대 유영 폭(5.4m)과 비행 높이만큼 넓혀 둔다.
    if (mesh.boundingSphere) mesh.boundingSphere.radius += 8;
    return { mesh, baseLocalMat };
  }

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
      })),
      castShadow: false,
      receiveShadow: false,
      onMounted: (meshes) => {
        for (const m of meshes) {
          // 날개맥과 눈알무늬 위로 개체의 파스텔색을 연하게 얹는다.
          const white = new Color(0xffffff);
          const tint = new Color();
          butterflySeeds.forEach((seed, i) => m.setColorAt(i, tint.setHex(seed.tintHex).lerp(white, 0.64)));
          if (m.instanceColor) m.instanceColor.needsUpdate = true;
          butterflyLayers.push(movingLayer(m));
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
          koiLayers.push(movingLayer(m));
        }
      },
    });
  }
}

/** 오리 가족과 철새 떼를 만든다. */
export function setupDucksAndBirds(ctx: SceneContext): void {
  const { root } = ctx.core;
  const { pondRippleGeo } = ctx.pond;
  const { duckActors, fowlGeos, skyBirds } = ctx.wildlife;
  const part = (name: BrookLifePart): BufferGeometry => {
    const geo = brookLifeGeometry(name);
    fowlGeos.push(geo);
    return geo;
  };

  // 살아있는 초원 생태계 3: 시냇물 오리 가족 (어미 하얀 오리 1 + 노란 아기 오리 3, 0-GC)
  const duckFamilyGroup = (ctx.wildlife.duckFamilyGroup = new Group());
  root.add(duckFamilyGroup);
  const motherGeos = [part("duck-body"), part("duck-head")] as const;
  const ducklingGeos = [part("duckling-body"), part("duckling-head")] as const;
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
    const [bodyGeo, headGeo] = spec.isMother ? motherGeos : ducklingGeos;
    const matFeather = ownMat(ctx, createBrookLifeMaterial({
      emissive: 0xffffff, emissiveIntensity: 0.1, roughness: 0.62, side: DoubleSide,
    }, i));
    const dGroup = new Group();
    dGroup.scale.setScalar(spec.scale);

    const body = new Mesh(bodyGeo, matFeather);
    body.castShadow = true;
    dGroup.add(body);

    // 고개는 목이 몸에 파묻히는 자리에서 끄덕인다.
    const headPivot = new Group();
    headPivot.position.set(0, 0.22, 0.15);
    const head = new Mesh(headGeo, matFeather);
    head.castShadow = true;
    headPivot.add(head);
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
  const birdBodyGeo = part("bird-body");
  const birdWingGeo = part("bird-wing");
  const plumage = [0, 1, 2, 3].map((pattern) => ownMat(ctx, createBrookLifeMaterial({
    emissive: 0xe2e8f0, emissiveIntensity: 0.26, roughness: 0.55, side: DoubleSide,
  }, pattern)));
  for (let i = 0; i < 8; i += 1) {
    const matSkyBird = plumage[i % plumage.length]!;
    const bGroup = new Group();
    const scale = 0.88 + (i % 3) * 0.14;
    bGroup.scale.setScalar(scale);

    const body = new Mesh(birdBodyGeo, matSkyBird);
    bGroup.add(body);

    const wingL = new Group();
    // 날갯짓 축은 몸통 옆 어깨에 둔다.
    wingL.position.set(-0.06, 0.045, 0.02);
    const wMeshL = new Mesh(birdWingGeo, matSkyBird);
    wMeshL.scale.x = -1;
    wingL.add(wMeshL);

    const wingR = new Group();
    wingR.position.set(0.06, 0.045, 0.02);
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

// 동선이 통째로 카메라 뒤에 있으면 관절·지형 계산도 건너뛴다. 다시 보일 때는
// 누적 시간이 아닌 월드 시각으로 위치를 구하므로 중간 자세를 따라잡을 필요가 없다.
const cameraBack = new Vector3();
function behindCamera(frame: SceneFrame, x: number, y: number, z: number, radius: number): boolean {
  const { cameraPos, cameraQuat } = frame;
  if (!cameraPos || !cameraQuat) return false;
  const back = cameraBack.set(0, 0, 1).applyQuaternion(cameraQuat);
  return (x - cameraPos.x) * back.x + (y - cameraPos.y) * back.y + (z - cameraPos.z) * back.z > radius;
}

/** 나비 떼와 비단잉어를 갱신한다. */
export function updateButterfliesAndKoi(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animFinalMat, animMat, animPos, animQuat, animScale } = ctx.core;
  const {
    brookScratchAnimA, brookScratchAnimB, butterflyLayers, butterflySeeds, ecosystemButterflyGroup,
    ecosystemKoiGroup, koiLayers,
  } = ctx.wildlife;
  const { elapsed, flightAlt, isEcoQuality, nightFactor } = frame;

  // 살아있는 생태계 1: 파스텔 나비 (비/눈/야간/eco/고고도 비행 자동 숨김)
  const butterfliesVisible =
    !isEcoQuality
    && flightAlt < 10.0
    && ctx.core.currentWeather !== "rain"
    && ctx.core.currentWeather !== "snow"
    && nightFactor <= 0.45
    && butterflyLayers.length > 0
    && !(behindCamera(frame, 0, 2, 0, 65)
      && behindCamera(frame, PLAZA_LAYOUT.well.x, 2, PLAZA_LAYOUT.well.z, 10));
  ecosystemButterflyGroup.visible = butterfliesVisible;
  if (butterfliesVisible) {
    for (let i = 0; i < butterflySeeds.length; i += 1) {
      const b = butterflySeeds[i]!;
      // 해군기지 우물의 한 마리만 앞에 있고 초원 무리는 등진 경우도 있다.
      if (behindCamera(frame, b.anchorX, 2, b.anchorZ, 10)) continue;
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
  const koiVisible = koiLayers.length > 0 && flightAlt < 12.0 && !behindCamera(frame, 0, 0, 14, 86);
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
  // 오리는 그림자를 드리우므로 가까운 물가는 시야 뒤에서도 갱신한다.
  duckFamilyGroup.visible = !isRiverFrozen && !behindCamera(frame, 0, 0, 14, 85);
  if (duckFamilyGroup.visible) {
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
  skyBirdsGroup.visible = !isEcoQuality && !behindCamera(frame, 0, 28, 0, 100);
  if (skyBirdsGroup.visible) {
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
