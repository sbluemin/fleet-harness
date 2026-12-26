/**
 * 고산 눈썰매 주행 물리·갈림길 전환·동적 추격 카메라 시뮬레이션(three 없음).
 *
 * - 산길 본선(`trail`)과 서쪽 나무 활강로(`chute`)를 하나의 시뮬레이션 상태로 이어 준다.
 * - `W`/`Shift`로 가속, `S`로 눈보라 제동(완전 정지 가능), `A`/`D`로 카빙 조향, `Space`로 짧은 점프를 처리한다.
 * - 대피소 갈림길(s=277.5..266.5)에서 왼쪽(`A`)으로 꺾으면 서쪽 활강로로 실시간 분기한다.
 * - 추격 카메라는 속도·경사에 따라 시야각·거리·고도를 조절하되, 산길 위 5m 깃발 줄에 걸리지 않게
 *   지면 대비 카메라 높이를 약 3.4m 이하로 유지한다.
 */

import type {
  WorldRideCameraSpec,
  WorldRideEnvironment,
  WorldRideInput,
  WorldRidePose,
} from "../activity-contract.js";
import {
  CHUTE_LANDING_DIST,
  CHUTE_SAFE_LATERAL,
  CHUTE_TOTAL_LENGTH,
  SLED_FORK_CAPTURE_MAX_S,
  SLED_FORK_CAPTURE_MIN_S,
  SLED_FORK_CHUTE_SIDE_THRESHOLD,
  SLED_FORK_HINT_MAX_S,
  SLED_FORK_S,
  SLED_GATES,
  SLED_ROUTES,
  SLED_SEAT_HEIGHT_OFFSET,
  SLED_TRAIL_FINISH_S,
  sampleChutePoint,
  sampleDownhillTrailPoint,
  sampleTrailCorridor,
  toWorldAlpine,
  type SledRouteId,
} from "./sled-courses.js";

export type SledTrackMode = "trail" | "chute";

export interface SledFinishSummary {
  readonly routeId: SledRouteId;
  readonly trackEndedOn: SledTrackMode;
  readonly elapsedSec: number;
  readonly topSpeedMps: number;
  readonly gatesPassed: number;
  readonly score: number;
}

export interface SledSimulationEvents {
  readonly enteredChute: boolean;
  readonly passedMainFork: boolean;
  readonly passedGateId: string | null;
  readonly hopped: boolean;
  readonly landedHop: boolean;
  readonly braking: boolean;
  readonly carvingIntensity: number;
  readonly finishedNow: SledFinishSummary | null;
}

export interface SledSimulationSnapshot {
  readonly mode: SledTrackMode;
  readonly activeRouteId: SledRouteId;
  readonly trailS: number;
  readonly chuteDist: number;
  readonly lateral: number;
  readonly speed: number;
  readonly topSpeed: number;
  readonly elapsedSec: number;
  readonly nearFork: boolean;
  readonly stopped: boolean;
  readonly finished: boolean;
  readonly hopY: number;
  readonly pose: WorldRidePose;
}

export interface SledSimulation {
  readonly snapshot: SledSimulationSnapshot;
  step(input: WorldRideInput, env: WorldRideEnvironment, reducedMotion: boolean): {
    readonly pose: WorldRidePose;
    readonly events: SledSimulationEvents;
  };
  computeSafeDismount(env?: Pick<WorldRideEnvironment, "isWalkable">): {
    readonly x: number;
    readonly z: number;
    readonly yaw: number;
  };
}

const GRAVITY = 15.2;
const TRAIL_MAX_SPEED = 17.5;
const TRAIL_BOOST_MAX_SPEED = 21.5;
const CHUTE_MAX_SPEED = 22.0;
const CHUTE_BOOST_MAX_SPEED = 25.5;
const BRAKE_DECEL = 19.5;
const NATURAL_DRAG = 0.017;
const ROLLING_RESISTANCE = 0.65;
const STOP_EPSILON = 0.14;
const HOP_IMPULSE = 4.6;
const HOP_GRAVITY = 15.5;
const LATERAL_ACCEL = 16.5;
const LATERAL_DAMPING = 7.2;
const MAX_LATERAL_SPEED = 5.4;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

export function computeSledScore(summary: {
  readonly trackEndedOn: SledTrackMode;
  readonly elapsedSec: number;
  readonly topSpeedMps: number;
  readonly gatesPassed: number;
}): number {
  const base = summary.trackEndedOn === "trail" ? 1200 : 900;
  const timeBonus = Math.max(0, Math.round(((summary.trackEndedOn === "trail" ? 55 : 30) - summary.elapsedSec) * 18));
  const speedBonus = Math.round(summary.topSpeedMps * 24);
  const gateBonus = summary.gatesPassed * 110;
  return clamp(base + timeBonus + speedBonus + gateBonus, 100, 999_999);
}

