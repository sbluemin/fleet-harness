/** 동화풍 원형 화단. */

import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "../regions/naval-base/layout.js";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  Group,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
} from "three";

import { type InstancedBucketBuilder, markSharedGeometry } from "../instanced-buckets.js";
import type { SceneContext } from "./scene-context.js";
import { freezeStaticObjectTree, hash2 } from "./scene-math.js";
import { addContactShadow } from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { addGrassClearZone } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";

interface FlowerbedPlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly scale: number;
  readonly isSakura: boolean;
}

export interface FlowerbedsState {
  flowerbedCurbGeo: BufferGeometry;
  flowerbedSoilGeo: BufferGeometry;
  flowerbedFoliageGeo: BufferGeometry;
  flowerbedBlossomStdGeo: BufferGeometry;
  flowerbedBlossomSakuraGeo: BufferGeometry;
  flowerbedPlacements: FlowerbedPlacement[];
}

export const PASTEL_BLOSSOM_PALETTE = [
  0xf5b8cb, // 은은한 블러시 로즈
  0xf6e29c, // 차분한 버터크림 옐로
  0xd4c4f4, // 연라벤더 미스트
  0xb4d8f5, // 옅은 물망초 하늘
  0xf8cba8, // 부드러운 살구 피치
  0xfaf3e4, // 따뜻한 꽃눈 아이보리
] as const;

const SAKURA_FLOWERBED_PALETTE = [
  0xf6c4d6, // 옅은 벚꽃 분홍
  0xfaf2f4, // 꽃눈 아이보리
  0xebb0c6, // 더스티 로즈
  0xf6e7b8, // 따뜻한 버터크림
  0xdecbf0, // 소프트 라일락
] as const;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initFlowerbedsState(ctx: SceneContext): void {
  ctx.flowerbeds.flowerbedPlacements = [];
}

// V1: 정제된 원형 화단 공용 지오메트리 빌더 (서로 맞물린 자연석 연석 · 둥근 흙 침대 · 아치형 잎 로제트 · 5엽 꽃송이)
function createFlowerbedGeometry(
  positions: number[],
  colors: number[],
  indices: number[],
  uvs?: number[],
): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  if (uvs) geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

