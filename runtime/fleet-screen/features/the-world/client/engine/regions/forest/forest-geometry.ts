import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  Matrix4,
  Quaternion,
  SphereGeometry,
  Vector3,
} from "three";
import { getUnitGeometries } from "../../instanced-buckets.js";
import {
  AVENUE_COLUMNS,
  AVENUE_COLUMN_R,
  FALLEN_GIANT,
  GATE,
  GATE_PILLAR_OFFSET,
  GUARDIAN,
  STELE_STONES,
  TOWER,
  TOWER_RUBBLE,
  hash2,
  smoothstep,
} from "./forest-layout.js";

/** 숲 전용 지오메트리. 여러 조각을 정점 색과 함께 하나로 합쳐 draw call을 줄인다. */

type Vec3 = readonly [number, number, number];
export type GroundHeight = (lx: number, lz: number) => number;

interface PartOptions {
  readonly color: number;
  readonly rotation?: Vec3;
  /** 위를 보는 면에 이끼를 얹는 정도(0..1). */
  readonly moss?: number;
  /** 원본 정점 색(잎 골·수피 골)을 곱한다. */
  readonly keepColors?: boolean;
  /** 지정하면 원본 UV에 곱하고, 없으면 크기에 맞춰 상자 투영한다. */
  readonly uvScale?: readonly [number, number];
}

const MOSS = new Color(0x5f9a45);
const POS = new Vector3();
const NORMAL = new Vector3();
const SCALE = new Vector3();
const QUAT = new Quaternion();
const EULER = new Euler();
const MATRIX = new Matrix4();
const INVERSE = new Matrix4();
const COLOR = new Color();
const STONE_UV = 0.2;

class PartMerger {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  add(geometry: BufferGeometry, position: Vec3, scale: Vec3, options: PartOptions, parent?: Matrix4): void {
    const [rx, ry, rz] = options.rotation ?? [0, 0, 0];
    QUAT.setFromEuler(EULER.set(rx, ry, rz));
    MATRIX.compose(POS.set(...position), QUAT, SCALE.set(...scale));
    if (parent) MATRIX.premultiply(parent);
    INVERSE.copy(MATRIX).invert().transpose();
    const pos = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const uv = geometry.getAttribute("uv");
    const baked = options.keepColors ? geometry.getAttribute("color") : undefined;
    const base = this.positions.length / 3;
    for (let i = 0; i < pos.count; i += 1) {
      POS.fromBufferAttribute(pos, i).applyMatrix4(MATRIX);
      NORMAL.fromBufferAttribute(normal, i).transformDirection(INVERSE);
      this.positions.push(POS.x, POS.y, POS.z);
      this.normals.push(NORMAL.x, NORMAL.y, NORMAL.z);
      if (options.uvScale) {
        this.uvs.push(uv.getX(i) * options.uvScale[0], uv.getY(i) * options.uvScale[1]);
      } else if (Math.abs(NORMAL.y) > 0.7) {
        this.uvs.push(POS.x * STONE_UV, POS.z * STONE_UV);
      } else {
        this.uvs.push((Math.abs(NORMAL.x) > Math.abs(NORMAL.z) ? POS.z : POS.x) * STONE_UV, POS.y * STONE_UV);
      }
      COLOR.setHex(options.color);
      if (options.moss) {
        const patch = 0.55 + 0.45 * Math.sin(POS.x * 1.3 + Math.sin(POS.z * 1.1) * 1.6 + POS.y * 0.7);
        COLOR.lerp(MOSS, options.moss * patch * (0.16 + 0.84 * smoothstep(-0.2, 0.8, NORMAL.y)));
      }
      if (baked) this.colors.push(COLOR.r * baked.getX(i), COLOR.g * baked.getY(i), COLOR.b * baked.getZ(i));
      else this.colors.push(COLOR.r, COLOR.g, COLOR.b);
    }
    const index = geometry.getIndex();
    const count = index ? index.count : pos.count;
    for (let i = 0; i < count; i += 1) this.indices.push(base + (index ? index.getX(i) : i));
  }

