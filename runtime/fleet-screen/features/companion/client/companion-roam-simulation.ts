import {
  advanceActorHopBoost,
  advanceActorReactionTimers,
  computeActorLift,
  createActorReactionTimers,
  hasActiveActorReactionTimers,
  resolveActorEmotePreset,
  resolveActorPresentation,
  resolveActorStateTransitionReaction,
  triggerActorEmoteTimers,
  WORLD_ACTOR_SPRINT_SPEED,
  type ActorPresentation,
  type ActorReactionTimers,
} from "../../the-world/client/engine/actor-presentation-policy.js";
import type {
  CompanionActorPoseState,
  CompanionActorSelection,
  CompanionActorSpec,
  CompanionAnchorPoint,
  CompanionWorkArea,
} from "../shared/companion-types.js";

/**
 * 작업 영역 내 3D 사령관 배회·충돌 분리·히트테스트·절전 상태 전이 시뮬레이터.
 *
 * - 순수 수학/상태 모듈로 WebGL·DOM 의존이 없다.
 * - 여러 사령관이 있을 때도 공유 휴식(rest) 구간에 함께 정지해 연속 렌더링을 확실히 멈춘다.
 * - 이동·상태 변화·선택/호버 반응 중에만 활성(active) 상태를 유지하고, 정지 후에는
 *   다음 배회 시작 시각(`nextRoamDelayMs`)까지 프레임 루프를 완전히 중단한다.
 */

export interface CompanionRoamConfig {
  /** 기본 배회 이동 속도(CSS px/s). */
  readonly walkSpeedPxPerSec?: number | undefined;
  /** 정지 휴식 구간 최소 시간(ms). */
  readonly restMinMs?: number | undefined;
  /** 정지 휴식 구간 최대 시간(ms). */
  readonly restMaxMs?: number | undefined;
  /** 도착 후 정면 정렬 전환 지속 시간(s). */
  readonly settleDurationSec?: number | undefined;
  /** 결정론적 테스트용 난수 함수(0..1). */
  readonly random?: (() => number) | undefined;
}

interface InternalActorState {
  spec: CompanionActorSpec;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  yaw: number;
  targetYaw: number;
  moving: boolean;
  moveSpeed: number;
  liftY: number;
  jumpVel: number;
  hopBoost: number;
  phaseSec: number;
  phaseOffset: number;
  settleTimer: number;
  reactionTimers: ActorReactionTimers;
  hitX: number;
  hitY: number;
  hitRadius: number;
  presentation: ActorPresentation;
}

const DEFAULT_WALK_SPEED = 84;
const DEFAULT_REST_MIN_MS = 5_200;
const DEFAULT_REST_MAX_MS = 7_600;
const DEFAULT_SETTLE_DURATION_SEC = 0.32;
const ARRIVAL_EPSILON_PX = 3.0;
const YAW_EPSILON_RAD = 0.02;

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

export function resolveCompanionActorSizePx(width: number, height: number): number {
  const shortEdge = Math.max(200, Math.min(width, height));
  return clamp(Math.round(shortEdge * 0.11), 76, 112);
}

export interface SafeRoamBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly actorSizePx: number;
  readonly hitRadiusPx: number;
}

export function computeSafeRoamBounds(width: number, height: number): SafeRoamBounds {
  const w = Math.max(120, Math.round(width));
  const h = Math.max(120, Math.round(height));
  const actorSizePx = resolveCompanionActorSizePx(w, h);
  const hitRadiusPx = Math.round(actorSizePx * 0.52);
  const padX = clamp(Math.round(actorSizePx * 0.78), 44, Math.floor(w * 0.35));
  const padTop = clamp(Math.round(actorSizePx * 0.96), 54, Math.floor(h * 0.35));
  const padBottom = clamp(Math.round(actorSizePx * 0.62), 40, Math.floor(h * 0.35));
  return {
    minX: padX,
    maxX: Math.max(padX, w - padX),
    minY: padTop,
    maxY: Math.max(padTop, h - padBottom),
    actorSizePx,
    hitRadiusPx,
  };
}

