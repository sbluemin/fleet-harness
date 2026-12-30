import { BufferAttribute, BufferGeometry, DoubleSide, GLSL3, ShaderMaterial, Vector4 } from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import { WATER_NOISE_GLSL, WATER_SURFACE_GLSL } from "../../water-shaders.js";
import type { RegionStageContext } from "../region-contract.js";
import { FALLS, coordRandom } from "./canyon-layout.js";
import { GORGE_MOUTH_X, GORGE_TIP_S, GORGE_WATER_Y, STREAM, STREAM_HALF, STREAM_Y, gorgePoint } from "./canyon-shape.js";

/** 강·폭포·물보라를 재질 하나로 그린다. 종류는 정점의 `aKind`(0 강, 1 폭포, 2 물보라)로 가른다. */
export interface CanyonWaterMaterial {
  readonly material: ShaderMaterial;
  advance(dt: number, reducedMotion: boolean): void;
}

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

// Blender에서 빚은 폭포 단면. 중심·반폭은 폭포 반폭에 대한 비율이고 앞으로 나온 거리는 m다.
const FALL_SECTIONS = [
  [-0.937, 0.058, 0.06], [-0.789, 0.08, 0.24], [-0.595, 0.119, 0.12],
  [-0.413, 0.048, 0.48], [-0.219, 0.149, 0.29], [0.037, 0.112, 0.08],
  [0.249, 0.076, 0.55], [0.449, 0.125, 0.14], [0.694, 0.1, 0.38],
  [0.884, 0.055, 0.11], [0.979, 0.023, 0.43],
] as const;

export function buildFallsGeometry(): BufferGeometry {
  const mesh = new WaterMesh();
  const rows = 25;
  const columns = 7;
  for (const { lip, foot, lipY, half } of FALLS) {
    const drop = lipY - GORGE_WATER_Y + 0.3;
    const dx = foot.x - lip.x;
    const dz = foot.z - lip.z;
    const reach = Math.hypot(dx, dz);
    FALL_SECTIONS.forEach(([center, width, lead], i) => {
      let first = -1;
      for (let r = 0; r < rows; r += 1) {
        const t = r / (rows - 1);
        for (let c = 0; c < columns; c += 1) {
          const a = (c / (columns - 1) - 0.5) * Math.PI;
          const fan = width * Math.sin(a) * (1.24 + 0.14 * Math.sin(i + 9 * t));
          const u = (center + fan) * (0.84 + 0.29 * t);
          const bulge = Math.cos(a) * width * 3 + lead * (0.42 + 0.58 * t);
          const out = Math.sqrt(t) + ((1 - u * u) * 0.7 + bulge) / reach;
          const id = mesh.vertex(
            lip.x + dx * out - (dz / reach) * u * half,
            lipY - drop * t * t,
            lip.z + dz * out + (dx / reach) * u * half,
            u * half, drop * t * t, 1, Math.sin(a), t,
          );
          if (first < 0) first = id;
        }
      }
      mesh.grid(first, rows, columns);
    });
  }
  return mesh.build();
}

