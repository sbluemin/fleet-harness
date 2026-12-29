import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  Vector3,
  type Material,
  type Matrix4,
} from "three";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { type Paint, PaintedMeshBuilder, transformOf } from "./alpine-geometry.js";
import { ALPINE_FROZEN_FALL, ALPINE_GALLERY, ALPINE_ICE, ALPINE_ICE_ARCH, ALPINE_ICE_ARCH_FEET, ALPINE_TREES, alpineHash, alpineSlope, glacierAmount, type AlpinePlacement } from "./alpine-layout.js";
import { buildTrailSurfaceGeometry, createTrailMaterial } from "./alpine-trail-surface.js";
import { ALPINE_TILE_METRES, createAlpineSurfaceMaterial } from "./alpine-surfaces.js";
import { createAlpineIceMaterial, createAlpineWaterMaterial } from "./alpine-materials.js";
import { ALPINE_CENTER_X, ALPINE_SPRING, ALPINE_STREAM, ALPINE_TARN, alpineBlocked, alpineNoise, bridgeToRegion } from "./alpine-terrain.js";

import forms from "./blue-ice.json";
import { freeze, solidMesh } from "./alpine-mesh.js";

/** 초원 강과 겹치며 사라지는 끝(지역 기준). 셰이더의 옅어지는 구간 끝과 맞춘다. */
const RIVER_FADE_END_X = -240 - ALPINE_CENTER_X;
const TRAIL_NIGHT = new Color(0x6d8ab8);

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

  // 안쪽은 바위에 닿고 바깥은 둥글게 말리는 물줄기. 줄기 사이에는 바닥이 드러난다.
  const cascade = (
    rows: number,
    sample: (row: number, across: number, swell: number) => Vector3,
    fade: (row: number) => number,
  ): void => {
    const cols = 8;
    for (const [center, radius, phase] of [[-0.74, 0.22, 2], [-0.12, 0.375, 0], [0.45, 0.14, 4], [0.83, 0.16, 1]] as const) {
      let last: Vector3 | undefined;
      let distance = phase;
      for (let i = 0; i <= rows; i += 1) {
        const angle = i * 0.41 + phase;
        const mid = center + 0.064 * Math.sin(angle * 1.43);
        const half = radius * (1 + 0.27 * Math.sin(angle * 1.4));
        const point = sample(i, mid, 0);
        if (last) distance += last.distanceTo(point);
        last = point;
        const start = positions.length / 3;
        for (let c = 0; c <= cols; c += 1) {
          const theta = (c / cols - 0.5) * Math.PI;
          const swell = Math.cos(theta) * (0.25 + half * 1.1 + 0.14 * Math.cos(angle * 1.8));
          const p = sample(i, mid + Math.sin(theta) * half, swell);
          push(p.x, p.y, p.z, distance, theta / (Math.PI / 2), 2, fade(i));
          if (!i || !c) continue;
          const a = start + c;
          const b = a - cols - 1;
          indices.push(b - 1, b, a - 1, a - 1, b, a);
        }
      }
    }
  };

  // 바위 턱과 착수점마다 솟는 포말. 같은 물 메쉬 안에서 카메라를 보는 네 귀퉁이를 펼친다.
  const spray = (point: Vector3, count: number): void => {
    for (let i = 0; i < count; i += 1) {
      const start = positions.length / 3;
      const phase = alpineHash(i, count, Math.floor(point.z * 10));
      for (const v of [-1, 1]) {
        for (const u of [-1, 1]) push(point.x, point.y, point.z, u, v, -1, phase);
      }
      indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3);
    }
  };

  // 절벽 샘에서 못으로. 낙차를 따라 앞으로 굽어 나와 수면에 스며든다.
  const rows = 32;
  const endX = ALPINE_TARN.x - ALPINE_TARN.radius + 1.4;
  const springHeight = ctx.groundHeight(ALPINE_SPRING.x, ALPINE_SPRING.z);
  cascade(rows, (i, v, swell) => {
    const t = i / rows;
    const x = ALPINE_SPRING.x + (endX - ALPINE_SPRING.x) * t;
    const z = ALPINE_SPRING.z + v * (1.5 + t * 2.3);
    const arc = springHeight + (ALPINE_TARN.level - springHeight) * t + 3.5 * t * (1 - t);
    const y = Math.max(arc, ctx.groundHeight(x, z) + 0.16);
    return new Vector3(x + swell, y + swell * (1 - t), z);
  }, (i) => Math.min(1, i / 3, rows - i));
  for (const side of [-2.55, -0.45, 1.55, 2.9]) {
    spray(new Vector3(endX, ALPINE_TARN.level, ALPINE_SPRING.z + side), 34);
  }

  // 다리 밑 물길의 높이와 폭은 유지한다. 급류가 끝나는 턱에서 잔잔한 물로 이어진다.
  const channel: number[] = [];
  for (let i = 0; i <= 20; i += 1) {
    const p = bridgeToRegion(0, i - 11);
    channel.push(Math.min((channel[i - 1] ?? Infinity) + 0.1, ctx.groundHeight(p.x, p.z) + 0.38));
  }
  const gully = (i: number, v: number, swell: number): Vector3 => {
    const p = bridgeToRegion(v * 1.75, i - 11);
    return new Vector3(p.x, channel[i]! + swell, p.z);
  };
  cascade(8, (i, v, swell) => {
    const jump = Math.sin(i * Math.PI / 4) ** 2;
    return gully(i, v, (swell + jump * 0.49) * Math.min(1, (8 - i) / 1.5));
  }, (i) => Math.min(1, i / 2, 8 - i));
  let distance = 0;
  for (let i = 7; i <= 20; i += 1) {
    const drop = channel[i - 1]! - channel[i]!;
    distance += Math.hypot(1, drop);
    const start = positions.length / 3;
    for (let c = 0; c <= 6; c += 1) {
      const v = c / 3 - 1;
      const p = gully(i, v, 0);
      const edge = Math.min(1, (1 - Math.abs(v)) * 1.6) * Math.min(1, i - 7, (20 - i) / 3);
      push(p.x, p.y, p.z, distance, v, Math.min(1, 0.25 + Math.max(0, drop)), edge);
      if (i === 7 || !c) continue;
      const a = start + c;
      indices.push(a - 8, a - 7, a - 1, a - 1, a - 7, a);
    }
  }
  for (const v of [-0.67, 0, 0.71]) {
    spray(gully(8, v, 0.12), 36);
    const lip = v > 0.5 ? 4 : 5;
    spray(gully(lip, v, 0.48), 22);
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("aFlow", new BufferAttribute(new Float32Array(flows), 4));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** 블렌더에서 삼각분할한 원형. 좌표는 mm, 얼음 결은 배치 후 월드 좌표로 투영한다. */
function iceForm(name: Exclude<keyof typeof forms, "bank" | "cornice">): BufferGeometry {
  const model = forms[name];
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(Float32Array.from(model.position, (v) => v * 0.001), 3));
  geo.setIndex(model.index);
  geo.computeVertexNormals();
  return geo;
}

