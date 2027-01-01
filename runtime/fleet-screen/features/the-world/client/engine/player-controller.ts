import { isNavalWalkway } from "./regions/naval-base/ground.js";
import { NAVAL_BASE_ENABLED } from "./regions/naval-base/layout.js";
import { PLAZA, WORLD_CAMPFIRE_BENCH_POS } from "./plaza-layout.js";
import {
  Box3,
  InstancedMesh,
  Mesh,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  Vector3,
  type Intersection,
} from "three";

import { getConsoleAreaWidth } from "@fleet-console/ui/console-area";

import {
  type WorldCameraMode,
  type WorldLifecycleState,
} from "../../shared/world-types.js";
import {
  CAMPFIRE_SEAT_ID,
  CAMPFIRE_SEAT_SPEC,
  type ActivityLocalizedText,
  type WorldCameraOverrideSpec,
  type WorldRideEnvironment,
  type WorldRideHandle,
  type WorldRideInput,
  type WorldRidePose,
  type WorldSeatSpec,
} from "../activities/activity-contract.js";
import { WORLD_FLIGHT_CLAMP, WORLD_ORBIT_CLAMP } from "./world-scale.js";

/**
 * 데스크톱 3인칭 플레이어 물리 이동(`WASD`/방향키 가감속, `Shift` 질주, `Space` 점프, 장애물 슬라이딩 충돌) 및
 * 3인칭 어드벤처 추적(`follow`) · 초원 전역 패닝 조망(`orbit`) · 다이브/탈출 시네마틱 카메라 제어기.
 */

export interface PlayerState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  vy: number;
  /** 지면 대비 현재 점프 높이(m). */
  playerJumpY: number;
  /** 수직 점프 속도 (+상승 / -하강, 접지 시 0). */
  jumpVel: number;
  /** 착지 스쿼시 강도 (착지 순간 1.0 → 부드럽게 0으로 감쇠). */
  landSquash: number;
  /** 실제 수평 이동 속도 (m/s). */
  moveSpeed: number;
  /** 모닥불 벤치 착석 경과 초 (8초 초과 시 sit → doze 전환). */
  campfireSitSec: number;
  /** 별빛 상공 비행 고도 (지상 0, 자유 비행 ~18.0m). */
  flightAlt: number;
  /** 별빛 상공 자유 비행 활성 여부. */
  flying: boolean;
  /** 유성 급강하 착지 아크 진행 중 여부. */
  diving: boolean;
  /** 비행 중 `Shift` 별똥별 부스트 활성 여부. */
  boosting: boolean;
  /** 비행 회전 시 좌우 뱅킹 기울기 (rad). */
  flightRoll: number;
  /** 비행 전진·급강하 시 앞뒤 피치 기울기 (rad). */
  flightPitch: number;
  /** 별빛 2단계 이륙 시퀀스 단계 (`none` | `charge` 줌인 화이팅 | `ascend` 회오리 급상승). */
  takeoffPhase: "none" | "charge" | "ascend";
  /** 현재 이륙 단계 진행도 (0..1). */
  takeoffProgress: number;
  /** 유성 착지 직후 히어로 착지 포즈 잔여 초 (0.56 -> 0). */
  heroLandTimer: number;
  /** 비행 중 `Space` 360° 에일러론 배럴롤 잔여 초 (0.55 -> 0). */
  barrelRollTimer: number;
  yaw: number;
  walking: boolean;
  sprinting: boolean;
  onGround: boolean;
}

export interface CameraOccluder {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly height: number;
  /** 선택적 하단 높이 (예: 지면에서 떠 있는 대형 수목 수관). 미지정 시 지면 높이를 사용한다. */
  readonly minY?: number | undefined;
  /** 선계산된 지면 기준 높이(m). 지정 시 매 프레임 getGroundHeight 호출을 생략한다. */
  readonly baseY?: number | undefined;
  readonly kind?: "gate" | "wall" | "tree" | "building" | "prop" | "foliage" | undefined;
}

export interface LandingVillageHint {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly gateAngle: number;
  readonly overallTier?: number | undefined;
}

export interface ResolvedLanding {
  readonly x: number;
  readonly z: number;
  readonly endGy: number;
  readonly faceYaw: number;
  readonly targetCamYaw: number;
  readonly orbitX: number;
  readonly orbitZ: number;
}

type GroundRaycast = (raycaster: Raycaster) => Vector3 | null;

export interface LandingTargetOptions {
  /** 착지 후 아바타와 카메라가 정면으로 바라볼 월드 목표 X (예: 마을 광장 중심·랜드마크). */
  readonly lookAtX?: number | undefined;
  /** 착지 후 아바타와 카메라가 정면으로 바라볼 월드 목표 Z. */
  readonly lookAtZ?: number | undefined;
  /** true이면 추가 진입 오프셋 없이 지정 좌표에 직접 착지(충돌 슬라이딩만 보정). */
  readonly exactLanding?: boolean | undefined;
  /** true이면 유성 급강하 없이 즉시 배치하고 카메라 타깃·각도·거리를 스냅한다(최초 마을 스폰·점호 정렬용). */
  readonly snapCamera?: boolean | undefined;
  /** 워프 도착 카메라 yaw 오프셋 덮어쓰기(기본 0.22rad; 점호 정면 구도는 0). */
  readonly camYawOffset?: number | undefined;
  /** 워프 도착 카메라 pitch 덮어쓰기(rad). */
  readonly camPitch?: number | undefined;
  /** 워프 도착 카메라 거리 덮어쓰기(m). */
  readonly camDist?: number | undefined;
  /** true이면 모션 축소 설정에 따라 포물선 점프 대신 즉시 배치한다. */
  readonly reducedMotion?: boolean | undefined;
}

export type CameraFocusFraming = "none" | "drawer" | "customizer" | "cinema";

export interface CinemaAvatarOccluder {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
}

export interface CinemaCameraTarget {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly dist: number;
  readonly pitch: number;
  readonly preferredYaw?: number | undefined;
  readonly frontYaw?: number | undefined;
  readonly cutNonce?: number | undefined;
  readonly isLandmark?: boolean | undefined;
  readonly avatarOccluders?: readonly CinemaAvatarOccluder[] | undefined;
  readonly avatarOccluderCount?: number | undefined;
}

export interface PondCameraTarget {
  readonly x: number;
  readonly z: number;
}

export interface CustomizerCameraTarget {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

export interface PlayerAndCameraController {
  readonly player: PlayerState;
  readonly cameraTarget: Vector3;
  /** 3인칭 카메라 차폐 회피(Spring-Arm)용 3D 메시/그룹(석문 기둥·담장·대형 수목 수관 등)을 등록한다 (프레임 루프 0-GC). */
  setCameraOccluders(objects: readonly Object3D[]): void;
  /** 마을 텔레포트·유성 착지 시 석문 기둥 뒤를 피해 탁 트인 광장 진입 지점과 정면 카메라 각도를 계산할 마을 배치 힌트를 동기화한다. */
  setVillageHints(villages: readonly LandingVillageHint[]): void;
  /** 백그라운드 절전 상주(suspended) 시 키보드 입력을 즉시 차단·해제한다. */
  setSuspended(suspended: boolean): void;
  update(options: {
    readonly dt: number;
    readonly lifecycle: WorldLifecycleState;
    readonly resumeDive?: boolean | undefined;
    readonly cameraMode: WorldCameraMode;
    readonly reducedMotion: boolean;
    readonly inputLocked: boolean;
    readonly focusActorPos: { readonly x: number; readonly z: number } | null;
    /** 근거리 대화·상호작용 상대 좌표(지형 가림 시야 보정용, 없으면 `focusActorPos`를 사용). */
    readonly sightPartnerPos?: { readonly x: number; readonly z: number } | null | undefined;
    readonly focusFraming?: CameraFocusFraming | undefined;
    /**
     * 대화와 꾸미기 대상이 놓일 화면 가로 중심(NDC, -1=왼쪽 끝 · 0=가운데 · 1=오른쪽 끝).
     * 좌측 드로어가 열리면 드로어 오른쪽 가시 월드 영역의 가운데(양수)를 넘겨 제독·사령관이 드로어에 가리지 않게 한다.
     */
    readonly focusScreenCenterX?: number | undefined;
    readonly customizerWidthFraction?: number | undefined;
    /**
     * 드로어 2샷 전경 가림 검사용 주변 액터(대화 상대 사령관·제독 제외: 인접 사령관·지휘관·동행 등) 실린더 목록.
     * 카메라→사령관 얼굴/2샷 중점 시선을 다른 액터가 가로막는 후보를 배제한다.
     */
    readonly drawerAvatarOccluders?: readonly CinemaAvatarOccluder[] | undefined;
    readonly drawerAvatarOccluderCount?: number | undefined;
    readonly customizerTarget?: CustomizerCameraTarget | null | undefined;
    readonly cinemaTarget?: CinemaCameraTarget | null | undefined;
    readonly companionCount?: number | undefined;
    readonly camera: PerspectiveCamera;
    readonly getGroundHeight: (x: number, z: number) => number;
    readonly resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number };
    readonly isWalkable?: ((x: number, z: number, radius?: number) => boolean) | undefined;
    readonly getWaterLevel?: ((x: number, z: number) => number | null) | undefined;
    readonly getCameraOccluders?: (() => readonly CameraOccluder[]) | undefined;
    readonly queryCameraOccludersInBox?: ((minX: number, minZ: number, maxX: number, maxZ: number, out: CameraOccluder[]) => number) | undefined;
    readonly onDustParticle: (x: number, y: number, z: number) => void;
    readonly onOverviewAutoExit?: (() => void) | undefined;
    readonly onJump?: (() => void) | undefined;
    readonly onLand?: (() => void) | undefined;
    readonly onStandUp?: (() => void) | undefined;
    readonly onSeatChange?: ((seat: WorldSeatSpec | null) => void) | undefined;
    readonly onRideExit?: ((rideId: string) => void) | undefined;
    readonly onRideBannerTextChange?: ((text: ActivityLocalizedText | null) => void) | undefined;
    readonly onStarTakeoff?: (() => void) | undefined;
    readonly onStarTakeoffCharge?: (() => void) | undefined;
    readonly onStarTakeoffAscend?: (() => void) | undefined;
    readonly onMeteorDive?: (() => void) | undefined;
    readonly onMeteorImpact?: ((x: number, z: number) => void) | undefined;
    readonly onStarBoost?: (() => void) | undefined;
    readonly onFlightSpin?: (() => void) | undefined;
    readonly onBarrelRoll?: (() => void) | undefined;
  }): void;
  resolveDiveTarget(
    targetX: number,
    targetZ: number,
    getGroundHeight: (x: number, z: number) => number,
    resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number },
    options?: LandingTargetOptions,
  ): ResolvedLanding;
  startMeteorDive(
    landing: ResolvedLanding,
    getGroundHeight: (x: number, z: number) => number,
    raycastGround?: GroundRaycast,
  ): void;
  teleportTo(
    x: number,
    z: number,
    getGroundHeight: (x: number, z: number) => number,
    resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number },
    options?: LandingTargetOptions,
  ): boolean;
  approachPoint(
    targetX: number,
    targetZ: number,
    getGroundHeight: (x: number, z: number) => number,
    resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number },
    options?: {
      readonly animate?: boolean | undefined;
      readonly reducedMotion?: boolean | undefined;
    },
  ): boolean;
  focusOrbitOn(x: number, z: number, getGroundHeight: (x: number, z: number) => number): void;
  /** 심시티 스타일 구역 선택 포커스 — 부드럽게 정면 3/4 쿼터뷰로 정렬·줌하며 WASD 이동 또는 해제 시 복귀한다. */
  focusDistrict(
    x: number,
    z: number,
    radius: number,
    getGroundHeight: (x: number, z: number) => number,
    options?: {
      readonly rotationY?: number | undefined;
      readonly tier?: number | undefined;
    },
  ): void;
  clearDistrictFocus(): void;
  /** 별빛 상공 자유 비행 모드 (`F` 키) — 항상 에이스 추격 시점으로 초원 상공을 비행하며 해제/클릭 시 유성 급강하한다. */
  setOverviewMode(enabled: boolean, options?: { readonly reducedMotion?: boolean | undefined }): void;
  isOverviewMode(): boolean;
  /** 별빛 링 통과 시 단기 비행 가속 부스트(+14m/s, FOV 펀치)를 발동한다. */
  triggerSkyBoostBurst(durationSec?: number): void;
  /** `Shift` 대시 질주 상태 여부. */
  isSprinting(): boolean;
  /** 사용자가 현재 WASD/방향키/점프/비행/클릭 이동 등 직접 조작을 수행 중인지 반환한다(유휴 트릭 즉시 중단 판정용). */
  hasActiveMovementInput(): boolean;
  /** 광장 모닥불 벤치 불멍 모드 — `WORLD_CAMPFIRE_BENCH_POS`에 앉아 모닥불을 바라보는 슬로우 오빗 카메라 가동. */
  setCampfireSit(sitting: boolean): void;
  isSittingAtCampfire(): boolean;
  /** 임의 자리(모닥불·명당·온천 등) 앉기·쉬기. 해제 시 `exitX`/`exitZ` 또는 직전 걸을 수 있던 자리로 복귀한다. */
  setSeat(
    seat: WorldSeatSpec | null,
    options?: {
      readonly isWalkable?: ((x: number, z: number, radius?: number) => boolean) | undefined;
      readonly getGroundHeight?: ((x: number, z: number) => number) | undefined;
    },
  ): void;
  getActiveSeat(): WorldSeatSpec | null;
  isSitting(): boolean;
  /** 탈것(눈썰매·나룻배 등) 탑승·하차. */
  startRide(
    ride: WorldRideHandle,
    options?: {
      readonly isWalkable?: ((x: number, z: number, radius?: number) => boolean) | undefined;
      readonly getGroundHeight?: ((x: number, z: number) => number) | undefined;
    },
  ): boolean;
  stopRide(options?: {
    readonly isWalkable?: ((x: number, z: number, radius?: number) => boolean) | undefined;
    readonly getGroundHeight?: ((x: number, z: number) => number) | undefined;
  }): void;
  getActiveRide(): WorldRideHandle | null;
  getActiveRidePose(): WorldRidePose | null;
  /** 망원경 시점 등 단독 카메라 위임(`null` 전달 시 원래 3인칭 시점으로 복귀). */
  setCameraOverride(spec: WorldCameraOverrideSpec | null): void;
  getCameraOverride(): WorldCameraOverrideSpec | null;
  /** 광장 「별빛 연못 구경하기」 감성 클로즈업 카메라 모드 (`null` 전달 시 원래 지상 카메라로 부드럽게 복귀). */
  setPondFraming(target: PondCameraTarget | null): void;
  isPondFraming(): boolean;
  /** 미리보기에서만 쓰는 사령관·지휘관 방향. 이동 경로와 실제 행동은 유지한다. */
  getCustomizerPoseYaw(): number;
  /** 망토("back", 150도) / 모자·톤("front", 정면) 자동 회전. */
  setCustomizerTurnView(view: "front" | "back"): void;
  /** 포토 모드 수동 FOV 오버라이드 (`null` 전달 시 기본 동적 FOV로 복원). */
  setPhotoFov(fov: number | null): void;
  onPointerRotate(dx: number, dy: number): void;
  onWheelZoom(deltaY: number): void;
  dispose(): void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function isInteractiveDialogTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") return true;
  const role = target.getAttribute("role");
  if (role === "button" || role === "tab" || role === "checkbox" || role === "switch" || role === "menuitem" || role === "option") {
    return true;
  }
  return Boolean(target.closest('[role="dialog"], [role="menu"], [role="listbox"]'));
}

const CINEMA_FRONT_YAW_OFFSETS = [0, 0.30, -0.30, 0.62, -0.62, 0.96, -0.96] as const;
const CINEMA_FALLBACK_YAW_OFFSETS = [1.35, -1.35, 1.80, -1.80, 2.35, -2.35, Math.PI] as const;
const CINEMA_YAW_OFFSETS = [0, 0.42, -0.42, 0.85, -0.85, 1.32, -1.32, 1.85, -1.85, 2.45, -2.45, Math.PI] as const;
const WARP_CANDIDATES_GATE: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 1.0],
  [-1.68, 0, 1.0],
  [0.36, 0.04, 1.0],
  [-2.04, 0.04, 1.0],
  [0.74, 0.06, 1.0],
  [-2.42, 0.06, 1.0],
  [1.14, 0.06, 1.0],
  [-1.14, 0.06, 1.0],
  [1.56, 0.08, 1.0],
  [-1.56, 0.08, 1.0],
  [2.10, 0.08, 1.0],
  [-2.80, 0.08, 1.0],
  [Math.PI, 0.08, 1.0],
  [0, 0.16, 1.0],
  [-1.68, 0.16, 1.0],
  [0.74, 0.18, 1.0],
  [-2.42, 0.18, 1.0],
  [1.56, 0.20, 1.0],
  [-1.56, 0.20, 1.0],
  [Math.PI, 0.20, 1.0],
  [0, 0.12, 0.72],
  [-1.68, 0.12, 0.72],
  [0.74, 0.14, 0.72],
  [-2.42, 0.14, 0.72],
  [Math.PI, 0.14, 0.72],
  [0, 0.18, 0.56],
  [-1.68, 0.18, 0.56],
];
const WARP_CANDIDATES_OPEN: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 1.0],
  [-0.28, 0, 1.0],
  [0.38, 0.04, 1.0],
  [-0.66, 0.04, 1.0],
  [0.82, 0.06, 1.0],
  [-1.08, 0.06, 1.0],
  [1.45, 0.08, 1.0],
  [-1.45, 0.08, 1.0],
  [2.15, 0.08, 1.0],
  [-2.15, 0.08, 1.0],
  [Math.PI, 0.10, 1.0],
  [0, 0.18, 1.0],
  [0.82, 0.20, 1.0],
  [-1.08, 0.20, 1.0],
  [Math.PI, 0.22, 1.0],
  [0, 0.14, 0.72],
  [0.82, 0.14, 0.72],
  [-1.08, 0.14, 0.72],
  [0, 0.20, 0.56],
];

// 0-GC 차폐 시야 클리어런스 측정 (실린더 + 등록된 3D 메시 차폐체 공용, 선택 건물 자체 제외 지원)
function measureAvatarYawClearance(
  testYaw: number,
  testPitch: number,
  tx: number,
  ty: number,
  tz: number,
  desiredD: number,
  avatarOccluders: readonly CinemaAvatarOccluder[],
  avatarOccluderCount: number,
  isLandmark: boolean,
): number {
  if (avatarOccluderCount <= 0) return desiredD;
  const cp = Math.cos(testPitch);
  const segDx = Math.sin(testYaw) * cp * desiredD;
  const segDy = Math.sin(testPitch) * desiredD;
  const segDz = Math.cos(testYaw) * cp * desiredD;
  const horizLenSq = segDx * segDx + segDz * segDz;
  if (horizLenSq <= 1e-4) return desiredD;
  const tMin = isLandmark ? 0.55 : 0.03;
  const tMax = 0.98;
  let best = desiredD;
  const count = Math.min(avatarOccluderCount, avatarOccluders.length);
  for (let i = 0; i < count; i += 1) {
    const av = avatarOccluders[i]!;
    const ax = av.x - tx;
    const az = av.z - tz;
    const t = (ax * segDx + az * segDz) / horizLenSq;
    if (t <= tMin || t >= tMax) continue;
    const closestX = tx + segDx * t;
    const closestZ = tz + segDz * t;
    const perpX = av.x - closestX;
    const perpZ = av.z - closestZ;
    const effR = av.radius + 0.22 + t * 0.35;
    if (perpX * perpX + perpZ * perpZ >= effR * effR) continue;
    const rayY = ty + segDy * t;
    const bandLow = rayY - 0.45 * (1 - t);
    const bandHigh = rayY + 0.35 * (1 - t);
    if (bandLow <= av.y + av.height + 0.35 && bandHigh >= av.y - 0.10) {
      best = Math.min(best, Math.max(1.2, t * desiredD - effR));
    }
  }
  return best;
}

// 3D 선분(카메라 암)과 수직 실린더(수목 수관·건물·석문)의 정확한 3D 구간 교차 + 카메라 끝점 수관 침범 판정 (0-GC)
function computeCylinderSegmentClearance(
  ox: number,
  ty: number,
  oz: number,
  segDx: number,
  segDz: number,
  dy: number,
  desiredD: number,
  occX: number,
  occZ: number,
  padR: number,
  coreR2: number,
  occMinY: number,
  occMaxY: number,
  minDist: number,
  pullMargin: number,
  maxT: number,
): number {
  const aQuad = segDx * segDx + segDz * segDz;
  if (aQuad <= 1e-4) return desiredD;
  const fx = ox - occX;
  const fz = oz - occZ;
  const distSqOrigin = fx * fx + fz * fz;
  if (distSqOrigin <= coreR2) return desiredD;
  const cQuad = distSqOrigin - padR * padR;
  const bQuad = 2 * (fx * segDx + fz * segDz);
  const disc = bQuad * bQuad - 4 * aQuad * cQuad;
  if (disc < 0) return desiredD;
  const sqrtDisc = Math.sqrt(disc);
  const t0 = (-bQuad - sqrtDisc) / (2 * aQuad);
  const t1 = (-bQuad + sqrtDisc) / (2 * aQuad);
  const tEnter = Math.max(0.02, t0);
  const tExit = Math.min(maxT, t1);
  if (tEnter > tExit) return desiredD;

  const yBandMin = occMinY - 0.35;
  const yBandMax = occMaxY;
  const spanY = dy * desiredD;
  const yEnter = ty + spanY * tEnter;
  const yExit = ty + spanY * tExit;
  if (Math.max(yEnter, yExit) < yBandMin || Math.min(yEnter, yExit) > yBandMax) {
    return desiredD;
  }

  let tFirst = tEnter;
  if (Math.abs(spanY) > 1e-4) {
    const invSpanY = 1 / spanY;
    const tyLo = (yBandMin - ty) * invSpanY;
    const tyHi = (yBandMax - ty) * invSpanY;
    const tYStart = Math.min(tyLo, tyHi);
    if (tYStart > tFirst) tFirst = tYStart;
  }
  return Math.min(desiredD, Math.max(minDist, tFirst * desiredD - pullMargin));
}

const SPRING_ARM_LOOKAHEAD_ARC = 0.44;
const SPRING_ARM_LOOKAHEAD_LEAD = 0.08;

/**
 * 수동 지상 follow 회전 진행 방향(`rotDir`) 앞쪽 원기둥 차폐체의 경계 각도와 접선 거리를 연속 계산해
 * 충돌 경계 진입 직전의 급격한 스프링암 당김과 지면 높이 단차를 완화한다 (0-GC).
 */
function computeCylinderLookaheadClearance(
  armOriginX: number,
  armOriginY: number,
  armOriginZ: number,
  effYaw: number,
  cosPitch: number,
  dirY: number,
  topDirY: number,
  effDist: number,
  rotDir: number,
  occX: number,
  occZ: number,
  centerPadR: number,
  outerPadR: number,
  isTree: boolean,
  coreR2: number,
  occMinY: number,
  occMaxY: number,
  minDist: number,
): number {
  const vx = occX - armOriginX;
  const vz = occZ - armOriginZ;
  const centerDistSq = vx * vx + vz * vz;
  if (centerDistSq <= coreR2) return effDist;
  const centerDist = Math.sqrt(centerDistSq);
  const safeCosPitch = Math.max(0.1, cosPitch);
  const horizArm = Math.max(0.1, effDist * safeCosPitch);
  if (centerDist - centerPadR >= horizArm) return effDist;

  const tAlong = Math.min(1, centerDist / horizArm);
  const effHitR = Math.max(centerPadR, outerPadR + 0.14 + 0.48 * tAlong);
  if (centerDist <= effHitR + 0.01) return effDist;

  let dYaw = Math.atan2(vx, vz) - effYaw;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;
  const alpha = dYaw * rotDir - Math.asin(Math.min(0.999, effHitR / centerDist));
  if (alpha <= -0.04 || alpha >= SPRING_ARM_LOOKAHEAD_ARC) return effDist;

  // 원기둥 접선 직후(α≈0)는 원호 기울기가 수직에 가까워 접선 거리보다 앞면 쪽 여유를 두어 1프레임 낙차를 흡수한다.
  const tangentHoriz = Math.sqrt(Math.max(0, centerDistSq - effHitR * effHitR));
  const edgeDist = Math.min(effDist, Math.max(minDist, (tangentHoriz - effHitR * 0.35) / safeCosPitch - 0.42));
  if (edgeDist >= effDist) return effDist;

  const tEnter = Math.max(0.02, (centerDist - centerPadR) / horizArm);
  const tExit = Math.min(isTree ? 1.08 : 1.0, (centerDist + centerPadR) / horizArm);
  const yEnter = armOriginY + dirY * effDist * tEnter;
  const yExit = armOriginY + dirY * effDist * tExit;
  const yTopEnter = armOriginY + topDirY * effDist * tEnter;
  const yTopExit = armOriginY + topDirY * effDist * tExit;
  if (
    Math.max(yEnter, yExit, yTopEnter, yTopExit) < occMinY - 0.35
    || Math.min(yEnter, yExit, yTopEnter, yTopExit) > occMaxY + 0.35
  ) {
    return effDist;
  }

  const u = Math.max(0, (alpha - SPRING_ARM_LOOKAHEAD_LEAD) / (SPRING_ARM_LOOKAHEAD_ARC - SPRING_ARM_LOOKAHEAD_LEAD));
  return edgeDist + (effDist - edgeDist) * u;
}

const TERRAIN_SIGHT_SAMPLES = [0.24, 0.40, 0.56, 0.70, 0.80, 0.88] as const;
const TERRAIN_SIGHT_SUBJECT_Y_OFFSET = 0.62;
const TERRAIN_SIGHT_CLEARANCE_MARGIN = 0.08;
const TERRAIN_LOW_ANGLE_MAX_PITCH = 0.22;
const TERRAIN_LOW_ANGLE_FULL_PITCH = 0.06;
const MAX_TERRAIN_SIGHT_LIFT = 1.65;
const TERRAIN_ARM_SAMPLES = 14;
/** 카메라 가까운 면이 차지하는 반폭(m). */
const CAMERA_FOOTPRINT = 0.6;
/** 지지대를 아무리 줄여도 캐릭터와 이만큼은 떨어진다(m). */
const TERRAIN_ARM_MIN_DIST = 2.4;
/** 자유 비행 전방 지형 예측 프로브 시간(초) 및 최소 거리(m). */
const FLIGHT_LOOKAHEAD_TIMES = [0.18, 0.42, 0.72, 1.08, 1.48, 1.92, 2.40, 2.90] as const;
const FLIGHT_LOOKAHEAD_MIN_DIST = [3.5, 8.0, 14.0, 22.0, 32.0, 44.0, 58.0, 72.0] as const;
const FLIGHT_GROUND_FOOTPRINT = 1.2;

/**
 * 카메라–대상(제독·대화 상대 흉부) 시선 선분에 중간 지형 능선·언덕이 실제로 닿을 때만
 * 시야를 확보하는 연속적인 최소 수직 카메라 보정치(m)를 계산한다 (사용자 pitch/yaw 불변, 0-GC).
 */
function computeTerrainSightLift(
  camX: number,
  baseCamY: number,
  camZ: number,
  subjectX: number,
  subjectGroundY: number,
  subjectZ: number,
  getGroundHeight: (x: number, z: number) => number,
): number {
  const targetY = subjectGroundY + TERRAIN_SIGHT_SUBJECT_Y_OFFSET;
  const dx = camX - subjectX;
  const dz = camZ - subjectZ;
  if (dx * dx + dz * dz < 1.0) return 0;
  let neededLift = 0;
  for (let i = 0; i < TERRAIN_SIGHT_SAMPLES.length; i += 1) {
    const t = TERRAIN_SIGHT_SAMPLES[i]!;
    const sx = subjectX + dx * t;
    const sz = subjectZ + dz * t;
    const rayY = targetY + (baseCamY - targetY) * t;
    const groundY = getGroundHeight(sx, sz);
    const excess = groundY + TERRAIN_SIGHT_CLEARANCE_MARGIN - rayY;
    if (excess > 0) {
      const lift = excess / t;
      if (lift > neededLift) neededLift = lift;
    }
  }
  return neededLift > MAX_TERRAIN_SIGHT_LIFT ? MAX_TERRAIN_SIGHT_LIFT : neededLift;
}

/** 급경사에서 화면 앞면이 비탈에 잠기지 않도록 카메라 둘레의 가장 높은 땅을 잰다. */
function highestGroundAround(x: number, z: number, getGroundHeight: (x: number, z: number) => number): number {
  return Math.max(
    getGroundHeight(x, z),
    getGroundHeight(x + CAMERA_FOOTPRINT, z),
    getGroundHeight(x - CAMERA_FOOTPRINT, z),
    getGroundHeight(x, z + CAMERA_FOOTPRINT),
    getGroundHeight(x, z - CAMERA_FOOTPRINT),
  );
}

/** 카메라 지지대가 절벽·급경사에 파묻히기 직전까지의 비율(0..1). 완만한 언덕은 위의 수직 보정에 맡긴다. */
function computeTerrainArmRatio(
  lookX: number,
  lookY: number,
  lookZ: number,
  camX: number,
  camY: number,
  camZ: number,
  getGroundHeight: (x: number, z: number) => number,
  liftAllowance: number,
): number {
  let clearT = 0;
  let clearExcess = Number.NEGATIVE_INFINITY;
  for (let i = 1; i <= TERRAIN_ARM_SAMPLES; i += 1) {
    const t = i / TERRAIN_ARM_SAMPLES;
    const ground = getGroundHeight(lookX + (camX - lookX) * t, lookZ + (camZ - lookZ) * t);
    const excess = ground + TERRAIN_SIGHT_CLEARANCE_MARGIN - (lookY + (camY - lookY) * t) - liftAllowance;
    if (excess > 0) {
      const cross = clearExcess > Number.NEGATIVE_INFINITY ? -clearExcess / (excess - clearExcess) : 0;
      return clearT + cross / TERRAIN_ARM_SAMPLES;
    }
    clearT = t;
    clearExcess = excess;
  }
  return 1;
}

