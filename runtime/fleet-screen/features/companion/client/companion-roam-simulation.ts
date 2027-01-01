import { ADMIRAL_YAW } from "../../character/look/admiral-glsl.js";
import {
  actorLeisurePreset,
  advanceActorHopBoost,
  advanceActorReactionTimers,
  chooseActorAutonomousBeat,
  computeActorLift,
  createActorReactionTimers,
  hasActiveActorReactionTimers,
  resolveActorEmotePreset,
  resolveActorPresentation,
  triggerActorEmoteTimers,
  WORLD_ACTOR_SPRINT_SPEED,
  type ActorEmoteKind,
  type ActorPresentation,
  type ActorReactionTimers,
} from "../../character/motion/actor-presentation-policy.js";
import {
  COMPANION_MAX_ACTOR_SIZE,
  COMPANION_MIN_ACTOR_SIZE,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type CompanionActorSize,
  type CompanionActorPoseState,
  type CompanionActorSpec,
  type CompanionBehaviorKind,
  type CompanionBehaviorPreferences,
  type CompanionSavedPosition,
  type CompanionWorkArea,
} from "../shared/companion-types.js";

/**
 * 작업 영역 안에서 제독을 직접 옮기고 스스로 걷게 하는 시뮬레이터.
 *
 * - 순수 수학/상태 모듈로 WebGL·DOM 의존이 없다.
 * - 표정·동작·이모트와 다음 행동은 더 월드 공용 `actor-presentation-policy.ts`가 정한다.
 *   이 모듈은 언제, 어디로 걷는지만 정한다.
 * - 이동과 유한 동작이 끝나면 다음 행동까지 시뮬레이션만 쉰다. 보이는 리그의 시계는 렌더러가 소유한다.
 */

export type CompanionAutonomousAction = "walk" | "look-around" | ActorEmoteKind;

export interface CompanionRoamConfig {
  /** 걷는 속도(CSS px/s). */
  readonly walkSpeedPxPerSec?: number | undefined;
  /** 정지 휴식 구간 최소 시간(ms). */
  readonly restMinMs?: number | undefined;
  /** 정지 휴식 구간 최대 시간(ms). */
  readonly restMaxMs?: number | undefined;
  /** 도착·동작 종료 후 정면/포즈 정렬 전환 지속 시간(s). */
  readonly settleDurationSec?: number | undefined;
  /** 사람이 마지막으로 놓은 자리. */
  readonly initialPosition?: CompanionSavedPosition | undefined;
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  /** 지금 가리면 안 되는 자리(작업 영역 좌표). 스스로는 그 위에 서거나 지나지 않는다. 사람이 놓은 자리는 따른다. */
  readonly keepOut?: (() => readonly CompanionKeepOutRect[]) | undefined;
  /** `keepOut`은 걸어갈 곳을 고를 때만 피한다. 옆에 선 몽글이 다가왔다고 자리를 옮기지는 않는다. */
  readonly keepOutWalksOnly?: boolean | undefined;
  /** `firm` 자리를 비키고 돌아올 때 미끄러지며 옮겨 간다. 없으면 바로 옮겨 선다. */
  readonly glideFromFirm?: boolean | undefined;
  /** 끄는 동안 넘어갈 수 있는 변. 없으면 끌어도 작업 영역 안에 머문다. 놓으면 언제나 안으로 들어온다. */
  readonly openEdges?: (() => CompanionOpenEdges) | undefined;
  /** 결정론적 테스트용 난수 함수(0..1). */
  readonly random?: (() => number) | undefined;
}

export interface CompanionOpenEdges {
  readonly left: boolean;
  readonly top: boolean;
  readonly right: boolean;
  readonly bottom: boolean;
}

export interface CompanionKeepOutRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  /** 사람이 그 위에 놓았어도 바로 비켜서고, 걷히면 돌아온다. 놓은 뒤에 나타나 읽거나 눌러야 하는 말풍선과 메뉴에 쓴다. */
  readonly firm?: boolean | undefined;
  /** 빈 여백이 전혀 없을 때도 조작부부터 비운다. */
  readonly content?: boolean;
}

interface KeepOutZone extends CompanionCenterZone {
  readonly content: boolean;
  readonly firm: boolean;
}

/** 비켜서는 미끄러짐의 세기(rad/s). 밀고 나오는 패널보다 먼저 비키고, 돌아올 때는 물러나는 패널을 뒤따라 서로 겹치지 않는다. */
const SLIDE_AWAY_OMEGA = 20;
const SLIDE_BACK_OMEGA = 11;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface AdmiralState {
  spec: CompanionActorSpec;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  /** 지금 향하는 곳을 지나 마저 갈 자리들. */
  legs: Point[];
  /** 사람이 놓은 자리에 서 있다. 스스로 걸으면 거짓이 된다. */
  placedByPerson: boolean;
  /** 사람이 놓지 않았을 때 `firm` 구역을 비켜나기 전 자리. 구역이 걷히면 돌아간다. */
  firmReturn: Point | null;
  /** 비켜서거나 돌아가는 길. 임계 감쇠라 도중에 돌아서도 이어진다. */
  slide: { readonly x: number; readonly y: number; readonly speedX: number; readonly speedY: number; readonly omega: number } | null;
  yaw: number;
  targetYaw: number;
  moving: boolean;
  dragging: boolean;
  hoverFrozen: boolean;
  hoverResumeTimerSec: number;
  walkSpeed: number;
  moveSpeed: number;
  liftY: number;
  jumpVel: number;
  hopBoost: number;
  phaseSec: number;
  settleTimer: number;
  lookAroundTimer: number;
  restTimerSec: number;
  attentionPulse: boolean;
  calmEmote: boolean;
  lastEmote: ActorEmoteKind | null;
  lastBeat: "move" | "emote" | "look" | null;
  /** 채팅으로 떠나려고 선 자세로 돌아오는 중이거나 돌아왔다. */
  leave: LeaveStand | null;
  reactionTimers: ActorReactionTimers;
  presentation: ActorPresentation;
}

interface LeaveStand {
  readonly durationSec: number;
  readonly elapsedSec: number;
  readonly fromYaw: number;
  readonly toYaw: number;
  readonly fromLiftY: number;
  readonly fromJumpVel: number;
}

/** 떠나기 전에 뛰거나 돌던 몸을 세우는 시간. 채팅 창이 비행 제독을 그리는 동안 끝난다. */
const LEAVE_STAND_SEC = 0.14;
/** 채팅의 제독 아바타가 늘 바라보는 쪽. 겹쳐 서는 동안 둘의 얼굴이 어긋나지 않게 맞춘다. */
const LEAVE_YAW = -ADMIRAL_YAW;
/** 몸은 이미 서 있고 고개만 돌리거나 마우스를 올린 강조만 걷을 때. */
const LEAVE_CALM_SEC = 0.09;
/** 쉬다가 처음 그리는 장은 앞 장과 멀다. 그 한 장에 다 돌아와 툭 떨어지지 않게 한다. */
const LEAVE_MAX_STEP_SEC = 1 / 30;

/** 자동 크기는 짧은 변의 4.4%다. */
const AUTO_ACTOR_SIZE_RATIO = 0.044;
const AUTO_ACTOR_MAX_PX = 45;
/** 작은 화면을 가리지 않도록 직접 고른 크기도 짧은 변의 16%를 넘지 않는다. */
const MAX_ACTOR_SIZE_RATIO = 0.16;
/** 입력줄과 작업 표시줄을 가리지 않도록 늘 비우는 아래 여백. */
export const COMPANION_BOTTOM_SAFE_MARGIN_PX = 64;

