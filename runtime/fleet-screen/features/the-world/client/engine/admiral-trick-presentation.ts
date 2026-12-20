import {
  WORLD_ADMIRAL_IDLE_TRICKS,
  WORLD_ADMIRAL_IDLE_TRICK_DELAY_MS,
  type WorldAdmiralIdleTrick,
  type WorldAdmiralStarState,
  type WorldAdmiralTrail,
  type WorldAdmiralTrickStatus,
} from "../../shared/world-types.js";
import type { MongleActorRig, WorldAnimMode, WorldExpression } from "./mongle-actor-rig.js";

/**
 * 단일 제독(`playerRig`) 5초 유휴 대기 트릭 스케줄러 및 리그 프레젠테이션 헬퍼.
 *
 * - 이동·점프·비행·클릭 이동·이모트 종료 후 `WORLD_ADMIRAL_IDLE_TRICK_DELAY_MS`(5,000ms) 유휴 시
 *   공용 5종 트릭(`tumble` | `spin` | `barrel_roll` | `star_hop` | `wave`)을 순환 재생한다.
 * - 사용자 입력 시 즉시 트릭을 중단하고 조작을 우선하며, 4상태 오라·배지는 별도로 중첩 유지된다.
 * - PR #3642 직결 대비: `applyPlayerAdmiralRigPresentation` 단일 진입점만 PR #3642의
 *   `WorldAnimMode` 5종 트릭 및 `rig.update({ admiralStarState, admiralTrail })`로 교체하면 된다.
 */

export const ADMIRAL_TRICK_DURATIONS_SEC: Readonly<Record<WorldAdmiralIdleTrick, number>> = {
  tumble: 1.45,
  spin: 1.4,
  barrel_roll: 1.35,
  star_hop: 1.5,
  wave: 1.75,
};

export interface AdmiralIdleTrickStepInput {
  readonly dtSec: number;
  readonly enabled: boolean;
  readonly suppressed: boolean;
  readonly userControlActive: boolean;
  readonly reducedMotion: boolean;
}

export interface AdmiralIdleTrickScheduler {
  step(input: AdmiralIdleTrickStepInput): boolean;
  triggerManual(trick: WorldAdmiralIdleTrick, allowed: boolean): boolean;
  interruptForUserControl(): boolean;
  resetIdleTimer(): void;
  getActiveTrick(): WorldAdmiralIdleTrick | null;
  getTrickProgress01(): number;
  getStatus(): WorldAdmiralTrickStatus;
}

export function createAdmiralIdleTrickScheduler(): AdmiralIdleTrickScheduler {
  let idleElapsedMs = 0;
  let activeTrick: WorldAdmiralIdleTrick | null = null;
  let trickElapsedSec = 0;
  let trickDurationSec = 0;
  let trickCursor = 0;
  let controlPriorityActive = false;
  let lastReportedTrick: WorldAdmiralIdleTrick | null = null;
  let lastReportedControlPriority = false;

  const statusScratch: {
    activeTrick: WorldAdmiralIdleTrick | null;
    controlPriorityActive: boolean;
  } = {
    activeTrick: null,
    controlPriorityActive: false,
  };

  function hasStatusChanged(): boolean {
    if (
      activeTrick !== lastReportedTrick
      || controlPriorityActive !== lastReportedControlPriority
    ) {
      lastReportedTrick = activeTrick;
      lastReportedControlPriority = controlPriorityActive;
      statusScratch.activeTrick = activeTrick;
      statusScratch.controlPriorityActive = controlPriorityActive;
      return true;
    }
    return false;
  }

  function startTrick(trick: WorldAdmiralIdleTrick): void {
    activeTrick = trick;
    trickElapsedSec = 0;
    trickDurationSec = ADMIRAL_TRICK_DURATIONS_SEC[trick];
    idleElapsedMs = 0;
  }

  return {
    step(input) {
      if (!input.enabled || input.suppressed) {
        activeTrick = null;
        trickElapsedSec = 0;
        trickDurationSec = 0;
        idleElapsedMs = 0;
        controlPriorityActive = input.enabled && input.userControlActive;
        return hasStatusChanged();
      }

      if (input.userControlActive) {
        activeTrick = null;
        trickElapsedSec = 0;
        trickDurationSec = 0;
        idleElapsedMs = 0;
        controlPriorityActive = true;
        return hasStatusChanged();
      }

      controlPriorityActive = false;

      if (activeTrick !== null) {
        trickElapsedSec += input.dtSec;
        if (trickElapsedSec >= trickDurationSec) {
          activeTrick = null;
          trickElapsedSec = 0;
          trickDurationSec = 0;
          idleElapsedMs = 0;
        }
        return hasStatusChanged();
      }

      if (input.reducedMotion) {
        idleElapsedMs = 0;
        return hasStatusChanged();
      }

      idleElapsedMs += input.dtSec * 1000;
      if (idleElapsedMs >= WORLD_ADMIRAL_IDLE_TRICK_DELAY_MS) {
        const nextTrick = WORLD_ADMIRAL_IDLE_TRICKS[trickCursor % WORLD_ADMIRAL_IDLE_TRICKS.length]!;
        trickCursor = (trickCursor + 1) % WORLD_ADMIRAL_IDLE_TRICKS.length;
        startTrick(nextTrick);
      }

      return hasStatusChanged();
    },

    triggerManual(trick, allowed) {
      if (!allowed) return false;
      startTrick(trick);
      controlPriorityActive = false;
      hasStatusChanged();
      return true;
    },

    interruptForUserControl() {
      activeTrick = null;
      trickElapsedSec = 0;
      trickDurationSec = 0;
      idleElapsedMs = 0;
      controlPriorityActive = true;
      return hasStatusChanged();
    },

    resetIdleTimer() {
      idleElapsedMs = 0;
    },

    getActiveTrick() {
      return activeTrick;
    },

    getTrickProgress01() {
      if (activeTrick === null || trickDurationSec <= 0) return 0;
      return Math.max(0, Math.min(1, trickElapsedSec / trickDurationSec));
    },

    getStatus() {
      statusScratch.activeTrick = activeTrick;
      statusScratch.controlPriorityActive = controlPriorityActive;
      return statusScratch;
    },
  };
}