export function createPlayerAndCameraController(): PlayerAndCameraController {
  const keys = new Set<string>();
  const player: PlayerState = {
    ...PLAZA.spawn,
    vx: 0,
    vz: 0,
    vy: 0,
    playerJumpY: 0,
    jumpVel: 0,
    landSquash: 0,
    moveSpeed: 0,
    campfireSitSec: 0,
    flightAlt: 0,
    flying: false,
    diving: false,
    boosting: false,
    flightRoll: 0,
    flightPitch: 0,
    takeoffPhase: "none",
    takeoffProgress: 0,
    heroLandTimer: 0,
    barrelRollTimer: 0,
    yaw: Math.PI, // 정면의 길드 회관(-Z)을 바라보며 시작
    walking: false,
    sprinting: false,
    onGround: true,
  };

  // 지평선·길드회관·풍차·원경 산맥이 시원하게 한눈에 들어오는 어드벤처 카메라 각도
  let camYaw = NAVAL_BASE_ENABLED ? 0 : 0.22;
  const DIVE_LANDING_PITCH = 0.28;
  let camPitch = 0.28;
  let camDist = 9.8;
  let targetCamDist = 9.8;
  let smoothedEffDist = 9.8;
  let springArmDist = 9.8;
  let terrainSightLift = 0;
  let terrainArmRatio = 1;
  let smoothedEffPitch = 0.28;
  let smoothedFov = 44;
  let smoothedDistrictLateral = 0;
  let cineProgress = 0;
  let prevLifecycle: WorldLifecycleState = "closed";
  let lastInputLocked = false;
  let inputSuspended = false;
  let prevFocusFraming: CameraFocusFraming = "none";
  let prevFocusActorX = Number.NaN;
  let prevFocusActorZ = Number.NaN;
  let lastCinemaCutNonce = -1;
  let cinemaOccCheckTimer = 0;
  let cinemaBlockedStreak = 0;
  let cinemaAvoidTargetYaw: number | null = null;
  let autoDialogueYaw: number | null = null;
  let drawerResolvedDist = 9.0;
  let drawerResolvedPitch = 0.30;
  /** 드로어 2샷 화면 중심(NDC). 양수면 드로어가 왼쪽에 있어 대상이 화면 오른쪽 가시 영역에 잡힌다. */
  let drawerScreenCenterNdc = 0;
  /** 거리 1당 화면 가로 반폭(world unit) = tan(fov/2) × aspect. */
  let drawerViewHalfWidthPerDist = Math.tan((46 * Math.PI) / 360) * (16 / 9);
  /** 드로어 2샷 기본 FOV(°)와 그 FOV의 거리 1당 가로 반폭(투영 맞춤 기준). */
  const DRAWER_BASE_FOV = 44;
  /** 드로어 2샷이 가시 영역에 다 들어오지 않을 때 넓힐 수 있는 최대 FOV(°). */
  const DRAWER_MAX_FIT_FOV = 68;
  /** 가시 영역 양쪽 안전 여백(NDC, 1280폭에서 약 32px). */
  const DRAWER_FIT_MARGIN_NDC = 0.05;
  /** 투영 맞춤 대상 몸 반폭(world unit): 원기둥 투영 계수(`√(1+(B·k)²)`)와 함께 실제 실루엣에 맞춘다. */
  const DRAWER_FIT_ACTOR_RADIUS = 0.66;
  const DRAWER_FIT_PLAYER_RADIUS = 0.68;
  /** 세로 맞춤: 몸 중심(맞춤 기준 y) 대비 아래(허리)·위(새싹/모자 꼭대기) 높이와 위아래 안전 여백(NDC). */
  const DRAWER_FIT_ACTOR_BELOW = 0.65;
  const DRAWER_FIT_ACTOR_ABOVE = 0.95;
  const DRAWER_FIT_PLAYER_BELOW = 0.55;
  const DRAWER_FIT_PLAYER_ABOVE = 0.95;
  const DRAWER_FIT_MARGIN_V_NDC = 0.06;
  let drawerBaseHalfWidthPerDist = Math.tan((DRAWER_BASE_FOV * Math.PI) / 360) * (16 / 9);
  let drawerAspect = 16 / 9;
  let drawerAvatarOccluders: readonly CinemaAvatarOccluder[] | undefined;
  let drawerAvatarOccluderCount = 0;
  /** 이번 프레임 드로어 2샷 투영 맞춤 결과(타깃 가로 이동·필요 FOV). */
  let drawerFitFov = DRAWER_BASE_FOV;
  const drawerFitScratch = { shift: 0, k: 1, feasible: true };
  /**
   * 실제로 적용 중인 드로어 2샷 타깃 가로 이동. 맞춤 결과가 스프링암 거리에 의존하고 스프링암은 타깃에 의존하므로,
   * 미세 변화(< `DRAWER_FIT_SHIFT_DEADBAND`)는 무시해 정지 상태에서 타깃·레이캐스트 캐시가 곧바로 안정되게 한다.
   */
  let drawerAppliedShift = Number.NaN;
  /**
   * 마지막 드로어 2샷 해석 시점의 화면 중심 NDC·근접 여부. 드로어를 연 직후 첫 프레임에는 드로어 경계가 아직 0이거나
   * 착지 전이라 근접이 아닐 수 있으므로, 이 값이 바뀌면 구도를 1회 다시 푼다(경계 0 기준 구도에 큰 가로 이동이 뒤늦게 붙어
   * 카메라가 벽에 박히는 것을 막는다).
   */
  let drawerResolvedCenterNdc = Number.NaN;
  let drawerResolvedIsNear = false;
  const DRAWER_FIT_SHIFT_DEADBAND = 0.04;
  const DRAWER_FIT_TIER_YAW = new Float64Array(3);
  const DRAWER_FIT_TIER_DIST = new Float64Array(3);
  const DRAWER_FIT_TIER_PITCH = new Float64Array(3);
  const DRAWER_FIT_TIER_SCORE = new Float64Array(3);
  const DRAWER_TIER_YAW = new Float64Array(3);
  const DRAWER_TIER_DIST = new Float64Array(3);
  const DRAWER_TIER_PITCH = new Float64Array(3);
  const DRAWER_TIER_SCORE = new Float64Array(3);
  const DRAWER_FIT_LATS = new Float64Array(4);
  const DRAWER_FIT_DEPTHS = new Float64Array(4);
  const DRAWER_FIT_RADII = new Float64Array(4);
  let customizerFaceTargetYaw: number | null = null;
  let prevCustomizerTargetId: string | null = null;
  let customizerPoseYaw = 0;
  let photoFovOverride: number | null = null;
  let focusManualOrbitTimer = 0;
  let panelCamSnapshot: {
    readonly yaw: number;
    readonly pitch: number;
    readonly dist: number;
    manualAdjusted: boolean;
  } | null = null;
  let panelCamRestore: {
    readonly yaw: number;
    readonly pitch: number;
    readonly dist: number;
    timer: number;
  } | null = null;
  // 먼 대상(2샷 아님) 드로어 프레이밍: 현재 구도 yaw 기준 차폐 회피 후보.
  const FOCUS_YAW_OFFSETS_DIALOGUE = [0, -1.84, 0.45, -1.39, -0.45, -2.29, 0.95, -0.95, 1.55, -1.55, 2.25, -2.25, Math.PI] as const;
  /**
   * 가까운 대화 2샷 어깨 너머 구도 후보: 대화 축(사령관→제독 방향 yaw) 기준 "2샷 중점→카메라" 방향의 각도.
   * 0.72rad(약 41°)는 오른쪽 드로어 시절 실화면 기준선(사령관이 카메라를 3/4로 보고 제독은 어깨 너머 전경)과 같은 구도다.
   * 0.45~1.05 띠를 먼저 양쪽으로 시도하고, 옆모습(~1.5)·뒤통수(>1.9) 쪽은 감점된 마지막 대안으로만 쓴다.
   * `drawerSideSign()`을 곱해 사령관이 드로어에서 먼 쪽(좌측 드로어면 화면 오른쪽)에 서게 한다.
   */
  const DRAWER_TWO_SHOT_COMPOSITION_OFFSETS = [
    0.72, 0.58, 0.88, 1.02, 0.46,
    -0.72, -0.58, -0.88, -1.02, -0.46,
    1.25, -1.25, 1.6, -1.6, 2.2, -2.2, Math.PI,
  ] as const;
  // 드로어 2샷 거리·피치 패스. 낮은 피치에서 모두 막히면(건물로 둘러싸인 T4·T5 안뜰·담장 인접) 더 높은 피치로 둘레 벽 위를 넘겨 본다.
  // 끝쪽 [8.8, 0.78]·[10.2, 0.88]은 T5 지붕선 위까지 올려 좁은 가시 영역에서도 두 몸이 서랍 오른쪽에 온전히 들어오게 한다.
  const DRAWER_VIEW_PASSES: ReadonlyArray<readonly [number, number]> = [
    [9.0, 0.30],
    [7.4, 0.38],
    [6.2, 0.46],
    [7.6, 0.54],
    [6.6, 0.64],
    [7.2, 0.78],
    [8.8, 0.78],
    [10.2, 0.88],
    [11.4, 1.02],
  ];
  const FOCUS_YAW_OFFSETS_CUSTOMIZER = [0, 0.62, -0.62, 1.25, -1.25, 1.95, -1.95, Math.PI] as const;
  const FOCUS_YAW_OFFSETS_DISTRICT = [0, -0.44, 0.44, -0.92, 0.92, -1.48, 1.48, Math.PI] as const;
  const FOCUS_YAW_OFFSETS_APPROACH = [0, 0.52, -0.52, 1.05, -1.05, 1.62, -1.62, 2.25, -2.25, Math.PI] as const;
  const APPROACH_SPOT_OFFSETS = [0, 0.52, -0.52, 1.05, -1.05, 1.57, -1.57, 2.09, -2.09, 2.62, -2.62, Math.PI] as const;
  let cachedCameraOccluders: readonly CameraOccluder[] = [];
  let autoWarpCam: {
    baseYaw: number;
    basePitch: number;
    baseDist: number;
    yaw: number;
    pitch: number;
    dist: number;
    timer: number;
    clearChecked: boolean;
    gateYaw: number | null;
    snapOnClear: boolean;
    exactWarp: boolean;
  } | null = null;
  // 최초 진입·마을 전환 직후 비동기 스냅샷/GLB 마운트 재구축 시에도 카메라가 수목 수관 안에 갇히지 않도록 보호 (수동 입력 시 즉시 해제)
  let spawnViewGuard: {
    baseYaw: number;
    basePitch: number;
    baseDist: number;
    gateYaw: number | null;
    remainingSec: number;
    openElapsedSec: number;
    recheckCooldown: number;
    needsRecheck: boolean;
    snapOnClear: boolean;
  } | null = null;
  let sittingAtCampfire = false;
  let activeSeat: WorldSeatSpec | null = null;
  let seatReturnPos: { x: number; z: number } | null = null;
  let activeRide: WorldRideHandle | null = null;
  let activeRidePose: WorldRidePose | null = null;
  let rideReturnPos: { x: number; z: number } | null = null;
  let rideElapsed = 0;
  let activeCameraOverride: WorldCameraOverrideSpec | null = null;
  let lastIsWalkableFn: ((x: number, z: number, radius?: number) => boolean) | null = null;
  let lastGetGroundHeightFn: ((x: number, z: number) => number) | null = null;
  let lastGetWaterLevelFn: ((x: number, z: number) => number | null) | null = null;
  let lastOnSeatChangeFn: ((seat: WorldSeatSpec | null) => void) | null = null;
  let lastOnRideExitFn: ((rideId: string) => void) | null = null;
  let lastOnRideBannerTextChangeFn: ((text: ActivityLocalizedText | null) => void) | null = null;
  let lastRideBannerKo: string | null = null;
  let lastRideBannerEn: string | null = null;
  let jumpedFromGround = false;
  // 최초 스폰·리셋 직후 첫 프레임에서 cameraTarget을 보간 지연·이상치 없이 즉시 스냅한다.
  let snapCameraTargetOnNextFrame = true;

  const CAMPFIRE_BENCH_X = WORLD_CAMPFIRE_BENCH_POS.x;
  const CAMPFIRE_BENCH_Z = WORLD_CAMPFIRE_BENCH_POS.z;
  const CAMPFIRE_FIRE_X = WORLD_CAMPFIRE_BENCH_POS.faceX;
  const CAMPFIRE_FIRE_Z = WORLD_CAMPFIRE_BENCH_POS.faceZ;

  const orbitAnchor = new Vector3(0, 1.0, 1.5);
  const cameraTarget = new Vector3(player.x, player.y + 1.09, player.z);

  // 심시티 구역 선택 시 일시적인 쿼터뷰 포커스 상태 & RTS 하늘 비행 모드 상태
  const ORBIT_CLAMP = WORLD_ORBIT_CLAMP;
  const FLIGHT_CLAMP = WORLD_FLIGHT_CLAMP;
  const FLIGHT_TARGET_ALT = 18.0;
  const FLIGHT_REDUCED_MOTION_ALT = 10.0;
  const FLIGHT_MIN_GROUND_CLEARANCE = 3.2;
  const LANDING_BRAKE_HEIGHT = 6;
  /** 앞 지형이 급히 솟을 때 봉우리·암벽 위로 여유 있게 넘기기 위한 추가 간격(m). */
  const FLIGHT_TERRAIN_AVOID_EXTRA_CLEARANCE = 2.6;
  /** 고산 주봉(약 110m) 위로도 여유 있게 넘어가고 이륙할 수 있는 절대 고도 상한(m). */
  const FLIGHT_MAX_WORLD_ALT = 124.0;
  const GROUND_WALK_SPEED = 6.4;
  const GROUND_SPRINT_SPEED = 10.6;
  const ORBIT_PAN_SPEED = 28;
  const ORBIT_PAN_SPRINT_SPEED = 48;
  const TAKEOFF_CHARGE_SEC = 0.52;
  const TAKEOFF_ASCEND_SEC = 0.78;
  const HERO_LAND_SEC = 0.56;
  const BARREL_ROLL_SEC = 0.55;
  let districtFocus: {
    x: number;
    y: number;
    z: number;
    radius: number;
    dist: number;
    pitch: number;
    preferredYaw: number | null;
    autoYaw: number | null;
    clearChecked: boolean;
  } | null = null;
  let pondFocus: {
    x: number;
    z: number;
    dist: number;
    pitch: number;
    manualOrbitTimer: number;
  } | null = null;

  let overviewMode = false;
  let chaseManualOrbitTimer = 0;
  let chaseDist = 8.4;
  let chasePitch = 0.22;
  let belowCruiseFloor = false;
  let flightCruiseWorldY = FLIGHT_TARGET_ALT;
  let flightBaseWorldY = FLIGHT_TARGET_ALT;
  let flightVertVel = 0;
  let prevAltInput = 0;
  let takeoffTargetWorldY = FLIGHT_TARGET_ALT;
  let skyBoostBurstTimer = 0;
  let mediaReducedMotion = false;
  let lastReducedMotion = false;
  let reducedMotionMq: MediaQueryList | null = null;
  const onReducedMotionChange = (ev: MediaQueryListEvent) => {
    mediaReducedMotion = ev.matches;
    lastReducedMotion = mediaReducedMotion;
  };
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    reducedMotionMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    mediaReducedMotion = reducedMotionMq.matches;
    lastReducedMotion = mediaReducedMotion;
    reducedMotionMq.addEventListener("change", onReducedMotionChange);
  }

  // 유성 급강하 착지 아크 상태 & 2단계 이륙 시퀀스 · 배럴롤 상태
  interface MeteorDiveState {
    startX: number;
    startY: number;
    startZ: number;
    endX: number;
    endY: number;
    endZ: number;
    arcBoost: number;
    duration: number;
    elapsed: number;
    faceYaw: number;
    targetCamYaw: number;
    fromSky: boolean;
    clearCheckTarget?: { readonly x: number; readonly y: number; readonly z: number } | undefined;
    clearChecked?: boolean | undefined;
  }
  let diveState: MeteorDiveState | null = null;
  let pendingApproachClear: {
    readonly endX: number;
    readonly endY: number;
    readonly endZ: number;
    readonly focusX: number;
    readonly focusY: number;
    readonly focusZ: number;
    readonly preferredYaw: number;
  } | null = null;
  let pendingTakeoffCue = false;
  let pendingChargeCue = false;
  let pendingAscendCue = false;
  let pendingDiveCue = false;
  let pendingLandDive = false;
  let takeoffElapsed = 0;
  let takeoffStartCamYaw = 0;
  let takeoffFrontCamYaw = 0;
  let flightClock = 0;
  let flightSpinWave = 0;
  let bankRollSmoothed = 0;
  let barrelRollDir = 1;
  let prevSpacePressed = false;
  let prevBoostActive = false;
  let autoLandingCamYaw: number | null = null;
  let snapSpringArmOnNextFrame = false;

  // 0-GC 3인칭 스프링-암(Spring-Arm) 3D 메시 차폐 회피 스크래치 풀
  const MIN_SPRING_ARM_DIST = 2.45;
  const occSourceObjects: Object3D[] = [];
  const occTraverseStack: Object3D[] = [];
  const occMeshList: Object3D[] = [];
  const occMeshBounds: Box3[] = [];
  const occCandidates: Object3D[] = [];
  const occHits: Intersection<Object3D>[] = [];
  const occRaycaster = new Raycaster();
  const occRayOrigin = new Vector3();
  const occRayDir = new Vector3();
  const occDesiredCam = new Vector3();
  const occSegmentBox = new Box3();
  const occCylinderQueryScratch: CameraOccluder[] = [];
  let occBoundsDirty = false;
  let occCacheVersion = 0;

  // 정지·대기 중 스프링-암 차폐 재계산 생략 캐시 (카메라·타깃·차폐체 불변 시 0ms)
  let lastSpringArmValid = false;
  let lastSpringArmOriginX = 0;
  let lastSpringArmOriginY = 0;
  let lastSpringArmOriginZ = 0;
  let lastSpringArmYaw = 0;
  let lastSpringArmPitch = 0;
  let lastSpringArmDist = 0;
  let lastSpringArmOrbit = false;
  let lastSpringArmExclX = Number.NaN;
  let lastSpringArmExclZ = Number.NaN;
  let lastSpringArmExclR = 0;
  let lastSpringArmOccVersion = -1;
  let lastSpringArmOccRef: readonly CameraOccluder[] | null = null;
  let lastSpringArmOccLen = -1;
  let lastSpringArmDrawer = false;
  let lastSpringArmDrawerX = 0;
  let lastSpringArmDrawerZ = 0;
  let lastSpringArmDrawerCenter = Number.NaN;
  let lastSpringArmDrawerAspect = Number.NaN;
  let lastSpringArmMinAllowed = 0;
  let lastSpringArmSoftMinAllowed = 9.8;
  let lastSpringArmLookaheadDir = 0;
  let springArmLookaheadDir = 0;
  let springArmLookaheadWeight = 0;
  let pendingManualYawDelta = 0;

  // 드로어/커스터마이저 정지 프레임 3D 레이캐스트 재계산 생략 캐시
  let lastFocusClearValid = false;
  let lastFocusClearMode = 0;
  let lastFocusClearYaw = 0;
  let lastFocusClearPitch = 0;
  let lastFocusClearDist = 0;
  let lastFocusClearMinAllowed = 0;
  let lastFocusClearResolvedDist = 0;
  let lastFocusClearSubjX = 0;
  let lastFocusClearSubjY = 0;
  let lastFocusClearSubjZ = 0;
  let lastFocusClearPlayerX = 0;
  let lastFocusClearPlayerZ = 0;
  let lastFocusClearOccVersion = -1;
  let lastFocusClearOccRef: readonly CameraOccluder[] | null = null;
  let lastFocusClearOccLen = -1;
  let lastFocusClearDrawerCenterNdc = Number.NaN;
  let lastFocusClearAspect = Number.NaN;

  // update() 호출 중 호이스팅된 차폐 헬퍼들이 공유하는 현재 프레임 입력 참조 (프레임당 0 클로저 할당)
  let curUpdateOpts!: Parameters<PlayerAndCameraController["update"]>[0];

  function measureYawClearance(
    testYaw: number,
    testPitch: number,
    tx: number,
    ty: number,
    tz: number,
    desiredD: number,
    excludeBuilding?: { readonly x: number; readonly z: number; readonly radius: number },
    includeFoliage = false,
    avatarOccluders?: readonly CinemaAvatarOccluder[],
    avatarOccluderCount?: number,
    isLandmark = false,
  ): number {
    const opts = curUpdateOpts;
    const cp = Math.cos(testPitch);
    const dx = Math.sin(testYaw) * cp;
    const dy = Math.sin(testPitch);
    const dz = Math.cos(testYaw) * cp;
    const rx = Math.cos(testYaw);
    const rz = -Math.sin(testYaw);
    const bcx = tx + dx * desiredD;
    const bcy = ty + dy * desiredD;
    const bcz = tz + dz * desiredD;
    let best = desiredD;
    const exclCenterR2 = excludeBuilding ? Math.pow(Math.max(1.2, excludeBuilding.radius * 0.55), 2) : 0;
    const exclHitR2 = excludeBuilding ? Math.pow(excludeBuilding.radius * 0.72 + 0.28, 2) : 0;

    if (opts.queryCameraOccludersInBox || opts.getCameraOccluders) {
      let occluders: readonly CameraOccluder[];
      if (opts.queryCameraOccludersInBox) {
        const qMinX = Math.min(tx, bcx) - 1.6;
        const qMaxX = Math.max(tx, bcx) + 1.6;
        const qMinZ = Math.min(tz, bcz) - 1.6;
        const qMaxZ = Math.max(tz, bcz) + 1.6;
        opts.queryCameraOccludersInBox(qMinX, qMinZ, qMaxX, qMaxZ, occCylinderQueryScratch);
        occluders = occCylinderQueryScratch;
      } else {
        occluders = opts.getCameraOccluders!();
      }
      const topDy = desiredD > 0.001 ? (bcy + 0.34 - ty) / desiredD : dy;
      for (let i = 0; i < occluders.length; i += 1) {
        const occ = occluders[i]!;
        if (!includeFoliage && occ.kind === "foliage") continue;
        if (excludeBuilding) {
          const exDx = occ.x - excludeBuilding.x;
          const exDz = occ.z - excludeBuilding.z;
          if (exDx * exDx + exDz * exDz <= exclCenterR2) continue;
        }
        const occBaseY = occ.baseY ?? opts.getGroundHeight(occ.x, occ.z);
        const occMinY = occBaseY + (occ.minY ?? 0);
        const occMaxY = occBaseY + occ.height + 0.42;
        const isTree = occ.kind === "tree";
        const isSolidTall =
          isTree
          || occ.kind === "building"
          || occ.kind === "gate"
          || occ.kind === "wall"
          || (occ.kind !== "foliage" && occ.height >= 2.2);
        const coreR2 = occ.radius * occ.radius * 0.68;
        if (isSolidTall) {
          const lensPad = occ.radius + (isTree ? 0.92 : 0.78);
          const camDx = bcx - occ.x;
          const camDz = bcz - occ.z;
          if (
            camDx * camDx + camDz * camDz < lensPad * lensPad
            && bcy >= occMinY - 0.55
            && bcy <= occMaxY + 0.45
          ) {
            best = Math.min(best, 1.2);
          }
        }
        for (let w = -1; w <= 1; w += 1) {
          const ox = tx + rx * (w * 0.14);
          const oz = tz + rz * (w * 0.14);
          const ex = bcx + rx * (w * 0.60);
          const ez = bcz + rz * (w * 0.60);
          const padR = occ.radius + (isTree ? (w === 0 ? 0.62 : 0.42) : (w === 0 ? 0.44 : 0.24));
          const cleared = computeCylinderSegmentClearance(
            ox,
            ty,
            oz,
            ex - ox,
            ez - oz,
            dy,
            desiredD,
            occ.x,
            occ.z,
            padR,
            coreR2,
            occMinY,
            occMaxY,
            1.2,
            0.42,
            isTree ? 1.08 : 1.0,
          );
          if (cleared < best) best = cleared;
        }
        const topCleared = computeCylinderSegmentClearance(
          tx,
          ty,
          tz,
          bcx - tx,
          bcz - tz,
          topDy,
          desiredD,
          occ.x,
          occ.z,
          occ.radius + (isTree ? 0.56 : 0.42),
          coreR2,
          occMinY,
          occMaxY,
          1.2,
          0.42,
          isTree ? 1.08 : 1.0,
        );
        if (topCleared < best) best = topCleared;
      }
    }

    if (occSourceObjects.length > 0) {
      if (occBoundsDirty) rebuildOccluderCache();
      if (occMeshList.length > 0) {
        occDesiredCam.set(bcx, bcy, bcz);
        occSegmentBox.makeEmpty();
        occSegmentBox.expandByPoint(occDesiredCam);
        occRayOrigin.set(tx, ty, tz);
        occSegmentBox.expandByPoint(occRayOrigin);
        occSegmentBox.expandByScalar(0.85);
        occCandidates.length = 0;
        for (let i = 0; i < occMeshList.length; i += 1) {
          const mesh = occMeshList[i]!;
          if (!mesh.visible) continue;
          const box = occMeshBounds[i];
          if (box && occSegmentBox.intersectsBox(box)) {
            occCandidates.push(mesh);
          }
        }
        if (occCandidates.length > 0) {
          for (let p = 0; p < 4; p += 1) {
            const origLat = p === 1 ? -0.14 : p === 2 ? 0.14 : 0;
            const endLat = p === 1 ? -0.62 : p === 2 ? 0.62 : 0;
            const endLiftY = p === 3 ? 0.34 : 0;
            occRayOrigin.set(tx + rx * origLat, ty, tz + rz * origLat);
            occRayDir.set(bcx + rx * endLat - occRayOrigin.x, bcy + endLiftY - ty, bcz + rz * endLat - occRayOrigin.z);
            const probeLen = occRayDir.length();
            if (probeLen <= 0.3) continue;
            occRayDir.multiplyScalar(1 / probeLen);
            occRaycaster.near = 0.25;
            occRaycaster.far = Math.min(probeLen, best + 0.45);
            occRaycaster.set(occRayOrigin, occRayDir);
            occHits.length = 0;
            occRaycaster.intersectObjects(occCandidates, false, occHits);
            for (let hi = 0; hi < occHits.length; hi += 1) {
              const hit = occHits[hi]!;
              if (excludeBuilding) {
                const hx = hit.point.x - excludeBuilding.x;
                const hz = hit.point.z - excludeBuilding.z;
                if (hx * hx + hz * hz <= exclHitR2) continue;
              }
              best = Math.min(best, Math.max(1.2, hit.distance - 0.44));
              break;
            }
          }
          occHits.length = 0;
          occCandidates.length = 0;
        }
      }
    }
    if (avatarOccluders) {
      const avCount = avatarOccluderCount ?? avatarOccluders.length;
      if (avCount > 0) {
        const avClear = measureAvatarYawClearance(
          testYaw,
          testPitch,
          tx,
          ty,
          tz,
          desiredD,
          avatarOccluders,
          avCount,
          isLandmark,
        );
        if (avClear < best) best = avClear;
      }
    }
    return best;
  }

  function pickClearFocusYaw(
    preferredYaw: number,
    offsets: readonly number[],
    tx: number,
    ty: number,
    tz: number,
    desiredD: number,
    desiredP: number,
    includeFoliage = false,
    avatarOccluders?: readonly CinemaAvatarOccluder[],
    avatarOccluderCount?: number,
    isLandmark = false,
  ): number {
    let bestYaw = preferredYaw;
    let bestClear = -1;
    const clearThreshold = desiredD * 0.90;
    for (let i = 0; i < offsets.length; i += 1) {
      const candYaw = preferredYaw + offsets[i]!;
      let clear = measureYawClearance(
        candYaw,
        desiredP,
        tx,
        ty,
        tz,
        desiredD,
        undefined,
        includeFoliage,
        avatarOccluders,
        avatarOccluderCount,
        isLandmark,
      );
      if (includeFoliage && clear >= clearThreshold) {
        const faceAxisClear = measureYawClearance(candYaw + 0.20, desiredP, tx, ty, tz, desiredD, undefined, true);
        clear = Math.min(clear, faceAxisClear);
      }
      if (clear >= clearThreshold) return candYaw;
      if (clear > bestClear) {
        bestClear = clear;
        bestYaw = candYaw;
      }
    }
    return bestYaw;
  }

  function measureBuildingFrustumClearance(
    candYaw: number,
    desiredD: number,
    desiredP: number,
    tx: number,
    tz: number,
    subjectLat?: number,
  ): number {
    const opts = curUpdateOpts;
    if (!opts.queryCameraOccludersInBox && !opts.getCameraOccluders) return desiredD;
    const horizD = Math.cos(desiredP) * desiredD;
    const hasSubjectLat = typeof subjectLat === "number" && Number.isFinite(subjectLat);
    const sinY = Math.sin(candYaw);
    const cosY = Math.cos(candYaw);
    const camX = tx + sinY * horizD;
    const camZ = tz + cosY * horizD;
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;
    let occluders: readonly CameraOccluder[];
    if (opts.queryCameraOccludersInBox) {
      const pad = horizD * 0.56 + 2.4;
      opts.queryCameraOccludersInBox(
        Math.min(tx, camX) - pad,
        Math.min(tz, camZ) - pad,
        Math.max(tx, camX) + pad,
        Math.max(tz, camZ) + pad,
        occCylinderQueryScratch,
      );
      occluders = occCylinderQueryScratch;
    } else {
      occluders = opts.getCameraOccluders!();
    }
    if (occluders.length === 0) return desiredD;
    let best = desiredD;
    for (let i = 0; i < occluders.length; i += 1) {
      const occ = occluders[i]!;
      if (occ.kind === "foliage" || occ.height < 2.0) continue;
      const vx = occ.x - camX;
      const vz = occ.z - camZ;
      const depth = vx * fwdX + vz * fwdZ;
      if (depth < -occ.radius - 0.6 || depth > horizD + 1.4) continue;
      const lat = vx * rightX + vz * rightZ;
      const halfW = Math.max(1.0, Math.max(0, depth) * 0.52);
      // `subjectLat`(타깃 축 기준 대상의 가로 위치)가 있으면 카메라→대상 시선 원뿔을 대상 쪽으로 기울여 검사한다
      // (드로어 2샷: 대상이 화면 중심이 아니라 드로어 반대편 가시 영역에 있다). 없으면 기존 좌측 편향 창을 쓴다.
      const blocks = hasSubjectLat
        ? Math.abs(lat - subjectLat! * Math.min(1.15, Math.max(0, depth) / Math.max(0.5, horizD))) < halfW * 0.725 + 0.325 + occ.radius
        : lat + occ.radius > -halfW - 0.65 && lat - occ.radius < halfW * 0.45;
      if (blocks) {
        const effectiveDist = Math.max(1.0, depth - occ.radius - 0.5);
        if (effectiveDist < best) best = effectiveDist;
      }
    }
    return best;
  }

  // 지면 높이만으로는 돌출된 암벽을 알 수 없다. 클릭을 확정할 때만 도착 구도에서
  // 제독의 몸통과 양옆, 모자, 발끝까지 실제 보이는 지형과의 교차를 검사한다.
  const landingProbes = [[0, 0.9], [-0.68, 0.9], [0.68, 0.9], [0, 1.7], [0, 0.28]] as const;
  function resolveDiveCameraYaw(landing: ResolvedLanding, raycastGround: GroundRaycast): number {
    const { x, endGy, z, targetCamYaw } = landing;
    const reach = Math.cos(DIVE_LANDING_PITCH) * targetCamDist;
    const eyeY = endGy + 1.12 + Math.sin(DIVE_LANDING_PITCH) * targetCamDist;
    const { origin, direction } = occRaycaster.ray;
    occRaycaster.near = 0.05;
    for (const offset of FOCUS_YAW_OFFSETS_APPROACH) {
      const yaw = normalizeAngle(targetCamYaw + offset);
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      origin.set(x + sin * reach, eyeY, z + cos * reach);
      let clear = true;
      for (const [side, height] of landingProbes) {
        direction.set(x + cos * side, endGy + height, z - sin * side).sub(origin);
        occRaycaster.far = direction.length();
        direction.normalize();
        if (raycastGround(occRaycaster)) {
          clear = false;
          break;
        }
      }
      if (clear) return yaw;
    }
    return targetCamYaw;
  }

  function resolveApproachClearYaw(
    preferredYaw: number,
    endX: number,
    endY: number,
    endZ: number,
    focusX: number,
    focusY: number,
    focusZ: number,
  ): number {
    const checkDist = Math.max(camDist, 9.0);
    const checkPitch = 0.28;
    const clearThreshold = checkDist * 0.90;
    const midX = (endX + focusX) * 0.5;
    const midZ = (endZ + focusZ) * 0.5;
    const midY = Math.max(-0.05, curUpdateOpts.getGroundHeight(midX, midZ)) + 1.12;
    const landingY = Math.max(-0.05, endY) + 1.12;
    let bestYaw = preferredYaw;
    let bestClear = -1;
    for (let i = 0; i < FOCUS_YAW_OFFSETS_APPROACH.length; i += 1) {
      const candYaw = normalizeAngle(preferredYaw + FOCUS_YAW_OFFSETS_APPROACH[i]!);
      const centerClear = measureYawClearance(candYaw, checkPitch, midX, midY, midZ, checkDist, undefined, true);
      const leftMidClear = measureYawClearance(normalizeAngle(candYaw - 0.22), checkPitch, midX, midY, midZ, checkDist, undefined, true);
      const leftEdgeClear = measureYawClearance(normalizeAngle(candYaw - 0.38), checkPitch, midX, midY, midZ, checkDist, undefined, true);
      const rightMidClear = measureYawClearance(normalizeAngle(candYaw + 0.18), checkPitch, midX, midY, midZ, checkDist, undefined, true);
      const playerClear = measureYawClearance(candYaw, checkPitch, endX, landingY, endZ, checkDist, undefined, true);
      const focusClear = measureYawClearance(candYaw, checkPitch, focusX, focusY, focusZ, checkDist, undefined, true);
      const buildingFrustumClear = measureBuildingFrustumClearance(candYaw, checkDist, checkPitch, midX, midZ);
      const clear = Math.min(
        centerClear,
        leftMidClear,
        leftEdgeClear,
        rightMidClear,
        playerClear,
        focusClear,
        buildingFrustumClear,
      );
      if (clear >= clearThreshold) return candYaw;
      if (clear > bestClear) {
        bestClear = clear;
        bestYaw = candYaw;
      }
    }
    return bestYaw;
  }

  /**
   * 드로어 2샷 구도 좌우 부호: 사령관이 드로어에서 먼 쪽, 제독이 드로어 쪽 어깨 너머 전경에 서게 한다.
   * 좌측 드로어(NDC ≥ 0, 미측정 포함)는 +1(사령관 화면 오른쪽), 오른쪽 드로어(NDC < 0)는 -1(기준선 구도).
   */
  function drawerSideSign(): 1 | -1 {
    return drawerScreenCenterNdc < 0 ? -1 : 1;
  }

  /**
   * 드로어 2샷 타깃의 카메라 우측 벡터 방향 오프셋(world unit, 부호 포함).
   * 2샷 중점이 화면 NDC `drawerScreenCenterNdc`에 오도록 타깃을 반대로 민다(양수 = 타깃 오른쪽 = 대상이 화면 왼쪽).
   */
  function drawerLateralShift(dist: number): number {
    return -drawerScreenCenterNdc * Math.max(0, dist) * drawerViewHalfWidthPerDist;
  }

  /**
   * 드로어 2샷 투영 맞춤: 카메라 yaw·pitch·거리(스프링암 보정 후 실제 거리)가 정해졌을 때
   * 사령관·제독 몸 전체(반폭 포함)가 가시 영역 [드로어 경계 + 여백, 화면 오른쪽 끝 − 여백] 안에 투영되도록
   * 타깃 가로 이동(`shift`, 카메라 우측 벡터 방향)과 필요한 화면 반폭 계수(`k` = tan(fov/2)·aspect)를 구한다.
   *
   * 타깃을 가로로 Δ 밀면 카메라도 Δ 함께 움직이므로 각 점의 화면 NDC = (lat0 − Δ) / (depth · k)다.
   * 모든 점 j에 대해 L ≤ NDC ≤ R ⇔ max_j(lat0_j − R·depth_j·k) ≤ Δ ≤ min_j(lat0_j − L·depth_j·k).
   * 구간이 비면(근접 거리에서 2샷 폭 > 가시 폭) k를 최소한으로 키운다(FOV 확대 = 화면상 축소). 결과는 `drawerFitScratch`.
   */
  function solveDrawerTwoShotFit(
    yaw: number,
    pitch: number,
    dist: number,
    midX: number,
    midY: number,
    midZ: number,
    actorX: number,
    actorY: number,
    actorZ: number,
    playerX: number,
    playerY: number,
    playerZ: number,
    includePlayer: boolean,
  ): typeof drawerFitScratch {
    const out = drawerFitScratch;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);
    const d = Math.max(0.5, dist);
    // 가로 이동 전 카메라(2샷 중점 기준)와 시선 축
    const camX = midX + sy * cp * d;
    const camY = midY + sp * d;
    const camZ = midZ + cy * cp * d;
    const fwdX = -sy * cp;
    const fwdY = -sp;
    const fwdZ = -cy * cp;
    const rightX = cy;
    const rightZ = -sy;
    const leftDrawer = drawerScreenCenterNdc >= 0;
    const drawerEdgeNdc = leftDrawer
      ? (drawerScreenCenterNdc > 0 ? 2 * drawerScreenCenterNdc - 1 : -1)
      : (2 * drawerScreenCenterNdc + 1);
    const visibleSpanNdc = leftDrawer ? Math.max(0.16, 1 - drawerEdgeNdc) : Math.max(0.16, drawerEdgeNdc + 1);
    const marginNdc = Math.min(DRAWER_FIT_MARGIN_NDC, Math.max(0.02, visibleSpanNdc * 0.12));
    const bandL = leftDrawer
      ? Math.min(1 - marginNdc - 0.12, drawerEdgeNdc + marginNdc)
      : -1 + marginNdc;
    const bandR = leftDrawer
      ? 1 - marginNdc
      : Math.max(bandL + 0.12, drawerEdgeNdc - marginNdc);
    const k0 = drawerBaseHalfWidthPerDist;
    // 몸 모서리 점: 사령관·제독 각각 아래(허리)·위(꼭대기) 높이의 좌·우 (lat0, depth, radius).
    // 피치가 있으면 같은 몸이라도 높이마다 깊이가 달라 가로 투영이 달라지므로 위아래 모두 넣는다.
    // 사령관 점이 항상 앞쪽(0~3)에 온다(맞춤 불가 시 사령관·경계 우선 보장에 쓴다).
    let n = pushDrawerFitPoint(0, actorX - camX, actorY - DRAWER_FIT_ACTOR_BELOW - camY, actorZ - camZ, fwdX, fwdY, fwdZ, rightX, rightZ, DRAWER_FIT_ACTOR_RADIUS);
    n = pushDrawerFitPoint(n, actorX - camX, actorY + DRAWER_FIT_ACTOR_ABOVE - camY, actorZ - camZ, fwdX, fwdY, fwdZ, rightX, rightZ, DRAWER_FIT_ACTOR_RADIUS);
    const actorPointCount = n;
    if (includePlayer) {
      n = pushDrawerFitPoint(n, playerX - camX, playerY - DRAWER_FIT_PLAYER_BELOW - camY, playerZ - camZ, fwdX, fwdY, fwdZ, rightX, rightZ, DRAWER_FIT_PLAYER_RADIUS);
      n = pushDrawerFitPoint(n, playerX - camX, playerY + DRAWER_FIT_PLAYER_ABOVE - camY, playerZ - camZ, fwdX, fwdY, fwdZ, rightX, rightZ, DRAWER_FIT_PLAYER_RADIUS);
    }
    const expectedPoints = includePlayer ? 4 : 2;
    const lats = DRAWER_FIT_LATS;
    const depths = DRAWER_FIT_DEPTHS;
    const radii = DRAWER_FIT_RADII;
    if (n === 0) {
      out.shift = drawerLateralShift(d);
      out.k = k0;
      out.feasible = false;
      return out;
    }
    // 원기둥 실루엣 투영 보정: 중심 (lat, depth)에서 반경 r인 원기둥이 NDC 선 B를 넘지 않으려면
    // (lat − Δ) − B·k·depth ≥ r·√(1 + (B·k)²) (좌경계) / ≤ −r·√(1 + (B·k)²) (우경계).
    const kMax = Math.tan((DRAWER_MAX_FIT_FOV * Math.PI) / 360) * drawerAspect;
    // 필요한 최소 k: 모든 (i, j) 쌍에서 (lat_i + r_i·secR) − (lat_j − r_j·secL) ≤ k · (R·depth_i − L·depth_j).
    // secL/secR은 실제 k가 커질수록 커지므로 고정점 수렴(Δk ≤ 1e-7, 최대 12회)까지 반복해 kReq를 구한다.
    let kReq = k0;
    let feasible = n === expectedPoints;
    // 세로: 카메라가 바짝 당겨져 가까운 제독이 거대해지면 화면 아래로 잘린다. 몸 위아래 끝이 세로 NDC 안에 오도록 k 하한을 더한다
    // (세로 반폭 계수 = k / aspect, 가로 이동과 무관). 카메라 up = right × forward = (−sy·sp, cp, −cy·sp).
    {
      const upX = -sy * sp;
      const upY = cp;
      const upZ = -cy * sp;
      kReq = Math.max(
        kReq,
        drawerVerticalNeed(actorX - camX, actorY - DRAWER_FIT_ACTOR_BELOW - camY, actorZ - camZ, fwdX, fwdY, fwdZ, upX, upY, upZ),
        drawerVerticalNeed(actorX - camX, actorY + DRAWER_FIT_ACTOR_ABOVE - camY, actorZ - camZ, fwdX, fwdY, fwdZ, upX, upY, upZ),
      );
      if (includePlayer) {
        kReq = Math.max(
          kReq,
          drawerVerticalNeed(playerX - camX, playerY - DRAWER_FIT_PLAYER_BELOW - camY, playerZ - camZ, fwdX, fwdY, fwdZ, upX, upY, upZ),
          drawerVerticalNeed(playerX - camX, playerY + DRAWER_FIT_PLAYER_ABOVE - camY, playerZ - camZ, fwdX, fwdY, fwdZ, upX, upY, upZ),
        );
      }
    }
    for (let iter = 0; iter < 12; iter += 1) {
      const kPrev = kReq;
      const kEst = Math.min(kMax, kReq);
      const secL = Math.hypot(1, bandL * kEst);
      const secR = Math.hypot(1, bandR * kEst);
      for (let i = 0; i < n; i += 1) {
        const rightEdgeI = lats[i]! + radii[i]! * secR;
        for (let j = 0; j < n; j += 1) {
          const leftEdgeJ = lats[j]! - radii[j]! * secL;
          const du = rightEdgeI - leftEdgeJ;
          if (du <= 0) continue;
          const denom = bandR * depths[i]! - bandL * depths[j]!;
          if (denom <= 1e-4) {
            feasible = false;
            continue;
          }
          const kNeed = du / denom;
          if (kNeed > kReq) kReq = kNeed;
        }
      }
      if (kReq - kPrev <= 1e-7 || kReq > kMax) break;
    }
    if (kReq > kMax) {
      kReq = kMax;
      feasible = false;
    }
    const secLFinal = Math.hypot(1, bandL * kReq);
    const secRFinal = Math.hypot(1, bandR * kReq);
    let lo = Number.NEGATIVE_INFINITY;
    let hi = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i += 1) {
      const lowBound = lats[i]! + radii[i]! * secRFinal - bandR * depths[i]! * kReq;
      const highBound = lats[i]! - radii[i]! * secLFinal - bandL * depths[i]! * kReq;
      if (lowBound > lo) lo = lowBound;
      if (highBound < hi) hi = highBound;
    }
    // 구간 가운데: 양쪽 여백을 고르게 남긴다.
    let shift = (lo + hi) * 0.5;
    const fits = feasible && lo <= hi + 1e-6;
    if (!fits) {
      // FOV 상한으로도 기본 여백 안에 다 들어가지 않으면, 뷰포트 반대쪽 여백을 최소화(0.015)해서라도
      // 드로어 경계(hardBandL/R) 안쪽으로 제독·사령관이 침범하지 않도록 먼저 보장한다.
      const hardBandL = leftDrawer
        ? (drawerScreenCenterNdc > 0 ? Math.min(0.96, drawerEdgeNdc + 0.015) : -0.985)
        : -0.985;
      const hardBandR = leftDrawer
        ? 0.985
        : Math.max(-0.96, drawerEdgeNdc - 0.015);
      const secHardL = Math.hypot(1, hardBandL * kReq);
      const secHardR = Math.hypot(1, hardBandR * kReq);
      let allHardLo = Number.NEGATIVE_INFINITY;
      let allHardHi = Number.POSITIVE_INFINITY;
      for (let i = 0; i < n; i += 1) {
        allHardLo = Math.max(allHardLo, lats[i]! + radii[i]! * secHardR - hardBandR * depths[i]! * kReq);
        allHardHi = Math.min(allHardHi, lats[i]! - radii[i]! * secHardL - hardBandL * depths[i]! * kReq);
      }
      if (allHardLo <= allHardHi + 1e-6) {
        shift = Math.max(allHardLo, Math.min(allHardHi, shift));
      } else if (actorPointCount > 0) {
        let actorHardLo = Number.NEGATIVE_INFINITY;
        let actorHardHi = Number.POSITIVE_INFINITY;
        for (let i = 0; i < actorPointCount; i += 1) {
          actorHardLo = Math.max(actorHardLo, lats[i]! + radii[i]! * secHardR - hardBandR * depths[i]! * kReq);
          actorHardHi = Math.min(actorHardHi, lats[i]! - radii[i]! * secHardL - hardBandL * depths[i]! * kReq);
        }
        // 드로어 경계 쪽을 최우선으로 밀어 제독 침범을 최소화하되 사령관은 가시 영역에 남긴다.
        // 사령관 단독 구간이 비는 초근접에서도 뷰포트 반대쪽 끝까지 최대한 밀어 제독 공간을 확보한다.
        const drawerTarget = leftDrawer ? allHardHi : allHardLo;
        shift = actorHardLo <= actorHardHi
          ? Math.max(actorHardLo, Math.min(actorHardHi, drawerTarget))
          : (leftDrawer ? actorHardLo : actorHardHi);
      }
    }
    out.shift = shift;
    out.k = kReq;
    out.feasible = fits;
    return out;
  }

  /** 세로 맞춤에 필요한 k 하한: 점이 세로 NDC ±(1 − 여백) 안에 오려면 k ≥ aspect·|up| / ((1 − 여백)·depth). */
  function drawerVerticalNeed(
    vx: number,
    vy: number,
    vz: number,
    fwdX: number,
    fwdY: number,
    fwdZ: number,
    upX: number,
    upY: number,
    upZ: number,
  ): number {
    const depth = vx * fwdX + vy * fwdY + vz * fwdZ;
    if (depth < 0.6) return 0;
    const up = vx * upX + vy * upY + vz * upZ;
    return (drawerAspect * Math.abs(up)) / ((1 - DRAWER_FIT_MARGIN_V_NDC) * depth);
  }

  /** 투영 맞춤 중심점(반경 포함)을 `DRAWER_FIT_LATS/DEPTHS/RADII[n]`에 기록하고 다음 인덱스를 돌려준다(0-GC). */
  function pushDrawerFitPoint(
    n: number,
    vx: number,
    vy: number,
    vz: number,
    fwdX: number,
    fwdY: number,
    fwdZ: number,
    rightX: number,
    rightZ: number,
    radius: number,
  ): number {
    const depth = vx * fwdX + vy * fwdY + vz * fwdZ;
    if (depth < 0.6) return n;
    const lat = vx * rightX + vz * rightZ;
    DRAWER_FIT_LATS[n] = lat;
    DRAWER_FIT_DEPTHS[n] = depth;
    DRAWER_FIT_RADII[n] = radius;
    return n + 1;
  }

  /** 투영 맞춤에 필요한 FOV(°). */
  function drawerFovForK(k: number): number {
    return (Math.atan(k / Math.max(0.2, drawerAspect)) * 360) / Math.PI;
  }

  /**
   * 제독이 카메라와 사령관 사이에 서서 사령관을 가리는지: 사령관 깊이에서 본 두 몸의 화면 가로 간격(world unit).
   * 제독이 사령관보다 카메라에 가깝지 않으면 가림이 없으므로 `Infinity`.
   */
  function measureAdmiralOverActorSeparation(
    camX: number,
    camZ: number,
    candYaw: number,
    focusX: number,
    focusZ: number,
    playerX: number,
    playerZ: number,
  ): number {
    const fwdX = -Math.sin(candYaw);
    const fwdZ = -Math.cos(candYaw);
    const rightX = Math.cos(candYaw);
    const rightZ = -Math.sin(candYaw);
    const aDepth = (focusX - camX) * fwdX + (focusZ - camZ) * fwdZ;
    const pDepth = (playerX - camX) * fwdX + (playerZ - camZ) * fwdZ;
    if (aDepth <= 0.4 || pDepth <= 0.4 || pDepth >= aDepth - 0.25) return Number.POSITIVE_INFINITY;
    const aLat = (focusX - camX) * rightX + (focusZ - camZ) * rightZ;
    const pLat = (playerX - camX) * rightX + (playerZ - camZ) * rightZ;
    return Math.abs(aLat / aDepth - pLat / pDepth) * aDepth;
  }

  /** 사령관 얼굴이 제독 몸·모자에 가리지 않는 최소 화면 가로 간격(사령관 깊이 기준 world unit). */
  const DRAWER_ADMIRAL_ACTOR_MIN_SEPARATION = 1.1;

  /**
   * 드로어 2샷 스프링암 차폐 거리: 좌측 드로어 뒤로 민 가짜 타깃(`cameraTarget`)이 아닌
   * 실제 가시 대상 중점(`baseX, baseY, baseZ`)에서 카메라 위치(`camX, camY, camZ`)까지의
   * 정적 차폐와 카메라 렌즈 내부 침범을 검사해 `desiredD` 척도로 돌려준다.
   */
  function measureDrawerSpringArmClearance(
    baseX: number,
    baseY: number,
    baseZ: number,
    camX: number,
    camY: number,
    camZ: number,
    desiredD: number,
  ): number {
    const rdx = camX - baseX;
    const rdy = camY - baseY;
    const rdz = camZ - baseZ;
    const rDist = Math.hypot(rdx, rdy, rdz);
    if (rDist <= 0.4) return desiredD;
    const rYaw = Math.atan2(rdx, rdz);
    const rPitch = Math.asin(Math.max(-0.98, Math.min(0.98, rdy / rDist)));
    const clear = measureYawClearance(rYaw, rPitch, baseX, baseY, baseZ, rDist, undefined, false);
    return Math.max(MIN_SPRING_ARM_DIST, Math.min(desiredD, (clear / rDist) * desiredD));
  }

  function measureDrawerActorClearance(
    candYaw: number,
    desiredD: number,
    desiredP: number,
    latShift: number,
    midX: number,
    midY: number,
    midZ: number,
    focusX: number,
    focusY: number,
    focusZ: number,
    playerX: number,
    playerZ: number,
    includePlayer = true,
  ): number {
    const shiftedTx = midX + Math.cos(candYaw) * latShift;
    const shiftedTz = midZ - Math.sin(candYaw) * latShift;
    // 대상은 타깃 축에서 `-latShift`만큼 옆(드로어 반대편 가시 영역)에 놓이므로 건물 프러스텀 창을 그쪽으로 기울인다.
    const buildingFrustumClear = measureBuildingFrustumClearance(
      candYaw,
      desiredD,
      desiredP,
      shiftedTx,
      shiftedTz,
      -latShift,
    );
    const cp = Math.cos(desiredP);
    const camX = shiftedTx + Math.sin(candYaw) * cp * desiredD;
    const camY = midY + Math.sin(desiredP) * desiredD;
    const camZ = shiftedTz + Math.cos(candYaw) * cp * desiredD;
    // 대상(2샷 중점·사령관·제독)에서 실제 카메라 위치까지의 시선 차폐를 거리 정규화해 잰다.
    const subjectRayClear = (fx: number, fy: number, fz: number): number => {
      const rdx = camX - fx;
      const rdy = camY - fy;
      const rdz = camZ - fz;
      const rDist = Math.hypot(rdx, rdy, rdz);
      if (rDist <= 0.4) return desiredD;
      const rYaw = Math.atan2(rdx, rdz);
      const rPitch = Math.asin(Math.max(-0.98, Math.min(0.98, rdy / rDist)));
      // 정적 차폐(건물·수목·이젤 등 foliage 포함) + 주변 액터(인접 사령관·지휘관·동행) 실린더를 함께 검사한다.
      const clear = measureYawClearance(
        rYaw,
        rPitch,
        fx,
        fy,
        fz,
        rDist,
        undefined,
        true,
        drawerAvatarOccluders,
        drawerAvatarOccluderCount,
      );
      return (clear / rDist) * desiredD;
    };
    const midRayClear = subjectRayClear(midX, midY, midZ);
    const actorRayClear = subjectRayClear(focusX, focusY, focusZ);
    const playerRayClear = includePlayer ? subjectRayClear(playerX, midY - 0.15, playerZ) : desiredD;
    // 사령관 몸 아래쪽(얼굴보다 0.6m 낮은 몸통)도 앞에 선 다른 액터에 반쯤 가리지 않는지 본다.
    // 낮은 울타리 등 정적 소품까지 넣으면 좋은 후보가 과하게 탈락하므로 액터 실린더만 검사한다.
    let actorBodyClear = desiredD;
    if (drawerAvatarOccluders && drawerAvatarOccluderCount > 0) {
      const bodyY = focusY - 0.6;
      const bdx = camX - focusX;
      const bdy = camY - bodyY;
      const bdz = camZ - focusZ;
      const bDist = Math.hypot(bdx, bdy, bdz);
      if (bDist > 0.4) {
        const bClear = measureAvatarYawClearance(
          Math.atan2(bdx, bdz),
          Math.asin(Math.max(-0.98, Math.min(0.98, bdy / bDist))),
          focusX,
          bodyY,
          focusZ,
          bDist,
          drawerAvatarOccluders,
          drawerAvatarOccluderCount,
          false,
        );
        actorBodyClear = (bClear / bDist) * desiredD;
      }
    }
    // 제독이 카메라-사령관 시선 위에 서면(대화 축 근방 yaw) 간격 비율만큼 여유를 깎아 3/4 구도 후보가 이기게 한다.
    const admiralSep = measureAdmiralOverActorSeparation(camX, camZ, candYaw, focusX, focusZ, playerX, playerZ);
    const admiralClear = admiralSep >= DRAWER_ADMIRAL_ACTOR_MIN_SEPARATION
      ? desiredD
      : desiredD * 0.5 * (admiralSep / DRAWER_ADMIRAL_ACTOR_MIN_SEPARATION);
    return Math.min(buildingFrustumClear, midRayClear, actorRayClear, playerRayClear, actorBodyClear, admiralClear);
  }

  /**
   * 드로어 2샷 카메라 yaw·거리·피치 해석.
   * 2샷을 드로어 반대편 가시 영역으로 미는 가로 이동(`drawerLateralShift`)은 카메라→대상 시선을 `atan2(shift, 수평거리)`만큼 돌린다
   * (1280폭 좌측 드로어에서 약 0.4rad). 후보는 "2샷 중점→카메라" 구도 각도로 정한 뒤 이 회전을 빼서 카메라 yaw로 바꾼다.
   * 그래야 대상이 화면 어디에 놓이든 사령관이 카메라를 보는 각도(어깨 너머 3/4)가 유지된다.
   * - `isNear`: `anchorYaw` = 대화 축(사령관→제독) yaw, 후보 = `DRAWER_TWO_SHOT_COMPOSITION_OFFSETS × drawerSideSign()`.
   * - 아니면: `anchorYaw` = 현재 카메라 yaw(오프셋 0이 현재 구도 유지), 후보 = `FOCUS_YAW_OFFSETS_DIALOGUE`.
   */
  function resolveDrawerTwoShotView(
    midX: number,
    midY: number,
    midZ: number,
    anchorYaw: number,
    isNear: boolean,
    focusX: number,
    focusY: number,
    focusZ: number,
    playerX: number,
    playerZ: number,
  ): { readonly yaw: number; readonly dist: number; readonly pitch: number } {
    let bestYaw = anchorYaw;
    let bestDist = 7.4;
    let bestPitch = 0.38;
    let bestScore = -1;
    // 얼굴 방향 계층별(0 정면/3/4 · 1 옆모습 · 2 뒤통수) 최선 후보.
    // 두 몸이 드로어 오른쪽에 온전히 들어오는(`bothFit`) 후보 계층을 먼저 채택해,
    // 제독이 드로어 뒤로 잘리는 정면 후보가 온전한 옆모습·상단 후보를 밀어내지 않게 한다.
    const fitTierYaw = DRAWER_FIT_TIER_YAW;
    const fitTierDist = DRAWER_FIT_TIER_DIST;
    const fitTierPitch = DRAWER_FIT_TIER_PITCH;
    const fitTierScore = DRAWER_FIT_TIER_SCORE;
    fitTierScore.fill(-1);
    const tierYaw = DRAWER_TIER_YAW;
    const tierDist = DRAWER_TIER_DIST;
    const tierPitch = DRAWER_TIER_PITCH;
    const tierScore = DRAWER_TIER_SCORE;
    tierScore.fill(-1);
    const sideSign = drawerSideSign();
    const offsets: readonly number[] = isNear ? DRAWER_TWO_SHOT_COMPOSITION_OFFSETS : FOCUS_YAW_OFFSETS_DIALOGUE;
    for (let pi = 0; pi < DRAWER_VIEW_PASSES.length; pi += 1) {
      const [passDist, passPitch] = DRAWER_VIEW_PASSES[pi]!;
      const clearThreshold = passDist * 0.90;
      const centerShift = drawerLateralShift(passDist);
      // 가로 이동이 만드는 카메라→대상 시선 회전(구도 yaw = 카메라 yaw + swing)
      const swing = Math.atan2(centerShift, Math.max(0.5, passDist * Math.cos(passPitch)));
      const compositionBase = isNear ? anchorYaw : anchorYaw + swing;
      if (pi === 0) bestYaw = normalizeAngle(compositionBase + (isNear ? offsets[0]! * sideSign : 0) - swing);
      for (let oi = 0; oi < offsets.length; oi += 1) {
        const offset = isNear ? offsets[oi]! * sideSign : offsets[oi]!;
        const candYaw = normalizeAngle(compositionBase + offset - swing);
        // 1) 후보 거리에서 두 몸이 가시 영역에 다 들어오는 가로 이동·FOV를 투영으로 구한다.
        let fit = solveDrawerTwoShotFit(
          candYaw,
          passPitch,
          passDist,
          midX,
          midY,
          midZ,
          focusX,
          focusY - 0.2,
          focusZ,
          playerX,
          midY - 0.2,
          playerZ,
          isNear,
        );
        // 2) 런타임 드로어 스프링암과 같은 기준(대상 중점→카메라 정적 차폐 + 렌즈 가드, foliage 제외)으로
        //    실제로 닿는 거리를 잰다. 당겨질 후보는 그 거리에서 다시 맞추고 새 카메라 위치까지 1회 재확인한다.
        const cp0 = Math.cos(passPitch);
        const sp0 = Math.sin(passPitch);
        const sy0 = Math.sin(candYaw);
        const cy0 = Math.cos(candYaw);
        const reachTx = midX + cy0 * fit.shift;
        const reachTz = midZ - sy0 * fit.shift;
        let reach = measureDrawerSpringArmClearance(
          midX,
          midY,
          midZ,
          reachTx + sy0 * cp0 * passDist,
          midY + sp0 * passDist,
          reachTz + cy0 * cp0 * passDist,
          passDist,
        );
        if (reach < passDist - 0.3 && cp0 > 0) {
          fit = solveDrawerTwoShotFit(
            candYaw,
            passPitch,
            reach,
            midX,
            midY,
            midZ,
            focusX,
            focusY - 0.2,
            focusZ,
            playerX,
            midY - 0.2,
            playerZ,
            isNear,
          );
          const reachTx2 = midX + cy0 * fit.shift;
          const reachTz2 = midZ - sy0 * fit.shift;
          const reach2 = measureDrawerSpringArmClearance(
            midX,
            midY,
            midZ,
            reachTx2 + sy0 * cp0 * reach,
            midY + sp0 * reach,
            reachTz2 + cy0 * cp0 * reach,
            reach,
          );
          if (reach2 < reach - 0.25) {
            reach = reach2;
            fit = solveDrawerTwoShotFit(
              candYaw,
              passPitch,
              reach,
              midX,
              midY,
              midZ,
              focusX,
              focusY - 0.2,
              focusZ,
              playerX,
              midY - 0.2,
              playerZ,
              isNear,
            );
          }
        }
        const latShift = fit.shift;
        const bothFit = fit.feasible;
        // 두 몸이 다 들어오지 않는(제독이 드로어 뒤로 밀리는) 후보는 강하게, 화면을 크게 넓혀야 하는 후보는 비율만큼 감점한다.
        const fitPenalty = !bothFit
          ? 0.35
          : fit.k > drawerBaseHalfWidthPerDist * 1.12
            ? drawerBaseHalfWidthPerDist / fit.k
            : 1.0;
        const clear = Math.min(
          reach,
          measureDrawerActorClearance(
            candYaw,
            reach,
            passPitch,
            latShift,
            midX,
            midY,
            midZ,
            focusX,
            focusY,
            focusZ,
            playerX,
            playerZ,
            isNear,
          ),
        );
        // 얼굴 방향 계층: 가까운 2샷에서 사령관 정면/3/4(|구도각| ≤ 1.15)를 옆모습(≤ 1.65, ×0.55)·뒤통수(×0.25)가
        // 점수로 이기지 못하게 한다(안뜰에서 정면 후보가 다소 막혀도 뒤통수 통로 후보가 선택되지 않도록).
        const absOffset = Math.abs(offset);
        const facingTier = isNear
          ? (absOffset <= 1.15 ? 0 : absOffset <= 1.65 ? 1 : 2)
          : (absOffset > 1.9 ? 2 : 0);
        const facingPenalty = facingTier === 0 ? 1.0 : facingTier === 1 ? 0.55 : 0.25;
        if (clear >= clearThreshold && facingTier === 0 && fitPenalty === 1.0 && bothFit) {
          return { yaw: candYaw, dist: passDist, pitch: passPitch };
        }
        // `bothFit`을 검증한 실제 스프링암 도달 거리(`reach`)를 그대로 목표 거리로 써 런타임에 더 가깝게 줄어들어 잘리는 것을 막는다.
        const candDist = reach;
        // 계층 안 순위: 시선 여유 × 맞춤 감점. 시선이 거리의 60% 이상 열려야 계층 대표로 인정한다.
        if (clear >= reach * 0.6) {
          const tierCandScore = clear * fitPenalty;
          if (bothFit && tierCandScore > fitTierScore[facingTier]!) {
            fitTierScore[facingTier] = tierCandScore;
            fitTierYaw[facingTier] = candYaw;
            fitTierDist[facingTier] = candDist;
            fitTierPitch[facingTier] = passPitch;
          }
          if (tierCandScore > tierScore[facingTier]!) {
            tierScore[facingTier] = tierCandScore;
            tierYaw[facingTier] = candYaw;
            tierDist[facingTier] = candDist;
            tierPitch[facingTier] = passPitch;
          }
        }
        const score = clear * facingPenalty * fitPenalty;
        if (score > bestScore) {
          bestScore = score;
          bestYaw = candYaw;
          bestDist = candDist;
          bestPitch = passPitch;
        }
      }
    }
    for (let t = 0; t < 3; t += 1) {
      if (fitTierScore[t]! >= 0) {
        return { yaw: fitTierYaw[t]!, dist: fitTierDist[t]!, pitch: fitTierPitch[t]! };
      }
    }
    for (let t = 0; t < 3; t += 1) {
      if (tierScore[t]! >= 0) {
        return { yaw: tierYaw[t]!, dist: tierDist[t]!, pitch: tierPitch[t]! };
      }
    }
    return { yaw: bestYaw, dist: bestDist, pitch: bestPitch };
  }

  function pickCinemaTargetYaw(
    ct: CinemaCameraTarget,
    fallbackPreferred: number,
    avOcc: readonly CinemaAvatarOccluder[] | undefined,
    avOccCount: number,
    isLandmark: boolean,
  ): number {
    if (!isLandmark && ct.frontYaw !== undefined && Number.isFinite(ct.frontYaw)) {
      const clearThreshold = ct.dist * 0.90;
      const frontCand = pickClearFocusYaw(
        ct.frontYaw,
        CINEMA_FRONT_YAW_OFFSETS,
        ct.x,
        ct.y,
        ct.z,
        ct.dist,
        ct.pitch,
        false,
        avOcc,
        avOccCount,
        false,
      );
      const frontClear = measureYawClearance(
        frontCand,
        ct.pitch,
        ct.x,
        ct.y,
        ct.z,
        ct.dist,
        undefined,
        false,
        avOcc,
        avOccCount,
        false,
      );
      if (frontClear >= clearThreshold) {
        return frontCand;
      }
      const sideCand = pickClearFocusYaw(
        ct.frontYaw,
        CINEMA_FALLBACK_YAW_OFFSETS,
        ct.x,
        ct.y,
        ct.z,
        ct.dist,
        ct.pitch,
        false,
        avOcc,
        avOccCount,
        false,
      );
      const sideClear = measureYawClearance(
        sideCand,
        ct.pitch,
        ct.x,
        ct.y,
        ct.z,
        ct.dist,
        undefined,
        false,
        avOcc,
        avOccCount,
        false,
      );
      return sideClear > frontClear + ct.dist * 0.08 ? sideCand : frontCand;
    }
    return pickClearFocusYaw(
      fallbackPreferred,
      CINEMA_YAW_OFFSETS,
      ct.x,
      ct.y,
      ct.z,
      ct.dist,
      ct.pitch,
      false,
      avOcc,
      avOccCount,
      isLandmark,
    );
  }

  function solveClearWarpCamera(
    baseYaw: number,
    basePitch: number,
    baseDist: number,
    gateYaw: number | null,
    tx: number,
    ty: number,
    tz: number,
  ): { readonly yaw: number; readonly pitch: number; readonly dist: number } {
    const warpCandidates = gateYaw !== null ? WARP_CANDIDATES_GATE : WARP_CANDIDATES_OPEN;
    let bestYaw = baseYaw;
    let bestPitch = basePitch;
    let bestDist = baseDist;
    let bestScore = -1;
    for (let ci = 0; ci < warpCandidates.length; ci += 1) {
      const [dYaw, dPitch, distScale] = warpCandidates[ci]!;
      const candYaw = normalizeAngle(baseYaw + dYaw);
      const candPitch = Math.min(0.76, basePitch + dPitch);
      const candDist = Math.max(6.2, baseDist * distScale);
      const clearGoal = candDist * 0.90;
      const inGateCone = gateYaw !== null && Math.abs(normalizeAngle(candYaw - gateYaw)) < 0.65;
      const clear = measureYawClearance(candYaw, candPitch, tx, ty, tz, candDist, undefined, true);
      if (!inGateCone && clear >= clearGoal) {
        return { yaw: candYaw, pitch: candPitch, dist: candDist };
      }
      const score = (clear / candDist) * (inGateCone ? 0.45 : 1.0) * (0.85 + 0.15 * distScale);
      if (score > bestScore) {
        bestScore = score;
        bestYaw = candYaw;
        bestPitch = candPitch;
        bestDist = candDist;
      }
    }
    return { yaw: bestYaw, pitch: bestPitch, dist: bestDist };
  }

  // 마을 텔레포트·유성 착지 시 석문 기둥 뒤 회피 및 광장 정면 카메라 보정용 힌트 캐시
  let villageHints: readonly LandingVillageHint[] = [];

  function normalizeAngle(angle: number): number {
    let a = angle;
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  /** 동작 줄이기에서 시점 각도·거리·기울기 전환 폭을 일정 비율과 상한 안으로 제한한다. */
  function dampAngleToward(current: number, target: number, factor: number, maxDelta: number): number {
    const diff = normalizeAngle(target - current);
    const step = Math.max(-maxDelta, Math.min(maxDelta, diff * factor));
    return normalizeAngle(current + step);
  }

  function dampValueToward(current: number, target: number, factor: number, maxDelta: number): number {
    const diff = target - current;
    const step = Math.max(-maxDelta, Math.min(maxDelta, diff * factor));
    return current + step;
  }

  function rebuildOccluderCache(): void {
    occMeshList.length = 0;
    occTraverseStack.length = 0;
    for (let i = 0; i < occSourceObjects.length; i += 1) {
      const root = occSourceObjects[i]!;
      root.updateWorldMatrix(true, true);
      occTraverseStack.push(root);
      while (occTraverseStack.length > 0) {
        const node = occTraverseStack.pop()!;
        if (!node.visible) continue;
        if (node instanceof InstancedMesh) {
          if (node.count > 0 && node.geometry) {
            node.computeBoundingBox();
            if (node.boundingBox && !node.boundingBox.isEmpty()) {
              const idx = occMeshList.length;
              occMeshList.push(node);
              let box = occMeshBounds[idx];
              if (!box) {
                box = new Box3();
                occMeshBounds[idx] = box;
              }
              box.copy(node.boundingBox).applyMatrix4(node.matrixWorld);
            }
          }
        } else if (node instanceof Mesh && node.geometry) {
          if (!node.geometry.boundingBox) {
            node.geometry.computeBoundingBox();
          }
          if (node.geometry.boundingBox && !node.geometry.boundingBox.isEmpty()) {
            const idx = occMeshList.length;
            occMeshList.push(node);
            let box = occMeshBounds[idx];
            if (!box) {
              box = new Box3();
              occMeshBounds[idx] = box;
            }
            box.copy(node.geometry.boundingBox).applyMatrix4(node.matrixWorld);
          }
        }
        const children = node.children;
        for (let ci = 0; ci < children.length; ci += 1) {
          occTraverseStack.push(children[ci]!);
        }
      }
    }
    occBoundsDirty = false;
  }

  function findContainingVillage(x: number, z: number): LandingVillageHint | null {
    let best: LandingVillageHint | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < villageHints.length; i += 1) {
      const v = villageHints[i]!;
      const d = Math.hypot(x - v.x, z - v.z);
      if (d <= v.radius + 2.4 && d < bestDist) {
        bestDist = d;
        best = v;
      }
    }
    return best;
  }

  function resolveLandingTarget(
    x: number,
    z: number,
    mode: "teleport" | "dive",
    getGroundHeight: (gx: number, gz: number) => number,
    resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number },
    options?: LandingTargetOptions,
  ): ResolvedLanding {
    const village = findContainingVillage(x, z);
    let fromX = x;
    let fromZ = z;
    let desiredX = x;
    let desiredZ = z;
    let lookX = options?.lookAtX;
    let lookZ = options?.lookAtZ;
    let orbitX = x;
    let orbitZ = z;

    if (options?.exactLanding) {
      if (village && lookX === undefined && lookZ === undefined) {
        lookX = village.x;
        lookZ = village.z;
      }
    } else if (village) {
      const gateCos = Math.cos(village.gateAngle);
      const gateSin = Math.sin(village.gateAngle);
      // 사령관 NPC(1.15m) 앞쪽이자 석문 기둥(radius - 0.25m) 안쪽의 탁 트인 광장 진입 지점
      const entryDist = Math.max(2.35, Math.min(village.radius - 2.65, village.radius * 0.42));
      const idealPlazaX = village.x + gateCos * entryDist;
      const idealPlazaZ = village.z + gateSin * entryDist;
      const gateX = village.x + gateCos * (village.radius - 0.25);
      const gateZ = village.z + gateSin * (village.radius - 0.25);

      const relX = x - village.x;
      const relZ = z - village.z;
      const distCenter = Math.hypot(relX, relZ);
      const dotAlongGate = relX * gateCos + relZ * gateSin;
      const perpDist = Math.abs(-relX * gateSin + relZ * gateCos);
      const distToGate = Math.hypot(x - gateX, z - gateZ);

      fromX = village.x;
      fromZ = village.z;

      if (mode === "teleport") {
        // 마을 중심 또는 정문 진입축 지정 → 석문 기둥 뒤를 피한 광장 정면 진입점으로 보정
        if (distCenter < 1.85 || (dotAlongGate > 0 && perpDist < 2.35) || distToGate < 2.8) {
          desiredX = idealPlazaX;
          desiredZ = idealPlazaZ;
          if (lookX === undefined && lookZ === undefined) {
            lookX = village.x;
            lookZ = village.z;
          }
          orbitX = village.x;
          orbitZ = village.z;
        } else {
          // 마을 내부 개별 구역 건물로 이동 → 건물 정면이 바라보는 마을 중심 방향으로 한 걸음 앞 광장에 착지
          const toCenterX = village.x - x;
          const toCenterZ = village.z - z;
          const dCenter = Math.hypot(toCenterX, toCenterZ) || 1;
          const step = Math.min(2.6, dCenter * 0.55);
          desiredX = x + (toCenterX / dCenter) * step;
          desiredZ = z + (toCenterZ / dCenter) * step;
          if (lookX === undefined && lookZ === undefined) {
            lookX = x;
            lookZ = z;
          }
        }
      } else {
        // 유성 급강하 착지: 석문 기둥·외곽 담장 바로 뒤를 클릭한 경우 안쪽 탁 트인 광장 진입 지점으로 보정
        if (distToGate < 2.8 || distCenter > village.radius - 2.0) {
          desiredX = idealPlazaX;
          desiredZ = idealPlazaZ;
        } else {
          desiredX = x;
          desiredZ = z;
        }
        if (lookX === undefined && lookZ === undefined) {
          lookX = village.x;
          lookZ = village.z;
        }
        orbitX = village.x;
        orbitZ = village.z;
      }
    } else if (mode === "teleport") {
      // 중앙 길드 광장 인근(원점 반경 9m 이내): 길드 회관 남쪽 앞마당에서 정면(-Z) 바라보도록 배치
      if (NAVAL_BASE_ENABLED && x === PLAZA.warp.x && z === PLAZA.warp.z) {
        lookX ??= PLAZA.entrance.x;
        lookZ ??= PLAZA.entrance.z;
      } else if (!NAVAL_BASE_ENABLED && Math.hypot(x, z) < 9.0) {
        desiredX = x;
        desiredZ = z + 3.0;
        if (lookX === undefined && lookZ === undefined) {
          lookX = x;
          lookZ = z;
        }
      } else {
        // 마을 힌트 미동기화 폴백: Z+3.0 맹목 오프셋 금지(석문 뒤 착지 방지), 원점 바깥쪽(마을 내부 방향)을 정면으로 정렬
        desiredX = x;
        desiredZ = z;
      }
    }

    const safe = resolveMovement(fromX, fromZ, desiredX, desiredZ, 0.55);
    const rawEndGy = getGroundHeight(safe.x, safe.z);
    const endGy = Number.isFinite(rawEndGy) ? Math.max(0.05, rawEndGy) : 0.44;

    let faceYaw: number;
    if (lookX !== undefined && lookZ !== undefined && Math.hypot(lookX - safe.x, lookZ - safe.z) > 0.35) {
      faceYaw = Math.atan2(lookX - safe.x, lookZ - safe.z);
    } else if (village) {
      // 마을 중심 정중앙에 착지한 경우 정문 반대편(랜드마크 정면)을 바라보도록 정렬
      faceYaw = Math.atan2(-Math.cos(village.gateAngle), -Math.sin(village.gateAngle));
    } else if (mode === "teleport" && Math.hypot(safe.x, safe.z) >= 9.0) {
      faceYaw = Math.atan2(safe.x, safe.z);
    } else {
      const dx = safe.x - player.x;
      const dz = safe.z - player.z;
      faceYaw = Math.hypot(dx, dz) > 0.25 ? Math.atan2(dx, dz) : player.yaw;
    }

    const targetCamYaw = normalizeAngle(faceYaw + Math.PI);
    return {
      x: safe.x,
      z: safe.z,
      endGy,
      faceYaw,
      targetCamYaw,
      orbitX,
      orbitZ,
    };
  }

  function beginMeteorDiveTo(
    safeX: number,
    safeZ: number,
    endGy: number,
    faceYaw: number,
    targetCamYaw = normalizeAngle(faceYaw + Math.PI),
    clearCheckTarget?: { readonly x: number; readonly y: number; readonly z: number },
  ): void {
    const startX = player.x;
    const startY = player.y;
    const startZ = player.z;
    const dist = Math.hypot(safeX - startX, safeZ - startZ);
    const fromSky = player.flightAlt > 1.5 || overviewMode;
    const arcBoost = fromSky
      ? 2.4
      : Math.min(14.5, Math.max(7.2, dist * 0.34));
    const dropY = Math.max(0, startY - endGy);
    const duration = fromSky
      ? Math.max(0.56, Math.min(1.35, 0.62 + dist * 0.004 + Math.max(0, dropY - 18) * 0.007))
      : Math.max(0.52, Math.min(0.78, 0.58 + dist * 0.0045));

    districtFocus = null;
    overviewMode = false;
    clearActiveSeatInternal(false);
    clearActiveRideInternal(false);
    activeCameraOverride = null;
    pendingLandDive = false;
    autoLandingCamYaw = null;
    pendingApproachClear = null;
    skyBoostBurstTimer = 0;
    player.takeoffPhase = "none";
    player.takeoffProgress = 0;
    player.heroLandTimer = 0;
    player.barrelRollTimer = 0;
    player.flying = false;
    player.diving = true;
    player.boosting = false;
    player.walking = false;
    player.sprinting = false;
    player.onGround = false;
    player.vx = 0;
    player.vz = 0;
    player.vy = 0;
    player.campfireSitSec = 0;
    jumpedFromGround = false;

    diveState = {
      startX,
      startY,
      startZ,
      endX: safeX,
      endY: endGy,
      endZ: safeZ,
      arcBoost,
      duration,
      elapsed: 0,
      faceYaw,
      targetCamYaw,
      fromSky,
      ...(clearCheckTarget ? { clearCheckTarget, clearChecked: false } : {}),
    };
    pendingDiveCue = true;
  }

  function clearActiveSeatInternal(
    restorePos: boolean,
    walkableOverride?: (x: number, z: number, radius?: number) => boolean,
    groundHeightOverride?: (x: number, z: number) => number,
  ): boolean {
    const prevSeat = activeSeat;
    const prevReturn = seatReturnPos;
    if (!prevSeat && !sittingAtCampfire) return false;
    activeSeat = null;
    seatReturnPos = null;
    sittingAtCampfire = false;
    player.campfireSitSec = 0;

    if (restorePos && prevSeat) {
      const checkWalkable = walkableOverride ?? lastIsWalkableFn;
      const sampleGround = groundHeightOverride ?? lastGetGroundHeightFn;
      const hasExplicitExit =
        prevSeat.exitX !== undefined
        && prevSeat.exitZ !== undefined
        && Number.isFinite(prevSeat.exitX)
        && Number.isFinite(prevSeat.exitZ);
      const explicitWalkable =
        hasExplicitExit && (!checkWalkable || checkWalkable(prevSeat.exitX!, prevSeat.exitZ!));
      if (explicitWalkable) {
        player.x = prevSeat.exitX!;
        player.z = prevSeat.exitZ!;
      } else if (prevReturn !== null && (!checkWalkable || checkWalkable(prevReturn.x, prevReturn.z))) {
        player.x = prevReturn.x;
        player.z = prevReturn.z;
      } else if (prevReturn !== null && checkWalkable && !checkWalkable(player.x, player.z)) {
        player.x = prevReturn.x;
        player.z = prevReturn.z;
      }
      if (sampleGround) {
        player.y = Math.max(-0.05, sampleGround(player.x, player.z));
      }
      player.vx = 0;
      player.vz = 0;
      player.vy = 0;
      player.moveSpeed = 0;
      player.onGround = true;
    }

    lastOnSeatChangeFn?.(null);
    return true;
  }

  function clearActiveRideInternal(
    restorePos: boolean,
    walkableOverride?: (x: number, z: number, radius?: number) => boolean,
    groundHeightOverride?: (x: number, z: number) => number,
  ): string | null {
    const prevRide = activeRide;
    const prevReturn = rideReturnPos;
    if (!prevRide) return null;
    activeRide = null;
    activeRidePose = null;
    rideReturnPos = null;
    rideElapsed = 0;
    if (lastRideBannerKo !== null || lastRideBannerEn !== null) {
      lastRideBannerKo = null;
      lastRideBannerEn = null;
      lastOnRideBannerTextChangeFn?.(null);
    }
    player.flightRoll = 0;
    player.flightPitch = 0;

    const dismount = prevRide.onDismount?.() ?? null;
    if (restorePos) {
      const checkWalkable = walkableOverride ?? lastIsWalkableFn;
      const sampleGround = groundHeightOverride ?? lastGetGroundHeightFn;
      const dismountWalkable =
        dismount !== null
        && Number.isFinite(dismount.x)
        && Number.isFinite(dismount.z)
        && (!checkWalkable || checkWalkable(dismount.x, dismount.z));
      if (dismountWalkable) {
        player.x = dismount!.x;
        player.z = dismount!.z;
        if (dismount!.yaw !== undefined && Number.isFinite(dismount!.yaw)) {
          player.yaw = dismount!.yaw;
        }
      } else if (prevReturn !== null) {
        player.x = prevReturn.x;
        player.z = prevReturn.z;
      }
      if (sampleGround) {
        player.y = Math.max(-0.05, sampleGround(player.x, player.z));
      }
      player.vx = 0;
      player.vz = 0;
      player.vy = 0;
      player.moveSpeed = 0;
      player.walking = false;
      player.sprinting = false;
      player.flying = false;
      player.onGround = true;
    }

    lastOnRideExitFn?.(prevRide.id);
    return prevRide.id;
  }

  function enterSeatInternal(
    seat: WorldSeatSpec,
    walkableOverride?: (x: number, z: number, radius?: number) => boolean,
    groundHeightOverride?: (x: number, z: number) => number,
  ): void {
    if (walkableOverride) lastIsWalkableFn = walkableOverride;
    if (groundHeightOverride) lastGetGroundHeightFn = groundHeightOverride;
    clearActiveRideInternal(true, walkableOverride, groundHeightOverride);
    const checkWalkable = walkableOverride ?? lastIsWalkableFn;
    if (activeSeat === null) {
      if (!checkWalkable || checkWalkable(player.x, player.z)) {
        seatReturnPos = { x: player.x, z: player.z };
      }
    }
    activeSeat = seat;
    sittingAtCampfire = seat.id === CAMPFIRE_SEAT_ID;
    player.campfireSitSec = 0;
    districtFocus = null;
    pondFocus = null;
    overviewMode = false;
    diveState = null;
    pendingLandDive = false;
    autoLandingCamYaw = null;
    autoWarpCam = null;
    spawnViewGuard = null;
    panelCamSnapshot = null;
    panelCamRestore = null;
    skyBoostBurstTimer = 0;
    player.flying = false;
    player.diving = false;
    player.boosting = false;
    player.flightAlt = 0;
    player.flightRoll = 0;
    player.flightPitch = 0;
    player.x = seat.x;
    player.z = seat.z;
    const sampleGround = groundHeightOverride ?? lastGetGroundHeightFn;
    if (sampleGround) {
      player.y = sampleGround(seat.x, seat.z) + (seat.yOffset ?? 0);
    }
    player.vx = 0;
    player.vz = 0;
    player.vy = 0;
    player.playerJumpY = 0;
    player.jumpVel = 0;
    player.landSquash = 0;
    player.moveSpeed = 0;
    player.walking = false;
    player.sprinting = false;
    player.onGround = true;
    jumpedFromGround = false;
    player.yaw = Math.atan2(seat.faceX - seat.x, seat.faceZ - seat.z);
    if (seat.camera?.initialYaw !== undefined && Number.isFinite(seat.camera.initialYaw)) {
      camYaw = seat.camera.initialYaw;
    }
    lastOnSeatChangeFn?.(seat);
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (inputSuspended) return;
    if (event.metaKey || event.ctrlKey || event.altKey) {
      // macOS에서는 Meta 조합 중 keyup이 누락되어 이동 키가 고착될 수 있으므로 수정자 입력 시 눌린 키를 즉시 비운다.
      if (event.key === "Meta" || event.key === "Control" || event.metaKey || event.ctrlKey) {
        keys.clear();
      }
      return;
    }
    if (event.isComposing || event.keyCode === 229) return;
    if (isEditableTarget(event.target)) return;
    if (prevLifecycle !== "open" || lastInputLocked) return;
    if (isInteractiveDialogTarget(event.target)) return;
    if (event.target instanceof HTMLElement && !event.target.closest(".the-world-root") && event.target !== document.body && event.target !== document.documentElement) {
      return;
    }
    keys.add(event.code);
    if (event.code === "Space") {
      event.preventDefault();
    }
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (inputSuspended) {
      keys.clear();
      return;
    }
    if (event.key === "Meta" || event.key === "Control") {
      keys.clear();
      return;
    }
    keys.delete(event.code);
  };
  const onBlur = () => {
    keys.clear();
  };
  const onVisibilityChange = () => {
    if (document.hidden) {
      keys.clear();
    }
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  document.addEventListener("visibilitychange", onVisibilityChange);

  return {
    player,
    cameraTarget,
    setSuspended(suspended) {
      inputSuspended = suspended;
      if (suspended) {
        keys.clear();
        clearActiveSeatInternal(true);
        clearActiveRideInternal(true);
        activeCameraOverride = null;
      }
    },
    setCameraOccluders(objects) {
      occSourceObjects.length = 0;
      for (let i = 0; i < objects.length; i += 1) {
        const obj = objects[i];
        if (obj) occSourceObjects.push(obj);
      }
      occMeshList.length = 0;
      occCandidates.length = 0;
      occHits.length = 0;
      occBoundsDirty = occSourceObjects.length > 0;
      occCacheVersion += 1;
      lastSpringArmValid = false;
      if (autoWarpCam && !autoWarpCam.exactWarp) {
        autoWarpCam.clearChecked = false;
      }
      if (spawnViewGuard) {
        spawnViewGuard.needsRecheck = true;
      }
    },
    setVillageHints(villages) {
      villageHints = villages;
      if (spawnViewGuard || (autoWarpCam && !autoWarpCam.exactWarp)) {
        for (let vi = 0; vi < villages.length; vi += 1) {
          const vh = villages[vi]!;
          if (Math.hypot(player.x - vh.x, player.z - vh.z) <= vh.radius + 7.5) {
            const tier = vh.overallTier ?? 1;
            const nextDist = tier >= 4 || vh.radius >= 9.5 ? 14.8 : tier >= 2 ? 12.4 : 10.8;
            const nextPitch = tier >= 4 || vh.radius >= 9.5 ? 0.50 : tier >= 2 ? 0.43 : 0.36;
            if (spawnViewGuard && (nextDist > spawnViewGuard.baseDist + 0.1 || nextPitch > spawnViewGuard.basePitch + 0.01)) {
              spawnViewGuard.baseDist = Math.max(spawnViewGuard.baseDist, nextDist);
              spawnViewGuard.basePitch = Math.max(spawnViewGuard.basePitch, nextPitch);
              spawnViewGuard.needsRecheck = true;
            }
            if (autoWarpCam && !autoWarpCam.exactWarp && (nextDist > autoWarpCam.baseDist + 0.1 || nextPitch > autoWarpCam.basePitch + 0.01)) {
              autoWarpCam.baseDist = Math.max(autoWarpCam.baseDist, nextDist);
              autoWarpCam.basePitch = Math.max(autoWarpCam.basePitch, nextPitch);
              autoWarpCam.clearChecked = false;
            }
            break;
          }
        }
      }
    },
    resolveDiveTarget(x, z, getGroundHeight, resolveMovement, options) {
      return resolveLandingTarget(x, z, "dive", getGroundHeight, resolveMovement, options);
    },
    startMeteorDive(landing, getGroundHeight, raycastGround) {
      autoWarpCam = null;
      spawnViewGuard = null;
      panelCamSnapshot = null;
      panelCamRestore = null;
      pondFocus = null;
      const yaw = raycastGround ? resolveDiveCameraYaw(landing, raycastGround) : landing.targetCamYaw;
      beginMeteorDiveTo(landing.x, landing.z, landing.endGy, landing.faceYaw, yaw);
      orbitAnchor.set(
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, landing.orbitX)),
        Math.max(0.5, getGroundHeight(landing.orbitX, landing.orbitZ)) + 0.8,
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, landing.orbitZ)),
      );
    },
    teleportTo(x, z, getGroundHeight, resolveMovement, options) {
      pondFocus = null;
      panelCamSnapshot = null;
      panelCamRestore = null;
      const landing = resolveLandingTarget(x, z, "teleport", getGroundHeight, resolveMovement, options);
      const dist = Math.hypot(landing.x - player.x, landing.z - player.z);
      // 빠른 이동 도착 카메라: 마을 규모(Tier 4~5 대성채 포함)에 맞춰 성채 첨탑·전경이 잘리지 않고
      // 나무 정문/석문 지붕·기둥이 카메라와 캐릭터 사이를 가리지 않는 개방된 3/4 구도로 정렬
      const yawOffset = options?.camYawOffset ?? 0.22;
      let warpCamYaw = normalizeAngle(landing.targetCamYaw + yawOffset);
      let warpDist = options?.camDist ?? Math.max(targetCamDist, 10.8);
      let warpPitch = options?.camPitch ?? 0.36;
      let warpGateYaw: number | null = null;
      if (options?.camDist === undefined && options?.camPitch === undefined) {
        for (let vi = 0; vi < villageHints.length; vi += 1) {
          const vh = villageHints[vi]!;
          if (Math.hypot(landing.x - vh.x, landing.z - vh.z) <= vh.radius + 7.5) {
            warpGateYaw = Math.atan2(Math.cos(vh.gateAngle), Math.sin(vh.gateAngle));
            if (Math.abs(normalizeAngle(warpCamYaw - warpGateYaw)) < 0.72) {
              warpCamYaw = normalizeAngle(warpGateYaw + 0.84);
            }
            const tier = vh.overallTier ?? 1;
            if (tier >= 4 || vh.radius >= 9.5) {
              warpDist = Math.max(targetCamDist, 14.8);
              warpPitch = 0.50;
            } else if (tier >= 2) {
              warpDist = Math.max(targetCamDist, 12.4);
              warpPitch = 0.43;
            }
            break;
          }
        }
      }
      const snapCam = options?.snapCamera === true;
      const reduceMotion = options?.reducedMotion === true || mediaReducedMotion || lastReducedMotion;
      const exactWarp =
        options?.exactLanding === true
        && (options?.camDist !== undefined || options?.camPitch !== undefined);
      if (!snapCam && reduceMotion && !exactWarp) {
        // 동작 줄이기에서는 마을 이동 시 카메라 회전·줌·피치 전환 폭을 좁혀 방향 감각을 유지한다.
        warpCamYaw = dampAngleToward(camYaw, warpCamYaw, 0.30, 0.42);
        warpDist = Math.max(6.4, Math.min(16.0, dampValueToward(camDist, warpDist, 0.40, 2.4)));
        warpPitch = Math.max(0.20, Math.min(0.56, dampValueToward(camPitch, warpPitch, 0.40, 0.12)));
      }
      autoWarpCam = {
        baseYaw: warpCamYaw,
        basePitch: warpPitch,
        baseDist: warpDist,
        yaw: warpCamYaw,
        pitch: warpPitch,
        dist: warpDist,
        timer: 1.65,
        clearChecked: exactWarp,
        gateYaw: warpGateYaw,
        snapOnClear: snapCam,
        exactWarp,
      };
      spawnViewGuard = exactWarp
        ? null
        : {
            baseYaw: warpCamYaw,
            basePitch: warpPitch,
            baseDist: warpDist,
            gateYaw: warpGateYaw,
            remainingSec: 8.5,
            openElapsedSec: 0,
            recheckCooldown: 0,
            needsRecheck: true,
            snapOnClear: snapCam,
          };
      let startedDive = false;
      if (!snapCam && !reduceMotion && (overviewMode || player.flying || player.diving || player.flightAlt > 1.5 || dist > 3.5)) {
        beginMeteorDiveTo(landing.x, landing.z, landing.endGy, landing.faceYaw, warpCamYaw);
        startedDive = true;
      } else {
        districtFocus = null;
        overviewMode = false;
        clearActiveSeatInternal(false);
        clearActiveRideInternal(false);
        activeCameraOverride = null;
        diveState = null;
        pendingLandDive = false;
        skyBoostBurstTimer = 0;
        player.flying = false;
        player.diving = false;
        player.boosting = false;
        player.flightAlt = 0;
        player.flightRoll = 0;
        player.flightPitch = 0;
        player.x = landing.x;
        player.z = landing.z;
        player.vx = 0;
        player.vz = 0;
        player.y = snapCam ? landing.endGy : landing.endGy + 0.35;
        player.vy = 0;
        player.playerJumpY = 0;
        player.jumpVel = 0;
        player.landSquash = 0;
        player.moveSpeed = 0;
        player.campfireSitSec = 0;
        jumpedFromGround = false;
        player.yaw = landing.faceYaw;
        autoLandingCamYaw = warpCamYaw;
        pendingApproachClear = null;
        snapSpringArmOnNextFrame = true;
        if (snapCam) {
          cameraTarget.set(landing.x, Math.max(-0.05, landing.endGy) + 1.12, landing.z);
          snapCameraTargetOnNextFrame = true;
          camYaw = warpCamYaw;
          camPitch = warpPitch;
          targetCamDist = warpDist;
          camDist = warpDist;
          smoothedEffDist = warpDist;
          smoothedEffPitch = warpPitch;
          springArmDist = warpDist;
        }
      }
      orbitAnchor.set(
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, landing.orbitX)),
        Math.max(0.5, getGroundHeight(landing.orbitX, landing.orbitZ)) + 0.8,
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, landing.orbitZ)),
      );
      return startedDive;
    },
    approachPoint(targetX, targetZ, getGroundHeight, resolveMovement, options) {
      const dx = player.x - targetX;
      const dz = player.z - targetZ;
      const d = Math.hypot(dx, dz);
      const baseAngle = d > 0.25 ? Math.atan2(dx, dz) : 0;
      const computeSpotBuildingMargin = (sx: number, sz: number, angle: number): number => {
        if (cachedCameraOccluders.length === 0) return 99;
        const sinA = Math.sin(angle);
        const cosA = Math.cos(angle);
        const leftSin = Math.sin(angle - 0.30);
        const leftCos = Math.cos(angle - 0.30);
        const rightSin = Math.sin(angle + 0.22);
        const rightCos = Math.cos(angle + 0.22);
        let minMargin = 99;
        for (let i = 0; i < cachedCameraOccluders.length; i += 1) {
          const occ = cachedCameraOccluders[i]!;
          if (occ.kind === "foliage" || occ.height < 2.0) continue;
          const spotMargin = Math.hypot(sx - occ.x, sz - occ.z) - occ.radius;
          if (spotMargin < minMargin) minMargin = spotMargin;
          const b1Margin = Math.hypot(sx + sinA * 3.2 - occ.x, sz + cosA * 3.2 - occ.z) - occ.radius;
          if (b1Margin < minMargin) minMargin = b1Margin;
          const b2Margin = Math.hypot(sx + sinA * 6.2 - occ.x, sz + cosA * 6.2 - occ.z) - occ.radius;
          if (b2Margin < minMargin) minMargin = b2Margin;
          const l1Margin = Math.hypot(sx + leftSin * 4.2 - occ.x, sz + leftCos * 4.2 - occ.z) - occ.radius;
          if (l1Margin < minMargin) minMargin = l1Margin;
          const r1Margin = Math.hypot(sx + rightSin * 4.2 - occ.x, sz + rightCos * 4.2 - occ.z) - occ.radius;
          if (r1Margin < minMargin) minMargin = r1Margin;
        }
        return minMargin;
      };
      let safe = resolveMovement(
        targetX,
        targetZ,
        targetX + Math.sin(baseAngle) * 2.15,
        targetZ + Math.cos(baseAngle) * 2.15,
        0.52,
      );
      let bestSpotScore = -Infinity;
      for (let i = 0; i < APPROACH_SPOT_OFFSETS.length; i += 1) {
        const candAngle = baseAngle + APPROACH_SPOT_OFFSETS[i]!;
        const candDesiredX = targetX + Math.sin(candAngle) * 2.15;
        const candDesiredZ = targetZ + Math.cos(candAngle) * 2.15;
        const cand = resolveMovement(targetX, targetZ, candDesiredX, candDesiredZ, 0.52);
        const pushback = Math.hypot(cand.x - candDesiredX, cand.z - candDesiredZ);
        const actorDist = Math.hypot(cand.x - targetX, cand.z - targetZ);
        const blocked = pushback > 0.35 || actorDist < 1.55;
        const wallMargin = computeSpotBuildingMargin(cand.x, cand.z, candAngle);
        if (!blocked && wallMargin >= 2.15) {
          safe = cand;
          break;
        }
        const score = (blocked ? -10 : 0) + Math.min(wallMargin, 3.0) - Math.abs(APPROACH_SPOT_OFFSETS[i]!) * 0.08;
        if (score > bestSpotScore) {
          bestSpotScore = score;
          safe = cand;
        }
      }
      const endGy = Math.max(0.05, getGroundHeight(safe.x, safe.z));
      const faceYaw = Math.atan2(targetX - safe.x, targetZ - safe.z);
      const reduceMotion = options?.reducedMotion === true || mediaReducedMotion;
      const shouldDive =
        options?.animate === true
        && !reduceMotion
        && (overviewMode || player.flying || player.diving || player.flightAlt > 1.5 || d > 3.5);

      const preferredCamYaw = normalizeAngle(faceYaw + Math.PI);
      const focusTargetY = Math.max(0.05, getGroundHeight(targetX, targetZ)) + 1.12;
      if (shouldDive) {
        autoWarpCam = null;
        panelCamSnapshot = null;
        panelCamRestore = null;
        pondFocus = null;
        autoDialogueYaw = null;
        prevFocusFraming = "none";
        prevFocusActorX = Number.NaN;
        prevFocusActorZ = Number.NaN;
        beginMeteorDiveTo(safe.x, safe.z, endGy, faceYaw, preferredCamYaw, {
          x: targetX,
          y: focusTargetY,
          z: targetZ,
        });
        orbitAnchor.set(
          Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, targetX)),
          Math.max(0.5, getGroundHeight(targetX, targetZ)) + 0.9,
          Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, targetZ)),
        );
        return true;
      }

      districtFocus = null;
      overviewMode = false;
      clearActiveSeatInternal(false);
      clearActiveRideInternal(false);
      activeCameraOverride = null;
      diveState = null;
      pendingLandDive = false;
      autoLandingCamYaw = null;
      pendingApproachClear = {
        endX: safe.x,
        endY: endGy,
        endZ: safe.z,
        focusX: targetX,
        focusY: focusTargetY,
        focusZ: targetZ,
        preferredYaw: preferredCamYaw,
      };
      autoWarpCam = null;
      panelCamRestore = null;
      autoDialogueYaw = null;
      prevFocusFraming = "none";
      prevFocusActorX = Number.NaN;
      prevFocusActorZ = Number.NaN;
      snapSpringArmOnNextFrame = true;
      skyBoostBurstTimer = 0;
      player.flying = false;
      player.diving = false;
      player.boosting = false;
      player.flightAlt = 0;
      player.flightRoll = 0;
      player.flightPitch = 0;
      player.x = safe.x;
      player.z = safe.z;
      player.vx = 0;
      player.vz = 0;
      player.y = endGy + 0.15;
      player.vy = 0;
      player.playerJumpY = 0;
      player.jumpVel = 0;
      player.landSquash = 0;
      player.moveSpeed = 0;
      player.campfireSitSec = 0;
      jumpedFromGround = false;
      player.yaw = faceYaw;
      orbitAnchor.set(
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, targetX)),
        Math.max(0.5, getGroundHeight(targetX, targetZ)) + 0.9,
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, targetZ)),
      );
      return false;
    },
    focusOrbitOn(x, z, getGroundHeight) {
      orbitAnchor.set(
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, x)),
        Math.max(0.5, getGroundHeight(x, z)) + 0.9,
        Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, z)),
      );
    },
    focusDistrict(x, z, radius, getGroundHeight, options) {
      if (diveState) {
        player.x = diveState.endX;
        player.z = diveState.endZ;
        player.y = diveState.endY + 0.15;
        player.yaw = diveState.faceYaw;
        diveState = null;
      }
      overviewMode = false;
      clearActiveSeatInternal(true);
      clearActiveRideInternal(true);
      pondFocus = null;
      pendingLandDive = false;
      autoLandingCamYaw = null;
      pendingApproachClear = null;
      autoWarpCam = null;
      autoDialogueYaw = null;
      customizerFaceTargetYaw = null;
      panelCamSnapshot = null;
      panelCamRestore = null;
      player.flying = false;
      player.diving = false;
      player.boosting = false;
      player.takeoffPhase = "none";
      const clampedX = Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, x));
      const clampedZ = Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, z));
      const gy = Math.max(0.25, getGroundHeight(clampedX, clampedZ));
      const tier = options?.tier ?? 2;
      const bodyHeightY =
        tier === 0 ? 0.75
          : tier === 1 ? 1.05
            : tier === 2 ? 1.45
              : tier === 3 ? 1.85
                : tier === 4 ? 2.35
                  : 2.75;
      const minDist = tier >= 4 ? 14.5 : tier >= 3 ? 13.0 : 11.5;
      const targetDist = Math.max(minDist, Math.min(20.5, radius * 4.6 + (tier >= 4 ? 1.8 : 0)));
      const targetPitch = tier >= 4 ? 0.46 : 0.48;
      const preferredYaw =
        options?.rotationY !== undefined && Number.isFinite(options.rotationY)
          ? normalizeAngle(options.rotationY + 0.28)
          : null;
      if (Math.hypot(cameraTarget.x - clampedX, cameraTarget.z - clampedZ) > 12) {
        snapSpringArmOnNextFrame = true;
      }
      districtFocus = {
        x: clampedX,
        y: gy + bodyHeightY,
        z: clampedZ,
        radius: Math.max(1.5, radius),
        dist: targetDist,
        pitch: targetPitch,
        preferredYaw,
        autoYaw: null,
        clearChecked: false,
      };
      orbitAnchor.set(clampedX, gy + bodyHeightY, clampedZ);
    },
    clearDistrictFocus() {
      districtFocus = null;
    },
    setOverviewMode(enabled, options) {
      if (enabled === overviewMode) return;
      overviewMode = enabled;
      if (enabled) {
        const reduceMotion = options?.reducedMotion === true || mediaReducedMotion || lastReducedMotion;
        districtFocus = null;
        pondFocus = null;
        clearActiveSeatInternal(true);
        clearActiveRideInternal(true);
        activeCameraOverride = null;
        diveState = null;
        pendingLandDive = false;
        autoLandingCamYaw = null;
        autoWarpCam = null;
        spawnViewGuard = null;
        panelCamSnapshot = null;
        panelCamRestore = null;
        skyBoostBurstTimer = 0;
        chaseManualOrbitTimer = 0;
        chaseDist = reduceMotion
          ? Math.max(7.2, Math.min(14.5, dampValueToward(smoothedEffDist, 8.4, 0.35, 2.2)))
          : 8.4;
        chasePitch = reduceMotion
          ? Math.max(0.18, Math.min(0.48, dampValueToward(smoothedEffPitch, 0.22, 0.35, 0.10)))
          : 0.22;
        const takeoffRise = reduceMotion ? FLIGHT_REDUCED_MOTION_ALT : FLIGHT_TARGET_ALT;
        takeoffTargetWorldY = Math.min(FLIGHT_MAX_WORLD_ALT, player.y + takeoffRise);
        flightCruiseWorldY = takeoffTargetWorldY;
        flightBaseWorldY = takeoffTargetWorldY;
        flightVertVel = 0;
        prevAltInput = 0;
        belowCruiseFloor = false;
        player.diving = false;
        player.flying = true;
        player.boosting = false;
        player.walking = false;
        player.vx = 0;
        player.vz = 0;
        player.moveSpeed = 0;
        player.flightAlt = 0;
        player.flightRoll = 0;
        player.flightPitch = 0;
        player.heroLandTimer = 0;
        player.barrelRollTimer = 0;
        bankRollSmoothed = 0;
        player.takeoffPhase = "charge";
        player.takeoffProgress = 0;
        takeoffElapsed = 0;
        // 2단계 상승 종료 시 제독 등 뒤 에이스 추격 시점으로 부드럽게 정렬
        takeoffStartCamYaw = player.yaw + Math.PI;
        takeoffFrontCamYaw = player.yaw + 0.28;
        pendingChargeCue = true;
        pendingTakeoffCue = true;
      } else if (player.takeoffPhase === "charge") {
        // 지상 충전 중 취소 시 깔끔하게 지상 복귀
        skyBoostBurstTimer = 0;
        player.takeoffPhase = "none";
        player.takeoffProgress = 0;
        player.flying = false;
        player.onGround = true;
      } else if (player.flying || player.flightAlt > 1.2) {
        // 비행/상승 중 F/Esc 종료 시 현재 위치 바로 아래 안전한 지면으로 부드러운 유성 급강하 착지 예약
        skyBoostBurstTimer = 0;
        player.takeoffPhase = "none";
        player.takeoffProgress = 0;
        pendingLandDive = true;
      }
    },
    isOverviewMode() {
      return overviewMode;
    },
    triggerSkyBoostBurst(durationSec = 1.8) {
      skyBoostBurstTimer = Math.max(skyBoostBurstTimer, Math.max(0.3, durationSec));
    },
    isSprinting() {
      return (player.sprinting && player.walking) || player.boosting;
    },
    hasActiveMovementInput() {
      if (
        player.walking
        || player.moveSpeed > 0.08
        || !player.onGround
        || player.playerJumpY > 0.05
        || player.flying
        || player.diving
        || player.takeoffPhase !== "none"
        || diveState !== null
      ) {
        return true;
      }
      if (inputSuspended || lastInputLocked) return false;
      return (
        keys.has("KeyW")
        || keys.has("KeyA")
        || keys.has("KeyS")
        || keys.has("KeyD")
        || keys.has("ArrowUp")
        || keys.has("ArrowDown")
        || keys.has("ArrowLeft")
        || keys.has("ArrowRight")
        || keys.has("Space")
      );
    },
    setCampfireSit(sitting) {
      if (sitting) {
        if (activeSeat?.id === CAMPFIRE_SEAT_ID) return;
        enterSeatInternal(CAMPFIRE_SEAT_SPEC);
      } else if (activeSeat?.id === CAMPFIRE_SEAT_ID || sittingAtCampfire) {
        clearActiveSeatInternal(true);
      }
    },
    isSittingAtCampfire() {
      return sittingAtCampfire;
    },
    setSeat(seat, options) {
      if (!seat) {
        clearActiveSeatInternal(true, options?.isWalkable, options?.getGroundHeight);
        return;
      }
      enterSeatInternal(seat, options?.isWalkable, options?.getGroundHeight);
    },
    getActiveSeat() {
      return activeSeat;
    },
    isSitting() {
      return activeSeat !== null || sittingAtCampfire;
    },
    startRide(ride, options) {
      if (options?.isWalkable) lastIsWalkableFn = options.isWalkable;
      if (options?.getGroundHeight) lastGetGroundHeightFn = options.getGroundHeight;
      clearActiveSeatInternal(true, options?.isWalkable, options?.getGroundHeight);
      if (activeRide) {
        clearActiveRideInternal(true, options?.isWalkable, options?.getGroundHeight);
      }
      const checkWalkable = options?.isWalkable ?? lastIsWalkableFn;
      if (!checkWalkable || checkWalkable(player.x, player.z)) {
        rideReturnPos = { x: player.x, z: player.z };
      } else {
        rideReturnPos = { x: player.x, z: player.z };
      }
      activeRide = ride;
      activeRidePose = null;
      rideElapsed = 0;
      districtFocus = null;
      pondFocus = null;
      overviewMode = false;
      diveState = null;
      pendingLandDive = false;
      autoLandingCamYaw = null;
      autoWarpCam = null;
      spawnViewGuard = null;
      panelCamSnapshot = null;
      panelCamRestore = null;
      skyBoostBurstTimer = 0;
      player.flying = false;
      player.diving = false;
      player.boosting = false;
      player.flightAlt = 0;
      player.playerJumpY = 0;
      player.jumpVel = 0;
      player.walking = false;
      player.sprinting = false;
      player.onGround = true;
      return true;
    },
    stopRide(options) {
      clearActiveRideInternal(true, options?.isWalkable, options?.getGroundHeight);
    },
    getActiveRide() {
      return activeRide;
    },
    getActiveRidePose() {
      return activeRidePose;
    },
    setCameraOverride(spec) {
      activeCameraOverride = spec;
    },
    getCameraOverride() {
      return activeCameraOverride;
    },
    setPondFraming(target) {
      if (!target) {
        pondFocus = null;
        return;
      }
      districtFocus = null;
      clearActiveSeatInternal(true);
      clearActiveRideInternal(true);
      autoWarpCam = null;
      autoLandingCamYaw = null;
      panelCamSnapshot = null;
      panelCamRestore = null;
      pondFocus = {
        x: target.x,
        z: target.z,
        dist: 4.6,
        pitch: 0.72,
        manualOrbitTimer: 0,
      };
    },
    isPondFraming() {
      return pondFocus !== null;
    },
    getCustomizerPoseYaw() {
      return customizerPoseYaw;
    },
    setCustomizerTurnView(view) {
      if (prevFocusFraming !== "customizer") return;
      const baseCamYaw = autoDialogueYaw ?? camYaw;
      const offset = view === "back" ? (150 * Math.PI) / 180 : 0;
      const yaw = normalizeAngle(baseCamYaw - 0.14 + offset);
      if (prevCustomizerTargetId !== null) customizerPoseYaw = yaw;
      else customizerFaceTargetYaw = yaw;
      focusManualOrbitTimer = 0;
    },
    setPhotoFov(fov) {
      photoFovOverride = fov === null || !Number.isFinite(fov) ? null : Math.max(24, Math.min(75, fov));
    },
    onPointerRotate(dx, dy) {
      autoDialogueYaw = null;
      customizerFaceTargetYaw = null;
      focusManualOrbitTimer = 3.5;
      autoLandingCamYaw = null;
      pendingApproachClear = null;
      autoWarpCam = null;
      spawnViewGuard = null;
      panelCamRestore = null;
      if (panelCamSnapshot !== null && (prevFocusFraming === "drawer" || prevFocusFraming === "customizer")) {
        panelCamSnapshot.manualAdjusted = true;
      }
      const yawStep = -dx * 0.0062;
      camYaw += yawStep;
      pendingManualYawDelta += yawStep;
      if (overviewMode) {
        chaseManualOrbitTimer = 2.4;
        chasePitch = Math.max(0.08, Math.min(0.85, chasePitch + dy * 0.0042));
      } else if (pondFocus) {
        pondFocus.manualOrbitTimer = 3.0;
        pondFocus.pitch = Math.max(0.38, Math.min(1.15, pondFocus.pitch + dy * 0.0045));
      } else if (districtFocus) {
        districtFocus.autoYaw = null;
        districtFocus.pitch = Math.max(0.22, Math.min(1.16, districtFocus.pitch + dy * 0.0048));
      } else {
        camPitch = Math.max(-0.18, Math.min(1.16, camPitch + dy * 0.0048));
      }
    },
    onWheelZoom(deltaY) {
      autoWarpCam = null;
      spawnViewGuard = null;
      panelCamRestore = null;
      if (panelCamSnapshot !== null && (prevFocusFraming === "drawer" || prevFocusFraming === "customizer")) {
        panelCamSnapshot.manualAdjusted = true;
      }
      const clamped = Math.max(-180, Math.min(180, deltaY));
      if (overviewMode) {
        chaseDist = Math.max(6.0, Math.min(24.0, chaseDist * Math.exp(clamped * 0.0012)));
      } else if (pondFocus) {
        pondFocus.dist = Math.max(3.2, Math.min(7.5, pondFocus.dist * Math.exp(clamped * 0.0012)));
      } else if (districtFocus) {
        districtFocus.dist = Math.max(7.2, Math.min(34.0, districtFocus.dist * Math.exp(clamped * 0.0012)));
      } else {
        targetCamDist = Math.max(4.2, Math.min(52.0, targetCamDist * Math.exp(clamped * 0.0012)));
      }
    },
    update(rawOpts) {
      // rAF 타임스탬프가 동기 startLoop(performance.now)보다 앞설 때 음수 dt가 들어와
      // 지수 보간(1 - exp(-dt * k))이 음수로 폭주하는 현상을 원천 차단한다.
      const safeDt = Number.isFinite(rawOpts.dt) ? Math.max(0, Math.min(0.1, rawOpts.dt)) : 0;
      const opts = safeDt === rawOpts.dt ? rawOpts : { ...rawOpts, dt: safeDt };
      curUpdateOpts = opts;
      lastGetGroundHeightFn = opts.getGroundHeight;
      if (opts.isWalkable) lastIsWalkableFn = opts.isWalkable;
      if (opts.getWaterLevel) lastGetWaterLevelFn = opts.getWaterLevel;
      lastOnSeatChangeFn = opts.onSeatChange ?? null;
      lastOnRideExitFn = opts.onRideExit ?? null;
      lastOnRideBannerTextChangeFn = opts.onRideBannerTextChange ?? null;
      if (opts.lifecycle === "suspended") {
        keys.clear();
        clearActiveSeatInternal(true);
        clearActiveRideInternal(true);
        activeCameraOverride = null;
        prevLifecycle = "suspended";
        return;
      }
      if (opts.lifecycle !== prevLifecycle) {
        if (opts.lifecycle === "diving" || opts.lifecycle === "escaping") {
          cineProgress = 0;
        }
        if (opts.lifecycle === "escaping" || opts.lifecycle === "closed") {
          clearActiveSeatInternal(true);
          clearActiveRideInternal(true);
          activeCameraOverride = null;
        }
        if (opts.lifecycle === "closed") {
          snapCameraTargetOnNextFrame = true;
        }
        if (prevLifecycle === "diving" && opts.lifecycle === "open") {
          snapSpringArmOnNextFrame = true;
          snapCameraTargetOnNextFrame = true;
          if (autoWarpCam && !autoWarpCam.exactWarp) {
            autoWarpCam.clearChecked = false;
          }
          if (spawnViewGuard) {
            spawnViewGuard.needsRecheck = true;
            spawnViewGuard.openElapsedSec = 0;
          }
        }
        if (opts.lifecycle !== "open") {
          keys.clear();
        }
        prevLifecycle = opts.lifecycle;
      }
      if (opts.inputLocked && !lastInputLocked) {
        keys.clear();
      }
      lastInputLocked = opts.inputLocked;

      if (opts.lifecycle === "diving") {
        const diveSec = opts.resumeDive ? 0.36 : 1.1;
        cineProgress = Math.max(0, Math.min(1, cineProgress + opts.dt / diveSec));
      } else if (opts.lifecycle === "escaping") {
        cineProgress = Math.max(0, Math.min(1, cineProgress + opts.dt / 0.8));
      }

      if (pendingChargeCue) {
        pendingChargeCue = false;
        opts.onStarTakeoffCharge?.();
      }
      if (pendingTakeoffCue) {
        pendingTakeoffCue = false;
        opts.onStarTakeoff?.();
      }
      if (pendingAscendCue) {
        pendingAscendCue = false;
        opts.onStarTakeoffAscend?.();
      }
      if (pendingLandDive) {
        pendingLandDive = false;
        const landing = resolveLandingTarget(player.x, player.z, "dive", opts.getGroundHeight, opts.resolveMovement);
        beginMeteorDiveTo(landing.x, landing.z, landing.endGy, landing.faceYaw, landing.targetCamYaw);
      }
      if (pendingDiveCue) {
        pendingDiveCue = false;
        opts.onMeteorDive?.();
      }

      if (flightSpinWave > 0) {
        flightSpinWave = Math.max(0, flightSpinWave - opts.dt * 2.4);
      }
      if (player.heroLandTimer > 0) {
        player.heroLandTimer = Math.max(0, player.heroLandTimer - opts.dt);
      }
      if (player.barrelRollTimer > 0) {
        player.barrelRollTimer = Math.max(0, player.barrelRollTimer - opts.dt);
      }
      if (chaseManualOrbitTimer > 0) {
        chaseManualOrbitTimer = Math.max(0, chaseManualOrbitTimer - opts.dt);
      }
      if (focusManualOrbitTimer > 0) {
        focusManualOrbitTimer = Math.max(0, focusManualOrbitTimer - opts.dt);
      }
      if (skyBoostBurstTimer > 0) {
        skyBoostBurstTimer = Math.max(0, skyBoostBurstTimer - opts.dt);
      }

      const reduceMotion = opts.reducedMotion || mediaReducedMotion;
      lastReducedMotion = reduceMotion;

      if (diveState) {
        // 별똥별 유성 급강하 포물선 아크 (~0.72초)
        diveState.elapsed += opts.dt;
        const rawT = reduceMotion ? 1 : Math.min(1, diveState.elapsed / diveState.duration);
        const xzEase = 1 - Math.pow(1 - rawT, 2.15);
        const prevX = player.x;
        const prevY = player.y;
        const prevZ = player.z;
        player.x = diveState.startX + (diveState.endX - diveState.startX) * xzEase;
        player.z = diveState.startZ + (diveState.endZ - diveState.startZ) * xzEase;
        const linearY = diveState.startY + (diveState.endY - diveState.startY) * rawT;
        const arcY = linearY + 4 * diveState.arcBoost * rawT * (1 - rawT);
        const curGy = Math.max(-0.05, opts.getGroundHeight(player.x, player.z));
        player.y = rawT < 0.96 ? Math.max(arcY, curGy + 0.35 * (1 - rawT)) : arcY;
        player.flightAlt = Math.max(0, player.y - curGy);
        player.playerJumpY = player.flightAlt;
        player.jumpVel = opts.dt > 0.0005 ? (player.y - prevY) / opts.dt : -12;
        player.moveSpeed = opts.dt > 0.0005 ? Math.hypot(player.x - prevX, player.z - prevZ) / opts.dt : 24;
        player.yaw = diveState.faceYaw;
        player.flying = false;
        player.diving = true;
        player.boosting = false;
        player.walking = false;
        player.sprinting = false;
        player.onGround = false;
        player.flightRoll *= Math.max(0, 1 - opts.dt * 8);
        player.flightPitch += (0.78 - player.flightPitch) * Math.min(1, opts.dt * 12);
        prevBoostActive = false;

        // 착지 아크 동안 카메라 yaw를 마을 광장·랜드마크 정면(아바타 등 뒤)으로 부드럽게 정렬
        if (reduceMotion) {
          camYaw = dampAngleToward(camYaw, diveState.targetCamYaw, 0.30, 0.35);
        } else {
          const diveYawDiff = normalizeAngle(diveState.targetCamYaw - camYaw);
          camYaw += diveYawDiff * (1 - Math.exp(-opts.dt * 7.5));
          camPitch += (DIVE_LANDING_PITCH - camPitch) * (1 - Math.exp(-opts.dt * 3.5));
        }

        if (rawT >= 1) {
          const impactX = diveState.endX;
          const impactZ = diveState.endZ;
          const settleYaw = diveState.targetCamYaw;
          const landedFromSky = diveState.fromSky;
          player.x = impactX;
          player.z = impactZ;
          player.y = diveState.endY;
          player.vy = 0;
          player.vx = 0;
          player.vz = 0;
          player.flightAlt = 0;
          player.playerJumpY = 0;
          player.jumpVel = 0;
          player.moveSpeed = 0;
          player.flying = false;
          player.diving = false;
          player.boosting = false;
          player.flightRoll = 0;
          player.flightPitch = 0;
          player.onGround = true;
          player.landSquash = 1.0;
          player.heroLandTimer = HERO_LAND_SEC;
          diveState = null;
          if (reduceMotion) {
            // 동작 줄이기 착지: 이미 감쇠된 현재 yaw를 유지하고 거리·피치 복귀 폭도 좁힌다.
            autoLandingCamYaw = null;
            if (landedFromSky) {
              targetCamDist = Math.max(6.4, Math.min(16.0, dampValueToward(smoothedEffDist, targetCamDist, 0.40, 2.2)));
              camDist = targetCamDist;
              camPitch = Math.max(0.18, Math.min(0.56, dampValueToward(smoothedEffPitch, camPitch, 0.40, 0.10)));
            }
          } else {
            autoLandingCamYaw = Math.abs(normalizeAngle(settleYaw - camYaw)) > 0.02 ? settleYaw : null;
          }
          snapSpringArmOnNextFrame = true;
          opts.onMeteorImpact?.(impactX, impactZ);
        }
      } else if (overviewMode && player.takeoffPhase !== "none") {
        // 🌠 2단계 시네마틱 줌인 화이팅(`charge` 0~0.52s) → 빙글빙글 회오리 급상승(`ascend` 0.52~1.18s)
        const gyNow = Math.max(-0.05, opts.getGroundHeight(player.x, player.z));
        player.campfireSitSec = 0;
        player.flying = true;
        player.diving = false;
        player.boosting = false;
        player.walking = false;
        player.vx = 0;
        player.vz = 0;
        player.moveSpeed = 0;
        player.flightRoll = 0;
        player.flightPitch = 0;
        prevBoostActive = false;

        if (reduceMotion) {
          player.takeoffPhase = "none";
          player.takeoffProgress = 0;
          const targetWorldY = Math.max(
            gyNow + FLIGHT_MIN_GROUND_CLEARANCE,
            Math.min(FLIGHT_MAX_WORLD_ALT, gyNow + FLIGHT_REDUCED_MOTION_ALT),
          );
          takeoffTargetWorldY = targetWorldY;
          flightCruiseWorldY = targetWorldY;
          flightBaseWorldY = targetWorldY;
          flightVertVel = 0;
          prevAltInput = 0;
          player.y = targetWorldY;
          player.flightAlt = Math.max(0, player.y - gyNow);
          player.playerJumpY = player.flightAlt;
          player.onGround = false;
          // 동작 줄이기 이륙 시 현재 바라보던 방향(camYaw)을 보존해 급회전으로 인한 방향 상실을 막는다.
        } else if (player.takeoffPhase === "charge") {
          takeoffElapsed += opts.dt;
          player.takeoffProgress = Math.min(1, takeoffElapsed / TAKEOFF_CHARGE_SEC);
          player.flightAlt = 0;
          player.y = gyNow;
          player.playerJumpY = 0;
          player.jumpVel = 0;
          player.onGround = true;
          // 정면/3-4 클로즈업 각도로 부드럽게 회전해 화이팅 자세를 정면에서 감상
          let yawDiff = takeoffFrontCamYaw - camYaw;
          while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
          while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
          camYaw += yawDiff * (1 - Math.exp(-opts.dt * 11.0));

          if (takeoffElapsed >= TAKEOFF_CHARGE_SEC) {
            takeoffTargetWorldY = Math.max(
              gyNow + FLIGHT_MIN_GROUND_CLEARANCE,
              Math.min(FLIGHT_MAX_WORLD_ALT, gyNow + FLIGHT_TARGET_ALT),
            );
            player.takeoffPhase = "ascend";
            player.takeoffProgress = 0;
            takeoffElapsed = 0;
            player.onGround = false;
            pendingAscendCue = true;
          }
        } else {
          // 2단계 `ascend`: 이륙 지점 기준 절대 고도까지 빙글빙글 회오리 급상승 (로켓 초기 점프를 부드럽게 완화해 전 구간 선명하게 추적)
          takeoffElapsed += opts.dt;
          const t = Math.min(1, takeoffElapsed / TAKEOFF_ASCEND_SEC);
          player.takeoffProgress = t;
          const prevY = player.y;
          const altEase = 1 - Math.pow(1 - t, 2.2);
          const ascendRise = Math.max(FLIGHT_MIN_GROUND_CLEARANCE, takeoffTargetWorldY - gyNow);
          player.y = gyNow + ascendRise * altEase;
          player.flightAlt = Math.max(0, player.y - gyNow);
          player.playerJumpY = player.flightAlt;
          player.jumpVel = opts.dt > 0.0005 ? (player.y - prevY) / opts.dt : 22;
          player.onGround = false;

          let yawBack = takeoffStartCamYaw - camYaw;
          while (yawBack > Math.PI) yawBack -= Math.PI * 2;
          while (yawBack < -Math.PI) yawBack += Math.PI * 2;
          camYaw += yawBack * (1 - Math.exp(-opts.dt * 5.8));

          if (t >= 1) {
            player.takeoffPhase = "none";
            player.takeoffProgress = 0;
            flightCruiseWorldY = takeoffTargetWorldY;
            flightBaseWorldY = takeoffTargetWorldY;
            flightVertVel = 0;
            prevAltInput = 0;
            player.y = takeoffTargetWorldY;
            player.flightAlt = Math.max(0, player.y - gyNow);
            player.playerJumpY = player.flightAlt;
            flightClock = 0;
          }
        }
      } else if (opts.lifecycle === "open" && !opts.inputLocked) {
        let ix = 0;
        let iz = 0;
        if (keys.has("KeyW") || keys.has("ArrowUp")) iz -= 1;
        if (keys.has("KeyS") || keys.has("ArrowDown")) iz += 1;
        if (keys.has("KeyA") || keys.has("ArrowLeft")) ix -= 1;
        if (keys.has("KeyD") || keys.has("ArrowRight")) ix += 1;
        const spacePressed = keys.has("Space");
        const spaceEdge = spacePressed && !prevSpacePressed;
        prevSpacePressed = spacePressed;
        player.sprinting = keys.has("ShiftLeft") || keys.has("ShiftRight");

        // 착석 중 WASD/방향키 또는 Space 입력 시 자동 기상(안전 출구로 복귀)
        if ((activeSeat !== null || sittingAtCampfire) && (ix !== 0 || iz !== 0 || spacePressed)) {
          const wasCampfire = sittingAtCampfire;
          clearActiveSeatInternal(true);
          if (wasCampfire) {
            opts.onStandUp?.();
          }
        }

        if (ix !== 0 || iz !== 0) {
          // WASD/방향키 이동 시작 시 구역 포커스·히어로 착지 포즈·자동 착지/워프/패널복원 카메라 정렬 해제 (비행 중 WASD는 슈퍼맨 자유 비행!)
          districtFocus = null;
          autoLandingCamYaw = null;
          autoWarpCam = null;
          spawnViewGuard = null;
          panelCamRestore = null;
          player.heroLandTimer = 0;
        }

        const cy = Math.cos(camYaw);
        const sy = Math.sin(camYaw);

        if (activeRide !== null) {
          rideElapsed += opts.dt;
          const rideInput: WorldRideInput = {
            vertical: Number(keys.has("KeyE")) - Number(keys.has("KeyQ")),
            forward: -iz,
            turn: ix,
            boost: player.sprinting,
            action: spacePressed,
            actionEdge: spaceEdge,
            dt: opts.dt,
            elapsed: rideElapsed,
          };
          const rideEnv: WorldRideEnvironment = {
            getGroundHeight: opts.getGroundHeight,
            resolveMovement: opts.resolveMovement,
            isWalkable: opts.isWalkable ?? (() => true),
            getWaterLevel: opts.getWaterLevel ?? lastGetWaterLevelFn ?? (() => null),
          };
          const pose = activeRide.step(rideInput, rideEnv);
          if (pose === null) {
            clearActiveRideInternal(true);
          } else {
            activeRidePose = pose;
            player.x = pose.x;
            player.y = pose.y + (pose.seatHeight ?? 0);
            player.z = pose.z;
            player.yaw = pose.yaw;
            player.moveSpeed = pose.speed;
            player.flightRoll = pose.roll ?? 0;
            player.flightPitch = pose.pitch ?? 0;
            player.vx = Math.sin(pose.yaw) * pose.speed;
            player.vz = Math.cos(pose.yaw) * pose.speed;
            player.vy = 0;
            player.walking = false;
            player.flying = false;
            player.diving = false;
            player.boosting = false;
            player.flightAlt = 0;
            player.onGround = true;
            if (activeRide.getBannerText) {
              const nextBanner = activeRide.getBannerText();
              const nextKo = nextBanner?.ko ?? null;
              const nextEn = nextBanner?.en ?? null;
              if (nextKo !== lastRideBannerKo || nextEn !== lastRideBannerEn) {
                lastRideBannerKo = nextKo;
                lastRideBannerEn = nextEn;
                lastOnRideBannerTextChangeFn?.(nextBanner);
              }
            }
            const followStrength = pose.camera?.followYawStrength ?? 0;
            if (followStrength > 0 && focusManualOrbitTimer <= 0) {
              const targetBehindYaw = normalizeAngle(pose.yaw + Math.PI);
              const diffYaw = normalizeAngle(targetBehindYaw - camYaw);
              camYaw = normalizeAngle(camYaw + diffYaw * (1 - Math.exp(-opts.dt * followStrength)));
            }
          }
        } else if (activeSeat !== null || sittingAtCampfire) {
          const seat = activeSeat ?? CAMPFIRE_SEAT_SPEC;
          player.campfireSitSec += opts.dt;
          player.x = seat.x;
          player.z = seat.z;
          player.vx = 0;
          player.vz = 0;
          player.moveSpeed = 0;
          player.walking = false;
          player.sprinting = false;
          player.flying = false;
          player.boosting = false;
          player.flightAlt = 0;
          player.flightRoll = 0;
          player.flightPitch = 0;
          player.yaw = Math.atan2(seat.faceX - seat.x, seat.faceZ - seat.z);
          const orbitSpeed = seat.camera?.orbitSpeed ?? 0.14;
          if (!opts.reducedMotion && orbitSpeed !== 0) {
            camYaw += opts.dt * orbitSpeed;
          }
        } else if (overviewMode) {
          // 🌠 별빛 상공 자유 비행 (`18.0m`, 에이스 추격 시점 단일화, `WASD` 24m/s ↔ 정지 호버, `Shift` 44m/s, 링 통과 +14m/s, `Space` 배럴롤)
          flightClock += opts.dt;
          player.campfireSitSec = 0;
          player.flying = true;
          player.diving = false;
          player.walking = false;
          player.onGround = false;

          const manualBoost = player.sprinting && (ix !== 0 || iz !== 0);
          const ringBurstFactor = skyBoostBurstTimer > 0 ? Math.min(1, skyBoostBurstTimer / 0.45) : 0;
          const boostNow = manualBoost || ringBurstFactor > 0;
          player.boosting = boostNow;
          if (manualBoost && !prevBoostActive) {
            opts.onStarBoost?.();
          }
          prevBoostActive = manualBoost;

          let targetVx = 0;
          let targetVz = 0;
          const altInput = (keys.has("KeyE") ? 1 : 0) - (keys.has("KeyQ") ? 1 : 0);
          const descending = altInput < 0 && ringBurstFactor === 0 && !spacePressed && player.barrelRollTimer <= 0;
          const priorClearance = descending
            ? flightBaseWorldY - Math.max(-0.05, opts.getGroundHeight(player.x, player.z))
            : LANDING_BRAKE_HEIGHT;
          const glide = Math.min(1, Math.max(0, priorClearance / LANDING_BRAKE_HEIGHT));
          let targetBankRoll = 0;
          if (ix !== 0 || iz !== 0) {
            const len = Math.hypot(ix, iz);
            const mx = cy * (ix / len) + sy * (iz / len);
            const mz = -sy * (ix / len) + cy * (iz / len);
            const groundSpeed = manualBoost ? GROUND_SPRINT_SPEED : GROUND_WALK_SPEED;
            const flySpeed = groundSpeed + ((manualBoost ? 44.0 : 24.0) - groundSpeed) * glide + ringBurstFactor * 14.0;
            targetVx = mx * flySpeed;
            targetVz = mz * flySpeed;

            const targetRot = Math.atan2(mx, mz);
            let diff = targetRot - player.yaw;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            player.yaw += diff * Math.min(1, opts.dt * 9.5);
            targetBankRoll = Math.max(-0.52, Math.min(0.52, -diff * 0.72));
          } else if (ringBurstFactor > 0) {
            // 링 통과 부스트 중에는 별도 WASD 입력 없이도 진행 방향으로 경쾌하게 활공 가속
            const glideSpeed = 30.0 * ringBurstFactor;
            targetVx = Math.sin(player.yaw) * glideSpeed;
            targetVz = Math.cos(player.yaw) * glideSpeed;
          }

          const flyAccel = (ix !== 0 || iz !== 0) ? 7.5 : 5.6;
          player.vx += (targetVx - player.vx) * Math.min(1, opts.dt * flyAccel);
          player.vz += (targetVz - player.vz) * Math.min(1, opts.dt * flyAccel);

          const speedMag = Math.hypot(player.vx, player.vz);
          player.moveSpeed = speedMag < 0.08 ? 0 : speedMag;
          const nextX = player.x + player.vx * opts.dt;
          const nextZ = player.z + player.vz * opts.dt;
          // 발이 땅에 가까워지면 보행과 같은 충돌 판정으로 강둑이나 벽을 따라 미끄러진다.
          if (descending && player.flightAlt < FLIGHT_MIN_GROUND_CLEARANCE && opts.isWalkable?.(player.x, player.z, 0.52)) {
            const safe = opts.resolveMovement(player.x, player.z, nextX, nextZ, 0.55);
            player.x = safe.x;
            player.z = safe.z;
          } else {
            player.x = nextX;
            player.z = nextZ;
          }
          const flightRadius = Math.hypot(player.x, player.z);
          if (flightRadius > FLIGHT_CLAMP) {
            player.x *= FLIGHT_CLAMP / flightRadius;
            player.z *= FLIGHT_CLAMP / flightRadius;
          }

          if (spaceEdge && player.barrelRollTimer <= 0.02) {
            player.barrelRollTimer = BARREL_ROLL_SEC;
            barrelRollDir = -barrelRollDir;
            flightSpinWave = 0.85;
            opts.onBarrelRoll?.();
            opts.onFlightSpin?.();
          }

          const isThrusting = ix !== 0 || iz !== 0 || ringBurstFactor > 0;
          const gyUnder = Math.max(-0.05, opts.getGroundHeight(player.x, player.z));
          const localGroundY = Math.max(
            gyUnder,
            opts.getGroundHeight(player.x + FLIGHT_GROUND_FOOTPRINT, player.z),
            opts.getGroundHeight(player.x - FLIGHT_GROUND_FOOTPRINT, player.z),
            opts.getGroundHeight(player.x, player.z + FLIGHT_GROUND_FOOTPRINT),
            opts.getGroundHeight(player.x, player.z - FLIGHT_GROUND_FOOTPRINT),
          );
          // Q를 누른 채 설 수 있는 땅에 접근할 때만 순항 여유와 먼 봉우리 예측을 내려놓는다.
          const landing = descending && flightBaseWorldY - localGroundY <= LANDING_BRAKE_HEIGHT
            && (opts.isWalkable?.(player.x, player.z, 0.52) ?? true);
          const cruiseFloorY = localGroundY + FLIGHT_MIN_GROUND_CLEARANCE;
          // 착지 직전에 Q를 놓아도 한 프레임에 순항 높이로 튀지 않는다.
          belowCruiseFloor = landing || (belowCruiseFloor && flightBaseWorldY < cruiseFloorY);
          const hardFloorY = landing ? gyUnder
            : belowCruiseFloor ? Math.max(gyUnder, flightBaseWorldY) : cruiseFloorY;
          const maxWorldY = Math.max(FLIGHT_MAX_WORLD_ALT, cruiseFloorY);
          if (prevAltInput < 0 && altInput >= 0 && flightBaseWorldY < cruiseFloorY) {
            flightVertVel = Math.max(0, flightVertVel);
            flightCruiseWorldY = cruiseFloorY;
          }

          let pitchAltActive = false;
          if (altInput !== 0) {
            if (prevAltInput === 0 && Math.abs(flightBaseWorldY - flightCruiseWorldY) > 0.25) {
              flightCruiseWorldY = flightBaseWorldY;
            } else if (altInput > 0 && flightBaseWorldY > flightCruiseWorldY) {
              flightCruiseWorldY = flightBaseWorldY;
            } else if (altInput < 0 && flightBaseWorldY < flightCruiseWorldY) {
              flightCruiseWorldY = flightBaseWorldY;
            }
            const altRate = player.sprinting ? 17.0 : 12.0;
            flightCruiseWorldY += altInput * altRate * opts.dt;
            flightCruiseWorldY = Math.max(hardFloorY, Math.min(maxWorldY, flightCruiseWorldY));
          } else if (ix !== 0 || iz !== 0) {
            const pitchDelta = 0.22 - chasePitch;
            const excess = Math.sign(pitchDelta) * Math.max(0, Math.abs(pitchDelta) - 0.07);
            if (excess !== 0) {
              pitchAltActive = true;
              if (excess > 0 && flightBaseWorldY > flightCruiseWorldY) {
                flightCruiseWorldY = flightBaseWorldY;
              } else if (excess < 0 && flightBaseWorldY < flightCruiseWorldY) {
                flightCruiseWorldY = flightBaseWorldY;
              }
              flightCruiseWorldY += excess * 11.0 * Math.min(1.6, speedMag / 24.0) * opts.dt;
              flightCruiseWorldY = Math.max(hardFloorY, Math.min(maxWorldY, flightCruiseWorldY));
            }
          }
          prevAltInput = altInput;
          flightCruiseWorldY = Math.max(
            landing ? gyUnder : -0.05 + FLIGHT_MIN_GROUND_CLEARANCE,
            Math.min(maxWorldY, flightCruiseWorldY),
          );

          // 전방 지형 예측: 비행 중 앞의 산·언덕이 순항 고도를 막을 때만 미리 부드럽게 상승해 넘고, 지나면 원래 순항 고도로 천천히 복귀한다.
          // 키를 놓아 감속·정지 중에는 실제 정지 거리 안의 지형만 보아 먼 봉우리 때문에 솟구치지 않게 한다.
          const moveWeight = Math.min(1, speedMag / 6.0);
          const maxLookaheadDist = isThrusting ? Number.POSITIVE_INFINITY : (speedMag / 5.6 + 2.5);
          let terrainEnvelopeY = landing ? gyUnder : cruiseFloorY;
          let maxReqClimbVel = 0;
          if (!landing && moveWeight > 0.01) {
            const dirX = player.vx / speedMag;
            const dirZ = player.vz / speedMag;
            const sideX = -dirZ;
            const sideZ = dirX;
            const effSpeed = Math.max(8.0, speedMag);
            for (let i = 0; i < FLIGHT_LOOKAHEAD_TIMES.length; i += 1) {
              const rawProbeDist = Math.max(
                FLIGHT_LOOKAHEAD_MIN_DIST[i]! * moveWeight,
                speedMag * FLIGHT_LOOKAHEAD_TIMES[i]!,
              );
              const probeDist = Math.min(rawProbeDist, maxLookaheadDist);
              const sx = player.x + dirX * probeDist;
              const sz = player.z + dirZ * probeDist;
              let gSample = Math.max(-0.05, opts.getGroundHeight(sx, sz));
              if (i <= 2) {
                const gL = opts.getGroundHeight(sx + sideX * 2.2, sz + sideZ * 2.2);
                const gR = opts.getGroundHeight(sx - sideX * 2.2, sz - sideZ * 2.2);
                if (gL > gSample) gSample = gL;
                if (gR > gSample) gSample = gR;
              }
              const rise = Math.max(0, gSample - gyUnder);
              const sampleClearance = FLIGHT_MIN_GROUND_CLEARANCE + Math.min(FLIGHT_TERRAIN_AVOID_EXTRA_CLEARANCE, rise * 0.12);
              const neededY = gSample + sampleClearance;
              if (neededY > terrainEnvelopeY) terrainEnvelopeY = neededY;
              if (neededY > flightBaseWorldY) {
                const tta = Math.max(0.25, (probeDist / effSpeed) * 0.85);
                const reqVel = (neededY - flightBaseWorldY) / tta;
                if (reqVel > maxReqClimbVel) maxReqClimbVel = reqVel;
              }
              if (rawProbeDist >= maxLookaheadDist) break;
            }
          }

          const cappedCruiseY = Math.min(maxWorldY, flightCruiseWorldY);
          const cappedTerrainY = Math.min(maxWorldY, terrainEnvelopeY);
          const terrainDrivingClimb = cappedTerrainY > flightBaseWorldY && cappedTerrainY > cappedCruiseY;
          let terrainClimbVel = 0;
          if (cappedTerrainY > flightBaseWorldY) {
            const maxAutoClimb = Math.max(18.0, speedMag * 0.85);
            const smoothTerrainClimb = Math.min((cappedTerrainY - flightBaseWorldY) * 1.8, maxAutoClimb);
            terrainClimbVel = Math.max(smoothTerrainClimb, maxReqClimbVel);
          }

          let targetVertVel: number;
          if (altInput !== 0) {
            // Q/E 입력 반응은 기민하게 유지하되, 앞 지형 회피 상승은 자동 상승과 같은 완만한 속도로 제한한다.
            const manualMaxRate = player.sprinting ? 22.0 : 16.0;
            const manualVel = Math.max(-manualMaxRate, Math.min(manualMaxRate, (cappedCruiseY - flightBaseWorldY) * 7.8));
            targetVertVel = terrainDrivingClimb ? Math.max(manualVel, terrainClimbVel) : manualVel;
          } else if (terrainDrivingClimb) {
            targetVertVel = terrainClimbVel;
          } else if (cappedCruiseY > flightBaseWorldY) {
            const maxAutoClimb = Math.max(18.0, speedMag * 0.85);
            targetVertVel = Math.min((cappedCruiseY - flightBaseWorldY) * 1.8, maxAutoClimb);
          } else {
            // 멈춰 서 있을 때는 그 높이에 떠 있고, 다시 전진하며 앞이 트였을 때만 원래 순항 고도로 부드럽게 돌아온다.
            const returnWeight = pitchAltActive ? 1 : (isThrusting ? Math.min(1, speedMag / 10.0) : 0);
            const maxDescent = (pitchAltActive ? Math.max(14.0, speedMag * 0.65) : 11.5) * returnWeight;
            const desiredBaseY = Math.max(cappedCruiseY, cappedTerrainY);
            targetVertVel = returnWeight > 0 ? Math.max(-maxDescent, (desiredBaseY - flightBaseWorldY) * 1.25 * returnWeight) : 0;
          }
          const velRate =
            altInput !== 0 && !terrainDrivingClimb
              ? 10.0
              : !isThrusting && altInput === 0 && !terrainDrivingClimb
                ? 10.0
                : (targetVertVel > flightVertVel ? 5.5 : 4.2);
          flightVertVel += (targetVertVel - flightVertVel) * (1 - Math.exp(-opts.dt * velRate));
          if (landing) {
            // 마지막 몇 m는 내리막에서도 발밑과의 간격을 기준으로 감속한다.
            const clearance = Math.max(0, Math.min(priorClearance, flightBaseWorldY - gyUnder));
            flightVertVel = Math.max(-0.45 - clearance * 2.2, Math.min(flightVertVel, -0.45));
            flightBaseWorldY = gyUnder + clearance;
          }
          flightBaseWorldY += flightVertVel * opts.dt;
          if (flightBaseWorldY < hardFloorY) {
            flightBaseWorldY = hardFloorY;
            if (flightVertVel < 0) flightVertVel = 0;
          }
          if (flightBaseWorldY > maxWorldY) {
            flightBaseWorldY = maxWorldY;
            if (flightVertVel > 0) flightVertVel = 0;
          }

          // (#10) 저모션 모드에서는 비행 바빙·배럴롤 상승·롤 흔들림 진폭을 25% 수준으로 부드럽게 완화
          const motionScale = reduceMotion ? 0.25 : 1.0;
          const bob = Math.sin(flightClock * 2.2) * 0.42 * motionScale;
          const spinLift = Math.sin(flightSpinWave * Math.PI) * 1.15 * motionScale;
          const prevY = player.y;
          const bobScale = Math.min(1, Math.max(0, (flightBaseWorldY - gyUnder) / FLIGHT_MIN_GROUND_CLEARANCE));
          player.y = Math.max(hardFloorY, Math.min(maxWorldY, flightBaseWorldY + bob * bobScale + spinLift));
          player.flightAlt = Math.max(0, player.y - gyUnder);
          player.playerJumpY = player.flightAlt;
          player.jumpVel = opts.dt > 0.0005 ? (player.y - prevY) / opts.dt : 0;

          bankRollSmoothed += (targetBankRoll * motionScale - bankRollSmoothed) * Math.min(1, opts.dt * 8.5);
          let barrelAdd = 0;
          if (player.barrelRollTimer > 0) {
            const rollT = 1 - player.barrelRollTimer / BARREL_ROLL_SEC;
            const rollEase = rollT < 0.5 ? 2 * rollT * rollT : 1 - Math.pow(-2 * rollT + 2, 2) / 2;
            barrelAdd = barrelRollDir * rollEase * Math.PI * 2;
          }
          player.flightRoll = bankRollSmoothed + barrelAdd;
          const climbPitchBias = Math.max(-0.24, Math.min(0.24, -flightVertVel * 0.015));
          const targetPitch = Math.max(
            -0.28,
            Math.min(0.56, (speedMag / 44.0) * 0.42 + (boostNow ? 0.08 : 0) + climbPitchBias),
          );
          player.flightPitch += (targetPitch - player.flightPitch) * Math.min(1, opts.dt * 8.0);

          if (landing && flightBaseWorldY <= gyUnder + 0.06) {
            // 급강하 연출 없이 방향과 수평 속도를 다음 보행 프레임에 넘긴다.
            overviewMode = false;
            player.flying = false;
            player.boosting = false;
            prevBoostActive = false;
            player.walking = player.moveSpeed > 0.35;
            player.onGround = true;
            player.y = gyUnder;
            player.vy = 0;
            player.flightAlt = player.playerJumpY = player.jumpVel = 0;
            player.flightRoll = player.flightPitch = 0;
            opts.onOverviewAutoExit?.();
          }
        } else if (opts.cameraMode === "orbit") {
          // 초원 조망 모드에서는 WASD로 카메라 주시점을 넓은 초원(±166m) 위로 부드럽게 패닝!
          player.campfireSitSec = 0;
          player.walking = false;
          player.flying = false;
          player.boosting = false;
          player.vx = 0;
          player.vz = 0;
          player.moveSpeed = 0;
          prevBoostActive = false;
          if (ix !== 0 || iz !== 0) {
            const len = Math.hypot(ix, iz);
            const mx = cy * (ix / len) + sy * (iz / len);
            const mz = -sy * (ix / len) + cy * (iz / len);
            const panSpeed = (player.sprinting ? ORBIT_PAN_SPRINT_SPEED : ORBIT_PAN_SPEED) * opts.dt;
            orbitAnchor.x = Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, orbitAnchor.x + mx * panSpeed));
            orbitAnchor.z = Math.max(-ORBIT_CLAMP, Math.min(ORBIT_CLAMP, orbitAnchor.z + mz * panSpeed));
            orbitAnchor.y = Math.max(0.5, opts.getGroundHeight(orbitAnchor.x, orbitAnchor.z)) + 0.9;
          }
        } else {
          // 3인칭 추적 모드: 넓힌 광장·초원에서 경쾌한 보행/질주 가감속(6.4 / 10.6 m/s) + 슬라이딩 장애물 충돌
          player.campfireSitSec = 0;
          player.flying = false;
          player.boosting = false;
          prevBoostActive = false;
          player.flightRoll *= Math.max(0, 1 - opts.dt * 10);
          player.flightPitch *= Math.max(0, 1 - opts.dt * 10);
          let targetVx = 0;
          let targetVz = 0;
          if (ix !== 0 || iz !== 0) {
            const len = Math.hypot(ix, iz);
            const mx = cy * (ix / len) + sy * (iz / len);
            const mz = -sy * (ix / len) + cy * (iz / len);
            const maxSpd = player.sprinting ? GROUND_SPRINT_SPEED : GROUND_WALK_SPEED;
            targetVx = mx * maxSpd;
            targetVz = mz * maxSpd;

            const targetRot = Math.atan2(mx, mz);
            let diff = targetRot - player.yaw;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            player.yaw += diff * Math.min(1, opts.dt * 13);
          }

          const accel = (ix !== 0 || iz !== 0) ? 16 : 14;
          player.vx += (targetVx - player.vx) * Math.min(1, opts.dt * accel);
          player.vz += (targetVz - player.vz) * Math.min(1, opts.dt * accel);

          const speedMag = Math.hypot(player.vx, player.vz);
          player.moveSpeed = speedMag;
          player.walking = speedMag > 0.35;

          if (speedMag > 0.02) {
            const nx = player.x + player.vx * opts.dt;
            const nz = player.z + player.vz * opts.dt;
            const resolved = opts.resolveMovement(player.x, player.z, nx, nz, 0.52);
            player.x = resolved.x;
            player.z = resolved.z;

            if (player.onGround && player.walking && Math.random() < opts.dt * (player.sprinting ? 16 : 6)) {
              opts.onDustParticle(player.x, player.y + 0.08, player.z);
            }
          }

          if (spacePressed && player.onGround) {
            player.vy = 7.1;
            player.onGround = false;
            player.landSquash = 0;
            jumpedFromGround = true;
            opts.onJump?.();
          }
        }
      } else {
        prevSpacePressed = false;
        prevBoostActive = false;
        player.vx *= Math.max(0, 1 - opts.dt * 14);
        player.vz *= Math.max(0, 1 - opts.dt * 14);
        player.moveSpeed = Math.hypot(player.vx, player.vz);
        player.walking = false;
        player.sprinting = false;
        player.boosting = false;
        player.flightRoll *= Math.max(0, 1 - opts.dt * 10);
        player.flightPitch *= Math.max(0, 1 - opts.dt * 10);
        // 상호작용 대상이 있으면 플레이어가 대상을 자연스럽게 마주본다 (자기 자신 포커스 시 회전 생략)
        if (opts.focusActorPos) {
          const dxF = opts.focusActorPos.x - player.x;
          const dzF = opts.focusActorPos.z - player.z;
          if (dxF * dxF + dzF * dzF > 0.04) {
            const targetRot = Math.atan2(dxF, dzF);
            let diff = targetRot - player.yaw;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            player.yaw += diff * Math.min(1, opts.dt * 9);
          }
        }
      }

      const gy = Math.max(-0.05, opts.getGroundHeight(player.x, player.z));
      if (!player.flying && !player.diving && activeRidePose === null) {
        const effectiveFloorY = activeSeat ? opts.getGroundHeight(player.x, player.z) + (activeSeat.yOffset ?? 0) : gy;
        const wasOnGround = player.onGround;
        player.vy -= 17.8 * opts.dt;
        player.y += player.vy * opts.dt;
        // 보행 중 내리막 한 걸음은 바닥을 따른다. 점프는 이 지점에 오기 전에 접지가 풀린다.
        const stepDown = NAVAL_BASE_ENABLED && wasOnGround && !activeSeat &&
          player.y > effectiveFloorY && player.y - effectiveFloorY <= 0.7 &&
          isNavalWalkway(player.x, player.z);
        if (player.y <= effectiveFloorY || stepDown) {
          player.y = effectiveFloorY;
          player.vy = 0;
          player.onGround = true;
          if (!wasOnGround && jumpedFromGround) {
            jumpedFromGround = false;
            player.landSquash = 1.0;
            opts.onDustParticle(player.x, gy + 0.06, player.z);
            opts.onLand?.();
          }
        }
        player.playerJumpY = Math.max(0, player.y - gy);
        player.flightAlt = 0;
        player.jumpVel = player.onGround ? 0 : player.vy;
      }
      if (player.landSquash > 0) {
        player.landSquash = Math.max(0, player.landSquash - opts.dt * 4.6);
      }

      // 카메라 주시점 보간 (제독 드레스업 클로즈업 > 관전 시네마 > RTS 하늘 조망 > 구역 포커스 > RPG 2샷 대화 / 좌측 드로어 오른쪽 가시 영역 중심 > 모닥불 불멍 > 방사형 근접 > 일반 추적/조망)
      let desiredTargetX = opts.cameraMode === "orbit" ? orbitAnchor.x : player.x;
      let desiredTargetY = opts.cameraMode === "orbit" ? orbitAnchor.y : player.y + 1.12;
      let desiredTargetZ = opts.cameraMode === "orbit" ? orbitAnchor.z : player.z;
      const focusFraming = opts.focusFraming ?? "none";
      {
        const centerX = opts.focusScreenCenterX;
        drawerScreenCenterNdc = typeof centerX === "number" && Number.isFinite(centerX)
          ? Math.max(-0.90, Math.min(0.90, centerX))
          : 0;
        const aspect = opts.camera.aspect > 0 && Number.isFinite(opts.camera.aspect) ? opts.camera.aspect : 16 / 9;
        drawerViewHalfWidthPerDist = Math.tan((DRAWER_BASE_FOV * Math.PI) / 360) * aspect;
        drawerBaseHalfWidthPerDist = drawerViewHalfWidthPerDist;
        drawerAspect = aspect;
        drawerAvatarOccluders = opts.drawerAvatarOccluders;
        drawerAvatarOccluderCount = opts.drawerAvatarOccluders
          ? Math.min(opts.drawerAvatarOccluderCount ?? opts.drawerAvatarOccluders.length, opts.drawerAvatarOccluders.length)
          : 0;
      }
      const customizerFraming = focusFraming === "customizer";
      // 옆 패널 사이에는 장식까지 포함한 반폭 .95가 들어오도록 좁은 창에서만 물러난다.
      const customizerDistance = customizerFraming
        ? Math.max(3.85, .95 / Math.max(.08, drawerViewHalfWidthPerDist * (opts.customizerWidthFraction ?? 1)))
        : 3.85;
      const cinemaFraming = focusFraming === "cinema" && opts.cinemaTarget != null;
      const pondFraming = pondFocus !== null && !overviewMode && !customizerFraming && !cinemaFraming && !player.diving;
      if (pondFocus && pondFocus.manualOrbitTimer > 0) {
        pondFocus.manualOrbitTimer = Math.max(0, pondFocus.manualOrbitTimer - opts.dt);
      }
      const hasFocusActor = !customizerFraming && !cinemaFraming && !pondFraming && !overviewMode && !districtFocus && !sittingAtCampfire && !player.diving && opts.focusActorPos !== null;
      const focusDistToPlayer = hasFocusActor && opts.focusActorPos
        ? Math.hypot(opts.focusActorPos.x - player.x, opts.focusActorPos.z - player.z)
        : Infinity;
      const drawerFraming = hasFocusActor && focusFraming === "drawer";
      if (!drawerFraming) {
        drawerAppliedShift = Number.NaN;
        drawerFitFov = DRAWER_BASE_FOV;
        drawerResolvedCenterNdc = Number.NaN;
      }

      if (opts.getCameraOccluders) {
        cachedCameraOccluders = opts.getCameraOccluders();
      }

      if (diveState && diveState.clearCheckTarget && !diveState.clearChecked) {
        diveState.clearChecked = true;
        diveState.targetCamYaw = resolveApproachClearYaw(
          diveState.targetCamYaw,
          diveState.endX,
          diveState.endY,
          diveState.endZ,
          diveState.clearCheckTarget.x,
          diveState.clearCheckTarget.y,
          diveState.clearCheckTarget.z,
        );
      }
      if (pendingApproachClear) {
        const clearedYaw = resolveApproachClearYaw(
          pendingApproachClear.preferredYaw,
          pendingApproachClear.endX,
          pendingApproachClear.endY,
          pendingApproachClear.endZ,
          pendingApproachClear.focusX,
          pendingApproachClear.focusY,
          pendingApproachClear.focusZ,
        );
        pendingApproachClear = null;
        if (reduceMotion) {
          camYaw = clearedYaw;
          autoLandingCamYaw = null;
        } else {
          autoLandingCamYaw = Math.abs(normalizeAngle(clearedYaw - camYaw)) > 0.02 ? clearedYaw : null;
        }
      }

      if (cinemaFraming && opts.cinemaTarget) {
        const ct = opts.cinemaTarget;
        const avOcc = ct.avatarOccluders;
        const avOccCount = avOcc ? (ct.avatarOccluderCount ?? avOcc.length) : 0;
        const isLandmark = ct.isLandmark === true;
        const cutNonce = ct.cutNonce;
        if (cutNonce !== undefined && cutNonce !== lastCinemaCutNonce) {
          lastCinemaCutNonce = cutNonce;
          cinemaOccCheckTimer = 0;
          cinemaBlockedStreak = 0;
          cinemaAvoidTargetYaw = null;
          cameraTarget.set(ct.x, ct.y, ct.z);
          smoothedEffDist = ct.dist;
          smoothedEffPitch = ct.pitch;
          snapSpringArmOnNextFrame = true;
          autoWarpCam = null;
          autoDialogueYaw = null;
          camYaw = pickCinemaTargetYaw(ct, ct.preferredYaw ?? 0.42, avOcc, avOccCount, isLandmark);
        } else if (avOcc && avOccCount > 0) {
          // 관전 중 전경 아바타가 시선 앞으로 걸어 들어오면 저주기(0.4초) + 히스테리시스로 정면 ±60° 우선 열린 yaw로 부드럽게 오빗 회피
          cinemaOccCheckTimer += opts.dt;
          if (cinemaOccCheckTimer >= 0.40) {
            cinemaOccCheckTimer = 0;
            const clearThreshold = ct.dist * 0.90;
            const curAvClear = measureAvatarYawClearance(
              camYaw,
              ct.pitch,
              ct.x,
              ct.y,
              ct.z,
              ct.dist,
              avOcc,
              avOccCount,
              isLandmark,
            );
            if (curAvClear >= clearThreshold) {
              cinemaBlockedStreak = 0;
              if (cinemaAvoidTargetYaw !== null && Math.abs(normalizeAngle(cinemaAvoidTargetYaw - camYaw)) < 0.08) {
                cinemaAvoidTargetYaw = null;
              }
            } else {
              cinemaBlockedStreak += 1;
              let keepExistingAvoid = false;
              if (cinemaAvoidTargetYaw !== null) {
                const targetAvClear = measureAvatarYawClearance(
                  cinemaAvoidTargetYaw,
                  ct.pitch,
                  ct.x,
                  ct.y,
                  ct.z,
                  ct.dist,
                  avOcc,
                  avOccCount,
                  isLandmark,
                );
                if (targetAvClear >= clearThreshold) {
                  keepExistingAvoid = true;
                }
              }
              const severeBlock = curAvClear < ct.dist * 0.55;
              if (!keepExistingAvoid && (cinemaBlockedStreak >= 2 || severeBlock)) {
                const candYaw = pickCinemaTargetYaw(ct, camYaw, avOcc, avOccCount, isLandmark);
                const candClear = measureAvatarYawClearance(
                  candYaw,
                  ct.pitch,
                  ct.x,
                  ct.y,
                  ct.z,
                  ct.dist,
                  avOcc,
                  avOccCount,
                  isLandmark,
                );
                if (
                  Math.abs(normalizeAngle(candYaw - camYaw)) > 0.12
                  && (candClear >= clearThreshold || candClear > curAvClear + ct.dist * 0.15)
                ) {
                  cinemaAvoidTargetYaw = candYaw;
                }
                cinemaBlockedStreak = 0;
              }
            }
          }
        }
      } else {
        lastCinemaCutNonce = -1;
        cinemaOccCheckTimer = 0;
        cinemaBlockedStreak = 0;
        cinemaAvoidTargetYaw = null;
      }

      // 사령관 드로어 진입·전환 시 대화 축 3/4 구도로 빼서 제독과 사령관이 드로어 반대편(좌측 드로어면 화면 오른쪽) 열린 초원에 나란히 보이도록 정렬(우물·기둥 차폐 자동 회피), 드레스업 진입 시 제독 정면 클로즈업
      const focusActorJumped =
        drawerFraming
        && opts.focusActorPos !== null
        && Number.isFinite(prevFocusActorX)
        && Number.isFinite(prevFocusActorZ)
        && Math.hypot(opts.focusActorPos.x - prevFocusActorX, opts.focusActorPos.z - prevFocusActorZ) > 2.5;
      if (focusFraming !== prevFocusFraming) {
        if (prevFocusFraming === "none" && (focusFraming === "drawer" || focusFraming === "customizer")) {
          const snapSource = panelCamRestore ?? { yaw: camYaw, pitch: camPitch, dist: targetCamDist };
          panelCamSnapshot = {
            yaw: snapSource.yaw,
            pitch: snapSource.pitch,
            dist: snapSource.dist,
            manualAdjusted: false,
          };
          panelCamRestore = null;
        } else if (focusFraming === "cinema") {
          panelCamSnapshot = null;
          panelCamRestore = null;
        } else if (
          focusFraming === "none"
          && (prevFocusFraming === "drawer" || prevFocusFraming === "customizer")
        ) {
          const snap = panelCamSnapshot;
          panelCamSnapshot = null;
          if (
            snap
            && !snap.manualAdjusted
            && !overviewMode
            && !pondFraming
            && !districtFocus
            && !sittingAtCampfire
            && !player.diving
            && autoWarpCam === null
          ) {
            if (reduceMotion) {
              camYaw = snap.yaw;
              camPitch = snap.pitch;
              targetCamDist = snap.dist;
              camDist = snap.dist;
              snapSpringArmOnNextFrame = true;
              panelCamRestore = null;
            } else {
              panelCamRestore = {
                yaw: snap.yaw,
                pitch: snap.pitch,
                dist: snap.dist,
                timer: 1.25,
              };
            }
          }
        }
      }
      const drawerIsNearNow = focusDistToPlayer > 0.25 && focusDistToPlayer < 12.0;
      const drawerResolveStale =
        drawerFraming
        && focusFraming === prevFocusFraming
        && !focusActorJumped
        && (
          !Number.isFinite(drawerResolvedCenterNdc)
          || Math.abs(drawerScreenCenterNdc - drawerResolvedCenterNdc) > 0.02
          || drawerIsNearNow !== drawerResolvedIsNear
        );
      if (focusFraming !== prevFocusFraming || focusActorJumped || drawerResolveStale) {
        if (drawerFraming && opts.focusActorPos) {
          const isNear = drawerIsNearNow;
          drawerResolvedCenterNdc = drawerScreenCenterNdc;
          drawerResolvedIsNear = isNear;
          // 가까우면 대화 축(사령관→제독) yaw, 멀면 현재 카메라 yaw를 기준으로 구도 후보를 푼다.
          const baseYaw = isNear
            ? Math.atan2(player.x - opts.focusActorPos.x, player.z - opts.focusActorPos.z)
            : camYaw;
          const blendT = isNear ? 0.50 : 1.0;
          const midX = player.x + (opts.focusActorPos.x - player.x) * blendT;
          const midZ = player.z + (opts.focusActorPos.z - player.z) * blendT;
          const midY = Math.max(-0.05, opts.getGroundHeight(midX, midZ)) + 1.05;
          const focusGy = Math.max(-0.05, opts.getGroundHeight(opts.focusActorPos.x, opts.focusActorPos.z));
          const resolved = resolveDrawerTwoShotView(
            midX,
            midY,
            midZ,
            baseYaw,
            isNear,
            opts.focusActorPos.x,
            focusGy + 1.15,
            opts.focusActorPos.z,
            player.x,
            player.z,
          );
          drawerResolvedDist = resolved.dist;
          drawerResolvedPitch = resolved.pitch;
          if (snapSpringArmOnNextFrame || reduceMotion) {
            camYaw = resolved.yaw;
            autoDialogueYaw = null;
          } else {
            autoDialogueYaw = resolved.yaw;
          }
          focusManualOrbitTimer = 0;
          autoWarpCam = null;
          autoLandingCamYaw = null;
          if (focusActorJumped) {
            snapSpringArmOnNextFrame = true;
          }
        } else if (customizerFraming) {
          const resolvedYaw = pickClearFocusYaw(
            player.yaw + 0.14,
            FOCUS_YAW_OFFSETS_CUSTOMIZER,
            player.x,
            player.y + 0.85,
            player.z,
            customizerDistance,
            0.24,
            true,
          );
          autoDialogueYaw = resolvedYaw;
          customizerFaceTargetYaw = normalizeAngle(resolvedYaw - 0.14);
          focusManualOrbitTimer = 0;
          autoWarpCam = null;
        } else {
          autoDialogueYaw = null;
          customizerFaceTargetYaw = null;
        }
        prevFocusFraming = focusFraming;
      }
      const currentCustomizerTargetId = customizerFraming ? (opts.customizerTarget?.id ?? null) : null;
      if (customizerFraming && currentCustomizerTargetId !== prevCustomizerTargetId) {
        if (opts.customizerTarget) {
          const subjectGy = Math.max(-0.05, opts.getGroundHeight(opts.customizerTarget.x, opts.customizerTarget.z));
          const resolvedYaw = pickClearFocusYaw(
            opts.customizerTarget.yaw + 0.14,
            FOCUS_YAW_OFFSETS_CUSTOMIZER,
            opts.customizerTarget.x,
            subjectGy + 0.85,
            opts.customizerTarget.z,
            customizerDistance,
            0.24,
            true,
          );
          autoDialogueYaw = resolvedYaw;
          customizerPoseYaw = normalizeAngle(resolvedYaw - 0.14);
          customizerFaceTargetYaw = null;
          focusManualOrbitTimer = 0;
          autoWarpCam = null;
        } else {
          const resolvedYaw = pickClearFocusYaw(
            player.yaw + 0.14,
            FOCUS_YAW_OFFSETS_CUSTOMIZER,
            player.x,
            player.y + 0.85,
            player.z,
            customizerDistance,
            0.24,
            true,
          );
          autoDialogueYaw = resolvedYaw;
          customizerFaceTargetYaw = normalizeAngle(resolvedYaw - 0.14);
          focusManualOrbitTimer = 0;
          autoWarpCam = null;
        }
        prevCustomizerTargetId = currentCustomizerTargetId;
      } else if (!customizerFraming) {
        prevCustomizerTargetId = null;
      }
      if (drawerFraming && opts.focusActorPos) {
        prevFocusActorX = opts.focusActorPos.x;
        prevFocusActorZ = opts.focusActorPos.z;
      } else {
        prevFocusActorX = Number.NaN;
        prevFocusActorZ = Number.NaN;
      }
      if (customizerFraming && customizerFaceTargetYaw !== null && focusManualOrbitTimer <= 0) {
        const faceDiff = normalizeAngle(customizerFaceTargetYaw - player.yaw);
        if (Math.abs(faceDiff) < 0.015 || reduceMotion) {
          player.yaw = customizerFaceTargetYaw;
          customizerFaceTargetYaw = null;
        } else {
          player.yaw += faceDiff * (1 - Math.exp(-opts.dt * 10.5));
        }
      }
      if (autoDialogueYaw !== null && (drawerFraming || customizerFraming)) {
        const yawDiff = normalizeAngle(autoDialogueYaw - camYaw);
        if (Math.abs(yawDiff) < 0.015 || reduceMotion) {
          camYaw = autoDialogueYaw;
          autoDialogueYaw = null;
        } else {
          camYaw += yawDiff * (1 - Math.exp(-opts.dt * 7.2));
        }
      } else if (districtFocus && !overviewMode && !cinemaFraming && !pondFraming && !customizerFraming && !drawerFraming && !player.diving) {
        // 건물 클릭 진입 첫 프레임에 마을 중정(건물 정면) 기준 차폐 없는 3/4 시야 각도를 자동 선택해
        // 담장·이웃 건물·수목 뒤에 카메라가 갇히거나 엉뚱한 곳을 비추는 현상을 원천 차단한다.
        if (!districtFocus.clearChecked) {
          districtFocus.clearChecked = true;
          const baseYaw = districtFocus.preferredYaw ?? camYaw;
          const clearGoal = districtFocus.dist * 0.88;
          let bestYaw = baseYaw;
          let bestPitch = districtFocus.pitch;
          let bestClear = -1;
          const pitchPasses = [districtFocus.pitch, Math.min(0.74, districtFocus.pitch + 0.16)] as const;
          outer: for (let pi = 0; pi < pitchPasses.length; pi += 1) {
            const candPitch = pitchPasses[pi]!;
            for (let oi = 0; oi < FOCUS_YAW_OFFSETS_DISTRICT.length; oi += 1) {
              const candYaw = normalizeAngle(baseYaw + FOCUS_YAW_OFFSETS_DISTRICT[oi]!);
              const clear = measureYawClearance(
                candYaw,
                candPitch,
                districtFocus.x,
                districtFocus.y,
                districtFocus.z,
                districtFocus.dist,
                districtFocus,
              );
              if (clear >= clearGoal) {
                bestYaw = candYaw;
                bestPitch = candPitch;
                bestClear = clear;
                break outer;
              }
              if (clear > bestClear) {
                bestClear = clear;
                bestYaw = candYaw;
                bestPitch = candPitch;
              }
            }
          }
          districtFocus.autoYaw = bestYaw;
          districtFocus.pitch = bestPitch;
          if (springArmDist < bestClear * 0.72) {
            springArmDist = Math.min(districtFocus.dist, bestClear);
          }
        }
        if (districtFocus.autoYaw !== null) {
          const yawDiff = normalizeAngle(districtFocus.autoYaw - camYaw);
          if (Math.abs(yawDiff) < 0.012 || reduceMotion) {
            camYaw = districtFocus.autoYaw;
            districtFocus.autoYaw = null;
          } else {
            camYaw += yawDiff * (1 - Math.exp(-opts.dt * 7.8));
          }
        }
      } else if (autoWarpCam && !overviewMode && !cinemaFraming && !drawerFraming && !customizerFraming && !sittingAtCampfire) {
        // 빠른 이동(워프)·최초 진입 도착 시 마을·광장 정면이 탁 트이는 3/4 시점으로 정렬
        // 착지 완료 및 비동기 오클루더 갱신 시 수목 수관·석문 차폐가 없는 각도(yaw/pitch/dist)를 자동 선택
        if (!player.diving && !autoWarpCam.clearChecked) {
          autoWarpCam.clearChecked = true;
          const landTargetY = Math.max(-0.05, opts.getGroundHeight(player.x, player.z)) + 1.12;
          const solved = solveClearWarpCamera(
            autoWarpCam.baseYaw,
            autoWarpCam.basePitch,
            autoWarpCam.baseDist,
            autoWarpCam.gateYaw,
            player.x,
            landTargetY,
            player.z,
          );
          autoWarpCam.yaw = solved.yaw;
          autoWarpCam.pitch = solved.pitch;
          autoWarpCam.dist = solved.dist;
          if (autoWarpCam.snapOnClear) {
            camYaw = solved.yaw;
            camPitch = solved.pitch;
            targetCamDist = solved.dist;
            camDist = solved.dist;
            smoothedEffDist = solved.dist;
            smoothedEffPitch = solved.pitch;
            springArmDist = solved.dist;
            snapSpringArmOnNextFrame = true;
          }
        }
        if (opts.lifecycle === "open" && !player.diving) {
          autoWarpCam.timer -= opts.dt;
        }
        const yawDiff = normalizeAngle(autoWarpCam.yaw - camYaw);
        const warpLerp = reduceMotion ? 1 : 1 - Math.exp(-opts.dt * 5.8);
        camYaw += yawDiff * warpLerp;
        camPitch += (autoWarpCam.pitch - camPitch) * warpLerp;
        targetCamDist += (autoWarpCam.dist - targetCamDist) * warpLerp;
        if (
          opts.lifecycle === "open"
          && !player.diving
          && (
            autoWarpCam.timer <= 0
            || (
              Math.abs(yawDiff) < 0.018
              && Math.abs(autoWarpCam.pitch - camPitch) < 0.012
              && Math.abs(autoWarpCam.dist - targetCamDist) < 0.18
            )
          )
        ) {
          autoWarpCam = null;
          autoLandingCamYaw = null;
        }
      } else if (
        spawnViewGuard
        && !overviewMode
        && !cinemaFraming
        && !drawerFraming
        && !customizerFraming
        && !sittingAtCampfire
        && !pondFocus
        && !districtFocus
      ) {
        if (opts.lifecycle === "open" && !player.diving) {
          spawnViewGuard.remainingSec -= opts.dt;
          spawnViewGuard.openElapsedSec += opts.dt;
          spawnViewGuard.recheckCooldown -= opts.dt;
          if (spawnViewGuard.needsRecheck || spawnViewGuard.recheckCooldown <= 0) {
            spawnViewGuard.needsRecheck = false;
            spawnViewGuard.recheckCooldown = 0.25;
            const landTargetY = Math.max(-0.05, opts.getGroundHeight(player.x, player.z)) + 1.12;
            const currentClear = measureYawClearance(
              camYaw,
              camPitch,
              player.x,
              landTargetY,
              player.z,
              targetCamDist,
              undefined,
              true,
            );
            if (currentClear < targetCamDist * 0.88 || springArmDist < targetCamDist * 0.78) {
              const solved = solveClearWarpCamera(
                spawnViewGuard.baseYaw,
                spawnViewGuard.basePitch,
                spawnViewGuard.baseDist,
                spawnViewGuard.gateYaw,
                player.x,
                landTargetY,
                player.z,
              );
              if (spawnViewGuard.snapOnClear || spawnViewGuard.openElapsedSec < 1.5 || reduceMotion) {
                camYaw = solved.yaw;
                camPitch = solved.pitch;
                targetCamDist = solved.dist;
                camDist = solved.dist;
                smoothedEffDist = solved.dist;
                smoothedEffPitch = solved.pitch;
                springArmDist = solved.dist;
                snapSpringArmOnNextFrame = true;
              } else {
                autoWarpCam = {
                  baseYaw: spawnViewGuard.baseYaw,
                  basePitch: spawnViewGuard.basePitch,
                  baseDist: spawnViewGuard.baseDist,
                  yaw: solved.yaw,
                  pitch: solved.pitch,
                  dist: solved.dist,
                  timer: 0.85,
                  clearChecked: true,
                  gateYaw: spawnViewGuard.gateYaw,
                  snapOnClear: false,
                  exactWarp: false,
                };
              }
            }
          }
          if (spawnViewGuard.remainingSec <= 0) {
            spawnViewGuard = null;
          }
        }
      } else if (autoLandingCamYaw !== null && !overviewMode && !player.diving && !cinemaFraming && !sittingAtCampfire) {
        const landDiff = normalizeAngle(autoLandingCamYaw - camYaw);
        if (Math.abs(landDiff) < 0.015 || reduceMotion) {
          camYaw = autoLandingCamYaw;
          autoLandingCamYaw = null;
        } else {
          camYaw += landDiff * (1 - Math.exp(-opts.dt * 8.5));
        }
      } else if (panelCamRestore && !overviewMode && !player.diving && !cinemaFraming && !pondFraming && !districtFocus && !drawerFraming && !customizerFraming && !sittingAtCampfire) {
        panelCamRestore.timer -= opts.dt;
        const yawDiff = normalizeAngle(panelCamRestore.yaw - camYaw);
        const pitchDiff = panelCamRestore.pitch - camPitch;
        const distDiff = panelCamRestore.dist - targetCamDist;
        if (
          reduceMotion
          || panelCamRestore.timer <= 0
          || (Math.abs(yawDiff) < 0.012 && Math.abs(pitchDiff) < 0.01 && Math.abs(distDiff) < 0.08)
        ) {
          camYaw = panelCamRestore.yaw;
          camPitch = panelCamRestore.pitch;
          targetCamDist = panelCamRestore.dist;
          if (reduceMotion) {
            camDist = panelCamRestore.dist;
            snapSpringArmOnNextFrame = true;
          }
          panelCamRestore = null;
        } else {
          const restoreLerp = 1 - Math.exp(-opts.dt * 7.2);
          camYaw += yawDiff * restoreLerp;
          camPitch += pitchDiff * restoreLerp;
          targetCamDist += distDiff * restoreLerp;
        }
      } else if (pondFraming && pondFocus && pondFocus.manualOrbitTimer <= 0 && !reduceMotion) {
        // 별빛 연못 구경하기 모드: 수면과 방생 어류를 감상하는 느긋한 시네마틱 오빗 (드래그 시 잠시 멈춤)
        camYaw += opts.dt * 0.13;
      } else if (cinemaFraming) {
        if (cinemaAvoidTargetYaw !== null) {
          const avoidDiff = normalizeAngle(cinemaAvoidTargetYaw - camYaw);
          if (Math.abs(avoidDiff) < 0.03) {
            camYaw = cinemaAvoidTargetYaw;
            cinemaAvoidTargetYaw = null;
          } else {
            const maxStep = opts.dt * 1.45;
            const rawStep = avoidDiff * (1 - Math.exp(-opts.dt * 2.6));
            camYaw += Math.max(-maxStep, Math.min(maxStep, rawStep));
          }
        } else if (!reduceMotion) {
          // 관전 / 작업 동반자 모드: 스포트라이트 대상을 중심으로 잔잔하고 영화적인 느린 오빗
          camYaw += opts.dt * 0.085;
        }
      }
      const interactingClose =
        hasFocusActor
        && focusFraming === "none"
        && opts.cameraMode === "follow"
        && focusDistToPlayer < 9.0;

      const takeoffCharging = overviewMode && player.takeoffPhase === "charge";
      const takeoffAscending = overviewMode && player.takeoffPhase === "ascend";
      const aceChaseFraming = overviewMode
        && player.flying
        && player.takeoffPhase === "none";
      const ascendEase = takeoffAscending
        ? player.takeoffProgress * player.takeoffProgress * (3 - 2 * player.takeoffProgress)
        : 0;

      // 에이스 추격 시점 단일화: 비행 이동 중 별 제독 등 뒤(`player.yaw + π`)로 카메라가 부드럽게 자동 정렬 (마우스 드래그 시 자유 회전)
      if (aceChaseFraming && !opts.inputLocked && player.moveSpeed > 1.5 && chaseManualOrbitTimer <= 0 && !reduceMotion) {
        const behindYaw = player.yaw + Math.PI;
        let chaseYawDiff = behindYaw - camYaw;
        while (chaseYawDiff > Math.PI) chaseYawDiff -= Math.PI * 2;
        while (chaseYawDiff < -Math.PI) chaseYawDiff += Math.PI * 2;
        camYaw += chaseYawDiff * (1 - Math.exp(-opts.dt * 3.8));
      }

      const districtFraming =
        districtFocus !== null
        && !customizerFraming
        && !takeoffCharging
        && !takeoffAscending
        && !player.diving
        && !cinemaFraming
        && !pondFraming
        && !aceChaseFraming
        && !overviewMode
        && !drawerFraming;
      const isSeatedNow = activeSeat !== null || sittingAtCampfire;
      const isRidingNow = activeRide !== null && activeRidePose !== null;
      const campfireWithCompanions = sittingAtCampfire && !opts.inputLocked && (opts.companionCount ?? 0) > 0;
      if (customizerFraming) {
        // 사이드바와 꾸미기 시트 사이의 가시 영역 중심에 착용 대상을 맞춘다.
        const shift = drawerLateralShift(customizerDistance);
        const subjectX = opts.customizerTarget ? opts.customizerTarget.x : player.x;
        const subjectY = opts.customizerTarget
          ? Math.max(-0.05, opts.getGroundHeight(opts.customizerTarget.x, opts.customizerTarget.z))
          : player.y;
        const subjectZ = opts.customizerTarget ? opts.customizerTarget.z : player.z;
        desiredTargetX = subjectX + Math.cos(camYaw) * shift;
        desiredTargetY = subjectY + 0.80;
        desiredTargetZ = subjectZ - Math.sin(camYaw) * shift;
      } else if (takeoffCharging) {
        // 1단계 이륙 충전(`0~0.52s`): 제독 정면 클로즈업으로 귀여운 화이팅 자세를 1:1 중심 고정 포착
        desiredTargetX = player.x;
        desiredTargetY = player.y + 0.55;
        desiredTargetZ = player.z;
      } else if (takeoffAscending) {
        // 2단계 회오리 급상승: 실제 별 제독 높이(`player.y + 0.55`)를 1:1 실시간 추적하며 정점에서 에이스 추격 시점으로 수평 전환
        const ascTargetX = player.x + Math.sin(player.yaw) * 0.9;
        const ascTargetZ = player.z + Math.cos(player.yaw) * 0.9;
        desiredTargetX = player.x + (ascTargetX - player.x) * ascendEase;
        desiredTargetY = player.y + 0.55;
        desiredTargetZ = player.z + (ascTargetZ - player.z) * ascendEase;
      } else if (player.diving) {
        // 별똥별 유성 급강하: 낙하 중인 별 제독을 극적으로 추적하며 착지점으로 급강하
        desiredTargetX = player.x;
        desiredTargetY = player.y + 0.85;
        desiredTargetZ = player.z;
      } else if (cinemaFraming && opts.cinemaTarget) {
        desiredTargetX = opts.cinemaTarget.x;
        desiredTargetY = opts.cinemaTarget.y;
        desiredTargetZ = opts.cinemaTarget.z;
      } else if (pondFraming && pondFocus) {
        // 별빛 연못 구경하기: 수면 중심(`y + 0.15`)을 감성적으로 내려다보는 클로즈업 프레이밍
        const pondGy = Math.max(0.0, opts.getGroundHeight(pondFocus.x, pondFocus.z));
        desiredTargetX = pondFocus.x;
        desiredTargetY = pondGy + 0.15;
        desiredTargetZ = pondFocus.z;
      } else if (aceChaseFraming || overviewMode) {
        // 에이스 추격 시점: 별 제독 중심 + 진행 방향 약간 전방(+0.9m)을 쫓는 박진감 있는 3인칭 비행 프레이밍
        desiredTargetX = player.x + Math.sin(player.yaw) * 0.9;
        desiredTargetY = player.y + 0.55;
        desiredTargetZ = player.z + Math.cos(player.yaw) * 0.9;
      } else if (districtFraming && districtFocus) {
        // 선택 건물 중심 자체에 타깃을 고정하고, 우측 인스펙터 회피 오프셋은 스프링-암 거리 확정 후 finalDist 비례로 적용한다.
        desiredTargetX = districtFocus.x;
        desiredTargetY = districtFocus.y;
        desiredTargetZ = districtFocus.z;
      } else if (drawerFraming && opts.focusActorPos) {
        // 사령관 드로어 2샷 프레이밍: 실제 카메라 거리·FOV·화면비에 비례한 가로 오프셋으로 타깃을 밀어
        // 좁은 광장에서 스프링암이 당겨져도 제독과 사령관이 좌측 드로어 오른쪽 가시 영역 가운데에 나란히 가려짐 없이 잡히도록 배치
        // 자기 자신(단일 제독 `WORLD_ADMIRAL_ACTOR_ID`) 포커스 시에는 `focusDistToPlayer <= 0.25`로 1인 중앙 정렬한다.
        const blendT = focusDistToPlayer > 0.25 && focusDistToPlayer < 12.0 ? 0.50 : 1.0;
        const baseX = player.x + (opts.focusActorPos.x - player.x) * blendT;
        const baseZ = player.z + (opts.focusActorPos.z - player.z) * blendT;
        const baseGy = Math.max(-0.05, opts.getGroundHeight(baseX, baseZ));
        // 스프링암이 당긴 실제 거리에서 사령관·제독 몸 전체가 가시 영역 안에 투영되도록 가로 이동·FOV를 맞춘다.
        const focusFitGy = Math.max(-0.05, opts.getGroundHeight(opts.focusActorPos.x, opts.focusActorPos.z));
        const fit = solveDrawerTwoShotFit(
          camYaw,
          smoothedEffPitch,
          Math.min(smoothedEffDist, springArmDist),
          baseX,
          baseGy + 1.05,
          baseZ,
          opts.focusActorPos.x,
          focusFitGy + 0.95,
          opts.focusActorPos.z,
          player.x,
          player.y + 0.85,
          player.z,
          blendT < 1,
        );
        if (!Number.isFinite(drawerAppliedShift) || Math.abs(fit.shift - drawerAppliedShift) > DRAWER_FIT_SHIFT_DEADBAND) {
          drawerAppliedShift = fit.shift;
        }
        const drawerLatShift = drawerAppliedShift;
        drawerFitFov = Math.max(DRAWER_BASE_FOV, Math.min(DRAWER_MAX_FIT_FOV, drawerFovForK(fit.k)));
        desiredTargetX = baseX + Math.cos(camYaw) * drawerLatShift;
        desiredTargetY = baseGy + 1.05;
        desiredTargetZ = baseZ - Math.sin(camYaw) * drawerLatShift;
      } else if (isRidingNow && activeRidePose) {
        desiredTargetX = activeRidePose.x;
        desiredTargetY = activeRidePose.y + (activeRidePose.seatHeight ?? 0) + (activeRidePose.camera?.targetHeight ?? 1.0);
        desiredTargetZ = activeRidePose.z;
      } else if (isSeatedNow && !opts.inputLocked) {
        const seat = activeSeat ?? CAMPFIRE_SEAT_SPEC;
        if (seat.id === CAMPFIRE_SEAT_ID) {
          desiredTargetX = (CAMPFIRE_BENCH_X + CAMPFIRE_FIRE_X) * 0.5;
          desiredTargetY = gy + (seat.yOffset ?? 0) * 0.5 + (campfireWithCompanions ? 0.85 : 0.92);
          desiredTargetZ = campfireWithCompanions
            ? CAMPFIRE_BENCH_Z * 0.35 + CAMPFIRE_FIRE_Z * 0.65
            : (CAMPFIRE_BENCH_Z + CAMPFIRE_FIRE_Z) * 0.5;
        } else {
          desiredTargetX = seat.x + (seat.faceX - seat.x) * 0.18;
          desiredTargetY = gy + (seat.yOffset ?? 0) + (seat.camera?.lookHeight ?? 0.9);
          desiredTargetZ = seat.z + (seat.faceZ - seat.z) * 0.18;
        }
      } else if (interactingClose && opts.focusActorPos) {
        desiredTargetX = player.x + (opts.focusActorPos.x - player.x) * 0.42;
        desiredTargetZ = player.z + (opts.focusActorPos.z - player.z) * 0.42;
      }
      const inFocusFraming = drawerFraming || customizerFraming || pondFraming;
      const finiteGy = Number.isFinite(gy) ? gy : 0.44;
      const minValidTargetY = Math.max(-2.0, finiteGy - 1.5);
      const maxValidTargetY = Math.max(finiteGy + 64.0, FLIGHT_MAX_WORLD_ALT + 16.0);
      const safeDesiredX = Number.isFinite(desiredTargetX) ? desiredTargetX : player.x;
      const safeDesiredY = Number.isFinite(desiredTargetY)
        ? Math.max(minValidTargetY, Math.min(maxValidTargetY, desiredTargetY))
        : finiteGy + 1.12;
      const safeDesiredZ = Number.isFinite(desiredTargetZ) ? desiredTargetZ : player.z;
      const targetOutOfRange =
        !Number.isFinite(cameraTarget.x)
        || !Number.isFinite(cameraTarget.y)
        || !Number.isFinite(cameraTarget.z)
        || cameraTarget.y < minValidTargetY
        || cameraTarget.y > maxValidTargetY;
      if (snapCameraTargetOnNextFrame || targetOutOfRange) {
        cameraTarget.set(safeDesiredX, safeDesiredY, safeDesiredZ);
        if (opts.lifecycle === "open") {
          snapCameraTargetOnNextFrame = false;
        }
      } else {
        const targetLerp = reduceMotion
          ? 1
          : Math.max(
              0,
              Math.min(
                1,
                1 - Math.exp(-opts.dt * (takeoffCharging ? 15.0 : takeoffAscending ? 16.0 : player.diving ? 10.5 : aceChaseFraming ? 12.5 : cinemaFraming ? 2.2 : overviewMode ? 5.8 : sittingAtCampfire ? 4.5 : inFocusFraming ? 7.2 : 8.5)),
              ),
            );
        cameraTarget.x += (safeDesiredX - cameraTarget.x) * targetLerp;
        // 이륙 상승 구간에는 타깃 Y를 1:1 직접 동기화해 빙글빙글 오르는 제독이 절대 화면 아래로 밀리지 않도록 보장
        if (takeoffAscending) {
          cameraTarget.y = safeDesiredY;
        } else {
          cameraTarget.y = Math.max(
            minValidTargetY,
            Math.min(maxValidTargetY, cameraTarget.y + (safeDesiredY - cameraTarget.y) * targetLerp),
          );
        }
        cameraTarget.z += (safeDesiredZ - cameraTarget.z) * targetLerp;
      }

      // 줌 거리 및 추적↔조망↔2단계 이륙↔에이스 추격↔하늘 비행↔유성 급강하↔구역 포커스↔RPG/드로어/드레스업/시네마/연못↔불멍 전환 보간
      const zoomLerp = reduceMotion ? 1 : 1 - Math.exp(-opts.dt * 10.0);
      camDist += (targetCamDist - camDist) * zoomLerp;

      // 상승 구간 로우앵글 곡선: 약간 아래-뒤쪽에서 올려다보며 동반 상승 → 정점에서 에이스 추격 수평 시점으로 자연 합류
      const ascendLowAngleWave = takeoffAscending
        ? Math.sin(Math.min(1, player.takeoffProgress / 0.86) * Math.PI)
        : 0;

      const focusDist = interactingClose ? Math.min(camDist, 7.6) : camDist;
      const desiredEffDist =
        customizerFraming
          ? customizerDistance
          : takeoffCharging
            ? 4.9
            : takeoffAscending
              ? 4.9 + (chaseDist - 4.9) * ascendEase
              : player.diving
                ? Math.max(camDist, 12.5 + Math.min(24.0, player.flightAlt) * 0.95)
                : cinemaFraming && opts.cinemaTarget
                  ? opts.cinemaTarget.dist
                  : pondFraming && pondFocus
                    ? pondFocus.dist
                    : aceChaseFraming || overviewMode
                      ? chaseDist
                      : districtFraming && districtFocus
                        ? districtFocus.dist
                        : drawerFraming
                          ? drawerResolvedDist
                          : isRidingNow && activeRidePose?.camera?.dist !== undefined
                            ? activeRidePose.camera.dist
                            : isSeatedNow && !opts.inputLocked
                              ? (activeSeat && activeSeat.id !== CAMPFIRE_SEAT_ID
                                  ? (activeSeat.camera?.dist ?? 4.6)
                                  : (campfireWithCompanions ? 4.9 + Math.min(3.3, (opts.companionCount ?? 0) * 0.44) : 4.45))
                              : opts.cameraMode === "orbit"
                                ? Math.max(28, camDist * 2.65)
                                : focusDist;
      const desiredEffPitch =
        customizerFraming
          ? 0.24
          : takeoffCharging
            ? 0.14
            : takeoffAscending
              ? (0.14 + (chasePitch - 0.14) * ascendEase) - ascendLowAngleWave * 0.30
              : player.diving
                ? Math.max(camPitch, 0.34 + Math.min(0.45, player.flightAlt * 0.028))
                : cinemaFraming && opts.cinemaTarget
                  ? opts.cinemaTarget.pitch
                  : pondFraming && pondFocus
                    ? pondFocus.pitch
                    : aceChaseFraming || overviewMode
                      ? chasePitch
                      : districtFraming && districtFocus
                        ? districtFocus.pitch
                        : drawerFraming
                          ? drawerResolvedPitch
                          : isRidingNow && activeRidePose?.camera?.pitch !== undefined
                            ? activeRidePose.camera.pitch
                            : isSeatedNow && !opts.inputLocked
                              ? (activeSeat && activeSeat.id !== CAMPFIRE_SEAT_ID
                                  ? (activeSeat.camera?.pitch ?? 0.25)
                                  : (campfireWithCompanions ? 0.37 : 0.26))
                              : opts.cameraMode === "orbit"
                                ? Math.max(0.54, camPitch)
                                : camPitch;
      const modeLerp = reduceMotion
        ? 1
        : 1 - Math.exp(-opts.dt * (takeoffCharging ? 12.5 : takeoffAscending ? 13.5 : player.diving ? 6.8 : aceChaseFraming || overviewMode ? 7.5 : cinemaFraming ? 2.2 : isSeatedNow ? 4.5 : inFocusFraming ? 7.2 : 9.0));
      smoothedEffDist += (desiredEffDist - smoothedEffDist) * modeLerp;
      smoothedEffPitch += (desiredEffPitch - smoothedEffPitch) * modeLerp;

      // 질주(`Shift` 44→49) · 이륙 줌인(`42→52`) · 에이스 추격(`52→60`) · 링 통과 부스트(+6°) · 유성 급강하(`54`) 동적 FOV 부드러운 보간
      const ringBurstFov = skyBoostBurstTimer > 0 ? Math.min(1, skyBoostBurstTimer / 0.45) * 6 : 0;
      const rawDesiredFov =
        takeoffCharging
          ? 42
          : takeoffAscending
            ? 42 + 10 * ascendEase
            : player.diving
              ? 54
              : cinemaFraming || pondFraming
                ? 42
                : aceChaseFraming || overviewMode
                  ? (player.sprinting && player.moveSpeed > 2 ? 60 : 52) + ringBurstFov
                  : drawerFraming && opts.focusActorPos
                    ? drawerFitFov
                    : isRidingNow && activeRidePose?.camera?.fov !== undefined
                      ? activeRidePose.camera.fov
                      : isSeatedNow && !opts.inputLocked
                        ? (activeSeat?.camera?.fov ?? 42)
                        : player.sprinting && player.walking
                          ? 49
                          : 44;
      // (#10) 저모션 모드에서는 급격한 FOV 변화폭을 25% 수준으로 부드럽게 완화 (포토 모드 수동 FOV는 즉시 반영)
      // 드로어 2샷 투영 맞춤 FOV는 연출이 아니라 가시 영역 보장값이라 저모션 완화 없이 그대로 쓴다.
      const desiredFov = photoFovOverride !== null
        ? photoFovOverride
        : reduceMotion && !(drawerFraming && opts.focusActorPos) ? 44 + (rawDesiredFov - 44) * 0.25 : rawDesiredFov;
      const fovLerp = 1 - Math.exp(-opts.dt * (reduceMotion ? 4.5 : 7.5));
      smoothedFov += (desiredFov - smoothedFov) * fovLerp;

      let effDist = smoothedEffDist;
      let effPitch = smoothedEffPitch;
      let effYaw = camYaw;
      let effFov = smoothedFov;

      // 배럴롤 시 가벼운 카메라 흔들림/기울임 피드백 (저모션 모드에서는 25%로 완화)
      let barrelCamJitterY = 0;
      if (player.barrelRollTimer > 0 && aceChaseFraming) {
        const rollPhase = 1 - player.barrelRollTimer / BARREL_ROLL_SEC;
        const rollScale = reduceMotion ? 0.25 : 1.0;
        barrelCamJitterY = Math.sin(rollPhase * Math.PI * 2) * 0.22 * rollScale;
        effYaw += Math.sin(rollPhase * Math.PI) * 0.045 * barrelRollDir * rollScale;
      }

      if (!reduceMotion) {
        if (opts.lifecycle === "escaping") {
          const ease = Math.pow(cineProgress, 2);
          effDist += 52 * ease;
          effPitch += (1.20 - effPitch) * ease;
          effYaw += 1.0 * ease;
          effFov = 46 + 22 * ease;
        }
      }

      if (Math.abs(opts.camera.fov - effFov) > 0.05) {
        opts.camera.fov = effFov;
        opts.camera.updateProjectionMatrix();
      }

      // 카메라 스프링-암(Spring-Arm) 0-GC 차폐 회피:
      // 1) 경량 실린더 차폐체(가로등·나무·건물·석문 기둥) 3-위스커(중앙/좌/우 프러스텀 여백) 스윕
      // 2) setCameraOccluders(objects)로 등록된 3D 메시/InstancedMesh(석문·담장·대형 수관) Box3 브로드페이즈 + 4-위스커 레이캐스트
      let finalDist = effDist;
      const snapTerrainSightLift = snapSpringArmOnNextFrame || reduceMotion;
      const hasCylinderOccluders = opts.getCameraOccluders !== undefined;
      const hasMeshOccluders = occSourceObjects.length > 0;
      const useSpringArm =
        (opts.lifecycle === "open" || opts.lifecycle === "diving")
        && !overviewMode
        && !pondFraming
        && !player.diving
        && (opts.cameraMode === "follow" || opts.cameraMode === "orbit")
        && (hasCylinderOccluders || hasMeshOccluders);
      if (useSpringArm) {
        const isOrbitOverview =
          opts.cameraMode === "orbit"
          && !drawerFraming
          && !customizerFraming
          && !districtFraming;
        const armOriginX = districtFraming && districtFocus ? districtFocus.x : cameraTarget.x;
        const armOriginY = districtFraming && districtFocus ? districtFocus.y : cameraTarget.y;
        const armOriginZ = districtFraming && districtFocus ? districtFocus.z : cameraTarget.z;
        const exclBuilding = districtFraming && districtFocus ? districtFocus : null;
        const exclCenterR2 = exclBuilding ? Math.pow(Math.max(1.2, exclBuilding.radius * 0.55), 2) : 0;
        const exclHitR2 = exclBuilding ? Math.pow(exclBuilding.radius * 0.72 + 0.28, 2) : 0;

        const cosPitch = Math.cos(effPitch);
        const dirX = Math.sin(effYaw) * cosPitch;
        const dirY = Math.sin(effPitch);
        const dirZ = Math.cos(effYaw) * cosPitch;
        const rightX = Math.cos(effYaw);
        const rightZ = -Math.sin(effYaw);
        const baseCamX = armOriginX + dirX * effDist;
        const baseCamY = armOriginY + dirY * effDist;
        const baseCamZ = armOriginZ + dirZ * effDist;
        const curOccRef = hasCylinderOccluders ? opts.getCameraOccluders!() : null;
        const curOccLen = curOccRef ? curOccRef.length : 0;
        const exclX = exclBuilding ? exclBuilding.x : Number.NaN;
        const exclZ = exclBuilding ? exclBuilding.z : Number.NaN;
        const exclR = exclBuilding ? exclBuilding.radius : 0;
        const sameExcl = exclBuilding
          ? (Math.abs(exclX - lastSpringArmExclX) < 1e-5 && Math.abs(exclZ - lastSpringArmExclZ) < 1e-5 && Math.abs(exclR - lastSpringArmExclR) < 1e-5)
          : Number.isNaN(lastSpringArmExclX);
        const drawerArmActive = drawerFraming && opts.focusActorPos !== null;
        const manualYawDelta = pendingManualYawDelta;
        pendingManualYawDelta = 0;
        const manualGroundFollow =
          opts.cameraMode === "follow"
          && !drawerArmActive
          && !customizerFraming
          && !districtFraming
          && !cinemaFraming
          && !aceChaseFraming
          && !player.flying
          && !takeoffCharging
          && !takeoffAscending
          && autoDialogueYaw === null
          && !sittingAtCampfire
          && (Math.abs(manualYawDelta) > 1e-4 || focusManualOrbitTimer > 0);
        if (snapSpringArmOnNextFrame || !manualGroundFollow) {
          springArmLookaheadDir = 0;
          springArmLookaheadWeight = 0;
        } else if (!reduceMotion) {
          if (Math.abs(manualYawDelta) > 1e-4) {
            springArmLookaheadDir = manualYawDelta > 0 ? 1 : -1;
            springArmLookaheadWeight += (1 - springArmLookaheadWeight) * (1 - Math.exp(-opts.dt * 14.0));
          } else if (springArmLookaheadWeight > 0) {
            springArmLookaheadWeight *= Math.exp(-opts.dt * 4.0);
            if (springArmLookaheadWeight < 1e-3) {
              springArmLookaheadWeight = 0;
              springArmLookaheadDir = 0;
            }
          }
        } else {
          springArmLookaheadWeight = 0;
          springArmLookaheadDir = 0;
        }
        const lookaheadActive =
          manualGroundFollow
          && !snapSpringArmOnNextFrame
          && !reduceMotion
          && springArmLookaheadWeight > 1e-3
          && springArmLookaheadDir !== 0;
        let drawerArmBaseX = 0;
        let drawerArmBaseY = 0;
        let drawerArmBaseZ = 0;
        if (drawerArmActive) {
          const blendT = focusDistToPlayer > 0.25 && focusDistToPlayer < 12.0 ? 0.50 : 1.0;
          drawerArmBaseX = player.x + (opts.focusActorPos!.x - player.x) * blendT;
          drawerArmBaseZ = player.z + (opts.focusActorPos!.z - player.z) * blendT;
          drawerArmBaseY = Math.max(-0.05, opts.getGroundHeight(drawerArmBaseX, drawerArmBaseZ)) + 1.05;
        }
        const canReuseSpringArm =
          lastSpringArmValid
          && !occBoundsDirty
          && !snapSpringArmOnNextFrame
          && sameExcl
          && isOrbitOverview === lastSpringArmOrbit
          && drawerArmActive === lastSpringArmDrawer
          && (
            !drawerArmActive
            || (
              Math.abs(drawerArmBaseX - lastSpringArmDrawerX) < 1e-4
              && Math.abs(drawerArmBaseZ - lastSpringArmDrawerZ) < 1e-4
              && Math.abs(drawerScreenCenterNdc - lastSpringArmDrawerCenter) < 1e-3
              && Math.abs(drawerAspect - lastSpringArmDrawerAspect) < 1e-3
            )
          )
          && occCacheVersion === lastSpringArmOccVersion
          && curOccRef === lastSpringArmOccRef
          && curOccLen === lastSpringArmOccLen
          && (lookaheadActive ? springArmLookaheadDir : 0) === lastSpringArmLookaheadDir
          && Math.abs(armOriginX - lastSpringArmOriginX) < 1e-4
          && Math.abs(armOriginY - lastSpringArmOriginY) < 1e-4
          && Math.abs(armOriginZ - lastSpringArmOriginZ) < 1e-4
          && Math.abs(effYaw - lastSpringArmYaw) < 1e-4
          && Math.abs(effPitch - lastSpringArmPitch) < 1e-4
          && Math.abs(effDist - lastSpringArmDist) < 1e-4;

        let minAllowedDist = effDist;
        let softMinAllowed = effDist;

        if (canReuseSpringArm) {
          minAllowedDist = lastSpringArmMinAllowed;
          softMinAllowed = lastSpringArmSoftMinAllowed;
        } else if (drawerArmActive) {
          // `cameraTarget`은 이전 프레임 `springArmDist` 기준 가로 이동을 품고 있으므로,
          // 스프링암 판정은 `effDist` 자체의 목표 가로 이동으로 `resolveDrawerTwoShotView`와 동일한
          // 카메라 위치를 검사해 전환 중 일시 당김이 `2.45m`에 고착되는 피드백 루프를 원천 차단한다.
          const focusActor = opts.focusActorPos!;
          const focusFitGy = Math.max(-0.05, opts.getGroundHeight(focusActor.x, focusActor.z));
          const desiredFitShift = solveDrawerTwoShotFit(
            effYaw,
            effPitch,
            effDist,
            drawerArmBaseX,
            drawerArmBaseY,
            drawerArmBaseZ,
            focusActor.x,
            focusFitGy + 0.95,
            focusActor.z,
            player.x,
            player.y + 0.85,
            player.z,
            focusDistToPlayer < 12.0,
          ).shift;
          const desiredCamX = drawerArmBaseX + rightX * desiredFitShift + dirX * effDist;
          const desiredCamY = drawerArmBaseY + dirY * effDist;
          const desiredCamZ = drawerArmBaseZ + rightZ * desiredFitShift + dirZ * effDist;
          let drawerClear = measureDrawerSpringArmClearance(
            drawerArmBaseX,
            drawerArmBaseY,
            drawerArmBaseZ,
            desiredCamX,
            desiredCamY,
            desiredCamZ,
            effDist,
          );
          if (drawerClear < effDist - 0.3) {
            const pulledFitShift = solveDrawerTwoShotFit(
              effYaw,
              effPitch,
              drawerClear,
              drawerArmBaseX,
              drawerArmBaseY,
              drawerArmBaseZ,
              focusActor.x,
              focusFitGy + 0.95,
              focusActor.z,
              player.x,
              player.y + 0.85,
              player.z,
              focusDistToPlayer < 12.0,
            ).shift;
            const pulledClear = measureDrawerSpringArmClearance(
              drawerArmBaseX,
              drawerArmBaseY,
              drawerArmBaseZ,
              drawerArmBaseX + rightX * pulledFitShift + dirX * drawerClear,
              drawerArmBaseY + dirY * drawerClear,
              drawerArmBaseZ + rightZ * pulledFitShift + dirZ * drawerClear,
              drawerClear,
            );
            if (pulledClear < drawerClear) drawerClear = pulledClear;
          }
          minAllowedDist = drawerClear;
          lastSpringArmValid = true;
          lastSpringArmOriginX = armOriginX;
          lastSpringArmOriginY = armOriginY;
          lastSpringArmOriginZ = armOriginZ;
          lastSpringArmYaw = effYaw;
          lastSpringArmPitch = effPitch;
          lastSpringArmDist = effDist;
          lastSpringArmOrbit = isOrbitOverview;
          lastSpringArmExclX = exclX;
          lastSpringArmExclZ = exclZ;
          lastSpringArmExclR = exclR;
          lastSpringArmOccVersion = occCacheVersion;
          lastSpringArmOccRef = curOccRef;
          lastSpringArmOccLen = curOccLen;
          lastSpringArmDrawer = true;
          lastSpringArmDrawerX = drawerArmBaseX;
          lastSpringArmDrawerZ = drawerArmBaseZ;
          lastSpringArmDrawerCenter = drawerScreenCenterNdc;
          lastSpringArmDrawerAspect = drawerAspect;
          lastSpringArmMinAllowed = minAllowedDist;
          lastSpringArmSoftMinAllowed = effDist;
          lastSpringArmLookaheadDir = 0;
        } else {
        if (hasCylinderOccluders) {
          let occluders: readonly CameraOccluder[];
          if (opts.queryCameraOccludersInBox) {
            let qMinX = Math.min(armOriginX, baseCamX);
            let qMaxX = Math.max(armOriginX, baseCamX);
            let qMinZ = Math.min(armOriginZ, baseCamZ);
            let qMaxZ = Math.max(armOriginZ, baseCamZ);
            if (lookaheadActive) {
              const lookMidYaw = effYaw + springArmLookaheadDir * (SPRING_ARM_LOOKAHEAD_ARC * 0.5);
              const lookEndYaw = effYaw + springArmLookaheadDir * SPRING_ARM_LOOKAHEAD_ARC;
              const lookMidCamX = armOriginX + Math.sin(lookMidYaw) * cosPitch * effDist;
              const lookMidCamZ = armOriginZ + Math.cos(lookMidYaw) * cosPitch * effDist;
              const lookEndCamX = armOriginX + Math.sin(lookEndYaw) * cosPitch * effDist;
              const lookEndCamZ = armOriginZ + Math.cos(lookEndYaw) * cosPitch * effDist;
              qMinX = Math.min(qMinX, lookMidCamX, lookEndCamX);
              qMaxX = Math.max(qMaxX, lookMidCamX, lookEndCamX);
              qMinZ = Math.min(qMinZ, lookMidCamZ, lookEndCamZ);
              qMaxZ = Math.max(qMaxZ, lookMidCamZ, lookEndCamZ);
            }
            opts.queryCameraOccludersInBox(qMinX - 1.6, qMinZ - 1.6, qMaxX + 1.6, qMaxZ + 1.6, occCylinderQueryScratch);
            occluders = occCylinderQueryScratch;
          } else {
            occluders = curOccRef!;
          }
          if (occluders.length > 0) {
            const topDirY = effDist > 0.001 ? (baseCamY + 0.34 - armOriginY) / effDist : dirY;
            for (let i = 0; i < occluders.length; i += 1) {
              const occ = occluders[i]!;
              if (occ.kind === "foliage") continue;
              if (exclBuilding) {
                const exDx = occ.x - exclBuilding.x;
                const exDz = occ.z - exclBuilding.z;
                if (exDx * exDx + exDz * exDz <= exclCenterR2) continue;
              }
              const occBaseY = occ.baseY ?? opts.getGroundHeight(occ.x, occ.z);
              const occMinY = occBaseY + (occ.minY ?? 0);
              const occMaxY = occBaseY + occ.height + 0.42;
              const isTree = occ.kind === "tree";
              const coreR2 = occ.radius * occ.radius * 0.68;

              // w = 0 (중앙), -1 (좌 프러스텀), +1 (우 프러스텀) — 정확한 3D 수직 실린더 구간 교차로 수목 수관 침범 차단
              for (let w = -1; w <= 1; w += 1) {
                const origLat = w * 0.14;
                const endLat = w * 0.62;
                const ox = armOriginX + rightX * origLat;
                const oz = armOriginZ + rightZ * origLat;
                const ex = baseCamX + rightX * endLat;
                const ez = baseCamZ + rightZ * endLat;
                const padR = occ.radius + (isTree ? (w === 0 ? 0.56 : 0.36) : (w === 0 ? 0.42 : 0.24));
                const pulled = computeCylinderSegmentClearance(
                  ox,
                  armOriginY,
                  oz,
                  ex - ox,
                  ez - oz,
                  dirY,
                  effDist,
                  occ.x,
                  occ.z,
                  padR,
                  coreR2,
                  occMinY,
                  occMaxY,
                  MIN_SPRING_ARM_DIST,
                  0.42,
                  isTree ? 1.08 : 1.0,
                );
                if (pulled < minAllowedDist) {
                  minAllowedDist = pulled;
                }
              }
              // 4번째 상단 위스커(+0.34m, 석문 상인방·수목 수관 돌출부 해석적 검사)
              const topPulled = computeCylinderSegmentClearance(
                armOriginX,
                armOriginY,
                armOriginZ,
                baseCamX - armOriginX,
                baseCamZ - armOriginZ,
                topDirY,
                effDist,
                occ.x,
                occ.z,
                occ.radius + (isTree ? 0.56 : 0.42),
                coreR2,
                occMinY,
                occMaxY,
                MIN_SPRING_ARM_DIST,
                0.42,
                isTree ? 1.08 : 1.0,
              );
              if (topPulled < minAllowedDist) {
                minAllowedDist = topPulled;
              }
              // 최종 카메라 렌즈 좌표 자체가 수목 수관·건물·석문 실린더 내부에 파묻히지 않도록 2차 차단
              const isSolidTall =
                isTree
                || occ.kind === "building"
                || occ.kind === "gate"
                || occ.kind === "wall"
                || occ.height >= 2.2;
              if (isSolidTall) {
                const probeCamX = armOriginX + dirX * minAllowedDist;
                const probeCamY = armOriginY + dirY * minAllowedDist;
                const probeCamZ = armOriginZ + dirZ * minAllowedDist;
                const lensPad = occ.radius + (isTree ? 0.72 : 0.58);
                const camDx = probeCamX - occ.x;
                const camDz = probeCamZ - occ.z;
                if (
                  camDx * camDx + camDz * camDz < lensPad * lensPad
                  && probeCamY >= occMinY - 0.45
                  && probeCamY <= occMaxY + 0.35
                ) {
                  const centerDist = Math.hypot(occ.x - armOriginX, occ.z - armOriginZ);
                  const safePull = Math.max(MIN_SPRING_ARM_DIST, centerDist - lensPad - 0.35);
                  if (safePull < minAllowedDist) {
                    minAllowedDist = safePull;
                  }
                }
              }
              if (lookaheadActive) {
                const softPulled = computeCylinderLookaheadClearance(
                  armOriginX,
                  armOriginY,
                  armOriginZ,
                  effYaw,
                  cosPitch,
                  dirY,
                  topDirY,
                  effDist,
                  springArmLookaheadDir,
                  occ.x,
                  occ.z,
                  occ.radius + (isTree ? 0.56 : 0.42),
                  occ.radius + (isTree ? 0.36 : 0.24),
                  isTree,
                  coreR2,
                  occMinY,
                  occMaxY,
                  MIN_SPRING_ARM_DIST,
                );
                if (softPulled < softMinAllowed) {
                  softMinAllowed = softPulled;
                }
              }
            }
          }
        }

        if (hasMeshOccluders) {
          if (occBoundsDirty) {
            rebuildOccluderCache();
          }
          if (occMeshList.length > 0) {
            occDesiredCam.set(baseCamX, baseCamY, baseCamZ);
            occSegmentBox.makeEmpty();
            occRayOrigin.set(armOriginX, armOriginY, armOriginZ);
            occSegmentBox.expandByPoint(occRayOrigin);
            occSegmentBox.expandByPoint(occDesiredCam);
            occSegmentBox.expandByScalar(0.85);

            occCandidates.length = 0;
            for (let i = 0; i < occMeshList.length; i += 1) {
              const mesh = occMeshList[i]!;
              if (!mesh.visible) continue;
              const box = occMeshBounds[i];
              if (box && occSegmentBox.intersectsBox(box)) {
                occCandidates.push(mesh);
              }
            }

            if (occCandidates.length > 0) {
              // 4-위스커: 중앙(0), 좌(-0.62), 우(+0.62), 상단(+0.34m, 석문 상인방·수목 수관 감지)
              for (let p = 0; p < 4; p += 1) {
                const origLat = p === 1 ? -0.14 : p === 2 ? 0.14 : 0;
                const endLat = p === 1 ? -0.62 : p === 2 ? 0.62 : 0;
                const endLiftY = p === 3 ? 0.34 : 0;

                occRayOrigin.set(
                  armOriginX + rightX * origLat,
                  armOriginY,
                  armOriginZ + rightZ * origLat,
                );
                occRayDir.set(
                  baseCamX + rightX * endLat - occRayOrigin.x,
                  baseCamY + endLiftY - occRayOrigin.y,
                  baseCamZ + rightZ * endLat - occRayOrigin.z,
                );
                const probeLen = occRayDir.length();
                if (probeLen <= 0.3) continue;
                occRayDir.multiplyScalar(1 / probeLen);

                occRaycaster.near = isOrbitOverview ? 0.65 : 0.25;
                occRaycaster.far = Math.min(probeLen, minAllowedDist + 0.45);
                occRaycaster.set(occRayOrigin, occRayDir);
                occHits.length = 0;
                occRaycaster.intersectObjects(occCandidates, false, occHits);
                for (let hi = 0; hi < occHits.length; hi += 1) {
                  const hit = occHits[hi]!;
                  if (exclBuilding) {
                    const hx = hit.point.x - exclBuilding.x;
                    const hz = hit.point.z - exclBuilding.z;
                    if (hx * hx + hz * hz <= exclHitR2) continue;
                  }
                  const pulled = Math.min(effDist, Math.max(MIN_SPRING_ARM_DIST, hit.distance - 0.44));
                  if (pulled < minAllowedDist) {
                    minAllowedDist = pulled;
                  }
                  break;
                }
              }
              occHits.length = 0;
              occCandidates.length = 0;
            }
          }
        }
        lastSpringArmValid = true;
        lastSpringArmOriginX = armOriginX;
        lastSpringArmOriginY = armOriginY;
        lastSpringArmOriginZ = armOriginZ;
        lastSpringArmYaw = effYaw;
        lastSpringArmPitch = effPitch;
        lastSpringArmDist = effDist;
        lastSpringArmOrbit = isOrbitOverview;
        lastSpringArmExclX = exclX;
        lastSpringArmExclZ = exclZ;
        lastSpringArmExclR = exclR;
        lastSpringArmOccVersion = occCacheVersion;
        lastSpringArmOccRef = curOccRef;
        lastSpringArmOccLen = curOccLen;
        lastSpringArmDrawer = false;
        lastSpringArmMinAllowed = minAllowedDist;
        lastSpringArmSoftMinAllowed = softMinAllowed;
        lastSpringArmLookaheadDir = lookaheadActive ? springArmLookaheadDir : 0;
        }

        if (snapSpringArmOnNextFrame) {
          springArmDist = Math.min(effDist, minAllowedDist);
          snapSpringArmOnNextFrame = false;
        } else if (manualGroundFollow) {
          const weightedSoftDist =
            !reduceMotion && springArmLookaheadWeight > 0 && softMinAllowed < effDist
              ? effDist - (effDist - softMinAllowed) * springArmLookaheadWeight
              : effDist;
          const targetArmDist = Math.min(minAllowedDist, weightedSoftDist);
          const armLerp = reduceMotion
            ? 1
            : 1 - Math.exp(-opts.dt * (targetArmDist < springArmDist ? 22.0 : 4.8));
          springArmDist += (targetArmDist - springArmDist) * armLerp;
          // 수동 지상 follow에서 실제 충돌 상한을 어떤 프레임에서도 초과하지 않는다.
          if (springArmDist > minAllowedDist) {
            springArmDist = minAllowedDist;
          }
        } else {
          const armLerp = reduceMotion
            ? 1
            : 1 - Math.exp(-opts.dt * (minAllowedDist < springArmDist ? 22.0 : drawerArmActive ? 8.0 : 4.8));
          springArmDist += (minAllowedDist - springArmDist) * armLerp;
        }
        finalDist = Math.min(effDist, springArmDist);
        const focusClearMode =
          focusManualOrbitTimer <= 0 && autoDialogueYaw === null
            ? (drawerFraming && opts.focusActorPos !== null ? 1 : customizerFraming ? 2 : 0)
            : 0;
        if (focusClearMode !== 0) {
          const focusSubjX = focusClearMode === 1
            ? opts.focusActorPos!.x
            : (opts.customizerTarget ? opts.customizerTarget.x : player.x);
          const focusSubjZ = focusClearMode === 1
            ? opts.focusActorPos!.z
            : (opts.customizerTarget ? opts.customizerTarget.z : player.z);
          const focusSubjY = focusClearMode === 1
            ? 0
            : (opts.customizerTarget ? Math.max(-0.05, opts.getGroundHeight(opts.customizerTarget.x, opts.customizerTarget.z)) : player.y);
          const canReuseFocusClear =
            lastFocusClearValid
            && !occBoundsDirty
            && focusClearMode === lastFocusClearMode
            && occCacheVersion === lastFocusClearOccVersion
            && curOccRef === lastFocusClearOccRef
            && curOccLen === lastFocusClearOccLen
            && Math.abs(effYaw - lastFocusClearYaw) < 1e-4
            && Math.abs(effPitch - lastFocusClearPitch) < 1e-4
            && Math.abs(effDist - lastFocusClearDist) < 1e-4
            && Math.abs(minAllowedDist - lastFocusClearMinAllowed) < 1e-4
            && Math.abs(drawerResolvedDist - lastFocusClearResolvedDist) < 1e-4
            && Math.abs(focusSubjX - lastFocusClearSubjX) < 1e-4
            && Math.abs(focusSubjY - lastFocusClearSubjY) < 1e-4
            && Math.abs(focusSubjZ - lastFocusClearSubjZ) < 1e-4
            && Math.abs(player.x - lastFocusClearPlayerX) < 1e-4
            && Math.abs(player.z - lastFocusClearPlayerZ) < 1e-4
            && Math.abs(drawerScreenCenterNdc - lastFocusClearDrawerCenterNdc) < 1e-3
            && Math.abs(drawerAspect - lastFocusClearAspect) < 1e-3;
          if (!canReuseFocusClear) {
            let customizerFoliageBlocked = false;
            if (focusClearMode === 2) {
              const checkY = focusSubjY + 0.85;
              customizerFoliageBlocked =
                Math.min(
                  measureYawClearance(effYaw, effPitch, focusSubjX, checkY, focusSubjZ, effDist, undefined, true),
                  measureYawClearance(effYaw + 0.20, effPitch, focusSubjX, checkY, focusSubjZ, effDist, undefined, true),
                ) < effDist * 0.88;
            }
            let drawerActorBlocked = false;
            if (focusClearMode === 1) {
              const focusActor = opts.focusActorPos!;
              const blendT = focusDistToPlayer > 0.25 && focusDistToPlayer < 12.0 ? 0.50 : 1.0;
              const midX = player.x + (focusActor.x - player.x) * blendT;
              const midZ = player.z + (focusActor.z - player.z) * blendT;
              const midY = Math.max(-0.05, opts.getGroundHeight(midX, midZ)) + 1.05;
              const focusGy = Math.max(-0.05, opts.getGroundHeight(focusActor.x, focusActor.z));
              const drawerLatShift = solveDrawerTwoShotFit(
                effYaw,
                effPitch,
                effDist,
                midX,
                midY,
                midZ,
                focusActor.x,
                focusGy + 0.95,
                focusActor.z,
                player.x,
                player.y + 0.85,
                player.z,
                blendT < 1,
              ).shift;
              drawerActorBlocked = measureDrawerActorClearance(
                effYaw,
                effDist,
                effPitch,
                drawerLatShift,
                midX,
                midY,
                midZ,
                focusActor.x,
                focusGy + 1.15,
                focusActor.z,
                player.x,
                player.z,
                blendT < 1,
              ) < effDist * 0.85;
              // 실제 정착 거리에서 두 몸이 드로어 오른쪽 가시 영역에 다 들어오지 않으면 막힌 것으로 보고 다시 푼다.
              if (!drawerActorBlocked) {
                const checkDist = Math.min(effDist, minAllowedDist);
                drawerActorBlocked = !solveDrawerTwoShotFit(
                  effYaw,
                  effPitch,
                  checkDist,
                  midX,
                  midY,
                  midZ,
                  focusActor.x,
                  focusGy + 0.95,
                  focusActor.z,
                  player.x,
                  player.y + 0.85,
                  player.z,
                  blendT < 1,
                ).feasible;
              }
            }
            if (minAllowedDist < effDist * 0.78 || customizerFoliageBlocked || drawerActorBlocked) {
              if (focusClearMode === 1) {
                const focusActor = opts.focusActorPos!;
                const isNear = focusDistToPlayer > 0.25 && focusDistToPlayer < 12.0;
                const baseYaw = isNear
                  ? Math.atan2(player.x - focusActor.x, player.z - focusActor.z)
                  : effYaw;
                const blendT = isNear ? 0.50 : 1.0;
                const midX = player.x + (focusActor.x - player.x) * blendT;
                const midZ = player.z + (focusActor.z - player.z) * blendT;
                const midY = Math.max(-0.05, opts.getGroundHeight(midX, midZ)) + 1.05;
                const focusGy = Math.max(-0.05, opts.getGroundHeight(focusActor.x, focusActor.z));
                const resolved = resolveDrawerTwoShotView(
                  midX,
                  midY,
                  midZ,
                  baseYaw,
                  isNear,
                  focusActor.x,
                  focusGy + 1.15,
                  focusActor.z,
                  player.x,
                  player.z,
                );
                if (
                  Math.abs(normalizeAngle(resolved.yaw - effYaw)) > 0.12
                  || Math.abs(resolved.dist - drawerResolvedDist) > 0.4
                  || Math.abs(resolved.pitch - drawerResolvedPitch) > 0.08
                ) {
                  autoDialogueYaw = resolved.yaw;
                  drawerResolvedDist = resolved.dist;
                  drawerResolvedPitch = resolved.pitch;
                }
              } else {
                const checkY = focusSubjY + 0.85;
                const fallbackYaw = pickClearFocusYaw(
                  effYaw,
                  FOCUS_YAW_OFFSETS_CUSTOMIZER,
                  focusSubjX,
                  checkY,
                  focusSubjZ,
                  effDist,
                  effPitch,
                  true,
                );
                if (Math.abs(normalizeAngle(fallbackYaw - effYaw)) > 0.12) {
                  autoDialogueYaw = fallbackYaw;
                  if (!opts.customizerTarget) {
                    customizerFaceTargetYaw = normalizeAngle(fallbackYaw - 0.14);
                  }
                }
              }
            }
            lastFocusClearValid = autoDialogueYaw === null;
            lastFocusClearMode = focusClearMode;
            lastFocusClearYaw = effYaw;
            lastFocusClearPitch = effPitch;
            lastFocusClearDist = effDist;
            lastFocusClearMinAllowed = minAllowedDist;
            lastFocusClearResolvedDist = drawerResolvedDist;
            lastFocusClearSubjX = focusSubjX;
            lastFocusClearSubjY = focusSubjY;
            lastFocusClearSubjZ = focusSubjZ;
            lastFocusClearPlayerX = player.x;
            lastFocusClearPlayerZ = player.z;
            lastFocusClearOccVersion = occCacheVersion;
            lastFocusClearOccRef = curOccRef;
            lastFocusClearOccLen = curOccLen;
            lastFocusClearDrawerCenterNdc = drawerScreenCenterNdc;
            lastFocusClearAspect = drawerAspect;
          }
        } else {
          lastFocusClearValid = false;
        }
      } else {
        lastFocusClearValid = false;
        springArmLookaheadDir = 0;
        springArmLookaheadWeight = 0;
        pendingManualYawDelta = 0;
        springArmDist = effDist;
        if (opts.lifecycle === "open") {
          snapSpringArmOnNextFrame = false;
        }
      }

      // 구역 인스펙터 열림 시 우측 카드(~356px) 폭을 비워 좌측 열린 뷰포트 정중앙에 건물이 오도록
      // 고정 미터 오프셋 대신 실제 finalDist·FOV·뷰포트 폭 비례 오프셋을 적용해 근접/와이드 화면에서도 건물 이탈을 방지한다.
      let targetDistrictLateral = 0;
      if (districtFraming && districtFocus) {
        const viewportW = (typeof window !== "undefined" ? getConsoleAreaWidth() : 1280) || 1280;
        if (viewportW >= 900) {
          const aspect = Math.max(0.75, opts.camera.aspect || 16 / 9);
          const shiftFraction = Math.min(0.20, 184 / viewportW);
          const halfWidthAtTarget = finalDist * Math.tan((effFov * Math.PI) / 360) * aspect;
          targetDistrictLateral = Math.min(2.1, halfWidthAtTarget * shiftFraction);
        }
      }
      smoothedDistrictLateral += (targetDistrictLateral - smoothedDistrictLateral) * modeLerp;
      const lateralShiftX = Math.cos(effYaw) * smoothedDistrictLateral;
      const lateralShiftZ = -Math.sin(effYaw) * smoothedDistrictLateral;

      const lookX = cameraTarget.x + lateralShiftX;
      const lookY = cameraTarget.y;
      const lookZ = cameraTarget.z + lateralShiftZ;
      let desiredArmRatio = 1;
      let followingQuaySlope = false;
      if (opts.lifecycle === "open" && opts.cameraMode === "follow") {
        // 기지 경사에서는 저각 전용 시야 보정량을 미리 빼지 않는다.
        // 실제로 다리와 카메라 사이에 지형이 솟을 때만 추적 거리가 줄어든다.
        const quay = NAVAL_BASE_ENABLED && player.onGround && !activeSeat &&
          !overviewMode && !cinemaFraming && !customizerFraming && !districtFraming &&
          isNavalWalkway(player.x, player.z);
        followingQuaySlope = quay && player.walking;
        desiredArmRatio = computeTerrainArmRatio(
          lookX,
          quay ? Math.min(lookY, player.y + 0.36) : lookY,
          lookZ,
          lookX + Math.sin(effYaw) * Math.cos(effPitch) * finalDist,
          lookY + Math.sin(effPitch) * finalDist,
          lookZ + Math.cos(effYaw) * Math.cos(effPitch) * finalDist,
          opts.getGroundHeight,
          quay ? 0 : MAX_TERRAIN_SIGHT_LIFT,
        );
      }
      // 기지 경사에서 시선이 처음 지면에 닿는 순간에는 지지대가 한 프레임에 수 m씩 접히지 않게 한다.
      // 카메라 바로 아래의 지면 높이 제한은 계속 즉시 적용한다.
      const shortening = desiredArmRatio < terrainArmRatio;
      if (snapTerrainSightLift || (shortening && !followingQuaySlope)) {
        terrainArmRatio = desiredArmRatio;
      } else {
        const rate = shortening ? 9 : 3.5;
        terrainArmRatio += (desiredArmRatio - terrainArmRatio) * (1 - Math.exp(-opts.dt * rate));
        if (Math.abs(desiredArmRatio - terrainArmRatio) < 1e-3) terrainArmRatio = desiredArmRatio;
      }
      const armDist = Math.min(finalDist, Math.max(TERRAIN_ARM_MIN_DIST, finalDist * terrainArmRatio));
      const cxPos = lookX + Math.sin(effYaw) * Math.cos(effPitch) * armDist;
      const czPos = lookZ + Math.cos(effYaw) * Math.cos(effPitch) * armDist;
      const groundUnderCam = highestGroundAround(cxPos, czPos, opts.getGroundHeight);
      const rawCyPos = lookY + Math.sin(effPitch) * armDist + barrelCamJitterY;
      const baseCyPos = Math.max(groundUnderCam + 0.85, rawCyPos);

      let desiredTerrainLift = 0;
      const allowTerrainSightLift =
        opts.lifecycle === "open"
        && opts.cameraMode === "follow"
        && effPitch < TERRAIN_LOW_ANGLE_MAX_PITCH
        && !overviewMode
        && !aceChaseFraming
        && !player.flying
        && !player.diving
        && !pondFraming
        && !cinemaFraming
        && !customizerFraming
        && !districtFraming;
      if (allowTerrainSightLift) {
        const lowAngleU = Math.max(
          0,
          Math.min(1, (TERRAIN_LOW_ANGLE_MAX_PITCH - effPitch) / (TERRAIN_LOW_ANGLE_MAX_PITCH - TERRAIN_LOW_ANGLE_FULL_PITCH)),
        );
        const lowAngleWeight = lowAngleU * lowAngleU * (3 - 2 * lowAngleU);
        desiredTerrainLift = computeTerrainSightLift(
          cxPos,
          baseCyPos,
          czPos,
          player.x,
          player.y,
          player.z,
          opts.getGroundHeight,
        );
        const partnerPos = opts.sightPartnerPos ?? opts.focusActorPos;
        if (partnerPos) {
          const pdx = partnerPos.x - player.x;
          const pdz = partnerPos.z - player.z;
          if (pdx * pdx + pdz * pdz <= 144) {
            const partnerGroundY = Math.max(-0.05, opts.getGroundHeight(partnerPos.x, partnerPos.z));
            const partnerLift = computeTerrainSightLift(
              cxPos,
              baseCyPos,
              czPos,
              partnerPos.x,
              partnerGroundY,
              partnerPos.z,
              opts.getGroundHeight,
            );
            if (partnerLift > desiredTerrainLift) {
              desiredTerrainLift = partnerLift;
            }
          }
        }
        desiredTerrainLift *= lowAngleWeight;
      }
      if (snapTerrainSightLift) {
        terrainSightLift = desiredTerrainLift;
      } else if (desiredTerrainLift > 0 || terrainSightLift > 0) {
        const terrainLiftLerp = 1 - Math.exp(-opts.dt * (desiredTerrainLift > terrainSightLift ? 8.5 : 5.0));
        terrainSightLift += (desiredTerrainLift - terrainSightLift) * terrainLiftLerp;
        if (desiredTerrainLift === 0 && terrainSightLift < 1e-4) {
          terrainSightLift = 0;
        }
      }

      const cyPos = baseCyPos + terrainSightLift;
      // 음수 피치로 하늘을 올려다볼 때 지면 충돌 가드(groundUnderCam + 0.85)를 유지한 채 시선만 상향 보정한다.
      // 지형 가림 보정으로 카메라가 올라간 만큼만 비례해 상향 보정을 덜어 경계 튐 없이 시야를 연다.
      const pitchDip = effPitch < 0 ? -Math.sin(effPitch) * armDist : 0;
      const rawSkyLookLift = Math.min(pitchDip, Math.max(0, baseCyPos - rawCyPos));
      const skyLookLift = Math.max(0, rawSkyLookLift - terrainSightLift * 0.85);

      if (activeCameraOverride !== null && opts.lifecycle === "open") {
        const overrideFov = activeCameraOverride.fov ?? 42;
        if (Math.abs(opts.camera.fov - overrideFov) > 0.05) {
          opts.camera.fov += (overrideFov - opts.camera.fov) * (reduceMotion ? 1 : Math.min(1, opts.dt * 8));
          opts.camera.updateProjectionMatrix();
        }
        const lerpK = reduceMotion || activeCameraOverride.snapPosition ? 1 : 1 - Math.exp(-opts.dt * 8.0);
        opts.camera.position.x += (activeCameraOverride.posX - opts.camera.position.x) * lerpK;
        opts.camera.position.y += (activeCameraOverride.posY - opts.camera.position.y) * lerpK;
        opts.camera.position.z += (activeCameraOverride.posZ - opts.camera.position.z) * lerpK;
        opts.camera.lookAt(
          activeCameraOverride.lookAtX,
          activeCameraOverride.lookAtY,
          activeCameraOverride.lookAtZ,
        );
      } else {
        opts.camera.position.set(cxPos, cyPos, czPos);
        opts.camera.lookAt(lookX, lookY + skyLookLift, lookZ);
      }
    },
    dispose() {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (reducedMotionMq) {
        reducedMotionMq.removeEventListener("change", onReducedMotionChange);
        reducedMotionMq = null;
      }
      occSourceObjects.length = 0;
      occTraverseStack.length = 0;
      occMeshList.length = 0;
      occMeshBounds.length = 0;
      occCandidates.length = 0;
      occHits.length = 0;
      occCylinderQueryScratch.length = 0;
      cachedCameraOccluders = [];
      lastSpringArmOccRef = null;
      lastFocusClearOccRef = null;
      villageHints = [];
    },
  };
}
