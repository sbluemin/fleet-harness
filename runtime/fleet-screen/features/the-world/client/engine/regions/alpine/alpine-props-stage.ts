import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Material,
} from "three";
import { landmark } from "../landmark-model.js";
import { plantTrees, preloadTrees, treeMaterials } from "../region-tree-loader.js";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { PaintedMeshBuilder, paintSnowRock, SNOW, transformOf } from "./alpine-geometry.js";
import {
  ALPINE_CAIRN,
  ALPINE_CAIRN_S,
  ALPINE_GATE_FEET,
  ALPINE_HUT,
  ALPINE_HUT_YAW,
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
import { createAlpineFlagMaterial } from "./alpine-materials.js";
import {
  ALPINE_BRIDGE,
  ALPINE_BRIDGE_HALF_LENGTH,
  ALPINE_BRIDGE_HALF_WIDTH,
  ALPINE_BRIDGE_S,
  ALPINE_OVERLOOK,
  bridgeToRegion,
  createAlpineTrailHit,
  queryAlpineTrail,
  sampleAlpineTrail,
} from "./alpine-terrain.js";

import { freeze, solidMesh } from "./alpine-mesh.js";

const TIMBER = 0x9a5f3a;
const TIMBER_DARK = 0x6b4029;
const ROOF_BLUE = 0x2f6fc4;
const ROPE = 0xe9d9b4;
const GOLD = 0xf2b632;
/** 하늘·눈·불·숲·땅을 뜻하는 다섯 빛 깃발. */
const FLAG_COLORS = [0x2f7de0, 0xffffff, 0xe8433f, 0x2fae63, 0xf7c52b] as const;

/** 넓은 숲 한 덩이 대신 네 방향으로 나눠 화면 밖 나무를 건너뛴다. */
function byQuadrant(items: readonly AlpinePlacement[]): readonly (readonly AlpinePlacement[])[] {
  const out: AlpinePlacement[][] = [[], [], [], []];
  for (const item of items) out[(item.x > 0 ? 1 : 0) + (item.z > 0 ? 2 : 0)]!.push(item);
  return out.filter((list) => list.length > 0);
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

function addHut(root: Group, ctx: RegionStageContext, b: PaintedMeshBuilder): void {
  const hut = landmark(ctx, "Lodge");
  hut.position.set(ALPINE_HUT.x, ALPINE_HUT.y, ALPINE_HUT.z);
  hut.rotation.y = ALPINE_HUT_YAW;
  root.add(hut);
  const m = transformOf(ALPINE_HUT.x, ALPINE_HUT.y, ALPINE_HUT.z, ALPINE_HUT_YAW);
  const at = (lx: number, ly: number, lz: number): Matrix4 => m.clone().multiply(transformOf(lx, ly, lz));
  const slab = (w: number, h: number, d: number): BufferGeometry => new BoxGeometry(w, h, d);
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

function nearestTrailPoint(x: number, z: number): { x: number; z: number } {
  return sampleAlpineTrail(queryAlpineTrail(x, z, createAlpineTrailHit()).s);
}

function addOverlook(root: Group, ctx: RegionStageContext, b: PaintedMeshBuilder): void {
  const { x, y, z } = ALPINE_OVERLOOK;
  const belfry = landmark(ctx, "Belfry");
  belfry.position.set(x, y, z);
  root.add(belfry);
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
  // 망원경
  const tx = x + 4.7;
  const tz = z + 1.2;
  b.post(tx, y, tz, 1.15, 0.07, TIMBER_DARK);
  b.add(new CylinderGeometry(0.13, 0.17, 0.95, 8).rotateZ(-Math.PI / 2), transformOf(tx + 0.1, y + 1.28, tz, 0, 1, 1, 1, 0, -0.12), GOLD);
  // 깃대
  b.post(ALPINE_MAST.x, y - 0.3, ALPINE_MAST.z, 10, 0.15, TIMBER, 7);
  b.add(new SphereGeometry(0.26, 8, 6), transformOf(ALPINE_MAST.x, y + 9.8, ALPINE_MAST.z), GOLD);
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

export function addTrees(root: Group, ctx: RegionStageContext): (frame: RegionFrame) => void {
  const trees = treeMaterials(ctx);
  for (const variant of [0, 1]) {
    for (const list of byQuadrant(ALPINE_TREES.filter((t) => t.variant === variant))) {
      plantTrees(root, variant === 0 ? "alpine-spruce-a" : "alpine-spruce-b", trees,
        list.map((t) => ({ ...t, y: ctx.groundHeight(t.x, t.z) - 0.25 })), true);
    }
  }
  return () => {};
}

export function addProps(root: Group, ctx: RegionStageContext, solid: Material) {
  const lines = buildFlagLines(ctx);
  const trail = new PaintedMeshBuilder();
  addLampPosts(trail, ctx);
  addRopes(trail, ctx);
  addTrailStops(trail, ctx);
  addSnowmen(trail, ctx);
  root.add(solidMesh(trail.build(), solid));

  const built = new PaintedMeshBuilder();
  addHut(root, ctx, built);
  addOverlook(root, ctx, built);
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

  return () => {
    root.add(buildFlags(lines, createAlpineFlagMaterial(ctx.uniforms)));
    root.add(solidMesh(buildLanternGeometry(ctx), ctx.materials.lanternGlass, false));
  };
}

export function addFarTrees(root: Group, ctx: RegionStageContext): Group {
  preloadTrees("alpine-spruce-a", "alpine-spruce-b");
  const spruces = new Group();
  plantTrees(spruces, "alpine-spruce-far", treeMaterials(ctx),
    ALPINE_TREES.filter((_, i) => i % 3 === 0).map((t) => ({
      ...t, y: ctx.groundHeight(t.x, t.z) - 0.25,
    })), false);
  root.add(spruces);
  return spruces;
}

export function addFarProps(root: Group, ctx: RegionStageContext, solid: Material) {
  const o = ALPINE_OVERLOOK;
  const beacon = new PaintedMeshBuilder();
  const belfry = landmark(ctx, "BelfryFar", true);
  belfry.position.set(o.x, o.y, o.z);
  root.add(belfry);
  beacon.post(ALPINE_MAST.x, o.y - 0.3, ALPINE_MAST.z, 10, 0.2, TIMBER, 5);
  beacon.add(new PlaneGeometry(4.6, 2.2), transformOf(ALPINE_MAST.x + 0.2, o.y + 8.4, ALPINE_MAST.z + 2.3, Math.PI / 2), 0xe8433f);
  beacon.add(new PlaneGeometry(4.6, 2.2), transformOf(ALPINE_MAST.x + 0.18, o.y + 8.4, ALPINE_MAST.z + 2.3, -Math.PI / 2), 0xe8433f);
  const beaconMesh = solidMesh(beacon.build(), solid, false);
  root.add(beaconMesh);

  return (showFar: boolean) => {
    beaconMesh.visible = showFar;
    belfry.visible = showFar;
  };
}
