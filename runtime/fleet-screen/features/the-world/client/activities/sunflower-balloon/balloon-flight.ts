import {
  COURSES, LAUNCH, layerAt, SKY, targetAt, windOf,
  type BalloonCourse, type BalloonTier, type FarmPoint, type SkyPoint,
} from "./balloon-course.js";

/**
 * 열기구 비행 규칙. 화면 없이 농장 좌표(u, v)와 높이 y만으로 돈다.
 *
 * 사령관은 `beat`마다 숨을 고르며 불을 올릴 준비를 하고, 제독이 그 박자에 신호하면 큰 불꽃이 오른다.
 * 박자가 어긋나면 연료만 많이 쓰고 거의 오르지 않는다.
 */

const SINK = 1.05;
const LIFT = 3.3;
const HEAT_FADE = 2.6;
const VENT = 2.7;
const STEER = 2.3;
/** 바구니 바닥에서 별등을 재는 높이. */
const REACH_Y = 1.4;
const REACH = 3.6;
const GROUND_GAP = 0.12;

export interface FlightInput {
  /** 화면 기준 좌우(-1..1)와 앞뒤(-1..1). */
  readonly side: number;
  readonly ahead: number;
  readonly signal: boolean;
  readonly vent: boolean;
}

export interface FlightResult {
  readonly tier: BalloonTier;
  readonly success: boolean;
  readonly perfect: boolean;
  readonly reason: "landed" | "missed" | "fuel" | "time" | "struck";
  readonly lanterns: number;
  readonly total: number;
  readonly required: number;
  readonly bullseye: boolean;
  readonly matched: number;
  readonly signals: number;
  readonly hits: number;
  readonly time: number;
}

export type FlightEvent =
  | { readonly kind: "breath"; readonly matched: boolean; readonly combo: number; readonly early: boolean }
  | { readonly kind: "lantern"; readonly index: number; readonly count: number }
  | { readonly kind: "missed-lantern"; readonly index: number }
  | { readonly kind: "open-target" }
  | { readonly kind: "wind"; readonly soon: boolean }
  | { readonly kind: "flock" }
  | { readonly kind: "hit"; readonly by: "gull" | "meteor"; readonly hits: number }
  | { readonly kind: "rain" }
  | { readonly kind: "low-fuel" }
  | { readonly kind: "meteor"; readonly index: number }
  | { readonly kind: "bounce"; readonly missed: boolean; readonly left: number }
  | { readonly kind: "end"; readonly result: FlightResult };

export interface Meteor extends FarmPoint {
  age: number;
  u: number;
  v: number;
  y: number;
  done: boolean;
}

export interface Flock extends SkyPoint { readonly active: boolean; readonly du: number; readonly dv: number }

export interface BalloonFlight {
  readonly course: BalloonCourse;
  u: number; v: number; y: number;
  vu: number; vv: number; vy: number;
  heat: number;
  fuel: number;
  time: number;
  /** 0에서 1로 차오르는 사령관의 숨. 1이 되는 순간이 신호할 때다. */
  breath: number;
  combo: number;
  matched: number;
  signals: number;
  hits: number;
  /** 이번에 갈 별등. 모두 지났으면 -1. */
  next: number;
  readonly lit: boolean[];
  collected: number;
  open: boolean;
  landings: number;
  raining: boolean;
  venting: boolean;
  layer: number;
  readonly meteors: Meteor[];
  readonly flocks: Flock[];
  target: FarmPoint;
  result: FlightResult | null;
  /** 흔들림(rad)과 그 기울 방향. */
  sway: number;
  readonly events: FlightEvent[];
  step(dt: number, input: FlightInput, facing: FarmPoint): void;
}

