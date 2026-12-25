/** 작업·질문·경보·루틴·작전 깃발처럼 상태를 따라 움직이는 표식. */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  GLSL3,
  InstancedMesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NormalBlending,
  Object3D,
  PlaneGeometry,
  ShaderMaterial,
} from "three";

import { hasActiveGitPulse } from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

import type { WorldVillageSpec } from "../../../shared/world-types.js";
import { foldedPaper, turnedProfile } from "../facility-geometry.js";
import { markSharedGeometry, markSharedMaterial } from "../instanced-buckets.js";
import { GLSL3_TONEMAP_AND_COLORSPACE, HOLO_TABLE_RING_VERTEX } from "../meadow-shaders.js";
import { createFlagClothGeometry } from "../world-prop-geometry.js";
import { EMBERS_PER_FLAME } from "./scene-ambient.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import type { LiveWorkshopEmitter, LiveWorkshopFxKind } from "./scene-types.js";
import type { SceneFrame } from "./scene-update.js";
import { TONE_CRYSTAL_HEX } from "./scene-village-theme.js";

interface DistrictGitFlagAnchor {
  readonly x: number;
  readonly z: number;
  readonly groundY: number;
  readonly poleHeight: number;
  readonly flagY: number;
  readonly baseRotY: number;
  readonly fitScale: number;
  readonly hasExistingPole: boolean;
}

interface ActiveGitPulsePennant {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly baseRotY: number;
  readonly phase: number;
  readonly colorHex: number;
  readonly width: number;
  readonly height: number;
  readonly breezeFreq: number;
  readonly breezeAmp: number;
}

export interface AnimatedBanner {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly baseRotY: number;
  readonly phase: number;
  readonly colorHex: number;
  readonly width: number;
  readonly height: number;
  readonly outpostId?: string | undefined;
}

interface AnimatedCrystal {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly phase: number;
  readonly colorHex: number;
}

interface AnimatedRoutineWindmill {
  readonly villageId: string;
  readonly baseX: number;
  readonly baseY: number;
  readonly baseZ: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly lanternX: number;
  readonly lanternY: number;
  readonly lanternZ: number;
  readonly markerX: number;
  readonly markerY: number;
  readonly markerZ: number;
  readonly faceYaw: number;
  readonly phase: number;
  angle: number;
  currentSpeed: number;
  runningGlow: number;
  attentionFade: number;
}

interface VillageRoutineLiveState {
  readonly routineCount: number;
  readonly routineTotalCount: number;
  readonly routineRunning: boolean;
  readonly routineNeedsAttention: boolean;
}

interface AnimatedStatusBeacon {
  readonly x: number;
  readonly y: number;
  readonly groundY: number;
  readonly z: number;
  readonly ringRadius: number;
  readonly colorHex: number;
  readonly pulseSpeed: number;
  readonly phase: number;
  readonly commodoreId?: string | undefined;
  readonly villageRadius?: number | undefined;
}

export interface LiveStatusState {
  bannerInstGeo: BufferGeometry;
  bannerInstanced: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  gitPulsePoleInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  gitPulseFinialInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  gitPulsePennantInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  districtGitFlagAnchors: Map<string, DistrictGitFlagAnchor>;
  activeGitPulsePennants: ActiveGitPulsePennant[];
  activeGitPulseDistrictCount: number;
  crystalInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  crystalRingInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  routineRotorGeo: BufferGeometry;
  routineRotorInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  routineLanternGlowInst: InstancedMesh<BufferGeometry, MeshBasicMaterial>;
  routineGroundAuraInst: InstancedMesh<BufferGeometry, MeshBasicMaterial>;
  routineAttentionInst: InstancedMesh<BufferGeometry, MeshBasicMaterial>;
  statusBeaconInst: InstancedMesh<BufferGeometry, MeshBasicMaterial>;
  statusRingInst: InstancedMesh<BufferGeometry, MeshBasicMaterial>;
  dispatchPoleGeo: CylinderGeometry;
  dispatchPennantGeo: BufferGeometry;
  matDispatchPennant: MeshStandardMaterial;
  dispatchPoleInst: InstancedMesh<CylinderGeometry, MeshStandardMaterial>;
  dispatchPennantInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  dispatchHaloInst: InstancedMesh<BufferGeometry, MeshBasicMaterial>;
  activeDispatchFlags: {
  readonly x: number;
  readonly z: number;
  readonly groundY: number;
  readonly colorHex: number;
  readonly phase: number;
}[];
  notePinGeo: BufferGeometry;
  matNotePin: MeshStandardMaterial;
  notePinInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  activeNotePins: {
  readonly x: number;
  readonly z: number;
  readonly groundY: number;
  readonly phase: number;
}[];
  holoTableBaseGeo: BufferGeometry;
  holoRingGeo: PlaneGeometry;
  matHoloRing: ShaderMaterial;
  holoTableInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  holoTablesVersion: number;
  lastHoloAuraColorVersion: number;
  lastHoloAuraHoveredId: string | undefined;
  lastHoloAuraSelectedId: string | undefined;
  holoRingInst: InstancedMesh<PlaneGeometry, ShaderMaterial>;
  activeSmokeInst: InstancedMesh<PlaneGeometry, MeshBasicMaterial>;
  activeHoloTables: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly colorHex: number;
  readonly phase: number;
  readonly isWorking: boolean;
  readonly districtId?: string | undefined;
}[];
  activeChimneySmokes: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly phase: number;
}[];
  animatedBanners: AnimatedBanner[];
  animatedCrystals: AnimatedCrystal[];
  animatedRoutineWindmills: AnimatedRoutineWindmill[];
  animatedStatusBeacons: AnimatedStatusBeacon[];
  liveWorkshopEmitters: LiveWorkshopEmitter[];
  workingVillageIds: Set<string>;
  staticAnimatedBanners: AnimatedBanner[];
  villageRoutineStates: Map<string, VillageRoutineLiveState>;
}

// 동적 애니메이션 인스턴스 풀 (깃발·모닥불 불꽃·Tier 5 크리스탈 등대·루틴 미니 풍차·실시간 상태 비콘)
export const MAX_ANIM_BANNERS = 256;
const MAX_ANIM_CRYSTALS = 48;
export const MAX_ROUTINE_WINDMILLS = 24;
const MAX_STATUS_BEACONS = 64;

// F1 구역 Git 펄스 호박빛 깃발 페넌트 풀 (씬 리빌드 없이 syncLiveVillageStates에서 즉시 반영, 기존 unitGeos·bannerInstGeo 재사용)
const MAX_GIT_PULSE_POLES = 96;
const MAX_GIT_PULSE_PENNANTS = 160;

// 홀로그램 RTS 작전 깃발 풀 (씬 리빌드 없이 setDispatchFlags로 즉시 토글, 3 draw calls)
const MAX_DISPATCH_FLAGS = 32;

// 제독 구역 메모 핀 풀 (메모가 있는 Theater 구역 상단에 은은하게 회전 부유, 씬 리빌드 0)
const MAX_NOTE_PINS = 48;

// 구역 석조 표지석 & 활성/호버 시에만 은은히 피어오르는 별빛 반딧불 오라 + 지붕 굴뚝 연기 입자 (단일 InstancedMesh 재사용)
const MAX_HOLO_TABLES = 24;
const SMOKE_PUFFS_PER_ROOF = 4;
const MAX_ACTIVE_SMOKE = MAX_HOLO_TABLES * SMOKE_PUFFS_PER_ROOF;

