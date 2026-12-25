/** 구름·연기·불꽃·바이옴 입자·반딧불이·축하 파티클과 대기 색. */

import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  GLSL3,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  type MeshStandardMaterial,
  OctahedronGeometry,
  PlaneGeometry,
  RingGeometry,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from "three";

import type { WorldWeatherMode } from "../../../shared/world-types.js";
import { getUnitGeometries, markSharedGeometry } from "../instanced-buckets.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../meadow-shaders.js";
import {
  WORLD_CLOUD_DRIFT_HALF,
  WORLD_CLOUD_INNER_LIFT_END_RADIUS,
  WORLD_CLOUD_INNER_LIFT_START_RADIUS,
  WORLD_MAX_FIREFLIES,
  WORLD_PLAY_RADIUS,
} from "../world-scale.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";
import { hash2, smoothstep } from "./scene-math.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import type { VillageBiomeParticleTarget } from "./scene-types.js";
import type { SceneFrame } from "./scene-update.js";
import { resolveEffectiveVillageTheme } from "./scene-village-theme.js";

interface AnimatedFlame {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly phase: number;
}

interface DriftingCloudPuff {
  readonly ox: number;
  readonly oy: number;
  readonly oz: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
}

interface DriftingCloudSpec {
  readonly startAlong: number;
  readonly cross: number;
  readonly altY: number;
  readonly speed: number;
  readonly scale: number;
  readonly puffs: readonly DriftingCloudPuff[];
}

interface UpgradeSpark {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  size: number;
}

interface BiomeParticleSlot {
  villageX: number;
  villageZ: number;
  villageRadius: number;
  kind: "sakura" | "autumn" | "snow" | "meadow";
  readonly angle: number;
  readonly radFrac: number;
  readonly phase: number;
  readonly fallSpeed: number;
  readonly swayAmp: number;
  readonly scale: number;
}

export interface AmbientState {
  atmoDayColor: Color;
  atmoSunsetColor: Color;
  atmoNightColor: Color;
  atmoRainColor: Color;
  atmoSnowDayColor: Color;
  atmoSnowNightColor: Color;
  atmoHighDayColor: Color;
  atmoHighSunsetColor: Color;
  atmoHighNightColor: Color;
  atmoHighRainColor: Color;
  atmoHighSnowDayColor: Color;
  atmoHighSnowNightColor: Color;
  cloudInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  smokeGeo: PlaneGeometry;
  smokeInstanced: InstancedMesh<PlaneGeometry, MeshBasicMaterial>;
  smokePuffs: { phase: number; baseX: number; baseY: number; baseZ: number; scale: number; isGuildHall?: boolean }[];
  upgradeSparkGeo: OctahedronGeometry;
  upgradeSparkMat: MeshBasicMaterial;
  upgradeSparkInst: InstancedMesh<OctahedronGeometry, MeshBasicMaterial>;
  upgradeRingGeo: RingGeometry;
  upgradeRingMat: MeshBasicMaterial;
  upgradeRingMesh: Mesh<RingGeometry, MeshBasicMaterial>;
  activeUpgradeSparks: UpgradeSpark[];
  upgradeRingState: { x: number; y: number; z: number; baseRadius: number; age: number; maxAge: number } | null;
  flameOuterGeo: BufferGeometry;
  flameCoreGeo: BufferGeometry;
  flameCoalGeo: PlaneGeometry;
  flameEmberGeo: PlaneGeometry;
  flameOuterInst: InstancedMesh<BufferGeometry, ShaderMaterial>;
  flameCoreInst: InstancedMesh<BufferGeometry, ShaderMaterial>;
  flameCoalInst: InstancedMesh<PlaneGeometry, ShaderMaterial>;
  flameEmberInst: InstancedMesh<PlaneGeometry, MeshBasicMaterial>;
  animatedFlames: AnimatedFlame[];
  biomePetalTex: CanvasTexture<HTMLCanvasElement>;
  biomeParticleGeo: PlaneGeometry;
  biomeParticleInst: InstancedMesh<PlaneGeometry, MeshBasicMaterial>;
  biomeParticleSlots: BiomeParticleSlot[];
  activeBiomeParticleCount: number;
  biomeParticleColorScratch: Color;
  fireflyGeo: SphereGeometry;
  fireflyMat: ShaderMaterial;
  fireflyInstanced: InstancedMesh<SphereGeometry, ShaderMaterial>;
  fireflySeeds: { x: number; z: number; phase: number; }[];
}

const CLOUD_PUFF_SHAPES: readonly (readonly DriftingCloudPuff[])[] = [
  // 길쭉한 적운형 (5퍼프)
  [
    { ox: 0, oy: 0, oz: 0, sx: 5.8, sy: 2.1, sz: 3.4 },
    { ox: 2.3, oy: -0.22, oz: 0.35, sx: 4.1, sy: 1.65, sz: 2.9 },
    { ox: -2.4, oy: -0.18, oz: -0.28, sx: 3.8, sy: 1.55, sz: 2.7 },
    { ox: 0.65, oy: 0.62, oz: -0.15, sx: 3.3, sy: 1.75, sz: 2.6 },
    { ox: -1.1, oy: 0.48, oz: 0.25, sx: 2.7, sy: 1.48, sz: 2.3 },
  ],
  // 동글동글 지브리 솜사탕형 (4퍼프)
  [
    { ox: 0, oy: 0.15, oz: 0, sx: 4.8, sy: 2.35, sz: 3.9 },
    { ox: 1.85, oy: -0.25, oz: -0.4, sx: 3.2, sy: 1.52, sz: 2.8 },
    { ox: -1.75, oy: -0.15, oz: 0.45, sx: 3.5, sy: 1.68, sz: 3.0 },
    { ox: -0.35, oy: 0.78, oz: -0.2, sx: 2.8, sy: 1.62, sz: 2.5 },
  ],
  // 작은 조각 구름 (3퍼프)
  [
    { ox: 0, oy: 0, oz: 0, sx: 3.9, sy: 1.55, sz: 2.6 },
    { ox: 1.5, oy: -0.12, oz: 0.22, sx: 2.6, sy: 1.24, sz: 2.1 },
    { ox: -1.35, oy: 0.18, oz: -0.18, sx: 2.4, sy: 1.28, sz: 2.0 },
  ],
  // 웅장한 여름 뭉게구름 (6퍼프)
  [
    { ox: 0, oy: 0.1, oz: 0, sx: 6.2, sy: 2.5, sz: 4.1 },
    { ox: 2.6, oy: -0.32, oz: 0.4, sx: 4.2, sy: 1.72, sz: 3.1 },
    { ox: -2.8, oy: -0.26, oz: -0.35, sx: 4.4, sy: 1.80, sz: 3.2 },
    { ox: 0.9, oy: 0.92, oz: 0.12, sx: 3.7, sy: 2.05, sz: 3.0 },
    { ox: -1.25, oy: 0.72, oz: -0.25, sx: 3.2, sy: 1.76, sz: 2.7 },
    { ox: 0.15, oy: 1.38, oz: -0.1, sx: 2.4, sy: 1.48, sz: 2.2 },
  ],
];

