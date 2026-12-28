import { createCoursePoint, getCourse, type Course, type RaceTier } from "./course.js";

/**
 * 용선 경주 계산. 화면과 떨어져 있어 같은 입력이면 같은 결과가 나온다.
 *
 * 제독은 박자에 맞춰 북을 치고(Space) 좌우로 뱃머리를 돌린다. 사령관들은 북소리에 맞춰 노를 젓는다.
 * 박자가 맞으면 호흡이 쌓여 배가 뻗고, 놓치거나 엇나가면 노가 엉켜 느려진다.
 */

export type BeatGrade = "perfect" | "good" | "miss";
export type RacePhase = "ready" | "race" | "done";

interface TierRules {
  readonly perfect: number;
  readonly good: number;
  /** 손을 놓았을 때 배가 물길을 스스로 따라가는 정도(0~1). */
  readonly assist: number;
  readonly rivals: readonly { readonly speed: number; readonly lane: number; readonly lead: number }[];
  /** 완벽 성공에 허용하는 놓친 박자 수. */
  readonly perfectMisses: number;
  beats(): number[];
}

function steadyBeats(total: number, section: (index: number, time: number) => readonly number[]): number[] {
  const out: number[] = [];
  let t = 0;
  for (let i = 0; t < total; i += 1) {
    for (const gap of section(i, t)) {
      out.push(t);
      t += gap;
    }
  }
  return out;
}

export const RACE_SECONDS = 150;
export const TIER_RULES: Record<RaceTier, TierRules> = {
  1: {
    perfect: 0.1, good: 0.21, assist: 1, perfectMisses: 2,
    rivals: [{ speed: 4.2, lane: 0.55, lead: 0 }, { speed: 3.8, lane: -0.75, lead: 0 }],
    beats: () => steadyBeats(RACE_SECONDS, () => [0.95]),
  },
  2: {
    perfect: 0.085, good: 0.175, assist: 0.82, perfectMisses: 2,
    rivals: [{ speed: 4.45, lane: 0.6, lead: 0 }, { speed: 4.1, lane: -0.8, lead: 0 }],
    // 여덟 박마다 빠르기가 바뀐다.
    beats: () => steadyBeats(RACE_SECONDS, (i) => Array<number>(8).fill([0.95, 0.72, 0.84, 0.64][i % 4]!)),
  },
  3: {
    perfect: 0.075, good: 0.15, assist: 0.66, perfectMisses: 2,
    rivals: [{ speed: 5.45, lane: 0, lead: 12 }],
    // 두 마디마다 겹박이 들어오고 뒤로 갈수록 빨라진다.
    beats: () => steadyBeats(RACE_SECONDS, (i, t) => {
      const q = t < 28 ? 0.76 : 0.68;
      return i % 2 ? [q, q, q / 2, q / 2, q] : [q, q, q, q];
    }),
  },
};

const READY_SECONDS = 4.2;
const DRAG = 0.5;
const TOP_SPEED = 7.1;
const STEER_RATE = 0.86;
const SURGE_EVERY = 8;

export interface BoatTrack {
  s: number;
  lat: number;
  /** 물길 방향에 대한 뱃머리 각도. */
  heading: number;
  speed: number;
}

export interface RaceEvents {
  graded: BeatGrade | null;
  surge: boolean;
  bumped: "pad" | "bank" | null;
  bumpedHazard: number;
  lap: boolean;
  finished: boolean;
  /** 이번 프레임에 새로 다가온 출발 신호(3, 2, 1, 0). */
  countdown: number | null;
}

export interface RaceState {
  readonly tier: RaceTier;
  readonly course: Course;
  readonly beats: readonly number[];
  phase: RacePhase;
  /** 첫 박까지는 음수다. */
  time: number;
  readonly player: BoatTrack;
  readonly rivals: BoatTrack[];
  nextBeat: number;
  /** 0~1. 제독과 사령관의 호흡. */
  sync: number;
  combo: number;
  hits: number;
  perfects: number;
  misses: number;
  bumps: number;
  tangle: number;
  /** 마지막 노 젓기 이후 흐른 시간과 그 세기. */
  strokeAge: number;
  strokePower: number;
  won: boolean;
  perfectRun: boolean;
  readonly events: RaceEvents;
}

export interface RaceInput {
  readonly turn: number;
  readonly drum: boolean;
}

