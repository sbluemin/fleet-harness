import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import type { WorldRideInput } from "../activity-contract.js";

/** 포대 기준 좌우와 전방 거리(m). 부두와 북쪽 항모 사이, 외항 파도타기 도착선 서쪽이다. */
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
const COUNTER_TIME = 5;
const INCOMING_TIME = 0.95;
const RELOAD_TIME = 1.2;
export const DUEL_SHELLS = 10;

// 명중할 때마다 물길을 바꾼다. 첫 항로는 기본 사거리 밖이고 끝 두 항로는 서로 반대편이다.
const routes = [
  { side: 5, range: 28, span: 3 },
  { side: -5, range: 23, span: 3 },
  { side: 0, range: 30, span: 7.6 },
  { side: -5, range: 26, span: 3.5 },
  { side: 5, range: 21, span: 3 },
] as const;
const layouts = {
  1: [[-7, 18], [0, 23], [8, 29]],
  2: [[-6, 18], [5, 18], [-10, 30], [0, 27], [10, 30]],
  3: [[routes[0].side, routes[0].range]],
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
  reload = 0;
  sinceHit = Infinity;
  outcome: "clear" | "empty" | "sunk" | null = null;
  sinceEnd = 0;
  private released = false;

  constructor(readonly tier: WorldChallengeTier) {
    this.targets = layouts[tier].map(([x, range]) => ({ x, range, home: x, down: false }));
    this.goal = tier === 3 ? routes.length : this.targets.length;
    this.limit = tier === 1 ? 5 : tier === 2 ? 8 : DUEL_SHELLS;
  }

  get perfect() {
    return this.tier < 3 && this.hits === this.fired - (this.shot ? 1 : 0);
  }

  private moveTargets() {
    if (this.tier === 1) return;
    if (this.tier === 3) {
      // 피격 장면을 잠시 유지한 뒤 새 항로로 옮긴다.
      if (this.sinceHit < 0.32) return;
      const route = routes[this.hits]!;
      const ship = this.targets[0]!;
      ship.x = route.side + route.span * Math.sin(this.time * 0.98);
      ship.range = route.range + 1.9 * Math.sin(this.time * 1.16);
      return;
    }
    this.targets.forEach((target, i) => {
      target.x = target.home + 2.9 * Math.sin(this.time * (0.77 + 0.08 * i) + i * 1.7);
    });
  }

  /** 착탄할 때의 위치로 판정한다. 포탄이 날아가는 동안에도 다음 발을 조준할 수 있다. */
  private resolve(shot: Shot): Impact {
    const ship = this.tier === 3;
    const hit = this.targets.find(t => !t.down &&
      ((t.x - shot.x) / (ship ? 3.95 : 2.15)) ** 2 + ((t.range - shot.range) / (ship ? 2.2 : 2.15)) ** 2 <= 1);
    if (hit) {
      this.hits++;
      this.sinceHit = 0;
      hit.down = !ship;
      if (ship && !this.incoming) this.counter = COUNTER_TIME;
    }
    if (this.hits === this.goal) this.outcome = "clear";
    else if (this.fired >= this.limit) this.outcome = "empty";
    return hit ? "hit" : "miss";
  }

  step(input: WorldRideInput, impact: (kind: Impact, aim: Aim) => void) {
    const { dt, turn, forward, action, actionEdge } = input;
    this.sinceHit += dt;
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
    this.reload = Math.max(0, this.reload - dt);
    if (!this.shot && this.reload === 0 && actionEdge && this.released) {
      if (this.tier === 3) this.reload = RELOAD_TIME;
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
