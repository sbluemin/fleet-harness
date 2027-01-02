/** 목초지와 세 명소의 야생동물. 길·마을·충돌 격자가 완성된 뒤에만 자리를 고른다. */
import { Quaternion } from "three";

import { createAlpineTrailHit, queryAlpineTrail } from "../regions/alpine/alpine-terrain.js";
import { BOULDERS } from "../regions/canyon/canyon-layout.js";
import { GLADE, STELES, TOWER } from "../regions/forest/forest-layout.js";
import { REGION_PLACEMENTS } from "../regions/region-layout.js";
import type { SceneContext } from "./scene-context.js";
import { type Animal, FaunaBatch, settleAnimal, type Species } from "./scene-fauna-models.js";
import { hash2, smoothstep } from "./scene-math.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { minRoadDistance } from "./scene-road-query.js";
import { sphereInFrustum } from "./scene-sight.js";
import { hitsStaticCollider, isInsideAnyVillage } from "./scene-spatial.js";
import { getGroundHeight, isOnDeck, isWalkable, isWaterBlocked, resolveMovement } from "./scene-terrain.js";
import type { SceneFrame } from "./scene-update.js";

interface Resident extends Animal {
  homeX: number;
  homeZ: number;
  turn: number;
  remaining: number;
  duration: number;
  grazing: boolean;
  visible: boolean;
  frozen: boolean;
  gesture: "idle" | "lie" | "rise" | "shake" | "greet";
  partner: Resident | null;
  attentive: boolean;
  lastPose: number;
}

export interface FaunaState {
  animals: Resident[];
  nearby: Resident | null;
  friend: Resident | null;
  rider: boolean;
  batch: FaunaBatch | null;
  villages: WorldRebuildPass["villages"];
  resting: boolean;
}

const HABITAT = { sheep: null, rabbit: null, deer: "forest", goat: "alpine", lizard: "canyon" } as const;
const RADIUS = { sheep: 1.18, rabbit: 0.61, deer: 1.58, goat: 1.32, lizard: 1.1 };
const SPEED = { sheep: 0.56, rabbit: 2.15, deer: 0.91, goat: 0.64, lizard: 4.45 };
const RANGE = { sheep: 84, rabbit: 52, deer: 88, goat: 84, lizard: 46 };
const TAU = 2 * Math.PI;
const FLOCKS = 20;
const WARRENS = 18;
const RABBIT_TURN = 1.2;
const RABBIT_TOUCH = 2.4;
const RABBIT_NOSE = .65;
const HOP_TIME = .36;
const ROCKS = 12;
const CLEARINGS = [GLADE, STELES, TOWER, { x: 8, z: 72 }];
// 산길 선반은 길 밖으로 나서면 바로 절벽이다. 산기슭과 남쪽 능선의 완만한 턱에서부터 찾는다.
const LEDGES = [[101, -55], [37, -103], [-63, 69], [51, 61], [-11, 75], [-85, 47], [23, 85]] as const;
const trail = createAlpineTrailHit();

export function initFaunaState(ctx: SceneContext): void {
  ctx.fauna.animals = [];
  ctx.fauna.batch = null;
  ctx.fauna.villages = [];
  ctx.fauna.resting = false;
  ctx.fauna.nearby = ctx.fauna.friend = null;
  ctx.fauna.rider = false;
}

export function setupFauna(ctx: SceneContext): void {
  const capacity = FLOCKS * 5 + WARRENS * 2 + CLEARINGS.length * 3 + LEDGES.length * 2 + ROCKS;
  ctx.fauna.batch = new FaunaBatch(ctx, capacity, FLOCKS * 5);
}

function clearGround(ctx: SceneContext, species: Species, x: number, z: number): boolean {
  const r = RADIUS[species];
  const field = ctx.regions.regionField;
  if (field.regionAt(x, z) !== HABITAT[species] || isOnDeck(ctx, x, z)) return false;
  if (isInsideAnyVillage(ctx.fauna, x, z, r + 1.5)) return false;
  const road = minRoadDistance(ctx, x, z);
  if (road.dist < road.halfWidth + r + 0.8 || hitsStaticCollider(ctx, x, z, r)) return false;
  if ((species === "goat" || species === "deer") && field.surface(x, z) !== "grass") return false;
  if (species === "goat") {
    const p = REGION_PLACEMENTS.alpine;
    queryAlpineTrail(x - p.x, z - p.z, trail);
    if (trail.distance < trail.halfWidth + r) return false;
  }
  // isWalkable은 물·이동 한계와 동적 충돌체까지 확인한다. 발을 내딛는 자리도 물가·급경사를 피한다.
  if (!isWalkable(ctx, x, z, r)) return false;
  const y = getGroundHeight(ctx, x, z);
  const reach = r * 0.7;
  const limit = reach * (species === "lizard" ? 0.11 : 0.23);
  for (let i = 0; i < 4; i++) {
    const px = x + (i === 0 ? reach : i === 1 ? -reach : 0);
    const pz = z + (i === 2 ? reach : i === 3 ? -reach : 0);
    if (Math.abs(getGroundHeight(ctx, px, pz) - y) > limit || isWaterBlocked(ctx, px, pz)) return false;
  }
  return true;
}