// 바람 방향 (+X, +0.32Z) 정규화 — 외곽 언덕 능선(최대 ~72.6m, r=176..348m) 위로 고도·반경 상향 분리
const CLOUD_WIND_LEN = Math.hypot(1.0, 0.32);
const CLOUD_WIND_X = 1.0 / CLOUD_WIND_LEN;
const CLOUD_WIND_Z = 0.32 / CLOUD_WIND_LEN;
const CLOUD_PERP_X = -CLOUD_WIND_Z;
const CLOUD_PERP_Z = CLOUD_WIND_X;
const CLOUD_DRIFT_HALF = WORLD_CLOUD_DRIFT_HALF;
const CLOUD_DRIFT_SPAN = CLOUD_DRIFT_HALF * 2;

const driftingClouds: readonly DriftingCloudSpec[] = [
  // +Z 원경 하늘대 (별빛 비행 기본 시야 능선 위 상공)
  { startAlong: 245, cross: 355, altY: 104.0, speed: 1.72, scale: 3.18, puffs: CLOUD_PUFF_SHAPES[3]! },
  { startAlong: 58, cross: 410, altY: 98.5, speed: 2.02, scale: 2.86, puffs: CLOUD_PUFF_SHAPES[0]! },
  { startAlong: -120, cross: 432, altY: 95.5, speed: 1.58, scale: 3.04, puffs: CLOUD_PUFF_SHAPES[1]! },
  { startAlong: -315, cross: 382, altY: 102.0, speed: 1.88, scale: 2.74, puffs: CLOUD_PUFF_SHAPES[2]! },
  { startAlong: 415, cross: 392, altY: 106.5, speed: 1.48, scale: 2.95, puffs: CLOUD_PUFF_SHAPES[0]! },
  // -Z 원경 하늘대
  { startAlong: -260, cross: -365, altY: 101.0, speed: 1.66, scale: 3.08, puffs: CLOUD_PUFF_SHAPES[0]! },
  { startAlong: -75, cross: -415, altY: 97.0, speed: 1.92, scale: 2.90, puffs: CLOUD_PUFF_SHAPES[3]! },
  { startAlong: 115, cross: -428, altY: 105.0, speed: 1.50, scale: 2.82, puffs: CLOUD_PUFF_SHAPES[1]! },
  { startAlong: 310, cross: -378, altY: 99.5, speed: 1.80, scale: 2.70, puffs: CLOUD_PUFF_SHAPES[2]! },
  // +X / -X 측면 원경 하늘대
  { startAlong: 365, cross: -195, altY: 103.0, speed: 1.54, scale: 3.12, puffs: CLOUD_PUFF_SHAPES[3]! },
  { startAlong: 425, cross: -20, altY: 98.0, speed: 1.76, scale: 2.88, puffs: CLOUD_PUFF_SHAPES[1]! },
  { startAlong: 380, cross: 185, altY: 104.5, speed: 1.62, scale: 2.98, puffs: CLOUD_PUFF_SHAPES[0]! },
  { startAlong: -375, cross: -185, altY: 100.5, speed: 1.68, scale: 2.92, puffs: CLOUD_PUFF_SHAPES[1]! },
  { startAlong: -430, cross: 24, altY: 96.5, speed: 1.96, scale: 2.78, puffs: CLOUD_PUFF_SHAPES[2]! },
  { startAlong: -360, cross: 205, altY: 107.0, speed: 1.44, scale: 3.22, puffs: CLOUD_PUFF_SHAPES[3]! },
  // 천정 고고도 구름층 (내부 상공 통과 시에도 지형 시야선 위로 완전 분리)
  { startAlong: -145, cross: -165, altY: 112.0, speed: 1.42, scale: 2.68, puffs: CLOUD_PUFF_SHAPES[0]! },
  { startAlong: 135, cross: -135, altY: 116.0, speed: 1.35, scale: 2.84, puffs: CLOUD_PUFF_SHAPES[1]! },
  { startAlong: -40, cross: 155, altY: 114.5, speed: 1.52, scale: 2.60, puffs: CLOUD_PUFF_SHAPES[2]! },
];

// 굴뚝 연기 인스탠싱 풀 (중앙 길드 회관 + Tier 2~4 마을 굴뚝 전체 1 draw call, 0-GC)
export const MAX_SMOKE_PUFFS = 96;

// 구역 발전(Tier 상승) · 건축 양식 변경 시 황금 별빛 상승 + 파동 링 축하 연출 (0-GC, 2 draw calls)
const MAX_UPGRADE_SPARKS = 48;
const MAX_ANIM_FLAMES = 48;
export const EMBERS_PER_FLAME = 5;

// 살아있는 초원 생태계 5: 바이옴별 국지 낙화·단풍·눈송이·민들레 단일 InstancedMesh (280개, 1 draw call, 부드러운 알파 꽃잎 스프라이트)
const MAX_BIOME_PARTICLES = 280;

const BIOME_PARTICLE_PALETTES = {
  sakura: [0xfbcfe8, 0xf9a8d4, 0xfda4af, 0xfff1f2],
  autumn: [0xdc2626, 0xea580c, 0xf59e0b, 0xfbbf24],
  snow: [0xffffff, 0xf0f9ff, 0xe0f2fe, 0xbae6fd],
  meadow: [0xfef9c3, 0xfde68a, 0xfffbeb, 0xd9f99d],
} as const;
const MAX_FIREFLIES = WORLD_MAX_FIREFLIES;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initAmbientState(ctx: SceneContext): void {
  ctx.ambient.atmoDayColor = new Color(0xcbe6f2);
  ctx.ambient.atmoSunsetColor = new Color(0xdf9f90);
  ctx.ambient.atmoNightColor = new Color(0x162540);
  ctx.ambient.atmoRainColor = new Color(0x8fa6ba);
  ctx.ambient.atmoSnowDayColor = new Color(0xdceaf5);
  ctx.ambient.atmoSnowNightColor = new Color(0x1d314f);
  ctx.ambient.atmoHighDayColor = new Color(0xd8eef9);
  ctx.ambient.atmoHighSunsetColor = new Color(0xebb09e);
  ctx.ambient.atmoHighNightColor = new Color(0x1f3559);
  ctx.ambient.atmoHighRainColor = new Color(0x9fb4c6);
  ctx.ambient.atmoHighSnowDayColor = new Color(0xe3eff8);
  ctx.ambient.atmoHighSnowNightColor = new Color(0x284066);
  ctx.ambient.smokePuffs = [];
  ctx.ambient.activeUpgradeSparks = [];
  ctx.ambient.upgradeRingState = null;
  ctx.ambient.animatedFlames = [];
  ctx.ambient.activeBiomeParticleCount = 0;
  ctx.ambient.biomeParticleColorScratch = new Color();
}

