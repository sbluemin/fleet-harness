/** 산길 바닥: 다져진 눈길과 눈 턱, 발자국, 박힌 돌, 얼음 조각. */

import { BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Matrix4 } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { PaintedMeshBuilder, transformOf } from "./alpine-geometry.js";
import { alpineHash } from "./alpine-layout.js";
import { ALPINE_BRIDGE_HALF_LENGTH, ALPINE_BRIDGE_S, ALPINE_TRAIL_LENGTH, alpineNoise, alpineTread, sampleAlpineTrail } from "./alpine-terrain.js";

/** 눈이 덮이기 시작하는 곳부터 전망대 돌바닥 앞까지. 다리는 비운다. */
const SPANS: readonly (readonly [number, number])[] = [
  [54, ALPINE_BRIDGE_S - ALPINE_BRIDGE_HALF_LENGTH - 0.3],
  [ALPINE_BRIDGE_S + ALPINE_BRIDGE_HALF_LENGTH + 0.3, ALPINE_TRAIL_LENGTH - 6.2],
];
const ROW = 0.7;
const COLS = 20;
/** 다져진 골은 걷는 높이에 붙인다. 더 뜨면 발이 잠기고 발밑 그림자가 묻힌다. */
const FLOOR = 0.012;

const cPacked = new Color(0xd9c4a6);
const cPackedDark = new Color(0xb79f86);
const cSnow = new Color(0xf6fbff);
const cShade = new Color(0xa3c6f2);
const cPrint = new Color(0x9d8a7c);
const cPrintSnow = new Color(0x9dbce4);
const scratch = new Color();

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 눈밭의 반폭. 산기슭에서는 다져진 골만 덮고 위로 갈수록 선반 전체를 덮는다. */
function snowHalfWidth(s: number, halfWidth: number): number {
  const tread = alpineTread(s);
  const narrow = Math.min(halfWidth, tread.half + Math.abs(tread.center) + 0.7);
  return narrow + (halfWidth + 0.15 - narrow) * smoothstep(80, 104, s);
}

/** 산길 거리 s, 산길 가로 v에서 땅 위로 솟는 눈 높이. 다져진 골, 골 옆 눈 턱, 바깥 눈밭 순이다. */
function snowLift(s: number, v: number, halfWidth: number, ends: number): number {
  const tread = alpineTread(s);
  const beside = Math.abs(v - tread.center) - tread.half;
  const wave = alpineNoise(s * 0.42 + v * 0.3, v * 0.5 + 19);
  const lip = (0.12 + wave * 0.24) * Math.exp(-((beside - 0.42) ** 2) / 0.1);
  const field = 0.02 + wave * 0.1;
  const worn = (alpineNoise(s * 1.1 + 5, v * 1.3 + 61) - 0.5) * 0.012;
  const lift = FLOOR + worn + (field + lip) * smoothstep(0, 0.4, beside);
  // 길섶과 양 끝은 땅속으로 내려 이음매를 감춘다.
  const ragged = (alpineNoise(s * 0.55 + (v > 0 ? 40 : 0), 12.5) - 0.2) * 1.1 * (1 - smoothstep(84, 110, s));
  const edge = smoothstep(halfWidth, halfWidth - 0.7, Math.abs(v) + ragged) * ends;
  return -0.3 + (lift + 0.3) * edge;
}

/** 양 끝의 덮임 정도. 산기슭에서는 눈이 혀처럼 들쭉날쭉하게 시작하고, 다리와 돌바닥 앞에서는 바짝 붙는다. */
function endFade(s: number, v: number, from: number, to: number): number {
  const start = from === SPANS[0]![0] ? (s - from - alpineNoise(v * 1.3 + 17, 3.5) * 5) / 1.2 + 0.4 : (s - from) / 1.6 + 0.62;
  return Math.max(0, Math.min(1, start, (to - s) / 1.6 + 0.62));
}

type BaseHeight = (x: number, z: number) => number;

