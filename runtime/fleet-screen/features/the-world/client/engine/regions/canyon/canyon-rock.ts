import { BufferAttribute, BufferGeometry, Color, DataTexture, LinearFilter, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { RegionSharedUniforms } from "../region-contract.js";
import { type CanyonKit, type KitPlacement, type RockPart, kitMatrix } from "./canyon-kit.js";
import type { CanyonButte, CanyonProp } from "./canyon-layout.js";
import { ARCH, BUTTES, BUTTRESSES, DEBRIS, FALLS, FALLS_PILLAR, FALL_ROCKS, ISLANDS, MOUTH_PILLARS, OUTCROPS, SMALL_ISLANDS, TALUS_ROCKS, coordRandom } from "./canyon-layout.js";
import {
  GORGE_MOUTH_X,
  GORGE_TIP_S,
  RAMP_END_Z,
  TIERS,
  TRAIL_OUTER,
  TRAIL_START_S,
  TRAIL_STOP_S,
  WALL_FRONT,
  WALL_RUN,
  gorgePoint,
  mesaCollapse,
  mesaRadius,
  rampPoint,
  rampWallT,
  tierRadius,
  trailInner,
} from "./canyon-shape.js";
import { worldAsset } from "../../../world-assets.js";

type GroundHeight = (x: number, z: number) => number;
interface Point {
  readonly x: number;
  readonly z: number;
}

const smoothUnit = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

interface Stratum {
  readonly y0: number;
  readonly y1: number;
  /** 튀어나온 정도(m). */
  readonly out: number;
  readonly color: number;
}

/** 붉은 두꺼운 층과 얇은 턱이 번갈아 쌓인다. 높이는 협곡 전체에서 같고 바위 색도 이 표를 따른다. */
const STRATA: readonly Stratum[] = (() => {
  const thick = [0xc4482a, 0xd85a32, 0xb93f27, 0xe06a3a, 0xcd4f2d];
  const thin = [0xe88a44, 0x8f2e1c, 0xe0763a, 0xf09c56];
  const out: Stratum[] = [];
  for (let y = -4, i = 0; y < 50; i += 1) {
    const massive = i % 2 === 0;
    const height = massive ? 1.9 + coordRandom(i, 17) * 1.9 : 0.42 + coordRandom(i, 18) * 0.5;
    const palette = massive ? thick : thin;
    out.push({
      y0: y,
      y1: y + height,
      out: massive ? 0.18 + coordRandom(i, 19) * 0.62 : 0.55 + coordRandom(i, 20) * 0.6,
      color: palette[Math.floor(coordRandom(i, 21) * palette.length)]!,
    });
    y += height;
  }
  return out;
})();

class RockMesh {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  vertex(x: number, y: number, z: number, shade: number): number {
    this.positions.push(x, y, z);
    this.colors.push(shade, shade, shade);
    return this.positions.length / 3 - 1;
  }

  next(): number {
    return this.positions.length / 3;
  }

  /** 높이가 없어 접힌 칸은 버린다. */
  strip(first: number, rows: number, columns: number, flip: boolean, skip: (column: number) => boolean): void {
    const flat = (a: number, b: number): boolean =>
      Math.abs(this.positions[a * 3]! - this.positions[b * 3]!) + Math.abs(this.positions[a * 3 + 1]! - this.positions[b * 3 + 1]!)
        + Math.abs(this.positions[a * 3 + 2]! - this.positions[b * 3 + 2]!) < 0.003;
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < columns - 1; c += 1) {
        if (skip(c)) continue;
        const a = first + r * columns + c;
        const b = a + 1;
        const d = a + columns;
        const e = b + columns;
        // 경계에서 한쪽만 접힌 칸은 넓이가 남은 삼각형 하나만 그린다.
        if (!flat(a, d)) this.indices.push(a, flip ? d : b, flip ? b : d);
        if (!flat(b, e)) this.indices.push(b, flip ? d : e, flip ? e : d);
      }
    }
  }

  /** 행 우선 격자를 삼각형으로 잇는다. */
  grid(first: number, rows: number, columns: number, flip = false, skip?: (column: number) => boolean): void {
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < columns - 1; c += 1) {
        if (skip?.(c)) continue;
        const a = first + r * columns + c;
        const b = a + 1;
        const d = a + columns;
        const e = d + 1;
        if (flip) this.indices.push(a, d, b, b, d, e);
        else this.indices.push(a, b, d, b, e, d);
      }
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(this.positions), 3));
    geometry.setAttribute("color", new BufferAttribute(new Float32Array(this.colors), 3));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** 벽 한가운데(t = WALL_RUN / 2)를 지나는 꺾은선들. */
const MID = WALL_RUN / 2;

