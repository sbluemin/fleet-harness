/** 지역 밖 구릉과 길가의 초원 군락. */

import { resolveVillageSeat, VILLAGE_SEAT_COUNT, WORLD_MAIN_ROADS, WORLD_REGION_SITES } from "../world-layout.js";
import { WORLD_MEADOW_CORE_RADIUS, WORLD_PLAY_RADIUS } from "../world-scale.js";
import type { SceneContext } from "./scene-context.js";
import { hash2, roadRibbonHalfWidth } from "./scene-math.js";
import { MEADOW_HILLS, meadowFlowerColor } from "./scene-meadow-hills.js";
import { buildWayside, type Wayside } from "./scene-meadow-wayside.js";
import { addContactShadow } from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { distSqPointToSegment2D } from "./scene-road-query.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import { addCameraOccluder, addGrassClearZone, hasPropOverlap, isClearPropSpot } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";

export { meadowFlowerColor, sampleMeadowHillOffset } from "./scene-meadow-hills.js";

const seats = Array.from({ length: VILLAGE_SEAT_COUNT }, (_, i) => resolveVillageSeat(i));

function clear(ctx: SceneContext, pass: WorldRebuildPass, x: number, z: number, radius: number): boolean {
  // isClearPropSpot은 지역·시냇물·현재 마을과 길을 거른다. 길 여백 계수(0.75)를 상쇄한다.
  if (Math.hypot(x, z) + radius >= WORLD_PLAY_RADIUS || !isClearPropSpot(ctx, pass, x, z, (radius + 0.6) / 0.75)) return false;
  if (pass.placedTrees.touches(x, z, radius + 1) || hasPropOverlap(ctx, pass, x, z, radius)) return false;
  for (const site of WORLD_REGION_SITES) {
    if ((x - site.x) ** 2 + (z - site.z) ** 2 < (radius + site.radius + 1) ** 2) return false;
  }
  // 아직 비어 있는 자리도 최대 마을(12.7m)과 정문까지 통째로 남겨 둔다.
  for (const v of seats) {
    if ((x - v.x) ** 2 + (z - v.z) ** 2 < (radius + 19) ** 2
      || distSqPointToSegment2D(x, z, v.x, v.z, v.road.x, v.road.z) < (radius + 3) ** 2) return false;
  }
  return true;
}

function outcrop(ctx: SceneContext, pass: WorldRebuildPass, x: number, z: number): void {
  const b = pass.bucketBuilder;
  const angle = hash2(x, z) * Math.PI * 2;
  for (let k = 0; k < 5; k++) {
    const a = angle + 2.4 * k;
    const px = x + Math.cos(a) * Math.sqrt(k) * 1.15;
    const pz = z + Math.sin(a) * Math.sqrt(k) * 1.15;
    const y = getTerrainBaseHeight(ctx, px, pz);
    const size = 1.56 - 0.26 * k;
    if (k === 0 && Math.hypot(x, z) > WORLD_MEADOW_CORE_RADIUS + 50 && ctx.core.assetRegistry.hasCustomModel("mossy-boulder")) {
      queueInstancedSlot(ctx, "mossy-boulder", { x: px, y: y - 0.1, z: pz, rotationY: a, scale: size });
    } else {
      b.addDodeca(ctx.vegetation.matGladeRock, [px, y + size * 0.31, pz], [size * 1.8, size * 1.4, size * 1.25],
        [0.18, a, -0.23], { flat: true, receiveShadow: true, color: k % 2 ? 0xd8e7bb : 0xffeccb });
    }
    addContactShadow(ctx, b, px, pz, size * 1.18, size * 0.94, a);
    addGrassClearZone(ctx, px, pz, size * 0.7);
    ctx.spatial.colliders.push({ x: px, z: pz, r: size * 0.7 });
    if (k < 2) addCameraOccluder(ctx, px, pz, size * 0.8, size * 1.15, 0, "prop");
  }
  pass.placedMicroProps.add(x, z, 3.6);
}

