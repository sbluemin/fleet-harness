import type { LiveActorMotion } from "../../choreography-director.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";

const { operations, pier, carrier } = base;
export const flagship = base.carriers[1];
export const deckY = carrier.deckHeight + carrier.waterY;
const signal = { x: pier.deck.x0 + 16, z: pier.deck.z1 - 1, y: pier.y, role: "signal" } as const;
const guide = { x: flagship.x + 4, z: flagship.z - 5.55, y: deckY, role: "guide" } as const;
const briefing = { x: operations.x, z: operations.z + 2.1, y: base.plazaY, role: "briefing" } as const;
type Station = { x: number; y: number; z: number; role: "signal" | "cargo" | "briefing" | "guide" };

// 부두 시작점 기준. 북측 6m 운반 구간은 24m 간격 계류 말뚝과 전망대를 피한다.
const cargoOffsets = [5, 17, 25, 53, 66, 75, 89, 98];
const signalOffsets = [10, 20, 30, 60, 70, 80, 90, 100];

function station(index: number): Station {
  if (index === 0) return signal;
  if (index === 1) return guide;
  if (index === 2) return briefing;
  // 하역 동선은 북쪽 가장자리, 신호는 남쪽. 전망대와 가운데 보행로를 비운다.
  const row = Math.floor((index - 3) / 3);
  if (row < cargoOffsets.length) {
    if (index % 3 === 0) {
      return { x: pier.deck.x0 + cargoOffsets[row]!, z: pier.deck.z0 + 1, y: pier.y, role: "cargo" };
    }
    if (index % 3 === 2) return { ...signal, x: pier.deck.x0 + signalOffsets[row]! };
  }
  // 유도원은 활주로·함교·주기 위치를 피해 갑판 북쪽에 선다.
  const slot = row < cargoOffsets.length ? row : index - 3 - 2 * cargoOffsets.length;
  return { ...guide, x: guide.x + 4 + (slot % 21) * 4, z: flagship.z - 6 - Math.floor(slot / 21) * 2 };
}

interface Watch {
  slot: number;
  post: Station;
  since: number;
  crossing?: { x: number; y: number; z: number; elapsed: number };
}