function outerCliffLine(): Point[] {
  const line: Point[] = [];
  const edge = (p: Point): boolean => Math.hypot(p.x, p.z) < mesaRadius(Math.atan2(p.z, p.x)) + MID;
  const side = (s: 1 | -1): Point[] => {
    const out: Point[] = [];
    for (let z = RAMP_END_Z - 3; z > -110; z -= 1) {
      const p = rampPoint(z, s, MID);
      if (!edge(p)) break;
      out.push(p);
    }
    return out;
  };
  const east = side(1);
  const west = side(-1);
  const from = Math.atan2(east.at(-1)!.z, east.at(-1)!.x);
  const to = Math.atan2(west.at(-1)!.z, west.at(-1)!.x) + Math.PI * 2;
  line.push(...east);
  for (let a = from + 0.012; a < to - 0.012; a += 0.012) {
    const r = mesaRadius(a) + MID;
    line.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
  }
  line.push(...west.reverse());
  return line;
}

function gorgeWallLine(): Point[] {
  const line: Point[] = [];
  for (let s = TRAIL_START_S; s < GORGE_MOUTH_X; s += 1) line.push(gorgePoint(s, true, MID));
  for (let s = GORGE_MOUTH_X - 1; s > -GORGE_TIP_S; s -= 1) line.push(gorgePoint(s, false, MID));
  for (let s = -GORGE_TIP_S; s < TRAIL_STOP_S - MID; s += 1) line.push(gorgePoint(s, true, MID));
  // 폭포 옆 벽을 돌아 선반길 위쪽 벽으로 이어진다.
  for (let t = MID; t < TRAIL_OUTER + MID; t += 1) line.push(gorgePoint(TRAIL_STOP_S - MID, true, t));
  for (let s = TRAIL_STOP_S; s <= TRAIL_START_S; s += 1) line.push(gorgePoint(s, true, TRAIL_OUTER + MID));
  return line;
}

function addTiers(mesh: RockMesh, ground: GroundHeight, step: number, far: boolean): KitPlacement[] {
  const feet: KitPlacement[] = [];
  for (const tier of TIERS) {
    const line: Point[] = [];
    for (let i = 0; i <= 96; i += 1) {
      const a = (i / 96) * Math.PI * 2;
      const r = tierRadius(tier, a) + MID;
      line.push({ x: tier.x + Math.cos(a) * r, z: tier.z + Math.sin(a) * r });
    }
    // 절벽에 기댄 쪽에서 절벽 높이까지 솟지 않게 단 높이로 막는다.
    feet.push(...addCliff(mesh, line, ground, step, far, false, tier.top + 0.1));
  }
  return feet;
}

function trailWallLine(): Point[] {
  const line: Point[] = [];
  // 골짜기 벽의 시작과 겹쳐 두 바위 사이가 벌어지지 않게 한다.
  for (let s = TRAIL_START_S + 2; s > -60; s -= 1) line.push(gorgePoint(s, true, trailInner(s) - MID));
  return line;
}

function resample(line: readonly Point[], step: number): Point[] {
  const out: Point[] = [line[0]!];
  let carry = 0;
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    let at = step - carry;
    while (at <= length) {
      const t = at / length;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      at += step;
    }
    carry = length - (at - step);
  }
  out.push(line.at(-1)!);
  return out;
}

/** 원경 바위는 같은 자리의 근경 바위 뒤에 이만큼 숨는다. */
const FAR_INSET = 0.9;

// 근경의 경사로 윗단. 각 줄은 앞쪽 돌출 거리(m), 단의 높이 비율, 밝기다.
const RAMP_STEP_HEIGHT = 2.54;
const RAMP_LIP = [
  [-0.34, 0.06, 1.03],
  [-0.61, 0.22, 0.70],
  [-0.51, 0.32, 1.02],
  [-0.62, 0.48, 0.83],
  [-0.71, 0.62, 0.72],
  [-0.51, 0.73, 0.99],
  [-0.29, 0.80, 1.05],
  [-0.70, 0.90, 1.10],
  [-0.42, 0.94, 0.70],
  [-0.47, 1.0, 1.08],
] as const;

/**
 * 꺾은선을 따라 바위 면을 세우고, 돌무더기를 놓을 발치 자리를 돌려준다.
 * 땅 메쉬는 격자가 거칠어 벽 앞으로 비어져 나오므로 바위를 그만큼 앞에 둔다.
 */
