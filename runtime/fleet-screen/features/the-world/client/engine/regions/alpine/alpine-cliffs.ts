/** 능선을 따라 산에 붙어 이어지는 암벽과 그 발치의 바위. */

import { BufferAttribute, BufferGeometry, Color } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { buildRockGeometry, PaintedMeshBuilder, ROCK_DARK, ROCK_LIGHT, SNOW, SNOW_SHADE, transformOf } from "./alpine-geometry.js";
import { ALPINE_ROCKS, alpineHash, clearOfWater, glacierAmount, inWaterfallFace, nearFixture } from "./alpine-layout.js";
import { ALPINE_BRIDGE_S, alpineNoise, alpineRidge, createAlpineTrailHit, queryAlpineTrail } from "./alpine-terrain.js";

const REACH = 102;
const cSnow = new Color(SNOW);
const cSnowShade = new Color(SNOW_SHADE);
const cRockLight = new Color(ROCK_LIGHT);
const cRockDark = new Color(ROCK_DARK);

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 턱에는 눈이 앉고 벽은 산 전체를 가로지르는 층무늬를 띤다. */
function paintCliff(x: number, y: number, z: number, _nx: number, ny: number, _nz: number, out: Color): void {
  const drift = alpineNoise(x * 0.09 + 50, z * 0.09 + 12);
  const strata = Math.sin(y * 0.62 + drift * 5) * 0.5 + 0.5;
  out.copy(cRockDark).lerp(cRockLight, strata * 0.62 + Math.max(0, ny) * 0.4);
  const snow = smoothstep(0.52, 0.72, ny + (drift - 0.5) * 0.16);
  if (snow > 0) out.lerp(cSnowShade, snow * 0.5).lerp(cSnow, snow * 0.85);
}

/** 크기가 고르지 않은 덩어리: 가까운 씨앗 하나가 덩어리의 돌출(0..1)을 정한다. */
function blockLift(x: number, z: number, size: number): number {
  const cx = Math.floor(x / size);
  const cz = Math.floor(z / size);
  let best = Infinity;
  let lift = 0;
  for (let iz = cz - 1; iz <= cz + 1; iz += 1) {
    for (let ix = cx - 1; ix <= cx + 1; ix += 1) {
      const weight = 0.7 + alpineHash(ix, iz, 43) * 0.9;
      const d = Math.hypot(x - (ix + alpineHash(ix, iz, 41)) * size, z - (iz + alpineHash(ix, iz, 42)) * size) * weight;
      if (d < best) {
        best = d;
        lift = alpineHash(ix, iz, 44);
      }
    }
  }
  return lift;
}

