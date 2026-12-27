import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Euler,
  Group,
  Matrix4,
  Quaternion,
  SphereGeometry,
  Vector3,
} from "three";
import { getUnitGeometries } from "../../instanced-buckets.js";
import { landmark } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";
import {
  AVENUE_COLUMNS,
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
  assemble: (prim: { box: BufferGeometry; drum: BufferGeometry; cap: BufferGeometry }) => T,
): T {
  const prim = {
    box: new BoxGeometry(1, 1, 1),
    drum: new CylinderGeometry(0.5, 0.5, 1, 12),
    cap: new SphereGeometry(0.5, 9, 6),
  };
  try {
    return assemble(prim);
  } finally {
    for (const geometry of Object.values(prim)) geometry.dispose();
  }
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

// ─── 고대 탑 ───────────────────────────────────────────────────────────────

const STONE_TONES = [0xcbc3a4, 0xb3b59f, 0xd9cda8, 0xa2ab98] as const;

function towerRadius(y: number): number {
  return 5.9 - 0.034 * y;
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

/** 돌문과 수호상은 지형에 맞춰 놓고, 같은 모양의 기둥과 비석은 각각 한 번에 그린다. */
export function buildRuins(ctx: RegionStageContext): Group {
  const root = new Group();
  const ground = ctx.groundHeight;
  const gate = landmark(ctx, "Gate");
  const gateY = Math.min(
    ground(GATE.x - GATE_PILLAR_OFFSET, GATE.z), ground(GATE.x + GATE_PILLAR_OFFSET, GATE.z)) - 0.25;
  gate.position.set(GATE.x, gateY, GATE.z);
  gate.rotation.y = GATE.yaw;
  const guardian = landmark(ctx, "Guardian");
  guardian.position.set(GUARDIAN.x, ground(GUARDIAN.x, GUARDIAN.z), GUARDIAN.z);
  guardian.rotation.y = GUARDIAN.yaw;
  const columns = landmark(ctx, "Column", false, AVENUE_COLUMNS.map(({ x, z, yaw, scale }) =>
    new Matrix4().makeRotationY(yaw).scale(new Vector3(1, (0.38 + Math.round(scale / 0.95) * 0.95) / 3.15, 1))
      .setPosition(x, ground(x, z), z)));
  const tablets = landmark(ctx, "Tablet", false, STELE_STONES.map(({ x, z, yaw, scale }) =>
    new Matrix4().makeRotationY(yaw).scale(new Vector3(scale, scale, scale)).setPosition(x, ground(x, z), z)));
  root.add(gate, guardian, columns, tablets);
  return root;
}

export function buildTowerRubble(ground: GroundHeight): BufferGeometry {
  return withPrimitives(({ box }) => {
    const parts = new PartMerger();
    const tone = (seed: number): number => STONE_TONES[Math.floor(hash2(seed, 4.2) * STONE_TONES.length)]!;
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

    return parts.build();
  });
}

// ─── 쓰러진 거목 ───────────────────────────────────────────────────────────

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