function addCliff(mesh: RockMesh, line: readonly Point[], ground: GroundHeight, step: number, far: boolean, slumps = false, highest = Infinity): KitPlacement[] {
  const points = resample(line, step);
  const count = points.length;
  // 닫힌 고리는 이음매에서도 법선이 이어지게 한다.
  const closed = Math.hypot(points[0]!.x - points.at(-1)!.x, points[0]!.z - points.at(-1)!.z) < 0.01;
  const wrap = (i: number): number => (closed ? (i + (count - 1) * 2) % (count - 1) : Math.max(0, Math.min(count - 1, i)));
  const low = points.map((p) => {
    const dx = ground(p.x + 0.4, p.z) - ground(p.x - 0.4, p.z);
    const dz = ground(p.x, p.z + 0.4) - ground(p.x, p.z - 0.4);
    const length = Math.hypot(dx, dz) || 1;
    return { x: -dx / length, z: -dz / length };
  });
  const normals = low.map((_, i) => {
    let x = 0;
    let z = 0;
    for (let k = -2; k <= 2; k += 1) {
      const n = low[wrap(i + k)]!;
      x += n.x;
      z += n.z;
    }
    const length = Math.hypot(x, z) || 1;
    return { x: x / length, z: z / length };
  });
  const data = points.map((p, i) => {
    const n = normals[i]!;
    const top = Math.min(highest, ground(p.x - n.x * 1.9, p.z - n.z * 1.9));
    // 발치 앞에서 땅이 더 꺼지는 비탈에서도 밑동이 뜨지 않게 가장 낮은 곳까지 내린다.
    const foot = Math.min(...[2.6, 3.8, 5].map((off) => ground(p.x + n.x * off, p.z + n.z * off)));
    // 무너진 비탈에는 벽을 세우지 않는다. 다른 바위 단에 묻힌 자리는 높이 차가 없어 스스로 사라진다.
    const standing = 1 - smoothUnit((mesaCollapse(Math.atan2(p.z, p.x)) - 0.15) / 0.5);
    const steep = smoothUnit((top - foot - 0.6) / 1.8);
    const ramp = !far && slumps && p.z < RAMP_END_Z ? 1 - smoothUnit(Math.abs(rampWallT(p.x, p.z) - MID) / MID) : 0;
    // 높은 오르막 벽은 마지막 사암층을 한 단 뒤로 물린다. 길이 고원에 닿는 곳에서는 단차가 사라진다.
    const ledge = RAMP_STEP_HEIGHT * ramp * smoothUnit((top - foot - 2.3) / 2.8);
    return { p, n, top: top - ledge, plateau: top, ledge, foot, ramp, rise: slumps ? steep * standing : steep };
  });
  // 바깥(낮은 쪽)을 앞면으로 둔다. 벽이 낮은 끝에서는 방향이 불확실해 전체를 더해 정한다.
  let cross = 0;
  for (let i = 1; i < count; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    cross += (b.x - a.x) * normals[i]!.z - (b.z - a.z) * normals[i]!.x;
  }
  const flip = cross < 0;
  const hidden = (c: number): boolean => data[c]!.rise < 0.02 && data[c + 1]!.rise < 0.02;
  /** 벽이 사라지는 끝에서는 땅속으로 잦아든다. */
  const put = (c: number, off: number, y: number, shade: number, layer?: number): void => {
    const { p, n, rise, top, foot, ramp } = data[c]!;
    // 층 경계의 위아래를 조금씩 깎아 수평 판을 비스듬하게 잇는다.
    // 수직면과 턱이 같은 절단선을 쓰고, 발치와 꼭대기, 폭포 뒤에서는 원래 높이를 유지한다.
    if (layer !== undefined) {
      const { y0, y1 } = STRATA[layer]!;
      const bevel = Math.max(0, Math.min(0.12, (y1 - y0) * 0.21, (y - foot) * 0.25, (top - y) * 0.25));
      const edge = y === y0 ? 1 : y === y1 ? -1 : 0;
      y += edge * bevel * calm[c]!;
      // 들머리의 얇은 턱과 그 아래 사암을 같이 굽힌다. 두 층이 만나는 선은 같은 높이를 쓴다.
      if (ramp > 0) {
        const bend = Math.sin(p.z * 0.74 + p.x * 0.32) + 0.5 * Math.sin(p.z * 1.74 - p.x * 0.27);
        y += bend * 0.21 * ramp * smoothUnit(Math.min(top - y, y - foot) / 1.6);
      }
    }
    mesh.vertex(p.x + n.x * off * rise, y - (1 - rise) * 1.4, p.z + n.z * off * rise, shade);
  };
  const lean = (v: number): number => 0.5 + 1.6 * (1 - v) + 1.1 * (1 - v) ** 6;

  if (far) {
    const rows = 5;
    const first = mesh.next();
    for (let r = 0; r < rows + 2; r += 1) {
      for (let c = 0; c < count; c += 1) {
        const { top, foot } = data[c]!;
        const v = Math.min(1, r / (rows - 1));
        // 근경 바위 위로 비어져 나오지 않게 안쪽에 낮게 둔다.
        if (r < rows) put(c, lean(v) - FAR_INSET, foot - 0.9 + (top + 0.9 - foot) * v - FAR_INSET * 0.35, 0.8 + 0.24 * v);
        else put(c, r === rows ? -1.9 : -3.4, top - (r === rows ? 0.25 : 1), 1.04);
      }
    }
    mesh.grid(first, rows + 2, count, flip, hidden);
    return [];
  }

  // 세로로 쪼개진 바위판: 판마다 나온 정도가 다르고, 판 사이는 어두운 틈이다.
  const slabs = data.map(({ p, n }) => {
    const slab = (p.x * n.z - p.z * n.x) * 0.24 + Math.sin(p.x * 0.05 + p.z * 0.07) * 0.8;
    const inside = slab - Math.floor(slab);
    return { id: Math.floor(slab), seam: 1 - smoothUnit(Math.min(inside, 1 - inside) * 7) };
  });
  // 폭포 뒤 벽은 턱이 물줄기를 뚫고 나오지 않게 눌러 둔다.
  const calm = points.map((p) => Math.min(...FALLS.map(({ lip, foot, half }) => {
    const dx = foot.x - lip.x;
    const dz = foot.z - lip.z;
    const k = Math.max(0, Math.min(1, ((p.x - lip.x) * dx + (p.z - lip.z) * dz) / (dx * dx + dz * dz)));
    return smoothUnit((Math.hypot(p.x - lip.x - dx * k, p.z - lip.z - dz * k) - half - 0.6) / 2.4);
  })));
  const surface = (c: number, layer: number, y: number): { readonly off: number; readonly shade: number } => {
    const { p, top, foot } = data[c]!;
    const { id, seam } = slabs[c]!;
    const s = STRATA[layer]!;
    const v = Math.max(0, Math.min(1, (y - foot) / Math.max(0.5, top - foot)));
    const f = (y - s.y0) / (s.y1 - s.y0);
    const massive = layer % 2 === 0;
    // 턱은 군데군데 무너져 이어지지 않는다.
    const crumble = 0.25 + 0.75 * smoothUnit(coordRandom(Math.round(p.x / 2.7), Math.round(p.z / 2.7), layer) * 1.7 - 0.25);
    const block = coordRandom(id, Math.floor(layer / 2), 19);
    const wave = Math.sin(p.x * 0.52 + Math.sin(p.z * 0.37) * 1.4) * Math.cos(p.z * 0.47 + layer);
    // 두꺼운 층은 아래가 파이고 윗모서리가 닳아 둥글다.
    const erode = massive ? -0.34 * (1 - smoothUnit(f * 3.4)) - 0.2 * smoothUnit((f - 0.72) / 0.28) : 0;
    const body = smoothUnit((1 - v) * 8);
    const relief = (s.out * crumble + wave * 0.24 + erode + (massive ? block * 1.5 : block * 1.2) * (1 - seam) - seam * 0.5) * (0.35 + 0.65 * body);
    const jag = (coordRandom(wrap(c), layer, 23) - 0.5) * (massive ? 0.16 : 0.3);
    let off = lean(v) + (relief * smoothUnit((y - foot) / 2.4) + jag) * calm[c]!;
    const ramp = data[c]!.ramp;
    if (massive && ramp > 0) {
      // 절리 양옆을 둥글게 남기고 밑동과 윗입술을 깎는다. 이음새는 위아래 지층에 걸쳐 이어진다.
      const rib = Math.cos(p.z * 1.31 + p.x * 0.36 + y * 0.19);
      const hollow = smoothUnit((-rib - 0.2) / 0.8);
      const shoulder = 4 * f * (1 - f);
      const cut = (0.68 * shoulder + 0.22 * rib) * (1 - hollow) - 0.45 * hollow;
      off += ramp * cut * smoothUnit((y - foot) / 1.4);
    }
    // 오르막 옆의 얇은 층은 아래 사암을 따라 닳는다. 윗입술을 조금 남기고 밑면은 벽 가까이 깎는다.
    if (!massive && ramp > 0 && s.y0 > foot) {
      const support = surface(c, layer - 1, s.y0).off;
      const lip = 0.1 + 0.12 * f + 0.05 * wave;
      off -= ramp * Math.max(0, off - support - lip);
    }
    // 윗길과 보행 폭을 지키고 원경 벽이 틈 사이로 드러나지 않게 한다.
    if (ramp > 0) off = Math.max(lean(v) - FAR_INSET * 0.7, Math.min(MID + WALL_FRONT - 0.2, off));
    return {
      off,
      shade: (0.72 + 0.32 * smoothUnit(v * 1.5)) * (1 - seam * 0.42) * (0.9 + block * 0.16) * (massive ? 0.66 + 0.36 * smoothUnit(f * 2.4) : 1.04),
    };
  };
  const at = (y: number): number => {
    const i = STRATA.findIndex((s) => y < s.y1);
    return i < 0 ? STRATA.length - 1 : i;
  };
  const caps = data.map(({ top }) => at(top));
  const lows = data.map(({ foot }) => foot - 1.5);
  const roots = lows.map(at);
  const from = Math.min(...roots);
  const to = Math.max(...caps);
  const levels = [0, 0.2, 0.8, 1];
  for (let layer = from; layer <= to; layer += 1) {
    const s = STRATA[layer]!;
    const steps = layer % 2 === 0 ? levels : [0, 1];
    const riser = mesh.next();
    for (const f of steps) {
      for (let c = 0; c < count; c += 1) {
        const own = Math.max(roots[c]!, Math.min(caps[c]!, layer));
        const y = Math.max(lows[c]!, Math.min(data[c]!.top, f === 1 ? s.y1 : s.y0 + (s.y1 - s.y0) * f));
        const { off, shade } = surface(c, own, y);
        put(c, off, y, shade, own);
      }
    }
    mesh.strip(riser, steps.length, count, flip, hidden);
    // 층과 층 사이 턱. 정점을 나눠 모서리가 또렷하게 꺾인다.
    const tread = mesh.next();
    for (const next of [0, 1]) {
      for (let c = 0; c < count; c += 1) {
        const y = Math.max(lows[c]!, Math.min(data[c]!.top, s.y1));
        const own = Math.max(roots[c]!, Math.min(caps[c]!, layer + next));
        const { off, shade } = surface(c, own, y);
        put(c, off, y, next ? shade * 0.86 : Math.min(1.08, shade * 1.1), own);
      }
    }
    mesh.strip(tread, 2, count, flip, hidden);
  }
  // 턱을 한 단 건너 두 번째 벽으로 돌아 올라간다. 위아래 층을 어긋나게 깎고 맨 끝은 고원 속에 묻는다.
  const crest = (c: number, row: number, rows: number): void => {
    const { p, top, plateau, ledge } = data[c]!;
    const chip = smoothUnit(coordRandom(wrap(c), 7, 27) * 1.8 - 0.6) * 0.28;
    if (row === 0) {
      put(c, surface(c, caps[c]!, top).off, top, 0.98);
    } else if (row === rows - 1) {
      put(c, -2.5 - coordRandom(wrap(c), 8, 28) * 0.9, plateau - 0.7, 1.05);
    } else if (row === rows - 2) {
      put(c, -1.3, plateau + 0.11 - chip * 0.4, 1.05);
    } else if (ledge === 0) {
      put(c, -0.15, top + 0.13 - chip, 1.05);
    } else {
      const [depth, height, light] = RAMP_LIP[row - 1]!;
      const rib = Math.sin(p.z * 2.61 + p.x * 0.92 + height * 2.2);
      const breakage = coordRandom(wrap(c), 6, 47) - 0.5;
      const relief = 0.145 * rib + 0.16 * breakage;
      const off = -0.15 + ledge * (depth + 0.15 + relief) / RAMP_STEP_HEIGHT;
      const y = top + ledge * height * (1 + 0.058 * rib + 0.08 * breakage);
      put(c, off, y, light * (1 + relief * 0.32));
    }
  };
  // 오르막만 촘촘히 잇고, 양 끝의 같은 단면에서 기존 윗모서리로 돌아간다.
  const stepped = (c: number): boolean => data[c]!.ledge > 0 || data[c + 1]!.ledge > 0;
  for (let first = 0; first < count - 1;) {
    const stepUp = stepped(first);
    let last = first + 1;
    while (last < count - 1 && stepped(last) === stepUp) last += 1;
    const start = mesh.next();
    const rows = stepUp ? RAMP_LIP.length + 3 : 4;
    for (let row = 0; row < rows; row += 1) {
      for (let c = first; c <= last; c += 1) crest(c, row, rows);
    }
    mesh.strip(start, rows, last - first + 1, flip, (c) => hidden(first + c));
    first = last;
  }
  // 부스러진 밑자락: 벽에서 흘러내린 흙과 자갈이 걷는 자리(벽 앞 2.4m) 전에 땅에 묻힌다.
  const apron = mesh.next();
  const feet: KitPlacement[] = [];
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < count; c += 1) {
      const { p, n, plateau: top, foot, rise } = data[c]!;
      const pile = (0.45 + 0.85 * coordRandom(Math.round(p.x / 3.3), Math.round(p.z / 3.3), 29)) * Math.min(1, (top - foot) / 4);
      const base = lean(0.05) + 0.1;
      const off = base + [0, 0.4, 0.8, 1.35][r]! + (coordRandom(wrap(c), r, 30) - 0.5) * 0.2;
      const y = ground(p.x + n.x * off * rise, p.z + n.z * off * rise) + rise * [pile * 0.62 + 0.2, pile * 0.32 + 0.05, pile * 0.08, -0.3][r]! + (coordRandom(wrap(c), r, 33) - 0.5) * 0.08;
      put(c, off, y, [0.74, 0.92, 1, 1][r]!);
      if (r === 3 && c % 3 === 0 && rise > 0.9 && top - foot > 2.5 && coordRandom(c, 2, 34) < 0.8) {
        const reach = base + 0.5 + coordRandom(c, 3, 35) * 0.7;
        const x = p.x + n.x * reach;
        const z = p.z + n.z * reach;
        feet.push({ x, y: ground(x, z) + pile * 0.14, z, turn: Math.atan2(n.x, n.z) + (coordRandom(c, 4, 36) - 0.5) * 0.7, scale: 0.75 + coordRandom(c, 5, 37) * 0.7 });
      }
    }
  }
  // 벽이 끝나거나 모서리를 크게 도는 칸은 길게 늘어난 가시가 되므로 비운다.
  mesh.strip(apron, 4, count, flip, (c) => {
    const a = data[c]!;
    const b = data[c + 1]!;
    return Math.min(a.rise, b.rise) < 0.6 || Math.hypot(a.p.x + a.n.x * 4 - b.p.x - b.n.x * 4, a.p.z + a.n.z * 4 - b.p.z - b.n.z * 4) > step * 1.8;
  });
  return feet;
}

