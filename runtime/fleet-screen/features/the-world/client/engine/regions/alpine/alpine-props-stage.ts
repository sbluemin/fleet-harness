import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Vector3,
  type Material,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { useSolidTreeShadow } from "../../tree-shadow.js";
import { landmark, mountLandmarkModel, paintedLandmark } from "../landmark-model.js";
import { preloadTrees, treeCrown, treeMaterials, withTree } from "../region-tree-loader.js";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import meltwater from "./meltwater.json";
import { PaintedMeshBuilder, transformOf } from "./alpine-geometry.js";
import {
  alpineHash,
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
} from "./alpine-layout.js";
import { createAlpineFlagMaterial } from "./alpine-materials.js";
import {
  ALPINE_BRIDGE,
  ALPINE_BRIDGE_HALF_LENGTH,
  ALPINE_BRIDGE_HALF_WIDTH,
  ALPINE_BRIDGE_S,
  ALPINE_OVERLOOK,
  alpineWaterLevel,
  bridgeToRegion,
  createAlpineTrailHit,
  queryAlpineTrail,
  sampleAlpineTrail,
} from "./alpine-terrain.js";

import { freeze, solidMesh } from "./alpine-mesh.js";
import { ALPINE_TILE_METRES, createAlpineSurfaceMaterial } from "./alpine-surfaces.js";
import { applyAlpineTimber } from "./alpine-timber.js";

const TIMBER = 0x9a5f3a;
const ROPE = 0xe9d9b4;
/** 하늘·눈·불·숲·땅을 뜻하는 다섯 빛 깃발. */
const FLAG_COLORS = [0x2f7de0, 0xffffff, 0xe8433f, 0x2fae63, 0xf7c52b] as const;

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
  // 쉼터에서는 내리막 쪽으로 추적 카메라가 물러날 자리를 비운다.
  for (const s of [ALPINE_CAIRN_S, 330, ALPINE_REST_S - 11]) {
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

// 원본은 보존하고 정점 색과 UV가 같은 배치끼리 한 번만 그린다.
class PropBatch {
  private readonly parts: BufferGeometry[] = [];

  constructor(private readonly model: Group) {}

  add(name: string, matrix: Matrix4): void {
    const geo = part(this.model, name).clone().applyMatrix4(matrix);
    // 난간 길이와 기둥 배율이 달라도 눈 결은 산길과 같은 4m 간격으로 잇는다.
    if (name === "RailSnow" || name === "RailPostSnow") {
      const pos = geo.getAttribute("position");
      const uv = geo.getAttribute("uv");
      for (let i = 0; i < pos.count; i++) {
        uv.setXY(i, pos.getX(i) / ALPINE_TILE_METRES.snow, (pos.getZ(i) + pos.getY(i) * 0.05) / ALPINE_TILE_METRES.snow);
      }
    }
    this.parts.push(geo);
  }

  span(name: "Rail" | "Rope", from: Vector3, to: Vector3, width = 1, snow?: PropBatch): void {
    const geo = part(this.model, name).clone();
    if (name === "Rope") {
      const pos = geo.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        const t = pos.getZ(i);
        pos.setY(i, pos.getY(i) - 0.8 * t * (1 - t));
      }
      geo.computeVertexNormals();
    }
    const origin = name === "Rail" ? from.clone().lerp(to, 0.5) : from;
    const matrix = new Matrix4().lookAt(to, from, new Vector3(0, 1, 0));
    matrix.scale(new Vector3(width, width, from.distanceTo(to))).setPosition(origin);
    this.parts.push(geo.applyMatrix4(matrix));
    if (name === "Rail" && snow) {
      // 칸마다 쌓인 높이와 끝선을 달리한다. 눈 밑면은 손잡이에 묻힌 채로 둔다.
      const depth = alpineHash(from.x * 10, from.z * 10, from.y * 10);
      const reach = alpineHash(to.x * 10, to.z * 10, to.y * 10);
      const direction = reach < 0.5 ? -1 : 1;
      matrix.scale(new Vector3(direction, 0.78 + 0.35 * depth, direction * (0.93 + 0.08 * reach)));
      snow.add("RailSnow", matrix);
    }
  }

  mesh(material: Material): Mesh {
    const geometry = mergeGeometries(this.parts);
    if (!geometry) throw new Error("Incompatible alpine prop attributes");
    return solidMesh(geometry, material);
  }
}

