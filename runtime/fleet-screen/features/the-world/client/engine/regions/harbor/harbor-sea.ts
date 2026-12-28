import {
  BufferAttribute, BufferGeometry, Color, GLSL3, type IUniform, Mesh, type Object3D, ShaderMaterial, Vector3, Vector4,
} from "three";
import { brookProfile } from "../../brook-geometry.js";
import { BROOK_SHARED_GLSL, GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import { WORLD_CAMERA_FAR, WORLD_TERRAIN_SIZE, worldGlslFloat } from "../../world-scale.js";
import type { RegionFrame, RegionSharedUniforms } from "../region-contract.js";
import { REGION_PLACEMENTS, WORLD_WATER_Y } from "../region-layout.js";
import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT, NAVAL_PIER_LIGHTS } from "../naval-base/layout.js";
import { navalSeaDistance } from "../naval-base/ground.js";
import { LAMP_POSTS, LIGHTHOUSE, shoreDistance, smooth } from "./harbor-ground.js";

/**
 * 바다와 강어귀 수면. 정점의 `aSea`가 (물가까지의 거리, 강물 비율, 파도 세기)를 들고 있어
 * 물가 포말과 수심 색이 땅의 해안선과 같은 값에서 나온다.
 */

const PLACE = REGION_PLACEMENTS.harbor;
const LIGHT_COUNT = 9;
/** 강 띠의 `aSea.x`가 0이 되는 물가 비율(중심선 0, 강둑 1). */
const RIVER_SHORE = 1.12;
/** 시냇물 수면이 끝나는 자리와 겹쳐 서로 옅어지는 구간. */
const RIVER_START = -124;
const RIVER_GRID_START = -38;
const INNER = { x0: RIVER_GRID_START, x1: NAVAL_BASE_ENABLED ? 204 : 134, z: NAVAL_BASE_ENABLED ? 370 : 330 } as const;
/** 지형이 끝나는 동쪽 변(지역 기준 x). 그 너머는 해안선과 상관없이 모두 바다다. */
const LAND_END = WORLD_TERRAIN_SIZE / 2 - PLACE.x;
/** 카메라에서 이 거리 사이에 바다가 하늘로 녹는다. 끝은 카메라 far 안쪽이라 잘린 단면이 보이지 않는다. */
const HORIZON_FADE_START = WORLD_CAMERA_FAR * 0.52;
const HORIZON_FADE_END = WORLD_CAMERA_FAR * 0.93;
/** 가장 동쪽·남북 끝에 선 카메라에서도 바다가 녹는 거리보다 멀리 닿는 크기. */
const SEA_REACH = Math.ceil(WORLD_TERRAIN_SIZE / 2 + HORIZON_FADE_END);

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
uniform vec3 uHazeColor;
uniform float fogDensity;