/** 키트 모델을 코드로 만든 바위와 한 메시로 합친다. */
class KitMerge {
  private readonly parts: BufferGeometry[] = [];

  constructor(private readonly kit: CanyonKit) {}

  add(part: RockPart, p: KitPlacement): void {
    this.parts.push(this.kit.geometry(part).applyMatrix4(kitMatrix(p)));
  }

  /** 땅에 드러난 높이로 뭉툭한 암봉과 뾰족한 기둥을 고른다. 폭과 꼭대기 높이는 배치표를 그대로 따른다. */
  butte(butte: CanyonButte, ground: GroundHeight): void {
    let foot = ground(butte.x, butte.z);
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      foot = Math.min(foot, ground(butte.x + Math.cos(a) * butte.r, butte.z + Math.sin(a) * butte.r));
    }
    foot -= 0.35;
    const height = butte.top - foot;
    const squat = height / butte.r < 2.1;
    const kind = (butte.seed % 3) as 0 | 1 | 2;
    // 배치표의 폭은 y = 0 기준이라 고원 위에서는 그만큼 좁다. 충돌체와 활공 길이 이 폭을 믿는다.
    const width = butte.r * 0.95 * (1 - (butte.taper * Math.max(0, foot) * 0.75) / butte.top);
    // 사람 키 가까이 있는 작은 기둥은 면이 고른 낮은 모델을 쓴다.
    this.add(!squat ? `Spire${kind}` : butte.r < 5 ? `Stump${kind}` : `Butte${kind}`, {
      x: butte.x, y: foot, z: butte.z, turn: coordRandom(butte.seed, 3, 61) * 6.28,
      scale: [width, height / (squat ? 1.5 : 3), width],
    });
  }

  boulder(rock: CanyonProp, y: number): void {
    const kind = Math.floor(coordRandom(rock.x, rock.z, 62) * 3) as 0 | 1 | 2;
    const s = rock.size * 1.22;
    this.add(`Boulder${kind}`, { x: rock.x, y: y + rock.size * 0.28, z: rock.z, turn: rock.turn, scale: [s, s * 0.92, s] });
  }

  build(...own: BufferGeometry[]): BufferGeometry {
    const all = [...own, ...this.parts];
    const merged = mergeGeometries(all);
    for (const g of all) g.dispose();
    merged.computeBoundingSphere();
    return merged;
  }
}

