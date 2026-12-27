import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  type Material,
} from "three";
import { plantTrees, preloadTrees, treeMaterials } from "../region-tree-loader.js";
import type { RegionStage, RegionStageContext } from "../region-contract.js";
import {
  buildHornGeometry,
  buildIceGeometry,
  PaintedMeshBuilder,
  paintSnowRock,
  SNOW,
  SNOW_SHADE,
  transformOf,
} from "./alpine-geometry.js";
import {
  ALPINE_CAIRN,
  ALPINE_CAIRN_S,
  ALPINE_FROZEN_FALL,
  ALPINE_GALLERY,
  ALPINE_GATE_FEET,
  ALPINE_HUT,
  ALPINE_HUT_YAW,
  ALPINE_ICE,
  ALPINE_ICE_ARCH,
  ALPINE_ICE_ARCH_FEET,
  ALPINE_LAMPS,
  ALPINE_MAST,
  ALPINE_PAVILION,
  ALPINE_REST_BENCHES,
  ALPINE_REST_S,
  ALPINE_RIDGE_SPAN,
  ALPINE_ROPE_SPANS,
  ALPINE_SNOWMEN,
  ALPINE_SHELTER_S,
  ALPINE_TREES,
  besideTrail,
  PAVILION_POSTS,
  type AlpinePlacement,
} from "./alpine-layout.js";
import { addFarCliffs, buildCliffGeometry } from "./alpine-cliffs.js";
import { addTrailIce, buildTrailSurfaceGeometry } from "./alpine-trail-surface.js";
import {
  createAlpineFlagMaterial,
  createAlpineIceMaterial,
  createAlpineSolidMaterial,
  createAlpineWaterMaterial,
} from "./alpine-materials.js";
import {
  ALPINE_BRIDGE,
  ALPINE_BRIDGE_HALF_LENGTH,
  ALPINE_BRIDGE_HALF_WIDTH,
  ALPINE_BRIDGE_S,
  ALPINE_CENTER_X,
  ALPINE_OVERLOOK,
  ALPINE_SPRING,
  ALPINE_STREAM,
  ALPINE_TARN,
  bridgeToRegion,
  createAlpineTrailHit,
  queryAlpineTrail,
  sampleAlpineTrail,
} from "./alpine-terrain.js";

/** 초원 강과 겹치며 사라지는 끝(지역 기준). 셰이더의 옅어지는 구간 끝과 맞춘다. */
const RIVER_FADE_END_X = -240 - ALPINE_CENTER_X;
const TIMBER = 0x9a5f3a;
const TIMBER_DARK = 0x6b4029;
const ROOF_BLUE = 0x2f6fc4;
const ROPE = 0xe9d9b4;
const GOLD = 0xf2b632;
const TRAIL_NIGHT = new Color(0x6d8ab8);
/** 하늘·눈·불·숲·땅을 뜻하는 다섯 빛 깃발. */
const FLAG_COLORS = [0x2f7de0, 0xffffff, 0xe8433f, 0x2fae63, 0xf7c52b] as const;