function overlaps(animals: Resident[], species: Species, x: number, z: number, self?: Resident): boolean {
  for (let i = 0; i < animals.length; i++) {
    const other = animals[i]!;
    if (other === self) continue;
    const dx = x - other.x;
    const dz = z - other.z;
    const gap = (RADIUS[species] + RADIUS[other.species]) * (self ? 0.85 : 1.22);
    if (dx * dx + dz * dz < gap * gap) return true;
  }
  return false;
}

function placeGroup(ctx: SceneContext, pass: WorldRebuildPass, species: Species,
  cx: number, cz: number, count: number, spread: number): void {
  const animals = ctx.fauna.animals;
  const start = animals.length;
  for (let i = 0; i < count * 10 && animals.length - start < count; i++) {
    const angle = hash2(cx + i, cz) * TAU;
    const dist = i === 0 && species === "goat" ? 0 : Math.sqrt(hash2(cz + i, cx)) * spread;
    const x = cx + Math.sin(angle) * dist;
    const z = cz + Math.cos(angle) * dist;
    if (overlaps(animals, species, x, z) || pass.placedMicroProps.touches(x, z, RADIUS[species])) continue;
    if (!clearGround(ctx, species, x, z)) continue;
    const seed = hash2(x, z);
    const variant = species === "deer" ? animals.length === start : seed > 0.48;
    const index = animals.length - start;
    const gesture = (species === "deer" && index === 1) || (species === "sheep" && index === 2)
      ? "lie" : species === "sheep" && index === 3 ? "shake" : "idle";
    const duration = gesture === "lie" ? 6 : 4;
    const a: Resident = {
      species, variant, coat: (hash2(cx, cz) + index * .618) % 1, fold: 0, shake: 0, greet: 0, scale: 0.91 + hash2(z, x) * 0.19,
      x, z, y: 0, homeX: x, homeZ: z, yaw: seed * TAU, tilt: new Quaternion(),
      time: seed * 16, graze: 0, stride: 0, turn: 0, moving: false, visible: false, frozen: false,
      gesture, partner: null, attentive: false, lastPose: -Infinity,
      duration, remaining: gesture === "idle" ? 0.6 + hash2(x, cz) * 3.4 : duration,
      grazing: gesture === "idle" && seed < 0.65,
    };
    settleAnimal(ctx, a);
    animals.push(a);
  }
  if (species === "sheep" && animals.length - start < 3) animals.length = start;
}

export function rebuildFauna(ctx: SceneContext, pass: WorldRebuildPass): void {
  const state = ctx.fauna;
  const companion = state.friend?.species;
  state.nearby = state.friend = null;
  state.animals.length = 0;
  state.villages = pass.villages;
  // 광장의 지상·비행 카메라에 들어오지 않는 중간 목초지부터 바깥 고리까지 분산한다.
  for (let i = 0; i < FLOCKS; i++) {
    const angle = (i + 0.45) * TAU / FLOCKS;
    const distance = 165 + (i % 4) * 35;
    placeGroup(ctx, pass, "sheep", Math.cos(angle) * distance, Math.sin(angle) * distance, 3 + i % 3, 6);
  }
  // 나무를 심은 순서가 북쪽부터여도 토끼가 한쪽으로 몰리지 않게 방위마다 한 쌍만 놓는다.
  const warrens = new Set<number>();
  for (const flower of pass.gladeFlowerAnchors) {
    if (warrens.size >= WARRENS) break;
    const sector = Math.floor(((Math.atan2(flower.z, flower.x) + TAU) % TAU) * WARRENS / TAU);
    if (warrens.has(sector) || Math.hypot(flower.x, flower.z) < 126) continue;
    const angle = hash2(flower.x, flower.z) * TAU;
    const x = flower.x + Math.sin(angle) * flower.spread;
    const z = flower.z + Math.cos(angle) * flower.spread;
    if (state.animals.some((a) => a.species === "rabbit" && Math.hypot(x - a.x, z - a.z) < 35)) continue;
    const before = state.animals.length;
    placeGroup(ctx, pass, "rabbit", x, z, 2, 3.8);
    if (state.animals.length > before) warrens.add(sector);
  }
  const { forest, alpine, canyon } = REGION_PLACEMENTS;
  for (const p of CLEARINGS) {
    placeGroup(ctx, pass, "deer", forest.x + p.x, forest.z + p.z, 3, p === TOWER ? 19 : 10);
  }
  for (const [x, z] of LEDGES) {
    placeGroup(ctx, pass, "goat", alpine.x + x, alpine.z + z, 2, 6);
  }
  for (let i = 0; i < BOULDERS.length; i += Math.max(1, Math.ceil(BOULDERS.length / ROCKS))) {
    const rock = BOULDERS[i]!;
    placeGroup(ctx, pass, "lizard", canyon.x + rock.x, canyon.z + rock.z, 1, 4.8);
  }
  if (companion) state.friend = state.animals.find(a => a.species === companion) ?? null;
  state.batch?.begin();
  state.batch?.end();
}