// 크기와 색이 조금씩 다른 둥근 자연석 13개를 맞물려 두른다. 바깥 반경은 0.775로 충돌 반경(0.88) 안쪽이다.
function createFlowerbedCurbGeometry(): BufferGeometry {
  const stoneCount = 13;
  const columns = 5;
  // 외곽 바닥 → 외곽 어깨 → 둥근 윗면 → 내벽
  const profile: readonly (readonly [number, number])[] = [
    [0.768, -0.02],
    [0.775, 0.12],
    [0.728, 0.216],
    [0.628, 0.222],
    [0.572, 0.10],
  ];
  const tones = [0xd6c7ae, 0xb9b8b4, 0xc9b594, 0xa8a49d, 0xe0d5c1, 0xc2b8a8, 0x9fa3a3] as const;
  const mid = 0.67;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const side = new Color();
  const top = new Color();
  const moss = new Color(0x93a468);
  const col = new Color();

  let start = 0;
  for (let si = 0; si < stoneCount; si += 1) {
    // 폭을 번갈아 달리하되 합은 정확히 한 바퀴다.
    const step = (Math.PI * 2 / stoneCount) * (1 + 0.16 * (Math.cos(si * Math.PI * 4 / stoneCount) + 0.4 * Math.cos(si * Math.PI * 10 / stoneCount)));
    const rise = 0.93 + ((si * 7) % 5) * 0.045;
    side.setHex(tones[(si * 3) % tones.length]!);
    top.copy(side);
    if (si % 4 === 1) top.lerp(moss, 0.62);
    // 재질의 벽돌 무늬가 줄눈째 비치지 않도록 돌마다 벽돌 한 장의 안쪽만 본다.
    const brickRow = si % 6;
    const brickU = ((si % 3) + 0.5 + (brickRow % 2) * 0.5) / 4;
    const brickV = 1 - (brickRow + 0.5) / 6;
    const base = positions.length / 3;
    for (let ci = 0; ci < columns; ci += 1) {
      const t = ci / (columns - 1);
      const theta = start + step * t;
      const full = Math.pow(Math.sin(Math.PI * t), 0.6);
      const plump = 0.80 + 0.20 * full;
      for (let pi = 0; pi < profile.length; pi += 1) {
        const [r0, y0] = profile[pi]!;
        const r = mid + (r0 - mid) * plump;
        const y = y0 <= 0 ? y0 : y0 * rise * (0.88 + 0.12 * full);
        positions.push(Math.cos(theta) * r, y, Math.sin(theta) * r);
        uvs.push(brickU + (t - 0.5) * 0.17, brickV + (pi / (profile.length - 1) - 0.5) * 0.10);
        const joint = ci === 0 || ci === columns - 1 ? 0.62 : 1;
        const ground = pi === 0 ? 0.68 : pi === profile.length - 1 ? 0.80 : 1;
        col.copy(pi === 2 || pi === 3 ? top : side).multiplyScalar(joint * ground * (pi === 2 ? 1.05 : 1));
        colors.push(col.r, col.g, col.b);
      }
    }
    for (let ci = 0; ci < columns - 1; ci += 1) {
      for (let pi = 0; pi < profile.length - 1; pi += 1) {
        const a = base + ci * profile.length + pi;
        const b = a + profile.length;
        indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    start += step;
  }

  return createFlowerbedGeometry(positions, colors, indices, uvs);
}

function createFlowerbedSoilGeometry(): BufferGeometry {
  const radialSegs = 20;
  const rings: readonly [number, number][] = [
    [0.21, 0.218],
    [0.43, 0.192],
    [0.615, 0.148],
  ];
  const positions: number[] = [0, 0.228, 0];
  const uvs: number[] = [0, 0];
  const colors: number[] = [];
  const indices: number[] = [];
  const cCenter = new Color(0x5f4534);
  const cEdge = new Color(0x4a3527);
  const tmpCol = new Color();
  colors.push(cCenter.r, cCenter.g, cCenter.b);

  for (let ri = 0; ri < rings.length; ri += 1) {
    const [r, yBase] = rings[ri]!;
    const radNorm = r / 0.615;
    for (let ix = 0; ix < radialSegs; ix += 1) {
      const theta = (ix / radialSegs) * Math.PI * 2;
      const ripple = Math.sin(theta * 3 + ri * 1.7) * 0.007;
      positions.push(Math.cos(theta) * r, yBase + ripple, Math.sin(theta) * r);
      uvs.push(radNorm, (ix / radialSegs) * 2.0);
      tmpCol.copy(cCenter).lerp(cEdge, radNorm * 0.85);
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
    }
  }

  // 중심 팬 (+Y 상향 와인딩)
  for (let ix = 0; ix < radialSegs; ix += 1) {
    const curr = 1 + ix;
    const next = 1 + ((ix + 1) % radialSegs);
    indices.push(0, next, curr);
  }
  // 동심 링 (+Y 상향 와인딩)
  for (let ri = 0; ri < rings.length - 1; ri += 1) {
    const innerStart = 1 + ri * radialSegs;
    const outerStart = 1 + (ri + 1) * radialSegs;
    for (let ix = 0; ix < radialSegs; ix += 1) {
      const nextIx = (ix + 1) % radialSegs;
      const i0 = innerStart + ix;
      const i1 = innerStart + nextIx;
      const o0 = outerStart + ix;
      const o1 = outerStart + nextIx;
      indices.push(i0, i1, o0, i1, o1, o0);
    }
  }

  return createFlowerbedGeometry(positions, colors, indices, uvs);
}

function createFlowerbedFoliageGeometry(): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tmpCol = new Color();

  const pushVert = (x: number, y: number, z: number, u: number, v: number, hex: number): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    uvs.push(u, v);
    tmpCol.setHex(hex);
    colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
    return idx;
  };

  // 1) 중심부 낮은 부드러운 이끼/잎 쿠션 돔 (틈새 방지 + 입체 볼륨)
  const domes: readonly [number, number, number, number, number, number, number][] = [
    [0.0, 0.21, 0.0, 0.42, 0.145, 0.40, 0x457d4a],
    [0.18, 0.20, 0.12, 0.27, 0.115, 0.26, 0x518b52],
    [-0.17, 0.195, -0.11, 0.26, 0.11, 0.25, 0x3e7244],
    [-0.12, 0.19, 0.26, 0.24, 0.12, 0.22, 0x57924f],
  ];
  for (const [cx, cy, cz, rx, ry, rz, baseHex] of domes) {
    const segs = 12;
    const topIdx = pushVert(cx, cy + ry, cz, 0.5, 0.5, 0x5d995b);
    const midRingStart = positions.length / 3;
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      const wob = 1.0 + Math.sin(a * 3 + cx * 5) * 0.08;
      pushVert(cx + Math.cos(a) * rx * 0.62 * wob, cy + ry * 0.62, cz + Math.sin(a) * rz * 0.62 * wob, 0.5 + Math.cos(a) * 0.3, 0.5 + Math.sin(a) * 0.3, baseHex);
    }
    const baseRingStart = positions.length / 3;
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      const wob = 1.0 + Math.cos(a * 4 + cz * 5) * 0.07;
      pushVert(cx + Math.cos(a) * rx * wob, cy, cz + Math.sin(a) * rz * wob, 0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5, 0x35643b);
    }
    for (let i = 0; i < segs; i += 1) {
      const n = (i + 1) % segs;
      indices.push(topIdx, midRingStart + n, midRingStart + i);
      indices.push(midRingStart + i, midRingStart + n, baseRingStart + i);
      indices.push(midRingStart + n, baseRingStart + n, baseRingStart + i);
    }
  }

  // 2) 자연스럽게 휘어진 아치형 원예 잎사귀 22장 (연석에 기대는 외곽 14장 + 내곽 8장)
  const addArchingLeaf = (
    ox: number,
    oy: number,
    oz: number,
    yaw: number,
    len: number,
    width: number,
    archH: number,
    tipDrop: number,
    baseHex: number,
    tipHex: number,
  ): void => {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const toW = (lx: number, ly: number, lz: number): [number, number, number] => [
      ox + c * lx - s * lz,
      oy + ly,
      oz + s * lx + c * lz,
    ];
    const v0 = pushVert(...toW(0, 0, 0), 0.5, 0.0, baseHex);
    const v1L = pushVert(...toW(len * 0.34, archH * 0.68, -width * 0.44), 0.15, 0.35, baseHex);
    const v1C = pushVert(...toW(len * 0.36, archH * 0.58, 0), 0.5, 0.35, baseHex);
    const v1R = pushVert(...toW(len * 0.34, archH * 0.68, width * 0.44), 0.85, 0.35, baseHex);
    const v2L = pushVert(...toW(len * 0.72, archH * 0.96, -width * 0.36), 0.2, 0.72, tipHex);
    const v2C = pushVert(...toW(len * 0.74, archH * 0.88, 0), 0.5, 0.72, tipHex);
    const v2R = pushVert(...toW(len * 0.72, archH * 0.96, width * 0.36), 0.8, 0.72, tipHex);
    const vTip = pushVert(...toW(len, archH - tipDrop, 0), 0.5, 1.0, tipHex);
    indices.push(
      v0, v1L, v1C,
      v0, v1C, v1R,
      v1L, v2L, v2C,
      v1L, v2C, v1C,
      v1C, v2C, v2R,
      v1C, v2R, v1R,
      v2L, vTip, v2C,
      v2C, vTip, v2R,
    );
  };

  for (let i = 0; i < 14; i += 1) {
    const ang = (i / 14) * Math.PI * 2 + (i % 2) * 0.12;
    const startR = 0.20 + (i % 3) * 0.04;
    addArchingLeaf(
      Math.cos(ang) * startR,
      0.215,
      Math.sin(ang) * startR,
      ang,
      0.37 + (i % 3) * 0.035,
      0.18 + (i % 2) * 0.03,
      0.13 + (i % 2) * 0.025,
      0.085,
      i % 2 === 0 ? 0x3b6e41 : 0x457c4a,
      i % 3 === 0 ? 0x6ea965 : 0x5d985a,
    );
  }
  for (let i = 0; i < 8; i += 1) {
    const ang = (i / 8) * Math.PI * 2 + 0.32;
    const startR = 0.06 + (i % 2) * 0.04;
    addArchingLeaf(
      Math.cos(ang) * startR,
      0.245,
      Math.sin(ang) * startR,
      ang,
      0.29 + (i % 2) * 0.03,
      0.16,
      0.17 + (i % 2) * 0.025,
      0.045,
      0x447b49,
      0x72ad68,
    );
  }

  return createFlowerbedGeometry(positions, colors, indices, uvs);
}