const CALM_WALK_SPEED = [18, 28] as const;
const LIVELY_WALK_SPEED = [26, 38] as const;
const CALM_REST_MS = [2_800, 6_000] as const;
const LIVELY_REST_MS = [1_500, 3_500] as const;
const HOVER_RESUME_DELAY_SEC = 0.45;
const DEFAULT_SETTLE_DURATION_SEC = 0.36;
const LOOK_AROUND_DURATION_SEC = 1.65;
/** 스스로 걸을 때 비우는 화면 가운데(작업 영역 비율). */
const CENTER_ZONE = { left: 0.17, right: 0.83, top: 0.1, bottom: 0.7 } as const;
/** 가운데를 돌아갈 길로 늘 남겨 두는 폭. */
const MIN_LANE_PX = 10;
const DRAG_CARRY_LIFT_Y = 0.18;
const ARRIVAL_EPSILON_PX = 3.0;
const YAW_EPSILON_RAD = 0.02;

function clamp(value: number, min: number, max: number): number {
  return max < min ? min : Math.max(min, Math.min(max, value));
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

/** 이 화면에서 고를 수 있는 가장 큰 크기. */
export function resolveCompanionMaxActorSizePx(width: number, height: number): number {
  return clamp(Math.floor(Math.min(width, height) * MAX_ACTOR_SIZE_RATIO), COMPANION_MIN_ACTOR_SIZE, COMPANION_MAX_ACTOR_SIZE);
}

/** 제독의 화면 높이(CSS px). */
export function resolveCompanionActorSizePx(width: number, height: number, size: CompanionActorSize = "auto"): number {
  return size === "auto"
    ? clamp(Math.round(Math.min(width, height) * AUTO_ACTOR_SIZE_RATIO), COMPANION_MIN_ACTOR_SIZE, AUTO_ACTOR_MAX_PX)
    : clamp(size, COMPANION_MIN_ACTOR_SIZE, resolveCompanionMaxActorSizePx(width, height));
}

export interface SafeRoamBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly actorSizePx: number;
  readonly hitRadiusPx: number;
  /** 스스로 걸을 때 발이 들어가지 않는 가운데. 위로 지나갈 틈이 없으면 `minY`가 -Infinity다. */
  readonly center: CompanionCenterZone;
}