const core = new Color(0x06467b);
const clear = new Color(0x29cfcf);
const frost = new Color(0xe5ffff);

function icePaint(base: number, height: number): Paint {
  return (x, y, z, nx, ny, nz, out) => {
    const t = Math.max(0, Math.min(1, (y - base) / height));
    const streak = Math.sin(x * 2.7 + z * 2 + y * 0.6);
    out.copy(core).lerp(clear, Math.max(0, 0.11 + t * 0.56 + nx * 0.17 - nz * 0.13 + streak * 0.1));
    out.lerp(frost, Math.min(1, Math.max(0, ny - 0.38) * 1.9 + t ** 5 * 0.18));
  };
}

function addDrop(b: PaintedMeshBuilder, x: number, y: number, z: number, length: number, width: number): void {
  b.add(iceForm("drop"), transformOf(x, y, z, length * 7, width, length, width), (_x, py, _z, nx, _ny, nz, out) => {
    out.copy(clear).lerp(frost, 0.38 + (y - py) / length * 0.37 + nx * 0.18 + nz * 0.14);
  });
}

function addIceArch(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const { x, y, z } = ALPINE_ICE_ARCH;
  const [left, right] = ALPINE_ICE_ARCH_FEET;
  const dx = right!.x - left!.x;
  const dz = right!.z - left!.z;
  const span = Math.hypot(dx, dz);
  const frame = transformOf(x, y, z, Math.atan2(-dz, dx), span / 6.9, 1, 1);
  b.add(iceForm("arch"), frame, icePaint(y, 7.8), true);
  // 문발의 충돌 반경 안에 자란 작은 결정들. 문 안쪽에서 바라볼 때 서로 높이가 다르다.
  for (const side of [-1, 1]) {
    for (const [inset, lateral, h] of [[0.62, 0.57, 1.45], [0.91, 0.12, 0.86], [0.65, -0.54, 1.17]] as const) {
      const p = new Vector3(side * (3.45 - inset), 0, lateral).applyMatrix4(frame);
      const base = ctx.groundHeight(p.x, p.z) - 0.17;
      b.add(iceForm("spur"), transformOf(p.x, base, p.z, lateral * 2, 0.93, h, 0.94), icePaint(base, h), true);
    }
  }
  // 처마 안쪽에서 양쪽으로 자라는 고드름. 가운데는 짧게 남긴다.
  for (let i = 0; i < 32; i += 1) {
    const u = (i % 16 - 7.5) * 0.29 + alpineHash(i, 2, 1) * 0.12;
    const root = new Vector3(u, 6.95 - u * u * 0.31, (i < 16 ? 1 : -1) * (0.51 + alpineHash(i, 4, 8) * 0.18)).applyMatrix4(frame);
    const h = 0.82 + alpineHash(i, 7, 2) ** 2 * 1.22 + Math.abs(u) * 0.14;
    addDrop(b, root.x, root.y, root.z, h, 0.045 + h * 0.092);
  }
}