function finishGesture(a: Resident): void {
  a.gesture = "idle";
  a.fold = a.shake = a.greet = 0;
  a.partner = null;
}

function pause(a: Resident): void {
  finishGesture(a);
  a.moving = false;
  a.stride = 0;
  a.turn = 0;
  const seed = hash2(a.x, a.time);
  if ((a.species === "sheep" || a.species === "deer") && seed < .27) a.gesture = "lie";
  else if (a.species !== "deer" && a.species !== "lizard" && seed > .78) a.gesture = "shake";
  a.grazing = a.gesture === "idle" && seed < .65;
  a.duration = a.remaining = (a.gesture === "lie" ? 5 : 2.8) + 5 * hash2(a.z, a.time);
}

// 근처에서 쉬고 있는 둘만 짝을 짓는다. 다가올 때도 평소의 보행·충돌 판정을 따른다.
function greetNeighbor(ctx: SceneContext, a: Resident): boolean {
  const rabbit = a.species === "rabbit";
  let nearest: Resident | undefined;
  let reach = rabbit ? 7.6 : 5.6;
  for (const b of ctx.fauna.animals) {
    if (b === a || b.species !== a.species || b.moving || b.gesture !== "idle" || !b.visible || b.frozen
      || b === ctx.fauna.friend || (!rabbit && b.graze > .2) || b.attentive) continue;
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    // 토끼는 양쪽에서 한 번씩 뛰어올 거리가 필요하다.
    const minDistance = rabbit ? RABBIT_NOSE * (a.scale + b.scale) + 1 : 1.28 * (a.scale + b.scale);
    if (d > reach || d < minDistance) continue;
    nearest = b;
    reach = d;
  }
  if (!nearest) return false;
  a.partner = nearest;
  nearest.partner = a;
  const duration = rabbit
    ? RABBIT_TURN + (reach - RABBIT_NOSE * (a.scale + nearest.scale)) / (2 * SPEED.rabbit) + RABBIT_TOUCH
    : 3.9 + Math.max(0, reach - 2.7) / (2 * SPEED.sheep);
  for (const animal of [a, nearest]) {
    animal.gesture = "greet";
    if (!rabbit) animal.graze = 0;
    animal.duration = animal.remaining = duration;
  }
  return true;
}

function turnToward(a: Resident, dx: number, dz: number, limit: number): number {
  const yaw = Math.atan2(dx, dz) - a.yaw;
  const delta = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  a.yaw += Math.sign(delta) * Math.min(Math.abs(delta), limit);
  return delta;
}

function approachPartner(ctx: SceneContext, a: Resident, b: Resident, dt: number): void {
  const rabbit = a.species === "rabbit";
  const elapsed = a.duration - a.remaining;
  if (rabbit) a.graze = Math.max(0, a.graze - dt * 2);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const delta = turnToward(a, dx, dz, dt * 2.7);
  const gap = Math.hypot(dx, dz) - (rabbit ? RABBIT_NOSE : 1.37) * (a.scale + b.scale);
  a.moving = false;
  if (Math.abs(delta) < .08 && gap > .005 && (!rabbit || elapsed > RABBIT_TURN)) {
    const step = Math.min(gap, dt * SPEED[a.species]);
    const x = a.x + Math.sin(a.yaw) * step;
    const z = a.z + Math.cos(a.yaw) * step;
    if (!overlaps(ctx.fauna.animals, a.species, x, z, a) && clearGround(ctx, a.species, x, z)) {
      a.x = x;
      a.z = z;
      if (rabbit) {
        // 둘이 돌아본 뒤 남은 거리를 온전한 뜀으로 나누어 코 앞에 착지한다.
        const travel = a.duration - RABBIT_TURN - RABBIT_TOUCH;
        const hops = Math.max(1, Math.round(travel / HOP_TIME));
        a.stride = Math.PI * hops * Math.min(1, (elapsed - RABBIT_TURN) / travel);
      } else a.stride += step * 5;
      a.moving = true;
    }
  }
  if (a.moving || delta !== 0) settleAnimal(ctx, a);
  const contact = rabbit ? smoothstep(RABBIT_TOUCH, RABBIT_TOUCH - .35, a.remaining) : 1;
  a.greet = contact * smoothstep(.2, .01, gap) * smoothstep(0, .6, a.remaining)
    * (.68 + .32 * Math.sin(5 * elapsed + a.coat * 3));
}