/** 공용 단위 지오메트리를 받고 뭉게구름을 만든다. */
export function setupClouds(ctx: SceneContext): void {
  const { root } = ctx.core;
  const { matCloud } = ctx.materials;

  // 3. 바람 따라 유유히 흘러가는 15개 비대칭 지브리 뭉게구름 (단일 InstancedMesh 1 draw call, 원형 회전 완전 제거)
  const unitGeos = (ctx.core.unitGeos = getUnitGeometries());
  const totalCloudPuffs = driftingClouds.reduce((sum, c) => sum + c.puffs.length, 0);
  const cloudInst = (ctx.ambient.cloudInst = new InstancedMesh(unitGeos.sphere, matCloud, totalCloudPuffs));
  cloudInst.instanceMatrix.setUsage(DynamicDrawUsage);
  cloudInst.frustumCulled = false;
  root.add(cloudInst);
}

/** 굴뚝 연기 인스턴스를 만든다. */
export function setupChimneySmoke(ctx: SceneContext): void {
  const { root } = ctx.core;
  const { matSmoke } = ctx.materials;
  const smokeGeo = (ctx.ambient.smokeGeo = markSharedGeometry(new PlaneGeometry(0.74, 0.74)));
  const smokeInstanced = (ctx.ambient.smokeInstanced = new InstancedMesh(smokeGeo, matSmoke, MAX_SMOKE_PUFFS));
  smokeInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  smokeInstanced.frustumCulled = false;
  smokeInstanced.renderOrder = 3;
  smokeInstanced.count = 0;
  root.add(smokeInstanced);
}

/** 구역 발전 축하 파티클과 파동 링을 만든다. */
export function setupCelebrationFx(ctx: SceneContext): void {
  const { root } = ctx.core;
  const upgradeSparkGeo = (ctx.ambient.upgradeSparkGeo = markSharedGeometry(new OctahedronGeometry(0.16, 0)));
  const upgradeSparkMat = (ctx.ambient.upgradeSparkMat = new MeshBasicMaterial({
    color: 0xffe072,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  }));
  const upgradeSparkInst = (ctx.ambient.upgradeSparkInst = new InstancedMesh(upgradeSparkGeo, upgradeSparkMat, MAX_UPGRADE_SPARKS));
  upgradeSparkInst.instanceMatrix.setUsage(DynamicDrawUsage);
  upgradeSparkInst.frustumCulled = false;
  upgradeSparkInst.count = 0;
  root.add(upgradeSparkInst);

  const upgradeRingGeo = (ctx.ambient.upgradeRingGeo = markSharedGeometry(new RingGeometry(0.76, 1.0, 32)));
  upgradeRingGeo.rotateX(-Math.PI * 0.5);
  const upgradeRingMat = (ctx.ambient.upgradeRingMat = new MeshBasicMaterial({
    color: 0xffd966,
    transparent: true,
    opacity: 0,
    side: DoubleSide,
    depthWrite: false,
  }));
  const upgradeRingMesh = (ctx.ambient.upgradeRingMesh = new Mesh(upgradeRingGeo, upgradeRingMat));
  upgradeRingMesh.visible = false;
  root.add(upgradeRingMesh);
}

export function triggerDistrictCelebration(ctx: SceneContext, x: number, y: number, z: number, radius: number): void {
  const { activeUpgradeSparks } = ctx.ambient;
  const burstCount = 24;
  for (let i = 0; i < burstCount; i += 1) {
    if (activeUpgradeSparks.length >= MAX_UPGRADE_SPARKS) {
      activeUpgradeSparks.shift();
    }
    const ang = (i / burstCount) * Math.PI * 2 + (i % 3) * 0.19;
    const r = radius * (0.35 + (i % 5) * 0.14);
    activeUpgradeSparks.push({
      x: x + Math.cos(ang) * r,
      y: y + 0.4 + (i % 4) * 0.45,
      z: z + Math.sin(ang) * r,
      vx: Math.cos(ang) * (0.45 + (i % 3) * 0.25),
      vy: 2.2 + (i % 5) * 0.48,
      vz: Math.sin(ang) * (0.45 + (i % 3) * 0.25),
      age: 0,
      maxAge: 1.05 + (i % 4) * 0.14,
      size: 0.72 + (i % 3) * 0.26,
    });
  }
  ctx.ambient.upgradeRingState = {
    x,
    y: y + 0.12,
    z,
    baseRadius: Math.max(1.8, radius * 0.85),
    age: 0,
    maxAge: 1.25,
  };
}

