import type { MongleActivity } from "@fleet-console/protocol/features/workspace/shared/avatars";

import {
  WORLD_ADMIRAL_IDLE_TRICKS,
  WORLD_ADMIRAL_IDLE_TRICK_DELAY_MS,
  type WorldAdmiralIdleTrick,
  type WorldAdmiralStarState,
  type WorldAdmiralTrail,
  type WorldAdmiralTrickStatus,
} from "../../shared/world-types.js";
import {
  actorLeisurePreset,
  resolveActorPresentationInto,
  type AdmiralTrick,
  type MutableActorPresentation,
} from "../../../character/motion/actor-presentation-policy.js";
import type { MongleActorRig } from "../../../character/actor/mongle-actor-rig.js";
import type { WorldAnimMode, WorldExpression } from "../../../character/motion/actor-motion.js";

/**
 * 단일 제독(`playerRig`) 5초 유휴 대기 트릭 스케줄러 및 공용 3D 리그 직결 헬퍼.
 *
 * - 이동·점프·비행·클릭 이동·이모트 종료 후 `WORLD_ADMIRAL_IDLE_TRICK_DELAY_MS`(5,000ms) 유휴 시
 *   데스크톱 컴패니언(PR #3642)과 공유하는 5종 트릭(`tumble` | `spin` | `barrel_roll` | `star_hop` | `wave`)을 순환 재생한다.
 * - 각 트릭의 지속 시간과 4상태 표정·트릭 포즈는 `actor-presentation-policy.ts`의 `actorLeisurePreset` ·
 *   `resolveActorPresentationInto`와 `mongle-actor-rig.ts`의 `admiralStarState` · `admiralTrail` · `WorldAnimMode`를 단일 원천으로 직결한다.
 * - 사용자 직접 조작(이동·점프·비행·이모트) 입력 시 즉시 트릭을 중단하고 조작을 우선하며,
 *   4상태 별빛 후광(`uAdmiralState`)·오라 링·배지는 그대로 중첩 유지된다.
 */

function resolveSharedTrickDurationSec(trick: AdmiralTrick): number {
  return actorLeisurePreset(trick, true)?.durationSec ?? 1.2;
}

export const ADMIRAL_TRICK_DURATIONS_SEC: Readonly<Record<WorldAdmiralIdleTrick, number>> = {
  tumble: resolveSharedTrickDurationSec("tumble"),
  spin: resolveSharedTrickDurationSec("spin"),
  barrel_roll: resolveSharedTrickDurationSec("barrel_roll"),
  star_hop: resolveSharedTrickDurationSec("star_hop"),
  wave: resolveSharedTrickDurationSec("wave"),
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
  getTrickElapsedSec(): number;
  getTrickRemainingSec(): number;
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
    trickDurationSec = resolveSharedTrickDurationSec(trick);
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

    getTrickElapsedSec() {
      return activeTrick === null ? 0 : Math.max(0, trickElapsedSec);
    },

    getTrickRemainingSec() {
      if (activeTrick === null || trickDurationSec <= 0) return 0;
      return Math.max(0, trickDurationSec - trickElapsedSec);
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
  activity: MongleActivity | null;
  worldAnim: WorldAnimMode;
  expression: WorldExpression;
  animPhase: number;
  blush: number;
  hatBounce: number;
  flightRoll: number;
  flightPitch: number;
  needsAttention: boolean;
  isSelected: boolean;
  admiralStarState?: WorldAdmiralStarState | undefined;
  admiralTrail?: WorldAdmiralTrail | undefined;
}

const sharedPresentationScratch: MutableActorPresentation = {
  worldAnim: "idle",
  expression: "normal",
  animPhase: 0,
  blush: 0,
  working: false,
  attentionBeckon: false,
};

/**
 * PR #3642 공용 3D 리그(`mongle-actor-rig.ts`) · 정책(`actor-presentation-policy.ts`) 직결 진입점.
 *
 * - `admiralStarState` · `admiralTrail`을 항상 `pose`에 실어 `uAdmiralState`(0..3)·`uTrail` 4상태 후광을
 *   직접 조작(이동·이모트) 중에도 중첩 유지한다.
 * - 사용자 직접 조작 중에는 이동/이모트 포즈를 덮어쓰지 않고 즉시 우선한다.
 * - 유휴 시에는 `resolveActorPresentationInto({ admiralStarState })`로 4상태 표정·블러시와
 *   공용 5종 `WorldAnimMode` 트릭(`tumble`/`spin`/`barrel_roll`/`star_hop`/`wave`)을 단일 원천으로 반영한다.
 */
export function applyPlayerAdmiralRigPresentation(
  _rig: MongleActorRig,
  pose: MutablePlayerAdmiralPose,
  starState: WorldAdmiralStarState,
  activeTrick: WorldAdmiralIdleTrick | null,
  trickElapsedSec: number,
  trickRemainingSec: number,
  trail: WorldAdmiralTrail,
  userControlActive: boolean,
  activity: MongleActivity | null | undefined = null,
): void {
  // 4상태 후광(`uAdmiralState`)과 궤적(`uTrail`)은 조작 중에도 중첩 유지한다.
  pose.admiralStarState = starState;
  pose.admiralTrail = trail;
  pose.needsAttention = starState === "attention";

  // 사용자 직접 조작(이동·점프·비행·이모트)이 우선할 때는 이동/이모트 포즈를 덮어쓰지 않는다.
  if (userControlActive) {
    return;
  }

  // 비유휴(모닥불 착석·낚시 등 특수 포즈) 상태에서는 공용 유휴 포즈로 덮어쓰지 않는다.
  if (pose.worldAnim !== "idle") {
    return;
  }

  const pres = resolveActorPresentationInto(
    {
      admiralStarState: starState,
      state: "idle",
      activity,
      moving: false,
      focused: pose.isSelected,
      emoteKind: activeTrick,
      emoteElapsedSec: trickElapsedSec,
      emoteRemainingSec: trickRemainingSec,
    },
    sharedPresentationScratch,
  );

  pose.worldAnim = pres.worldAnim;
  if (starState === "working") pose.activity = activity ?? null;
  pose.expression = pres.expression;
  pose.animPhase = pres.animPhase;
  pose.blush = Math.max(pose.blush, pres.blush);
}