  /** 휘어진 관. `center`와 `radius`는 0..1을 받는다. 수피 골과 뿌리 벌어짐은 `radius`의 각도로 만든다. */
  tube(
    sides: number,
    rings: number,
    center: (t: number, out: Vector3) => void,
    radius: (t: number, angle: number) => number,
    color: (t: number, angle: number, out: Color) => void,
    uvScale: readonly [number, number],
  ): void {
    const base = this.positions.length / 3;
    const here = new Vector3();
    const next = new Vector3();
    const tangent = new Vector3();
    const side = new Vector3();
    const up = new Vector3();
    const ref = new Vector3();
    for (let r = 0; r <= rings; r += 1) {
      const t = r / rings;
      center(t, here);
      center(Math.min(1, t + 0.01), next);
      if (t >= 0.995) {
        center(0.99, ref);
        tangent.subVectors(here, ref).normalize();
      } else {
        tangent.subVectors(next, here).normalize();
      }
      ref.set(Math.abs(tangent.x) > 0.9 ? 0 : 1, 0, Math.abs(tangent.x) > 0.9 ? 1 : 0);
      up.crossVectors(tangent, ref).normalize();
      side.crossVectors(up, tangent).normalize();
      for (let s = 0; s <= sides; s += 1) {
        const angle = (s / sides) * Math.PI * 2;
        const rad = radius(t, angle);
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const nx = side.x * cos + up.x * sin;
        const ny = side.y * cos + up.y * sin;
        const nz = side.z * cos + up.z * sin;
        this.positions.push(here.x + nx * rad, here.y + ny * rad, here.z + nz * rad);
        this.normals.push(nx, ny, nz);
        this.uvs.push((s / sides) * uvScale[0], t * uvScale[1]);
        color(t, angle, COLOR);
        this.colors.push(COLOR.r, COLOR.g, COLOR.b);
      }
    }
    const row = sides + 1;
    for (let r = 0; r < rings; r += 1) {
      for (let s = 0; s < sides; s += 1) {
        const a = base + r * row + s;
        this.indices.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
      }
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(this.positions), 3));
    geometry.setAttribute("normal", new BufferAttribute(new Float32Array(this.normals), 3));
    geometry.setAttribute("uv", new BufferAttribute(new Float32Array(this.uvs), 2));
    geometry.setAttribute("color", new BufferAttribute(new Float32Array(this.colors), 3));
    const vertices = this.positions.length / 3;
    geometry.setIndex(new BufferAttribute(
      vertices > 65535 ? new Uint32Array(this.indices) : new Uint16Array(this.indices), 1));
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** 임시 프리미티브를 만들고, 합친 뒤 버린다. */
function withPrimitives<T>(
  assemble: (prim: { box: BufferGeometry; drum: BufferGeometry; ball: BufferGeometry; cap: BufferGeometry; cone: BufferGeometry }) => T,
): T {
  const prim = {
    box: new BoxGeometry(1, 1, 1),
    drum: new CylinderGeometry(0.5, 0.5, 1, 12),
    ball: new SphereGeometry(0.5, 16, 11),
    cap: new SphereGeometry(0.5, 9, 6),
    cone: new ConeGeometry(0.5, 1, 7),
  };
  try {
    return assemble(prim);
  } finally {
    for (const geometry of Object.values(prim)) geometry.dispose();
  }
}

// ─── 나무 (키 1로 정규화, 인스턴스 배율이 곧 키) ───────────────────────────────

export interface TreeGeometry {
  readonly trunk: BufferGeometry;
  readonly crown: BufferGeometry;
}

const BARK_DARK = new Color(0.8, 0.76, 0.7);
const BARK_LIGHT = new Color(1.6, 1.5, 1.35);
const BARK_MOSS = new Color(0.75, 2.1, 0.55);

function barkColor(mossTop: number) {
  return (t: number, angle: number, out: Color): void => {
    const ridge = 0.5 + 0.5 * Math.cos(angle * 5 + 0.6);
    out.copy(BARK_DARK).lerp(BARK_LIGHT, 0.25 + ridge * 0.45 + t * 0.3);
    out.lerp(BARK_MOSS, (1 - smoothstep(0, mossTop, t)) * (0.35 + 0.4 * Math.max(0, Math.cos(angle - 0.8))));
  };
}

interface TreeShape {
  readonly trunkR: number;
  readonly trunkTop: number;
  readonly sides: number;
  readonly rings: number;
  readonly flare: number;
}

function addTrunk(parts: PartMerger, shape: TreeShape): (t: number, out: Vector3) => void {
  const center = (t: number, out: Vector3): void => {
    out.set(Math.sin(t * 2.6) * 0.018, -0.02 + t * (shape.trunkTop + 0.02), (Math.cos(t * 3.1) - 1) * 0.012);
  };
  parts.tube(
    shape.sides,
    shape.rings,
    // 뿌리 쪽 고리를 촘촘히 모아 벌어지는 곡선이 각지지 않게 한다.
    (t, out) => center(t * t * 0.6 + t * 0.4, out),
    (t, angle) => {
      const y = t * t * 0.6 + t * 0.4;
      const root = Math.exp(-y * 20) * shape.flare * (0.35 + (0.5 + 0.5 * Math.cos(angle * 5 + 0.6)) ** 2);
      return shape.trunkR * (1 - 0.52 * y + root + 0.05 * Math.cos(angle * 5 + 0.6));
    },
    barkColor(0.42),
    [3, shape.trunkTop * 7],
  );
  return center;
}

function buildBroadTree(giant: boolean): TreeGeometry {
  const unit = getUnitGeometries();
  const shape: TreeShape = giant
    ? { trunkR: 0.082, trunkTop: 0.72, sides: 15, rings: 9, flare: 1.15 }
    : { trunkR: 0.055, trunkTop: 0.62, sides: 7, rings: 4, flare: 0.5 };
  const trunk = new PartMerger();
  const center = addTrunk(trunk, shape);
  const crown = new PartMerger();
  const root = new Vector3();
  const boughs = giant ? 6 : 3;
  for (let i = 0; i < boughs; i += 1) {
    const angle = (i / boughs) * Math.PI * 2 + 0.4;
    const from = (giant ? 0.56 : 0.6) + (i % 3) * 0.09;
    const reach = giant ? 0.2 : 0.16;
    center(from, root);
    const ox = root.x;
    const oy = root.y;
    const oz = root.z;
    trunk.tube(
      5,
      giant ? 3 : 2,
      (t, out) => {
        out.set(ox + Math.cos(angle) * reach * t, oy + (0.05 + 0.13 * t) * t * 1.2, oz + Math.sin(angle) * reach * t);
      },
      (t) => shape.trunkR * (0.42 - 0.26 * t),
      barkColor(0.01),
      [1, 1.6],
    );
  }
  const leaf = (x: number, y: number, z: number, width: number, height: number, color: number, turn: number): void => {
    crown.add(unit.leafCrown, [x, y, z], [width, height, width * 0.95], {
      color,
      rotation: [z * 0.5, turn, -x * 0.5],
      keepColors: true,
      uvScale: giant ? [2.6, 2.6] : [1.3, 1.3],
    });
  };
  if (giant) {
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const lift = (i % 2) * 0.045;
      leaf(Math.cos(a) * 0.205, 0.665 + lift, Math.sin(a) * 0.205, 0.31, 0.2, i % 2 ? 0x45884d : 0x3b7d47, a);
    }
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2 + 0.95;
      leaf(Math.cos(a) * 0.125, 0.79 + (i % 2) * 0.03, Math.sin(a) * 0.125, 0.31, 0.21, i % 2 ? 0x62aa5c : 0x559e58, a);
    }
    leaf(0.015, 0.9, -0.01, 0.29, 0.2, 0x80c072, 0.3);
    leaf(0, 0.69, 0, 0.36, 0.18, 0x2f6d3e, 1.1);
  } else {
    leaf(0.03, 0.84, 0, 0.42, 0.31, 0x7cbe6e, 0.2);
    leaf(0.15, 0.68, 0.06, 0.36, 0.27, 0x5ca45c, 1.4);
    leaf(-0.14, 0.7, -0.07, 0.38, 0.28, 0x559e58, 2.5);
    leaf(-0.03, 0.63, 0.14, 0.34, 0.25, 0x45884d, 3.6);
  }
  return { trunk: trunk.build(), crown: crown.build() };
}

