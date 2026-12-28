import { GROUND_TILE_METERS, GROUND_TILE_SLOPE } from "./ground-tiles.js";
import { NAVAL_BASE_ENABLED } from "./regions/naval-base/layout.js";
import { Vector4 } from "three";
import {
  WORLD_BROOK_DISCARD_X,
  WORLD_BROOK_FADE_START_X,
  WORLD_RIM_ATMO_END_RADIUS,
  WORLD_RIM_ATMO_START_RADIUS,
  WORLD_RIM_MIST_START_RADIUS,
  WORLD_RIM_RIDGE_SHADE_END_RADIUS,
  WORLD_RIM_RISE_END_RADIUS,
  WORLD_RIM_SHOULDER_PEAK_RADIUS,
  WORLD_RIM_VALLEY_MIST_END_RADIUS,
  WORLD_ROAD_BROOK_FADE_HALF_X,
  worldGlslFloat,
} from "./world-scale.js";

/**
 * 초원 씬(meadow-scene.ts) 전용 WebGL2/GLSL3 셰이더 모음.
 * - 시냇물/연못 물결·카우스틱·강둑 거품·빗방울 파문 (`BROOK_*`)
 * - 우물/분수 동심원 수면 (`FOUNTAIN_WATER_*`)
 * - 심시티 구역 호버/선택 하이라이트 링 (`HIGHLIGHT_*`)
 * - 이중 레이어 모닥불 화염·숨 쉬는 숯불 글로우·상승 불티 (`CAMPFIRE_*`)
 * - 저각도 근거리 수풀 시야 확보용 인스턴스별 부드러운 디더 페이드 (`SIGHT_FADE_*`)
 */

export interface SightFadeUniforms {
  /** xyz = 카메라 월드 좌표, w = 전역 시야 페이드 활성 가중치(0..1). */
  readonly uSightCam: { value: Vector4 };
  /** xyz = 제독(플레이어) 중심 월드 좌표, w = 가중치(0..1). */
  readonly uSightTargetA: { value: Vector4 };
  /** xyz = 대화·상호작용 상대 중심 월드 좌표, w = 가중치(0..1). */
  readonly uSightTargetB: { value: Vector4 };
}

export function createSightFadeUniforms(): SightFadeUniforms {
  return {
    uSightCam: { value: new Vector4(0, 0, 0, 0) },
    uSightTargetA: { value: new Vector4(0, 0, 0, 0) },
    uSightTargetB: { value: new Vector4(0, 0, 0, 0) },
  };
}

export const SIGHT_FADE_VERTEX_DECL_GLSL = /* glsl */ `
uniform vec4 uSightCam;
uniform vec4 uSightTargetA;
uniform vec4 uSightTargetB;
varying float vSightFade;

float twSightTubeOcclusion(vec3 instCenter, vec3 camPos, vec3 targetPos, float weight, float midYOffset, float extraHorizPad) {
  if (weight <= 0.005) return 0.0;
  vec3 seg = targetPos - camPos;
  float segLen = length(seg);
  if (segLen <= 0.35) return 0.0;
  vec3 segDir = seg / segLen;
  vec3 bushMid = instCenter + vec3(0.0, midYOffset, 0.0);
  float along = dot(bushMid - camPos, segDir);
  float frontMask = smoothstep(-0.65, -0.05, along);
  float behindTargetMask = 1.0 - smoothstep(segLen - 0.15, segLen + 0.65, along);
  float nearMask = 1.0 - smoothstep(7.5, 11.5, along);
  vec3 closest = camPos + segDir * clamp(along, 0.0, segLen);
  vec3 delta = bushMid - closest;
  float dXZ = max(0.0, length(delta.xz) - extraHorizPad);
  float horizMask = 1.0 - smoothstep(0.58, 1.28, dXZ);
  float aboveRayMask = 1.0 - smoothstep(0.42, 0.92, closest.y - bushMid.y);
  float belowRayMask = 1.0 - smoothstep(0.50, 1.00, bushMid.y - closest.y);
  return weight * frontMask * behindTargetMask * nearMask * horizMask * aboveRayMask * belowRayMask;
}

float twComputeSightFade(vec3 instCenter, float midYOffset, float extraHorizPad) {
  if (uSightCam.w <= 0.005) return 0.0;
  float occA = twSightTubeOcclusion(instCenter, uSightCam.xyz, uSightTargetA.xyz, uSightTargetA.w, midYOffset, extraHorizPad);
  float occB = twSightTubeOcclusion(instCenter, uSightCam.xyz, uSightTargetB.xyz, uSightTargetB.w, midYOffset, extraHorizPad);
  return clamp(max(occA, occB) * uSightCam.w, 0.0, 1.0);
}
`;

export function makeSightFadeVertexComputeGlsl(midYOffset: number, extraHorizPad = 0): string {
  return /* glsl */ `
#ifdef USE_INSTANCING
  vec3 twSightInstCenter = (modelMatrix * vec4(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2], 1.0)).xyz;
#else
  vec3 twSightInstCenter = vec3(modelMatrix[3][0], modelMatrix[3][1], modelMatrix[3][2]);
#endif
vSightFade = twComputeSightFade(twSightInstCenter, ${midYOffset.toFixed(3)}, ${extraHorizPad.toFixed(3)});
`;
}

export const SIGHT_FADE_FRAGMENT_DECL_GLSL = /* glsl */ `
varying float vSightFade;
`;

export const SIGHT_FADE_FRAGMENT_DITHER_GLSL = /* glsl */ `
if (vSightFade > 0.005) {
  float sightAlpha = mix(1.0, 0.14, vSightFade);
  float sightNoise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (sightNoise > sightAlpha) discard;
}
`;

/**
 * GLSL3 커스텀 `ShaderMaterial` 출력부 표준 ACES 톤매핑 + 색공간 변환.
 *
 * - 주간 직접 렌더(`renderer.render`) 시 Three.js가 `TONE_MAPPING`과 `linearToOutputTexel(sRGB)`를
 *   활성화하므로, `MeshStandardMaterial` 및 `EffectComposer + OutputPass`와 동일한 색감·명암을 유지한다.
 * - `EffectComposer` 경유 시에는 `TONE_MAPPING` 비활성 + `linearToOutputTexel` 항등(Linear)으로 동작해
 *   이중 보정 없이 `OutputPass`에서 1회만 변환된다.
 */
export const GLSL3_TONEMAP_AND_COLORSPACE = /* glsl */ `
#if defined( TONE_MAPPING )
  fragColor.rgb = toneMapping( fragColor.rgb );
#endif
  fragColor = linearToOutputTexel( fragColor );
`;

export const BROOK_MAX_WARM_LIGHTS = 8;

export const BROOK_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uSnow;
out vec3 vWorldPos;
out vec3 vWaveNorm;

