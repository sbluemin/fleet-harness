import { NAVAL_BASE_ENABLED } from "./regions/naval-base/layout.js";
import { PLAZA, PLAZA_LAYOUT, STANDUP_FRONT, STANDUP_VIEWER, WORLD_GUILD_HALL_POS, WORLD_NOTICE_BOARD_POS, WORLD_ROUNDTABLE_POS } from "./plaza-layout.js";
import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  Euler,
  GLSL3,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from "three";

import { PLUSH_VIVID_TONES } from "../../../character/look/mongle-palette.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "./meadow-shaders.js";
import {
  type WorldActorEmote,
  type WorldActorSpec,
  type WorldChoreographyCommand,
  type WorldPlayerEmote,
  type WorldVillageSpec,
  type WorldWeatherMode,
  type WorldZoneSpec,
} from "../../shared/world-types.js";
import {
  advanceActorHopBoost,
  advanceActorReactionTimers,
  createActorReactionTimers,
  chooseActorAutonomousBeat,
  isActorWorking,
  resolveActorCommandReactionPreset,
  resolveActorEmotePreset,
  resolveActorPresentationInto,
  resolveActorStateTransitionReaction,
  shouldStandupActorFaceViewer,
  triggerActorEmoteTimers,
  WORLD_ACTOR_SPRINT_SPEED,
  WORLD_ATTENTION_BECKON_RANGE,
  type ActorCommandReactionKind,
  type ActorEmoteKind,
  type ActorPresentationInput,
  type ActorReactionTimers,
  type MutableActorPresentation,
  type RoundtablePresentationPolicyInput,
  type StandupPresentationPolicyInput,
} from "../../../character/motion/actor-presentation-policy.js";
import { BROOK_BRIDGES, BROOK_SPAN_HALF_X, brookProfile } from "./brook-geometry.js";
import { MAILBOX_POS, PARADE_BELL_POS, STARLIGHT_POND_POS } from "./meadow-scene.js";
import type { WorldAnimMode, WorldExpression } from "../../../character/motion/actor-motion.js";
import type { WorldMonggleSeatPose } from "../activities/activity-contract.js";
import { createDutyFlights, type DutyFlightLayout } from "./duty-flights.js";
import type { NavPoint, WorldNavGrid } from "./world-nav-grid.js";
import type { StandupActorPresentationState } from "../standup/standup-choreography-hook.js";
import type { RoundtableActorPresentationState } from "../roundtable/roundtable-choreography-hook.js";

/**
 * 사령관 · 지휘관 · 구성원 자율 생활 생태계 및 합동 연출 디렉터.
 *
 * - 건물·연못·우물·모닥불 슬라이딩 충돌 회피(`resolveMovement`) + 캐릭터 간 자연스러운 거리 유지(소프트 분리)
 * - 야간 모닥불 집결(광장 모닥불 `PLAZA_LAYOUT.campfire` 둘레 반원 착석), 플레이어 근접 시선 마주치기
 * - 목표 하달 · 전령 보고 하이파이브 · 선후행 바통 터치 · 완수 축포 연출
 */

export interface LiveActorMotion {
  spec: WorldActorSpec;
  x: number;
  z: number;
  tx: number;
  tz: number;
  yaw: number;
  moving: boolean;
  moveSpeed: number;
  carrying: boolean;
  hopBoost: number;
  speech: string;
  speechTimer: number;
  worldAnim: WorldAnimMode;
  expression: WorldExpression;
  animPhase: number;
  blush: number;
  gazeTargetX: number | null;
  gazeTargetZ: number | null;
  /** 출발 대기부터 마을 복귀 착지까지 소품 반응과 자율 활동을 보류한다. */
  dutyPhase?: "outbound" | "stationed" | "returning";
  /** 동행 하늘 순찰 비행 고도(0=지상) 및 윙맨 뱅킹/피치 기울기. */
  flightAlt: number;
  flightRoll: number;
  flightPitch: number;
  /** 원탁 쿠션 의자 착석 등 지면 대비 수직 착석 오프셋(m). */
  seatYOffset: number;
  /** 놀이 탈것·공중 자리에 타거나 내리는 중. 지형·군중·대화 대상 판정에서 뺀다. */
  mounted?: boolean;
}

export interface CompanionFlightContext {
  readonly reducedMotion?: boolean;
  readonly playerYaw: number;
  readonly playerTakeoffPhase: "none" | "charge" | "ascend";
  readonly playerTakeoffProgress: number;
  readonly playerFlying: boolean;
  readonly playerDiving: boolean;
  readonly playerBoosting?: boolean | undefined;
  readonly playerVx?: number | undefined;
  readonly playerVz?: number | undefined;
  readonly playerFlightAlt: number;
  readonly playerMoveSpeed: number;
  readonly playerFlightRoll: number;
  readonly playerFlightPitch: number;
  readonly playerBarrelRollTimer: number;
  readonly playerHeroLandTimer: number;
  readonly playerSittingAtCampfire: boolean;
  readonly getGroundHeight?: ((x: number, z: number) => number) | undefined;
  readonly onCompanionDutyReturn?: ((actor: WorldActorSpec) => void) | undefined;
}

interface ActorAnimState extends ActorReactionTimers {
  banterTimer: number;
  banterPartnerX: number | null;
  banterPartnerZ: number | null;
  photoPoseTimer: number;
  photoLookX: number | null;
  photoLookZ: number | null;
  sleepyTimer: number;
  wasSleeping: boolean;
  sleepFxAccum: number;
  shakeTimer: number;
  shakeCooldown: number;
  shakeFxAccum: number;
}

interface FlyingProjectile {
  sx: number;
  sz: number;
  tx: number;
  tz: number;
  t: number;
  speed: number;
  arcHeight: number;
  trailColorHex: number | null;
  mesh: Mesh;
  onArrive?: (() => void) | undefined;
}

interface BurstParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  scale: number;
  life: number;
  maxLife: number;
  colorHex: number;
  glowBoost: number;
}

export type WorkshopFxKind = "smoke" | "spark" | "pulse" | "alert" | "ask";

type LeisureSpotTag = "pond" | "campfire" | "brook" | "plaza" | "board";

interface PatrolWaypoint {
  readonly x: number;
  readonly z: number;
  readonly faceX: number;
  readonly faceZ: number;
  readonly districtId?: string | undefined;
  readonly leisureTag?: LeisureSpotTag | undefined;
}

interface VillagePatrolPlan {
  readonly commodoreId: string;
  readonly label: string;
  readonly overallTier: number;
  readonly totalEntries: number;
  readonly topDistrictLabel: string | null;
  readonly topDistrictTier: number;
  readonly activeObjectiveCount: number;
  readonly completedObjectiveCount: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly radius: number;
  readonly plazaPoint: PatrolWaypoint;
  readonly gateExit: PatrolWaypoint;
  readonly districtPoints: readonly PatrolWaypoint[];
  readonly workTarget: PatrolWaypoint | null;
  readonly villageWorkStep: string | null;
}

interface ActorPatrolState {
  waitTimer: number;
  nextDistrictIdx: number;
  awayFromHome: boolean;
  startWithExcursion: boolean;
  playedRestBeat: boolean;
  leisureSprint: boolean;
  route: PatrolWaypoint[];
  faceX: number | null;
  faceZ: number | null;
  lastX: number;
  lastZ: number;
  stuckTimer: number;
  progressCheckX: number;
  progressCheckZ: number;
  progressCheckTimer: number;
  goalDistCheckPrev: number;
  replanCount: number;
  greetCooldown: number;
  chatPauseTimer: number;
  chatFaceX: number | null;
  chatFaceZ: number | null;
  rallying: boolean;
  rallyArrived: boolean;
  rallyHoldTimer: number;
  rallySpeech: string | null;
  rallyEmote: "cheer" | "wave";
  workingCommute: boolean;
  lastWorkDistrictId: string | null;
  workFxCooldown: number;
  pendingLeisureTag: LeisureSpotTag | null;
  leisureSpeechCooldown: number;
  returningFromRoundtable: boolean;
}

interface CrewNavState {
  route: NavPoint[];
  goalX: number;
  goalZ: number;
  mode: "idle" | "huddle" | "campfire" | "returnHome";
  waitTimer: number;
  progressCheckX: number;
  progressCheckZ: number;
  progressCheckTimer: number;
  goalDistCheckPrev: number;
  stuckTimer: number;
  replanCount: number;
  recoverCooldown: number;
}

function brookCenterZAt(x: number): number {
  return brookProfile(x).centerZ;
}

/** 쉬는 사령관이 놀러 가는 최대 직선거리(m). 넓은 세계를 끝까지 걷느라 마을을 오래 비우지 않게 한다. */
const EXCURSION_REACH = 210;
const COMMUTE_MAX_SPEED = 8.5;

const BRIDGE_CROSSINGS = BROOK_BRIDGES.map((bridge) => {
  const halfSpan = bridge.halfSpan + 1.05;
  const sinY = Math.sin(bridge.yaw);
  const cosY = Math.cos(bridge.yaw);
  const northX = bridge.x - sinY * halfSpan;
  const northZ = bridge.z - cosY * halfSpan;
  const southX = bridge.x + sinY * halfSpan;
  const southZ = bridge.z + cosY * halfSpan;
  return {
    x: bridge.x,
    z: bridge.z,
    north: { x: northX, z: northZ, faceX: bridge.x, faceZ: bridge.z } as PatrolWaypoint,
    mid: { x: bridge.x, z: bridge.z, faceX: southX, faceZ: southZ } as PatrolWaypoint,
    south: { x: southX, z: southZ, faceX: bridge.x, faceZ: bridge.z } as PatrolWaypoint,
  };
});

const MEADOW_EXCURSION_SPOTS: readonly PatrolWaypoint[] = [
  // 중앙 길드 회관 앞 광장 (PLAZA_LAYOUT / WORLD_GUILD_HALL_POS 단일 소스)
  { x: WORLD_GUILD_HALL_POS.x - 0.6, z: WORLD_GUILD_HALL_POS.z + 4.4, faceX: WORLD_GUILD_HALL_POS.x, faceZ: WORLD_GUILD_HALL_POS.z, leisureTag: "plaza" },
  { x: WORLD_GUILD_HALL_POS.x + 1.8, z: WORLD_GUILD_HALL_POS.z + 3.9, faceX: WORLD_GUILD_HALL_POS.x, faceZ: WORLD_GUILD_HALL_POS.z, leisureTag: "plaza" },
  // 제독 퀘스트 게시판 구경 (WORLD_NOTICE_BOARD_POS 단일 소스)
  { x: WORLD_NOTICE_BOARD_POS.x - 1.9, z: WORLD_NOTICE_BOARD_POS.z + 1.4, faceX: WORLD_NOTICE_BOARD_POS.x, faceZ: WORLD_NOTICE_BOARD_POS.z, leisureTag: "board" },
  // 중앙 모닥불 & 벤치 휴식 둘레 (PLAZA_LAYOUT.campfire 단일 소스)
  { x: PLAZA_LAYOUT.campfire.x - 1.85, z: PLAZA_LAYOUT.campfire.z + 0.55, faceX: PLAZA_LAYOUT.campfire.x, faceZ: PLAZA_LAYOUT.campfire.z, leisureTag: "campfire" },
  { x: PLAZA_LAYOUT.campfire.x - 0.25, z: PLAZA_LAYOUT.campfire.z + 3.05, faceX: PLAZA_LAYOUT.campfire.x, faceZ: PLAZA_LAYOUT.campfire.z, leisureTag: "campfire" },
  { x: PLAZA_LAYOUT.campfire.x + 1.85, z: PLAZA_LAYOUT.campfire.z + 1.15, faceX: PLAZA_LAYOUT.campfire.x, faceZ: PLAZA_LAYOUT.campfire.z, leisureTag: "campfire" },
  // 별빛 연못 비단잉어 구경 포인트 (연못 테두리 외곽 비충돌)
  { x: STARLIGHT_POND_POS.x - 2.55, z: STARLIGHT_POND_POS.z + 0.45, faceX: STARLIGHT_POND_POS.x, faceZ: STARLIGHT_POND_POS.z, leisureTag: "pond" },
  { x: STARLIGHT_POND_POS.x - 0.15, z: STARLIGHT_POND_POS.z + 2.75, faceX: STARLIGHT_POND_POS.x, faceZ: STARLIGHT_POND_POS.z, leisureTag: "pond" },
  // 중앙 우물 & 이정표 (PLAZA_LAYOUT.well 단일 소스)
  { x: PLAZA_LAYOUT.well.x + 1.9, z: PLAZA_LAYOUT.well.z + 0.6, faceX: PLAZA_LAYOUT.well.x, faceZ: PLAZA_LAYOUT.well.z, leisureTag: "plaza" },
  // 시냇물 북안 낚시터·목교 산책로
  { x: 1.35, z: 6.1, faceX: 1.4, faceZ: 9.2, leisureTag: "brook" },
  { x: 5.8, z: 5.5, faceX: 8.2, faceZ: 11.5, leisureTag: "brook" },
  { x: -10.2, z: 2.6, faceX: -11.5, faceZ: 7.6, leisureTag: "brook" },
  // 목교 너머 남쪽 강변 & 벚꽃 언덕 산책
  { x: 10.6, z: 19.0, faceX: 8.6, faceZ: 12.4, leisureTag: "brook" },
  { x: -9.8, z: 13.8, faceX: -11.5, faceZ: 7.6, leisureTag: "brook" },
];

const CAMPFIRE_NIGHT_SPOTS: readonly PatrolWaypoint[] = [
  { x: PLAZA_LAYOUT.campfire.x - 2.35, z: PLAZA_LAYOUT.campfire.z + 0.45, faceX: PLAZA_LAYOUT.campfire.x, faceZ: PLAZA_LAYOUT.campfire.z, leisureTag: "campfire" },
  { x: PLAZA_LAYOUT.campfire.x - 0.25, z: PLAZA_LAYOUT.campfire.z + 3.15, faceX: PLAZA_LAYOUT.campfire.x, faceZ: PLAZA_LAYOUT.campfire.z, leisureTag: "campfire" },
  { x: PLAZA_LAYOUT.campfire.x + 2.05, z: PLAZA_LAYOUT.campfire.z + 1.25, faceX: PLAZA_LAYOUT.campfire.x, faceZ: PLAZA_LAYOUT.campfire.z, leisureTag: "campfire" },
  { x: PLAZA_LAYOUT.campfire.x - 1.55, z: PLAZA_LAYOUT.campfire.z - 1.95, faceX: PLAZA_LAYOUT.campfire.x, faceZ: PLAZA_LAYOUT.campfire.z, leisureTag: "campfire" },
];

const { x: PLAZA_CROWD_CENTER_X, z: PLAZA_CROWD_CENTER_Z } = PLAZA.warp;
const PLAZA_CROWD_RADIUS_M = 12.5;
const PLAZA_EXCURSION_MAX_GUESTS_DAY = 3;
const PLAZA_EXCURSION_MAX_GUESTS_NIGHT = 4;
const EXCURSION_SPOT_OCCUPANCY_R = 2.8;
const ATTENTION_SLOT_ANGLE_OFFSETS = [0, 0.56, -0.56, 1.12, -1.12, 1.68, -1.68] as const;

function isCentralPlazaCoord(x: number, z: number): boolean {
  return Math.hypot(x - PLAZA_CROWD_CENTER_X, z - PLAZA_CROWD_CENTER_Z) < PLAZA_CROWD_RADIUS_M;
}

/** 모닥불(`PLAZA_LAYOUT.campfire`) 북·서·북동쪽 카메라 맞은편 동행 합석 좌석(남쪽·동쪽 벤치 콜라이더 완전 이격, 1명 합석 시 정면 북측 우선). */
const CAMPFIRE_COMPANION_SEATS: readonly { readonly x: number; readonly z: number }[] = [
  { x: PLAZA_LAYOUT.campfire.x, z: PLAZA_LAYOUT.campfire.z - 2.15 },        // 0: 북쪽 정면 (카메라·제독 맞은편)
  { x: PLAZA_LAYOUT.campfire.x - 1.25, z: PLAZA_LAYOUT.campfire.z - 1.75 }, // 1: 북서
  { x: PLAZA_LAYOUT.campfire.x + 1.15, z: PLAZA_LAYOUT.campfire.z - 1.85 }, // 2: 북동 (동쪽 벤치 북단 1.5m+ 이격)
  { x: PLAZA_LAYOUT.campfire.x - 2.05, z: PLAZA_LAYOUT.campfire.z - 0.55 }, // 3: 서쪽
  { x: PLAZA_LAYOUT.campfire.x - 2.05, z: PLAZA_LAYOUT.campfire.z + 0.65 }, // 4: 서남서 (남쪽 벤치 2.2m+ 이격)
];

function vividToneHex(tone: keyof typeof PLUSH_VIVID_TONES): number {
  const rgb = PLUSH_VIVID_TONES[tone];
  const r = Math.min(255, Math.round(rgb[0] * 255));
  const g = Math.min(255, Math.round(rgb[1] * 255));
  const b = Math.min(255, Math.round(rgb[2] * 255));
  return (r << 16) | (g << 8) | b;
}

export interface ChoreographyDirector {
  readonly motions: Map<string, LiveActorMotion>;
  celebratingTimer: number;
  hasActiveFx(): boolean;
  syncActors(specs: readonly WorldActorSpec[], initial?: boolean): void;
  /** 사령관별 마을 중앙 광장 ↔ Theater 구역 입구 산책·현장 출근 경로 및 위성 캠프 좌표를 동기화한다. */
  syncVillagePatrols(villages: readonly WorldVillageSpec[], zones?: readonly WorldZoneSpec[]): void;
  /** 씬 콜라이더·시냇물에서 베이크된 2D NavGrid(A* + 여유공간 비용맵)를 연결한다. */
  setNavGrid(grid: WorldNavGrid | null): void;
  applySpeech(actorId: string, text: string): void;
  playEmote(actorId: string, emote: WorldActorEmote, playerPos: Vector3): void;
  /** 공용 지휘 이벤트 리액션 정책(`resolveActorCommandReactionPreset`)으로 액터의 단발 리액션을 재생한다. */
  triggerCommandReaction(
    actorId: string,
    kind: ActorCommandReactionKind,
    options?: { readonly enabled?: boolean },
  ): boolean;
  handleCommand(cmd: WorldChoreographyCommand): boolean;
  spawnBurst(x: number, y: number, z: number, colorHex: number, count?: number): void;
  spawnDust(x: number, y: number, z: number): void;
  /** 제독 4종 이동 궤적(별가루·벚꽃·무지개)용 부드러운 단색 부유 입자 (기존 InstancedMesh 풀 재사용). */
  spawnTrailSparkle(x: number, y: number, z: number, colorHex: number, scale?: number, driftUp?: boolean): void;
  /** 구역/마을 레벨업 축하 황금 다중 불꽃 + 상승 빛입자 축포 (기존 InstancedMesh 풀 재사용). */
  spawnLevelUpCelebration(x: number, z: number, colorHex?: number): void;
  /** Objective `done` 신규 전환 시 마을 상공 축하 불꽃놀이 + 풍등 상승 + 주변 사령관 `cheer` 환호. */
  celebrateObjectiveDone(x: number, z: number, colorHex?: number): void;
  /** (#5) 따뜻한 종이 풍등(Sky Lanterns)을 지정 좌표 주변에서 밤하늘로 띄워 올린다 (단일 InstancedMesh, 0-GC). */
  launchSkyLanternFestival(x: number, z: number, count?: number): void;
  /** 전 사령관 긴급 소집 — 목교·정문을 거쳐 중앙 길드 광장 앞 반원 대형으로 신속 집결(4.2 m/s). */
  rallyAllToPlaza(): void;
  /** 함대 소집 종 집합 — 초원 전역의 대기 중 사령관 전원이 광장 반원으로 달려와 14초간 환호·인사한다. */
  triggerParadeBellRally(bellX: number, bellZ: number, speech: string): number;
  /** 제독 감정표현(손흔들기·환호·점프)에 반경 9.5m 내 사령관들이 돌아보고 따라 반응한다. */
  reactToPlayerEmote(emote: WorldPlayerEmote, playerPos: Vector3): void;
  /** 유성 급강하 착지 시 반경 16m 이내 사령관들이 놀람(`surprised`) → 환호(`cheer`) + 축포 환영. */
  reactToMeteorLanding(impactX: number, impactZ: number): void;
  /** 별빛 이륙 시 반경 14m 이내 사령관들이 깜짝(`surprised`) 쳐다본 뒤 손 흔들며(`wave` + `happy`) 배웅. */
  reactToStarTakeoff(x: number, z: number): void;
  /** 날씨 모드 동기화 (`rain` 시 가끔 빗물 털기 `shake` 모션 + 물방울 입자 발동). */
  setWeather(mode: WorldWeatherMode): void;
  /** 사령관/구역 실시간 작업 단계별 공방 파티클 FX (단일 InstancedMesh 풀, 0 할당). */
  emitWorkshopFx(x: number, y: number, z: number, kind: WorkshopFxKind): void;
  /** 두 마을/구역 사이로 빛나는 전령 비행 아크를 발사한다 (단일 캐시 머티리얼 + 트레일 입자). */
  spawnCourierArc(fromX: number, fromZ: number, toX: number, toZ: number, colorHex?: number): void;
  /** 함께 산책 · 모닥불 합석 · 하늘 순찰 V자 편대 동행 사령관 목록 지정 (빈 배열이면 전원 해산). */
  setCompanionActors(actorIds: readonly string[]): void;
  getCompanionActorIds(): readonly string[];
  /** 공용 활동 틀의 쉬는 몽글 대여 이동 목표 지정(`null`이면 해제해 원래 배회·동행으로 복귀). */
  setActivityLeaseTarget(
    actorId: string,
    target: { readonly tx: number; readonly tz: number; readonly faceX?: number | undefined; readonly faceZ?: number | undefined } | null,
  ): void;
  /** 대여 중인 쉬는 몽글을 걸을 수 있는 자리로 즉시 배치한다. */
  placeActivityActor(
    actorId: string,
    x: number,
    z: number,
    faceX?: number,
    faceZ?: number,
  ): boolean;
  /** 대여 중인 몽글을 매 프레임 `getPose` 자리에 붙인다. */
  mountActivityActor(actorId: string, getPose: () => WorldMonggleSeatPose | null): boolean;
  /** 붙인 몽글을 걸을 수 있는 땅(x, z)으로 내린다. */
  dismountActivityActor(actorId: string, x: number, z: number, instant: boolean): void;
  /** 대여 중인 쉬는 몽글의 공용 이모트(`ActorEmoteKind`) 재생. */
  playActivityActorEmote(actorId: string, kind: ActorEmoteKind, durationSec?: number): boolean;
  /** 대여 중인 쉬는 몽글의 짧은 말풍선 표시. */
  setActivityActorSpeech(actorId: string, text: string, durationSec?: number): boolean;
  /** 숨바꼭질 등 활동 중 이름표 숨김 상태 설정·조회. */
  setActorLabelHidden(actorId: string, hidden: boolean): void;
  isActorLabelHidden(actorId: string): boolean;
  /** 단체 포토 스튜디오 포즈: 반경 18m 이내 사령관/NPC가 카메라를 바라보며 2.8초간 `cheer` 포즈. */
  triggerPhotoGroupPose(cameraX: number, cameraZ: number): number;
  /** 제독 이모트 휠 떼창 리액션: 반경 11m 이내 사령관들이 이모트에 맞춰 함께 환호/손흔들기/회전 리액션. */
  triggerAdmiralEmoteReaction(playerX: number, playerZ: number, emote: string): number;
  /** 입장 웰컴 브리핑: 가장 가까운 사령관이 제독 앞 ~2.4m까지 달려와 점프·손흔들기와 함께 4.8초간 브리핑 말풍선 연출. */
  triggerWelcomeBriefing(playerX: number, playerZ: number, speech: string): string | null;
  /** 하늘 별빛 링 통과 시 비행 중인 동행 편대 전원에게 동기화 배럴롤 + 황금 스파클 버스트 발동. */
  triggerSquadronRingBoost(): number;
  /** P2-1 광장 아침 점호 참여 사령관 상태 동기화 및 광장 대형 유지/해제. */
  syncStandupParticipants(
    participants: readonly StandupActorPresentationState[],
    active: boolean,
  ): void;
  /** P2-1 광장 아침 점호 전용 북쪽 아치형 집결(우물·모닥불 회피, 원거리 사령관 신속 합류로 1~2초 내 안착). */
  rallyForStandup(viewerX?: number, viewerZ?: number): void;
  /** P2-1 광장 아침 점호 중 포커스된 사령관에 시선·반응 연출 적용. */
  focusStandupActor(actor: StandupActorPresentationState): void;
  /** P2-1 광장 아침 점호 항목 1건 처리(또는 전원 완료) 축하 연출 적용. */
  celebrateStandupItem(actorId: string, allCleared?: boolean): void;
  /** 합동 작전 원탁 회의 참여 사령관 상태 동기화 및 좌석 유지/해제. */
  syncRoundtableParticipants(
    participants: readonly RoundtableActorPresentationState[],
    active: boolean,
  ): void;
  /** 합동 작전 원탁 회의 참여 사령관들을 쿠션 의자·외곽 링 좌석으로 집결·안착시킨다. */
  rallyForRoundtable(participants: readonly RoundtableActorPresentationState[]): void;
  /** 원탁 회의 사령관 발언 시 강조 모션과 지목 사령관 경청·시선 반응을 재생한다. */
  triggerRoundtableSpeak(actorId: string, mentionedActorIds: readonly string[]): void;
  /** 원탁 회의 제독 지시 전송 시 지목·참여 사령관 호응 반응을 재생한다. */
  triggerRoundtableDirectiveReaction(
    participantActorIds: readonly string[],
    mentionedActorIds: readonly string[],
  ): void;
  update(
    dt: number,
    elapsed: number,
    nightFactor: number,
    playerPos: Vector3,
    focusedActorId: string | null,
    isWalkable: (x: number, z: number) => boolean,
    resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number },
    companionCtx?: CompanionFlightContext,
  ): string | null;
  dispose(): void;
}

const flatGround = () => 0;
const MAX_PARTICLES = 384;
const MAX_ACTOR_SEPARATION = 1.62;

export function createChoreographyDirector(scene: Scene, layout?: DutyFlightLayout): ChoreographyDirector {
  const fxGroup = new Group();
  scene.add(fxGroup);

  const dutyFlights = createDutyFlights(scene, spawnBurst, layout);
  const motions = new Map<string, LiveActorMotion>();
  let motionList: LiveActorMotion[] = [];
  const villagePatrolPlans = new Map<string, VillagePatrolPlan>();
  const outpostZoneCenters = new Map<string, { readonly x: number; readonly z: number; readonly radius: number }>();
  const localCrowdCounts: number[] = [];
  const patrolStates = new Map<string, ActorPatrolState>();
  const crewNavStates = new Map<string, CrewNavState>();
  const navSteerStates = new Map<string, { detourSign: 1 | -1; detourTimer: number; stuckTimer: number }>();
  let navGrid: WorldNavGrid | null = null;
  let lastPlayerX = NAVAL_BASE_ENABLED ? PLAZA.spawn.x : 0;
  let lastPlayerZ = NAVAL_BASE_ENABLED ? PLAZA.spawn.z : 1.6;
  const steerOutScratch = { x: 0, z: 0, moved: 0, yaw: 0 };
  const STEER_PROBE_ANGLES: readonly number[] = [0.92, -0.92, 1.54, -1.54, 2.16, -2.16, 2.70, -2.70, Math.PI];

  /** 장애물 충돌 시 직진으로 끼이지 않고 접선·후진 탈출 각도(±52°~180°)로 부드럽게 빠져나오는 0-GC 이동 헬퍼. */
  function stepWithObstacleSteering(
    actorId: string,
    curX: number,
    curZ: number,
    targetX: number,
    targetZ: number,
    step: number,
    radius: number,
    dt: number,
    resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, actorRadius?: number) => { x: number; z: number },
  ): { x: number; z: number; moved: number; yaw: number } {
    const dx = targetX - curX;
    const dz = targetZ - curZ;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.0001 || step <= 0.0001) {
      steerOutScratch.x = curX;
      steerOutScratch.z = curZ;
      steerOutScratch.moved = 0;
      steerOutScratch.yaw = 0;
      return steerOutScratch;
    }

    let nav = navSteerStates.get(actorId);
    if (!nav) {
      nav = { detourSign: (actorId.length % 2 === 0 ? 1 : -1), detourTimer: 0, stuckTimer: 0 };
      navSteerStates.set(actorId, nav);
    }
    if (nav.detourTimer > 0) nav.detourTimer = Math.max(0, nav.detourTimer - dt);

    const baseDirX = dx / dist;
    const baseDirZ = dz / dist;
    const directRes = resolveMovement(curX, curZ, curX + baseDirX * step, curZ + baseDirZ * step, radius);
    const directMoved = Math.hypot(directRes.x - curX, directRes.z - curZ);
    const directForward = ((directRes.x - curX) * baseDirX + (directRes.z - curZ) * baseDirZ);

    // 직진 경로가 충분히 열려 있고 우회 유지 중이 아니면 그대로 직진
    if (nav.detourTimer <= 0 && directMoved >= step * 0.58 && directForward >= step * 0.45) {
      nav.stuckTimer = 0;
      steerOutScratch.x = directRes.x;
      steerOutScratch.z = directRes.z;
      steerOutScratch.moved = directMoved;
      steerOutScratch.yaw = Math.atan2(directRes.x - curX, directRes.z - curZ);
      return steerOutScratch;
    }

    // 직진이 막혔거나 코너 우회 유지 중이면 접선 우회 후보를 0-GC로 탐색
    let bestX = directRes.x;
    let bestZ = directRes.z;
    let bestMoved = directMoved;
    let bestScore = directMoved >= step * 0.58 ? directForward + directMoved * 0.35 : -1;
    let bestSign: 1 | -1 = nav.detourSign;

    // 우회 유지 중에는 직진이 완전히 열리면 우회 해제
    if (nav.detourTimer > 0 && directMoved >= step * 0.85 && directForward >= step * 0.78) {
      nav.detourTimer = 0;
      nav.stuckTimer = 0;
      steerOutScratch.x = directRes.x;
      steerOutScratch.z = directRes.z;
      steerOutScratch.moved = directMoved;
      steerOutScratch.yaw = Math.atan2(directRes.x - curX, directRes.z - curZ);
      return steerOutScratch;
    }

    for (let i = 0; i < STEER_PROBE_ANGLES.length; i += 1) {
      const ang = STEER_PROBE_ANGLES[i]! * nav.detourSign;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const vx = baseDirX * cosA - baseDirZ * sinA;
      const vz = baseDirX * sinA + baseDirZ * cosA;
      const cand = resolveMovement(curX, curZ, curX + vx * step, curZ + vz * step, radius);
      const candMoved = Math.hypot(cand.x - curX, cand.z - curZ);
      if (candMoved < step * 0.32) continue;
      // 진행 거리 + 목표 근접 기여 + 기존 회전 방향 일관성 보너스(좌우 진동 방지)
      const candSign: 1 | -1 = ang >= 0 ? 1 : -1;
      const forwardDot = ((cand.x - curX) * baseDirX + (cand.z - curZ) * baseDirZ);
      const consistencyBonus = candSign === nav.detourSign ? step * 0.22 : 0;
      const score = candMoved * 0.85 + forwardDot * 0.55 + consistencyBonus;
      if (score > bestScore) {
        bestScore = score;
        bestX = cand.x;
        bestZ = cand.z;
        bestMoved = candMoved;
        bestSign = candSign;
      }
    }

    if (bestMoved >= step * 0.32) {
      nav.detourSign = bestSign;
      nav.detourTimer = Math.max(nav.detourTimer, 0.42);
      nav.stuckTimer = 0;
      steerOutScratch.x = bestX;
      steerOutScratch.z = bestZ;
      steerOutScratch.moved = bestMoved;
      steerOutScratch.yaw = bestMoved > 0.002 ? Math.atan2(bestX - curX, bestZ - curZ) : Math.atan2(dx, dz);
      return steerOutScratch;
    }

    // 모든 회피 각도가 막혔으면 제자리 미세 떨림(walking-in-place)을 막기 위해 좌표를 고정하고 반전 타이머만 진행
    nav.stuckTimer += dt;
    if (nav.stuckTimer > 0.65) {
      nav.detourSign = nav.detourSign === 1 ? -1 : 1;
      nav.detourTimer = 0.55;
      nav.stuckTimer = 0;
    }
    steerOutScratch.x = curX;
    steerOutScratch.z = curZ;
    steerOutScratch.moved = 0;
    steerOutScratch.yaw = Math.atan2(dx, dz);
    return steerOutScratch;
  }
  const animStates = new Map<string, ActorAnimState>();
  const STANDUP_STEP_MIN_NEIGHBOR_DIST_M = 1.32;
  const STANDUP_STEP_FALLBACK_DISTS: readonly number[] = [0.95, 0.80, 0.66, 0.52, 0.45];
  const STANDUP_STEP_LATERAL_OFFSETS: readonly number[] = [0, 0.24, -0.24, 0.44, -0.44, 0.66, -0.66];
  const STANDUP_BELL_BASE_DELAY_SEC = 0.12;
  const STANDUP_BELL_DIST_FACTOR = 0.010;
  const STANDUP_BELL_MAX_DELAY_SEC = 0.30;
  const STANDUP_RALLY_SPEED_MPS = 5.2;
  const STANDUP_STEP_SPEED_MPS = 3.1;
  const STANDUP_RETURN_SPEED_MPS = 2.7;
  const STANDUP_DISPERSE_SPEED_MPS = 3.2;
  const STANDUP_FAREWELL_BASE_SEC = 0.65;
  const STANDUP_FAREWELL_STAGGER_SEC = 0.07;
  const STANDUP_MAX_ALIGN_SEC = 1.65;
  const STANDUP_MAX_STEP_SEC = 1.0;

  interface StandupParticipantRuntime {
    state: StandupActorPresentationState;
    celebrateTimer: number;
    baseX: number;
    baseZ: number;
    hasBaseSlot: boolean;
    stepX: number;
    stepZ: number;
    steppedForward: boolean;
    bellAlignDelay: number;
    pendingBellWarp: boolean;
    moveElapsedSec: number;
    idleLookOffsetYaw: number;
    idleLookTimer: number;
  }

  interface StandupDismissRuntime {
    phase: "farewell" | "disperse";
    timer: number;
    faceX: number;
    faceZ: number;
  }

  let standupActive = false;
  let standupViewerX = STANDUP_VIEWER.x;
  let standupViewerZ = STANDUP_VIEWER.z;
  let standupFocusedActorId: string | null = null;
  let standupHasAllocatedSlots = false;
  const standupParticipants = new Map<string, StandupParticipantRuntime>();
  const standupDismissals = new Map<string, StandupDismissRuntime>();
  interface RoundtableParticipantEntry {
    state: RoundtableActorPresentationState;
    speakTimer: number;
    reactTimer: number;
    reactionKind: "wave" | "clap";
    lookAtActorId: string | null;
    seated: boolean;
    targetX: number;
    targetZ: number;
  }
  let roundtableActive = false;
  const roundtableParticipants = new Map<string, RoundtableParticipantEntry>();
  const huddleActivityTracker = new Map<string, { activity: string; calloutCooldown: number }>();
  const huddleGroupsScratch = new Map<string, LiveActorMotion[]>();
  const huddleSlotScratch = new Map<string, { x: number; z: number; hubX: number; hubZ: number }>();
  let huddleSlotsDirty = true;
  let lastHuddleIsWalkable: ((x: number, z: number) => boolean) | null = null;
  let lockedFormationFlags = new Uint8Array(32);

  // 프레임당 0-GC 액터 연출 정책 스크래치 객체
  const workCtxScratch: {
    state: WorldActorSpec["state"];
    activity: WorldActorSpec["activity"];
    workStep: string | null;
  } = {
    state: "idle",
    activity: null,
    workStep: null,
  };
  const standupPolicyScratch: {
    status: StandupPresentationPolicyInput["status"];
    isFocused: boolean;
    isCleared: boolean;
    attentionCount: number;
    celebrating: boolean;
  } = {
    status: "idle",
    isFocused: false,
    isCleared: false,
    attentionCount: 0,
    celebrating: false,
  };
  const roundtablePolicyScratch: {
    activity: RoundtablePresentationPolicyInput["activity"];
    seatKind: RoundtablePresentationPolicyInput["seatKind"];
    isSpeakingNow: boolean;
    isReactingNow: boolean;
    reactionKind: RoundtablePresentationPolicyInput["reactionKind"];
  } = {
    activity: "listening",
    seatKind: "stool",
    isSpeakingNow: false,
    isReactingNow: false,
    reactionKind: undefined,
  };
  const presentationInputScratch: {
    -readonly [K in keyof ActorPresentationInput]: ActorPresentationInput[K];
  } = {
    state: "idle",
    activity: null,
    workStep: null,
    needsAttention: false,
    focused: false,
    moving: false,
    sprinting: false,
    celebrating: false,
    photoPose: false,
    emoteKind: null,
    emoteRemainingSec: 0,
    emoteElapsedSec: 0,
    standup: null,
    roundtable: null,
    surprised: false,
    shaking: false,
    bantering: false,
    speaking: false,
    sleeping: false,
    inAttentionRange: false,
  };
  const presentationOutScratch: MutableActorPresentation = {
    worldAnim: "idle",
    expression: "normal",
    blush: 0,
    animPhase: 0,
    working: false,
    attentionBeckon: false,
  };
  const projectiles: FlyingProjectile[] = [];
  const particles: BurstParticle[] = [];
  const pendingTimers = new Set<number>();
  let currentWeather: WorldWeatherMode = "clear";
  let companionActorIds: string[] = [];
  const activityLeasedTargets = new Map<
    string,
    { tx: number; tz: number; faceX?: number | undefined; faceZ?: number | undefined }
  >();
  const activityHiddenLabels = new Set<string>();
  const activityMounts = new Map<string, () => WorldMonggleSeatPose | null>();
  const activityLandings = new Map<string, {
    x: number; y: number; z: number; toX: number; toZ: number; age: number; duration: number;
  }>();
  let lastCompanionGroundHeight: ((x: number, z: number) => number) | null = null;
  const companionStates = new Map<string, {
    barrelDelay: number;
    barrelTimer: number;
    prevHeroLand: boolean;
    sparkleAccum: number;
    worldY: number;
    worldYInit: boolean;
  }>();
  let welcomeBriefing: {
    actorId: string;
    targetX: number;
    targetZ: number;
    lookX: number;
    lookZ: number;
    speech: string;
    timer: number;
    arrived: boolean;
  } | null = null;

  function getOrCreateCompanionState(actorId: string) {
    let cs = companionStates.get(actorId);
    if (!cs) {
      cs = {
        barrelDelay: 0,
        barrelTimer: 0,
        prevHeroLand: false,
        sparkleAccum: 0,
        worldY: 0,
        worldYInit: false,
      };
      companionStates.set(actorId, cs);
    }
    return cs;
  }

  function getOrCreateAnimState(actorId: string): ActorAnimState {
    let st = animStates.get(actorId);
    if (!st) {
      st = {
        ...createActorReactionTimers(),
        banterTimer: 0,
        banterPartnerX: null,
        banterPartnerZ: null,
        photoPoseTimer: 0,
        photoLookX: null,
        photoLookZ: null,
        sleepyTimer: 0,
        wasSleeping: false,
        sleepFxAccum: 0,
        shakeTimer: 0,
        shakeCooldown: 7 + Math.random() * 11,
        shakeFxAccum: 0,
      };
      animStates.set(actorId, st);
    }
    return st;
  }

  function triggerActorEmote(actorId: string, kind: ActorEmoteKind, durationSec: number): void {
    const st = getOrCreateAnimState(actorId);
    triggerActorEmoteTimers(st, kind, durationSec);
    st.sleepyTimer = 0;
    st.wasSleeping = false;
  }

  const projGeo = new BoxGeometry(0.36, 0.14, 0.52);
  const partGeo = new SphereGeometry(0.11, 8, 6);
  const projMatCache = new Map<number, MeshStandardMaterial>();

  const particleMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vInstColor;