function addRopes(b: PropBatch, ctx: RegionStageContext): void {
  const spans = [...ALPINE_ROPE_SPANS.map(([a, b]) => [a, b, -1] as const), [...ALPINE_RIDGE_SPAN, 1] as const];
  for (const [from, to, side] of spans) {
    const count = Math.max(1, Math.round((to - from) / 4.6));
    let prev: Vector3 | null = null;
    for (let i = 0; i <= count; i += 1) {
      const s = from + ((to - from) * i) / count;
      const p = besideTrail(s, side * (sampleAlpineTrail(s).halfWidth + 0.15));
      const y = ctx.groundHeight(p.x, p.z);
      b.add("RopePost", transformOf(p.x, y, p.z, p.yaw));
      const top = new Vector3(p.x, y + 0.9, p.z);
      if (prev) b.span("Rope", prev, top);
      prev = top;
    }
  }
}

const HUT_HALF_WIDTH = 1.75;
const HUT_HALF_LENGTH = 1.95;

function part(model: Group, name: string): BufferGeometry {
  const mesh = model.getObjectByName(name);
  if (!(mesh instanceof Mesh)) throw new Error(`Missing alpine mesh: ${name}`);
  return mesh.geometry;
}

function addFixtures(root: Group, ctx: RegionStageContext, model: Group, lines: readonly FlagLine[]): void {
  const trail = new PropBatch(model);
  const stone = new PropBatch(model);
  const snow = new PropBatch(model);
  const hut = transformOf(ALPINE_HUT.x, ALPINE_HUT.y, ALPINE_HUT.z, ALPINE_HUT_YAW);
  const seat = hutTrailSide() * (HUT_HALF_WIDTH + 0.55);
  trail.add("Bench", hut.clone().multiply(transformOf(seat, 0.1, -0.1, 0, 0.84, 1, 1.5 / 1.9)));
  stone.add("LodgeBase", hut);
  for (const lamp of ALPINE_LAMPS.slice(0, -1)) {
    trail.add("Lamp", transformOf(lamp.x, ctx.groundHeight(lamp.x, lamp.z), lamp.z, lamp.yaw));
  }
  for (const foot of ALPINE_GATE_FEET) {
    const pose = transformOf(foot.x, ctx.groundHeight(foot.x, foot.z), foot.z, foot.yaw);
    stone.add("Gate", pose);
    snow.add("GateSnow", pose);
    trail.add("GateFinial", pose);
  }
  const cairn = transformOf(ALPINE_CAIRN.x, ALPINE_CAIRN.y, ALPINE_CAIRN.z);
  stone.add("Cairn", cairn);
  snow.add("CairnSnow", cairn);
  trail.add("CairnFinial", cairn);
  ALPINE_SNOWMEN.forEach((man, i) => {
    const front = sampleAlpineTrail(queryAlpineTrail(man.x, man.z, createAlpineTrailHit()).s);
    const yaw = Math.atan2(front.x - man.x, front.z - man.z);
    const pose = transformOf(man.x, ctx.groundHeight(man.x, man.z), man.z, yaw, man.scale);
    snow.add("SnowBody", pose);
    trail.add(`SnowFriend${i}`, pose);
  });
  for (const line of lines) {
    for (const end of [line.a, line.b]) {
      const ground = ctx.groundHeight(end.x, end.z);
      const height = end.y - ground;
      if (height > 0.3 && height < 7
        && Math.hypot(end.x - ALPINE_HUT.x, end.z - ALPINE_HUT.z) > 3
        && Math.hypot(end.x - ALPINE_PAVILION.x, end.z - ALPINE_PAVILION.z) > 1) {
        trail.add("FlagPost", transformOf(end.x, ground - 0.4, end.z, 0, 1, height + 0.5, 1));
      }
    }
  }
  addRopes(trail, ctx);
  addTrailStops(trail, snow);
  addOverlook(trail, snow);

  // 건물과 목제 소품은 같은 나뭇결·기와 그림을 쓴다.
  const timber = paintedLandmark(ctx);
  applyAlpineTimber(timber);
  const lodge = solidMesh(part(model, "Lodge"), timber);
  lodge.name = "Lodge";
  lodge.matrix.copy(hut);
  const belfry = solidMesh(part(model, "Belfry"), timber);
  belfry.name = "Belfry";
  belfry.matrix.makeTranslation(ALPINE_OVERLOOK.x, ALPINE_OVERLOOK.y, ALPINE_OVERLOOK.z);
  snow.add("LodgeSnow", hut);
  snow.add("BelfrySnow", belfry.matrix);
  root.add(lodge, belfry, trail.mesh(timber));
  root.add(stone.mesh(createAlpineSurfaceMaterial("rock")));
  root.add(snow.mesh(createAlpineSurfaceMaterial("snow")));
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

function addTrailStops(b: PropBatch, snow: PropBatch): void {
  // 나무다리: 널판, 휘어진 난간, 양 끝 기둥.
  const yaw = Math.atan2(ALPINE_BRIDGE.dirX, ALPINE_BRIDGE.dirZ);
  const deckY = (along: number): number => sampleAlpineTrail(ALPINE_BRIDGE_S + along).y + 0.06;
  for (let i = 0; i < 13; i += 1) {
    const along = (i - 6) * (ALPINE_BRIDGE_HALF_LENGTH / 6.2);
    const p = bridgeToRegion(along, 0);
    const plank = transformOf(p.x, deckY(along), p.z, yaw, (ALPINE_BRIDGE_HALF_WIDTH * 2 + 0.3) / 3.9, 1, 1);
    b.add("Plank", plank);
    snow.add("PlankSnow", plank);
  }
  for (const side of [-1, 1]) {
    let prev: Vector3 | null = null;
    for (let i = 0; i <= 6; i += 1) {
      const along = (i / 3 - 1) * (ALPINE_BRIDGE_HALF_LENGTH + 0.1);
      const p = bridgeToRegion(along, side * (ALPINE_BRIDGE_HALF_WIDTH + 0.05));
      const end = i === 0 || i === 6;
      const y = deckY(along);
      const post = transformOf(p.x, y, p.z, yaw, end ? 1 : 0.72);
      b.add(end ? "Pier" : "RailPost", post);
      snow.add(end ? "PierSnow" : "RailPostSnow", post);
      const top = new Vector3(p.x, y + 0.85, p.z);
      if (prev) b.span("Rail", prev, top, 1, snow);
      prev = top;
    }
    const a = bridgeToRegion(-ALPINE_BRIDGE_HALF_LENGTH - 0.4, side * 1.3);
    const c = bridgeToRegion(ALPINE_BRIDGE_HALF_LENGTH + 0.4, side * 1.3);
    b.span("Rail", new Vector3(a.x, deckY(-3) - 0.3, a.z), new Vector3(c.x, deckY(3) - 0.3, c.z), 1.7);
  }
  for (const bench of ALPINE_REST_BENCHES) {
    b.add("Bench", transformOf(bench.x, bench.y, bench.z, bench.yaw));
  }
  const sign = besideTrail(ALPINE_REST_S, -3.9);
  b.add("Sign", transformOf(sign.x, sign.y, sign.z, sign.yaw));
}

function addOverlook(b: PropBatch, snow: PropBatch): void {
  const { x, y, z } = ALPINE_OVERLOOK;
  // 골짜기 쪽 난간. 산길이 들어오는 남쪽은 비운다.
  let prev: Vector3 | null = null;
  for (let i = 0; i <= 11; i += 1) {
    const a = -2.05 + (i / 11) * 2.95;
    const px = x + Math.cos(a) * 6.5;
    const pz = z + Math.sin(a) * 6.5;
    const post = transformOf(px, y, pz, -a);
    b.add("RailPost", post);
    snow.add("RailPostSnow", post);
    const top = new Vector3(px, y + 1, pz);
    if (prev) {
      b.span("Rail", prev, top, 1, snow);
      b.span("Rail", prev.clone().setY(y + 0.5), top.clone().setY(y + 0.5), 0.67, snow);
    }
    prev = top;
  }
  b.add("Scope", transformOf(x + 4.7, y, z + 1.2));
  const mast = transformOf(ALPINE_MAST.x, y, ALPINE_MAST.z);
  b.add("Mast", mast);
  snow.add("MastSnow", mast);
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

// 세 모델 모두 같은 가지 자리와 6m 수관 끝을 쓴다. 키와 폭, 기울기는 나무마다 한 번만 정한다.
function sprucePose(tree: (typeof ALPINE_TREES)[number], y: number): Matrix4 {
  const { x, z, yaw, scale, variant } = tree;
  const width = scale * (variant === 0 ? 0.75 : 1) * (0.74 + 0.29 * alpineHash(x, z, 131));
  const height = scale * (variant === 0 ? 1 : 0.82) * (0.89 + 0.24 * alpineHash(x, z, 133));
  const lean = (0.5 - alpineHash(x, z, 137)) * 0.18;
  return transformOf(x, y, z, yaw, width, height, width, 0, lean);
}

function spruceBatch(ctx: RegionStageContext, root: Group, id: "a" | "b" | "far", materials: ReturnType<typeof treeMaterials>) {
  const trunks: Matrix4[] = [];
  const tall: Matrix4[] = [];
  const broad: Matrix4[] = [];
  const meshes: { mesh: InstancedMesh; poses: Matrix4[] }[] = [];
  function upload() {
    for (const { mesh, poses } of meshes) {
      mesh.count = poses.length;
      for (let i = 0; i < poses.length; i++) mesh.setMatrixAt(i, poses[i]!);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }
  withTree(root, `alpine-spruce-${id}`, ({ trunk, crown, alpineBroadCrown }) => {
    // 모델이 도착한 뒤에만 아틀라스를 잡아 지역을 먼저 떠났을 때에도 참조가 남지 않는다.
    const needles = id === "a" ? treeCrown(ctx, true) : materials.crown;
    // 두 수형은 줄기를 공유하고, 눈이 덮이지 않은 가지와 눈의 양이 다르다.
    for (const [geometry, poses] of [[trunk, trunks], [crown, tall], [alpineBroadCrown, broad]] as const) {
      if (!geometry) continue;
      const mesh = new InstancedMesh(geometry, geometry === trunk ? materials.bark : needles, ALPINE_TREES.length);
      mesh.castShadow = id !== "far";
      if (id === "a" && geometry !== trunk) useSolidTreeShadow(mesh);
      mesh.receiveShadow = true;
      root.add(freeze(mesh));
      meshes.push({ mesh, poses });
    }
    // 첫 거리 계산보다 모델이 늦게 도착해도 현재 배치를 바로 그린다.
    upload();
  });
  return {
    add(pose: Matrix4, variant: number) {
      trunks.push(pose);
      (variant === 0 ? tall : broad).push(pose);
    },
    clear() {
      trunks.length = tall.length = broad.length = 0;
    },
    upload,
  };
}

export function addTrees(root: Group, ctx: RegionStageContext): (frame: RegionFrame) => void {
  const materials = treeMaterials(ctx);
  // a는 잔가지와 둥근 눈턱, b는 큰 가지와 눈덩이, far는 둘의 윤곽만 남긴다.
  const batches = (["a", "b", "far"] as const).map((id) => spruceBatch(ctx, root, id, materials));
  const trees = ALPINE_TREES.map((tree) => {
    const { x, z } = tree;
    const y = ctx.groundHeight(x, z) - 0.25;
    return { x, y, z, variant: tree.variant, pose: sprucePose(tree, y), level: 2 };
  });

  // 경계에서 앞뒤로 걸을 때 수관이 깜빡이지 않게 한다. 소속이 바뀔 때만 버퍼를 갱신한다.
  let dirty = true;
  const last = new Vector3(Infinity, Infinity, Infinity);
  return ({ cameraX, cameraY, cameraZ }) => {
    if (last.x === cameraX && last.y === (cameraY ?? 0) && last.z === cameraZ) return;
    last.set(cameraX, cameraY ?? 0, cameraZ);
    for (const tree of trees) {
      const dy = cameraY === undefined ? 0 : cameraY - tree.y;
      const distanceSq = (cameraX - tree.x) ** 2 + (cameraZ - tree.z) ** 2 + dy * dy;
      const level = distanceSq < (tree.level === 0 ? 15 : 12) ** 2 ? 0 : distanceSq < (tree.level < 2 ? 64 : 56) ** 2 ? 1 : 2;
      if (level !== tree.level) {
        tree.level = level;
        dirty = true;
      }
    }
    if (!dirty) return;
    dirty = false;
    for (const batch of batches) batch.clear();
    for (const tree of trees) batches[tree.level]!.add(tree.pose, tree.variant);
    for (const batch of batches) batch.upload();
  };
}

/** 블렌더에서 깎은 납작한 강돌(mm)을 못 가장자리와 여울의 낮은 턱에 무리 지어 둔다. */
function addShoreStones(b: PaintedMeshBuilder, ctx: RegionStageContext): void {
  const rock = new BufferGeometry();
  rock.setAttribute("position", new BufferAttribute(Float32Array.from(meltwater.position, (v) => v * 0.001), 3));
  rock.setIndex(meltwater.index);
  rock.computeVertexNormals();
  const wet = new Color(0x425967);
  const dry = new Color(0xc5baa8);
  for (const [x, z, radius] of [
    [69, 26, 0.69], [75, 23.4, 0.52], [80.9, 25.4, 0.72], [83.1, 28.3, 0.59],
    [67.3, 31.3, 0.68], [67.5, 39.5, 0.79], [73.7, 43.3, 0.42], [81.7, 42.4, 0.75],
    [86.6, 36.6, 0.57], [87.4, 30.3, 0.65], [86.2, 26.5, 0.48], [91.4, 25.5, 0.56],
    [91.7, 20.2, 0.46], [96.6, 19.1, 0.45], [96.2, 15.1, 0.64], [100.1, 15.5, 0.53],
    [101.6, 11.3, 0.49], [106.6, 13.1, 0.38],
  ] as const) {
    for (let i = 0; i < 4; i += 1) {
      const angle = alpineHash(x, z, 41) * 6.28 + i * 2.4;
      const r = i === 0 ? radius : radius * (0.21 + alpineHash(x, z, i) * 0.43);
      const offset = i === 0 ? 0 : radius + r * 0.52;
      const px = x + Math.cos(angle) * offset;
      const pz = z + Math.sin(angle) * offset;
      const level = alpineWaterLevel(px, pz);
      if (level === null) continue;
      const ground = ctx.groundHeight(px, pz);
      const center = Math.min(ground + r * 0.18, level + r * 0.04);
      const frame = transformOf(px, center, pz, angle, r, r * 0.84, r * 0.92);
      const tint = alpineHash(px, pz, i) * 0.21;
      b.add(rock, frame, (_x, y, _z, _nx, ny, _nz, out) => {
        const clear = Math.min(1, Math.max(0, (y - level) * 7 + 0.22));
        out.copy(wet).lerp(dry, 0.08 + tint + Math.max(0, ny) * 0.18 + clear * 0.51);
      }, true);
    }
  }
  rock.dispose();
}

export function addProps(root: Group, ctx: RegionStageContext, solid: Material) {
  const lines = buildFlagLines(ctx);
  mountLandmarkModel(ctx, root, (model) => addFixtures(root, ctx, model, lines));
  const built = new PaintedMeshBuilder();
  addShoreStones(built, ctx);
  for (const line of lines) {
    for (let i = 0; i < 8; i += 1) built.beam(pointOnLine(line, i / 8), pointOnLine(line, (i + 1) / 8), 0.025, ROPE);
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
  const batch = spruceBatch(ctx, spruces, "far", treeMaterials(ctx));
  for (const [i, tree] of ALPINE_TREES.entries()) {
    if (i % 3 === 0) batch.add(sprucePose(tree, ctx.groundHeight(tree.x, tree.z) - 0.25), tree.variant);
  }
  batch.upload();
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
