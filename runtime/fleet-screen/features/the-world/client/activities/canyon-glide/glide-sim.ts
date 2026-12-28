/**
 * 활공 움직임. 높이와 속도를 서로 바꾸는 단순한 에너지 모형이다.
 * 코를 숙이면 빨라지고, 들면 그 속도로 솟았다가 느려진다. 느린 채 버티면 돛이 풀려 내려앉는다.
 */
import { BULLSEYE, TOWER, type GlideCourse, type GlideRing } from "./glide-courses.js";
import { glideBlocked, glideFloor, glideOverWater } from "./glide-space.js";

const GRAVITY = 9.8;
const TRIM_SPEED = 11.5;
const TRIM_SLOPE = -0.13;
const DRAG = (GRAVITY * Math.sin(-TRIM_SLOPE)) / (TRIM_SPEED * TRIM_SPEED);
const MAX_SPEED = 23;
const STALL_SPEED = 7.2;
const MAX_BANK = 0.82;
const TURN_RATE = 1.2;
const RING_RADIUS = 2.6;
const LAND_SLIDE_SEC = 1.5;
const EDGE_RADIUS = 150;
const CEILING = 62;

export interface GlideInput {
  /** +1 코 숙이기, -1 코 들기. */
  readonly forward: number;
  /** +1 오른쪽. */
  readonly turn: number;
  readonly brake: boolean;
}

export type GlideFailure = "water" | "rock" | "offTarget" | "rings" | "strayed";
export type RingState = "ahead" | "passed" | "missed" | "shocked";

export interface GlideOutcome {
  readonly success: boolean;
  readonly perfect: boolean;
  readonly failure: GlideFailure | null;
  readonly rings: number;
  readonly total: number;
  /** 과녁 중심까지 거리. 과녁에 닿지 않았으면 null. */
  readonly miss: number | null;
  readonly seconds: number;
}

export interface GlideState {
  x: number; y: number; z: number;
  yaw: number; slope: number; bank: number; speed: number;
  /** 상승 기류 속에 있는 정도(m/s). */
  lift: number;
  mist: number;
  time: number;
  next: number;
  passed: number;
  readonly rings: RingState[];
  /** 이번 걸음에 지나온 고리와 결과. */
  hit: { index: number; state: RingState } | null;
  /** 남은 스침 횟수와, 방금 스쳤을 때 다시 부딪히지 않는 시간. */
  bumps: number;
  dazed: number;
  bumped: boolean;
  landed: boolean;
  crashed: boolean;
  outcome: GlideOutcome | null;
  /** 끝난 뒤 흐른 시간. */
  after: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const ease = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);

export function ringAt(ring: GlideRing, time: number, out: { x: number; y: number; z: number }): typeof out {
  const s = ring.sway;
  const k = s ? Math.sin((time / s.period) * Math.PI * 2 + s.phase) : 0;
  out.x = ring.x + (s?.x ?? 0) * k;
  out.y = ring.y + (s?.y ?? 0) * k;
  out.z = ring.z + (s?.z ?? 0) * k;
  return out;
}

/** 0 = 잠잠, 0~1 = 곧 번개가 침, 1 = 번개가 흐름. */
export function ringCharge(ring: GlideRing, time: number): number {
  const s = ring.spark;
  if (!s) return 0;
  const t = (((time + s.phase) % s.period) + s.period) % s.period;
  if (t < s.hot) return 1;
  return clamp(1 - (s.period - t) / 0.7, 0, 0.99);
}

export function createGlideState(course: GlideCourse): GlideState {
  return {
    x: TOWER.x + Math.sin(TOWER.yaw) * 5,
    y: TOWER.y + TOWER.deck,
    z: TOWER.z + Math.cos(TOWER.yaw) * 5,
    yaw: TOWER.yaw, slope: -0.05, bank: 0, speed: 9.5, lift: 0, mist: 0, time: 0, next: 0, passed: 0,
    rings: course.rings.map(() => "ahead" as RingState),
    hit: null, bumps: course.bumps, dazed: 0, bumped: false, landed: false, crashed: false, outcome: null, after: 0,
  };
}

const p = { x: 0, y: 0, z: 0 };

export function stepGlide(s: GlideState, course: GlideCourse, input: GlideInput, dtRaw: number): void {
  // 긴 프레임에서도 고리와 얇은 바위를 건너뛰지 않게 나눠 걷는다.
  let left = Math.min(dtRaw, 0.12);
  s.hit = null;
  s.bumped = false;
  while (left > 0) {
    const dt = Math.min(left, 1 / 60);
    left -= dt;
    walk(s, course, input, dt);
  }
}