function buildConiferTree(giant: boolean): TreeGeometry {
  const unit = getUnitGeometries();
  const trunk = new PartMerger();
  addTrunk(trunk, giant
    ? { trunkR: 0.064, trunkTop: 0.8, sides: 13, rings: 8, flare: 1.0 }
    : { trunkR: 0.045, trunkTop: 0.7, sides: 6, rings: 3, flare: 0.4 });
  const crown = new PartMerger();
  const tiers = giant ? 8 : 5;
  const bottom = giant ? 0.4 : 0.3;
  for (let i = 0; i < tiers; i += 1) {
    const t = i / (tiers - 1);
    const y = bottom + (0.95 - bottom) * t;
    const width = (giant ? 0.42 : 0.5) * (1 - t * 0.78);
    const height = (giant ? 0.19 : 0.28) * (1 - t * 0.25);
    const color = t < 0.35 ? 0x2f6448 : t < 0.75 ? 0x3e7e53 : 0x5a9c64;
    const drift = Math.sin(i * 2.4) * 0.018;
    crown.add(unit.pineSkirt, [drift, y, -drift], [width, height, width * 0.96], {
      color, rotation: [0, i * 0.85, 0], keepColors: true, uvScale: giant ? [2.4, 2.4] : [1.3, 1.3],
    });
    if (giant && t < 0.7) {
      crown.add(unit.pineSkirt, [-drift * 2, y + 0.03, drift * 2], [width * 0.86, height * 0.9, width * 0.86], {
        color: t < 0.35 ? 0x3b7854 : 0x4c8b60, rotation: [0.05, i * 0.85 + 0.31, -0.05], keepColors: true, uvScale: [2.4, 2.4],
      });
    }
  }
  return { trunk: trunk.build(), crown: crown.build() };
}

export function buildForestTree(kind: "broad" | "conifer", giant: boolean): TreeGeometry {
  return kind === "broad" ? buildBroadTree(giant) : buildConiferTree(giant);
}

/** 길가 빛버섯 한 무더기. 갓과 대가 함께 은은히 빛난다. */
export function buildGlowMushroom(): BufferGeometry {
  const parts = new PartMerger();
  const stem = new CylinderGeometry(0.5, 0.7, 1, 6, 1, true);
  const cap = new SphereGeometry(0.5, 9, 4, 0, Math.PI * 2, 0, Math.PI * 0.55);
  for (const [x, z, height, width] of [[0, 0, 0.95, 0.72], [0.42, 0.18, 0.62, 0.5], [-0.22, 0.4, 0.42, 0.38]] as const) {
    parts.add(stem, [x, height * 0.45, z], [width * 0.24, height * 0.9, width * 0.24], { color: 0xffffff });
    parts.add(cap, [x, height * 0.82, z], [width, width * 0.8, width], { color: 0xffffff });
  }
  stem.dispose();
  cap.dispose();
  return parts.build();
}