export function createRace(tier: RaceTier): RaceState {
  const course = getCourse(tier);
  const start = course.sample(0, createCoursePoint());
  
  return {
    tier,
    course,
    beats: TIER_RULES[tier].beats(),
    phase: "ready",
    time: -READY_SECONDS,
    player: { s: 0, lat: 0, heading: 0, speed: 0 },
    rivals: TIER_RULES[tier].rivals.map(({ lane: side, lead }) => ({ s: lead, lat: side * start.halfWidth, heading: 0, speed: 0 })),
    nextBeat: 0,
    sync: 0.5,
    combo: 0,
    hits: 0,
    perfects: 0,
    misses: 0,
    bumps: 0,
    tangle: 0,
    strokeAge: 9,
    strokePower: 0,
    won: false,
    perfectRun: false,
    events: { graded: null, surge: false, bumped: null, bumpedHazard: -1, lap: false, finished: false, countdown: null },
  };
}

const at = createCoursePoint();
let hazardCooldown = 0;

/** 다음 박까지 남은 시간(초). 음수면 막 지난 박이다. */
export function beatDelta(race: RaceState, offset = 0): number {
  return (race.beats[race.nextBeat + offset] ?? Number.POSITIVE_INFINITY) - race.time;
}

function stroke(race: RaceState, grade: BeatGrade, gap: number): void {
  const { events } = race;
  events.graded = grade;
  if (grade === "miss") {
    race.misses += 1;
    race.combo = 0;
    race.sync = Math.max(0, race.sync - 0.2);
    race.tangle = Math.max(race.tangle, 0.75);
    race.player.speed *= 0.9;
    return;
  }
  const quality = grade === "perfect" ? 1 : 0.8;
  race.hits += 1;
  if (grade === "perfect") race.perfects += 1;
  race.combo += 1;
  race.sync = Math.min(1, race.sync + (grade === "perfect" ? 0.075 : 0.03));
  race.strokeAge = 0;
  race.strokePower = quality;
  // 물의 저항을 이겨 낼 만큼 민다. 호흡이 가득 차면 최고 속도에 닿는다.
  const target = TOP_SPEED * (0.62 + 0.2 * quality + 0.18 * race.sync);
  race.player.speed += target * (1 - Math.exp(-DRAG * gap));
  if (race.combo % SURGE_EVERY === 0) {
    events.surge = true;
    race.player.speed += 1.15;
  }
}

