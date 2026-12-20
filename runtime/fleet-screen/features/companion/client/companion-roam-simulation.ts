import {
  advanceActorHopBoost,
  advanceActorReactionTimers,
  computeActorLift,
  createActorReactionTimers,
  hasActiveActorReactionTimers,
  actorLeisurePreset,
  chooseActorAutonomousBeat,
  resolveActorCommandReactionPreset,
  resolveActorEmotePreset,
  resolveActorPresentation,
  resolveActorStateTransitionReaction,
  triggerActorEmoteTimers,
  WORLD_ACTOR_SPRINT_SPEED,
  type ActorEmoteKind,
  type ActorPresentation,
  type ActorReactionTimers,
} from "../../the-world/client/engine/actor-presentation-policy.js";
import {
  buildCompanionActorKey,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type CompanionActorPoseState,
  type CompanionActorPositionChange,
  type CompanionActorSelection,
  type CompanionActorSpec,
  type CompanionAnchorPoint,
  type CompanionBehaviorKind,
  type CompanionBehaviorPreferences,
  type CompanionCommandReactionKind,
  type CompanionSavedActorPosition,
  type CompanionSnapEdge,
  type CompanionWorkArea,
} from "../shared/companion-types.js";

/**
 * 작업 영역 내 3D 사령관 배회·자율 행동·드래그/가장자리 스냅·잠깐 비키기·충돌 분리·절전 시뮬레이터.
 *
 * - 순수 수학/상태 모듈로 WebGL·DOM 의존이 없다.
 * - 캐릭터 표정·동작·이모트 정책은 더 월드 공용 `actor-presentation-policy.ts`를 그대로 소비한다.
 * - 이동과 유한 동작이 끝나면 다음 행동까지 시뮬레이션만 쉰다. 보이는 리그의 시계는 렌더러가 소유한다.
 */

export type CompanionAutonomousAction =
  | "walk"
  | "sprint"
  | "look-around"
  | ActorEmoteKind;

export interface CompanionDragEndResult {
  readonly actorKey: string;
  readonly commodoreId: string;
  readonly connectionId: string;
  readonly x: number;
  readonly y: number;
  readonly xRatio: number;
  readonly yRatio: number;
  readonly snappedEdge: CompanionSnapEdge | null;
  readonly pinned?: boolean | undefined;
}

export interface CompanionActorRuntimeMeta {
  readonly pinned: boolean;
  readonly hoverFrozen: boolean;
  readonly interactingWithActorKey: string | null;
  readonly reactionKind: CompanionCommandReactionKind | null;
}

export interface CompanionHitCandidate<T> {
  readonly item: T;
  readonly y: number;
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
}

export interface CompanionRoamConfig {
  /** 기본 배회 이동 속도(CSS px/s). */
  readonly walkSpeedPxPerSec?: number | undefined;
  /** 정지 휴식 구간 최소 시간(ms). */
  readonly restMinMs?: number | undefined;
  /** 정지 휴식 구간 최대 시간(ms). */
  readonly restMaxMs?: number | undefined;
  /** 도착·동작 종료 후 정면/포즈 정렬 전환 지속 시간(s). */
  readonly settleDurationSec?: number | undefined;
  /** 드래그 놓기 시 가장자리 자석 스냅 반경(CSS px). */
  readonly edgeSnapThresholdPx?: number | undefined;
  /** 저장된 사령관 정규화 위치·스냅 가장자리(초기 복원 및 workArea 전환용). */
  readonly initialActorPositions?: Readonly<Record<string, CompanionSavedActorPosition>> | undefined;
  /** 홈 연결 ID(기존 bare `commodoreId` 위치 키 읽기 하위호환용). */
  readonly homeConnectionId?: string | null | undefined;
  /** 초기 행동 환경설정(활동성·이동 범위·상호작용·하단 안전 여백). */
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  /** OS reduced-motion(prefers-reduced-motion: reduce) 여부(테스트·런타임 주입용). */
  readonly reducedMotion?: boolean | undefined;
  /** 결정론적 테스트용 난수 함수(0..1). */
  readonly random?: (() => number) | undefined;
}

interface InternalActorState {
  readonly actorKey: string;
  spec: CompanionActorSpec;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  yaw: number;
  targetYaw: number;
  moving: boolean;
  sprinting: boolean;
  snapGliding: boolean;
  stepAsideActive: boolean;
  stepAsideSkips: number;
  dragging: boolean;
  snappedEdge: CompanionSnapEdge | null;
  pinned: boolean;
  hoverFrozen: boolean;
  hoverResumeTimerSec: number;
  currentWalkSpeed: number;
  moveSpeed: number;
  liftY: number;
  jumpVel: number;
  hopBoost: number;
  phaseSec: number;
  phaseOffset: number;
  settleTimer: number;
  lookAroundTimer: number;
  lookAroundDuration: number;
  restTimerSec: number;
  idleSinceLastMoveSec: number;
  moveCount: number;
  interactingWithActorKey: string | null;
  interactTimerSec: number;
  interactCooldownSec: number;
  interactMode: "talk" | "wave" | "clap" | "cheer";
  stallTimerSec: number;
  stallRefX: number;
  stallRefY: number;
  avoidSide: 1 | -1;
  workPoseCycleIndex: number;
  workRhythmTimerSec: number;
  workRhythmCooldownSec: number;
  attentionPulseActive: boolean;
  lastEmoteKind: ActorEmoteKind | null;
  lastAutonomousCategory: "move" | "emote" | "look" | null;
  lastCommandReactionSeq: number;
  commandReactionKind: CompanionCommandReactionKind | null;
  commandReactionTimerSec: number;
  calmEmoteActive: boolean;
  reactionTimers: ActorReactionTimers;
  hitX: number;
  hitY: number;
  hitRadius: number;
  presentation: ActorPresentation;
}

const LEGACY_ACTOR_SIZE_RATIO = 0.11;
const LEGACY_ACTOR_MIN_PX = 76;
const LEGACY_ACTOR_MAX_PX = 112;
export const COMPANION_SIZE_DIVISOR = 2.5;
export const COMPANION_EDGE_SNAP_THRESHOLD_PX = 56;
export const COMPANION_BOTTOM_SAFE_MARGIN_PX = 64;

const CALM_WALK_SPEED_MIN = 18;
const CALM_WALK_SPEED_MAX = 28;
const LIVELY_WALK_SPEED_MIN = 26;
const LIVELY_WALK_SPEED_MAX = 38;
const HIGH_RATE_WALK_SPEED_THRESHOLD = 48;
const CALM_REST_MIN_MS = 2_800;
const CALM_REST_MAX_MS = 6_000;
const LIVELY_REST_MIN_MS = 1_500;
const LIVELY_REST_MAX_MS = 3_500;
const PAIR_INTERACT_MIN_DIST_PX = 48;
const PAIR_INTERACT_MAX_DIST_PX = 120;
const PAIR_INTERACT_CROWD_RADIUS_PX = 136;
const PAIR_INTERACT_CURSOR_GUARD_PX = 96;
const PAIR_INTERACT_MIN_SEC = 2.2;
const PAIR_INTERACT_MAX_SEC = 3.0;
const PAIR_INTERACT_COOLDOWN_MIN_SEC = 14;
const PAIR_INTERACT_COOLDOWN_MAX_SEC = 20;
const HOVER_RESUME_DELAY_SEC = 0.45;
const WORK_RHYTHM_MIN_SEC = 2.6;
const WORK_RHYTHM_MAX_SEC = 3.8;
const WORK_RHYTHM_COOLDOWN_MIN_SEC = 3.4;
const WORK_RHYTHM_COOLDOWN_MAX_SEC = 7.2;
const WORK_POSE_CYCLE = ["think", "read", "edit"] as const;
const WALK_STALL_THRESHOLD_SEC = 2.2;
const WALK_STALL_MIN_PROGRESS_PX = 12;
const WIDE_SCREEN_INTERACT_MIN_SPAN_PX = 1400;
const ULTRAWIDE_RENDEZVOUS_MIN_WIDTH_PX = 2400;
const ULTRAWIDE_RENDEZVOUS_MIN_ACTORS = 2;
const ULTRAWIDE_RENDEZVOUS_MAX_ACTORS = 5;
const ULTRAWIDE_RENDEZVOUS_IDLE_SEC = 3;
const STROLL_SEPARATION_EXTRA_PX = 2;
const DEFAULT_SETTLE_DURATION_SEC = 0.36;
const LOOK_AROUND_DURATION_SEC = 1.65;
const DRAG_CARRY_LIFT_Y = 0.18;
const ARRIVAL_EPSILON_PX = 3.0;
const YAW_EPSILON_RAD = 0.02;
const LARGE_ROSTER_THRESHOLD = 6;
const MAX_NEARBY_ANCHORS = 32;

function isCompanionSnapEdge(value: unknown): value is CompanionSnapEdge {
  return value === "left" || value === "right" || value === "top" || value === "bottom";
}

function sanitizeSavedActorPosition(raw: unknown): CompanionSavedActorPosition | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Partial<CompanionSavedActorPosition>;
  if (
    typeof candidate.xRatio !== "number"
    || !Number.isFinite(candidate.xRatio)
    || typeof candidate.yRatio !== "number"
    || !Number.isFinite(candidate.yRatio)
  ) {
    return null;
  }
  const snappedEdge = candidate.snappedEdge === null || candidate.snappedEdge === undefined
    ? null
    : isCompanionSnapEdge(candidate.snappedEdge)
      ? candidate.snappedEdge
      : null;
  return {
    xRatio: clamp(candidate.xRatio, 0, 1),
    yRatio: clamp(candidate.yRatio, 0, 1),
    snappedEdge,
    ...(candidate.pinned === true ? { pinned: true } : {}),
  };
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function stepAngle(current: number, target: number, maxStep: number): number {
  const diff = normalizeAngle(target - current);
  if (Math.abs(diff) <= maxStep) return normalizeAngle(target);
  return normalizeAngle(current + Math.sign(diff) * maxStep);
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 1차 기준(짧은 변 11%, 76–112 CSS px)의 선형 1/2.5(40%) 목표 높이(30–45 CSS px)를 계산한다.
 * 예: 짧은 변 900px → 기존 99px → 39.6px → 반올림 40px.
 */
export function resolveCompanionActorSizePx(width: number, height: number): number {
  const shortEdge = Math.max(200, Math.min(width, height));
  const legacyPx = clamp(
    Math.round(shortEdge * LEGACY_ACTOR_SIZE_RATIO),
    LEGACY_ACTOR_MIN_PX,
    LEGACY_ACTOR_MAX_PX,
  );
  return clamp(Math.round(legacyPx / COMPANION_SIZE_DIVISOR), 30, 45);
}

export interface SafeRoamBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly actorSizePx: number;
  readonly hitRadiusPx: number;
}

export function computeSafeRoamBounds(
  width: number,
  height: number,
  extraBottomMarginPx = 0,
): SafeRoamBounds {
  const w = Math.max(120, Math.round(width));
  const h = Math.max(120, Math.round(height));
  const actorSizePx = resolveCompanionActorSizePx(w, h);
  // 1/2.5 축소 시에도 마우스 클릭·드래그가 편안한 조작 반경(지름 44~56px)을 유지한다.
  const hitRadiusPx = clamp(Math.round(actorSizePx * 0.62), 22, 28);
  const padX = clamp(Math.round(actorSizePx * 0.65), 22, Math.floor(w * 0.35));
  const padTop = clamp(Math.round(actorSizePx * 1.25), 40, Math.floor(h * 0.35));
  const basePadBottom = clamp(Math.round(actorSizePx * 0.42), 14, Math.floor(h * 0.35));
  const safeExtraBottom = Number.isFinite(extraBottomMarginPx) && extraBottomMarginPx > 0
    ? Math.round(extraBottomMarginPx)
    : 0;
  const padBottom = clamp(basePadBottom + safeExtraBottom, basePadBottom, Math.floor(h * 0.45));
  return {
    minX: padX,
    maxX: Math.max(padX, w - padX),
    minY: padTop,
    maxY: Math.max(padTop, h - padBottom),
    actorSizePx,
    hitRadiusPx,
  };
}

/**
 * 다중 사령관 오선택 방지 히트 판정.
 *
 * - 몸통 코어(`hitRadius * 0.72`) 안이면 시각적 전경(y가 큰 캐릭터)을 우선한다.
 * - 외곽 조작 여유 영역끼리 겹친 경우엔 포인터에 가장 가까운 중심을 택해 옆 사령관에게 클릭이 뺏기지 않게 한다.
 */
export function pickCompanionHitTarget<T>(
  candidates: readonly CompanionHitCandidate<T>[],
  clientX: number,
  clientY: number,
): T | null {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || candidates.length === 0) return null;

  let bestCore: { readonly item: T; readonly y: number; readonly dist: number } | null = null;
  let bestHalo: { readonly item: T; readonly y: number; readonly dist: number } | null = null;

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i]!;
    const dist = Math.hypot(clientX - c.hitX, clientY - c.hitY);
    if (dist > c.hitRadius) continue;

    const coreRadius = c.hitRadius * 0.72;
    if (dist <= coreRadius) {
      if (
        !bestCore
        || c.y > bestCore.y + 0.5
        || (Math.abs(c.y - bestCore.y) <= 0.5 && dist < bestCore.dist)
      ) {
        bestCore = { item: c.item, y: c.y, dist };
      }
    } else if (
      !bestHalo
      || dist < bestHalo.dist - 0.5
      || (Math.abs(dist - bestHalo.dist) <= 0.5 && c.y > bestHalo.y)
    ) {
      bestHalo = { item: c.item, y: c.y, dist };
    }
  }

  return bestCore ? bestCore.item : bestHalo ? bestHalo.item : null;
}

export interface CompanionRoamSimulation {
  readonly workArea: CompanionWorkArea;
  setWorkArea(area: CompanionWorkArea): boolean;
  setHomeConnectionId(connectionId: string | null): void;
  setSavedActorPositions(positions: Readonly<Record<string, CompanionSavedActorPosition>> | undefined): boolean;
  syncActors(specs: readonly CompanionActorSpec[]): boolean;
  setSelectedCommodore(commodoreId: string | null, connectionId?: string | null): boolean;
  setHoveredCommodore(commodoreId: string | null, connectionId?: string | null): boolean;
  setBehaviorPreferences(prefs: CompanionBehaviorPreferences): boolean;
  getBehaviorPreferences(): CompanionBehaviorPreferences;
  setReducedMotion(reduced: boolean): void;
  triggerCommandReaction(
    commodoreId: string,
    kind: CompanionCommandReactionKind,
    connectionId?: string | null,
  ): boolean;
  setActorPinned(actorKey: string, pinned: boolean, connectionId?: string | null): CompanionActorPositionChange | null;
  setPointerPosition(pointer: { readonly x: number; readonly y: number } | null): void;
  /** 대기 중인 비선택 사령관들에게 작업 영역 내 새 배회 목적지를 부여한다. */
  startRoamCycle(): boolean;
  /** 보행·질주·두리번거림·더 월드 공용 유한 이모트·결정 대기 펄스를 순환 실행한다. */
  startAutonomousCycle(): boolean;
  /** 특정 사령관에게 지정된 유한 행동을 즉시 재생한다. */
  triggerActorBehavior(commodoreId: string, action: CompanionAutonomousAction, connectionId?: string | null): boolean;
  /** 포인터 누름 직후 클릭/드래그 판정 동안 해당 사령관의 이동을 잠깐 멈춘다. */
  pauseActorForPointer(commodoreId: string, connectionId?: string | null): boolean;
  /** 사용자 드래그 이동을 시작한다. */
  beginDrag(commodoreId: string, x: number, y: number, connectionId?: string | null): boolean;
  /** 드래그 중인 사령관을 작업 영역 안전 경계 안에서 포인터 위치로 갱신한다. */
  updateDrag(commodoreId: string, x: number, y: number, connectionId?: string | null): boolean;
  /** 드래그를 마치고 가장자리 근접 시 자석 스냅을 적용한다. */
  endDrag(commodoreId: string, connectionId?: string | null): CompanionDragEndResult | null;
  /** 진행 중인 드래그를 현재 안전 위치에서 안전하게 종료한다. */
  cancelDrag(): boolean;
  /** 커서 위치 `(avoidX, avoidY)`에서 벗어나 가까운 빈 가장자리로 잠깐 비킨다. */
  stepAside(commodoreId: string, avoidX: number, avoidY: number, connectionId?: string | null): boolean;
  /** 모든 비드래그 사령관을 화면 가장자리로 정렬·스냅한다(F1). */
  gatherToEdge(): boolean;
  /** 저장된 위치를 해제하고 모든 사령관을 고르게 재배치한다(F1). */
  resetPositions(): boolean;
  /** 모든 사령관을 현재 위치에서 즉시 정지 상태로 전환한다(측정·숨김·대화 집중용). */
  stopAllMovement(): boolean;
  /** `dtSec`만큼 시뮬레이션을 진행한다. 한 프레임이라도 그릴 변화가 있었으면 `true`. */
  step(dtSec: number): boolean;
  /** 이동 또는 유한 동작이 진행 중이어서 시뮬레이션 시간을 전진시켜야 하는지 여부. */
  hasActiveMotion(): boolean;
  /** 저속 산책·무음 교류·작업 포즈 리듬 등 24~30Hz 저부하 티어 대상 모션이 진행 중인지 여부. */
  hasCalmMotion(): boolean;
  /** 60fps 고주파 렌더가 필요한 활성 이동·점프·반응이 진행 중인지 여부(P1 3단 티어 분리용). */
  hasHighRateMotion(): boolean;
  /** 정지 상태에서 다음 자율 행동 사이클까지 기다릴 시간(ms). 행동할 액터가 없으면 null. */
  nextRestDelayMs(): number | null;
  /** 액터별 핀 고정·호버 정지·상호작용 파트너 메타 조회. */
  getActorMeta(actorKey: string): CompanionActorRuntimeMeta;
  /** 누적 2인 무음 상호작용 횟수. */
  getPairInteractionCount(): number;
  /** 오선택 방지 규칙으로 포인터 좌표 `(clientX, clientY)`에 맞은 사령관을 판정한다. */
  hitTest(clientX: number, clientY: number): CompanionActorPoseState | null;
  /** 선택 전달용 스냅샷(사령관 ID·연결 ID·로컬 DIP 앵커·인접 앵커·표시 라벨·openAsk)을 만든다. */
  getSelectionPayload(commodoreId: string, connectionId?: string | null): CompanionActorSelection | null;
  /** 현재 모든 사령관 포즈 스냅샷을 반환한다. */
  getActorPoses(): readonly CompanionActorPoseState[];
  getSelectedCommodoreId(): string | null;
  getSelectedConnectionId(): string | null;
  getSelectedActorKey(): string | null;
  getHoveredCommodoreId(): string | null;
  getHoveredConnectionId(): string | null;
  getHoveredActorKey(): string | null;
  getDraggingCommodoreId(): string | null;
  getDraggingConnectionId(): string | null;
  getDraggingActorKey(): string | null;
  getMovingCount(): number;
  getActorCount(): number;
  getSafeBounds(): SafeRoamBounds;
}