export interface CompanionRoamSimulation {
  readonly workArea: CompanionWorkArea;
  setWorkArea(area: CompanionWorkArea): boolean;
  syncActors(specs: readonly CompanionActorSpec[]): boolean;
  setSelectedCommodore(commodoreId: string | null): boolean;
  setHoveredCommodore(commodoreId: string | null): boolean;
  /** 대기 중인 비선택 사령관들에게 작업 영역 내 새 배회 목적지를 부여한다. */
  startRoamCycle(): boolean;
  /** 모든 사령관을 현재 위치에서 즉시 정지 상태로 전환한다(측정·숨김·대화 집중용). */
  stopAllMovement(): boolean;
  /** `dtSec`만큼 시뮬레이션을 진행한다. 한 프레임이라도 그릴 변화가 있었으면 `true`. */
  step(dtSec: number): boolean;
  /** 현재 연속 프레임 루프(rAF)가 필요한지 여부(이동 중 또는 짧은 전환 애니메이션 중). */
  needsAnimationFrame(): boolean;
  /** 정지 상태에서 다음 배회 사이클까지 기다릴 시간(ms). 배회할 액터가 없으면 null. */
  nextRestDelayMs(): number | null;
  /** 앞→뒤 깊이 순서로 포인터 좌표 `(clientX, clientY)`에 맞은 사령관을 판정한다. */
  hitTest(clientX: number, clientY: number): CompanionActorPoseState | null;
  /** 선택 전달용 스냅샷(사령관 ID·로컬 DIP 앵커 점·표시 라벨)을 만든다. */
  getSelectionPayload(commodoreId: string): CompanionActorSelection | null;
  /** 현재 모든 사령관 포즈 스냅샷을 반환한다. */
  getActorPoses(): readonly CompanionActorPoseState[];
  getSelectedCommodoreId(): string | null;
  getHoveredCommodoreId(): string | null;
  getMovingCount(): number;
  getActorCount(): number;
  getSafeBounds(): SafeRoamBounds;
}

