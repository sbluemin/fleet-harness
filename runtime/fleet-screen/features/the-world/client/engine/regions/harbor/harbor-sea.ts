import { BufferAttribute, BufferGeometry, Color, GLSL3, ShaderMaterial, Vector3, Vector4 } from "three";
import { brookProfile } from "../../brook-geometry.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import type { RegionFrame, RegionSharedUniforms } from "../region-contract.js";
import { REGION_PLACEMENTS, WORLD_WATER_Y } from "../region-layout.js";
import { LAMP_POSTS, LIGHTHOUSE, shoreDistance, smooth } from "./harbor-ground.js";

/**
 * 바다와 강어귀 수면. 정점의 `aSea`가 (물가까지의 거리, 강물 비율, 파도 세기)를 들고 있어
 * 물가 포말과 수심 색이 땅의 해안선과 같은 값에서 나온다.
 */

const PLACE = REGION_PLACEMENTS.harbor;
const LIGHT_COUNT = 9;
/** 시냇물 수면이 끝나는 자리와 겹쳐 서로 옅어지는 구간. */
const RIVER_START = -124;
const RIVER_GRID_START = -38;
const INNER = { x0: RIVER_GRID_START, x1: 134, z: 330 } as const;

const SEA_VERTEX = /* glsl */ `
in vec3 aSea;
uniform float uTime;
out vec3 vWorld;
out vec3 vSea;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  float swell = sin(wp.x * 0.21 + uTime * 0.85 + sin(wp.z * 0.07) * 1.6) * 0.062
    + sin(wp.z * 0.34 - wp.x * 0.16 + uTime * 1.25) * 0.034;
  wp.y += swell * aSea.z;
  vWorld = wp.xyz;
  vSea = aSea;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SEA_FRAGMENT = /* glsl */ `
in vec3 vWorld;
in vec3 vSea;
out vec4 fragColor;

uniform float uTime;
uniform float uNight;
uniform float uSnow;
uniform float uSunset;
uniform float uRain;
uniform vec3 uSunDir;
uniform vec4 uLights[${LIGHT_COUNT}];
uniform vec3 fogColor;
uniform float fogDensity;

vec2 hash22(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}
float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float cellEdge(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  float md2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 r = g + 0.16 + 0.68 * hash22(n + g) - f;
      float d = dot(r, r);
      if (d < md) { md2 = md; md = d; } else if (d < md2) { md2 = d; }
    }
  }
  return sqrt(md2) - sqrt(md);
}