/** 낮은 덤불. 잎 덩어리 둘로 충분하다. */
export function buildBush(): BufferGeometry {
  const unit = getUnitGeometries();
  const parts = new PartMerger();
  parts.add(unit.leafCrown, [0, 0.3, 0], [1.25, 0.8, 1.15], { color: 0x3f8449, keepColors: true, uvScale: [1, 1] });
  parts.add(unit.leafCrown, [0.42, 0.22, 0.2], [0.85, 0.6, 0.8], {
    color: 0x5fa157, rotation: [0.1, 1.3, -0.1], keepColors: true, uvScale: [1, 1],
  });
  return parts.build();
}

/** 원경 거목. 근경 수관과 같은 자리·폭·색의 덩어리 하나와 가는 줄기만 남긴다. */
export function buildFarTree(kind: "broad" | "conifer"): BufferGeometry {
  const parts = new PartMerger();
  const spire = new ConeGeometry(0.5, 1, 6, 1, true);
  if (kind === "broad") {
    parts.add(getUnitGeometries().leafCrown, [0, 0.77, 0], [0.74, 0.46, 0.72], { color: 0x559e58, keepColors: true, uvScale: [2, 2] });
  } else {
    parts.add(spire, [0, 0.5, 0], [0.44, 0.44, 0.44], { color: 0x33694a, uvScale: [2, 2] });
    parts.add(spire, [0, 0.79, 0], [0.31, 0.44, 0.31], { color: 0x468759, uvScale: [2, 2] });
  }
  spire.dispose();
  return parts.build();
}

// ─── 고대 탑 ───────────────────────────────────────────────────────────────

const STONE_TONES = [0xcbc3a4, 0xb3b59f, 0xd9cda8, 0xa2ab98] as const;
const COURSE = 1.35;
const BLOCKS = 15;
/** 무너진 꼭대기에 나무가 뿌리내린 높이. */
const TREE_BASE = 33;

/** 각도별로 남은 벽 높이. 남서쪽이 크게 무너져 멀리서도 비스듬한 윤곽이 남는다. */
function wallTop(angle: number): number {
  return 38 + 3.8 * Math.cos(angle - 0.9) + 0.9 * Math.sin(angle * 3);
}
function towerRadius(y: number): number {
  return 5.9 - 0.034 * y;
}

export function buildTowerGeometry(): BufferGeometry {
  return withPrimitives(({ box, drum, cone }) => {
    const parts = new PartMerger();
    parts.add(drum, [0, 0.1, 0], [13.6, 1.6, 13.6], { color: 0xb9bdb2, moss: 0.75 });
    parts.add(drum, [0, 1.15, 0], [12.7, 0.7, 12.7], { color: 0xd0cfc0, moss: 0.6 });
    // 블록 사이로 하늘이 비치지 않게 막는 안쪽 심
    parts.add(drum, [0, 17.2, 0], [8.1, 32.4, 8.1], { color: 0x77827c });
    for (let row = 0; row * COURSE + 1.5 < 43; row += 1) {
      const y = 1.5 + (row + 0.5) * COURSE;
      const band = row === 5 || row === 11 || row === 17 || row === 23;
      const radius = towerRadius(y) + (band ? 0.32 : 0);
      for (let i = 0; i < BLOCKS; i += 1) {
        const angle = ((i + (row % 2) * 0.5) / BLOCKS) * Math.PI * 2;
        const roll = hash2(i * 3.1 + row, row * 1.7);
        if (y > wallTop(angle) - roll * 1.6) continue;
        // 남쪽(+z) 문 자리
        if (row < 3 && Math.abs(Math.atan2(Math.cos(angle), Math.sin(angle))) < 0.33) continue;
        const depth = 1.5 + roll * 0.22;
        parts.add(
          box,
          [Math.cos(angle) * (radius - depth * 0.5 + roll * 0.16), y, Math.sin(angle) * (radius - depth * 0.5 + roll * 0.16)],
          [depth, COURSE * 0.94, ((Math.PI * 2 * radius) / BLOCKS) * (0.925 + roll * 0.04)],
          {
            color: band ? 0xe0d3aa : STONE_TONES[Math.floor(roll * STONE_TONES.length)]!,
            rotation: [0, -angle + (roll - 0.5) * 0.05, (roll - 0.5) * 0.03],
            moss: 0.42 + 0.4 * (1 - smoothstep(2, 9, y)),
          },
        );
      }
    }
    // 문틀과 상인방, 그 위 박공돌
    parts.add(box, [0, 3.1, 4.75], [3.4, 4.0, 0.9], { color: 0x6b4a30 });
    for (const x of [-0.75, 0, 0.75]) parts.add(box, [x, 3.0, 5.22], [0.66, 3.5, 0.14], { color: 0x8a6240 });
    for (const side of [-1, 1]) {
      parts.add(box, [side * 1.55, 3.0, 5.95], [0.8, 3.5, 1.1], { color: 0xe0d3aa, moss: 0.4 });
    }
    parts.add(box, [0, 5.05, 5.95], [4.5, 0.85, 1.25], { color: 0xe0d3aa, moss: 0.8 });
    parts.add(cone, [0, 6.05, 5.75], [3.2, 1.3, 1.2], { color: 0xd9d6c4, rotation: [0, Math.PI / 7, 0], moss: 0.7 });
    parts.add(box, [0, 0.55, 6.9], [4.2, 0.5, 1.2], { color: 0xcac8b8, moss: 0.5 });
    return parts.build();
  });
}