/** 가까운 지형 메쉬의 격자 간격(m). `ground.meshStep` 1.6을 만족하는 구획이 이 간격으로 그려진다. */
const TERRAIN_CELL = 1;

/**
 * 산길 바닥이 놓일 높이. 땅은 격자 사이를 평평한 세모로 이어 그리므로 계산한 높이보다 조금 솟는 곳이 있다.
 * 둘 중 높은 쪽에 붙여, 바닥을 띄우지 않고도 땅이 뚫고 나오지 않게 한다.
 */
function createBaseHeight(ctx: RegionStageContext): BaseHeight {
  const corners = new Map<number, number>();
  const corner = (ix: number, iz: number): number => {
    const key = (ix + 512) * 1024 + iz + 512;
    let y = corners.get(key);
    if (y === undefined) corners.set(key, (y = ctx.groundHeight(ix * TERRAIN_CELL, iz * TERRAIN_CELL)));
    return y;
  };
  return (x, z) => {
    const ix = Math.floor(x / TERRAIN_CELL);
    const iz = Math.floor(z / TERRAIN_CELL);
    const u = x / TERRAIN_CELL - ix;
    const v = z / TERRAIN_CELL - iz;
    const right = corner(ix + 1, iz);
    const down = corner(ix, iz + 1);
    const drawn = u + v < 1
      ? corner(ix, iz) * (1 - u - v) + right * u + down * v
      : corner(ix + 1, iz + 1) * (u + v - 1) + right * (1 - v) + down * (1 - u);
    return Math.max(drawn, ctx.groundHeight(x, z));
  };
}

function pointAt(s: number, v: number): { x: number; z: number } {
  const p = sampleAlpineTrail(s);
  return { x: p.x + p.dirZ * v, z: p.z - p.dirX * v };
}

export function buildTrailSurfaceGeometry(ctx: RegionStageContext): BufferGeometry {
  const base = createBaseHeight(ctx);
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (const [from, to] of SPANS) {
    const rows = Math.round((to - from) / ROW);
    for (let i = 0; i <= rows; i += 1) {
      const s = from + ((to - from) * i) / rows;
      const halfWidth = snowHalfWidth(s, sampleAlpineTrail(s).halfWidth);
      const tread = alpineTread(s);
      for (let c = 0; c <= COLS; c += 1) {
        const v = ((c / COLS) * 2 - 1) * halfWidth;
        const { x, z } = pointAt(s, v);
        const lift = snowLift(s, v, halfWidth, endFade(s, v, from, to));
        positions.push(x, base(x, z) + lift, z);
        const beside = Math.abs(v - tread.center) - tread.half;
        const drift = alpineNoise(x * 0.35 + 8, z * 0.35 + 2);
        const grit = alpineNoise(x * 1.6 + 3, z * 1.6 + 44);
        // 눈 턱 등은 밝고 그 바깥 골은 푸르게 가라앉는다.
        const hollow = Math.exp(-((beside - 0.95) ** 2) / 0.08) * 0.35;
        const ripple = Math.sin(s * 1.9 + v * 1.1 + drift * 7) * 0.12;
        scratch.copy(cShade).lerp(cSnow, smoothstep(0.12, 0.85, drift * 0.8 + lift * 1.5 + ripple - hollow));
        const packed = 1 - smoothstep(-0.25, 0.22, beside + (grit - 0.5) * 0.4);
        if (packed > 0) {
          const pr = cPackedDark.r + (cPacked.r - cPackedDark.r) * grit;
          const pg = cPackedDark.g + (cPacked.g - cPackedDark.g) * grit;
          const pb = cPackedDark.b + (cPacked.b - cPackedDark.b) * grit;
          const k = packed * (0.5 + drift * 0.42);
          scratch.setRGB(scratch.r + (pr - scratch.r) * k, scratch.g + (pg - scratch.g) * k, scratch.b + (pb - scratch.b) * k);
        }
        colors.push(scratch.r, scratch.g, scratch.b);
        if (i === 0 || c === 0) continue;
        const k = positions.length / 3 - 1;
        const w = COLS + 1;
        indices.push(k - w - 1, k - 1, k - w, k - w, k - 1, k);
      }
    }
  }
  const surface = new BufferGeometry();
  surface.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  surface.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  surface.setIndex(indices);
  surface.computeVertexNormals();
  const b = new PaintedMeshBuilder().add(surface, null, null, true);
  addFootprints(b, base);
  addSetStones(b, base);
  addIcePlates(b, base);
  return b.build();
}

