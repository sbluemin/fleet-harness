import {
  BOAT_MOOR_YAW,
  BOAT_WATER_Y,
  getBoatMoorWorld,
  resolveBoatMove,
  resolveBoatYaw,
  type Vec2Out,
} from "./boat-navigation.js";

/**
 * 습지 나룻배 물리·부력·노 젓기 위상·전용 카메라 계산기 (0-GC).
 *
 * - 걷기·비행과 다른 잔잔한 물 위 관성(가속 후 2~3초 활공)과 노 젓기 리듬 맥동을 만든다.
 * - `A`(-1)는 좌회전(+yaw), `D`(+1)는 우회전(-yaw)으로 월드 3인칭 좌표계와 일치한다.
 * - `Space`로 뱃머리 초롱불을 흔들어 반딧불을 부르거나 물결을 일으킨다.
 */

export interface BoatRideInputLike {
  readonly forward: number;
  readonly turn: number;
  readonly boost: boolean;
  readonly action: boolean;
  readonly actionEdge: boolean;
  readonly dt: number;
  readonly elapsed: number;
}

export interface BoatRideCameraPose {
  dist: number;
  pitch: number;
  fov: number;
  followYawStrength: number;
  targetHeight: number;
}

export interface BoatRidePoseOut {
  x: number;
  y: number;
  seatHeight: number;
  z: number;
  yaw: number;
  speed: number;
  roll: number;
  pitch: number;
  playerPose: "sit";
  camera: BoatRideCameraPose;
}

export interface WetlandBoatState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  angularVel: number;
  roll: number;
  pitch: number;
  bobOffset: number;
  leftOarPhase: number;
  rightOarPhase: number;
  oarActivity: number;
  lanternPulseTimer: number;
  lanternCooldown: number;
  lanternSway: number;
  tripDistance: number;
  tripRecorded: boolean;
  moored: boolean;
  wakeCarry: number;
  elapsed: number;
}

export interface BoatStepResult {
  readonly pose: BoatRidePoseOut;
  readonly chimeTriggered: boolean;
  readonly shouldRecordTrip: boolean;
  readonly splashIntensity: number;
}

const MAX_CRUISE_SPEED = 3.6;
const MAX_BOOST_SPEED = 5.3;
const MAX_REVERSE_SPEED = 1.65;
const FORWARD_ACCEL = 3.1;
const REVERSE_ACCEL = 2.4;
const WATER_LINEAR_DRAG = 1.05;
const WATER_QUAD_DRAG = 0.22;

const MAX_TURN_RATE = 1.08;
const MAX_BOOST_TURN_RATE = 1.28;
const TURN_ACCEL = 4.4;
const TURN_DAMP = 4.8;

/** 중앙 노 젓는 자리: 선체 중심에서 약간 뒤(-0.32m), 벤치 상판 높이(+0.66m). */
const SEAT_OFFSET_Z = -0.32;
const SEAT_HEIGHT_OFFSET = 0.66;
const TRIP_RECORD_THRESHOLD_M = 4.5;

const moveScratch: Vec2Out = { x: 0, z: 0 };
const yawPosScratch: Vec2Out = { x: 0, z: 0 };

export function createWetlandBoatState(): WetlandBoatState {
  const moor = getBoatMoorWorld({ x: 0, z: 0 });
  return {
    x: moor.x,
    y: BOAT_WATER_Y,
    z: moor.z,
    yaw: BOAT_MOOR_YAW,
    speed: 0,
    angularVel: 0,
    roll: 0,
    pitch: 0,
    bobOffset: 0,
    leftOarPhase: 0,
    rightOarPhase: 0,
    oarActivity: 0,
    lanternPulseTimer: 0,
    lanternCooldown: 0,
    lanternSway: 0,
    tripDistance: 0,
    tripRecorded: false,
    moored: true,
    wakeCarry: 0,
    elapsed: 0,
  };
}

export function resetBoatToMooring(state: WetlandBoatState): void {
  const moor = getBoatMoorWorld(moveScratch);
  state.x = moor.x;
  state.y = BOAT_WATER_Y;
  state.z = moor.z;
  state.yaw = BOAT_MOOR_YAW;
  state.speed = 0;
  state.angularVel = 0;
  state.roll = 0;
  state.pitch = 0;
  state.bobOffset = 0;
  state.oarActivity = 0;
  state.lanternPulseTimer = 0;
  state.lanternCooldown = 0;
  state.lanternSway = 0;
  state.tripDistance = 0;
  state.tripRecorded = false;
  state.moored = true;
  state.wakeCarry = 0;
}