export function buildFarCliffGeometry(ground: GroundHeight): BufferGeometry {
  const mesh = new RockMesh();
  addCliff(mesh, outerCliffLine(), ground, 7.5, true, true);
  addTiers(mesh, ground, 8.5, true);
  return mesh.build();
}

/** 늘 보이는 암봉과 돌문. */
export function buildLandmarkRockGeometry(kit: CanyonKit, ground: GroundHeight): BufferGeometry {
  const rocks = new KitMerge(kit);
  for (const butte of [...BUTTES, ...ISLANDS]) rocks.butte(butte, ground);
  rocks.add("Arch", {
    x: (ARCH.ax + ARCH.bx) / 2, y: ground(ARCH.ax, ARCH.az), z: (ARCH.az + ARCH.bz) / 2,
    turn: Math.atan2(ARCH.az - ARCH.bz, ARCH.bx - ARCH.ax), scale: 1,
  });
  return rocks.build();
}

export interface NearRock {
  readonly geometries: readonly BufferGeometry[];
  /** 절벽 발치의 돌무더기 자리. */
  readonly feet: readonly KitPlacement[];
}

export function buildNearRock(
  kit: CanyonKit,
  ground: GroundHeight,
  boulders: readonly CanyonProp[],
  waterRocks: readonly CanyonProp[],
): NearRock {
  const outer = new RockMesh();
  const outerKit = new KitMerge(kit);
  const feet = addCliff(outer, outerCliffLine(), ground, 1.15, false, true);
  feet.push(...addTiers(outer, ground, 1.5, false));
  for (const rock of [...BUTTRESSES, ...SMALL_ISLANDS]) outerKit.butte(rock, ground);
  for (const rock of [...DEBRIS, ...TALUS_ROCKS]) outerKit.boulder(rock, ground(rock.x, rock.z));
  // 땅에 묻힌 너럭바위. 발에 걸리지 않게 손가락 한 마디만 드러난다.
  for (const rock of OUTCROPS) {
    outerKit.add(`Boulder${Math.floor(rock.turn) % 3 as 0 | 1 | 2}`, {
      x: rock.x, y: ground(rock.x, rock.z) - rock.size * 0.05, z: rock.z, turn: rock.turn, scale: [rock.size * 1.3, 0.21, rock.size],
    });
  }
  const gorge = new RockMesh();
  const gorgeKit = new KitMerge(kit);
  feet.push(...addCliff(gorge, gorgeWallLine(), ground, 1.1, false));
  feet.push(...addCliff(gorge, trailWallLine(), ground, 1.1, false));
  // 벽 모서리의 틈을 다 덮도록 폭포 옆 기둥은 조금 넓힌다.
  gorgeKit.butte({ ...FALLS_PILLAR, r: FALLS_PILLAR.r * 1.3 }, ground);
  for (const pillar of MOUTH_PILLARS) gorgeKit.butte(pillar, ground);
  for (const rock of waterRocks) gorgeKit.boulder(rock, 0);
  // 물줄기가 바위에 스미듯 폭포 발치를 바위로 여민다.
  for (const rock of FALL_ROCKS) gorgeKit.boulder(rock, rock.y);
  for (const rock of boulders) gorgeKit.boulder(rock, ground(rock.x, rock.z));
  return { geometries: [outerKit.build(outer.build()), gorgeKit.build(gorge.build())], feet };
}

