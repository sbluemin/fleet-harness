import { BufferAttribute, BufferGeometry, Color, DoubleSide, GLSL3, ShaderMaterial, Vector4 } from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import type { RegionSharedUniforms } from "../region-contract.js";
import { coordRandom } from "./canyon-layout.js";
import { GORGE_END_Z, GORGE_MOUTH_X, GORGE_TIP_S, GORGE_WATER_Y, STREAM, STREAM_HALF, STREAM_Y, gorgePoint } from "./canyon-shape.js";

/** 강·폭포·물보라를 재질 하나로 그린다. 종류는 정점의 `aKind`(0 강, 1 폭포, 2 물보라)로 가른다. */
export interface CanyonWaterMaterial {
  readonly material: ShaderMaterial;
  advance(dt: number, reducedMotion: boolean): void;
}

interface Fall {
  readonly lip: { readonly x: number; readonly z: number };
  readonly foot: { readonly x: number; readonly z: number };
  readonly lipY: number;
  readonly half: number;
}

const streamEnd = STREAM.at(-1)!;
/** 서쪽 큰 바위의 폭포, 남쪽 시내가 떨어지는 폭포. */
const FALLS: readonly [Fall, Fall] = [
  { lip: { x: -86, z: GORGE_END_Z }, foot: { x: -75.5, z: GORGE_END_Z }, lipY: 22.5, half: 5.6 },
  { lip: { x: streamEnd.x + 0.8, z: streamEnd.z + 2.9 }, foot: { x: streamEnd.x - 1.2, z: streamEnd.z - 5 }, lipY: STREAM_Y, half: 2.3 },
];

class WaterMesh {
  private readonly position: number[] = [];
  private readonly flow: number[] = [];
  private readonly kind: number[] = [];
  private readonly corner: number[] = [];
  private readonly index: number[] = [];

  vertex(x: number, y: number, z: number, u: number, v: number, kind: number, cx = 0, cy = 0): number {
    this.position.push(x, y, z);
    this.flow.push(u, v);
    this.kind.push(kind);
    this.corner.push(cx, cy);
    return this.kind.length - 1;
  }

  grid(first: number, rows: number, columns: number): void {
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < columns - 1; c += 1) {
        const a = first + r * columns + c;
        this.index.push(a, a + 1, a + columns, a + 1, a + columns + 1, a + columns);
      }
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(this.position), 3));
    geometry.setAttribute("aFlow", new BufferAttribute(new Float32Array(this.flow), 2));
    geometry.setAttribute("aKind", new BufferAttribute(new Float32Array(this.kind), 1));
    geometry.setAttribute("aCorner", new BufferAttribute(new Float32Array(this.corner), 2));
    geometry.setIndex(this.index);
    geometry.computeBoundingSphere();
    geometry.boundingSphere!.radius += 6;
    return geometry;
  }
}

/** 폭포 두 줄기. u는 가로(-1..1), v는 떨어진 거리(m). */
export function buildFallsGeometry(): BufferGeometry {
  const mesh = new WaterMesh();
  const rows = 22;
  const columns = 9;
  for (const { lip, foot, lipY, half } of FALLS) {
    const drop = lipY - GORGE_WATER_Y + 0.3;
    const dx = foot.x - lip.x;
    const dz = foot.z - lip.z;
    const reach = Math.hypot(dx, dz);
    let first = -1;
    for (let r = 0; r < rows; r += 1) {
      const t = r / (rows - 1);
      for (let c = 0; c < columns; c += 1) {
        const u = (c / (columns - 1)) * 2 - 1;
        const out = Math.sqrt(t) + ((1 - u * u) * 0.7) / reach;
        const across = u * half * (0.8 + 0.35 * t);
        const id = mesh.vertex(
          lip.x + dx * out - (dz / reach) * across,
          lipY - drop * t * t,
          lip.z + dz * out + (dx / reach) * across,
          u,
          drop * t * t,
          1,
        );
        if (first < 0) first = id;
      }
    }
    mesh.grid(first, rows, columns);
  }
  return mesh.build();
}

