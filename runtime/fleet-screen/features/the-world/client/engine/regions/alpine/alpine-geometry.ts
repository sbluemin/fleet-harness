import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  IcosahedronGeometry,
  Matrix4,
  Quaternion,
  Euler,
  Vector3,
} from "three";
import { alpineNoise } from "./alpine-terrain.js";

export type Paint = number | ((x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Color) => void);

const scratchColor = new Color();
const scratchMatrix = new Matrix4();
const scratchQuat = new Quaternion();
const scratchEuler = new Euler();

export function transformOf(
  x: number,
  y: number,
  z: number,
  yaw = 0,
  sx = 1,
  sy = sx,
  sz = sx,
  pitch = 0,
  roll = 0,
  out = new Matrix4(),
): Matrix4 {
  scratchQuat.setFromEuler(scratchEuler.set(pitch, yaw, roll, "YXZ"));
  return out.compose(new Vector3(x, y, z), scratchQuat, new Vector3(sx, sy, sz));
}

/**
 * 색을 정점에 칠한 면들을 한 메쉬로 모은다. 정점은 면마다 따로라 각진 돌·얼음 느낌이 재질 옵션 없이 난다.
 */
export class PaintedMeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];

  add(source: BufferGeometry, matrix: Matrix4 | null, paint: Paint | null, smooth = false): this {
    const geo = source.index ? source.toNonIndexed() : source.clone();
    if (matrix) geo.applyMatrix4(matrix);
    if (!smooth) geo.computeVertexNormals();
    const pos = geo.getAttribute("position");
    const nor = geo.getAttribute("normal");
    // 칠이 없으면 이미 칠한 색을 그대로 옮긴다.
    const painted = paint === null ? geo.getAttribute("color") : null;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const nx = nor.getX(i);
      const ny = nor.getY(i);
      const nz = nor.getZ(i);
      if (painted) scratchColor.setRGB(painted.getX(i), painted.getY(i), painted.getZ(i));
      else if (typeof paint === "number") scratchColor.setHex(paint);
      else if (paint) paint(x, y, z, nx, ny, nz, scratchColor);
      this.positions.push(x, y, z);
      this.normals.push(nx, ny, nz);
      this.colors.push(scratchColor.r, scratchColor.g, scratchColor.b);
    }
    geo.dispose();
    source.dispose();
    return this;
  }

  box(x: number, y: number, z: number, w: number, h: number, d: number, paint: Paint, yaw = 0, pitch = 0, roll = 0): this {
    return this.add(new BoxGeometry(w, h, d), transformOf(x, y, z, yaw, 1, 1, 1, pitch, roll, scratchMatrix), paint);
  }

  post(x: number, y0: number, z: number, height: number, radius: number, paint: Paint, sides = 6): this {
    return this.add(new CylinderGeometry(radius * 0.82, radius, height, sides), transformOf(x, y0 + height / 2, z, 0, 1, 1, 1, 0, 0, scratchMatrix), paint);
  }

  /** 두 점을 잇는 가는 각목(밧줄·보). */
  beam(a: Vector3, b: Vector3, thickness: number, paint: Paint): this {
    const dir = new Vector3().subVectors(b, a);
    const len = dir.length();
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.divideScalar(len));
    const mid = new Vector3().addVectors(a, b).multiplyScalar(0.5);
    return this.add(new CylinderGeometry(thickness, thickness, len, 4, 1, true), scratchMatrix.compose(mid, q, new Vector3(1, 1, 1)), paint);
  }

  build(): BufferGeometry {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(this.positions), 3));
    geo.setAttribute("normal", new BufferAttribute(new Float32Array(this.normals), 3));
    geo.setAttribute("color", new BufferAttribute(new Float32Array(this.colors), 3));
    geo.computeBoundingSphere();
    return geo;
  }
}

export const SNOW = 0xf6fbff;
export const SNOW_SHADE = 0xc4dcf7;
export const ROCK_LIGHT = 0xa9bde0;
export const ROCK_DARK = 0x6a80b0;

const cSnow = new Color(SNOW);
const cSnowShade = new Color(SNOW_SHADE);
const cRockLight = new Color(ROCK_LIGHT);
const cRockDark = new Color(ROCK_DARK);

/** 위를 보는 면은 눈, 옆면은 층진 푸른 바위. */
export function paintSnowRock(x: number, y: number, z: number, _nx: number, ny: number, _nz: number, out: Color): void {
  if (ny > 0.62) {
    out.copy(cSnowShade).lerp(cSnow, Math.min(1, (ny - 0.62) * 4));
    return;
  }
  const strata = Math.sin(y * 5.2 + alpineNoise(x * 1.7 + 9, z * 1.7 + 3) * 3) * 0.5 + 0.5;
  out.copy(cRockDark).lerp(cRockLight, strata * 0.6 + Math.max(0, ny) * 0.5);
}

/** 반지름 약 1인 각진 바위. */
export function buildRockGeometry(variant: number): BufferGeometry {
  const geo = new IcosahedronGeometry(1, 2);
  const pos = geo.getAttribute("position");
  const tall = [1.35, 0.95, 1.6][variant]!;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = 0.66 + alpineNoise(x * 1.9 + variant * 17 + 5, z * 1.9 + 11) * 0.7;
    // 층마다 턱을 져서 눈이 앉는 층진 절벽으로 만든다.
    const lift = (y * 0.5 + 0.5) * 3;
    const step = Math.floor(lift) + Math.min(1, (lift - Math.floor(lift)) * 2.6);
    const inset = 1.12 - Math.floor(lift) * 0.17;
    // 아래쪽은 벽기둥처럼 길게 내려 가파른 비탈에서도 밑동이 드러나지 않는다.
    const flat = Math.hypot(x, z) || 1;
    const wide = y < 0 ? Math.min(3, 1 / flat) : 1;
    const sy = (step / 1.5 - 1) * tall * (0.8 + n * 0.25);
    pos.setXYZ(i, x * n * inset * wide, y < 0 ? sy * 3.1 : sy, z * n * inset * wide * (variant === 2 ? 0.78 : 1));
  }
  return new PaintedMeshBuilder().add(geo, null, paintSnowRock).build();
}