function createFlowerbedBlossomGeometry(isSakura: boolean): BufferGeometry {
  const palette = isSakura ? SAKURA_FLOWERBED_PALETTE : PASTEL_BLOSSOM_PALETTE;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tmpPetal = new Color();
  const tmpThroat = new Color();
  const tmpCenter = new Color(isSakura ? 0xfae7a8 : 0xf7df86);
  const upVec = new Vector3(0, 1, 0);
  const tiltDir = new Vector3();
  const qRot = new Quaternion();
  const vTmp = new Vector3();

  const pushVert = (x: number, y: number, z: number, col: Color): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    colors.push(col.r, col.g, col.b);
    return idx;
  };

  // 잎 쿠션 위로 자연스럽게 고개를 내민 5엽 컵형 꽃송이 15송이
  const blooms: readonly [number, number, number, number, number, number][] = [
    [0.02, 0.41, 0.02, 0.132, 0.10, 0.25],
    [0.24, 0.365, 0.15, 0.122, 0.34, 0.55],
    [-0.23, 0.36, 0.14, 0.12, 0.36, 2.55],
    [0.16, 0.365, -0.22, 0.118, 0.35, -0.92],
    [-0.19, 0.355, -0.18, 0.116, 0.36, -2.35],
    [0.34, 0.32, -0.05, 0.106, 0.48, -0.12],
    [-0.02, 0.355, 0.29, 0.112, 0.42, 1.62],
    [-0.33, 0.315, -0.02, 0.102, 0.46, 3.04],
    [0.05, 0.335, -0.32, 0.105, 0.44, -1.42],
    [0.26, 0.31, 0.27, 0.098, 0.50, 0.78],
    [-0.26, 0.315, 0.26, 0.098, 0.50, 2.32],
    [0.10, 0.385, 0.20, 0.094, 0.30, 1.10],
    [-0.10, 0.385, -0.03, 0.090, 0.24, 3.60],
    [0.40, 0.285, 0.12, 0.086, 0.62, 0.29],
    [-0.36, 0.285, -0.21, 0.086, 0.62, 3.67],
  ];

  for (let bi = 0; bi < blooms.length; bi += 1) {
    const [bx, by, bz, radius, tiltRad, azim] = blooms[bi]!;
    const hex = palette[bi % palette.length]!;
    tmpPetal.setHex(hex);
    tmpThroat.copy(tmpPetal).lerp(tmpCenter, 0.52);

    tiltDir.set(Math.cos(azim) * Math.sin(tiltRad), Math.cos(tiltRad), Math.sin(azim) * Math.sin(tiltRad)).normalize();
    qRot.setFromUnitVectors(upVec, tiltDir);
    const toW = (lx: number, ly: number, lz: number): [number, number, number] => {
      vTmp.set(lx, ly, lz).applyQuaternion(qRot);
      return [bx + vTmp.x, by + vTmp.y, bz + vTmp.z];
    };

    const petals = isSakura ? 5 : 4 + bi % 3;
    const spin = bi * 0.68;
    const width = radius * (0.34 * 5 / petals);
    const lip = radius * (0.28 + 0.14 * Math.sin(spin * 2));
    // 1) 중심 수술 돔
    const cTop = pushVert(...toW(0, radius * 0.34, 0), tmpCenter);
    const cRing: number[] = [];
    for (let pi = 0; pi < petals; pi += 1) {
      const a = spin + (pi / petals) * Math.PI * 2;
      cRing.push(pushVert(...toW(Math.cos(a) * radius * 0.26, radius * 0.12, Math.sin(a) * radius * 0.26), tmpCenter));
    }
    for (let pi = 0; pi < petals; pi += 1) {
      const next = (pi + 1) % petals;
      indices.push(cTop, cRing[next]!, cRing[pi]!);
    }

    // 2) 부드럽게 오목한 5장 꽃잎
    for (let pi = 0; pi < petals; pi += 1) {
      const a = spin + (pi / petals) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const px = -sa;
      const pz = ca;
      const base = pushVert(...toW(ca * radius * 0.18, radius * 0.06, sa * radius * 0.18), tmpThroat);
      const midL = pushVert(...toW(ca * radius * 0.64 + px * width, radius * 0.24, sa * radius * 0.64 + pz * width), tmpPetal);
      const midR = pushVert(...toW(ca * radius * 0.64 - px * width, radius * 0.24, sa * radius * 0.64 - pz * width), tmpPetal);
      const tipL = pushVert(...toW(ca * radius * 0.96 + px * width * 0.60, lip, sa * radius * 0.96 + pz * width * 0.60), tmpPetal);
      const tipR = pushVert(...toW(ca * radius * 0.96 - px * width * 0.60, lip, sa * radius * 0.96 - pz * width * 0.60), tmpPetal);
      indices.push(
        base, midL, midR,
        midL, tipL, tipR,
        midL, tipR, midR,
      );
    }
  }

  return createFlowerbedGeometry(positions, colors, indices);
}