export function createBalloonFlight(tier: BalloonTier, ground: (u: number, v: number) => number, seed = 7): BalloonFlight {
  const course = COURSES[tier];
  let noise = seed;
  const random = () => {
    noise = (noise * 16807) % 2147483647;
    return noise / 2147483647;
  };
  let clock = 0;
  let lastSignal = -9;
  let warnedShift = -1;
  let warnedFuel = false;
  let hitRest = 0;
  let nextMeteor = 6;
  let wet = false;
  const flockOn = course.flocks.map(() => false);

  const flight: BalloonFlight = {
    course,
    u: LAUNCH.u, v: LAUNCH.v, y: ground(LAUNCH.u, LAUNCH.v) + 0.3,
    vu: 0, vv: 0, vy: 0,
    heat: 1.5,
    fuel: course.fuel,
    time: 0,
    breath: 0,
    combo: 0, matched: 0, signals: 0, hits: 0,
    next: 0,
    lit: course.lanterns.map(() => false),
    collected: 0,
    open: false,
    landings: course.landings,
    raining: false,
    venting: false,
    layer: 0,
    meteors: [],
    flocks: course.flocks.map(f => ({ ...f.from, active: false, du: 0, dv: 0 })),
    target: targetAt(course, 0),
    result: null,
    sway: 0,
    events: [],
    step,
  };

  function finish(success: boolean, reason: FlightResult["reason"], bullseye = false): void {
    const all = flight.collected === course.lanterns.length;
    const steady = flight.signals > 0 && flight.matched / flight.signals >= 0.7;
    flight.result = {
      tier, success, reason, bullseye,
      perfect: success && all && bullseye && steady && flight.hits === 0,
      lanterns: flight.collected, total: course.lanterns.length, required: course.required,
      matched: flight.matched, signals: flight.signals, hits: flight.hits, time: flight.time,
    };
    flight.events.push({ kind: "end", result: flight.result });
  }

  function strike(by: "gull" | "meteor"): void {
    if (hitRest > 0) return;
    hitRest = 2.4;
    flight.hits += 1;
    flight.heat *= 0.35;
    flight.fuel = Math.max(0, flight.fuel - (by === "gull" ? 7 : 5));
    flight.combo = 0;
    flight.sway = 0.34;
    flight.events.push({ kind: "hit", by, hits: flight.hits });
    if (flight.hits >= course.maxHits) finish(false, "struck");
  }

  function signal(): void {
    if (clock - lastSignal < 0.34) return;
    lastSignal = clock;
    const phase = clock % course.beat;
    const early = phase > course.beat / 2;
    const matched = Math.min(phase, course.beat - phase) <= course.window;
    flight.signals += 1;
    const cost = matched ? 4 : 7;
    if (flight.fuel <= 0) {
      flight.combo = 0;
      flight.events.push({ kind: "breath", matched: false, combo: 0, early });
      return;
    }
    flight.fuel = Math.max(0, flight.fuel - cost);
    if (matched) {
      flight.matched += 1;
      flight.combo += 1;
      const power = (flight.combo >= 3 ? 1.2 : 1) * (flight.raining ? 0.6 : 1);
      flight.heat = Math.min(2.5, flight.heat + power);
    } else {
      flight.combo = 0;
      flight.heat = Math.min(2.5, flight.heat + 0.22);
      flight.sway = Math.max(flight.sway, 0.12);
    }
    flight.events.push({ kind: "breath", matched, combo: flight.combo, early });
  }

  function hazards(dt: number): void {
    hitRest = Math.max(0, hitRest - dt);
    course.flocks.forEach((f, i) => {
      const run = Math.hypot(f.to.u - f.from.u, f.to.v - f.from.v) / 9;
      const t = (flight.time - f.delay) % f.period;
      const active = flight.time >= f.delay && t < run;
      const k = active ? t / run : 0;
      const at = {
        u: f.from.u + (f.to.u - f.from.u) * k, v: f.from.v + (f.to.v - f.from.v) * k,
        y: f.from.y + Math.sin(k * 9 + i) * 0.7,
        active, du: f.to.u - f.from.u, dv: f.to.v - f.from.v,
      };
      flight.flocks[i] = at;
      if (active && !flockOn[i]) flight.events.push({ kind: "flock" });
      flockOn[i] = active;
      const dy = at.y - (flight.y + 4.5);
      if (active && Math.hypot(at.u - flight.u, at.v - flight.v) < 3.3 && Math.abs(dy) < 5) strike("gull");
    });

    const rain = course.clouds.some((c, i) => {
      const at = cloudAt(c, i, flight.time);
      return flight.y < at.y + 1.5 && Math.hypot(at.u - flight.u, at.v - flight.v) < c.r;
    });
    flight.raining = rain;
    if (rain && !wet) flight.events.push({ kind: "rain" });
    wet = rain;

    const m = course.meteors;
    if (!m) return;
    if (flight.time >= nextMeteor && !flight.open) {
      nextMeteor = flight.time + m.every * (0.8 + random() * 0.4);
      const lead = 0.55 + random() * 0.7;
      const angle = random() * Math.PI * 2;
      const off = random() * 2.2;
      flight.meteors.push({
        u: flight.u + flight.vu * m.warning * lead + Math.cos(angle) * off,
        v: flight.v + flight.vv * m.warning * lead + Math.sin(angle) * off,
        y: flight.y, age: 0, done: false,
      });
      flight.events.push({ kind: "meteor", index: flight.meteors.length - 1 });
    }
    for (const rock of flight.meteors) {
      rock.age += dt;
      if (!rock.done && rock.age >= m.warning) {
        rock.done = true;
        if (Math.hypot(rock.u - flight.u, rock.v - flight.v) < m.radius) strike("meteor");
      }
    }
    while (flight.meteors[0] && flight.meteors[0].age > m.warning + 1) flight.meteors.shift();
  }

  function lanterns(): void {
    if (flight.next < 0) return;
    const reachable = (p: SkyPoint) =>
      Math.hypot(p.u - flight.u, p.v - flight.v) < REACH && Math.abs(p.y - flight.y - REACH_Y) < REACH;
    // 하나를 놓쳤으면 그다음 별등을 먼저 만났을 때 넘어간다.
    for (const i of [flight.next, flight.next + 1]) {
      const p = course.lanterns[i];
      if (!p || !reachable(p)) continue;
      if (i !== flight.next) flight.events.push({ kind: "missed-lantern", index: flight.next });
      flight.lit[i] = true;
      flight.collected += 1;
      flight.events.push({ kind: "lantern", index: i, count: flight.collected });
      advance(i + 1);
      return;
    }
  }

  function advance(to: number): void {
    flight.next = to < course.lanterns.length ? to : -1;
    // 완벽을 노리면 남은 별등을 마저 모으고, 급하면 바로 과녁으로 가도 된다.
    if (!flight.open && flight.collected >= course.required) {
      flight.open = true;
      flight.events.push({ kind: "open-target" });
    }
  }

  function touch(floor: number): void {
    const away = Math.hypot(flight.u - flight.target.u, flight.v - flight.target.v);
    const speed = -flight.vy;
    flight.y = floor;
    if (flight.open && away <= course.target.radius) {
      flight.vy = 0;
      finish(true, "landed", away <= course.target.bullseye + 0.45 && speed < 3);
      return;
    }
    const missed = flight.open && away < course.target.radius + 9;
    if (missed) flight.landings -= 1;
    flight.events.push({ kind: "bounce", missed, left: flight.landings });
    if (missed && flight.landings <= 0) return finish(false, "missed");
    if (flight.fuel <= 0) return finish(false, "fuel");
    flight.vy = 1.4;
    flight.heat = Math.max(flight.heat, 0.75);
    flight.fuel = Math.max(0, flight.fuel - 3);
  }

  function step(dt: number, input: FlightInput, facing: FarmPoint): void {
    flight.events.length = 0;
    if (flight.result) return;
    clock += dt;
    flight.time += dt;
    flight.breath = (clock % course.beat) / course.beat;
    if (input.signal) signal();
    flight.venting = input.vent;

    if (course.shiftEvery) {
      const turn = Math.floor((flight.time + 3) / course.shiftEvery);
      if (turn > warnedShift && turn > 0) flight.events.push({ kind: "wind", soon: true });
      warnedShift = turn;
      if (Math.floor(flight.time / course.shiftEvery) > Math.floor((flight.time - dt) / course.shiftEvery)) {
        flight.events.push({ kind: "wind", soon: false });
      }
    }

    // 층의 경계에서는 두 바람이 섞인다.
    flight.layer = layerAt(course, flight.y);
    const wind = windNear(course, flight.y, flight.time);
    const len = Math.max(1, Math.hypot(input.side, input.ahead));
    const side = input.side / len * STEER;
    const ahead = input.ahead / len * STEER;
    const calm = Math.min(1, Math.max(0.12, (flight.y - ground(flight.u, flight.v)) / 3.5));
    let gu = wind.u * calm + facing.u * ahead - facing.v * side;
    let gv = wind.v * calm + facing.v * ahead + facing.u * side;
    const du = flight.u - SKY.u;
    const dv = flight.v - SKY.v;
    const far = Math.hypot(du, dv);
    if (far > SKY.r) {
      const push = (far - SKY.r) * 0.9 + 1.2;
      const out = (gu * du + gv * dv) / far;
      gu -= du / far * (Math.max(0, out) + push);
      gv -= dv / far * (Math.max(0, out) + push);
    }
    const follow = 1 - Math.exp(-dt / 0.9);
    flight.vu += (gu - flight.vu) * follow;
    flight.vv += (gv - flight.vv) * follow;

    flight.heat *= Math.exp(-dt / HEAT_FADE);
    let climb = flight.heat * LIFT - SINK - (input.vent ? VENT : 0) - (flight.raining ? 0.9 : 0);
    if (flight.y > SKY.ceiling) climb = Math.min(climb, (SKY.ceiling - flight.y) * 1.5);
    flight.vy += (climb - flight.vy) * (1 - Math.exp(-dt / 0.45));

    flight.u += flight.vu * dt;
    flight.v += flight.vv * dt;
    flight.y += flight.vy * dt;
    flight.sway *= Math.exp(-dt / 1.1);
    flight.target = targetAt(course, flight.time);

    lanterns();
    hazards(dt);
    if (flight.result) return;
    if (!warnedFuel && flight.fuel < course.fuel * 0.25) {
      warnedFuel = true;
      flight.events.push({ kind: "low-fuel" });
    }
    const onTarget = Math.hypot(flight.u - flight.target.u, flight.v - flight.target.v) <= course.target.radius;
    const floor = ground(flight.u, flight.v) + GROUND_GAP
      + (onTarget && course.target.kind === "wagon" ? 0.9 : 0);
    if (flight.y <= floor && flight.vy <= 0) touch(floor);
    if (!flight.result && flight.time >= course.timeLimit) finish(false, "time");
  }

  return flight;
}