export function createCompanionRoamSimulation(
  initialWorkArea: CompanionWorkArea,
  config: CompanionRoamConfig = {},
): CompanionRoamSimulation {
  const explicitWalkSpeed = config.walkSpeedPxPerSec !== undefined
    ? Math.max(12, config.walkSpeedPxPerSec)
    : null;
  const explicitRestMinMs = config.restMinMs !== undefined ? Math.max(400, config.restMinMs) : null;
  const explicitRestMaxMs = config.restMaxMs !== undefined
    ? Math.max(explicitRestMinMs ?? 400, config.restMaxMs)
    : null;
  const settleDur = Math.max(0.1, config.settleDurationSec ?? DEFAULT_SETTLE_DURATION_SEC);
  const edgeSnapThresholdPx = Math.max(0, config.edgeSnapThresholdPx ?? COMPANION_EDGE_SNAP_THRESHOLD_PX);
  const rand = config.random ?? Math.random;

  let behaviorPreferences: CompanionBehaviorPreferences = {
    ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
    ...config.behaviorPreferences,
  };

  let workArea: CompanionWorkArea = {
    x: Number.isFinite(initialWorkArea.x) ? Math.round(initialWorkArea.x) : 0,
    y: Number.isFinite(initialWorkArea.y) ? Math.round(initialWorkArea.y) : 0,
    width: Math.max(120, Math.round(initialWorkArea.width)),
    height: Math.max(120, Math.round(initialWorkArea.height)),
    scaleFactor: Number.isFinite(initialWorkArea.scaleFactor) && initialWorkArea.scaleFactor > 0 ? initialWorkArea.scaleFactor : 1,
  };
  const computeBoundsForPrefs = (w: number, h: number): SafeRoamBounds =>
    computeSafeRoamBounds(w, h, behaviorPreferences.bottomSafeMarginEnabled ? COMPANION_BOTTOM_SAFE_MARGIN_PX : 0);
  let bounds = computeBoundsForPrefs(workArea.width, workArea.height);
  const actors = new Map<string, InternalActorState>();
  const savedPositions = new Map<string, CompanionSavedActorPosition>();
  if (config.initialActorPositions) {
    for (const [id, rawPos] of Object.entries(config.initialActorPositions)) {
      const sanitized = sanitizeSavedActorPosition(rawPos);
      if (sanitized) savedPositions.set(id, sanitized);
    }
  }
  let homeConnectionId: string | null =
    typeof config.homeConnectionId === "string" && config.homeConnectionId.trim().length > 0
      ? config.homeConnectionId.trim()
      : null;
  let actorOrder: string[] = [];
  let selectedActorKey: string | null = null;
  let hoveredActorKey: string | null = null;
  let draggingActorKey: string | null = null;
  let autonomousCursor = 0;
  let pairInteractionCount = 0;
  let timeSinceLastPairInteractionSec = 0;
  let reducedMotion = config.reducedMotion === true;
  let trackedPointer: { readonly x: number; readonly y: number } | null = null;

  const sampleRestDelayMs = (): number => {
    if (explicitRestMinMs !== null) {
      const maxMs = explicitRestMaxMs ?? explicitRestMinMs;
      return Math.round(explicitRestMinMs + rand() * Math.max(0, maxMs - explicitRestMinMs));
    }
    if (behaviorPreferences.motionMode === "lively") {
      return Math.round(LIVELY_REST_MIN_MS + rand() * (LIVELY_REST_MAX_MS - LIVELY_REST_MIN_MS));
    }
    return Math.round(CALM_REST_MIN_MS + rand() * (CALM_REST_MAX_MS - CALM_REST_MIN_MS));
  };

  const sampleWalkSpeedPxPerSec = (): number => {
    if (explicitWalkSpeed !== null) return explicitWalkSpeed;
    if (behaviorPreferences.motionMode === "lively") {
      return LIVELY_WALK_SPEED_MIN + rand() * (LIVELY_WALK_SPEED_MAX - LIVELY_WALK_SPEED_MIN);
    }
    return CALM_WALK_SPEED_MIN + rand() * (CALM_WALK_SPEED_MAX - CALM_WALK_SPEED_MIN);
  };

  const maxConcurrentStrollers = (eligibleCount: number): number => {
    if (behaviorPreferences.motionMode === "still" || behaviorPreferences.roamRange === "pinned") return 0;
    if (behaviorPreferences.motionMode === "lively") {
      return Math.min(5, Math.max(1, Math.ceil(eligibleCount * 0.45)));
    }
    const base = Math.min(3, Math.max(1, Math.ceil(eligibleCount * 0.25)));
    if (
      workArea.width >= ULTRAWIDE_RENDEZVOUS_MIN_WIDTH_PX
      && actors.size >= ULTRAWIDE_RENDEZVOUS_MIN_ACTORS
      && actors.size <= ULTRAWIDE_RENDEZVOUS_MAX_ACTORS
      && timeSinceLastPairInteractionSec >= ULTRAWIDE_RENDEZVOUS_IDLE_SEC
      && behaviorPreferences.interactionsEnabled
    ) {
      return Math.max(base, Math.min(2, eligibleCount));
    }
    return base;
  };

  const suppressAdmiralMotion = (actor: InternalActorState): boolean =>
    actor.spec.actorKind === "admiral" && (
      reducedMotion || actor.pinned || behaviorPreferences.motionMode === "still"
      || behaviorPreferences.roamRange === "pinned" || (actor.spec.admiralStarState ?? "idle") !== "idle"
    );

  const isActorWorkingSpec = (spec: CompanionActorSpec): boolean =>
    spec.state !== "decision"
    && (spec.state === "running" || spec.activity !== null || spec.workStep !== null);

  const isActorHighRateMoving = (actor: InternalActorState): boolean =>
    actor.moving
    && (
      actor.sprinting
      || actor.snapGliding
      || actor.stepAsideActive
      || actor.currentWalkSpeed > HIGH_RATE_WALK_SPEED_THRESHOLD
    );

  const isActorCalmMoving = (actor: InternalActorState): boolean =>
    actor.moving && !isActorHighRateMoving(actor);

  const resolveActorKey = (idOrKey: string | null, connectionId?: string | null): string | null => {
    if (!idOrKey) return null;
    if (connectionId) {
      const composite = buildCompanionActorKey(connectionId, idOrKey);
      return actors.has(composite) ? composite : null;
    }
    if (actors.has(idOrKey)) return idOrKey;
    if (homeConnectionId) {
      const homeKey = buildCompanionActorKey(homeConnectionId, idOrKey);
      if (actors.has(homeKey)) return homeKey;
    }
    for (const key of actorOrder) {
      const actor = actors.get(key);
      if (actor && actor.spec.commodoreId === idOrKey) return key;
    }
    return null;
  };

  const lookupSavedPosition = (
    connId: string,
    commodoreId: string,
  ): CompanionSavedActorPosition | undefined => {
    const composite = buildCompanionActorKey(connId, commodoreId);
    const direct = savedPositions.get(composite);
    if (direct) return direct;
    if (homeConnectionId === null || connId === homeConnectionId) {
      return savedPositions.get(commodoreId);
    }
    return undefined;
  };

  const getMinActorSeparation = (): number => {
    const baseSep = Math.max(bounds.actorSizePx * 1.8, bounds.hitRadiusPx * 2.4);
    if (actors.size <= LARGE_ROSTER_THRESHOLD) return baseSep;
    // 18명 규모에서도 몸통·조작 반경이 겹치지 않도록 최소 간격을 유지한다.
    return Math.max(bounds.actorSizePx * 1.65, bounds.hitRadiusPx * 2.15);
  };

  const toNormalizedRatio = (x: number, y: number): { readonly xRatio: number; readonly yRatio: number } => ({
    xRatio: Math.round(clamp(x / Math.max(1, workArea.width), 0, 1) * 10_000) / 10_000,
    yRatio: Math.round(clamp(y / Math.max(1, workArea.height), 0, 1) * 10_000) / 10_000,
  });

  const resolveSavedCoordinates = (
    saved: CompanionSavedActorPosition,
  ): { readonly x: number; readonly y: number; readonly snappedEdge: CompanionSnapEdge | null } => {
    let x = clamp(saved.xRatio * workArea.width, bounds.minX, bounds.maxX);
    let y = clamp(saved.yRatio * workArea.height, bounds.minY, bounds.maxY);
    if (saved.snappedEdge === "left") x = bounds.minX;
    else if (saved.snappedEdge === "right") x = bounds.maxX;
    else if (saved.snappedEdge === "top") y = bounds.minY;
    else if (saved.snappedEdge === "bottom") y = bounds.maxY;
    return { x, y, snappedEdge: saved.snappedEdge };
  };

  const updateHitBox = (actor: InternalActorState): void => {
    // 3D 리그의 몸통 중심은 접지점(y)보다 위로 `0.62 / 1.45 ≈ 0.43 * actorSizePx`에 위치한다.
    actor.hitX = actor.x;
    actor.hitY = actor.y - bounds.actorSizePx * 0.43;
    actor.hitRadius = bounds.hitRadiusPx;
  };

  const applySnappedEdgeCoordinate = (actor: InternalActorState): void => {
    if (actor.snappedEdge === "left") actor.x = bounds.minX;
    else if (actor.snappedEdge === "right") actor.x = bounds.maxX;
    else if (actor.snappedEdge === "top") actor.y = bounds.minY;
    else if (actor.snappedEdge === "bottom") actor.y = bounds.maxY;
  };

  const computeSpawnPosition = (
    commodoreId: string,
    index: number,
    total: number,
  ): { readonly x: number; readonly y: number } => {
    const spanX = Math.max(0, bounds.maxX - bounds.minX);
    const spanY = Math.max(0, bounds.maxY - bounds.minY);
    const minSep = getMinActorSeparation();

    const minDistToExisting = (pt: { readonly x: number; readonly y: number }): number => {
      let closest = Number.POSITIVE_INFINITY;
      for (const existing of actors.values()) {
        const d = Math.hypot(pt.x - existing.x, pt.y - existing.y);
        if (d < closest) closest = d;
      }
      return closest;
    };

    // 다수 사령관(7명 이상, 18명 기준)은 하단 1열 + 상단 + 좌·우 가장자리 4면으로 분산해
    // 작업 영역 중앙을 비우고 컴팩트 화면(960×540)에서도 머리 위 `?`/`!` 배지가 윗줄 몽글과 겹치지 않게 한다.
    if (total > LARGE_ROSTER_THRESHOLD) {
      const maxSingleBottomRow = Math.max(4, Math.floor((spanX * 0.88) / Math.max(minSep * 1.45, 76)));
      const bottomFrontCount = Math.min(maxSingleBottomRow, Math.max(4, Math.round(total * 0.44)));
      const remainingAfterBottom = Math.max(0, total - bottomFrontCount);
      const leftCount = remainingAfterBottom >= 2 ? Math.max(1, Math.round(remainingAfterBottom * 0.3)) : remainingAfterBottom;
      const rightCount = remainingAfterBottom > leftCount ? Math.max(1, Math.round(remainingAfterBottom * 0.3)) : 0;
      const topAndOverflow = Math.max(0, remainingAfterBottom - leftCount - rightCount);
      const maxSingleTopRow = Math.max(2, Math.floor((spanX * 0.68) / Math.max(minSep * 1.6, 86)));
      const topCount = Math.min(maxSingleTopRow, topAndOverflow);
      const bottomBackCount = Math.max(0, topAndOverflow - topCount);

      const jitterX = ((hashSeed(commodoreId) % 1000) / 1000 - 0.5) * 0.018;
      const jitterY = ((hashSeed(`${commodoreId}:y`) % 1000) / 1000 - 0.5) * 0.016;

      const makePerimeterSlot = (slotIdx: number, count: number): { readonly x: number; readonly y: number } => {
        const clampedIdx = ((slotIdx % count) + count) % count;
        if (clampedIdx < bottomFrontCount) {
          const frac = (clampedIdx + 0.5) / bottomFrontCount;
          const xFrac = clamp(0.06 + frac * 0.88 + jitterX, 0.04, 0.96);
          const yFrac = clamp(0.96 + jitterY * 0.6, 0.92, 0.99);
          return {
            x: clamp(bounds.minX + spanX * xFrac, bounds.minX, bounds.maxX),
            y: clamp(bounds.minY + spanY * yFrac, bounds.minY, bounds.maxY),
          };
        }
        if (clampedIdx < bottomFrontCount + leftCount) {
          const local = clampedIdx - bottomFrontCount;
          const frac = leftCount <= 1 ? 0.5 : local / (leftCount - 1);
          const xFrac = clamp(0.03 + (local % 2) * 0.045 + jitterX * 0.4, 0.0, 0.12);
          const yFrac = clamp(0.22 + frac * 0.5 + jitterY, 0.16, 0.72);
          return {
            x: clamp(bounds.minX + spanX * xFrac, bounds.minX, bounds.maxX),
            y: clamp(bounds.minY + spanY * yFrac, bounds.minY, bounds.maxY),
          };
        }
        if (clampedIdx < bottomFrontCount + leftCount + rightCount) {
          const local = clampedIdx - bottomFrontCount - leftCount;
          const frac = rightCount <= 1 ? 0.5 : local / (rightCount - 1);
          const xFrac = clamp(0.97 - (local % 2) * 0.045 + jitterX * 0.4, 0.88, 1.0);
          const yFrac = clamp(0.22 + frac * 0.5 + jitterY, 0.16, 0.72);
          return {
            x: clamp(bounds.minX + spanX * xFrac, bounds.minX, bounds.maxX),
            y: clamp(bounds.minY + spanY * yFrac, bounds.minY, bounds.maxY),
          };
        }
        if (clampedIdx < bottomFrontCount + leftCount + rightCount + topCount) {
          const local = clampedIdx - bottomFrontCount - leftCount - rightCount;
          const frac = (local + 0.5) / Math.max(1, topCount);
          const xFrac = clamp(0.16 + frac * 0.68 + jitterX, 0.12, 0.88);
          const yFrac = clamp(0.05 + jitterY * 0.6, 0.02, 0.09);
          return {
            x: clamp(bounds.minX + spanX * xFrac, bounds.minX, bounds.maxX),
            y: clamp(bounds.minY + spanY * yFrac, bounds.minY, bounds.maxY),
          };
        }
        const local = clampedIdx - bottomFrontCount - leftCount - rightCount - topCount;
        const frac = (local + 0.5) / Math.max(1, bottomBackCount);
        const xFrac = clamp(0.14 + frac * 0.72 + jitterX, 0.08, 0.92);
        const yFrac = clamp(0.74 + jitterY * 0.5, 0.72, 0.78);
        return {
          x: clamp(bounds.minX + spanX * xFrac, bounds.minX, bounds.maxX),
          y: clamp(bounds.minY + spanY * yFrac, bounds.minY, bounds.maxY),
        };
      };

      const primary = makePerimeterSlot(index, total);
      if (actors.size === 0 || minDistToExisting(primary) >= minSep) return primary;

      let best = primary;
      let bestMinDist = minDistToExisting(primary);
      for (let offset = 1; offset < total; offset += 1) {
        const cand = makePerimeterSlot(index + offset, total);
        const d = minDistToExisting(cand);
        if (d >= minSep) return cand;
        if (d > bestMinDist) {
          bestMinDist = d;
          best = cand;
        }
      }
      // 상단 가장자리 보조 프로브(좁은 화면에서 하단·좌우가 모두 찼을 때)
      const topProbes = Math.max(4, Math.ceil(total / 3));
      for (let i = 0; i < topProbes; i += 1) {
        const xFrac = 0.1 + ((i + 0.5) / topProbes) * 0.8;
        const cand = {
          x: clamp(bounds.minX + spanX * xFrac, bounds.minX, bounds.maxX),
          y: clamp(bounds.minY + spanY * 0.06, bounds.minY, bounds.maxY),
        };
        const d = minDistToExisting(cand);
        if (d >= minSep) return cand;
        if (d > bestMinDist) {
          bestMinDist = d;
          best = cand;
        }
      }
      return best;
    }

    const makeCandidate = (slotFrac: number, yShift = 0): { readonly x: number; readonly y: number } => {
      const jitter = ((hashSeed(commodoreId) % 1000) / 1000 - 0.5) * 0.06;
      const x = clamp(bounds.minX + spanX * clamp(slotFrac + jitter, 0.08, 0.92), bounds.minX, bounds.maxX);
      const baseYFrac = 0.74 + ((hashSeed(`${commodoreId}:y`) % 1000) / 1000) * 0.16;
      const y = clamp(bounds.minY + spanY * clamp(baseYFrac + yShift, 0.25, 0.96), bounds.minY, bounds.maxY);
      return { x, y };
    };

    const baseFrac = total <= 1 ? 0.5 : (index + 0.5) / total;
    const primary = makeCandidate(baseFrac);
    if (actors.size === 0) return primary;

    if (minDistToExisting(primary) >= minSep) return primary;

    let best = primary;
    let bestMinDist = minDistToExisting(primary);
    const probeCount = Math.max(6, total + 4);
    for (let i = 0; i < probeCount; i += 1) {
      const frac = (i + 0.5) / probeCount;
      const cand = makeCandidate(frac, i % 2 === 0 ? 0 : -0.14);
      const d = minDistToExisting(cand);
      if (d >= minSep) return cand;
      if (d > bestMinDist) {
        bestMinDist = d;
        best = cand;
      }
    }
    return best;
  };

  const pickEdgePatrolWaypoint = (
    actor: InternalActorState,
    edge: CompanionSnapEdge,
    plannedTargets: readonly { readonly x: number; readonly y: number }[],
  ): { readonly x: number; readonly y: number } => {
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const minSep = getMinActorSeparation();
    const isHorizontal = edge === "bottom" || edge === "top";
    const span = isHorizontal ? spanX : spanY;
    const minDist = Math.min(span * 0.28, Math.max(72, bounds.actorSizePx * 2.0));
    const maxDist = Math.max(minDist + 64, Math.min(360, span * 0.55));

    let bestX = actor.x;
    let bestY = actor.y;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const rx = isHorizontal ? bounds.minX + rand() * spanX : (edge === "left" ? bounds.minX : bounds.maxX);
      const ry = isHorizontal ? (edge === "top" ? bounds.minY : bounds.maxY) : bounds.minY + rand() * spanY;
      const dSelf = Math.hypot(rx - actor.x, ry - actor.y);
      if (dSelf < minDist * 0.5) continue;

      let minOther = Number.POSITIVE_INFINITY;
      for (let i = 0; i < plannedTargets.length; i += 1) {
        const pt = plannedTargets[i]!;
        const d = Math.hypot(rx - pt.x, ry - pt.y);
        if (d < minOther) minOther = d;
      }
      const distPenalty = dSelf > maxDist ? (dSelf - maxDist) * 0.45 : 0;
      const sepScore = Number.isFinite(minOther) ? Math.min(minOther, minSep * 2) : minSep * 2;
      const score = sepScore - distPenalty + Math.min(dSelf, maxDist) * 0.25;
      if (score > bestScore) {
        bestScore = score;
        bestX = rx;
        bestY = ry;
      }
      if (minOther >= minSep && dSelf >= minDist && dSelf <= maxDist) {
        return { x: rx, y: ry };
      }
    }

    if (bestScore === Number.NEGATIVE_INFINITY || Math.hypot(bestX - actor.x, bestY - actor.y) <= ARRIVAL_EPSILON_PX) {
      if (isHorizontal) {
        const midX = (bounds.minX + bounds.maxX) * 0.5;
        const step = Math.max(ARRIVAL_EPSILON_PX * 4, Math.min(180, spanX * 0.32));
        bestX = clamp(actor.x + (actor.x >= midX ? -step : step), bounds.minX, bounds.maxX);
        bestY = edge === "top" ? bounds.minY : bounds.maxY;
      } else {
        const midY = (bounds.minY + bounds.maxY) * 0.5;
        const step = Math.max(ARRIVAL_EPSILON_PX * 4, Math.min(150, spanY * 0.32));
        bestX = edge === "left" ? bounds.minX : bounds.maxX;
        bestY = clamp(actor.y + (actor.y >= midY ? -step : step), bounds.minY, bounds.maxY);
      }
    }

    return {
      x: clamp(bestX, bounds.minX, bounds.maxX),
      y: clamp(bestY, bounds.minY, bounds.maxY),
    };
  };

  const pickRoamWaypoint = (
    actor: InternalActorState,
    plannedTargets: readonly { readonly x: number; readonly y: number }[],
    options: { readonly respectSnappedEdge?: boolean; readonly maxDistanceOverride?: number } = {},
  ): { readonly x: number; readonly y: number } => {
    if (options.respectSnappedEdge !== false && actor.snappedEdge !== null) {
      return pickEdgePatrolWaypoint(actor, actor.snappedEdge, plannedTargets);
    }

    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const largeRoster = actors.size > LARGE_ROSTER_THRESHOLD;
    const minDistFromSelf = Math.min(Math.hypot(spanX, spanY) * 0.25, Math.max(78, bounds.actorSizePx * 2.0));
    const maxDistFromSelf = options.maxDistanceOverride
      ?? (largeRoster
        ? Math.max(minDistFromSelf + 64, Math.min(240, Math.hypot(spanX, spanY) * 0.36))
        : Math.max(minDistFromSelf + 80, Math.min(420, Math.hypot(spanX, spanY) * 0.52)));
    const minSeparation = getMinActorSeparation();

    let bestX = actor.x;
    let bestY = actor.y;
    let bestScore = Number.NEGATIVE_INFINITY;

    // P3: 자동 기본값은 edge-band이지만, 사용자가 명시적으로 free를 고르면 7명 이상에서도 자유 배회를 존중한다.
    const useEdgeBand = behaviorPreferences.roamRange === "edge-band";
    const attempts = useEdgeBand ? 24 : 16;

    // V2: 초광폭(>=2400px) 소인원(2~5명)에서 일정 시간(>=8s) 교류가 없을 때 이웃 사령관의 실제 만남 반경 안쪽을 향해
    // 저속 이동 속도(18~28px/s) 그대로 완만하게 합류하는 산책 목적지 편향을 적용한다(상호작용 ON && motionMode !== "still"일 때만).
    const ultrawideRendezvousEligible =
      workArea.width >= ULTRAWIDE_RENDEZVOUS_MIN_WIDTH_PX
      && actors.size >= ULTRAWIDE_RENDEZVOUS_MIN_ACTORS
      && actors.size <= ULTRAWIDE_RENDEZVOUS_MAX_ACTORS
      && timeSinceLastPairInteractionSec >= ULTRAWIDE_RENDEZVOUS_IDLE_SEC
      && behaviorPreferences.interactionsEnabled
      && behaviorPreferences.motionMode !== "still"
      && actor.interactCooldownSec <= 0
      && !actor.pinned;

    // V1/V2: 광폭 화면 소인원(<=6명)에서는 상호작용이 켜져 있을 때 자연스럽게 이웃 대면 반경 안쪽으로
    // 경유지를 유도해 억지 집결 없이도 교류가 일어나도록 한다.
    if (
      (ultrawideRendezvousEligible && rand() < 0.92)
      || (
        !largeRoster
        && actors.size >= 2
        && behaviorPreferences.interactionsEnabled
        && behaviorPreferences.motionMode !== "still"
        && spanX >= WIDE_SCREEN_INTERACT_MIN_SPAN_PX
        && actor.interactCooldownSec <= 0
        && !actor.pinned
        && rand() < 0.5
      )
    ) {
      const neighbors: InternalActorState[] = [];
      for (const other of actors.values()) {
        if (other.actorKey === actor.actorKey) continue;
        if (
          other.dragging
          || other.actorKey === selectedActorKey
          || other.actorKey === hoveredActorKey
          || other.spec.needsAttention
          || isActorWorkingSpec(other.spec)
          || other.interactCooldownSec > 0
        ) {
          continue;
        }
        const dNeighbor = Math.hypot(other.x - actor.x, other.y - actor.y);
        if (dNeighbor > PAIR_INTERACT_MAX_DIST_PX * 1.1) {
          neighbors.push(other);
        }
      }
      if (neighbors.length > 0) {
        let partner: InternalActorState;
        if (ultrawideRendezvousEligible) {
          // 초광폭 합류 시 이미 나를 향해 접근 중인 이웃(양방향 완만 합류)을 최우선으로,
          // 그다음 가장 가까운 유휴 이웃을 선택해 저속(18~28px/s)을 유지하면서 만남 반경 도달 시간을 절반으로 줄인다.
          const isApproachingActor = (candidate: InternalActorState): boolean => {
            if (!candidate.moving) return false;
            const curDist = Math.hypot(candidate.x - actor.x, candidate.y - actor.y);
            const tgtDist = Math.hypot(candidate.targetX - actor.x, candidate.targetY - actor.y);
            return tgtDist <= Math.max(PAIR_INTERACT_MAX_DIST_PX * 1.35, curDist * 0.45);
          };
          neighbors.sort((lhs, rhs) => {
            const lhsApp = isApproachingActor(lhs) ? 0 : 1;
            const rhsApp = isApproachingActor(rhs) ? 0 : 1;
            if (lhsApp !== rhsApp) return lhsApp - rhsApp;
            return Math.hypot(lhs.x - actor.x, lhs.y - actor.y) - Math.hypot(rhs.x - actor.x, rhs.y - actor.y);
          });
          partner = neighbors[0]!;
        } else {
          partner = neighbors[Math.floor(rand() * neighbors.length) % neighbors.length]!;
        }
        const approachingMe = ultrawideRendezvousEligible
          && partner.moving
          && Math.hypot(partner.targetX - actor.x, partner.targetY - actor.y) <= PAIR_INTERACT_MAX_DIST_PX * 1.35;
        const anchorX = approachingMe ? (actor.x + partner.x) * 0.5 : (partner.moving ? partner.targetX : partner.x);
        const anchorY = approachingMe ? (actor.y + partner.y) * 0.5 : (partner.moving ? partner.targetY : partner.y);
        const minInteractDist = Math.max(PAIR_INTERACT_MIN_DIST_PX, bounds.actorSizePx * 1.15);
        const minRing = Math.max(minInteractDist + 8, bounds.actorSizePx * 1.25 + STROLL_SEPARATION_EXTRA_PX);
        const maxRing = ultrawideRendezvousEligible
          ? Math.max(minRing + 6, Math.min(PAIR_INTERACT_MAX_DIST_PX - 24, 92))
          : Math.max(minRing + 10, PAIR_INTERACT_MAX_DIST_PX - 16);
        const angleSpread = ultrawideRendezvousEligible ? 0.45 : 0.9;
        const angle = Math.atan2(actor.y - anchorY, actor.x - anchorX) + (rand() - 0.5) * angleSpread;
        const radius = minRing + rand() * (maxRing - minRing);
        let tx = clamp(anchorX + Math.cos(angle) * radius, bounds.minX, bounds.maxX);
        let ty = clamp(anchorY + Math.sin(angle) * radius, bounds.minY, bounds.maxY);
        if (ultrawideRendezvousEligible && useEdgeBand) {
          // 이웃이 머무는 외곽 변 띠로 정렬하되, 실제 만남 반경(PAIR_INTERACT_MAX_DIST_PX)을 벗어나지 않을 때만 적용한다.
          let bandX = tx;
          let bandY = ty;
          const partnerRelY = (anchorY - bounds.minY) / spanY;
          if (partnerRelY >= 0.72) {
            bandY = clamp(ty, bounds.minY + 0.78 * spanY, bounds.minY + 0.98 * spanY);
          } else if (anchorX <= bounds.minX + spanX * 0.2) {
            bandX = clamp(tx, bounds.minX + 0.01 * spanX, bounds.minX + 0.13 * spanX);
          } else if (anchorX >= bounds.minX + spanX * 0.8) {
            bandX = clamp(tx, bounds.minX + 0.87 * spanX, bounds.minX + 0.99 * spanX);
          }
          const bandDistToPartner = Math.hypot(bandX - anchorX, bandY - anchorY);
          if (bandDistToPartner >= minRing && bandDistToPartner <= PAIR_INTERACT_MAX_DIST_PX - 10) {
            tx = bandX;
            ty = bandY;
          }
        }
        let clear = true;
        const minClearDist = bounds.actorSizePx * 1.2 + STROLL_SEPARATION_EXTRA_PX;
        for (let i = 0; i < plannedTargets.length; i += 1) {
          const pt = plannedTargets[i]!;
          if (Math.hypot(pt.x - anchorX, pt.y - anchorY) <= 1) continue;
          if (Math.hypot(tx - pt.x, ty - pt.y) < minClearDist) {
            clear = false;
            break;
          }
        }
        if (clear && Math.hypot(tx - actor.x, ty - actor.y) >= minDistFromSelf * 0.5) {
          return { x: tx, y: ty };
        }
      }
    }

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let rx: number;
      let ry: number;
      if (useEdgeBand) {
        // 2D 외곽 산책 띠(edge-band): 작업창 중앙([0.16..0.84] x [0.12..0.72])을 비우고
        // 하단·좌·우(대규모 로스터는 상단 포함) 완만한 2D 띠 위를 느긋하게 이동한다.
        const zoneRoll = rand();
        if (largeRoster) {
          if (zoneRoll < 0.44) {
            rx = bounds.minX + (0.04 + rand() * 0.92) * spanX;
            ry = bounds.minY + (0.80 + rand() * 0.18) * spanY;
          } else if (zoneRoll < 0.63) {
            rx = bounds.minX + rand() * 0.12 * spanX;
            ry = bounds.minY + (0.16 + rand() * 0.56) * spanY;
          } else if (zoneRoll < 0.82) {
            rx = bounds.minX + (0.88 + rand() * 0.12) * spanX;
            ry = bounds.minY + (0.16 + rand() * 0.56) * spanY;
          } else {
            rx = bounds.minX + (0.12 + rand() * 0.76) * spanX;
            ry = bounds.minY + (0.02 + rand() * 0.07) * spanY;
          }
        } else if (zoneRoll < 0.58) {
          rx = bounds.minX + (0.04 + rand() * 0.92) * spanX;
          ry = bounds.minY + (0.76 + rand() * 0.22) * spanY;
        } else if (zoneRoll < 0.79) {
          rx = bounds.minX + (0.01 + rand() * 0.13) * spanX;
          ry = bounds.minY + (0.18 + rand() * 0.60) * spanY;
        } else {
          rx = bounds.minX + (0.86 + rand() * 0.13) * spanX;
          ry = bounds.minY + (0.18 + rand() * 0.60) * spanY;
        }
      } else {
        // free: 전체 안전 영역 자유 배회(하단 65%에 자연스러운 가중치)
        rx = bounds.minX + rand() * spanX;
        const rawY = rand();
        const biasedY = rawY < 0.7 ? 0.35 + (rawY / 0.7) * 0.65 : ((rawY - 0.7) / 0.3) * 0.35;
        ry = clamp(bounds.minY + biasedY * spanY, bounds.minY, bounds.maxY);
      }

      const dSelf = Math.hypot(rx - actor.x, ry - actor.y);
      if (dSelf < minDistFromSelf * 0.5) continue;

      let minOther = Number.POSITIVE_INFINITY;
      for (let i = 0; i < plannedTargets.length; i += 1) {
        const pt = plannedTargets[i]!;
        const d = Math.hypot(rx - pt.x, ry - pt.y);
        if (d < minOther) minOther = d;
      }

      const distPenalty = dSelf > maxDistFromSelf ? (dSelf - maxDistFromSelf) * 0.4 : 0;
      const sepScore = Number.isFinite(minOther) ? Math.min(minOther, minSeparation * 2) : minSeparation * 2;
      const score = sepScore - distPenalty + Math.min(dSelf, maxDistFromSelf) * 0.25;
      if (score > bestScore) {
        bestScore = score;
        bestX = rx;
        bestY = ry;
      }
      if (minOther >= minSeparation && dSelf >= minDistFromSelf && dSelf <= maxDistFromSelf) {
        return { x: rx, y: ry };
      }
    }

    if (bestScore === Number.NEGATIVE_INFINITY || Math.hypot(bestX - actor.x, bestY - actor.y) <= ARRIVAL_EPSILON_PX) {
      const midX = (bounds.minX + bounds.maxX) * 0.5;
      const midY = (bounds.minY + bounds.maxY) * 0.5;
      const fallbackStepX = Math.max(ARRIVAL_EPSILON_PX * 4, Math.min(200, spanX * 0.35));
      const fallbackStepY = Math.max(ARRIVAL_EPSILON_PX * 3, Math.min(130, spanY * 0.25));
      const dirX = actor.x >= midX ? -1 : 1;
      const dirY = actor.y >= midY ? -1 : 1;
      bestX = clamp(actor.x + dirX * fallbackStepX, bounds.minX, bounds.maxX);
      bestY = clamp(actor.y + dirY * fallbackStepY, bounds.minY, bounds.maxY);
    }

    return {
      x: clamp(bestX, bounds.minX, bounds.maxX),
      y: clamp(bestY, bounds.minY, bounds.maxY),
    };
  };

  const resolveEdgeSnapTarget = (
    actor: InternalActorState,
  ): { readonly edge: CompanionSnapEdge; readonly x: number; readonly y: number } | null => {
    if (edgeSnapThresholdPx <= 0) return null;
    const candidates: Array<{
      readonly edge: CompanionSnapEdge;
      readonly dist: number;
      readonly x: number;
      readonly y: number;
    }> = [
      { edge: "bottom", dist: Math.abs(bounds.maxY - actor.y), x: actor.x, y: bounds.maxY },
      { edge: "left", dist: Math.abs(actor.x - bounds.minX), x: bounds.minX, y: actor.y },
      { edge: "right", dist: Math.abs(bounds.maxX - actor.x), x: bounds.maxX, y: actor.y },
      { edge: "top", dist: Math.abs(actor.y - bounds.minY), x: actor.x, y: bounds.minY },
    ];

    candidates.sort((a, b) => a.dist - b.dist);
    const nearest = candidates[0]!;
    if (nearest.dist > edgeSnapThresholdPx) return null;

    let snapX = clamp(nearest.x, bounds.minX, bounds.maxX);
    let snapY = clamp(nearest.y, bounds.minY, bounds.maxY);

    // 같은 가장자리에 이미 앉은 다른 사령관과 정중앙이 겹치면 가장자리를 따라 살짝 비켜 배치한다.
    const minSnapSep = bounds.hitRadiusPx * 1.8;
    const horizontal = nearest.edge === "bottom" || nearest.edge === "top";
    for (const other of actors.values()) {
      if (other.actorKey === actor.actorKey) continue;
      if (Math.hypot(snapX - other.x, snapY - other.y) < minSnapSep) {
        if (horizontal) {
          const dir = snapX >= other.x ? 1 : -1;
          const shifted = clamp(other.x + dir * minSnapSep, bounds.minX, bounds.maxX);
          snapX = Math.abs(shifted - other.x) >= minSnapSep * 0.7
            ? shifted
            : clamp(other.x - dir * minSnapSep, bounds.minX, bounds.maxX);
        } else {
          const dir = snapY >= other.y ? 1 : -1;
          const shifted = clamp(other.y + dir * minSnapSep, bounds.minY, bounds.maxY);
          snapY = Math.abs(shifted - other.y) >= minSnapSep * 0.7
            ? shifted
            : clamp(other.y - dir * minSnapSep, bounds.minY, bounds.maxY);
        }
      }
    }

    return { edge: nearest.edge, x: snapX, y: snapY };
  };

  const resolveStepAsideTarget = (
    actor: InternalActorState,
    avoidX: number,
    avoidY: number,
  ): { readonly edge: CompanionSnapEdge; readonly x: number; readonly y: number } => {
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const minAvoidDist = Math.min(Math.hypot(spanX, spanY) * 0.45, Math.max(132, bounds.actorSizePx * 3.4));
    const minSep = getMinActorSeparation();
    const safeAvoidX = Number.isFinite(avoidX) ? avoidX : actor.x;
    const safeAvoidY = Number.isFinite(avoidY) ? avoidY : actor.y;

    const shift = Math.max(minAvoidDist, 140);
    const rawCandidates: Array<{ readonly edge: CompanionSnapEdge; readonly x: number; readonly y: number }> = [
      { edge: "left", x: bounds.minX, y: clamp(actor.y, bounds.minY, bounds.maxY) },
      { edge: "right", x: bounds.maxX, y: clamp(actor.y, bounds.minY, bounds.maxY) },
      { edge: "bottom", x: clamp(actor.x, bounds.minX, bounds.maxX), y: bounds.maxY },
      { edge: "top", x: clamp(actor.x, bounds.minX, bounds.maxX), y: bounds.minY },
      { edge: "bottom", x: clamp(safeAvoidX - shift, bounds.minX, bounds.maxX), y: bounds.maxY },
      { edge: "bottom", x: clamp(safeAvoidX + shift, bounds.minX, bounds.maxX), y: bounds.maxY },
      { edge: "left", x: bounds.minX, y: clamp(safeAvoidY - shift, bounds.minY, bounds.maxY) },
      { edge: "left", x: bounds.minX, y: clamp(safeAvoidY + shift, bounds.minY, bounds.maxY) },
      { edge: "right", x: bounds.maxX, y: clamp(safeAvoidY - shift, bounds.minY, bounds.maxY) },
      { edge: "right", x: bounds.maxX, y: clamp(safeAvoidY + shift, bounds.minY, bounds.maxY) },
      { edge: "bottom", x: bounds.minX, y: bounds.maxY },
      { edge: "bottom", x: bounds.maxX, y: bounds.maxY },
      { edge: "top", x: bounds.minX, y: bounds.minY },
      { edge: "top", x: bounds.maxX, y: bounds.minY },
    ];

    const minDistToOthers = (x: number, y: number): number => {
      let closest = Number.POSITIVE_INFINITY;
      for (const other of actors.values()) {
        if (other.actorKey === actor.actorKey) continue;
        const d = Math.hypot(x - other.x, y - other.y);
        if (d < closest) closest = d;
      }
      return closest;
    };

    let bestClear: { readonly edge: CompanionSnapEdge; readonly x: number; readonly y: number; readonly travel: number } | null = null;
    let bestFallback: { readonly edge: CompanionSnapEdge; readonly x: number; readonly y: number; readonly avoidDist: number } | null = null;

    for (let i = 0; i < rawCandidates.length; i += 1) {
      const c = rawCandidates[i]!;
      const avoidDist = Math.hypot(c.x - safeAvoidX, c.y - safeAvoidY);
      const travel = Math.hypot(c.x - actor.x, c.y - actor.y);
      const otherDist = minDistToOthers(c.x, c.y);

      if (avoidDist >= minAvoidDist && otherDist >= minSep * 0.75 && travel > ARRIVAL_EPSILON_PX) {
        if (!bestClear || travel < bestClear.travel) {
          bestClear = { edge: c.edge, x: c.x, y: c.y, travel };
        }
      }
      if (!bestFallback || avoidDist > bestFallback.avoidDist) {
        bestFallback = { edge: c.edge, x: c.x, y: c.y, avoidDist };
      }
    }

    if (bestClear) return { edge: bestClear.edge, x: bestClear.x, y: bestClear.y };
    const fb = bestFallback!;
    return { edge: fb.edge, x: fb.x, y: fb.y };
  };

  const usesWorkRhythm = (spec: CompanionActorSpec): boolean =>
    spec.actorKind !== "admiral"
    && spec.state === "running"
    && !spec.workStep?.trim()
    && (spec.activity === null || spec.activity === "run");

  const evaluatePresentation = (
    actor: InternalActorState,
  ): ActorPresentation => {
    const focused = actor.actorKey === selectedActorKey;
    const interacting = actor.interactingWithActorKey !== null && actor.interactTimerSec > 0;
    const rhythmWorkStep =
      usesWorkRhythm(actor.spec)
      && actor.workRhythmTimerSec > 0
        ? WORK_POSE_CYCLE[actor.workPoseCycleIndex % WORK_POSE_CYCLE.length]!
        : actor.spec.workStep;
    return resolveActorPresentation({
      admiralStarState: actor.spec.actorKind === "admiral" ? actor.spec.admiralStarState ?? "idle" : undefined,
      state: actor.spec.state,
      activity: actor.spec.activity,
      workStep: rhythmWorkStep,
      needsAttention: actor.spec.needsAttention,
      focused: focused && !actor.dragging,
      conversing: focused && !actor.dragging,
      bantering: interacting && actor.interactMode === "talk",
      moving: actor.moving,
      sprinting: actor.moving && (actor.sprinting || actor.moveSpeed > WORLD_ACTOR_SPRINT_SPEED),
      emoteKind: actor.reactionTimers.emoteKind,
      emoteRemainingSec: actor.reactionTimers.emoteTimer,
      emoteElapsedSec: actor.reactionTimers.emoteElapsed,
      surprised: actor.dragging || actor.reactionTimers.surprisedTimer > 0,
      inAttentionRange: true,
    });
  };

  const syncPresentation = (actor: InternalActorState): void => {
    actor.presentation = evaluatePresentation(actor);
  };

  const syncLift = (actor: InternalActorState): void => {
    if (actor.dragging) {
      actor.liftY = DRAG_CARRY_LIFT_Y;
      actor.jumpVel = 0;
      return;
    }
    const lift = computeActorLift({
      moving: actor.moving,
      hopBoost: actor.hopBoost,
      phaseSec: actor.phaseSec,
      phaseOffset: actor.phaseOffset,
    });
    actor.liftY = lift.totalLift;
    actor.jumpVel = lift.jumpVel;
  };

  const endPairInteraction = (actor: InternalActorState, applyCooldown = true): void => {
    const partnerKey = actor.interactingWithActorKey;
    if (partnerKey === null && actor.interactTimerSec <= 0) return;
    const cooldown = applyCooldown
      ? PAIR_INTERACT_COOLDOWN_MIN_SEC + rand() * (PAIR_INTERACT_COOLDOWN_MAX_SEC - PAIR_INTERACT_COOLDOWN_MIN_SEC)
      : 0;
    const clearOne = (target: InternalActorState): void => {
      target.interactingWithActorKey = null;
      target.interactTimerSec = 0;
      if (applyCooldown) {
        target.interactCooldownSec = Math.max(target.interactCooldownSec, cooldown);
      }
      target.targetYaw = 0;
      target.commandReactionKind = null;
      target.commandReactionTimerSec = 0;
      target.calmEmoteActive = false;
      target.reactionTimers = createActorReactionTimers();
      target.settleTimer = Math.max(target.settleTimer, settleDur);
      target.restTimerSec = sampleRestDelayMs() / 1000;
      syncLift(target);
      syncPresentation(target);
    };
    clearOne(actor);
    if (partnerKey !== null) {
      const partner = actors.get(partnerKey);
      if (partner && partner.interactingWithActorKey === actor.actorKey) {
        clearOne(partner);
      }
    }
  };

  const resolveBehaviorKind = (actor: InternalActorState): CompanionBehaviorKind => {
    if (actor.dragging) return "drag";
    if (actor.hoverFrozen) return "hover-freeze";
    if (actor.stepAsideActive) return "step-aside";
    if (actor.interactingWithActorKey !== null && actor.interactTimerSec > 0) return "interact";
    if (actor.moving) return actor.sprinting || actor.moveSpeed > WORLD_ACTOR_SPRINT_SPEED ? "sprint" : "walk";
    if (actor.lookAroundTimer > 0) return "look-around";
    if (actor.attentionPulseActive) return "attention";
    if (actor.reactionTimers.emoteTimer > 0 && actor.reactionTimers.emoteKind !== null) {
      return actor.reactionTimers.emoteKind;
    }
    if (actor.presentation.attentionBeckon) return "attention";
    if (actor.presentation.working) return "work";
    return "idle";
  };

  const collectPlannedTargets = (excludeKey?: string): Array<{ readonly x: number; readonly y: number }> => {
    const out: Array<{ readonly x: number; readonly y: number }> = [];
    for (const actor of actors.values()) {
      if (actor.actorKey === excludeKey) continue;
      if (
        actor.actorKey === selectedActorKey
        || actor.dragging
        || actor.spec.needsAttention
        || !actor.moving
      ) {
        out.push({ x: actor.x, y: actor.y });
      } else {
        out.push({ x: actor.targetX, y: actor.targetY });
      }
    }
    return out;
  };

  const settleAdmiral = (actor: InternalActorState): void => {
    if (actor.dragging || actor.snapGliding || actor.stepAsideActive) return;
    endPairInteraction(actor, false);
    actor.moving = false;
    actor.sprinting = false;
    actor.moveSpeed = 0;
    actor.targetX = actor.x;
    actor.targetY = actor.y;
    actor.targetYaw = 0;
    actor.lookAroundTimer = 0;
    actor.hoverResumeTimerSec = 0;
    actor.hopBoost = 0;
    actor.commandReactionKind = null;
    actor.commandReactionTimerSec = 0;
    actor.calmEmoteActive = false;
    actor.reactionTimers = createActorReactionTimers();
    syncLift(actor);
    syncPresentation(actor);
  };

  const startActorMove = (
    actor: InternalActorState,
    target: { readonly x: number; readonly y: number },
    options: {
      readonly sprint?: boolean;
      readonly snapGlide?: boolean;
      readonly stepAside?: boolean;
    } = {},
  ): boolean => {
    if (!options.snapGlide && !options.stepAside && suppressAdmiralMotion(actor)) return false;
    const dist = Math.hypot(target.x - actor.x, target.y - actor.y);
    if (dist <= ARRIVAL_EPSILON_PX) return false;
    endPairInteraction(actor, false);
    actor.targetX = clamp(target.x, bounds.minX, bounds.maxX);
    actor.targetY = clamp(target.y, bounds.minY, bounds.maxY);
    actor.moving = true;
    actor.sprinting = Boolean(options.sprint);
    actor.snapGliding = Boolean(options.snapGlide);
    actor.stepAsideActive = Boolean(options.stepAside);
    actor.idleSinceLastMoveSec = 0;
    if (!options.snapGlide && !options.stepAside) {
      actor.moveCount += 1;
    }
    actor.hoverFrozen = false;
    actor.hoverResumeTimerSec = 0;
    actor.stallTimerSec = 0;
    actor.stallRefX = actor.x;
    actor.stallRefY = actor.y;
    actor.currentWalkSpeed = sampleWalkSpeedPxPerSec();
    actor.lookAroundTimer = 0;
    actor.lookAroundDuration = 0;
    actor.settleTimer = 0;
    actor.workRhythmTimerSec = 0;
    actor.attentionPulseActive = false;
    actor.commandReactionKind = null;
    actor.commandReactionTimerSec = 0;
    actor.calmEmoteActive = false;
    actor.reactionTimers = createActorReactionTimers();
    if (!options.stepAside) {
      actor.hopBoost = 0;
    }
    syncLift(actor);
    syncPresentation(actor);
    return true;
  };

  const startActorWorkRhythm = (actor: InternalActorState): boolean => {
    if (
      behaviorPreferences.motionMode === "still"
      || actor.dragging
      || actor.moving
      || actor.spec.actorKind === "admiral"
      || !isActorWorkingSpec(actor.spec)
    ) {
      return false;
    }
    actor.workPoseCycleIndex = (actor.workPoseCycleIndex + 1) % WORK_POSE_CYCLE.length;
    actor.workRhythmTimerSec = WORK_RHYTHM_MIN_SEC + rand() * (WORK_RHYTHM_MAX_SEC - WORK_RHYTHM_MIN_SEC);
    actor.workRhythmCooldownSec = WORK_RHYTHM_COOLDOWN_MIN_SEC + rand() * (WORK_RHYTHM_COOLDOWN_MAX_SEC - WORK_RHYTHM_COOLDOWN_MIN_SEC);
    actor.targetYaw = (actor.workPoseCycleIndex % 2 === 0 ? 1 : -1) * 0.16;
    syncPresentation(actor);
    return true;
  };

  const tryStartPairInteractions = (list: readonly InternalActorState[]): boolean => {
    if (!behaviorPreferences.interactionsEnabled || behaviorPreferences.motionMode === "still" || list.length < 2) {
      return false;
    }
    let startedAny = false;
    const isEligible = (a: InternalActorState): boolean =>
      !a.dragging
      && !suppressAdmiralMotion(a)
      && !(a.spec.actorKind === "admiral" && hasActiveActorReactionTimers(a.reactionTimers))
      && a.actorKey !== selectedActorKey
      && a.actorKey !== hoveredActorKey
      && !a.hoverFrozen
      && !a.spec.needsAttention
      && !isActorWorkingSpec(a.spec)
      && !a.stepAsideActive
      && !a.snapGliding
      && a.interactingWithActorKey === null
      && a.interactCooldownSec <= 0
      && a.reactionTimers.surprisedTimer <= 0;

    for (let i = 0; i < list.length; i += 1) {
      const a = list[i]!;
      if (!isEligible(a)) continue;
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j]!;
        if (!isEligible(b)) continue;
        // 최소 한 명이 산책 중일 때(또는 둘 다 유휴 근접) 자연스럽게 마주쳐 교류한다.
        if (!a.moving && !b.moving) continue;

        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const minInteractDist = Math.max(PAIR_INTERACT_MIN_DIST_PX, bounds.actorSizePx * 1.15);
        if (dist < minInteractDist || dist > PAIR_INTERACT_MAX_DIST_PX) continue;

        // 커서가 두 사령관 근처에 있으면 교류를 생략해 클릭/작업을 방해하지 않는다.
        if (trackedPointer !== null) {
          const da = Math.hypot(trackedPointer.x - a.hitX, trackedPointer.y - a.hitY);
          const db = Math.hypot(trackedPointer.x - b.hitX, trackedPointer.y - b.hitY);
          if (da < PAIR_INTERACT_CURSOR_GUARD_PX || db < PAIR_INTERACT_CURSOR_GUARD_PX) continue;
        }

        // 주변 밀집(nearbyOthers <= 1) 확인
        const midX = (a.x + b.x) * 0.5;
        const midY = (a.y + b.y) * 0.5;
        let nearbyOthers = 0;
        for (let k = 0; k < list.length; k += 1) {
          if (k === i || k === j) continue;
          const other = list[k]!;
          if (Math.hypot(other.x - midX, other.y - midY) <= PAIR_INTERACT_CROWD_RADIUS_PX) {
            nearbyOthers += 1;
            if (nearbyOthers > 1) break;
          }
        }
        if (nearbyOthers > 1) continue;

        // 두 사령관 정지 + 마주 보기(yaw 대면) + 기존 공유 리그 무음 교류 연출
        const durationSec = PAIR_INTERACT_MIN_SEC + rand() * (PAIR_INTERACT_MAX_SEC - PAIR_INTERACT_MIN_SEC);
        const dx = b.x - a.x;
        const faceSign = dx >= 0 ? 1 : -1;
        const partnerModes = ["wave", "clap", "cheer", "talk"] as const;
        const bMode = partnerModes[Math.floor(rand() * partnerModes.length) % partnerModes.length]!;

        const setupActor = (
          actor: InternalActorState,
          partnerKey: string,
          yawDir: number,
          mode: "talk" | "wave" | "clap" | "cheer",
        ): void => {
          actor.moving = false;
          actor.sprinting = false;
          actor.snapGliding = false;
          actor.stepAsideActive = false;
          actor.moveSpeed = 0;
          actor.targetX = actor.x;
          actor.targetY = actor.y;
          actor.lookAroundTimer = 0;
          actor.lookAroundDuration = 0;
          actor.settleTimer = 0;
          actor.attentionPulseActive = false;
          actor.interactingWithActorKey = partnerKey;
          actor.interactTimerSec = durationSec;
          actor.interactMode = mode;
          actor.targetYaw = yawDir * 0.68;
          actor.reactionTimers = createActorReactionTimers();
          if (mode !== "talk") {
            triggerActorEmoteTimers(actor.reactionTimers, mode, durationSec);
          }
          actor.phaseSec = 0;
          actor.hopBoost = Math.max(actor.hopBoost, 0.42);
          syncLift(actor);
          syncPresentation(actor);
        };

        setupActor(a, b.actorKey, faceSign, "talk");
        setupActor(b, a.actorKey, -faceSign, bMode);
        pairInteractionCount += 1;
        timeSinceLastPairInteractionSec = 0;
        startedAny = true;
        break;
      }
    }
    return startedAny;
  };

  const startActorEmote = (
    actor: InternalActorState,
    kind: ActorEmoteKind,
    durationSec: number,
    hopBoost: number,
    attentionPulse = false,
    calmTier = false,
  ): boolean => {
    actor.moving = false;
    actor.sprinting = false;
    actor.snapGliding = false;
    actor.stepAsideActive = false;
    actor.moveSpeed = 0;
    actor.targetX = actor.x;
    actor.targetY = actor.y;
    actor.targetYaw = 0;
    actor.lookAroundTimer = 0;
    actor.lookAroundDuration = 0;
    actor.attentionPulseActive = attentionPulse;
    actor.commandReactionKind = null;
    actor.commandReactionTimerSec = 0;
    actor.calmEmoteActive = calmTier;
    actor.lastEmoteKind = kind;
    actor.reactionTimers = createActorReactionTimers();
    if (hopBoost > 0 && actor.hopBoost <= 0) {
      actor.phaseSec = 0;
    }
    actor.hopBoost = Math.max(actor.hopBoost, hopBoost);
    triggerActorEmoteTimers(actor.reactionTimers, kind, durationSec);
    syncLift(actor);
    syncPresentation(actor);
    return true;
  };

  const startAutonomousBeat = (
    actor: InternalActorState,
    plannedTargets: Array<{ readonly x: number; readonly y: number }>,
  ): boolean => {
    const beat = chooseActorAutonomousBeat(actor.spec, actor.lastAutonomousCategory, actor.lastEmoteKind, rand);
    let started = false;
    if (beat.kind === "move") {
      if (actor.pinned || behaviorPreferences.roamRange === "pinned" || behaviorPreferences.motionMode === "still") {
        plannedTargets.push({ x: actor.x, y: actor.y });
        return false;
      }
      const target = pickRoamWaypoint(actor, plannedTargets, beat.sprint ? { maxDistanceOverride: 240 } : {});
      plannedTargets.push(target);
      // 저속 산책 기본 모드에서는 급발진 sprint 대신 부드러운 저속 산책을 유지한다(명시적 고속 테스트 설정은 존중).
      const allowSprint = explicitWalkSpeed !== null && beat.sprint;
      started = startActorMove(actor, target, { sprint: allowSprint });
    } else {
      plannedTargets.push({ x: actor.x, y: actor.y });
      if (beat.kind === "work") {
        started = startActorWorkRhythm(actor);
      } else if (beat.kind === "look") {
        started = startActorLookAround(actor);
      } else if (beat.kind === "emote") {
        const { kind, durationSec, hopBoost } = beat.preset;
        // P1: 자율 배경 이모트는 20Hz calm 티어로 재생해 산책 중 불필요한 60fps 승격 튐을 방지한다.
        started = startActorEmote(actor, kind, durationSec, hopBoost, beat.attention, true);
      }
    }
    if (started) {
      if (beat.kind === "move" || beat.kind === "look" || beat.kind === "emote") {
        actor.lastAutonomousCategory = beat.kind;
      }
      actor.restTimerSec = sampleRestDelayMs() / 1000;
    }
    return started;
  };

  const startCommandReaction = (
    actor: InternalActorState,
    kind: CompanionCommandReactionKind,
  ): boolean => {
    const preset = resolveActorCommandReactionPreset({
      kind,
      enabled: behaviorPreferences.commandReactionsEnabled,
      still: behaviorPreferences.motionMode === "still",
      reducedMotion,
      dragging: actor.dragging,
      needsAttention: actor.spec.needsAttention,
      calmRhythm: true,
    });
    if (!preset) {
      return false;
    }
    endPairInteraction(actor, false);
    const durationSec = preset.durationSec;
    actor.moving = false;
    actor.sprinting = false;
    actor.snapGliding = false;
    actor.stepAsideActive = false;
    actor.moveSpeed = 0;
    actor.targetX = actor.x;
    actor.targetY = actor.y;
    actor.targetYaw = 0;
    actor.lookAroundTimer = 0;
    actor.lookAroundDuration = 0;
    actor.workRhythmTimerSec = 0;
    actor.attentionPulseActive = false;
    actor.commandReactionKind = preset.kind;
    actor.commandReactionTimerSec = durationSec;
    actor.calmEmoteActive = preset.calmTier;
    actor.lastEmoteKind = preset.kind;
    actor.reactionTimers = createActorReactionTimers();
    actor.hopBoost = preset.hopBoost;
    triggerActorEmoteTimers(actor.reactionTimers, preset.kind, durationSec);
    syncLift(actor);
    syncPresentation(actor);
    return true;
  };

  const startActorLookAround = (actor: InternalActorState, durationSec = LOOK_AROUND_DURATION_SEC): boolean => {
    actor.moving = false;
    actor.sprinting = false;
    actor.snapGliding = false;
    actor.stepAsideActive = false;
    actor.moveSpeed = 0;
    actor.targetX = actor.x;
    actor.targetY = actor.y;
    actor.attentionPulseActive = false;
    actor.reactionTimers = createActorReactionTimers();
    actor.hopBoost = 0;
    actor.lookAroundDuration = Math.max(0.6, durationSec);
    actor.lookAroundTimer = actor.lookAroundDuration;
    actor.targetYaw = -0.68;
    syncLift(actor);
    syncPresentation(actor);
    return true;
  };

  const resolveActorOverlaps = (
    list: readonly InternalActorState[],
    pinnedKeys: ReadonlySet<string>,
  ): void => {
    if (list.length < 2) return;
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const desiredSep = Math.max(bounds.actorSizePx * 1.45, bounds.hitRadiusPx * 2.08);
    // 좁은 화면에서도 수학적으로 가능한 최대 비겹침 반경을 보장한다.
    const maxFeasibleSep = Math.sqrt((spanX * spanY) / Math.max(1, list.length * 1.18));
    const minSep = Math.min(desiredSep, Math.max(bounds.actorSizePx + STROLL_SEPARATION_EXTRA_PX, maxFeasibleSep));

    const maxPasses = 28;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      let anyOverlap = false;
      for (let i = 0; i < list.length; i += 1) {
        const a = list[i]!;
        if (a.dragging) continue;
        for (let j = i + 1; j < list.length; j += 1) {
          const b = list[j]!;
          if (b.dragging) continue;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist = Math.hypot(dx, dy);
          if (dist >= minSep) continue;
          anyOverlap = true;
          if (dist < 0.5) {
            const seedAngle = ((hashSeed(`${a.actorKey}|${b.actorKey}:${pass}`) % 360) * Math.PI) / 180;
            dx = Math.cos(seedAngle);
            dy = Math.sin(seedAngle);
            dist = 1;
          }
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = minSep - dist + 0.6;
          const aPinned = pinnedKeys.has(a.actorKey);
          const bPinned = pinnedKeys.has(b.actorKey);
          const aWeight = aPinned && !bPinned ? 0.15 : !aPinned && bPinned ? 0.85 : 0.5;
          const bWeight = 1 - aWeight;
          a.x = clamp(a.x - nx * overlap * aWeight, bounds.minX, bounds.maxX);
          a.y = clamp(a.y - ny * overlap * aWeight, bounds.minY, bounds.maxY);
          b.x = clamp(b.x + nx * overlap * bWeight, bounds.minX, bounds.maxX);
          b.y = clamp(b.y + ny * overlap * bWeight, bounds.minY, bounds.maxY);
        }
      }
      if (!anyOverlap) break;
    }

    // 코너에 몰려 반복 분리로도 남은 겹침이 있으면 가장 여유로운 지점으로 재배치한다.
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i]!;
      if (a.dragging || pinnedKeys.has(a.actorKey)) continue;
      let hasCollision = false;
      for (let j = 0; j < list.length; j += 1) {
        if (i === j) continue;
        const b = list[j]!;
        if (Math.hypot(a.x - b.x, a.y - b.y) < minSep * 0.96) {
          hasCollision = true;
          break;
        }
      }
      if (!hasCollision) continue;
      let bestX = a.x;
      let bestY = a.y;
      let bestMinDist = -1;
      const cols = Math.max(4, Math.ceil(Math.sqrt(list.length * (spanX / Math.max(1, spanY)))) + 2);
      const rows = Math.max(4, Math.ceil(list.length / cols) + 2);
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const cx = bounds.minX + ((c + 0.5) / cols) * spanX;
          const cy = bounds.minY + ((r + 0.5) / rows) * spanY;
          let closest = Number.POSITIVE_INFINITY;
          for (let j = 0; j < list.length; j += 1) {
            if (i === j) continue;
            const b = list[j]!;
            const d = Math.hypot(cx - b.x, cy - b.y);
            if (d < closest) closest = d;
          }
          if (closest > bestMinDist) {
            bestMinDist = closest;
            bestX = cx;
            bestY = cy;
          }
        }
      }
      a.x = clamp(bestX, bounds.minX, bounds.maxX);
      a.y = clamp(bestY, bounds.minY, bounds.maxY);
    }
  };

  const toPoseState = (actor: InternalActorState): CompanionActorPoseState => {
    const anchor: CompanionAnchorPoint = {
      x: clamp(Math.round(actor.hitX), 0, workArea.width),
      y: clamp(Math.round(actor.hitY), 0, workArea.height),
    };
    return {
      ...actor.presentation,
      actorKey: actor.actorKey,
      spec: actor.spec,
      x: actor.x,
      y: actor.y,
      targetX: actor.targetX,
      targetY: actor.targetY,
      hitX: actor.hitX,
      hitY: actor.hitY,
      hitRadius: actor.hitRadius,
      yaw: actor.yaw,
      moving: actor.moving,
      moveSpeed: actor.moveSpeed,
      liftY: actor.liftY,
      jumpVel: actor.jumpVel,
      isSelected: actor.actorKey === selectedActorKey,
      isHovered: actor.actorKey === hoveredActorKey,
      dragging: actor.dragging,
      snappedEdge: actor.snappedEdge,
      behaviorKind: resolveBehaviorKind(actor),
      anchor,
    };
  };

  return {
    get workArea() {
      return workArea;
    },

    setWorkArea(area) {
      const nextX = Number.isFinite(area.x) ? Math.round(area.x) : 0;
      const nextY = Number.isFinite(area.y) ? Math.round(area.y) : 0;
      const nextW = Math.max(120, Math.round(area.width));
      const nextH = Math.max(120, Math.round(area.height));
      const nextScale = Number.isFinite(area.scaleFactor) && area.scaleFactor > 0 ? area.scaleFactor : 1;
      if (
        nextX === workArea.x
        && nextY === workArea.y
        && nextW === workArea.width
        && nextH === workArea.height
        && nextScale === workArea.scaleFactor
      ) {
        return false;
      }
      const prevBounds = bounds;
      const prevSpanX = Math.max(1, prevBounds.maxX - prevBounds.minX);
      const prevSpanY = Math.max(1, prevBounds.maxY - prevBounds.minY);
      workArea = {
        x: nextX,
        y: nextY,
        width: nextW,
        height: nextH,
        scaleFactor: nextScale,
      };
      bounds = computeBoundsForPrefs(nextW, nextH);
      const nextSpanX = Math.max(0, bounds.maxX - bounds.minX);
      const nextSpanY = Math.max(0, bounds.maxY - bounds.minY);

      const pinnedKeys = new Set<string>();
      const allActors: InternalActorState[] = [];
      for (const id of actorOrder) {
        const actor = actors.get(id);
        if (!actor) continue;
        allActors.push(actor);
        const saved = !actor.dragging && !actor.moving
          ? lookupSavedPosition(actor.spec.connectionId, actor.spec.commodoreId)
          : undefined;
        if (saved) {
          const restored = resolveSavedCoordinates(saved);
          actor.x = restored.x;
          actor.y = restored.y;
          actor.targetX = restored.x;
          actor.targetY = restored.y;
          actor.snappedEdge = restored.snappedEdge;
          pinnedKeys.add(actor.actorKey);
        } else {
          // P3: 비저장 액터는 단순 clamp 대신 이전/새 작업 영역 비율로 재배치해 확대 시 좌상단 고립과 축소 시 겹침을 방지한다.
          const uX = clamp((actor.x - prevBounds.minX) / prevSpanX, 0, 1);
          const uY = clamp((actor.y - prevBounds.minY) / prevSpanY, 0, 1);
          actor.x = clamp(bounds.minX + uX * nextSpanX, bounds.minX, bounds.maxX);
          actor.y = clamp(bounds.minY + uY * nextSpanY, bounds.minY, bounds.maxY);
          if (!actor.dragging) {
            applySnappedEdgeCoordinate(actor);
          }
          if (actor.moving) {
            const tuX = clamp((actor.targetX - prevBounds.minX) / prevSpanX, 0, 1);
            const tuY = clamp((actor.targetY - prevBounds.minY) / prevSpanY, 0, 1);
            actor.targetX = clamp(bounds.minX + tuX * nextSpanX, bounds.minX, bounds.maxX);
            actor.targetY = clamp(bounds.minY + tuY * nextSpanY, bounds.minY, bounds.maxY);
          } else {
            actor.targetX = actor.x;
            actor.targetY = actor.y;
          }
        }
      }

      // 전체 액터 간 최소 간격 보장 반복 분리(separation pass).
      resolveActorOverlaps(allActors, pinnedKeys);

      for (const actor of allActors) {
        if (!actor.moving && !actor.dragging) {
          actor.targetX = actor.x;
          actor.targetY = actor.y;
        }
        updateHitBox(actor);
      }
      return true;
    },

    setHomeConnectionId(nextId) {
      homeConnectionId = typeof nextId === "string" && nextId.trim().length > 0 ? nextId.trim() : null;
    },

    setSavedActorPositions(positions) {
      const nextMap = new Map<string, CompanionSavedActorPosition>();
      if (positions) {
        for (const [id, rawPos] of Object.entries(positions)) {
          const sanitized = sanitizeSavedActorPosition(rawPos);
          if (sanitized) nextMap.set(id, sanitized);
        }
      }
      let changed = nextMap.size !== savedPositions.size;
      if (!changed) {
        for (const [id, nextPos] of nextMap.entries()) {
          const prev = savedPositions.get(id);
          if (
            !prev
            || prev.xRatio !== nextPos.xRatio
            || prev.yRatio !== nextPos.yRatio
            || prev.snappedEdge !== nextPos.snappedEdge
            || Boolean(prev.pinned) !== Boolean(nextPos.pinned)
          ) {
            changed = true;
            break;
          }
        }
      }
      if (!changed) return false;
      savedPositions.clear();
      for (const [id, pos] of nextMap.entries()) {
        savedPositions.set(id, pos);
      }
      let movedAny = false;
      for (const actor of actors.values()) {
        if (actor.dragging) continue;
        const saved = lookupSavedPosition(actor.spec.connectionId, actor.spec.commodoreId);
        if (!saved) continue;
        const restored = resolveSavedCoordinates(saved);
        if (
          Math.abs(actor.x - restored.x) > 0.5
          || Math.abs(actor.y - restored.y) > 0.5
          || actor.snappedEdge !== restored.snappedEdge
          || actor.pinned !== Boolean(saved.pinned)
        ) {
          endPairInteraction(actor, false);
          actor.x = restored.x;
          actor.y = restored.y;
          actor.targetX = restored.x;
          actor.targetY = restored.y;
          actor.snappedEdge = restored.snappedEdge;
          actor.pinned = saved.pinned === true;
          actor.moving = false;
          actor.sprinting = false;
          actor.snapGliding = false;
          actor.stepAsideActive = false;
          actor.moveSpeed = 0;
          updateHitBox(actor);
          syncLift(actor);
          syncPresentation(actor);
          movedAny = true;
        }
      }
      return movedAny;
    },

    syncActors(specs) {
      const nextKeys = new Set<string>();
      const nextOrder: string[] = [];
      let changed = false;

      for (let i = 0; i < specs.length; i += 1) {
        const spec = specs[i]!;
        const actorKey = buildCompanionActorKey(spec.connectionId, spec.commodoreId);
        if (nextKeys.has(actorKey)) continue;
        nextKeys.add(actorKey);
        nextOrder.push(actorKey);

        const existing = actors.get(actorKey);
        if (!existing) {
          const saved = lookupSavedPosition(spec.connectionId, spec.commodoreId);
          const restored = saved ? resolveSavedCoordinates(saved) : null;
          const spawn = restored ?? { ...computeSpawnPosition(actorKey, i, specs.length), snappedEdge: null };
          const reactionTimers = createActorReactionTimers();
          const created: InternalActorState = {
            actorKey,
            spec,
            x: spawn.x,
            y: spawn.y,
            targetX: spawn.x,
            targetY: spawn.y,
            yaw: 0,
            targetYaw: 0,
            moving: false,
            sprinting: false,
            snapGliding: false,
            stepAsideActive: false,
            stepAsideSkips: 0,
            dragging: false,
            snappedEdge: spawn.snappedEdge,
            pinned: saved?.pinned === true,
            hoverFrozen: false,
            hoverResumeTimerSec: 0,
            currentWalkSpeed: sampleWalkSpeedPxPerSec(),
            moveSpeed: 0,
            liftY: 0,
            jumpVel: 0,
            hopBoost: 0,
            phaseSec: 0,
            phaseOffset: (hashSeed(actorKey) % 100) * 0.05,
            settleTimer: 0,
            lookAroundTimer: 0,
            lookAroundDuration: 0,
            restTimerSec: (sampleRestDelayMs() / 1000) * (0.45 + ((hashSeed(`${actorKey}:rest`) % 100) / 100) * 0.7),
            idleSinceLastMoveSec: 0,
            moveCount: 0,
            interactingWithActorKey: null,
            interactTimerSec: 0,
            interactCooldownSec: 0,
            interactMode: "talk",
            stallTimerSec: 0,
            stallRefX: spawn.x,
            stallRefY: spawn.y,
            avoidSide: (hashSeed(`${actorKey}:side`) % 2 === 0 ? 1 : -1),
            workPoseCycleIndex: hashSeed(`${actorKey}:work`) % WORK_POSE_CYCLE.length,
            workRhythmTimerSec: 0,
            workRhythmCooldownSec: WORK_RHYTHM_COOLDOWN_MIN_SEC + ((hashSeed(`${actorKey}:wc`) % 100) / 100) * (WORK_RHYTHM_COOLDOWN_MAX_SEC - WORK_RHYTHM_COOLDOWN_MIN_SEC),
            attentionPulseActive: false,
            lastEmoteKind: null,
            lastAutonomousCategory: null,
            lastCommandReactionSeq: spec.lastCommandReaction?.seq ?? 0,
            commandReactionKind: null,
            commandReactionTimerSec: 0,
            calmEmoteActive: false,
            reactionTimers,
            hitX: spawn.x,
            hitY: spawn.y,
            hitRadius: bounds.hitRadiusPx,
            presentation: resolveActorPresentation({
              admiralStarState: spec.actorKind === "admiral" ? spec.admiralStarState ?? "idle" : undefined,
              state: spec.state,
              activity: spec.activity,
              workStep: spec.workStep,
              needsAttention: spec.needsAttention,
              focused: actorKey === selectedActorKey,
              conversing: actorKey === selectedActorKey,
              moving: false,
              sprinting: false,
              inAttentionRange: true,
            }),
          };
          updateHitBox(created);
          actors.set(actorKey, created);
          changed = true;
        } else {
          const prev = existing.spec;
          const visualChanged =
            prev.name !== spec.name
            || prev.role !== spec.role
            || prev.actorKind !== spec.actorKind
            || prev.admiralStarState !== spec.admiralStarState
            || prev.admiralStyle?.tone !== spec.admiralStyle?.tone
            || prev.admiralStyle?.hat !== spec.admiralStyle?.hat
            || prev.admiralStyle?.cape !== spec.admiralStyle?.cape
            || prev.admiralStyle?.trail !== spec.admiralStyle?.trail
            || prev.baseId !== spec.baseId
            || prev.shape !== spec.shape
            || prev.tone !== spec.tone
            || prev.quaker !== spec.quaker
            || prev.hat !== spec.hat
            || prev.weatherMode !== spec.weatherMode
            || prev.state !== spec.state
            || prev.activity !== spec.activity
            || prev.workStep !== spec.workStep
            || prev.askCount !== spec.askCount
            || (prev.approvalCount ?? 0) !== (spec.approvalCount ?? 0)
            || (prev.hasObjectiveAttention === true) !== (spec.hasObjectiveAttention === true)
            || (prev.hasErrorState === true) !== (spec.hasErrorState === true)
            || prev.needsAttention !== spec.needsAttention
            || prev.connectionId !== spec.connectionId
            || prev.connectionKind !== spec.connectionKind
            || prev.connectionLabel !== spec.connectionLabel;
          const nextReaction = spec.lastCommandReaction ?? null;
          const hasNewCommandReaction =
            nextReaction !== null
            && Number.isFinite(nextReaction.seq)
            && nextReaction.seq > existing.lastCommandReactionSeq;
          if (visualChanged) {
            const transitionReaction = spec.actorKind === "admiral" ? null : resolveActorStateTransitionReaction(prev, spec, {
              commandReactionsEnabled: behaviorPreferences.commandReactionsEnabled,
              hasCommandReaction: hasNewCommandReaction,
              calmRhythm: true,
              suppressEmotes: behaviorPreferences.motionMode === "still" || reducedMotion,
            });
            existing.spec = spec;
            if (suppressAdmiralMotion(existing)) settleAdmiral(existing);

            // 실제 결정 대기가 발생하면 배회·졸기 대신 즉시 정면으로 주의 환기한다.
            if (!prev.needsAttention && spec.needsAttention && !existing.dragging) {
              endPairInteraction(existing, false);
              existing.moving = false;
              existing.sprinting = false;
              existing.snapGliding = false;
              existing.stepAsideActive = false;
              existing.hoverFrozen = false;
              existing.moveSpeed = 0;
              existing.targetX = existing.x;
              existing.targetY = existing.y;
              existing.targetYaw = 0;
              existing.lookAroundTimer = 0;
              existing.lookAroundDuration = 0;
              existing.workRhythmTimerSec = 0;
              existing.attentionPulseActive = false;
              existing.commandReactionKind = null;
              existing.commandReactionTimerSec = 0;
              existing.calmEmoteActive = false;
              existing.reactionTimers = createActorReactionTimers();
            }

            // 실제 결정 대기가 해제되면 진행 중이던 주의 펄스를 즉시 정리하고 정상 포즈로 복귀한다.
            if (prev.needsAttention && !spec.needsAttention) {
              if (existing.attentionPulseActive || existing.reactionTimers.surprisedTimer > 0) {
                existing.reactionTimers = createActorReactionTimers();
                existing.attentionPulseActive = false;
              }
              existing.settleTimer = Math.max(existing.settleTimer, settleDur);
            }

            if (transitionReaction && !existing.dragging) {
              if (transitionReaction.hopBoost > 0 && !existing.moving && existing.hopBoost <= 0) {
                existing.phaseSec = 0;
              }
              existing.hopBoost = Math.max(existing.hopBoost, transitionReaction.hopBoost);
              if (transitionReaction.kind === "emote") {
                existing.calmEmoteActive = transitionReaction.calmTier === true;
                triggerActorEmoteTimers(existing.reactionTimers, transitionReaction.emote, transitionReaction.durationSec);
              } else if (transitionReaction.kind === "surprised") {
                existing.calmEmoteActive = false;
                existing.reactionTimers.surprisedTimer = Math.max(
                  existing.reactionTimers.surprisedTimer,
                  transitionReaction.durationSec,
                );
              } else {
                existing.settleTimer = Math.max(existing.settleTimer, transitionReaction.durationSec);
              }
              syncLift(existing);
            }
            syncPresentation(existing);
            changed = true;
          }
          if (hasNewCommandReaction) {
            existing.spec = spec;
            existing.lastCommandReactionSeq = nextReaction.seq;
            if (startCommandReaction(existing, nextReaction.kind)) {
              changed = true;
            }
          }
        }
      }

      for (const existingKey of [...actors.keys()]) {
        if (!nextKeys.has(existingKey)) {
          const removed = actors.get(existingKey);
          if (removed) endPairInteraction(removed, false);
          actors.delete(existingKey);
          if (selectedActorKey === existingKey) selectedActorKey = null;
          if (hoveredActorKey === existingKey) hoveredActorKey = null;
          if (draggingActorKey === existingKey) draggingActorKey = null;
          changed = true;
        }
      }

      if (
        actorOrder.length !== nextOrder.length
        || actorOrder.some((id, idx) => id !== nextOrder[idx])
      ) {
        actorOrder = nextOrder;
        changed = true;
      }

      return changed;
    },

    setSelectedCommodore(commodoreId, connectionId) {
      const normalized = resolveActorKey(commodoreId, connectionId);
      if (selectedActorKey === normalized) return false;
      const prevKey = selectedActorKey;
      selectedActorKey = normalized;

      if (prevKey) {
        const prevActor = actors.get(prevKey);
        if (prevActor) {
          if (!prevActor.moving && !prevActor.dragging) {
            prevActor.reactionTimers = createActorReactionTimers();
            prevActor.attentionPulseActive = false;
            prevActor.hopBoost = 0;
            syncLift(prevActor);
            prevActor.settleTimer = Math.max(prevActor.settleTimer, settleDur);
          }
          syncPresentation(prevActor);
        }
      }

      if (normalized) {
        const actor = actors.get(normalized);
        if (actor && !actor.dragging) {
          endPairInteraction(actor, false);
          actor.hoverFrozen = false;
          actor.hoverResumeTimerSec = 0;
          // 선택된 사령관은 즉시 걸음을 멈추고 공용 인사 이모트 프리셋(`greet`)을 재생한다.
          if (suppressAdmiralMotion(actor)) {
            settleAdmiral(actor);
            return true;
          }
          const preset = resolveActorEmotePreset("greet");
          startActorEmote(actor, preset.kind, preset.durationSec, preset.hopBoost, false);
        }
      }
      return true;
    },

    setHoveredCommodore(commodoreId, connectionId) {
      const normalized = resolveActorKey(commodoreId, connectionId);
      if (hoveredActorKey === normalized) return false;
      const prevKey = hoveredActorKey;
      hoveredActorKey = normalized;

      if (prevKey) {
        const prevActor = actors.get(prevKey);
        if (prevActor && prevActor.hoverFrozen) {
          prevActor.hoverFrozen = false;
          if (!prevActor.dragging && !prevActor.pinned && behaviorPreferences.motionMode !== "still" && behaviorPreferences.roamRange !== "pinned") {
            prevActor.hoverResumeTimerSec = HOVER_RESUME_DELAY_SEC;
          }
          syncPresentation(prevActor);
        }
      }

      if (normalized) {
        const actor = actors.get(normalized);
        if (actor && !actor.dragging) {
          endPairInteraction(actor, false);
          if (actor.moving && !actor.snapGliding && !actor.stepAsideActive) {
            // 고칠 것 4 (H1): 커서가 이동 중인 액터 위에 닿는 즉시 걸음을 멈추고 사용자를 바라본다.
            actor.moving = false;
            actor.sprinting = false;
            actor.moveSpeed = 0;
            actor.targetX = actor.x;
            actor.targetY = actor.y;
            actor.targetYaw = 0;
            actor.hoverFrozen = true;
            actor.hoverResumeTimerSec = 0;
            actor.settleTimer = Math.max(actor.settleTimer, settleDur);
            syncLift(actor);
            syncPresentation(actor);
          }
        }
      }
      return true;
    },

    setBehaviorPreferences(prefs) {
      const next: CompanionBehaviorPreferences = {
        hideAdmiral: prefs.hideAdmiral === true,
        motionMode: prefs.motionMode,
        roamRange: prefs.roamRange,
        interactionsEnabled: Boolean(prefs.interactionsEnabled),
        bottomSafeMarginEnabled: Boolean(prefs.bottomSafeMarginEnabled),
        remoteIndicatorEnabled: Boolean(prefs.remoteIndicatorEnabled),
        alwaysShowNametag: Boolean(prefs.alwaysShowNametag),
        hideOnFullScreen: Boolean(prefs.hideOnFullScreen),
        stillOnBattery: Boolean(prefs.stillOnBattery),
        commandReactionsEnabled: prefs.commandReactionsEnabled !== false,
      };
      if (
        behaviorPreferences.hideAdmiral === next.hideAdmiral
        && behaviorPreferences.motionMode === next.motionMode
        && behaviorPreferences.roamRange === next.roamRange
        && behaviorPreferences.interactionsEnabled === next.interactionsEnabled
        && behaviorPreferences.bottomSafeMarginEnabled === next.bottomSafeMarginEnabled
        && behaviorPreferences.remoteIndicatorEnabled === next.remoteIndicatorEnabled
        && behaviorPreferences.alwaysShowNametag === next.alwaysShowNametag
        && behaviorPreferences.hideOnFullScreen === next.hideOnFullScreen
        && behaviorPreferences.stillOnBattery === next.stillOnBattery
        && behaviorPreferences.commandReactionsEnabled === next.commandReactionsEnabled
      ) {
        return false;
      }
      const prevRoamRange = behaviorPreferences.roamRange;
      const bottomMarginChanged = behaviorPreferences.bottomSafeMarginEnabled !== next.bottomSafeMarginEnabled;
      behaviorPreferences = next;

      if (bottomMarginChanged) {
        bounds = computeBoundsForPrefs(workArea.width, workArea.height);
        for (const actor of actors.values()) {
          if (actor.dragging) continue;
          actor.x = clamp(actor.x, bounds.minX, bounds.maxX);
          actor.y = clamp(actor.y, bounds.minY, bounds.maxY);
          if (!actor.moving) {
            actor.targetX = actor.x;
            actor.targetY = actor.y;
          } else {
            actor.targetX = clamp(actor.targetX, bounds.minX, bounds.maxX);
            actor.targetY = clamp(actor.targetY, bounds.minY, bounds.maxY);
          }
          if (actor.snappedEdge !== null) {
            applySnappedEdgeCoordinate(actor);
            if (!actor.moving) {
              actor.targetX = actor.x;
              actor.targetY = actor.y;
            }
          }
          updateHitBox(actor);
        }
      }

      if (!next.interactionsEnabled || next.motionMode === "still") {
        for (const actor of actors.values()) {
          endPairInteraction(actor, false);
        }
      }

      if (!next.commandReactionsEnabled || next.motionMode === "still") {
        for (const actor of actors.values()) {
          if (actor.commandReactionTimerSec > 0 || actor.commandReactionKind !== null) {
            actor.commandReactionKind = null;
            actor.commandReactionTimerSec = 0;
            actor.calmEmoteActive = false;
            actor.reactionTimers = createActorReactionTimers();
            syncLift(actor);
            syncPresentation(actor);
          }
        }
      }

      if (next.motionMode === "still" || next.roamRange === "pinned") {
        for (const actor of actors.values()) {
          if (suppressAdmiralMotion(actor)) settleAdmiral(actor);
          if (actor.dragging || actor.snapGliding || actor.stepAsideActive) continue;
          if (actor.moving) {
            actor.moving = false;
            actor.sprinting = false;
            actor.moveSpeed = 0;
            actor.targetX = actor.x;
            actor.targetY = actor.y;
            actor.targetYaw = 0;
            actor.settleTimer = Math.max(actor.settleTimer, settleDur);
            syncLift(actor);
            syncPresentation(actor);
          }
          actor.hoverResumeTimerSec = 0;
        }
      } else {
        const switchedToEdgeBand = prevRoamRange !== "edge-band" && next.roamRange === "edge-band";
        const spanX = Math.max(1, bounds.maxX - bounds.minX);
        const spanY = Math.max(1, bounds.maxY - bounds.minY);
        const isInsideCenterZone = (x: number, y: number): boolean => {
          const relX = (x - bounds.minX) / spanX;
          const relY = (y - bounds.minY) / spanY;
          return relX > 0.16 && relX < 0.84 && relY > 0.12 && relY < 0.72;
        };
        for (const actor of actors.values()) {
          actor.restTimerSec = Math.min(actor.restTimerSec, sampleRestDelayMs() / 1000);
          if (
            switchedToEdgeBand
            && !actor.dragging
            && !actor.pinned
            && !actor.snapGliding
            && !actor.stepAsideActive
            && (isInsideCenterZone(actor.x, actor.y) || (actor.moving && isInsideCenterZone(actor.targetX, actor.targetY)))
          ) {
            const target = pickRoamWaypoint(actor, collectPlannedTargets(actor.actorKey));
            startActorMove(actor, target);
          }
        }
      }
      return true;
    },

    getBehaviorPreferences() {
      return { ...behaviorPreferences };
    },

    setReducedMotion(nextReduced) {
      const next = Boolean(nextReduced);
      if (reducedMotion === next) return;
      reducedMotion = next;
      if (reducedMotion) {
        for (const actor of actors.values()) {
          if (suppressAdmiralMotion(actor)) settleAdmiral(actor);
          if (actor.commandReactionTimerSec > 0 || actor.commandReactionKind !== null) {
            actor.commandReactionKind = null;
            actor.commandReactionTimerSec = 0;
            actor.calmEmoteActive = false;
            actor.reactionTimers = createActorReactionTimers();
            syncLift(actor);
            syncPresentation(actor);
          }
        }
      }
    },

    triggerCommandReaction(commodoreId, kind, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      const actor = key ? actors.get(key) : undefined;
      if (!actor) return false;
      return startCommandReaction(actor, kind);
    },

    setActorPinned(actorKey, pinned, connectionId) {
      const key = resolveActorKey(actorKey, connectionId);
      const actor = key ? actors.get(key) : undefined;
      if (!actor || actor.pinned === pinned) return null;
      actor.pinned = pinned;
      if (pinned && !actor.dragging) {
        if (suppressAdmiralMotion(actor)) settleAdmiral(actor);
        endPairInteraction(actor, false);
        if (actor.moving && !actor.snapGliding && !actor.stepAsideActive) {
          actor.moving = false;
          actor.sprinting = false;
          actor.moveSpeed = 0;
          actor.targetX = actor.x;
          actor.targetY = actor.y;
          actor.targetYaw = 0;
          actor.settleTimer = Math.max(actor.settleTimer, settleDur);
        }
        actor.hoverResumeTimerSec = 0;
        syncLift(actor);
        syncPresentation(actor);
      } else if (!pinned) {
        actor.restTimerSec = Math.min(actor.restTimerSec, sampleRestDelayMs() / 1000);
      }
      const normalized = toNormalizedRatio(actor.x, actor.y);
      savedPositions.set(actor.actorKey, {
        xRatio: normalized.xRatio,
        yRatio: normalized.yRatio,
        snappedEdge: actor.snappedEdge,
        ...(pinned ? { pinned: true } : {}),
      });
      return {
        commodoreId: actor.spec.commodoreId,
        connectionId: actor.spec.connectionId,
        xRatio: normalized.xRatio,
        yRatio: normalized.yRatio,
        snappedEdge: actor.snappedEdge,
        pinned,
      };
    },

    setPointerPosition(pointer) {
      trackedPointer = pointer && Number.isFinite(pointer.x) && Number.isFinite(pointer.y) ? pointer : null;
    },

    startRoamCycle() {
      if (actors.size === 0) return false;
      if (behaviorPreferences.motionMode === "still" || behaviorPreferences.roamRange === "pinned") {
        return false;
      }
      const plannedTargets: { readonly x: number; readonly y: number }[] = [];
      for (const actor of actors.values()) {
        if (actor.actorKey === selectedActorKey || actor.dragging || actor.pinned || actor.hoverFrozen) {
          plannedTargets.push({ x: actor.x, y: actor.y });
        }
      }

      let startedAny = false;
      for (const key of actorOrder) {
        const actor = actors.get(key);
        if (!actor) continue;
        if (actor.actorKey === selectedActorKey || actor.dragging || actor.pinned || actor.hoverFrozen) continue;

        const target = pickRoamWaypoint(actor, plannedTargets);
        plannedTargets.push(target);
        if (startActorMove(actor, target)) {
          actor.lastAutonomousCategory = "move";
          actor.restTimerSec = sampleRestDelayMs() / 1000;
          startedAny = true;
        }
      }
      return startedAny;
    },

    startAutonomousCycle() {
      if (actors.size === 0) return false;
      const plannedTargets: Array<{ readonly x: number; readonly y: number }> = [];
      for (const actor of actors.values()) {
        if (
          actor.actorKey === selectedActorKey
          || actor.dragging
          || actor.pinned
          || actor.hoverFrozen
          || actor.spec.needsAttention
        ) {
          plannedTargets.push({ x: actor.x, y: actor.y });
        }
      }

      const eligibleKeys = actorOrder.filter((key) => {
        const actor = actors.get(key);
        if (!actor || actor.actorKey === selectedActorKey || actor.dragging || actor.hoverFrozen || suppressAdmiralMotion(actor)) return false;
        if (behaviorPreferences.motionMode === "still") {
          return actor.spec.needsAttention;
        }
        return true;
      });
      if (eligibleKeys.length === 0) return false;
      const maxPerCycle = behaviorPreferences.motionMode === "lively"
        ? Math.min(4, eligibleKeys.length)
        : (eligibleKeys.length >= 4 ? 2 : eligibleKeys.length);
      const batchKeys: string[] = [];
      for (let i = 0; i < maxPerCycle; i += 1) {
        batchKeys.push(eligibleKeys[(autonomousCursor + i) % eligibleKeys.length]!);
      }
      autonomousCursor = (autonomousCursor + maxPerCycle) % eligibleKeys.length;

      let startedAny = false;
      for (const key of batchKeys) {
        const actor = actors.get(key);
        if (!actor) continue;

        // 잠깐 비키기 직후에는 일정 주기 동안 제자리에 머물러 사용자 작업을 방해하지 않는다.
        if (actor.stepAsideSkips > 0) {
          actor.stepAsideSkips -= 1;
          plannedTargets.push({ x: actor.x, y: actor.y });
          continue;
        }

        if (startAutonomousBeat(actor, plannedTargets)) startedAny = true;
      }
      return startedAny;
    },

    triggerActorBehavior(commodoreId, action, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      const actor = key ? actors.get(key) : undefined;
      if (!actor || actor.dragging || suppressAdmiralMotion(actor)) return false;
      if (action === "walk" || action === "sprint") {
        const planned = collectPlannedTargets(actor.actorKey);
        const target = pickRoamWaypoint(actor, planned);
        const started = startActorMove(actor, target, { sprint: action === "sprint" });
        if (started) actor.lastAutonomousCategory = "move";
        return started;
      }
      if (action === "look-around") {
        actor.lastAutonomousCategory = "look";
        return startActorLookAround(actor);
      }
      const matched = actorLeisurePreset(action, actor.spec.actorKind === "admiral");
      if (!matched) return false;
      actor.lastAutonomousCategory = "emote";
      return startActorEmote(actor, action, matched.durationSec, matched.hopBoost, false);
    },

    pauseActorForPointer(commodoreId, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      const actor = key ? actors.get(key) : undefined;
      if (!actor || actor.dragging) return false;
      if (!actor.moving && actor.lookAroundTimer <= 0) return false;
      actor.moving = false;
      actor.sprinting = false;
      actor.snapGliding = false;
      actor.stepAsideActive = false;
      actor.moveSpeed = 0;
      actor.targetX = actor.x;
      actor.targetY = actor.y;
      actor.targetYaw = 0;
      actor.lookAroundTimer = 0;
      actor.lookAroundDuration = 0;
      syncLift(actor);
      syncPresentation(actor);
      return true;
    },

    beginDrag(commodoreId, x, y, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      const actor = key ? actors.get(key) : undefined;
      if (!actor) return false;
      if (draggingActorKey !== null && draggingActorKey !== actor.actorKey) {
        const prev = actors.get(draggingActorKey);
        if (prev) {
          prev.dragging = false;
          syncLift(prev);
          syncPresentation(prev);
        }
      }
      draggingActorKey = actor.actorKey;
      endPairInteraction(actor, false);
      actor.dragging = true;
      actor.moving = false;
      actor.sprinting = false;
      actor.snapGliding = false;
      actor.stepAsideActive = false;
      actor.hoverFrozen = false;
      actor.hoverResumeTimerSec = 0;
      actor.stepAsideSkips = 0;
      actor.snappedEdge = null;
      actor.moveSpeed = 0;
      actor.lookAroundTimer = 0;
      actor.lookAroundDuration = 0;
      actor.workRhythmTimerSec = 0;
      actor.attentionPulseActive = false;
      actor.commandReactionKind = null;
      actor.commandReactionTimerSec = 0;
      actor.calmEmoteActive = false;
      actor.reactionTimers = createActorReactionTimers();
      actor.hopBoost = 0;
      actor.settleTimer = 0;

      const nextX = clamp(Number.isFinite(x) ? x : actor.x, bounds.minX, bounds.maxX);
      const nextY = clamp(Number.isFinite(y) ? y : actor.y, bounds.minY, bounds.maxY);
      actor.x = nextX;
      actor.y = nextY;
      actor.targetX = nextX;
      actor.targetY = nextY;
      actor.targetYaw = 0;
      updateHitBox(actor);
      syncLift(actor);
      syncPresentation(actor);
      return true;
    },

    updateDrag(commodoreId, x, y, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      if (!key || draggingActorKey !== key) return false;
      const actor = actors.get(key);
      if (!actor || !actor.dragging) return false;
      const nextX = clamp(Number.isFinite(x) ? x : actor.x, bounds.minX, bounds.maxX);
      const nextY = clamp(Number.isFinite(y) ? y : actor.y, bounds.minY, bounds.maxY);
      const dx = nextX - actor.x;
      const dy = nextY - actor.y;
      if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) return false;
      actor.x = nextX;
      actor.y = nextY;
      actor.targetX = nextX;
      actor.targetY = nextY;
      actor.yaw = clamp(dx * 0.035, -0.55, 0.55);
      actor.targetYaw = 0;
      updateHitBox(actor);
      syncLift(actor);
      syncPresentation(actor);
      return true;
    },

    endDrag(commodoreId, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      if (!key || draggingActorKey !== key) return null;
      const actor = actors.get(key);
      draggingActorKey = null;
      if (!actor) return null;

      actor.dragging = false;
      actor.targetYaw = 0;

      const snap = resolveEdgeSnapTarget(actor);
      if (snap) {
        actor.snappedEdge = snap.edge;
        const dist = Math.hypot(snap.x - actor.x, snap.y - actor.y);
        if (dist > ARRIVAL_EPSILON_PX) {
          startActorMove(actor, { x: snap.x, y: snap.y }, { snapGlide: true });
        } else {
          actor.x = snap.x;
          actor.y = snap.y;
          actor.targetX = snap.x;
          actor.targetY = snap.y;
          actor.phaseSec = 0;
          actor.hopBoost = Math.max(actor.hopBoost, 0.35);
          actor.settleTimer = Math.max(actor.settleTimer, settleDur);
          updateHitBox(actor);
          syncLift(actor);
          syncPresentation(actor);
        }
        const normalized = toNormalizedRatio(actor.targetX, actor.targetY);
        savedPositions.set(actor.actorKey, {
          xRatio: normalized.xRatio,
          yRatio: normalized.yRatio,
          snappedEdge: actor.snappedEdge,
          ...(actor.pinned ? { pinned: true } : {}),
        });
        return {
          actorKey: actor.actorKey,
          commodoreId: actor.spec.commodoreId,
          connectionId: actor.spec.connectionId,
          x: actor.targetX,
          y: actor.targetY,
          xRatio: normalized.xRatio,
          yRatio: normalized.yRatio,
          snappedEdge: actor.snappedEdge,
          ...(actor.pinned ? { pinned: true } : {}),
        };
      }

      actor.snappedEdge = null;
      actor.targetX = actor.x;
      actor.targetY = actor.y;
      actor.phaseSec = 0;
      actor.hopBoost = Math.max(actor.hopBoost, 0.25);
      actor.settleTimer = Math.max(actor.settleTimer, settleDur);
      updateHitBox(actor);
      syncLift(actor);
      syncPresentation(actor);
      const normalized = toNormalizedRatio(actor.x, actor.y);
      savedPositions.set(actor.actorKey, {
        xRatio: normalized.xRatio,
        yRatio: normalized.yRatio,
        snappedEdge: null,
        ...(actor.pinned ? { pinned: true } : {}),
      });
      return {
        actorKey: actor.actorKey,
        commodoreId: actor.spec.commodoreId,
        connectionId: actor.spec.connectionId,
        x: actor.x,
        y: actor.y,
        xRatio: normalized.xRatio,
        yRatio: normalized.yRatio,
        snappedEdge: null,
        ...(actor.pinned ? { pinned: true } : {}),
      };
    },

    cancelDrag() {
      if (draggingActorKey === null) return false;
      return this.endDrag(draggingActorKey) !== null;
    },

    stepAside(commodoreId, avoidX, avoidY, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      const actor = key ? actors.get(key) : undefined;
      if (!actor || actor.dragging) return false;
      const target = resolveStepAsideTarget(actor, avoidX, avoidY);
      actor.snappedEdge = target.edge;
      actor.stepAsideSkips = 2;
      actor.phaseSec = 0;
      actor.hopBoost = Math.max(actor.hopBoost, 0.65);
      if (!startActorMove(actor, { x: target.x, y: target.y }, { sprint: true, stepAside: true })) {
        actor.settleTimer = Math.max(actor.settleTimer, settleDur);
        syncLift(actor);
        syncPresentation(actor);
      }
      return true;
    },

    gatherToEdge() {
      const list = actorOrder
        .map((key) => actors.get(key))
        .filter((a): a is InternalActorState => a !== undefined && !a.dragging);
      if (list.length === 0) return false;

      const spanX = Math.max(1, bounds.maxX - bounds.minX);
      const spanY = Math.max(1, bounds.maxY - bounds.minY);
      const minSep = Math.max(bounds.actorSizePx * 1.45, bounds.hitRadiusPx * 2.1);
      const maxBottom = Math.max(1, Math.floor(spanX / minSep));
      const bottomCount = Math.min(list.length, maxBottom);
      const overflow = Math.max(0, list.length - bottomCount);
      const rightCount = Math.ceil(overflow / 2);
      const leftCount = Math.max(0, overflow - rightCount);

      let changed = false;
      for (let i = 0; i < list.length; i += 1) {
        const actor = list[i]!;
        let edge: CompanionSnapEdge;
        let tx: number;
        let ty: number;
        if (i < bottomCount) {
          edge = "bottom";
          const frac = (i + 0.5) / Math.max(1, bottomCount);
          tx = clamp(bounds.minX + frac * spanX, bounds.minX, bounds.maxX);
          ty = bounds.maxY;
        } else if (i < bottomCount + rightCount) {
          edge = "right";
          const local = i - bottomCount;
          const frac = (local + 0.5) / Math.max(1, rightCount);
          tx = bounds.maxX;
          ty = clamp(bounds.minY + (0.12 + frac * 0.72) * spanY, bounds.minY, bounds.maxY);
        } else {
          edge = "left";
          const local = i - bottomCount - rightCount;
          const frac = (local + 0.5) / Math.max(1, leftCount);
          tx = bounds.minX;
          ty = clamp(bounds.minY + (0.12 + frac * 0.72) * spanY, bounds.minY, bounds.maxY);
        }
        // P3: 가장자리로 모으기는 영구 1D snappedEdge 고착을 남기지 않고 도착 후 2D 산책으로 자연 복귀한다.
        actor.snappedEdge = null;
        actor.stepAsideSkips = 2;
        if (startActorMove(actor, { x: tx, y: ty }, { snapGlide: true })) {
          changed = true;
        } else if (Math.abs(actor.x - tx) > 0.5 || Math.abs(actor.y - ty) > 0.5) {
          actor.x = tx;
          actor.y = ty;
          actor.targetX = tx;
          actor.targetY = ty;
          updateHitBox(actor);
          changed = true;
        }
      }
      return changed;
    },

    resetPositions() {
      savedPositions.clear();
      const list = actorOrder
        .map((key) => actors.get(key))
        .filter((a): a is InternalActorState => a !== undefined && !a.dragging);
      if (list.length === 0) return false;

      // 기존 위치에 영향을 받지 않도록 스냅을 해제하고 균등 재배치 후 비겹침 분리한다.
      const savedMapSnapshot = new Map(actors);
      actors.clear();
      const targets = new Map<string, { readonly x: number; readonly y: number }>();
      for (let i = 0; i < list.length; i += 1) {
        const actor = list[i]!;
        const pos = computeSpawnPosition(actor.actorKey, i, list.length);
        targets.set(actor.actorKey, pos);
        actors.set(actor.actorKey, { ...actor, x: pos.x, y: pos.y });
      }
      actors.clear();
      for (const [key, actor] of savedMapSnapshot.entries()) {
        actors.set(key, actor);
      }

      const tempStates: InternalActorState[] = [];
      for (const actor of list) {
        const target = targets.get(actor.actorKey)!;
        endPairInteraction(actor, false);
        actor.snappedEdge = null;
        actor.pinned = false;
        actor.hoverFrozen = false;
        actor.hoverResumeTimerSec = 0;
        actor.stepAsideSkips = 0;
        actor.x = target.x;
        actor.y = target.y;
        actor.targetX = target.x;
        actor.targetY = target.y;
        actor.moving = false;
        actor.sprinting = false;
        actor.snapGliding = false;
        actor.stepAsideActive = false;
        actor.moveSpeed = 0;
        actor.yaw = 0;
        actor.targetYaw = 0;
        actor.settleTimer = settleDur;
        actor.restTimerSec = sampleRestDelayMs() / 1000;
        actor.idleSinceLastMoveSec = 0;
        actor.moveCount = 0;
        tempStates.push(actor);
      }
      resolveActorOverlaps(tempStates, new Set());
      for (const actor of tempStates) {
        actor.targetX = actor.x;
        actor.targetY = actor.y;
        updateHitBox(actor);
        syncLift(actor);
        syncPresentation(actor);
      }
      return true;
    },

    stopAllMovement() {
      let changed = false;
      draggingActorKey = null;
      for (const actor of actors.values()) {
        if (
          actor.moving
          || actor.dragging
          || actor.hoverFrozen
          || actor.hoverResumeTimerSec > 0
          || actor.interactingWithActorKey !== null
          || actor.interactTimerSec > 0
          || actor.workRhythmTimerSec > 0
          || actor.commandReactionTimerSec > 0
          || actor.settleTimer > 0
          || actor.lookAroundTimer > 0
          || actor.hopBoost > 0
          || hasActiveActorReactionTimers(actor.reactionTimers)
          || actor.liftY !== 0
          || actor.jumpVel !== 0
          || Math.abs(normalizeAngle(actor.yaw)) > YAW_EPSILON_RAD
        ) {
          actor.moving = false;
          actor.sprinting = false;
          actor.snapGliding = false;
          actor.stepAsideActive = false;
          actor.hoverFrozen = false;
          actor.hoverResumeTimerSec = 0;
          actor.interactingWithActorKey = null;
          actor.interactTimerSec = 0;
          actor.workRhythmTimerSec = 0;
          actor.dragging = false;
          actor.moveSpeed = 0;
          actor.targetX = actor.x;
          actor.targetY = actor.y;
          actor.targetYaw = 0;
          actor.yaw = 0;
          actor.hopBoost = 0;
          actor.liftY = 0;
          actor.jumpVel = 0;
          actor.settleTimer = 0;
          actor.lookAroundTimer = 0;
          actor.lookAroundDuration = 0;
          actor.attentionPulseActive = false;
          actor.commandReactionKind = null;
          actor.commandReactionTimerSec = 0;
          actor.calmEmoteActive = false;
          actor.reactionTimers = createActorReactionTimers();
          syncPresentation(actor);
          changed = true;
        }
      }
      return changed;
    },

    step(rawDtSec) {
      const dt = clamp(Number.isFinite(rawDtSec) ? rawDtSec : 0, 0, 0.1);
      if (dt <= 0 || actors.size === 0) return false;

      timeSinceLastPairInteractionSec += dt;
      let anyChanged = false;
      const list = actorOrder
        .map((id) => actors.get(id))
        .filter((a): a is InternalActorState => a !== undefined);

      // 1. 이동·두리번거림·2인 무음 교류·작업 포즈 리듬·공용 연출 타이머·리프트 곡선 갱신
      for (let i = 0; i < list.length; i += 1) {
        const actor = list[i]!;
        if (actor.dragging) continue;

        if (actor.interactCooldownSec > 0) {
          actor.interactCooldownSec = Math.max(0, actor.interactCooldownSec - dt);
        }
        if (actor.workRhythmTimerSec <= 0 && actor.workRhythmCooldownSec > 0) {
          actor.workRhythmCooldownSec = Math.max(0, actor.workRhythmCooldownSec - dt);
        }

        let actorChanged = false;
        const hadMotionOrHop = actor.moving || actor.hopBoost > 0;

        if (actor.hoverResumeTimerSec > 0) {
          actor.hoverResumeTimerSec = Math.max(0, actor.hoverResumeTimerSec - dt);
          if (
            actor.hoverResumeTimerSec === 0
            && !actor.moving
            && !actor.pinned
            && actor.actorKey !== hoveredActorKey
            && actor.actorKey !== selectedActorKey
            && !actor.spec.needsAttention
            && !isActorWorkingSpec(actor.spec)
            && behaviorPreferences.motionMode !== "still"
            && behaviorPreferences.roamRange !== "pinned"
          ) {
            const planned = collectPlannedTargets(actor.actorKey);
            const target = pickRoamWaypoint(actor, planned);
            if (startActorMove(actor, target)) {
              actor.lastAutonomousCategory = "move";
              actorChanged = true;
            }
          }
        }

        if (actor.interactingWithActorKey !== null && actor.interactTimerSec > 0) {
          actor.interactTimerSec = Math.max(0, actor.interactTimerSec - dt);
          actor.yaw = stepAngle(actor.yaw, actor.targetYaw, dt * 6.0);
          if (actor.interactTimerSec === 0) {
            endPairInteraction(actor, true);
          }
          actorChanged = true;
        }

        if (actor.workRhythmTimerSec > 0) {
          if (!isActorWorkingSpec(actor.spec) || actor.moving || behaviorPreferences.motionMode === "still") {
            actor.workRhythmTimerSec = 0;
            actor.targetYaw = 0;
          } else {
            actor.workRhythmTimerSec = Math.max(0, actor.workRhythmTimerSec - dt);
            actor.yaw = stepAngle(actor.yaw, actor.targetYaw, dt * 2.2);
            if (actor.workRhythmTimerSec === 0) {
              actor.targetYaw = 0;
            }
          }
          actorChanged = true;
        } else if (
          behaviorPreferences.motionMode !== "still"
          && !actor.moving
          && !actor.spec.needsAttention
          && actor.spec.actorKind !== "admiral"
          && isActorWorkingSpec(actor.spec)
          && actor.workRhythmCooldownSec <= 0
        ) {
          // V2 안 A: calm-motion 산책 중에도 running 액터가 6~11초 호흡으로 저부하 포즈 리듬을 순환한다.
          if (startActorWorkRhythm(actor)) {
            actorChanged = true;
          }
        }

        if (actor.moving) {
          const dx = actor.targetX - actor.x;
          const dy = actor.targetY - actor.y;
          const dist = Math.hypot(dx, dy);

          if (dist <= ARRIVAL_EPSILON_PX) {
            actor.x = clamp(actor.targetX, bounds.minX, bounds.maxX);
            actor.y = clamp(actor.targetY, bounds.minY, bounds.maxY);
            const wasSnapGlide = actor.snapGliding;
            const wasStepAside = actor.stepAsideActive;
            const wasSprint = actor.sprinting;
            actor.moving = false;
            actor.sprinting = false;
            actor.snapGliding = false;
            actor.stepAsideActive = false;
            actor.moveSpeed = 0;
            actor.targetYaw = 0;
            actor.settleTimer = settleDur;
            actor.restTimerSec = sampleRestDelayMs() / 1000;
            if (wasSnapGlide || wasStepAside) {
              actor.phaseSec = 0;
              actor.hopBoost = Math.max(actor.hopBoost, 0.35);
            } else if (wasSprint) {
              actor.phaseSec = 0;
              actor.hopBoost = Math.max(actor.hopBoost, 0.48);
            }
            updateHitBox(actor);
            actorChanged = true;
          } else {
            const baseSpeed = actor.snapGliding
              ? Math.max(actor.currentWalkSpeed * 3.2, 260)
              : actor.sprinting
                ? Math.max(actor.currentWalkSpeed * 2.15, 170)
                : actor.currentWalkSpeed;
            const easeSpeed = dist < 44 && !actor.snapGliding
              ? baseSpeed * (0.38 + 0.62 * (dist / 44))
              : baseSpeed;
            const stepDist = Math.min(dist, easeSpeed * dt);
            let dirX = dx / dist;
            let dirY = dy / dist;

            // V1/P3: 산책 중 전방 장애물(타 사령관)을 만나면 측면(접선) 회피 벡터를 가산해 정면 교착·겹침을 방지한다(+2px 안전 여유).
            if (!actor.snapGliding && !actor.stepAsideActive) {
              const avoidRadius = Math.max(bounds.actorSizePx * 1.48, bounds.hitRadiusPx * 2.25) + STROLL_SEPARATION_EXTRA_PX;
              let steerX = 0;
              let steerY = 0;
              for (let j = 0; j < list.length; j += 1) {
                const other = list[j]!;
                if (other.actorKey === actor.actorKey) continue;
                const ox = actor.x - other.x;
                const oy = actor.y - other.y;
                const odist = Math.hypot(ox, oy);
                if (odist <= 0.01 || odist >= avoidRadius) continue;
                const nx = ox / odist;
                const ny = oy / odist;
                const approaching = -(dirX * nx + dirY * ny);
                const proximity = (avoidRadius - odist) / avoidRadius;
                if (approaching > -0.15) {
                  // 목표 방향과 정렬되는 접선 쪽을 우선 선택하되, 정면 충돌이면 actor.avoidSide로 우회한다.
                  const tx1 = -ny;
                  const ty1 = nx;
                  const dot1 = tx1 * dirX + ty1 * dirY;
                  const side = Math.abs(dot1) > 0.12 ? (dot1 >= 0 ? 1 : -1) : actor.avoidSide;
                  const weight = proximity * (1.2 + Math.max(0, approaching));
                  steerX += tx1 * side * weight * 1.35 + nx * proximity * 0.9;
                  steerY += ty1 * side * weight * 1.35 + ny * proximity * 0.9;
                }
              }
              if (steerX !== 0 || steerY !== 0) {
                const combinedX = dirX + steerX;
                const combinedY = dirY + steerY;
                const len = Math.hypot(combinedX, combinedY);
                if (len > 0.01) {
                  dirX = combinedX / len;
                  dirY = combinedY / len;
                }
              }
            }

            const vx = dirX * stepDist;
            const vy = dirY * stepDist;
            actor.x = clamp(actor.x + vx, bounds.minX, bounds.maxX);
            actor.y = clamp(actor.y + vy, bounds.minY, bounds.maxY);
            const rawSpeed = (stepDist / Math.max(dt, 0.001)) / 36;
            actor.moveSpeed = actor.sprinting
              ? Math.max(WORLD_ACTOR_SPRINT_SPEED + 0.65, rawSpeed)
              : Math.min(WORLD_ACTOR_SPRINT_SPEED - 0.5, rawSpeed);
            // 수평 이동 방향에 따라 자연스럽게 고개를 돌린다(정면 기준 ±52° 범위 유지해 얼굴 표정이 늘 잘 보임)
            actor.targetYaw = clamp(dirX * 0.92, -0.95, 0.95);
            actor.yaw = stepAngle(actor.yaw, actor.targetYaw, dt * (actor.sprinting ? 9.0 : 5.5));
            updateHitBox(actor);
            actorChanged = true;
          }
        }

        if (hadMotionOrHop) {
          actor.phaseSec += dt;
        }

        if (actor.hopBoost > 0) {
          actor.hopBoost = advanceActorHopBoost(actor.hopBoost, dt);
          actorChanged = true;
        }

        if (actor.commandReactionTimerSec > 0) {
          actor.commandReactionTimerSec = Math.max(0, actor.commandReactionTimerSec - dt);
          if (actor.commandReactionTimerSec === 0) {
            actor.commandReactionKind = null;
            actor.calmEmoteActive = false;
          }
          actorChanged = true;
        }

        const hadReactionBefore = hasActiveActorReactionTimers(actor.reactionTimers);
        const reactionTicked = advanceActorReactionTimers(actor.reactionTimers, dt);
        if (reactionTicked) {
          if (hadReactionBefore && !hasActiveActorReactionTimers(actor.reactionTimers)) {
            actor.attentionPulseActive = false;
            actor.commandReactionKind = null;
            actor.commandReactionTimerSec = 0;
            actor.calmEmoteActive = false;
            if (actor.interactingWithActorKey === null) {
              // 이모트 종료 직후 3D 리그 블렌드(0.34s)가 정착할 시간을 두고 다음 행동을 시작한다.
              actor.settleTimer = Math.max(actor.settleTimer, settleDur);
            }
          }
          actorChanged = true;
        }

        if (actor.lookAroundTimer > 0) {
          actor.lookAroundTimer = Math.max(0, actor.lookAroundTimer - dt);
          const progress = 1 - actor.lookAroundTimer / Math.max(0.1, actor.lookAroundDuration);
          if (progress < 0.38) {
            actor.targetYaw = -0.68;
          } else if (progress < 0.78) {
            actor.targetYaw = 0.68;
          } else {
            actor.targetYaw = 0;
          }
          actor.yaw = stepAngle(actor.yaw, actor.targetYaw, dt * 4.8);
          if (actor.lookAroundTimer === 0) {
            actor.targetYaw = 0;
            actor.settleTimer = Math.max(actor.settleTimer, settleDur);
          }
          actorChanged = true;
        }

        if (
          !actor.moving
          && actor.lookAroundTimer <= 0
          && actor.interactingWithActorKey === null
          && actor.workRhythmTimerSec <= 0
          && (actor.settleTimer > 0 || Math.abs(normalizeAngle(actor.targetYaw - actor.yaw)) > YAW_EPSILON_RAD)
        ) {
          actor.settleTimer = Math.max(0, actor.settleTimer - dt);
          actor.yaw = stepAngle(actor.yaw, actor.targetYaw, dt * 7.5);
          if (actor.settleTimer <= 0 && Math.abs(normalizeAngle(actor.targetYaw - actor.yaw)) <= YAW_EPSILON_RAD) {
            actor.yaw = actor.targetYaw;
          }
          actorChanged = true;
        }

        if (actorChanged) {
          syncLift(actor);
          syncPresentation(actor);
          anyChanged = true;
        }
      }

      // 2. 액터별 독립 휴식 타이머 차감 및 저속 교대 산책 시작 (다른 액터가 산책 중이어도 직렬 침묵 없이 자연스럽게 교대)
      if (behaviorPreferences.motionMode !== "still" && behaviorPreferences.roamRange !== "pinned") {
        let currentStrollers = 0;
        let eligibleIdleCount = 0;
        for (let i = 0; i < list.length; i += 1) {
          const a = list[i]!;
          if (a.moving && !a.snapGliding && !a.stepAsideActive) currentStrollers += 1;
          if (!a.dragging && !a.pinned && a.actorKey !== selectedActorKey && !a.spec.needsAttention && !isActorWorkingSpec(a.spec)) {
            eligibleIdleCount += 1;
          }
        }
        const maxStrollers = maxConcurrentStrollers(eligibleIdleCount);
        const readyCandidates: InternalActorState[] = [];
        for (let i = 0; i < list.length; i += 1) {
          const a = list[i]!;
          if (
            a.dragging
            || suppressAdmiralMotion(a)
            || a.pinned
            || a.hoverFrozen
            || a.hoverResumeTimerSec > 0
            || a.moving
            || a.interactingWithActorKey !== null
            || a.lookAroundTimer > 0
            || a.settleTimer > 0
            || a.actorKey === selectedActorKey
            || a.actorKey === hoveredActorKey
            || a.spec.needsAttention
            || isActorWorkingSpec(a.spec)
            || hasActiveActorReactionTimers(a.reactionTimers)
          ) {
            continue;
          }
          a.restTimerSec = Math.max(0, a.restTimerSec - dt);
          a.idleSinceLastMoveSec += dt;
          if (a.restTimerSec <= 0) {
            readyCandidates.push(a);
          }
        }
        if (readyCandidates.length > 0 && currentStrollers < maxStrollers) {
          // V2: 동시 산책 상한을 지키면서 미이동·장기 대기 사령관에게 우선 가중치를 부여해 18명 전원 고르게 순환한다.
          readyCandidates.sort(
            (lhs, rhs) => (lhs.moveCount - rhs.moveCount) || (rhs.idleSinceLastMoveSec - lhs.idleSinceLastMoveSec),
          );
          for (let i = 0; i < readyCandidates.length && currentStrollers < maxStrollers; i += 1) {
            const a = readyCandidates[i]!;
            if (a.stepAsideSkips > 0) {
              a.stepAsideSkips -= 1;
              a.restTimerSec = sampleRestDelayMs() / 1000;
              continue;
            }
            const planned = collectPlannedTargets(a.actorKey);
            if (a.spec.actorKind === "admiral") {
              if (startAutonomousBeat(a, planned)) {
                if (a.moving) currentStrollers += 1;
                anyChanged = true;
              } else {
                a.restTimerSec = sampleRestDelayMs() / 1000;
              }
              continue;
            }
            const target = pickRoamWaypoint(a, planned);
            if (startActorMove(a, target)) {
              a.lastAutonomousCategory = "move";
              a.restTimerSec = sampleRestDelayMs() / 1000;
              currentStrollers += 1;
              anyChanged = true;
            } else {
              a.restTimerSec = sampleRestDelayMs() / 1000;
            }
          }
        }
      }

      // 3. 사령관 간 2인 무음 상호작용 판정 (만남 반경 내 2인 대면·공유 리그 모션 교환)
      if (tryStartPairInteractions(list)) {
        anyChanged = true;
      }

      // 4. 이동 중인 사령관끼리 겹치지 않도록 소프트 분리 + 경질 비겹침 보정(+2px 안전 여유) + 교착 감지 경유지 재선정
      const minSep = Math.max(bounds.actorSizePx * 1.18, bounds.hitRadiusPx * 1.95) + STROLL_SEPARATION_EXTRA_PX;
      const hardMinDist = Math.max(bounds.actorSizePx * 1.04, bounds.hitRadiusPx * 1.72) + STROLL_SEPARATION_EXTRA_PX;
      const strictNonOverlapDist = bounds.actorSizePx + STROLL_SEPARATION_EXTRA_PX;
      const pushStrength = list.length > LARGE_ROSTER_THRESHOLD ? 96 : 64;
      for (let i = 0; i < list.length; i += 1) {
        const a = list[i]!;
        if (!a.moving || a.snapGliding || a.dragging) continue;
        for (let pass = 0; pass < 2; pass += 1) {
          for (let j = 0; j < list.length; j += 1) {
            if (i === j) continue;
            const b = list[j]!;
            const dx = a.x - b.x;
            const dy = a.y - b.y;
            const dist = Math.hypot(dx, dy);
            if (dist < minSep) {
              const nx = dist > 0.01 ? dx / dist : a.avoidSide;
              const ny = dist > 0.01 ? dy / dist : 0;
              const softPush = pass === 0 ? ((minSep - dist) / minSep) * pushStrength * dt : 0;
              const hardPush = dist < strictNonOverlapDist
                ? (strictNonOverlapDist - dist) + 0.5
                : dist < hardMinDist
                  ? (hardMinDist - dist) * 0.9
                  : 0;
              const totalPush = Math.max(softPush, hardPush);
              if (totalPush > 0) {
                a.x = clamp(a.x + nx * totalPush, bounds.minX, bounds.maxX);
                a.y = clamp(a.y + ny * totalPush, bounds.minY, bounds.maxY);
                if (a.snappedEdge !== null && !a.stepAsideActive) {
                  applySnappedEdgeCoordinate(a);
                }
                updateHitBox(a);
                anyChanged = true;
              }
            }
          }
        }

        // 교착 감지: 일반 산책 중 일정 시간 진전이 없으면 우회 방향을 반전하고 경유지를 재선정한다.
        if (!a.stepAsideActive) {
          if (Math.hypot(a.x - a.stallRefX, a.y - a.stallRefY) >= WALK_STALL_MIN_PROGRESS_PX) {
            a.stallRefX = a.x;
            a.stallRefY = a.y;
            a.stallTimerSec = 0;
          } else {
            a.stallTimerSec += dt;
            if (a.stallTimerSec >= WALK_STALL_THRESHOLD_SEC) {
              a.avoidSide = a.avoidSide === 1 ? -1 : 1;
              a.stallTimerSec = 0;
              a.stallRefX = a.x;
              a.stallRefY = a.y;
              const planned = collectPlannedTargets(a.actorKey);
              const nextTarget = pickRoamWaypoint(a, planned);
              if (Math.hypot(nextTarget.x - a.x, nextTarget.y - a.y) > ARRIVAL_EPSILON_PX * 2) {
                a.targetX = nextTarget.x;
                a.targetY = nextTarget.y;
              } else {
                a.moving = false;
                a.moveSpeed = 0;
                a.targetX = a.x;
                a.targetY = a.y;
                a.targetYaw = 0;
                a.settleTimer = settleDur;
                a.restTimerSec = sampleRestDelayMs() / 1000;
                syncLift(a);
                syncPresentation(a);
              }
              anyChanged = true;
            }
          }
        }
      }

      return anyChanged;
    },

    hasActiveMotion() {
      for (const actor of actors.values()) {
        if (actor.dragging) continue;
        if (actor.moving) return true;
        if (actor.interactingWithActorKey !== null && actor.interactTimerSec > 0) return true;
        // 혼자 작업 중이어도 유휴 프레임에서 다음 리듬까지 남은 시간을 차감한다.
        if (behaviorPreferences.motionMode !== "still" && !actor.spec.needsAttention && usesWorkRhythm(actor.spec)) return true;
        if (actor.workRhythmTimerSec > 0) return true;
        if (actor.commandReactionTimerSec > 0) return true;
        if (actor.hoverResumeTimerSec > 0) return true;
        if (hasActiveActorReactionTimers(actor.reactionTimers)) return true;
        if (actor.hopBoost > 0) return true;
        if (actor.lookAroundTimer > 0) return true;
        if (actor.settleTimer > 0) return true;
        if (Math.abs(normalizeAngle(actor.targetYaw - actor.yaw)) > YAW_EPSILON_RAD) return true;
      }
      return false;
    },

    hasCalmMotion() {
      for (const actor of actors.values()) {
        if (actor.dragging) continue;
        if (isActorCalmMoving(actor)) return true;
        if (actor.interactingWithActorKey !== null && actor.interactTimerSec > 0) return true;
        if (actor.workRhythmTimerSec > 0) return true;
        if (actor.commandReactionTimerSec > 0) return true;
        if (actor.calmEmoteActive && (actor.reactionTimers.emoteTimer > 0 || actor.hopBoost > 0)) return true;
        if (actor.lookAroundTimer > 0) return true;
        if (actor.hoverResumeTimerSec > 0) return true;
        if (actor.settleTimer > 0) return true;
        if (
          !actor.moving
          && actor.lookAroundTimer <= 0
          && Math.abs(normalizeAngle(actor.targetYaw - actor.yaw)) > YAW_EPSILON_RAD
        ) {
          return true;
        }
      }
      return false;
    },

    hasHighRateMotion() {
      for (const actor of actors.values()) {
        if (actor.dragging) continue;
        if (isActorHighRateMoving(actor)) return true;
        const isCalmReaction = actor.interactingWithActorKey !== null || actor.commandReactionTimerSec > 0 || actor.calmEmoteActive;
        if (actor.hopBoost > 0 && !isCalmReaction) return true;
        if (actor.reactionTimers.surprisedTimer > 0) return true;
        if (
          !isCalmReaction
          && actor.reactionTimers.emoteTimer > 0
          && actor.reactionTimers.emoteKind !== null
          && actor.reactionTimers.emoteKind !== "sit"
          && actor.reactionTimers.emoteKind !== "doze"
        ) {
          return true;
        }
      }
      return false;
    },

    nextRestDelayMs() {
      let minRemainingSec = Number.POSITIVE_INFINITY;
      let eligible = 0;
      for (const actor of actors.values()) {
        if (actor.actorKey === selectedActorKey || actor.dragging || actor.hoverFrozen) continue;
        if (suppressAdmiralMotion(actor)) continue;
        if (behaviorPreferences.motionMode === "still" && !actor.spec.needsAttention) continue;
        eligible += 1;
        if (actor.restTimerSec > 0 && actor.restTimerSec < minRemainingSec) {
          minRemainingSec = actor.restTimerSec;
        }
      }
      if (eligible === 0) return null;
      if (explicitRestMinMs !== null) {
        return sampleRestDelayMs();
      }
      if (Number.isFinite(minRemainingSec) && minRemainingSec > 0.2) {
        return Math.round(minRemainingSec * 1000);
      }
      return sampleRestDelayMs();
    },

    getActorMeta(actorKey) {
      const actor = actors.get(actorKey);
      if (!actor) {
        return { pinned: false, hoverFrozen: false, interactingWithActorKey: null, reactionKind: null };
      }
      return {
        pinned: actor.pinned,
        hoverFrozen: actor.hoverFrozen,
        interactingWithActorKey: actor.interactingWithActorKey,
        reactionKind: actor.commandReactionTimerSec > 0 ? actor.commandReactionKind : null,
      };
    },

    getPairInteractionCount() {
      return pairInteractionCount;
    },

    hitTest(clientX, clientY) {
      if (actors.size === 0) return null;
      const candidates: CompanionHitCandidate<InternalActorState>[] = [];
      for (const id of actorOrder) {
        const actor = actors.get(id);
        if (!actor) continue;
        candidates.push({
          item: actor,
          y: actor.y,
          hitX: actor.hitX,
          hitY: actor.hitY,
          hitRadius: actor.hitRadius,
        });
      }
      const matched = pickCompanionHitTarget(candidates, clientX, clientY);
      return matched ? toPoseState(matched) : null;
    },

    getSelectionPayload(commodoreId, connectionId) {
      const key = resolveActorKey(commodoreId, connectionId);
      const actor = key ? actors.get(key) : undefined;
      if (!actor) return null;
      const pose = toPoseState(actor);
      const nearbyAnchors: CompanionAnchorPoint[] = [];
      for (const otherKey of actorOrder) {
        if (otherKey === actor.actorKey) continue;
        const other = actors.get(otherKey);
        if (!other) continue;
        nearbyAnchors.push({
          x: clamp(Math.round(other.hitX), 0, workArea.width),
          y: clamp(Math.round(other.hitY), 0, workArea.height),
        });
        if (nearbyAnchors.length >= MAX_NEARBY_ANCHORS) break;
      }
      return {
        commodoreId: actor.spec.commodoreId,
        connectionId: actor.spec.connectionId,
        anchor: pose.anchor,
        nearbyAnchors,
        displayLabel: actor.spec.name,
        ...(actor.spec.actorKind === "admiral" ? { admiral: true } : {}),
        openAsk: actor.spec.askCount > 0,
      };
    },

    getActorPoses() {
      const out: CompanionActorPoseState[] = [];
      for (const id of actorOrder) {
        const actor = actors.get(id);
        if (actor) out.push(toPoseState(actor));
      }
      return out;
    },

    getSelectedCommodoreId() {
      return selectedActorKey ? (actors.get(selectedActorKey)?.spec.commodoreId ?? null) : null;
    },

    getSelectedConnectionId() {
      return selectedActorKey ? (actors.get(selectedActorKey)?.spec.connectionId ?? null) : null;
    },

    getSelectedActorKey() {
      return selectedActorKey;
    },

    getHoveredCommodoreId() {
      return hoveredActorKey ? (actors.get(hoveredActorKey)?.spec.commodoreId ?? null) : null;
    },

    getHoveredConnectionId() {
      return hoveredActorKey ? (actors.get(hoveredActorKey)?.spec.connectionId ?? null) : null;
    },

    getHoveredActorKey() {
      return hoveredActorKey;
    },

    getDraggingCommodoreId() {
      return draggingActorKey ? (actors.get(draggingActorKey)?.spec.commodoreId ?? null) : null;
    },

    getDraggingConnectionId() {
      return draggingActorKey ? (actors.get(draggingActorKey)?.spec.connectionId ?? null) : null;
    },

    getDraggingActorKey() {
      return draggingActorKey;
    },

    getMovingCount() {
      let count = 0;
      for (const actor of actors.values()) {
        if (actor.moving) count += 1;
      }
      return count;
    },

    getActorCount() {
      return actors.size;
    },

    getSafeBounds() {
      return bounds;
    },
  };
}
