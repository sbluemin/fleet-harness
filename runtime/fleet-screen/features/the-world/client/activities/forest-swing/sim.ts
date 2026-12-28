import {
  SWING_DECK_R,
  SWING_MUSHROOM_S,
  SWING_MUSHROOM_TOP,
  swingLianaY,
} from "./place.js";
import {
  GLOW_OFFSET,
  GLOW_ON,
  GLOW_PERIOD,
  SWING_STAGES,
  type SwingRaft,
  type SwingStage,
  type SwingVine,
} from "./course.js";

/**
 * 그네 움직임. 코스를 펼친 (s, y) 평면의 진자와 포물선만 계산하고 세계 좌표는 밖에서 입힌다.
 *
 * 덩굴은 가만히 있어도 `BASE_AMP`까지 흔들려 Space만으로도 놀 수 있고, 진행 방향에 맞춰
 * W·S로 밀면 `MAX_AMP`까지 커진다.
 */

const G = 15;
const BASE_AMP = 0.86;
const MAX_AMP = 1.2;
const JUMP_VS = 5.4;
const JUMP_VY = 6.4;
/** 앉는 고리 위로 이만큼까지 덩굴을 잡을 수 있다. */
const GRIP_SPAN = 2.4;
const REGROW_SEC = 3.2;
const STEP = 1 / 120;

export type SwingMode = "launch" | "deck" | "raft" | "vine" | "air" | "bounce" | "finale" | "done" | "failed";

export interface SwingInput {
  readonly push: number;
  readonly releaseEdge: boolean;
}

export interface SwingEvents {
  grabbed: SwingVine["kind"] | null;
  released: boolean;
  landed: boolean;
  snapped: boolean;
  boing: boolean;
  fell: boolean;
  rang: boolean;
  finished: "clear" | "fail" | null;
}

export interface VineState {
  theta: number;
  omega: number;
  /** 부러진 뒤 다시 자라기까지 남은 시간. 0이면 온전하다. */
  regrow: number;
  glowing: boolean;
}

export interface SwingSim {
  readonly stage: SwingStage;
  readonly vines: readonly VineState[];
  mode: SwingMode;
  s: number;
  y: number;
  vs: number;
  vy: number;
  /** 매달린 덩굴이나 서 있는 자리의 노드 번호. */
  node: number;
  /** 지금 자리에 머문 시간. */
  held: number;
  time: number;
  falls: number;
  /** 발판에 쉬지 않고 이어 잡은 덩굴 수와 그 최고값. */
  chain: number;
  bestChain: number;
  /** 가장 멀리 간 노드. 목표 안내에 쓴다. */
  progress: number;
  /** 눌린 버섯. 튕기는 동안만 0 이상이다. */
  mushroom: number;
  /** 매달린 직후 손이 고리까지 미끄러지는 차이. */
  slipS: number;
  slipY: number;
  raftS(node: SwingRaft): number;
  lengthOf(node: SwingVine): number;
  step(dt: number, input: SwingInput): SwingEvents;
  /** 지금 놓으면 지나갈 점들을 out에 (s, y)로 쓰고 점 수를 돌려준다. 무언가에 닿으면 `hit`이 참이다. */
  preview(out: Float32Array, count: number, seconds?: number): { readonly points: number; readonly hit: boolean };
}