/** 부드러운 물방울형 화염 껍질 지오메트리 (단순 원뿔 실루엣 제거, UV.y = 정규화 높이 0..1) */
function createCampfireFlameGeometry(maxRadius: number, height: number, radialSegs: number, heightSegs: number): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= heightSegs; iy += 1) {
    const v = iy / heightSegs;
    const y = v * height;
    // 바닥 0.45 → h=0.26에서 통통한 화염 배(1.0) → 상단 0.04 부드러운 화염 끝
    const radiusProfile =
      v < 0.26
        ? 0.48 + 0.52 * Math.sin((v / 0.26) * Math.PI * 0.5)
        : Math.pow(Math.max(0.02, 1 - (v - 0.26) / 0.74), 1.35);
    const r = maxRadius * radiusProfile;
    for (let ix = 0; ix <= radialSegs; ix += 1) {
      const u = ix / radialSegs;
      const theta = u * Math.PI * 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      positions.push(c * r, y, s * r);
      normals.push(c, 0.22, s);
      uvs.push(u, v);
    }
  }

  const row = radialSegs + 1;
  for (let iy = 0; iy < heightSegs; iy += 1) {
    for (let ix = 0; ix < radialSegs; ix += 1) {
      const a = iy * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

/** 모닥불 불꽃 인스턴스를 만든다. */
export function setupFlames(ctx: SceneContext): void {
  const { root } = ctx.core;
  const { matFlameCoal, matFlameCore, matFlameEmber, matFlameOuter } = ctx.materials;
  const flameOuterGeo = (ctx.ambient.flameOuterGeo = createCampfireFlameGeometry(0.42, 0.94, 16, 10));
  const flameCoreGeo = (ctx.ambient.flameCoreGeo = createCampfireFlameGeometry(0.24, 0.64, 12, 8));
  const flameCoalGeo = (ctx.ambient.flameCoalGeo = markSharedGeometry(new PlaneGeometry(1.26, 1.26)));
  flameCoalGeo.rotateX(-Math.PI * 0.5);
  const flameEmberGeo = (ctx.ambient.flameEmberGeo = markSharedGeometry(new PlaneGeometry(0.11, 0.11)));

  const flameOuterInst = (ctx.ambient.flameOuterInst = new InstancedMesh(flameOuterGeo, matFlameOuter, MAX_ANIM_FLAMES));
  flameOuterInst.instanceMatrix.setUsage(DynamicDrawUsage);
  flameOuterInst.frustumCulled = false;
  flameOuterInst.renderOrder = 2;
  flameOuterInst.count = 0;
  const flameCoreInst = (ctx.ambient.flameCoreInst = new InstancedMesh(flameCoreGeo, matFlameCore, MAX_ANIM_FLAMES));
  flameCoreInst.instanceMatrix.setUsage(DynamicDrawUsage);
  flameCoreInst.frustumCulled = false;
  flameCoreInst.renderOrder = 3;
  flameCoreInst.count = 0;
  const flameCoalInst = (ctx.ambient.flameCoalInst = new InstancedMesh(flameCoalGeo, matFlameCoal, MAX_ANIM_FLAMES));
  flameCoalInst.frustumCulled = false;
  flameCoalInst.renderOrder = 1;
  flameCoalInst.count = 0;
  const flameEmberInst = (ctx.ambient.flameEmberInst = new InstancedMesh(flameEmberGeo, matFlameEmber, MAX_ANIM_FLAMES * EMBERS_PER_FLAME));
  flameEmberInst.instanceMatrix.setUsage(DynamicDrawUsage);
  flameEmberInst.frustumCulled = false;
  flameEmberInst.renderOrder = 4;
  flameEmberInst.count = 0;
  root.add(flameCoalInst, flameOuterInst, flameCoreInst, flameEmberInst);
}

/** 마을 바이옴 입자를 만든다. */
export function setupBiomeParticles(ctx: SceneContext): void {
  const { root } = ctx.core;
  const biomePetalTex = (ctx.ambient.biomePetalTex = (() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 64, 64);
      ctx.beginPath();
      ctx.moveTo(32, 58);
      ctx.bezierCurveTo(10, 46, 8, 22, 18, 9);
      ctx.bezierCurveTo(24, 4, 29, 8, 32, 15);
      ctx.bezierCurveTo(35, 8, 40, 4, 46, 9);
      ctx.bezierCurveTo(56, 22, 54, 46, 32, 58);
      ctx.closePath();
      const grad = ctx.createRadialGradient(32, 42, 4, 32, 30, 30);
      grad.addColorStop(0, "rgba(255, 255, 255, 0.98)");
      grad.addColorStop(0.75, "rgba(255, 255, 255, 0.90)");
      grad.addColorStop(1, "rgba(255, 255, 255, 0.0)");
      ctx.fillStyle = grad;
      ctx.fill();
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  })());
  const biomeParticleGeo = (ctx.ambient.biomeParticleGeo = markSharedGeometry((() => {
    const g = new PlaneGeometry(0.16, 0.16, 2, 2);
    const pos = g.getAttribute("position");
    for (let i = 0; i < pos.count; i += 1) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      pos.setZ(i, (px * px * 1.4 + py * py * 0.9) - 0.008);
    }
    pos.needsUpdate = true;
    return g;
  })()));
  const biomeParticleMat = ownMat(ctx, new MeshBasicMaterial({
    color: 0xffffff,
    map: biomePetalTex,
    transparent: true,
    opacity: 0.92,
    alphaTest: 0.02,
    side: DoubleSide,
    depthWrite: false,
  }));
  const biomeParticleInst = (ctx.ambient.biomeParticleInst = new InstancedMesh(biomeParticleGeo, biomeParticleMat, MAX_BIOME_PARTICLES));
  biomeParticleInst.instanceMatrix.setUsage(DynamicDrawUsage);
  biomeParticleInst.frustumCulled = false;
  biomeParticleInst.count = 0;
  root.add(biomeParticleInst);

  ctx.ambient.biomeParticleSlots = Array.from({ length: MAX_BIOME_PARTICLES }, (_, i) => ({
    villageX: 0,
    villageZ: 0,
    villageRadius: 7,
    kind: "meadow",
    angle: hash2(i * 1.73, 5.19) * Math.PI * 2,
    radFrac: 0.18 + Math.sqrt(hash2(i * 3.11, 9.43)) * 0.96,
    phase: hash2(i * 2.41, 13.7),
    fallSpeed: 0.11 + hash2(i * 4.27, 2.83) * 0.08,
    swayAmp: 0.65 + hash2(i * 5.09, 8.17) * 0.85,
    scale: 0.72 + hash2(i * 6.31, 4.13) * 0.62,
  }));
}

function resolveBiomeParticleKind(biome: string): "sakura" | "autumn" | "snow" | "meadow" {
  if (biome === "sakura" || biome === "blossom") return "sakura";
  if (biome === "autumn") return "autumn";
  if (biome === "citadel" || biome === "snow") return "snow";
  return "meadow";
}

