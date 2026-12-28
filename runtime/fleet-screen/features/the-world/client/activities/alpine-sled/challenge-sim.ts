/**
 * 눈썰매 도전 주행(three 없음). 같은 입력이면 같은 결과가 나오도록 난수를 쓰지 않는다.
 *
 * 속도는 경사가 아니라 단계별 순항 속도로 정한다. 부딪히면 속도와 목숨을 잃고, 3단계에서는 그만큼
 * 눈사태가 따라붙는다.
 */

import type { WorldRideInput, WorldRidePose } from "../activity-contract.js";
import {
  CHALLENGE_COURSES,
  CHALLENGE_FINISH_S,
  CHALLENGE_START_S,
  GATE_HALF_WIDTH,
  type ChallengeCourse,
  type HazardKind,
  type SledTier,
} from "./challenge-course.js";
import { SLED_SEAT_HEIGHT_OFFSET, sampleDownhillTrailPoint, sampleTrailCorridor, toWorldAlpine } from "./sled-courses.js";

export type ChallengePhase = "countdown" | "running" | "failed" | "cleared";
export type ChallengeFailReason = "hearts" | "time" | "avalanche";

export interface ChallengeResult {
  readonly tier: SledTier;
  readonly cleared: boolean;
  readonly perfect: boolean;
  readonly reason: ChallengeFailReason | null;
  readonly elapsedSec: number;
  readonly hearts: number;
  readonly collected: number;
  readonly total: number;
  readonly progress: number;
}

export interface ChallengeEvents {
  /** 카운트다운 숫자가 바뀐 순간(3·2·1, 출발은 0). */
  countdown: number | null;
  gatePassed: number | null;
  gateMissed: number | null;
  star: number | null;
  hit: HazardKind | null;
  hopped: boolean;
  launched: boolean;
  landed: boolean;
  corniceFell: number | null;
  result: ChallengeResult | null;
}

export interface ChallengeState {
  readonly course: ChallengeCourse;
  phase: ChallengePhase;
  phaseSec: number;
  elapsedSec: number;
  s: number;
  lateral: number;
  lateralVel: number;
  speed: number;
  hopY: number;
  hearts: number;
  gatesPassed: number;
  stars: number;
  /** 눈사태와의 거리(m). 쫓기지 않으면 Infinity. */
  gap: number;
  spinSec: number;
  graceSec: number;
  onIce: boolean;
  gust: number;
  braking: boolean;
  readonly gateState: Int8Array;
  readonly starState: Int8Array;
  /** 눈처마가 떨어지기 시작한 뒤 흐른 시간. 음수면 아직. */
  readonly corniceSec: Float32Array;
}

export interface ChallengeSimulation {
  readonly state: ChallengeState;
  readonly events: ChallengeEvents;
  step(input: WorldRideInput, groundHeight: (x: number, z: number) => number, reducedMotion: boolean): WorldRidePose;
}

/** 실패한 뒤 미끄러지며 멈추는 감속(m/s²). */
export const CRASH_BRAKE = 16;
export const COUNTDOWN_SEC = 2.4;
/** 눈처마가 떨어지는 데 걸리는 시간. 그림자가 보인 뒤 이만큼 여유가 있다. */
export const CORNICE_FALL_SEC = 0.75;
const CORNICE_LEAD_SEC = 1.75;
const SNOWBALL_TRIGGER = 44;
const SNOWBALL_CROSS_SEC = 2.7;
const HOP_IMPULSE = 5;
const RAMP_IMPULSE = 7;
const HOP_GRAVITY = 15.5;
const LATERAL_ACCEL = 30;
const LATERAL_DAMPING = 5.4;
const MAX_LATERAL_SPEED = 6.4;
const SLED_RADIUS = 0.42;
const CREVASSE_CLEAR_HEIGHT = 0.16;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const ease = (a: number, b: number, rate: number, dt: number): number => a + (b - a) * (1 - Math.exp(-rate * dt));

