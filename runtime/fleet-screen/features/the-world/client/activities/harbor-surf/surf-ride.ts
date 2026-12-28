/** 보드의 움직임과 판정(three 없음). 같은 입력이면 같은 결과가 나온다. */

import {
  FINISH_X, LANE_HALF, LANE_Z, SURF_STAGES, smooth, surfHeight, tunnelZ, type SurfStage, type SurfTier, type SurfWaves,
} from "./surf-course.js";

const TAU = Math.PI * 2;
const GRAVITY = 14;
export const COUNTDOWN_SEC = 3;
export const TUNNEL_HALF = 3.6;
/** 무너지는 물이 쫓아오는 속력. 벽을 긁으면 따라잡힌다. */
const COLLAPSE_SPEED = 14.4;

export interface SurfInput {
  /** -1(왼쪽) .. 1(오른쪽). */
  readonly turn: number;
  /** -1(속도 줄이기) .. 1(속도 내기). */
  readonly forward: number;
  readonly jump: boolean;
  /** 누르고 있으면 공중에서 보드를 잡는다. */
  readonly hold: boolean;
}

export type SurfEvent =
  | { readonly kind: "count"; readonly left: number }
  | { readonly kind: "go" | "jump" | "crestJump" | "splash" | "sketchy" | "miss" | "collapse" | "tunnelIn" | "tunnelOut" }
  | { readonly kind: "gate"; readonly index: number }
  | { readonly kind: "trick"; readonly turns: number; readonly grab: boolean; readonly points: number }
  | { readonly kind: "leap"; readonly points: number }
  | { readonly kind: "crash"; readonly hearts: number }
  | { readonly kind: "end"; readonly result: SurfResult };

export type SurfFailReason = "hearts" | "gates" | "tricks" | "tunnel";

export interface SurfResult {
  readonly tier: SurfTier;
  readonly success: boolean;
  readonly perfect: boolean;
  readonly gates: number;
  readonly tricks: number;
  readonly crashes: number;
  readonly seconds: number;
  readonly reason: SurfFailReason | null;
}

export interface SurfState {
  readonly stage: SurfStage;
  readonly waves: SurfWaves;
  phase: "count" | "ride" | "done";
  x: number;
  y: number;
  z: number;
  /** 진행 방향에서 오른쪽으로 튼 각도. */
  heading: number;
  speed: number;
  vy: number;
  airborne: boolean;
  airTime: number;
  spin: number;
  spinRate: number;
  /** 보드를 잡은 누적 시간과, 지금 잡고 있는지. */
  grab: number;
  grabbing: boolean;
  pitch: number;
  roll: number;
  /** 넘어져 구르는 남은 시간. */
  tumble: number;
  /** 넘어진 뒤 다시 부딪히지 않는 남은 시간. */
  guard: number;
  hearts: number;
  crashes: number;
  gates: number;
  gateState: ("ahead" | "passed" | "missed")[];
  barrelHit: boolean[];
  tricks: number;
  seconds: number;
  clock: number;
  collapseX: number | null;
  tunnelClear: boolean;
  result: SurfResult | null;
  sinceEnd: number;
}

export function createSurfState(tier: SurfTier): SurfState {
  const stage = SURF_STAGES[tier];
  return {
    stage,
    waves: { stage, time: 0, power: 0, focusX: stage.startX },
    phase: "count", x: stage.startX, y: 0, z: LANE_Z, heading: 0, speed: 0, vy: 0,
    airborne: false, airTime: 0, spin: 0, spinRate: 0, grab: 0, grabbing: false, pitch: 0, roll: 0, tumble: 0, guard: 0,
    hearts: 3, crashes: 0, gates: 0, gateState: stage.gates.map(() => "ahead"), barrelHit: stage.barrels.map(() => false),
    tricks: 0, seconds: 0, clock: 0, collapseX: null, tunnelClear: false, result: null, sinceEnd: 0,
  };
}

/** 완벽 성공이 아직 가능한지. 다 채웠으면 "done". */
export function surfPerfectOpen(s: SurfState): boolean | "done" {
  if (s.crashes > 0 || s.gateState.includes("missed")) return false;
  return s.gates === s.stage.gates.length && s.tricks >= s.stage.perfectTricks ? "done" : true;
}

/** 통은 너울에 밀려 제자리 둘레를 떠돈다. */
export function barrelAt(s: SurfState, i: number): { x: number; z: number } {
  const b = s.stage.barrels[i]!;
  return { x: b.x + Math.sin(s.clock * 0.5 + b.phase) * 1.6, z: b.z + Math.sin(s.clock * 0.62 + b.phase * 2) * 2.2 };
}