function advance(ctx: SceneContext, a: Resident, dt: number): void {
  a.time += dt;
  a.remaining -= dt;
  if (a.partner) {
    const b = a.partner;
    if (a.remaining > 0 && b.partner === a && b.visible && !b.frozen && !b.attentive && b !== ctx.fauna.friend) {
      approachPartner(ctx, a, b, dt);
      return;
    }
    a.moving = false;
    a.stride = a.remaining = 0;
  }
  if (!a.moving && a.remaining <= 0) {
    const seek = a.gesture === "idle" && (a.species === "rabbit" || a.species === "sheep")
      && hash2(a.z, a.time) < .65;
    const part = a.species === "rabbit" && a.gesture === "greet";
    finishGesture(a);
    if (seek && greetNeighbor(ctx, a)) return;
    const dx = a.homeX - a.x;
    const dz = a.homeZ - a.z;
    const seed = hash2(a.x, a.time);
    const target = part ? a.yaw + Math.PI + (seed - .5) * 1.5
      : dx * dx + dz * dz > 6 ? Math.atan2(dx, dz) : seed * TAU;
    a.turn = Math.atan2(Math.sin(target - a.yaw), Math.cos(target - a.yaw));
    a.moving = true;
    a.duration = a.remaining = a.species === "rabbit" ? HOP_TIME * 3 : a.species === "lizard" ? 0.52 : 2 + seed * 1.8;
  }
  if (!a.moving) {
    const edge = Math.min(a.remaining, a.duration - a.remaining);
    a.graze = a.grazing ? smoothstep(0, 0.85, edge) : 0;
    if (a.gesture === "lie") a.fold = smoothstep(.35, 1.6, edge);
    if (a.gesture === "shake") {
      const t = a.duration - a.remaining - .65;
      a.shake = Math.sin(t * 19) * smoothstep(0, .26, t) * (1 - smoothstep(.92, 1.65, t));
    }
    return;
  }
  a.graze = 0;
  if (Math.abs(a.turn) > 0.001) {
    const step = Math.sign(a.turn) * Math.min(Math.abs(a.turn), dt * (a.species === "lizard" ? 9 : 2.4));
    a.yaw += step;
    a.turn -= step;
    a.remaining = a.duration;
    settleAnimal(ctx, a);
    return;
  }
  const distance = SPEED[a.species] * Math.min(dt, Math.max(0, a.remaining + dt));
  const x = a.x + Math.sin(a.yaw) * distance;
  const z = a.z + Math.cos(a.yaw) * distance;
  if (overlaps(ctx.fauna.animals, a.species, x, z, a) || !clearGround(ctx, a.species, x, z)) {
    pause(a);
    return;
  }
  a.x = x;
  a.z = z;
  a.stride = a.species === "rabbit" ? (1 - a.remaining / a.duration) * Math.PI * 3 : a.stride + distance * (a.species === "lizard" ? 11 : 5);
  settleAnimal(ctx, a);
  if (a.remaining <= 0) pause(a);
}

function walkWithPlayer(ctx: SceneContext, a: Resident, frame: SceneFrame): void {
  if (!frame.player || ctx.fauna.rider) return;
  const player = frame.player;
  const dx = player.x - a.x;
  const dz = player.z - a.z;
  const distance = Math.hypot(dx, dz);
  const dt = Math.min(frame.dt, .06);
  a.time += dt;
  a.moving = distance > 2.1;
  a.graze = 0;
  if (!a.moving) return;
  a.yaw = Math.atan2(dx, dz);
  if (distance > 14) {
    // 순간 이동하거나 멀리 날아간 뒤엔 발을 디딜 수 있는 자리로 따라온다.
    for (let i = 0; i < 12; i++) {
      const x = player.x + Math.sin(i * Math.PI / 6) * 2;
      const z = player.z + Math.cos(i * Math.PI / 6) * 2;
      if (!isWalkable(ctx, x, z, .6)) continue;
      a.x = x;
      a.z = z;
      break;
    }
  } else {
    const step = Math.min(distance - 2, dt * Math.min(13, distance * 2));
    const p = resolveMovement(ctx, a.x, a.z, a.x + dx * step / distance, a.z + dz * step / distance, .45);
    a.stride += Math.hypot(a.x - p.x, a.z - p.z) * 3.7;
    a.x = p.x;
    a.z = p.z;
  }
  settleAnimal(ctx, a);
}