// 실제 지휘관을 재사용한다. 단독 당직일 때만 부두와 갑판을 오가고 증원 시에는 동시에 맡는다.
export function createNavalWatch() {
  const crew = new Map<string, Watch>();
  const order: Watch[] = [];
  function remove(id: string) {
    const leaving = crew.get(id);
    if (!leaving) return;
    crew.delete(id);
    // 빈 자리는 맨 뒤 한 명만 채운다. 나머지 지휘관의 동작과 위치는 유지한다.
    const last = order.pop()!;
    if (last !== leaving) {
      last.slot = leaving.slot;
      order[last.slot] = last;
      assign(last, station(last.slot));
    }
  }
  function sync(m: LiveActorMotion) {
    if (!m.spec.onDuty) {
      if (crew.has(m.spec.id)) {
        remove(m.spec.id);
        delete m.dutyPhase;
        m.flightAlt = m.flightRoll = m.flightPitch = 0;
        m.x = m.tx = m.spec.homeX;
        m.z = m.tz = m.spec.homeZ;
        m.carrying = false;
      }
      return;
    }
    if (crew.has(m.spec.id)) return;
    // 혼자 갑판을 지키는 동안 증원이 오면 새 지휘관이 곧바로 부두를 맡는다.
    let slot = crew.size;
    if (slot === 1 && order[0]?.post === guide) {
      order[0].slot = 1;
      order.push(order[0]);
      slot = 0;
    }
    const post = station(slot);
    const entry = { slot, post, since: 0 };
    order[slot] = entry;
    crew.set(m.spec.id, entry);
    m.dutyPhase = "stationed";
    m.x = m.tx = post.x;
    m.z = m.tz = post.z;
    m.hopBoost = 0;
  }

  function assign(watch: Watch, next: Station) {
    if (watch.post.x === next.x && watch.post.z === next.z) return;
    delete watch.crossing;
    watch.post = next;
    watch.since = 0;
  }

  function update(m: LiveActorMotion, dt: number, focused: boolean, reduced: boolean, ground: (x: number, z: number) => number) {
    const watch = crew.get(m.spec.id)!;
    if (!focused) watch.since += dt;
    if (crew.size === 1 && watch.since >= 10 && !reduced && !focused) {
      assign(watch, watch.post === signal ? guide : signal);
    }
    const { post } = watch;
    m.gazeTargetX = m.gazeTargetZ = null;
    m.carrying = m.moving = false;
    m.hopBoost = m.seatYOffset = m.moveSpeed = m.flightPitch = m.flightRoll = 0;
    m.expression = "focused";
    if (focused) {
      m.worldAnim = "talk";
      return;
    }
    if (!watch.crossing && (m.tz !== post.z || m.tx !== post.x)) {
      watch.crossing = { x: m.x, y: Math.max(-0.05, ground(m.x, m.z)) + m.flightAlt, z: m.z, elapsed: 0 };
    }
    m.tx = post.x;
    m.tz = post.z;
    const from = watch.crossing;
    if (from) from.elapsed += dt;
    if (from && !reduced && from.elapsed < 3.2) {
      // 함교 위로 먼저 올라가고 도착점에서 수직으로 내려온다.
      const t = from.elapsed / 3.2;
      const u = Math.max(0, Math.min(1, (t - 0.24) / 0.52));
      const s = u * u * (3 - 2 * u);
      const height = from.y + (post.y - from.y) * s + 4 * t * (1 - t) * (carrier.height + 24);
      m.x = from.x + (post.x - from.x) * s;
      m.z = from.z + (post.z - from.z) * s;
      m.flightAlt = Math.max(0, height - Math.max(-0.05, ground(m.x, m.z)));
      m.yaw = Math.atan2(post.x - from.x, post.z - from.z);
      m.flightPitch = (2 * t - 1) * 0.72;
      m.worldAnim = t < 0.76 ? "fly" : "dive";
      m.animPhase = from.elapsed;
      return;
    }
    if (from) {
      delete watch.crossing;
      watch.since = 0;
    }
    m.x = post.x;
    m.z = post.z;
    m.flightAlt = Math.max(0, post.y - Math.max(-0.05, ground(m.x, m.z)));
    const phase = reduced ? 0 : (watch.since + post.x * 0.13) % 8;
    m.animPhase = phase;
    if (post.role === "cargo") {
      m.x += Math.min(1, Math.max(0, Math.min(phase - 1, 8 - phase) / 3)) * 6;
      m.yaw = phase < 5 ? Math.PI / 2 : -Math.PI / 2;
      m.carrying = phase >= 1 && phase < 4.5;
      m.moving = m.carrying || phase >= 5;
      m.moveSpeed = m.moving ? 2 : 0;
      m.worldAnim = m.moving ? "walk" : "work-edit";
    } else if (post.role === "briefing") {
      m.yaw = Math.PI + 0.33 * Math.sin(phase);
      m.worldAnim = phase < 3 ? "work-read" : phase < 6 ? "talk" : "work-think";
    } else if (post.role === "signal") {
      m.yaw = phase < 3 ? 1.1 : 0.25;
      m.worldAnim = phase < 3 ? "work-read" : phase < 6 ? "wave" : "talk";
    } else {
      m.yaw = (post.z < flagship.z ? 0 : Math.PI) + (phase < 4 ? -0.58 : 0.58);
      m.worldAnim = phase < 3 ? "wave" : phase < 5 ? "cheer" : "work-think";
    }
  }

  return {
    sync, remove, update,
    clear() { order.length = 0; crew.clear(); },
  };
}
