import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  EqualDepth,
  Euler,
  GLSL3,
  Group,
  InstancedMesh,
  type Intersection,
  LessEqualDepth,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NormalBlending,
  Object3D,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  type Raycaster,
  RingGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
  Vector4,
} from "three";

import { hasActiveGitPulse } from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import {
  WORLD_NOTICE_BOARD_POS,
  WORLD_ROUNDTABLE_POS,
  computeVillageWindmillPos,
  type WorldDistrictSpec,
  computeVillageTrophyStatueCandidates,
  isVillageTrophyStatueSpotClear,
  type WorldGraphicsQuality,
  type WorldVillageBiome,
  type WorldVillageSpec,
  type WorldWeatherMode,
  type WorldZoneSpec,
} from "../../shared/world-types.js";
import {
  BROOK_BRIDGES,
  BROOK_SPAN_HALF_X,
  brookProfile,
  brookProfileInto,
  brookSlope,
  distanceToBrookEdge,
  type BrookBridgeSpec,
  type MutableBrookSample,
} from "./brook-geometry.js";
import {
  compassInlay, directionBoard, foldedPaper, fountainMasonry, gateDrape, mailboxSignal,
  roundtableJoinery, signHardware, signPost, turnedProfile,
} from "./facility-geometry.js";
import { PLAZA_LAYOUT } from "./plaza-layout.js";
import type { WindowGroundGlowAnchor } from "./sky-and-lighting.js";
import {
  applyPainterlyClothShader,
  buildStarShellGeometry,
  createFlagClothGeometry,
  paintAquaticGeometry,
  paintIceHole,
  paintWaterRipple,
  sculptAquaticFauna,
} from "./world-prop-geometry.js";
import { createProceduralLanternArch, type ProceduralLanternArchHandle } from "./lantern-arch-prop.js";
import { createTrophyMonumentOrnament, type TrophyMonumentOrnamentHandle } from "./trophy-monument-ornament.js";
import {
  createInstancedBucketBuilder,
  disposeObjectTree,
  getUnitGeometries,
  markSharedGeometry,
  markSharedMaterial,
  type InstancedBucketBuilder,
} from "./instanced-buckets.js";
import {
  BROOK_FRAGMENT,
  BROOK_MAX_WARM_LIGHTS,
  BROOK_VERTEX,
  CAMPFIRE_COAL_FRAGMENT,
  CAMPFIRE_COAL_VERTEX,
  CAMPFIRE_FLAME_FRAGMENT,
  CAMPFIRE_FLAME_VERTEX,
  FOUNTAIN_WATER_FRAGMENT,
  FOUNTAIN_WATER_VERTEX,
  GLSL3_TONEMAP_AND_COLORSPACE,
  HIGHLIGHT_VERTEX,
  HOLO_TABLE_RING_VERTEX,
  ROAD_RIBBON_DEPTH_FRAGMENT,
  ROAD_RIBBON_FRAGMENT,
  ROAD_RIBBON_VERTEX,
  SIGHT_FADE_FRAGMENT_DECL_GLSL,
  SIGHT_FADE_FRAGMENT_DITHER_GLSL,
  SIGHT_FADE_VERTEX_DECL_GLSL,
  createSightFadeUniforms,
  makeSightFadeVertexComputeGlsl,
} from "./meadow-shaders.js";
import {
  createGateBannerTexture,
  createGatePlaqueTexture,
  createMeadowTexturePack,
  createVillageSignTexture,
} from "./meadow-textures.js";
import {
  createWorldAssetRegistry,
  type InstancedSlotTransform,
  type WorldModelInstance,
  type WorldModelSlot,
} from "./world-asset-registry.js";
import { createWorldNavGrid, type WorldNavGrid } from "./world-nav-grid.js";
import {
  WORLD_BROOK_PLANE_SEGMENTS_X,
  WORLD_BROOK_PLANE_WIDTH,
  WORLD_CLOUD_DRIFT_HALF,
  WORLD_CLOUD_INNER_LIFT_END_RADIUS,
  WORLD_CLOUD_INNER_LIFT_START_RADIUS,
  WORLD_FLOWER_CHUNK_GRID,
  WORLD_FOOTHILL_CRAG_COUNT,
  WORLD_FOOTHILL_CRAG_MIN_RADIUS,
  WORLD_FOOTHILL_GROVE_COUNT,
  WORLD_FOOTHILL_GROVE_MIN_RADIUS,
  WORLD_GRASS_CHUNK_GRID,
  WORLD_HORIZON_ATMO_END_RADIUS,
  WORLD_HORIZON_ATMO_START_RADIUS,
  WORLD_HORIZON_BACK_COUNT,
  WORLD_HORIZON_BACK_MAX_RADIUS,
  WORLD_HORIZON_BACK_MIN_RADIUS,
  WORLD_HORIZON_FRONT_COUNT,
  WORLD_HORIZON_FRONT_MAX_RADIUS,
  WORLD_HORIZON_FRONT_MIN_RADIUS,
  WORLD_MAX_FIREFLIES,
  WORLD_MAX_FLOWERS,
  WORLD_MAX_FLOWERS_PER_CHUNK,
  WORLD_MAX_GRASS,
  WORLD_MAX_GRASS_PER_CHUNK,
  WORLD_MID_GROVE_MIN_RADIUS,
  WORLD_MID_GROVE_SPAN,
  WORLD_OUTER_GAZEBO_POS,
  WORLD_OUTER_LIGHTHOUSE_POS,
  WORLD_PLAY_RADIUS,
  WORLD_RIM_ATMO_END_RADIUS,
  WORLD_RIM_ATMO_START_RADIUS,
  WORLD_RIM_COLOR_END_RADIUS,
  WORLD_RIM_MIST_END_RADIUS,
  WORLD_RIM_MIST_START_RADIUS,
  WORLD_RIM_RIDGE_SHADE_END_RADIUS,
  WORLD_RIM_RISE_END_RADIUS,
  WORLD_RIM_SHOULDER_END_RADIUS,
  WORLD_RIM_SHOULDER_PEAK_RADIUS,
  WORLD_RIM_VALLEY_MIST_END_RADIUS,
  WORLD_SPATIAL_GRID_HALF_EXTENT,
  WORLD_TERRAIN_CORRIDOR_HALF_X,
  WORLD_TERRAIN_SIZE,
  worldGlslFloat,
} from "./world-scale.js";
import { WORLD_REGIONS } from "./regions/index.js";
import type { ActiveRegion } from "./regions/region-field.js";
import { createRegionField } from "./regions/region-field.js";
import type { RegionStageContext } from "./regions/region-contract.js";
import { createRegionStages } from "./regions/region-stages.js";

/**
 * 넓게 펼쳐진 초원 마을(Meadow Village) + 심시티 스타일 사령관별 마을(Village) & Theater 구역(District) 3D 씬.
 *
 * - 지형 760×760m, 이동 반경 176m, 산맥 시작 r > 176m (크기 상수는 `world-scale.ts`).
 * - 정적 자연물(나무·덤불·울타리·다리·가로등·벤치·접지 AO)과 마을/구역 건축물(Tier 0~5)을
 *   `instanced-buckets.ts`로 배칭해 수십~수백 구역에서도 draw call을 낮게 유지하고 GPU 누수를 0으로 억제한다.
 * - 심시티 구역 호버/선택용 공유 셰이더 하이라이트 링 2개만 상주시켜 `setDistrictHighlight`로 즉시 이동한다.
 */

/** 중앙 길드 광장 좌측 앞마당 「함대 소집 종 (Parade Bell)」 좌표 및 피킹 반경 (넓힌 광장·우물·이정표 비충돌). */
export const PARADE_BELL_POS = {
  x: -8.4,
  z: 3.2,
  radius: 1.85,
} as const;

/** 중앙 길드 광장 좌측 현관 앞 「함대 우체통 (Fleet Mailbox)」 좌표 및 피킹 반경 (스폰 정면 시야 개방, 회관·우물 여유 통로). */
export const MAILBOX_POS = {
  x: -3.4,
  z: -5.4,
  radius: 1.65,
} as const;

/** 중앙 광장 동남쪽 정원 「별빛 연못 (Starlight Pond)」 좌표 및 상호작용 반경 (모닥불 벤치·화단·도로·시냇물 비충돌). */
export const STARLIGHT_POND_POS = {
  x: 12.2,
  z: 3.2,
  radius: 2.5,
} as const;

export interface VillageBiomeParticleTarget {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly biome: WorldVillageBiome | "snow";
  readonly label?: string | undefined;
}

export type EffectiveVillageTheme = WorldVillageBiome | "snow";

const SNOW_THEME_RE = /설원|눈꽃|겨울|빙하|극지|설산|snow|winter|frost|glacier|ice|arctic/iu;
const AUTUMN_THEME_RE = /가을|단풍|낙엽|황혼|autumn|fall|maple|harvest/iu;
const SAKURA_THEME_RE = /벚꽃|사쿠라|봄꽃|화원|sakura|blossom|cherry/iu;
const CITADEL_THEME_RE = /성채|요새|시타델|citadel|fortress|castle|bastion/iu;

/**
 * 사용자 수동 바이옴 지정(`sakura`/`autumn`/`citadel`)이 없을 때(`meadow`),
 * 마을·사령관 이름 키워드와 조화되는 기본 테마 팔레트를 도출한다(수동 전환 100% 호환).
 */
export function resolveEffectiveVillageTheme(
  village: Pick<WorldVillageSpec, "biome" | "label">,
): EffectiveVillageTheme {
  if (village.biome !== "meadow") return village.biome;
  const label = village.label;
  if (SNOW_THEME_RE.test(label)) return "snow";
  if (AUTUMN_THEME_RE.test(label)) return "autumn";
  if (SAKURA_THEME_RE.test(label)) return "sakura";
  if (CITADEL_THEME_RE.test(label)) return "citadel";
  return "meadow";
}

const TONE_ROOF_HEX: Readonly<Record<IdentityTone, number>> = {
  crimson: 0xd94854,
  amber: 0xe58e1a,
  moss: 0x4ba85c,
  teal: 0x249e97,
  cerulean: 0x368be0,
  indigo: 0x5c62d6,
  plum: 0xb850c4,
  rose: 0xdc5888,
};

interface RoofTonePreset {
  readonly dl: number;
  readonly satScale: number;
  readonly undertoneHex: number;
  readonly undertoneMix: number;
}

/** 고티어(Tier 4~5) 마을 지붕의 건물별 은은한 명도·채도·온기(슬레이트/테라코타) 변주 프리셋 */
const HIGH_TIER_ROOF_PRESETS: readonly RoofTonePreset[] = [
  { dl: 0.0, satScale: 0.94, undertoneHex: 0x6b7280, undertoneMix: 0.04 },
  { dl: 0.068, satScale: 0.87, undertoneHex: 0xd08c68, undertoneMix: 0.14 },
  { dl: -0.068, satScale: 0.84, undertoneHex: 0x556073, undertoneMix: 0.16 },
  { dl: -0.03, satScale: 0.9, undertoneHex: 0xb56648, undertoneMix: 0.15 },
  { dl: 0.046, satScale: 0.84, undertoneHex: 0x8f97a6, undertoneMix: 0.12 },
];

/** 정문 기둥과 진입로 끝점이 같은 문턱을 사용한다. */
function villageGateRadius(v: WorldVillageSpec): number {
  return v.radius - 0.25;
}

function isStonePavedVillage(v: WorldVillageSpec): boolean {
  return v.overallTier >= 3 || resolveEffectiveVillageTheme(v) === "citadel";
}

/**
 * 사령관 정체성 색상은 분명히 유지하면서 고티어(Tier 4~5) 마을 지붕에
 * 건물별 결정적 ±6~8% 명도·채도 완화와 은은한 슬레이트/테라코타 언더톤을 부여한다.
 */
function resolveDistrictRoofTintHex(
  baseHex: number,
  districtIndex: number,
  d: WorldDistrictSpec,
  villageOverallTier: number,
): number {
  if (d.tier < 1 || (villageOverallTier < 4 && d.tier < 4)) {
    return baseHex;
  }
  const r = ((baseHex >> 16) & 0xff) / 255;
  const g = ((baseHex >> 8) & 0xff) / 255;
  const b = (baseHex & 0xff) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) * 0.5;
  if (max !== min) {
    const delta = max - min;
    s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    if (max === r) h = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / delta + 2) / 6;
    else h = ((r - g) / delta + 4) / 6;
  }

  let idHash = 0;
  for (let i = 0; i < d.theaterId.length; i += 1) {
    idHash = ((idHash * 31) + d.theaterId.charCodeAt(i)) | 0;
  }
  const preset = HIGH_TIER_ROOF_PRESETS[Math.abs(districtIndex) % HIGH_TIER_ROOF_PRESETS.length]!;
  const microL = (((Math.abs(idHash) % 9) / 8) - 0.5) * 0.02;
  const nextS = Math.max(0, Math.min(1, s * preset.satScale));
  const nextL = Math.max(0.18, Math.min(0.84, l + preset.dl + microL));

  let r1 = nextL;
  let g1 = nextL;
  let b1 = nextL;
  if (nextS > 0) {
    const q = nextL < 0.5 ? nextL * (1 + nextS) : nextL + nextS - nextL * nextS;
    const p = 2 * nextL - q;
    const hueToRgb = (tRaw: number): number => {
      let t = tRaw;
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    r1 = hueToRgb(h + 1 / 3);
    g1 = hueToRgb(h);
    b1 = hueToRgb(h - 1 / 3);
  }

  const ur = ((preset.undertoneHex >> 16) & 0xff) / 255;
  const ug = ((preset.undertoneHex >> 8) & 0xff) / 255;
  const ub = (preset.undertoneHex & 0xff) / 255;
  const mix = preset.undertoneMix;
  const rr = Math.max(0, Math.min(255, Math.round((r1 * (1 - mix) + ur * mix) * 255)));
  const rg = Math.max(0, Math.min(255, Math.round((g1 * (1 - mix) + ug * mix) * 255)));
  const rb = Math.max(0, Math.min(255, Math.round((b1 * (1 - mix) + ub * mix) * 255)));
  return (rr << 16) | (rg << 8) | rb;
}

const TONE_CRYSTAL_HEX: Readonly<Record<IdentityTone, number>> = {
  crimson: 0xfb7185,
  amber: 0xfbbf24,
  moss: 0x4ade80,
  teal: 0x2dd4bf,
  cerulean: 0x38bdf8,
  indigo: 0x818cf8,
  plum: 0xe879f9,
  rose: 0xf472b6,
};

export interface CircleCollider {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

export type MeadowSurfaceType = "grass" | "stone" | "wood" | "water";

export type MeadowFootstepSurface = "wood" | "stone" | "grass";

export interface CameraOccluder {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly height: number;
  /** 차폐 하단 시작 높이(m, 예: 수목 수관·성문 상인방). 미지정 시 0. */
  readonly minY?: number | undefined;
  /** 생성 시 1회 선계산된 지면 기준 높이(m). 매 프레임 getGroundHeight 재호출을 생략한다. */
  readonly baseY?: number | undefined;
  readonly kind?: "gate" | "wall" | "tree" | "building" | "prop" | "foliage" | undefined;
}

export interface FishingSpotAnchor {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

export type LiveWorkshopFxKind = "smoke" | "spark" | "pulse" | "alert" | "ask";

export interface LiveWorkshopEmitter {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly kind: LiveWorkshopFxKind;
}

export interface StreetlampPoleAnchor {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

export interface MeadowSceneHandle {
  readonly group: Group;
  readonly streetlampAnchors: readonly Vector3[];
  readonly streetlampPoles: readonly StreetlampPoleAnchor[];
  readonly lampGroundAnchors: readonly Vector3[];
  readonly campfireGroundAnchors: readonly Vector3[];
  readonly windowGroundAnchors: readonly WindowGroundGlowAnchor[];
  syncZones(zones: readonly WorldZoneSpec[], villages?: readonly WorldVillageSpec[]): boolean;
  setDistrictHighlight(hovered: WorldDistrictSpec | null, selected: WorldDistrictSpec | null): void;
  /** `theaterId`(또는 `districtId`) 기준으로 구역 호버 하이라이트 링·은은한 발광을 부드럽게 켜고 끈다. */
  setHoveredDistrict(theaterIdOrDistrictId: string | null): void;
  /** Tier 0~5 전 구역 건물 3D 레이캐스트용 히트 그룹(각 메시 `userData`에 `districtId`/`theaterId`/`district` 포함). */
  getDistrictHitGroup(): Group;
  /** Tier 0~5 전 구역 히트 타깃 목록(`Raycaster.intersectObjects` 직접 전달용). */
  getDistrictHitTargets(): readonly Object3D[];
  /** 사전 할당 버퍼로 0-GC 3D 구역 건물 레이캐스트를 수행한다. */
  raycastDistrict(raycaster: Raycaster): WorldDistrictSpec | null;
  /** 중앙 광장 3D 퀘스트 게시판의 긴급 알림 비콘(질문·승인·검토 > 0) 표시를 씬 리빌드 없이 전환한다. */
  setQuestBoardAlert(urgentCount: number): void;
  /** 우클릭/인스펙터로 꽂힌 RTS 홀로그램 작전 깃발을 씬 리빌드 없이 동기화한다. */
  setDispatchFlags(flags: readonly { readonly x: number; readonly z: number; readonly tone: IdentityTone }[]): void;
  /** 날씨 모드를 시냇물 빗방울 파문과 나비 생태계 가시성에 반영한다. */
  setWeather(mode: WorldWeatherMode, immediate?: boolean): void;
  /** 그래픽 품질(`auto` / `high` / `eco`)에 맞춰 연기·바이옴 입자·생태계 부하를 조절한다. */
  setGraphicsQuality(quality: WorldGraphicsQuality): void;
  /** 현재 프레임에 활성화된 굴뚝 연기 인스턴스 수를 반환한다(성능 진단용). */
  getActiveSmokeCount(): number;
  /** 제독 메모가 저장된 Theater 구역 상단에 황금 메모 핀을 씬 리빌드 없이 동기화한다. */
  setDistrictNotePins(pins: readonly { readonly x: number; readonly z: number }[]): void;
  /** 좌표가 동/서 아치 목교 데크 위인지 판별한다 (발소리 SFX 구분용). */
  isOnBridge(x: number, z: number): boolean;
  /** 좌표의 지면 재질을 판별한다 (돌길·광장=`stone`, 목교=`wood`, 시냇물=`water`, 초원=`grass`). */
  getSurfaceType(x: number, z: number): MeadowSurfaceType;
  /** 발소리 SFX용 지면 재질을 판별한다 (4개 목교=`"wood"`, 중앙 광장 석판·돌길·마을 석조 광장=`"stone"`, 초원=`"grass"`). */
  getSurfaceMaterial(x: number, z: number): MeadowFootstepSurface;
  /** 카메라 스프링-암 가림 방지용 경량 수직 실린더 목록(가로등·나무 수관·건물·성문·담장)을 반환한다. */
  getCameraOccluders(): readonly CameraOccluder[];
  /** 2D 공간 격자로 XZ AABB와 겹치는 카메라 차폐 실린더만 0-GC로 조회한다. */
  queryCameraOccludersInBox(minX: number, minZ: number, maxX: number, maxZ: number, out: CameraOccluder[]): number;
  /** `Raycaster` 기반 3인칭 카메라 차폐 회피(`setCameraOccluders`)에 등록할 경량 차폐 오브젝트 목록(0 렌더 비용). */
  getCameraOccluderObjects(): readonly Object3D[];
  /** 시냇가 상시 3D 낚시 포인트 표식 좌표 목록을 반환한다. */
  getFishingSpotAnchors(): readonly FishingSpotAnchor[];
  /** 실시간 작업/경보/질문 상태인 마을·구역의 3D 공방 FX 에미터 좌표를 반환한다. */
  getLiveWorkshopEmitters(): readonly LiveWorkshopEmitter[];
  /** 좌표에서 가장 가까운 시냇물 강변까지의 거리(m, 공간 음향용)를 반환한다. */
  getNearestBrookDist(x: number, z: number): number;
  /** 좌표에서 가장 가까운 숲 군락까지의 거리(m, 공간 음향용)를 반환한다. */
  getNearestForestDist(x: number, z: number): number;
  /** 초기 1차 가시 셰이더 부트 완료를 에셋 레지스트리에 알려 대기 중인 GLB 컴파일·마운트를 개시한다. */
  notifyBootReady(): void;
  /** 첫 장면 열기 전 중앙·근접 건물 및 광장 핵심 오브젝트 마운트가 완료될 때까지 대기한다. */
  waitForInitialBuildings(
    onProgress?: ((done: number, total: number) => void) | undefined,
    timeoutMs?: number | undefined,
  ): Promise<void>;
  /** 중앙 광장 함대 소집 종(Parade Bell)을 약 2.2초간 경쾌하게 흔든다. */
  ringParadeBell(): void;
  /** 중앙 광장 3D 함대 우체통의 미확인 편지 깃발·황금 스파클 알림을 전환한다. */
  setMailboxUnread(hasUnread: boolean): void;
  /** 광장 3D 별빛 연못에 방생된 어종 ID 목록(최대 8종)을 동기화한다. */
  syncPondFish(speciesIds: readonly string[]): void;
  /** 마을별 바이옴(벚꽃/단풍/설원·성채/초원) 국지 낙화·낙엽·눈송이·민들레 파티클을 동기화한다. */
  syncVillageBiomeParticles(villages: readonly VillageBiomeParticleTarget[]): void;
  getGroundHeight(x: number, z: number): number;
  /** 마을 3D 전과 기념비(`trophy-statue.glb`)의 실제 배치 월드 좌표를 반환한다. */
  getVillageTrophyStatuePos(villageId: string): { readonly x: number; readonly y: number; readonly z: number } | null;
  isWalkable(x: number, z: number, actorRadius?: number): boolean;
  /** 씬 콜라이더·시냇물·목교에서 자동 베이크된 0-GC 2D 네비게이션 그리드(A* 길찾기용). */
  getNavGrid(): WorldNavGrid;
  resolveMovement(curX: number, curZ: number, nextX: number, nextZ: number, actorRadius?: number): { x: number; z: number };
  update(
    dt: number,
    elapsed: number,
    nightFactor: number,
    sunDir: Vector3,
    cameraQuat?: Quaternion,
    getActorPosition?: (actorId: string) => { readonly x: number; readonly z: number } | null,
    cameraPos?: Vector3,
    flightAlt?: number,
  ): void;
  /** 외형 커스터마이저 클로즈업 시 카메라–대상 전경 풀잎·들꽃 가림을 부드럽게 걷어낸다(0-GC). */
  setCustomizerFoliageClearance(active: boolean, subjectX: number, subjectZ: number, camX: number, camZ: number): void;
  /** 저각도 시점에서 제독·대화 상대를 가리는 근거리 수풀만 인스턴스 단위로 부드럽게 옅게 한다(0-GC). */
  setFoliageSightFade(cam: Vector4, targetA: Vector4, targetB: Vector4): void;
  /** 배치된 커스텀 `.glb` 슬롯별 대표 월드 좌표(최대 8개/슬롯, 실측 탐험·장면 캡처 확인용). */
  getPlacedModelSamples(): Readonly<Record<string, readonly { readonly x: number; readonly z: number }[]>>;
  /** 활성 Git 펄스(미커밋 변경·파생 워크트리) 호박빛 3D 페넌트 요약(실측 검증용). */
  getGitPulseFlagSummary(): { readonly activeDistricts: number; readonly pennantCount: number };
  dispose(): void;
}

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

interface AnimatedBanner {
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

interface AnimatedFlame {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly phase: number;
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

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// 멀리서 풀잎이 작아져도 군락의 밝은 면과 그늘이 같은 자리에 남도록 지면과 포기가 공유한다.
function meadowSunPatch(x: number, z: number): number {
  const drift = Math.cos(z * 0.10) * 1.6;
  const sweep = Math.sin(x * 0.12 + drift);
  const fringe = Math.sin(x * 0.36 - z * 0.17 + drift * 2.4);
  return smoothstep(-0.85, 0.92, sweep * 0.72 + fringe * 0.38);
}

function roadRibbonHalfWidth(width: number): number {
  return Math.max(1.52, width * 1.16);
}

function isInBrookChannel(x: number, z: number, margin = 0): boolean {
  if (Math.abs(x) >= BROOK_SPAN_HALF_X + 1.5) return false;
  const bp = brookProfile(x);
  return Math.abs(z - bp.centerZ) < bp.halfWidth + margin;
}

export function createMeadowScene(
  scene: Scene,
  options?: {
    readonly onAssetMounted?: (object: Object3D) => void;
    readonly compileObject?: (object: Object3D) => Promise<void>;
    readonly isBootReady?: () => boolean;
    readonly isReducedMotion?: () => boolean;
  },
): MeadowSceneHandle {
  const root = new Group();
  const dynamicWorldGroup = new Group();
  root.add(dynamicWorldGroup);
  const dynamicOutpostGroup = new Group();
  dynamicOutpostGroup.name = "meadow-dynamic-outposts";
  root.add(dynamicOutpostGroup);
  const dynamicTrophyGroup = new Group();
  dynamicTrophyGroup.name = "meadow-dynamic-trophies";
  root.add(dynamicTrophyGroup);

  const regionField = createRegionField(WORLD_REGIONS, WORLD_PLAY_RADIUS);

  const textures = createMeadowTexturePack();
  const sightFadeUniforms = createSightFadeUniforms();
  const assetRegistry = createWorldAssetRegistry(options);
  assetRegistry.prewarmSlots(["trophy-statue", "streetlamp"]);
  const customBladePivots: Object3D[] = [];

  // 공통 PBR 머티리얼 팔레트 — 전부 markSharedMaterial 등록해 rebuildWorld 시 보존, dispose 시 일괄 해제
  const windTimeUniform = { value: 0 };
  const meadowNightUniform = { value: 0 };
  const meadowSnowUniform = { value: 0 };
  const meadowSunsetUniform = { value: 0 };
  const meadowAtmoColorUniform = { value: new Color(0xcce6f2) };
  const meadowAtmoHighColorUniform = { value: new Color(0xd8eef9) };
  const customizerClearSegUniform = { value: new Vector4(0, 0, 0, 0) };
  const customizerClearActiveUniform = { value: 0 };
  const sharedMaterials: (MeshStandardMaterial | MeshBasicMaterial)[] = [];
  const ownMat = <T extends MeshStandardMaterial | MeshBasicMaterial>(mat: T): T => {
    markSharedMaterial(mat);
    sharedMaterials.push(mat);
    return mat;
  };

  const matPlaster = ownMat(new MeshStandardMaterial({
    color: 0xfbf4e8,
    map: textures.plasterMap,
    bumpMap: textures.plasterBump,
    bumpScale: 0.045,
    roughness: 0.86,
  }));
  const matPlasterWarm = ownMat(new MeshStandardMaterial({
    color: 0xf2e2c4,
    map: textures.plasterMap,
    bumpMap: textures.plasterBump,
    bumpScale: 0.045,
    roughness: 0.88,
  }));
  const matTimber = ownMat(new MeshStandardMaterial({
    color: 0x6b452a,
    map: textures.woodMap,
    bumpMap: textures.woodBump,
    bumpScale: 0.055,
    roughness: 0.86,
  }));
  const matWood = ownMat(new MeshStandardMaterial({
    color: 0xa16a43,
    map: textures.woodMap,
    bumpMap: textures.woodBump,
    bumpScale: 0.05,
    roughness: 0.82,
  }));
  const matWoodLight = ownMat(new MeshStandardMaterial({
    color: 0xd9af7e,
    map: textures.woodMap,
    bumpMap: textures.woodBump,
    bumpScale: 0.042,
    roughness: 0.80,
  }));
  const matBark = ownMat(new MeshStandardMaterial({
    color: 0x734d33,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.085,
    roughness: 0.92,
  }));
  const matTreeBark = ownMat(matBark.clone());
  matTreeBark.vertexColors = true;
  const matBarkBirch = ownMat(new MeshStandardMaterial({
    vertexColors: true,
    color: 0xdcd4c6,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.06,
    roughness: 0.90,
  }));
  const TW_NORMAL_MAT3_GLSL = /* glsl */ `
mat3 twNormalMat3(mat3 m) {
  mat3 cof = mat3(
    cross(m[1], m[2]),
    cross(m[2], m[0]),
    cross(m[0], m[1])
  );
  return dot(m[0], cof[0]) < 0.0 ? -cof : cof;
}
`;
  const applyStoneSnowShader = (
    mat: MeshStandardMaterial,
    cacheKey: string,
    opts: { readonly baseStrength: number; readonly creviceBoost: number; readonly normalMin: number; readonly normalMax: number },
  ): void => {
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms["uNight"] = meadowNightUniform;
      shader.uniforms["uSnow"] = meadowSnowUniform;
      shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying vec3 vStoneSnowPos;\nvarying float vStoneSnowNormalY;\n` + shader.vertexShader
        .replace(
          "#include <begin_vertex>",
          /* glsl */ `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            vec4 ssPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
            vec3 ssNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
          #else
            vec4 ssPos = modelMatrix * vec4(transformed, 1.0);
            vec3 ssNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
          #endif
          vStoneSnowPos = ssPos.xyz;
          vStoneSnowNormalY = ssNorm.y;
          `,
        );
      shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vStoneSnowPos;\nvarying float vStoneSnowNormalY;\n` + shader.fragmentShader
        .replace(
          "#include <color_fragment>",
          /* glsl */ `
          #include <color_fragment>
          // 눈 날씨 석재 광장·포석·교대 상향 면 은은한 파우더 적설/서리 틴트 (맑음·비 uSnow=0 완전 불변)
          if (uSnow > 0.005) {
            float upMask = smoothstep(${opts.normalMin.toFixed(2)}, ${opts.normalMax.toFixed(2)}, vStoneSnowNormalY);
            float driftA = sin(vStoneSnowPos.x * 0.28 + cos(vStoneSnowPos.z * 0.24) * 1.5) * 0.5 + 0.5;
            float driftB = cos(vStoneSnowPos.x * 0.92 - vStoneSnowPos.z * 0.84) * 0.5 + 0.5;
            float sLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            // 돌의 기존 명암을 따라 틈새에 눈이 먼저 고이고, 얇은 경계는 푸르게 그늘진다.
            float crevice = 1.0 - smoothstep(0.12, 0.52, sLuma);
            float drift = smoothstep(0.26, 0.74, driftA * 0.56 + driftB * 0.34 + crevice * 0.10);
            float frostWeight = clamp((${opts.baseStrength.toFixed(2)} * (0.64 + 0.68 * drift) + crevice * ${opts.creviceBoost.toFixed(2)}) * upMask * uSnow, 0.0, 0.84);
            vec3 frostCol = mix(vec3(0.94, 0.97, 1.0), vec3(0.71, 0.82, 0.97), uNight);
            frostCol *= mix(vec3(0.68, 0.81, 0.96), vec3(1.0), drift);
            vec3 coolStone = mix(diffuseColor.rgb, vec3(sLuma) * mix(vec3(0.95, 0.98, 1.02), vec3(0.80, 0.88, 0.98), uNight), uSnow * upMask * 0.32);
            diffuseColor.rgb = mix(coolStone, frostCol, frostWeight);
          }
          `,
        );
    };
  };

  const matStone = ownMat(new MeshStandardMaterial({
    color: 0xc2ccd7,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.075,
    roughness: 0.86,
  }));
  applyStoneSnowShader(matStone, "the-world-stone-snow-v2", {
    baseStrength: 0.42,
    creviceBoost: 0.18,
    normalMin: 0.50,
    normalMax: 0.86,
  });
  const matStoneDark = ownMat(new MeshStandardMaterial({
    color: 0x8e9cab,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.08,
    roughness: 0.88,
  }));
  applyStoneSnowShader(matStoneDark, "the-world-stone-dark-snow-v2", {
    baseStrength: 0.38,
    creviceBoost: 0.18,
    normalMin: 0.50,
    normalMax: 0.86,
  });
  // 시냇물 징검돌 전용 자연 강돌 재질 (벽돌 타일 텍스처 없이 매끈한 수변 자갈 톤 + 수면 아래 젖은 어두운 기단)
  const matSteppingStone = ownMat(new MeshStandardMaterial({
    color: 0xb2b7b1,
    roughness: 0.86,
    metalness: 0.02,
  }));
  const matSteppingWet = ownMat(new MeshStandardMaterial({
    color: 0x6f7c7b,
    roughness: 0.52,
    metalness: 0.04,
  }));
  const matMarble = ownMat(new MeshStandardMaterial({
    color: 0xe6edf5,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.035,
    roughness: 0.58,
    metalness: 0.06,
  }));
  const matIron = ownMat(new MeshStandardMaterial({ color: 0x2f3b4c, roughness: 0.44, metalness: 0.56 }));
  const matBrass = ownMat(new MeshStandardMaterial({ color: 0xeab308, roughness: 0.30, metalness: 0.72 }));
  const matCanvas = ownMat(new MeshStandardMaterial({
    color: 0xfdf9f0,
    map: textures.plasterMap,
    roughness: 0.80,
    side: DoubleSide,
  }));
  const matParchment = ownMat(new MeshStandardMaterial({ color: 0xf3e5c0, map: textures.plasterMap, roughness: 0.88 }));
  const matTerracotta = ownMat(new MeshStandardMaterial({ color: 0xc86442, roughness: 0.82 }));
  const matWaterTile = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: FOUNTAIN_WATER_VERTEX,
    fragmentShader: FOUNTAIN_WATER_FRAGMENT,
  }));

  // 우물 본체와 분리된 Water 원판에만 분수와 같은 수면을 입힌다. 원본 템플릿은 유지한다.
  function bindWellWater({ root }: WorldModelInstance): void {
    root.traverse((child) => {
      if (child instanceof Mesh && child.material.name === "Water") child.material = matWaterTile;
    });
  }

  // 지붕 8색·나뭇잎 7색·깃발/꽃 색상을 instanceColor로 1 draw call 배칭하기 위한 백색 베이스 머티리얼
  const matRoofBase = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.roofMap,
    bumpMap: textures.roofBump,
    bumpScale: 0.068,
    roughness: 0.74,
  }));
  matRoofBase.customProgramCacheKey = () => "the-world-roof-snow-v2";
  matRoofBase.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying vec3 vRoofWorldPos;\nvarying float vRoofNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 rwPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 rwNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 rwPos = modelMatrix * vec4(transformed, 1.0);
          vec3 rwNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        vRoofWorldPos = rwPos.xyz;
        vRoofNormalY = rwNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vRoofWorldPos;\nvarying float vRoofNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 눈 날씨 중앙 광장 팔각 정자·프로시저럴 지붕 상향 면 파우더 적설·서리 통일 (uSnow=0 완전 불변)
        if (uSnow > 0.005) {
          float roofUp = smoothstep(0.22, 0.64, vRoofNormalY);
          float rDrift = 0.80 + 0.20 * (sin(vRoofWorldPos.x * 1.35 + cos(vRoofWorldPos.z * 1.25)) * 0.5 + 0.5);
          float frostHi = smoothstep(0.55, 0.90, vRoofNormalY) * 0.10;
          float rLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 cooledRoof = mix(diffuseColor.rgb, vec3(rLuma) * mix(vec3(0.96, 0.98, 1.02), vec3(0.84, 0.90, 0.98), uNight), roofUp * uSnow * 0.45);
          vec3 roofSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.76, 0.84, 0.95), uNight);
          float snowAmt = clamp((roofUp * rDrift * 0.78 + frostHi) * uSnow, 0.0, 0.86);
          diffuseColor.rgb = mix(cooledRoof, roofSnowCol, snowAmt);
        }
        `,
      );
  };
  const matFoliageBase = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.foliageMap,
    bumpMap: textures.foliageBump,
    bumpScale: 0.062,
    roughness: 0.88,
    metalness: 0.0,
  }));
  matFoliageBase.customProgramCacheKey = () => "the-world-foliage-v4";
  matFoliageBase.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nuniform float uWindTime;\nvarying vec3 vFoliageWorldPos;\nvarying float vFoliageNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 fwPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 fwNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 fwPos = modelMatrix * vec4(transformed, 1.0);
          vec3 fwNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        float swayAmp = smoothstep(0.55, 3.4, fwPos.y) * 0.036;
        float swayPhase = uWindTime * 1.45 + fwPos.x * 0.28 + fwPos.z * 0.24;
        transformed.x += sin(swayPhase) * swayAmp;
        transformed.z += cos(swayPhase * 0.86) * swayAmp * 0.72;
        vFoliageWorldPos = fwPos.xyz;
        vFoliageNormalY = fwNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vFoliageWorldPos;\nvarying float vFoliageNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 은은한 동화풍 수관 수직·내부 음영 그라데이션 + 회화 톤 변주
        float canopyTop = smoothstep(-0.35, 0.82, vFoliageNormalY);
        float dapple = sin(vFoliageWorldPos.x * 1.9 + sin(vFoliageWorldPos.z * 1.6)) * cos(vFoliageWorldPos.y * 2.1 + vFoliageWorldPos.z * 1.4);
        vec3 canopyGrad = mix(vec3(0.76, 0.80, 0.84), vec3(1.07, 1.06, 0.99), canopyTop);
        canopyGrad *= 1.0 + dapple * 0.048;
        diffuseColor.rgb *= canopyGrad;
        // 야간 감광 전에 원 수종 색상(벚꽃·단풍·활엽/침엽)을 판별해 낮·밤 동일하게 겨울 조화 적용
        vec3 baseCanopyRgb = diffuseColor.rgb;
        // 야간 자연 감광: 낮처럼 밝게 튀지 않고 달빛 숲 톤으로 차분히 가라앉힘
        float fLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 nightFoliage = mix(vec3(0.11, 0.17, 0.28), diffuseColor.rgb * vec3(0.36, 0.44, 0.64), 0.58) * max(0.45, fLuma * 1.15);
        diffuseColor.rgb = mix(diffuseColor.rgb, nightFoliage, uNight * 0.66);
        // 눈 날씨(uSnow > 0) 전용: 벚꽃·단풍 측면 채도를 겨울 서리 로즈·차분한 황토 톤으로 가라앉히고 전 수종 상단 적설 커버리지 통일 (맑음·노을 uSnow=0 완전 불변)
        if (uSnow > 0.005) {
          float redExcess = max(0.0, baseCanopyRgb.r - baseCanopyRgb.g);
          float warmCanopy = smoothstep(0.03, 0.12, redExcess);
          float blossomMask = warmCanopy * smoothstep(-0.01, 0.035, baseCanopyRgb.b - baseCanopyRgb.g);
          float autumnMask = warmCanopy * (1.0 - blossomMask);
          float snowLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 coolAir = mix(vec3(0.95, 0.97, 1.01), vec3(0.76, 0.84, 0.96), uNight);
          vec3 winterGreen = mix(diffuseColor.rgb, vec3(snowLuma) * coolAir, 0.16);
          vec3 winterRose = mix(
            vec3(snowLuma) * mix(vec3(0.96, 0.93, 0.98), vec3(0.76, 0.83, 0.95), uNight),
            diffuseColor.rgb * mix(vec3(0.84, 0.87, 0.94), vec3(0.75, 0.83, 0.95), uNight),
            0.34
          );
          vec3 winterOchre = mix(
            vec3(snowLuma) * mix(vec3(0.94, 0.91, 0.88), vec3(0.74, 0.82, 0.94), uNight),
            diffuseColor.rgb * mix(vec3(0.80, 0.84, 0.90), vec3(0.73, 0.81, 0.93), uNight),
            0.32
          );
          vec3 winterBody = mix(winterGreen, winterOchre, autumnMask);
          winterBody = mix(winterBody, winterRose, blossomMask);
          diffuseColor.rgb = mix(diffuseColor.rgb, winterBody, uSnow * mix(0.84, 0.96, warmCanopy));

          float snowUp = smoothstep(0.14, 0.72, vFoliageNormalY);
          float snowDrift = 0.82 + 0.18 * (dapple * 0.5 + 0.5);
          float rimFrost = smoothstep(-0.08, 0.36, vFoliageNormalY) * mix(0.08, 0.18, warmCanopy);
          vec3 snowCanopyCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.70, 0.80, 0.93), uNight);
          float capAmt = clamp((snowUp * snowDrift * mix(0.76, 0.84, warmCanopy) + rimFrost) * uSnow, 0.0, 0.88);
          diffuseColor.rgb = mix(diffuseColor.rgb, snowCanopyCol, capAmt);
        }
        `,
      );
  };
  const attachSightFadeToShader = (
    shader: {
      uniforms: Record<string, { value: unknown }>;
      vertexShader: string;
      fragmentShader: string;
    },
    midYOffset: number,
    extraHorizPad = 0,
  ): void => {
    shader.uniforms["uSightCam"] = sightFadeUniforms.uSightCam;
    shader.uniforms["uSightTargetA"] = sightFadeUniforms.uSightTargetA;
    shader.uniforms["uSightTargetB"] = sightFadeUniforms.uSightTargetB;
    shader.vertexShader = `${SIGHT_FADE_VERTEX_DECL_GLSL}\n${shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>\n${makeSightFadeVertexComputeGlsl(midYOffset, extraHorizPad)}`,
    )}`;
    shader.fragmentShader = `${SIGHT_FADE_FRAGMENT_DECL_GLSL}\n${shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>\n${SIGHT_FADE_FRAGMENT_DITHER_GLSL}`,
    )}`;
  };
  // 수관의 잎 골 음영만 추가하고 공용 잎 재질과 풍향·계절 셰이더는 그대로 쓴다.
  const matCrown = ownMat(matFoliageBase.clone());
  matCrown.vertexColors = true;
  matCrown.customProgramCacheKey = matFoliageBase.customProgramCacheKey;
  matCrown.onBeforeCompile = matFoliageBase.onBeforeCompile;
  // 수풀 전용 잎 재질: 수목 수관(`matCrown`)은 건드리지 않고 근거리 수풀 인스턴스만 개별 시야 페이드를 적용한다.
  const matBushCrown = ownMat(matCrown.clone());
  matBushCrown.customProgramCacheKey = () => "the-world-bush-foliage-v1";
  matBushCrown.onBeforeCompile = (shader, renderer) => {
    matFoliageBase.onBeforeCompile(shader, renderer);
    attachSightFadeToShader(shader, 0.26, 0);
  };
  const matBlossomBase = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.0,
  }));
  matBlossomBase.customProgramCacheKey = () => "the-world-blossom-v5";
  matBlossomBase.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying float vBlossomNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vBlossomNormalY = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal).y;
        #else
          vBlossomNormalY = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal).y;
        #endif
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vBlossomNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 녹색 잎 텍스처 혼입 없이 순수 파스텔 꽃잎 톤 유지 + 은은한 상단 하이라이트
        diffuseColor.rgb *= mix(0.86, 1.08, smoothstep(-0.3, 0.85, vBlossomNormalY));
        // 야간 꽃송이 감광: 원색 사탕 구슬처럼 튀거나 자체 발광하지 않도록 달빛 파스텔 톤으로 자연 감쇠
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.32, 0.40, 0.60), uNight * 0.72);
        // 눈 날씨 꽃송이 측면 채도 겨울 서리 톤 완화 + 상단 파우더 적설 통일 (맑음·노을 uSnow=0 불변)
        if (uSnow > 0.005) {
          float bLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 bFrostTone = mix(
            diffuseColor.rgb,
            vec3(bLuma) * mix(vec3(0.95, 0.95, 1.00), vec3(0.75, 0.83, 0.95), uNight),
            0.52
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, bFrostTone, uSnow * 0.88);
          float bFrost = smoothstep(0.18, 0.78, vBlossomNormalY) * uSnow;
          vec3 bSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.72, 0.81, 0.93), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, bSnowCol, bFrost * 0.60);
        }
        `,
      );
  };
  // 수풀 꽃송이 전용 재질: 건물 창틀 화분(`matBlossomBase`)과 분리해 가림 수풀 꽃송이만 잎 돔과 함께 옅어지게 한다.
  const matBushBlossom = ownMat(matBlossomBase.clone());
  matBushBlossom.customProgramCacheKey = () => "the-world-bush-blossom-v1";
  matBushBlossom.onBeforeCompile = (shader, renderer) => {
    matBlossomBase.onBeforeCompile(shader, renderer);
    attachSightFadeToShader(shader, 0.0, 0.18);
  };

  // V1 마을·광장 정제 3D 화단 전용 머티리얼 (베벨 석재 연석·흙 침대·아치형 잎 로제트·5엽 꽃송이, 계절 적설 연동)
  const matFlowerbedStone = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.036,
    roughness: 0.84,
    metalness: 0.02,
    vertexColors: true,
  }));
  applyStoneSnowShader(matFlowerbedStone, "the-world-flowerbed-stone-v1", {
    baseStrength: 0.64,
    creviceBoost: 0.16,
    normalMin: 0.34,
    normalMax: 0.78,
  });

  const matFlowerbedSoil = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.042,
    roughness: 0.96,
    metalness: 0.0,
    vertexColors: true,
  }));
  matFlowerbedSoil.customProgramCacheKey = () => "the-world-flowerbed-soil-v1";
  matFlowerbedSoil.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying vec3 vSoilWorldPos;\nvarying float vSoilNormalY;\nvarying float vSoilRadial;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 soilWPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 soilWNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 soilWPos = modelMatrix * vec4(transformed, 1.0);
          vec3 soilWNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        vSoilWorldPos = soilWPos.xyz;
        vSoilNormalY = soilWNorm.y;
        vSoilRadial = uv.x;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vSoilWorldPos;\nvarying float vSoilNormalY;\nvarying float vSoilRadial;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 야간 자연 감광 (맑음·노을·비에서는 풍부한 정원 흙 질감 유지)
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.46, 0.54, 0.72), uNight * 0.62);
        // 눈 날씨: 연석 안쪽 흙 침대까지 뽀얀 파우더 적설 커버
        if (uSnow > 0.005) {
          float sGrain = sin(vSoilWorldPos.x * 5.2 + cos(vSoilWorldPos.z * 4.7) * 1.4) * 0.5 + 0.5;
          float rimDrift = smoothstep(0.32, 0.90, vSoilRadial) * (0.78 + 0.22 * sGrain);
          float crownDust = smoothstep(0.35, 0.88, vSoilNormalY) * (0.30 + 0.18 * sGrain);
          float soilLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 frostedEarth = mix(diffuseColor.rgb, vec3(soilLuma) * mix(vec3(0.90, 0.94, 0.98), vec3(0.68, 0.76, 0.89), uNight), uSnow * 0.72);
          vec3 soilSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.68, 0.78, 0.91), uNight);
          float snowMix = clamp((0.58 + rimDrift * 0.34 + crownDust * 0.28) * uSnow, 0.0, 0.94);
          diffuseColor.rgb = mix(frostedEarth, soilSnowCol, snowMix);
        }
        `,
      );
  };

  const matFlowerbedFoliage = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.foliageMap,
    bumpMap: textures.foliageBump,
    bumpScale: 0.045,
    roughness: 0.85,
    metalness: 0.0,
    vertexColors: true,
    side: DoubleSide,
  }));
  matFlowerbedFoliage.customProgramCacheKey = () => "the-world-flowerbed-foliage-v1";
  matFlowerbedFoliage.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nuniform float uWindTime;\nvarying vec3 vFbLeafWorldPos;\nvarying float vFbLeafNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 flWPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 flWNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 flWPos = modelMatrix * vec4(transformed, 1.0);
          vec3 flWNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        float flSway = smoothstep(0.18, 0.44, transformed.y) * 0.012;
        float flPhase = uWindTime * 1.6 + flWPos.x * 0.65 + flWPos.z * 0.55;
        transformed.x += sin(flPhase) * flSway;
        transformed.z += cos(flPhase * 0.9) * flSway * 0.8;
        vFbLeafWorldPos = flWPos.xyz;
        vFbLeafNormalY = flWNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vFbLeafWorldPos;\nvarying float vFbLeafNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        float leafTop = smoothstep(-0.25, 0.85, vFbLeafNormalY);
        float leafDapple = sin(vFbLeafWorldPos.x * 4.2 + vFbLeafWorldPos.z * 3.7) * 0.5 + 0.5;
        diffuseColor.rgb *= mix(vec3(0.78, 0.82, 0.85), vec3(1.06, 1.05, 0.99), leafTop);
        float flLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 flNight = mix(vec3(0.10, 0.16, 0.27), diffuseColor.rgb * vec3(0.36, 0.44, 0.64), 0.58) * max(0.45, flLuma * 1.12);
        diffuseColor.rgb = mix(diffuseColor.rgb, flNight, uNight * 0.66);
        if (uSnow > 0.005) {
          float sl = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 frostSage = mix(diffuseColor.rgb, vec3(sl) * mix(vec3(0.92, 0.96, 1.00), vec3(0.72, 0.82, 0.94), uNight), 0.82);
          diffuseColor.rgb = mix(diffuseColor.rgb, frostSage, uSnow * 0.92);
          float leafFrost = (0.44 + smoothstep(0.02, 0.76, vFbLeafNormalY) * (0.46 + 0.16 * leafDapple)) * uSnow;
          vec3 leafSnowCol = mix(vec3(0.92, 0.96, 0.99), vec3(0.70, 0.80, 0.93), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, leafSnowCol, clamp(leafFrost, 0.0, 0.92));
        }
        `,
      );
  };

  const matFlowerbedBlossom = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.74,
    metalness: 0.0,
    vertexColors: true,
    side: DoubleSide,
  }));
  matFlowerbedBlossom.customProgramCacheKey = () => "the-world-flowerbed-blossom-v1";
  matFlowerbedBlossom.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nuniform float uWindTime;\nvarying float vFbPetalNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 fpWPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 fpWNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 fpWPos = modelMatrix * vec4(transformed, 1.0);
          vec3 fpWNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        float fpSway = smoothstep(0.22, 0.50, transformed.y) * 0.011;
        float fpPhase = uWindTime * 1.7 + fpWPos.x * 0.68 + fpWPos.z * 0.58;
        transformed.x += sin(fpPhase) * fpSway;
        transformed.z += cos(fpPhase * 0.92) * fpSway * 0.8;
        vFbPetalNormalY = fpWNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vFbPetalNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        diffuseColor.rgb *= mix(0.88, 1.07, smoothstep(-0.25, 0.85, vFbPetalNormalY));
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.34, 0.42, 0.62), uNight * 0.70);
        if (uSnow > 0.005) {
          float pLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 winterPetal = mix(
            diffuseColor.rgb,
            vec3(pLuma) * mix(vec3(0.96, 0.97, 1.00), vec3(0.75, 0.84, 0.95), uNight),
            0.78
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, winterPetal, uSnow * 0.92);
          float pFrost = (0.36 + smoothstep(0.08, 0.78, vFbPetalNormalY) * 0.54) * uSnow;
          vec3 pSnowCol = mix(vec3(0.92, 0.96, 0.99), vec3(0.72, 0.82, 0.94), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, pSnowCol, clamp(pFrost, 0.0, 0.86));
        }
        `,
      );
  };
  const matAccentBase = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.66,
  }));
  const matVillageFlagstone = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.villageFlagstoneMap,
    bumpMap: textures.villageFlagstoneBump,
    bumpScale: 0.16,
    roughness: 0.92,
    metalness: 0.02,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  }));
  applyStoneSnowShader(matVillageFlagstone, "the-world-village-flagstone-snow-v1", {
    baseStrength: 0.28,
    creviceBoost: 0.26,
    normalMin: 0.35,
    normalMax: 0.82,
  });
  const matVillageGravel = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.villageGravelMap,
    bumpMap: textures.villageGravelBump,
    bumpScale: 0.14,
    roughness: 0.94,
    metalness: 0.01,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  }));
  applyStoneSnowShader(matVillageGravel, "the-world-village-gravel-snow-v1", {
    baseStrength: 0.32,
    creviceBoost: 0.18,
    normalMin: 0.35,
    normalMax: 0.82,
  });
  const bannerClothTimeUniform = { value: 0 };
  const matBannerBase = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.42,
    side: DoubleSide,
  }));
  applyPainterlyClothShader(matBannerBase, { mode: "flag", timeUniform: bannerClothTimeUniform });
  // F1 구역 Git 펄스 전용 호박빛 페넌트 천 머티리얼 (기존 회화풍 깃발 천 셰이더 공유, 과한 발광 없이 은은한 야간 온기만 부여)
  const matGitPulsePennant = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xd97706,
    emissiveIntensity: 0.14,
    roughness: 0.86,
    metalness: 0.02,
    envMapIntensity: 0.45,
    side: DoubleSide,
  }));
  applyPainterlyClothShader(matGitPulsePennant, { mode: "flag", timeUniform: bannerClothTimeUniform });
  const matCrystal = ownMat(new MeshStandardMaterial({
    color: 0xf4ead8,
    emissive: 0xe6b45c,
    emissiveIntensity: 0.08,
    roughness: 0.56,
    metalness: 0.08,
  }));

  const matWindow = ownMat(new MeshStandardMaterial({
    color: 0xfff3ba,
    emissive: 0xffb830,
    emissiveIntensity: 0.14,
    roughness: 0.26,
    metalness: 0.12,
  }));
  const matLanternGlass = ownMat(new MeshStandardMaterial({
    color: 0xfff5c0,
    emissive: 0xffc43d,
    emissiveIntensity: 0.22,
    roughness: 0.24,
  }));
  const matScreen = ownMat(new MeshStandardMaterial({
    color: 0x67e8f9,
    emissive: 0x22d3ee,
    emissiveIntensity: 0.65,
    roughness: 0.28,
  }));
  const matFlameOuter = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCore: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: CAMPFIRE_FLAME_VERTEX,
    fragmentShader: CAMPFIRE_FLAME_FRAGMENT,
  }));
  const matFlameCore = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCore: { value: 1 },
      uNight: { value: 0 },
    },
    vertexShader: CAMPFIRE_FLAME_VERTEX,
    fragmentShader: CAMPFIRE_FLAME_FRAGMENT,
  }));
  const matFlameCoal = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: CAMPFIRE_COAL_VERTEX,
    fragmentShader: CAMPFIRE_COAL_FRAGMENT,
  }));
  const emberGlowTex = (() => {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 15);
      grad.addColorStop(0.0, "rgba(255, 250, 210, 1)");
      grad.addColorStop(0.35, "rgba(255, 196, 86, 0.88)");
      grad.addColorStop(0.75, "rgba(255, 124, 34, 0.24)");
      grad.addColorStop(1.0, "rgba(255, 100, 20, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 32, 32);
    }
    const tex = new CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  })();
  const matFlameEmber = ownMat(new MeshBasicMaterial({
    color: 0xffc864,
    map: emberGlowTex,
    transparent: true,
    opacity: 0.94,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  }));
  const contactShadowMat = ownMat(new MeshBasicMaterial({
    map: textures.contactShadowMap,
    transparent: true,
    depthWrite: false,
    opacity: 0.86,
  }));
  const matCloud = ownMat(new MeshStandardMaterial({ color: 0xfafcff, roughness: 0.96, emissive: new Color(0x000000), emissiveIntensity: 0.0 }));
  const cloudDayTint = new Color(0xffffff);
  const cloudSunsetTint = new Color(0xffe6d6);
  const cloudNightTint = new Color(0x8fa8d4);
  const cloudDayEmissive = new Color(0xdfefff);
  const cloudSunsetEmissive = new Color(0x52322b);
  const cloudNightEmissive = new Color(0x283e66);
  const smokeDayTint = new Color(0xeef2f6);
  const smokeNightTint = new Color(0x4c5d78);
  const smokePuffTex = (() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 64, 64);
      // 여러 겹의 부드러운 원형 구름 방울로 동화풍 굴뚝 연기 실루엣 생성
      const blobs = [
        [32, 34, 24, 0.78],
        [23, 30, 17, 0.62],
        [41, 29, 17, 0.60],
        [32, 22, 16, 0.56],
      ] as const;
      for (const [bx, by, br, ba] of blobs) {
        const g = ctx.createRadialGradient(bx, by, 2, bx, by, br);
        g.addColorStop(0, `rgba(255, 255, 255, ${ba})`);
        g.addColorStop(0.55, `rgba(244, 248, 255, ${ba * 0.55})`);
        g.addColorStop(1, "rgba(244, 248, 255, 0.0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  })();
  const matSmoke = ownMat(new MeshBasicMaterial({
    color: 0xf4f7fb,
    map: smokePuffTex,
    transparent: true,
    opacity: 0.54,
    depthWrite: false,
    side: DoubleSide,
  }));
  const applyProceduralAquaticWeather = (mat: MeshStandardMaterial, cacheKey: string): void => {
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms["uNight"] = meadowNightUniform;
      shader.uniforms["uSnow"] = meadowSnowUniform;
      shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\n` + shader.fragmentShader
        .replace(
          "#include <color_fragment>",
          /* glsl */ `
          #include <color_fragment>
          if (uNight > 0.005) {
            float aLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 moonFlora = mix(vec3(0.10, 0.16, 0.25), diffuseColor.rgb * vec3(0.42, 0.52, 0.72), 0.62) * max(0.55, aLuma * 1.15);
            diffuseColor.rgb = mix(diffuseColor.rgb, moonFlora, uNight * 0.58);
          }
          if (uSnow > 0.005) {
            float wLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 winterTint = mix(vec3(0.74, 0.78, 0.72), vec3(0.56, 0.66, 0.79), uNight);
            vec3 winterFlora = mix(diffuseColor.rgb, vec3(wLuma) * winterTint, 0.68);
            vec3 frostCol = mix(vec3(0.86, 0.91, 0.96), vec3(0.66, 0.76, 0.89), uNight);
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(winterFlora, frostCol, 0.34), uSnow);
          }
          `,
        );
    };
  };
  const matPad = ownMat(new MeshStandardMaterial({ color: 0x3da352, roughness: 0.75 }));
  applyProceduralAquaticWeather(matPad, "the-world-pad-weather-v1");
  const matLotus = ownMat(new MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.65 }));
  applyProceduralAquaticWeather(matLotus, "the-world-lotus-weather-v1");
  const matSnowCap = ownMat(new MeshStandardMaterial({
    color: 0xf0f7ff,
    map: textures.plasterMap,
    roughness: 0.80,
    metalness: 0.02,
  }));
  const matFishingSign = ownMat(new MeshStandardMaterial({
    map: textures.fishingSignMap,
    roughness: 0.68,
  }));
  const matBlueprintEasel = ownMat(new MeshStandardMaterial({
    map: textures.blueprintEaselMap,
    roughness: 0.62,
  }));
  const matPlazaSignRight = ownMat(new MeshStandardMaterial({
    map: textures.plazaSignRightMap,
    roughness: 0.74,
  }));
  const matPlazaSignLeft = ownMat(new MeshStandardMaterial({
    map: textures.plazaSignLeftMap,
    roughness: 0.74,
  }));
  const matRoadSignRight = ownMat(new MeshStandardMaterial({
    map: textures.roadSignRightMap,
    roughness: 0.74,
  }));
  const matRoadSignLeft = ownMat(new MeshStandardMaterial({
    map: textures.roadSignLeftMap,
    roughness: 0.74,
  }));
  const matInvisibleHit = ownMat(new MeshBasicMaterial({ visible: false }));

  // 공용 표지판/배너 쿼드 · 구역 레이캐스트 히트 프록시 실린더 지오메트리 (dispose 시 일괄 해제)
  // 양면 정방향 현판/배너 지오메트리는 앞면(z=0, +Z 법선)과 뒷면(z=-depthOffset, -Z 법선, X 반전 정방향 UV)을
  // 단일 메시로 결합해 드로우콜 증가 없이 성문 앞·뒤 어느 방향에서도 글자 좌우 반전을 원천 차단한다.
  function createBackToBackPlaqueGeometry(depthOffset: number): BufferGeometry {
    const geo = new BufferGeometry();
    const positions = new Float32Array([
      // 앞면 (+Z 법선, 정방향 좌→우 UV)
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0,
      // 뒷면 (-Z 법선, -Z 시야 기준 좌(+0.5)→우(-0.5) 정방향 UV)
       0.5, -0.5, -depthOffset,
      -0.5, -0.5, -depthOffset,
      -0.5,  0.5, -depthOffset,
       0.5,  0.5, -depthOffset,
    ]);
    const normals = new Float32Array([
      0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,  1,
      0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    ]);
    const uvs = new Float32Array([
      0, 0, 1, 0, 1, 1, 0, 1,
      0, 0, 1, 0, 1, 1, 0, 1,
    ]);
    geo.setAttribute("position", new BufferAttribute(positions, 3));
    geo.setAttribute("normal", new BufferAttribute(normals, 3));
    geo.setAttribute("uv", new BufferAttribute(uvs, 2));
    geo.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return markSharedGeometry(geo);
  }
  const signPlaqueGeo = markSharedGeometry(new PlaneGeometry(1, 1));
  const stoneGatePlaqueGeo = createBackToBackPlaqueGeometry(0.80);
  const woodGatePlaqueGeo = createBackToBackPlaqueGeometry(0.119);
  const fallbackStoneGatePlaqueGeo = createBackToBackPlaqueGeometry(0.42);
  const woodGateBannerGeo = markSharedGeometry(gateDrape(0.102));
  const stoneGateBannerGeo = markSharedGeometry(gateDrape(0.145));
  const directionPlaqueGeo = createBackToBackPlaqueGeometry(0.072);
  const fishingPlaqueGeo = createBackToBackPlaqueGeometry(0.064);
  const signPostGeo = markSharedGeometry(signPost());
  const signHardwareGeo = markSharedGeometry(signHardware());
  const topArmGeo = markSharedGeometry(directionBoard(0.94, 1));
  const botArmGeo = markSharedGeometry(directionBoard(0.86, -1));
  const roundtableWoodGeo = markSharedGeometry(roundtableJoinery());
  const compassGeo = markSharedGeometry(compassInlay());
  const fountainGeo = markSharedGeometry(fountainMasonry());
  const districtHitGeo = markSharedGeometry(new CylinderGeometry(1, 1, 1, 10));
  districtHitGeo.translate(0, 0.5, 0);
  const dynamicSignTextures: CanvasTexture[] = [];
  const dynamicSignMaterials: MeshStandardMaterial[] = [];

  function disposeCanvasTexture(tex: CanvasTexture | null | undefined): void {
    if (!tex) return;
    const img = tex.image as unknown;
    if (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) {
      img.width = 0;
      img.height = 0;
    }
    tex.dispose();
  }

  function disposeDynamicSignResources(): void {
    for (const mat of dynamicSignMaterials) mat.dispose();
    dynamicSignMaterials.length = 0;
    for (const tex of dynamicSignTextures) disposeCanvasTexture(tex);
    dynamicSignTextures.length = 0;
  }

  function createOwnedSignMaterial(tex: CanvasTexture, doubleSided = false): MeshStandardMaterial {
    dynamicSignTextures.push(tex);
    const mat = new MeshStandardMaterial({
      map: tex,
      roughness: 0.68,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      ...(doubleSided ? { side: DoubleSide } : {}),
    });
    markSharedMaterial(mat);
    dynamicSignMaterials.push(mat);
    return mat;
  }

  // 1. 초원 지형 메쉬 (760m x 760m 비균일 적응형 격자 — 시냇물 회랑 x∈[-176,176], z∈[-10,30]에서 0.95×0.62m 고해상도, 1 draw call)
  const TERRAIN_SIZE = WORLD_TERRAIN_SIZE;
  const BROOK_WATER_Y = -0.045;
  const BROOK_STEPPING_STONE_XS: readonly number[] = [-142.0, -98.0, -52.0, -26.0, 18.5, 50.0, 96.0, 140.0];

  function buildAdaptiveAxis(minVal: number, zones: readonly (readonly [number, number])[]): number[] {
    const coords = [minVal];
    let cur = minVal;
    for (const [endVal, step] of zones) {
      const count = Math.max(1, Math.round((endVal - cur) / step));
      for (let i = 1; i <= count; i += 1) {
        coords.push(cur + ((endVal - cur) * i) / count);
      }
      cur = endVal;
    }
    return coords;
  }

  function createAdaptiveTerrainGeometry(): { geometry: BufferGeometry; colorAttr: BufferAttribute } {
    const half = TERRAIN_SIZE * 0.5;
    const xs = buildAdaptiveAxis(-half, [
      [-WORLD_TERRAIN_CORRIDOR_HALF_X, 6.8],
      [WORLD_TERRAIN_CORRIDOR_HALF_X, 0.95],
      [half, 6.8],
    ]);
    const zs = buildAdaptiveAxis(-half, [
      [-10, 6.0],
      [30, 0.62],
      [half, 5.8],
    ]);
    const cols = xs.length;
    const rows = zs.length;
    const vertCount = cols * rows;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Float32Array(vertCount * 3);

    for (let iz = 0; iz < rows; iz += 1) {
      const vz = zs[iz]!;
      const v = 1 - (vz + half) / TERRAIN_SIZE;
      const rowBase = iz * cols;
      for (let ix = 0; ix < cols; ix += 1) {
        const vx = xs[ix]!;
        const idx = rowBase + ix;
        positions[idx * 3] = vx;
        positions[idx * 3 + 1] = 0;
        positions[idx * 3 + 2] = vz;
        uvs[idx * 2] = (vx + half) / TERRAIN_SIZE;
        uvs[idx * 2 + 1] = v;
      }
    }

    const quadCols = cols - 1;
    const quadRows = rows - 1;
    const indices = new Uint32Array(quadCols * quadRows * 6);
    let ptr = 0;
    for (let iz = 0; iz < quadRows; iz += 1) {
      const r0 = iz * cols;
      const r1 = (iz + 1) * cols;
      for (let ix = 0; ix < quadCols; ix += 1) {
        const a = r0 + ix;
        const b = r0 + ix + 1;
        const c = r1 + ix;
        const d = r1 + ix + 1;
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
    const colorAttr = new BufferAttribute(colors, 3);
    geometry.setAttribute("color", colorAttr);
    geometry.setIndex(new BufferAttribute(indices, 1));
    return { geometry, colorAttr };
  }

  const { geometry: terrainGeo, colorAttr: terrainColorAttr } = createAdaptiveTerrainGeometry();
  const terrainMat = new MeshStandardMaterial({
    vertexColors: true,
    map: textures.terrainMap,
    bumpMap: textures.terrainBump,
    bumpScale: 0.085,
    roughness: 0.90,
    metalness: 0.02,
  });
  terrainMat.customProgramCacheKey = () => "the-world-terrain-atmo-v6";
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms["uPlazaStone"] = { value: textures.villageFlagstoneMap };
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uSunset"] = meadowSunsetUniform;
    shader.uniforms["uAtmoColor"] = meadowAtmoColorUniform;
    shader.uniforms["uAtmoHighColor"] = meadowAtmoHighColorUniform;
    shader.vertexShader = `varying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        `,
      );
    shader.fragmentShader = `uniform sampler2D uPlazaStone;\nuniform float uNight;\nuniform float uSnow;\nuniform float uSunset;\nuniform vec3 uAtmoColor;\nuniform vec3 uAtmoHighColor;\nvarying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 중앙 광장은 별도 바닥 메시 없이 마을 판석을 재사용하고 디딤돌 링에서 흙길로 이어진다.
        vec2 plazaXZ = vTerrainWorldPos.xz - vec2(0.0, -1.6);
        float plazaR2 = dot(plazaXZ, plazaXZ);
        vec2 plazaUV = plazaXZ * 0.20;
        vec2 plazaDx = dFdx(plazaUV);
        vec2 plazaDy = dFdy(plazaUV);
        if (plazaR2 < 5.2 * 5.2) {
          vec3 paving = textureGrad(uPlazaStone, plazaUV, plazaDx, plazaDy).rgb;
          float pavingWeight = 1.0 - smoothstep(3.8 * 3.8, 5.2 * 5.2, plazaR2);
          diffuseColor.rgb *= mix(vec3(1.0), paving * 1.6, pavingWeight);
        }
        // 176m 외곽 언덕: 고도별 3단 능선 음영·주름 변주를 더해 단색 원뿔 벽 느낌을 완화
        float outerDistColor = length(vTerrainWorldPos.xz);
        float hillMask = smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_RIDGE_SHADE_END_RADIUS)}, outerDistColor);
        float hAng = 0.0;
        if (hillMask > 0.001) {
          hAng = atan(vTerrainWorldPos.z, vTerrainWorldPos.x);
          float ridgeFold = sin(hAng * 14.0 + outerDistColor * 0.022 + sin(hAng * 7.0) * 0.8) * 0.5 + 0.5;
          float slopeStrata = sin(vTerrainWorldPos.y * 0.12 + sin(hAng * 9.0 + outerDistColor * 0.015) * 1.4) * 0.5 + 0.5;
          float hPatch1 = sin(vTerrainWorldPos.x * 0.042 + cos(vTerrainWorldPos.z * 0.038) * 1.8) * 0.5 + 0.5;
          float hPatch2 = cos((vTerrainWorldPos.x - vTerrainWorldPos.z) * 0.085) * 0.5 + 0.5;
          float hGrain = (hPatch1 * 0.42 + hPatch2 * 0.23 + ridgeFold * 0.35) * 2.0 - 1.0;
          // 원경 수목(y~15m) 위로 기슭-중턱-능선 3단 고도 대역이 읽히도록 전이 구간 설정
          float foothillBand = 1.0 - smoothstep(12.0, 44.0, vTerrainWorldPos.y);
          float highRidgeBand = smoothstep(34.0, 68.0, vTerrainWorldPos.y);
          float slopeSteep = clamp(1.0 - vTerrainWorldNormal.y, 0.0, 1.0);
          vec3 foothillShade = mix(vec3(0.72, 0.82, 0.83), vec3(0.64, 0.70, 0.86), uNight);
          foothillShade = mix(foothillShade, vec3(0.66, 0.64, 0.78), uSunset * 0.78);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * foothillShade, hillMask * foothillBand * 0.66);
          vec3 upperRidgeTint = mix(vec3(0.62, 0.76, 0.72), vec3(0.38, 0.50, 0.66), uNight);
          upperRidgeTint = mix(upperRidgeTint, vec3(0.84, 0.64, 0.61), uSunset * 0.76);
          diffuseColor.rgb = mix(diffuseColor.rgb, upperRidgeTint, hillMask * highRidgeBand * (0.40 + slopeStrata * 0.14));
          diffuseColor.rgb *= 1.0 + (hGrain * 0.135 - slopeSteep * 0.18) * hillMask;
        }
        // 눈 날씨 초원·언덕 은은한 서리/설경 틴트 (한여름 짙은 초록을 톤 다운하고 유기적 눈결 베일 적용)
        if (uSnow > 0.005) {
          float sDrift1 = sin(vTerrainWorldPos.x * 0.19 + cos(vTerrainWorldPos.z * 0.37) * 1.6 - 1.2) * 0.5 + 0.5;
          float sDrift2 = cos(vTerrainWorldPos.x * 0.69 - vTerrainWorldPos.z * 0.54 + sin(vTerrainWorldPos.x * 0.53) * 1.6 + 0.7) * 0.5 + 0.5;
          // 지면에서 이미 읽은 붓결을 눈 입자로 재사용한다. 밉맵이 원경의 잔결을 자연스럽게 거른다.
          float grain = 0.0;
          #ifdef USE_MAP
            grain = clamp((sampledDiffuseColor.g - 0.83) * 4.0, -0.5, 0.5);
          #endif
          float sMicro = sin(vTerrainWorldPos.x * 1.48 + vTerrainWorldPos.z * 0.82 + sDrift2 * 3.0 + sDrift1 * 4.0) * 0.5 + 0.5;
          float snowPatch = smoothstep(0.23, 0.77, sDrift1 * 0.38 + sDrift2 * 0.36 + sMicro * 0.26 + grain * 0.14);
          float elevBoost = smoothstep(0.15, 2.2, vTerrainWorldPos.y) * 0.10;
          // 광장 돌바닥·시냇물 수변 경계까지 포근한 겨울 눈이 이어지도록 커버리지 확장 (uSnow=0 완전 불변)
          float plazaSoft = smoothstep(1.8, 5.0, length(vTerrainWorldPos.xz - vec2(0.0, -1.6)));
          float bankMask = smoothstep(-0.10, 0.14, vTerrainWorldPos.y + (sMicro - 0.5) * 0.09);
          float dampEdge = smoothstep(-0.14, 0.06, vTerrainWorldPos.y) * (1.0 - smoothstep(0.05, 0.24, vTerrainWorldPos.y));
          diffuseColor.rgb *= mix(1.0, 0.92 + sMicro * 0.06, dampEdge * 0.35);
          float snowCov = min(0.96, (mix(0.74, 0.94, snowPatch) + elevBoost) * mix(0.78, 1.0, plazaSoft) * bankMask);
          // 바람에 말린 눈턱은 푸른 골과 밝은 마루가 짝을 이루고, 노을 때만 윗면에 살구색이 번진다.
          float lip = smoothstep(0.39, 0.58, snowPatch);
          float hollow = smoothstep(0.12, 0.39, snowPatch) * (1.0 - lip);
          vec3 powder = mix(vec3(0.99, 0.99, 1.0), vec3(0.79, 0.88, 1.0), uNight);
          powder *= mix(vec3(1.0), vec3(1.0, 0.91, 0.86), uSunset);
          vec3 snowTint = mix(vec3(0.65, 0.78, 0.94), powder, 0.27 * snowPatch + 0.73 * lip);
          snowTint *= 1.0 + grain * 0.24 - hollow * 0.085;
          // 짙은 여름 초록의 과채도를 먼저 가라앉힌 뒤 달빛·주간 설경 베일을 합성 (야간 청녹 침강 해소)
          float tLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 cooledBase = mix(
            diffuseColor.rgb,
            vec3(tLuma) * mix(vec3(0.95, 0.98, 1.02), vec3(0.82, 0.88, 0.98), uNight),
            uSnow * mix(0.76, 0.86, uNight)
          );
          // 외곽 언덕 겨울 설선(snowline): 원경 수목 위로 서리 낀 침엽·청회 사면(y<34)에서 설선(y=26..56) 위 맑은 적설 봉우리로 점진 전이
          if (hillMask > 0.001) {
            float snowWave = (sDrift1 * 0.6 + sDrift2 * 0.4 - 0.5) * 9.0 + sin(hAng * 11.0) * 5.2;
            float snowlineT = smoothstep(26.0, 56.0, vTerrainWorldPos.y + snowWave);
            float gentleSlope = smoothstep(0.76, 0.96, vTerrainWorldNormal.y);
            float hillSnowCovDay = clamp(mix(0.14, 0.90, snowlineT) + gentleSlope * 0.09 * snowlineT, 0.12, 0.94);
            float hillSnowCovNight = clamp(mix(0.18, 0.90, snowlineT) + gentleSlope * 0.08 * snowlineT, 0.16, 0.94);
            float hillSnowCov = mix(hillSnowCovDay, hillSnowCovNight, uNight);
            snowCov = mix(snowCov, hillSnowCov, hillMask);
            vec3 winterFoothillDay = vec3(0.40, 0.55, 0.65);
            vec3 winterFoothillNight = vec3(0.18, 0.28, 0.44);
            vec3 winterFoothill = mix(winterFoothillDay, winterFoothillNight, uNight);
            cooledBase = mix(cooledBase, winterFoothill, hillMask * (1.0 - snowlineT) * 0.78);
            vec3 peakSnowDay = mix(vec3(0.88, 0.94, 0.98), vec3(0.97, 0.99, 1.00), snowlineT);
            vec3 peakSnowNight = mix(vec3(0.52, 0.65, 0.81), vec3(0.74, 0.84, 0.96), snowlineT);
            snowTint = mix(snowTint, mix(peakSnowDay, peakSnowNight, uNight), hillMask);
          }
          diffuseColor.rgb = mix(cooledBase, snowTint, snowCov * uSnow);
        }
        `,
      )
      .replace(
        "#include <fog_fragment>",
        /* glsl */ `
        #include <fog_fragment>
        // 176m 외곽 언덕 거리·고도 기반 3단 대기 원근 연무 (기슭 골짜기 안개 · 중턱 설선 명료도 · 상부 능선 하늘 동화)
        float outerDist = length(vTerrainWorldPos.xz);
        float outerT = smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_ATMO_END_RADIUS)}, outerDist);
        if (outerT > 0.001) {
          float valleyMist = smoothstep(22.0, 2.0, vTerrainWorldPos.y) * smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_VALLEY_MIST_END_RADIUS)}, outerDist);
          float crestVeil = smoothstep(40.0, 72.0, vTerrainWorldPos.y) * smoothstep(${worldGlslFloat(WORLD_RIM_MIST_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_RISE_END_RADIUS)}, outerDist);
          float midAtmo = outerT * mix(0.14, 0.11, uNight);
          float valleyAtmo = valleyMist * mix(0.18, 0.12, uNight);
          float crestAtmo = crestVeil * mix(0.22, 0.16, uNight);
          vec3 layeredAtmoColor = mix(uAtmoColor, uAtmoHighColor, clamp(crestVeil * 0.88, 0.0, 1.0));
          float atmoStrength = clamp(midAtmo + valleyAtmo + crestAtmo, 0.0, 0.36);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, layeredAtmoColor, atmoStrength);
        }
        `,
      );
  };
  const terrainMesh = new Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.matrixAutoUpdate = false;
  terrainMesh.updateMatrix();
  root.add(terrainMesh);

  // 2. 시냇물 & 연못 수면 메쉬 (|x| <= 172, S자 곡류 전체 커버 · 픽셀 단위 해석 수변 블렌딩)
  const brookGeo = new PlaneGeometry(WORLD_BROOK_PLANE_WIDTH, 56, WORLD_BROOK_PLANE_SEGMENTS_X, 28);
  brookGeo.rotateX(-Math.PI * 0.5);
  const brookWarmLightUniforms = Array.from({ length: BROOK_MAX_WARM_LIGHTS }, () => new Vector4(0, 0, 1, 0));
  const brookWarmLightCandidates: { readonly x: number; readonly z: number; readonly radius: number; readonly strength: number }[] = [];
  const brookWarmTopIdx = new Int32Array(BROOK_MAX_WARM_LIGHTS);
  const brookWarmTopDist2 = new Float64Array(BROOK_MAX_WARM_LIGHTS);
  const atmoDayColor = new Color(0xcbe6f2);
  const atmoSunsetColor = new Color(0xdf9f90);
  const atmoNightColor = new Color(0x162540);
  const atmoRainColor = new Color(0x8fa6ba);
  const atmoSnowDayColor = new Color(0xdceaf5);
  const atmoSnowNightColor = new Color(0x1d314f);
  const atmoHighDayColor = new Color(0xd8eef9);
  const atmoHighSunsetColor = new Color(0xebb09e);
  const atmoHighNightColor = new Color(0x1f3559);
  const atmoHighRainColor = new Color(0x9fb4c6);
  const atmoHighSnowDayColor = new Color(0xe3eff8);
  const atmoHighSnowNightColor = new Color(0x284066);
  const brookMat = new ShaderMaterial({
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
  });
  const brookMesh = new Mesh(brookGeo, brookMat);
  brookMesh.position.set(0, BROOK_WATER_Y, 14.5);
  root.add(brookMesh);

  // 2b. 연속 곡선 흙길 리본 공유 머티리얼 (동일 합집합 마스크 깊이 선패스 + EqualDepth 색 패스 → 교차로 이중 블렌딩 0)
  const roadDepthPrepassMat = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    depthFunc: LessEqualDepth,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: ROAD_RIBBON_VERTEX,
    fragmentShader: ROAD_RIBBON_DEPTH_FRAGMENT,
  }));
  const roadRibbonMat = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    depthFunc: EqualDepth,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: {
      uNight: { value: 0 },
      uSnow: meadowSnowUniform,
      uSunDir: { value: new Vector3(0.5, 0.85, 0.4) },
      uRoadGravel: { value: textures.villageGravelBump },
    },
    vertexShader: ROAD_RIBBON_VERTEX,
    fragmentShader: ROAD_RIBBON_FRAGMENT,
  }));

  // 3. 바람 따라 유유히 흘러가는 15개 비대칭 지브리 뭉게구름 (단일 InstancedMesh 1 draw call, 원형 회전 완전 제거)
  const unitGeos = getUnitGeometries();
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
  const totalCloudPuffs = driftingClouds.reduce((sum, c) => sum + c.puffs.length, 0);
  const cloudInst = new InstancedMesh(unitGeos.sphere, matCloud, totalCloudPuffs);
  cloudInst.instanceMatrix.setUsage(DynamicDrawUsage);
  cloudInst.frustumCulled = false;
  root.add(cloudInst);

  // 4. 풍차 날개 그룹 (공유 지오메트리 재사용)
  const windmillBlades = new Group();
  const bladeHubGeo = markSharedGeometry(new CylinderGeometry(0.22, 0.26, 0.42, 12));
  const bladeSparGeo = markSharedGeometry(new BoxGeometry(0.11, 2.35, 0.09));
  const bladeSailGeo = markSharedGeometry(new BoxGeometry(0.56, 1.78, 0.03));
  const bladeRibGeo = markSharedGeometry(new BoxGeometry(0.58, 0.045, 0.05));
  const rotorHub = new Mesh(bladeHubGeo, matBrass);
  rotorHub.rotation.x = Math.PI * 0.5;
  windmillBlades.add(rotorHub);
  for (let i = 0; i < 4; i += 1) {
    const armGroup = new Group();
    armGroup.rotation.z = (i * Math.PI) / 2;
    const spar = new Mesh(bladeSparGeo, matTimber);
    spar.position.y = 1.22;
    spar.castShadow = true;
    const sail = new Mesh(bladeSailGeo, matCanvas);
    sail.position.set(0.26, 1.38, 0.02);
    sail.castShadow = true;
    const rib1 = new Mesh(bladeRibGeo, matWood);
    rib1.position.set(0.26, 0.85, 0.02);
    const rib2 = new Mesh(bladeRibGeo, matWood);
    rib2.position.set(0.26, 1.38, 0.02);
    const rib3 = new Mesh(bladeRibGeo, matWood);
    rib3.position.set(0.26, 1.92, 0.02);
    armGroup.add(spar, sail, rib1, rib2, rib3);
    windmillBlades.add(armGroup);
  }

  // 굴뚝 연기 인스탠싱 풀 (중앙 길드 회관 + Tier 2~4 마을 굴뚝 전체 1 draw call, 0-GC)
  const MAX_SMOKE_PUFFS = 96;
  const smokeGeo = markSharedGeometry(new PlaneGeometry(0.74, 0.74));
  const smokeInstanced = new InstancedMesh(smokeGeo, matSmoke, MAX_SMOKE_PUFFS);
  smokeInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  smokeInstanced.frustumCulled = false;
  smokeInstanced.renderOrder = 3;
  smokeInstanced.count = 0;
  root.add(smokeInstanced);
  const smokePuffs: { phase: number; baseX: number; baseY: number; baseZ: number; scale: number; isGuildHall?: boolean }[] = [];

  // 구역 발전(Tier 상승) · 건축 양식 변경 시 황금 별빛 상승 + 파동 링 축하 연출 (0-GC, 2 draw calls)
  const MAX_UPGRADE_SPARKS = 48;
  const upgradeSparkGeo = markSharedGeometry(new OctahedronGeometry(0.16, 0));
  const upgradeSparkMat = new MeshBasicMaterial({
    color: 0xffe072,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const upgradeSparkInst = new InstancedMesh(upgradeSparkGeo, upgradeSparkMat, MAX_UPGRADE_SPARKS);
  upgradeSparkInst.instanceMatrix.setUsage(DynamicDrawUsage);
  upgradeSparkInst.frustumCulled = false;
  upgradeSparkInst.count = 0;
  root.add(upgradeSparkInst);

  const upgradeRingGeo = markSharedGeometry(new RingGeometry(0.76, 1.0, 32));
  upgradeRingGeo.rotateX(-Math.PI * 0.5);
  const upgradeRingMat = new MeshBasicMaterial({
    color: 0xffd966,
    transparent: true,
    opacity: 0,
    side: DoubleSide,
    depthWrite: false,
  });
  const upgradeRingMesh = new Mesh(upgradeRingGeo, upgradeRingMat);
  upgradeRingMesh.visible = false;
  root.add(upgradeRingMesh);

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
  const activeUpgradeSparks: UpgradeSpark[] = [];
  let upgradeRingState: { x: number; y: number; z: number; baseRadius: number; age: number; maxAge: number } | null = null;
  const prevDistrictVisuals = new Map<string, { tier: number; style: number }>();

  function triggerDistrictCelebration(x: number, y: number, z: number, radius: number): void {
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
    upgradeRingState = {
      x,
      y: y + 0.12,
      z,
      baseRadius: Math.max(1.8, radius * 0.85),
      age: 0,
      maxAge: 1.25,
    };
  }

  // 동적 애니메이션 인스턴스 풀 (깃발·모닥불 불꽃·Tier 5 크리스탈 등대·루틴 미니 풍차·실시간 상태 비콘)
  const MAX_ANIM_BANNERS = 256;
  const MAX_ANIM_FLAMES = 48;
  const MAX_ANIM_CRYSTALS = 48;
  const MAX_ROUTINE_WINDMILLS = 24;
  const MAX_STATUS_BEACONS = 64;

  // V-추가1: 경량 분할 천 메시(48 tris, 깃대 x=0 고정) + 공유 회화풍 천 셰이더(추가 draw call 0, 천막과 동일 프로그램 공유)
  const bannerInstGeo = markSharedGeometry(createFlagClothGeometry());
  const bannerInstanced = new InstancedMesh(bannerInstGeo, matBannerBase, MAX_ANIM_BANNERS);
  bannerInstanced.receiveShadow = true;
  bannerInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  bannerInstanced.frustumCulled = false;
  bannerInstanced.count = 0;
  root.add(bannerInstanced);

  // F1 구역 Git 펄스 호박빛 깃발 페넌트 풀 (씬 리빌드 없이 syncLiveVillageStates에서 즉시 반영, 기존 unitGeos·bannerInstGeo 재사용)
  const MAX_GIT_PULSE_POLES = 96;
  const MAX_GIT_PULSE_PENNANTS = 160;
  const gitPulsePoleInst = new InstancedMesh(unitGeos.cylinderTapered, matBrass, MAX_GIT_PULSE_POLES);
  gitPulsePoleInst.castShadow = true;
  gitPulsePoleInst.frustumCulled = false;
  gitPulsePoleInst.count = 0;
  gitPulsePoleInst.visible = false;
  const gitPulseFinialInst = new InstancedMesh(unitGeos.octahedron, matBrass, MAX_GIT_PULSE_POLES);
  gitPulseFinialInst.frustumCulled = false;
  gitPulseFinialInst.count = 0;
  gitPulseFinialInst.visible = false;
  const gitPulsePennantInst = new InstancedMesh(bannerInstGeo, matGitPulsePennant, MAX_GIT_PULSE_PENNANTS);
  gitPulsePennantInst.receiveShadow = true;
  gitPulsePennantInst.instanceMatrix.setUsage(DynamicDrawUsage);
  gitPulsePennantInst.frustumCulled = false;
  gitPulsePennantInst.count = 0;
  gitPulsePennantInst.visible = false;
  root.add(gitPulsePoleInst, gitPulseFinialInst, gitPulsePennantInst);
  const districtGitFlagAnchors = new Map<string, DistrictGitFlagAnchor>();
  let activeGitPulsePennants: ActiveGitPulsePennant[] = [];
  let activeGitPulseDistrictCount = 0;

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

  const EMBERS_PER_FLAME = 5;
  const flameOuterGeo = createCampfireFlameGeometry(0.42, 0.94, 16, 10);
  const flameCoreGeo = createCampfireFlameGeometry(0.24, 0.64, 12, 8);
  const flameCoalGeo = markSharedGeometry(new PlaneGeometry(1.26, 1.26));
  flameCoalGeo.rotateX(-Math.PI * 0.5);
  const flameEmberGeo = markSharedGeometry(new PlaneGeometry(0.11, 0.11));

  const flameOuterInst = new InstancedMesh(flameOuterGeo, matFlameOuter, MAX_ANIM_FLAMES);
  flameOuterInst.instanceMatrix.setUsage(DynamicDrawUsage);
  flameOuterInst.frustumCulled = false;
  flameOuterInst.renderOrder = 2;
  flameOuterInst.count = 0;
  const flameCoreInst = new InstancedMesh(flameCoreGeo, matFlameCore, MAX_ANIM_FLAMES);
  flameCoreInst.instanceMatrix.setUsage(DynamicDrawUsage);
  flameCoreInst.frustumCulled = false;
  flameCoreInst.renderOrder = 3;
  flameCoreInst.count = 0;
  const flameCoalInst = new InstancedMesh(flameCoalGeo, matFlameCoal, MAX_ANIM_FLAMES);
  flameCoalInst.frustumCulled = false;
  flameCoalInst.renderOrder = 1;
  flameCoalInst.count = 0;
  const flameEmberInst = new InstancedMesh(flameEmberGeo, matFlameEmber, MAX_ANIM_FLAMES * EMBERS_PER_FLAME);
  flameEmberInst.instanceMatrix.setUsage(DynamicDrawUsage);
  flameEmberInst.frustumCulled = false;
  flameEmberInst.renderOrder = 4;
  flameEmberInst.count = 0;
  root.add(flameCoalInst, flameOuterInst, flameCoreInst, flameEmberInst);

  const crystalInst = new InstancedMesh(unitGeos.octahedron, matCrystal, MAX_ANIM_CRYSTALS);
  crystalInst.instanceMatrix.setUsage(DynamicDrawUsage);
  crystalInst.frustumCulled = false;
  crystalInst.count = 0;
  const crystalRingInst = new InstancedMesh(unitGeos.torusXZ, matBrass, MAX_ANIM_CRYSTALS);
  crystalRingInst.instanceMatrix.setUsage(DynamicDrawUsage);
  crystalRingInst.frustumCulled = false;
  crystalRingInst.count = 0;
  root.add(crystalInst, crystalRingInst);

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

  const routineRotorGeo = createMiniWindmillRotorGeometry();
  const routineRotorInst = new InstancedMesh(routineRotorGeo, matCanvas, MAX_ROUTINE_WINDMILLS);
  routineRotorInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineRotorInst.frustumCulled = false;
  routineRotorInst.count = 0;

  // 루틴 실행 중 은은한 등불 오라(풍차 창·등불 글로우 + 지면 링) 및 확인 필요 알림 표식 (InstancedMesh 저비용, 낮/밤 공용 가독)
  const matRoutineLanternGlow = ownMat(new MeshBasicMaterial({
    color: 0xffc857,
    transparent: true,
    opacity: 0.54,
    depthWrite: false,
  }));
  const matRoutineGroundAura = ownMat(new MeshBasicMaterial({
    color: 0xf5b841,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  }));
  const matRoutineAttention = ownMat(new MeshBasicMaterial({
    color: 0xf59438,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  }));
  const routineLanternGlowInst = new InstancedMesh(unitGeos.sphere, matRoutineLanternGlow, MAX_ROUTINE_WINDMILLS);
  routineLanternGlowInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineLanternGlowInst.frustumCulled = false;
  routineLanternGlowInst.count = 0;
  const routineGroundAuraInst = new InstancedMesh(unitGeos.torusXZ, matRoutineGroundAura, MAX_ROUTINE_WINDMILLS);
  routineGroundAuraInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineGroundAuraInst.frustumCulled = false;
  routineGroundAuraInst.count = 0;
  const routineAttentionInst = new InstancedMesh(unitGeos.octahedron, matRoutineAttention, MAX_ROUTINE_WINDMILLS);
  routineAttentionInst.instanceMatrix.setUsage(DynamicDrawUsage);
  routineAttentionInst.frustumCulled = false;
  routineAttentionInst.count = 0;
  root.add(routineRotorInst, routineLanternGlowInst, routineGroundAuraInst, routineAttentionInst);

  // 경보·확인 필요 상태의 은은한 별빛 반딧불 표식 + 지면 오라 링 (평상시 작업 구역의 불투명 하늘색 다이아몬드 제거)
  const matStatusBeacon = ownMat(new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  }));
  const matStatusRing = ownMat(new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  }));
  const statusBeaconInst = new InstancedMesh(unitGeos.octahedron, matStatusBeacon, MAX_STATUS_BEACONS);
  statusBeaconInst.instanceMatrix.setUsage(DynamicDrawUsage);
  statusBeaconInst.frustumCulled = false;
  statusBeaconInst.count = 0;
  const statusRingInst = new InstancedMesh(unitGeos.torusXZ, matStatusRing, MAX_STATUS_BEACONS);
  statusRingInst.instanceMatrix.setUsage(DynamicDrawUsage);
  statusRingInst.frustumCulled = false;
  statusRingInst.count = 0;
  root.add(statusBeaconInst, statusRingInst);

  // 홀로그램 RTS 작전 깃발 풀 (씬 리빌드 없이 setDispatchFlags로 즉시 토글, 3 draw calls)
  const MAX_DISPATCH_FLAGS = 32;
  const dispatchPoleGeo = markSharedGeometry(new CylinderGeometry(0.055, 0.075, 2.75, 8));
  dispatchPoleGeo.translate(0, 1.375, 0);
  const dispatchPennantGeo = markSharedGeometry(createFlagClothGeometry(true).scale(1.22, 0.66, 1));
  const matDispatchPennant = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffe49e,
    emissiveIntensity: 0.72,
    roughness: 0.24,
    metalness: 0.14,
    transparent: true,
    opacity: 0.92,
    side: DoubleSide,
  }));
  const matDispatchHalo = ownMat(new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
  }));
  const dispatchPoleInst = new InstancedMesh(dispatchPoleGeo, matBrass, MAX_DISPATCH_FLAGS);
  dispatchPoleInst.instanceMatrix.setUsage(DynamicDrawUsage);
  dispatchPoleInst.frustumCulled = false;
  dispatchPoleInst.count = 0;
  const dispatchPennantInst = new InstancedMesh(dispatchPennantGeo, matDispatchPennant, MAX_DISPATCH_FLAGS);
  dispatchPennantInst.instanceMatrix.setUsage(DynamicDrawUsage);
  dispatchPennantInst.frustumCulled = false;
  dispatchPennantInst.count = 0;
  const dispatchHaloInst = new InstancedMesh(unitGeos.torusXZ, matDispatchHalo, MAX_DISPATCH_FLAGS);
  dispatchHaloInst.instanceMatrix.setUsage(DynamicDrawUsage);
  dispatchHaloInst.frustumCulled = false;
  dispatchHaloInst.count = 0;
  root.add(dispatchPoleInst, dispatchPennantInst, dispatchHaloInst);

  let activeDispatchFlags: {
    readonly x: number;
    readonly z: number;
    readonly groundY: number;
    readonly colorHex: number;
    readonly phase: number;
  }[] = [];

  // 제독 구역 메모 핀 풀 (메모가 있는 Theater 구역 상단에 은은하게 회전 부유, 씬 리빌드 0)
  const MAX_NOTE_PINS = 48;
  const notePinGeo = markSharedGeometry(foldedPaper(false));
  const matNotePin = ownMat(new MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.92,
    roughness: 0.24,
    metalness: 0.16,
  }));
  const notePinInst = new InstancedMesh(notePinGeo, matNotePin, MAX_NOTE_PINS);
  notePinInst.instanceMatrix.setUsage(DynamicDrawUsage);
  notePinInst.frustumCulled = false;
  notePinInst.count = 0;
  root.add(notePinInst);

  let activeNotePins: {
    readonly x: number;
    readonly z: number;
    readonly groundY: number;
    readonly phase: number;
  }[] = [];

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

  const holoTableBaseGeo = markSharedGeometry(turnedProfile(8, [
    [0.34, 0], [0.34, 0.073], [0.232, 0.138], [0.179, 0.415], [0.26, 0.475], [0.251, 0.54], [0, 0.54],
  ]));
  const holoRingGeo = markSharedGeometry(new PlaneGeometry(1.05, 1.05));
  holoRingGeo.rotateX(-Math.PI * 0.5);
  const matHoloRing = markSharedMaterial(new ShaderMaterial({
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
  }));

  const holoTableInst = new InstancedMesh(holoTableBaseGeo, matStone, MAX_HOLO_TABLES);
  holoTableInst.frustumCulled = false;
  holoTableInst.count = 0;
  let holoTablesVersion = 0;
  let lastHoloAuraColorVersion = -1;
  let lastHoloAuraHoveredId: string | undefined;
  let lastHoloAuraSelectedId: string | undefined;

  const holoRingInst = new InstancedMesh(holoRingGeo, matHoloRing, MAX_HOLO_TABLES);
  holoRingInst.instanceMatrix.setUsage(DynamicDrawUsage);
  holoRingInst.frustumCulled = false;
  holoRingInst.renderOrder = 4;
  holoRingInst.count = 0;

  const activeSmokeInst = new InstancedMesh(smokeGeo, matSmoke, MAX_ACTIVE_SMOKE);
  activeSmokeInst.instanceMatrix.setUsage(DynamicDrawUsage);
  activeSmokeInst.frustumCulled = false;
  activeSmokeInst.renderOrder = 3;
  activeSmokeInst.count = 0;
  root.add(holoTableInst, holoRingInst, activeSmokeInst);

  let activeHoloTables: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly colorHex: number;
    readonly phase: number;
    readonly isWorking: boolean;
    readonly districtId?: string | undefined;
  }[] = [];

  let activeChimneySmokes: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly phase: number;
  }[] = [];

  // 살아있는 초원 생태계: 파스텔 나비 16마리(butterfly.glb) + 시냇물 비단잉어 10마리(koi-fish.glb)
  let currentWeather: WorldWeatherMode = "clear";
  let rainStrength = 0;
  let snowStrength = 0;

  const ecosystemButterflyGroup = new Group();
  const ecosystemKoiGroup = new Group();
  root.add(ecosystemButterflyGroup, ecosystemKoiGroup);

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

  const butterflySeeds: readonly ButterflySeed[] = BUTTERFLY_ANCHORS.map(([ax, az], i) => ({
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
  }));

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

  interface DynamicGlbInstancedLayer {
    readonly mesh: InstancedMesh;
    readonly baseLocalMat: Matrix4;
  }
  const butterflyLayers: DynamicGlbInstancedLayer[] = [];
  const koiLayers: DynamicGlbInstancedLayer[] = [];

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

  let animatedBanners: AnimatedBanner[] = [];
  let animatedFlames: AnimatedFlame[] = [];
  let animatedCrystals: AnimatedCrystal[] = [];
  let animatedRoutineWindmills: AnimatedRoutineWindmill[] = [];
  let animatedStatusBeacons: AnimatedStatusBeacon[] = [];
  let liveWorkshopEmitters: LiveWorkshopEmitter[] = [];
  const workingVillageIds = new Set<string>();

  // 중앙 광장 3D 퀘스트 게시판 상단 긴급 알림 크리스탈/링 (씬 리빌드 없이 즉시 토글)
  const matQuestAlertCrystal = ownMat(new MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.45,
    roughness: 0.20,
    metalness: 0.15,
  }));
  const matQuestAlertRing = ownMat(new MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  }));
  const questAlertGroup = new Group();
  const questAlertGeo = markSharedGeometry(turnedProfile(6, [
    [0, -0.5], [0.5, 0.03], [0.367, 0.333], [0, 0.5],
  ]).toNonIndexed());
  questAlertGeo.computeVertexNormals();
  const questAlertCrystal = new Mesh(questAlertGeo, matQuestAlertCrystal);
  questAlertCrystal.scale.set(0.36, 0.58, 0.36);
  const questAlertRing = new Mesh(unitGeos.torusXZ, matQuestAlertRing);
  questAlertRing.scale.set(0.95, 0.45, 0.95);
  questAlertGroup.add(questAlertCrystal, questAlertRing);
  questAlertGroup.visible = false;
  root.add(questAlertGroup);
  let questBoardUrgentCount = 0;
  let questBoardBaseY = 0.36;

  // 중앙 광장 「함대 소집 종 (Parade Bell)」 동적 회전 청동 종 (공유 지오메트리 + 부드러운 진자 감쇠)
  const paradeBellMountGroup = new Group();
  const paradeBellSwingPivot = new Group();
  // 종 어깨와 허리를 한 번에 주조하고, 안쪽으로 말린 입술 아래로 추를 드러낸다.
  const bellBodyGeo = markSharedGeometry(turnedProfile(16, [
    [0.35, -0.47], [0.25, -0.39], [0.19, -0.23], [0.175, -0.12],
    [0.15, -0.052], [0.075, -0.005], [0.066, 0.085], [0, 0.09],
  ]));
  const bellRimGeo = markSharedGeometry(turnedProfile(16, [
    [0.29, 0.035], [0.33, -0.04], [0.38, -0.035], [0.37, 0.006], [0.31, 0.052],
  ]));
  const bellClapperGeo = markSharedGeometry(new SphereGeometry(0.085, 8, 6));
  const bellRopeGeo = markSharedGeometry(new CylinderGeometry(0.018, 0.018, 0.88, 8));
  const bellTasselGeo = markSharedGeometry(new SphereGeometry(0.055, 8, 6));
  const matBellRope = ownMat(new MeshStandardMaterial({ color: 0xe6d2a2, roughness: 0.86 }));
  const matBronzeBell = ownMat(new MeshStandardMaterial({
    color: 0xf5c542,
    emissive: 0xd97706,
    emissiveIntensity: 0.24,
    roughness: 0.24,
    metalness: 0.78,
  }));
  const bellBody = new Mesh(bellBodyGeo, matBronzeBell);
  bellBody.castShadow = true;
  const bellRim = new Mesh(bellRimGeo, matBrass);
  bellRim.position.y = -0.49;
  const bellClapper = new Mesh(bellClapperGeo, matIron);
  bellClapper.position.y = -0.54;
  const bellRope = new Mesh(bellRopeGeo, matBellRope);
  bellRope.position.set(0.26, -0.56, 0.08);
  const bellTassel = new Mesh(bellTasselGeo, matBronzeBell);
  bellTassel.position.set(0.26, -1.02, 0.08);
  paradeBellSwingPivot.add(bellBody, bellRim, bellClapper, bellRope, bellTassel);
  paradeBellMountGroup.add(paradeBellSwingPivot);
  root.add(paradeBellMountGroup);
  let paradeBellRingRemaining = 0;
  let paradeBellRingAge = 0;

  // 중앙 광장 「함대 우체통 (Fleet Mailbox)」 동적 회전 빨간 깃발 + 미확인 황금 편지/스파클
  const mailboxAnimGroup = new Group();
  const mailboxFlagPivot = new Group();
  mailboxFlagPivot.position.set(0.28, 1.06, 0.04);
  const mailboxSignalGeo = markSharedGeometry(mailboxSignal());
  const mailboxEnvelopeGeo = markSharedGeometry(foldedPaper(true));
  const mailboxSealGeo = markSharedGeometry(turnedProfile(8, [
    [0.04, -0.009], [0.047, 0], [0.038, 0.016], [0.03, 0.011], [0, 0.014],
  ]).rotateX(Math.PI / 2));
  const mailboxSparkGeo = markSharedGeometry(new SphereGeometry(0.042, 6, 5));
  const matMailboxFlag = ownMat(new MeshStandardMaterial({
    color: 0xe63946,
    emissive: 0xdc2626,
    emissiveIntensity: 0.18,
    roughness: 0.42,
    metalness: 0.08,
  }));
  const matMailboxEnvelope = ownMat(new MeshStandardMaterial({
    color: 0xfef3c7,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.55,
    roughness: 0.36,
    metalness: 0.12,
  }));
  const matMailboxSpark = ownMat(new MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.9,
    blending: AdditiveBlending,
    depthWrite: false,
  }));
  mailboxFlagPivot.add(new Mesh(mailboxSignalGeo, matMailboxFlag));
  mailboxFlagPivot.rotation.x = Math.PI * 0.46;
  mailboxAnimGroup.add(mailboxFlagPivot);

  const mailboxUnreadGroup = new Group();
  mailboxUnreadGroup.visible = false;
  const mailboxEnvelopeMesh = new Mesh(mailboxEnvelopeGeo, matMailboxEnvelope);
  const mailboxSealMesh = new Mesh(mailboxSealGeo, matMailboxFlag);
  mailboxSealMesh.position.set(0, 0, 0.038);
  const mailboxEnvelopeWrap = new Group();
  mailboxEnvelopeWrap.add(mailboxEnvelopeMesh, mailboxSealMesh);
  mailboxUnreadGroup.add(mailboxEnvelopeWrap);
  const mailboxSparks: Mesh[] = [];
  for (let i = 0; i < 3; i += 1) {
    const sp = new Mesh(mailboxSparkGeo, matMailboxSpark);
    mailboxUnreadGroup.add(sp);
    mailboxSparks.push(sp);
  }
  mailboxAnimGroup.add(mailboxUnreadGroup);
  root.add(mailboxAnimGroup);
  let mailboxHasUnread = false;
  let mailboxFlagAngle = Math.PI * 0.46;

  // 중앙 광장 「별빛 연못 (Starlight Pond)」 방생 물고기·해파리·별조개·유리병 0-GC 풀 (최대 8종)
  const MAX_POND_FISH = 8;
  const pondFishGroup = new Group();
  pondFishGroup.visible = false;
  root.add(pondFishGroup);
  let pondWaterSurfaceY = 0.24;

  const pondFishBodyGeo = markSharedGeometry(new SphereGeometry(0.11, 10, 8));
  const pondFishTailGeo = markSharedGeometry(new ConeGeometry(0.068, 0.16, 4));
  const pondJellyBellGeo = markSharedGeometry(new SphereGeometry(0.125, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.58));
  const pondJellyTendrilGeo = markSharedGeometry(new CylinderGeometry(0.01, 0.005, 0.22, 5));
  pondJellyTendrilGeo.translate(0, -0.11, 0);
  const pondShellGeo = markSharedGeometry(buildStarShellGeometry(0.13, 0.048));
  sculptAquaticFauna(pondFishBodyGeo, "fish");
  sculptAquaticFauna(pondJellyBellGeo, "jelly");
  paintAquaticGeometry(pondFishTailGeo, 0xf79c79, 0xfffbe1, (p) => p.y > 0 ? 1 : 0);
  paintAquaticGeometry(pondJellyTendrilGeo, 0x9584ea, 0xfffaff, (p) => -p.y / 0.22);
  const pondBottleGeo = markSharedGeometry(turnedProfile(8, [
    [0, -0.11], [0.064, -0.11], [0.072, -0.085], [0.067, 0.044], [0.035, 0.081],
    [0.034, 0.098], [0.043, 0.105], [0.04, 0.119], [0.027, 0.119],
  ]));
  const pondBottleCorkGeo = markSharedGeometry(new CylinderGeometry(0.032, 0.028, 0.055, 6));
  const pondRippleGeo = markSharedGeometry(new RingGeometry(0.16, 0.24, 24));
  pondRippleGeo.rotateX(-Math.PI * 0.5);
  paintWaterRipple(pondRippleGeo);

  const POND_SPECIES_VISUALS: Readonly<Record<string, { readonly kind: "fish" | "jelly" | "shell" | "bottle"; readonly hex: number; readonly finHex: number; readonly scale: number }>> = {
    meadow_minnow: { kind: "fish", hex: 0x38bdf8, finHex: 0xe0f2fe, scale: 0.92 },
    cherry_loach: { kind: "fish", hex: 0xf472b6, finHex: 0xfce7f3, scale: 0.96 },
    golden_koi: { kind: "fish", hex: 0xfbbf24, finHex: 0xfef08a, scale: 1.18 },
    starlight_trout: { kind: "fish", hex: 0x60a5fa, finHex: 0xfef08a, scale: 1.06 },
    rainbow_carp: { kind: "fish", hex: 0x34d399, finHex: 0xfde047, scale: 1.24 },
    moon_jelly: { kind: "jelly", hex: 0xc084fc, finHex: 0xf5d0fe, scale: 1.0 },
    star_shell: { kind: "shell", hex: 0xfcd34d, finHex: 0xfffbeb, scale: 1.0 },
    message_bottle: { kind: "bottle", hex: 0x6ee7b7, finHex: 0xfef3c7, scale: 1.0 },
  };

  interface PondFishSlot {
    readonly root: Group;
    readonly fishWrap: Group;
    readonly fishTailPivot: Group;
    readonly fishMat: MeshStandardMaterial;
    readonly finMat: MeshStandardMaterial;
    readonly jellyWrap: Group;
    readonly shellWrap: Group;
    readonly bottleWrap: Group;
    kind: "fish" | "jelly" | "shell" | "bottle";
    isRainbow: boolean;
    readonly phase: number;
    readonly speed: number;
    readonly radiusX: number;
    readonly radiusZ: number;
    readonly depthOffset: number;
  }

  const pondJellyMat = ownMat(new MeshStandardMaterial({
    vertexColors: true,
    color: 0xefdafe,
    emissive: 0x9333ea,
    emissiveIntensity: 0.72,
    roughness: 0.22,
    transparent: true,
    opacity: 0.78,
    side: DoubleSide,
  }));
  const pondShellMat = ownMat(new MeshStandardMaterial({
    vertexColors: true,
    color: 0xffdf85,
    emissive: 0xd97706,
    emissiveIntensity: 0.42,
    roughness: 0.28,
    metalness: 0.24,
  }));
  const pondBottleMat = ownMat(new MeshStandardMaterial({
    color: 0x6ee7b7,
    emissive: 0x059669,
    emissiveIntensity: 0.45,
    roughness: 0.16,
    transparent: true,
    opacity: 0.72,
  }));
  const pondCorkMat = ownMat(new MeshStandardMaterial({ color: 0xb47843, roughness: 0.84 }));

  const pondSlots: PondFishSlot[] = [];
  for (let i = 0; i < MAX_POND_FISH; i += 1) {
    const slotRoot = new Group();
    slotRoot.visible = false;

    const fishMat = ownMat(new MeshStandardMaterial({
      vertexColors: true,
      color: 0x38bdf8,
      emissive: 0x0c4a6e,
      emissiveIntensity: 0.34,
      roughness: 0.28,
      metalness: 0.14,
    }));
    const finMat = ownMat(new MeshStandardMaterial({
      vertexColors: true,
      color: 0xfef08a,
      emissive: 0x78350f,
      emissiveIntensity: 0.24,
      roughness: 0.34,
    }));

    const fishWrap = new Group();
    const fBody = new Mesh(pondFishBodyGeo, fishMat);
    fBody.scale.set(0.58, 0.74, 1.52);
    fishWrap.add(fBody);
    const fDorsal = new Mesh(pondFishTailGeo, finMat);
    fDorsal.position.set(0, 0.095, -0.02);
    fDorsal.rotation.x = -0.62;
    fDorsal.scale.set(0.38, 0.76, 0.9);
    fishWrap.add(fDorsal);
    const fishTailPivot = new Group();
    fishTailPivot.position.set(0, 0, -0.16);
    const fTail = new Mesh(pondFishTailGeo, finMat);
    fTail.position.set(0, 0, -0.06);
    fTail.rotation.x = -Math.PI * 0.5;
    fTail.scale.set(0.32, 0.95, 0.82);
    fishTailPivot.add(fTail);
    fishWrap.add(fishTailPivot);
    slotRoot.add(fishWrap);

    const jellyWrap = new Group();
    jellyWrap.visible = false;
    const jBell = new Mesh(pondJellyBellGeo, pondJellyMat);
    jellyWrap.add(jBell);
    for (let t = 0; t < 3; t += 1) {
      const a = (t / 3) * Math.PI * 2;
      const jt = new Mesh(pondJellyTendrilGeo, pondJellyMat);
      jt.position.set(Math.cos(a) * 0.055, -0.01, Math.sin(a) * 0.055);
      jellyWrap.add(jt);
    }
    slotRoot.add(jellyWrap);

    const shellWrap = new Group();
    shellWrap.visible = false;
    const shLower = new Mesh(pondShellGeo, pondShellMat);
    shLower.rotation.x = 0.2;
    const shUpper = new Mesh(pondShellGeo, pondShellMat);
    shUpper.position.set(0, 0.055, -0.03);
    shUpper.rotation.x = -0.78;
    const shPearl = new Mesh(mailboxSparkGeo, matMailboxEnvelope);
    shPearl.position.set(0, 0.02, 0.01);
    shellWrap.add(shLower, shUpper, shPearl);
    slotRoot.add(shellWrap);

    const bottleWrap = new Group();
    bottleWrap.visible = false;
    const bBody = new Mesh(pondBottleGeo, pondBottleMat);
    const bCork = new Mesh(pondBottleCorkGeo, pondCorkMat);
    bCork.position.y = 0.13;
    const bScroll = new Mesh(pondBottleCorkGeo, matMailboxEnvelope);
    bScroll.scale.set(0.95, 2.2, 0.95);
    bottleWrap.add(bBody, bCork, bScroll);
    bottleWrap.rotation.z = 0.72;
    slotRoot.add(bottleWrap);

    pondFishGroup.add(slotRoot);
    pondSlots.push({
      root: slotRoot,
      fishWrap,
      fishTailPivot,
      fishMat,
      finMat,
      jellyWrap,
      shellWrap,
      bottleWrap,
      kind: "fish",
      isRainbow: false,
      phase: i * 1.17 + 0.35,
      speed: 0.48 + (i % 4) * 0.11,
      radiusX: 0.62 + (i % 3) * 0.24,
      radiusZ: 0.56 + ((i + 1) % 3) * 0.22,
      depthOffset: -0.035 - (i % 3) * 0.022,
    });
  }

  const pondRippleMeshes: Mesh<RingGeometry, MeshBasicMaterial>[] = [];
  for (let i = 0; i < 2; i += 1) {
    // 두 파문의 위상이 반 주기씩 달라 각자 번질 때 서서히 사라지도록 한다.
    const rm = new Mesh(pondRippleGeo, ownMat(new MeshBasicMaterial({
      color: 0xc6edff,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      side: DoubleSide,
      blending: AdditiveBlending,
      depthWrite: false,
    })));
    rm.renderOrder = 5;
    pondFishGroup.add(rm);
    pondRippleMeshes.push(rm);
  }
  let activePondCount = 0;
  const pondRainbowColorScratch = new Color();

  // 살아있는 초원 생태계 3: 시냇물 오리 가족 (어미 하얀 오리 1 + 노란 아기 오리 3, 0-GC)
  const duckFamilyGroup = new Group();
  root.add(duckFamilyGroup);
  const duckBodyGeo = markSharedGeometry(new SphereGeometry(0.18, 10, 8));
  const duckHeadGeo = markSharedGeometry(new SphereGeometry(0.115, 9, 7));
  const duckBeakGeo = markSharedGeometry(new ConeGeometry(0.048, 0.11, 6));
  duckBeakGeo.rotateX(Math.PI * 0.5);
  const duckWingGeo = markSharedGeometry(new SphereGeometry(0.11, 8, 6));
  const duckEyeGeo = markSharedGeometry(new SphereGeometry(0.022, 6, 5));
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
  const matDuckWhite = ownMat(new MeshStandardMaterial({ vertexColors: true, color: 0xfffef8, roughness: 0.55 }));
  const matDucklingYellow = ownMat(new MeshStandardMaterial({ vertexColors: true, color: 0xffe663, roughness: 0.52 }));
  const matDuckBeak = ownMat(new MeshStandardMaterial({ vertexColors: true, color: 0xff9225, roughness: 0.45 }));
  const matDuckEye = ownMat(new MeshBasicMaterial({ vertexColors: true }));
  const matDuckWake = ownMat(new MeshBasicMaterial({
    color: 0xe0f2fe,
    vertexColors: true,
    transparent: true,
    opacity: 0.44,
    side: DoubleSide,
    blending: AdditiveBlending,
    depthWrite: false,
  }));

  interface DuckActor {
    readonly group: Group;
    readonly headPivot: Group;
    readonly wakeMesh: Mesh;
    readonly lagDist: number;
    readonly bobPhase: number;
  }

  const duckActors: DuckActor[] = [];
  const DUCK_SPECS: readonly { readonly scale: number; readonly lagDist: number; readonly isMother: boolean }[] = [
    { scale: 1.0, lagDist: 0, isMother: true },
    { scale: 0.56, lagDist: 0.72, isMother: false },
    { scale: 0.52, lagDist: 1.32, isMother: false },
    { scale: 0.50, lagDist: 1.90, isMother: false },
  ];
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
  const skyBirdsGroup = new Group();
  root.add(skyBirdsGroup);
  // 가슴에서 꼬리까지 가늘어지는 몸통, 위로 살짝 꺾인 후퇴익. 날갯짓 축은 어깨에 둔다.
  const birdBodyGeo = markSharedGeometry(new SphereGeometry(1, 6, 2));
  birdBodyGeo.scale(0.108, 0.34, 0.096);
  birdBodyGeo.rotateX(Math.PI * 0.5);
  const birdWingGeo = markSharedGeometry(new BoxGeometry(0.62, 0.028, 0.24));
  birdWingGeo.translate(0.31, 0, 0);
  const wingPos = birdWingGeo.getAttribute("position");
  for (let i = 0; i < wingPos.count; i++) {
    if (wingPos.getX(i) > 0.3) {
      wingPos.setXYZ(i, 0.64, wingPos.getY(i) + 0.09, wingPos.getZ(i) * 0.26 - 0.17);
    }
  }
  birdWingGeo.computeVertexNormals();
  const matSkyBird = ownMat(new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xe2e8f0,
    emissiveIntensity: 0.26,
    roughness: 0.48,
  }));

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

  const skyBirds: SkyBirdActor[] = [];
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

  // 살아있는 초원 생태계 5: 바이옴별 국지 낙화·단풍·눈송이·민들레 단일 InstancedMesh (280개, 1 draw call, 부드러운 알파 꽃잎 스프라이트)
  const MAX_BIOME_PARTICLES = 280;
  const biomePetalTex = (() => {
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
  })();
  const biomeParticleGeo = markSharedGeometry((() => {
    const g = new PlaneGeometry(0.16, 0.16, 2, 2);
    const pos = g.getAttribute("position");
    for (let i = 0; i < pos.count; i += 1) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      pos.setZ(i, (px * px * 1.4 + py * py * 0.9) - 0.008);
    }
    pos.needsUpdate = true;
    return g;
  })());
  const biomeParticleMat = ownMat(new MeshBasicMaterial({
    color: 0xffffff,
    map: biomePetalTex,
    transparent: true,
    opacity: 0.92,
    alphaTest: 0.02,
    side: DoubleSide,
    depthWrite: false,
  }));
  const biomeParticleInst = new InstancedMesh(biomeParticleGeo, biomeParticleMat, MAX_BIOME_PARTICLES);
  biomeParticleInst.instanceMatrix.setUsage(DynamicDrawUsage);
  biomeParticleInst.frustumCulled = false;
  biomeParticleInst.count = 0;
  root.add(biomeParticleInst);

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

  const biomeParticleSlots: BiomeParticleSlot[] = Array.from({ length: MAX_BIOME_PARTICLES }, (_, i) => ({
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
  let activeBiomeParticleCount = 0;

  const BIOME_PARTICLE_PALETTES = {
    sakura: [0xfbcfe8, 0xf9a8d4, 0xfda4af, 0xfff1f2],
    autumn: [0xdc2626, 0xea580c, 0xf59e0b, 0xfbbf24],
    snow: [0xffffff, 0xf0f9ff, 0xe0f2fe, 0xbae6fd],
    meadow: [0xfef9c3, 0xfde68a, 0xfffbeb, 0xd9f99d],
  } as const;
  const biomeParticleColorScratch = new Color();

  function resolveBiomeParticleKind(biome: string): "sakura" | "autumn" | "snow" | "meadow" {
    if (biome === "sakura" || biome === "blossom") return "sakura";
    if (biome === "autumn") return "autumn";
    if (biome === "citadel" || biome === "snow") return "snow";
    return "meadow";
  }

  function syncVillageBiomeParticlesInternal(villages: readonly VillageBiomeParticleTarget[]): void {
    if (villages.length === 0) {
      activeBiomeParticleCount = 0;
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
          const matched = currentVillages.find((cv) => Math.hypot(cv.x - v.x, cv.z - v.z) < 0.5);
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
    activeBiomeParticleCount = count;
    biomeParticleInst.count = count;
    if (biomeParticleInst.instanceColor) biomeParticleInst.instanceColor.needsUpdate = true;
  }

  // 구역 호버/선택 따뜻한 별빛 반딧불 오라 (비호버 시 완전히 사라지고 호버·선택 시 부드럽게 피어오름, 0-GC)
  const DISTRICT_FIREFLY_AURA_FRAGMENT = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform vec3 uColor;
uniform float uTime;
uniform float uSelected;
uniform float uOpacity;

void main() {
  if (uOpacity <= 0.004) discard;
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float breath = 0.88 + 0.12 * sin(uTime * (uSelected > 0.5 ? 2.4 : 1.9));
  // 부드러운 외곽 별빛 페더 링 (날카로운 SF 점선·코너 브래킷 제거)
  float outerHalo = exp(-pow((r - 0.84) / 0.10, 2.0)) * (1.0 - smoothstep(0.92, 1.0, r));
  float innerGlow = uSelected * exp(-pow((r - 0.66) / 0.09, 2.0)) * 0.42;
  float softWash = smoothstep(0.94, 0.12, r) * mix(0.08, 0.14, uSelected);

  // 둘레를 천천히 감도는 따뜻한 별빛 반딧불 입자 6알
  float fireflies = 0.0;
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float ang = uTime * (0.42 + uSelected * 0.14) + fi * 1.0471975;
    float rad = 0.83 + 0.04 * sin(uTime * 1.4 + fi * 1.7);
    vec2 fp = vec2(cos(ang), sin(ang)) * rad;
    float d = length(p - fp);
    float twinkle = 0.58 + 0.42 * sin(uTime * 2.8 + fi * 2.1);
    fireflies += exp(-d * d * 125.0) * twinkle;
  }

  vec3 warmStar = vec3(0.98, 0.84, 0.46);
  vec3 honeyLight = vec3(1.0, 0.95, 0.78);
  vec3 baseCol = mix(warmStar, uColor, 0.26);
  vec3 col = mix(baseCol, honeyLight, clamp(outerHalo * 0.34 + fireflies * 0.62, 0.0, 0.85));

  float rawAlpha = (outerHalo * mix(0.38, 0.52, uSelected) + innerGlow + softWash + fireflies * 0.56) * breath;
  float alpha = clamp(rawAlpha * uOpacity, 0.0, mix(0.46, 0.58, uSelected));
  if (alpha < 0.008) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

  const highlightGeo = new PlaneGeometry(2, 2);
  highlightGeo.rotateX(-Math.PI * 0.5);
  const hoverHighlightMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    uniforms: {
      uColor: { value: new Color(0xf6cf65) },
      uTime: { value: 0 },
      uSelected: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: HIGHLIGHT_VERTEX,
    fragmentShader: DISTRICT_FIREFLY_AURA_FRAGMENT,
  });
  const selectedHighlightMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    uniforms: {
      uColor: { value: new Color(0xfbbf24) },
      uTime: { value: 0 },
      uSelected: { value: 1 },
      uOpacity: { value: 1 },
    },
    vertexShader: HIGHLIGHT_VERTEX,
    fragmentShader: DISTRICT_FIREFLY_AURA_FRAGMENT,
  });
  const hoverAuraGeo = markSharedGeometry(new CylinderGeometry(0.96, 1.04, 0.38, 24, 1, true));
  hoverAuraGeo.translate(0, 0.19, 0);
  const hoverAuraMat = ownMat(new MeshBasicMaterial({
    color: 0xf6d47a,
    transparent: true,
    opacity: 0,
    blending: NormalBlending,
    side: DoubleSide,
    depthWrite: false,
  }));
  const hoverHighlightMesh = new Mesh(highlightGeo, hoverHighlightMat);
  hoverHighlightMesh.visible = false;
  hoverHighlightMesh.renderOrder = 3;
  const hoverAuraMesh = new Mesh(hoverAuraGeo, hoverAuraMat);
  hoverAuraMesh.visible = false;
  hoverAuraMesh.renderOrder = 3;
  const selectedHighlightMesh = new Mesh(highlightGeo, selectedHighlightMat);
  selectedHighlightMesh.visible = false;
  selectedHighlightMesh.renderOrder = 4;
  root.add(hoverHighlightMesh, hoverAuraMesh, selectedHighlightMesh);
  let hoverFadeAlpha = 0;
  let hoverDisplayedDistrict: WorldDistrictSpec | null = null;

  // 5. GPU 바람 파동(Wind Gust) 8×8 프러스텀 컬링 청크 인스탄싱 풀잎(28,000개, 12-tri 2단 곡선 터프트) & 6×6 청크 들꽃(5,400개) & 야간 반딧불이(128개)
  const GRASS_CHUNK_GRID = WORLD_GRASS_CHUNK_GRID;
  const GRASS_CHUNK_COUNT = GRASS_CHUNK_GRID * GRASS_CHUNK_GRID;
  const MAX_GRASS = WORLD_MAX_GRASS;
  const MAX_GRASS_PER_CHUNK = WORLD_MAX_GRASS_PER_CHUNK;
  const FLOWER_CHUNK_GRID = WORLD_FLOWER_CHUNK_GRID;
  const FLOWER_CHUNK_COUNT = FLOWER_CHUNK_GRID * FLOWER_CHUNK_GRID;
  const MAX_FLOWERS = WORLD_MAX_FLOWERS;
  const MAX_FLOWERS_PER_CHUNK = WORLD_MAX_FLOWERS_PER_CHUNK;
  const MAX_FIREFLIES = WORLD_MAX_FIREFLIES;

  function createGrassTuftGeometry(): BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const bladeData: number[] = [];
    const indices: number[] = [];
    // 잎끝 x·높이·z, 반폭, 밑동 방향, 잎허리 비틀림. 바깥 잎은 낮게 젖히고 속잎은 길게 세운다.
    const blades = [
      [-0.24, 0.24, -0.08, 0.053, -0.62, 0.44],
      [-0.11, 0.41, 0.15, 0.044, 0.76, -0.35],
      [0.04, 0.50, -0.04, 0.047, -0.28, 0.52],
      [0.16, 0.36, 0.13, 0.052, -1.08, -0.42],
      [0.23, 0.21, -0.12, 0.057, 0.48, 0.38],
      [-0.05, 0.32, -0.21, 0.040, 1.32, -0.56],
    ] as const;
    for (const [tipX, tipY, tipZ, halfW, yaw, twist] of blades) {
      const first = positions.length / 3;
      // 밑동과 허리의 양쪽 모서리가 법선을 달리 받아, 정면에서도 접힌 잎의 빛과 그늘이 갈린다.
      for (const h of [0, 0.62]) {
        const angle = yaw + (h === 0 ? 0 : twist);
        const dx = Math.cos(angle);
        const dz = Math.sin(angle);
        const spread = h === 0 ? 0.23 : 0.49;
        const width = h === 0 ? halfW : halfW * 0.68;
        for (const side of [-1, 1]) {
          positions.push(tipX * spread + side * dx * width, tipY * h, tipZ * spread + side * dz * width);
          normals.push(side * dx * 0.32, 1, side * dz * 0.32);
          bladeData.push(h, twist);
        }
      }
      positions.push(tipX, tipY, tipZ);
      normals.push(tipX, 1, tipZ);
      bladeData.push(1, twist);
      // 잎마다 정점 5개를 공유하며 기존 3삼각형을 유지한다.
      indices.push(first, first + 1, first + 3, first, first + 3, first + 2, first + 2, first + 3, first + 4);
    }
    const geo = new BufferGeometry();
    geo.setIndex(indices);
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
    geo.setAttribute("aBlade", new BufferAttribute(new Float32Array(bladeData), 2));
    geo.computeBoundingSphere();
    return geo;
  }

  const grassBladeGeo = createGrassTuftGeometry();
  const grassMat = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.84,
    metalness: 0.0,
    side: DoubleSide,
  });
  grassMat.customProgramCacheKey = () => "the-world-grass-v5";
  grassMat.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uCustClearSeg"] = customizerClearSegUniform;
    shader.uniforms["uCustClearActive"] = customizerClearActiveUniform;
    shader.vertexShader = /* glsl */ `
      attribute vec2 aBlade;
      uniform float uWindTime;
      uniform float uSnow;
      uniform vec4 uCustClearSeg;
      uniform float uCustClearActive;
      varying float vBladeH;
      varying float vGust;
    ` + shader.vertexShader.replace(
      "#include <begin_vertex>",
      /* glsl */ `
      #include <begin_vertex>
      vBladeH = aBlade.x;
      vGust = 0.0;
      if (uSnow > 0.005) {
        // 눈에 눌려 차분히 가라앉은 설원 풀 포기 실루엣 (맑음·비 uSnow=0 완전 불변)
        transformed.y *= mix(1.0, 0.42, uSnow);
      }
      #ifdef USE_INSTANCING
        vec3 instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        // 초원 전역을 대각선으로 훑고 지나가는 지브리풍 바람 파동(wind gust wave)
        float gustWave = sin(uWindTime * 1.15 - instPos.x * 0.085 - instPos.z * 0.065) * 0.5 + 0.5;
        float gust = smoothstep(0.28, 0.96, gustWave);
        vGust = gust;
        // 포기마다 무작위로 회전한 로컬 축에 같은 월드 바람을 투영한다. 잎끝만 조금씩 뒤늦게 따라온다.
        vec2 wind = vec2(0.8, 0.6);
        vec2 localWind = normalize(vec2(dot(instanceMatrix[0].xz, wind), dot(instanceMatrix[2].xz, wind)));
        float flutter = sin(uWindTime * 2.6 - dot(instPos.xz, wind) * 0.74 + aBlade.y - vBladeH * 0.65);
        float sway = 0.06 + gust * 0.32 + flutter * 0.12;
        float bend = position.y * vBladeH * mix(1.0, 0.25, uSnow);
        transformed.xz += localWind * (sway * bend);
        transformed.y -= 0.5 * sway * sway * bend;
        if (uCustClearActive > 0.005) {
          vec2 subjXZ = uCustClearSeg.xy;
          vec2 camXZ = uCustClearSeg.zw;
          vec2 seg = camXZ - subjXZ;
          float segLenSq = max(0.0001, dot(seg, seg));
          float projT = clamp(dot(instPos.xz - subjXZ, seg) / segLenSq, 0.0, 1.35);
          vec2 closest = subjXZ + seg * projT;
          float dCorridor = length(instPos.xz - closest);
          float dSubj = length(instPos.xz - subjXZ);
          float clearMask = max(smoothstep(1.45, 0.78, dCorridor), smoothstep(1.22, 0.68, dSubj)) * uCustClearActive;
          transformed *= (1.0 - clearMask);
        }
      #endif
      `,
    );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vBladeH;\nvarying float vGust;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        vec3 bladeGrad = mix(vec3(0.50, 0.69, 0.62), vec3(1.04, 1.08, 0.94), vBladeH);
        bladeGrad += vec3(0.50, 0.20, 0.04) * smoothstep(0.52, 1.0, vBladeH);
        // 바람이 스칠 때 잎끝이 햇살을 머금고 연둣빛으로 반짝이는 효과 (밤에는 차분하게 억제)
        bladeGrad *= mix(1.0, 1.10, vGust * vBladeH * (1.0 - uNight * 0.75));
        diffuseColor.rgb *= bladeGrad;
        // 야간 무드 대비: 밤에 형광 녹색 채도를 차분한 지브리 미드나잇 블루/슬레이트로 톤 다운
        float gLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 midnightBlade = mix(vec3(0.16, 0.27, 0.42), vec3(0.24, 0.38, 0.56), vBladeH) * max(0.35, gLuma * 1.45);
        diffuseColor.rgb = mix(diffuseColor.rgb, midnightBlade, uNight * 0.72);
        // 눈 날씨 풀 포기 전체 눈 덮임 (연한 초록 기운 제거 · 지면 설경과 자연스럽게 일체화, uSnow=0 불변)
        if (uSnow > 0.005) {
          float tipFrost = smoothstep(0.08, 0.95, vBladeH);
          float sBladeLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(
            diffuseColor.rgb,
            vec3(sBladeLuma) * mix(vec3(0.95, 0.98, 1.02), vec3(0.76, 0.85, 0.96), uNight),
            uSnow * 0.92
          );
          vec3 frostBlade = mix(
            mix(vec3(0.87, 0.92, 0.97), vec3(0.95, 0.98, 1.00), tipFrost),
            mix(vec3(0.60, 0.70, 0.84), vec3(0.74, 0.83, 0.95), tipFrost),
            uNight
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, frostBlade, mix(0.76, 0.95, tipFrost) * uSnow);
        }
        `,
      )
      .replace(
        "#include <normal_fragment_begin>",
        /* glsl */ `
        #include <normal_fragment_begin>
        normal = normalize(vNormal);
        `,
      );
  };
  let disposed = false;

  const grassChunks: InstancedMesh[] = [];
  const grassChunkFullCounts = new Int32Array(GRASS_CHUNK_COUNT);
  const grassChunkCentersX = new Float32Array(GRASS_CHUNK_COUNT);
  const grassChunkCentersZ = new Float32Array(GRASS_CHUNK_COUNT);
  const grassChunkPosXZ: Float32Array[] = Array.from({ length: GRASS_CHUNK_COUNT }, () => new Float32Array(0));
  const grassChunkBaseMatrices: Float32Array[] = Array.from({ length: GRASS_CHUNK_COUNT }, () => new Float32Array(0));
  const grassMaskedChunks = new Set<number>();
  for (let ci = 0; ci < GRASS_CHUNK_COUNT; ci += 1) {
    const chunk = new InstancedMesh(grassBladeGeo, grassMat, MAX_GRASS_PER_CHUNK);
    chunk.receiveShadow = true;
    chunk.frustumCulled = true;
    chunk.count = 0;
    chunk.visible = false;
    chunk.matrixAutoUpdate = false;
    chunk.updateMatrix();
    root.add(chunk);
    grassChunks.push(chunk);
  }

  // 경량 18-tri 2단 곡선 터프트 지오메트리를 그대로 유지해 70-tri GLB 대비 잔디 삼각형 부하를 74% 절감한다.

  function createWildflowerGeometry(): BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const partTags: number[] = [];
    const pushTri = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      cx: number, cy: number, cz: number,
      tag: number,
    ) => {
      positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
      partTags.push(tag, tag, tag);
    };
    const sw = 0.016;
    pushTri(-sw, 0, 0, sw, 0, 0, 0, 0.24, 0, 0);
    pushTri(0, 0, -sw, 0, 0, sw, 0, 0.24, 0, 0);

    const petals = 5;
    const pR = 0.115;
    for (let i = 0; i < petals; i += 1) {
      const a = (i / petals) * Math.PI * 2;
      const aL = a - 0.47;
      const aR = a + 0.47;
      const tip = pR * (1 + 0.14 * Math.sin(2 * a));
      pushTri(
        0, 0.238, 0,
        Math.cos(aR) * tip, 0.268 + 0.014 * Math.cos(a), Math.sin(aR) * tip,
        Math.cos(aL) * tip, 0.257, Math.sin(aL) * tip,
        1,
      );
    }
    const cR = 0.042;
    for (let i = 0; i < 5; i += 1) {
      const a0 = (i / 5) * Math.PI * 2;
      const a1 = ((i + 1) / 5) * Math.PI * 2;
      pushTri(
        0, 0.258, 0,
        Math.cos(a1) * cR, 0.252, Math.sin(a1) * cR,
        Math.cos(a0) * cR, 0.252, Math.sin(a0) * cR,
        2,
      );
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
    geo.setAttribute("aPart", new BufferAttribute(new Float32Array(partTags), 1));
    return geo;
  }

  const flowerHeadGeo = createWildflowerGeometry();
  const flowerMat = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.82,
    side: DoubleSide,
  });
  flowerMat.customProgramCacheKey = () => "the-world-wildflower-v3";
  flowerMat.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uCustClearSeg"] = customizerClearSegUniform;
    shader.uniforms["uCustClearActive"] = customizerClearActiveUniform;
    shader.vertexShader = `uniform float uWindTime;\nuniform float uSnow;\nuniform vec4 uCustClearSeg;\nuniform float uCustClearActive;\nattribute float aPart;\nvarying float vPart;\n` + shader.vertexShader.replace(
      "#include <begin_vertex>",
      /* glsl */ `
      #include <begin_vertex>
      vPart = aPart;
      if (uSnow > 0.005) {
        transformed.y *= mix(1.0, 0.28, uSnow);
      }
      #ifdef USE_INSTANCING
        vec3 instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float bend = clamp(position.y / 0.25, 0.0, 1.0);
        float sway = sin(uWindTime * 2.1 + instPos.x * 0.42 + instPos.z * 0.33) * 0.09 * bend * mix(1.0, 0.2, uSnow);
        transformed.x += sway;
        transformed.z += sway * 0.5;
        if (uCustClearActive > 0.005) {
          vec2 subjXZ = uCustClearSeg.xy;
          vec2 camXZ = uCustClearSeg.zw;
          vec2 seg = camXZ - subjXZ;
          float segLenSq = max(0.0001, dot(seg, seg));
          float projT = clamp(dot(instPos.xz - subjXZ, seg) / segLenSq, 0.0, 1.35);
          vec2 closest = subjXZ + seg * projT;
          float dCorridor = length(instPos.xz - closest);
          float dSubj = length(instPos.xz - subjXZ);
          float clearMask = max(smoothstep(1.35, 0.72, dCorridor), smoothstep(1.15, 0.62, dSubj)) * uCustClearActive;
          transformed *= (1.0 - clearMask);
        }
      #endif
      `,
    );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vPart;\n` + shader.fragmentShader
      .replace(
        "#include <normal_fragment_begin>",
        /* glsl */ `
        #include <normal_fragment_begin>
        normal = normalize(vNormal);
        `,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        if (vPart < 0.5) {
          diffuseColor.rgb = vec3(0.28, 0.68, 0.28);
        } else if (vPart > 1.5) {
          diffuseColor.rgb = vec3(0.95, 0.82, 0.34);
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.32, 0.42, 0.62), uNight * 0.76);
        if (uSnow > 0.005) {
          vec3 wfSnow = mix(vec3(0.91, 0.95, 0.99), vec3(0.66, 0.76, 0.89), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, wfSnow, uSnow * 0.92);
        }
        `,
      );
  };
  const flowerChunks: InstancedMesh[] = [];
  const flowerChunkFullCounts = new Int32Array(FLOWER_CHUNK_COUNT);
  const flowerChunkCentersX = new Float32Array(FLOWER_CHUNK_COUNT);
  const flowerChunkCentersZ = new Float32Array(FLOWER_CHUNK_COUNT);
  const flowerChunkPosXZ: Float32Array[] = Array.from({ length: FLOWER_CHUNK_COUNT }, () => new Float32Array(0));
  const flowerChunkBaseMatrices: Float32Array[] = Array.from({ length: FLOWER_CHUNK_COUNT }, () => new Float32Array(0));
  const flowerMaskedChunks = new Set<number>();
  for (let ci = 0; ci < FLOWER_CHUNK_COUNT; ci += 1) {
    const fChunk = new InstancedMesh(flowerHeadGeo, flowerMat, MAX_FLOWERS_PER_CHUNK);
    fChunk.frustumCulled = true;
    fChunk.count = 0;
    fChunk.visible = false;
    fChunk.matrixAutoUpdate = false;
    fChunk.updateMatrix();
    root.add(fChunk);
    flowerChunks.push(fChunk);
  }

  const fireflyGeo = new SphereGeometry(0.065, 5, 4);
  const fireflyMat = new ShaderMaterial({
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
  });
  const fireflyInstanced = new InstancedMesh(fireflyGeo, fireflyMat, MAX_FIREFLIES);
  fireflyInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  fireflyInstanced.frustumCulled = false;
  root.add(fireflyInstanced);
  const fireflySeeds = Array.from({ length: MAX_FIREFLIES }, (_, i) => {
    const ang = (i / MAX_FIREFLIES) * Math.PI * 2 * 5.3;
    const rad = 8 + Math.sqrt((i + 0.5) / MAX_FIREFLIES) * (WORLD_PLAY_RADIUS - 14);
    return {
      x: Math.cos(ang) * rad,
      z: Math.sin(ang) * rad,
      phase: i * 1.37,
    };
  });

  // 시냇물 횡단 아치 목교 4기 (중앙 2기 + 동/서 외곽 순환 목교 2기, brook-geometry.ts 단일 진실 공유)
  const BRIDGES: readonly BrookBridgeSpec[] = BROOK_BRIDGES;
  const BRIDGE_EAST = BRIDGES[0]!;
  const BRIDGE_WEST = BRIDGES[1]!;
  const BRIDGE_EAST_OUTER = BRIDGES[2]!;
  const BRIDGE_WEST_OUTER = BRIDGES[3]!;
  const BRIDGE_CACHE = BRIDGES.map((spec) => {
    const maxDeckR = Math.hypot(spec.deckHalfWidth, spec.halfSpan + 0.18);
    const maxTerraceR = Math.hypot(spec.deckHalfWidth + 3.4, spec.halfSpan + 3.8);
    return {
      spec,
      cosYaw: Math.cos(spec.yaw),
      sinYaw: Math.sin(spec.yaw),
      maxDeckR2: maxDeckR * maxDeckR,
      maxTerraceR2: maxTerraceR * maxTerraceR,
    };
  });

  // 0-GC 정적 2D 균일 격자 (콜라이더·도로·제초 구역·카메라 차폐 실린더 O(1) 조회)
  class SpatialGrid2D {
    readonly halfExtent: number;
    readonly cellSize: number;
    readonly invCellSize: number;
    readonly dim: number;
    private readonly heads: Int32Array;
    private next: Int32Array;
    private itemIndices: Int32Array;
    private entryCount = 0;
    private visitStamp: Uint32Array;
    private stampSeq = 1;

    constructor(halfExtent: number, cellSize: number, initialCap = 2048) {
      this.halfExtent = halfExtent;
      this.cellSize = cellSize;
      this.invCellSize = 1 / cellSize;
      this.dim = Math.ceil((halfExtent * 2) / cellSize);
      this.heads = new Int32Array(this.dim * this.dim);
      this.heads.fill(-1);
      this.next = new Int32Array(initialCap);
      this.itemIndices = new Int32Array(initialCap);
      this.visitStamp = new Uint32Array(256);
    }

    clear(itemCapacity: number): void {
      this.heads.fill(-1);
      this.entryCount = 0;
      if (itemCapacity > this.visitStamp.length) {
        this.visitStamp = new Uint32Array(Math.max(itemCapacity, this.visitStamp.length * 2));
        this.stampSeq = 1;
      }
    }

    private growEntries(): void {
      const nextCap = Math.max(256, this.next.length * 2);
      const nextArr = new Int32Array(nextCap);
      nextArr.set(this.next);
      this.next = nextArr;
      const idxArr = new Int32Array(nextCap);
      idxArr.set(this.itemIndices);
      this.itemIndices = idxArr;
    }

    insertAABB(itemIndex: number, minX: number, minZ: number, maxX: number, maxZ: number): void {
      const h = this.halfExtent;
      const inv = this.invCellSize;
      const maxC = this.dim - 1;
      const cx0 = Math.max(0, Math.min(maxC, Math.floor((minX + h) * inv)));
      const cx1 = Math.max(0, Math.min(maxC, Math.floor((maxX + h) * inv)));
      const cz0 = Math.max(0, Math.min(maxC, Math.floor((minZ + h) * inv)));
      const cz1 = Math.max(0, Math.min(maxC, Math.floor((maxZ + h) * inv)));
      for (let cz = cz0; cz <= cz1; cz += 1) {
        const rowOff = cz * this.dim;
        for (let cx = cx0; cx <= cx1; cx += 1) {
          if (this.entryCount >= this.next.length) this.growEntries();
          const cell = rowOff + cx;
          const e = this.entryCount++;
          this.itemIndices[e] = itemIndex;
          this.next[e] = this.heads[cell]!;
          this.heads[cell] = e;
        }
      }
    }

    queryBox(minX: number, minZ: number, maxX: number, maxZ: number, out: number[]): number {
      out.length = 0;
      if (this.entryCount === 0) return 0;
      const h = this.halfExtent;
      if (maxX < -h || minX > h || maxZ < -h || minZ > h) return 0;
      let stamp = this.stampSeq + 1;
      if (stamp >= 0x7ffffff0) {
        this.visitStamp.fill(0);
        stamp = 1;
      }
      this.stampSeq = stamp;
      const inv = this.invCellSize;
      const maxC = this.dim - 1;
      const cx0 = Math.max(0, Math.min(maxC, Math.floor((minX + h) * inv)));
      const cx1 = Math.max(0, Math.min(maxC, Math.floor((maxX + h) * inv)));
      const cz0 = Math.max(0, Math.min(maxC, Math.floor((minZ + h) * inv)));
      const cz1 = Math.max(0, Math.min(maxC, Math.floor((maxZ + h) * inv)));
      const heads = this.heads;
      const next = this.next;
      const itemIndices = this.itemIndices;
      const visitStamp = this.visitStamp;
      for (let cz = cz0; cz <= cz1; cz += 1) {
        const rowOff = cz * this.dim;
        for (let cx = cx0; cx <= cx1; cx += 1) {
          let e = heads[rowOff + cx]!;
          while (e !== -1) {
            const idx = itemIndices[e]!;
            if (visitStamp[idx] !== stamp) {
              visitStamp[idx] = stamp;
              out.push(idx);
            }
            e = next[e]!;
          }
        }
      }
      return out.length;
    }
  }

  function freezeStaticObjectTree(obj: Object3D): void {
    obj.traverse((child) => {
      child.updateMatrix();
      child.matrixAutoUpdate = false;
    });
    obj.updateMatrixWorld(true);
  }

  interface TerrainTerraceCache {
    readonly x: number;
    readonly z: number;
    readonly innerR: number;
    readonly outerR: number;
    readonly outerR2: number;
    readonly targetH: number;
  }

  interface PrecomputedRoadSeg {
    readonly seg: RoadSegment;
    readonly vx: number;
    readonly vz: number;
    readonly len2: number;
    readonly invLen: number;
    readonly perpX: number;
    readonly perpZ: number;
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
    readonly hasCurve: boolean;
  }

  let terrainZoneCache: TerrainTerraceCache[] = [];
  let terrainVillageCache: TerrainTerraceCache[] = [];
  let precomputedRoads: PrecomputedRoadSeg[] = [];
  const roadGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 16, 2048);
  const colliderGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 8, 8192);
  const grassClearGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 8, 4096);
  const grassBoxGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 8, 2048);
  const occluderGrid = new SpatialGrid2D(WORLD_SPATIAL_GRID_HALF_EXTENT, 12, 8192);
  let maxColliderRadius = 1.5;
  let maxGrassClearRadius = 2.0;
  const gridQueryScratch: number[] = [];
  const roadQueryScratch: number[] = [];
  const occGridQueryScratch: number[] = [];
  const minRoadDistScratch = { dist: 999, halfWidth: 1.35 };

  function syncTerrainTerraceCaches(
    zones: readonly WorldZoneSpec[],
    villages: readonly WorldVillageSpec[],
  ): void {
    const nextZones: TerrainTerraceCache[] = [];
    for (let i = 0; i < zones.length; i += 1) {
      const zone = zones[i]!;
      if (zone.kind === "village") continue;
      const flatR = zone.kind === "plaza" ? 17.0 : 6.4;
      const outerR = flatR + 5.5;
      nextZones.push({
        x: zone.x,
        z: zone.z,
        innerR: flatR - 1.2,
        outerR,
        outerR2: outerR * outerR,
        targetH: zone.kind === "plaza" ? 0.36 : zone.kind === "garden" ? 0.58 : 0.44,
      });
    }
    terrainZoneCache = nextZones;

    const nextVillages: TerrainTerraceCache[] = [];
    for (let i = 0; i < villages.length; i += 1) {
      const village = villages[i]!;
      const flatR = village.radius + 0.9;
      const outerR = flatR + 4.8;
      nextVillages.push({
        x: village.x,
        z: village.z,
        innerR: flatR - 0.8,
        outerR,
        outerR2: outerR * outerR,
        targetH: 0.44 + Math.min(0.24, village.overallTier * 0.045),
      });
    }
    terrainVillageCache = nextVillages;
  }

  function rebuildRoadSpatialIndex(): void {
    const list: PrecomputedRoadSeg[] = new Array(roadSegments.length);
    roadGrid.clear(roadSegments.length);
    for (let i = 0; i < roadSegments.length; i += 1) {
      const seg = roadSegments[i]!;
      const vx = seg.bx - seg.ax;
      const vz = seg.bz - seg.az;
      const len2 = Math.max(0.001, vx * vx + vz * vz);
      const invLen = 1 / Math.sqrt(len2);
      const perpX = -vz * invLen;
      const perpZ = vx * invLen;
      const maxCurve = Math.abs(seg.curveAmp) + Math.abs(seg.curveAmp2 ?? 0);
      const pad = seg.width + maxCurve + 4.5;
      const minX = Math.min(seg.ax, seg.bx) - pad;
      const maxX = Math.max(seg.ax, seg.bx) + pad;
      const minZ = Math.min(seg.az, seg.bz) - pad;
      const maxZ = Math.max(seg.az, seg.bz) + pad;
      list[i] = {
        seg,
        vx,
        vz,
        len2,
        invLen,
        perpX,
        perpZ,
        minX,
        maxX,
        minZ,
        maxZ,
        hasCurve: maxCurve > 0.001,
      };
      roadGrid.insertAABB(i, minX, minZ, maxX, maxZ);
    }
    precomputedRoads = list;
  }

  function rebuildColliderSpatialIndex(): void {
    colliderGrid.clear(colliders.length);
    let maxR = 1.5;
    for (let i = 0; i < colliders.length; i += 1) {
      const c = colliders[i]!;
      if (c.r > maxR) maxR = c.r;
      colliderGrid.insertAABB(i, c.x - c.r, c.z - c.r, c.x + c.r, c.z + c.r);
    }
    maxColliderRadius = maxR;
  }

  function rebuildGrassClearSpatialIndices(): void {
    grassClearGrid.clear(grassClearZones.length);
    let maxR = 1.5;
    for (let i = 0; i < grassClearZones.length; i += 1) {
      const z = grassClearZones[i]!;
      if (z.r > maxR) maxR = z.r;
      grassClearGrid.insertAABB(i, z.x - z.r, z.z - z.r, z.x + z.r, z.z + z.r);
    }
    maxGrassClearRadius = maxR;

    grassBoxGrid.clear(grassClearBoxes.length);
    for (let i = 0; i < grassClearBoxes.length; i += 1) {
      const b = grassClearBoxes[i]!;
      const extX = Math.abs(b.cosY) * b.halfW + Math.abs(b.sinY) * b.halfD + 0.35;
      const extZ = Math.abs(b.sinY) * b.halfW + Math.abs(b.cosY) * b.halfD + 0.35;
      grassBoxGrid.insertAABB(i, b.cx - extX, b.cz - extZ, b.cx + extX, b.cz + extZ);
    }
  }

  function rebuildOccluderSpatialIndex(): void {
    occluderGrid.clear(cameraOccluders.length);
    for (let i = 0; i < cameraOccluders.length; i += 1) {
      const occ = cameraOccluders[i]!;
      const r = occ.radius + 1.0;
      occluderGrid.insertAABB(i, occ.x - r, occ.z - r, occ.x + r, occ.z + r);
    }
  }

  let currentSignature = "";
  let currentZones: readonly WorldZoneSpec[] = [];
  let currentVillages: readonly WorldVillageSpec[] = [];
  interface RoadSegment {
    readonly ax: number;
    readonly az: number;
    readonly bx: number;
    readonly bz: number;
    readonly width: number;
    readonly curveAmp: number;
    readonly curvePhase: number;
    readonly curveAmp2?: number | undefined;
    readonly curvePhase2?: number | undefined;
    readonly isMainRoad?: boolean | undefined;
    readonly isBridgeDeck?: boolean | undefined;
  }

  interface OrientedBoxClearZone {
    readonly cx: number;
    readonly cz: number;
    readonly halfW: number;
    readonly halfD: number;
    readonly cosY: number;
    readonly sinY: number;
  }

  let roadSegments: RoadSegment[] = [];
  let colliders: CircleCollider[] = [];
  let staticColliders: CircleCollider[] = [];
  let grassClearZones: CircleCollider[] = [];
  let grassClearBoxes: OrientedBoxClearZone[] = [];
  let cameraOccluders: CameraOccluder[] = [];
  let staticCameraOccluders: CameraOccluder[] = [];
  let cameraOccluderObjects: Object3D[] = [];
  let staticCameraOccluderObjects: Object3D[] = [];
  let staticAnimatedBanners: AnimatedBanner[] = [];
  let staticStreetlampAnchors: Vector3[] = [];
  let outpostLayerPrimed = false;
  let trophyLayerPrimed = false;

  interface OutpostEntry {
    readonly id: string;
    readonly sig: string;
    readonly zone: WorldZoneSpec;
    readonly anchorX: number;
    readonly anchorY: number;
    readonly anchorZ: number;
    readonly group: Group;
    readonly roadGroup: Group | null;
    readonly colliders: readonly CircleCollider[];
    readonly clearZones: readonly CircleCollider[];
    readonly banners: readonly AnimatedBanner[];
    readonly occluders: readonly CameraOccluder[];
    readonly occluderProxy: InstancedMesh | null;
    state: "entering" | "steady" | "exiting";
    animT: number;
    currentScaleXZ: number;
    currentScaleY: number;
    currentOffsetY: number;
  }

  interface VillageTrophyEntry {
    readonly villageId: string;
    readonly sig: string;
    readonly group: Group;
    readonly anchorX: number;
    readonly anchorY: number;
    readonly anchorZ: number;
    readonly colliders: readonly CircleCollider[];
    readonly clearZones: readonly CircleCollider[];
    readonly occluders: readonly CameraOccluder[];
    readonly occluderProxy: InstancedMesh | null;
    readonly streetlampAnchors: readonly Vector3[];
    readonly ownedMaterials: MeshStandardMaterial[];
    readonly lanternArch: ProceduralLanternArchHandle | null;
    readonly statueOrnament: TrophyMonumentOrnamentHandle | null;
    readonly statuePos: { readonly x: number; readonly y: number; readonly z: number } | null;
    state: "entering" | "steady";
    animT: number;
  }

  const outpostEntries = new Map<string, OutpostEntry>();
  const villageTrophyEntries = new Map<string, VillageTrophyEntry>();
  // 동적 캠프 반경과 겹쳐 일시 숨김 처리된 정적 GLB(수목·소품) 인스턴스의 원본 행렬 백업
  const hiddenStaticPropMatrices = new Map<InstancedMesh, Map<number, Float32Array>>();
  // 외형 꾸미기 클로즈업 시 제독·카메라 시야를 관통하는 3D GLB 식생 및 근접 비수목 소품(가로등·표지판 등) 일시 숨김·복원 상태
  type CustomizerClearMode = "foliage" | "lowProp" | "tallProp";
  const CUSTOMIZER_CLEAR_GLB_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
    "fern-cluster",
    "wildflower-cluster",
    "grass-tuft",
    "bush",
    "reeds",
  ]);
  const CUSTOMIZER_CLEAR_TALL_PROP_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
    "streetlamp",
    "village-signpost",
    "signpost",
    "road-milestone",
    "lantern-arch",
  ]);
  const CUSTOMIZER_CLEAR_LOW_PROP_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
    "bench",
    "hay-bale",
    "mossy-boulder",
    "fallen-log",
  ]);
  interface CustomizerGlbClearGroup {
    readonly meshes: readonly InstancedMesh[];
    readonly cx: number;
    readonly cz: number;
    readonly radius: number;
    readonly mode: CustomizerClearMode;
  }
  interface CustomizerClearableObject {
    readonly obj: Object3D;
    readonly x: number;
    readonly z: number;
    readonly mode: CustomizerClearMode;
    readonly ownerId?: string | undefined;
  }
  const customizerGlbClearGroups: CustomizerGlbClearGroup[] = [];
  const customizerHiddenGlbMatrices = new Map<InstancedMesh, Map<number, Float32Array>>();
  const customizerClearableObjects: CustomizerClearableObject[] = [];
  const customizerHiddenObjects = new Map<Object3D, boolean>();
  let customizerGlbClearActive = false;
  let customizerGlbSubjX = 0;
  let customizerGlbSubjZ = 0;
  let customizerGlbCamX = 0;
  let customizerGlbCamZ = 0;
  const tmpHideMat = new Matrix4();
  const tmpHideZeroMat = new Matrix4().makeScale(0, 0, 0);
  const districtHitGroup = new Group();
  districtHitGroup.name = "the-world-district-hit-group";
  districtHitGroup.userData["kind"] = "district-hit-group";
  let districtHitTargets: Object3D[] = [];
  const districtRaycastScratch: Intersection[] = [];
  let fishingSpotAnchors: FishingSpotAnchor[] = [];
  let lilypadGroup: Group | null = null;
  let iceHoleGroup: Group | null = null;

  // 결빙 시 낚시터 앞 얼음낚시 구멍 공용 지오메트리·머티리얼 (리빌드 간 공유, dispose 시 1회 해제)
  const dockIceHoleWaterGeo = markSharedGeometry(new CircleGeometry(0.54, 24));
  dockIceHoleWaterGeo.rotateX(-Math.PI * 0.5);
  const dockIceHoleRimGeo = markSharedGeometry(new RingGeometry(0.50, 0.74, 24));
  dockIceHoleRimGeo.rotateX(-Math.PI * 0.5);
  const dockIceHoleRidgeGeo = markSharedGeometry(new TorusGeometry(0.56, 0.062, 8, 24));
  dockIceHoleRidgeGeo.rotateX(Math.PI * 0.5);
  paintIceHole(dockIceHoleWaterGeo, dockIceHoleRimGeo, dockIceHoleRidgeGeo);
  const matDockIceHoleWater = ownMat(new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.24,
    metalness: 0.12,
  }));
  const matDockIceHoleFrost = ownMat(new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.04,
  }));
  let forestAudioAnchors: { readonly x: number; readonly z: number }[] = [];
  const streetlampAnchors: Vector3[] = [];
  const streetlampPoles: StreetlampPoleAnchor[] = [];
  const lampGroundAnchors: Vector3[] = [];
  const campfireGroundAnchors: Vector3[] = [];
  const windowGroundAnchors: WindowGroundGlowAnchor[] = [];
  let lastHoveredDistrict: WorldDistrictSpec | null = null;
  let lastSelectedDistrict: WorldDistrictSpec | null = null;

  function evalRoadCurveOffset(seg: RoadSegment, t: number): number {
    if (Math.abs(seg.curveAmp) <= 0.001 && Math.abs(seg.curveAmp2 ?? 0) <= 0.001) return 0;
    // 양끝(광장·다리·마을 정문 앞마당)에서 값과 접선 기울기가 0으로 감쇠하는 C1 다중 하모닉 시골길 곡선
    const taper = Math.sin(t * Math.PI);
    const env = taper * taper;
    const h1 = Math.sin(t * Math.PI * 1.15 + seg.curvePhase) * seg.curveAmp;
    const h2 = seg.curveAmp2 ? Math.sin(t * Math.PI * 2.35 + (seg.curvePhase2 ?? 0)) * seg.curveAmp2 : 0;
    return env * (h1 + h2);
  }

  function sampleRoadPoint(
    seg: RoadSegment,
    t: number,
  ): { x: number; z: number; dirX: number; dirZ: number; perpX: number; perpZ: number } {
    const vx = seg.bx - seg.ax;
    const vz = seg.bz - seg.az;
    const len = Math.max(0.001, Math.hypot(vx, vz));
    const dirX = vx / len;
    const dirZ = vz / len;
    const perpX = -dirZ;
    const perpZ = dirX;
    const curve = evalRoadCurveOffset(seg, t);
    return {
      x: seg.ax + vx * t + perpX * curve,
      z: seg.az + vz * t + perpZ * curve,
      dirX,
      dirZ,
      perpX,
      perpZ,
    };
  }

  // 포장 리본과 울타리가 같은 굽이를 따라가도록 국소 법선을 공유한다.
  function sampleRoadFrame(seg: RoadSegment, t: number) {
    const pt = sampleRoadPoint(seg, t);
    const pPrev = sampleRoadPoint(seg, Math.max(0, t - 0.015));
    const pNext = sampleRoadPoint(seg, Math.min(1, t + 0.015));
    const tx = pNext.x - pPrev.x;
    const tz = pNext.z - pPrev.z;
    const tLen = Math.max(1e-4, Math.hypot(tx, tz));
    return { x: pt.x, z: pt.z, dirX: pt.dirX, dirZ: pt.dirZ, nx: -tz / tLen, nz: tx / tLen };
  }

  function distSqPointToSegment2D(
    px: number,
    pz: number,
    ax: number,
    az: number,
    bx: number,
    bz: number,
  ): number {
    const abx = bx - ax;
    const abz = bz - az;
    const ab2 = abx * abx + abz * abz;
    let t = ab2 > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / ab2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = px - (ax + abx * t);
    const dz = pz - (az + abz * t);
    return dx * dx + dz * dz;
  }

  function isFenceSpanClearOfRoads(ax: number, az: number, bx: number, bz: number, margin = 0.45): boolean {
    const plazaClear = 4.6 + margin;
    if (distSqPointToSegment2D(0, -1.6, ax, az, bx, bz) < plazaClear * plazaClear) {
      return false;
    }
    const fMinX = Math.min(ax, bx);
    const fMaxX = Math.max(ax, bx);
    const fMinZ = Math.min(az, bz);
    const fMaxZ = Math.max(az, bz);
    for (let si = 0; si < precomputedRoads.length; si += 1) {
      const ps = precomputedRoads[si]!;
      if (fMaxX < ps.minX || fMinX > ps.maxX || fMaxZ < ps.minZ || fMinZ > ps.maxZ) continue;
      const seg = ps.seg;
      const segLen = Math.hypot(ps.vx, ps.vz);
      if (segLen < 0.001) continue;
      const reqDist = roadRibbonHalfWidth(seg.width) + margin;
      const reqDist2 = reqDist * reqDist;
      const samples = Math.max(4, Math.ceil(segLen / 0.5));
      for (let i = 0; i <= samples; i += 1) {
        const pt = sampleRoadPoint(seg, i / samples);
        if (distSqPointToSegment2D(pt.x, pt.z, ax, az, bx, bz) < reqDist2) {
          return false;
        }
      }
    }
    return true;
  }

  /** 도로까지 최단 거리 계산 (포장도로 정점 컬러 & 풀잎 제외 마스크용, 0-GC 공간 격자 조회) */
  function minRoadDistance(x: number, z: number): { dist: number; halfWidth: number } {
    const pz = z + 1.6;
    if (x * x + pz * pz < 4.6 * 4.6) {
      minRoadDistScratch.dist = 0;
      minRoadDistScratch.halfWidth = 4.6;
      return minRoadDistScratch;
    }
    let bestDist2 = 999 * 999;
    let bestW = 1.35;
    const hitCount = roadGrid.queryBox(x, z, x, z, roadQueryScratch);
    for (let k = 0; k < hitCount; k += 1) {
      const ps = precomputedRoads[roadQueryScratch[k]!]!;
      if (x < ps.minX || x > ps.maxX || z < ps.minZ || z > ps.maxZ) continue;
      const seg = ps.seg;
      const rawT = ((x - seg.ax) * ps.vx + (z - seg.az) * ps.vz) / ps.len2;
      const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
      let px = seg.ax + ps.vx * t;
      let pz2 = seg.az + ps.vz * t;
      if (ps.hasCurve) {
        const curve = evalRoadCurveOffset(seg, t);
        px += ps.perpX * curve;
        pz2 += ps.perpZ * curve;
      }
      const dx = x - px;
      const dz = z - pz2;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestW = seg.width;
      }
    }
    minRoadDistScratch.dist = bestDist2 < 999 * 999 ? Math.sqrt(bestDist2) : 999;
    minRoadDistScratch.halfWidth = bestW;
    return minRoadDistScratch;
  }

  function fromBridgeLocal(bridge: BrookBridgeSpec, localX: number, localZ: number): { x: number; z: number } {
    const c = Math.cos(bridge.yaw);
    const s = Math.sin(bridge.yaw);
    return {
      x: bridge.x + localX * c + localZ * s,
      z: bridge.z - localX * s + localZ * c,
    };
  }

  const BRIDGE_BANK_Y = 0.44;
  const brookScratchTerrain: MutableBrookSample = { centerZ: 0, halfWidth: 0 };
  const brookScratchWater: MutableBrookSample = { centerZ: 0, halfWidth: 0 };
  const brookScratchSurface: MutableBrookSample = { centerZ: 0, halfWidth: 0 };
  const brookScratchAnimA: MutableBrookSample = { centerZ: 0, halfWidth: 0 };
  const brookScratchAnimB: MutableBrookSample = { centerZ: 0, halfWidth: 0 };

  function getBridgeDeckHeight(x: number, z: number): number | null {
    for (let bi = 0; bi < BRIDGE_CACHE.length; bi += 1) {
      const bc = BRIDGE_CACHE[bi]!;
      const bridge = bc.spec;
      const dx = x - bridge.x;
      const dz = z - bridge.z;
      if (dx * dx + dz * dz > bc.maxDeckR2) continue;
      const localX = dx * bc.cosYaw - dz * bc.sinYaw;
      const localZ = dx * bc.sinYaw + dz * bc.cosYaw;
      if (Math.abs(localX) <= bridge.deckHalfWidth && Math.abs(localZ) <= bridge.halfSpan + 0.18) {
        const u = Math.min(1, Math.abs(localZ) / bridge.halfSpan);
        const arch = Math.cos(u * Math.PI * 0.5);
        return BRIDGE_BANK_Y + arch * 0.44;
      }
    }
    return null;
  }

  /** 연속 초원 지형 높이 계산 (마을 테라스 평탄화 + 플레이 반경 이후 산맥 상승 + 마른 골짜기 음수 침하 방지) */
  function getTerrainBaseHeight(x: number, z: number): number {
    const rCenter2 = x * x + z * z;

    // 기본 초원 높이를 0.56으로 안정화하고 마른 저지대 하한을 0.24m로 클램프 → 오직 시냇물 수로만 0 이하로 파짐
    let h = 0.56
      + Math.sin(x * 0.065) * Math.cos(z * 0.062) * 0.42
      + Math.sin((x + z) * 0.11) * 0.14
      + Math.cos((x - z * 1.2) * 0.045) * 0.22;
    if (h < 0.24) h = 0.24;

    // 원경 목초지 언덕 & 산맥 실루엣 (r > 176m 부터 부드럽게 솟아오름)
    if (rCenter2 > WORLD_PLAY_RADIUS * WORLD_PLAY_RADIUS) {
      const rCenter = Math.sqrt(rCenter2);
      const rimT = smoothstep(WORLD_PLAY_RADIUS, WORLD_RIM_RISE_END_RADIUS, rCenter);
      const ang = Math.atan2(z, x);
      const ridge = 1.0 + 0.46 * Math.sin(ang * 5.0 + 0.7) + 0.26 * Math.cos(ang * 9.0);
      // 앞 언덕의 둥근 어깨와 뒤 능선의 안부를 엇갈리게 배치한다. 플레이 반경 안쪽은 그대로 둔다.
      const fold = Math.sin(ang * 13 + Math.cos(ang * 4) * 1.5);
      const shoulder = smoothstep(WORLD_PLAY_RADIUS + 12, WORLD_RIM_SHOULDER_PEAK_RADIUS, rCenter + fold * 12) * (1 - smoothstep(WORLD_RIM_SHOULDER_PEAK_RADIUS, WORLD_RIM_SHOULDER_END_RADIUS, rCenter));
      h += shoulder * (6 + fold * 4) + rimT * rimT * (42 * ridge - fold * 4);
    }

    // 광장 · 정원 · 아웃포스트 평탄화 테라스
    for (let zi = 0; zi < terrainZoneCache.length; zi += 1) {
      const zc = terrainZoneCache[zi]!;
      const dx = x - zc.x;
      const dz = z - zc.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < zc.outerR2) {
        const w = 1 - smoothstep(zc.innerR, zc.outerR, Math.sqrt(d2));
        h = h * (1 - w) + zc.targetH * w;
      }
    }

    // 사령관별 마을 평탄화 테라스 (발전도가 높을수록 살짝 돋운 기단 테라스)
    for (let vi = 0; vi < terrainVillageCache.length; vi += 1) {
      const vc = terrainVillageCache[vi]!;
      const dx = x - vc.x;
      const dz = z - vc.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < vc.outerR2) {
        const w = 1 - smoothstep(vc.innerR, vc.outerR, Math.sqrt(d2));
        h = h * (1 - w) + vc.targetH * w;
      }
    }

    h = regionField.height(x, z, h);

    // 4개 목교 양안 교대 진입부 완만 평탄화 (양끝이 BRIDGE_BANK_Y=0.44m 지반과 턱·침수 없이 자연 접합)
    for (let bi = 0; bi < BRIDGE_CACHE.length; bi += 1) {
      const bc = BRIDGE_CACHE[bi]!;
      const br = bc.spec;
      const dxB = x - br.x;
      const dzB = z - br.z;
      if (dxB * dxB + dzB * dzB > bc.maxTerraceR2) continue;
      const absX = Math.abs(dxB * bc.cosYaw - dzB * bc.sinYaw);
      const absZ = Math.abs(dxB * bc.sinYaw + dzB * bc.cosYaw);
      if (absX < br.deckHalfWidth + 3.4 && absZ < br.halfSpan + 3.8) {
        const wx = 1 - smoothstep(br.deckHalfWidth + 0.6, br.deckHalfWidth + 3.4, absX);
        const wz = 1 - smoothstep(br.halfSpan + 0.8, br.halfSpan + 3.8, absZ);
        const w = wx * wz;
        h = h * (1 - w) + BRIDGE_BANK_Y * w;
      }
    }

    // 시냇물 & 연못 수로 조각 (±BROOK_SPAN_HALF_X 전역, 양단 샘물 바위 안쪽까지 연속 굴착 + 수면 알파 페이드와 1:1 정렬)
    if (Math.abs(x) < BROOK_SPAN_HALF_X + 2.5) {
      const bp = brookProfileInto(x, brookScratchTerrain);
      const centerZ = bp.centerZ;
      const halfWidth = bp.halfWidth;
      const bd = Math.abs(z - centerZ);
      const bankOuter = halfWidth * 1.48 + 0.35;
      if (bd < bankOuter) {
        const bankFactor = 1 - smoothstep(halfWidth * 0.56, bankOuter, bd);
        const waterSubmerge = 1 - smoothstep(halfWidth * 0.78, halfWidth * 1.08, bd);
        const edgeFade = 1 - smoothstep(BROOK_SPAN_HALF_X - 2.5, BROOK_SPAN_HALF_X + 1.5, Math.abs(x));
        const carveW = bankFactor * edgeFade;
        let carved = h * (1 - carveW) + (-0.58) * carveW;
        const subW = waterSubmerge * edgeFade;
        if (subW > 0.001) {
          const shelfCap = -0.11 * subW + carved * (1 - subW);
          carved = Math.min(carved, shelfCap);
        }
        h = carved;
      }
    }

    return h;
  }

  // 외곽 지평선 원경 수목 띠 (r = 182..248m, 앞층 132·뒤층 104 = 최대 236그루, 충돌체 0, 공유 InstancedMesh 2 draw calls, 0-GC)
  function createHorizonCanopyGeometry(): BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    let vertCursor = 0;

    // 둥글고 비대칭적인 동화풍 다층 수관(오프셋 3단 클러스터) — 원뿔 실루엣 탈피
    const pushRoundedCluster = (
      ox: number,
      oz: number,
      baseY: number,
      topY: number,
      maxR: number,
      segs: number,
    ) => {
      const rings: readonly [number, number][] = [
        [0.0, 0.52],
        [0.26, 1.0],
        [0.58, 0.90],
        [0.84, 0.54],
        [1.0, 0.0],
      ];
      const ringStarts: number[] = [];
      for (let ri = 0; ri < rings.length; ri += 1) {
        const [t, rFrac] = rings[ri]!;
        const y = baseY + (topY - baseY) * t;
        const r = maxR * rFrac;
        ringStarts.push(vertCursor);
        for (let i = 0; i <= segs; i += 1) {
          const a = (i / segs) * Math.PI * 2;
          const c = Math.cos(a);
          const s = Math.sin(a);
          const lobe = 1.0 + 0.10 * Math.sin(a * 3.0 + ox * 4.0) + 0.06 * Math.cos(a * 5.0 - oz * 3.0);
          const fringe = (1 - t) * Math.cos(3 * a + baseY * 4);
          positions.push(ox + c * r * lobe + t * 0.12, y - fringe * 0.14, oz + s * r * lobe);
          const ny = 0.28 + t * 0.70;
          const nr = Math.max(0.18, 1.0 - t * 0.68);
          const nLen = Math.hypot(nr, ny);
          normals.push((c * nr) / nLen, ny / nLen, (s * nr) / nLen);
          vertCursor += 1;
        }
      }
      for (let ri = 0; ri < rings.length - 1; ri += 1) {
        const a0 = ringStarts[ri]!;
        const b0 = ringStarts[ri + 1]!;
        for (let i = 0; i < segs; i += 1) {
          indices.push(a0 + i, b0 + i + 1, a0 + i + 1);
          indices.push(a0 + i, b0 + i, b0 + i + 1);
        }
      }
    };

    // 부드러운 다층 유기 수관 클러스터 (원경 경량 3단 · 1 draw call)
    pushRoundedCluster(0.0, 0.0, 0.0, 1.56, 1.14, 6);
    pushRoundedCluster(0.39, -0.18, 0.61, 1.92, 0.91, 6);
    pushRoundedCluster(-0.24, 0.16, 1.08, 2.52, 0.69, 6);

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
    geo.setIndex(indices);
    geo.computeBoundingSphere();
    return geo;
  }

  const HORIZON_FRONT_COUNT = WORLD_HORIZON_FRONT_COUNT;
  const HORIZON_BACK_COUNT = WORLD_HORIZON_BACK_COUNT;
  const HORIZON_TREE_COUNT = HORIZON_FRONT_COUNT + HORIZON_BACK_COUNT;
  const horizonTrunkGeo = new CylinderGeometry(0.22, 0.42, 1.0, 5);
  horizonTrunkGeo.translate(0, 0.5, 0);
  const horizonCanopyGeo = createHorizonCanopyGeometry();

  const horizonTrunkDayTint = new Color(0x6b5140);
  const horizonTrunkNightTint = new Color(0x273245);
  const horizonCanopyDayTint = new Color(0xdcece2);
  const horizonCanopyRainTint = new Color(0x9fb5be);
  const horizonCanopySnowTint = new Color(0xf0f6fc);
  const horizonCanopyNightTint = new Color(0x476186);

  const horizonTrunkMat = ownMat(new MeshStandardMaterial({
    color: horizonTrunkDayTint.clone(),
    roughness: 0.94,
    metalness: 0.0,
  }));
  const horizonCanopyMat = ownMat(new MeshStandardMaterial({
    color: horizonCanopyDayTint.clone(),
    roughness: 0.92,
    metalness: 0.0,
  }));
  horizonCanopyMat.customProgramCacheKey = () => "the-world-horizon-canopy-v3";
  horizonCanopyMat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uAtmoColor"] = meadowAtmoColorUniform;
    shader.vertexShader = `varying vec3 vHorizonWorldPos;\nvarying float vHorizonNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 hwPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 hwNorm = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
        #else
          vec4 hwPos = modelMatrix * vec4(transformed, 1.0);
          vec3 hwNorm = normalize(mat3(modelMatrix) * objectNormal);
        #endif
        vHorizonWorldPos = hwPos.xyz;
        vHorizonNormalY = hwNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nuniform vec3 uAtmoColor;\nvarying vec3 vHorizonWorldPos;\nvarying float vHorizonNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        diffuseColor.rgb *= mix(0.80, 1.08, smoothstep(-0.25, 0.85, vHorizonNormalY));
        if (uSnow > 0.005) {
          float hLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 frostedCanopy = mix(
            diffuseColor.rgb,
            vec3(hLuma) * mix(vec3(0.93, 0.97, 1.01), vec3(0.54, 0.66, 0.84), uNight),
            0.84
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, frostedCanopy, uSnow * 0.92);
          float hSnowCap = (0.42 + smoothstep(-0.08, 0.68, vHorizonNormalY) * 0.54) * uSnow;
          vec3 hSnowCol = mix(vec3(0.92, 0.96, 0.99), vec3(0.36, 0.49, 0.68), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, hSnowCol, clamp(hSnowCap, 0.0, 0.90));
        }
        `,
      )
      .replace(
        "#include <fog_fragment>",
        /* glsl */ `
        #include <fog_fragment>
        float hDist = length(vHorizonWorldPos.xz);
        float hT = smoothstep(${worldGlslFloat(WORLD_HORIZON_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_HORIZON_ATMO_END_RADIUS)}, hDist);
        float hAtmo = clamp(hT * mix(0.46, 0.32, uNight), 0.0, 0.52);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uAtmoColor, hAtmo);
        `,
      );
  };

  const horizonTrunkInst = new InstancedMesh(horizonTrunkGeo, horizonTrunkMat, HORIZON_TREE_COUNT);
  const horizonCanopyInst = new InstancedMesh(horizonCanopyGeo, horizonCanopyMat, HORIZON_TREE_COUNT);
  horizonTrunkInst.frustumCulled = true;
  horizonCanopyInst.frustumCulled = true;

  const OUTER_LIGHTHOUSE_POS = WORLD_OUTER_LIGHTHOUSE_POS;
  const OUTER_GAZEBO_POS = WORLD_OUTER_GAZEBO_POS;

  // 서쪽 언덕 「별빛 등대」 야간·노을 회전 볼류메트릭 황금빛 탐조등 빔 (끝단 알파 페이드 + 프레넬 소프트 엣지, 원반 단면 제거)
  const lighthouseBeamPivot = new Group();
  const lighthouseBeamGeo = new ConeGeometry(3.8, 30, 20, 1, true);
  // 꼭짓점(uv.y = 1)이 원점(등실 중심)에 오고 +Z 방향으로 수평 조사되도록 변환
  lighthouseBeamGeo.translate(0, -15, 0);
  lighthouseBeamGeo.rotateX(-Math.PI * 0.5);
  const matLighthouseBeam = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: {
      uAlpha: { value: 0.0 },
      uColor: { value: new Color(0xffe79a) },
    },
    vertexShader: /* glsl */ `
      out vec2 vUv;
      out vec3 vNormalView;
      out vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uAlpha;
      uniform vec3 uColor;
      in vec2 vUv;
      in vec3 vNormalView;
      in vec3 vViewDir;
      out vec4 fragColor;
      void main() {
        // vUv.y: 1.0(등실 꼭짓점) → 0.0(먼 끝단). 끝단 훨씬 전부터 부드럽게 0으로 소멸해 원반 캡 제거
        float along = smoothstep(0.02, 0.72, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
        float fresnel = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.35);
        float a = uAlpha * along * fresnel;
        if (a < 0.002) discard;
        fragColor = vec4(uColor * (0.95 + 0.35 * vUv.y), a);
${GLSL3_TONEMAP_AND_COLORSPACE}
      }
    `,
  });
  const lighthouseBeamMesh = new Mesh(lighthouseBeamGeo, matLighthouseBeam);
  lighthouseBeamMesh.rotation.x = 0.06;
  lighthouseBeamMesh.renderOrder = 4;
  lighthouseBeamPivot.add(lighthouseBeamMesh);
  lighthouseBeamPivot.position.set(
    OUTER_LIGHTHOUSE_POS.x,
    getTerrainBaseHeight(OUTER_LIGHTHOUSE_POS.x, OUTER_LIGHTHOUSE_POS.z) + 11.4,
    OUTER_LIGHTHOUSE_POS.z,
  );
  lighthouseBeamPivot.visible = false;
  root.add(lighthouseBeamPivot);

  // 중앙 광장 「별빛 연못」 전용 유기적 수면·카우스틱·별빛 반짝임·우천 빗방울 파문 셰이더 메시 (0/8 방생 상태에서도 입체 수면감 유지)
  const pondWaterGeo = new CylinderGeometry(1.56, 1.56, 0.04, 36);
  const pondWaterMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uRain: { value: 0 },
    },
    vertexShader: /* glsl */ `
      out vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform float uRain;
      in vec3 vLocalPos;
      out vec4 fragColor;
      vec2 pondHash22(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }
      void main() {
        vec2 p = vLocalPos.xz;
        float r = length(p) / 1.56;
        // 깊이감: 중심부는 에메랄드 청록, 가장자리는 맑은 얕은 물빛
        vec3 deep = mix(vec3(0.035, 0.235, 0.37), vec3(0.015, 0.052, 0.14), uNight);
        vec3 shallow = mix(vec3(0.18, 0.68, 0.56), vec3(0.042, 0.18, 0.24), uNight);
        float w1 = sin(p.x * 4.6 + uTime * 1.15 + sin(p.y * 3.7 - uTime * 0.85));
        float w2 = cos(p.y * 10.8 - uTime * 1.45 + w1 * 1.3);
        float ring = sin(r * 21.0 - uTime * 2.1 + 1.5 * w1);
        float depth = smoothstep(0.18, 0.91, r + 0.042 * w1);
        vec3 baseCol = mix(deep, shallow, depth);
        baseCol *= 1.0 + 0.09 * w2 - 0.23 * smoothstep(0.82, 0.99, r);

        // 잔물결에 흩어지는 하늘과 석등 반사. 등 아래에서 연못 안쪽으로 노란 빛이 길게 번진다.
        float crest = smoothstep(0.32, 0.94, 0.72 * w2 + 0.28 * w1);
        float caustic = smoothstep(0.52, 0.96, ring) * (0.5 + 0.5 * w1);
        float lip = 1.0 - smoothstep(0.0, 0.048, abs(r - 0.87 - 0.025 * w2));
        vec3 sky = mix(vec3(0.76, 0.96, 1.0), vec3(0.30, 0.52, 0.82), uNight);
        baseCol = mix(baseCol, sky, 0.22 * crest + 0.18 * caustic * depth + 0.24 * lip);
        vec2 delta = p - vec2(1.08 + 0.095 * w2, -1.08);
        float lantern = exp(-dot(delta * vec2(9.0, 1.65), delta)) * (0.32 + crest * 0.68);
        baseCol = mix(baseCol, vec3(1.0, 0.65, 0.24), lantern * (0.08 + 0.60 * uNight));

        // 비 날씨(uRain > 0): 시냇물과 결을 맞춘 잔잔한 동심원 빗방울 파문 (명암 골+마루 대비로 낮에도 또렷하되 은은하게)
        if (uRain > 0.01) {
          // 흐린 비 하늘 반사를 반영해 낮 수면의 과도한 밝기를 살짝 눌러 빗방울 파문 가독성 확보
          baseCol *= mix(1.0, 0.80, uRain * (1.0 - uNight * 0.65));
          float rimMask = smoothstep(0.98, 0.64, r);

          vec2 rp1 = p * 1.40;
          vec2 c1Cell = floor(rp1);
          vec2 c1Loc = fract(rp1) - 0.5;
          vec2 rnd1 = pondHash22(c1Cell);
          float ph1 = fract(uTime * 1.12 + rnd1.x * 3.7 + rnd1.y * 5.3);
          float d1 = length(c1Loc - (rnd1 - 0.5) * 0.42);
          float fade1 = (1.0 - ph1) * (1.0 - ph1 * 0.65);
          float crest1 = smoothstep(0.078, 0.012, abs(d1 - ph1 * 0.44)) * fade1;
          float trough1 = smoothstep(0.070, 0.010, abs(d1 - max(0.0, ph1 - 0.08) * 0.44)) * fade1;
          float inner1 = smoothstep(0.056, 0.008, abs(d1 - max(0.0, ph1 - 0.16) * 0.44)) * fade1 * 0.52;

          vec2 rp2 = p * 2.05 + vec2(3.7, 2.1);
          vec2 c2Cell = floor(rp2);
          vec2 c2Loc = fract(rp2) - 0.5;
          vec2 rnd2 = pondHash22(c2Cell);
          float ph2 = fract(uTime * 1.38 + rnd2.x * 4.1 + rnd2.y * 2.9);
          float d2 = length(c2Loc - (rnd2 - 0.5) * 0.40);
          float fade2 = (1.0 - ph2) * (1.0 - ph2 * 0.65);
          float crest2 = smoothstep(0.072, 0.012, abs(d2 - ph2 * 0.42)) * fade2;
          float trough2 = smoothstep(0.064, 0.010, abs(d2 - max(0.0, ph2 - 0.08) * 0.42)) * fade2;

          float troughMask = clamp((trough1 + trough2 * 0.75) * uRain * rimMask, 0.0, 0.85);
          float crestMask = clamp((crest1 + inner1 + crest2 * 0.82) * uRain * rimMask, 0.0, 0.95);
          vec3 troughCol = mix(vec3(0.08, 0.30, 0.42), vec3(0.04, 0.12, 0.24), uNight);
          vec3 rippleCol = mix(vec3(0.96, 0.99, 1.0), vec3(0.66, 0.84, 1.0), uNight);
          baseCol = mix(baseCol, troughCol, troughMask * 0.34);
          baseCol = mix(baseCol, rippleCol, crestMask * 0.78);
        }

        fragColor = vec4(baseCol, mix(0.78, 0.94, depth));
${GLSL3_TONEMAP_AND_COLORSPACE}
      }
    `,
  });
  const pondWaterMesh = new Mesh(pondWaterGeo, pondWaterMat);
  pondWaterMesh.scale.set(1.0, 1.0, 0.945);
  pondWaterMesh.position.set(
    STARLIGHT_POND_POS.x,
    getTerrainBaseHeight(STARLIGHT_POND_POS.x, STARLIGHT_POND_POS.z) + 0.135,
    STARLIGHT_POND_POS.z,
  );
  pondWaterMesh.receiveShadow = true;
  root.add(pondWaterMesh);

  const horizonPaletteNear = [0x285a3d, 0x326a46, 0x3d754c, 0x224e37, 0x44784a, 0x2c6047] as const;
  const horizonPaletteFar = [0x6a9d94, 0x76a89f, 0x5f918b, 0x80b0a8, 0x6e9f93, 0x66979c] as const;
  const horizonColorScratch = new Color();
  const horizonDummy = new Object3D();
  // 기존 예산(240그루 이하 · 2 draw calls) 안에서 앞층(산기슭 132) · 뒤층(능선 104)으로 크기·간격·명암 분리
  let horizonPlanted = 0;
  for (let i = 0; i < HORIZON_TREE_COUNT; i += 1) {
    const isBackLayer = i >= HORIZON_FRONT_COUNT;
    const layerIdx = isBackLayer ? i - HORIZON_FRONT_COUNT : i;
    const layerCount = isBackLayer ? HORIZON_BACK_COUNT : HORIZON_FRONT_COUNT;
    const baseAngle = (isBackLayer ? Math.PI / layerCount : 0) + (layerIdx / layerCount) * Math.PI * 2;
    const angleJitter = (hash2(i * 1.91, 3.73) - 0.5) * (isBackLayer ? 0.052 : 0.036);
    const minR = isBackLayer ? WORLD_HORIZON_BACK_MIN_RADIUS : WORLD_HORIZON_FRONT_MIN_RADIUS;
    const maxR = isBackLayer ? WORLD_HORIZON_BACK_MAX_RADIUS : WORLD_HORIZON_FRONT_MAX_RADIUS;
    const waveAmp = isBackLayer ? 5.0 : 3.4;
    const groveWave =
      Math.sin(baseAngle * (isBackLayer ? 5.0 : 7.0) + (isBackLayer ? 1.7 : 0.6)) * waveAmp
      + Math.cos(baseAngle * (isBackLayer ? 9.0 : 13.0)) * (waveAmp * 0.55);
    const rawR = minR + hash2(i * 4.37, 11.29) * (maxR - minR) + groveWave * 0.42;
    const distR = Math.max(minR, Math.min(maxR, rawR));
    const ang = baseAngle + angleJitter;
    const tx = Math.cos(ang) * distR;
    const tz = Math.sin(ang) * distR;
    const groundY = getTerrainBaseHeight(tx, tz);
    if (groundY < 0.2) continue;
    // 외곽 언덕 랜드마크 2곳(서쪽 등대 · 동쪽 정자) 정상 시야 확보
    if (
      Math.hypot(tx - OUTER_LIGHTHOUSE_POS.x, tz - OUTER_LIGHTHOUSE_POS.z) < 12.0
      || Math.hypot(tx - OUTER_GAZEBO_POS.x, tz - OUTER_GAZEBO_POS.z) < 12.0
    ) {
      continue;
    }

    // 침엽 첨탑 · 중간 가문비 · 둥근 활엽 3종 실루엣을 근경 수목과 어울리는 크기로 축소하고 앞뒤 층 스케일 분리
    const shapeRoll = hash2(i * 7.13, 2.17);
    const isBroad = shapeRoll > 0.64;
    const isSlenderSpire = shapeRoll < 0.28;
    const sizeBoost = isBackLayer
      ? 0.68 + hash2(i * 3.19, 8.41) * 0.22
      : 0.90 + hash2(i * 3.19, 8.41) * 0.32;
    const widthJitter = 0.88 + hash2(i * 9.41, 4.73) * 0.24;
    const heightJitter = 0.88 + hash2(i * 6.83, 1.97) * 0.24;
    const trunkH = (isBroad ? 1.15 : isSlenderSpire ? 1.65 : 1.40) * sizeBoost;
    const trunkR = (isBroad ? 0.42 : 0.30) * sizeBoost;
    const yaw = hash2(tx * 0.3, tz * 0.3) * Math.PI * 2;
    const tiltX = (hash2(i * 5.1, 1.3) - 0.5) * 0.09;
    const tiltZ = (hash2(i * 2.7, 9.1) - 0.5) * 0.09;

    horizonDummy.position.set(tx, groundY - 0.52, tz);
    horizonDummy.rotation.set(tiltX, yaw, tiltZ);
    horizonDummy.scale.set(trunkR, trunkH, trunkR);
    horizonDummy.updateMatrix();
    horizonTrunkInst.setMatrixAt(horizonPlanted, horizonDummy.matrix);

    const baseW = isBroad ? 1.85 : isSlenderSpire ? 1.10 : 1.45;
    const baseH = isBroad ? 1.80 : isSlenderSpire ? 2.55 : 2.18;
    const canopyW = baseW * sizeBoost * widthJitter;
    const canopyH = baseH * sizeBoost * heightJitter;
    const canopyDepth = canopyW * (0.88 + hash2(i * 2.19, 7.31) * 0.24);
    horizonDummy.position.set(tx, groundY - 0.52 + trunkH * 0.70, tz);
    horizonDummy.rotation.set(tiltX, yaw, tiltZ);
    horizonDummy.scale.set(canopyW, canopyH, canopyDepth);
    horizonDummy.updateMatrix();
    horizonCanopyInst.setMatrixAt(horizonPlanted, horizonDummy.matrix);

    const pal = isBackLayer ? horizonPaletteFar : horizonPaletteNear;
    horizonColorScratch.setHex(pal[Math.floor(hash2(i * 8.17, 5.29) * pal.length) % pal.length]!);
    // 앞층(짙고 선명) · 뒤층(밝고 서늘) 명암 대비가 섞이지 않도록 절제된 미세 변주 적용
    horizonColorScratch.offsetHSL(
      (hash2(i * 1.37, 9.91) - 0.5) * 0.025,
      (hash2(i * 3.81, 2.47) - 0.5) * 0.05,
      (hash2(i * 6.13, 7.09) - 0.5) * 0.035,
    );
    horizonCanopyInst.setColorAt(horizonPlanted, horizonColorScratch);
    horizonPlanted += 1;
  }
  horizonTrunkInst.count = horizonPlanted;
  horizonCanopyInst.count = horizonPlanted;
  horizonTrunkInst.instanceMatrix.needsUpdate = true;
  horizonCanopyInst.instanceMatrix.needsUpdate = true;
  if (horizonCanopyInst.instanceColor) horizonCanopyInst.instanceColor.needsUpdate = true;
  horizonTrunkInst.computeBoundingSphere();
  horizonCanopyInst.computeBoundingSphere();
  horizonTrunkInst.matrixAutoUpdate = false;
  horizonTrunkInst.updateMatrix();
  horizonCanopyInst.matrixAutoUpdate = false;
  horizonCanopyInst.updateMatrix();
  root.add(horizonTrunkInst, horizonCanopyInst);

  function getGroundHeight(x: number, z: number): number {
    const bridgeY = getBridgeDeckHeight(x, z) ?? regionField.deckHeight(x, z);
    const terrainY = getTerrainBaseHeight(x, z);
    return bridgeY !== null ? Math.max(terrainY, bridgeY) : terrainY;
  }

  function isOnDeck(x: number, z: number): boolean {
    return getBridgeDeckHeight(x, z) !== null || regionField.deckHeight(x, z) !== null;
  }

  function isWaterBlocked(x: number, z: number): boolean {
    if (regionField.isBlocked(x, z, getTerrainBaseHeight)) return true;
    if (Math.abs(x) >= BROOK_SPAN_HALF_X + 2.5) return false;
    const bp = brookProfileInto(x, brookScratchWater);
    if (Math.abs(z - bp.centerZ) >= bp.halfWidth * 1.48 + 0.35) return false;
    if (isOnDeck(x, z)) return false;
    return getTerrainBaseHeight(x, z) < -0.02;
  }

  function isWalkable(x: number, z: number, actorRadius = 0.46): boolean {
    const lim = WORLD_PLAY_RADIUS - 0.5;
    if (x * x + z * z > lim * lim) return false;
    if (isWaterBlocked(x, z)) return false;
    const queryPad = actorRadius + maxColliderRadius;
    const hitCount = colliderGrid.queryBox(
      x - queryPad,
      z - queryPad,
      x + queryPad,
      z + queryPad,
      gridQueryScratch,
    );
    for (let k = 0; k < hitCount; k += 1) {
      const col = colliders[gridQueryScratch[k]!]!;
      const minR = col.r + actorRadius;
      const dx = x - col.x;
      const dz = z - col.z;
      if (dx * dx + dz * dz < minR * minR) return false;
    }
    return true;
  }

  function resolveMovement(curX: number, curZ: number, nextX: number, nextZ: number, actorRadius = 0.45): { x: number; z: number } {
    let rx = nextX;
    let rz = nextZ;

    // 1. 외곽 목장 경계 (플레이 반경 부드러운 원형 클램프)
    const distFromOrigin2 = rx * rx + rz * rz;
    if (distFromOrigin2 > WORLD_PLAY_RADIUS * WORLD_PLAY_RADIUS) {
      const s = WORLD_PLAY_RADIUS / Math.sqrt(distFromOrigin2);
      rx *= s;
      rz *= s;
    }

    // 2. 건물·나무·우물·모닥불 원형 슬라이딩 충돌 해소 (2패스 반복으로 인접 콜라이더 간 끼임·관통 방지, 0-GC 공간 격자 조회)
    const queryPad = actorRadius + maxColliderRadius;
    for (let pass = 0; pass < 2; pass += 1) {
      let pushed = false;
      const hitCount = colliderGrid.queryBox(
        rx - queryPad,
        rz - queryPad,
        rx + queryPad,
        rz + queryPad,
        gridQueryScratch,
      );
      for (let k = 0; k < hitCount; k += 1) {
        const col = colliders[gridQueryScratch[k]!]!;
        const minR = col.r + actorRadius;
        const dx = rx - col.x;
        const dz = rz - col.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < minR * minR) {
          if (d2 > 0.0001 * 0.0001) {
            const invD = minR / Math.sqrt(d2);
            rx = col.x + dx * invD;
            rz = col.z + dz * invD;
          } else {
            rx = curX;
            rz = curZ;
          }
          pushed = true;
        }
      }
      if (!pushed) break;
    }

    // 3. 시냇물 침수 방지 (양쪽 목교 난간 슬라이딩 + 강변 슬라이딩)
    if (isWaterBlocked(rx, rz)) {
      let resolvedOnBridge = false;
      for (let bi = 0; bi < BRIDGE_CACHE.length; bi += 1) {
        const bc = BRIDGE_CACHE[bi]!;
        const bridge = bc.spec;
        const curDx = curX - bridge.x;
        const curDz = curZ - bridge.z;
        const curLocalX = curDx * bc.cosYaw - curDz * bc.sinYaw;
        const curLocalZ = curDx * bc.sinYaw + curDz * bc.cosYaw;
        if (Math.abs(curLocalX) <= bridge.deckHalfWidth && Math.abs(curLocalZ) <= bridge.halfSpan + 0.5) {
          const nextDx = rx - bridge.x;
          const nextDz = rz - bridge.z;
          const nextLocalX = nextDx * bc.cosYaw - nextDz * bc.sinYaw;
          const nextLocalZ = nextDx * bc.sinYaw + nextDz * bc.cosYaw;
          const clampedLocalX = Math.max(-bridge.walkHalfWidth, Math.min(bridge.walkHalfWidth, nextLocalX));
          const clampedLocalZ = Math.max(-bridge.halfSpan, Math.min(bridge.halfSpan, nextLocalZ));
          const slidX = bridge.x + clampedLocalX * bc.cosYaw + clampedLocalZ * bc.sinYaw;
          const slidZ = bridge.z - clampedLocalX * bc.sinYaw + clampedLocalZ * bc.cosYaw;
          if (!isWaterBlocked(slidX, slidZ)) {
            rx = slidX;
            rz = slidZ;
            resolvedOnBridge = true;
            break;
          }
        }
      }
      if (!resolvedOnBridge) {
        if (!isWaterBlocked(rx, curZ)) {
          rz = curZ;
        } else if (!isWaterBlocked(curX, rz)) {
          rx = curX;
        } else {
          rx = curX;
          rz = curZ;
        }
      }
    }

    return { x: rx, z: rz };
  }

  // ─── InstancedBucketBuilder & GLB 인스탠싱 기반 고디테일 오브젝트 빌더 ───────────

  const INSTANCED_SLOT_TARGET_HEIGHTS: Partial<Record<WorldModelSlot, number>> = {
    "tree-oak": 3.65,
    "tree-pine": 4.15,
    "tree-blossom": 3.55,
    "tree-maple": 3.70,
    "tree-snow-pine": 4.25,
    bush: 0.92,
    streetlamp: 3.05,
    "district-tier0": 1.92,
    "district-tier1": 2.15,
    "district-tier1-b": 2.25,
    "district-tier1-c": 2.20,
    "district-tier2": 3.10,
    "district-tier2-b": 3.15,
    "district-tier2-c": 3.05,
    "district-tier3": 4.15,
    "district-tier3-b": 4.25,
    "district-tier3-c": 4.10,
    "district-tier4": 5.75,
    "district-tier4-b": 5.75,
    "district-tier4-c": 5.65,
    "district-tier5": 5.60,
    "district-tier5-b": 5.85,
    "district-tier5-c": 5.65,
    "village-gate-wood": 3.40,
    "village-gate-stone": 3.90,
    "village-signpost": 1.88,
    "river-rock": 0.52,
    reeds: 1.12,
    lilypad: 0.19,
    flowerbed: 0.62,
    bench: 0.72,
    "lantern-arch": 3.15,
    "trophy-statue": 2.45,
    "plaza-pergola": 3.20,
    "road-milestone": 1.42,
    "tree-birch": 3.55,
    "tree-cypress": 4.05,
    "mossy-boulder": 1.24,
    "wildflower-cluster": 0.82,
    "tree-willow": 3.65,
    "stepping-stones": 0.36,
    "foothill-crag": 3.60,
    "ruin-arch": 3.30,
    "fallen-log": 0.84,
    "fern-cluster": 0.78,
    "hay-bale": 1.05,
  };
  let instancedSlotQueues = new Map<WorldModelSlot, InstancedSlotTransform[]>();
  let lastPlacedModelSamples: Record<string, readonly { readonly x: number; readonly z: number }[]> = {};
  interface LodInstancedEntry {
    readonly mesh: InstancedMesh;
    readonly category: "micro" | "tree" | "structure";
    readonly cx: number;
    readonly cz: number;
    readonly radius: number;
    readonly baseCastShadow: boolean;
  }
  const lodInstancedMeshes: LodInstancedEntry[] = [];

  function queueInstancedSlot(slot: WorldModelSlot, tf: InstancedSlotTransform): void {
    let list = instancedSlotQueues.get(slot);
    if (!list) {
      list = [];
      instancedSlotQueues.set(slot, list);
    }
    list.push(tf);
  }

  function addGrassClearZone(x: number, z: number, r: number): void {
    grassClearZones.push({ x, z, r });
  }

  function addGrassClearBox(cx: number, cz: number, halfW: number, halfD: number, rotY = 0): void {
    grassClearBoxes.push({
      cx,
      cz,
      halfW,
      halfD,
      cosY: Math.cos(rotY),
      sinY: Math.sin(rotY),
    });
  }

  function isPointInGrassClearBoxes(x: number, z: number, extraPad = 0): boolean {
    const hitCount = grassBoxGrid.queryBox(
      x - extraPad,
      z - extraPad,
      x + extraPad,
      z + extraPad,
      gridQueryScratch,
    );
    for (let k = 0; k < hitCount; k += 1) {
      const box = grassClearBoxes[gridQueryScratch[k]!]!;
      const dx = x - box.cx;
      const dz = z - box.cz;
      const localX = dx * box.cosY - dz * box.sinY;
      const localZ = dx * box.sinY + dz * box.cosY;
      if (Math.abs(localX) <= box.halfW + extraPad && Math.abs(localZ) <= box.halfD + extraPad) {
        return true;
      }
    }
    return false;
  }

  function addCameraOccluder(
    x: number,
    z: number,
    radius: number,
    height: number,
    minY?: number,
    kind?: CameraOccluder["kind"],
  ): void {
    cameraOccluders.push({
      x,
      z,
      radius,
      height,
      baseY: getGroundHeight(x, z),
      ...(minY !== undefined ? { minY } : {}),
      ...(kind !== undefined ? { kind } : {}),
    });
  }

  /**
   * 모든 사령관 마을 입구·스폰·착지 직후 3인칭 카메라 후방/3/4 측면 시야 회랑 판정.
   * 이 회랑 안에 대형 수목·벚나무를 심지 않아 최초 진입 및 18마을 전환 직후 수관 차폐를 원천 차단한다.
   */
  function isInVillageEntranceSightCorridor(tx: number, tz: number, extraLat = 0): boolean {
    for (let i = 0; i < currentVillages.length; i += 1) {
      const v = currentVillages[i]!;
      const gCos = Math.cos(v.gateAngle);
      const gSin = Math.sin(v.gateAngle);
      const dx = tx - v.x;
      const dz = tz - v.z;
      const along = dx * gCos + dz * gSin;
      const lateral = -dx * gSin + dz * gCos;
      const fanHalfW = 5.8 + Math.max(0, along - (v.radius - 2.6)) * 0.24 + extraLat;
      if (along >= v.radius - 2.6 && along <= v.radius + 12.8 && Math.abs(lateral) < fanHalfW) {
        return true;
      }
    }
    return false;
  }

  function mountTexturedPlaque(
    parent: Group,
    mat: MeshStandardMaterial,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    rotY: number,
    rotX = 0,
    geo: BufferGeometry = signPlaqueGeo,
  ): Mesh {
    const m = new Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rotX, rotY, 0, "YXZ");
    m.scale.set(width, height, 1);
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  function addContactShadow(
    b: InstancedBucketBuilder,
    x: number,
    z: number,
    radiusX: number,
    radiusZ = radiusX,
    rotY = 0,
  ): void {
    const gy = getTerrainBaseHeight(x, z);
    if (gy < 0.02) return;
    b.addPlane(
      contactShadowMat,
      [x, gy + 0.038, z],
      [radiusX * 2, 1, radiusZ * 2],
      rotY !== 0 ? [0, rotY, 0] : undefined,
      { renderOrder: 1 },
    );
  }

  const houseTint = { plaster: 0xffe9cb, footing: 0xc9dbfa, tower: 0xbccff6 };

  // 건물 박공은 벽 폭에서 경사를 정하고 그 선을 처마 끝까지 연장한다. 시설 차양과 같은 6개 인스턴스만 사용한다.
  function addHouseRoof(
    b: InstancedBucketBuilder,
    gable: MeshStandardMaterial,
    { x = 0, y, z = 0, width, depth, rise, eave, color }: {
      x?: number; y: number; z?: number; width: number; depth: number; rise: number; eave: number; color: number;
    },
  ): void {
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

  function addWindowLattice(b: InstancedBucketBuilder, glass: MeshStandardMaterial): void {
    // 창틀·유리·세로살·가로살의 전면 깊이를 달리해 비스듬히 보아도 빛과 격자가 겹치지 않는다.
    b.addBox(matTimber, [0, 0, 0], [0.78, 0.88, 0.14]);
    b.addBox(glass, [0, 0, 0.06], [0.61, 0.71, 0.06]);
    b.addBox(matTimber, [0, 0, 0.09], [0.055, 0.74, 0.06]);
    b.addBox(matTimber, [0, 0.09, 0.09], [0.64, 0.06, 0.08]);
  }

  function addFramedWindow(b: InstancedBucketBuilder, wx: number, wy: number, wz: number, rotY = 0, scale = 1, withFlowerBox = true): void {
    b.withFrame(wx, wy, wz, rotY, scale, () => {
      addWindowLattice(b, matWindow);
      if (withFlowerBox) {
        b.addBox(matWood, [0, -0.46, 0.11], [0.84, 0.15, 0.23]);
        const flowerColors = [0xf4b6c8, 0xf6e29c, 0xd4c4f4];
        flowerColors.forEach((hex, idx) => {
          b.addDodeca(matBlossomBase, [(idx - 1) * 0.23, idx === 1 ? -0.31 : -0.34, 0.16], [0.22, 0.18, 0.20], undefined, { color: hex, flat: true });
        });
      }
    });
  }

  const PASTEL_BLOSSOM_PALETTE = [
    0xf5b8cb, // 은은한 블러시 로즈
    0xf6e29c, // 차분한 버터크림 옐로
    0xd4c4f4, // 연라벤더 미스트
    0xb4d8f5, // 옅은 물망초 하늘
    0xf8cba8, // 부드러운 살구 피치
    0xfaf3e4, // 따뜻한 꽃눈 아이보리
  ] as const;

  const SAKURA_FLOWERBED_PALETTE = [
    0xf6c4d6, // 옅은 벚꽃 분홍
    0xfaf2f4, // 꽃눈 아이보리
    0xebb0c6, // 더스티 로즈
    0xf6e7b8, // 따뜻한 버터크림
    0xdecbf0, // 소프트 라일락
  ] as const;

  // V1: 정제된 원형 화단 공용 지오메트리 빌더 (베벨 곡면 석재 연석 · 둥근 흙 침대 · 아치형 잎 로제트 · 5엽 꽃송이)
  function createFlowerbedCurbGeometry(): BufferGeometry {
    const stoneCount = 12;
    const segsPerStone = 4;
    const radialSegs = stoneCount * segsPerStone;
    // 외곽 바닥 → 외벽 → 외곽 베벨 → 둥근 상단 크레스트 → 내곽 베벨 → 내벽
    const profile: readonly [number, number][] = [
      [0.775, -0.02],
      [0.76, 0.13],
      [0.722, 0.212],
      [0.665, 0.24],
      [0.608, 0.212],
      [0.575, 0.115],
    ];
    const stoneTones = [0xd6dce3, 0xc9d1da, 0xc0c9d3, 0xd4d0c8] as const;
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const tmpCol = new Color();
    const row = radialSegs + 1;

    for (let ip = 0; ip < profile.length; ip += 1) {
      const [baseR, baseY] = profile[ip]!;
      const profT = ip / (profile.length - 1);
      for (let ix = 0; ix <= radialSegs; ix += 1) {
        const wrappedIx = ix % radialSegs;
        const theta = (wrappedIx / radialSegs) * Math.PI * 2;
        const stoneIdx = Math.floor(wrappedIx / segsPerStone) % stoneCount;
        const inStone = wrappedIx % segsPerStone;
        const isJoint = inStone === 0;
        const stoneHeightOffset = ((stoneIdx * 5 + 3) % 3 - 1) * 0.011;
        const midR = 0.668;
        const rScale = isJoint ? 0.87 : 1.0 + (inStone === 2 ? 0.035 : 0.0);
        const r = midR + (baseR - midR) * rScale;
        const y = baseY <= 0 ? baseY : baseY + stoneHeightOffset - (isJoint ? 0.018 : 0.0);
        positions.push(Math.cos(theta) * r, y, Math.sin(theta) * r);
        uvs.push((ix / radialSegs) * 4.0, profT);

        tmpCol.setHex(stoneTones[stoneIdx % stoneTones.length]!);
        const seamShade = isJoint ? 0.84 : 1.0;
        const aoShade = ip === 0 ? 0.82 : ip === 5 ? 0.88 : 1.0;
        colors.push(tmpCol.r * seamShade * aoShade, tmpCol.g * seamShade * aoShade, tmpCol.b * seamShade * aoShade);
      }
    }

    for (let ip = 0; ip < profile.length - 1; ip += 1) {
      for (let ix = 0; ix < radialSegs; ix += 1) {
        const a = ip * row + ix;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
    geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return markSharedGeometry(geo);
  }

  function createFlowerbedSoilGeometry(): BufferGeometry {
    const radialSegs = 20;
    const rings: readonly [number, number][] = [
      [0.21, 0.218],
      [0.43, 0.192],
      [0.615, 0.148],
    ];
    const positions: number[] = [0, 0.228, 0];
    const uvs: number[] = [0, 0];
    const colors: number[] = [];
    const indices: number[] = [];
    const cCenter = new Color(0x5f4534);
    const cEdge = new Color(0x4a3527);
    const tmpCol = new Color();
    colors.push(cCenter.r, cCenter.g, cCenter.b);

    for (let ri = 0; ri < rings.length; ri += 1) {
      const [r, yBase] = rings[ri]!;
      const radNorm = r / 0.615;
      for (let ix = 0; ix < radialSegs; ix += 1) {
        const theta = (ix / radialSegs) * Math.PI * 2;
        const ripple = Math.sin(theta * 3 + ri * 1.7) * 0.007;
        positions.push(Math.cos(theta) * r, yBase + ripple, Math.sin(theta) * r);
        uvs.push(radNorm, (ix / radialSegs) * 2.0);
        tmpCol.copy(cCenter).lerp(cEdge, radNorm * 0.85);
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    // 중심 팬 (+Y 상향 와인딩)
    for (let ix = 0; ix < radialSegs; ix += 1) {
      const curr = 1 + ix;
      const next = 1 + ((ix + 1) % radialSegs);
      indices.push(0, next, curr);
    }
    // 동심 링 (+Y 상향 와인딩)
    for (let ri = 0; ri < rings.length - 1; ri += 1) {
      const innerStart = 1 + ri * radialSegs;
      const outerStart = 1 + (ri + 1) * radialSegs;
      for (let ix = 0; ix < radialSegs; ix += 1) {
        const nextIx = (ix + 1) % radialSegs;
        const i0 = innerStart + ix;
        const i1 = innerStart + nextIx;
        const o0 = outerStart + ix;
        const o1 = outerStart + nextIx;
        indices.push(i0, i1, o0, i1, o1, o0);
      }
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
    geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return markSharedGeometry(geo);
  }

  function createFlowerbedFoliageGeometry(): BufferGeometry {
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const tmpCol = new Color();

    const pushVert = (x: number, y: number, z: number, u: number, v: number, hex: number): number => {
      const idx = positions.length / 3;
      positions.push(x, y, z);
      uvs.push(u, v);
      tmpCol.setHex(hex);
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      return idx;
    };

    // 1) 중심부 낮은 부드러운 이끼/잎 쿠션 돔 (틈새 방지 + 입체 볼륨)
    const domes: readonly [number, number, number, number, number, number, number][] = [
      [0.0, 0.21, 0.0, 0.42, 0.145, 0.40, 0x457d4a],
      [0.18, 0.20, 0.12, 0.27, 0.115, 0.26, 0x518b52],
      [-0.17, 0.195, -0.11, 0.26, 0.11, 0.25, 0x3e7244],
    ];
    for (const [cx, cy, cz, rx, ry, rz, baseHex] of domes) {
      const segs = 12;
      const topIdx = pushVert(cx, cy + ry, cz, 0.5, 0.5, 0x5d995b);
      const midRingStart = positions.length / 3;
      for (let i = 0; i < segs; i += 1) {
        const a = (i / segs) * Math.PI * 2;
        const wob = 1.0 + Math.sin(a * 3 + cx * 5) * 0.08;
        pushVert(cx + Math.cos(a) * rx * 0.62 * wob, cy + ry * 0.62, cz + Math.sin(a) * rz * 0.62 * wob, 0.5 + Math.cos(a) * 0.3, 0.5 + Math.sin(a) * 0.3, baseHex);
      }
      const baseRingStart = positions.length / 3;
      for (let i = 0; i < segs; i += 1) {
        const a = (i / segs) * Math.PI * 2;
        const wob = 1.0 + Math.cos(a * 4 + cz * 5) * 0.07;
        pushVert(cx + Math.cos(a) * rx * wob, cy, cz + Math.sin(a) * rz * wob, 0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5, 0x35643b);
      }
      for (let i = 0; i < segs; i += 1) {
        const n = (i + 1) % segs;
        indices.push(topIdx, midRingStart + n, midRingStart + i);
        indices.push(midRingStart + i, midRingStart + n, baseRingStart + i);
        indices.push(midRingStart + n, baseRingStart + n, baseRingStart + i);
      }
    }

    // 2) 자연스럽게 휘어진 아치형 원예 잎사귀 16장 (외곽 10장 + 내곽 6장)
    const addArchingLeaf = (
      ox: number,
      oy: number,
      oz: number,
      yaw: number,
      len: number,
      width: number,
      archH: number,
      tipDrop: number,
      baseHex: number,
      tipHex: number,
    ): void => {
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      const toW = (lx: number, ly: number, lz: number): [number, number, number] => [
        ox + c * lx - s * lz,
        oy + ly,
        oz + s * lx + c * lz,
      ];
      const v0 = pushVert(...toW(0, 0, 0), 0.5, 0.0, baseHex);
      const v1L = pushVert(...toW(len * 0.34, archH * 0.68, -width * 0.44), 0.15, 0.35, baseHex);
      const v1C = pushVert(...toW(len * 0.36, archH * 0.58, 0), 0.5, 0.35, baseHex);
      const v1R = pushVert(...toW(len * 0.34, archH * 0.68, width * 0.44), 0.85, 0.35, baseHex);
      const v2L = pushVert(...toW(len * 0.72, archH * 0.96, -width * 0.36), 0.2, 0.72, tipHex);
      const v2C = pushVert(...toW(len * 0.74, archH * 0.88, 0), 0.5, 0.72, tipHex);
      const v2R = pushVert(...toW(len * 0.72, archH * 0.96, width * 0.36), 0.8, 0.72, tipHex);
      const vTip = pushVert(...toW(len, archH - tipDrop, 0), 0.5, 1.0, tipHex);
      indices.push(
        v0, v1L, v1C,
        v0, v1C, v1R,
        v1L, v2L, v2C,
        v1L, v2C, v1C,
        v1C, v2C, v2R,
        v1C, v2R, v1R,
        v2L, vTip, v2C,
        v2C, vTip, v2R,
      );
    };

    for (let i = 0; i < 10; i += 1) {
      const ang = (i / 10) * Math.PI * 2 + (i % 2) * 0.14;
      const startR = 0.20 + (i % 3) * 0.04;
      addArchingLeaf(
        Math.cos(ang) * startR,
        0.215,
        Math.sin(ang) * startR,
        ang,
        0.37 + (i % 3) * 0.035,
        0.18 + (i % 2) * 0.03,
        0.13 + (i % 2) * 0.025,
        0.085,
        i % 2 === 0 ? 0x3b6e41 : 0x457c4a,
        i % 3 === 0 ? 0x6ea965 : 0x5d985a,
      );
    }
    for (let i = 0; i < 6; i += 1) {
      const ang = (i / 6) * Math.PI * 2 + 0.32;
      const startR = 0.06 + (i % 2) * 0.04;
      addArchingLeaf(
        Math.cos(ang) * startR,
        0.245,
        Math.sin(ang) * startR,
        ang,
        0.29 + (i % 2) * 0.03,
        0.16,
        0.17 + (i % 2) * 0.025,
        0.045,
        0x447b49,
        0x72ad68,
      );
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
    geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return markSharedGeometry(geo);
  }

  function createFlowerbedBlossomGeometry(isSakura: boolean): BufferGeometry {
    const palette = isSakura ? SAKURA_FLOWERBED_PALETTE : PASTEL_BLOSSOM_PALETTE;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const tmpPetal = new Color();
    const tmpThroat = new Color();
    const tmpCenter = new Color(isSakura ? 0xfae7a8 : 0xf7df86);
    const upVec = new Vector3(0, 1, 0);
    const tiltDir = new Vector3();
    const qRot = new Quaternion();
    const vTmp = new Vector3();

    const pushVert = (x: number, y: number, z: number, col: Color): number => {
      const idx = positions.length / 3;
      positions.push(x, y, z);
      colors.push(col.r, col.g, col.b);
      return idx;
    };

    // 잎 쿠션 위로 자연스럽게 고개를 내민 5엽 컵형 꽃송이 11송이
    const blooms: readonly [number, number, number, number, number, number][] = [
      [0.02, 0.41, 0.02, 0.132, 0.10, 0.25],
      [0.24, 0.365, 0.15, 0.122, 0.34, 0.55],
      [-0.23, 0.36, 0.14, 0.12, 0.36, 2.55],
      [0.16, 0.365, -0.22, 0.118, 0.35, -0.92],
      [-0.19, 0.355, -0.18, 0.116, 0.36, -2.35],
      [0.34, 0.32, -0.05, 0.106, 0.48, -0.12],
      [-0.02, 0.355, 0.29, 0.112, 0.42, 1.62],
      [-0.33, 0.315, -0.02, 0.102, 0.46, 3.04],
      [0.05, 0.335, -0.32, 0.105, 0.44, -1.42],
      [0.26, 0.31, 0.27, 0.098, 0.50, 0.78],
      [-0.26, 0.315, 0.26, 0.098, 0.50, 2.32],
    ];

    for (let bi = 0; bi < blooms.length; bi += 1) {
      const [bx, by, bz, radius, tiltRad, azim] = blooms[bi]!;
      const hex = palette[bi % palette.length]!;
      tmpPetal.setHex(hex);
      tmpThroat.copy(tmpPetal).lerp(tmpCenter, 0.52);

      tiltDir.set(Math.cos(azim) * Math.sin(tiltRad), Math.cos(tiltRad), Math.sin(azim) * Math.sin(tiltRad)).normalize();
      qRot.setFromUnitVectors(upVec, tiltDir);
      const toW = (lx: number, ly: number, lz: number): [number, number, number] => {
        vTmp.set(lx, ly, lz).applyQuaternion(qRot);
        return [bx + vTmp.x, by + vTmp.y, bz + vTmp.z];
      };

      const petals = isSakura ? 5 : 4 + bi % 3;
      const spin = bi * 0.68;
      const width = radius * (0.34 * 5 / petals);
      const lip = radius * (0.28 + 0.14 * Math.sin(spin * 2));
      // 1) 중심 수술 돔
      const cTop = pushVert(...toW(0, radius * 0.34, 0), tmpCenter);
      const cRing: number[] = [];
      for (let pi = 0; pi < petals; pi += 1) {
        const a = spin + (pi / petals) * Math.PI * 2;
        cRing.push(pushVert(...toW(Math.cos(a) * radius * 0.26, radius * 0.12, Math.sin(a) * radius * 0.26), tmpCenter));
      }
      for (let pi = 0; pi < petals; pi += 1) {
        const next = (pi + 1) % petals;
        indices.push(cTop, cRing[next]!, cRing[pi]!);
      }

      // 2) 부드럽게 오목한 5장 꽃잎
      for (let pi = 0; pi < petals; pi += 1) {
        const a = spin + (pi / petals) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const px = -sa;
        const pz = ca;
        const base = pushVert(...toW(ca * radius * 0.18, radius * 0.06, sa * radius * 0.18), tmpThroat);
        const midL = pushVert(...toW(ca * radius * 0.64 + px * width, radius * 0.24, sa * radius * 0.64 + pz * width), tmpPetal);
        const midR = pushVert(...toW(ca * radius * 0.64 - px * width, radius * 0.24, sa * radius * 0.64 - pz * width), tmpPetal);
        const tipL = pushVert(...toW(ca * radius * 0.96 + px * width * 0.60, lip, sa * radius * 0.96 + pz * width * 0.60), tmpPetal);
        const tipR = pushVert(...toW(ca * radius * 0.96 - px * width * 0.60, lip, sa * radius * 0.96 - pz * width * 0.60), tmpPetal);
        indices.push(
          base, midL, midR,
          midL, tipL, tipR,
          midL, tipR, midR,
        );
      }
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return markSharedGeometry(geo);
  }

  const flowerbedCurbGeo = createFlowerbedCurbGeometry();
  const flowerbedSoilGeo = createFlowerbedSoilGeometry();
  const flowerbedFoliageGeo = createFlowerbedFoliageGeometry();
  const flowerbedBlossomStdGeo = createFlowerbedBlossomGeometry(false);
  const flowerbedBlossomSakuraGeo = createFlowerbedBlossomGeometry(true);

  interface FlowerbedPlacement {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly rotY: number;
    readonly scale: number;
    readonly isSakura: boolean;
  }
  const flowerbedPlacements: FlowerbedPlacement[] = [];

  function addStorybookFlowerbed(
    _b: InstancedBucketBuilder,
    fx: number,
    fz: number,
    rotY: number,
    scale = 1.0,
    isSakura = false,
  ): void {
    const gy = getTerrainBaseHeight(fx, fz);
    if (gy < 0.05) return;
    flowerbedPlacements.push({ x: fx, y: gy, z: fz, rotY, scale, isSakura });
    // 석조 원형 화단 테두리(외곽 반경 ~0.77*scale) 충돌체 등록: 아바타·제독 배회 시 화단 파고듦 방지
    colliders.push({ x: fx, z: fz, r: 0.88 * scale });
  }

  function addTree(
    b: InstancedBucketBuilder,
    _parent: Group,
    tx: number,
    tz: number,
    scale: number,
    kind: "oak" | "pine" | "blossom" | "autumn" | "snow-pine" | "birch" | "cypress" | "willow",
    addCollider = true,
  ): void {
    const gy = getTerrainBaseHeight(tx, tz);
    if (gy < 0.08) return;
    const rotY = hash2(tx, tz) * Math.PI * 2;
    const toneSeed = hash2(tx * 1.91 + 7.3, tz * 2.17 - 3.1);
    const crownTiltX = (hash2(tx * 0.73, tz * 1.13) - 0.5) * 0.08;
    const crownTiltZ = (hash2(tz * 0.89, tx * 1.41) - 0.5) * 0.08;

    // 위치 시드로 생장 방향과 수관 폭을 따로 정해 같은 숲 안에서도 윤곽이 겹치지 않게 한다.
    const lean = crownTiltZ * 4.5;
    const fullness = 0.91 + 0.18 * hash2(tz + 4.1, tx - 8.8);
    // 176m 확장 초원 전 수종을 하나의 은은한 동화풍 회화 질감(부드러운 다층 수관·자연 수피·야간 감광)으로 통일
    b.withFrame(tx, gy, tz, rotY, scale, () => {
      if (kind === "pine" || kind === "snow-pine") {
        const isSnowPine = kind === "snow-pine";
        // 뿌리 플레어 + 자연 테이퍼링 수피 기둥
        b.add("treeBough", matTreeBark, [0, 0.18, 0], [0.56, 0.42, 0.56], undefined, { castShadow: true, receiveShadow: true });
        b.add("treeBough", matTreeBark, [0, 0.92, 0], [0.36, 1.72, 0.36], [crownTiltX * 0.5, 0, crownTiltZ * 0.5], { castShadow: true, receiveShadow: true });

        // 단색 원뿔 대신 다층 유기적 잎 클러스터로 겹쳐 쌓은 부드러운 침엽 수관 (삼각형·그림자 예산 절제)
        const basePal = isSnowPine
          ? [0x35646c, 0x42757e, 0x528890, 0x679ca4] as const
          : toneSeed > 0.5
            ? [0x326b49, 0x3e7e53, 0x4e915e, 0x62a46b] as const
            : [0x2f6448, 0x3b7854, 0x4c8b60, 0x5e9d6c] as const;

        const pineClusters: readonly [number, number, number, number, number, number, number, boolean][] = [
          [0.0, 1.34, 0.0, 2.08, 1.10, 2.00, 0, true],
          [0.34, 1.82, 0.22, 1.56, 0.94, 1.50, 1, false],
          [-0.24, 2.18, -0.18, 1.54, 0.96, 1.48, 1, true],
          [0.10, 2.86, 0.08, 1.18, 0.88, 1.14, 2, false],
          [0.0, 3.46, 0.0, 0.74, 0.86, 0.74, 3, true],
        ];
        for (let ci = 0; ci < pineClusters.length; ci += 1) {
          const [px, py, pz, sx, sy, sz, palIdx, castS] = pineClusters[ci]!;
          b.add("pineSkirt", matCrown,
            [px + lean * ci * 0.25, py, pz],
            [sx * fullness, sy * 1.23, sz],
            [px * 0.25, ci * 0.85 + toneSeed, pz * 0.25 - lean * 0.5],
            { color: basePal[palIdx]!, castShadow: castS, receiveShadow: true },
          );
          if (isSnowPine && (ci === 0 || ci === 2 || ci === 4)) {
            b.addDodeca(
              matSnowCap,
              [px + lean * ci * 0.25, py + sy * 0.32, pz],
              [sx * fullness * 0.58, sy * 0.47, sz * 0.58],
              [px * 0.25, ci * 0.7, pz * 0.25 - lean * 0.5],
              { flat: true, receiveShadow: true },
            );
          }
        }
      } else if (kind === "cypress") {
        // 부드러운 화염형 다층 사이프러스 (경량 3단 클러스터)
        b.add("treeBough", matTreeBark, [0, 0.18, 0], [0.42, 0.40, 0.42], undefined, { castShadow: true, receiveShadow: true });
        b.add("treeBough", matTreeBark, [0, 0.72, 0], [0.26, 1.15, 0.26], undefined, { castShadow: true, receiveShadow: true });
        const cPal = toneSeed > 0.5
          ? [0x35644a, 0x4c885f, 0x66a170] as const
          : [0x3b694c, 0x528d63, 0x6ea676] as const;
        const stacks: readonly [number, number, number, number, number, number, boolean][] = [
          [0.0, 1.32, 0.0, 1.24, 1.32, 0, true],
          [0.06, 2.34, -0.05, 1.00, 1.26, 1, true],
          [0.0, 3.30, 0.0, 0.62, 0.96, 2, false],
        ];
        for (const [px, py, pz, rXZ, rY, ci, castS] of stacks) {
          b.add("pineSkirt", matCrown, [px + lean * ci * 0.45, py, pz], [rXZ * fullness, rY * 1.26, rXZ * 0.94], [px * 1.2, ci * 0.9, pz * 1.2], {
            color: cPal[ci]!,
            castShadow: castS,
            receiveShadow: true,
          });
        }
      } else if (kind === "willow") {
        // 시냇가 수양버들: 살짝 기울어진 수피 기둥 + 둥근 상단 수관 + 부드럽게 늘어진 버들잎 커튼
        b.add("treeBough", matTreeBark, [0, 0.18, 0], [0.68, 0.42, 0.68], undefined, { castShadow: true, receiveShadow: true });
        b.add("treeBough", matTreeBark, [0.06, 0.84, 0.02], [0.44, 1.56, 0.44], [0.06, 0, -0.09], { castShadow: true, receiveShadow: true });
        b.add("treeBough", matTreeBark, [0.36, 1.42, 0.10], [0.20, 0.88, 0.20], [0.08, 0, -0.58]);
        b.add("treeBough", matTreeBark, [-0.28, 1.38, -0.14], [0.18, 0.82, 0.18], [-0.08, 0, 0.56]);

        const topCrowns: readonly [number, number, number, number, number, number][] = [
          [0.08, 2.28, 0.02, 1.88, 1.12, 0x82b87a],
          [0.52, 2.02, 0.26, 1.40, 0.92, 0x73ab6e],
          [-0.46, 2.00, -0.26, 1.38, 0.92, 0x6ca468],
        ];
        for (const [px, py, pz, rXZ, rY, hex] of topCrowns) {
          b.add("leafCrown", matCrown, [px, py, pz], [rXZ * fullness, rY, rXZ * 0.96], [px, pz, 0], {
            color: hex,
            castShadow: true,
            receiveShadow: true,
          });
        }
        // 늘어진 버들가지 잎 커튼 3줄
        for (let di = 0; di < 3; di += 1) {
          const ang = (di / 3) * Math.PI * 2 + 0.42;
          const dx = 0.08 + Math.cos(ang) * 0.86;
          const dz = 0.02 + Math.sin(ang) * 0.84;
          const drapeH = 1.35 + 0.46 * hash2(tx + di, tz);
          b.add("leafCrown", matCrown,
            [dx, 2.18 - drapeH * 0.5, dz],
            [0.58 * fullness, drapeH, 0.52],
            [Math.sin(ang) * 0.12, ang, -Math.cos(ang) * 0.12],
            { color: di % 2 === 0 ? 0x6ba56a : 0x7cb476, receiveShadow: true },
          );
        }
      } else {
        // 벚나무(blossom) · 활엽수(oak) · 자작나무(birch) · 단풍나무(autumn) 통합 동화풍 다층 수관
        const isBirch = kind === "birch";
        const isBlossom = kind === "blossom";
        const isAutumn = kind === "autumn";
        const trunkMat = isBirch ? matBarkBirch : matTreeBark;

        const trunkW = isBirch ? 0.34 : 0.48;
        const rootW = isBirch ? 0.50 : 0.72;
        const trunkH = isBirch ? 1.66 : 1.48;
        b.add("treeBough", trunkMat, [0, 0.18, 0], [rootW, 0.42, rootW], undefined, { castShadow: true, receiveShadow: true });
        b.add("treeBough", trunkMat, [0, trunkH * 0.52, 0], [trunkW, trunkH, trunkW], [crownTiltX, 0, crownTiltZ], { castShadow: true, receiveShadow: true });
        b.add("treeBough", trunkMat, [0.30, trunkH * 0.84, 0.11], [trunkW * 0.38, 0.98, trunkW * 0.38], [0.22, 0, -0.72 + lean * 0.5]);
        b.add("treeBough", trunkMat, [-0.27, trunkH * 0.81, -0.13], [trunkW * 0.36, 0.93, trunkW * 0.36], [-0.26, 0, 0.63 + lean * 0.5]);
        b.add("treeBough", trunkMat, [0.04, trunkH * 0.80, -0.22], [trunkW * 0.32, 0.64, trunkW * 0.32], [-0.58, 0, 0.08]);

        // 은은한 회화 3단 수관 톤 (하단 깊은 음영 → 중간 본색 → 상단 햇살 하이라이트)
        let baseHex: number;
        let midHex: number;
        let topHex: number;
        if (isBlossom) {
          baseHex = toneSeed > 0.5 ? 0xda8ea9 : 0xd689a4;
          midHex = toneSeed > 0.5 ? 0xebb0c5 : 0xe9aac0;
          topHex = toneSeed > 0.5 ? 0xf6d3df : 0xf4cddb;
        } else if (isAutumn) {
          baseHex = toneSeed > 0.5 ? 0xb54b2c : 0xbd5330;
          midHex = toneSeed > 0.5 ? 0xd97a32 : 0xdd8538;
          topHex = toneSeed > 0.5 ? 0xebae4a : 0xefb956;
        } else if (isBirch) {
          baseHex = toneSeed > 0.5 ? 0x558f5a : 0x5e9860;
          midHex = toneSeed > 0.5 ? 0x72ad6e : 0x7bb474;
          topHex = toneSeed > 0.5 ? 0x94c686 : 0x9bcc8d;
        } else {
          // oak
          baseHex = toneSeed > 0.5 ? 0x3e8249 : 0x45884d;
          midHex = toneSeed > 0.5 ? 0x559e58 : 0x5ca45c;
          topHex = toneSeed > 0.5 ? 0x77ba6c : 0x80c072;
        }

        const squashY = (isBlossom ? 0.58 : isBirch ? 1.02 : isAutumn ? 0.82 : 0.74) / fullness;
        const spreadXZ = (isBlossom ? 1.12 : isBirch ? 0.76 : isAutumn ? 0.96 : 1.02) * fullness;
        const crownLift = isBirch ? 0.20 : 0.0;

        // 4개 비대칭 겹침 유기 클러스터로 풍성하고 부드러운 동화풍 다층 수관 구성 (삼각형·그림자 패스 경량화)
        const puffs: readonly [number, number, number, number, number, boolean][] = [
          [lean, 2.36 + crownLift + (toneSeed - 0.5) * 0.28, 0.0, 1.78, topHex, true],
          [0.67 * spreadXZ, 1.82 + crownLift - lean, 0.24 * spreadXZ, 1.42, midHex, true],
          [-0.61 * spreadXZ, 1.91 + crownLift + lean, -0.29 * spreadXZ, 1.52, midHex, false],
          [-0.14 * spreadXZ, 1.71 + crownLift, 0.56 * spreadXZ, 1.32, baseHex, false],
        ];
        for (const [px, py, pz, diam, hex, castS] of puffs) {
          b.add("leafCrown", matCrown,
            [px, py, pz],
            [diam * 1.12 * spreadXZ, diam * squashY, diam * 1.06 * spreadXZ],
            [pz * 0.42, pz * 1.5 + toneSeed * 2, px * 0.27 + lean],
            { color: hex, castShadow: castS, receiveShadow: true },
          );
        }
      }
    });

    addContactShadow(b, tx, tz, 1.44 * scale, 1.44 * scale);
    addGrassClearZone(tx, tz, 1.22 * scale);
    // 줄기 + 실측 다층 수관(하단 수관 치마~상단 왕관) 전체를 차폐 대상으로 등록해 카메라 수관 침범 원천 차단
    addCameraOccluder(tx, tz, 0.44 * scale, 1.65 * scale, 0, "tree");
    const canopyR = (kind === "pine" || kind === "snow-pine" || kind === "cypress" ? 1.38 : 1.72) * scale;
    const canopyMinY = (kind === "pine" || kind === "snow-pine" || kind === "willow" ? 0.72 : 0.95) * scale;
    const canopyMaxY = (kind === "pine" || kind === "snow-pine" || kind === "cypress" ? 4.85 : 4.65) * scale;
    addCameraOccluder(tx, tz, canopyR, canopyMaxY, canopyMinY, "tree");
    if (addCollider) {
      colliders.push({ x: tx, z: tz, r: 0.42 * scale });
    }
  }

  // 덤불 곁 자연석은 석조물의 줄눈 대신 잔이끼 결을 입힌다. 적설 처리는 기존 돌과 같다.
  const matGladeRock = ownMat(matStone.clone());
  matGladeRock.map = textures.foliageMap;
  matGladeRock.bumpMap = textures.foliageBump;
  matGladeRock.bumpScale = 0.035;
  matGladeRock.customProgramCacheKey = matStone.customProgramCacheKey;
  matGladeRock.onBeforeCompile = matStone.onBeforeCompile;

  function addBushFrame(b: InstancedBucketBuilder, bx: number, gy: number, bz: number, scale: number): void {
    const rotY = hash2(bx, bz) * Math.PI * 2;
    const seed = hash2(bx * 2.13, bz * 1.79);
    const rise = (seed - 0.5) * 0.16;
    // 연두색 고무 덩어리 + 원색 사탕 구슬 제거 → 부드러운 다층 잎 덤불 + 표면에 또렷이 핀 파스텔 꽃송이(야간 감광 연동)
    b.withFrame(bx, gy, bz, rotY, scale, () => {
      b.add("leafCrown", matBushCrown, [0.0, 0.27 + rise * 0.5, 0.0], [0.98, 0.58 + rise, 0.92], [0.1, 0.3, 0], { color: 0x4b8f51, receiveShadow: true });
      b.add("leafCrown", matBushCrown, [0.34, 0.23 - rise * 0.5, 0.16], [0.74, 0.50 - rise, 0.62], [0.2, 1.1, -0.1], { color: 0x66a860, receiveShadow: true });
      b.add("leafCrown", matBushCrown, [-0.26, 0.21, -0.20], [0.64 + rise, 0.48, 0.62], [-0.1, 2.2, 0.1], { color: 0x417f48, receiveShadow: true });

      // 잎 돔 상단·측면 표면에 은은하고 또렷이 핀 파스텔 꽃송이 5송이 (낮 가시성 확보 · 야간 감광 연동)
      const blossomPts: readonly [number, number, number, number][] = [
        [0.06, 0.55 + rise, 0.08, 0.22],
        [0.42, 0.47 - rise, 0.22, 0.20],
        [-0.26, 0.44, -0.18, 0.17],
        [-0.14, 0.46 + rise * 0.65, 0.32, 0.17],
        [0.24, 0.45 + rise * 0.65, -0.26, 0.16],
      ];
      for (let bi = 0; bi < blossomPts.length; bi += 1) {
        const [fx, fy, fz, bs] = blossomPts[bi]!;
        const colHex = PASTEL_BLOSSOM_PALETTE[(bi + Math.floor(seed * PASTEL_BLOSSOM_PALETTE.length)) % PASTEL_BLOSSOM_PALETTE.length]!;
        b.add("bushBloom", matBushBlossom, [fx, fy, fz], [bs * 1.24, bs * 0.66, bs * 1.24], [fz * 1.6, bi + seed, -fx * 1.4], {
          color: colHex,
          receiveShadow: true,
        });
      }

      // 풍화 이끼 강돌 악센트
      b.addDodeca(matGladeRock, [-0.42, 0.13, 0.20], [0.68 + rise, 0.38 - rise, 0.52], [0.22, 0.8 + seed, 0.14], {
        flat: true, receiveShadow: true, color: seed > 0.5 ? 0xe2eab8 : 0xffedd7,
      });
      b.addDodeca(matGladeRock, [-0.60, 0.07, 0.34], [0.32, 0.18 + rise * 0.6, 0.26], [0.1, 1.4 - seed, 0.08], {
        flat: true, receiveShadow: true, color: 0xbfc9c1,
      });
    });
  }

  function addBushAndRockCluster(b: InstancedBucketBuilder, bx: number, bz: number, scale = 1.0): void {
    const gy = getTerrainBaseHeight(bx, bz);
    if (gy < 0.05) return;
    addBushFrame(b, bx, gy, bz, scale);
    addContactShadow(b, bx, bz, 0.88 * scale, 0.78 * scale);
    addGrassClearZone(bx, bz, 0.96 * scale);
  }

  function addPicket(b: InstancedBucketBuilder, x: number, y: number, z: number, yaw: number): void {
    b.addBox(matWood, [x, y + 0.33, z], [0.137, 0.728, 0.137], [0, yaw, 0]);
    // 덮개 아래쪽은 기둥 안에 묻혀 작은 박공만 보인다.
    b.addBox(matWoodLight, [x, y + 0.69, z], [0.119, 0.119, 0.165], [0, yaw, Math.PI / 4], { color: 0xdac4ad });
  }

  function addFenceRails(b: InstancedBucketBuilder, ax: number, ay: number, az: number, bx: number, bz: number): void {
    // 중앙 지면 높이를 쓰면 경사면에서 가로대가 빠진다. 양쪽 장부 높이에 끝을 맞춘다.
    const by = getTerrainBaseHeight(bx, bz);
    const span = Math.hypot(bx - ax, bz - az);
    const yaw = Math.atan2(bx - ax, bz - az);
    const pitch = Math.atan2(ay - by, span);
    const length = Math.hypot(span, by - ay);
    b.withFrame((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, yaw, 1, () => {
      b.addBox(matWoodLight, [0, 0.28, 0], [0.075, 0.083, length], [pitch, 0, 0], { color: 0xe7d7c2 });
      b.addBox(matWoodLight, [0, 0.54, 0], [0.082, 0.108, length], [pitch, 0, 0]);
    });
  }

  function addFenceRun(
    b: InstancedBucketBuilder, ax: number, az: number, bx: number, bz: number, posts: number,
    clear: (x: number, z: number, r: number) => void = addGrassClearZone,
  ): boolean {
    if (!isFenceSpanClearOfRoads(ax, az, bx, bz)) return false;
    const yaw = Math.atan2(bx - ax, bz - az);
    const dx = (bx - ax) / Math.max(1, posts - 1);
    const dz = (bz - az) / Math.max(1, posts - 1);
    for (let i = 0; i < posts; i += 1) {
      const px = ax + dx * i;
      const pz = az + dz * i;
      const py = getTerrainBaseHeight(px, pz);
      if (py < 0.05) continue;
      addPicket(b, px, py, pz, yaw);
      clear(px, pz, 0.42);
      if (i < posts - 1) addFenceRails(b, px, py, pz, px + dx, pz + dz);
    }
    return true;
  }

  function addHangingStreetlamp(b: InstancedBucketBuilder, lx: number, lz: number, armYaw = 0, registerLight = true): void {
    const gy = getTerrainBaseHeight(lx, lz);
    if (gy < 0.05) return;

    streetlampPoles.push({ x: lx, z: lz, yaw: armYaw });
    if (registerLight) {
      const worldBulbX = lx + Math.sin(armYaw) * 0.48;
      const worldBulbZ = lz + Math.cos(armYaw) * 0.48;
      streetlampAnchors.push(new Vector3(worldBulbX, gy + 0.18, worldBulbZ));
      lampGroundAnchors.push(new Vector3(worldBulbX, gy, worldBulbZ));
    }

    if (assetRegistry.hasCustomModel("streetlamp")) {
      queueInstancedSlot("streetlamp", {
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
    addContactShadow(b, lx, lz, 0.48, 0.48);
    addGrassClearZone(lx, lz, 0.68);
    addCameraOccluder(lx, lz, 0.30, 2.65, 0, "prop");
  }

  function addWoodenBench(b: InstancedBucketBuilder, bx: number, bz: number, yaw: number): void {
    const gy = getTerrainBaseHeight(bx, bz);
    if (gy < 0.05) return;
    if (assetRegistry.hasCustomModel("bench")) {
      queueInstancedSlot("bench", {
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
    addContactShadow(b, bx, bz, 0.98, 0.62, yaw);
    addGrassClearZone(bx, bz, 1.35);
    // 벤치 좌/우 쌍 원형 충돌체 (제독·NPC가 나무 벤치 판자/다리를 관통하지 않도록 차단)
    const benchCos = Math.cos(yaw);
    const benchSin = Math.sin(yaw);
    for (const lx of [-0.40, 0.40]) {
      const lz = -0.05;
      colliders.push({
        x: bx + lx * benchCos + lz * benchSin,
        z: bz - lx * benchSin + lz * benchCos,
        r: 0.34,
      });
    }
  }

  function addWoodenSignpost(
    b: InstancedBucketBuilder,
    parent: Group,
    sx: number,
    sz: number,
    yaw: number,
    isPlaza = false,
  ): void {
    const sy = getTerrainBaseHeight(sx, sz);
    if (sy < 0.08) return;
    // 외형 꾸미기 클로즈업 시 근접 나무 이정표 전체(기둥·표지판·데칼)를 함께 숨기고 원복할 수 있도록 단일 그룹으로 마운트
    const signGroup = new Group();
    signGroup.name = isPlaza ? "plaza-wooden-signpost" : "road-wooden-signpost";
    signGroup.position.set(sx, sy, sz);
    signGroup.rotation.y = yaw;

    const post = new Mesh(signPostGeo, matBark);
    post.castShadow = true;
    signGroup.add(post);

    const topArm = new Mesh(topArmGeo, matWoodLight);
    topArm.position.set(0.22, 1.50, 0);
    topArm.rotation.y = 0.34;
    signGroup.add(topArm);

    const botArm = new Mesh(botArmGeo, matWood);
    botArm.position.set(-0.20, 1.22, 0);
    botArm.rotation.y = -0.44;
    signGroup.add(botArm);

    signGroup.add(new Mesh(signHardwareGeo, matBrass));

    // 빈 나무 판자 방지: 양쪽 방향 화살표 안내 캔버스 텍스처 부착
    const topMat = isPlaza ? matPlazaSignRight : matRoadSignRight;
    const botMat = isPlaza ? matPlazaSignLeft : matRoadSignLeft;
    const placeArmDecals = (lx: number, ly: number, width: number, armRotY: number, mat: MeshStandardMaterial) => {
      const nX = Math.sin(armRotY) * 0.036;
      const nZ = Math.cos(armRotY) * 0.036;
      mountTexturedPlaque(signGroup, mat, lx + nX, ly, nZ, width, 0.17, armRotY, 0, directionPlaqueGeo);
    };
    placeArmDecals(0.22, 1.50, 0.88, 0.34, topMat);
    placeArmDecals(-0.20, 1.22, 0.80, -0.44, botMat);

    parent.add(signGroup);
    customizerClearableObjects.push({ obj: signGroup, x: sx, z: sz, mode: "tallProp" });

    addContactShadow(b, sx, sz, 0.52, 0.52);
    addGrassClearZone(sx, sz, 0.90);
    colliders.push({ x: sx, z: sz, r: 0.34 });
  }

  function registerBanner(x: number, y: number, z: number, baseRotY: number, colorHex: number, width = 0.92, height = 0.46): void {
    if (animatedBanners.length >= MAX_ANIM_BANNERS) return;
    animatedBanners.push({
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

  function registerFlame(x: number, y: number, z: number, scale = 1): void {
    if (animatedFlames.length >= MAX_ANIM_FLAMES) return;
    animatedFlames.push({
      x,
      y,
      z,
      scale,
      phase: x * 0.41 + z * 0.37,
    });
    campfireGroundAnchors.push(new Vector3(x, getTerrainBaseHeight(x, z), z));
  }

  function registerCrystal(x: number, y: number, z: number, scale: number, colorHex: number): void {
    if (animatedCrystals.length >= MAX_ANIM_CRYSTALS) return;
    animatedCrystals.push({
      x,
      y,
      z,
      scale,
      phase: x * 0.23 + z * 0.31,
      colorHex,
    });
  }

  /** 본부 길드 회관 & 풍차 시계탑 */
  function buildGrandGuildHall(b: InstancedBucketBuilder, parent: Group): void {
    const hx = PLAZA_LAYOUT.guildHall.x;
    const hz = PLAZA_LAYOUT.guildHall.z;
    const gy = getTerrainBaseHeight(hx, hz);

    smokePuffs.length = 0;
    for (let s = 0; s < 4; s += 1) {
      smokePuffs.push({
        phase: s * 0.25,
        baseX: hx - 1.85,
        baseY: gy + 4.65,
        baseZ: hz - 0.65,
        scale: 1.0,
        isGuildHall: true,
      });
    }

    if (assetRegistry.hasCustomModel("guild-hall")) {
      const hall = new Group();
      hall.position.set(hx, gy, hz);
      hall.rotation.y = PLAZA_LAYOUT.guildHall.rotationY;
      assetRegistry.mountSlot({
        slot: "guild-hall",
        container: hall,
        targetHeight: 5.35,
        requiredForInitialReveal: true,
        mountFallback: () => {},
        onMounted: (inst) => {
          const anchor = inst.anchors["smoke_anchor"];
          if (anchor) {
            hall.updateMatrixWorld(true);
            const world = anchor.clone().applyMatrix4(hall.matrixWorld);
            for (const puff of smokePuffs) {
              if (!puff.isGuildHall) continue;
              puff.baseX = world.x;
              puff.baseY = world.y;
              puff.baseZ = world.z;
            }
          }
        },
      });
      parent.add(hall);
    } else {
      b.withFrame(hx, gy, hz, 0, 1, () => {
        b.addBox(matStone, [0, 0.18, 0], [5.4, 0.36, 3.8], undefined, { castShadow: true, receiveShadow: true });
        b.addBox(matStoneDark, [0, 0.09, 2.12], [1.75, 0.18, 0.55], undefined, { receiveShadow: true });
        b.addBox(matPlaster, [0, 1.58, 0], [4.8, 2.45, 3.3], undefined, { castShadow: true, receiveShadow: true, color: houseTint.plaster });

        for (const cx of [-2.38, -0.82, 0.82, 2.38]) {
          for (const cz of [-1.64, 1.64]) {
            b.addBox(matTimber, [cx, 1.58, cz], [2.48, 0.18, 0.18], [0, 0, Math.PI / 2]);
          }
        }
        for (const by of [0.42, 1.55, 2.76]) {
          b.addBox(matTimber, [0, by, 1.65], [4.95, 0.14, 0.13]);
          b.addBox(matTimber, [0, by, -1.65], [4.95, 0.14, 0.13]);
        }

        b.addBox(matTimber, [0, 1.15, 1.66], [1.16, 1.58, 0.12]);
        b.addBox(matWood, [0, 1.12, 1.69], [1.44, 0.96, 0.16], [0, 0, Math.PI / 2]);
        b.addSphere(matBrass, [-0.10, 1.08, 1.76], [0.09, 0.09, 0.09]);
        b.addSphere(matBrass, [0.10, 1.08, 1.76], [0.09, 0.09, 0.09]);

        b.addBox(matRoofBase, [0, 2.08, 2.04], [2.08, 0.14, 1.10], [0.22, 0, 0], { color: TONE_ROOF_HEX.amber, castShadow: true });
        for (const px of [-0.78, 0.78]) {
          b.addCylinder(matTimber, [px, 1.18, 2.36], [0.14, 1.68, 0.14], undefined, { tapered: true });
        }

        addFramedWindow(b, -1.58, 1.68, 1.66, 0, 1, true);
        addFramedWindow(b, 1.58, 1.68, 1.66, 0, 1, true);

        addHouseRoof(b, matPlaster, { y: 2.80, width: 4.80, depth: 3.30, rise: 1.80, eave: 0.44, color: TONE_ROOF_HEX.moss });

        b.addBox(matStoneDark, [-1.85, 3.55, -0.65], [0.56, 1.85, 0.56], undefined, { castShadow: true });
        b.addBox(matStone, [-1.85, 4.50, -0.65], [0.68, 0.14, 0.68]);
      });
    }

    addContactShadow(b, hx, hz + 0.15, 3.55, 2.75);
    // 야간 길드 회관 좌/우 창빛의 바닥 온기 번짐 (동적 PointLight 미추가, nightFactor 연동 저알파 글로우)
    const hallYaw = PLAZA_LAYOUT.guildHall.rotationY;
    const hallCos = Math.cos(hallYaw);
    const hallSin = Math.sin(hallYaw);
    for (const localWinX of [-1.52, 1.52]) {
      const localWinZ = 3.05;
      const gwx = hx + localWinX * hallCos + localWinZ * hallSin;
      const gwz = hz - localWinX * hallSin + localWinZ * hallCos;
      const gwy = Math.max(gy, getTerrainBaseHeight(gwx, gwz));
      windowGroundAnchors.push({
        x: gwx,
        y: gwy,
        z: gwz,
        yaw: hallYaw,
        width: 3.95,
        depth: 3.35,
      });
    }
    addGrassClearZone(hx, hz + 0.15, 3.95);
    addGrassClearBox(hx, hz + 0.15, 3.35, 2.55, 0);
    addCameraOccluder(hx, hz + 0.15, 2.85, 5.4, 0, "building");
    colliders.push({ x: hx, z: hz + 0.15, r: 2.95 });

    // 우측 풍차 시계탑 (길드 회관·퀘스트 게시판과 1.7~2.2m+ 개방 통로 확보)
    const mx = PLAZA_LAYOUT.windmill.x;
    const mz = PLAZA_LAYOUT.windmill.z;
    const mgy = getTerrainBaseHeight(mx, mz);
    const hasCustomWindmill = assetRegistry.hasCustomModel("windmill");
    windmillBlades.visible = !hasCustomWindmill;
    windmillBlades.position.set(mx, mgy + 3.55, mz + 1.25);

    if (hasCustomWindmill) {
      const mill = new Group();
      mill.position.set(mx, mgy, mz);
      assetRegistry.mountSlot({
        slot: "windmill",
        container: mill,
        targetHeight: 6.25,
        requiredForInitialReveal: true,
        mountFallback: () => {},
        onMounted: (inst) => {
          windmillBlades.visible = false;
          if (inst.bladePivot) customBladePivots.push(inst.bladePivot);
        },
      });
      parent.add(mill);
    } else {
      b.withFrame(mx, mgy, mz, 0, 1, () => {
        b.addCylinder(matStone, [0, 0.47, 0], [2.65, 0.95, 2.65], undefined, { tapered: true, castShadow: true, receiveShadow: true });
        b.addCylinder(matPlaster, [0, 2.42, 0], [2.20, 3.05, 2.20], undefined, { tapered: true, castShadow: true, receiveShadow: true, color: houseTint.plaster });
        b.addCylinder(matWood, [0, 0.95, 0], [2.48, 0.21, 2.48]);
        b.addCone(matRoofBase, [0, 4.65, 0], [2.32, 1.48, 2.32], undefined, { color: TONE_ROOF_HEX.cerulean, castShadow: true });
        b.addSphere(matBrass, [0, 5.42, 0], [0.22, 0.30, 0.22]);
        addFramedWindow(b, 0, 2.35, 1.02, 0, 0.76, false);
        b.addCylinder(matTimber, [0, 3.55, 0.96], [0.20, 0.65, 0.20], [Math.PI * 0.5, 0, 0]);
      });
      parent.add(windmillBlades);
    }

    addContactShadow(b, mx, mz, 2.05, 2.05);
    addGrassClearZone(mx, mz, 2.45);
    addCameraOccluder(mx, mz, 1.65, 6.4, 0, "building");
    colliders.push({ x: mx, z: mz, r: 1.55 });
  }

  /** 중앙 광장 우물 · 모닥불 · 이정표 · 벤치 · 길드 퀘스트 게시판 */
  function buildPlazaCommons(b: InstancedBucketBuilder, parent: Group): void {
    const courtY = getTerrainBaseHeight(0, -1.6);
    addGrassClearZone(0, -1.6, 4.4);
    // 자연스럽게 크기·타원 비율·색감에 변주를 준 넓힌 광장 디딤돌 링 (단일 회색 원판 반복 느낌 제거)
    const plazaStonePalette = [0xd6cfc2, 0xc8c2b6, 0xbec1b4, 0xcfc7b8];
    for (let ring = 0; ring < 16; ring += 1) {
      const ang = (ring / 16) * Math.PI * 2 + (hash2(ring * 3.1, 1.7) - 0.5) * 0.08;
      const rad = 4.95 + hash2(ring * 2.3, 4.9) * 0.45;
      const sx = 0.88 + hash2(ring * 5.1, 2.1) * 0.38;
      const sz = 0.78 + hash2(ring * 7.3, 3.3) * 0.34;
      const px = Math.cos(ang) * rad;
      const pz = -1.6 + Math.sin(ang) * rad;
      const py = getTerrainBaseHeight(px, pz) + 0.022;
      b.addCylinder(
        ring % 3 === 0 ? matStoneDark : matStone,
        [px, py, pz],
        [sx, 0.045, sz],
        [0, ang + hash2(ring, 9.2) * 1.4, 0],
        { color: plazaStonePalette[ring % plazaStonePalette.length], receiveShadow: true },
      );
      addContactShadow(b, px, pz, sx * 0.56, sz * 0.56, ang);
    }
    // 길드 회관 현관·우물·모닥불·원탁·남측 양쪽 목교로 이어지는 보조 디딤돌
    const accentStones: readonly [number, number, number, number][] = [
      [0.12, -7.85, 0.98, 0.76],
      [-0.32, -6.55, 0.84, 0.68],
      [-3.15, -3.25, 0.80, 0.66],
      [2.85, -0.25, 0.84, 0.70],
      [-6.85, -4.85, 0.82, 0.68],
      [4.95, -3.65, 0.82, 0.66],
      // 광장 남측 → 동/서 중앙 목교 자연 동선 유도 디딤돌
      [1.85, 4.35, 0.86, 0.72],
      [4.05, 5.85, 0.84, 0.68],
      [6.25, 7.15, 0.82, 0.68],
      [-2.15, 4.45, 0.86, 0.72],
      [-5.65, 5.75, 0.84, 0.68],
      [-8.85, 6.85, 0.82, 0.68],
    ];
    for (let si = 0; si < accentStones.length; si += 1) {
      const [ax, az, asx, asz] = accentStones[si]!;
      const ay = getTerrainBaseHeight(ax, az) + 0.020;
      b.addCylinder(
        matStone,
        [ax, ay, az],
        [asx, 0.042, asz],
        [0, si * 0.95, 0],
        { color: plazaStonePalette[(si + 1) % plazaStonePalette.length], receiveShadow: true },
      );
    }

    // 석조 소원 우물 (PLAZA_LAYOUT 단일 소스)
    const wx = PLAZA_LAYOUT.well.x;
    const wz = PLAZA_LAYOUT.well.z;
    const wy = getTerrainBaseHeight(wx, wz);
    if (assetRegistry.hasCustomModel("well")) {
      const wellGroup = new Group();
      wellGroup.position.set(wx, wy, wz);
      assetRegistry.mountSlot({
        slot: "well",
        container: wellGroup,
        onMounted: bindWellWater,
        targetHeight: 2.45,
        requiredForInitialReveal: true,
        mountFallback: () => {},
      });
      parent.add(wellGroup);
    } else {
      b.withFrame(wx, wy, wz, 0, 1, () => {
        b.addCylinder(matStoneDark, [0, 0.09, 0], [1.84, 0.18, 1.84], undefined, { tapered: true, receiveShadow: true });
        b.addCylinder(matStone, [0, 0.44, 0], [1.50, 0.68, 1.50], undefined, { castShadow: true, receiveShadow: true });
        b.addTorus(matStoneDark, [0, 0.78, 0], [1.42, 1.42, 1.42]);
        // 중심 좌표는 유지하고 수면 윗면만 석재 마개(0.78) 위로 드러낸다.
        b.addCylinder(matWaterTile, [0, 0.66, 0], [1.20, 0.26, 1.20]);
        for (const px of [-0.66, 0.66]) {
          b.addBox(matTimber, [px, 1.12, 0], [0.11, 1.35, 0.11]);
        }
        b.addCylinder(matWood, [0, 1.46, 0], [0.14, 1.32, 0.14], [0, 0, Math.PI * 0.5]);
        b.addCylinder(matWood, [0, 1.08, 0], [0.26, 0.22, 0.26], undefined, { tapered: true });
        b.addPitchedRoof(matRoofBase, matPlaster, matTimber, {
          y: 1.76,
          width: 1.62,
          height: 0.62,
          depth: 1.24,
          roofColor: TONE_ROOF_HEX.cerulean,
          includeGableWall: false,
          castShadow: true,
        });
      });
    }
    addContactShadow(b, wx, wz, 1.35, 1.35);
    addGrassClearZone(wx, wz, 1.55);
    addCameraOccluder(wx, wz, 0.95, 2.5);
    colliders.push({ x: wx, z: wz, r: 1.02 });

    // 광장 모닥불 (PLAZA_LAYOUT 단일 소스 — Blender 둥근 강돌 화덕·숯불·교차 장작 GLB 우선)
    const fx = PLAZA_LAYOUT.campfire.x;
    const fz = PLAZA_LAYOUT.campfire.z;
    const fy = getTerrainBaseHeight(fx, fz);
    if (assetRegistry.hasCustomModel("campfire")) {
      const campfireGroup = new Group();
      campfireGroup.position.set(fx, fy, fz);
      assetRegistry.mountSlot({
        slot: "campfire",
        container: campfireGroup,
        scale: 1.0,
        requiredForInitialReveal: true,
        mountFallback: () => {},
      });
      parent.add(campfireGroup);
    } else {
      for (let i = 0; i < 10; i += 1) {
        const a = (i / 10) * Math.PI * 2;
        b.addDodeca(
          i % 2 === 0 ? matStone : matStoneDark,
          [fx + Math.cos(a) * 0.74, fy + 0.08, fz + Math.sin(a) * 0.74],
          [0.42, 0.26, 0.36],
          [a, a * 0.7, 0.2],
          { flat: true, receiveShadow: true },
        );
      }
      for (let l = 0; l < 3; l += 1) {
        b.addCylinder(matBark, [fx, fy + 0.12, fz], [0.18, 0.96, 0.18], [0, (l * Math.PI) / 3 + 0.2, Math.PI * 0.5]);
      }
    }
    registerFlame(fx, fy + 0.14, fz, 1.0);
    addContactShadow(b, fx, fz, 1.15, 1.15);
    addGrassClearZone(fx, fz, 1.70);
    colliders.push({ x: fx, z: fz, r: 0.92 });

    addWoodenBench(b, PLAZA_LAYOUT.benchEast.x, PLAZA_LAYOUT.benchEast.z, PLAZA_LAYOUT.benchEast.rotationY);
    addWoodenBench(b, PLAZA_LAYOUT.benchSouth.x, PLAZA_LAYOUT.benchSouth.z, PLAZA_LAYOUT.benchSouth.rotationY);

    // 나무 이정표 (PLAZA_LAYOUT 단일 소스)
    addWoodenSignpost(b, parent, PLAZA_LAYOUT.signpost.x, PLAZA_LAYOUT.signpost.z, PLAZA_LAYOUT.signpost.rotationY, true);

    // 5. 중앙 광장 3D 길드 퀘스트 게시판 (WORLD_NOTICE_BOARD_POS: 북동쪽 가로등 옆, 풍차 비충돌)
    const nbx = WORLD_NOTICE_BOARD_POS.x;
    const nbz = WORLD_NOTICE_BOARD_POS.z;
    const nby = getTerrainBaseHeight(nbx, nbz);
    questBoardBaseY = nby;
    const nbYaw = Math.atan2(0 - nbx, -1.5 - nbz);
    if (assetRegistry.hasCustomModel("quest-board")) {
      const boardGroup = new Group();
      boardGroup.position.set(nbx, nby, nbz);
      boardGroup.rotation.y = nbYaw;
      assetRegistry.mountSlot({
        slot: "quest-board",
        container: boardGroup,
        targetHeight: 2.65,
        requiredForInitialReveal: true,
        mountFallback: () => {},
      });
      parent.add(boardGroup);
    } else {
      b.withFrame(nbx, nby, nbz, nbYaw, 1, () => {
        // 석조 받침대
        b.addBox(matStone, [0, 0.08, 0], [2.15, 0.16, 0.78], undefined, { receiveShadow: true });
        // 원목 양기둥 + 받침 버팀목
        for (const px of [-0.88, 0.88]) {
          b.addBox(matTimber, [px, 1.12, 0], [0.16, 2.08, 0.16], undefined, { castShadow: true, receiveShadow: true });
          b.addBox(matWood, [px, 0.24, 0], [0.24, 0.20, 0.42]);
        }
        // 게시판 목재 프레임 & 코르크 보드 판
        b.addBox(matTimber, [0, 1.38, 0], [1.82, 1.16, 0.12], undefined, { castShadow: true, receiveShadow: true });
        b.addBox(matWoodLight, [0, 1.38, 0.02], [1.62, 0.96, 0.11]);
        b.addBox(matWood, [0, 0.84, 0.11], [1.74, 0.08, 0.16]);

        // 고정된 종이 의뢰서 4장 + 컬러 왁스 실 핀
        const notices: readonly [number, number, number, number, number, number][] = [
          [-0.46, 1.56, 0.36, 0.42, 0.06, TONE_ROOF_HEX.crimson],
          [0.04, 1.54, 0.38, 0.40, -0.05, TONE_ROOF_HEX.cerulean],
          [0.50, 1.58, 0.34, 0.38, 0.08, TONE_ROOF_HEX.amber],
          [-0.22, 1.10, 0.44, 0.34, -0.04, TONE_ROOF_HEX.moss],
        ];
        for (const [nx, ny, nw, nh, rotZ, pinHex] of notices) {
          b.addBox(matParchment, [nx, ny, 0.09], [nw, nh, 0.02], [0, 0, rotZ]);
          b.addSphere(matAccentBase, [nx, ny + nh * 0.36, 0.11], [0.065, 0.065, 0.065], undefined, { color: pinHex });
        }
        // 우하단 작은 봉인 두루마리 1장
        b.addBox(matParchment, [0.36, 1.12, 0.09], [0.38, 0.36, 0.02], [0, 0, 0.05]);
        b.addSphere(matBrass, [0.36, 1.25, 0.11], [0.07, 0.07, 0.07]);

        // 박공 지붕 차양
        b.addPitchedRoof(matRoofBase, matPlaster, matTimber, {
          y: 2.02,
          width: 2.16,
          height: 0.54,
          depth: 0.96,
          roofColor: TONE_ROOF_HEX.amber,
          includeGableWall: false,
          castShadow: true,
          receiveShadow: true,
        });

        // 상단 황동 등불 (처마 아래 매달림)
        b.addCylinder(matBrass, [0, 2.26, 0.38], [0.06, 0.22, 0.06]);
        b.addCone(matIron, [0, 2.14, 0.38], [0.26, 0.10, 0.26]);
        b.addCylinder(matLanternGlass, [0, 2.00, 0.38], [0.18, 0.22, 0.18]);
        b.addSphere(matBrass, [0, 1.88, 0.38], [0.10, 0.10, 0.10]);
      });
    }
    questAlertGroup.position.set(nbx, nby + 3.05, nbz);
    addContactShadow(b, nbx, nbz, 1.25, 0.78, nbYaw);
    addGrassClearZone(nbx, nbz, 1.55);
    addCameraOccluder(nbx, nbz, 0.95, 2.7);
    colliders.push({ x: nbx, z: nbz, r: 0.88 });

    // 6. 중앙 광장 좌측 앞마당 「함대 소집 종 (Parade Bell)」 목재 종루 + 황금 청동 종 (정면 남쪽 정렬로 양기둥이 종을 깔끔하게 감쌈)
    const pbx = PARADE_BELL_POS.x;
    const pbz = PARADE_BELL_POS.z;
    const pby = getTerrainBaseHeight(pbx, pbz);
    const pbYaw = 0;
    if (assetRegistry.hasCustomModel("parade-bell")) {
      const bellFrameGroup = new Group();
      bellFrameGroup.position.set(pbx, pby, pbz);
      bellFrameGroup.rotation.y = pbYaw;
      assetRegistry.mountSlot({
        slot: "parade-bell",
        container: bellFrameGroup,
        targetHeight: 2.85,
        requiredForInitialReveal: true,
        mountFallback: () => {},
      });
      parent.add(bellFrameGroup);
    } else {
      b.withFrame(pbx, pby, pbz, pbYaw, 1, () => {
        // 석조 받침대
        b.addBox(matStone, [0, 0.10, 0], [1.46, 0.20, 0.96], undefined, { receiveShadow: true });
        b.addBox(matStoneDark, [0, 0.24, 0], [1.22, 0.10, 0.74], undefined, { receiveShadow: true });
        // 아담한 목재 종루 양기둥 + 버팀목 + 상단 횡목
        for (const px of [-0.52, 0.52]) {
          b.addBox(matTimber, [px, 1.18, 0], [0.15, 1.90, 0.15], undefined, { castShadow: true, receiveShadow: true });
          b.addBox(matWood, [px, 0.42, 0], [0.22, 0.24, 0.44]);
          b.addBox(matWood, [px * 0.74, 1.78, 0], [0.34, 0.08, 0.10], [0, 0, px > 0 ? 0.65 : -0.65]);
        }
        b.addBox(matTimber, [0, 2.02, 0], [1.34, 0.16, 0.18], undefined, { castShadow: true });
        b.addCylinder(matBrass, [0, 1.92, 0], [0.09, 0.16, 0.09]);
        // 종루 미니 박공 지붕 + 상단 황금 장식
        b.addPitchedRoof(matRoofBase, matPlasterWarm, matTimber, {
          y: 2.12,
          width: 1.62,
          height: 0.58,
          depth: 1.08,
          roofColor: TONE_ROOF_HEX.crimson,
          includeGableWall: false,
          castShadow: true,
          receiveShadow: true,
        });
        b.addSphere(matBrass, [0, 2.74, 0], [0.15, 0.15, 0.15]);
        // 종루 처마 아래 소형 황금빛 걸이 등불 (야간 자동 점등, 기존 matLanternGlass 배칭 공유)
        b.addCylinder(matIron, [0.62, 2.02, 0.34], [0.025, 0.14, 0.025]);
        b.addCylinder(matBrass, [0.62, 1.94, 0.34], [0.11, 0.04, 0.11]);
        b.addCylinder(matLanternGlass, [0.62, 1.84, 0.34], [0.09, 0.16, 0.09]);
        b.addCylinder(matBrass, [0.62, 1.74, 0.34], [0.10, 0.035, 0.10]);
      });
    }
    paradeBellMountGroup.position.set(pbx, pby + 1.90, pbz);
    paradeBellMountGroup.rotation.y = pbYaw;
    addContactShadow(b, pbx, pbz, 0.96, 0.76, pbYaw);
    // 야간 소집종 하부 걸이 등불의 은은한 호박빛 바닥 라이트 풀 (동적 PointLight 미추가, nightFactor 연동)
    windowGroundAnchors.push({
      x: pbx,
      y: pby,
      z: pbz + 0.14,
      yaw: pbYaw,
      width: 3.55,
      depth: 3.25,
    });
    addGrassClearZone(pbx, pbz, 1.32);
    addCameraOccluder(pbx, pbz, 0.68, 2.8);
    colliders.push({ x: pbx, z: pbz, r: 0.68 });

    // 7. 중앙 광장 「함대 우체통 (Fleet Mailbox)」 지브리풍 빨간 둥근 지붕 우체통 + 동적 깃발/황금 편지
    const mbx = MAILBOX_POS.x;
    const mbz = MAILBOX_POS.z;
    const mby = getTerrainBaseHeight(mbx, mbz);
    const mbYaw = Math.atan2(0.4 - mbx, 2.2 - mbz);
    if (assetRegistry.hasCustomModel("mailbox")) {
      const mailboxGlbGroup = new Group();
      mailboxGlbGroup.position.set(mbx, mby, mbz);
      mailboxGlbGroup.rotation.y = mbYaw;
      assetRegistry.mountSlot({
        slot: "mailbox",
        container: mailboxGlbGroup,
        targetHeight: 1.56,
        requiredForInitialReveal: true,
        mountFallback: () => {},
      });
      parent.add(mailboxGlbGroup);
    } else {
      b.withFrame(mbx, mby, mbz, mbYaw, 1, () => {
        // 석조 받침 + 원목 기둥 + 사선 받침대
        b.addCylinder(matStone, [0, 0.07, 0], [0.58, 0.14, 0.58], undefined, { tapered: true, receiveShadow: true });
        b.addBox(matTimber, [0, 0.54, 0], [0.15, 0.96, 0.15], undefined, { castShadow: true, receiveShadow: true });
        b.addBox(matWood, [0, 0.98, 0], [0.54, 0.08, 0.70], undefined, { castShadow: true });
        b.addBox(matWood, [0, 0.80, 0.15], [0.10, 0.34, 0.10], [0.58, 0, 0]);
        // 빨간 우체통 하단 몸체 + 둥근 아치 지붕
        b.addBox(matRoofBase, [0, 1.15, 0], [0.46, 0.28, 0.64], undefined, { color: TONE_ROOF_HEX.crimson, castShadow: true, receiveShadow: true });
        b.addCylinder(matRoofBase, [0, 1.29, 0], [0.46, 0.64, 0.46], [Math.PI * 0.5, 0, 0], { color: TONE_ROOF_HEX.crimson, castShadow: true });
        // 정면 투입구 + 황동 손잡이 + 작은 황동 문장
        b.addBox(matIron, [0, 1.24, 0.325], [0.30, 0.06, 0.03]);
        b.addSphere(matBrass, [0, 1.13, 0.335], [0.055, 0.055, 0.055]);
        b.addBox(matBrass, [0, 1.04, 0.325], [0.22, 0.035, 0.025]);
      });
    }
    mailboxAnimGroup.position.set(mbx, mby, mbz);
    mailboxAnimGroup.rotation.y = mbYaw;
    addContactShadow(b, mbx, mbz, 0.62, 0.62, mbYaw);
    addGrassClearZone(mbx, mbz, 0.98);
    addCameraOccluder(mbx, mbz, 0.42, 1.65);
    colliders.push({ x: mbx, z: mbz, r: 0.82 });

    // 8. 중앙 광장 동남쪽 정원 「별빛 연못 (Starlight Pond)」 Blender 강돌 테두리·석등·수련 GLB + 전용 카우스틱 수면
    const spx = STARLIGHT_POND_POS.x;
    const spz = STARLIGHT_POND_POS.z;
    const spy = getTerrainBaseHeight(spx, spz);
    pondWaterSurfaceY = spy + 0.155;
    pondWaterMesh.position.set(spx, spy + 0.135, spz);
    pondWaterMesh.updateMatrix();
    pondWaterMesh.updateMatrixWorld(true);
    if (assetRegistry.hasCustomModel("starlight-pond-rim")) {
      const pondRimGroup = new Group();
      pondRimGroup.position.set(spx, spy, spz);
      assetRegistry.mountSlot({
        slot: "starlight-pond-rim",
        container: pondRimGroup,
        scale: 1.0,
        requiredForInitialReveal: true,
        mountFallback: () => {},
      });
      parent.add(pondRimGroup);
    } else {
      b.withFrame(spx, spy, spz, 0, 1, () => {
        b.addCylinder(matStoneDark, [0, 0.04, 0], [3.56, 0.09, 3.38], undefined, { receiveShadow: true });
        for (let i = 0; i < 22; i += 1) {
          const a = (i / 22) * Math.PI * 2;
          const rx = Math.cos(a) * (1.60 + (i % 3 - 1) * 0.04);
          const rz = Math.sin(a) * (1.51 + ((i + 1) % 3 - 1) * 0.04);
          const h = 0.26 + (i % 3) * 0.055;
          b.addDodeca(
            i % 2 === 0 ? matStone : matStoneDark,
            [rx, h * 0.46, rz],
            [0.58 + (i % 2) * 0.09, h, 0.52],
            [0.10 * (i % 3), a, 0.07],
            { flat: true, castShadow: true, receiveShadow: true },
          );
        }
        const lx = 1.24;
        const lz = -1.24;
        b.addCylinder(matStoneDark, [lx, 0.14, lz], [0.46, 0.28, 0.46], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matStone, [lx, 0.48, lz], [0.24, 0.42, 0.24], undefined, { castShadow: true });
        b.addCylinder(matLanternGlass, [lx, 0.80, lz], [0.26, 0.26, 0.26]);
        b.addCone(matStoneDark, [lx, 1.04, lz], [0.54, 0.24, 0.54], undefined, { castShadow: true });
        b.addSphere(matBrass, [lx, 1.18, lz], [0.09, 0.09, 0.09]);
      });
    }
    addContactShadow(b, spx, spz, 2.05, 1.95);
    addGrassClearZone(spx, spz, 2.18);
    colliders.push({ x: spx, z: spz, r: 1.82 });

    // 9. 중앙 광장 서북쪽 「합동 작전 원탁 파빌리온 (Taskforce Roundtable Pavilion)」 — 동화풍 공예 디테일
    const rtx = WORLD_ROUNDTABLE_POS.x;
    const rtz = WORLD_ROUNDTABLE_POS.z;
    const rty = getTerrainBaseHeight(rtx, rtz);
    // 처마와 상판의 장부, 기단·상판 나침반 상감은 재료별로 한 번씩 그린다.
    const roundtableTrim = new Group();
    roundtableTrim.position.set(rtx, rty, rtz);
    roundtableTrim.rotation.y = 0.35;
    const timberTrim = new Mesh(roundtableWoodGeo, matTimber);
    timberTrim.receiveShadow = true;
    roundtableTrim.add(timberTrim, new Mesh(compassGeo, matBrass));
    parent.add(roundtableTrim);
    b.withFrame(rtx, rty, rtz, 0.35, 1, () => {
      // 2단 석조 원형 기단
      b.addCylinder(matStoneDark, [0, 0.08, 0], [4.65, 0.16, 4.65], undefined, { receiveShadow: true });
      b.addCylinder(matStone, [0, 0.20, 0], [4.08, 0.10, 4.08], undefined, { receiveShadow: true });
      // 중앙 원목 작전 원탁 + 양피지 전략 지도 + 황금 나침반 링 + 발광 크리스털
      b.addCylinder(matStoneDark, [0, 0.30, 0], [0.76, 0.10, 0.76], undefined, { receiveShadow: true });
      b.addCylinder(matTimber, [0, 0.60, 0], [0.46, 0.58, 0.46], undefined, { castShadow: true, receiveShadow: true });
      b.addCylinder(matWood, [0, 0.93, 0], [1.82, 0.13, 1.82], undefined, { castShadow: true, receiveShadow: true });
      b.addCylinder(matPlasterWarm, [0, 1.005, 0], [1.34, 0.025, 1.34], undefined, { receiveShadow: true });
      b.addCylinder(matBrass, [0, 1.045, 0], [0.34, 0.06, 0.34]);
      b.addOctahedron(matLanternGlass, [0, 1.196, 0], [0.254, 0.302, 0.254]);
      // 6인용 원탁 쿠션 의자
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        const sx = Math.cos(a) * 1.34;
        const sz = Math.sin(a) * 1.34;
        b.addCylinder(matTimber, [sx, 0.41, sz], [0.30, 0.32, 0.30], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matWood, [sx, 0.56, sz], [0.38, 0.06, 0.38], undefined, { castShadow: true });
        // 쿠션의 윗면이 좌판 안쪽에서 둥글게 좁아지도록 마감한다.
        b.addCylinder(matRoofBase, [sx, 0.62, sz], [0.355, 0.098, 0.355], undefined, {
          tapered: true,
          color: i % 2 === 0 ? TONE_ROOF_HEX.cerulean : TONE_ROOF_HEX.amber,
          castShadow: true,
        });
      }
      // 4개 원목 기둥 + 석조 주춧돌 + 상단 사선 까치발 + 따뜻한 처마 등불
      for (let i = 0; i < 4; i += 1) {
        const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
        const px = Math.cos(a) * 1.76;
        const pz = Math.sin(a) * 1.76;
        b.addCylinder(matStoneDark, [px, 0.36, pz], [0.34, 0.26, 0.34], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matTimber, [px, 1.54, pz], [0.16, 2.24, 0.16], undefined, { castShadow: true });
        b.addCylinder(matBrass, [px, 0.526, pz], [0.215, 0.076, 0.215]);
        b.addBox(matWood, [px, 2.53, pz], [0.27, 0.135, 0.27], [0, -a, 0], { castShadow: true });
        // 기둥에서 양쪽으로 뻗은 까치발이 처마 하단을 받친다.
        for (const side of [-1, 1]) {
          const tangent = side * 0.228;
          b.addBox(matWood, [px - tangent * Math.sin(a), 2.43, pz + tangent * Math.cos(a)],
            [0.09, 0.623, 0.087], [0, -a - Math.PI / 2, -side * 0.828], { castShadow: true });
        }
        b.addBox(matIron, [px * 0.90, 2.58, pz * 0.90], [0.05, 0.18, 0.05]);
        b.addSphere(matLanternGlass, [px * 0.90, 2.42, pz * 0.90], [0.13, 0.16, 0.13]);
      }
      // 처마 목재 링 + 기와 지붕 + 8개 목재 지붕 리브 + 황금 첨탑 피니얼
      b.addCone(matRoofBase, [0, 3.30, 0], [4.46, 1.24, 4.46], undefined, {
        color: TONE_ROOF_HEX.cerulean,
        castShadow: true,
        receiveShadow: true,
      });
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2;
        const rx = Math.cos(a) * 1.15;
        const rz = Math.sin(a) * 1.15;
        b.addBox(matTimber, [rx, 3.322, rz], [0.084, 2.485, 0.088], [0, -a, 1.063], { castShadow: true });
      }
      b.addCylinder(matBrass, [0, 3.98, 0], [0.28, 0.14, 0.28], undefined, { tapered: true });
      b.addOctahedron(matBrass, [0, 4.151, 0], [0.226, 0.253, 0.226]);
      b.addCylinder(matBrass, [0, 4.42, 0], [0.045, 0.46, 0.045]);
    });
    animatedCrystals.push({
      x: rtx,
      y: rty + 1.44,
      z: rtz,
      scale: 0.26,
      phase: 1.7,
      colorHex: TONE_CRYSTAL_HEX.cerulean,
    });
    addContactShadow(b, rtx, rtz, 2.42, 2.42);
    // 야간 원탁 파고라 내부 기단·외곽 설원의 은은한 호박빛 라이트 풀 (동적 PointLight 미추가, nightFactor 연동)
    // 내부 풀은 상단 석조 기단(y=0.25, 반경 2.04m) 안쪽에, 외곽 풀은 지면(y=0)에 배치해 기단 밖 설원만 부드럽게 물들인다.
    windowGroundAnchors.push({
      x: rtx,
      y: rty + 0.205,
      z: rtz,
      yaw: 0.35,
      width: 3.85,
      depth: 3.85,
    });
    windowGroundAnchors.push({
      x: rtx,
      y: rty,
      z: rtz,
      yaw: 0.35,
      width: 7.45,
      depth: 7.45,
    });
    addGrassClearZone(rtx, rtz, 2.7);
    addCameraOccluder(rtx, rtz, 2.0, 4.0, 2.4, "building");
    colliders.push({ x: rtx, z: rtz, r: 1.98 });

    // 10. 광장 흙길 ↔ 초원 경계 자연화 (잔돌·들꽃 포인트 28개, 단일 배칭 0 추가 draw call)
    const borderFloralColors = [0xfef08a, 0xfbcfe8, 0xbae6fd, 0xfed7aa] as const;
    for (let i = 0; i < 28; i += 1) {
      const a = (i / 28) * Math.PI * 2 + 0.17;
      const dist = 7.4 + (i % 4) * 1.15;
      const fx = Math.cos(a) * dist;
      const fz = -1.2 + Math.sin(a) * dist;
      if (isInBrookChannel(fx, fz, 1.4)) continue;
      const fy = getTerrainBaseHeight(fx, fz);
      if (i % 2 === 0) {
        b.addDodeca(
          i % 4 === 0 ? matStone : matStoneDark,
          [fx, fy + 0.04, fz],
          [0.24 + (i % 3) * 0.06, 0.10, 0.20 + ((i + 1) % 3) * 0.05],
          [0.12, a, 0.08],
          { flat: true, receiveShadow: true },
        );
      } else {
        b.addSphere(matFoliageBase, [fx, fy + 0.09, fz], [0.22, 0.14, 0.22], undefined, { color: 0x67b85a });
        b.addSphere(matRoofBase, [fx + 0.06, fy + 0.17, fz - 0.04], [0.09, 0.09, 0.09], undefined, {
          color: borderFloralColors[i % borderFloralColors.length]!,
        });
      }
    }
  }

  /** 외곽 언덕 원경 랜드마크 2곳 (서쪽 별빛 등대 + 동쪽 바람 전망 정자 — Blender GLB 우선, 미로드 시 프로시저럴 폴백) */
  function buildOuterHilltopLandmarks(b: InstancedBucketBuilder, parent: Group): void {
    // 1. 서쪽 언덕 「별빛 등대 (Starlight Lighthouse)」 (-86, -42)
    const lhx = OUTER_LIGHTHOUSE_POS.x;
    const lhz = OUTER_LIGHTHOUSE_POS.z;
    const lhy = getTerrainBaseHeight(lhx, lhz) - 0.35;
    const lhYaw = Math.atan2(-lhx, -lhz);
    if (assetRegistry.hasCustomModel("lighthouse")) {
      const lhGroup = new Group();
      lhGroup.position.set(lhx, lhy, lhz);
      lhGroup.rotation.y = lhYaw;
      assetRegistry.mountSlot({
        slot: "lighthouse",
        container: lhGroup,
        targetHeight: 14.2,
        mountFallback: () => {},
      });
      parent.add(lhGroup);
    } else {
      b.withFrame(lhx, lhy, lhz, lhYaw, 1, () => {
        // 석조 기단 테라스 + 하단 등대지기 작은 부속실
        b.addCylinder(matStoneDark, [0, 0.55, 0], [5.8, 1.10, 5.8], undefined, { tapered: true, receiveShadow: true });
        b.addCylinder(matStone, [0, 1.45, 0], [4.5, 0.90, 4.5], undefined, { tapered: true, receiveShadow: true });
        b.addBox(matPlaster, [2.15, 2.05, 0], [2.4, 1.85, 2.2], undefined, { receiveShadow: true });
        addHouseRoof(b, matPlasterWarm, { x: 2.15, y: 2.975, width: 2.40, depth: 2.20, rise: 1.14, eave: 0.35, color: TONE_ROOF_HEX.crimson });
        // 흰색·크림슨 띠 원통 등대탑 (5단 교차)
        b.addCylinder(matPlaster, [0, 2.95, 0], [3.15, 2.25, 3.15], undefined, { tapered: true });
        b.addCylinder(matRoofBase, [0, 4.95, 0], [2.78, 1.85, 2.78], undefined, { tapered: true, color: TONE_ROOF_HEX.crimson });
        b.addCylinder(matPlaster, [0, 6.85, 0], [2.44, 2.00, 2.44], undefined, { tapered: true });
        b.addCylinder(matRoofBase, [0, 8.65, 0], [2.16, 1.65, 2.16], undefined, { tapered: true, color: TONE_ROOF_HEX.crimson });
        b.addCylinder(matPlaster, [0, 10.05, 0], [1.96, 1.25, 1.96], undefined, { tapered: true });
        // 상단 철제 갤러리 데크 + 난간 기둥
        b.addCylinder(matIron, [0, 10.75, 0], [2.75, 0.22, 2.75]);
        b.addTorus(matIron, [0, 11.22, 0], [2.62, 0.14, 2.62]);
        for (let i = 0; i < 8; i += 1) {
          const a = (i / 8) * Math.PI * 2;
          b.addCylinder(matIron, [Math.cos(a) * 1.28, 11.02, Math.sin(a) * 1.28], [0.08, 0.56, 0.08]);
        }
        // 발광 유리 등실 + 크림슨 돔 지붕 + 황금 피뢰침
        b.addCylinder(matLanternGlass, [0, 11.75, 0], [1.72, 1.68, 1.72]);
        b.addCone(matRoofBase, [0, 13.35, 0], [2.68, 1.65, 2.68], undefined, { color: TONE_ROOF_HEX.crimson });
        b.addSphere(matBrass, [0, 14.28, 0], [0.36, 0.36, 0.36]);
        b.addCylinder(matBrass, [0, 14.85, 0], [0.09, 1.05, 0.09]);
      });
    }
    lighthouseBeamPivot.position.set(lhx, lhy + 11.45, lhz);

    // 2. 동쪽 언덕 「바람 전망 정자 (Hilltop Gazebo)」 (178, -72)
    const gzx = OUTER_GAZEBO_POS.x;
    const gzz = OUTER_GAZEBO_POS.z;
    const gzy = getTerrainBaseHeight(gzx, gzz) - 0.32;
    const gzYaw = Math.atan2(-gzx, -gzz);
    if (assetRegistry.hasCustomModel("pavilion")) {
      const pavGroup = new Group();
      pavGroup.position.set(gzx, gzy, gzz);
      pavGroup.rotation.y = gzYaw;
      assetRegistry.mountSlot({
        slot: "pavilion",
        container: pavGroup,
        targetHeight: 6.4,
        mountFallback: () => {},
      });
      parent.add(pavGroup);
    } else {
      b.withFrame(gzx, gzy, gzz, gzYaw, 1, () => {
        // 2단 육각 석조 기단 테라스
        b.addCylinder(matStoneDark, [0, 0.42, 0], [6.4, 0.84, 6.4], undefined, { tapered: true, receiveShadow: true });
        b.addCylinder(matStone, [0, 1.08, 0], [5.4, 0.52, 5.4], undefined, { tapered: true, receiveShadow: true });
        // 6기둥 원목 정자 + 목재 난간
        const colR = 2.15;
        for (let i = 0; i < 6; i += 1) {
          const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
          const cx = Math.cos(a) * colR;
          const cz = Math.sin(a) * colR;
          b.addCylinder(matTimber, [cx, 2.75, cz], [0.32, 3.05, 0.32], undefined, { tapered: true });
          if (i !== 0) {
            const aNext = ((i + 1) / 6) * Math.PI * 2 + Math.PI / 6;
            const nx = Math.cos(aNext) * colR;
            const nz = Math.sin(aNext) * colR;
            const mx = (cx + nx) * 0.5;
            const mz = (cz + nz) * 0.5;
            const segLen = Math.hypot(nx - cx, nz - cz);
            const segYaw = Math.atan2(nx - cx, nz - cz);
            b.addBox(matWood, [mx, 1.92, mz], [0.10, 0.12, segLen], [0, segYaw, 0]);
            b.addBox(matWoodLight, [mx, 1.58, mz], [0.08, 0.08, segLen], [0, segYaw, 0]);
          }
        }
        // 상단 횡보 + 2단 뾰족한 청록 지브리 지붕 + 황금 첨탑
        b.addCylinder(matWood, [0, 4.30, 0], [5.30, 0.30, 5.30]);
        b.addCone(matRoofBase, [0, 5.18, 0], [6.62, 1.60, 6.62], undefined, { color: TONE_ROOF_HEX.teal });
        b.addCone(matRoofBase, [0, 6.35, 0], [3.28, 1.70, 3.28], undefined, { color: TONE_ROOF_HEX.amber });
        b.addSphere(matBrass, [0, 7.28, 0], [0.34, 0.34, 0.34]);
        b.addCylinder(matBrass, [0, 7.68, 0], [0.08, 0.72, 0.08]);
        // 중앙 걸이 등불 (야간 자동 점등) + 석조 원형 벤치
        b.addCylinder(matIron, [0, 3.92, 0], [0.06, 0.65, 0.06]);
        b.addCylinder(matLanternGlass, [0, 3.38, 0], [0.46, 0.54, 0.46]);
        b.addCone(matIron, [0, 3.72, 0], [0.62, 0.22, 0.62]);
        b.addCylinder(matStone, [0, 1.56, 0], [1.45, 0.36, 1.45]);
      });
    }
  }

  /** 시냇물 횡단 아치 목교(동/서 2기) + 연못 수련잎/연꽃/갈대 */
  function buildBrookBridgesAndFlora(b: InstancedBucketBuilder): void {
    const hasCustomBridge = assetRegistry.hasCustomModel("bridge");
    for (const bridge of BRIDGES) {
      // 다리 양끝 진입로와 중앙부 풀/꽃 관통 제거 (북단/남단 교대 이음새 여유 확대)
      const endA = fromBridgeLocal(bridge, 0, -bridge.halfSpan);
      const endB = fromBridgeLocal(bridge, 0, bridge.halfSpan);
      addGrassClearZone(endA.x, endA.z, 2.70);
      addGrassClearZone(endB.x, endB.z, 2.70);
      addGrassClearZone(bridge.x, bridge.z, 2.55);
      if (hasCustomBridge) {
        // bridge.glb는 코어 스팬 7.40m(진입 경사로 포함 7.92m), 데크 폭 2.68m, 기초 하단 Z=-0.80m 기준
        // world-asset-registry가 boundsMinY(-0.80)를 0으로 정규화하므로 y=-0.80에 배치해 데크 양단(0.44m)·정점(0.88m)을 지형/충돌과 1:1 정렬
        queueInstancedSlot("bridge", {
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
            const gy = getTerrainBaseHeight(wp.x, wp.z);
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
        queueInstancedSlot("lilypad", {
          x: px,
          y: BROOK_WATER_Y + 0.015,
          z: pz,
          rotationY: hash2(px, pz) * Math.PI * 2,
          scale: 0.88 + hash2(pz, px) * 0.38,
        });
      } else if (lilypadGroup && unitGeos) {
        const padMesh = new Mesh(unitGeos.cylinder, matPad);
        padMesh.position.set(px, BROOK_WATER_Y + 0.015, pz);
        padMesh.scale.set(0.72, 0.03, 0.72);
        lilypadGroup.add(padMesh);
        if (hasFlower) {
          const lotusMesh = new Mesh(unitGeos.cone, matLotus);
          lotusMesh.position.set(px, BROOK_WATER_Y + 0.09, pz);
          lotusMesh.scale.set(0.28, 0.16, 0.28);
          lotusMesh.rotation.set(Math.PI, 0, 0);
          lilypadGroup.add(lotusMesh);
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
        if (fishingSpotAnchors.some((fa) => Math.hypot(rx - fa.x, rz - fa.z) < 2.6)) continue;
        const gy = getTerrainBaseHeight(rx, rz);
        if (gy < -0.15) continue;
        queueInstancedSlot("river-rock", {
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
      if (fishingSpotAnchors.some((fa) => Math.hypot(rx - fa.x, rz - fa.z) < 2.5)) continue;
      if (placedBankRocks.some((rk) => Math.hypot(rx - rk.x, rz - rk.z) < 1.35)) continue;
      const reedScale = 0.85 + hash2(rz, rx) * 0.40;
      if (hasCustomReeds) {
        const gy = Math.max(-0.08, getTerrainBaseHeight(rx, rz));
        queueInstancedSlot("reeds", {
          x: rx,
          y: gy - 0.04,
          z: rz,
          rotationY: hash2(rx, rz) * Math.PI * 2,
          scale: reedScale,
        });
        addCameraOccluder(rx, rz, 0.58 * reedScale, 1.42 * reedScale, 0, "foliage");
      } else if (bankSide < 0) {
        b.addCylinder(matFoliageBase, [rx, 0.18, rz], [0.055, 0.85, 0.055], undefined, { color: 0x3e9e4c });
        b.addCylinder(matTimber, [rx, 0.48, rz], [0.11, 0.24, 0.11]);
        addCameraOccluder(rx, rz, 0.48, 1.18, 0, "foliage");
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
        const ry = Math.max(-0.22, getTerrainBaseHeight(rx, rz));
        springRocks.push({ x: rx, z: rz });
        if (hasCustomRock) {
          queueInstancedSlot("river-rock", {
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
        const ry = Math.max(-0.08, getTerrainBaseHeight(rx, rz));
        const endReedScale = 1.05 + hash2(rz, rx) * 0.35;
        if (hasCustomReeds) {
          queueInstancedSlot("reeds", {
            x: rx,
            y: ry - 0.04,
            z: rz,
            rotationY: hash2(rx, rz) * Math.PI * 2,
            scale: endReedScale,
          });
          addCameraOccluder(rx, rz, 0.58 * endReedScale, 1.42 * endReedScale, 0, "foliage");
        } else {
          b.addCylinder(matFoliageBase, [rx, ry + 0.35, rz], [0.06, 0.92, 0.06], undefined, { color: 0x3e9e4c });
          addCameraOccluder(rx, rz, 0.48, 1.22, 0, "foliage");
        }
      }
    }
  }

  /** 시냇가 상시 3D 낚시 포인트 표식 (나무 말뚝 + 작은 낚시 팻말 + 물결 랜턴 찌, 멀리서도 인지 가능) */
  function buildFishingSpotMarkers(b: InstancedBucketBuilder, parent: Group): void {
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
      const fy = getTerrainBaseHeight(fx, fz);
      if (fy < 0.14) continue;
      const rd = minRoadDistance(fx, fz);
      if (rd.dist < rd.halfWidth + 0.85) continue;
      if (currentVillages.some((v) => Math.hypot(fx - v.x, fz - v.z) < v.radius + 1.8)) continue;

      // 광장/산책로 방향을 향해 팻말이 잘 보이도록 정렬 (북안은 -Z 쪽을 바라봄)
      const signYaw = bankSide < 0 ? Math.PI : 0;
      const cosY = Math.cos(signYaw);
      const sinY = Math.sin(signYaw);

      const hasCustomFishingDock = assetRegistry.hasCustomModel("fishing-dock");
      if (hasCustomFishingDock) {
        queueInstancedSlot("fishing-dock", {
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
      mountTexturedPlaque(parent, matFishingSign, px + nX, fy + 1.38, pz + nZ, 0.68, 0.42, signYaw, 0, fishingPlaqueGeo);

      addContactShadow(b, fx, fz - 0.35 * bankSide, 0.95, 0.78, signYaw);
      addGrassClearZone(fx, fz, 1.65);
      colliders.push({ x: fx, z: fz + 0.05, r: 0.36 });
      fishingSpotAnchors.push({ x: fx, z: fz, yaw: signYaw });

      // 눈 날씨 결빙 시 각 낚시터 앞 강면에 얼음낚시 구멍 배치 (해빙 시 iceHoleGroup.visible=false로 숨김)
      if (iceHoleGroup) {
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
        iceHoleGroup.add(holeSpot);
      }
    }
  }

  // ─── 심시티 스타일 사령관 마을(Village) & Theater 구역(District Tier 0~5) 빌더 ──

  // 마차 야영지와 중정의 보급품. 상자 뚜껑과 빗장은 상자와 같은 축을 쓴다.
  function addWorkshopSupplies(b: InstancedBucketBuilder, courtyard: boolean): void {
    const x = courtyard ? -0.22 : -0.26;
    const z = courtyard ? 0 : 0.04;
    b.addCylinder(matWood, [x, 0.28, z], [0.36, 0.56, 0.36], undefined, { castShadow: true, receiveShadow: true });
    for (const y of [0.105, 0.451]) {
      b.addCylinder(matIron, [x, y, z], [0.389, 0.041, 0.389]);
    }
    b.addBox(matTimber, [x, 0.568, z], [0.29, 0.019, 0.041], [0, 0.28, 0]);
    const h = courtyard ? 0.48 : 0.44;
    b.withFrame(courtyard ? 0.26 : 0.24, 0, courtyard ? 0.12 : -0.06, courtyard ? 0.25 : 0.22, 1, () => {
      b.addBox(matWoodLight, [0, h / 2, 0], [0.46, h, 0.42], undefined, { castShadow: true, receiveShadow: true });
      b.addBox(matTimber, [0, h, 0], [0.49, 0.04, 0.45]);
      b.addBox(matTimber, [0, 0.045, 0], [0.478, 0.048, 0.448]);
      b.addBox(matTimber, [0, h / 2 + 0.016, 0.213], [0.527, 0.046, 0.03], [0, 0, 0.737]);
    });
  }

  function buildDistrict(
    b: InstancedBucketBuilder,
    parent: Group,
    d: WorldDistrictSpec,
    villageTheme: EffectiveVillageTheme = "meadow",
    villageOverallTier = d.tier,
    districtIndex = 0,
  ): void {
    const gy = getTerrainBaseHeight(d.x, d.z);
    if (gy < 0.05) return;

    const baseToneHex = TONE_ROOF_HEX[d.tone];
    const toneHex =
      villageTheme === "citadel"
        ? 0x5c53a6
        : villageTheme === "autumn"
          ? 0xc86a2c
          : villageTheme === "snow"
            ? 0x628bb8
            : baseToneHex;
    const districtRoofHex = resolveDistrictRoofTintHex(toneHex, districtIndex, d, villageOverallTier);
    const crystalHex = TONE_CRYSTAL_HEX[d.tone];
    const fitScale = Math.min(1.06, Math.max(0.76, d.radius / 2.65));
    const DISTRICT_VARIANT_SLOTS: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly [WorldModelSlot, WorldModelSlot, WorldModelSlot]>> = {
      1: ["district-tier1", "district-tier1-b", "district-tier1-c"],
      2: ["district-tier2", "district-tier2-b", "district-tier2-c"],
      3: ["district-tier3", "district-tier3-b", "district-tier3-c"],
      4: ["district-tier4", "district-tier4-b", "district-tier4-c"],
      5: ["district-tier5", "district-tier5-b", "district-tier5-c"],
    };
    const variantIdx = d.styleVariant ?? 0;
    const candidateSlot: WorldModelSlot | null =
      d.tier === 0
        ? "district-tier0"
        : d.tier >= 1 && d.tier <= 5
          ? DISTRICT_VARIANT_SLOTS[d.tier as 1 | 2 | 3 | 4 | 5][variantIdx]
          : null;
    const fallbackBaseSlot: WorldModelSlot | null =
      d.tier === 0
        ? "district-tier0"
        : d.tier >= 1 && d.tier <= 5
          ? DISTRICT_VARIANT_SLOTS[d.tier as 1 | 2 | 3 | 4 | 5][0]
          : null;
    const districtSlot: WorldModelSlot | null =
      candidateSlot && assetRegistry.hasCustomModel(candidateSlot)
        ? candidateSlot
        : fallbackBaseSlot && assetRegistry.hasCustomModel(fallbackBaseSlot)
          ? fallbackBaseSlot
          : null;
    const hasCustomDistrict = Boolean(districtSlot);

    // Tier 2~5 마을 굴뚝 연기 (1 draw call InstancedMesh 풀 공유, 최대 96개 퍼프 이내)
    const chimLocalX = variantIdx === 1 ? 0.62 : -0.78;
    const chimLocalZ = -0.46;
    if (d.tier >= 2 && d.tier <= 5 && smokePuffs.length + 3 <= MAX_SMOKE_PUFFS) {
      const cosR = Math.cos(d.rotationY);
      const sinR = Math.sin(d.rotationY);
      const chimWorldX = d.x + (chimLocalX * cosR + chimLocalZ * sinR) * fitScale;
      const chimWorldZ = d.z + (-chimLocalX * sinR + chimLocalZ * cosR) * fitScale;
      const chimBaseY =
        gy + (d.tier === 2 ? 2.85 : d.tier === 3 ? 3.85 : d.tier === 4 ? 4.95 : 5.55) * fitScale;
      const phaseOffset = hash2(d.x, d.z);
      for (let sp = 0; sp < 3; sp += 1) {
        smokePuffs.push({
          phase: (phaseOffset + sp / 3) % 1,
          baseX: chimWorldX,
          baseY: chimBaseY,
          baseZ: chimWorldZ,
          scale: d.tier >= 4 ? 0.84 : 0.72,
        });
      }
    }

    const districtMeta: Record<string, unknown> = {
      kind: "district",
      districtId: d.id,
      theaterId: d.theaterId,
      villageId: d.villageId,
      commodoreId: d.commodoreId,
      tier: d.tier,
      district: d,
    };

    if (hasCustomDistrict && districtSlot) {
      queueInstancedSlot(districtSlot, {
        x: d.x,
        y: gy,
        z: d.z,
        rotationY: d.rotationY,
        scale: fitScale,
        roofTintHex: districtRoofHex,
        userData: districtMeta,
      });
    } else b.withFrame(d.x, gy, d.z, d.rotationY, fitScale, () => {
      if (d.tier === 0) {
        // Tier 0 (확장 예정지): 코너 말뚝 4개 + 경계 로프 + 청사진 이젤 안내판 + 작은 깃대 + 이끼 바위
        const corner = 1.65;
        for (const cx of [-corner, corner]) {
          for (const cz of [-corner, corner]) {
            b.addCylinder(matBark, [cx, 0.34, cz], [0.16, 0.70, 0.16], undefined, { tapered: true, castShadow: true });
            b.addTorus(matBellRope, [cx, 0.50, cz], [0.15, 0.22, 0.15]);
          }
        }
        // 4개 말뚝을 잇는 자연스러운 처짐 경계 로프 (정면 +Z 중앙만 개방해 진입 가능한 확장 예정지 연출)
        const addRopeSpan = (ax: number, az: number, bx: number, bz: number) => {
          const midX = (ax + bx) * 0.5;
          const midZ = (az + bz) * 0.5;
          const halfLen = Math.hypot(bx - ax, bz - az) * 0.5;
          const segYaw = Math.atan2(bx - ax, bz - az);
          const sag = 0.085;
          const slope = Math.atan2(sag, halfLen);
          const lenSeg = Math.hypot(halfLen, sag) + 0.03;
          // 전반부(하강) + 후반부(상승) 2단 로프 처짐
          b.withFrame(midX, 0.50 - sag * 0.5, midZ, segYaw, 1, () => {
            b.addBox(matBellRope, [0, 0, -halfLen / 2], [0.045, 0.045, lenSeg], [slope, 0, 0]);
            b.addBox(matBellRope, [0, 0, halfLen / 2], [0.045, 0.045, lenSeg], [-slope, 0, 0]);
          });
        };
        addRopeSpan(-corner, corner, -corner, -corner); // 좌측
        addRopeSpan(-corner, -corner, corner, -corner); // 후면
        addRopeSpan(corner, -corner, corner, corner);   // 우측
        // 정면 입구 좌/우 짧은 보조 말뚝 + 개방 입구 로프 날개
        b.addCylinder(matBark, [-0.72, 0.27, corner], [0.10, 0.54, 0.10], undefined, { tapered: true });
        b.addCylinder(matBark, [0.72, 0.27, corner], [0.10, 0.54, 0.10], undefined, { tapered: true });
        addRopeSpan(-corner, corner, -0.72, corner);
        addRopeSpan(0.72, corner, corner, corner);

        // 목재 A-프레임 청사진 이젤 (좌중앙, 정면 광장을 향함)
        const ex = -0.48;
        const ez = -0.18;
        b.addBox(matTimber, [ex - 0.30, 0.62, ez + 0.14], [0.06, 1.32, 0.06], [-0.18, 0, -0.06], { castShadow: true });
        b.addBox(matTimber, [ex + 0.30, 0.62, ez + 0.14], [0.06, 1.32, 0.06], [-0.18, 0, 0.06], { castShadow: true });
        b.addBox(matTimber, [ex, 0.58, ez - 0.26], [0.06, 1.24, 0.06], [0.34, 0, 0], { castShadow: true });
        b.addBox(matWood, [ex, 0.66, ez + 0.16], [0.92, 0.07, 0.10], [-0.18, 0, 0]);
        b.addBox(matWoodLight, [ex, 0.96, ez + 0.09], [0.88, 0.64, 0.055], [-0.18, 0, 0], { castShadow: true });

        // 작은 페넌트 깃대
        b.addCylinder(matWood, [0.58, 0.95, -0.42], [0.09, 1.9, 0.09], undefined, { tapered: true });
        b.addSphere(matBrass, [0.58, 1.92, -0.42], [0.14, 0.14, 0.14]);
        // 바위 & 수풀 소품 (이젤과 비충돌)
        b.addDodeca(villageTheme === "snow" ? matSnowCap : matStone, [0.78, 0.16, 0.45], [0.64, 0.34, 0.52], [0.2, 0.7, 0.1], { flat: true, receiveShadow: true });
        b.addDodeca(matFoliageBase, [-1.05, 0.22, -0.78], [0.58, 0.42, 0.54], undefined, {
          color: villageTheme === "autumn" ? 0xe87b22 : villageTheme === "snow" ? 0x6ea8b0 : 0x5cc458,
        });
        return;
      }

      if (d.tier === 1) {
        // Tier 1 (개척 캠프): 사령관 색 줄무늬 삼각 천막 + 모닥불(천막과 충분한 간격) + 나무 표지판 + 통나무 의자
        addHouseRoof(b, matCanvas, { x: -0.22, y: 0.02, z: -0.42, width: 2.18, depth: 1.92, rise: 1.60, eave: 0, color: districtRoofHex });
        // 천막 입구 개구부
        b.addBox(matTimber, [-0.22, 0.55, 0.57], [0.68, 1.06, 0.11], undefined, { color: 0xab8193 });
        // 나무 표지판 (좌전면)
        b.addCylinder(matBark, [-1.22, 0.58, 0.96], [0.11, 1.18, 0.11], undefined, { tapered: true });
        b.addBox(matWoodLight, [-1.05, 0.96, 0.96], [0.68, 0.20, 0.06], [0, 0.24, 0]);
        // 모닥불 돌 테두리 + 장작 (우전면, 천막·통나무 의자와 비충돌)
        for (let i = 0; i < 6; i += 1) {
          const a = (i / 6) * Math.PI * 2;
          b.addDodeca(i % 2 === 0 ? matStone : matStoneDark, [1.08 + Math.cos(a) * 0.40, 0.07, 0.88 + Math.sin(a) * 0.40], [0.25, 0.15, 0.23], undefined, { flat: true });
        }
        b.addCylinder(matBark, [1.08, 0.09, 0.88], [0.11, 0.56, 0.11], [0, 0.4, Math.PI * 0.5]);
        b.addCylinder(matBark, [1.08, 0.09, 0.88], [0.11, 0.56, 0.11], [0, -0.5, Math.PI * 0.5]);
        // 통나무 의자 + 보급 상자
        b.addCylinder(matWood, [0.12, 0.18, 1.42], [0.34, 0.36, 0.34]);
        b.addBox(matWood, [-1.24, 0.22, -0.42], [0.46, 0.44, 0.44]);
        return;
      }

      if (d.tier === 2) {
        // Tier 2 (작은 공방 마을): 1층 하프팀버 오두막 + L자 나무 울타리 + 화분 + 오크통
        b.addBox(matStone, [0, 0.11, -0.25], [2.25, 0.22, 1.88], undefined, { receiveShadow: true });
        b.addBox(matPlaster, [0, 0.88, -0.25], [2.04, 1.36, 1.68], undefined, { castShadow: true, receiveShadow: true, color: houseTint.plaster });
        for (const cx of [-1.00, 1.00]) {
          for (const cz of [-1.08, 0.58]) {
            b.addBox(matTimber, [cx, 0.88, cz], [1.36, 0.15, 0.15], [0, 0, Math.PI / 2]);
          }
        }
        b.addBox(matTimber, [0, 1.52, -0.25], [2.19, 0.14, 1.84]);
        b.addBox(matWood, [-0.40, 0.74, 0.60], [1.08, 0.62, 0.11], [0, 0, Math.PI / 2]);
        b.addSphere(matBrass, [-0.19, 0.68, 0.67], [0.08, 0.08, 0.08]);
        b.addBox(matStoneDark, [-0.40, 0.06, 0.82], [0.72, 0.12, 0.36]);
        addFramedWindow(b, 0.44, 0.92, 0.60, 0, 0.72, true);
        addHouseRoof(b, matPlaster, { y: 1.56, z: -0.25, width: 2.04, depth: 1.68, rise: 1.08, eave: 0.32, color: districtRoofHex });
        b.addBox(matStoneDark, [chimLocalX, 2.16, chimLocalZ], [0.34, 1.30, 0.34], undefined, { castShadow: true });

        // L자 나무 울타리
        for (const fx of [-1.55, -0.92, -0.28]) {
          b.addBox(matWood, [fx, 0.30, 1.32], [0.10, 0.60, 0.10]);
        }
        b.addBox(matWoodLight, [-0.92, 0.44, 1.32], [1.34, 0.07, 0.06]);
        b.addBox(matWoodLight, [-0.92, 0.24, 1.32], [1.34, 0.07, 0.06]);
        for (const fz of [0.65, 0.0, -0.68]) {
          b.addBox(matWood, [-1.55, 0.30, fz], [0.10, 0.60, 0.10]);
        }
        b.addBox(matWoodLight, [-1.55, 0.44, 0.32], [0.06, 0.07, 2.06]);

        // 화분 + 꽃 + 오크통
        b.addCylinder(matTerracotta, [0.98, 0.20, 0.98], [0.42, 0.38, 0.42], undefined, { tapered: true });
        b.addDodeca(matFoliageBase, [0.98, 0.46, 0.98], [0.46, 0.34, 0.46], undefined, { color: 0x5cc458 });
        b.addSphere(matAccentBase, [0.98, 0.58, 1.04], [0.14, 0.14, 0.14], undefined, { color: 0xf43f5e });
        b.addCylinder(matWood, [1.28, 0.26, 0.18], [0.44, 0.52, 0.44]);
        return;
      }

      if (d.tier === 3) {
        // Tier 3 (공방 지구): 2층 목조 공방(석조 1층 + 돌출 하프팀버 2층) + 조약돌 마당 + 가로등 + 화물상자/모루
        // 조약돌 바닥 패드
        b.addBox(matStone, [0, 0.03, 0.15], [3.55, 0.06, 3.35], undefined, { receiveShadow: true });
        // 1층 석조 작업실
        b.addBox(matStoneDark, [0, 0.60, -0.28], [2.25, 1.12, 1.85], undefined, { castShadow: true, receiveShadow: true, color: houseTint.footing });
        // 2층 돌출 하프팀버 공방
        b.addBox(matPlasterWarm, [0, 1.72, -0.28], [2.48, 1.16, 2.05], undefined, { castShadow: true, receiveShadow: true });
        for (const cx of [-1.22, 0, 1.22]) {
          for (const cz of [-1.29, 0.73]) {
            b.addBox(matTimber, [cx, 1.72, cz], [1.15, 0.14, 0.14], [0, 0, Math.PI / 2]);
          }
        }
        b.addBox(matTimber, [0, 1.16, -0.28], [2.66, 0.16, 2.21]);
        b.addBox(matTimber, [0, 2.28, -0.28], [2.66, 0.15, 2.21]);

        // 1층 공방 정문 + 차양
        b.addBox(matWood, [-0.36, 0.56, 0.66], [1.02, 0.72, 0.12], [0, 0, Math.PI / 2]);
        b.addBox(matRoofBase, [-0.36, 1.16, 0.98], [1.19, 0.12, 0.69], [0.24, 0, 0], { color: districtRoofHex });

        // 2층 쌍둥이 격자 창문
        addFramedWindow(b, -0.60, 1.76, 0.76, 0, 0.68, true);
        addFramedWindow(b, 0.60, 1.76, 0.76, 0, 0.68, true);
        addFramedWindow(b, 0.58, 0.68, 0.66, 0, 0.64, false);

        // 박공지붕 + 돌 굴뚝
        addHouseRoof(b, matPlasterWarm, { y: 2.30, z: -0.28, width: 2.48, depth: 2.05, rise: 1.27, eave: 0.34, color: districtRoofHex });
        b.addBox(matStoneDark, [chimLocalX, 3.04, chimLocalZ], [0.40, 1.54, 0.40], undefined, { castShadow: true });

        // 적재된 화물상자 & 오크통 & 소형 모루
        b.addBox(matWood, [-1.32, 0.25, 0.98], [0.50, 0.46, 0.46]);
        b.addBox(matWoodLight, [-1.24, 0.64, 0.94], [0.36, 0.34, 0.36], [0, 0.32, 0]);
        b.addCylinder(matWood, [-0.74, 0.28, 1.18], [0.42, 0.52, 0.42]);
        b.addCylinder(matBark, [0.76, 0.24, 1.18], [0.44, 0.44, 0.44]);
        b.addBox(matIron, [0.76, 0.52, 1.18], [0.44, 0.16, 0.24]);
        return;
      }

      if (d.tier === 4) {
        // Tier 4 (번화가 지구): 복층 석조 건물 + 미니 시계탑 + 중앙 분수 + 코너 가로수
        // 정형 석재 테라스 바닥
        b.addBox(matStone, [0, 0.05, 0.12], [3.85, 0.10, 3.65], undefined, { receiveShadow: true });
        b.addBox(matMarble, [0, 0.08, 1.12], [2.40, 0.06, 1.40], undefined, { receiveShadow: true });

        // 본관 복층 석조 건물
        b.addBox(matStone, [-0.22, 0.62, -0.42], [2.42, 1.14, 1.78], undefined, { castShadow: true, receiveShadow: true, color: houseTint.footing });
        b.addBox(matPlaster, [-0.22, 1.78, -0.42], [2.36, 1.24, 1.72], undefined, { castShadow: true, receiveShadow: true });
        b.addBox(matStoneDark, [-0.22, 1.18, -0.42], [2.58, 0.16, 1.93]);
        b.addBox(matStoneDark, [-0.22, 2.38, -0.42], [2.54, 0.14, 1.90]);

        // 석조 아치 입구
        b.addBox(matStoneDark, [-0.22, 0.64, 0.50], [0.96, 1.12, 0.16]);
        b.addBox(matWood, [-0.22, 0.58, 0.56], [0.98, 0.72, 0.13], [0, 0, Math.PI / 2]);
        addFramedWindow(b, -0.96, 0.70, 0.48, 0, 0.58, false);
        addFramedWindow(b, 0.52, 0.70, 0.48, 0, 0.58, false);
        addFramedWindow(b, -0.88, 1.80, 0.46, 0, 0.66, true);
        addFramedWindow(b, -0.22, 1.80, 0.46, 0, 0.66, true);
        addFramedWindow(b, 0.44, 1.80, 0.46, 0, 0.66, true);

        addHouseRoof(b, matPlaster, { x: -0.22, y: 2.40, z: -0.42, width: 2.36, depth: 1.72, rise: 1.70, eave: 0.22, color: districtRoofHex });

        // 우측 미니 시계탑
        b.addBox(matStone, [1.20, 1.72, -0.48], [0.88, 3.35, 0.88], undefined, { castShadow: true, receiveShadow: true, color: houseTint.tower });
        b.addBox(matStoneDark, [1.20, 3.38, -0.48], [1.04, 0.19, 1.04]);
        b.addCone(matRoofBase, [1.20, 4.18, -0.48], [1.40, 1.48, 1.40], [0, Math.PI * 0.25, 0], { color: districtRoofHex, castShadow: true });
        b.addSphere(matBrass, [1.20, 4.95, -0.48], [0.17, 0.22, 0.17]);
        // 시계판 (발광)
        b.addCylinder(matLanternGlass, [1.20, 2.86, -0.02], [0.54, 0.06, 0.54], [Math.PI * 0.5, 0, 0]);
        b.addTorus(matBrass, [1.20, 2.86, -0.01], [0.60, 0.50, 0.60], [Math.PI * 0.5, 0, 0]);

        // 전면 광장 원형 석조 분수
        b.addCylinder(matStoneDark, [-0.15, 0.18, 1.26], [1.18, 0.26, 1.18], undefined, { receiveShadow: true });
        b.addTorus(matMarble, [-0.15, 0.32, 1.26], [1.12, 1.12, 1.12]);
        b.addCylinder(matWaterTile, [-0.15, 0.28, 1.26], [0.98, 0.08, 0.98]);
        b.addCylinder(matMarble, [-0.15, 0.52, 1.26], [0.22, 0.52, 0.22], undefined, { tapered: true });
        b.addCylinder(matWaterTile, [-0.15, 0.82, 1.26], [0.34, 0.08, 0.34]);

        // 좌우 미니 가로수 (마을 실효 테마 색조 통일 — autumn 단풍 · snow 설원 · citadel 침엽 · sakura 벚꽃 · meadow 초원)
        const miniTreePair: readonly [number, number, number][] =
          villageTheme === "autumn"
            ? [[-1.56, 1.25, 0xd94832], [1.54, 1.22, 0xf5ba32]]
            : villageTheme === "snow"
              ? [[-1.56, 1.25, 0x6ea8b0], [1.54, 1.22, 0x93c5fd]]
              : villageTheme === "citadel"
                ? [[-1.56, 1.25, 0x366d52], [1.54, 1.22, 0x4c8a72]]
                : villageTheme === "sakura"
                  ? [[-1.56, 1.25, 0xfba9cd], [1.54, 1.22, 0xffcce2]]
                  : [[-1.56, 1.25, 0x5cc458], [1.54, 1.22, 0x79d464]];
        for (const [tx, tz, leafHex] of miniTreePair) {
          b.addBox(matStoneDark, [tx, 0.14, tz], [0.56, 0.20, 0.56]);
          b.addCylinder(matBark, [tx, 0.62, tz], [0.16, 0.92, 0.16], undefined, { tapered: true });
          b.addDodeca(matFoliageBase, [tx, 1.32, tz], [0.96, 0.82, 0.96], undefined, { color: leafHex, castShadow: true });
        }
        return;
      }

      // Tier 5 (메트로폴리스 성채): 다층 길드홀 성채 + 중앙 첨탑 + 코너 뾰족탑 + 성벽 아치 + 빛나는 크리스탈 등대
      // 2단 대리석/석조 기단 테라스
      b.addBox(matStoneDark, [0, 0.08, 0.08], [4.15, 0.16, 3.95], undefined, { receiveShadow: true });
      b.addBox(matMarble, [0, 0.20, 0.04], [3.62, 0.14, 3.42], undefined, { receiveShadow: true });

      // 본성 홀
      b.addBox(matStone, [0, 1.02, -0.25], [2.62, 1.56, 2.08], undefined, { castShadow: true, receiveShadow: true, color: houseTint.footing });
      b.addBox(matMarble, [0, 1.82, -0.25], [2.84, 0.18, 2.28]);
      b.addBox(matPlaster, [0, 2.38, -0.25], [2.12, 1.02, 1.66], undefined, { castShadow: true, receiveShadow: true });
      addHouseRoof(b, matMarble, { y: 2.89, z: -0.25, width: 2.12, depth: 1.66, rise: 1.03, eave: 0.23, color: districtRoofHex });

      // 중앙 다층 첨탑 (크리스탈 등대 받침)
      b.addCylinder(matMarble, [0, 3.45, -0.25], [1.12, 2.35, 1.12], undefined, { tapered: true, castShadow: true, receiveShadow: true });
      b.addCylinder(matStoneDark, [0, 4.58, -0.25], [1.32, 0.17, 1.32]);
      // 등대 받침 기둥 4개
      for (let k = 0; k < 4; k += 1) {
        const a = (k / 4) * Math.PI * 2 + Math.PI * 0.25;
        b.addCylinder(matBrass, [Math.cos(a) * 0.42, 4.92, -0.25 + Math.sin(a) * 0.42], [0.09, 0.62, 0.09]);
      }

      // 코너 뾰족탑 4기
      for (const tx of [-1.36, 1.36]) {
        for (const tz of [-1.26, 0.76]) {
          b.addCylinder(matStone, [tx, 1.48, tz], [0.70, 2.62, 0.70], undefined, { castShadow: true, receiveShadow: true, color: houseTint.tower });
          b.addCylinder(matMarble, [tx, 2.82, tz], [0.84, 0.16, 0.84]);
          b.addCone(matRoofBase, [tx, 3.54, tz], [1.00, 1.36, 1.00], undefined, { color: districtRoofHex, castShadow: true });
          b.addSphere(matBrass, [tx, 4.23, tz], [0.15, 0.21, 0.15]);
        }
      }

      // 야경 발광 창문 행렬
      for (const wx of [-0.68, 0, 0.68]) {
        addFramedWindow(b, wx, 1.12, 0.80, 0, 0.56, false);
        addFramedWindow(b, wx, 2.36, 0.59, 0, 0.52, false);
      }

      // 전면 성벽 아치 게이트
      for (const gx of [-0.74, 0.74]) {
        b.addBox(matStone, [gx, 0.86, 1.48], [0.46, 1.38, 0.46], undefined, { castShadow: true });
        b.addBox(matMarble, [gx, 1.60, 1.48], [0.56, 0.12, 0.56]);
        b.addCylinder(matLanternGlass, [gx, 1.78, 1.48], [0.18, 0.24, 0.18]);
      }
      b.addBox(matStoneDark, [0, 1.42, 1.48], [1.56, 0.28, 0.42], undefined, { castShadow: true });
      b.addBox(matRoofBase, [0, 1.66, 1.48], [1.90, 0.16, 0.64], undefined, { color: districtRoofHex });
    });

    // 프레임 바깥 월드 좌표 기반 동적 소품 등록 (깃발 · 불꽃 · 가로등 · 크리스탈 등대 · Tier 0 청사진)
    const cosY = Math.cos(d.rotationY);
    const sinY = Math.sin(d.rotationY);
    const toWorld = (lx: number, ly: number, lz: number) => ({
      x: d.x + (lx * cosY + lz * sinY) * fitScale,
      y: gy + ly * fitScale,
      z: d.z + (-lx * sinY + lz * cosY) * fitScale,
    });

    // 폴백은 본관 용마루와 앞쪽 두 망루에 깃대를 고정하고, 상태 깃발도 같은 좌표를 쓴다.
    const ridgeX = hasCustomDistrict ? 0 : -0.22;
    const isClassicCitadel = !hasCustomDistrict || districtSlot === "district-tier5";
    const spX = !hasCustomDistrict ? 1.36 : isClassicCitadel ? 1.12 : 1.18;
    const spBaseY = isClassicCitadel ? 4.18 : 3.32;
    const spZ = !hasCustomDistrict ? 0.76 : isClassicCitadel ? 0.90 : 0.96;
    const spH = isClassicCitadel ? 0.96 : 1.18;

    if (d.tier === 0 && !hasCustomDistrict) {
      const fPos = toWorld(0.58, 1.68, -0.42);
      registerBanner(fPos.x, fPos.y, fPos.z, d.rotationY + 0.2, toneHex, 0.58 * fitScale, 0.30 * fitScale);
      // 이젤 정면에 청사진 캔버스 텍스처 부착
      const bpPos = toWorld(-0.48, 0.96, -0.055);
      mountTexturedPlaque(
        parent,
        matBlueprintEasel,
        bpPos.x,
        bpPos.y,
        bpPos.z,
        0.78 * fitScale,
        0.56 * fitScale,
        d.rotationY,
        -0.18,
      );
    } else if (d.tier === 1) {
      if (!hasCustomDistrict || districtSlot === "district-tier1") {
        // world-asset-registry.ts에서 보정된 EmberCore 중심 (0.88+0.38, 0.22, 0.82+0.26) × (2.15 / 2.785) ≈ (0.97, 0.17, 0.83)
        const fl = hasCustomDistrict ? toWorld(0.97, 0.17, 0.83) : toWorld(1.08, 0.12, 0.88);
        registerFlame(fl.x, fl.y, fl.z, (hasCustomDistrict ? 0.56 : 0.60) * fitScale);
      }
      // 바닥판 경계 완화용 저채도 자연 자갈/눈 가장자리 완충 돌
      const skirtMat = villageTheme === "snow" ? matSnowCap : matStoneDark;
      const skirtR = districtSlot === "district-tier1-c" ? 1.88 : 1.54;
      for (let si = 0; si < 10; si += 1) {
        const ang = (si / 10) * Math.PI * 2 + 0.35;
        const sp = toWorld(Math.cos(ang) * skirtR, 0.028, Math.sin(ang) * skirtR);
        b.addDodeca(
          skirtMat,
          [sp.x, sp.y, sp.z],
          [0.40 * fitScale, 0.065, 0.32 * fitScale],
          [0, ang, 0],
          { flat: true, receiveShadow: true },
        );
      }
      // Tier 1 캠프·마차 디테일 보강: 천 주름·따뜻한 걸이 랜턴·목재 보급 소품 (추가 draw call 0)
      const isWagonVariant = districtSlot === "district-tier1-b" || districtSlot === "district-tier1-c";
      const mutedAccentCol = new Color(toneHex).lerp(new Color(0xe1af81), 0.22).getHex();
      const propOriginX = isWagonVariant ? -1.56 : -1.32;
      const propOriginZ = isWagonVariant ? 0.92 : 0.78;
      // 천 주름이 잡힌 측면 린넨 차양 + 말아 둔 천 묶음
      const drapeP = toWorld(propOriginX, 0, propOriginZ);
      b.withFrame(drapeP.x, getTerrainBaseHeight(drapeP.x, drapeP.z), drapeP.z, d.rotationY + 0.18, fitScale, () => {
        b.addCylinder(matTimber, [-0.42, 0.58, 0.0], [0.08, 1.16, 0.08], undefined, { castShadow: true });
        b.addCylinder(matTimber, [0.42, 0.58, 0.0], [0.08, 1.16, 0.08], undefined, { castShadow: true });
        b.addCylinder(matTimber, [0.0, 1.12, 0.0], [0.08, 1.10, 0.08], [0, 0, Math.PI * 0.5]);
        // 3겹 물결 주름 천막 차양을 횡목 위에 걸쳐 양옆으로 늘어뜨린다.
        for (let fi = -1; fi <= 1; fi += 1) {
          b.addBox(
            fi === 0 ? matRoofBase : matCanvas,
            [fi * 0.33, fi === 0 ? 1.08 : 1.055, 0.18],
            [0.35, 0.05, 0.77],
            [0.40, 0, -fi * 0.16],
            { color: fi === 0 ? mutedAccentCol : 0xffebc9, castShadow: true, receiveShadow: true },
          );
        }
        // 두 꾸러미의 축을 분리하고 각 끈을 해당 축과 직각으로 감는다.
        b.addBox(matWood, [0.0, 0.08, 0.12], [0.78, 0.10, 0.46], undefined, { receiveShadow: true });
        b.addCylinder(matCanvas, [-0.086, 0.21, 0.024], [0.16, 0.56, 0.16], [0, 0, Math.PI / 2], { castShadow: true });
        b.addCylinder(matRoofBase, [0.124, 0.20, 0.198], [0.14, 0.48, 0.14], [0, 0, Math.PI / 2], { color: mutedAccentCol, castShadow: true });
        b.addCylinder(matBellRope, [-0.16, 0.21, 0.024], [0.176, 0.034, 0.176], [0, 0, Math.PI / 2]);
        b.addCylinder(matBellRope, [0.18, 0.20, 0.198], [0.154, 0.034, 0.154], [0, 0, Math.PI / 2]);
      });
      addContactShadow(b, drapeP.x, drapeP.z, 0.72 * fitScale, 0.56 * fitScale, d.rotationY + 0.18);

      // 따뜻한 캠프 목재 걸이 랜턴 기둥 (노을·밤 은은한 호박빛 점등 연동)
      const lanP = toWorld(isWagonVariant ? 1.58 : 1.38, 0, isWagonVariant ? 0.96 : -0.35);
      const lanGy = getTerrainBaseHeight(lanP.x, lanP.z);
      if (lanGy >= 0.05) {
        b.withFrame(lanP.x, lanGy, lanP.z, d.rotationY - 0.35, fitScale, () => {
          b.addCylinder(matStoneDark, [0, 0.09, 0], [0.34, 0.18, 0.34], undefined, { tapered: true, receiveShadow: true });
          b.addCylinder(matTimber, [0, 0.86, 0], [0.09, 1.54, 0.09], undefined, { tapered: true, castShadow: true });
          b.addBox(matTimber, [0, 1.56, 0.18], [0.07, 0.07, 0.46], [-0.10, 0, 0]);
          b.addCylinder(matIron, [0, 1.44, 0.34], [0.025, 0.14, 0.025]);
          b.addCone(matIron, [0, 1.35, 0.34], [0.24, 0.10, 0.24]);
          b.addCylinder(matLanternGlass, [0, 1.24, 0.34], [0.16, 0.18, 0.16]);
          b.addCylinder(matBrass, [0, 1.13, 0.34], [0.14, 0.04, 0.14]);
        });
        addContactShadow(b, lanP.x, lanP.z, 0.42 * fitScale, 0.42 * fitScale);
        streetlampAnchors.push(new Vector3(lanP.x, lanGy + 0.18, lanP.z));
        lampGroundAnchors.push(new Vector3(lanP.x, lanGy, lanP.z));
      }

      // 목재 소품 클러스터 (철테 오크통 + 장작 더미 + 보급 상자)
      const crateP = toWorld(isWagonVariant ? 1.46 : -1.34, 0, isWagonVariant ? -0.82 : -0.82);
      const crateGy = getTerrainBaseHeight(crateP.x, crateP.z);
      if (crateGy >= 0.05) {
        b.withFrame(crateP.x, crateGy, crateP.z, d.rotationY + 0.42, fitScale, () => {
          addWorkshopSupplies(b, false);
          // 장작 두 개 사이에 세 번째를 얹어 단면과 껍질이 겹치지 않게 한다.
          for (let li = -1; li <= 1; li += 1) {
            const ly = li === 0 ? 0.122 : 0.045;
            b.addCylinder(matBark, [-0.06 + li * 0.024, ly, 0.356 + li * 0.046], [0.09, 0.44, 0.09], [0, 0.15, Math.PI * 0.5], { castShadow: true });
          }
        });
        addContactShadow(b, crateP.x, crateP.z, 0.68 * fitScale, 0.56 * fitScale, d.rotationY + 0.42);
      }
    } else if (d.tier === 3 && !hasCustomDistrict) {
      const lp = toWorld(1.38, 0, 1.18);
      addHangingStreetlamp(b, lp.x, lp.z, d.rotationY - 0.6, false);
    } else if (d.tier === 4) {
      // Tier 4 상급 건물 첨탑 배너 (기존 InstancedBucket + bannerInstanced 풀 재사용, 추가 draw call 0)
      const spireP = toWorld(ridgeX, 4.10, 0.08);
      b.withFrame(spireP.x, spireP.y, spireP.z, d.rotationY, fitScale, () => {
        b.addCylinder(matBrass, [0, 0.44, 0], [0.042, 0.88, 0.042], undefined, { tapered: true });
        b.addOctahedron(matBrass, [0, 0.90, 0], [0.10, 0.146, 0.10]);
      });
      const banP = toWorld(ridgeX, 4.86, 0.08);
      registerBanner(banP.x, banP.y, banP.z, d.rotationY + 0.25, toneHex, 0.64 * fitScale, 0.28 * fitScale);
    } else if (d.tier === 5) {
      // district-tier5.glb 중앙 등대 기단 상단(5.60m, z=-0.18) 위로 부유 크리스탈 배치
      const cp = hasCustomDistrict ? toWorld(0, 6.08, -0.18) : toWorld(0, 5.45, -0.25);
      registerCrystal(cp.x, cp.y, cp.z, 0.72 * fitScale, crystalHex);
      // 성채 중앙 등대는 야간 PointLight 앵커로도 활용
      streetlampAnchors.push(new Vector3(cp.x, gy + 2.8, cp.z));
      // Tier 5 성채 좌우 전면 첨탑/난간 황금 피니얼 + 깃발 배너 (바리에이션별 지붕 높이에 밀착 배치, 추가 draw call 0)
      for (const side of [-1, 1] as const) {
        const spBase = toWorld(side * spX, spBaseY, spZ);
        b.withFrame(spBase.x, spBase.y, spBase.z, d.rotationY, fitScale, () => {
          b.addCylinder(matBrass, [0, spH * 0.5, 0], [0.045, spH, 0.045], undefined, { tapered: true });
          b.addOctahedron(matBrass, [0, spH + 0.02, 0], [0.11, 0.153, 0.11]);
        });
        const spBan = toWorld(side * spX, spBaseY + spH - 0.14, spZ);
        registerBanner(
          spBan.x,
          spBan.y,
          spBan.z,
          d.rotationY + side * 0.22,
          side < 0 ? toneHex : 0xeab308,
          0.66 * fitScale,
          0.28 * fitScale,
        );
      }
    }

    // 공유 구역(2명 이상 사령관 공동 소유): 정면 우측 마당에 공동 소속 색 합동 깃발 배치 (추가 draw call 0)
    let recordedGitAnchor = false;
    if (d.sharedCoOwnerTones && d.sharedCoOwnerTones.length >= 2) {
      const jointLocalX = d.tier === 1 ? 1.56 : 1.74;
      const jointLocalZ = d.tier === 1 ? 1.58 : 1.68;
      const jfP = toWorld(jointLocalX, 0, jointLocalZ);
      const jfGy = getTerrainBaseHeight(jfP.x, jfP.z);
      if (jfGy >= 0.05) {
        const flagCount = Math.min(3, d.sharedCoOwnerTones.length);
        const poleH = 2.68;
        b.withFrame(jfP.x, jfGy, jfP.z, d.rotationY, fitScale, () => {
          b.addCylinder(matStoneDark, [0, 0.10, 0], [0.36, 0.20, 0.36], undefined, { tapered: true, receiveShadow: true });
          b.addCylinder(matBrass, [0, 0.23, 0], [0.22, 0.07, 0.22]);
          b.addCylinder(matIron, [0, poleH * 0.5 + 0.12, 0], [0.052, poleH, 0.052], undefined, { tapered: true, castShadow: true });
          b.addCylinder(matBrass, [0, poleH + 0.067, 0], [0.095, 0.082, 0.095]);
          b.addOctahedron(matBrass, [0, poleH + 0.16, 0], [0.11, 0.15, 0.11]);
          for (let fi = 0; fi < flagCount; fi += 1) {
            const bandY = poleH - 0.18 - fi * 0.31;
            b.addCylinder(matBrass, [0, bandY + 0.11, 0], [0.075, 0.035, 0.075]);
          }
        });
        addContactShadow(b, jfP.x, jfP.z, 0.38 * fitScale, 0.38 * fitScale);
        for (let fi = 0; fi < flagCount; fi += 1) {
          const coTone = d.sharedCoOwnerTones[fi]!;
          const coHex = TONE_ROOF_HEX[coTone];
          const bandY = jfGy + (poleH - 0.18 - fi * 0.31) * fitScale;
          registerBanner(
            jfP.x,
            bandY,
            jfP.z,
            d.rotationY + 0.34 + fi * 0.06,
            coHex,
            0.70 * fitScale,
            0.24 * fitScale,
          );
        }
        districtGitFlagAnchors.set(d.id, {
          x: jfP.x,
          z: jfP.z,
          groundY: jfGy,
          poleHeight: poleH * fitScale,
          flagY: jfGy + (poleH - 0.18 - flagCount * 0.30) * fitScale,
          baseRotY: d.rotationY + 0.38,
          fitScale,
          hasExistingPole: true,
        });
        recordedGitAnchor = true;
      }
    }

    if (!recordedGitAnchor) {
      if (d.tier === 4) {
        const banP = toWorld(ridgeX, 4.86, 0.08);
        districtGitFlagAnchors.set(d.id, {
          x: banP.x,
          z: banP.z,
          groundY: gy,
          poleHeight: 0.88 * fitScale,
          flagY: banP.y - 0.30 * fitScale,
          baseRotY: d.rotationY + 0.25,
          fitScale,
          hasExistingPole: true,
        });
      } else if (d.tier === 5) {
        const spBan = toWorld(spX, spBaseY + spH - 0.44, spZ);
        districtGitFlagAnchors.set(d.id, {
          x: spBan.x,
          z: spBan.z,
          groundY: gy,
          poleHeight: spH * fitScale,
          flagY: spBan.y,
          baseRotY: d.rotationY + 0.22,
          fitScale,
          hasExistingPole: true,
        });
      } else {
        // 공유 구역 합동 깃발과 동일한 정면 우측 여유 마당 좌표를 사용해 천막·린넨 거치대·랜턴 소품과 관통을 방지한다.
        const localX = d.tier === 0 ? 1.18 : d.tier === 1 ? 1.56 : d.tier === 2 ? 1.66 : 1.74;
        const localZ = d.tier === 0 ? 1.18 : d.tier === 1 ? 1.58 : d.tier === 2 ? 1.64 : 1.68;
        const poleHBase = d.tier === 0 ? 2.05 : d.tier === 1 ? 2.42 : d.tier === 2 ? 2.78 : 3.15;
        const gp = toWorld(localX, 0, localZ);
        const gpGy = Math.max(0.08, getTerrainBaseHeight(gp.x, gp.z));
        const poleH = poleHBase * fitScale;
        districtGitFlagAnchors.set(d.id, {
          x: gp.x,
          z: gp.z,
          groundY: gpGy,
          poleHeight: poleH,
          flagY: gpGy + poleH - 0.18 * fitScale,
          baseRotY: d.rotationY + 0.32,
          fitScale,
          hasExistingPole: false,
        });
      }
    }

    // (#3) 고성장(Tier 4~5) 또는 연결 목표 보유 구역: 정면 처마 상단에 황금 기념 문장 링 + 별빛 보석 장식 (추가 draw call 0)
    if (d.tier >= 4 || d.linkedObjectiveIds.length > 0) {
      const crestH = d.tier >= 5 ? 3.95 : d.tier === 4 ? 3.70 : d.tier === 3 ? 2.65 : 1.95;
      const crestZ = d.tier >= 4 ? 1.88 : 1.55;
      const crestX = districtSlot === "district-tier3-c" ? -0.68 : 0;
      const crestP = toWorld(crestX, crestH, crestZ);
      b.addTorus(matBrass, [crestP.x, crestP.y, crestP.z], [0.34 * fitScale, 0.34 * fitScale, 0.34 * fitScale], [Math.PI * 0.5, d.rotationY, 0]);
      b.addOctahedron(matAccentBase, [crestP.x, crestP.y, crestP.z], [0.20 * fitScale, 0.24 * fitScale, 0.14 * fitScale], [0, d.rotationY, 0], {
        color: d.tier >= 5 ? 0xfbbf24 : toneHex,
      });
    }

    // Tier 0~5 전 구역 안정적 3D 레이캐스트 히트 프록시 (GLB·폴백 모두 일관 피킹, 0 렌더 비용)
    const hitHeight =
      d.tier === 0 ? 1.95
        : d.tier === 1 ? 2.45
          : d.tier === 2 ? 3.40
            : d.tier === 3 ? 4.45
              : d.tier === 4 ? 6.05
                : 6.55;
    const hitRadius = Math.max(1.85, d.radius * 0.98);
    const hitMesh = new Mesh(districtHitGeo, matInvisibleHit);
    hitMesh.name = `district-hit:${d.theaterId}`;
    hitMesh.position.set(d.x, gy, d.z);
    hitMesh.scale.set(hitRadius, hitHeight * fitScale, hitRadius);
    hitMesh.userData = districtMeta;
    districtHitGroup.add(hitMesh);
    districtHitTargets.push(hitMesh);

    const padHalf = (d.tier >= 5 ? 2.38 : d.tier >= 4 ? 2.24 : d.tier >= 3 ? 2.08 : 1.92) * fitScale;
    addContactShadow(b, d.x, d.z, d.radius * 0.92, d.radius * 0.92);
    // Tier 1~5 마을 주택·소규모 캠프 정면 창빛·등불의 바닥 온기 번짐 (동적 PointLight 추가 없이 nightFactor 연동)
    if (d.tier >= 1 && d.tier <= 5) {
      const spillLocalZ = d.tier >= 5 ? 3.15 : d.tier === 4 ? 2.95 : d.tier === 3 ? 2.68 : d.tier === 2 ? 2.32 : 1.62;
      const spillW = (d.tier >= 5 ? 5.15 : d.tier === 4 ? 4.75 : d.tier === 3 ? 4.10 : d.tier === 2 ? 3.95 : 3.15) * fitScale;
      const spillD = (d.tier >= 5 ? 3.45 : d.tier === 4 ? 3.25 : d.tier === 3 ? 2.85 : d.tier === 2 ? 2.95 : 2.55) * fitScale;
      const winSpillPos = toWorld(0, 0, spillLocalZ);
      const winSpillY = Math.max(gy, getTerrainBaseHeight(winSpillPos.x, winSpillPos.z));
      windowGroundAnchors.push({
        x: winSpillPos.x,
        y: winSpillY,
        z: winSpillPos.z,
        yaw: d.rotationY,
        width: spillW,
        depth: spillD,
      });
    }
    addGrassClearZone(d.x, d.z, Math.max(d.radius * 0.98, padHalf + 0.35));
    addGrassClearBox(d.x, d.z, padHalf + 0.45, padHalf + 0.45, d.rotationY);
    if (d.tier >= 1) {
      colliders.push({ x: d.x, z: d.z, r: d.radius * 0.42 });
      const occBuildingR = Math.max(
        d.radius * 0.84,
        d.tier >= 4 ? 2.65 : d.tier === 3 ? 2.35 : d.tier === 2 ? 2.05 : 1.55,
      );
      const occBuildingH = Math.max(
        districtRoofHeight(d.tier) + 1.15,
        d.tier >= 4 ? 6.2 : d.tier === 3 ? 5.1 : d.tier === 2 ? 3.9 : 2.6,
      );
      addCameraOccluder(d.x, d.z, occBuildingR, occBuildingH, 0, "building");
    } else if (d.tier === 0) {
      // Tier 0 청사진 이젤(절차·GLB 공통 로컬 약 (-0.47, -0.19), 높이 ~1.4m)은 사령관 얼굴 높이를 가릴 수 있는 낮은 소품이다.
      // `foliage` 종류로 등록해 일반 추적 카메라 스프링암·프록시 메시는 무시하고, 대화·드레스업 포커스 구도 검사(includeFoliage)에서만
      // 사령관 얼굴 앞을 가로막는 카메라 후보를 걸러낸다.
      const cosR = Math.cos(d.rotationY);
      const sinR = Math.sin(d.rotationY);
      const easelLocalX = -0.47;
      const easelLocalZ = -0.19;
      addCameraOccluder(
        d.x + (easelLocalX * cosR + easelLocalZ * sinR) * fitScale,
        d.z + (-easelLocalX * sinR + easelLocalZ * cosR) * fitScale,
        0.5 * fitScale,
        1.4 * fitScale,
        0,
        "foliage",
      );
    }
  }

  /** 사령관별 마을(Village) — 경계 울타리/석조 담장 · Blender 정문 아치/푯말/배너 · 자갈길 · 바이옴(meadow/sakura/autumn/citadel/snow) · 내부 Theater 구역 */
  function buildVillage(b: InstancedBucketBuilder, parent: Group, v: WorldVillageSpec): void {
    const gy = getTerrainBaseHeight(v.x, v.z);
    if (gy < 0.05) return;

    const theme = resolveEffectiveVillageTheme(v);
    const isCitadelBiome = theme === "citadel";
    const isSakuraBiome = theme === "sakura";
    const isAutumnBiome = theme === "autumn";
    const isSnowTheme = theme === "snow";
    const toneHex = TONE_ROOF_HEX[v.tone];
    const gateCos = Math.cos(v.gateAngle);
    const gateSin = Math.sin(v.gateAngle);
    const gateFaceYaw = Math.atan2(gateCos, gateSin);

    // 0. 마을 지면 실제 판석·자갈 텍스처 코트야드(지형 곡면 밀착 + 유기적 알파 경계로 초원과 자연스럽게 블렌딩, 평면 단색 원판 탈피)
    // 석재 포장이 깔리는 마을(Tier 3 이상·citadel 바이옴)은 성벽 안쪽까지 깔끔한 석재 포장을 유지하고, 바깥 길·잔디와 만나는 외곽·정문 경계만 부드럽게 마감한다.
    const useFlagstoneGround = v.overallTier >= 3 || isCitadelBiome;
    const isHighTierStonePlaza = v.overallTier >= 4;
    const courtyardSpan = (v.radius + (useFlagstoneGround ? 1.8 : 1.1)) * 2;
    const courtyardSeg = useFlagstoneGround ? 36 : 24;
    const courtyardGeo = new PlaneGeometry(courtyardSpan, courtyardSpan, courtyardSeg, courtyardSeg);
    courtyardGeo.rotateX(-Math.PI * 0.5);
    const cPos = courtyardGeo.attributes["position"] as BufferAttribute;
    const cUv = courtyardGeo.attributes["uv"] as BufferAttribute;
    const cRgba = new Float32Array(cPos.count * 4);
    const themeTintR =
      isSnowTheme ? 0.94 : isCitadelBiome ? 0.93 : isSakuraBiome ? 1.01 : isAutumnBiome ? 1.03 : 1.00;
    const themeTintG =
      isSnowTheme ? 0.98 : isCitadelBiome ? 0.96 : isSakuraBiome ? 0.95 : isAutumnBiome ? 0.96 : 0.99;
    const themeTintB =
      isSnowTheme ? 1.04 : isCitadelBiome ? 1.02 : isSakuraBiome ? 0.95 : isAutumnBiome ? 0.88 : 0.96;
    const uvScale = useFlagstoneGround ? 0.28 : 0.32;
    for (let i = 0; i < cPos.count; i += 1) {
      const lx = cPos.getX(i);
      const lz = cPos.getZ(i);
      const wx = v.x + lx;
      const wz = v.z + lz;
      const wy = getTerrainBaseHeight(wx, wz) + 0.024;
      cPos.setY(i, wy);
      cUv.setXY(i, lx * uvScale, lz * uvScale);

      const dv = Math.hypot(lx, lz);
      const ang = Math.atan2(lz, lx);
      const edgeWave =
        Math.sin(ang * 5.0 + v.x * 0.7) * 0.58
        + Math.cos(ang * 3.0 - v.z * 0.6) * 0.46
        + Math.sin(ang * 8.0 + v.x * 1.3) * 0.24;
      let edgeAlpha: number;
      if (useFlagstoneGround) {
        let dGate = Math.abs(ang - v.gateAngle);
        if (dGate > Math.PI) dGate = Math.PI * 2 - dGate;
        const gateApronW = 1 - smoothstep(0.32, 0.62, dGate);
        const subtleWave = edgeWave * 0.14;
        const innerR = v.radius - 0.35 + gateApronW * 0.45 + subtleWave * 0.5;
        const outerR = v.radius + 0.65 + gateApronW * 0.95 + subtleWave;
        edgeAlpha = 1 - smoothstep(innerR, outerR, dv);
      } else {
        const innerR = Math.max(2.2, v.radius - 2.55 + edgeWave);
        const outerR = v.radius + 0.05 + edgeWave;
        edgeAlpha = 1 - smoothstep(innerR, outerR, dv);
      }
      const brookMask = isInBrookChannel(wx, wz, 0.4) ? 0 : 1;
      const peakAlpha = isHighTierStonePlaza ? 0.96 : useFlagstoneGround ? 0.94 : 0.86;
      const subtleVar = 0.94 + ((Math.sin(wx * 0.55 + wz * 0.42) * 0.5 + 0.5) * 0.10);

      cRgba[i * 4 + 0] = Math.min(1, themeTintR * subtleVar);
      cRgba[i * 4 + 1] = Math.min(1, themeTintG * subtleVar);
      cRgba[i * 4 + 2] = Math.min(1, themeTintB * subtleVar);
      cRgba[i * 4 + 3] = edgeAlpha * peakAlpha * brookMask;
    }
    courtyardGeo.setAttribute("color", new BufferAttribute(cRgba, 4));
    cPos.needsUpdate = true;
    cUv.needsUpdate = true;
    courtyardGeo.computeVertexNormals();
    const courtyardMesh = new Mesh(courtyardGeo, useFlagstoneGround ? matVillageFlagstone : matVillageGravel);
    courtyardMesh.position.set(v.x, 0, v.z);
    courtyardMesh.receiveShadow = true;
    courtyardMesh.renderOrder = 0;
    parent.add(courtyardMesh);

    // 1. 마을 중앙 석조 메달리온(오솔길 리본 y+0.060 위로 안정적으로 안착하는 다단 석재 기단 + 은은한 사령관 색 석재 상감 + 황동 테두리 + 방사형 판석 링)
    const stoneInlayHex = new Color(toneHex).lerp(new Color(0xa59d8f), 0.48).getHex();
    const outerCurbMat = isSnowTheme || isCitadelBiome || v.overallTier >= 4 ? matStone : matStoneDark;
    const innerMedallionMat = isSnowTheme || isCitadelBiome || v.overallTier >= 4 ? matMarble : matStone;
    addContactShadow(b, v.x, v.z, 2.52, 2.52);
    b.addCylinder(outerCurbMat, [v.x, gy + 0.052, v.z], [2.28, 0.068, 2.28], undefined, { receiveShadow: true });
    b.addCylinder(innerMedallionMat, [v.x, gy + 0.082, v.z], [1.94, 0.044, 1.94], undefined, {
      color: isSnowTheme || isCitadelBiome ? 0xd9e0e6 : 0xd0c7b6,
      receiveShadow: true,
    });
    // 플라스틱 평면 원반 대신 석조 테두리 안에 은은하게 가라앉은 사령관 색 석재 인레이 + 황동 미세 테두리
    b.addTorus(matStone, [v.x, gy + 0.106, v.z], [1.74, 0.15, 1.74], undefined, { color: stoneInlayHex, receiveShadow: true });
    b.addTorus(matBrass, [v.x, gy + 0.110, v.z], [1.54, 0.06, 1.54]);
    b.addCylinder(matStoneDark, [v.x, gy + 0.104, v.z], [0.58, 0.024, 0.58], undefined, {
      color: stoneInlayHex,
      receiveShadow: true,
    });
    if (useFlagstoneGround) {
      // 석재 포장 광장(Tier 3 이상·citadel): 불규칙한 방사형 디딤판 대신 메달리온 외곽을 단정하게 감싸는 낮은 석조 연석 링으로 마감
      b.addCylinder(outerCurbMat, [v.x, gy + 0.036, v.z], [2.58, 0.036, 2.58], undefined, {
        color: isSnowTheme || isCitadelBiome ? 0xd4dde5 : 0xd0c7b6,
        receiveShadow: true,
      });
    } else {
      const medallionFlagPalette = isSnowTheme || isCitadelBiome
        ? [0xd2dbe3, 0xc4cfd9, 0xbdc8d4]
        : [0xd2c9b7, 0xc7bea9, 0xbdb5a4];
      for (let ri = 0; ri < 12; ri += 1) {
        const ra = (ri / 12) * Math.PI * 2 + v.gateAngle;
        const rx = v.x + Math.cos(ra) * 2.54;
        const rz = v.z + Math.sin(ra) * 2.54;
        const ry = getTerrainBaseHeight(rx, rz);
        if (ry < 0.05) continue;
        const wStone = 0.58 + (ri % 3) * 0.06;
        const dStone = 0.40 + ((ri + 1) % 2) * 0.06;
        b.addBox(
          ri % 2 === 0 ? matStone : matStoneDark,
          [rx, ry + 0.048, rz],
          [wStone, 0.048, dStone],
          [0, -ra + (hash2(rx, rz) - 0.5) * 0.14, 0],
          { color: medallionFlagPalette[ri % medallionFlagPalette.length], receiveShadow: true },
        );
        addContactShadow(b, rx, rz, wStone * 0.62, dStone * 0.62, -ra);
      }
    }

    // 1b. 제독 커스텀 마을 중앙 랜드마크 (#4: 분수대 / 벚꽃 정자 / 별빛 시계탑 / 모닥불 쉼터 / 황금 트로피)
    const chosenLandmark = v.landmark ?? "default";
    if (chosenLandmark !== "default") {
      // 정문-중앙 사령관 스폰(v.x + gateCos*1.15) 뒤쪽 중심부(v.x - gateCos*0.35)에 시야·동선 비간섭으로 배치
      const lmx = v.x - gateCos * 0.35;
      const lmz = v.z - gateSin * 0.35;
      const lmy = getTerrainBaseHeight(lmx, lmz);
      if (lmy >= 0.05) {
        if (chosenLandmark === "fountain") {
          // 사발의 안쪽을 비워 기존 수면을 가리지 않고, 꼭대기 노즐 하단은 받침에 끼운다.
          const masonry = new Mesh(fountainGeo, matMarble);
          masonry.position.set(lmx, lmy, lmz);
          masonry.rotation.y = gateFaceYaw;
          masonry.castShadow = true;
          masonry.receiveShadow = true;
          parent.add(masonry);
          b.withFrame(lmx, lmy, lmz, gateFaceYaw, 1.0, () => {
            b.addCylinder(matWaterTile, [0, 0.28, 0], [1.72, 0.10, 1.72]);
            b.addCylinder(matWaterTile, [0, 1.25, 0], [0.84, 0.05, 0.84]);
            b.addCylinder(matBrass, [0, 1.30, 0], [0.28, 0.14, 0.28], undefined, { tapered: true });
            b.addCylinder(matBrass, [0, 1.54, 0], [0.16, 0.42, 0.16], undefined, { tapered: true });
            b.addOctahedron(matAccentBase, [0, 1.82, 0], [0.25, 0.283, 0.25], undefined, { color: toneHex });
          });
          colliders.push({ x: lmx, z: lmz, r: 1.12 });
          addCameraOccluder(lmx, lmz, 0.95, 1.9, 0, "prop");
        } else if (chosenLandmark === "pavilion" && assetRegistry.hasCustomModel("pavilion")) {
          queueInstancedSlot("pavilion", {
            x: lmx,
            y: lmy,
            z: lmz,
            rotationY: gateFaceYaw,
            scale: 0.72,
            roofTintHex: toneHex,
          });
          colliders.push({ x: lmx, z: lmz, r: 1.18 });
          addCameraOccluder(lmx, lmz, 1.1, 3.1, 0, "prop");
        } else if (chosenLandmark === "clocktower") {
          b.withFrame(lmx, lmy, lmz, gateFaceYaw, 1.0, () => {
            b.addBox(matStoneDark, [0, 0.18, 0], [1.26, 0.36, 1.26], undefined, { receiveShadow: true, castShadow: true, color: houseTint.tower });
            b.addBox(matMarble, [0, 1.26, 0], [0.88, 1.88, 0.88], undefined, { castShadow: true, receiveShadow: true });
            b.addBox(matStone, [0, 2.24, 0], [1.02, 0.16, 1.02], undefined, { color: houseTint.tower });
            // 사면 발광 시계판 + 황동 테두리: 원판을 세운 뒤 벽마다 바깥쪽으로 향하게 한다.
            for (let fi = 0; fi < 4; fi += 1) {
              b.withFrame(0, 1.79, 0, fi * Math.PI / 2, 1, () => {
                b.addCylinder(matBrass, [0, 0, 0.46], [0.62, 0.09, 0.62], [Math.PI / 2, 0, 0]);
                b.addCylinder(matLanternGlass, [0, 0, 0.50], [0.50, 0.06, 0.50], [Math.PI / 2, 0, 0]);
              });
            }
            b.addCone(matRoofBase, [0, 2.90, 0], [1.42, 1.24, 1.42], undefined, { color: toneHex, castShadow: true });
            b.addSphere(matBrass, [0, 3.54, 0], [0.17, 0.23, 0.17]);
          });
          streetlampAnchors.push(new Vector3(lmx, lmy + 2.2, lmz));
          colliders.push({ x: lmx, z: lmz, r: 0.85 });
          addCameraOccluder(lmx, lmz, 0.72, 3.5, 0, "building");
        } else if (chosenLandmark === "campfire-lounge") {
          if (assetRegistry.hasCustomModel("campfire")) {
            queueInstancedSlot("campfire", { x: lmx, y: lmy, z: lmz, rotationY: gateFaceYaw, scale: 0.92 });
          } else {
            for (let i = 0; i < 6; i += 1) {
              const a = (i / 6) * Math.PI * 2;
              b.addDodeca(matStone, [lmx + Math.cos(a) * 0.52, lmy + 0.08, lmz + Math.sin(a) * 0.52], [0.28, 0.16, 0.26], undefined, { flat: true });
            }
          }
          registerFlame(lmx, lmy + 0.10, lmz, 0.74);
          streetlampAnchors.push(new Vector3(lmx, lmy + 1.0, lmz));
          colliders.push({ x: lmx, z: lmz, r: 0.78 });
          // 모닥불 양옆 아늑한 목재 벤치
          addWoodenBench(b, lmx - gateSin * 1.45, lmz + gateCos * 1.45, gateFaceYaw - Math.PI * 0.5);
        } else if (chosenLandmark === "trophy" && assetRegistry.hasCustomModel("trophy-statue")) {
          queueInstancedSlot("trophy-statue", { x: lmx, y: lmy, z: lmz, rotationY: gateFaceYaw, scale: 1.05 });
          colliders.push({ x: lmx, z: lmz, r: 0.78 });
          addCameraOccluder(lmx, lmz, 0.72, 2.55, 0, "prop");
        }
        addContactShadow(b, lmx, lmz, 1.25, 1.25);
        addGrassClearZone(lmx, lmz, 1.55);
      }
    }

    // 2. 외곽 경계 아크 (입구 ±0.46 rad 개방)
    const boundaryR = v.radius - 0.15;
    const gapHalf = 0.46;
    const arcSpan = Math.PI * 2 - gapHalf * 2;
    const segCount = Math.max(10, Math.round((boundaryR * arcSpan) / 2.2));
    const isStoneWall = isCitadelBiome || v.overallTier >= 3;
    const isGrandWall = isCitadelBiome || v.overallTier >= 4;
    const wallShade = isSnowTheme || isCitadelBiome ? 0xaac6ee : 0xcddbf4;

    for (let i = 0; i <= segCount; i += 1) {
      const a0 = v.gateAngle + gapHalf + (i / segCount) * arcSpan;
      const px = v.x + Math.cos(a0) * boundaryR;
      const pz = v.z + Math.sin(a0) * boundaryR;
      const py = getTerrainBaseHeight(px, pz);
      if (py < 0.05) continue;

      const tangYaw = Math.atan2(-Math.sin(a0), Math.cos(a0));
      if (isStoneWall) {
        if (i % 2 === 0 || i === segCount) {
          b.addBox(isGrandWall ? matMarble : matStone, [px, py + 0.50, pz], [0.42, 1.0, 0.42], [0, tangYaw, 0]);
          if (isGrandWall) {
            b.addSphere(matBrass, [px, py + 1.06, pz], [0.21, 0.24, 0.21]);
          }
          addCameraOccluder(px, pz, 0.46, 1.45, 0, "wall");
          colliders.push({ x: px, z: pz, r: 0.28 });
        }
      } else {
        addPicket(b, px, py, pz, tangYaw);
      }

      if (i < segCount) {
        const a1 = v.gateAngle + gapHalf + ((i + 1) / segCount) * arcSpan;
        const nx = v.x + Math.cos(a1) * boundaryR;
        const nz = v.z + Math.sin(a1) * boundaryR;
        const mx = (px + nx) * 0.5;
        const mz = (pz + nz) * 0.5;
        const my = getTerrainBaseHeight(mx, mz);
        const segLen = Math.hypot(nx - px, nz - pz);
        const segYaw = Math.atan2(nx - px, nz - pz);

        if (isStoneWall) {
          b.addBox(isGrandWall ? matStone : matStoneDark, [mx, my + 0.30, mz], [0.27, 0.60, segLen + 0.08], [0, segYaw, 0], { color: wallShade, receiveShadow: true });
          if (isGrandWall) {
            b.addBox(matMarble, [mx, my + 0.63, mz], [0.36, 0.11, segLen + 0.10], [0, segYaw, 0]);
          }
          addCameraOccluder(mx, mz, 0.42, 1.15, 0, "wall");
          colliders.push({ x: mx, z: mz, r: 0.24 });
        } else {
          addFenceRails(b, px, py, pz, nx, nz);
        }
      }
    }

    // 3. 마을 입구 문주(Blender 정문 아치 GLB 우선, 폴백 유지) + 성문 배너/현판 텍스처 + 마을 푯말
    const gateDist = villageGateRadius(v);
    const gx = v.x + gateCos * gateDist;
    const gz = v.z + gateSin * gateDist;
    const perpX = -gateSin;
    const perpZ = gateCos;
    const gateHalfW = 1.95;
    const gateCosYaw = Math.cos(gateFaceYaw);
    const gateSinYaw = Math.sin(gateFaceYaw);
    const toGateWorld = (ox: number, oy: number, oz: number, lx: number, ly: number, lz: number) => ({
      x: ox + lx * gateCosYaw + lz * gateSinYaw,
      y: oy + ly,
      z: oz - lx * gateSinYaw + lz * gateCosYaw,
    });

    const gateSlot: WorldModelSlot = isStoneWall ? "village-gate-stone" : "village-gate-wood";
    const hasCustomGate = assetRegistry.hasCustomModel(gateSlot);
    const gpy = getTerrainBaseHeight(gx, gz);
    if (hasCustomGate) {
      if (gpy >= 0.05) {
        queueInstancedSlot(gateSlot, {
          x: gx,
          y: gpy,
          z: gz,
          rotationY: gateFaceYaw,
          scale: 1.0,
          roofTintHex: toneHex,
        });
        addContactShadow(b, gx, gz, isStoneWall ? 2.55 : 2.15, 0.95, gateFaceYaw);
        // 석문/목문 좌우 기둥을 카메라 차폐체로 등록해 꾸미기·대화 시 기둥 뒤 가림 자동 회피
        for (const side of [-1, 1]) {
          addCameraOccluder(
            gx + perpX * gateHalfW * side,
            gz + perpZ * gateHalfW * side,
            isStoneWall ? 0.68 : 0.45,
            isStoneWall ? 3.4 : 2.6,
            0,
            "building",
          );
        }
      }
    } else {
      for (const side of [-1, 1]) {
        const px = gx + perpX * gateHalfW * side;
        const pz = gz + perpZ * gateHalfW * side;
        const py = getTerrainBaseHeight(px, pz);
        if (py < 0.05) continue;

        if (isStoneWall) {
          b.addBox(isGrandWall ? matMarble : matStone, [px, py + 1.05, pz], [0.61, 2.1, 0.61], [0, gateFaceYaw, 0], { castShadow: true, receiveShadow: true, color: wallShade });
          b.addBox(matStoneDark, [px, py + 2.15, pz], [0.78, 0.19, 0.78], [0, gateFaceYaw, 0]);
        } else {
          b.addCylinder(matTimber, [px, py + 0.92, pz], [0.34, 1.85, 0.34], undefined, { tapered: true, castShadow: true });
        }
        // 깃대 + 사령관 테마 색 깃발
        const poleH = isStoneWall ? 3.55 : 2.95;
        b.addCylinder(matWood, [px, py + poleH * 0.5, pz], [0.11, poleH, 0.11], undefined, { tapered: true });
        b.addSphere(matBrass, [px, py + poleH + 0.06, pz], [0.20, 0.20, 0.20]);
        registerBanner(px, py + poleH - 0.34, pz, gateFaceYaw + side * 0.4, toneHex, 0.96, 0.48);
      }

      // Tier 3+ 마을 입구 아치 횡목 / 석조 아치 상인방
      if (isStoneWall) {
        b.addBox(isGrandWall ? matMarble : matTimber, [gx, gpy + 2.26, gz], [gateHalfW * 2 + 0.72, 0.26, 0.38], [0, gateFaceYaw, 0], { castShadow: true });
        b.addBox(matRoofBase, [gx, gpy + 2.48, gz], [gateHalfW * 2 + 1.24, 0.22, 0.86], [0, gateFaceYaw, 0], { color: toneHex });
      }
    }

    // 성문 중앙 현판 & 좌/우 문장 배너 캔버스 텍스처 부착 (단면 컬링 + 양면 정방향 부착으로 뒷면 미러링 차단, path/cwd 절대 미포함)
    if (gpy >= 0.05) {
      const gatePlaqueMat = createOwnedSignMaterial(
        createGatePlaqueTexture(v.label, toneHex, v.overallTier),
        false,
      );
      const gateBannerMat = createOwnedSignMaterial(
        createGateBannerTexture(v.label, toneHex, theme, v.emblem ?? "star"),
        false,
      );

      if (hasCustomGate && isStoneWall) {
        // village-gate-stone.glb 상인방 정면(z=+0.27) & 뒷면(z=-0.53) 정방향 양면 현판 + 좌우 기둥 배너(x=±2.22, y=1.82)
        const plaquePos = toGateWorld(gx, gpy, gz, 0, 2.74, 0.27);
        mountTexturedPlaque(
          parent,
          gatePlaqueMat,
          plaquePos.x,
          plaquePos.y,
          plaquePos.z,
          1.38,
          0.42,
          gateFaceYaw,
          0,
          stoneGatePlaqueGeo,
        );
        for (const side of [-1, 1]) {
          const bFront = toGateWorld(gx, gpy, gz, side * 2.22, 1.82, 0.005);
          mountTexturedPlaque(parent, gateBannerMat, bFront.x, bFront.y, bFront.z, 0.38, 1.18, gateFaceYaw, 0, stoneGateBannerGeo);
        }
      } else if (hasCustomGate && !isStoneWall) {
        // village-gate-wood.glb CenterPlaque 정면(z=+0.205) & 뒷면(z=+0.086) 정방향 양면 현판 + 좌우 목재 문주 양면 배너
        const plaquePos = toGateWorld(gx, gpy, gz, 0, 2.52, 0.205);
        mountTexturedPlaque(
          parent,
          gatePlaqueMat,
          plaquePos.x,
          plaquePos.y,
          plaquePos.z,
          0.72,
          0.28,
          gateFaceYaw,
          0,
          woodGatePlaqueGeo,
        );
        for (const side of [-1, 1]) {
          const bFront = toGateWorld(gx, gpy, gz, side * 1.70, 1.75, 0.11);
          mountTexturedPlaque(
            parent,
            gateBannerMat,
            bFront.x,
            bFront.y,
            bFront.z,
            0.28,
            0.84,
            gateFaceYaw,
            0,
            woodGateBannerGeo,
          );
        }
      } else if (isStoneWall) {
        const plaquePos = toGateWorld(gx, gpy, gz, 0, 2.26, 0.21);
        mountTexturedPlaque(
          parent,
          gatePlaqueMat,
          plaquePos.x,
          plaquePos.y,
          plaquePos.z,
          1.32,
          0.38,
          gateFaceYaw,
          0,
          fallbackStoneGatePlaqueGeo,
        );
      }
    }

    // 마을 정문 양쪽 문주·상인방 카메라 가림 방지, A* 기둥 우회 콜라이더 및 입구 잔디/꽃 정리
    addGrassClearZone(gx, gz, 2.85);
    addGrassClearBox(gx, gz, 2.85, 1.65, gateFaceYaw);
    // village-gate-stone.glb 석조 기둥 중심은 ±1.54m(외곽 ±1.98m) — 중앙 1.38m 통로를 보존하면서 기둥 관통을 차단
    const gatePillarHalfOffset = hasCustomGate && isStoneWall ? 1.68 : gateHalfW;
    const gatePillarColliderR = isStoneWall ? 0.43 : 0.34;
    for (const side of [-1, 1]) {
      const pillarX = gx + perpX * gatePillarHalfOffset * side;
      const pillarZ = gz + perpZ * gatePillarHalfOffset * side;
      addCameraOccluder(gx + perpX * gateHalfW * side, gz + perpZ * gateHalfW * side, 0.72, isStoneWall ? 4.0 : 3.4, 0, "gate");
      colliders.push({ x: pillarX, z: pillarZ, r: gatePillarColliderR });
    }
    if (isStoneWall) {
      addCameraOccluder(gx, gz, 1.70, 4.0, 2.25, "gate");
    }

    // 마을 입구 푯말 (오른쪽 바깥, Blender village-signpost.glb 우선 + 사령관 약칭/문양 캔버스 텍스처)
    const signX = gx + perpX * (gateHalfW + 1.05) + gateCos * 0.45;
    const signZ = gz + perpZ * (gateHalfW + 1.05) + gateSin * 0.45;
    const signY = getTerrainBaseHeight(signX, signZ);
    if (signY >= 0.05) {
      const hasCustomSignpost = assetRegistry.hasCustomModel("village-signpost");
      if (hasCustomSignpost) {
        queueInstancedSlot("village-signpost", {
          x: signX,
          y: signY,
          z: signZ,
          rotationY: gateFaceYaw,
          scale: 1.0,
          roofTintHex: toneHex,
        });
      } else {
        b.withFrame(signX, signY, signZ, gateFaceYaw, 1, () => {
          b.addCylinder(matBark, [0, 0.72, 0], [0.14, 1.44, 0.14], undefined, { tapered: true });
          b.addBox(matWoodLight, [0, 1.18, 0.04], [1.12, 0.42, 0.08]);
          b.addBox(matAccentBase, [0, 1.40, 0.04], [1.18, 0.08, 0.10], undefined, { color: toneHex });
        });
      }
      const villageSignMat = createOwnedSignMaterial(
        createVillageSignTexture(v.label, toneHex, v.overallTier, theme),
        false,
      );
      if (hasCustomSignpost) {
        // village-signpost.glb SignFace 정면 (center 0.01, 1.11, z=+0.132)
        const sp = toGateWorld(signX, signY, signZ, 0.01, 1.11, 0.132);
        const signPlaque = mountTexturedPlaque(parent, villageSignMat, sp.x, sp.y, sp.z, 0.80, 0.37, gateFaceYaw);
        customizerClearableObjects.push({ obj: signPlaque, x: signX, z: signZ, mode: "tallProp" });
      } else {
        const sp = toGateWorld(signX, signY, signZ, 0, 1.18, 0.09);
        const signPlaque = mountTexturedPlaque(parent, villageSignMat, sp.x, sp.y, sp.z, 1.02, 0.36, gateFaceYaw);
        customizerClearableObjects.push({ obj: signPlaque, x: signX, z: signZ, mode: "tallProp" });
      }
      addContactShadow(b, signX, signZ, 0.56, 0.56);
      addGrassClearZone(signX, signZ, 1.18);
      colliders.push({ x: signX, z: signZ, r: 0.34 });
    }

    // 입구 가로등 (정문 배너 ±1.70·처마 ±1.92와 충분한 외곽·전방 여유 확보 + 별빛 연못·착지 지점 비겹침 가드)
    const pondLandingX = STARLIGHT_POND_POS.x + 0.1;
    const pondLandingZ = STARLIGHT_POND_POS.z + 2.55;
    const isClearOfPond = (x: number, z: number): boolean =>
      Math.hypot(x - pondLandingX, z - pondLandingZ) >= 3.5
      && Math.hypot(x - STARLIGHT_POND_POS.x, z - STARLIGHT_POND_POS.z) >= 3.5;
    const lampX = gx - perpX * (gateHalfW + 1.95) + gateCos * 1.45;
    const lampZ = gz - perpZ * (gateHalfW + 1.95) + gateSin * 1.45;
    if (isClearOfPond(lampX, lampZ)) {
      addHangingStreetlamp(b, lampX, lampZ, gateFaceYaw + Math.PI * 0.22, true);
      colliders.push({ x: lampX, z: lampZ, r: 0.32 });
    }
    if (isCitadelBiome || isAutumnBiome || isSnowTheme) {
      const rightLampX = gx + perpX * (gateHalfW + 2.15) + gateCos * 1.45;
      const rightLampZ = gz + perpZ * (gateHalfW + 2.15) + gateSin * 1.45;
      if (isClearOfPond(rightLampX, rightLampZ)) {
        addHangingStreetlamp(b, rightLampX, rightLampZ, gateFaceYaw - Math.PI * 0.22, isAutumnBiome || isSnowTheme);
        colliders.push({ x: rightLampX, z: rightLampZ, r: 0.32 });
      }
    }
    // 외곽 2·3링 소규모 마을(Tier 0~2) 정문 아치 하부 은은한 호박빛 라이트 풀 (동적 PointLight 미추가, nightFactor 연동)
    if (v.overallTier <= 2 && gpy >= 0.05) {
      const gatePoolX = gx + gateCos * 0.35;
      const gatePoolZ = gz + gateSin * 0.35;
      const gatePoolY = Math.max(gpy, getTerrainBaseHeight(gatePoolX, gatePoolZ));
      windowGroundAnchors.push({
        x: gatePoolX,
        y: gatePoolY,
        z: gatePoolZ,
        yaw: gateFaceYaw,
        width: 4.35,
        depth: 3.45,
      });
    }

    // 3a. 마을 내부 자연 판석·자갈 디딤돌 패스 (석재 미포장 저티어 마을만 유지; 석재 포장 광장 내부 중복 디딤돌 생략)
    if (!useFlagstoneGround) {
      const pathFlagPalette = isCitadelBiome || isSnowTheme
        ? [0xd5dde5, 0xc7d1db, 0xbfc9d4]
        : isSakuraBiome
          ? [0xe2d3cf, 0xd4c6bf, 0xc9bdb5]
          : [0xd5cbb8, 0xc8bfa9, 0xbeb5a3, 0xcfc4b0];
      const laySteppingPath = (ax: number, az: number, bx: number, bz: number, startMargin: number, endMargin: number) => {
        const dx = bx - ax;
        const dz = bz - az;
        const dist = Math.hypot(dx, dz);
        const usable = dist - startMargin - endMargin;
        if (usable < 0.55) return;
        const steps = Math.max(2, Math.round(usable / 0.82));
        const dirX = dx / dist;
        const dirZ = dz / dist;
        const latX = -dirZ;
        const latZ = dirX;
        for (let si = 0; si <= steps; si += 1) {
          const dAlong = startMargin + (si / steps) * usable;
          const jitter = ((si % 2 === 0 ? 1 : -1) * 0.16) + (hash2(ax + si, az - si) - 0.5) * 0.12;
          const sx = ax + dirX * dAlong + latX * jitter;
          const sz = az + dirZ * dAlong + latZ * jitter;
          const sy = getTerrainBaseHeight(sx, sz);
          if (sy < 0.05) continue;
          const stoneMat = si % 3 === 0 ? matStoneDark : matStone;
          const diam = 0.64 + hash2(sx * 2.1, sz * 1.9) * 0.26;
          const stoneRot = hash2(sx, sz) * Math.PI;
          b.addCylinder(stoneMat, [sx, sy + 0.022, sz], [diam, 0.042, diam * 0.84], [0, stoneRot, 0], {
            color: pathFlagPalette[si % pathFlagPalette.length],
            receiveShadow: true,
          });
          addContactShadow(b, sx, sz, diam * 0.54, diam * 0.48, stoneRot);
        }
      };
      laySteppingPath(gx, gz, v.x, v.z, 0.75, 1.35);
      for (const district of v.districts) {
        laySteppingPath(v.x, v.z, district.x, district.z, 1.35, Math.max(1.55, district.radius * 0.66));
      }
    }

    // 3b. 루틴 풍차 ((routineTotalCount ?? routineCount) > 0): 마을 입구 좌측 외곽에 미니 목조 풍차탑 + 회전 날개
    const routineTotal = v.routineTotalCount ?? v.routineCount;
    if (routineTotal > 0) {
      const { x: mx, z: mz } = computeVillageWindmillPos(v);
      const my = getTerrainBaseHeight(mx, mz);
      if (my >= 0.05) {
        const millYaw = gateFaceYaw;
        b.withFrame(mx, my, mz, millYaw, 1, () => {
          b.addCylinder(matStone, [0, 0.34, 0], [1.61, 0.68, 1.61], undefined, { tapered: true, castShadow: true, receiveShadow: true, color: wallShade });
          b.addCylinder(matPlasterWarm, [0, 1.48, 0], [1.24, 1.72, 1.24], undefined, { tapered: true, castShadow: true, receiveShadow: true });
          b.addCylinder(matWood, [0, 0.68, 0], [1.42, 0.16, 1.42], undefined, { color: 0xe0b59b });
          b.addCone(matRoofBase, [0, 2.78, 0], [1.48, 1.00, 1.48], undefined, { color: toneHex, castShadow: true });
          b.addSphere(matBrass, [0, 3.30, 0], [0.16, 0.20, 0.16]);
          // 외벽(y=1.42 기준 반경 ~0.54m) 밖으로 돌출되는 4면 격자 창(matLanternGlass) + 처마 걸이 등불
          // 정면(+Z) 날개 회전면(z=0.82)과 충분한 여유를 두고 전방·측면·후면 모두에서 야간 창빛이 켜지도록 배치한다.
          const winAngles = [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5];
          const winY = 1.42;
          const winR = 0.54;
          for (let wi = 0; wi < winAngles.length; wi += 1) {
            const wa = winAngles[wi]!;
            const sinA = Math.sin(wa);
            const cosA = Math.cos(wa);
            b.withFrame(sinA * winR, winY, cosA * winR, wa, 0.54, () => {
              addWindowLattice(b, matLanternGlass);
              b.addBox(matWood, [0, -0.46, 0.04], [0.91, 0.12, 0.33]);
            });
          }
          for (const eaveSide of [-1, 1]) {
            const ex = eaveSide * 0.56;
            b.addBox(matIron, [eaveSide * 0.49, 2.18, 0], [0.18, 0.032, 0.032]);
            b.addCylinder(matIron, [ex, 2.13, 0], [0.024, 0.09, 0.024]);
            b.addCylinder(matLanternGlass, [ex, 2.02, 0], [0.13, 0.17, 0.13]);
            b.addCone(matIron, [ex, 2.12, 0], [0.18, 0.06, 0.18]);
          }
          b.addCylinder(matTimber, [0, 2.18, 0.58], [0.15, 0.42, 0.15], [Math.PI * 0.5, 0, 0]);
          b.addSphere(matBrass, [0, 2.18, 0.80], [0.18, 0.18, 0.18]);
        });
        addContactShadow(b, mx, mz, 1.15, 1.15);
        addGrassClearZone(mx, mz, 1.45);
        addCameraOccluder(mx, mz, 1.0, 3.4, 0, "building");
        colliders.push({ x: mx, z: mz, r: 0.95 });
        if (animatedRoutineWindmills.length < MAX_ROUTINE_WINDMILLS) {
          const sinYaw = Math.sin(millYaw);
          const cosYaw = Math.cos(millYaw);
          const axleX = mx + sinYaw * 0.82;
          const axleZ = mz + cosYaw * 0.82;
          const initialPhase = mx * 0.21 + mz * 0.17;
          const initialSpeed = v.routineRunning
            ? 2.85
            : v.routineCount > 0
              ? 1.05
              : 0.08;
          animatedRoutineWindmills.push({
            villageId: v.id,
            baseX: mx,
            baseY: my,
            baseZ: mz,
            x: axleX,
            y: my + 2.18,
            z: axleZ,
            lanternX: mx + sinYaw * 0.72,
            lanternY: my + 1.38,
            lanternZ: mz + cosYaw * 0.72,
            // 마을 담장·가로등 반대편(전방 우측 개방 공간)에 작고 단정한 알림 표식 배치
            markerX: mx - cosYaw * 0.98 + sinYaw * 0.36,
            markerY: my + 2.86,
            markerZ: mz + sinYaw * 0.98 + cosYaw * 0.36,
            faceYaw: millYaw,
            phase: initialPhase,
            angle: initialPhase,
            currentSpeed: initialSpeed,
            runningGlow: v.routineRunning ? 1 : 0,
            attentionFade: v.routineNeedsAttention ? 1 : 0,
          });
        }
      }
    }

    // 3c·3d 황금 업적 기념비 · 벚꽃 등불 아치 · 트로피 동상은
    // `syncVillageTrophies` 증분 레이어에서 사령관 마을 단위로 독립 갱신한다(목표 완료 시 전체 월드 리빌드 차단).

    // 4. 내부 Theater 구역(District) 건축물 배치
    if (v.districts.length === 0) {
      // 미배정 사령관 마을: 개척 대기 아늑한 벤치 & 모닥불 쉼터
      addWoodenBench(b, v.x - perpX * 2.1, v.z - perpZ * 2.1, gateFaceYaw + 0.6);
      const fireX = v.x - gateCos * 2.2;
      const fireZ = v.z - gateSin * 2.2;
      const fireY = getTerrainBaseHeight(fireX, fireZ);
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        b.addDodeca(matStone, [fireX + Math.cos(a) * 0.48, fireY + 0.07, fireZ + Math.sin(a) * 0.48], [0.28, 0.16, 0.24], undefined, { flat: true });
      }
      registerFlame(fireX, fireY + 0.10, fireZ, 0.68);
    } else {
      for (let di = 0; di < v.districts.length; di += 1) {
        buildDistrict(b, parent, v.districts[di]!, theme, v.overallTier, di);
      }
    }

    // 4b. (#2) 마을 중정 생활 밀도 소품 (벤치 · 화단 · Tier 1~3 공방 통/상자 · Tier 4~5 석조 화로대)
    // 건물·정문·중앙 광장을 피한 열린 중정 슬롯에 자동 배치해 "실제 살아 숨쉬는 마을" 밀도를 만든다.
    const courtyardPropSlots: readonly [number, number, "bench" | "flower" | "craft"][] = [
      [v.gateAngle + 0.92, v.radius - 1.95, "bench"],
      [v.gateAngle - 0.92, v.radius - 1.95, "bench"],
      [v.gateAngle + 1.55, Math.min(4.2, v.radius * 0.48), "flower"],
      [v.gateAngle - 1.55, Math.min(4.2, v.radius * 0.48), "flower"],
      [v.gateAngle + 0.56, v.radius - 1.75, "craft"],
      [v.gateAngle - 0.56, v.radius - 1.75, "craft"],
    ];
    let placedCourtyardProps = 0;
    for (const [ang, dist, kind] of courtyardPropSlots) {
      if (placedCourtyardProps >= 5) break;
      const px = v.x + Math.cos(ang) * dist;
      const pz = v.z + Math.sin(ang) * dist;
      const py = getTerrainBaseHeight(px, pz);
      if (py < 0.05) continue;
      if (Math.hypot(px - v.x, pz - v.z) < 2.65) continue;
      if (Math.hypot(px - gx, pz - gz) < 2.65) continue;
      if (v.districts.some((d) => Math.hypot(px - d.x, pz - d.z) < d.radius * 0.72 + 1.15)) continue;
      if (colliders.some((c) => Math.hypot(px - c.x, pz - c.z) < c.r + 0.95)) continue;

      const faceCenterYaw = Math.atan2(v.x - px, v.z - pz);
      if (kind === "bench") {
        addWoodenBench(b, px, pz, faceCenterYaw);
      } else if (kind === "flower") {
        addStorybookFlowerbed(b, px, pz, faceCenterYaw, 0.92, isSakuraBiome);
        addContactShadow(b, px, pz, 0.68, 0.68);
      } else if (v.overallTier >= 4) {
        // Tier 4~5: 따뜻한 석조 화로대/정원 랜턴 기둥
        b.withFrame(px, py, pz, faceCenterYaw, 1.0, () => {
          b.addBox(matMarble, [0, 0.10, 0], [0.64, 0.20, 0.64], undefined, { receiveShadow: true });
          b.addCylinder(matStone, [0, 0.48, 0], [0.38, 0.58, 0.38], undefined, { tapered: true, castShadow: true });
          b.addCylinder(matBrass, [0, 0.80, 0], [0.54, 0.12, 0.54], [Math.PI, 0, 0], { tapered: true });
          b.addCylinder(matIron, [0, 0.857, 0], [0.557, 0.042, 0.557]);
          b.addSphere(matLanternGlass, [0, 0.94, 0], [0.28, 0.22, 0.28]);
        });
        addContactShadow(b, px, pz, 0.44, 0.44);
        colliders.push({ x: px, z: pz, r: 0.46 });
      } else {
        // Tier 1~3: 공방 나무 통 + 보급 상자 + 꽃 화분 클러스터
        b.withFrame(px, py, pz, faceCenterYaw, 1.0, () => {
          addWorkshopSupplies(b, true);
        });
        addContactShadow(b, px, pz, 0.64, 0.56);
        colliders.push({ x: px, z: pz, r: 0.48 });
      }
      placedCourtyardProps += 1;
    }

    // 마을 광장 장식 화단 (flowerbed.glb — 벚꽃 바이옴이면 화단 추가 강조, 설원 테마는 눈 덮인 이끼 돌 악센트)
    if (isSnowTheme) {
      for (const side of [-1, 1]) {
        const mAng = v.gateAngle + Math.PI + side * 0.48;
        const mx = v.x + Math.cos(mAng) * (v.radius + 1.25);
        const mz = v.z + Math.sin(mAng) * (v.radius + 1.25);
        const my = getTerrainBaseHeight(mx, mz);
        if (my >= 0.08) {
          b.addDodeca(matSnowCap, [mx, my + 0.20, mz], [1.28, 0.46, 1.05], [0.1, mAng, 0], { flat: true, receiveShadow: true });
          b.addDodeca(matStone, [mx + 0.42 * side, my + 0.16, mz + 0.22], [0.64, 0.34, 0.56], [0.2, mAng, 0.1], { flat: true, receiveShadow: true });
          addGrassClearZone(mx, mz, 1.15);
        }
      }
    } else {
      const fbOffsets: readonly [number, number][] = isSakuraBiome
        ? [
            [perpX * 2.55 + gateCos * 1.65, perpZ * 2.55 + gateSin * 1.65],
            [-perpX * 2.55 + gateCos * 1.65, -perpZ * 2.55 + gateSin * 1.65],
            [perpX * 2.45 - gateCos * 1.55, perpZ * 2.45 - gateSin * 1.55],
            [-perpX * 2.45 - gateCos * 1.55, -perpZ * 2.45 - gateSin * 1.55],
          ]
        : [
            [perpX * 2.65 + gateCos * 1.45, perpZ * 2.65 + gateSin * 1.45],
            [-perpX * 2.65 + gateCos * 1.45, -perpZ * 2.65 + gateSin * 1.45],
          ];
      for (const [ox, oz] of fbOffsets) {
        const fbx = v.x + ox;
        const fbz = v.z + oz;
        const overlapsDistrict = v.districts.some((d) => Math.hypot(fbx - d.x, fbz - d.z) < d.radius * 0.72 + 0.85);
        if (overlapsDistrict) continue;
        const fby = getTerrainBaseHeight(fbx, fbz);
        if (fby < 0.05) continue;
        addStorybookFlowerbed(b, fbx, fbz, hash2(fbx, fbz) * Math.PI * 2, isSakuraBiome ? 0.96 : 0.86, isSakuraBiome);
        addContactShadow(b, fbx, fbz, 0.94, 0.94);
        addGrassClearZone(fbx, fbz, 1.15);
      }
    }

    // 마을 외곽 장식 나무 (바이옴·이름 키워드별 수종 차별화 + 울타리 v.radius-0.15 비간섭 반경 + 도로/시냇물/인접 마을·입구 시야 회랑 회피 가드)
    const canPlaceVillageEdgeTree = (tx: number, tz: number): boolean => {
      if (isInBrookChannel(tx, tz, 1.5)) return false;
      if (isInVillageEntranceSightCorridor(tx, tz)) return false;
      const rd = minRoadDistance(tx, tz);
      if (rd.dist < rd.halfWidth + 1.35) return false;
      for (let oi = 0; oi < currentVillages.length; oi += 1) {
        const other = currentVillages[oi]!;
        if (other.id === v.id) continue;
        if (Math.hypot(tx - other.x, tz - other.z) < other.radius + 2.2) return false;
      }
      return true;
    };
    for (const side of [-1, 1]) {
      const tAng = v.gateAngle + Math.PI + side * 0.92;
      const tx = v.x + Math.cos(tAng) * (v.radius + 2.40);
      const tz = v.z + Math.sin(tAng) * (v.radius + 2.40);
      if (!canPlaceVillageEdgeTree(tx, tz)) continue;
      const kind = isSnowTheme
        ? "snow-pine"
        : isAutumnBiome
          ? "autumn"
          : isSakuraBiome
            ? "blossom"
            : isCitadelBiome
              ? "pine"
              : (v.tone === "rose" || v.tone === "plum" ? "blossom" : side > 0 ? "oak" : "pine");
      addTree(b, parent, tx, tz, isSakuraBiome || isAutumnBiome || isSnowTheme ? 1.08 : 0.96, kind, true);
    }
    if (isSakuraBiome || isAutumnBiome || isSnowTheme) {
      // 측면 프레이밍 나무는 입구 카메라 시야 회랑 밖(gateAngle ± 1.12 rad, radius + 2.65m)에 배치해 착지 직후 시야 가림·울타리 간섭 동시 차단
      for (const side of [-1, 1]) {
        if (side < 0 && (v.routineTotalCount ?? v.routineCount) > 0) continue;
        const eAng = v.gateAngle + side * 1.12;
        const tx = v.x + Math.cos(eAng) * (v.radius + 2.65);
        const tz = v.z + Math.sin(eAng) * (v.radius + 2.65);
        if (!isInVillageEntranceSightCorridor(tx, tz) && canPlaceVillageEdgeTree(tx, tz)) {
          const sideKind = isSnowTheme ? "snow-pine" : isAutumnBiome ? "autumn" : "blossom";
          addTree(b, parent, tx, tz, 1.05, sideKind, true);
        }
        if (isAutumnBiome) {
          const bAng = v.gateAngle + Math.PI + side * 0.42;
          const bx = v.x + Math.cos(bAng) * (v.radius + 1.35);
          const bz = v.z + Math.sin(bAng) * (v.radius + 1.35);
          const by = getTerrainBaseHeight(bx, bz);
          if (by >= 0.08) {
            b.addDodeca(matFoliageBase, [bx, by + 0.28, bz], [1.05, 0.72, 0.96], undefined, { color: 0xe87b22, receiveShadow: true });
            b.addDodeca(matFoliageBase, [bx + 0.32, by + 0.22, bz + 0.16], [0.68, 0.58, 0.68], undefined, { color: 0xf5ba32, receiveShadow: true });
            addContactShadow(b, bx, bz, 0.85, 0.78);
            addGrassClearZone(bx, bz, 0.95);
          }
        }
      }
      if (isAutumnBiome) {
        // 가을 단풍 마을 마당 가장자리 낙엽 산포 (기존 matFoliageBase 배칭 공유, 추가 draw call 0)
        const leafPalette = [0xd94832, 0xe87b22, 0xf5ba32] as const;
        const leafSeed = Math.abs(Math.sin(v.x * 12.9898 + v.z * 78.233)) * 6.283185;
        for (let li = 0; li < 20; li += 1) {
          const ang = (li / 20) * Math.PI * 2 + leafSeed + Math.sin(li * 3.7) * 0.14;
          let dGate = Math.abs(Math.atan2(Math.sin(ang - v.gateAngle), Math.cos(ang - v.gateAngle)));
          if (dGate < 0.34) continue;
          const rDist = v.radius - 0.85 + ((li * 0.37) % 1) * 2.15;
          const lx = v.x + Math.cos(ang) * rDist;
          const lz = v.z + Math.sin(ang) * rDist;
          const ly = getTerrainBaseHeight(lx, lz);
          if (ly < 0.08) continue;
          const lw = 0.24 + (li % 3) * 0.07;
          const ld = 0.18 + ((li + 1) % 3) * 0.06;
          const rotY = ang + (li % 5) * 0.62;
          b.addBox(matFoliageBase, [lx, ly + 0.022, lz], [lw, 0.024, ld], [0, rotY, 0], {
            color: leafPalette[li % leafPalette.length]!,
            receiveShadow: true,
          });
        }
      }
    }
  }

  /** 기존 Objective 초원 공방 캠프 및 사령관 정원 파빌리온 구축 */
  function buildZoneStructures(b: InstancedBucketBuilder, parent: Group, zone: WorldZoneSpec): void {
    if (zone.kind === "garden") {
      const gy = getTerrainBaseHeight(zone.x, zone.z);
      b.withFrame(zone.x, gy, zone.z, 0, 1, () => {
        b.addCylinder(matStoneDark, [0, 0.09, 0], [5.1, 0.18, 5.1], undefined, { tapered: true, receiveShadow: true });
        b.addCylinder(matStone, [0, 0.26, 0], [4.45, 0.24, 4.45], undefined, { tapered: true, receiveShadow: true });
        for (let k = 0; k < 6; k += 1) {
          const a = (k / 6) * Math.PI * 2 + 0.26;
          b.addCylinder(matPlaster, [Math.cos(a) * 1.72, 1.28, Math.sin(a) * 1.72], [0.30, 1.85, 0.30], undefined, { castShadow: true, color: houseTint.plaster });
        }
        b.addCylinder(matWood, [0, 2.24, 0], [4.04, 0.22, 4.04]);
        b.addCone(matRoofBase, [0, 2.75, 0], [5.02, 0.92, 5.02], undefined, { color: 0x386799, castShadow: true });
        b.addCone(matRoofBase, [0, 3.30, 0], [2.68, 0.84, 2.68], undefined, { color: TONE_ROOF_HEX.cerulean, castShadow: true });
        b.addSphere(matBrass, [0, 3.74, 0], [0.26, 0.26, 0.26]);
      });
      addContactShadow(b, zone.x, zone.z, 3.05, 3.05);
      addGrassClearZone(zone.x, zone.z, 3.25);
      addCameraOccluder(zone.x, zone.z, 2.2, 3.8);
      addWoodenBench(b, zone.x - 3.1, zone.z + 0.6, 0.65);
      addTree(b, parent, zone.x + 3.6, zone.z + 1.2, 1.12, "blossom");
      addTree(b, parent, zone.x - 3.6, zone.z + 2.0, 1.02, "blossom");
      addHangingStreetlamp(b, zone.x - 3.6, zone.z - 1.6, 0.4);
      return;
    }

    // outpost는 `syncOutposts` 증분 레이어가 독립 생성·애니메이션·해제한다.
  }

  function buildOccluderProxy(list: readonly CameraOccluder[], name: string): InstancedMesh | null {
    const filtered = list.filter((occ) => occ.kind !== "foliage");
    if (filtered.length === 0) return null;
    const proxyInst = new InstancedMesh(districtHitGeo, matInvisibleHit, filtered.length);
    proxyInst.name = name;
    proxyInst.userData["kind"] = "camera-occluder";
    const occDummy = new Object3D();
    for (let i = 0; i < filtered.length; i += 1) {
      const occ = filtered[i]!;
      const minY = occ.minY ?? 0;
      const gy = Math.max(0, getTerrainBaseHeight(occ.x, occ.z));
      const spanY = Math.max(0.25, occ.height - minY);
      occDummy.position.set(occ.x, gy + minY, occ.z);
      occDummy.rotation.set(0, 0, 0);
      occDummy.scale.set(occ.radius, spanY, occ.radius);
      occDummy.updateMatrix();
      proxyInst.setMatrixAt(i, occDummy.matrix);
    }
    proxyInst.instanceMatrix.needsUpdate = true;
    proxyInst.computeBoundingBox();
    proxyInst.computeBoundingSphere();
    return proxyInst;
  }

  function computeOutpostSig(zone: WorldZoneSpec, ownerVillage: WorldVillageSpec | undefined): string {
    const ownerPos = ownerVillage ? `${ownerVillage.x}:${ownerVillage.z}` : "plaza";
    return `${zone.id}:${zone.x}:${zone.z}:${zone.roofTone}:${zone.fullWorkshop !== false ? 1 : 0}:${ownerPos}`;
  }

  function buildOutpostEntry(
    zone: WorldZoneSpec,
    villages: readonly WorldVillageSpec[],
    animateEntrance: boolean,
  ): OutpostEntry {
    const ownerVillage = zone.commodoreId ? villages.find((v) => v.commodoreId === zone.commodoreId) : undefined;
    const sig = computeOutpostSig(zone, ownerVillage);
    const toneHex = TONE_ROOF_HEX[zone.roofTone];
    const anchorX = zone.x;
    const anchorZ = zone.z;
    const anchorY = getTerrainBaseHeight(anchorX, anchorZ);

    const group = new Group();
    group.name = `outpost-entry:${zone.id}`;
    group.position.set(anchorX, anchorY, anchorZ);

    const innerGroup = new Group();
    innerGroup.position.set(-anchorX, -anchorY, -anchorZ);
    group.add(innerGroup);

    const b = createInstancedBucketBuilder();
    const localColliders: CircleCollider[] = [];
    const localClearZones: CircleCollider[] = [];
    const localBanners: AnimatedBanner[] = [];
    const localOccluders: CameraOccluder[] = [];

    const addLocalClear = (x: number, z: number, r: number): void => {
      localClearZones.push({ x, z, r });
    };
    const addLocalOccluder = (
      x: number,
      z: number,
      radius: number,
      height: number,
      minY?: number,
      kind?: CameraOccluder["kind"],
    ): void => {
      localOccluders.push({
        x,
        z,
        radius,
        height,
        ...(minY !== undefined ? { minY } : {}),
        ...(kind !== undefined ? { kind } : {}),
      });
    };

    // 1. 하프팀버 공방 오두막
    const cx = zone.x - 2.15;
    const cz = zone.z - 2.35;
    const cgy = getTerrainBaseHeight(cx, cz);
    const faceYaw = Math.atan2(-cx, -cz) * 0.25 + 0.22;
    b.withFrame(cx, cgy, cz, faceYaw, 1, () => {
      b.addBox(matStone, [0, 0.12, 0], [2.95, 0.24, 2.45], undefined, { receiveShadow: true, color: houseTint.footing });
      b.addBox(matPlaster, [0, 1.10, 0], [2.68, 1.75, 2.18], undefined, { castShadow: true, receiveShadow: true, color: houseTint.plaster });
      for (const px of [-1.33, 1.33]) {
        for (const pz of [-1.08, 1.08]) {
          b.addBox(matTimber, [px, 1.10, pz], [1.76, 0.17, 0.17], [0, 0, Math.PI / 2]);
        }
      }
      // 가로보 양 끝이 경사진 기와를 뚫지 않도록 보 윗면을 박공 시작점 아래에 둔다.
      b.addBox(matTimber, [0, 1.90, 0], [2.81, 0.15, 2.38]);
      b.addBox(matWood, [-0.48, 0.94, 1.10], [1.42, 0.81, 0.15], [0, 0, Math.PI / 2]);
      b.addSphere(matBrass, [-0.21, 0.88, 1.19], [0.11, 0.11, 0.11]);
      b.addBox(matStoneDark, [-0.48, 0.08, 1.32], [1.04, 0.16, 0.49]);
      addFramedWindow(b, 0.56, 1.16, 1.10);
      addHouseRoof(b, matPlaster, { y: 1.98, width: 2.68, depth: 2.18, rise: 1.31, eave: 0.36, color: toneHex });
      b.addBox(matStoneDark, [0.85, 2.64, -0.45], [0.40, 1.46, 0.40], undefined, { castShadow: true });
    });
    addContactShadow(b, cx, cz, 2.05, 1.85);
    addLocalClear(cx, cz, 2.25);
    addLocalOccluder(cx, cz, 1.85, 3.4, 0, "building");
    localColliders.push({ x: cx, z: cz, r: 1.78 });

    // 2. 캠프 상징 컬러 깃발
    const fx = zone.x + 2.35;
    const fz = zone.z - 2.45;
    const fgy = getTerrainBaseHeight(fx, fz);
    b.addCylinder(matWood, [fx, fgy + 1.42, fz], [0.13, 2.85, 0.13], undefined, { tapered: true });
    b.addOctahedron(matBrass, [fx, fgy + 2.88, fz], [0.207, 0.273, 0.207]);
    localBanners.push({
      x: fx,
      y: fgy + 2.52,
      z: fz,
      baseRotY: 0.15,
      phase: fx * 0.27 + fz * 0.19,
      colorHex: toneHex,
      width: 0.92,
      height: 0.46,
      outpostId: zone.id,
    });

    // 3. 4족 오크 작전 브리핑 테이블
    const tx = zone.x + 0.55;
    const tz = zone.z - 0.45;
    const tgy = getTerrainBaseHeight(tx, tz);
    b.withFrame(tx, tgy, tz, 0, 1, () => {
      b.addCylinder(matWood, [0, 0.64, 0], [1.92, 0.10, 1.92], undefined, { receiveShadow: true });
      for (let l = 0; l < 4; l += 1) {
        const la = (l / 4) * Math.PI * 2 + Math.PI * 0.25;
        b.addCylinder(matTimber, [Math.cos(la) * 0.62, 0.31, Math.sin(la) * 0.62], [0.12, 0.62, 0.12]);
      }
      b.withFrame(0, 0.7, 0, 0.18, 1, () => {
        b.addBox(matParchment, [0, 0, 0], [1.02, 0.03, 0.76]);
        for (const end of [-1, 1]) {
          b.addCylinder(matParchment, [end * 0.506, 0.03, 0], [0.082, 0.768, 0.082], [Math.PI / 2, 0, 0]);
        }
      });
      b.addCone(matAccentBase, [-0.18, 0.78, 0.08], [0.11, 0.14, 0.11], undefined, { color: toneHex });
      b.addCylinder(matBrass, [0.22, 0.76, -0.12], [0.09, 0.11, 0.09]);
      b.addCylinder(matLanternGlass, [-0.52, 0.78, -0.35], [0.16, 0.18, 0.16]);
    });
    localColliders.push({ x: tx, z: tz, r: 0.92 });
    addLocalClear(tx, tz, 1.15);

    // 4. 공방 전문 설비
    if (zone.fullWorkshop !== false) {
      const ax = zone.x - 3.25;
      const az = zone.z + 0.95;
      const agy = getTerrainBaseHeight(ax, az);
      b.withFrame(ax, agy, az, 0.38, 1, () => {
        b.addCylinder(matWood, [0, 0.26, 0], [0.96, 0.52, 0.96], undefined, { tapered: true });
        b.addBox(matIron, [0, 0.58, 0], [0.48, 0.12, 0.30]);
        b.addBox(matIron, [0, 0.70, 0], [0.263, 0.14, 0.22]);
        for (const side of [-1, 1]) {
          b.addBox(matIron, [side * 0.148, 0.765, 0], [0.13, 0.094, 0.224], [0, 0, side * 0.697]);
        }
        b.addBox(matIron, [0, 0.82, 0], [0.56, 0.14, 0.26]);
        b.addCone(matIron, [0.42, 0.82, 0], [0.22, 0.34, 0.22], [0, 0, -Math.PI * 0.5]);
      });
      localColliders.push({ x: ax, z: az, r: 0.65 });
      addLocalClear(ax, az, 0.95);

      const rx = zone.x + 3.15;
      const rz = zone.z + 0.45;
      const rgy = getTerrainBaseHeight(rx, rz);
      b.withFrame(rx, rgy, rz, -0.62, 1, () => {
        b.addBox(matWood, [0, 0.62, 0], [1.12, 0.08, 0.68]);
        for (const lx of [-0.46, 0.46]) {
          for (const lz of [-0.24, 0.24]) {
            b.addBox(matTimber, [lx, 0.31, lz], [0.07, 0.62, 0.07]);
          }
        }
        b.addBox(matStone, [0, 0.92, -0.06], [0.66, 0.54, 0.46]);
        b.addBox(matScreen, [0, 0.93, 0.16], [0.52, 0.38, 0.05]);
        b.addBox(matIron, [0, 0.68, 0.22], [0.48, 0.04, 0.18]);
        for (let row = 0; row < 3; row += 1) {
          b.addBox(matStone, [0, 0.704, 0.198 + row * 0.043], [0.394 - row * 0.019, 0.011, 0.027]);
        }
        b.addBox(matIron, [0, 0.932, 0.16], [0.557, 0.414, 0.035]);
      });
      localColliders.push({ x: rx, z: rz, r: 0.72 });
      addLocalClear(rx, rz, 1.05);
    } else {
      const ox = zone.x + 2.75;
      const oz = zone.z + 0.95;
      const ogy = getTerrainBaseHeight(ox, oz);
      b.withFrame(ox, ogy, oz, 0.45, 1, () => {
        for (let k = 0; k < 3; k += 1) {
          const ka = (k / 3) * Math.PI * 2;
          b.addCylinder(matTimber, [Math.cos(ka) * 0.22, 0.48, Math.sin(ka) * 0.22], [0.06, 1.05, 0.06], [-Math.sin(ka) * 0.26, 0, Math.cos(ka) * 0.26]);
        }
        // 삼각대 머리, 경통과 대물렌즈를 하나의 광축으로 연결한다.
        b.addCylinder(matIron, [0, 0.967, 0], [0.261, 0.16, 0.261]);
        const tilt = 1.05;
        b.addCylinder(matBrass, [0, 1.12, 0.05], [0.244, 1.08, 0.244], [tilt + Math.PI, 0, 0], { tapered: true });
        b.addCylinder(matIron, [0, 1.36, 0.468], [0.28, 0.131, 0.28], [tilt, 0, 0]);
        b.addCylinder(matScreen, [0, 1.397, 0.532], [0.235, 0.028, 0.235], [tilt, 0, 0]);
        b.addBox(matWood, [-0.78, 0.21, 0.22], [0.58, 0.42, 0.48]);
        b.addBox(matAccentBase, [-0.78, 0.46, 0.22], [0.32, 0.08, 0.24], undefined, { color: toneHex });
      });
      localColliders.push({ x: ox, z: oz, r: 0.72 });
      addLocalClear(ox, oz, 1.05);
    }

    // 5. 울타리 · 가로등 · 덤불·바위 군락 (로컬 버킷·로컬 클리어존에만 기록)
    {
      const fAx = zone.x - 4.2;
      const fAz = zone.z - 4.1;
      const fBx = zone.x + 1.4;
      const fBz = zone.z - 4.4;
      addFenceRun(b, fAx, fAz, fBx, fBz, 4, addLocalClear);
    }

    {
      const lx = zone.x + 1.95;
      const lz = zone.z - 2.1;
      const armYaw = -0.5;
      const lgy = getTerrainBaseHeight(lx, lz);
      if (lgy >= 0.05) {
        if (assetRegistry.hasCustomModel("streetlamp")) {
          const lampGroup = new Group();
          lampGroup.position.set(lx, lgy, lz);
          lampGroup.rotation.y = armYaw;
          assetRegistry.mountSlot({
            slot: "streetlamp",
            container: lampGroup,
            targetHeight: INSTANCED_SLOT_TARGET_HEIGHTS["streetlamp"],
            castShadow: false,
            receiveShadow: true,
            mountFallback: () => {},
          });
          innerGroup.add(lampGroup);
          const clearEntry: CustomizerClearableObject = {
            obj: lampGroup,
            x: lx,
            z: lz,
            mode: "tallProp",
            ownerId: zone.id,
          };
          customizerClearableObjects.push(clearEntry);
          if (customizerGlbClearActive) {
            applyCustomizerClearanceForObject(clearEntry);
          }
        } else {
          b.withFrame(lx, lgy, lz, armYaw, 1, () => {
            b.addCylinder(matIron, [0, 0.12, 0], [0.38, 0.24, 0.38], undefined, { tapered: true });
            b.addCylinder(matIron, [0, 1.24, 0], [0.15, 2.25, 0.15], undefined, { tapered: true });
            b.addBox(matIron, [0, 2.34, 0.24], [0.06, 0.06, 0.58], [-0.14, 0, 0]);
            b.addBox(matIron, [0, 2.15, 0.14], [0.045, 0.36, 0.045], [0.65, 0, 0]);
            b.addCone(matIron, [0, 2.24, 0.48], [0.38, 0.16, 0.38]);
            b.addCylinder(matLanternGlass, [0, 2.08, 0.48], [0.24, 0.24, 0.24]);
            b.addCylinder(matIron, [0, 1.94, 0.48], [0.18, 0.06, 0.18], undefined, { tapered: true });
          });
        }
        addContactShadow(b, lx, lz, 0.48, 0.48);
        addLocalClear(lx, lz, 0.68);
        addLocalOccluder(lx, lz, 0.30, 2.65, 0, "prop");
      }
    }

    {
      const bx = zone.x - 3.6;
      const bz = zone.z + 2.8;
      const bScale = 0.95;
      const bgy = getTerrainBaseHeight(bx, bz);
      if (bgy >= 0.05) {
        addBushFrame(b, bx, bgy, bz, bScale);
        addContactShadow(b, bx, bz, 0.88 * bScale, 0.78 * bScale);
        addLocalClear(bx, bz, 0.96 * bScale);
      }
    }

    const builtGroup = b.build(`outpost-structures:${zone.id}`);
    innerGroup.add(builtGroup);

    // 6. 마을 ↔ 캠프 연결 소형 흙길 리본 (지표면 밀착, 캠프 등퇴장 스케일과 분리)
    const roadSeg: RoadSegment = ownerVillage
      ? {
          ax: ownerVillage.x,
          az: ownerVillage.z,
          bx: zone.x,
          bz: zone.z,
          width: 1.15,
          curveAmp: 0.35,
          curvePhase: 0.5,
        }
      : {
          ax: 0,
          az: -1.2,
          bx: zone.x * 0.92,
          bz: zone.z * 0.92,
          width: 1.25,
          curveAmp: 0.55,
          curvePhase: -0.4,
        };
    const roadGroup = buildRoadRibbonMesh([roadSeg], villages);
    if (roadGroup) {
      roadGroup.name = `outpost-road:${zone.id}`;
      dynamicOutpostGroup.add(roadGroup);
    }

    const occluderProxy = buildOccluderProxy(localOccluders, `outpost-occluder:${zone.id}`);
    if (occluderProxy) {
      dynamicOutpostGroup.add(occluderProxy);
    }

    const useAnim = animateEntrance && !(options?.isReducedMotion?.() ?? false);
    const entry: OutpostEntry = {
      id: zone.id,
      sig,
      zone,
      anchorX,
      anchorY,
      anchorZ,
      group,
      roadGroup,
      colliders: localColliders,
      clearZones: localClearZones,
      banners: localBanners,
      occluders: localOccluders,
      occluderProxy,
      state: useAnim ? "entering" : "steady",
      animT: useAnim ? 0 : 1,
      currentScaleXZ: useAnim ? 0.76 : 1,
      currentScaleY: useAnim ? 0.08 : 1,
      currentOffsetY: useAnim ? -0.18 : 0,
    };
    if (useAnim) {
      group.scale.set(0.76, 0.08, 0.76);
      group.position.set(anchorX, anchorY - 0.18, anchorZ);
    }
    dynamicOutpostGroup.add(group);
    options?.onAssetMounted?.(group);
    return entry;
  }

  function disposeOutpostEntry(entry: OutpostEntry): void {
    for (let i = customizerClearableObjects.length - 1; i >= 0; i -= 1) {
      const item = customizerClearableObjects[i]!;
      if (item.ownerId === entry.id) {
        customizerHiddenObjects.delete(item.obj);
        customizerClearableObjects.splice(i, 1);
      }
    }
    dynamicOutpostGroup.remove(entry.group);
    disposeObjectTree(entry.group);
    if (entry.roadGroup) {
      dynamicOutpostGroup.remove(entry.roadGroup);
      disposeObjectTree(entry.roadGroup);
    }
    if (entry.occluderProxy) {
      dynamicOutpostGroup.remove(entry.occluderProxy);
      entry.occluderProxy.dispose();
    }
  }

  function computeVillageTrophySig(v: WorldVillageSpec): string {
    const theme = resolveEffectiveVillageTheme(v);
    const trophyCount = Math.min(5, Math.max(0, v.completedObjectiveCount));
    const prCount = Math.max(0, v.deliverablePrCount ?? 0);
    const evidenceCount = Math.max(0, v.deliverableEvidenceCount ?? 0);
    const hasTrophyHallContent =
      v.completedObjectiveCount > 0
      || (v.openFollowupCount ?? 0) > 0
      || prCount > 0
      || evidenceCount > 0;
    const dSig = v.districts.map((d) => `${d.x}:${d.z}:${d.radius}`).join(",");
    return `${v.id}:${v.x}:${v.z}:${v.radius}:${v.gateAngle}:${v.tone}:${theme}:${v.overallTier}:${trophyCount}:${prCount}:${evidenceCount}:${hasTrophyHallContent ? 1 : 0}[${dSig}]`;
  }

  function buildVillageTrophyEntry(v: WorldVillageSpec, animateEntrance: boolean): VillageTrophyEntry | null {
    const trophyCount = Math.min(5, Math.max(0, v.completedObjectiveCount));
    const hasTrophyHallContent =
      v.completedObjectiveCount > 0
      || (v.openFollowupCount ?? 0) > 0
      || (v.deliverablePrCount ?? 0) > 0
      || (v.deliverableEvidenceCount ?? 0) > 0;
    const hasArch = v.overallTier >= 3 || trophyCount >= 1;
    const hasStatue = (v.overallTier >= 5 || trophyCount >= 2 || hasTrophyHallContent) && assetRegistry.hasCustomModel("trophy-statue");
    if (trophyCount === 0 && !hasArch && !hasStatue) return null;

    const gy = getTerrainBaseHeight(v.x, v.z);
    if (gy < 0.05) return null;

    const sig = computeVillageTrophySig(v);
    const theme = resolveEffectiveVillageTheme(v);
    const toneHex = TONE_ROOF_HEX[v.tone];
    const gateCos = Math.cos(v.gateAngle);
    const gateSin = Math.sin(v.gateAngle);
    const gateFaceYaw = Math.atan2(gateCos, gateSin);
    const gateDist = villageGateRadius(v);
    const perpX = -gateSin;
    const perpZ = gateCos;
    const gateHalfW = 1.95;

    const anchorX = v.x + gateCos * gateDist;
    const anchorZ = v.z + gateSin * gateDist;
    const anchorY = getTerrainBaseHeight(anchorX, anchorZ);

    const group = new Group();
    group.name = `village-trophy:${v.id}`;
    group.position.set(anchorX, anchorY, anchorZ);
    const innerGroup = new Group();
    innerGroup.position.set(-anchorX, -anchorY, -anchorZ);
    group.add(innerGroup);

    const b = createInstancedBucketBuilder();
    const localColliders: CircleCollider[] = [];
    const localClearZones: CircleCollider[] = [];
    const localOccluders: CameraOccluder[] = [];
    const localLampAnchors: Vector3[] = [];
    const ownedMaterials: MeshStandardMaterial[] = [];

    // 3c. 황금 업적 기념비 (completedObjectiveCount > 0, 최대 5기): 마을 진입로 좌우 정렬
    for (let ti = 0; ti < trophyCount; ti += 1) {
      const side = ti % 2 === 0 ? 1 : -1;
      const rank = Math.floor(ti / 2);
      const forwardDist = gateDist + 1.45 + rank * 1.15;
      const lateralDist = gateHalfW + 1.25;
      const tx = v.x + gateCos * forwardDist + perpX * lateralDist * side;
      const tz = v.z + gateSin * forwardDist + perpZ * lateralDist * side;
      const ty = getTerrainBaseHeight(tx, tz);
      if (ty < 0.05) continue;

      const monumentScale = 0.88 + Math.min(0.24, ti * 0.05);
      b.withFrame(tx, ty, tz, gateFaceYaw, monumentScale, () => {
        b.addBox(matStoneDark, [0, 0.10, 0], [0.68, 0.20, 0.68], undefined, { receiveShadow: true });
        b.addBox(matMarble, [0, 0.28, 0], [0.52, 0.18, 0.52], undefined, { receiveShadow: true });
        // 기단의 굽과 기둥머리를 같은 황동으로 잇고 유리 받침 안에 원석을 끼운다.
        b.addCylinder(matBrass, [0, 0.432, 0], [0.469, 0.145, 0.469], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matBrass, [0, 0.882, 0], [0.293, 0.822, 0.293], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matBrass, [0, 1.286, 0], [0.379, 0.128, 0.379], [Math.PI, 0, 0], { tapered: true, castShadow: true });
        b.addCylinder(matLanternGlass, [0, 1.406, 0], [0.36, 0.119, 0.36], undefined, { tapered: true });
        b.addOctahedron(matAccentBase, [0, 1.64, 0], [0.28, 0.42, 0.28], undefined, { color: toneHex });
      });
      addContactShadow(b, tx, tz, 0.46 * monumentScale, 0.46 * monumentScale);
      localClearZones.push({ x: tx, z: tz, r: 0.72 * monumentScale });
    }

    // 3d. 업적 해금 3D 마을 랜드마크 (프로시저럴 lantern-arch / trophy-statue.glb)
    let lanternArchHandle: ProceduralLanternArchHandle | null = null;
    if (hasArch) {
      const sideLat = Math.min(4.0, Math.max(2.9, v.radius * 0.38));
      const archCandidates: readonly [number, number, number][] = [
        [v.x + perpX * sideLat + gateCos * (gateDist * 0.52), v.z + perpZ * sideLat + gateSin * (gateDist * 0.52), gateFaceYaw - 0.36],
        [v.x - perpX * sideLat + gateCos * (gateDist * 0.52), v.z - perpZ * sideLat + gateSin * (gateDist * 0.52), gateFaceYaw + 0.36],
        [v.x + perpX * (gateHalfW + 2.25) + gateCos * (gateDist + 1.45), v.z + perpZ * (gateHalfW + 2.25) + gateSin * (gateDist + 1.45), gateFaceYaw - 0.28],
        [v.x - perpX * (gateHalfW + 2.25) + gateCos * (gateDist + 1.45), v.z - perpZ * (gateHalfW + 2.25) + gateSin * (gateDist + 1.45), gateFaceYaw + 0.28],
      ];
      for (const [ax, az, aYaw] of archCandidates) {
        const ay = getTerrainBaseHeight(ax, az);
        if (ay < 0.05 || isInBrookChannel(ax, az, 1.4)) continue;
        const hitsDistrict = v.districts.some((d) => Math.hypot(ax - d.x, az - d.z) < d.radius * 0.76 + 1.15);
        if (hitsDistrict) continue;
        const builtArch = createProceduralLanternArch({ theme, phaseSeed: ax * 0.27 + az * 0.19 });
        builtArch.root.position.set(ax, ay, az);
        builtArch.root.rotation.y = aYaw;
        builtArch.update(0, meadowNightUniform.value, snowStrength, rainStrength, currentWeather);
        innerGroup.add(builtArch.root);
        lanternArchHandle = builtArch;
        addContactShadow(b, ax, az, 1.55, 0.72, aYaw);
        localClearZones.push({ x: ax, z: az, r: 1.85 });
        localLampAnchors.push(new Vector3(ax, ay + 2.35, az));
        break;
      }
    }

    let statuePos: { readonly x: number; readonly y: number; readonly z: number } | null = null;
    let statueOrnament: TrophyMonumentOrnamentHandle | null = null;
    if (hasStatue) {
      const statueCandidates = computeVillageTrophyStatueCandidates(v);
      let chosenStatue: readonly [number, number, number] | null = null;
      for (const [sx, sz] of statueCandidates) {
        const sy = getTerrainBaseHeight(sx, sz);
        if (sy < 0.05 || isInBrookChannel(sx, sz, 1.0)) continue;
        if (!isVillageTrophyStatueSpotClear(v, sx, sz)) continue;
        chosenStatue = [sx, sy, sz];
        break;
      }
      if (!chosenStatue) {
        for (const [sx, sz] of statueCandidates) {
          const sy = getTerrainBaseHeight(sx, sz);
          if (sy < 0.05 || isInBrookChannel(sx, sz, 0.8)) continue;
          const hitsDistrict = v.districts.some((d) => Math.hypot(sx - d.x, sz - d.z) < d.radius * 0.85 + 1.05);
          if (hitsDistrict) continue;
          chosenStatue = [sx, sy, sz];
          break;
        }
      }
      if (chosenStatue) {
        const [sx, sy, sz] = chosenStatue;
        // 정면 명판이 마을 진입 통로를 자연스럽게 바라보도록 좌·우측 배치에 맞춰 진입로 쪽으로 미세 정렬(~8°)
        const latProj = (sx - v.x) * perpX + (sz - v.z) * perpZ;
        const inwardSign = latProj < -0.25 ? 1 : latProj > 0.25 ? -1 : 0;
        const faceCos = Math.cos(0.14);
        const faceSin = Math.sin(0.14) * inwardSign;
        const statueYaw = Math.atan2(
          gateCos * faceCos + perpX * faceSin,
          gateSin * faceCos + perpZ * faceSin,
        );
        const statueGroup = new Group();
        statueGroup.position.set(sx, sy, sz);
        statueGroup.rotation.y = statueYaw;
        assetRegistry.mountSlot({
          slot: "trophy-statue",
          container: statueGroup,
          targetHeight: INSTANCED_SLOT_TARGET_HEIGHTS["trophy-statue"],
          castShadow: true,
          receiveShadow: true,
          mountFallback: () => {},
        });
        const ornament = createTrophyMonumentOrnament({
          completedCount: v.completedObjectiveCount,
          prCount: v.deliverablePrCount ?? 0,
          evidenceCount: v.deliverableEvidenceCount ?? 0,
          overallTier: v.overallTier,
          toneHex,
        });
        ornament.update(0, meadowNightUniform.value, snowStrength);
        statueGroup.add(ornament.root);
        statueOrnament = ornament;
        innerGroup.add(statueGroup);
        addContactShadow(b, sx, sz, 0.96, 0.96);
        localClearZones.push({ x: sx, z: sz, r: 1.35 });
        localColliders.push({ x: sx, z: sz, r: 0.72 });
        localOccluders.push({ x: sx, z: sz, radius: 0.72, height: 2.45, minY: 0, kind: "prop" });
        statuePos = { x: sx, y: sy, z: sz };
      }
    }

    const builtMonuments = b.build(`village-trophies:${v.id}`);
    innerGroup.add(builtMonuments);

    const occluderProxy = buildOccluderProxy(localOccluders, `trophy-occluder:${v.id}`);
    if (occluderProxy) {
      dynamicTrophyGroup.add(occluderProxy);
    }

    const useAnim = animateEntrance && !(options?.isReducedMotion?.() ?? false);
    if (useAnim) {
      group.scale.set(0.86, 0.16, 0.86);
      group.position.set(anchorX, anchorY - 0.10, anchorZ);
    }
    dynamicTrophyGroup.add(group);
    options?.onAssetMounted?.(group);

    return {
      villageId: v.id,
      sig,
      group,
      anchorX,
      anchorY,
      anchorZ,
      colliders: localColliders,
      clearZones: localClearZones,
      occluders: localOccluders,
      occluderProxy,
      streetlampAnchors: localLampAnchors,
      ownedMaterials,
      lanternArch: lanternArchHandle,
      statueOrnament,
      statuePos,
      state: useAnim ? "entering" : "steady",
      animT: useAnim ? 0 : 1,
    };
  }

  function disposeVillageTrophyEntry(entry: VillageTrophyEntry): void {
    entry.lanternArch?.dispose();
    entry.statueOrnament?.dispose();
    dynamicTrophyGroup.remove(entry.group);
    disposeObjectTree(entry.group);
    if (entry.occluderProxy) {
      dynamicTrophyGroup.remove(entry.occluderProxy);
      entry.occluderProxy.dispose();
    }
    for (const mat of entry.ownedMaterials) {
      mat.dispose();
    }
    entry.ownedMaterials.length = 0;
  }

  function collectDynamicClearZones(): CircleCollider[] {
    const list: CircleCollider[] = [];
    for (const entry of outpostEntries.values()) {
      for (let i = 0; i < entry.clearZones.length; i += 1) list.push(entry.clearZones[i]!);
      for (let i = 0; i < entry.colliders.length; i += 1) {
        const c = entry.colliders[i]!;
        list.push({ x: c.x, z: c.z, r: c.r + 0.24 });
      }
    }
    for (const entry of villageTrophyEntries.values()) {
      for (let i = 0; i < entry.clearZones.length; i += 1) list.push(entry.clearZones[i]!);
      for (let i = 0; i < entry.colliders.length; i += 1) {
        const c = entry.colliders[i]!;
        list.push({ x: c.x, z: c.z, r: c.r + 0.24 });
      }
    }
    return list;
  }

  function applyChunkVegetationMask(
    chunks: readonly InstancedMesh[],
    chunkFullCounts: Int32Array,
    chunkPosXZ: readonly Float32Array[],
    chunkBaseMatrices: readonly Float32Array[],
    maskedChunks: Set<number>,
    gridDim: number,
    clearZones: readonly CircleCollider[],
    extraPad: number,
  ): void {
    const chunkSpan = (WORLD_PLAY_RADIUS * 2) / gridDim;
    const nextMasked = new Set<number>();
    const affectedChunks = new Set<number>(maskedChunks);

    for (let zi = 0; zi < clearZones.length; zi += 1) {
      const z = clearZones[zi]!;
      const r = z.r + extraPad;
      const minCx = Math.max(0, Math.floor((z.x - r + WORLD_PLAY_RADIUS) / chunkSpan));
      const maxCx = Math.min(gridDim - 1, Math.floor((z.x + r + WORLD_PLAY_RADIUS) / chunkSpan));
      const minCz = Math.max(0, Math.floor((z.z - r + WORLD_PLAY_RADIUS) / chunkSpan));
      const maxCz = Math.min(gridDim - 1, Math.floor((z.z + r + WORLD_PLAY_RADIUS) / chunkSpan));
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        for (let cx = minCx; cx <= maxCx; cx += 1) {
          const ci = cz * gridDim + cx;
          nextMasked.add(ci);
          affectedChunks.add(ci);
        }
      }
    }

    for (const ci of affectedChunks) {
      const cnt = chunkFullCounts[ci]!;
      if (cnt <= 0) continue;
      const chunk = chunks[ci]!;
      const baseArr = chunkBaseMatrices[ci]!;
      const posArr = chunkPosXZ[ci]!;
      const dstArr = chunk.instanceMatrix.array as Float32Array;
      const len = cnt * 16;
      if (baseArr.length < len) continue;
      dstArr.set(baseArr.subarray(0, len), 0);

      if (nextMasked.has(ci) && clearZones.length > 0) {
        const cMinX = -WORLD_PLAY_RADIUS + (ci % gridDim) * chunkSpan;
        const cMaxX = cMinX + chunkSpan;
        const cMinZ = -WORLD_PLAY_RADIUS + Math.floor(ci / gridDim) * chunkSpan;
        const cMaxZ = cMinZ + chunkSpan;
        const localZones: CircleCollider[] = [];
        for (let zi = 0; zi < clearZones.length; zi += 1) {
          const z = clearZones[zi]!;
          const r = z.r + extraPad;
          if (z.x + r >= cMinX && z.x - r <= cMaxX && z.z + r >= cMinZ && z.z - r <= cMaxZ) {
            localZones.push(z);
          }
        }
        if (localZones.length > 0) {
          for (let i = 0; i < cnt; i += 1) {
            const px = posArr[i * 2]!;
            const pz = posArr[i * 2 + 1]!;
            let blocked = false;
            for (let zi = 0; zi < localZones.length; zi += 1) {
              const z = localZones[zi]!;
              const dx = px - z.x;
              const dz = pz - z.z;
              const rr = z.r + extraPad;
              if (dx * dx + dz * dz < rr * rr) {
                blocked = true;
                break;
              }
            }
            if (blocked) {
              const off = i * 16;
              dstArr[off] = 0; dstArr[off + 1] = 0; dstArr[off + 2] = 0;
              dstArr[off + 4] = 0; dstArr[off + 5] = 0; dstArr[off + 6] = 0;
              dstArr[off + 8] = 0; dstArr[off + 9] = 0; dstArr[off + 10] = 0;
            }
          }
        }
      }
      chunk.instanceMatrix.needsUpdate = true;
    }

    maskedChunks.clear();
    for (const ci of nextMasked) maskedChunks.add(ci);
  }

  function applyDynamicVegetationMasks(): void {
    const clearZones = collectDynamicClearZones();
    applyChunkVegetationMask(
      grassChunks,
      grassChunkFullCounts,
      grassChunkPosXZ,
      grassChunkBaseMatrices,
      grassMaskedChunks,
      GRASS_CHUNK_GRID,
      clearZones,
      0.16,
    );
    applyChunkVegetationMask(
      flowerChunks,
      flowerChunkFullCounts,
      flowerChunkPosXZ,
      flowerChunkBaseMatrices,
      flowerMaskedChunks,
      FLOWER_CHUNK_GRID,
      clearZones,
      0.20,
    );
  }

  function isPointInCustomizerClearance(
    px: number,
    pz: number,
    subjX: number,
    subjZ: number,
    camX: number,
    camZ: number,
    mode: CustomizerClearMode = "foliage",
  ): boolean {
    const subjR = mode === "tallProp" ? 3.25 : mode === "lowProp" ? 1.80 : 1.65;
    const corrR = mode === "tallProp" ? 2.35 : mode === "lowProp" ? 1.75 : 1.65;
    const minT = mode === "tallProp" ? -0.45 : mode === "lowProp" ? -0.10 : 0.0;
    const maxT = mode === "tallProp" ? 1.40 : 1.35;
    const dSubjX = px - subjX;
    const dSubjZ = pz - subjZ;
    // 3D GLB 식생 및 근접 가로등·표지판 등 차폐 소품을 제독 주변 반경과 제독–카메라 시선 통로에서 여유 있게 비움
    if (dSubjX * dSubjX + dSubjZ * dSubjZ <= subjR * subjR) return true;
    const segX = camX - subjX;
    const segZ = camZ - subjZ;
    const segLenSq = segX * segX + segZ * segZ;
    if (segLenSq < 1e-4) return false;
    const projT = Math.max(minT, Math.min(maxT, (dSubjX * segX + dSubjZ * segZ) / segLenSq));
    const closeX = subjX + segX * projT;
    const closeZ = subjZ + segZ * projT;
    const dCorrX = px - closeX;
    const dCorrZ = pz - closeZ;
    return dCorrX * dCorrX + dCorrZ * dCorrZ <= corrR * corrR;
  }

  function applyCustomizerClearanceForObject(item: CustomizerClearableObject): void {
    const shouldHide =
      customizerGlbClearActive
      && isPointInCustomizerClearance(
        item.x,
        item.z,
        customizerGlbSubjX,
        customizerGlbSubjZ,
        customizerGlbCamX,
        customizerGlbCamZ,
        item.mode,
      );
    if (shouldHide) {
      if (!customizerHiddenObjects.has(item.obj)) {
        customizerHiddenObjects.set(item.obj, item.obj.visible);
        item.obj.visible = false;
      }
    } else if (customizerHiddenObjects.has(item.obj)) {
      const origVisible = customizerHiddenObjects.get(item.obj) ?? true;
      item.obj.visible = origVisible;
      customizerHiddenObjects.delete(item.obj);
    }
  }

  function restoreAllCustomizerHiddenGlbFoliage(): void {
    for (const [mesh, savedMap] of [...customizerHiddenGlbMatrices.entries()]) {
      const outpostHidden = hiddenStaticPropMatrices.get(mesh);
      let dirty = false;
      for (const [idx, origElements] of savedMap.entries()) {
        if (outpostHidden?.has(idx)) continue;
        tmpHideMat.fromArray(origElements);
        mesh.setMatrixAt(idx, tmpHideMat);
        dirty = true;
      }
      if (dirty) mesh.instanceMatrix.needsUpdate = true;
    }
    customizerHiddenGlbMatrices.clear();
    for (const [obj, origVisible] of [...customizerHiddenObjects.entries()]) {
      obj.visible = origVisible;
    }
    customizerHiddenObjects.clear();
  }

  function applyCustomizerClearanceForGroup(entry: CustomizerGlbClearGroup): void {
    const meshes = entry.meshes;
    if (meshes.length === 0) return;
    const count = meshes[0]!.count;
    if (count <= 0) return;
    const dirtyMeshes = new Set<InstancedMesh>();

    // 1) 기존에 숨김 처리됐으나 현재 시야 반경 밖으로 벗어난 인스턴스를 서브메시 일괄 복원
    const previouslyHiddenIndices = new Set<number>();
    for (let mi = 0; mi < meshes.length; mi += 1) {
      const savedMap = customizerHiddenGlbMatrices.get(meshes[mi]!);
      if (!savedMap) continue;
      for (const idx of savedMap.keys()) previouslyHiddenIndices.add(idx);
    }

    if (previouslyHiddenIndices.size > 0) {
      for (const idx of previouslyHiddenIndices) {
        let stillBlocked = false;
        if (customizerGlbClearActive) {
          for (let mi = 0; mi < meshes.length; mi += 1) {
            const mesh = meshes[mi]!;
            const origElements = customizerHiddenGlbMatrices.get(mesh)?.get(idx);
            let px: number;
            let pz: number;
            if (origElements) {
              px = origElements[12]!;
              pz = origElements[14]!;
            } else {
              mesh.getMatrixAt(idx, tmpHideMat);
              px = tmpHideMat.elements[12]!;
              pz = tmpHideMat.elements[14]!;
            }
            if (
              isPointInCustomizerClearance(
                px,
                pz,
                customizerGlbSubjX,
                customizerGlbSubjZ,
                customizerGlbCamX,
                customizerGlbCamZ,
                entry.mode,
              )
            ) {
              stillBlocked = true;
              break;
            }
          }
        }
        if (!stillBlocked) {
          for (let mi = 0; mi < meshes.length; mi += 1) {
            const mesh = meshes[mi]!;
            const savedMap = customizerHiddenGlbMatrices.get(mesh);
            const origElements = savedMap?.get(idx);
            if (!savedMap || !origElements) continue;
            const outpostHidden = hiddenStaticPropMatrices.get(mesh);
            if (!outpostHidden?.has(idx)) {
              tmpHideMat.fromArray(origElements);
              mesh.setMatrixAt(idx, tmpHideMat);
              dirtyMeshes.add(mesh);
            }
            savedMap.delete(idx);
            if (savedMap.size === 0) customizerHiddenGlbMatrices.delete(mesh);
          }
        }
      }
    }

    // 2) 활성 클로즈업 반경·시선 통로 안쪽 3D GLB 식생·가로등·표지판 서브메시 원자적 일시 숨김
    if (customizerGlbClearActive) {
      const midX = (customizerGlbSubjX + customizerGlbCamX) * 0.5;
      const midZ = (customizerGlbSubjZ + customizerGlbCamZ) * 0.5;
      const halfSpan = Math.hypot(customizerGlbCamX - customizerGlbSubjX, customizerGlbCamZ - customizerGlbSubjZ) * 0.75;
      const chunkReach = entry.radius + halfSpan + 4.8;
      const cdx = entry.cx - midX;
      const cdz = entry.cz - midZ;
      if (cdx * cdx + cdz * cdz <= chunkReach * chunkReach) {
        for (let i = 0; i < count; i += 1) {
          if (previouslyHiddenIndices.has(i)) continue;
          let hitsClearance = false;
          for (let mi = 0; mi < meshes.length; mi += 1) {
            const mesh = meshes[mi]!;
            if (hiddenStaticPropMatrices.get(mesh)?.has(i)) continue;
            mesh.getMatrixAt(i, tmpHideMat);
            const px = tmpHideMat.elements[12]!;
            const pz = tmpHideMat.elements[14]!;
            if (
              isPointInCustomizerClearance(
                px,
                pz,
                customizerGlbSubjX,
                customizerGlbSubjZ,
                customizerGlbCamX,
                customizerGlbCamZ,
                entry.mode,
              )
            ) {
              hitsClearance = true;
              break;
            }
          }
          if (hitsClearance) {
            for (let mi = 0; mi < meshes.length; mi += 1) {
              const mesh = meshes[mi]!;
              if (hiddenStaticPropMatrices.get(mesh)?.has(i)) continue;
              let savedMap = customizerHiddenGlbMatrices.get(mesh);
              if (savedMap?.has(i)) continue;
              mesh.getMatrixAt(i, tmpHideMat);
              if (!savedMap) {
                savedMap = new Map();
                customizerHiddenGlbMatrices.set(mesh, savedMap);
              }
              savedMap.set(i, new Float32Array(tmpHideMat.elements));
              mesh.setMatrixAt(i, tmpHideZeroMat);
              dirtyMeshes.add(mesh);
            }
          }
        }
      }
    }

    for (const mesh of dirtyMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  function syncCustomizerGlbFoliageClearance(): void {
    for (let i = 0; i < customizerGlbClearGroups.length; i += 1) {
      applyCustomizerClearanceForGroup(customizerGlbClearGroups[i]!);
    }
    for (let i = 0; i < customizerClearableObjects.length; i += 1) {
      applyCustomizerClearanceForObject(customizerClearableObjects[i]!);
    }
  }

  function hideOverlappingStaticPropsForMesh(mesh: InstancedMesh): void {
    if (outpostEntries.size === 0) return;
    const count = mesh.count;
    if (count <= 0) return;
    let savedMap = hiddenStaticPropMatrices.get(mesh);
    const custHidden = customizerHiddenGlbMatrices.get(mesh);
    let dirty = false;
    for (let i = 0; i < count; i += 1) {
      if (savedMap?.has(i)) continue;
      const custOrig = custHidden?.get(i);
      if (custOrig) {
        tmpHideMat.fromArray(custOrig);
      } else {
        mesh.getMatrixAt(i, tmpHideMat);
      }
      const px = tmpHideMat.elements[12]!;
      const pz = tmpHideMat.elements[14]!;
      let insideOutpost = false;
      for (const entry of outpostEntries.values()) {
        const dx = px - entry.anchorX;
        const dz = pz - entry.anchorZ;
        if (dx * dx + dz * dz < 6.2 * 6.2) {
          insideOutpost = true;
          break;
        }
      }
      if (insideOutpost) {
        if (!savedMap) {
          savedMap = new Map();
          hiddenStaticPropMatrices.set(mesh, savedMap);
        }
        savedMap.set(i, new Float32Array(tmpHideMat.elements));
        if (custHidden) {
          custHidden.delete(i);
          if (custHidden.size === 0) customizerHiddenGlbMatrices.delete(mesh);
        }
        mesh.setMatrixAt(i, tmpHideZeroMat);
        dirty = true;
      }
    }
    if (dirty) mesh.instanceMatrix.needsUpdate = true;
  }

  function syncOutpostStaticPropHiding(): void {
    // 1) 더 이상 캠프와 겹치지 않는 정적 GLB 인스턴스 복원
    for (const [mesh, savedMap] of [...hiddenStaticPropMatrices.entries()]) {
      let dirty = false;
      for (const [idx, origElements] of [...savedMap.entries()]) {
        const px = origElements[12]!;
        const pz = origElements[14]!;
        let stillBlocked = false;
        for (const entry of outpostEntries.values()) {
          const dx = px - entry.anchorX;
          const dz = pz - entry.anchorZ;
          if (dx * dx + dz * dz < 6.2 * 6.2) {
            stillBlocked = true;
            break;
          }
        }
        if (!stillBlocked) {
          const matchedGroup = customizerGlbClearGroups.find((entry) => entry.meshes.includes(mesh));
          if (
            customizerGlbClearActive
            && matchedGroup
            && isPointInCustomizerClearance(
              px,
              pz,
              customizerGlbSubjX,
              customizerGlbSubjZ,
              customizerGlbCamX,
              customizerGlbCamZ,
              matchedGroup.mode,
            )
          ) {
            let custMap = customizerHiddenGlbMatrices.get(mesh);
            if (!custMap) {
              custMap = new Map();
              customizerHiddenGlbMatrices.set(mesh, custMap);
            }
            custMap.set(idx, origElements);
          } else {
            tmpHideMat.fromArray(origElements);
            mesh.setMatrixAt(idx, tmpHideMat);
            dirty = true;
          }
          savedMap.delete(idx);
        }
      }
      if (dirty) mesh.instanceMatrix.needsUpdate = true;
      if (savedMap.size === 0) hiddenStaticPropMatrices.delete(mesh);
    }

    // 2) 활성 캠프와 겹치는 정적 GLB(수목·소품)만 국소 숨김
    if (outpostEntries.size === 0) return;
    for (let i = 0; i < lodInstancedMeshes.length; i += 1) {
      const lodEntry = lodInstancedMeshes[i]!;
      if (lodEntry.category === "structure") continue;
      let nearAny = false;
      for (const op of outpostEntries.values()) {
        const dx = lodEntry.cx - op.anchorX;
        const dz = lodEntry.cz - op.anchorZ;
        const r = lodEntry.radius + 7.0;
        if (dx * dx + dz * dz <= r * r) {
          nearAny = true;
          break;
        }
      }
      if (nearAny) {
        hideOverlappingStaticPropsForMesh(lodEntry.mesh);
      }
    }
  }

  function rebuildMergedDynamicState(): void {
    const dynamicColliders: CircleCollider[] = [];
    colliders = [...staticColliders];
    cameraOccluders = [...staticCameraOccluders];
    cameraOccluderObjects = [...staticCameraOccluderObjects];
    streetlampAnchors.length = 0;
    streetlampPoles.length = 0;
    for (let i = 0; i < staticStreetlampAnchors.length; i += 1) {
      streetlampAnchors.push(staticStreetlampAnchors[i]!);
    }
    animatedBanners = [...staticAnimatedBanners];

    for (const entry of outpostEntries.values()) {
      if (entry.state !== "exiting") {
        for (let i = 0; i < entry.colliders.length; i += 1) {
          const c = entry.colliders[i]!;
          colliders.push(c);
          dynamicColliders.push(c);
        }
        for (let i = 0; i < entry.occluders.length; i += 1) {
          const occ = entry.occluders[i]!;
          cameraOccluders.push(
            occ.baseY !== undefined ? occ : { ...occ, baseY: getGroundHeight(occ.x, occ.z) },
          );
        }
        if (entry.occluderProxy) {
          cameraOccluderObjects.push(entry.occluderProxy);
        }
      }
      for (let i = 0; i < entry.banners.length; i += 1) {
        if (animatedBanners.length < MAX_ANIM_BANNERS) {
          animatedBanners.push(entry.banners[i]!);
        }
      }
    }

    for (const entry of villageTrophyEntries.values()) {
      for (let i = 0; i < entry.colliders.length; i += 1) {
        const c = entry.colliders[i]!;
        colliders.push(c);
        dynamicColliders.push(c);
      }
      for (let i = 0; i < entry.occluders.length; i += 1) {
        const occ = entry.occluders[i]!;
        cameraOccluders.push(
          occ.baseY !== undefined ? occ : { ...occ, baseY: getGroundHeight(occ.x, occ.z) },
        );
      }
      if (entry.occluderProxy) {
        cameraOccluderObjects.push(entry.occluderProxy);
      }
      for (let i = 0; i < entry.streetlampAnchors.length; i += 1) {
        streetlampAnchors.push(entry.streetlampAnchors[i]!);
      }
    }

    rebuildColliderSpatialIndex();
    rebuildOccluderSpatialIndex();
    navGrid.applyDynamicColliders(dynamicColliders, isOnDeck);

    const tmpInstColor = new Color();
    bannerInstanced.count = animatedBanners.length;
    for (let i = 0; i < animatedBanners.length; i += 1) {
      tmpInstColor.setHex(animatedBanners[i]!.colorHex);
      bannerInstanced.setColorAt(i, tmpInstColor);
    }
    if (bannerInstanced.instanceColor) bannerInstanced.instanceColor.needsUpdate = true;

    applyDynamicVegetationMasks();
    syncOutpostStaticPropHiding();
  }

  function syncOutposts(
    outpostZones: readonly WorldZoneSpec[],
    villages: readonly WorldVillageSpec[],
    skipEntranceAnim: boolean,
  ): boolean {
    let changed = false;
    const nextById = new Map<string, WorldZoneSpec>();
    for (let i = 0; i < outpostZones.length; i += 1) {
      const z = outpostZones[i]!;
      nextById.set(z.id, z);
    }

    const reducedMotion = options?.isReducedMotion?.() ?? false;

    // 1) 사라진 캠프는 부드러운 퇴장 연출로 전환(감소 모션 시 즉시 제거)
    for (const [id, entry] of [...outpostEntries.entries()]) {
      if (!nextById.has(id)) {
        if (!outpostLayerPrimed || skipEntranceAnim || reducedMotion) {
          disposeOutpostEntry(entry);
          outpostEntries.delete(id);
          changed = true;
        } else if (entry.state !== "exiting") {
          entry.state = "exiting";
          entry.animT = 0;
          changed = true;
        }
      }
    }

    // 2) 신규·변경 캠프만 증분 생성
    for (const [id, zone] of nextById) {
      const ownerVillage = zone.commodoreId ? villages.find((v) => v.commodoreId === zone.commodoreId) : undefined;
      const nextSig = computeOutpostSig(zone, ownerVillage);
      const existing = outpostEntries.get(id);
      if (existing && existing.sig === nextSig) {
        if (existing.state === "exiting") {
          existing.state = "entering";
          existing.animT = Math.max(0, 1 - existing.animT);
          changed = true;
        }
        continue;
      }
      if (existing) {
        disposeOutpostEntry(existing);
        outpostEntries.delete(id);
      }
      const animateEntrance = outpostLayerPrimed && !skipEntranceAnim && !existing;
      const created = buildOutpostEntry(zone, villages, animateEntrance);
      outpostEntries.set(id, created);
      changed = true;
    }

    outpostLayerPrimed = true;
    return changed;
  }

  function syncVillageTrophies(villages: readonly WorldVillageSpec[], skipEntranceAnim: boolean): boolean {
    let changed = false;
    const activeIds = new Set<string>();

    for (let i = 0; i < villages.length; i += 1) {
      const v = villages[i]!;
      activeIds.add(v.id);
      const nextSig = computeVillageTrophySig(v);
      const existing = villageTrophyEntries.get(v.id);
      if (existing && existing.sig === nextSig) continue;

      if (existing) {
        disposeVillageTrophyEntry(existing);
        villageTrophyEntries.delete(v.id);
        changed = true;
      }
      const animateEntrance = trophyLayerPrimed && !skipEntranceAnim;
      const built = buildVillageTrophyEntry(v, animateEntrance);
      if (built) {
        villageTrophyEntries.set(v.id, built);
        changed = true;
      }
    }

    for (const [vid, entry] of [...villageTrophyEntries.entries()]) {
      if (!activeIds.has(vid)) {
        disposeVillageTrophyEntry(entry);
        villageTrophyEntries.delete(vid);
        changed = true;
      }
    }

    trophyLayerPrimed = true;
    return changed;
  }

  function stepDynamicLayerAnimations(dt: number): void {
    if (outpostEntries.size === 0 && villageTrophyEntries.size === 0) return;
    const ENTER_DUR = 0.55;
    const EXIT_DUR = 0.40;
    let removedAny = false;

    for (const [id, entry] of outpostEntries) {
      if (entry.state === "entering") {
        entry.animT = Math.min(1, entry.animT + dt / ENTER_DUR);
        const t = entry.animT;
        const easeOut = 1 - Math.pow(1 - t, 3);
        const subtleSettle = Math.sin(t * Math.PI) * 0.03;
        entry.currentScaleXZ = 0.76 + (1 - 0.76) * easeOut + subtleSettle * 0.4;
        entry.currentScaleY = 0.08 + (1 - 0.08) * easeOut + subtleSettle;
        entry.currentOffsetY = -0.18 * (1 - easeOut);
        if (entry.animT >= 1) {
          entry.state = "steady";
          entry.currentScaleXZ = 1;
          entry.currentScaleY = 1;
          entry.currentOffsetY = 0;
        }
        entry.group.scale.set(entry.currentScaleXZ, entry.currentScaleY, entry.currentScaleXZ);
        entry.group.position.set(entry.anchorX, entry.anchorY + entry.currentOffsetY, entry.anchorZ);
      } else if (entry.state === "exiting") {
        entry.animT = Math.min(1, entry.animT + dt / EXIT_DUR);
        const t = entry.animT;
        const easeIn = t * t * t;
        entry.currentScaleXZ = 1 - (1 - 0.76) * easeIn;
        entry.currentScaleY = Math.max(0.02, 1 - 0.96 * easeIn);
        entry.currentOffsetY = -0.20 * easeIn;
        entry.group.scale.set(entry.currentScaleXZ, entry.currentScaleY, entry.currentScaleXZ);
        entry.group.position.set(entry.anchorX, entry.anchorY + entry.currentOffsetY, entry.anchorZ);
        if (entry.animT >= 1) {
          disposeOutpostEntry(entry);
          outpostEntries.delete(id);
          removedAny = true;
        }
      }
    }

    for (const entry of villageTrophyEntries.values()) {
      if (entry.state === "entering") {
        entry.animT = Math.min(1, entry.animT + dt / ENTER_DUR);
        const easeOut = 1 - Math.pow(1 - entry.animT, 3);
        const sXZ = 0.86 + 0.14 * easeOut;
        const sY = 0.16 + 0.84 * easeOut;
        const offY = -0.10 * (1 - easeOut);
        if (entry.animT >= 1) {
          entry.state = "steady";
          entry.group.scale.set(1, 1, 1);
          entry.group.position.set(entry.anchorX, entry.anchorY, entry.anchorZ);
        } else {
          entry.group.scale.set(sXZ, sY, sXZ);
          entry.group.position.set(entry.anchorX, entry.anchorY + offY, entry.anchorZ);
        }
      }
    }

    if (removedAny) {
      rebuildMergedDynamicState();
    }
  }

  function applyHighlightMesh(mesh: Mesh, mat: ShaderMaterial, district: WorldDistrictSpec | null): void {
    if (!district) {
      mesh.visible = false;
      return;
    }
    const gy = getTerrainBaseHeight(district.x, district.z);
    mesh.visible = true;
    mesh.position.set(district.x, gy + 0.11, district.z);
    mesh.scale.setScalar(district.radius * 1.12);
    (mat.uniforms["uColor"]!.value as Color).setHex(TONE_CRYSTAL_HEX[district.tone]);
  }

  function syncHoverVisualTarget(hovered: WorldDistrictSpec | null, selected: WorldDistrictSpec | null): void {
    const effectiveHover = hovered && selected && hovered.id === selected.id ? null : hovered;
    if (effectiveHover) {
      hoverDisplayedDistrict = effectiveHover;
      const gy = getTerrainBaseHeight(effectiveHover.x, effectiveHover.z);
      hoverHighlightMesh.position.set(effectiveHover.x, gy + 0.11, effectiveHover.z);
      (hoverHighlightMat.uniforms["uColor"]!.value as Color).setHex(TONE_CRYSTAL_HEX[effectiveHover.tone]);
      hoverAuraMesh.position.set(effectiveHover.x, gy + 0.08, effectiveHover.z);
      hoverAuraMat.color
        .setHex(0xf6d47a)
        .lerp(hoverHighlightMat.uniforms["uColor"]!.value as Color, 0.22);
    }
  }

  /**
   * 모든 비-교량 오솔길 세그먼트를 지형 표면에 밀착하는 단일 병합 BufferGeometry 리본(깊이 선패스 + 색 패스)으로 생성한다.
   * - 5점 횡단면(0..1)과 전체 도로 합집합 정규 거리(`aRoadEdge`)로 교차로 내부 어두운 경계 띠를 없애고,
   *   정적 가로등/모닥불 온기(`aLampWarm`)를 정점에 베이킹해 야간 가로등 아래만 은은한 호박빛이 스미게 한다.
   */
  function buildRoadRibbonMesh(
    segments: readonly RoadSegment[],
    villages: readonly WorldVillageSpec[],
  ): Group | null {
    const highTierPlazas = villages.filter((v) => isStonePavedVillage(v));
    interface RoadPolylineCache {
      readonly halfW: number;
      readonly minX: number;
      readonly maxX: number;
      readonly minZ: number;
      readonly maxZ: number;
      readonly xs: Float32Array;
      readonly zs: Float32Array;
      readonly seg: RoadSegment;
      readonly segLen: number;
    }

    const caches: RoadPolylineCache[] = [];
    for (const seg of segments) {
      if (seg.isBridgeDeck) continue;
      const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
      if (segLen < 0.4) continue;
      const halfW = roadRibbonHalfWidth(seg.width);
      const samples = Math.max(4, Math.ceil(segLen / 0.90));
      const xs = new Float32Array(samples + 1);
      const zs = new Float32Array(samples + 1);
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i <= samples; i += 1) {
        const pt = sampleRoadPoint(seg, i / samples);
        xs[i] = pt.x;
        zs[i] = pt.z;
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.z < minZ) minZ = pt.z;
        if (pt.z > maxZ) maxZ = pt.z;
      }
      const pad = halfW + 1.2;
      caches.push({
        halfW,
        minX: minX - pad,
        maxX: maxX + pad,
        minZ: minZ - pad,
        maxZ: maxZ + pad,
        xs,
        zs,
        seg,
        segLen,
      });
    }

    if (caches.length === 0) return null;

    // 모든 비-교량 도로 합집합 기준 정규 거리 (0=중앙선/교차로 내부, 1=최외곽 풀밭 경계)
    const evalUnionRoadEdge = (x: number, z: number): number => {
      let best = 1.6;
      for (let ci = 0; ci < caches.length; ci += 1) {
        const c = caches[ci]!;
        if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
        const xs = c.xs;
        const zs = c.zs;
        let minD2 = Infinity;
        for (let i = 0; i < xs.length - 1; i += 1) {
          const ax = xs[i]!;
          const az = zs[i]!;
          const bx = xs[i + 1]!;
          const bz = zs[i + 1]!;
          const d2 = distSqPointToSegment2D(x, z, ax, az, bx, bz);
          if (d2 < minD2) minD2 = d2;
        }
        const norm = Math.sqrt(minD2) / c.halfW;
        if (norm < best) best = norm;
      }
      return best;
    };

    const evalLampWarmth = (x: number, z: number): number => {
      let warm = 0;
      for (let i = 0; i < lampGroundAnchors.length; i += 1) {
        const la = lampGroundAnchors[i]!;
        const dx = x - la.x;
        const dz = z - la.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 34.0) {
          warm += Math.exp(-d2 / 8.0);
        }
      }
      for (let i = 0; i < campfireGroundAnchors.length; i += 1) {
        const ca = campfireGroundAnchors[i]!;
        const dx = x - ca.x;
        const dz = z - ca.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 56.0) {
          warm += Math.exp(-d2 / 14.0) * 1.1;
        }
      }
      return Math.min(1.0, warm);
    };

    const positions: number[] = [];
    const roadEdges: number[] = [];
    const lampWarms: number[] = [];
    const indices: number[] = [];
    const COLS = 5;
    let vertOffset = 0;

    for (let si = 0; si < caches.length; si += 1) {
      const cache = caches[si]!;
      const seg = cache.seg;
      const segLen = cache.segLen;
      const halfW = cache.halfW;
      // 교차점/정문 접합부 틈새를 막고 단독 끝단은 합집합 거리(>= 1.28)로 알파 0까지 둥글게 페이드되도록 연장
      const extT = Math.min(0.35, (halfW * 1.28) / segLen);
      const steps = Math.max(6, Math.ceil((segLen * (1 + extT * 2)) / 0.72));
      // 세그먼트별 미세 고도 오프셋(0..0.0085m)으로 평지 교차점에서도 깊이 선패스 단일 승자 확정
      // (최대 yLift 0.0285m < 캐릭터 AO 블롭 0.032m < 가로등 헤일로 0.068m)
      const yLift = 0.020 + (si % 48) * 0.00018;

      for (let i = 0; i <= steps; i += 1) {
        const uStep = i / steps;
        const tRaw = -extT + uStep * (1 + extT * 2);
        const t = Math.max(0, Math.min(1, tRaw));
        const pt = sampleRoadFrame(seg, t);
        const extraAlong = (tRaw - t) * segLen;
        const cx = pt.x + pt.dirX * extraAlong;
        const cz = pt.z + pt.dirZ * extraAlong;
        const sideX = pt.nx;
        const sideZ = pt.nz;

        for (let ci = 0; ci < COLS; ci += 1) {
          const offsetFrac = (ci / (COLS - 1)) * 2 - 1; // -1, -0.5, 0, 0.5, 1
          const vx = cx + sideX * halfW * offsetFrac;
          const vz = cz + sideZ * halfW * offsetFrac;
          const vy = Math.max(0.12, getTerrainBaseHeight(vx, vz)) + yLift;
          positions.push(vx, vy, vz);
          let edgeVal = evalUnionRoadEdge(vx, vz);
          // 석재 포장 광장(Tier 3 이상·citadel) 경계에서 네모 급단절 없이 가장자리부터 둥글게 테이퍼 페이드아웃
          for (let hi = 0; hi < highTierPlazas.length; hi += 1) {
            const hv = highTierPlazas[hi]!;
            const dxH = vx - hv.x;
            const dzH = vz - hv.z;
            const dPlaza = Math.hypot(dxH, dzH);
            if (dPlaza < hv.radius + 3.85) {
              let dGate = Math.abs(Math.atan2(dzH, dxH) - hv.gateAngle);
              if (dGate > Math.PI) dGate = Math.PI * 2 - dGate;
              const gateBlend = 1 - smoothstep(0.32, 0.62, dGate);
              const innerR = hv.radius + (1 - gateBlend) * 0.35 - gateBlend * 0.65;
              const outerR = hv.radius + 0.35 + (1 - gateBlend) * 3.50;
              if (dPlaza < outerR) {
                const fadeIntoStone = 1 - smoothstep(innerR, outerR, dPlaza);
                const radialEdge = Math.hypot(edgeVal, fadeIntoStone * 1.18) + fadeIntoStone * 0.16;
                if (radialEdge > edgeVal) edgeVal = radialEdge;
              }
            }
          }
          roadEdges.push(edgeVal);
          lampWarms.push(evalLampWarmth(vx, vz));
        }

        if (i < steps) {
          const row0 = vertOffset + i * COLS;
          const row1 = row0 + COLS;
          for (let ci = 0; ci < COLS - 1; ci += 1) {
            const a = row0 + ci;
            const b = a + 1;
            const c = row1 + ci;
            const d = c + 1;
            indices.push(a, b, c, b, d, c);
          }
        }
      }
      vertOffset += (steps + 1) * COLS;
    }

    if (positions.length === 0) return null;
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("aRoadEdge", new BufferAttribute(new Float32Array(roadEdges), 1));
    geo.setAttribute("aLampWarm", new BufferAttribute(new Float32Array(lampWarms), 1));
    geo.setIndex(indices);
    geo.computeBoundingSphere();

    const group = new Group();
    group.name = "meadow-road-ribbon-group";

    const depthMesh = new Mesh(geo, roadDepthPrepassMat);
    depthMesh.renderOrder = 0.5;
    depthMesh.frustumCulled = false;
    group.add(depthMesh);

    const colorMesh = new Mesh(geo, roadRibbonMat);
    colorMesh.renderOrder = 1;
    colorMesh.frustumCulled = false;
    group.add(colorMesh);

    return group;
  }

  /** 지형 정점 좌표/컬러 갱신, InstancedMesh 구조물/마을/구역 배칭, 풀잎·들꽃 인스탄싱 */
  const regionTintScratch = new Color();

  /** 켜진 지역의 충돌체·차폐·등불·길을 월드 좌표로 옮겨 정적 목록에 더한다. */
  function addRegionStatics(): void {
    for (const { definition, placement } of regionField.active) {
      for (const c of definition.colliders ?? []) colliders.push({ x: placement.x + c.x, z: placement.z + c.z, r: c.r });
      for (const o of definition.occluders ?? []) {
        const x = placement.x + o.x;
        const z = placement.z + o.z;
        cameraOccluders.push({ ...o, x, z, baseY: getTerrainBaseHeight(x, z) });
      }
      for (const lamp of definition.lamps ?? []) {
        const x = placement.x + lamp.x;
        const z = placement.z + lamp.z;
        streetlampAnchors.push(new Vector3(x, getGroundHeight(x, z) + 0.18, z));
      }
      for (const path of definition.paths ?? []) {
        for (let i = 1; i < path.points.length; i += 1) {
          const a = path.points[i - 1]!;
          const b = path.points[i]!;
          roadSegments.push({
            ax: placement.x + a.x,
            az: placement.z + a.z,
            bx: placement.x + b.x,
            bz: placement.z + b.z,
            width: path.width,
            curveAmp: 0,
            curvePhase: 0,
          });
        }
      }
    }
  }

  function regionStageContext({ placement }: ActiveRegion): RegionStageContext {
    return {
      placement,
      materials: {
        stone: matStone,
        stoneDark: matStoneDark,
        marble: matMarble,
        plaster: matPlaster,
        timber: matTimber,
        wood: matWood,
        woodLight: matWoodLight,
        bark: matBark,
        treeBark: matTreeBark,
        crown: matCrown,
        iron: matIron,
        brass: matBrass,
        canvas: matCanvas,
        roof: matRoofBase,
        foliage: matFoliageBase,
        accent: matAccentBase,
        window: matWindow,
        lanternGlass: matLanternGlass,
        snowCap: matSnowCap,
        water: matWaterTile,
      },
      uniforms: {
        uTime: windTimeUniform,
        uNight: meadowNightUniform,
        uSnow: meadowSnowUniform,
        uSunset: meadowSunsetUniform,
        uAtmoColor: meadowAtmoColorUniform,
      },
      assets: assetRegistry,
      groundHeight: (lx, lz) => getTerrainBaseHeight(placement.x + lx, placement.z + lz),
      isReducedMotion: () => options?.isReducedMotion?.() ?? false,
    };
  }
  const regionStages = createRegionStages(root, regionField.active, regionStageContext, options?.compileObject);

  function rebuildWorld(zones: readonly WorldZoneSpec[], villages: readonly WorldVillageSpec[]): void {
    disposeDynamicSignResources();
    while (dynamicWorldGroup.children.length > 0) {
      const child = dynamicWorldGroup.children[0]!;
      dynamicWorldGroup.remove(child);
      if (child !== districtHitGroup) {
        disposeObjectTree(child);
      }
    }
    // 리빌드마다 새 에포크 컨테이너를 부여해 이전 티어/스냅샷의 비동기 GLB(예: village-gate-wood)가 겹쳐 마운트되지 않게 차단
    const worldEpochGroup = new Group();
    worldEpochGroup.name = "meadow-world-epoch";
    dynamicWorldGroup.add(worldEpochGroup);
    lilypadGroup = new Group();
    lilypadGroup.name = "meadow-brook-lilypads";
    lilypadGroup.visible = snowStrength <= 0.5;
    worldEpochGroup.add(lilypadGroup);
    iceHoleGroup = new Group();
    iceHoleGroup.name = "meadow-brook-ice-holes";
    iceHoleGroup.visible = snowStrength > 0.5;
    worldEpochGroup.add(iceHoleGroup);
    districtHitGroup.clear();
    dynamicWorldGroup.add(districtHitGroup);
    lodInstancedMeshes.length = 0;
    hiddenStaticPropMatrices.clear();
    customizerGlbClearGroups.length = 0;
    customizerHiddenGlbMatrices.clear();
    for (let i = customizerClearableObjects.length - 1; i >= 0; i -= 1) {
      const item = customizerClearableObjects[i]!;
      if (!item.ownerId) {
        customizerHiddenObjects.delete(item.obj);
        customizerClearableObjects.splice(i, 1);
      }
    }
    flowerbedPlacements.length = 0;
    streetlampAnchors.length = 0;
    streetlampPoles.length = 0;
    lampGroundAnchors.length = 0;
    campfireGroundAnchors.length = 0;
    windowGroundAnchors.length = 0;
    colliders = [];
    grassClearZones = [];
    grassClearBoxes = [];
    cameraOccluders = [];
    cameraOccluderObjects = [];
    districtHitTargets = [];
    fishingSpotAnchors = [];
    forestAudioAnchors = [];
    animatedBanners = [];
    districtGitFlagAnchors.clear();
    animatedFlames = [];
    animatedCrystals = [];
    animatedRoutineWindmills = [];
    customBladePivots.length = 0;
    instancedSlotQueues = new Map();
    assetRegistry.clearActiveMixers();
    currentZones = zones;
    currentVillages = villages;
    syncTerrainTerraceCaches(zones, villages);

    // 1. 광장 ↔ 사령관 마을 정문 자연 S자 시골 오솔길 + 외곽 순환 산책로(전 목교 연동) 생성
    roadSegments = [];
    const eastNorth = fromBridgeLocal(BRIDGE_EAST, 0, -BRIDGE_EAST.halfSpan - 0.35);
    const eastSouth = fromBridgeLocal(BRIDGE_EAST, 0, BRIDGE_EAST.halfSpan + 0.45);
    const westNorth = fromBridgeLocal(BRIDGE_WEST, 0, -BRIDGE_WEST.halfSpan - 0.35);
    const westSouth = fromBridgeLocal(BRIDGE_WEST, 0, BRIDGE_WEST.halfSpan + 0.45);
    const rightmostBridge = BRIDGES.reduce((best, cur) => (cur.x > best.x ? cur : best), BRIDGE_EAST_OUTER);
    const leftmostBridge = BRIDGES.reduce((best, cur) => (cur.x < best.x ? cur : best), BRIDGE_WEST_OUTER);
    const eastOuterNorth = fromBridgeLocal(rightmostBridge, 0, -rightmostBridge.halfSpan - 0.4);
    const eastOuterSouth = fromBridgeLocal(rightmostBridge, 0, rightmostBridge.halfSpan + 0.45);
    const westOuterNorth = fromBridgeLocal(leftmostBridge, 0, -leftmostBridge.halfSpan - 0.4);
    const westOuterSouth = fromBridgeLocal(leftmostBridge, 0, leftmostBridge.halfSpan + 0.45);

    addRegionStatics();

    // 중앙 광장 → 중앙 목교 2기 진입로 + 전체 목교 직선 교량 구간
    roadSegments.push({ ax: 1.6, az: 2.0, bx: eastNorth.x, bz: eastNorth.z, width: 1.45, curveAmp: 1.35, curvePhase: 0.45 });
    roadSegments.push({ ax: -2.2, az: 2.2, bx: westNorth.x, bz: westNorth.z, width: 1.40, curveAmp: -1.30, curvePhase: -0.35 });
    for (let bi = 0; bi < BRIDGES.length; bi += 1) {
      const br = BRIDGES[bi]!;
      const bn = fromBridgeLocal(br, 0, -br.halfSpan - 0.4);
      const bs = fromBridgeLocal(br, 0, br.halfSpan + 0.45);
      roadSegments.push({
        ax: bn.x,
        az: bn.z,
        bx: bs.x,
        bz: bs.z,
        width: br.isOuter ? 1.25 : 1.35,
        curveAmp: 0,
        curvePhase: 0,
        isBridgeDeck: true,
      });
    }

    const villageGateNodes: {
      readonly v: WorldVillageSpec;
      readonly outerX: number;
      readonly outerZ: number;
      readonly isSouth: boolean;
    }[] = [];

    for (let vi = 0; vi < villages.length; vi += 1) {
      const v = villages[vi]!;
      const gCos = Math.cos(v.gateAngle);
      const gSin = Math.sin(v.gateAngle);
      const gateInnerR = villageGateRadius(v);
      const gateInnerX = v.x + gCos * gateInnerR;
      const gateInnerZ = v.z + gSin * gateInnerR;
      const gateOuterX = v.x + gCos * (v.radius + 2.8);
      const gateOuterZ = v.z + gSin * (v.radius + 2.8);
      const isSouth = v.z > brookProfile(v.x).centerZ + 1.5;
      villageGateNodes.push({ v, outerX: gateOuterX, outerZ: gateOuterZ, isSouth });

      // 1) 정문 앞마당 → 정문 입구 직선 에이프런 (울타리 측면 관통 방지)
      roadSegments.push({
        ax: gateOuterX,
        az: gateOuterZ,
        bx: gateInnerX,
        bz: gateInnerZ,
        width: 1.40,
        curveAmp: 0,
        curvePhase: 0,
      });
      // 2) 광장/남부 목교 남단 → 정문 앞마당 자연스러운 다중 하모닉 S자 시골 오솔길 (직선 바퀴살 느낌 탈피)
      const startPt = isSouth
        ? (v.x >= -2 ? eastSouth : westSouth)
        : { x: 0, z: -1.2 };
      const segLen = Math.hypot(gateOuterX - startPt.x, gateOuterZ - startPt.z);
      const baseSign = vi % 2 === 0 ? 1 : -1;
      const baseCurveAmp = segLen >= 16 ? Math.min(5.2, Math.max(3.2, segLen * 0.115)) : 1.15;
      const curvePhase = (hash2(v.x, v.z) - 0.5) * 0.55;
      const curvePhase2 = 0.65 + (hash2(v.z, v.x) - 0.5) * 0.6;
      // 중간 경유 마을 석재 담장을 정면 관통하지 않도록 두 곡률 부호의 최소 여유 거리를 비교해 우회 방향 선택
      const scoreMainRoadSign = (s: number): number => {
        const cand: RoadSegment = {
          ax: startPt.x,
          az: startPt.z,
          bx: gateOuterX,
          bz: gateOuterZ,
          width: 1.35,
          curveAmp: baseCurveAmp * s,
          curvePhase,
          curveAmp2: segLen >= 22 ? baseCurveAmp * s * -0.34 : 0,
          curvePhase2,
        };
        let minMargin = Infinity;
        for (const st of [0.25, 0.42, 0.58, 0.75]) {
          const pt = sampleRoadPoint(cand, st);
          for (let oi = 0; oi < villages.length; oi += 1) {
            if (oi === vi) continue;
            const ov = villages[oi]!;
            const margin = Math.hypot(pt.x - ov.x, pt.z - ov.z) - (ov.radius + 2.6);
            if (margin < minMargin) minMargin = margin;
          }
        }
        return minMargin;
      };
      const posMargin = scoreMainRoadSign(baseSign);
      const negMargin = posMargin < 0 ? scoreMainRoadSign(-baseSign) : posMargin;
      const sign = negMargin > posMargin + 0.35 ? -baseSign : baseSign;
      const curveAmp = baseCurveAmp * sign;
      const curveAmp2 = segLen >= 22 ? curveAmp * -0.34 : 0;
      roadSegments.push({
        ax: startPt.x,
        az: startPt.z,
        bx: gateOuterX,
        bz: gateOuterZ,
        width: 1.35,
        curveAmp,
        curvePhase,
        curveAmp2,
        curvePhase2,
        isMainRoad: true,
      });
    }

    // 1b. 외곽 순환 산책로(Outer Scenic Ring Loop): 동/서 외곽 목교 2기와 인접 마을 정문 앞마당을 자연 곡선으로 순환 연결
    const northLoop = villageGateNodes
      .filter((n) => !n.isSouth)
      .sort((a, b) => a.v.x - b.v.x);
    const southLoop = villageGateNodes
      .filter((n) => n.isSouth)
      .sort((a, b) => b.v.x - a.v.x);

    const pushScenicLoopLeg = (ax: number, az: number, bx: number, bz: number, idx: number, preferOutward: boolean) => {
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 6.0) return;
      const midX = (ax + bx) * 0.5;
      const midZ = (az + bz) * 0.5;
      const dx = (bx - ax) / len;
      const dz = (bz - az) / len;
      const perpX = -dz;
      const perpZ = dx;
      // 마을 중심과 겹치지 않는 방향으로 자연스러운 시골길 굽이(3.2..5.4m) 부여
      const baseAmp = Math.min(5.4, Math.max(3.2, len * 0.11));
      const dotOrigin = perpX * midX + perpZ * midZ;
      let dirSign = preferOutward ? (dotOrigin >= 0 ? 1 : -1) : (idx % 2 === 0 ? 1 : -1);
      // 후보 곡선의 전 구간(25/50/75%) 중 다른 마을과 겹치는 정도가 적은 방향으로 우회
      const phase1 = (hash2(ax, bz) - 0.5) * 0.45;
      const scoreLoopSign = (s: number): number => {
        const cand: RoadSegment = {
          ax,
          az,
          bx,
          bz,
          width: 1.24,
          curveAmp: baseAmp * s,
          curvePhase: phase1,
          curveAmp2: baseAmp * -0.26 * s,
          curvePhase2: 0.7,
        };
        let minMargin = Infinity;
        for (const st of [0.25, 0.50, 0.75]) {
          const pt = sampleRoadPoint(cand, st);
          for (let vi2 = 0; vi2 < villages.length; vi2 += 1) {
            const v2 = villages[vi2]!;
            const margin = Math.hypot(pt.x - v2.x, pt.z - v2.z) - (v2.radius + 2.4);
            if (margin < minMargin) minMargin = margin;
          }
        }
        return minMargin;
      };
      const curMargin = scoreLoopSign(dirSign);
      if (curMargin < 0 && scoreLoopSign(-dirSign) > curMargin + 0.35) {
        dirSign = -dirSign;
      }
      roadSegments.push({
        ax,
        az,
        bx,
        bz,
        width: 1.24,
        curveAmp: baseAmp * dirSign,
        curvePhase: phase1,
        curveAmp2: baseAmp * -0.26 * dirSign,
        curvePhase2: 0.7,
        isMainRoad: len >= 20,
      });
    };

    if (northLoop.length > 0) {
      pushScenicLoopLeg(westOuterNorth.x, westOuterNorth.z, northLoop[0]!.outerX, northLoop[0]!.outerZ, 0, false);
      for (let i = 0; i < northLoop.length - 1; i += 1) {
        const a = northLoop[i]!;
        const b = northLoop[i + 1]!;
        pushScenicLoopLeg(a.outerX, a.outerZ, b.outerX, b.outerZ, i + 1, false);
      }
      const lastN = northLoop[northLoop.length - 1]!;
      pushScenicLoopLeg(lastN.outerX, lastN.outerZ, eastOuterNorth.x, eastOuterNorth.z, northLoop.length + 1, false);
    }
    if (southLoop.length > 0) {
      pushScenicLoopLeg(eastOuterSouth.x, eastOuterSouth.z, southLoop[0]!.outerX, southLoop[0]!.outerZ, 10, false);
      for (let i = 0; i < southLoop.length - 1; i += 1) {
        const a = southLoop[i]!;
        const b = southLoop[i + 1]!;
        pushScenicLoopLeg(a.outerX, a.outerZ, b.outerX, b.outerZ, 11 + i, false);
      }
      const lastS = southLoop[southLoop.length - 1]!;
      pushScenicLoopLeg(lastS.outerX, lastS.outerZ, westOuterSouth.x, westOuterSouth.z, 20, false);
    } else if (northLoop.length > 0) {
      pushScenicLoopLeg(eastOuterSouth.x, eastOuterSouth.z, westOuterSouth.x, westOuterSouth.z, 21, true);
    }
    for (const zSpec of zones) {
      if (zSpec.kind === "plaza" || zSpec.kind === "village" || zSpec.kind === "outpost") continue;
      if (zSpec.kind === "garden") {
        roadSegments.push({
          ax: eastSouth.x,
          az: eastSouth.z,
          bx: zSpec.x,
          bz: zSpec.z,
          width: 1.30,
          curveAmp: 0.45,
          curvePhase: 0.3,
        });
      }
    }
    rebuildRoadSpatialIndex();

    // 2. 지형 정점 높이 & 정점 컬러 페인팅 (지브리 수채화 초원 패치 + 마을 테라스 바닥 승격)
    const posAttr = terrainGeo.attributes["position"] as BufferAttribute;
    const cGrassRich = new Color(0x4eb956);
    const cGrassSun = new Color(0x76d95f);
    const cGrassGold = new Color(0x95da5e);
    const cGrassDeep = new Color(0x348f48);
    const cPath = new Color(0xdac49b);
    const cGravel = new Color(0xcfc3ab);
    const cCobble = new Color(0xcbc2b0);
    const cCourtyard = new Color(0xd5ccb9);
    const cVillageWarmTint = new Color(0xbfb59b);
    const cSakuraFloor = new Color(0xe4d2d6);
    const cCitadelFloor = new Color(0xcbd3dc);
    const cAutumnFloor = new Color(0xe4cca4);
    const cSnowFloor = new Color(0xeaf4fc);
    const cSnowRim = new Color(0xd6e8f8);
    const cBank = new Color(0xdcc9a4);
    const cBankWet = new Color(0x9a8c72);
    const cHillCrest = new Color(0x74a96c);
    const cHillSlope = new Color(0x528d66);
    const cHillHollow = new Color(0x3b6e5c);
    const cHillMist = new Color(0x5d8b86);
    const tmpCol = new Color();
    const villageThemes: readonly EffectiveVillageTheme[] = villages.map((v) => resolveEffectiveVillageTheme(v));
    const villageStonePaved: readonly boolean[] = villages.map((v, idx) => v.overallTier >= 3 || villageThemes[idx] === "citadel");

    for (let i = 0; i < posAttr.count; i += 1) {
      const vx = posAttr.getX(i);
      const vz = posAttr.getZ(i);
      const vy = getTerrainBaseHeight(vx, vz);
      posAttr.setY(i, vy);

      const patch = meadowSunPatch(vx, vz);
      const sunHill = smoothstep(0.56, 1.05, vy);
      tmpCol.copy(cGrassRich).lerp(cGrassSun, patch * 0.78);
      tmpCol.lerp(cGrassGold, sunHill * 0.46 * patch);
      const shadePatch = Math.cos((vx - vz) * 0.075 + Math.sin(vx * 0.04) * 1.4) * 0.5 + 0.5;
      tmpCol.lerp(cGrassDeep, shadePatch * (0.50 - patch * 0.32));

      // 오솔길 & 광장 석재 바닥 블렌딩 (시냇물 수로 외부에서는 저지대 절단 없이 100% 연속 유지; 석재 포장 광장 내부 맨흙 배어남 억제)
      const roadInfo = minRoadDistance(vx, vz);
      if (roadInfo.dist < roadInfo.halfWidth + 1.05 && !isInBrookChannel(vx, vz, 0.25)) {
        let roadMask = 1;
        for (let vi = 0; vi < villages.length; vi += 1) {
          if (!villageStonePaved[vi]) continue;
          const v = villages[vi]!;
          const dxV = vx - v.x;
          const dzV = vz - v.z;
          const dv = Math.hypot(dxV, dzV);
          if (dv < v.radius + 3.45) {
            let dGate = Math.abs(Math.atan2(dzV, dxV) - v.gateAngle);
            if (dGate > Math.PI) dGate = Math.PI * 2 - dGate;
            const gateBlend = 1 - smoothstep(0.32, 0.62, dGate);
            const innerR = v.radius + (1 - gateBlend) * 0.25 - gateBlend * 0.55;
            const outerR = v.radius + 0.25 + (1 - gateBlend) * 3.20;
            if (dv < outerR) {
              const m = smoothstep(innerR, outerR, dv);
              if (m < roadMask) roadMask = m;
            }
          }
        }
        if (roadMask > 0.004) {
          // 리본의 닳은 가장자리 아래로 풀빛이 비치게 하고, 길 바깥에 균일한 황토 띠가 남지 않게 한다.
          const edge = roadInfo.dist / roadRibbonHalfWidth(roadInfo.halfWidth);
          const undercoat = 1 - smoothstep(0.38, 0.90 + patch * 0.12, edge);
          const isPlazaCore = Math.hypot(vx, vz + 1.6) < 5.0;
          tmpCol.lerp(isPlazaCore ? cCobble : cPath, undercoat * roadMask * 0.88);
        }
      }

      // 사령관별 마을 테라스 바닥 승격 (실효 테마 + 종합 발전도 연동 · 일반 테마는 울타리 boundaryR=v.radius-0.15 안쪽으로 정합)
      if (!isInBrookChannel(vx, vz, 0.2)) {
        for (let vi = 0; vi < villages.length; vi += 1) {
          const v = villages[vi]!;
          const dxV = vx - v.x;
          const dzV = vz - v.z;
          const maxVR = v.radius + 2.6;
          if (dxV * dxV + dzV * dzV >= maxVR * maxVR) continue;
          const theme = villageThemes[vi]!;
          const dv = Math.sqrt(dxV * dxV + dzV * dzV);
          if (theme === "snow") {
            const outerR = v.radius + 2.6;
            if (dv < outerR) {
              const coreW = 1 - smoothstep(v.radius - 0.6, v.radius + 1.1, dv);
              const rimW = 1 - smoothstep(v.radius - 0.2, outerR, dv);
              tmpCol.lerp(cSnowRim, rimW * 0.72);
              tmpCol.lerp(cSnowFloor, coreW * 0.86);
              break;
            }
          } else if (villageStonePaved[vi] && dv < v.radius + 1.35) {
            // 석재 포장 광장(Tier 3 이상·citadel): 성벽 안쪽은 균일한 석재 기단 색조를 유지하고 바깥 잔디·길 경계만 부드럽게 블렌딩
            const vw = 1 - smoothstep(v.radius - 0.25, v.radius + 1.25, dv);
            if (vw > 0.004) {
              const floorColor =
                theme === "citadel" ? cCitadelFloor
                  : theme === "sakura" ? cSakuraFloor
                    : theme === "autumn" ? cAutumnFloor
                      : cCourtyard;
              const strength =
                theme === "citadel" ? 0.56
                  : theme === "autumn" ? 0.54
                    : theme === "sakura" ? 0.52
                      : 0.54;
              tmpCol.lerp(floorColor, vw * strength);
            }
            break;
          } else if (dv < v.radius + 0.45) {
            const ang = Math.atan2(vz - v.z, vx - v.x);
            const edgeWave =
              Math.sin(ang * 5.0 + v.x * 0.7) * 0.44
              + Math.cos(ang * 3.0 - v.z * 0.6) * 0.36;
            const innerEdge = v.radius - 2.65 + edgeWave;
            const outerEdge = v.radius + 0.15 + edgeWave;
            const vw = 1 - smoothstep(innerEdge, outerEdge, dv);
            if (vw > 0.004) {
              const floorColor =
                theme === "citadel" ? cCitadelFloor
                  : theme === "sakura" ? cSakuraFloor
                    : theme === "autumn" ? cAutumnFloor
                      : v.overallTier >= 4 ? cCourtyard
                        : v.overallTier === 3 ? cCobble
                          : v.overallTier === 2 ? cGravel
                            : cPath;
              const strength =
                theme === "citadel" ? 0.42
                  : theme === "autumn" ? 0.44
                    : theme === "sakura" ? 0.40
                      : v.overallTier >= 4 ? 0.40 : v.overallTier === 3 ? 0.36 : v.overallTier === 2 ? 0.34 : 0.30;
              const pebbleVar =
                (Math.sin(vx * 0.65 + vz * 0.48) * Math.cos(vx * 0.42 - vz * 0.74)) * 0.5 + 0.5;
              const radialCore = 1 - smoothstep(1.8, v.radius - 1.2, dv);
              const blendedStrength = vw * strength * (0.80 + radialCore * 0.20) * (0.90 + pebbleVar * 0.12);
              tmpCol.lerp(floorColor, Math.min(0.76, blendedStrength));
              tmpCol.lerp(cVillageWarmTint, vw * pebbleVar * 0.10);
            }
            break;
          }
        }
      }

      // 시냇물 수로 주변 촉촉한 잔자갈·모래톱 수변 블렌딩
      if (Math.abs(vx) < BROOK_SPAN_HALF_X + 2) {
        const bp = brookProfile(vx);
        const bd = Math.abs(vz - bp.centerZ);
        if (bd < bp.halfWidth + 2.6 && vy < 0.34) {
          const sandW = 1 - smoothstep(-0.08, 0.34, vy);
          const wetW = 1 - smoothstep(-0.24, 0.08, vy);
          tmpCol.lerp(cBank, sandW * 0.84);
          tmpCol.lerp(cBankWet, wetW * 0.62);
        }
      }

      // 176m 외곽 언덕: 기슭 그늘·중턱 초원 사면·상부 햇살 능선으로 전체 고도(0..72m)를 3단 변주
      const rDist = Math.hypot(vx, vz);
      if (rDist > WORLD_PLAY_RADIUS - 4) {
        const hillT = smoothstep(WORLD_PLAY_RADIUS - 4, WORLD_RIM_COLOR_END_RADIUS, rDist);
        const slopeWave = Math.sin(vx * 0.026 + Math.cos(vz * 0.024) * 1.6) * 0.5 + 0.5;
        const crestFactor = smoothstep(10.0, 58.0, vy);
        const hollowFactor = 1 - smoothstep(1.2, 18.0, vy);
        tmpCol.lerp(cHillSlope, hillT * 0.50);
        tmpCol.lerp(cHillCrest, hillT * crestFactor * (0.30 + slopeWave * 0.24));
        tmpCol.lerp(cHillHollow, hillT * hollowFactor * 0.34);
        const farMistT = smoothstep(WORLD_RIM_MIST_START_RADIUS, WORLD_RIM_MIST_END_RADIUS, rDist);
        tmpCol.lerp(cHillMist, farMistT * 0.28);
      }

      regionField.tint(vx, vz, vy, tmpCol, regionTintScratch);

      terrainColorAttr.setXYZ(i, tmpCol.r, tmpCol.g, tmpCol.b);
    }
    posAttr.needsUpdate = true;
    terrainColorAttr.needsUpdate = true;
    terrainGeo.computeVertexNormals();

    // 3. InstancedBucketBuilder로 모든 정적 건물·마을·구역·자연물 배칭 (오솔길 리본은 가로등 앵커 수집 직후 생성)
    const bucketBuilder = createInstancedBucketBuilder();

    buildGrandGuildHall(bucketBuilder, worldEpochGroup);
    buildPlazaCommons(bucketBuilder, worldEpochGroup);
    buildOuterHilltopLandmarks(bucketBuilder, worldEpochGroup);
    buildFishingSpotMarkers(bucketBuilder, worldEpochGroup);
    buildBrookBridgesAndFlora(bucketBuilder);

    for (const v of villages) {
      buildVillage(bucketBuilder, worldEpochGroup, v);
    }
    for (const zSpec of zones) {
      if (zSpec.kind === "village" || zSpec.kind === "plaza" || zSpec.kind === "outpost") continue;
      buildZoneStructures(bucketBuilder, worldEpochGroup, zSpec);
    }

    // 4. 광장 및 초원 외곽 풍경림 · 울타리 · 길가 가로등 · 갈림길 이정표 · 초원 쉼터 배치
    // 중앙 광장 대표 가로등 4기 (넓힌 광장·우체통·원탁·연못 여유 확보)
    addHangingStreetlamp(bucketBuilder, -6.2, -5.8, 0.4, true);
    addHangingStreetlamp(bucketBuilder, 5.8, -6.4, -0.4, true);
    addHangingStreetlamp(bucketBuilder, 8.6, 5.2, -0.8, true);
    addHangingStreetlamp(bucketBuilder, -9.2, 5.8, 0.8, true);

    // 4a-1. 34~60m 장거리 마을 간 오솔길 양옆 길가 가로등 + 낮은 시골 울타리 + 정문 앞 디딤돌 (0 추가 draw call)
    for (let si = 0; si < roadSegments.length; si += 1) {
      const seg = roadSegments[si]!;
      if (!seg.isMainRoad) continue;
      const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
      if (segLen < 18) continue;
      const stops: readonly number[] = segLen >= 38 ? [0.27, 0.53, 0.77] : [0.35, 0.67];
      for (let k = 0; k < stops.length; k += 1) {
        const pt = sampleRoadPoint(seg, stops[k]!);
        const side = (si + k) % 2 === 0 ? 1 : -1;
        const offset = seg.width + 1.15;
        const lx = pt.x + pt.perpX * offset * side;
        const lz = pt.z + pt.perpZ * offset * side;
        const ly = getTerrainBaseHeight(lx, lz);
        if (ly < 0.16 || isInBrookChannel(lx, lz, 1.4)) continue;
        if (Math.hypot(lx, lz) < 15.5 || Math.hypot(lx, lz) > WORLD_PLAY_RADIUS - 3.5) continue;
        if (zones.some((z) => z.kind !== "plaza" && Math.hypot(lx - z.x, lz - z.z) < z.radius + 2.0)) continue;
        if (villages.some((v) => Math.hypot(lx - v.x, lz - v.z) < v.radius + 2.2)) continue;
        if (streetlampAnchors.some((a) => Math.hypot(lx - a.x, lz - a.z) < 9.2)) continue;
        const armYaw = Math.atan2(-pt.perpX * side, -pt.perpZ * side);
        addHangingStreetlamp(bucketBuilder, lx, lz, armYaw, true);
      }

      // 긴 오솔길 중간 굽이에 소박한 목장 울타리(4기둥) — 도로 침범 시 반대편 1회 재시도 후 불가 시 생략
      if (segLen >= 24) {
        const midT = 0.44 + (si % 3) * 0.08;
        const fSide = si % 2 === 0 ? -1 : 1;
        const fSpanT = Math.min(0.14, 3.6 / segLen);
        const pA = sampleRoadFrame(seg, Math.max(0.15, midT - fSpanT));
        const pB = sampleRoadFrame(seg, Math.min(0.85, midT + fSpanT));
        const fOff = roadRibbonHalfWidth(seg.width) + 1.15;
        for (const side of [fSide, -fSide]) {
          const fax = pA.x + pA.nx * fOff * side;
          const faz = pA.z + pA.nz * fOff * side;
          const fbx = pB.x + pB.nx * fOff * side;
          const fbz = pB.z + pB.nz * fOff * side;
          const fmx = (fax + fbx) * 0.5;
          const fmz = (faz + fbz) * 0.5;
          const fenceClear =
            !isInBrookChannel(fax, faz, 1.6)
            && !isInBrookChannel(fbx, fbz, 1.6)
            && !isInBrookChannel(fmx, fmz, 1.6)
            && Math.hypot(fmx, fmz) > 17.5
            && Math.hypot(fmx, fmz) < WORLD_PLAY_RADIUS - 4.0
            && !zones.some((z) => z.kind !== "plaza" && Math.hypot(fmx - z.x, fmz - z.z) < z.radius + 3.2)
            && !villages.some((v) => Math.hypot(fmx - v.x, fmz - v.z) < v.radius + 3.5);
          if (fenceClear && addFenceRun(bucketBuilder, fax, faz, fbx, fbz, 4)) {
            break;
          }
        }
      }
    }

    // 4a-1b. 저티어(석재 미포장) 마을 정문 앞마당 웰컴 디딤돌 (진입 흙길 한가운데 고립 디딤돌 방지 · 정문 아치에 직결)
    const gateWelcomePalette = [0xd5cbb8, 0xc8bfa9, 0xbeb5a3];
    for (let vi = 0; vi < villages.length; vi += 1) {
      const v = villages[vi]!;
      if (isStonePavedVillage(v)) continue;
      const gCos = Math.cos(v.gateAngle);
      const gSin = Math.sin(v.gateAngle);
      const latX = -gSin;
      const latZ = gCos;
      for (let si = 0; si < 3; si += 1) {
        const distFromCenter = v.radius + 0.72 + si * 0.82;
        const latOff = (si % 2 === 0 ? 1 : -1) * 0.16;
        const sx = v.x + gCos * distFromCenter + latX * latOff;
        const sz = v.z + gSin * distFromCenter + latZ * latOff;
        if (isInBrookChannel(sx, sz, 1.4)) continue;
        const sy = getTerrainBaseHeight(sx, sz);
        if (sy < 0.14) continue;
        const diam = 0.62 - si * 0.05;
        const rotY = hash2(sx, sz) * Math.PI;
        bucketBuilder.addCylinder(
          si === 1 ? matStoneDark : matStone,
          [sx, sy + 0.024, sz],
          [diam, 0.034, diam * 0.84],
          [0, rotY, 0],
          { color: gateWelcomePalette[si % gateWelcomePalette.length], receiveShadow: true },
        );
      }
    }

    // 4a-2. 주요 갈림길 나무 방향 이정표
    const crossroadSigns: readonly [number, number, number][] = [
      [3.2, -17.8, 0.18],
      [-17.8, -14.5, -0.52],
      [eastSouth.x + 2.8, eastSouth.z + 2.8, 2.85],
      [westSouth.x - 2.8, westSouth.z + 2.6, -2.75],
      [1.2, -46.0, 0.08],
      [-52.0, -7.5, -1.15],
      [54.0, -8.0, 1.15],
      [-98.0, -24.0, -0.95],
      [98.0, -24.0, 0.95],
      [0.0, 74.0, 3.14],
    ];
    for (const [sx, sz, syaw] of crossroadSigns) {
      const sy = getTerrainBaseHeight(sx, sz);
      if (sy < 0.18 || isInBrookChannel(sx, sz, 1.6)) continue;
      if (zones.some((z) => z.kind !== "plaza" && Math.hypot(sx - z.x, sz - z.z) < z.radius + 2.0)) continue;
      if (villages.some((v) => Math.hypot(sx - v.x, sz - v.z) < v.radius + 2.4)) continue;
      const rd = minRoadDistance(sx, sz);
      if (rd.dist < rd.halfWidth + 0.65) continue;
      addWoodenSignpost(bucketBuilder, worldEpochGroup, sx, sz, syaw, false);
    }

    // 나무·덤불 겹침 방지 트래커 + 들꽃 군락 앵커 풀
    const placedTrees: { readonly x: number; readonly z: number }[] = [];
    const gladeFlowerAnchors: { readonly x: number; readonly z: number; readonly count: number; readonly minR: number; readonly spread: number }[] = [];
    const tryAddMeadowTree = (
      tx: number,
      tz: number,
      sc: number,
      kind: "oak" | "pine" | "blossom" | "birch" | "cypress" | "willow",
      minRoadClear = 1.85,
      minTreeSpacing = 2.65,
    ): boolean => {
      const rCenter = Math.hypot(tx, tz);
      if (rCenter < 16.5 || rCenter > WORLD_PLAY_RADIUS - 1.5) return false;
      if (isInBrookChannel(tx, tz, 1.85)) return false;
      const gy = getTerrainBaseHeight(tx, tz);
      if (gy < 0.16) return false;
      if (zones.some((z) => z.kind !== "plaza" && Math.hypot(tx - z.x, tz - z.z) < z.radius + 2.5)) return false;
      if (villages.some((v) => Math.hypot(tx - v.x, tz - v.z) < v.radius + 2.7)) return false;
      // 모든 사령관 마을 정문·착지 후방 카메라 시야 회랑 내 수목 배치 차단
      if (isInVillageEntranceSightCorridor(tx, tz)) return false;
      const rd = minRoadDistance(tx, tz);
      if (rd.dist < rd.halfWidth + minRoadClear) return false;
      if (placedTrees.some((p) => Math.hypot(tx - p.x, tz - p.z) < minTreeSpacing)) return false;
      // 가을 단풍 마을 인근에 배치되는 벚나무는 자동으로 가을 단풍수로 조화 통일
      const resolvedKind =
        kind === "blossom"
          && villages.some((v) => v.biome === "autumn" && Math.hypot(tx - v.x, tz - v.z) < v.radius + 6.5)
          ? "autumn"
          : kind;
      addTree(bucketBuilder, worldEpochGroup, tx, tz, sc, resolvedKind, true);
      placedTrees.push({ x: tx, z: tz });
      return true;
    };

    // 4a-3. 외곽 초원 전원 풍차 언덕 4곳 (176m 확장 언덕 포인트)
    const hillWindmillCandidates: readonly [number, number, number][] = [
      [-86.0, -104.0, 0.55],
      [92.0, 56.0, -2.15],
      [-96.0, 62.0, 2.25],
      [88.0, -102.0, -0.55],
      [-132.0, -34.0, 1.20],
      [134.0, -28.0, -1.20],
    ];
    let placedHillWindmills = 0;
    const hasCustomWindmillModel = assetRegistry.hasCustomModel("windmill");
    for (const [wx, wz, wyaw] of hillWindmillCandidates) {
      if (placedHillWindmills >= 4) break;
      if (isInBrookChannel(wx, wz, 5.0)) continue;
      if (zones.some((z) => z.kind !== "plaza" && Math.hypot(wx - z.x, wz - z.z) < z.radius + 5.2)) continue;
      if (villages.some((v) => Math.hypot(wx - v.x, wz - v.z) < v.radius + 5.8)) continue;
      const rd = minRoadDistance(wx, wz);
      if (rd.dist < rd.halfWidth + 4.0) continue;
      const wgy = getTerrainBaseHeight(wx, wz);
      if (wgy < 0.20) continue;

      if (hasCustomWindmillModel) {
        const hillMill = new Group();
        hillMill.position.set(wx, wgy, wz);
        hillMill.rotation.y = wyaw;
        assetRegistry.mountSlot({
          slot: "windmill",
          container: hillMill,
          targetHeight: 5.85,
          mountFallback: () => {},
          onMounted: (inst) => {
            if (inst.bladePivot) customBladePivots.push(inst.bladePivot);
          },
        });
        worldEpochGroup.add(hillMill);
      } else {
        bucketBuilder.withFrame(wx, wgy, wz, wyaw, 0.92, () => {
          bucketBuilder.addCylinder(matStone, [0, 0.47, 0], [2.65, 0.95, 2.65], undefined, { tapered: true, castShadow: true, receiveShadow: true });
          bucketBuilder.addCylinder(matPlasterWarm, [0, 2.42, 0], [2.20, 3.05, 2.20], undefined, { tapered: true, castShadow: true, receiveShadow: true });
          bucketBuilder.addCone(matRoofBase, [0, 4.65, 0], [2.32, 1.48, 2.32], undefined, { color: TONE_ROOF_HEX.amber, castShadow: true });
          bucketBuilder.addSphere(matBrass, [0, 5.42, 0], [0.22, 0.30, 0.22]);
        });
      }
      addContactShadow(bucketBuilder, wx, wz, 2.1, 2.1);
      addGrassClearZone(wx, wz, 2.5);
      addCameraOccluder(wx, wz, 1.65, 6.0);
      colliders.push({ x: wx, z: wz, r: 1.55 });
      // 풍차 주변 전원 목장 울타리 + 벤치 + 화단 + 소나무/벚나무
      const cY = Math.cos(wyaw);
      const sY = Math.sin(wyaw);
      addFenceRun(bucketBuilder, wx - cY * 3.8 - sY * 2.4, wz + sY * 3.8 - cY * 2.4, wx + cY * 3.8 - sY * 2.4, wz - sY * 3.8 - cY * 2.4, 5);
      addWoodenBench(bucketBuilder, wx + sY * 2.8, wz + cY * 2.8, wyaw);
      {
        const fbX = wx + cY * 2.6 + sY * 1.4;
        const fbZ = wz - sY * 2.6 + cY * 1.4;
        addStorybookFlowerbed(bucketBuilder, fbX, fbZ, wyaw, 1.02, false);
        addContactShadow(bucketBuilder, fbX, fbZ, 0.92, 0.92);
        addGrassClearZone(fbX, fbZ, 1.2);
      }
      tryAddMeadowTree(wx - cY * 4.4, wz + sY * 4.4, 1.26, placedHillWindmills === 0 ? "blossom" : "oak", 1.8, 2.6);
      tryAddMeadowTree(wx + cY * 4.6 - sY * 1.6, wz - sY * 4.6 - cY * 1.6, 1.32, "pine", 1.8, 2.6);
      gladeFlowerAnchors.push({ x: wx, z: wz, count: 28, minR: 2.8, spread: 4.5 });
      placedHillWindmills += 1;
    }

    // 4a-4. 마을 사이 넓은 공터 우물 쉼터 & 피크닉 정원 14곳 (176m 전역 내·중·외곽 분산)
    const meadowGlades: readonly [number, number, "oak" | "blossom", number, boolean][] = [
      [-28.0, -22.0, "blossom", 0.55, true],
      [29.0, -22.5, "oak", -0.60, false],
      [31.0, 36.0, "blossom", -2.35, true],
      [-31.0, 35.0, "oak", 2.35, false],
      [-68.0, -38.0, "blossom", 0.85, false],
      [70.0, -38.0, "oak", -0.85, true],
      [0.0, -38.0, "blossom", 0.0, false],
      [-28.0, 74.0, "blossom", 2.65, false],
      [29.0, 76.0, "oak", -2.65, true],
      [-104.0, -18.0, "oak", 1.15, false],
      [106.0, -16.0, "blossom", -1.15, true],
      [-86.0, 78.0, "blossom", 2.15, false],
      [88.0, 76.0, "oak", -2.15, false],
      [0.0, -112.0, "blossom", 0.15, true],
      [-74.0, -114.0, "oak", 0.65, false],
      [76.0, -112.0, "blossom", -0.65, false],
      [0.0, 122.0, "oak", 3.14, true],
    ];
    const hasCustomWell = assetRegistry.hasCustomModel("well");
    let placedGlades = 0;
    for (const [gx, gz, treeKind, faceYaw, withWell] of meadowGlades) {
      if (placedGlades >= 14) break;
      const gy = getTerrainBaseHeight(gx, gz);
      if (gy < 0.20 || isInBrookChannel(gx, gz, 3.6)) continue;
      if (zones.some((z) => z.kind !== "plaza" && Math.hypot(gx - z.x, gz - z.z) < z.radius + 3.8)) continue;
      if (villages.some((v) => Math.hypot(gx - v.x, gz - v.z) < v.radius + 4.2)) continue;
      const rd = minRoadDistance(gx, gz);
      if (rd.dist < rd.halfWidth + 3.0) continue;

      if (withWell) {
        if (hasCustomWell) {
          const wellGrp = new Group();
          wellGrp.position.set(gx, gy, gz);
          wellGrp.rotation.y = faceYaw;
          assetRegistry.mountSlot({ slot: "well", container: wellGrp, targetHeight: 2.35, onMounted: bindWellWater, mountFallback: () => {} });
          worldEpochGroup.add(wellGrp);
        } else {
          bucketBuilder.withFrame(gx, gy, gz, faceYaw, 0.92, () => {
            bucketBuilder.addCylinder(matStoneDark, [0, 0.09, 0], [1.80, 0.18, 1.80], undefined, { tapered: true, receiveShadow: true });
            bucketBuilder.addCylinder(matStone, [0, 0.44, 0], [1.46, 0.68, 1.46], undefined, { castShadow: true, receiveShadow: true });
            bucketBuilder.addCylinder(matWaterTile, [0, 0.66, 0], [1.16, 0.26, 1.16]);
            bucketBuilder.addPitchedRoof(matRoofBase, matPlaster, matTimber, {
              y: 1.72,
              width: 1.58,
              height: 0.60,
              depth: 1.20,
              roofColor: TONE_ROOF_HEX.cerulean,
              includeGableWall: false,
              castShadow: true,
            });
          });
        }
        addContactShadow(bucketBuilder, gx, gz, 1.30, 1.30);
        addGrassClearZone(gx, gz, 1.55);
        colliders.push({ x: gx, z: gz, r: 0.96 });
        tryAddMeadowTree(gx - Math.cos(faceYaw) * 2.8, gz + Math.sin(faceYaw) * 2.8, 1.18, treeKind, 1.6, 2.5);
        addWoodenBench(bucketBuilder, gx + Math.sin(faceYaw) * 2.2, gz + Math.cos(faceYaw) * 2.2, faceYaw);
        addHangingStreetlamp(bucketBuilder, gx + Math.cos(faceYaw) * 2.3, gz - Math.sin(faceYaw) * 2.3, faceYaw - 1.2, true);
      } else {
        tryAddMeadowTree(gx, gz, 1.20, treeKind, 1.6, 2.5);
        addWoodenBench(bucketBuilder, gx + Math.sin(faceYaw) * 1.95, gz + Math.cos(faceYaw) * 1.95, faceYaw);
        addBushAndRockCluster(bucketBuilder, gx - Math.cos(faceYaw) * 2.05, gz + Math.sin(faceYaw) * 2.05, 0.96);
        if (placedGlades % 2 === 0) {
          addHangingStreetlamp(bucketBuilder, gx - Math.sin(faceYaw) * 2.2, gz - Math.cos(faceYaw) * 2.2, faceYaw + Math.PI, true);
        }
      }

      const bedX = gx + Math.cos(faceYaw) * 2.15;
      const bedZ = gz - Math.sin(faceYaw) * 2.15;
      const bedY = getTerrainBaseHeight(bedX, bedZ);
      if (bedY >= 0.16 && !withWell) {
        addStorybookFlowerbed(bucketBuilder, bedX, bedZ, faceYaw + 0.4, 0.96, treeKind === "blossom");
        addContactShadow(bucketBuilder, bedX, bedZ, 0.90, 0.90);
        addGrassClearZone(bedX, bedZ, 1.15);
      }
      gladeFlowerAnchors.push({ x: gx, z: gz, count: 22, minR: 2.3, spread: 3.4 });
      placedGlades += 1;
    }

    // 4a-5. 강변 수양버들·벚꽃·참나무·소나무 산책 풍경 (±BROOK_SPAN_HALF_X 시냇물 양안 전역 유기 분포)
    const riversideTreeKinds: readonly ("willow" | "blossom" | "oak" | "birch" | "pine")[] = [
      "willow",
      "blossom",
      "oak",
      "willow",
      "birch",
      "pine",
    ];
    const riverMaxX = Math.max(80, BROOK_SPAN_HALF_X - 6);
    for (let rx = -riverMaxX, rIdx = 0; rx <= riverMaxX; rx += 9.2, rIdx += 1) {
      const jitterX = rx + (hash2(rx * 1.1, rIdx) - 0.5) * 3.4;
      if (BRIDGES.some((br) => Math.abs(jitterX - br.x) < 4.8)) continue;
      const bankSide = rIdx % 2 === 0 ? -1 : 1;
      const kind = riversideTreeKinds[rIdx % riversideTreeKinds.length]!;
      const bp = brookProfile(jitterX);
      const tx = jitterX + (hash2(jitterX, bankSide) - 0.5) * 1.4;
      const tz = bp.centerZ + bankSide * (bp.halfWidth + 2.5 + hash2(bankSide, jitterX) * 2.0);
      const sc = 1.04 + hash2(tx, tz) * 0.42;
      if (tryAddMeadowTree(tx, tz, sc, kind, 1.7, 2.8)) {
        const bx = tx + (hash2(tz, tx) - 0.5) * 2.4;
        const bz = tz + bankSide * 1.35;
        if (!isInBrookChannel(bx, bz, 1.2) && minRoadDistance(bx, bz).dist > 2.4) {
          addBushAndRockCluster(bucketBuilder, bx, bz, 0.88 + hash2(bx, bz) * 0.30);
        }
        gladeFlowerAnchors.push({ x: tx, z: tz, count: 10, minR: 1.5, spread: 2.5 });
      }
    }

    // 4a-6. 넓힌 중앙 광장 외곽 시그니처 풍경림 (파고라·가로등·목책 울타리·시야 완전 이격)
    const plazaTrees: readonly [number, number, number, "oak" | "pine" | "blossom" | "birch" | "cypress"][] = [
      [-16.4, -13.6, 1.22, "oak"],
      [-17.8, 3.6, 1.12, "birch"],
      [-13.4, 8.2, 1.12, "blossom"],
      [17.6, -14.2, 1.18, "cypress"],
      [18.6, 2.8, 1.06, "birch"],
      [16.8, -1.6, 1.08, "blossom"],
      [-19.5, -24.5, 1.26, "cypress"],
      [19.5, -24.5, 1.24, "oak"],
    ];
    for (const [tx, tz, sc, kind] of plazaTrees) {
      const overlapsZone = zones.some((z) => z.kind !== "plaza" && Math.hypot(tx - z.x, tz - z.z) < z.radius + 2.4);
      const overlapsVillage = villages.some((v) => Math.hypot(tx - v.x, tz - v.z) < v.radius + 2.6);
      const rd = minRoadDistance(tx, tz);
      if (overlapsZone || overlapsVillage || isInVillageEntranceSightCorridor(tx, tz) || rd.dist < rd.halfWidth + 1.55) continue;
      addTree(bucketBuilder, worldEpochGroup, tx, tz, sc, kind);
      placedTrees.push({ x: tx, z: tz });
    }

    // 4a-7. 176m 대초원 다층 자연 숲 군락 (내곽·중곽·외곽·산기슭 전역 68개 군락, 자작·측백 포함 5수종 유기 배치)
    type GroveTreeKind = "oak" | "pine" | "blossom" | "birch" | "cypress";
    const forestGroves: {
      readonly x: number;
      readonly z: number;
      readonly radius: number;
      readonly count: number;
      readonly primary: GroveTreeKind;
      readonly secondary: GroveTreeKind;
    }[] = [
      // 내곽 광장~1링 마을 사이 공원형 풍경림 (r = 22..44m 빈 초원 쐐기 보강 — 비행·지상 시야 풍성함 핵심)
      { x: -18.0, z: -31.0, radius: 6.2, count: 4, primary: "birch", secondary: "blossom" },
      { x: 18.0, z: -31.0, radius: 6.2, count: 4, primary: "oak", secondary: "blossom" },
      { x: -33.0, z: -17.0, radius: 6.8, count: 5, primary: "pine", secondary: "birch" },
      { x: 33.0, z: -17.0, radius: 6.8, count: 5, primary: "cypress", secondary: "oak" },
      { x: -31.0, z: 23.0, radius: 6.5, count: 4, primary: "blossom", secondary: "birch" },
      { x: 31.0, z: 23.0, radius: 6.5, count: 4, primary: "oak", secondary: "blossom" },
      { x: -16.0, z: 35.0, radius: 6.4, count: 4, primary: "birch", secondary: "oak" },
      { x: 16.0, z: 35.0, radius: 6.4, count: 4, primary: "blossom", secondary: "cypress" },
      { x: -42.0, z: -3.0, radius: 7.0, count: 5, primary: "oak", secondary: "pine" },
      { x: 42.0, z: -3.0, radius: 7.0, count: 5, primary: "birch", secondary: "cypress" },
      { x: -24.0, z: -22.0, radius: 5.5, count: 3, primary: "blossom", secondary: "oak" },
      { x: 24.0, z: -22.0, radius: 5.5, count: 3, primary: "cypress", secondary: "birch" },
      { x: -22.0, z: 28.0, radius: 5.8, count: 3, primary: "pine", secondary: "blossom" },
      { x: 22.0, z: 28.0, radius: 5.8, count: 3, primary: "oak", secondary: "birch" },
      // 1링 마을 사이 풍경림 (r = 46..68m)
      { x: -26.0, z: -42.0, radius: 7.5, count: 5, primary: "birch", secondary: "oak" },
      { x: 28.0, z: -41.0, radius: 7.5, count: 5, primary: "oak", secondary: "cypress" },
      { x: -58.0, z: -18.0, radius: 8.0, count: 6, primary: "pine", secondary: "birch" },
      { x: 60.0, z: -19.0, radius: 8.0, count: 6, primary: "cypress", secondary: "oak" },
      { x: -54.0, z: 32.0, radius: 8.2, count: 6, primary: "birch", secondary: "blossom" },
      { x: 56.0, z: 34.0, radius: 8.2, count: 6, primary: "blossom", secondary: "oak" },
      { x: -24.0, z: 58.0, radius: 7.8, count: 5, primary: "blossom", secondary: "birch" },
      { x: 26.0, z: 59.0, radius: 7.8, count: 5, primary: "oak", secondary: "cypress" },
      { x: -56.0, z: -56.0, radius: 8.2, count: 6, primary: "pine", secondary: "oak" },
      { x: 58.0, z: -55.0, radius: 8.2, count: 6, primary: "cypress", secondary: "blossom" },
      { x: 0.0, z: -66.0, radius: 8.5, count: 6, primary: "birch", secondary: "pine" },
      { x: 0.0, z: 46.0, radius: 7.5, count: 5, primary: "blossom", secondary: "oak" },
    ];
    // 중·외곽 마을 사이 숲 군락(r = 88..134m) + 최외곽 산기슭 울창한 숲 띠(r = 144..168m) — 황금각 위상 분산으로 반복 패턴 차단
    const groveSpecies: readonly [GroveTreeKind, GroveTreeKind][] = [
      ["pine", "birch"],
      ["oak", "cypress"],
      ["birch", "blossom"],
      ["cypress", "pine"],
      ["blossom", "oak"],
      ["pine", "oak"],
    ];
    const midOuterCount = 34;
    for (let mi = 0; mi < midOuterCount; mi += 1) {
      const baseAng = (mi / midOuterCount) * Math.PI * 2 + 0.14;
      const ang = baseAng + (hash2(mi * 3.7, 11.1) - 0.5) * 0.18;
      const rad = WORLD_MID_GROVE_MIN_RADIUS + hash2(mi * 5.3, 7.9) * WORLD_MID_GROVE_SPAN;
      const [primary, secondary] = groveSpecies[mi % groveSpecies.length]!;
      forestGroves.push({
        x: Math.cos(ang) * rad,
        z: Math.sin(ang) * rad,
        radius: 8.5 + hash2(mi * 2.1, 4.7) * 3.8,
        count: 5 + (mi % 3),
        primary,
        secondary,
      });
    }
    // 북·서·남·동 최외곽 중경 빈 초원(r = 128..156m) 전용 보강 소군락 12개
    const outerFillGroves: readonly [number, number, GroveTreeKind, GroveTreeKind][] = [
      [-14.0, -142.0, "birch", "pine"],
      [18.0, -144.0, "cypress", "oak"],
      [-42.0, -138.0, "pine", "birch"],
      [44.0, -136.0, "oak", "blossom"],
      [-142.0, -18.0, "birch", "cypress"],
      [-144.0, 22.0, "oak", "pine"],
      [-132.0, -44.0, "pine", "oak"],
      [-136.0, 48.0, "blossom", "birch"],
      [142.0, -20.0, "cypress", "oak"],
      [140.0, 26.0, "birch", "blossom"],
      [-24.0, 142.0, "oak", "birch"],
      [28.0, 144.0, "cypress", "blossom"],
    ];
    for (const [fx, fz, pKind, sKind] of outerFillGroves) {
      forestGroves.push({ x: fx, z: fz, radius: 9.2, count: 6, primary: pKind, secondary: sKind });
    }
    const foothillCount = WORLD_FOOTHILL_GROVE_COUNT;
    for (let fi = 0; fi < foothillCount; fi += 1) {
      const baseAng = (fi / foothillCount) * Math.PI * 2 + 0.07;
      const ang = baseAng + (hash2(fi * 4.9, 17.3) - 0.5) * 0.16;
      const rad = WORLD_FOOTHILL_GROVE_MIN_RADIUS + hash2(fi * 6.1, 13.7) * 21.0;
      const [primary, secondary] = groveSpecies[(fi + 2) % groveSpecies.length]!;
      forestGroves.push({
        x: Math.cos(ang) * rad,
        z: Math.sin(ang) * rad,
        radius: 9.5 + hash2(fi * 3.3, 8.9) * 4.0,
        count: 6 + (fi % 3),
        primary,
        secondary,
      });
    }
    // 소품 간 상호 접촉/겹침 방지 트래커 (파고라·바위·고목·아치·이정표·건초·고사리)
    const placedMicroProps: { readonly x: number; readonly z: number; readonly r: number }[] = [];
    const hasPropOverlap = (px: number, pz: number, r: number): boolean =>
      placedMicroProps.some((p) => Math.hypot(px - p.x, pz - p.z) < p.r + r)
      || streetlampAnchors.some((a) => Math.hypot(px - a.x, pz - a.z) < r + 1.6);
    for (let gi = 0; gi < forestGroves.length; gi += 1) {
      const g = forestGroves[gi]!;
      let planted = 0;
      for (let ti = 0; ti < g.count; ti += 1) {
        const ang = (ti / g.count) * Math.PI * 2 + hash2(g.x + ti * 3.1, g.z) * 0.9;
        const rad = ti === 0 ? hash2(g.x, g.z) * 1.6 : (0.36 + hash2(g.z + ti * 2.3, g.x) * 0.64) * g.radius;
        const tx = g.x + Math.cos(ang) * rad;
        const tz = g.z + Math.sin(ang) * rad;
        const sc = 1.02 + hash2(tx * 1.3, tz * 1.7) * 0.58;
        const kind = ti % 3 === 1 ? g.secondary : g.primary;
        if (tryAddMeadowTree(tx, tz, sc, kind, 1.9, 2.85)) {
          planted += 1;
        }
      }
      if (planted > 0) {
        forestAudioAnchors.push({ x: g.x, z: g.z });
        // 숲 아래 하층 덤불·이끼 바위 2~3기 + 들꽃 링
        const bushCount = Math.min(3, 1 + Math.floor(planted / 2));
        for (let bi = 0; bi < bushCount; bi += 1) {
          const bang = (bi / bushCount) * Math.PI * 2 + hash2(g.z, g.x + bi) * 1.4;
          const brad = 1.8 + hash2(g.x + bi, g.z) * (g.radius * 0.72);
          const bx = g.x + Math.cos(bang) * brad;
          const bz = g.z + Math.sin(bang) * brad;
          if (
            !isInBrookChannel(bx, bz, 1.5)
            && Math.hypot(bx, bz) < WORLD_PLAY_RADIUS - 2.0
            && !zones.some((z) => z.kind !== "plaza" && Math.hypot(bx - z.x, bz - z.z) < z.radius + 1.8)
            && !villages.some((v) => Math.hypot(bx - v.x, bz - v.z) < v.radius + 2.0)
            && minRoadDistance(bx, bz).dist > 2.4
            && !hasPropOverlap(bx, bz, 0.9)
          ) {
            addBushAndRockCluster(bucketBuilder, bx, bz, 0.88 + hash2(bx, bz) * 0.36);
            placedMicroProps.push({ x: bx, z: bz, r: 0.9 });
          }
        }
        if (gi < 64) {
          gladeFlowerAnchors.push({ x: g.x, z: g.z, count: 14, minR: 2.0, spread: g.radius * 0.88 });
        }
        // 4a-7b. 숲속 바닥 이끼 고목(fallen-log.glb) · 이끼 바위(mossy-boulder.glb) · 고사리(fern-cluster.glb)
        if (assetRegistry.hasCustomModel("fallen-log") && gi % 3 === 0) {
          const lang = hash2(g.x, g.z) * Math.PI * 2;
          const lrad = 2.8 + hash2(g.z, g.x) * (g.radius * 0.65);
          const lx = g.x + Math.cos(lang) * lrad;
          const lz = g.z + Math.sin(lang) * lrad;
          const ly = getTerrainBaseHeight(lx, lz);
          if (
            ly >= 0.16
            && !isInBrookChannel(lx, lz, 2.0)
            && Math.hypot(lx, lz) < WORLD_PLAY_RADIUS - 3.0
            && !zones.some((z) => z.kind !== "plaza" && Math.hypot(lx - z.x, lz - z.z) < z.radius + 2.2)
            && !villages.some((v) => Math.hypot(lx - v.x, lz - v.z) < v.radius + 2.5)
            && minRoadDistance(lx, lz).dist > 2.8
            && !hasPropOverlap(lx, lz, 2.0)
          ) {
            const lsc = 0.92 + hash2(lx, lz) * 0.34;
            queueInstancedSlot("fallen-log", { x: lx, y: ly - 0.02, z: lz, rotationY: lang + 0.7, scale: lsc });
            addContactShadow(bucketBuilder, lx, lz, 1.35 * lsc, 0.55 * lsc, lang + 0.7);
            addGrassClearZone(lx, lz, 1.35 * lsc);
            placedMicroProps.push({ x: lx, z: lz, r: 2.0 });
          }
        }
        if (assetRegistry.hasCustomModel("mossy-boulder") && gi % 2 === 1) {
          const bang = hash2(g.z * 1.3, g.x) * Math.PI * 2;
          const brad = 3.0 + hash2(g.x * 1.7, g.z) * (g.radius * 0.78);
          const mx = g.x + Math.cos(bang) * brad;
          const mz = g.z + Math.sin(bang) * brad;
          const my = getTerrainBaseHeight(mx, mz);
          if (
            my >= 0.16
            && !isInBrookChannel(mx, mz, 2.0)
            && Math.hypot(mx, mz) < WORLD_PLAY_RADIUS - 2.5
            && !zones.some((z) => z.kind !== "plaza" && Math.hypot(mx - z.x, mz - z.z) < z.radius + 2.2)
            && !villages.some((v) => Math.hypot(mx - v.x, mz - v.z) < v.radius + 2.4)
            && minRoadDistance(mx, mz).dist > 2.6
            && !hasPropOverlap(mx, mz, 1.8)
          ) {
            const msc = 0.88 + hash2(mx, mz) * 0.42;
            queueInstancedSlot("mossy-boulder", { x: mx, y: my - 0.03, z: mz, rotationY: bang, scale: msc });
            addContactShadow(bucketBuilder, mx, mz, 1.05 * msc, 0.85 * msc, bang);
            addGrassClearZone(mx, mz, 1.25 * msc);
            colliders.push({ x: mx, z: mz, r: 0.95 * msc });
            placedMicroProps.push({ x: mx, z: mz, r: 1.8 });
          }
        }
        if (assetRegistry.hasCustomModel("fern-cluster")) {
          for (let fk = 0; fk < 2; fk += 1) {
            const fang = hash2(g.x + fk * 4.3, g.z + 2.1) * Math.PI * 2;
            const frad = 1.6 + hash2(g.z + fk * 5.7, g.x) * (g.radius * 0.82);
            const fx = g.x + Math.cos(fang) * frad;
            const fz = g.z + Math.sin(fang) * frad;
            const fy = getTerrainBaseHeight(fx, fz);
            if (
              fy >= 0.16
              && !isInBrookChannel(fx, fz, 1.5)
              && Math.hypot(fx, fz) < WORLD_PLAY_RADIUS - 2.5
              && !zones.some((z) => z.kind !== "plaza" && Math.hypot(fx - z.x, fz - z.z) < z.radius + 1.8)
              && !villages.some((v) => Math.hypot(fx - v.x, fz - v.z) < v.radius + 2.0)
              && minRoadDistance(fx, fz).dist > 2.1
              && !hasPropOverlap(fx, fz, 0.95)
            ) {
              const fsc = 0.88 + hash2(fx, fz) * 0.44;
              queueInstancedSlot("fern-cluster", { x: fx, y: fy - 0.02, z: fz, rotationY: fang, scale: fsc });
              placedMicroProps.push({ x: fx, z: fz, r: 0.85 });
            }
          }
        }
      }
    }

    // 4a-8. 신규 환경 .glb 구역별 특화 배치 (파고라·마일스톤·들꽃군락·징검다리·산기슭암반·석조아치·건초더미)
    const isClearPropSpot = (px: number, pz: number, clearance: number, allowNearPlaza = false): boolean => {
      const r = Math.hypot(px, pz);
      if (!allowNearPlaza && r < 18.0) return false;
      if (r > WORLD_PLAY_RADIUS - 2.0) return false;
      if (isInBrookChannel(px, pz, clearance)) return false;
      if (getTerrainBaseHeight(px, pz) < 0.16) return false;
      if (zones.some((z) => z.kind !== "plaza" && Math.hypot(px - z.x, pz - z.z) < z.radius + clearance)) return false;
      if (villages.some((v) => Math.hypot(px - v.x, pz - v.z) < v.radius + clearance + 0.8)) return false;
      if (isInVillageEntranceSightCorridor(px, pz)) return false;
      const rd = minRoadDistance(px, pz);
      if (rd.dist < rd.halfWidth + clearance * 0.75) return false;
      return true;
    };

    // (a) 중앙 광장·외곽 쉼터 덩굴 파고라 (plaza-pergola.glb — 가로등·나무·울타리와 3.5m+ 여유 확보)
    if (assetRegistry.hasCustomModel("plaza-pergola")) {
      const pergolaSpots: readonly [number, number, number, boolean][] = [
        [-13.0, -1.6, 0.30, true],  // 광장 서쪽 쉼터 아치 (우물·원탁·소집종·가로등·자작나무 완전 이격)
        [14.6, -4.6, -0.45, true],  // 광장 동북쪽 산책 아치 (풍차·게시판·연못·울타리 완전 이격)
        [-66.0, -32.0, 0.82, false],
        [72.0, -30.0, -0.78, false],
        [4.0, 74.0, 3.05, false],
      ];
      for (const [px, pz, pyaw, inPlaza] of pergolaSpots) {
        if (!inPlaza && !isClearPropSpot(px, pz, 2.8)) continue;
        if (hasPropOverlap(px, pz, 2.4)) continue;
        if (placedTrees.some((t) => Math.hypot(px - t.x, pz - t.z) < 3.6)) continue;
        const py = getTerrainBaseHeight(px, pz);
        if (py < 0.16) continue;
        queueInstancedSlot("plaza-pergola", { x: px, y: py, z: pz, rotationY: pyaw, scale: 1.0 });
        addContactShadow(bucketBuilder, px, pz, 1.85, 1.25, pyaw);
        addGrassClearZone(px, pz, 2.15);
        placedMicroProps.push({ x: px, z: pz, r: 2.6 });
      }
    }

    // (b) 길가 석조 이정표 마일스톤 (road-milestone.glb)
    if (assetRegistry.hasCustomModel("road-milestone")) {
      const milestoneCoords: [number, number, number][] = [[4.2, -16.2, 0.25]];
      for (let si = 0; si < roadSegments.length && milestoneCoords.length < 18; si += 1) {
        const seg = roadSegments[si]!;
        if (!seg.isMainRoad) continue;
        const segLen = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
        if (segLen < 28) continue;
        const pt = sampleRoadPoint(seg, 0.50);
        const side = si % 2 === 0 ? -1 : 1;
        const off = seg.width + 1.30;
        const mx = pt.x + pt.perpX * off * side;
        const mz = pt.z + pt.perpZ * off * side;
        const my = getTerrainBaseHeight(mx, mz);
        if (
          my < 0.16
          || isInBrookChannel(mx, mz, 1.6)
          || Math.hypot(mx, mz) < 18.0
          || Math.hypot(mx, mz) > WORLD_PLAY_RADIUS - 4.0
          || villages.some((v) => Math.hypot(mx - v.x, mz - v.z) < v.radius + 2.4)
          || milestoneCoords.some(([ex, ez]) => Math.hypot(mx - ex, mz - ez) < 22.0)
          || hasPropOverlap(mx, mz, 1.4)
        ) {
          continue;
        }
        const yaw = Math.atan2(-pt.perpX * side, -pt.perpZ * side);
        milestoneCoords.push([mx, mz, yaw]);
      }
      for (const [mx, mz, myaw] of milestoneCoords) {
        const my = getTerrainBaseHeight(mx, mz);
        if (my < 0.14) continue;
        queueInstancedSlot("road-milestone", { x: mx, y: my, z: mz, rotationY: myaw, scale: 1.0 });
        addContactShadow(bucketBuilder, mx, mz, 0.56, 0.48, myaw);
        addGrassClearZone(mx, mz, 0.85);
        colliders.push({ x: mx, z: mz, r: 0.48 });
        placedMicroProps.push({ x: mx, z: mz, r: 1.2 });
      }
    }

    // (c) 광장 외곽 이끼 바위(mossy-boulder.glb) + 강폭에 맞춘 절차형 수변 징검다리
    if (assetRegistry.hasCustomModel("mossy-boulder")) {
      const heroBoulders: readonly [number, number, number][] = [
        [15.4, 6.0, 0.96],
        [-16.4, -4.2, 1.02],
      ];
      for (const [bx, bz, bsc] of heroBoulders) {
        const by = getTerrainBaseHeight(bx, bz);
        if (by >= 0.16 && !isInBrookChannel(bx, bz, 1.4) && !hasPropOverlap(bx, bz, 1.6)) {
          queueInstancedSlot("mossy-boulder", { x: bx, y: by - 0.03, z: bz, rotationY: hash2(bx, bz) * Math.PI * 2, scale: bsc });
          addContactShadow(bucketBuilder, bx, bz, 1.05 * bsc, 0.85 * bsc);
          addGrassClearZone(bx, bz, 1.25 * bsc);
          colliders.push({ x: bx, z: bz, r: 0.92 * bsc });
          placedMicroProps.push({ x: bx, z: bz, r: 1.6 });
        }
      }
    }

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
        const bedY = Math.min(-0.44, getTerrainBaseHeight(px, pz) - 0.05);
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
      addGrassClearZone(sx, bp.centerZ, bp.halfWidth + 1.4);
    }

    // (d) 3D 들꽃 군락 (wildflower-cluster.glb — 광장 잔디·쉼터·숲 공터·최외곽 초원 풍성하게 산포)
    if (assetRegistry.hasCustomModel("wildflower-cluster")) {
      const heroWildflowers: readonly [number, number, number][] = [
        [-9.8, -1.0, 1.12],
        [10.6, 5.2, 1.10],
        [-13.4, 2.6, 1.05],
        [14.4, -1.6, 1.08],
      ];
      for (const [wx, wz, wsc] of heroWildflowers) {
        const wy = getTerrainBaseHeight(wx, wz);
        if (wy >= 0.16) {
          queueInstancedSlot("wildflower-cluster", { x: wx, y: wy - 0.02, z: wz, rotationY: hash2(wx, wz) * Math.PI * 2, scale: wsc });
        }
      }
      for (let gi = 0; gi < gladeFlowerAnchors.length && gi < 68; gi += 1) {
        const gl = gladeFlowerAnchors[gi]!;
        for (let k = 0; k < 2; k += 1) {
          const ang = hash2(gl.x + k * 7.1, gl.z) * Math.PI * 2;
          const rad = gl.minR + hash2(gl.z + k * 3.3, gl.x) * gl.spread;
          const wx = gl.x + Math.cos(ang) * rad;
          const wz = gl.z + Math.sin(ang) * rad;
          if (!isClearPropSpot(wx, wz, 1.4, true)) continue;
          const wy = getTerrainBaseHeight(wx, wz);
          queueInstancedSlot("wildflower-cluster", {
            x: wx,
            y: wy - 0.02,
            z: wz,
            rotationY: ang,
            scale: 0.92 + hash2(wx, wz) * 0.42,
          });
        }
      }
    }

    // (e) 176m 산맥 경계 층상 암반 (foothill-crag.glb, r = 160..174m 전 방위 44기 보강)
    if (assetRegistry.hasCustomModel("foothill-crag")) {
      const cragCount = WORLD_FOOTHILL_CRAG_COUNT;
      for (let ci = 0; ci < cragCount; ci += 1) {
        const ang = (ci / cragCount) * Math.PI * 2 + (hash2(ci * 2.9, 6.7) - 0.5) * 0.12;
        const rad = WORLD_FOOTHILL_CRAG_MIN_RADIUS + hash2(ci * 5.1, 14.3) * 13.0;
        const cx = Math.cos(ang) * rad;
        const cz = Math.sin(ang) * rad;
        if (isInBrookChannel(cx, cz, 4.5)) continue;
        if (villages.some((v) => Math.hypot(cx - v.x, cz - v.z) < v.radius + 4.5)) continue;
        const cy = getTerrainBaseHeight(cx, cz);
        if (cy < 0.18) continue;
        const csc = 0.88 + hash2(cx, cz) * 0.58;
        queueInstancedSlot("foothill-crag", {
          x: cx,
          y: cy - 0.14,
          z: cz,
          rotationY: ang + Math.PI * 0.5 + (hash2(cz, cx) - 0.5) * 0.8,
          scale: csc,
        });
        addContactShadow(bucketBuilder, cx, cz, 2.1 * csc, 1.6 * csc, ang);
        addGrassClearZone(cx, cz, 2.4 * csc);
        colliders.push({ x: cx, z: cz, r: 1.9 * csc });
        placedMicroProps.push({ x: cx, z: cz, r: 2.4 * csc });
      }
    }

    // (f) 외곽 탐험용 이끼 낀 고대 석조 아치 (ruin-arch.glb, 5곳 은은한 랜드마크)
    if (assetRegistry.hasCustomModel("ruin-arch")) {
      const ruinCandidates: readonly [number, number, number][] = [
        [-18.0, -150.0, 0.12],
        [144.0, -48.0, -1.25],
        [24.0, 146.0, 2.95],
        [-144.0, 56.0, 1.35],
        [110.0, 110.0, -2.35],
        [-112.0, -108.0, 0.78],
      ];
      let ruinsPlaced = 0;
      for (const [rx, rz, ryaw] of ruinCandidates) {
        if (ruinsPlaced >= 5) break;
        if (!isClearPropSpot(rx, rz, 3.2) || hasPropOverlap(rx, rz, 2.8)) continue;
        const ry = getTerrainBaseHeight(rx, rz);
        queueInstancedSlot("ruin-arch", { x: rx, y: ry - 0.04, z: rz, rotationY: ryaw, scale: 1.05 });
        addContactShadow(bucketBuilder, rx, rz, 1.95, 0.95, ryaw);
        addGrassClearZone(rx, rz, 2.25);
        placedMicroProps.push({ x: rx, z: rz, r: 2.8 });
        gladeFlowerAnchors.push({ x: rx, z: rz, count: 16, minR: 1.8, spread: 3.4 });
        ruinsPlaced += 1;
      }
    }

    // (g) 외곽 목초지·풍차 언덕 전원 건초 더미 (hay-bale.glb, r = 92..156m 빈 초원 포인트)
    if (assetRegistry.hasCustomModel("hay-bale")) {
      const hayCandidates: readonly [number, number, number][] = [
        [-8.0, -134.0, 0.4],
        [32.0, -132.0, -0.6],
        [-136.0, -8.0, 1.2],
        [-134.0, 34.0, 2.1],
        [-82.0, -100.0, 0.7],
        [96.0, 60.0, -1.8],
        [-92.0, 66.0, 2.4],
        [92.0, -98.0, -0.4],
        [136.0, -12.0, -1.1],
        [132.0, 42.0, -2.2],
        [-36.0, 134.0, 2.8],
        [38.0, 132.0, -2.7],
        [-116.0, -84.0, 0.9],
        [114.0, -78.0, -0.9],
        [-112.0, 92.0, 1.9],
        [108.0, 88.0, -2.1],
      ];
      for (const [hx, hz, hyaw] of hayCandidates) {
        if (!isClearPropSpot(hx, hz, 2.4) || hasPropOverlap(hx, hz, 2.0)) continue;
        const hy = getTerrainBaseHeight(hx, hz);
        const hsc = 0.92 + hash2(hx, hz) * 0.24;
        queueInstancedSlot("hay-bale", { x: hx, y: hy - 0.02, z: hz, rotationY: hyaw, scale: hsc });
        addContactShadow(bucketBuilder, hx, hz, 1.15 * hsc, 0.95 * hsc, hyaw);
        addGrassClearZone(hx, hz, 1.35 * hsc);
        colliders.push({ x: hx, z: hz, r: 0.95 * hsc });
        placedMicroProps.push({ x: hx, z: hz, r: 2.0 });
      }
    }

    addFenceRun(bucketBuilder, -15.2, -13.2, -8.8, -13.8, 5);
    addFenceRun(bucketBuilder, 11.4, -12.6, 17.2, -10.4, 5);
    // 중앙 광장 전경·모서리 및 광장~1링 내곽 공원 덤불·이끼바위 군락 (사람 시선 빈 곳 해소)
    const plazaForegroundBushes: readonly [number, number, number][] = [
      [-2.8, 6.2, 1.08],
      [2.4, 6.0, 0.96],
      [-5.6, 4.1, 0.96],
      [8.5, 4.1, 0.94],
      [-8.8, -0.6, 0.98],
      [9.8, -0.8, 0.95],
      [-5.8, -9.0, 0.94],
      [5.8, -9.0, 0.94],
    ];
    for (const [bx, bz, bsc] of plazaForegroundBushes) {
      if (isInBrookChannel(bx, bz, 1.2)) continue;
      if (colliders.some((c) => Math.hypot(bx - c.x, bz - c.z) < c.r + 0.72)) continue;
      addBushAndRockCluster(bucketBuilder, bx, bz, bsc);
      placedMicroProps.push({ x: bx, z: bz, r: 0.9 });
    }
    const scenicBushes: readonly [number, number, number][] = [
      [-9.2, -4.4, 1.0],
      [10.2, -3.4, 0.94],
      [-1.8, 7.6, 1.05],
      [-10.4, -10.8, 0.96],
      [11.8, -8.6, 0.94],
      [5.8, 7.2, 0.90],
      [-11.8, 6.4, 1.02],
      [15.8, 7.4, 0.98],
      [-18.6, 6.8, 0.96],
      // 광장~1링 내곽 공원 산책로 옆 덤불 포인트 (가로등만 선 빈 초원 해소)
      [-18.5, -24.0, 1.04],
      [18.5, -24.0, 1.02],
      [-28.0, -14.0, 1.06],
      [28.0, -14.0, 1.04],
      [-25.0, 21.0, 1.02],
      [25.0, 21.0, 1.02],
      [-13.0, 28.0, 0.98],
      [13.0, 28.0, 0.98],
      [-36.0, -8.0, 1.06],
      [36.0, -8.0, 1.06],
      [0.0, -24.0, 1.0],
      [-14.0, -36.0, 1.02],
      [14.0, -36.0, 1.02],
    ];
    for (const [bx, bz, bsc] of scenicBushes) {
      const overlapsZone = zones.some((z) => z.kind !== "plaza" && Math.hypot(bx - z.x, bz - z.z) < z.radius + 1.6);
      const overlapsVillage = villages.some((v) => Math.hypot(bx - v.x, bz - v.z) < v.radius + 1.8);
      const rd = minRoadDistance(bx, bz);
      if (overlapsZone || overlapsVillage || isInBrookChannel(bx, bz, 1.3) || rd.dist < rd.halfWidth + 1.05) continue;
      if (colliders.some((c) => Math.hypot(bx - c.x, bz - c.z) < c.r + 0.85)) continue;
      addBushAndRockCluster(bucketBuilder, bx, bz, bsc);
      placedMicroProps.push({ x: bx, z: bz, r: 0.95 });
    }

    // 넓힌 중앙 길드 광장 장식 화단 12기 (부드러운 다층 잎 + 차분한 파스텔 꽃송이, 야간 감광 연동)
    {
      const plazaFlowerbeds: readonly [number, number, number][] = [
        [-4.1, 2.1, 0.96],
        [-2.0, 4.6, 0.90],
        [3.1, -5.6, 0.94],
        [-4.8, -5.0, 0.92],
        [7.4, -1.6, 0.96],
        [7.2, 5.4, 0.94],
        [-6.6, 4.4, 0.96],
        [-8.8, -8.4, 0.98],
        [11.2, -7.8, 0.96],
        [-7.6, 1.2, 0.94],
        [-3.2, -9.8, 0.92],
        [4.2, -9.8, 0.92],
      ];
      for (const [fx, fz, fsc] of plazaFlowerbeds) {
        const fy = getTerrainBaseHeight(fx, fz);
        if (fy < 0.05) continue;
        if (colliders.some((c) => Math.hypot(fx - c.x, fz - c.z) < c.r + 0.65)) continue;
        addStorybookFlowerbed(bucketBuilder, fx, fz, hash2(fx, fz) * Math.PI * 2, fsc, false);
        addContactShadow(bucketBuilder, fx, fz, 0.92 * fsc, 0.92 * fsc);
        addGrassClearZone(fx, fz, 1.12 * fsc);
      }
    }

    // 광장 주변 & 광장~1링 내곽 공원 들꽃·고사리·벤치·건초 보강 (사람 시선이 가장 오래 머무는 영역)
    const innerParkFloralSpots: readonly [number, number][] = [
      [-4.8, 5.4], [-1.4, 6.4], [3.8, 5.8], [6.6, -0.2],
      [-7.4, -3.6], [8.6, -7.2], [-10.6, 1.8], [10.8, 1.6],
      [-15.5, -22.0], [15.5, -22.0], [-24.0, -11.0], [24.0, -11.0],
      [-21.0, 20.0], [21.0, 20.0], [-11.0, 25.0], [11.0, 25.0],
      [-32.0, -18.0], [32.0, -18.0], [-28.0, 26.0], [28.0, 26.0],
      [-14.0, -34.0], [14.0, -34.0], [0.0, -25.0], [0.0, 32.0],
    ];
    for (let i = 0; i < innerParkFloralSpots.length; i += 1) {
      const [px, pz] = innerParkFloralSpots[i]!;
      const py = getTerrainBaseHeight(px, pz);
      if (py < 0.14 || isInBrookChannel(px, pz, 1.3)) continue;
      if (colliders.some((c) => Math.hypot(px - c.x, pz - c.z) < c.r + 0.6)) continue;
      const rd = minRoadDistance(px, pz);
      if (Math.hypot(px, pz) >= 14.0 && rd.dist < rd.halfWidth + 0.75) continue;
      if (assetRegistry.hasCustomModel("wildflower-cluster") && i % 2 === 0) {
        queueInstancedSlot("wildflower-cluster", {
          x: px,
          y: py - 0.02,
          z: pz,
          rotationY: hash2(px, pz) * Math.PI * 2,
          scale: 0.96 + hash2(pz, px) * 0.34,
        });
      }
      if (assetRegistry.hasCustomModel("fern-cluster") && i % 2 === 1) {
        queueInstancedSlot("fern-cluster", {
          x: px,
          y: py - 0.02,
          z: pz,
          rotationY: hash2(pz, px) * Math.PI * 2,
          scale: 0.92 + hash2(px, pz) * 0.36,
        });
      }
    }
    gladeFlowerAnchors.push(
      { x: -5.2, z: 4.8, count: 16, minR: 1.0, spread: 3.4 },
      { x: 6.2, z: 5.2, count: 16, minR: 1.0, spread: 3.4 },
      { x: -8.2, z: -3.2, count: 14, minR: 1.2, spread: 3.6 },
      { x: 9.2, z: -4.2, count: 14, minR: 1.2, spread: 3.6 },
      { x: -20.0, z: -26.0, count: 18, minR: 1.6, spread: 5.2 },
      { x: 20.0, z: -26.0, count: 18, minR: 1.6, spread: 5.2 },
      { x: -26.0, z: 22.0, count: 18, minR: 1.6, spread: 5.2 },
      { x: 26.0, z: 22.0, count: 18, minR: 1.6, spread: 5.2 },
    );
    if (assetRegistry.hasCustomModel("hay-bale")) {
      const innerHaySpots: readonly [number, number, number][] = [
        [-28.0, -24.0, 0.55],
        [29.0, -23.0, -0.75],
        [-30.0, 26.0, 2.15],
        [30.0, 25.0, -2.05],
      ];
      for (const [hx, hz, hyaw] of innerHaySpots) {
        if (!isClearPropSpot(hx, hz, 2.2) || hasPropOverlap(hx, hz, 1.9)) continue;
        const hy = getTerrainBaseHeight(hx, hz);
        queueInstancedSlot("hay-bale", { x: hx, y: hy - 0.02, z: hz, rotationY: hyaw, scale: 0.96 });
        addContactShadow(bucketBuilder, hx, hz, 1.1, 0.9, hyaw);
        addGrassClearZone(hx, hz, 1.25);
        colliders.push({ x: hx, z: hz, r: 0.92 });
        placedMicroProps.push({ x: hx, z: hz, r: 1.9 });
      }
    }

    const instancedWorldGroup = bucketBuilder.build("meadow-instanced-world");
    worldEpochGroup.add(instancedWorldGroup);
    freezeStaticObjectTree(instancedWorldGroup);

    // V1: 정제된 원형 3D 화단 배치 컴파일 (베벨 석재 연석·흙 침대·아치형 잎 로제트·5엽 꽃송이, 4~5 draw calls)
    if (flowerbedPlacements.length > 0) {
      const fbGroup = new Group();
      fbGroup.name = "meadow-storybook-flowerbeds";
      const totalBeds = flowerbedPlacements.length;
      const stdBeds = flowerbedPlacements.filter((fp) => !fp.isSakura);
      const sakuraBeds = flowerbedPlacements.filter((fp) => fp.isSakura);

      const curbInst = new InstancedMesh(flowerbedCurbGeo, matFlowerbedStone, totalBeds);
      curbInst.castShadow = true;
      curbInst.receiveShadow = true;
      const soilInst = new InstancedMesh(flowerbedSoilGeo, matFlowerbedSoil, totalBeds);
      soilInst.receiveShadow = true;
      const foliageInst = new InstancedMesh(flowerbedFoliageGeo, matFlowerbedFoliage, totalBeds);
      foliageInst.castShadow = true;
      foliageInst.receiveShadow = true;

      const fbMat = new Matrix4();
      const fbPos = new Vector3();
      const fbQuat = new Quaternion();
      const fbEuler = new Euler();
      const fbScale = new Vector3();

      for (let i = 0; i < totalBeds; i += 1) {
        const fp = flowerbedPlacements[i]!;
        fbPos.set(fp.x, fp.y, fp.z);
        fbEuler.set(0, fp.rotY, 0);
        fbQuat.setFromEuler(fbEuler);
        fbScale.set(fp.scale, fp.scale, fp.scale);
        fbMat.compose(fbPos, fbQuat, fbScale);
        curbInst.setMatrixAt(i, fbMat);
        soilInst.setMatrixAt(i, fbMat);
        foliageInst.setMatrixAt(i, fbMat);
      }
      curbInst.instanceMatrix.needsUpdate = true;
      soilInst.instanceMatrix.needsUpdate = true;
      foliageInst.instanceMatrix.needsUpdate = true;
      curbInst.computeBoundingSphere();
      soilInst.computeBoundingSphere();
      foliageInst.computeBoundingSphere();
      fbGroup.add(curbInst, soilInst, foliageInst);

      const mountBlossomLayer = (beds: readonly FlowerbedPlacement[], geo: BufferGeometry) => {
        if (beds.length === 0) return;
        const blossomInst = new InstancedMesh(geo, matFlowerbedBlossom, beds.length);
        blossomInst.receiveShadow = true;
        for (let i = 0; i < beds.length; i += 1) {
          const fp = beds[i]!;
          fbPos.set(fp.x, fp.y, fp.z);
          fbEuler.set(0, fp.rotY, 0);
          fbQuat.setFromEuler(fbEuler);
          fbScale.set(fp.scale, fp.scale, fp.scale);
          fbMat.compose(fbPos, fbQuat, fbScale);
          blossomInst.setMatrixAt(i, fbMat);
        }
        blossomInst.instanceMatrix.needsUpdate = true;
        blossomInst.computeBoundingSphere();
        fbGroup.add(blossomInst);
      };
      mountBlossomLayer(stdBeds, flowerbedBlossomStdGeo);
      mountBlossomLayer(sakuraBeds, flowerbedBlossomSakuraGeo);
      worldEpochGroup.add(fbGroup);
      freezeStaticObjectTree(fbGroup);
    }

    // 4a. 끊김 없는 연속 곡선 오솔길 리본 메쉬 (가로등·모닥불 앵커 수집 완료 후 정점 온기 베이킹 + 교차로 깊이 선패스)
    const roadRibbonMesh = buildRoadRibbonMesh(roadSegments, villages);
    if (roadRibbonMesh) {
      worldEpochGroup.add(roadRibbonMesh);
      freezeStaticObjectTree(roadRibbonMesh);
    }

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

    // 4b. Blender `.glb` 공간 청크 인스탠싱 + 거리 LOD 등록 (176m 전역 프러스텀·거리·그림자 LOD)
    const NO_SHADOW_CAST_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
      "lilypad",
      "reeds",
      "river-rock",
      "flowerbed",
      "grass-tuft",
      "bush",
      "bench",
      "village-signpost",
      "campfire",
      "road-milestone",
      "wildflower-cluster",
      "stepping-stones",
      "fallen-log",
      "mossy-boulder",
      "fern-cluster",
      "hay-bale",
    ]);
    const TREE_LOD_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
      "tree-oak",
      "tree-pine",
      "tree-blossom",
      "tree-maple",
      "tree-snow-pine",
      "tree-birch",
      "tree-cypress",
      "tree-willow",
    ]);
    const PRESERVE_ORIGIN_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
      "fishing-dock",
    ]);
    const placedModelSamples: Record<string, { readonly x: number; readonly z: number }[]> = {};
    for (const [slot, transforms] of instancedSlotQueues) {
      placedModelSamples[slot] = transforms.slice(0, 8).map((tf) => ({
        x: Math.round(tf.x * 100) / 100,
        z: Math.round(tf.z * 100) / 100,
      }));
      const lodCategory: "micro" | "tree" | "structure" =
        NO_SHADOW_CAST_SLOTS.has(slot)
          ? "micro"
          : TREE_LOD_SLOTS.has(slot)
            ? "tree"
            : "structure";
      const chunkSize = lodCategory === "structure" ? 128 : lodCategory === "tree" ? 96 : 88;
      const INITIAL_REVEAL_NEARBY_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
        "bench",
        "streetlamp",
        "plaza-pergola",
        "bridge",
        "village-signpost",
      ]);
      const isNearbyInitialStructure =
        INITIAL_REVEAL_NEARBY_SLOTS.has(slot)
        || (slot.startsWith("district-tier") && transforms.some((tf) => Math.hypot(tf.x, tf.z) <= 58));
      assetRegistry.mountInstancedSlot({
        slot,
        container: slot === "lilypad" && lilypadGroup ? lilypadGroup : worldEpochGroup,
        transforms,
        targetHeight: INSTANCED_SLOT_TARGET_HEIGHTS[slot],
        preserveOrigin: PRESERVE_ORIGIN_SLOTS.has(slot),
        castShadow: !NO_SHADOW_CAST_SLOTS.has(slot),
        receiveShadow: true,
        chunkSize,
        requiredForInitialReveal: isNearbyInitialStructure,
        onMounted: (meshes) => {
          const custClearMode: CustomizerClearMode | null = CUSTOMIZER_CLEAR_GLB_SLOTS.has(slot)
            ? "foliage"
            : CUSTOMIZER_CLEAR_TALL_PROP_SLOTS.has(slot)
              ? "tallProp"
              : CUSTOMIZER_CLEAR_LOW_PROP_SLOTS.has(slot)
                ? "lowProp"
                : null;
          const chunkBuckets = custClearMode
            ? new Map<string, { meshes: InstancedMesh[]; cx: number; cz: number; radius: number }>()
            : null;
          for (let mi = 0; mi < meshes.length; mi += 1) {
            const m = meshes[mi]!;
            m.updateMatrix();
            m.updateMatrixWorld(true);
            m.matrixAutoUpdate = false;
            const cx = Number(m.userData["chunkCenterX"] ?? 0);
            const cz = Number(m.userData["chunkCenterZ"] ?? 0);
            const radius = Number(m.userData["chunkRadius"] ?? 32);
            lodInstancedMeshes.push({
              mesh: m,
              category: lodCategory,
              cx,
              cz,
              radius,
              baseCastShadow: Boolean(m.userData["baseCastShadow"]),
            });
            if (lodCategory !== "structure") {
              hideOverlappingStaticPropsForMesh(m);
            }
            if (chunkBuckets) {
              const cKey = `${cx.toFixed(2)}|${cz.toFixed(2)}|${m.count}`;
              let bucket = chunkBuckets.get(cKey);
              if (!bucket) {
                bucket = { meshes: [], cx, cz, radius };
                chunkBuckets.set(cKey, bucket);
              }
              bucket.meshes.push(m);
              if (radius > bucket.radius) bucket.radius = radius;
            }
          }
          if (chunkBuckets && custClearMode) {
            for (const bucket of chunkBuckets.values()) {
              const custGroup: CustomizerGlbClearGroup = {
                meshes: bucket.meshes,
                cx: bucket.cx,
                cz: bucket.cz,
                radius: bucket.radius,
                mode: custClearMode,
              };
              customizerGlbClearGroups.push(custGroup);
              if (customizerGlbClearActive) {
                applyCustomizerClearanceForGroup(custGroup);
              }
            }
          }
          lastLodCamX = Number.NaN;
        },
      });
    }
    lastPlacedModelSamples = placedModelSamples;
    // 정적 실린더 카메라 차폐체는 player-controller가 2D 공간 격자(queryCameraOccludersInBox) +
    // 4-위스커 해석적 실린더 교차로 직접 검사하므로, 중복 4-사분면 InstancedMesh 삼각형 레이캐스트 프록시를 생략한다.
    rebuildColliderSpatialIndex();
    rebuildGrassClearSpatialIndices();
    rebuildOccluderSpatialIndex();

    // 동적 인스턴스 색상 초기화 (깃발 · 크리스탈 등대)
    const tmpInstColor = new Color();
    bannerInstanced.count = animatedBanners.length;
    for (let i = 0; i < animatedBanners.length; i += 1) {
      tmpInstColor.setHex(animatedBanners[i]!.colorHex);
      bannerInstanced.setColorAt(i, tmpInstColor);
    }
    if (bannerInstanced.instanceColor) bannerInstanced.instanceColor.needsUpdate = true;

    flameOuterInst.count = animatedFlames.length;
    flameCoreInst.count = animatedFlames.length;
    flameCoalInst.count = animatedFlames.length;
    flameCoalInst.visible = animatedFlames.length > 0;
    if (animatedFlames.length > 0) {
      animQuat.identity();
      for (let i = 0; i < animatedFlames.length; i += 1) {
        const fl = animatedFlames[i]!;
        animPos.set(fl.x, fl.y - 0.075, fl.z);
        animScale.set(fl.scale, 1, fl.scale);
        animMat.compose(animPos, animQuat, animScale);
        flameCoalInst.setMatrixAt(i, animMat);
      }
      flameCoalInst.instanceMatrix.needsUpdate = true;
    }
    flameEmberInst.count = animatedFlames.length * EMBERS_PER_FLAME;

    crystalInst.count = animatedCrystals.length;
    crystalRingInst.count = animatedCrystals.length;
    for (let i = 0; i < animatedCrystals.length; i += 1) {
      tmpInstColor.setHex(0xf3ead8).lerp(statusColorScratch.setHex(animatedCrystals[i]!.colorHex), 0.22);
      crystalInst.setColorAt(i, tmpInstColor);
    }
    if (crystalInst.instanceColor) crystalInst.instanceColor.needsUpdate = true;

    routineRotorInst.count = animatedRoutineWindmills.length;
    if (animatedRoutineWindmills.length === 0) {
      routineLanternGlowInst.count = 0;
      routineGroundAuraInst.count = 0;
      routineAttentionInst.count = 0;
    }

    // 하이라이트 링 높이 재동기화
    syncHoverVisualTarget(lastHoveredDistrict, lastSelectedDistrict);
    applyHighlightMesh(selectedHighlightMesh, selectedHighlightMat, lastSelectedDistrict);

    // 마을 바이옴별 국지 낙화·단풍·눈송이·민들레 파티클 자동 동기화
    syncVillageBiomeParticlesInternal(villages);

    // 5. 풀잎(8×8 프러스텀·거리 LOD 청크) & 들꽃(6×6 청크) 배치 — 176m 전역 풍성함 + 비행 60fps
    const dummy = new Object3D();
    const grassColors = [
      new Color(0x52c258),
      new Color(0x6bd460),
      new Color(0x42aa4e),
      new Color(0x80dc67),
      new Color(0x5db954),
    ];
    const chunkCounts = new Int32Array(GRASS_CHUNK_COUNT);
    const chunkSpan = (WORLD_PLAY_RADIUS * 2) / GRASS_CHUNK_GRID;
    const tempGrassPosXZ: number[][] = Array.from({ length: GRASS_CHUNK_COUNT }, () => []);
    grassMaskedChunks.clear();
    let gCount = 0;
    const isThinnedByRegion = (px: number, pz: number): boolean => {
      const density = regionField.meadowDensity(px, pz);
      return density < 1 && hash2(px, pz) >= density;
    };
    const isInsideAnyVillage = (px: number, pz: number, extraPad: number): boolean => {
      for (let vi = 0; vi < villages.length; vi += 1) {
        const v = villages[vi]!;
        const r = v.radius + extraPad;
        const dx = px - v.x;
        const dz = pz - v.z;
        if (dx * dx + dz * dz < r * r) return true;
      }
      return false;
    };
    const hitsAnyCollider = (px: number, pz: number, extraPad: number): boolean => {
      const qPad = extraPad + maxColliderRadius;
      const n = colliderGrid.queryBox(px - qPad, pz - qPad, px + qPad, pz + qPad, gridQueryScratch);
      for (let k = 0; k < n; k += 1) {
        const c = colliders[gridQueryScratch[k]!]!;
        const r = c.r + extraPad;
        const dx = px - c.x;
        const dz = pz - c.z;
        if (dx * dx + dz * dz < r * r) return true;
      }
      return false;
    };
    const hitsAnyGrassClearZone = (px: number, pz: number, extraPad: number): boolean => {
      const qPad = extraPad + maxGrassClearRadius;
      const n = grassClearGrid.queryBox(px - qPad, pz - qPad, px + qPad, pz + qPad, gridQueryScratch);
      for (let k = 0; k < n; k += 1) {
        const z = grassClearZones[gridQueryScratch[k]!]!;
        const r = z.r + extraPad;
        const dx = px - z.x;
        const dz = pz - z.z;
        if (dx * dx + dz * dz < r * r) return true;
      }
      return false;
    };

    const INNER_GRASS_QUOTA = 6000;
    for (let attempt = 0; attempt < MAX_GRASS * 3 && gCount < MAX_GRASS; attempt += 1) {
      const u1 = hash2(attempt * 1.13, 7.31);
      const u2 = hash2(attempt * 2.71, 19.4);
      // 초반 6,000포기는 중앙 광장~1링 내곽(r <= 62m)에 우선 배분해 지상·비행 전경 밀도를 Before 이상으로 유지
      const rad =
        gCount < INNER_GRASS_QUOTA
          ? 4.4 + Math.pow(u1, 0.56) * 57.6
          : Math.pow(u1, 0.51) * (WORLD_PLAY_RADIUS - 2.0);
      // 최외곽(120m+) 초원도 풍성한 잔디 밀도 유지 (비행 시에는 청크 LOD가 자동 감축)
      if (rad > 125.0 && hash2(attempt * 3.17, 11.9) < 0.08) continue;
      const ang = u2 * Math.PI * 2;
      const gx = Math.cos(ang) * rad;
      const gz = Math.sin(ang) * rad;
      const cx = Math.max(0, Math.min(GRASS_CHUNK_GRID - 1, Math.floor((gx + WORLD_PLAY_RADIUS) / chunkSpan)));
      const cz = Math.max(0, Math.min(GRASS_CHUNK_GRID - 1, Math.floor((gz + WORLD_PLAY_RADIUS) / chunkSpan)));
      const cIdx = cz * GRASS_CHUNK_GRID + cx;
      const curInChunk = chunkCounts[cIdx]!;
      if (curInChunk >= MAX_GRASS_PER_CHUNK) continue;

      const gzPlaza = gz + 1.6;
      if (gx * gx + gzPlaza * gzPlaza < 4.4 * 4.4) continue;
      if (isInsideAnyVillage(gx, gz, 0.90)) continue;
      if (isThinnedByRegion(gx, gz)) continue;
      const gy = getTerrainBaseHeight(gx, gz);
      if (gy < 0.14) continue;
      const rd = minRoadDistance(gx, gz);
      if (rd.dist < rd.halfWidth + 0.45) continue;
      if (hitsAnyCollider(gx, gz, 0.34)) continue;
      if (hitsAnyGrassClearZone(gx, gz, 0.14)) continue;
      if (isPointInGrassClearBoxes(gx, gz, 0.14)) continue;

      dummy.position.set(gx, gy - 0.02, gz);
      dummy.rotation.set(
        (hash2(gx, gz) - 0.5) * 0.24,
        hash2(gz, gx) * Math.PI * 2,
        (hash2(gx + 3, gz) - 0.5) * 0.24,
      );
      const sc = (0.96 + hash2(gx * 2, gz * 2) * 0.88) * (rad > 90.0 ? 1.12 : 1.0);
      dummy.scale.set(sc, sc * (0.90 + hash2(attempt, 3.1) * 0.56), sc);
      dummy.updateMatrix();
      const chunk = grassChunks[cIdx]!;
      chunk.setMatrixAt(curInChunk, dummy.matrix);
      const patch = meadowSunPatch(gx, gz);
      tmpCol.copy(cGrassDeep).lerp(cGrassGold, patch).lerp(grassColors[attempt % grassColors.length]!, 0.56);
      chunk.setColorAt(curInChunk, tmpCol);
      tempGrassPosXZ[cIdx]!.push(gx, gz);
      chunkCounts[cIdx] = curInChunk + 1;
      gCount += 1;
    }
    for (let ci = 0; ci < grassChunks.length; ci += 1) {
      const chunk = grassChunks[ci]!;
      const cnt = chunkCounts[ci]!;
      grassChunkFullCounts[ci] = cnt;
      grassChunkPosXZ[ci] = new Float32Array(tempGrassPosXZ[ci]!);
      grassChunkBaseMatrices[ci] = cnt > 0
        ? new Float32Array((chunk.instanceMatrix.array as Float32Array).subarray(0, cnt * 16))
        : new Float32Array(0);
      const gxCell = ci % GRASS_CHUNK_GRID;
      const gzCell = Math.floor(ci / GRASS_CHUNK_GRID);
      grassChunkCentersX[ci] = -WORLD_PLAY_RADIUS + (gxCell + 0.5) * chunkSpan;
      grassChunkCentersZ[ci] = -WORLD_PLAY_RADIUS + (gzCell + 0.5) * chunkSpan;
      chunk.count = cnt;
      chunk.visible = cnt > 0;
      chunk.instanceMatrix.needsUpdate = true;
      if (chunk.instanceColor) chunk.instanceColor.needsUpdate = true;
      if (cnt > 0) chunk.computeBoundingSphere();
    }

    const flowerPalette = [
      new Color(0xf5f0e2), // 데이지 크림
      new Color(0xf0e3b0), // 미나리아재비 파스텔 골드
      new Color(0xebc6d4), // 은은한 코스모스 핑크
      new Color(0xc2ddec), // 연한 물망초 하늘
      new Color(0xe7b6be), // 차분한 로즈 블러시
      new Color(0xd2c7e6), // 들라벤더 연보라
    ];
    const flowerChunkCounts = new Int32Array(FLOWER_CHUNK_COUNT);
    const flowerChunkSpan = (WORLD_PLAY_RADIUS * 2) / FLOWER_CHUNK_GRID;
    const tempFlowerPosXZ: number[][] = Array.from({ length: FLOWER_CHUNK_COUNT }, () => []);
    flowerMaskedChunks.clear();
    let fCount = 0;
    const placeFlower = (fx: number, fz: number, fy: number, sc: number, color: Color): boolean => {
      const cx = Math.max(0, Math.min(FLOWER_CHUNK_GRID - 1, Math.floor((fx + WORLD_PLAY_RADIUS) / flowerChunkSpan)));
      const cz = Math.max(0, Math.min(FLOWER_CHUNK_GRID - 1, Math.floor((fz + WORLD_PLAY_RADIUS) / flowerChunkSpan)));
      const cIdx = cz * FLOWER_CHUNK_GRID + cx;
      const cur = flowerChunkCounts[cIdx]!;
      if (cur >= MAX_FLOWERS_PER_CHUNK) return false;
      dummy.position.set(fx, fy - 0.02, fz);
      const lean = hash2(fz * 2.7, fx) - 0.5;
      dummy.rotation.set(lean * 0.52, hash2(fx, fz) * Math.PI * 2, lean * 0.36);
      dummy.scale.set(sc, sc * (1.05 + lean * 0.4), sc);
      dummy.updateMatrix();
      const fChunk = flowerChunks[cIdx]!;
      fChunk.setMatrixAt(cur, dummy.matrix);
      fChunk.setColorAt(cur, color);
      tempFlowerPosXZ[cIdx]!.push(fx, fz);
      flowerChunkCounts[cIdx] = cur + 1;
      fCount += 1;
      return true;
    };
    // 초원 쉼터·풍차 언덕·숲 군락·강변 주변에 화사한 들꽃 군락 우선 배치
    for (let gi = 0; gi < gladeFlowerAnchors.length && fCount < MAX_FLOWERS; gi += 1) {
      const glade = gladeFlowerAnchors[gi]!;
      for (let k = 0; k < glade.count && fCount < MAX_FLOWERS; k += 1) {
        const ang = (k / glade.count) * Math.PI * 2 + hash2(glade.x + k, glade.z) * 0.55;
        const rad = glade.minR + hash2(glade.z + k * 1.7, glade.x) * glade.spread;
        const fx = glade.x + Math.cos(ang) * rad;
        const fz = glade.z + Math.sin(ang) * rad;
        const fzPlaza = fz + 1.6;
        if (fx * fx + fzPlaza * fzPlaza < 4.4 * 4.4) continue;
        if (isInsideAnyVillage(fx, fz, 0.95)) continue;
        if (isThinnedByRegion(fx, fz)) continue;
        const fy = getTerrainBaseHeight(fx, fz);
        if (fy < 0.18 || isInBrookChannel(fx, fz, 0.8)) continue;
        const rd = minRoadDistance(fx, fz);
        if (rd.dist < rd.halfWidth + 0.58) continue;
        if (hitsAnyCollider(fx, fz, 0.36)) continue;
        if (hitsAnyGrassClearZone(fx, fz, 0.18)) continue;
        if (isPointInGrassClearBoxes(fx, fz, 0.18)) continue;
        placeFlower(fx, fz, fy, 0.88 + hash2(fz, fx) * 0.62, flowerPalette[(gi * 3 + k) % flowerPalette.length]!);
      }
    }
    const innerFlowerStart = fCount;
    for (let attempt = 0; attempt < MAX_FLOWERS * 3 && fCount < MAX_FLOWERS; attempt += 1) {
      const u1 = hash2(attempt * 3.17 + 50, 11.7);
      const u2 = hash2(attempt * 5.09 + 20, 29.3);
      const rad =
        fCount - innerFlowerStart < 1100
          ? 4.6 + Math.sqrt(u1) * 57.4
          : 4.6 + Math.sqrt(u1) * (WORLD_PLAY_RADIUS - 6.6);
      const ang = u2 * Math.PI * 2;
      const fx = Math.cos(ang) * rad;
      const fz = Math.sin(ang) * rad;
      const fzPlaza = fz + 1.6;
      if (fx * fx + fzPlaza * fzPlaza < 4.4 * 4.4) continue;
      if (isInsideAnyVillage(fx, fz, 0.95)) continue;
      if (isThinnedByRegion(fx, fz)) continue;
      const fy = getTerrainBaseHeight(fx, fz);
      if (fy < 0.18) continue;
      const rd = minRoadDistance(fx, fz);
      if (rd.dist < rd.halfWidth + 0.58) continue;
      if (hitsAnyCollider(fx, fz, 0.38)) continue;
      if (hitsAnyGrassClearZone(fx, fz, 0.20)) continue;
      if (isPointInGrassClearBoxes(fx, fz, 0.20)) continue;
      placeFlower(fx, fz, fy, 0.78 + hash2(fz, fx) * 0.62, flowerPalette[attempt % flowerPalette.length]!);
    }
    for (let ci = 0; ci < flowerChunks.length; ci += 1) {
      const fChunk = flowerChunks[ci]!;
      const cnt = flowerChunkCounts[ci]!;
      flowerChunkFullCounts[ci] = cnt;
      flowerChunkPosXZ[ci] = new Float32Array(tempFlowerPosXZ[ci]!);
      flowerChunkBaseMatrices[ci] = cnt > 0
        ? new Float32Array((fChunk.instanceMatrix.array as Float32Array).subarray(0, cnt * 16))
        : new Float32Array(0);
      const fxCell = ci % FLOWER_CHUNK_GRID;
      const fzCell = Math.floor(ci / FLOWER_CHUNK_GRID);
      flowerChunkCentersX[ci] = -WORLD_PLAY_RADIUS + (fxCell + 0.5) * flowerChunkSpan;
      flowerChunkCentersZ[ci] = -WORLD_PLAY_RADIUS + (fzCell + 0.5) * flowerChunkSpan;
      fChunk.count = cnt;
      fChunk.visible = cnt > 0;
      fChunk.instanceMatrix.needsUpdate = true;
      if (fChunk.instanceColor) fChunk.instanceColor.needsUpdate = true;
      if (cnt > 0) fChunk.computeBoundingSphere();
    }
    freezeStaticObjectTree(districtHitGroup);
    staticColliders = [...colliders];
    staticCameraOccluders = [...cameraOccluders];
    staticCameraOccluderObjects = [...cameraOccluderObjects];
    staticAnimatedBanners = [...animatedBanners];
    staticStreetlampAnchors = [...streetlampAnchors];
    lastLodCamX = Number.NaN;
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

  function districtRoofHeight(tier: number): number {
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
  const statusColorScratch = new Color();
  const villageRoutineStates = new Map<string, VillageRoutineLiveState>();
  function syncLiveVillageStates(villages: readonly WorldVillageSpec[]): void {
    const nextEmitters: LiveWorkshopEmitter[] = [];
    const nextBeacons: AnimatedStatusBeacon[] = [];
    const nextHoloTables: typeof activeHoloTables = [];
    const nextChimneySmokes: typeof activeChimneySmokes = [];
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
        const ygy = Math.max(0.08, getTerrainBaseHeight(yardX, yardZ));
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
      const gy = Math.max(0.1, getTerrainBaseHeight(v.x, v.z));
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
        const dgy = Math.max(0.1, getTerrainBaseHeight(d.x, d.z));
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
          ? Math.max(0.1, getTerrainBaseHeight(primaryD.x, primaryD.z)) + districtRoofHeight(primaryD.tier) + 0.18
          : gy + 1.85;
        pushHoloAndSmoke(v.x, v.z, roofX, roofY, roofZ, TONE_CRYSTAL_HEX[v.tone], Boolean(v.workStep));
      }
    }

    liveWorkshopEmitters = nextEmitters;
    animatedStatusBeacons = nextBeacons;
    activeHoloTables = nextHoloTables;
    activeChimneySmokes = nextChimneySmokes;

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
    holoTablesVersion += 1;
    holoRingInst.count = 0;
    holoRingInst.visible = false;

    activeSmokeInst.count = nextChimneySmokes.length * SMOKE_PUFFS_PER_ROOF;

    activeGitPulseDistrictCount = nextGitDistrictCount;
    activeGitPulsePennants = nextGitPennants;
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

  // rAF 제로 할당 스크래치 변수
  const animMat = new Matrix4();
  const animFinalMat = new Matrix4();
  const animPos = new Vector3();
  const animEuler = new Euler();
  const animQuat = new Quaternion();
  const animScale = new Vector3();
  const animSpinQuat = new Quaternion();
  const zAxisVec = new Vector3(0, 0, 1);
  const terrainDayTint = new Color(0xffffff);
  const terrainNightTint = new Color(0x6d8ab8);

  let currentGraphicsQuality: WorldGraphicsQuality = "auto";
  const navGrid = createWorldNavGrid();

  root.matrixAutoUpdate = false;
  root.updateMatrix();
  dynamicWorldGroup.matrixAutoUpdate = false;
  dynamicWorldGroup.updateMatrix();
  brookMesh.matrixAutoUpdate = false;
  brookMesh.updateMatrix();
  brookMesh.updateMatrixWorld(true);
  // rebuildWorld()가 평탄화된 광장 높이로 position을 갱신할 때 updateMatrix()/updateMatrixWorld(true)를 함께 호출한다.
  pondWaterMesh.matrixAutoUpdate = false;
  pondWaterMesh.updateMatrix();
  pondWaterMesh.updateMatrixWorld(true);
  scene.add(root);

  let lastLodCamX = Number.NaN;
  let lastLodCamZ = Number.NaN;
  let lastLodFlying = false;
  let lodFrameTick = 0;

  function applySceneLod(camX: number, camZ: number, flightAlt: number): void {
    lodFrameTick += 1;
    const isFlying = flightAlt > 5.0;
    const movedSq =
      (camX - lastLodCamX) * (camX - lastLodCamX)
      + (camZ - lastLodCamZ) * (camZ - lastLodCamZ);
    if (
      Number.isFinite(lastLodCamX)
      && isFlying === lastLodFlying
      && (movedSq < 0.04 || (movedSq < 2.25 && lodFrameTick % 4 !== 0))
    ) {
      return;
    }
    lastLodCamX = camX;
    lastLodCamZ = camZ;
    lastLodFlying = isFlying;

    // 1) 8×8 잔디 청크 거리·밀도 LOD (지상: 근거리 100% 풍성, 중거리 55%, 원거리 숨김 / 비행: 고고도 초경량)
    const grassFullSq = isFlying ? 42 * 42 : 76 * 76;
    const grassMidSq = isFlying ? 66 * 66 : 114 * 114;
    for (let ci = 0; ci < grassChunks.length; ci += 1) {
      const full = grassChunkFullCounts[ci]!;
      const chunk = grassChunks[ci]!;
      if (full <= 0) {
        chunk.visible = false;
        continue;
      }
      const dx = grassChunkCentersX[ci]! - camX;
      const dz = grassChunkCentersZ[ci]! - camZ;
      const dSq = dx * dx + dz * dz;
      if (dSq > grassMidSq) {
        chunk.visible = false;
      } else if (dSq <= grassFullSq) {
        chunk.visible = true;
        chunk.count = isFlying ? Math.max(1, Math.floor(full * 0.28)) : full;
      } else {
        chunk.visible = true;
        chunk.count = Math.max(1, Math.floor(full * (isFlying ? 0.14 : 0.55)));
      }
    }

    // 2) 6×6 들꽃 청크 거리·밀도 LOD
    const flowerFullSq = isFlying ? 38 * 38 : 68 * 68;
    const flowerMidSq = isFlying ? 58 * 58 : 102 * 102;
    for (let ci = 0; ci < flowerChunks.length; ci += 1) {
      const full = flowerChunkFullCounts[ci]!;
      const chunk = flowerChunks[ci]!;
      if (full <= 0) {
        chunk.visible = false;
        continue;
      }
      const dx = flowerChunkCentersX[ci]! - camX;
      const dz = flowerChunkCentersZ[ci]! - camZ;
      const dSq = dx * dx + dz * dz;
      if (dSq > flowerMidSq) {
        chunk.visible = false;
      } else if (dSq <= flowerFullSq) {
        chunk.visible = true;
        chunk.count = isFlying ? Math.max(1, Math.floor(full * 0.30)) : full;
      } else {
        chunk.visible = true;
        chunk.count = Math.max(1, Math.floor(full * (isFlying ? 0.15 : 0.45)));
      }
    }

    // 3) 공간 청크 인스탠스 GLB 거리·그림자 LOD (신규 11종 + 기존 수목·소품·건물 통합 적용)
    const microMaxDist = isFlying ? 78 : 110;
    const treeShadowDist = isFlying ? 70 : 88;
    const treeMaxDist = isFlying ? 220 : 250;
    const structShadowDist = isFlying ? 76 : 98;
    for (let i = 0; i < lodInstancedMeshes.length; i += 1) {
      const entry = lodInstancedMeshes[i]!;
      const dist = Math.hypot(entry.cx - camX, entry.cz - camZ) - entry.radius;
      if (entry.category === "micro") {
        entry.mesh.visible = dist <= microMaxDist;
        entry.mesh.castShadow = false;
      } else if (entry.category === "tree") {
        entry.mesh.visible = dist <= treeMaxDist;
        entry.mesh.castShadow = entry.baseCastShadow && dist <= treeShadowDist;
      } else {
        entry.mesh.visible = true;
        entry.mesh.castShadow = entry.baseCastShadow && dist <= structShadowDist;
      }
    }
  }

  return {
    group: root,
    streetlampAnchors,
    streetlampPoles,
    lampGroundAnchors,
    campfireGroundAnchors,
    windowGroundAnchors,
    syncZones(zones, villages = []) {
      const staticZones = zones.filter((z) => z.kind !== "outpost");
      const outpostZones = zones.filter((z) => z.kind === "outpost");
      const zoneSig = staticZones
        .filter((z) => z.kind !== "village")
        .map((z) => `${z.id}:${z.kind}:${z.x}:${z.z}:${z.roofTone}`)
        .join("|");
      // outpost 및 completedObjectiveCount(업적 기념비)는 증분 레이어로 분리해
      // 목표 생성·완료 시 전체 176m 월드 리빌드를 건너뛴다.
      // 사령관 추가/삭제, 구역 변경, 티어 변화, 바이옴·랜드마크·루틴 변화는 그대로 정적 시그니처에 남아 즉시 리빌드한다.
      const villageSig = villages
        .map(
          (v) =>
            `${v.id}:${v.label}:${v.x}:${v.z}:${v.radius}:${v.tone}:${v.biome}:${v.landmark ?? "default"}:${v.emblem ?? "star"}:${v.overallTier}:${(v.routineTotalCount ?? v.routineCount) > 0 ? 1 : 0}[`
            + v.districts.map((d) => `${d.id}:${d.tier}:${d.styleVariant ?? 0}:${d.x}:${d.z}:${d.radius}`).join(",")
            + "]",
        )
        .join("|");
      const sig = `${zoneSig}||${villageSig}`;
      let staticRebuilt = false;
      if (sig !== currentSignature) {
        staticRebuilt = true;
        // 기존 구역 중 Tier 상승 또는 건축 양식 변경이 발생한 지점에 황금 별빛 축하 파티클 발사
        const celebrationTargets: { x: number; z: number; radius: number }[] = [];
        if (prevDistrictVisuals.size > 0) {
          for (let vi = 0; vi < villages.length; vi += 1) {
            const ds = villages[vi]!.districts;
            for (let di = 0; di < ds.length; di += 1) {
              const d = ds[di]!;
              const prev = prevDistrictVisuals.get(d.id);
              const nextStyle = d.styleVariant ?? 0;
              if (prev && (d.tier > prev.tier || (d.tier >= 1 && nextStyle !== prev.style))) {
                celebrationTargets.push({ x: d.x, z: d.z, radius: d.radius });
              }
            }
          }
        }
        prevDistrictVisuals.clear();
        for (let vi = 0; vi < villages.length; vi += 1) {
          const ds = villages[vi]!.districts;
          for (let di = 0; di < ds.length; di += 1) {
            const d = ds[di]!;
            prevDistrictVisuals.set(d.id, { tier: d.tier, style: d.styleVariant ?? 0 });
          }
        }

        currentSignature = sig;
        rebuildWorld(staticZones, villages);
        navGrid.bake(staticColliders, isWaterBlocked, isOnDeck, WORLD_PLAY_RADIUS);

        for (let ci = 0; ci < celebrationTargets.length; ci += 1) {
          const ct = celebrationTargets[ci]!;
          triggerDistrictCelebration(ct.x, getTerrainBaseHeight(ct.x, ct.z), ct.z, ct.radius);
        }
      }

      currentZones = zones;
      currentVillages = villages;
      syncTerrainTerraceCaches(zones, villages);
      const outpostsChanged = syncOutposts(outpostZones, villages, staticRebuilt);
      const trophiesChanged = syncVillageTrophies(villages, staticRebuilt);
      if (staticRebuilt || outpostsChanged || trophiesChanged) {
        rebuildMergedDynamicState();
      }
      // 작업/질문/경보 상태는 지형·건물 리빌드 없이 경량 비콘 & 에미터만 즉시 갱신한다.
      syncLiveVillageStates(villages);
      return staticRebuilt || outpostsChanged || trophiesChanged;
    },
    setDistrictHighlight(hovered, selected) {
      lastHoveredDistrict = hovered;
      lastSelectedDistrict = selected;
      syncHoverVisualTarget(hovered, selected);
      applyHighlightMesh(selectedHighlightMesh, selectedHighlightMat, selected);
    },
    setHoveredDistrict(theaterIdOrDistrictId) {
      let found: WorldDistrictSpec | null = null;
      if (theaterIdOrDistrictId) {
        for (let vi = 0; vi < currentVillages.length && !found; vi += 1) {
          const ds = currentVillages[vi]!.districts;
          for (let di = 0; di < ds.length; di += 1) {
            const d = ds[di]!;
            if (d.theaterId === theaterIdOrDistrictId || d.id === theaterIdOrDistrictId) {
              found = d;
              break;
            }
          }
        }
      }
      lastHoveredDistrict = found;
      syncHoverVisualTarget(found, lastSelectedDistrict);
    },
    getDistrictHitGroup() {
      return districtHitGroup;
    },
    getDistrictHitTargets() {
      return districtHitTargets;
    },
    raycastDistrict(raycaster) {
      if (districtHitTargets.length === 0) return null;
      districtRaycastScratch.length = 0;
      raycaster.intersectObjects(districtHitTargets, false, districtRaycastScratch);
      if (districtRaycastScratch.length === 0) return null;
      const hitObj = districtRaycastScratch[0]!.object;
      return (hitObj.userData["district"] as WorldDistrictSpec | undefined) ?? null;
    },
    getCameraOccluderObjects() {
      return cameraOccluderObjects;
    },
    getFishingSpotAnchors() {
      return fishingSpotAnchors;
    },
    setQuestBoardAlert(urgentCount) {
      questBoardUrgentCount = Math.max(0, urgentCount);
      questAlertGroup.visible = questBoardUrgentCount > 0;
    },
    setDispatchFlags(flags) {
      const next: typeof activeDispatchFlags = [];
      const limit = Math.min(flags.length, MAX_DISPATCH_FLAGS);
      for (let i = 0; i < limit; i += 1) {
        const f = flags[i]!;
        next.push({
          x: f.x,
          z: f.z,
          groundY: Math.max(0.1, getTerrainBaseHeight(f.x, f.z)),
          colorHex: TONE_CRYSTAL_HEX[f.tone],
          phase: f.x * 0.29 + f.z * 0.37,
        });
      }
      activeDispatchFlags = next;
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
    },
    setWeather(mode, immediate = false) {
      currentWeather = mode;
      if (immediate) {
        rainStrength = mode === "rain" ? 1 : 0;
        snowStrength = mode === "snow" ? 1 : 0;
        meadowSnowUniform.value = snowStrength;
        assetRegistry.setSnowFactor(snowStrength);
      }
    },
    setDistrictNotePins(pins) {
      const next: typeof activeNotePins = [];
      const limit = Math.min(pins.length, MAX_NOTE_PINS);
      for (let i = 0; i < limit; i += 1) {
        const p = pins[i]!;
        next.push({
          x: p.x,
          z: p.z,
          groundY: Math.max(0.1, getTerrainBaseHeight(p.x, p.z)),
          phase: p.x * 0.31 + p.z * 0.23,
        });
      }
      activeNotePins = next;
      notePinInst.count = next.length;
    },
    isOnBridge(x, z) {
      return isOnDeck(x, z);
    },
    getSurfaceType(x, z) {
      if (getBridgeDeckHeight(x, z) !== null) return "wood";
      const regionSurface = regionField.surface(x, z);
      if (regionSurface) return regionSurface;
      if (Math.abs(x) < BROOK_SPAN_HALF_X) {
        const bp = brookProfileInto(x, brookScratchSurface);
        if (Math.abs(z - bp.centerZ) < bp.halfWidth + 0.25 && getTerrainBaseHeight(x, z) < 0.06) {
          return "water";
        }
      }
      if (Math.hypot(x, z + 1.6) < 4.8) return "stone";
      const rd = minRoadDistance(x, z);
      if (rd.dist < rd.halfWidth + 0.35) return "stone";
      for (const v of currentVillages) {
        const theme = resolveEffectiveVillageTheme(v);
        if (
          (v.overallTier >= 2 || theme !== "meadow")
          && Math.hypot(x - v.x, z - v.z) < v.radius
        ) {
          return "stone";
        }
      }
      return "grass";
    },
    getSurfaceMaterial(x, z) {
      if (getBridgeDeckHeight(x, z) !== null) return "wood";
      const regionSurface = regionField.surface(x, z);
      if (regionSurface) return regionSurface;
      if (Math.hypot(x, z + 1.6) <= 6.2) return "stone";
      const rd = minRoadDistance(x, z);
      if (rd.dist < rd.halfWidth + 0.35) return "stone";
      for (let i = 0; i < currentVillages.length; i += 1) {
        const v = currentVillages[i]!;
        if (Math.hypot(x - v.x, z - v.z) <= v.radius) {
          return "stone";
        }
      }
      return "grass";
    },
    getCameraOccluders() {
      return cameraOccluders;
    },
    queryCameraOccludersInBox(minX, minZ, maxX, maxZ, out) {
      out.length = 0;
      const n = occluderGrid.queryBox(minX, minZ, maxX, maxZ, occGridQueryScratch);
      for (let k = 0; k < n; k += 1) {
        out.push(cameraOccluders[occGridQueryScratch[k]!]!);
      }
      return out.length;
    },
    getLiveWorkshopEmitters() {
      return liveWorkshopEmitters;
    },
    getNearestBrookDist(x, z) {
      return distanceToBrookEdge(x, z);
    },
    getNearestForestDist(x, z) {
      if (forestAudioAnchors.length === 0) return 999;
      let minDist2 = Infinity;
      for (let i = 0; i < forestAudioAnchors.length; i += 1) {
        const a = forestAudioAnchors[i]!;
        const dx = x - a.x;
        const dz = z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < minDist2) minDist2 = d2;
      }
      return Math.max(0, Math.sqrt(minDist2) - 4.5);
    },
    ringParadeBell() {
      paradeBellRingRemaining = 2.25;
      paradeBellRingAge = 0;
    },
    setMailboxUnread(hasUnread) {
      mailboxHasUnread = hasUnread;
      mailboxUnreadGroup.visible = hasUnread;
    },
    setGraphicsQuality(quality) {
      currentGraphicsQuality = quality;
    },
    getActiveSmokeCount() {
      return smokeInstanced.count + activeSmokeInst.count;
    },
    syncPondFish(speciesIds) {
      const limit = Math.min(speciesIds.length, MAX_POND_FISH);
      activePondCount = limit;
      pondFishGroup.visible = limit > 0;
      for (let i = 0; i < pondSlots.length; i += 1) {
        const slot = pondSlots[i]!;
        if (i >= limit) {
          slot.root.visible = false;
          continue;
        }
        const speciesId = speciesIds[i]!;
        const vis = POND_SPECIES_VISUALS[speciesId] ?? POND_SPECIES_VISUALS["meadow_minnow"]!;
        slot.kind = vis.kind;
        slot.isRainbow = speciesId === "rainbow_carp";
        slot.root.visible = true;
        // 방생 어류 시인성 1.7× 확대 (작은 피라미·송사리도 연못에서 또렷하게 식별)
        slot.root.scale.setScalar(vis.scale * 1.7);
        slot.fishWrap.visible = vis.kind === "fish";
        slot.jellyWrap.visible = vis.kind === "jelly";
        slot.shellWrap.visible = vis.kind === "shell";
        slot.bottleWrap.visible = vis.kind === "bottle";
        if (vis.kind === "fish") {
          slot.fishMat.color.setHex(vis.hex);
          slot.fishMat.emissive.setHex(vis.hex).multiplyScalar(0.28);
          slot.finMat.color.setHex(vis.finHex);
        }
      }
    },
    syncVillageBiomeParticles(villages) {
      syncVillageBiomeParticlesInternal(villages);
    },
    getGroundHeight,
    getVillageTrophyStatuePos(villageId) {
      return villageTrophyEntries.get(villageId)?.statuePos ?? null;
    },
    isWalkable,
    getNavGrid() {
      return navGrid;
    },
    resolveMovement,
    update(dt, elapsed, nightFactor, sunDir, cameraQuat, getActorPosition, cameraPos, flightAlt = 0) {
      windTimeUniform.value = elapsed;
      meadowNightUniform.value = nightFactor;
      if (cameraPos) {
        applySceneLod(cameraPos.x, cameraPos.z, flightAlt);
      }
      const targetRain = currentWeather === "rain" ? 1 : 0;
      rainStrength += (targetRain - rainStrength) * Math.min(1, dt * 3.2);
      const targetSnow = currentWeather === "snow" ? 1 : 0;
      snowStrength += (targetSnow - snowStrength) * Math.min(1, dt * 2.4);
      if (snowStrength < 0.004 && targetSnow === 0) snowStrength = 0;
      else if (snowStrength > 0.996 && targetSnow === 1) snowStrength = 1;
      meadowSnowUniform.value = snowStrength;

      if (cameraPos) {
        regionStages.update({
          dt,
          elapsed,
          night: nightFactor,
          snow: snowStrength,
          rain: rainStrength,
          sunDir,
          quality: currentGraphicsQuality,
          cameraX: cameraPos.x,
          cameraZ: cameraPos.z,
        });
      }

      terrainMat.color.copy(terrainDayTint).lerp(
        terrainNightTint,
        nightFactor * (0.72 - snowStrength * 0.24),
      );
      if (rainStrength > 0.004) {
        // 비 올 때 촉촉하게 젖은 초원·흙바닥 색감 및 미세 광택 보정
        terrainMat.color.multiplyScalar(1 - rainStrength * 0.16);
      }
      terrainMat.roughness = 0.90 - rainStrength * 0.34 + snowStrength * 0.06;
      terrainMat.metalness = 0.02 + rainStrength * 0.07;
      // 176m 외곽 언덕·원경 수목 대기 원근 안개 색상을 낮·노을·밤·비·눈 시간대와 은은하게 동기화
      const sunsetWeight = Math.max(0, 1 - Math.abs(nightFactor - 0.38) * 2.6);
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
      if (rainStrength > 0.004) {
        meadowAtmoColorUniform.value.lerp(atmoRainColor, rainStrength * 0.48 * (1 - nightFactor * 0.65));
        meadowAtmoHighColorUniform.value.lerp(atmoHighRainColor, rainStrength * 0.48 * (1 - nightFactor * 0.65));
      }
      if (snowStrength > 0.004) {
        meadowAtmoColorUniform.value.lerp(
          nightFactor > 0.5 ? atmoSnowNightColor : atmoSnowDayColor,
          snowStrength * 0.38,
        );
        meadowAtmoHighColorUniform.value.lerp(
          nightFactor > 0.5 ? atmoHighSnowNightColor : atmoHighSnowDayColor,
          snowStrength * 0.44,
        );
      }
      horizonCanopyMat.color
        .copy(horizonCanopyDayTint)
        .lerp(horizonCanopyRainTint, rainStrength * 0.65)
        .lerp(horizonCanopySnowTint, snowStrength * 0.72)
        .lerp(horizonCanopyNightTint, nightFactor * 0.78);
      horizonTrunkMat.color.copy(horizonTrunkDayTint).lerp(horizonTrunkNightTint, nightFactor * 0.78);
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
      // 중앙 광장 「별빛 연못」 수면 카우스틱 · 야간 반사 · 우천 빗방울 파문 갱신
      pondWaterMat.uniforms["uTime"]!.value = elapsed;
      pondWaterMat.uniforms["uNight"]!.value = nightFactor;
      pondWaterMat.uniforms["uRain"]!.value = rainStrength;
      // 서쪽 언덕 「별빛 등대」 야간·노을 회전 볼류메트릭 빔 콘
      const lhBeamFade = smoothstep(0.16, 0.72, nightFactor);
      lighthouseBeamPivot.visible = lhBeamFade > 0.01;
      if (lighthouseBeamPivot.visible) {
        lighthouseBeamPivot.rotation.y = elapsed * 0.44;
        matLighthouseBeam.uniforms["uAlpha"]!.value = lhBeamFade * 0.34;
      }
      contactShadowMat.opacity = 0.94 - nightFactor * 0.26;
      if (windmillBlades.visible) {
        windmillBlades.rotation.z = -elapsed * 0.95;
      }
      for (const pivot of customBladePivots) {
        pivot.rotation.z = -elapsed * 0.95;
      }
      assetRegistry.update(dt);
      assetRegistry.setNightFactor(nightFactor);
      assetRegistry.setSnowFactor(snowStrength);
      for (const entry of villageTrophyEntries.values()) {
        entry.lanternArch?.update(elapsed, nightFactor, snowStrength, rainStrength, currentWeather);
        entry.statueOrnament?.update(elapsed, nightFactor, snowStrength);
      }

      // 구역 호버 부드러운 페이드 인/아웃 링 & 은은한 수직 아우라 + 선택 링 셰이더 갱신 (0-GC)
      const hoverActive = Boolean(
        lastHoveredDistrict && (!lastSelectedDistrict || lastHoveredDistrict.id !== lastSelectedDistrict.id),
      );
      const hoverTargetAlpha = hoverActive ? 1 : 0;
      hoverFadeAlpha += (hoverTargetAlpha - hoverFadeAlpha) * Math.min(1, dt * 9.5);
      if (hoverFadeAlpha < 0.008 && !hoverActive) {
        hoverFadeAlpha = 0;
      }
      if (hoverFadeAlpha > 0.01 && hoverDisplayedDistrict) {
        const pulse = 1.0 + Math.sin(elapsed * 2.4) * 0.022;
        const r = hoverDisplayedDistrict.radius;
        hoverHighlightMesh.visible = true;
        hoverHighlightMesh.scale.setScalar(r * (1.00 + 0.08 * hoverFadeAlpha) * pulse);
        hoverHighlightMat.uniforms["uTime"]!.value = elapsed;
        hoverHighlightMat.uniforms["uOpacity"]!.value = hoverFadeAlpha;
        hoverAuraMesh.visible = true;
        hoverAuraMesh.scale.set(
          r * (0.94 + 0.06 * hoverFadeAlpha) * pulse,
          0.55 + 0.32 * hoverFadeAlpha,
          r * (0.94 + 0.06 * hoverFadeAlpha) * pulse,
        );
        hoverAuraMat.opacity = hoverFadeAlpha * (0.10 + Math.sin(elapsed * 2.4) * 0.024);
      } else {
        hoverHighlightMesh.visible = false;
        hoverHighlightMat.uniforms["uOpacity"]!.value = 0;
        hoverAuraMesh.visible = false;
        hoverAuraMat.opacity = 0;
        if (!hoverActive) hoverDisplayedDistrict = null;
      }
      if (selectedHighlightMesh.visible) {
        selectedHighlightMat.uniforms["uTime"]!.value = elapsed;
      }

      // 모닥불 이중 셰이더 화염 + 숨 쉬는 숯불 디스크 + 상승 불티(ember)
      if (animatedFlames.length > 0) {
        matFlameOuter.uniforms["uTime"]!.value = elapsed;
        matFlameOuter.uniforms["uNight"]!.value = nightFactor;
        matFlameCore.uniforms["uTime"]!.value = elapsed;
        matFlameCore.uniforms["uNight"]!.value = nightFactor;
        matFlameCoal.uniforms["uTime"]!.value = elapsed;
        matFlameCoal.uniforms["uNight"]!.value = nightFactor;

        let emberIdx = 0;
        for (let i = 0; i < animatedFlames.length; i += 1) {
          const fl = animatedFlames[i]!;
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

      // 증분 캠프·업적 기념비 등장/퇴장 연출 진행
      stepDynamicLayerAnimations(dt);

      // 깃발 바람 물결 (InstancedMesh — 버텍스 천 파동 + 잔잔한 깃대 선회 + 캠프 등퇴장 연동)
      bannerClothTimeUniform.value = elapsed;
      if (animatedBanners.length > 0) {
        for (let i = 0; i < animatedBanners.length; i += 1) {
          const bm = animatedBanners[i]!;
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

      // F1 구역 Git 펄스 호박빛 페넌트 은은한 미풍 연출 (0-GC)
      if (activeGitPulsePennants.length > 0) {
        matGitPulsePennant.emissiveIntensity = 0.14 + nightFactor * 0.26;
        for (let i = 0; i < activeGitPulsePennants.length; i += 1) {
          const gp = activeGitPulsePennants[i]!;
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

      // Tier 5 성채 석조·등불 피니얼 및 기단 칼라 (차분한 동화풍 톤, 야간에만 은은한 등불 온기)
      if (animatedCrystals.length > 0) {
        matCrystal.emissiveIntensity = 0.06 + nightFactor * 0.54;
        for (let i = 0; i < animatedCrystals.length; i += 1) {
          const cr = animatedCrystals[i]!;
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

      // 루틴 미니 풍차 날개 회전 + 실행 중 등불 오라 + 확인 필요 알림 표식 (InstancedMesh 저비용)
      if (animatedRoutineWindmills.length > 0) {
        const speedLerp = Math.min(1, dt * 4.2);
        const fadeLerp = Math.min(1, dt * 5.0);
        let glowCount = 0;
        let attentionCount = 0;
        for (let i = 0; i < animatedRoutineWindmills.length; i += 1) {
          const wm = animatedRoutineWindmills[i]!;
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

      // 실시간 작업·질문·경보 상태 비콘 & 지면 펄스 링 (InstancedMesh 2 draw calls)
      if (animatedStatusBeacons.length > 0) {
        for (let i = 0; i < animatedStatusBeacons.length; i += 1) {
          const bc = animatedStatusBeacons[i]!;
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

      // 홀로그램 RTS 작전 깃발 부유 · 펄럭임 · 파동 링 애니메이션 (InstancedMesh 3 draw calls)
      if (activeDispatchFlags.length > 0) {
        matDispatchPennant.emissiveIntensity = 0.72 + nightFactor * 1.15;
        for (let i = 0; i < activeDispatchFlags.length; i += 1) {
          const fl = activeDispatchFlags[i]!;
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

      // 제독 메모 핀 부유 · 회전 애니메이션 (InstancedMesh 1 draw call)
      if (activeNotePins.length > 0) {
        matNotePin.emissiveIntensity = 0.85 + nightFactor * 1.15;
        for (let i = 0; i < activeNotePins.length; i += 1) {
          const pin = activeNotePins[i]!;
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

      // 구역 석조 표지석(정적 행렬은 syncLiveVillageStates에서 1회 베이크) & 활성/호버/선택 시에만 피어오르는 은은한 별빛 반딧불 오라
      if (activeHoloTables.length > 0) {
        const hoveredId = lastHoveredDistrict?.id;
        const selectedId = lastSelectedDistrict?.id;
        const auraColorsDirty =
          holoTablesVersion !== lastHoloAuraColorVersion
          || hoveredId !== lastHoloAuraHoveredId
          || selectedId !== lastHoloAuraSelectedId;
        let activeAuraCount = 0;
        for (let i = 0; i < activeHoloTables.length; i += 1) {
          const ht = activeHoloTables[i]!;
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
          lastHoloAuraColorVersion = holoTablesVersion;
          lastHoloAuraHoveredId = hoveredId;
          lastHoloAuraSelectedId = selectedId;
        }
      }

      // 활성 작업 구역 지붕 굴뚝 연기 입자 (부드러운 몽글 빌보드, 단일 InstancedMesh 1 draw call, 비활성 시 0)
      const isEcoQuality = currentGraphicsQuality === "eco";
      if (activeChimneySmokes.length > 0) {
        const puffsPerRoof = isEcoQuality ? 1 : SMOKE_PUFFS_PER_ROOF;
        let smokeIdx = 0;
        for (let i = 0; i < activeChimneySmokes.length; i += 1) {
          const cs = activeChimneySmokes[i]!;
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

      // 살아있는 생태계 1: 파스텔 나비 16마리 (비/눈/야간/eco/고고도 비행 자동 숨김)
      const butterfliesVisible =
        !isEcoQuality
        && flightAlt < 10.0
        && currentWeather !== "rain"
        && currentWeather !== "snow"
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
          const groundY = Math.max(0.2, getTerrainBaseHeight(bx, bz));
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

      // 중앙 퀘스트 게시판 긴급 알림 크리스탈/링 부유 애니메이션
      if (questAlertGroup.visible) {
        const bob = Math.sin(elapsed * 3.4) * 0.14;
        const pulse = 0.88 + Math.sin(elapsed * 4.8) * 0.16;
        questAlertGroup.position.set(WORLD_NOTICE_BOARD_POS.x, questBoardBaseY + 3.08 + bob, WORLD_NOTICE_BOARD_POS.z);
        questAlertCrystal.rotation.y = elapsed * 2.1;
        questAlertRing.scale.set(0.95 * pulse, 0.45, 0.95 * pulse);
        matQuestAlertCrystal.emissiveIntensity = 1.25 + nightFactor * 0.95 + Math.sin(elapsed * 4.8) * 0.25;
      }

      // 중앙 광장 「함대 소집 종 (Parade Bell)」 타종 진자 애니메이션 (2.25초 자연 감쇠)
      if (paradeBellRingRemaining > 0) {
        paradeBellRingAge += dt;
        paradeBellRingRemaining = Math.max(0, paradeBellRingRemaining - dt);
        const decay = Math.exp(-paradeBellRingAge * 1.25) * Math.min(1, paradeBellRingRemaining / 0.35);
        paradeBellSwingPivot.rotation.z = Math.sin(paradeBellRingAge * 13.5) * 0.54 * decay;
        matBronzeBell.emissiveIntensity = 0.24 + nightFactor * 0.40 + decay * 0.65;
      } else if (paradeBellSwingPivot.rotation.z !== 0) {
        paradeBellSwingPivot.rotation.z = 0;
        matBronzeBell.emissiveIntensity = 0.24 + nightFactor * 0.40;
      } else {
        matBronzeBell.emissiveIntensity = 0.24 + nightFactor * 0.40;
      }

      // 중앙 광장 「함대 우체통」 깃발 회전 + 미확인 황금 편지/스파클 부유
      const targetFlagAngle = mailboxHasUnread
        ? 0.08 + Math.sin(elapsed * 4.2) * 0.14
        : Math.PI * 0.46;
      mailboxFlagAngle += (targetFlagAngle - mailboxFlagAngle) * Math.min(1, dt * 8.5);
      mailboxFlagPivot.rotation.x = mailboxFlagAngle;
      matMailboxFlag.emissiveIntensity = mailboxHasUnread ? 0.45 + nightFactor * 0.40 : 0.12;
      if (mailboxUnreadGroup.visible) {
        const envBob = Math.sin(elapsed * 3.1) * 0.11;
        mailboxEnvelopeWrap.position.set(0, 1.88 + envBob, 0);
        mailboxEnvelopeWrap.rotation.set(0.12 * Math.sin(elapsed * 2.2), elapsed * 1.45, 0.08 * Math.cos(elapsed * 1.9));
        matMailboxEnvelope.emissiveIntensity = 0.55 + nightFactor * 0.65 + Math.sin(elapsed * 4.2) * 0.18;
        for (let i = 0; i < mailboxSparks.length; i += 1) {
          const sp = mailboxSparks[i]!;
          const ang = elapsed * 2.4 + (i / mailboxSparks.length) * Math.PI * 2;
          const rad = 0.28 + Math.sin(elapsed * 3.0 + i * 1.7) * 0.05;
          sp.position.set(Math.cos(ang) * rad, 1.86 + Math.sin(elapsed * 3.6 + i * 2.1) * 0.14, Math.sin(ang) * rad);
          const sc = 0.72 + Math.sin(elapsed * 5.2 + i * 2.0) * 0.28;
          sp.scale.setScalar(sc);
        }
      }

      // 중앙 광장 「별빛 연못」 방생 물고기·해파리·별조개·유리병 8자/유기적 유영 (0-GC)
      if (activePondCount > 0) {
        const pondCx = STARLIGHT_POND_POS.x;
        const pondCz = STARLIGHT_POND_POS.z;
        for (let i = 0; i < activePondCount; i += 1) {
          const slot = pondSlots[i]!;
          const t = elapsed * slot.speed + slot.phase;
          const ox = Math.sin(t) * slot.radiusX;
          const oz = Math.sin(t * 2.0 + 0.35) * slot.radiusZ * 0.68;
          const vx = Math.cos(t) * slot.radiusX * slot.speed;
          const vz = Math.cos(t * 2.0 + 0.35) * slot.radiusZ * 1.36 * slot.speed;
          const yaw = Math.atan2(vx, vz);

          if (slot.kind === "fish") {
            const wiggle = Math.sin(elapsed * 11.5 + slot.phase * 2.3);
            slot.root.position.set(pondCx + ox, pondWaterSurfaceY + slot.depthOffset + Math.sin(elapsed * 2.4 + slot.phase) * 0.014, pondCz + oz);
            slot.root.rotation.set(0, yaw + wiggle * 0.09, wiggle * 0.06);
            slot.fishTailPivot.rotation.y = wiggle * 0.44;
            if (slot.isRainbow) {
              pondRainbowColorScratch.setHSL((elapsed * 0.18 + i * 0.13) % 1, 0.78, 0.62);
              slot.fishMat.color.copy(pondRainbowColorScratch);
              slot.fishMat.emissive.copy(pondRainbowColorScratch).multiplyScalar(0.36);
            }
          } else if (slot.kind === "jelly") {
            const jx = Math.cos(t * 0.65) * 0.74;
            const jz = Math.sin(t * 0.65) * 0.68;
            const pulse = 1.0 + Math.sin(elapsed * 4.2 + slot.phase) * 0.12;
            slot.root.position.set(pondCx + jx, pondWaterSurfaceY + 0.02 + Math.sin(elapsed * 2.1 + slot.phase) * 0.04, pondCz + jz);
            slot.root.rotation.set(0, elapsed * 0.6 + slot.phase, 0);
            slot.jellyWrap.scale.set(pulse, 1 / Math.sqrt(pulse), pulse);
          } else if (slot.kind === "shell") {
            const sx = Math.cos(slot.phase * 1.9) * 0.86;
            const sz = Math.sin(slot.phase * 1.9) * 0.78;
            slot.root.position.set(pondCx + sx, pondWaterSurfaceY - 0.045, pondCz + sz);
            slot.root.rotation.set(0, slot.phase + Math.sin(elapsed * 1.2 + slot.phase) * 0.18, 0);
          } else {
            const bx = Math.sin(t * 0.45) * 0.64;
            const bz = Math.cos(t * 0.38) * 0.56;
            slot.root.position.set(pondCx + bx, pondWaterSurfaceY + 0.02 + Math.sin(elapsed * 3.1 + slot.phase) * 0.018, pondCz + bz);
            slot.root.rotation.set(Math.sin(elapsed * 2.2) * 0.12, elapsed * 0.45 + slot.phase, Math.cos(elapsed * 1.9) * 0.10);
          }
        }
        for (let i = 0; i < pondRippleMeshes.length; i += 1) {
          const rm = pondRippleMeshes[i]!;
          const rT = (elapsed * 0.34 + i * 0.5) % 1;
          const sc = 0.85 + rT * 4.4;
          rm.position.set(pondCx + (i === 0 ? -0.25 : 0.32), pondWaterSurfaceY + 0.015, pondCz + (i === 0 ? 0.18 : -0.22));
          rm.scale.set(sc, 1, sc);
          rm.material.opacity = (0.15 - nightFactor * 0.04) * smoothstep(0, 0.14, rT) * (1 - rT);
        }
      }

      // 살아있는 생태계 3: 시냇물 오리 가족·연잎·얼음 구멍 결빙 전환 (눈 날씨 결빙 시 오리·연잎 숨기고 얼음낚시 구멍 노출, 해빙 시 복원)
      const isRiverFrozen = snowStrength > 0.5;
      if (lilypadGroup) lilypadGroup.visible = !isRiverFrozen;
      if (iceHoleGroup) iceHoleGroup.visible = isRiverFrozen;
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

      // 살아있는 생태계 5: 바이옴별 국지 낙화·단풍·눈송이·민들레 단일 InstancedMesh (1 draw call, 0-GC)
      const effectiveBiomeCount = isEcoQuality
        ? Math.ceil(activeBiomeParticleCount * 0.35)
        : activeBiomeParticleCount;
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

      if (upgradeRingState) {
        upgradeRingState.age += dt;
        if (upgradeRingState.age >= upgradeRingState.maxAge) {
          upgradeRingState = null;
          upgradeRingMesh.visible = false;
        } else {
          const u = upgradeRingState.age / upgradeRingState.maxAge;
          const ease = 1 - Math.pow(1 - u, 3);
          const r = upgradeRingState.baseRadius * (0.65 + ease * 1.15);
          upgradeRingMesh.visible = true;
          upgradeRingMesh.position.set(upgradeRingState.x, upgradeRingState.y + u * 0.55, upgradeRingState.z);
          upgradeRingMesh.scale.set(r, 1, r);
          upgradeRingMat.opacity = (1 - u) * 0.85;
        }
      }

      matWindow.emissiveIntensity = 0.12 + nightFactor * 1.45;
      matLanternGlass.emissiveIntensity = 0.18 + nightFactor * 1.85;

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

      brookMat.uniforms["uTime"]!.value = elapsed;
      brookMat.uniforms["uNight"]!.value = nightFactor;
      brookMat.uniforms["uRain"]!.value = rainStrength;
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

      roadRibbonMat.uniforms["uNight"]!.value = nightFactor;
      (roadRibbonMat.uniforms["uSunDir"]!.value as Vector3).copy(sunDir);

      matWaterTile.uniforms["uTime"]!.value = elapsed;
      matWaterTile.uniforms["uNight"]!.value = nightFactor;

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
          const fy = Math.max(0.1, getTerrainBaseHeight(fx, fz)) + 0.65 + Math.sin(elapsed * 2.1 + seed.phase) * 0.38;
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
    },
    setCustomizerFoliageClearance(active, subjectX, subjectZ, camX, camZ) {
      customizerClearActiveUniform.value = active ? 1 : 0;
      if (active) {
        customizerClearSegUniform.value.set(subjectX, subjectZ, camX, camZ);
        const moved =
          !customizerGlbClearActive
          || Math.abs(subjectX - customizerGlbSubjX)
            + Math.abs(subjectZ - customizerGlbSubjZ)
            + Math.abs(camX - customizerGlbCamX)
            + Math.abs(camZ - customizerGlbCamZ) > 0.04;
        customizerGlbClearActive = true;
        customizerGlbSubjX = subjectX;
        customizerGlbSubjZ = subjectZ;
        customizerGlbCamX = camX;
        customizerGlbCamZ = camZ;
        if (moved) {
          syncCustomizerGlbFoliageClearance();
        }
      } else if (customizerGlbClearActive || customizerHiddenGlbMatrices.size > 0 || customizerHiddenObjects.size > 0) {
        customizerGlbClearActive = false;
        restoreAllCustomizerHiddenGlbFoliage();
      }
    },
    setFoliageSightFade(cam, targetA, targetB) {
      sightFadeUniforms.uSightCam.value.copy(cam);
      sightFadeUniforms.uSightTargetA.value.copy(targetA);
      sightFadeUniforms.uSightTargetB.value.copy(targetB);
    },
    getPlacedModelSamples() {
      return lastPlacedModelSamples;
    },
    getGitPulseFlagSummary() {
      return {
        activeDistricts: activeGitPulseDistrictCount,
        pennantCount: activeGitPulsePennants.length,
      };
    },
    notifyBootReady() {
      assetRegistry.notifyBootReady();
    },
    waitForInitialBuildings(onProgress, timeoutMs) {
      return assetRegistry.waitForInitialAssets(onProgress, timeoutMs);
    },
    dispose() {
      disposed = true;
      regionStages.dispose();
      for (const entry of outpostEntries.values()) {
        disposeOutpostEntry(entry);
      }
      outpostEntries.clear();
      for (const entry of villageTrophyEntries.values()) {
        disposeVillageTrophyEntry(entry);
      }
      villageTrophyEntries.clear();
      hiddenStaticPropMatrices.clear();
      customizerGlbClearGroups.length = 0;
      customizerHiddenGlbMatrices.clear();
      customizerClearableObjects.length = 0;
      customizerHiddenObjects.clear();
      flowerbedPlacements.length = 0;
      flowerbedCurbGeo.dispose();
      flowerbedSoilGeo.dispose();
      flowerbedFoliageGeo.dispose();
      flowerbedBlossomStdGeo.dispose();
      flowerbedBlossomSakuraGeo.dispose();
      disposeDynamicSignResources();
      disposeObjectTree(dynamicOutpostGroup);
      disposeObjectTree(dynamicTrophyGroup);
      disposeObjectTree(dynamicWorldGroup);
      disposeObjectTree(ecosystemButterflyGroup);
      disposeObjectTree(ecosystemKoiGroup);
      districtHitGroup.clear();
      districtHitTargets.length = 0;
      cameraOccluderObjects.length = 0;
      fishingSpotAnchors.length = 0;
      butterflyLayers.length = 0;
      koiLayers.length = 0;
      assetRegistry.dispose();
      textures.dispose();
      cloudInst.dispose();
      bannerInstanced.dispose();
      bannerInstGeo.dispose();
      flameOuterInst.dispose();
      flameCoreInst.dispose();
      flameCoalInst.dispose();
      flameEmberInst.dispose();
      flameOuterGeo.dispose();
      flameCoreGeo.dispose();
      flameCoalGeo.dispose();
      flameEmberGeo.dispose();
      disposeCanvasTexture(emberGlowTex);
      matFlameOuter.dispose();
      matFlameCore.dispose();
      matFlameCoal.dispose();
      crystalInst.dispose();
      crystalRingInst.dispose();
      routineRotorInst.dispose();
      routineRotorGeo.dispose();
      routineLanternGlowInst.dispose();
      routineGroundAuraInst.dispose();
      routineAttentionInst.dispose();
      statusBeaconInst.dispose();
      statusRingInst.dispose();
      dispatchPoleInst.dispose();
      dispatchPennantInst.dispose();
      dispatchHaloInst.dispose();
      gitPulsePoleInst.dispose();
      gitPulseFinialInst.dispose();
      gitPulsePennantInst.dispose();
      dispatchPoleGeo.dispose();
      dispatchPennantGeo.dispose();
      notePinInst.dispose();
      notePinGeo.dispose();
      holoTableInst.dispose();
      holoRingInst.dispose();
      activeSmokeInst.dispose();
      holoTableBaseGeo.dispose();
      holoRingGeo.dispose();
      matHoloRing.dispose();
      bladeHubGeo.dispose();
      bladeSparGeo.dispose();
      bladeSailGeo.dispose();
      bladeRibGeo.dispose();
      bellBodyGeo.dispose();
      bellRimGeo.dispose();
      bellClapperGeo.dispose();
      bellRopeGeo.dispose();
      bellTasselGeo.dispose();
      questAlertGeo.dispose();
      mailboxSignalGeo.dispose();
      mailboxEnvelopeGeo.dispose();
      mailboxSealGeo.dispose();
      mailboxSparkGeo.dispose();
      pondFishBodyGeo.dispose();
      pondFishTailGeo.dispose();
      pondJellyBellGeo.dispose();
      pondJellyTendrilGeo.dispose();
      pondShellGeo.dispose();
      pondBottleGeo.dispose();
      pondBottleCorkGeo.dispose();
      pondRippleGeo.dispose();
      duckBodyGeo.dispose();
      duckHeadGeo.dispose();
      duckBeakGeo.dispose();
      duckWingGeo.dispose();
      duckEyeGeo.dispose();
      dockIceHoleWaterGeo.dispose();
      dockIceHoleRimGeo.dispose();
      dockIceHoleRidgeGeo.dispose();
      lilypadGroup = null;
      iceHoleGroup = null;
      birdBodyGeo.dispose();
      birdWingGeo.dispose();
      biomeParticleInst.dispose();
      biomeParticleGeo.dispose();
      disposeCanvasTexture(biomePetalTex);
      horizonTrunkInst.dispose();
      horizonTrunkGeo.dispose();
      horizonCanopyInst.dispose();
      horizonCanopyGeo.dispose();
      lighthouseBeamGeo.dispose();
      matLighthouseBeam.dispose();
      pondWaterGeo.dispose();
      pondWaterMat.dispose();
      smokeInstanced.dispose();
      smokeGeo.dispose();
      disposeCanvasTexture(smokePuffTex);
      upgradeSparkInst.dispose();
      upgradeSparkGeo.dispose();
      upgradeSparkMat.dispose();
      upgradeRingGeo.dispose();
      upgradeRingMat.dispose();
      signPlaqueGeo.dispose();
      stoneGatePlaqueGeo.dispose();
      woodGatePlaqueGeo.dispose();
      fallbackStoneGatePlaqueGeo.dispose();
      woodGateBannerGeo.dispose();
      stoneGateBannerGeo.dispose();
      directionPlaqueGeo.dispose();
      fishingPlaqueGeo.dispose();
      signPostGeo.dispose();
      signHardwareGeo.dispose();
      topArmGeo.dispose();
      botArmGeo.dispose();
      roundtableWoodGeo.dispose();
      compassGeo.dispose();
      fountainGeo.dispose();
      districtHitGeo.dispose();
      hoverAuraGeo.dispose();
      highlightGeo.dispose();
      hoverHighlightMat.dispose();
      selectedHighlightMat.dispose();
      terrainGeo.dispose();
      terrainMat.dispose();
      brookGeo.dispose();
      brookMat.dispose();
      roadDepthPrepassMat.dispose();
      roadRibbonMat.dispose();
      matWaterTile.dispose();
      for (let ci = 0; ci < grassChunks.length; ci += 1) {
        grassChunks[ci]!.dispose();
      }
      grassBladeGeo.dispose();
      grassMat.dispose();
      for (let ci = 0; ci < flowerChunks.length; ci += 1) {
        flowerChunks[ci]!.dispose();
      }
      flowerHeadGeo.dispose();
      flowerMat.dispose();
      lodInstancedMeshes.length = 0;
      fireflyInstanced.dispose();
      fireflyGeo.dispose();
      fireflyMat.dispose();
      for (const mat of sharedMaterials) mat.dispose();
      sharedMaterials.length = 0;
      scene.remove(root);
    },
  };
}