export function stepRace(race: RaceState, input: RaceInput, dtRaw: number): RaceEvents {
  const dt = Math.min(0.1, Math.max(0, dtRaw));
  const { events, player, course } = race;
  const rules = TIER_RULES[race.tier];
  events.graded = null;
  events.surge = false;
  events.bumped = null;
  events.bumpedHazard = -1;
  events.lap = false;
  events.finished = false;
  events.countdown = null;

  const before = race.time;
  race.time += dt;
  race.strokeAge += dt;
  race.tangle = Math.max(0, race.tangle - dt);
  if (race.phase === "ready") {
    for (const n of [3, 2, 1, 0]) if (before < -n * 0.95 && race.time >= -n * 0.95) events.countdown = n;
    if (race.time < -rules.good) return events;
    race.phase = "race";
  }

  if (race.phase === "race") {
    const gapAt = (i: number) => (race.beats[i + 1] ?? race.beats[i]! + 0.8) - race.beats[i]!;
    if (beatDelta(race) < -rules.good) {
      stroke(race, "miss", gapAt(race.nextBeat));
      race.nextBeat += 1;
    }
    if (input.drum) {
      const off = Math.abs(beatDelta(race));
      if (off <= rules.good) {
        stroke(race, off <= rules.perfect ? "perfect" : "good", gapAt(race.nextBeat));
        race.nextBeat += 1;
      } else if (race.nextBeat > 0 && race.tangle <= 0.5) {
        // 박자 사이에 치면 놓친 박자로 세고 노가 엉킨다. 막 놓친 박을 뒤늦게 친 것은 두 번 세지 않는다.
        events.graded = "miss";
        race.misses += 1;
        race.combo = 0;
        race.sync = Math.max(0, race.sync - 0.1);
        race.tangle = 0.5;
        player.speed *= 0.95;
      }
    }
  }

  player.speed *= Math.exp(-DRAG * dt * (race.phase === "done" ? 1.7 : 1));
  course.sample(player.s, at);
  const spin = Math.min(1, player.speed / 3);
  const along = (player.speed * Math.cos(player.heading)) / Math.max(0.35, 1 - at.curvature * player.lat);
  const assist = race.phase === "done" ? 1 : rules.assist;
  const settle = input.turn === 0 ? 1.5 * assist : 0.5;
  player.heading += (-input.turn * STEER_RATE * spin
    - at.curvature * along * (1 - assist)
    - player.heading * settle
    - (race.phase === "done" ? player.lat * 0.12 : 0)) * dt;
  player.heading = Math.max(-0.72, Math.min(0.72, player.heading));
  player.lat += player.speed * Math.sin(player.heading) * dt;
  const prevS = player.s;
  player.s += along * dt;

  course.sample(player.s, at);
  hazardCooldown = Math.max(0, hazardCooldown - dt);
  if (Math.abs(player.lat) > at.halfWidth) {
    const side = Math.sign(player.lat);
    if (hazardCooldown <= 0 && race.phase === "race") {
      events.bumped = "bank";
      race.bumps += 1;
      race.sync = Math.max(0, race.sync - 0.12);
      hazardCooldown = 1.1;
    }
    player.lat = side * at.halfWidth;
    player.heading = -side * Math.max(0.1, Math.abs(player.heading) * 0.4);
    player.speed *= Math.exp(-1.5 * dt);
  }
  if (race.phase === "race") {
    for (let i = 0; i < course.hazards.length; i += 1) {
      const h = course.hazards[i]!;
      let ds = (player.s - h.s) % course.length;
      if (ds > course.length / 2) ds -= course.length;
      const dl = player.lat - h.lat;
      if (h.kind === "pad") {
        if (Math.abs(ds) < h.radius + 2.6 && Math.abs(dl) < h.radius + 0.6 && hazardCooldown <= 0) {
          events.bumped = "pad";
          events.bumpedHazard = i;
          race.bumps += 1;
          race.sync = Math.max(0, race.sync - 0.22);
          race.tangle = Math.max(race.tangle, 0.7);
          player.speed *= 0.5;
          hazardCooldown = 1.8;
        }
      } else {
        const d = Math.hypot(ds, dl);
        if (d < h.radius + 1.6) {
          // 소용돌이는 배를 안쪽으로 당기며 붙든다.
          const pull = 1 - d / (h.radius + 1.6);
          player.lat -= Math.sign(dl) * pull * 1.5 * dt;
          player.speed *= Math.exp(-pull * 1.15 * dt);
        }
      }
    }
  }

  for (let i = 0; i < race.rivals.length; i += 1) {
    const rival = race.rivals[i]!;
    const rule = rules.rivals[i]!;
    const cruise = rule.speed * (1 + 0.05 * Math.sin(race.time * 0.45 + i * 2.1));
    rival.speed += (cruise - rival.speed) * Math.min(1, dt * 0.9);
    course.sample(rival.s, at);
    let lane = rule.lane * at.halfWidth;
    // 나란히 붙으면 옆으로 비켜 겹치지 않는다.
    const gap = Math.abs(rival.s - player.s);
    if (gap < 13) {
      const side = Math.sign(rival.lat - player.lat) || 1;
      const need = 3.3 * (1 - Math.max(0, gap - 9) / 4);
      if (Math.abs(lane - player.lat) < need) lane = player.lat + side * need;
    }
    lane = Math.max(-at.halfWidth - 0.6, Math.min(at.halfWidth + 0.6, lane));
    const move = Math.max(-1.6 * dt, Math.min(1.6 * dt, lane - rival.lat));
    rival.lat += move;
    rival.heading += ((dt > 0 ? move / dt / Math.max(3, rival.speed) : 0) - rival.heading) * Math.min(1, dt * 3);
    rival.s += rival.speed * dt;
  }

  if (race.phase === "race") {
    const lapOf = (s: number) => Math.floor((s - course.gateS) / course.length);
    events.lap = lapOf(player.s) > lapOf(prevS) && player.s < course.distance;
    if (player.s >= course.distance) {
      race.phase = "done";
      race.won = race.rivals.every((r) => r.s < course.distance);
      race.perfectRun = race.won && race.misses <= rules.perfectMisses && race.bumps === 0;
      events.finished = true;
    } else if (race.rivals.some((r) => r.s >= course.distance)) {
      race.phase = "done";
      events.finished = true;
    }
  }
  return events;
}

export function racePlace(race: RaceState): number {
  return 1 + race.rivals.filter((r) => r.s > race.player.s).length;
}