/** 강 수면과 폭포 밑 물보라. */
export function buildRiverGeometry(): BufferGeometry {
  const mesh = new WaterMesh();
  const columns = 9;
  let rows = 0;
  let first = -1;
  const span = GORGE_TIP_S + GORGE_MOUTH_X;
  for (let i = 0; i <= 140; i += 1) {
    const s = -GORGE_TIP_S + (i / 140) * span;
    const north = gorgePoint(s, false, 2.4);
    const south = gorgePoint(s, true, 2.4);
    for (let c = 0; c < columns; c += 1) {
      const u = c / (columns - 1);
      const id = mesh.vertex(
        north.x + (south.x - north.x) * u,
        GORGE_WATER_Y,
        north.z + (south.z - north.z) * u,
        u * 2 - 1,
        s,
        0,
      );
      if (first < 0) first = id;
    }
    rows += 1;
  }
  mesh.grid(first, rows, columns);

  let bank = -1;
  let along = 0;
  STREAM.forEach((p, i) => {
    const a = STREAM[Math.max(0, i - 1)]!;
    const b = STREAM[Math.min(STREAM.length - 1, i + 1)]!;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    along += i > 0 ? Math.hypot(p.x - a.x, p.z - a.z) : 0;
    // 샘은 둥글게 넓고, 끝은 폭포 머리에 맞닿는다.
    const end = i === STREAM.length - 1 ? 3 / length : 0;
    for (const u of [-1, 0, 1]) {
      const w = u * (STREAM_HALF + 0.7);
      const id = mesh.vertex(
        p.x - (b.x - a.x) * end - ((b.z - a.z) / length) * w,
        STREAM_Y,
        p.z - (b.z - a.z) * end + ((b.x - a.x) / length) * w,
        u,
        along,
        0,
      );
      if (bank < 0) bank = id;
    }
  });
  mesh.grid(bank, STREAM.length, 3);

  FALLS.forEach(({ lip, foot, half }, f) => {
    const reach = Math.hypot(foot.x - lip.x, foot.z - lip.z);
    const ux = (foot.x - lip.x) / reach;
    const uz = (foot.z - lip.z) / reach;
    const count = f === 0 ? 34 : 16;
    for (let k = 0; k < count; k += 1) {
      const i = k + f * 50;
      const out = 0.6 + coordRandom(i, 1) * 3.6;
      const across = (coordRandom(i, 2) - 0.5) * half * 3;
      const size = (1.5 + coordRandom(i, 3) * 1.7) * (f === 0 ? 1.1 : 0.8);
      const seed = coordRandom(i, 4);
      const quad = ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([cx, cy]) =>
        mesh.vertex(foot.x + ux * out - uz * across, GORGE_WATER_Y + 0.5, foot.z + uz * out + ux * across, seed, size, 2, cx, cy));
      mesh.grid(quad[0]!, 2, 2);
    }
  });
  return mesh.build();
}

const VERTEX = /* glsl */ `
in vec2 aFlow;
in float aKind;
in vec2 aCorner;
uniform float uMist;
out vec2 vFlow;
out vec2 vCorner;
out vec3 vWorld;
out float vLife;
flat out float vKind;
void main() {
  vFlow = aFlow;
  vCorner = aCorner;
  vKind = aKind;
  vLife = fract(uMist * 0.22 + aFlow.x);
  vec4 world = modelMatrix * vec4(position, 1.0);
  if (aKind > 1.5) world.y += vLife * 5.5;
  vWorld = world.xyz;
  vec4 view = viewMatrix * world;
  if (aKind > 1.5) view.xy += aCorner * aFlow.y * (0.6 + vLife * 1.5);
  gl_Position = projectionMatrix * view;
}
`;

