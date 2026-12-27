import {
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  Vector3,
  type Material,
} from "three";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { buildIceGeometry, PaintedMeshBuilder, transformOf } from "./alpine-geometry.js";
import { ALPINE_FROZEN_FALL, ALPINE_GALLERY, ALPINE_ICE, ALPINE_ICE_ARCH, ALPINE_ICE_ARCH_FEET, type AlpinePlacement } from "./alpine-layout.js";
import { addTrailIce, buildTrailSurfaceGeometry } from "./alpine-trail-surface.js";
import { createAlpineIceMaterial, createAlpineSolidMaterial, createAlpineWaterMaterial } from "./alpine-materials.js";
import { ALPINE_CENTER_X, ALPINE_SPRING, ALPINE_STREAM, ALPINE_TARN, bridgeToRegion } from "./alpine-terrain.js";

import { freeze, solidMesh } from "./alpine-mesh.js";

/** 초원 강과 겹치며 사라지는 끝(지역 기준). 셰이더의 옅어지는 구간 끝과 맞춘다. */
const RIVER_FADE_END_X = -240 - ALPINE_CENTER_X;
const TRAIL_NIGHT = new Color(0x6d8ab8);

function instanced(
  geo: BufferGeometry,
  mat: Material,
  items: readonly AlpinePlacement[],
  place: (item: AlpinePlacement, out: Matrix4) => void,
  castShadow: boolean,
): InstancedMesh {
  const mesh = new InstancedMesh(geo, mat, items.length);
  const m = new Matrix4();
  items.forEach((item, i) => {
    place(item, m);
    mesh.setMatrixAt(i, m);
  });
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  freeze(mesh);
  return mesh;
}

// ─── 물 ──────────────────────────────────────────────────────────────────