/** 화단 공용 지오메트리를 만든다. */
export function setupFlowerbeds(ctx: SceneContext): void {
  ctx.flowerbeds.flowerbedCurbGeo = createFlowerbedCurbGeometry();
  ctx.flowerbeds.flowerbedSoilGeo = createFlowerbedSoilGeometry();
  ctx.flowerbeds.flowerbedFoliageGeo = createFlowerbedFoliageGeometry();
  ctx.flowerbeds.flowerbedBlossomStdGeo = createFlowerbedBlossomGeometry(false);
  ctx.flowerbeds.flowerbedBlossomSakuraGeo = createFlowerbedBlossomGeometry(true);
}

export function addStorybookFlowerbed(
  ctx: SceneContext,
  _b: InstancedBucketBuilder,
  fx: number,
  fz: number,
  rotY: number,
  scale = 1.0,
  isSakura = false,
): void {
  const { flowerbedPlacements } = ctx.flowerbeds;
  const gy = getTerrainBaseHeight(ctx, fx, fz);
  if (gy < 0.05) return;
  flowerbedPlacements.push({ x: fx, y: gy, z: fz, rotY, scale, isSakura });
  // 석조 원형 화단 테두리(외곽 반경 ~0.77*scale) 충돌체 등록: 아바타·제독 배회 시 화단 파고듦 방지
  ctx.spatial.colliders.push({ x: fx, z: fz, r: 0.88 * scale });
}