/** 마루에 얼마나 가까운가(0~1). 이때 뛰면 더 높이 솟는다. */
export function crestAt(s: SurfState): number {
  return smooth(0.55, 0.9, surfHeight(s.waves, s.x, s.z) / Math.max(0.1, s.stage.amp * 0.8));
}

function crash(s: SurfState, events: SurfEvent[]): void {
  s.hearts -= 1;
  s.crashes += 1;
  s.tumble = 1;
  s.guard = 2.2;
  s.speed *= 0.4;
  s.spin = s.spinRate = s.grab = 0;
  s.airborne = false;
  s.vy = 0;
  events.push({ kind: "crash", hearts: s.hearts });
}

function finish(s: SurfState, events: SurfEvent[]): void {
  const { need, tier, tunnel, perfectTricks } = s.stage;
  const reason: SurfFailReason | null = s.hearts <= 0 ? "hearts"
    : tunnel && !s.tunnelClear ? "tunnel"
      : s.gates < need.gates ? "gates"
        : s.tricks < need.tricks ? "tricks" : null;
  const success = reason === null;
  s.phase = "done";
  s.result = {
    tier, success, reason, gates: s.gates, tricks: s.tricks, crashes: s.crashes, seconds: s.seconds,
    perfect: success && s.crashes === 0 && s.gates === s.stage.gates.length && s.tricks >= perfectTricks,
  };
  events.push({ kind: "end", result: s.result });
}

function land(s: SurfState, surface: number, events: SurfEvent[]): void {
  s.airborne = false;
  s.y = surface;
  s.vy = 0;
  const turns = Math.round(Math.abs(s.spin) / TAU);
  const off = Math.abs(Math.abs(s.spin) - turns * TAU);
  const { grab } = s;
  s.spin = s.spinRate = s.grab = 0;
  // 보드를 잡은 채 내려오거나 덜 돌고 내려오면 넘어진다. 한 바퀴를 더 욕심낼지 고르는 자리다.
  if (off > 1.25 || (grab > 0.12 && s.grabbing)) {
    crash(s, events);
    return;
  }
  const base = turns * turns * 200 + Math.round(Math.min(1.4, grab) * 28) * 10;
  if (base > 0) {
    const sketchy = off > 0.7;
    const points = sketchy ? Math.round(base / 20) * 10 : base;
    s.tricks += points;
    if (sketchy) {
      s.speed *= 0.75;
      events.push({ kind: "sketchy" });
    }
    events.push({ kind: "trick", turns, grab: grab > 0.12, points });
  } else {
    events.push({ kind: "splash" });
  }
}