export function createCompanionRoamSimulation(
  initialWorkArea: CompanionWorkArea,
  config: CompanionRoamConfig = {},
): CompanionRoamSimulation {
  const walkSpeed = Math.max(20, config.walkSpeedPxPerSec ?? DEFAULT_WALK_SPEED);
  const restMinMs = Math.max(400, config.restMinMs ?? DEFAULT_REST_MIN_MS);
  const restMaxMs = Math.max(restMinMs, config.restMaxMs ?? DEFAULT_REST_MAX_MS);
  const settleDur = Math.max(0.1, config.settleDurationSec ?? DEFAULT_SETTLE_DURATION_SEC);
  const rand = config.random ?? Math.random;

  let workArea: CompanionWorkArea = {
    x: Number.isFinite(initialWorkArea.x) ? Math.round(initialWorkArea.x) : 0,
    y: Number.isFinite(initialWorkArea.y) ? Math.round(initialWorkArea.y) : 0,
    width: Math.max(120, Math.round(initialWorkArea.width)),
    height: Math.max(120, Math.round(initialWorkArea.height)),
    scaleFactor: Number.isFinite(initialWorkArea.scaleFactor) && initialWorkArea.scaleFactor > 0 ? initialWorkArea.scaleFactor : 1,
  };
  let bounds = computeSafeRoamBounds(workArea.width, workArea.height);
  const actors = new Map<string, InternalActorState>();
  let actorOrder: string[] = [];
  let selectedCommodoreId: string | null = null;
  let hoveredCommodoreId: string | null = null;

  const updateHitBox = (actor: InternalActorState): void => {
    // 3D 캐릭터 중심은 접지점(y)보다 위로 약간 올라와 있으므로 히트 중심을 몸통 중앙에 맞춘다.
    actor.hitX = actor.x;
    actor.hitY = actor.y - bounds.actorSizePx * 0.36;
    actor.hitRadius = bounds.hitRadiusPx;
  };

  const computeSpawnPosition = (commodoreId: string, index: number, total: number): { readonly x: number; readonly y: number } => {
    const spanX = Math.max(0, bounds.maxX - bounds.minX);
    const spanY = Math.max(0, bounds.maxY - bounds.minY);
    const slotFrac = total <= 1 ? 0.5 : (index + 0.5) / total;
    const jitter = ((hashSeed(commodoreId) % 1000) / 1000 - 0.5) * 0.08;
    const x = clamp(bounds.minX + spanX * clamp(slotFrac + jitter, 0.08, 0.92), bounds.minX, bounds.maxX);
    // 초기 스폰은 작업 영역 하단~중하단(68%..88%)에 고르게 배치해 상단 창 제목줄을 가리지 않는다.
    const yFrac = 0.72 + ((hashSeed(`${commodoreId}:y`) % 1000) / 1000) * 0.16;
    const y = clamp(bounds.minY + spanY * yFrac, bounds.minY, bounds.maxY);
    return { x, y };
  };

  const pickRoamWaypoint = (actor: InternalActorState, plannedTargets: readonly { readonly x: number; readonly y: number }[]): { readonly x: number; readonly y: number } => {
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const minDistFromSelf = Math.min(Math.hypot(spanX, spanY) * 0.28, Math.max(96, bounds.actorSizePx * 1.4));
    const maxDistFromSelf = Math.max(minDistFromSelf + 80, Math.min(460, Math.hypot(spanX, spanY) * 0.55));
    const minSeparation = bounds.actorSizePx * 1.25;

    let bestX = actor.x;
    let bestY = actor.y;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let attempt = 0; attempt < 16; attempt += 1) {
      // 작업 영역 전역 배회(하단 65%에 자연스러운 가중치)
      const rx = bounds.minX + rand() * spanX;
      const rawY = rand();
      const biasedY = rawY < 0.7 ? 0.35 + (rawY / 0.7) * 0.65 : (rawY - 0.7) / 0.3 * 0.35;
      const ry = clamp(bounds.minY + biasedY * spanY, bounds.minY, bounds.maxY);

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
      const fallbackStepX = Math.max(ARRIVAL_EPSILON_PX * 4, Math.min(220, spanX * 0.35));
      const fallbackStepY = Math.max(ARRIVAL_EPSILON_PX * 3, Math.min(140, spanY * 0.25));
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

  const evaluatePresentation = (
    spec: CompanionActorSpec,
    moving: boolean,
    moveSpeed: number,
    reactionTimers: Readonly<ActorReactionTimers>,
  ): ActorPresentation => {
    const focused = spec.commodoreId === selectedCommodoreId;
    return resolveActorPresentation({
      state: spec.state,
      activity: spec.activity,
      workStep: spec.workStep,
      needsAttention: spec.needsAttention,
      focused,
      conversing: focused,
      moving,
      sprinting: moving && moveSpeed > WORLD_ACTOR_SPRINT_SPEED,
      emoteKind: reactionTimers.emoteKind,
      emoteRemainingSec: reactionTimers.emoteTimer,
      emoteElapsedSec: reactionTimers.emoteElapsed,
      surprised: reactionTimers.surprisedTimer > 0,
      inAttentionRange: true,
    });
  };

  const syncPresentation = (actor: InternalActorState): void => {
    actor.presentation = evaluatePresentation(
      actor.spec,
      actor.moving,
      actor.moveSpeed,
      actor.reactionTimers,
    );
  };

  const syncLift = (actor: InternalActorState): void => {
    const lift = computeActorLift({
      moving: actor.moving,
      hopBoost: actor.hopBoost,
      phaseSec: actor.phaseSec,
      phaseOffset: actor.phaseOffset,
    });
    actor.liftY = lift.totalLift;
    actor.jumpVel = lift.jumpVel;
  };

  const toPoseState = (actor: InternalActorState): CompanionActorPoseState => {
    const anchor: CompanionAnchorPoint = {
      x: clamp(Math.round(actor.hitX), 0, workArea.width),
      y: clamp(Math.round(actor.hitY), 0, workArea.height),
    };
    return {
      ...actor.presentation,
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
      isSelected: actor.spec.commodoreId === selectedCommodoreId,
      isHovered: actor.spec.commodoreId === hoveredCommodoreId,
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
      workArea = {
        x: nextX,
        y: nextY,
        width: nextW,
        height: nextH,
        scaleFactor: nextScale,
      };
      bounds = computeSafeRoamBounds(nextW, nextH);
      for (const actor of actors.values()) {
        actor.x = clamp(actor.x, bounds.minX, bounds.maxX);
        actor.y = clamp(actor.y, bounds.minY, bounds.maxY);
        actor.targetX = clamp(actor.targetX, bounds.minX, bounds.maxX);
        actor.targetY = clamp(actor.targetY, bounds.minY, bounds.maxY);
        updateHitBox(actor);
      }
      return true;
    },

    syncActors(specs) {
      const nextIds = new Set<string>();
      const nextOrder: string[] = [];
      let changed = false;

      for (let i = 0; i < specs.length; i += 1) {
        const spec = specs[i]!;
        if (nextIds.has(spec.commodoreId)) continue;
        nextIds.add(spec.commodoreId);
        nextOrder.push(spec.commodoreId);

        const existing = actors.get(spec.commodoreId);
        if (!existing) {
          const spawn = computeSpawnPosition(spec.commodoreId, i, specs.length);
          const reactionTimers = createActorReactionTimers();
          const created: InternalActorState = {
            spec,
            x: spawn.x,
            y: spawn.y,
            targetX: spawn.x,
            targetY: spawn.y,
            yaw: 0,
            targetYaw: 0,
            moving: false,
            moveSpeed: 0,
            liftY: 0,
            jumpVel: 0,
            hopBoost: 0,
            phaseSec: 0,
            phaseOffset: (hashSeed(spec.commodoreId) % 100) * 0.05,
            settleTimer: 0,
            reactionTimers,
            hitX: spawn.x,
            hitY: spawn.y,
            hitRadius: bounds.hitRadiusPx,
            presentation: evaluatePresentation(spec, false, 0, reactionTimers),
          };
          updateHitBox(created);
          actors.set(spec.commodoreId, created);
          changed = true;
        } else {
          const prev = existing.spec;
          const visualChanged =
            prev.name !== spec.name
            || prev.role !== spec.role
            || prev.baseId !== spec.baseId
            || prev.shape !== spec.shape
            || prev.tone !== spec.tone
            || prev.quaker !== spec.quaker
            || prev.hat !== spec.hat
            || prev.state !== spec.state
            || prev.activity !== spec.activity
            || prev.workStep !== spec.workStep
            || prev.askCount !== spec.askCount
            || prev.needsAttention !== spec.needsAttention
            || prev.connectionId !== spec.connectionId;
          if (visualChanged) {
            const transitionReaction = resolveActorStateTransitionReaction(prev, spec);
            existing.spec = spec;
            if (transitionReaction) {
              if (transitionReaction.hopBoost > 0 && !existing.moving && existing.hopBoost <= 0) {
                existing.phaseSec = 0;
              }
              existing.hopBoost = Math.max(existing.hopBoost, transitionReaction.hopBoost);
              if (transitionReaction.kind === "emote") {
                triggerActorEmoteTimers(existing.reactionTimers, transitionReaction.emote, transitionReaction.durationSec);
              } else if (transitionReaction.kind === "surprised") {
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
        }
      }

      for (const existingId of [...actors.keys()]) {
        if (!nextIds.has(existingId)) {
          actors.delete(existingId);
          if (selectedCommodoreId === existingId) selectedCommodoreId = null;
          if (hoveredCommodoreId === existingId) hoveredCommodoreId = null;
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

    setSelectedCommodore(commodoreId) {
      const normalized = commodoreId !== null && actors.has(commodoreId) ? commodoreId : null;
      if (selectedCommodoreId === normalized) return false;
      const prevId = selectedCommodoreId;
      selectedCommodoreId = normalized;

      if (prevId) {
        const prevActor = actors.get(prevId);
        if (prevActor) {
          if (!prevActor.moving) {
            prevActor.reactionTimers = createActorReactionTimers();
            prevActor.hopBoost = 0;
            syncLift(prevActor);
            prevActor.settleTimer = Math.max(prevActor.settleTimer, settleDur);
          }
          syncPresentation(prevActor);
        }
      }

      if (normalized) {
        const actor = actors.get(normalized);
        if (actor) {
          // 선택된 사령관은 즉시 걸음을 멈추고 공용 인사 이모트 프리셋(`greet`)을 재생한다.
          actor.moving = false;
          actor.moveSpeed = 0;
          actor.targetX = actor.x;
          actor.targetY = actor.y;
          actor.targetYaw = 0;
          const preset = resolveActorEmotePreset("greet");
          if (actor.hopBoost <= 0) {
            actor.phaseSec = 0;
          }
          actor.hopBoost = Math.max(actor.hopBoost, preset.hopBoost);
          triggerActorEmoteTimers(actor.reactionTimers, preset.kind, preset.durationSec);
          syncLift(actor);
          syncPresentation(actor);
        }
      }
      return true;
    },

    setHoveredCommodore(commodoreId) {
      const normalized = commodoreId !== null && actors.has(commodoreId) ? commodoreId : null;
      if (hoveredCommodoreId === normalized) return false;
      hoveredCommodoreId = normalized;
      return true;
    },

    startRoamCycle() {
      if (actors.size === 0) return false;
      const plannedTargets: { readonly x: number; readonly y: number }[] = [];
      for (const actor of actors.values()) {
        if (actor.spec.commodoreId === selectedCommodoreId) {
          plannedTargets.push({ x: actor.x, y: actor.y });
        }
      }

      let startedAny = false;
      for (const id of actorOrder) {
        const actor = actors.get(id);
        if (!actor) continue;
        if (actor.spec.commodoreId === selectedCommodoreId) continue;

        const target = pickRoamWaypoint(actor, plannedTargets);
        plannedTargets.push(target);
        const dist = Math.hypot(target.x - actor.x, target.y - actor.y);
        if (dist <= ARRIVAL_EPSILON_PX) continue;

        actor.targetX = target.x;
        actor.targetY = target.y;
        actor.moving = true;
        actor.settleTimer = 0;
        actor.reactionTimers = createActorReactionTimers();
        actor.hopBoost = 0;
        syncLift(actor);
        syncPresentation(actor);
        startedAny = true;
      }
      return startedAny;
    },

    stopAllMovement() {
      let changed = false;
      for (const actor of actors.values()) {
        if (
          actor.moving
          || actor.settleTimer > 0
          || actor.hopBoost > 0
          || hasActiveActorReactionTimers(actor.reactionTimers)
          || actor.liftY !== 0
          || actor.jumpVel !== 0
          || Math.abs(normalizeAngle(actor.yaw)) > YAW_EPSILON_RAD
        ) {
          actor.moving = false;
          actor.moveSpeed = 0;
          actor.targetX = actor.x;
          actor.targetY = actor.y;
          actor.targetYaw = 0;
          actor.yaw = 0;
          actor.hopBoost = 0;
          actor.liftY = 0;
          actor.jumpVel = 0;
          actor.settleTimer = 0;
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

      let anyChanged = false;
      const list = actorOrder
        .map((id) => actors.get(id))
        .filter((a): a is InternalActorState => a !== undefined);

      // 1. 이동 및 공용 연출 타이머·리프트 곡선 갱신
      for (let i = 0; i < list.length; i += 1) {
        const actor = list[i]!;
        let actorChanged = false;
        const hadMotionOrHop = actor.moving || actor.hopBoost > 0;

        if (actor.moving) {
          const dx = actor.targetX - actor.x;
          const dy = actor.targetY - actor.y;
          const dist = Math.hypot(dx, dy);

          if (dist <= ARRIVAL_EPSILON_PX) {
            actor.x = clamp(actor.targetX, bounds.minX, bounds.maxX);
            actor.y = clamp(actor.targetY, bounds.minY, bounds.maxY);
            actor.moving = false;
            actor.moveSpeed = 0;
            actor.targetYaw = 0;
            actor.settleTimer = settleDur;
            updateHitBox(actor);
            actorChanged = true;
          } else {
            // 목표 근처에서 부드럽게 감속
            const easeSpeed = dist < 44 ? walkSpeed * (0.38 + 0.62 * (dist / 44)) : walkSpeed;
            const stepDist = Math.min(dist, easeSpeed * dt);
            const vx = (dx / dist) * stepDist;
            const vy = (dy / dist) * stepDist;
            actor.x = clamp(actor.x + vx, bounds.minX, bounds.maxX);
            actor.y = clamp(actor.y + vy, bounds.minY, bounds.maxY);
            actor.moveSpeed = (stepDist / Math.max(dt, 0.001)) / 36;
            // 수평 이동 방향에 따라 자연스럽게 고개를 돌린다(정면 기준 ±52° 범위 유지해 얼굴 표정이 늘 잘 보임)
            const dirX = dx / dist;
            actor.targetYaw = clamp(dirX * 0.92, -0.95, 0.95);
            actor.yaw = stepAngle(actor.yaw, actor.targetYaw, dt * 6.5);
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

        const reactionTicked = advanceActorReactionTimers(actor.reactionTimers, dt);
        if (reactionTicked) {
          actorChanged = true;
        }

        if (
          !actor.moving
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

      // 2. 이동 중인 사령관끼리 겹치지 않도록 소프트 분리
      const minSep = bounds.actorSizePx * 0.96;
      for (let i = 0; i < list.length; i += 1) {
        const a = list[i]!;
        if (!a.moving) continue;
        for (let j = 0; j < list.length; j += 1) {
          if (i === j) continue;
          const b = list[j]!;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 0.01 && dist < minSep) {
            const push = ((minSep - dist) / minSep) * 48 * dt;
            a.x = clamp(a.x + (dx / dist) * push, bounds.minX, bounds.maxX);
            a.y = clamp(a.y + (dy / dist) * push, bounds.minY, bounds.maxY);
            updateHitBox(a);
            anyChanged = true;
          }
        }
      }

      return anyChanged;
    },

    needsAnimationFrame() {
      for (const actor of actors.values()) {
        if (actor.moving) return true;
        if (hasActiveActorReactionTimers(actor.reactionTimers)) return true;
        if (actor.hopBoost > 0) return true;
        if (actor.settleTimer > 0) return true;
        if (Math.abs(normalizeAngle(actor.targetYaw - actor.yaw)) > YAW_EPSILON_RAD) return true;
      }
      return false;
    },

    nextRestDelayMs() {
      let roamEligible = 0;
      for (const actor of actors.values()) {
        if (actor.spec.commodoreId !== selectedCommodoreId) roamEligible += 1;
      }
      if (roamEligible === 0) return null;
      return Math.round(restMinMs + rand() * (restMaxMs - restMinMs));
    },

    hitTest(clientX, clientY) {
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || actors.size === 0) return null;
      // 화면 아래쪽(y가 클수록 전경) 캐릭터를 우선 히트 판정한다.
      const sorted = actorOrder
        .map((id) => actors.get(id))
        .filter((a): a is InternalActorState => a !== undefined)
        .sort((a, b) => b.y - a.y);

      for (let i = 0; i < sorted.length; i += 1) {
        const actor = sorted[i]!;
        const dist = Math.hypot(clientX - actor.hitX, clientY - actor.hitY);
        if (dist <= actor.hitRadius) {
          return toPoseState(actor);
        }
      }
      return null;
    },

    getSelectionPayload(commodoreId) {
      const actor = actors.get(commodoreId);
      if (!actor) return null;
      const pose = toPoseState(actor);
      return {
        commodoreId: actor.spec.commodoreId,
        anchor: pose.anchor,
        displayLabel: actor.spec.name,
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
      return selectedCommodoreId;
    },

    getHoveredCommodoreId() {
      return hoveredCommodoreId;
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