export function cloudAt(c: BalloonCourse["clouds"][number], i: number, time: number): SkyPoint {
  const t = time * 0.22 + i * 2.1;
  return { u: c.u + Math.sin(t) * c.sway, v: c.v + Math.cos(t * 0.8) * c.sway * 0.4, y: c.y };
}

function windNear(course: BalloonCourse, y: number, time: number): FarmPoint {
  const layer = layerAt(course, y);
  const here = windOf(course, layer, time);
  const edge = course.winds[layer]!.top;
  const below = layer > 0 ? course.winds[layer - 1]!.top : -99;
  const band = 0.9;
  const other = edge - y < band ? layer + 1 : y - below < band ? layer - 1 : -1;
  if (other < 0 || other >= course.winds.length) return here;
  const near = windOf(course, other, time);
  const d = other > layer ? edge - y : y - below;
  const k = 0.5 - 0.5 * d / band;
  return { u: here.u + (near.u - here.u) * k, v: here.v + (near.v - here.v) * k };
}

/** 목표 쪽으로 가장 잘 실어다 주는 층. 사령관이 귀띔할 때 쓴다. */
export function bestLayer(flight: BalloonFlight, to: FarmPoint, at = flight.time): number {
  const du = to.u - flight.u;
  const dv = to.v - flight.v;
  let best = 0;
  let score = -Infinity;
  flight.course.winds.forEach((_, i) => {
    const w = windOf(flight.course, i, at);
    const s = (w.u * du + w.v * dv) / Math.hypot(w.u, w.v);
    if (s > score) { score = s; best = i; }
  });
  return best;
}

/** 지금 가야 할 곳. 별등이 남았으면 별등, 아니면 과녁이다. */
export function goalOf(flight: BalloonFlight): SkyPoint {
  const lantern = flight.next >= 0 && !(flight.open && flight.fuel < 18) ? flight.course.lanterns[flight.next] : undefined;
  return lantern ?? { ...flight.target, y: 4 };
}
