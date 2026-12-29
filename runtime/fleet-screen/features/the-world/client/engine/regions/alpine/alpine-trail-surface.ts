/** 산길 바닥: 다져진 눈길과 눈더미, 발자국, 살얼음. */

import { BufferAttribute, BufferGeometry, Color, type MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { SNOW, SNOW_SHADE } from "./alpine-geometry.js";
import { ALPINE_GALLERY, ALPINE_ICE, ALPINE_ICE_ARCH_FEET, alpineSlope } from "./alpine-layout.js";
import { bank } from "./blue-ice.json";
import { ALPINE_TILE_METRES, createAlpineSurfaceMaterial } from "./alpine-surfaces.js";
import { ALPINE_BRIDGE_HALF_LENGTH, ALPINE_BRIDGE_S, ALPINE_TRAIL_LENGTH, alpineNoise, alpineTread, sampleAlpineTrail } from "./alpine-terrain.js";
import { worldAsset } from "../../../world-assets.js";

/** 눈이 덮이기 시작하는 곳부터 전망대 돌바닥 앞까지. 다리는 비운다. */
const SPANS: readonly (readonly [number, number])[] = [
  [54, ALPINE_BRIDGE_S - ALPINE_BRIDGE_HALF_LENGTH - 0.3],
  [ALPINE_BRIDGE_S + ALPINE_BRIDGE_HALF_LENGTH + 0.3, ALPINE_TRAIL_LENGTH - 6.2],
];
const ROW = 0.54;
const BANK_COLS = 8;
const COLS = BANK_COLS * 2 + 8;
/** 다져진 골은 걷는 높이에 붙인다. 더 뜨면 발이 잠기고 발밑 그림자가 묻힌다. */
const FLOOR = 0.012;

const cSnow = new Color(SNOW);
const cShade = new Color(SNOW_SHADE);
const scratch = new Color();

/** 공용 눈결은 월드 좌표로, 블렌더에서 구운 발자국과 살얼음은 등산로 방향으로 입힌다. */
export function createTrailMaterial(): MeshStandardMaterial {
  const material = createAlpineSurfaceMaterial("snow");
  const loader = new TextureLoader();
  const track = loader.load(worldAsset("regions/alpine/trail-snow.webp"));
  const normal = loader.load(worldAsset("regions/alpine/trail-normal.webp"));
  const roughness = loader.load(worldAsset("regions/alpine/trail-roughness.webp"));
  for (const texture of [track, normal, roughness]) {
    texture.channel = 1;
    texture.wrapT = RepeatWrapping;
    texture.anisotropy = 4;
  }
  track.colorSpace = SRGBColorSpace;
  material.normalMap = normal;
  material.normalScale.setScalar(0.68);
  material.roughness = 1;
  material.roughnessMap = roughness;
  material.customProgramCacheKey = () => "alpine-trail";
  // 눌려 올라온 발자국 테두리가 눈밭보다 밝아지도록 구울 때 남겨 둔 밝기를 복원한다.
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uTrack"] = { value: track };
    shader.fragmentShader = `uniform sampler2D uTrack;\n${shader.fragmentShader}`.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
       float trackWeight = 1.0 - smoothstep(0.14, 0.42, abs(vNormalMapUv.x - 0.5));
       diffuseColor.rgb *= mix(vec3(1.0), texture2D(uTrack, vNormalMapUv).rgb * 1.15, trackWeight);`,
    );
  };
  material.addEventListener("dispose", () => {
    track.dispose();
    normal.dispose();
    roughness.dispose();
  });
  return material;
}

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
function snowLift(s: number, v: number, beside: number, halfWidth: number, ends: number): number {
  const wind = alpineNoise(s * 0.26 + v * 0.18, v * 0.52 + 19);
  const swell = smoothstep(0.18, 0.86, alpineNoise(s * 0.18, v * 0.4 + 78));
  // 눈길 높이는 그대로 두고 바깥쪽에서만 천천히 차올랐다가 넓게 낮아진다.
  const shoulder = 0.32 + wind * 0.37;
  const roll = Math.exp(-((beside - shoulder) ** 2) / (0.16 + swell * 0.36));
  const bankHeight = 0.05 + wind * 0.07 + (0.16 + swell * 0.22) * roll;
  const worn = (alpineNoise(s * 1.1 + 5, v * 1.3 + 61) - 0.5) * 0.012;
  const lift = FLOOR + worn + bankHeight * smoothstep(0, shoulder, beside);
  // 길섶과 양 끝은 땅속으로 내려 이음매를 감춘다.
  const ragged = (alpineNoise(s * 0.34 + (v > 0 ? 40 : 0), 12.5) - 0.2) * 0.78 * (1 - smoothstep(84, 110, s));
  const edge = smoothstep(halfWidth, halfWidth - 0.6, Math.abs(v) + ragged) * ends;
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
 * 산길 바닥과 들머리 눈밭이 놓일 높이. 땅은 격자 사이를 평평한 세모로 이어 그리므로 계산한 높이보다 조금 솟는 곳이 있다.
 * 둘 중 높은 쪽에 붙여, 바닥을 띄우지 않고도 땅이 뚫고 나오지 않게 한다.
 */
export function createDrawnGround(ctx: RegionStageContext): BaseHeight {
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
  const base = createDrawnGround(ctx);
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const snowUv: number[] = [];
  const trackUv: number[] = [];
  for (const [from, to] of SPANS) {
    const rows = Math.round((to - from) / ROW);
    for (let i = 0; i <= rows; i += 1) {
      const s = from + ((to - from) * i) / rows;
      const halfWidth = snowHalfWidth(s, sampleAlpineTrail(s).halfWidth);
      const tread = alpineTread(s);
      for (let c = 0; c <= COLS; c += 1) {
        // 길이 넓어져도 골 경계에 정점 한 줄을 두어 눈더미가 안으로 번지지 않게 한다.
        const side = c < COLS / 2 ? -1 : 1;
        const col = Math.min(c, COLS - c);
        const border = tread.center + side * tread.half;
        const v = col < BANK_COLS
          ? border + (side * halfWidth - border) * ((BANK_COLS - col) / BANK_COLS) ** 1.35
          : tread.center + ((2 * c - COLS) / (COLS - 2 * BANK_COLS)) * tread.half;
        const { x, z } = pointAt(s, v);
        const beside = Math.abs(v - tread.center) - tread.half;
        const lift = snowLift(s, v, beside, halfWidth, endFade(s, v, from, to));
        positions.push(x, base(x, z) + lift, z);
        snowUv.push(x / ALPINE_TILE_METRES.snow, z / ALPINE_TILE_METRES.snow);
        // 5.6 × 22.4m 한 장. 가로는 눈밭까지 늘이지 않고 세로로만 반복한다.
        trackUv.push(0.5 - (v - tread.center) / 5.6, s / 22.4);
        // 눌린 눈에서 눈턱 아래의 파란 골을 지나 밝은 마루로 이어진다.
        const drift = alpineNoise(x * 0.23 + 8, z * 0.32 + 2);
        const pressed = 0.38 + drift * 0.35;
        const crest = 0.26 + drift * 0.32 + smoothstep(0.03, 0.31, lift) * 0.52;
        const hollow = Math.exp(-(beside ** 2) / 0.038) * 0.41;
        const light = pressed + (crest - pressed) * smoothstep(-0.26, 0.35, beside) - hollow;
        scratch.copy(cShade).lerp(cSnow, Math.min(1, light));
        colors.push(scratch.r, scratch.g, scratch.b);
        if (i === 0 || c === 0) continue;
        const k = positions.length / 3 - 1;
        const w = COLS + 1;
        indices.push(k - w - 1, k - 1, k - w, k - w, k - 1, k);
      }
    }
  }
  // 문과 회랑 끝에 쌓인 눈은 발자국이 없는 UV 가장자리를 쓴다. 반경 1.23m로 발 충돌체(1.25m) 안에 둔다.
  // 급경사의 얼음 기둥은 밑동을 눈더미로 둘러 벽에 붙인다. 걸을 수 없는 비탈에만 두어 발이 잠기지 않는다.
  const piles = [
    ...[...ALPINE_ICE_ARCH_FEET, ALPINE_GALLERY[0]!, ALPINE_GALLERY[ALPINE_GALLERY.length - 1]!].map(({ x, z }) => ({ x, z, size: 1 })),
    ...ALPINE_ICE.filter((r) => alpineSlope(r.x, r.z) > 1.15).map((r) => {
      // 골짜기 쪽으로 치우쳐 기둥을 아래에서 받친다. 위쪽 얼음은 드러난다.
      const dx = ctx.groundHeight(r.x + 0.8, r.z) - ctx.groundHeight(r.x - 0.8, r.z);
      const dz = ctx.groundHeight(r.x, r.z + 0.8) - ctx.groundHeight(r.x, r.z - 0.8);
      const shift = (r.scale * 0.42) / (Math.hypot(dx, dz) || 1);
      return { x: r.x - dx * shift, z: r.z - dz * shift, size: r.scale * 0.6 };
    }),
  ];
  for (const foot of piles) {
    const start = positions.length / 3;
    for (let i = 0; i < bank.position.length; i += 3) {
      const x = foot.x + bank.position[i]! * 0.001 * foot.size;
      const z = foot.z + bank.position[i + 2]! * 0.001 * foot.size;
      const rise = bank.position[i + 1]! * 0.001 * Math.max(0.8, Math.min(1.15, foot.size));
      positions.push(x, base(x, z) + rise, z);
      snowUv.push(x / ALPINE_TILE_METRES.snow, z / ALPINE_TILE_METRES.snow);
      trackUv.push(0.05 + (x - foot.x) * 0.03, z / 22.4);
      scratch.copy(cShade).lerp(cSnow, smoothstep(0.04, 0.36, rise));
      scratch.multiplyScalar(0.9 + 0.1 * smoothstep(0, 0.065, rise));
      colors.push(scratch.r, scratch.g, scratch.b);
    }
    for (const index of bank.index) indices.push(start + index);
  }
  const surface = new BufferGeometry();
  surface.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  surface.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  surface.setAttribute("uv", new BufferAttribute(new Float32Array(snowUv), 2));
  surface.setAttribute("uv1", new BufferAttribute(new Float32Array(trackUv), 2));
  surface.setIndex(indices);
  surface.computeVertexNormals();
  surface.computeBoundingSphere();
  return surface;
}