/** 밤에 따뜻하게 빛나는 문 안쪽과 창. 탑과 비석이 함께 쓴다. */
export function buildGlowGeometry(ground: GroundHeight): BufferGeometry {
  return withPrimitives(({ box }) => {
    const parts = new PartMerger();
    const towerY = ground(TOWER.x, TOWER.z);
    for (const x of [-0.75, 0.75]) parts.add(box, [TOWER.x + x, towerY + 3.7, TOWER.z + 5.31], [0.34, 0.9, 0.06], { color: 0xffffff });
    const windows: readonly (readonly [number, number])[] = [[1.15, 10.6], [1.95, 14.4], [2.9, 10.9], [0.35, 17.6], [4.4, 12.2], [5.5, 15.2], [1.35, 20.8], [2.5, 23.4], [0.5, 25.6], [3.6, 20.1], [5.1, 24.2], [1.7, 29.6], [0.6, 32.4], [3.0, 30.2], [4.4, 31.6]];
    for (const [angle, y] of windows) {
      const r = towerRadius(y) + 0.13;
      parts.add(box, [TOWER.x + Math.cos(angle) * r, towerY + y, TOWER.z + Math.sin(angle) * r], [0.1, 1.9, 0.72], {
        color: 0xffffff, rotation: [0, -angle, 0],
      });
    }
    for (const stone of STELE_STONES) {
      const frame = new Matrix4().makeRotationY(stone.yaw).setPosition(stone.x, ground(stone.x, stone.z), stone.z);
      for (let line = 0; line < 4; line += 1) {
        const width = stone.scale * (0.13 + 0.16 * hash2(stone.x + line, stone.z));
        parts.add(box, [(hash2(line, stone.x) - 0.5) * stone.scale * 0.12, stone.scale * (0.78 - line * 0.14), stone.scale * 0.126],
          [width, 0.07, 0.03], { color: 0xffffff }, frame);
      }
    }
    return parts.build();
  });
}

/** 탑 꼭대기에 뿌리내린 나무와 벽을 타고 내린 덩굴 잎. 탑 원점 기준. */
export function buildTowerTreeCrown(): BufferGeometry {
  const unit = getUnitGeometries();
  const parts = new PartMerger();
  const leaf = (x: number, y: number, z: number, w: number, h: number, color: number): void => {
    parts.add(unit.leafCrown, [x, y, z], [w, h, w], { color, rotation: [z * 0.03, x + y, -x * 0.03], keepColors: true, uvScale: [2, 2] });
  };
  leaf(0.6, 46.4, 0.2, 13.0, 7.6, 0x8fce74);
  leaf(5.2, 43.2, 2.0, 10.8, 6.2, 0x6db663);
  leaf(-4.8, 43.6, -2.4, 11.0, 6.4, 0x62aa5c);
  leaf(-1.0, 42.4, 5.2, 10.0, 5.8, 0x559e58);
  leaf(1.6, 42.8, -5.2, 9.8, 5.8, 0x4c9152);
  // 덩굴 세 줄기
  for (const [angle, top, bottom] of [[2.35, 35, 17], [0.62, 39, 25], [4.9, 35, 13]] as const) {
    for (let y = top; y > bottom; y -= 1.7) {
      const a = angle + Math.sin(y * 0.6) * 0.14;
      const r = towerRadius(y) + 0.1;
      const size = 1.5 + 0.7 * hash2(y, angle);
      leaf(Math.cos(a) * r, y, Math.sin(a) * r, size, size * 1.25, y % 3.4 < 1.7 ? 0x4b9650 : 0x68b05d);
    }
  }
  return parts.build();
}

export function buildTowerTreeTrunk(): BufferGeometry {
  const parts = new PartMerger();
  parts.tube(9, 6, (t, out) => out.set(Math.sin(t * 3) * 0.7, TREE_BASE - 1 + t * 12, Math.cos(t * 2) * 0.4 - 0.4),
    (t) => 1.35 * (1 - t * 0.55), barkColor(0.3), [2, 4]);
  // 탑 밑에서 마당으로 뻗은 뿌리. 길이 닿는 남쪽은 비운다.
  for (const [angle, reach] of [[3.35, 9], [3.9, 6.5], [4.6, 10], [5.3, 7.5], [6.0, 8.5], [2.75, 5.5]] as const) {
    parts.tube(5, 6, (t, out) => {
      const a = angle + Math.sin(t * 4) * 0.12;
      const r = 5.6 + t * reach;
      out.set(Math.cos(a) * r, 0.9 * (1 - t) ** 2 + 0.08, Math.sin(a) * r);
    }, (t) => 0.62 * (1 - t * 0.7), barkColor(0.9), [1, 4]);
  }
  // 무너진 벽을 넘어 내려오는 뿌리
  for (const [angle, length] of [[3.7, 19], [4.3, 13], [3.2, 10], [1.5, 8]] as const) {
    parts.tube(5, 8, (t, out) => {
      const over = Math.min(1, t * 3);
      const y = TREE_BASE + 0.8 + Math.sin(over * Math.PI) * 1.4 - Math.max(0, t - 0.3) * length;
      const r = Math.max(over * (towerRadius(y) + 0.22), 0.6);
      const a = angle + Math.sin(t * 5) * 0.1;
      out.set(Math.cos(a) * r, y, Math.sin(a) * r);
    }, (t) => 0.44 * (1 - t * 0.7), barkColor(0.8), [1, 4]);
  }
  return parts.build();
}

