/** 길과 구릉을 따라 이어지는 들꽃과 억새. 마을이 생길 때마다 빈 구간을 다시 고른다. */

import { WORLD_MAIN_ROADS, WORLD_REGION_SITES, type WorldPoint } from "../world-layout.js";
import { WORLD_MEADOW_CORE_RADIUS, WORLD_PLAY_RADIUS } from "../world-scale.js";
import type { SceneContext } from "./scene-context.js";
import { hash2 } from "./scene-math.js";
import { meadowPalette } from "./scene-meadow-hills.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { hasPropOverlap, isClearPropSpot } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";

const PATCH_RADIUS = 2.3;
const SPACING = 3.2;

// 이 식생에는 충돌체가 없다. 현재 마을·진입로와 개울은 isClearPropSpot이 거르고 빈 마을 자리도 쓴다.
function canPlant(ctx: SceneContext, pass: WorldRebuildPass, x: number, z: number): boolean {
  const distance = Math.hypot(x, z);
  if (distance < WORLD_MEADOW_CORE_RADIUS + PATCH_RADIUS || distance > WORLD_PLAY_RADIUS - PATCH_RADIUS) return false;
  if (!isClearPropSpot(ctx, pass, x, z, 4) || pass.placedTrees.touches(x, z, PATCH_RADIUS + 0.4)
    || hasPropOverlap(ctx, pass, x, z, PATCH_RADIUS)) return false;
  for (const site of WORLD_REGION_SITES) {
    if ((x - site.x) ** 2 + (z - site.z) ** 2 < (site.radius + PATCH_RADIUS + 1) ** 2) return false;
  }
  return true;
}

function flowers(ctx: SceneContext, pass: WorldRebuildPass, x: number, z: number, yaw: number, palette: readonly [number, number]): void {
  const { matBushCrown, matBushBlossom } = ctx.materials;
  const b = pass.bucketBuilder;
  // 구획 한도와 무관하게 멀리서 보이는 꽃잎은 남기고, 가까워지면 기존 들꽃이 빈틈을 채운다.
  pass.gladeFlowerAnchors.push({ x, z, count: 24, minR: 0.2, spread: 1.95 });
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  for (const side of [-1, 1]) {
    const cx = x + side * (0.69 * cos - 0.31 * sin);
    const cz = z + side * (0.69 * sin + 0.31 * cos);
    const h = getTerrainBaseHeight(ctx, cx, cz);
    const scale = 0.75 + 0.38 * hash2(cx, cz);
    b.add("leafCrown", matBushCrown, [cx, h + 0.05, cz], [2.25 * scale, 0.52 * scale, 1.77 * scale], [0, -yaw, 0],
      { color: side > 0 ? 0x75ba45 : 0x559b44, receiveShadow: true });
    for (let j = 0; j < 8; j++) {
      const angle = j * 2.4 + side;
      const radius = Math.sqrt(j) * 0.33 * scale;
      const fx = cx + Math.cos(angle) * radius;
      const fz = cz + Math.sin(angle) * radius;
      const seed = hash2(fx, fz);
      const fy = getTerrainBaseHeight(ctx, fx, fz) + 0.38 * scale - radius * 0.15;
      const size = (0.46 + seed * 0.25) * scale;
      b.add("bushBloom", matBushBlossom, [fx, fy, fz], [size, size * 0.48, size],
        [Math.sin(angle) * 0.42, angle, -Math.cos(angle) * 0.36],
        { color: palette[seed < 0.65 ? 0 : 1], receiveShadow: true });
      if (j % 4 === 0) {
        b.add("bushBloom", matBushBlossom, [fx, fy + size * 0.2, fz], [0.18, 0.11, 0.18], undefined,
          { color: 0xffca32, receiveShadow: true });
      }
    }
  }
}

// 꽃띠 한쪽에 모여 난 억새. 같은 바람·적설 셰이더에서 이삭까지 함께 흔들린다.
function plumes(ctx: SceneContext, pass: WorldRebuildPass, x: number, z: number, yaw: number): void {
  const b = pass.bucketBuilder;
  const { matBushCrown } = ctx.materials;
  for (let i = 0; i < 8; i++) {
    const along = (i - 3.5) * 0.34;
    const across = 0.8 + hash2(z + i, x) * 0.75;
    const px = x + along * Math.cos(yaw) - across * Math.sin(yaw);
    const pz = z + along * Math.sin(yaw) + across * Math.cos(yaw);
    const h = 1.06 + hash2(px, pz) * 0.79;
    const tilt = 0.17 + 0.21 * hash2(pz, px);
    b.withFrame(px, getTerrainBaseHeight(ctx, px, pz) - 0.06, pz, hash2(pz, px + 1) * 1.8 - 1.4, 1, () => {
      for (let j = -1; j <= 1; j++) {
        const lean = tilt + j * (0.25 + 0.25 * hash2(i, j));
        const length = h * (j === 0 ? 1 : 0.68);
        b.add("leafCrown", matBushCrown, [Math.sin(lean) * length * 0.5, Math.cos(lean) * length * 0.5, j * 0.07],
          [0.095, length, 0.17], [0, 0, -lean], { color: j ? 0xb9d655 : 0x97bf3e, receiveShadow: true });
      }
      b.add("leafCrown", matBushCrown, [Math.sin(tilt) * h, Math.cos(tilt) * h, 0], [0.15, h * 0.39, 0.14],
        [0, 0, -tilt - 0.16], { color: i % 2 ? 0xffdb76 : 0xfff4cf, receiveShadow: true });
    });
  }
}