const FRAGMENT = /* glsl */ `
in vec2 vFlow;
in vec2 vCorner;
in vec3 vWorld;
in float vLife;
flat in float vKind;
uniform float uFlow;
uniform float uNight;
uniform float uSnow;
uniform vec3 uAtmoColor;
uniform vec4 uFeet;
out vec4 fragColor;

float ripple(vec2 p) {
  return sin(p.x * 1.7 + sin(p.y * 1.1) * 1.3) * 0.5 + sin(p.y * 2.3 - p.x * 0.8 + sin(p.x * 0.9) * 1.6) * 0.5;
}

void main() {
  vec3 white = mix(vec3(0.95, 0.99, 1.0), vec3(0.20, 0.31, 0.52), uNight);
  vec3 col;
  float alpha;
  if (vKind > 1.5) {
    float r2 = dot(vCorner, vCorner);
    col = white;
    alpha = exp(-r2 * 3.2) * (1.0 - smoothstep(0.7, 1.0, r2)) * smoothstep(0.0, 0.2, vLife) * (1.0 - smoothstep(0.45, 1.0, vLife)) * mix(0.34, 0.2, uNight);
  } else if (vKind > 0.5) {
    float fall = vFlow.y - uFlow * 9.0;
    float strand = sin(vFlow.x * 11.0 + sin(vFlow.y * 0.21) * 1.1) * 0.5 + 0.5;
    float streak = sin(vFlow.x * 23.0 + sin(fall * 0.45) * 1.2) * sin(fall * 0.72 + vFlow.x * 5.0) * 0.5 + 0.5;
    vec3 body = mix(vec3(0.20, 0.70, 0.82), vec3(0.03, 0.13, 0.27), uNight);
    float foam = smoothstep(0.25, 0.85, strand * 0.5 + streak * 0.45 + smoothstep(18.0, 29.0, vFlow.y) * 0.4);
    col = mix(body, white, foam);
    alpha = (1.0 - smoothstep(0.72, 1.0, abs(vFlow.x) + (streak - 0.5) * 0.2)) * 0.94;
  } else {
    vec2 p = vWorld.xz - vec2(uFlow * 0.9, 0.0);
    float w = ripple(p * 0.9);
    float edge = abs(vFlow.x);
    vec3 deep = mix(vec3(0.010, 0.235, 0.330), vec3(0.006, 0.030, 0.085), uNight);
    vec3 shallow = mix(vec3(0.055, 0.560, 0.570), vec3(0.015, 0.090, 0.165), uNight);
    col = mix(deep, shallow, smoothstep(0.25, 0.9, edge + w * 0.08));
    float glint = smoothstep(0.62, 0.95, ripple(p * vec2(0.55, 2.3) + w * 0.8)) * smoothstep(-0.2, 0.7, ripple(p * 0.31 + 2.0));
    col = mix(col, white, glint * 0.4);
    float bank = smoothstep(0.80, 0.86, edge + w * 0.035);
    float toFoot = min(length(vWorld.xz - uFeet.xy), length(vWorld.xz - uFeet.zw) + 1.5) + step(5.0, vWorld.y) * 99.0;
    float ring = sin(toFoot * 1.9 - uFlow * 3.4 + w * 0.9) * 0.5 + 0.5;
    float churn = 1.0 - smoothstep(2.0, 5.5, toFoot + w);
    float rings = smoothstep(0.72, 0.95, ring) * (1.0 - smoothstep(5.0, 15.0, toFoot)) * 0.6;
    col = mix(col, white, clamp(bank * 0.42 + churn * 0.9 + rings, 0.0, 0.95));
    col = mix(col, mix(vec3(0.72, 0.88, 0.96), vec3(0.18, 0.30, 0.50), uNight), uSnow * 0.28);
    alpha = 0.93;
  }
  float haze = 1.0 - exp(-pow(distance(cameraPosition, vWorld) * 0.00135, 2.0));
  col = mix(col, uAtmoColor, haze);
  if (alpha < 0.01) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export function createWaterMaterial(shared: RegionSharedUniforms, centerX: number, centerZ: number): CanyonWaterMaterial {
  const uFlow = { value: 0 };
  const uMist = { value: 0 };
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      uFlow,
      uMist,
      uNight: shared.uNight,
      uSnow: shared.uSnow,
      uAtmoColor: shared.uAtmoColor as { value: Color },
      uFeet: { value: new Vector4(centerX + FALLS[0].foot.x, centerZ + FALLS[0].foot.z, centerX + FALLS[1].foot.x, centerZ + FALLS[1].foot.z) },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
  });
  return {
    material,
    advance(dt, reducedMotion) {
      // 움직임 줄이기에서는 물보라를 멈추고 물살만 천천히 흐르게 둔다.
      uFlow.value = (uFlow.value + dt * (reducedMotion ? 0.12 : 1)) % 3600;
      if (!reducedMotion) uMist.value = (uMist.value + dt) % 3600;
    },
  };
}
