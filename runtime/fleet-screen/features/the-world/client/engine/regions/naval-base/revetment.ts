import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, type MeshStandardMaterial } from "three";
import { navalGroundHeight } from "./ground.js";
import { NAVAL_BASE_LAYOUT as base, NAVAL_COAST } from "./layout.js";
import type { NavalMaterials } from "./materials.js";

const { center, pier, slipway } = base;
type Vertex = readonly [x: number, y: number, z: number];
type Face = (a: Vertex, b: Vertex, c: Vertex, d: Vertex, tint?: number) => void;
/** 도로 묶음의 정점 알파. 한 재질이 포석·페인트·배수 덮개·쇠를 나눠 칠한다. */
const LANE = 1, GRATE = 0.75, IRON = 0.5, PAINT = 0;
/** `u`는 통로 중심에서 잰 거리(m)의 시작 값이다. 바퀴 자국과 덮개 틀이 이 값을 쓴다. */
type Stripe = (x: number, z: number, w: number, h: number, color: number, finish: number, u: number, lift?: number) => void;

/** 구역이 늘어도 석재·포장·테두리당 한 묶음. 각 면의 UV를 월드 좌표에 맞춘다. */
function faces(parent: Group, material: MeshStandardMaterial, build: (face: Face) => void): void {
  const positions: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  const colors: number[] = [];
  const color = new Color();
  const paving = material.name === "paving";
  build((a, b, c, d, tint) => {
    const offset = positions.length / 3;
    const alongX = a[2] === b[2] && b[2] === c[2];
    const alongZ = a[0] === b[0] && b[0] === c[0];
    const midZ = (a[2] + c[2]) * 0.5;
    const yard = Math.abs(midZ) >= 130;
    const service = Math.abs(midZ) > 100;
    const crosswise = yard || midZ > 26;
    const tile = yard ? 5.8 : crosswise ? 3.2 : 4;
    if (paving) color.setHex(tint ?? (yard ? 0xc1cace : service ? 0xd6d3c9 : 0xffffff));
    for (const [x, y, z] of [a, b, c, d]) {
      positions.push(x - center.x, y, z - center.z);
      if (paving) {
        colors.push(color.r, color.g, color.b);
        uv.push((crosswise ? z : x) / tile, (crosswise ? x : -z) / tile);
      } else {
        uv.push((alongZ ? z : x) / 4, (alongX || alongZ ? y : -z) / 4);
      }
    }
    indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  if (paving) {
    material.vertexColors = true;
    geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  }
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  parent.add(mesh);
}

function weatheredStone(material: MeshStandardMaterial): MeshStandardMaterial {
  const stone = material.clone();
  stone.side = DoubleSide;
  stone.onBeforeCompile = (shader, renderer) => {
    material.onBeforeCompile(shader, renderer);
    shader.vertexShader = "varying vec3 vQuay;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\nvQuay = position;",
    );
    shader.fragmentShader = "varying vec3 vQuay;\n" + shader.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      float along = vQuay.x + vQuay.z;
      float wet = vQuay.y + 0.09 * sin(along * 2.1) + 0.04 * sin(along * 7.0);
      float moss = (1.0 - smoothstep(0.12, 0.54, wet)) * (0.76 + 0.22 * sin(along * 0.58));
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.27, 0.46, 0.32), moss);
      diffuseColor.rgb *= 0.68 + 0.32 * smoothstep(-0.25, 0.26, wet);`,
    );
  };
  return stone;
}

function cuts(start: number, end: number, values: number[]): number[] {
  const list = [start, ...values.filter(v => v > start && v < end), end];
  return [...new Set(list)].sort((a, b) => a - b);
}

// 접합부와 경사로 양끝을 격자 꼭짓점으로 고정한다.
const slopeEnds = [-336, -288, -121, -103, -78, 34, slipway.lowZ0, slipway.lowZ1, 86, 90, 102, 288, 336];

function pad(face: Face, x0: number, x1: number, z0: number, z1: number, level?: number): void {
  const xs = cuts(x0, x1, [374, 387, 390, 394, 397]);
  const zs = cuts(z0, z1, slopeEnds);
  const vertex = (x: number, z: number): Vertex => [x, (level ?? navalGroundHeight(x, z)) + 0.018, z];
  for (let i = 1; i < xs.length; i++) {
    for (let j = 1; j < zs.length; j++) {
      const a = xs[i - 1]!, b = xs[i]!, c = zs[j - 1]!, d = zs[j]!;
      // 두 경사의 곱은 평면이 아니다. 대각선 중점의 최대 오차가 6mm 이내가 되도록 나눈다.
      const twist = vertex(a, c)[1] + vertex(b, d)[1] - vertex(a, d)[1] - vertex(b, c)[1];
      const n = Math.max(1, Math.ceil(Math.sqrt(Math.abs(twist) / (4 * 0.006))));
      for (let u = 0; u < n; u++) {
        const left = a + (b - a) * u / n, right = a + (b - a) * (u + 1) / n;
        for (let v = 0; v < n; v++) {
          const near = c + (d - c) * v / n, far = c + (d - c) * (v + 1) / n;
          face(vertex(left, near), vertex(left, far), vertex(right, far), vertex(right, near));
        }
      }
    }
  }
}

/** 수면과 맞닿은 세로면과 돌출된 상부 몰딩. 해안은 모든 거리에서 같은 윤곽이다. */
function seawall(face: Face, x0: number, z0: number, x1: number, z1: number, level?: number): void {
  const length = Math.hypot(x1 - x0, z1 - z0);
  if (!length) return;
  // 포장이 꺾이는 곳에서 수직면도 함께 꺾어 틈을 막는다.
  if (z0 !== z1 && level === undefined) {
    const split = slopeEnds.find(z => z > Math.min(z0, z1) && z < Math.max(z0, z1));
    if (split !== undefined) {
      seawall(face, x0, z0, x0, split);
      seawall(face, x0, split, x1, z1);
      return;
    }
  }
  const nx = (z1 - z0) / length, nz = (x0 - x1) / length;
  const count = Math.ceil(length / 2);
  function vertex(i: number, drop: number, ledge: number): Vertex {
    const x = x0 + (x1 - x0) * i / count, z = z0 + (z1 - z0) * i / count;
    return [x + nx * ledge, (level ?? navalGroundHeight(x, z)) + 0.018 - drop, z + nz * ledge];
  }
  for (let i = 0; i < count; i++) {
    const j = i + 1;
    face(vertex(i, 0.28, 0), vertex(j, 0.28, 0), vertex(j, 14, 0), vertex(i, 14, 0));
    face(vertex(i, 0.28, 0), vertex(i, 0.19, 0.11), vertex(j, 0.19, 0.11), vertex(j, 0.28, 0));
    face(vertex(i, 0.19, 0.11), vertex(i, 0.05, 0.11), vertex(j, 0.05, 0.11), vertex(j, 0.19, 0.11));
    face(vertex(i, 0.05, 0.11), vertex(i, 0, 0), vertex(j, 0, 0), vertex(j, 0.05, 0.11));
  }
}

/** 신호 요새 서쪽의 10m 경사를 밟음판으로 덮는다. 이동은 동일한 경사에서 연속으로 처리한다. */
function stairs(face: Face): void {
  const count = 36;
  for (let i = 0; i < count; i++) {
    const x = 387 + 10 * i / count, end = 387 + 10 * (i + 1) / count;
    const y = navalGroundHeight(end, -86) + 0.022;
    const bottom = navalGroundHeight(x, -86) + 0.016;
    face([x, y, -94], [x, y, -82], [end, y, -82], [end, y, -94]);
    face([x, bottom, -94], [x, bottom, -82], [x, y, -82], [x, y, -94]);
    for (const z of [-94, -82]) {
      face([x, bottom, z], [x, y, z], [end, y, z], [end, y - 0.006, z]);
    }
  }
}

/** 별채를 감싼 단의 옹벽과, 경사 위로 뜨는 별채 받침 밑단. */
function signalFooting(face: Face): void {
  const { signalStairs: s, signalTerrace: t, quays } = base;
  const top = quays.signal.y;
  seawall(face, t.x1, t.z0, t.x1, t.z1, top);
  seawall(face, t.x1, t.z1, s.x1, t.z1, top);
  seawall(face, t.x0, t.z1, t.x0, t.houseZ, top);
  // 모델 받침은 세 단이다. 각 단의 밑을 조금 물려 겹치고 땅속까지 내린다.
  const west = 399.78, east = 411.22;
  for (const [z0, z1, y] of [[-72.56, t.houseZ, 4.1], [-75.28, -72.51, 5.52], [-77.97, -75.23, 6.94]] as const) {
    const bottom = navalGroundHeight(west, z1) - 0.3;
    face([west, bottom, z1], [east, bottom, z1], [east, y, z1], [west, y, z1]);
    for (const x of [west, east]) face([x, bottom, z0], [x, bottom, z1], [x, y, z1], [x, y, z0]);
  }
}

const lanes = [
  [404, -250, -130], [381, -65, 26], [404, 130, 250],
  [430, -286, -250], [430, 250, 286],
] as const;

/** 차량 통로·배수 홈·계류 위치·조선소 레일. 포석 통로와 그 위의 도색을 한 번에 그린다. */
function apron(stripe: Stripe): void {
  const paint = 0xffb43c, drain = 0x505e68;
  for (const [x, start, end] of lanes) {
    const span = end - start;
    stripe(x - 3.65, start, 7.3, span, 0xffffff, LANE, -3.65, 0.024);
    for (const side of [-1, 1]) {
      stripe(x + side * 3.15 - 0.08, start, 0.16, span, 0xfff6e0, PAINT, side * 3.15 - 0.08);
      stripe(x + side * 3.79 - 0.14, start, 0.28, span, drain, GRATE, 3.65);
    }
    for (let z: number = start + 1; z < end - 3; z += 6) {
      stripe(x - 0.09, z, 0.18, 2.8, paint, PAINT, -0.09);
    }
  }
  for (const x of [base.shipyard.x - 6, base.shipyard.x + 6]) {
    stripe(x - 0.39, -186, 0.78, 52, drain, IRON, 0);
    stripe(x - 0.11, -186, 0.22, 52, 0xd9dfde, IRON, 0, 0.045);
    for (let z = -185; z < -134; z += 1.6) stripe(x - 0.52, z, 1.04, 0.18, 0x695946, IRON, 0, 0.04);
  }
  for (const q of NAVAL_COAST) {
    if (q.z0 < 130 && q.z1 > -130) continue;
    const start = Math.max(q.z0, -287), end = Math.min(q.z1, 287);
    if (start >= end) continue;
    stripe(q.x1 - 1.8, start, 0.25, end - start, drain, GRATE, 3.65);
    for (let z = start + 1; z < end - 2; z += 3) {
      stripe(q.x1 - 1.35, z, 0.84, 1.65, paint, PAINT, 0);
    }
  }
  for (const z of [-236, 235]) {
    for (let x = 396; x < 455; x += 2) stripe(x, z, 1.3, 0.8, paint, PAINT, 0);
  }
}

/** 통로 재질. 벗겨진 도색 아래로 같은 자리의 포석이 드러나고, 바퀴가 지나는 두 줄은 닳아 매끈하다. */
function roadway(material: MeshStandardMaterial): MeshStandardMaterial {
  const road = material.clone();
  road.vertexColors = true;
  road.onBeforeCompile = (shader, renderer) => {
    material.onBeforeCompile(shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <color_fragment>", "")
      .replace("#include <normal_fragment_maps>", /* glsl */ `#include <normal_fragment_maps>
        if (vColor.a > 0.4 && vColor.a < 0.9) normal = normalize(vNormal);`)
      .replace("#include <emissivemap_fragment>", /* glsl */ `#include <emissivemap_fragment>
      {
        float across = vMapUv.x * 4.0;
        float crown = smoothstep(0.70, 0.86, texelRoughness.r);
        float scuff = navalNoise(vNaval * vec3(2.3, 1.0, 1.1)) * 0.6 + navalNoise(vNaval * vec3(9.0, 1.0, 6.0)) * 0.4;
        if (vColor.a > 0.9 || vColor.a < 0.4) {
          float wheel = 1.0 - smoothstep(0.25, 0.75, abs(abs(across) - 1.45));
          float gutter = smoothstep(2.7, 3.6, abs(across));
          diffuseColor.rgb *= 1.0 - wheel * (0.10 + 0.22 * scuff);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.66, 0.68, 0.56), gutter * scuff * 1.3);
          roughnessFactor -= wheel * crown * 0.16;
        }
        if (vColor.a < 0.4) {
          float grain = dot(diffuseColor.rgb, vec3(0.333));
          float cover = smoothstep(0.24, 0.40, scuff) * mix(0.42, 1.0, crown);
          diffuseColor.rgb = mix(diffuseColor.rgb, vColor.rgb * (0.66 + 1.1 * grain), cover * 0.94);
          roughnessFactor = mix(roughnessFactor, 0.62, cover);
        } else if (vColor.a < 0.6) {
          diffuseColor.rgb = vColor.rgb * (0.72 + 0.5 * scuff);
          roughnessFactor = 0.5;
        } else if (vColor.a < 0.9) {
          // 가로 살과 틀. 멀리서는 살이 뭉개져 평균 밝기가 된다.
          float run = vNaval.z / 0.11;
          float soft = max(fwidth(run), 0.06);
          float bar = smoothstep(0.24 - soft, 0.24 + soft, abs(fract(run) - 0.5));
          bar = mix(bar, 0.5, smoothstep(0.35, 0.8, soft));
          float side = min(across - 3.65, 3.92 - across);
          bar = max(bar, 1.0 - smoothstep(0.035, 0.05, side));
          diffuseColor.rgb = mix(vec3(0.018, 0.022, 0.026), vec3(0.17, 0.19, 0.205) * (0.7 + 0.6 * scuff), bar);
          roughnessFactor = 0.55;
        }
      }`);
  };
  return road;
}

function buildRoad(parent: Group, material: MeshStandardMaterial): void {
  const positions: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = [];
  const color = new Color();
  apron((x, z, w, h, hex, finish, u, lift = 0.033) => {
    const offset = positions.length / 3;
    const y = navalGroundHeight(x, z) + lift;
    color.setHex(hex);
    for (const [dx, dz] of [[0, 0], [0, h], [w, h], [w, 0]] as const) {
      positions.push(x + dx - center.x, y, z + dz - center.z);
      uv.push((u + dx) / 4, (z + dz) / 4);
      colors.push(color.r, color.g, color.b, finish);
    }
    indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, roadway(material));
  mesh.receiveShadow = true;
  parent.add(mesh);
}

/** 통로와 광장 포장을 가르는 낮은 경계석. 발에 걸리지 않는 높이라 이동 판정은 그대로다. */
function kerbs(face: Face): void {
  for (const [x, start, end] of lanes) {
    const count = Math.round((end - start) / 1.3), step = (end - start) / count;
    for (let i = 0; i < count; i++) {
      const a = start + i * step, b = a + step - 0.018;
      // 안전 도색이 가로지르는 곳은 비운다.
      if ((a < -235 && b > -236.2) || (a < 236 && b > 234.8)) continue;
      const y0 = navalGroundHeight(x, a), y1 = navalGroundHeight(x, b);
      for (const side of [-1, 1]) {
        const rail = (d: number, lift: number, z: number, y: number): Vertex => [x + side * d, y + lift, z];
        const profile = [[3.93, 0.018], [3.95, 0.056], [4.22, 0.056], [4.25, 0.018]] as const;
        for (let k = 1; k < profile.length; k++) {
          const [d, l] = profile[k - 1]!, [D, L] = profile[k]!;
          const quad = [rail(d, l, a, y0), rail(d, l, b, y1), rail(D, L, b, y1), rail(D, L, a, y0)] as const;
          if (side > 0) face(quad[0], quad[1], quad[2], quad[3]);
          else face(quad[3], quad[2], quad[1], quad[0]);
        }
      }
    }
  }
}

/** 안벽과 해도 광장 사이를 잇는다. 풀밭으로 통하는 턱은 발등보다 낮게 둔다. */
function courtGarden(face: Face): void {
  const edge = base.courtEdge;
  const y = base.plazaY + 0.018;
  const end = center.x;
  for (let i = 1; i < edge.length; i++) {
    const [x0, z0] = edge[i - 1]!, [x1, z1] = edge[i]!;
    if (z0 !== z1) face([x0, y, z0], [x1, y, z1], [end, y, z1], [end, y, z0]);
  }
  // 화단 테두리와 광장의 남색·황동 인레이를 도로의 배수 홈에 잇는다.
  function border(x: number, z: number, X: number, Z: number) {
    const length = Math.hypot(X - x, Z - z);
    const nx = (Z - z) / length, nz = (x - X) / length;
    const point = (t: number, d: number, lift: number): Vertex =>
      [x + (X - x) * t + nx * d, y + lift, z + (Z - z) * t + nz * d];
    const count = Math.ceil(length / 1.4);
    for (let i = 0; i < count; i++) {
      const a = i / count, b = (i + 0.99) / count;
      face(point(a, -0.18, -0.03), point(b, -0.18, -0.03), point(b, -0.14, 0.06), point(a, -0.14, 0.06), 0x868d8a);
      face(point(a, -0.14, 0.06), point(b, -0.14, 0.06), point(b, 0.14, 0.06), point(a, 0.14, 0.06), 0xede1bf);
      face(point(a, 0.14, 0.06), point(b, 0.14, 0.06), point(b, 0.18, -0.03), point(a, 0.18, -0.03), 0x868d8a);
    }
  }
  border(299, -6, edge[0][0], edge[0][1]);
  for (let i = 1; i < edge.length; i++) {
    const [x, z] = edge[i - 1]!, [X, Z] = edge[i]!;
    border(x, z, X, Z);
  }
  border(370, 15, 370, 26);
  const seam = base.plazaY + 0.034;
  face([353.595, seam, -6.06], [353.595, seam, 7.84], [354.005, seam, 7.84], [354.005, seam, -6.06], 0x627689);
  for (const z of [-23.4, -8.7]) {
    const level = base.plazaY + 0.043;
    for (const [d, w, color] of [[-0.45, 0.09, 0xefbd59], [-0.36, 0.72, 0x516576], [0.36, 0.09, 0xefbd59]] as const) {
      face([369.4, level, z + d], [369.4, level, z + d + w],
        [377.35, level, z + d + w], [377.35, level, z + d], color);
    }
  }
}

export function buildRevetment(materials: NavalMaterials): Group {
  const root = new Group();
  root.name = "naval-quays";
  const { deck, lookout } = pier;
  faces(root, materials.paving.clone(), face => {
    for (const q of NAVAL_COAST) pad(face, Math.max(center.x, q.x0), q.x1, q.z0, q.z1);
    const t = base.signalTerrace;
    pad(face, t.x0, t.x1, t.houseZ, t.z1, base.quays.signal.y);
    pad(face, t.houseX, t.x1, t.z0, t.houseZ, base.quays.signal.y);
    courtGarden(face);
    pad(face, deck.x0, deck.x1, deck.z0, deck.z1, pier.y);
    pad(face, lookout.x0, lookout.x1, deck.z1, lookout.z1, pier.y);
  });
  buildRoad(root, materials.road);
  faces(root, weatheredStone(materials.limestone), face => {
    stairs(face);
    signalFooting(face);
    kerbs(face);
    for (const [index, q] of NAVAL_COAST.entries()) {
      const prev = NAVAL_COAST[index - 1];
      const west = Math.max(q.x0, center.x);
      if (prev) {
        seawall(face, prev.x1, q.z0, q.x1, q.z0);
        seawall(face, west, q.z0, Math.max(prev.x0, center.x), q.z0);
      }
      if (west > center.x) seawall(face, west, q.z1, west, q.z0);
      if (q.z0 <= deck.z0 && deck.z1 <= q.z1) {
        seawall(face, q.x1, q.z0, q.x1, deck.z0);
        seawall(face, q.x1, deck.z1, q.x1, q.z1);
      } else {
        seawall(face, q.x1, q.z0, q.x1, q.z1);
      }
    }
    for (const end of [NAVAL_COAST[0], NAVAL_COAST.at(-1)!]) {
      const z = end.z0 < 0 ? end.z0 : end.z1;
      seawall(face, end.x0, z, end.x1, z);
    }
    const rim = [
      [deck.x0, deck.z0], [deck.x1, deck.z0], [deck.x1, deck.z1],
      [lookout.x1, deck.z1], [lookout.x1, lookout.z1], [lookout.x0, lookout.z1],
      [lookout.x0, deck.z1], [deck.x0, deck.z1],
    ] as const;
    for (let i = 1; i < rim.length; i++) {
      const [x, z] = rim[i - 1]!;
      const [nx, nz] = rim[i]!;
      seawall(face, x, z, nx, nz, pier.y);
    }
  });
  return root;
}