function flowerDrift(ctx: SceneContext, pass: WorldRebuildPass, x: number, z: number): void {
  const { matBushCrown, matBushBlossom } = ctx.materials;
  const b = pass.bucketBuilder;
  const yaw = hash2(z, x) * Math.PI;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  // 바람을 따라 떨어져 핀 세 무리. 들꽃은 기존 구획이 가까워질 때만 심는다.
  for (let i = -1; i <= 1; i++) {
    const along = i * 2.55;
    const across = hash2(x + i, z) * 1.8 - 0.9;
    const px = x + along * cos - across * sin;
    const pz = z + along * sin + across * cos;
    pass.gladeFlowerAnchors.push({ x: px, z: pz, count: i === 0 ? 46 : 27, minR: 0.05, spread: 2.15 });
    // 잎 매트가 밑동을 덮고 큰 꽃송이가 들꽃 사이로 드러난다.
    const y = getTerrainBaseHeight(ctx, px, pz);
    b.add("leafCrown", matBushCrown, [px, y + 0.05, pz], [1.75, 0.32, 1.15], [0, -yaw, 0],
      { color: 0x70ab3b, receiveShadow: true });
    for (let j = 0; j < 9; j++) {
      const a = j * 2.4;
      const fx = px + Math.cos(a) * Math.sqrt(j) * 0.2;
      const fz = pz + Math.sin(a) * Math.sqrt(j) * 0.2;
      b.add("bushBloom", matBushBlossom, [fx, y + 0.23 - j * 0.008, fz], [0.32, 0.16, 0.32],
        [0.4 * Math.sin(a), a, 0.18], { color: meadowFlowerColor(fx, fz, 0xfff9c6), receiveShadow: true });
    }
  }
  // 억새 잎과 은빛 이삭은 같은 바람·눈 셰이더로 묶는다.
  for (let i = 0; i < 10; i++) {
    const along = (hash2(x + i, z) - 0.5) * 6;
    const across = 1.2 + hash2(z + i, x) * 1.85;
    const px = x + along * cos - across * sin;
    const pz = z + along * sin + across * cos;
    const y = getTerrainBaseHeight(ctx, px, pz);
    const h = 0.78 + hash2(px, pz) * 0.66;
    const tilt = 0.12 + 0.24 * hash2(pz, px);
    b.withFrame(px, y - 0.065, pz, hash2(pz, px + 1) * 1.8 - 1.4, 1, () => {
      for (let j = -2; j <= 2; j++) {
        const lean = tilt + j * (0.17 + 0.15 * hash2(i, j));
        const length = h * (1 - Math.abs(j) * 0.18);
        b.add("leafCrown", matBushCrown, [Math.sin(lean) * length * 0.5, Math.cos(lean) * length * 0.5, j * 0.06],
          [0.063, length, 0.095], [0, 0, -lean], { color: j % 2 ? 0xc5e76a : 0x9cd451, receiveShadow: true });
      }
      b.add("leafCrown", matBushCrown, [Math.sin(tilt) * h, Math.cos(tilt) * h, 0], [0.095, h * 0.37, 0.09],
        [0, 0, -tilt - 0.16], { color: i % 2 ? 0xffdd85 : 0xfff2cc, receiveShadow: true });
    });
  }
  pass.placedMicroProps.add(x, z, 5);
}

const FOOTPRINT: Record<Wayside, number> = { camp: 3.9, bridge: 3.55, shelter: 2.25, sign: 1 };