export function stepSurf(s: SurfState, input: SurfInput, dtRaw: number, events: SurfEvent[]): void {
  const dt = Math.min(0.05, Math.max(0, dtRaw));
  if (dt === 0) return;
  const { stage, waves } = s;
  s.clock += dt;
  waves.time += dt;
  waves.focusX = s.x;
  s.guard = Math.max(0, s.guard - dt);
  s.tumble = Math.max(0, s.tumble - dt);

  if (s.phase === "count") {
    const before = Math.ceil(COUNTDOWN_SEC - (s.clock - dt));
    const left = Math.ceil(COUNTDOWN_SEC - s.clock);
    waves.power = smooth(0, COUNTDOWN_SEC, s.clock);
    if (s.clock === dt) events.push({ kind: "count", left: COUNTDOWN_SEC });
    else if (left < before && left > 0) events.push({ kind: "count", left });
    if (left <= 0) {
      s.phase = "ride";
      s.speed = stage.speed * 0.6;
      events.push({ kind: "go" });
    }
  } else if (s.phase === "done") {
    s.sinceEnd += dt;
    waves.power = Math.max(0.12, waves.power - dt * 0.5);
  } else {
    s.seconds += dt;
  }

  const steer = s.phase === "ride" && s.tumble <= 0 ? input.turn : 0;
  const surfaceBefore = surfHeight(waves, s.x, s.z);
  const inTunnel = stage.tunnel !== null && s.x < stage.tunnel.x0 && s.x > stage.tunnel.x1;

  if (s.airborne) {
    s.spinRate += (steer * 9.6 - s.spinRate) * Math.min(1, dt * 9);
    s.spin += s.spinRate * dt;
    if (steer === 0) {
      // 손을 떼면 가까운 바른 자세로 천천히 돌아온다.
      const home = Math.round(s.spin / TAU) * TAU;
      s.spin += Math.max(-dt * 2.4, Math.min(dt * 2.4, home - s.spin));
    }
    if (input.hold && s.airTime > 0.22) s.grab += dt;
    s.grabbing = input.hold && s.airTime > 0.22;
    s.heading *= Math.exp(-dt * 1.2);
    s.airTime += dt;
  } else {
    s.heading += (steer * 0.8 - s.heading) * Math.min(1, dt * 6);
    const ahead = surfHeight(waves, s.x - 1.2, s.z);
    const boost = input.forward > 0 ? 3.4 : input.forward < 0 ? -4 : 0;
    const target = s.phase === "ride" ? stage.speed + boost : s.phase === "done" && s.x < FINISH_X + 4 ? Math.max(0, (s.x - FINISH_X + 26) * 0.5) : 0;
    s.speed += (target - s.speed) * Math.min(1, dt * (s.phase === "done" ? 2.4 : 1.25)) - ((ahead - surfaceBefore) / 1.2) * 7 * dt;
    s.speed = Math.max(s.phase === "ride" ? 3.5 : 0, s.speed);
  }

  s.x -= Math.cos(s.heading) * s.speed * dt;
  s.z -= Math.sin(s.heading) * s.speed * dt;

  if (inTunnel) {
    const center = tunnelZ(stage, s.x);
    const off = s.z - center;
    if (Math.abs(off) > TUNNEL_HALF) {
      s.z = center + Math.sign(off) * TUNNEL_HALF;
      s.speed = Math.max(8, s.speed - 15 * dt);
    }
  } else {
    const off = s.z - LANE_Z;
    if (Math.abs(off) > LANE_HALF) {
      s.z = LANE_Z + Math.sign(off) * LANE_HALF;
      s.speed *= Math.exp(-dt * 0.5);
    }
  }

  const surface = surfHeight(waves, s.x, s.z);
  if (s.airborne) {
    s.vy -= GRAVITY * dt;
    s.y += s.vy * dt;
    if (inTunnel) s.y = Math.min(s.y, 2.4);
    if (s.y <= surface) land(s, surface, events);
  } else {
    const lift = (surface - surfaceBefore) / dt;
    s.y = surface;
    if (s.phase === "ride" && input.jump && s.tumble <= 0) {
      const crest = crestAt(s);
      s.airborne = true;
      s.airTime = 0;
      s.grabbing = false;
      s.vy = inTunnel ? 3.6 : Math.max(0, lift) * 0.5 + 5 + crest * (1.5 + stage.amp * 0.84);
      events.push({ kind: crest > 0.55 && !inTunnel ? "crestJump" : "jump" });
    }
  }

  const behind = surfHeight(waves, s.x + 1.1, s.z);
  const front = surfHeight(waves, s.x - 1.1, s.z);
  const pitchTo = s.airborne ? Math.max(-0.5, Math.min(0.5, -s.vy * 0.05)) : -Math.atan2(front - behind, 2.2);
  s.pitch += (pitchTo - s.pitch) * Math.min(1, dt * 12);
  s.roll += (s.heading * 0.8 - s.roll) * Math.min(1, dt * 9);

  if (s.phase !== "ride") return;

  stage.gates.forEach((gate, i) => {
    if (s.gateState[i] !== "ahead" || s.x > gate.x) return;
    const passed = Math.abs(s.z - gate.z) <= gate.half;
    s.gateState[i] = passed ? "passed" : "missed";
    if (passed) {
      s.gates += 1;
      events.push({ kind: "gate", index: i });
    } else events.push({ kind: "miss" });
  });

  for (let i = 0; i < stage.barrels.length; i += 1) {
    if (s.barrelHit[i] || Math.abs(stage.barrels[i]!.x - s.x) > 4) continue;
    const b = barrelAt(s, i);
    if (Math.abs(b.x - s.x) > 1.1 || Math.abs(b.z - s.z) > 1.35) continue;
    if (s.y > surface + 0.95) {
      s.barrelHit[i] = true;
      s.tricks += 100;
      events.push({ kind: "leap", points: 100 });
    } else if (s.guard <= 0) {
      s.barrelHit[i] = true;
      crash(s, events);
    }
  }

  if (stage.tunnel) {
    if (s.collapseX === null && s.x < stage.tunnel.x0) {
      s.collapseX = stage.tunnel.x0 + 16;
      events.push({ kind: "tunnelIn" });
    }
    if (s.collapseX !== null && !s.tunnelClear) {
      s.collapseX -= COLLAPSE_SPEED * dt;
      if (s.x <= stage.tunnel.x1) {
        s.tunnelClear = true;
        events.push({ kind: "tunnelOut" });
      } else if (s.collapseX < s.x + 1.2) {
        // 물에 맞고도 하트가 남으면 다시 앞서 나갈 기회를 준다.
        events.push({ kind: "collapse" });
        crash(s, events);
        s.speed = 12;
        s.collapseX = s.x + 20;
      }
    } else if (s.collapseX !== null) {
      s.collapseX = Math.max(stage.tunnel.x1 - 20, s.collapseX - COLLAPSE_SPEED * dt);
    }
  }

  if (s.hearts <= 0 || s.x <= FINISH_X) finish(s, events);
}