/** 비탈을 따라 흐르다 세 번 접혀 굳은 한 장의 물줄기. 아래 네 자리의 중심에 맞춘다. */
function addFrozenFall(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const a = ALPINE_FROZEN_FALL[0]!;
  const d = ALPINE_FROZEN_FALL[3]!;
  const x = (a.x + d.x) / 2;
  const z = (a.z + d.z) / 2;
  const y = ctx.groundHeight(x, z);
  const frame = transformOf(x, y, z, Math.atan2(a.z - d.z, d.x - a.x));
  b.add(iceForm("fall"), frame, icePaint(y, 10));
  for (const [lip, depth, width] of [[4, -1.55, 1.91], [7.13, -3.78, 1.65], [10.1, -6.1, 1.38]] as const) {
    for (let i = 0; i < 17; i += 1) {
      const u = (i / 8 - 1) * width;
      const root = new Vector3(u, lip + 0.16 * u, depth + 0.14 * Math.cos(i)).applyMatrix4(frame);
      const h = 0.7 + alpineHash(i, lip, 3) * 1.55;
      addDrop(b, root.x, root.y, root.z, h, 0.08 + 0.09 * h);
    }
  }
}

/** 산길 모양을 따라 이어지는 얼음벽과 눈 처마. */
function addIceGallery(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const vertices: number[] = [];
  const indices: number[] = [];
  let previousLip: Vector3 | undefined;
  for (const g of ALPINE_GALLERY) {
    const wave = Math.sin((g.k / (ALPINE_GALLERY.length - 1)) * Math.PI);
    const base = Math.min(g.y, ctx.groundHeight(g.x, g.z));
    const h = 2.9 + wave * 2.6 + alpineHash(g.k, 1, 7) * 0.79;
    const len = Math.hypot(g.x, g.z);
    const ox = g.x / len;
    const oz = g.z / len;
    const lip = 1.04 + alpineHash(g.k, 4, 5) * 0.24;
    const flank = 0.55 + alpineHash(g.k, 3, 7) * 0.27;
    const profile = [
      [0.56, -1.6], [flank, h * 0.46], [0.54, h - 1.1], [lip, h - 0.72],
      [lip + 0.03, h - 0.21], [0.74, h], [-0.65, h + 0.17], [-1.2, -0.32],
    ] as const;
    const n = profile.length;
    for (const [v, elevation] of profile) vertices.push(g.x + ox * v, base + elevation, g.z + oz * v);
    if (g.k > 0) {
      for (let i = 0; i < n; i += 1) {
        const a = (g.k - 1) * n + i;
        const next = (g.k - 1) * n + (i + 1) % n;
        indices.push(a, a + n, next, next, a + n, next + n);
      }
    }
    // 처마 아래 오목한 꼭짓점을 중심으로 양 끝 단면을 닫는다.
    if (g.k === 0 || g.k === ALPINE_GALLERY.length - 1) {
      const start = g.k * n;
      for (let i = 3; i < n + 1; i += 1) {
        const a = start + i % n;
        const b = start + (i + 1) % n;
        if (g.k === 0) indices.push(start + 2, a, b);
        else indices.push(start + 2, b, a);
      }
    }
    // 지붕이 내려가는 구간에서도 뿌리가 눈 밖으로 나오지 않게 두 처마 사이에서 보간한다.
    const anchor = new Vector3(g.x + ox * (lip - 0.17), base + h - 0.63, g.z + oz * (lip - 0.17));
    if (previousLip) {
      for (let i = 0; i < 4; i += 1) {
        const root = previousLip.clone().lerp(anchor, (i + 0.5) / 4);
        const drop = 0.58 + alpineHash(g.k, i, 4) ** 2 * 1.48;
        addDrop(b, root.x, root.y, root.z, drop, drop * 0.108);
      }
    }
    previousLip = anchor;
  }
  const wall = new BufferGeometry();
  wall.setAttribute("position", new BufferAttribute(new Float32Array(vertices), 3));
  wall.setIndex(indices);
  b.add(wall, null, icePaint(ALPINE_GALLERY[0]!.y, 8));
}