function freeze(mesh: Mesh): Mesh {
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

function solidMesh(geo: BufferGeometry, mat: Material, castShadow = true): Mesh {
  const mesh = new Mesh(geo, mat);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  return freeze(mesh);
}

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

/** 넓은 숲 한 덩이 대신 네 방향으로 나눠 화면 밖 나무를 건너뛴다. */
function byQuadrant(items: readonly AlpinePlacement[]): readonly (readonly AlpinePlacement[])[] {
  const out: AlpinePlacement[][] = [[], [], [], []];
  for (const item of items) out[(item.x > 0 ? 1 : 0) + (item.z > 0 ? 2 : 0)]!.push(item);
  return out.filter((list) => list.length > 0);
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

// ─── 깃발 줄 ──────────────────────────────────────────────────────────────

/** 줄에 매달린 삼각 깃발. uv.x는 바람 물결의 진행 방향, `aClothFlex`는 매달린 윗변에서 0이다. */
function buildPennantGeometry(): BufferGeometry {
  const geo = new PlaneGeometry(1, 1, 2, 3);
  const pos = geo.getAttribute("position");
  const flex = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i += 1) {
    const down = 0.5 - pos.getY(i);
    pos.setXYZ(i, pos.getX(i) * 0.46 * (1 - down * 0.72), -down * 0.62, 0);
    flex[i] = down * 1.5;
  }
  geo.setAttribute("aClothFlex", new BufferAttribute(flex, 1));
  geo.computeVertexNormals();
  return geo;
}

interface FlagLine {
  readonly a: Vector3;
  readonly b: Vector3;
  readonly sag: number;
}

function pointOnLine(line: FlagLine, t: number): Vector3 {
  const p = new Vector3().lerpVectors(line.a, line.b, t);
  p.y -= line.sag * 4 * t * (1 - t);
  return p;
}

function buildFlagLines(ctx: RegionStageContext): readonly FlagLine[] {
  const lines: FlagLine[] = [];
  const o = ALPINE_OVERLOOK;
  const mastTop = new Vector3(ALPINE_MAST.x, o.y + 9.4, ALPINE_MAST.z);
  // 전망대: 깃대 꼭대기에서 부채꼴로 내린다.
  for (const [x, up, z] of [[o.x + 4.6, 2.3, o.z + 4.6], [o.x + 6.4, 2.3, o.z - 0.6], [ALPINE_PAVILION.x, 5, ALPINE_PAVILION.z]] as const) {
    lines.push({ a: mastTop, b: new Vector3(x, o.y + up, z), sag: 0.8 });
  }
  // 산길: 등불 기둥이 선 바깥쪽과 산 쪽 바위를 가로질러 잇는다.
  for (const s of [ALPINE_CAIRN_S, 330, ALPINE_REST_S - 6]) {
    const p = sampleAlpineTrail(s);
    const out = besideTrail(s, -(p.halfWidth + 0.2));
    const inn = besideTrail(s + 5, p.halfWidth + 1.4);
    const innY = Math.max(p.y + 5.4, ctx.groundHeight(inn.x, inn.z) + 1.2);
    lines.push({ a: new Vector3(out.x, p.y + 5.2, out.z), b: new Vector3(inn.x, innY, inn.z), sag: 0.7 });
  }
  // 들머리 돌기둥 사이.
  const g0 = ALPINE_GATE_FEET[0]!;
  const g1 = ALPINE_GATE_FEET[1]!;
  lines.push({ a: new Vector3(g0.x, g0.y + 3.5, g0.z), b: new Vector3(g1.x, g1.y + 3.5, g1.z), sag: 0.35 });
  // 돌탑 꼭대기에서 양쪽 길섶으로.
  const cairnTop = new Vector3(ALPINE_CAIRN.x, ALPINE_CAIRN.y + 3.9, ALPINE_CAIRN.z);
  for (const ds of [-8, 8]) {
    const end = besideTrail(ALPINE_CAIRN_S + ds, -(sampleAlpineTrail(ALPINE_CAIRN_S + ds).halfWidth + 0.1));
    lines.push({ a: cairnTop, b: new Vector3(end.x, end.y + 1.7, end.z), sag: 0.5 });
  }
  // 대피소 지붕에서 바깥 기둥으로.
  const post = besideTrail(ALPINE_SHELTER_S + 7, -6.4);
  const post2 = besideTrail(ALPINE_SHELTER_S - 7, -6.4);
  const ridge = new Vector3(ALPINE_HUT.x, ALPINE_HUT.y + 3.9, ALPINE_HUT.z);
  lines.push({ a: ridge, b: new Vector3(post.x, post.y + 4.2, post.z), sag: 0.9 });
  lines.push({ a: ridge, b: new Vector3(post2.x, post2.y + 4.2, post2.z), sag: 0.9 });
  return lines;
}

function buildFlags(lines: readonly FlagLine[], mat: Material): InstancedMesh {
  const matrices: Matrix4[] = [];
  for (const line of lines) {
    const len = line.a.distanceTo(line.b);
    const count = Math.max(3, Math.floor(len / 0.62));
    const yaw = Math.atan2(-(line.b.z - line.a.z), line.b.x - line.a.x);
    for (let i = 1; i < count; i += 1) {
      const p = pointOnLine(line, i / count);
      matrices.push(transformOf(p.x, p.y, p.z, yaw, 1));
    }
  }
  const mesh = new InstancedMesh(buildPennantGeometry(), mat, matrices.length);
  const color = new Color();
  matrices.forEach((m, i) => {
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, color.setHex(FLAG_COLORS[i % FLAG_COLORS.length]!));
  });
  mesh.computeBoundingSphere();
  freeze(mesh);
  return mesh;
}

// ─── 사람이 만든 것 ─────────────────────────────────────────────────────────