/** 산길 바닥 위에 물체를 눕히는 자리. 오르막 기울기를 따라 앞뒤로 기운다. */
function laidOnTrail(base: BaseHeight, s: number, v: number, up: number, turn: number): Matrix4 {
  const { x, z } = pointAt(s, v);
  const p = sampleAlpineTrail(s);
  const rise = (sampleAlpineTrail(s + 1).y - sampleAlpineTrail(s - 1).y) / 2;
  const y = base(x, z) + snowLift(s, v, snowHalfWidth(s, p.halfWidth), 1) + up;
  return transformOf(x, y, z, Math.atan2(p.dirX, p.dirZ), 1, 1, 1, -Math.atan(rise)).multiply(transformOf(0, 0, 0, turn));
}

/** 납작한 타원 하나. 길이 방향은 +z. */
function oval(width: number, length: number): BufferGeometry {
  return new ConeGeometry(1, 0.012, 8, 1, true).scale(width, 1, length);
}

/** 오르내린 몽글들의 발자국. 두 줄이 만났다 갈라지고, 가끔 눈밭으로 샌다. */
function addFootprints(b: PaintedMeshBuilder, base: BaseHeight): void {
  const walkers = [
    { stride: 0.62, phase: 0, sway: 0.42, size: 1 },
    { stride: 0.8, phase: 37, sway: 0.62, size: 1.22 },
  ];
  for (const walker of walkers) {
    let step = 0;
    for (let s = SPANS[0]![0] + 6; s < ALPINE_TRAIL_LENGTH - 7.5; s += walker.stride) {
      step += 1;
      if (Math.abs(s - ALPINE_BRIDGE_S) < ALPINE_BRIDGE_HALF_LENGTH + 1.2) continue;
      const fade = alpineNoise(s * 0.16 + walker.phase, walker.phase + 3.5);
      if (fade < (walker.phase ? 0.44 : 0.3)) continue;
      const tread = alpineTread(s);
      const halfWidth = snowHalfWidth(s, sampleAlpineTrail(s).halfWidth);
      const wander = (alpineNoise(s * 0.075 + walker.phase * 3, walker.phase + 8.5) - 0.5) * 2;
      const path = tread.center + wander * (tread.half * 0.7 + walker.sway * (halfWidth - tread.half) * 0.8);
      const side = step % 2 ? 1 : -1;
      const v = Math.max(-halfWidth + 0.7, Math.min(halfWidth - 0.7, path + side * 0.19 * walker.size));
      const onSnow = Math.abs(v - tread.center) > tread.half;
      const color = scratch.copy(onSnow ? cPrintSnow : cPrint).getHex();
      b.add(oval(0.125 * walker.size, 0.2 * walker.size), laidOnTrail(base, s, v, 0.012, side * 0.16), color);
    }
  }
}