export function syncVillageBiomeParticlesInternal(ctx: SceneContext, villages: readonly VillageBiomeParticleTarget[]): void {
  const { biomeParticleColorScratch, biomeParticleInst, biomeParticleSlots } = ctx.ambient;
  if (villages.length === 0) {
    ctx.ambient.activeBiomeParticleCount = 0;
    biomeParticleInst.count = 0;
    return;
  }
  const perVillage = Math.max(1, Math.floor(MAX_BIOME_PARTICLES / villages.length));
  let count = 0;
  for (let vi = 0; vi < villages.length && count < MAX_BIOME_PARTICLES; vi += 1) {
    const v = villages[vi]!;
    let resolvedBiome: string = v.biome;
    if (v.biome === "meadow") {
      if (v.label) {
        resolvedBiome = resolveEffectiveVillageTheme({ biome: "meadow", label: v.label });
      } else {
        const matched = ctx.core.currentVillages.find((cv) => Math.hypot(cv.x - v.x, cv.z - v.z) < 0.5);
        if (matched) resolvedBiome = resolveEffectiveVillageTheme(matched);
      }
    }
    const kind = resolveBiomeParticleKind(resolvedBiome);
    const palette = BIOME_PARTICLE_PALETTES[kind];
    const limit = vi === villages.length - 1
      ? MAX_BIOME_PARTICLES - count
      : Math.min(perVillage, MAX_BIOME_PARTICLES - count);
    for (let k = 0; k < limit; k += 1) {
      const slot = biomeParticleSlots[count]!;
      slot.villageX = v.x;
      slot.villageZ = v.z;
      slot.villageRadius = Math.max(4.5, v.radius);
      slot.kind = kind;
      biomeParticleColorScratch.setHex(palette[(count + k) % palette.length]!);
      biomeParticleInst.setColorAt(count, biomeParticleColorScratch);
      count += 1;
    }
  }
  ctx.ambient.activeBiomeParticleCount = count;
  biomeParticleInst.count = count;
  if (biomeParticleInst.instanceColor) biomeParticleInst.instanceColor.needsUpdate = true;
}

/** 반딧불이를 만든다. */
export function setupFireflies(ctx: SceneContext): void {
  const { root } = ctx.core;

  const fireflyGeo = (ctx.ambient.fireflyGeo = new SphereGeometry(0.065, 5, 4));
  const fireflyMat = (ctx.ambient.fireflyMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uOpacity: { value: 0 },
    },
    vertexShader: /* glsl */ `
out vec3 vNormalView;
out vec3 vViewDir;
out float vNearFade;

void main() {
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec3 centerView = (mv * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float camDist = length(centerView);
    float nearFade = smoothstep(1.4, 3.2, camDist);
    float nearScale = nearFade * mix(0.58, 1.0, smoothstep(2.2, 5.5, camDist));
    vec4 mvPos = mv * vec4(position * nearScale, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float camDist = length(mvPos.xyz);
    float nearFade = smoothstep(1.4, 3.2, camDist);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  vNearFade = nearFade;
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`,
    fragmentShader: /* glsl */ `
uniform float uOpacity;
in vec3 vNormalView;
in vec3 vViewDir;
in float vNearFade;
out vec4 fragColor;

void main() {
  if (vNearFade <= 0.004 || uOpacity <= 0.004) discard;
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float coreSoft = smoothstep(0.22, 0.96, ndv);
  vec3 col = mix(vec3(0.66, 0.94, 0.29), vec3(1.0, 0.97, 0.66), coreSoft);
  float alpha = clamp(uOpacity * vNearFade * (0.08 + coreSoft * 0.92), 0.0, 0.96);
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`,
  }));
  const fireflyInstanced = (ctx.ambient.fireflyInstanced = new InstancedMesh(fireflyGeo, fireflyMat, MAX_FIREFLIES));
  fireflyInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  fireflyInstanced.frustumCulled = false;
  root.add(fireflyInstanced);
  ctx.ambient.fireflySeeds = Array.from({ length: MAX_FIREFLIES }, (_, i) => {
    const ang = (i / MAX_FIREFLIES) * Math.PI * 2 * 5.3;
    const rad = 8 + Math.sqrt((i + 0.5) / MAX_FIREFLIES) * (WORLD_PLAY_RADIUS - 14);
    return {
      x: Math.cos(ang) * rad,
      z: Math.sin(ang) * rad,
      phase: i * 1.37,
    };
  });
}

export function registerFlame(ctx: SceneContext, x: number, y: number, z: number, scale = 1): void {
  const { campfireGroundAnchors } = ctx.architecture;
  if (ctx.ambient.animatedFlames.length >= MAX_ANIM_FLAMES) return;
  ctx.ambient.animatedFlames.push({
    x,
    y,
    z,
    scale,
    phase: x * 0.41 + z * 0.37,
  });
  campfireGroundAnchors.push(new Vector3(x, getTerrainBaseHeight(ctx, x, z), z));
}

export function setWeather(ctx: SceneContext, mode: WorldWeatherMode, immediate: boolean = false): void {
  const { assetRegistry, meadowSnowUniform } = ctx.core;
  ctx.core.currentWeather = mode;
  if (immediate) {
    ctx.core.rainStrength = mode === "rain" ? 1 : 0;
    ctx.core.snowStrength = mode === "snow" ? 1 : 0;
    meadowSnowUniform.value = ctx.core.snowStrength;
    assetRegistry.setSnowFactor(ctx.core.snowStrength);
  }
}

/** 비·눈 세기를 목표 날씨로 부드럽게 옮긴다. */
export function updateWeatherStrength(ctx: SceneContext, frame: SceneFrame): void {
  const { meadowSnowUniform } = ctx.core;
  const { dt } = frame;
  const targetRain = ctx.core.currentWeather === "rain" ? 1 : 0;
  ctx.core.rainStrength += (targetRain - ctx.core.rainStrength) * Math.min(1, dt * 3.2);
  const targetSnow = ctx.core.currentWeather === "snow" ? 1 : 0;
  ctx.core.snowStrength += (targetSnow - ctx.core.snowStrength) * Math.min(1, dt * 2.4);
  if (ctx.core.snowStrength < 0.004 && targetSnow === 0) ctx.core.snowStrength = 0;
  else if (ctx.core.snowStrength > 0.996 && targetSnow === 1) ctx.core.snowStrength = 1;
  meadowSnowUniform.value = ctx.core.snowStrength;
}