/** `cell` 간격으로 산 표면을 덮는 암벽. 덮이지 않는 곳은 땅속으로 가라앉아 눈비탈과 자연스럽게 만난다. */
function addCliffSkin(b: PaintedMeshBuilder, ctx: RegionStageContext, cell: number, raise: number): void {
  const n = Math.ceil((REACH * 2) / cell) + 1;
  const xs = new Float32Array(n * n);
  const zs = new Float32Array(n * n);
  const ground = new Float32Array(n * n);
  for (let iz = 0; iz < n; iz += 1) {
    for (let ix = 0; ix < n; ix += 1) {
      const k = iz * n + ix;
      xs[k] = -REACH + (ix + (alpineHash(ix, iz, 45) - 0.5) * 0.6) * cell;
      zs[k] = -REACH + (iz + (alpineHash(ix, iz, 46) - 0.5) * 0.6) * cell;
      ground[k] = ctx.groundHeight(xs[k]!, zs[k]!);
    }
  }
  const height = new Float32Array(n * n);
  const cover = new Float32Array(n * n);
  const hit = createAlpineTrailHit();
  for (let iz = 1; iz < n - 1; iz += 1) {
    for (let ix = 1; ix < n - 1; ix += 1) {
      const k = iz * n + ix;
      const x = xs[k]!;
      const z = zs[k]!;
      const g = ground[k]!;
      height[k] = g - 1.6;
      if (Math.hypot(x, z) > REACH - 2) continue;
      const slope = Math.hypot((ground[k + 1]! - ground[k - 1]!) / (xs[k + 1]! - xs[k - 1]!), (ground[k + n]! - ground[k - n]!) / (zs[k + n]! - zs[k - n]!));
      const ridge = alpineRidge(x, z);
      const band = smoothstep(0.08, 0.46, ridge + (alpineNoise(x * 0.028 + 4, z * 0.028 + 66) - 0.5) * 0.8);
      let c = smoothstep(1.0, 1.4, slope) * (1 - glacierAmount(x, z));
      if (c <= 0.02) continue;
      queryAlpineTrail(x, z, hit);
      // 산길 아래 바깥벽은 능선이 없는 곳에도 암반이 드러난다.
      const outer = Math.hypot(x, z) > hit.radius ? smoothstep(0.22, 0.44, alpineNoise(x * 0.07 + 8, z * 0.07 + 9)) : 0;
      c *= Math.max(band, outer);
      const off = hit.distance - hit.halfWidth;
      c *= smoothstep(0.9, 2.8, off);
      if (c <= 0.02 || nearFixture(x, z, 0) || inWaterfallFace(x, z, -0.4) || !clearOfWater(x, z, 2)) continue;
      if (Math.abs(hit.s - ALPINE_BRIDGE_S) < 5 && hit.distance < 14) continue;
      cover[k] = c;
      // 산길 곁에서는 얇게 붙어 카메라와 걷는 이를 가리지 않는다.
      const bulk = 0.22 + 0.78 * smoothstep(1.5, 10, off);
      const step = 3.4 + alpineNoise(x * 0.03 + 9, z * 0.03 + 71) * 5.5;
      // 턱은 바위 덩어리마다 높이가 어긋나고 군데군데 끊긴다. 같은 간격으로 이어지면 기와처럼 보인다.
      const u = (g + alpineNoise(x * 0.07 + 31, z * 0.07 + 3) * 7) / step + blockLift(x - 70, z + 20, 15);
      const f = u - Math.floor(u);
      const terrace = (smoothstep(0.5, 0.95, f) - f) * step * 0.95 * smoothstep(0.3, 0.62, alpineNoise(x * 0.085 + 60, z * 0.085 + 15));
      const blocks = blockLift(x, z, 10) * 2.6 + blockLift(x + 40, z, 4.6) * 1.1;
      const lift = 0.5 + raise + (blocks + ridge * 1.6 + terrace) * bulk;
      height[k] = g - 1.6 + c * (1.6 + Math.max(0.3 + raise, lift));
    }
  }
  const positions: number[] = [];
  const vertex = (k: number): void => {
    positions.push(xs[k]!, height[k]!, zs[k]!);
  };
  for (let iz = 1; iz < n - 2; iz += 1) {
    for (let ix = 1; ix < n - 2; ix += 1) {
      const a = iz * n + ix;
      const c = a + n;
      if (cover[a]! + cover[a + 1]! + cover[c]! + cover[c + 1]! <= 0) continue;
      // 높이 차가 작은 대각선을 접어 능선이 톱니가 되지 않게 한다.
      const flip = Math.abs(height[a]! - height[c + 1]!) < Math.abs(height[a + 1]! - height[c]!);
      for (const k of flip ? [a, c, c + 1, a, c + 1, a + 1] : [a, c, a + 1, a + 1, c, c + 1]) vertex(k);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  b.add(geo, null, paintCliff);
}

export function buildCliffGeometry(ctx: RegionStageContext): BufferGeometry {
  const b = new PaintedMeshBuilder();
  addCliffSkin(b, ctx, 1.8, 0);
  for (const r of ALPINE_ROCKS) {
    // 모양 넷을 크기·눌림·방향으로 섞고, 아랫부분은 땅에 묻는다.
    const squash = 0.75 + alpineHash(Math.round(r.x * 8), Math.round(r.z * 8), 47) * 0.6;
    b.add(buildRockGeometry(r.variant), transformOf(r.x, ctx.groundHeight(r.x, r.z) + r.scale * 0.08, r.z, r.yaw, r.scale, r.scale * squash, r.scale), paintCliff);
  }
  return b.build();
}

/** 멀리서 보이는 같은 암벽. 거친 지형 격자에 묻히지 않게 조금 더 들어 올린다. */
export function addFarCliffs(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  addCliffSkin(b, ctx, 3.3, 0.8);
}