/** 눈길에 반쯤 박힌 납작돌. 가파른 곳에서는 디딤돌 줄이 된다. */
function addSetStones(b: PaintedMeshBuilder, base: BaseHeight): void {
  for (let k = 0; ; k += 1) {
    const s = SPANS[0]![0] + 6 + k * 1.15;
    if (s > ALPINE_TRAIL_LENGTH - 8) break;
    if (Math.abs(s - ALPINE_BRIDGE_S) < ALPINE_BRIDGE_HALF_LENGTH + 1) continue;
    const cluster = alpineNoise(s * 0.11 + 21, 4.5);
    if (alpineHash(k, 1, 51) > smoothstep(0.32, 0.72, cluster)) continue;
    const tread = alpineTread(s);
    const count = 1 + Math.floor(alpineHash(k, 2, 51) * 2.6);
    for (let i = 0; i < count; i += 1) {
      const r = 0.16 + alpineHash(k, i, 52) ** 2 * 0.4;
      const v = tread.center + (alpineHash(k, i, 53) * 2 - 1) * (tread.half + 0.35);
      const m = laidOnTrail(base, s + alpineHash(k, i, 54) * 0.8, v, -0.042, alpineHash(k, i, 55) * 6.28);
      b.add(new CylinderGeometry(r * 0.72, r, 0.12, 6, 1, false).scale(1, 1, 0.7 + alpineHash(k, i, 56) * 0.5), m, paintSetStone);
    }
  }
}

const cStone = new Color(0x93a7cd);
const cStoneDark = new Color(0x6f84b0);

function paintSetStone(x: number, _y: number, z: number, _nx: number, ny: number, _nz: number, out: Color): void {
  out.copy(cStoneDark).lerp(cStone, Math.max(0, ny) * (0.55 + alpineNoise(x * 0.9, z * 0.9 + 7) * 0.6));
}

/** 바닥에 얇게 언 자리. */
function addIcePlates(b: PaintedMeshBuilder, base: BaseHeight): void {
  const deep = new Color(0x7fc9f0);
  const pale = new Color(0xd2efff);
  for (let k = 0; ; k += 1) {
    const s = 96 + k * 2.1;
    if (s > ALPINE_TRAIL_LENGTH - 16) break;
    if (alpineNoise(s * 0.07 + 90, 2.5) < 0.46 || alpineHash(k, 0, 61) > 0.4) continue;
    const tread = alpineTread(s);
    const r = 0.35 + alpineHash(k, 1, 61) * 0.5;
    const plate = new CylinderGeometry(r * 0.94, r, 0.03, 7).scale(1, 1, 1.5);
    b.add(plate, laidOnTrail(base, s, tread.center + (alpineHash(k, 2, 61) - 0.5) * tread.half * 1.6, 0, alpineHash(k, 3, 61) - 0.5), (x, _y, z, _nx, _ny, _nz, out) => {
      out.copy(deep).lerp(pale, alpineNoise(x * 2.2, z * 2.2));
    });
  }
}

/** 산 쪽 길섶에 떨어진 얼음 조각. 얼음 재질 메쉬에 넣는다. */
export function addTrailIce(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const base = createBaseHeight(ctx);
  const deep = new Color(0x55bff0);
  const pale = new Color(0xe2f8ff);
  for (let k = 0; ; k += 1) {
    const s = 96 + k * 2.1;
    if (s > ALPINE_TRAIL_LENGTH - 16) break;
    if (alpineNoise(s * 0.07 + 90, 2.5) < 0.46) continue;
    const { halfWidth, dirX, dirZ, x: px, z: pz } = sampleAlpineTrail(s);
    // 가로 +가 산 쪽이 되도록 뒤집는다.
    const inward = Math.hypot(px + dirZ, pz - dirX) < Math.hypot(px, pz) ? 1 : -1;
    for (let i = 0; i < 3; i += 1) {
      const h = 0.16 + alpineHash(k, i, 62) * 0.34;
      const v = inward * (halfWidth - 0.1 - alpineHash(k, i, 63) * 0.7);
      const m = laidOnTrail(base, s + (alpineHash(k, i, 64) - 0.5) * 1.6, v, 0.02, alpineHash(k, i, 65) * 6.28);
      m.multiply(transformOf(0, h * 0.3, 0, 0, 1, 1, 1, 0.5 + alpineHash(k, i, 66), 0));
      b.add(new ConeGeometry(h * 0.42, h * 1.5, 5), m, (_x, _y, _z, _nx, ny, _nz, out) => {
        out.copy(deep).lerp(pale, 0.35 + Math.max(0, ny) * 0.6);
      });
    }
  }
}