function addLampPosts(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  for (const lamp of ALPINE_LAMPS.slice(0, -1)) {
    const y = ctx.groundHeight(lamp.x, lamp.z);
    b.post(lamp.x, y - 0.3, lamp.z, 2.75, 0.1, TIMBER);
    b.box(lamp.x, y + 2.42, lamp.z, 0.52, 0.08, 0.52, TIMBER_DARK, lamp.yaw);
    b.add(new ConeGeometry(0.42, 0.34, 4), transformOf(lamp.x, y + 3.02, lamp.z, lamp.yaw + Math.PI / 4), (_x, _y, _z, _nx, ny, _nz, out) => out.setHex(ny > 0.2 ? SNOW : ROOF_BLUE));
    b.add(new ConeGeometry(0.4, 0.34, 6), transformOf(lamp.x, y + 0.08, lamp.z), paintSnowRock);
  }
}

function addRopes(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const spans = [...ALPINE_ROPE_SPANS.map(([a, b]) => [a, b, -1] as const), [...ALPINE_RIDGE_SPAN, 1] as const];
  for (const [from, to, side] of spans) {
    const count = Math.max(1, Math.round((to - from) / 4.6));
    let prev: Vector3 | null = null;
    for (let i = 0; i <= count; i += 1) {
      const s = from + ((to - from) * i) / count;
      const p = besideTrail(s, side * (sampleAlpineTrail(s).halfWidth + 0.15));
      const y = ctx.groundHeight(p.x, p.z);
      b.post(p.x, y - 0.35, p.z, 1.4, 0.085, TIMBER_DARK, 5);
      b.add(new ConeGeometry(0.12, 0.12, 5), transformOf(p.x, y + 1.1, p.z), SNOW);
      const top = new Vector3(p.x, y + 0.9, p.z);
      if (prev) {
        const mid = new Vector3().addVectors(prev, top).multiplyScalar(0.5);
        mid.y -= 0.2;
        b.beam(prev, mid, 0.035, ROPE);
        b.beam(mid, top, 0.035, ROPE);
      }
      prev = top;
    }
  }
}

const HUT_HALF_WIDTH = 1.75;
const HUT_HALF_LENGTH = 1.95;
const HUT_WALL = 1.75;
const HUT_RIDGE = 3.55;