/** 원경 탑: 무너진 윤곽과 색만 남긴다. */
export function buildFarTower(): BufferGeometry {
  return withPrimitives(({ box, drum }) => {
    const parts = new PartMerger();
    parts.add(drum, [0, 16.5, 0], [11, 33, 11], { color: 0xd3d1c0, moss: 0.4 });
    for (let i = 0; i < 8; i += 1) {
      const angle = (i / 8) * Math.PI * 2;
      const top = wallTop(angle);
      parts.add(box, [Math.cos(angle) * 4, (32.5 + top) * 0.5, Math.sin(angle) * 4], [1.4, top - 32.5, 3.4], {
        color: STONE_TONES[i % STONE_TONES.length]!, rotation: [0, -angle, 0], moss: 0.4,
      });
    }
    return parts.build();
  });
}

// ─── 돌문 · 옛길 · 비석 · 수호상 ───────────────────────────────────────────

export function buildRuinsGeometry(ground: GroundHeight): BufferGeometry {
  return withPrimitives(({ box, drum, ball }) => {
    const parts = new PartMerger();
    const tone = (seed: number): number => STONE_TONES[Math.floor(hash2(seed, 4.2) * STONE_TONES.length)]!;

    // 돌문: 왼쪽은 아치가 살아 있고 오른쪽은 어깨까지만 남았다.
    const gateY = Math.min(
      ground(GATE.x - GATE_PILLAR_OFFSET, GATE.z), ground(GATE.x + GATE_PILLAR_OFFSET, GATE.z)) - 0.25;
    const gate = new Matrix4().makeRotationY(GATE.yaw).setPosition(GATE.x, gateY, GATE.z);
    for (const side of [-1, 1]) {
      const x = side * GATE_PILLAR_OFFSET;
      parts.add(box, [x, 0.4, 0], [2.9, 0.9, 2.7], { color: 0xb9bdb2, moss: 0.8 }, gate);
      for (let k = 0; k < 5; k += 1) {
        const roll = hash2(k * 2.3, side * 3.1);
        parts.add(box, [x + (roll - 0.5) * 0.14, 1.4 + k * 1.02, (0.5 - roll) * 0.12], [2.3 - k * 0.05, 1.0, 2.05 - roll * 0.1], {
          color: tone(k + side * 7), rotation: [0, (roll - 0.5) * 0.09, 0], moss: 0.5,
        }, gate);
      }
      parts.add(box, [x, 6.2, 0], [2.75, 0.55, 2.45], { color: 0xe0d3aa, moss: 0.85 }, gate);
    }
    for (let k = 0; k < 11; k += 1) {
      // k = 0 이 왼쪽 어깨. 7~9번 홍예석은 떨어져 나갔다.
      if (k >= 7 && k <= 9) continue;
      const a = Math.PI - ((k + 0.5) / 11) * Math.PI;
      const sag = k === 6 ? -0.18 : 0;
      parts.add(box, [Math.cos(a) * GATE_PILLAR_OFFSET, 6.5 + Math.sin(a) * 3.9 + sag, 0], [1.55, 1.24, 1.9], {
        color: k === 5 ? 0xe0d3aa : tone(k * 1.9), rotation: [0, 0, a + (k === 6 ? -0.14 : 0)], moss: 0.7,
      }, gate);
    }
    // 떨어진 홍예석은 기둥 바깥에 두어 통로를 막지 않는다.
    for (const [x, z, turn] of [[6.9, 1.2, 0.7], [6.6, -1.3, 1.9], [-6.7, 1.0, 0.3]] as const) {
      parts.add(box, [x, 0.6, z], [1.45, 1.1, 1.6], { color: tone(x), rotation: [0.25, turn, 0.18], moss: 0.85 }, gate);
    }

    for (const column of AVENUE_COLUMNS) {
      const y = ground(column.x, column.z);
      const d = AVENUE_COLUMN_R * 2;
      parts.add(box, [column.x, y + 0.14, column.z], [d * 1.35, 0.5, d * 1.35], { color: 0xb9bdb2, rotation: [0, column.yaw, 0], moss: 0.85 });
      const drums = Math.max(1, Math.round(column.scale / 0.95));
      for (let k = 0; k < drums; k += 1) {
        const last = k === drums - 1;
        parts.add(drum, [column.x + (hash2(k, column.x) - 0.5) * 0.1, y + 0.38 + (k + 0.5) * 0.95, column.z], [d * (1 - k * 0.02), 0.93, d * (1 - k * 0.02)], {
          color: tone(k + column.x), rotation: [last ? 0.1 : 0, column.yaw + k, last ? -0.09 : 0], moss: last ? 0.95 : 0.4,
        });
      }
    }

    for (const stone of TOWER_RUBBLE) {
      const s = stone.scale;
      const y = ground(stone.x, stone.z);
      const wall = s > 0.94;
      parts.add(box, [stone.x, y + (wall ? 0.5 : s * 0.42), stone.z], wall ? [1.1, 1.3, s * 2.1] : [s * 1.7, s * 1.25, s * 1.4], {
        color: tone(stone.x + stone.z), rotation: wall ? [0, stone.yaw, 0] : [0.22, stone.yaw, 0.16], moss: 0.95,
      });
      if (wall && hash2(stone.z, stone.x) > 0.45) {
        parts.add(box, [stone.x, y + 1.6, stone.z], [1.0, 0.95, s * 1.6], { color: tone(stone.x), rotation: [0, stone.yaw + 0.06, 0], moss: 0.9 });
      }
    }

    for (const stone of STELE_STONES) {
      const s = stone.scale;
      const frame = new Matrix4().makeRotationFromEuler(new Euler(0, stone.yaw, 0)).setPosition(stone.x, ground(stone.x, stone.z), stone.z);
      parts.add(box, [0, 0.12, 0], [s * 0.62, 0.42, s * 0.42], { color: 0xaeb5ab, moss: 0.9 }, frame);
      parts.add(box, [0, s * 0.43, 0], [s * 0.42, s * 0.88, s * 0.24], { color: tone(stone.x), moss: 0.45 }, frame);
      parts.add(drum, [0, s * 0.87, 0], [s * 0.42, s * 0.24, s * 0.42], { color: tone(stone.x), rotation: [Math.PI / 2, 0, 0], moss: 0.9 }, frame);
    }

    // 반쯤 묻혀 잠든 돌 수호상. 북서쪽 길을 바라본다.
    const guardian = new Matrix4().makeRotationY(GUARDIAN.yaw).setPosition(GUARDIAN.x, ground(GUARDIAN.x, GUARDIAN.z), GUARDIAN.z);
    const body = 0xcfcfbf;
    parts.add(ball, [0, 0.9, 0], [5.2, 4.6, 4.6], { color: body, moss: 0.75 }, guardian);
    parts.add(ball, [0, 3.7, 0.25], [3.9, 3.3, 3.5], { color: 0xdad8c6, moss: 0.85 }, guardian);
    for (const side of [-1, 1]) {
      parts.add(ball, [side * 1.25, 5.15, 0.1], [1.0, 1.25, 0.8], { color: body, moss: 0.8 }, guardian);
      parts.add(ball, [side * 1.75, 1.35, 1.6], [1.3, 1.9, 1.3], { color: body, rotation: [0.5, 0, side * 0.35], moss: 0.5 }, guardian);
      // 감은 눈: 가운데가 처진 세 토막
      for (let k = -1; k <= 1; k += 1) {
        parts.add(box, [side * 0.72 + k * 0.2, 3.62 + Math.abs(k) * 0.07, 1.93 - Math.abs(side * 0.72 + k * 0.2) * 0.14], [0.24, 0.09, 0.14], {
          color: 0x59645f, rotation: [0, side * 0.3, k * 0.32],
        }, guardian);
      }
    }
    return parts.build();
  });
}