/** 원경 대기 안개 색 유니폼을 시간대·날씨에 맞춘다. */
export function updateAtmosphereColors(ctx: SceneContext, frame: SceneFrame): void {
  const { meadowAtmoColorUniform, meadowAtmoHighColorUniform, meadowSunsetUniform } = ctx.core;
  const {
    atmoDayColor, atmoHighDayColor, atmoHighNightColor, atmoHighRainColor, atmoHighSnowDayColor,
    atmoHighSnowNightColor, atmoHighSunsetColor, atmoNightColor, atmoRainColor, atmoSnowDayColor,
    atmoSnowNightColor, atmoSunsetColor,
  } = ctx.ambient;
  const { nightFactor } = frame;
  // 176m 외곽 언덕·원경 수목 대기 원근 안개 색상을 낮·노을·밤·비·눈 시간대와 은은하게 동기화
  const sunsetWeight = (frame.sunsetWeight = Math.max(0, 1 - Math.abs(nightFactor - 0.38) * 2.6));
  meadowSunsetUniform.value = sunsetWeight;
  const deepNightWeight = smoothstep(0.32, 0.94, nightFactor);
  meadowAtmoColorUniform.value
    .copy(atmoDayColor)
    .lerp(atmoSunsetColor, sunsetWeight * 0.72)
    .lerp(atmoNightColor, deepNightWeight);
  meadowAtmoHighColorUniform.value
    .copy(atmoHighDayColor)
    .lerp(atmoHighSunsetColor, sunsetWeight * 0.76)
    .lerp(atmoHighNightColor, deepNightWeight);
  if (ctx.core.rainStrength > 0.004) {
    meadowAtmoColorUniform.value.lerp(atmoRainColor, ctx.core.rainStrength * 0.48 * (1 - nightFactor * 0.65));
    meadowAtmoHighColorUniform.value.lerp(atmoHighRainColor, ctx.core.rainStrength * 0.48 * (1 - nightFactor * 0.65));
  }
  if (ctx.core.snowStrength > 0.004) {
    meadowAtmoColorUniform.value.lerp(
      nightFactor > 0.5 ? atmoSnowNightColor : atmoSnowDayColor,
      ctx.core.snowStrength * 0.38,
    );
    meadowAtmoHighColorUniform.value.lerp(
      nightFactor > 0.5 ? atmoHighSnowNightColor : atmoHighSnowDayColor,
      ctx.core.snowStrength * 0.44,
    );
  }
}

/** 연기와 뭉게구름 색을 낮·노을·밤에 맞춘다. */
export function updateSmokeAndCloudTint(ctx: SceneContext, frame: SceneFrame): void {
  const {
    cloudDayEmissive, cloudDayTint, cloudNightEmissive, cloudNightTint, cloudSunsetEmissive, cloudSunsetTint,
    matCloud, matSmoke, smokeDayTint, smokeNightTint,
  } = ctx.materials;
  const { nightFactor, sunsetWeight } = frame;
  matSmoke.color.copy(smokeDayTint).lerp(smokeNightTint, nightFactor * 0.78);
  matSmoke.opacity = 0.62 - nightFactor * 0.14;
  // 낮·노을·밤 하늘 톤에 맞춘 고고도 뭉게구름 색감 (노을 회색화 방지 · 밤 달빛 실버-남색 림 유지)
  const cloudNightBlend = smoothstep(0.35, 0.95, nightFactor);
  const cloudDayWeight = Math.max(0, 1 - sunsetWeight * 0.85 - cloudNightBlend);
  matCloud.color
    .copy(cloudDayTint)
    .lerp(cloudSunsetTint, sunsetWeight * 0.72)
    .lerp(cloudNightTint, cloudNightBlend * 0.74);
  matCloud.emissive
    .copy(cloudDayEmissive)
    .lerp(cloudSunsetEmissive, sunsetWeight)
    .lerp(cloudNightEmissive, smoothstep(0.32, 0.85, nightFactor));
  matCloud.emissiveIntensity = cloudDayWeight * 0.12 + sunsetWeight * 0.24 + smoothstep(0.30, 0.92, nightFactor) * 0.42;
}

/** 모닥불 화염·숯불·불티를 갱신한다. */
export function updateFlames(ctx: SceneContext, frame: SceneFrame): void {
  const { animMat, animPos, animQuat, animScale } = ctx.core;
  const { matFlameCoal, matFlameCore, matFlameOuter } = ctx.materials;
  const { flameCoreInst, flameEmberInst, flameOuterInst } = ctx.ambient;
  const { cameraQuat, elapsed, nightFactor } = frame;

  // 모닥불 이중 셰이더 화염 + 숨 쉬는 숯불 디스크 + 상승 불티(ember)
  if (ctx.ambient.animatedFlames.length > 0) {
    matFlameOuter.uniforms["uTime"]!.value = elapsed;
    matFlameOuter.uniforms["uNight"]!.value = nightFactor;
    matFlameCore.uniforms["uTime"]!.value = elapsed;
    matFlameCore.uniforms["uNight"]!.value = nightFactor;
    matFlameCoal.uniforms["uTime"]!.value = elapsed;
    matFlameCoal.uniforms["uNight"]!.value = nightFactor;

    let emberIdx = 0;
    for (let i = 0; i < ctx.ambient.animatedFlames.length; i += 1) {
      const fl = ctx.ambient.animatedFlames[i]!;
      const f1 = (0.94 + Math.sin(elapsed * 9.5 + fl.phase) * 0.10) * fl.scale;
      const f2 = (0.96 + Math.cos(elapsed * 12.8 + fl.phase) * 0.10) * fl.scale;
      animPos.set(fl.x, fl.y - 0.04, fl.z);
      animQuat.identity();
      animScale.set(fl.scale, f1, fl.scale);
      animMat.compose(animPos, animQuat, animScale);
      flameOuterInst.setMatrixAt(i, animMat);

      animPos.set(fl.x, fl.y - 0.02, fl.z);
      animScale.set(fl.scale, f2, fl.scale);
      animMat.compose(animPos, animQuat, animScale);
      flameCoreInst.setMatrixAt(i, animMat);

      // 모닥불당 5개 상승 불티(ember) 나선형 부유 (부드러운 방사형 글로우 빌보드)
      for (let e = 0; e < EMBERS_PER_FLAME; e += 1) {
        const seed = fl.phase * 1.7 + e * 1.618;
        const life = ((elapsed * (0.46 + (e % 2) * 0.14) + seed * 0.37) % 1 + 1) % 1;
        const spiralAng = elapsed * 2.5 + seed * 3.0 + life * 4.2;
        const rad = (0.10 + life * 0.30) * fl.scale;
        const ex = fl.x + Math.cos(spiralAng) * rad;
        const ez = fl.z + Math.sin(spiralAng) * rad;
        const ey = fl.y + (0.16 + life * 1.85) * fl.scale;
        const fade = Math.sin(life * Math.PI) * (0.78 + nightFactor * 0.42);
        animPos.set(ex, ey, ez);
        if (cameraQuat) {
          animQuat.copy(cameraQuat);
        } else {
          animQuat.identity();
        }
        animScale.setScalar(Math.max(0.01, fade * fl.scale));
        animMat.compose(animPos, animQuat, animScale);
        flameEmberInst.setMatrixAt(emberIdx, animMat);
        emberIdx += 1;
      }
    }
    flameOuterInst.instanceMatrix.needsUpdate = true;
    flameCoreInst.instanceMatrix.needsUpdate = true;
    flameEmberInst.instanceMatrix.needsUpdate = true;
  }
}