export function createBoatRidePoseOut(): BoatRidePoseOut {
  return {
    x: 0,
    y: BOAT_WATER_Y,
    seatHeight: SEAT_HEIGHT_OFFSET,
    z: 0,
    yaw: BOAT_MOOR_YAW,
    speed: 0,
    roll: 0,
    pitch: 0,
    playerPose: "sit",
    camera: {
      dist: 8.6,
      pitch: 0.24,
      fov: 49,
      followYawStrength: 1.55,
      targetHeight: 1.15,
    },
  };
}

/** 정박 중 잔물결 위에서 부드럽게 숨 쉬듯 출렁이는 유휴 부력 갱신. */
export function stepMooredBoatIdle(
  state: WetlandBoatState,
  dt: number,
  elapsed: number,
  reducedMotion: boolean,
): void {
  const safeDt = Math.min(0.1, Math.max(0, dt));
  state.elapsed = elapsed;
  const motionScale = reducedMotion ? 0.22 : 1;
  state.bobOffset = (Math.sin(elapsed * 1.45) * 0.028 + Math.cos(elapsed * 0.85) * 0.014) * motionScale;
  state.y = BOAT_WATER_Y + state.bobOffset;
  state.roll = Math.sin(elapsed * 1.12 + 0.7) * 0.026 * motionScale;
  state.pitch = Math.cos(elapsed * 0.92) * 0.016 * motionScale;
  state.oarActivity = Math.max(0, state.oarActivity - safeDt * 3.5);
  state.lanternPulseTimer = Math.max(0, state.lanternPulseTimer - safeDt);
  state.lanternCooldown = Math.max(0, state.lanternCooldown - safeDt);
  state.lanternSway = Math.sin(elapsed * 1.35) * 0.05 * motionScale;
}