/**
 * 속도와 경사에 맞춘 동적 추격 카메라 값 계산.
 * 산길 위 5m 깃발 줄 아래로 통과하도록 카메라 상대 고도(`targetHeight + dist * sin(pitch)`)를 약 3.3m 이하로 유지한다.
 */
export function computeSledCamera(
  speed: number,
  grade: number,
  onChute: boolean,
  braking: boolean,
  reducedMotion: boolean,
): WorldRideCameraSpec {
  const speedRatio = clamp(speed / 22, 0, 1);
  if (reducedMotion) {
    return {
      dist: 7.4,
      pitch: 0.26,
      fov: 48,
      followYawStrength: 4.0,
      targetHeight: 0.95,
    };
  }
  const baseDist = onChute ? lerp(7.8, 9.2, speedRatio) : lerp(7.0, 8.6, speedRatio);
  const dist = braking ? baseDist - 0.45 : baseDist;
  // 지면 대비 카메라 고도 = seatHeight + targetHeight + dist * sin(pitch) <= 0.30 + 0.95 + 8.6 * 0.25 ≈ 3.4m (< 5m 깃발 줄)
  const basePitch = onChute ? lerp(0.24, 0.19, speedRatio) : lerp(0.28, 0.21, speedRatio);
  const pitch = clamp(basePitch - Math.max(0, grade - 0.22) * 0.14, 0.16, 0.29);
  const baseFov = onChute ? lerp(48, 59, speedRatio) : lerp(46, 56, speedRatio);
  const fov = braking ? Math.max(45, baseFov - 2.5) : baseFov;
  const followYawStrength = onChute ? 6.0 : lerp(3.6, 5.4, speedRatio);
  return {
    dist,
    pitch,
    fov,
    followYawStrength,
    targetHeight: onChute ? 0.98 : 0.90,
  };
}