/** 16~30m로 휘어진 한 띠에서 나무·구조물에 걸리는 부분만 건너뛴다. */
function plantBand(ctx: SceneContext, pass: WorldRebuildPass, x: number, z: number, yaw: number): boolean {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const seed = hash2(x, z);
  const count = 7 + Math.floor(seed * 3);
  const patches: WorldPoint[] = [];
  for (let i = 0; i < count; i++) {
    const along = (i - (count - 1) * 0.5) * SPACING;
    const bend = 1.45 * Math.sin(i * 0.84 + seed * 6) + hash2(x + i, z) - 0.5;
    const px = x + along * cos - bend * sin;
    const pz = z + along * sin + bend * cos;
    if (canPlant(ctx, pass, px, pz)) patches.push({ x: px, z: pz });
  }
  if (patches.length < 4) return false;
  const first = patches[0]!;
  const last = patches[patches.length - 1]!;
  if (Math.hypot(last.x - first.x, last.z - first.z) < 12) return false;

  // 같은 색 들판에서도 긴 띠 일부는 이웃 색을 섞어 겹쳐 보이게 한다.
  const palette = meadowPalette(x, z, seed < 0.3 ? 2 : seed > 0.75 ? 1 : 0);
  for (const p of patches) {
    flowers(ctx, pass, p.x, p.z, yaw, palette);
    pass.placedMicroProps.add(p.x, p.z, PATCH_RADIUS);
  }
  const start = Math.floor(hash2(z, x) * (patches.length - 1));
  for (let i = start; i <= start + 1; i++) {
    const p = patches[i]!;
    plumes(ctx, pass, p.x, p.z, yaw);
  }
  return true;
}

export function placeFlowerBands(ctx: SceneContext, pass: WorldRebuildPass, stops: readonly WorldPoint[]): void {
  // 항구 남쪽 물가와 해바라기 농장 앞 능선은 넓은 등고선을 따라 색 띠가 겹쳐 보인다.
  for (const [x, z, yaw] of [
    [207, 53, 0.38], [215, 41, -0.25], [209, 31, 0.57],
    [191, 405, 0.79], [202, 393, 0.41], [180, 396, -0.85],
  ] as const) plantBand(ctx, pass, x, z, yaw);

  // 먼저 길과 나란히 심고 다음 길목에서는 반대편을 먼저 살핀다.
  for (const road of WORLD_MAIN_ROADS) {
    for (let i = 1; i < road.points.length; i += 3) {
      const a = road.points[i - 1]!;
      const p = road.points[i]!;
      if (Math.hypot(p.x, p.z) < WORLD_MEADOW_CORE_RADIUS - 8) continue;
      const yaw = Math.atan2(p.z - a.z, p.x - a.x);
      const offset = road.width + 5.8;
      const first = i % 2 ? 1 : -1;
      for (const side of [first, -first]) {
        const x = p.x - Math.sin(yaw) * offset * side;
        const z = p.z + Math.cos(yaw) * offset * side;
        if (plantBand(ctx, pass, x, z, yaw)) break;
      }
    }
  }
  for (const stop of stops) {
    const yaw = hash2(stop.x, stop.z) * Math.PI;
    for (const side of [-1, 1]) {
      if (plantBand(ctx, pass, stop.x - Math.sin(yaw) * side * 10, stop.z + Math.cos(yaw) * side * 10, yaw)) break;
    }
  }
  // 황금각으로 빈 들판에 고르게 후보를 뽑되 꽃띠들 사이에는 풀밭을 남긴다.
  const innerSq = (WORLD_MEADOW_CORE_RADIUS + 16) ** 2;
  const spanSq = (WORLD_PLAY_RADIUS - 18) ** 2 - innerSq;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const samples = 420;
  for (let i = 1; i <= samples; i++) {
    const radius = Math.sqrt(innerSq + spanSq * i / samples);
    const angle = i * goldenAngle;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    plantBand(ctx, pass, x, z, angle + Math.PI * hash2(x, z));
  }
}