export interface CompanionCenterZone {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export function computeSafeRoamBounds(
  width: number,
  height: number,
  size: CompanionActorSize = "auto",
  outfit?: CompanionActorSpec["outfit"],
): SafeRoamBounds {
  const w = Math.max(120, Math.round(width));
  const h = Math.max(120, Math.round(height));
  const actorSizePx = resolveCompanionActorSizePx(w, h, size);
  // 작은 몸에서도 누르고 끌기 편한 반경(지름 44px 이상)을 유지한다.
  const hitRadiusPx = Math.max(22, Math.round(actorSizePx * 0.62));
  const side = outfit?.buddy ? 1.12 : outfit?.hand || outfit?.back || outfit?.halo ? .93 : .65;
  const above = outfit?.halo ? 1.95 : outfit?.head ? 1.65 : 1.25;
  const padX = clamp(Math.round(actorSizePx * side), 22, Math.floor(w * 0.35));
  const padTop = clamp(Math.round(actorSizePx * above), 40, Math.floor(h * 0.35));
  const bodyPadBottom = clamp(Math.round(actorSizePx * 0.42), 14, Math.floor(h * 0.35));
  const padBottom = clamp(bodyPadBottom + COMPANION_BOTTOM_SAFE_MARGIN_PX, bodyPadBottom, Math.floor(h * 0.45));
  const minX = padX;
  const maxX = Math.max(padX, w - padX);
  const minY = padTop;
  const maxY = Math.max(padTop, h - padBottom);
  // 좌표는 발 위치다. 몸까지 가운데에 걸치지 않게 몸 크기만큼 넓힌다.
  const top = h * CENTER_ZONE.top;
  return {
    minX,
    maxX,
    minY,
    maxY,
    actorSizePx,
    hitRadiusPx,
    center: {
      minX: Math.max(w * CENTER_ZONE.left - actorSizePx / 2, minX + MIN_LANE_PX),
      maxX: Math.min(w * CENTER_ZONE.right + actorSizePx / 2, maxX - MIN_LANE_PX),
      minY: top >= minY + MIN_LANE_PX ? top : Number.NEGATIVE_INFINITY,
      maxY: Math.min(h * CENTER_ZONE.bottom + actorSizePx, maxY - MIN_LANE_PX),
    },
  };
}

function isInZone(zone: CompanionCenterZone, { x, y }: Point): boolean {
  return x > zone.minX && x < zone.maxX && y > zone.minY && y < zone.maxY;
}

function isInCenter({ center }: SafeRoamBounds, point: Point): boolean {
  return isInZone(center, point);
}

/** 두 점을 잇는 직선이 구역을 지나는지. 가장자리를 스치는 것은 지나지 않은 것으로 본다. */
function crossesZone(zone: CompanionCenterZone, from: Point, to: Point): boolean {
  let enter = 0;
  let leave = 1;
  for (const [start, delta, min, max] of [
    [from.x, to.x - from.x, zone.minX + 0.01, zone.maxX - 0.01],
    [from.y, to.y - from.y, zone.minY + 0.01, zone.maxY - 0.01],
  ] as const) {
    if (delta === 0) {
      if (start <= min || start >= max) return false;
      continue;
    }
    const a = (min - start) / delta;
    const b = (max - start) / delta;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter < leave;
}

/** 가운데 안의 점에서 가장 가까운 바깥 자리. */
function nearestOutsideCenter({ center }: SafeRoamBounds, { x, y }: Point): Point {
  const exits: Point[] = [{ x: center.minX, y }, { x: center.maxX, y }, { x, y: center.maxY }];
  if (Number.isFinite(center.minY)) exits.push({ x, y: center.minY });
  return exits.reduce((best, exit) =>
    Math.hypot(exit.x - x, exit.y - y) < Math.hypot(best.x - x, best.y - y) ? exit : best);
}

function pathLength(from: Point, path: readonly Point[]): number {
  let length = 0;
  let at = from;
  for (const next of path) {
    length += Math.hypot(next.x - at.x, next.y - at.y);
    at = next;
  }
  return length;
}

/** 화면 가운데를 비켜 `to`까지 가는 가장 짧은 길. 가운데에 놓였을 때만 먼저 가까운 바깥으로 나온다. */
export function planPathAroundCenter(bounds: SafeRoamBounds, from: Point, to: Point): readonly Point[] {
  const start = isInCenter(bounds, from) ? nearestOutsideCenter(bounds, from) : from;
  const { minX, maxX, minY, maxY } = bounds.center;
  const corners: Point[] = [{ x: minX, y: maxY }, { x: maxX, y: maxY }];
  if (Number.isFinite(minY)) corners.push({ x: minX, y: minY }, { x: maxX, y: minY });
  const routes: Point[][] = [[to]];
  for (const first of corners) {
    routes.push([first, to]);
    for (const second of corners) if (second !== first) routes.push([first, second, to]);
  }
  let best: Point[] | null = null;
  for (const route of routes) {
    let at = start;
    const clear = route.every((next) => {
      const free = !crossesZone(bounds.center, at, next);
      at = next;
      return free;
    });
    if (clear && (!best || pathLength(start, route) < pathLength(start, best))) best = route;
  }
  const route = best ?? [to];
  return start === from ? route : [start, ...route];
}

/** 저장된 위치가 없을 때 처음 서는 자리. 오른쪽 아래라 작업 창과 입력줄을 가리지 않는다. */
export function resolveDefaultPosition({ center, maxX, minY, maxY }: SafeRoamBounds): Point {
  return { x: (center.maxX + maxX) / 2, y: minY + (maxY - minY) * 0.9 };
}

function expandKeepOut(bounds: SafeRoamBounds, rects: readonly CompanionKeepOutRect[]): KeepOutZone[] {
  const size = bounds.actorSizePx;
  return rects.map((rect) => ({
    minX: rect.left - bounds.hitRadiusPx,
    maxX: rect.right + bounds.hitRadiusPx,
    minY: rect.top - size * 0.2,
    maxY: rect.bottom + size * 1.4,
    firm: rect.firm === true,
    content: rect.content === true,
  }));
}

/** 겹친 구역 사이의 모서리까지 살핀다. 자리가 모자라면 가장 덜 가리는 한 곳에 머문다. */
function clearPosition(bounds: SafeRoamBounds, zones: readonly KeepOutZone[], from: Point): Point {
  if (!zones.some((zone) => isInZone(zone, from))) return from;
  const xs = new Set([from.x, bounds.maxX, bounds.minX]);
  const ys = new Set([from.y, bounds.minY, bounds.maxY]);
  for (const zone of zones) {
    for (const x of [zone.minX, zone.maxX]) if (x >= bounds.minX && x <= bounds.maxX) xs.add(x);
    for (const y of [zone.minY, zone.maxY]) if (y >= bounds.minY && y <= bounds.maxY) ys.add(y);
  }
  let best = from;
  let bestCost = Infinity;
  let bestDistance = Infinity;
  for (const x of xs) for (const y of ys) {
    let cost = 0;
    for (const zone of zones) {
      if (!isInZone(zone, { x, y })) continue;
      const depth = Math.min(x - zone.minX, zone.maxX - x, y - zone.minY, zone.maxY - y);
      cost += (zone.firm ? 10000 : zone.content ? 1 : 100) * (1 + Math.min(1, depth / bounds.actorSizePx));
    }
    const distance = Math.hypot(x - from.x, y - from.y);
    if (cost < bestCost || (cost === bestCost && distance < bestDistance)) {
      best = { x, y };
      bestCost = cost;
      bestDistance = distance;
    }
  }
  return best;
}

export function resolveClearPosition(bounds: SafeRoamBounds, rects: readonly CompanionKeepOutRect[], from: Point): Point {
  return clearPosition(bounds, expandKeepOut(bounds, rects), from);
}

/** `firm` 구역을 모두 피해 설 수 있는 자리가 작업 영역 안에 하나라도 있는지. 없으면 임시로 숨긴다. */
export function hasClearKeepOutPosition(bounds: SafeRoamBounds, rects: readonly CompanionKeepOutRect[], from: Point): boolean {
  const zones = expandKeepOut(bounds, rects).filter((zone) => zone.firm);
  if (zones.length === 0) return true;
  const candidate = clearPosition(bounds, zones, from);
  return !zones.some((zone) => isInZone(zone, candidate));
}

export function resolveClearDefaultPosition(bounds: SafeRoamBounds, rects: readonly CompanionKeepOutRect[]): Point {
  return resolveClearPosition(bounds, rects, resolveDefaultPosition(bounds));
}

function normalizeWorkArea(area: CompanionWorkArea): CompanionWorkArea {
  return {
    x: Number.isFinite(area.x) ? Math.round(area.x) : 0,
    y: Number.isFinite(area.y) ? Math.round(area.y) : 0,
    width: Math.max(120, Math.round(area.width)),
    height: Math.max(120, Math.round(area.height)),
    scaleFactor: Number.isFinite(area.scaleFactor) && area.scaleFactor > 0 ? area.scaleFactor : 1,
  };
}

export interface CompanionRoamSimulation {
  readonly workArea: CompanionWorkArea;
  /** `dragTo`는 끄는 중에 다른 모니터로 넘어갔을 때 새 작업 영역에서의 자리다. */
  setWorkArea(area: CompanionWorkArea, dragTo?: { readonly x: number; readonly y: number }): boolean;
  /** 제독의 최신 모습·상태를 반영한다. null이면 바탕화면에서 내린다. */
  syncAdmiral(spec: CompanionActorSpec | null): boolean;
  /** `leaving`이면 인사하지 않고, 하던 몸짓을 이어서 접어 선 자세로 돌아온다. */
  setSelected(selected: boolean, leaving?: boolean): boolean;
  /** 떠나려는 제독이 선 자세로 돌아왔는지. */
  hasStood(): boolean;
  setHovered(hovered: boolean): boolean;
  setBehaviorPreferences(prefs: CompanionBehaviorPreferences): boolean;
  getBehaviorPreferences(): CompanionBehaviorPreferences;
  setReducedMotion(reduced: boolean): void;
  /** 새 목적지로 걷기 시작한다. */
  startWalk(): boolean;
  /** 더 월드 공용 정책이 고른 다음 행동을 시작한다. */
  startAutonomousBeat(): boolean;
  /** 지정한 유한 행동을 즉시 재생한다. */
  triggerBehavior(action: CompanionAutonomousAction): boolean;
  /** 누름 직후 클릭/드래그를 가르는 동안 걸음을 멈춘다. */
  pauseForPointer(): boolean;
  beginDrag(x: number, y: number): boolean;
  updateDrag(x: number, y: number): boolean;
  /** 놓은 자리에 그대로 머문다. */
  endDrag(): CompanionSavedPosition | null;
  resetPosition(): boolean;
  /** 사람이 직접 옮기지 않은 캐릭터의 기본 자리를 새 비율로 옮긴다. */
  setPosition(position: CompanionSavedPosition): boolean;
  /** 비켜야 할 자리(`keepOut`)에 서 있으면 물러난다. 사람이 놓은 자리에서는 `firm`인 것만 비키고, 걷히면 돌아온다. */
  leaveKeepOut(): boolean;
  /** 지금 서 있거나, 비켜 가는 중이면 가서 설 자리. */
  getStandingPoint(): { readonly x: number; readonly y: number } | null;
  /** 비켜 가는 중이면 남은 거리. */
  getShift(): { readonly x: number; readonly y: number } | null;
  /** 현재 위치에서 즉시 정지한다(측정·숨김용). */
  stopAllMovement(): boolean;
  /** `dtSec`만큼 진행한다. 그릴 변화가 있었으면 `true`. */
  step(dtSec: number): boolean;
  /** 이동 또는 유한 동작이 진행 중이어서 시뮬레이션 시간을 전진시켜야 하는지 여부. */
  hasActiveMotion(): boolean;
  /** 산책·두리번거림처럼 20Hz로 충분한 움직임이 진행 중인지 여부. */
  hasCalmMotion(): boolean;
  /** 60fps가 필요한 점프·반응이 진행 중인지 여부. */
  hasHighRateMotion(): boolean;
  /** 다음 자율 행동까지 기다릴 시간(ms). 움직이지 않을 때는 null. */
  nextRestDelayMs(): number | null;
  isHovered(): boolean;
  isDragging(): boolean;
  hasActor(): boolean;
  getPose(): CompanionActorPoseState | null;
  getSafeBounds(): SafeRoamBounds;
  /** 지금 제독의 상태를 떠 둔다. 앞을 미리 그리고 돌아올 때 쓴다. */
  capture(): CompanionRoamSnapshot | null;
  restore(snapshot: CompanionRoamSnapshot): void;
}

/** 안은 이 모듈만 읽는다. */
export interface CompanionRoamSnapshot {
  readonly state: unknown;
}

export function createCompanionRoamSimulation(
  initialWorkArea: CompanionWorkArea,
  config: CompanionRoamConfig = {},
): CompanionRoamSimulation {
  const explicitWalkSpeed = config.walkSpeedPxPerSec !== undefined ? Math.max(12, config.walkSpeedPxPerSec) : null;
  const explicitRestMinMs = config.restMinMs !== undefined ? Math.max(400, config.restMinMs) : null;
  const explicitRestMaxMs = Math.max(explicitRestMinMs ?? 0, config.restMaxMs ?? 0);
  const settleDur = Math.max(0.1, config.settleDurationSec ?? DEFAULT_SETTLE_DURATION_SEC);
  const rand = config.random ?? Math.random;

  let preferences: CompanionBehaviorPreferences = {
    ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
    ...config.behaviorPreferences,
  };
  let workArea = normalizeWorkArea(initialWorkArea);
  let bounds = computeSafeRoamBounds(workArea.width, workArea.height, preferences.actorSize);
  let savedPosition: CompanionSavedPosition | null =
    config.initialPosition
    && Number.isFinite(config.initialPosition.xRatio)
    && Number.isFinite(config.initialPosition.yRatio)
      ? config.initialPosition
      : null;
  let admiral: AdmiralState | null = null;
  let selected = false;
  let hovered = false;
  let reducedMotion = false;

  const between = ([min, max]: readonly [number, number]): number => min + rand() * (max - min);

  const sampleRestDelayMs = (): number => Math.round(
    explicitRestMinMs !== null
      ? between([explicitRestMinMs, explicitRestMaxMs])
      : between(preferences.motionMode === "lively" ? LIVELY_REST_MS : CALM_REST_MS),
  );

  const sampleWalkSpeed = (): number =>
    explicitWalkSpeed ?? between(preferences.motionMode === "lively" ? LIVELY_WALK_SPEED : CALM_WALK_SPEED);

  /** 일하거나 답을 기다리는 등 평소가 아니거나 가만히 있어야 하면 자리에 선다. */
  const mustStand = (a: AdmiralState): boolean =>
    reducedMotion || preferences.motionMode === "still" || a.spec.state !== "idle";

  const inBounds = (x: number, y: number): { readonly x: number; readonly y: number } => ({
    x: clamp(x, bounds.minX, bounds.maxX),
    y: clamp(y, bounds.minY, bounds.maxY),
  });

  const inDragBounds = (x: number, y: number): Point => {
    const open = config.openEdges?.();
    const inside = inBounds(x, y);
    return {
      x: (open?.left && x < inside.x) || (open?.right && x > inside.x) ? x : inside.x,
      y: (open?.top && y < inside.y) || (open?.bottom && y > inside.y) ? y : inside.y,
    };
  };

  /** 발이 들어가면 몸이 `keepOut`을 가리는 구역. */
  const keepOutZones = (): readonly KeepOutZone[] => expandKeepOut(bounds, config.keepOut?.() ?? []);

  const defaultPosition = (): Point => config.keepOut
    ? resolveClearDefaultPosition(bounds, config.keepOut())
    : resolveDefaultPosition(bounds);

  const restPosition = (): { readonly x: number; readonly y: number } => savedPosition
    ? inBounds(savedPosition.xRatio * workArea.width, savedPosition.yRatio * workArea.height)
    : defaultPosition();

  /** 돌아온 만큼(0..1). 떠나는 중이 아니면 null이다. */
  const leaveProgress = ({ leave }: Pick<AdmiralState, "leave">): number | null => {
    if (!leave) return null;
    const t = leave.durationSec > 0 ? Math.min(1, leave.elapsedSec / leave.durationSec) : 1;
    return t * t * (3 - 2 * t);
  };
  const isStandingUp = (a: AdmiralState): boolean => (leaveProgress(a) ?? 1) < 1;

  const syncLift = (a: AdmiralState): void => {
    const stood = leaveProgress(a);
    if (a.leave && stood !== null) {
      a.liftY = a.leave.fromLiftY * (1 - stood);
      a.jumpVel = a.leave.fromJumpVel * (1 - stood);
      return;
    }
    if (a.dragging) {
      a.liftY = DRAG_CARRY_LIFT_Y;
      a.jumpVel = 0;
      return;
    }
    const lift = computeActorLift({ moving: a.moving, hopBoost: a.hopBoost, phaseSec: a.phaseSec, phaseOffset: 0 });
    a.liftY = lift.totalLift;
    a.jumpVel = lift.jumpVel;
  };

  const present = (a: Omit<AdmiralState, "presentation">): ActorPresentation => resolveActorPresentation({
    admiralStarState: a.spec.admiralStarState,
    state: a.spec.state,
    activity: a.spec.activity,
    workStep: a.spec.workStep,
    needsAttention: a.spec.needsAttention,
    focused: selected && !a.dragging && !a.leave,
    conversing: selected && !a.dragging && !a.leave,
    moving: a.moving,
    sprinting: false,
    emoteKind: a.reactionTimers.emoteKind,
    emoteRemainingSec: a.reactionTimers.emoteTimer,
    emoteElapsedSec: a.reactionTimers.emoteElapsed,
    surprised: a.dragging || a.reactionTimers.surprisedTimer > 0,
    inAttentionRange: true,
  });

  const sync = (a: AdmiralState): void => {
    syncLift(a);
    a.presentation = present(a);
  };

  /** 걷기·두리번거림·이모트를 모두 끝내고 제자리에 선다. */
  const halt = (a: AdmiralState): void => {
    a.slide = null;
    a.moving = false;
    a.moveSpeed = 0;
    a.legs = [];
    a.targetX = a.x;
    a.targetY = a.y;
    a.targetYaw = 0;
    a.lookAroundTimer = 0;
    a.attentionPulse = false;
    a.calmEmote = false;
    a.reactionTimers = createActorReactionTimers();
  };

  const settle = (a: AdmiralState): void => {
    a.settleTimer = Math.max(a.settleTimer, settleDur);
  };

  const standStill = (a: AdmiralState): void => {
    if (a.dragging) return;
    halt(a);
    a.hoverResumeTimerSec = 0;
    a.hopBoost = 0;
    sync(a);
  };

  /** 하던 것을 접고 선 자세로 돌아오기 시작한다. */
  const standToLeave = (a: AdmiralState): void => {
    if (a.leave) return;
    const { yaw: fromYaw, liftY: fromLiftY, jumpVel: fromJumpVel } = a;
    const stirred = a.moving || a.hopBoost > 0 || a.lookAroundTimer > 0 || a.settleTimer > 0
      || hasActiveActorReactionTimers(a.reactionTimers) || Math.abs(fromYaw) > YAW_EPSILON_RAD || fromLiftY !== 0;
    halt(a);
    // 동작을 줄이면 비행 제독이 없어 겹쳐 서지 않는다. 고개를 돌릴 까닭도 없다.
    const toYaw = reducedMotion ? 0 : LEAVE_YAW;
    a.targetYaw = toYaw;
    a.hopBoost = 0;
    a.settleTimer = 0;
    a.leave = {
      durationSec: reducedMotion ? 0 : stirred ? LEAVE_STAND_SEC : LEAVE_CALM_SEC,
      elapsedSec: 0,
      fromYaw,
      toYaw,
      fromLiftY,
      fromJumpVel,
    };
    if (!isStandingUp(a)) a.yaw = toYaw;
    sync(a);
  };

  /** 화면 가운데를 둘러싼 띠에서 다음 목적지와 그리로 가는 길을 고른다. */
  const pickPath = (a: AdmiralState, maxDistance?: number): readonly Point[] | null => {
    const { center, minX, maxX, minY, maxY } = bounds;
    const diagonal = Math.hypot(maxX - minX, maxY - minY);
    const minDist = Math.min(diagonal * 0.25, Math.max(78, bounds.actorSizePx * 2));
    const maxDist = maxDistance ?? Math.max(minDist + 80, Math.min(420, diagonal * 0.52));
    const hasTop = Number.isFinite(center.minY);
    const zones = keepOutZones();
    // 이미 그 안에 서 있으면 나오는 길은 막지 않는다.
    const walls = zones.filter((zone) => !isInZone(zone, a));

    let best: readonly Point[] | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const side = rand();
      const target: Point = side < 0.46
        ? { x: between([minX, maxX]), y: between([center.maxY, maxY]) }
        : side < 0.68 || (side < 0.78 && !hasTop)
          ? { x: between([minX, center.minX]), y: between([minY, maxY]) }
          : side < 0.9 || !hasTop
            ? { x: between([center.maxX, maxX]), y: between([minY, maxY]) }
            : { x: between([minX, maxX]), y: between([minY, center.minY]) };
      if (zones.some((zone) => isInZone(zone, target))) continue;
      const path = planPathAroundCenter(bounds, a, target);
      if (walls.some((zone) => path.some((next, index) => crossesZone(zone, path[index - 1] ?? a, next)))) continue;
      const dist = pathLength(a, path);
      if (dist < minDist * 0.5) continue;
      if (dist >= minDist && dist <= maxDist) return path;
      const score = Math.min(dist, maxDist) * 0.25 - Math.max(0, dist - maxDist) * 0.4;
      if (score > bestScore) {
        bestScore = score;
        best = path;
      }
    }
    return best;
  };

  const walk = (a: AdmiralState, maxDistance?: number): boolean => {
    if (mustStand(a)) return false;
    const path = pickPath(a, maxDistance);
    if (!path) return false;
    halt(a);
    a.legs = path.slice(1);
    a.targetX = path[0]!.x;
    a.targetY = path[0]!.y;
    a.moving = true;
    a.placedByPerson = false;
    a.firmReturn = null;
    a.hoverFrozen = false;
    a.hoverResumeTimerSec = 0;
    a.walkSpeed = sampleWalkSpeed();
    a.settleTimer = 0;
    a.hopBoost = 0;
    a.lastBeat = "move";
    a.restTimerSec = sampleRestDelayMs() / 1000;
    sync(a);
    return true;
  };

  const lookAround = (a: AdmiralState): boolean => {
    halt(a);
    a.hopBoost = 0;
    a.lookAroundTimer = LOOK_AROUND_DURATION_SEC;
    a.targetYaw = -0.68;
    a.lastBeat = "look";
    sync(a);
    return true;
  };

  const emote = (
    a: AdmiralState,
    preset: { readonly kind: ActorEmoteKind; readonly durationSec: number; readonly hopBoost: number },
    options: { readonly attention?: boolean; readonly calm?: boolean } = {},
  ): boolean => {
    halt(a);
    a.attentionPulse = options.attention === true;
    // 스스로 하는 이모트는 20Hz로 충분하다. 사람이 부른 반응만 60fps로 그린다.
    a.calmEmote = options.calm === true;
    a.lastEmote = preset.kind;
    if (preset.hopBoost > 0 && a.hopBoost <= 0) a.phaseSec = 0;
    a.hopBoost = Math.max(a.hopBoost, preset.hopBoost);
    triggerActorEmoteTimers(a.reactionTimers, preset.kind, preset.durationSec);
    sync(a);
    return true;
  };

  const startBeat = (a: AdmiralState): boolean => {
    const beat = chooseActorAutonomousBeat(a.spec, a.lastBeat, a.lastEmote, rand);
    let started = false;
    if (beat.kind === "move") started = walk(a, beat.sprint ? 240 : undefined);
    else if (beat.kind === "look") started = lookAround(a);
    else if (beat.kind === "emote") {
      started = emote(a, beat.preset, { attention: beat.attention, calm: true });
      a.lastBeat = "emote";
    }
    a.restTimerSec = sampleRestDelayMs() / 1000;
    return started;
  };

  const canAct = (a: AdmiralState | null): a is AdmiralState =>
    a !== null && !selected && !a.leave && !a.slide && !a.dragging && !a.hoverFrozen && !mustStand(a);

  const hasReaction = (a: AdmiralState): boolean => hasActiveActorReactionTimers(a.reactionTimers);
  const isTurning = (a: AdmiralState): boolean =>
    Math.abs(normalizeAngle(a.targetYaw - a.yaw)) > YAW_EPSILON_RAD;

  const resolveBehaviorKind = (a: AdmiralState): CompanionBehaviorKind => {
    if (a.dragging) return "drag";
    if (a.hoverFrozen) return "hover-freeze";
    if (a.moving) return "walk";
    if (a.lookAroundTimer > 0) return "look-around";
    if (a.attentionPulse) return "attention";
    if (a.reactionTimers.emoteTimer > 0 && a.reactionTimers.emoteKind !== null) return a.reactionTimers.emoteKind;
    if (a.presentation.attentionBeckon) return "attention";
    return a.presentation.working ? "work" : "idle";
  };

  const place = (a: AdmiralState, at: { readonly x: number; readonly y: number }): void => {
    a.slide = null;
    a.x = at.x;
    a.y = at.y;
    a.targetX = at.x;
    a.targetY = at.y;
  };

  return {
    get workArea() {
      return workArea;
    },

    setWorkArea(area, dragTo) {
      const next = normalizeWorkArea(area);
      if (
        next.x === workArea.x && next.y === workArea.y
        && next.width === workArea.width && next.height === workArea.height
        && next.scaleFactor === workArea.scaleFactor
      ) {
        return false;
      }
      const prev = bounds;
      workArea = next;
      bounds = computeSafeRoamBounds(next.width, next.height, preferences.actorSize, admiral?.spec.outfit);
      if (!admiral) return true;
      if (dragTo && admiral.dragging) {
        place(admiral, inDragBounds(dragTo.x, dragTo.y));
        return true;
      }
      if (savedPosition && !admiral.moving && !admiral.dragging) {
        place(admiral, restPosition());
        admiral.placedByPerson = true;
        return true;
      }
      // 저장한 자리가 없으면 이전 작업 영역에서의 비율을 유지한다. 걷던 길은 새 화면에 맞지 않으므로 멈추고 다시 고른다.
      const moved = inBounds(
        bounds.minX + clamp((admiral.x - prev.minX) / Math.max(1, prev.maxX - prev.minX), 0, 1) * (bounds.maxX - bounds.minX),
        bounds.minY + clamp((admiral.y - prev.minY) / Math.max(1, prev.maxY - prev.minY), 0, 1) * (bounds.maxY - bounds.minY),
      );
      if (admiral.moving) halt(admiral);
      admiral.firmReturn = null;
      place(admiral, savedPosition || !isInCenter(bounds, moved) ? moved : nearestOutsideCenter(bounds, moved));
      sync(admiral);
      return true;
    },

    syncAdmiral(spec) {
      if (spec === null) {
        if (!admiral) return false;
        admiral = null;
        hovered = false;
        return true;
      }
      const updated = computeSafeRoamBounds(workArea.width, workArea.height, preferences.actorSize, spec.outfit);
      const refit = updated.minX !== bounds.minX || updated.minY !== bounds.minY;
      bounds = updated;
      if (!admiral || admiral.spec.connectionId !== spec.connectionId) {
        const at = restPosition();
        const created: Omit<AdmiralState, "presentation"> = {
          spec,
          ...at,
          targetX: at.x,
          targetY: at.y,
          legs: [],
          placedByPerson: savedPosition !== null,
          firmReturn: null,
          slide: null,
          yaw: 0,
          targetYaw: 0,
          moving: false,
          dragging: false,
          hoverFrozen: false,
          hoverResumeTimerSec: 0,
          walkSpeed: 0,
          moveSpeed: 0,
          liftY: 0,
          jumpVel: 0,
          hopBoost: 0,
          phaseSec: 0,
          settleTimer: 0,
          lookAroundTimer: 0,
          restTimerSec: sampleRestDelayMs() / 1000,
          attentionPulse: false,
          calmEmote: false,
          lastEmote: null,
          lastBeat: null,
          leave: null,
          reactionTimers: createActorReactionTimers(),
        };
        admiral = { ...created, presentation: present(created) };
        return true;
      }
      const prev = admiral.spec;
      if (
        prev.name === spec.name
        && prev.admiralStarState === spec.admiralStarState
        && prev.state === spec.state
        && prev.workStep === spec.workStep
        && prev.needsAttention === spec.needsAttention
        && prev.baseId === spec.baseId
        && prev.tone === spec.tone
        && prev.hat === spec.hat
        && prev.activity === spec.activity
        && prev.askCount === spec.askCount
        && prev.outfit === spec.outfit
        && prev.admiralStyle?.tone === spec.admiralStyle?.tone
        && prev.admiralStyle?.hat === spec.admiralStyle?.hat
        && prev.admiralStyle?.cape === spec.admiralStyle?.cape
        && prev.admiralStyle?.trail === spec.admiralStyle?.trail
      ) {
        return false;
      }
      admiral.spec = spec;
      if (spec.needsAttention) admiral.hoverFrozen = false;
      else if (prev.needsAttention) settle(admiral);
      if (mustStand(admiral)) standStill(admiral);
      if (refit && !admiral.dragging) {
        const dest = inBounds(admiral.x, admiral.y);
        if (admiral.moving) halt(admiral);
        if (mustStand(admiral) || selected) place(admiral, dest);
        else if (dest.x !== admiral.x || dest.y !== admiral.y) {
          admiral.targetX = dest.x;
          admiral.targetY = dest.y;
          admiral.walkSpeed = sampleWalkSpeed();
          admiral.moving = true;
        }
      }
      sync(admiral);
      return true;
    },

    setSelected(next, leaving = false) {
      const wasSelected = selected;
      if (wasSelected === next && (admiral?.leave != null) === leaving) return false;
      selected = next;
      if (!admiral || admiral.dragging) return true;
      if (leaving) {
        admiral.hoverFrozen = false;
        admiral.hoverResumeTimerSec = 0;
        standToLeave(admiral);
        return true;
      }
      // 돌아오던 중이면 마저 돌아온 뒤에 놓는다.
      if (!isStandingUp(admiral)) admiral.leave = null;
      if (selected) {
        if (wasSelected) {
          sync(admiral);
          return true;
        }
        admiral.leave = null;
        admiral.hoverFrozen = false;
        admiral.hoverResumeTimerSec = 0;
        // 채팅을 열면 걸음을 멈추고 공용 인사 이모트를 한 번 재생한다.
        if (mustStand(admiral)) standStill(admiral);
        else emote(admiral, resolveActorEmotePreset("greet"));
      } else {
        if (!admiral.moving) {
          halt(admiral);
          admiral.hopBoost = 0;
          settle(admiral);
        }
        sync(admiral);
      }
      return true;
    },

    hasStood() {
      return admiral?.leave != null && !isStandingUp(admiral);
    },

    setHovered(next) {
      if (hovered === next) return false;
      hovered = next;
      if (!admiral || admiral.dragging) return true;
      if (hovered && admiral.moving) {
        // 커서가 닿으면 걸음을 멈추고 사용자를 바라본다.
        halt(admiral);
        admiral.hoverFrozen = true;
        settle(admiral);
        sync(admiral);
      } else if (!hovered && admiral.hoverFrozen) {
        admiral.hoverFrozen = false;
        if (preferences.motionMode !== "still") admiral.hoverResumeTimerSec = HOVER_RESUME_DELAY_SEC;
        sync(admiral);
      }
      return true;
    },

    setBehaviorPreferences(next) {
      const resized = preferences.actorSize !== next.actorSize;
      if (
        !resized
        && preferences.motionMode === next.motionMode
        && preferences.hideOnFullScreen === next.hideOnFullScreen
        && preferences.stillOnBattery === next.stillOnBattery
      ) {
        return false;
      }
      const motionChanged = preferences.motionMode !== next.motionMode;
      preferences = {
        actorSize: next.actorSize,
        motionMode: next.motionMode,
        hideOnFullScreen: next.hideOnFullScreen,
        stillOnBattery: next.stillOnBattery,
      };
      if (resized) {
        // 발이 닿은 자리에서 그대로 커지고 작아진다.
        bounds = computeSafeRoamBounds(workArea.width, workArea.height, preferences.actorSize, admiral?.spec.outfit);
        if (admiral) {
          if (admiral.moving) halt(admiral);
          place(admiral, inBounds(admiral.x, admiral.y));
          sync(admiral);
        }
      }
      if (!admiral || !motionChanged) return true;
      if (preferences.motionMode === "still") standStill(admiral);
      else admiral.restTimerSec = Math.min(admiral.restTimerSec, sampleRestDelayMs() / 1000);
      return true;
    },

    getBehaviorPreferences() {
      return { ...preferences };
    },

    setReducedMotion(reduced) {
      if (reducedMotion === reduced) return;
      reducedMotion = reduced;
      if (reducedMotion && admiral) standStill(admiral);
    },

    startWalk() {
      return canAct(admiral) && walk(admiral);
    },

    startAutonomousBeat() {
      return canAct(admiral) && startBeat(admiral);
    },

    triggerBehavior(action) {
      if (!admiral || admiral.dragging || admiral.leave || mustStand(admiral)) return false;
      if (action === "walk") return walk(admiral);
      if (action === "look-around") return lookAround(admiral);
      const preset = actorLeisurePreset(action, true);
      if (!preset) return false;
      admiral.lastBeat = "emote";
      return emote(admiral, preset);
    },

    pauseForPointer() {
      if (!admiral || admiral.dragging || (!admiral.moving && admiral.lookAroundTimer <= 0)) return false;
      halt(admiral);
      sync(admiral);
      return true;
    },

    beginDrag(x, y) {
      if (!admiral) return false;
      halt(admiral);
      admiral.leave = null;
      admiral.dragging = true;
      admiral.firmReturn = null;
      admiral.hoverFrozen = false;
      admiral.hoverResumeTimerSec = 0;
      admiral.hopBoost = 0;
      admiral.settleTimer = 0;
      place(admiral, inDragBounds(x, y));
      sync(admiral);
      return true;
    },

    updateDrag(x, y) {
      if (!admiral?.dragging) return false;
      const next = inDragBounds(x, y);
      const dx = next.x - admiral.x;
      if (Math.abs(dx) < 0.05 && Math.abs(next.y - admiral.y) < 0.05) return false;
      place(admiral, next);
      admiral.yaw = clamp(dx * 0.035, -0.55, 0.55);
      sync(admiral);
      return true;
    },

    endDrag() {
      if (!admiral?.dragging) return null;
      admiral.dragging = false;
      place(admiral, inBounds(admiral.x, admiral.y));
      admiral.placedByPerson = true;
      admiral.phaseSec = 0;
      admiral.hopBoost = Math.max(admiral.hopBoost, 0.25);
      settle(admiral);
      sync(admiral);
      const ratio = (value: number, span: number): number =>
        Math.round(clamp(value / Math.max(1, span), 0, 1) * 10_000) / 10_000;
      savedPosition = {
        xRatio: ratio(admiral.x, workArea.width),
        yRatio: ratio(admiral.y, workArea.height),
      };
      return savedPosition;
    },

    setPosition(next) {
      if (!Number.isFinite(next.xRatio) || !Number.isFinite(next.yRatio)) return false;
      savedPosition = { xRatio: clamp(next.xRatio, 0, 1), yRatio: clamp(next.yRatio, 0, 1) };
      if (!admiral || admiral.dragging) return false;
      const target = restPosition();
      if (Math.hypot(target.x - admiral.x, target.y - admiral.y) < 1) return false;
      halt(admiral);
      place(admiral, target);
      admiral.placedByPerson = false;
      admiral.firmReturn = null;
      sync(admiral);
      return true;
    },

    resetPosition() {
      savedPosition = null;
      if (!admiral || admiral.dragging) return false;
      halt(admiral);
      place(admiral, restPosition());
      admiral.placedByPerson = false;
      admiral.firmReturn = null;
      admiral.yaw = 0;
      admiral.hoverFrozen = false;
      admiral.hoverResumeTimerSec = 0;
      admiral.settleTimer = settleDur;
      admiral.restTimerSec = sampleRestDelayMs() / 1000;
      sync(admiral);
      return true;
    },

    getStandingPoint() {
      if (!admiral) return null;
      const { x, y } = admiral.slide ?? admiral;
      return { x, y };
    },

    getShift() {
      return admiral?.slide ? { x: admiral.slide.x - admiral.x, y: admiral.slide.y - admiral.y } : null;
    },

    leaveKeepOut() {
      const a = admiral;
      if (!a || a.dragging) return false;
      const all = keepOutZones();
      // 다른 것이 다가왔다고 비키지 않는 곳에서도 `firm`은 비킨다.
      const zones = all.filter((zone) => zone.firm || (!a.placedByPerson && !config.keepOutWalksOnly));
      const at = a.slide ?? { x: a.x, y: a.y };
      const firm = all.find((zone) => zone.firm && isInZone(zone, at));
      const hop = (at: Point): boolean => {
        const from = a.slide ?? a;
        if (Math.hypot(at.x - from.x, at.y - from.y) < 1) return false;
        if (config.glideFromFirm && !reducedMotion) {
          const { speedX = 0, speedY = 0 } = a.slide ?? {};
          halt(a);
          a.slide = { x: at.x, y: at.y, speedX, speedY, omega: firm ? SLIDE_AWAY_OMEGA : SLIDE_BACK_OMEGA };
          sync(a);
          return true;
        }
        halt(a);
        place(a, at);
        sync(a);
        return true;
      };
      // 새로 가려진 곳으로 걸어가거나 그 위를 가로지르는 중이면 거기서 멈춘다.
      if (config.glideFromFirm && a.moving && !firm) {
        const route: readonly Point[] = [{ x: a.targetX, y: a.targetY }, ...a.legs];
        const blocked = route.some((leg, index) => {
          const prev = index === 0 ? at : route[index - 1]!;
          return zones.some((zone) => zone.firm && (isInZone(zone, leg) || crossesZone(zone, prev, leg)));
        });
        if (blocked) {
          halt(a);
          sync(a);
          return true;
        }
      }
      // 방금 열린 것 위에서는 걸어 나갈 틈이 없다. 누르려는 곳을 가리지 않게 바로 비킨다.
      if (firm) {
        if (!a.placedByPerson && a.firmReturn === null) a.firmReturn = { x: at.x, y: at.y };
        return hop(clearPosition(bounds, all, at));
      }
      // 가리던 것이 좁아지기만 했으면 원래 자리에 가장 가까운 데까지 돌아온다.
      const home = a.placedByPerson && savedPosition ? restPosition() : a.firmReturn;
      if (config.glideFromFirm && !a.moving && home && zones.some((zone) => zone.firm && isInZone(zone, home))) {
        return hop(clearPosition(bounds, all, home));
      }
      // 비켰던 것이 걷히면 원래 자리로 돌아온다.
      if (!a.moving && a.placedByPerson && savedPosition) {
        const home = restPosition();
        if (!zones.some((zone) => isInZone(zone, home)) && hop(home)) return true;
      } else if (a.firmReturn) {
        const home = inBounds(a.firmReturn.x, a.firmReturn.y);
        if (!all.some((zone) => isInZone(zone, home))) {
          a.firmReturn = null;
          if (hop(home)) return true;
        }
      }
      if (!zones.some((zone) => isInZone(zone, at))) return false;
      return hop(clearPosition(bounds, zones, at));
    },

    stopAllMovement() {
      if (!admiral) return false;
      const wasStill = !this.hasActiveMotion() && !admiral.dragging && !admiral.hoverFrozen && admiral.yaw === 0;
      if (wasStill) return false;
      halt(admiral);
      admiral.dragging = false;
      admiral.hoverFrozen = false;
      admiral.hoverResumeTimerSec = 0;
      admiral.yaw = 0;
      admiral.hopBoost = 0;
      admiral.settleTimer = 0;
      sync(admiral);
      return true;
    },

    step(rawDtSec) {
      const dt = clamp(Number.isFinite(rawDtSec) ? rawDtSec : 0, 0, 0.1);
      const a = admiral;
      if (dt <= 0 || !a) return false;
      if (a.dragging) return false;

      if (a.leave && isStandingUp(a)) {
        a.leave = { ...a.leave, elapsedSec: a.leave.elapsedSec + Math.min(dt, LEAVE_MAX_STEP_SEC) };
        a.yaw = a.leave.fromYaw + (a.leave.toYaw - a.leave.fromYaw) * leaveProgress(a)!;
        sync(a);
        if (!selected && !isStandingUp(a)) {
          a.leave = null;
          sync(a);
        }
        return true;
      }

      let changed = false;
      if (a.slide) {
        const { x, y, speedX, speedY, omega } = a.slide;
        const decay = Math.exp(-omega * dt);
        const ease = (from: number, to: number, speed: number): readonly [number, number] => {
          const pull = speed + omega * (from - to);
          return [to + (from - to + pull * dt) * decay, (speed - omega * pull * dt) * decay];
        };
        const [nextX, nextSpeedX] = ease(a.x, x, speedX);
        const [nextY, nextSpeedY] = ease(a.y, y, speedY);
        if (Math.hypot(nextX - x, nextY - y) < 0.3 && Math.hypot(nextSpeedX, nextSpeedY) < 4) place(a, { x, y });
        else {
          a.x = a.targetX = nextX;
          a.y = a.targetY = nextY;
          a.slide = { x, y, speedX: nextSpeedX, speedY: nextSpeedY, omega };
        }
        changed = true;
      }
      const hadMotionOrHop = a.moving || a.hopBoost > 0;

      if (a.hoverResumeTimerSec > 0) {
        a.hoverResumeTimerSec = Math.max(0, a.hoverResumeTimerSec - dt);
        if (a.hoverResumeTimerSec === 0 && !a.moving && !hovered && canAct(a)) changed = walk(a);
      }

      if (a.moving) {
        const dx = a.targetX - a.x;
        const dy = a.targetY - a.y;
        const dist = Math.hypot(dx, dy);
        const nextLeg = a.legs[0];
        if (dist <= ARRIVAL_EPSILON_PX && nextLeg) {
          a.x = a.targetX;
          a.y = a.targetY;
          a.legs = a.legs.slice(1);
          a.targetX = nextLeg.x;
          a.targetY = nextLeg.y;
        } else if (dist <= ARRIVAL_EPSILON_PX) {
          place(a, inBounds(a.targetX, a.targetY));
          a.moving = false;
          a.moveSpeed = 0;
          a.targetYaw = 0;
          a.settleTimer = settleDur;
          a.restTimerSec = sampleRestDelayMs() / 1000;
        } else {
          const speed = dist < 44 && !nextLeg ? a.walkSpeed * (0.38 + 0.62 * (dist / 44)) : a.walkSpeed;
          const stepDist = Math.min(dist, speed * dt);
          // All destinations are bounded. A new outfit can put the starting point
          // outside the safe area, so walk in instead of snapping there in one tick.
          a.x += (dx / dist) * stepDist;
          a.y += (dy / dist) * stepDist;
          a.moveSpeed = Math.min(WORLD_ACTOR_SPRINT_SPEED - 0.5, stepDist / dt / 36);
          // 걷는 방향으로 고개를 돌리되 얼굴이 늘 보이도록 정면 근처에 머문다.
          a.targetYaw = clamp((dx / dist) * 0.92, -0.95, 0.95);
          a.yaw = stepAngle(a.yaw, a.targetYaw, dt * 5.5);
        }
        changed = true;
      }

      if (hadMotionOrHop) a.phaseSec += dt;
      if (a.hopBoost > 0) {
        a.hopBoost = advanceActorHopBoost(a.hopBoost, dt);
        changed = true;
      }

      if (advanceActorReactionTimers(a.reactionTimers, dt)) {
        if (!hasReaction(a)) {
          a.attentionPulse = false;
          a.calmEmote = false;
          // 이모트가 끝난 뒤 리그 블렌드가 정착할 시간을 두고 다음 행동을 시작한다.
          settle(a);
        }
        changed = true;
      }

      if (a.lookAroundTimer > 0) {
        a.lookAroundTimer = Math.max(0, a.lookAroundTimer - dt);
        const progress = 1 - a.lookAroundTimer / LOOK_AROUND_DURATION_SEC;
        a.targetYaw = progress < 0.38 ? -0.68 : progress < 0.78 ? 0.68 : 0;
        a.yaw = stepAngle(a.yaw, a.targetYaw, dt * 4.8);
        if (a.lookAroundTimer === 0) settle(a);
        changed = true;
      }

      if (!a.moving && a.lookAroundTimer <= 0 && (a.settleTimer > 0 || isTurning(a))) {
        a.settleTimer = Math.max(0, a.settleTimer - dt);
        a.yaw = stepAngle(a.yaw, a.targetYaw, dt * 7.5);
        if (a.settleTimer <= 0 && !isTurning(a)) a.yaw = a.targetYaw;
        changed = true;
      }

      if (changed) sync(a);

      if (
        canAct(a) && !hovered && !a.moving
        && a.hoverResumeTimerSec <= 0 && a.lookAroundTimer <= 0 && a.settleTimer <= 0 && !hasReaction(a)
      ) {
        a.restTimerSec = Math.max(0, a.restTimerSec - dt);
        if (a.restTimerSec <= 0 && startBeat(a)) changed = true;
      }
      return changed;
    },

    hasActiveMotion() {
      const a = admiral;
      return a !== null && !a.dragging && (
        isStandingUp(a) || a.slide !== null || a.moving || a.hoverResumeTimerSec > 0 || hasReaction(a) || a.hopBoost > 0
        || a.lookAroundTimer > 0 || a.settleTimer > 0 || isTurning(a)
      );
    },

    hasCalmMotion() {
      const a = admiral;
      return a !== null && !a.dragging && (
        a.moving || a.hoverResumeTimerSec > 0 || a.lookAroundTimer > 0 || a.settleTimer > 0 || isTurning(a)
        || (a.calmEmote && (a.reactionTimers.emoteTimer > 0 || a.hopBoost > 0))
      );
    },

    hasHighRateMotion() {
      const a = admiral;
      if (!a || a.dragging) return false;
      if (isStandingUp(a) || a.slide || a.reactionTimers.surprisedTimer > 0) return true;
      if (a.calmEmote) return false;
      const { emoteKind, emoteTimer } = a.reactionTimers;
      return a.hopBoost > 0
        || (emoteTimer > 0 && emoteKind !== null && emoteKind !== "sit" && emoteKind !== "doze");
    },

    nextRestDelayMs() {
      if (!canAct(admiral)) return null;
      return explicitRestMinMs === null && admiral.restTimerSec > 0.2
        ? Math.round(admiral.restTimerSec * 1000)
        : sampleRestDelayMs();
    },

    isHovered() {
      return hovered;
    },

    isDragging() {
      return admiral?.dragging === true;
    },

    hasActor() {
      return admiral !== null;
    },

    getPose() {
      const a = admiral;
      if (!a) return null;
      return {
        ...a.presentation,
        spec: a.spec,
        x: a.x,
        y: a.y,
        // 몸통 중심은 접지점보다 `0.62 / 1.45 ≈ 0.43 * actorSizePx`만큼 위에 있다.
        hitX: a.x,
        hitY: a.y - bounds.actorSizePx * 0.43,
        hitRadius: bounds.hitRadiusPx,
        actorSizePx: bounds.actorSizePx,
        yaw: a.yaw,
        moving: a.moving,
        moveSpeed: a.moveSpeed,
        liftY: a.liftY,
        jumpVel: a.jumpVel,
        isSelected: selected,
        isHovered: hovered,
        dragging: a.dragging,
        workHeld: reducedMotion || a.dragging,
        stand: leaveProgress(a) ?? undefined,
        behaviorKind: resolveBehaviorKind(a),
      };
    },

    getSafeBounds() {
      return bounds;
    },

    capture() {
      return admiral && { state: { ...admiral, reactionTimers: { ...admiral.reactionTimers } } };
    },

    restore({ state }) {
      const from = state as AdmiralState;
      if (admiral) admiral = { ...from, spec: admiral.spec, reactionTimers: { ...from.reactionTimers } };
    },
  };
}