void main() {
  vec3 lp = position;
  float liquidScale = 1.0 - smoothstep(0.15, 0.85, uSnow);
  float w1 = sin(lp.x * 0.62 - uTime * 1.85) * cos(lp.z * 0.58 + uTime * 1.45) * 0.011 * liquidScale;
  float w2 = sin((lp.x * 1.18 - lp.z * 0.88) - uTime * 2.45) * 0.005 * liquidScale;
  lp.y += w1 + w2;
  vWaveNorm = normalize(vec3(
    -0.022 * cos(lp.x * 0.62 - uTime * 1.85) * liquidScale,
    1.0,
    -0.022 * sin(lp.z * 0.58 + uTime * 1.45) * liquidScale
  ));
  vec4 wp = modelMatrix * vec4(lp, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/**
 * 시냇물의 색·물결·얼음. 초원 시냇물(`BROOK_FRAGMENT`)과 항구의 강어귀(`harbor-sea.ts`)가 함께 쓴다.
 * 넣는 셰이더가 `uTime`, `uNight`, `uRain` 유니폼을 먼저 선언해야 한다.
 * `shore`는 물길 가운데가 0, 물가가 1 안팎인 비율이다.
 */
export const BROOK_SHARED_GLSL = /* glsl */ `
vec2 hash22(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// 수중 굴절광은 물길을 따라 좌표를 흘리고, 빙판의 결정은 같은 거리장을 고정해 쓴다.
float cellEdge(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  float md2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = 0.16 + 0.68 * hash22(n + g);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md) {
        md2 = md;
        md = d;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  return sqrt(md2) - sqrt(md);
}

// brook-geometry.ts의 brookProfile(x)와 같은 식. x = 중심선의 z, y = 물길 폭의 절반.
vec2 brookChannel(float wx) {
  float centerZ = 14.2
    - cos(wx * 0.068) * 4.2
    + sin(wx * 0.036 + 0.35) * 4.4
    + sin(wx * 0.135 - 0.7) * 1.5;
  float eastX = (wx - 19.5) / 6.2;
  float westX = (wx + 31.0) / 5.4;
  float eastPond = exp(-eastX * eastX) * 2.15;
  float westPond = exp(-westX * westX) * 1.55;
  float gentleBreath = 0.28 * sin(wx * 0.08 + 0.6);
  return vec2(centerZ, max(1.35, 1.55 + eastPond + westPond + gentleBreath));
}

float brookBankWobble(vec2 p) {
  return (vnoise(p * 0.42) - 0.5) * 0.14
    + (vnoise(p * 1.15) - 0.5) * 0.065
    + (vnoise(p * 3.10) - 0.5) * 0.030;
}

float brookPebble(vec2 p) {
  return vnoise(p * 7.8 + vec2(3.1, 5.7));
}

float brookBankAlpha(vec2 p, float shore, float pebble) {
  float shoreFeatherNoise = (vnoise(p * 1.75 + vec2(2.3, -1.7)) - 0.5) * 0.09
    + (pebble - 0.5) * 0.045;
  return 1.0 - smoothstep(0.82, 1.12, shore + shoreFeatherNoise);
}

// 노을(uNight ≈ 0.38) 구간에서 차가운 야간 수면 색이 일찍 섞이지 않도록 야간 전이를 0.46 이후로 늦춘다 (낮=0, 밤=1).
float brookNight() {
  return smoothstep(0.46, 0.94, uNight);
}

float brookDusk() {
  return clamp(1.0 - abs(uNight - 0.38) * 2.8, 0.0, 1.0);
}

struct BrookLiquid {
  vec3 color;
  vec3 normal;
  float opacity;
  float foam;
  float crest;
  float clarity;
  float broken;
};

BrookLiquid brookLiquid(
  vec2 p, float across, float effShore, float pebble, vec3 waveNormal, vec3 V, vec3 L,
  float bridgeProx, float bridgeUnderShade, float bedSnow
) {
  float sunsetFactor = brookDusk();
  float nightWaterT = brookNight();
  vec3 H = normalize(L + V);
  vec3 moonH = normalize(normalize(vec3(-0.46, 0.72, -0.46)) + V);
  vec3 col;

  // 물길을 따라 긴 결이 흐르고 짧은 역파가 마루를 끊는다. 반사·윤슬에도 같은 위상을 쓴다.
  float current = p.x - uTime * 0.62;
  float swell = sin(1.85 * current + 2.4 * across);
  float rWave1 = sin(8.6 * across + 1.6 * current + 1.2 * swell);
  float rWave2 = cos(13.2 * across - 2.3 * p.x - uTime * 1.38 + 1.4 * swell);
  float slope = 0.68 * rWave1 + 0.32 * rWave2;
  vec3 N = normalize(waveNormal + vec3(0.038 * swell - 0.023 * rWave2, 0.0, 0.105 * slope));

  vec3 dayShallow = vec3(0.24, 0.73, 0.58);
  vec3 dayDeep = vec3(0.038, 0.29, 0.48);
  vec3 sunsetShallow = vec3(0.48, 0.36, 0.28);
  vec3 sunsetDeep = vec3(0.19, 0.20, 0.30);
  vec3 nightShallow = vec3(0.035, 0.154, 0.188);
  vec3 nightDeep = vec3(0.010, 0.032, 0.090);

  float depthT = smoothstep(0.10, 0.86, effShore + 0.035 * swell);
  vec3 shallowCol = mix(mix(dayShallow, sunsetShallow, sunsetFactor * 0.88), nightShallow, nightWaterT);
  vec3 deepCol = mix(mix(dayDeep, sunsetDeep, sunsetFactor * 0.88), nightDeep, nightWaterT);
  vec3 waterBody = mix(deepCol, shallowCol, depthT);

  // 얕은 수변 아래 비치는 따뜻한 모래톱 & 잔자갈 점묘 블렌딩 (눈 날씨엔 은은한 겨울 강자갈 톤 조화, 야간엔 달빛 수저 유지)
  float pebMacro = vnoise(p * 2.4);
  float pebSpeck = smoothstep(0.62, 0.88, pebble);
  vec3 sandDay = mix(vec3(0.56, 0.50, 0.39), vec3(0.72, 0.65, 0.51), pebMacro);
  sandDay = mix(sandDay, vec3(0.42, 0.41, 0.36), pebSpeck * 0.50);
  if (bedSnow > 0.005) {
    vec3 winterPeb = mix(vec3(0.44, 0.50, 0.55), vec3(0.64, 0.70, 0.75), pebMacro);
    winterPeb = mix(winterPeb, vec3(0.35, 0.40, 0.46), pebSpeck * 0.48);
    sandDay = mix(sandDay, winterPeb, bedSnow * 0.58);
  }
  vec3 sandSunset = sandDay * vec3(1.06, 0.76, 0.52);
  vec3 sandNight = sandDay * mix(vec3(0.036, 0.070, 0.132), vec3(0.056, 0.095, 0.168), bedSnow);
  vec3 bedCol = mix(mix(sandDay, sandSunset, sunsetFactor * 0.78), sandNight, nightWaterT);
  float shallowClarity = smoothstep(0.52, 1.06, effShore);
  vec3 baseCol = mix(waterBody, bedCol, shallowClarity * mix(0.66, 0.28, nightWaterT));
  // 수변 가장자리 은은한 젖은 자갈 음영 + 목교 하부 수면 음영으로 경계·교대 이음새 자연 마감
  float shoreEdgeShade = smoothstep(0.72, 1.14, effShore);
  baseCol *= mix(1.0, 0.86, shoreEdgeShade * (1.0 - nightWaterT * 0.45));
  baseCol *= mix(1.0, mix(0.80, 0.86, nightWaterT), bridgeUnderShade);

  // 은은한 수중 카우스틱 (낮: 부드러운 햇살 물결 / 노을: 살구·금빛 결 / 밤: 과명도 없이 수면 결만 살리는 은은한 달빛 남청 카우스틱)
  vec2 flowUv = vec2(current * 0.64, across * 1.25) + vec2(rWave1, swell) * 0.09;
  float lace = 1.0 - smoothstep(0.01, 0.16, cellEdge(flowUv));
  float caustics = lace * (0.25 + 0.75 * depthT) * (1.0 - shallowClarity);
  vec3 dayCausticCol = mix(vec3(0.76, 0.95, 0.96), vec3(0.98, 0.74, 0.48), sunsetFactor * 0.80);
  col = mix(baseCol, dayCausticCol, caustics * 0.19 * (1.0 - uNight));
  col += vec3(0.18, 0.34, 0.56) * caustics * nightWaterT * 0.045;

  // 옅은 모래톱과 물 사이에 짧게 끊기는 두 겹의 포말과 얕은 턱 그림자
  float rippleBreak = vnoise(vec2(current * 1.35, across * 3.2));
  float shorePos = effShore + 0.026 * swell + 0.018 * rWave2;
  float wash = 1.0 - smoothstep(0.012, 0.065, abs(shorePos - 0.83));
  float backwash = 1.0 - smoothstep(0.0, 0.036, abs(shorePos - 0.70 - 0.05 * rWave1));
  float shoreWhisper = wash * (0.15 + 0.46 * rippleBreak) + backwash * smoothstep(0.45, 0.80, rippleBreak) * 0.35;
  float bridgeFoam = bridgeProx * smoothstep(0.28, 0.80, lace + 0.28 * rWave2) * 0.42;
  float foamMask = min(shoreWhisper + bridgeFoam, 0.62) * mix(1.0, 0.56, uNight);
  col *= 1.0 - 0.17 * (1.0 - smoothstep(0.0, 0.074, abs(shorePos - 0.90)));
  vec3 foamCol = mix(mix(vec3(0.90, 0.96, 0.97), vec3(0.96, 0.79, 0.63), sunsetFactor * 0.78), vec3(0.15, 0.26, 0.42), nightWaterT * 0.92);
  col = mix(col, foamCol, foamMask);

  // 프레넬 하늘 반사 + 은은한 물결 하이라이트 (노을엔 은은한 살구·호박빛 하늘 반사가 수면 결을 따라 번짐)
  float fresPow = mix(3.0, 2.25, sunsetFactor);
  float fresStrength = mix(mix(0.34, 0.50, sunsetFactor), 0.22, nightWaterT);
  float fres = pow(1.0 - max(dot(N, V), 0.0), fresPow) * fresStrength * (1.0 - shallowClarity * mix(0.45, 0.24, uNight));
  float sunsetSkyGrad = smoothstep(-0.35, 0.55, dot(N.xz, L.xz) + (rWave1 * 0.18));
  vec3 sunsetSkyRefl = mix(vec3(0.88, 0.56, 0.38), vec3(0.98, 0.74, 0.48), sunsetSkyGrad);
  vec3 skyRefl = mix(
    mix(vec3(0.74, 0.91, 0.98), sunsetSkyRefl, sunsetFactor * 0.90),
    vec3(0.052, 0.122, 0.235),
    nightWaterT
  );
  col = mix(col, skyRefl, fres * (1.0 - foamMask * 0.5));
  if (sunsetFactor > 0.005) {
    // 수면 잔물결 위에 얇게 비치는 노을 하늘 살구·금빛 수평 윤기 (과채도·오렌지 띠 없이 은은하게)
    float duskRipple = smoothstep(0.18, 0.85, 0.5 + 0.5 * (rWave1 * 0.62 + rWave2 * 0.38));
    float duskSheen = (0.10 + 0.14 * duskRipple) * sunsetFactor * (1.0 - shallowClarity * 0.52) * (1.0 - foamMask * 0.65);
    col = mix(col, vec3(0.92, 0.63, 0.42), duskSheen);
  }

  float specBase = pow(max(dot(N, H), 0.0), mix(64.0, 88.0, uNight));
  float moonSpec = pow(max(dot(N, moonH), 0.0), 46.0) * nightWaterT;
  // 흰 점이 독립적으로 깜빡이지 않도록 넓은 반사와 가는 윤슬을 파도 마루에 묶는다.
  float crest = smoothstep(0.32, 0.94, slope) * smoothstep(0.15, 0.72, rippleBreak);
  float openWater = (1.0 - shallowClarity) * (1.0 - bridgeUnderShade * 0.72) * (1.0 - uRain * 0.52);
  vec3 glintCol = mix(mix(vec3(0.90, 0.98, 1.0), vec3(1.0, 0.78, 0.50), sunsetFactor), vec3(0.40, 0.66, 0.96), nightWaterT);
  col *= 1.0 + 0.095 * slope;
  float sheen = specBase * (1.0 - uNight) * 0.26 + moonSpec * 0.13 + crest * mix(0.22, 0.10, nightWaterT);
  col = mix(col, glintCol, sheen * openWater);

  // 물 아래 비단잉어가 비치되 마루와 포말에는 반사광이 남도록 한다.
  float opacity = mix(0.70, 0.82, uNight) + 0.10 * crest + 0.12 * foamMask;
  return BrookLiquid(col, N, opacity, foamMask, crest, shallowClarity, rippleBreak);
}

struct BrookIce {
  vec3 color;
  float opacity;
  float drift;
};

float brookIceMacro(vec2 p) {
  return vnoise(p * 0.42 + vec2(3.1, 7.4));
}

float brookIceFine(vec2 p) {
  return vnoise(p * 2.35 + vec2(8.2, 1.7));
}

BrookIce brookIce(vec2 p, float effShore, float iceMacro, float iceFine, float crackB, vec3 iceN, vec3 V) {
  float sunsetFactor = brookDusk();
  float nightWaterT = brookNight();
  // 얇은 균열 아래로 푸른 단면이 보이고, 서리가 낀 곳에서만 잔가지가 이어진다.
  float fissure = cellEdge(p * vec2(0.38, 0.60) + vec2(1.4, -2.1));
  float crackA = (1.0 - smoothstep(0.004, 0.036, fissure)) * smoothstep(0.18, 0.66, iceFine);
  float seam = (1.0 - smoothstep(0.018, 0.10, fissure)) * (1.0 - crackA);
  float iceCrack = max(crackA, crackB * 0.66);

  // 깊은 수심 중앙은 투명한 빙청·겨울 하늘빛 얼음, 강변으로 갈수록 뽀얀 서리 빙판과 눈결
  float iceEdgeT = smoothstep(0.18, 0.94, effShore + (iceMacro - 0.5) * 0.14);
  vec3 iceDayDeep = vec3(0.22, 0.53, 0.76);
  vec3 iceDayShallow = vec3(0.82, 0.90, 0.96);
  vec3 iceSunsetDeep = vec3(0.58, 0.56, 0.68);
  vec3 iceSunsetShallow = vec3(0.76, 0.68, 0.73);
  vec3 iceNightDeep = vec3(0.044, 0.112, 0.235);
  vec3 iceNightShallow = vec3(0.20, 0.30, 0.44);

  vec3 iceDeepCol = mix(mix(iceDayDeep, iceSunsetDeep, sunsetFactor * 0.82), iceNightDeep, nightWaterT);
  vec3 iceShallowCol = mix(mix(iceDayShallow, iceSunsetShallow, sunsetFactor * 0.82), iceNightShallow, nightWaterT);
  vec3 iceCol = mix(iceDeepCol, iceShallowCol, iceEdgeT);

  // 빙판 내부 미세 기포/서리 얼룩과 정적 균열 하이라이트
  vec3 frostDustCol = mix(mix(vec3(0.91, 0.96, 0.99), vec3(0.84, 0.76, 0.78), sunsetFactor * 0.72), vec3(0.32, 0.42, 0.58), nightWaterT);
  float snowDriftOnIce = clamp(smoothstep(0.52, 0.94, effShore + (iceMacro - 0.5) * 0.34) * (0.68 + 0.32 * iceFine) + smoothstep(0.58, 0.90, iceMacro * 0.65 + iceFine * 0.35) * 0.38, 0.0, 0.90);
  float clearIce = (1.0 - iceEdgeT) * (1.0 - snowDriftOnIce);
  iceCol *= 0.92 + 0.16 * iceFine + 0.12 * iceMacro - 0.24 * seam;
  iceCol = mix(iceCol, frostDustCol, snowDriftOnIce * 0.78);
  vec3 crackCol = mix(mix(vec3(0.95, 0.99, 1.0), vec3(0.96, 0.86, 0.82), sunsetFactor * 0.7), vec3(0.46, 0.60, 0.78), nightWaterT);
  iceCol = mix(iceCol, crackCol, iceCrack * (1.0 - snowDriftOnIce * 0.65) * mix(0.78, 0.48, nightWaterT));

  float iceFres = pow(1.0 - max(dot(iceN, V), 0.0), 2.8) * mix(0.38, 0.24, nightWaterT) * (1.0 - snowDriftOnIce * 0.55);
  vec3 iceSkyRefl = mix(mix(vec3(0.86, 0.94, 0.99), vec3(0.94, 0.74, 0.62), sunsetFactor * 0.82), vec3(0.14, 0.24, 0.40), nightWaterT);
  iceCol = mix(iceCol, iceSkyRefl, iceFres);
  return BrookIce(iceCol, 0.98 - 0.16 * clearIce, snowDriftOnIce);
}
`;

export const BROOK_FRAGMENT = /* glsl */ `
in vec3 vWorldPos;
in vec3 vWaveNorm;
out vec4 fragColor;

uniform float uTime;
uniform float uNight;
uniform float uRain;
uniform float uSnow;
uniform vec3 uSunDir;
uniform vec4 uWarmLights[${BROOK_MAX_WARM_LIGHTS}];
uniform int uWarmLightCount;

${BROOK_SHARED_GLSL}
void main() {
  float wx = vWorldPos.x;
  float wz = vWorldPos.z;
  vec2 channel = brookChannel(wx);
  float centerZ = channel.x;
  float halfWidth = channel.y;

  float across = wz - centerZ;
  float rawShore = abs(across) / halfWidth;
  // 강둑 요철(최대 0.118)과 페더(0.068)를 포함해도 수면 알파가 0인 바깥은 먼저 제외한다.
  if (rawShore > 1.36 || abs(wx) >= ${worldGlslFloat(WORLD_BROOK_DISCARD_X)}) discard;

  // 완만한 자연 강변 굴곡(모래톱·잔자갈 굽이)을 더해 직선 리본 느낌 해소
  float effShore = rawShore + brookBankWobble(vWorldPos.xz);

  // 목교 6기 교각·교대 부근 부드러운 물결 근접도 및 교량 하부 은은한 수면 음영
  float dMin = min(
    min(abs(wx - 8.6), abs(wx + 11.5)),
    min(
      min(abs(wx - 64.0), abs(wx + 64.0)),
      min(abs(wx - 126.0), abs(wx + 126.0))
    )
  );
  float bridgeProx = (1.0 - smoothstep(0.70, 1.95, dMin)) * (1.0 - smoothstep(0.15, 1.06, effShore));
  float bridgeUnderShade = (1.0 - smoothstep(0.45, 2.15, dMin)) * (1.0 - smoothstep(0.25, 1.12, effShore));

  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  vec3 moonH = normalize(normalize(vec3(-0.46, 0.72, -0.46)) + V);

  // 완만한 수심 그라데이션 (낮: 맑은 민트-에메랄드 얕은 물 → 차분한 청록 깊은 물 / 노을: 살구·호박빛 황혼 반사 / 밤: 달빛 어둠에 차분히 가라앉는 깊은 남청)
  float sunsetFactor = brookDusk();
  float nightWaterT = brookNight();
  float warmReflGate = smoothstep(0.12, 0.52, uNight);
  float pebFine = brookPebble(vWorldPos.xz);
  float bankAlpha = brookBankAlpha(vWorldPos.xz, effShore, pebFine);
  float channelFade = 1.0 - smoothstep(${worldGlslFloat(WORLD_BROOK_FADE_START_X)}, ${worldGlslFloat(WORLD_BROOK_DISCARD_X)}, abs(wx));

  vec3 col = vec3(0.0);
  float waterAlpha = 0.0;

  // 완전 결빙(uSnow >= 0.995, iceT == 1.0)일 때는 버려지는 액체 수면·카우스틱 Voronoi·포말·프레넬 계산 전체를 생략한다.
  if (uSnow < 0.995) {
    BrookLiquid water = brookLiquid(vWorldPos.xz, across, effShore, pebFine, vWaveNorm, V, L, bridgeProx, bridgeUnderShade, uSnow);
    col = water.color;
    vec3 N = water.normal;

    // 야간·노을 근처 가로등 & 모닥불 호박빛 수면 반사 (물결 하이라이트 위주로 얹어 남청 수면 보색 탈채도 방지)
    if (warmReflGate > 0.01 && uWarmLightCount > 0) {
      vec3 warmAccum = vec3(0.0);
      float rippleShimmer = 0.30 + 0.48 * water.broken + 0.42 * water.crest;
      for (int li = 0; li < ${BROOK_MAX_WARM_LIGHTS}; li++) {
        if (li >= uWarmLightCount) break;
        vec4 wl = uWarmLights[li];
        vec2 dXZ = vWorldPos.xz - wl.xy;
        float d2 = dot(dXZ, dXZ);
        float invR = 1.0 / max(1.0, wl.z);
        float atten = exp(-d2 * invR * invR * 2.15);
        float shimmerBoost = 0.38 + 0.82 * pow(max(dot(N, normalize(vec3(-dXZ.x, 1.8, -dXZ.y) + V)), 0.0), 10.0);
        warmAccum += vec3(1.0, 0.80, 0.44) * atten * wl.w * shimmerBoost * rippleShimmer;
      }
      col += min(warmAccum, vec3(0.34, 0.24, 0.12)) * warmReflGate * (1.0 - water.clarity * 0.25);
    }

    // 비 날씨(uRain > 0)일 때 시냇물 수면 위 동심원 빗방울 파문(ripple)
    if (uRain > 0.01) {
      vec2 rp1 = vWorldPos.xz * 1.45;
      vec2 c1Cell = floor(rp1);
      vec2 c1Loc = fract(rp1) - 0.5;
      vec2 rnd1 = hash22(c1Cell);
      float ph1 = fract(uTime * 1.35 + rnd1.x * 3.7 + rnd1.y * 5.3);
      float ring1 = smoothstep(0.048, 0.0, abs(length(c1Loc - (rnd1 - 0.5) * 0.52) - ph1 * 0.44)) * (1.0 - ph1) * (1.0 - ph1);

      vec2 rp2 = vWorldPos.xz * 2.15 + vec2(4.3, 2.7);
      vec2 c2Cell = floor(rp2);
      vec2 c2Loc = fract(rp2) - 0.5;
      vec2 rnd2 = hash22(c2Cell);
      float ph2 = fract(uTime * 1.65 + rnd2.x * 4.1 + rnd2.y * 2.9);
      float ring2 = smoothstep(0.042, 0.0, abs(length(c2Loc - (rnd2 - 0.5) * 0.50) - ph2 * 0.42)) * (1.0 - ph2) * (1.0 - ph2);

      float rainRipple = clamp((ring1 + ring2 * 0.78) * uRain * (1.0 - water.foam * 0.65), 0.0, 0.85);
      vec3 rippleCol = mix(vec3(0.90, 0.96, 0.99), vec3(0.30, 0.44, 0.64), uNight);
      col = mix(col, rippleCol, rainRipple * 0.56);
    }

    waterAlpha = water.opacity * bankAlpha * channelFade;
  }

  // 눈 날씨(uSnow > 0) 강 전체 결빙 빙판 셰이더 (uSnow=0 맑음·비·벚꽃 완전 불변)
  if (uSnow > 0.005) {
    float iceMacro = brookIceMacro(vWorldPos.xz);
    float iceFine = brookIceFine(vWorldPos.xz);
    float iceGrain = vnoise(vWorldPos.xz * 6.8 + vec2(2.5, 5.1));
    float crackB = 0.0;
    if (iceMacro > 0.46) {
      float branch = cellEdge(vWorldPos.xz * 1.18 + vec2(5.7, 3.3));
      crackB = (1.0 - smoothstep(0.006, 0.042, branch)) * smoothstep(0.46, 0.78, iceMacro);
    }
    vec3 iceN = normalize(vec3((iceFine - 0.5) * 0.045, 1.0, (iceGrain - 0.5) * 0.045));
    BrookIce sheet = brookIce(vWorldPos.xz, effShore, iceMacro, iceFine, crackB, iceN, V);
    vec3 iceCol = sheet.color;
    float snowDriftOnIce = sheet.drift;

    float iceSpec = pow(max(dot(iceN, H), 0.0), 42.0) * (1.0 - snowDriftOnIce * 0.65) * (1.0 - nightWaterT * 0.72);
    float iceSparkle = smoothstep(0.76, 0.95, iceGrain * iceFine) * (0.16 + iceSpec * 0.9);
    float iceMoonSpec = pow(max(dot(iceN, moonH), 0.0), 36.0) * nightWaterT * (1.0 - snowDriftOnIce * 0.5);
    iceCol += mix(vec3(0.98, 0.99, 1.0), vec3(0.72, 0.84, 0.98), nightWaterT) * (iceSpec * 0.34 + iceSparkle * 0.22 + iceMoonSpec * 0.18);

    // 야간 가로등·모닥불 따뜻한 불빛이 얼음판 위에도 은은하게 반사
    if (warmReflGate > 0.01 && uWarmLightCount > 0) {
      vec3 iceWarm = vec3(0.0);
      for (int li = 0; li < ${BROOK_MAX_WARM_LIGHTS}; li++) {
        if (li >= uWarmLightCount) break;
        vec4 wl = uWarmLights[li];
        vec2 dXZ = vWorldPos.xz - wl.xy;
        float d2 = dot(dXZ, dXZ);
        float invR = 1.0 / max(1.0, wl.z);
        float atten = exp(-d2 * invR * invR * 2.2);
        iceWarm += vec3(1.0, 0.82, 0.50) * atten * wl.w * (0.55 + 0.45 * (1.0 - snowDriftOnIce));
      }
      iceCol += min(iceWarm, vec3(0.28, 0.20, 0.10)) * warmReflGate;
    }

    // 목교 하부 은은한 음영 유지
    iceCol *= mix(1.0, mix(0.84, 0.88, nightWaterT), bridgeUnderShade);

    float iceAlpha = sheet.opacity * bankAlpha * channelFade;
    if (uSnow >= 0.995) {
      col = iceCol;
      waterAlpha = iceAlpha;
    } else {
      float iceT = smoothstep(0.06, 0.86, uSnow);
      col = mix(col, iceCol, iceT);
      waterAlpha = mix(waterAlpha, iceAlpha, iceT);
    }
  }

  if (waterAlpha < 0.015) discard;

  fragColor = vec4(col, waterAlpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export const FOUNTAIN_WATER_VERTEX = /* glsl */ `
out vec2 vLocalXZ;
out vec3 vWorldPos;
void main() {
  #ifdef USE_INSTANCING
    // 인스턴스 버킷의 단위 원통 반지름은 0.5이다.
    vLocalXZ = position.xz * 2.0;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  #else
    // well.glb의 Water에는 아래 우물(반지름 0.67)과 위 두레박(0.16)이 한 메시로 들어 있다.
    vLocalXZ = position.xz * (position.y > 0.0 ? 0.67 / 0.16 : 1.0);
    vec4 wp = modelMatrix * vec4(position, 1.0);
  #endif
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const FOUNTAIN_WATER_FRAGMENT = /* glsl */ `
in vec2 vLocalXZ;
in vec3 vWorldPos;
out vec4 fragColor;

uniform float uTime;
uniform float uNight;

void main() {
  float r = min(length(vLocalXZ), 1.0);
  vec2 p = vWorldPos.xz;
  float drift = sin(p.x * 4.5 - uTime * 1.2 + vLocalXZ.y * 3.0);
  float wave = sin(r * 16.0 - uTime * 2.3 + drift * 1.3);
  float slope = cos(vLocalXZ.y * 10.0 + uTime * 1.4 + drift);
  vec3 shallow = mix(vec3(0.18, 0.68, 0.59), vec3(0.030, 0.120, 0.175), uNight);
  vec3 deep = mix(vec3(0.027, 0.22, 0.37), vec3(0.010, 0.026, 0.082), uNight);
  vec3 col = mix(deep, shallow, smoothstep(0.15, 0.94, r + 0.045 * wave));
  col *= 1.0 + 0.11 * slope - 0.24 * smoothstep(0.88, 1.0, r);

  // 담장에 닿아 끊어지는 작은 파문과 물결 방향으로 길게 번진 하늘빛
  float ring = smoothstep(0.72, 1.0, wave) * (0.55 + 0.45 * drift);
  float rim = 1.0 - smoothstep(0.0, 0.055, abs(r - 0.85 - 0.024 * slope));
  float reflection = smoothstep(0.40, 0.96, 0.72 * slope + 0.28 * drift);
  vec3 sky = mix(vec3(0.78, 0.97, 1.0), vec3(0.25, 0.46, 0.72), uNight);
  col = mix(col, sky, 0.21 * ring + 0.26 * rim + 0.24 * reflection);

  fragColor = vec4(col, 0.93);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export const HIGHLIGHT_VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * 모닥불 이중 레이어 흔들리는 화염 셰이더 (InstancedMesh 공용, 외곽 주황·황금 화염 + 내부 밝은 코어).
 */
export const CAMPFIRE_FLAME_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uCore;

out vec2 vUv;
out float vSeed;
out float vFacing;

void main() {
  vUv = uv;
  float h = clamp(uv.y, 0.0, 1.0);
  float h2 = h * h;

  vec3 instOrigin = vec3(0.0);
  #ifdef USE_INSTANCING
    instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
  #endif
  float seed = fract(sin(dot(instOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831;
  vSeed = seed;

  vec3 lp = position;
  float speed = mix(7.2, 9.4, uCore);
  float swayX = (sin(uTime * speed + seed + h * 4.4) * 0.11 + cos(uTime * (speed * 1.45) + seed * 1.7 - h * 5.2) * 0.045) * h2;
  float swayZ = (cos(uTime * (speed * 0.88) + seed * 1.3 + h * 3.9) * 0.10 + sin(uTime * (speed * 1.32) + seed - h * 4.6) * 0.04) * h2;
  float breath = 1.0 + sin(uTime * 11.2 + seed * 2.1 - h * 3.5) * 0.08 * h;

  lp.x = lp.x * breath + swayX;
  lp.z = lp.z * breath + swayZ;
  lp.y *= 1.0 + sin(uTime * 13.4 + seed) * 0.09 * h;

  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(lp, 1.0);
    vec3 wn = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  #else
    vec4 wp = modelMatrix * vec4(lp, 1.0);
    vec3 wn = normalize(mat3(modelMatrix) * normal);
  #endif

  vec3 viewDir = normalize(cameraPosition - wp.xyz);
  vFacing = abs(dot(wn, viewDir));
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const CAMPFIRE_FLAME_FRAGMENT = /* glsl */ `
in vec2 vUv;
in float vSeed;
in float vFacing;
out vec4 fragColor;

uniform float uTime;
uniform float uCore;
uniform float uNight;

void main() {
  float h = clamp(vUv.y, 0.0, 1.0);
  float ang = vUv.x * 6.2831853;

  // 상승하는 3중 화염 혀 패턴 (단순 원뿔 느낌 완전 제거)
  float tongue1 = sin(ang * 3.0 + uTime * 3.8 + vSeed - h * 5.6);
  float tongue2 = sin(ang * 5.0 - uTime * 5.4 + vSeed * 1.9 - h * 7.8) * 0.55;
  float flicker = sin(uTime * 15.0 + vSeed + h * 4.0) * 0.08;
  float tongueNoise = (tongue1 + tongue2) * 0.14 * h;

  float tipMask = smoothstep(0.96, 0.36, h + tongueNoise);
  float baseMask = smoothstep(0.0, 0.18, h);
  float edgeSoft = smoothstep(0.10, 0.62, vFacing);

  float alpha = tipMask * baseMask * mix(0.28, 1.0, edgeSoft) * mix(0.86, 0.94, uCore);
  if (alpha < 0.03) discard;

  // 외곽: 부드러운 코랄 주홍→호박 오렌지→따뜻한 골드 / 내부 코어: 크림빛 백열
  vec3 outerCol = mix(
    vec3(0.98, 0.30, 0.06),
    mix(vec3(1.04, 0.56, 0.12), vec3(1.08, 0.84, 0.30), smoothstep(0.25, 0.82, h)),
    smoothstep(0.04, 0.60, h)
  );
  vec3 coreCol = mix(
    vec3(1.06, 0.76, 0.22),
    vec3(1.22, 1.12, 0.74),
    smoothstep(0.08, 0.72, h + vFacing * 0.25)
  );

  vec3 col = mix(outerCol, coreCol, uCore);
  col *= (1.0 + flicker) * (1.00 + uNight * 0.26);

  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

/**
 * 모닥불 바닥 붉게 숨 쉬는 숯불 글로우 디스크 셰이더 (InstancedMesh 1 draw call).
 */
export const CAMPFIRE_COAL_VERTEX = /* glsl */ `
out vec2 vUv;
out float vSeed;

void main() {
  vUv = uv;
  vec3 instOrigin = vec3(0.0);
  #ifdef USE_INSTANCING
    instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  #else
    vec4 wp = modelMatrix * vec4(position, 1.0);
  #endif
  vSeed = fract(sin(dot(instOrigin.xz, vec2(19.19, 91.37))) * 43758.5453) * 6.2831;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const CAMPFIRE_COAL_FRAGMENT = /* glsl */ `
in vec2 vUv;
in float vSeed;
out vec4 fragColor;

uniform float uTime;
uniform float uNight;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float breath = 0.72 + 0.28 * sin(uTime * 3.1 + vSeed) + 0.10 * sin(uTime * 7.8 + vSeed * 2.1);
  // 숯덩이 사이로 비치는 균열 발광 패턴
  float crack = sin(p.x * 11.5 + sin(p.y * 8.5 + vSeed)) * cos(p.y * 10.5 - sin(p.x * 7.2));
  float emberMask = smoothstep(-0.25, 0.65, crack) * smoothstep(0.95, 0.22, r);
  float coreGlow = smoothstep(0.76, 0.0, r);

  vec3 charCol = vec3(0.14, 0.08, 0.07);
  vec3 redCoal = vec3(1.12, 0.24, 0.04) * breath;
  vec3 hotCore = vec3(1.25, 0.62, 0.12) * breath;

  vec3 col = mix(charCol, redCoal, clamp(emberMask * 0.92 + coreGlow * 0.55, 0.0, 1.0));
  col = mix(col, hotCore, coreGlow * emberMask * 0.72);
  col *= 1.0 + uNight * 0.42;

  float alpha = smoothstep(1.0, 0.58, r) * 0.94;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

/**
 * 활성 작업 구역 마당용 회전 홀로그램 작전 도면 링 셰이더 (InstancedMesh 1 draw call, AdditiveBlending).
 */
export const HOLO_TABLE_RING_VERTEX = /* glsl */ `
out vec2 vUv;
out vec3 vColor;
out float vSeed;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
  #else
    vColor = vec3(0.32, 0.86, 1.0);
  #endif
  vec3 instOrigin = vec3(0.0);
  #ifdef USE_INSTANCING
    instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  #else
    vec4 wp = modelMatrix * vec4(position, 1.0);
  #endif
  vSeed = fract(sin(dot(instOrigin.xz, vec2(17.3, 41.9))) * 43758.5453) * 6.2831;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/**
 * 지형 표면을 따라 끊김 없이 흐르는 동화풍 곡선 흙길 리본 셰이더 (단일 병합 BufferGeometry + 깊이 선패스).
 * - 전체 도로 합집합 정규 거리(`aRoadEdge`)로 교차로 안쪽 어두운 가장자리 띠를 원천 제거하고,
 *   동일 마스크 깊이 선패스 + EqualDepth 색 패스로 반투명 이중 블렌딩 이음새를 차단한다.
 * - 정적 가로등/모닥불 온기(`aLampWarm`)를 정점에 베이킹해 야간엔 차분한 밤흙 위 가로등 아래만 은은한 호박빛이 스민다.
 */
export const ROAD_RIBBON_VERTEX = /* glsl */ `
in float aRoadEdge;
in float aLampWarm;
in vec4 aRoadTint;
out vec3 vWorldPos;
out float vRoadEdge;
out float vLampWarm;
out vec4 vRoadTint;

void main() {
  vRoadEdge = aRoadEdge;
  vLampWarm = aLampWarm;
  vRoadTint = aRoadTint;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const ROAD_RIBBON_ALPHA_PREAMBLE = /* glsl */ `
float roadHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float roadNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = roadHash(i);
  float b = roadHash(i + vec2(1.0, 0.0));
  float c = roadHash(i + vec2(0.0, 1.0));
  float d = roadHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
`;

const ROAD_RIBBON_MASK_BODY = /* glsl */ `
  float nBroad = roadNoise(vWorldPos.xz * 0.42);
  float nFine = roadNoise(vWorldPos.xz * 3.4);

  // 교차로에서도 합집합 거리만 사용한다. 잔흙이 풀밭에 파고들어도 리본 끝에서는 반드시 투명해진다.
  float edgeWobble = (nBroad - 0.5) * 0.22 + (nFine - 0.5) * 0.075;
  float dEdge = max(vRoadEdge + edgeWobble + (nFine - 0.5) * 0.21, 2.0 * vRoadEdge - 1.0);
  float across = 1.0 - smoothstep(0.54, 0.98, dEdge);
  if (across < 0.02) discard;

  float brookFade = 1.0;
  if (abs(vWorldPos.x) < ${worldGlslFloat(WORLD_ROAD_BROOK_FADE_HALF_X)}) {
    float centerZ = 14.2
      - cos(vWorldPos.x * 0.068) * 4.2
      + sin(vWorldPos.x * 0.036 + 0.35) * 4.4
      + sin(vWorldPos.x * 0.135 - 0.7) * 1.5;
    float eastPond = exp(-pow((vWorldPos.x - 19.5) / 6.2, 2.0)) * 2.15;
    float westPond = exp(-pow((vWorldPos.x + 31.0) / 5.4, 2.0)) * 1.55;
    float gentleBreath = 0.28 * sin(vWorldPos.x * 0.08 + 0.6);
    float halfW = max(1.35, 1.55 + eastPond + westPond + gentleBreath);
    float edgeDist = abs(vWorldPos.z - centerZ) - halfW;
    brookFade = smoothstep(-0.08, 0.95, edgeDist + edgeWobble * 0.55);
    if (brookFade < 0.02) discard;
  }

  // 지형의 중앙 판석 가중치와 정확히 반대로 전환한다.
  vec2 plazaXZ = vWorldPos.xz - vec2(0.0, -1.6);
  float plazaFade = ${NAVAL_BASE_ENABLED} ? 1.0 : smoothstep(3.8 * 3.8, 5.2 * 5.2, dot(plazaXZ, plazaXZ));
  float alpha = across * plazaFade * brookFade * 0.94;
  if (alpha < 0.02) discard;
`;

export const ROAD_RIBBON_DEPTH_FRAGMENT = /* glsl */ `
in vec3 vWorldPos;
in float vRoadEdge;
in float vLampWarm;
out vec4 fragColor;

${ROAD_RIBBON_ALPHA_PREAMBLE}

void main() {
${ROAD_RIBBON_MASK_BODY}
  fragColor = vec4(0.0);
}
`;

export const ROAD_RIBBON_FRAGMENT = /* glsl */ `
uniform vec3 fogColor;
uniform float fogDensity;
in vec3 vWorldPos;
in float vRoadEdge;
in float vLampWarm;
in vec4 vRoadTint;
out vec4 fragColor;

uniform float uNight;
uniform float uSnow;
uniform vec3 uSunDir;
uniform sampler2D uRoadGravel;
uniform sampler2D uTurf;

${ROAD_RIBBON_ALPHA_PREAMBLE}

void main() {
  // discard 전에 읽어야 경계에서도 올바른 밉을 고른다.
  vec4 stones = texture(uRoadGravel, vWorldPos.xz * ${worldGlslFloat(1 / GROUND_TILE_METERS.gravel)});
  vec4 turf = texture(uTurf, vWorldPos.xz * ${worldGlslFloat(1 / GROUND_TILE_METERS.turf)});
${ROAD_RIBBON_MASK_BODY}

  // 발길에 다져진 크림빛 흙은 폭이 완만하게 변하고, 잔돌은 덜 밟힌 길섶에 도드라진다.
  float wearEdge = vRoadEdge + (nBroad - 0.5) * 0.18 + (nFine - 0.5) * 0.09;
  float worn = 1.0 - smoothstep(0.12, 0.46, wearEdge);
  float shoulder = smoothstep(0.38, 0.84, dEdge);
  // 밟힌 가운데는 흙이 돌 사이를 메워 높은 돌머리만 남고, 길섶으로 갈수록 자갈이 드러난다.
  float bury = worn * 0.58;
  float stone = smoothstep(0.44 + bury * 0.5, 0.60 + bury * 0.5, stones.a);
  vec3 base = mix(vec3(0.64, 0.48, 0.28), vec3(0.46, 0.32, 0.17), shoulder);
  base += vec3(0.11, 0.12, 0.105) * worn * (0.50 + nBroad);
  base *= 0.86 + nBroad * 0.14 + nFine * 0.14;
  base = mix(base * (0.80 + 0.40 * smoothstep(0.08, 0.46, stones.a)), vec3(0.60, 0.56, 0.48) * (0.80 + 0.20 * nBroad), stone * 0.80);
  base *= 1.0 + (stones.b - 0.5) * mix(1.7, 1.0, worn);
  // 자갈의 기울기로 해와 달을 받는다. 평평한 흙이 1이 되게 나눠 길 전체의 밝기는 그대로다.
  vec2 stoneSlope = (stones.rg - 0.502) * ${worldGlslFloat(2 * GROUND_TILE_SLOPE)} * mix(1.0, 0.52, worn);
  vec3 stoneN = normalize(vec3(-stoneSlope.x, 1.0, -stoneSlope.y));
  vec3 lightDir = normalize(mix(uSunDir, vec3(-0.46, 0.72, -0.46), smoothstep(0.46, 0.94, uNight)));
  float lit = clamp(dot(stoneN, lightDir) / max(lightDir.y, 0.34), 0.30, 1.62);
  base *= mix(1.0, lit, 0.72 - 0.44 * uSnow);
  // 지역 길은 밝기 무늬를 그대로 두고 색만 옮긴다(0.5는 초원 흙길의 평균 밝기).
  base = mix(base, vRoadTint.rgb * dot(base, vec3(0.299, 0.587, 0.114)) / 0.5, vRoadTint.a);

  // 태양광 · 노을 · 밤하늘 색조 반응 (밤에는 잔디보다 차분한 따뜻한 밤흙 톤으로 가라앉히고 가로등 아래만 은은한 호박빛)
  float sunset = clamp(1.0 - abs(uNight - 0.38) / 0.38, 0.0, 1.0);
  float sunLift = clamp(uSunDir.y * 0.58 + 0.56, 0.62, 1.12);
  vec3 dayCol = base * sunLift;
  // 길은 조명을 받지 않으므로, 낮은 해 아래에서 땅이 어두워지는 만큼 직접 낮춘다.
  vec3 sunsetCol = base * vec3(0.64, 0.46, 0.38);
  vec3 nightCol = base * vec3(0.098, 0.096, 0.112);
  vec3 col = mix(mix(dayCol, sunsetCol, sunset), nightCol, smoothstep(0.32, 0.95, uNight));

  float lampGate = smoothstep(0.22, 0.72, uNight);

  // 눈 날씨 시골길 전체를 포근한 설경으로 덮되, 중앙 발길 통로만 미세한 다져진 눈결 음영으로 길 흐름 유지 (맑음·비 uSnow=0 완전 불변)
  if (uSnow > 0.005) {
    float snowDrift = roadNoise(vWorldPos.xz * 0.32 + vec2(4.7, 2.3));
    float snowGrain = roadNoise(vWorldPos.xz * 2.8 + vec2(1.9, 6.4));
    float edgeFrost = smoothstep(0.22, 0.84, dEdge + (snowDrift - 0.5) * 0.24);
    float packedTrack = mix(1.0 - edgeFrost, worn, 0.42) * (0.76 + 0.24 * snowGrain);
    // 가로등·모닥불 온기가 닿는 자리는 눈이 살짝 따뜻한 톤으로만 반응 (베이지 흙길로 노출되지 않게 억제)
    float lampMelt = 1.0 - clamp(vLampWarm * lampGate * 0.14, 0.0, 0.14);
    float frostAmt = mix(0.84 + snowGrain * 0.08, 0.97, edgeFrost) * uSnow * lampMelt;
    float roadLuma = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 coolRoadTint = mix(vec3(0.95, 0.98, 1.02), vec3(0.76, 0.86, 1.02), smoothstep(0.32, 0.95, uNight));
    col = mix(col, vec3(roadLuma) * coolRoadTint, uSnow * 0.82);
    vec3 frostDayPacked = mix(vec3(0.78, 0.84, 0.91), vec3(0.86, 0.91, 0.96), snowDrift) * sunLift;
    vec3 frostDayDrift = mix(vec3(0.88, 0.93, 0.98), vec3(0.95, 0.98, 1.00), snowDrift) * sunLift;
    vec3 frostDay = mix(frostDayDrift, frostDayPacked, packedTrack * 0.42);
    vec3 frostSunset = mix(vec3(0.74, 0.67, 0.70), vec3(0.84, 0.76, 0.79), snowDrift);
    vec3 frostNight = mix(vec3(0.135, 0.180, 0.260), vec3(0.195, 0.248, 0.342), snowDrift);
    vec3 frostCol = mix(mix(frostDay, frostSunset, sunset * 0.62), frostNight, smoothstep(0.32, 0.95, uNight));
    col = mix(col, frostCol, clamp(frostAmt, 0.0, 0.97));
  }

  if (lampGate > 0.005 && vLampWarm > 0.005) {
    vec3 lampAmber = base * vec3(0.36, 0.23, 0.10) + vec3(0.042, 0.022, 0.006);
    col += lampAmber * vLampWarm * lampGate * (0.86 + nFine * 0.14);
  }

  // 길가는 높은 풀잎이 먼저 덮고 낮은 틈으로 흙이 나온다. 잎 바로 아래에는 짧은 그늘이 진다.
  float overhang = dEdge + (turf.a - 0.5) * 0.44 - (stones.a - 0.5) * 0.16;
  float bare = (1.0 - smoothstep(0.66, 0.76, overhang)) * (1.0 - smoothstep(0.88, 1.0, vRoadEdge));
  col *= 1.0 - 0.34 * smoothstep(0.50, 0.70, overhang) * (1.0 - uSnow);
  fragColor = vec4(col, bare * plazaFade * brookFade * 0.97);
${GLSL3_TONEMAP_AND_COLORSPACE}
  // 땅과 같은 순서(톤매핑 뒤)와 세기로 안개를 섞어 먼 길이 땅 위로 떠 보이지 않는다.
  float roadDepth = -(viewMatrix * vec4(vWorldPos, 1.0)).z;
  fragColor.rgb = mix(fragColor.rgb, fogColor, 1.0 - exp(-fogDensity * fogDensity * roadDepth * roadDepth));
}
`;

/** 지형 재질의 조각 셰이더에 끼우는 선언·색·대기 원근. */
export const TERRAIN_FRAGMENT_DECL = /* glsl */ `uniform sampler2D uPlazaStone;\nuniform sampler2D uTurf;\nuniform sampler2D uEarth;\nuniform float uNight;\nuniform float uSnow;\nuniform float uSunset;\nuniform vec3 uAtmoColor;\nuniform vec3 uAtmoHighColor;\nvarying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;\n
// 월드 좌표 값 노이즈(0..1). 주기가 없어 넓은 땅에서도 같은 얼룩이 되풀이되지 않는다.
float terrainHash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1137));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x * 7.31);
}
float terrainNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(terrainHash(i), terrainHash(i + vec2(1.0, 0.0)), f.x),
    mix(terrainHash(i + vec2(0.0, 1.0)), terrainHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
// 산비탈을 가르는 골(0 능선 .. 1 골바닥)
float terrainGully(vec2 p) {
  float a = 1.0 - abs(terrainNoise(p * 0.021 + 63.0) * 2.0 - 1.0);
  float b = 1.0 - abs(terrainNoise(p * 0.054 + 9.0) * 2.0 - 1.0);
  return a * a * a * 0.68 + b * b * b * 0.32;
}
const float TERRAIN_WOOD_COLUMNS = ${worldGlslFloat(Math.round((Math.PI * 2 * WORLD_RIM_SHOULDER_PEAK_RADIUS) / 3.4))};
const float TERRAIN_WOOD_COLUMNS_B = ${worldGlslFloat(Math.round((Math.PI * 2 * WORLD_RIM_SHOULDER_PEAK_RADIUS) / 2.8))};
// 칸마다 한 그루인 뾰족한 나무. x는 덮는 정도, y는 밑동(0)에서 끝(1)까지의 높이다.
// 군락 가장자리(mass가 낮은 곳)로 갈수록 드문드문 서고, 멀어 한 화소보다 작아지면 평균 농도로 잦아든다.
vec2 terrainConifer(vec2 uv, float mass, float pixel) {
  vec2 cell = floor(uv);
  float seed = terrainHash(cell + 0.5);
  float stand = step(0.38 + fract(seed * 29.9) * 0.36, mass);
  vec2 p = uv - cell;
  float size = 0.48 + 0.32 * fract(seed * 17.3);
  float h = (p.y - (1.0 - size) * fract(seed * 73.1)) / size;
  float halfWidth = 0.44 * size * clamp(1.0 - h, 0.0, 1.0);
  float blur = clamp(pixel, 0.02, 0.6);
  float shape = 1.0 - smoothstep(-blur * 0.5, blur * 0.5, abs(p.x - 0.5 - (fract(seed * 41.7) - 0.5) * (1.0 - 0.88 * size)) - halfWidth);
  return vec2(stand * mix(shape * step(0.0, h) * step(h, 1.0), 0.20, smoothstep(0.40, 0.60, blur)), clamp(h, 0.0, 1.0));
}
`;

export const TERRAIN_COLOR_FRAGMENT = /* glsl */ `
        #include <color_fragment>
        // 큰 볕·그늘(약 70m)과 중간 풀결(약 19m)을 월드 좌표에서 만든다.
        vec2 tXZ = vTerrainWorldPos.xz;
        float tBroad = terrainNoise(mat2(0.83, 0.56, -0.56, 0.83) * tXZ * 0.0143 + 7.3);
        float tMid = terrainNoise(mat2(0.42, -0.91, 0.91, 0.42) * tXZ * 0.053 + 41.7);
        #ifdef USE_MAP
          // 돌려 키운 같은 무늬를 중간 풀결을 따라 섞어 타일 격자를 지운다.
          vec3 tAlt = texture2D(map, mat2(0.80, 0.60, -0.60, 0.80) * vMapUv * 0.73 + 0.37).rgb;
          diffuseColor.rgb *= mix(vec3(1.0), tAlt / max(sampledDiffuseColor.rgb, vec3(0.2)), smoothstep(0.34, 0.66, tMid));
        #endif
        float tLight = (tBroad - 0.5) * 0.30 + (tMid - 0.5) * 0.17;
        diffuseColor.rgb *= 1.0 + tLight;
        // 풀밭에서만 노란 볕풀과 푸른 그늘풀이 갈리고, 드문드문 맨흙이 드러난다.
        float tGrass = 0.0;
        #ifdef USE_COLOR
          // 초원의 풀빛은 채도가 0.75를 넘는다. 눈이나 모래가 섞인 옅은 초록에는 마른 풀빛과 맨흙을 얹지 않는다.
          tGrass = smoothstep(0.50, 0.75, (vColor.g - max(vColor.r, vColor.b)) / max(vColor.g, 0.001));
        #endif
        // 넓은 볕과 낮은 풀 무리를 겹친다. 포기 메시가 사라지는 비행 높이에도 결은 남는다.
        float tFine = terrainNoise(tXZ * 0.41 + 5.9);
        vec2 tWind = mat2(0.8, -0.6, 0.6, 0.8) * tXZ;
        float tSweep = terrainNoise(tWind * vec2(0.074, 0.18) + 19.3);
        float tPasture = smoothstep(0.26, 0.74, tBroad * 0.32 + tMid * 0.28 + tSweep * 0.40);
        vec3 pastureTint = mix(vec3(0.67, 0.89, 1.06), vec3(1.44, 1.14, 0.62), tPasture);
        pastureTint *= mix(vec3(0.85, 0.93, 0.94), vec3(1.16, 1.09, 0.87), smoothstep(0.25, 0.75, tFine));
        diffuseColor.rgb *= mix(vec3(1.0), pastureTint, tGrass);
        float tSoil = smoothstep(0.62, 0.80, terrainNoise(tXZ * 0.125 + 88.3) * 0.66 + tFine * 0.34) * smoothstep(0.30, 0.90, tGrass);
        tSoil *= 1.0 - smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)} + 24.0, length(tXZ));
        // 풀잎과 흙알은 실제로 심어 구운 무늬다. 높은 잎부터 흙을 덮어 풀밭의 끝이 번지지 않고 잎 모양으로 갈라진다.
        vec4 turf = texture2D(uTurf, tXZ * ${worldGlslFloat(1 / GROUND_TILE_METERS.turf)});
        vec4 earth = texture2D(uEarth, tXZ * ${worldGlslFloat(1 / GROUND_TILE_METERS.earth)});
        // 누렇게 마른 풀밭(가을 지역)은 흙과 잔풀이 얼룩으로 섞인다. 붉은 모래와 눈에는 풀결이 없다.
        float tStraw = smoothstep(0.30, 0.62, (diffuseColor.g - diffuseColor.b) / max(diffuseColor.g, 0.001)) * (1.0 - smoothstep(1.06, 1.22, diffuseColor.r / max(diffuseColor.g, 0.001)));
        float tTurf = max(tGrass, tStraw * smoothstep(0.28, 0.62, tFine * 0.6 + tMid * 0.4) * 0.86);
        float tCover = smoothstep(0.34, 0.66, tTurf * (1.0 - tSoil * 0.86) + (turf.a - 0.5) * 0.62);
        // 위에서 내려다본 무늬라 절벽에서는 세로로 늘어진다. 가파를수록 지운다.
        float tFlat = smoothstep(0.42, 0.74, vTerrainWorldNormal.y);
        turf = mix(vec4(0.502, 0.502, 0.5, 0.5), turf, tFlat);
        earth = mix(vec4(0.502, 0.502, 0.5, 0.5), earth, tFlat);
        // 넓은 얼룩마다 결의 세기를 달리해 같은 무늬가 줄지어 보이지 않게 한다.
        float tCrisp = 0.76 + 0.48 * tFine;
        vec3 bladeTone = mix(vec3(0.66, 0.78, 0.84), vec3(1.28, 1.17, 0.96), clamp((turf.a - 0.5) * tCrisp + 0.5, 0.0, 1.0));
        bladeTone *= 1.0 + (turf.b - 0.5) * 1.9 * tCrisp;
        // 흰 눈밭과 밝은 모래에서는 흙알이 자갈밭처럼 튀지 않게 낮춘다.
        float tPale = smoothstep(0.42, 0.80, min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b)));
        vec3 soilTone = mix(vec3(1.0), vec3(1.46, 0.80, 0.56), tSoil * 0.80);
        soilTone *= 1.0 + ((earth.b - 0.5) * 2.4 + (earth.a - 0.5) * 0.34) * (1.0 - 0.84 * tPale);
        diffuseColor.rgb *= mix(soilTone, bladeTone, tCover);
        vec2 tSlope = mix((earth.rg - 0.502) * (1.0 - 0.72 * tPale), (turf.rg - 0.502) * 0.62, tCover) * ${worldGlslFloat(2 * GROUND_TILE_SLOPE)} * (1.0 - 0.80 * uSnow);
        // 중앙 광장은 별도 바닥 메시 없이 마을 판석을 재사용하고 디딤돌 링에서 흙길로 이어진다.
        vec2 plazaXZ = vTerrainWorldPos.xz - vec2(0.0, -1.6);
        float plazaR2 = dot(plazaXZ, plazaXZ);
        vec2 plazaUV = plazaXZ * 0.20;
        vec2 plazaDx = dFdx(plazaUV);
        vec2 plazaDy = dFdy(plazaUV);
        if (${!NAVAL_BASE_ENABLED} && plazaR2 < 5.2 * 5.2) {
          vec3 paving = textureGrad(uPlazaStone, plazaUV, plazaDx, plazaDy).rgb;
          float pavingWeight = 1.0 - smoothstep(3.8 * 3.8, 5.2 * 5.2, plazaR2);
          diffuseColor.rgb *= mix(vec3(1.0), paving * 1.6, pavingWeight);
        }
        // 176m 외곽 언덕: 고도별 3단 능선 음영·주름 변주를 더해 단색 원뿔 벽 느낌을 완화
        float outerDistColor = length(vTerrainWorldPos.xz);
        float hillMask = smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_RIDGE_SHADE_END_RADIUS)}, outerDistColor);
        float hAng = 0.0;
        float woods = 0.0;
        float woodFloor = 0.0;
        vec2 woodTree = vec2(0.0);
        float gully = 0.0;
        float spur = 0.0;
        if (hillMask > 0.001) {
          hAng = atan(vTerrainWorldPos.z, vTerrainWorldPos.x);
          float ridgeFold = sin(hAng * 14.0 + outerDistColor * 0.022 + sin(hAng * 7.0) * 0.8) * 0.5 + 0.5;
          float slopeStrata = sin(vTerrainWorldPos.y * 0.12 + sin(hAng * 9.0 + outerDistColor * 0.015) * 1.4) * 0.5 + 0.5;
          float hPatch1 = sin(vTerrainWorldPos.x * 0.042 + cos(vTerrainWorldPos.z * 0.038) * 1.8) * 0.5 + 0.5;
          float hPatch2 = cos((vTerrainWorldPos.x - vTerrainWorldPos.z) * 0.085) * 0.5 + 0.5;
          float hGrain = (hPatch1 * 0.42 + hPatch2 * 0.23 + ridgeFold * 0.35) * 2.0 - 1.0;
          // 원경 수목(y~15m) 위로 기슭-중턱-능선 3단 고도 대역이 읽히도록 전이 구간 설정
          float foothillBand = 1.0 - smoothstep(12.0, 44.0, vTerrainWorldPos.y);
          float highRidgeBand = smoothstep(34.0, 68.0, vTerrainWorldPos.y);
          float slopeSteep = clamp(1.0 - vTerrainWorldNormal.y, 0.0, 1.0);
          vec3 foothillShade = mix(vec3(0.72, 0.82, 0.83), vec3(0.64, 0.70, 0.86), uNight);
          foothillShade = mix(foothillShade, vec3(0.66, 0.64, 0.78), uSunset * 0.78);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * foothillShade, hillMask * foothillBand * 0.66);
          vec3 upperRidgeTint = mix(vec3(0.62, 0.76, 0.72), vec3(0.38, 0.50, 0.66), uNight);
          upperRidgeTint = mix(upperRidgeTint, vec3(0.84, 0.64, 0.61), uSunset * 0.76);
          diffuseColor.rgb = mix(diffuseColor.rgb, upperRidgeTint, hillMask * highRidgeBand * (0.40 + slopeStrata * 0.14));
          diffuseColor.rgb *= 1.0 + (hGrain * 0.135 - slopeSteep * 0.18) * hillMask;
          // 산자락을 덮는 먼 숲: 둘레·바깥 방향 좌표에 나무를 한 그루씩 세워 안쪽에서 볼 때 곧게 선다.
          float woodMass = terrainNoise(tXZ * 0.031 + 19.1) * 0.66 + tMid * 0.34;
          // 칸 수가 정수라 각도가 한 바퀴 도는 서쪽에서도 나무가 잘리지 않는다. 화소 크기도 각도 대신 위치에서 구한다.
          float woodTurn = hAng / 6.2831853 + 0.5;
          vec2 across = vec2(-tXZ.y, tXZ.x) / (outerDistColor * outerDistColor * 6.2831853);
          float turnPixel = abs(dot(across, dFdx(tXZ))) + abs(dot(across, dFdy(tXZ)));
          vec2 rowA = terrainConifer(vec2(woodTurn * TERRAIN_WOOD_COLUMNS, outerDistColor * 0.135), woodMass, turnPixel * TERRAIN_WOOD_COLUMNS);
          vec2 rowB = terrainConifer(vec2(woodTurn * TERRAIN_WOOD_COLUMNS_B + 4096.0, outerDistColor * 0.153 + 0.6), woodMass, turnPixel * TERRAIN_WOOD_COLUMNS_B);
          woodTree = rowB.x > rowA.x ? rowB : rowA;
          woods = hillMask * (1.0 - smoothstep(30.0, 54.0, vTerrainWorldPos.y));
          // 가까이서나 비탈을 스치듯 볼 때는 땅에 누운 그림으로 보이므로 나무 모양은 지우고 숲 그늘만 남긴다.
          vec3 toEye = cameraPosition - vTerrainWorldPos;
          float eyeDist = length(toEye);
          woodTree.x *= smoothstep(130.0, 205.0, eyeDist) * smoothstep(0.10, 0.26, dot(toEye, normalize(vTerrainWorldNormal)) / eyeDist);
          // 나무 사이 바닥도 숲이 짙을수록 그늘진다.
          woodFloor = smoothstep(0.46, 0.66, woodMass) * woods;
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.70, 0.84, 0.72), woodFloor * 0.70);
          diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.36, 0.56, 0.44), vec3(0.62, 0.82, 0.58), woodTree.y), woodTree.x * woods * 0.80);
          // 능선 사이로 갈라져 내려오는 골
          float gullyDepth = terrainGully(tXZ);
          gully = gullyDepth * hillMask;
          diffuseColor.rgb *= 1.0 - gully * 0.22;
          // 해 쪽으로 몇 걸음 옮긴 골 깊이와 견주어 등성이의 볕면(+)과 그늘면(-)을 가른다.
          spur = clamp((terrainGully(tXZ + vec2(9.0, 7.5)) - gullyDepth) * 2.6, -1.0, 1.0) * hillMask;
          diffuseColor.rgb *= 1.0 + spur * 0.15;
        }
        // 눈 날씨 초원·언덕 은은한 서리/설경 틴트 (한여름 짙은 초록을 톤 다운하고 유기적 눈결 베일 적용)
        if (uSnow > 0.005) {
          // 바람 방향으로 길게 누운 눈결. 사인파 대신 주기 없는 노이즈라 멀리서 물결무늬가 되지 않는다.
          vec2 windXZ = mat2(0.91, 0.42, -0.42, 0.91) * tXZ;
          float sDrift1 = smoothstep(0.14, 0.86, terrainNoise(windXZ * vec2(0.034, 0.105) + 3.7));
          float sDrift2 = smoothstep(0.12, 0.88, terrainNoise(windXZ * vec2(0.110, 0.270) + 57.1));
          // 지면에서 이미 읽은 붓결을 눈 입자로 재사용한다. 밉맵이 원경의 잔결을 자연스럽게 거른다.
          float grain = 0.0;
          #ifdef USE_MAP
            grain = clamp((sampledDiffuseColor.g - 0.83) * 4.0, -0.5, 0.5);
          #endif
          float sMicro = terrainNoise(windXZ * vec2(0.42, 0.95) + 11.9);
          float snowPatch = smoothstep(0.23, 0.77, sDrift1 * 0.38 + sDrift2 * 0.36 + sMicro * 0.26 + grain * 0.14);
          float elevBoost = smoothstep(0.15, 2.2, vTerrainWorldPos.y) * 0.10;
          // 광장 돌바닥·시냇물 수변 경계까지 포근한 겨울 눈이 이어지도록 커버리지 확장 (uSnow=0 완전 불변)
          float plazaSoft = ${NAVAL_BASE_ENABLED} ? 1.0 : smoothstep(1.8, 5.0, length(vTerrainWorldPos.xz - vec2(0.0, -1.6)));
          float bankMask = smoothstep(-0.10, 0.14, vTerrainWorldPos.y + (sMicro - 0.5) * 0.09);
          float dampEdge = smoothstep(-0.14, 0.06, vTerrainWorldPos.y) * (1.0 - smoothstep(0.05, 0.24, vTerrainWorldPos.y));
          diffuseColor.rgb *= mix(1.0, 0.92 + sMicro * 0.06, dampEdge * 0.35);
          float snowCov = min(0.96, (mix(0.74, 0.94, snowPatch) + elevBoost) * mix(0.78, 1.0, plazaSoft) * bankMask);
          // 바람에 말린 눈턱은 푸른 골과 밝은 마루가 짝을 이루고, 노을 때만 윗면에 살구색이 번진다.
          float lip = smoothstep(0.39, 0.58, snowPatch);
          float hollow = smoothstep(0.12, 0.39, snowPatch) * (1.0 - lip);
          vec3 powder = mix(vec3(0.99, 0.99, 1.0), vec3(0.79, 0.88, 1.0), uNight);
          powder *= mix(vec3(1.0), vec3(1.0, 0.91, 0.86), uSunset);
          vec3 snowTint = mix(vec3(0.65, 0.78, 0.94), powder, 0.27 * snowPatch + 0.73 * lip);
          snowTint *= 1.0 + grain * 0.24 - hollow * 0.085;
          // 짙은 여름 초록의 과채도를 먼저 가라앉힌 뒤 달빛·주간 설경 베일을 합성 (야간 청녹 침강 해소)
          float tLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 cooledBase = mix(
            diffuseColor.rgb,
            vec3(tLuma) * mix(vec3(0.95, 0.98, 1.02), vec3(0.82, 0.88, 0.98), uNight),
            uSnow * mix(0.76, 0.86, uNight)
          );
          // 외곽 언덕 겨울 설선(snowline): 원경 수목 위로 서리 낀 침엽·청회 사면(y<34)에서 설선(y=26..56) 위 맑은 적설 봉우리로 점진 전이
          if (hillMask > 0.001) {
            float snowWave = (sDrift1 * 0.6 + sDrift2 * 0.4 - 0.5) * 9.0 + sin(hAng * 11.0) * 5.2;
            float snowlineT = smoothstep(26.0, 56.0, vTerrainWorldPos.y + snowWave);
            float gentleSlope = smoothstep(0.76, 0.96, vTerrainWorldNormal.y);
            float hillSnowCovDay = clamp(mix(0.14, 0.90, snowlineT) + gentleSlope * 0.09 * snowlineT, 0.12, 0.94);
            float hillSnowCovNight = clamp(mix(0.18, 0.90, snowlineT) + gentleSlope * 0.08 * snowlineT, 0.16, 0.94);
            float hillSnowCov = mix(hillSnowCovDay, hillSnowCovNight, uNight);
            snowCov = mix(snowCov, hillSnowCov, hillMask);
            vec3 winterFoothillDay = vec3(0.40, 0.55, 0.65);
            vec3 winterFoothillNight = vec3(0.18, 0.28, 0.44);
            vec3 winterFoothill = mix(winterFoothillDay, winterFoothillNight, uNight);
            cooledBase = mix(cooledBase, winterFoothill, hillMask * (1.0 - snowlineT) * 0.78);
            vec3 peakSnowDay = mix(vec3(0.88, 0.94, 0.98), vec3(0.97, 0.99, 1.00), snowlineT);
            vec3 peakSnowNight = mix(vec3(0.52, 0.65, 0.81), vec3(0.74, 0.84, 0.96), snowlineT);
            snowTint = mix(snowTint, mix(peakSnowDay, peakSnowNight, uNight), hillMask);
          }
          diffuseColor.rgb = mix(cooledBase, snowTint, snowCov * uSnow);
          // 눈 덮인 언덕에도 골의 푸른 그늘과 눈을 인 숲 띠가 남는다.
          diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.26, 0.44, 0.74), vec3(0.42, 0.55, 0.78), uNight), min(1.0, gully * 0.60 + max(-spur, 0.0)) * uSnow);
          diffuseColor.rgb *= 1.0 + max(spur, 0.0) * 0.10 * uSnow;
          vec3 woodNight = mix(vec3(1.0), vec3(0.62, 0.74, 0.96), uNight);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.56, 0.72, 0.80), woodFloor * 0.60 * uSnow);
          vec3 snowTree = mix(vec3(0.020, 0.085, 0.055), vec3(0.50, 0.62, 0.66), smoothstep(0.52, 0.92, woodTree.y) * 0.75);
          diffuseColor.rgb = mix(diffuseColor.rgb, snowTree * woodNight, woodTree.x * woods * 0.88 * uSnow);
        }
        `;

/** 색 조각이 구해 둔 기울기로 빛을 받는 면을 눕힌다. */
export const TERRAIN_NORMAL_FRAGMENT = /* glsl */ `
        normal = normalize(normal - (viewMatrix * vec4(tSlope.x, 0.0, tSlope.y, 0.0)).xyz);
        `;

export const TERRAIN_FOG_FRAGMENT = /* glsl */ `
        #include <fog_fragment>
        // 176m 외곽 언덕 거리·고도 기반 3단 대기 원근 연무 (기슭 골짜기 안개 · 중턱 설선 명료도 · 상부 능선 하늘 동화)
        float outerDist = length(vTerrainWorldPos.xz);
        float outerT = smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_ATMO_END_RADIUS)}, outerDist);
        if (outerT > 0.001) {
          float valleyMist = smoothstep(22.0, 2.0, vTerrainWorldPos.y) * smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_VALLEY_MIST_END_RADIUS)}, outerDist);
          float crestVeil = smoothstep(40.0, 72.0, vTerrainWorldPos.y) * smoothstep(${worldGlslFloat(WORLD_RIM_MIST_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_RISE_END_RADIUS)}, outerDist);
          float midAtmo = outerT * mix(0.14, 0.11, uNight);
          float valleyAtmo = valleyMist * mix(0.18, 0.12, uNight);
          float crestAtmo = crestVeil * mix(0.22, 0.16, uNight);
          vec3 layeredAtmoColor = mix(uAtmoColor, uAtmoHighColor, clamp(crestVeil * 0.88, 0.0, 1.0));
          float atmoStrength = clamp(midAtmo + valleyAtmo + crestAtmo, 0.0, 0.36);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, layeredAtmoColor, atmoStrength);
        }
        `;
