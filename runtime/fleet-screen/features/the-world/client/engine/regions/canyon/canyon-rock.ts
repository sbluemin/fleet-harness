import { BufferAttribute, BufferGeometry, Color, MeshStandardMaterial } from "three";
import type { RegionSharedUniforms } from "../region-contract.js";
import type { CanyonButte, CanyonProp } from "./canyon-layout.js";
import { ARCH, BUTTES, BUTTRESSES, DEBRIS, FALLS_PILLAR, ISLANDS, MOUTH_PILLARS, SMALL_ISLANDS, TALUS_ROCKS, coordRandom } from "./canyon-layout.js";
import {
  GORGE_MOUTH_X,
  GORGE_TIP_S,
  PLATEAU_Y,
  RAMP_END_Z,
  TIERS,
  TRAIL_OUTER,
  TRAIL_START_S,
  TRAIL_STOP_S,
  WALL_RUN,
  gorgePoint,
  mesaCollapse,
  mesaRadius,
  rampPoint,
  tierRadius,
  trailInner,
} from "./canyon-shape.js";

type GroundHeight = (x: number, z: number) => number;
interface Point {
  readonly x: number;
  readonly z: number;
}

const LAYER = 2.6;
const smoothUnit = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** 단단한 층은 튀어나오고 무른 층은 들어간다(0..1). 층 높이는 협곡 전체에서 같다. */
function ledge(y: number): number {
  const k = y / LAYER;
  const i = Math.floor(k);
  const f = k - i;
  const here = coordRandom(i, 17);
  return here + (coordRandom(i + 1, 17) - here) * smoothUnit((f - 0.72) / 0.28);
}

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

