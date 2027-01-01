import { framedSubjects } from "./photo-missions.js";
import { createPlaceOcclusionTest, type PlaceAnchor, type PlaceProjection } from "./place-projection.js";
import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "./regions/naval-base/layout.js";
import { HALL_FRONT, PLAZA, PLAZA_LAYOUT, ROUNDTABLE_VIEWER, WORLD_CAMPFIRE_BENCH_POS, WORLD_GUILD_HALL_POS, WORLD_NOTICE_BOARD_POS, WORLD_ROUNDTABLE_POS } from "./plaza-layout.js";
import { outfitHat } from "../../../character/props/prop-outfit.js";
import type { WorldWardrobe } from "../props/contract.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  BasicDepthPacking,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  Frustum,
  GLSL3,
  Group,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedMesh,
  Light,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  NormalBlending,
  type Object3D,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Raycaster,
  Scene,
  ShaderChunk,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
  Line,
  Points,
  Sprite,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

import {
  buildWorldActorRigSignature,
  resolveWorldCommodoreGiftHat,
} from "../../shared/world-actor-identity.js";
import {
  WORLD_ADMIRAL_ACTOR_ID,
  WORLD_ADMIRAL_IDLE_TRICKS,
  computeVillageTrophyStatuePos,
  computeVillageWindmillPos,
  type WorldActorEmote,
  type WorldActorSpec,
  type WorldAdmiralCape,
  type WorldAdmiralHat,
  type WorldAdmiralIdleTrick,
  type WorldAdmiralRuntimeState,
  type WorldAdmiralStarState,
  type WorldAdmiralStyle,
  type WorldAdmiralTrail,
  type WorldAdmiralTrickStatus,
  type WorldCameraMode,
  type WorldChoreographyCommand,
  type WorldDistrictSpec,
  type WorldGraphicsQuality,
  type WorldInteractionMode,
  type WorldLifecycleState,
  type WorldMemoryConsolidationAuraInput,
  type WorldPlayerEmote,
  type WorldScreenLabel,
  type WorldSnapshot,
  type WorldTimeMode,
  type WorldVillageSpec,
  type WorldWeatherMode,
  type WorldWorkTicker,
} from "../../shared/world-types.js";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { PLUSH_VIVID_TONES } from "../../../character/look/mongle-palette.js";
import {
  applyActorConversingOverrideInto,
  computeActorLiftInto,
  type ActorCommandReactionKind,
  type MutableActorLiftResult,
  type MutableActorPoseSurface,
} from "../../../character/motion/actor-presentation-policy.js";
import { trackBootPrograms } from "./boot-programs.js";
import { createShaderPace, takeSubmittable } from "./boot-shader-pace.js";
import { fishingSpotAt } from "./regional-fishing.js";
import { brookProfile, distanceToBrookEdge } from "./brook-geometry.js";
import {
  createActivityStorageReader,
  isRestingWorldMonggle,
  resolveWorldSeason,
  type ActivityLocalizedText,
  type WorldActivityEngineFrame,
  type WorldActivityStorage,
  type WorldChallengeControls,
  type WorldCameraOverrideSpec,
  type WorldRestingMonggleQuery,
  type WorldRestingMonggleSnapshot,
  type WorldRideHandle,
  type WorldSeatSpec,
} from "../activities/activity-contract.js";
import { createWorldActivityRuntime } from "../activities/activity-runtime.js";
import { WORLD_ACTIVITIES } from "../activities/index.js";
import type { WorldRegionId } from "./regions/region-contract.js";
import { createAdmiralMeteor } from "./duty-meteor.js";
import { updateNavalOperations } from "./regions/naval-base/operations.js";
import { createExpeditions } from "./expeditions.js";
import type { WorldExpedition } from "../../shared/world-types.js";
import type { DutyFlightLayout } from "./duty-flights.js";
import { createChoreographyDirector, type LiveActorMotion } from "./choreography-director.js";
import type { StandupActorPresentationState } from "../standup/standup-choreography-hook.js";
import type { RoundtableActorPresentationState } from "../roundtable/roundtable-choreography-hook.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "./meadow-shaders.js";
import {
  createFishingController,
  type CompanionAnglerPose,
  type FishingEnvContext,
  type FishingReelResult,
  type WorldFishingPhase,
} from "./fishing-controller.js";
import {
  createLivingWorkflowFx,
  type OperationFlagFxInput,
  type SharedTheaterArcInput,
  type SharedTheaterNodeInput,
  type SkyRingPositionOut,
  type WorkingVillageFxInput,
} from "./living-workflow-fx.js";
import { createAdmiralAuraFx } from "./admiral-aura-fx.js";
import {
  applyPlayerAdmiralRigPresentation,
  createAdmiralIdleTrickScheduler,
} from "./admiral-trick-presentation.js";
import { createChristmasDecorations } from "./christmas-decorations.js";
import { type ContactTilt, createContactTilt, updateContactTilt } from "./contact-tilt.js";
import { acquireUnitGeometries, releaseUnitGeometries } from "./instanced-buckets.js";
import { createSupplyCrate, type SupplyCratePlacement } from "./supply-crate.js";
import { createMeadowScene, MAILBOX_POS, PARADE_BELL_POS, STARLIGHT_POND_POS } from "./meadow-scene.js";
import {
  acquireSharedMongleRigResources,
  createMongleActorRig,
  releaseSharedMongleRigResources,
  type MongleActorRig,
} from "../../../character/actor/mongle-actor-rig.js";
import type { WorldAnimMode, WorldExpression } from "../../../character/motion/actor-motion.js";
import {
  createPlayerAndCameraController,
  type CameraFocusFraming,
  type CameraOccluder,
  type CinemaAvatarOccluder,
  type CinemaCameraTarget,
  type LandingTargetOptions,
  type ResolvedLanding,
} from "./player-controller.js";
import { createSkyAndLighting, SHADOW_SNAP_STEP } from "./sky-and-lighting.js";
import {
  clearWorldPerfStats,
  createVillageAuraController,
  publishWorldPerfStats,
} from "./village-aura-controller.js";
import {
  getVillageSkyPinPriority,
  resolveVillageAuraState,
  resolveVillageWorkSource,
} from "../village-aura-state.js";
import {
  playActivitySfx,
  playBarrelRoll,
  playEmoteSparkle,
  playFireworkBurst,
  playFishingBite,
  playFishingCast,
  playFishingCatch,
  playFootstep,
  prewarmWorldAudio,
  playJump,
  playLevelUpFanfare,
  playMeteorDive,
  playMeteorImpact,
  playMongleChirp,
  playParadeBell,
  playRallyHorn,
  playSkyRingPass,
  playStarBoost,
  playStarTakeoffAscend,
  playStarTakeoffCharge,
  setBgmEnabled,
  setRainAmbience,
  setWorldAudioSuspended,
  updateBgmEnvironment,
  updateSpatialAmbience,
  type WorldFootstepSurface,
} from "./world-audio.js";
import {
  WORLD_CAMERA_FAR,
  WORLD_DISTRICT_PICK_MAX_DIST,
  WORLD_GROUND_PICK_CLAMP,
  WORLD_GROUND_PICK_MAX_DIST,
  WORLD_LANDMARK_PICK_MAX_DIST,
  WORLD_PLAZA_PROP_PICK_MAX_DIST,
  WORLD_TROPHY_PICK_MAX_DIST,
} from "./world-scale.js";

/**
 * Three.js 0.187 메인 초원 월드 런타임 (성능 최적화 + 심시티 마을·구역 연동).
 *
 * - 단일 WebGL2 MSAA 렌더 타깃(`antialias: false`로 백버퍼 중복 MSAA 제거) + `PCFShadowMap` + `DPR ≤ 1.5`
 * - 주간(`nightFactor ≤ 0.02 && !hasActiveFx()`) `UnrealBloomPass` 자동 우회 + 야간 반해상도 블룸
 * - `skyLighting.updateShadowFocus()`로 56m 심시티 마을 전역 그림자 추적
 * - 2D 라벨 좌표는 React state 대신 Direct-DOM `onFramePositions`(스크래치 재사용)로 전달해
 *   유휴·카메라 이동 중 React 리렌더를 0Hz로 유지한다.
 */

export interface WorldRenderStats {
  readonly calls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly programs: number;
  readonly bloomEnabled: boolean;
}

export interface WorldActorLabelMeta {
  readonly actorId: string;
  readonly commodoreId?: string | undefined;
  readonly name: string;
  readonly role: WorldScreenLabel["role"];
  readonly tone: WorldScreenLabel["tone"];
  readonly quaker: WorldScreenLabel["quaker"];
  readonly speech: string;
  readonly workStep?: string | null | undefined;
  readonly workTicker?: WorldWorkTicker | null | undefined;
  readonly state?: WorldActorSpec["state"] | undefined;
  readonly isNearPlayer: boolean;
  readonly isSelected: boolean;
  readonly needsAttention: boolean;
  readonly delegatedAskCount?: number | undefined;
}

export interface WorldFrameActorPosition {
  actorId: string;
  x: number;
  y: number;
  hitX: number;
  hitY: number;
  hitRadius: number;
  distance: number;
  /** 플레이어(제독) 기준 실제 수평 거리(m) — 카메라 줌과 무관하게 광장·현재 마을 이름표 가시성 판정용. */
  playerDist?: number;
  visible: boolean;
  isDistant: boolean;
  /** 거리·포커스 기반 2D 라벨 불투명도 LOD (0.38..1.0). */
  opacity?: number;
  /** 거리·포커스 기반 2D 라벨 스케일 LOD (0.84..1.0). */
  scale?: number;
  /** 말풍선과 상호작용 힌트 겹침 방지 수직 오프셋(px). */
  speechOffsetY?: number;
}

export interface WorldFrameVillagePosition {
  villageId: string;
  commodoreId: string;
  x: number;
  y: number;
  distance: number;
  visible: boolean;
}

export interface WorldFramePointPosition {
  x: number;
  y: number;
  visible: boolean;
}

export interface WorldFrameRingGuide {
  visible: boolean;
  xPx: number;
  yPx: number;
  xPct: number;
  yPct: number;
  angleRad: number;
  distM: number;
  deltaY: number;
}

export interface WorldFrameOverlayPositions {
  readonly actors: readonly WorldFrameActorPosition[];
  readonly actorCount: number;
  readonly player: WorldFramePointPosition;
  readonly playerWorldX: number;
  readonly playerWorldZ: number;
  readonly playerYaw: number;
  readonly nearActorDist: number;
  readonly brookEdgeDist: number;
  readonly villages: readonly WorldFrameVillagePosition[];
  readonly villageCount: number;
  readonly hoveredDistrict: WorldFramePointPosition;
  readonly hoveredTrophyStatue: WorldFramePointPosition;
  projectPlace(anchor: PlaceAnchor, out: PlaceProjection): boolean;
  readonly ringGuide: WorldFrameRingGuide;
}

export type WorldCinemaStopStatus = "attention" | "working" | "idle" | "landmark";

export interface WorldCinemaStopSummary {
  readonly key: string;
  readonly label: string;
  readonly actorId: string | null;
  readonly commodoreId: string | null;
  readonly status: WorldCinemaStopStatus;
}

export interface WorldCinemaSpotlightInfo {
  readonly label: string;
  readonly actorId: string | null;
  readonly commodoreId: string | null;
  readonly index: number;
  readonly total: number;
  readonly activeOnly: boolean;
  readonly activeCount: number;
  readonly stops: readonly WorldCinemaStopSummary[];
}

export interface WorldRuntimeBootProgress {
  readonly stage: "building_scene" | "compiling_shaders" | "loading_buildings" | "ready";
  readonly progress: number;
  readonly completedCount?: number | undefined;
  readonly totalCount?: number | undefined;
}

export interface WorldRuntimeConfig {
  readonly supplyPlacement: SupplyCratePlacement;
  readonly dutyFlightLayout?: DutyFlightLayout;
  readonly canvas: HTMLCanvasElement;
  readonly getFuzz: () => number;
  readonly isReducedMotion: () => boolean;
  readonly isLowerUnfocusedFrameRate: () => boolean;
  /**
   * 열린 좌측 인월드 드로어의 오른쪽 경계(캔버스 좌측 기준 CSS px, 없으면 0).
   * 대화·원탁 카메라가 드로어 오른쪽 가시 영역 가운데에 대상을 잡는 데 쓴다.
   */
  readonly getDrawerEdgePx?: (() => number) | undefined;
  readonly onNearActorChanged: (actorId: string | null) => void;
  /** WASD 입력 등으로 하늘 조망 모드가 자동 해제될 때 스토어와 동기화한다. */
  readonly onOverviewAutoExit?: (() => void) | undefined;
  /** 모닥불 벤치 불멍 중 WASD/Space로 자동 기상할 때 스토어와 동기화한다. */
  readonly onCampfireStandUp?: (() => void) | undefined;
  /** 관전/작업 동반자 시네마 모드의 현재 스포트라이트 대상이 바뀔 때 메타 정보를 전달한다. */
  readonly onCinemaSpotlight?: ((info: WorldCinemaSpotlightInfo | null) => void) | undefined;
  /** 동행 해제 시 호출한다. 목표 비행에는 별도 대사나 알림을 띄우지 않는다. */
  readonly onCompanionDutyReturn?: ((actorId: string, actorName: string, silent: boolean) => void) | undefined;
  /** 하늘 순찰 중 별빛 링을 통과할 때 누적 콤보와 부스트 발동 여부를 전달한다. */
  readonly onSkyRingPass?: ((combo: number, boostTrigger: boolean) => void) | undefined;
  /** 별똥별 유성 급강하로 지면에 착지한 순간 호출된다 (`fromSky === true`일 때만 실제 하늘 비행 착지). */
  readonly onMeteorLanded?: ((fromSky: boolean, x: number, z: number) => void) | undefined;
  /** 중앙 광장 함대 소집 종 근접 여부가 바뀔 때 호출된다(edge-triggered). */
  readonly onNearParadeBellChange?: ((near: boolean) => void) | undefined;
  /** 중앙 광장 함대 우체통 근접 여부가 바뀔 때 호출된다(edge-triggered). */
  readonly onNearMailboxChange?: ((near: boolean) => void) | undefined;
  /** 중앙 광장 별빛 연못 근접 여부가 바뀔 때 호출된다(edge-triggered). */
  readonly onNearPondChange?: ((near: boolean) => void) | undefined;
  /** 시냇가 낚시 가능 수변 근접 여부가 바뀔 때 호출된다(edge-triggered). */
  readonly onNearFishingWaterChange?: ((near: boolean) => void) | undefined;
  /** 힐링 낚시 단계가 바뀔 때 호출된다. */
  readonly onFishingPhaseChange?: ((phase: WorldFishingPhase) => void) | undefined;
  /** 입질 윈도우를 놓쳐 물고기가 도망쳤을 때 호출된다. */
  readonly onFishingMissed?: (() => void) | undefined;
  /** 액터 라벨의 구조적 변화(목록·말풍선·근접·선택·주의 상태)가 있을 때만 호출된다(평시 0Hz). */
  readonly onLabelsStructureChanged: (labels: readonly WorldActorLabelMeta[]) => void;
  /** 매 프레임 DOM `style.transform` 직접 갱신용 스크래치 좌표 콜백(React 리렌더 0). */
  readonly onFramePositions: (positions: WorldFrameOverlayPositions) => void;
  /** WebGL 컨텍스트 유실/복구 시 UI 복구 안내와 동기화한다. */
  readonly onContextLost?: (() => void) | undefined;
  readonly onContextRestored?: (() => void) | undefined;
  /** 초기 셰이더 예열 시작("compiling") 및 첫 WebGL 프레임 완료("ready") 상태를 UI 베일과 동기화한다. */
  readonly onBootStateChange?: ((state: "compiling" | "ready") => void) | undefined;
  /** 진입 준비 단계(씬·액터 배치 → 셰이더 → 가까운 건물 → 첫 선명 프레임 완료)의 실시간 진행률을 보고한다. */
  readonly onBootProgress?: ((progress: WorldRuntimeBootProgress) => void) | undefined;
  /** 내 캐릭터(`playerRig`) 5초 유휴 대기 트릭 및 직접 조작 우선 상태가 바뀔 때 보고한다. */
  readonly onAdmiralTrickStatusChange?: ((status: WorldAdmiralTrickStatus) => void) | undefined;
  /** 공용 활동 틀: 착석 상태 변경 콜백. */
  readonly onActivitySeatChange?: ((seat: WorldSeatSpec | null) => void) | undefined;
  /** 공용 활동 틀: 탈것 탑승/하차 변경 콜백. */
  readonly onActivityRideChange?: ((rideId: string | null) => void) | undefined;
  /** 공용 활동 틀: 탈것 동적 안내 배너 문구 변경 콜백(글이 바뀔 때만 호출). */
  readonly onActivityRideBannerChange?: ((text: ActivityLocalizedText | null) => void) | undefined;
  /** 공용 활동 틀: 3D 스테이지에서 저장·로케일·토스트 접근용 브리지. */
  readonly getActivityStorage?: (() => WorldActivityStorage) | undefined;
  readonly getActivityChallenge?: ((activityId: string) => WorldChallengeControls) | undefined;
  readonly getActivityLocale?: (() => ConsoleLocale | undefined) | undefined;
  readonly onActivityToast?: ((message: string | ActivityLocalizedText) => void) | undefined;
}

export interface WorldPlayerScreenSpot {
  /** 발 가운데 viewport CSS 좌표. */
  readonly x: number;
  readonly y: number;
  /** 발에서 정수리까지의 화면 높이(CSS px). */
  readonly size: number;
}

export interface WorldPlayerScreenSpotReading {
  readonly spot: WorldPlayerScreenSpot | null;
  readonly sceneHidden: boolean;
}

interface FlightLanding {
  readonly village: WorldVillageSpec | null;
  readonly district: WorldDistrictSpec | null;
  readonly landing: ResolvedLanding;
  readonly guideFrom: Vector3 | null;
}

export interface WorldRuntimeHandle {
  applySnapshot(snapshot: WorldSnapshot): void;
  setMode(options: {
    readonly lifecycle: WorldLifecycleState;
    readonly resumeDive?: boolean | undefined;
    readonly timeMode: WorldTimeMode;
    readonly cameraMode: WorldCameraMode;
    readonly interactionMode: WorldInteractionMode;
    readonly selectedActorId: string | null;
    readonly standupChatFocusActorId?: string | null | undefined;
    readonly overlayLocked?: boolean | undefined;
  }): void;
  /** 숨겨진 상주 상태에서 복귀할 때 캔버스/카메라 종횡비를 즉시 동기화한다. */
  syncSize(): void;
  setOverviewMode(enabled: boolean): void;
  setAuroraEnabled(enabled: boolean): void;
  setCinemaMode(enabled: boolean): void;
  setCinemaPaused(paused: boolean): void;
  stepCinemaSpotlight(delta: number): void;
  setCinemaActiveOnly(activeOnly: boolean): void;
  selectCinemaSpotlight(indexOrKey: number | string): void;
  setGraphicsQuality(quality: WorldGraphicsQuality): void;
  setWeather(mode: WorldWeatherMode): void;
  /** 도전하는 동안의 안개(0~1). 날씨 안개에 더해진다. */
  setActivityFog(amount: number): void;
  triggerRainbow(durationSec?: number): void;
  setOutfits(outfits: WorldWardrobe["outfits"]): void;
  setAdmiralStyle(style: WorldAdmiralStyle): void;
  setAdmiralStyle(
    tone: IdentityTone,
    hat: WorldAdmiralHat,
    cape?: WorldAdmiralCape,
    trail?: WorldAdmiralTrail,
  ): void;
  /** 단일 제독(`playerRig`) 4상태 오라·위임 `openAsks` 양쪽 `?` 배지·유휴 트릭 억제 상태를 동기화한다. */
  setAdmiralLiveState(state: WorldAdmiralRuntimeState): void;
  /** 현재 `playerRig` 좌표에서 대상 사령관 마을로 별빛 위임 빛줄기·전령 모트를 발사한다. */
  triggerAdmiralDelegationBeam(commodoreId: string, kind?: "delegate" | "report" | "ask"): boolean;
  /** 공용 5종 대기 트릭을 수동 재생한다(모닥불·포토·비행·직접 조작 중에는 무시). */
  triggerAdmiralIdleTrick(trick: WorldAdmiralIdleTrick): boolean;
  /** 캔버스 좌표가 내 캐릭터(`playerRig`) 히트 영역에 닿았는지 판정한다. */
  pickPlayerAt(clientX: number, clientY: number): boolean;
  /** 내 캐릭터(`playerRig`)의 발 가운데 viewport CSS 좌표와 화면 높이를 반환한다. */
  getPlayerScreenSpot(): WorldPlayerScreenSpotReading;
  /** 콘솔·갑판 전환 중 3D 월드 제독(및 오라·피킹)을 일시 숨긴다. */
  setAdmiralHandoffHidden(hidden: boolean): void;
  setCommodoreGifts(gifts: Readonly<Record<string, WorldAdmiralHat>>): void;
  setCustomizerMode(open: boolean, focusActorId?: string | null, centerX?: number, widthFraction?: number): void;
  triggerCustomizerPreviewBounce(view?: "front" | "back"): void;
  setPhotoFov(fov: number | null): void;
  setCampfireSit(sitting: boolean): void;
  setSeat(seat: WorldSeatSpec | null): void;
  getActiveSeat(): WorldSeatSpec | null;
  startRide(ride: WorldRideHandle): boolean;
  stopRide(): void;
  getActiveRideId(): string | null;
  setCameraOverride(spec: WorldCameraOverrideSpec | null): void;
  getCameraOverride(): WorldCameraOverrideSpec | null;
  getRestingMonggles(filter?: WorldRestingMonggleQuery): readonly WorldRestingMonggleSnapshot[];
  sendActivityCommand(activityId: string, command: string, payload?: unknown): void;
  readonly village: import("./scene/village-field.js").VillageField;
  pickVillageGround(x: number, y: number): { x: number; z: number } | null;
  getCurrentRegionId(): WorldRegionId | null;
  getNightFactor(): number;
  isRainbowActive(): boolean;
  setCompanionActors(actorIds: readonly string[]): void;
  triggerWelcomeBriefing(speech: string): void;
  spawnJointMissionArch(fromX: number, fromZ: number, toX: number, toZ: number, colorHex?: number): void;
  setSharedTheaterArcs(
    arcs: readonly SharedTheaterArcInput[],
    nodes?: readonly SharedTheaterNodeInput[],
  ): void;
  setSupplyBoxCount(count: number): void;
  pickSupplyCrateAt(clientX: number, clientY: number): boolean;
  setMailboxUnread(hasUnread: boolean): void;
  pickMailboxAt(clientX: number, clientY: number): boolean;
  setPondView(open: boolean): void;
  pickPondAt(clientX: number, clientY: number): boolean;
  syncPondFish(speciesIds: readonly string[]): void;
  setOperationFlag(flag: OperationFlagFxInput | null, targetCommodoreId?: string | null): void;
  triggerVillageFirework(villageId?: string): void;
  triggerMemoryConsolidationAura(input: WorldMemoryConsolidationAuraInput): void;
  triggerStandupCelebration(actorId: string, options?: { readonly grand?: boolean }): void;
  syncStandupParticipants(
    participants: readonly StandupActorPresentationState[],
    active: boolean,
  ): void;
  rallyForStandup(viewerX?: number, viewerZ?: number): void;
  focusStandupActor(actor: StandupActorPresentationState): void;
  syncRoundtableParticipants(
    participants: readonly RoundtableActorPresentationState[],
    active: boolean,
  ): void;
  rallyForRoundtable(participants: readonly RoundtableActorPresentationState[]): void;
  approachRoundtable(): boolean;
  focusRoundtablePavilion(): void;
  releaseRoundtableFocus(): void;
  triggerRoundtableSpeak(actorId: string, mentionedActorIds: readonly string[]): void;
  triggerRoundtableDirectiveReaction(
    participantActorIds: readonly string[],
    mentionedActorIds: readonly string[],
  ): void;
  triggerPhotoGroupPose(): void;
  triggerAdmiralEmote(emote: "cheer" | "wave" | "clap" | "twirl" | "stardust" | "sit"): void;
  photoMissions(): ReturnType<typeof framedSubjects>;
  captureSnapshotDataUrl(): string | null;
  /** 지금 장면을 한 장 그려 돌려준다. 첫 프레임 전이거나 그릴 수 없으면 null. */
  captureFrame(): HTMLCanvasElement | null;
  rallyAllToPlaza(): void;
  /** (#5) 현재 위치(광장 또는 마을)에서 따뜻한 종이 풍등 축제를 띄운다. */
  launchSkyLanternFestival(): void;
  ringParadeBell(rallySpeech: string, options?: { readonly skipRally?: boolean }): number;
  startFishing(): boolean;
  reelFishing(commodoreNames: readonly string[]): FishingReelResult;
  cancelFishing(): void;
  playPlayerEmote(emote: WorldPlayerEmote): void;
  setDistrictHighlight(hovered: WorldDistrictSpec | null, selected: WorldDistrictSpec | null): void;
  setHoveredTrophyVillage(village: WorldVillageSpec | null): void;
  setHoveredActor(actorId: string | null): void;
  setPlayerHovered(hovered: boolean): void;
  setDispatchFlags(flags: readonly { readonly x: number; readonly z: number; readonly tone: IdentityTone }[]): void;
  setDistrictNotePins(pins: readonly { readonly x: number; readonly z: number }[]): void;
  triggerLevelUpCelebration(x: number, z: number, tone?: IdentityTone): void;
  setQuestBoardAlert(urgentCount: number): void;
  focusDistrict(district: WorldDistrictSpec | null): void;
  spawnCourierBetweenActors(fromActorId: string, targetName: string): void;
  spawnCourierBetweenVillages(fromVillage: WorldVillageSpec, toVillage: WorldVillageSpec): void;
  runChoreography(cmd: WorldChoreographyCommand): boolean;
  isActorSettled(actorId: string): boolean;
  playEmote(actorId: string, emote: WorldActorEmote): void;
  triggerCommandReaction(
    actorId: string,
    kind: ActorCommandReactionKind,
    options?: { readonly enabled?: boolean },
  ): boolean;
  approachActor(actorId: string, options?: { readonly animate?: boolean | undefined }): boolean;
  teleport(x: number, z: number, options?: LandingTargetOptions): boolean;
  teleportToVillage(village: WorldVillageSpec): boolean;
  spawnAtVillage(village: WorldVillageSpec): void;
  diveToPoint(landing: ResolvedLanding): void;
  setLandingPreview(pick: FlightLanding | null): void;
  pushSpeech(actorId: string, text: string): void;
  pickActorAt(clientX: number, clientY: number): string | null;
  pickExpeditionAt(clientX: number, clientY: number): WorldExpedition | undefined;
  pickDistrictAt(clientX: number, clientY: number): WorldDistrictSpec | null;
  pickVillageAt(clientX: number, clientY: number): WorldVillageSpec | null;
  landingViewChanged(): boolean;
  pickFlightLandingAt(clientX: number, clientY: number): FlightLanding | null;
  pickNoticeBoardAt(clientX: number, clientY: number): boolean;
  pickGuildHallAt(clientX: number, clientY: number): boolean;
  pickRoundtableAt(clientX: number, clientY: number): boolean;
  pickCampfireBenchAt(clientX: number, clientY: number): boolean;
  pickWindmillAt(clientX: number, clientY: number): WorldVillageSpec | null;
  pickTrophyStatueAt(clientX: number, clientY: number): WorldVillageSpec | null;
  getVillageTrophyStatuePos(villageId: string): { readonly x: number; readonly y: number; readonly z: number } | null;
  getActorScreenAnchor(actorId: string): WorldScreenLabel | null;
  getRenderStats(): WorldRenderStats;
  dispose(): void;
}

function projectPointInto(
  worldPos: Vector3,
  viewProj: Matrix4,
  cssW: number,
  cssH: number,
  out: PlaceProjection,
): boolean {
  const e = viewProj.elements;
  const x = worldPos.x;
  const y = worldPos.y;
  const z = worldPos.z;
  const cx = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
  const cy = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
  const cw = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
  if (cw <= 0.15) return false;
  out.x = ((cx / cw) * 0.5 + 0.5) * cssW;
  out.y = (0.5 - (cy / cw) * 0.5) * cssH;
  out.w = cw;
  return true;
}

const MAX_VISIBLE_VILLAGE_SIGNS = 6;
const MAX_OVERVIEW_VILLAGE_SIGNS = 5;
const MAX_VILLAGE_SIGN_SLOTS = Math.max(MAX_VISIBLE_VILLAGE_SIGNS, MAX_OVERVIEW_VILLAGE_SIGNS);
const MAX_VILLAGE_SIGN_DIST = 86;
const MAX_OVERVIEW_SIGN_DIST = 260;
const MAX_ACTOR_LABEL_DIST = 58;
const MAX_TICKER_ACTOR_LABEL_DIST = 160;
const MAX_PLAYER_LABEL_DIST = 44;
const VIEWPORT_MARGIN_X = 160;
const VIEWPORT_MARGIN_Y = 120;
const TOP_SIGN_SAFE_Y = 54;
const TOP_ACTOR_LABEL_SAFE_Y = 44;
const WORKSHOP_FX_INTERVAL_SEC = 0.34;
const MAX_ACTOR_AO_BLOBS = 64;
const EMPTY_OCCLUDERS: readonly CameraOccluder[] = [];
const CO_FISH_BANK_OFFSETS = [-1.75, 1.75, -3.2] as const;

const AO_BLOB_VERTEX = /* glsl */ `
attribute float aOpacity;
out vec2 vUv;
out float vOpacity;
void main() {
  vUv = uv;
  vOpacity = aOpacity;
  vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const AO_BLOB_FRAGMENT = /* glsl */ `
in vec2 vUv;
in float vOpacity;
out vec4 fragColor;
void main() {
  float r = length(vUv * 2.0 - 1.0);
  float a = pow(clamp(1.0 - r, 0.0, 1.0), 2.1) * vOpacity;
  if (a < 0.004) discard;
  fragColor = vec4(0.02, 0.05, 0.03, a);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

// 3D 유성 꼬리 리본 (Shooting Star Ribbon Trail, 28세그먼트 Soft Normal-Blend GLSL3)
const METEOR_RIBBON_SEGMENTS = 28;
const METEOR_RIBBON_VERTEX = /* glsl */ `
out vec2 vUv;
out vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const METEOR_RIBBON_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uAlpha;
uniform float uBoost;
uniform float uNight;
uniform float uSnow;
uniform int uTrailMode;
in vec2 vUv;
in vec3 vWorldPos;
out vec4 fragColor;

vec3 rainbowPastel(float t) {
  vec3 c = 0.58 + 0.42 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
  return mix(c, vec3(1.0), 0.16);
}

void main() {
  float crossDist = abs(vUv.y * 2.0 - 1.0);
  float edge = clamp(1.0 - crossDist, 0.0, 1.0);
  float core = pow(edge, 2.8);
  float halo = pow(edge, 1.35);

  float headSoft = smoothstep(0.0, 0.10, vUv.x);
  float tailFade = pow(clamp(1.0 - vUv.x, 0.0, 1.0), 1.48);
  float camFade = smoothstep(2.0, 5.6, length(cameraPosition - vWorldPos));
  float shimmer = 0.82 + 0.18 * sin(vUv.x * 20.0 - uTime * 8.5);
  float snowDay = clamp(uSnow * (1.0 - uNight * 0.85), 0.0, 1.0);

  vec3 colHead = mix(vec3(0.98, 0.90, 0.68), vec3(0.90, 0.68, 0.30), snowDay);
  vec3 colMid = mix(vec3(0.95, 0.76, 0.36), vec3(0.82, 0.54, 0.22), snowDay);
  vec3 colTail = mix(vec3(0.68, 0.74, 0.96), vec3(0.56, 0.66, 0.86), snowDay);
  if (uTrailMode == 1) {
    colHead = mix(vec3(0.98, 0.90, 0.94), vec3(0.88, 0.64, 0.76), snowDay);
    colMid = mix(vec3(0.94, 0.62, 0.80), vec3(0.82, 0.48, 0.66), snowDay);
    colTail = vec3(0.86, 0.40, 0.66);
  } else if (uTrailMode == 2) {
    colMid = rainbowPastel(vUv.x * 1.15 - uTime * 0.45);
    colTail = rainbowPastel(vUv.x * 1.15 + 0.24 - uTime * 0.45);
  } else if (uTrailMode == 3) {
    colMid = mix(vec3(0.90, 0.86, 0.72), vec3(0.76, 0.68, 0.52), snowDay);
    colTail = vec3(0.62, 0.70, 0.88);
  }

  vec3 col = mix(colMid, colTail, smoothstep(0.16, 0.88, vUv.x));
  col = mix(col, colHead, core * mix(0.68, 0.44, snowDay));

  float modeGain = (uTrailMode == 3) ? 0.38 : 1.0;
  float snowAlphaAtten = mix(1.0, 0.44, snowDay);
  float maxAlpha = mix(0.46, 0.64, uNight);
  float alpha = (halo * 0.46 + core * 0.66) * headSoft * tailFade * camFade * shimmer * uAlpha * modeGain * snowAlphaAtten * (1.0 + uBoost * 0.22);
  if (alpha < 0.004) discard;
  fragColor = vec4(col * mix(0.92, 1.02, uNight), clamp(alpha, 0.0, maxAlpha));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

// 지면 별빛 스포트라이트 & 유성 착지 충격파 링 (단일 PlaneGeometry 재사용)
const STAR_GROUND_RING_VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const STAR_GROUND_RING_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uMode;
uniform float uProgress;
uniform vec3 uColor;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  if (uMode < 0.5) {
    // 비행 중 지면 별빛 스포트라이트 링 + 은은한 회전 4각 별 광채
    float pulse = 0.86 + 0.14 * sin(uTime * 3.4);
    float softDisc = pow(clamp(1.0 - r, 0.0, 1.0), 2.4) * 0.36;
    float outerRing = exp(-pow((r - 0.78) * 14.0, 2.0)) * 0.62;
    float innerRing = exp(-pow((r - 0.42) * 16.0, 2.0)) * 0.28;
    float ang = atan(p.y, p.x) + uTime * 0.85;
    float starRays = pow(abs(cos(ang * 2.0)), 6.0) * smoothstep(0.75, 0.05, r) * 0.34;
    float a = (softDisc + outerRing + innerRing + starRays) * pulse * 0.85;
    if (a < 0.004) discard;
    vec3 col = mix(uColor, vec3(1.0, 0.98, 0.88), softDisc + starRays);
    fragColor = vec4(col * 1.15, clamp(a, 0.0, 0.92));
  } else {
    // 착지 충격파 링 (0.4m -> 7.6m 확장, 이중 황금 파동)
    float fade = pow(clamp(1.0 - uProgress, 0.0, 1.0), 1.35);
    float ring1 = exp(-pow((r - 0.88) * 18.0, 2.0)) * 1.15;
    float ring2 = exp(-pow((r - 0.66) * 13.0, 2.0)) * 0.55;
    float coreFlash = pow(clamp(1.0 - r, 0.0, 1.0), 2.2) * pow(clamp(1.0 - uProgress * 2.2, 0.0, 1.0), 1.4) * 0.85;
    float a = (ring1 + ring2 + coreFlash) * fade;
    if (a < 0.004) discard;
    vec3 col = mix(uColor, vec3(1.0, 0.98, 0.90), clamp(ring1 * 0.55 + coreFlash, 0.0, 1.0));
    fragColor = vec4(col * 1.35, clamp(a, 0.0, 1.0));
  }
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

type MeadowSceneS8 = ReturnType<typeof createMeadowScene> & {
  getSurfaceType?: ((x: number, z: number) => WorldFootstepSurface) | undefined;
  getCameraOccluders?: (() => readonly CameraOccluder[]) | undefined;
};

type MongleActorRigS13 = MongleActorRig & {
  setCape?: ((cape: WorldAdmiralCape) => void) | undefined;
  setHat?: ((hat: WorldAdmiralHat | null) => void) | undefined;
};

const TRAIL_STARDUST_COLORS = [0xffe57f, 0xc4b5fd, 0x7dd3fc] as const;
const TRAIL_SAKURA_COLORS = [0xf9a8d4, 0xfbcfe8, 0xf472b6] as const;
const TRAIL_RAINBOW_COLORS = [0xfca5a5, 0xfdba74, 0xfde047, 0x86efac, 0x7dd3fc, 0xa5b4fc, 0xd8b4fe] as const;
const CINEMA_CYCLE_SEC = 11.0;
const STREAM_BRIDGE_SPOTLIGHT = { x: 8.6, z: 12.35 } as const;

function isInsideViewport(x: number, y: number, cssW: number, cssH: number): boolean {
  return x >= -VIEWPORT_MARGIN_X
    && x <= cssW + VIEWPORT_MARGIN_X
    && y >= -VIEWPORT_MARGIN_Y
    && y <= cssH + VIEWPORT_MARGIN_Y;
}

declare global {
  interface Window {
    __fleetWorldPerf?: (() => WorldRenderStats) | undefined;
    __fleetWorldInspect?:
      | (() => {
          readonly player: {
            readonly x: number;
            readonly y: number;
            readonly z: number;
            readonly yaw: number;
            readonly flying: boolean;
            readonly flightAlt: number;
            readonly moveSpeed: number;
            readonly surface: string;
          };
          readonly villages: readonly {
            readonly id: string;
            readonly label: string;
            readonly x: number;
            readonly z: number;
            readonly radius: number;
            readonly tier: number;
          }[];
          readonly placedModels: Readonly<Record<string, readonly { readonly x: number; readonly z: number }[]>>;
          readonly activeMemoryAuras: number;
          readonly gitPulseFlags?: { readonly activeDistricts: number; readonly pennantCount: number } | undefined;
          readonly trophyStatues?: readonly {
            readonly villageId: string;
            readonly commodoreId: string;
            readonly label: string;
            readonly x: number;
            readonly y: number;
            readonly z: number;
            readonly completedCount: number;
            readonly openFollowupCount: number;
            readonly prCount: number;
            readonly evidenceCount: number;
            readonly hasContent: boolean;
            readonly screen: { readonly x: number; readonly y: number; readonly visible: boolean };
          }[] | undefined;
          readonly camera?: {
            readonly x: number;
            readonly y: number;
            readonly z: number;
            readonly targetX: number;
            readonly targetY: number;
            readonly targetZ: number;
            readonly fov: number;
            readonly lifecycle: string;
            readonly loopStarted: boolean;
            readonly renderedFrames: number;
            readonly occluderCount: number;
            readonly visibleVillageSigns: number;
            readonly visibleActorLabels: number;
            readonly nearCenterHit: {
              readonly dist: number;
              readonly name: string;
              readonly parentName: string;
              readonly colorHex: string | null;
            } | null;
          };
          readonly warpTo: (
            x: number,
            z: number,
            opts?: {
              readonly lookAtX?: number;
              readonly lookAtZ?: number;
              readonly camDist?: number;
              readonly camPitch?: number;
              readonly camYawOffset?: number;
            },
          ) => void;
        })
      | undefined;
  }
}

/**
 * three의 bump 법선은 표면 기울기 행렬식이 0인 픽셀에서 0/0이 된다. 야간 블룸이 그 NaN 한 점을
 * 화면 전체로 번지게 해 3D 장면이 비므로, 그런 픽셀은 bump를 입히지 않은 법선을 쓴다.
 */
function installBumpNormalGuard(): void {
  ShaderChunk.bumpmap_pars_fragment = ShaderChunk.bumpmap_pars_fragment.replace(
    "return normalize( abs( fDet ) * surf_norm - vGrad );",
    `vec3 bumped = abs( fDet ) * surf_norm - vGrad;
		float bumpedLengthSq = dot( bumped, bumped );
		return bumpedLengthSq > 0.0 ? bumped * inversesqrt( bumpedLengthSq ) : surf_norm;`,
  );
}

export function createWorldRuntime(config: WorldRuntimeConfig): WorldRuntimeHandle {
  // 주간에는 직접 렌더링(하드웨어 AA)으로 EffectComposer/HalfFloat 오프스크린 패스를 완전 우회하고,
  // 야간·연출(useBloom) 시에만 2x MSAA EffectComposer + 반해상도 블룸을 사용해 GPU 필레이트·VRAM을 크게 절감한다.
  const createConfiguredRenderer = (shadowsEnabled: boolean): WebGLRenderer => {
    installBumpNormalGuard();
    const nextRenderer = new WebGLRenderer({
      canvas: config.canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    nextRenderer.shadowMap.enabled = shadowsEnabled;
    nextRenderer.shadowMap.type = PCFShadowMap;
    nextRenderer.shadowMap.autoUpdate = false;
    nextRenderer.shadowMap.needsUpdate = true;
    nextRenderer.toneMapping = ACESFilmicToneMapping;
    nextRenderer.toneMappingExposure = 0.94;
    nextRenderer.outputColorSpace = SRGBColorSpace;
    nextRenderer.info.autoReset = false;
    // 프로덕션 번들에서는 Three.js 공식 권장대로 셰이더 컴파일마다 동기 GPU 플러시(getProgramInfoLog)를 유발하는 디버그 검증을 끈다.
    nextRenderer.debug.checkShaderErrors = Boolean((import.meta as { readonly env?: { readonly DEV?: boolean } }).env?.DEV);
    return nextRenderer;
  };
  let renderer = createConfiguredRenderer(true);
  let rendererDisposedForContextLoss = false;

  // 중첩 런타임(StrictMode·빠른 재진입·재시도)에서 먼저 끝난 런타임이 공용 풀을 해제하지 못하도록 참조를 잡는다.
  acquireSharedMongleRigResources();
  acquireUnitGeometries();

  const scene = new Scene();
  const camera = new PerspectiveCamera(46, 16 / 9, 0.4, WORLD_CAMERA_FAR);
  // 초기 카메라가 지면 내부 원점(0,0,0)에 머물러 프리웜 렌더에 노출되지 않도록 개방된 광장 부감으로 초기화한다.
  if (NAVAL_BASE_ENABLED) {
    const { x, y, z } = PLAZA.spawn;
    camera.position.set(x, y + 4.84, z + 14.3);
    camera.lookAt(x, y + 0.74, z + 1.8);
  } else {
    camera.position.set(0, 5.2, 16.5);
    camera.lookAt(0, 1.1, 4.0);
  }

  // PMREM 기반 IBL 환경맵은 React 커밋 useEffect에서 동기 GetProgramiv 스톨을 일으키지 않도록
  // 첫 양보 프레임(ensureEnvironmentMap)에서 1회 생성한 뒤 셰이더 예열을 시작한다.
  let envRT: WebGLRenderTarget | null = null;
  const ensureEnvironmentMap = (): void => {
    if (disposed || contextLost || envRT) return;
    const generator = new PMREMGenerator(renderer);
    const envRoom = new RoomEnvironment();
    try {
      envRT = generator.fromScene(envRoom, 0.04);
    } finally {
      // 환경맵은 따로 소유한다. 변환에만 쓴 큐브맵과 블러 버퍼는 여기서 놓는다.
      envRoom.dispose();
      generator.dispose();
    }
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.42;
  };

  // EffectComposer + 2x MSAA HalfFloat + 5단 UnrealBloomPass:
  // 절전(eco) 모드에서는 할당을 건너뛰어 VRAM을 절감하고, 일반/고품질 모드에서는 진입 시
  // 비동기 compileAsync 예열로 야간/블룸 최초 전환 시 선형 RT 셰이더 일괄 재컴파일 멈춤을 방지한다.
  interface BloomComposerPipeline {
    readonly msaaTarget: WebGLRenderTarget;
    readonly composer: EffectComposer;
    readonly renderPass: RenderPass;
    readonly bloomPass: UnrealBloomPass;
    readonly outputPass: OutputPass;
  }
  let bloomPipeline: BloomComposerPipeline | null = null;
  const ensureBloomPipeline = (): BloomComposerPipeline => {
    if (bloomPipeline) return bloomPipeline;
    const w = Math.max(320, cssWidth);
    const h = Math.max(240, cssHeight);
    const msaaTarget = new WebGLRenderTarget(w, h, {
      type: HalfFloatType,
      samples: 2,
      depthBuffer: true,
    });
    const composer = new EffectComposer(renderer, msaaTarget);
    // 장면과 블룸은 모두 readBuffer에 그린다. 예열에 쓰는 타깃을 그 자리에 놓아
    // 반대쪽 복제본에는 멀티샘플 색·깊이 버퍼를 할당하지 않는다.
    composer.swapBuffers();
    const renderPass = new RenderPass(scene, camera);
    composer.addPass(renderPass);
    const bloomPass = new UnrealBloomPass(
      new Vector2(Math.max(160, Math.floor(w * 0.5)), Math.max(120, Math.floor(h * 0.5))),
      0.12,
      0.42,
      1.12,
    );
    bloomPass.enabled = true;
    composer.addPass(bloomPass);
    const outputPass = new OutputPass();
    // 마지막 패스는 화면에 직접 내보내므로 다음 프레임에도 같은 타깃을 쓴다.
    outputPass.needsSwap = false;
    composer.addPass(outputPass);
    composer.setSize(w, h);
    bloomPipeline = { msaaTarget, composer, renderPass, bloomPass, outputPass };
    return bloomPipeline;
  };

  let rafId = 0;
  let disposed = false;
  let contextLost = false;
  let currentGraphicsQuality: WorldGraphicsQuality = "auto";
  let prewarmTimeoutId: number | null = null;
  let bootStepRafId: number | null = null;
  let bootStepTimerId: number | null = null;
  let tier2PrewarmTimerId: number | null = null;
  let pendingTier2PrewarmResume: (() => void) | null = null;
  let audioPrewarmTimerId: number | null = null;
  let bootGeneration = 0;
  let bootSnapshotReady = false;
  let pendingBootSnapshot: WorldSnapshot | null = null;
  let pendingBootSpawnVillage: WorldVillageSpec | null = null;
  let prewarmCompleted = false;
  let initialBuildingsReady = false;
  // 선컴파일된 셰이더 프로그램이 Three.js onMaterialDispose의 gl.deleteProgram으로 즉시 회수되지 않도록
  // 더미 머티리얼은 컨텍스트 유실 또는 dispose() 시점까지 유지한다.
  const retainedPrewarmDisposables: (() => void)[] = [];
  const flushRetainedPrewarmDisposables = (): void => {
    while (retainedPrewarmDisposables.length > 0) {
      const fn = retainedPrewarmDisposables.pop();
      fn?.();
    }
  };
  let firstFrameNotified = false;
  let bloomPrewarmed = false;
  // 블룸은 재질마다 셰이더를 하나씩 더 쓴다. 다 준비될 때까지는 지금 쓰는 직접 렌더를 이어 간다.
  let bloomReady = false;
  const warmBloomInBackground = (): void => {
    if (bloomPrewarmed) return;
    bloomPrewarmed = true;
    const pipeline = ensureBloomPipeline();
    void compileSceneForBloom(pipeline)
      .then(() => bloomPipeline === pipeline ? prewarmBloomShaders(pipeline) : undefined)
      .then(() => {
        if (bloomPipeline === pipeline) bloomReady = true;
      });
  };
  let loopStarted = false;
  let renderedFrames = 0;
  let lastRenderNow = -1_000;
  const lastRenderStats: {
    calls: number;
    triangles: number;
    geometries: number;
    textures: number;
    programs: number;
    bloomEnabled: boolean;
  } = { calls: 0, triangles: 0, geometries: 0, textures: 0, programs: 0, bloomEnabled: false };
  let occluderRefreshQueued = false;

  const cancelBootTimers = (): void => {
    if (prewarmTimeoutId !== null) {
      window.clearTimeout(prewarmTimeoutId);
      prewarmTimeoutId = null;
    }
    if (bootStepRafId !== null) {
      window.cancelAnimationFrame(bootStepRafId);
      bootStepRafId = null;
    }
    if (bootStepTimerId !== null) {
      window.clearTimeout(bootStepTimerId);
      bootStepTimerId = null;
    }
    if (tier2PrewarmTimerId !== null) {
      window.clearTimeout(tier2PrewarmTimerId);
      tier2PrewarmTimerId = null;
    }
    pendingTier2PrewarmResume = null;
    if (audioPrewarmTimerId !== null) {
      window.clearTimeout(audioPrewarmTimerId);
      audioPrewarmTimerId = null;
    }
  };

  const resumePendingTier2Prewarm = (): void => {
    if (
      !pendingTier2PrewarmResume
      || disposed
      || contextLost
      || document.hidden
      || currentLifecycle === "suspended"
      || currentLifecycle === "closed"
    ) {
      return;
    }
    const resume = pendingTier2PrewarmResume;
    pendingTier2PrewarmResume = null;
    resume();
  };

  const scheduleNextBootTick = (fn: () => void): void => {
    if (disposed || contextLost) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function" && !document.hidden) {
      bootStepRafId = window.requestAnimationFrame(() => {
        bootStepRafId = null;
        if (!disposed && !contextLost) fn();
      });
    } else {
      bootStepTimerId = window.setTimeout(() => {
        bootStepTimerId = null;
        if (!disposed && !contextLost) fn();
      }, 0);
    }
  };

  const scheduleCameraOccluderRefresh = (): void => {
    if (disposed || occluderRefreshQueued) return;
    occluderRefreshQueued = true;
    queueMicrotask(() => {
      occluderRefreshQueued = false;
      if (disposed) return;
      playerCtrl.setCameraOccluders(meadow.getCameraOccluderObjects());
    });
  };

  const compileObjectShaders = (object: Object3D): Promise<void> => {
    if (disposed || contextLost) return Promise.resolve();
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(null);
    const compileTasks: Promise<unknown>[] = [
      renderer.compileAsync(object, camera, scene).catch(() => {}),
    ];
    if (currentGraphicsQuality !== "eco" && bloomPipeline) {
      renderer.setRenderTarget(bloomPipeline.msaaTarget);
      compileTasks.push(renderer.compileAsync(object, camera, scene).catch(() => {}));
    }
    renderer.setRenderTarget(prevTarget);
    // 비정상 드라이버에서 compileAsync가 영구 대기하지 않도록 상한을 둔다.
    return Promise.race([
      Promise.all(compileTasks).then(() => undefined),
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, 8_000);
      }),
    ]);
  };

  const onAssetMounted = (_object: Object3D): void => {
    if (disposed || contextLost) return;
    if (meadow.getCameraOccluderObjects().length > 0) {
      scheduleCameraOccluderRefresh();
    }
  };

  const skyLighting = createSkyAndLighting(scene);
  const meadow = createMeadowScene(scene, {
    initialView: () => pendingBootSpawnVillage
      ? { x: pendingBootSpawnVillage.x, y: 0, z: pendingBootSpawnVillage.z }
      : camera.position,
    onAssetMounted,
    compileObject: compileObjectShaders,
    isBootReady: () => prewarmCompleted,
    isReducedMotion: config.isReducedMotion,
  }) as MeadowSceneS8;
  const supplyCrate = createSupplyCrate(meadow, config.supplyPlacement);
  skyLighting.setGroundHeightSampler(meadow.getGroundHeight);
  const playerCtrl = createPlayerAndCameraController();
  const offDutyOnGround = (actor: LiveActorMotion) =>
    actor.flightAlt === 0 && !actor.mounted && actor.dutyPhase == null;
  const expeditions = createExpeditions(scene);
  const director = createChoreographyDirector(scene, config.dutyFlightLayout ?? (NAVAL_BASE_ENABLED ? {
    deck: expeditions.deck,
    landing: NAVAL_BASE_LAYOUT.landing,
    pier: NAVAL_BASE_LAYOUT.pier,
    approachHeight: NAVAL_BASE_LAYOUT.headquarters.height,
    clearance: 24,
  } : undefined));
  const livingWorkflowFx = createLivingWorkflowFx(scene, meadow.getGroundHeight);
  const liveActorPosScratch = { x: 0, z: 0 };
  const getLiveActorPosition = (actorId: string): { readonly x: number; readonly z: number } | null => {
    const m = director.motions.get(actorId);
    if (!m) return null;
    liveActorPosScratch.x = m.x;
    liveActorPosScratch.z = m.z;
    return liveActorPosScratch;
  };
  const livingWorkflowCamScratch = { x: 0, z: 0 };
  const livingWorkflowCtx = {
    nightFactor: 0,
    snowFactor: 0,
    flightAltitude: 0,
    reducedMotion: false,
    getActorPosition: getLiveActorPosition,
    cameraPos: livingWorkflowCamScratch,
  };
  const villageAura = createVillageAuraController(scene, meadow.getGroundHeight);
  const christmasDecor = createChristmasDecorations(scene, meadow.getGroundHeight);
  const fishing = createFishingController(scene);
  const fallbackActivityStorage: WorldActivityStorage = {
    ...createActivityStorageReader({}, {}, {}),
    async mutate() {
      return { applied: false, reason: "request_failed" };
    },
  };
  let previousWeatherMode: WorldWeatherMode | null = null;
  let weatherChangedAt = 0;
  const busyActorIdsScratch = new Set<string>();
  const standupBusyActorIds = new Set<string>();
  const roundtableBusyActorIds = new Set<string>();
  const getBusyActorIds = (): ReadonlySet<string> => {
    busyActorIdsScratch.clear();
    if (selectedActorId && currentInteractionMode !== "closed") {
      busyActorIdsScratch.add(selectedActorId);
    }
    if (standupActive) {
      for (const id of standupBusyActorIds) busyActorIdsScratch.add(id);
    }
    if (roundtableBusyActorIds.size > 0) {
      for (const id of roundtableBusyActorIds) busyActorIdsScratch.add(id);
    }
    for (const m of director.motions.values()) {
      if (m.dutyPhase) busyActorIdsScratch.add(m.spec.id);
    }
    return busyActorIdsScratch;
  };
  const activityFrameScratch: { -readonly [K in keyof WorldActivityEngineFrame]: WorldActivityEngineFrame[K] } = {
    dt: 0,
    elapsed: 0,
    night: 0,
    timeMode: "day",
    weather: "clear",
    previousWeather: null,
    weatherChangedAt: 0,
    season: resolveWorldSeason(),
    rainbowActive: false,
    quality: "auto",
    currentRegionId: null,
    playerX: 0,
    playerY: 0,
    playerZ: 0,
    playerYaw: 0,
    cameraX: 0,
    cameraZ: 0,
  };
  const activityRuntime = createWorldActivityRuntime(WORLD_ACTIVITIES, {
    parent: scene as unknown as Group,
    village: meadow.village,
    assets: meadow.getAssetRegistry(),
    director,
    getGroundHeight: meadow.getGroundHeight,
    getWaterLevel: meadow.getWaterLevel,
    isWalkable: meadow.isWalkable,
    resolveMovement: meadow.resolveMovement,
    isReducedMotion: config.isReducedMotion,
    getPlayerPosition: () => ({ x: playerCtrl.player.x, z: playerCtrl.player.z }),
    getBusyActorIds,
    getStorage: () => config.getActivityStorage?.() ?? fallbackActivityStorage,
    getChallenge: (id) => config.getActivityChallenge?.(id),
    getLocale: () => config.getActivityLocale?.(),
    pushToast: (msg) => config.onActivityToast?.(msg),
    triggerPlayerEmote: (emote) => {
      if (emote === "sit") {
        playerEmoteKind = "wave";
        playerEmoteTimer = 0.8;
        playerEmotePhase = 0;
        playerEmoteHop = 0;
        return;
      }
      playerEmoteKind = emote === "stardust" ? "spin" : emote;
      playerEmoteTimer = emote === "twirl" || emote === "stardust" ? 1.4 : 1.1;
      playerEmotePhase = 0;
      playerEmoteHop = emote === "cheer" || emote === "twirl" || emote === "stardust" ? 0.85 : 0;
    },
    setSeat: (seat) => {
      if (seat) cancelFishingInternal();
      playerCtrl.setSeat(seat, {
        isWalkable: meadow.isWalkable,
        getGroundHeight: meadow.getGroundHeight,
      });
    },
    getActiveSeat: () => playerCtrl.getActiveSeat(),
    startRide: (ride) => {
      cancelFishingInternal();
      const started = playerCtrl.startRide(ride, {
        isWalkable: meadow.isWalkable,
        getGroundHeight: meadow.getGroundHeight,
      });
      if (started) {
        config.onActivityRideChange?.(ride.id);
        config.onActivityRideBannerChange?.(ride.getBannerText?.() ?? ride.bannerLabel ?? null);
      }
      return started;
    },
    stopRide: () => {
      playerCtrl.stopRide({
        isWalkable: meadow.isWalkable,
        getGroundHeight: meadow.getGroundHeight,
      });
    },
    getActiveRideId: () => playerCtrl.getActiveRide()?.id ?? null,
    setCameraOverride: (spec) => {
      playerCtrl.setCameraOverride(spec);
      syncPlayerVisibility();
    },
    setAutoRainbowSuppressed: (suppressed) => {
      skyLighting.setAutoRainbowSuppressed(suppressed);
    },
    playSfx: playActivitySfx,
  });

  // 플레이어 + 모든 액터 발밑 배치 Soft AO 접촉 그림자 (단일 InstancedMesh 1 draw call, 점프 높이 반응)
  const aoBlobGeo = new CircleGeometry(0.86, 24);
  aoBlobGeo.rotateX(-Math.PI * 0.5);
  const aoOpacityArray = new Float32Array(MAX_ACTOR_AO_BLOBS);
  const aoOpacityAttr = new InstancedBufferAttribute(aoOpacityArray, 1);
  aoOpacityAttr.setUsage(DynamicDrawUsage);
  aoBlobGeo.setAttribute("aOpacity", aoOpacityAttr);
  const aoBlobMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    vertexShader: AO_BLOB_VERTEX,
    fragmentShader: AO_BLOB_FRAGMENT,
  });
  const aoBlobInstanced = new InstancedMesh(aoBlobGeo, aoBlobMat, MAX_ACTOR_AO_BLOBS);
  aoBlobInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  aoBlobInstanced.frustumCulled = false;
  aoBlobInstanced.renderOrder = 2;
  aoBlobInstanced.count = 0;
  scene.add(aoBlobInstanced);

  const aoMat4 = new Matrix4();
  const aoPos = new Vector3();
  const aoQuat = new Quaternion();
  const aoScale = new Vector3();

  // 🌠 3D 쌍발 윙팁 별빛 리본 (Twin Wingtip Starlight Ribbons, 28세그먼트×2 0-GC 링버퍼, 지상 visible=false로 +0)
  const admiralMeteor = createAdmiralMeteor(scene);
  const ribbonVertCount = METEOR_RIBBON_SEGMENTS * 2;
  const ribbonPositionsL = new Float32Array(ribbonVertCount * 3);
  const ribbonPositionsR = new Float32Array(ribbonVertCount * 3);
  const ribbonUvs = new Float32Array(ribbonVertCount * 2);
  const ribbonIndices = new Uint16Array((METEOR_RIBBON_SEGMENTS - 1) * 6);
  for (let i = 0; i < METEOR_RIBBON_SEGMENTS; i += 1) {
    const u = i / (METEOR_RIBBON_SEGMENTS - 1);
    ribbonUvs[i * 4 + 0] = u;
    ribbonUvs[i * 4 + 1] = 0;
    ribbonUvs[i * 4 + 2] = u;
    ribbonUvs[i * 4 + 3] = 1;
    if (i < METEOR_RIBBON_SEGMENTS - 1) {
      const bi = i * 2;
      const ii = i * 6;
      ribbonIndices[ii + 0] = bi;
      ribbonIndices[ii + 1] = bi + 1;
      ribbonIndices[ii + 2] = bi + 2;
      ribbonIndices[ii + 3] = bi + 1;
      ribbonIndices[ii + 4] = bi + 3;
      ribbonIndices[ii + 5] = bi + 2;
    }
  }
  const sharedRibbonUvAttr = new BufferAttribute(ribbonUvs, 2);
  const sharedRibbonIndexAttr = new BufferAttribute(ribbonIndices, 1);

  const ribbonGeoL = new BufferGeometry();
  const ribbonPosAttrL = new BufferAttribute(ribbonPositionsL, 3);
  ribbonPosAttrL.setUsage(DynamicDrawUsage);
  ribbonGeoL.setAttribute("position", ribbonPosAttrL);
  ribbonGeoL.setAttribute("uv", sharedRibbonUvAttr);
  ribbonGeoL.setIndex(sharedRibbonIndexAttr);

  const ribbonGeoR = new BufferGeometry();
  const ribbonPosAttrR = new BufferAttribute(ribbonPositionsR, 3);
  ribbonPosAttrR.setUsage(DynamicDrawUsage);
  ribbonGeoR.setAttribute("position", ribbonPosAttrR);
  ribbonGeoR.setAttribute("uv", sharedRibbonUvAttr);
  ribbonGeoR.setIndex(sharedRibbonIndexAttr);

  const ribbonMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 0 },
      uBoost: { value: 0 },
      uNight: { value: 0 },
      uSnow: { value: 0 },
      uTrailMode: { value: 0 },
    },
    vertexShader: METEOR_RIBBON_VERTEX,
    fragmentShader: METEOR_RIBBON_FRAGMENT,
  });
  const ribbonMeshL = new Mesh(ribbonGeoL, ribbonMat);
  ribbonMeshL.frustumCulled = false;
  ribbonMeshL.renderOrder = 4;
  ribbonMeshL.visible = false;
  scene.add(ribbonMeshL);

  const ribbonMeshR = new Mesh(ribbonGeoR, ribbonMat);
  ribbonMeshR.frustumCulled = false;
  ribbonMeshR.renderOrder = 4;
  ribbonMeshR.visible = false;
  scene.add(ribbonMeshR);

  const ribbonPtsXL = new Float32Array(METEOR_RIBBON_SEGMENTS);
  const ribbonPtsYL = new Float32Array(METEOR_RIBBON_SEGMENTS);
  const ribbonPtsZL = new Float32Array(METEOR_RIBBON_SEGMENTS);
  const ribbonPtsXR = new Float32Array(METEOR_RIBBON_SEGMENTS);
  const ribbonPtsYR = new Float32Array(METEOR_RIBBON_SEGMENTS);
  const ribbonPtsZR = new Float32Array(METEOR_RIBBON_SEGMENTS);
  let ribbonPrimed = false;
  let ribbonFade = 0;
  let prevRibbonTakeoffPhase: string = "none";

  const updateSingleWingRibbon = (
    ptsX: Float32Array,
    ptsY: Float32Array,
    ptsZ: Float32Array,
    positions: Float32Array,
    posAttr: BufferAttribute,
    baseHalfW: number,
    playerYaw: number,
    camX: number,
    camY: number,
    camZ: number,
  ): void => {
    for (let i = 0; i < METEOR_RIBBON_SEGMENTS; i += 1) {
      const px = ptsX[i]!;
      const py = ptsY[i]!;
      const pz = ptsZ[i]!;
      const prevIdx = i === 0 ? 0 : i - 1;
      const nextIdx = i === METEOR_RIBBON_SEGMENTS - 1 ? i : i + 1;
      let tx = ptsX[prevIdx]! - ptsX[nextIdx]!;
      let ty = ptsY[prevIdx]! - ptsY[nextIdx]!;
      let tz = ptsZ[prevIdx]! - ptsZ[nextIdx]!;
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 0.0005) {
        tx /= tLen;
        ty /= tLen;
        tz /= tLen;
      } else {
        tx = Math.sin(playerYaw);
        ty = 0;
        tz = Math.cos(playerYaw);
      }

      let vx = camX - px;
      let vy = camY - py;
      let vz = camZ - pz;
      const vLen = Math.hypot(vx, vy, vz);
      if (vLen > 0.001) {
        vx /= vLen;
        vy /= vLen;
        vz /= vLen;
      } else {
        vx = 0;
        vy = 1;
        vz = 0;
      }
      let sx = ty * vz - tz * vy;
      let sy = tz * vx - tx * vz;
      let sz = tx * vy - ty * vx;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen > 0.001) {
        sx /= sLen;
        sy /= sLen;
        sz /= sLen;
      } else {
        sx = Math.cos(playerYaw);
        sy = 0;
        sz = -Math.sin(playerYaw);
      }

      const u = i / (METEOR_RIBBON_SEGMENTS - 1);
      const halfW = baseHalfW * (1 - u * 0.92);
      const vi = i * 6;
      positions[vi + 0] = px - sx * halfW;
      positions[vi + 1] = py - sy * halfW;
      positions[vi + 2] = pz - sz * halfW;
      positions[vi + 3] = px + sx * halfW;
      positions[vi + 4] = py + sy * halfW;
      positions[vi + 5] = pz + sz * halfW;
    }
    posAttr.needsUpdate = true;
  };

  // 🌠 지면 별빛 스포트라이트 & 착지 충격파 링 (단일 PlaneGeometry 재사용, 비활성 시 Draw Call +0)
  const groundRingGeo = new PlaneGeometry(2, 2);
  groundRingGeo.rotateX(-Math.PI * 0.5);
  const groundRingColor = new Vector3(1.0, 0.86, 0.36);
  const groundRingMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uMode: { value: 0 },
      uProgress: { value: 0 },
      uColor: { value: groundRingColor },
    },
    vertexShader: STAR_GROUND_RING_VERTEX,
    fragmentShader: STAR_GROUND_RING_FRAGMENT,
  });
  const groundRingMesh = new Mesh(groundRingGeo, groundRingMat);
  groundRingMesh.frustumCulled = false;
  groundRingMesh.renderOrder = 3;
  groundRingMesh.visible = false;
  scene.add(groundRingMesh);

  // ☁️ 원거리 캐릭터 경량 컬러 프록시 InstancedMesh (단일 1 draw call — 96m+/122m+ 원경에서도 몸체·이름표 상시 일치, 공유 리그 무변경)
  const MAX_FAR_ACTOR_PROXIES = 160;
  const farActorProxyGeo = new SphereGeometry(0.56, 12, 10);
  const farActorProxyMat = new MeshLambertMaterial({
    color: 0xffffff,
    emissive: 0x000000,
    emissiveIntensity: 0.28,
  });
  const farActorProxyInst = new InstancedMesh(farActorProxyGeo, farActorProxyMat, MAX_FAR_ACTOR_PROXIES);
  farActorProxyInst.count = 0;
  farActorProxyInst.visible = false;
  farActorProxyInst.castShadow = false;
  farActorProxyInst.receiveShadow = false;
  farActorProxyInst.frustumCulled = false;
  farActorProxyInst.instanceMatrix.setUsage(DynamicDrawUsage);
  const farProxyColorScratch = new Color(1, 1, 1);
  // 초기 1회 색상을 기록해 scene.add 이전에 instanceColor 버퍼를 선할당(USE_INSTANCING_COLOR 컴파일 보장)
  farActorProxyInst.setColorAt(0, farProxyColorScratch);
  if (farActorProxyInst.instanceColor) {
    farActorProxyInst.instanceColor.setUsage(DynamicDrawUsage);
  }
  scene.add(farActorProxyInst);
  let lastActorLodFullCount = 0;
  let lastActorLodProxyCount = 0;

  let shadowFrameCounter = 0;
  let shadowBurstFrames = 4; // 초기 마운트 직후 4프레임만 즉시 갱신하고 이후 경과 시간 기반 적응형 스로틀로 전환
  let lastShadowUpdateElapsed = -Infinity;
  let prevShadowFocusX = 0;
  let prevShadowFocusZ = 0;
  const SHADOW_FOCUS_JUMP_DIST = SHADOW_SNAP_STEP * 4;
  const markShadowDirty = (burst = 2) => {
    renderer.shadowMap.needsUpdate = true;
    shadowBurstFrames = Math.max(shadowBurstFrames, burst);
  };

  let shockwaveTimer = 0;
  const SHOCKWAVE_DURATION = 0.65;
  let shockwaveX = 0;
  let shockwaveZ = 0;

  // 플레이어 제독 3D 아바타 (⭐ 노란 통통 별빛 몽글이 — 도리는 사령관으로 자유 배정 가능)
  const playerRig = createMongleActorRig({
    baseId: 0,
    shape: "egg",
    tone: "amber",
    quaker: null,
    starlight: true,
    role: "commodore",
    scale: 0.94,
  });
  scene.add(playerRig.group);

  const admiralAuraFx = createAdmiralAuraFx(scene);
  const admiralTrickScheduler = createAdmiralIdleTrickScheduler();
  let admiralRuntimeState: WorldAdmiralRuntimeState = {
    enabled: false,
    starState: "idle",
    hasError: false,
    openAsksCount: 0,
    openAsksByCommodoreId: {},
    workingCommodoreIds: [],
    suppressIdleTricks: false,
  };
  const PLAYER_ADMIRAL_WORLD_HEIGHT = 1.45 * 0.94;
  let playerHitX = 0;
  let playerHitY = 0;
  let playerHitRadius = 34;
  let playerHitVisible = false;
  let lastPlayerFootY = 0;
  let hasPlayerFootY = false;
  const projPlayerBody: PlaceProjection = { x: 0, y: 0, w: 1 };
  const projPlayerFoot: PlaceProjection = { x: 0, y: 0, w: 1 };
  const projPlayerCrown: PlaceProjection = { x: 0, y: 0, w: 1 };
  const emitAdmiralTrickStatus = (): void => {
    const st = admiralTrickScheduler.getStatus();
    config.onAdmiralTrickStatusChange?.({
      activeTrick: st.activeTrick,
      controlPriorityActive: st.controlPriorityActive,
    });
  };

  interface ActorRigEntry {
    readonly sig: string;
    readonly rig: MongleActorRig;
    nextTrailAt?: number;
    shadowEnabled: boolean;
    poseInitialized: boolean;
    readonly contactTilt: ContactTilt;
    lodStage: "full" | "mid" | "far-proxy" | "hidden";
    bodyVisible: boolean;
    farProxyIndex: number;
    camDist: number;
    bodyScreenX: number;
    bodyScreenY: number;
    bodyInViewport: boolean;
  }
  const actorRigs = new Map<string, ActorRigEntry>();
  const setActorRigCastShadow = (group: Object3D, enabled: boolean): void => {
    group.traverse((child) => {
      if (child instanceof Mesh && child.userData["isShadowCaster"] === true) {
        child.castShadow = enabled;
      }
    });
  };
  let currentVillages: readonly WorldVillageSpec[] = [];
  let cachedVillageSkyPinPrio = new Int32Array(32);
  let currentActors: readonly WorldActorSpec[] = [];
  let onWatch = 0;
  let currentHoveredDistrict: WorldDistrictSpec | null = null;
  let currentHoveredTrophyVillage: WorldVillageSpec | null = null;

  let currentLifecycle: WorldLifecycleState = "diving";
  let currentResumeDive = false;
  let currentTimeMode: WorldTimeMode = "day";
  let currentCameraMode: WorldCameraMode = "follow";
  let currentInteractionMode: WorldInteractionMode = "closed";
  let overlayInputLocked = false;
  let selectedActorId: string | null = null;
  let prevSelectedActorId: string | null = null;
  let standupChatFocusActorId: string | null = null;
  let standupChatPanX = 0;
  let standupChatPanZ = 0;
  const standupChatLookTargetScratch = new Vector3();
  let hoveredActorId: string | null = null;
  let playerHovered = false;

  let cssWidth = 800;
  let cssHeight = 600;
  let lastSyncedWidth = 0;
  let lastSyncedHeight = 0;
  let lastSyncedDpr = 0;
  const viewProj = new Matrix4();
  const landingEye = new Vector3();
  const landingRotation = new Quaternion();
  const landingProjection = new Matrix4();
  const syncViewProjAndDecorFrustum = (): void => {
    camera.updateMatrixWorld();
    viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    christmasDecor.syncFrustum(viewProj);
  };
  // `display: contents` 래퍼(예: 협업 표시 루트)는 레이아웃 박스가 0×0이고 ResizeObserver도 반응하지 않으므로
  // 실제 크기를 가진 가장 가까운 조상(없으면 캔버스 자체)을 기준으로 크기와 리사이즈를 동기화한다.
  const resolveSizeTarget = (): HTMLElement => {
    let candidate: HTMLElement | null = config.canvas.parentElement;
    const win = config.canvas.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    while (candidate) {
      const computedDisplay = win && typeof win.getComputedStyle === "function"
        ? win.getComputedStyle(candidate).display
        : "";
      const display = computedDisplay || candidate.style?.display || "";
      if (display !== "contents") {
        return candidate;
      }
      candidate = candidate.parentElement;
    }
    return config.canvas;
  };
  let observedSizeTarget: HTMLElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  const syncObservedSizeTarget = (target: HTMLElement): void => {
    if (!resizeObserver || observedSizeTarget === target) return;
    if (observedSizeTarget) resizeObserver.unobserve(observedSizeTarget);
    observedSizeTarget = target;
    resizeObserver.observe(target);
  };
  const syncSize = () => {
    const target = resolveSizeTarget();
    syncObservedSizeTarget(target);
    let rect = target.getBoundingClientRect();
    if ((rect.width <= 0 || rect.height <= 0) && target !== config.canvas) {
      const canvasRect = config.canvas.getBoundingClientRect();
      if (canvasRect.width > 0 && canvasRect.height > 0) {
        rect = canvasRect;
      }
    }
    if (lastSyncedWidth > 0 && (rect.width <= 0 || rect.height <= 0)) return;
    const nextWidth = Math.max(320, Math.floor(rect.width));
    const nextHeight = Math.max(240, Math.floor(rect.height));
    const maxDpr = currentGraphicsQuality === "high" ? 2.0 : currentGraphicsQuality === "eco" ? 1.0 : 1.5;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const dprChanged = dpr !== lastSyncedDpr;
    const dimsChanged = nextWidth !== lastSyncedWidth || nextHeight !== lastSyncedHeight;
    if (!dprChanged && !dimsChanged) return;
    cssWidth = nextWidth;
    cssHeight = nextHeight;
    lastSyncedWidth = nextWidth;
    lastSyncedHeight = nextHeight;
    lastSyncedDpr = dpr;
    if (!rendererDisposedForContextLoss) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(cssWidth, cssHeight, false);
    }
    if (bloomPipeline) {
      if (dprChanged) {
        bloomPipeline.composer.setPixelRatio(dpr);
      }
      if (dimsChanged) {
        bloomPipeline.composer.setSize(cssWidth, cssHeight);
      }
      bloomPipeline.bloomPass.resolution.set(
        Math.max(160, Math.floor(cssWidth * 0.5)),
        Math.max(120, Math.floor(cssHeight * 0.5)),
      );
    }
    camera.aspect = cssWidth / cssHeight;
    camera.updateProjectionMatrix();
    // renderer.setSize()는 WebGL 드로잉 버퍼를 즉시 투명(배경색 노출)으로 초기화하며
    // ResizeObserver는 rAF 이후 페인트 직전에 실행되므로, 이미 렌더 중인 장면을 같은 프레임 안에서 즉시 다시 그려 리사이즈 백화를 방지한다.
    if (
      renderedFrames > 0
      && !disposed
      && !contextLost
      && !document.hidden
      && currentLifecycle !== "closed"
      && currentLifecycle !== "suspended"
    ) {
      lastRenderNow = -1_000;
      syncViewProjAndDecorFrustum();
      if (lastRenderStats.bloomEnabled && bloomPipeline) {
        bloomPipeline.composer.render();
      } else {
        renderer.render(scene, camera);
      }
    }
  };
  resizeObserver = new ResizeObserver(syncSize);
  syncSize();

  // 포인터 회전 & 휠 줌 바인딩
  let dragging = false;
  let lx = 0;
  let ly = 0;
  const onPointerDown = (e: PointerEvent) => {
    dragging = true;
    lx = e.clientX;
    ly = e.clientY;
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    playerCtrl.onPointerRotate(e.clientX - lx, e.clientY - ly);
    lx = e.clientX;
    ly = e.clientY;
  };
  const onPointerUp = () => {
    dragging = false;
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const normalizedDelta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
    playerCtrl.onWheelZoom(normalizedDelta);
  };

  config.canvas.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);
  config.canvas.addEventListener("wheel", onWheel, { passive: false });

  // rAF 제로-할당 스크래치 객체들 & 호이스팅 콜백
  const tempPos = new Vector3();
  const tempTint = new Vector3();
  const warmLightDirScratch = new Vector3(0.5, 0.35, 0.7).normalize();
  const playerPosVec = new Vector3();
  const focusActorPosScratch = { x: 0, z: 0 };
  const sightPartnerPosScratch = { x: 0, z: 0 };
  const sightCamScratch = new Vector4(0, 0, 0, 0);
  const sightTargetAScratch = new Vector4(0, 0, 0, 0);
  const sightTargetBScratch = new Vector4(0, 0, 0, 0);
  let lastNearActorId: string | null = null;
  let sightFadeActiveWeight = 0;
  let sightFadePartnerId: string | null = null;
  let sightFadePartnerWeight = 0;
  let sightFadePartnerX = 0;
  let sightFadePartnerY = 0;
  let sightFadePartnerZ = 0;
  const actorLiftScratch: MutableActorLiftResult = { waddleLift: 0, hopLift: 0, totalLift: 0, jumpVel: 0 };
  const actorFinalPoseScratch: MutableActorPoseSurface = { worldAnim: "idle", expression: "normal", blush: 0 };
  const worldPerfStatsScratch = {
    graphicsQuality: "auto" as WorldGraphicsQuality,
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    bloomEnabled: false,
    activeSmokeCount: 0,
    activeAuraVillages: 0,
    activeLanternCount: 0,
    activeWindowCount: 0,
    overviewMode: false,
  };

  const sampleNearestWarmLight = (
    x: number,
    groundY: number,
    z: number,
    nightFactor: number,
    outDir: Vector3,
  ): number => {
    if (nightFactor <= 0.015) {
      outDir.set(0.5, 0.35, 0.7).normalize();
      return 0;
    }
    const actorY = groundY + 0.65;
    let bestStrength = 0;
    let bestDx = 0.5;
    let bestDy = 0.35;
    let bestDz = 0.7;

    const lamps = meadow.streetlampAnchors;
    for (let i = 0; i < lamps.length; i += 1) {
      const a = lamps[i]!;
      const dx = a.x - x;
      const dz = a.z - z;
      const distSq = dx * dx + dz * dz;
      if (distSq >= 196) continue; // 14m 반경
      const t = 1 - Math.sqrt(distSq) / 14.0;
      const s = t * t * (3 - 2 * t) * 0.92 * nightFactor;
      if (s > bestStrength) {
        bestStrength = s;
        bestDx = dx;
        bestDy = Math.max(0.35, a.y - actorY);
        bestDz = dz;
      }
    }

    const campfires = meadow.campfireGroundAnchors;
    for (let i = 0; i < campfires.length; i += 1) {
      const c = campfires[i]!;
      const dx = c.x - x;
      const dz = c.z - z;
      const distSq = dx * dx + dz * dz;
      if (distSq >= 132.25) continue; // 11.5m 반경
      const t = 1 - Math.sqrt(distSq) / 11.5;
      const s = t * t * (3 - 2 * t) * 1.05 * nightFactor;
      if (s > bestStrength) {
        bestStrength = s;
        bestDx = dx;
        bestDy = Math.max(0.25, c.y + 0.9 - actorY);
        bestDz = dz;
      }
    }

    if (bestStrength <= 0.005) {
      outDir.set(0.5, 0.35, 0.7).normalize();
      return 0;
    }
    outDir.set(bestDx, bestDy, bestDz);
    const len = outDir.length();
    if (len > 1e-4) outDir.divideScalar(len);
    else outDir.set(0, 1, 0);
    return Math.min(1, bestStrength);
  };

  const poseScratch = {
    x: 0,
    groundY: 0,
    liftY: 0,
    z: 0,
    yaw: 0,
    state: "idle" as WorldActorSpec["state"],
    activity: null as WorldActorSpec["activity"],
    carrying: false,
    needsAttention: false,
    isSelected: false,
    isNearPlayer: false,
    isHovered: false,
    elapsed: 0,
    fuzz: 0,
    sunDir: skyLighting.sunDir,
    worldTint: tempTint,
    viewProj,
    worldAnim: "idle" as WorldAnimMode,
    expression: "normal" as WorldExpression,
    animPhase: 0,
    moveSpeed: 0,
    jumpVel: 0,
    landSquash: 0,
    lookYaw: 0,
    lookPitch: 0,
    blush: 0,
    hatBounce: 0,
    flightRoll: 0,
    flightPitch: 0,
    nightGlow: 0,
    sceneNight: 0,
    warmLightDir: warmLightDirScratch,
    warmLightStrength: 0,
    rainUmbrella: 0,
    snowWeather: 0,
    groundSlopeX: 0,
    groundSlopeZ: 0,
    admiralStarState: undefined as WorldAdmiralStarState | undefined,
    admiralTrail: undefined as WorldAdmiralTrail | undefined,
  };
  const playerContactTilt = createContactTilt();
  const commanderPosPool: Vector3[] = Array.from({ length: 16 }, () => new Vector3());
  const commanderPositions: Vector3[] = [];
  const projTop: PlaceProjection = { x: 0, y: 0, w: 0 };
  const projBody: PlaceProjection = { x: 0, y: 0, w: 0 };
  const groundRaycaster = new Raycaster(undefined, undefined, camera.near, WORLD_GROUND_PICK_MAX_DIST);
  const raycaster = new Raycaster();
  const pickNdc = new Vector2();

  const resolveSurface = (x: number, z: number): WorldFootstepSurface =>
    meadow.getSurfaceType?.(x, z) ?? (meadow.isOnBridge(x, z) ? "wood" : "grass");
  const getCameraOccludersFn = (): readonly CameraOccluder[] =>
    meadow.getCameraOccluders?.() ?? EMPTY_OCCLUDERS;
  const handleCompanionDutyReturn = (actor: WorldActorSpec): void => {
    config.onCompanionDutyReturn?.(actor.id, actor.name, !!actor.onDuty);
  };
  const companionFlightCtxScratch = {
    reducedMotion: false,
    playerYaw: 0,
    playerTakeoffPhase: "none" as "none" | "charge" | "ascend",
    playerTakeoffProgress: 0,
    playerFlying: false,
    playerDiving: false,
    playerBoosting: false,
    playerVx: 0,
    playerVz: 0,
    playerFlightAlt: 0,
    playerMoveSpeed: 0,
    playerFlightRoll: 0,
    playerFlightPitch: 0,
    playerBarrelRollTimer: 0,
    playerHeroLandTimer: 0,
    playerSittingAtCampfire: false,
    getGroundHeight: meadow.getGroundHeight,
    onCompanionDutyReturn: handleCompanionDutyReturn,
  };
  const handleBobberSplash = (sx: number, sy: number, sz: number): void => {
    playFishingCast();
    director.spawnBurst(sx, sy + 0.10, sz, 0xbae6fd, 10);
    for (let k = 0; k < 4; k += 1) {
      const ang = (k / 4) * Math.PI * 2 + 0.35;
      director.spawnTrailSparkle(
        sx + Math.cos(ang) * 0.28,
        sy + 0.14,
        sz + Math.sin(ang) * 0.28,
        0xffffff,
        0.58,
        true,
      );
    }
  };

  const actorPosPool: WorldFrameActorPosition[] = [];
  const visibleActorIdx = new Int32Array(64);
  const actorHasSpeechFlags = new Uint8Array(64);
  const actorPriorityFlags = new Uint8Array(64);
  const villagePosPool: WorldFrameVillagePosition[] = [];
  const topVillageIdx = new Int32Array(MAX_VILLAGE_SIGN_SLOTS);
  const topVillagePrio = new Int32Array(MAX_VILLAGE_SIGN_SLOTS);
  const topVillageDist = new Float64Array(MAX_VILLAGE_SIGN_SLOTS);
  const companionAnglerPool: { id: string; x: number; y: number; z: number; yaw: number }[] = [
    { id: "", x: 0, y: 0.28, z: 0, yaw: 0 },
    { id: "", x: 0, y: 0.28, z: 0, yaw: 0 },
    { id: "", x: 0, y: 0.28, z: 0, yaw: 0 },
  ];
  const companionAnglersOut: CompanionAnglerPose[] = [];
  const activeCoFishingIds = new Set<string>();
  let companionAnglersSyncedNonEmpty = false;
  const nearestRingOut: SkyRingPositionOut = { x: 0, y: 0, z: 0, distM: 0 };
  const ringCamScratch = new Vector3();
  const placeOccluded = createPlaceOcclusionTest(meadow);
  const framePositions: {
    actors: WorldFrameActorPosition[];
    actorCount: number;
    player: WorldFramePointPosition;
    playerWorldX: number;
    playerWorldZ: number;
    playerYaw: number;
    nearActorDist: number;
    brookEdgeDist: number;
    villages: WorldFrameVillagePosition[];
    villageCount: number;
    hoveredDistrict: WorldFramePointPosition;
    hoveredTrophyStatue: WorldFramePointPosition;
    projectPlace: WorldFrameOverlayPositions["projectPlace"];
    ringGuide: WorldFrameRingGuide;
  } = {
    actors: actorPosPool,
    actorCount: 0,
    player: { x: 0, y: 0, visible: false },
    playerWorldX: 0,
    playerWorldZ: 0,
    playerYaw: 0,
    nearActorDist: Number.POSITIVE_INFINITY,
    brookEdgeDist: Number.POSITIVE_INFINITY,
    villages: villagePosPool,
    villageCount: 0,
    hoveredDistrict: { x: 0, y: 0, visible: false },
    hoveredTrophyStatue: { x: 0, y: 0, visible: false },
    projectPlace(anchor, out) {
      if (currentLifecycle !== "open" || currentInteractionMode !== "closed") return false;
      const eye = camera.position;
      const building = anchor.building;
      if (anchor.expeditionId) {
        const mast = expeditions.anchor(anchor.expeditionId);
        if (!mast) return false;
        tempPos.copy(mast);
        tempPos.y += anchor.height;
      } else if (anchor.supply) {
        if (!supplyCrate.root.visible) return false;
        tempPos.copy(supplyCrate.root.position);
        tempPos.y += supplyCrate.labelHeight;
      } else if (anchor.fishing) {
        if (!prevNearFishingWater) return false;
        const x = playerCtrl.player.x;
        const spot = fishingSpotAt(x, playerCtrl.player.z);
        if (spot) tempPos.set(spot.waterX, spot.waterY + 1.1, spot.waterZ);
        else tempPos.set(x, 1.1, brookProfile(x).centerZ);
      } else {
        const mounted = anchor.trophyVillageId ? meadow.getVillageTrophyStatuePos(anchor.trophyVillageId) : null;
        let x = mounted?.x ?? anchor.x;
        let z = mounted?.z ?? anchor.z;
        let height = anchor.height;
        // 문이 시야 반대편이면 건물 윗부분으로 옮긴다. 자기 벽으로 표지판을 가리지 않는다.
        if (building && (eye.x - x) * (x - building.x) + (eye.z - z) * (z - building.z) < 0) {
          x = building.x;
          z = building.z;
          height = Math.min(7, building.radius);
        }
        tempPos.set(x, (mounted?.y ?? meadow.getGroundHeight(x, z)) + height, z);
      }
      if (!projectPointInto(tempPos, viewProj, cssWidth, cssHeight, out)
        || out.x < 0 || out.x > cssWidth || out.y > cssHeight) return false;
      // 가까운 건물은 지붕이 프레임을 벗어나도 화면 안쪽 외벽에 표시한다.
      if (out.y < 124) {
        const top = tempPos.y;
        tempPos.y = meadow.getGroundHeight(tempPos.x, tempPos.z);
        if (!projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projBody) || projBody.y < 0) return false;
        tempPos.y = top;
        out.y = 124;
      }
      return playerCtrl.isOverviewMode() || !placeOccluded(eye, tempPos, building);
    },
    ringGuide: { visible: false, xPx: 0, yPx: 0, xPct: 50, yPct: 50, angleRad: 0, distM: 0, deltaY: 0 },
  };

  let lastStructSig = "";
  let latestLabelMetas: WorldActorLabelMeta[] = [];

  const getRenderStats = (): WorldRenderStats => ({ ...lastRenderStats });
  const inspectCenterNdc = new Vector2(0, 0);
  const probeCameraCenterHit = (): {
    readonly dist: number;
    readonly name: string;
    readonly parentName: string;
    readonly colorHex: string | null;
  } | null => {
    const prevNear = raycaster.near;
    const prevFar = raycaster.far;
    try {
      camera.updateMatrixWorld();
      raycaster.setFromCamera(inspectCenterNdc, camera);
      raycaster.near = 0.05;
      raycaster.far = 6.5;
      const hits = raycaster.intersectObjects(scene.children, true);
      for (let i = 0; i < hits.length; i += 1) {
        const h = hits[i]!;
        const obj = h.object;
        if (!obj.visible) continue;
        if (obj.userData["kind"] === "camera-occluder") continue;
        const mat = "material" in obj ? (obj as Mesh).material : null;
        const firstMat = Array.isArray(mat) ? mat[0] : mat;
        if (firstMat && "visible" in firstMat && firstMat.visible === false) continue;
        if (firstMat && "opacity" in firstMat && typeof firstMat.opacity === "number" && firstMat.opacity < 0.05) continue;
        let colorHex: string | null = null;
        if (firstMat && "color" in firstMat && firstMat.color instanceof Color) {
          colorHex = `#${firstMat.color.getHexString()}`;
        }
        return {
          dist: Math.round(h.distance * 100) / 100,
          name: obj.name || obj.type,
          parentName: obj.parent?.name || "",
          colorHex,
        };
      }
      return null;
    } finally {
      raycaster.near = prevNear;
      raycaster.far = prevFar;
    }
  };
  const getWorldInspect = () => ({
    weather: currentWeather,
    timeMode: currentTimeMode,
    camera: {
      view: camera.matrixWorldInverse.toArray(),
      projection: camera.projectionMatrix.toArray(),
      x: Math.round(camera.position.x * 100) / 100,
      y: Math.round(camera.position.y * 100) / 100,
      z: Math.round(camera.position.z * 100) / 100,
      targetX: Math.round(playerCtrl.cameraTarget.x * 100) / 100,
      targetY: Math.round(playerCtrl.cameraTarget.y * 100) / 100,
      targetZ: Math.round(playerCtrl.cameraTarget.z * 100) / 100,
      fov: Math.round(camera.fov * 10) / 10,
      lifecycle: currentLifecycle,
      loopStarted,
      renderedFrames,
      occluderCount: meadow.getCameraOccluders().length,
      visibleVillageSigns: villagePosPool.slice(0, framePositions.villageCount).filter((v) => v.visible).length,
      visibleActorLabels: actorPosPool.slice(0, framePositions.actorCount).filter((a) => a.visible).length,
      nearCenterHit: probeCameraCenterHit(),
    },
    player: {
      x: Math.round(playerCtrl.player.x * 100) / 100,
      y: Math.round(playerCtrl.player.y * 100) / 100,
      z: Math.round(playerCtrl.player.z * 100) / 100,
      yaw: Math.round(playerCtrl.player.yaw * 1000) / 1000,
      flying: playerCtrl.player.flying,
      flightAlt: Math.round(playerCtrl.player.flightAlt * 100) / 100,
      moveSpeed: Math.round(playerCtrl.player.moveSpeed * 100) / 100,
      surface: resolveSurface(playerCtrl.player.x, playerCtrl.player.z),
    },
    villages: currentVillages.map((v) => ({
      id: v.id,
      label: v.label,
      x: Math.round(v.x * 100) / 100,
      z: Math.round(v.z * 100) / 100,
      radius: Math.round(v.radius * 100) / 100,
      tier: v.overallTier,
    })),
    placedModels: meadow.getPlacedModelSamples(),
    activeMemoryAuras: livingWorkflowFx.getActiveMemoryAuraCount(),
    gitPulseFlags: meadow.getGitPulseFlagSummary(),
    christmasDecorations: christmasDecor.getStats(),
    actorLod: {
      fullRigCount: lastActorLodFullCount,
      farProxyCount: lastActorLodProxyCount,
      farProxyMeshVisible: farActorProxyInst.visible,
      farProxyHasInstanceColor: Boolean(farActorProxyInst.instanceColor),
    },
    campfire: {
      x: PLAZA_LAYOUT.campfire.x,
      z: PLAZA_LAYOUT.campfire.z,
      benchX: WORLD_CAMPFIRE_BENCH_POS.x,
      benchZ: WORLD_CAMPFIRE_BENCH_POS.z,
      playerDist: Math.round(
        Math.hypot(playerCtrl.player.x - PLAZA_LAYOUT.campfire.x, playerCtrl.player.z - PLAZA_LAYOUT.campfire.z) * 100,
      ) / 100,
      spatialAmbienceDist: Math.round(spatialAmbienceScratch.campfireDist * 100) / 100,
      sittingAtCampfire: playerCtrl.isSittingAtCampfire(),
      nightFactor: Math.round(skyLighting.getNightFactor() * 1000) / 1000,
    },
    actors: Array.from(director.motions.values()).map((m) => {
      const entry = actorRigs.get(m.spec.id);
      let slot: WorldFrameActorPosition | null = null;
      for (let i = 0; i < framePositions.actorCount; i += 1) {
        const cand = actorPosPool[i];
        if (cand && cand.actorId === m.spec.id) {
          slot = cand;
          break;
        }
      }
      const actorGy = Math.max(-0.05, meadow.getGroundHeight(m.x, m.z));
      return {
        id: m.spec.id,
        name: m.spec.name,
        avatar: [m.spec.baseId, m.spec.shape, m.spec.tone, m.spec.quaker],
        role: m.spec.role,
        state: m.spec.state,
        x: Math.round(m.x * 100) / 100,
        y: Math.round((actorGy + m.flightAlt) * 100) / 100,
        z: Math.round(m.z * 100) / 100,
        flightAlt: Math.round(m.flightAlt * 100) / 100,
        tx: Math.round(m.tx * 100) / 100,
        tz: Math.round(m.tz * 100) / 100,
        worldAnim: m.worldAnim,
        distToCampfire: Math.round(
          Math.hypot(m.x - PLAZA_LAYOUT.campfire.x, m.z - PLAZA_LAYOUT.campfire.z) * 100,
        ) / 100,
        gazeTargetX: m.gazeTargetX !== null ? Math.round(m.gazeTargetX * 100) / 100 : null,
        gazeTargetZ: m.gazeTargetZ !== null ? Math.round(m.gazeTargetZ * 100) / 100 : null,
        lodStage: entry?.lodStage ?? "hidden",
        bodyVisible: entry?.bodyVisible ?? false,
        rigGroupVisible: entry?.rig.group.visible ?? false,
        farProxyIndex: entry && entry.farProxyIndex >= 0 ? entry.farProxyIndex : null,
        camDist: entry ? Math.round(entry.camDist * 100) / 100 : null,
        labelVisible: slot?.visible ?? false,
        labelScreen: slot?.visible
          ? { x: Math.round(slot.x * 10) / 10, y: Math.round(slot.y * 10) / 10 }
          : null,
        bodyScreen: entry && Number.isFinite(entry.bodyScreenX) && Number.isFinite(entry.bodyScreenY)
          ? {
              x: Math.round(entry.bodyScreenX * 10) / 10,
              y: Math.round(entry.bodyScreenY * 10) / 10,
              inViewport: entry.bodyInViewport,
            }
          : null,
      };
    }),
    visibleVillageSigns: (() => {
      const out: {
        readonly villageId: string;
        readonly commodoreId: string;
        readonly label: string;
        readonly kind: "sky-pin" | "village-sign";
        readonly distance: number;
        readonly labelScreen: { readonly x: number; readonly y: number };
      }[] = [];
      const kind = playerCtrl.isOverviewMode() ? "sky-pin" : "village-sign";
      for (let i = 0; i < framePositions.villageCount; i += 1) {
        const slot = villagePosPool[i];
        if (!slot || !slot.visible) continue;
        const spec = currentVillages.find((v) => v.id === slot.villageId);
        out.push({
          villageId: slot.villageId,
          commodoreId: slot.commodoreId,
          label: spec?.label ?? slot.villageId,
          kind,
          distance: Math.round(slot.distance * 100) / 100,
          labelScreen: { x: Math.round(slot.x * 10) / 10, y: Math.round(slot.y * 10) / 10 },
        });
      }
      return out;
    })(),
    trophyStatues: (() => {
      const out: {
        readonly villageId: string;
        readonly commodoreId: string;
        readonly label: string;
        readonly x: number;
        readonly y: number;
        readonly z: number;
        readonly completedCount: number;
        readonly openFollowupCount: number;
        readonly prCount: number;
        readonly evidenceCount: number;
        readonly hasContent: boolean;
        readonly screen: { readonly x: number; readonly y: number; readonly visible: boolean };
      }[] = [];
      for (const v of currentVillages) {
        const pos = meadow.getVillageTrophyStatuePos(v.id);
        if (!pos) continue;
        const hasContent =
          v.completedObjectiveCount > 0
          || (v.openFollowupCount ?? 0) > 0
          || (v.deliverablePrCount ?? 0) > 0
          || (v.deliverableEvidenceCount ?? 0) > 0;
        tempPos.set(pos.x, pos.y + 1.35, pos.z);
        const projected = projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop)
          && isInsideViewport(projTop.x, projTop.y, cssWidth, cssHeight);
        out.push({
          villageId: v.id,
          commodoreId: v.commodoreId,
          label: v.label,
          x: Math.round(pos.x * 100) / 100,
          y: Math.round(pos.y * 100) / 100,
          z: Math.round(pos.z * 100) / 100,
          completedCount: v.completedObjectiveCount,
          openFollowupCount: v.openFollowupCount ?? 0,
          prCount: v.deliverablePrCount ?? 0,
          evidenceCount: v.deliverableEvidenceCount ?? 0,
          hasContent,
          screen: {
            x: projected ? Math.round(projTop.x * 10) / 10 : 0,
            y: projected ? Math.round(projTop.y * 10) / 10 : 0,
            visible: projected,
          },
        });
      }
      return out;
    })(),
    warpTo: (
      x: number,
      z: number,
      opts?: {
        readonly lookAtX?: number;
        readonly lookAtZ?: number;
        readonly camDist?: number;
        readonly camPitch?: number;
        readonly camYawOffset?: number;
      },
    ) => {
      playerCtrl.teleportTo(x, z, meadow.getGroundHeight, meadow.resolveMovement, {
        exactLanding: true,
        snapCamera: true,
        ...(opts?.lookAtX !== undefined ? { lookAtX: opts.lookAtX } : {}),
        ...(opts?.lookAtZ !== undefined ? { lookAtZ: opts.lookAtZ } : {}),
        ...(opts?.camDist !== undefined ? { camDist: opts.camDist } : {}),
        ...(opts?.camPitch !== undefined ? { camPitch: opts.camPitch } : {}),
        ...(opts?.camYawOffset !== undefined ? { camYawOffset: opts.camYawOffset } : {}),
      });
    },
  });
  if (typeof window !== "undefined") {
    window.__fleetWorldPerf = getRenderStats;
    window.__fleetWorldInspect = getWorldInspect;
  }

  let elapsed = 0;
  let workshopFxAccum = 0;
  let prevNearParadeBell = false;
  let prevNearMailbox = false;
  let prevNearPond = false;
  let prevNearFishingWater = false;
  let pondViewOpen = false;
  let districtFocusActive = false;
  // 카메라-원탁 시선을 절대 가리지 않도록 파빌리온 서쪽 외곽(원탁 구도에서 정자 오른쪽 화면 가장자리 밖)으로 제독 배치
  const { x: ROUNDTABLE_VIEWER_X, z: ROUNDTABLE_VIEWER_Z } = ROUNDTABLE_VIEWER;
  let roundtableFocusActive = false;
  let roundtableFocusBlend = 0;
  let roundtableBearing = 0;
  let roundtableTargetBearing = 0;
  let roundtableHasOuterRing = false;
  const roundtableCamPosScratch = new Vector3();
  const roundtableCamTargetScratch = new Vector3();
  let admiralHandoffHidden = false;
  const syncPlayerVisibility = (): void => {
    playerRig.group.visible =
      !pondViewOpen
      && !districtFocusActive
      && !(customizerOpen && customizerFocusActorId !== null)
      && !admiralHandoffHidden
      && playerCtrl.getCameraOverride()?.hidePlayer !== true;
  };
  let lastDiveFromSky = false;
  let lastNotifiedFishingPhase: WorldFishingPhase = "idle";
  const notifyFishingPhase = (next: WorldFishingPhase): void => {
    if (next === lastNotifiedFishingPhase) return;
    lastNotifiedFishingPhase = next;
    config.onFishingPhaseChange?.(next);
  };
  const cancelFishingInternal = (): void => {
    if (fishing.getPhase() !== "idle") {
      fishing.cancel();
    }
    if (companionAnglersSyncedNonEmpty) {
      companionAnglersOut.length = 0;
      activeCoFishingIds.clear();
      fishing.syncCompanionAnglers(companionAnglersOut, elapsed);
      companionAnglersSyncedNonEmpty = false;
    }
    notifyFishingPhase("idle");
  };
  let spatialAmbienceAccum = 0;
  const spatialAmbienceScratch = {
    brookDist: 999,
    campfireDist: 999,
    forestDist: 999,
    isNight: false,
    isRain: false,
    active: false,
  };
  let sprintDustAccum = 0;
  let stardustAccum = 0;
  let stardustStep = 0;
  let playerEmoteHop = 0;
  let playerEmoteKind: "wave" | "cheer" | "spin" | "clap" | "twirl" | null = null;
  let rainUmbrellaLevel = 0;
  let snowWeatherLevel = 0;
  let customizerOpen = false;
  let customizerCenterX = 0;
  let customizerWidthFraction = 1;
  let pendingCustomizerView: "front" | "back" | undefined;
  let customizerFocusActorId: string | null = null;
  const customizerTargetScratch = { id: "", x: 0, z: 0, yaw: 0 };
  let cinemaMode = false;
  let cinemaPaused = false;
  let cinemaActiveOnly = false;
  let cinemaTimer = 0;
  let cinemaStopIndex = 0;
  let cinemaCutNonce = 0;
  let lastCinemaSig = "";
  let cinemaStopsDirty = true;
  let cinemaStopsRefreshTimer = 0;
  let cinemaOccRefreshTimer = 0;
  let lastCinemaYawCutNonce = -1;
  let cachedCinemaStops: readonly ResolvedCinemaStop[] = [];
  let cachedCinemaActiveCount = 0;
  let cachedCinemaStopSummaries: readonly WorldCinemaStopSummary[] = [];
  const cinemaAvatarOccPool: CinemaAvatarOccluder[] = [];
  let savedAdmiralTrail: WorldAdmiralTrail = "stardust";
  let currentAdmiralTrail: WorldAdmiralTrail = savedAdmiralTrail;
  let currentCommodoreGifts: Record<string, WorldAdmiralHat> = {};
  let snapshotPrimed = false;
  const prevVillageDoneCounts = new Map<string, number>();
  const prevVillageOpenAsks = new Map<string, number>();
  let lastBgmNight = -1;
  let lastBgmWeather: WorldWeatherMode | null = null;
  const cinemaTargetScratch: {
    x: number;
    y: number;
    z: number;
    dist: number;
    pitch: number;
    preferredYaw?: number;
    frontYaw?: number;
    cutNonce?: number;
    isLandmark?: boolean;
    avatarOccluders?: readonly CinemaAvatarOccluder[];
    avatarOccluderCount?: number;
  } = {
    x: 0,
    y: 1.0,
    z: 0,
    dist: 11.8,
    pitch: 0.47,
    preferredYaw: 0.36,
    frontYaw: undefined,
    cutNonce: 0,
    isLandmark: false,
    avatarOccluders: cinemaAvatarOccPool,
    avatarOccluderCount: 0,
  };
  let playerEmoteTimer = 0;
  let playerEmotePhase = 0;
  let playerLookYaw = 0;
  let playerLookPitch = 0;
  let playerHatPos = 0;
  let playerHatVel = 0;
  let prevPlayerLiftY = 0;
  let currentWeather: WorldWeatherMode = "clear";
  let rainbowLookTimer = 0;
  let landingPreviewActive = false;
  let standupActive = false;
  let prevPlayerX = playerCtrl.player.x;
  let prevPlayerZ = playerCtrl.player.z;
  let prevNow = performance.now();

  interface ActorPoseSpring {
    lookYaw: number;
    lookPitch: number;
    prevLift: number;
    hatPos: number;
    hatVel: number;
  }
  const actorPoseSprings = new Map<string, ActorPoseSpring>();

  const clampSigned = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v));
  const angleDelta = (target: number, current: number) => {
    let d = target - current;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  };
  const isEnglishDoc = () =>
    typeof document !== "undefined" && document.documentElement.lang.toLowerCase().startsWith("en");

  const resolveTrailColor = (trail: WorldAdmiralTrail, step: number): number | null => {
    if (trail === "none") return null;
    if (trail === "sakura") return TRAIL_SAKURA_COLORS[step % TRAIL_SAKURA_COLORS.length]!;
    if (trail === "rainbow") return TRAIL_RAINBOW_COLORS[step % TRAIL_RAINBOW_COLORS.length]!;
    return TRAIL_STARDUST_COLORS[step % TRAIL_STARDUST_COLORS.length]!;
  };

  const resolveToneHex = (tone: IdentityTone | undefined): number => {
    if (!tone) return 0xfbbf24;
    const rgb = PLUSH_VIVID_TONES[tone];
    return (Math.round(rgb[0] * 255) << 16)
      | (Math.round(rgb[1] * 255) << 8)
      | Math.round(rgb[2] * 255);
  };

  let outfits: WorldWardrobe["outfits"] = {};
  const applyOutfit = (spec: WorldActorSpec, rig: MongleActorRig) => {
    if (spec.role === "commodore") {
      const outfit = outfits[`commodore:${spec.commodoreId ?? spec.id}`];
      if (outfit?.full) rig.setHat(outfitHat(outfit, null));
      rig.setOutfit(outfit);
    }
    if (spec.role === "commander") rig.setOutfit(outfits[`commanders:${spec.commodoreId}`]);
  };

  const applyGiftHatForSpec = (
    spec: Pick<WorldActorSpec, "role" | "hat">,
    rig: MongleActorRig,
  ): void => {
    if (spec.role !== "commodore") return;
    rig.setHat(spec.hat);
  };

  const CINEMA_OPEN_FRONT_OFFSETS = [0, 0.26, -0.26, 0.52, -0.52, 0.78, -0.78, 1.02, -1.02] as const;
  const CINEMA_OPEN_SIDE_OFFSETS = [1.35, -1.35, 1.75, -1.75, 2.25, -2.25, Math.PI] as const;

  const computeCinemaOpenYaw = (
    targetX: number,
    targetZ: number,
    targetActorId: string | null,
    actorYaw: number,
    fallbackYaw: number,
    _outsideVillage: boolean,
  ): number => {
    const p = playerCtrl.player;
    const pDx = p.x - targetX;
    const pDz = p.z - targetZ;
    const frontRef = Number.isFinite(actorYaw) ? actorYaw : fallbackYaw;

    const evalYawBlockPenalty = (candYaw: number): number => {
      const sinY = Math.sin(candYaw);
      const cosY = Math.cos(candYaw);
      let penalty = 0;

      // 제독 실제 시야 차폐 평가(반경 1.35m 이내 직접 가로막음만 감점)
      const pAlong = pDx * sinY + pDz * cosY;
      if (pAlong > 0.15 && pAlong < 11.5) {
        const pPerp = Math.abs(pDx * cosY - pDz * sinY);
        if (pPerp < 1.35) {
          const factor = 1 - pPerp / 1.35;
          penalty += 4.2 * factor * factor;
        }
      }

      // 주변 사령관·지휘관 실제 시야 차폐 평가
      for (const other of director.motions.values()) {
        if (other.spec.id === targetActorId) continue;
        const dx = other.x - targetX;
        const dz = other.z - targetZ;
        const along = dx * sinY + dz * cosY;
        if (along <= 0.15 || along >= 11.5) continue;
        const perp = Math.abs(dx * cosY - dz * sinY);
        if (perp < 1.35) {
          const factor = 1 - perp / 1.35;
          penalty += 4.0 * factor * factor;
        }
      }
      return penalty;
    };

    // 1단계: 대상 정면 ±60°(±1.02 rad) 안에서 가리지 않는 각도를 최우선 선택
    let bestFrontYaw = frontRef;
    let bestFrontPenalty = Number.POSITIVE_INFINITY;
    let bestFrontScore = Number.POSITIVE_INFINITY;
    for (let i = 0; i < CINEMA_OPEN_FRONT_OFFSETS.length; i += 1) {
      const offset = CINEMA_OPEN_FRONT_OFFSETS[i]!;
      const candYaw = frontRef + offset;
      const penalty = evalYawBlockPenalty(candYaw);
      const score = penalty + Math.abs(offset) * 0.08;
      if (penalty < bestFrontPenalty || (penalty === bestFrontPenalty && score < bestFrontScore)) {
        bestFrontPenalty = penalty;
        bestFrontScore = score;
        bestFrontYaw = candYaw;
      }
    }
    if (bestFrontPenalty < 0.35) {
      return bestFrontYaw;
    }

    // 2단계: 정면 ±60°가 모두 가려졌을 때만 측면·후면 각도로 폴백
    let bestYaw = bestFrontYaw;
    let bestScore = bestFrontScore;
    for (let i = 0; i < CINEMA_OPEN_SIDE_OFFSETS.length; i += 1) {
      const offset = CINEMA_OPEN_SIDE_OFFSETS[i]!;
      const candYaw = frontRef + offset;
      const penalty = evalYawBlockPenalty(candYaw);
      const score = penalty + Math.abs(offset) * 0.08;
      if (score < bestScore) {
        bestScore = score;
        bestYaw = candYaw;
      }
    }
    return bestYaw;
  };

  const populateCinemaAvatarOccluders = (
    targetX: number,
    targetZ: number,
    targetDist: number,
    excludeActorId: string | null,
  ): number => {
    const maxR = targetDist + 2.5;
    const maxR2 = maxR * maxR;
    let count = 0;

    const pushOcc = (x: number, y: number, z: number, radius: number, height: number): void => {
      let slot = cinemaAvatarOccPool[count];
      if (!slot) {
        slot = { x, y, z, radius, height };
        cinemaAvatarOccPool.push(slot);
      } else {
        slot.x = x;
        slot.y = y;
        slot.z = z;
        slot.radius = radius;
        slot.height = height;
      }
      count += 1;
    };

    const p = playerCtrl.player;
    const pDx = p.x - targetX;
    const pDz = p.z - targetZ;
    if (pDx * pDx + pDz * pDz <= maxR2) {
      pushOcc(p.x, p.y, p.z, 0.72, 1.72);
    }

    for (const m of director.motions.values()) {
      if (m.spec.id === excludeActorId) continue;
      const dx = m.x - targetX;
      const dz = m.z - targetZ;
      if (dx * dx + dz * dz > maxR2) continue;
      const gy = meadow.getGroundHeight(m.x, m.z);
      pushOcc(m.x, gy + m.flightAlt, m.z, 0.72, m.spec.role === "commodore" ? 1.68 : 1.50);
    }
    return count;
  };

  // 드로어 대화 2샷 전경 가림 검사용 주변 액터 풀(대화 상대 사령관·제독 제외, 0-GC 재사용).
  const drawerAvatarOccPool: CinemaAvatarOccluder[] = [];
  const DRAWER_AVATAR_OCC_RANGE = 16;
  const populateDrawerAvatarOccluders = (focusX: number, focusZ: number, excludeActorId: string): number => {
    const maxR2 = DRAWER_AVATAR_OCC_RANGE * DRAWER_AVATAR_OCC_RANGE;
    let count = 0;
    for (const m of director.motions.values()) {
      if (m.spec.id === excludeActorId) continue;
      const dx = m.x - focusX;
      const dz = m.z - focusZ;
      if (dx * dx + dz * dz > maxR2) continue;
      const y = meadow.getGroundHeight(m.x, m.z) + m.flightAlt;
      const height = m.spec.role === "commodore" ? 1.68 : 1.50;
      let slot = drawerAvatarOccPool[count];
      if (!slot) {
        slot = { x: m.x, y, z: m.z, radius: 0.72, height };
        drawerAvatarOccPool.push(slot);
      } else {
        slot.x = m.x;
        slot.y = y;
        slot.z = m.z;
        slot.radius = 0.72;
        slot.height = height;
      }
      count += 1;
    }
    return count;
  };

  const CINEMA_TIER_LABEL_KO: Record<string, string> = {
    meadow: "초원",
    camp: "캠프",
    hamlet: "마을",
    town: "타운",
    city: "도시",
    metropolis: "성채",
  };

  interface ResolvedCinemaStop {
    readonly key: string;
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly dist: number;
    readonly pitch: number;
    readonly preferredYaw: number;
    readonly outsideVillage: boolean;
    readonly actorYaw: number;
    readonly label: string;
    readonly actorId: string | null;
    readonly commodoreId: string | null;
    readonly status: WorldCinemaStopStatus;
  }

  const buildCinemaStops = (): {
    readonly stops: readonly ResolvedCinemaStop[];
    readonly activeCount: number;
  } => {
    // 순회 후보: (1) 확인 필요·작업 중 사령관 → (2) 중앙 길드 광장 & 모닥불 → (3) 시냇물 목교 → (4) 모든 사령관 마을(발전도/활성 우선)
    const activeStops: ResolvedCinemaStop[] = [];
    const spotlightedCommodores = new Set<string>();
    for (const m of director.motions.values()) {
      if (m.spec.role !== "commodore") continue;
      const village = currentVillages.find((v) => v.commodoreId === m.spec.commodoreId);
      const needsAttn = Boolean(m.spec.needsAttention || (village && (village.needsAttention || village.openAsksCount > 0)));
      const working = needsAttn
        || m.spec.state === "running"
        || m.spec.activity !== null
        || (village?.workStep ?? null) !== null;
      if (working) {
        const gy = meadow.getGroundHeight(m.x, m.z);
        if (m.spec.commodoreId) spotlightedCommodores.add(m.spec.commodoreId);
        const outsideVillage = !village
          || Math.hypot(m.x - village.x, m.z - village.z) > Math.max(village.radius * 0.92, 5.5);
        const fallbackYaw = village ? village.gateAngle : 0.42;
        activeStops.push({
          key: m.spec.id,
          x: m.x,
          y: gy + 1.05,
          z: m.z,
          dist: 10.2,
          pitch: 0.44,
          preferredYaw: fallbackYaw,
          outsideVillage,
          actorYaw: m.yaw,
          label: m.spec.name,
          actorId: m.spec.id,
          commodoreId: m.spec.commodoreId ?? null,
          status: needsAttn ? "attention" : "working",
        });
      }
    }
    // 확인 필요 사령관을 작업 중 사령관보다 앞에 배치
    activeStops.sort((a, b) => {
      const aAttn = a.status === "attention" ? 1 : 0;
      const bAttn = b.status === "attention" ? 1 : 0;
      return bAttn - aAttn;
    });

    const activeCount = activeStops.length;
    if (cinemaActiveOnly && activeCount > 0) {
      return { stops: activeStops, activeCount };
    }

    const stops: ResolvedCinemaStop[] = [...activeStops];
    const en = isEnglishDoc();
    // 중앙 모닥불 · 길드 광장 (남동쪽 개방 시야 크레인 앵글 — 원탁 파빌리온/길드 회관 차폐 회피)
    const { x: plazaX, z: plazaZ } = PLAZA.flightPin;
    const cfGy = meadow.getGroundHeight(plazaX, plazaZ);
    stops.push({
      key: "landmark:plaza",
      x: plazaX,
      y: cfGy + 1.05,
      z: plazaZ,
      dist: 11.8,
      pitch: 0.47,
      preferredYaw: 0.36,
      outsideVillage: false,
      actorYaw: 0.36,
      label: NAVAL_BASE_ENABLED ? (en ? "Naval Base Plaza" : "해군기지 광장") : (en ? "Central Guild Plaza" : "중앙 길드 광장"),
      actorId: null,
      commodoreId: null,
      status: "landmark",
    });
    // 동쪽 시냇물 아치 목교
    const brGy = meadow.getGroundHeight(STREAM_BRIDGE_SPOTLIGHT.x, STREAM_BRIDGE_SPOTLIGHT.z);
    stops.push({
      key: "landmark:bridge",
      x: STREAM_BRIDGE_SPOTLIGHT.x,
      y: brGy + 1.05,
      z: STREAM_BRIDGE_SPOTLIGHT.z,
      dist: 11.2,
      pitch: 0.44,
      preferredYaw: -0.52,
      outsideVillage: false,
      actorYaw: -0.52,
      label: en ? "Stream Bridge" : "시냇물 목교",
      actorId: null,
      commodoreId: null,
      status: "landmark",
    });
    // 사령관 마을 전체(긴급·활성·발전도 순)
    const sortedVillages = [...currentVillages]
      .filter((v) => !spotlightedCommodores.has(v.commodoreId))
      .sort((a, b) => {
        const aAttn = a.needsAttention || a.openAsksCount > 0 ? 1 : 0;
        const bAttn = b.needsAttention || b.openAsksCount > 0 ? 1 : 0;
        if (bAttn !== aAttn) return bAttn - aAttn;
        if (b.activeObjectiveCount !== a.activeObjectiveCount) {
          return b.activeObjectiveCount - a.activeObjectiveCount;
        }
        if (b.overallTier !== a.overallTier) return b.overallTier - a.overallTier;
        return b.totalEntries - a.totalEntries;
      });
    for (const v of sortedVillages) {
      const vGy = meadow.getGroundHeight(v.x, v.z);
      let actorId: string | null = null;
      for (const m of director.motions.values()) {
        if (m.spec.role === "commodore" && m.spec.commodoreId === v.commodoreId) {
          actorId = m.spec.id;
          break;
        }
      }
      const resolvedActorId = actorId ?? `commodore:${v.commodoreId}`;
      const isAttn = v.needsAttention || v.openAsksCount > 0;
      const tierLabel = en ? v.overallTierCode : (CINEMA_TIER_LABEL_KO[v.overallTierCode] ?? v.overallTierCode);
      stops.push({
        key: resolvedActorId,
        x: v.x,
        y: vGy + 1.35,
        z: v.z,
        dist: Math.max(12.8, Math.min(16.0, v.radius * 1.42)),
        pitch: 0.48,
        preferredYaw: v.gateAngle,
        outsideVillage: false,
        actorYaw: v.gateAngle,
        label: `${v.label} · ${tierLabel}`,
        actorId: resolvedActorId,
        commodoreId: v.commodoreId,
        status: isAttn ? "attention" : "idle",
      });
    }
    return { stops, activeCount };
  };

  const resolveCinemaSpotlight = (
    index: number,
    forceRebuild = true,
    refreshOccluders = true,
  ): {
    readonly target: CinemaCameraTarget;
    readonly info: WorldCinemaSpotlightInfo | null;
    readonly chosenKey: string;
  } => {
    const needRebuild = forceRebuild || cinemaStopsDirty || cachedCinemaStops.length === 0;
    if (needRebuild) {
      const built = buildCinemaStops();
      cachedCinemaStops = built.stops;
      cachedCinemaActiveCount = built.activeCount;
      cachedCinemaStopSummaries = built.stops.map((s) => ({
        key: s.key,
        label: s.label,
        actorId: s.actorId,
        commodoreId: s.commodoreId,
        status: s.status,
      }));
      cinemaStopsDirty = false;
      cinemaStopsRefreshTimer = 0;
    }
    const stops = cachedCinemaStops;
    const total = stops.length;
    const normalizedIdx = ((index % total) + total) % total;
    const chosen = stops[normalizedIdx]!;

    // 0-GC 추적: 일반 프레임에서는 선택된 1명의 최신 좌표·정면 방향만 갱신한다.
    let tx = chosen.x;
    let ty = chosen.y;
    let tz = chosen.z;
    let liveYaw = chosen.actorYaw;
    let hasActorFront = false;
    if (chosen.actorId && chosen.status !== "landmark") {
      const tracked = director.motions.get(chosen.actorId);
      if (tracked) {
        liveYaw = tracked.yaw;
        hasActorFront = true;
        if (chosen.status === "attention" || chosen.status === "working") {
          tx = tracked.x;
          tz = tracked.z;
          ty = meadow.getGroundHeight(tx, tz) + 1.05;
        }
      }
    }

    const cutChanged = cinemaCutNonce !== lastCinemaYawCutNonce;
    if (cutChanged) {
      lastCinemaYawCutNonce = cinemaCutNonce;
      cinemaTargetScratch.preferredYaw =
        chosen.status === "attention" || chosen.status === "working"
          ? computeCinemaOpenYaw(tx, tz, chosen.actorId, liveYaw, chosen.preferredYaw, chosen.outsideVillage)
          : chosen.preferredYaw;
    }

    if (cutChanged || refreshOccluders) {
      cinemaTargetScratch.avatarOccluderCount = populateCinemaAvatarOccluders(tx, tz, chosen.dist, chosen.actorId);
      cinemaOccRefreshTimer = 0;
    }

    cinemaTargetScratch.x = tx;
    cinemaTargetScratch.y = ty;
    cinemaTargetScratch.z = tz;
    cinemaTargetScratch.dist = chosen.dist;
    cinemaTargetScratch.pitch = chosen.pitch;
    cinemaTargetScratch.frontYaw =
      hasActorFront && (chosen.status === "attention" || chosen.status === "working")
        ? liveYaw
        : undefined;
    cinemaTargetScratch.cutNonce = cinemaCutNonce;
    cinemaTargetScratch.isLandmark = chosen.status === "landmark";
    cinemaTargetScratch.avatarOccluders = cinemaAvatarOccPool;

    return {
      target: cinemaTargetScratch,
      chosenKey: chosen.key,
      info: needRebuild || cutChanged
        ? {
            label: chosen.label,
            actorId: chosen.actorId,
            commodoreId: chosen.commodoreId,
            index: normalizedIdx,
            total,
            activeOnly: cinemaActiveOnly,
            activeCount: cachedCinemaActiveCount,
            stops: cachedCinemaStopSummaries,
          }
        : null,
    };
  };

  const emitCinemaSpotlightIfChanged = (info: WorldCinemaSpotlightInfo): void => {
    let stopsSig = "";
    for (let i = 0; i < info.stops.length; i += 1) {
      const s = info.stops[i]!;
      stopsSig += `${s.key}:${s.status}:${s.label};`;
    }
    const sig = `${info.index}/${info.total}|${info.activeOnly ? 1 : 0}|${info.activeCount}|${info.label}|${info.actorId ?? ""}|${stopsSig}`;
    if (sig === lastCinemaSig) return;
    lastCinemaSig = sig;
    config.onCinemaSpotlight?.(info);
  };

  const resolvePlayerJump = (): void => {
    playJump();
    if (currentAdmiralTrail === "none") return;
    const pCur = playerCtrl.player;
    const bx = -Math.sin(pCur.yaw) * 0.24;
    const bz = -Math.cos(pCur.yaw) * 0.24;
    for (let k = 0; k < 5; k += 1) {
      const c = resolveTrailColor(currentAdmiralTrail, k);
      if (c !== null) {
        director.spawnTrailSparkle(
          pCur.x + bx + (Math.random() - 0.5) * 0.36,
          pCur.y + 0.24 + k * 0.05,
          pCur.z + bz + (Math.random() - 0.5) * 0.36,
          c,
          0.78,
          currentAdmiralTrail !== "sakura",
        );
      }
    }
  };

  const resolvePlayerLand = (): void => {
    const px = playerCtrl.player.x;
    const py = playerCtrl.player.y;
    const pz = playerCtrl.player.z;
    const surface = resolveSurface(px, pz);
    playFootstep(false, meadow.getSurfaceMaterial(px, pz));
    if (surface === "water") {
      director.spawnBurst(px, py + 0.10, pz, 0x7dd3fc, 8);
    } else {
      director.spawnDust(px, py + 0.06, pz);
      director.spawnDust(px + 0.16, py + 0.06, pz - 0.12);
      director.spawnDust(px - 0.16, py + 0.06, pz + 0.12);
    }
    if (currentAdmiralTrail !== "none") {
      for (let k = 0; k < 3; k += 1) {
        const c = resolveTrailColor(currentAdmiralTrail, k);
        if (c !== null) {
          director.spawnTrailSparkle(
            px + (Math.random() - 0.5) * 0.42,
            py + 0.18 + k * 0.05,
            pz + (Math.random() - 0.5) * 0.42,
            c,
            0.72,
            currentAdmiralTrail !== "sakura",
          );
        }
      }
    }
  };

  const resolveStarTakeoffCharge = (): void => {
    playStarTakeoffCharge();
    ribbonPrimed = false;
    const pCur = playerCtrl.player;
    director.reactToStarTakeoff(pCur.x, pCur.z);
    const theme = currentAdmiralTrail === "none" ? "stardust" : currentAdmiralTrail;
    for (let k = 0; k < 8; k += 1) {
      const c = resolveTrailColor(theme, k) ?? 0xffe57f;
      const ang = (k / 8) * Math.PI * 2;
      director.spawnTrailSparkle(
        pCur.x + Math.cos(ang) * 0.95,
        pCur.y + 0.32 + (k % 3) * 0.14,
        pCur.z + Math.sin(ang) * 0.95,
        c,
        0.84,
        true,
      );
    }
  };

  const resolveStarTakeoffAscend = (): void => {
    playStarTakeoffAscend();
    ribbonPrimed = false;
    const pCur = playerCtrl.player;
    const theme = currentAdmiralTrail === "none" ? "stardust" : currentAdmiralTrail;
    director.spawnBurst(pCur.x, pCur.y + 0.45, pCur.z, resolveTrailColor(theme, 0) ?? 0xffe57f, 14);
    for (let k = 0; k < 10; k += 1) {
      const c = resolveTrailColor(theme, k) ?? 0xffe57f;
      const ang = (k / 10) * Math.PI * 2;
      director.spawnTrailSparkle(
        pCur.x + Math.cos(ang) * 0.65,
        pCur.y + 0.28 + (k % 3) * 0.18,
        pCur.z + Math.sin(ang) * 0.65,
        c,
        0.94,
        true,
      );
    }
  };

  const resolveMeteorDive = (): void => {
    playMeteorDive();
    ribbonPrimed = false;
  };

  const resolveStarBoost = (): void => {
    playStarBoost();
  };

  const resolveBarrelRoll = (): void => {
    playBarrelRoll();
    const pCur = playerCtrl.player;
    const theme = currentAdmiralTrail === "none" ? "stardust" : currentAdmiralTrail;
    const sideX = Math.cos(pCur.yaw);
    const sideZ = -Math.sin(pCur.yaw);
    for (let k = 0; k < 12; k += 1) {
      const c = resolveTrailColor(theme, k) ?? 0xffe57f;
      const ang = (k / 12) * Math.PI * 2;
      const rX = Math.cos(ang) * 0.82;
      const rY = Math.sin(ang) * 0.82;
      director.spawnTrailSparkle(
        pCur.x + sideX * rX,
        pCur.y + 0.56 + rY,
        pCur.z + sideZ * rX,
        c,
        0.90,
        true,
      );
    }
  };

  const resolveMeteorImpact = (ix: number, iz: number): void => {
    playMeteorImpact();
    shockwaveX = ix;
    shockwaveZ = iz;
    shockwaveTimer = SHOCKWAVE_DURATION;
    const impactGy = Math.max(-0.05, meadow.getGroundHeight(ix, iz));
    const theme = currentAdmiralTrail === "none" ? "stardust" : currentAdmiralTrail;
    const burstColor = resolveTrailColor(theme, 0) ?? 0xffe57f;
    director.spawnBurst(ix, impactGy + 0.42, iz, burstColor, 22);
    for (let k = 0; k < 12; k += 1) {
      const c = resolveTrailColor(theme, k) ?? 0xffe57f;
      const ang = (k / 12) * Math.PI * 2;
      const rad = 0.55 + (k % 3) * 0.35;
      director.spawnTrailSparkle(
        ix + Math.cos(ang) * rad,
        impactGy + 0.22 + (k % 2) * 0.16,
        iz + Math.sin(ang) * rad,
        c,
        0.96,
        true,
      );
    }
    director.reactToMeteorLanding(ix, iz);
    livingWorkflowFx.resetSkyRingCombo();
    const fromSky = lastDiveFromSky;
    lastDiveFromSky = false;
    config.onMeteorLanded?.(fromSky, ix, iz);
  };

  const handleMeteorImpact = resolveMeteorImpact;
  const playerUpdateScratch: {
    -readonly [K in keyof Parameters<typeof playerCtrl.update>[0]]: Parameters<typeof playerCtrl.update>[0][K];
  } = {
    dt: 0,
    lifecycle: "diving",
    resumeDive: false,
    cameraMode: "follow",
    reducedMotion: false,
    inputLocked: false,
    focusActorPos: null,
    sightPartnerPos: null,
    focusFraming: "none",
    focusScreenCenterX: 0,
    drawerAvatarOccluders: undefined,
    drawerAvatarOccluderCount: 0,
    customizerTarget: null,
    cinemaTarget: null,
    companionCount: 0,
    camera,
    getGroundHeight: meadow.getGroundHeight,
    resolveMovement: meadow.resolveMovement,
    isWalkable: meadow.isWalkable,
    getWaterLevel: meadow.getWaterLevel,
    getCameraOccluders: getCameraOccludersFn,
    queryCameraOccludersInBox: meadow.queryCameraOccludersInBox,
    onDustParticle: director.spawnDust,
    onOverviewAutoExit: config.onOverviewAutoExit,
    onJump: resolvePlayerJump,
    onLand: resolvePlayerLand,
    onStandUp: config.onCampfireStandUp,
    onSeatChange: (seat) => {
      config.onActivitySeatChange?.(seat);
    },
    onRideExit: () => {
      config.onActivityRideChange?.(null);
      config.onActivityRideBannerChange?.(null);
    },
    onRideBannerTextChange: (text) => {
      config.onActivityRideBannerChange?.(text);
    },
    onStarTakeoffCharge: resolveStarTakeoffCharge,
    onStarTakeoffAscend: resolveStarTakeoffAscend,
    onMeteorDive: resolveMeteorDive,
    onStarBoost: resolveStarBoost,
    onBarrelRoll: resolveBarrelRoll,
    onMeteorImpact: handleMeteorImpact,
  };

  const shouldRunLoop = (): boolean =>
    !disposed
    && !contextLost
    && !document.hidden
    && currentLifecycle !== "closed"
    && currentLifecycle !== "suspended";

  const stopLoop = (): void => {
    loopStarted = false;
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const tick = (now: number) => {
    rafId = 0;
    if (!shouldRunLoop()) {
      loopStarted = false;
      prevNow = now;
      return;
    }
    if (config.isLowerUnfocusedFrameRate() && !document.hasFocus() && now - lastRenderNow < 80) {
      if (shouldRunLoop() && rafId === 0) {
        rafId = requestAnimationFrame(tick);
      }
      return;
    }
    lastRenderNow = now;

    const rawDeltaMs = now - prevNow;
    const dt = Number.isFinite(rawDeltaMs) ? Math.max(0, Math.min(0.05, rawDeltaMs * 0.001)) : 0;
    prevNow = now;
    elapsed += dt;

    const interacting = currentInteractionMode !== "closed";
    const focusedActorId = interacting ? selectedActorId : null;
    const focusedMotion = focusedActorId ? director.motions.get(focusedActorId) ?? null : null;
    const interactionKey = currentInteractionMode as string;
    const isConversing = interactionKey === "dialogue" || interactionKey === "chat";
    const cinemaActiveNow = cinemaMode && !interacting && !customizerOpen && currentLifecycle === "open";
    let activeCinemaTarget: CinemaCameraTarget | null = null;
    if (cinemaActiveNow) {
      let cutTriggered = false;
      if (!cinemaPaused) {
        cinemaTimer += dt;
        if (cinemaTimer >= CINEMA_CYCLE_SEC) {
          cinemaTimer -= CINEMA_CYCLE_SEC;
          cinemaStopIndex += 1;
          cinemaCutNonce += 1;
          cutTriggered = true;
        }
      }
      cinemaStopsRefreshTimer += dt;
      cinemaOccRefreshTimer += dt;
      const shouldRebuildStops = cutTriggered || cinemaStopsDirty || cinemaStopsRefreshTimer >= 0.75;
      const shouldRefreshOcc = cutTriggered || cinemaOccRefreshTimer >= 0.38;
      const spot = resolveCinemaSpotlight(cinemaStopIndex, shouldRebuildStops, shouldRefreshOcc);
      activeCinemaTarget = spot.target;
      if (spot.info) {
        emitCinemaSpotlightIfChanged(spot.info);
      }
    }

    const isAdmiralFocused = selectedActorId === WORLD_ADMIRAL_ACTOR_ID && !customizerOpen;
    const focusFraming: CameraFocusFraming =
      focusedMotion !== null || isAdmiralFocused
        ? interactionKey === "dialogue"
          || interactionKey === "chat"
          || interactionKey === "goals"
          || interactionKey === "info"
          || interactionKey === "settings"
          ? "drawer"
          : "none"
        : customizerOpen
          ? "customizer"
          : cinemaActiveNow
            ? "cinema"
            : "none";

    if (
      fishing.getPhase() !== "idle"
      && (
        interacting
        || customizerOpen
        || pondViewOpen
        || cinemaActiveNow
        || playerCtrl.isOverviewMode()
        || playerCtrl.isSittingAtCampfire()
        || playerCtrl.player.flying
        || playerCtrl.player.diving
        || currentLifecycle !== "open"
      )
    ) {
      cancelFishingInternal();
    }
    const isFishingActive = fishing.getPhase() !== "idle";

    if (focusedMotion) {
      focusActorPosScratch.x = focusedMotion.x;
      focusActorPosScratch.z = focusedMotion.z;
    } else if (isAdmiralFocused) {
      focusActorPosScratch.x = playerCtrl.player.x;
      focusActorPosScratch.z = playerCtrl.player.z;
    }
    const customizerFocusMotion =
      customizerOpen && customizerFocusActorId
        ? director.motions.get(customizerFocusActorId) ?? null
        : null;
    if (customizerFocusMotion) {
      customizerTargetScratch.id = customizerFocusMotion.spec.id;
      customizerTargetScratch.x = customizerFocusMotion.x;
      customizerTargetScratch.z = customizerFocusMotion.z;
      customizerTargetScratch.yaw = customizerFocusMotion.yaw;
    }

    playerUpdateScratch.dt = dt;
    playerUpdateScratch.lifecycle = currentLifecycle;
    playerUpdateScratch.resumeDive = currentResumeDive;
    playerUpdateScratch.cameraMode = currentCameraMode;
    playerUpdateScratch.reducedMotion = config.isReducedMotion();
    playerUpdateScratch.inputLocked = interacting || customizerOpen || cinemaActiveNow || isFishingActive || pondViewOpen || overlayInputLocked;
    playerUpdateScratch.focusActorPos = focusedMotion || isAdmiralFocused ? focusActorPosScratch : null;
    const prevNearMotion = lastNearActorId ? director.motions.get(lastNearActorId) ?? null : null;
    const terrainSightPartner = focusedMotion ?? prevNearMotion;
    if (terrainSightPartner) {
      sightPartnerPosScratch.x = terrainSightPartner.x;
      sightPartnerPosScratch.z = terrainSightPartner.z;
      playerUpdateScratch.sightPartnerPos = sightPartnerPosScratch;
    } else {
      playerUpdateScratch.sightPartnerPos = null;
    }
    playerUpdateScratch.focusFraming = focusFraming;
    // 좌측 드로어 오른쪽 가시 영역 [edge, cssWidth]의 가로 중심 NDC = edge / cssWidth.
    const drawerEdgePx =
      focusFraming === "drawer"
      || standupChatFocusActorId !== null
      || (!playerCtrl.player.diving && (roundtableFocusActive || roundtableFocusBlend > 0))
        ? Math.max(0, Math.min(cssWidth, config.getDrawerEdgePx?.() ?? 0))
        : 0;
    const drawerScreenCenterNdc = cssWidth > 0 ? drawerEdgePx / cssWidth : 0;
    playerUpdateScratch.focusScreenCenterX = focusFraming === "drawer" ? drawerScreenCenterNdc
      : focusFraming === "customizer" ? customizerCenterX : 0;
    if (focusFraming === "drawer" && focusedMotion) {
      playerUpdateScratch.drawerAvatarOccluders = drawerAvatarOccPool;
      playerUpdateScratch.drawerAvatarOccluderCount = populateDrawerAvatarOccluders(
        focusedMotion.x,
        focusedMotion.z,
        focusedMotion.spec.id,
      );
    } else {
      playerUpdateScratch.drawerAvatarOccluderCount = 0;
    }
    playerUpdateScratch.customizerWidthFraction = customizerWidthFraction;
    playerUpdateScratch.customizerTarget = customizerFocusMotion ? customizerTargetScratch : null;
    playerUpdateScratch.cinemaTarget = activeCinemaTarget;
    playerUpdateScratch.companionCount = director.getCompanionActorIds().length;
    playerCtrl.update(playerUpdateScratch);
    // 수첩에서 바로 착용하면 첫 프레임에 시트와 카메라가 함께 열린다.
    if (pendingCustomizerView && focusFraming === "customizer") {
      playerCtrl.setCustomizerTurnView(pendingCustomizerView);
      pendingCustomizerView = undefined;
    }

    // 합동 작전 원탁 회의 카메라 프레이밍: 좌측 원탁 드로어에 가리지 않도록 타깃을 왼쪽으로 보정해 정자를 드로어 오른쪽 가시 영역 가운데에 배치
    const reduceMotionNow = config.isReducedMotion();
    if (playerCtrl.player.diving) {
      // 점프(유성 다이브) 비행 중에는 원탁 부감 오버라이드가 3인칭 점프 추적 카메라를 덮어쓰지 않는다.
      if (!roundtableFocusActive) {
        roundtableFocusBlend = 0;
      }
    } else if (roundtableFocusActive) {
      roundtableFocusBlend = reduceMotionNow
        ? 1
        : roundtableFocusBlend + (1 - roundtableFocusBlend) * (1 - Math.exp(-dt * 6.5));
      if (roundtableFocusBlend > 0.995) roundtableFocusBlend = 1;
    } else if (roundtableFocusBlend > 0) {
      roundtableFocusBlend = reduceMotionNow
        ? 0
        : roundtableFocusBlend * Math.exp(-dt * 7.0);
      if (roundtableFocusBlend < 0.004) roundtableFocusBlend = 0;
    }
    if (
      roundtableFocusBlend > 0
      && !playerCtrl.player.diving
      && !customizerOpen
      && !cinemaActiveNow
      && !pondViewOpen
      && !playerCtrl.isOverviewMode()
    ) {
      // 바깥 줄은 통행 가능한 바닥까지 밀려난 자리와 이름표도 함께 담는다.
      const rtCamPitch = 0.37;
      const rtCamDist = roundtableHasOuterRing ? 22 : 10.5;
      const cosPitch = Math.cos(rtCamPitch);
      const rtGy = Math.max(-0.05, meadow.getGroundHeight(WORLD_ROUNDTABLE_POS.x, WORLD_ROUNDTABLE_POS.z));
      // 드로어 실측 경계가 아직 없으면 기본 드로어 폭 비율(~560px)로 가시 영역 중심을 추정한다.
      const fallbackCenterNdc = Math.min(0.48, 560 / Math.max(640, cssWidth)) * 0.96;
      const rtCenterNdc = drawerEdgePx > 0 ? drawerScreenCenterNdc : fallbackCenterNdc;
      const halfWidthAtTarget = rtCamDist * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect;
      const rightShift = -halfWidthAtTarget * rtCenterNdc;
      // 드로어 보정으로 카메라까지 옆으로 이동한다. 원탁 중심에서 본 실제 방위는 유지한다.
      roundtableBearing += angleDelta(roundtableTargetBearing, roundtableBearing)
        * (reduceMotionNow ? 1 : 1 - Math.exp(-dt * 3));
      const rtCamYaw = roundtableBearing - Math.atan2(rightShift, rtCamDist * cosPitch);
      const rightX = Math.cos(rtCamYaw);
      const rightZ = -Math.sin(rtCamYaw);
      roundtableCamTargetScratch.set(
        WORLD_ROUNDTABLE_POS.x + rightX * rightShift,
        rtGy + 1.42,
        WORLD_ROUNDTABLE_POS.z + rightZ * rightShift,
      );
      roundtableCamPosScratch.set(
        roundtableCamTargetScratch.x + Math.sin(rtCamYaw) * cosPitch * rtCamDist,
        roundtableCamTargetScratch.y + Math.sin(rtCamPitch) * rtCamDist,
        roundtableCamTargetScratch.z + Math.cos(rtCamYaw) * cosPitch * rtCamDist,
      );
      camera.position.lerp(roundtableCamPosScratch, roundtableFocusBlend);
      playerCtrl.cameraTarget.lerp(roundtableCamTargetScratch, roundtableFocusBlend);
      camera.lookAt(playerCtrl.cameraTarget);
    }

    // 점호 중 대화창이 열려 있을 때: 점호 구도·소집은 유지하되 선택 사령관이 서랍 오른쪽 가시 영역 중앙에 보이도록 카메라 중심만 가로 보정하고 닫으면 복원한다.
    let targetStandupPanX = 0;
    let targetStandupPanZ = 0;
    if (
      standupChatFocusActorId !== null
      && !playerCtrl.player.diving
      && !customizerOpen
      && !cinemaActiveNow
      && !pondViewOpen
      && !playerCtrl.isOverviewMode()
      && roundtableFocusBlend === 0
    ) {
      const standupFocusMotion = director.motions.get(standupChatFocusActorId) ?? null;
      if (standupFocusMotion) {
        const fwdX = playerCtrl.cameraTarget.x - camera.position.x;
        const fwdY = playerCtrl.cameraTarget.y - camera.position.y;
        const fwdZ = playerCtrl.cameraTarget.z - camera.position.z;
        const horizLen = Math.hypot(fwdX, fwdZ);
        const fwdLen = Math.hypot(fwdX, fwdY, fwdZ);
        if (horizLen > 1e-4 && fwdLen > 1e-4) {
          const rightX = -fwdZ / horizLen;
          const rightZ = fwdX / horizLen;
          const actorY = Math.max(-0.05, meadow.getGroundHeight(standupFocusMotion.x, standupFocusMotion.z)) + 0.85;
          const depthToActor = Math.max(
            2.5,
            ((standupFocusMotion.x - camera.position.x) * fwdX
              + (actorY - camera.position.y) * fwdY
              + (standupFocusMotion.z - camera.position.z) * fwdZ) / fwdLen,
          );
          const fallbackCenterNdc = Math.min(0.48, 560 / Math.max(640, cssWidth)) * 0.96;
          const centerNdc = drawerEdgePx > 0 ? drawerScreenCenterNdc : fallbackCenterNdc;
          const halfWidthAtActor = depthToActor * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect;
          const actorRightOffset =
            (standupFocusMotion.x - playerCtrl.cameraTarget.x) * rightX
            + (standupFocusMotion.z - playerCtrl.cameraTarget.z) * rightZ;
          const desiredShift = actorRightOffset - halfWidthAtActor * centerNdc;
          targetStandupPanX = rightX * desiredShift;
          targetStandupPanZ = rightZ * desiredShift;
        }
      }
    }
    const standupPanAlpha = reduceMotionNow ? 1 : 1 - Math.exp(-dt * 8.0);
    standupChatPanX += (targetStandupPanX - standupChatPanX) * standupPanAlpha;
    standupChatPanZ += (targetStandupPanZ - standupChatPanZ) * standupPanAlpha;
    if (
      standupChatFocusActorId === null
      && Math.abs(standupChatPanX) < 0.002
      && Math.abs(standupChatPanZ) < 0.002
    ) {
      standupChatPanX = 0;
      standupChatPanZ = 0;
    }
    if (
      (standupChatPanX !== 0 || standupChatPanZ !== 0)
      && !playerCtrl.player.diving
      && !customizerOpen
      && !cinemaActiveNow
      && !pondViewOpen
      && !playerCtrl.isOverviewMode()
      && roundtableFocusBlend === 0
    ) {
      camera.position.x += standupChatPanX;
      camera.position.z += standupChatPanZ;
      standupChatLookTargetScratch.set(
        playerCtrl.cameraTarget.x + standupChatPanX,
        playerCtrl.cameraTarget.y,
        playerCtrl.cameraTarget.z + standupChatPanZ,
      );
      camera.lookAt(standupChatLookTargetScratch);
    }

    if (playerEmoteHop > 0) {
      playerEmoteHop = Math.max(0, playerEmoteHop - dt * 1.9);
    }
    if (playerEmoteTimer > 0) {
      playerEmoteTimer = Math.max(0, playerEmoteTimer - dt);
      playerEmotePhase += dt;
      if (playerEmoteTimer === 0) {
        playerEmoteKind = null;
        playerEmotePhase = 0;
      }
    }
    if (rainbowLookTimer > 0) {
      rainbowLookTimer = Math.max(0, rainbowLookTimer - dt);
    }

    // `Shift` 대시 질주 시 지면 재질별 미세 먼지/물보라 파티클 방출 (기존 풀 재사용, Draw Call +0)
    if (currentLifecycle === "open" && playerCtrl.isSprinting() && playerCtrl.player.onGround) {
      sprintDustAccum += dt;
      if (sprintDustAccum >= 0.10) {
        sprintDustAccum = 0;
        const surface = resolveSurface(playerCtrl.player.x, playerCtrl.player.z);
        if (surface === "water") {
          director.spawnBurst(playerCtrl.player.x, playerCtrl.player.y + 0.10, playerCtrl.player.z, 0x7dd3fc, 3);
        } else {
          director.spawnDust(playerCtrl.player.x, playerCtrl.player.y + 0.08, playerCtrl.player.z);
        }
      }
    } else {
      sprintDustAccum = 0;
    }

    // ⭐ 드레스업 시즌2 제독 4종 이동 궤적(`stardust`/`sakura`/`rainbow`/`none`, 기존 단일 파티클 풀 재사용, Draw Call +0)
    // 지상 보행·질주·체공 + 별빛 비행·유성 급강하 코멧 스파클 통합 처리
    if (
      currentLifecycle === "open"
      && !config.isReducedMotion()
      && (currentAdmiralTrail !== "none" || playerCtrl.player.flying || playerCtrl.player.diving)
    ) {
      const pCur = playerCtrl.player;
      const isChargeNow = pCur.takeoffPhase === "charge";
      const isAscendNow = pCur.takeoffPhase === "ascend";
      const isDivingNow = pCur.diving;
      const isFlyingNow = pCur.flying && !isChargeNow && !isAscendNow;
      const isAirborne = !isChargeNow && !isAscendNow && !isFlyingNow && !isDivingNow && !pCur.onGround && pCur.playerJumpY > 0.12;
      const isSprintingNow = !isChargeNow && !isAscendNow && !isFlyingNow && !isDivingNow && playerCtrl.isSprinting() && pCur.onGround;
      const isWalkingNow = !isChargeNow && !isAscendNow && !isFlyingNow && !isDivingNow && pCur.walking && pCur.onGround && !isSprintingNow;
      const trailTheme = currentAdmiralTrail === "none" ? "stardust" : currentAdmiralTrail;

      if (isChargeNow || isAscendNow || isDivingNow || isFlyingNow || isSprintingNow || isWalkingNow || isAirborne) {
        const interval = isAscendNow
          ? 0.028
          : isChargeNow
            ? 0.055
            : isDivingNow
              ? 0.032
              : isFlyingNow
                ? (pCur.boosting ? 0.055 : 0.11)
                : isSprintingNow
                  ? 0.083
                  : isAirborne
                    ? 0.14
                    : 0.285;
        stardustAccum += dt;
        if (stardustAccum >= interval) {
          stardustAccum -= interval;
          if (stardustAccum > interval) stardustAccum = 0;
          const colorHex = resolveTrailColor(trailTheme, stardustStep);
          stardustStep = (stardustStep + 1) % 42;
          if (isChargeNow) {
            // 1단계 화이팅 충전: 제독 주변에서 안쪽으로 모여들며 솟아오르는 황금 에너지 스파클
            const ang = elapsed * 7.5 + stardustStep * 1.15;
            const rad = Math.max(0.28, (1 - pCur.takeoffProgress) * 1.15 + 0.25);
            director.spawnTrailSparkle(
              pCur.x + Math.cos(ang) * rad,
              pCur.y + 0.25 + pCur.takeoffProgress * 0.55,
              pCur.z + Math.sin(ang) * rad,
              colorHex ?? 0xffe57f,
              0.78,
              true,
            );
          } else if (isAscendNow) {
            // 2단계 회오리 급상승: 아래로 뿜어지는 이중 나선 별가루 소용돌이
            const ang = elapsed * 18.0 + stardustStep * 0.9;
            const rad = 0.52 + (1 - pCur.takeoffProgress) * 0.35;
            director.spawnTrailSparkle(
              pCur.x + Math.cos(ang) * rad,
              Math.max(0.15, pCur.y - 0.18),
              pCur.z + Math.sin(ang) * rad,
              colorHex ?? 0xffe57f,
              0.92,
              false,
            );
            const color2 = resolveTrailColor(trailTheme, stardustStep + 1);
            if (color2 !== null) {
              director.spawnTrailSparkle(
                pCur.x - Math.cos(ang) * rad,
                Math.max(0.15, pCur.y - 0.32),
                pCur.z - Math.sin(ang) * rad,
                color2,
                0.76,
                false,
              );
            }
          } else {
            const backX = -Math.sin(pCur.yaw);
            const backZ = -Math.cos(pCur.yaw);
            const sideX = Math.cos(pCur.yaw);
            const sideZ = -Math.sin(pCur.yaw);
            const jitter = ((stardustStep % 5) - 2) * (isFlyingNow || isDivingNow ? 0.22 : 0.11);
            // 비행·급강하 시에는 별빛 망토 뒤·발끝 아래로 궤적을 띄워 망토 중앙과 겹치지 않게 한다.
            const trailDist = isDivingNow ? 1.05 : isFlyingNow ? 1.05 : isSprintingNow ? 0.44 : 0.30;
            const sx = pCur.x + backX * trailDist + sideX * jitter;
            const sz = pCur.z + backZ * trailDist + sideZ * jitter;
            const sy = pCur.y + (isDivingNow ? 0.12 : isFlyingNow ? -0.06 : isAirborne ? 0.38 : isSprintingNow ? 0.32 + (stardustStep % 2) * 0.22 : 0.26);
            if (colorHex !== null) {
              const driftUp = trailTheme !== "sakura" && !isFlyingNow && !isDivingNow;
              const scale = isDivingNow ? 0.72 : isFlyingNow ? (pCur.boosting ? 0.62 : 0.48) : isSprintingNow ? 0.78 : isAirborne ? 0.72 : 0.64;
              director.spawnTrailSparkle(sx, sy, sz, colorHex, scale, driftUp);
              if ((isSprintingNow || isDivingNow || (isFlyingNow && pCur.boosting)) && stardustStep % 2 === 0) {
                const color2 = resolveTrailColor(trailTheme, stardustStep + 1);
                if (color2 !== null) {
                  director.spawnTrailSparkle(sx - sideX * 0.20, sy + (isFlyingNow || isDivingNow ? -0.06 : 0.12), sz - sideZ * 0.20, color2, scale * 0.82, driftUp);
                }
              }
            }
          }
        }
      } else {
        stardustAccum = 0;
      }
    } else {
      stardustAccum = 0;
    }

    playerPosVec.set(playerCtrl.player.x, playerCtrl.player.y, playerCtrl.player.z);
    framePositions.playerWorldX = playerCtrl.player.x;
    framePositions.playerWorldZ = playerCtrl.player.z;
    framePositions.playerYaw = playerCtrl.player.yaw;

    // 플레이어 지상 보행 발소리 (돌길·풀밭·나무다리·물가 재질별, 오디오 내부 280ms 쿨다운)
    if (dt > 0.001) {
      const movedDist = Math.hypot(playerCtrl.player.x - prevPlayerX, playerCtrl.player.z - prevPlayerZ);
      const speed = movedDist / dt;
      if (
        currentLifecycle === "open"
        && !playerCtrl.isOverviewMode()
        && playerCtrl.player.walking
        && speed > 0.45
        && speed < 24
      ) {
        playFootstep(playerCtrl.isSprinting(), meadow.getSurfaceMaterial(playerCtrl.player.x, playerCtrl.player.z));
      }
    }
    prevPlayerX = playerCtrl.player.x;
    prevPlayerZ = playerCtrl.player.z;

    companionFlightCtxScratch.reducedMotion = reduceMotionNow;
    companionFlightCtxScratch.playerYaw = playerCtrl.player.yaw;
    companionFlightCtxScratch.playerTakeoffPhase = playerCtrl.player.takeoffPhase;
    companionFlightCtxScratch.playerTakeoffProgress = playerCtrl.player.takeoffProgress;
    companionFlightCtxScratch.playerFlying = playerCtrl.player.flying;
    companionFlightCtxScratch.playerDiving = playerCtrl.player.diving;
    companionFlightCtxScratch.playerBoosting = playerCtrl.player.boosting;
    companionFlightCtxScratch.playerVx = playerCtrl.player.vx;
    companionFlightCtxScratch.playerVz = playerCtrl.player.vz;
    companionFlightCtxScratch.playerFlightAlt = playerCtrl.player.flightAlt;
    companionFlightCtxScratch.playerMoveSpeed = playerCtrl.player.moveSpeed;
    companionFlightCtxScratch.playerFlightRoll = playerCtrl.player.flightRoll;
    companionFlightCtxScratch.playerFlightPitch = playerCtrl.player.flightPitch;
    companionFlightCtxScratch.playerBarrelRollTimer = playerCtrl.player.barrelRollTimer;
    companionFlightCtxScratch.playerHeroLandTimer = playerCtrl.player.heroLandTimer;
    companionFlightCtxScratch.playerSittingAtCampfire = playerCtrl.isSittingAtCampfire();

    // 소품을 입혀 보는 동안 한가한 사령관의 산책만 잠시 멈춘다. 근무·복귀 비행은 계속한다.
    const fitting = customizerFocusMotion?.spec.role === "commodore"
      && offDutyOnGround(customizerFocusMotion)
      && isRestingWorldMonggle(customizerFocusMotion.spec, { busyActorIds: getBusyActorIds() });
    expeditions.update(dt, elapsed, reduceMotionNow);
    const nearIdRaw = director.update(
      dt,
      elapsed,
      skyLighting.nightFactor,
      playerPosVec,
      focusedActorId ?? (fitting ? customizerFocusActorId : null),
      meadow.isWalkable,
      meadow.resolveMovement,
      companionFlightCtxScratch,
    );
    const nearId = (playerCtrl.player.flying || playerCtrl.player.diving) ? null : nearIdRaw;
    lastNearActorId = nearId;
    const nearMotion = nearId ? director.motions.get(nearId) : undefined;
    framePositions.nearActorDist = nearMotion
      ? Math.hypot(nearMotion.x - playerCtrl.player.x, nearMotion.z - playerCtrl.player.z)
      : Number.POSITIVE_INFINITY;
    const fishingSpot = fishingSpotAt(playerCtrl.player.x, playerCtrl.player.z);
    framePositions.brookEdgeDist = fishingSpot
      ? Math.hypot(fishingSpot.x - playerCtrl.player.x, fishingSpot.z - playerCtrl.player.z)
      : distanceToBrookEdge(playerCtrl.player.x, playerCtrl.player.z);
    config.onNearActorChanged(nearId);

    // 리빙 워크플로우 3D 비주얼 FX (긴급 비콘 기둥 · 별빛 전령 구슬 · 마을 목표 진행 크리스탈 · 하늘 별빛 링 · 합동 아치 · 정문 결재 비콘)
    const prevFishingPhase = fishing.getPhase();
    const nextFishingPhase = fishing.update(
      dt,
      elapsed,
      playerCtrl.player.x,
      playerCtrl.player.y,
      playerCtrl.player.z,
      playerCtrl.player.yaw,
      handleBobberSplash,
    );
    if (nextFishingPhase !== "idle" && nextFishingPhase !== "caught") {
      // 낚시 중 별 제독이 찌 방향을 자연스럽게 마주보도록 회전 동기화
      const targetFishYaw = fishing.getCastTargetYaw();
      playerCtrl.player.yaw += angleDelta(targetFishYaw, playerCtrl.player.yaw) * Math.min(1, dt * 11.0);

      // 동행 사령관 최대 3명이 시냇가 양옆에 자리 잡고 함께 미니 낚싯대·찌 드리우기 (0-GC 풀링)
      const compIds = director.getCompanionActorIds();
      companionAnglersOut.length = 0;
      activeCoFishingIds.clear();
      if (compIds.length > 0) {
        const pProf = brookProfile(playerCtrl.player.x);
        const bankSign = playerCtrl.player.z >= pProf.centerZ ? 1 : -1;
        const slideLerp = Math.min(1, dt * 4.5);
        for (let ci = 0; ci < compIds.length && companionAnglersOut.length < CO_FISH_BANK_OFFSETS.length; ci += 1) {
          const cid = compIds[ci]!;
          const m = director.motions.get(cid);
          if (!m || m.mounted || m.flightAlt >= 0.5) continue;
          const slotIdx = companionAnglersOut.length;
          const bx = Math.max(-78, Math.min(78, playerCtrl.player.x + CO_FISH_BANK_OFFSETS[slotIdx]!));
          const bProf = brookProfile(bx);
          const bz = bProf.centerZ + bankSign * (bProf.halfWidth + 0.95);
          const nextPos = meadow.resolveMovement(
            m.x,
            m.z,
            m.x + (bx - m.x) * slideLerp,
            m.z + (bz - m.z) * slideLerp,
            0.48,
          );
          m.x = nextPos.x;
          m.z = nextPos.z;
          m.tx = nextPos.x;
          m.tz = nextPos.z;
          const faceWaterYaw = Math.atan2(0, bProf.centerZ - m.z);
          m.yaw += angleDelta(faceWaterYaw, m.yaw) * Math.min(1, dt * 10.0);
          m.moving = false;
          m.moveSpeed = 0;
          m.worldAnim = "fish-wait";
          m.expression = nextFishingPhase === "bite" ? "surprised" : "happy";
          m.blush = nextFishingPhase === "bite" ? 0.55 : 0.28;
          const pose = companionAnglerPool[slotIdx]!;
          pose.id = m.spec.id;
          pose.x = m.x;
          pose.y = meadow.getGroundHeight(m.x, m.z);
          pose.z = m.z;
          pose.yaw = m.yaw;
          companionAnglersOut.push(pose);
          activeCoFishingIds.add(m.spec.id);
        }
      }
      if (companionAnglersOut.length > 0 || companionAnglersSyncedNonEmpty) {
        fishing.syncCompanionAnglers(companionAnglersOut, elapsed);
        companionAnglersSyncedNonEmpty = companionAnglersOut.length > 0;
      }
    } else if (companionAnglersSyncedNonEmpty) {
      companionAnglersOut.length = 0;
      if (nextFishingPhase === "idle") {
        activeCoFishingIds.clear();
      }
      fishing.syncCompanionAnglers(companionAnglersOut, elapsed);
      companionAnglersSyncedNonEmpty = false;
    }
    if (nextFishingPhase !== prevFishingPhase) {
      if (nextFishingPhase === "bite") {
        playFishingBite();
      } else if (prevFishingPhase === "bite" && nextFishingPhase === "idle") {
        config.onFishingMissed?.();
      }
      notifyFishingPhase(fishing.getUiPhase());
    }

    const onGroundOpen =
      currentLifecycle === "open"
      && !playerCtrl.isOverviewMode()
      && !playerCtrl.player.flying
      && !playerCtrl.player.diving;
    const nearBellNow =
      onGroundOpen
      && Math.hypot(playerCtrl.player.x - PARADE_BELL_POS.x, playerCtrl.player.z - PARADE_BELL_POS.z) <= 3.1;
    if (nearBellNow !== prevNearParadeBell) {
      prevNearParadeBell = nearBellNow;
      config.onNearParadeBellChange?.(nearBellNow);
    }
    const nearMailboxNow =
      onGroundOpen
      && Math.hypot(playerCtrl.player.x - MAILBOX_POS.x, playerCtrl.player.z - MAILBOX_POS.z) <= MAILBOX_POS.radius + 1.55;
    if (nearMailboxNow !== prevNearMailbox) {
      prevNearMailbox = nearMailboxNow;
      config.onNearMailboxChange?.(nearMailboxNow);
    }
    const nearPondNow =
      onGroundOpen
      && !playerCtrl.isSittingAtCampfire()
      && Math.hypot(playerCtrl.player.x - STARLIGHT_POND_POS.x, playerCtrl.player.z - STARLIGHT_POND_POS.z) <= STARLIGHT_POND_POS.radius + 1.35;
    if (nearPondNow !== prevNearPond) {
      prevNearPond = nearPondNow;
      config.onNearPondChange?.(nearPondNow);
    }
    const nearWaterNow =
      onGroundOpen
      && !playerCtrl.isSittingAtCampfire()
      && !playerCtrl.getActiveRide()
      && fishing.isNearWater(playerCtrl.player.x, playerCtrl.player.z);
    if (nearWaterNow !== prevNearFishingWater) {
      prevNearFishingWater = nearWaterNow;
      config.onNearFishingWaterChange?.(nearWaterNow);
    }

    livingWorkflowFx.setSkyRingsVisible(playerCtrl.isOverviewMode());
    if (
      landingPreviewActive
      && (!playerCtrl.isOverviewMode() || !playerCtrl.player.flying || playerCtrl.player.diving)
    ) {
      livingWorkflowFx.setLandingPreview(null);
      landingPreviewActive = false;
    }
    if (playerCtrl.player.flying) {
      const ringHit = livingWorkflowFx.checkSkyRingPass(
        playerCtrl.player.x,
        playerCtrl.player.y,
        playerCtrl.player.z,
        true,
      );
      if (ringHit) {
        playerCtrl.triggerSkyBoostBurst(1.8);
        playSkyRingPass(ringHit.comboCount);
        director.triggerSquadronRingBoost();
        config.onSkyRingPass?.(ringHit.comboCount, ringHit.boostTrigger);
      }
    }

    // 거리 기반 공간 자연음 (시냇물·모닥불·숲, 0.12s 스로틀, 0-GC)
    spatialAmbienceAccum += dt;
    if (spatialAmbienceAccum >= 0.12) {
      spatialAmbienceAccum = 0;
      spatialAmbienceScratch.brookDist = meadow.getNearestBrookDist(playerCtrl.player.x, playerCtrl.player.z);
      spatialAmbienceScratch.campfireDist = Math.hypot(
        playerCtrl.player.x - PLAZA_LAYOUT.campfire.x,
        playerCtrl.player.z - PLAZA_LAYOUT.campfire.z,
      );
      spatialAmbienceScratch.forestDist = meadow.getNearestForestDist(playerCtrl.player.x, playerCtrl.player.z);
      spatialAmbienceScratch.isNight = skyLighting.getNightFactor() > 0.45;
      spatialAmbienceScratch.isRain = currentWeather === "rain";
      spatialAmbienceScratch.active = currentLifecycle === "open";
      updateSpatialAmbience(spatialAmbienceScratch);
    }

    // 우천 연잎 우산 · 설경 입김/서리 부드러운 0↔1 보간
    const rainTarget = currentWeather === "rain" ? 1 : 0;
    rainUmbrellaLevel += (rainTarget - rainUmbrellaLevel) * Math.min(1, dt * 4.2);
    if (rainUmbrellaLevel < 0.005) rainUmbrellaLevel = 0;
    else if (rainUmbrellaLevel > 0.995) rainUmbrellaLevel = 1;

    const snowTarget = currentWeather === "snow" ? 1 : 0;
    snowWeatherLevel += (snowTarget - snowWeatherLevel) * Math.min(1, dt * 3.0);
    if (snowWeatherLevel < 0.005) snowWeatherLevel = 0;
    else if (snowWeatherLevel > 0.995) snowWeatherLevel = 1;

    // 살아 움직이는 공방 FX 에미터 주기 방출 (0 할당, 단일 InstancedMesh 풀)
    workshopFxAccum += dt;
    if (workshopFxAccum >= WORKSHOP_FX_INTERVAL_SEC) {
      workshopFxAccum -= WORKSHOP_FX_INTERVAL_SEC;
      const emitters = meadow.getLiveWorkshopEmitters();
      for (let ei = 0; ei < emitters.length; ei += 1) {
        const em = emitters[ei]!;
        director.emitWorkshopFx(em.x, em.y, em.z, em.kind);
      }
    }

    commanderPositions.length = 0;
    let cmdrIdx = 0;
    for (const m of director.motions.values()) {
      if (m.spec.role === "commander") {
        let vec = commanderPosPool[cmdrIdx];
        if (!vec) {
          vec = new Vector3();
          commanderPosPool.push(vec);
        }
        vec.set(m.x, meadow.getGroundHeight(m.x, m.z) + (m.dutyPhase ? m.flightAlt : 0), m.z);
        commanderPositions.push(vec);
        cmdrIdx += 1;
      }
    }

    // 56m 확장 심시티 마을 전역에서 그림자가 끊기지 않도록 카메라 주시점으로 텍셀 스냅 추적한다.
    const shadowFocusTargetX = playerCtrl.cameraTarget.x;
    const shadowFocusTargetZ = playerCtrl.cameraTarget.z;
    const shadowFocusChanged = skyLighting.updateShadowFocus(shadowFocusTargetX, shadowFocusTargetZ);
    const shadowFocusJump =
      Math.hypot(shadowFocusTargetX - prevShadowFocusX, shadowFocusTargetZ - prevShadowFocusZ)
      >= SHADOW_FOCUS_JUMP_DIST;
    skyLighting.update(dt, elapsed, currentTimeMode, playerPosVec, commanderPositions, camera.quaternion, camera.position);
    if (Math.abs(skyLighting.nightFactor - lastBgmNight) > 0.05 || currentWeather !== lastBgmWeather) {
      lastBgmNight = skyLighting.nightFactor;
      lastBgmWeather = currentWeather;
      updateBgmEnvironment(skyLighting.nightFactor, currentWeather);
    }
    scene.environmentIntensity = 0.42 * (1 - skyLighting.nightFactor * 0.65);
    livingWorkflowCtx.nightFactor = skyLighting.nightFactor;
    livingWorkflowCtx.snowFactor = snowWeatherLevel;
    livingWorkflowCtx.flightAltitude = playerCtrl.player.flightAlt;
    livingWorkflowCtx.reducedMotion = config.isReducedMotion();
    if (NAVAL_BASE_ENABLED) {
      const { pier } = NAVAL_BASE_LAYOUT;
      updateNavalOperations(scene, onWatch, elapsed, dt, skyLighting.nightFactor, camera.position, reduceMotionNow,
        currentLifecycle === "open" && Math.hypot(playerCtrl.player.x - pier.x, playerCtrl.player.z - pier.z) < 124, director.motions);
    }
    livingWorkflowCamScratch.x = camera.position.x;
    livingWorkflowCamScratch.z = camera.position.z;
    livingWorkflowFx.update(dt, elapsed, currentVillages, currentActors, livingWorkflowCtx);
    supplyCrate.update(dt, reduceMotionNow);
    meadow.update(
      dt,
      elapsed,
      skyLighting.nightFactor,
      skyLighting.sunDir,
      camera.quaternion,
      getLiveActorPosition,
      camera.position,
      playerCtrl.player.flightAlt,
      playerCtrl.player,
    );
    villageAura.update(
      dt,
      elapsed,
      skyLighting.nightFactor,
      camera.quaternion,
      currentVillages,
      currentActors,
      camera.position,
      playerCtrl.player.flightAlt,
    );
    christmasDecor.update(elapsed, skyLighting.nightFactor);

    const useBloom =
      currentGraphicsQuality !== "eco"
      && (
        skyLighting.nightFactor > 0.02
        || director.hasActiveFx()
        || playerCtrl.player.diving
        || shockwaveTimer > 0
      );
    let activeComposer: EffectComposer | null = null;
    if (useBloom) warmBloomInBackground();
    if (useBloom && bloomReady) {
      const pipeline = ensureBloomPipeline();
      pipeline.bloomPass.enabled = true;
      // 야간에도 창문·등불·반딧불이·모닥불 코어 등 진정한 발광체만 블룸되도록 임계값 상향 유지
      pipeline.bloomPass.threshold = 1.14 - skyLighting.nightFactor * 0.06;
      pipeline.bloomPass.strength = 0.07 + skyLighting.nightFactor * 0.09;
      activeComposer = pipeline.composer;
    } else if (bloomPipeline) {
      bloomPipeline.bloomPass.enabled = false;
    } else if (!bloomPrewarmed && currentGraphicsQuality !== "eco" && skyLighting.nightFactor > 0.01) {
      // 해질녘 진입 직전에 비동기로 블룸 셰이더를 선컴파일해 첫 블룸 프레임 스톨을 예방한다.
      warmBloomInBackground();
    }

    syncViewProjAndDecorFrustum();

    const fuzz = config.getFuzz();

    // 플레이어 아바타 포즈 · 전용 애니메이션 · 표정 · 2차 모자 스프링 · 시선 추적 갱신
    const p = playerCtrl.player;
    const activeSeatNow = playerCtrl.getActiveSeat();
    const activeRidePoseNow = playerCtrl.getActiveRidePose();
    const rawGround = Math.max(-0.05, meadow.getGroundHeight(p.x, p.z));
    const airborne = activeRidePoseNow?.airborne === true;
    const rideLift = airborne ? Math.max(0, p.y - rawGround) : 0;
    const pGround = activeRidePoseNow
      ? airborne ? p.y - rideLift : activeRidePoseNow.y + (activeRidePoseNow.seatHeight ?? 0)
      : activeSeatNow
        ? meadow.getGroundHeight(p.x, p.z) + (activeSeatNow.yOffset ?? 0)
        : rawGround;
    const pHop = p.walking && p.onGround ? Math.abs(Math.sin(elapsed * (p.sprinting ? 15 : 10))) * 0.14 : 0;
    const pEmoteLift = playerEmoteHop > 0
      ? Math.sin(Math.min(1, playerEmoteHop) * Math.PI) * (playerEmoteKind === "spin" || playerEmoteKind === "twirl" ? 0.68 : 0.42)
      : 0;
    const pTotalLift = activeRidePoseNow || activeSeatNow ? rideLift : p.playerJumpY + pHop + pEmoteLift;

    activityFrameScratch.dt = dt;
    activityFrameScratch.elapsed = elapsed;
    activityFrameScratch.night = skyLighting.getNightFactor();
    activityFrameScratch.timeMode = currentTimeMode;
    activityFrameScratch.weather = currentWeather;
    activityFrameScratch.previousWeather = previousWeatherMode;
    activityFrameScratch.weatherChangedAt = weatherChangedAt;
    activityFrameScratch.season = resolveWorldSeason();
    activityFrameScratch.rainbowActive = skyLighting.isRainbowActive();
    activityFrameScratch.quality = currentGraphicsQuality;
    activityFrameScratch.currentRegionId = meadow.getRegionAt(p.x, p.z);
    activityFrameScratch.playerX = p.x;
    activityFrameScratch.playerY = pGround + pTotalLift;
    activityFrameScratch.playerZ = p.z;
    activityFrameScratch.playerYaw = p.yaw;
    activityFrameScratch.cameraX = camera.position.x;
    activityFrameScratch.cameraZ = camera.position.z;
    activityRuntime.update(activityFrameScratch);

    // 🌠 3D 쌍발 윙팁 별빛 리본 갱신 (좌/우 28세그먼트 0-GC 링버퍼, 에이스 추격 시점 눈부심 방지 · 정지 호버 감쇠)
    const ribbonActive = currentLifecycle === "open" && (p.diving || (p.flying && p.takeoffPhase !== "charge"));
    const meteorEnabled = !reduceMotionNow && currentAdmiralTrail !== "none";
    admiralMeteor.update(elapsed, ribbonActive, meteorEnabled, skyLighting.nightFactor,
      p.x, pGround + pTotalLift, p.z);
    ribbonFade = ribbonActive
      ? Math.min(1, ribbonFade + dt * 6.5)
      : Math.max(0, ribbonFade - dt * 3.8);
    if (ribbonActive || ribbonFade > 0.005) {
      const fwdX = Math.sin(p.yaw);
      const fwdZ = Math.cos(p.yaw);
      const rightX = Math.cos(p.yaw);
      const rightZ = -Math.sin(p.yaw);
      const wingSpan = p.diving ? 0.42 : 0.56;
      const headBack = p.diving ? 0.48 : 0.54;
      const rollTiltY = Math.sin(p.flightRoll) * 0.24;
      const waveL = Math.sin(elapsed * 8.5) * 0.05;
      const waveR = Math.sin(elapsed * 8.5 + 1.6) * 0.05;

      const baseHeadX = p.x - fwdX * headBack;
      const baseHeadY = pGround + pTotalLift + 0.56;
      const baseHeadZ = p.z - fwdZ * headBack;
      const headXL = baseHeadX - rightX * wingSpan;
      const headYL = baseHeadY + rollTiltY + waveL;
      const headZL = baseHeadZ - rightZ * wingSpan;
      const headXR = baseHeadX + rightX * wingSpan;
      const headYR = baseHeadY - rollTiltY + waveR;
      const headZR = baseHeadZ + rightZ * wingSpan;

      // 수직 이륙 상승이 끝나 순항으로 전환될 때 하향 직선 꼬리가 남지 않도록 진행 방향 뒤로 리본을 부드럽게 재배열
      if (prevRibbonTakeoffPhase === "ascend" && p.takeoffPhase === "none") {
        ribbonPrimed = false;
      }
      prevRibbonTakeoffPhase = p.takeoffPhase;

      if (!ribbonPrimed) {
        ribbonPrimed = true;
        for (let i = 0; i < METEOR_RIBBON_SEGMENTS; i += 1) {
          const initBack = i * 0.14;
          ribbonPtsXL[i] = headXL - fwdX * initBack;
          ribbonPtsYL[i] = headYL;
          ribbonPtsZL[i] = headZL - fwdZ * initBack;
          ribbonPtsXR[i] = headXR - fwdX * initBack;
          ribbonPtsYR[i] = headYR;
          ribbonPtsZR[i] = headZR - fwdZ * initBack;
        }
      } else {
        // 호버·저속 비행 중에도 뒤쪽으로 은은한 별빛 바람 꼬리가 흐르도록 미세 후방 드리프트 적용
        const hoverDrift = p.diving || p.takeoffPhase === "ascend"
          ? 0
          : Math.max(0, 3.2 - p.moveSpeed) * dt * 1.2;
        const driftX = -fwdX * hoverDrift;
        const driftZ = -fwdZ * hoverDrift;
        for (let i = METEOR_RIBBON_SEGMENTS - 1; i > 0; i -= 1) {
          const swayY = hoverDrift > 0 ? Math.sin(elapsed * 4.2 - i * 0.35) * 0.008 : 0;
          ribbonPtsXL[i] = ribbonPtsXL[i - 1]! + driftX;
          ribbonPtsYL[i] = ribbonPtsYL[i - 1]! + swayY;
          ribbonPtsZL[i] = ribbonPtsZL[i - 1]! + driftZ;
          ribbonPtsXR[i] = ribbonPtsXR[i - 1]! + driftX;
          ribbonPtsYR[i] = ribbonPtsYR[i - 1]! - swayY;
          ribbonPtsZR[i] = ribbonPtsZR[i - 1]! + driftZ;
        }
        ribbonPtsXL[0] = headXL;
        ribbonPtsYL[0] = headYL;
        ribbonPtsZL[0] = headZL;
        ribbonPtsXR[0] = headXR;
        ribbonPtsYR[0] = headYR;
        ribbonPtsZR[0] = headZR;
      }

      const isAscending = p.takeoffPhase === "ascend";
      const ascendAltT = isAscending ? Math.max(0, Math.min(1, (p.flightAlt - 11.5) / 6.5)) : 0;
      const ascendFade = isAscending ? 1.0 - ascendAltT * 0.65 : 1.0;
      const boostAmt = p.diving ? 0.85 : isAscending ? 0.35 : p.boosting ? 0.82 : Math.min(0.42, p.moveSpeed / 28);
      const speedT = p.diving || isAscending
        ? 1.0
        : Math.max(0, Math.min(1, (p.moveSpeed - 0.5) / (6.5 - 0.5)));
      const smoothSpeedT = speedT * speedT * (3 - 2 * speedT);
      const hoverSpeedFade = p.diving ? 1.0 : isAscending ? 0.72 * ascendFade : 0.42 + 0.52 * smoothSpeedT;
      const baseHalfW = p.diving ? 0.28 : isAscending ? 0.14 : p.boosting ? 0.22 : (0.14 + smoothSpeedT * 0.06);
      const camX = camera.position.x;
      const camY = camera.position.y;
      const camZ = camera.position.z;

      updateSingleWingRibbon(
        ribbonPtsXL,
        ribbonPtsYL,
        ribbonPtsZL,
        ribbonPositionsL,
        ribbonPosAttrL,
        baseHalfW,
        p.yaw,
        camX,
        camY,
        camZ,
      );
      updateSingleWingRibbon(
        ribbonPtsXR,
        ribbonPtsYR,
        ribbonPtsZR,
        ribbonPositionsR,
        ribbonPosAttrR,
        baseHalfW,
        p.yaw,
        camX,
        camY,
        camZ,
      );
      ribbonMat.uniforms["uTime"]!.value = elapsed;
      // 주 궤적과 겹치는 윙팁은 옅게 남겨 기존 꾸미기 색만 비치게 한다.
      const wingIntensity = meteorEnabled ? 0.14 : 1;
      ribbonMat.uniforms["uAlpha"]!.value = wingIntensity * ribbonFade * hoverSpeedFade * (p.diving ? 0.78 : isAscending ? 0.54 : 0.62);
      ribbonMat.uniforms["uBoost"]!.value = boostAmt;
      ribbonMat.uniforms["uNight"]!.value = skyLighting.nightFactor;
      ribbonMat.uniforms["uSnow"]!.value = snowWeatherLevel;
      ribbonMat.uniforms["uTrailMode"]!.value =
        currentAdmiralTrail === "sakura"
          ? 1
          : currentAdmiralTrail === "rainbow"
            ? 2
            : currentAdmiralTrail === "none"
              ? 3
              : 0;
      ribbonMeshL.visible = true;
      ribbonMeshR.visible = true;
    } else {
      ribbonMeshL.visible = false;
      ribbonMeshR.visible = false;
      ribbonPrimed = false;
    }

    // 🌠 지면 별빛 스포트라이트 & 착지 충격파 링 갱신 (단일 Mesh 재사용, 비활성 시 Draw Call +0)
    if (shockwaveTimer > 0) {
      shockwaveTimer = Math.max(0, shockwaveTimer - dt);
      const progress = 1 - shockwaveTimer / SHOCKWAVE_DURATION;
      const easeOut = 1 - Math.pow(1 - progress, 3);
      const radius = 0.4 + easeOut * 7.2;
      const swGy = Math.max(-0.05, meadow.getGroundHeight(shockwaveX, shockwaveZ));
      if (currentAdmiralTrail === "sakura") {
        groundRingColor.set(1.0, 0.66, 0.84);
      } else if (currentAdmiralTrail === "rainbow") {
        groundRingColor.set(0.74, 0.88, 1.0);
      } else {
        groundRingColor.set(1.0, 0.86, 0.36);
      }
      groundRingMesh.position.set(shockwaveX, swGy + 0.09, shockwaveZ);
      groundRingMesh.scale.set(radius, 1, radius);
      groundRingMat.uniforms["uTime"]!.value = elapsed;
      groundRingMat.uniforms["uMode"]!.value = 1.0;
      groundRingMat.uniforms["uProgress"]!.value = progress;
      groundRingMesh.visible = shockwaveTimer > 0;
    } else if (currentLifecycle === "open" && p.flying && (p.flightAlt > 1.0 || p.takeoffPhase === "charge")) {
      if (currentAdmiralTrail === "sakura") {
        groundRingColor.set(1.0, 0.68, 0.86);
      } else if (currentAdmiralTrail === "rainbow") {
        groundRingColor.set(0.76, 0.88, 1.0);
      } else {
        groundRingColor.set(1.0, 0.86, 0.38);
      }
      const spotRadius = p.takeoffPhase === "charge"
        ? 1.15 + p.takeoffProgress * 0.85
        : p.boosting
          ? 2.65
          : 2.15;
      groundRingMesh.position.set(p.x, pGround + 0.07, p.z);
      groundRingMesh.scale.set(spotRadius, 1, spotRadius);
      groundRingMat.uniforms["uTime"]!.value = elapsed;
      groundRingMat.uniforms["uMode"]!.value = 0.0;
      groundRingMat.uniforms["uProgress"]!.value = 0.0;
      groundRingMesh.visible = true;
    } else {
      groundRingMesh.visible = false;
    }

    // 2차 물리 모자/왕관 스프링 (점프·착지·발걸음 수직 변화에 살짝 늦게 반응)
    const pLiftVel = dt > 0.0005 ? (pTotalLift - prevPlayerLiftY) / dt : 0;
    prevPlayerLiftY = pTotalLift;
    const hatTarget = clampSigned(-pLiftVel * 0.018 - p.landSquash * 0.11, 0.16);
    playerHatVel += ((hatTarget - playerHatPos) * 140 - playerHatVel * 14) * dt;
    playerHatPos = clampSigned(playerHatPos + playerHatVel * dt, 0.18);

    // 플레이어 전용 애니메이션 모드 & 표정 결정
    const sittingCampfire = playerCtrl.isSittingAtCampfire();
    const sittingAny = playerCtrl.isSitting();
    const ridingAny = activeRidePoseNow !== null;
    let playerAnim: WorldAnimMode = "idle";
    let playerExpr: WorldExpression = "normal";
    let playerBlush = 0;
    let playerAnimPhase = playerEmotePhase;
    if (p.diving) {
      playerAnim = "dive";
      playerExpr = "happy";
      playerBlush = 0.72;
    } else if (p.takeoffPhase === "charge") {
      playerAnim = "takeoff-charge";
      playerAnimPhase = p.takeoffProgress;
      playerExpr = "happy";
      playerBlush = 0.65;
    } else if (p.takeoffPhase === "ascend") {
      playerAnim = "takeoff-ascend";
      playerAnimPhase = p.takeoffProgress;
      playerExpr = "happy";
      playerBlush = 0.78;
    } else if (p.flying) {
      playerAnim = "fly";
      playerExpr = p.boosting ? "happy" : p.moveSpeed > 2.0 ? "focused" : "happy";
      playerBlush = p.boosting ? 0.58 : 0.30;
    } else if (p.heroLandTimer > 0) {
      playerAnim = "hero-land";
      playerAnimPhase = Math.max(0, Math.min(1, 1 - p.heroLandTimer / 0.56));
      playerExpr = "happy";
      playerBlush = 0.62;
    } else if (playerEmoteTimer > 0 && playerEmoteKind) {
      playerAnim = playerEmoteKind;
      playerExpr = "happy";
      playerBlush = playerEmoteKind === "spin" || playerEmoteKind === "twirl" ? 0.92 : 0.82;
    } else if (nextFishingPhase === "casting") {
      playerAnim = "fish-cast";
      playerAnimPhase = fishing.getCastProgress();
      playerExpr = "focused";
      playerBlush = 0.22;
    } else if (nextFishingPhase === "bite") {
      playerAnim = "fish-bite";
      playerExpr = "surprised";
      playerBlush = 0.58;
    } else if (nextFishingPhase === "waiting") {
      playerAnim = "fish-wait";
      playerExpr = "normal";
      playerBlush = 0.16;
    } else if (ridingAny && activeRidePoseNow) {
      playerAnim = activeRidePoseNow.playerPose ?? "sit";
      playerExpr = "happy";
      playerBlush = 0.35;
    } else if (sittingAny) {
      const allowDoze = activeSeatNow?.allowDoze !== false;
      if (allowDoze && p.campfireSitSec > 8.0) {
        playerAnim = "doze";
        playerExpr = "sleepy";
        playerBlush = 0.25;
      } else {
        playerAnim = "sit";
        playerExpr = "happy";
        playerBlush = 0.35;
      }
    } else if (!p.onGround || p.playerJumpY > 0.06) {
      playerAnim = "jump";
      playerExpr = p.jumpVel > 0.5 ? "happy" : "normal";
      playerBlush = 0.28;
    } else if (p.sprinting && p.walking) {
      playerAnim = "sprint";
      playerExpr = "focused";
    } else if (p.walking) {
      playerAnim = "walk";
      playerExpr = "normal";
    } else if (focusedMotion && isConversing) {
      playerAnim = "talk";
      playerExpr = "happy";
      playerBlush = 0.3;
    } else if (focusedMotion) {
      playerAnim = "idle";
      playerExpr = "focused";
      playerBlush = 0.12;
    } else if (customizerOpen) {
      // 실시간 3D 제독 드레스업 중: 기분 좋은 미소·은은한 볼터치·호흡 유지
      playerAnim = "idle";
      playerExpr = "happy";
      playerBlush = 0.28;
    }

    // 플레이어 부드러운 시선 추적 (드레스업 카메라 응시 → 포커스 상대 → 근접 NPC → 벚꽃/눈/무지개 하늘)
    const skyAdmire = currentWeather === "sakura" || currentWeather === "snow" || rainbowLookTimer > 0;
    let targetPLookYaw = 0;
    let targetPLookPitch = 0;
    const glanceActor = focusedMotion ?? (nearId ? director.motions.get(nearId) ?? null : null);
    if (customizerOpen || p.takeoffPhase === "charge") {
      const rel = angleDelta(Math.atan2(camera.position.x - p.x, camera.position.z - p.z), p.yaw);
      targetPLookYaw = clampSigned(rel / 1.35, 0.85);
      targetPLookPitch = p.takeoffPhase === "charge" ? 0.18 : 0.08;
    } else if (p.flying || p.diving) {
      targetPLookYaw = clampSigned(-p.flightRoll * 1.1, 0.6);
      targetPLookPitch = p.diving ? -0.35 : -0.18;
    } else if (glanceActor) {
      const distG = Math.hypot(glanceActor.x - p.x, glanceActor.z - p.z);
      if (distG < 7.0 && distG > 0.2) {
        const rel = angleDelta(Math.atan2(glanceActor.x - p.x, glanceActor.z - p.z), p.yaw);
        targetPLookYaw = clampSigned(rel / 1.15, 1);
      }
    } else if (skyAdmire && !p.walking) {
      targetPLookPitch = 0.42;
      targetPLookYaw = Math.sin(elapsed * 0.65) * 0.35;
    }
    const lookLerp = Math.min(1, dt * 6.5);
    playerLookYaw += (targetPLookYaw - playerLookYaw) * lookLerp;
    playerLookPitch += (targetPLookPitch - playerLookPitch) * lookLerp;

    const nightFactor = skyLighting.getNightFactor();
    playerRig.setNightGlow(nightFactor);
    const playerWarmStrength = sampleNearestWarmLight(p.x, pGround, p.z, nightFactor, warmLightDirScratch);
    tempTint.set(
      skyLighting.avatarWorldTint.x + playerWarmStrength * 0.12,
      skyLighting.avatarWorldTint.y + playerWarmStrength * 0.06,
      skyLighting.avatarWorldTint.z + playerWarmStrength * 0.01,
    );
    poseScratch.x = p.x;
    poseScratch.groundY = pGround;
    poseScratch.liftY = pTotalLift;
    poseScratch.z = p.z;
    lastPlayerFootY = pGround + pTotalLift;
    hasPlayerFootY = true;
    poseScratch.yaw = p.yaw;
    poseScratch.state = p.walking || p.flying || p.diving ? "running" : "idle";
    poseScratch.activity = p.sprinting || p.boosting ? "run" : null;
    poseScratch.carrying = false;
    poseScratch.needsAttention = false;
    poseScratch.isSelected = selectedActorId === WORLD_ADMIRAL_ACTOR_ID;
    poseScratch.isNearPlayer = false;
    poseScratch.isHovered = playerHovered && currentLifecycle === "open" && currentInteractionMode === "closed";
    poseScratch.elapsed = elapsed;
    poseScratch.fuzz = fuzz;
    poseScratch.sunDir = skyLighting.sunDir;
    poseScratch.worldTint = tempTint;
    poseScratch.viewProj = viewProj;
    poseScratch.worldAnim = playerAnim;
    poseScratch.expression = playerExpr;
    poseScratch.animPhase = playerAnimPhase;
    poseScratch.moveSpeed = p.moveSpeed;
    poseScratch.jumpVel = p.jumpVel;
    poseScratch.landSquash = p.landSquash;
    poseScratch.lookYaw = playerLookYaw;
    poseScratch.lookPitch = playerLookPitch;
    poseScratch.blush = playerBlush;
    poseScratch.hatBounce = playerHatPos;
    poseScratch.flightRoll = p.flightRoll;
    poseScratch.flightPitch = p.flightPitch;
    poseScratch.nightGlow = nightFactor;
    poseScratch.sceneNight = nightFactor;
    poseScratch.warmLightDir = warmLightDirScratch;
    poseScratch.warmLightStrength = playerWarmStrength;
    const playerRainUmbrella =
      !customizerOpen
      && p.flightAlt < 0.6
      && playerAnim !== "fly"
      && playerAnim !== "dive"
      && playerAnim !== "takeoff-ascend"
        ? rainUmbrellaLevel
        : 0;
    poseScratch.rainUmbrella = playerRainUmbrella;
    poseScratch.snowWeather = p.flightAlt < 0.6 ? snowWeatherLevel : 0;
    updateContactTilt(playerContactTilt, meadow.getGroundHeight, p.x, p.z, pGround, dt);
    poseScratch.groundSlopeX = playerContactTilt.slopeX;
    poseScratch.groundSlopeZ = playerContactTilt.slopeZ;

    // 단일 제독 5초 유휴 → 공용 5종 대기 트릭 & 사용자 직접 조작 즉시 우선 처리
    const userControlActive =
      playerCtrl.hasActiveMovementInput()
      || playerEmoteTimer > 0
      || playerEmoteHop > 0.02;
    const suppressAdmiralTricks =
      admiralRuntimeState.suppressIdleTricks
      || sittingAny
      || ridingAny
      || playerCtrl.isOverviewMode()
      || p.flying
      || p.diving
      || nextFishingPhase !== "idle"
      || customizerOpen
      || pondViewOpen
      || cinemaActiveNow
      || currentLifecycle !== "open"
      || focusedMotion !== null;
    if (
      admiralTrickScheduler.step({
        dtSec: dt,
        enabled: admiralRuntimeState.enabled,
        suppressed: suppressAdmiralTricks,
        userControlActive,
        reducedMotion: reduceMotionNow,
      })
    ) {
      emitAdmiralTrickStatus();
    }
    poseScratch.admiralStarState = undefined;
    poseScratch.admiralTrail = undefined;
    if (admiralRuntimeState.enabled) {
      applyPlayerAdmiralRigPresentation(
        playerRig,
        poseScratch,
        admiralRuntimeState.starState,
        admiralTrickScheduler.getActiveTrick(),
        admiralTrickScheduler.getTrickElapsedSec(),
        admiralTrickScheduler.getTrickRemainingSec(),
        currentAdmiralTrail,
        userControlActive,
        admiralRuntimeState.activity,
      );
    }

    playerRig.updatePose(poseScratch);
    poseScratch.admiralStarState = undefined;
    poseScratch.admiralTrail = undefined;

    // 단일 제독 4상태 별빛 오라 링 (조작·이동·이모트 중에도 playerRig 발밑/주변에 중첩 유지)
    // 날아오르면 땅에서 떨어지므로 다시 수평이 된다.
    const auraTilt = Math.max(0, 1 - p.flightAlt);
    admiralAuraFx.update({
      enabled: admiralRuntimeState.enabled,
      visible: currentLifecycle === "open" && playerRig.group.visible && !customizerOpen && !pondViewOpen && !airborne,
      starState: admiralRuntimeState.starState,
      hasError: admiralRuntimeState.hasError,
      x: p.x,
      y: pGround + p.flightAlt,
      z: p.z,
      slopeX: playerContactTilt.slopeX * auraTilt,
      slopeZ: playerContactTilt.slopeZ * auraTilt,
      elapsed,
      nightFactor,
      reducedMotion: reduceMotionNow,
    });

    // 사령관·지휘관·구성원 포즈 갱신 · 원거리 프록시 AO · Direct-DOM 투영 계산
    // 풀 리그(제독 + 사령관/지휘관)는 mongle-actor-rig.ts 공용 contactDisc를 단일 소스로 사용해 이중 겹침을 방지한다.
    const isOpen = currentLifecycle === "open";
    let actorCount = 0;
    let visibleCount = 0;
    let aoBlobCount = 0;
    let farProxyCount = 0;
    let fullRigCount = 0;
    let structSig = isOpen ? "1" : "0";
    let idx = 0;

    const hidePhotobomb = focusFraming === "customizer";
    const photobombSubjectX = customizerFocusMotion ? customizerFocusMotion.x : p.x;
    const photobombSubjectZ = customizerFocusMotion ? customizerFocusMotion.z : p.z;
    meadow.setCustomizerFoliageClearance(
      hidePhotobomb,
      photobombSubjectX,
      photobombSubjectZ,
      camera.position.x,
      camera.position.z,
    );
    const wantSightFadeMode =
      currentLifecycle === "open"
      && currentCameraMode === "follow"
      && !playerCtrl.isOverviewMode()
      && !p.flying
      && !p.diving
      && !cinemaActiveNow
      && !customizerOpen
      && !pondViewOpen;
    let targetSightActive = 0;
    if (wantSightFadeMode) {
      const camDy = camera.position.y - (p.y + 0.72);
      const camHoriz = Math.hypot(camera.position.x - p.x, camera.position.z - p.z);
      const camElevAngle = Math.atan2(camDy, Math.max(0.25, camHoriz));
      if (camElevAngle < 0.24) {
        const lowU = Math.max(0, Math.min(1, (0.24 - camElevAngle) / 0.12));
        targetSightActive = lowU * lowU * (3 - 2 * lowU);
      }
    }
    if (targetSightActive > 0 || sightFadeActiveWeight > 0 || sightFadePartnerWeight > 0) {
      const sightActiveLerp = reduceMotionNow
        ? 1
        : 1 - Math.exp(-dt * (targetSightActive > sightFadeActiveWeight ? 8.5 : 6.0));
      sightFadeActiveWeight += (targetSightActive - sightFadeActiveWeight) * sightActiveLerp;
      if (targetSightActive === 0 && sightFadeActiveWeight < 1e-3) {
        sightFadeActiveWeight = 0;
      }

      // 대화·근접 상호작용 상대가 바뀌면 이전 대상 페이드를 0으로 부드럽게 되돌린 뒤 새 대상으로 전환해 경계 튐을 방지한다.
      let desiredPartnerMotion: typeof focusedMotion = null;
      const candidatePartner = focusedMotion ?? nearMotion ?? null;
      if (targetSightActive > 0 && candidatePartner) {
        const pdx = candidatePartner.x - p.x;
        const pdz = candidatePartner.z - p.z;
        if (pdx * pdx + pdz * pdz <= 144) {
          desiredPartnerMotion = candidatePartner;
        }
      }
      const desiredPartnerId = desiredPartnerMotion ? desiredPartnerMotion.spec.id : null;
      if (desiredPartnerId === sightFadePartnerId) {
        if (desiredPartnerMotion) {
          sightFadePartnerX = desiredPartnerMotion.x;
          sightFadePartnerY = Math.max(-0.05, meadow.getGroundHeight(desiredPartnerMotion.x, desiredPartnerMotion.z)) + 0.72;
          sightFadePartnerZ = desiredPartnerMotion.z;
        }
        const targetPartnerW = desiredPartnerMotion ? 1 : 0;
        const partnerLerp = reduceMotionNow
          ? 1
          : 1 - Math.exp(-dt * (targetPartnerW > sightFadePartnerWeight ? 8.5 : 6.0));
        sightFadePartnerWeight += (targetPartnerW - sightFadePartnerWeight) * partnerLerp;
        if (targetPartnerW === 0 && sightFadePartnerWeight < 1e-3) {
          sightFadePartnerWeight = 0;
        }
      } else if (sightFadePartnerWeight <= 0.02 || reduceMotionNow) {
        sightFadePartnerId = desiredPartnerId;
        if (desiredPartnerMotion) {
          sightFadePartnerX = desiredPartnerMotion.x;
          sightFadePartnerY = Math.max(-0.05, meadow.getGroundHeight(desiredPartnerMotion.x, desiredPartnerMotion.z)) + 0.72;
          sightFadePartnerZ = desiredPartnerMotion.z;
          sightFadePartnerWeight = reduceMotionNow ? 1 : 0;
        } else {
          sightFadePartnerWeight = 0;
        }
      } else {
        const prevMotion = sightFadePartnerId ? director.motions.get(sightFadePartnerId) : undefined;
        if (prevMotion) {
          sightFadePartnerX = prevMotion.x;
          sightFadePartnerY = Math.max(-0.05, meadow.getGroundHeight(prevMotion.x, prevMotion.z)) + 0.72;
          sightFadePartnerZ = prevMotion.z;
        }
        const partnerOutLerp = 1 - Math.exp(-dt * 9.0);
        sightFadePartnerWeight += (0 - sightFadePartnerWeight) * partnerOutLerp;
      }

      sightCamScratch.set(camera.position.x, camera.position.y, camera.position.z, sightFadeActiveWeight);
      sightTargetAScratch.set(p.x, p.y + 0.72, p.z, 1);
      sightTargetBScratch.set(sightFadePartnerX, sightFadePartnerY, sightFadePartnerZ, sightFadePartnerWeight);
      meadow.setFoliageSightFade(sightCamScratch, sightTargetAScratch, sightTargetBScratch);
    }
    const camToPlayerDx = photobombSubjectX - camera.position.x;
    const camToPlayerDz = photobombSubjectZ - camera.position.z;
    const camToPlayerLenSq = camToPlayerDx * camToPlayerDx + camToPlayerDz * camToPlayerDz;

    for (const m of director.motions.values()) {
      idx += 1;
      const entry = actorRigs.get(m.spec.id);
      if (!entry) continue;

      if (hidePhotobomb && m.spec.id !== customizerFocusActorId) {
        const dToPlayer = Math.hypot(m.x - photobombSubjectX, m.z - photobombSubjectZ);
        let inSightCorridor = false;
        if (dToPlayer > 4.2 && camToPlayerLenSq > 0.01) {
          const tSeg = Math.max(
            0,
            Math.min(1.25, ((m.x - camera.position.x) * camToPlayerDx + (m.z - camera.position.z) * camToPlayerDz) / camToPlayerLenSq),
          );
          const projX = camera.position.x + camToPlayerDx * tSeg;
          const projZ = camera.position.z + camToPlayerDz * tSeg;
          inSightCorridor = Math.hypot(m.x - projX, m.z - projZ) < 2.2;
        }
        if (dToPlayer <= 4.2 || inSightCorridor) {
          entry.rig.group.visible = false;
          entry.lodStage = "hidden";
          entry.bodyVisible = false;
          entry.farProxyIndex = -1;
          entry.bodyScreenX = Number.NaN;
          entry.bodyScreenY = Number.NaN;
          entry.bodyInViewport = false;
          if (isOpen) {
            let slot = actorPosPool[actorCount];
            if (!slot) {
              slot = {
                actorId: "",
                x: 0,
                y: 0,
                hitX: 0,
                hitY: 0,
                hitRadius: 26,
                distance: 999,
                playerDist: 999,
                visible: false,
                isDistant: false,
                opacity: 0,
                scale: 1,
                speechOffsetY: 0,
              };
              actorPosPool.push(slot);
            }
            slot.actorId = m.spec.id;
            slot.visible = false;
            slot.distance = 999;
            slot.playerDist = 999;
            slot.isDistant = false;
            slot.opacity = 0;
            slot.scale = 1;
            slot.speechOffsetY = 0;
            actorCount += 1;
          }
          continue;
        }
      }
      const isSelected = selectedActorId === m.spec.id;
      const isNearPlayer = nearId === m.spec.id;
      const isHoveredNow = hoveredActorId === m.spec.id && currentLifecycle === "open" && currentInteractionMode === "closed";
      const isLodPriority = isSelected || isNearPlayer || isHoveredNow || m.spec.needsAttention || m.speechTimer > 0;
      const isFlightLod = p.flying || p.flightAlt > 5.0;
      const gy = Math.max(-0.05, meadow.getGroundHeight(m.x, m.z));
      const meteor = m.spec.role === "commodore" && !!m.dutyPhase && m.flightAlt > 0;
      const onDeck = m.spec.role === "commander" && m.dutyPhase === "stationed" && m.flightAlt > 0
        && m.worldAnim !== "fly" && m.worldAnim !== "dive";
      const actorCamDist = Math.hypot(
        m.x - camera.position.x, m.z - camera.position.z, meteor ? gy + m.flightAlt - camera.position.y : 0,
      );
      entry.camDist = actorCamDist;
      const actorFarProxyDist = isFlightLod ? 96 : 122;
      const useFarProxy = (!isLodPriority || meteor) && actorCamDist > actorFarProxyDist;

      const roleScale = m.spec.role === "commodore" ? 0.96 : m.spec.role === "commander" ? 0.82 : 0.70;
      const lift = computeActorLiftInto(
        m.moving && m.flightAlt < 0.6,
        m.hopBoost,
        elapsed,
        idx,
        director.celebratingTimer > 0 && !m.mounted,
        actorLiftScratch,
      );
      const totalLift = m.flightAlt + m.seatYOffset + lift.totalLift;
      const distPlayer = Math.hypot(p.x - m.x, p.z - m.z);
      const conversingFocus = isSelected && isConversing;

      if (useFarProxy) {
        // 원거리 캐릭터: 무거운 레이마칭 리그 대신 1-drawcall 경량 컬러 프록시로 몸체를 항상 표시(이름표와 100% 동반 가시)
        entry.rig.group.visible = false;
        entry.poseInitialized = false;
        // 비행 중에는 별빛 자체가 원거리 몸체다. 구체가 별 한가운데를 가리지 않게 한다.
        if (!meteor && farProxyCount < MAX_FAR_ACTOR_PROXIES) {
          const bob = Math.sin(elapsed * 2.4 + idx * 1.1) * 0.04;
          aoPos.set(m.x, gy + totalLift + 0.56 * roleScale + bob, m.z);
          aoScale.set(1.06 * roleScale, 0.94 * roleScale, 1.06 * roleScale);
          aoMat4.compose(aoPos, aoQuat, aoScale);
          farActorProxyInst.setMatrixAt(farProxyCount, aoMat4);
          const rgb = PLUSH_VIVID_TONES[m.spec.tone] ?? PLUSH_VIVID_TONES.amber;
          const nightScale = 1 - nightFactor * 0.28;
          farProxyColorScratch.setRGB(
            Math.min(1, rgb[0] * nightScale),
            Math.min(1, rgb[1] * nightScale),
            Math.min(1, rgb[2] * (nightScale + nightFactor * 0.08)),
          );
          farActorProxyInst.setColorAt(farProxyCount, farProxyColorScratch);
          entry.lodStage = "far-proxy";
          entry.bodyVisible = true;
          entry.farProxyIndex = farProxyCount;
          farProxyCount += 1;
          if (aoBlobCount < MAX_ACTOR_AO_BLOBS && totalLift < 2.2) {
            const aAoScale = roleScale * 1.12 * Math.max(0.46, Math.min(1.04, 1 - totalLift * 0.28));
            const aAoAlpha = Math.max(0.05, Math.min(0.36, 0.30 * (1 - totalLift * 0.40) * (1 - nightFactor * 0.22)));
            aoPos.set(m.x, gy + 0.032, m.z);
            aoScale.set(aAoScale, 1, aAoScale);
            aoMat4.compose(aoPos, aoQuat, aoScale);
            aoBlobInstanced.setMatrixAt(aoBlobCount, aoMat4);
            aoOpacityArray[aoBlobCount] = aAoAlpha;
            aoBlobCount += 1;
          }
        } else {
          entry.lodStage = "hidden";
          entry.bodyVisible = false;
          entry.farProxyIndex = -1;
        }
      } else {
        entry.rig.group.visible = true;
        fullRigCount += 1;

        // 더 월드 장면 측 캐릭터 LOD (공유 mongle-actor-rig.ts 기본값 미변경):
        // 근거리(지상 54m/비행 42m) 60Hz 풀 포즈+그림자, 중거리 그림자 컷+20Hz 포즈 스로틀, 원거리 경량 프록시
        const actorMidLodDist = isFlightLod ? 42 : 54;
        const isMidLod = !isLodPriority && actorCamDist > actorMidLodDist;
        entry.lodStage = isMidLod ? "mid" : "full";
        entry.bodyVisible = true;
        entry.farProxyIndex = -1;
        const wantShadow = !isMidLod && !isFlightLod;
        if (entry.shadowEnabled !== wantShadow) {
          entry.shadowEnabled = wantShadow;
          setActorRigCastShadow(entry.rig.group, wantShadow);
        }

        let sp = actorPoseSprings.get(m.spec.id);
        if (!sp) {
          sp = { lookYaw: 0, lookPitch: 0, prevLift: totalLift, hatPos: 0, hatVel: 0 };
          actorPoseSprings.set(m.spec.id, sp);
        }

        // NPC 2차 모자/왕관 바운스 스프링
        const liftVel = dt > 0.0005 ? (totalLift - sp.prevLift) / dt : 0;
        sp.prevLift = totalLift;
        const npcHatTarget = clampSigned(-liftVel * 0.016, 0.15);
        sp.hatVel += ((npcHatTarget - sp.hatPos) * 135 - sp.hatVel * 14) * dt;
        sp.hatPos = clampSigned(sp.hatPos + sp.hatVel * dt, 0.18);

        // NPC 부드러운 시선 추적 (대화 중 포커스 제독 → 상공 비행 제독 올려다보기 → 수다 상대 → 7m 이내 지나가는 제독 → 벚꽃/눈/무지개 하늘)
        let targetLookYaw = 0;
        let targetLookPitch = 0;
        if (conversingFocus || m.worldAnim !== "sleep") {
          if (conversingFocus && distPlayer > 0.25) {
            const rel = angleDelta(Math.atan2(p.x - m.x, p.z - m.z), m.yaw);
            targetLookYaw = clampSigned(rel / 1.15, 1);
            targetLookPitch = clampSigned((p.playerJumpY) * 0.35, 0.55);
          } else if (p.flying && p.flightAlt > 2.0 && distPlayer < 22.0) {
            // 상공을 나는 별빛 제독 아래 22m 이내 사령관들이 고개를 들어 하늘을 올려다봄
            if (distPlayer > 0.35) {
              const rel = angleDelta(Math.atan2(p.x - m.x, p.z - m.z), m.yaw);
              targetLookYaw = clampSigned(rel / 1.15, 1);
            }
            targetLookPitch = 0.62;
          } else if (m.gazeTargetX !== null && m.gazeTargetZ !== null) {
            const rel = angleDelta(Math.atan2(m.gazeTargetX - m.x, m.gazeTargetZ - m.z), m.yaw);
            targetLookYaw = clampSigned(rel / 1.15, 1);
          } else if (distPlayer < 7.0 && distPlayer > 0.25) {
            const rel = angleDelta(Math.atan2(p.x - m.x, p.z - m.z), m.yaw);
            targetLookYaw = clampSigned(rel / 1.15, 1);
            targetLookPitch = clampSigned((p.playerJumpY) * 0.35, 0.55);
          } else if (skyAdmire && !m.moving) {
            targetLookPitch = 0.44;
            targetLookYaw = Math.sin(elapsed * 0.55 + idx) * 0.32;
          }
        }
        sp.lookYaw += (targetLookYaw - sp.lookYaw) * lookLerp;
        sp.lookPitch += (targetLookPitch - sp.lookPitch) * lookLerp;

        const actorWarmStrength = sampleNearestWarmLight(m.x, gy, m.z, nightFactor, warmLightDirScratch);
        const chartGlow = NAVAL_BASE_ENABLED && onWatch && m.dutyPhase === "stationed"
          && Math.hypot(m.x - NAVAL_BASE_LAYOUT.operations.x, m.z - NAVAL_BASE_LAYOUT.operations.z) < 3
          ? nightFactor : 0;
        tempTint.set(
          skyLighting.avatarWorldTint.x + actorWarmStrength * 0.12,
          skyLighting.avatarWorldTint.y + actorWarmStrength * 0.06 + chartGlow * 0.15,
          skyLighting.avatarWorldTint.z + actorWarmStrength * 0.01 + chartGlow * 0.2,
        );

        const finalPose = applyActorConversingOverrideInto(
          m.worldAnim,
          m.expression,
          m.blush,
          conversingFocus,
          actorFinalPoseScratch,
        );
        const effAnim: WorldAnimMode = finalPose.worldAnim;
        const effExpr: WorldExpression = finalPose.expression;
        const effBlush = finalPose.blush;
        const actorRainUmbrella =
          m.flightAlt < 0.6
          && effAnim !== "fly"
          && effAnim !== "dive"
          && effAnim !== "takeoff-ascend"
            ? rainUmbrellaLevel
            : 0;
        const actorSnowWeather =
          m.flightAlt < 0.6
          && effAnim !== "fly"
          && effAnim !== "dive"
          && effAnim !== "takeoff-ascend"
            ? snowWeatherLevel
            : 0;

        const runFullPoseThisFrame =
          !isMidLod || !entry.poseInitialized || (shadowFrameCounter + idx) % 3 === 0;
        if (runFullPoseThisFrame) {
          poseScratch.x = m.x;
          poseScratch.groundY = onDeck ? gy + m.flightAlt : gy;
          poseScratch.liftY = onDeck ? totalLift - m.flightAlt : totalLift;
          poseScratch.z = m.z;
          poseScratch.yaw = m === customizerFocusMotion
            ? playerCtrl.getCustomizerPoseYaw()
            : m.yaw + (director.celebratingTimer > 0 && !m.mounted ? elapsed * 4.5 : 0);
          poseScratch.state = m.spec.state;
          poseScratch.activity = m.spec.activity;
          poseScratch.carrying = m.carrying;
          poseScratch.needsAttention = m.spec.needsAttention;
          poseScratch.isSelected = isSelected;
          poseScratch.isNearPlayer = isNearPlayer;
          poseScratch.isHovered = isHoveredNow;
          poseScratch.elapsed = elapsed;
          poseScratch.fuzz = fuzz;
          poseScratch.sunDir = skyLighting.sunDir;
          poseScratch.worldTint = tempTint;
          poseScratch.viewProj = viewProj;
          poseScratch.worldAnim = effAnim;
          poseScratch.expression = effExpr;
          poseScratch.animPhase = m.animPhase;
          poseScratch.moveSpeed = m.moveSpeed;
          poseScratch.jumpVel = lift.jumpVel;
          poseScratch.landSquash = 0;
          poseScratch.lookYaw = sp.lookYaw;
          poseScratch.lookPitch = sp.lookPitch;
          poseScratch.blush = effBlush;
          poseScratch.hatBounce = sp.hatPos;
          poseScratch.flightRoll = m.flightRoll;
          poseScratch.flightPitch = m.flightPitch;
          poseScratch.nightGlow = nightFactor;
          poseScratch.sceneNight = nightFactor;
          poseScratch.warmLightDir = warmLightDirScratch;
          poseScratch.warmLightStrength = actorWarmStrength;
          poseScratch.rainUmbrella = actorRainUmbrella;
          poseScratch.snowWeather = actorSnowWeather;
          // 중거리는 세 프레임에 한 번만 자세를 잡으므로 그만큼 한꺼번에 따라간다.
          updateContactTilt(entry.contactTilt, meadow.getGroundHeight, m.x, m.z, gy, isMidLod ? dt * 3 : dt);
          poseScratch.groundSlopeX = m.mounted ? 0 : entry.contactTilt.slopeX;
          poseScratch.groundSlopeZ = m.mounted ? 0 : entry.contactTilt.slopeZ;
          const trail = entry.rig.basicTrail;
          if (trail !== "none" && !reduceMotionNow && !isMidLod && m.moveSpeed > .1 && elapsed >= (entry.nextTrailAt ?? 0)) {
            entry.nextTrailAt = elapsed + .12;
            const color = resolveTrailColor(trail, Math.floor(elapsed * 8))!;
            director.spawnTrailSparkle(m.x - Math.sin(m.yaw) * .32, gy + totalLift + .18,
              m.z - Math.cos(m.yaw) * .32, color, .86, trail !== "sakura");
          }
          entry.rig.updatePose(poseScratch);
          entry.poseInitialized = true;
        }
        // 주의: mongle-actor-rig.ts는 group 원점(0,0,0)을 유지하고 내부 volumeMesh/charCenter에 월드 좌표를 직접 쓴다.
        // 중거리 LOD 스킵 프레임에서 group.position을 건드리면 이중 좌표 오프셋이 영구 누적되므로 group은 원점으로 유지한다.
      }

      if (isOpen) {
        // RPG 대화(`dialogue`)·우측 수첩 채팅(`chat`) 중에는 포커스 대상의 3D 머리 위 말풍선 투영을 숨겨 이름표/얼굴 가림을 방지
        const effectiveSpeech = conversingFocus ? "" : m.speech;
        const delegatedAskCount =
          admiralRuntimeState.enabled && m.spec.role === "commodore" && m.spec.commodoreId
            ? (admiralRuntimeState.openAsksByCommodoreId[m.spec.commodoreId] ?? 0)
            : 0;
        structSig += `|${m.spec.id}:${m.spec.name}:${m.spec.tone}:${m.spec.quaker ?? ""}:${m.spec.state}:${m.spec.workStep ?? ""}:${m.spec.workTicker?.step ?? ""}:${m.spec.workTicker?.label ?? ""}:${isNearPlayer ? 1 : 0}:${isSelected ? 1 : 0}:${m.spec.needsAttention ? 1 : 0}:${delegatedAskCount}:${effectiveSpeech}`;

        let slot = actorPosPool[actorCount];
        if (!slot) {
          slot = {
            actorId: "",
            x: 0,
            y: 0,
            hitX: 0,
            hitY: 0,
            hitRadius: 26,
            distance: 999,
            playerDist: 999,
            visible: false,
            isDistant: false,
            opacity: 1,
            scale: 1,
            speechOffsetY: 0,
          };
          actorPosPool.push(slot);
        }
        slot.actorId = m.spec.id;

        tempPos.set(m.x, gy + totalLift + Math.max(1.62, entry.rig.propLabelHeight) * roleScale, m.z);
        const topOk = projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop);
        tempPos.set(m.x, gy + totalLift + 0.62 * roleScale, m.z);
        const bodyProjOk = projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projBody);
        if (bodyProjOk) {
          entry.bodyScreenX = projBody.x;
          entry.bodyScreenY = projBody.y;
          entry.bodyInViewport = isInsideViewport(projBody.x, projBody.y, cssWidth, cssHeight);
        } else {
          entry.bodyScreenX = Number.NaN;
          entry.bodyScreenY = Number.NaN;
          entry.bodyInViewport = false;
        }
        const bodyOk = topOk && bodyProjOk;

        const hasWorkTicker = m.spec.state === "running" && Boolean(m.spec.workTicker);
        const maxLabelDist = hasWorkTicker ? MAX_TICKER_ACTOR_LABEL_DIST : MAX_ACTOR_LABEL_DIST;

        if (
          topOk
          && bodyOk
          && !meteor
          && !director.isActorLabelHidden(m.spec.id)
          && projTop.w < maxLabelDist
          && projTop.y >= TOP_ACTOR_LABEL_SAFE_Y
          && isInsideViewport(projTop.x, projTop.y, cssWidth, cssHeight)
        ) {
          const hasSpeech = effectiveSpeech.length > 0;
          const isPriority = isSelected || isNearPlayer || m.spec.needsAttention || hasSpeech || hasWorkTicker;
          slot.x = projTop.x;
          slot.y = projTop.y;
          slot.hitX = projBody.x;
          slot.hitY = projBody.y;
          slot.hitRadius = Math.max(26, 360 / projBody.w);
          slot.distance = projTop.w;
          slot.playerDist = distPlayer;
          slot.visible = true;
          slot.isDistant = distPlayer > 18 && !isPriority;

          // 거리·포커스 기반 2D 라벨 LOD (`opacity` / `scale`) + 말풍선-힌트 간격 오프셋
          if (isPriority || distPlayer <= 16) {
            slot.opacity = 1;
            slot.scale = 1;
          } else {
            const distT = Math.max(0, Math.min(1, (distPlayer - 16) / 20));
            slot.opacity = Number((1 - distT * 0.45).toFixed(2));
            slot.scale = Number((1 - distT * 0.12).toFixed(2));
          }
          slot.speechOffsetY = hasSpeech && isNearPlayer ? -26 : 0;

          if (visibleCount < visibleActorIdx.length) {
            visibleActorIdx[visibleCount] = actorCount;
            actorHasSpeechFlags[actorCount] = hasSpeech ? 1 : 0;
            actorPriorityFlags[actorCount] = isPriority ? 1 : 0;
            visibleCount += 1;
          }
        } else {
          slot.visible = false;
          slot.distance = 999;
          slot.isDistant = false;
          slot.opacity = 0;
          slot.scale = 1;
          slot.speechOffsetY = 0;
        }
        actorCount += 1;
      }
    }
    framePositions.actorCount = actorCount;
    lastActorLodFullCount = fullRigCount;
    lastActorLodProxyCount = farProxyCount;

    // 원거리 캐릭터 경량 컬러 프록시 업로드 (단일 InstancedMesh 1 draw call)
    farActorProxyInst.count = farProxyCount;
    farActorProxyInst.visible = farProxyCount > 0;
    if (farProxyCount > 0) {
      farActorProxyMat.emissive.setRGB(
        0.10 + nightFactor * 0.22,
        0.10 + nightFactor * 0.20,
        0.12 + nightFactor * 0.24,
      );
      farActorProxyInst.instanceMatrix.needsUpdate = true;
      if (farActorProxyInst.instanceColor) farActorProxyInst.instanceColor.needsUpdate = true;
    }

    // 배치 Soft AO 접촉 그림자 업로드 (단일 InstancedMesh 1 draw call)
    aoBlobInstanced.count = aoBlobCount;
    aoBlobInstanced.visible = aoBlobCount > 0;
    if (aoBlobCount > 0) {
      aoBlobInstanced.instanceMatrix.needsUpdate = true;
      aoOpacityAttr.needsUpdate = true;
    }

    // 0-GC 2D 레이블 충돌 회피(Greedy De-overlap): 우선순위(선택·근접·말풍선·근거리) 순 정렬 후 수직 분리
    // 아침 점호 중에는 WorldLabelsOverlay의 점호 전용 다중 레인 배치가 담당하므로 일반 수직 밀기·숨김 중복을 건너뛴다.
    if (!standupActive && visibleCount > 1) {
      for (let i = 1; i < visibleCount; i += 1) {
        const keyIdx = visibleActorIdx[i]!;
        const keyPrio = actorPriorityFlags[keyIdx]!;
        const keyDist = actorPosPool[keyIdx]!.distance;
        let j = i - 1;
        while (j >= 0) {
          const prevIdx = visibleActorIdx[j]!;
          const prevPrio = actorPriorityFlags[prevIdx]!;
          const prevDist = actorPosPool[prevIdx]!.distance;
          if (keyPrio > prevPrio || (keyPrio === prevPrio && keyDist < prevDist)) {
            visibleActorIdx[j + 1] = prevIdx;
            j -= 1;
          } else {
            break;
          }
        }
        visibleActorIdx[j + 1] = keyIdx;
      }

      const LABEL_SEP_X = 110;
      for (let i = 1; i < visibleCount; i += 1) {
        const curIdx = visibleActorIdx[i]!;
        const cur = actorPosPool[curIdx]!;
        const curH = actorHasSpeechFlags[curIdx] ? 54 : 30;
        for (let pass = 0; pass < 3; pass += 1) {
          let moved = false;
          for (let j = 0; j < i; j += 1) {
            const prevIdx = visibleActorIdx[j]!;
            const prev = actorPosPool[prevIdx]!;
            if (!prev.visible) continue;
            const minSepY = Math.max(curH, actorHasSpeechFlags[prevIdx] ? 54 : 30);
            if (Math.abs(cur.x - prev.x) < LABEL_SEP_X && Math.abs(cur.y - prev.y) < minSepY) {
              cur.y = prev.y - minSepY;
              moved = true;
            }
          }
          if (!moved) break;
        }
        // 충돌 회피로 상단 HUD 영역(`y < 44`) 위로 밀려난 라벨은 잘림 방지를 위해 숨김 처리
        if (cur.y < TOP_ACTOR_LABEL_SAFE_Y) {
          cur.visible = false;
          cur.opacity = 0;
        }
      }
    }

    // 구조적 변화가 발생한 프레임에만 React 라벨 메타 목록 갱신 (유휴·이동 시 0Hz)
    if (structSig !== lastStructSig) {
      lastStructSig = structSig;
      const nextMetas: WorldActorLabelMeta[] = [];
      if (isOpen) {
        for (const m of director.motions.values()) {
          if (!actorRigs.has(m.spec.id)) continue;
          const hideSpeech = isConversing && selectedActorId === m.spec.id;
          const delegatedAskCount =
            admiralRuntimeState.enabled && m.spec.role === "commodore" && m.spec.commodoreId
              ? (admiralRuntimeState.openAsksByCommodoreId[m.spec.commodoreId] ?? 0)
              : 0;
          nextMetas.push({
            actorId: m.spec.id,
            commodoreId: m.spec.commodoreId,
            name: m.spec.name,
            role: m.spec.role,
            tone: m.spec.tone,
            quaker: m.spec.quaker,
            speech: hideSpeech ? "" : m.speech,
            workStep: m.spec.workStep ?? null,
            workTicker: m.spec.workTicker ?? null,
            state: m.spec.state,
            isNearPlayer: nearId === m.spec.id,
            isSelected: selectedActorId === m.spec.id,
            needsAttention: m.spec.needsAttention,
            delegatedAskCount,
          });
        }
      }
      latestLabelMetas = nextMetas;
      config.onLabelsStructureChanged(nextMetas);
    }

    // 플레이어 클릭 피킹용 바디 중심 투영 및 머리 위 라벨 투영
    const inOverview = playerCtrl.isOverviewMode();
    if (isOpen && playerRig.group.visible && !customizerOpen && !pondViewOpen && !cinemaMode) {
      tempPos.set(p.x, p.y + pHop + 0.72, p.z);
      if (
        projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projPlayerBody)
        && projPlayerBody.w < MAX_PLAYER_LABEL_DIST
        && isInsideViewport(projPlayerBody.x, projPlayerBody.y, cssWidth, cssHeight)
      ) {
        playerHitX = projPlayerBody.x;
        playerHitY = projPlayerBody.y;
        playerHitRadius = Math.max(28, Math.min(72, 380 / projPlayerBody.w));
        playerHitVisible = true;
      } else {
        playerHitVisible = false;
      }
    } else {
      playerHitVisible = false;
    }

    if (isOpen && playerRig.group.visible && !inOverview && !customizerOpen && !pondViewOpen && !cinemaMode && currentCameraMode === "follow" && currentInteractionMode === "closed") {
      tempPos.set(p.x, p.y + pHop + 1.54, p.z);
      if (
        projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop)
        && projTop.w < MAX_PLAYER_LABEL_DIST
        && projTop.y >= TOP_ACTOR_LABEL_SAFE_Y
        && isInsideViewport(projTop.x, projTop.y, cssWidth, cssHeight)
      ) {
        framePositions.player.x = projTop.x;
        framePositions.player.y = projTop.y;
        framePositions.player.visible = true;
      } else {
        framePositions.player.visible = false;
      }
    } else {
      framePositions.player.visible = false;
    }

    // 근접 사령관 마을 푯말 투영 (일반: 가까운 최대 6개 / 하늘 조망: 전 마을 최대 16개)
    const vLen = isOpen ? currentVillages.length : 0;
    framePositions.villageCount = vLen;
    if (vLen > 0) {
      const signLimit = inOverview ? MAX_OVERVIEW_VILLAGE_SIGNS : MAX_VISIBLE_VILLAGE_SIGNS;
      const signMaxDist = inOverview ? MAX_OVERVIEW_SIGN_DIST : MAX_VILLAGE_SIGN_DIST;
      topVillageIdx.fill(-1);
      topVillagePrio.fill(99);
      topVillageDist.fill(signMaxDist);

      for (let i = 0; i < vLen; i += 1) {
        const v = currentVillages[i]!;
        let slot = villagePosPool[i];
        if (!slot) {
          slot = { villageId: "", commodoreId: "", x: 0, y: 0, distance: 999, visible: false };
          villagePosPool.push(slot);
        }
        slot.villageId = v.id;
        slot.commodoreId = v.commodoreId;
        slot.visible = false;

        // 하늘 비행(`overviewMode`)에서는 마을 상공 7.2m에 항공 핀, 지상에서는 마을 입구 게이트 상단에 푯말 배치
        const signX = inOverview ? v.x : v.x + Math.cos(v.gateAngle) * (v.radius * 0.84);
        const signZ = inOverview ? v.z : v.z + Math.sin(v.gateAngle) * (v.radius * 0.84);
        const signY = meadow.getGroundHeight(signX, signZ) + (inOverview ? 7.2 : 3.45);
        tempPos.set(signX, signY, signZ);

        if (
          projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop)
          && projTop.w < signMaxDist
          && projTop.y >= TOP_SIGN_SAFE_Y
          && isInsideViewport(projTop.x, projTop.y, cssWidth, cssHeight)
        ) {
          slot.x = projTop.x;
          slot.y = projTop.y;
          slot.distance = projTop.w;
          const d = projTop.w;
          const prio = inOverview ? cachedVillageSkyPinPrio[i]! : 0;
          const lastSlot = signLimit - 1;
          const betterThanLast =
            prio < topVillagePrio[lastSlot]!
            || (prio === topVillagePrio[lastSlot]! && d < topVillageDist[lastSlot]!);
          if (betterThanLast) {
            let pos = lastSlot;
            while (
              pos > 0
              && (
                prio < topVillagePrio[pos - 1]!
                || (prio === topVillagePrio[pos - 1]! && d < topVillageDist[pos - 1]!)
              )
            ) {
              topVillagePrio[pos] = topVillagePrio[pos - 1]!;
              topVillageDist[pos] = topVillageDist[pos - 1]!;
              topVillageIdx[pos] = topVillageIdx[pos - 1]!;
              pos -= 1;
            }
            topVillagePrio[pos] = prio;
            topVillageDist[pos] = d;
            topVillageIdx[pos] = i;
          }
        } else {
          slot.distance = 999;
        }
      }

      for (let k = 0; k < signLimit; k += 1) {
        const vi = topVillageIdx[k]!;
        if (vi >= 0) villagePosPool[vi]!.visible = true;
      }
    }

    // 호버 중인 Theater 구역 미니 툴팁 투영
    if (isOpen && currentHoveredDistrict && currentInteractionMode === "closed") {
      const d = currentHoveredDistrict;
      const dgy = meadow.getGroundHeight(d.x, d.z);
      tempPos.set(d.x, dgy + 2.4 + d.tier * 0.32, d.z);
      if (
        projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop)
        && projTop.w < (inOverview ? 360 : 120)
        && projTop.y >= TOP_SIGN_SAFE_Y
        && isInsideViewport(projTop.x, projTop.y, cssWidth, cssHeight)
      ) {
        framePositions.hoveredDistrict.x = projTop.x;
        framePositions.hoveredDistrict.y = projTop.y;
        framePositions.hoveredDistrict.visible = true;
      } else {
        framePositions.hoveredDistrict.visible = false;
      }
    } else {
      framePositions.hoveredDistrict.visible = false;
    }

    // 호버·근접 중인 마을 3D 전과 기념비 은은한 명판 투영
    if (isOpen && currentHoveredTrophyVillage && currentInteractionMode === "closed") {
      const tv = currentHoveredTrophyVillage;
      const mounted = meadow.getVillageTrophyStatuePos(tv.id);
      let trophyX: number;
      let trophyY: number;
      let trophyZ: number;
      if (mounted) {
        trophyX = mounted.x;
        trophyY = mounted.y;
        trophyZ = mounted.z;
      } else {
        const p2 = computeVillageTrophyStatuePos(tv);
        trophyX = p2.x;
        trophyY = meadow.getGroundHeight(p2.x, p2.z);
        trophyZ = p2.z;
      }
      tempPos.set(trophyX, trophyY + 2.85, trophyZ);
      if (
        projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop)
        && projTop.w < (inOverview ? 260 : 96)
        && projTop.y >= TOP_SIGN_SAFE_Y
        && isInsideViewport(projTop.x, projTop.y, cssWidth, cssHeight)
      ) {
        framePositions.hoveredTrophyStatue.x = projTop.x;
        framePositions.hoveredTrophyStatue.y = projTop.y;
        framePositions.hoveredTrophyStatue.visible = true;
      } else {
        framePositions.hoveredTrophyStatue.visible = false;
      }
    } else {
      framePositions.hoveredTrophyStatue.visible = false;
    }

    // 비행 중 가장 가까운 다음 하늘 순찰 링 오프스크린 방향 가이드 (0-GC Direct-DOM, 화면 정면 안이면 자동 숨김)
    const rg = framePositions.ringGuide;
    if (
      isOpen
      && inOverview
      && p.flying
      && p.takeoffPhase === "none"
      && livingWorkflowFx.getNearestReadySkyRing(p.x, p.y, p.z, nearestRingOut)
    ) {
      tempPos.set(nearestRingOut.x, nearestRingOut.y, nearestRingOut.z);
      const projOk = projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop);
      const onScreen = projOk
        && projTop.x >= cssWidth * 0.06
        && projTop.x <= cssWidth * 0.94
        && projTop.y >= cssHeight * 0.12
        && projTop.y <= cssHeight * 0.88;
      if (onScreen) {
        rg.visible = false;
      } else {
        ringCamScratch.set(nearestRingOut.x, nearestRingOut.y, nearestRingOut.z).applyMatrix4(camera.matrixWorldInverse);
        let dirX = ringCamScratch.x * camera.projectionMatrix.elements[0]!;
        let dirY = -ringCamScratch.y * camera.projectionMatrix.elements[5]!;
        const dirLen = Math.hypot(dirX, dirY);
        if (dirLen < 1e-4) {
          dirX = 0;
          dirY = 1;
        } else {
          dirX /= dirLen;
          dirY /= dirLen;
        }
        const scaleX = Math.abs(dirX) > 1e-4 ? 44 / Math.abs(dirX) : Infinity;
        const scaleY = Math.abs(dirY) > 1e-4 ? 38 / Math.abs(dirY) : Infinity;
        const s = Math.min(scaleX, scaleY);
        const xPct = Math.max(6, Math.min(94, 50 + dirX * s));
        const yPct = Math.max(12, Math.min(88, 50 + dirY * s));
        rg.visible = true;
        rg.xPct = xPct;
        rg.yPct = yPct;
        rg.xPx = (xPct / 100) * cssWidth;
        rg.yPx = (yPct / 100) * cssHeight;
        rg.angleRad = Math.atan2(dirY, dirX);
        rg.distM = nearestRingOut.distM;
        rg.deltaY = nearestRingOut.deltaY ?? (nearestRingOut.y - p.y);
      }
    } else {
      rg.visible = false;
      rg.deltaY = 0;
    }

    // 지능형 그림자 맵 시간 기반 스로틀링:
    // 초기 로드·스냅샷·날씨/품질 전환 또는 워프 등 큰 포커스 점프 시 즉시 갱신,
    // 포커스 변경·이동·비행·하강 중 10Hz(0.10s), 정지·포커스 불변 단순 카메라 궤도 회전 시 4Hz(0.25s)로
    // 고주사율(120Hz) 환경의 그림자 패스 스톰을 방지한다 (캐릭터 발밑 AO 접촉 그림자는 매 프레임 유지).
    shadowFrameCounter += 1;
    const shadowElapsed = elapsed - lastShadowUpdateElapsed;
    const shadowInterval =
      shadowFocusChanged || p.walking || p.flying || p.diving
        ? 0.10
        : 0.25;
    const forceShadow = shadowBurstFrames > 0 || shadowFocusJump;
    if (shadowBurstFrames > 0) shadowBurstFrames -= 1;
    if (forceShadow || shadowElapsed >= shadowInterval || shadowElapsed < 0) {
      renderer.shadowMap.needsUpdate = true;
      lastShadowUpdateElapsed = elapsed;
      prevShadowFocusX = shadowFocusTargetX;
      prevShadowFocusZ = shadowFocusTargetZ;
    }

    renderer.info.reset();
    if (activeComposer) {
      activeComposer.render();
    } else {
      // 주간/평상시 직접 렌더: HalfFloat MSAA 리졸브 + OutputPass 풀스크린 패스 완전 생략
      renderer.render(scene, camera);
    }
    renderedFrames += 1;
    if (!firstFrameNotified) {
      firstFrameNotified = true;
      config.onBootStateChange?.("ready");
      config.onBootProgress?.({ stage: "ready", progress: 1 });
    }
    lastRenderStats.calls = renderer.info.render.calls;
    lastRenderStats.triangles = renderer.info.render.triangles;
    lastRenderStats.geometries = renderer.info.memory.geometries;
    lastRenderStats.textures = renderer.info.memory.textures;
    lastRenderStats.programs = renderer.info.programs?.length ?? 0;
    lastRenderStats.bloomEnabled = activeComposer !== null;

    const auraPerf = villageAura.getPerfStats();
    worldPerfStatsScratch.graphicsQuality = currentGraphicsQuality;
    worldPerfStatsScratch.drawCalls = lastRenderStats.calls;
    worldPerfStatsScratch.triangles = lastRenderStats.triangles;
    worldPerfStatsScratch.geometries = lastRenderStats.geometries;
    worldPerfStatsScratch.textures = lastRenderStats.textures;
    worldPerfStatsScratch.bloomEnabled = activeComposer !== null;
    worldPerfStatsScratch.activeSmokeCount = meadow.getActiveSmokeCount() + auraPerf.activeSmokeCount;
    worldPerfStatsScratch.activeAuraVillages = auraPerf.activeAuraVillages;
    worldPerfStatsScratch.activeLanternCount = auraPerf.activeLanternCount;
    worldPerfStatsScratch.activeWindowCount = auraPerf.activeWindowCount;
    worldPerfStatsScratch.overviewMode = inOverview;
    publishWorldPerfStats(worldPerfStatsScratch);

    config.onFramePositions(framePositions);
    if (shouldRunLoop() && rafId === 0) {
      rafId = requestAnimationFrame(tick);
    }
  };

  // 장면 전체를 한 번에 맡기면 셰이더 소스를 만드는 동안 화면이 멈춘다. 프레임마다 조금씩 나눠 맡긴다.
  const compileSceneForBloom = async (pipeline: BloomComposerPipeline): Promise<void> => {
    const seen = new Set<string>();
    const queue: Object3D[] = [];
    scene.traverse((object) => {
      if (!(object instanceof Mesh || object instanceof Points || object instanceof Line || object instanceof Sprite)) return;
      const variant = object instanceof InstancedMesh ? (object.instanceColor ? "tinted" : "instanced") : object.type;
      let fresh = false;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        const key = `${material.uuid}:${variant}:${object.receiveShadow}:${Object.keys(object.geometry.attributes).join()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        fresh = true;
      }
      if (fresh) queue.push(object);
    });
    const pending: Promise<unknown>[] = [];
    while (queue.length > 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
      if (disposed || contextLost || bloomPipeline !== pipeline) return;
      const until = performance.now() + 6;
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(pipeline.msaaTarget);
      do {
        pending.push(renderer.compileAsync(queue.pop()!, camera, scene).catch(() => {}));
      } while (queue.length > 0 && performance.now() < until);
      renderer.setRenderTarget(previous);
    }
    await Promise.all(pending);
  };

  const prewarmBloomShaders = (pipeline: BloomComposerPipeline): Promise<void> => {
    const prevTarget = renderer.getRenderTarget();
    // Pass.js의 FullScreenQuad는 normal 속성 없는 FullscreenTriangleGeometry를 사용하므로
    // vertexNormals 캐시 키를 1:1로 일치시키기 위해 normal 속성을 제거한다.
    const postGeo = new PlaneGeometry(2, 2);
    postGeo.deleteAttribute("normal");
    const postCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const bloomScene = new Scene();
    const bloomMats = [
      pipeline.bloomPass.materialHighPassFilter,
      ...pipeline.bloomPass.separableBlurMaterials,
      pipeline.bloomPass.compositeMaterial,
      pipeline.bloomPass.blendMaterial,
    ];
    for (const mat of bloomMats) {
      bloomScene.add(new Mesh(postGeo, mat));
    }
    const outputMat = pipeline.outputPass.material;
    outputMat.defines = {
      SRGB_TRANSFER: "",
      ACES_FILMIC_TONE_MAPPING: "",
    };
    outputMat.needsUpdate = true;
    const outputScene = new Scene();
    outputScene.add(new Mesh(postGeo, outputMat));

    renderer.setRenderTarget(pipeline.msaaTarget);
    const rtScenePromise = renderer.compileAsync(scene, camera);
    const bloomPassPromise = renderer.compileAsync(bloomScene, postCam);
    renderer.setRenderTarget(null);
    const outputPassPromise = renderer.compileAsync(outputScene, postCam);
    renderer.setRenderTarget(prevTarget);

    return Promise.all([rtScenePromise, bloomPassPromise, outputPassPromise])
      .catch(() => {})
      .finally(() => {
        postGeo.dispose();
      })
      .then(() => undefined);
  };

  const startLoop = (): void => {
    if (!shouldRunLoop() || loopStarted) return;
    loopStarted = true;
    const now = performance.now();
    prevNow = now - 16.67;
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    // 프리웜 직후 첫 프레임을 유효 dt로 즉시 동기 렌더해 미초기화 카메라·라벨 미투영 상태가
    // 브라우저 컴포지터에 노출되지 않게 보장한다(tick 내부에서 다음 rAF 예약).
    tick(now);
  };

  const onDocVisibilityChange = (): void => {
    if (document.hidden) {
      stopLoop();
      return;
    }
    resumePendingTier2Prewarm();
    if (prewarmCompleted && initialBuildingsReady && shouldRunLoop() && !loopStarted) {
      syncSize();
      startLoop();
    }
  };
  document.addEventListener("visibilitychange", onDocVisibilityChange);

  const collectPrewarmTiers = (): { readonly tier1: Object3D[]; readonly tier2: Object3D[] } => {
    // 가시성 플래그가 켜져 있어도 첫 카메라 뒤에 있는 마을·지역은 뒤에서 나눠 준비한다.
    // 마을로 바로 이동해 첫 카메라가 아직 따라오지 못한 경우에는 기존 범위를 보존한다.
    scene.updateMatrixWorld();
    const firstView = new Frustum().setFromProjectionMatrix(viewProj, camera.coordinateSystem, camera.reversedDepth);
    const cameraAtSpawn = camera.position.distanceToSquared(playerPosVec) < 25 * 25;
    const tier1Keys = new Set<string>();
    const tier1: Object3D[] = [];
    const tier2Map = new Map<string, Object3D>();

    // 블룸을 준비하는 동안에도 노을의 반딧불이·등대·마을 등불은 직접 렌더에 먼저 나타난다.
    const backgroundEffects = new Set<Object3D>([skyLighting.group, livingWorkflowFx.group, ...meadow.nightEffects]);
    // 날씨와 작업 알림은 입력 없이도 갑자기 켜진다. 그 밖의 숨은 가지는
    // 지역·모델별 예열이나 Three.js의 첫 사용 시점까지 프로그램을 잡아 두지 않는다.
    const visit = (obj: Object3D, parentVisible: boolean, warmHidden: boolean): void => {
      const effectiveVisible = parentVisible && obj.visible;
      const includeHidden = warmHidden || backgroundEffects.has(obj);
      if (!effectiveVisible && !includeHidden) return;
      const renderable = obj as Object3D & {
        readonly isMesh?: boolean;
        readonly isInstancedMesh?: boolean;
        readonly isSkinnedMesh?: boolean;
        readonly isPoints?: boolean;
        readonly isLine?: boolean;
        readonly isSprite?: boolean;
        readonly material?: { readonly id: number } | readonly { readonly id: number }[];
        readonly geometry?: BufferGeometry;
        readonly instanceColor?: InstancedBufferAttribute | null;
      };
      if (
        (renderable.isMesh || renderable.isPoints || renderable.isLine || renderable.isSprite)
        && renderable.material
      ) {
        const mats = Array.isArray(renderable.material) ? renderable.material : [renderable.material];
        const isInst = renderable.isInstancedMesh ? 1 : 0;
        const hasInstColor = renderable.isInstancedMesh && renderable.instanceColor != null ? 1 : 0;
        const colorSize = renderable.geometry?.getAttribute("color")?.itemSize ?? 0;
        const hasNormal = renderable.geometry?.hasAttribute("normal") ? 1 : 0;
        const isSkinned = renderable.isSkinnedMesh ? 1 : 0;
        // 첫 tick 전에 움직이는 인스턴스의 경계를 미리 계산해 고정하지 않는다.
        const inFirstView = effectiveVisible && (
          !cameraAtSpawn || !obj.frustumCulled || renderable.isSkinnedMesh
          || (obj instanceof InstancedMesh && !obj.boundingSphere)
          || obj.intersectsFrustum(firstView)
        );
        let needsTier1 = false;
        const tier2Keys: string[] = [];
        for (let i = 0; i < mats.length; i += 1) {
          const mat = mats[i];
          if (!mat) continue;
          // 그림자 수신은 유니폼이고 투사는 별도 깊이 패스다. 표면 프로그램은 공유한다.
          const key = `${mat.id}|${isInst}|${hasInstColor}|${colorSize}|${hasNormal}|${isSkinned}|${obj.type}`;
          if (inFirstView) {
            if (!tier1Keys.has(key)) {
              tier1Keys.add(key);
              tier2Map.delete(key);
              needsTier1 = true;
            }
          } else if (!tier1Keys.has(key) && !tier2Map.has(key)) {
            tier2Keys.push(key);
          }
        }
        if (needsTier1) {
          tier1.push(obj);
        } else if (tier2Keys.length > 0) {
          for (let i = 0; i < tier2Keys.length; i += 1) {
            tier2Map.set(tier2Keys[i]!, obj);
          }
        }
      }
      const children = obj.children;
      for (let i = 0; i < children.length; i += 1) {
        visit(children[i]!, effectiveVisible, includeHidden);
      }
    };

    visit(scene, true, false);
    return { tier1, tier2: [...new Set(tier2Map.values())] };
  };

  const prewarmAllShaders = (): void => {
    if (disposed || contextLost) return;
    const gen = ++bootGeneration;
    cancelBootTimers();
    initialBuildingsReady = false;
    config.onBootStateChange?.("compiling");
    config.onBootProgress?.({ stage: "compiling_shaders", progress: 0.46 });

    // 1단계: PMREM 환경맵 + 하늘 텍스처 초기화 + 첫 프레임 가시성 사전 동기화를 마운트 직후 양보 프레임에서 분리 실행한다.
    ensureEnvironmentMap();
    for (const tex of skyLighting.getPrewarmTextures()) {
      renderer.initTexture(tex);
    }
    // 첫 tick() 진입 시 각 서브시스템 update()·프러스텀 동기화가 visible을 뒤집어
    // 1차 컴파일을 우회하는 일이 없도록 목표 시간대·날씨를 즉시 맞춘 뒤 dt=0으로 초기 가시 상태를 맞춘다.
    playerPosVec.set(playerCtrl.player.x, playerCtrl.player.y, playerCtrl.player.z);
    skyLighting.snap(currentTimeMode, 0);
    skyLighting.update(0, 0, currentTimeMode, playerPosVec, commanderPositions, camera.quaternion, camera.position);
    livingWorkflowCtx.nightFactor = skyLighting.nightFactor;
    livingWorkflowCtx.snowFactor = currentWeather === "snow" ? 1 : 0;
    livingWorkflowCtx.flightAltitude = playerCtrl.player.flightAlt;
    livingWorkflowCtx.reducedMotion = config.isReducedMotion();
    livingWorkflowCamScratch.x = camera.position.x;
    livingWorkflowCamScratch.z = camera.position.z;
    livingWorkflowFx.update(0, 0, currentVillages, currentActors, livingWorkflowCtx);
    meadow.update(
      0,
      0,
      skyLighting.nightFactor,
      skyLighting.sunDir,
      camera.quaternion,
      getLiveActorPosition,
      camera.position,
      playerCtrl.player.flightAlt,
      playerCtrl.player,
    );
    villageAura.update(
      0,
      0,
      skyLighting.nightFactor,
      camera.quaternion,
      currentVillages,
      currentActors,
      camera.position,
      playerCtrl.player.flightAlt,
    );
    syncViewProjAndDecorFrustum();
    aoBlobInstanced.visible = true;
    if (actorRigs.size > 0) {
      farActorProxyInst.visible = true;
    }

    // 다음 프레임으로 양보해 2D 웜홀 애니메이션이 끊기지 않게 유지한 뒤 2단계(가시 셰이더 청크 컴파일)를 시작한다.
    scheduleNextBootTick(() => {
      if (disposed || contextLost || gen !== bootGeneration) return;

      const { tier1, tier2 } = collectPrewarmTiers();
      // compileAsync는 대상 장면 전체를 매번 순회해 광원을 찾는다. 예열 동안 광원의 종류와
      // 수는 고정이므로 광원만 복제한다. 실제 장면의 부모 관계와 안개는 건드리지 않는다.
      const lighting = new Scene();
      lighting.environment = scene.environment;
      lighting.fog = scene.fog;
      scene.traverseVisible((obj) => {
        if (obj instanceof Light) lighting.add(obj.clone(false));
      });
      const tasks: Promise<unknown>[] = [];

      // 그림자 깊이 셰이더(MeshDepthMaterial, WebGL2 PCFShadowMap의 BasicDepthPacking)는
      // renderer.compileAsync(scene)이 컴파일하지 않아 첫 프레임 WebGLShadowMap.render()와 GLB 마운트 시
      // 동기 GetProgramiv 스톨(600~1400ms)을 유발한다.
      // 같은 광원과 그림자 설정을 전달해 USE_SHADOWMAP·SHADOWMAP_TYPE_PCF 매크로를 일치시킨 뒤
      // BackSide/DoubleSide × map(alphaTest) × Mesh/InstancedMesh(+instanceColor) 변형을 청크로 선컴파일한다.
      const depthPrewarmGeo = new SphereGeometry(0.01, 4, 3);
      const depthAlphaTex = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      depthAlphaTex.needsUpdate = true;
      const depthRT = renderer.shadowMap.enabled ? new WebGLRenderTarget(1, 1) : null;
      const depthCam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      const depthPrewarmSet = new Set<Object3D>();
      const depthPrewarmMats: MeshDepthMaterial[] = [];
      const depthPrewarmInsts: InstancedMesh[] = [];
      const depthColor = new Color(1, 1, 1);
      const depthSides = [BackSide, DoubleSide] as const;
      const depthAlphaModes = [false, true] as const;
      const depthKindModes = ["mesh", "inst", "instColor"] as const;
      if (renderer.shadowMap.enabled) {
        for (const side of depthSides) {
          for (const useAlpha of depthAlphaModes) {
            for (const kind of depthKindModes) {
              const mat = new MeshDepthMaterial(
                useAlpha
                  ? { depthPacking: BasicDepthPacking, side, map: depthAlphaTex }
                  : { depthPacking: BasicDepthPacking, side },
              );
              depthPrewarmMats.push(mat);
              if (kind === "mesh") {
                const mesh = new Mesh(depthPrewarmGeo, mat);
                depthPrewarmSet.add(mesh);
                tier1.push(mesh);
              } else {
                const inst = new InstancedMesh(depthPrewarmGeo, mat, 1);
                if (kind === "instColor") {
                  inst.setColorAt(0, depthColor);
                }
                depthPrewarmInsts.push(inst);
                depthPrewarmSet.add(inst);
                tier1.push(inst);
              }
            }
          }
        }
      }
      let depthPrewarmTempDisposed = false;
      const disposeDepthPrewarmTemp = (): void => {
        if (depthPrewarmTempDisposed) return;
        depthPrewarmTempDisposed = true;
        for (let i = 0; i < depthPrewarmInsts.length; i += 1) {
          depthPrewarmInsts[i]!.dispose();
        }
        depthRT?.dispose();
        depthPrewarmGeo.dispose();
      };
      retainedPrewarmDisposables.push(() => {
        disposeDepthPrewarmTemp();
        for (let i = 0; i < depthPrewarmMats.length; i += 1) {
          depthPrewarmMats[i]!.dispose();
        }
        depthAlphaTex.dispose();
      });

      // 주간 최초 진입 시에는 직접 렌더(renderTarget=null)만 사용하므로 HalfFloat MSAA 블룸 셰이더 2중 컴파일과
      // 동기 composer.render() PSO 스톨을 생략하고, 야간·블룸 진입 시 지연 선컴파일한다.
      let warmBloom: BloomComposerPipeline | null = null;
      if (currentGraphicsQuality !== "eco" && skyLighting.nightFactor > 0.02) {
        bloomPrewarmed = true;
        bloomReady = true;
        warmBloom = ensureBloomPipeline();
        tasks.push(prewarmBloomShaders(warmBloom));
      }

      let finished = false;
      let bloomPsoWarmed = false;
      const warmBloomPso = (): void => {
        if (bloomPsoWarmed || disposed || contextLost || gen !== bootGeneration || !warmBloom || currentGraphicsQuality === "eco") return;
        bloomPsoWarmed = true;
        try {
          warmBloom.bloomPass.enabled = true;
          warmBloom.composer.render();
          warmBloom.bloomPass.enabled = false;
        } catch {
          // 컨텍스트 유실 등 비정상 상태는 일반 렌더 루프로 위임한다.
        }
      };

      const startTier2BackgroundPrewarm = (): void => {
        if (disposed || contextLost || gen !== bootGeneration) return;
        // 완료 축하 연출(전령 광선·풍등·파티클)용 비인스턴스 표준 머티리얼 3종 + 진입 시 비가시 FX 셰이더를
        // 첫 프레임 렌더 이후 유휴 간격으로 1개씩 비동기 컴파일해 진입 지연과 후속 상호작용 스톨을 모두 방지한다.
        const fxPrewarmGeo = new SphereGeometry(0.01, 4, 3);
        const fxPrewarmStdMat = new MeshStandardMaterial({
          color: 0xfbbf24,
          emissive: 0xfbbf24,
          emissiveIntensity: 1.15,
          roughness: 0.3,
        });
        const fxPrewarmStdTransMat = new MeshStandardMaterial({
          color: 0xffd27d,
          emissive: 0xff9f38,
          emissiveIntensity: 1.4,
          roughness: 0.4,
          transparent: true,
          opacity: 0.9,
        });
        const fxPrewarmBasicMat = new MeshBasicMaterial({ color: 0xffffff });
        const fxPrewarmMeshes: Object3D[] = [
          new Mesh(fxPrewarmGeo, fxPrewarmStdMat),
          new Mesh(fxPrewarmGeo, fxPrewarmStdTransMat),
          new Mesh(fxPrewarmGeo, fxPrewarmBasicMat),
        ];
        const isLightShaderObj = (obj: Object3D): number => {
          const mat = (obj as Object3D & { readonly material?: unknown }).material;
          const primary = Array.isArray(mat) ? mat[0] : mat;
          return primary instanceof ShaderMaterial || primary instanceof MeshBasicMaterial ? 0 : 1;
        };
        const queue: Object3D[] = [
          ...[...tier2].sort((a, b) => isLightShaderObj(a) - isLightShaderObj(b)),
          ...fxPrewarmMeshes,
        ];
        let idx = 0;

        let fxGeoDisposed = false;
        const disposeFxPrewarmGeo = (): void => {
          if (fxGeoDisposed) return;
          fxGeoDisposed = true;
          fxPrewarmGeo.dispose();
        };
        retainedPrewarmDisposables.push(() => {
          disposeFxPrewarmGeo();
          fxPrewarmStdMat.dispose();
          fxPrewarmStdTransMat.dispose();
          fxPrewarmBasicMat.dispose();
        });

        const pumpNext = (): void => {
          tier2PrewarmTimerId = null;
          if (disposed || contextLost || gen !== bootGeneration) {
            disposeFxPrewarmGeo();
            return;
          }
          if (document.hidden || currentLifecycle === "suspended" || currentLifecycle === "closed") {
            pendingTier2PrewarmResume = () => {
              if (disposed || contextLost || gen !== bootGeneration) {
                disposeFxPrewarmGeo();
                return;
              }
              if (tier2PrewarmTimerId === null) {
                tier2PrewarmTimerId = window.setTimeout(pumpNext, 24);
              }
            };
            return;
          }
          if (idx >= queue.length) {
            disposeFxPrewarmGeo();
            return;
          }
          const batchPromises: Promise<unknown>[] = [];
          const prevTarget = renderer.getRenderTarget();
          renderer.setRenderTarget(null);
          for (let b = 0; b < 2 && idx < queue.length; b += 1) {
            const target = queue[idx]!;
            idx += 1;
            batchPromises.push(renderer.compileAsync(target, camera, lighting).catch(() => {}));
          }
          renderer.setRenderTarget(prevTarget);
          void Promise.all(batchPromises).finally(() => {
            if (disposed || contextLost || gen !== bootGeneration) {
              disposeFxPrewarmGeo();
              return;
            }
            if (idx >= queue.length) {
              disposeFxPrewarmGeo();
              return;
            }
            if (document.hidden || currentLifecycle === "suspended" || currentLifecycle === "closed") {
              pendingTier2PrewarmResume = () => {
                if (disposed || contextLost || gen !== bootGeneration) {
                  disposeFxPrewarmGeo();
                  return;
                }
                if (tier2PrewarmTimerId === null) {
                  tier2PrewarmTimerId = window.setTimeout(pumpNext, 24);
                }
              };
              return;
            }
            tier2PrewarmTimerId = window.setTimeout(pumpNext, 24);
          });
        };

        tier2PrewarmTimerId = window.setTimeout(pumpNext, 200);
      };

      const finish = (shadersReady: boolean): void => {
        if (finished || disposed || contextLost || gen !== bootGeneration) return;
        finished = true;
        prewarmCompleted = true;
        if (prewarmTimeoutId !== null) {
          window.clearTimeout(prewarmTimeoutId);
          prewarmTimeoutId = null;
        }
        if (shadersReady) {
          warmBloomPso();
        }
        meadow.notifyBootReady();
        config.onBootProgress?.({ stage: "loading_buildings", progress: 0.72 });
        void meadow.waitForInitialBuildings((done, total) => {
          if (disposed || contextLost || gen !== bootGeneration) return;
          const ratio = total > 0 ? done / total : 1;
          config.onBootProgress?.({
            stage: "loading_buildings",
            progress: 0.72 + ratio * 0.24,
            completedCount: done,
            totalCount: total,
          });
        }, 5_000).then(() => {
          if (disposed || contextLost || gen !== bootGeneration) return;
          initialBuildingsReady = true;
          rainUmbrellaLevel = currentWeather === "rain" ? 1 : 0;
          snowWeatherLevel = currentWeather === "snow" ? 1 : 0;
          meadow.setWeather(currentWeather, true);
          markShadowDirty(2);
          syncSize();
          startLoop();
          if (audioPrewarmTimerId === null) {
            audioPrewarmTimerId = window.setTimeout(() => {
              audioPrewarmTimerId = null;
              if (!disposed && currentLifecycle !== "suspended" && currentLifecycle !== "closed") {
                prewarmWorldAudio();
              }
            }, 1_500);
          }
          startTier2BackgroundPrewarm();
        });
      };

      // 기존 900ms 조기 타임아웃은 ANGLE/D3D11 병렬 셰이더 컴파일 도중 renderer.render()를 강제해
      // GetProgramiv(ACTIVE_UNIFORMS) 3~8초 메인스레드 프리징을 유발했다.
      // 그래서 가시 셰이더가 모두 끝난 뒤에만 그리고, 비정상 드라이버 보호 상한(10s)만 둔다. 넘기는 속도를 올려도 이 순서는 바뀌지 않는다.
      // 넘기는 것 자체가 멈추는 환경은 `createShaderPace`가 걸린 시간을 재서 프레임당 1~2개로 되돌린다.
      prewarmTimeoutId = window.setTimeout(() => finish(false), 10_000);

      // 첫 그림자 패스도 화면에 필요하다. 긴 표면 대기열 끝에 두면 상한에서 빠질 수 있다.
      const waiting = [...depthPrewarmSet, ...tier1.filter(obj => !depthPrewarmSet.has(obj))];
      const programs = trackBootPrograms(renderer);
      let inFlight = 0;
      const pace = createShaderPace();
      // 동일 Material 인스턴스를 공유하는 서로 다른 변형(Mesh vs InstancedMesh 등)을 같은 프레임에 연달아
      // compileAsync 하면 Three.js properties.currentProgram이 덮어씌워져 앞선 변형 완료 폴링을 놓친다.
      // 그래서 같은 재질의 앞선 것이 끝날 때까지 뒤의 것은 `waiting`에 남겨 두고, 다음 프레임에 예산 안에서 넘긴다.
      const busyMaterials = new Set<number>();
      const materialIds = (obj: Object3D): readonly number[] => {
        const { material } = obj as Object3D & { readonly material?: { readonly id: number } | readonly { readonly id: number }[] };
        if (!material) return [];
        return Array.isArray(material) ? material.filter(Boolean).map(({ id }) => id) : [(material as { readonly id: number }).id];
      };

      const submitSingleObject = (obj: Object3D): void => {
        const prevTarget = renderer.getRenderTarget();
        const isDepth = depthPrewarmSet.has(obj);
        lighting.fog = isDepth ? null : scene.fog;
        renderer.setRenderTarget(isDepth ? depthRT : null);
        const eye = isDepth ? depthCam : camera;
        try {
          if (programs) {
            programs.submit(obj, eye, lighting);
          } else {
            const ids = materialIds(obj);
            for (const id of ids) busyMaterials.add(id);
            inFlight += 1;
            tasks.push(renderer.compileAsync(obj, eye, lighting).catch(() => {}).finally(() => {
              inFlight -= 1;
              for (const id of ids) busyMaterials.delete(id);
            }));
          }
        } finally {
          renderer.setRenderTarget(prevTarget);
          lighting.fog = scene.fog;
        }
      };

      const submitNextBatch = (): void => {
        // 10초 보호 상한으로 건물 준비가 먼저 시작돼도 아직 못 넘긴 가시 셰이더를
        // 첫 그리기까지 방치하지 않는다. 건물 대기 시간 안에서만 이어서 넘긴다.
        if (disposed || contextLost || gen !== bootGeneration || (finished && (initialBuildingsReady || !programs))) {
          disposeDepthPrewarmTemp();
          return;
        }
        let now = performance.now();
        pace.beginFrame(now);
        programs?.poll();
        now = performance.now();
        while (pace.canSubmit(now, programs?.count ?? inFlight)) {
          const obj = programs ? waiting.shift() : takeSubmittable(waiting, materialIds, busyMaterials);
          if (!obj) break;
          submitSingleObject(obj);
          const after = performance.now();
          pace.submitted(after - now);
          now = after;
        }
        pace.endFrame();

        if (!finished && waiting.length > 0) {
          const sent = tier1.length - waiting.length;
          config.onBootProgress?.({
            stage: "compiling_shaders",
            progress: 0.46 + (sent / Math.max(1, tier1.length)) * 0.24,
            completedCount: sent,
            totalCount: tier1.length,
          });
        }
        if (waiting.length > 0 || programs?.count) {
          scheduleNextBootTick(submitNextBatch);
          return;
        }

        void Promise.all(tasks).finally(() => {
          disposeDepthPrewarmTemp();
          if (disposed || contextLost || gen !== bootGeneration) return;
          if (!finished) {
            finish(true);
          } else {
            window.setTimeout(warmBloomPso, 0);
          }
        });
      };

      submitNextBatch();
    });
  };

  function disposeEnvironmentAndBloom(): void {
    scene.environment = null;
    if (envRT) {
      envRT.dispose();
      envRT = null;
    }
    if (bloomPipeline) {
      bloomPipeline.renderPass.dispose();
      bloomPipeline.bloomPass.dispose();
      bloomPipeline.outputPass.dispose();
      bloomPipeline.composer.dispose();
      bloomPipeline = null;
    }
  }

  const onContextLost = (event: Event) => {
    event.preventDefault();
    if (disposed || contextLost) return;
    contextLost = true;
    bootGeneration += 1;
    stopLoop();
    cancelBootTimers();
    flushRetainedPrewarmDisposables();
    prewarmCompleted = false;
    initialBuildingsReady = false;
    firstFrameNotified = false;
    bloomPrewarmed = false;
    bloomReady = false;
    disposeEnvironmentAndBloom();
    if (!rendererDisposedForContextLoss) {
      // Three.js WebGLObjects.dispose()는 InstancedMesh의 onInstancedMeshDispose 리스너를 제거하지 않으므로,
      // 컨텍스트 유실 상태(gl.isContextLost() === true, delete* no-op)에서 먼저 구 세대 GPU 바인딩만 해제한다.
      scene.traverse((obj) => {
        if ((obj as InstancedMesh).isInstancedMesh) {
          obj.dispatchEvent({ type: "dispose" } as never);
        }
      });
      // WebGLRenderer.onContextRestore(initGLContext)는 구 세대 geometries·textures dispose 리스너를
      // 떼지 않고 새 매니저로 덮어써 이후 언로드 시 구 핸들 삭제(GL_INVALID_OPERATION)를 유발한다.
      // 유실 상태에서 현 렌더러만 dispose해 공용 리소스의 타 렌더러에는 영향 없이 구 세대 리스너·캐시를 분리한다.
      renderer.dispose();
      rendererDisposedForContextLoss = true;
    }
    config.onContextLost?.();
  };
  const onContextRestored = () => {
    if (disposed || !contextLost) return;
    if (rendererDisposedForContextLoss) {
      renderer = createConfiguredRenderer(currentGraphicsQuality !== "eco");
      rendererDisposedForContextLoss = false;
      if (lastSyncedWidth > 0 && lastSyncedHeight > 0 && lastSyncedDpr > 0) {
        renderer.setPixelRatio(lastSyncedDpr);
        renderer.setSize(lastSyncedWidth, lastSyncedHeight, false);
      }
      syncSize();
    }
    contextLost = false;
    renderer.shadowMap.needsUpdate = true;
    prewarmAllShaders();
    config.onContextRestored?.();
  };
  config.canvas.addEventListener("webglcontextlost", onContextLost, false);
  config.canvas.addEventListener("webglcontextrestored", onContextRestored, false);

  const syncActorRigSpec = (spec: WorldActorSpec): void => {
    const roleScale = spec.role === "commodore" ? 0.96 : spec.role === "commander" ? 0.82 : 0.70;
    const sig = buildWorldActorRigSignature(spec);
    const existing = actorRigs.get(spec.id);
    if (existing && existing.sig === sig) {
      applyGiftHatForSpec(spec, existing.rig);
      applyOutfit(spec, existing.rig);
      return;
    }
    if (existing) {
      scene.remove(existing.rig.group);
      existing.rig.dispose();
    }
    const rig = createMongleActorRig({
      baseId: spec.baseId,
      shape: spec.shape,
      tone: spec.tone,
      quaker: spec.quaker,
      role: spec.role,
      scale: roleScale,
    });
    applyGiftHatForSpec(spec, rig);
    applyOutfit(spec, rig);
    scene.add(rig.group);
    actorRigs.set(spec.id, {
      sig,
      rig,
      shadowEnabled: true,
      poseInitialized: false,
      contactTilt: createContactTilt(),
      lodStage: "full",
      bodyVisible: true,
      farProxyIndex: -1,
      camDist: 0,
      bodyScreenX: Number.NaN,
      bodyScreenY: Number.NaN,
      bodyInViewport: false,
    });
  };

  const applySnapshotZonesPhase = (snapshot: WorldSnapshot): void => {
    currentVillages = snapshot.villages;
    cinemaStopsDirty = true;
    currentActors = snapshot.actors;
    onWatch = snapshot.navalObjectiveCount ?? 0;
    if (cachedVillageSkyPinPrio.length < snapshot.villages.length) {
      cachedVillageSkyPinPrio = new Int32Array(Math.max(snapshot.villages.length, cachedVillageSkyPinPrio.length * 2));
    }
    for (let i = 0; i < snapshot.villages.length; i += 1) {
      cachedVillageSkyPinPrio[i] = getVillageSkyPinPriority(
        resolveVillageAuraState(snapshot.villages[i]!, snapshot.actors),
      );
    }
    const zonesRebuilt = meadow.syncZones(snapshot.zones, snapshot.villages);
    if (zonesRebuilt) markShadowDirty(4);
    director.setNavGrid(meadow.getNavGrid());
    playerCtrl.setVillageHints(snapshot.villages);
    playerCtrl.setCameraOccluders(meadow.getCameraOccluderObjects());
    meadow.syncVillageBiomeParticles(
      snapshot.villages.map((v) => ({
        x: v.x,
        z: v.z,
        radius: v.radius,
        biome: v.biome,
      })),
    );
    skyLighting.setStreetlampAnchors(meadow.streetlampAnchors);
  };

  const applySnapshotDecorAndFxPhase = (snapshot: WorldSnapshot): void => {
    christmasDecor.syncLayout(snapshot.villages, meadow.streetlampPoles);
    skyLighting.setWarmGlowAnchors(
      meadow.lampGroundAnchors,
      meadow.campfireGroundAnchors,
      meadow.windowGroundAnchors,
    );
    expeditions.sync(snapshot.expeditions ?? []);
    director.syncActors(snapshot.actors, !firstFrameNotified || currentLifecycle !== "open");
    director.syncVillagePatrols(snapshot.villages, snapshot.zones);

    // 실시간 작업 중 사령관 마을 상공 홀로그램 설계도 + 공방 불꽃 FX 동기화
    const workingVillages: WorkingVillageFxInput[] = [];
    for (const v of snapshot.villages) {
      if (resolveVillageWorkSource(v, snapshot.actors) !== "none") {
        workingVillages.push({
          id: v.id,
          x: v.x,
          z: v.z,
          radius: v.radius,
          accentHex: resolveToneHex(v.tone),
        });
      }
    }
    livingWorkflowFx.syncWorkingVillages(workingVillages);

    // Objective `done` 신규 전환 & 신규 Ask 감지 → 축포 + 제독에게 직접 날아오는 황금 전령 배달 연출
    let celebratedAny = false;
    let askCourierAny = false;
    const en = isEnglishDoc();
    for (const v of snapshot.villages) {
      const prevDone = prevVillageDoneCounts.get(v.id);
      const prevAsks = prevVillageOpenAsks.get(v.id);
      const accentHex = resolveToneHex(v.tone);
      if (snapshotPrimed && prevDone !== undefined && v.completedObjectiveCount > prevDone) {
        director.celebrateObjectiveDone(v.x, v.z, accentHex);
        livingWorkflowFx.triggerVillageFirework(v.x, v.z, accentHex);
        director.spawnCourierArc(v.x, v.z, playerCtrl.player.x, playerCtrl.player.z, 0xfbbf24);
        const ownerActorId = `commodore:${v.commodoreId}`;
        director.triggerCommandReaction(ownerActorId, "cheer");
        director.applySpeech(
          ownerActorId,
          en ? "[quest] Objective delivered to the Admiral!" : "[quest] 제독님! 작전 완료 보고를 전달했어요!",
        );
        celebratedAny = true;
      }
      if (snapshotPrimed && prevAsks !== undefined && v.openAsksCount > prevAsks) {
        director.spawnCourierArc(v.x, v.z, playerCtrl.player.x, playerCtrl.player.z, accentHex);
        const ownerActorId = `commodore:${v.commodoreId}`;
        director.applySpeech(
          ownerActorId,
          en ? "[ask] Sent a decision dispatch to the Admiral!" : "[ask] 제독님께 결정 전령을 보냈어요!",
        );
        askCourierAny = true;
      }
      prevVillageDoneCounts.set(v.id, v.completedObjectiveCount);
      prevVillageOpenAsks.set(v.id, v.openAsksCount);
    }
    if (celebratedAny) {
      playFireworkBurst();
      playLevelUpFanfare();
      rainbowLookTimer = Math.max(rainbowLookTimer, 10);
      skyLighting.triggerRainbow(10);
    } else if (askCourierAny) {
      playMongleChirp(2);
    }
    if (prevVillageDoneCounts.size > snapshot.villages.length) {
      const validVillageIds = new Set(snapshot.villages.map((v) => v.id));
      for (const id of [...prevVillageDoneCounts.keys()]) {
        if (!validVillageIds.has(id)) {
          prevVillageDoneCounts.delete(id);
          prevVillageOpenAsks.delete(id);
        }
      }
    }
    snapshotPrimed = true;

    const validIds = new Set(snapshot.actors.map((a) => a.id));
    for (const [id, entry] of [...actorRigs.entries()]) {
      if (!validIds.has(id)) {
        scene.remove(entry.rig.group);
        entry.rig.dispose();
        actorRigs.delete(id);
        actorPoseSprings.delete(id);
      }
    }
  };

  const applySnapshotImmediate = (snapshot: WorldSnapshot): void => {
    applySnapshotZonesPhase(snapshot);
    applySnapshotDecorAndFxPhase(snapshot);
    for (const spec of snapshot.actors) {
      syncActorRigSpec(spec);
    }
  };

  const applySpawnAtVillageImmediate = (village: WorldVillageSpec): void => {
    lastDiveFromSky = false;
    const entryDist = Math.max(2.35, Math.min(village.radius - 2.65, village.radius * 0.42));
    playerCtrl.player.x = village.x + Math.cos(village.gateAngle) * entryDist;
    playerCtrl.player.z = village.z + Math.sin(village.gateAngle) * entryDist;
    playerCtrl.teleportTo(village.x, village.z, meadow.getGroundHeight, meadow.resolveMovement, {
      lookAtX: village.x,
      lookAtZ: village.z,
      snapCamera: true,
    });
    prevPlayerX = playerCtrl.player.x;
    prevPlayerZ = playerCtrl.player.z;
  };

  // React 마운트 커밋 직후 같은 프레임에 몰아 실행하지 않고 프레임 경계로 분산해
  // 2D 웜홀 진입 애니메이션을 부드럽게 유지하며 구역→장식→액터 리그(4명/프레임)→PMREM→가시 셰이더 예열 순으로 진행한다.
  scheduleNextBootTick(() => {
    if (disposed || contextLost) return;
    const snap = pendingBootSnapshot;
    pendingBootSnapshot = null;
    if (!snap) {
      bootSnapshotReady = true;
      scheduleNextBootTick(prewarmAllShaders);
      return;
    }
    config.onBootProgress?.({ stage: "building_scene", progress: 0.24 });
    applySnapshotZonesPhase(snap);
    const spawnVillage = pendingBootSpawnVillage;
    pendingBootSpawnVillage = null;
    if (spawnVillage) {
      applySpawnAtVillageImmediate(spawnVillage);
    }
    scheduleNextBootTick(() => {
      if (disposed || contextLost) return;
      config.onBootProgress?.({ stage: "building_scene", progress: 0.30 });
      applySnapshotDecorAndFxPhase(snap);
      const actorsToBuild = snap.actors;
      let actorIdx = 0;
      const ACTORS_PER_BOOT_FRAME = 4;
      const buildActorBatch = (): void => {
        if (disposed || contextLost) return;
        const start = performance.now();
        let built = 0;
        while (actorIdx < actorsToBuild.length && built < ACTORS_PER_BOOT_FRAME) {
          syncActorRigSpec(actorsToBuild[actorIdx]!);
          actorIdx += 1;
          built += 1;
          if (performance.now() - start >= 8) break;
        }
        if (actorIdx < actorsToBuild.length) {
          config.onBootProgress?.({
            stage: "building_scene",
            progress: 0.30 + (actorIdx / Math.max(1, actorsToBuild.length)) * 0.14,
            completedCount: actorIdx,
            totalCount: actorsToBuild.length,
          });
          scheduleNextBootTick(buildActorBatch);
          return;
        }
        bootSnapshotReady = true;
        const newerSnap = pendingBootSnapshot;
        pendingBootSnapshot = null;
        if (newerSnap && newerSnap !== snap) {
          applySnapshotImmediate(newerSnap);
        }
        const newerSpawn = pendingBootSpawnVillage;
        pendingBootSpawnVillage = null;
        if (newerSpawn) {
          applySpawnAtVillageImmediate(newerSpawn);
        }
        scheduleNextBootTick(prewarmAllShaders);
      };
      scheduleNextBootTick(buildActorBatch);
    });
  });

  // 캔버스에서 기존 네 시설 본체를 누를 때만 넓은 근접 판정 영역을 다시 구한다.
  function hitsFacility(mx: number, my: number, pos: { x: number; z: number }, height: number,
    range: number, offset: number, radius: number) {
    const player = playerCtrl.player;
    const overview = playerCtrl.isOverviewMode();
    if (currentLifecycle !== "open" || currentInteractionMode !== "closed"
      || (!overview && (player.x - pos.x) ** 2 + (player.z - pos.z) ** 2 >= range ** 2)) return false;
    tempPos.set(pos.x, meadow.getGroundHeight(pos.x, pos.z) + height, pos.z);
    return projectPointInto(tempPos, viewProj, cssWidth, cssHeight, projTop)
      && projTop.y >= TOP_SIGN_SAFE_Y && projTop.w < (overview ? 260 : 62)
      && Math.hypot(mx - projTop.x, my - projTop.y - offset) <= radius;
  }

  function pickGroundPointAt(clientX: number, clientY: number) {
    const rect = config.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    pickNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    groundRaycaster.setFromCamera(pickNdc, camera);
    const hit = meadow.raycastGround(groundRaycaster);
    if (!hit || Math.hypot(hit.x, hit.z) > WORLD_GROUND_PICK_CLAMP) return null;
    return hit;
  }

  const landingSample = new Vector3();
  // 막힌 비탈을 누르면 수평 거리만으로는 화면 밖 골짜기가 더 가까울 수 있다.
  // 첫 교점 주변에서 광선과 가깝고 발을 디딜 수 있는 곳을 고른다.
  function nearbyLanding(hit: Vector3) {
    const distance = camera.position.distanceTo(hit);
    const metresPerNdc = distance / camera.projectionMatrix.elements[5]!;
    let best = Infinity;
    let x = hit.x;
    let z = hit.z;
    function consider(sx: number, sz: number) {
      if (!meadow.isWalkable(sx, sz, 0.52)) return;
      landingSample.set(sx, meadow.getGroundHeight(sx, sz), sz);
      const offset = landingSample.distanceToSquared(hit);
      landingSample.project(camera);
      if (landingSample.z < -1 || landingSample.z > 1
        || Math.abs(landingSample.x) > 0.98 || Math.abs(landingSample.y) > 0.94) return;
      // 화면 오차를 첫 교점 깊이의 m로 환산한다. 겹쳐 보이면 교점에서 덜 벗어나는 쪽을 택한다.
      const dx = (landingSample.x - pickNdc.x) * camera.aspect;
      const dy = landingSample.y - pickNdc.y;
      const score = (dx * dx + dy * dy) * metresPerNdc ** 2 + 0.01 * offset;
      if (score < best) {
        best = score;
        x = sx;
        z = sz;
      }
    }
    for (const radius of [0.35, 0.8, 1.5, 2.5, 4, 6, 9, 12, 15, 18]) {
      if (0.01 * radius * radius >= best) break;
      const count = radius < 6 ? 16 : 32;
      for (let i = 0; i < count; i++) {
        const angle = i * 2 * Math.PI / count;
        consider(hit.x + radius * Math.cos(angle), hit.z + radius * Math.sin(angle));
      }
    }
    if (!Number.isFinite(best)) return null;
    for (const step of [1, 0.4, 0.15]) {
      const cx = x;
      const cz = z;
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4;
        consider(cx + step * Math.cos(angle), cz + step * Math.sin(angle));
      }
    }
    return { x, z };
  }

  return {
    applySnapshot(snapshot) {
      if (!bootSnapshotReady) {
        pendingBootSnapshot = snapshot;
        return;
      }
      applySnapshotImmediate(snapshot);
    },
    setMode(opts) {
      const prevLifecycle = currentLifecycle;
      if (opts.timeMode !== currentTimeMode || opts.lifecycle !== currentLifecycle) {
        markShadowDirty(2);
      }
      currentLifecycle = opts.lifecycle;
      currentResumeDive = opts.resumeDive === true;
      currentTimeMode = opts.timeMode;
      currentCameraMode = opts.cameraMode;
      currentInteractionMode = opts.interactionMode;
      selectedActorId = opts.selectedActorId;
      standupChatFocusActorId = opts.standupChatFocusActorId ?? null;
      if (opts.overlayLocked !== undefined) {
        overlayInputLocked = opts.overlayLocked;
      }
      if (opts.selectedActorId && opts.selectedActorId !== prevSelectedActorId) {
        if (opts.selectedActorId === WORLD_ADMIRAL_ACTOR_ID) {
          if (opts.cameraMode === "orbit") {
            playerCtrl.focusOrbitOn(playerCtrl.player.x, playerCtrl.player.z, meadow.getGroundHeight);
          }
        } else {
          const targetMotion = director.motions.get(opts.selectedActorId);
          if (targetMotion && opts.cameraMode === "orbit") {
            playerCtrl.focusOrbitOn(targetMotion.x, targetMotion.z, meadow.getGroundHeight);
          }
        }
      }
      prevSelectedActorId = opts.selectedActorId;
      const isPaused = opts.lifecycle === "closed" || opts.lifecycle === "suspended";
      playerCtrl.setSuspended(isPaused);
      if (isPaused) {
        activityRuntime.releaseAllLeases();
        stopLoop();
        updateSpatialAmbience({
          brookDist: 999,
          campfireDist: 999,
          forestDist: 999,
          isNight: false,
          isRain: false,
          active: false,
        });
        setRainAmbience(false);
      } else if (prevLifecycle === "suspended" || prevLifecycle === "closed") {
        syncSize();
        if (prevLifecycle === "suspended") {
          playerPosVec.set(playerCtrl.player.x, playerCtrl.player.y, playerCtrl.player.z);
          skyLighting.snap(currentTimeMode, elapsed);
          skyLighting.update(0, elapsed, currentTimeMode, playerPosVec, commanderPositions, camera.quaternion, camera.position);
        }
        resumePendingTier2Prewarm();
        if (prewarmCompleted && initialBuildingsReady && !loopStarted && shouldRunLoop()) {
          startLoop();
        }
      }
    },
    syncSize,
    setOverviewMode(enabled) {
      if (enabled) {
        cancelFishingInternal();
      } else {
        if (playerCtrl.player.flying || playerCtrl.player.flightAlt > 1.2) {
          lastDiveFromSky = true;
        }
        livingWorkflowFx.resetSkyRingCombo();
        if (landingPreviewActive) {
          livingWorkflowFx.setLandingPreview(null);
          landingPreviewActive = false;
        }
      }
      playerCtrl.setOverviewMode(enabled, { reducedMotion: config.isReducedMotion() });
    },
    setAuroraEnabled(enabled) {
      skyLighting.setAuroraEnabled(enabled);
    },
    setGraphicsQuality(quality) {
      if (currentGraphicsQuality === quality) return;
      currentGraphicsQuality = quality;
      meadow.setGraphicsQuality(quality);
      livingWorkflowFx.setGraphicsQuality(quality);
      villageAura.setGraphicsQuality(quality);
      const shadowsOn = quality !== "eco";
      if (renderer.shadowMap.enabled !== shadowsOn) {
        renderer.shadowMap.enabled = shadowsOn;
        renderer.shadowMap.needsUpdate = true;
      }
      if (shadowsOn) {
        markShadowDirty(4);
        if (!disposed && !contextLost) warmBloomInBackground();
      }
      syncSize();
    },
    setCinemaMode(enabled) {
      if (enabled === cinemaMode) return;
      cinemaMode = enabled;
      cinemaTimer = 0;
      if (enabled) {
        playerCtrl.setOverviewMode(false);
        playerCtrl.clearDistrictFocus();
        cinemaPaused = false;
        cinemaActiveOnly = false;
        cinemaStopIndex = 0;
        cinemaCutNonce += 1;
        cinemaStopsDirty = true;
        lastCinemaSig = "";
        const spot = resolveCinemaSpotlight(0, true, true);
        if (spot.info) emitCinemaSpotlightIfChanged(spot.info);
      } else {
        cinemaPaused = false;
        cinemaActiveOnly = false;
        cinemaStopsDirty = true;
        lastCinemaYawCutNonce = -1;
        lastCinemaSig = "";
        config.onCinemaSpotlight?.(null);
      }
    },
    setCinemaPaused(paused) {
      cinemaPaused = paused;
      if (!paused) {
        cinemaTimer = 0;
      }
    },
    stepCinemaSpotlight(delta) {
      if (!cinemaMode || delta === 0) return;
      cinemaTimer = 0;
      cinemaStopIndex += delta;
      cinemaCutNonce += 1;
      cinemaStopsDirty = true;
      const spot = resolveCinemaSpotlight(cinemaStopIndex, true, true);
      if (spot.info) emitCinemaSpotlightIfChanged(spot.info);
    },
    setCinemaActiveOnly(activeOnly) {
      if (cinemaActiveOnly === activeOnly) return;
      const prevKey = cinemaMode ? resolveCinemaSpotlight(cinemaStopIndex, false, false).chosenKey : null;
      cinemaActiveOnly = activeOnly;
      cinemaStopsDirty = true;
      if (!cinemaMode) return;
      const { stops } = buildCinemaStops();
      const preservedIdx = prevKey !== null ? stops.findIndex((s) => s.key === prevKey) : -1;
      if (preservedIdx >= 0) {
        cinemaStopIndex = preservedIdx;
      } else {
        cinemaStopIndex = 0;
        cinemaTimer = 0;
        cinemaCutNonce += 1;
      }
      const spot = resolveCinemaSpotlight(cinemaStopIndex, true, true);
      if (spot.info) emitCinemaSpotlightIfChanged(spot.info);
    },
    selectCinemaSpotlight(indexOrKey) {
      if (!cinemaMode) return;
      const { stops } = buildCinemaStops();
      if (stops.length === 0) return;
      let nextIdx = -1;
      if (typeof indexOrKey === "number") {
        nextIdx = ((indexOrKey % stops.length) + stops.length) % stops.length;
      } else {
        nextIdx = stops.findIndex((s) => s.key === indexOrKey);
      }
      if (nextIdx < 0) return;
      cinemaStopIndex = nextIdx;
      cinemaTimer = 0;
      cinemaCutNonce += 1;
      cinemaStopsDirty = true;
      const spot = resolveCinemaSpotlight(cinemaStopIndex, true, true);
      if (spot.info) emitCinemaSpotlightIfChanged(spot.info);
    },
    setActivityFog(amount) {
      skyLighting.setActivityFog(amount);
    },
    setWeather(mode) {
      const prevWeather = currentWeather;
      currentWeather = mode;
      if (mode !== prevWeather) {
        previousWeatherMode = prevWeather;
        weatherChangedAt = Date.now();
      }
      const immediate = !firstFrameNotified;
      if (immediate) {
        rainUmbrellaLevel = mode === "rain" ? 1 : 0;
        snowWeatherLevel = mode === "snow" ? 1 : 0;
      }
      skyLighting.setWeather(mode);
      meadow.setWeather(mode, immediate);
      christmasDecor.setWeather(mode);
      markShadowDirty(2);
      director.setWeather(mode);
      fishing.setFrozenWater(mode === "snow");
      setRainAmbience(mode === "rain");
      updateBgmEnvironment(skyLighting.nightFactor, mode);
    },
    triggerRainbow(durationSec = 16) {
      rainbowLookTimer = Math.max(rainbowLookTimer, durationSec);
      skyLighting.triggerRainbow(durationSec);
    },
    setAdmiralStyle(
      toneOrStyle: IdentityTone | WorldAdmiralStyle,
      hat?: WorldAdmiralHat,
      cape?: WorldAdmiralCape,
      trail?: WorldAdmiralTrail,
    ) {
      if (typeof toneOrStyle === "object") {
        playerRig.setAdmiralStyle(toneOrStyle.tone, toneOrStyle.hat);
        (playerRig as MongleActorRigS13).setCape?.(toneOrStyle.cape);
        savedAdmiralTrail = toneOrStyle.trail;
      } else {
        playerRig.setAdmiralStyle(toneOrStyle, hat ?? "admiral");
        if (cape !== undefined) {
          (playerRig as MongleActorRigS13).setCape?.(cape);
        }
        if (trail !== undefined) savedAdmiralTrail = trail;
      }
      currentAdmiralTrail = outfits.admiral?.trail && !outfits.admiral.full ? "none" : savedAdmiralTrail;
    },
    setOutfits(next) {
      outfits = next;
      currentAdmiralTrail = outfits.admiral?.trail && !outfits.admiral.full ? "none" : savedAdmiralTrail;
      playerRig.setOutfit(outfits.admiral);
      for (const { spec } of director.motions.values()) {
        const actor = actorRigs.get(spec.id);
        if (actor) applyOutfit(spec, actor.rig);
      }
    },
    setCommodoreGifts(gifts) {
      const prevGifts = currentCommodoreGifts;
      currentCommodoreGifts = { ...gifts };
      for (const m of director.motions.values()) {
        if (m.spec.role !== "commodore") continue;
        const entry = actorRigs.get(m.spec.id);
        if (!entry) continue;
        const key = m.spec.commodoreId ?? m.spec.id;
        if (outfits[`commodore:${key}`]?.full) continue;
        const prevHat = resolveWorldCommodoreGiftHat(prevGifts, key);
        const nextHat = resolveWorldCommodoreGiftHat(currentCommodoreGifts, key);
        entry.rig.setHat(nextHat);
        if (nextHat && nextHat !== prevHat && nextHat !== "none") {
          playerPosVec.set(playerCtrl.player.x, playerCtrl.player.y, playerCtrl.player.z);
          director.playEmote(m.spec.id, "cheer", playerPosVec);
          director.spawnBurst(m.x, meadow.getGroundHeight(m.x, m.z) + 1.35, m.z, 0xfde047, 14);
          playMongleChirp(4);
        }
      }
    },
    setCustomizerMode(open, focusActorId = null, centerX = 0, widthFraction = 1) {
      customizerWidthFraction = widthFraction;
      if (!open) pendingCustomizerView = undefined;
      customizerCenterX = centerX;
      customizerOpen = open;
      customizerFocusActorId = open ? focusActorId : null;
      syncPlayerVisibility();
    },
    triggerCustomizerPreviewBounce(view) {
      pendingCustomizerView = view;
      if (customizerFocusActorId) {
        const motion = director.motions.get(customizerFocusActorId);
        const trail = actorRigs.get(customizerFocusActorId)?.rig.basicTrail;
        if (motion && trail && trail !== "none" && !config.isReducedMotion()) {
          const ground = meadow.getGroundHeight(motion.x, motion.z);
          for (let k = 0; k < 8; k++) {
            director.spawnTrailSparkle(motion.x + Math.cos(k) * .42, ground + .2, motion.z + Math.sin(k) * .42,
              resolveTrailColor(trail, k)!, .86, trail !== "sakura");
          }
        }
        return;
      }
      // 색상·모자·망토·궤적 변경 시 0.95초간 기분 좋은 cheer 바운스 + happy 표정 + 볼터치 + 모자 2차 스프링 튕김 + 테마 스파클 연출
      playerEmoteKind = "cheer";
      playerEmoteTimer = 0.95;
      playerEmotePhase = 0;
      playerEmoteHop = 0.85;
      playerHatVel -= 1.65;
      const px = playerCtrl.player.x;
      const py = playerCtrl.player.y;
      const pz = playerCtrl.player.z;
      const burstTheme = currentAdmiralTrail === "none" ? "stardust" : currentAdmiralTrail;
      for (let k = 0; k < 8; k += 1) {
        const c = resolveTrailColor(burstTheme, k) ?? 0xffe57f;
        const ang = (k / 8) * Math.PI * 2;
        director.spawnTrailSparkle(
          px + Math.cos(ang) * 0.34,
          py + 0.92 + (k % 3) * 0.14,
          pz + Math.sin(ang) * 0.34,
          c,
          0.86,
          burstTheme !== "sakura",
        );
      }
    },
    setCampfireSit(sitting) {
      if (sitting) cancelFishingInternal();
      playerCtrl.setCampfireSit(sitting);
    },
    setSeat(seat) {
      if (seat) cancelFishingInternal();
      playerCtrl.setSeat(seat, {
        isWalkable: meadow.isWalkable,
        getGroundHeight: meadow.getGroundHeight,
      });
    },
    getActiveSeat() {
      return playerCtrl.getActiveSeat();
    },
    startRide(ride) {
      cancelFishingInternal();
      const started = playerCtrl.startRide(ride, {
        isWalkable: meadow.isWalkable,
        getGroundHeight: meadow.getGroundHeight,
      });
      if (started) {
        config.onActivityRideChange?.(ride.id);
        config.onActivityRideBannerChange?.(ride.getBannerText?.() ?? ride.bannerLabel ?? null);
      }
      return started;
    },
    stopRide() {
      playerCtrl.stopRide({
        isWalkable: meadow.isWalkable,
        getGroundHeight: meadow.getGroundHeight,
      });
    },
    getActiveRideId() {
      return playerCtrl.getActiveRide()?.id ?? null;
    },
    setCameraOverride(spec) {
      playerCtrl.setCameraOverride(spec);
      syncPlayerVisibility();
    },
    getCameraOverride() {
      return playerCtrl.getCameraOverride();
    },
    getRestingMonggles(filter) {
      return activityRuntime.getRestingMonggles(filter);
    },
    sendActivityCommand(activityId, command, payload) {
      activityRuntime.sendCommand(activityId, command, payload);
    },
    village: meadow.village,
    pickVillageGround: pickGroundPointAt,
    getCurrentRegionId() {
      return meadow.getRegionAt(playerCtrl.player.x, playerCtrl.player.z);
    },
    getNightFactor() {
      return skyLighting.getNightFactor();
    },
    isRainbowActive() {
      return skyLighting.isRainbowActive();
    },
    setPhotoFov(fov) {
      playerCtrl.setPhotoFov(fov);
    },
    setCompanionActors(actorIds) {
      director.setCompanionActors(actorIds);
    },
    triggerWelcomeBriefing(speech) {
      director.triggerWelcomeBriefing(playerCtrl.player.x, playerCtrl.player.z, speech);
    },
    spawnJointMissionArch(fromX, fromZ, toX, toZ, colorHex) {
      livingWorkflowFx.spawnJointMissionArch(fromX, fromZ, toX, toZ, colorHex);
    },
    setSharedTheaterArcs(arcs, nodes) {
      livingWorkflowFx.setSharedTheaterArcs(arcs, nodes);
    },
    setSupplyBoxCount: supplyCrate.setCount,
    pickExpeditionAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pickNdc.set(2 * (clientX - rect.left) / rect.width - 1, 1 - 2 * (clientY - rect.top) / rect.height);
      raycaster.setFromCamera(pickNdc, camera);
      return expeditions.pick(raycaster);
    },
    pickSupplyCrateAt(clientX, clientY) {
      if (!supplyCrate.inRange(playerCtrl.player)) return false;
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      pickNdc.set(2 * (clientX - rect.left) / rect.width - 1, 1 - 2 * (clientY - rect.top) / rect.height);
      raycaster.setFromCamera(pickNdc, camera);
      return raycaster.intersectObject(supplyCrate.root, true).length > 0;
    },
    setMailboxUnread(hasUnread) {
      meadow.setMailboxUnread(hasUnread);
    },
    pickMailboxAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      pickNdc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return false;
      const mbY = meadow.getGroundHeight(MAILBOX_POS.x, MAILBOX_POS.z) + 0.95;
      const t = (mbY - origin.y) / direction.y;
      if (t <= 0 || t > WORLD_PLAZA_PROP_PICK_MAX_DIST) return false;
      const wx = origin.x + direction.x * t;
      const wz = origin.z + direction.z * t;
      return Math.hypot(wx - MAILBOX_POS.x, wz - MAILBOX_POS.z) <= MAILBOX_POS.radius + 0.45;
    },
    setPondView(open) {
      pondViewOpen = open;
      syncPlayerVisibility();
      if (open) cancelFishingInternal();
      playerCtrl.setPondFraming(open ? STARLIGHT_POND_POS : null);
    },
    pickPondAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      pickNdc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return false;
      const py = meadow.getGroundHeight(STARLIGHT_POND_POS.x, STARLIGHT_POND_POS.z) + 0.15;
      const t = (py - origin.y) / direction.y;
      if (t <= 0 || t > WORLD_PLAZA_PROP_PICK_MAX_DIST) return false;
      const wx = origin.x + direction.x * t;
      const wz = origin.z + direction.z * t;
      return Math.hypot(wx - STARLIGHT_POND_POS.x, wz - STARLIGHT_POND_POS.z) <= STARLIGHT_POND_POS.radius + 0.45;
    },
    syncPondFish(speciesIds) {
      meadow.syncPondFish(speciesIds);
    },
    setOperationFlag(flag, targetCommodoreId) {
      if (!flag) {
        livingWorkflowFx.setOperationFlag(null);
        return;
      }
      let originX = flag.originX;
      let originZ = flag.originZ;
      let accentHex = flag.accentHex;
      if (targetCommodoreId) {
        for (const m of director.motions.values()) {
          if (m.spec.role === "commodore" && m.spec.commodoreId === targetCommodoreId) {
            if (originX === undefined) originX = m.x;
            if (originZ === undefined) originZ = m.z;
            if (accentHex === undefined) accentHex = resolveToneHex(m.spec.tone);
            const safe = meadow.resolveMovement(m.x, m.z, flag.x, flag.z, 0.55);
            m.tx = safe.x;
            m.tz = safe.z;
            m.hopBoost = Math.max(m.hopBoost, 1.15);
            director.spawnBurst(flag.x, meadow.getGroundHeight(flag.x, flag.z) + 1.1, flag.z, accentHex, 14);
            break;
          }
        }
      }
      livingWorkflowFx.setOperationFlag({
        ...flag,
        originX: originX ?? 0,
        originZ: originZ ?? -1.5,
        accentHex: accentHex ?? 0xfbbf24,
      });
    },
    triggerVillageFirework(villageId) {
      const targetVillage = villageId
        ? currentVillages.find((v) => v.id === villageId || v.commodoreId === villageId) ?? null
        : currentVillages[0] ?? null;
      const fxX = targetVillage?.x ?? 0;
      const fxZ = targetVillage?.z ?? -2.0;
      const accentHex = targetVillage ? resolveToneHex(targetVillage.tone) : 0xfbbf24;
      livingWorkflowFx.triggerVillageFirework(fxX, fxZ, accentHex);
      director.celebrateObjectiveDone(fxX, fxZ, accentHex);
      playFireworkBurst();
    },
    triggerMemoryConsolidationAura(input) {
      const commodoreId = input.commodoreId.trim();
      if (!commodoreId) return;
      const actorId = input.actorId?.trim() || `commodore:${commodoreId}`;
      const liveMotion =
        director.motions.get(actorId) ??
        director.motions.get(`commodore:${commodoreId}`) ??
        null;
      const village =
        !liveMotion
          ? currentVillages.find((v) => v.commodoreId === commodoreId || v.id === commodoreId) ?? null
          : null;
      const fallbackX = liveMotion?.x ?? village?.x ?? HALL_FRONT.x;
      const fallbackZ = liveMotion?.z ?? village?.z ?? HALL_FRONT.z + 2.2;
      livingWorkflowFx.triggerMemoryConsolidationAura({
        commodoreId,
        actorId,
        fallbackX,
        fallbackZ,
        durationSec: input.durationSec,
      });
    },
    triggerStandupCelebration(actorId, options) {
      const targetMotion = director.motions.get(actorId);
      const fxX = targetMotion?.x ?? 0;
      const fxZ = targetMotion?.z ?? -1.5;
      const accentHex = targetMotion ? resolveToneHex(targetMotion.spec.tone) : 0xfde047;
      const gy = meadow.getGroundHeight(fxX, fxZ);
      livingWorkflowFx.triggerVillageFirework(fxX, fxZ, accentHex);
      director.spawnBurst(fxX, gy + 1.5, fxZ, accentHex, options?.grand ? 28 : 18);
      director.celebrateStandupItem(actorId, options?.grand === true);
      playEmoteSparkle();
      playFireworkBurst();
      if (options?.grand) {
        director.celebrateObjectiveDone(PLAZA.warp.x, PLAZA.warp.z, 0xfde047);
        playLevelUpFanfare();
      }
    },
    syncStandupParticipants(participants, active) {
      standupActive = active;
      standupBusyActorIds.clear();
      if (active) {
        for (const p of participants) standupBusyActorIds.add(p.actorId);
      }
      activityRuntime.reconcileLeases();
      director.syncStandupParticipants(participants, active);
    },
    rallyForStandup(viewerX, viewerZ) {
      director.rallyForStandup(viewerX, viewerZ);
    },
    focusStandupActor(actor) {
      director.focusStandupActor(actor);
    },
    syncRoundtableParticipants(participants, active) {
      roundtableBusyActorIds.clear();
      if (active) {
        for (const p of participants) roundtableBusyActorIds.add(p.actorId);
        roundtableHasOuterRing = participants.length > WORLD_ROUNDTABLE_POS.stoolCount;
        // 세 명까지는 남쪽 반원을 정면에서, 만석일 때는 발언자를 맞은편 등 너머로 본다.
        // 외곽까지 물러날 때는 사령부 벽을 피해 북동쪽 광장에 카메라를 둔다.
        const speaker = participants.find(p => p.isLatestSpeaker);
        if (participants.length <= 3) roundtableTargetBearing = 2.92;
        else if (roundtableHasOuterRing || !speaker) roundtableTargetBearing = 2.3;
        else roundtableTargetBearing = speaker.seat.facingYaw + 0.26;
        if (!roundtableFocusActive) roundtableBearing = roundtableTargetBearing;
      }
      activityRuntime.reconcileLeases();
      director.syncRoundtableParticipants(participants, active);
    },
    rallyForRoundtable(participants) {
      director.rallyForRoundtable(participants);
    },
    approachRoundtable() {
      const fromSkyFlight =
        playerCtrl.isOverviewMode()
        || playerCtrl.player.flying
        || playerCtrl.player.flightAlt > 1.5
        || (playerCtrl.player.diving && lastDiveFromSky);
      if (playerCtrl.isSittingAtCampfire()) {
        playerCtrl.setCampfireSit(false);
      }
      cancelFishingInternal();
      const startedDive = playerCtrl.teleportTo(
        ROUNDTABLE_VIEWER_X,
        ROUNDTABLE_VIEWER_Z,
        meadow.getGroundHeight,
        meadow.resolveMovement,
        {
          lookAtX: WORLD_ROUNDTABLE_POS.x,
          lookAtZ: WORLD_ROUNDTABLE_POS.z,
          exactLanding: true,
          reducedMotion: config.isReducedMotion(),
        },
      );
      if (startedDive) {
        roundtableFocusActive = false;
      }
      lastDiveFromSky = startedDive ? fromSkyFlight : false;
      if (startedDive && landingPreviewActive) {
        livingWorkflowFx.setLandingPreview(null);
        landingPreviewActive = false;
      }
      director.spawnBurst(
        playerCtrl.player.x,
        meadow.getGroundHeight(playerCtrl.player.x, playerCtrl.player.z) + 1.0,
        playerCtrl.player.z,
        0x38bdf8,
        14,
      );
      prevPlayerX = playerCtrl.player.x;
      prevPlayerZ = playerCtrl.player.z;
      return startedDive;
    },
    focusRoundtablePavilion() {
      if (playerCtrl.isOverviewMode()) {
        playerCtrl.setOverviewMode(false);
      }
      if (playerCtrl.isSittingAtCampfire()) {
        playerCtrl.setCampfireSit(false);
      }
      cancelFishingInternal();
      const distToViewer = Math.hypot(
        playerCtrl.player.x - ROUNDTABLE_VIEWER_X,
        playerCtrl.player.z - ROUNDTABLE_VIEWER_Z,
      );
      if (distToViewer > 0.75 || playerCtrl.player.flying || playerCtrl.player.flightAlt > 0.5) {
        playerCtrl.teleportTo(
          ROUNDTABLE_VIEWER_X,
          ROUNDTABLE_VIEWER_Z,
          meadow.getGroundHeight,
          meadow.resolveMovement,
          {
            lookAtX: WORLD_ROUNDTABLE_POS.x,
            lookAtZ: WORLD_ROUNDTABLE_POS.z,
            exactLanding: true,
            reducedMotion: config.isReducedMotion(),
          },
        );
        prevPlayerX = playerCtrl.player.x;
        prevPlayerZ = playerCtrl.player.z;
      }
      roundtableFocusActive = true;
    },
    releaseRoundtableFocus() {
      roundtableFocusActive = false;
    },
    triggerRoundtableSpeak(actorId, mentionedActorIds) {
      director.triggerRoundtableSpeak(actorId, mentionedActorIds);
    },
    triggerRoundtableDirectiveReaction(participantActorIds, mentionedActorIds) {
      director.triggerRoundtableDirectiveReaction(participantActorIds, mentionedActorIds);
    },
    ringParadeBell(rallySpeech, options) {
      meadow.ringParadeBell();
      playParadeBell();
      director.spawnBurst(PARADE_BELL_POS.x, 2.35, PARADE_BELL_POS.z, 0xfde047, 22);
      if (options?.skipRally) return 0;
      return director.triggerParadeBellRally(PARADE_BELL_POS.x, PARADE_BELL_POS.z, rallySpeech);
    },
    startFishing() {
      if (
        currentLifecycle !== "open"
        || playerCtrl.isOverviewMode()
        || playerCtrl.player.flying
        || playerCtrl.player.diving
        || playerCtrl.isSittingAtCampfire()
        || pondViewOpen
      ) {
        return false;
      }
      const gy = Math.max(0.05, meadow.getGroundHeight(playerCtrl.player.x, playerCtrl.player.z));
      const nearBlossom =
        currentWeather === "sakura"
        || currentVillages.some(
          (v) => v.biome === "sakura" && Math.hypot(playerCtrl.player.x - v.x, playerCtrl.player.z - v.z) <= v.radius + 12,
        );
      const spotZone: "central" | "east" | "west" =
        playerCtrl.player.x >= 10 ? "east" : playerCtrl.player.x <= -12 ? "west" : "central";
      const env: FishingEnvContext = {
        timeMode: currentTimeMode,
        nightFactor: skyLighting.getNightFactor(),
        weather: currentWeather,
        nearBlossom,
        spotZone,
      };
      const started = fishing.startCast(playerCtrl.player.x, playerCtrl.player.z, playerCtrl.player.yaw, gy, env);
      if (started) {
        notifyFishingPhase("waiting");
      }
      return started;
    },
    reelFishing(commodoreNames) {
      const nightFactor = skyLighting.getNightFactor();
      const nearBlossom =
        currentWeather === "sakura"
        || currentVillages.some(
          (v) => v.biome === "sakura" && Math.hypot(playerCtrl.player.x - v.x, playerCtrl.player.z - v.z) <= v.radius + 12,
        );
      const spotZone: "central" | "east" | "west" =
        playerCtrl.player.x >= 10 ? "east" : playerCtrl.player.x <= -12 ? "west" : "central";
      const env: FishingEnvContext = {
        timeMode: currentTimeMode,
        nightFactor,
        weather: currentWeather,
        nearBlossom,
        spotZone,
      };
      const res = fishing.reelIn(nightFactor > 0.45, commodoreNames, env);
      if (res.outcome === "caught") {
        playFishingCatch(res.fish.rarity);
        playerEmoteKind = "cheer";
        playerEmoteTimer = 1.65;
        playerEmotePhase = 0;
        playerEmoteHop = 0.72;
        playerHatVel -= 1.25;
        director.spawnBurst(playerCtrl.player.x, playerCtrl.player.y + 1.35, playerCtrl.player.z, res.fish.colorHex, 16);
        if (activeCoFishingIds.size > 0) {
          playerPosVec.set(playerCtrl.player.x, playerCtrl.player.y, playerCtrl.player.z);
          const cheerLine = isEnglishDoc() ? "What a catch, Admiral!" : "제독님! 대어예요!";
          for (const cid of activeCoFishingIds) {
            director.playEmote(cid, "cheer", playerPosVec);
            director.applySpeech(cid, cheerLine);
          }
        }
        notifyFishingPhase("caught");
      } else if (res.outcome === "missed") {
        notifyFishingPhase("idle");
      }
      return res;
    },
    cancelFishing() {
      cancelFishingInternal();
    },
    triggerPhotoGroupPose() {
      director.triggerPhotoGroupPose(camera.position.x, camera.position.z);
      playerEmoteKind = "cheer";
      playerEmoteTimer = 2.6;
      playerEmotePhase = 0;
      playerEmoteHop = 0.72;
      playerHatVel -= 1.25;
      playEmoteSparkle("cheer");
    },
    triggerAdmiralEmote(emote) {
      if (admiralTrickScheduler.interruptForUserControl()) {
        emitAdmiralTrickStatus();
      }
      const px = playerCtrl.player.x;
      const py = playerCtrl.player.y;
      const pz = playerCtrl.player.z;
      playEmoteSparkle(emote);
      if (emote === "sit") {
        cancelFishingInternal();
        playerCtrl.setCampfireSit(true);
        director.triggerAdmiralEmoteReaction(px, pz, "sit");
        return;
      }
      if (emote === "stardust") {
        playerEmoteKind = "cheer";
        playerEmoteTimer = 1.9;
        playerEmotePhase = 0;
        playerEmoteHop = 0.85;
        playerHatVel -= 1.5;
        director.spawnBurst(px, py + 1.35, pz, 0xfde047, 22);
        const burstTheme = currentAdmiralTrail === "none" ? "stardust" : currentAdmiralTrail;
        for (let k = 0; k < 14; k += 1) {
          const ang = (k / 14) * Math.PI * 2;
          const col = resolveTrailColor(burstTheme, k) ?? 0xfde047;
          director.spawnTrailSparkle(
            px + Math.cos(ang) * 0.65,
            py + 1.05 + (k % 3) * 0.22,
            pz + Math.sin(ang) * 0.65,
            col,
            0.95,
            true,
          );
        }
        director.triggerAdmiralEmoteReaction(px, pz, "stardust");
        return;
      }
      playerEmoteKind = emote === "wave"
        ? "wave"
        : emote === "clap"
          ? "clap"
          : emote === "twirl"
            ? "twirl"
            : "cheer";
      playerEmoteTimer = emote === "twirl" ? 1.55 : 1.9;
      playerEmotePhase = 0;
      playerEmoteHop = emote === "twirl" ? 1.15 : emote === "clap" ? 0.55 : 0.85;
      if (emote === "twirl") {
        playerHatVel -= 1.8;
      }
      director.triggerAdmiralEmoteReaction(px, pz, emote);
    },
    captureFrame() {
      if (!firstFrameNotified || disposed || contextLost || rendererDisposedForContextLoss) return null;
      try {
        const source = renderer.domElement;
        const scale = Math.min(1, (source.clientWidth || source.width) / source.width);
        const frame = document.createElement("canvas");
        frame.width = Math.max(1, Math.round(source.width * scale));
        frame.height = Math.max(1, Math.round(source.height * scale));
        const context = frame.getContext("2d");
        if (!context) return null;
        if (lastRenderStats.bloomEnabled && bloomPipeline) bloomPipeline.composer.render();
        else renderer.render(scene, camera);
        context.drawImage(source, 0, 0, frame.width, frame.height);
        return frame;
      } catch {
        return null;
      }
    },
    photoMissions: () => framedSubjects(camera, meadow.getGroundHeight),
    captureSnapshotDataUrl() {
      if (disposed || contextLost || rendererDisposedForContextLoss) return null;
      try {
        syncViewProjAndDecorFrustum();
        if (lastRenderStats.bloomEnabled && bloomPipeline) {
          bloomPipeline.composer.render();
        } else {
          renderer.render(scene, camera);
        }
        return renderer.domElement.toDataURL("image/png");
      } catch {
        return null;
      }
    },
    rallyAllToPlaza() {
      director.rallyAllToPlaza();
      playRallyHorn();
    },
    launchSkyLanternFestival() {
      director.launchSkyLanternFestival(playerCtrl.player.x, playerCtrl.player.z, 28);
      for (let i = 0; i < Math.min(3, currentVillages.length); i += 1) {
        const v = currentVillages[i]!;
        director.spawnCourierArc(PLAZA.warp.x, PLAZA.warp.z, v.x, v.z, 0xfbbf24);
      }
      playMongleChirp(5);
    },
    playPlayerEmote(emote) {
      if (admiralTrickScheduler.interruptForUserControl()) {
        emitAdmiralTrickStatus();
      }
      playerEmoteKind = emote === "wave" ? "wave" : emote === "cheer" ? "cheer" : "spin";
      playerEmoteTimer = 1.8;
      playerEmotePhase = 0;
      playerEmoteHop = emote === "jump" ? 1.15 : 0.72;
      playerPosVec.set(playerCtrl.player.x, playerCtrl.player.y, playerCtrl.player.z);
      director.reactToPlayerEmote(emote, playerPosVec);
      playMongleChirp(emote === "cheer" ? 3 : emote === "jump" ? 5 : 0);
    },
    setDistrictHighlight(hovered, selected) {
      currentHoveredDistrict = hovered;
      meadow.setHoveredDistrict(hovered?.theaterId ?? hovered?.id ?? null);
      meadow.setDistrictHighlight(hovered, selected);
    },
    setHoveredTrophyVillage(village) {
      currentHoveredTrophyVillage = village;
    },
    setHoveredActor(actorId) {
      hoveredActorId = actorId;
    },
    setPlayerHovered(hovered) {
      playerHovered = hovered;
    },
    setDispatchFlags(flags) {
      meadow.setDispatchFlags(flags);
    },
    setDistrictNotePins(pins) {
      meadow.setDistrictNotePins(pins);
    },
    triggerLevelUpCelebration(x, z, tone) {
      let colorHex = 0xfbbf24;
      if (tone) {
        const rgb = PLUSH_VIVID_TONES[tone];
        colorHex = (Math.round(rgb[0] * 255) << 16)
          | (Math.round(rgb[1] * 255) << 8)
          | Math.round(rgb[2] * 255);
      }
      director.spawnLevelUpCelebration(x, z, colorHex);
      rainbowLookTimer = Math.max(rainbowLookTimer, 14);
      skyLighting.triggerRainbow(14);
    },
    setQuestBoardAlert(urgentCount) {
      meadow.setQuestBoardAlert(urgentCount);
    },
    focusDistrict(district) {
      districtFocusActive = district !== null;
      syncPlayerVisibility();
      if (district) {
        playerCtrl.focusDistrict(district.x, district.z, district.radius, meadow.getGroundHeight, {
          rotationY: district.rotationY,
          tier: district.tier,
        });
      } else {
        playerCtrl.clearDistrictFocus();
      }
    },
    spawnCourierBetweenVillages(fromVillage, toVillage) {
      const rgb = PLUSH_VIVID_TONES[fromVillage.tone];
      const colorHex = (Math.round(rgb[0] * 255) << 16)
        | (Math.round(rgb[1] * 255) << 8)
        | Math.round(rgb[2] * 255);
      director.spawnCourierArc(fromVillage.x, fromVillage.z, toVillage.x, toVillage.z, colorHex);
    },
    spawnCourierBetweenActors(fromActorId, targetName) {
      const trimmedTarget = targetName.trim().toLowerCase();
      if (!trimmedTarget) return;

      const fromMotion = director.motions.get(fromActorId);
      let fromX = fromMotion?.x ?? 0;
      let fromZ = fromMotion?.z ?? 0;
      let colorHex = 0x38bdf8;
      if (fromMotion) {
        const rgb = PLUSH_VIVID_TONES[fromMotion.spec.tone];
        colorHex = (Math.round(rgb[0] * 255) << 16)
          | (Math.round(rgb[1] * 255) << 8)
          | Math.round(rgb[2] * 255);
      }

      // 수신 대상 액터 또는 마을 좌표 탐색
      let toX: number | null = null;
      let toZ: number | null = null;
      for (const m of director.motions.values()) {
        if (m.spec.id === fromActorId) continue;
        const lower = m.spec.name.toLowerCase();
        if (lower === trimmedTarget || lower.includes(trimmedTarget) || trimmedTarget.includes(lower)) {
          toX = m.x;
          toZ = m.z;
          break;
        }
      }
      if (toX === null || toZ === null) {
        for (const v of currentVillages) {
          const lower = v.label.toLowerCase();
          if (lower === trimmedTarget || lower.includes(trimmedTarget) || trimmedTarget.includes(lower)) {
            toX = v.x;
            toZ = v.z;
            break;
          }
        }
      }
      if (toX === null || toZ === null) return;
      director.spawnCourierArc(fromX, fromZ, toX, toZ, colorHex);
    },
    runChoreography(cmd) {
      return director.handleCommand(cmd);
    },
    isActorSettled(actorId) {
      const actor = director.motions.get(actorId);
      return !!actor && !actor.moving && offDutyOnGround(actor);
    },
    playEmote(actorId, emote) {
      playerPosVec.set(playerCtrl.player.x, playerCtrl.player.y, playerCtrl.player.z);
      director.playEmote(actorId, emote, playerPosVec);
    },
    triggerCommandReaction(actorId, kind, options) {
      return director.triggerCommandReaction(actorId, kind, options);
    },
    approachActor(actorId, options) {
      const targetMotion = director.motions.get(actorId);
      if (!targetMotion) return false;
      if (admiralTrickScheduler.interruptForUserControl()) {
        emitAdmiralTrickStatus();
      }
      const fromSkyFlight =
        playerCtrl.isOverviewMode()
        || playerCtrl.player.flying
        || (playerCtrl.player.diving && lastDiveFromSky);
      const startedDive = playerCtrl.approachPoint(
        targetMotion.x,
        targetMotion.z,
        meadow.getGroundHeight,
        meadow.resolveMovement,
        { animate: options?.animate ?? true, reducedMotion: config.isReducedMotion() },
      );
      if (startedDive) {
        lastDiveFromSky = fromSkyFlight;
        if (landingPreviewActive) {
          livingWorkflowFx.setLandingPreview(null);
          landingPreviewActive = false;
        }
      }
      director.spawnBurst(
        playerCtrl.player.x,
        meadow.getGroundHeight(playerCtrl.player.x, playerCtrl.player.z) + 0.9,
        playerCtrl.player.z,
        0x38bdf8,
        12,
      );
      return startedDive;
    },
    teleport(x, z, options) {
      if (admiralTrickScheduler.interruptForUserControl()) {
        emitAdmiralTrickStatus();
      }
      const fromSkyFlight =
        playerCtrl.isOverviewMode()
        || playerCtrl.player.flying
        || (playerCtrl.player.diving && lastDiveFromSky);
      const startedDive = playerCtrl.teleportTo(x, z, meadow.getGroundHeight, meadow.resolveMovement, {
        ...options,
        reducedMotion: options?.reducedMotion ?? config.isReducedMotion(),
      });
      lastDiveFromSky = startedDive ? fromSkyFlight : false;
      if (startedDive && landingPreviewActive) {
        livingWorkflowFx.setLandingPreview(null);
        landingPreviewActive = false;
      }
      director.spawnBurst(
        playerCtrl.player.x,
        meadow.getGroundHeight(playerCtrl.player.x, playerCtrl.player.z) + 1.0,
        playerCtrl.player.z,
        0x38bdf8,
        14,
      );
      return startedDive;
    },
    teleportToVillage(village) {
      if (admiralTrickScheduler.interruptForUserControl()) {
        emitAdmiralTrickStatus();
      }
      const fromSkyFlight =
        playerCtrl.isOverviewMode()
        || playerCtrl.player.flying
        || playerCtrl.player.flightAlt > 1.5
        || (playerCtrl.player.diving && lastDiveFromSky);
      const startedDive = playerCtrl.teleportTo(village.x, village.z, meadow.getGroundHeight, meadow.resolveMovement, {
        lookAtX: village.x,
        lookAtZ: village.z,
        reducedMotion: config.isReducedMotion(),
      });
      lastDiveFromSky = startedDive ? fromSkyFlight : false;
      if (startedDive && landingPreviewActive) {
        livingWorkflowFx.setLandingPreview(null);
        landingPreviewActive = false;
      }
      director.spawnBurst(
        playerCtrl.player.x,
        meadow.getGroundHeight(playerCtrl.player.x, playerCtrl.player.z) + 1.0,
        playerCtrl.player.z,
        0x38bdf8,
        14,
      );
      return startedDive;
    },
    spawnAtVillage(village) {
      if (!bootSnapshotReady) {
        pendingBootSpawnVillage = village;
        return;
      }
      applySpawnAtVillageImmediate(village);
    },
    diveToPoint(landing) {
      if (admiralTrickScheduler.interruptForUserControl()) {
        emitAdmiralTrickStatus();
      }
      lastDiveFromSky = playerCtrl.isOverviewMode() || playerCtrl.player.flying || playerCtrl.player.flightAlt > 1.5;
      if (landingPreviewActive) {
        livingWorkflowFx.setLandingPreview(null);
        landingPreviewActive = false;
      }
      const alpine = meadow.getRegionAt(landing.x, landing.z) === "alpine";
      playerCtrl.startMeteorDive(landing, meadow.getGroundHeight, alpine ? meadow.raycastGround : undefined);
      director.spawnBurst(
        playerCtrl.player.x,
        playerCtrl.player.y + 0.55,
        playerCtrl.player.z,
        0xfde047,
        10,
      );
    },
    setLandingPreview(pick) {
      landingPreviewActive = pick !== null;
      livingWorkflowFx.setLandingPreview(pick ? {
        x: pick.landing.x, y: pick.landing.endGy, z: pick.landing.z,
        guideFrom: pick.guideFrom,
        scale: pick.district ? 1.15 : pick.village ? 1.35 : 1,
      } : null);
    },
    pushSpeech(actorId, text) {
      director.applySpeech(actorId, text);
    },
    setAdmiralLiveState(state) {
      admiralRuntimeState = state;
      if (!state.enabled || state.suppressIdleTricks) {
        if (
          admiralTrickScheduler.step({
            dtSec: 0,
            enabled: state.enabled,
            suppressed: state.suppressIdleTricks,
            userControlActive: playerCtrl.hasActiveMovementInput() || playerEmoteTimer > 0,
            reducedMotion: config.isReducedMotion(),
          })
        ) {
          emitAdmiralTrickStatus();
        }
      }
    },
    triggerAdmiralDelegationBeam(commodoreId, kind = "delegate") {
      if (!commodoreId) return false;
      let targetX: number | null = null;
      let targetZ: number | null = null;
      for (let i = 0; i < currentVillages.length; i += 1) {
        const v = currentVillages[i]!;
        if (v.commodoreId === commodoreId) {
          targetX = v.x;
          targetZ = v.z;
          break;
        }
      }
      if (targetX === null || targetZ === null) {
        for (const m of director.motions.values()) {
          if (m.spec.commodoreId === commodoreId && m.spec.role === "commodore") {
            targetX = m.x;
            targetZ = m.z;
            break;
          }
        }
      }
      if (targetX === null || targetZ === null) return false;

      const playerPoint = {
        x: playerCtrl.player.x,
        y: playerCtrl.player.y + 1.25,
        z: playerCtrl.player.z,
      };
      const targetPoint = {
        x: targetX,
        y: Math.max(-0.05, meadow.getGroundHeight(targetX, targetZ)) + 2.4,
        z: targetZ,
      };
      const fromPoint = kind === "delegate" ? playerPoint : targetPoint;
      const toPoint = kind === "delegate" ? targetPoint : playerPoint;
      livingWorkflowFx.spawnAdmiralDelegationBeam(fromPoint, toPoint, kind);
      const burstHex = kind === "report" ? 0x34d399 : kind === "ask" ? 0xf59e0b : 0xfde047;
      director.spawnBurst(fromPoint.x, fromPoint.y, fromPoint.z, burstHex, 10);
      return true;
    },
    triggerAdmiralIdleTrick(trick) {
      if (!WORLD_ADMIRAL_IDLE_TRICKS.includes(trick)) return false;
      const allowed =
        admiralRuntimeState.enabled
        && !admiralRuntimeState.suppressIdleTricks
        && !playerCtrl.isSittingAtCampfire()
        && !playerCtrl.isOverviewMode()
        && !playerCtrl.player.flying
        && !playerCtrl.player.diving
        && fishing.getPhase() === "idle"
        && !customizerOpen
        && !pondViewOpen
        && !cinemaMode
        && currentLifecycle === "open"
        && !playerCtrl.hasActiveMovementInput()
        && playerEmoteTimer <= 0;
      const started = admiralTrickScheduler.triggerManual(trick, allowed);
      if (started) {
        emitAdmiralTrickStatus();
      }
      return started;
    },
    pickPlayerAt(clientX, clientY) {
      if (
        !playerRig.group.visible
        || currentLifecycle !== "open"
        || customizerOpen
        || pondViewOpen
        || cinemaMode
      ) {
        return false;
      }
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      if (playerHitVisible && Math.hypot(mx - playerHitX, my - playerHitY) <= playerHitRadius) {
        return true;
      }
      // 리사이즈·카메라 스냅 직후 첫 프레임 전 호출을 위한 실시간 투영 폴백
      tempPos.set(
        playerCtrl.player.x,
        playerCtrl.player.y + 0.72,
        playerCtrl.player.z,
      );
      if (!projectPointInto(tempPos, viewProj, rect.width, rect.height, projPlayerBody)) {
        return false;
      }
      if (projPlayerBody.w >= MAX_PLAYER_LABEL_DIST) return false;
      const fallbackRadius = Math.max(28, Math.min(72, 380 / projPlayerBody.w));
      return Math.hypot(mx - projPlayerBody.x, my - projPlayerBody.y) <= fallbackRadius;
    },
    getPlayerScreenSpot() {
      if (
        disposed
        || !firstFrameNotified
        || currentLifecycle === "closed"
        || currentLifecycle === "suspended"
      ) {
        return { spot: null, sceneHidden: false };
      }
      const hiddenByScene =
        pondViewOpen
        || districtFocusActive
        || (customizerOpen && customizerFocusActorId !== null)
        || cinemaMode
        || playerCtrl.isOverviewMode();
      if (hiddenByScene) {
        return { spot: null, sceneHidden: true };
      }
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return { spot: null, sceneHidden: false };
      }
      syncViewProjAndDecorFrustum();
      const footY = hasPlayerFootY ? lastPlayerFootY : playerCtrl.player.y;
      tempPos.set(playerCtrl.player.x, footY, playerCtrl.player.z);
      if (
        !projectPointInto(tempPos, viewProj, rect.width, rect.height, projPlayerFoot)
        || projPlayerFoot.w >= MAX_PLAYER_LABEL_DIST
        || !isInsideViewport(projPlayerFoot.x, projPlayerFoot.y, rect.width, rect.height)
      ) {
        return { spot: null, sceneHidden: currentLifecycle === "open" };
      }
      tempPos.set(playerCtrl.player.x, footY + PLAYER_ADMIRAL_WORLD_HEIGHT, playerCtrl.player.z);
      if (!projectPointInto(tempPos, viewProj, rect.width, rect.height, projPlayerCrown)) {
        return { spot: null, sceneHidden: currentLifecycle === "open" };
      }
      return {
        spot: {
          x: rect.left + projPlayerFoot.x,
          y: rect.top + projPlayerFoot.y,
          size: Math.max(20, projPlayerFoot.y - projPlayerCrown.y),
        },
        sceneHidden: false,
      };
    },
    setAdmiralHandoffHidden(hidden) {
      if (admiralHandoffHidden === hidden) return;
      admiralHandoffHidden = hidden;
      syncPlayerVisibility();
      if (hidden) {
        playerHitVisible = false;
      }
      // 이미 그린 캔버스가 다음 프레임까지 남지 않게, 예약된 한 장을 지금 그린다.
      // 오라와 이름표도 본체와 동시에 바뀌어야 하므로 일반 프레임 경로를 쓴다.
      if (rafId !== 0 && shouldRunLoop()) {
        cancelAnimationFrame(rafId);
        lastRenderNow = -1_000;
        tick(performance.now());
      }
    },
    pickActorAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      let bestId: string | null = null;
      let bestDist = Infinity;
      for (let i = 0; i < framePositions.actorCount; i += 1) {
        const lbl = actorPosPool[i]!;
        if (!lbl.visible) continue;
        if (Math.hypot(mx - lbl.hitX, my - lbl.hitY) <= lbl.hitRadius && lbl.distance < bestDist) {
          bestDist = lbl.distance;
          bestId = lbl.actorId;
        }
      }
      return bestId;
    },
    pickDistrictAt(clientX, clientY) {
      if (currentVillages.length === 0) return null;
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      pickNdc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pickNdc, camera);
      const meshHit = meadow.raycastDistrict(raycaster);
      if (meshHit) return meshHit;

      const { origin, direction } = raycaster.ray;

      // 3D 레이-실린더(캡 포함) 피킹: Tier 4~5 대형 건물 지붕·시계탑 상단 클릭까지 정확히 판정 (0-GC)
      const aXz = direction.x * direction.x + direction.z * direction.z;
      const hasDirY = Math.abs(direction.y) >= 1e-5;
      let best: WorldDistrictSpec | null = null;
      let bestT = WORLD_DISTRICT_PICK_MAX_DIST;

      for (let vi = 0; vi < currentVillages.length; vi += 1) {
        const v = currentVillages[vi]!;
        // 마을 바운딩 실린더 사전 필터링
        const vFx = origin.x - v.x;
        const vFz = origin.z - v.z;
        const vRad = v.radius + 6.0;
        if (aXz > 1e-6) {
          const vb = vFx * direction.x + vFz * direction.z;
          const vc = vFx * vFx + vFz * vFz - vRad * vRad;
          if (vc > 0 && vb > 0) continue;
          const vDisc = vb * vb - aXz * vc;
          if (vDisc < 0) continue;
        } else if (vFx * vFx + vFz * vFz > vRad * vRad) {
          continue;
        }

        for (let di = 0; di < v.districts.length; di += 1) {
          const d = v.districts[di]!;
          const gy = meadow.getGroundHeight(d.x, d.z);
          const minY = gy - 0.35;
          const maxY = gy + (d.tier >= 5 ? 6.8 : d.tier >= 4 ? 5.2 : 3.6);
          const hitRadius = d.radius + 0.55;

          let tXzEnter = 0.1;
          let tXzExit = bestT;
          const fx = origin.x - d.x;
          const fz = origin.z - d.z;
          if (aXz > 1e-6) {
            const b = fx * direction.x + fz * direction.z;
            const c = fx * fx + fz * fz - hitRadius * hitRadius;
            const disc = b * b - aXz * c;
            if (disc < 0) continue;
            const sqrtDisc = Math.sqrt(disc);
            tXzEnter = (-b - sqrtDisc) / aXz;
            tXzExit = (-b + sqrtDisc) / aXz;
            if (tXzExit <= 0.1 || tXzEnter >= bestT) continue;
          } else if (fx * fx + fz * fz > hitRadius * hitRadius) {
            continue;
          }

          let tYEnter = 0.1;
          let tYExit = bestT;
          if (hasDirY) {
            const ty1 = (minY - origin.y) / direction.y;
            const ty2 = (maxY - origin.y) / direction.y;
            tYEnter = ty1 < ty2 ? ty1 : ty2;
            tYExit = ty1 < ty2 ? ty2 : ty1;
          } else if (origin.y < minY || origin.y > maxY) {
            continue;
          }

          const tLo = Math.max(0.1, tXzEnter, tYEnter);
          const tHi = Math.min(bestT, tXzExit, tYExit);
          if (tLo <= tHi && tLo < bestT) {
            bestT = tLo;
            best = d;
          }
        }
      }
      return best;
    },
    pickVillageAt(clientX, clientY) {
      if (currentVillages.length === 0) return null;
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      pickNdc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return null;

      const t0 = (0.46 - origin.y) / direction.y;
      if (t0 <= 0 || t0 > WORLD_GROUND_PICK_MAX_DIST) return null;
      const wx = origin.x + direction.x * t0;
      const wz = origin.z + direction.z * t0;

      let best: WorldVillageSpec | null = null;
      let bestDist = Infinity;
      for (let vi = 0; vi < currentVillages.length; vi += 1) {
        const v = currentVillages[vi]!;
        const vd = Math.hypot(wx - v.x, wz - v.z);
        if (vd <= v.radius + 1.5 && vd < bestDist) {
          bestDist = vd;
          best = v;
        }
      }
      return best;
    },
    landingViewChanged() {
      // 호버의 작은 상하 흔들림은 무시하되 휠 줌·회전·화각 변화는 실제 카메라를 따라간다.
      return Math.hypot(camera.position.x - landingEye.x, camera.position.z - landingEye.z) > 0.05
        || Math.abs(camera.position.y - landingEye.y) > 1
        || camera.quaternion.angleTo(landingRotation) > 0.002
        || !camera.projectionMatrix.equals(landingProjection);
    },
    pickFlightLandingAt(clientX, clientY) {
      landingEye.copy(camera.position);
      landingRotation.copy(camera.quaternion);
      landingProjection.copy(camera.projectionMatrix);
      // 마을과 건물이 겹치면 기존 클릭 순서를 따른다. 표시와 급강하가 보정까지 끝난 한 지점을 쓴다.
      const village = this.pickVillageAt(clientX, clientY);
      const district = village ? null : this.pickDistrictAt(clientX, clientY);
      const place = village ?? district;
      const hit = place ? null : pickGroundPointAt(clientX, clientY);
      const target = place ?? hit;
      if (!target) return null;
      let landing = playerCtrl.resolveDiveTarget(
        target.x, target.z, meadow.getGroundHeight, meadow.resolveMovement,
        place ? { lookAtX: place.x, lookAtZ: place.z } : undefined,
      );
      if (!meadow.isWalkable(landing.x, landing.z, 0.52)) {
        const safe = hit ? nearbyLanding(hit) : meadow.getNavGrid().snapToOpen(landing.x, landing.z, false);
        if (!safe) return null;
        landing = playerCtrl.resolveDiveTarget(safe.x, safe.z, meadow.getGroundHeight, meadow.resolveMovement, {
          exactLanding: true, lookAtX: place?.x, lookAtZ: place?.z,
        });
        if (!meadow.isWalkable(landing.x, landing.z, 0.52)) return null;
      }
      // 안전 보정으로 커서가 링 바깥에 남으면 처음 짚은 면에서 링까지 안내한다.
      landingSample.set(landing.x, landing.endGy, landing.z);
      const guideFrom = hit && groundRaycaster.ray.distanceSqToPoint(landingSample) > 3.2 ** 2 ? hit : null;
      return { village, district, landing, guideFrom };
    },
    pickNoticeBoardAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;

      // 1. 3D 게시판 상단 푯말/본체 화면 투영 근접 피킹
      if (hitsFacility(mx, my, WORLD_NOTICE_BOARD_POS, 2.75, 7.8, 34, 56)) return true;

      // 2. Zero-Mesh 지면 평면 교차 피킹
      pickNdc.set(
        (mx / rect.width) * 2 - 1,
        -(my / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return false;

      const nbY = meadow.getGroundHeight(WORLD_NOTICE_BOARD_POS.x, WORLD_NOTICE_BOARD_POS.z) + 1.1;
      const t = (nbY - origin.y) / direction.y;
      if (t <= 0 || t > WORLD_LANDMARK_PICK_MAX_DIST) return false;
      const wx = origin.x + direction.x * t;
      const wz = origin.z + direction.z * t;
      return Math.hypot(wx - WORLD_NOTICE_BOARD_POS.x, wz - WORLD_NOTICE_BOARD_POS.z) <= WORLD_NOTICE_BOARD_POS.radius + 0.4;
    },
    pickGuildHallAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;

      if (hitsFacility(mx, my, WORLD_GUILD_HALL_POS, NAVAL_BASE_ENABLED ? 2.85 : 5.75, 10.5, 42, 64)) return true;

      pickNdc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return false;
      const ghY = meadow.getGroundHeight(WORLD_GUILD_HALL_POS.x, WORLD_GUILD_HALL_POS.z) + 1.8;
      const t = (ghY - origin.y) / direction.y;
      if (t <= 0 || t > WORLD_LANDMARK_PICK_MAX_DIST) return false;
      const wx = origin.x + direction.x * t;
      const wz = origin.z + direction.z * t;
      return Math.hypot(wx - WORLD_GUILD_HALL_POS.x, wz - WORLD_GUILD_HALL_POS.z) <= WORLD_GUILD_HALL_POS.radius;
    },
    pickRoundtableAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;

      if (hitsFacility(mx, my, WORLD_ROUNDTABLE_POS, 3.45, 11.5, 34, 56)) return true;

      pickNdc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return false;
      const rtY = meadow.getGroundHeight(WORLD_ROUNDTABLE_POS.x, WORLD_ROUNDTABLE_POS.z) + 1.1;
      const t = (rtY - origin.y) / direction.y;
      if (t <= 0 || t > WORLD_LANDMARK_PICK_MAX_DIST) return false;
      const wx = origin.x + direction.x * t;
      const wz = origin.z + direction.z * t;
      return Math.hypot(wx - WORLD_ROUNDTABLE_POS.x, wz - WORLD_ROUNDTABLE_POS.z) <= WORLD_ROUNDTABLE_POS.radius;
    },
    pickWindmillAt(clientX, clientY) {
      if (currentVillages.length === 0) return null;
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;

      pickNdc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return null;

      let bestVillage: WorldVillageSpec | null = null;
      let bestDist = 1.85;
      for (let i = 0; i < currentVillages.length; i += 1) {
        const v = currentVillages[i]!;
        if ((v.routineTotalCount ?? v.routineCount) <= 0) continue;
        const pos = computeVillageWindmillPos(v);
        const groundY = meadow.getGroundHeight(pos.x, pos.z);
        if (groundY < 0.05) continue;
        const wmY = groundY + 1.55;
        const t = (wmY - origin.y) / direction.y;
        if (t <= 0 || t > WORLD_LANDMARK_PICK_MAX_DIST) continue;
        const wx = origin.x + direction.x * t;
        const wz = origin.z + direction.z * t;
        const dist = Math.hypot(wx - pos.x, wz - pos.z);
        if (dist <= bestDist) {
          bestDist = dist;
          bestVillage = v;
        }
      }
      return bestVillage;
    },
    pickTrophyStatueAt(clientX, clientY) {
      if (currentVillages.length === 0) return null;
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;

      pickNdc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return null;

      let bestVillage: WorldVillageSpec | null = null;
      let bestDist = 1.65;
      for (let i = 0; i < currentVillages.length; i += 1) {
        const v = currentVillages[i]!;
        const hasContent =
          v.completedObjectiveCount > 0
          || (v.openFollowupCount ?? 0) > 0
          || (v.deliverablePrCount ?? 0) > 0
          || (v.deliverableEvidenceCount ?? 0) > 0;
        if (!hasContent) continue;
        const mounted = meadow.getVillageTrophyStatuePos(v.id);
        const pos = mounted ?? (() => {
          const p2 = computeVillageTrophyStatuePos(v);
          return { x: p2.x, y: meadow.getGroundHeight(p2.x, p2.z), z: p2.z };
        })();
        if (pos.y < 0.05) continue;
        const hitY = pos.y + 1.3;
        const t = (hitY - origin.y) / direction.y;
        if (t <= 0 || t > WORLD_TROPHY_PICK_MAX_DIST) continue;
        const wx = origin.x + direction.x * t;
        const wz = origin.z + direction.z * t;
        const dist = Math.hypot(wx - pos.x, wz - pos.z);
        if (dist <= bestDist) {
          bestDist = dist;
          bestVillage = v;
        }
      }
      return bestVillage;
    },
    getVillageTrophyStatuePos(villageId) {
      return meadow.getVillageTrophyStatuePos(villageId);
    },
    pickCampfireBenchAt(clientX, clientY) {
      const rect = config.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;

      if (!playerCtrl.isOverviewMode() && !playerCtrl.isSittingAtCampfire() && hitsFacility(mx, my, WORLD_CAMPFIRE_BENCH_POS, 1.35, 4.6, 0, 52)) return true;

      pickNdc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      raycaster.setFromCamera(pickNdc, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-4) return false;
      const cbY = meadow.getGroundHeight(WORLD_CAMPFIRE_BENCH_POS.x, WORLD_CAMPFIRE_BENCH_POS.z) + 0.55;
      const t = (cbY - origin.y) / direction.y;
      if (t <= 0 || t > WORLD_PLAZA_PROP_PICK_MAX_DIST) return false;
      const wx = origin.x + direction.x * t;
      const wz = origin.z + direction.z * t;
      return Math.hypot(wx - WORLD_CAMPFIRE_BENCH_POS.x, wz - WORLD_CAMPFIRE_BENCH_POS.z) <= WORLD_CAMPFIRE_BENCH_POS.radius;
    },
    getActorScreenAnchor(actorId) {
      const meta = latestLabelMetas.find((m) => m.actorId === actorId);
      if (!meta) return null;
      for (let i = 0; i < framePositions.actorCount; i += 1) {
        const pos = actorPosPool[i]!;
        if (pos.actorId === actorId && pos.visible) {
          return {
            ...meta,
            x: pos.x,
            y: pos.y,
            hitX: pos.hitX,
            hitY: pos.hitY,
            hitRadius: pos.hitRadius,
            distance: pos.distance,
          };
        }
      }
      return null;
    },
    getRenderStats,
    dispose() {
      if (disposed) return;
      disposed = true;
      bootGeneration += 1;
      loopStarted = false;
      pendingBootSnapshot = null;
      pendingBootSpawnVillage = null;
      cancelBootTimers();
      flushRetainedPrewarmDisposables();
      cancelAnimationFrame(rafId);
      updateSpatialAmbience({
        brookDist: 999,
        campfireDist: 999,
        forestDist: 999,
        isNight: false,
        isRain: false,
        active: false,
      });
      setRainAmbience(false);
      setBgmEnabled(false);
      if (typeof window !== "undefined" && window.__fleetWorldPerf === getRenderStats) {
        delete window.__fleetWorldPerf;
      }
      if (typeof window !== "undefined" && window.__fleetWorldInspect === getWorldInspect) {
        delete window.__fleetWorldInspect;
      }
      resizeObserver?.disconnect();
      observedSizeTarget = null;
      document.removeEventListener("visibilitychange", onDocVisibilityChange);
      config.canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      config.canvas.removeEventListener("wheel", onWheel);
      config.canvas.removeEventListener("webglcontextlost", onContextLost, false);
      config.canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
      for (const entry of actorRigs.values()) {
        scene.remove(entry.rig.group);
        entry.rig.dispose();
      }
      actorRigs.clear();
      actorPoseSprings.clear();
      prevVillageDoneCounts.clear();
      prevVillageOpenAsks.clear();
      activeCoFishingIds.clear();
      currentVillages = [];
      currentActors = [];
      latestLabelMetas = [];
      cachedCinemaStops = [];
      cachedCinemaStopSummaries = [];
      aoBlobInstanced.dispose();
      aoBlobGeo.dispose();
      aoBlobMat.dispose();
      scene.remove(aoBlobInstanced);
      farActorProxyInst.dispose();
      farActorProxyGeo.dispose();
      farActorProxyMat.dispose();
      scene.remove(farActorProxyInst);
      admiralMeteor.dispose();
      ribbonGeoL.dispose();
      ribbonGeoR.dispose();
      ribbonMat.dispose();
      scene.remove(ribbonMeshL);
      scene.remove(ribbonMeshR);
      groundRingGeo.dispose();
      groundRingMat.dispose();
      scene.remove(groundRingMesh);
      admiralAuraFx.dispose();
      scene.remove(playerRig.group);
      playerRig.dispose();
      activityRuntime.dispose();
      fishing.dispose();
      livingWorkflowFx.setLandingPreview(null);
      livingWorkflowFx.dispose();
      villageAura.dispose();
      christmasDecor.dispose();
      clearWorldPerfStats();
      expeditions.dispose();
      director.dispose();
      playerCtrl.setCameraOccluders([]);
      playerCtrl.setVillageHints([]);
      playerCtrl.dispose();
      meadow.dispose();
      skyLighting.dispose();
      disposeEnvironmentAndBloom();
      releaseSharedMongleRigResources();
      releaseUnitGeometries();
      if (!rendererDisposedForContextLoss) {
        renderer.dispose();
      }
      // React StrictMode나 runtimeRetryNonce 재시도처럼 같은 <canvas> 위에 런타임을 다시 세울 때는
      // 컨텍스트를 영구 유실시키지 않도록 DOM에서 떨어진 캔버스(!isConnected)만 즉시 해제한다.
      // 닫힘 시 캔버스가 아직 붙어 있는 경로가 있으면 다음 런타임이 재사용하거나 GC 수거 시 컨텍스트가 풀린다.
      const releaseContextIfDetached = () => {
        if (!config.canvas.isConnected) {
          setWorldAudioSuspended(true);
          if (!rendererDisposedForContextLoss) {
            renderer.forceContextLoss();
          }
          config.canvas.width = 0;
          config.canvas.height = 0;
        }
      };
      if (!config.canvas.isConnected) {
        releaseContextIfDetached();
      } else if (typeof queueMicrotask === "function") {
        queueMicrotask(releaseContextIfDetached);
      }
    },
  };
}
