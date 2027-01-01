import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import type { WorldRideInput } from "../activity-contract.js";
import { DEVIL_COURSES, DEVIL_PERFECT_SECONDS, devilGate, touchesChain } from "./devil.js";
import { insideStorm } from "./storm.js";

export const ANGEL_RINGS_ID = "angel-rings";
export const SKY = { x: 112, y: 32, z: 84 };
export const PERFECT_SECONDS = 13;

const STEER_SECONDS = 0.05;
const ACCELERATION = 300; // m/s². 기본 전진에서 최대 후진까지 0.1초.

function approach(value: number, target: number, step: number) {
  return value < target ? Math.min(value + step, target) : Math.max(value - step, target);
}

// 같은 음은 같은 번호·높이의 소리를 낸다. 2단계에서는 두 고리 중 하나를 고른다.
export const MELODY = [1, 3, 4, 2, 3] as const;
const COURSES = {
  1: { seconds: 45, spacing: 24, centers: [[0, 0], [5, 1], [-4, 2], [1, -2]] },
  2: { seconds: 32, spacing: 26, centers: [[-5.6, 0], [5.6, 1], [5.6, -2], [-5.6, 1], [5.6, 2]] },
  3: { seconds: 25, spacing: 28, centers: [[5, 0], [-4, 3], [-6, -2], [5, -1], [-3, 2], [2, 7]] },
} as const;

export type Outcome = "clear" | "storm" | "timeout" | "wrongNote" | "decoy" | "chain";
export type FlightEvent = "pass" | "miss" | "preview" | Outcome;

export class RingFlight {
  readonly course;
  readonly tier: WorldChallengeTier;
  readonly reduced: boolean;
  x = 0;
  y = 0;
  turn = 0;
  private climb = 0;
  distance = 0;
  seconds = 0;
  intro: number;
  preview = -1;
  speed = 0;
  passed = 0;
  misses = 0;
  rewind = 0;
  outcome: Outcome | null = null;
  after = 0;

  constructor(tier: WorldChallengeTier, reduced: boolean, readonly devil = false, readonly canReveal = false, readonly headwind = false) {
    this.tier = tier;
    this.course = devil ? DEVIL_COURSES[tier] : COURSES[tier];
    this.reduced = reduced;
    // 첫 먹구름까지 기본 속도로 3초. 그 뒤의 고리 간격과 속도는 유지한다.
    if (devil) this.distance = this.course.spacing - 36;
    else if (tier === 3) this.distance = -15;
    this.intro = !devil && tier === 2 ? 1 + MELODY.length * 0.55 : 1.4;
  }

  get revealing() {
    return this.canReveal && !this.devil && this.tier === 3 && this.outcome === "clear" && this.misses === 0;
  }

  get perfect(): boolean {
    const limit = this.devil ? DEVIL_PERFECT_SECONDS : PERFECT_SECONDS;
    return this.misses === 0 && (this.tier === 1 || (this.tier === 2 && this.seconds <= limit));
  }

  // 그리기와 판정 양쪽에서 같은 시각의 중심과 안쪽 반지름을 쓴다.
  gate(index: number, alternate = false) {
    if (this.devil) return devilGate(this.tier, index, this.seconds, this.reduced, alternate);
    const [cx, cy] = this.course.centers[index]!;
    const phase = this.seconds * 1.55 + index * 2.2;
    const swing = this.tier === 2 ? (this.reduced ? 0.5 : 1.15) : 0;
    const last = index === this.course.centers.length - 1;
    const portal = this.tier === 3 && last;
    const radius = this.tier === 1 ? 3.9 : this.tier === 2 ? 2.7 : portal ? 3.6 : 2.4 + 0.7 * Math.sin(phase);
    const note = this.tier === 2 ? MELODY[index]! : index + 1;
    return {
      x: (alternate ? -cx : cx) + swing * Math.sin(phase),
      y: cy + swing * Math.cos(phase),
      distance: (index + 1) * this.course.spacing,
      radius, portal, chainY: null, note: alternate ? note % 4 + 1 : note,
    };
  }

  storm(index: number) {
    if (this.devil || this.tier !== 3 || index === this.course.centers.length - 1) return null;
    const gate = this.gate(index);
    return { x: gate.x - Math.sign(gate.x) * 5.6, y: gate.y, distance: gate.distance - 5 };
  }

  private finish(outcome: Outcome) {
    this.outcome = outcome;
    return outcome;
  }

  step(input: WorldRideInput): FlightEvent | null {
    const { dt } = input;
    if (this.outcome) {
      this.after += dt;
      this.speed = 0;
      return null;
    }
    if (this.intro > 0) {
      this.intro = Math.max(0, this.intro - dt);
      if (!this.devil && this.tier === 2 && this.intro <= (MELODY.length - this.preview - 1) * 0.55 && this.preview < MELODY.length - 1) {
        this.preview++;
        return "preview";
      }
      return null;
    }
    this.seconds += dt;
    if (this.seconds >= this.course.seconds) return this.finish("timeout");

    this.turn = approach(this.turn, input.turn, dt / STEER_SECONDS);
    this.climb = approach(this.climb, input.forward, dt / STEER_SECONDS);
    this.x = Math.max(-10, Math.min(10, this.x + this.turn * 9 * dt));
    this.y = Math.max(-6, Math.min(10, this.y + this.climb * 6.5 * dt));
    if (this.rewind > 0) {
      // 방향을 바꾸는 동안 더 나간 거리도 되돌린다. 끝에서는 제동 거리(v²/2a)를 따라 멈춘다.
      const speed = approach(this.speed, -18, ACCELERATION * dt);
      const brakeSpeed = Math.max(0, Math.sqrt(2 * ACCELERATION * this.rewind) - ACCELERATION * dt);
      const remaining = Math.max(this.rewind + speed * dt, brakeSpeed ** 2 / (2 * ACCELERATION));
      this.distance += remaining - this.rewind;
      this.rewind = remaining;
      this.speed = Math.max(speed, -brakeSpeed);
      return null;
    }
    this.speed = approach(this.speed, input.action ? 3 : input.boost ? 18 : 12, ACCELERATION * dt);
    this.distance += (this.speed - (this.headwind ? 1.5 : 0)) * dt;
    const storm = this.storm(this.passed);
    if (storm && insideStorm(this.x - storm.x, this.y - storm.y, storm.distance - this.distance)) {
      return this.finish("storm");
    }
    const gate = this.gate(this.passed);
    if (this.distance < gate.distance) return null;
    if (Math.hypot(this.x - gate.x, this.y - gate.y) > gate.radius) {
      if (this.devil ? this.tier === 1 : this.tier === 2) {
        const other = this.gate(this.passed, true);
        if (Math.hypot(this.x - other.x, this.y - other.y) <= other.radius) return this.finish(this.devil ? "decoy" : "wrongNote");
      }
      // 빗나가면 바람이 한 번 밀어낸다. 이미 통과한 고리는 유지한다.
      this.misses++;
      this.rewind = 14;
      return "miss";
    }
    if (touchesChain(gate, this.y)) {
      return this.finish("chain");
    }
    this.passed++;
    if (this.passed === this.course.centers.length) return this.finish("clear");
    return "pass";
  }
}