function addTiers(mesh: RockMesh, ground: GroundHeight, step: number, rows: number, proud: number): void {
  for (const tier of TIERS) {
    const line: Point[] = [];
    for (let i = 0; i <= 96; i += 1) {
      const a = (i / 96) * Math.PI * 2;
      const r = tierRadius(tier, a) + MID;
      line.push({ x: tier.x + Math.cos(a) * r, z: tier.z + Math.sin(a) * r });
    }
    // 절벽에 기댄 쪽에서 절벽 높이까지 솟지 않게 단 높이로 막는다.
    addCliff(mesh, line, ground, step, rows, proud, false, tier.top + 0.1);
  }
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

/**
 * 꺾은선을 따라 바위 면을 세운다. 땅 메쉬는 격자가 거칠어 벽 앞으로 비어져 나오므로 바위를 그만큼 앞에 둔다.
 * `proud`를 줄이면 같은 자리의 근경 바위 뒤에 숨는다.
 */
function addCliff(mesh: RockMesh, line: readonly Point[], ground: GroundHeight, step: number, rows: number, proud: number, slumps = false, highest = Infinity): void {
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
  const first = mesh.next();
  const columns = count;
  const data = points.map((p, i) => {
    const n = normals[i]!;
    const top = Math.min(highest, ground(p.x - n.x * 1.9, p.z - n.z * 1.9));
    const foot = ground(p.x + n.x * 2.6, p.z + n.z * 2.6);
    // 무너진 비탈에는 벽을 세우지 않는다. 다른 바위 단에 묻힌 자리는 높이 차가 없어 스스로 사라진다.
    const standing = 1 - smoothUnit((mesaCollapse(Math.atan2(p.z, p.x)) - 0.15) / 0.5);
    const steep = smoothUnit((top - foot - 0.6) / 1.8);
    return { p, n, top, foot, rise: slumps ? steep * standing : steep };
  });
  for (let r = 0; r < rows + 3; r += 1) {
    for (const { p, n, top, foot, rise } of data) {
      const cap = r - rows;
      let off: number;
      let y: number;
      let shade = 1.06;
      if (cap < 0) {
        const v = r / (rows - 1);
        y = foot - 0.9 + (top + 0.08 - foot + 0.9) * v;
        const bulge = Math.sin(p.x * 0.52 + Math.sin(p.z * 0.37) * 1.4) * Math.cos(p.z * 0.47 + y * 0.09);
        const crevice = Math.max(0, 1 - Math.abs(Math.sin(p.x * 0.31 + p.z * 0.27 + Math.sin(p.x * 0.13) * 2 + y * 0.03)) * 5);
        // 턱은 군데군데 무너져 이어지지 않는다.
        const crumble = 0.35 + 0.65 * smoothUnit(coordRandom(Math.round(p.x / 3.1), Math.round(p.z / 3.1), Math.floor(y / LAYER)) * 1.6 - 0.2);
        const step = ledge(y) * crumble;
        const relief = (step * 0.95 + bulge * 0.3 - crevice * 0.55) * (1 - 0.5 * v) * smoothUnit(v * 7);
        // 세로로 쪼개진 바위판: 판마다 나온 정도가 다르고, 판 사이는 어두운 틈이다.
        const slab = (p.x * n.z - p.z * n.x) * 0.24 + Math.sin(y * 0.21 + p.x * 0.05) * 0.3;
        const inSlab = slab - Math.floor(slab);
        const seam = 1 - smoothUnit(Math.min(inSlab, 1 - inSlab) * 7);
        const block = coordRandom(Math.floor(slab), Math.floor(y / (LAYER * 2.1)), 19);
        const body = smoothUnit(v * 5) * smoothUnit((1 - v) * 6);
        off = 0.5 + 1.6 * (1 - v) + 1.1 * (1 - v) ** 6 + relief + (block * 1.8 * (1 - seam) - seam * 0.35) * body - proud;
        shade = (0.74 + 0.32 * smoothUnit(v * 1.6)) * (0.88 + step * 0.17) * (1 - crevice * 0.34) * (1 - seam * body * 0.55) * (0.94 + block * 0.12);
      } else {
        off = [-0.4, -1.7, -3.1][cap]! - proud * 0.4;
        // 원경 바위는 근경 바위 위로 비어져 나오지 않게 낮춘다.
        y = (cap === 2 ? top - 0.7 : top + (cap === 0 ? 0.14 : 0.07)) - proud * 0.35;
      }
      off *= rise;
      // 벽이 사라지는 끝에서는 땅속으로 잦아든다.
      mesh.vertex(p.x + n.x * off, y - (1 - rise) * 1.4, p.z + n.z * off, shade);
    }
  }
  // 바깥(낮은 쪽)을 앞면으로 둔다. 벽이 낮은 끝에서는 방향이 불확실해 전체를 더해 정한다.
  let cross = 0;
  for (let i = 1; i < count; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    cross += (b.x - a.x) * normals[i]!.z - (b.z - a.z) * normals[i]!.x;
  }
  mesh.grid(first, rows + 3, columns, cross < 0, (c) => data[c]!.rise < 0.02 && data[c + 1]!.rise < 0.02);
}

/** 변마다 거리가 다른 다각형. 모서리가 각지게 남는다. */
function facet(angle: number, seed: number): number {
  const sides = 6 + (seed % 2);
  let best = 1.3;
  for (let i = 0; i < sides; i += 1) {
    const normal = ((i + coordRandom(i, seed, 31) * 0.55) / sides) * Math.PI * 2;
    const facing = Math.cos(angle - normal);
    if (facing > 0.2) best = Math.min(best, (0.84 + coordRandom(i, seed, 32) * 0.14) / facing);
  }
  return best;
}

/** 단마다 물러나는 각진 바위기둥. 단 사이 정점을 나눠 턱이 또렷하게 꺾인다. */
function addButte(mesh: RockMesh, butte: CanyonButte, columns: number, steps: number): void {
  const { seed } = butte;
  const height = butte.top + 1;
  const breaks = [0];
  for (let i = 1; i < steps; i += 1) breaks.push((i + (coordRandom(i, seed, 41) - 0.5) * 0.7) / steps);
  breaks.push(1);
  // 위 단은 아래 단보다 늘 좁다. 넓어지면 빈 밑면이 드러난다.
  const widths: number[] = [1];
  for (let i = 1; i < steps; i += 1) {
    const share = 0.4 + coordRandom(i, seed, 42) * 1.2;
    widths.push(widths[i - 1]! - (butte.taper / (steps - 1)) * share);
  }
  const ring = (y: number, scale: number, step: number, shade: number): void => {
    for (let c = 0; c <= columns; c += 1) {
      const a = (c / columns) * Math.PI * 2;
      const chip = 1 + (coordRandom(c % columns, step, seed) - 0.5) * 0.07;
      const radius = butte.r * facet(a, seed) * scale * chip;
      const sag = scale > 0 ? (coordRandom(c % columns, step, seed + 9) - 0.5) * 0.7 : 0;
      mesh.vertex(butte.x + Math.cos(a) * radius, y + (y > 0 ? sag : 0), butte.z + Math.sin(a) * radius, shade);
    }
  };
  for (let i = 0; i < steps; i += 1) {
    const y0 = -1 + height * breaks[i]!;
    const y1 = -1 + height * breaks[i + 1]!;
    const scale = widths[i]!;
    const first = mesh.next();
    ring(y0 - 0.4, scale * 0.97, i + 20, 0.72 + i * 0.03);
    ring(y0 + (y1 - y0) * 0.72, scale * 0.95, i, 0.92 + i * 0.02);
    ring(y1, scale, i + 40, 1.02);
    mesh.grid(first, 3, columns + 1, true);
    const shelf = mesh.next();
    ring(y1, scale, i + 40, 1.06);
    ring(y1 + 0.35, i === steps - 1 ? 0 : scale * 0.72, i + 60, 1);
    mesh.grid(shelf, 2, columns + 1, true);
  }
}

/** 깎여 남은 돌문. 면마다 정점을 따로 둬 모서리가 각지게 보인다. */
function addArch(mesh: RockMesh, along: number, around: number): void {
  const dx = ARCH.bx - ARCH.ax;
  const dz = ARCH.bz - ARCH.az;
  const span = Math.hypot(dx, dz);
  const ux = dx / span;
  const uz = dz / span;
  const point = (i: number, c: number): readonly [number, number, number, number] => {
    const a = (i / along) * Math.PI;
    const crown = Math.sin(a);
    const cy = PLATEAU_Y - 1.2 + crown ** 0.72 * ARCH.height;
    // 한쪽 다리가 더 굵고 마디마다 굵기가 다르다.
    const waist = (ARCH.foot + (ARCH.crown - ARCH.foot) * crown ** 0.8) * (1 + Math.cos(a) * 0.14);
    const radius = waist * (0.86 + coordRandom(Math.floor(i / 2), 3, 61) * 0.3);
    const b = ((c % around) / around) * Math.PI * 2 + 0.4;
    const out = Math.cos(b) * radius * (0.9 + 0.2 * coordRandom(i, c % around, 51));
    const across = Math.sin(b) * radius * 0.92;
    const h = -Math.cos(a) * (span / 2 + out);
    return [
      (ARCH.ax + ARCH.bx) / 2 + ux * h - uz * across,
      cy + crown * out,
      (ARCH.az + ARCH.bz) / 2 + uz * h + ux * across,
      0.88 + 0.16 * crown,
    ];
  };
  for (let i = 0; i < along; i += 1) {
    for (let c = 0; c < around; c += 1) {
      const first = mesh.next();
      for (const [di, dc] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) mesh.vertex(...point(i + di, c + dc));
      mesh.grid(first, 2, 2, false);
    }
  }
}

/** 둥글게 닳은 바위 하나. */
function addBoulder(mesh: RockMesh, rock: CanyonProp, y: number): void {
  const columns = 9;
  const rows = 6;
  const first = mesh.next();
  for (let r = 0; r <= rows; r += 1) {
    const p = (r / rows) * Math.PI;
    for (let c = 0; c <= columns; c += 1) {
      const a = (c / columns) * Math.PI * 2;
      const wobble = facet(a, Math.floor(rock.turn * 7)) * (1 + Math.sin(a * 2 + rock.turn + p) * 0.12);
      const radius = rock.size * 1.25 * wobble;
      mesh.vertex(
        rock.x + Math.cos(a + rock.turn) * Math.sin(p) * radius,
        y + 0.25 * rock.size - Math.cos(p) * rock.size * 0.95,
        rock.z + Math.sin(a + rock.turn) * Math.sin(p) * radius,
        0.82 + 0.24 * (r / rows),
      );
    }
  }
  mesh.grid(first, rows + 1, columns + 1, true);
}

export function buildFarRockGeometry(ground: GroundHeight): BufferGeometry {
  const mesh = new RockMesh();
  addCliff(mesh, outerCliffLine(), ground, 7.5, 4, 0.9, true);
  addTiers(mesh, ground, 8.5, 3, 0.9);
  for (const butte of BUTTES) addButte(mesh, butte, 19, 6);
  for (const island of ISLANDS) addButte(mesh, island, 12, 3);
  addArch(mesh, 22, 8);
  return mesh.build();
}

export function buildNearRockGeometries(
  ground: GroundHeight,
  boulders: readonly CanyonProp[],
  waterRocks: readonly CanyonProp[],
): readonly BufferGeometry[] {
  const outer = new RockMesh();
  addCliff(outer, outerCliffLine(), ground, 0.9, 20, 0, true);
  addTiers(outer, ground, 1, 14, 0);
  for (const rock of BUTTRESSES) addButte(outer, rock, 12, 4);
  for (const island of SMALL_ISLANDS) addButte(outer, island, 14, 3);
  for (const rock of [...DEBRIS, ...TALUS_ROCKS]) addBoulder(outer, rock, ground(rock.x, rock.z));
  const gorge = new RockMesh();
  addCliff(gorge, gorgeWallLine(), ground, 1, 22, 0);
  addCliff(gorge, trailWallLine(), ground, 1, 14, 0);
  addButte(gorge, FALLS_PILLAR, 24, 6);
  for (const pillar of MOUTH_PILLARS) addButte(gorge, pillar, 24, 6);
  for (const rock of waterRocks) addBoulder(gorge, rock, 0);
  for (const rock of boulders) addBoulder(gorge, rock, ground(rock.x, rock.z));
  return [outer.build(), gorge.build()];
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
vec3 rockLayer(float layer) {
  float h = rockHash(vec3(layer, 1.0, 7.0));
  vec3 c = mix(${glsl(0xc63d1f)}, ${glsl(0xe85c2a)}, smoothstep(0.1, 0.45, h));
  return mix(c, ${glsl(0xfb8a42)}, smoothstep(0.55, 0.95, h));
}
`;

/** 붉은 층리 바위. 층은 월드 높이로 정해 절벽·바위기둥·돌문이 같은 결로 이어진다. */
export function createRockMaterial(uniforms: RegionSharedUniforms): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.92, metalness: 0 });
  material.customProgramCacheKey = () => "the-world-canyon-rock-v3";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = uniforms.uNight;
    shader.uniforms["uSnow"] = uniforms.uSnow;
    shader.vertexShader = `varying vec3 vRockPos;\nvarying float vRockUp;\n${shader.vertexShader}`.replace(
      "#include <begin_vertex>",
      /* glsl */ `
      #include <begin_vertex>
      vRockPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
      vRockUp = normalize(mat3(modelMatrix) * objectNormal).y;
      `,
    );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vRockPos;\nvarying float vRockUp;\n${ROCK_NOISE_GLSL}\n${shader.fragmentShader}`.replace(
      "#include <color_fragment>",
      /* glsl */ `
      #include <color_fragment>
      {
        vec3 p = vRockPos;
        float broad = rockNoise(p * 0.16);
        float fine = rockNoise(p * vec3(0.9, 1.4, 0.9));
        // 가까이에서만 보이는 촘촘한 결. 멀면 아른거리지 않게 사라진다.
        float away = distance(cameraPosition, p);
        float closeUp = 1.0 - smoothstep(34.0, 95.0, away);
        float grain = rockNoise(p * vec3(3.1, 5.0, 3.1));
        float grit = rockNoise(p * vec3(9.0, 13.0, 9.0) + 5.0);
        float y = p.y + sin(p.x * 0.11 + sin(p.z * 0.07) * 1.7) * 0.6 + (broad - 0.5) * 2.4 + (fine - 0.5) * 0.5 + (grain - 0.5) * 0.22 * closeUp;
        // 두께가 고르지 않은 층: 높이를 비틀어 어떤 층은 두껍고 어떤 층은 얇다.
        float k = y * 0.42 + sin(y * 0.83) * 0.42 + sin(y * 0.31 + 1.7) * 0.7;
        float layer = floor(k);
        float edge = smoothstep(0.0, 0.10 + 0.32 * rockHash(vec3(layer, 3.0, 1.0)), fract(k));
        vec3 rock = mix(rockLayer(layer - 1.0), rockLayer(layer), edge);
        // 층이 군데군데 옅어지고 끊긴다.
        rock = mix(rock, ${glsl(0xe8602c)}, smoothstep(0.42, 0.78, rockNoise(vec3(p.x * 0.13, layer * 1.7, p.z * 0.13))) * 0.72);
        float pale = step(0.74, rockHash(vec3(layer, 9.0, 4.0))) * smoothstep(0.50, 0.56, rockNoise(vec3(p.x * 0.19, layer * 2.3, p.z * 0.19) + 7.0) + (fine - 0.5) * 0.16 + (grain - 0.5) * 0.08);
        rock = mix(rock, ${glsl(0xf7ae6a)}, pale * edge * 0.58);
        float wall = 1.0 - smoothstep(0.5, 0.85, abs(vRockUp));
        // 물이 흘러내린 자국과 세로로 갈라진 틈.
        float streak = rockNoise(vec3(p.x * 0.8, p.y * 0.07, p.z * 0.8));
        rock *= mix(1.0, 0.84 + 0.4 * streak, wall);
        float split = abs(rockNoise(vec3(p.x * 0.55, p.y * 0.10, p.z * 0.55) + 21.0) - 0.5);
        float crack = (1.0 - smoothstep(0.006, 0.030, split)) * smoothstep(0.46, 0.62, rockNoise(p * vec3(0.21, 0.27, 0.21) + 3.0)) * wall;
        rock *= 1.0 - crack * 0.52;
        rock *= 0.88 + 0.24 * fine;
        // 얇은 퇴적 줄, 잔금, 모래알.
        float bed = abs(fract(y * 1.9 + sin(p.x * 0.4 + p.z * 0.33) * 0.35) - 0.5);
        float seam = (1.0 - smoothstep(0.02, 0.10, bed)) * smoothstep(0.35, 0.6, rockNoise(p * vec3(0.7, 2.0, 0.7) + 11.0));
        float chip = 1.0 - smoothstep(0.012, 0.05, abs(rockNoise(p * vec3(1.6, 0.6, 1.6) + 31.0) - 0.5));
        chip *= smoothstep(0.5, 0.64, rockNoise(p * vec3(0.6, 0.8, 0.6) + 17.0));
        rock *= 1.0 - closeUp * wall * (seam * 0.24 + chip * 0.30);
        rock *= 1.0 + closeUp * ((grain - 0.5) * 0.26 + (grit - 0.5) * 0.26 * (1.0 - smoothstep(12.0, 40.0, away)));
        float up = smoothstep(0.62, 0.9, vRockUp);
        rock = mix(rock, ${glsl(0xe0854a)} * (0.86 + 0.28 * fine), up * 0.72);
        // 달빛이 그늘진 벽을 새까맣게 묻지 않도록 자줏빛으로 살짝 띄운다. 윗면은 이어진 땅과 같은 밝기로 둔다.
        rock = mix(rock, rock * vec3(0.95, 1.05, 1.5) + vec3(0.035, 0.03, 0.085), uNight * (1.0 - up));
        // 초원 땅에 걸리는 밤 색(terrainNightTint)을 따라간다. 바위가 어두운 바탕이라 조금 덜 건다.
        rock *= mix(vec3(1.0), ${glsl(0x6d8ab8)}, uNight * up * 0.86);
        if (uSnow > 0.005) {
          float drift = sin(p.x * 0.5 + cos(p.z * 0.43) * 1.5) * 0.5 + 0.5;
          // 눈은 턱과 윗면에만 앉는다. 벽의 굴곡까지 희게 하면 허공에 뜬 조각처럼 보인다.
          float cover = smoothstep(0.64, 0.86, vRockUp + (drift - 0.5) * 0.14 + (fine - 0.5) * 0.1) * uSnow * 0.92;
          rock = mix(rock, mix(vec3(0.94, 0.97, 1.0), vec3(0.71, 0.82, 0.97), uNight), cover);
        }
        diffuseColor.rgb *= rock;
      }
      `,
    );
  };
  return material;
}