function buildWaterGeometry(ctx: RegionStageContext): BufferGeometry {
  const positions: number[] = [];
  const flows: number[] = [];
  const indices: number[] = [];
  const push = (x: number, y: number, z: number, along: number, across: number, fall: number, edge: number): number => {
    positions.push(x, y, z);
    flows.push(along, across, fall, edge);
    return positions.length / 3 - 1;
  };
  // 땅에 묻히는 물가까지 깊이로 가장자리를 정해 못과 계류가 이음매 없이 만난다.
  const depthEdge = (x: number, z: number, level: number): number => Math.max(0, Math.min(1, (level - ctx.groundHeight(x, z)) / 0.75));

  // 못
  const rings = 9;
  const sides = 40;
  const reach = ALPINE_TARN.radius + 2.2;
  const tarnStart = positions.length / 3;
  for (let i = 0; i <= rings; i += 1) {
    for (let j = 0; j <= sides; j += 1) {
      const a = (j / sides) * Math.PI * 2;
      const r = (i / rings) * reach;
      const x = ALPINE_TARN.x + Math.cos(a) * r;
      const z = ALPINE_TARN.z + Math.sin(a) * r;
      push(x, ALPINE_TARN.level, z, x, z / 3, 0, depthEdge(x, z, ALPINE_TARN.level));
    }
  }
  for (let i = 0; i < rings; i += 1) {
    for (let j = 0; j < sides; j += 1) {
      const a = tarnStart + i * (sides + 1) + j;
      const b = a + sides + 1;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // 계류. 못 안쪽에서 출발하지 않고 물가에서 이어받는다.
  const cols = 8;
  let rowStart = -1;
  let along = 0;
  for (let i = 0; i < ALPINE_STREAM.length; i += 1) {
    const p = ALPINE_STREAM[i]!;
    const next = ALPINE_STREAM[Math.min(i + 1, ALPINE_STREAM.length - 1)]!;
    const prev = ALPINE_STREAM[Math.max(i - 1, 0)]!;
    along += Math.hypot(p.x - prev.x, p.z - prev.z);
    if (Math.hypot(p.x - ALPINE_TARN.x, p.z - ALPINE_TARN.z) < reach - 0.6) continue;
    if (p.x > RIVER_FADE_END_X) break;
    const len = Math.hypot(next.x - prev.x, next.z - prev.z) || 1;
    const nx = -(next.z - prev.z) / len;
    const nz = (next.x - prev.x) / len;
    const drop = Math.min(1, Math.abs(next.level - prev.level) / len * 4.5);
    const start = positions.length / 3;
    for (let c = 0; c <= cols; c += 1) {
      const v = (c / cols) * 2 - 1;
      const w = p.halfWidth + 1.3;
      const x = p.x + nx * v * w;
      const z = p.z + nz * v * w;
      push(x, p.level, z, along, v, drop, depthEdge(x, z, p.level));
    }
    if (rowStart >= 0) {
      for (let c = 0; c < cols; c += 1) {
        indices.push(rowStart + c, rowStart + c + 1, start + c, start + c, rowStart + c + 1, start + c + 1);
      }
    }
    rowStart = start;
  }

  // 절벽 샘에서 못으로 떨어지는 폭포. 비탈을 따라가되 바닥 굴곡 위로 떠서 흐른다.
  const rows = 26;
  const fallCols = 8;
  let previous = -1;
  let fallAlong = 0;
  let lastY = ctx.groundHeight(ALPINE_SPRING.x, ALPINE_SPRING.z);
  const endX = ALPINE_TARN.x - ALPINE_TARN.radius + 1.4;
  for (let i = 0; i <= rows; i += 1) {
    const t = i / rows;
    const x = ALPINE_SPRING.x + (endX - ALPINE_SPRING.x) * t;
    const half = 1.5 + t * 2.3;
    let y = ALPINE_TARN.level + 0.05;
    for (let c = 0; c <= 4; c += 1) y = Math.max(y, ctx.groundHeight(x, ALPINE_SPRING.z + (c / 2 - 1) * half) + 0.28);
    y = Math.min(y, lastY + 0.3);
    fallAlong += Math.hypot((endX - ALPINE_SPRING.x) / rows, lastY - y);
    lastY = y;
    const start = positions.length / 3;
    for (let c = 0; c <= fallCols; c += 1) {
      const v = (c / fallCols) * 2 - 1;
      const bulge = (1 - v * v) * 0.45;
      const edge = Math.min(1, (1 - Math.abs(v)) * 1.8) * Math.min(1, t * 9 + 0.05);
      push(x + bulge, y + bulge * 0.4, ALPINE_SPRING.z + v * half, fallAlong, v, 1, edge);
    }
    if (previous >= 0) {
      for (let c = 0; c < fallCols; c += 1) {
        indices.push(previous + c, previous + c + 1, start + c, start + c, previous + c + 1, start + c + 1);
      }
    }
    previous = start;
  }

  // 다리 밑을 가로지르는 빙하 녹은 물.
  previous = -1;
  fallAlong = 0;
  let gullyY = Infinity;
  for (let i = 0; i <= 20; i += 1) {
    const down = -11 + i;
    const mid = bridgeToRegion(0, down);
    const y = Math.min(gullyY + 0.1, ctx.groundHeight(mid.x, mid.z) + 0.38);
    fallAlong += i === 0 ? 0 : Math.hypot(1, gullyY - y);
    const steep = i === 0 ? 0.6 : Math.min(1, 0.25 + Math.max(0, gullyY - y));
    gullyY = y;
    const start = positions.length / 3;
    for (let c = 0; c <= 6; c += 1) {
      const v = (c / 6) * 2 - 1;
      const p = bridgeToRegion(v * 1.75, down);
      push(p.x, y, p.z, fallAlong, v, steep, Math.min(1, (1 - Math.abs(v)) * 1.6) * Math.min(1, i / 3, (20 - i) / 3));
    }
    if (previous >= 0) {
      for (let c = 0; c < 6; c += 1) indices.push(previous + c, previous + c + 1, start + c, start + c, previous + c + 1, start + c + 1);
    }
    previous = start;
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("aFlow", new BufferAttribute(new Float32Array(flows), 4));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** 산 쪽 벽을 계단처럼 타고 내려온 얼어붙은 폭포. */
function addFrozenFall(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const deep = new Color(0x3cb4ee);
  const pale = new Color(0xe8faff);
  for (const g of ALPINE_FROZEN_FALL) {
    const y = ctx.groundHeight(g.x, g.z);
    const h = 1.7 + ((g.k * 7) % 5) * 0.22;
    b.add(new CylinderGeometry(0.34, 0.82, h, 6), transformOf(g.x, y + h * 0.28, g.z, g.k), (_x, py, _z, _nx, ny, _nz, out) => {
      out.copy(deep).lerp(pale, Math.min(1, Math.max(0, (py - y) / h) * 0.6 + Math.max(0, ny) * 0.6));
    });
  }
}

/** 얼음 문을 지나면 산 쪽 벽을 이루는 얼음 기둥과 고드름 처마. */
function addIceGallery(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const deep = new Color(0x2aa7e8);
  const pale = new Color(0xe2f8ff);
  for (const g of ALPINE_GALLERY) {
    const wave = Math.sin((g.k / 23) * Math.PI);
    const h = 2.2 + wave * 2.6 + ((g.k * 7) % 5) * 0.28;
    const y = Math.min(g.y, ctx.groundHeight(g.x, g.z)) - 0.5;
    b.add(new CylinderGeometry(0.62, 0.86, h + 0.5, 6), transformOf(g.x, y + (h + 0.5) / 2, g.z, g.k), (_x, py, _z, _nx, ny, _nz, out) => {
      out.copy(deep).lerp(pale, Math.min(1, ((py - y) / 5.5) * 0.6 + Math.max(0, ny)));
    });
    // 산길 쪽으로 내민 눈 처마와 거기 매달린 고드름.
    const len = Math.hypot(g.x, g.z);
    const ox = g.x / len;
    const oz = g.z / len;
    b.add(new CylinderGeometry(1.1, 1.4, 0.42, 7), transformOf(g.x + ox * 0.35, y + h + 0.55, g.z + oz * 0.35, g.k * 0.7), 0xf6fbff);
    for (let i = 0; i < 3; i += 1) {
      const drop = 0.55 + ((g.k * 3 + i * 5) % 7) * 0.13;
      b.add(new ConeGeometry(0.11, drop, 5).rotateX(Math.PI), transformOf(g.x + ox * 1.05 + (i - 1) * 0.42 * -oz, y + h + 0.42 - drop / 2, g.z + oz * 1.05 + (i - 1) * 0.42 * ox), 0xb8ecff);
    }
  }
}

function addIceArch(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const deep = new Color(0x2aa7e8);
  const pale = new Color(0xe2f8ff);
  const [f0, f1] = ALPINE_ICE_ARCH_FEET as readonly [{ x: number; z: number }, { x: number; z: number }];
  const y0 = ALPINE_ICE_ARCH.y;
  const rise = 7.4;
  const steps = 11;
  const at = (t: number): Vector3 => {
    const a = Math.PI * t;
    const k = 0.5 - Math.cos(a) * 0.5;
    const x = f0.x + (f1.x - f0.x) * k;
    const z = f0.z + (f1.z - f0.z) * k;
    const foot = Math.min(y0, ctx.groundHeight(x, z)) - 0.8;
    return new Vector3(x, foot + (y0 + rise - foot) * Math.pow(Math.sin(a), 0.62), z);
  };
  // 각진 얼음 덩이를 겹쳐 아치를 쌓는다.
  for (let i = 0; i < steps; i += 1) {
    const p = at(i / steps);
    const q = at((i + 1) / steps);
    const mid = new Vector3().addVectors(p, q).multiplyScalar(0.5);
    const len = p.distanceTo(q);
    const thick = 1.25 - Math.sin((Math.PI * (i + 0.5)) / steps) * 0.42;
    const m = new Matrix4().lookAt(p, q, new Vector3(0.01, 1, 0.02)).setPosition(mid);
    const block = new CylinderGeometry(thick * (i % 2 ? 0.92 : 1.08), thick, len * 1.25, 6).rotateX(Math.PI / 2).rotateZ(i * 0.5);
    b.add(block, m, (_x, y, _z, _nx, ny, _nz, out) => {
      out.copy(deep).lerp(pale, Math.min(1, Math.max(0, (y - y0) / rise) * 0.55 + Math.max(0, ny) * 0.55));
    });
    // 고드름
    if (i > 2 && i < steps - 3) {
      const h = 0.7 + ((i * 5) % 4) * 0.22;
      b.add(new ConeGeometry(0.16, h, 5).rotateX(Math.PI), transformOf(mid.x, mid.y - thick * 0.8 - h * 0.4, mid.z), 0xc4f0ff);
    }
  }
}

export function addTrailAndIce(root: Group, ctx: RegionStageContext) {
  const ice = createAlpineIceMaterial(ctx.uniforms);
  const trailMat = createAlpineSolidMaterial();
  root.add(solidMesh(buildTrailSurfaceGeometry(ctx), trailMat, false));
  for (const variant of [0, 1]) {
    root.add(instanced(buildIceGeometry(variant), ice, ALPINE_ICE.filter((r) => r.variant === variant), (r, m) => {
      transformOf(r.x, ctx.groundHeight(r.x, r.z) - 0.3 * r.scale, r.z, r.yaw, r.scale, r.scale, r.scale, 0, 0, m);
    }, false));
  }

  return {
    addArch() {
      const arch = new PaintedMeshBuilder();
      addIceArch(arch, ctx);
      addIceGallery(arch, ctx);
      addFrozenFall(arch, ctx);
      addTrailIce(arch, ctx);
      root.add(solidMesh(arch.build(), ice));
    },
    addWater() {
      const waterMat = createAlpineWaterMaterial(ctx.uniforms);
      const water = freeze(new Mesh(buildWaterGeometry(ctx), waterMat));
      water.renderOrder = 1;
      root.add(water);
      return (frame: RegionFrame) => {
        (waterMat.uniforms["uSunDir"]!.value as Vector3).copy(frame.sunDir);
        // 땅 재질처럼 밤에 푸르게 가라앉혀 길만 떠 보이지 않게 한다.
        trailMat.color.setHex(0xffffff).lerp(TRAIL_NIGHT, frame.night * 0.72);
      };
    },
  };
}
