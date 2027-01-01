import { type Scene, Vector3 } from "three";
import { mapActorWorkToAnim } from "../../../character/motion/actor-presentation-policy.js";
import { EXPEDITION_MOORING_MS } from "../../shared/world-types.js";
import type { LiveActorMotion } from "./choreography-director.js";
import { createDutyMeteors, dutyArc, FLIGHT_SECONDS, sampleDutyArc, type DutyArc } from "./duty-meteor.js";
import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "./regions/naval-base/layout.js";
import { createNavalWatch } from "./regions/naval-base/watch.js";
import type { WorldNavGrid } from "./world-nav-grid.js";

export interface DutyFlightLayout {
  readonly landing: { readonly x: number; readonly z: number };
  readonly pier: { readonly x: number; readonly z: number };
  /** 착륙장 기준 진입 고도와 구조물 위로 더 띄우는 높이(m). */
  readonly approachHeight: number;
  readonly deck?: (objectiveId: string) => Vector3 | undefined;
  readonly clearance: number;
}

// 기지 배치가 주입되기 전에는 기존 등대 항구의 빈 안벽과 주 부두를 쓴다.
const HARBOR_LAYOUT: DutyFlightLayout = {
  landing: { x: 356, z: -36 },
  pier: { x: 366, z: -30 },
  approachHeight: 100,
  clearance: 20,
};

const RETURN_DELAY_MS = 3 * 60_000;
const CHARGE = 0.72;
const LAND = 0.56;
const GAP = 0.66;

interface Deployment {
  slot: number;
  atBase: boolean;
  returnAt?: number;
  aboard?: boolean;
  trip?: { arc: DutyArc; start: number; returning: boolean; launched: boolean; landed: boolean };
}

// 착륙장 동쪽, 주 부두 입구 양옆. 중앙 통로와 북쪽 가로등을 비운다.
function berth(slot: number, pier: DutyFlightLayout["pier"]) {
  if (NAVAL_BASE_ENABLED) {
    const { operations } = NAVAL_BASE_LAYOUT;
    const a = [0, -1.02, 1.02, -1.81, 1.81][slot % 5]!;
    const r = 2.24 + Math.floor(slot / 5) * 1.65;
    return { x: operations.x + Math.sin(a) * r, z: operations.z - Math.cos(a) * r };
  }
  return {
    x: pier.x - (slot % 4) * 1.65,
    z: pier.z + (Math.floor(slot / 4) % 2 ? 1 : -1) * (1.62 + Math.floor(slot / 8) * 1.52),
  };
}

function settle(m: LiveActorMotion, x: number, z: number) {
  m.x = m.tx = x;
  m.z = m.tz = z;
  m.moving = false;
  m.moveSpeed = m.flightAlt = m.flightRoll = m.flightPitch = m.seatYOffset = m.hopBoost = 0;
  m.animPhase = 0;
  m.worldAnim = "idle";
}