/** 탑승 중 한 프레임의 노 젓기 물리, 충돌 슬라이딩, 부력, 카메라 포즈를 계산한다. */
export function stepBoatRide(
  state: WetlandBoatState,
  input: BoatRideInputLike,
  reducedMotion: boolean,
  poseOut: BoatRidePoseOut,
): BoatStepResult {
  const dt = Math.min(0.05, Math.max(0.001, input.dt));
  state.elapsed = input.elapsed;
  state.moored = false;

  const forward = Math.max(-1, Math.min(1, input.forward));
  const turn = Math.max(-1, Math.min(1, input.turn));
  const motionScale = reducedMotion ? 0.25 : 1;

  // 1) 초롱불 흔들기(Space)
  state.lanternCooldown = Math.max(0, state.lanternCooldown - dt);
  state.lanternPulseTimer = Math.max(0, state.lanternPulseTimer - dt);
  let chimeTriggered = false;
  if (input.actionEdge && state.lanternCooldown <= 0) {
    state.lanternPulseTimer = 6.2;
    state.lanternCooldown = 1.4;
    chimeTriggered = true;
  }

  // 2) 선회 관성 (-turn: A=-1 → 좌회전 +yaw, D=+1 → 우회전 -yaw)
  const maxTurn = input.boost ? MAX_BOOST_TURN_RATE : MAX_TURN_RATE;
  const targetAngVel = -turn * maxTurn;
  if (Math.abs(turn) > 0.02) {
    state.angularVel += (targetAngVel - state.angularVel) * Math.min(1, dt * TURN_ACCEL);
  } else {
    state.angularVel *= Math.exp(-TURN_DAMP * dt);
    if (Math.abs(state.angularVel) < 0.004) state.angularVel = 0;
  }

  const candidateYaw = state.yaw + state.angularVel * dt;
  const resolvedYaw = resolveBoatYaw(state.x, state.z, state.yaw, candidateYaw, yawPosScratch);
  if (resolvedYaw === state.yaw && Math.abs(state.angularVel) > 0.01) {
    state.angularVel *= 0.35;
  }
  state.x = yawPosScratch.x;
  state.z = yawPosScratch.z;
  state.yaw = resolvedYaw;

  // 3) 노 젓기 위상 & 리듬 추진력
  const rowingIntent = Math.max(Math.abs(forward), Math.abs(turn) * 0.72);
  const targetActivity = rowingIntent > 0.05 ? Math.min(1, rowingIntent) : 0;
  state.oarActivity += (targetActivity - state.oarActivity) * Math.min(1, dt * 5.2);

  const cadence = input.boost ? 4.35 : 3.2;
  const leftDir = forward !== 0 ? Math.sign(forward) : turn > 0.05 ? 1 : turn < -0.05 ? -0.65 : 0;
  const rightDir = forward !== 0 ? Math.sign(forward) : turn < -0.05 ? 1 : turn > 0.05 ? -0.65 : 0;
  const leftRate = cadence * (1 + Math.max(0, turn) * 0.35) * leftDir;
  const rightRate = cadence * (1 + Math.max(0, -turn) * 0.35) * rightDir;

  if (Math.abs(leftRate) > 0.01) state.leftOarPhase += leftRate * dt;
  if (Math.abs(rightRate) > 0.01) state.rightOarPhase += rightRate * dt;

  const strokePulse = 1 + 0.14 * Math.sin((state.leftOarPhase + state.rightOarPhase) * 0.5) * motionScale;
  const maxFwd = input.boost ? MAX_BOOST_SPEED : MAX_CRUISE_SPEED;

  if (forward > 0.02) {
    const thrust = forward * FORWARD_ACCEL * (input.boost ? 1.38 : 1) * strokePulse;
    state.speed += thrust * dt;
  } else if (forward < -0.02) {
    state.speed += forward * REVERSE_ACCEL * dt;
  }

  // 물 저항 (부드러운 활공 감속)
  const dragFactor = WATER_LINEAR_DRAG + WATER_QUAD_DRAG * Math.abs(state.speed);
  state.speed *= Math.exp(-dragFactor * dt);
  state.speed = Math.max(-MAX_REVERSE_SPEED, Math.min(maxFwd, state.speed));
  if (Math.abs(forward) < 0.02 && Math.abs(state.speed) < 0.035) {
    state.speed = 0;
  }

  // 4) 수면 이동 & 경계 슬라이딩
  const nextX = state.x + Math.sin(state.yaw) * state.speed * dt;
  const nextZ = state.z + Math.cos(state.yaw) * state.speed * dt;
  const hitWall = resolveBoatMove(state.x, state.z, nextX, nextZ, state.yaw, moveScratch);
  const movedDist = Math.hypot(moveScratch.x - state.x, moveScratch.z - state.z);
  state.x = moveScratch.x;
  state.z = moveScratch.z;
  if (hitWall) {
    state.speed *= 0.62;
  }

  // 항해 거리 누적 & 첫 출항 기록 조건
  state.tripDistance += movedDist;
  let shouldRecordTrip = false;
  if (!state.tripRecorded && state.tripDistance >= TRIP_RECORD_THRESHOLD_M) {
    state.tripRecorded = true;
    shouldRecordTrip = true;
  }

  // 5) 부력 출렁임·롤·피치·초롱불 흔들림
  const speedRatio = Math.min(1, Math.abs(state.speed) / MAX_BOOST_SPEED);
  const t = input.elapsed;
  const waveBob =
    Math.sin(t * 1.8 + state.x * 0.14) * 0.032 +
    Math.cos(t * 1.05 + state.z * 0.11) * 0.016;
  state.bobOffset = (waveBob + speedRatio * 0.018) * motionScale;
  state.y = BOAT_WATER_Y + state.bobOffset;

  const targetRoll =
    (Math.sin(t * 1.35 + state.z * 0.09) * 0.028 - state.angularVel * 0.042) * motionScale;
  const targetPitch =
    (Math.cos(t * 1.1 + state.x * 0.09) * 0.018 - Math.max(0, state.speed) * 0.011) * motionScale;
  state.roll += (targetRoll - state.roll) * Math.min(1, dt * 6.5);
  state.pitch += (targetPitch - state.pitch) * Math.min(1, dt * 6.5);

  const chimeWave = state.lanternPulseTimer > 4.6
    ? Math.sin((6.2 - state.lanternPulseTimer) * 9.5) * 0.24 * ((state.lanternPulseTimer - 4.6) / 1.6)
    : 0;
  state.lanternSway = (Math.sin(t * 1.65) * 0.055 + state.angularVel * 0.09 + chimeWave) * motionScale;

  // 6) 플레이어 착석 위치와 나룻배 전용 저각 수면 카메라
  const sinY = Math.sin(state.yaw);
  const cosY = Math.cos(state.yaw);
  poseOut.x = state.x + sinY * SEAT_OFFSET_Z;
  poseOut.y = state.y;
  poseOut.seatHeight = SEAT_HEIGHT_OFFSET;
  poseOut.z = state.z + cosY * SEAT_OFFSET_Z;
  poseOut.yaw = state.yaw;
  poseOut.speed = Math.abs(state.speed);
  poseOut.roll = state.roll * 0.65;
  poseOut.pitch = state.pitch * 0.65;
  poseOut.playerPose = "sit";

  const cam = poseOut.camera;
  cam.dist = 8.4 + speedRatio * 1.6;
  cam.pitch = 0.23 + speedRatio * 0.04;
  cam.fov = 49 + speedRatio * 3.5;
  cam.followYawStrength = 1.55;
  cam.targetHeight = 1.15;

  const splashIntensity = chimeTriggered
    ? 1
    : Math.min(1, Math.abs(state.speed) * 0.24 + state.oarActivity * 0.35);

  return {
    pose: poseOut,
    chimeTriggered,
    shouldRecordTrip,
    splashIntensity,
  };
}
