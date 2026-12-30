import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  Vector3,
  type Material,
} from "three";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { type Paint, PaintedMeshBuilder, transformOf } from "./alpine-geometry.js";
import { ALPINE_FROZEN_FALL, ALPINE_GALLERY, ALPINE_ICE, ALPINE_ICE_ARCH, ALPINE_ICE_ARCH_FEET, alpineHash, glacierAmount, type AlpinePlacement } from "./alpine-layout.js";
import { buildTrailSurfaceGeometry, createTrailMaterial } from "./alpine-trail-surface.js";
import { ALPINE_TILE_METRES, createAlpineSurfaceMaterial } from "./alpine-surfaces.js";
import { createAlpineIceMaterial, createAlpineWaterMaterial } from "./alpine-materials.js";
import { ALPINE_CENTER_X, ALPINE_SPRING, ALPINE_STREAM, ALPINE_TARN, bridgeToRegion, queryWater } from "./alpine-terrain.js";

import forms from "./blue-ice.json";
import { fold } from "./meltwater.json";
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
  // 물길을 따라 한 방향으로 늘어나는 축을 잡고, 휘어지는 만큼 가로 좌표만 옮긴다.
  const path = ALPINE_STREAM.map(({ x, z }) => ({ along: x * 0.8 - z * 0.6, across: x * 0.6 + z * 0.8 }));
  const centerAt = (along: number): number => {
    let i = 1;
    while (i < path.length - 1 && path[i]!.along < along) i++;
    const a = path[i - 1]!;
    const b = path[i]!;
    return a.across + (b.across - a.across) * ((along - a.along) / (b.along - a.along));
  };
  const endX = ALPINE_TARN.x - ALPINE_TARN.radius + 1.4;
  const impactX = endX + 0.74;
  // 못과 계류를 같은 1m 지면 격자에 얹는다. 처음 떨어지는 턱에서도 수위가 끊기거나 두 겹으로 겹치지 않는다.
  const hit = { edge: 0, level: 0 };
  const minX = Math.floor(ALPINE_TARN.x - ALPINE_TARN.radius - 3);
  const minZ = Math.floor(Math.min(...ALPINE_STREAM.map((p) => p.z - p.halfWidth)) - 3);
  const maxZ = Math.ceil(ALPINE_TARN.z + ALPINE_TARN.radius + 3);
  const row = new Int32Array(maxZ - minZ + 1).fill(-1);
  for (let x = minX; x <= RIVER_FADE_END_X; x += 1) {
    let left = -1;
    let corner = -1;
    for (let z = minZ; z <= maxZ; z += 1) {
      queryWater(x, z, hit);
      const above = row[z - minZ]!;
      let id = -1;
      if (hit.edge < 2.2) {
        // 물 밖의 음수 깊이도 남겨 지면과 만나는 선에서 알파가 사라지게 한다.
        const depth = (hit.level - ctx.groundHeight(x, z)) / 0.75;
        const shelf = 0.46 - hit.edge * 0.16;
        const splash = Math.hypot(x - impactX, (z - ALPINE_SPRING.z) * 0.47);
        const impact = Math.max(0, 1 - splash / 3.4);
        const along = x * 0.8 - z * 0.6;
        const across = x * 0.6 + z * 0.8 - centerAt(along);
        id = push(x, hit.level, z, along, across, impact, Math.min(depth, shelf, 1));
        for (const other of [above, left]) {
          if (other < 0) continue;
          const drop = Math.min(1, Math.abs(hit.level - positions[other * 3 + 1]!) * 3.2);
          for (const v of [id, other]) flows[v * 4 + 2] = Math.max(flows[v * 4 + 2]!, drop);
        }
        if (corner >= 0 && above >= 0 && left >= 0) indices.push(corner, above, left, left, above, id);
      }
      row[z - minZ] = id;
      corner = above;
      left = id;
    }
  }

  // 안쪽은 바위에 닿고 바깥은 둥글게 말리는 물줄기. 가운데는 이어 두고 양쪽 끝만 갈라진다.
  const cascade = (
    rows: number,
    sample: (row: number, across: number, swell: number) => Vector3,
    fade: (row: number) => number,
    splitRight: boolean,
  ): void => {
    // 블렌더에서 빚은 접힌 단면을 낙차를 따라 펼친다. 가는 곁줄기는 둥근 단면만 남긴다.
    for (const [center, radius, phase] of [[0, 0.81, 0], [-0.88, 0.12, 2], [0.9, 0.105, 1]] as const) {
      const cols = center ? 6 : fold.length - 1;
      // 다리에서는 오른쪽 잔줄기가 본류와 떨어져 보이므로 둥근 본류에서 끝낸다.
      if (center > 0 && !splitRight) continue;
      let last: Vector3 | undefined;
      let distance = phase;
      for (let i = 0; i <= rows; i += 1) {
        const angle = i * 0.41 + phase;
        const mid = center + 0.047 * Math.sin(angle * 1.43);
        const half = radius * (1 + (center ? 0.39 : 0.064) * Math.sin(angle * 1.4));
        const point = sample(i, mid, 0);
        if (last) distance += last.distanceTo(point);
        last = point;
        const start = positions.length / 3;
        for (let c = 0; c <= cols; c += 1) {
          const theta = (c / cols - 0.5) * Math.PI;
          const side = center ? Math.sin(theta) : fold[c]![0]! * 0.001;
          const ridge = center ? Math.cos(theta) : fold[c]![1]! * 0.001;
          const swell = ridge * (0.24 + half * 0.86 + 0.12 * Math.cos(angle + side * 3));
          const p = sample(i, mid + side * half, swell);
          push(p.x, p.y, p.z, distance, side, 2 + i / rows, fade(i));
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
  const springHeight = ctx.groundHeight(ALPINE_SPRING.x, ALPINE_SPRING.z);
  cascade(rows, (i, v, swell) => {
    const t = i / rows;
    const x = ALPINE_SPRING.x + (endX - ALPINE_SPRING.x) * t;
    const z = ALPINE_SPRING.z + v * (1.5 + t * 2.3);
    const arc = springHeight + (ALPINE_TARN.level - springHeight) * t + 3.5 * t * (1 - t);
    const y = Math.max(arc, ctx.groundHeight(x, z) + 0.16);
    return new Vector3(x + swell, y + swell * (1 - t), z);
  }, (i) => Math.min(1, i / 3, rows - i), true);
  for (const side of [-2.55, -0.45, 1.55, 2.9]) {
    spray(new Vector3(impactX, ALPINE_TARN.level, ALPINE_SPRING.z + side), 34);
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
  }, (i) => Math.min(1, i / 2, 8 - i), false);
  let distance = 0;
  for (let i = 7; i <= 20; i += 1) {
    const drop = channel[i - 1]! - channel[i]!;
    distance += Math.hypot(1, drop);
    const start = positions.length / 3;
    for (let c = 0; c <= 6; c += 1) {
      const v = c / 3 - 1;
      const p = gully(i, v, 0);
      const edge = Math.min(1, (1 - Math.abs(v)) * 1.6) * Math.min(1, i - 7, (20 - i) / 3);
      push(p.x, p.y, p.z, distance, v * 1.75, Math.min(1, Math.max((11 - i) / 3, drop, 0)), edge);
      if (i === 7 || !c) continue;
      const a = start + c;
      indices.push(a - 8, a - 7, a - 1, a - 1, a - 7, a);
    }
  }
  for (const v of [-0.67, 0, 0.71]) {
    spray(gully(8, v, 0.02), 47);
    spray(gully(7, v, 0.03), 17);
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("aFlow", new BufferAttribute(new Float32Array(flows), 4));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** 블렌더에서 삼각분할한 원형. 좌표는 mm, 얼음 결은 배치 후 월드 좌표로 투영한다. */
function iceForm(name: Exclude<keyof typeof forms, "bank" | "cornice" | "glacier">): BufferGeometry {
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

/**
 * 블렌더에서 1m 지면 격자 위에 빙하를 한 장으로 빚고, 위를 향한 면을 이어 눈을 부풀렸다.
 * x,z는 지역 좌표, y는 가장 가까운 지면 격자점에서 띄운 높이(mm). 눈과 얼음이 함께 움직인다.
 */
function glacierSurface(ctx: RegionStageContext, snow: boolean): BufferGeometry {
  const { position, index, tone } = snow ? forms.cornice : forms.glacier;
  const points = new Float32Array(position.length);
  const colors = new Float32Array(position.length);
  const uv = snow ? new Float32Array(tone.length * 2) : null;
  const sunlight = new Color(0xf7fcff);
  const shade = new Color(0xc2d8ef);
  const contact = new Color(0x0a536c);
  const depths = new Color(0x0b5287);
  const light = new Color(0x70e2ef);
  const rim = new Color();
  const rock = new Color(0x9c948e);
  const darkRock = new Color(0x6f7a8c);
  const sunRock = new Color(0xcdbba8);
  const color = new Color();
  for (let i = 0; i < tone.length; i += 1) {
    const x = position[3 * i]! * 0.001;
    const z = position[3 * i + 2]! * 0.001;
    points[3 * i] = x;
    points[3 * i + 1] = ctx.groundHeight(Math.round(x), Math.round(z)) + position[3 * i + 1]! * 0.001;
    points[3 * i + 2] = z;
    const t = tone[i]! / 255;
    if (uv) {
      color.copy(shade).lerp(sunlight, t);
      if (t < 0.14) color.lerp(contact, 0.84 * (1 - t / 0.14) ** 2);
      uv[i * 2] = x / ALPINE_TILE_METRES.snow;
      uv[i * 2 + 1] = z / ALPINE_TILE_METRES.snow;
    } else {
      const cover = glacierAmount(x, z);
      color.copy(depths).lerp(light, t);
      if (cover < 0.75) {
        rim.copy(rock).lerp(t > 0.5 ? sunRock : darkRock, Math.abs(t * 2 - 1));
        color.lerp(rim, 1 - cover / 0.75);
      }
    }
    color.toArray(colors, 3 * i);
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(points, 3));
  geo.setAttribute("color", new BufferAttribute(colors, 3));
  if (uv) geo.setAttribute("uv", new BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

/** 빙하 밑에 묻힌 얼음은 눕히고, 못과 산길 주변에는 큰 기둥과 작은 결정을 함께 세운다. */
function addIceClusters(root: Group, ctx: RegionStageContext, ice: Material) {
  const b = new PaintedMeshBuilder();
  const pillars = [iceForm("shelf"), iceForm("fin")];
  const spur = iceForm("spur");
  for (const r of ALPINE_ICE) {
    if (glacierAmount(r.x, r.z)) {
      const yaw = 0.62 + 0.08 * (r.yaw - Math.PI);
      const frame = transformOf(r.x, ctx.groundHeight(r.x, r.z) - r.scale * 0.3, r.z, yaw,
        r.scale * 1.13, r.scale * (0.39 + 0.12 * Math.sin(r.yaw)), r.scale, 0, -0.48);
      addRootedIce(b, pillars[0]!, r, ctx, frame);
      continue;
    }
    addRootedIce(b, pillars[r.variant]!, r, ctx);
    const offset = 0.52 * r.scale;
    addRootedIce(b, spur, {
      ...r, x: r.x + Math.cos(r.yaw) * offset, z: r.z - Math.sin(r.yaw) * offset, scale: r.scale * 0.61,
    }, ctx);
  }
  for (const form of [...pillars, spur]) form.dispose();
  b.add(glacierSurface(ctx, false), null, null, true);
  const glacier = solidMesh(b.build(), ice, false);
  const snow = solidMesh(glacierSurface(ctx, true), createAlpineSurfaceMaterial("snow"), false);
  root.add(glacier, snow);
  return [glacier, snow];
}

export function addTrailAndIce(root: Group, ctx: RegionStageContext) {
  const ice = createAlpineIceMaterial(ctx.uniforms);
  const trailMat = createTrailMaterial();
  const trail = solidMesh(buildTrailSurfaceGeometry(ctx), trailMat, false);
  root.add(trail);
  const groundSurfaces = [trail, ...addIceClusters(root, ctx, ice)];

  return {
    groundSurfaces,
    addArch() {
      const arch = new PaintedMeshBuilder();
      addIceArch(arch, ctx);
      addIceGallery(arch, ctx);
      addFrozenFall(arch, ctx);
      root.add(solidMesh(arch.build(), ice));
    },
    addWater() {
      const waterMat = createAlpineWaterMaterial(ctx);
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