// ─── 쓰러진 거목 ───────────────────────────────────────────────────────────

export function buildFallenGiantTrunk(ground: GroundHeight): BufferGeometry {
  const { ax, az, bx, bz, radiusA, radiusB } = FALLEN_GIANT;
  const parts = new PartMerger();
  const mossTop = (t: number, angle: number, out: Color): void => {
    barkColor(0.01)(t, angle, out);
    // tube의 up 축이 위를 향하므로 sin(angle)이 윗면이다.
    out.lerp(BARK_MOSS, 0.85 * smoothstep(0.1, 0.8, Math.abs(Math.sin(angle)) * (0.8 + 0.2 * Math.sin(t * 23))));
  };
  const at = (t: number, out: Vector3): void => {
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    out.set(x, ground(x, z) + (radiusA + (radiusB - radiusA) * t) * 0.78, z);
  };
  parts.tube(14, 14, at, (t, angle) =>
    (radiusA + (radiusB - radiusA) * t) * (1 + 0.06 * Math.cos(angle * 5) + 0.18 * Math.exp(-t * 14)), mossTop, [3, 8]);
  const base = new Vector3();
  at(0, base);
  const length = Math.hypot(bx - ax, bz - az);
  const dx = (bx - ax) / length;
  const dz = (bz - az) / length;
  // 뽑혀 올라온 뿌리판
  for (let i = 0; i < 9; i += 1) {
    const a = (i / 9) * Math.PI * 2 + 0.2;
    const reach = 2.7 + 1.5 * hash2(i, 2.6);
    parts.tube(5, 3, (t, out) => {
      const r = 0.5 + t * reach;
      out.set(
        base.x + dx * (0.5 - t * t * 1.7) - dz * Math.cos(a) * r,
        Math.max(base.y - 1.9, base.y + Math.sin(a) * r),
        base.z + dz * (0.5 - t * t * 1.7) + dx * Math.cos(a) * r,
      );
    }, (t) => 0.66 * (1 - t * 0.78), barkColor(0.01), [1, 2]);
  }
  return parts.build();
}