export interface MutablePlayerAdmiralPose {
  liftY: number;
  yaw: number;
  worldAnim: WorldAnimMode;
  expression: WorldExpression;
  animPhase: number;
  blush: number;
  hatBounce: number;
  flightRoll: number;
  flightPitch: number;
  needsAttention: boolean;
}

/**
 * PR #3642 직결 단일 봉합점:
 * 현재 `mongle-actor-rig.ts`의 `updatePose` 입력에 5종 대기 트릭과 4상태 제독 표현을 투영한다.
 * PR #3642 병합 직후 이 함수 본문만 `rig.update({ admiralStarState, admiralTrail })` 및
 * 공용 `WorldAnimMode` 5종 트릭으로 교체하면 된다.
 */
export function applyPlayerAdmiralRigPresentation(
  _rig: MongleActorRig,
  pose: MutablePlayerAdmiralPose,
  starState: WorldAdmiralStarState,
  activeTrick: WorldAdmiralIdleTrick | null,
  trickProgress01: number,
  _trail: WorldAdmiralTrail,
  userControlActive: boolean,
): void {
  // 사용자 직접 조작(이동·점프·비행·이모트)이 우선할 때는 포즈를 덮어쓰지 않는다.
  if (userControlActive) {
    return;
  }

  if (activeTrick !== null) {
    const p = Math.max(0, Math.min(1, trickProgress01));
    const arc = Math.sin(p * Math.PI);
    switch (activeTrick) {
      case "tumble": {
        pose.worldAnim = "spin";
        pose.expression = "happy";
        pose.animPhase = p;
        pose.liftY += arc * 0.42;
        pose.flightPitch += p * Math.PI * 2;
        pose.hatBounce = Math.max(pose.hatBounce, arc * 0.14);
        pose.blush = Math.max(pose.blush, 0.62);
        break;
      }
      case "spin": {
        pose.worldAnim = "twirl";
        pose.expression = "happy";
        pose.animPhase = p;
        pose.liftY += arc * 0.34;
        pose.yaw += p * Math.PI * 2;
        pose.hatBounce = Math.max(pose.hatBounce, arc * 0.12);
        pose.blush = Math.max(pose.blush, 0.72);
        break;
      }
      case "barrel_roll": {
        pose.worldAnim = "jump";
        pose.expression = "happy";
        pose.animPhase = p;
        pose.liftY += arc * 0.46;
        pose.flightRoll += p * Math.PI * 2;
        pose.hatBounce = Math.max(pose.hatBounce, arc * 0.15);
        pose.blush = Math.max(pose.blush, 0.68);
        break;
      }
      case "star_hop": {
        const doubleHop = Math.abs(Math.sin(p * Math.PI * 2));
        pose.worldAnim = "cheer";
        pose.expression = "happy";
        pose.animPhase = p;
        pose.liftY += doubleHop * 0.48;
        pose.hatBounce = Math.max(pose.hatBounce, doubleHop * 0.16);
        pose.blush = Math.max(pose.blush, 0.78);
        break;
      }
      case "wave": {
        pose.worldAnim = "wave";
        pose.expression = "happy";
        pose.animPhase = p;
        pose.blush = Math.max(pose.blush, 0.65);
        break;
      }
    }
    return;
  }

  // 트릭이 없는 유휴 상태에서는 4상태 표정만 은은하게 반영한다.
  if (pose.worldAnim === "idle") {
    if (starState === "working") {
      pose.expression = "focused";
    } else if (starState === "complete") {
      pose.expression = "happy";
      pose.blush = Math.max(pose.blush, 0.32);
    } else if (starState === "attention") {
      pose.expression = "surprised";
      pose.blush = Math.max(pose.blush, 0.25);
    }
  }
}