/** 통나무 대피소. 박공·문·창이 있는 정면이 올라오는 길을 본다. */
function addHut(b: PaintedMeshBuilder): void {
  const m = transformOf(ALPINE_HUT.x, ALPINE_HUT.y, ALPINE_HUT.z, ALPINE_HUT_YAW);
  const at = (lx: number, ly: number, lz: number, roll = 0): Matrix4 => m.clone().multiply(transformOf(lx, ly, lz, 0, 1, 1, 1, 0, roll));
  const slab = (w: number, h: number, d: number): BufferGeometry => new BoxGeometry(w, h, d);
  b.add(slab(HUT_HALF_WIDTH * 2 + 0.5, 0.5, HUT_HALF_LENGTH * 2 + 1.3), at(0, 0.02, 0.3), paintSnowRock);
  // 앞뒤 박공벽과 그 사이 속벽
  const face = new Shape([
    new Vector2(-HUT_HALF_WIDTH, 0.2), new Vector2(HUT_HALF_WIDTH, 0.2), new Vector2(HUT_HALF_WIDTH, HUT_WALL),
    new Vector2(0, HUT_RIDGE - 0.1), new Vector2(-HUT_HALF_WIDTH, HUT_WALL),
  ]);
  b.add(new ExtrudeGeometry(face, { depth: HUT_HALF_LENGTH * 2, bevelEnabled: false }), at(0, 0, -HUT_HALF_LENGTH), 0xa8693f);
  // 옆벽 통나무와 모서리에 엇갈려 나온 끝
  for (let i = 0; i < 5; i += 1) {
    const y = 0.42 + i * 0.31;
    const tone = i % 2 ? 0xb87846 : TIMBER;
    for (const side of [-1, 1]) {
      b.add(new CylinderGeometry(0.17, 0.17, HUT_HALF_LENGTH * 2 + 0.5, 7).rotateX(Math.PI / 2), at(side * HUT_HALF_WIDTH, y, 0), tone);
      b.add(new CylinderGeometry(0.15, 0.15, HUT_HALF_WIDTH * 2 + 0.5, 7).rotateZ(Math.PI / 2), at(0, y + 0.13, side * (HUT_HALF_LENGTH - 0.04)), tone);
    }
  }
  // 처마가 넓은 지붕. 눈은 처마 끝을 조금 남기고 두껍게 앉는다.
  const run = HUT_HALF_WIDTH + 0.6;
  const pitch = Math.atan2(HUT_RIDGE - HUT_WALL, HUT_HALF_WIDTH);
  const slope = run / Math.cos(pitch);
  for (const side of [-1, 1]) {
    const mid = (k: number, up: number): Matrix4 => at(side * (run * k + Math.sin(pitch) * up), HUT_RIDGE - Math.tan(pitch) * run * k + Math.cos(pitch) * up, 0.25, -side * pitch);
    b.add(slab(slope, 0.13, HUT_HALF_LENGTH * 2 + 1.5), mid(0.5, 0.06), ROOF_BLUE);
    b.add(slab(slope * 0.86, 0.24, HUT_HALF_LENGTH * 2 + 1.36), mid(0.43, 0.24), (_x, _y, _z, _nx, ny, _nz, out) => out.setHex(ny > 0.1 ? SNOW : SNOW_SHADE));
    // 박공 널
    b.add(slab(slope + 0.06, 0.24, 0.1), mid(0.5, -0.02).multiply(transformOf(0, 0, HUT_HALF_LENGTH + 0.78)), 0xe9d9b4);
  }
  const front = HUT_HALF_LENGTH + 0.13;
  // 문과 문틀, 창틀. 창 유리는 등불 메쉬에 있다.
  b.add(slab(1.06, 1.5, 0.12), at(-0.55, 0.98, front), 0xe9d9b4);
  b.add(slab(0.84, 1.36, 0.14), at(-0.55, 0.94, front + 0.03), 0xc9493f);
  b.add(new SphereGeometry(0.06, 6, 5), at(-0.26, 0.95, front + 0.13), GOLD);
  for (const [x, y, w, h] of HUT_WINDOWS) b.add(slab(w + 0.2, h + 0.2, 0.1), at(x, y, front), 0xe9d9b4);
  for (const side of [-1, 1]) b.add(slab(0.1, 0.92, 1.12), at(side * (HUT_HALF_WIDTH + 0.13), 1.18, 0), 0xe9d9b4);
  // 굴뚝
  b.add(slab(0.55, 1.5, 0.55), at(0.8, 3.35, -1.0), paintSnowRock);
  b.add(slab(0.68, 0.14, 0.68), at(0.8, 4.12, -1.0), SNOW);
  // 처마 밑 장작과 긴 의자
  for (let i = 0; i < 6; i += 1) {
    b.add(new CylinderGeometry(0.14, 0.14, 0.9, 6).rotateX(Math.PI / 2), at(1.05 + (i % 3) * 0.29, 0.4 + Math.floor(i / 3) * 0.25, front + 0.45), i % 2 ? TIMBER : 0xc98a55);
  }
  // 문은 정면 왼쪽이고 산길은 오른쪽이라, 의자는 산길을 보는 옆벽에 붙인다.
  const trailSide = hutTrailSide();
  const seat = trailSide * (HUT_HALF_WIDTH + 0.55);
  b.add(slab(0.42, 0.1, 1.5), at(seat, 0.55, -0.1), 0xc98a55);
  for (const dz of [-0.7, 0.5]) b.add(slab(0.34, 0.4, 0.12), at(seat, 0.32, dz), TIMBER_DARK);
}

/** 정면 창: [가로, 높이, 너비, 키]. */
const HUT_WINDOWS: readonly (readonly [number, number, number, number])[] = [
  [0.72, 1.2, 0.78, 0.66],
  [0, 2.4, 0.5, 0.46],
];

/** 산길이 대피소 기준 왼쪽(-1)인지 오른쪽(1)인지. */
function hutTrailSide(): number {
  const front = besideTrail(ALPINE_SHELTER_S, 0);
  return (front.x - ALPINE_HUT.x) * Math.cos(ALPINE_HUT_YAW) - (front.z - ALPINE_HUT.z) * Math.sin(ALPINE_HUT_YAW) > 0 ? 1 : -1;
}

/** 납작한 돌을 쌓은 탑. */
function addCairn(b: PaintedMeshBuilder, x: number, y: number, z: number, radius: number, stones: number): number {
  let top = y - 0.15;
  for (let i = 0; i < stones; i += 1) {
    const r = radius * (1 - (i / stones) * 0.72);
    const h = r * 0.62 + 0.12;
    b.add(new CylinderGeometry(r * 0.86, r, h, 7), transformOf(x + Math.sin(i * 2.4) * r * 0.12, top + h / 2, z + Math.cos(i * 2.4) * r * 0.12, i * 0.9, 1, 1, 1, Math.sin(i * 1.7) * 0.05, Math.cos(i * 2.1) * 0.05), paintSnowRock);
    top += h * 0.94;
  }
  return top;
}

