import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import type { WorldRideInput } from "../activity-contract.js";

/** 포대 기준 좌우와 북쪽 거리(m). 부두와 북쪽 항모 사이, 외항 파도타기 도착선 서쪽이다. */
export interface Aim {
  x: number;
  range: number;
}

interface Target extends Aim {
  home: number;
  down: boolean;
}

export interface Shot extends Aim {
  age: number;
  duration: number;
}

export type Impact = "hit" | "miss" | "damage";
export const COUNTER_TIME = 5;
export const INCOMING_TIME = 0.95;
const layouts = {
  1: [[-7, 18], [0, 23], [8, 29]],
  2: [[-6, 18], [5, 18], [-10, 30], [0, 27], [10, 30]],
  3: [[0, 25]],
} as const;

export class SaluteRound {
  readonly aim: Aim = { x: 0, range: 23 };
  readonly targets: Target[];
  readonly goal: number;
  readonly limit: number;
  fired = 0;
  hits = 0;
  hearts = 3;
  time = 0;
  shot: Shot | null = null;
  incoming: Shot | null = null;
  counter = COUNTER_TIME;
  outcome: "clear" | "empty" | "sunk" | null = null;
  sinceEnd = 0;
  private released = false;

  constructor(readonly tier: WorldChallengeTier) {
    this.targets = layouts[tier].map(([x, range]) => ({ x, range, home: x, down: false }));
    this.goal = tier === 3 ? 5 : this.targets.length;
    this.limit = tier === 1 ? 5 : tier === 2 ? 8 : Infinity;
  }

  get perfect() {
    return this.tier < 3 && this.hits === this.fired - (this.shot ? 1 : 0);
  }

  private moveTargets() {
    if (this.tier === 1) return;
    this.targets.forEach((target, i) => {
      if (this.tier === 3) {
        target.x = 8 * Math.sin(this.time * 0.62);
        target.range = 26 + 3 * Math.sin(this.time * 0.83);
      } else {
        target.x = target.home + 2.9 * Math.sin(this.time * (0.77 + 0.08 * i) + i * 1.7);
      }
    });
  }

  /** 착탄할 때의 위치로 판정한다. 포탄이 날아가는 동안에도 다음 발을 조준할 수 있다. */
  private resolve(shot: Shot): Impact {
    const ship = this.tier === 3;
    const hit = this.targets.find(t => !t.down &&
      ((t.x - shot.x) / (ship ? 4.8 : 2.15)) ** 2 + ((t.range - shot.range) / (ship ? 2.6 : 2.15)) ** 2 <= 1);
    if (hit) {
      this.hits++;
      hit.down = !ship;
      if (ship && !this.incoming) this.counter = COUNTER_TIME;
    }
    if (this.hits === this.goal) this.outcome = "clear";
    else if (this.fired >= this.limit) this.outcome = "empty";
    return hit ? "hit" : "miss";
  }

  step(input: WorldRideInput, impact: (kind: Impact, aim: Aim) => void) {
    const { dt, turn, forward, action, actionEdge } = input;
    if (this.outcome) {
      this.sinceEnd += dt;
      return;
    }
    this.time += dt;
    this.moveTargets();
    this.aim.range = Math.max(14, Math.min(34, this.aim.range + forward * dt * 10));
    // 가까운 사거리에서 화면 밖이나 우현 정박지로 조준하지 않는다.
    const span = 0.43 * (8 + this.aim.range);
    this.aim.x = Math.max(-span, Math.min(span * 0.88, this.aim.x + turn * dt * 13));
    if (!action) this.released = true;
    if (!this.shot && actionEdge && this.released) {
      this.fired++;
      this.shot = { ...this.aim, duration: 0.36 + Math.hypot(this.aim.range, this.aim.x) * 0.011, age: 0 };
    }
    if (this.shot && (this.shot.age += dt) >= this.shot.duration) {
      const shot = this.shot;
      this.shot = null;
      impact(this.resolve(shot), shot);
    }
    if (this.tier !== 3 || this.outcome) return;
    if (this.incoming) {
      this.incoming.age += dt;
      if (this.incoming.age >= INCOMING_TIME) {
        this.incoming = null;
        this.counter = COUNTER_TIME;
        if (--this.hearts === 0) this.outcome = "sunk";
        impact("damage", { x: 0, range: 0 });
      }
    } else if ((this.counter -= dt) <= 0) {
      const { x, range } = this.targets[0]!;
      this.incoming = { x, range, age: 0, duration: INCOMING_TIME };
    }
  }
}