out float vNearFade;

void main() {
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec3 centerView = (mv * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float camDist = length(centerView);
    float nearFade = smoothstep(2.2, 5.2, camDist);
    float nearScale = nearFade * mix(0.42, 0.78, smoothstep(2.2, 10.0, camDist));
    vec4 mvPos = mv * vec4(position * nearScale, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float camDist = length(mvPos.xyz);
    float nearFade = smoothstep(2.2, 5.2, camDist);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  vNearFade = nearFade;
  #ifdef USE_INSTANCING_COLOR
    vInstColor = instanceColor;
  #else
    vInstColor = vec3(1.0);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`,
    fragmentShader: /* glsl */ `
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
in float vNearFade;
out vec4 fragColor;

void main() {
  if (vNearFade <= 0.004) discard;
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float coreSoft = pow(clamp(ndv, 0.0, 1.0), 1.25);
  vec3 col = mix(vInstColor * 0.92, min(vInstColor * 1.08 + vec3(0.08), vec3(1.0)), coreSoft * 0.35);
  float alpha = clamp(vNearFade * (0.20 + coreSoft * 0.80) * 0.82, 0.0, 0.82);
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`,
  });
  const particleInstanced = new InstancedMesh(partGeo, particleMat, MAX_PARTICLES);
  particleInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  particleInstanced.frustumCulled = false;
  particleInstanced.count = 0;
  particleInstanced.visible = false;
  fxGroup.add(particleInstanced);

  // (#5) 종이 풍등 축제 단일 InstancedMesh 풀 (최대 64개, 0-GC, 비활성 시 Draw Call 0)
  const MAX_SKY_LANTERNS = 64;
  interface SkyLantern {
    x: number;
    y: number;
    z: number;
    vy: number;
    swayAmp: number;
    swayPhase: number;
    scale: number;
    life: number;
    maxLife: number;
    colorHex: number;
  }
  const skyLanterns: SkyLantern[] = [];
  const lanternGeo = new CylinderGeometry(0.12, 0.08, 0.24, 8);
  const lanternMat = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffae42,
    emissiveIntensity: 0.95,
    roughness: 0.55,
    transparent: true,
    opacity: 0.90,
  });
  const lanternInstanced = new InstancedMesh(lanternGeo, lanternMat, MAX_SKY_LANTERNS);
  lanternInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  lanternInstanced.frustumCulled = false;
  lanternInstanced.count = 0;
  lanternInstanced.visible = false;
  fxGroup.add(lanternInstanced);

  const pMat4 = new Matrix4();
  const pPos = new Vector3();
  const pQuat = new Quaternion();
  const pEuler = new Euler();
  const pScale = new Vector3();
  const pColor = new Color();
  // 초기 compileAsync 시점에 USE_INSTANCING_COLOR 매크로가 포함되도록 instanceColor 버퍼를 선할당한다.
  particleInstanced.setColorAt(0, pColor.setHex(0xffffff));
  if (particleInstanced.instanceColor) particleInstanced.instanceColor.needsUpdate = true;
  lanternInstanced.setColorAt(0, pColor.setHex(0xffffff));
  if (lanternInstanced.instanceColor) lanternInstanced.instanceColor.needsUpdate = true;

  const LANTERN_PALETTE = [0xfef08a, 0xfbbf24, 0xfb923c, 0xfda4af, 0xfde68a] as const;

  function launchSkyLanternFestival(x: number, z: number, count = 24): void {
    const clamped = Math.max(4, Math.min(40, count));
    for (let i = 0; i < clamped; i += 1) {
      const ang = (i / clamped) * Math.PI * 2 + Math.random() * 0.45;
      const rad = 3.2 + Math.random() * 8.5;
      const maxLife = 9.5 + Math.random() * 5.0;
      const item: SkyLantern = {
        x: x + Math.cos(ang) * rad,
        y: 2.0 + Math.random() * 2.2,
        z: z + Math.sin(ang) * rad,
        vy: 0.88 + Math.random() * 0.52,
        swayAmp: 0.28 + Math.random() * 0.30,
        swayPhase: Math.random() * Math.PI * 2,
        scale: 0.78 + Math.random() * 0.38,
        life: maxLife,
        maxLife,
        colorHex: LANTERN_PALETTE[i % LANTERN_PALETTE.length]!,
      };
      if (skyLanterns.length >= MAX_SKY_LANTERNS) {
        skyLanterns[i % MAX_SKY_LANTERNS] = item;
      } else {
        skyLanterns.push(item);
      }
    }
    spawnBurst(x, 2.2, z, 0xfbbf24, 14);
  }

  function getProjectileMaterial(colorHex: number): MeshStandardMaterial {
    let mat = projMatCache.get(colorHex);
    if (!mat) {
      mat = new MeshStandardMaterial({ color: colorHex, emissive: colorHex, emissiveIntensity: 1.15, roughness: 0.3 });
      projMatCache.set(colorHex, mat);
    }
    return mat;
  }

  function pushParticle(p: BurstParticle): void {
    if (particles.length >= MAX_PARTICLES) {
      // 풀 가득 시 가장 오래된 입자를 덮어써 메모리·draw call 상한을 일정하게 유지한다.
      particles[0] = p;
      return;
    }
    particles.push(p);
  }

  function scheduleTimeout(fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      pendingTimers.delete(id);
      fn();
    }, ms);
    pendingTimers.add(id);
  }

  function spawnBurst(x: number, y: number, z: number, colorHex: number, count = 18) {
    for (let i = 0; i < count; i += 1) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.5;
      const spd = 2.0 + Math.random() * 3.2;
      const col = i % 3 === 0 ? 0xfde047 : i % 3 === 1 ? colorHex : 0x7dd3fc;
      pushParticle({
        x,
        y,
        z,
        vx: Math.cos(ang) * spd,
        vy: 3.1 + Math.random() * 3.2,
        vz: Math.sin(ang) * spd,
        gravity: 4.2,
        scale: 0.75 + Math.random() * 0.65,
        life: 1.05,
        maxLife: 1.05,
        colorHex: col,
        glowBoost: 1.35,
      });
    }
  }

  function spawnDust(x: number, y: number, z: number) {
    pushParticle({
      x,
      y,
      z,
      vx: (Math.random() - 0.5) * 0.6,
      vy: 0.5 + Math.random() * 0.35,
      vz: (Math.random() - 0.5) * 0.6,
      gravity: 1.8,
      scale: 0.8,
      life: 0.40,
      maxLife: 0.40,
      colorHex: 0xf1f5f9,
      glowBoost: 1.0,
    });
  }

  function spawnTrailSparkle(
    x: number,
    y: number,
    z: number,
    colorHex: number,
    scale = 0.68,
    driftUp = true,
  ) {
    const ang = Math.random() * Math.PI * 2;
    const horiz = 0.16 + Math.random() * 0.28;
    pushParticle({
      x,
      y,
      z,
      vx: Math.cos(ang) * horiz,
      vy: driftUp ? 0.68 + Math.random() * 0.55 : 0.22 + Math.random() * 0.28,
      vz: Math.sin(ang) * horiz,
      gravity: driftUp ? -0.12 : 0.65,
      scale: scale * (0.82 + Math.random() * 0.36),
      life: 0.78 + Math.random() * 0.32,
      maxLife: 1.1,
      colorHex,
      glowBoost: 1.48,
    });
  }

  function emitWorkshopFx(x: number, y: number, z: number, kind: WorkshopFxKind) {
    if (kind === "smoke") {
      pushParticle({
        x: x + (Math.random() - 0.5) * 0.25,
        y,
        z: z + (Math.random() - 0.5) * 0.25,
        vx: 0.22 + (Math.random() - 0.5) * 0.28,
        vy: 0.95 + Math.random() * 0.45,
        vz: -0.14 + (Math.random() - 0.5) * 0.25,
        gravity: -0.25,
        scale: 1.15 + Math.random() * 0.55,
        life: 1.45,
        maxLife: 1.45,
        colorHex: 0xe2e8f0,
        glowBoost: 1.0,
      });
      return;
    }

    if (kind === "spark") {
      const count = 2;
      for (let i = 0; i < count; i += 1) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 0.9 + Math.random() * 1.4;
        pushParticle({
          x: x + (Math.random() - 0.5) * 0.3,
          y,
          z: z + (Math.random() - 0.5) * 0.3,
          vx: Math.cos(ang) * spd,
          vy: 2.3 + Math.random() * 1.6,
          vz: Math.sin(ang) * spd,
          gravity: 5.8,
          scale: 0.55 + Math.random() * 0.35,
          life: 0.52,
          maxLife: 0.52,
          colorHex: i === 0 ? 0xfbbf24 : 0xf97316,
          glowBoost: 1.5,
        });
      }
      return;
    }

    if (kind === "pulse") {
      const ang = Math.random() * Math.PI * 2;
      pushParticle({
        x: x + Math.cos(ang) * 0.45,
        y,
        z: z + Math.sin(ang) * 0.45,
        vx: Math.cos(ang) * 0.25,
        vy: 1.45 + Math.random() * 0.75,
        vz: Math.sin(ang) * 0.25,
        gravity: -0.15,
        scale: 0.72 + Math.random() * 0.35,
        life: 0.92,
        maxLife: 0.92,
        colorHex: 0x38bdf8,
        glowBoost: 1.45,
      });
      return;
    }

    if (kind === "alert") {
      const ang = Math.random() * Math.PI * 2;
      pushParticle({
        x: x + Math.cos(ang) * 0.32,
        y,
        z: z + Math.sin(ang) * 0.32,
        vx: Math.cos(ang) * 0.75,
        vy: 2.0 + Math.random() * 0.95,
        vz: Math.sin(ang) * 0.75,
        gravity: 3.4,
        scale: 0.78 + Math.random() * 0.32,
        life: 0.75,
        maxLife: 0.75,
        colorHex: 0xf43f5e,
        glowBoost: 1.55,
      });
      return;
    }

    // "ask" — 황금빛 질문 반짝임
    const ang = Math.random() * Math.PI * 2;
    pushParticle({
      x: x + Math.cos(ang) * 0.38,
      y,
      z: z + Math.sin(ang) * 0.38,
      vx: Math.cos(ang) * 0.18,
      vy: 1.35 + Math.random() * 0.65,
      vz: Math.sin(ang) * 0.18,
      gravity: -0.1,
      scale: 0.8 + Math.random() * 0.3,
      life: 1.05,
      maxLife: 1.05,
      colorHex: 0xfde047,
      glowBoost: 1.55,
    });
  }

  function launchProjectile(
    sx: number,
    sz: number,
    tx: number,
    tz: number,
    colorHex: number,
    speed: number,
    onArrive?: () => void,
    arcHeight = 3.5,
    trailColorHex: number | null = null,
  ) {
    const mesh = new Mesh(projGeo, getProjectileMaterial(colorHex));
    mesh.position.set(sx, 1.35, sz);
    fxGroup.add(mesh);
    projectiles.push({ sx, sz, tx, tz, t: 0, speed, arcHeight, trailColorHex, mesh, onArrive });
  }

  function spawnCourierArc(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    colorHex = 0x38bdf8,
  ) {
    const dist = Math.hypot(toX - fromX, toZ - fromZ);
    if (dist < 0.5) return;
    const arcHeight = Math.max(4.0, Math.min(9.4, dist * 0.26));
    const speed = Math.max(0.45, Math.min(1.18, 16 / Math.max(8, dist)));
    spawnBurst(fromX, 1.85, fromZ, 0xfef08a, 8);
    launchProjectile(
      fromX,
      fromZ,
      toX,
      toZ,
      colorHex,
      speed,
      () => {
        spawnBurst(toX, 1.85, toZ, colorHex, 16);
        spawnBurst(toX, 2.25, toZ, 0xfef08a, 8);
      },
      arcHeight,
      colorHex,
    );
  }

  function spawnLevelUpCelebration(x: number, z: number, colorHex = 0xfbbf24) {
    director.celebratingTimer = Math.max(director.celebratingTimer, 3.6);

    const emitStarburst = (bx: number, by: number, bz: number, count: number, burstScale: number) => {
      for (let i = 0; i < count; i += 1) {
        const ang = (i / count) * Math.PI * 2 + Math.random() * 0.35;
        const elev = 0.25 + Math.random() * 0.85;
        const spd = (2.1 + Math.random() * 3.1) * burstScale;
        const col = i % 4 === 0 ? 0xfef08a : i % 4 === 1 ? 0xfbbf24 : i % 4 === 2 ? colorHex : 0xffffff;
        pushParticle({
          x: bx,
          y: by,
          z: bz,
          vx: Math.cos(ang) * spd * Math.cos(elev),
          vy: 2.6 + Math.sin(elev) * spd * 1.15,
          vz: Math.sin(ang) * spd * Math.cos(elev),
          gravity: 4.1,
          scale: 0.78 + Math.random() * 0.62,
          life: 1.25 + Math.random() * 0.35,
          maxLife: 1.6,
          colorHex: col,
          glowBoost: 1.75,
        });
      }
    };

    // 1단계: 지상 중앙 황금 축포 + 상승 빛입자 회오리
    emitStarburst(x, 1.5, z, 28, 1.0);
    for (let i = 0; i < 18; i += 1) {
      const ang = (i / 18) * Math.PI * 2;
      const rad = 0.8 + (i % 3) * 0.55;
      pushParticle({
        x: x + Math.cos(ang) * rad,
        y: 0.35 + (i % 4) * 0.38,
        z: z + Math.sin(ang) * rad,
        vx: -Math.sin(ang) * 0.65,
        vy: 1.9 + Math.random() * 1.25,
        vz: Math.cos(ang) * 0.65,
        gravity: -0.35,
        scale: 0.68 + Math.random() * 0.38,
        life: 1.5 + Math.random() * 0.45,
        maxLife: 1.95,
        colorHex: i % 2 === 0 ? 0xfde047 : colorHex,
        glowBoost: 1.65,
      });
    }

    // 인근 사령관/구성원 기쁨 점프 + 환호 모션
    for (const m of motionList) {
      if (Math.hypot(m.x - x, m.z - z) < 9.5) {
        m.hopBoost = Math.max(m.hopBoost, 1.65);
        triggerActorEmote(m.spec.id, "cheer", 2.2);
      }
    }

    // 2~3단계: 공중 다중 황금 불꽃 연쇄 개화 (기존 InstancedMesh 풀 재사용, 머티리얼 생성 0)
    scheduleTimeout(() => {
      emitStarburst(x + 0.75, 2.9, z - 0.55, 22, 0.92);
    }, 260);
    scheduleTimeout(() => {
      emitStarburst(x - 0.7, 3.25, z + 0.55, 24, 0.96);
    }, 540);
  }

  let patrolSpawnOrder = 0;

  function buildWorldRoute(
    fromX: number,
    fromZ: number,
    dest: PatrolWaypoint,
    ownVillage: VillagePatrolPlan | null,
    destVillage: VillagePatrolPlan | null,
  ): PatrolWaypoint[] {
    const waypoints: PatrolWaypoint[] = [];
    const inOwnVillage = ownVillage !== null && Math.hypot(fromX - ownVillage.centerX, fromZ - ownVillage.centerZ) < ownVillage.radius + 0.8;
    const destInOwnVillage = ownVillage !== null && Math.hypot(dest.x - ownVillage.centerX, dest.z - ownVillage.centerZ) < ownVillage.radius + 0.8;

    let curX = fromX;
    let curZ = fromZ;

    // 1. 자기 마을 안에서 바깥으로 외출할 땐 정문 바깥을 경유해 담장을 돌아 나간다
    if (ownVillage && inOwnVillage && !destInOwnVillage) {
      waypoints.push(ownVillage.gateExit);
      curX = ownVillage.gateExit.x;
      curZ = ownVillage.gateExit.z;
    }

    // 2. 도착지가 특정 마을 안쪽이면 그 마을 정문 바깥을 먼저 경유할 예정
    const targetApproachX = destVillage && destVillage !== ownVillage
      ? destVillage.gateExit.x
      : ownVillage && destInOwnVillage && !inOwnVillage
        ? ownVillage.gateExit.x
        : dest.x;
    const targetApproachZ = destVillage && destVillage !== ownVillage
      ? destVillage.gateExit.z
      : ownVillage && destInOwnVillage && !inOwnVillage
        ? ownVillage.gateExit.z
        : dest.z;

    // 3. 시냇물 북쪽↔남쪽을 건너야 하면 가장 가까운 아치 목교 3단 포인트(진입→중앙→출구)를 경유한다 (4개 목교 지원)
    const curSouth = curZ > brookCenterZAt(curX);
    const dstSouth = targetApproachZ > brookCenterZAt(targetApproachX);
    if (curSouth !== dstSouth && BRIDGE_CROSSINGS.length > 0) {
      const midX = (curX + targetApproachX) * 0.5;
      let bridge = BRIDGE_CROSSINGS[0]!;
      let bestBridgeDist = Math.abs(midX - bridge.x);
      for (let bi = 1; bi < BRIDGE_CROSSINGS.length; bi += 1) {
        const candidate = BRIDGE_CROSSINGS[bi]!;
        const d = Math.abs(midX - candidate.x);
        if (d < bestBridgeDist) {
          bestBridgeDist = d;
          bridge = candidate;
        }
      }
      if (curSouth) {
        waypoints.push(bridge.south, bridge.mid, bridge.north);
      } else {
        waypoints.push(bridge.north, bridge.mid, bridge.south);
      }
    }

    // 4. 목적지 마을 정문 진입 경유
    if (destVillage && destVillage !== ownVillage) {
      waypoints.push(destVillage.gateExit);
    } else if (ownVillage && destInOwnVillage && !inOwnVillage) {
      waypoints.push(ownVillage.gateExit);
    }

    waypoints.push(dest);

    // 5. NavGrid A* + 여유공간 비용맵으로 각 구간을 세밀한 장애물 회피 경로로 확장 (모닥불↔벤치·우물↔우체통 좁은 포켓 근본 회피)
    if (!navGrid) return waypoints;
    const expanded: PatrolWaypoint[] = [];
    let segStartX = fromX;
    let segStartZ = fromZ;
    for (let wi = 0; wi < waypoints.length; wi += 1) {
      const anchor = waypoints[wi]!;
      const isFinal = wi === waypoints.length - 1;
      const subPath = navGrid.findPath(segStartX, segStartZ, anchor.x, anchor.z);
      for (let si = 0; si < subPath.length; si += 1) {
        const pt = subPath[si]!;
        const isLastSub = si === subPath.length - 1;
        const nextPt = !isLastSub ? subPath[si + 1]! : anchor;
        expanded.push({
          x: pt.x,
          z: pt.z,
          faceX: isFinal && isLastSub ? anchor.faceX : nextPt.x,
          faceZ: isFinal && isLastSub ? anchor.faceZ : nextPt.z,
        });
      }
      const tail = subPath[subPath.length - 1];
      segStartX = tail ? tail.x : anchor.x;
      segStartZ = tail ? tail.z : anchor.z;
    }
    return expanded.length > 0 ? expanded : waypoints;
  }

  function syncVillagePatrols(villages: readonly WorldVillageSpec[], zones?: readonly WorldZoneSpec[]) {
    huddleSlotsDirty = true;
    villagePatrolPlans.clear();
    if (zones) {
      outpostZoneCenters.clear();
      for (const z of zones) {
        if (z.kind === "outpost") {
          outpostZoneCenters.set(z.id, { x: z.x, z: z.z, radius: z.radius });
        }
      }
    }
    for (const v of villages) {
      const gateCos = Math.cos(v.gateAngle);
      const gateSin = Math.sin(v.gateAngle);
      const plazaPoint: PatrolWaypoint = {
        x: v.x + gateCos * 1.15,
        z: v.z + gateSin * 1.15,
        faceX: v.x + gateCos * 6.5,
        faceZ: v.z + gateSin * 6.5,
      };
      const gateExit: PatrolWaypoint = {
        x: v.x + gateCos * (v.radius + 2.35),
        z: v.z + gateSin * (v.radius + 2.35),
        faceX: v.x + gateCos * (v.radius + 7.5),
        faceZ: v.z + gateSin * (v.radius + 7.5),
      };

      const districtPoints: PatrolWaypoint[] = [];
      let activeWorkPoint: PatrolWaypoint | null = null;
      let highestTierPoint: PatrolWaypoint | null = null;
      let bestTier = -1;
      let bestEntries = -1;
      let topDistrictLabel: string | null = null;

      for (const d of v.districts) {
        const toCenterX = v.x - d.x;
        const toCenterZ = v.z - d.z;
        const len = Math.hypot(toCenterX, toCenterZ);
        const dirX = len > 0.01 ? toCenterX / len : Math.sin(d.rotationY);
        const dirZ = len > 0.01 ? toCenterZ / len : Math.cos(d.rotationY);
        // 건물 콜라이더(d.radius * 0.42 + actor 0.46) 바깥쪽 건물 정면 마당에 서도록 배치
        const standDist = Math.max(1.85, Math.min(d.radius * 0.78, 2.7));
        const wp: PatrolWaypoint = {
          x: d.x + dirX * standDist,
          z: d.z + dirZ * standDist,
          faceX: d.x,
          faceZ: d.z,
          districtId: d.id,
        };
        districtPoints.push(wp);

        if (!activeWorkPoint && (d.activeWorkStep !== null || d.needsAttention || d.hasError)) {
          activeWorkPoint = wp;
        }
        if (d.tier > bestTier || (d.tier === bestTier && d.totalEntries > bestEntries)) {
          bestTier = d.tier;
          bestEntries = d.totalEntries;
          highestTierPoint = wp;
          topDistrictLabel = d.label;
        }
      }

      // 마을 정문 안쪽 맞이 광장 & 좌우 산책 포인트를 추가해 1구역/0구역 마을도 활기차게 순회하도록 구성
      const strollRad = Math.max(2.6, Math.min(v.radius * 0.56, 5.2));
      const gateLookout: PatrolWaypoint = {
        x: v.x + gateCos * strollRad,
        z: v.z + gateSin * strollRad,
        faceX: v.x + gateCos * (v.radius + 4),
        faceZ: v.z + gateSin * (v.radius + 4),
      };
      const leftAngle = v.gateAngle + 1.05;
      const rightAngle = v.gateAngle - 1.05;
      districtPoints.push(
        gateLookout,
        {
          x: v.x + Math.cos(leftAngle) * (strollRad * 0.85),
          z: v.z + Math.sin(leftAngle) * (strollRad * 0.85),
          faceX: v.x,
          faceZ: v.z,
        },
        {
          x: v.x + Math.cos(rightAngle) * (strollRad * 0.85),
          z: v.z + Math.sin(rightAngle) * (strollRad * 0.85),
          faceX: v.x,
          faceZ: v.z,
        },
      );

      villagePatrolPlans.set(v.commodoreId, {
        commodoreId: v.commodoreId,
        label: v.label,
        overallTier: v.overallTier,
        totalEntries: v.totalEntries,
        topDistrictLabel,
        topDistrictTier: Math.max(0, bestTier),
        activeObjectiveCount: v.activeObjectiveCount,
        completedObjectiveCount: v.completedObjectiveCount,
        centerX: v.x,
        centerZ: v.z,
        radius: v.radius,
        plazaPoint,
        gateExit,
        districtPoints,
        workTarget: activeWorkPoint ?? highestTierPoint,
        villageWorkStep: v.workStep,
      });
    }
  }

  let roadsideChatTurn = 0;

  function buildRoadsideChatPair(
    planA: VillagePatrolPlan,
    planB: VillagePatrolPlan,
    nameA: string,
    nameB: string,
  ): readonly [string, string] {
    const turn = roadsideChatTurn++ % 4;
    const shortA = planA.topDistrictLabel
      ? (planA.topDistrictLabel.length > 14 ? `${planA.topDistrictLabel.slice(0, 13)}…` : planA.topDistrictLabel)
      : planA.label;
    const shortB = planB.topDistrictLabel
      ? (planB.topDistrictLabel.length > 14 ? `${planB.topDistrictLabel.slice(0, 13)}…` : planB.topDistrictLabel)
      : planB.label;

    if (turn === 0) {
      return [
        planA.topDistrictTier > 0
          ? `[greet] ${nameB}님! 우리 ${shortA} 벌써 T${planA.topDistrictTier}예요!`
          : `[greet] ${nameB}님! 곧 첫 영지를 개척할 거예요!`,
        planB.totalEntries > 0
          ? `[cheer] 우와! 여긴 총 ${planB.totalEntries.toLocaleString()}항목 정리 중이에요!`
          : `[cheer] 기대돼요! 여기도 새 임무를 기다리며 초원을 가꾸고 있어요!`,
      ];
    }
    if (turn === 1) {
      return [
        planA.activeObjectiveCount > 0
          ? `[quest] 지금 목표 ${planA.activeObjectiveCount}건 진행 중이에요!`
          : planB.overallTier > 0
            ? `[greet] ${nameB}님 마을(T${planB.overallTier}) 산책 왔어요!`
            : `[greet] ${nameB}님 새 초원 마을 구경하러 산책 왔어요!`,
        planB.completedObjectiveCount > 0
          ? `[party] 여긴 벌써 목표 ${planB.completedObjectiveCount}건 완수했죠!`
          : `[greet] ${nameA}님 반가워요! ${shortB}도 들러보세요!`,
      ];
    }
    if (turn === 2) {
      return [
        planA.totalEntries > 0
          ? `[chat] ${shortA} 쪽 ${planA.totalEntries.toLocaleString()}항목이 쑥쑥 자라네요!`
          : `[chat] ${shortA} 터를 닦으면서 첫 프로젝트를 기다리고 있어요!`,
        planA.overallTier > 0
          ? `[cheer] ${nameA}님 마을 T${planA.overallTier} 진짜 멋져요! 화이팅!`
          : `[cheer] ${nameA}님 마을 새 출발 응원해요! 곧 멋진 영지가 될 거예요!`,
      ];
    }
    return [
      `[greet] 오늘 초원 바람 좋죠, ${nameB}님?`,
      planB.topDistrictTier > 0
        ? `[greet] 네! ${shortB}(T${planB.topDistrictTier}) 돌보고 잠깐 나왔어요!`
        : `[greet] 네! 새 영지 개척 준비하고 잠깐 산책 나왔어요!`,
    ];
  }

  function getOrCreatePatrolState(m: LiveActorMotion): ActorPatrolState {
    let st = patrolStates.get(m.spec.id);
    if (!st) {
      const order = patrolSpawnOrder++;
      st = {
        // 입장 직후 0.4~1.8초 내 출발 — 약 1/3만 첫 이동에서 외출(광장 정원·스팟 점유 제한으로 18인 과밀집 차단)
        waitTimer: 0.4 + (order % 4) * 0.35 + Math.random() * 0.45,
        nextDistrictIdx: Math.floor(Math.random() * 6),
        awayFromHome: false,
        startWithExcursion: order % 3 === 0,
        playedRestBeat: false,
        leisureSprint: false,
        route: [],
        faceX: null,
        faceZ: null,
        lastX: m.x,
        lastZ: m.z,
        stuckTimer: 0,
        progressCheckX: m.x,
        progressCheckZ: m.z,
        progressCheckTimer: 0,
        goalDistCheckPrev: Infinity,
        replanCount: 0,
        greetCooldown: 0,
        chatPauseTimer: 0,
        chatFaceX: null,
        chatFaceZ: null,
        rallying: false,
        rallyArrived: false,
        rallyHoldTimer: 0,
        rallySpeech: null,
        rallyEmote: "cheer",
        workingCommute: false,
        lastWorkDistrictId: null,
        workFxCooldown: 0,
        pendingLeisureTag: null,
        leisureSpeechCooldown: 6 + (order % 4) * 4,
        returningFromRoundtable: false,
      };
      patrolStates.set(m.spec.id, st);
    }
    return st;
  }

  const crewSnapScratch: NavPoint = { x: 0, z: 0 };

  function getOrCreateCrewNavState(m: LiveActorMotion): CrewNavState {
    let st = crewNavStates.get(m.spec.id);
    if (!st) {
      st = {
        route: [],
        goalX: m.x,
        goalZ: m.z,
        mode: "idle",
        waitTimer: 1.8 + Math.random() * 2.6,
        progressCheckX: m.x,
        progressCheckZ: m.z,
        progressCheckTimer: 0,
        goalDistCheckPrev: Infinity,
        stuckTimer: 0,
        replanCount: 0,
        recoverCooldown: 0,
      };
      crewNavStates.set(m.spec.id, st);
    }
    return st;
  }

  /**
   * 지휘관·구성원용 NavGrid 기반 경로 계획(A* + 시냇물 목교 횡단 + 열린 셀 스냅).
   * 사령관과 동일한 여유공간 비용맵을 통과하므로 브리핑 테이블·울타리 뒤 좁은 틈에 끼이지 않는다.
   */
  function planCrewRoute(
    m: LiveActorMotion,
    crew: CrewNavState,
    rawDestX: number,
    rawDestZ: number,
    mode: CrewNavState["mode"],
    isWalkable: (x: number, z: number) => boolean,
  ): boolean {
    const destPt = navGrid ? navGrid.snapToOpen(rawDestX, rawDestZ, true, crewSnapScratch) : { x: rawDestX, z: rawDestZ };
    if (!isWalkable(destPt.x, destPt.z)) {
      crew.route.length = 0;
      crew.mode = mode;
      crew.goalX = m.x;
      crew.goalZ = m.z;
      m.tx = m.x;
      m.tz = m.z;
      return false;
    }
    const route = buildWorldRoute(
      m.x,
      m.z,
      { x: destPt.x, z: destPt.z, faceX: destPt.x, faceZ: destPt.z },
      null,
      null,
    );
    const first = route.shift();
    if (!first) {
      crew.route.length = 0;
      crew.mode = mode;
      crew.goalX = destPt.x;
      crew.goalZ = destPt.z;
      m.tx = destPt.x;
      m.tz = destPt.z;
    } else {
      m.tx = first.x;
      m.tz = first.z;
      crew.route = route.map((wp) => ({ x: wp.x, z: wp.z }));
      crew.mode = mode;
      crew.goalX = destPt.x;
      crew.goalZ = destPt.z;
    }
    crew.progressCheckX = m.x;
    crew.progressCheckZ = m.z;
    crew.progressCheckTimer = 0;
    crew.goalDistCheckPrev = Math.hypot(crew.goalX - m.x, crew.goalZ - m.z);
    crew.stuckTimer = 0;
    crew.replanCount = 0;
    return true;
  }

  function wrapRallyAzimuth(x: number, z: number, cx: number, cz: number): number {
    // 남쪽 반원(동 0 → 남 π/2 → 서 π)이 단조 증가하도록 [-π/2, 3π/2) 범위로 정렬해
    // 동·서 마을 사령관의 광장 중앙 X자 교차를 근본적으로 차단한다.
    const raw = Math.atan2(z - cz, x - cx);
    return raw < -Math.PI * 0.5 ? raw + Math.PI * 2 : raw;
  }

  /**
   * 광장 집결용 배타적 슬롯 할당기 (최소 간격 `minSlotDist >= 2.15m > minSep 1.62m` 보장).
   *
   * 1) 모닥불·벤치·우물·소집종·제독 위치를 피해 NavGrid 열린 셀(여유도>=2 우선)에서
   *    이미 예약된 슬롯과 겹치지 않는 좌표를 동심 반원 호로 탐색한다.
   * 2) 선정된 슬롯과 사령관을 광장 중심 방위각 순으로 1:1 매칭해 교차 충돌을 최소화한다.
   */
  function allocateExclusiveRallySlots(
    targets: readonly LiveActorMotion[],
    centerX: number,
    centerZ: number,
    baseRadius: number,
    zScale: number,
    arcPadRad: number,
  ): Map<string, { readonly x: number; readonly z: number }> {
    const count = targets.length;
    const allocated = new Map<string, { readonly x: number; readonly z: number }>();
    if (count === 0) return allocated;

    const ringRadii: readonly number[] = [
      baseRadius,
      baseRadius + 1.45,
      baseRadius + 2.85,
      Math.max(2.6, baseRadius - 1.15),
      baseRadius + 4.2,
      baseRadius + 5.6,
      baseRadius + 7.0,
      baseRadius + 8.4,
    ];
    const picked: Array<{ x: number; z: number; az: number }> = [];

    const isFarFromPicked = (x: number, z: number, minDist: number): boolean => {
      const minD2 = minDist * minDist;
      for (let pi = 0; pi < picked.length; pi += 1) {
        const p = picked[pi]!;
        const dx = x - p.x;
        const dz = z - p.z;
        if (dx * dx + dz * dz < minD2) {
          return false;
        }
      }
      return true;
    };

    const tryPickPass = (
      minClearance: number,
      minSlotDist: number,
      minPlayerDist: number,
      anglePad: number,
      fullCircle = false,
    ): void => {
      const minPlayerD2 = minPlayerDist * minPlayerDist;
      const angStart = fullCircle ? 0 : -anglePad;
      const angSpan = fullCircle ? Math.PI * 2 : Math.PI + anglePad * 2;
      const samplesPerRing = Math.max(20, count * 4);

      for (let ri = 0; ri < ringRadii.length && picked.length < count; ri += 1) {
        const r = ringRadii[ri]!;
        for (let si = 0; si <= samplesPerRing && picked.length < count; si += 1) {
          const u = fullCircle ? si / (samplesPerRing + 1) : si / samplesPerRing;
          const ang = angStart + u * angSpan;
          const cx = centerX + Math.cos(ang) * r;
          const cz = centerZ + Math.sin(ang) * (r * zScale);
          if (navGrid && !navGrid.isOpen(cx, cz, minClearance)) continue;
          const pdx = cx - lastPlayerX;
          const pdz = cz - lastPlayerZ;
          if (pdx * pdx + pdz * pdz < minPlayerD2) continue;
          if (isFarFromPicked(cx, cz, minSlotDist)) {
            picked.push({ x: cx, z: cz, az: wrapRallyAzimuth(cx, cz, centerX, centerZ) });
          }
        }
      }
    };

    // 1차: 여유도>=2, 슬롯 간격>=2.15m (minSep 1.62m 대비 0.53m 마진)
    tryPickPass(2, 2.15, 1.85, arcPadRad);
    // 2차: 인원이 많거나 광장이 혼잡할 때 측면 각도 확장 및 간격 소폭 완화
    if (picked.length < count) tryPickPass(2, 1.92, 1.5, arcPadRad + 0.45);
    if (picked.length < count) tryPickPass(1, 1.76, 1.2, arcPadRad + 0.75);
    if (picked.length < count) tryPickPass(1, 1.66, 1.0, 0, true);
    // 최후 폴백: snapToOpen 결과를 포함해 모든 후보에 기존 슬롯 최소 간격(minSlotDist)을 검사한다.
    let fallbackStep = 0;
    const maxFallbackSteps = Math.max(160, count * 16);
    while (picked.length < count && fallbackStep < maxFallbackSteps) {
      const ringOffset = Math.floor(fallbackStep / 18);
      const radius = baseRadius + 2.2 + ringOffset * 1.65;
      const ang = (fallbackStep % 18) * ((Math.PI * 2) / 18) + ringOffset * 0.23;
      const rawX = centerX + Math.cos(ang) * radius;
      const rawZ = centerZ + Math.sin(ang) * (radius * zScale);
      const s = navGrid ? navGrid.snapToOpen(rawX, rawZ, false) : { x: rawX, z: rawZ };
      const minFallbackDist = ringOffset < 4 ? 1.62 : 1.44;
      if (isFarFromPicked(s.x, s.z, minFallbackDist)) {
        picked.push({ x: s.x, z: s.z, az: wrapRallyAzimuth(s.x, s.z, centerX, centerZ) });
      }
      fallbackStep += 1;
    }
    // 극단적 혼잡 시에도 동일 좌표 중복을 방지하기 위해 외곽 비겹침 좌표로 보충한다.
    while (picked.length < count) {
      const idx = picked.length;
      const ang = idx * 2.399963229728653; // golden angle
      const radius = baseRadius + 4.5 + Math.sqrt(idx + 1) * 1.45;
      const rawX = centerX + Math.cos(ang) * radius;
      const rawZ = centerZ + Math.sin(ang) * (radius * zScale);
      picked.push({ x: rawX, z: rawZ, az: wrapRallyAzimuth(rawX, rawZ, centerX, centerZ) });
    }

    picked.sort((a, b) => a.az - b.az);
    const orderedActors = [...targets].sort(
      (a, b) => wrapRallyAzimuth(a.x, a.z, centerX, centerZ) - wrapRallyAzimuth(b.x, b.z, centerX, centerZ),
    );
    for (let i = 0; i < count; i += 1) {
      const actor = orderedActors[i]!;
      const slot = picked[i]!;
      allocated.set(actor.spec.id, { x: slot.x, z: slot.z });
    }
    return allocated;
  }

  function bringDistantCommodores(members: readonly LiveActorMotion[], centerX: number, centerZ: number): void {
    // 외곽 38m 초과 사령관은 먼저 광장 외곽 열린 셀로 합류시킨 뒤 방위각 기반 배타 슬롯을 매칭한다.
    for (const m of members) {
      const distToPlaza = Math.hypot(m.x - centerX, m.z - centerZ);
      if (distToPlaza > 38.0) {
        const dirX = (m.x - centerX) / distToPlaza;
        const dirZ = (m.z - centerZ) / distToPlaza;
        const warpDest = navGrid
          ? navGrid.snapToOpen(centerX + dirX * 15.0, centerZ + dirZ * 15.0, true)
          : { x: centerX + dirX * 15.0, z: centerZ + dirZ * 15.0 };
        m.x = warpDest.x;
        m.z = warpDest.z;
        spawnBurst(m.x, 1.4, m.z, 0xfde047, 8);
      }
    }
  }

  function rallyAllToPlaza(): void {
    standupDismissals.clear();
    const commodores = motionList.filter((m) => m.spec.role === "commodore" && !m.dutyPhase);
    if (commodores.length === 0) return;

    const count = commodores.length;
    const { x: centerX, z: centerZ } = PLAZA.emergency;
    if (NAVAL_BASE_ENABLED) bringDistantCommodores(commodores, centerX, centerZ);
    const arcRadius = Math.min(5.0, 3.3 + count * 0.22);
    const slotMap = allocateExclusiveRallySlots(commodores, centerX, centerZ, arcRadius, 0.84, 0.24);

    spawnBurst(PLAZA.burst.x, 2.2, PLAZA.burst.z, 0xfbbf24, 24);

    for (let i = 0; i < count; i += 1) {
      const m = commodores[i]!;
      const slot = slotMap.get(m.spec.id) ?? { x: centerX, z: centerZ + arcRadius };
      const slotWp: PatrolWaypoint = {
        x: slot.x,
        z: slot.z,
        faceX: PLAZA.salute.x,
        faceZ: PLAZA.salute.z,
      };

      const plan = m.spec.commodoreId ? villagePatrolPlans.get(m.spec.commodoreId) : undefined;
      const ps = getOrCreatePatrolState(m);
      ps.chatPauseTimer = 0;
      ps.workingCommute = false;
      ps.rallying = true;
      ps.rallyArrived = false;
      ps.rallyHoldTimer = 9.0;
      ps.rallySpeech = null;
      ps.rallyEmote = "cheer";
      ps.awayFromHome = true;
      ps.stuckTimer = 0;
      ps.progressCheckTimer = 0;
      ps.progressCheckX = m.x;
      ps.progressCheckZ = m.z;
      ps.goalDistCheckPrev = Infinity;
      ps.replanCount = 0;

      if (plan) {
        const route = buildWorldRoute(m.x, m.z, slotWp, plan, null);
        const firstHop = route.shift();
        if (firstHop) {
          m.tx = firstHop.x;
          m.tz = firstHop.z;
          ps.faceX = firstHop.faceX;
          ps.faceZ = firstHop.faceZ;
          ps.route = route;
        }
      } else {
        m.tx = slot.x;
        m.tz = slot.z;
        ps.faceX = PLAZA.salute.x;
        ps.faceZ = PLAZA.salute.z;
        ps.route = [];
      }

      m.hopBoost = Math.max(m.hopBoost, 1.3);
      if (m.speechTimer < 900) {
        m.speech = NAVAL_BASE_ENABLED ? "[rally] 긴급 소집! 해군기지로 집결합니다!" : "[rally] 긴급 소집! 중앙 광장으로 집결합니다!";
        m.speechTimer = 3.2;
      }
    }
  }

  function triggerParadeBellRally(bellX: number, bellZ: number, speech: string): number {
    standupDismissals.clear();
    const idleCommodores = motionList.filter(
      (m) =>
        m.spec.role === "commodore"
        && !m.dutyPhase
        && m.spec.state !== "running"
        && m.spec.activity === null
        && !m.spec.needsAttention,
    );
    if (idleCommodores.length === 0) return 0;

    const count = idleCommodores.length;
    const { x: centerX, z: centerZ } = PLAZA.bellRally;
    const arcRadius = Math.min(5.2, 3.3 + count * 0.24);

    spawnBurst(bellX, 2.35, bellZ, 0xfde047, 26);

    bringDistantCommodores(idleCommodores, centerX, centerZ);

    // 가까운 상위 3명만 다채로운 환호 대사 담당(중복 말풍선 방지), 슬롯은 방위각 순 비교차 배정
    idleCommodores.sort(
      (a, b) => Math.hypot(a.x - centerX, a.z - centerZ) - Math.hypot(b.x - centerX, b.z - centerZ),
    );
    const isAsciiSpeech = /^[\x20-\x7e]+$/u.test(speech);
    const rallyVariations: readonly string[] = isAsciiSpeech
      ? [speech, "Joined at the Plaza!", "Ready for orders!"]
      : [speech, "광장으로 합류했습니다!", "출격 준비 완료!"];
    const slotMap = allocateExclusiveRallySlots(idleCommodores, centerX, centerZ, arcRadius, 0.85, 0.26);

    for (let i = 0; i < count; i += 1) {
      const m = idleCommodores[i]!;
      const slot = slotMap.get(m.spec.id) ?? { x: centerX, z: centerZ + arcRadius };
      const slotWp: PatrolWaypoint = {
        x: slot.x,
        z: slot.z,
        faceX: bellX,
        faceZ: bellZ,
      };

      const plan = m.spec.commodoreId ? villagePatrolPlans.get(m.spec.commodoreId) : undefined;
      const ps = getOrCreatePatrolState(m);
      ps.chatPauseTimer = 0;
      ps.workingCommute = false;
      ps.rallying = true;
      ps.rallyArrived = false;
      ps.rallyHoldTimer = 14.0;
      ps.rallySpeech = i < 3 ? rallyVariations[i]! : null;
      ps.rallyEmote = i % 2 === 0 ? "cheer" : "wave";
      ps.awayFromHome = true;
      ps.stuckTimer = 0;
      ps.progressCheckTimer = 0;
      ps.progressCheckX = m.x;
      ps.progressCheckZ = m.z;
      ps.goalDistCheckPrev = Infinity;
      ps.replanCount = 0;

      if (plan) {
        const route = buildWorldRoute(m.x, m.z, slotWp, plan, null);
        const firstHop = route.shift();
        if (firstHop) {
          m.tx = firstHop.x;
          m.tz = firstHop.z;
          ps.faceX = firstHop.faceX;
          ps.faceZ = firstHop.faceZ;
          ps.route = route;
        }
      } else {
        m.tx = slot.x;
        m.tz = slot.z;
        ps.faceX = bellX;
        ps.faceZ = bellZ;
        ps.route = [];
      }

      m.hopBoost = Math.max(m.hopBoost, 1.35);
    }

    director.celebratingTimer = Math.max(director.celebratingTimer, 2.8);
    return count;
  }

  function resolveFieldActivityCallout(activity: string | null): string {
    switch (activity) {
      case "think":
        return "[think] 설계와 전략을 정리 중이에요!";
      case "read":
        return "[read] 관련 코드를 꼼꼼히 분석 중이에요!";
      case "edit":
        return "[edit] 핵심 구현을 다듬고 있어요!";
      case "run":
        return "[run] 테스트 검증을 실행 중이에요!";
      case "review":
        return "[review] 결과물을 꼼꼼히 검토 중이에요!";
      case "fetch":
        return "[fetch] 최신 자료를 확인하고 있어요!";
      case "delegate":
        return "[delegate] 팀원들과 작전을 조율 중이에요!";
      default:
        return "[work] 작전 목표를 진행 중이에요!";
    }
  }

  function resolveLeisureArrivalLine(tag: LeisureSpotTag): string | null {
    switch (tag) {
      case "pond":
        return "[chat] 별빛 연못 비단잉어가 참 평화롭네요~";
      case "campfire":
        return "[chat] 모닥불이 따뜻해서 잠깐 쉬어갈게요!";
      case "brook":
        return "[chat] 시냇물 소리가 기분 좋네요~";
      default:
        return null;
    }
  }

  function reactToPlayerEmote(emote: WorldPlayerEmote, playerPos: Vector3): void {
    const burstColor = emote === "wave" ? 0x38bdf8 : emote === "cheer" ? 0xfbbf24 : 0xe879f9;
    spawnBurst(playerPos.x, playerPos.y + 1.35, playerPos.z, burstColor, 16);

    const waveLines = ["[greet] 안녕하세요 제독님!", "[greet] 반가워요! 오늘도 화이팅!"] as const;
    const cheerLines = ["[cheer] 함대 파이팅! 최고예요!", "[cheer] 기운이 불끈 나네요!"] as const;
    const jumpLines = ["[highfive] 같이 점프!! 얏호!", "[party] 껑충! 신난다!"] as const;
    const lines = emote === "wave" ? waveLines : emote === "cheer" ? cheerLines : jumpLines;

    let reacted = 0;
    for (const m of motionList) {
      if (Math.hypot(m.x - playerPos.x, m.z - playerPos.z) > 9.5) continue;
      m.hopBoost = Math.max(m.hopBoost, emote === "jump" ? 1.85 : emote === "cheer" ? 1.65 : 1.35);
      m.yaw = Math.atan2(playerPos.x - m.x, playerPos.z - m.z);
      triggerActorEmote(
        m.spec.id,
        emote === "wave" ? "wave" : emote === "cheer" ? "cheer" : "spin",
        emote === "jump" ? 1.6 : 1.9,
      );
      if (m.speechTimer < 900) {
        m.speech = lines[reacted % lines.length]!;
        m.speechTimer = 3.2;
      }
      const ps = patrolStates.get(m.spec.id);
      if (ps && !ps.rallying && !ps.workingCommute) {
        ps.chatPauseTimer = Math.max(ps.chatPauseTimer, 2.2);
        ps.chatFaceX = playerPos.x;
        ps.chatFaceZ = playerPos.z;
      }
      reacted += 1;
    }
  }

  function reactToMeteorLanding(impactX: number, impactZ: number): void {
    for (const m of motionList) {
      const d = Math.hypot(m.x - impactX, m.z - impactZ);
      if (d > 16.0) continue;
      m.yaw = Math.atan2(impactX - m.x, impactZ - m.z);
      m.hopBoost = Math.max(m.hopBoost, 1.28);
      const anim = getOrCreateAnimState(m.spec.id);
      anim.surprisedTimer = 0.45;
      const ps = patrolStates.get(m.spec.id);
      if (ps && !ps.rallying) {
        ps.chatPauseTimer = Math.max(ps.chatPauseTimer, 2.1);
        ps.chatFaceX = impactX;
        ps.chatFaceZ = impactZ;
      }
      const actorId = m.spec.id;
      scheduleTimeout(() => {
        const cur = motions.get(actorId);
        if (!cur) return;
        cur.hopBoost = Math.max(cur.hopBoost, 1.18);
        triggerActorEmote(actorId, "cheer", 1.6);
        spawnBurst(cur.x, 1.45, cur.z, 0xfde047, 6);
      }, 450);
    }
  }

  function reactToStarTakeoff(x: number, z: number): void {
    for (const m of motionList) {
      const d = Math.hypot(m.x - x, m.z - z);
      if (d > 14.0) continue;
      m.yaw = Math.atan2(x - m.x, z - m.z);
      m.hopBoost = Math.max(m.hopBoost, 0.85);
      const anim = getOrCreateAnimState(m.spec.id);
      anim.surprisedTimer = 0.45;
      const ps = patrolStates.get(m.spec.id);
      if (ps && !ps.rallying) {
        ps.chatPauseTimer = Math.max(ps.chatPauseTimer, 2.35);
        ps.chatFaceX = x;
        ps.chatFaceZ = z;
      }
      const actorId = m.spec.id;
      scheduleTimeout(() => {
        const cur = motions.get(actorId);
        if (!cur) return;
        cur.hopBoost = Math.max(cur.hopBoost, 0.72);
        triggerActorEmote(actorId, "wave", 1.85);
      }, 450);
    }
  }

  function celebrateObjectiveDone(x: number, z: number, colorHex = 0xfbbf24) {
    spawnLevelUpCelebration(x, z, colorHex);
    launchSkyLanternFestival(x, z, 18);
    for (const m of motionList) {
      if (Math.hypot(m.x - x, m.z - z) <= 18.0) {
        m.hopBoost = Math.max(m.hopBoost, 1.55);
        triggerActorEmote(m.spec.id, "cheer", 2.8);
      }
    }
  }

  function setCompanionActors(actorIds: readonly string[]): void {
    const nextIds: string[] = [];
    const nextSet = new Set<string>();
    for (const rawId of actorIds) {
      if (!rawId || nextSet.has(rawId)) continue;
      nextSet.add(rawId);
      nextIds.push(rawId);
    }

    if (
      nextIds.length === companionActorIds.length
      && nextIds.every((id, i) => companionActorIds[i] === id)
    ) {
      return;
    }

    const prevSet = new Set(companionActorIds);
    for (const prevId of companionActorIds) {
      if (nextSet.has(prevId)) continue;
      companionStates.delete(prevId);
      const prev = motions.get(prevId);
      if (prev) {
        prev.flightAlt = 0;
        prev.flightRoll = 0;
        prev.flightPitch = 0;
        const ps = patrolStates.get(prevId);
        if (ps) {
          ps.route.length = 0;
          ps.waitTimer = 0.6;
        }
      }
    }

    companionActorIds = nextIds;

    for (const nextId of nextIds) {
      if (prevSet.has(nextId)) continue;
      companionStates.set(nextId, {
        barrelDelay: 0,
        barrelTimer: 0,
        prevHeroLand: false,
        sparkleAccum: 0,
        worldY: 0,
        worldYInit: false,
      });
      const next = motions.get(nextId);
      if (next) {
        next.hopBoost = Math.max(next.hopBoost, 1.35);
        triggerActorEmote(nextId, "cheer", 1.2);
        spawnBurst(next.x, 1.5, next.z, 0xfde047, 12);
      }
    }
  }

  function getCompanionActorIds(): readonly string[] {
    return companionActorIds;
  }

  function triggerPhotoGroupPose(cameraX: number, cameraZ: number): number {
    let posed = 0;
    for (const m of motionList) {
      if (Math.hypot(m.x - cameraX, m.z - cameraZ) > 18.0) continue;
      const anim = getOrCreateAnimState(m.spec.id);
      anim.photoPoseTimer = 2.8;
      anim.photoLookX = cameraX;
      anim.photoLookZ = cameraZ;
      m.hopBoost = Math.max(m.hopBoost, 1.25);
      m.yaw = Math.atan2(cameraX - m.x, cameraZ - m.z);
      triggerActorEmote(m.spec.id, "cheer", 2.8);
      const ps = patrolStates.get(m.spec.id);
      if (ps && !ps.rallying) {
        ps.chatPauseTimer = Math.max(ps.chatPauseTimer, 2.8);
        ps.chatFaceX = cameraX;
        ps.chatFaceZ = cameraZ;
      }
      posed += 1;
    }
    return posed;
  }

  function triggerAdmiralEmoteReaction(playerX: number, playerZ: number, emote: string): number {
    const burstColor = emote === "wave"
      ? 0x38bdf8
      : emote === "stardust" || emote === "cheer"
        ? 0xfde047
        : emote === "twirl"
          ? 0xe879f9
          : 0x34d399;
    spawnBurst(playerX, 1.5, playerZ, burstColor, emote === "stardust" ? 26 : 16);

    let reacted = 0;
    for (const m of motionList) {
      if (Math.hypot(m.x - playerX, m.z - playerZ) > 11.0) continue;
      m.yaw = Math.atan2(playerX - m.x, playerZ - m.z);
      m.hopBoost = Math.max(m.hopBoost, emote === "twirl" ? 1.75 : emote === "sit" ? 0.45 : 1.35);
      const mappedKind: "wave" | "cheer" | "spin" | "sit" =
        emote === "wave"
          ? "wave"
          : emote === "twirl"
            ? "spin"
            : emote === "sit"
              ? "sit"
              : "cheer";
      triggerActorEmote(m.spec.id, mappedKind, emote === "sit" ? 2.6 : 1.9);
      const ps = patrolStates.get(m.spec.id);
      if (ps && !ps.rallying && !ps.workingCommute) {
        ps.chatPauseTimer = Math.max(ps.chatPauseTimer, 2.2);
        ps.chatFaceX = playerX;
        ps.chatFaceZ = playerZ;
      }
      reacted += 1;
    }
    return reacted;
  }

  function triggerWelcomeBriefing(playerX: number, playerZ: number, speech: string): string | null {
    if (standupActive || standupDismissals.size > 0) return null;
    let best: LiveActorMotion | null = null;
    let bestDist = Infinity;
    for (const m of motionList) {
      if (m.spec.role !== "commodore" || m.dutyPhase) continue;
      const d = Math.hypot(m.x - playerX, m.z - playerZ);
      if (d < bestDist) {
        bestDist = d;
        best = m;
      }
    }
    if (!best) return null;

    const dx = best.x - playerX;
    const dz = best.z - playerZ;
    const d = Math.hypot(dx, dz);
    const dirX = d > 0.2 ? dx / d : 0.32;
    const dirZ = d > 0.2 ? dz / d : -0.95;
    const targetX = playerX + dirX * 2.4;
    const targetZ = playerZ + dirZ * 2.4;

    // 88m 넓은 맵에서 먼 마을 사령관도 ~1.2초 안에 달려오도록 14m 초과 시 반짝이며 근접 위치로 합류
    if (d > 14.0) {
      best.x = playerX + dirX * 7.4;
      best.z = playerZ + dirZ * 7.4;
      spawnBurst(best.x, 1.4, best.z, 0xfde047, 10);
    }

    welcomeBriefing = {
      actorId: best.spec.id,
      targetX,
      targetZ,
      lookX: playerX,
      lookZ: playerZ,
      speech,
      timer: 7.2,
      arrived: false,
    };
    return best.spec.id;
  }

  function triggerSquadronRingBoost(): number {
    let boosted = 0;
    for (let i = 0; i < companionActorIds.length; i += 1) {
      const id = companionActorIds[i]!;
      const m = motions.get(id);
      if (!m || m.flightAlt <= 1.2) continue;
      const cs = getOrCreateCompanionState(id);
      const rank = Math.floor(i / 2);
      const side = i % 2 === 0 ? 1 : -1;
      cs.barrelDelay = 0.04 + rank * 0.055 + (side < 0 ? 0.02 : 0);
      cs.barrelTimer = 0;
      m.hopBoost = Math.max(m.hopBoost, 1.15);
      m.expression = "happy";
      m.blush = 0.82;
      const burstGy = lastCompanionGroundHeight ? Math.max(-0.05, lastCompanionGroundHeight(m.x, m.z)) : 0;
      spawnBurst(m.x, burstGy + m.flightAlt + 0.55, m.z, 0xfde047, 12);
      boosted += 1;
    }
    return boosted;
  }

  function resolveStandupViewerPoint(): { readonly x: number; readonly z: number } {
    const useLivePlayer =
      lastPlayerZ > -0.8
      && Math.hypot(lastPlayerX - standupViewerX, lastPlayerZ - standupViewerZ) < 11.0;
    return useLivePlayer
      ? { x: lastPlayerX, z: lastPlayerZ }
      : { x: standupViewerX, z: standupViewerZ };
  }

  function isClearOfStandupPlazaProps(
    x: number,
    z: number,
    viewerX: number,
    viewerZ: number,
  ): boolean {
    // 좌측 사이드바·우물/가로등 뒤(x < -4.6) 및 우측 외곽(x > 8.5) 화면 이탈·가림 방지
    if (x < PLAZA.standup.x - 4.6 || x > PLAZA.standup.x + 8.5) return false;
    const camZ = viewerZ + 10.0;
    if (Math.hypot(x - PLAZA_LAYOUT.campfire.x, z - PLAZA_LAYOUT.campfire.z) < 2.40) return false;
    // 석조 우물 기단·지붕 충돌 반경 및 점호 카메라 시선 뒤쪽 음영 구역 회피
    if (Math.hypot(x - PLAZA_LAYOUT.well.x, z - PLAZA_LAYOUT.well.z) < 2.75) return false;
    if (z < PLAZA_LAYOUT.well.z + 0.45 && z > PLAZA_LAYOUT.well.z - 4.5) {
      const t = (z - camZ) / (PLAZA_LAYOUT.well.z - camZ);
      const wellRayX = viewerX + t * (PLAZA_LAYOUT.well.x - viewerX);
      if (x < wellRayX + 2.55) return false;
    }
    if (Math.hypot(x - MAILBOX_POS.x, z - MAILBOX_POS.z) < 1.85) return false;
    // 우체통(MAILBOX_POS) 정면 카메라 시선 뒤쪽·옆 얼굴 가림 구역 회피
    if (z < MAILBOX_POS.z + 0.35 && z > MAILBOX_POS.z - 2.8) {
      const t = (z - camZ) / (MAILBOX_POS.z - camZ);
      const mailRayX = viewerX + t * (MAILBOX_POS.x - viewerX);
      if (Math.abs(x - mailRayX) < 1.45) return false;
    }
    if (Math.hypot(x - PARADE_BELL_POS.x, z - PARADE_BELL_POS.z) < 2.45) return false;
    // 소집 종루(PARADE_BELL_POS) 정면 시야 뒤쪽 음영 구역 회피
    if ((!NAVAL_BASE_ENABLED || x > PARADE_BELL_POS.x - 1.0) && x < PARADE_BELL_POS.x + 1.0 && z > PARADE_BELL_POS.z - 2.65 && z < PARADE_BELL_POS.z + 0.7) return false;
    if (Math.hypot(x - WORLD_NOTICE_BOARD_POS.x, z - WORLD_NOTICE_BOARD_POS.z) < 2.05) return false;
    // 계절 광장 메인 트리(christmas-decorations.ts: (4.7, -4.6)) 기단 및 점호 카메라 시선 뒤쪽(z ≈ -7) 가림 구역 회피
    const { x: heroTreeX, z: heroTreeZ } = PLAZA.tree;
    if (Math.hypot(x - heroTreeX, z - heroTreeZ) < 1.85) return false;
    if (z < heroTreeZ + 0.35 && z > heroTreeZ - 3) {
      const t = (z - camZ) / (heroTreeZ - camZ);
      const treeRayX = viewerX + t * (heroTreeX - viewerX);
      if (Math.abs(x - treeRayX) < 2.05) return false;
    }
    if (Math.hypot(x - PLAZA_LAYOUT.guildHall.x, z - (PLAZA_LAYOUT.guildHall.z + 0.15)) < 3.58) return false;
    if (Math.hypot(x - PLAZA_LAYOUT.windmill.x, z - PLAZA_LAYOUT.windmill.z) < 2.25) return false;
    if (Math.hypot(x - viewerX, z - viewerZ) < 2.15) return false;
    return true;
  }

  function createStandupParticipantRuntime(
    state: StandupActorPresentationState,
    indexHint: number,
    options?: {
      readonly baseX?: number;
      readonly baseZ?: number;
      readonly hasBaseSlot?: boolean;
      readonly stepX?: number;
      readonly stepZ?: number;
      readonly steppedForward?: boolean;
    },
  ): StandupParticipantRuntime {
    const baseX = options?.baseX ?? 0;
    const baseZ = options?.baseZ ?? 0;
    return {
      state,
      celebrateTimer: 0,
      baseX,
      baseZ,
      hasBaseSlot: options?.hasBaseSlot ?? false,
      stepX: options?.stepX ?? baseX,
      stepZ: options?.stepZ ?? baseZ,
      steppedForward: options?.steppedForward ?? state.isFocused,
      bellAlignDelay: 0,
      pendingBellWarp: false,
      moveElapsedSec: 0,
      idleLookOffsetYaw: (((indexHint % 5) - 2) * 0.08),
      idleLookTimer: 2.2 + (indexHint % 6) * 0.55,
    };
  }

  function assignStandupMoveTarget(
    m: LiveActorMotion,
    ps: ActorPatrolState,
    targetX: number,
    targetZ: number,
    viewerX: number,
    viewerZ: number,
  ): void {
    ps.route.length = 0;
    ps.faceX = viewerX;
    ps.faceZ = viewerZ;
    if (navGrid && !navGrid.hasLineOfSight(m.x, m.z, targetX, targetZ, true)) {
      const path = navGrid.findPath(m.x, m.z, targetX, targetZ);
      if (path.length > 0) {
        const first = path.shift()!;
        m.tx = first.x;
        m.tz = first.z;
        ps.route = path.map((pt) => ({
          x: pt.x,
          z: pt.z,
          faceX: viewerX,
          faceZ: viewerZ,
        }));
        return;
      }
    }
    m.tx = targetX;
    m.tz = targetZ;
  }

  function computeStandupStepForwardTarget(
    actorId: string | null,
    baseX: number,
    baseZ: number,
    viewerX: number,
    viewerZ: number,
  ): { readonly x: number; readonly z: number } {
    const dx = viewerX - baseX;
    const dz = viewerZ - baseZ;
    const len = Math.hypot(dx, dz);
    const dirX = len > 0.001 ? dx / len : 0;
    const dirZ = len > 0.001 ? dz / len : 1;
    const rightX = -dirZ;
    const rightZ = dirX;
    const minNeighborD2 = STANDUP_STEP_MIN_NEIGHBOR_DIST_M * STANDUP_STEP_MIN_NEIGHBOR_DIST_M;

    const isClearOfOtherSlots = (cx: number, cz: number): boolean => {
      if (actorId === null) return true;
      for (const [otherId, other] of standupParticipants.entries()) {
        if (otherId === actorId || !other.hasBaseSlot) continue;
        const ox = cx - other.baseX;
        const oz = cz - other.baseZ;
        if (ox * ox + oz * oz < minNeighborD2) return false;
      }
      return true;
    };

    for (let di = 0; di < STANDUP_STEP_FALLBACK_DISTS.length; di += 1) {
      const stepDist = STANDUP_STEP_FALLBACK_DISTS[di]!;
      for (let li = 0; li < STANDUP_STEP_LATERAL_OFFSETS.length; li += 1) {
        const lat = STANDUP_STEP_LATERAL_OFFSETS[li]!;
        const cx = baseX + dirX * stepDist + rightX * lat;
        const cz = baseZ + dirZ * stepDist + rightZ * lat;
        if (navGrid && !navGrid.isOpen(cx, cz, 1)) continue;
        if (!isClearOfStandupPlazaProps(cx, cz, viewerX, viewerZ)) continue;
        if (!isClearOfOtherSlots(cx, cz)) continue;
        return { x: cx, z: cz };
      }
    }
    // 모든 전진 후보가 장애물·이웃에 막혀 있으면 원위치에서 시선·반응만 수행한다.
    return { x: baseX, z: baseZ };
  }

  function executeStandupBellWarp(
    m: LiveActorMotion,
    entry: StandupParticipantRuntime,
    ps: ActorPatrolState,
    goalX: number,
    goalZ: number,
    viewerX: number,
    viewerZ: number,
  ): void {
    entry.pendingBellWarp = false;
    // 종 울림 리듬에 맞춰 슬롯 뒤쪽 열린 지점으로 합류한 뒤 짧은 보폭으로 정확히 정렬 안착한다.
    const rawStageX = goalX;
    const rawStageZ = goalZ - 1.55;
    let stageX = goalX;
    let stageZ = goalZ;
    if (
      (!navGrid || navGrid.isOpen(rawStageX, rawStageZ, 1))
      && isClearOfStandupPlazaProps(rawStageX, rawStageZ, viewerX, viewerZ)
    ) {
      stageX = rawStageX;
      stageZ = rawStageZ;
    } else if (navGrid) {
      const snapped = navGrid.snapToOpen(rawStageX, rawStageZ, false);
      if (Math.hypot(snapped.x - goalX, snapped.z - goalZ) <= 2.4) {
        stageX = snapped.x;
        stageZ = snapped.z;
      }
    }
    m.x = stageX;
    m.z = stageZ;
    m.tx = goalX;
    m.tz = goalZ;
    ps.route.length = 0;
    ps.faceX = viewerX;
    ps.faceZ = viewerZ;
    ps.progressCheckX = m.x;
    ps.progressCheckZ = m.z;
    ps.progressCheckTimer = 0;
    ps.goalDistCheckPrev = Infinity;
    ps.stuckTimer = 0;
    m.yaw = Math.atan2(viewerX - m.x, viewerZ - m.z);
    m.hopBoost = Math.max(m.hopBoost, 1.15);
    spawnBurst(m.x, 1.4, m.z, 0xfde047, 10);
  }

  function applyStandupFocusSelection(nextFocusedId: string | null, immediate: boolean): void {
    standupFocusedActorId = nextFocusedId;
    const viewer = resolveStandupViewerPoint();

    for (const [id, entry] of standupParticipants.entries()) {
      const shouldStep = id === nextFocusedId;
      if (entry.state.isFocused !== shouldStep) {
        entry.state = {
          ...entry.state,
          isFocused: shouldStep,
        };
      }
      const m = motions.get(id);
      if (!m) {
        entry.steppedForward = shouldStep;
        continue;
      }
      if (!entry.hasBaseSlot) {
        if (standupHasAllocatedSlots) {
          entry.baseX = m.x;
          entry.baseZ = m.z;
          entry.hasBaseSlot = true;
          const stepPos = computeStandupStepForwardTarget(id, entry.baseX, entry.baseZ, viewer.x, viewer.z);
          entry.stepX = stepPos.x;
          entry.stepZ = stepPos.z;
        } else {
          entry.steppedForward = shouldStep;
          continue;
        }
      }

      const wasStepped = entry.steppedForward;
      entry.steppedForward = shouldStep;
      const enterFocus = shouldStep && (immediate || !wasStepped);
      const leaveFocus = !shouldStep && wasStepped;
      if (!enterFocus && !leaveFocus) continue;

      const ps = getOrCreatePatrolState(m);
      const targetX = shouldStep ? entry.stepX : entry.baseX;
      const targetZ = shouldStep ? entry.stepZ : entry.baseZ;

      if (enterFocus) {
        // 호명 전환·빠른 재선택 시 종 정렬 대기 없이 즉시 전진·시선 전환을 반영한다.
        entry.bellAlignDelay = 0;
        if (entry.pendingBellWarp) {
          executeStandupBellWarp(m, entry, ps, targetX, targetZ, viewer.x, viewer.z);
        }
      }

      assignStandupMoveTarget(m, ps, targetX, targetZ, viewer.x, viewer.z);
      entry.moveElapsedSec = 0;
      ps.rallying = true;
      ps.rallyHoldTimer = Math.max(ps.rallyHoldTimer, 20.0);
      ps.stuckTimer = 0;
      ps.progressCheckTimer = 0;
      ps.goalDistCheckPrev = Infinity;
      ps.rallyArrived = ps.route.length === 0 && Math.hypot(m.x - targetX, m.z - targetZ) <= 0.10;
      if (ps.rallyArrived) {
        m.x = targetX;
        m.z = targetZ;
      }
      if (enterFocus) {
        m.hopBoost = Math.max(m.hopBoost, 0.88);
        m.yaw = Math.atan2(viewer.x - m.x, viewer.z - m.z);
      }
    }
  }

  function dispatchStandupDispersal(
    m: LiveActorMotion,
    ps: ActorPatrolState,
    actorIdx: number,
  ): void {
    ps.rallying = false;
    ps.rallyArrived = false;
    ps.rallyHoldTimer = 0;
    ps.rallySpeech = null;
    ps.workingCommute = false;
    ps.chatPauseTimer = 0;
    ps.waitTimer = 0;
    ps.playedRestBeat = true;
    ps.greetCooldown = Math.max(ps.greetCooldown, 6.0);
    ps.stuckTimer = 0;
    ps.replanCount = 0;
    ps.progressCheckX = m.x;
    ps.progressCheckZ = m.z;
    ps.progressCheckTimer = 0;
    ps.goalDistCheckPrev = Infinity;
    ps.route.length = 0;

    const patrolPlan = m.spec.commodoreId ? villagePatrolPlans.get(m.spec.commodoreId) : undefined;
    if (patrolPlan) {
      const targetWp = patrolPlan.workTarget ?? patrolPlan.plazaPoint;
      const distToHome = Math.hypot(targetWp.x - m.x, targetWp.z - m.z);
      const chosenDest = distToHome > 2.2
        ? targetWp
        : (patrolPlan.districtPoints[actorIdx % Math.max(1, patrolPlan.districtPoints.length)] ?? targetWp);
      const route = buildWorldRoute(m.x, m.z, chosenDest, patrolPlan, patrolPlan);
      const firstHop = route.shift();
      if (firstHop) {
        m.tx = firstHop.x;
        m.tz = firstHop.z;
        ps.faceX = firstHop.faceX;
        ps.faceZ = firstHop.faceZ;
        ps.route = route;
        ps.awayFromHome = false;
        return;
      }
    }

    // 마을 순찰 계획이 없는 경우에도 광장 중심에서 방사형으로 흩어지도록 즉시 외곽 좌표를 배정한다.
    const outDx = m.x - PLAZA_CROWD_CENTER_X;
    const outDz = m.z - PLAZA_CROWD_CENTER_Z;
    const baseAngle = Math.hypot(outDx, outDz) > 0.35
      ? Math.atan2(outDz, outDx)
      : ((actorIdx * 2.39996) % (Math.PI * 2));
    const scatterRadius = 8.2 + (actorIdx % 4) * 0.9;
    const rawX = PLAZA_CROWD_CENTER_X + Math.cos(baseAngle) * scatterRadius;
    const rawZ = PLAZA_CROWD_CENTER_Z + Math.sin(baseAngle) * scatterRadius;
    const dest = navGrid ? navGrid.snapToOpen(rawX, rawZ, true) : { x: rawX, z: rawZ };
    m.tx = dest.x;
    m.tz = dest.z;
    ps.faceX = dest.x;
    ps.faceZ = dest.z;
  }

  function syncStandupParticipants(
    participants: readonly StandupActorPresentationState[],
    active: boolean,
  ): void {
    const wasActive = standupActive;
    standupActive = active;
    if (!active) {
      const prevIds = [...standupParticipants.keys()];
      standupParticipants.clear();
      standupFocusedActorId = null;
      standupHasAllocatedSlots = false;
      if (wasActive) {
        // 점호 해산 시 짧은 인사(손흔들기) 후 대기 타이머 없이 전원이 각자 구역/외곽으로 자연스럽게 흩어진다.
        const viewer = resolveStandupViewerPoint();
        for (let i = 0; i < prevIds.length; i += 1) {
          const actorId = prevIds[i]!;
          const m = motions.get(actorId);
          if (!m) continue;
          const ps = getOrCreatePatrolState(m);
          ps.rallying = false;
          ps.rallyArrived = false;
          ps.rallyHoldTimer = 0;
          ps.rallySpeech = null;
          ps.route.length = 0;
          ps.stuckTimer = 0;
          m.tx = m.x;
          m.tz = m.z;
          const farewellSec = STANDUP_FAREWELL_BASE_SEC + (i % 5) * STANDUP_FAREWELL_STAGGER_SEC;
          standupDismissals.set(actorId, {
            phase: "farewell",
            timer: farewellSec,
            faceX: viewer.x,
            faceZ: viewer.z,
          });
          triggerActorEmote(actorId, "wave", farewellSec + 0.12);
          m.hopBoost = Math.max(m.hopBoost, 0.65);
        }
      }
      return;
    }

    // 재소집 시 진행 중이던 해산 인사·흩어짐과 입장 웰컴 브리핑을 즉시 종료하고 새 점호에 합류시킨다.
    standupDismissals.clear();
    welcomeBriefing = null;

    const nextIds = new Set<string>();
    let nextFocusedId: string | null = null;
    for (let i = 0; i < participants.length; i += 1) {
      const p = participants[i]!;
      nextIds.add(p.actorId);
      if (p.isFocused && nextFocusedId === null) {
        nextFocusedId = p.actorId;
      }
      const existing = standupParticipants.get(p.actorId);
      if (existing) {
        existing.state = p;
      } else {
        standupParticipants.set(p.actorId, createStandupParticipantRuntime(p, i));
      }
    }
    for (const id of [...standupParticipants.keys()]) {
      if (!nextIds.has(id)) {
        standupParticipants.delete(id);
        const ps = patrolStates.get(id);
        if (ps && ps.rallying) {
          ps.rallying = false;
          ps.rallyArrived = false;
          ps.route.length = 0;
        }
      }
    }

    // stage에서 onFocusActor 없이 onSyncParticipants(isFocused)만 오는 초기·자동 선택·리셋 경로도 동일하게 반영한다.
    if (nextFocusedId !== standupFocusedActorId) {
      applyStandupFocusSelection(nextFocusedId, standupHasAllocatedSlots);
    }
  }

  function allocateExclusiveStandupSlots(
    commodores: readonly LiveActorMotion[],
    viewerX: number,
    viewerZ: number,
  ): Map<string, { readonly x: number; readonly z: number }> {
    const count = commodores.length;
    const allocated = new Map<string, { readonly x: number; readonly z: number }>();
    if (count === 0) return allocated;

    const arcCenterX = count >= 5 ? PLAZA.standup.x + 0.25 : STANDUP_VIEWER.x;
    const arcCenterZ = PLAZA.standup.z + 0.65;
    const picked: Array<{ x: number; z: number; row: number }> = [];

    const isClearOfPlazaProps = (x: number, z: number): boolean =>
      isClearOfStandupPlazaProps(x, z, viewerX, viewerZ);

    const isFarFromPicked = (x: number, z: number, minSlotDist: number): boolean => {
      const minD2 = minSlotDist * minSlotDist;
      for (let i = 0; i < picked.length; i += 1) {
        const p = picked[i]!;
        const dx = x - p.x;
        const dz = z - p.z;
        if (dx * dx + dz * dz < minD2) return false;
      }
      return true;
    };

    const isStaggeredFromAdjacentRows = (x: number, z: number, minAdjDx: number): boolean => {
      for (let i = 0; i < picked.length; i += 1) {
        const p = picked[i]!;
        if (Math.abs(p.z - z) < 2.85 && Math.abs(p.x - x) < minAdjDx) return false;
      }
      return true;
    };

    const tryAcceptSlot = (
      rawX: number,
      rawZ: number,
      row: number,
      minClearance: number,
      minSlotDist: number,
      allowSnap: boolean,
      requireStepForward = true,
      minAdjDx = 0,
    ): boolean => {
      let x = rawX;
      let z = rawZ;
      if (navGrid && !navGrid.isOpen(x, z, minClearance)) {
        if (!allowSnap) return false;
        const snapped = navGrid.snapToOpen(x, z, minClearance >= 2);
        x = snapped.x;
        z = snapped.z;
        if (!navGrid.isOpen(x, z, minClearance)) return false;
      }
      if (!isClearOfPlazaProps(x, z)) return false;
      if (!isFarFromPicked(x, z, minSlotDist)) return false;
      if (minAdjDx > 0 && !isStaggeredFromAdjacentRows(x, z, minAdjDx)) return false;
      if (requireStepForward) {
        const step = computeStandupStepForwardTarget(null, x, z, viewerX, viewerZ);
        if (step.x === x && step.z === z) return false;
      }
      picked.push({ x, z, row });
      return true;
    };

    if (count <= 4) {
      // 소규모(1~4명): 기존 길드 회관 정면 단일 아치 구도를 그대로 유지하되 배타 간격(minSlotDist)을 강제한다.
      const arcRadius = count <= 3 ? 3.70 : 3.95;
      const startAngle = (-122 * Math.PI) / 180;
      const endAngle = (-58 * Math.PI) / 180;
      for (let i = 0; i < count; i += 1) {
        const t = count === 1 ? 0.5 : i / (count - 1);
        const angle = startAngle + (endAngle - startAngle) * t;
        const rawX = arcCenterX + Math.cos(angle) * arcRadius;
        const rawZ = arcCenterZ + Math.sin(angle) * arcRadius;
        if (!tryAcceptSlot(rawX, rawZ, 0, 2, 1.65, true)) {
          tryAcceptSlot(rawX, rawZ, 0, 1, 1.55, true);
        }
      }
    }

    // 중·대규모(5명+, 예: 18명) 및 소규모 보충:
    // 1열 중앙 창을 열고 열별 원근 보정 간격·비대칭 엇갈림(0.5 / 0 / 0.35)으로
    // 3열 중심 넓은 반원 대형을 구성해 뒷줄 얼굴·전진 시 시인성을 확보한다.
    const rowSpecs: ReadonlyArray<{
      readonly zBase: number;
      readonly curve: number;
      readonly stagger: number;
      readonly xStepScale: number;
      readonly maxHalfX: number;
      readonly minAbsX?: number;
    }> = [
      { zBase: -0.25, curve: 0.022, stagger: 0.5, xStepScale: 1.04, maxHalfX: 6.4 },
      { zBase: -2.65, curve: 0.018, stagger: 0, xStepScale: 1.08, maxHalfX: 7.4 },
      { zBase: -5.00, curve: 0.012, stagger: 0.35, xStepScale: 1.16, maxHalfX: 8.0 },
      { zBase: -6.85, curve: 0.008, stagger: 0.65, xStepScale: 1.14, maxHalfX: 8.2, minAbsX: 0.9 },
      { zBase: 0.95, curve: 0.018, stagger: 0.5, xStepScale: 1.05, maxHalfX: 7.6, minAbsX: 3.4 },
    ];

    const fillAmphitheaterPass = (
      minClearance: number,
      minSlotDist: number,
      xStep: number,
      extraWidth: number,
      minAdjDx: number,
    ): void => {
      for (let ri = 0; ri < rowSpecs.length && picked.length < count; ri += 1) {
        const spec = rowSpecs[ri]!;
        const rowXStep = xStep * spec.xStepScale;
        const limitX = spec.maxHalfX + extraWidth;
        const minAbsX = spec.minAbsX ?? 0;
        const offsets: number[] = [];
        if (spec.stagger === 0) {
          if (minAbsX <= 0.01) offsets.push(0);
          for (let step = 1; step * rowXStep <= limitX + 0.05; step += 1) {
            const dx = step * rowXStep;
            if (dx >= minAbsX) {
              offsets.push(-dx, dx);
            }
          }
        } else {
          for (let step = 0; ; step += 1) {
            const dxRight = (step + spec.stagger) * rowXStep;
            const dxLeft = (step + (1 - spec.stagger)) * rowXStep;
            if (dxRight > limitX + 0.05 && dxLeft > limitX + 0.05) break;
            if (dxLeft <= limitX + 0.05 && dxLeft >= minAbsX) {
              offsets.push(-dxLeft);
            }
            if (dxRight <= limitX + 0.05 && dxRight >= minAbsX) {
              offsets.push(dxRight);
            }
          }
        }

        for (let oi = 0; oi < offsets.length && picked.length < count; oi += 1) {
          const dx = offsets[oi]!;
          const cx = arcCenterX + dx;
          const cz = PLAZA.standup.z + spec.zBase - spec.curve * dx * dx;
          if (!tryAcceptSlot(cx, cz, ri, minClearance, minSlotDist, false, true, minAdjDx)) {
            // 소품 가장자리에서 미세 보정(±0.45m)으로 자연스러운 열 정렬 유지
            const nudges: readonly [number, number][] = [
              [0, 0.35],
              [0, -0.35],
              [dx >= 0 ? 0.38 : -0.38, 0],
              [dx >= 0 ? -0.38 : 0.38, 0.25],
            ];
            for (const [nx, nz] of nudges) {
              if (tryAcceptSlot(cx + nx, cz + nz, ri, minClearance, minSlotDist, false, true, minAdjDx)) {
                break;
              }
            }
          }
        }
      }
    };

    if (picked.length < count) fillAmphitheaterPass(2, 1.76, 1.90, 0, 0.72);
    if (picked.length < count) fillAmphitheaterPass(1, 1.60, 1.72, 0.8, 0.56);
    if (picked.length < count) fillAmphitheaterPass(1, 1.46, 1.56, 2.0, 0);

    // 최후 폴백: navGrid.snapToOpen 결과를 반드시 기존 슬롯 최소 간격과 대조해 중복 배치 차단
    let fallbackIdx = 0;
    const maxFallback = Math.max(180, count * 18);
    while (picked.length < count && fallbackIdx < maxFallback) {
      const ring = Math.floor(fallbackIdx / 16);
      const ang = -Math.PI + ((fallbackIdx % 16) / 15) * Math.PI + ring * 0.19;
      const radius = 5.4 + ring * 1.55;
      const rawX = arcCenterX + Math.cos(ang) * radius;
      const rawZ = PLAZA.standup.z - 0.4 + Math.sin(ang) * (radius * 0.72);
      const minDist = ring < 4 ? 1.52 : 1.38;
      tryAcceptSlot(rawX, rawZ, rowSpecs.length + ring, 1, minDist, true, false);
      fallbackIdx += 1;
    }
    while (picked.length < count) {
      const idx = picked.length;
      const ang = -Math.PI * 0.92 + ((idx % 12) / 11) * (Math.PI * 0.84);
      const radius = 8.4 + Math.floor(idx / 12) * 1.65;
      picked.push({
        x: arcCenterX + Math.cos(ang) * radius,
        z: PLAZA.standup.z - 0.6 + Math.sin(ang) * (radius * 0.72),
        row: rowSpecs.length + 6,
      });
    }

    if (count <= 4) {
      picked.sort((a, b) => a.x - b.x);
      const ordered = [...commodores].sort((a, b) => a.x - b.x);
      for (let i = 0; i < count; i += 1) {
        const actor = ordered[i]!;
        const slot = picked[i]!;
        allocated.set(actor.spec.id, { x: slot.x, z: slot.z });
      }
      return allocated;
    }

    // 5명+: 안건(포커스·확인 필요·진행 중) 사령관을 앞열 중앙에 배치하고, 나머지는 좌우 대칭으로 정리한다.
    const standupPriority = (m: LiveActorMotion): number => {
      const entry = standupParticipants.get(m.spec.id)?.state;
      if (entry?.isFocused) return 4;
      if ((entry?.attentionCount ?? 0) > 0 || entry?.status === "decision" || m.spec.needsAttention) return 3;
      if (entry?.status === "running" || entry?.status === "queued" || entry?.status === "error" || m.spec.state === "running") {
        return 2;
      }
      return 1;
    };

    const priorityActors = commodores
      .filter((m) => standupPriority(m) >= 2)
      .sort((a, b) => standupPriority(b) - standupPriority(a) || a.spec.name.localeCompare(b.spec.name));
    const idleActors = commodores
      .filter((m) => standupPriority(m) < 2)
      .sort((a, b) => a.x - b.x || a.spec.name.localeCompare(b.spec.name));

    const slotsByCenterPriority = [...picked].sort(
      (a, b) => a.row - b.row || Math.abs(a.x - arcCenterX) - Math.abs(b.x - arcCenterX) || a.x - b.x,
    );
    const frontSlots = slotsByCenterPriority.slice(0, priorityActors.length).sort((a, b) => a.x - b.x);
    const remainingSlots = slotsByCenterPriority.slice(priorityActors.length).sort((a, b) => a.x - b.x);

    for (let i = 0; i < priorityActors.length; i += 1) {
      const actor = priorityActors[i]!;
      const slot = frontSlots[i]!;
      allocated.set(actor.spec.id, { x: slot.x, z: slot.z });
    }
    for (let i = 0; i < idleActors.length; i += 1) {
      const actor = idleActors[i]!;
      const slot = remainingSlots[i]!;
      allocated.set(actor.spec.id, { x: slot.x, z: slot.z });
    }
    return allocated;
  }

  function rallyForStandup(viewerX = STANDUP_VIEWER.x, viewerZ = STANDUP_VIEWER.z): void {
    const commodores = motionList.filter((m) => m.spec.role === "commodore");
    if (commodores.length === 0) return;

    standupDismissals.clear();
    welcomeBriefing = null;
    standupViewerX = viewerX;
    standupViewerZ = viewerZ;
    standupHasAllocatedSlots = true;

    const slotMap = allocateExclusiveStandupSlots(commodores, viewerX, viewerZ);

    // 1단계: 전원 기본 슬롯(baseX, baseZ)을 먼저 확정해 전진 좌표 이웃 이격 계산의 기준으로 삼는다.
    for (let i = 0; i < commodores.length; i += 1) {
      const m = commodores[i]!;
      const slot = slotMap.get(m.spec.id) ?? STANDUP_FRONT;
      let entry = standupParticipants.get(m.spec.id);
      if (!entry) {
        entry = createStandupParticipantRuntime(
          {
            actorId: m.spec.id,
            commodoreId: m.spec.commodoreId ?? m.spec.id,
            status: "idle",
            isFocused: standupFocusedActorId === m.spec.id,
            isCleared: false,
            attentionCount: 0,
          },
          i,
          {
            baseX: slot.x,
            baseZ: slot.z,
            hasBaseSlot: true,
          },
        );
        standupParticipants.set(m.spec.id, entry);
      } else {
        entry.baseX = slot.x;
        entry.baseZ = slot.z;
        entry.hasBaseSlot = true;
      }
    }

    // 2단계: 각 참여자의 호명 전진 좌표(stepX, stepZ)를 이웃 슬롯·소품과 겹치지 않게 선계산한다.
    for (let i = 0; i < commodores.length; i += 1) {
      const m = commodores[i]!;
      const entry = standupParticipants.get(m.spec.id);
      if (!entry) continue;
      const stepPos = computeStandupStepForwardTarget(m.spec.id, entry.baseX, entry.baseZ, viewerX, viewerZ);
      entry.stepX = stepPos.x;
      entry.stepZ = stepPos.z;
    }

    // 3단계: 소집 종 타종 리듬에 맞춘 반응 → 신속 정렬 배치(초기 포커스 대상은 한 걸음 전진 좌표로 안착).
    for (let i = 0; i < commodores.length; i += 1) {
      const m = commodores[i]!;
      const entry = standupParticipants.get(m.spec.id)!;
      const isFocusedNow = entry.state.isFocused;
      entry.steppedForward = isFocusedNow;
      if (isFocusedNow) {
        standupFocusedActorId = m.spec.id;
      }
      const goalX = isFocusedNow ? entry.stepX : entry.baseX;
      const goalZ = isFocusedNow ? entry.stepZ : entry.baseZ;
      const distToGoal = Math.hypot(m.x - goalX, m.z - goalZ);
      const distToBell = Math.hypot(m.x - PARADE_BELL_POS.x, m.z - PARADE_BELL_POS.z);

      const ps = getOrCreatePatrolState(m);
      ps.chatPauseTimer = 0;
      ps.workingCommute = false;
      ps.rallying = true;
      ps.rallyHoldTimer = 20.0;
      ps.rallySpeech = null;
      ps.rallyEmote = "wave";
      ps.awayFromHome = true;
      ps.stuckTimer = 0;
      ps.progressCheckTimer = 0;
      ps.goalDistCheckPrev = Infinity;
      ps.replanCount = 0;
      ps.route = [];
      ps.faceX = viewerX;
      ps.faceZ = viewerZ;
      ps.progressCheckX = m.x;
      ps.progressCheckZ = m.z;

      if (distToGoal <= 0.12) {
        entry.bellAlignDelay = 0;
        entry.pendingBellWarp = false;
        entry.moveElapsedSec = 0;
        m.x = goalX;
        m.z = goalZ;
        m.tx = goalX;
        m.tz = goalZ;
        m.moving = false;
        m.moveSpeed = 0;
        m.yaw = Math.atan2(viewerX - goalX, viewerZ - goalZ);
        m.hopBoost = Math.max(m.hopBoost, 0.72);
        ps.rallyArrived = true;
        continue;
      }

      // 종 타종 직후 짧은 반응 홉과 종 방향 시선 후, 거리에 따른 미세 물결 지연(0.12~0.30초)으로 일제히 정렬을 시작한다.
      entry.bellAlignDelay = Math.min(
        STANDUP_BELL_MAX_DELAY_SEC,
        STANDUP_BELL_BASE_DELAY_SEC + distToBell * STANDUP_BELL_DIST_FACTOR,
      );
      // 원거리(9.5m 초과)뿐 아니라 제독 남쪽·카메라 뒤편에서 시작해 가로막힐 수 있는 인원도 스테이징 합류로 안정 정렬한다.
      entry.pendingBellWarp = distToGoal > 9.5 || m.z > viewerZ - 1.2;
      entry.moveElapsedSec = 0;
      ps.rallyArrived = false;
      m.hopBoost = Math.max(m.hopBoost, 0.72);

      if (!entry.pendingBellWarp) {
        assignStandupMoveTarget(m, ps, goalX, goalZ, viewerX, viewerZ);
      } else {
        m.tx = goalX;
        m.tz = goalZ;
      }
    }
  }

  function focusStandupActor(actor: StandupActorPresentationState): void {
    const existing = standupParticipants.get(actor.actorId);
    if (existing) {
      existing.state = {
        ...actor,
        isFocused: true,
      };
    } else {
      const m = motions.get(actor.actorId);
      const viewer = resolveStandupViewerPoint();
      const baseX = m?.x ?? STANDUP_FRONT.x;
      const baseZ = m?.z ?? STANDUP_FRONT.z;
      const stepPos = computeStandupStepForwardTarget(actor.actorId, baseX, baseZ, viewer.x, viewer.z);
      standupParticipants.set(
        actor.actorId,
        createStandupParticipantRuntime(
          { ...actor, isFocused: true },
          standupParticipants.size,
          {
            baseX,
            baseZ,
            hasBaseSlot: Boolean(m),
            stepX: stepPos.x,
            stepZ: stepPos.z,
            steppedForward: false,
          },
        ),
      );
    }
    applyStandupFocusSelection(actor.actorId, true);
  }

  function celebrateStandupItem(actorId: string, allCleared = false): void {
    const duration = allCleared ? 3.2 : 2.2;
    const target = standupParticipants.get(actorId);
    if (target) {
      target.celebrateTimer = Math.max(target.celebrateTimer, duration);
    }
    const m = motions.get(actorId);
    if (m) {
      m.hopBoost = Math.max(m.hopBoost, 1.45);
      triggerActorEmote(actorId, "cheer", duration);
    }
    if (allCleared) {
      for (const [id, entry] of standupParticipants.entries()) {
        entry.celebrateTimer = Math.max(entry.celebrateTimer, 3.0);
        const pm = motions.get(id);
        if (pm) {
          pm.hopBoost = Math.max(pm.hopBoost, 1.25);
          triggerActorEmote(id, "cheer", 2.8);
        }
      }
    }
  }

  function resolveRoundtableSeatTarget(
    participant: RoundtableActorPresentationState,
  ): { readonly x: number; readonly z: number } {
    if (participant.seat.seatKind === "stool") {
      // 내부 6석 쿠션 의자는 파빌리온 충돌체 내부 좌석이므로 충돌 보정 없이 정확한 의자 좌표를 유지한다.
      return { x: participant.seat.x, z: participant.seat.z };
    }
    if (navGrid) {
      return navGrid.snapToOpen(participant.seat.x, participant.seat.z, true);
    }
    return { x: participant.seat.x, z: participant.seat.z };
  }

  function releaseRoundtableActorToPatrol(
    actorId: string,
    entry: RoundtableParticipantEntry,
  ): void {
    const m = motions.get(actorId);
    if (!m) return;
    m.seatYOffset = 0;
    if (entry.state.seat.seatKind === "stool") {
      // 파빌리온 충돌체 내부 쿠션 의자에서 일어설 때 외곽 열린 지점으로 자연스럽게 빠져나오게 한다.
      const outDx = m.x - WORLD_ROUNDTABLE_POS.x;
      const outDz = m.z - WORLD_ROUNDTABLE_POS.z;
      const outLen = Math.hypot(outDx, outDz);
      const nx = outLen > 0.01 ? outDx / outLen : Math.cos(WORLD_ROUNDTABLE_POS.frameYaw);
      const nz = outLen > 0.01 ? outDz / outLen : Math.sin(WORLD_ROUNDTABLE_POS.frameYaw);
      const exitRawX = WORLD_ROUNDTABLE_POS.x + nx * 2.48;
      const exitRawZ = WORLD_ROUNDTABLE_POS.z + nz * 2.48;
      const exitPos = navGrid ? navGrid.snapToOpen(exitRawX, exitRawZ, true) : { x: exitRawX, z: exitRawZ };
      m.x = exitPos.x;
      m.z = exitPos.z;
      m.tx = exitPos.x;
      m.tz = exitPos.z;
    }
    const ps = patrolStates.get(actorId) ?? getOrCreatePatrolState(m);
    ps.rallying = false;
    ps.rallyArrived = false;
    ps.route.length = 0;
    ps.stuckTimer = 0;
    ps.replanCount = 0;
    ps.awayFromHome = false;
    ps.startWithExcursion = false;
    ps.greetCooldown = Math.max(ps.greetCooldown, 14.0);
    // 회의 마무리 직후에는 외출 롤을 돌리지 않고 즉시 자기 마을 광장으로 복귀 경로를 잡는다.
    const patrolPlan = m.spec.commodoreId ? villagePatrolPlans.get(m.spec.commodoreId) : undefined;
    if (patrolPlan) {
      const homeRoute = buildWorldRoute(m.x, m.z, patrolPlan.plazaPoint, patrolPlan, patrolPlan);
      const firstHop = homeRoute.shift();
      if (firstHop) {
        m.tx = firstHop.x;
        m.tz = firstHop.z;
        ps.faceX = firstHop.faceX;
        ps.faceZ = firstHop.faceZ;
        ps.route = homeRoute;
        ps.returningFromRoundtable = true;
        ps.waitTimer = 5.0 + Math.random() * 2.0;
        return;
      }
    }
    ps.returningFromRoundtable = false;
    ps.waitTimer = 0.5 + Math.random() * 1.1;
  }

  function syncRoundtableParticipants(
    participants: readonly RoundtableActorPresentationState[],
    active: boolean,
  ): void {
    const wasActive = roundtableActive;
    roundtableActive = active;
    if (!active) {
      if (wasActive) {
        for (const [id, entry] of roundtableParticipants.entries()) {
          releaseRoundtableActorToPatrol(id, entry);
        }
      }
      roundtableParticipants.clear();
      return;
    }

    const nextIds = new Set<string>();
    for (const p of participants) {
      nextIds.add(p.actorId);
      const target = resolveRoundtableSeatTarget(p);
      const existing = roundtableParticipants.get(p.actorId);
      if (existing) {
        const seatMoved = Math.hypot(target.x - existing.targetX, target.z - existing.targetZ) > 0.35;
        existing.state = p;
        existing.targetX = target.x;
        existing.targetZ = target.z;
        if (seatMoved) {
          existing.seated = false;
        }
      } else {
        roundtableParticipants.set(p.actorId, {
          state: p,
          speakTimer: 0,
          reactTimer: 0,
          reactionKind: "wave",
          lookAtActorId: null,
          seated: false,
          targetX: target.x,
          targetZ: target.z,
        });
      }
    }
    for (const [id, entry] of [...roundtableParticipants.entries()]) {
      if (!nextIds.has(id)) {
        releaseRoundtableActorToPatrol(id, entry);
        roundtableParticipants.delete(id);
      }
    }
  }

  function rallyForRoundtable(
    participants: readonly RoundtableActorPresentationState[],
  ): void {
    standupDismissals.clear();
    syncRoundtableParticipants(participants, true);
    for (const p of participants) {
      const m = motions.get(p.actorId);
      const entry = roundtableParticipants.get(p.actorId);
      if (!m || !entry) continue;

      const distToSeat = Math.hypot(entry.targetX - m.x, entry.targetZ - m.z);
      if (distToSeat > 7.5) {
        // 원거리 사령관은 파빌리온 바깥쪽 충돌 없는 접근 지점으로 은은한 별빛 버스트와 함께 신속 접근 후 안착
        const dirX = entry.targetX - WORLD_ROUNDTABLE_POS.x;
        const dirZ = entry.targetZ - WORLD_ROUNDTABLE_POS.z;
        const dirLen = Math.hypot(dirX, dirZ);
        const nx = dirLen > 0.01 ? dirX / dirLen : 0;
        const nz = dirLen > 0.01 ? dirZ / dirLen : 1;
        const stageRadius = entry.state.seat.seatKind === "stool" ? 3.25 : Math.max(3.6, dirLen + 1.35);
        const stageRawX = WORLD_ROUNDTABLE_POS.x + nx * stageRadius;
        const stageRawZ = WORLD_ROUNDTABLE_POS.z + nz * stageRadius;
        const stagePos = navGrid
          ? navGrid.snapToOpen(stageRawX, stageRawZ, true)
          : { x: stageRawX, z: stageRawZ };
        m.x = stagePos.x;
        m.z = stagePos.z;
        spawnBurst(m.x, 1.35, m.z, 0xfde047, 8);
      }

      entry.seated = false;
      m.tx = entry.targetX;
      m.tz = entry.targetZ;

      const ps = getOrCreatePatrolState(m);
      ps.chatPauseTimer = 0;
      ps.workingCommute = false;
      ps.rallying = false;
      ps.rallyArrived = false;
      ps.route.length = 0;
      ps.stuckTimer = 0;
      ps.replanCount = 0;

      const anim = getOrCreateAnimState(m.spec.id);
      anim.banterTimer = 0;
      anim.banterPartnerX = null;
      anim.banterPartnerZ = null;
      anim.sleepyTimer = 0;
      anim.wasSleeping = false;
    }
  }

  function triggerRoundtableSpeak(
    actorId: string,
    mentionedActorIds: readonly string[],
  ): void {
    // 새 발언자가 말할 때 이전 원탁 발언자의 말풍선은 부드럽게 정리해 말풍선 겹침을 방지
    for (const [id] of roundtableParticipants.entries()) {
      if (id === actorId) continue;
      const otherMotion = motions.get(id);
      if (otherMotion && otherMotion.speechTimer > 1.2 && otherMotion.speechTimer < 900) {
        otherMotion.speechTimer = 1.2;
      }
    }
    const speakerEntry = roundtableParticipants.get(actorId);
    if (speakerEntry) {
      speakerEntry.speakTimer = Math.max(speakerEntry.speakTimer, 3.8);
      speakerEntry.lookAtActorId = null;
    }
    const speakerMotion = motions.get(actorId);
    if (speakerMotion) {
      speakerMotion.hopBoost = Math.max(speakerMotion.hopBoost, 0.78);
      if (speakerMotion.speech.length > 0 && speakerMotion.speechTimer < 900) {
        speakerMotion.speechTimer = Math.max(speakerMotion.speechTimer, 12.0);
      }
    }
    for (const mentionedId of mentionedActorIds) {
      if (mentionedId === actorId) continue;
      const mentionedEntry = roundtableParticipants.get(mentionedId);
      if (mentionedEntry) {
        mentionedEntry.reactTimer = Math.max(mentionedEntry.reactTimer, 1.8);
        mentionedEntry.reactionKind = "wave";
        mentionedEntry.lookAtActorId = actorId;
      }
      const mentionedMotion = motions.get(mentionedId);
      if (mentionedMotion) {
        mentionedMotion.hopBoost = Math.max(mentionedMotion.hopBoost, 0.52);
      }
    }
  }

  function triggerRoundtableDirectiveReaction(
    participantActorIds: readonly string[],
    mentionedActorIds: readonly string[],
  ): void {
    const targets = mentionedActorIds.length > 0 ? mentionedActorIds : participantActorIds;
    for (let i = 0; i < targets.length; i += 1) {
      const actorId = targets[i]!;
      const entry = roundtableParticipants.get(actorId);
      if (entry) {
        entry.reactTimer = Math.max(entry.reactTimer, 2.0);
        entry.reactionKind = i % 2 === 0 ? "clap" : "wave";
        entry.lookAtActorId = null;
      }
      const m = motions.get(actorId);
      if (m) {
        m.hopBoost = Math.max(m.hopBoost, 0.72);
      }
    }
  }

  let lastCommandNonce = 0;

  const director: ChoreographyDirector = {
    motions,
    celebratingTimer: 0,
    hasActiveFx() {
      return projectiles.length > 0 || skyLanterns.length > 0 || director.celebratingTimer > 0;
    },
    syncActors(specs, initial = false) {
      const nextIds = new Set(specs.map((s) => s.id));
      for (const id of [...motions.keys()]) {
        if (!nextIds.has(id)) {
          dutyFlights.remove(id);
          motions.delete(id);
          patrolStates.delete(id);
          crewNavStates.delete(id);
          navSteerStates.delete(id);
          animStates.delete(id);
          huddleActivityTracker.delete(id);
          const compIdx = companionActorIds.indexOf(id);
          if (compIdx >= 0) {
            companionActorIds.splice(compIdx, 1);
            companionStates.delete(id);
          }
          if (welcomeBriefing?.actorId === id) {
            welcomeBriefing = null;
          }
        }
      }
      for (const spec of specs) {
        const existing = motions.get(spec.id);
        if (existing) {
          const prevSpec = existing.spec;
          existing.spec = spec;
          dutyFlights.sync(existing, initial);
          if (existing.dutyPhase && welcomeBriefing?.actorId === spec.id) welcomeBriefing = null;
          const reaction = resolveActorStateTransitionReaction(prevSpec, spec);
          if (reaction?.kind === "emote") {
            triggerActorEmote(spec.id, reaction.emote, reaction.durationSec);
            existing.hopBoost = Math.max(existing.hopBoost, reaction.hopBoost);
          } else if (reaction?.kind === "surprised") {
            const anim = getOrCreateAnimState(spec.id);
            anim.surprisedTimer = Math.max(anim.surprisedTimer, reaction.durationSec);
            existing.hopBoost = Math.max(existing.hopBoost, reaction.hopBoost);
          }
        } else {
          const spawnPt = navGrid ? navGrid.snapToOpen(spec.homeX, spec.homeZ, true, crewSnapScratch) : { x: spec.homeX, z: spec.homeZ };
          motions.set(spec.id, {
            spec,
            x: spawnPt.x,
            z: spawnPt.z,
            tx: spawnPt.x,
            tz: spawnPt.z,
            yaw: 0.15,
            moving: false,
            moveSpeed: 0,
            carrying: false,
            hopBoost: 0.8,
            speech: spec.initialSpeech ?? "",
            speechTimer: spec.initialSpeech ? (spec.needsAttention ? 999 : 5.5) : 0,
            worldAnim: "idle",
            expression: "normal",
            animPhase: 0,
            blush: 0,
            gazeTargetX: null,
            gazeTargetZ: null,
            flightAlt: 0,
            flightRoll: 0,
            flightPitch: 0,
            seatYOffset: 0,
          });
          dutyFlights.sync(motions.get(spec.id)!, true);
        }
      }
      motionList = [...motions.values()];
      huddleSlotsDirty = true;
    },
    syncVillagePatrols,
    setNavGrid(grid) {
      if (navGrid !== grid) {
        huddleSlotsDirty = true;
      }
      navGrid = grid;
      if (!grid) return;
      // 씬 리빌드·초기 베이크 직후 장애물 콜라이더나 좁은 틈 안에 놓인 캐릭터는 가장 가까운 열린 셀로 즉시 구출한다.
      for (let i = 0; i < motionList.length; i += 1) {
        const m = motionList[i]!;
        if (m.dutyPhase) continue;
        if (roundtableActive && roundtableParticipants.get(m.spec.id)?.state.seat.seatKind === "stool") {
          continue;
        }
        if (!grid.isOpen(m.x, m.z, 1)) {
          const safe = grid.snapToOpen(m.x, m.z, true, crewSnapScratch);
          m.x = safe.x;
          m.z = safe.z;
          m.tx = safe.x;
          m.tz = safe.z;
          const crew = crewNavStates.get(m.spec.id);
          if (crew) {
            crew.route.length = 0;
            crew.goalX = safe.x;
            crew.goalZ = safe.z;
            crew.stuckTimer = 0;
          }
        }
      }
    },
    applySpeech(actorId, text) {
      const m = motions.get(actorId);
      if (!m) return;
      const alreadySpeaking = m.speechTimer > 0.5 && m.speech.length > 0;
      m.speech = text;
      m.speechTimer = 6.2;
      if (!alreadySpeaking) {
        m.hopBoost = Math.max(m.hopBoost, 1.15);
      }
    },
    playEmote(actorId, emote, playerPos) {
      const m = motions.get(actorId);
      if (!m) return;
      m.tx = m.x;
      m.tz = m.z;
      m.yaw = Math.atan2(playerPos.x - m.x, playerPos.z - m.z);
      const preset = resolveActorEmotePreset(emote);
      m.hopBoost = preset.hopBoost;
      triggerActorEmote(actorId, preset.kind, preset.durationSec);
      if (emote === "greet") {
        m.speech = m.spec.role === "commodore"
          ? "[greet] 반가워요 제독님! 오늘 작전은 무엇인가요?"
          : m.spec.role === "commander"
            ? "[rally] 충성! 작전 구역 이상 없습니다!"
            : "[greet] 안녕하세요! 맡은 임무 진행 중이에요!";
        m.speechTimer = 3.8;
        spawnBurst(m.x, 1.55, m.z, 0x38bdf8, 16);
      } else if (emote === "cheer") {
        m.speech = "[cheer] 힘이 불끈 나네요! 맡겨만 주세요!";
        m.speechTimer = 3.8;
        spawnBurst(m.x, 1.65, m.z, 0xfbbf24, 22);
      } else {
        m.speech = "[highfive] 점프 하이파이브! 최고의 호흡이에요!";
        m.speechTimer = 3.8;
        spawnBurst((m.x + playerPos.x) * 0.5, 1.6, (m.z + playerPos.z) * 0.5, 0xe879f9, 22);
      }
    },
    triggerCommandReaction(actorId, kind, options) {
      const m = motions.get(actorId);
      if (!m) return false;
      const preset = resolveActorCommandReactionPreset({
        kind,
        enabled: options?.enabled,
        needsAttention: m.spec.needsAttention,
      });
      if (!preset) return false;
      triggerActorEmote(actorId, preset.kind, preset.durationSec);
      if (preset.hopBoost > 0) {
        m.hopBoost = Math.max(m.hopBoost, preset.hopBoost);
      }
      return true;
    },
    spawnBurst,
    spawnDust,
    spawnTrailSparkle,
    spawnLevelUpCelebration,
    celebrateObjectiveDone,
    launchSkyLanternFestival,
    rallyAllToPlaza,
    triggerParadeBellRally,
    reactToPlayerEmote,
    reactToMeteorLanding,
    reactToStarTakeoff,
    setWeather(mode) {
      currentWeather = mode;
    },
    emitWorkshopFx,
    spawnCourierArc,
    setCompanionActors,
    getCompanionActorIds,
    setActivityLeaseTarget(actorId, target) {
      if (!target) {
        activityLeasedTargets.delete(actorId);
        return;
      }
      activityLeasedTargets.set(actorId, {
        tx: target.tx,
        tz: target.tz,
        faceX: target.faceX,
        faceZ: target.faceZ,
      });
    },
    placeActivityActor(actorId, x, z, faceX, faceZ) {
      const m = motions.get(actorId);
      if (!m || m.dutyPhase) return false;
      m.x = x;
      m.z = z;
      m.tx = x;
      m.tz = z;
      m.flightAlt = 0;
      m.flightRoll = 0;
      m.flightPitch = 0;
      m.moving = false;
      m.moveSpeed = 0;
      if (faceX !== undefined && faceZ !== undefined) {
        m.yaw = Math.atan2(faceX - x, faceZ - z);
      }
      const ps = patrolStates.get(actorId);
      if (ps) {
        ps.route.length = 0;
        ps.waitTimer = 0.5;
      }
      activityLeasedTargets.set(actorId, { tx: x, tz: z, faceX, faceZ });
      return true;
    },
    mountActivityActor(actorId, getPose) {
      const m = motions.get(actorId);
      if (!m || m.dutyPhase) return false;
      activityLandings.delete(actorId);
      activityMounts.set(actorId, getPose);
      m.mounted = true;
      m.moving = false;
      m.moveSpeed = 0;
      m.hopBoost = 0;
      return true;
    },
    dismountActivityActor(actorId, x, z, instant) {
      activityMounts.delete(actorId);
      const m = motions.get(actorId);
      if (!m) return;
      const lift = m.flightAlt + m.seatYOffset;
      // 멀리 떨어진 곳으로는 끌려가지 않고 바로 옮겨 선다.
      if (instant || Math.hypot(x - m.x, z - m.z) > 9) {
        m.x = x;
        m.z = z;
        m.flightAlt = m.flightRoll = m.flightPitch = m.seatYOffset = 0;
        m.mounted = false;
      } else {
        const y = Math.max(-0.05, lastCompanionGroundHeight?.(m.x, m.z) ?? 0) + lift;
        activityLandings.set(actorId, {
          x: m.x, y, z: m.z, toX: x, toZ: z, age: 0, duration: Math.min(1.2, 0.45 + Math.abs(lift) * 0.04),
        });
      }
      m.tx = x;
      m.tz = z;
      const ps = patrolStates.get(actorId);
      if (ps) {
        ps.route.length = 0;
        ps.waitTimer = 0.5;
      }
      // 대여가 이어지는 동안 내린 자리에서 기다린다. 대여가 끝나면 호출자가 이 목표를 지운다.
      activityLeasedTargets.set(actorId, { tx: x, tz: z });
    },
    playActivityActorEmote(actorId, kind, durationSec = 1.8) {
      const m = motions.get(actorId);
      if (!m) return false;
      triggerActorEmote(actorId, kind, Math.max(0.2, Math.min(8, durationSec)));
      if (kind === "cheer" || kind === "star_hop" || kind === "spin" || kind === "twirl") {
        m.hopBoost = Math.max(m.hopBoost, 0.85);
      }
      return true;
    },
    setActivityActorSpeech(actorId, text, durationSec = 3.5) {
      const m = motions.get(actorId);
      if (!m) return false;
      if (m.speechTimer < 900) {
        m.speech = text;
        m.speechTimer = Math.max(0.5, Math.min(12, durationSec));
      }
      return true;
    },
    setActorLabelHidden(actorId, hidden) {
      if (hidden) activityHiddenLabels.add(actorId);
      else activityHiddenLabels.delete(actorId);
    },
    isActorLabelHidden(actorId) {
      return activityHiddenLabels.has(actorId);
    },
    triggerPhotoGroupPose,
    triggerAdmiralEmoteReaction,
    triggerWelcomeBriefing,
    triggerSquadronRingBoost,
    syncStandupParticipants,
    rallyForStandup,
    focusStandupActor,
    celebrateStandupItem,
    syncRoundtableParticipants,
    rallyForRoundtable,
    triggerRoundtableSpeak,
    triggerRoundtableDirectiveReaction,
    handleCommand(cmd) {
      if (cmd.nonce === lastCommandNonce) return false;
      lastCommandNonce = cmd.nonce;

      const all = [...motions.values()];
      const commodore = all.find((m) => m.spec.role === "commodore");
      // 구성원이 있는 캠프 지휘관을 우선 선택해 협동 연출이 풍부하게 보이도록 함
      const commander = all.find(
        (m) => m.spec.role === "commander"
          && (!cmd.outpostId || m.spec.zoneId === cmd.outpostId)
          && all.some((sub) => sub.spec.role === "member" && sub.spec.zoneId === m.spec.zoneId),
      ) ?? all.find((m) => m.spec.role === "commander" && (!cmd.outpostId || m.spec.zoneId === cmd.outpostId))
        ?? all.find((m) => m.spec.role === "commander");
      const campMembers = commander
        ? all.filter((m) => m.spec.role === "member" && m.spec.zoneId === commander.spec.zoneId)
        : [];

      if (cmd.kind === "delegate" && commodore && commander) {
        commodore.hopBoost = 1.4;
        commodore.speech = "[quest] 새 작전 청사진 발송!";
        commodore.speechTimer = 3.5;

        launchProjectile(commodore.x, commodore.z, commander.x, commander.z, 0xfbbf24, 1.05, () => {
          commander.hopBoost = 1.45;
          commander.speech = "[rally] 전원 브리핑 테이블 앞 집결!";
          commander.speechTimer = 3.6;
          spawnBurst(commander.x, 1.5, commander.z, 0xf59e0b, 16);

          campMembers.forEach((mem, idx) => {
            const ang = idx * 0.85 - 0.8;
            const rawTx = commander.spec.homeX + Math.cos(ang) * 1.95;
            const rawTz = commander.spec.homeZ + 0.8 + Math.sin(ang) * 1.45;
            const snapped = navGrid ? navGrid.snapToOpen(rawTx, rawTz, true, crewSnapScratch) : { x: rawTx, z: rawTz };
            mem.tx = snapped.x;
            mem.tz = snapped.z;
            const crew = crewNavStates.get(mem.spec.id);
            if (crew) {
              crew.route.length = 0;
              crew.goalX = snapped.x;
              crew.goalZ = snapped.z;
              crew.stuckTimer = 0;
            }
            mem.speech = "[cheer] 집결 완료!";
            mem.speechTimer = 2.4;
          });

          scheduleTimeout(() => {
            campMembers.forEach((mem) => {
              const rgb = PLUSH_VIVID_TONES[mem.spec.tone];
              const hex = pColor.setRGB(rgb[0], rgb[1], rgb[2]).getHex();
              launchProjectile(commander.x, commander.z, mem.spec.homeX, mem.spec.homeZ, hex, 1.5);
              const homeSnapped = navGrid ? navGrid.snapToOpen(mem.spec.homeX, mem.spec.homeZ, true, crewSnapScratch) : { x: mem.spec.homeX, z: mem.spec.homeZ };
              mem.tx = homeSnapped.x;
              mem.tz = homeSnapped.z;
              const crew = crewNavStates.get(mem.spec.id);
              if (crew) {
                crew.route.length = 0;
                crew.goalX = homeSnapped.x;
                crew.goalZ = homeSnapped.z;
                crew.stuckTimer = 0;
              }
              mem.hopBoost = 1.15;
            });
          }, 1_600);
        });
        return true;
      } else if (cmd.kind === "report" && commander) {
        const runner = campMembers[0] ?? all.find((m) => m.spec.id !== commander.spec.id);
        if (!runner) return false;
        runner.carrying = true;
        runner.speech = "[gift] 결과물 보고 갑니다!";
        runner.speechTimer = 3.5;
        const repSnapped = navGrid ? navGrid.snapToOpen(commander.x - 1.1, commander.z + 0.45, true, crewSnapScratch) : { x: commander.x - 1.1, z: commander.z + 0.45 };
        runner.tx = repSnapped.x;
        runner.tz = repSnapped.z;
        const runnerCrew = crewNavStates.get(runner.spec.id);
        if (runnerCrew) {
          runnerCrew.route.length = 0;
          runnerCrew.goalX = repSnapped.x;
          runnerCrew.goalZ = repSnapped.z;
          runnerCrew.stuckTimer = 0;
        }

        scheduleTimeout(() => {
          runner.carrying = false;
          runner.hopBoost = 1.65;
          commander.hopBoost = 1.65;
          runner.speech = "[highfive] 점프 하이파이브!";
          commander.speech = `[greet] 수고했어 ${runner.spec.name}!`;
          runner.speechTimer = 3.0;
          commander.speechTimer = 3.0;
          spawnBurst((commander.x + runner.x) * 0.5, 1.6, (commander.z + runner.z) * 0.5, 0xe879f9, 24);
          scheduleTimeout(() => {
            const backSnapped = navGrid ? navGrid.snapToOpen(runner.spec.homeX, runner.spec.homeZ, true, crewSnapScratch) : { x: runner.spec.homeX, z: runner.spec.homeZ };
            runner.tx = backSnapped.x;
            runner.tz = backSnapped.z;
            const c2 = crewNavStates.get(runner.spec.id);
            if (c2) {
              c2.route.length = 0;
              c2.goalX = backSnapped.x;
              c2.goalZ = backSnapped.z;
              c2.stuckTimer = 0;
            }
          }, 1_400);
        }, 1_650);
        return true;
      } else if (cmd.kind === "handoff") {
        const pair = campMembers.length >= 2 ? campMembers : all.slice(0, 2);
        if (pair.length < 2) return false;
        const m1 = pair[0]!;
        const m2 = pair[1]!;
        const midX = (m1.spec.homeX + m2.spec.homeX) * 0.5;
        const midZ = (m1.spec.homeZ + m2.spec.homeZ) * 0.5;
        m1.carrying = true;
        m1.speech = "[baton] 커밋 바통 전달!";
        m1.speechTimer = 3.0;
        m1.tx = midX - 0.65;
        m1.tz = midZ;
        m2.tx = midX + 0.65;
        m2.tz = midZ;

        scheduleTimeout(() => {
          m1.carrying = false;
          m1.hopBoost = 1.45;
          m2.hopBoost = 1.45;
          m2.speech = "[tool] 바통 인수! 검증 시작!";
          m2.speechTimer = 3.2;
          spawnBurst(midX, 1.45, midZ, 0x38bdf8, 22);
          scheduleTimeout(() => {
            m1.tx = m1.spec.homeX;
            m1.tz = m1.spec.homeZ;
            m2.tx = m2.spec.homeX;
            m2.tz = m2.spec.homeZ;
          }, 1_350);
        }, 1_450);
        return true;
      } else if (cmd.kind === "celebrate") {
        if (all.length === 0) return false;
        director.celebratingTimer = 4.0;
        for (const m of all) {
          m.hopBoost = 1.7;
          m.speech = m.spec.role === "commodore" ? "[party] 초원 전 함대 목표 완수!" : "[party] 만세!! 성공이다!";
          m.speechTimer = 3.8;
        }
        spawnBurst(PLAZA.warp.x, 2.4, PLAZA.warp.z, 0x74cc6e, 28);
        if (commander) spawnBurst(commander.x, 2.3, commander.z, 0xf59e0b, 26);
        return true;
      }
      return false;
    },
    update(dt, elapsed, nightFactor, playerPos, focusedActorId, isWalkable, resolveMovement, companionCtx) {
      dutyFlights.tick(elapsed, !!companionCtx?.reducedMotion);
      lastPlayerX = playerPos.x;
      lastPlayerZ = playerPos.z;
      if (director.celebratingTimer > 0) {
        director.celebratingTimer = Math.max(0, director.celebratingTimer - dt);
      }

      const isNight = nightFactor > 0.72;
      let nearestId: string | null = null;
      let nearestDist = 4.6;

      // 라이브 Objective 팀 회의 허들 계산:
      // 입력(motionList·outpostZoneCenters·navGrid·isWalkable)이 불변인 평상시 프레임에서는 재계산을 생략한다.
      if (huddleSlotsDirty || isWalkable !== lastHuddleIsWalkable) {
        huddleSlotsDirty = false;
        lastHuddleIsWalkable = isWalkable;
        huddleGroupsScratch.clear();
        huddleSlotScratch.clear();
        for (let hi = 0; hi < motionList.length; hi += 1) {
          const hm = motionList[hi]!;
          if (hm.spec.role === "commodore") continue;
          const rootId = hm.spec.rootObjectiveId ?? hm.spec.objectiveId;
          if (!rootId) continue;
          let grp = huddleGroupsScratch.get(rootId);
          if (!grp) {
            grp = [];
            huddleGroupsScratch.set(rootId, grp);
          }
          grp.push(hm);
        }
        for (const grp of huddleGroupsScratch.values()) {
          if (grp.length < 2) continue;
          let hasActive = false;
          let hubX = 0;
          let hubZ = 0;
          let foundOutpostHub = false;
          let sumHomeX = 0;
          let sumHomeZ = 0;
          for (let gi = 0; gi < grp.length; gi += 1) {
            const gm = grp[gi]!;
            sumHomeX += gm.spec.homeX;
            sumHomeZ += gm.spec.homeZ;
            if (gm.spec.state === "running" || gm.spec.activity !== null) {
              hasActive = true;
            }
            if (!foundOutpostHub) {
              const outpost = outpostZoneCenters.get(gm.spec.zoneId);
              if (outpost) {
                // 캠프 오두막(-2.15,-2.35)·브리핑 테이블(0.55,-0.45)·작업대 바깥의 열린 앞마당 중심
                hubX = outpost.x + 0.35;
                hubZ = outpost.z + 1.85;
                foundOutpostHub = true;
              }
            }
          }
          if (!hasActive) continue;
          if (!foundOutpostHub) {
            hubX = sumHomeX / grp.length;
            hubZ = sumHomeZ / grp.length;
          }
          const huddleRadius = Math.max(2.05, Math.min(3.15, 1.5 + grp.length * 0.28));
          const placedHuddleSlots: { x: number; z: number }[] = [];
          for (let gi = 0; gi < grp.length; gi += 1) {
            const gm = grp[gi]!;
            const baseAng = (gi / grp.length) * Math.PI * 2 + 0.35;
            let pickedX = gm.spec.homeX;
            let pickedZ = gm.spec.homeZ;
            let picked = false;
            for (let probe = 0; probe < 8; probe += 1) {
              const angOffset = probe === 0 ? 0 : (probe % 2 === 1 ? 1 : -1) * Math.ceil(probe / 2) * 0.32;
              const rad = huddleRadius + (probe >= 4 ? 0.55 : 0);
              const rawX = hubX + Math.cos(baseAng + angOffset) * rad;
              const rawZ = hubZ + Math.sin(baseAng + angOffset) * rad;
              const snapped = navGrid ? navGrid.snapToOpen(rawX, rawZ, true, crewSnapScratch) : { x: rawX, z: rawZ };
              if (!isWalkable(snapped.x, snapped.z)) continue;
              let tooClose = false;
              for (let pi = 0; pi < placedHuddleSlots.length; pi += 1) {
                const prev = placedHuddleSlots[pi]!;
                if (Math.hypot(snapped.x - prev.x, snapped.z - prev.z) < 1.55) {
                  tooClose = true;
                  break;
                }
              }
              if (!tooClose) {
                pickedX = snapped.x;
                pickedZ = snapped.z;
                picked = true;
                break;
              }
            }
            if (!picked && navGrid) {
              const fallback = navGrid.snapToOpen(gm.spec.homeX, gm.spec.homeZ, true, crewSnapScratch);
              pickedX = fallback.x;
              pickedZ = fallback.z;
            }
            placedHuddleSlots.push({ x: pickedX, z: pickedZ });
            huddleSlotScratch.set(gm.spec.id, {
              x: pickedX,
              z: pickedZ,
              hubX,
              hubZ,
            });
          }
        }
      }

      for (let idx = 0; idx < motionList.length; idx += 1) {
        const m = motionList[idx]!;
        if (m.speechTimer > 0 && m.speechTimer < 900) {
          m.speechTimer = Math.max(0, m.speechTimer - dt);
          if (m.speechTimer === 0) m.speech = "";
        }
        m.hopBoost = advanceActorHopBoost(m.hopBoost, dt);

        const distToPlayer = Math.hypot(m.x - playerPos.x, m.z - playerPos.z);
        if (m.mounted) {
          const ground = companionCtx?.getGroundHeight ?? flatGround;
          lastCompanionGroundHeight = ground;
          const anim = getOrCreateAnimState(m.spec.id);
          advanceActorReactionTimers(anim, dt);
          const pose = activityMounts.get(m.spec.id)?.() ?? null;
          const landing = activityLandings.get(m.spec.id);
          let y = 0;
          if (pose) {
            m.x = pose.x;
            y = pose.y;
            m.z = pose.z;
            m.yaw = pose.yaw;
            m.flightRoll = pose.roll ?? 0;
            m.flightPitch = pose.pitch ?? 0;
          } else if (landing) {
            landing.age += dt;
            const t = Math.min(1, landing.age / landing.duration);
            m.x = landing.x + (landing.toX - landing.x) * t;
            m.z = landing.z + (landing.toZ - landing.z) * t;
            y = landing.y + (ground(landing.toX, landing.toZ) - landing.y) * t * t + Math.sin(t * Math.PI) * 0.5;
            m.flightRoll *= Math.max(0, 1 - dt * 8);
            m.flightPitch *= Math.max(0, 1 - dt * 8);
            if (t === 1) activityLandings.delete(m.spec.id);
          }
          if (pose || (landing && landing.age < landing.duration)) {
            const lift = y - Math.max(-0.05, ground(m.x, m.z));
            m.flightAlt = Math.max(0, lift);
            // 다리 아래처럼 지면 샘플보다 낮은 자리도 그대로 따른다.
            m.seatYOffset = Math.min(0, lift);
          } else {
            m.flightAlt = m.flightRoll = m.flightPitch = m.seatYOffset = 0;
            m.mounted = false;
          }
          m.tx = m.x;
          m.tz = m.z;
          m.moving = false;
          m.moveSpeed = 0;
          m.carrying = false;
          m.gazeTargetX = m.gazeTargetZ = null;
          const emote = anim.emoteTimer > 0 ? anim.emoteKind : null;
          m.worldAnim = emote ?? (pose ? pose.pose ?? "sit" : "idle");
          m.animPhase = emote ? anim.emoteElapsed : 0;
          m.expression = emote === "doze" ? "sleepy" : "happy";
          m.blush = emote ? 0.45 : 0.25;
          continue;
        }
        if (distToPlayer < nearestDist && m.flightAlt < 1.2) {
          nearestDist = distToPlayer;
          nearestId = m.spec.id;
        }

        const isFocused = m.spec.id === focusedActorId;
        if (isFocused && m.speechTimer > 0 && m.speechTimer < 900) {
          // 대화/상호작용 포커스 대상은 기존 길거리 잡담 말풍선을 즉시 정리해 3D 얼굴·이름표 가림을 방지한다
          m.speech = "";
          m.speechTimer = 0;
        }

        if (m.dutyPhase && !(standupActive && standupParticipants.has(m.spec.id))
          && !standupDismissals.has(m.spec.id) && !(roundtableActive && roundtableParticipants.has(m.spec.id))) {
          const companion = companionActorIds.indexOf(m.spec.id);
          if (companion >= 0) {
            companionActorIds.splice(companion, 1);
            companionStates.delete(m.spec.id);
            companionCtx?.onCompanionDutyReturn?.(m.spec);
          }
          patrolStates.delete(m.spec.id);
          dutyFlights.update(m, dt, elapsed, isFocused, !!companionCtx?.reducedMotion,
            companionCtx?.getGroundHeight ?? flatGround, navGrid);
          continue;
        }

        // 공용 활동 틀이 대여한 쉬는 몽글의 이동·표정 처리(대화 포커스나 점호·원탁 시 양보)
        const leaseTarget = !isFocused ? activityLeasedTargets.get(m.spec.id) : undefined;
        if (leaseTarget) {
          const anim = getOrCreateAnimState(m.spec.id);
          advanceActorReactionTimers(anim, dt);
          const dx = leaseTarget.tx - m.x;
          const dz = leaseTarget.tz - m.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.22) {
            const speed = Math.min(3.2, Math.max(1.4, dist * 1.4));
            const step = Math.min(dist, speed * dt);
            const next = resolveMovement(m.x, m.z, m.x + (dx / dist) * step, m.z + (dz / dist) * step, 0.44);
            m.x = next.x;
            m.z = next.z;
            m.tx = leaseTarget.tx;
            m.tz = leaseTarget.tz;
            m.moving = true;
            m.moveSpeed = speed;
            const targetYaw = Math.atan2(dx, dz);
            let dyaw = targetYaw - m.yaw;
            while (dyaw > Math.PI) dyaw -= Math.PI * 2;
            while (dyaw < -Math.PI) dyaw += Math.PI * 2;
            m.yaw += dyaw * Math.min(1, dt * 8.5);
          } else {
            m.tx = m.x;
            m.tz = m.z;
            m.moving = false;
            m.moveSpeed = 0;
            if (leaseTarget.faceX !== undefined && leaseTarget.faceZ !== undefined) {
              const targetYaw = Math.atan2(leaseTarget.faceX - m.x, leaseTarget.faceZ - m.z);
              let dyaw = targetYaw - m.yaw;
              while (dyaw > Math.PI) dyaw -= Math.PI * 2;
              while (dyaw < -Math.PI) dyaw += Math.PI * 2;
              m.yaw += dyaw * Math.min(1, dt * 7.5);
            }
          }
          m.flightAlt = 0;
          m.flightRoll = 0;
          m.flightPitch = 0;
          if (anim.emoteTimer > 0 && anim.emoteKind) {
            m.worldAnim = anim.emoteKind;
            m.animPhase = anim.emoteElapsed;
            m.expression = anim.emoteKind === "doze" ? "sleepy" : "happy";
            m.blush = anim.emoteKind === "doze" ? 0.2 : 0.45;
          } else if (m.moving) {
            m.worldAnim = "walk";
            m.animPhase = 0;
            m.expression = "happy";
            m.blush = 0.2;
          } else {
            m.worldAnim = "idle";
            m.animPhase = 0;
            m.expression = "happy";
            m.blush = 0.2;
          }
          m.gazeTargetX = leaseTarget.faceX ?? null;
          m.gazeTargetZ = leaseTarget.faceZ ?? null;
          continue;
        }

        // 동행 사령관 편대(함께 산책 V자 행렬 · 모닥불 합석 · 하늘 순찰 V자 편대 비행 · 작업 시 개별 자동 복귀)
        // 단, 광장 아침 점호·해산 진행 중에는 월드 동행 행렬이 점호 대형·해산에 양보한다.
        const standupYieldsCompanion =
          (standupActive && standupParticipants.has(m.spec.id))
          || standupDismissals.has(m.spec.id);
        const slotIndex = standupYieldsCompanion ? -1 : companionActorIds.indexOf(m.spec.id);
        if (slotIndex >= 0) {
          const dutyActive = m.spec.state === "running" || m.spec.needsAttention;
          if (dutyActive) {
            companionActorIds.splice(slotIndex, 1);
            companionStates.delete(m.spec.id);
            m.flightAlt = 0;
            m.flightRoll = 0;
            m.flightPitch = 0;
            const psDuty = patrolStates.get(m.spec.id);
            if (psDuty) {
              psDuty.route.length = 0;
              psDuty.workingCommute = false;
              psDuty.waitTimer = 0;
            }
            m.hopBoost = Math.max(m.hopBoost, 1.1);
            companionCtx?.onCompanionDutyReturn?.(m.spec);
            // 일반 워크플로우 루프로 자연스럽게 fall-through해 자기 마을로 달려간다
          } else if (!isFocused) {
            const cs = getOrCreateCompanionState(m.spec.id);
            const side = slotIndex % 2 === 0 ? 1 : -1;
            const rank = Math.floor(slotIndex / 2) + 1;

            const cYaw = companionCtx?.playerYaw ?? 0;
            const takeoffPhase = companionCtx?.playerTakeoffPhase ?? "none";
            const takeoffProgress = companionCtx?.playerTakeoffProgress ?? 0;
            const pFlying = companionCtx?.playerFlying ?? false;
            const pDiving = companionCtx?.playerDiving ?? false;
            const pFlightAlt = companionCtx?.playerFlightAlt ?? 0;
            const pMoveSpeed = companionCtx?.playerMoveSpeed ?? 0;
            const pFlightRoll = companionCtx?.playerFlightRoll ?? 0;
            const pFlightPitch = companionCtx?.playerFlightPitch ?? 0;
            const pBarrelRollTimer = companionCtx?.playerBarrelRollTimer ?? 0;
            const pHeroLandTimer = companionCtx?.playerHeroLandTimer ?? 0;
            const pCampfire = companionCtx?.playerSittingAtCampfire ?? false;
            const getGroundHeight = companionCtx?.getGroundHeight;
            if (getGroundHeight) lastCompanionGroundHeight = getGroundHeight;

            const anim = getOrCreateAnimState(m.spec.id);
            advanceActorReactionTimers(anim, dt);
            if (anim.photoPoseTimer > 0) {
              anim.photoPoseTimer = Math.max(0, anim.photoPoseTimer - dt);
            }

            const rightX = Math.cos(cYaw);
            const rightZ = -Math.sin(cYaw);
            const backX = -Math.sin(cYaw);
            const backZ = -Math.cos(cYaw);

            // 1) 1단계 줌인 화이팅 이륙 충전: 제독 양옆 부채꼴 대형으로 함께 화이팅 포즈!
            if (takeoffPhase === "charge") {
              const lat = side * (1.75 + (rank - 1) * 1.15);
              const back = (rank - 1) * 1.15;
              const slotX = playerPos.x + rightX * lat + backX * back;
              const slotZ = playerPos.z + rightZ * lat + backZ * back;
              const resolved = resolveMovement(m.x, m.z, m.x + (slotX - m.x) * Math.min(1, dt * 8), m.z + (slotZ - m.z) * Math.min(1, dt * 8), 0.44);
              m.x = resolved.x;
              m.z = resolved.z;
              m.tx = m.x;
              m.tz = m.z;
              m.flightAlt = 0;
              m.flightRoll = 0;
              m.flightPitch = 0;
              cs.worldYInit = false;
              m.yaw = cYaw;
              m.moving = false;
              m.moveSpeed = 0;
              m.worldAnim = "takeoff-charge";
              m.animPhase = takeoffProgress;
              m.expression = "happy";
              m.blush = 0.78;
              m.gazeTargetX = null;
              m.gazeTargetZ = null;
              cs.prevHeroLand = false;
              continue;
            }

            // 2) 2단계 회오리 수직 상승: 편대 전체가 나란히 빙글빙글 회오리 급상승!
            if (takeoffPhase === "ascend") {
              const lat = side * (2.0 + (rank - 1) * 1.35);
              const back = 0.75 + (rank - 1) * 1.35;
              const slotX = playerPos.x + rightX * lat + backX * back;
              const slotZ = playerPos.z + rightZ * lat + backZ * back;
              const k = Math.min(1, dt * 7.5);
              m.x += (slotX - m.x) * k;
              m.z += (slotZ - m.z) * k;
              m.tx = m.x;
              m.tz = m.z;
              const mGy = getGroundHeight ? Math.max(-0.05, getGroundHeight(m.x, m.z)) : 0;
              if (!cs.worldYInit) {
                cs.worldY = mGy + m.flightAlt;
                cs.worldYInit = true;
              }
              const targetWorldY = getGroundHeight
                ? Math.max(mGy, playerPos.y - 0.25 * rank)
                : Math.max(0, pFlightAlt - 0.25 * rank);
              cs.worldY += (targetWorldY - cs.worldY) * Math.min(1, dt * 10);
              if (cs.worldY < mGy) cs.worldY = mGy;
              m.flightAlt = Math.max(0, cs.worldY - mGy);
              m.flightRoll = 0;
              m.flightPitch = 0;
              m.yaw = cYaw;
              m.moving = true;
              m.moveSpeed = 12;
              m.worldAnim = "takeoff-ascend";
              m.animPhase = takeoffProgress;
              m.expression = "happy";
              m.blush = 0.65;
              m.gazeTargetX = null;
              m.gazeTargetZ = null;
              cs.sparkleAccum += dt;
              const ascendSparkleInterval = 0.055 + Math.min(0.05, (rank - 1) * 0.015);
              if (cs.sparkleAccum >= ascendSparkleInterval) {
                cs.sparkleAccum = 0;
                spawnTrailSparkle(m.x, cs.worldY + 0.3, m.z, 0xfde047, 0.62, false);
              }
              continue;
            }

            // 3) 하늘 순찰 V자 편대 동시 비행 (+ Shift 부스트 밀착 추종 · 미니 별꼬리 · Space 배럴롤 파도 전파!)
            if (pFlying) {
              const pBoosting = companionCtx?.playerBoosting ?? false;
              const pVx = companionCtx?.playerVx ?? 0;
              const pVz = companionCtx?.playerVz ?? 0;
              const lat = side * (2.1 + (rank - 1) * 1.75);
              const back = 1.6 + (rank - 1) * 1.65;
              const leadSec = pBoosting ? 0.055 : 0.03;
              const wingX = playerPos.x + pVx * leadSec + rightX * lat + backX * back;
              const wingZ = playerPos.z + pVz * leadSec + rightZ * lat + backZ * back;
              const k = Math.min(1, dt * (pBoosting ? 16.5 : 8.5));
              m.x += (wingX - m.x) * k;
              m.z += (wingZ - m.z) * k;
              m.tx = wingX;
              m.tz = wingZ;
              const mGy = getGroundHeight ? Math.max(-0.05, getGroundHeight(m.x, m.z)) : 0;
              if (!cs.worldYInit) {
                cs.worldY = mGy + m.flightAlt;
                cs.worldYInit = true;
              }
              const minWingWorldY = mGy + (getGroundHeight ? 1.8 : 0.6);
              const wingWorldY = getGroundHeight
                ? Math.max(minWingWorldY, playerPos.y - 0.28 * rank + Math.sin(elapsed * 2.7 + slotIndex * 0.9) * 0.28)
                : Math.max(0.6, pFlightAlt - 0.28 * rank + Math.sin(elapsed * 2.7 + slotIndex * 0.9) * 0.28);
              cs.worldY += (wingWorldY - cs.worldY) * Math.min(1, dt * (pBoosting ? 10.5 : 6.8));
              if (cs.worldY < minWingWorldY) cs.worldY = minWingWorldY;
              m.flightAlt = Math.max(0, cs.worldY - mGy);

              // 플레이어 배럴롤 감지 → V자 편대를 따라 앞줄→뒷줄 순차 파도처럼 360° 배럴롤!
              if (pBarrelRollTimer > 0.42 && cs.barrelDelay <= 0 && cs.barrelTimer <= 0) {
                cs.barrelDelay = 0.09 + (rank - 1) * 0.08 + (side < 0 ? 0.03 : 0);
              }
              let extraRoll = 0;
              if (cs.barrelDelay > 0) {
                cs.barrelDelay = Math.max(0, cs.barrelDelay - dt);
                if (cs.barrelDelay === 0) {
                  cs.barrelTimer = 0.55;
                }
              }
              if (cs.barrelTimer > 0) {
                cs.barrelTimer = Math.max(0, cs.barrelTimer - dt);
                const u = 1 - cs.barrelTimer / 0.55;
                const smoothU = u * u * (3 - 2 * u);
                extraRoll = smoothU * Math.PI * 2;
              }

              let dfYaw = cYaw - m.yaw;
              while (dfYaw > Math.PI) dfYaw -= Math.PI * 2;
              while (dfYaw < -Math.PI) dfYaw += Math.PI * 2;
              m.yaw += dfYaw * Math.min(1, dt * (pBoosting ? 13.0 : 8.5));
              m.moving = pMoveSpeed > 0.6;
              m.moveSpeed = pMoveSpeed;
              m.flightRoll = pFlightRoll + extraRoll;
              m.flightPitch = pFlightPitch;
              m.worldAnim = "fly";
              m.animPhase = 0;
              m.expression = pBoosting || pMoveSpeed > 20 ? "happy" : "normal";
              m.blush = pBoosting ? 0.72 : pMoveSpeed > 20 ? 0.55 : 0.25;
              m.gazeTargetX = null;
              m.gazeTargetZ = null;

              cs.sparkleAccum += dt;
              const flySparkleInterval = pBoosting
                ? 0.034 + Math.min(0.024, (rank - 1) * 0.006)
                : 0.09 + Math.min(0.06, (rank - 1) * 0.015);
              if (pMoveSpeed > 2.5 && cs.sparkleAccum >= flySparkleInterval) {
                cs.sparkleAccum = 0;
                const trailColor = pBoosting
                  ? (((Math.floor(elapsed * 24) + slotIndex) % 2 === 0) ? vividToneHex(m.spec.tone) : 0xffe57f)
                  : 0x7dd3fc;
                spawnTrailSparkle(
                  m.x + backX * 0.45,
                  cs.worldY + 0.45,
                  m.z + backZ * 0.45,
                  trailColor,
                  pBoosting ? 0.68 : 0.55,
                  pBoosting,
                );
              }
              cs.prevHeroLand = false;
              continue;
            }

            // 4) 유성 급강하 편대 동반 착지
            if (pDiving) {
              const lat = side * (1.9 + (rank - 1) * 1.25);
              const back = 0.5 + (rank - 1) * 1.15;
              const diveX = playerPos.x + rightX * lat + backX * back;
              const diveZ = playerPos.z + rightZ * lat + backZ * back;
              const k = Math.min(1, dt * 9.5);
              m.x += (diveX - m.x) * k;
              m.z += (diveZ - m.z) * k;
              m.tx = diveX;
              m.tz = diveZ;
              const mGy = getGroundHeight ? Math.max(-0.05, getGroundHeight(m.x, m.z)) : 0;
              if (!cs.worldYInit) {
                cs.worldY = mGy + m.flightAlt;
                cs.worldYInit = true;
              }
              const targetDiveY = getGroundHeight ? Math.max(mGy, playerPos.y) : Math.max(0, pFlightAlt);
              cs.worldY += (targetDiveY - cs.worldY) * Math.min(1, dt * 11.5);
              if (cs.worldY < mGy) cs.worldY = mGy;
              m.flightAlt = Math.max(0, cs.worldY - mGy);
              m.yaw = cYaw;
              m.moving = true;
              m.moveSpeed = Math.max(16, pMoveSpeed);
              m.flightRoll = pFlightRoll;
              m.flightPitch = pFlightPitch;
              m.worldAnim = "dive";
              m.animPhase = elapsed;
              m.expression = "happy";
              m.blush = 0.65;
              m.gazeTargetX = null;
              m.gazeTargetZ = null;
              cs.prevHeroLand = false;
              continue;
            }

            // 5) 유성 착지 직후 편대 동반 히어로 착지 → 기쁜 박수/환호!
            if (pHeroLandTimer > 0) {
              cs.worldYInit = false;
              m.flightAlt *= Math.max(0, 1 - dt * 16);
              if (m.flightAlt < 0.04) m.flightAlt = 0;
              m.flightRoll = 0;
              m.flightPitch = 0;
              const safeLand = resolveMovement(m.x, m.z, m.x, m.z, 0.46);
              m.x = safeLand.x;
              m.z = safeLand.z;
              m.tx = m.x;
              m.tz = m.z;
              m.moving = false;
              m.moveSpeed = 0;
              m.worldAnim = "hero-land";
              m.animPhase = 1 - Math.min(1, pHeroLandTimer / 0.56);
              m.expression = "happy";
              m.blush = 0.72;
              m.gazeTargetX = playerPos.x;
              m.gazeTargetZ = playerPos.z;
              cs.prevHeroLand = true;
              continue;
            }

            if (cs.prevHeroLand) {
              cs.prevHeroLand = false;
              m.hopBoost = Math.max(m.hopBoost, 1.35);
              triggerActorEmote(m.spec.id, "cheer", 1.15);
              spawnBurst(m.x, 1.4, m.z, 0xfde047, 8);
            }

            // 지상 복귀 정리
            cs.worldYInit = false;
            m.flightAlt *= Math.max(0, 1 - dt * 12);
            if (m.flightAlt < 0.02) m.flightAlt = 0;
            m.flightRoll *= Math.max(0, 1 - dt * 12);
            m.flightPitch *= Math.max(0, 1 - dt * 12);

            // 6) 모닥불 합석 동행: 모닥불(PLAZA_LAYOUT.campfire) 기준 북·동·서쪽(남쪽 벤치·카메라 맞은편 호)에 둘러앉아 불멍!
            if (pCampfire) {
              const cfX = PLAZA_LAYOUT.campfire.x;
              const cfZ = PLAZA_LAYOUT.campfire.z;
              let seatX: number;
              let seatZ: number;
              const presetSeat = CAMPFIRE_COMPANION_SEATS[slotIndex];
              if (presetSeat) {
                seatX = presetSeat.x;
                seatZ = presetSeat.z;
              } else {
                const outerIdx = slotIndex - CAMPFIRE_COMPANION_SEATS.length;
                const outerCount = Math.max(1, companionActorIds.length - CAMPFIRE_COMPANION_SEATS.length);
                const theta = outerCount === 1
                  ? -Math.PI * 0.5
                  : -0.18 - (outerIdx / (outerCount - 1)) * (Math.PI - 0.36);
                seatX = cfX + Math.cos(theta) * 3.35;
                seatZ = cfZ + Math.sin(theta) * 3.35;
              }
              const sd = Math.hypot(seatX - m.x, seatZ - m.z);
              if (sd > 0.36) {
                // 모닥불 반대편에서 직진 시 화덕 콜라이더(r=1.36m)에 걸리지 않도록 외곽 반경 2.28m 원호로 부드럽게 우회
                let navX = seatX;
                let navZ = seatZ;
                const distFromFire = Math.hypot(m.x - cfX, m.z - cfZ);
                if (distFromFire < 5.5) {
                  const aCur = Math.atan2(m.z - cfZ, m.x - cfX);
                  const aSeat = Math.atan2(seatZ - cfZ, seatX - cfX);
                  let dAng = aSeat - aCur;
                  while (dAng > Math.PI) dAng -= Math.PI * 2;
                  while (dAng < -Math.PI) dAng += Math.PI * 2;
                  if (Math.abs(dAng) > 0.65) {
                    const aStep = aCur + Math.sign(dAng) * Math.min(Math.abs(dAng), 0.72);
                    const orbitR = 2.28;
                    navX = cfX + Math.cos(aStep) * orbitR;
                    navZ = cfZ + Math.sin(aStep) * orbitR;
                  }
                }
                const nd = Math.hypot(navX - m.x, navZ - m.z);
                const step = Math.min(sd, 3.6 * dt);
                const dirX = nd > 1e-4 ? (navX - m.x) / nd : (seatX - m.x) / sd;
                const dirZ = nd > 1e-4 ? (navZ - m.z) / nd : (seatZ - m.z) / sd;
                const resolved = resolveMovement(m.x, m.z, m.x + dirX * step, m.z + dirZ * step, 0.44);
                m.x = resolved.x;
                m.z = resolved.z;
                m.tx = seatX;
                m.tz = seatZ;
                m.yaw = Math.atan2(dirX, dirZ);
                m.moving = true;
                m.moveSpeed = 3.2;
                m.worldAnim = "walk";
                m.expression = "happy";
                m.blush = 0.35;
              } else {
                m.tx = m.x;
                m.tz = m.z;
                m.moving = false;
                m.moveSpeed = 0;
                const fireYaw = Math.atan2(cfX - m.x, cfZ - m.z);
                let df = fireYaw - m.yaw;
                while (df > Math.PI) df -= Math.PI * 2;
                while (df < -Math.PI) df += Math.PI * 2;
                m.yaw += df * Math.min(1, dt * 6.5);
                m.worldAnim = isNight ? "doze" : "sit";
                m.expression = isNight ? "sleepy" : "happy";
                m.blush = 0.48;
                m.gazeTargetX = cfX;
                m.gazeTargetZ = cfZ;
              }
              continue;
            }

            // 7) 지상 함께 산책: 별 제독 뒤로 좌우 교대 V자 오리 행렬을 이뤄 경쾌하게 추종!
            const walkLat = side * (1.15 + (rank - 1) * 0.85);
            const walkBack = 1.75 + (rank - 1) * 1.35;
            const followX = playerPos.x + backX * walkBack + rightX * walkLat;
            const followZ = playerPos.z + backZ * walkBack + rightZ * walkLat;
            const followDist = Math.hypot(followX - m.x, followZ - m.z);

            if (followDist > 16.0) {
              // 강이나 장애물로 너무 멀어졌으면 부드럽게 별빛 워프 합류
              const safe = resolveMovement(playerPos.x, playerPos.z, followX, followZ, 0.46);
              m.x = safe.x;
              m.z = safe.z;
              spawnBurst(m.x, 1.35, m.z, 0xfde047, 8);
            }

            let companionActualSpd = 0;
            if (followDist > 0.85 && anim.photoPoseTimer <= 0) {
              const spd = followDist > 5.0 ? 5.8 : followDist > 2.6 ? 4.1 : 2.9;
              const step = Math.min(followDist - 0.55, spd * dt);
              if (step > 0.001) {
                const steered = stepWithObstacleSteering(m.spec.id, m.x, m.z, followX, followZ, step, 0.45, dt, resolveMovement);
                const moved = steered.moved;
                m.x = steered.x;
                m.z = steered.z;
                m.yaw = steered.yaw;
                m.moving = moved > 0.002;
                companionActualSpd = dt > 0.0001 ? moved / dt : 0;
              } else {
                m.moving = false;
              }
            } else {
              m.moving = false;
              const lookTargetX = anim.photoPoseTimer > 0 && anim.photoLookX !== null ? anim.photoLookX : playerPos.x;
              const lookTargetZ = anim.photoPoseTimer > 0 && anim.photoLookZ !== null ? anim.photoLookZ : playerPos.z;
              const targetYaw = Math.atan2(lookTargetX - m.x, lookTargetZ - m.z);
              let df = targetYaw - m.yaw;
              while (df > Math.PI) df -= Math.PI * 2;
              while (df < -Math.PI) df += Math.PI * 2;
              m.yaw += df * Math.min(1, dt * 6.5);
            }

            m.tx = followX;
            m.tz = followZ;
            m.moveSpeed = companionActualSpd;
            m.animPhase = anim.emoteTimer > 0 ? anim.emoteElapsed : 0;
            m.gazeTargetX = anim.photoPoseTimer > 0 && anim.photoLookX !== null ? anim.photoLookX : playerPos.x;
            m.gazeTargetZ = anim.photoPoseTimer > 0 && anim.photoLookZ !== null ? anim.photoLookZ : playerPos.z;

            if (anim.photoPoseTimer > 0) {
              m.worldAnim = "cheer";
              m.expression = "happy";
              m.blush = 0.85;
            } else if (anim.emoteTimer > 0 && anim.emoteKind) {
              m.worldAnim = anim.emoteKind;
              m.expression = "happy";
              m.blush = 0.8;
            } else if (m.moving) {
              m.worldAnim = companionActualSpd > 3.5 ? "sprint" : "walk";
              m.expression = "happy";
              m.blush = 0.25;
            } else {
              m.worldAnim = "idle";
              m.expression = "happy";
              m.blush = 0.35;
            }
            continue;
          }
        }

        // 비동행 액터는 비행 고도/기울기 0으로 깔끔히 유지
        m.flightAlt = 0;
        m.flightRoll = 0;
        m.flightPitch = 0;

        // 입장 웰컴 브리핑: 가장 가까운 사령관이 제독 앞 ~2.4m까지 달려와 점프·손흔들기 + 4.8초간 브리핑 말풍선 연출
        if (welcomeBriefing && welcomeBriefing.actorId === m.spec.id) {
          if (
            isFocused
            || standupActive
            || standupDismissals.has(m.spec.id)
            || (companionCtx?.playerFlying ?? false)
          ) {
            welcomeBriefing = null;
          } else {
            welcomeBriefing.timer -= dt;
            if (welcomeBriefing.timer <= 0) {
              welcomeBriefing = null;
            } else {
              const anim = getOrCreateAnimState(m.spec.id);
              advanceActorReactionTimers(anim, dt);
              const bDist = Math.hypot(welcomeBriefing.targetX - m.x, welcomeBriefing.targetZ - m.z);
              if (!welcomeBriefing.arrived && bDist > 0.55) {
                const step = Math.min(bDist, 4.9 * dt);
                const steered = stepWithObstacleSteering(
                  m.spec.id,
                  m.x,
                  m.z,
                  welcomeBriefing.targetX,
                  welcomeBriefing.targetZ,
                  step,
                  0.46,
                  dt,
                  resolveMovement,
                );
                const moved = steered.moved;
                m.x = steered.x;
                m.z = steered.z;
                m.tx = welcomeBriefing.targetX;
                m.tz = welcomeBriefing.targetZ;
                m.yaw = steered.yaw;
                m.moving = moved > 0.002;
                m.moveSpeed = dt > 0.0001 ? moved / dt : 0;
                m.worldAnim = m.moveSpeed > 3.5 ? "sprint" : "walk";
                m.expression = "happy";
                m.blush = 0.45;
                m.gazeTargetX = welcomeBriefing.lookX;
                m.gazeTargetZ = welcomeBriefing.lookZ;
                if (moved < 0.002 && bDist < 3.6) {
                  // 장애물로 더 가까이 못 가도 즉시 도착 처리해 브리핑 개시
                  welcomeBriefing.arrived = true;
                  welcomeBriefing.timer = Math.max(welcomeBriefing.timer, 4.8);
                  m.hopBoost = Math.max(m.hopBoost, 1.45);
                  triggerActorEmote(m.spec.id, "wave", 2.4);
                  m.speech = welcomeBriefing.speech;
                  m.speechTimer = 4.8;
                  spawnBurst(m.x, 1.55, m.z, 0xfde047, 12);
                }
              } else {
                if (!welcomeBriefing.arrived) {
                  welcomeBriefing.arrived = true;
                  welcomeBriefing.timer = 4.8;
                  m.hopBoost = Math.max(m.hopBoost, 1.45);
                  triggerActorEmote(m.spec.id, "wave", 2.4);
                  m.speech = welcomeBriefing.speech;
                  m.speechTimer = 4.8;
                  spawnBurst(m.x, 1.55, m.z, 0xfde047, 12);
                }
                m.tx = m.x;
                m.tz = m.z;
                m.moving = false;
                m.moveSpeed = 0;
                const lookYaw = Math.atan2(welcomeBriefing.lookX - m.x, welcomeBriefing.lookZ - m.z);
                let df = lookYaw - m.yaw;
                while (df > Math.PI) df -= Math.PI * 2;
                while (df < -Math.PI) df += Math.PI * 2;
                m.yaw += df * Math.min(1, dt * 7.5);
                m.worldAnim = anim.emoteTimer > 0 && anim.emoteKind ? anim.emoteKind : "idle";
                m.animPhase = anim.emoteTimer > 0 ? anim.emoteElapsed : 0;
                m.expression = "happy";
                m.blush = 0.72;
                m.gazeTargetX = welcomeBriefing.lookX;
                m.gazeTargetZ = welcomeBriefing.lookZ;
              }
              continue;
            }
          }
        }

        // 합동 작전 원탁 회의 전용 분기: 점호·일반 순찰·도망·수면에 덮이지 않고 좌석·높이·중앙 응시·반응 연출을 유지
        const rtEntry = roundtableActive ? roundtableParticipants.get(m.spec.id) ?? null : null;
        if (rtEntry) {
          if (rtEntry.speakTimer > 0) {
            rtEntry.speakTimer = Math.max(0, rtEntry.speakTimer - dt);
          }
          if (rtEntry.reactTimer > 0) {
            rtEntry.reactTimer = Math.max(0, rtEntry.reactTimer - dt);
            if (rtEntry.reactTimer === 0) {
              rtEntry.lookAtActorId = null;
            }
          }

          const anim = getOrCreateAnimState(m.spec.id);
          advanceActorReactionTimers(anim, dt);
          anim.banterTimer = 0;
          anim.banterPartnerX = null;
          anim.banterPartnerZ = null;
          anim.sleepyTimer = 0;
          anim.wasSleeping = false;
          anim.shakeTimer = 0;

          const isStool = rtEntry.state.seat.seatKind === "stool";
          const dx = rtEntry.targetX - m.x;
          const dz = rtEntry.targetZ - m.z;
          const dist = Math.hypot(dx, dz);

          if (!rtEntry.seated && dist > 0.14) {
            const approachSpeed = dist < 1.5 ? Math.max(1.25, 3.8 * (dist / 1.5)) : 4.2;
            const step = Math.min(dist, approachSpeed * dt);
            let movedDist = step;
            let moveYaw = Math.atan2(dx, dz);
            if (isStool && dist <= 2.35) {
              // 파빌리온 충돌체 내부 쿠션 의자로 부드럽게 진입·착석(충돌체 밀림 예외)
              m.x += (dx / dist) * step;
              m.z += (dz / dist) * step;
            } else {
              const steered = stepWithObstacleSteering(
                m.spec.id,
                m.x,
                m.z,
                rtEntry.targetX,
                rtEntry.targetZ,
                step,
                0.44,
                dt,
                resolveMovement,
              );
              if (steered.moved < step * 0.22 && ((isStool && dist < 3.6) || (!isStool && dist < 1.15))) {
                m.x += (dx / dist) * step;
                m.z += (dz / dist) * step;
              } else {
                m.x = steered.x;
                m.z = steered.z;
                movedDist = steered.moved;
                if (steered.moved > 0.002) {
                  moveYaw = steered.yaw;
                }
              }
            }
            m.tx = rtEntry.targetX;
            m.tz = rtEntry.targetZ;
            m.moving = movedDist > 0.002;
            m.moveSpeed = dt > 0.0001 ? movedDist / dt : 0;
            let dYaw = moveYaw - m.yaw;
            while (dYaw > Math.PI) dYaw -= Math.PI * 2;
            while (dYaw < -Math.PI) dYaw += Math.PI * 2;
            m.yaw += dYaw * Math.min(1, dt * 10.5);
            const targetSeatY = isStool && dist < 0.85 ? rtEntry.state.seat.seatYOffset : 0;
            m.seatYOffset += (targetSeatY - m.seatYOffset) * Math.min(1, dt * 8.0);
            m.gazeTargetX = WORLD_ROUNDTABLE_POS.x;
            m.gazeTargetZ = WORLD_ROUNDTABLE_POS.z;
          } else {
            rtEntry.seated = true;
            const snapT = Math.min(1, dt * 10.0);
            m.x += (rtEntry.targetX - m.x) * snapT;
            m.z += (rtEntry.targetZ - m.z) * snapT;
            m.tx = rtEntry.targetX;
            m.tz = rtEntry.targetZ;
            m.moving = false;
            m.moveSpeed = 0;
            m.seatYOffset += (rtEntry.state.seat.seatYOffset - m.seatYOffset) * Math.min(1, dt * 10.0);

            let desiredYaw = rtEntry.state.seat.facingYaw;
            let gazeX: number = WORLD_ROUNDTABLE_POS.x;
            let gazeZ: number = WORLD_ROUNDTABLE_POS.z;
            if (rtEntry.reactTimer > 0 && rtEntry.lookAtActorId) {
              const speakerMotion = motions.get(rtEntry.lookAtActorId);
              if (speakerMotion) {
                const speakerYaw = Math.atan2(speakerMotion.x - m.x, speakerMotion.z - m.z);
                let tilt = speakerYaw - desiredYaw;
                while (tilt > Math.PI) tilt -= Math.PI * 2;
                while (tilt < -Math.PI) tilt += Math.PI * 2;
                desiredYaw += Math.max(-0.42, Math.min(0.42, tilt * 0.35));
                gazeX = speakerMotion.x;
                gazeZ = speakerMotion.z;
              }
            }
            let dYaw = desiredYaw - m.yaw;
            while (dYaw > Math.PI) dYaw -= Math.PI * 2;
            while (dYaw < -Math.PI) dYaw += Math.PI * 2;
            m.yaw += dYaw * Math.min(1, dt * 8.0);
            m.gazeTargetX = gazeX;
            m.gazeTargetZ = gazeZ;
          }

          roundtablePolicyScratch.activity = rtEntry.state.activity;
          roundtablePolicyScratch.seatKind = rtEntry.state.seat.seatKind;
          roundtablePolicyScratch.isSpeakingNow = rtEntry.speakTimer > 0;
          roundtablePolicyScratch.isReactingNow = rtEntry.reactTimer > 0;
          roundtablePolicyScratch.reactionKind = rtEntry.reactionKind;
          presentationInputScratch.state = m.spec.state;
          presentationInputScratch.activity = m.spec.activity;
          presentationInputScratch.workStep = m.spec.workStep ?? null;
          presentationInputScratch.needsAttention = false;
          presentationInputScratch.focused = false;
          presentationInputScratch.moving = m.moving;
          presentationInputScratch.sprinting = m.moveSpeed > WORLD_ACTOR_SPRINT_SPEED;
          presentationInputScratch.celebrating = director.celebratingTimer > 0;
          presentationInputScratch.photoPose = anim.photoPoseTimer > 0;
          presentationInputScratch.emoteKind = anim.emoteKind;
          presentationInputScratch.emoteRemainingSec = anim.emoteTimer;
          presentationInputScratch.emoteElapsedSec = anim.emoteElapsed;
          presentationInputScratch.standup = null;
          presentationInputScratch.roundtable = roundtablePolicyScratch;
          presentationInputScratch.surprised = false;
          presentationInputScratch.shaking = false;
          presentationInputScratch.bantering = false;
          presentationInputScratch.speaking = false;
          presentationInputScratch.sleeping = false;
          presentationInputScratch.inAttentionRange = false;
          const rtPresentation = resolveActorPresentationInto(presentationInputScratch, presentationOutScratch);
          m.animPhase = rtPresentation.animPhase;
          m.worldAnim = rtPresentation.worldAnim;
          m.expression = rtPresentation.expression;
          m.blush = rtPresentation.blush;
          continue;
        } else if (m.seatYOffset > 0.001) {
          m.seatYOffset = Math.max(0, m.seatYOffset - dt * 2.8);
          if (m.seatYOffset < 0.001) m.seatYOffset = 0;
        }

        const patrolPlan = m.spec.role === "commodore" && m.spec.commodoreId
          ? villagePatrolPlans.get(m.spec.commodoreId)
          : undefined;
        const effectiveWorkStep = patrolPlan?.villageWorkStep ?? m.spec.workStep ?? null;
        workCtxScratch.state = m.spec.state;
        workCtxScratch.activity = m.spec.activity;
        workCtxScratch.workStep = effectiveWorkStep;
        const actorWorking = isActorWorking(workCtxScratch);
        let moveSpeed = m.carrying ? 4.8 : 2.65;
        let patrolFaceX: number | null = null;
        let patrolFaceZ: number | null = null;

        const activeStandupEntry = standupActive ? standupParticipants.get(m.spec.id) ?? null : null;
        const activeDismissal = !standupActive ? standupDismissals.get(m.spec.id) ?? null : null;

        if (activeStandupEntry) {
          // 광장 아침 점호 전용 장면 제어(마을 순찰 계획 유무와 무관하게 종 동기·호명 전진·복귀·장기 유지 일관 동작)
          const ps = getOrCreatePatrolState(m);
          if (isFocused) {
            m.tx = m.x;
            m.tz = m.z;
            ps.route.length = 0;
            ps.chatPauseTimer = 0;
            moveSpeed = 0;
            patrolFaceX = playerPos.x;
            patrolFaceZ = playerPos.z;
          } else {
            const useLivePlayer =
              playerPos.z > -0.8
              && Math.hypot(playerPos.x - standupViewerX, playerPos.z - standupViewerZ) < 11.0;
            const viewerX = useLivePlayer ? playerPos.x : standupViewerX;
            const viewerZ = useLivePlayer ? playerPos.z : standupViewerZ;
            const goalX = activeStandupEntry.hasBaseSlot
              ? (activeStandupEntry.steppedForward ? activeStandupEntry.stepX : activeStandupEntry.baseX)
              : m.tx;
            const goalZ = activeStandupEntry.hasBaseSlot
              ? (activeStandupEntry.steppedForward ? activeStandupEntry.stepZ : activeStandupEntry.baseZ)
              : m.tz;

            if (activeStandupEntry.bellAlignDelay > 0) {
              // 소집 종 타종 직후 짧은 반응 구간: 종 방향을 잠시 돌아본 뒤 리듬에 맞춰 일제히 정렬 시작
              activeStandupEntry.bellAlignDelay = Math.max(0, activeStandupEntry.bellAlignDelay - dt);
              moveSpeed = 0;
              patrolFaceX = PARADE_BELL_POS.x;
              patrolFaceZ = PARADE_BELL_POS.z;
              if (activeStandupEntry.bellAlignDelay <= 0 && activeStandupEntry.pendingBellWarp) {
                executeStandupBellWarp(m, activeStandupEntry, ps, goalX, goalZ, viewerX, viewerZ);
              }
            } else {
              if (activeStandupEntry.pendingBellWarp) {
                executeStandupBellWarp(m, activeStandupEntry, ps, goalX, goalZ, viewerX, viewerZ);
              }
              if (ps.route.length === 0) {
                m.tx = goalX;
                m.tz = goalZ;
              }
              const distToTarget = Math.hypot(m.tx - m.x, m.tz - m.z);
              const isLocalStep = ps.route.length === 0 && distToTarget <= 1.65;
              const targetSpeed = isLocalStep
                ? (activeStandupEntry.steppedForward ? STANDUP_STEP_SPEED_MPS : STANDUP_RETURN_SPEED_MPS)
                : STANDUP_RALLY_SPEED_MPS;

              // 점호가 열린 동안에는 20초 이상 유지해도 집결이 풀리지 않도록 유지 타이머를 갱신한다.
              ps.rallying = true;
              ps.rallyHoldTimer = Math.max(ps.rallyHoldTimer, 20.0);
              ps.faceX = viewerX;
              ps.faceZ = viewerZ;
              patrolFaceX = viewerX;
              patrolFaceZ = viewerZ;

              if (ps.rallyArrived) {
                if (distToTarget > 0.14 || ps.route.length > 0) {
                  ps.rallyArrived = false;
                  activeStandupEntry.moveElapsedSec = 0;
                  moveSpeed = targetSpeed;
                } else {
                  activeStandupEntry.moveElapsedSec = 0;
                  moveSpeed = 0;
                }
              } else {
                activeStandupEntry.moveElapsedSec += dt;
                const maxMoveSec = isLocalStep ? STANDUP_MAX_STEP_SEC : STANDUP_MAX_ALIGN_SEC;
                if (activeStandupEntry.moveElapsedSec >= maxMoveSec) {
                  // 장애물·경로 차단으로 일정 시간 내 미도착 시 슬롯으로 안정 합류시켜 화면 밖 이탈/고착을 원천 차단한다.
                  m.x = goalX;
                  m.z = goalZ;
                  m.tx = goalX;
                  m.tz = goalZ;
                  ps.route.length = 0;
                  ps.rallyArrived = true;
                  ps.stuckTimer = 0;
                  ps.replanCount = 0;
                  activeStandupEntry.moveElapsedSec = 0;
                  m.yaw = Math.atan2(viewerX - goalX, viewerZ - goalZ);
                  m.hopBoost = Math.max(m.hopBoost, activeStandupEntry.steppedForward ? 0.52 : 0.36);
                  spawnBurst(m.x, 1.4, m.z, 0xfde047, 8);
                  moveSpeed = 0;
                } else if (distToTarget < 0.55 && ps.route.length > 0) {
                  const nextHop = ps.route.shift()!;
                  m.tx = nextHop.x;
                  m.tz = nextHop.z;
                  ps.faceX = nextHop.faceX;
                  ps.faceZ = nextHop.faceZ;
                  ps.stuckTimer = 0;
                  moveSpeed = STANDUP_RALLY_SPEED_MPS;
                } else if (distToTarget <= 0.10 && ps.route.length === 0) {
                  ps.rallyArrived = true;
                  activeStandupEntry.moveElapsedSec = 0;
                  m.x = m.tx;
                  m.z = m.tz;
                  ps.stuckTimer = 0;
                  ps.replanCount = 0;
                  m.hopBoost = Math.max(m.hopBoost, activeStandupEntry.steppedForward ? 0.52 : 0.32);
                  moveSpeed = 0;
                } else if (ps.route.length === 0 && distToTarget < 1.35) {
                  moveSpeed = targetSpeed * Math.max(0.32, distToTarget / 1.35);
                } else {
                  moveSpeed = targetSpeed;
                }
              }
            }
          }
        } else if (activeDismissal && !isFocused) {
          // 점호 해산 직후: 짧은 인사(손흔들기) 후 대기 타이머 없이 전원이 각자 방향으로 즉시 흩어진다.
          const ps = getOrCreatePatrolState(m);
          activeDismissal.timer -= dt;
          if (activeDismissal.phase === "farewell") {
            moveSpeed = 0;
            patrolFaceX = activeDismissal.faceX;
            patrolFaceZ = activeDismissal.faceZ;
            if (activeDismissal.timer <= 0) {
              activeDismissal.phase = "disperse";
              activeDismissal.timer = 2.0;
              dispatchStandupDispersal(m, ps, idx);
            }
          } else {
            const distToTarget = Math.hypot(m.tx - m.x, m.tz - m.z);
            if (distToTarget < 0.42 && ps.route.length > 0) {
              const nextHop = ps.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              ps.faceX = nextHop.faceX;
              ps.faceZ = nextHop.faceZ;
              ps.stuckTimer = 0;
            }
            if (activeDismissal.timer <= 0 || (distToTarget < 0.35 && ps.route.length === 0)) {
              standupDismissals.delete(m.spec.id);
              ps.waitTimer = 0;
              moveSpeed = STANDUP_DISPERSE_SPEED_MPS;
            } else {
              moveSpeed = STANDUP_DISPERSE_SPEED_MPS;
              patrolFaceX = ps.faceX;
              patrolFaceZ = ps.faceZ;
            }
          }
        } else {
          if (activeDismissal && isFocused) {
            standupDismissals.delete(m.spec.id);
          }
          if (patrolPlan) {
          const ps = getOrCreatePatrolState(m);
          if (ps.greetCooldown > 0) ps.greetCooldown -= dt;
          if (ps.leisureSpeechCooldown > 0) ps.leisureSpeechCooldown -= dt;
          if (ps.workFxCooldown > 0) ps.workFxCooldown -= dt;
          const isWorking = actorWorking;

          if (isFocused) {
            // 대화/상호작용 중인 사령관은 제자리에 멈춰 제독을 응대하고 길거리 잡담을 중단한다
            m.tx = m.x;
            m.tz = m.z;
            ps.route.length = 0;
            ps.chatPauseTimer = 0;
            ps.rallying = false;
            ps.workingCommute = false;
            const focusedAnim = animStates.get(m.spec.id);
            if (focusedAnim) {
              focusedAnim.banterTimer = 0;
              focusedAnim.banterPartnerX = null;
              focusedAnim.banterPartnerZ = null;
            }
          } else if (ps.rallying) {
            // 함대 소집: 배타적 슬롯으로 신속 이동 후 감속 안착 · 도착 완료 시 제자리에 잠금(미세 밀림 재돌진 방지)
            const distToTarget = Math.hypot(m.tx - m.x, m.tz - m.z);
            const baseRallySpeed = ps.rallySpeech ? 4.8 : 4.2;
            if (ps.rallyArrived) {
              if (standupActive && standupParticipants.has(m.spec.id)) {
                // 아침 점호 의식이 열려 있는 동안에는 사령관이 광장 반원 대형을 유지하며 제독(관람자) 정면을 바라본다.
                ps.rallyHoldTimer = Math.max(ps.rallyHoldTimer, 2.0);
                const useLivePlayer =
                  playerPos.z > -0.8
                  && Math.hypot(playerPos.x - standupViewerX, playerPos.z - standupViewerZ) < 11.0;
                ps.faceX = useLivePlayer ? playerPos.x : standupViewerX;
                ps.faceZ = useLivePlayer ? playerPos.z : standupViewerZ;
              } else {
                ps.rallyHoldTimer -= dt;
              }
              patrolFaceX = ps.faceX;
              patrolFaceZ = ps.faceZ;
              if (ps.rallyHoldTimer <= 0) {
                ps.rallying = false;
                ps.rallyArrived = false;
                ps.rallySpeech = null;
                ps.waitTimer = 1.6 + Math.random() * 2.0;
              }
              // 도착 후에는 제자리에 고정(제독이 직접 밀어 1.4m 이상 이탈한 경우에만 천천히 복귀)
              moveSpeed = distToTarget > 1.4 ? 1.5 : 0;
            } else if (distToTarget < 0.55 && ps.route.length > 0) {
              const nextHop = ps.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              ps.faceX = nextHop.faceX;
              ps.faceZ = nextHop.faceZ;
              ps.stuckTimer = 0;
              moveSpeed = baseRallySpeed;
            } else if (
              distToTarget < (standupActive && standupParticipants.has(m.spec.id) ? 0.14 : 0.45)
              && ps.route.length === 0
            ) {
              ps.rallyArrived = true;
              if (standupActive && standupParticipants.has(m.spec.id)) {
                m.x = m.tx;
                m.z = m.tz;
              } else {
                m.tx = m.x;
                m.tz = m.z;
              }
              ps.stuckTimer = 0;
              ps.replanCount = 0;
              m.hopBoost = Math.max(m.hopBoost, 1.68);
              triggerActorEmote(m.spec.id, ps.rallyEmote, 2.4);
              if (m.speechTimer < 900) {
                m.speech = ps.rallySpeech
                  ? `[cheer] ${ps.rallySpeech}`
                  : "[cheer] 집결 완료! 명령을 기다립니다!";
                m.speechTimer = ps.rallySpeech ? 5.2 : 3.5;
              }
              spawnBurst(m.x, 1.5, m.z, 0xfbbf24, 10);
              patrolFaceX = ps.faceX;
              patrolFaceZ = ps.faceZ;
              moveSpeed = 0;
            } else if (ps.route.length === 0 && distToTarget < 1.85) {
              // 도착 감속(Arrival Braking): 최종 슬롯 1.85m 이내에서 부드럽게 감속해 오버슈트/공전 차단
              moveSpeed = baseRallySpeed * Math.max(0.26, distToTarget / 1.85);
            } else {
              moveSpeed = baseRallySpeed;
            }
          } else if (ps.chatPauseTimer > 0) {
            // 길 위 사령관 수다 / 제독 감정표현 반응 중: 2.5초간 상대를 마주 보고 멈춰 서서 대화
            ps.chatPauseTimer = Math.max(0, ps.chatPauseTimer - dt);
            moveSpeed = 0;
            patrolFaceX = ps.chatFaceX ?? ps.faceX;
            patrolFaceZ = ps.chatFaceZ ?? ps.faceZ;
          } else if (!isWorking && m.spec.needsAttention && distToPlayer < 14.0) {
            // 긴급 확인이 필요한 유휴 사령관: 제독 3.4m 앞에서 예의 있게 멈춰 손을 흔듦 (다수 접근 시 호(arc)로 분산해 중첩 방지)
            ps.route.length = 0;
            ps.workingCommute = false;
            patrolFaceX = playerPos.x;
            patrolFaceZ = playerPos.z;
            const bpPlayer = brookProfile(playerPos.x);
            const playerNearBrook =
              Math.abs(playerPos.x) <= BROOK_SPAN_HALF_X
              && Math.abs(playerPos.z - bpPlayer.centerZ) <= bpPlayer.halfWidth + 3.4;
            const playerNearLandmark =
              Math.hypot(playerPos.x - PLAZA_LAYOUT.campfire.x, playerPos.z - PLAZA_LAYOUT.campfire.z) <= 3.6
              || Math.hypot(playerPos.x - PARADE_BELL_POS.x, playerPos.z - PARADE_BELL_POS.z) <= 2.9
              || Math.hypot(playerPos.x - MAILBOX_POS.x, playerPos.z - MAILBOX_POS.z) <= 2.8;
            const attentionStopDist = (playerNearBrook || playerNearLandmark) ? 4.5 : 3.4;

            // 이미 적정 이격 거리에서 다른 확인 필요 사령관과 겹치지 않게 정착해 있으면 매 프레임 7방향 isWalkable 재탐색을 생략
            let alreadySettledClear =
              distToPlayer >= attentionStopDist - 0.55
              && distToPlayer <= attentionStopDist + 0.45;
            if (alreadySettledClear) {
              for (let oi = 0; oi < motionList.length; oi += 1) {
                const om = motionList[oi]!;
                if (om === m || !om.spec.needsAttention || om.spec.role !== "commodore") continue;
                const omDist = Math.hypot(om.x - playerPos.x, om.z - playerPos.z);
                if (omDist < distToPlayer && Math.hypot(om.x - m.x, om.z - m.z) < 1.85) {
                  alreadySettledClear = false;
                  break;
                }
              }
            }

            if (alreadySettledClear) {
              m.tx = m.x;
              m.tz = m.z;
              moveSpeed = 0;
              if (m.hopBoost <= 0.02 && Math.sin(elapsed * 2.4 + idx) > 0.96) {
                m.hopBoost = 0.55;
              }
            } else {
              // 같은 각도 섹터에 이미 더 가까운 확인 필요 사령관이 있으면 좌/우 ±0.56 rad(호 ~1.9m)로 비켜 서도록 분산
              const baseAngle = Math.atan2(m.z - playerPos.z, m.x - playerPos.x);
              let slotAngle = baseAngle;
              for (let ai = 0; ai < ATTENTION_SLOT_ANGLE_OFFSETS.length; ai += 1) {
                const candAngle = baseAngle + ATTENTION_SLOT_ANGLE_OFFSETS[ai]!;
                const cx = playerPos.x + Math.cos(candAngle) * attentionStopDist;
                const cz = playerPos.z + Math.sin(candAngle) * attentionStopDist;
                if (!isWalkable(cx, cz)) continue;
                let crowded = false;
                for (let oi = 0; oi < motionList.length; oi += 1) {
                  const om = motionList[oi]!;
                  if (om === m || !om.spec.needsAttention || om.spec.role !== "commodore") continue;
                  const omDist = Math.hypot(om.x - playerPos.x, om.z - playerPos.z);
                  if (omDist < distToPlayer && Math.hypot(om.x - cx, om.z - cz) < 1.95) {
                    crowded = true;
                    break;
                  }
                }
                if (!crowded) {
                  slotAngle = candAngle;
                  break;
                }
              }
              const desiredX = playerPos.x + Math.cos(slotAngle) * attentionStopDist;
              const desiredZ = playerPos.z + Math.sin(slotAngle) * attentionStopDist;
              const distToSlot = Math.hypot(desiredX - m.x, desiredZ - m.z);

              if (distToPlayer < attentionStopDist - 0.55 && distToPlayer > 0.05) {
                // 제독이 낚시·모닥불 등 활동 지점으로 다가온 경우 한 발짝 부드럽게 물러남
                if (isWalkable(desiredX, desiredZ)) {
                  m.tx = desiredX;
                  m.tz = desiredZ;
                  moveSpeed = 2.4;
                } else {
                  m.tx = m.x;
                  m.tz = m.z;
                  moveSpeed = 0;
                }
              } else if (distToSlot > 0.45) {
                if (isWalkable(desiredX, desiredZ)) {
                  m.tx = desiredX;
                  m.tz = desiredZ;
                  moveSpeed = 3.0;
                } else {
                  // 제독 몸 위로 파고들지 않고 제자리에서 손을 흔들며 대기
                  m.tx = m.x;
                  m.tz = m.z;
                  moveSpeed = 0;
                }
              } else {
                m.tx = m.x;
                m.tz = m.z;
                moveSpeed = 0;
                if (m.hopBoost <= 0.02 && Math.sin(elapsed * 2.4 + idx) > 0.96) {
                  m.hopBoost = 0.55;
                }
              }
            }
          } else if (!isWorking && distToPlayer < 2.15) {
            // [E] 상호작용 응대 정지는 제독에게 가장 가까운 1명만 수행해 다수가 제독 둘레에 고착되는 현상을 차단한다.
            let hasCloserCommodore = false;
            const hasCompanions = companionActorIds.length > 0;
            for (let oi = 0; oi < motionList.length; oi += 1) {
              const om = motionList[oi]!;
              if (om === m || om.spec.role !== "commodore" || (hasCompanions && companionActorIds.includes(om.spec.id))) continue;
              const od = Math.hypot(om.x - playerPos.x, om.z - playerPos.z);
              if (od < distToPlayer - 0.05) {
                hasCloserCommodore = true;
                break;
              }
            }
            if (!hasCloserCommodore) {
              // 제독이 [E] 상호작용 거리(2.15m 이내)로 바짝 다가온 최근접 1명만 잠시 멈춰 응대한다
              m.tx = m.x;
              m.tz = m.z;
              ps.route.length = 0;
              ps.workingCommute = false;
              ps.waitTimer = Math.min(ps.waitTimer, 1.4);
            }
          } else if (isWorking && patrolPlan.workTarget) {
            // 작업 시작 시 외출 중이었더라도 다리·정문을 거쳐 자기 마을 담당 Theater 앞으로 즉시 복귀 출근
            const wt = patrolPlan.workTarget;
            if (!ps.workingCommute || ps.lastWorkDistrictId !== (wt.districtId ?? null)) {
              const snappedWt = navGrid ? navGrid.snapToOpen(wt.x, wt.z, true) : { x: wt.x, z: wt.z };
              const workDest: PatrolWaypoint = {
                x: snappedWt.x,
                z: snappedWt.z,
                faceX: wt.faceX,
                faceZ: wt.faceZ,
                districtId: wt.districtId,
              };
              const workRoute = buildWorldRoute(m.x, m.z, workDest, patrolPlan, patrolPlan);
              const first = workRoute.shift();
              if (first) {
                m.tx = first.x;
                m.tz = first.z;
                ps.faceX = first.faceX;
                ps.faceZ = first.faceZ;
              }
              ps.route = workRoute;
              ps.workingCommute = true;
              ps.awayFromHome = false;
              ps.pendingLeisureTag = null;
              ps.lastWorkDistrictId = wt.districtId ?? null;
              ps.stuckTimer = 0;
            } else if (Math.hypot(m.tx - m.x, m.tz - m.z) < 0.4 && ps.route.length > 0) {
              const nextHop = ps.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              ps.faceX = nextHop.faceX;
              ps.faceZ = nextHop.faceZ;
            } else if (ps.route.length === 0 && Math.hypot(m.tx - m.x, m.tz - m.z) < 0.48) {
              // 현장 도착 완료: 담당 구역 건물을 마주 보고 작업 단계별 간결한 말풍선 & 공방 파티클 연출
              patrolFaceX = wt.faceX;
              patrolFaceZ = wt.faceZ;
              const rawActivity = m.spec.activity ?? patrolPlan.villageWorkStep ?? "work";
              let tr = huddleActivityTracker.get(m.spec.id);
              if (!tr) {
                tr = { activity: rawActivity, calloutCooldown: 2.0 + (idx % 4) * 1.8 };
                huddleActivityTracker.set(m.spec.id, tr);
              }
              tr.calloutCooldown = Math.max(0, tr.calloutCooldown - dt);
              const stepChanged = tr.activity !== rawActivity;
              if (stepChanged) {
                tr.activity = rawActivity;
                tr.calloutCooldown = Math.min(tr.calloutCooldown, 0.7);
                m.hopBoost = Math.max(m.hopBoost, 0.42);
              }
              if (tr.calloutCooldown <= 0 && m.speechTimer <= 0) {
                m.speech = resolveFieldActivityCallout(m.spec.activity ?? patrolPlan.villageWorkStep);
                m.speechTimer = 3.6;
                tr.calloutCooldown = 13.0 + Math.random() * 5.0;
              }
              if (ps.workFxCooldown <= 0 || stepChanged) {
                const fxKind: WorkshopFxKind =
                  rawActivity === "edit" || rawActivity === "run"
                    ? "spark"
                    : rawActivity === "think" || rawActivity === "read" || rawActivity === "review"
                      ? "pulse"
                      : "smoke";
                emitWorkshopFx(m.x, 1.32, m.z, fxKind);
                ps.workFxCooldown = 5.4 + Math.random() * 2.2;
              }
            }
            // 멀리 나가 있다가 일이 생기면 뛰어서 돌아온다.
            moveSpeed = Math.min(COMMUTE_MAX_SPEED, Math.max(3.75, Math.hypot(wt.x - m.x, wt.z - m.z) / 18));
          } else if (!m.carrying) {
            // 대기 중인 사령관: 자기 마을 구역 순회 + 중앙 길드 광장·퀘스트 게시판·별빛 연못·모닥불·시냇물 낚시터·이웃 마을까지 자유 산책!
            if (ps.workingCommute) {
              ps.workingCommute = false;
              ps.route.length = 0;
              ps.waitTimer = 1.5 + Math.random() * 1.8;
            }
            const distToTarget = Math.hypot(m.tx - m.x, m.tz - m.z);
            if (distToTarget < 0.35 && ps.route.length > 0) {
              // 다단계 경로(정문→목교→광장/이웃마을) 중간 경유지는 멈추지 않고 자연스럽게 이어서 걷는다
              const nextHop = ps.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              ps.faceX = nextHop.faceX;
              ps.faceZ = nextHop.faceZ;
              ps.stuckTimer = 0;
            } else if (distToTarget < 0.28) {
              if (ps.returningFromRoundtable) {
                ps.returningFromRoundtable = false;
                ps.awayFromHome = false;
                ps.waitTimer = Math.max(ps.waitTimer, 5.5 + Math.random() * 2.5);
              }
              if (ps.pendingLeisureTag) {
                const arrivedTag = ps.pendingLeisureTag;
                ps.pendingLeisureTag = null;
                if (ps.leisureSpeechCooldown <= 0 && m.speechTimer <= 0 && Math.random() < 0.34) {
                  const line = resolveLeisureArrivalLine(arrivedTag);
                  if (line) {
                    m.speech = line;
                    m.speechTimer = 3.4;
                    ps.leisureSpeechCooldown = 28.0 + Math.random() * 14.0;
                  }
                }
              }
              ps.waitTimer -= dt;
              // Between trips the same actor can take one finite leisure beat. Scene events,
              // the first excursion, nighttime routines and the actual route remain World-owned.
              if (ps.waitTimer <= 0 && !ps.playedRestBeat && !ps.startWithExcursion && !isNight && !isFocused && !m.spec.needsAttention && m.speechTimer <= 0) {
                const anim = getOrCreateAnimState(m.spec.id);
                if (anim.emoteTimer <= 0 && anim.banterTimer <= 0) {
                  const beat = chooseActorAutonomousBeat(m.spec, null, anim.emoteKind, Math.random);
                  ps.leisureSprint = beat.kind === "move" && beat.sprint;
                  if (beat.kind === "emote") {
                    triggerActorEmote(m.spec.id, beat.preset.kind, beat.preset.durationSec);
                    m.hopBoost = Math.max(m.hopBoost, beat.preset.hopBoost);
                    ps.waitTimer = beat.preset.durationSec;
                  } else if (beat.kind === "look") {
                    const yaw = Math.random() * 2 * Math.PI;
                    ps.faceX = m.x + Math.sin(yaw);
                    ps.faceZ = m.z + Math.cos(yaw);
                    ps.waitTimer = 1.65;
                  }
                }
                ps.playedRestBeat = true;
              }
              if (ps.waitTimer <= 0) {
                ps.playedRestBeat = false;
                const wantExcursion = ps.startWithExcursion
                  || (ps.awayFromHome ? Math.random() < 0.52 : Math.random() < (isNight ? 0.68 : 0.62));
                ps.startWithExcursion = false;

                let dest: PatrolWaypoint | null = null;
                let destVillage: VillagePatrolPlan | null = null;
                let nextAway = false;

                if (wantExcursion) {
                  // 광장 외출 인원 상한 + 개별 스팟 점유 검사(18사령관 동시 수렴 차단)
                  let plazaGuests = 0;
                  for (let vi = 0; vi < motionList.length; vi += 1) {
                    const om = motionList[vi]!;
                    if (om === m || om.spec.role !== "commodore" || companionActorIds.includes(om.spec.id)) continue;
                    const ops = patrolStates.get(om.spec.id);
                    const lastHop = ops && ops.route.length > 0 ? ops.route[ops.route.length - 1]! : null;
                    const destX = lastHop ? lastHop.x : om.tx;
                    const destZ = lastHop ? lastHop.z : om.tz;
                    if (isCentralPlazaCoord(om.x, om.z) || isCentralPlazaCoord(destX, destZ)) {
                      plazaGuests += 1;
                    }
                  }
                  const plazaAllowed = plazaGuests < (isNight ? PLAZA_EXCURSION_MAX_GUESTS_NIGHT : PLAZA_EXCURSION_MAX_GUESTS_DAY);

                  const isExcursionSpotFree = (sx: number, sz: number): boolean => {
                    if (Math.hypot(sx - playerPos.x, sz - playerPos.z) < 2.4) return false;
                    for (let vi = 0; vi < motionList.length; vi += 1) {
                      const om = motionList[vi]!;
                      if (om === m || om.spec.role !== "commodore") continue;
                      if (Math.hypot(om.x - sx, om.z - sz) < EXCURSION_SPOT_OCCUPANCY_R) return false;
                      const ops = patrolStates.get(om.spec.id);
                      const lastHop = ops && ops.route.length > 0 ? ops.route[ops.route.length - 1]! : null;
                      const destX = lastHop ? lastHop.x : om.tx;
                      const destZ = lastHop ? lastHop.z : om.tz;
                      if (Math.hypot(destX - sx, destZ - sz) < EXCURSION_SPOT_OCCUPANCY_R) return false;
                    }
                    return true;
                  };

                  const pickFreeExcursionSpot = (
                    spots: readonly PatrolWaypoint[],
                    allowPlaza: boolean,
                    minMoveDist: number,
                  ): PatrolWaypoint | null => {
                    if (spots.length === 0) return null;
                    const start = Math.floor(Math.random() * spots.length);
                    for (let attempt = 0; attempt < spots.length; attempt += 1) {
                      const spot = spots[(start + attempt) % spots.length]!;
                      const snapped = navGrid ? navGrid.snapToOpen(spot.x, spot.z, true) : spot;
                      if (!allowPlaza && isCentralPlazaCoord(snapped.x, snapped.z)) continue;
                      if (minMoveDist > 0 && Math.hypot(snapped.x - m.x, snapped.z - m.z) <= minMoveDist) continue;
                      if (Math.hypot(snapped.x - patrolPlan.centerX, snapped.z - patrolPlan.centerZ) > EXCURSION_REACH) continue;
                      if (!isWalkable(snapped.x, snapped.z)) continue;
                      if (!isExcursionSpotFree(snapped.x, snapped.z)) continue;
                      return { ...spot, x: snapped.x, z: snapped.z };
                    }
                    return null;
                  };

                  // 1) 밤이면 모닥불 정원 내에서 방문 우선, 평상시엔 광장 정원·스팟 점유를 지켜 광장·강변·이웃 마을로 분산
                  const roll = Math.random();
                  if (isNight && roll < 0.48 && plazaAllowed) {
                    const picked = pickFreeExcursionSpot(CAMPFIRE_NIGHT_SPOTS, true, 0);
                    if (picked) {
                      dest = picked;
                      nextAway = true;
                    }
                  } else if (roll < 0.72) {
                    const picked = pickFreeExcursionSpot(MEADOW_EXCURSION_SPOTS, plazaAllowed, 2.2);
                    if (picked) {
                      dest = picked;
                      nextAway = true;
                    }
                  }
                  if (!dest) {
                    // 이웃 사령관 마을로 마실 가기 — 사령관이 많아도 한 마을에 방문객이 몰리지 않도록 마을당 방문객 최대 1명으로 제한!
                    const others = [...villagePatrolPlans.values()].filter((vp) => {
                      if (vp.commodoreId === patrolPlan.commodoreId) return false;
                      if (Math.hypot(vp.centerX - m.x, vp.centerZ - m.z) > EXCURSION_REACH) return false;
                      let guestCount = 0;
                      for (let vi = 0; vi < motionList.length; vi += 1) {
                        const om = motionList[vi]!;
                        if (om === m || om.spec.role !== "commodore" || om.spec.commodoreId === vp.commodoreId) continue;
                        const ops = patrolStates.get(om.spec.id);
                        const lastHop = ops && ops.route.length > 0 ? ops.route[ops.route.length - 1]! : null;
                        const destX = lastHop ? lastHop.x : om.tx;
                        const destZ = lastHop ? lastHop.z : om.tz;
                        const insideOrHeading =
                          Math.hypot(om.x - vp.centerX, om.z - vp.centerZ) < vp.radius + 3.0
                          || Math.hypot(destX - vp.centerX, destZ - vp.centerZ) < vp.radius + 3.0;
                        if (insideOrHeading) guestCount += 1;
                      }
                      return guestCount < 1;
                    });
                    if (others.length > 0) {
                      const neighbor = others[Math.floor(Math.random() * others.length)]!;
                      const visitSpot = Math.random() < 0.5 ? neighbor.plazaPoint : neighbor.gateExit;
                      if (isWalkable(visitSpot.x, visitSpot.z)) {
                        dest = visitSpot;
                        destVillage = neighbor;
                        nextAway = true;
                      }
                    }
                  }
                }

                // 외출이 아니면 자기 마을 구역·광장 순회 (또는 외출 후 귀가)
                if (!dest) {
                  const count = patrolPlan.districtPoints.length;
                  if (count > 0) {
                    for (let attempt = 0; attempt < count; attempt += 1) {
                      const candidate = patrolPlan.districtPoints[(ps.nextDistrictIdx + attempt) % count]!;
                      if (
                        Math.hypot(candidate.x - m.x, candidate.z - m.z) > 1.4 &&
                        isWalkable(candidate.x, candidate.z)
                      ) {
                        dest = candidate;
                        destVillage = patrolPlan;
                        ps.nextDistrictIdx = (ps.nextDistrictIdx + attempt + 1) % count;
                        break;
                      }
                    }
                  }
                  if (!dest && isWalkable(patrolPlan.plazaPoint.x, patrolPlan.plazaPoint.z)) {
                    dest = patrolPlan.plazaPoint;
                    destVillage = patrolPlan;
                  }
                }

                if (dest) {
                  const fullRoute = buildWorldRoute(m.x, m.z, dest, patrolPlan, destVillage);
                  const firstHop = fullRoute.shift();
                  if (firstHop) {
                    m.tx = firstHop.x;
                    m.tz = firstHop.z;
                    ps.faceX = firstHop.faceX;
                    ps.faceZ = firstHop.faceZ;
                    ps.route = fullRoute;
                    ps.awayFromHome = nextAway;
                    ps.pendingLeisureTag = dest.leisureTag ?? null;
                  }
                }
                ps.waitTimer = 2.4 + Math.random() * 2.8;
                ps.stuckTimer = 0;
              }
            }
            moveSpeed = ps.returningFromRoundtable
              ? 4.2
              : ps.leisureSprint && !isNight
                ? 3.65
                : ps.awayFromHome
                  ? 2.45
                  : 2.15;

            // 마실 중인 두 사령관이 1.48~3.4m 범위에서 마주치면(쿨다운 18초) 2.5초간 마주 보고 서서 실제 Fleet 상태 수다!
            // 제독 바로 곁(< 2.5m)이나 이미 3명 이상 밀집한 지점에서는 정지 고착을 막기 위해 수다 정지를 건너뛴다.
            if (m.moving && ps.greetCooldown <= 0 && Math.hypot(m.x - playerPos.x, m.z - playerPos.z) >= 2.5) {
              for (let oi = 0; oi < motionList.length; oi += 1) {
                const other = motionList[oi]!;
                if (other === m || other.spec.role !== "commodore" || other.spec.id === focusedActorId) continue;
                const otherPlan = other.spec.commodoreId ? villagePatrolPlans.get(other.spec.commodoreId) : undefined;
                if (!otherPlan) continue;
                const ops = getOrCreatePatrolState(other);
                if (ops.greetCooldown > 0 || ops.chatPauseTimer > 0 || ops.rallying || ops.workingCommute) continue;
                const pairDist = Math.hypot(other.x - m.x, other.z - m.z);
                if (pairDist >= 1.48 && pairDist < 3.4 && Math.hypot(other.x - playerPos.x, other.z - playerPos.z) >= 2.5) {
                  const midX = (m.x + other.x) * 0.5;
                  const midZ = (m.z + other.z) * 0.5;
                  let nearbyOthers = 0;
                  for (let ni = 0; ni < motionList.length; ni += 1) {
                    const nm = motionList[ni]!;
                    if (nm === m || nm === other || nm.flightAlt > 1.2) continue;
                    if (Math.hypot(nm.x - midX, nm.z - midZ) < 3.0) {
                      nearbyOthers += 1;
                      if (nearbyOthers > 1) break;
                    }
                  }
                  if (nearbyOthers > 1) continue;
                  const [lineA, lineB] = buildRoadsideChatPair(patrolPlan, otherPlan, m.spec.name, other.spec.name);
                  const animA = getOrCreateAnimState(m.spec.id);
                  const animB = getOrCreateAnimState(other.spec.id);
                  animA.banterTimer = 2.6;
                  animA.banterPartnerX = other.x;
                  animA.banterPartnerZ = other.z;
                  animB.banterTimer = 2.6;
                  animB.banterPartnerX = m.x;
                  animB.banterPartnerZ = m.z;
                  ps.greetCooldown = 18;
                  ops.greetCooldown = 18;
                  ps.chatPauseTimer = 2.5;
                  ops.chatPauseTimer = 2.5;
                  ps.chatFaceX = other.x;
                  ps.chatFaceZ = other.z;
                  ops.chatFaceX = m.x;
                  ops.chatFaceZ = m.z;
                  m.hopBoost = Math.max(m.hopBoost, 0.72);
                  other.hopBoost = Math.max(other.hopBoost, 0.72);
                  if (m.speechTimer < 900) {
                    m.speech = lineA;
                    m.speechTimer = 3.4;
                  }
                  if (other.speechTimer < 900) {
                    other.speech = lineB;
                    other.speechTimer = 3.6;
                  }
                  moveSpeed = 0;
                  patrolFaceX = other.x;
                  patrolFaceZ = other.z;
                  break;
                }
              }
            }
          }

          if (patrolFaceX === null) {
            patrolFaceX = ps.faceX;
            patrolFaceZ = ps.faceZ;
          }
        } else {
          // 지휘관(Commander) · 구성원(Member) NavGrid 기반 자율 이동 및 교착 복구
          const crew = getOrCreateCrewNavState(m);
          if (crew.recoverCooldown > 0) crew.recoverCooldown = Math.max(0, crew.recoverCooldown - dt);
          if (isFocused) {
            // 상호작용 중인 대상은 제자리에 멈춰 서서 제독을 바라본다 — 상호작용 종료 후 야간 모닥불·허들·귀가 경로를 재개하도록 mode를 초기화한다
            m.tx = m.x;
            m.tz = m.z;
            crew.mode = "idle";
            crew.route.length = 0;
            crew.goalX = m.x;
            crew.goalZ = m.z;
            crew.stuckTimer = 0;
          } else if (!m.carrying && huddleSlotScratch.has(m.spec.id)) {
            // 라이브 Objective 팀 회의 허들: 같은 목표의 지휘관·구성원이 마을 광장(r=1.85m)을 둘러싸고 마주 보며 협업 + 현장 중계!
            const hSlot = huddleSlotScratch.get(m.spec.id)!;
            patrolFaceX = hSlot.hubX;
            patrolFaceZ = hSlot.hubZ;
            moveSpeed = 3.2;
            const slotMoved = Math.hypot(hSlot.x - crew.goalX, hSlot.z - crew.goalZ) > 0.4;
            if ((crew.mode !== "huddle" || slotMoved) && crew.recoverCooldown <= 0) {
              planCrewRoute(m, crew, hSlot.x, hSlot.z, "huddle", isWalkable);
            } else if (crew.route.length > 0 && Math.hypot(m.tx - m.x, m.tz - m.z) < 0.35) {
              const nextHop = crew.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              crew.stuckTimer = 0;
            }

            if (m.spec.state === "running" || m.spec.activity !== null) {
              const actKey = m.spec.activity ?? "work";
              let tr = huddleActivityTracker.get(m.spec.id);
              if (!tr) {
                tr = { activity: actKey, calloutCooldown: 2.5 + (idx % 4) * 2.2 };
                huddleActivityTracker.set(m.spec.id, tr);
              }
              tr.calloutCooldown = Math.max(0, tr.calloutCooldown - dt);
              const changed = tr.activity !== actKey;
              if (changed) {
                tr.activity = actKey;
                tr.calloutCooldown = Math.min(tr.calloutCooldown, 0.8);
              }
              if (tr.calloutCooldown <= 0 && m.speechTimer <= 0) {
                m.speech = resolveFieldActivityCallout(m.spec.activity);
                m.speechTimer = 3.8;
                tr.calloutCooldown = 12.0 + Math.random() * 6.0;
              }
            }
          } else if (
            !m.carrying
            && m.spec.state === "idle"
            && isNight
            && Math.hypot(m.spec.homeX - PLAZA_LAYOUT.campfire.x, m.spec.homeZ - PLAZA_LAYOUT.campfire.z) < 68
          ) {
            // 밤이 되면 광장 및 1링 인근 유휴(idle) 에이전트들이 모닥불(PLAZA_LAYOUT.campfire) 둘레 다중 링에 A* 경로로 이동해 둘러앉음
            const cfX = PLAZA_LAYOUT.campfire.x;
            const cfZ = PLAZA_LAYOUT.campfire.z;
            const seatAngle = idx * 1.15 + 0.4;
            const seatRadius = 2.65 + (idx % 3) * 0.85;
            const seatX = cfX + Math.cos(seatAngle) * seatRadius;
            const seatZ = cfZ + Math.sin(seatAngle) * seatRadius;
            patrolFaceX = cfX;
            patrolFaceZ = cfZ;
            moveSpeed = 2.55;
            const farFromCampfire = Math.hypot(m.x - cfX, m.z - cfZ) > 4.4;
            if (crew.mode !== "campfire" && crew.recoverCooldown <= 0 && farFromCampfire) {
              planCrewRoute(m, crew, seatX, seatZ, "campfire", isWalkable);
            } else if (crew.route.length > 0 && Math.hypot(m.tx - m.x, m.tz - m.z) < 0.35) {
              const nextHop = crew.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              crew.stuckTimer = 0;
            }
          } else if (!m.carrying && m.spec.state === "idle" && !isNight && Math.hypot(m.x - m.spec.homeX, m.z - m.spec.homeZ) > 3.2) {
            // 낮이 되거나 본부에서 멀어진 유휴 지휘관·구성원은 A* 경로로 자기 공방 앞 홈 위치로 복귀
            moveSpeed = 2.45;
            if (crew.recoverCooldown <= 0 && (crew.mode !== "returnHome" || Math.hypot(m.spec.homeX - crew.goalX, m.spec.homeZ - crew.goalZ) > 1.2)) {
              planCrewRoute(m, crew, m.spec.homeX, m.spec.homeZ, "returnHome", isWalkable);
            } else if (crew.route.length > 0 && Math.hypot(m.tx - m.x, m.tz - m.z) < 0.35) {
              const nextHop = crew.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              crew.stuckTimer = 0;
            }
          } else if (!m.carrying) {
            // 공방 앞 열린 마당 산책: 여유도 >= 2 · 직선 시야 · 동료 안전거리(>=1.75m) 확보된 지점만 선택해 테이블/동료 끼임 원천 차단
            moveSpeed = 1.85;
            if (crew.mode !== "idle") {
              crew.mode = "idle";
              crew.route.length = 0;
              crew.waitTimer = 1.6 + Math.random() * 2.0;
            }
            const distToTarget = Math.hypot(m.tx - m.x, m.tz - m.z);
            if (distToTarget < 0.32 && crew.route.length > 0) {
              const nextHop = crew.route.shift()!;
              m.tx = nextHop.x;
              m.tz = nextHop.z;
              crew.stuckTimer = 0;
            } else if (distToTarget < 0.22) {
              crew.waitTimer -= dt;
              if (crew.waitTimer <= 0 && crew.recoverCooldown <= 0) {
                const wander = m.spec.role === "member" ? 0.95 : 1.35;
                let picked = false;
                for (let attempt = 0; attempt < 8; attempt += 1) {
                  const ang = Math.random() * Math.PI * 2;
                  const rad = 0.45 + Math.random() * wander;
                  const cx = m.spec.homeX + Math.cos(ang) * rad;
                  const cz = m.spec.homeZ + Math.sin(ang) * rad;
                  if (Math.hypot(cx - m.x, cz - m.z) < 0.55) continue;
                  if (!isWalkable(cx, cz)) continue;
                  if (navGrid && (!navGrid.isOpen(cx, cz, 2) || !navGrid.hasLineOfSight(m.x, m.z, cx, cz, true))) {
                    continue;
                  }
                  let nearOther = false;
                  for (let oi = 0; oi < motionList.length; oi += 1) {
                    const other = motionList[oi]!;
                    if (other === m || other.flightAlt > 1.2) continue;
                    if (Math.hypot(other.x - cx, other.z - cz) < 1.75) {
                      nearOther = true;
                      break;
                    }
                  }
                  if (nearOther) continue;
                  m.tx = cx;
                  m.tz = cz;
                  crew.goalX = cx;
                  crew.goalZ = cz;
                  crew.route.length = 0;
                  crew.progressCheckX = m.x;
                  crew.progressCheckZ = m.z;
                  crew.progressCheckTimer = 0;
                  crew.goalDistCheckPrev = Math.hypot(cx - m.x, cz - m.z);
                  crew.stuckTimer = 0;
                  crew.replanCount = 0;
                  picked = true;
                  break;
                }
                crew.waitTimer = picked ? (2.6 + Math.random() * 2.8) : (1.8 + Math.random() * 1.6);
              }
            }
          }
        }
        }

        const dx = m.tx - m.x;
        const dz = m.tz - m.z;
        const dist = Math.hypot(dx, dz);
        let actualSpeed = 0;
        if (moveSpeed > 0.01 && dist > 0.08) {
          const step = Math.min(dist, moveSpeed * dt);
          const actorPs = (patrolPlan || activeStandupEntry || activeDismissal) ? getOrCreatePatrolState(m) : null;
          const crewNav = !actorPs ? crewNavStates.get(m.spec.id) ?? null : null;
          const isFinalLeg = actorPs
            ? actorPs.route.length === 0
            : (!crewNav || crewNav.route.length === 0);
          // 최종 목적지 2.2m 이내에서는 우측 편향을 선형 감쇠해 목표 주변 쌍성 공전을 원천 차단한다.
          const goalBiasAtten = isFinalLeg
            ? Math.max(0, Math.min(1, (dist - 0.65) / 1.55))
            : 1.0;

          // 예측 우측 통행 교차 회피: 전방 2.5m 시야 콘에 다른 사령관이 있으면 미리 오른쪽 접선으로 부드럽게 비켜 스쳐 지나감
          let steerTx = m.tx;
          let steerTz = m.tz;
          if (goalBiasAtten > 0.02 && dist > 0.65 && m.flightAlt < 0.8) {
            const dirX = (m.tx - m.x) / dist;
            const dirZ = (m.tz - m.z) / dist;
            let passBias = 0;
            for (let oi = 0; oi < motionList.length; oi += 1) {
              const other = motionList[oi]!;
              if (other === m || other.flightAlt > 1.2) continue;
              const odx = other.x - m.x;
              const odz = other.z - m.z;
              const od = Math.hypot(odx, odz);
              if (od < 0.01 || od > 2.5) continue;
              // 최종 목적지 너머(또는 옆 슬롯에 이미 앉아 있는) 이웃에 의해 우회하지 않는다.
              if (isFinalLeg && od > dist + 0.15) continue;
              const fwd = (odx * dirX + odz * dirZ) / od;
              if (fwd <= 0.25) continue;
              // 진행 방향 기준 좌우 오프셋 (오른쪽 벡터 = (-dirZ, dirX))
              const lat = Math.abs(odx * (-dirZ) + odz * dirX);
              if (lat < 1.25) {
                const urgency = (1 - od / 2.5) * fwd;
                if (urgency > passBias) passBias = urgency;
              }
            }
            if (passBias > 0.05) {
              const rightShift = Math.min(1.15, passBias * 1.55) * goalBiasAtten;
              steerTx = m.x + dirX * Math.min(dist, 2.2) + (-dirZ) * rightShift;
              steerTz = m.z + dirZ * Math.min(dist, 2.2) + dirX * rightShift;
            }
          }
          const steered = stepWithObstacleSteering(m.spec.id, m.x, m.z, steerTx, steerTz, step, 0.46, dt, resolveMovement);
          const moved = steered.moved;
          m.x = steered.x;
          m.z = steered.z;
          // 최단 호(shortest-arc) 회전 보간으로 회피·분리 시 순간 급꺾임(스냅)을 부드럽게 완화
          let dSteerYaw = steered.yaw - m.yaw;
          while (dSteerYaw > Math.PI) dSteerYaw -= Math.PI * 2;
          while (dSteerYaw < -Math.PI) dSteerYaw += Math.PI * 2;
          m.yaw += dSteerYaw * Math.min(1, dt * 11.5);
          // 프레임레이트(60Hz~360Hz+)와 무관하게 상대 진행 비율과 실속도 기준으로 장애물 미세 미끄러짐을 걸러낸다.
          const actualStepSpeed = dt > 0.0001 ? moved / dt : 0;
          const meaningfulMove = moved > Math.max(0.0001, step * 0.25) && actualStepSpeed > 0.35;
          m.moving = meaningfulMove;
          actualSpeed = meaningfulMove ? actualStepSpeed : 0;

          // 실질 진행도(Net Progress + 목표 거리 감소량) 기반 교착/공전 감지
          if (actorPs) {
            const ps = actorPs;
            ps.progressCheckTimer += dt;
            let forceRecover = false;
            const lastRouteHop = ps.route.length > 0 ? ps.route[ps.route.length - 1]! : null;
            const finalGoalX = lastRouteHop ? lastRouteHop.x : m.tx;
            const finalGoalZ = lastRouteHop ? lastRouteHop.z : m.tz;
            const finalGoalFaceX = lastRouteHop ? (lastRouteHop.faceX ?? lastRouteHop.x) : (ps.faceX ?? m.tx);
            const finalGoalFaceZ = lastRouteHop ? (lastRouteHop.faceZ ?? lastRouteHop.z) : (ps.faceZ ?? m.tz);
            const distToFinal = Math.hypot(finalGoalX - m.x, finalGoalZ - m.z);

            if (ps.progressCheckTimer >= 0.95) {
              const netMoved = Math.hypot(m.x - ps.progressCheckX, m.z - ps.progressCheckZ);
              const goalProgress = Number.isFinite(ps.goalDistCheckPrev)
                ? ps.goalDistCheckPrev - distToFinal
                : 1.0;
              ps.progressCheckX = m.x;
              ps.progressCheckZ = m.z;
              ps.goalDistCheckPrev = distToFinal;
              ps.progressCheckTimer = 0;

              // 소집 최종 구간에서 목표 2.4m 이내에 있는데 0.95초간 가까워지지 못하면(공전) 현재 열린 자리에 즉시 안착
              if (
                ps.rallying
                && !ps.rallyArrived
                && !activeStandupEntry
                && ps.route.length === 0
                && distToFinal < 2.4
                && goalProgress < 0.28
                && (!navGrid || navGrid.isOpen(m.x, m.z, 1))
              ) {
                ps.rallyArrived = true;
                m.tx = m.x;
                m.tz = m.z;
                m.moving = false;
                actualSpeed = 0;
                ps.stuckTimer = 0;
                ps.replanCount = 0;
                m.hopBoost = Math.max(m.hopBoost, activeStandupEntry ? 0.45 : 1.55);
                if (!activeStandupEntry) {
                  triggerActorEmote(m.spec.id, ps.rallyEmote, 2.4);
                  if (m.speechTimer < 900) {
                    m.speech = ps.rallySpeech
                      ? `[cheer] ${ps.rallySpeech}`
                      : "[cheer] 집결 완료! 명령을 기다립니다!";
                    m.speechTimer = ps.rallySpeech ? 5.2 : 3.5;
                  }
                  spawnBurst(m.x, 1.5, m.z, 0xfbbf24, 10);
                }
              } else if (netMoved < 0.35 || (goalProgress < 0.24 && distToFinal > 1.35)) {
                forceRecover = true;
              } else {
                ps.replanCount = 0;
              }
            }
            if (moved < step * 0.2 && !(ps.rallying && ps.rallyArrived)) {
              ps.stuckTimer += dt;
              if (ps.stuckTimer > 0.80) forceRecover = true;
            } else {
              ps.stuckTimer = 0;
            }
            if (forceRecover) {
              if (navGrid && ps.replanCount < 2 && distToFinal > 1.35) {
                const replanned = navGrid.findPath(m.x, m.z, finalGoalX, finalGoalZ);
                if (replanned.length > 0) {
                  const first = replanned.shift()!;
                  m.tx = first.x;
                  m.tz = first.z;
                  ps.route = replanned.map((pt, idx2) => {
                    const isLast = idx2 === replanned.length - 1;
                    const nextPt = !isLast ? replanned[idx2 + 1]! : null;
                    return {
                      x: pt.x,
                      z: pt.z,
                      faceX: isLast ? finalGoalFaceX : nextPt!.x,
                      faceZ: isLast ? finalGoalFaceZ : nextPt!.z,
                    };
                  });
                  ps.replanCount += 1;
                  ps.stuckTimer = 0;
                  ps.progressCheckX = m.x;
                  ps.progressCheckZ = m.z;
                  ps.goalDistCheckPrev = distToFinal;
                  ps.progressCheckTimer = 0;
                }
              } else if (ps.route.length > 0) {
                const skipHop = ps.route.shift()!;
                m.tx = skipHop.x;
                m.tz = skipHop.z;
                ps.faceX = skipHop.faceX;
                ps.faceZ = skipHop.faceZ;
                ps.stuckTimer = 0;
                ps.replanCount = 0;
                ps.goalDistCheckPrev = Infinity;
              } else {
                if (activeStandupEntry && activeStandupEntry.hasBaseSlot) {
                  // 점호 참여자는 막힌 위치에 주저앉지 않고 본인 배정 슬롯(또는 전진 좌표)으로 정확히 안착한다.
                  const settleX = activeStandupEntry.steppedForward ? activeStandupEntry.stepX : activeStandupEntry.baseX;
                  const settleZ = activeStandupEntry.steppedForward ? activeStandupEntry.stepZ : activeStandupEntry.baseZ;
                  m.x = settleX;
                  m.z = settleZ;
                  m.tx = settleX;
                  m.tz = settleZ;
                  m.moving = false;
                  actualSpeed = 0;
                  ps.rallyArrived = true;
                  activeStandupEntry.moveElapsedSec = 0;
                } else {
                  m.tx = m.x;
                  m.tz = m.z;
                  m.moving = false;
                  actualSpeed = 0;
                  if (ps.rallying) {
                    ps.rallyArrived = true;
                  } else {
                    ps.waitTimer = 0.55 + Math.random() * 0.7;
                  }
                }
                ps.stuckTimer = 0;
                ps.replanCount = 0;
                ps.goalDistCheckPrev = Infinity;
              }
            }
            ps.lastX = m.x;
            ps.lastZ = m.z;
          } else if (crewNav) {
            // 지휘관·구성원 교착/제자리 걷기 감지 및 자동 우회·즉시 안착
            crewNav.progressCheckTimer += dt;
            let crewRecover = false;
            const finalGoalX = crewNav.route.length > 0 ? crewNav.route[crewNav.route.length - 1]!.x : m.tx;
            const finalGoalZ = crewNav.route.length > 0 ? crewNav.route[crewNav.route.length - 1]!.z : m.tz;
            const distToFinal = Math.hypot(finalGoalX - m.x, finalGoalZ - m.z);

            if (crewNav.progressCheckTimer >= 0.65) {
              const netMoved = Math.hypot(m.x - crewNav.progressCheckX, m.z - crewNav.progressCheckZ);
              const goalProgress = Number.isFinite(crewNav.goalDistCheckPrev)
                ? crewNav.goalDistCheckPrev - distToFinal
                : 1.0;
              crewNav.progressCheckX = m.x;
              crewNav.progressCheckZ = m.z;
              crewNav.goalDistCheckPrev = distToFinal;
              crewNav.progressCheckTimer = 0;
              if (netMoved < 0.24 || (goalProgress < 0.14 && distToFinal > 1.1)) {
                crewRecover = true;
              } else {
                crewNav.replanCount = 0;
              }
            }
            if (!meaningfulMove) {
              crewNav.stuckTimer += dt;
              if (crewNav.stuckTimer > 0.55) crewRecover = true;
            } else {
              crewNav.stuckTimer = 0;
            }
            if (crewRecover) {
              if (navGrid && crewNav.replanCount < 1 && distToFinal > 1.15) {
                const replanned = navGrid.findPath(m.x, m.z, finalGoalX, finalGoalZ);
                if (replanned.length > 0) {
                  const first = replanned.shift()!;
                  m.tx = first.x;
                  m.tz = first.z;
                  crewNav.route = replanned;
                  crewNav.replanCount += 1;
                  crewNav.stuckTimer = 0;
                  crewNav.progressCheckX = m.x;
                  crewNav.progressCheckZ = m.z;
                  crewNav.goalDistCheckPrev = distToFinal;
                  crewNav.progressCheckTimer = 0;
                } else {
                  m.tx = m.x;
                  m.tz = m.z;
                  m.moving = false;
                  actualSpeed = 0;
                  crewNav.mode = "idle";
                  crewNav.route.length = 0;
                  crewNav.goalX = m.x;
                  crewNav.goalZ = m.z;
                  crewNav.waitTimer = 2.4 + Math.random() * 2.4;
                  crewNav.recoverCooldown = 4.2 + Math.random() * 2.4;
                  crewNav.stuckTimer = 0;
                  crewNav.replanCount = 0;
                  crewNav.goalDistCheckPrev = Infinity;
                }
              } else if (crewNav.route.length > 0) {
                const skipHop = crewNav.route.shift()!;
                m.tx = skipHop.x;
                m.tz = skipHop.z;
                crewNav.stuckTimer = 0;
                crewNav.replanCount = 0;
                crewNav.goalDistCheckPrev = Infinity;
              } else {
                // 더 이상 뚫을 수 없는 지점이면 제자리 걷기를 즉시 멈추고 현재 열린 자리에 안착 (쿨다운 후 재개 가능하도록 mode 초기화)
                m.tx = m.x;
                m.tz = m.z;
                m.moving = false;
                actualSpeed = 0;
                crewNav.mode = "idle";
                crewNav.route.length = 0;
                crewNav.goalX = m.x;
                crewNav.goalZ = m.z;
                crewNav.waitTimer = 2.4 + Math.random() * 2.4;
                crewNav.recoverCooldown = 4.2 + Math.random() * 2.4;
                crewNav.stuckTimer = 0;
                crewNav.replanCount = 0;
                crewNav.goalDistCheckPrev = Infinity;
              }
            }
          }
        } else {
          m.moving = false;
          actualSpeed = 0;
          // 상호작용 중이거나 가까이 오면 플레이어를, 현장/산책 중이면 대상 건물을, 평상시에는 남쪽(+Z)을 자연스럽게 바라봄
          let desiredYaw = 0.15;
          if (isFocused || distToPlayer < 4.5) {
            desiredYaw = Math.atan2(playerPos.x - m.x, playerPos.z - m.z);
          } else if (patrolFaceX !== null && patrolFaceZ !== null) {
            desiredYaw = Math.atan2(patrolFaceX - m.x, patrolFaceZ - m.z);
          }
          let df = desiredYaw - m.yaw;
          while (df > Math.PI) df -= Math.PI * 2;
          while (df < -Math.PI) df += Math.PI * 2;
          m.yaw += df * Math.min(1, dt * (isFocused ? 9.0 : 5.5));
        }

        // Sprint 7: 전용 애니메이션 모드 · 표정 · 볼터치 · 시선 · 수면/빗물털기 입자 상태 갱신
        m.moveSpeed = actualSpeed;
        const anim = getOrCreateAnimState(m.spec.id);
        advanceActorReactionTimers(anim, dt);
        if (anim.banterTimer > 0) {
          anim.banterTimer = Math.max(0, anim.banterTimer - dt);
          if (anim.banterTimer === 0) {
            anim.banterPartnerX = null;
            anim.banterPartnerZ = null;
          }
        }
        if (anim.photoPoseTimer > 0) {
          anim.photoPoseTimer = Math.max(0, anim.photoPoseTimer - dt);
          if (anim.photoPoseTimer === 0) {
            anim.photoLookX = null;
            anim.photoLookZ = null;
          }
        }

        // 비 올 때 가끔 부르르 빗물 털어내기(`shake`) + 물방울 스플래시 입자
        if (currentWeather === "rain") {
          if (anim.shakeTimer > 0) {
            anim.shakeTimer = Math.max(0, anim.shakeTimer - dt);
            anim.shakeFxAccum += dt;
            if (anim.shakeFxAccum >= 0.085) {
              anim.shakeFxAccum = 0;
              const ang = Math.random() * Math.PI * 2;
              const spd = 1.4 + Math.random() * 1.4;
              pushParticle({
                x: m.x + Math.cos(ang) * 0.35,
                y: 0.95 + Math.random() * 0.35,
                z: m.z + Math.sin(ang) * 0.35,
                vx: Math.cos(ang) * spd,
                vy: 1.5 + Math.random() * 1.1,
                vz: Math.sin(ang) * spd,
                gravity: 6.2,
                scale: 0.42 + Math.random() * 0.2,
                life: 0.42,
                maxLife: 0.42,
                colorHex: 0xbae6fd,
                glowBoost: 1.25,
              });
            }
          } else {
            anim.shakeCooldown -= dt;
            if (anim.shakeCooldown <= 0 && !isFocused && !actorWorking && anim.emoteTimer <= 0) {
              anim.shakeTimer = 1.05;
              anim.shakeFxAccum = 0;
              anim.shakeCooldown = 11 + Math.random() * 12;
            }
          }
        } else {
          anim.shakeTimer = 0;
        }

        // 야간 유휴 수면(`sleep`) 진입 + 제독 근접/작업 시작 시 깜짝 기상(`surprised`)
        const canSleep = isNight && !actorWorking && !m.moving && !isFocused && !activeStandupEntry && !activeDismissal && distToPlayer > 4.2 && anim.emoteTimer <= 0 && anim.banterTimer <= 0;
        if (canSleep) {
          anim.sleepyTimer += dt;
        } else {
          if (anim.wasSleeping && (distToPlayer <= 4.2 || isFocused || actorWorking)) {
            anim.surprisedTimer = 0.85;
            m.hopBoost = Math.max(m.hopBoost, 0.92);
          }
          anim.sleepyTimer = 0;
          anim.wasSleeping = false;
        }

        const isSleeping = canSleep && anim.sleepyTimer > 4.5;
        if (isSleeping) {
          anim.wasSleeping = true;
          anim.sleepFxAccum += dt;
          if (anim.sleepFxAccum >= 1.15) {
            anim.sleepFxAccum = 0;
            pushParticle({
              x: m.x + (Math.random() - 0.5) * 0.25,
              y: 1.45,
              z: m.z + (Math.random() - 0.5) * 0.25,
              vx: 0.14 + (Math.random() - 0.5) * 0.15,
              vy: 0.72 + Math.random() * 0.25,
              vz: -0.08 + (Math.random() - 0.5) * 0.15,
              gravity: -0.18,
              scale: 0.52 + Math.random() * 0.22,
              life: 1.35,
              maxLife: 1.35,
              colorHex: 0xc4b5fd,
              glowBoost: 1.35,
            });
          }
        }

        const standupEntry = activeStandupEntry;
        if (standupEntry && standupEntry.celebrateTimer > 0) {
          standupEntry.celebrateTimer = Math.max(0, standupEntry.celebrateTimer - dt);
        }
        let standupPolicy: StandupPresentationPolicyInput | null = null;
        if (standupEntry) {
          standupPolicyScratch.status = standupEntry.state.status;
          standupPolicyScratch.isFocused = standupEntry.state.isFocused;
          standupPolicyScratch.isCleared = standupEntry.state.isCleared;
          standupPolicyScratch.attentionCount = standupEntry.state.attentionCount;
          standupPolicyScratch.celebrating = standupEntry.celebrateTimer > 0;
          standupPolicy = standupPolicyScratch;
        }
        const standupFaceViewer =
          !isFocused
          && shouldStandupActorFaceViewer(standupPolicy, m.moving)
          && !(standupEntry && standupEntry.bellAlignDelay > 0);
        const isStandupFocused = Boolean(standupEntry?.state.isFocused);
        let standupTargetX = playerPos.x;
        let standupTargetZ = playerPos.z;
        if (standupFaceViewer && standupEntry) {
          const useLivePlayer =
            playerPos.z > -0.8
            && Math.hypot(playerPos.x - standupViewerX, playerPos.z - standupViewerZ) < 11.0;
          standupTargetX = useLivePlayer ? playerPos.x : standupViewerX;
          standupTargetZ = useLivePlayer ? playerPos.z : standupViewerZ;
          const viewerYaw = Math.atan2(standupTargetX - m.x, standupTargetZ - m.z);
          let desiredStandupYaw = viewerYaw;
          if (!isStandupFocused) {
            // 비호명 사령관은 정면을 고정 응시하지 않고 가끔 미세 시선 이동·호명 대상 곁눈질로 자연스럽게 대기한다.
            standupEntry.idleLookTimer -= dt;
            if (standupEntry.idleLookTimer <= 0) {
              standupEntry.idleLookTimer = 2.6 + Math.random() * 3.2;
              const focusedMotion = standupFocusedActorId ? motions.get(standupFocusedActorId) ?? null : null;
              if (focusedMotion && focusedMotion !== m && Math.random() < 0.45) {
                let toFocused = Math.atan2(focusedMotion.x - m.x, focusedMotion.z - m.z) - viewerYaw;
                while (toFocused > Math.PI) toFocused -= Math.PI * 2;
                while (toFocused < -Math.PI) toFocused += Math.PI * 2;
                standupEntry.idleLookOffsetYaw = Math.max(-0.32, Math.min(0.32, toFocused * 0.42));
              } else {
                standupEntry.idleLookOffsetYaw = (Math.random() - 0.5) * 0.42;
              }
            }
            desiredStandupYaw = viewerYaw + standupEntry.idleLookOffsetYaw;
          }
          let dStandupYaw = desiredStandupYaw - m.yaw;
          while (dStandupYaw > Math.PI) dStandupYaw -= Math.PI * 2;
          while (dStandupYaw < -Math.PI) dStandupYaw += Math.PI * 2;
          m.yaw += dStandupYaw * Math.min(1, dt * (isStandupFocused ? 14.0 : 4.8));
        }

        // 최종 애니메이션 모드 · 표정 · 볼터치 · 시선 타깃 결정(단일 캐릭터 연출 정책 호출, 0-GC)
        presentationInputScratch.state = m.spec.state;
        presentationInputScratch.activity = m.spec.activity;
        presentationInputScratch.workStep = effectiveWorkStep;
        presentationInputScratch.needsAttention = m.spec.needsAttention;
        presentationInputScratch.focused = isFocused;
        presentationInputScratch.moving = m.moving;
        presentationInputScratch.sprinting = actualSpeed > WORLD_ACTOR_SPRINT_SPEED;
        presentationInputScratch.celebrating = director.celebratingTimer > 0;
        presentationInputScratch.photoPose = anim.photoPoseTimer > 0;
        presentationInputScratch.emoteKind = anim.emoteKind;
        presentationInputScratch.emoteRemainingSec = anim.emoteTimer;
        presentationInputScratch.emoteElapsedSec = anim.emoteElapsed;
        presentationInputScratch.standup = standupPolicy;
        presentationInputScratch.roundtable = null;
        presentationInputScratch.surprised = anim.surprisedTimer > 0;
        presentationInputScratch.shaking = anim.shakeTimer > 0;
        presentationInputScratch.bantering = anim.banterTimer > 0;
        presentationInputScratch.speaking = m.speechTimer > 0.35 && m.speechTimer < 900;
        presentationInputScratch.sleeping = isSleeping;
        presentationInputScratch.inAttentionRange = distToPlayer < WORLD_ATTENTION_BECKON_RANGE;
        const presentation = resolveActorPresentationInto(presentationInputScratch, presentationOutScratch);

        // 점호 중 직접 시선 고정은 호명된 한 명만 사용자에게 맞추고, 나머지는 자연 대기 시선을 유지한다.
        const standupLockGaze = standupFaceViewer && isStandupFocused;
        m.gazeTargetX = standupLockGaze
          ? standupTargetX
          : presentation.attentionBeckon
            ? playerPos.x
            : anim.banterTimer > 0
              ? anim.banterPartnerX
              : null;
        m.gazeTargetZ = standupLockGaze
          ? standupTargetZ
          : presentation.attentionBeckon
            ? playerPos.z
            : anim.banterTimer > 0
              ? anim.banterPartnerZ
              : null;
        m.animPhase = presentation.animPhase;
        m.worldAnim = presentation.worldAnim;
        m.expression = presentation.expression;
        m.blush = presentation.blush;
      }

      // 캐릭터 상호 겹침 방지 분리 + 이동 중 통과 양보(Soft Yield)
      // - 18사령관 밀집 시에도 실제 체형 폭(~1.25~1.40m) 미만으로 축소되지 않도록 최소 이격 1.44m를 보장한다.
      // - 정면 교차하거나 잠시 막힌 이동 캐릭터는 우측 통행 슬라이드로 교착을 풀되, 몸 파고듦 구간(<1.28m)은 강하게 분리한다.
      localCrowdCounts.length = motionList.length;
      for (let i = 0; i < motionList.length; i += 1) {
        localCrowdCounts[i] = 0;
      }
      const sittingAtCampfire = Boolean(companionCtx?.playerSittingAtCampfire);
      const hasActiveCompanions = companionActorIds.length > 0;
      if (lockedFormationFlags.length < motionList.length) {
        lockedFormationFlags = new Uint8Array(Math.max(motionList.length, lockedFormationFlags.length * 2));
      }
      for (let i = 0; i < motionList.length; i += 1) {
        const actor = motionList[i]!;
        const actorId = actor.spec.id;
        // 점호 참여자는 집결·전진·복귀 전 구간에서 플레이어/군중 밀림에 의해 화면 밖으로 밀리지 않도록 잠금 유지한다.
        const standupLocked = standupActive && standupParticipants.has(actorId);
        lockedFormationFlags[i] =
          (roundtableActive && roundtableParticipants.has(actorId))
          || !!actor.dutyPhase
          || !!actor.mounted
          || standupLocked
          || (sittingAtCampfire && hasActiveCompanions && !actor.moving && companionActorIds.includes(actorId))
            ? 1
            : 0;
      }
      for (let i = 0; i < motionList.length; i += 1) {
        const a = motionList[i]!;
        if (a.flightAlt > 1.2 || lockedFormationFlags[i] === 1) continue;
        for (let j = i + 1; j < motionList.length; j += 1) {
          const b = motionList[j]!;
          if (b.flightAlt > 1.2 || lockedFormationFlags[j] === 1) continue;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          if (dx * dx + dz * dz < 2.6 * 2.6) {
            localCrowdCounts[i]! += 1;
            localCrowdCounts[j]! += 1;
          }
        }
      }

      for (let i = 0; i < motionList.length; i += 1) {
        const a = motionList[i]!;
        if (a.flightAlt > 1.2 || lockedFormationFlags[i] === 1) continue;

        // NPC ↔ 제독 통행 양보: 제독이 다가가면 NPC가 자연스럽게 옆으로 비켜서고, 뒤가 벽이면 측면(접선)으로 빠져나와 절대 가두지 않는다.
        const pdx = a.x - playerPos.x;
        const pdz = a.z - playerPos.z;
        const pd = Math.hypot(pdx, pdz);
        const isCompanion = hasActiveCompanions && companionActorIds.includes(a.spec.id);
        const minPlayerSep = a.spec.needsAttention && focusedActorId !== a.spec.id
          ? 2.55
          : (isCompanion || focusedActorId === a.spec.id)
            ? 1.65
            : 1.95;
        if (pd > 0.001 && pd < minPlayerSep) {
          const pnx = pdx / pd;
          const pnz = pdz / pd;
          const pushP = (minPlayerSep - pd) * Math.min(1, dt * 9.5);
          const direct = resolveMovement(a.x, a.z, a.x + pnx * pushP, a.z + pnz * pushP, 0.44);
          let bestX = direct.x;
          let bestZ = direct.z;
          let bestDist = Math.hypot(bestX - playerPos.x, bestZ - playerPos.z);
          if (bestDist < pd + pushP * 0.35) {
            // 직선 후퇴가 건물/울타리에 막히면 좌/우 접선 중 제독과 더 멀어지는 쪽으로 비켜선다.
            const sideStep = Math.max(0.14, pushP * 0.9);
            const left = resolveMovement(a.x, a.z, a.x - pnz * sideStep, a.z + pnx * sideStep, 0.44);
            const right = resolveMovement(a.x, a.z, a.x + pnz * sideStep, a.z - pnx * sideStep, 0.44);
            const dLeft = Math.hypot(left.x - playerPos.x, left.z - playerPos.z);
            const dRight = Math.hypot(right.x - playerPos.x, right.z - playerPos.z);
            if (dLeft > bestDist + 0.02) {
              bestX = left.x;
              bestZ = left.z;
              bestDist = dLeft;
            }
            if (dRight > bestDist + 0.02) {
              bestX = right.x;
              bestZ = right.z;
            }
          }
          a.x = bestX;
          a.z = bestZ;
        }

        const aStuck =
          (patrolStates.get(a.spec.id)?.stuckTimer ?? 0) > 0.22
          || (crewNavStates.get(a.spec.id)?.stuckTimer ?? 0) > 0.22
          || (navSteerStates.get(a.spec.id)?.stuckTimer ?? 0) > 0.22;

        for (let j = i + 1; j < motionList.length; j += 1) {
          const b = motionList[j]!;
          if (b.flightAlt > 1.2 || lockedFormationFlags[j] === 1) continue;
          // 앞선 쌍의 밀림이 반영된 현재 위치에서 최대 이격 거리 밖의 쌍을 거른다.
          const dx = b.x - a.x;
          if (Math.abs(dx) >= MAX_ACTOR_SEPARATION) continue;
          const dz = b.z - a.z;
          if (Math.abs(dz) >= MAX_ACTOR_SEPARATION) continue;
          const d = Math.hypot(dx, dz);
          const crowd = Math.max(localCrowdCounts[i]!, localCrowdCounts[j]!);
          const minSep = crowd <= 1 ? MAX_ACTOR_SEPARATION : crowd === 2 ? 1.52 : 1.44;
          if (d > 0.001 && d < minSep) {
            const nx = dx / d;
            const nz = dz / d;
            const aMoving = a.moving && a.moveSpeed > 0.45;
            const bMoving = b.moving && b.moveSpeed > 0.45;
            const bStuck =
              (patrolStates.get(b.spec.id)?.stuckTimer ?? 0) > 0.22
              || (crewNavStates.get(b.spec.id)?.stuckTimer ?? 0) > 0.22
              || (navSteerStates.get(b.spec.id)?.stuckTimer ?? 0) > 0.22;
            const adx = a.tx - a.x;
            const adz = a.tz - a.z;
            const bdx = b.tx - b.x;
            const bdz = b.tz - b.z;
            const aLen = Math.hypot(adx, adz);
            const bLen = Math.hypot(bdx, bdz);
            const headOn =
              aMoving && bMoving && aLen > 0.25 && bLen > 0.25
              && ((adx * bdx + adz * bdz) / (aLen * bLen)) < -0.2;
            const yielding = aStuck || bStuck || headOn;
            const severeOverlap = d < 1.28;

            // 도착·정지 중인 동료는 자리를 지키고 이동 중인 쪽이 주로 양보(80:20)하되, 몸 파고듦 구간은 양쪽이 균등 분리.
            const wA = severeOverlap ? 0.50 : (aMoving && !bMoving ? 0.80 : (!aMoving && bMoving ? 0.20 : 0.50));
            const wB = 1.0 - wA;
            // 정면 교차·일시 막힘 시 우측 통행 슬라이드로 교착 해제, 몸 파고듦 구간(<1.28m)은 법선 반발을 우선 보장.
            const tangentMix = severeOverlap ? 0.16 : (yielding ? 0.44 : (aMoving && bMoving ? 0.24 : 0.0));
            const normalMix = 1.0 - tangentMix;
            const tx = -nz;
            const tz = nx;
            const strength = severeOverlap ? 1.18 : (yielding ? 0.55 : 1.0);
            const push = (minSep - d) * Math.min(1, dt * 9.5) * strength;
            const dirX = nx * normalMix + tx * tangentMix;
            const dirZ = nz * normalMix + tz * tangentMix;
            let ra = resolveMovement(a.x, a.z, a.x - dirX * push * wA, a.z - dirZ * push * wA, 0.44);
            let rb = resolveMovement(b.x, b.z, b.x + dirX * push * wB, b.z + dirZ * push * wB, 0.44);
            // 장애물(화단·울타리)에 막혀 직선 분리가 실패한 경우 접선 방향으로 회피
            if (Math.hypot(rb.x - ra.x, rb.z - ra.z) < d + push * 0.25) {
              const stepA = Math.max(0.10, push * wA * 0.85);
              const stepB = Math.max(0.10, push * wB * 0.85);
              const aAlt = resolveMovement(a.x, a.z, a.x - tx * stepA, a.z - tz * stepA, 0.44);
              const bAlt = resolveMovement(b.x, b.z, b.x + tx * stepB, b.z + tz * stepB, 0.44);
              if (Math.hypot(bAlt.x - aAlt.x, bAlt.z - aAlt.z) > Math.hypot(rb.x - ra.x, rb.z - ra.z) + 0.02) {
                ra = aAlt;
                rb = bAlt;
              }
            }
            if (!navGrid || navGrid.isOpen(ra.x, ra.z, 1) || !navGrid.isOpen(a.x, a.z, 1)) {
              a.x = ra.x;
              a.z = ra.z;
            }
            if (!navGrid || navGrid.isOpen(rb.x, rb.z, 1) || !navGrid.isOpen(b.x, b.z, 1)) {
              b.x = rb.x;
              b.z = rb.z;
            }
          }
        }
      }

      // 모닥불 불티 (광장 모닥불 PLAZA_LAYOUT.campfire 단일 소스) — InstancedMesh 풀로 0 할당
      if (Math.random() < dt * 5.5) {
        const fx = PLAZA_LAYOUT.campfire.x + (Math.random() - 0.5) * 0.32;
        const fz = PLAZA_LAYOUT.campfire.z + (Math.random() - 0.5) * 0.32;
        pushParticle({
          x: fx,
          y: PLAZA.spawn.y + 0.36,
          z: fz,
          vx: (Math.random() - 0.5) * 0.4,
          vy: 1.35 + Math.random() * 0.7,
          vz: (Math.random() - 0.5) * 0.4,
          gravity: 1.6,
          scale: 0.62,
          life: 0.85,
          maxLife: 0.85,
          colorHex: 0xfb923c,
          glowBoost: 1.45,
        });
      }

      // 비행 투사체(전령 아크 포함) 갱신
      for (let i = projectiles.length - 1; i >= 0; i -= 1) {
        const pr = projectiles[i]!;
        pr.t += dt * pr.speed;
        const clampedT = Math.min(1, pr.t);
        const x = pr.sx + (pr.tx - pr.sx) * clampedT;
        const z = pr.sz + (pr.tz - pr.sz) * clampedT;
        const y = 1.45 + Math.sin(clampedT * Math.PI) * pr.arcHeight;
        pr.mesh.position.set(x, y, z);
        pr.mesh.rotation.y = Math.atan2(pr.tx - pr.sx, pr.tz - pr.sz);
        pr.mesh.rotation.z = elapsed * 5.0;
        if (pr.trailColorHex !== null && Math.random() < dt * 26) {
          pushParticle({
            x,
            y,
            z,
            vx: (Math.random() - 0.5) * 0.35,
            vy: 0.25 + Math.random() * 0.35,
            vz: (Math.random() - 0.5) * 0.35,
            gravity: 0.4,
            scale: 0.52,
            life: 0.42,
            maxLife: 0.42,
            colorHex: pr.trailColorHex,
            glowBoost: 1.45,
          });
        }
        if (pr.t >= 1) {
          fxGroup.remove(pr.mesh);
          pr.onArrive?.();
          projectiles.splice(i, 1);
        }
      }

      // 입자 일괄 갱신 (단일 InstancedMesh draw call)
      let writeIdx = 0;
      for (let i = 0; i < particles.length; i += 1) {
        const pt = particles[i]!;
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.z += pt.vz * dt;
        pt.vy -= pt.gravity * dt;
        pt.life -= dt;
        if (pt.life <= 0) continue;

        const lifeRatio = Math.max(0.15, pt.life / pt.maxLife);
        const s = pt.scale * (0.45 + 0.55 * lifeRatio);
        pPos.set(pt.x, pt.y, pt.z);
        pScale.set(s, s, s);
        pMat4.compose(pPos, pQuat, pScale);
        particleInstanced.setMatrixAt(writeIdx, pMat4);
        pColor.setHex(pt.colorHex);
        if (pt.glowBoost > 1) pColor.multiplyScalar(pt.glowBoost);
        particleInstanced.setColorAt(writeIdx, pColor);
        particles[writeIdx] = pt;
        writeIdx += 1;
      }
      particles.length = writeIdx;
      particleInstanced.count = writeIdx;
      particleInstanced.visible = writeIdx > 0;
      if (writeIdx > 0) {
        particleInstanced.instanceMatrix.needsUpdate = true;
        if (particleInstanced.instanceColor) particleInstanced.instanceColor.needsUpdate = true;
      }

      // (#5) 종이 풍등(Sky Lanterns) 상승 + 부드러운 바람 흔들림 일괄 갱신 (단일 InstancedMesh)
      let lWrite = 0;
      for (let i = 0; i < skyLanterns.length; i += 1) {
        const lan = skyLanterns[i]!;
        lan.life -= dt;
        if (lan.life <= 0) continue;
        lan.y += lan.vy * dt;
        const swayX = Math.sin(elapsed * 0.95 + lan.swayPhase) * lan.swayAmp;
        const swayZ = Math.cos(elapsed * 0.78 + lan.swayPhase * 1.3) * lan.swayAmp * 0.8;
        const age = lan.maxLife - lan.life;
        const fadeIn = Math.min(1, age / 0.85);
        const fadeOut = Math.min(1, lan.life / 1.8);
        const s = lan.scale * fadeIn * fadeOut;
        pPos.set(lan.x + swayX, lan.y, lan.z + swayZ);
        pEuler.set(
          Math.sin(elapsed * 1.4 + lan.swayPhase) * 0.08,
          elapsed * 0.35 + lan.swayPhase,
          Math.cos(elapsed * 1.2 + lan.swayPhase) * 0.08,
        );
        pQuat.setFromEuler(pEuler);
        pScale.set(s, s * 1.08, s);
        pMat4.compose(pPos, pQuat, pScale);
        lanternInstanced.setMatrixAt(lWrite, pMat4);
        const pulse = 1.15 + Math.sin(elapsed * 3.8 + lan.swayPhase) * 0.15;
        pColor.setHex(lan.colorHex).multiplyScalar(pulse);
        lanternInstanced.setColorAt(lWrite, pColor);
        skyLanterns[lWrite] = lan;
        lWrite += 1;
      }
      skyLanterns.length = lWrite;
      lanternInstanced.count = lWrite;
      lanternInstanced.visible = lWrite > 0;
      if (lWrite > 0) {
        lanternInstanced.instanceMatrix.needsUpdate = true;
        if (lanternInstanced.instanceColor) lanternInstanced.instanceColor.needsUpdate = true;
      }

      return nearestId;
    },
    dispose() {
      dutyFlights.dispose();
      for (const id of pendingTimers) window.clearTimeout(id);
      pendingTimers.clear();
      villagePatrolPlans.clear();
      patrolStates.clear();
      crewNavStates.clear();
      navSteerStates.clear();
      animStates.clear();
      standupActive = false;
      standupFocusedActorId = null;
      standupHasAllocatedSlots = false;
      standupParticipants.clear();
      standupDismissals.clear();
      roundtableActive = false;
      roundtableParticipants.clear();
      huddleActivityTracker.clear();
      huddleGroupsScratch.clear();
      huddleSlotScratch.clear();
      huddleSlotsDirty = true;
      lastHuddleIsWalkable = null;
      motions.clear();
      motionList = [];
      outpostZoneCenters.clear();
      localCrowdCounts.length = 0;
      navGrid = null;
      companionActorIds.length = 0;
      companionStates.clear();
      activityLeasedTargets.clear();
      activityHiddenLabels.clear();
      activityMounts.clear();
      activityLandings.clear();
      welcomeBriefing = null;
      projectiles.length = 0;
      particles.length = 0;
      skyLanterns.length = 0;
      lanternInstanced.dispose();
      lanternMat.dispose();
      lanternGeo.dispose();
      particleInstanced.dispose();
      particleMat.dispose();
      for (const mat of projMatCache.values()) mat.dispose();
      projMatCache.clear();
      projGeo.dispose();
      partGeo.dispose();
      scene.remove(fxGroup);
    },
  };

  return director;
}