/** 산길 중간의 볼거리: 들머리 돌기둥, 나무다리, 돌탑, 남쪽 쉼터. */
function addTrailStops(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  for (const foot of ALPINE_GATE_FEET) {
    const top = addCairn(b, foot.x, ctx.groundHeight(foot.x, foot.z), foot.z, 0.75, 7);
    b.add(new SphereGeometry(0.2, 8, 6), transformOf(foot.x, top + 0.1, foot.z), GOLD);
  }
  const cairnTop = addCairn(b, ALPINE_CAIRN.x, ALPINE_CAIRN.y, ALPINE_CAIRN.z, 1.15, 9);
  b.post(ALPINE_CAIRN.x, cairnTop - 0.4, ALPINE_CAIRN.z, 1.1, 0.07, TIMBER);

  // 나무다리: 널판, 휘어진 난간, 양 끝 기둥.
  const yaw = Math.atan2(ALPINE_BRIDGE.dirX, ALPINE_BRIDGE.dirZ);
  const deckY = (along: number): number => sampleAlpineTrail(ALPINE_BRIDGE_S + along).y + 0.06;
  for (let i = 0; i < 13; i += 1) {
    const along = (i - 6) * (ALPINE_BRIDGE_HALF_LENGTH / 6.2);
    const p = bridgeToRegion(along, 0);
    b.box(p.x, deckY(along) - 0.08, p.z, ALPINE_BRIDGE_HALF_WIDTH * 2 + 0.3, 0.14, 0.44, i % 2 ? 0xc98a55 : 0xb87846, yaw);
  }
  for (const side of [-1, 1]) {
    let prev: Vector3 | null = null;
    for (let i = 0; i <= 6; i += 1) {
      const along = (i / 3 - 1) * (ALPINE_BRIDGE_HALF_LENGTH + 0.1);
      const p = bridgeToRegion(along, side * (ALPINE_BRIDGE_HALF_WIDTH + 0.05));
      const end = i === 0 || i === 6;
      const y = deckY(along);
      b.post(p.x, y - 0.5, p.z, end ? 1.9 : 1.45, end ? 0.14 : 0.07, end ? 0xc9493f : TIMBER);
      if (end) b.add(new ConeGeometry(0.2, 0.2, 6), transformOf(p.x, y + 1.48, p.z), SNOW);
      const top = new Vector3(p.x, y + 0.85, p.z);
      if (prev) b.beam(prev, top, 0.06, TIMBER);
      prev = top;
    }
    const a = bridgeToRegion(-ALPINE_BRIDGE_HALF_LENGTH - 0.4, side * 1.3);
    const c = bridgeToRegion(ALPINE_BRIDGE_HALF_LENGTH + 0.4, side * 1.3);
    b.beam(new Vector3(a.x, deckY(-3) - 0.3, a.z), new Vector3(c.x, deckY(3) - 0.3, c.z), 0.17, TIMBER_DARK);
  }

  // 남쪽 쉼터: 골짜기를 보는 긴 의자 둘과 길잡이 말뚝.
  for (const bench of ALPINE_REST_BENCHES) {
    b.box(bench.x, bench.y + 0.45, bench.z, 0.5, 0.1, 1.9, 0xc98a55, bench.yaw);
    b.box(bench.x, bench.y + 0.2, bench.z, 0.36, 0.4, 0.16, TIMBER_DARK, bench.yaw);
  }
  const sign = besideTrail(ALPINE_REST_S, -3.9);
  b.post(sign.x, sign.y - 0.3, sign.z, 2.5, 0.09, TIMBER);
  b.box(sign.x, sign.y + 1.9, sign.z, 0.09, 0.3, 1.2, 0xe8433f, sign.yaw + 0.5);
  b.box(sign.x, sign.y + 1.5, sign.z, 0.09, 0.3, 1.0, 0x2f7de0, sign.yaw - 0.6);
}