/** 눈덩이는 썰매가 다가온 거리로 구른다. 같은 속도로 오면 늘 같은 곳에서 만난다. */
export function snowballProgress(hazardS: number, sledS: number, cruise: number): number {
  const traveled = SNOWBALL_TRIGGER - (sledS - hazardS);
  return clamp(traveled / cruise / SNOWBALL_CROSS_SEC, 0, 1);
}

export function createChallengeSimulation(tier: SledTier): ChallengeSimulation {
  const course = CHALLENGE_COURSES[tier];
  const state: ChallengeState = {
    course,
    phase: "countdown",
    phaseSec: 0,
    elapsedSec: 0,
    s: CHALLENGE_START_S,
    lateral: 0,
    lateralVel: 0,
    speed: 0,
    hopY: 0,
    hearts: course.hearts,
    gatesPassed: 0,
    stars: 0,
    gap: course.avalanche ? course.avalanche.gap : Number.POSITIVE_INFINITY,
    spinSec: 0,
    graceSec: 0,
    onIce: false,
    gust: 0,
    braking: false,
    gateState: new Int8Array(course.gates.length),
    starState: new Int8Array(course.stars.length),
    corniceSec: new Float32Array(course.hazards.length).fill(-1),
  };
  const events: ChallengeEvents = {
    countdown: null, gatePassed: null, gateMissed: null, star: null, hit: null,
    hopped: false, launched: false, landed: false, corniceFell: null, result: null,
  };
  const crossed = new Uint8Array(course.hazards.length);
  let hopVel = 0;
  let roll = 0;
  let pitch = 0;
  let yawOffset = 0;
  let lastCount = 4;

  function finish(cleared: boolean, reason: ChallengeFailReason | null): void {
    state.phase = cleared ? "cleared" : "failed";
    state.phaseSec = 0;
    const total = course.gates.length + course.stars.length;
    const collected = state.gatesPassed + state.stars;
    events.result = {
      tier, cleared, reason, total, collected,
      perfect: cleared && state.hearts === course.hearts && collected === total,
      elapsedSec: state.elapsedSec,
      hearts: state.hearts,
      progress: clamp((CHALLENGE_START_S - state.s) / (CHALLENGE_START_S - CHALLENGE_FINISH_S), 0, 1),
    };
  }

  function loseHeart(): void {
    state.hearts -= 1;
    if (state.hearts <= 0) finish(false, "hearts");
  }

  function hit(kind: HazardKind): void {
    events.hit = kind;
    state.speed *= 0.42;
    state.spinSec = 0.7;
    state.graceSec = 1.3;
    loseHeart();
  }

  function run(input: WorldRideInput, dt: number): void {
    state.elapsedSec += dt;
    state.graceSec = Math.max(0, state.graceSec - dt);
    state.spinSec = Math.max(0, state.spinSec - dt);
    const grounded = state.hopY <= 0 && hopVel <= 0;
    state.onIce = grounded && course.ice.some((i) => state.s <= i.from && state.s >= i.to);
    state.gust = course.gusts.find((g) => state.s <= g.from && state.s >= g.to)?.push ?? 0;

    if (input.actionEdge && grounded && state.spinSec <= 0) {
      hopVel = HOP_IMPULSE;
      events.hopped = true;
    }

    // 조향: 얼음 위에서는 방향이 늦게 먹고, 웅크리면 둔해진다. 손을 떼면 가운데로 되돌리지 않는다.
    const tuck = input.boost || input.forward > 0.1;
    const steer = clamp(input.turn, -1, 1) * (state.spinSec > 0 ? 0.35 : 1) * (tuck ? 0.86 : 1);
    const grip = state.onIce ? 0.42 : grounded ? 1 : 0.55;
    state.lateralVel += (steer * LATERAL_ACCEL * grip + state.gust) * dt;
    state.lateralVel *= Math.exp(-LATERAL_DAMPING * (state.onIce ? 0.3 : 1) * dt);
    state.lateralVel = clamp(state.lateralVel, -MAX_LATERAL_SPEED, MAX_LATERAL_SPEED);
    state.lateral += state.lateralVel * dt;
    const lane = sampleTrailCorridor(state.s);
    if (state.lateral < lane.minSide || state.lateral > lane.maxSide) {
      state.lateral = clamp(state.lateral, lane.minSide, lane.maxSide);
      // 눈 턱을 긁으면 속도를 잃는다. 벽에 기대어 달리는 길은 이득이 없다.
      if (Math.abs(state.lateralVel) > 2.2) state.speed *= Math.exp(-1.1 * dt);
      state.lateralVel *= -0.15;
    }

    state.braking = input.forward < -0.15;
    const target = state.braking ? course.cruise * 0.45 : tuck ? course.tuck : course.cruise;
    const rate = state.braking ? 16 : state.speed < target ? 8.5 : 3;
    state.speed += clamp(target - state.speed, -rate * dt, rate * dt);

    const prev = state.s;
    state.s = prev - state.speed * dt;

    for (const r of course.ramps) {
      if (prev >= r.s && state.s < r.s && grounded && Math.abs(state.lateral - r.lateral) < 1.05) {
        hopVel = RAMP_IMPULSE;
        events.launched = true;
      }
    }
    if (state.hopY > 0 || hopVel > 0) {
      state.hopY += hopVel * dt;
      hopVel -= HOP_GRAVITY * dt;
      if (state.hopY <= 0) {
        state.hopY = 0;
        hopVel = 0;
        events.landed = true;
      }
    }

    course.gates.forEach((g, i) => {
      if (state.gateState[i] !== 0 || state.s >= g.s) return;
      const passed = Math.abs(state.lateral - g.lateral) <= GATE_HALF_WIDTH;
      state.gateState[i] = passed ? 1 : -1;
      if (passed) {
        state.gatesPassed += 1;
        events.gatePassed = i;
        state.speed = Math.min(course.tuck + 1.5, state.speed + 0.8);
      } else {
        events.gateMissed = i;
        state.speed *= 0.72;
        if (state.phase === "running") loseHeart();
      }
    });
    if (state.phase !== "running") return;

    course.stars.forEach((st, i) => {
      if (state.starState[i] !== 0 || state.s > st.s + 0.5) return;
      const reach = st.height > 0 ? state.hopY > 0.35 : true;
      if (reach && Math.abs(state.lateral - st.lateral) < 1.05) {
        state.starState[i] = 1;
        state.stars += 1;
        events.star = i;
      } else if (state.s < st.s - 0.5) state.starState[i] = -1;
    });

    for (let i = 0; i < course.hazards.length; i += 1) {
      const h = course.hazards[i]!;
      const ahead = state.s - h.s;
      if (h.kind === "cornice") {
        if (state.corniceSec[i]! < 0 && ahead < course.cruise * CORNICE_LEAD_SEC) state.corniceSec[i] = 0;
        else if (state.corniceSec[i]! >= 0) {
          const before = state.corniceSec[i]!;
          state.corniceSec[i] = before + dt;
          if (before < CORNICE_FALL_SEC && before + dt >= CORNICE_FALL_SEC) events.corniceFell = i;
        }
      }
      if (crossed[i] || state.graceSec > 0 && h.kind !== "crevasse") {
        if (ahead < -h.radius) crossed[i] = 1;
        continue;
      }
      if (h.kind === "crevasse") {
        if (Math.abs(ahead) > h.radius) continue;
        if (state.hopY < CREVASSE_CLEAR_HEIGHT) {
          crossed[i] = 1;
          if (state.graceSec <= 0) hit("crevasse");
        } else if (ahead < 0 && ahead - state.speed * dt < -h.radius) crossed[i] = 1;
      } else {
        const at = h.kind === "snowball"
          ? h.lateral + (h.toLateral - h.lateral) * snowballProgress(h.s, state.s, course.cruise)
          : h.lateral;
        const reach = h.radius + SLED_RADIUS;
        const clearHeight = h.kind === "snowball" ? 1.5 : 1.1;
        if (Math.hypot(ahead, state.lateral - at) < reach && state.hopY < clearHeight) {
          crossed[i] = 1;
          hit(h.kind);
        }
      }
      if (state.phase !== "running") return;
    }

    if (course.avalanche) {
      const { gap, speed, gain } = course.avalanche;
      // 가까워지면 조금 늦춰 한 번의 실수는 만회하게 한다. 잇달아 부딪히면 따라잡힌다.
      const chase = speed + (state.gap - gap * 0.6) * gain;
      state.gap = Math.min(gap, state.gap + (state.speed - chase) * dt);
      if (state.gap <= 0) return finish(false, "avalanche");
    }
    if (state.elapsedSec >= course.timeLimitSec) return finish(false, "time");
    if (state.s <= CHALLENGE_FINISH_S) finish(true, null);
  }

  function step(
    input: WorldRideInput,
    groundHeight: (x: number, z: number) => number,
    reducedMotion: boolean,
  ): WorldRidePose {
    const dt = clamp(input.dt, 0.001, 0.05);
    events.countdown = events.gatePassed = events.gateMissed = events.star = events.hit = events.corniceFell = events.result = null;
    events.hopped = events.launched = events.landed = false;
    state.phaseSec += dt;

    if (state.phase === "countdown") {
      const left = Math.ceil(((COUNTDOWN_SEC - state.phaseSec) / COUNTDOWN_SEC) * 3);
      if (left !== lastCount) events.countdown = lastCount = Math.max(0, left);
      if (state.phaseSec >= COUNTDOWN_SEC) {
        state.phase = "running";
        state.phaseSec = 0;
        state.speed = course.cruise * 0.6;
      }
    } else if (state.phase === "running") {
      run(input, dt);
    } else {
      state.speed = Math.max(0, state.speed - (state.phase === "failed" ? CRASH_BRAKE : 14) * dt);
      state.s = Math.max(48, state.s - state.speed * dt);
      state.spinSec = Math.max(0, state.spinSec - dt);
      state.hopY = Math.max(0, state.hopY - 4 * dt);
      state.lateralVel = 0;
      state.gust = 0;
      if (state.phase === "failed" && state.gap < 1e6) state.gap = Math.max(-3, state.gap - 9 * dt);
    }

    const at = sampleDownhillTrailPoint(state.s, state.lateral);
    const world = toWorldAlpine(at.lx, at.lz);
    const calm = reducedMotion ? 0.35 : 1;
    roll = ease(roll, clamp(state.lateralVel * 0.07, -0.38, 0.38), 11, dt);
    yawOffset = ease(yawOffset, clamp(-state.lateralVel * 0.055, -0.34, 0.34), 11, dt);
    pitch = ease(pitch, clamp(Math.atan(at.grade) * 0.92 - hopVel * 0.05 * (state.hopY > 0 ? 1 : 0), -0.36, 0.5), 13, dt);
    const spin = reducedMotion ? 0 : Math.sin((state.spinSec / 0.7) * Math.PI * 2) * 0.55 * (state.spinSec / 0.7);
    const ratio = clamp(state.speed / 22, 0, 1);
    return {
      x: world.x,
      y: groundHeight(world.x, world.z) + state.hopY,
      z: world.z,
      seatHeight: SLED_SEAT_HEIGHT_OFFSET,
      // 카메라는 썰매의 순간 회전을 따라가지 않도록 약하게 추격한다.
      yaw: at.yaw + (yawOffset + spin) * calm,
      speed: state.speed,
      roll: roll * calm,
      pitch: pitch * (reducedMotion ? 0.45 : 1),
      playerPose: "sit",
      camera: reducedMotion
        ? { dist: 7.8, pitch: 0.3, fov: 50, followYawStrength: 4.2, targetHeight: 1.05 }
        : {
            dist: 7.4 + ratio * 1.1,
            // 앞의 갈림과 장애물이 등 뒤에 가려지지 않게 평소 주행보다 조금 높이 본다.
            pitch: 0.35 - ratio * 0.03,
            fov: 48 + ratio * 15,
            followYawStrength: 4.4 + ratio * 1.6,
            targetHeight: 1.1,
          },
    };
  }

  return { state, events, step };
}