/** 중앙 광장 장식 화단을 놓는다. */
export function placePlazaFlowerbeds(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { bucketBuilder } = pass;

  // 넓힌 중앙 길드 광장 장식 화단 12기 (부드러운 다층 잎 + 차분한 파스텔 꽃송이, 야간 감광 연동)
  {
    const { x, z } = NAVAL_BASE_LAYOUT.spawn;
    const plazaFlowerbeds: readonly [number, number, number][] = NAVAL_BASE_ENABLED ? [
      [x - 6, z + 3, 0.96], [x + 6, z + 3, 0.96],
      [x - 8, z - 3, 0.92], [x + 8, z - 3, 0.92],
      [x - 12, z - 10, 0.94], [x + 12, z - 10, 0.94],
    ] : [
      [-4.1, 2.1, 0.96],
      [-2.0, 4.6, 0.90],
      [3.1, -5.6, 0.94],
      [-4.8, -5.0, 0.92],
      [7.4, -1.6, 0.96],
      [7.2, 5.4, 0.94],
      [-6.6, 4.4, 0.96],
      [-8.8, -8.4, 0.98],
      [11.2, -7.8, 0.96],
      [-7.6, 1.2, 0.94],
      [-3.2, -9.8, 0.92],
      [4.2, -9.8, 0.92],
    ];
    for (const [fx, fz, fsc] of plazaFlowerbeds) {
      const fy = getTerrainBaseHeight(ctx, fx, fz);
      if (fy < 0.05) continue;
      if (ctx.spatial.colliders.some((c) => Math.hypot(fx - c.x, fz - c.z) < c.r + 0.65)) continue;
      addStorybookFlowerbed(ctx, bucketBuilder, fx, fz, hash2(fx, fz) * Math.PI * 2, fsc, false);
      addContactShadow(ctx, bucketBuilder, fx, fz, 0.92 * fsc, 0.92 * fsc);
      addGrassClearZone(ctx, fx, fz, 1.12 * fsc);
    }
  }
}