export function updateFauna(ctx: SceneContext, frame: SceneFrame): void {
  const { batch, animals } = ctx.fauna;
  if (!batch) return;
  const camera = frame.cameraPos;
  const rest = frame.nightFactor > 0.65 || !!ctx.core.options?.isReducedMotion?.();
  const { sight } = ctx.sightCulling;
  let repack = rest !== ctx.fauna.resting;
  let animated = false;
  ctx.fauna.resting = rest;
  const player = frame.player;
  const friend = ctx.fauna.friend;
  if (friend) {
    finishGesture(friend);
    walkWithPlayer(ctx, friend, frame);
  }
  let closest = 4.5 ** 2;
  ctx.fauna.nearby = null;
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i]!;
    const nearby = player ? (player.x - a.x) ** 2 + (player.z - a.z) ** 2 : Infinity;
    if (nearby < closest) {
      ctx.fauna.nearby = a;
      closest = nearby;
    }
    let visible = false;
    let frozen = rest && a !== friend;
    if (camera) {
      const dx = a.x - camera.x;
      const dy = a.y - camera.y;
      const dz = a.z - camera.z;
      const range = RANGE[a.species];
      const distanceSq = dx * dx + dy * dy + dz * dz;
      // 직전 렌더 시야에 회전 여유를 둔다. 먼 띠에서는 쉬는 자세를 한 번만 기록한다.
      visible = distanceSq < range * range && (!sight.pixelsPerRadian
        || sphereInFrustum(sight.view, a.x, a.y + 1, a.z, 3 + range * 0.08));
      frozen ||= distanceSq > range * range * 0.64;
    }
    if (a.visible !== visible || (visible && a.frozen !== frozen)) repack = true;
    a.visible = visible;
    a.frozen = frozen;
    a.attentive = nearby < 4.6 ** 2;
    if (!visible || frozen) continue;
    if (a !== friend) {
      const dt = Math.min(.06, frame.dt);
      // 다가오다 물러서도 일어나던 동작은 마친다. 산책·탑승은 위에서 바로 전환한다.
      if (a.attentive && a.gesture === "lie" && a.fold > 0) {
        a.gesture = "rise";
        a.duration = a.remaining = .42 * a.fold;
      }
      if (a.gesture === "rise") {
        a.time += dt;
        a.remaining -= dt;
        a.fold = Math.min(a.fold, smoothstep(0, a.duration, a.remaining));
        if (a.remaining <= 0) finishGesture(a);
      } else if (player && a.attentive) {
        if (a.moving) pause(a);
        finishGesture(a);
        a.time += frame.dt;
        if (a.species === "deer" || a.species === "sheep") {
          const turn = turnToward(a, player.x - a.x, player.z - a.z, dt * 3.6);
          if (Math.abs(turn) > .0001) settleAnimal(ctx, a);
        } else a.yaw = Math.atan2(player.x - a.x, player.z - a.z);
        a.graze = 0;
      } else advance(ctx, a, dt);
    }
    animated = true;
  }
  if (!repack && !animated) return;
  batch.begin(repack);
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i]!;
    if (!a.visible) continue;
    // 이동과 상호작용은 매번 처리한다. 먼 동물의 뼈와 그림자만 초당 24번으로 제한한다.
    const distant = camera && (a.x - camera.x) ** 2 + (a.z - camera.z) ** 2 > 28 ** 2;
    const reuse = !repack && (a.frozen || (!!distant && a !== friend && !a.attentive
      && frame.elapsed >= a.lastPose && frame.elapsed - a.lastPose < 1 / 24));
    batch.draw(a, a.frozen, reuse);
    if (!reuse) a.lastPose = frame.elapsed;
  }
  batch.end();
}

export function disposeFauna(ctx: SceneContext): void {
  ctx.fauna.batch?.dispose();
  ctx.fauna.batch = null;
  ctx.fauna.animals.length = 0;
  ctx.fauna.villages = [];
}