const glsl = (hex: number): string => {
  const c = new Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
};

const ROCK_NOISE_GLSL = /* glsl */ `
float rockHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1130, 0.1370));
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float rockNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(rockHash(i), rockHash(i + vec3(1, 0, 0)), f.x), mix(rockHash(i + vec3(0, 1, 0)), rockHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(rockHash(i + vec3(0, 0, 1)), rockHash(i + vec3(1, 0, 1)), f.x), mix(rockHash(i + vec3(0, 1, 1)), rockHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
`;

const BANDS_FROM = -4;
const BANDS_SPAN = 54;

/** 높이마다의 층 색. 두꺼운 층 안에도 옅은 줄을 넣는다. */
function strataTexture(): DataTexture {
  const size = 512;
  const data = new Uint8Array(size * 4);
  const color = new Color();
  for (let i = 0; i < size; i += 1) {
    const y = BANDS_FROM + ((i + 0.5) / size) * BANDS_SPAN;
    const layer = STRATA.findIndex((s) => y < s.y1);
    color.setHex(STRATA[layer < 0 ? STRATA.length - 1 : layer]!.color);
    const stripe = 0.9 + 0.2 * coordRandom(Math.floor(y / 0.31), 3, 51);
    const { r, g, b } = color.convertLinearToSRGB();
    data.set([r, g, b].map((v) => Math.min(255, Math.round(v * stripe * 255))), i * 4);
    data[i * 4 + 3] = 255;
  }
  const texture = new DataTexture(data, size, 1);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export interface CanyonRockMaterial {
  readonly material: MeshStandardMaterial;
  dispose(): void;
}

/** 붉은 층리 바위. 층은 월드 높이로 정해 절벽·암봉·돌문이 같은 결로 이어지고, 금과 결은 Blender에서 만든 사암 타일을 세 방향에서 입힌다. */
export function createRockMaterial(uniforms: RegionSharedUniforms): CanyonRockMaterial {
  const bands = strataTexture();
  const relief = new TextureLoader().load(worldAsset("regions/canyon/sandstone.webp"));
  relief.wrapS = relief.wrapT = RepeatWrapping;
  relief.anisotropy = 4;
  const material = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.92, metalness: 0 });
  material.customProgramCacheKey = () => "the-world-canyon-rock-v5";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = uniforms.uNight;
    shader.uniforms["uSnow"] = uniforms.uSnow;
    shader.uniforms["uBands"] = { value: bands };
    shader.uniforms["uRelief"] = { value: relief };
    shader.vertexShader = `varying vec3 vRockPos;\nvarying vec3 vRockNormal;\n${shader.vertexShader}`.replace(
      "#include <begin_vertex>",
      /* glsl */ `
      #include <begin_vertex>
      mat4 rockWorld = modelMatrix;
      #ifdef USE_INSTANCING
        rockWorld = modelMatrix * instanceMatrix;
      #endif
      vRockPos = (rockWorld * vec4(transformed, 1.0)).xyz;
      vRockNormal = mat3(rockWorld) * objectNormal;
      `,
    );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nuniform sampler2D uBands;\nuniform sampler2D uRelief;\nvarying vec3 vRockPos;\nvarying vec3 vRockNormal;\n${ROCK_NOISE_GLSL}\n${shader.fragmentShader}`.replace(
      "#include <color_fragment>",
      /* glsl */ `
      #include <color_fragment>
      vec3 rockBump;
      {
        vec3 p = vRockPos;
        vec3 n = normalize(vRockNormal);
        float broad = rockNoise(p * 0.16);
        float fine = rockNoise(p * vec3(0.9, 1.4, 0.9));
        float away = distance(cameraPosition, p);
        float closeUp = 1.0 - smoothstep(45.0, 130.0, away);
        // 옆면 두 방향과 윗면에서 같은 타일을 입혀 어느 벽에서도 늘어나지 않는다.
        vec3 w = pow(abs(n), vec3(5.0));
        w /= w.x + w.y + w.z;
        // 높이 결을 세 방향에 맞춰 두고 굵은 암반의 굽이를 따라 가는 결도 휜다.
        vec3 grain = p * vec3(0.289, 0.337, 0.289);
        grain.y += (broad - 0.5) * 0.25;
        vec3 sx = texture2D(uRelief, grain.zy + vec2(0.37, 0.0)).xyz;
        vec3 sz = texture2D(uRelief, grain.xy).xyz;
        vec3 sy = texture2D(uRelief, grain.xz + 0.19).xyz;
        float height = sx.z * w.x + sz.z * w.z + sy.z * w.y;
        vec2 bx = sx.xy * 2.0 - 1.0;
        vec2 bz = sz.xy * 2.0 - 1.0;
        vec2 by = sy.xy * 2.0 - 1.0;
        rockBump = (vec3(0.0, bx.y, bx.x) * w.x + vec3(bz.x, bz.y, 0.0) * w.z + vec3(by.x, 0.0, by.y) * w.y * 0.6) * closeUp;

        float y = p.y + (broad - 0.5) * 0.9 + (fine - 0.5) * 0.16 + (height - 0.5) * 0.14 * closeUp;
        vec3 rock = texture2D(uBands, vec2((y - ${BANDS_FROM.toFixed(1)}) / ${BANDS_SPAN.toFixed(1)}, 0.5)).rgb;
        float wall = 1.0 - smoothstep(0.5, 0.85, abs(n.y));
        // 물이 흘러내린 검붉은 자국.
        float streak = rockNoise(vec3(p.x * 0.75, p.y * 0.06, p.z * 0.75));
        rock *= mix(1.0, 0.78 + 0.42 * smoothstep(0.2, 0.75, streak), wall);
        rock *= 0.92 + 0.16 * fine;
        // 틈은 어둡고 닳은 면은 밝다.
        rock *= mix(1.0, 0.42 + 0.92 * smoothstep(0.0, 0.8, height), 0.35 + 0.65 * closeUp);
        float up = smoothstep(0.62, 0.9, n.y);
        rock = mix(rock, ${glsl(0xdb8f4a)} * (0.76 + 0.16 * fine + 0.18 * height), up * 0.78);
        // 달빛이 그늘진 벽을 새까맣게 묻지 않도록 자줏빛으로 살짝 띄운다. 윗면은 이어진 땅과 같은 밝기로 둔다.
        rock = mix(rock, rock * vec3(0.95, 1.05, 1.5) + vec3(0.035, 0.03, 0.085), uNight * (1.0 - up));
        // 초원 땅에 걸리는 밤 색(terrainNightTint)을 따라간다. 이어진 붉은 흙보다 잿빛으로 뜨지 않게 따뜻한 쪽으로 맞춘다.
        rock *= mix(vec3(1.0), vec3(0.50, 0.37, 0.33), uNight * up);
        if (uSnow > 0.005) {
          float drift = sin(p.x * 0.5 + cos(p.z * 0.43) * 1.5) * 0.5 + 0.5;
          // 눈은 턱과 윗면에만 앉는다. 벽의 굴곡까지 희게 하면 허공에 뜬 조각처럼 보인다.
          float cover = smoothstep(0.64, 0.86, n.y + (drift - 0.5) * 0.14 + (fine - 0.5) * 0.1) * uSnow * 0.92;
          rock = mix(rock, mix(vec3(0.94, 0.97, 1.0), vec3(0.71, 0.82, 0.97), uNight), cover);
          rockBump *= 1.0 - cover * 0.8;
        }
        diffuseColor.rgb *= rock;
      }
      `,
    ).replace(
      "#include <normal_fragment_maps>",
      /* glsl */ `
      #include <normal_fragment_maps>
      normal = normalize(normal + mat3(viewMatrix) * rockBump * 0.95);
      `,
    );
  };
  return {
    material,
    dispose() {
      bands.dispose();
      relief.dispose();
    },
  };
}