/** 마을 바이옴 낙화·낙엽·눈송이를 갱신한다. */
export function updateBiomeParticles(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { biomeParticleInst, biomeParticleSlots } = ctx.ambient;
  const { elapsed, isEcoQuality } = frame;

  // 살아있는 생태계 5: 바이옴별 국지 낙화·단풍·눈송이·민들레 단일 InstancedMesh (1 draw call, 0-GC)
  const effectiveBiomeCount = isEcoQuality
    ? Math.ceil(ctx.ambient.activeBiomeParticleCount * 0.35)
    : ctx.ambient.activeBiomeParticleCount;
  biomeParticleInst.count = effectiveBiomeCount;
  biomeParticleInst.visible = effectiveBiomeCount > 0;
  if (effectiveBiomeCount > 0) {
    for (let i = 0; i < effectiveBiomeCount; i += 1) {
      const p = biomeParticleSlots[i]!;
      const rawLife = (elapsed * p.fallSpeed + p.phase) % 1;
      const life = rawLife < 0 ? rawLife + 1 : rawLife;
      const baseRad = p.villageRadius * p.radFrac;
      const swirl = elapsed * (p.kind === "snow" ? 0.26 : 0.42) + p.phase * 6.283;
      const px = p.villageX + Math.cos(p.angle) * baseRad + Math.sin(swirl) * p.swayAmp;
      const pz = p.villageZ + Math.sin(p.angle) * baseRad + Math.cos(swirl * 0.85) * p.swayAmp;
      const py = p.kind === "meadow"
        ? 0.55 + life * 5.2 + Math.sin(elapsed * 1.9 + p.phase * 8) * 0.35
        : 0.25 + (1 - life) * 7.2;
      const envelope = Math.sin(life * Math.PI);
      const sc = p.scale * Math.max(0.01, envelope) * (p.kind === "autumn" ? 1.22 : p.kind === "snow" ? 0.78 : 1.0);

      animPos.set(px, py, pz);
      if (p.kind === "snow" || p.kind === "meadow") {
        animEuler.set(elapsed * 0.8 + p.phase * 5, elapsed * 1.1 + p.phase * 4, 0);
      } else {
        animEuler.set(
          elapsed * 2.2 + p.phase * 6.0,
          elapsed * 1.6 + p.phase * 4.5,
          Math.sin(elapsed * 3.1 + p.phase * 7.0) * 0.9,
        );
      }
      animQuat.setFromEuler(animEuler);
      animScale.set(sc, sc * (p.kind === "snow" ? 1.0 : 0.85), sc);
      animMat.compose(animPos, animQuat, animScale);
      biomeParticleInst.setMatrixAt(i, animMat);
    }
    biomeParticleInst.instanceMatrix.needsUpdate = true;
  }
}

/** 길드 회관과 마을 굴뚝 연기를 갱신한다. */
export function updateChimneySmoke(ctx: SceneContext, frame: SceneFrame): void {
  const { animMat, animPos, animQuat, animScale, animSpinQuat, zAxisVec } = ctx.core;
  const { smokeInstanced, smokePuffs } = ctx.ambient;
  const { cameraQuat, elapsed, isEcoQuality, nightFactor } = frame;

  // 굴뚝 연기 뭉게 피어오름 (중앙 길드 회관 + 마을 굴뚝 부드러운 빌보드 1 draw call InstancedMesh)
  const rawPuffCount = Math.min(smokePuffs.length, MAX_SMOKE_PUFFS);
  const puffCount = isEcoQuality ? Math.ceil(rawPuffCount * 0.35) : rawPuffCount;
  smokeInstanced.count = puffCount;
  smokeInstanced.visible = puffCount > 0;
  if (puffCount > 0) {
    const cozyNightBoost = 1 + nightFactor * 0.24;
    for (let i = 0; i < puffCount; i += 1) {
      const sp = smokePuffs[i]!;
      const life = (elapsed * 0.26 + sp.phase) % 1;
      const fadeIn = life < 0.14 ? life / 0.14 : 1;
      const fadeOut = life > 0.72 ? (1 - life) / 0.28 : 1;
      const s = (0.58 + life * 1.48) * sp.scale * cozyNightBoost * Math.max(0.01, fadeIn * fadeOut);
      animPos.set(
        sp.baseX + life * 0.78 + Math.sin(elapsed * 1.45 + sp.phase * 6) * 0.11,
        sp.baseY + life * 2.65,
        sp.baseZ - life * 0.30 + Math.cos(elapsed * 1.2 + sp.phase * 5) * 0.08,
      );
      animSpinQuat.setFromAxisAngle(zAxisVec, sp.phase * 6.283 + elapsed * 0.34);
      if (cameraQuat) {
        animQuat.copy(cameraQuat).multiply(animSpinQuat);
      } else {
        animQuat.copy(animSpinQuat);
      }
      animScale.set(s, s, s);
      animMat.compose(animPos, animQuat, animScale);
      smokeInstanced.setMatrixAt(i, animMat);
    }
    smokeInstanced.instanceMatrix.needsUpdate = true;
  }
}