/** 쓰러진 거목에 돋은 버섯과 새순. */
export function buildFallenGiantGrowth(ground: GroundHeight): BufferGeometry {
  const unit = getUnitGeometries();
  return withPrimitives(({ cap, drum }) => {
    const parts = new PartMerger();
    const { ax, az, bx, bz, radiusA, radiusB } = FALLEN_GIANT;
    const length = Math.hypot(bx - ax, bz - az);
    // 구경길이 있는 북동쪽 옆면
    const nx = -(bz - az) / length;
    const nz = (bx - ax) / length;
    for (let i = 0; i < 16; i += 1) {
      const t = 0.12 + (i / 16) * 0.8;
      const r = radiusA + (radiusB - radiusA) * t;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const roll = hash2(i * 1.7, 9.2);
      const y = ground(x, z) + r * (0.9 + roll * 0.55);
      const size = 0.55 + roll * 0.6;
      const px = x + nx * r * 0.92;
      const pz = z + nz * r * 0.92;
      parts.add(drum, [px, y, pz], [size * 0.24, size * 0.6, size * 0.24], { color: 0xf3ead2, uvScale: [1, 1] });
      parts.add(cap, [px, y + size * 0.32, pz], [size, size * 0.56, size], { color: i % 3 ? 0xe0653f : 0xf0a63c, uvScale: [1, 1] });
    }
    for (let i = 0; i < 5; i += 1) {
      const t = 0.2 + i * 0.16;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const r = radiusA + (radiusB - radiusA) * t;
      parts.add(unit.leafCrown, [x, ground(x, z) + r * 1.85, z], [1.3, 0.9, 1.2], {
        color: i % 2 ? 0x7cbe6e : 0x62aa5c, rotation: [0, i, 0], keepColors: true, uvScale: [1, 1],
      });
    }
    return parts.build();
  });
}

/** 등불이 땅에 드리운 빛. 땅의 굴곡을 따라 깔고, 정점 색을 검정으로 떨어뜨려 가장자리를 지운다. */
export function buildGlowPools(lamps: readonly { readonly x: number; readonly z: number }[], ground: GroundHeight): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const SIDES = 12;
  const RINGS = [[1.3, 0.55], [2.7, 0.2], [4.4, 0]] as const;
  const push = (x: number, z: number, glow: number): void => {
    positions.push(x, ground(x, z) + 0.12, z);
    colors.push(glow, glow * 0.66, glow * 0.24);
  };
  for (const lamp of lamps) {
    const base = positions.length / 3;
    push(lamp.x, lamp.z, 1);
    for (const [radius, glow] of RINGS) {
      for (let i = 0; i < SIDES; i += 1) {
        const a = (i / SIDES) * Math.PI * 2;
        push(lamp.x + Math.cos(a) * radius, lamp.z + Math.sin(a) * radius, glow);
      }
    }
    for (let i = 0; i < SIDES; i += 1) {
      const j = (i + 1) % SIDES;
      indices.push(base, base + 1 + j, base + 1 + i);
      for (let ring = 0; ring < RINGS.length - 1; ring += 1) {
        const inner = base + 1 + ring * SIDES;
        const outer = inner + SIDES;
        indices.push(inner + i, inner + j, outer + i, inner + j, outer + j, outer + i);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/** 빈터의 빛줄기. 가산 합성이므로 정점 색을 검정으로 떨어뜨리면 가장자리가 사라진다. */
export function buildLightShafts(shafts: readonly { readonly x: number; readonly y: number; readonly z: number; readonly width: number }[]): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const HEIGHT = 17;
  const LEAN = 5.5;
  const across = [0, 0.55, 1, 0.55, 0];
  const along = [0, 0.75, 1, 0.55, 0];
  for (const shaft of shafts) {
    for (let plane = 0; plane < 3; plane += 1) {
      const a = (plane / 3) * Math.PI + shaft.x;
      const base = positions.length / 3;
      for (let j = 0; j < along.length; j += 1) {
        const v = j / (along.length - 1);
        for (let i = 0; i < across.length; i += 1) {
          const u = (i / (across.length - 1) - 0.5) * shaft.width * (1 - v * 0.35);
          positions.push(shaft.x + Math.cos(a) * u + v * LEAN, shaft.y + v * HEIGHT, shaft.z + Math.sin(a) * u - v * LEAN * 0.4);
          const glow = across[i]! * along[j]!;
          colors.push(glow, glow * 0.9, glow * 0.6);
        }
      }
      for (let j = 0; j < along.length - 1; j += 1) {
        for (let i = 0; i < across.length - 1; i += 1) {
          const k = base + j * across.length + i;
          indices.push(k, k + 1, k + across.length, k + 1, k + across.length + 1, k + across.length);
        }
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}