function dressRoutes(ctx: SceneContext, pass: WorldRebuildPass) {
  const restAreas: { x: number; z: number }[] = [];
  const b = pass.bucketBuilder;
  for (const [index, road] of WORLD_MAIN_ROADS.entries()) {
    const loop = road.id.startsWith("loop-");
    if (!loop && !road.id.startsWith("trunk-") && !road.id.startsWith("ring-")) continue;
    let lastStop = -Infinity;
    let lastSign = -Infinity;
    let distance = 0;
    let stops = 0;
    let hasBridge = false;
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1]!;
      const p = road.points[i]!;
      const length = Math.hypot(p.x - a.x, p.z - a.z);
      distance += length;
      if (length < 1) continue;
      const mx = (a.x + p.x) / 2;
      const mz = (a.z + p.z) / 2;
      const r = Math.hypot(mx, mz);
      if (r < 93) continue;
      const tryPlace = (kind: Wayside): boolean => {
        const radius = FOOTPRINT[kind];
        const offset = roadRibbonHalfWidth(road.width) + radius + (kind === "sign" ? 0.95 : 2.6);
        const first = (index + i) % 2 ? 1 : -1;
        for (const side of [first, -first]) {
          const nx = side * (p.z - a.z) / length;
          const nz = side * (a.x - p.x) / length;
          const x = mx - nx * offset;
          const z = mz - nz * offset;
          if (!clear(ctx, pass, x, z, radius)) continue;
          // 울타리 기둥은 소품 목록 대신 제초 원을 남긴다. 공간 색인은 배치 후에 생긴다.
          if (ctx.spatial.grassClearZones.some((c) => (x - c.x) ** 2 + (z - c.z) ** 2 < (radius + c.r) ** 2)) continue;
          let built = false;
          const place = () => { built = buildWayside(ctx, b, kind, x, z, Math.atan2(nx, nz)); };
          if (kind === "sign") place();
          else b.withRange("detail", place);
          if (built) {
            pass.placedMicroProps.add(x, z, radius);
            if (kind !== "sign") restAreas.push({ x, z });
            return true;
          }
        }
        return false;
      };

      if (distance - lastSign > 95 && distance - lastStop > 20 && tryPlace("sign")) lastSign = distance;
      // 중앙의 150m 상세 구획을 지나면 길 양쪽에서 평탄한 쉼터 자리를 찾는다.
      if (r < 221 || distance - lastStop < 48) continue;
      if (!hasBridge && tryPlace("bridge")) hasBridge = true;
      else if (!tryPlace(loop && (stops + index) % 2 === 0 ? "camp" : "shelter")) continue;
      lastStop = distance;
      stops++;
    }
  }
  return restAreas;
}

export function placeMeadowDressing(ctx: SceneContext, pass: WorldRebuildPass): void {
  const stops = dressRoutes(ctx, pass);
  pass.bucketBuilder.withRange("detail", () => {
    for (const [x, z, radius] of MEADOW_HILLS) {
      for (let i = 0; i < 5; i++) {
        const a = i * 2.4;
        const px = x + Math.cos(a) * radius * i * 0.1;
        const pz = z + Math.sin(a) * radius * i * 0.1;
        if (!clear(ctx, pass, px, pz, 3.6)) continue;
        outcrop(ctx, pass, px, pz);
        break;
      }
    }
    for (const stop of stops) {
      for (let i = 0; i < 9; i++) {
        const x = stop.x + Math.cos(i * 2.4) * 10;
        const z = stop.z + Math.sin(i * 2.4) * 10;
        if (!clear(ctx, pass, x, z, 5)) continue;
        flowerDrift(ctx, pass, x, z);
        break;
      }
    }
    // 어긋난 초원 표본에서 비어 있는 곳만 골라 무리 사이에 여백을 남긴다.
    const innerSq = (WORLD_MEADOW_CORE_RADIUS + 8) ** 2;
    const spanSq = (WORLD_PLAY_RADIUS - 20) ** 2 - innerSq;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    for (let i = 1; i <= 720; i++) {
      const radius = Math.sqrt(innerSq + spanSq * i / 720);
      const angle = i * goldenAngle;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (clear(ctx, pass, x, z, 5)) flowerDrift(ctx, pass, x, z);
    }
  });
}