/** 구역 발전 축하 별빛과 파동 링을 갱신한다. */
export function updateCelebrationFx(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { activeUpgradeSparks, upgradeRingMat, upgradeRingMesh, upgradeSparkInst } = ctx.ambient;
  const { dt, elapsed } = frame;

  // 구역 발전 / 건축 양식 변경 황금 별빛 축하 파티클 + 파동 링
  if (activeUpgradeSparks.length > 0) {
    let writeIdx = 0;
    for (let i = 0; i < activeUpgradeSparks.length; i += 1) {
      const sk = activeUpgradeSparks[i]!;
      sk.age += dt;
      if (sk.age >= sk.maxAge) continue;
      const u = sk.age / sk.maxAge;
      sk.x += sk.vx * dt * (1 - u * 0.55);
      sk.y += sk.vy * dt * (1 - u * 0.35);
      sk.z += sk.vz * dt * (1 - u * 0.55);
      const sc = sk.size * Math.sin(u * Math.PI);
      animPos.set(sk.x, sk.y, sk.z);
      animEuler.set(elapsed * 3.5 + i, elapsed * 4.2 + i * 0.7, 0);
      animQuat.setFromEuler(animEuler);
      animScale.set(sc, sc * 1.35, sc);
      animMat.compose(animPos, animQuat, animScale);
      upgradeSparkInst.setMatrixAt(writeIdx, animMat);
      activeUpgradeSparks[writeIdx] = sk;
      writeIdx += 1;
    }
    activeUpgradeSparks.length = writeIdx;
    upgradeSparkInst.count = writeIdx;
    if (writeIdx > 0) {
      upgradeSparkInst.instanceMatrix.needsUpdate = true;
    }
  } else if (upgradeSparkInst.count !== 0) {
    upgradeSparkInst.count = 0;
  }

  if (ctx.ambient.upgradeRingState) {
    ctx.ambient.upgradeRingState.age += dt;
    if (ctx.ambient.upgradeRingState.age >= ctx.ambient.upgradeRingState.maxAge) {
      ctx.ambient.upgradeRingState = null;
      upgradeRingMesh.visible = false;
    } else {
      const u = ctx.ambient.upgradeRingState.age / ctx.ambient.upgradeRingState.maxAge;
      const ease = 1 - Math.pow(1 - u, 3);
      const r = ctx.ambient.upgradeRingState.baseRadius * (0.65 + ease * 1.15);
      upgradeRingMesh.visible = true;
      upgradeRingMesh.position.set(ctx.ambient.upgradeRingState.x, ctx.ambient.upgradeRingState.y + u * 0.55, ctx.ambient.upgradeRingState.z);
      upgradeRingMesh.scale.set(r, 1, r);
      upgradeRingMat.opacity = (1 - u) * 0.85;
    }
  }
}

/** 뭉게구름을 바람 방향으로 흘린다. */
export function updateClouds(ctx: SceneContext, frame: SceneFrame): void {
  const { animMat, animPos, animQuat, animScale } = ctx.core;
  const { cloudInst } = ctx.ambient;
  const { elapsed } = frame;

  // 바람 방향(+X, +0.32Z)으로 각자 다른 속도로 외곽 능선 상공을 유유히 흘러가는 18개 비대칭 지브리 뭉게구름 (0-GC, 1 draw call)
  animQuat.identity();
  let cloudPuffIdx = 0;
  for (let ci = 0; ci < driftingClouds.length; ci += 1) {
    const cl = driftingClouds[ci]!;
    const rawAlong = cl.startAlong + elapsed * cl.speed;
    const wrapped = ((((rawAlong + CLOUD_DRIFT_HALF) % CLOUD_DRIFT_SPAN) + CLOUD_DRIFT_SPAN) % CLOUD_DRIFT_SPAN) - CLOUD_DRIFT_HALF;
    const edgeMargin = CLOUD_DRIFT_HALF - Math.abs(wrapped);
    const edgeFade = smoothstep(0, 46, edgeMargin);
    const cx = wrapped * CLOUD_WIND_X + cl.cross * CLOUD_PERP_X;
    const cz = wrapped * CLOUD_WIND_Z + cl.cross * CLOUD_PERP_Z;
    const horizDist = Math.hypot(cx, cz);
    const innerLift = (1 - smoothstep(WORLD_CLOUD_INNER_LIFT_START_RADIUS, WORLD_CLOUD_INNER_LIFT_END_RADIUS, horizDist)) * 12.0;
    const bobY = Math.sin(elapsed * 0.25 + ci * 1.3) * 0.32;
    const cloudY = cl.altY + innerLift + bobY;
    const effScale = cl.scale * Math.max(0.01, edgeFade);
    for (let pi = 0; pi < cl.puffs.length; pi += 1) {
      const pf = cl.puffs[pi]!;
      animPos.set(cx + pf.ox * effScale, cloudY + pf.oy * effScale, cz + pf.oz * effScale);
      animScale.set(pf.sx * effScale, pf.sy * effScale, pf.sz * effScale);
      animMat.compose(animPos, animQuat, animScale);
      cloudInst.setMatrixAt(cloudPuffIdx, animMat);
      cloudPuffIdx += 1;
    }
  }
  cloudInst.instanceMatrix.needsUpdate = true;
}

/** 야간 반딧불이를 갱신한다. */
export function updateFireflies(ctx: SceneContext, frame: SceneFrame): void {
  const { animMat, animPos, animQuat, animScale } = ctx.core;
  const { fireflyInstanced, fireflyMat, fireflySeeds } = ctx.ambient;
  const { cameraPos, elapsed, flightAlt, nightFactor } = frame;

  // 야간 반딧불이 부유 (카메라 주변 115m 내만 활성 갱신해 176m 전역에서 draw/matrix 비용 절감)
  const ffVisibility = Math.max(0, (nightFactor - 0.22) / 0.78);
  fireflyMat.uniforms["uOpacity"]!.value = ffVisibility * 0.92;
  fireflyInstanced.visible = ffVisibility > 0.02;
  if (fireflyInstanced.visible) {
    animQuat.identity();
    const ffCamX = cameraPos ? cameraPos.x : 0;
    const ffCamZ = cameraPos ? cameraPos.z : 0;
    const ffMaxSq = flightAlt > 5.0 ? 95 * 95 : 115 * 115;
    let ffWrite = 0;
    for (let i = 0; i < MAX_FIREFLIES; i += 1) {
      const seed = fireflySeeds[i]!;
      const dx = seed.x - ffCamX;
      const dz = seed.z - ffCamZ;
      if (dx * dx + dz * dz > ffMaxSq) continue;
      const fx = seed.x + Math.sin(elapsed * 0.8 + seed.phase) * 1.1;
      const fz = seed.z + Math.cos(elapsed * 0.7 + seed.phase) * 1.1;
      const fy = Math.max(0.1, getTerrainBaseHeight(ctx, fx, fz)) + 0.65 + Math.sin(elapsed * 2.1 + seed.phase) * 0.38;
      const pulse = (0.55 + 0.45 * Math.sin(elapsed * 4.2 + seed.phase * 2.3)) * ffVisibility;
      animPos.set(fx, fy, fz);
      animScale.setScalar(Math.max(0.01, pulse));
      animMat.compose(animPos, animQuat, animScale);
      fireflyInstanced.setMatrixAt(ffWrite, animMat);
      ffWrite += 1;
    }
    fireflyInstanced.count = ffWrite;
    fireflyInstanced.visible = ffWrite > 0;
    if (ffWrite > 0) {
      fireflyInstanced.instanceMatrix.needsUpdate = true;
    }
  }
}
