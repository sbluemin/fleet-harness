/**
 * 눈썰매 도전 한 판의 시작·재시작·끝. 단계 고르기, 진행 표시, 결과와 기록은 공용 도전 틀이 맡는다.
 */

import {
  pickActivityText, type WorldActivityActionContext, type WorldChallengeDefinition, type WorldChallengeProgress,
  type WorldRideHandle, type WorldRidePose,
} from "../activity-contract.js";
import { CHALLENGE_COPY, CHALLENGE_FAIL_COPY, challengeBanner } from "./challenge-copy.js";
import { CHALLENGE_FINISH_S, type SledTier } from "./challenge-course.js";
import { CRASH_BRAKE, createChallengeSimulation, type ChallengeFailReason, type ChallengeResult, type ChallengeState } from "./challenge-sim.js";
import type { ChallengeVisual } from "./challenge-stage.js";
import { formatRunDuration } from "./sled-copy.js";
import { sampleDownhillTrailPoint, toWorldAlpine } from "./sled-courses.js";

export const CHALLENGE_RIDE_ID = "alpine-sled:challenge";
/** 넘어진 장면을 보여 준 뒤 Space를 받는다. 달리며 누르던 Space가 바로 먹지 않게 한다. */
const RETRY_AFTER_SEC = 0.55;
const CLEAR_RESULT_SEC = 1.5;
/** 이때까지 Space를 누르지 않으면 결과 화면을 연다. */
const FAIL_RESULT_SEC = 2.6;
/** 눈사태가 이만큼 다가오면 진행 표시의 문구를 바꿔 알린다. */
const CLOSE_CALL_M = 8;
const LOOK_BACK_ID = "alpine-sled:look-back";
/** 돌아보는 카메라와 썰매 사이의 거리(m). */
const LOOK_BACK_M = 6.4;
const LOOK_BACK_SEC = 1.55;

export const challengeVisual: ChallengeVisual = { sim: null, pose: null, lookingBack: false };

export interface ChallengeRunHooks {
  readonly isReducedMotion: () => boolean;
  readonly burst: (x: number, y: number, z: number, colorHex: number, count: number) => void;
  readonly cheer: () => void;
}

function progressOf(state: ChallengeState): WorldChallengeProgress {
  const { course } = state;
  const missed = state.gateState.includes(-1) || state.starState.includes(-1) || state.hearts < course.hearts;
  return {
    goal: state.gap < CLOSE_CALL_M ? CHALLENGE_COPY.close : undefined,
    timeLeft: course.avalanche ? undefined : course.timeLimitSec - state.elapsedSec,
    // 눈사태에 잡히거나 시간이 다 되면 남은 목숨도 함께 잃는다.
    lives: { left: state.phase === "failed" ? 0 : Math.max(0, state.hearts), max: course.hearts },
    count: course.gates.length > 0
      ? { value: state.gatesPassed, max: course.gates.length, label: CHALLENGE_COPY.gates }
      : { value: state.stars, max: course.stars.length, label: CHALLENGE_COPY.stars },
    distance: Math.max(0, state.s - CHALLENGE_FINISH_S),
    perfect: course.tier === 3 ? undefined : !missed,
  };
}

function report(result: ChallengeResult, ctx: WorldActivityActionContext): void {
  const { tier, cleared, perfect, elapsedSec, collected, total, reason } = result;
  ctx.challenge.finish({
    success: cleared,
    perfect: perfect && tier < 3,
    stats: [
      ...(reason ? [{ label: CHALLENGE_COPY.reason, value: pickActivityText(CHALLENGE_FAIL_COPY[reason], ctx.locale) }] : []),
      { label: CHALLENGE_COPY.time, value: formatRunDuration(elapsedSec) },
      { label: tier === 1 ? CHALLENGE_COPY.gates : CHALLENGE_COPY.stars, value: `${collected} / ${total}` },
    ],
  });
}