${BROOK_SHARED_GLSL}
// 물가까지의 거리 d를 시냇물의 물가 비율로 바꾼다.
float streamShore(vec2 p, float d) {
  return max(0.0, ${RIVER_SHORE} - d / brookChannel(p.x).y) + brookBankWobble(p);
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
  float alongRiver = smoothstep(246.5, 250.5, p.x);
  float edge = smoothstep(0.0, mix(0.65, 0.4, river), d) * alongRiver;
  // 카메라를 중심으로 둥글게 옅어져, 어느 높이에서도 바다 끝이 뒤의 하늘 그대로 바뀐다.
  float horizon = 1.0 - smoothstep(${worldGlslFloat(HORIZON_FADE_START)}, ${worldGlslFloat(HORIZON_FADE_END)}, dist);
  // 지형 모서리 바깥의 남북쪽 바다는 하늘의 산줄기가 시작되는 방위에서 거둔다.
  horizon *= 1.0 - smoothstep(0.80, 1.08, atan(abs(p.y), max(p.x, 1.0))) * smoothstep(${worldGlslFloat(WORLD_TERRAIN_SIZE / 2 - 40)}, ${worldGlslFloat(WORLD_TERRAIN_SIZE / 2)}, abs(p.y));
  if (horizon < 0.004 || (edge < 0.01 && river < 0.01)) discard;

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

  #ifdef NAVAL_SEA
  // 돌벽이 드리우는 좁은 그늘. 포말은 그 위에 겹친다.
  col *= mix(0.62, 1.0, smoothstep(0.5, 4.8, d));
  #endif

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

  // 강은 초원의 시냇물과 같은 색·결·포말로 이어받아 어귀에서 바다로 바뀐다.
  float shore = 0.0;
  float bank = 0.0;
  float streamAlpha = 0.0;
  if (river > 0.01) {
    shore = streamShore(p, vSea.x);
    float pebble = brookPebble(p);
    bank = brookBankAlpha(p, shore, pebble);
    BrookLiquid stream = brookLiquid(p, p.y - brookChannel(p.x).x, shore, pebble, vec3(0.0, 1.0, 0.0), V, L, 0.0, 0.0, 0.0);
    streamAlpha = stream.opacity * bank;
    foam *= 1.0 - river;
    col = mix(col, stream.color, river);
  }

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
  alpha = mix(alpha, streamAlpha * alongRiver, river);

  // 상류는 시냇물처럼 얼고, 어귀에서는 살얼음 조각으로 흩어진다. 바다는 얼지 않는다.
  if (uSnow > 0.005 && river > 0.01) {
    float floe = cellEdge(p * 0.62 + vec2(1.4, -2.1));
    float cover = smoothstep(0.02, 0.10, floe - (1.0 - river) * 0.42) * smoothstep(0.02, 0.35, river);
    cover = mix(cover, 1.0, smoothstep(0.86, 1.0, river));
    float ice = cover * smoothstep(0.06, 0.86, uSnow);
    BrookIce sheet = brookIce(p, shore, brookIceMacro(p), brookIceFine(p), 0.0, vec3(0.0, 1.0, 0.0), V);
    col = mix(col, sheet.color, ice);
    alpha = mix(alpha, mix(edge * 0.96, sheet.opacity * bank * alongRiver, river), ice);
  }

  // 안개는 하늘과 같은 순서(톤매핑 전)로 섞어야 수평선이 하늘보다 밝은 띠로 뜨지 않는다.
  // 끝은 위의 horizon이 지우므로, 안개는 땅보다 옅게 두어 먼 바다의 푸른빛을 남긴다.
  float haze = fogDensity * dist * 0.8;
  float fog = 1.0 - exp(-haze * haze);
  // 하늘 돔은 수평선에서도 위쪽 색이 조금 섞여 있어, 낮에는 그만큼 눌러 맞춘다.
  col = mix(col, uHazeColor * mix(vec3(0.90, 0.92, 0.97), vec3(1.0), night), fog);
  if (alpha < 0.012) discard;
  fragColor = vec4(col, alpha * horizon);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const SEA_MATERIAL = "harbor-sea";

/**
 * 앞바다와 같은 색·빛·안개를 쓰는 별도 수면 재질. 시간과 날씨 값은 장면의 바다와 같은 객체를 읽는다.
 * 바다가 아직 없으면 null이다. 정점 셰이더는 `vWorld`와 `vSea`를 채워야 한다.
 */
export function deriveSeaMaterial(scene: Object3D, options: {
  readonly vertexShader: string;
  readonly fragment: (source: string) => string;
  readonly uniforms: Record<string, IUniform>;
}): ShaderMaterial | null {
  let source: ShaderMaterial | null = null;
  scene.traverse((node) => {
    if (!source && node instanceof Mesh && node.material instanceof ShaderMaterial && node.material.name === SEA_MATERIAL) {
      source = node.material;
    }
  });
  const sea = source as ShaderMaterial | null;
  if (!sea) return null;
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    defines: { ...sea.defines },
    transparent: true,
    fog: true,
    vertexShader: options.vertexShader,
    fragmentShader: options.fragment(SEA_FRAGMENT),
  });
  material.uniforms = { ...sea.uniforms, ...options.uniforms };
  return material;
}

export interface SeaSurface {
  createMesh(geometry: BufferGeometry): Mesh;
  update(frame: RegionFrame): void;
}