export function createSledSimulation(initialRouteId: SledRouteId): SledSimulation {
  const initialRoute = SLED_ROUTES[initialRouteId];
  let mode: SledTrackMode = "trail";
  let activeRouteId: SledRouteId = initialRouteId;
  let trailS = initialRoute.startS;
  let chuteDist = 0;
  let lateral = initialRoute.startSide;
  let lateralVel = 0;
  let speed = 3.2; // 부드러운 출발 추진
  let topSpeed = speed;
  let elapsedSec = 0;
  let hopY = 0;
  let hopVel = 0;
  let roll = 0;
  let pitch = 0;
  let smoothYawOffset = 0;
  let finished = false;
  let finishEmitted = false;
  let forkMainPassed = false;
  let gatesPassed = 0;
  const crossedGates = new Set<string>();

  function buildPose(
    lx: number,
    lz: number,
    groundY: number,
    baseYaw: number,
    grade: number,
    braking: boolean,
    reducedMotion: boolean,
  ): WorldRidePose {
    const world = toWorldAlpine(lx, lz);
    const targetPitch = clamp(Math.atan(grade) * 0.92 - hopVel * 0.045, -0.32, 0.62);
    pitch = lerp(pitch, targetPitch, 0.22);
    return {
      x: world.x,
      y: groundY + hopY,
      seatHeight: SLED_SEAT_HEIGHT_OFFSET,
      z: world.z,
      yaw: baseYaw + smoothYawOffset,
      speed,
      roll: reducedMotion ? roll * 0.35 : roll,
      pitch: reducedMotion ? pitch * 0.45 : pitch,
      playerPose: "sit",
      camera: computeSledCamera(speed, grade, mode === "chute", braking, reducedMotion),
    };
  }

  const initialSample = sampleDownhillTrailPoint(trailS, lateral);
  let currentPose: WorldRidePose = buildPose(
    initialSample.lx,
    initialSample.lz,
    initialSample.y,
    initialSample.yaw,
    initialSample.grade,
    false,
    false,
  );

  function getSnapshot(): SledSimulationSnapshot {
    const nearFork =
      mode === "trail" &&
      trailS <= SLED_FORK_HINT_MAX_S &&
      trailS >= SLED_FORK_CAPTURE_MIN_S;
    return {
      mode,
      activeRouteId,
      trailS,
      chuteDist,
      lateral,
      speed,
      topSpeed,
      elapsedSec,
      nearFork,
      stopped: !finished && speed <= STOP_EPSILON,
      finished,
      hopY,
      pose: currentPose,
    };
  }

  function step(input: WorldRideInput, env: WorldRideEnvironment, reducedMotion: boolean) {
    const dt = clamp(input.dt, 0.001, 0.05);
    const forward = clamp(input.forward, -1, 1);
    const turn = clamp(input.turn, -1, 1);
    const braking = forward < -0.15;

    let enteredChute = false;
    let passedMainFork = false;
    let passedGateId: string | null = null;
    let hopped = false;
    let landedHop = false;
    let finishedNow: SledFinishSummary | null = null;

    if (!finished) {
      elapsedSec += dt;
    }

    // 점프(Space) — 지면에 붙어 있고 이동 중일 때 짧은 홉
    if (!finished && input.actionEdge && hopY <= 0.001 && speed > 1.8) {
      hopVel = HOP_IMPULSE;
      hopped = true;
    }
    if (hopY > 0 || hopVel > 0) {
      hopY += hopVel * dt;
      hopVel -= HOP_GRAVITY * dt;
      if (hopY <= 0) {
        hopY = 0;
        hopVel = 0;
        landedHop = true;
      }
    }

    if (mode === "trail") {
      const corridor = sampleTrailCorridor(trailS);
      const sample = sampleDownhillTrailPoint(trailS, lateral);

      // 대피소 활강로 경로를 선택해 출발한 경우 갈림길 부근에서 약하게 왼쪽 안내(단, 플레이어가 D로 꺾으면 본선 유지)
      let steerAssist = 0;
      if (
        !finished &&
        initialRoute.prefersChute &&
        trailS <= SLED_FORK_CAPTURE_MAX_S + 8 &&
        trailS >= SLED_FORK_CAPTURE_MIN_S &&
        Math.abs(turn) < 0.1
      ) {
        steerAssist = -0.58;
      } else if (!finished && Math.abs(turn) < 0.05) {
        // 입력이 없을 때는 돌탑·눈사람을 피해 자연스러운 권장선으로 완만히 복귀
        const toIdeal = corridor.idealSide - lateral;
        steerAssist = clamp(toIdeal * 0.45, -0.35, 0.35);
      }

      const effectiveTurn = clamp(turn + steerAssist, -1, 1);
      const turnAuthority = finished ? 0 : clamp(0.35 + speed / 12, 0.35, 1.15);
      lateralVel += effectiveTurn * LATERAL_ACCEL * turnAuthority * dt;
      lateralVel *= Math.exp(-LATERAL_DAMPING * dt);
      lateralVel = clamp(lateralVel, -MAX_LATERAL_SPEED, MAX_LATERAL_SPEED);
      lateral += lateralVel * dt;

      // 차로 양 끝 눈 턱 완충(돌탑·눈사람·등불·난간 침범 차단)
      if (lateral < corridor.minSide) {
        lateral = corridor.minSide;
        if (lateralVel < 0) lateralVel *= -0.18;
      } else if (lateral > corridor.maxSide) {
        lateral = corridor.maxSide;
        if (lateralVel > 0) lateralVel *= -0.18;
      }

      // 종방향 가감속
      const slopeSin = sample.grade / Math.hypot(1, sample.grade);
      const maxSpd = input.boost ? TRAIL_BOOST_MAX_SPEED : TRAIL_MAX_SPEED;
      if (finished) {
        speed = Math.max(0, speed - 12.5 * dt);
      } else if (braking) {
        speed = Math.max(0, speed - BRAKE_DECEL * Math.abs(forward) * dt);
      } else {
        let accel = GRAVITY * slopeSin - ROLLING_RESISTANCE - NATURAL_DRAG * speed * speed;
        if (forward > 0.1) accel += (input.boost ? 5.2 : 3.2) * forward;
        else if (input.boost && speed > 1.0) accel += 3.6;
        // 완만한 대피소 선반 등에서 완전히 멈춰 갇히지 않도록 전진 입력 시 밀기 보정
        if (forward > 0.1 && speed < 3.6) accel += 4.2 * forward;
        // 정지 상태에서 브레이크를 떼면 완만히 다시 출발(단, 경사가 거의 평탄하면 W를 기다림)
        if (speed <= STOP_EPSILON && forward <= 0.1 && slopeSin < 0.08) {
          speed = 0;
        } else {
          speed = clamp(speed + accel * dt, 0, maxSpd);
        }
      }

      // 회전 감속(강한 카빙은 속도를 살짝 깎아 손맛을 준다)
      if (!finished && Math.abs(turn) > 0.45 && speed > 5) {
        speed = Math.max(4, speed - Math.abs(turn) * 1.15 * dt);
      }

      const prevS = trailS;
      trailS = Math.max(SLED_TRAIL_FINISH_S - 2.5, trailS - speed * dt);
      if (speed > topSpeed) topSpeed = speed;

      // 게이트 통과 판정
      for (const gate of SLED_GATES) {
        if (gate.mode !== "trail" || crossedGates.has(gate.id)) continue;
        if (prevS >= gate.at && trailS < gate.at) {
          crossedGates.add(gate.id);
          gatesPassed += 1;
          passedGateId = gate.id;
        }
      }

      // 대피소 갈림길: 왼쪽(바깥쪽)으로 꺾어 진입하면 서쪽 나무 활강로로 전환!
      if (
        !finished &&
        trailS <= SLED_FORK_CAPTURE_MAX_S &&
        trailS >= SLED_FORK_CAPTURE_MIN_S &&
        lateral <= SLED_FORK_CHUTE_SIDE_THRESHOLD
      ) {
        mode = "chute";
        chuteDist = 0.8;
        lateral = clamp((SLED_FORK_S - trailS) * 0.12, -0.45, 0.45);
        lateralVel = 0;
        speed = Math.max(speed, 7.2);
        activeRouteId = initialRoute.launch === "summit" ? "summit-chute" : "shelter-chute";
        enteredChute = true;
      } else if (!forkMainPassed && prevS >= SLED_FORK_CAPTURE_MIN_S && trailS < SLED_FORK_CAPTURE_MIN_S) {
        forkMainPassed = true;
        activeRouteId = initialRoute.launch === "summit" ? "summit-trail" : "shelter-trail";
        passedMainFork = true;
      }

      // 산길 본선 도착 판정
      if (!finished && trailS <= SLED_TRAIL_FINISH_S) {
        finished = true;
        if (!finishEmitted) {
          finishEmitted = true;
          finishedNow = {
            routeId: activeRouteId,
            trackEndedOn: "trail",
            elapsedSec,
            topSpeedMps: topSpeed,
            gatesPassed,
            score: computeSledScore({ trackEndedOn: "trail", elapsedSec, topSpeedMps: topSpeed, gatesPassed }),
          };
        }
      }

      if (mode === "trail") {
        const nextSample = sampleDownhillTrailPoint(trailS, lateral);
        const worldPos = toWorldAlpine(nextSample.lx, nextSample.lz);
        const groundY = env.getGroundHeight(worldPos.x, worldPos.z);
        const targetYawOff = clamp(-lateralVel * 0.055, -0.32, 0.32);
        smoothYawOffset = lerp(smoothYawOffset, targetYawOff, 1 - Math.exp(-10 * dt));
        const targetRoll = clamp(lateralVel * 0.065, -0.34, 0.34);
        roll = lerp(roll, targetRoll, 1 - Math.exp(-10 * dt));
        currentPose = buildPose(nextSample.lx, nextSample.lz, groundY, nextSample.yaw, nextSample.grade, braking, reducedMotion);
      }
    }

    if (mode === "chute") {
      const sample = sampleChutePoint(chuteDist, lateral);
      const turnAuthority = finished ? 0 : 0.85;
      lateralVel += turn * LATERAL_ACCEL * turnAuthority * dt;
      lateralVel *= Math.exp(-LATERAL_DAMPING * dt);
      lateralVel = clamp(lateralVel, -4.2, 4.2);
      lateral += lateralVel * dt;
      if (lateral < -CHUTE_SAFE_LATERAL) {
        lateral = -CHUTE_SAFE_LATERAL;
        if (lateralVel < 0) lateralVel *= -0.15;
      } else if (lateral > CHUTE_SAFE_LATERAL) {
        lateral = CHUTE_SAFE_LATERAL;
        if (lateralVel > 0) lateralVel *= -0.15;
      }

      const slopeSin = sample.grade / Math.hypot(1, sample.grade);
      const maxSpd = input.boost ? CHUTE_BOOST_MAX_SPEED : CHUTE_MAX_SPEED;
      if (finished) {
        speed = Math.max(0, speed - 13.5 * dt);
      } else if (braking) {
        speed = Math.max(0, speed - (BRAKE_DECEL + 2.5) * Math.abs(forward) * dt);
      } else {
        let accel = GRAVITY * 1.12 * slopeSin - ROLLING_RESISTANCE * 0.8 - NATURAL_DRAG * 0.85 * speed * speed;
        if (forward > 0.1) accel += (input.boost ? 5.5 : 3.4) * forward;
        else if (input.boost && speed > 1.0) accel += 4.0;
        if (forward > 0.1 && speed < 4.0) accel += 4.5 * forward;
        if (speed <= STOP_EPSILON && forward <= 0.1 && slopeSin < 0.08) {
          speed = 0;
        } else {
          speed = clamp(speed + accel * dt, 0, maxSpd);
        }
      }

      const prevDist = chuteDist;
      chuteDist = Math.min(CHUTE_TOTAL_LENGTH + 2.0, chuteDist + speed * dt);
      if (speed > topSpeed) topSpeed = speed;

      for (const gate of SLED_GATES) {
        if (gate.mode !== "chute" || crossedGates.has(gate.id)) continue;
        if (prevDist <= gate.at && chuteDist > gate.at) {
          crossedGates.add(gate.id);
          gatesPassed += 1;
          passedGateId = gate.id;
        }
      }

      if (!finished && chuteDist >= CHUTE_TOTAL_LENGTH) {
        finished = true;
        if (!finishEmitted) {
          finishEmitted = true;
          finishedNow = {
            routeId: activeRouteId,
            trackEndedOn: "chute",
            elapsedSec,
            topSpeedMps: topSpeed,
            gatesPassed,
            score: computeSledScore({ trackEndedOn: "chute", elapsedSec, topSpeedMps: topSpeed, gatesPassed }),
          };
        }
      }

      const nextSample = sampleChutePoint(chuteDist, lateral);
      const worldPos = toWorldAlpine(nextSample.lx, nextSample.lz);
      // 목재 활강로 구간은 구조물 바닥 높이, 착지 후 서쪽 설원은 실제 지면 높이를 따른다.
      const surfaceY = nextSample.onTrestle ? nextSample.y : Math.max(nextSample.y, env.getGroundHeight(worldPos.x, worldPos.z));
      const targetYawOff = clamp(-lateralVel * 0.05, -0.26, 0.26);
      smoothYawOffset = lerp(smoothYawOffset, targetYawOff, 1 - Math.exp(-10 * dt));
      const targetRoll = clamp(lateralVel * 0.06, -0.30, 0.30);
      roll = lerp(roll, targetRoll, 1 - Math.exp(-10 * dt));
      currentPose = buildPose(nextSample.lx, nextSample.lz, surfaceY, nextSample.yaw, nextSample.grade, braking, reducedMotion);
    }

    return {
      pose: currentPose,
      events: {
        enteredChute,
        passedMainFork,
        passedGateId,
        hopped,
        landedHop,
        braking: braking && speed > 1.2,
        carvingIntensity: clamp(Math.abs(lateralVel) / MAX_LATERAL_SPEED, 0, 1),
        finishedNow,
      },
    };
  }

  /**
   * 도착 지점·중간 정지 어느 상황에서 내려도 걸을 수 있는 평탄 산길/설원 좌표를 돌려준다.
   * 서쪽 목재 활강로 공중 구간에서 중도 하차할 경우 대피소 선반(초반) 또는 서쪽 설원(중후반)으로 안전하게 복귀한다.
   */
  function computeSafeDismount(env?: Pick<WorldRideEnvironment, "isWalkable">): {
    readonly x: number;
    readonly z: number;
    readonly yaw: number;
  } {
    if (mode === "chute") {
      if (chuteDist < CHUTE_LANDING_DIST * 0.35) {
        const deck = sampleDownhillTrailPoint(SLED_FORK_S + 1.5, -1.6);
        const w = toWorldAlpine(deck.lx, deck.lz);
        return { x: w.x, z: w.z, yaw: deck.yaw };
      }
      const landing = sampleChutePoint(Math.max(CHUTE_LANDING_DIST + 2.5, chuteDist), 0);
      const w = toWorldAlpine(landing.lx, landing.lz);
      return { x: w.x, z: w.z, yaw: landing.yaw };
    }
    const corridor = sampleTrailCorridor(trailS);
    const safeSide = clamp(lateral, corridor.minSide + 0.15, corridor.maxSide - 0.15);
    const pt = sampleDownhillTrailPoint(trailS, safeSide);
    const w = toWorldAlpine(pt.lx, pt.lz);
    if (!env || env.isWalkable(w.x, w.z, 0.4)) {
      return { x: w.x, z: w.z, yaw: pt.yaw };
    }
    // 혹시 좁은 가장자리라면 산길 권장선 중앙으로 스냅
    const center = sampleDownhillTrailPoint(trailS, corridor.idealSide);
    const wc = toWorldAlpine(center.lx, center.lz);
    return { x: wc.x, z: wc.z, yaw: center.yaw };
  }

  return {
    get snapshot() {
      return getSnapshot();
    },
    step,
    computeSafeDismount,
  };
}