/** 봉우리 뿔: 밑면 반지름 1, 높이 1인 각진 첨봉. 골을 따라 눈이 흘러내린다. */
export function buildHornGeometry(seed: number): BufferGeometry {
  const sides = 9;
  const geo = new ConeGeometry(1, 1, sides, 5, true);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i) + 0.5;
    const z = pos.getZ(i);
    if (y > 0.99) {
      pos.setXYZ(i, 0.05, y, 0.04);
      continue;
    }
    const ang = Math.round(((Math.atan2(z, x) + Math.PI * 2) % (Math.PI * 2)) / ((Math.PI * 2) / sides)) % sides;
    const edge = ang % 2 === 0 ? 1.12 : 0.76;
    const k = edge + (alpineNoise(ang * 3.1 + seed * 7, y * 6 + seed) - 0.5) * 0.42;
    pos.setXYZ(i, x * k + y * 0.05, y + (alpineNoise(ang * 5.3, y * 9 + seed * 3) - 0.5) * 0.08 * (y > 0.01 ? 1 : 0), z * k + y * 0.04);
  }
  return new PaintedMeshBuilder().add(geo, null, (_x, y, _z, nx, _ny, nz, out) => {
    const lit = nx * 0.5 + nz * 0.7 + (y - 0.4) * 0.8;
    out.copy(cRockDark).lerp(cRockLight, Math.sin(y * 26) * 0.3 + 0.4);
    if (lit > 0.12) out.lerp(cSnow, Math.min(0.95, (lit - 0.12) * 4));
  }).build();
}

/** 눈 얹힌 가문비나무(높이 약 6). 가지 단마다 처마가 들려 있어 원뿔 더미로 보이지 않는다. */
export function buildSpruceGeometry(variant: number, sides = 8): BufferGeometry {
  const b = new PaintedMeshBuilder();
  b.add(new CylinderGeometry(0.13, 0.26, 1.5, 5, 1, true), transformOf(0, 0.55, 0), 0x6d4a36);
  const tiers = variant === 0 ? 5 : 4;
  const height = variant === 0 ? 6.2 : 5.1;
  const deep = new Color(variant === 0 ? 0x0f5f5a : 0x1a7050);
  const tip = new Color(variant === 0 ? 0x2f9c86 : 0x46ab74);
  for (let t = 0; t < tiers; t += 1) {
    const k = t / tiers;
    const y0 = 0.75 + (height - 1.9) * k;
    const radius = (variant === 0 ? 1.62 : 1.75) * (1 - k * 0.78);
    const h = 1.75 - k * 0.35;
    const cone = new ConeGeometry(radius, h, sides, 2, true);
    const pos = cone.getAttribute("position");
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      if (r < 0.01) continue;
      const lobe = 1 + 0.13 * Math.cos(Math.atan2(z, x) * (sides / 2)) * (r / radius);
      pos.setX(i, x * lobe);
      pos.setZ(i, z * lobe);
      // 단 끝을 살짝 들어 눈을 받친다.
      if (r > radius * 0.9) pos.setY(i, pos.getY(i) + 0.12 + 0.08 * Math.sin(Math.atan2(z, x) * 3 + t));
    }
    const base = y0;
    b.add(cone, transformOf(0, y0 + h / 2, 0, t * 0.7), (x, y, z, _nx, _ny, _nz, out) => {
      const v = (y - base) / h;
      const r = Math.hypot(x, z) / radius;
      out.copy(deep).lerp(tip, Math.min(1, r * 0.9));
      const snow = Math.sin(Math.atan2(z, x) * 3 + t * 2.1) * 0.5 + 0.5;
      if (v > 0.42) out.lerp(cSnow, 0.04 + snow * 0.42);
      else if (r > 0.8) out.lerp(cSnow, snow * 0.16);
    }, true);
  }
  return b.build();
}

/** 푸른 얼음 결정 무리(높이 약 1.9). */
export function buildIceGeometry(variant: number): BufferGeometry {
  const b = new PaintedMeshBuilder();
  const deep = new Color(0x2aa7e8);
  const pale = new Color(0xd6f6ff);
  const count = variant === 0 ? 5 : 4;
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * 6.283 + variant;
    const main = i === 0;
    const h = main ? 1.9 : 0.8 + ((i * 7 + variant * 3) % 5) * 0.16;
    const r = main ? 0.42 : 0.26;
    const off = main ? 0 : 0.42;
    const shard = new CylinderGeometry(r * 0.62, r, h, 6, 1, true);
    const lean = main ? 0.06 : 0.34;
    const m = transformOf(Math.cos(a) * off, h * 0.42, Math.sin(a) * off, -a + Math.PI / 2, 1, 1, 1, lean, 0);
    const paint: Paint = (_x, y, _z, _nx, ny, _nz, out) => {
      out.copy(deep).lerp(pale, Math.min(1, Math.max(0, y / 1.9) * 0.75 + Math.max(0, ny) * 0.3));
    };
    b.add(shard, m, paint);
    b.add(new ConeGeometry(r * 0.62, r * 1.1, 6, 1, true), m.clone().multiply(new Matrix4().makeTranslation(0, h / 2 + r * 0.55, 0)), paint);
  }
  return b.build();
}