function finish(s: GlideState, course: GlideCourse, failure: GlideFailure | null, miss: number | null): void {
  const total = course.rings.length;
  const short = failure === null && s.passed < course.need;
  s.outcome = {
    success: failure === null && !short,
    // 완벽 조건은 1·2단계에만 있다.
    perfect: course.id < 3 && failure === null && s.passed === total && miss !== null && miss <= course.target.r * BULLSEYE,
    failure: short ? "rings" : failure,
    rings: s.passed, total, miss, seconds: s.time,
  };
}

/** 바위에 스치면 트인 쪽으로 튕겨 나온다. 버틸 횟수가 없거나 사방이 막혔으면 false. */
function bounce(s: GlideState, ox: number, oy: number, oz: number): boolean {
  if (s.dazed <= 0 && s.bumps <= 0) return false;
  for (const turn of [0.5, 0.9, 1.4, 2, 2.6, Math.PI]) {
    for (const side of [1, -1]) {
      const yaw = s.yaw + turn * side;
      let open = true;
      for (const d of [2.5, 5, 8]) {
        const x = ox + Math.sin(yaw) * d;
        const z = oz + Math.cos(yaw) * d;
        if (glideBlocked(x, oy, z) || glideFloor(x, z) > oy) open = false;
      }
      if (!open) continue;
      if (s.dazed <= 0) {
        s.bumps -= 1;
        s.bumped = true;
        s.speed = Math.max(STALL_SPEED + 1.5, s.speed * 0.7);
      }
      s.dazed = 0.7;
      s.x = ox;
      s.y = oy;
      s.z = oz;
      s.yaw = yaw;
      s.bank = 0;
      s.slope = Math.max(s.slope, 0.12);
      return true;
    }
  }
  return false;
}