/**
 * 비탈에 뿌리내린 얼음 기둥. 밑면의 꼭짓점을 저마다의 땅속까지 내리고 바깥으로 벌려,
 * 급경사에서도 골짜기 쪽 밑동이 떠 보이지 않게 한다. 밑동을 어둡게 해 눈과의 경계를 남긴다.
 */
function addRootedIce(
  b: PaintedMeshBuilder, form: BufferGeometry, r: AlpinePlacement, ctx: RegionStageContext,
  frame = transformOf(r.x, ctx.groundHeight(r.x, r.z) - 0.3 * r.scale, r.z, r.yaw, r.scale),
): void {
  const geo = form.clone();
  const source = form.getAttribute("position");
  geo.computeBoundingBox();
  const foot = geo.boundingBox!.min.y + 0.01;
  const y = ctx.groundHeight(r.x, r.z) - 0.3 * r.scale;
  geo.applyMatrix4(frame);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    if (source.getY(i) > foot) continue;
    const x = r.x + (pos.getX(i) - r.x) * 1.22;
    const z = r.z + (pos.getZ(i) - r.z) * 1.22;
    // 땅은 1m 격자로 그리므로 둘레의 가장 낮은 곳보다 더 묻는다.
    let low = ctx.groundHeight(x, z);
    for (const [dx, dz] of [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]] as const) low = Math.min(low, ctx.groundHeight(x + dx, z + dz));
    pos.setXYZ(i, x, Math.min(low, y) - 0.48, z);
  }
  geo.computeVertexNormals();
  const paint = icePaint(y + 0.3 * r.scale, 1.65 * r.scale);
  b.add(geo, null, (x, py, z, nx, ny, nz, out) => {
    if (typeof paint === "function") paint(x, py, z, nx, ny, nz, out);
    const above = py - ctx.groundHeight(x, z);
    out.lerp(core, Math.max(0, 1 - Math.max(0, above) / (0.38 * r.scale)) * 0.62);
  }, true);
}

/** 발이 닿지 않는 비탈 안에서만 빙하를 계단으로 세우고 나무 앞에서는 지면에 붙인다. */
function addGlacier(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const vertices: number[] = [];
  const indices: number[] = [];
  const grid = new Map<number, number>();
  const trees = ALPINE_TREES.filter((p) => glacierAmount(p.x, p.z) > 0);
  const vertex = (x: number, z: number): number => {
    const key = x * 256 + z;
    const existing = grid.get(key);
    if (existing !== undefined) return existing;
    const index = vertices.length / 3;
    const cover = glacierAmount(x, z);
    let lift = cover > 0.12 ? 0.012 : -1.2;
    if (cover > 0.12 && (alpineBlocked(x, z) || alpineSlope(x, z) > 1.15)
        && !trees.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 5)) {
      // 둥근 앞턱에서 뚝 떨어지고, 흐름을 가르는 두세 줄의 깊은 틈을 남긴다.
      const across = x * 0.55 + z * 0.83;
      const down = Math.hypot(x, z) + 1.6 * Math.cos(across * 0.43) + alpineNoise(x * 0.14, z * 0.14);
      const step = (down % 7.8) / 7.8;
      const seam = Math.abs(Math.sin(across * 0.52 + down * 0.09));
      lift += cover * Math.min(1, seam * 1.9) * Math.min(step * 3.7, (1 - step) * 15);
    }
    vertices.push(x, ctx.groundHeight(x, z) + lift, z);
    grid.set(key, index);
    return index;
  };
  for (let x = 0; x < 90; x += 1) {
    for (let z = -80; z < 0; z += 1) {
      if (!glacierAmount(x, z) && !glacierAmount(x + 1, z) && !glacierAmount(x, z + 1) && !glacierAmount(x + 1, z + 1)) continue;
      const top = vertex(x, z);
      const right = vertex(x + 1, z);
      const down = vertex(x, z + 1);
      indices.push(top, down, right, right, down, vertex(x + 1, z + 1));
    }
  }
  const bed = new BufferGeometry();
  bed.setAttribute("position", new BufferAttribute(new Float32Array(vertices), 3));
  bed.setIndex(indices);
  bed.computeVertexNormals();
  b.add(bed, null, (x, _y, z, _nx, _ny, _nz, out) => {
    const vein = alpineNoise(x * 0.25, z * 0.25);
    out.copy(core).lerp(clear, 0.04 + vein * 0.23).lerp(frost, 1 - glacierAmount(x, z));
  }, true);
}

