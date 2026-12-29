import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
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

  private readonly uv: number[] | undefined;

  constructor(private readonly plainUv?: number) {
    if (plainUv !== undefined) this.uv = [];
  }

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
    if (this.uv && this.plainUv !== undefined) {
      // 색 대신 원본 재질을 옮기는 부품만 UV를 복사한다. 단색 도형은 무늬 없는 칸을 쓴다.
      const uv = paint === null ? geo.getAttribute("uv") : null;
      for (let i = 0; i < pos.count; i += 1) {
        this.uv.push(uv ? uv.getX(i) : this.plainUv, uv ? uv.getY(i) : this.plainUv);
      }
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
    if (this.uv) geo.setAttribute("uv", new BufferAttribute(new Float32Array(this.uv), 2));
    geo.computeBoundingSphere();
    return geo;
  }
}

export const SNOW = 0xf7fcff;
export const SNOW_SHADE = 0xc2d8ef;
export const ROCK_LIGHT = 0xcdbba8;
export const ROCK_DARK = 0x6f7a8c;

const cSnow = new Color(SNOW);
const cSnowShade = new Color(SNOW_SHADE);
const cRockMid = new Color(0x9c948e);
const cRockLight = new Color(ROCK_LIGHT);
const cRockDark = new Color(ROCK_DARK);

/** 위를 보는 면은 눈, 옆면은 면 방향과 층에 따라 밝기가 다른 화강암. */
export function paintSnowRock(x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Color): void {
  if (ny > 0.62) {
    out.copy(cSnowShade).lerp(cSnow, Math.min(1, (ny - 0.62) * 4));
    return;
  }
  const bed = alpineNoise(x * 0.85 + y * 1.3, z * 0.75 - y * 1.6);
  const sun = Math.min(1, Math.max(0, 0.34 + nx * 0.24 - nz * 0.25 + ny * 0.35 + bed * 0.28));
  if (sun < 0.5) out.copy(cRockDark).lerp(cRockMid, sun * 2);
  else out.copy(cRockMid).lerp(cRockLight, sun * 2 - 1);
}
