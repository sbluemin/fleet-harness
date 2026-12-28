import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  Matrix4,
  Quaternion,
  Vector3,
} from "three";
import { getUnitGeometries } from "../../instanced-buckets.js";
import { FALLEN_GIANT, TOWER, hash2 } from "./forest-layout.js";

/** 숲 전용 지오메트리. 여러 조각을 정점 색과 함께 하나로 합쳐 draw call을 줄인다. */

type Vec3 = readonly [number, number, number];
export type GroundHeight = (lx: number, lz: number) => number;

interface PartOptions {
  readonly color: number;
  readonly rotation?: Vec3;
  /** 원본 정점 색(잎 골·수피 골)을 곱한다. */
  readonly keepColors?: boolean;
  /** 지정하면 원본 UV에 곱하고, 없으면 크기에 맞춰 상자 투영한다. */
  readonly uvScale?: readonly [number, number];
}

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

  add(geometry: BufferGeometry, position: Vec3, scale: Vec3, options: PartOptions): void {
    const [rx, ry, rz] = options.rotation ?? [0, 0, 0];
    QUAT.setFromEuler(EULER.set(rx, ry, rz));
    MATRIX.compose(POS.set(...position), QUAT, SCALE.set(...scale));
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

// ─── 고대 탑 ───────────────────────────────────────────────────────────────

function towerRadius(y: number): number {
  return 5.9 - 0.034 * y;
}

/** 밤에 따뜻하게 빛나는 탑의 문 안쪽과 창. */
export function buildGlowGeometry(ground: GroundHeight): BufferGeometry {
  const box = new BoxGeometry(1, 1, 1);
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
  box.dispose();
  return parts.build();
}

// ─── 쓰러진 거목 ───────────────────────────────────────────────────────────

/** 쓰러진 거목에 돋은 새순. */
export function buildFallenGiantGrowth(ground: GroundHeight): BufferGeometry {
  const unit = getUnitGeometries();
  const parts = new PartMerger();
  const { ax, az, bx, bz, radiusA, radiusB } = FALLEN_GIANT;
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