void main() {
  vec2 p = vWorld.xz;
  float river = vSea.y;
  vec3 toCam = cameraPosition - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  // 먼 바다에서는 화소보다 가는 결을 거둬 반짝임이 들끓지 않게 한다.
  float fine = 1.0 - smoothstep(45.0, 170.0, dist);
  float mid = 1.0 - smoothstep(160.0, 620.0, dist);
  float night = smoothstep(0.46, 0.94, uNight);

  float wobble = (vnoise(p * 0.55) - 0.5) * 1.1 + (vnoise(p * 1.9) - 0.5) * 0.35;
  float d = vSea.x + wobble * mix(1.0, 0.25, river);
  float alongRiver = smoothstep(246.0, 252.0, p.x);
  float edge = smoothstep(0.0, mix(0.65, 0.4, river), d) * alongRiver;
  if (edge < 0.01) discard;

  // 물결: 바다는 해안으로 밀려오고, 강물은 하류로 흐른다.
  vec2 drift = vec2(uTime * 0.55, uTime * 0.18);
  float n1 = vnoise(p * vec2(0.34, 0.22) + drift);
  float n2 = vnoise(p * vec2(0.92, 0.61) + drift.yx * vec2(-1.4, 1.9) + n1 * 1.7);
  float n3 = mix(0.5, vnoise(p * 2.3 + drift * 2.1), fine);
  float flow = sin((p.x - uTime * 0.62) * 1.85 + (p.y - 14.0) * 2.4);
  float chop = (n1 * 0.52 + n2 * 0.33 + n3 * 0.15) * 2.0 - 1.0;
  chop = mix(chop, flow * 0.34 + chop * 0.4, river);
  vec3 N = normalize(vec3(-chop * 0.16, 1.0, (n2 - n1) * 0.24));

  float depth = 1.0 - exp(-max(d, 0.0) * mix(0.052, 0.5, river));
  vec3 shallow = mix(vec3(0.17, 0.74, 0.62), vec3(0.24, 0.73, 0.58), river);
  vec3 middle = vec3(0.030, 0.47, 0.62);
  vec3 deep = mix(vec3(0.018, 0.205, 0.47), vec3(0.038, 0.29, 0.48), river);
  vec3 day = mix(mix(shallow, middle, smoothstep(0.05, 0.48, depth)), deep, smoothstep(0.42, 0.98, depth));
  vec3 dusk = mix(vec3(0.50, 0.42, 0.36), vec3(0.17, 0.17, 0.33), smoothstep(0.05, 0.9, depth));
  vec3 dark = mix(vec3(0.030, 0.150, 0.190), vec3(0.010, 0.034, 0.098), smoothstep(0.05, 0.8, depth));
  vec3 col = mix(mix(day, dusk, uSunset * 0.82), dark, night);
  col = mix(col, col * vec3(0.80, 0.90, 0.98) + vec3(0.02, 0.04, 0.05), uRain * 0.45 + uSnow * 0.22);

  // 넓은 해류 얼룩이 수평선까지 단색 판으로 보이지 않게 한다.
  float current = vnoise(p * vec2(0.012, 0.028) + vec2(uTime * 0.008, 0.0)) - 0.5;
  col *= 1.0 + current * 0.34 * depth + chop * 0.13 * mix(0.35, 1.0, mid);

  // 얕은 물의 햇살 그물.
  if (fine > 0.01 && d < 26.0) {
    float lace = 1.0 - smoothstep(0.02, 0.17, cellEdge(p * 0.52 + vec2(n1, n2) * 0.9 + uTime * 0.05));
    float sunLace = lace * (1.0 - smoothstep(4.0, 26.0, d)) * smoothstep(0.4, 2.4, d) * fine;
    col = mix(col, mix(vec3(0.78, 0.98, 0.92), vec3(0.98, 0.76, 0.50), uSunset), sunLace * 0.30 * (1.0 - night * 0.86) * (1.0 - uRain * 0.6));
  }

  // 해변으로 밀려왔다 스러지는 세 겹 물띠.
  float reach = d + sin(uTime * 0.55 + p.y * 0.09) * 0.55;
  float phase = fract(reach * 0.21 + uTime * 0.105 + n1 * 0.16);
  float roll = smoothstep(0.70, 0.92, phase) * (1.0 - smoothstep(0.92, 1.0, phase));
  float ragged = smoothstep(0.24, 0.62, vnoise(p * vec2(0.8, 0.55) + vec2(uTime * 0.12, 0.0)) + roll * 0.30);
  float rollers = roll * ragged * smoothstep(14.5, 3.0, d) * smoothstep(0.1, 1.2, d);
  float lip = 1.0 - smoothstep(0.10, 0.62, abs(d - 0.50 - 0.28 * sin(uTime * 0.7 + p.y * 0.16)));
  float foam = max(rollers * 0.86, lip * mix(0.80, 0.34, river)) * (1.0 - river * 0.6);

  // 열린 바다의 짧은 흰 물마루.
  float crest = smoothstep(0.66, 0.80, n1 * 0.62 + n2 * 0.38) * smoothstep(0.52, 0.72, vnoise(p * vec2(1.5, 0.42) + drift * 1.6));
  foam = max(foam, crest * smoothstep(12.0, 34.0, d) * (0.50 + uRain * 0.3) * mid * mix(0.35, 1.0, fine));
  vec3 foamCol = mix(mix(vec3(0.95, 0.99, 0.98), vec3(1.0, 0.82, 0.66), uSunset * 0.8), vec3(0.20, 0.33, 0.50), night);
  col = mix(col, foamCol, foam * mix(1.0, 0.66, night));

  // 하늘 반사: 수평선 색으로 스며들어 바다와 하늘이 이어진다.
  float fres = pow(1.0 - max(dot(N, V), 0.0), 4.2);
  vec3 sky = mix(fogColor, mix(vec3(0.46, 0.78, 0.96), vec3(0.05, 0.11, 0.24), night), 0.42);
  sky = mix(sky, vec3(0.98, 0.66, 0.44), uSunset * 0.42);
  col = mix(col, sky, clamp(fres, 0.0, 1.0) * mix(0.46, 0.34, night) * (1.0 - foam));

  // 햇빛·달빛 길.
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  float sparkle = smoothstep(0.52, 0.86, n2 * 0.55 + n3 * 0.45);
  float sun = pow(max(dot(N, H), 0.0), 90.0) * (0.35 + sparkle) * (1.0 - uRain * 0.8);
  vec3 moonH = normalize(normalize(vec3(0.62, 0.42, -0.30)) + V);
  float moon = pow(max(dot(N, moonH), 0.0), 70.0) * (0.25 + sparkle) * night;
  col += mix(vec3(1.0, 0.98, 0.88), vec3(1.0, 0.66, 0.36), uSunset) * sun * 0.62 * (1.0 - night);
  col += vec3(0.42, 0.60, 0.92) * moon * 0.55 * (1.0 - uRain * 0.7);

  // 부두 등불이 물 위에 길게 풀린다.
  float lampGate = smoothstep(0.14, 0.55, uNight);
  if (lampGate > 0.01 && dist < 260.0) {
    vec3 warm = vec3(0.0);
    vec2 view = normalize(toCam.xz + vec2(1e-4));
    for (int i = 0; i < ${LIGHT_COUNT}; i++) {
      vec2 q = p - uLights[i].xy;
      float toward = dot(q, view);
      float side = abs(q.x * view.y - q.y * view.x) + chop * 0.7;
      float streak = exp(-side * side * 0.75) * smoothstep(-1.5, 1.0, toward) * exp(-max(toward, 0.0) / uLights[i].z);
      float pool = exp(-dot(q, q) * 0.045) * 0.18;
      warm += vec3(1.0, 0.55, 0.14) * uLights[i].w * (streak * (0.35 + 0.9 * sparkle) + pool);
    }
    col += min(warm, vec3(0.80, 0.44, 0.12)) * lampGate * 0.72 * (1.0 - foam * 0.5);
  }

  if (uRain > 0.01 && fine > 0.01) {
    vec2 rp = p * 1.5;
    vec2 cell = floor(rp);
    vec2 rnd = hash22(cell);
    float ph = fract(uTime * 1.4 + rnd.x * 3.7 + rnd.y * 5.3);
    float ring = smoothstep(0.05, 0.0, abs(length(fract(rp) - 0.5 - (rnd - 0.5) * 0.5) - ph * 0.42)) * (1.0 - ph) * (1.0 - ph);
    col = mix(col, mix(vec3(0.88, 0.96, 0.99), vec3(0.30, 0.44, 0.64), uNight), ring * uRain * fine * 0.5);
  }

  float alpha = edge * mix(mix(0.62, 0.70, river), 0.985, smoothstep(0.0, mix(15.0, 2.2, river), d));
  alpha = max(alpha, edge * foam * 0.95);

  // 상류는 시냇물처럼 얼고, 어귀에서는 살얼음 조각으로 흩어진다. 바다는 얼지 않는다.
  if (uSnow > 0.005 && river > 0.01) {
    float floe = cellEdge(p * 0.62 + vec2(1.4, -2.1));
    float cover = smoothstep(0.02, 0.10, floe - (1.0 - river) * 0.42) * smoothstep(0.02, 0.35, river);
    float ice = cover * smoothstep(0.06, 0.86, uSnow);
    vec3 iceCol = mix(mix(vec3(0.44, 0.70, 0.87), vec3(0.84, 0.92, 0.97), n2), mix(vec3(0.07, 0.15, 0.29), vec3(0.24, 0.34, 0.50), n2), night);
    col = mix(col, iceCol, ice);
    alpha = mix(alpha, edge * 0.96, ice);
  }

  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
  float fog = 1.0 - exp(-fogDensity * fogDensity * dist * dist);
  // 수평선 바로 앞에서는 남은 차이까지 지워 바다 끝이 선으로 잘려 보이지 않게 한다.
  fog = max(fog, smoothstep(720.0, 1080.0, dist));
  fragColor.rgb = mix(fragColor.rgb, fogColor, fog);
}
`;

export interface SeaSurface {
  readonly material: ShaderMaterial;
  update(frame: RegionFrame): void;
}

export function createSeaSurface(uniforms: RegionSharedUniforms): SeaSurface {
  const lights = [
    ...LAMP_POSTS.slice(4, 4 + LIGHT_COUNT - 1).map((l) => new Vector4(PLACE.x + l.x, PLACE.z + l.z, 5.5, 1)),
    new Vector4(PLACE.x + LIGHTHOUSE.x + 14, PLACE.z + LIGHTHOUSE.z, 26, 0.8),
  ];
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: {
      uTime: uniforms.uTime,
      uNight: uniforms.uNight,
      uSnow: uniforms.uSnow,
      uSunset: uniforms.uSunset,
      uRain: { value: 0 },
      uSunDir: { value: new Vector3(0.5, 0.85, 0.4) },
      uLights: { value: lights },
      fogColor: { value: new Color() },
      fogDensity: { value: 0 },
    },
    vertexShader: SEA_VERTEX,
    fragmentShader: SEA_FRAGMENT,
  });
  return {
    material,
    update(frame) {
      material.uniforms["uRain"]!.value = frame.rain;
      (material.uniforms["uSunDir"]!.value as Vector3).copy(frame.sunDir);
    },
  };
}

/** 띠마다 다른 간격으로 채운 격자 축. */
function axis(start: number, bands: readonly (readonly [end: number, step: number])[]): number[] {
  const out = [start];
  let at = start;
  for (const [end, step] of bands) {
    const count = Math.max(1, Math.round((end - at) / step));
    for (let i = 1; i <= count; i += 1) out.push(at + ((end - at) * i) / count);
    at = end;
  }
  return out;
}

function createSeaGrid(
  grids: readonly { readonly xs: readonly number[]; readonly zs: readonly number[]; skip?(x: number, z: number): boolean }[],
  riverStep: number,
): BufferGeometry {
  const positions: number[] = [];
  const sea: number[] = [];
  const indices: number[] = [];
  const push = (x: number, z: number, d: number, river: number): number => {
    const calm = smooth(0, 14, INNER.x1 - x) * smooth(0, 14, INNER.z - Math.abs(z));
    positions.push(x, WORLD_WATER_Y, z);
    sea.push(d, river, smooth(1, 24, d) * calm);
    return positions.length / 3 - 1;
  };

  for (const { xs, zs, skip } of grids) {
    const distances = xs.map((x) => zs.map((z) => shoreDistance(x, z)));
    const ids = xs.map(() => zs.map(() => -1));
    const vertex = (i: number, j: number): number => {
      if (ids[i]![j]! < 0) {
        const x = xs[i]!;
        const z = zs[j]!;
        const nearRiver = 1 - smooth(14, 40, Math.abs(z - 13));
        ids[i]![j] = push(x, z, distances[i]![j]!, (1 - smooth(-26, 10, x)) * nearRiver);
      }
      return ids[i]![j]!;
    };
    for (let i = 0; i + 1 < xs.length; i += 1) {
      for (let j = 0; j + 1 < zs.length; j += 1) {
        if (skip?.((xs[i]! + xs[i + 1]!) / 2, (zs[j]! + zs[j + 1]!) / 2)) continue;
        const best = Math.max(distances[i]![j]!, distances[i + 1]![j]!, distances[i]![j + 1]!, distances[i + 1]![j + 1]!);
        if (best < -0.6) continue;
        const a = vertex(i, j);
        const b = vertex(i + 1, j);
        const c = vertex(i, j + 1);
        const d = vertex(i + 1, j + 1);
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  if (riverStep > 0) {
    // 상류는 중심선을 따라가는 띠다. 격자가 시작하는 x에서 끝난다.
    const across = [-1.5, -1, -0.5, 0, 0.5, 1, 1.5];
    const count = Math.round((RIVER_GRID_START - RIVER_START) / riverStep);
    let previous: number[] = [];
    for (let i = 0; i <= count; i += 1) {
      const x = RIVER_START + ((RIVER_GRID_START - RIVER_START) * i) / count;
      const brook = brookProfile(PLACE.x + x);
      const row = across.map((t) => push(x, brook.centerZ + t * brook.halfWidth, brook.halfWidth * (1.12 - Math.abs(t)), 1));
      for (let k = 0; k + 1 < row.length && previous.length > 0; k += 1) {
        indices.push(previous[k]!, previous[k + 1]!, row[k]!, row[k]!, previous[k + 1]!, row[k + 1]!);
      }
      previous = row;
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("aSea", new BufferAttribute(new Float32Array(sea), 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** 가까이서 보는 앞바다. 파도가 실제로 오르내리고 물가가 촘촘하다. */
export function createNearSeaGeometry(): BufferGeometry {
  return createSeaGrid([{
    xs: axis(INNER.x0, [[34, 1.8], [80, 2.6], [INNER.x1, 4.5]]),
    zs: axis(-INNER.z, [[-130, 5], [-108, 3], [-60, 2.4], [-8, 3], [32, 1.6], [120, 2.4], [INNER.z, 5]]),
  }], 1.6);
}

/** 수평선까지 이어지는 바다. 뒤쪽 인덱스는 근경이 꺼졌을 때만 그리는 성긴 앞바다다. */
export function createFarSeaGeometry(): { readonly geometry: BufferGeometry; readonly outerCount: number } {
  const outer = {
    xs: axis(INNER.x0, [[INNER.x1, 24.6], [420, 32], [1120, 110]]),
    zs: axis(-1060, [[-560, 90], [-INNER.z, 26], [INNER.z, 60], [560, 26], [1060, 90]]),
    skip: (x: number, z: number) => x < INNER.x1 && Math.abs(z) < INNER.z,
  };
  const coarse = {
    xs: axis(INNER.x0, [[80, 8], [INNER.x1, 18]]),
    zs: axis(-INNER.z, [[-130, 14], [130, 9], [INNER.z, 14]]),
  };
  const edge = createSeaGrid([outer], 0);
  const outerCount = edge.index!.count;
  edge.dispose();
  return { geometry: createSeaGrid([outer, coarse], 5), outerCount };
}
