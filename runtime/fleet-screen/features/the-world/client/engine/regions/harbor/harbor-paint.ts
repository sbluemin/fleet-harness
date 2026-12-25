import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  LatheGeometry,
  Matrix3,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
} from "three";
import type { RegionSharedUniforms } from "../region-contract.js";

/**
 * 항구 소품을 정점 색 하나의 재질로 모으는 도구. 배·등대·그물·바위가 셰이더 프로그램 하나를 나눠 쓴다.
 *
 * `aFx` = (밤 불빛, 바람 흔들림, 날갯짓).
 */

export type Vec3 = readonly [number, number, number];
export type Fx = readonly [glow: number, sway: number, flap: number];
/** 꼭짓점마다 색을 고르는 함수. 좌표는 부품 자신의 좌표다. */
export type Paint = number | ((p: Vector3, n: Vector3, out: Color) => void);

const NO_FX: Fx = [0, 0, 0];
export const GLOW: Fx = [1, 0, 0];

export interface PaintKit {
  frame(x: number, y: number, z: number, ry: number, draw: () => void, scale?: number): void;
  geometry(geo: BufferGeometry, paint: Paint, at?: Vec3, rot?: Vec3, scale?: Vec3, fx?: Fx | ((p: Vector3) => Fx)): void;
  box(paint: Paint, at: Vec3, size: Vec3, rot?: Vec3, fx?: Fx): void;
  cylinder(paint: Paint, at: Vec3, rTop: number, rBottom: number, height: number, sides?: number, rot?: Vec3, fx?: Fx): void;
  cone(paint: Paint, at: Vec3, r: number, height: number, sides?: number, rot?: Vec3): void;
  ball(paint: Paint, at: Vec3, size: Vec3, detail?: number, rot?: Vec3, fx?: Fx): void;
  ring(paint: Paint, at: Vec3, r: number, tube: number, rot?: Vec3, sides?: number): void;
  lathe(paint: Paint, profile: readonly (readonly [number, number])[], sides: number, at?: Vec3, fx?: Fx): void;
  /** 두 점을 잇는 막대. 밧줄·돛대·난간에 쓴다. */
  rod(paint: Paint, from: Vec3, to: Vec3, r: number, sides?: number): void;
  indexCount(): number;
  build(): BufferGeometry;
}

export function createPaintKit(): PaintKit {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const effects: number[] = [];
  const indices: number[] = [];
  const frames: Matrix4[] = [new Matrix4()];
  const p = new Vector3();
  const n = new Vector3();
  const local = new Vector3();
  const c = new Color();
  const m = new Matrix4();
  const nm = new Matrix3();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);

  function append(geo: BufferGeometry, paint: Paint, matrix: Matrix4, fx: Fx | ((p: Vector3) => Fx)): void {
    m.multiplyMatrices(frames[frames.length - 1]!, matrix);
    nm.getNormalMatrix(m);
    const base = positions.length / 3;
    const pos = geo.getAttribute("position");
    const nor = geo.getAttribute("normal");
    if (typeof paint === "number") c.setHex(paint);
    for (let i = 0; i < pos.count; i += 1) {
      local.fromBufferAttribute(pos, i);
      n.fromBufferAttribute(nor, i);
      if (typeof paint !== "number") paint(local, n, c);
      const e = typeof fx === "function" ? fx(local) : fx;
      p.copy(local).applyMatrix4(m);
      n.applyMatrix3(nm).normalize();
      positions.push(p.x, p.y, p.z);
      normals.push(n.x, n.y, n.z);
      colors.push(c.r, c.g, c.b);
      effects.push(e[0], e[1], e[2]);
    }
    if (geo.index) for (let i = 0; i < geo.index.count; i += 1) indices.push(base + geo.index.getX(i));
    else for (let i = 0; i < pos.count; i += 1) indices.push(base + i);
    geo.dispose();
  }

  function place(at: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Matrix4 {
    return new Matrix4().compose(
      new Vector3(...at),
      new Quaternion().setFromEuler(new Euler(rot[0], rot[1], rot[2])),
      new Vector3(...scale),
    );
  }

  const kit: PaintKit = {
    frame(x, y, z, ry, draw, scale = 1) {
      frames.push(new Matrix4().multiplyMatrices(frames[frames.length - 1]!, place([x, y, z], [0, ry, 0], [scale, scale, scale])));
      draw();
      frames.pop();
    },
    geometry(geo, paint, at, rot, scale, fx = NO_FX) {
      append(geo, paint, place(at, rot, scale), fx);
    },
    box(paint, at, size, rot, fx = NO_FX) {
      append(new BoxGeometry(...size), paint, place(at, rot), fx);
    },
    cylinder(paint, at, rTop, rBottom, height, sides = 8, rot, fx = NO_FX) {
      append(new CylinderGeometry(rTop, rBottom, height, sides), paint, place(at, rot), fx);
    },
    cone(paint, at, r, height, sides = 8, rot) {
      append(new ConeGeometry(r, height, sides), paint, place(at, rot), NO_FX);
    },
    ball(paint, at, size, detail = 8, rot, fx = NO_FX) {
      append(new SphereGeometry(0.5, detail, Math.max(4, Math.round(detail * 0.7))), paint, place(at, rot, size), fx);
    },
    ring(paint, at, r, tube, rot = [Math.PI / 2, 0, 0], sides = 12) {
      append(new TorusGeometry(r, tube, 5, sides), paint, place(at, rot), NO_FX);
    },
    lathe(paint, profile, sides, at, fx = NO_FX) {
      append(new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), sides), paint, place(at), fx);
    },
    rod(paint, from, to, r, sides = 5) {
      const a = new Vector3(...from);
      const d = new Vector3(...to).sub(a);
      const len = d.length();
      q.setFromUnitVectors(up, d.clone().normalize());
      append(
        new CylinderGeometry(r, r, len, sides),
        paint,
        new Matrix4().compose(a.addScaledVector(d, 0.5), q, new Vector3(1, 1, 1)),
        NO_FX,
      );
    },
    indexCount: () => indices.length,
    build() {
      const geo = new BufferGeometry();
      geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
      geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
      geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
      geo.setAttribute("aFx", new BufferAttribute(new Float32Array(effects), 3));
      geo.setIndex(indices);
      geo.computeBoundingSphere();
      return geo;
    },
  };
  return kit;
}