export function createSeaSurface(uniforms: RegionSharedUniforms): SeaSurface {
  const pier = NAVAL_BASE_LAYOUT.pier;
  const lights = NAVAL_BASE_ENABLED ? [
    ...NAVAL_PIER_LIGHTS.map(({ x, side }) =>
      new Vector4(x, pier.z + side * 2.73, 7, 0.78)),
    new Vector4(NAVAL_BASE_LAYOUT.signalTower.x + 29, NAVAL_BASE_LAYOUT.signalTower.z, 30, 0.95),
  ] : [
    ...LAMP_POSTS.slice(4, 4 + LIGHT_COUNT - 1).map((l) => new Vector4(PLACE.x + l.x, PLACE.z + l.z, 5.5, 1)),
    new Vector4(PLACE.x + LIGHTHOUSE.x + 14, PLACE.z + LIGHTHOUSE.z, 26, 0.8),
  ];
  const material = new ShaderMaterial({
    name: SEA_MATERIAL,
    glslVersion: GLSL3,
    defines: NAVAL_BASE_ENABLED ? { NAVAL_SEA: 1 } : {},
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
      uHazeColor: { value: new Color() },
    },
    vertexShader: SEA_VERTEX,
    fragmentShader: SEA_FRAGMENT,
  });
  return {
    createMesh(geometry) {
      const mesh = new Mesh(geometry, material);
      // three가 채우는 fogColor는 화면 출력용 sRGB 값이라, 톤매핑 전에 섞을 색은 장면에서 직접 읽는다.
      mesh.onBeforeRender = (_renderer, scene) => {
        if (scene.fog) (material.uniforms["uHazeColor"]!.value as Color).copy(scene.fog.color);
      };
      return mesh;
    },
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

/** 물가까지의 거리. 지형이 끝나는 변에서는 산줄기 밑에서 미리 깊어져, 그 너머 바다가 물가 없이 이어진다. */
function seaDistance(x: number, z: number): number {
  if (NAVAL_BASE_ENABLED && Math.abs(z) <= NAVAL_BASE_LAYOUT.coast.z1) return navalSeaDistance(x, z);
  const d = shoreDistance(x, z);
  const beyond = x - (LAND_END - 34);
  return beyond > 0 ? Math.max(d, Math.min(80, beyond * 3)) : d;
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
    const distances = xs.map((x) => zs.map((z) => seaDistance(x, z)));
    const ids = xs.map(() => zs.map(() => -1));
    const vertex = (i: number, j: number): number => {
      if (ids[i]![j]! < 0) {
        const x = xs[i]!;
        const z = zs[j]!;
        const nearRiver = 1 - smooth(14, 40, Math.abs(z - 13));
        // 격자 첫 줄의 물가 거리를 강 띠의 마지막 줄과 맞춰 이음매가 비치지 않게 한다.
        const join = (RIVER_SHORE - 1) * brookProfile(PLACE.x + x).halfWidth * (1 - smooth(RIVER_GRID_START, -14, x)) * nearRiver;
        ids[i]![j] = push(x, z, distances[i]![j]! + join, (1 - smooth(-26, 10, x)) * nearRiver);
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

  if (riverStep > 0 && !NAVAL_BASE_ENABLED) {
    // 상류는 중심선을 따라가는 띠다. 격자가 시작하는 x에서 끝난다.
    const across = [-1.5, -1, -0.5, 0, 0.5, 1, 1.5];
    const count = Math.round((RIVER_GRID_START - RIVER_START) / riverStep);
    let previous: number[] = [];
    for (let i = 0; i <= count; i += 1) {
      const x = RIVER_START + ((RIVER_GRID_START - RIVER_START) * i) / count;
      const brook = brookProfile(PLACE.x + x);
      const row = across.map((t) => push(x, brook.centerZ + t * brook.halfWidth, brook.halfWidth * (RIVER_SHORE - Math.abs(t)), 1));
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
    zs: axis(-INNER.z, [[-130, 5], [-108, 3], [-60, 2.4], [-8, 3], [4, 2.4], [24, 0.8], [32, 1.6], [120, 2.4], [INNER.z, 5]]),
  }], 1.6);
}

/** 수평선까지 이어지는 바다. 뒤쪽 인덱스는 근경이 꺼졌을 때만 그리는 성긴 앞바다다. */
export function createFarSeaGeometry(): { readonly geometry: BufferGeometry; readonly outerCount: number } {
  const outer = {
    xs: axis(INNER.x0, [[INNER.x1, 24.6], [LAND_END + 86, 32], [1120, 140], [SEA_REACH, 420]]),
    zs: axis(-SEA_REACH, [[-1060, 420], [-560, 100], [-INNER.z, 26], [INNER.z, 60], [560, 26], [1060, 100], [SEA_REACH, 420]]),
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