/** 눈사람. 산길을 바라본다. */
function addSnowmen(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const hats = [0x2f7de0, 0xe8433f, 0xf7c52b];
  ALPINE_SNOWMEN.forEach((man, i) => {
    const front = nearestTrailPoint(man.x, man.z);
    const m = transformOf(man.x, ctx.groundHeight(man.x, man.z), man.z, Math.atan2(front.x - man.x, front.z - man.z), man.scale);
    const at = (x: number, y: number, z: number): Matrix4 => m.clone().multiply(transformOf(x, y, z));
    b.add(new SphereGeometry(0.62, 14, 10), at(0, 0.5, 0), SNOW, true);
    b.add(new SphereGeometry(0.43, 14, 10), at(0, 1.3, 0), SNOW, true);
    b.add(new TorusGeometry(0.36, 0.09, 5, 14).rotateX(Math.PI / 2), at(0, 0.99, 0), hats[(i + 1) % 3]!);
    b.add(new ConeGeometry(0.34, 0.56, 8), at(0, 1.88, -0.04), hats[i]!);
    b.add(new SphereGeometry(0.1, 6, 5), at(0, 2.18, -0.04), SNOW);
    b.add(new ConeGeometry(0.07, 0.34, 6).rotateX(Math.PI / 2), at(0, 1.28, 0.55), 0xf08a2c);
    for (const side of [-1, 1]) b.add(new SphereGeometry(0.055, 6, 5), at(side * 0.15, 1.42, 0.38), 0x22304a);
    for (let k = 0; k < 2; k += 1) b.add(new SphereGeometry(0.05, 6, 5), at(0, 0.45 + k * 0.25, 0.6), 0x22304a);
  });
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

function nearestTrailPoint(x: number, z: number): { x: number; z: number } {
  return sampleAlpineTrail(queryAlpineTrail(x, z, createAlpineTrailHit()).s);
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

function addOverlook(b: PaintedMeshBuilder): void {
  const { x, y, z } = ALPINE_OVERLOOK;
  // 둥근 돌바닥
  b.add(new CylinderGeometry(6.2, 6.5, 0.5, 28), transformOf(x, y - 0.21, z), (px, _py, pz, _nx, ny, _nz, out) => {
    const r = Math.hypot(px - x, pz - z);
    out.setHex(ny > 0.5 ? (r > 5 ? 0x9db4d6 : 0xd4e2f4) : 0x7088b0);
  });
  b.add(new TorusGeometry(3.6, 0.09, 4, 32).rotateX(Math.PI / 2), transformOf(x, y + 0.03, z, 0, 1, 0.4, 1), GOLD);
  // 골짜기 쪽 난간. 산길이 들어오는 남쪽은 비운다.
  let prev: Vector3 | null = null;
  for (let i = 0; i <= 11; i += 1) {
    const a = -2.05 + (i / 11) * 2.95;
    const px = x + Math.cos(a) * 6.5;
    const pz = z + Math.sin(a) * 6.5;
    b.post(px, y - 0.3, pz, 1.45, 0.12, TIMBER);
    b.add(new ConeGeometry(0.17, 0.16, 6), transformOf(px, y + 1.2, pz), SNOW);
    const top = new Vector3(px, y + 1.0, pz);
    if (prev) {
      b.beam(prev, top, 0.06, TIMBER);
      b.beam(prev.clone().setY(y + 0.5), top.clone().setY(y + 0.5), 0.05, TIMBER);
    }
    prev = top;
  }
  // 종각
  const px = ALPINE_PAVILION.x;
  const pz = ALPINE_PAVILION.z;
  for (const [ox, oz] of PAVILION_POSTS) b.post(px + ox, y, pz + oz, 3.3, 0.16, 0xc9493f, 8);
  for (const s of [-1, 1]) {
    b.box(px, y + 3.15, pz + s * 1.7, 4.1, 0.2, 0.2, TIMBER_DARK);
    b.box(px + s * 1.7, y + 3.15, pz, 0.2, 0.2, 4.1, TIMBER_DARK);
  }
  b.add(new ConeGeometry(3.35, 1.5, 4, 1).rotateY(Math.PI / 4), transformOf(px, y + 4.0, pz), ROOF_BLUE);
  b.add(new ConeGeometry(2.35, 1.12, 4, 1).rotateY(Math.PI / 4), transformOf(px, y + 4.3, pz), SNOW);
  b.add(new SphereGeometry(0.2, 8, 6), transformOf(px, y + 4.95, pz), GOLD);
  b.add(new CylinderGeometry(0.26, 0.5, 0.75, 10), transformOf(px, y + 2.55, pz), GOLD);
  b.box(px, y + 3.0, pz, 0.07, 0.3, 0.07, TIMBER_DARK);
  // 망원경
  const tx = x + 4.7;
  const tz = z + 1.2;
  b.post(tx, y, tz, 1.15, 0.07, TIMBER_DARK);
  b.add(new CylinderGeometry(0.13, 0.17, 0.95, 8).rotateZ(-Math.PI / 2), transformOf(tx + 0.1, y + 1.28, tz, 0, 1, 1, 1, 0, -0.12), GOLD);
  // 깃대
  b.post(ALPINE_MAST.x, y - 0.3, ALPINE_MAST.z, 10, 0.15, TIMBER, 7);
  b.add(new SphereGeometry(0.26, 8, 6), transformOf(ALPINE_MAST.x, y + 9.8, ALPINE_MAST.z), GOLD);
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

function buildLanternGeometry(ctx: RegionStageContext): BufferGeometry {
  const b = new PaintedMeshBuilder();
  for (const lamp of ALPINE_LAMPS.slice(0, -1)) {
    b.box(lamp.x, ctx.groundHeight(lamp.x, lamp.z) + 2.66, lamp.z, 0.34, 0.42, 0.34, 0xffffff, lamp.yaw);
  }
  // 종각 처마 밑 네 등과 대피소 창
  for (const [ox, oz] of PAVILION_POSTS) b.box(ALPINE_PAVILION.x + ox * 0.82, ALPINE_OVERLOOK.y + 2.75, ALPINE_PAVILION.z + oz * 0.82, 0.24, 0.34, 0.24, 0xffffff);
  const hut = transformOf(ALPINE_HUT.x, ALPINE_HUT.y, ALPINE_HUT.z, ALPINE_HUT_YAW);
  const pane = (x: number, y: number, z: number, w: number, h: number, d: number): void => {
    b.add(new BoxGeometry(w, h, d), hut.clone().multiply(transformOf(x, y, z)), 0xffffff);
  };
  // 창살을 남기고 유리를 넷으로 나눈다.
  for (const [x, y, w, h] of HUT_WINDOWS) {
    for (const [i, j] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) pane(x + (i * w) / 4, y + (j * h) / 4, HUT_HALF_LENGTH + 0.17, w / 2 - 0.05, h / 2 - 0.05, 0.08);
  }
  for (const side of [-1, 1]) for (const dz of [-0.24, 0.24]) pane(side * (HUT_HALF_WIDTH + 0.17), 1.18, dz, 0.08, 0.72, 0.42);
  const geo = b.build();
  geo.deleteAttribute("color");
  return geo;
}

const nearDrawnAt = new WeakMap<RegionStageContext, number>();

export function createAlpineNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const solid = createAlpineSolidMaterial();
  const ice = createAlpineIceMaterial(ctx.uniforms);

  const trees = treeMaterials(ctx);
  for (const variant of [0, 1]) {
    for (const list of byQuadrant(ALPINE_TREES.filter((t) => t.variant === variant))) {
      plantTrees(root, variant === 0 ? "alpine-spruce-a" : "alpine-spruce-b", trees,
        list.map((t) => ({ ...t, y: ctx.groundHeight(t.x, t.z) - 0.25 })), true);
    }
  }
  root.add(solidMesh(buildCliffGeometry(ctx), solid));
  const trailMat = createAlpineSolidMaterial();
  root.add(solidMesh(buildTrailSurfaceGeometry(ctx), trailMat, false));
  for (const variant of [0, 1]) {
    root.add(instanced(buildIceGeometry(variant), ice, ALPINE_ICE.filter((r) => r.variant === variant), (r, m) => {
      transformOf(r.x, ctx.groundHeight(r.x, r.z) - 0.3 * r.scale, r.z, r.yaw, r.scale, r.scale, r.scale, 0, 0, m);
    }, false));
  }

  const lines = buildFlagLines(ctx);
  const trail = new PaintedMeshBuilder();
  addLampPosts(trail, ctx);
  addRopes(trail, ctx);
  addTrailStops(trail, ctx);
  addSnowmen(trail, ctx);
  root.add(solidMesh(trail.build(), solid));

  const built = new PaintedMeshBuilder();
  addHut(built);
  addOverlook(built);
  for (const line of lines) {
    for (let i = 0; i < 8; i += 1) built.beam(pointOnLine(line, i / 8), pointOnLine(line, (i + 1) / 8), 0.025, ROPE);
    for (const end of [line.a, line.b]) {
      const ground = ctx.groundHeight(end.x, end.z);
      if (end.y - ground < 7 && end.y - ground > 0.3 && Math.hypot(end.x - ALPINE_HUT.x, end.z - ALPINE_HUT.z) > 3 && Math.hypot(end.x - ALPINE_PAVILION.x, end.z - ALPINE_PAVILION.z) > 1) {
        built.post(end.x, ground - 0.4, end.z, end.y - ground + 0.5, 0.1, TIMBER);
      }
    }
  }
  root.add(solidMesh(built.build(), solid));

  const arch = new PaintedMeshBuilder();
  addIceArch(arch, ctx);
  addIceGallery(arch, ctx);
  addFrozenFall(arch, ctx);
  addTrailIce(arch, ctx);
  root.add(solidMesh(arch.build(), ice));

  root.add(buildFlags(lines, createAlpineFlagMaterial(ctx.uniforms)));
  root.add(solidMesh(buildLanternGeometry(ctx), ctx.materials.lanternGlass, false));

  const waterMat = createAlpineWaterMaterial(ctx.uniforms);
  const water = freeze(new Mesh(buildWaterGeometry(ctx), waterMat));
  water.renderOrder = 1;
  root.add(water);

  return {
    root,
    update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      (waterMat.uniforms["uSunDir"]!.value as Vector3).copy(frame.sunDir);
      // 땅 재질처럼 밤에 푸르게 가라앉혀 길만 떠 보이지 않게 한다.
      trailMat.color.setHex(0xffffff).lerp(TRAIL_NIGHT, frame.night * 0.72);
    },
  };
}

/** 멀리서 보이는 실루엣: 정상 바위 왕관, 전망대 깃대와 종각 지붕, 듬성한 숲과 암벽. */
export function createAlpineFar(ctx: RegionStageContext): RegionStage {
  preloadTrees("alpine-spruce-a", "alpine-spruce-b");
  const root = new Group();
  const solid = createAlpineSolidMaterial();

  const crown = new PaintedMeshBuilder();
  // [x, z, 밑면 반지름, 높이, 밑동을 묻는 깊이]
  const horns: readonly (readonly [number, number, number, number, number])[] = [
    [-9, -6, 13, 34, 20], [-17, -11, 9, 21, 12], [-2, -11, 8, 18, 11], [-15, 4, 8, 17, 10],
    [-20, 23, 10, 24, 14], [-26, 17, 7, 15, 9], [-13, 28, 7, 14, 9],
    [7, -29, 10, 23, 13], [13, -24, 6.5, 13, 8], [0, -34, 7, 14, 9],
  ];
  horns.forEach(([x, z, radius, height, buried], i) => {
    crown.add(buildHornGeometry(i + 1), transformOf(x, ctx.groundHeight(x, z) - buried, z, i * 1.3, radius, height, radius), null);
  });
  root.add(solidMesh(crown.build(), solid));

  const forestGeo = new PaintedMeshBuilder();
  const spruces = new Group();
  plantTrees(spruces, "alpine-spruce-far", treeMaterials(ctx),
    ALPINE_TREES.filter((_, i) => i % 3 === 0).map((t) => ({
      ...t, y: ctx.groundHeight(t.x, t.z) - 0.25,
    })), false);
  root.add(spruces);
  addFarCliffs(forestGeo, ctx);
  const forest = solidMesh(forestGeo.build(), solid, false);
  root.add(forest);

  const o = ALPINE_OVERLOOK;
  const beacon = new PaintedMeshBuilder();
  beacon.add(new ConeGeometry(3.3, 1.45, 4, 1).rotateY(Math.PI / 4), transformOf(ALPINE_PAVILION.x, o.y + 4.0, ALPINE_PAVILION.z), ROOF_BLUE);
  beacon.post(ALPINE_MAST.x, o.y - 0.3, ALPINE_MAST.z, 10, 0.2, TIMBER, 5);
  beacon.add(new PlaneGeometry(4.6, 2.2), transformOf(ALPINE_MAST.x + 0.2, o.y + 8.4, ALPINE_MAST.z + 2.3, Math.PI / 2), 0xe8433f);
  beacon.add(new PlaneGeometry(4.6, 2.2), transformOf(ALPINE_MAST.x + 0.18, o.y + 8.4, ALPINE_MAST.z + 2.3, -Math.PI / 2), 0xe8433f);
  const beaconMesh = solidMesh(beacon.build(), solid, false);
  root.add(beaconMesh);

  return {
    root,
    update(frame) {
      // 근경이 켜지는 거리(120)보다 안쪽에서 바꿔 빈 순간이 생기지 않게 한다.
      const showFar = frame.edgeDistance > 100;
      forest.visible = showFar;
      spruces.visible = nearDrawnAt.get(ctx) !== frame.elapsed;
      beaconMesh.visible = showFar;
    },
  };
}