export function createPaintMaterial(uniforms: RegionSharedUniforms): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.02 });
  material.customProgramCacheKey = () => "the-world-harbor-paint-v1";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uTime"] = uniforms.uTime;
    shader.uniforms["uNight"] = uniforms.uNight;
    shader.uniforms["uSnow"] = uniforms.uSnow;
    shader.vertexShader = `attribute vec3 aFx;\nuniform float uTime;\nvarying vec3 vPaintPos;\nvarying float vPaintUp;\nvarying float vPaintGlow;\n${shader.vertexShader}`
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        vec3 paintAt = (modelMatrix * vec4(position, 1.0)).xyz;
        float gust = sin(uTime * 1.7 + paintAt.x * 0.35 + paintAt.z * 0.22) + 0.45 * sin(uTime * 3.9 + paintAt.z * 0.9);
        transformed.xz += aFx.y * gust * vec2(0.11, 0.06);
        transformed.y += aFx.z * sin(uTime * 6.2 + modelMatrix[3][0] * 0.4 + modelMatrix[3][1]);
        vPaintPos = paintAt;
        vPaintUp = normalize(mat3(modelMatrix) * objectNormal).y;
        vPaintGlow = aFx.x;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vPaintPos;\nvarying float vPaintUp;\nvarying float vPaintGlow;\n${shader.fragmentShader}`
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 붓이 두 번 지나간 듯한 낮은 대비의 얼룩으로 단색 면을 풀어 준다.
        float brush = sin(vPaintPos.x * 2.3 + sin(vPaintPos.y * 3.1 + vPaintPos.z * 1.7) * 1.4)
          * cos(vPaintPos.z * 2.7 - vPaintPos.y * 1.9);
        diffuseColor.rgb *= 1.0 + brush * 0.055;
        float paintSnow = smoothstep(0.45, 0.88, vPaintUp + brush * 0.08) * uSnow * (1.0 - vPaintGlow)
          * smoothstep(0.0, 0.35, vPaintPos.y);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.93, 0.96, 1.0), vec3(0.66, 0.78, 0.96), uNight), paintSnow * 0.84);
        `,
      )
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `
        #include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(1.0, 0.58, 0.16) * vPaintGlow * (0.08 + 0.95 * smoothstep(0.12, 0.62, uNight));
        `,
      );
  };
  return material;
}