/** 강 수면과 폭포 밑 물보라. */
export function buildRiverGeometry(groundHeight: RegionStageContext["groundHeight"]): BufferGeometry {
  const mesh = new WaterMesh();
  const columns = 29;
  let rows = 0;
  let first = -1;
  const span = GORGE_TIP_S + GORGE_MOUTH_X;
  const tipX = gorgePoint(-GORGE_TIP_S, false, 0).x;
  for (let i = 0; i <= 200; i += 1) {
    const s = -GORGE_TIP_S + (i / 200) * span;
    const north = gorgePoint(s, false, 2.4);
    const south = gorgePoint(s, true, 2.4);
    // 물가의 모래턱부터 잰 거리. 선반길이 강 쪽으로 나온 부분과 둥근 못 끝도 따라간다.
    const width = south.z - north.z;
    const margin = (sign: number, z: number) => {
      let d = 0;
      while (d < width * 0.5 && groundHeight(north.x, z + sign * d) > GORGE_WATER_Y) d += 0.35;
      return d;
    };
    const left = margin(1, north.z);
    const right = margin(-1, south.z);
    for (let c = 0; c < columns; c += 1) {
      const u = c / (columns - 1);
      const x = north.x + (south.x - north.x) * u;
      const z = north.z + (south.z - north.z) * u;
      const id = mesh.vertex(
        x, GORGE_WATER_Y, z,
        u * 2 - 1,
        s,
        0,
        Math.min(1, Math.max(0, (GORGE_WATER_Y - groundHeight(x, z)) / 1.5)),
        Math.min(u * width - left, (1 - u) * width - right, x - tipX),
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
    for (let c = -4; c <= 4; c++) {
      const u = c / 4;
      const w = u * (STREAM_HALF + 0.7);
      const id = mesh.vertex(
        p.x - (b.x - a.x) * end - ((b.z - a.z) / length) * w,
        STREAM_Y,
        p.z - (b.z - a.z) * end + ((b.x - a.x) / length) * w,
        u,
        along,
        0, 0.64, STREAM_HALF - Math.abs(w),
      );
      if (bank < 0) bank = id;
    }
  });
  mesh.grid(bank, STREAM.length, 9);

  FALLS.forEach(({ lip, foot, half }, f) => {
    const reach = Math.hypot(foot.x - lip.x, foot.z - lip.z);
    const ux = (foot.x - lip.x) / reach;
    const uz = (foot.z - lip.z) / reach;
    const count = f === 0 ? 92 : 46;
    for (let k = 0; k < count; k += 1) {
      const i = k + f * 100;
      const out = 0.3 + coordRandom(i, 1) * 1.5;
      const across = (coordRandom(i, 2) - 0.5) * half * 2.35;
      const size = (0.045 + coordRandom(i, 3) ** 3 * 0.94) * (f === 0 ? 1.0 : 0.74);
      const seed = coordRandom(i, 4);
      const quad = ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([cx, cy]) =>
        mesh.vertex(foot.x + ux * out - uz * across, GORGE_WATER_Y + 0.07, foot.z + uz * out + ux * across, seed, size, 2, cx, cy));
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
  vLife = fract(uMist * (0.68 + 0.44 * aFlow.x) + aFlow.x);
  vec4 world = modelMatrix * vec4(position, 1.0);
  if (aKind > 1.5) {
    world.y += vLife * (1.0 - vLife) * mix(7.8, 1.8, aFlow.y);
    world.xz += vec2(cos(aFlow.x * 37.0), sin(aFlow.x * 37.0)) * vLife * 1.8;
  }
  if (aKind == 1.0) {
    // 갈라지는 가장자리가 낙수와 함께 흔들리고 발치에서 살짝 퍼진다.
    float drift = aCorner.y * 24.0 - uMist * 5.1;
    float spread = aCorner.y * (0.025 + 0.11 * pow(aCorner.y, 4.0));
    world.xz += spread * vec2(sin(drift + aFlow.x * 3.0), cos(1.7 * drift + aFlow.x * 2.4));
  }
  vWorld = world.xyz;
  vec4 view = viewMatrix * world;
  if (aKind > 1.5) view.xy += aCorner * aFlow.y * (0.55 + vLife * 0.85);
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
uniform float uSunset;
${WATER_NOISE_GLSL}
${WATER_SURFACE_GLSL}
out vec4 fragColor;

void main() {
  vec3 white = mix(vec3(0.95, 0.99, 1.0), vec3(0.20, 0.31, 0.52), uNight);
  vec3 col;
  float alpha;
  if (vKind > 1.5) {
    float r2 = dot(vCorner, vCorner);
    col = white;
    float puff = mix(1.0, exp(-r2 * 2.8), smoothstep(0.09, 0.46, vFlow.y));
    alpha = puff * (1.0 - smoothstep(0.5, 1.0, r2)) * smoothstep(0.0, 0.12, vLife) * (1.0 - smoothstep(0.36, 1.0, vLife)) * 0.78;
  } else if (vKind > 0.5) {
    // 흐름의 좌표를 낙하 시간에 맞춰 늘려 아래쪽에서 물살이 빨라진다.
    float fall = sqrt(max(0.0, vFlow.y) + 0.12) - uFlow * 2.15;
    vec2 q = vec2(vFlow.x * 2.1 + 0.23 * sin(3.0 * fall + vFlow.x), fall * 2.6);
    float roll = vnoise(q);
    float fleck = vnoise(q * vec2(3.7, 2.1) + roll);
    float edge = abs(vCorner.x);
    float foam = smoothstep(0.43, 0.94, 0.49 * roll + 0.43 * fleck + 0.18 * edge + 0.23 * pow(vCorner.y, 9.0));
    vec3 body = mix(vec3(0.085, 0.52, 0.57), vec3(0.02, 0.10, 0.20), uNight);
    col = mix(body, white, 0.13 + 0.83 * foam);
    // 수면 아래까지 뻗은 물막 끝을 가리고, 물줄기마다 다른 높이에서 포말로 바꾼다.
    float height = vWorld.y - ${GORGE_WATER_Y.toFixed(2)};
    float landing = smoothstep(0.0, 0.36 + 0.82 * fleck, height + 0.36 * (roll - 0.5));
    float side = 1.0 - smoothstep(0.52, 1.08, edge + (fleck - 0.5) * 0.66);
    alpha = landing * side * (0.81 + 0.18 * foam);
  } else {
    vec2 p = vWorld.xz;
    vec3 viewDir = normalize(cameraPosition - vWorld);
    float dist = distance(cameraPosition, vWorld);
    bool plateau = vWorld.y > 5.0;
    vec2 flow = plateau ? vec2(vFlow.y, vFlow.x * 2.8) : p;
    WaterRipples w = waterRipples(flow, uFlow * (plateau ? 1.45 : 0.78), dist);
    float wet = vCorner.y + (vnoise(p * 0.74) - 0.5) * 0.64 + w.swell * 0.19;
    float shelf = 1.0 - smoothstep(-0.35, plateau ? 2.1 : 5.8, wet);
    float shore = max((1.0 - vCorner.x) * 0.86, shelf) + 0.045 * w.fleck;
    vec3 body = mix(vec3(0.008, 0.19, 0.265), vec3(0.09, 0.49, 0.42), smoothstep(0.02, 0.85, shore));
    vec3 light = mix(vec3(1.40, 0.91, 0.56), vec3(1.05, 0.68, 0.46), uSunset);
    light = mix(light, vec3(0.05, 0.10, 0.18), uNight);
    body = mix(mix(body, vec3(0.32, 0.27, 0.26), uSunset * 0.6), vec3(0.013, 0.065, 0.13), uNight);
    col = waterBed(p, w, shore, body, light);
    vec3 n = normalize(vec3(-w.tilt.x, 1.0, -w.tilt.y));
    float fresnel = pow(1.0 - clamp(dot(viewDir, n), 0.0, 1.0), 3.0);
    vec3 sky = mix(vec3(0.64, 0.88, 0.98), vec3(1.0, 0.64, 0.38), uSunset);
    col = mix(col, mix(sky, white, uNight), fresnel * 0.44);
    float west = length((p - uFeet.xy) * vec2(1.0, 0.58));
    float south = length((p - uFeet.zw) * vec2(1.0, 1.6));
    float impact = plateau ? 99.0 : min(west, south) + w.swell * 1.4;
    float churn = 1.0 - smoothstep(1.8, 6.9, impact + w.fleck * 0.86);
    float bubbles = smoothstep(0.1, 0.8, w.fleck + 0.24 * sin(impact * 4.0 - uFlow * 3.5));
    float foam = waterWash(shore, w) + churn * (0.42 + 0.51 * bubbles + 0.17 * w.swell);
    foam += bubbles * (1.0 - smoothstep(3.0, 10.0, impact)) * 0.21;
    col = mix(col, white, clamp(foam, 0.0, 0.92));
    col = mix(col, mix(vec3(0.72, 0.88, 0.96), vec3(0.18, 0.30, 0.50), uNight), uSnow * 0.28);
    alpha = mix(0.91, 0.64, smoothstep(0.74, 1.12, shore));
  }
  float haze = 1.0 - exp(-pow(distance(cameraPosition, vWorld) * 0.00135, 2.0));
  col = mix(col, uAtmoColor, haze);
  if (alpha < 0.01) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export function createWaterMaterial(ctx: RegionStageContext): CanyonWaterMaterial {
  const { uniforms: shared, placement: { x: centerX, z: centerZ } } = ctx;
  const uFlow = { value: 0 };
  const uMist = { value: 0 };
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    forceSinglePass: true,
    uniforms: {
      uFlow,
      uMist,
      uBed: { value: ctx.gravelTile },
      uSunset: shared.uSunset,
      uNight: shared.uNight,
      uSnow: shared.uSnow,
      uAtmoColor: shared.uAtmoColor,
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
