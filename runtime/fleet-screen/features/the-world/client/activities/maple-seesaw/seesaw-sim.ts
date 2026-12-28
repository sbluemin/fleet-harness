import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import { SEESAW_PIVOT_Y } from "./court.js";

/**
 * 널뛰기 규칙. 좌표는 놀이마당 기준이다(x: 널 방향, y: 바닥에서 위로).
 * 제독은 -x 끝, 사령관은 +x 끝에서 뛴다. 누가 내려오든 널에 닿는 순간이 구를 박자다.
 * 박자가 맞을수록 호흡이 쌓이고, 쌓인 호흡이 다음 높이를 정한다.
 */

export type Jumper = "admiral" | "commander";
export type Grade = "perfect" | "good" | "miss";

export const PAD_X = 2.88;
const GRAVITY = 18;
export const TILT_MAX = 0.2;
/** 널 끝이 올라갔을 때와 내려갔을 때 딛는 면의 높이. */
export const PAD_HIGH = SEESAW_PIVOT_Y + 0.12 + PAD_X * Math.sin(TILT_MAX);
export const PAD_LOW = SEESAW_PIVOT_Y + 0.12 - PAD_X * Math.sin(TILT_MAX);
const STEER_SPEED = 4.2;
const STEER_LIMIT = 2.7;
/** 등불에 몸이 닿았다고 보는 거리. */
const CATCH_X = 0.85;
const CATCH_Y = 0.95;
const BODY_Y = 0.55;
/** 내려앉을 때 널 끝에서 이만큼 벗어나면 비틀거린다. */
export const LAND_TOLERANCE = 0.8;
export const TRICK_SEC = 0.62;
const EARLY_SEC = 0.5;
const FINISH_SEC = 1.5;

export interface SeesawTierSpec {
  readonly tier: WorldChallengeTier;
  /** 제독이 솟는 횟수. */
  readonly flights: number;
  readonly lanternGoal: number;
  readonly trickGoal: number;
  readonly hearts: number;
  readonly perfectSec: number;
  readonly goodSec: number;
  readonly baseHeight: number;
  readonly gain: number;
  readonly maxFlow: number;
  /** 사령관이 솟는 높이의 비율. 높은 단계에서 기다리는 시간을 줄인다. */
  readonly partnerScale: number;
  readonly wind: number;
  readonly chain: boolean;
}

export const SEESAW_TIERS: Record<WorldChallengeTier, SeesawTierSpec> = {
  1: {
    tier: 1, flights: 8, lanternGoal: 5, trickGoal: 0, hearts: 4, perfectSec: 0.1, goodSec: 0.24,
    baseHeight: 2.6, gain: 0.42, maxFlow: 8, partnerScale: 1, wind: 0, chain: false,
  },
  2: {
    tier: 2, flights: 10, lanternGoal: 7, trickGoal: 8, hearts: 3, perfectSec: 0.085, goodSec: 0.2,
    baseHeight: 4.6, gain: 0.7, maxFlow: 10, partnerScale: 0.85, wind: 1.5, chain: false,
  },
  3: {
    tier: 3, flights: 12, lanternGoal: 60, trickGoal: 12, hearts: 3, perfectSec: 0.07, goodSec: 0.165,
    baseHeight: 8, gain: 2.5, maxFlow: 13, partnerScale: 0.5, wind: 2.1, chain: true,
  },
};

export interface SkyLantern {
  readonly x: number;
  readonly y: number;
  readonly flight: number;
  state: "waiting" | "caught" | "gone";
}

interface Body {
  x: number;
  y: number;
  vy: number;
  spin: number;
  trick: number;
}

export type SeesawEvent =
  | { readonly kind: "beat"; readonly by: Jumper; readonly grade: Grade; readonly height: number }
  | { readonly kind: "lantern"; readonly x: number; readonly y: number; readonly count: number }
  | { readonly kind: "trick"; readonly by: Jumper }
  | { readonly kind: "wobble" }
  | { readonly kind: "end"; readonly result: SeesawResult };

export interface SeesawResult {
  readonly tier: WorldChallengeTier;
  readonly success: boolean;
  readonly perfect: boolean;
  readonly lanterns: number;
  readonly lanternTotal: number;
  readonly tricks: number;
  readonly bestFlow: number;
  readonly topHeight: number;
  readonly reason: "clear" | "hearts" | "short";
}

export interface SeesawInput {
  readonly dt: number;
  readonly steer: number;
  readonly beat: boolean;
  readonly trick: boolean;
}

const noise = (i: number, seed: number): number => {
  const n = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
  return n - Math.floor(n);
};

export type SeesawSim = ReturnType<typeof createSeesawSim>;