const WAYMARKER_AURA_FRAGMENT = /* glsl */ `
in vec2 vUv;
in vec3 vColor;
in float vSeed;
out vec4 fragColor;

uniform float uTime;
uniform float uNight;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float breath = 0.86 + 0.14 * sin(uTime * 1.85 + vSeed);
  // 석조 표지석 상단에 부드럽게 감도는 따뜻한 별빛 안개 + 공전 반딧불 3알
  float softPool = exp(-r * r * 4.4) * (1.0 - smoothstep(0.58, 1.0, r));
  float mistRing = (1.0 - smoothstep(0.0, 0.18, abs(r - 0.54))) * 0.34;
  float fireflies = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float ang = uTime * (0.72 + fi * 0.14) + vSeed + fi * 2.0943951;
    float orbitR = 0.34 + 0.12 * sin(uTime * 1.1 + fi * 1.9 + vSeed);
    vec2 fp = vec2(cos(ang), sin(ang)) * orbitR;
    float d = length(p - fp);
    float twinkle = 0.62 + 0.38 * sin(uTime * 3.1 + fi * 2.4 + vSeed);
    fireflies += exp(-d * d * 58.0) * twinkle;
  }

  vec3 warmGold = vec3(0.96, 0.80, 0.44);
  vec3 honeyCore = vec3(1.0, 0.93, 0.72);
  vec3 tint = mix(warmGold, vColor, 0.22);
  vec3 col = mix(tint, honeyCore, clamp(softPool * 0.45 + fireflies * 0.55, 0.0, 0.82));

  float alpha = clamp((softPool * 0.34 + mistRing * 0.24 + fireflies * 0.52) * breath * mix(0.32, 0.52, uNight), 0.0, 0.46);
  if (alpha < 0.01) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initLiveState(ctx: SceneContext): void {
  ctx.live.districtGitFlagAnchors = new Map<string, DistrictGitFlagAnchor>();
  ctx.live.activeGitPulsePennants = [];
  ctx.live.activeGitPulseDistrictCount = 0;
  ctx.live.activeDispatchFlags = [];
  ctx.live.activeNotePins = [];
  ctx.live.holoTablesVersion = 0;
  ctx.live.lastHoloAuraColorVersion = -1;
  ctx.live.lastHoloAuraHoveredId = undefined;
  ctx.live.lastHoloAuraSelectedId = undefined;
  ctx.live.activeHoloTables = [];
  ctx.live.activeChimneySmokes = [];
  ctx.live.animatedBanners = [];
  ctx.live.animatedCrystals = [];
  ctx.live.animatedRoutineWindmills = [];
  ctx.live.animatedStatusBeacons = [];
  ctx.live.liveWorkshopEmitters = [];
  ctx.live.workingVillageIds = new Set<string>();
  ctx.live.staticAnimatedBanners = [];
  ctx.live.villageRoutineStates = new Map<string, VillageRoutineLiveState>();
}

/** 깃발과 Git 펄스 페넌트 인스턴스를 만든다. */
export function setupBanners(ctx: SceneContext): void {
  const { root, unitGeos } = ctx.core;
  const { matBannerBase, matBrass, matGitPulsePennant } = ctx.materials;

  // V-추가1: 경량 분할 천 메시(48 tris, 깃대 x=0 고정) + 공유 회화풍 천 셰이더(추가 draw call 0, 천막과 동일 프로그램 공유)
  const bannerInstGeo = (ctx.live.bannerInstGeo = markSharedGeometry(createFlagClothGeometry()));
  const bannerInstanced = (ctx.live.bannerInstanced = new InstancedMesh(bannerInstGeo, matBannerBase, MAX_ANIM_BANNERS));
  bannerInstanced.receiveShadow = true;
  bannerInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  bannerInstanced.frustumCulled = false;
  bannerInstanced.count = 0;
  root.add(bannerInstanced);
  const gitPulsePoleInst = (ctx.live.gitPulsePoleInst = new InstancedMesh(unitGeos.cylinderTapered, matBrass, MAX_GIT_PULSE_POLES));
  gitPulsePoleInst.castShadow = true;
  gitPulsePoleInst.frustumCulled = false;
  gitPulsePoleInst.count = 0;
  gitPulsePoleInst.visible = false;
  const gitPulseFinialInst = (ctx.live.gitPulseFinialInst = new InstancedMesh(unitGeos.octahedron, matBrass, MAX_GIT_PULSE_POLES));
  gitPulseFinialInst.frustumCulled = false;
  gitPulseFinialInst.count = 0;
  gitPulseFinialInst.visible = false;
  const gitPulsePennantInst = (ctx.live.gitPulsePennantInst = new InstancedMesh(bannerInstGeo, matGitPulsePennant, MAX_GIT_PULSE_PENNANTS));
  gitPulsePennantInst.receiveShadow = true;
  gitPulsePennantInst.instanceMatrix.setUsage(DynamicDrawUsage);
  gitPulsePennantInst.frustumCulled = false;
  gitPulsePennantInst.count = 0;
  gitPulsePennantInst.visible = false;
  root.add(gitPulsePoleInst, gitPulseFinialInst, gitPulsePennantInst);
}

/** 수정·루틴 풍차·상태 비콘·작전 깃발·메모 핀·구역 표지석 인스턴스를 만든다. */
export function setupLiveStatusFx(ctx: SceneContext): void {
  const { root, unitGeos } = ctx.core;
  const { matBrass, matCanvas, matCrystal, matSmoke, matStone } = ctx.materials;
  const { smokeGeo } = ctx.ambient;

  const crystalInst = (ctx.live.crystalInst = new InstancedMesh(unitGeos.octahedron, matCrystal, MAX_ANIM_CRYSTALS));
  crystalInst.instanceMatrix.setUsage(DynamicDrawUsage);
  crystalInst.frustumCulled = false;
  crystalInst.count = 0;
  const crystalRingInst = (ctx.live.crystalRingInst = new InstancedMesh(unitGeos.torusXZ, matBrass, MAX_ANIM_CRYSTALS));
  crystalRingInst.instanceMatrix.setUsage(DynamicDrawUsage);
  crystalRingInst.frustumCulled = false;
  crystalRingInst.count = 0;
  root.add(crystalInst, crystalRingInst);

  const routineRotorGeo = (ctx.live.routineRotorGeo = createMiniWindmillRotorGeometry());
  const routineRotorInst = (ctx.live.routineRotorInst = new InstancedMesh(routineRotorGeo, matCanvas, MAX_ROUTINE_WINDMILLS));
  routineRotorInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineRotorInst.frustumCulled = false;
  routineRotorInst.count = 0;

  // 루틴 실행 중 은은한 등불 오라(풍차 창·등불 글로우 + 지면 링) 및 확인 필요 알림 표식 (InstancedMesh 저비용, 낮/밤 공용 가독)
  const matRoutineLanternGlow = ownMat(ctx, new MeshBasicMaterial({
    color: 0xffc857,
    transparent: true,
    opacity: 0.54,
    depthWrite: false,
  }));
  const matRoutineGroundAura = ownMat(ctx, new MeshBasicMaterial({
    color: 0xf5b841,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  }));
  const matRoutineAttention = ownMat(ctx, new MeshBasicMaterial({
    color: 0xf59438,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  }));
  const routineLanternGlowInst = (ctx.live.routineLanternGlowInst = new InstancedMesh(unitGeos.sphere, matRoutineLanternGlow, MAX_ROUTINE_WINDMILLS));
  routineLanternGlowInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineLanternGlowInst.frustumCulled = false;
  routineLanternGlowInst.count = 0;
  const routineGroundAuraInst = (ctx.live.routineGroundAuraInst = new InstancedMesh(unitGeos.torusXZ, matRoutineGroundAura, MAX_ROUTINE_WINDMILLS));
  routineGroundAuraInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineGroundAuraInst.frustumCulled = false;
  routineGroundAuraInst.count = 0;
  const routineAttentionInst = (ctx.live.routineAttentionInst = new InstancedMesh(unitGeos.octahedron, matRoutineAttention, MAX_ROUTINE_WINDMILLS));
  routineAttentionInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineAttentionInst.frustumCulled = false;
  routineAttentionInst.count = 0;
  root.add(routineRotorInst, routineLanternGlowInst, routineGroundAuraInst, routineAttentionInst);

  // 경보·확인 필요 상태의 은은한 별빛 반딧불 표식 + 지면 오라 링 (평상시 작업 구역의 불투명 하늘색 다이아몬드 제거)
  const matStatusBeacon = ownMat(ctx, new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  }));
  const matStatusRing = ownMat(ctx, new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  }));
  const statusBeaconInst = (ctx.live.statusBeaconInst = new InstancedMesh(unitGeos.octahedron, matStatusBeacon, MAX_STATUS_BEACONS));
  statusBeaconInst.instanceMatrix.setUsage(DynamicDrawUsage);
  statusBeaconInst.frustumCulled = false;
  statusBeaconInst.count = 0;
  const statusRingInst = (ctx.live.statusRingInst = new InstancedMesh(unitGeos.torusXZ, matStatusRing, MAX_STATUS_BEACONS));
  statusRingInst.instanceMatrix.setUsage(DynamicDrawUsage);
  statusRingInst.frustumCulled = false;
  statusRingInst.count = 0;
  root.add(statusBeaconInst, statusRingInst);
  const dispatchPoleGeo = (ctx.live.dispatchPoleGeo = markSharedGeometry(new CylinderGeometry(0.055, 0.075, 2.75, 8)));
  dispatchPoleGeo.translate(0, 1.375, 0);
  const dispatchPennantGeo = (ctx.live.dispatchPennantGeo = markSharedGeometry(createFlagClothGeometry(true).scale(1.22, 0.66, 1)));
  const matDispatchPennant = (ctx.live.matDispatchPennant = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffe49e,
    emissiveIntensity: 0.72,
    roughness: 0.24,
    metalness: 0.14,
    transparent: true,
    opacity: 0.92,
    side: DoubleSide,
  })));
  const matDispatchHalo = ownMat(ctx, new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
  }));
  const dispatchPoleInst = (ctx.live.dispatchPoleInst = new InstancedMesh(dispatchPoleGeo, matBrass, MAX_DISPATCH_FLAGS));
  dispatchPoleInst.instanceMatrix.setUsage(DynamicDrawUsage);
  dispatchPoleInst.frustumCulled = false;
  dispatchPoleInst.count = 0;
  const dispatchPennantInst = (ctx.live.dispatchPennantInst = new InstancedMesh(dispatchPennantGeo, matDispatchPennant, MAX_DISPATCH_FLAGS));
  dispatchPennantInst.instanceMatrix.setUsage(DynamicDrawUsage);
  dispatchPennantInst.frustumCulled = false;
  dispatchPennantInst.count = 0;
  const dispatchHaloInst = (ctx.live.dispatchHaloInst = new InstancedMesh(unitGeos.torusXZ, matDispatchHalo, MAX_DISPATCH_FLAGS));
  dispatchHaloInst.instanceMatrix.setUsage(DynamicDrawUsage);
  dispatchHaloInst.frustumCulled = false;
  dispatchHaloInst.count = 0;
  root.add(dispatchPoleInst, dispatchPennantInst, dispatchHaloInst);
  const notePinGeo = (ctx.live.notePinGeo = markSharedGeometry(foldedPaper(false)));
  const matNotePin = (ctx.live.matNotePin = ownMat(ctx, new MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.92,
    roughness: 0.24,
    metalness: 0.16,
  })));
  const notePinInst = (ctx.live.notePinInst = new InstancedMesh(notePinGeo, matNotePin, MAX_NOTE_PINS));
  notePinInst.instanceMatrix.setUsage(DynamicDrawUsage);
  notePinInst.frustumCulled = false;
  notePinInst.count = 0;
  root.add(notePinInst);

  const holoTableBaseGeo = (ctx.live.holoTableBaseGeo = markSharedGeometry(turnedProfile(8, [
    [0.34, 0], [0.34, 0.073], [0.232, 0.138], [0.179, 0.415], [0.26, 0.475], [0.251, 0.54], [0, 0.54],
  ])));
  const holoRingGeo = (ctx.live.holoRingGeo = markSharedGeometry(new PlaneGeometry(1.05, 1.05)));
  holoRingGeo.rotateX(-Math.PI * 0.5);
  const matHoloRing = (ctx.live.matHoloRing = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: HOLO_TABLE_RING_VERTEX,
    fragmentShader: WAYMARKER_AURA_FRAGMENT,
  })));

  const holoTableInst = (ctx.live.holoTableInst = new InstancedMesh(holoTableBaseGeo, matStone, MAX_HOLO_TABLES));
  holoTableInst.frustumCulled = false;
  holoTableInst.count = 0;

  const holoRingInst = (ctx.live.holoRingInst = new InstancedMesh(holoRingGeo, matHoloRing, MAX_HOLO_TABLES));
  holoRingInst.instanceMatrix.setUsage(DynamicDrawUsage);
  holoRingInst.frustumCulled = false;
  holoRingInst.renderOrder = 4;
  holoRingInst.count = 0;

  const activeSmokeInst = (ctx.live.activeSmokeInst = new InstancedMesh(smokeGeo, matSmoke, MAX_ACTIVE_SMOKE));
  activeSmokeInst.instanceMatrix.setUsage(DynamicDrawUsage);
  activeSmokeInst.frustumCulled = false;
  activeSmokeInst.renderOrder = 3;
  activeSmokeInst.count = 0;
  root.add(holoTableInst, holoRingInst, activeSmokeInst);
}

// 루틴 풍차 4엽 날개 단일 BufferGeometry (모든 루틴 마을 풍차를 1 draw call로 회전)
function createMiniWindmillRotorGeometry(): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const pushQuad = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) => {
    positions.push(
      ax, ay, 0, bx, by, 0, cx, cy, 0,
      ax, ay, 0, cx, cy, 0, dx, dy, 0,
    );
    for (let k = 0; k < 6; k += 1) normals.push(0, 0, 1);
  };
  for (let i = 0; i < 4; i += 1) {
    const ang = (i * Math.PI) / 2;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const rot = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c];
    // 캔버스 날개 1엽 (중심에서 반경 0.24..1.32)
    const [x0, y0] = rot(0.05, 0.24);
    const [x1, y1] = rot(0.36, 0.24);
    const [x2, y2] = rot(0.32, 1.32);
    const [x3, y3] = rot(0.05, 1.32);
    pushQuad(x0, y0, x1, y1, x2, y2, x3, y3);
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

export function registerBanner(ctx: SceneContext, x: number, y: number, z: number, baseRotY: number, colorHex: number, width = 0.92, height = 0.46): void {
  if (ctx.live.animatedBanners.length >= MAX_ANIM_BANNERS) return;
  ctx.live.animatedBanners.push({
    x,
    y,
    z,
    baseRotY,
    phase: x * 0.27 + z * 0.19,
    colorHex,
    width,
    height,
  });
}

export function registerCrystal(ctx: SceneContext, x: number, y: number, z: number, scale: number, colorHex: number): void {
  if (ctx.live.animatedCrystals.length >= MAX_ANIM_CRYSTALS) return;
  ctx.live.animatedCrystals.push({
    x,
    y,
    z,
    scale,
    phase: x * 0.23 + z * 0.31,
    colorHex,
  });
}

/** 깃발·불꽃·수정·루틴 풍차 인스턴스 수와 색을 새 배치에 맞춘다. */
export function resetLiveInstances(ctx: SceneContext): void {
  const { animMat, animPos, animQuat, animScale, statusColorScratch } = ctx.core;
  const {
    bannerInstanced, crystalInst, crystalRingInst, routineAttentionInst, routineGroundAuraInst,
    routineLanternGlowInst, routineRotorInst,
  } = ctx.live;
  const { flameCoalInst, flameCoreInst, flameEmberInst, flameOuterInst } = ctx.ambient;

  // 동적 인스턴스 색상 초기화 (깃발 · 크리스탈 등대)
  const tmpInstColor = new Color();
  bannerInstanced.count = ctx.live.animatedBanners.length;
  for (let i = 0; i < ctx.live.animatedBanners.length; i += 1) {
    tmpInstColor.setHex(ctx.live.animatedBanners[i]!.colorHex);
    bannerInstanced.setColorAt(i, tmpInstColor);
  }
  if (bannerInstanced.instanceColor) bannerInstanced.instanceColor.needsUpdate = true;

  flameOuterInst.count = ctx.ambient.animatedFlames.length;
  flameCoreInst.count = ctx.ambient.animatedFlames.length;
  flameCoalInst.count = ctx.ambient.animatedFlames.length;
  flameCoalInst.visible = ctx.ambient.animatedFlames.length > 0;
  if (ctx.ambient.animatedFlames.length > 0) {
    animQuat.identity();
    for (let i = 0; i < ctx.ambient.animatedFlames.length; i += 1) {
      const fl = ctx.ambient.animatedFlames[i]!;
      animPos.set(fl.x, fl.y - 0.075, fl.z);
      animScale.set(fl.scale, 1, fl.scale);
      animMat.compose(animPos, animQuat, animScale);
      flameCoalInst.setMatrixAt(i, animMat);
    }
    flameCoalInst.instanceMatrix.needsUpdate = true;
  }
  flameEmberInst.count = ctx.ambient.animatedFlames.length * EMBERS_PER_FLAME;

  crystalInst.count = ctx.live.animatedCrystals.length;
  crystalRingInst.count = ctx.live.animatedCrystals.length;
  for (let i = 0; i < ctx.live.animatedCrystals.length; i += 1) {
    tmpInstColor.setHex(0xf3ead8).lerp(statusColorScratch.setHex(ctx.live.animatedCrystals[i]!.colorHex), 0.22);
    crystalInst.setColorAt(i, tmpInstColor);
  }
  if (crystalInst.instanceColor) crystalInst.instanceColor.needsUpdate = true;

  routineRotorInst.count = ctx.live.animatedRoutineWindmills.length;
  if (ctx.live.animatedRoutineWindmills.length === 0) {
    routineLanternGlowInst.count = 0;
    routineGroundAuraInst.count = 0;
    routineAttentionInst.count = 0;
  }
}

function classifyWorkStepFx(step: string): LiveWorkshopFxKind {
  const lower = step.toLowerCase();
  if (lower.includes("edit") || lower.includes("write") || lower.includes("run") || lower.includes("bash") || lower.includes("build")) {
    return "spark";
  }
  if (lower.includes("think") || lower.includes("read") || lower.includes("search") || lower.includes("fetch") || lower.includes("delegate")) {
    return "pulse";
  }
  return "smoke";
}

export function districtRoofHeight(tier: number): number {
  switch (tier) {
    case 0: return 1.1;
    case 1: return 1.6;
    case 2: return 2.5;
    case 3: return 3.4;
    case 4: return 4.2;
    default: return 5.2;
  }
}

/**
 * 실시간 작업·질문·경보 상태를 전체 지형/건물 리빌드 없이 경량 비콘/에미터 버퍼에만 반영한다.
 */
export function syncLiveVillageStates(ctx: SceneContext, villages: readonly WorldVillageSpec[]): void {
  const { animMat, animPos, animQuat, animScale, statusColorScratch } = ctx.core;
  const {
    activeSmokeInst, districtGitFlagAnchors, gitPulseFinialInst, gitPulsePennantInst, gitPulsePoleInst,
    holoRingInst, holoTableInst, statusBeaconInst, statusRingInst, villageRoutineStates, workingVillageIds,
  } = ctx.live;
  const nextEmitters: LiveWorkshopEmitter[] = [];
  const nextBeacons: AnimatedStatusBeacon[] = [];
  const nextHoloTables: typeof ctx.live.activeHoloTables = [];
  const nextChimneySmokes: typeof ctx.live.activeChimneySmokes = [];
  const nextGitPoles: { readonly x: number; readonly groundY: number; readonly z: number; readonly height: number; readonly fitScale: number }[] = [];
  const nextGitPennants: ActiveGitPulsePennant[] = [];
  let nextGitDistrictCount = 0;
  workingVillageIds.clear();
  villageRoutineStates.clear();

  const pushBeacon = (
    x: number,
    y: number,
    groundY: number,
    z: number,
    ringRadius: number,
    colorHex: number,
    pulseSpeed: number,
    commodoreId?: string,
    villageRadius?: number,
  ) => {
    if (nextBeacons.length >= MAX_STATUS_BEACONS) return;
    nextBeacons.push({
      x,
      y,
      groundY,
      z,
      ringRadius,
      colorHex,
      pulseSpeed,
      phase: x * 0.19 + z * 0.23,
      commodoreId,
      villageRadius,
    });
  };

  const pushHoloAndSmoke = (
    yardX: number,
    yardZ: number,
    roofX: number,
    roofY: number,
    roofZ: number,
    colorHex: number,
    isWorking: boolean,
    districtId?: string,
  ) => {
    if (nextHoloTables.length < MAX_HOLO_TABLES) {
      const ygy = Math.max(0.08, getTerrainBaseHeight(ctx, yardX, yardZ));
      nextHoloTables.push({
        x: yardX,
        y: ygy,
        z: yardZ,
        colorHex,
        phase: yardX * 0.31 + yardZ * 0.27,
        isWorking,
        districtId,
      });
    }
    if (nextChimneySmokes.length < MAX_HOLO_TABLES) {
      nextChimneySmokes.push({
        x: roofX,
        y: roofY,
        z: roofZ,
        phase: roofX * 0.23 + roofZ * 0.19,
      });
    }
  };

  for (const v of villages) {
    const gy = Math.max(0.1, getTerrainBaseHeight(ctx, v.x, v.z));
    const isVillageWorking = Boolean(v.workStep) || v.activeObjectiveCount > 0;
    if (isVillageWorking) {
      workingVillageIds.add(v.id);
    }
    villageRoutineStates.set(v.id, {
      routineCount: v.routineCount,
      routineTotalCount: v.routineTotalCount ?? v.routineCount,
      routineRunning: Boolean(v.routineRunning),
      routineNeedsAttention: Boolean(v.routineNeedsAttention),
    });

    if (v.hasError) {
      nextEmitters.push({ x: v.x, y: gy + 2.8, z: v.z, kind: "alert" });
      pushBeacon(v.x, gy + 2.85, gy, v.z, 1.95, 0xfb7185, 3.2, v.commodoreId, v.radius);
    } else if (v.needsAttention || v.openAsksCount > 0) {
      // 승인 대기 마을 중앙은 V1 호박빛 등불 후광 + 반딧불 입자(living-workflow-fx.ts)가 전담하므로 중복 링·비콘·빈땅 파티클을 생략한다.
    }
    // 일반 작업 중인 마을·구역은 석조 표지석의 은은한 반딧불 오라·굴뚝 연기·작업 스파크가 표현하므로 상공 불투명 하늘색 다이아몬드 비콘을 띄우지 않는다.

    let emittedOnDistrict = false;
    let addedDistrictHolo = false;
    for (const d of v.districts) {
      const dgy = Math.max(0.1, getTerrainBaseHeight(ctx, d.x, d.z));
      const roofY = dgy + districtRoofHeight(d.tier);
      if (d.hasError) {
        nextEmitters.push({ x: d.x, y: roofY, z: d.z, kind: "alert" });
        pushBeacon(d.x, roofY + 0.65, dgy, d.z, d.radius * 0.64, 0xfb7185, 3.2);
        emittedOnDistrict = true;
      } else if (d.needsAttention) {
        nextEmitters.push({ x: d.x, y: roofY, z: d.z, kind: "ask" });
        pushBeacon(d.x, roofY + 0.62, dgy, d.z, d.radius * 0.62, 0xf6cf65, 2.4);
        emittedOnDistrict = true;
      } else if (d.activeWorkStep) {
        const kind = classifyWorkStepFx(d.activeWorkStep);
        nextEmitters.push({ x: d.x, y: roofY, z: d.z, kind });
        if (kind === "spark" && d.tier >= 2) {
          nextEmitters.push({ x: d.x + 0.35, y: roofY + 0.25, z: d.z - 0.35, kind: "smoke" });
        }
        emittedOnDistrict = true;
      }

      if (d.activeWorkStep || (d.linkedObjectiveIds.length > 0 && v.activeObjectiveCount > 0)) {
        // 구역 건물 현관문 정면 동선을 비운 측면 마당에 회전 홀로그램 작전 테이블 + 지붕 굴뚝 연기 활성화
        const frontDist = Math.max(1.95, d.radius * 0.78);
        const fwdX = Math.sin(d.rotationY);
        const fwdZ = Math.cos(d.rotationY);
        const rightX = Math.cos(d.rotationY);
        const rightZ = -Math.sin(d.rotationY);
        const candidates: readonly [number, number][] = [
          [-1.52, frontDist],
          [1.52, frontDist],
          [-1.78, Math.max(1.25, d.radius * 0.52)],
          [1.78, Math.max(1.25, d.radius * 0.52)],
        ];
        let chosenX = d.x - rightX * 1.52 + fwdX * frontDist;
        let chosenZ = d.z - rightZ * 1.52 + fwdZ * frontDist;
        for (const [lat, fwd] of candidates) {
          const cx = d.x + rightX * lat + fwdX * fwd;
          const cz = d.z + rightZ * lat + fwdZ * fwd;
          const distCenter = Math.hypot(cx - v.x, cz - v.z);
          const hitsOtherDistrict = v.districts.some(
            (other) => other.id !== d.id && Math.hypot(cx - other.x, cz - other.z) < other.radius * 0.74 + 0.95,
          );
          if (distCenter >= 2.35 && distCenter <= v.radius - 1.15 && !hitsOtherDistrict) {
            chosenX = cx;
            chosenZ = cz;
            break;
          }
        }
        pushHoloAndSmoke(
          chosenX,
          chosenZ,
          d.x - 0.35,
          roofY + 0.18,
          d.z - 0.25,
          TONE_CRYSTAL_HEX[d.tone],
          Boolean(d.activeWorkStep),
          d.id,
        );
        addedDistrictHolo = true;
      }

      // F1 은은한 3D 공간 연동: 미커밋 변경이나 파생 워크트리가 있는 구역 건물 깃발에 호박빛 페넌트·미풍 부여
      if (hasActiveGitPulse(d.git)) {
        nextGitDistrictCount += 1;
        const git = d.git!;
        const isDirty = git.dirtyCount > 0;
        const hasWorktrees = git.worktreeCount > 0;
        const anchor = districtGitFlagAnchors.get(d.id) ?? {
          x: d.x + Math.sin(d.rotationY) * 1.15,
          z: d.z + Math.cos(d.rotationY) * 1.15,
          groundY: dgy,
          poleHeight: 2.45,
          flagY: dgy + 2.28,
          baseRotY: d.rotationY + 0.28,
          fitScale: 1,
          hasExistingPole: false,
        };
        if (!anchor.hasExistingPole && nextGitPoles.length < MAX_GIT_PULSE_POLES) {
          nextGitPoles.push({
            x: anchor.x,
            groundY: anchor.groundY,
            z: anchor.z,
            height: anchor.poleHeight,
            fitScale: anchor.fitScale,
          });
        }
        const phase = anchor.x * 0.31 + anchor.z * 0.23;
        if (nextGitPennants.length < MAX_GIT_PULSE_PENNANTS) {
          nextGitPennants.push({
            x: anchor.x,
            y: anchor.flagY,
            z: anchor.z,
            baseRotY: anchor.baseRotY,
            phase,
            colorHex: isDirty ? 0xf59e0b : 0xfbbf24,
            width: 0.76 * anchor.fitScale,
            height: 0.25 * anchor.fitScale,
            breezeFreq: hasWorktrees ? 3.05 : 2.55,
            breezeAmp: hasWorktrees ? 0.18 : 0.13,
          });
        }
        if (hasWorktrees && nextGitPennants.length < MAX_GIT_PULSE_PENNANTS) {
          nextGitPennants.push({
            x: anchor.x,
            y: anchor.flagY - 0.25 * anchor.fitScale,
            z: anchor.z,
            baseRotY: anchor.baseRotY + 0.08,
            phase: phase + 0.85,
            colorHex: 0xfcd34d,
            width: 0.56 * anchor.fitScale,
            height: 0.17 * anchor.fitScale,
            breezeFreq: 3.35,
            breezeAmp: 0.21,
          });
        }
      }
    }

    if (v.workStep && !emittedOnDistrict) {
      const kind = classifyWorkStepFx(v.workStep);
      nextEmitters.push({ x: v.x, y: gy + 2.2, z: v.z, kind });
    }
    if (isVillageWorking && !addedDistrictHolo) {
      // 활성 목표/작업이 있는 마을 중앙 마당에 홀로그램 작전 테이블 + 대표 건물 지붕 연기 표시
      const primaryD = v.districts[0];
      const roofX = primaryD ? primaryD.x - 0.3 : v.x;
      const roofZ = primaryD ? primaryD.z - 0.2 : v.z;
      const roofY = primaryD
        ? Math.max(0.1, getTerrainBaseHeight(ctx, primaryD.x, primaryD.z)) + districtRoofHeight(primaryD.tier) + 0.18
        : gy + 1.85;
      pushHoloAndSmoke(v.x, v.z, roofX, roofY, roofZ, TONE_CRYSTAL_HEX[v.tone], Boolean(v.workStep));
    }
  }

  ctx.live.liveWorkshopEmitters = nextEmitters;
  ctx.live.animatedStatusBeacons = nextBeacons;
  ctx.live.activeHoloTables = nextHoloTables;
  ctx.live.activeChimneySmokes = nextChimneySmokes;

  statusBeaconInst.count = nextBeacons.length;
  statusBeaconInst.visible = nextBeacons.length > 0;
  statusRingInst.count = nextBeacons.length;
  statusRingInst.visible = nextBeacons.length > 0;
  for (let i = 0; i < nextBeacons.length; i += 1) {
    statusColorScratch.setHex(nextBeacons[i]!.colorHex);
    statusBeaconInst.setColorAt(i, statusColorScratch);
    statusRingInst.setColorAt(i, statusColorScratch);
  }
  if (statusBeaconInst.instanceColor) statusBeaconInst.instanceColor.needsUpdate = true;
  if (statusRingInst.instanceColor) statusRingInst.instanceColor.needsUpdate = true;

  holoTableInst.count = nextHoloTables.length;
  holoTableInst.visible = nextHoloTables.length > 0;
  if (nextHoloTables.length > 0) {
    animQuat.identity();
    animScale.set(1, 1, 1);
    for (let i = 0; i < nextHoloTables.length; i += 1) {
      const ht = nextHoloTables[i]!;
      animPos.set(ht.x, ht.y, ht.z);
      animMat.compose(animPos, animQuat, animScale);
      holoTableInst.setMatrixAt(i, animMat);
    }
    holoTableInst.instanceMatrix.needsUpdate = true;
  }
  ctx.live.holoTablesVersion += 1;
  holoRingInst.count = 0;
  holoRingInst.visible = false;

  activeSmokeInst.count = nextChimneySmokes.length * SMOKE_PUFFS_PER_ROOF;

  ctx.live.activeGitPulseDistrictCount = nextGitDistrictCount;
  ctx.live.activeGitPulsePennants = nextGitPennants;
  gitPulsePoleInst.count = nextGitPoles.length;
  gitPulsePoleInst.visible = nextGitPoles.length > 0;
  gitPulseFinialInst.count = nextGitPoles.length;
  gitPulseFinialInst.visible = nextGitPoles.length > 0;
  if (nextGitPoles.length > 0) {
    const poleDummy = new Object3D();
    for (let i = 0; i < nextGitPoles.length; i += 1) {
      const pole = nextGitPoles[i]!;
      poleDummy.position.set(pole.x, pole.groundY + pole.height * 0.5, pole.z);
      poleDummy.rotation.set(0, 0, 0);
      poleDummy.scale.set(0.056 * pole.fitScale, pole.height, 0.056 * pole.fitScale);
      poleDummy.updateMatrix();
      gitPulsePoleInst.setMatrixAt(i, poleDummy.matrix);

      poleDummy.position.set(pole.x, pole.groundY + pole.height + 0.06 * pole.fitScale, pole.z);
      poleDummy.scale.setScalar(0.11 * pole.fitScale);
      poleDummy.updateMatrix();
      gitPulseFinialInst.setMatrixAt(i, poleDummy.matrix);
    }
    gitPulsePoleInst.instanceMatrix.needsUpdate = true;
    gitPulseFinialInst.instanceMatrix.needsUpdate = true;
  }

  gitPulsePennantInst.count = nextGitPennants.length;
  gitPulsePennantInst.visible = nextGitPennants.length > 0;
  for (let i = 0; i < nextGitPennants.length; i += 1) {
    statusColorScratch.setHex(nextGitPennants[i]!.colorHex);
    gitPulsePennantInst.setColorAt(i, statusColorScratch);
  }
  if (gitPulsePennantInst.instanceColor) gitPulsePennantInst.instanceColor.needsUpdate = true;
}

export function setDispatchFlags(
  ctx: SceneContext,
  flags: readonly { readonly x: number; readonly z: number; readonly tone: IdentityTone }[],
): void {
  const { statusColorScratch } = ctx.core;
  const { dispatchHaloInst, dispatchPennantInst, dispatchPoleInst } = ctx.live;
  const next: typeof ctx.live.activeDispatchFlags = [];
  const limit = Math.min(flags.length, MAX_DISPATCH_FLAGS);
  for (let i = 0; i < limit; i += 1) {
    const f = flags[i]!;
    next.push({
      x: f.x,
      z: f.z,
      groundY: Math.max(0.1, getTerrainBaseHeight(ctx, f.x, f.z)),
      colorHex: TONE_CRYSTAL_HEX[f.tone],
      phase: f.x * 0.29 + f.z * 0.37,
    });
  }
  ctx.live.activeDispatchFlags = next;
  dispatchPoleInst.count = next.length;
  dispatchPennantInst.count = next.length;
  dispatchHaloInst.count = next.length;
  for (let i = 0; i < next.length; i += 1) {
    statusColorScratch.setHex(next[i]!.colorHex);
    dispatchPennantInst.setColorAt(i, statusColorScratch);
    dispatchHaloInst.setColorAt(i, statusColorScratch);
  }
  if (dispatchPennantInst.instanceColor) dispatchPennantInst.instanceColor.needsUpdate = true;
  if (dispatchHaloInst.instanceColor) dispatchHaloInst.instanceColor.needsUpdate = true;
}

export function setDistrictNotePins(ctx: SceneContext, pins: readonly { readonly x: number; readonly z: number }[]): void {
  const { notePinInst } = ctx.live;
  const next: typeof ctx.live.activeNotePins = [];
  const limit = Math.min(pins.length, MAX_NOTE_PINS);
  for (let i = 0; i < limit; i += 1) {
    const p = pins[i]!;
    next.push({
      x: p.x,
      z: p.z,
      groundY: Math.max(0.1, getTerrainBaseHeight(ctx, p.x, p.z)),
      phase: p.x * 0.31 + p.z * 0.23,
    });
  }
  ctx.live.activeNotePins = next;
  notePinInst.count = next.length;
}

/** 깃발 바람 물결을 갱신한다. */
export function updateBanners(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { bannerClothTimeUniform } = ctx.materials;
  const { outpostEntries } = ctx.dynamicLayers;
  const { bannerInstanced } = ctx.live;
  const { elapsed } = frame;

  // 깃발 바람 물결 (InstancedMesh — 버텍스 천 파동 + 잔잔한 깃대 선회 + 캠프 등퇴장 연동)
  bannerClothTimeUniform.value = elapsed;
  if (ctx.live.animatedBanners.length > 0) {
    for (let i = 0; i < ctx.live.animatedBanners.length; i += 1) {
      const bm = ctx.live.animatedBanners[i]!;
      const op = bm.outpostId ? outpostEntries.get(bm.outpostId) : undefined;
      if (op && op.state !== "steady") {
        const sxz = op.currentScaleXZ;
        const sy = op.currentScaleY;
        const bx = op.anchorX + (bm.x - op.anchorX) * sxz;
        const by = op.anchorY + op.currentOffsetY + (bm.y - op.anchorY) * sy;
        const bz = op.anchorZ + (bm.z - op.anchorZ) * sxz;
        animPos.set(bx, by, bz);
        animEuler.set(0, bm.baseRotY + Math.sin(elapsed * 2.3 + bm.phase) * 0.09, 0);
        animQuat.setFromEuler(animEuler);
        animScale.set(bm.width * sxz, bm.height * sy, 1);
      } else {
        animPos.set(bm.x, bm.y, bm.z);
        animEuler.set(0, bm.baseRotY + Math.sin(elapsed * 2.3 + bm.phase) * 0.09, 0);
        animQuat.setFromEuler(animEuler);
        animScale.set(bm.width, bm.height, 1);
      }
      animMat.compose(animPos, animQuat, animScale);
      bannerInstanced.setMatrixAt(i, animMat);
    }
    bannerInstanced.instanceMatrix.needsUpdate = true;
  }
}

/** 구역 Git 펄스 페넌트를 갱신한다. */
export function updateGitPulsePennants(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { matGitPulsePennant } = ctx.materials;
  const { gitPulsePennantInst } = ctx.live;
  const { elapsed, nightFactor } = frame;

  // F1 구역 Git 펄스 호박빛 페넌트 은은한 미풍 연출 (0-GC)
  if (ctx.live.activeGitPulsePennants.length > 0) {
    matGitPulsePennant.emissiveIntensity = 0.14 + nightFactor * 0.26;
    for (let i = 0; i < ctx.live.activeGitPulsePennants.length; i += 1) {
      const gp = ctx.live.activeGitPulsePennants[i]!;
      animPos.set(gp.x, gp.y, gp.z);
      animEuler.set(
        0,
        gp.baseRotY + Math.sin(elapsed * gp.breezeFreq + gp.phase) * gp.breezeAmp,
        Math.sin(elapsed * (gp.breezeFreq * 0.72) + gp.phase) * 0.04,
      );
      animQuat.setFromEuler(animEuler);
      animScale.set(gp.width, gp.height, 1);
      animMat.compose(animPos, animQuat, animScale);
      gitPulsePennantInst.setMatrixAt(i, animMat);
    }
    gitPulsePennantInst.instanceMatrix.needsUpdate = true;
  }
}

/** Tier 5 성채 등불 피니얼을 갱신한다. */
export function updateCrystals(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { matCrystal } = ctx.materials;
  const { crystalInst, crystalRingInst } = ctx.live;
  const { elapsed, nightFactor } = frame;

  // Tier 5 성채 석조·등불 피니얼 및 기단 칼라 (차분한 동화풍 톤, 야간에만 은은한 등불 온기)
  if (ctx.live.animatedCrystals.length > 0) {
    matCrystal.emissiveIntensity = 0.06 + nightFactor * 0.54;
    for (let i = 0; i < ctx.live.animatedCrystals.length; i += 1) {
      const cr = ctx.live.animatedCrystals[i]!;
      const breath = Math.sin(elapsed * 1.1 + cr.phase) * 0.025;
      animPos.set(cr.x, cr.y - cr.scale * 0.14 + breath, cr.z);
      animEuler.set(0, elapsed * 0.32 + cr.phase, 0);
      animQuat.setFromEuler(animEuler);
      animScale.set(cr.scale * 0.40, cr.scale * 0.58, cr.scale * 0.40);
      animMat.compose(animPos, animQuat, animScale);
      crystalInst.setMatrixAt(i, animMat);

      animPos.set(cr.x, cr.y - cr.scale * 0.42, cr.z);
      animEuler.set(0, -elapsed * 0.18 + cr.phase, 0);
      animQuat.setFromEuler(animEuler);
      animScale.set(cr.scale * 0.46, cr.scale * 0.22, cr.scale * 0.46);
      animMat.compose(animPos, animQuat, animScale);
      crystalRingInst.setMatrixAt(i, animMat);
    }
    crystalInst.instanceMatrix.needsUpdate = true;
    crystalRingInst.instanceMatrix.needsUpdate = true;
  }
}

/** 루틴 미니 풍차와 알림 표식을 갱신한다. */
export function updateRoutineWindmills(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale, animSpinQuat, zAxisVec } = ctx.core;
  const {
    routineAttentionInst, routineGroundAuraInst, routineLanternGlowInst, routineRotorInst, villageRoutineStates,
  } = ctx.live;
  const { dt, elapsed } = frame;

  // 루틴 미니 풍차 날개 회전 + 실행 중 등불 오라 + 확인 필요 알림 표식 (InstancedMesh 저비용)
  if (ctx.live.animatedRoutineWindmills.length > 0) {
    const speedLerp = Math.min(1, dt * 4.2);
    const fadeLerp = Math.min(1, dt * 5.0);
    let glowCount = 0;
    let attentionCount = 0;
    for (let i = 0; i < ctx.live.animatedRoutineWindmills.length; i += 1) {
      const wm = ctx.live.animatedRoutineWindmills[i]!;
      const rState = villageRoutineStates.get(wm.villageId);
      const routineCount = rState?.routineCount ?? 0;
      const routineTotal = rState?.routineTotalCount ?? 0;
      const isRunning = rState?.routineRunning ?? false;
      const needsAttention = rState?.routineNeedsAttention ?? false;

      const targetSpeed = isRunning
        ? 2.85
        : routineCount > 0
          ? 1.05
          : routineTotal > 0
            ? 0.08
            : 0;
      wm.currentSpeed += (targetSpeed - wm.currentSpeed) * speedLerp;
      wm.angle -= wm.currentSpeed * dt;

      animPos.set(wm.x, wm.y, wm.z);
      animEuler.set(0, wm.faceYaw, 0);
      animQuat.setFromEuler(animEuler);
      animSpinQuat.setFromAxisAngle(zAxisVec, wm.angle);
      animQuat.multiply(animSpinQuat);
      animScale.set(1, 1, 1);
      animMat.compose(animPos, animQuat, animScale);
      routineRotorInst.setMatrixAt(i, animMat);

      // 실행 중 은은한 등불 오라 + 지면 링
      const targetGlow = isRunning ? 1 : 0;
      wm.runningGlow += (targetGlow - wm.runningGlow) * fadeLerp;
      if (wm.runningGlow < 0.01 && !isRunning) wm.runningGlow = 0;
      if (wm.runningGlow > 0.01) {
        const breathe = 0.93 + Math.sin(elapsed * 2.1 + wm.phase) * 0.07;
        const gScale = wm.runningGlow * breathe;
        animPos.set(wm.lanternX, wm.lanternY, wm.lanternZ);
        animQuat.identity();
        animScale.set(0.48 * gScale, 0.54 * gScale, 0.48 * gScale);
        animMat.compose(animPos, animQuat, animScale);
        routineLanternGlowInst.setMatrixAt(glowCount, animMat);

        const ringPulse = 1.38 + Math.sin(elapsed * 1.85 + wm.phase) * 0.08;
        animPos.set(wm.baseX, wm.baseY + 0.08, wm.baseZ);
        animScale.set(ringPulse * wm.runningGlow, 0.75 * wm.runningGlow, ringPulse * wm.runningGlow);
        animMat.compose(animPos, animQuat, animScale);
        routineGroundAuraInst.setMatrixAt(glowCount, animMat);
        glowCount += 1;
      }

      // 확인 필요 시 풍차 상단 측면의 작고 단정한 호박빛 알림 표식
      const targetAttn = needsAttention ? 1 : 0;
      wm.attentionFade += (targetAttn - wm.attentionFade) * fadeLerp;
      if (wm.attentionFade < 0.01 && !needsAttention) wm.attentionFade = 0;
      if (wm.attentionFade > 0.01) {
        const bob = Math.sin(elapsed * 2.2 + wm.phase) * 0.08;
        const mScale = wm.attentionFade * (0.94 + Math.sin(elapsed * 2.6 + wm.phase) * 0.06);
        animPos.set(wm.markerX, wm.markerY + bob, wm.markerZ);
        animEuler.set(0, elapsed * 0.9 + wm.phase, 0);
        animQuat.setFromEuler(animEuler);
        animScale.set(0.21 * mScale, 0.28 * mScale, 0.21 * mScale);
        animMat.compose(animPos, animQuat, animScale);
        routineAttentionInst.setMatrixAt(attentionCount, animMat);
        attentionCount += 1;
      }
    }
    routineRotorInst.instanceMatrix.needsUpdate = true;
    routineLanternGlowInst.count = glowCount;
    routineGroundAuraInst.count = glowCount;
    if (glowCount > 0) {
      routineLanternGlowInst.instanceMatrix.needsUpdate = true;
      routineGroundAuraInst.instanceMatrix.needsUpdate = true;
    }
    routineAttentionInst.count = attentionCount;
    if (attentionCount > 0) {
      routineAttentionInst.instanceMatrix.needsUpdate = true;
    }
  }
}

/** 작업·질문·경보 비콘과 지면 링을 갱신한다. */
export function updateStatusBeacons(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { statusBeaconInst, statusRingInst } = ctx.live;
  const { elapsed, getActorPosition } = frame;

  // 실시간 작업·질문·경보 상태 비콘 & 지면 펄스 링 (InstancedMesh 2 draw calls)
  if (ctx.live.animatedStatusBeacons.length > 0) {
    for (let i = 0; i < ctx.live.animatedStatusBeacons.length; i += 1) {
      const bc = ctx.live.animatedStatusBeacons[i]!;
      let hiddenByAbsence = false;
      if (bc.commodoreId && bc.villageRadius !== undefined && getActorPosition) {
        const live = getActorPosition(`commodore:${bc.commodoreId}`);
        if (live) {
          const courtyardMax = Math.max(3.5, bc.villageRadius - 2.2);
          if (Math.hypot(live.x - bc.x, live.z - bc.z) > courtyardMax) {
            hiddenByAbsence = true;
          }
        }
      }
      if (hiddenByAbsence) {
        animPos.set(bc.x, bc.groundY - 50, bc.z);
        animQuat.identity();
        animScale.set(0, 0, 0);
        animMat.compose(animPos, animQuat, animScale);
        statusBeaconInst.setMatrixAt(i, animMat);
        statusRingInst.setMatrixAt(i, animMat);
        continue;
      }
      const wave = Math.sin(elapsed * bc.pulseSpeed + bc.phase);
      const bob = wave * 0.06;
      const bScale = 0.18 + (wave * 0.5 + 0.5) * 0.06;
      animPos.set(bc.x, bc.y + bob, bc.z);
      animEuler.set(0, elapsed * 0.85 + bc.phase, 0);
      animQuat.setFromEuler(animEuler);
      animScale.set(bScale, bScale * 1.28, bScale);
      animMat.compose(animPos, animQuat, animScale);
      statusBeaconInst.setMatrixAt(i, animMat);

      const ringWave = ((elapsed * 0.45 + bc.phase * 0.3) % 1);
      const rScale = bc.ringRadius * (0.78 + ringWave * 0.34);
      animPos.set(bc.x, bc.groundY + 0.09, bc.z);
      animQuat.identity();
      animScale.set(rScale, 0.18, rScale);
      animMat.compose(animPos, animQuat, animScale);
      statusRingInst.setMatrixAt(i, animMat);
    }
    statusBeaconInst.instanceMatrix.needsUpdate = true;
    statusRingInst.instanceMatrix.needsUpdate = true;
  }
}

/** 홀로그램 작전 깃발을 갱신한다. */
export function updateDispatchFlags(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { dispatchHaloInst, dispatchPennantInst, dispatchPoleInst, matDispatchPennant } = ctx.live;
  const { elapsed, nightFactor } = frame;

  // 홀로그램 RTS 작전 깃발 부유 · 펄럭임 · 파동 링 애니메이션 (InstancedMesh 3 draw calls)
  if (ctx.live.activeDispatchFlags.length > 0) {
    matDispatchPennant.emissiveIntensity = 0.72 + nightFactor * 1.15;
    for (let i = 0; i < ctx.live.activeDispatchFlags.length; i += 1) {
      const fl = ctx.live.activeDispatchFlags[i]!;
      const bob = Math.sin(elapsed * 2.8 + fl.phase) * 0.16;
      const baseY = fl.groundY + 3.85 + bob;
      animPos.set(fl.x, baseY, fl.z);
      animQuat.identity();
      animScale.set(1, 1, 1);
      animMat.compose(animPos, animQuat, animScale);
      dispatchPoleInst.setMatrixAt(i, animMat);

      animPos.set(fl.x, baseY + 2.26, fl.z);
      animEuler.set(0, elapsed * 0.55 + Math.sin(elapsed * 4.4 + fl.phase) * 0.28, 0);
      animQuat.setFromEuler(animEuler);
      animScale.set(1, 1, 1);
      animMat.compose(animPos, animQuat, animScale);
      dispatchPennantInst.setMatrixAt(i, animMat);

      const haloWave = (elapsed * 0.75 + fl.phase * 0.2) % 1;
      const haloScale = 1.15 + haloWave * 1.05;
      animPos.set(fl.x, fl.groundY + 0.14, fl.z);
      animQuat.identity();
      animScale.set(haloScale, 0.35, haloScale);
      animMat.compose(animPos, animQuat, animScale);
      dispatchHaloInst.setMatrixAt(i, animMat);
    }
    dispatchPoleInst.instanceMatrix.needsUpdate = true;
    dispatchPennantInst.instanceMatrix.needsUpdate = true;
    dispatchHaloInst.instanceMatrix.needsUpdate = true;
  }
}

/** 제독 메모 핀을 갱신한다. */
export function updateNotePins(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale } = ctx.core;
  const { matNotePin, notePinInst } = ctx.live;
  const { elapsed, nightFactor } = frame;

  // 제독 메모 핀 부유 · 회전 애니메이션 (InstancedMesh 1 draw call)
  if (ctx.live.activeNotePins.length > 0) {
    matNotePin.emissiveIntensity = 0.85 + nightFactor * 1.15;
    for (let i = 0; i < ctx.live.activeNotePins.length; i += 1) {
      const pin = ctx.live.activeNotePins[i]!;
      const bob = Math.sin(elapsed * 2.4 + pin.phase) * 0.14;
      animPos.set(pin.x + 0.65, pin.groundY + 3.45 + bob, pin.z + 0.55);
      animEuler.set(0.14 * Math.sin(elapsed * 1.6 + pin.phase), elapsed * 1.4 + pin.phase, 0.08);
      animQuat.setFromEuler(animEuler);
      animScale.set(1, 1, 1);
      animMat.compose(animPos, animQuat, animScale);
      notePinInst.setMatrixAt(i, animMat);
    }
    notePinInst.instanceMatrix.needsUpdate = true;
  }
}

/** 구역 표지석의 반딧불 오라를 갱신한다. */
export function updateHoloTables(ctx: SceneContext, frame: SceneFrame): void {
  const { animEuler, animMat, animPos, animQuat, animScale, statusColorScratch } = ctx.core;
  const { holoRingInst, matHoloRing } = ctx.live;
  const { elapsed, nightFactor } = frame;

  // 구역 석조 표지석(정적 행렬은 syncLiveVillageStates에서 1회 베이크) & 활성/호버/선택 시에만 피어오르는 은은한 별빛 반딧불 오라
  if (ctx.live.activeHoloTables.length > 0) {
    const hoveredId = ctx.highlight.lastHoveredDistrict?.id;
    const selectedId = ctx.highlight.lastSelectedDistrict?.id;
    const auraColorsDirty =
      ctx.live.holoTablesVersion !== ctx.live.lastHoloAuraColorVersion
      || hoveredId !== ctx.live.lastHoloAuraHoveredId
      || selectedId !== ctx.live.lastHoloAuraSelectedId;
    let activeAuraCount = 0;
    for (let i = 0; i < ctx.live.activeHoloTables.length; i += 1) {
      const ht = ctx.live.activeHoloTables[i]!;
      const showAura = ht.isWorking
        || (ht.districtId !== undefined && (ht.districtId === hoveredId || ht.districtId === selectedId));
      if (showAura) {
        const bob = Math.sin(elapsed * 1.7 + ht.phase) * 0.025;
        animPos.set(ht.x, ht.y + 0.56 + bob, ht.z);
        animEuler.set(0, elapsed * 0.35 + ht.phase, 0);
        animQuat.setFromEuler(animEuler);
        animScale.set(1, 1, 1);
        animMat.compose(animPos, animQuat, animScale);
        holoRingInst.setMatrixAt(activeAuraCount, animMat);
        if (auraColorsDirty) {
          statusColorScratch.setHex(ht.colorHex);
          holoRingInst.setColorAt(activeAuraCount, statusColorScratch);
        }
        activeAuraCount += 1;
      }
    }
    holoRingInst.count = activeAuraCount;
    holoRingInst.visible = activeAuraCount > 0;
    if (activeAuraCount > 0) {
      matHoloRing.uniforms["uTime"]!.value = elapsed;
      matHoloRing.uniforms["uNight"]!.value = nightFactor;
      holoRingInst.instanceMatrix.needsUpdate = true;
      if (auraColorsDirty && holoRingInst.instanceColor) {
        holoRingInst.instanceColor.needsUpdate = true;
      }
    }
    if (auraColorsDirty) {
      ctx.live.lastHoloAuraColorVersion = ctx.live.holoTablesVersion;
      ctx.live.lastHoloAuraHoveredId = hoveredId;
      ctx.live.lastHoloAuraSelectedId = selectedId;
    }
  }
}

/** 활성 작업 구역 지붕 굴뚝 연기를 갱신한다. */
export function updateActiveChimneySmoke(ctx: SceneContext, frame: SceneFrame): void {
  const { animMat, animPos, animQuat, animScale, animSpinQuat, zAxisVec } = ctx.core;
  const { activeSmokeInst } = ctx.live;
  const { cameraQuat, elapsed } = frame;

  // 활성 작업 구역 지붕 굴뚝 연기 입자 (부드러운 몽글 빌보드, 단일 InstancedMesh 1 draw call, 비활성 시 0)
  const isEcoQuality = (frame.isEcoQuality = ctx.core.currentGraphicsQuality === "eco");
  if (ctx.live.activeChimneySmokes.length > 0) {
    const puffsPerRoof = isEcoQuality ? 1 : SMOKE_PUFFS_PER_ROOF;
    let smokeIdx = 0;
    for (let i = 0; i < ctx.live.activeChimneySmokes.length; i += 1) {
      const cs = ctx.live.activeChimneySmokes[i]!;
      for (let p = 0; p < puffsPerRoof; p += 1) {
        const life = ((elapsed * 0.28 + cs.phase * 0.37 + p / puffsPerRoof) % 1 + 1) % 1;
        const driftX = life * 0.68 + Math.sin(elapsed * 1.45 + cs.phase + p * 1.7) * 0.12;
        const driftZ = -life * 0.28 + Math.cos(elapsed * 1.15 + cs.phase + p) * 0.10;
        const sy = cs.y + life * 2.45;
        const fadeIn = life < 0.14 ? life / 0.14 : 1;
        const fadeOut = life > 0.70 ? (1 - life) / 0.30 : 1;
        const sc = (0.52 + life * 1.45) * Math.max(0.01, fadeIn * fadeOut);
        animPos.set(cs.x + driftX, sy, cs.z + driftZ);
        animSpinQuat.setFromAxisAngle(zAxisVec, cs.phase * 4.0 + p * 1.9 + elapsed * 0.42);
        if (cameraQuat) {
          animQuat.copy(cameraQuat).multiply(animSpinQuat);
        } else {
          animQuat.copy(animSpinQuat);
        }
        animScale.setScalar(Math.max(0.01, sc));
        animMat.compose(animPos, animQuat, animScale);
        activeSmokeInst.setMatrixAt(smokeIdx, animMat);
        smokeIdx += 1;
      }
    }
    activeSmokeInst.count = smokeIdx;
    activeSmokeInst.visible = smokeIdx > 0;
    activeSmokeInst.instanceMatrix.needsUpdate = true;
  }
}