/** 쌓인 화단 배치를 인스턴스로 올린다. */
export function mountFlowerbeds(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { matFlowerbedBlossom, matFlowerbedFoliage, matFlowerbedSoil, matFlowerbedStone } = ctx.materials;
  const {
    flowerbedBlossomSakuraGeo, flowerbedBlossomStdGeo, flowerbedCurbGeo, flowerbedFoliageGeo, flowerbedPlacements,
    flowerbedSoilGeo,
  } = ctx.flowerbeds;
  const { worldEpochGroup } = pass;

  // V1: 정제된 원형 3D 화단 배치 컴파일 (자연석 연석·흙 침대·아치형 잎 로제트·5엽 꽃송이, 4~5 draw calls)
  if (flowerbedPlacements.length > 0) {
    const fbGroup = new Group();
    fbGroup.name = "meadow-storybook-flowerbeds";
    const totalBeds = flowerbedPlacements.length;
    const stdBeds = flowerbedPlacements.filter((fp) => !fp.isSakura);
    const sakuraBeds = flowerbedPlacements.filter((fp) => fp.isSakura);

    const curbInst = new InstancedMesh(flowerbedCurbGeo, matFlowerbedStone, totalBeds);
    curbInst.castShadow = true;
    curbInst.receiveShadow = true;
    const soilInst = new InstancedMesh(flowerbedSoilGeo, matFlowerbedSoil, totalBeds);
    soilInst.receiveShadow = true;
    const foliageInst = new InstancedMesh(flowerbedFoliageGeo, matFlowerbedFoliage, totalBeds);
    foliageInst.castShadow = true;
    foliageInst.receiveShadow = true;

    const fbMat = new Matrix4();
    const fbPos = new Vector3();
    const fbQuat = new Quaternion();
    const fbEuler = new Euler();
    const fbScale = new Vector3();

    for (let i = 0; i < totalBeds; i += 1) {
      const fp = flowerbedPlacements[i]!;
      fbPos.set(fp.x, fp.y, fp.z);
      fbEuler.set(0, fp.rotY, 0);
      fbQuat.setFromEuler(fbEuler);
      fbScale.set(fp.scale, fp.scale, fp.scale);
      fbMat.compose(fbPos, fbQuat, fbScale);
      curbInst.setMatrixAt(i, fbMat);
      soilInst.setMatrixAt(i, fbMat);
      foliageInst.setMatrixAt(i, fbMat);
    }
    curbInst.instanceMatrix.needsUpdate = true;
    soilInst.instanceMatrix.needsUpdate = true;
    foliageInst.instanceMatrix.needsUpdate = true;
    curbInst.computeBoundingSphere();
    soilInst.computeBoundingSphere();
    foliageInst.computeBoundingSphere();
    fbGroup.add(curbInst, soilInst, foliageInst);

    const mountBlossomLayer = (beds: readonly FlowerbedPlacement[], geo: BufferGeometry) => {
      if (beds.length === 0) return;
      const blossomInst = new InstancedMesh(geo, matFlowerbedBlossom, beds.length);
      blossomInst.receiveShadow = true;
      for (let i = 0; i < beds.length; i += 1) {
        const fp = beds[i]!;
        fbPos.set(fp.x, fp.y, fp.z);
        fbEuler.set(0, fp.rotY, 0);
        fbQuat.setFromEuler(fbEuler);
        fbScale.set(fp.scale, fp.scale, fp.scale);
        fbMat.compose(fbPos, fbQuat, fbScale);
        blossomInst.setMatrixAt(i, fbMat);
      }
      blossomInst.instanceMatrix.needsUpdate = true;
      blossomInst.computeBoundingSphere();
      fbGroup.add(blossomInst);
    };
    mountBlossomLayer(stdBeds, flowerbedBlossomStdGeo);
    mountBlossomLayer(sakuraBeds, flowerbedBlossomSakuraGeo);
    worldEpochGroup.add(fbGroup);
    freezeStaticObjectTree(fbGroup);
  }
}