function startChallenge(tier: SledTier, ctx: WorldActivityActionContext, hooks: ChallengeRunHooks): boolean {
  let sim = createChallengeSimulation(tier);
  let reason: ChallengeFailReason | null = null;
  let count = 3;
  let result: ChallengeResult | null = null;
  let shown = false;
  let lookingBack = false;

  /** 앞에서 돌아본다: 출발을 세는 동안에는 무엇이 쫓아오는지, 잡혔을 때는 눈에 파묻히는 모습을 보여 준다. */
  function lookBack(pose: WorldRidePose): void {
    const { course, phase, phaseSec } = sim.state;
    const on = course.avalanche !== null && !hooks.isReducedMotion()
      && ((phase === "countdown" && phaseSec < LOOK_BACK_SEC) || (phase === "failed" && reason === "avalanche"));
    if (on === lookingBack) return;
    lookingBack = challengeVisual.lookingBack = on;
    if (!on) return ctx.setCameraOverride(null);
    // 넘어진 뒤에도 조금 미끄러지므로 멈출 자리를 기준으로, 굽은 산길을 따라 카메라를 놓는다.
    const rest = sim.state.s - (phase === "failed" ? pose.speed ** 2 / (2 * CRASH_BRAKE) : 0);
    const eye = sampleDownhillTrailPoint(rest - LOOK_BACK_M, 0.9);
    const aim = sampleDownhillTrailPoint(rest + 5, 0);
    const from = toWorldAlpine(eye.lx, eye.lz);
    const to = toWorldAlpine(aim.lx, aim.lz);
    ctx.setCameraOverride({
      id: LOOK_BACK_ID,
      posX: from.x, posY: eye.y + 2.1, posZ: from.z,
      lookAtX: to.x, lookAtY: aim.y + 2.1, lookAtZ: to.z,
      fov: 58,
    });
  }

  function restart(): void {
    sim = createChallengeSimulation(tier);
    reason = null;
    count = 3;
    result = null;
    shown = false;
    challengeVisual.sim = sim;
    // 넘어진 자리의 카메라를 거둬 새 출발선에서 다시 돌아보게 한다.
    if (lookingBack) ctx.setCameraOverride(null);
    lookingBack = challengeVisual.lookingBack = false;
    ctx.playSfx("select");
  }

  const ride: WorldRideHandle = {
    id: CHALLENGE_RIDE_ID,
    bannerLabel: CHALLENGE_COPY.riding,
    getBannerText: () => challengeBanner(sim.state, reason, count),
    step(input, env) {
      if (!shown && sim.state.phase === "failed" && input.actionEdge && sim.state.phaseSec > RETRY_AFTER_SEC) restart();
      const pose = sim.step(input, env.getGroundHeight, hooks.isReducedMotion());
      const { events, state } = sim;
      challengeVisual.sim = sim;
      challengeVisual.pose = pose;
      if (events.countdown !== null) {
        count = events.countdown;
        ctx.playSfx(count === 0 ? "sparkle" : "select");
        if (count === 0) ctx.pushToast(CHALLENGE_COPY.go);
      }
      if (events.hopped || events.launched) ctx.playSfx("pop");
      if (events.gatePassed !== null || events.star !== null) {
        ctx.playSfx("chime");
        hooks.burst(pose.x, pose.y + 0.8, pose.z, events.star !== null ? 0xffd166 : 0x7fd4ff, events.star !== null ? 14 : 7);
      }
      if (events.hit !== null || events.gateMissed !== null) ctx.playSfx("splash");
      if (events.result) {
        result = events.result;
        reason = result.reason;
        if (result.cleared) {
          ctx.playSfx("cheer");
          hooks.cheer();
          hooks.burst(pose.x, pose.y + 1, pose.z, 0xf7c52b, 22);
        } else if (reason) ctx.pushToast(CHALLENGE_FAIL_COPY[reason]);
      }
      lookBack(pose);
      // 결과가 난 뒤에도 한 번 더 알려 마지막 목숨까지 비운다.
      if (!shown) ctx.challenge.progress(progressOf(state));
      if (result && !shown && state.phaseSec >= (result.cleared ? CLEAR_RESULT_SEC : FAIL_RESULT_SEC)) {
        shown = true;
        report(result, ctx);
      }
      return pose;
    },
    onDismount() {
      if (lookingBack) ctx.setCameraOverride(null);
      challengeVisual.lookingBack = false;
      if (challengeVisual.sim === sim) challengeVisual.sim = challengeVisual.pose = null;
      const at = sampleDownhillTrailPoint(sim.state.s, 0);
      const world = toWorldAlpine(at.lx, at.lz);
      return { x: world.x, z: world.z, yaw: at.yaw };
    },
  };
  // 이전 판의 하차 처리가 끝난 뒤에 새 판을 무대에 올린다.
  const started = ctx.startRide(ride);
  if (started) challengeVisual.sim = sim;
  return started;
}

export function createSledChallenge(hooks: ChallengeRunHooks): WorldChallengeDefinition {
  return {
    name: CHALLENGE_COPY.name,
    icon: "snow",
    controls: CHALLENGE_COPY.controls,
    tiers: [
      { goal: CHALLENGE_COPY.goal1, perfect: CHALLENGE_COPY.perfect1 },
      { goal: CHALLENGE_COPY.goal2, perfect: CHALLENGE_COPY.perfect2 },
      { goal: CHALLENGE_COPY.goal3, atmosphere: { time: "night", weather: "snow", fog: 0.1 } },
    ],
    start: (tier, ctx) => startChallenge(tier, ctx, hooks),
  };
}