/** 얼음 턱의 기울기만 따라가고 얹힌 눈의 두께는 기둥 크기와 무관하게 유지한다. */
function buildCornices(shelves: readonly Matrix4[]): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  const { position, index } = forms.cornice;
  const sunlight = new Color(0xf7fcff);
  const shade = new Color(0xc2d8ef);
  const contact = new Color(0x6284a9);
  const point = new Vector3();
  const color = new Color();
  for (const frame of shelves) {
    const start = positions.length / 3;
    for (let i = 0; i < position.length; i += 3) {
      const x = position[i]! * 0.001;
      const rise = position[i + 1]! * 0.001;
      const z = position[i + 2]! * 0.001;
      // 블렌더 원형의 윗면. 아래쪽 모서리에만 접촉 그림자를 남긴다.
      const roof = 1.49 - 0.36 * (x - 0.06) + 0.10 * (z - 0.03);
      point.set(x, roof, z).applyMatrix4(frame);
      point.y += rise;
      positions.push(point.x, point.y, point.z);
      uv.push(point.x / ALPINE_TILE_METRES.snow, point.z / ALPINE_TILE_METRES.snow);
      color.copy(shade).lerp(sunlight, Math.max(0, Math.min(1, (rise - 0.1) * 4.5)));
      if (rise < 0.03) color.copy(contact);
      colors.push(color.r, color.g, color.b);
    }
    for (const v of index) indices.push(start + v);
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** 빙하에 놓인 기둥은 흐름 방향으로 갈라진 넓은 얼음 계단으로 깎는다. */
function addIceClusters(root: Group, ctx: RegionStageContext, ice: Material): void {
  const b = new PaintedMeshBuilder();
  const shelves: Matrix4[] = [];
  const pillars = [iceForm("shelf"), iceForm("fin")];
  const serac = iceForm("serac");
  const spur = iceForm("spur");
  for (const r of ALPINE_ICE) {
    if (!glacierAmount(r.x, r.z)) {
      addRootedIce(b, pillars[r.variant]!, r, ctx);
      // 밑동 둘레를 따라 비스듬히 솟은 조각도 비탈까지 따로 내린다.
      const offset = 0.52 * r.scale;
      addRootedIce(b, spur, {
        ...r, x: r.x + Math.cos(r.yaw) * offset, z: r.z - Math.sin(r.yaw) * offset, scale: r.scale * 0.61,
      }, ctx);
      continue;
    }
    // 급경사에만 폭을 더 준다. 완만한 곳은 원래의 발치에 붙인다.
    const steep = alpineSlope(r.x, r.z) > 1.15;
    const yaw = 0.57 + 0.19 * Math.sin(Math.hypot(r.x, r.z) * 0.14) + 0.125 * (r.yaw - Math.PI);
    const shelf = { ...r, yaw, scale: r.scale * (steep ? 1.42 : 0.91) };
    // 빙하가 굽는 곳마다 얼음이 기우는 각도와 눌리는 높이를 달리한다. 눈과 얼음은 같은 변환을 쓴다.
    const size = shelf.scale;
    const base = ctx.groundHeight(r.x, r.z) - 0.3 * size;
    const frame = transformOf(r.x, base, r.z, yaw, size, size * (0.91 + 0.19 * Math.sin(r.yaw)), size,
      0.31 * Math.cos(r.yaw), 0.22 * Math.sin(r.yaw * 2) - 0.08);
    addRootedIce(b, serac, shelf, ctx, frame);
    if (r.variant && size > 1.5) shelves.push(frame);
  }
  for (const form of [...pillars, serac, spur]) form.dispose();
  root.add(solidMesh(b.build(), ice, false));
  root.add(solidMesh(buildCornices(shelves), createAlpineSurfaceMaterial("snow"), false));
}

export function addTrailAndIce(root: Group, ctx: RegionStageContext) {
  const ice = createAlpineIceMaterial(ctx.uniforms);
  const trailMat = createTrailMaterial();
  root.add(solidMesh(buildTrailSurfaceGeometry(ctx), trailMat, false));
  addIceClusters(root, ctx, ice);

  return {
    addArch() {
      const arch = new PaintedMeshBuilder();
      addIceArch(arch, ctx);
      addGlacier(arch, ctx);
      addIceGallery(arch, ctx);
      addFrozenFall(arch, ctx);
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