function walk(s: GlideState, course: GlideCourse, input: GlideInput, dt: number): void {
  s.time += dt;
  if (s.outcome) {
    s.after += dt;
    if (s.landed) {
      const slide = Math.max(0, 1 - s.after / LAND_SLIDE_SEC);
      s.speed *= Math.exp(-5 * dt);
      s.x += Math.sin(s.yaw) * s.speed * slide * dt;
      s.z += Math.cos(s.yaw) * s.speed * slide * dt;
      s.slope += (0 - s.slope) * ease(9, dt);
      s.bank += (0 - s.bank) * ease(9, dt);
    } else {
      // 부딪힌 뒤에는 돛을 낙하산처럼 펴고 살며시 내려앉는다.
      s.speed *= Math.exp(-3 * dt);
      s.y = Math.max(glideFloor(s.x, s.z), s.y - 2.6 * dt);
      s.slope += (0 - s.slope) * ease(4, dt);
      s.bank += (0 - s.bank) * ease(4, dt);
    }
    return;
  }

  s.dazed = Math.max(0, s.dazed - dt);
  const steer = clamp(input.turn, -1, 1);
  s.bank += (steer * MAX_BANK - s.bank) * ease(steer === 0 ? 5 : 4.2, dt);
  s.yaw -= (s.bank / MAX_BANK) * TURN_RATE * dt;

  const stall = clamp((STALL_SPEED + 2 - s.speed) / 2, 0, 1);
  let aim = TRIM_SLOPE;
  if (input.forward > 0) aim -= 0.5 * input.forward;
  if (input.forward < 0) aim -= 0.62 * input.forward;
  if (input.brake) aim -= 0.16;
  aim += (-0.3 - aim) * stall * (aim > -0.3 ? 1 : 0);
  s.slope += (aim - s.slope) * ease(2.7, dt);

  const drag = DRAG * s.speed * s.speed * (input.brake ? 3.2 : 1) * (1 + Math.abs(s.bank) * 0.35);
  s.speed = clamp(s.speed + (-GRAVITY * Math.sin(s.slope) - drag) * dt, 4.5, MAX_SPEED);

  let up = 0;
  for (const t of course.thermals) {
    const dx = s.x - t.x;
    const dz = s.z - t.z;
    const along = (dx * Math.sin(t.yaw) + dz * Math.cos(t.yaw)) / t.a;
    const across = (dx * Math.cos(t.yaw) - dz * Math.sin(t.yaw)) / t.b;
    const d = along * along + across * across;
    if (d < 1) up = Math.max(up, t.lift * Math.min(1, (1 - d) * 2.2) * clamp((t.top - s.y) / 5, 0, 1));
  }
  s.lift += (up - s.lift) * ease(3.5, dt);

  let wx = Math.sin(s.time * 1.7) * course.gust * 0.6;
  let wy = Math.sin(s.time * 2.3 + 1) * course.gust * 0.5;
  let wz = Math.sin(s.time * 1.3 + 2) * course.gust * 0.6;
  let mist = 0;
  for (const w of course.winds) {
    const k = clamp((1 - Math.hypot(s.x - w.x, s.z - w.z) / w.r) * 2.5, 0, 1);
    if (k === 0) continue;
    const blow = k * (w.period ? 0.6 + 0.4 * Math.sin((s.time / w.period) * Math.PI * 2) : 1);
    wx += w.wx * blow;
    wy += w.wy * blow;
    wz += w.wz * blow;
    if (w.mist && s.y < 24) mist = Math.max(mist, k);
  }
  s.mist += (mist - s.mist) * ease(3, dt);

  const flat = Math.cos(s.slope) * s.speed;
  const ox = s.x;
  const oy = s.y;
  const oz = s.z;
  s.x += (Math.sin(s.yaw) * flat + wx) * dt;
  s.y = Math.min(CEILING, s.y + (Math.sin(s.slope) * s.speed + s.lift + wy) * dt);
  s.z += (Math.cos(s.yaw) * flat + wz) * dt;

  for (let i = 0; i < course.rings.length; i += 1) {
    if (s.rings[i] !== "ahead") continue;
    const ring = course.rings[i]!;
    ringAt(ring, s.time, p);
    const nx = Math.sin(ring.yaw);
    const nz = Math.cos(ring.yaw);
    const before = (ox - p.x) * nx + (oz - p.z) * nz;
    const now = (s.x - p.x) * nx + (s.z - p.z) * nz;
    if (before > 0 || now <= 0) continue;
    const k = before / (before - now || 1);
    // 몸의 한가운데(발에서 0.9m 위)로 본다.
    const off = Math.hypot(ox + (s.x - ox) * k - p.x, oy + (s.y - oy) * k + 0.9 - p.y, oz + (s.z - oz) * k - p.z);
    if (off > 24) continue;
    const inside = off < RING_RADIUS * course.ringScale + 0.15;
    const state: RingState = !inside ? "missed" : ringCharge(ring, s.time) === 1 ? "shocked" : "passed";
    s.rings[i] = state;
    s.hit = { index: i, state };
    if (state === "passed") {
      s.passed += 1;
      s.speed = Math.min(MAX_SPEED, s.speed + 1.6);
    } else if (state === "shocked") {
      s.speed = Math.max(STALL_SPEED + 1, s.speed * 0.75);
      s.yaw += (i % 2 ? 1 : -1) * 0.22;
    }
  }
  while (s.next < s.rings.length && s.rings[s.next] !== "ahead") s.next += 1;

  const t = course.target;
  const miss = Math.hypot(s.x - t.x, s.z - t.z);
  if (miss <= t.r && s.y <= t.y + 0.15 && oy > t.y - 1.5) {
    s.y = t.y;
    s.landed = true;
    finish(s, course, null, miss);
    return;
  }
  if (Math.hypot(s.x, s.z) > EDGE_RADIUS) {
    s.crashed = true;
    finish(s, course, "strayed", null);
    return;
  }
  const floor = glideFloor(s.x, s.z);
  if (s.y <= floor + 0.1) {
    const cliff = floor - glideFloor(ox, oz) > 0.8 || floor - s.y > 0.8;
    const wet = glideOverWater(s.x, s.z);
    if (cliff) {
      if (bounce(s, ox, oy, oz)) return;
      s.x = ox;
      s.z = oz;
      s.crashed = true;
      finish(s, course, "rock", null);
    } else {
      s.y = floor;
      s.landed = !wet;
      s.crashed = wet;
      finish(s, course, wet ? "water" : "offTarget", null);
    }
    return;
  }
  if (glideBlocked(s.x, s.y, s.z)) {
    if (bounce(s, ox, oy, oz)) return;
    s.x = ox;
    s.y = oy;
    s.z = oz;
    s.crashed = true;
    finish(s, course, "rock", null);
  }
}