export function createSwingSim(
  stage: SwingStage,
  start: { readonly s: number; readonly y: number },
  groundAt: (s: number) => number,
): SwingSim {
  const spec = SWING_STAGES[stage];
  const nodes = spec.nodes;
  const last = nodes.length - 1;
  const vines: VineState[] = nodes.map(() => ({ theta: 0, omega: 0, regrow: 0, glowing: false }));
  let clock = 0;
  let acc = 0;
  let checkpoint = 0;
  let regrabNode = -1;
  let regrabWait = 0;
  let from = { s: start.s, y: start.y };
  let phase = 0;
  let queuedRelease = 0;

  const events: SwingEvents = {
    grabbed: null, released: false, landed: false, snapped: false, boing: false, fell: false, rang: false, finished: null,
  };

  const raftS = (node: SwingRaft): number => node.s + node.range * Math.sin((clock / node.period) * Math.PI * 2);
  const lengthOf = (node: SwingVine): number => swingLianaY(node.s) - node.seatY;

  function updateVines(dt: number): void {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]!;
      if (node.type !== "vine") continue;
      const v = vines[i]!;
      if (v.regrow > 0) v.regrow = Math.max(0, v.regrow - dt);
      v.glowing = node.kind === "glow" && glowsAt(i, clock);
      if (sim.mode === "vine" && sim.node === i) continue;
      // 놓은 덩굴은 천천히 제 흔들림으로 돌아간다.
      const w = Math.sqrt(G / lengthOf(node));
      const target = node.sway * Math.sin(clock * w * 0.8 + node.phase);
      v.omega += (-(v.theta - target) * w * w - v.omega * 0.9) * dt;
      v.theta += v.omega * dt;
    }
  }

  const glowsAt = (i: number, time: number): boolean => (time + GLOW_OFFSET(i)) % GLOW_PERIOD < GLOW_ON;
  const canGrab = (i: number, ahead = 0): boolean => {
    const node = nodes[i]!;
    if (node.type !== "vine" || vines[i]!.regrow > ahead) return false;
    return node.kind !== "glow" || glowsAt(i, clock + ahead);
  };

  /** 점이 노드 i의 덩굴 손잡이에 닿는가. 덩굴은 (sinθ, -cosθ) 방향으로 늘어진다. */
  function touchesVine(i: number, s: number, y: number, r = spec.catchR): boolean {
    const node = nodes[i] as SwingVine;
    const theta = vines[i]!.theta;
    const L = lengthOf(node);
    const ds = s - node.s;
    const dy = y - (node.seatY + L);
    const along = Math.max(L - GRIP_SPAN, Math.min(L, ds * Math.sin(theta) - dy * Math.cos(theta)));
    return Math.hypot(ds - Math.sin(theta) * along, dy + Math.cos(theta) * along) < r;
  }

  function landingAt(s: number, prevY: number, y: number, ahead = 0): number {
    for (let i = 0; i <= last; i += 1) {
      const node = nodes[i]!;
      if (node.type === "vine" || prevY < node.y || y > node.y) continue;
      const cs = node.type === "raft"
        ? node.s + node.range * Math.sin(((clock + ahead) / node.period) * Math.PI * 2)
        : node.s;
      if (Math.abs(s - cs) < (node.type === "raft" ? 1.6 : SWING_DECK_R + 0.25)) return i;
    }
    return -1;
  }

  function grab(i: number): void {
    const node = nodes[i] as SwingVine;
    const v = vines[i]!;
    const L = lengthOf(node);
    // 닿은 자리의 각도로 덩굴을 끌어오고 속도의 접선 성분을 흔들림으로 바꾼다.
    const ds = sim.s - node.s;
    const dy = node.seatY + L - sim.y;
    v.theta = Math.max(-MAX_AMP, Math.min(MAX_AMP, Math.atan2(ds, Math.max(1, dy))));
    v.omega = (sim.vs * Math.cos(v.theta) + sim.vy * Math.sin(v.theta)) / L;
    sim.slipS = sim.s - (node.s + Math.sin(v.theta) * L);
    sim.slipY = sim.y - (node.seatY + L - Math.cos(v.theta) * L);
    sim.mode = "vine";
    sim.node = i;
    sim.held = 0;
    sim.chain += 1;
    sim.bestChain = Math.max(sim.bestChain, sim.chain);
    sim.progress = Math.max(sim.progress, i);
    events.grabbed = node.kind;
  }

  function release(): void {
    regrabNode = sim.node;
    regrabWait = 0.55;
    sim.mode = "air";
    sim.held = 0;
  }

  function stepVine(dt: number, push: number): void {
    const node = nodes[sim.node] as SwingVine;
    const v = vines[sim.node]!;
    const L = lengthOf(node);
    const c = Math.cos(v.theta) - (v.omega * v.omega * L) / (2 * G);
    const amp = Math.acos(Math.max(-1, Math.min(1, c)));
    const dir = v.omega >= 0 ? 1 : -1;
    const along = push * dir;
    let drive = 0;
    if (along > 0) drive = amp < MAX_AMP ? 2.0 : 0;
    else if (along < 0) drive = -1.6;
    else if (amp < BASE_AMP) drive = 1.1;
    if (amp > MAX_AMP) drive = -1.5;
    v.omega += (-(G / L) * Math.sin(v.theta) + drive * dir) * dt;
    v.theta += v.omega * dt;
    const k = Math.exp(-dt * 9);
    sim.slipS *= k;
    sim.slipY *= k;
    sim.s = node.s + Math.sin(v.theta) * L + sim.slipS;
    sim.y = node.seatY + L - Math.cos(v.theta) * L + sim.slipY;
    sim.vs = v.omega * L * Math.cos(v.theta);
    sim.vy = v.omega * L * Math.sin(v.theta);
    if (node.kind === "snap" && sim.held > spec.snapSec) {
      v.regrow = REGROW_SEC;
      events.snapped = true;
      release();
    }
  }

  function startBounce(): void {
    let best = 0;
    for (let i = 1; i < SWING_MUSHROOM_S.length; i += 1) {
      if (Math.abs(SWING_MUSHROOM_S[i]! - sim.s) < Math.abs(SWING_MUSHROOM_S[best]! - sim.s)) best = i;
    }
    sim.mushroom = best;
    sim.mode = "bounce";
    sim.held = 0;
    sim.falls += 1;
    sim.chain = 0;
    from = { s: sim.s, y: sim.y };
    phase = 0;
    events.fell = true;
  }

  function sub(dt: number, input: SwingInput): void {
    clock += dt;
    if (sim.mode !== "launch" && sim.mode !== "finale") sim.time += dt;
    sim.held += dt;
    regrabWait -= dt;
    updateVines(dt);
    switch (sim.mode) {
      case "launch": {
        const deck = nodes[0] as { s: number; y: number };
        const t = Math.min(1, sim.held / 1.15);
        sim.s = from.s + (deck.s - from.s) * t;
        sim.y = from.y + (deck.y - from.y) * t + 4 * 3.6 * t * (1 - t);
        sim.vs = (deck.s - from.s) / 1.15;
        if (t >= 1) {
          sim.mode = "deck";
          sim.node = 0;
          sim.held = 0;
          sim.vs = 0;
          events.landed = true;
        }
        break;
      }
      case "deck":
      case "raft": {
        const node = nodes[sim.node]!;
        const cs = node.type === "raft" ? raftS(node) : node.s;
        const half = node.type === "raft" ? 1.2 : SWING_DECK_R - 0.3;
        const drift = node.type === "raft"
          ? (node.range * Math.PI * 2 * Math.cos((clock / node.period) * Math.PI * 2)) / node.period
          : 0;
        // 가만히 있으면 앞쪽 끝으로 걸어가 다음 도약을 준비한다.
        const goal = node.type === "raft" ? 0.35 : 1.7;
        const walk = input.push !== 0 ? input.push * 3.2 : Math.max(-2.6, Math.min(2.6, (cs + goal - sim.s) * 4));
        sim.s = Math.max(cs - half, Math.min(cs + half, sim.s + (walk + drift) * dt));
        sim.vs = walk;
        sim.vy = 0;
        if (input.releaseEdge) {
          sim.mode = "air";
          sim.vs = JUMP_VS;
          sim.vy = JUMP_VY;
          sim.held = 0;
          regrabNode = -1;
          events.released = true;
        }
        break;
      }
      case "vine": {
        if (input.releaseEdge && sim.held > 0.12) {
          release();
          events.released = true;
          break;
        }
        stepVine(dt, input.push);
        break;
      }
      case "air": {
        const prevY = sim.y;
        sim.vy -= G * dt;
        sim.vs += input.push * 1.6 * dt;
        // 발판 위로 내려올 때는 속도를 덜어 지나치지 않게 한다.
        if (sim.vy < 0 && sim.vs > 2.5 && nodes.some((n) => n.type !== "vine" && sim.y > n.y
          && Math.abs(sim.s - (n.type === "raft" ? raftS(n) : n.s)) < (n.type === "raft" ? 1.2 : 2.2))) {
          sim.vs *= Math.exp(-dt * 4);
        }
        sim.s += sim.vs * dt;
        sim.y += sim.vy * dt;
        const landed = sim.vy < 0 ? landingAt(sim.s, prevY, sim.y) : -1;
        if (landed >= 0) {
          const node = nodes[landed]! as { y: number; type: string };
          sim.y = node.y;
          sim.node = landed;
          sim.held = 0;
          sim.progress = Math.max(sim.progress, landed);
          events.landed = true;
          if (landed === last) {
            sim.mode = "finale";
            from = { s: sim.s, y: sim.y };
            phase = 0;
          } else {
            sim.mode = node.type === "raft" ? "raft" : "deck";
            sim.chain = 0;
            if (node.type === "deck") checkpoint = landed;
          }
          break;
        }
        for (let i = 0; i <= last; i += 1) {
          if ((i === regrabNode && regrabWait > 0) || !canGrab(i)) continue;
          if (touchesVine(i, sim.s, sim.y)) {
            grab(i);
            return;
          }
        }
        // 버섯이 가까워지면 가장 가까운 갓으로 살짝 끌어 준다.
        const floor = groundAt(sim.s) + SWING_MUSHROOM_TOP;
        if (sim.y < floor + 3) {
          let pull = Infinity;
          for (const m of SWING_MUSHROOM_S) if (Math.abs(m - sim.s) < Math.abs(pull)) pull = m - sim.s;
          sim.s += pull * (1 - Math.exp(-dt * 6));
          sim.vs *= Math.exp(-dt * 5);
        }
        if (sim.y <= floor) {
          sim.y = floor;
          startBounce();
        }
        break;
      }
      case "bounce": {
        // 갓이 눌렸다 펴진 뒤 마지막 발판까지 튕겨 오른다.
        const target = nodes[checkpoint] as { s: number; y: number };
        const failed = sim.falls > spec.leaves;
        if (sim.held < 0.34) {
          sim.y = from.y - 0.55 * Math.sin((sim.held / 0.34) * Math.PI);
          break;
        }
        if (phase === 0) {
          phase = 1;
          events.boing = true;
        }
        const T = failed ? 0.9 : 1.05 + Math.abs(target.s - from.s) * 0.012;
        const t = Math.min(1, (sim.held - 0.34) / T);
        if (failed) {
          sim.y = from.y + 4 * 2.2 * t * (1 - t);
          if (t >= 1) {
            sim.mode = "failed";
            events.finished = "fail";
          }
          break;
        }
        const peak = Math.max(2.5, target.y - from.y) * 0.5 + 1.4;
        sim.s = from.s + (target.s - from.s) * t;
        sim.y = from.y + (target.y - from.y) * t + 4 * peak * t * (1 - t);
        sim.vs = (target.s - from.s) / T;
        if (t > 0.3) sim.mushroom = -1;
        if (t >= 1) {
          sim.mushroom = -1;
          sim.mode = "deck";
          sim.node = checkpoint;
          sim.held = 0;
          sim.vs = 0;
          events.landed = true;
        }
        break;
      }
      case "finale": {
        // 발판 가운데로 달려가 뛰어올라 종을 울린다.
        const deck = nodes[last] as { s: number; y: number };
        const run = Math.min(1, sim.held / 0.45);
        sim.s = from.s + (deck.s - from.s) * run;
        const jump = Math.max(0, Math.min(1, (sim.held - 0.5) / 0.7));
        sim.y = deck.y + 4 * 1.25 * jump * (1 - jump);
        sim.vs = 0;
        if (phase === 0 && jump >= 0.5) {
          phase = 1;
          events.rang = true;
        }
        if (sim.held > 2.6) {
          sim.mode = "done";
          events.finished = "clear";
        }
        break;
      }
      default:
    }
  }

  const sim: SwingSim = {
    stage, vines, mode: "launch", s: start.s, y: start.y, vs: 0, vy: 0, node: 0, held: 0, time: 0, falls: 0,
    chain: 0, bestChain: 0, progress: 0, mushroom: -1, slipS: 0, slipY: 0, raftS, lengthOf,
    step(dt, input) {
      Object.assign(events, {
        grabbed: null, released: false, landed: false, snapped: false, boing: false, fell: false, rang: false, finished: null,
      });
      // 잡기 직전에 누른 Space는 0.12초까지 기억한다.
      queuedRelease = input.releaseEdge ? 0.12 : queuedRelease - dt;
      acc = Math.min(0.1, acc + dt);
      while (acc >= STEP) {
        acc -= STEP;
        const releaseEdge = queuedRelease > 0 && (sim.mode === "deck" || sim.mode === "raft" || sim.mode === "vine");
        sub(STEP, { push: input.push, releaseEdge });
        if (events.released) queuedRelease = 0;
      }
      return events;
    },
    preview(out, count, seconds = spec.previewSec) {
      if (seconds === 0 || sim.mode !== "vine" || sim.vs <= 0.5) return { points: 0, hit: false };
      const dt = 1 / 60;
      const every = Math.max(1, Math.round(seconds / dt / count));
      let s = sim.s;
      let y = sim.y;
      let vy = sim.vy;
      let points = 0;
      for (let i = 1; points < count; i += 1) {
        const prevY = y;
        vy -= G * dt;
        s += sim.vs * dt;
        y += vy * dt;
        if (i % every === 0) {
          out[points * 2] = s;
          out[points * 2 + 1] = y;
          points += 1;
        }
        if (vy < 0 && landingAt(s, prevY, y, i * dt) > sim.node) return { points, hit: true };
        for (let n = sim.node + 1; n <= last; n += 1) {
          if (nodes[n]!.type === "vine" && canGrab(n, i * dt) && touchesVine(n, s, y, spec.catchR * 0.85)) return { points, hit: true };
        }
      }
      return { points, hit: false };
    },
  };
  return sim;
}