export function createSeesawSim(tier: WorldChallengeTier, seed: number) {
  const spec = SEESAW_TIERS[tier];
  const admiral: Body = { x: -PAD_X, y: PAD_LOW, vy: 0, spin: 0, trick: 0 };
  const commander: Body = { x: PAD_X, y: PAD_HIGH, vy: 0, spin: 0, trick: 0 };
  const lanterns: SkyLantern[] = [];
  let flyer: Jumper = "commander";
  let airTime = 0;
  let flight = 0;
  let flow = 0;
  let bestFlow = 0;
  let hearts = spec.hearts;
  let caught = 0;
  let tricks = 0;
  let lanternTotal = 0;
  let topHeight = 0;
  let tilt = TILT_MAX;
  /** 내려앉기 전에 미리 누른 박자. */
  let press: number | null = null;
  /** 널에 닿은 뒤 늦은 박자를 기다린 시간. */
  let waiting: number | null = null;
  let slipped = false;
  let wind = 0;
  let clock = 0;
  let endAge: number | null = null;
  let ended = false;
  let missed = 0;
  let events: SeesawEvent[] = [];

  const body = (who: Jumper): Body => (who === "admiral" ? admiral : commander);
  const home = (who: Jumper): number => (who === "admiral" ? -PAD_X : PAD_X);
  const heightAt = (value: number, by: Jumper): number =>
    (spec.baseHeight + spec.gain * Math.min(spec.maxFlow, value)) * (by === "commander" ? spec.partnerScale : 1);
  const timeToLand = (b: Body): number =>
    (b.vy + Math.sqrt(Math.max(0, b.vy * b.vy + 2 * GRAVITY * (b.y - PAD_HIGH)))) / GRAVITY;

  // 1·2단계의 등불은 미리 떠 있다. 박자를 놓치지 않으면 꼭 닿는 높이다.
  if (!spec.chain) {
    for (let i = 0; i < spec.flights; i += 1) {
      const side = i % 2 ? 1 : -1;
      const offset = side * (spec.wind ? 1.1 + noise(i, seed) * 1.1 : 0.45);
      const reach = PAD_LOW + BODY_Y + heightAt(i + 0.5, "admiral");
      lanterns.push({ x: -PAD_X + offset, y: reach - 0.35 - noise(i, seed + 5) * 0.5, flight: i, state: "waiting" });
    }
    lanternTotal = lanterns.length;
  }

  function hangChain(vy: number): void {
    const total = (vy + Math.sqrt(vy * vy - 2 * GRAVITY * (PAD_HIGH - PAD_LOW))) / GRAVITY;
    const count = Math.max(3, Math.min(8, Math.round(total / 0.52)));
    let x = 0;
    for (let i = 0; i < count; i += 1) {
      const t = total * (0.24 + 0.56 * (i / (count - 1)));
      const step = (total * 0.56) / (count - 1);
      const dir = noise(flight * 9 + i, seed) > 0.5 ? 1 : -1;
      const want = x + dir * step * STEER_SPEED * (0.4 + 0.25 * noise(flight * 7 + i, seed + 2));
      const back = (total - t) * STEER_SPEED * 0.6;
      const limit = Math.min(STEER_LIMIT - 0.3, back);
      x = Math.max(-limit, Math.min(limit, Math.abs(want) > limit ? x - (want - x) : want));
      lanterns.push({ x: -PAD_X + x, y: PAD_LOW + vy * t - (GRAVITY * t * t) / 2 + BODY_Y, flight, state: "waiting" });
    }
    lanternTotal += count;
  }

  function launch(by: Jumper, height: number): void {
    const b = body(by);
    b.x = home(by);
    b.y = PAD_LOW;
    b.vy = Math.sqrt(2 * GRAVITY * height);
    b.spin = 0;
    b.trick = 0;
    flyer = by;
    airTime = 0;
    press = null;
    waiting = null;
    slipped = false;
    if (by === "admiral") {
      topHeight = Math.max(topHeight, height);
      wind = spec.wind * (noise(flight, seed + 9) > 0.5 ? 1 : -1) * (0.6 + 0.4 * noise(flight, seed + 4));
      if (spec.chain) hangChain(b.vy);
    }
  }

  function finish(reason: SeesawResult["reason"]): void {
    if (ended) return;
    ended = true;
    endAge = 0;
    const success = reason === "clear";
    events.push({ kind: "end", result: {
      tier, success, lanterns: caught, lanternTotal, tricks, bestFlow, topHeight, reason,
      perfect: success && missed === 0 && caught === lanternTotal && tricks >= Math.max(spec.trickGoal, spec.trickGoal && spec.flights),
    } });
  }

  function settle(by: Jumper, timing: number | null): void {
    const off = timing === null ? Infinity : Math.abs(timing);
    const grade: Grade = slipped || off > spec.goodSec ? "miss" : off <= spec.perfectSec ? "perfect" : "good";
    if (grade === "miss") {
      flow = Math.max(0, flow - 2.5);
      hearts -= 1;
      missed += 1;
    } else {
      flow = Math.min(spec.maxFlow, flow + (grade === "perfect" ? 1 : 0.5));
      bestFlow = Math.max(bestFlow, flow);
    }
    const next: Jumper = by === "admiral" ? "commander" : "admiral";
    const height = heightAt(flow, next) * (grade === "miss" ? 0.55 : 1);
    events.push({ kind: "beat", by, grade, height });
    body(by).y = PAD_LOW;
    body(by).vy = 0;
    if (hearts <= 0) return finish("hearts");
    if (by === "admiral") {
      for (const l of lanterns) if (l.flight === flight && l.state === "waiting") l.state = "gone";
      flight += 1;
      if (flight >= spec.flights) {
        return finish(caught >= spec.lanternGoal && tricks >= spec.trickGoal ? "clear" : "short");
      }
    }
    launch(next, height);
  }

  // 사령관이 먼저 가볍게 솟아 첫 박자를 보여 준다.
  launch("commander", 2.2);

  return {
    spec,
    admiral,
    commander,
    lanterns,
    get flyer() { return flyer; },
    get tilt() { return tilt; },
    get flow() { return flow; },
    get hearts() { return hearts; },
    get caught() { return caught; },
    get tricks() { return tricks; },
    get flight() { return flight; },
    /** 아직 완벽한 성공을 노릴 수 있는지. */
    get flawless() { return missed === 0 && lanterns.every((l) => l.state !== "gone"); },
    get wind() { return flyer === "admiral" && !ended ? wind : 0; },
    get ended() { return ended; },
    /** 결과를 보여 줄 만큼 여운이 지났는지. */
    get done() { return endAge !== null && endAge >= FINISH_SEC; },
    /** 다음에 널이 닿을 때까지 남은 시간(s). 닿은 뒤에는 0보다 작다. */
    get countdown() { return ended ? null : waiting !== null ? -waiting : timeToLand(body(flyer)); },
    get pressed() { return press !== null; },
    step(input: SeesawInput): readonly SeesawEvent[] {
      events = [];
      const dt = Math.min(0.05, input.dt);
      clock += dt;
      if (endAge !== null) {
        endAge += dt;
        for (const b of [admiral, commander]) {
          b.vy -= GRAVITY * dt;
          b.y = Math.max(PAD_LOW, b.y + b.vy * dt);
        }
        tilt += (0 - tilt) * Math.min(1, dt * 5);
        return events;
      }
      const b = body(flyer);
      const left = timeToLand(b);
      if (waiting === null) {
        airTime += dt;
        const turning = b.trick > 0;
        if (input.trick && !turning && spec.trickGoal > 0 && airTime > 0.12) b.trick = 0.0001;
        if (b.trick > 0) {
          b.trick += dt;
          if (b.trick >= TRICK_SEC) {
            b.trick = 0;
            tricks += 1;
            events.push({ kind: "trick", by: flyer });
          }
        }
        b.spin = b.trick > 0 ? b.trick / TRICK_SEC : 0;
        if (flyer === "admiral") {
          const gust = wind * Math.min(1, airTime * 2) * (0.75 + 0.25 * Math.sin(clock * 3));
          // 손을 놓으면 널 쪽으로 천천히 돌아온다.
          const drift = input.steer ? input.steer * STEER_SPEED : (-PAD_X - b.x) * 1.6;
          b.x = Math.max(-PAD_X - STEER_LIMIT, Math.min(-PAD_X + STEER_LIMIT, b.x + (drift + gust) * dt));
        }
        const before = b.y;
        b.y += b.vy * dt - (GRAVITY * dt * dt) / 2;
        b.vy -= GRAVITY * dt;
        if (flyer === "admiral") {
          const lo = Math.min(before, b.y) + BODY_Y - CATCH_Y;
          const hi = Math.max(before, b.y) + BODY_Y + CATCH_Y;
          for (const l of lanterns) {
            if (l.state !== "waiting" || l.flight !== flight || l.y < lo || l.y > hi || Math.abs(l.x - b.x) > CATCH_X) continue;
            l.state = "caught";
            caught += 1;
            events.push({ kind: "lantern", x: l.x, y: l.y, count: caught });
          }
        }
        if (input.beat && press === null && b.vy < 0 && left < EARLY_SEC) press = left;
        if (b.vy < 0 && b.y <= PAD_HIGH) {
          b.y = PAD_HIGH;
          if (b.trick > 0 || Math.abs(b.x - home(flyer)) > LAND_TOLERANCE) {
            slipped = true;
            events.push({ kind: "wobble" });
          }
          b.trick = 0;
          b.spin = 0;
          waiting = 0;
        }
      }
      if (waiting !== null) {
        b.x += (home(flyer) - b.x) * Math.min(1, dt * 16);
        if (press !== null) settle(flyer, press);
        else if (slipped) settle(flyer, null);
        else if (input.beat) settle(flyer, waiting);
        else {
          waiting += dt;
          if (waiting > spec.goodSec) settle(flyer, null);
        }
      }
      // 늦게 구를수록 널이 먼저 내려앉는다.
      const sink = 1 - 0.7 * Math.min(1, (waiting ?? 0) / spec.goodSec);
      const target = (flyer === "commander" ? -TILT_MAX : TILT_MAX) * sink;
      tilt += (target - tilt) * Math.min(1, dt * 26);
      return events;
    },
  };
}