export function createDutyFlights(
  scene: Scene,
  burst: (x: number, y: number, z: number, color: number, count: number) => void,
  layout: DutyFlightLayout = HARBOR_LAYOUT,
) {
  const watch = NAVAL_BASE_ENABLED ? createNavalWatch() : null;
  const deployments = new Map<string, Deployment>();
  const meteors = createDutyMeteors(scene);
  const point = new Vector3();
  let nextLaunch = 0;

  function sync(m: LiveActorMotion, initial: boolean) {
    if (m.spec.role === "commander") return watch?.sync(m);
    if (m.spec.role !== "commodore") return;
    const { onDuty, expedition } = m.spec;
    const returnAt = expedition?.doneAt ? expedition.doneAt + EXPEDITION_MOORING_MS : 0;
    let duty = deployments.get(m.spec.id);
    if (!duty && !onDuty && returnAt <= Date.now()) return;
    if (!duty) {
      const occupied = new Set(Array.from(deployments.values(), d => d.slot));
      let slot = 0;
      while (occupied.has(slot)) slot++;
      duty = { slot, atBase: initial };
      deployments.set(m.spec.id, duty);
      if (initial) {
        const post = berth(slot, layout.pier);
        settle(m, post.x, post.z);
        m.speech = "";
        m.speechTimer = 0;
      }
    }
    // 멈춘 배에서는 바로 마을로 간다. 귀항 대기는 목표 완료 시각을 기준으로 한다.
    if (onDuty) delete duty.returnAt;
    else if (returnAt) duty.returnAt = returnAt;
    else if (duty.aboard) duty.returnAt = 0;
    else duty.returnAt ??= Date.now() + RETURN_DELAY_MS;
    duty.aboard = !!expedition;
    // 도중에 목표가 끝나거나 재개돼도 진행 중인 비행을 마친 뒤 반대편으로 향한다.
    if (!duty.trip) m.dutyPhase = duty.atBase ? "stationed" : "outbound";
  }

  function update(
    m: LiveActorMotion, dt: number, now: number, focused: boolean, reduced: boolean,
    ground: (x: number, z: number) => number, grid: WorldNavGrid | null,
  ): void {
    if (watch && m.spec.role === "commander") return watch.update(m, dt, focused, reduced, ground);
    const duty = deployments.get(m.spec.id)!;
    const active = !!m.spec.onDuty || (duty.returnAt !== undefined && Date.now() < duty.returnAt);
    const deck = active && m.spec.expedition && layout.deck?.(m.spec.expedition.id);
    m.gazeTargetX = m.gazeTargetZ = null;
    m.carrying = false;

    if (!duty.trip && active !== duty.atBase && !focused) {
      const home = grid?.snapToOpen(m.spec.homeX, m.spec.homeZ, true) ?? { x: m.spec.homeX, z: m.spec.homeZ };
      const dest = active ? deck || layout.landing : home;
      const from = new Vector3(m.x, Math.max(-0.05, ground(m.x, m.z)) + m.flightAlt, m.z);
      const to = deck ? deck.clone() : new Vector3(dest.x, Math.max(-0.05, ground(dest.x, dest.z)), dest.z);
      const lane = [0, 1, -1, 2][duty.slot % 4]!;
      const arc = dutyArc(from, to, lane, layout.approachHeight + layout.clearance);
      const start = Math.max(now + CHARGE, nextLaunch);
      duty.trip = { arc, start, returning: !active, launched: false, landed: false };
      if (!reduced) nextLaunch = start + GAP;
      m.speechTimer = 0;
      m.speech = "";
    }

    const trip = duty.trip;
    if (trip) {
      if (!trip.launched && focused) {
        trip.start += dt;
        return;
      }
      const { arc, returning, start } = trip;
      const age = now - start;
      const t = Math.min(1, Math.max(0, age / FLIGHT_SECONDS));
      if (age < FLIGHT_SECONDS && !reduced) {
        const dx = arc.to.x - arc.from.x;
        const dz = arc.to.z - arc.from.z;
        m.yaw = Math.atan2(dx, dz);
        m.moving = age >= 0;
        m.moveSpeed = m.moving ? 24 : 0;
        m.expression = "happy";
        m.blush = 0.62;
        if (age < 0) {
          m.worldAnim = age < -CHARGE ? "idle" : "takeoff-charge";
          m.animPhase = Math.max(0, 1 + age / CHARGE);
          return;
        }
        if (!trip.launched) {
          trip.launched = true;
          meteors.launch(arc, start);
        }
        sampleDutyArc(arc, t, point);
        m.x = m.tx = point.x;
        m.z = m.tz = point.z;
        m.flightAlt = Math.max(0, point.y - Math.max(-0.05, ground(m.x, m.z)));
        m.flightRoll = Math.sin(t * 2 * Math.PI) * 0.31;
        m.flightPitch = (2 * t - 1) * 0.72;
        m.worldAnim = t < 0.14 ? "takeoff-ascend" : t < 0.72 ? "fly" : "dive";
        m.animPhase = t < 0.14 ? t / 0.14 : age;
        return;
      }

      if (!trip.landed) {
        trip.landed = true;
        settle(m, arc.to.x, arc.to.z);
        burst(m.x, arc.to.y + 0.6, m.z, 0xffda77, reduced ? 4 : 22);
      }
      if (!reduced && age < FLIGHT_SECONDS + LAND) {
        m.worldAnim = "hero-land";
        m.animPhase = (age - FLIGHT_SECONDS) / LAND;
        return;
      }
      duty.atBase = !returning;
      delete duty.trip;
      m.dutyPhase = returning ? "outbound" : "stationed";
    }

    if (!duty.atBase) {
      if (!active) {
        delete m.dutyPhase;
        deployments.delete(m.spec.id);
        settle(m, m.x, m.z);
      }
      return;
    }

    m.dutyPhase = active ? "stationed" : "returning";
    if (deck) {
      settle(m, deck.x, deck.z);
      m.seatYOffset = deck.y - Math.max(-.05, ground(deck.x, deck.z));
      m.yaw = Math.PI * .60;
      return;
    }
    const post = berth(duty.slot, layout.pier);
    const dx = post.x - m.x;
    const dz = post.z - m.z;
    const distance = Math.hypot(dx, dz);
    if (distance > 0.08 && !focused && !reduced) {
      const step = Math.min(1, (dt * 3.8) / distance);
      m.x += dx * step;
      m.z += dz * step;
      m.tx = post.x;
      m.tz = post.z;
      m.yaw = Math.atan2(dx, dz);
      m.moving = true;
      m.moveSpeed = 3.8;
      m.worldAnim = "walk";
    } else {
      settle(m, focused ? m.x : post.x, focused ? m.z : post.z);
      if (NAVAL_BASE_ENABLED) {
        const { operations } = NAVAL_BASE_LAYOUT;
        m.yaw = Math.atan2(operations.x - m.x, operations.z - m.z);
        m.worldAnim = !reduced && (now + duty.slot * 2) % 6 < 2 ? "talk" : "work-read";
        m.expression = "focused";
        return;
      }
      m.yaw = Math.PI / 2;
      m.worldAnim = mapActorWorkToAnim(m.spec.workStep ?? "read", m.spec.activity);
      m.expression = "focused";
    }
  }

  return {
    sync, update,
    remove(id: string) { deployments.delete(id); watch?.remove(id); },
    tick(now: number, reduced: boolean) {
      if (reduced) nextLaunch = 0;
      meteors.update(now, reduced);
    },
    dispose() {
      watch?.clear();
      deployments.clear();
      meteors.dispose();
    },
  };
}
